import type { Rect } from "../shared/types";

export function clampFaceRect(r: Rect, width: number, height: number): Rect | null {
  if (!Number.isFinite(r.x) || !Number.isFinite(r.y) || !Number.isFinite(r.w) || !Number.isFinite(r.h)) {
    return null;
  }
  const x0 = Math.max(0, Math.floor(r.x));
  const y0 = Math.max(0, Math.floor(r.y));
  const x1 = Math.min(width, Math.ceil(r.x + r.w));
  const y1 = Math.min(height, Math.ceil(r.y + r.h));
  if (x1 <= x0 || y1 <= y0) return null;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * Pixel-level irreversible face blur/pixelation fallback.
 * Modifies ONLY pixels inside the clamped face rectangles; all non-face pixels remain untouched.
 */
export function blurImageDataRegions(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  rects: Rect[],
  blockSize = 12
): void {
  if (rects.length === 0) return;
  const step = Math.max(4, Math.round(blockSize));

  for (const rawRect of rects) {
    const r = clampFaceRect(rawRect, width, height);
    if (!r) continue;

    for (let by = r.y; by < r.y + r.h; by += step) {
      const yEnd = Math.min(r.y + r.h, by + step);
      for (let bx = r.x; bx < r.x + r.w; bx += step) {
        const xEnd = Math.min(r.x + r.w, bx + step);
        let sumR = 0, sumG = 0, sumB = 0, sumA = 0, count = 0;

        for (let y = by; y < yEnd; y++) {
          for (let x = bx; x < xEnd; x++) {
            const idx = (y * width + x) * 4;
            sumR += rgba[idx];
            sumG += rgba[idx + 1];
            sumB += rgba[idx + 2];
            sumA += rgba[idx + 3];
            count++;
          }
        }

        if (count === 0) continue;
        const avgR = Math.round(sumR / count);
        const avgG = Math.round(sumG / count);
        const avgB = Math.round(sumB / count);
        const avgA = Math.round(sumA / count);

        for (let y = by; y < yEnd; y++) {
          for (let x = bx; x < xEnd; x++) {
            const idx = (y * width + x) * 4;
            rgba[idx] = avgR;
            rgba[idx + 1] = avgG;
            rgba[idx + 2] = avgB;
            rgba[idx + 3] = avgA;
          }
        }
      }
    }
  }
}

/**
 * Blurs all detected face rectangles on an OffscreenCanvas 2D context.
 * Uses native CanvasRenderingContext2D.filter when supported, with pixelation fallback otherwise.
 */
export function applyCanvasFaceBlur(
  ctx: OffscreenCanvasRenderingContext2D,
  source: CanvasImageSource,
  rects: Rect[],
  width: number,
  height: number
): void {
  if (rects.length === 0) return;
  const validRects = rects.map((r) => clampFaceRect(r, width, height)).filter((r): r is Rect => r !== null);
  if (validRects.length === 0) return;

  const supportsFilter = typeof (ctx as any).filter === "string";
  if (supportsFilter) {
    for (const r of validRects) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(r.x, r.y, r.w, r.h);
      ctx.clip();
      (ctx as any).filter = "blur(18px)";
      // Draw clipped region slightly expanded inside clip so edge pixels don't leak unblurred
      ctx.drawImage(source, 0, 0);
      ctx.restore();
    }
    return;
  }

  // Fallback: deterministic block pixelation on ImageData
  const imgData = ctx.getImageData(0, 0, width, height);
  blurImageDataRegions(imgData.data, width, height, validRects);
  ctx.putImageData(imgData, 0, 0);
}

/** Blurs detected face regions in a screenshot Blob and returns a PNG Blob preserving dimensions. */
export async function blurFacesInBlob(blob: Blob, faceRects: Rect[]): Promise<Blob> {
  const bmp = await createImageBitmap(blob);
  try {
    const canvas = new OffscreenCanvas(bmp.width, bmp.height);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("2D context unavailable for face blurring");
    ctx.drawImage(bmp, 0, 0);
    applyCanvasFaceBlur(ctx, bmp, faceRects, bmp.width, bmp.height);
    return await canvas.convertToBlob({ type: "image/png" });
  } finally {
    bmp.close();
  }
}
