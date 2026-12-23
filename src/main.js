const fs = require('fs');
const path = require('path');
const {
  app,
  BrowserWindow,
  globalShortcut,
  ipcMain,
  clipboard,
  screen,
  session,
  shell,
  systemPreferences,
} = require('electron');

const { ConfigStore } = require('./config');
const { captureActiveScreen } = require('./capture');
const { OpenRouterService, FREE_MODEL_CATALOG, shortModelName } = require('./openrouter');
const { IS_MAC, formatHotkey } = require('./platform');
const { WindowsNativeWorker } = require('./win-worker');
const { MacNativeWorker } = require('./mac-worker');
const { showHiddenFromCapture, allowCapture } = require('./stealth');
const { WhisperSttService } = require('./whisper-stt');
const { createTray } = require('./tray');

const DEFAULT_WIDTH = 468;
const DEFAULT_HEIGHT = 112;
const MARGIN = 16;

let overlayWindow = null;
let trayController = null;
let configStore = null;
let aiService = null;
let winWorker = null;
let whisperStt = null;

let isListening = false;
let isBusyCapturing = false;
let isQuitting = false;
let stealthMode = false; // true while the popup belongs to a stealth answer and must stay out of screen shares
let accessibilityPrompted = false;
let activeHotkeys = { hotkeyAsk: 'Alt+Space', hotkeyExplain: 'Alt+E', hotkeyStealth: 'Alt+Z' };

// Holds the in-flight background OCR + selection promise for the latest screen capture
let latestScreenContextPromise = null;
let latestScreenContext = { ocrText: '', nearbyText: '', cursorLine: '', selectedText: '', ocrMs: 0 };

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function computeWindowPosition(display, cursor, winW, winH) {
  const wa = display.workArea;
  const offsetX = 24;
  const offsetY = 26;

  let x = cursor.screenX + offsetX;
  let y = cursor.screenY + offsetY;

  if (x + winW + MARGIN > wa.x + wa.width) {
    x = cursor.screenX - winW - offsetX;
  }
  if (y + winH + MARGIN > wa.y + wa.height) {
    y = cursor.screenY - winH - offsetY;
  }

  x = Math.max(wa.x + MARGIN, Math.min(x, wa.x + wa.width - winW - MARGIN));
  y = Math.max(wa.y + MARGIN, Math.min(y, wa.y + wa.height - winH - MARGIN));

  return { x: Math.round(x), y: Math.round(y) };
}

function clampWindowToCurrentDisplay(win, width, height) {
  const bounds = win.getBounds();
  const center = {
    x: bounds.x + Math.round(bounds.width / 2),
    y: bounds.y + Math.round(bounds.height / 2),
  };
  const display = screen.getDisplayNearestPoint(center);
  const wa = display.workArea;

  const w = Math.min(width, wa.width - MARGIN * 2);
  const h = Math.min(height, wa.height - MARGIN * 2);

  let x = bounds.x;
  let y = bounds.y;

  if (x + w + MARGIN > wa.x + wa.width) {
    x = wa.x + wa.width - w - MARGIN;
  }
  if (y + h + MARGIN > wa.y + wa.height) {
    y = wa.y + wa.height - h - MARGIN;
  }
  x = Math.max(wa.x + MARGIN, x);
  y = Math.max(wa.y + MARGIN, y);

  win.setBounds({ x: Math.round(x), y: Math.round(y), width: Math.round(w), height: Math.round(h) }, false);
}

function createOverlayWindow() {
  const win = new BrowserWindow({
    width: DEFAULT_WIDTH,
    height: DEFAULT_HEIGHT,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    // A macOS panel floats over full-screen apps and takes typing without deactivating the app underneath
    ...(IS_MAC ? { type: 'panel' } : {}),
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  win.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      isListening = false;
      aiService.cancelActiveRequest();
      win.hide();
    }
  });

  return win;
}

