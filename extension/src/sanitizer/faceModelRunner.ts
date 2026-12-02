import * as ort from "onnxruntime-web";
import type { Rect } from "../shared/types";

export const ULTRAFACE_WIDTH = 320;
export const ULTRAFACE_HEIGHT = 240;
export const ULTRAFACE_ANCHORS = 4420;
const DEFAULT_CONF_THRESHOLD = 0.65;
const DEFAULT_IOU_THRESHOLD = 0.35;
const DEFAULT_PAD_RATIO = 0.12;

export class FaceModelError extends Error {
  constructor(message: string, public readonly causeError?: unknown) {
    super(message);
    this.name = "FaceModelError";
  }
}

export interface FaceDetection {
  rect: Rect;
  confidence: number;
}

export interface LetterboxInfo {
  scale: number;
  scaledW: number;
  scaledH: number;
  padX: number;
  padY: number;
  srcW: number;
  srcH: number;
}

export interface FaceModelConfig {
  modelSource?: string | Uint8Array;
  wasmPaths?: string;
  preferWebGPU?: boolean;
  confidenceThreshold?: number;
  iouThreshold?: number;
  padRatio?: number;
}

export interface FaceModelStats {
  initialized: boolean;
  initCount: number;
  provider: string | null;
  loadTimeMs: number | null;
}

let session: ort.InferenceSession | null = null;
let initPromise: Promise<ort.InferenceSession> | null = null;
let initCount = 0;
let activeProvider: string | null = null;
let lastLoadTimeMs: number | null = null;
let activeSourceKey: string | null = null;

function isExtensionContext(): boolean {
  return typeof chrome !== "undefined" && !!chrome.runtime?.getURL;
}

function configureOrtEnv(wasmPaths?: string): void {
  if (wasmPaths) {
    ort.env.wasm.wasmPaths = wasmPaths;
  } else if (isExtensionContext()) {
    ort.env.wasm.wasmPaths = chrome.runtime.getURL("ort/");
  }
  ort.env.wasm.numThreads = 1;
  ort.env.logLevel = "error";
}

function resolveDefaultModelSource(): string {
  if (isExtensionContext()) {
    return chrome.runtime.getURL("models/ultraface-rfb-320.onnx");
  }
  throw new FaceModelError("No UltraFace modelSource provided outside browser extension context");
}

function sourceKeyOf(src: string | Uint8Array): string {
  return typeof src === "string" ? `url:${src}` : `bytes:${src.byteLength}`;
}

async function loadModelBytes(src: string | Uint8Array): Promise<Uint8Array> {
  if (src instanceof Uint8Array) {
    if (src.byteLength === 0) throw new FaceModelError("UltraFace model buffer is empty");
    return src;
  }
  let resp: Response;
  try {
    resp = await fetch(src);
  } catch (err) {
    throw new FaceModelError(`Failed to fetch UltraFace model from ${src}`, err);
  }
  if (!resp.ok) {
    throw new FaceModelError(`Failed to load UltraFace model from ${src}: HTTP ${resp.status}`);
  }
  const buf = new Uint8Array(await resp.arrayBuffer());
  if (buf.byteLength === 0) {
    throw new FaceModelError(`Loaded UltraFace model from ${src} is empty`);
  }
  return buf;
}

function validateSessionIO(sess: ort.InferenceSession): void {
  if (!sess.inputNames.includes("input")) {
    throw new FaceModelError(`Invalid UltraFace input names: ${JSON.stringify(sess.inputNames)}`);
  }
  if (!sess.outputNames.includes("scores") || !sess.outputNames.includes("boxes")) {
    throw new FaceModelError(`Invalid UltraFace output names: ${JSON.stringify(sess.outputNames)}`);
  }
}

/** Computes aspect-ratio-preserving letterbox parameters for 320x240 UltraFace input. */
export function computeLetterbox(
  srcW: number,
  srcH: number,
  dstW = ULTRAFACE_WIDTH,
  dstH = ULTRAFACE_HEIGHT
): LetterboxInfo {
  if (!Number.isFinite(srcW) || !Number.isFinite(srcH) || srcW <= 0 || srcH <= 0) {
    throw new FaceModelError(`Invalid image dimensions: ${srcW}x${srcH}`);
  }
  const scale = Math.min(dstW / srcW, dstH / srcH);
  const scaledW = Math.max(1, Math.round(srcW * scale));
  const scaledH = Math.max(1, Math.round(srcH * scale));
  const padX = Math.floor((dstW - scaledW) / 2);
  const padY = Math.floor((dstH - scaledH) / 2);
  return { scale, scaledW, scaledH, padX, padY, srcW, srcH };
}

/**
 * Resizes RGBA pixel buffer with aspect-ratio letterboxing into 320x240 RGB NCHW Float32Array,
 * normalized via (pixel - 127.0) / 128.0 per UltraFace RFB-320 specification.
 */
