# Phase 1 Audit & Corrections Report — AETHERA Agent

**Project:** AETHERA Agent (SIH 2026 — PS 26171)  
**Date:** 2026-11-27

---

## 1. Audit Findings & Corrections Completed

### A1. Short Name Candidate Collection (2–3 Character Names)
- **Finding:** `extension/src/sanitizer/detector.ts` returned early on `text.length < 4`. As a result, 2–3 character names (e.g., `"Om"`, `"Raj"`, `"Sai"`) never reached `customDetectors` (`nameCache.ts`) and were never recorded by `withRecording()` for `NameNet` inference.
- **Correction:** Updated `detectPII()` in `extension/src/sanitizer/detector.ts` to allow `text.length >= 2` to reach `customDetectors` (NameNet cache/recorder) while keeping regex `RULES` gated on `text.length >= 4` so regex rules are not unnecessarily executed on 2–3 char strings.
- **Verification:** Added unit test in `extension/tests/namePipeline.test.ts` verifying `"Om"` and `"Raj"` are recorded by `collectUnprimedStrings()` and inferred cleanly without error, while 1-char `"x"` remains skipped.

### A2. Firefox MV3 Manifest Compatibility
- **Finding:** `dist-firefox/manifest.json` retained `"background": { "service_worker": "background.js", "type": "module" }`, which is Chrome-specific; Firefox MV3 uses `background.scripts`.
- **Correction:** Updated `extension/build.mjs` so `--firefox` outputs `"background": { "scripts": ["background.js"], "type": "module" }`, while Chrome (`dist/`) retains `"service_worker"`.
- **Verification:** Validated both `dist/manifest.json` and `dist-firefox/manifest.json` and verified all referenced assets (`background.js`, `content.js`, `sidepanel.html`, `sidepanel.js`, `models/*`, `ort/*`) exist with zero missing files.

### A3. NameNet Quality Evaluation (Thresholds `0.3`, `0.5`, `0.7`)
Evaluated `ml/pii/out/name_net.onnx` using `ml/pii/evaluate.py` on `test_iid` (500 sentences, 207 clean) and `test_ood` (500 sentences, 200 clean):

| Dataset | Threshold | Recall | Precision | Clean Sentences Flagged (FP) |
|---|---|---|---|---|
| `test_iid` (500) | `0.3` | `0.981` | `0.842` | `0.164` |
| `test_iid` (500) | `0.5` | `0.959` | `0.937` | `0.053` |
| `test_iid` (500) | `0.7` | `0.899` | `0.956` | `0.029` |
| `test_ood` (500) | `0.3` | `0.926` | `0.680` | `0.380` |
| `test_ood` (500) | `0.5` | `0.877` | `0.762` | `0.240` |
| `test_ood` (500) | `0.7` | `0.791` | `0.867` | `0.105` |

- **Tradeoff Decision:** Kept default threshold at `0.5` in `nameModelRunner.ts` (best privacy-first balance: `95.9%` IID recall / `87.7%` OOD recall). Pre-existing `tests/nameModel.benchmark.test.ts` (`cleanFlagged = 0.15` on `nameHeldout.json`, with its pre-existing `it.todo` for `<= 0.05`) was preserved untouched without overfitting.

### A4. Dependency & Regression Verification
- `npm ci` / `npm test` / `npm run typecheck` / `npm run build` / `npm run build:firefox` / Python `pytest` all verified.

### A5. Security Review (`web_accessible_resources`)
- **Finding:** `extension/public/manifest.json` exposed `models/*` and `ort/*` via `web_accessible_resources` to `<all_urls>`, allowing arbitrary websites to fingerprint the extension.
- **Correction:** Removed `web_accessible_resources` from `manifest.json`. Because `onnxruntime-web` runs strictly inside the extension's own background context (`background.js`), extension-origin `chrome.runtime.getURL(...)` fetches work internally without exposing model or WASM files to external websites.

---

## 2. Remaining Phase 1 Limitations
- Pre-existing `it.todo` in `tests/nameModel.benchmark.test.ts` (`cleanFlagged <= 0.05`) remains open because `nameHeldout.json` was not overfitted.
- Live interactive Chrome/Firefox browser extension UI loading was not executed in this headless CLI environment.
