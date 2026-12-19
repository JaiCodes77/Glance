const path = require('path');

const DEFAULT_WHISPER_MODEL = 'onnx-community/whisper-base.en';
const DEFAULT_IDLE_SLEEP_MS = 5 * 60 * 1000; // Auto-unload from RAM after 5 min of inactivity

/**
 * Decodes a 16-bit signed little-endian PCM WAV Buffer into a Float32Array (-1..1).
 * Assumes 16kHz mono WAV as produced by Glance's renderer recorder.
 */
function wavBufferToFloat32(wavBuffer) {
  if (!wavBuffer || wavBuffer.length <= 44) {
    return new Float32Array(0);
  }

  let offset = 12;
  let dataStart = 44;
  let dataLength = wavBuffer.length - 44;

  while (offset + 8 <= wavBuffer.length) {
    const chunkId = wavBuffer.slice(offset, offset + 4).toString('ascii');
    const chunkSize = wavBuffer.readUInt32LE(offset + 4);
    if (chunkId === 'data') {
      dataStart = offset + 8;
      dataLength = Math.min(chunkSize, wavBuffer.length - dataStart);
      break;
    }
    offset += 8 + chunkSize;
  }

  const numSamples = Math.floor(dataLength / 2);
  const float32 = new Float32Array(numSamples);
  let maxAbs = 0;

  for (let i = 0; i < numSamples; i++) {
    const s = wavBuffer.readInt16LE(dataStart + i * 2) / 32768;
    float32[i] = s;
    const a = Math.abs(s);
    if (a > maxAbs) maxAbs = a;
  }

  // Gentle gain boost for quiet laptop microphones (capped at 5x, never amplifies pure silence)
  if (maxAbs > 0.015 && maxAbs < 0.5) {
    const gain = Math.min(5, 0.72 / maxAbs);
    for (let i = 0; i < numSamples; i++) {
      float32[i] = Math.max(-1, Math.min(1, float32[i] * gain));
    }
  }

  return float32;
}

function cleanWhisperTranscript(rawText) {
  if (!rawText) return '';
  return String(rawText)
    .replace(/\[(?:BLANK_AUDIO|MUSIC|NOISE|SILENCE|INAUDIBLE)\]/gi, '')
    .replace(/\((?:silence|music|background noise|coughing|laughter)\)/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Local, 100% free OpenAI Whisper ONNX speech-to-text engine with automatic idle sleep.
 * - Uses 0 MB model RAM at startup until Alt+Space is pressed (loads from local cache while you speak).
 * - Automatically disposes ONNX sessions and frees RAM after idleSleepMs (default 5 minutes).
 */
class WhisperSttService {
  constructor({
    modelId = DEFAULT_WHISPER_MODEL,
    cacheDir,
    idleSleepMs = DEFAULT_IDLE_SLEEP_MS,
  } = {}) {
    this.modelId = modelId;
    this.cacheDir = cacheDir || path.resolve(__dirname, '..', '.models-cache');
    this.idleSleepMs = idleSleepMs;
    this.transcriber = null;
    this.loadPromise = null;
    this.ready = false;
    this.inFlight = 0;
    this.idleTimer = null;
  }

  _resetIdleTimer() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (!this.idleSleepMs || this.idleSleepMs <= 0) return;

    this.idleTimer = setTimeout(() => {
      if (this.inFlight === 0 && this.transcriber) {
        this.sleep('idle timeout');
      } else {
        this._resetIdleTimer();
      }
    }, this.idleSleepMs);

    if (typeof this.idleTimer.unref === 'function') {
      this.idleTimer.unref();
    }
  }

  async sleep(reason = 'manual') {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    const pipe = this.transcriber;
    this.transcriber = null;
    this.loadPromise = null;
    this.ready = false;

    if (pipe) {
      try {
        if (typeof pipe.dispose === 'function') {
          await pipe.dispose();
        }
      } catch (err) {
        console.error('[whisper] Dispose warning:', err.message);
      }
      console.log(`[whisper] Sleeping (${reason}) — model unloaded from RAM.`);
    }
  }

  async warmUp() {
    this._resetIdleTimer();
    if (this.transcriber) return this.transcriber;
    if (this.loadPromise) return this.loadPromise;

    this.loadPromise = (async () => {
      const started = Date.now();
      const { pipeline, env } = await import('@huggingface/transformers');
      env.cacheDir = this.cacheDir;
      env.allowLocalModels = true;

      const pipe = await pipeline('automatic-speech-recognition', this.modelId, {
        dtype: {
          encoder_model: 'fp32',
          decoder_model_merged: 'q8',
        },
        device: 'cpu',
      });

      this.transcriber = pipe;
      this.ready = true;
      this._resetIdleTimer();
      console.log(`[whisper] Awake (${this.modelId}) in ${Date.now() - started}ms`);
      return pipe;
    })().catch((err) => {
      this.loadPromise = null;
      throw err;
    });

    return this.loadPromise;
  }

  async transcribeWavBase64(wavBase64) {
    const started = Date.now();
    this.inFlight += 1;
    try {
      const pipe = await this.warmUp();
      const wavBuf = Buffer.from(wavBase64, 'base64');
      const audioFloat32 = wavBufferToFloat32(wavBuf);

      if (audioFloat32.length < 1600) {
        return { text: '', ms: Date.now() - started, engine: 'whisper' };
      }

      const result = await pipe(audioFloat32, {
        chunk_length_s: 30,
        stride_length_s: 5,
        return_timestamps: false,
      });

      const text = cleanWhisperTranscript(result?.text || '');
      return {
        text,
        ms: Date.now() - started,
        engine: 'whisper',
      };
    } finally {
      this.inFlight = Math.max(0, this.inFlight - 1);
      this._resetIdleTimer();
    }
  }

  dispose() {
    return this.sleep('shutdown');
  }
}

module.exports = {
  WhisperSttService,
  DEFAULT_WHISPER_MODEL,
  DEFAULT_IDLE_SLEEP_MS,
  wavBufferToFloat32,
  cleanWhisperTranscript,
};
