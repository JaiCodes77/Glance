const path = require('path');
const { spawn } = require('child_process');
const { WindowsNativeWorker } = require('./win-worker');

const HELPER_PATH = path.resolve(__dirname, '..', 'bin', 'mac', 'glance-helper');

/**
 * macOS helper (Vision OCR + Accessibility selection). Same JSON protocol as the Windows one,
 * so only the process being launched differs. Speech-to-text has no native fallback here: Whisper only.
 */
class MacNativeWorker extends WindowsNativeWorker {
  constructor() {
    super('macOS');
  }

  _spawn() {
    const proc = spawn(HELPER_PATH, [], { stdio: ['pipe', 'pipe', 'pipe'] });
    proc.on('error', (err) => {
      console.error('[macOS helper] failed to start:', err.message);
      proc.emit('exit'); // Node skips 'exit' when a spawn fails; this makes pending calls fail fast
    });
    return proc;
  }
}

module.exports = { MacNativeWorker };
