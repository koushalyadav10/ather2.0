import * as ort from "onnxruntime-web";
import type { PIIMatch } from "./detector";
import { decodeNames, featurize, flattenFeatures, K, pName, tokenize } from "./nameFeatures";

export class NameModelError extends Error {
  constructor(message: string, public readonly causeError?: unknown) {
    super(message);
    this.name = "NameModelError";
  }
}

export interface NameModelConfig {
  /** URL or filesystem path/bytes for name_net.onnx. */
  modelSource?: string | Uint8Array;
  /** Optional directory/prefix for ORT WASM binaries. */
  wasmPaths?: string;
  /** Try WebGPU before WASM when available. Default false (prefer WASM for broad compatibility). */
  preferWebGPU?: boolean;
  /** Classification probability threshold. Default 0.5. */
  threshold?: number;
}

export interface NameModelStats {
  initialized: boolean;
  initCount: number;
  provider: string | null;
  loadTimeMs: number | null;
}

const DEFAULT_THRESHOLD = 0.72;
const MIN_TEXT_LEN = 2;

const UI_NON_NAME_WORDS = new Set([
  "webcam", "camera", "testing", "area", "driver", "drivers", "review", "reviews", "download",
  "downloads", "wide", "vision", "laptop", "integrated", "please", "wait", "device", "type",
  "name", "stop", "take", "photo", "rate", "your", "good", "none", "color", "fps", "video",
  "rgb", "hd", "leave", "forget", "completed", "successfully", "results", "displayed",
  "information", "table", "alert", "alerts", "altitude", "battery", "solar", "thermal",
  "telemetry", "status", "overview", "summary", "report", "history", "settings", "profile",
  "account", "dashboard", "console", "network", "signal", "antenna", "receiver", "orbit",
  "launch", "mission", "control", "station", "ground", "command", "uplink", "downlink",
  "export", "import", "filter", "search", "select", "confirm", "cancel", "submit",
  "acknowledge", "male", "female", "other", "sports", "reading", "music", "practice", "form",
  "elements", "forms", "widgets", "interactions", "subjects", "hobbies", "picture", "address",
  "state", "city", "email", "mobile", "gender", "date", "birth", "headphones", "read",
]);

function isUiNonNameSpan(text: string, start: number, end: number): boolean {
  const words = text
    .slice(start, end)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  return words.length > 0 && words.every((w) => UI_NON_NAME_WORDS.has(w));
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
  // Single-threaded WASM works reliably in MV3 service workers without SharedArrayBuffer / COOP headers.
  ort.env.wasm.numThreads = 1;
}

function resolveDefaultModelSource(): string {
  if (isExtensionContext()) {
    return chrome.runtime.getURL("models/name_net.onnx");
  }
  throw new NameModelError("No NameNet modelSource provided outside browser extension context");
}

function sourceKeyOf(src: string | Uint8Array): string {
  return typeof src === "string" ? `url:${src}` : `bytes:${src.byteLength}`;
}

async function loadModelBytes(src: string | Uint8Array): Promise<Uint8Array> {
  if (src instanceof Uint8Array) {
    if (src.byteLength === 0) throw new NameModelError("NameNet model buffer is empty");
    return src;
  }
  let resp: Response;
  try {
    resp = await fetch(src);
  } catch (err) {
    throw new NameModelError(`Failed to fetch NameNet model from ${src}`, err);
  }
  if (!resp.ok) {
    throw new NameModelError(`Failed to load NameNet model from ${src}: HTTP ${resp.status}`);
  }
  const buf = new Uint8Array(await resp.arrayBuffer());
  if (buf.byteLength === 0) {
    throw new NameModelError(`Loaded NameNet model from ${src} is empty`);
  }
  return buf;
}

