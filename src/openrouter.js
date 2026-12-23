const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';

const FREE_MODEL_CATALOG = [
  {
    id: 'nvidia/nemotron-3.5-super-vl:free',
    label: 'NVIDIA Nemotron 3.5 Super VL (Fastest · Vision+Text)',
    vision: true,
    reasoningMode: 'disable',
  },
  {
    id: 'nvidia/nemotron-3.5-lightning:free',
    label: 'NVIDIA Nemotron 3.5 Lightning (Ultra-Fast · 3B Active)',
    vision: false,
    reasoningMode: 'disable',
  },
  {
    id: 'z-ai/glm-5.3:free',
    label: 'Z.ai GLM 5.3 (Strong Technical Reasoning)',
    vision: false,
    reasoningMode: 'low',
  },
  {
    id: 'google/gemma-4-26b-a4b-it:free',
    label: 'Google Gemma 4 26B A4B (MoE · Vision+Text)',
    vision: true,
    reasoningMode: 'disable',
  },
  {
    id: 'google/gemma-4-31b-it:free',
    label: 'Google Gemma 4 31B (Dense · Vision+Text)',
    vision: true,
    reasoningMode: 'disable',
  },
  {
    id: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
    label: 'NVIDIA Nemotron 3 Nano Omni (Fast · Multimodal)',
    vision: true,
    reasoningMode: 'disable',
  },
  {
    id: 'nvidia/nemotron-3-ultra-550b-a55b:free',
    label: 'NVIDIA Nemotron 3 Ultra (550B Frontier)',
    vision: false,
    reasoningMode: 'disable',
  },
  {
    id: 'openrouter/free',
    label: 'OpenRouter Free Auto-Router',
    vision: true,
    reasoningMode: 'none',
  },
];

const SAFETY_NET_MODELS = [
  'nvidia/nemotron-3.5-lightning:free',
  'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
  'nvidia/nemotron-3-ultra-550b-a55b:free',
];

const SYSTEM_INSTRUCTION = `You are Glance, an ultra-fast, razor-sharp technical explainer floating over the user's screen.

How to answer:
- Pinpoint the EXACT line, phrase, term, or code snippet the user is asking about using:
  1. Their spoken or typed question.
  2. Any highlighted/selected text provided.
  3. The line marked >>> [LINE AT CURSOR] in the OCR text (or the cyan cursor ring in the screenshot).
- Match any spoken technical terms or acronyms directly against the exact symbols and phrasing visible on screen.
- Be concise, direct, and crystal clear. Lead immediately with the plain-English answer — ZERO filler ("Sure!", "Great question!", "Based on your screen...").
- Default length: 2-4 crisp sentences or up to 3 short bullet points. Only write more if the user explicitly asks for a deep dive or step-by-step breakdown.
- For technical jargon (CS, AI/ML, systems, crypto, finance, code), explain BOTH what it means simply AND why it matters in the context on screen.
- Use clean minimal Markdown: **bold** for the core takeaway, inline \`code\` for exact symbols/terms.`;

const STEALTH_INSTRUCTION = `You are Glance. Read the text of the user's screen, find the question or task on it, and answer it.

Finding the question:
- The screen text comes from OCR: expect menus and sidebars, which you should ignore, and small recognition errors.
- OCR confuses look-alikes (O/o/0, S/s, l/I/1) and prints -> as →. Restore the name that was clearly intended, e.g. lengthofList is lengthOfList.
- If there are several questions, answer the one nearest the mouse cursor, otherwise the most prominent one.
- If there is no question or task on screen, say so in one sentence and stop.

How to answer:
- Coding problem: one or two sentences on the approach, then a complete, correct solution in one fenced code block, then time and space complexity on one line. Use the language and the exact function signature visible on screen; if none is visible, use Python. Respect every stated constraint.
- Bug or failing code: name the cause in one sentence, then give the corrected code.
- Multiple choice: start with the correct option in **bold**, then one sentence on why.
- Anything else: lead with the direct answer, then only the explanation needed to back it up.
- No filler, no restating the question, no mention of OCR or screenshots. Clean minimal Markdown.`;

