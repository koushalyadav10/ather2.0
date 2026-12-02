import type { Rect } from "../shared/types";
import type { OffscreenInferNamesResult, OffscreenRedactScreenshotResult } from "../offscreen/handler";
import { sendToOffscreen } from "./offscreenClient";

export async function inferNamesInBackground(strings: string[]): Promise<OffscreenInferNamesResult> {
  return sendToOffscreen<OffscreenInferNamesResult>({
    target: "offscreen",
    type: "OFFSCREEN_INFER_NAMES",
    strings,
  });
}

export async function redactScreenshotInBackground(
  dataUrl: string,
  maskRects: Rect[],
  viewport: { w: number; h: number }
): Promise<OffscreenRedactScreenshotResult> {
  return sendToOffscreen<OffscreenRedactScreenshotResult>({
    target: "offscreen",
    type: "OFFSCREEN_REDACT_SCREENSHOT",
    dataUrl,
    maskRects,
    viewport,
  });
}
