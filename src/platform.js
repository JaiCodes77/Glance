const IS_MAC = process.platform === 'darwin';

/** Shows an Electron accelerator with the names printed on the user's keyboard. */
function formatHotkey(accelerator, isMac = IS_MAC) {
  if (!isMac) return accelerator;
  return String(accelerator || '')
    .replace(/\b(CommandOrControl|CmdOrCtrl|Command)\b/gi, 'Cmd')
    .replace(/\bAlt\b/gi, 'Option');
}

module.exports = { IS_MAC, formatHotkey };
