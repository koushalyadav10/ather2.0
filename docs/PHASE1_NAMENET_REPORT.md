# Phase 1 Implementation & Verification Report — AETHERA Agent

**Project:** AETHERA Agent (SIH 2026 — PS 26171)  
**Working Directory:** `C:\Users\hp\Downloads\project\ather2.0`  
**Phase:** Phase 1 — Browser-Side NameNet ONNX Inference & DOM Scanner Integration

---

## 1. Model & Architecture Summary

- **Model:** `NameNet` (1D CNN with FNV-1a hashed character n-grams `NB=32768`, `K=20`, shape embeddings).
- **ONNX Artifact:** `extension/public/models/name_net.onnx` (4,460,118 bytes / 4.25 MB).
- **PyTorch -> ONNX Parity:** Verified over 203 texts with `max |torch - onnx| = 1.67e-06` (`< 1e-4`).
- **TypeScript <-> Python Feature Parity:** Enforced by `tests/nameFeatures.test.ts` (29/29 tests passing against `nameFeatures.golden.json`).
- **Browser Execution Architecture:**
  - `extension/src/content/index.ts` (`15.2 KB`) handles `COLLECT_STRINGS` (Pass 1 via `withRecording`) and `PRIME_NAMES` / `SNAPSHOT` (Pass 2).
  - `extension/src/background/index.ts` (`414.9 KB`) runs `predictNamesBatch` using `onnxruntime-web` (WASM, `numThreads=1`) under extension CSP `'wasm-unsafe-eval'`, caching the `InferenceSession` singleton (`initCount = 1`).
  - **Fail-Closed Policy:** Any ONNX load or inference error aborts `getSanitizedPreview()` and returns `ok: false` without releasing any screenshot or snapshot.

---

## 2. Measured Performance Results (Local Machine)

Measured on Windows 11 x64, Node.js v24.16.0, `onnxruntime-web` WASM backend:
- **Model File Size:** 4,460,118 bytes (4.25 MB)
- **Model Load / Session Init Time:** 600.5 ms
- **First Inference Latency (Cold):** 98.27 ms
- **Repeated Inference Latency (Warm, 50 runs):**
  - Average: **1.481 ms**
  - Min: **0.636 ms**
  - Max: **4.873 ms**
- **Session Initialization Count:** **1** (cached across all calls)
- **Process RSS Delta:** 85.39 MB
- **Large DOM Scan (300 rows, deduplicated):** Passed in < 2.2s total test time with `< 20` unique ONNX calls.

---

## 3. Test & Build Verification

- `npm.cmd run typecheck`: **PASS** (0 errors)
- `npm.cmd run build` (Chrome): **PASS** (`dist/background.js` 414.9kb, `dist/content.js` 15.2kb, `dist/sidepanel.js` 145.1kb, `dist/ort/`, `dist/models/name_net.onnx`)
- `npm.cmd run build:firefox` (Firefox): **PASS** (`dist-firefox/` with adapted `manifest.json`)
- `npm.cmd test`: **PASS** — **14 test files passed, 125 passed tests, 2 pre-existing `todo` items** (0 failures)
- `python -m pytest ml/pii/test_common.py tools/datagen/test_labels.py`: **PASS** — **14 passed tests**