export function preprocessRgbaToUltraFaceTensor(
  rgba: Uint8ClampedArray | Uint8Array,
  srcW: number,
  srcH: number
): { tensorData: Float32Array; letterbox: LetterboxInfo } {
  const expectedLen = srcW * srcH * 4;
  if (!rgba || rgba.length !== expectedLen) {
    throw new FaceModelError(
      `Invalid RGBA buffer length: expected ${expectedLen} for ${srcW}x${srcH}, got ${rgba?.length ?? 0}`
    );
  }

  const lb = computeLetterbox(srcW, srcH, ULTRAFACE_WIDTH, ULTRAFACE_HEIGHT);
  const planeSize = ULTRAFACE_WIDTH * ULTRAFACE_HEIGHT;
  // Neutral gray fill (127 - 127) / 128 = 0.0
  const out = new Float32Array(3 * planeSize);

  for (let dy = 0; dy < lb.scaledH; dy++) {
    const sy = Math.min(srcH - 1, Math.floor((dy + 0.5) / lb.scale));
    const dstY = dy + lb.padY;
    for (let dx = 0; dx < lb.scaledW; dx++) {
      const sx = Math.min(srcW - 1, Math.floor((dx + 0.5) / lb.scale));
      const srcIdx = (sy * srcW + sx) * 4;
      const dstIdx = dstY * ULTRAFACE_WIDTH + (dx + lb.padX);

      out[dstIdx] = (rgba[srcIdx] - 127.0) / 128.0; // R
      out[planeSize + dstIdx] = (rgba[srcIdx + 1] - 127.0) / 128.0; // G
      out[2 * planeSize + dstIdx] = (rgba[srcIdx + 2] - 127.0) / 128.0; // B
    }
  }

  return { tensorData: out, letterbox: lb };
}

function iou(a: Rect, b: Rect): number {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.w, b.x + b.w);
  const y1 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  if (inter <= 0) return 0;
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * Converts UltraFace [1, 4420, 2] scores and [1, 4420, 4] normalized boxes
 * into clamped, NMS-filtered, conservatively padded screenshot pixel bounding boxes.
 */
export function decodeUltraFaceBoxes(
  scores: Float32Array,
  boxes: Float32Array,
  lb: LetterboxInfo,
  opts: { confidenceThreshold?: number; iouThreshold?: number; padRatio?: number } = {}
): FaceDetection[] {
  if (scores.length !== ULTRAFACE_ANCHORS * 2 || boxes.length !== ULTRAFACE_ANCHORS * 4) {
    throw new FaceModelError(
      `Invalid UltraFace output array lengths: scores=${scores.length}, boxes=${boxes.length}`
    );
  }

  const confThr = opts.confidenceThreshold ?? DEFAULT_CONF_THRESHOLD;
  const iouThr = opts.iouThreshold ?? DEFAULT_IOU_THRESHOLD;
  const padRatio = opts.padRatio ?? DEFAULT_PAD_RATIO;

  const candidates: FaceDetection[] = [];

  for (let i = 0; i < ULTRAFACE_ANCHORS; i++) {
    const faceProb = scores[i * 2 + 1];
    if (!Number.isFinite(faceProb) || faceProb < confThr) continue;

    const nx1 = boxes[i * 4];
    const ny1 = boxes[i * 4 + 1];
    const nx2 = boxes[i * 4 + 2];
    const ny2 = boxes[i * 4 + 3];
    if (![nx1, ny1, nx2, ny2].every(Number.isFinite)) continue;

    // Map normalized [0,1] in 320x240 letterboxed space -> original image pixels
    const x1 = (nx1 * ULTRAFACE_WIDTH - lb.padX) / lb.scale;
    const y1 = (ny1 * ULTRAFACE_HEIGHT - lb.padY) / lb.scale;
    const x2 = (nx2 * ULTRAFACE_WIDTH - lb.padX) / lb.scale;
    const y2 = (ny2 * ULTRAFACE_HEIGHT - lb.padY) / lb.scale;

    const cx1 = Math.max(0, Math.min(lb.srcW, x1));
    const cy1 = Math.max(0, Math.min(lb.srcH, y1));
    const cx2 = Math.max(0, Math.min(lb.srcW, x2));
    const cy2 = Math.max(0, Math.min(lb.srcH, y2));

    const w = cx2 - cx1;
    const h = cy2 - cy1;
    if (w < 4 || h < 4) continue;

    candidates.push({
      rect: { x: Math.round(cx1), y: Math.round(cy1), w: Math.round(w), h: Math.round(h) },
      confidence: faceProb,
    });
  }

  // Non-Maximum Suppression (descending confidence)
  candidates.sort((a, b) => b.confidence - a.confidence);
  const kept: FaceDetection[] = [];
  for (const cand of candidates) {
    if (kept.every((k) => iou(k.rect, cand.rect) < iouThr)) {
      kept.push(cand);
    }
  }

  // Apply conservative padding & clamp to image boundaries
  return kept.map((det) => {
    const padX = Math.round(det.rect.w * padRatio);
    const padY = Math.round(det.rect.h * padRatio);
    const x0 = Math.max(0, det.rect.x - padX);
    const y0 = Math.max(0, det.rect.y - padY);
    const x1 = Math.min(lb.srcW, det.rect.x + det.rect.w + padX);
    const y1 = Math.min(lb.srcH, det.rect.y + det.rect.h + padY);
    return {
      rect: { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) },
      confidence: det.confidence,
    };
  });
}

