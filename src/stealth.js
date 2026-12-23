const path = require('path');
const { IS_MAC } = require('./platform');

let macAddon = null;
if (IS_MAC) {
  try {
    macAddon = require(path.resolve(__dirname, '..', 'bin', 'mac', 'capture-exclusion.node'));
  } catch (err) {
    console.error('[stealth] capture-exclusion add-on not loaded:', err.message);
  }
}

function setMacCaptureExcluded(win, excluded) {
  if (!macAddon) return false;
  const windowId = Number(win.getMediaSourceId().split(':')[1]);
  return windowId > 0 && macAddon.setExcluded(windowId, excluded) === 0;
}

/**
 * Shows the window so the user sees it but screen shares and recordings do not.
 * Does not take focus, so the app being shared stays active.
 * Returns false when the window could not be hidden from every capture API.
 */
function showHiddenFromCapture(win) {
  win.setContentProtection(true);
  if (!IS_MAC) {
    win.showInactive();
    return true;
  }
  // The exclusion needs an on-screen window, so apply it while the window is still transparent
  win.setOpacity(0);
  win.showInactive();
  const hidden = setMacCaptureExcluded(win, true);
  win.setOpacity(1);
  return hidden;
}

function allowCapture(win) {
  win.setContentProtection(false);
  if (IS_MAC) setMacCaptureExcluded(win, false);
}

module.exports = { showHiddenFromCapture, allowCapture };
