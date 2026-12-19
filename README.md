# Glance

**An instant, free, screen-aware voice assistant for Windows.**

Reading a technical post on X, docs, code, or a PDF and hit a line you don't understand? Press a hotkey, ask out loud (or just highlight it), and **Glance** pops up a sleek floating answer right beside your cursor—in under a second, for **$0**.

---

## Features

- **Voice + Screen (`Alt + Space`)** — Captures your active monitor, listens to your spoken question using local **Whisper ONNX** (offline, accurate on technical jargon), and streams a concise explanation right beside your cursor.
- **Instant Highlight Explain (`Alt + E`)** — Select any line (or just hover your cursor over it) and press `Alt + E` for an immediate explanation without talking.
- **Silent by Default + Click-to-Listen** — Never talks over you. Click the **Listen** (speaker) icon to hear the answer in a female voice, with a **`1x` → `2x` speed toggle** right beside it.
- **Free OpenRouter Models + Automatic Fallbacks** — Uses free models with automatic failover if one provider is busy:
  1. **Primary:** `nvidia/nemotron-3.5-super-vl:free`
  2. **Fallback 1:** `z-ai/glm-5.3:free`
  3. **Fallback 2:** `google/gemma-4-26b-a4b-it:free`
  4. **Safety Net:** `nvidia/nemotron-3.5-lightning:free`
- **Light on RAM & Disk** — Whisper stays asleep (`0 MB` RAM) until you press `Alt + Space`, and automatically unloads itself after **5 minutes of inactivity**. Temporary OCR frames are deleted immediately (**0 bytes** of screenshots stored).
- **Standalone Windows Desktop App** — Lives quietly in your system tray with a one-click **Start with Windows** toggle.

---

## Hotkeys

| Shortcut | Action |
|---|---|
| **`Alt + Space`** | Capture screen + ask a question with your voice *(pause to auto-send, or press `Alt + Space` / `Enter`)* |
| **`Alt + E`** | Instantly explain highlighted text or the line under your mouse cursor |
| **`Esc`** | Hide the popup back to the system tray |

---

## Quick Start (3 Steps)

### Requirements
- Windows 10 or 11 (uses built-in Windows OCR)
- [Node.js](https://nodejs.org/) 20+
- A free [OpenRouter API key](https://openrouter.ai/keys)

### 1. Clone & Install
```powershell
git clone https://github.com/JaiCodes77/Glance.git
cd Glance
npm install
```

### 2. Add Your OpenRouter Key
Copy `.env.example` to `.env` and paste your key:
```env
OPENROUTER_API_KEY=sk-or-v1-your-key-here
```
*(Or skip this step and paste your key directly in the in-app **Settings** panel on first launch.)*

### 3. Run or Build the Windows App
```powershell
# Run directly
npm start

# Or package into a standalone Glance.exe (outputs to dist/win-unpacked/Glance.exe)
npm run build:app
```

---

## How It Works (Simple Architecture)

No build step or bundler required — clean, modular JavaScript:

```text
src/
  main.js           # Electron tray, global hotkeys, multi-monitor overlay positioning
  capture.js        # Active-monitor screen capture in RAM + cursor coordinates
  win-worker.ps1    # Warm Windows native WinRT OCR + UI selection helper
  win-worker.js     # Persistent JSON-RPC bridge to the Windows helper
  whisper-stt.js    # Local Whisper ONNX speech-to-text with 5-min auto-sleep
  openrouter.js     # Streaming OpenRouter client with Primary + 2 Fallbacks
  config.js         # .env and local settings persistence
  tray.js           # System tray icon, menu, and Start with Windows toggle
  renderer/         # Floating obsidian-black & mint-green modal UI + audio recorder
tests/
  smoke.test.js     # Unit & smoke tests (`npm test`)
```

---

## License

MIT
