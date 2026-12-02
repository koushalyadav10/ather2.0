import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  computeLetterbox,
  decodeUltraFaceBoxes,
  detectFacesInBlob,
  detectFacesInRgba,
  disposeFaceModelSession,
  FaceModelError,
  getFaceModelStats,
  initFaceModel,
  preprocessRgbaToUltraFaceTensor,
  resetFaceModelStatsForTest,
  ULTRAFACE_ANCHORS,
} from "../src/sanitizer/faceModelRunner";

const MODEL_PATH = resolve(__dirname, "../public/models/ultraface-rfb-320.onnx");
const modelBytes = new Uint8Array(readFileSync(MODEL_PATH));
const ONE_FACE_RGBA = new Uint8Array(readFileSync(resolve(__dirname, "fixtures/face_one_320x240.rgba")));
const TWO_FACE_RGBA = new Uint8Array(readFileSync(resolve(__dirname, "fixtures/face_two_640x360.rgba")));

beforeEach(async () => {
  await disposeFaceModelSession();
  resetFaceModelStatsForTest();
});

afterAll(async () => {
  await disposeFaceModelSession();
});

describe("UltraFace ONNX browser face detector", () => {
  it("loads ultraface-rfb-320.onnx and caches the session across calls", async () => {
    const s1 = await initFaceModel({ modelSource: modelBytes });
    expect(s1.inputNames).toContain("input");
    expect(s1.outputNames).toContain("scores");
    expect(s1.outputNames).toContain("boxes");

    const stats1 = getFaceModelStats();
    expect(stats1.initialized).toBe(true);
    expect(stats1.initCount).toBe(1);
    expect(stats1.provider).toBe("wasm");

    const s2 = await initFaceModel({ modelSource: modelBytes });
    expect(s2).toBe(s1);
    expect(getFaceModelStats().initCount).toBe(1);
  });

  it("detects a real face in the 320x240 public-domain portrait with zero network requests", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const faces = await detectFacesInRgba(ONE_FACE_RGBA, 320, 240, { modelSource: modelBytes });
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();

    expect(faces.length).toBe(1);
    expect(faces[0].confidence).toBeGreaterThan(0.9);
    expect(faces[0].rect.w).toBeGreaterThan(20);
    expect(faces[0].rect.h).toBeGreaterThan(20);
    expect(faces[0].rect.x).toBeGreaterThanOrEqual(0);
    expect(faces[0].rect.y).toBeGreaterThanOrEqual(0);
    expect(faces[0].rect.x + faces[0].rect.w).toBeLessThanOrEqual(320);
    expect(faces[0].rect.y + faces[0].rect.h).toBeLessThanOrEqual(240);
  });

  it("detects multiple faces in a widescreen 640x360 letterboxed image", async () => {
    const faces = await detectFacesInRgba(TWO_FACE_RGBA, 640, 360, { modelSource: modelBytes });
    expect(faces.length).toBe(2);
    const xs = faces.map((f) => f.rect.x).sort((a, b) => a - b);
    // Left face around x=40..280, right face around x=360..600
    expect(xs[0]).toBeLessThan(260);
    expect(xs[1]).toBeGreaterThan(340);
  });

  it("returns 0 faces on a clean non-face UI image", async () => {
    const blank = new Uint8ClampedArray(320 * 240 * 4).fill(20);
    for (let i = 3; i < blank.length; i += 4) blank[i] = 255;
    const faces = await detectFacesInRgba(blank, 320, 240, { modelSource: modelBytes });
    expect(faces).toEqual([]);
  });

  it("fails closed on invalid image buffers, empty blobs, corrupt models, and missing URLs", async () => {
    await expect(
      detectFacesInRgba(new Uint8ClampedArray(10), 320, 240, { modelSource: modelBytes })
    ).rejects.toThrow(FaceModelError);

    await expect(
      detectFacesInBlob(new Blob([]), { modelSource: modelBytes })
    ).rejects.toThrow(FaceModelError);

    await expect(
      detectFacesInRgba(ONE_FACE_RGBA, 320, 240, { modelSource: new Uint8Array([1, 2, 3]) })
    ).rejects.toThrow(FaceModelError);

    await expect(
      detectFacesInRgba(ONE_FACE_RGBA, 320, 240, { modelSource: "http://127.0.0.1:9/missing.onnx" })
    ).rejects.toThrow(FaceModelError);
  });
});

