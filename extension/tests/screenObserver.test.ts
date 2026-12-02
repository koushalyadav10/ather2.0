import { describe, expect, it } from "vitest";
import { planOfflineCommand } from "../src/planner/actionMapper";
import { observeBrowserScreen } from "../src/content/screenObserver";

describe("Media controls & ScreenObserver", () => {
  it("plans conversational Hinglish/English media controls", () => {
    expect(planOfflineCommand("ab agla song chalao")).toEqual({
      ok: true,
      actions: [{ type: "MEDIA_CONTROL", command: "next" }],
    });
    expect(planOfflineCommand("ab agla wala chala do")).toEqual({
      ok: true,
      actions: [{ type: "MEDIA_CONTROL", command: "next" }],
    });
    expect(planOfflineCommand("volume thoda kam kar do")).toEqual({
      ok: true,
      actions: [{ type: "MEDIA_CONTROL", command: "volume_down" }],
    });
    expect(planOfflineCommand("pause video")).toEqual({
      ok: true,
      actions: [{ type: "MEDIA_CONTROL", command: "pause" }],
    });
  });

  it("extracts redacted page summary and headings without leaking PII", () => {
    document.body.innerHTML = `
      <main>
        <h1>AETHERA Status Report</h1>
        <p>Contact user@example.com or 9876543210 for details about quarterly metrics.</p>
      </main>
    `;
    const h1 = document.querySelector("h1")!;
    h1.getBoundingClientRect = () => ({ width: 200, height: 30, top: 10, left: 10, right: 210, bottom: 40, x: 10, y: 10, toJSON: () => {} });
    const obs = observeBrowserScreen();
    expect(obs.headings).toContain("AETHERA Status Report");
    expect(obs.summaryText).not.toContain("user@example.com");
    expect(obs.summaryText).not.toContain("9876543210");
    expect(obs.summaryText).toContain("[EMAIL]");
    expect(obs.summaryText).toContain("[PHONE]");
  });
});
