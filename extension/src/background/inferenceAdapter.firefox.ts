import type { Rect } from "../shared/types";
import {
  handleOffscreenMessage,
  type OffscreenInferNamesResult,
  type OffscreenRedactScreenshotResult,
} from "../offscreen/handler";

/**
 * Firefox MV3 uses a background script page (not ServiceWorkerGlobalScope),
 * so ONNX Runtime Web WASM runs directly here without chrome.offscreen.
 */
export async function inferNamesInBackground(strings: string[]): Promise<OffscreenInferNamesResult> {
  return (await handleOffscreenMessage({
    target: "offscreen",
    type: "OFFSCREEN_INFER_NAMES",
    strings,
  })) as OffscreenInferNamesResult;
}

export async function redactScreenshotInBackground(
  dataUrl: string,
  maskRects: Rect[],
  viewport: { w: number; h: number }
): Promise<OffscreenRedactScreenshotResult> {
  return (await handleOffscreenMessage({
    target: "offscreen",
    type: "OFFSCREEN_REDACT_SCREENSHOT",
    dataUrl,
    maskRects,
    viewport,
  })) as OffscreenRedactScreenshotResult;
}
