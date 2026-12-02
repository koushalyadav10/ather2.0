import { describe, it, expect } from "vitest";
import { blurImageDataRegions, clampFaceRect } from "../src/sanitizer/faceMasker";
import { blackout, type Fillable } from "../src/sanitizer/canvasMasker";

describe("Face masking & combined PII redaction", () => {
  it("blurs pixels inside face rectangles while leaving non-face pixels completely untouched", () => {
    const w = 80;
    const h = 80;
    const orig = new Uint8ClampedArray(w * h * 4);

    // Paint checkerboard inside face region (10..50, 10..50) and solid color outside
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        if (x >= 10 && x < 50 && y >= 10 && y < 50) {
          const val = (x + y) % 2 === 0 ? 255 : 0;
          orig[idx] = val;
          orig[idx + 1] = val;
          orig[idx + 2] = val;
        } else {
          orig[idx] = 42;
          orig[idx + 1] = 100;
          orig[idx + 2] = 200;
        }
        orig[idx + 3] = 255;
      }
    }

    const blurred = new Uint8ClampedArray(orig);
    blurImageDataRegions(blurred, w, h, [{ x: 10, y: 10, w: 40, h: 40 }], 10);

    // Pixels inside face region must be averaged (~128), NOT original sharp 0/255 checkerboard
    const faceIdx = (20 * w + 20) * 4;
    expect(blurred[faceIdx]).toBeGreaterThan(80);
    expect(blurred[faceIdx]).toBeLessThan(180);

    // Pixels outside face region must remain 100% identical
    const outsideIdx = (5 * w + 5) * 4;
    expect(blurred[outsideIdx]).toBe(42);
    expect(blurred[outsideIdx + 1]).toBe(100);
    expect(blurred[outsideIdx + 2]).toBe(200);
  });

  it("handles multiple face regions and edge-of-image clamping safely", () => {
    const w = 60;
    const h = 60;
    const buf = new Uint8ClampedArray(w * h * 4).fill(150);
    expect(() =>
      blurImageDataRegions(buf, w, h, [
        { x: -10, y: -5, w: 25, h: 25 },
        { x: 45, y: 45, w: 30, h: 30 },
      ])
    ).not.toThrow();

    expect(clampFaceRect({ x: -10, y: -5, w: 25, h: 25 }, w, h)).toEqual({
      x: 0,
      y: 0,
      w: 15,
      h: 20,
    });
    expect(clampFaceRect({ x: 100, y: 100, w: 20, h: 20 }, w, h)).toBeNull();
  });

  it("combines face blur regions with PII blackout masks cleanly", () => {
    const calls: Array<{ x: number; y: number; w: number; h: number }> = [];
    const ctx: Fillable = {
      fillStyle: "",
      fillRect(x, y, w, h) {
        calls.push({ x, y, w, h });
      },
    };
    const w = 100;
    const h = 100;
    const buf = new Uint8ClampedArray(w * h * 4).fill(200);

    blurImageDataRegions(buf, w, h, [{ x: 10, y: 10, w: 30, h: 30 }]);
    blackout(ctx, [{ x: 50, y: 60, w: 40, h: 20 }]);

    expect(ctx.fillStyle).toBe("#000000");
    expect(calls).toEqual([{ x: 50, y: 60, w: 40, h: 20 }]);
  });
});
