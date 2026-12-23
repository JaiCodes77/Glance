const { contextBridge, ipcRenderer } = require('electron');

function onChannel(channel, callback) {
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('glanceAPI', {
  submitQuery: (payload) => ipcRenderer.invoke('submit-query', payload),
  cancelQuery: () => ipcRenderer.invoke('cancel-query'),
  resetSession: () => ipcRenderer.invoke('reset-session'),
  recaptureScreen: () => ipcRenderer.invoke('recapture-screen'),
  getSettings: () => ipcRenderer.invoke('get-settings'),
  saveSettings: (patch) => ipcRenderer.invoke('save-settings', patch),
  hideWindow: () => ipcRenderer.send('hide-window'),
  resizeWindow: (dims) => ipcRenderer.send('resize-window', dims),
  setListeningState: (isListening) => ipcRenderer.send('set-listening-state', isListening),
  copyText: (text) => ipcRenderer.invoke('copy-text', text),

  onStartListening: (cb) => onChannel('start-listening', cb),
  onStopAndSend: (cb) => onChannel('stop-and-send', cb),
  onStartExplain: (cb) => onChannel('start-explain', cb),
  onStartStealth: (cb) => onChannel('start-stealth', cb),
  onOpenSettings: (cb) => onChannel('open-settings', cb),
  onTranscriptReady: (cb) => onChannel('transcript-ready', cb),
  onStreamFallback: (cb) => onChannel('stream-fallback', cb),
  onStreamChunk: (cb) => onChannel('stream-chunk', cb),
  onStreamDone: (cb) => onChannel('stream-done', cb),
  onStreamError: (cb) => onChannel('stream-error', cb),
  onSettingsUpdated: (cb) => onChannel('settings-updated', cb),
});
