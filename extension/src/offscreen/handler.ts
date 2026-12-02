import type { NameSpanEntry, OffscreenMsg, Rect } from "../shared/types";
import { blobToDataUrl, redactImageBlob } from "../sanitizer/canvasMasker";
import { detectFacesInBlob, type FaceDetection, type FaceModelConfig } from "../sanitizer/faceModelRunner";
import { predictNamesBatch, type NameModelConfig } from "../sanitizer/nameModelRunner";

export type OffscreenInferNamesResult =
  | { ok: true; entries: NameSpanEntry[] }
  | { ok: false; detail: string };

export type OffscreenRedactScreenshotResult =
  | { ok: true; imageDataUrl: string; faceCount: number }
  | { ok: false; detail: string };

export type OffscreenResult = OffscreenInferNamesResult | OffscreenRedactScreenshotResult;

export interface OffscreenDeps {
  predictNames?: (strings: string[], cfg?: NameModelConfig) => ReturnType<typeof predictNamesBatch>;
  detectFaces?: (blob: Blob, cfg?: FaceModelConfig) => Promise<FaceDetection[]>;
  redactImage?: (
    blob: Blob,
    rects: Rect[],
    viewport: { w: number; h: number },
    faceRects?: Rect[]
  ) => Promise<Blob>;
  toDataUrl?: (blob: Blob) => Promise<string>;
}

/**
 * Executes local ONNX inference (NameNet and UltraFace) and image redaction inside
 * the Chrome MV3 Offscreen Document (or Firefox background page).
 * Fails closed on any error — never returns unredacted screenshots or partial bypasses.
 */
export async function handleOffscreenMessage(
  msg: OffscreenMsg,
  deps: OffscreenDeps = {}
): Promise<OffscreenResult> {
  if (msg.type === "OFFSCREEN_INFER_NAMES") {
    try {
      const infer = deps.predictNames ?? predictNamesBatch;
      const predictions = await infer(msg.strings);
      const entries: NameSpanEntry[] = Array.from(predictions.entries()).map(([text, spans]) => [
        text,
        spans.map((s) => ({
          type: "NAME" as const,
          start: s.start,
          end: s.end,
          confidence: s.confidence,
        })),
      ]);
      return { ok: true, entries };
    } catch (err) {
      return {
        ok: false,
        detail: `On-device NameNet inference failed (fail closed): ${(err as Error).message}`,
      };
    }
  }

  if (msg.type === "OFFSCREEN_REDACT_SCREENSHOT") {
    try {
      if (!msg.dataUrl || !msg.dataUrl.startsWith("data:image/")) {
        return { ok: false, detail: "Invalid screenshot data URL (fail closed)" };
      }
      const raw = await (await fetch(msg.dataUrl)).blob();
      if (!raw || raw.size === 0) {
        return { ok: false, detail: "Decoded screenshot blob is empty (fail closed)" };
      }

      const detect = deps.detectFaces ?? detectFacesInBlob;
      const redact = deps.redactImage ?? redactImageBlob;
      const encode = deps.toDataUrl ?? blobToDataUrl;

      const faces = await detect(raw);
      const faceRects: Rect[] = faces.map((f) => f.rect);
      const redacted = await redact(raw, msg.maskRects, msg.viewport, faceRects);
      const imageDataUrl = await encode(redacted);

      return { ok: true, imageDataUrl, faceCount: faceRects.length };
    } catch (err) {
      return {
        ok: false,
        detail: `Privacy redaction failed in offscreen worker, no image released (fail closed): ${(err as Error).message}`,
      };
    }
  }

  return { ok: false, detail: `Unknown offscreen message type: ${(msg as any)?.type}` };
}