function positionOverlay(display, cursor, width, height) {
  const pos = computeWindowPosition(display, cursor, width, height);
  overlayWindow.setBounds(
    { x: pos.x, y: pos.y, width: Math.round(width), height: Math.round(height) },
    false
  );
  overlayWindow.setAlwaysOnTop(true, 'screen-saver');
}

function showOverlayAt(display, cursor, width = DEFAULT_WIDTH, height = DEFAULT_HEIGHT) {
  if (!overlayWindow || overlayWindow.isDestroyed()) return;
  if (stealthMode) {
    stealthMode = false;
    allowCapture(overlayWindow);
  }
  positionOverlay(display, cursor, width, height);
  overlayWindow.show();
  overlayWindow.focus();
}

function showStealthOverlayAt(display, cursor, width, height) {
  stealthMode = true;
  positionOverlay(display, cursor, width, height);
  return showHiddenFromCapture(overlayWindow);
}

function showOverlayDefault() {
  if (!overlayWindow || overlayWindow.isDestroyed()) return;
  const cursor = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursor);
  const wa = display.workArea;
  const bounds = overlayWindow.getBounds();
  const x = Math.round(wa.x + wa.width - bounds.width - 28);
  const y = Math.round(wa.y + 44);
  overlayWindow.setPosition(x, y, false);
  overlayWindow.setAlwaysOnTop(true, 'screen-saver');
  overlayWindow.show();
  overlayWindow.focus();
}

// Without this permission macOS returns only the wallpaper, or nothing, instead of raising an error
async function requireMacScreenPermission() {
  if (!IS_MAC || systemPreferences.getMediaAccessStatus('screen') === 'granted') return;
  await captureActiveScreen().catch(() => {}); // Makes macOS show its prompt and list the app in Settings
  shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
  throw new Error(
    'Screen Recording is off. Turn it on for Glance (or your terminal, if you used npm start) in System Settings > Privacy & Security > Screen & System Audio Recording, then restart Glance.'
  );
}

// macOS records silence instead of failing when the microphone is blocked
async function requireMacMicPermission() {
  if (!IS_MAC || (await systemPreferences.askForMediaAccess('microphone'))) return;
  throw new Error('Microphone is off. Turn it on for Glance in System Settings > Privacy & Security > Microphone.');
}

async function captureScreenAndStartOcr() {
  await requireMacScreenPermission();

  // Read any selected text BEFORE hiding/focusing our own overlay so Chrome/X remains focused
  const selectionPromise = winWorker.getSelectedText();

  const wasVisible = overlayWindow && !overlayWindow.isDestroyed() && overlayWindow.isVisible();
  if (wasVisible) {
    overlayWindow.hide();
    await sleep(28);
  }

  const capture = await captureActiveScreen();
  const selectedText = await selectionPromise;

  // Kick off warm WinRT OCR immediately in background (finishes in ~80-120ms while user speaks!)
  const cursorPxX = Math.round(capture.cursor.relX * capture.width);
  const cursorPxY = Math.round(capture.cursor.relY * capture.height);

  latestScreenContext = { ocrText: '', nearbyText: '', cursorLine: '', selectedText, ocrMs: 0 };
  latestScreenContextPromise = winWorker
    .ocrJpegBase64(capture.base64Jpeg, cursorPxX, cursorPxY)
    .then((ocr) => {
      latestScreenContext = {
        ocrText: ocr?.text || '',
        nearbyText: ocr?.nearbyText || '',
        cursorLine: ocr?.cursorLine || '',
        selectedText,
        ocrMs: ocr?.ms || 0,
      };
      return latestScreenContext;
    })
    .catch((err) => {
      console.error('[ocr] failed:', err.message);
      return latestScreenContext;
    });

  return { capture, selectedText };
}