describe("Face preprocessing and bounding-box geometry", () => {
  it("computes aspect-ratio-preserving letterbox for widescreen and portrait images", () => {
    const wide = computeLetterbox(1280, 720);
    expect(wide.scale).toBeCloseTo(320 / 1280, 5);
    expect(wide.scaledW).toBe(320);
    expect(wide.scaledH).toBe(180);
    expect(wide.padX).toBe(0);
    expect(wide.padY).toBe(30);

    const tall = computeLetterbox(400, 800);
    expect(tall.scale).toBeCloseTo(240 / 800, 5);
    expect(tall.scaledW).toBe(120);
    expect(tall.scaledH).toBe(240);
    expect(tall.padX).toBe(100);
    expect(tall.padY).toBe(0);
  });

  it("normalizes RGBA into RGB CHW float32 tensor", () => {
    const rgba = new Uint8ClampedArray(4 * 4 * 4);
    for (let i = 0; i < 16; i++) {
      rgba[i * 4] = 255; // R
      rgba[i * 4 + 1] = 127; // G
      rgba[i * 4 + 2] = 0; // B
      rgba[i * 4 + 3] = 255;
    }
    const { tensorData } = preprocessRgbaToUltraFaceTensor(rgba, 4, 4);
    expect(tensorData.length).toBe(3 * 240 * 320);
    // Center pixel at (160, 120) should have R~1.0, G=0, B~-0.992
    const idx = 120 * 320 + 160;
    expect(tensorData[idx]).toBeCloseTo((255 - 127) / 128, 3);
    expect(tensorData[240 * 320 + idx]).toBeCloseTo(0, 3);
    expect(tensorData[2 * 240 * 320 + idx]).toBeCloseTo((0 - 127) / 128, 3);
  });

  it("applies NMS, clamping, padding, and rejects invalid/NaN boxes", () => {
    const scores = new Float32Array(ULTRAFACE_ANCHORS * 2);
    const boxes = new Float32Array(ULTRAFACE_ANCHORS * 4);
    const lb = computeLetterbox(640, 360); // padY=30, scale=0.5

    // Anchor 0: strong face at center
    scores[0 * 2 + 1] = 0.95;
    boxes[0 * 4 + 0] = 0.4;
    boxes[0 * 4 + 1] = 0.3;
    boxes[0 * 4 + 2] = 0.6;
    boxes[0 * 4 + 3] = 0.7;

    // Anchor 1: overlapping duplicate with lower score (must be suppressed by NMS)
    scores[1 * 2 + 1] = 0.80;
    boxes[1 * 4 + 0] = 0.41;
    boxes[1 * 4 + 1] = 0.31;
    boxes[1 * 4 + 2] = 0.59;
    boxes[1 * 4 + 3] = 0.69;

    // Anchor 2: edge box exceeding bounds (must clamp to 0..640, 0..360)
    scores[2 * 2 + 1] = 0.90;
    boxes[2 * 4 + 0] = -0.1;
    boxes[2 * 4 + 1] = 0.0;
    boxes[2 * 4 + 2] = 0.12;
    boxes[2 * 4 + 3] = 0.3;

    // Anchor 3: invalid NaN box (must be rejected)
    scores[3 * 2 + 1] = 0.99;
    boxes[3 * 4 + 0] = Number.NaN;

    const dets = decodeUltraFaceBoxes(scores, boxes, lb, { padRatio: 0.1 });
    expect(dets.length).toBe(2);
    for (const d of dets) {
      expect(d.rect.x).toBeGreaterThanOrEqual(0);
      expect(d.rect.y).toBeGreaterThanOrEqual(0);
      expect(d.rect.w).toBeGreaterThan(0);
      expect(d.rect.h).toBeGreaterThan(0);
      expect(d.rect.x + d.rect.w).toBeLessThanOrEqual(640);
      expect(d.rect.y + d.rect.h).toBeLessThanOrEqual(360);
    }
  });
});
