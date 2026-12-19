(function (root) {
  const TARGET_SAMPLE_RATE = 16000;

  /**
   * Anti-aliased boxcar-averaged downsampler from inputRate (e.g. 48kHz) to 16kHz mono.
   * Produces crisp speech for Whisper without high-frequency aliasing noise.
   */
  function downsampleFloat32(samples, inputRate, targetRate = TARGET_SAMPLE_RATE) {
    if (!samples || samples.length === 0) return new Float32Array(0);
    if (inputRate === targetRate) return samples;
    const ratio = inputRate / targetRate;
    const newLength = Math.max(1, Math.round(samples.length / ratio));
    const result = new Float32Array(newLength);

    if (ratio > 1) {
      for (let i = 0; i < newLength; i++) {
        const start = Math.floor(i * ratio);
        const end = Math.min(samples.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
        let sum = 0;
        for (let j = start; j < end; j++) {
          sum += samples[j];
        }
        result[i] = sum / (end - start);
      }
      return result;
    }

    for (let i = 0; i < newLength; i++) {
      const srcIdx = i * ratio;
      const idx0 = Math.floor(srcIdx);
      const idx1 = Math.min(samples.length - 1, idx0 + 1);
      const frac = srcIdx - idx0;
      result[i] = samples[idx0] * (1 - frac) + samples[idx1] * frac;
    }
    return result;
  }

  function encodePcmWav(float32Samples, sampleRate = TARGET_SAMPLE_RATE) {
    const numSamples = float32Samples.length;
    const dataByteLength = numSamples * 2;
    const buffer = new ArrayBuffer(44 + dataByteLength);
    const view = new DataView(buffer);

    function writeString(offset, str) {
      for (let i = 0; i < str.length; i++) {
        view.setUint8(offset + i, str.charCodeAt(i));
      }
    }

    writeString(0, 'RIFF');
    view.setUint32(4, 36 + dataByteLength, true);
    writeString(8, 'WAVE');
    writeString(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeString(36, 'data');
    view.setUint32(40, dataByteLength, true);

    let offset = 44;
    for (let i = 0; i < numSamples; i++) {
      const clamped = Math.max(-1, Math.min(1, float32Samples[i]));
      view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
      offset += 2;
    }

    return buffer;
  }

  function arrayBufferToBase64(arrayBuffer) {
    const bytes = new Uint8Array(arrayBuffer);
    const chunkSize = 0x8000;
    let binary = '';
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  }

  class VoiceRecorder {
    constructor() {
      this.stream = null;
      this.audioCtx = null;
      this.source = null;
      this.processor = null;
      this.chunks = [];
      this.totalLength = 0;
      this.active = false;
      this.hasSpeech = false;
      this.startedAt = 0;
      this.lastSpeechAt = 0;
      this.noiseFloor = 0.008;
      this.calibrationFrames = 0;
      this.onLevel = null;
      this.onAutoStop = null;
      this.options = {
        autoStopOnSilence: true,
        silenceMs: 950,
        maxDurationMs: 25000,
      };
    }

    async start({ autoStopOnSilence = true, silenceMs = 950, onLevel, onAutoStop } = {}) {
      this.cancel();

      this.options = {
        autoStopOnSilence,
        silenceMs: Math.max(500, Math.min(3000, Number(silenceMs) || 950)),
        maxDurationMs: 25000,
      };
      this.onLevel = onLevel || null;
      this.onAutoStop = onAutoStop || null;
      this.chunks = [];
      this.totalLength = 0;
      this.hasSpeech = false;
      this.noiseFloor = 0.008;
      this.calibrationFrames = 0;

      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });

      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.audioCtx = new AudioCtx();
      this.source = this.audioCtx.createMediaStreamSource(this.stream);

      this.processor = this.audioCtx.createScriptProcessor(2048, 1, 1);
      this.startedAt = performance.now();
      this.lastSpeechAt = this.startedAt;
      this.active = true;

      this.processor.onaudioprocess = (event) => {
        if (!this.active) return;

        const input = event.inputBuffer.getChannelData(0);
        const copy = new Float32Array(input.length);
        copy.set(input);
        this.chunks.push(copy);
        this.totalLength += copy.length;

        let sumSq = 0;
        for (let i = 0; i < copy.length; i++) {
          sumSq += copy[i] * copy[i];
        }
        const rms = Math.sqrt(sumSq / copy.length);
        const now = performance.now();

        if (this.calibrationFrames < 4) {
          this.calibrationFrames += 1;
          this.noiseFloor = Math.min(0.035, Math.max(0.005, this.noiseFloor * 0.6 + rms * 0.4));
        }

        const speechThreshold = Math.max(0.015, this.noiseFloor * 2.4);
        const visualLevel = Math.min(1, rms / Math.max(0.06, speechThreshold * 3.5));

        if (this.onLevel) {
          this.onLevel(visualLevel, this.hasSpeech);
        }

        if (rms >= speechThreshold) {
          this.hasSpeech = true;
          this.lastSpeechAt = now;
        } else if (!this.hasSpeech) {
          this.noiseFloor = Math.min(0.03, this.noiseFloor * 0.95 + rms * 0.05);
        }

        const elapsed = now - this.startedAt;
        if (elapsed >= this.options.maxDurationMs) {
          this._triggerAutoStop('max-duration');
          return;
        }

        if (
          this.options.autoStopOnSilence &&
          this.hasSpeech &&
          now - this.lastSpeechAt >= this.options.silenceMs &&
          elapsed >= 650
        ) {
          this._triggerAutoStop('silence');
        }
      };

      this.source.connect(this.processor);
      const silentGain = this.audioCtx.createGain();
      silentGain.gain.value = 0;
      this.processor.connect(silentGain);
      silentGain.connect(this.audioCtx.destination);
    }

    _triggerAutoStop(reason) {
      if (!this.active) return;
      const result = this.stop();
      if (this.onAutoStop) {
        this.onAutoStop(result, reason);
      }
    }

    stop() {
      const wasActive = this.active;
      const hadSpeech = this.hasSpeech;
      const sampleRate = this.audioCtx ? this.audioCtx.sampleRate : 48000;
      const durationMs = this.startedAt ? Math.round(performance.now() - this.startedAt) : 0;
      const capturedChunks = this.chunks;
      const capturedLength = this.totalLength;

      this._teardown();

      if (!wasActive || capturedLength === 0) {
        return { wavBase64: null, hasSpeech: false, durationMs: 0, byteSize: 0 };
      }

      const merged = new Float32Array(capturedLength);
      let offset = 0;
      for (const chunk of capturedChunks) {
        merged.set(chunk, offset);
        offset += chunk.length;
      }

      const resampled = downsampleFloat32(merged, sampleRate, TARGET_SAMPLE_RATE);
      const wavBuffer = encodePcmWav(resampled, TARGET_SAMPLE_RATE);
      const wavBase64 = arrayBufferToBase64(wavBuffer);

      return {
        wavBase64,
        hasSpeech: hadSpeech,
        durationMs,
        byteSize: wavBuffer.byteLength,
      };
    }

    cancel() {
      this._teardown();
    }

    _teardown() {
      this.active = false;
      this.chunks = [];
      this.totalLength = 0;

      if (this.processor) {
        try {
          this.processor.onaudioprocess = null;
          this.processor.disconnect();
        } catch {}
        this.processor = null;
      }
      if (this.source) {
        try {
          this.source.disconnect();
        } catch {}
        this.source = null;
      }
      if (this.stream) {
        for (const track of this.stream.getTracks()) {
          try {
            track.stop();
          } catch {}
        }
        this.stream = null;
      }
      if (this.audioCtx) {
        try {
          this.audioCtx.close();
        } catch {}
        this.audioCtx = null;
      }
    }
  }

  const exported = {
    VoiceRecorder,
    downsampleFloat32,
    encodePcmWav,
    TARGET_SAMPLE_RATE,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  } else {
    root.GlanceAudio = exported;
  }
})(typeof window !== 'undefined' ? window : globalThis);