async function handleAskHotkey() {
  if (!overlayWindow || overlayWindow.isDestroyed()) return;

  if (isListening && overlayWindow.isVisible()) {
    overlayWindow.webContents.send('stop-and-send');
    return;
  }

  if (isBusyCapturing) return;
  isBusyCapturing = true;

  try {
    configStore.reloadFromEnv();
    const settings = configStore.getAll();
    aiService.configure(settings.apiKey);

    // Wake Whisper immediately while the user speaks (loads from local cache in ~1s with 0ms idle RAM!)
    if (whisperStt) {
      whisperStt.warmUp().catch(() => {});
    }

    await requireMacMicPermission();
    const { capture, selectedText } = await captureScreenAndStartOcr();
    aiService.resetSession();

    showOverlayAt(capture.display, capture.cursor, DEFAULT_WIDTH, 118);
    isListening = true;
    overlayWindow.webContents.send('start-listening', {
      capture,
      selectedText,
      settings: getEnrichedPublicSettings(),
    });
  } catch (err) {
    console.error('[main] Ask hotkey error:', err);
    showOverlayDefault();
    overlayWindow.webContents.send('stream-error', {
      requestId: null,
      message: err.message || 'Failed to capture screen.',
    });
  } finally {
    isBusyCapturing = false;
  }
}

async function handleExplainHotkey() {
  if (!overlayWindow || overlayWindow.isDestroyed() || isBusyCapturing) return;
  isBusyCapturing = true;
  isListening = false;

  // Reading highlighted text needs Accessibility on macOS; without it Glance uses the line under the cursor
  if (IS_MAC && !accessibilityPrompted) {
    accessibilityPrompted = true;
    systemPreferences.isTrustedAccessibilityClient(true);
  }

  try {
    configStore.reloadFromEnv();
    const settings = configStore.getAll();
    aiService.configure(settings.apiKey);

    // Wake Whisper immediately while the user speaks (loads from local cache in ~1s with 0ms idle RAM!)
    if (whisperStt) {
      whisperStt.warmUp().catch(() => {});
    }

    const { capture, selectedText } = await captureScreenAndStartOcr();
    aiService.resetSession();

    showOverlayAt(capture.display, capture.cursor, DEFAULT_WIDTH, 220);
    overlayWindow.webContents.send('start-explain', {
      capture,
      selectedText,
      settings: getEnrichedPublicSettings(),
    });
  } catch (err) {
    console.error('[main] Explain hotkey error:', err);
    showOverlayDefault();
    overlayWindow.webContents.send('stream-error', {
      requestId: null,
      message: err.message || 'Failed to capture screen.',
    });
  } finally {
    isBusyCapturing = false;
  }
}

async function handleStealthHotkey() {
  if (!overlayWindow || overlayWindow.isDestroyed()) return;

  // The stealth popup never takes focus, so Esc does not reach it: a second press hides it
  if (stealthMode && overlayWindow.isVisible()) {
    aiService.cancelActiveRequest();
    overlayWindow.hide();
    return;
  }

  if (isBusyCapturing) return;
  isBusyCapturing = true;
  isListening = false;

  try {
    configStore.reloadFromEnv();
    const settings = configStore.getAll();
    aiService.configure(settings.apiKey);

    const { capture, selectedText } = await captureScreenAndStartOcr();
    aiService.resetSession();

    const hidden = showStealthOverlayAt(capture.display, capture.cursor, DEFAULT_WIDTH, 220);
    overlayWindow.webContents.send('start-stealth', {
      capture,
      selectedText,
      hidden,
      settings: getEnrichedPublicSettings(),
    });
  } catch (err) {
    console.error('[main] Stealth hotkey error:', err);
    const cursor = screen.getCursorScreenPoint();
    showStealthOverlayAt(screen.getDisplayNearestPoint(cursor), { screenX: cursor.x, screenY: cursor.y }, DEFAULT_WIDTH, 220);
    overlayWindow.webContents.send('stream-error', {
      requestId: null,
      message: err.message || 'Failed to capture screen.',
    });
  } finally {
    isBusyCapturing = false;
  }
}

function tryRegisterShortcut(preferred, fallbacks, handler) {
  const candidates = [preferred, ...fallbacks].filter(Boolean);
  for (const accel of candidates) {
    try {
      if (globalShortcut.register(accel, handler)) {
        return accel;
      }
    } catch {
      // Invalid accelerator string — try next fallback
    }
  }
  return null;
}

