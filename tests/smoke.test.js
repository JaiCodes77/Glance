const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ConfigStore } = require('../src/config');
const {
  OpenRouterService,
  FREE_MODEL_CATALOG,
  buildFallbackChain,
  buildReasoningPayload,
  buildUserContextText,
  shortModelName,
} = require('../src/openrouter');
const { buildTrayIconPng } = require('../src/tray');
const { wavBufferToFloat32, cleanWhisperTranscript } = require('../src/whisper-stt');
const { downsampleFloat32, encodePcmWav, TARGET_SAMPLE_RATE } = require('../src/renderer/audio-capture');
const { renderMarkdown } = require('../src/renderer/markdown');
const { formatHotkey } = require('../src/platform');

let passed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`  PASS  ${name}`);
    passed += 1;
  } catch (err) {
    console.error(`  FAIL  ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

console.log('Running Glance smoke tests...\n');

test('buildFallbackChain deduplicates Primary + 2 Fallbacks + Safety Net', () => {
  const chain = buildFallbackChain({
    primaryModel: 'nvidia/nemotron-3.5-super-vl:free',
    fallbackModel1: 'z-ai/glm-5.3:free',
    fallbackModel2: 'google/gemma-4-26b-a4b-it:free',
  });
  assert.strictEqual(chain[0], 'nvidia/nemotron-3.5-super-vl:free');
  assert.strictEqual(chain[1], 'z-ai/glm-5.3:free');
  assert.strictEqual(chain[2], 'google/gemma-4-26b-a4b-it:free');
  assert.ok(chain.includes('nvidia/nemotron-3.5-lightning:free'));
  assert.strictEqual(new Set(chain).size, chain.length);
});

test('buildReasoningPayload disables reasoning on Nemotron/Gemma and sets low effort on GLM 5.3', () => {
  assert.deepStrictEqual(buildReasoningPayload('nvidia/nemotron-3.5-super-vl:free'), {
    reasoning: { enabled: false },
  });
  assert.deepStrictEqual(buildReasoningPayload('google/gemma-4-26b-a4b-it:free'), {
    reasoning: { enabled: false },
  });
  assert.deepStrictEqual(buildReasoningPayload('z-ai/glm-5.3:free'), {
    reasoning: { effort: 'low' },
  });
});

test('buildUserContextText includes highlighted text, cursor line, OCR, and question', () => {
  const ctx = buildUserContextText({
    selectedText: 'zero-copy deserialization',
    nearbyText: '>>> [LINE AT CURSOR] Rust zero-copy deserialization',
    ocrText: 'Article about Rust zero-copy deserialization',
    userQuestion: 'What does this mean?',
    mode: 'voice',
  });
  assert.ok(ctx.includes('HIGHLIGHTED TEXT ON SCREEN'));
  assert.ok(ctx.includes('>>> [LINE AT CURSOR]'));
  assert.ok(ctx.includes('USER QUESTION: What does this mean?'));
});

test('shortModelName formats OpenRouter IDs cleanly', () => {
  assert.strictEqual(shortModelName('nvidia/nemotron-3.5-super-vl:free'), 'nemotron-3.5-super-vl');
  assert.strictEqual(shortModelName('z-ai/glm-5.3:free'), 'glm-5.3');
  assert.ok(FREE_MODEL_CATALOG.length >= 7);
});

test('downsampleFloat32 and encodePcmWav output valid 16kHz mono WAV', () => {
  const input48k = new Float32Array(4800);
  for (let i = 0; i < input48k.length; i++) {
    input48k[i] = Math.sin((2 * Math.PI * 440 * i) / 48000) * 0.5;
  }
  const down = downsampleFloat32(input48k, 48000, TARGET_SAMPLE_RATE);
  assert.strictEqual(down.length, 1600);
  const wavBuf = Buffer.from(encodePcmWav(down, TARGET_SAMPLE_RATE));
  assert.strictEqual(wavBuf.length, 44 + 1600 * 2);
  assert.strictEqual(wavBuf.slice(0, 4).toString('ascii'), 'RIFF');
  assert.strictEqual(wavBuf.readUInt32LE(24), 16000);
});

test('renderMarkdown formats markdown safely and escapes raw HTML/XSS', () => {
  const html = renderMarkdown('**Hello** `world`\n- Item <script>alert(1)</script>');
  assert.ok(html.includes('<strong>Hello</strong>'));
  assert.ok(html.includes('<code>world</code>'));
  assert.ok(html.includes('<ul><li>Item &lt;script&gt;alert(1)&lt;/script&gt;</li></ul>'));
  assert.strictEqual(html.includes('<script>'), false);
});

test('buildTrayIconPng produces a valid PNG signature and IEND chunk', () => {
  const png = buildTrayIconPng(32);
  assert.ok(png.length > 100);
  assert.deepStrictEqual(Array.from(png.slice(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.strictEqual(png.slice(png.length - 8, png.length - 4).toString('ascii'), 'IEND');
});

test('ConfigStore loads OpenRouter key and persists fallback model updates', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'glance-test-'));
  try {
    const store = new ConfigStore(tmpDir);
    store.update({
      primaryModel: 'nvidia/nemotron-3.5-lightning:free',
      fallbackModel1: 'z-ai/glm-5.3:free',
      fallbackModel2: 'google/gemma-4-31b-it:free',
      silenceMs: 850,
    });
    const reloaded = new ConfigStore(tmpDir);
    assert.strictEqual(reloaded.getAll().primaryModel, 'nvidia/nemotron-3.5-lightning:free');
    assert.strictEqual(reloaded.getAll().fallbackModel1, 'z-ai/glm-5.3:free');
    assert.strictEqual(reloaded.getAll().fallbackModel2, 'google/gemma-4-31b-it:free');
    assert.strictEqual(reloaded.getAll().silenceMs, 850);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('OpenRouterService requires API key before calling API', () => {
  const svc = new OpenRouterService();
  assert.throws(() => svc._requireApiKey(), /Missing OpenRouter API key/);
  svc.configure('sk-or-v1-test-dummy');
  assert.strictEqual(svc._requireApiKey(), 'sk-or-v1-test-dummy');
  svc.resetSession();
  assert.deepStrictEqual(svc.history, []);
});

test('wavBufferToFloat32 decodes 16kHz PCM WAV and normalizes quiet mics', () => {
  const quiet = new Float32Array(1600);
  for (let i = 0; i < quiet.length; i++) {
    quiet[i] = Math.sin((2 * Math.PI * 440 * i) / 16000) * 0.1;
  }
  const wavBuf = Buffer.from(encodePcmWav(quiet, TARGET_SAMPLE_RATE));
  const decoded = wavBufferToFloat32(wavBuf);
  assert.strictEqual(decoded.length, 1600);
  const peak = decoded.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  assert.ok(peak > 0.45 && peak <= 1.0, `Expected normalized peak in (0.45, 1], got ${peak}`);
});

test('cleanWhisperTranscript strips [BLANK_AUDIO] and extra spaces', () => {
  assert.strictEqual(cleanWhisperTranscript('  [BLANK_AUDIO] What is   MVCC? (silence) '), 'What is MVCC?');
  assert.strictEqual(cleanWhisperTranscript('[BLANK_AUDIO]'), '');
});

test('stealth mode asks for the on-screen question and allows longer screen text', () => {
  const ocrText = 'x'.repeat(8000);
  const ctx = buildUserContextText({ ocrText, mode: 'stealth', maxOcrChars: 9000 });
  assert.ok(ctx.includes('Find the question or task on this screen'));
  assert.ok(ctx.includes(ocrText));
  assert.ok(!buildUserContextText({ ocrText, mode: 'explain' }).includes('x'.repeat(4501)));
});

test('stealth hotkey defaults to Alt+Z, persists, and reaches the settings panel', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'glance-test-'));
  try {
    const store = new ConfigStore(tmpDir);
    assert.strictEqual(store.getAll().hotkeyStealth, 'Alt+Z');
    store.update({ hotkeyStealth: 'Alt+X' });
    assert.strictEqual(new ConfigStore(tmpDir).getPublicSettings().hotkeyStealth, 'Alt+X');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('formatHotkey uses Mac key names only on macOS', () => {
  assert.strictEqual(formatHotkey('Alt+Z', true), 'Option+Z');
  assert.strictEqual(formatHotkey('CommandOrControl+Shift+E', true), 'Cmd+Shift+E');
  assert.strictEqual(formatHotkey('Alt+Z', false), 'Alt+Z');
});

if (!process.exitCode) {
  console.log(`\nAll ${passed} tests passed!`);
}