export async function initFaceModel(config: FaceModelConfig = {}): Promise<ort.InferenceSession> {
  const src = config.modelSource ?? resolveDefaultModelSource();
  const key = sourceKeyOf(src);

  if (session && activeSourceKey === key) return session;
  if (initPromise && activeSourceKey === key) return initPromise;

  activeSourceKey = key;
  initPromise = (async () => {
    const t0 = performance.now();
    configureOrtEnv(config.wasmPaths);
    const bytes = await loadModelBytes(src);

    const canWebGPU =
      Boolean(config.preferWebGPU) && typeof navigator !== "undefined" && "gpu" in navigator;
    const providers: string[] = canWebGPU ? ["webgpu", "wasm"] : ["wasm"];

    let lastErr: unknown;
    for (const ep of providers) {
      try {
        const created = await ort.InferenceSession.create(bytes, { executionProviders: [ep] });
        validateSessionIO(created);
        session = created;
        activeProvider = ep;
        initCount += 1;
        lastLoadTimeMs = Math.round((performance.now() - t0) * 100) / 100;
        return created;
      } catch (err) {
        lastErr = err;
      }
    }

    activeSourceKey = null;
    initPromise = null;
    throw new FaceModelError(
      `Failed to initialize UltraFace ONNX session (${providers.join(", ")}): ${(lastErr as Error)?.message ?? lastErr}`,
      lastErr
    );
  })();

  try {
    return await initPromise;
  } catch (err) {
    initPromise = null;
    throw err;
  }
}

/** Runs real local UltraFace ONNX inference on an RGBA pixel buffer. */
export async function detectFacesInRgba(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  config: FaceModelConfig = {}
): Promise<FaceDetection[]> {
  const { tensorData, letterbox } = preprocessRgbaToUltraFaceTensor(rgba, width, height);
  const sess = await initFaceModel(config);

  let outputs: ort.InferenceSession.OnnxValueMapType;
  try {
    const inputTensor = new ort.Tensor("float32", tensorData, [
      1,
      3,
      ULTRAFACE_HEIGHT,
      ULTRAFACE_WIDTH,
    ]);
    outputs = await sess.run({ input: inputTensor });
  } catch (err) {
    throw new FaceModelError(`UltraFace ONNX inference failed: ${(err as Error).message}`, err);
  }

  const scores = outputs.scores;
  const boxes = outputs.boxes;
  if (
    !scores?.data ||
    !boxes?.data ||
    scores.dims.length !== 3 ||
    scores.dims[1] !== ULTRAFACE_ANCHORS ||
    scores.dims[2] !== 2 ||
    boxes.dims.length !== 3 ||
    boxes.dims[1] !== ULTRAFACE_ANCHORS ||
    boxes.dims[2] !== 4
  ) {
    throw new FaceModelError(
      `Unexpected UltraFace output tensor shapes: scores=${JSON.stringify(scores?.dims)}, boxes=${JSON.stringify(boxes?.dims)}`
    );
  }

  return decodeUltraFaceBoxes(
    scores.data as Float32Array,
    boxes.data as Float32Array,
    letterbox,
    config
  );
}

/** Decodes a screenshot Blob locally via OffscreenCanvas and runs UltraFace ONNX face detection. */
export async function detectFacesInBlob(
  blob: Blob,
  config: FaceModelConfig = {}
): Promise<FaceDetection[]> {
  if (!blob || blob.size === 0) {
    throw new FaceModelError("Empty screenshot blob cannot be scanned for faces");
  }
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(blob);
  } catch (err) {
    throw new FaceModelError(`Failed to decode screenshot image: ${(err as Error).message}`, err);
  }
  try {
    const canvas = new OffscreenCanvas(bmp.width, bmp.height);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new FaceModelError("2D context unavailable for face detection preprocessing");
    ctx.drawImage(bmp, 0, 0);
    const imgData = ctx.getImageData(0, 0, bmp.width, bmp.height);
    return await detectFacesInRgba(imgData.data, bmp.width, bmp.height, config);
  } finally {
    bmp.close();
  }
}

export function getFaceModelStats(): FaceModelStats {
  return {
    initialized: session !== null,
    initCount,
    provider: activeProvider,
    loadTimeMs: lastLoadTimeMs,
  };
}

export async function disposeFaceModelSession(): Promise<void> {
  if (session && typeof (session as any).release === "function") {
    try {
      await (session as any).release();
    } catch {
      // ignore release errors during teardown
    }
  }
  session = null;
  initPromise = null;
  activeProvider = null;
  activeSourceKey = null;
  lastLoadTimeMs = null;
}

export function resetFaceModelStatsForTest(): void {
  initCount = 0;
}