function registerHotkeys() {
  globalShortcut.unregisterAll();
  const cfg = configStore.getAll();

  const registeredAsk = tryRegisterShortcut(
    cfg.hotkeyAsk,
    ['Alt+Space', 'Ctrl+Shift+Space', 'Alt+Q'],
    () => handleAskHotkey()
  );

  const registeredExplain = tryRegisterShortcut(
    cfg.hotkeyExplain,
    ['Alt+E', 'Ctrl+Shift+E'],
    () => handleExplainHotkey()
  );

  const registeredStealth = tryRegisterShortcut(
    cfg.hotkeyStealth,
    ['Alt+Z', 'Ctrl+Shift+Z'],
    () => handleStealthHotkey()
  );

  activeHotkeys = {
    hotkeyAsk: registeredAsk || cfg.hotkeyAsk,
    hotkeyExplain: registeredExplain || cfg.hotkeyExplain,
    hotkeyStealth: registeredStealth || cfg.hotkeyStealth,
  };
  for (const key of Object.keys(activeHotkeys)) {
    activeHotkeys[key] = formatHotkey(activeHotkeys[key]);
  }

  if (trayController) {
    trayController.refreshMenu(activeHotkeys);
  }

  console.log(
    `[glance] Ready. Voice + Screen: ${activeHotkeys.hotkeyAsk} | Explain Highlight: ${activeHotkeys.hotkeyExplain} | Stealth: ${activeHotkeys.hotkeyStealth}`
  );
}

function getEnrichedPublicSettings() {
  return {
    ...configStore.getPublicSettings(),
    activeHotkeyAsk: activeHotkeys.hotkeyAsk,
    activeHotkeyExplain: activeHotkeys.hotkeyExplain,
    activeHotkeyStealth: activeHotkeys.hotkeyStealth,
    modelCatalog: FREE_MODEL_CATALOG,
  };
}

function formatOpenRouterError(err) {
  const raw = err?.message || String(err || 'Unknown error');
  if (/401|403|invalid api key|unauthorized/i.test(raw)) {
    return 'Invalid OpenRouter API key. Open Settings (gear icon) and verify your key.';
  }
  if (/ENOTFOUND|ECONNREFUSED|fetch failed|network/i.test(raw)) {
    return 'Network error: could not reach OpenRouter.';
  }
  return raw;
}

