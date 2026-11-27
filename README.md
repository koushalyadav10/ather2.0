# AETHERA Agent — On-device Visual Perception for Lightweight Browser Agents

**Problem Statement ID:** SIH 2026 — PS 26171  
**Phase Status:** Phase 1 Complete (Real Browser-Side NameNet ONNX Inference + DOM Privacy Pipeline)

---

## Architecture Overview (Phase 1)

```text
[Active Web Page (DOM + Shadow DOM)]
        │
        ▼ (Pass 1: COLLECT_STRINGS via content.js — 15.2 KB)
[Content Script: withRecording(() => collectSnapshot())]
        │  (Only unique, uncached candidate strings)
        ▼
[Background Service Worker: nameModelRunner.ts]
        │  • onnxruntime-web (WASM, single-threaded for MV3 compatibility)
        │  • Model: extension/public/models/name_net.onnx (4.25 MB)
        │  • Fail-closed: errors abort preview, never release unredacted data
        ▼ (Pass 2: PRIME_NAMES -> SNAPSHOT)
[DOM Sanitizer + OffscreenCanvas Masker]
        │  • Masks regex PII (Aadhaar, PAN, Email, Phone, Cards, Creds, Geo)
        │  • Masks ML-detected person names ([NAME] + bounding rects)
        ▼
[Side Panel UI (React 18)] -> Redacted PNG + Sanitized Layout Snapshot
```

---

## ONNX Model & WASM Configuration

- **Model Location:** `extension/public/models/name_net.onnx` (4,460,118 bytes / 4.25 MB)
- **Generated From:** `ml/pii/train.py` -> `ml/pii/export_onnx.py`
- **Tensor Contract:**
  - Inputs: `ids` (`int64`, `[1, T, 20]`), `shapes` (`int64`, `[1, T]`)
  - Output: `logits` (`float32`, `[1, T, 2]`)
- **WASM Runtime Files:** Copied automatically by `extension/build.mjs` from `node_modules/onnxruntime-web/dist/` to `dist/ort/` (Chrome) and `dist-firefox/ort/` (Firefox).
- **MV3 CSP & Resources (`extension/public/manifest.json`):**
  - `content_security_policy.extension_pages`: `script-src 'self' 'wasm-unsafe-eval'; object-src 'self';`
  - `web_accessible_resources`: `models/*`, `ort/*`

---

## Setup, Build & Test Commands

### 1. Train & Export NameNet ONNX (Optional — already bundled in `extension/public/models/`)
```powershell
cd ml/pii
python gen_data.py --n-train 10000 --n-val 1000 --n-test 500
python train.py --epochs 8 --bs 64
python export_onnx.py
Copy-Item out/name_net.onnx ../../extension/public/models/name_net.onnx -Force
```

### 2. Install & Build Extension
```powershell
cd extension
npm.cmd install
npm.cmd run typecheck
npm.cmd run build            # Chrome -> extension/dist/
npm.cmd run build:firefox    # Firefox -> extension/dist-firefox/
```

### 3. Run Tests
```powershell
# Extension Vitest suite (14 files, 125 passed, 2 pre-existing todo)
cd extension
npm.cmd test

# Python tests (14 passed)
cd ..
python -m pytest ml/pii/test_common.py tools/datagen/test_labels.py
```

### 4. Load in Browser
- **Chrome:** `chrome://extensions/` -> Enable **Developer mode** -> **Load unpacked** -> select `extension/dist`.
- **Firefox:** `about:debugging#/runtime/this-firefox` -> **Load Temporary Add-on** -> select `extension/dist-firefox/manifest.json`.

---

## Known Limitations & Troubleshooting (Phase 1)

- **Scope:** Phase 1 implements real on-device `NameNet` ONNX inference and DOM pipeline integration. Face detection (Phase 2) and VLM/LLM backend integration (Phase 3+) are scheduled for subsequent phases.
- **WASM Loading Failure:** If you see `Failed to initialize NameNet ONNX session`, verify `dist/ort/ort-wasm-simd-threaded.wasm`, `dist/ort/ort-wasm-simd-threaded.mjs`, and `dist/models/name_net.onnx` exist and reload the extension in `chrome://extensions/`.
- **Single-Threaded WASM:** `ort.env.wasm.numThreads = 1` is enforced so MV3 service workers do not require `SharedArrayBuffer` / `Cross-Origin-Opener-Policy` headers.
