(function () {
  const api = window.glanceAPI;
  const { VoiceRecorder } = window.GlanceAudio;
  const { renderMarkdown } = window.GlanceMarkdown;

  const MODAL_WIDTH = 468;
  const SPEED_STEPS = [1, 1.25, 1.5, 1.75, 2];

  const modalEl = document.getElementById('modal');
  const statusDot = document.getElementById('status-dot');
  const statusBadge = document.getElementById('status-badge');

  const btnSpeak = document.getElementById('btn-speak');
  const speakLabel = document.getElementById('speak-label');
  const iconSpeaker = btnSpeak.querySelector('.icon-speaker');
  const iconStop = btnSpeak.querySelector('.icon-stop');
  const btnSpeed = document.getElementById('btn-speed');
  const speedLabel = document.getElementById('speed-label');
  const btnCopy = document.getElementById('btn-copy');
  const btnPreview = document.getElementById('btn-preview');
  const btnSettings = document.getElementById('btn-settings');
  const btnClose = document.getElementById('btn-close');

  const previewWrap = document.getElementById('preview-wrap');
  const previewImg = document.getElementById('preview-img');

  const viewListening = document.getElementById('view-listening');
  const viewAnswer = document.getElementById('view-answer');
  const viewIdle = document.getElementById('view-idle');
  const viewSettings = document.getElementById('view-settings');

  const waveformBars = Array.from(document.querySelectorAll('#waveform span'));
  const listeningPrompt = document.getElementById('listening-prompt');
  const hintHotkey = document.getElementById('hint-hotkey');
  const btnSendVoice = document.getElementById('btn-send-voice');
  const btnExplainNow = document.getElementById('btn-explain-now');

  const questionChip = document.getElementById('question-chip');
  const answerScroll = document.getElementById('answer-scroll');
  const answerLoader = document.getElementById('answer-loader');
  const loaderText = document.getElementById('loader-text');
  const answerContent = document.getElementById('answer-content');
  const answerError = document.getElementById('answer-error');
  const latencyBadge = document.getElementById('latency-badge');
  const ttsStatus = document.getElementById('tts-status');

  const followupForm = document.getElementById('followup-form');
  const followupInput = document.getElementById('followup-input');
  const btnFollowupMic = document.getElementById('btn-followup-mic');
  const btnRecapture = document.getElementById('btn-recapture');

  const idleHotkeyAsk = document.getElementById('idle-hotkey-ask');
  const idleHotkeyExplain = document.getElementById('idle-hotkey-explain');
  const idleHotkeyStealth = document.getElementById('idle-hotkey-stealth');

  const settingsForm = document.getElementById('settings-form');
  const inputApiKey = document.getElementById('input-apikey');
  const apiKeyStatus = document.getElementById('apikey-status');
  const selectPrimary = document.getElementById('select-primary');
  const selectFallback1 = document.getElementById('select-fallback-1');
  const selectFallback2 = document.getElementById('select-fallback-2');
  const inputHotkeyAsk = document.getElementById('input-hotkey-ask');
  const inputHotkeyExplain = document.getElementById('input-hotkey-explain');
  const inputHotkeyStealth = document.getElementById('input-hotkey-stealth');
  const inputSilence = document.getElementById('input-silence');
  const selectSpeechRate = document.getElementById('select-speech-rate');
  const checkVad = document.getElementById('check-vad');
  const checkVision = document.getElementById('check-vision');
  const settingsSavedMsg = document.getElementById('settings-saved-msg');
  const btnSettingsCancel = document.getElementById('btn-settings-cancel');

  const recorder = new VoiceRecorder();
  let settings = {
    hasApiKey: false,
    primaryModel: 'nvidia/nemotron-3.5-super-vl:free',
    fallbackModel1: 'z-ai/glm-5.3:free',
    fallbackModel2: 'google/gemma-4-26b-a4b-it:free',
    sendScreenshotImage: false,
    activeHotkeyAsk: 'Alt+Space',
    activeHotkeyExplain: 'Alt+E',
    activeHotkeyStealth: 'Alt+Z',
    autoStopOnSilence: true,
    silenceMs: 1100,
    drawCursorReticle: true,
    speechRate: 1.0,
    modelCatalog: [],
  };

  let currentView = 'idle';
  let previousView = 'idle';
  let currentCapture = null;
  let annotatedImageBase64 = null;
  let annotatedImagePromise = null;
  let activeRequestId = 0;
  let latestAnswerText = '';
  let isFollowupVoice = false;
  let hasFreshRecapture = false;
  let isSpeaking = false;

  function syncWindowHeight() {
    requestAnimationFrame(() => {
      const rect = modalEl.getBoundingClientRect();
      const targetHeight = Math.ceil(rect.height + 14);
      api.resizeWindow({ width: MODAL_WIDTH, height: targetHeight });
    });
  }

  const resizeObserver = new ResizeObserver(() => syncWindowHeight());
  resizeObserver.observe(modalEl);

  function setStatus(state, label) {
    statusDot.className = `status-dot ${state}`;
    statusBadge.textContent = label;
  }

  function showQuestionChip(text) {
    if (text && text.trim()) {
      questionChip.textContent = text.trim();
      questionChip.classList.remove('hidden');
    } else {
      questionChip.textContent = '';
      questionChip.classList.add('hidden');
    }
  }

  function formatSpeedLabel(rate) {
    const r = Number(rate) || 1;
    return `${r}x`;
  }

  function updateSpeedUi() {
    const label = formatSpeedLabel(settings.speechRate);
    speedLabel.textContent = label;
    if (selectSpeechRate) {
      const nearest = SPEED_STEPS.reduce((best, step) =>
        Math.abs(step - (Number(settings.speechRate) || 1)) < Math.abs(best - (Number(settings.speechRate) || 1))
          ? step
          : best
      );
      selectSpeechRate.value = String(nearest);
    }
  }

  function showView(view) {
    if (view === 'settings' && currentView !== 'settings') {
      previousView = currentView;
    }
    currentView = view;

    viewListening.classList.toggle('hidden', view !== 'listening');
    viewAnswer.classList.toggle('hidden', view !== 'answer');
    viewIdle.classList.toggle('hidden', view !== 'idle');
    viewSettings.classList.toggle('hidden', view !== 'settings');
    btnSettings.classList.toggle('active', view === 'settings');

    const hasAnswerActions = view === 'answer' && Boolean(latestAnswerText);
    btnSpeak.classList.toggle('hidden', !hasAnswerActions);
    btnSpeed.classList.toggle('hidden', !hasAnswerActions);
    btnCopy.classList.toggle('hidden', !hasAnswerActions);
    btnPreview.classList.toggle('hidden', !(currentCapture && (view === 'answer' || view === 'listening')));

    if (view !== 'answer' && view !== 'listening') {
      previewWrap.classList.add('hidden');
      btnPreview.classList.remove('active');
    }

    syncWindowHeight();
  }

  function annotateCaptureWithCursor(capture, drawReticle) {
    if (!capture || !capture.base64Jpeg) return Promise.resolve(null);
    if (!drawReticle || !capture.cursor) {
      return Promise.resolve(capture.base64Jpeg);
    }

    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = img.width;
          canvas.height = img.height;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0);

          const cx = capture.cursor.relX * img.width;
          const cy = capture.cursor.relY * img.height;

          ctx.save();
          ctx.beginPath();
          ctx.arc(cx, cy, 22, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(134, 239, 172, 0.35)';
          ctx.lineWidth = 6;
          ctx.stroke();

          ctx.beginPath();
          ctx.arc(cx, cy, 18, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(134, 239, 172, 0.95)';
          ctx.lineWidth = 2.5;
          ctx.stroke();
          ctx.restore();

          const dataUrl = canvas.toDataURL('image/jpeg', 0.84);
          resolve(dataUrl.split(',')[1]);
        } catch {
          resolve(capture.base64Jpeg);
        }
      };
      img.onerror = () => resolve(capture.base64Jpeg);
      img.src = `data:image/jpeg;base64,${capture.base64Jpeg}`;
    });
  }

  function prepareCapture(capture) {
    currentCapture = capture;
    annotatedImageBase64 = null;
    annotatedImagePromise = annotateCaptureWithCursor(capture, settings.drawCursorReticle).then(
      (b64) => {
        annotatedImageBase64 = b64;
        if (b64) {
          previewImg.src = `data:image/jpeg;base64,${b64}`;
        }
        return b64;
      }
    );
  }

  function updateWaveform(level) {
    const weights = [0.45, 0.72, 0.95, 1.0, 0.9, 0.68, 0.42];
    const jitter = () => 0.85 + Math.random() * 0.3;
    waveformBars.forEach((bar, idx) => {
      const h = Math.max(5, Math.min(25, Math.round(5 + level * 21 * weights[idx] * jitter())));
      bar.style.height = `${h}px`;
    });
  }

  function resetWaveform() {
    waveformBars.forEach((bar) => {
      bar.style.height = '6px';
    });
  }

  // --- On-Demand Read Aloud (Female Voice + 1x..2x Speed Control) ---

  function pickFemaleEnglishVoice() {
    if (!('speechSynthesis' in window)) return null;
    const voices = window.speechSynthesis.getVoices() || [];
    if (voices.length === 0) return null;

    const english = voices.filter((v) => /^en/i.test(v.lang));
    const pool = english.length > 0 ? english : voices;

    // 1. Natural / Online female voices first (Windows 11 / Edge neural voices if available)
    const neuralFemale = pool.find((v) =>
      /(Aria|Jenny|Emma|Ava|Sonia|Michelle|Natasha|Libby|Clara|Ana)/i.test(v.name)
    );
    if (neuralFemale) return neuralFemale;

    // 2. Classic Windows / macOS / Chrome female voices (Microsoft Zira, Hazel, Samantha, etc.)
    const desktopFemale = pool.find((v) =>
      /(Zira|Hazel|Susan|Catherine|Linda|Heera|Samantha|Victoria|Female|Google US English)/i.test(v.name)
    );
    if (desktopFemale) return desktopFemale;

    // 3. Fallback: any English voice that isn't a known male voice
    const nonMale = pool.find(
      (v) => !/(David|Mark|George|Guy|Ryan|Andrew|Brian|Christopher|Eric|Roger|Steffan|Richard|Sean|Ravi|James|Male)/i.test(v.name)
    );
    return nonMale || pool[0];
  }

  function stopSpeaking() {
    if ('speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {}
    }
    isSpeaking = false;
    updateSpeakButtonUi();
    ttsStatus.textContent = '';
    if (currentView === 'answer' && latestAnswerText) {
      setStatus('ready', 'Done');
    }
  }

  function updateSpeakButtonUi() {
    btnSpeak.classList.toggle('speaking', isSpeaking);
    iconSpeaker.classList.toggle('hidden', isSpeaking);
    iconStop.classList.toggle('hidden', !isSpeaking);
    speakLabel.textContent = isSpeaking ? 'Stop' : 'Listen';
  }

  function stripMarkdownForSpeech(md) {
    return String(md || '')
      .replace(/```[\s\S]*?```/g, ' code snippet. ')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/(\*\*|__)(.*?)\1/g, '$2')
      .replace(/(\*|_)(.*?)\1/g, '$2')
      .replace(/^#{1,6}\s+/gm, '')
      .replace(/^\s*[-*+•]\s+/gm, '')
      .replace(/\n+/g, ' ')
      .trim();
  }

  function startSpeakingText(text) {
    if (!text) return;
    if (!('speechSynthesis' in window)) {
      ttsStatus.textContent = 'Speech unavailable';
      return;
    }

    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(stripMarkdownForSpeech(text));
    const voice = pickFemaleEnglishVoice();
    if (voice) {
      utter.voice = voice;
    }
    const rate = Math.max(0.8, Math.min(2.0, Number(settings.speechRate) || 1));
    utter.rate = rate;

    const shortVoice = voice ? voice.name.replace(/Microsoft\s+|\s+Desktop|\s+Online.*$/gi, '').trim() : 'Female';

    utter.onstart = () => {
      isSpeaking = true;
      updateSpeakButtonUi();
      setStatus('speaking', `Reading ${rate}x`);
      ttsStatus.textContent = `${shortVoice} · ${rate}x`;
    };
    utter.onend = () => stopSpeaking();
    utter.onerror = () => stopSpeaking();

    isSpeaking = true;
    updateSpeakButtonUi();
    window.speechSynthesis.speak(utter);
  }

  function handleSpeakClick() {
    if (isSpeaking) {
      stopSpeaking();
      return;
    }
    startSpeakingText(latestAnswerText);
  }

  async function handleSpeedCycle() {
    const cur = Number(settings.speechRate) || 1;
    const idx = SPEED_STEPS.findIndex((s) => Math.abs(s - cur) < 0.05);
    const nextRate = SPEED_STEPS[(idx + 1) % SPEED_STEPS.length];
    settings.speechRate = nextRate;
    updateSpeedUi();
    await api.saveSettings({ speechRate: nextRate });

    // If currently reading aloud, smoothly restart at the new speed
    if (isSpeaking && latestAnswerText) {
      startSpeakingText(latestAnswerText);
    }
  }

  // --- Query & Streaming Flow ---

  async function dispatchQuery({
    audioWavBase64 = null,
    textPrompt = '',
    mode = 'voice',
    includeScreen = true,
    resetHistory = false,
    chipLabel = '',
  }) {
    stopSpeaking();

    const requestId = ++activeRequestId;
    latestAnswerText = '';

    answerContent.innerHTML = '';
    answerContent.classList.add('streaming');
    answerError.classList.add('hidden');
    answerError.textContent = '';
    answerLoader.classList.remove('hidden');
    loaderText.textContent = audioWavBase64 ? 'Transcribing voice (Whisper)…' : 'Reading screen…';
    latencyBadge.textContent = '';
    ttsStatus.textContent = '';
    showQuestionChip(chipLabel);

    setStatus('thinking', mode === 'explain' ? 'Analyzing…' : 'Thinking…');
    showView('answer');
    btnSpeak.classList.add('hidden');
    btnSpeed.classList.add('hidden');
    btnCopy.classList.add('hidden');

    let screenshotJpegBase64 = null;
    if (includeScreen && settings.sendScreenshotImage) {
      screenshotJpegBase64 = annotatedImageBase64 || (annotatedImagePromise ? await annotatedImagePromise : null);
    }

    if (requestId !== activeRequestId) return;

    await api.submitQuery({
      requestId,
      screenshotJpegBase64,
      audioWavBase64,
      textPrompt,
      mode,
      includeScreen,
      resetHistory,
    });
  }

  async function beginListening({ capture, followup = false }) {
    stopSpeaking();
    isFollowupVoice = followup;

    if (!settings.hasApiKey) {
      openSettingsPanel();
      return;
    }

    if (capture) {
      prepareCapture(capture);
    }

    listeningPrompt.textContent = followup
      ? 'Listening… ask your follow-up'
      : 'Listening… ask about your screen';
    btnExplainNow.classList.toggle('hidden', followup);
    setStatus('listening', 'Listening');
    showView('listening');
    api.setListeningState(true);

    try {
      await recorder.start({
        autoStopOnSilence: settings.autoStopOnSilence,
        silenceMs: settings.silenceMs,
        onLevel: (level, hasSpeech) => {
          updateWaveform(level);
          if (hasSpeech) {
            listeningPrompt.textContent = 'Hearing you…';
          }
        },
        onAutoStop: (audioResult) => {
          finishVoiceAndSend(audioResult);
        },
      });
    } catch (err) {
      api.setListeningState(false);
      resetWaveform();
      setStatus('error', 'Mic error');
      showView('answer');
      answerLoader.classList.add('hidden');
      answerContent.classList.remove('streaming');
      answerError.textContent = `Microphone error: ${err.message || 'Check your microphone permissions.'}`;
      answerError.classList.remove('hidden');
    }
  }

  function finishVoiceAndSend(preStoppedResult = null) {
    const audioResult = preStoppedResult || recorder.stop();
    api.setListeningState(false);
    resetWaveform();

    if (!audioResult.wavBase64 || audioResult.durationMs < 220) {
      if (isFollowupVoice) {
        setStatus('ready', 'Done');
        showView('answer');
        return;
      }
      dispatchQuery({
        mode: 'explain',
        includeScreen: true,
        resetHistory: true,
        chipLabel: 'Explaining highlighted text / cursor line',
      });
      return;
    }

    const sendWithFreshScreen = isFollowupVoice ? hasFreshRecapture : true;
    if (isFollowupVoice && hasFreshRecapture) {
      hasFreshRecapture = false;
    }

    dispatchQuery({
      audioWavBase64: audioResult.wavBase64,
      mode: isFollowupVoice ? 'followup' : 'voice',
      includeScreen: sendWithFreshScreen,
      resetHistory: !isFollowupVoice,
      chipLabel: '',
    });
  }

  // --- Settings UI ---

  function populateModelSelects(catalog) {
    if (!catalog || catalog.length === 0) return;
    const selects = [selectPrimary, selectFallback1, selectFallback2];
    for (const sel of selects) {
      if (sel.options.length === catalog.length) continue;
      sel.innerHTML = '';
      for (const m of catalog) {
        const opt = document.createElement('option');
        opt.value = m.id;
        opt.textContent = m.label;
        sel.appendChild(opt);
      }
    }
  }

  function applySettingsToUi(pub) {
    settings = { ...settings, ...pub };
    populateModelSelects(settings.modelCatalog);

    const askKey = settings.activeHotkeyAsk || settings.hotkeyAsk || 'Alt+Space';
    const explainKey = settings.activeHotkeyExplain || settings.hotkeyExplain || 'Alt+E';
    const stealthKey = settings.activeHotkeyStealth || settings.hotkeyStealth || 'Alt+Z';

    hintHotkey.textContent = askKey;
    idleHotkeyAsk.textContent = askKey;
    idleHotkeyExplain.textContent = explainKey;
    idleHotkeyStealth.textContent = stealthKey;

    apiKeyStatus.textContent = settings.hasApiKey ? `Saved (${settings.apiKeyMasked})` : 'Not set';
    apiKeyStatus.classList.toggle('ok', Boolean(settings.hasApiKey));

    selectPrimary.value = settings.primaryModel || 'nvidia/nemotron-3.5-super-vl:free';
    selectFallback1.value = settings.fallbackModel1 || 'z-ai/glm-5.3:free';
    selectFallback2.value = settings.fallbackModel2 || 'google/gemma-4-26b-a4b-it:free';
    inputHotkeyAsk.value = settings.hotkeyAsk || 'Alt+Space';
    inputHotkeyExplain.value = settings.hotkeyExplain || 'Alt+E';
    inputHotkeyStealth.value = settings.hotkeyStealth || 'Alt+Z';
    inputSilence.value = settings.silenceMs || 1100;
    checkVad.checked = settings.autoStopOnSilence !== false;
    checkVision.checked = Boolean(settings.sendScreenshotImage);
    updateSpeedUi();
  }

  function openSettingsPanel() {
    recorder.cancel();
    api.setListeningState(false);
    stopSpeaking();
    settingsSavedMsg.textContent = '';
    inputApiKey.value = '';
    setStatus('idle', 'Settings');
    showView('settings');
    if (!settings.hasApiKey) {
      inputApiKey.focus();
    }
  }

  // --- DOM Events ---

  btnSpeak.addEventListener('click', handleSpeakClick);
  btnSpeed.addEventListener('click', handleSpeedCycle);

  btnCopy.addEventListener('click', async () => {
    if (!latestAnswerText) return;
    await api.copyText(latestAnswerText);
    btnCopy.classList.add('active');
    setTimeout(() => btnCopy.classList.remove('active'), 900);
  });

  btnPreview.addEventListener('click', () => {
    const willShow = previewWrap.classList.contains('hidden');
    previewWrap.classList.toggle('hidden', !willShow);
    btnPreview.classList.toggle('active', willShow);
    syncWindowHeight();
  });

  btnSettings.addEventListener('click', () => {
    if (currentView === 'settings') {
      showView(latestAnswerText ? 'answer' : 'idle');
      setStatus(latestAnswerText ? 'ready' : 'idle', latestAnswerText ? 'Done' : 'Ready');
    } else {
      openSettingsPanel();
    }
  });

  btnClose.addEventListener('click', () => {
    recorder.cancel();
    stopSpeaking();
    api.hideWindow();
  });

  btnSendVoice.addEventListener('click', () => finishVoiceAndSend());

  btnExplainNow.addEventListener('click', () => {
    recorder.cancel();
    api.setListeningState(false);
    resetWaveform();
    dispatchQuery({
      mode: 'explain',
      includeScreen: true,
      resetHistory: true,
      chipLabel: 'Explaining highlighted text / cursor line',
    });
  });

  btnFollowupMic.addEventListener('click', () => beginListening({ capture: null, followup: true }));

  btnRecapture.addEventListener('click', async () => {
    btnRecapture.classList.add('active');
    try {
      const fresh = await api.recaptureScreen();
      prepareCapture(fresh);
      hasFreshRecapture = true;
      latencyBadge.textContent = `Fresh screen captured (${fresh.captureMs}ms) — ask your follow-up`;
    } finally {
      setTimeout(() => btnRecapture.classList.remove('active'), 700);
    }
  });

  followupForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const q = followupInput.value.trim();
    if (!q) return;
    followupInput.value = '';
    const includeScreen = hasFreshRecapture;
    hasFreshRecapture = false;
    dispatchQuery({
      textPrompt: q,
      mode: 'followup',
      includeScreen,
      resetHistory: false,
      chipLabel: q,
    });
  });

  btnSettingsCancel.addEventListener('click', () => {
    showView(previousView === 'answer' && latestAnswerText ? 'answer' : 'idle');
    setStatus(latestAnswerText ? 'ready' : 'idle', latestAnswerText ? 'Done' : 'Ready');
  });

  settingsForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const patch = {
      primaryModel: selectPrimary.value,
      fallbackModel1: selectFallback1.value,
      fallbackModel2: selectFallback2.value,
      hotkeyAsk: inputHotkeyAsk.value.trim() || 'Alt+Space',
      hotkeyExplain: inputHotkeyExplain.value.trim() || 'Alt+E',
      hotkeyStealth: inputHotkeyStealth.value.trim() || 'Alt+Z',
      silenceMs: Number(inputSilence.value) || 1100,
      speechRate: Number(selectSpeechRate.value) || 1,
      autoStopOnSilence: checkVad.checked,
      sendScreenshotImage: checkVision.checked,
    };
    const typedKey = inputApiKey.value.trim();
    if (typedKey) {
      patch.apiKey = typedKey;
    }

    const updated = await api.saveSettings(patch);
    applySettingsToUi(updated);
    inputApiKey.value = '';
    settingsSavedMsg.textContent = 'Saved!';
    setTimeout(() => {
      settingsSavedMsg.textContent = '';
      showView(latestAnswerText ? 'answer' : 'idle');
      setStatus('ready', 'Ready');
    }, 650);
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      if (currentView === 'settings') {
        showView(latestAnswerText ? 'answer' : 'idle');
        setStatus(latestAnswerText ? 'ready' : 'idle', latestAnswerText ? 'Done' : 'Ready');
        return;
      }
      recorder.cancel();
      stopSpeaking();
      api.hideWindow();
    } else if (e.key === 'Enter' && currentView === 'listening') {
      e.preventDefault();
      finishVoiceAndSend();
    }
  });

  // --- Main Process IPC Events ---

  api.onStartListening(({ capture, settings: latestSettings }) => {
    modalEl.classList.remove('stealth');
    if (latestSettings) applySettingsToUi(latestSettings);
    beginListening({ capture, followup: false });
  });

  api.onStopAndSend(() => {
    if (currentView === 'listening' && recorder.active) {
      finishVoiceAndSend();
    }
  });

  api.onStartExplain(({ capture, selectedText, settings: latestSettings }) => {
    modalEl.classList.remove('stealth');
    if (latestSettings) applySettingsToUi(latestSettings);
    if (!settings.hasApiKey) {
      openSettingsPanel();
      return;
    }
    prepareCapture(capture);
    const label = selectedText
      ? `Highlighted: "${selectedText.slice(0, 68)}${selectedText.length > 68 ? '…' : ''}"`
      : 'Explaining line at cursor';
    dispatchQuery({
      mode: 'explain',
      includeScreen: true,
      resetHistory: true,
      chipLabel: label,
    });
  });

  api.onStartStealth(({ capture, hidden, settings: latestSettings }) => {
    modalEl.classList.add('stealth');
    recorder.cancel();
    api.setListeningState(false);
    resetWaveform();
    if (latestSettings) applySettingsToUi(latestSettings);
    if (!settings.hasApiKey) {
      openSettingsPanel();
      return;
    }
    prepareCapture(capture);
    dispatchQuery({
      mode: 'stealth',
      includeScreen: true,
      resetHistory: true,
      chipLabel: hidden
        ? 'Stealth: answering the question on screen'
        : 'Warning: this popup may be VISIBLE in screen shares',
    });
  });

  api.onOpenSettings((latestSettings) => {
    if (latestSettings) applySettingsToUi(latestSettings);
    openSettingsPanel();
  });

  api.onSettingsUpdated((latestSettings) => {
    if (latestSettings) applySettingsToUi(latestSettings);
  });

  api.onTranscriptReady(({ requestId, transcript }) => {
    if (requestId !== activeRequestId) return;
    showQuestionChip(`“${transcript}”`);
    loaderText.textContent = 'Thinking…';
    syncWindowHeight();
  });

  api.onStreamFallback(({ requestId, shortName }) => {
    if (requestId !== activeRequestId) return;
    loaderText.textContent = `Primary busy — switching to ${shortName}…`;
    setStatus('thinking', `Fallback → ${shortName}`);
  });

  api.onStreamChunk(({ requestId, fullText, firstTokenMs, model }) => {
    if (requestId !== activeRequestId) return;
    answerLoader.classList.add('hidden');
    latestAnswerText = fullText;
    answerContent.innerHTML = renderMarkdown(fullText);
    answerScroll.scrollTop = answerScroll.scrollHeight;
    if (firstTokenMs != null) {
      latencyBadge.textContent = `First word ${(firstTokenMs / 1000).toFixed(2)}s · ${model || ''}`;
    }
    syncWindowHeight();
  });

  api.onStreamDone(({ requestId, text, firstTokenMs, totalMs, model, usedFallback }) => {
    if (requestId !== activeRequestId) return;
    answerLoader.classList.add('hidden');
    answerContent.classList.remove('streaming');
    latestAnswerText = text || latestAnswerText;
    answerContent.innerHTML = renderMarkdown(latestAnswerText);

    btnSpeak.classList.remove('hidden');
    btnSpeed.classList.remove('hidden');
    btnCopy.classList.remove('hidden');
    updateSpeakButtonUi();
    updateSpeedUi();

    setStatus('ready', usedFallback ? 'Done (fallback)' : 'Done');
    const ttft = firstTokenMs != null ? `${(firstTokenMs / 1000).toFixed(2)}s` : '';
    const total = totalMs != null ? `${(totalMs / 1000).toFixed(2)}s` : '';
    latencyBadge.textContent = `TTFT ${ttft} · Total ${total} · ${model || ''}`;
    syncWindowHeight();
  });

  api.onStreamError(({ requestId, message }) => {
    if (requestId !== null && requestId !== activeRequestId) return;
    answerLoader.classList.add('hidden');
    answerContent.classList.remove('streaming');
    setStatus('error', 'Error');
    showView('answer');
    answerError.textContent = message || 'Something went wrong.';
    answerError.classList.remove('hidden');
    syncWindowHeight();
  });

  if ('speechSynthesis' in window) {
    window.speechSynthesis.getVoices();
    window.speechSynthesis.onvoiceschanged = () => window.speechSynthesis.getVoices();
  }

  api.getSettings().then((pub) => {
    applySettingsToUi(pub);
    showView('idle');
    setStatus('idle', 'Ready');
  });
})();