function registerIpcHandlers() {
  ipcMain.handle('get-settings', () => {
    configStore.reloadFromEnv();
    aiService.configure(configStore.getAll().apiKey);
    return getEnrichedPublicSettings();
  });

  ipcMain.handle('save-settings', (_event, patch) => {
    const prev = configStore.getAll();
    const updated = configStore.update(patch || {});
    aiService.configure(updated.apiKey);

    if (
      updated.hotkeyAsk !== prev.hotkeyAsk ||
      updated.hotkeyExplain !== prev.hotkeyExplain ||
      updated.hotkeyStealth !== prev.hotkeyStealth
    ) {
      registerHotkeys();
    }

    const pub = getEnrichedPublicSettings();
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.webContents.send('settings-updated', pub);
    }
    return pub;
  });

  ipcMain.handle('submit-query', async (_event, payload) => {
    const {
      requestId,
      screenshotJpegBase64,
      audioWavBase64,
      textPrompt,
      mode,
      includeScreen,
      resetHistory,
    } = payload || {};

    configStore.reloadFromEnv();
    const settings = configStore.getAll();
    aiService.configure(settings.apiKey);

    if (resetHistory) {
      aiService.resetSession();
    }

    try {
      // Run Speech-to-Text (if voice recorded) and await background WinRT OCR in parallel!
      let userQuestion = (textPrompt || '').trim();
      let sttMs = 0;

      const [sttResult, screenCtx] = await Promise.all([
        audioWavBase64
          ? whisperStt
              .transcribeWavBase64(audioWavBase64)
              .catch(async (err) => {
                console.error('[whisper] failed, falling back to the native recognizer:', err.message);
                return winWorker.transcribeWavBase64(audioWavBase64).catch(() => ({ text: '', ms: 0 }));
              })
          : Promise.resolve(null),
        includeScreen && latestScreenContextPromise
          ? latestScreenContextPromise
          : Promise.resolve(null),
      ]);

      if (sttResult && sttResult.text) {
        userQuestion = sttResult.text;
        sttMs = sttResult.ms || 0;
        if (overlayWindow && !overlayWindow.isDestroyed()) {
          overlayWindow.webContents.send('transcript-ready', {
            requestId,
            transcript: userQuestion,
            sttMs,
          });
        }
      } else if (audioWavBase64 && !userQuestion) {
        if (overlayWindow && !overlayWindow.isDestroyed()) {
          overlayWindow.webContents.send('transcript-ready', {
            requestId,
            transcript: '(Explaining line at cursor)',
            sttMs: 0,
          });
        }
      }

      const ctx = includeScreen ? (screenCtx || latestScreenContext) : { ocrText: '', nearbyText: '', cursorLine: '', selectedText: '', ocrMs: 0 };

      const result = await aiService.streamAnswer({
        primaryModel: settings.primaryModel,
        fallbackModel1: settings.fallbackModel1,
        fallbackModel2: settings.fallbackModel2,
        sendScreenshotImage: settings.sendScreenshotImage && includeScreen,
        screenshotJpegBase64: includeScreen ? screenshotJpegBase64 : null,
        ocrText: ctx.ocrText,
        nearbyText: ctx.nearbyText,
        cursorLine: ctx.cursorLine,
        selectedText: ctx.selectedText,
        userQuestion,
        mode,
        stealth: stealthMode, // Also covers typed and spoken follow-ups to a stealth answer
        onFallback: (info) => {
          if (overlayWindow && !overlayWindow.isDestroyed()) {
            overlayWindow.webContents.send('stream-fallback', {
              requestId,
              ...info,
            });
          }
        },
        onChunk: (delta, fullText, firstTokenMs, routedModel) => {
          if (overlayWindow && !overlayWindow.isDestroyed()) {
            overlayWindow.webContents.send('stream-chunk', {
              requestId,
              delta,
              fullText,
              firstTokenMs,
              model: shortModelName(routedModel),
            });
          }
        },
      });

      if (!result.aborted && overlayWindow && !overlayWindow.isDestroyed()) {
        overlayWindow.webContents.send('stream-done', {
          requestId,
          text: result.text,
          firstTokenMs: result.firstTokenMs,
          totalMs: result.totalMs,
          sttMs,
          ocrMs: ctx.ocrMs || 0,
          model: shortModelName(result.model),
          usedFallback: Boolean(result.usedFallback),
          usedVision: Boolean(result.usedVision),
        });
      }

      return { ok: true, ...result };
    } catch (err) {
      const message = formatOpenRouterError(err);
      if (overlayWindow && !overlayWindow.isDestroyed()) {
        overlayWindow.webContents.send('stream-error', {
          requestId,
          message,
        });
      }
      return { ok: false, error: message };
    }
  });

  ipcMain.handle('cancel-query', () => {
    isListening = false;
    aiService.cancelActiveRequest();
    return { ok: true };
  });

  ipcMain.handle('reset-session', () => {
    aiService.resetSession();
    return { ok: true };
  });

  ipcMain.handle('recapture-screen', async () => {
    const { capture } = await captureScreenAndStartOcr();
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.show();
      overlayWindow.focus();
    }
    return capture;
  });

  ipcMain.handle('copy-text', (_event, text) => {
    clipboard.writeText(String(text || ''));
    return { ok: true };
  });

  ipcMain.on('hide-window', () => {
    isListening = false;
    aiService.cancelActiveRequest();
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.hide();
    }
  });

  ipcMain.on('resize-window', (_event, dims) => {
    if (!overlayWindow || overlayWindow.isDestroyed()) return;
    const width = Math.max(360, Math.min(620, Math.round(dims?.width || DEFAULT_WIDTH)));
    const height = Math.max(76, Math.min(620, Math.round(dims?.height || DEFAULT_HEIGHT)));
    clampWindowToCurrentDisplay(overlayWindow, width, height);
  });

  ipcMain.on('set-listening-state', (_event, listening) => {
    isListening = Boolean(listening);
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      showOverlayDefault();
    }
  });

  app.setAppUserModelId('com.glance.assistant');

  if (IS_MAC) {
    app.dock.hide(); // Menu bar app: no Dock icon
    app.on('activate', () => {
      if (overlayWindow && !overlayWindow.isDestroyed()) showOverlayDefault();
    });
  }

  app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
      if (permission === 'media' || permission === 'audioCapture') {
        callback(true);
      } else {
        callback(false);
      }
    });

    const userDataDir = app.getPath('userData');
    configStore = new ConfigStore(userDataDir);
    aiService = new OpenRouterService();
    aiService.configure(configStore.getAll().apiKey);

    // Pre-warm lightweight native OCR helper; Whisper stays asleep (0 MB RAM) until Alt+Space is pressed and auto-sleeps after 5m idle
    winWorker = IS_MAC ? new MacNativeWorker() : new WindowsNativeWorker();
    winWorker.start().then((caps) => {
      console.log(`[glance] ${winWorker.label} native helper ready (OCR=${caps.hasOcr}, SAPI=${caps.hasStt})`);
    });

    // Prefer persistent userData models cache when packaged (or dev .models-cache if present)
    const devModelCache = path.resolve(__dirname, '..', '.models-cache');
    const userModelCache = path.join(userDataDir, 'models-cache');
    const whisperCacheDir = !app.isPackaged && fs.existsSync(devModelCache) ? devModelCache : userModelCache;

    whisperStt = new WhisperSttService({ cacheDir: whisperCacheDir });
    console.log('[glance] Whisper STT ready (lazy wake on Alt+Space, auto-sleep after 5m idle)');

    overlayWindow = createOverlayWindow();
    registerIpcHandlers();

    trayController = createTray({
      hotkeys: activeHotkeys,
      onAsk: () => handleAskHotkey(),
      onExplain: () => handleExplainHotkey(),
      onStealth: () => handleStealthHotkey(),
      onToggleOverlay: () => {
        if (!overlayWindow || overlayWindow.isDestroyed()) return;
        if (overlayWindow.isVisible()) {
          isListening = false;
          overlayWindow.hide();
        } else {
          showOverlayDefault();
        }
      },
      onOpenSettings: () => {
        if (!overlayWindow || overlayWindow.isDestroyed()) return;
        showOverlayDefault();
        overlayWindow.webContents.send('open-settings', getEnrichedPublicSettings());
      },
      getAutoStartEnabled: () => {
        try {
          return app.getLoginItemSettings().openAtLogin;
        } catch {
          return false;
        }
      },
      onToggleAutoStart: (enabled) => {
        try {
          app.setLoginItemSettings({ openAtLogin: Boolean(enabled) });
        } catch (err) {
          console.error('[glance] Failed to update startup setting:', err.message);
        }
      },
      onQuit: () => {
        isQuitting = true;
        app.quit();
      },
    });

    registerHotkeys();

    overlayWindow.webContents.once('did-finish-load', () => {
      const pub = getEnrichedPublicSettings();
      overlayWindow.webContents.send('settings-updated', pub);
      if (!pub.hasApiKey) {
        showOverlayDefault();
        overlayWindow.webContents.send('open-settings', pub);
      }
    });
  });

  // Quits that do not come from our tray menu (Cmd+Q, shutdown, macOS "Quit & Reopen" after granting a
  // permission) would otherwise be cancelled by the overlay's hide-instead-of-close handler
  app.on('before-quit', () => {
    isQuitting = true;
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    if (winWorker) {
      winWorker.dispose();
    }
    if (whisperStt) {
      whisperStt.dispose();
    }
  });

  app.on('window-all-closed', () => {
    // Keep running in the system tray / menu bar
  });
}
