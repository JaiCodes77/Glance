# Glance

**An instant, free, screen-aware voice assistant for Windows and macOS.**

Reading a technical post on X, docs, code, or a PDF and hit a line you don't understand? Press a hotkey, ask out loud (or just highlight it), and **Glance** pops up a sleek floating answer right beside your cursor—in under a second, for **$0**.

---

## Features

- **Voice + Screen (`Alt + Space`)** — Captures your active monitor, listens to your spoken question using local **Whisper ONNX** (offline, accurate on technical jargon), and streams a concise explanation right beside your cursor.
- **Instant Highlight Explain (`Alt + E`)** — Select any line (or just hover your cursor over it) and press `Alt + E` for an immediate explanation without talking.
- **Stealth Answer (`Alt + Z`)** — Reads the screen, finds the question on it (coding or otherwise), and answers it, with full code for coding problems. The popup stays out of screen shares and recordings and does not take focus from the app you are in. See [Stealth limits](#stealth-limits).
- **Silent by Default + Click-to-Listen** — Never talks over you. Click the **Listen** (speaker) icon to hear the answer in a female voice, with a **`1x` → `2x` speed toggle** right beside it.
- **Free OpenRouter Models + Automatic Fallbacks** — Uses free models with automatic failover if one provider is busy:
  1. **Primary:** `nvidia/nemotron-3.5-super-vl:free`
  2. **Fallback 1:** `z-ai/glm-5.3:free`
  3. **Fallback 2:** `google/gemma-4-26b-a4b-it:free`
  4. **Safety Net:** `nvidia/nemotron-3.5-lightning:free`
- **Light on RAM & Disk** — Whisper stays asleep (`0 MB` RAM) until you press `Alt + Space`, and automatically unloads itself after **5 minutes of inactivity**. Temporary OCR frames are deleted immediately (**0 bytes** of screenshots stored).
- **Standalone Desktop App** — Lives quietly in your system tray (menu bar on a Mac) with a one-click start-at-login toggle.

---

## Hotkeys

On a Mac, `Alt` is the `Option` key.

| Shortcut | Action |
|---|---|
| **`Alt + Space`** | Capture screen + ask a question with your voice *(pause to auto-send, or press `Alt + Space` / `Enter`)* |
| **`Alt + E`** | Instantly explain highlighted text or the line under your mouse cursor |
| **`Alt + Z`** | Stealth: answer the question on screen; press again to hide |
| **`Esc`** | Hide the popup back to the system tray |

---

## Quick Start (3 Steps)

### Requirements
- Windows 10 or 11 (uses built-in Windows OCR), or macOS 13+ (uses Apple Vision OCR)
- macOS only: Apple's command line tools (`xcode-select --install`)
- [Node.js](https://nodejs.org/) 20+
- A free [OpenRouter API key](https://openrouter.ai/keys)

### 1. Clone & Install
```bash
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

The installed Mac app does not read the project's `.env`. Paste the key in **Settings**, or put the same line in `~/Library/Application Support/Glance/.env`.

### 3. Run or Build
```bash
# Run directly (Windows or macOS)
npm start

# Windows: package a standalone Glance.exe into dist/win-unpacked/
npm run build:app

# macOS: build Glance.app and install it to /Applications
npm run build:mac
```

### macOS permissions
macOS asks for these under **System Settings > Privacy & Security**. With `npm start` they belong to your terminal; with the built app they belong to Glance.

| Permission | Needed for |
|---|---|
| Screen & System Audio Recording | Everything (restart Glance after turning it on) |
| Microphone | `Option + Space` |
| Accessibility | Reading highlighted text; without it Glance uses the line under the cursor |

The app is not signed with an Apple developer certificate, so macOS may ask again after each rebuild. If a permission looks on but Glance says it is off, turn it off and on again, then restart Glance.

### Stealth limits
- **macOS:** Apple's official "hide this window" flag is reported to fail on some versions from 15.4 on, so Glance also uses the undocumented call Chromium uses. Tested on macOS 26.5.2: hidden from ScreenCaptureKit, `screencapture`, and Chromium capture. Any update can change this, so make a test screen recording after updating macOS.
- **Windows:** uses the built-in capture exclusion, which needs Windows 10 version 2004 or newer. Older versions show a black box instead.
- The menu bar or tray icon is still visible in a full-screen share.
- Like the other modes, it sends the text on your screen to OpenRouter.

---

## How It Works (Simple Architecture)

No bundler required — clean, modular JavaScript. On macOS, `npm start` also compiles two small native helpers the first time:

```text
src/
  main.js           # Electron tray, global hotkeys, multi-monitor overlay positioning
  capture.js        # Active-monitor screen capture in RAM + cursor coordinates
  win-worker.ps1    # Warm Windows native WinRT OCR + UI selection helper
  win-worker.js     # Persistent JSON-RPC bridge to the Windows helper
  mac-worker.js     # Same bridge for the macOS helper
  stealth.js        # Shows the popup outside screen capture
  whisper-stt.js    # Local Whisper ONNX speech-to-text with 5-min auto-sleep
  openrouter.js     # Streaming OpenRouter client with Primary + 2 Fallbacks
  config.js         # .env and local settings persistence
  tray.js           # Tray / menu bar icon, menu, and start-at-login toggle
  platform.js       # Platform check and Mac key names
  renderer/         # Floating obsidian-black & mint-green modal UI + audio recorder
native/mac/         # macOS helper (Vision OCR, selected text) and capture-exclusion add-on
scripts/            # Icon generator and macOS build scripts
tests/
  smoke.test.js     # Unit & smoke tests (`npm test`)
```

---

## License

MIT