// Voice/explain answers are kept short; stealth answers need room for a full code solution and problem statement.
const ANSWER_PROFILES = {
  default: { instruction: SYSTEM_INSTRUCTION, maxTokens: 460, maxOcrChars: 4500 },
  stealth: { instruction: STEALTH_INSTRUCTION, maxTokens: 2000, maxOcrChars: 9000 },
};

function getModelMeta(modelId) {
  return (
    FREE_MODEL_CATALOG.find((m) => m.id === modelId) || {
      id: modelId,
      label: modelId,
      vision: /vl|omni|gemma-4|vision|free$/i.test(modelId),
      reasoningMode: /glm-5/i.test(modelId) ? 'low' : 'disable',
    }
  );
}

function shortModelName(modelId) {
  return String(modelId || '')
    .replace(/^[^/]+\//, '')
    .replace(/:free$/, '');
}

function buildReasoningPayload(modelId) {
  const meta = getModelMeta(modelId);
  if (meta.reasoningMode === 'low') {
    return { reasoning: { effort: 'low' } };
  }
  if (meta.reasoningMode === 'disable') {
    return { reasoning: { enabled: false } };
  }
  return {};
}

function buildFallbackChain({ primaryModel, fallbackModel1, fallbackModel2 }) {
  const raw = [primaryModel, fallbackModel1, fallbackModel2, ...SAFETY_NET_MODELS]
    .map((m) => (m || '').trim())
    .filter(Boolean);
  return Array.from(new Set(raw));
}

function buildUserContextText({ ocrText, nearbyText, cursorLine, selectedText, userQuestion, mode, maxOcrChars = 4500 }) {
  const blocks = [];

  if (selectedText && selectedText.trim()) {
    blocks.push(`HIGHLIGHTED TEXT ON SCREEN:\n"""\n${selectedText.trim()}\n"""`);
  }

  if (nearbyText && nearbyText.trim()) {
    blocks.push(`TEXT AROUND MOUSE CURSOR:\n"""\n${nearbyText.trim()}\n"""`);
  } else if (cursorLine && cursorLine.trim()) {
    blocks.push(`LINE AT MOUSE CURSOR: "${cursorLine.trim()}"`);
  }

  if (ocrText && ocrText.trim()) {
    // Keep OCR payload crisp (~4,500 chars max by default) so TTFT stays sub-second
    const trimmedOcr = ocrText.trim().slice(0, maxOcrChars);
    blocks.push(`FULL VISIBLE SCREEN TEXT (OCR):\n"""\n${trimmedOcr}\n"""`);
  }

  if (userQuestion && userQuestion.trim()) {
    blocks.push(`USER QUESTION: ${userQuestion.trim()}`);
  } else if (mode === 'stealth') {
    blocks.push('USER REQUEST: Find the question or task on this screen and answer it.');
  } else if (mode === 'explain') {
    blocks.push(
      'USER REQUEST: Concisely explain the highlighted text above (or if none, explain the exact line marked >>> [LINE AT CURSOR] and its technical terms).'
    );
  } else {
    blocks.push(
      'USER REQUEST: Concisely explain the key technical line or concept at the mouse cursor on screen.'
    );
  }

  return blocks.join('\n\n');
}

function isRetryableStatus(status) {
  return status === 408 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

class OpenRouterService {
  constructor() {
    this.apiKey = '';
    this.history = [];
    this.activeAbort = null;
  }

  configure(apiKey) {
    this.apiKey = (apiKey || '').trim();
  }

  _requireApiKey() {
    if (!this.apiKey) {
      throw new Error('Missing OpenRouter API key. Open Settings (gear icon) or set OPENROUTER_API_KEY in .env.');
    }
    return this.apiKey;
  }

  resetSession() {
    this.cancelActiveRequest();
    this.history = [];
  }

  cancelActiveRequest() {
    if (this.activeAbort) {
      this.activeAbort.abort();
      this.activeAbort = null;
    }
  }

  async _streamSingleModel({ model, messages, signal, maxTokens = 460, firstTokenTimeoutMs = 9500, onChunk }) {
    const apiKey = this._requireApiKey();
    const startedAt = Date.now();
    let firstTokenMs = null;
    let fullText = '';
    let routedModel = model;

    // Abort this attempt if provider hangs before first token
    const attemptController = new AbortController();
    const onParentAbort = () => attemptController.abort();
    if (signal) {
      if (signal.aborted) {
        return { aborted: true, text: '', firstTokenMs: null, totalMs: 0, model };
      }
      signal.addEventListener('abort', onParentAbort, { once: true });
    }

    let timeoutHandle = setTimeout(() => {
      attemptController.abort();
    }, firstTokenTimeoutMs);

    try {
      const body = {
        model,
        stream: true,
        temperature: 0.25,
        max_tokens: maxTokens,
        ...buildReasoningPayload(model),
        messages,
      };

      const res = await fetch(OPENROUTER_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          'HTTP-Referer': 'https://glance.local',
          'X-Title': 'Glance Screen Assistant',
        },
        body: JSON.stringify(body),
        signal: attemptController.signal,
      });

      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        let detail = errBody.slice(0, 220);
        try {
          const parsed = JSON.parse(errBody);
          detail = parsed?.error?.metadata?.raw || parsed?.error?.message || detail;
        } catch {}
        const err = new Error(`HTTP ${res.status}: ${detail}`);
        err.status = res.status;
        err.retryable = isRetryableStatus(res.status) || res.status === 404 || res.status === 400;
        throw err;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let sseBuffer = '';

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;

        sseBuffer += decoder.decode(value, { stream: true });
        const lines = sseBuffer.split('\n');
        sseBuffer = lines.pop() || '';

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;

          let parsed;
          try {
            parsed = JSON.parse(payload);
          } catch {
            continue;
          }

          if (parsed.error) {
            const streamErr = new Error(parsed.error.message || 'Upstream stream error');
            streamErr.status = parsed.error.code || 503;
            streamErr.retryable = true;
            throw streamErr;
          }

          if (parsed.model) {
            routedModel = parsed.model;
          }

          const delta = parsed.choices?.[0]?.delta?.content || '';
          if (delta) {
            if (firstTokenMs === null) {
              firstTokenMs = Date.now() - startedAt;
              clearTimeout(timeoutHandle);
            }
            fullText += delta;
            if (onChunk) {
              onChunk(delta, fullText, firstTokenMs, routedModel);
            }
          }
        }
      }

      if (!fullText.trim()) {
        const emptyErr = new Error(`Model ${shortModelName(model)} returned an empty response.`);
        emptyErr.retryable = true;
        throw emptyErr;
      }

      return {
        aborted: false,
        text: fullText,
        firstTokenMs: firstTokenMs ?? (Date.now() - startedAt),
        totalMs: Date.now() - startedAt,
        model: routedModel,
      };
    } catch (err) {
      if (signal && signal.aborted) {
        return { aborted: true, text: fullText, firstTokenMs, totalMs: Date.now() - startedAt, model: routedModel };
      }
      if (err.name === 'AbortError') {
        const timeoutErr = new Error(`Model ${shortModelName(model)} timed out.`);
        timeoutErr.retryable = true;
        throw timeoutErr;
      }
      throw err;
    } finally {
      clearTimeout(timeoutHandle);
      if (signal) {
        signal.removeEventListener('abort', onParentAbort);
      }
    }
  }

  /**
   * Streams an answer across Primary -> Fallback 1 -> Fallback 2 -> Safety Net.
   * If vision image mode is enabled and upstream vision fails (503/429), automatically
   * retries using the OCR screen text so the user always gets a fast answer.
   */
  async streamAnswer({
    primaryModel = 'nvidia/nemotron-3.5-super-vl:free',
    fallbackModel1 = 'z-ai/glm-5.3:free',
    fallbackModel2 = 'google/gemma-4-26b-a4b-it:free',
    sendScreenshotImage = false,
    screenshotJpegBase64 = null,
    ocrText = '',
    nearbyText = '',
    cursorLine = '',
    selectedText = '',
    userQuestion = '',
    mode = 'voice',
    stealth = false,
    onChunk,
    onFallback,
  }) {
    this._requireApiKey();
    this.cancelActiveRequest();

    const abortController = new AbortController();
    this.activeAbort = abortController;

    const profile = stealth ? ANSWER_PROFILES.stealth : ANSWER_PROFILES.default;
    const textBody = buildUserContextText({
      ocrText,
      nearbyText,
      cursorLine,
      selectedText,
      userQuestion,
      mode,
      maxOcrChars: profile.maxOcrChars,
    });

    const chain = buildFallbackChain({ primaryModel, fallbackModel1, fallbackModel2 });
    const attempts = [];

    // If Vision mode is enabled and we have a screenshot, try vision-capable models first, then fall back to fast OCR text
    if (sendScreenshotImage && screenshotJpegBase64) {
      for (const model of chain) {
        if (getModelMeta(model).vision) {
          attempts.push({ model, withImage: true });
        }
      }
    }
    // Always have OCR+Text attempts across the full Primary -> Fallback 1 -> Fallback 2 -> Safety Net chain
    for (const model of chain) {
      attempts.push({ model, withImage: false });
    }

    const errors = [];

    try {
      for (let i = 0; i < attempts.length; i++) {
        if (abortController.signal.aborted) {
          return { aborted: true, text: '', firstTokenMs: null, totalMs: 0, model: primaryModel };
        }

        const { model, withImage } = attempts[i];
        const isFallback = i > 0;

        if (isFallback && onFallback) {
          onFallback({
            model,
            shortName: shortModelName(model),
            attemptIndex: i,
            withImage,
            previousError: errors[errors.length - 1] || '',
          });
        }

        const userContent = withImage
          ? [
              {
                type: 'image_url',
                image_url: { url: `data:image/jpeg;base64,${screenshotJpegBase64}` },
              },
              { type: 'text', text: textBody },
            ]
          : textBody;

        const messages = [
          { role: 'system', content: profile.instruction },
          ...this.history,
          { role: 'user', content: userContent },
        ];

        try {
          const result = await this._streamSingleModel({
            model,
            messages,
            signal: abortController.signal,
            maxTokens: profile.maxTokens,
            firstTokenTimeoutMs: withImage ? 8000 : 10000,
            onChunk,
          });

          if (result.aborted) {
            return result;
          }

          // Store clean text-only history so follow-ups are super fast on any model in the chain
          this.history.push(
            { role: 'user', content: textBody },
            { role: 'assistant', content: result.text }
          );
          if (this.history.length > 6) {
            this.history = [this.history[0], this.history[1], ...this.history.slice(-4)];
          }

          return {
            ...result,
            usedFallback: model !== primaryModel || (sendScreenshotImage && !withImage),
            usedVision: withImage,
          };
        } catch (err) {
          // Invalid API key (401/403) — fail immediately instead of retrying every fallback
          if (err.status === 401 || err.status === 403) {
            throw err;
          }
          errors.push(`${shortModelName(model)}: ${err.message}`);
          if (!err.retryable && i === attempts.length - 1) {
            throw err;
          }
        }
      }

      throw new Error(`All free models were temporarily busy. Last error: ${errors[errors.length - 1] || 'Unknown error'}`);
    } finally {
      if (this.activeAbort === abortController) {
        this.activeAbort = null;
      }
    }
  }
}

module.exports = {
  OpenRouterService,
  FREE_MODEL_CATALOG,
  SAFETY_NET_MODELS,
  SYSTEM_INSTRUCTION,
  STEALTH_INSTRUCTION,
  buildFallbackChain,
  buildReasoningPayload,
  buildUserContextText,
  shortModelName,
};
