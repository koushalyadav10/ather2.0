import { describe, expect, it } from "vitest";
import { discoverPageCapabilities, expandCollapsedElement, invalidateDiscoveryCache } from "../src/content/webDiscovery";
import { executeAction } from "../src/content/actionSynthesizer";
import { planOfflineCommand } from "../src/planner/actionMapper";

describe("Universal Web Discovery Engine & Media Controller", () => {
  it("classifies visible, collapsed, disabled, and PII-redacted capabilities including shadow DOM", () => {
    invalidateDiscoveryCache();
    document.body.innerHTML = `
      <header><input type="search" placeholder="Search products" /></header>
      <main>
        <button id="vis-btn">Export CSV</button>
        <button id="dis-btn" disabled>Delete Account</button>
        <details id="det">
          <summary>More Options</summary>
          <a href="#dl" download>Download Report</a>
        </details>
        <div id="host"></div>
        <p style="display:none"><button id="hid-btn">Secret Hidden</button></p>
        <button id="pii-btn">Email user@example.com</button>
      </main>
    `;
    const vis = document.getElementById("vis-btn")!;
    vis.getBoundingClientRect = () => ({ width: 100, height: 30, top: 20, left: 20, right: 120, bottom: 50, x: 20, y: 20, toJSON: () => {} });
    const host = document.getElementById("host")!;
    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = `<button id="sh-btn">Shadow Action</button>`;
    const shBtn = shadow.getElementById("sh-btn")!;
    shBtn.getBoundingClientRect = () => ({ width: 100, height: 30, top: 80, left: 20, right: 120, bottom: 110, x: 20, y: 80, toJSON: () => {} });

    const map = discoverPageCapabilities(true);
    expect(map.shadowRootsScanned).toBe(1);
    const exp = map.capabilities.find((c) => c.name === "Export CSV");
    expect(exp?.visibilityState).toBe("visible");
    expect(exp?.category).toBe("action");

    const dis = map.capabilities.find((c) => c.name === "Delete Account");
    expect(dis?.visibilityState).toBe("disabled");
    expect(dis?.enabled).toBe(false);

    const dl = map.capabilities.find((c) => c.name === "Download Report");
    expect(dl?.visibilityState).toBe("collapsed");
    expect(dl?.executionMethod).toBe("expand_and_click");
    expect(dl?.category).toBe("download");

    const sh = map.capabilities.find((c) => c.name === "Shadow Action");
    expect(sh).toBeDefined();

    const pii = map.capabilities.find((c) => c.name.includes("[EMAIL]"));
    expect(pii).toBeDefined();
    expect(JSON.stringify(map)).not.toContain("user@example.com");

    // Expand collapsed <details>
    const expRes = expandCollapsedElement("More Options");
    expect(expRes.ok).toBe(true);
  });

  it("supports HTML5 video seek forward/backward/to and track discovery", () => {
    document.body.innerHTML = `<video id="v"></video>`;
    const v = document.getElementById("v") as HTMLVideoElement;
    Object.defineProperty(v, "duration", { value: 200, configurable: true });
    v.currentTime = 10;

    const fwd = executeAction({ type: "MEDIA_CONTROL", command: "seek_forward", value: 30 });
    expect(fwd.ok).toBe(true);
    expect(v.currentTime).toBe(40);

    const bwd = executeAction({ type: "MEDIA_CONTROL", command: "seek_backward", value: 15 });
    expect(bwd.ok).toBe(true);
    expect(v.currentTime).toBe(25);

    const jmp = executeAction({ type: "MEDIA_CONTROL", command: "seek_to", value: 90 });
    expect(jmp.ok).toBe(true);
    expect(v.currentTime).toBe(90);
  });

  it("plans natural-language universal discovery, seek, sort, hidden menu, and download commands", () => {
    expect(planOfflineCommand("Current video 30 seconds aage kar do")).toEqual({
      ok: true,
      actions: [{ type: "MEDIA_CONTROL", command: "seek_forward", value: 30 }],
    });
    expect(planOfflineCommand("Jo menu hidden hai use open karo")).toEqual({
      ok: true,
      actions: [{ type: "CLICK_TARGET", target: "__EXPAND_COLLAPSED__" }],
    });
    expect(planOfflineCommand("Is page ke saare available controls discover karo")).toEqual({
      ok: true,
      actions: [],
      readInfo: true,
    });
    expect(planOfflineCommand("Search results ko newest ke hisaab se sort karo")).toEqual({
      ok: true,
      actions: [{ type: "CLICK_TARGET", target: "newest" }],
    });
    expect(planOfflineCommand("Page ke andar jo download option available hai uska use karo")).toEqual({
      ok: true,
      actions: [{ type: "CLICK_TARGET", target: "download" }],
    });
  });
});
