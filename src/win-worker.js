const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const readline = require('readline');

const WORKER_SCRIPT = path.join(__dirname, 'win-worker.ps1');

/**
 * Persistent warm Windows native helper (WinRT OCR + SAPI Speech-to-Text + UI Automation Selection).
 * Avoids PowerShell cold-start latency (~400ms) on every hotkey press.
 */
class WindowsNativeWorker {
  constructor(label = 'Windows') {
    this.label = label;
    this.proc = null;
    this.rl = null;
    this.readyPromise = null;
    this.reqId = 0;
    this.pending = new Map();
    this.capabilities = { hasOcr: false, hasStt: false };
    this.disposed = false;
  }

  _spawn() {
    return spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', WORKER_SCRIPT],
      {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      }
    );
  }

  start() {
    if (this.readyPromise) return this.readyPromise;
    this.disposed = false;

    this.readyPromise = new Promise((resolve) => {
      const proc = this._spawn();

      this.proc = proc;
      this.rl = readline.createInterface({ input: proc.stdout });

      let resolvedReady = false;
      const readyTimeout = setTimeout(() => {
        if (!resolvedReady) {
          resolvedReady = true;
          resolve(this.capabilities);
        }
      }, 6000);

      this.rl.on('line', (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        let msg;
        try {
          msg = JSON.parse(trimmed);
        } catch {
          return;
        }

        if (msg.ready) {
          this.capabilities = {
            hasOcr: Boolean(msg.hasOcr),
            hasStt: Boolean(msg.hasStt),
          };
          if (!resolvedReady) {
            resolvedReady = true;
            clearTimeout(readyTimeout);
            resolve(this.capabilities);
          }
          return;
        }

        if (msg.id != null && this.pending.has(msg.id)) {
          const entry = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.ok) {
            entry.resolve(msg.data);
          } else {
            entry.reject(new Error(msg.error || `${this.label} worker error`));
          }
        }
      });

      proc.stderr.on('data', (chunk) => {
        const txt = chunk.toString().trim();
        if (txt) console.error(`[${this.label} helper stderr]`, txt);
      });

      proc.on('exit', () => {
        for (const entry of this.pending.values()) {
          clearTimeout(entry.timer);
          entry.reject(new Error(`${this.label} helper exited unexpectedly.`));
        }
        this.pending.clear();
        this.proc = null;
        this.readyPromise = null;
        if (!resolvedReady) {
          resolvedReady = true;
          clearTimeout(readyTimeout);
          resolve(this.capabilities);
        }
      });
    });

    return this.readyPromise;
  }

  async _call(payload, timeoutMs = 8000) {
    if (this.disposed) {
      throw new Error(`${this.label} helper is stopped.`);
    }
    await this.start();
    if (!this.proc || !this.proc.stdin.writable) {
      this.readyPromise = null;
      await this.start();
    }

    const id = ++this.reqId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${this.label} helper timed out on ${payload.op}`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      this.proc.stdin.write(`${JSON.stringify({ id, ...payload })}\n`, 'utf8');
    });
  }

  async ocrJpegBase64(jpegBase64, cursorX = null, cursorY = null) {
    const tmpPath = path.join(os.tmpdir(), `glance_ocr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.jpg`);
    try {
      fs.writeFileSync(tmpPath, Buffer.from(jpegBase64, 'base64'));
      return await this._call({ op: 'ocr', imagePath: tmpPath, cursorX, cursorY }, 8000);
    } finally {
      try { fs.unlinkSync(tmpPath); } catch {}
    }
  }

  async transcribeWavBase64(wavBase64) {
    const tmpPath = path.join(os.tmpdir(), `glance_stt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.wav`);
    try {
      fs.writeFileSync(tmpPath, Buffer.from(wavBase64, 'base64'));
      return await this._call({ op: 'stt', wavPath: tmpPath }, 10000);
    } finally {
      try { fs.unlinkSync(tmpPath); } catch {}
    }
  }

  async getSelectedText() {
    try {
      const res = await this._call({ op: 'selection' }, 1500);
      return (res && res.selectedText) || '';
    } catch {
      return '';
    }
  }

  dispose() {
    this.disposed = true;
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(`${this.label} helper disposed.`));
    }
    this.pending.clear();
    if (this.rl) {
      try { this.rl.close(); } catch {}
      this.rl = null;
    }
    if (this.proc) {
      try { this.proc.kill(); } catch {}
      this.proc = null;
    }
    this.readyPromise = null;
  }
}

module.exports = { WindowsNativeWorker };
