# AETHERA AI — Privacy-First Natural-Language Browser & Windows Agent

**Problem Statement ID:** SIH 2026 — PS 26171  
**Status:** Phase 1 (NameNet ONNX) + Phase 2 (UltraFace Face Blurring) + Stage 1/2 (Offline Voice & Closed-Loop Browser/Desktop Agent)

---

## Architecture Overview

```text
[Voice (Whisper.cpp Native Host) / Text Input in Side Panel]
        │
        ▼
[Stage 1 Fast Offline Planner + Closed-Loop TaskEngine (taskEngine.ts)]
        ├── Simple/Direct/Hinglish Intents -> Typed Actions (NAVIGATE, TYPE_INTO, CLICK_TARGET, MEDIA_CONTROL, SCROLL, PRESS)
        └── Complex / Multi-Step / Desktop / Page Summary -> Local Desktop Agent (127.0.0.1:8765)
                ├── Local NLU: Qwen/Qwen2.5-0.5B-Instruct (Transformers/PyTorch, offline once cached)
                ├── Windows UIA Observer & Executor (uiautomation + win32gui + RapidOCR)
                └── Authenticated via per-install bearer token & strict origin allowlist
        │
        ▼
[Content Script (content.js) + Background Service Worker]
        ├── ScreenObserver: PII-redacted DOM, media playback, search results, WhatsApp compose state
        ├── NameNet (name_net.onnx) + UltraFace (ultraface-rfb-320.onnx) fail-closed privacy pipeline
        └── Condition-based post-action verification & bounded scroll-retry recovery
```

---

## Installation & Setup (Windows)

### 1. Load Browser Extension (Chrome / Edge / Firefox)
1. Build or use the prebuilt `extension/dist` (Chrome/Edge) or `extension/dist-firefox` (Firefox).
2. In Chrome/Edge: open `chrome://extensions/`, enable **Developer mode**, click **Load unpacked**, and select `extension\dist`.

### 2. Offline Voice Host (Whisper.cpp, Strict Offline Mode)
```powershell
cd native-host
.\setup_model.ps1
.\register_host.ps1
```

### 3. Windows Desktop Agent & Local NLU Model
```powershell
cd desktop-agent
.\setup_desktop_agent.ps1
```
- **Start Desktop Agent:** Double-click `desktop-agent\start_desktop_agent.bat` (or run `python desktop-agent\server.py`).
- **Stop Desktop Agent:** Press `Ctrl+C` in the terminal window.

### 4. Optional Cloud Mode (Gemini AI)
Gemini is **not required**. If you want optional cloud fallback, open **Gemini AI Settings** in the AETHERA Side Panel and save your personal API key (`chrome.storage.local`).

---

## Build & Test Commands

```powershell
cd extension
npm.cmd ci
npm.cmd run typecheck
npm.cmd run build            # Chrome -> extension/dist/
npm.cmd run build:firefox    # Firefox -> extension/dist-firefox/
npm.cmd test                 # 23 Vitest files, 178 passed | 2 todo

cd ..
python -m pytest desktop-agent/test_security.py -v          # 4 passed
python -m pytest -s native-host/test_voice_host.py -v       # 2 passed
python desktop-agent/test_e2e_browser.py                    # Real Chromium Playwright E2E
python desktop-agent/test_desktop_agent.py                  # Real Windows UIA / Downloads / NLU
```

---

## Documentation
- [`docs/PHASE1_AUDIT_REPORT.md`](docs/PHASE1_AUDIT_REPORT.md)
- [`docs/PHASE2_FACE_DETECTION_REPORT.md`](docs/PHASE2_FACE_DETECTION_REPORT.md)
- [`docs/PHASE3_GEMINI_REPORT.md`](docs/PHASE3_GEMINI_REPORT.md)
