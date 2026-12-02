import { describe, expect, it } from "vitest";
import type { BrowserObservation } from "../src/content/screenObserver";
import { runClosedLoopSteps, type TaskState } from "../src/sidepanel/taskEngine";
import { planOfflineCommand } from "../src/planner/actionMapper";

function makeObs(partial: Partial<BrowserObservation> = {}): BrowserObservation {
  return {
    page: { origin: "https://www.youtube.com", path: "/results", title: "YouTube", app: "youtube" },
    media: {
      hasVideo: false,
      playing: false,
      paused: true,
      currentTime: 0,
      duration: 0,
      volume: 1,
      muted: false,
      fullscreen: false,
      title: "",
    },
    results: [{ index: 1, title: "Song 1", subtitle: "Artist" }, { index: 2, title: "Palak Sagwan Ke", subtitle: "Khesari" }],
    activeChat: null,
    headings: [],
    summaryText: "",
    interactiveLabels: [],
    ...partial,
  };
}

describe("Closed-loop TaskEngine & Test H variants", () => {
  it("recovers from missing target by scrolling once and re-observing", async () => {
    let clickAttempts = 0;
    const logs: string[] = [];
    const state: TaskState = {
      originalInstruction: "play second song",
      normalizedTranscript: "play second song",
      currentSite: "https://www.youtube.com",
      status: "idle",
      completedActions: [],
      failedActions: [],
      entities: {},
      lastObservation: null,
      verificationResults: [],
    };
    const res = await runClosedLoopSteps(
      state,
      [{ target: "browser", action: { type: "CLICK_TARGET", target: "__NTH_RESULT__:2" } }],
      {
        sendBrowserAction: async (a) => {
          if (a.type === "CLICK_TARGET") {
            clickAttempts++;
            if (clickAttempts === 1) return { ok: false, detail: 'No visible button/link matching "__NTH_RESULT__:2"' };
            return { ok: true, detail: "Clicked result 2" };
          }
          return { ok: true, detail: "Scrolled" };
        },
        sendDesktopAction: async () => ({ ok: true, detail: "ok" }),
        observeScreen: async () =>
          makeObs({
            page: { origin: "https://www.youtube.com", path: "/watch", title: "Palak Sagwan Ke", app: "youtube" },
            media: {
              hasVideo: true,
              playing: true,
              paused: false,
              currentTime: 1.2,
              duration: 210,
              volume: 1,
              muted: false,
              fullscreen: false,
              title: "Palak Sagwan Ke",
            },
          }),
        isCancelled: () => false,
        onLog: (l) => logs.push(l),
      }
    );
    expect(clickAttempts).toBe(2);
    expect(res.okCount).toBe(1);
    expect(res.failCount).toBe(0);
    expect(res.state.status).toBe("completed");
    expect(logs.some((l) => l.startsWith("VERIFY -> Verified video: PLAYING"))).toBe(true);
  });

  it("supports Test H Hinglish/speech variants and Test A/B/F plans", () => {
    expect(planOfflineCommand("ful screen mein chalao")).toEqual({
      ok: true,
      actions: [{ type: "MEDIA_CONTROL", command: "fullscreen" }],
    });
    expect(planOfflineCommand("video bada kar do")).toEqual({
      ok: true,
      actions: [{ type: "MEDIA_CONTROL", command: "fullscreen" }],
    });
    expect(planOfflineCommand("page ko niche karo")).toEqual({
      ok: true,
      actions: [{ type: "SCROLL", dy: 500 }],
    });
    expect(planOfflineCommand("thoda upar le jao")).toEqual({
      ok: true,
      actions: [{ type: "SCROLL", dy: -300 }],
    });
    expect(planOfflineCommand("play second song Palak Sagwan Ke")).toEqual({
      ok: true,
      actions: [{ type: "CLICK_TARGET", target: "__NTH_RESULT__:2", titleFilter: "Palak Sagwan Ke" }],
    });
    expect(
      planOfflineCommand("Open YouTube, search Khesari Lal Yadav latest songs, play the second song and make it fullscreen")
    ).toEqual({
      ok: true,
      actions: [
        { type: "NAVIGATE", url: "https://www.youtube.com" },
        { type: "TYPE_INTO", target: "search", text: "Khesari Lal Yadav latest songs", clear: true },
        { type: "PRESS", key: "Enter" },
        { type: "CLICK_TARGET", target: "__NTH_RESULT__:2" },
        { type: "MEDIA_CONTROL", command: "fullscreen" },
      ],
    });
  });
});