function validateSessionIO(sess: ort.InferenceSession): void {
  if (!sess.inputNames.includes("ids") || !sess.inputNames.includes("shapes")) {
    throw new NameModelError(
      `Invalid NameNet ONNX inputs: expected ["ids", "shapes"], got ${JSON.stringify(sess.inputNames)}`
    );
  }
  if (!sess.outputNames.includes("logits")) {
    throw new NameModelError(
      `Invalid NameNet ONNX outputs: expected ["logits"], got ${JSON.stringify(sess.outputNames)}`
    );
  }
}

/**
 * Initializes (or returns the cached) NameNet ONNX InferenceSession.
 * Concurrent callers share the same initialization promise so the model is never loaded twice.
 */
export async function initNameModel(config: NameModelConfig = {}): Promise<ort.InferenceSession> {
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
        const created = await ort.InferenceSession.create(bytes, {
          executionProviders: [ep],
        });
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
    throw new NameModelError(
      `Failed to initialize NameNet ONNX session (${providers.join(", ")}): ${(lastErr as Error)?.message ?? lastErr}`,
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

/** Runs NameNet ONNX inference on a single text string and returns decoded NAME spans. */
export async function predictNames(
  text: string,
  config: NameModelConfig = {}
): Promise<PIIMatch[]> {
  if (!text || text.trim().length < MIN_TEXT_LEN) return [];

  const tokens = tokenize(text);
  if (tokens.length === 0) return [];

  const feat = featurize(tokens);
  const flat = flattenFeatures(feat);

  if (flat.T <= 0 || flat.ids.length !== flat.T * K || flat.shapes.length !== flat.T) {
    throw new NameModelError(
      `Invalid feature tensor dimensions: T=${flat.T}, ids.length=${flat.ids.length}, shapes.length=${flat.shapes.length}`
    );
  }

  const sess = await initNameModel(config);

  let outputs: ort.InferenceSession.OnnxValueMapType;
  try {
    const idsTensor = new ort.Tensor("int64", flat.ids, [1, flat.T, K]);
    const shapesTensor = new ort.Tensor("int64", flat.shapes, [1, flat.T]);
    outputs = await sess.run({ ids: idsTensor, shapes: shapesTensor });
  } catch (err) {
    throw new NameModelError(`NameNet ONNX inference failed: ${(err as Error).message}`, err);
  }

  const logits = outputs.logits;
  if (!logits || !logits.data || logits.dims.length !== 3 || logits.dims[1] !== flat.T || logits.dims[2] !== 2) {
    throw new NameModelError(
      `Unexpected NameNet output tensor shape: ${JSON.stringify(logits?.dims ?? null)}`
    );
  }

  const data = logits.data as Float32Array;
  const probs = new Float32Array(flat.T);
  for (let t = 0; t < flat.T; t++) {
    probs[t] = pName(data[t * 2], data[t * 2 + 1]);
  }

  return decodeNames(tokens, probs, config.threshold ?? DEFAULT_THRESHOLD).filter(
    (m) => !isUiNonNameSpan(text, m.start, m.end)
  );
}

/** Runs NameNet inference over unique strings, returning a Map of string -> detected NAME spans. */
export async function predictNamesBatch(
  texts: string[],
  config: NameModelConfig = {}
): Promise<Map<string, PIIMatch[]>> {
  const unique = [...new Set(texts)].filter((t) => t && t.trim().length >= MIN_TEXT_LEN);
  const out = new Map<string, PIIMatch[]>();
  if (unique.length === 0) return out;

  // Ensure session is initialized once before looping
  await initNameModel(config);

  for (const t of unique) {
    out.set(t, await predictNames(t, config));
  }
  return out;
}

export function getNameModelStats(): NameModelStats {
  return {
    initialized: session !== null,
    initCount,
    provider: activeProvider,
    loadTimeMs: lastLoadTimeMs,
  };
}

export async function disposeNameModelSession(): Promise<void> {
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

export function resetNameModelStatsForTest(): void {
  initCount = 0;
}
