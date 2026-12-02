import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { handleOffscreenMessage } from "../src/offscreen/handler";
import { sendToOffscreen, ensureOffscreenDocument } from "../src/background/offscreenClient";
import { predictNamesBatch, disposeNameModelSession } from "../src/sanitizer/nameModelRunner";

const NAMENET_BYTES = new Uint8Array(
  readFileSync(resolve(__dirname, "../public/models/name_net.onnx"))
);

beforeEach(async () => {
  await disposeNameModelSession();
  vi.restoreAllMocks();
});

afterAll(async () => {
  await disposeNameModelSession();
});

describe("Offscreen Document handler", () => {
  it("runs real local NameNet ONNX inference for OFFSCREEN_INFER_NAMES", async () => {
    const res = await handleOffscreenMessage(
      {
        target: "offscreen",
        type: "OFFSCREEN_INFER_NAMES",
        strings: ["Please forward this to Meera Nair before noon", "Bus voltage 28.5 V"],
      },
      {
        predictNames: (strs) => predictNamesBatch(strs, { modelSource: NAMENET_BYTES }),
      }
    );

    expect(res.ok).toBe(true);
    if (res.ok && "entries" in res) {
      const map = new Map(res.entries);
      const spans = map.get("Please forward this to Meera Nair before noon") ?? [];
      expect(spans.length).toBeGreaterThanOrEqual(1);
      expect(map.get("Bus voltage 28.5 V")).toEqual([]);
    }
  });

  it("fails closed when NameNet initialization/inference throws", async () => {
    const res = await handleOffscreenMessage(
      {
        target: "offscreen",
        type: "OFFSCREEN_INFER_NAMES",
        strings: ["Meera Nair"],
      },
      {
        predictNames: async () => {
          throw new Error("corrupt model");
        },
      }
    );

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.detail).toMatch(/fail closed/i);
    }
  });

  it("rejects invalid screenshot dataUrl fail-closed", async () => {
    const res = await handleOffscreenMessage({
      target: "offscreen",
      type: "OFFSCREEN_REDACT_SCREENSHOT",
      dataUrl: "https://example.com/not-a-data-url.png",
      maskRects: [],
      viewport: { w: 320, h: 240 },
    });

    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.detail).toMatch(/fail closed/i);
  });

  it("never releases raw screenshot if face detection fails (fail closed)", async () => {
    const rawDataUrl = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      blob: async () => new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" }),
    } as Response);

    const res = await handleOffscreenMessage(
      {
        target: "offscreen",
        type: "OFFSCREEN_REDACT_SCREENSHOT",
        dataUrl: rawDataUrl,
        maskRects: [{ x: 0, y: 0, w: 10, h: 10 }],
        viewport: { w: 100, h: 100 },
      },
      {
        detectFaces: async () => {
          throw new Error("UltraFace failed");
        },
      }
    );

    fetchSpy.mockRestore();
    expect(res.ok).toBe(false);
    expect("imageDataUrl" in res).toBe(false);
  });

  it("combines face detection + redaction and returns only the sanitized imageDataUrl", async () => {
    const rawDataUrl = "data:image/png;base64,RAW_BYTES";
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      blob: async () => new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }),
    } as Response);

    const res = await handleOffscreenMessage(
      {
        target: "offscreen",
        type: "OFFSCREEN_REDACT_SCREENSHOT",
        dataUrl: rawDataUrl,
        maskRects: [{ x: 5, y: 5, w: 20, h: 10 }],
        viewport: { w: 320, h: 240 },
      },
      {
        detectFaces: async () => [{ rect: { x: 50, y: 50, w: 40, h: 40 }, confidence: 0.99 }],
        redactImage: async (_b, rects, _vp, faceRects) => {
          expect(rects).toHaveLength(1);
          expect(faceRects).toEqual([{ x: 50, y: 50, w: 40, h: 40 }]);
          return new Blob([new Uint8Array([9, 9, 9])], { type: "image/png" });
        },
        toDataUrl: async () => "data:image/png;base64,REDACTED_BYTES",
      }
    );

    fetchSpy.mockRestore();
    expect(res).toEqual({
      ok: true,
      imageDataUrl: "data:image/png;base64,REDACTED_BYTES",
      faceCount: 1,
    });
  });
});

describe("Offscreen Document client lifecycle", () => {
  it("deduplicates concurrent createDocument calls, recreates on closed channel, and handles timeouts", async () => {
    let createdCount = 0;
    let contexts: unknown[] = [];

    const createDocument = vi.fn(async () => {
      createdCount++;
      contexts = [{}];
    });
    const sendMessage = vi.fn();

    (globalThis as any).chrome = {
      runtime: {
        getURL: (p: string) => `chrome-extension://test/${p}`,
        getContexts: vi.fn(async () => contexts),
        sendMessage,
      },
      offscreen: {
        Reason: { WORKERS: "WORKERS", BLOBS: "BLOBS" },
        createDocument,
      },
    };

    // Concurrent calls should create offscreen doc only once
    await Promise.all([ensureOffscreenDocument(), ensureOffscreenDocument(), ensureOffscreenDocument()]);
    expect(createdCount).toBe(1);

    // Simulate idle offscreen document closed -> recreate and retry once
    contexts = [];
    sendMessage
      .mockRejectedValueOnce(new Error("Could not establish connection. Receiving end does not exist."))
      .mockResolvedValueOnce({ ok: true, entries: [] });

    const retried = await sendToOffscreen({
      target: "offscreen",
      type: "OFFSCREEN_INFER_NAMES",
      strings: ["Meera Nair"],
    });
    expect(retried).toEqual({ ok: true, entries: [] });
    expect(createdCount).toBe(2);

    // Timeout handling
    sendMessage.mockImplementationOnce(() => new Promise(() => {}));
    await expect(
      sendToOffscreen(
        { target: "offscreen", type: "OFFSCREEN_INFER_NAMES", strings: ["Meera Nair"] },
        30
      )
    ).rejects.toThrow(/timed out/i);
  });
});
