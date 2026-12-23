const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const ENV_PATH = path.join(PROJECT_ROOT, '.env');

const DEFAULTS = {
  apiKey: '',
  primaryModel: 'nvidia/nemotron-3.5-super-vl:free',
  fallbackModel1: 'z-ai/glm-5.3:free',
  fallbackModel2: 'google/gemma-4-26b-a4b-it:free',
  sendScreenshotImage: false,
  hotkeyAsk: 'Alt+Space',
  hotkeyExplain: 'Alt+E',
  hotkeyStealth: 'Alt+Z',
  autoStopOnSilence: true,
  silenceMs: 1100,
  drawCursorReticle: true,
  speechRate: 1.0,
};

function getCandidateEnvPaths(userDataDir) {
  const candidates = [
    ENV_PATH,
    userDataDir ? path.join(userDataDir, '.env') : '',
    process.resourcesPath ? path.join(process.resourcesPath, '.env') : '',
    process.execPath ? path.join(path.dirname(process.execPath), '.env') : '',
  ].filter(Boolean);
  return Array.from(new Set(candidates));
}

function loadEnvFile(userDataDir) {
  for (const envFile of getCandidateEnvPaths(userDataDir)) {
    try {
      if (fs.existsSync(envFile)) {
        const parsed = dotenv.parse(fs.readFileSync(envFile, 'utf8'));
        if (parsed && (parsed.OPENROUTER_API_KEY || Object.keys(parsed).length > 0)) {
          return parsed;
        }
      }
    } catch {
      // ignore unreadable candidate path
    }
  }
  return {};
}

class ConfigStore {
  constructor(userDataDir) {
    this.userDataDir = userDataDir || '';
    this.configPath = userDataDir
      ? path.join(userDataDir, 'glance-config.json')
      : path.join(PROJECT_ROOT, '.glance-config.json');
    this.data = this._load();
  }

  _load() {
    const envFile = loadEnvFile(this.userDataDir);
    let saved = {};
    try {
      if (fs.existsSync(this.configPath)) {
        saved = JSON.parse(fs.readFileSync(this.configPath, 'utf8'));
      }
    } catch {
      saved = {};
    }

    const envKey = (envFile.OPENROUTER_API_KEY || process.env.OPENROUTER_API_KEY || '').trim();
    const savedKey = (saved.apiKey || '').trim();

    return {
      ...DEFAULTS,
      ...saved,
      apiKey: savedKey || envKey,
      primaryModel: saved.primaryModel || envFile.GLANCE_PRIMARY_MODEL || DEFAULTS.primaryModel,
      fallbackModel1: saved.fallbackModel1 || envFile.GLANCE_FALLBACK_1 || DEFAULTS.fallbackModel1,
      fallbackModel2: saved.fallbackModel2 || envFile.GLANCE_FALLBACK_2 || DEFAULTS.fallbackModel2,
      hotkeyAsk: saved.hotkeyAsk || envFile.GLANCE_HOTKEY_ASK || DEFAULTS.hotkeyAsk,
      hotkeyExplain: saved.hotkeyExplain || envFile.GLANCE_HOTKEY_EXPLAIN || DEFAULTS.hotkeyExplain,
      hotkeyStealth: saved.hotkeyStealth || envFile.GLANCE_HOTKEY_STEALTH || DEFAULTS.hotkeyStealth,
    };
  }

  getAll() {
    return { ...this.data };
  }

  getPublicSettings() {
    return {
      hasApiKey: Boolean(this.data.apiKey),
      apiKeyMasked: this.data.apiKey
        ? `${this.data.apiKey.slice(0, 10)}...${this.data.apiKey.slice(-4)}`
        : '',
      primaryModel: this.data.primaryModel,
      fallbackModel1: this.data.fallbackModel1,
      fallbackModel2: this.data.fallbackModel2,
      sendScreenshotImage: Boolean(this.data.sendScreenshotImage),
      hotkeyAsk: this.data.hotkeyAsk,
      hotkeyExplain: this.data.hotkeyExplain,
      hotkeyStealth: this.data.hotkeyStealth,
      autoStopOnSilence: Boolean(this.data.autoStopOnSilence),
      silenceMs: Number(this.data.silenceMs) || DEFAULTS.silenceMs,
      drawCursorReticle: Boolean(this.data.drawCursorReticle),
      speechRate: Number(this.data.speechRate) || DEFAULTS.speechRate,
    };
  }

  update(patch) {
    const next = { ...this.data };
    const allowed = Object.keys(DEFAULTS);

    for (const key of allowed) {
      if (patch[key] !== undefined) {
        next[key] = typeof patch[key] === 'string' ? patch[key].trim() : patch[key];
      }
    }

    this.data = next;
    this._persist();

    if (patch.apiKey !== undefined && next.apiKey) {
      this._syncEnvApiKey(next.apiKey);
    }

    return this.getAll();
  }

  reloadFromEnv() {
    const envFile = loadEnvFile(this.userDataDir);
    const envKey = (envFile.OPENROUTER_API_KEY || process.env.OPENROUTER_API_KEY || '').trim();
    if (envKey && !this.data.apiKey) {
      this.data.apiKey = envKey;
    }
    return this.getAll();
  }

  _persist() {
    try {
      const dir = path.dirname(this.configPath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(this.configPath, JSON.stringify(this.data, null, 2), 'utf8');
    } catch (err) {
      console.error('[config] Failed to save config:', err.message);
    }
  }

  _syncEnvApiKey(apiKey) {
    const targetPath = this.userDataDir ? path.join(this.userDataDir, '.env') : ENV_PATH;
    try {
      let content = fs.existsSync(targetPath) ? fs.readFileSync(targetPath, 'utf8') : '';
      if (/^OPENROUTER_API_KEY=.*$/m.test(content)) {
        content = content.replace(/^OPENROUTER_API_KEY=.*$/m, `OPENROUTER_API_KEY=${apiKey}`);
      } else {
        content = `${content.trimEnd()}\nOPENROUTER_API_KEY=${apiKey}\n`.trimStart();
      }
      fs.writeFileSync(targetPath, content, 'utf8');
    } catch (err) {
      console.error('[config] Failed to sync .env:', err.message);
    }
  }
}

module.exports = { ConfigStore, DEFAULTS, ENV_PATH };
