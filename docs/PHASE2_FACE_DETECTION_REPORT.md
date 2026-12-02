# Phase 2 Implementation & Verification Report — In-Browser Face Detection & Blurring

**Project:** AETHERA Agent (SIH 2026 — PS 26171)  
**Date:** 2026-11-27

---

## 1. Face Detection Model Provenance & Specifications

- **Model Name:** UltraFace (`version-RFB-320.onnx`)
- **Source:** Official ONNX Model Zoo (`https://github.com/onnx/models/tree/main/validated/vision/body_analysis/ultraface`), originally trained by Linzaer (`Ultra-Light-Fast-Generic-Face-Detector-1MB`).
- **License:** MIT License
- **Local Artifact:** `extension/public/models/ultraface-rfb-320.onnx` (`1,270,727` bytes / **1.21 MB**)
- **Runtime:** `onnxruntime-web` (WASM backend, `numThreads = 1`, zero external downloads at runtime)
- **Exact Tensor Contract:**
  - **Input:** `input` — `float32`, shape `[1, 3, 240, 320]` (NCHW, RGB, normalized via `(pixel - 127.0) / 128.0`)
  - **Output 1:** `scores` — `float32`, shape `[1, 4420, 2]` (`[background_prob, face_prob]`)
  - **Output 2:** `boxes` — `float32`, shape `[1, 4420, 4]` (normalized `[x1, y1, x2, y2]` in `[0, 1]` over `320x240`)

---

## 2. Architecture & Pipeline Integration

### Preprocessing (`extension/src/sanitizer/faceModelRunner.ts`)
- Decodes screenshot `Blob` locally via `createImageBitmap` + `OffscreenCanvas` (`detectFacesInBlob`) or accepts raw RGBA buffers (`detectFacesInRgba`).
- Preserves aspect ratio using `computeLetterbox(srcW, srcH, 320, 240)` with neutral gray padding (`127`, normalized to `0.0`) so wide or tall screenshots do not distort facial proportions.
- Converts RGBA to RGB NCHW `Float32Array`.

### Bounding-Box Postprocessing (`decodeUltraFaceBoxes`)
- Filters 4,420 anchors by `confidenceThreshold` (default `0.65`).
- Inverts letterbox padding (`padX`, `padY`) and `scale` back into original screenshot pixel coordinates.
- Rejects `NaN`/non-finite boxes and tiny/degenerate boxes (`< 4px`).
- Applies Non-Maximum Suppression (`iouThreshold = 0.35`) to remove duplicate overlapping boxes.
- Applies `12%` conservative padding (`padRatio = 0.12`) and clamps strictly to `[0, srcW] x [0, srcH]`.

### Face Blurring (`extension/src/sanitizer/faceMasker.ts`)
- `applyCanvasFaceBlur` blurs each detected face region on `OffscreenCanvas` (`ctx.filter = "blur(18px)"` clipped to clamped face boxes, with deterministic block-pixelation fallback `blurImageDataRegions` when `ctx.filter` is unavailable).
- Non-face pixels remain untouched; screenshot dimensions are preserved; returns a valid PNG `Blob`.

### End-to-End 10-Step Pipeline (`extension/src/background/index.ts` & `canvasMasker.ts`)
1. `COLLECT_STRINGS` from DOM (including 2–3 char short names and Shadow DOM).
2. Local `NameNet` ONNX inference (`predictNamesBatch`).
3. `PRIME_NAMES` into content script `nameCache`.
4. `SNAPSHOT` -> sanitized DOM layout + `maskRects` (fail closed if `!complete`).
5. `captureVisibleTab` locally in background worker.
6. Local UltraFace ONNX face detection (`detectFacesInBlob(raw)`).
7. Convert face detections to `faceRects`.
8. Combine `faceRects` with DOM PII `snapshot.maskRects`.
9. Apply face blur + PII `#000000` blackout in `redactImageBlob()`.
10. Release ONLY the sanitized PNG; raw screenshot `ImageBitmap` is closed in `finally`.

### Fail-Closed Security
- If `ultraface-rfb-320.onnx` fails to load, inference fails, image decoding fails, or `OffscreenCanvas` fails, `getSanitizedPreview()` aborts and returns `ok: false` without releasing any image.
- If UltraFace runs cleanly and finds `0` faces, the PII-redacted screenshot is allowed to proceed.

---

## 3. Measured Performance Benchmarks (Windows 11 x64, Node.js v24.16.0, WASM)

- **Model File Size:** `1,270,727` bytes (**1.21 MB**)
- **Model Init Time:** **669.14 ms**
- **First Inference (Cold, 320x240):** **110.47 ms**
- **Process RSS Delta:** **90.80 MB**

| Screenshot Resolution | Detected Faces | Avg Inference Latency | Avg Blur Latency | Total Face Sanitization |
|---|---|---|---|---|
| `320x240` | 1 | `46.18 ms` | `0.61 ms` | `46.79 ms` |
| `640x360` (letterboxed) | 2 | `43.63 ms` | `0.64 ms` | `44.27 ms` |
| `1280x720` (letterboxed) | 3 | `40.16 ms` | `1.90 ms` | `42.06 ms` |

---

## 4. Verification Summary

- **TypeScript (`npm.cmd run typecheck`):** PASS (0 errors)
- **Vitest (`npm.cmd test`):** PASS — **16 test files passed**, **137 passed tests**, **2 pre-existing `todo`**, **0 failed**
  - `tests/faceModelRunner.test.ts`: 8/8 passed (real 1-face NASA portrait, 2-face 640x360 widescreen, 0-face blank, NMS/clamping/padding, fail-closed, 0 network requests)
  - `tests/faceMasker.test.ts`: 3/3 passed (face pixel blurring, untouched non-face pixels, edge clamping, combined PII blackout)
- **Python Pytest:** PASS — 14/14 passed
- **Chrome Build (`npm.cmd run build`):** PASS (`dist/`)
- **Firefox Build (`npm.cmd run build:firefox`):** PASS (`dist-firefox/` with `background.scripts`)
- **Live Browser Status:** Not executed in a live GUI Chrome/Firefox window in this environment; all inference, preprocessing, masking, and manifest checks were verified locally in Node/Vitest/esbuild.
