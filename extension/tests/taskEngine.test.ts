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

  it("enforces URL preconditions, WhatsApp sidebar recovery, single-name fallback, handoff & partial status", async () => {
    const baseState = (instr: string): TaskState => ({
      originalInstruction: instr,
      normalizedTranscript: instr,
      currentSite: "",
      status: "idle",
      completedActions: [],
      failedActions: [],
      entities: {},
      lastObservation: null,
      verificationResults: [],
    });

    // 1. Unsafe URL precondition blocks NAVIGATE before sendBrowserAction runs
    let browserCalled = false;
    const unsafeRes = await runClosedLoopSteps(
      baseState("bad nav"),
      [{ target: "browser", action: { type: "NAVIGATE", url: "javascript:alert(1)" } }],
      {
        sendBrowserAction: async () => {
          browserCalled = true;
          return { ok: true, detail: "ok" };
        },
        observeScreen: async () => null,
        isCancelled: () => false,
        onLog: () => {},
      }
    );
    expect(browserCalled).toBe(false);
    expect(unsafeRes.failCount).toBe(1);
    expect(unsafeRes.state.status).toBe("failed");

    // 2. WhatsApp sidebar search recovery
    let waClicks = 0;
    let waSearched = false;
    const waRes = await runClosedLoopSteps(
      baseState("open Suman"),
      [{ target: "browser", action: { type: "CLICK_TARGET", target: "Suman" } }],
      {
        sendBrowserAction: async (a) => {
          if (a.type === "CLICK_TARGET") {
            waClicks++;
            return waClicks === 1 ? { ok: false, detail: "Not visible" } : { ok: true, detail: "Opened Suman" };
          }
          if (a.type === "TYPE_INTO" && a.target === "search" && a.text === "Suman") {
            waSearched = true;
            return { ok: true, detail: "Typed Suman" };
          }
          return { ok: true, detail: "ok" };
        },
        observeScreen: async () =>
          makeObs({
            page: { origin: "https://web.whatsapp.com", path: "/", title: "WhatsApp", app: "whatsapp" },
            activeChat: {
              hasComposeBox: true,
              composeTextLength: 0,
              headerTitle: "Suman",
              hasSearchBox: true,
              visibleChats: ["Suman"],
            },
          }),
        isCancelled: () => false,
        onLog: () => {},
      }
    );
    expect(waSearched).toBe(true);
    expect(waRes.okCount).toBe(1);
    expect(waRes.state.status).toBe("completed");

    // 3. Fullscreen user-gesture handoff & partial status when step 1 succeeds and step 2 needs gesture
    let handoffMsg: string | null = null;
    const partialRes = await runClosedLoopSteps(
      baseState("play & fullscreen"),
      [
        { target: "browser", action: { type: "MEDIA_CONTROL", command: "play" } },
        { target: "browser", action: { type: "MEDIA_CONTROL", command: "fullscreen" } },
      ],
      {
        sendBrowserAction: async (a) => {
          if (a.type === "MEDIA_CONTROL" && a.command === "fullscreen") {
            return { ok: false, verified: false, requiresUserGesture: true, detail: "Tap to Enter Fullscreen" };
          }
          return { ok: true, detail: "Playing" };
        },
        observeScreen: async () => makeObs(),
        isCancelled: () => false,
        onLog: () => {},
        onFullscreenHandoff: (m) => {
          handoffMsg = m;
        },
      }
    );
    expect(handoffMsg).toBe("Tap to Enter Fullscreen");
    expect(partialRes.okCount).toBe(1);
    expect(partialRes.failCount).toBe(1);
    expect(partialRes.state.status).toBe("partial");
  });
});
