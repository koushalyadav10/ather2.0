import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  disposeNameModelSession,
  getNameModelStats,
  initNameModel,
  NameModelError,
  predictNames,
  predictNamesBatch,
  resetNameModelStatsForTest,
} from "../src/sanitizer/nameModelRunner";

const MODEL_PATH = resolve(__dirname, "../public/models/name_net.onnx");
const modelBytes = new Uint8Array(readFileSync(MODEL_PATH));

beforeEach(async () => {
  await disposeNameModelSession();
  resetNameModelStatsForTest();
});

afterAll(async () => {
  await disposeNameModelSession();
});

describe("NameNet ONNX browser inference (onnxruntime-web WASM)", () => {
  it("loads the real name_net.onnx model and caches the session across repeated calls", async () => {
    const s1 = await initNameModel({ modelSource: modelBytes });
    expect(s1.inputNames).toEqual(["ids", "shapes"]);
    expect(s1.outputNames).toEqual(["logits"]);

    const stats1 = getNameModelStats();
    expect(stats1.initialized).toBe(true);
    expect(stats1.initCount).toBe(1);
    expect(stats1.provider).toBe("wasm");
    expect(stats1.loadTimeMs).toBeGreaterThanOrEqual(0);

    // Second call must reuse the cached session
    const s2 = await initNameModel({ modelSource: modelBytes });
    expect(s2).toBe(s1);
    expect(getNameModelStats().initCount).toBe(1);
  });

  it("handles empty, whitespace, and 1-char inputs without invoking invalid 0-length tensors", async () => {
    expect(await predictNames("", { modelSource: modelBytes })).toEqual([]);
    expect(await predictNames("   \t\n ", { modelSource: modelBytes })).toEqual([]);
    expect(await predictNames("a", { modelSource: modelBytes })).toEqual([]);
  });

  it("detects real person names in natural sentences without label prefixes", async () => {
    const text1 = "Please forward this to Meera Nair before noon";
    const spans1 = await predictNames(text1, { modelSource: modelBytes });
    expect(spans1.length).toBeGreaterThanOrEqual(1);
    const extracted1 = spans1.map((s) => text1.slice(s.start, s.end));
    expect(extracted1.some((x) => x.includes("Meera") && x.includes("Nair"))).toBe(true);

    const text2 = "Operator: Dr. Anil Sharma";
    const spans2 = await predictNames(text2, { modelSource: modelBytes });
    expect(spans2.length).toBeGreaterThanOrEqual(1);
    expect(spans2.some((s) => text2.slice(s.start, s.end).includes("Anil"))).toBe(true);
  });

  it("returns no name spans on clean technical telemetry text", async () => {
    const clean = "Bus voltage 28.5 V nominal on INSAT-3D";
    const spans = await predictNames(clean, { modelSource: modelBytes });
    expect(spans).toEqual([]);
  });

  it("detects names in mixed text containing emails and numbers", async () => {
    const mixed = "Contact Priya Menon at 9876543210 or priya@isro.gov.in";
    const spans = await predictNames(mixed, { modelSource: modelBytes });
    const extracted = spans.map((s) => mixed.slice(s.start, s.end));
    expect(extracted.some((x) => x.includes("Priya"))).toBe(true);
  });

  it("deduplicates repeated strings in batch inference and keeps session initCount === 1", async () => {
    const batch = await predictNamesBatch(
      [
        "Please forward this to Meera Nair before noon",
        "Please forward this to Meera Nair before noon",
        "Bus voltage 28.5 V nominal",
        "",
        "Signed off: Rakesh Iyer",
      ],
      { modelSource: modelBytes }
    );
    expect(batch.size).toBe(3);
    expect(getNameModelStats().initCount).toBe(1);
  });

  it("fails closed with NameModelError when model bytes are empty or corrupted", async () => {
    await expect(initNameModel({ modelSource: new Uint8Array([]) })).rejects.toThrow(NameModelError);
    await expect(
      predictNames("Meera Nair", { modelSource: new Uint8Array([1, 2, 3, 4, 5]) })
    ).rejects.toThrow(NameModelError);
  });

  it("fails closed with NameModelError when model URL is unavailable", async () => {
    await expect(
      predictNames("Meera Nair", { modelSource: "http://127.0.0.1:9/nonexistent.onnx" })
    ).rejects.toThrow(NameModelError);
  });
});
