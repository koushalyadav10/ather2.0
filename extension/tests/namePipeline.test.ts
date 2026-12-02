import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { clearNameCache } from "../src/sanitizer/nameCache";
import { collectSnapshotWithNameNet, collectUnprimedStrings } from "../src/sanitizer/namePipeline";
import {
  disposeNameModelSession,
  NameModelError,
  resetNameModelStatsForTest,
} from "../src/sanitizer/nameModelRunner";
import { makeAadhaar } from "../src/sanitizer/checksums";

const MODEL_PATH = resolve(__dirname, "../public/models/name_net.onnx");
const modelBytes = new Uint8Array(readFileSync(MODEL_PATH));
const RECT = { left: 10, top: 10, width: 120, height: 24, right: 130, bottom: 34, x: 10, y: 10 };

beforeEach(async () => {
  clearNameCache();
  await disposeNameModelSession();
  resetNameModelStatsForTest();
  document.body.innerHTML = "";
  document.title = "Test Dashboard";
  (Element.prototype as any).getBoundingClientRect = () => RECT;
  (Range.prototype as any).getClientRects = () => [RECT];
  (Range.prototype as any).getBoundingClientRect = () => RECT;
});

afterAll(async () => {
  await disposeNameModelSession();
});

describe("NameNet + DOM Sanitizer Integration", () => {
  it("detects and masks unlabelled names in text nodes while keeping regex PII intact", async () => {
    const aad = makeAadhaar("23456789012");
    document.body.innerHTML = `
      <p>Please forward this to Meera Nair before noon.</p>
      <p>Email: ravi@isro.gov.in | Aadhaar: ${aad}</p>
      <p>Bus voltage 28.5 V nominal</p>
    `;

    const { snapshot, inferredCount } = await collectSnapshotWithNameNet({}, { modelSource: modelBytes });
    expect(inferredCount).toBeGreaterThan(0);

    const json = JSON.stringify(snapshot);
    expect(json).not.toContain("Meera Nair");
    expect(json).not.toContain("ravi@isro.gov.in");
    expect(json).not.toContain(aad);
    expect(json).toContain("Bus voltage 28.5 V nominal");
    expect(snapshot.stats.byType.NAME).toBeGreaterThanOrEqual(1);
    expect(snapshot.stats.byType.EMAIL).toBe(1);
    expect(snapshot.stats.byType.AADHAAR).toBe(1);
    expect(snapshot.maskRects.length).toBeGreaterThanOrEqual(1);
  });

  it("detects names in interactive attributes (aria-label) and Shadow DOM", async () => {
    document.body.innerHTML = `<button aria-label="Contact Priya Menon">Open</button>`;
    const host = document.createElement("div");
    document.body.appendChild(host);
    host.attachShadow({ mode: "open" }).innerHTML = `<div>Assigned to: <span>Rakesh Iyer</span></div>`;

    const { snapshot } = await collectSnapshotWithNameNet({}, { modelSource: modelBytes });
    const json = JSON.stringify(snapshot);
    expect(json).not.toContain("Priya Menon");
    expect(json).not.toContain("Rakesh Iyer");
  });

  it("avoids duplicate inference calls when scanning unchanged DOM again", async () => {
    document.body.innerHTML = `<p>Please forward this to Meera Nair before noon.</p>`;

    const first = await collectSnapshotWithNameNet({}, { modelSource: modelBytes });
    expect(first.inferredCount).toBeGreaterThan(0);

    // Second scan on same DOM hits nameCache -> 0 ONNX calls needed
    const second = await collectSnapshotWithNameNet({}, { modelSource: modelBytes });
    expect(second.inferredCount).toBe(0);
    expect(JSON.stringify(second.snapshot)).not.toContain("Meera Nair");
  });

  it("handles a large DOM (300 rows) efficiently without duplicate inference on repeated strings", async () => {
    const rows = Array.from({ length: 300 }, (_, i) =>
      i % 50 === 0
        ? `<div class="row">Please forward report #${i} to Meera Nair</div>`
        : `<div class="row">Telemetry voltage 28.5 V nominal</div>`
    ).join("");
    document.body.innerHTML = rows;

    const t0 = performance.now();
    const { snapshot, inferredCount } = await collectSnapshotWithNameNet({}, { modelSource: modelBytes });
    const elapsedMs = performance.now() - t0;

    // 300 telemetry rows share 1 unique clean string + 6 unique name strings + title + path
    expect(inferredCount).toBeLessThan(20);
    expect(JSON.stringify(snapshot)).not.toContain("Meera Nair");
    expect(elapsedMs).toBeLessThan(5000);
  });

  it("makes zero external network requests during local NameNet inference", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    document.body.innerHTML = `<p>Please forward this to Meera Nair before noon.</p>`;

    await collectSnapshotWithNameNet({}, { modelSource: modelBytes });
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("records eligible 2-3 character candidate strings for NameNet without skipping them", async () => {
    document.body.innerHTML = `<p>Om</p><p>Raj</p><p>x</p>`;
    const { uncachedStrings } = collectUnprimedStrings();
    expect(uncachedStrings).toContain("Om");
    expect(uncachedStrings).toContain("Raj");
    // 1-char strings are still skipped
    expect(uncachedStrings).not.toContain("x");

    // Verify actual NameNet inference runs cleanly on 2-3 char strings without error
    const { snapshot } = await collectSnapshotWithNameNet({}, { modelSource: modelBytes });
    expect(snapshot.stats.complete).toBe(true);
  });

  it("fails closed when NameNet model fails to load (never silently disables NER)", async () => {
    document.body.innerHTML = `<p>Please forward this to Meera Nair before noon.</p>`;
    await expect(
      collectSnapshotWithNameNet({}, { modelSource: new Uint8Array([0, 1, 2]) })
    ).rejects.toThrow(NameModelError);
  });
});
