import { describe, expect, it } from "vitest";
import { planOfflineCommand } from "../src/planner/actionMapper";
import { resolveTarget } from "../src/content/targetResolver";
import { runClosedLoopSteps, type TaskState } from "../src/sidepanel/taskEngine";
import type { BrowserObservation } from "../src/content/screenObserver";

describe("Combined Master Regression Tests (YouTube, WhatsApp, Tabs, TaskEngine)", () => {
  it("separates YouTube search query from follow-up play/ordinal actions", () => {
    expect(planOfflineCommand("open YouTube and search Khesari Lal Yadav new song play latest one")).toEqual({
      ok: true,
      actions: [
        { type: "NAVIGATE", url: "https://www.youtube.com" },
        { type: "TYPE_INTO", target: "search", text: "Khesari Lal Yadav new song", clear: true },
        { type: "PRESS", key: "Enter" },
        { type: "CLICK_TARGET", target: "__NTH_RESULT__:1" },
      ],
    });

    expect(planOfflineCommand("search Khesari Lal Yadav new song please second one")).toEqual({
      ok: true,
      actions: [
        { type: "TYPE_INTO", target: "search", text: "Khesari Lal Yadav new song", clear: true },
        { type: "PRESS", key: "Enter" },
        { type: "CLICK_TARGET", target: "__NTH_RESULT__:2" },
      ],
    });

    expect(planOfflineCommand("YouTube kholo aur Palak Sagwan Ke search karke doosra result play karo")).toEqual({
      ok: true,
      actions: [
        { type: "NAVIGATE", url: "https://www.youtube.com" },
        { type: "TYPE_INTO", target: "search", text: "Palak Sagwan Ke", clear: true },
        { type: "PRESS", key: "Enter" },
        { type: "CLICK_TARGET", target: "__NTH_RESULT__:2" },
      ],
    });

    expect(planOfflineCommand("please second")).toEqual({
      ok: true,
      actions: [{ type: "CLICK_TARGET", target: "__NTH_RESULT__:2" }],
    });
  });

  it("handles browser tab switching and WhatsApp contact commands without Desktop Agent", () => {
    expect(planOfflineCommand("open WhatsApp second tab")).toEqual({
      ok: true,
      actions: [{ type: "TAB_SWITCH_BY_QUERY", query: "WhatsApp", preferOrdinal: 2 }],
    });
    expect(planOfflineCommand("open chat GPT new tab")).toEqual({
      ok: true,
      actions: [{ type: "TAB_NEW", url: "https://chatgpt.com" }],
    });
    expect(planOfflineCommand("open chat Suman")).toEqual({
      ok: true,
      actions: [{ type: "CLICK_TARGET", target: "Suman" }],
    });
    expect(planOfflineCommand("open chat info default")).toEqual({
      ok: true,
      actions: [{ type: "CLICK_TARGET", target: "info default" }],
    });
    expect(planOfflineCommand("message Suman")).toEqual({
      ok: true,
      actions: [{ type: "CLICK_TARGET", target: "Suman" }],
      readInfo: true,
    });
    expect(planOfflineCommand("WhatsApp kholo aur Suman ki chat open karo")).toEqual({
      ok: true,
      actions: [
        { type: "NAVIGATE", url: "https://web.whatsapp.com" },
        { type: "CLICK_TARGET", target: "Suman" },
      ],
    });
    expect(planOfflineCommand("Search Suman in WhatsApp and open the chat")).toEqual({
      ok: true,
      actions: [
        { type: "TYPE_INTO", target: "search", text: "Suman", clear: true },
        { type: "CLICK_TARGET", target: "Suman" },
      ],
    });
    expect(planOfflineCommand("Open Suman chat and type Haan hello, main yahan pe hoon")).toEqual({
      ok: true,
      actions: [
        { type: "CLICK_TARGET", target: "Suman" },
        { type: "TYPE", text: "Haan hello, main yahan pe hoon" },
      ],
    });
    expect(planOfflineCommand("Google par AWS Cloud Engineer jobs search karo")).toEqual({
      ok: true,
      actions: [{ type: "NAVIGATE", url: "https://www.google.com/search?q=AWS%20Cloud%20Engineer%20jobs" }],
    });
    expect(planOfflineCommand("Second tab open karo")).toEqual({
      ok: true,
      actions: [{ type: "TAB_SWITCH", index: 2 }],
    });
    expect(planOfflineCommand("WhatsApp wale tab par switch karo")).toEqual({
      ok: true,
      actions: [{ type: "TAB_SWITCH_BY_QUERY", query: "WhatsApp" }],
    });
    expect(planOfflineCommand("next tab")).toEqual({
      ok: true,
      actions: [{ type: "TAB_SWITCH_REL", delta: 1 }],
    });
    expect(planOfflineCommand("refresh the tab")).toEqual({
      ok: true,
      actions: [{ type: "TAB_RELOAD" }],
    });
    expect(planOfflineCommand("refresh YouTube")).toEqual({
      ok: true,
      actions: [{ type: "TAB_RELOAD" }],
    });
    expect(planOfflineCommand("close the search box")).toEqual({
      ok: true,
      actions: [{ type: "PRESS", key: "Escape" }],
    });
    expect(planOfflineCommand("close the drawer which is open")).toEqual({
      ok: true,
      actions: [{ type: "PRESS", key: "Escape" }],
    });
    expect(planOfflineCommand("open WhatsApp in another tab")).toEqual({
      ok: true,
      actions: [{ type: "TAB_NEW", url: "https://web.whatsapp.com" }],
    });
    expect(planOfflineCommand("open the WhatsApp")).toEqual({
      ok: true,
      actions: [{ type: "NAVIGATE", url: "https://web.whatsapp.com" }],
    });
    expect(planOfflineCommand("select Suman chat")).toEqual({
      ok: true,
      actions: [{ type: "CLICK_TARGET", target: "Suman" }],
    });
    expect(planOfflineCommand("open Suman chat type hello")).toEqual({
      ok: true,
      actions: [
        { type: "CLICK_TARGET", target: "Suman" },
        { type: "TYPE", text: "hello" },
      ],
    });
    expect(planOfflineCommand("like the video")).toEqual({
      ok: true,
      actions: [{ type: "CLICK_TARGET", target: "like" }],
    });
    expect(planOfflineCommand("WhatsApp")).toEqual({
      ok: true,
      actions: [{ type: "NAVIGATE", url: "https://web.whatsapp.com" }],
    });
    expect(planOfflineCommand("open YouTube search Khesari Lal Yadav 2nd song play in full mode")).toEqual({
      ok: true,
      actions: [
        { type: "NAVIGATE", url: "https://www.youtube.com" },
        { type: "TYPE_INTO", target: "search", text: "Khesari Lal Yadav", clear: true },
        { type: "PRESS", key: "Enter" },
        { type: "CLICK_TARGET", target: "__NTH_RESULT__:2" },
        { type: "MEDIA_CONTROL", command: "fullscreen" },
      ],
    });
    expect(planOfflineCommand("do like the video")).toEqual({
      ok: true,
      actions: [{ type: "CLICK_TARGET", target: "like" }],
    });
    expect(planOfflineCommand("open in YouTube")).toEqual({
      ok: true,
      actions: [{ type: "NAVIGATE", url: "https://www.youtube.com" }],
    });
    expect(planOfflineCommand("open WhatsApp tap")).toEqual({
      ok: true,
      actions: [{ type: "TAB_SWITCH_BY_QUERY", query: "WhatsApp" }],
    });
    expect(planOfflineCommand("message first one")).toEqual({
      ok: true,
      actions: [{ type: "CLICK_TARGET", target: "__NTH_RESULT__:1" }],
    });
    expect(planOfflineCommand("cancel the result")).toEqual({
      ok: true,
      actions: [{ type: "TYPE_INTO", target: "__LAST_FIELD__", text: "", clear: true }],
    });
    expect(planOfflineCommand("what you have type please cut")).toEqual({
      ok: true,
      actions: [{ type: "TYPE_INTO", target: "__LAST_FIELD__", text: "", clear: true }],
    });
    expect(planOfflineCommand("go to the message box")).toEqual({
      ok: true,
      actions: [{ type: "TYPE_INTO", target: "message", text: "" }],
    });
    expect(planOfflineCommand("click on video")).toEqual({
      ok: true,
      actions: [{ type: "MEDIA_CONTROL", command: "focus_player" }],
    });
    expect(planOfflineCommand("to the previous video")).toEqual({
      ok: true,
      actions: [{ type: "MEDIA_CONTROL", command: "previous" }],
    });
    expect(planOfflineCommand("this like the video")).toEqual({
      ok: true,
      actions: [{ type: "CLICK_TARGET", target: "dislike" }],
    });
    expect(planOfflineCommand("speed fast")).toEqual({
      ok: true,
      actions: [{ type: "MEDIA_CONTROL", command: "speed_up" }],
    });
    expect(planOfflineCommand("speed 1.5x")).toEqual({
      ok: true,
      actions: [{ type: "MEDIA_CONTROL", command: "set_speed", value: 1.5 }],
    });
    expect(planOfflineCommand("quality increase karo")).toEqual({
      ok: true,
      actions: [{ type: "MEDIA_CONTROL", command: "quality_up" }],
    });
    expect(planOfflineCommand("go back one step")).toEqual({
      ok: true,
      actions: [{ type: "HISTORY_BACK" }],
    });
    expect(planOfflineCommand("search Pawan Singh song in fully mode")).toEqual({
      ok: true,
      actions: [
        { type: "TYPE_INTO", target: "search", text: "Pawan Singh song", clear: true },
        { type: "PRESS", key: "Enter" },
        { type: "MEDIA_CONTROL", command: "fullscreen" },
      ],
    });
    expect(planOfflineCommand("Pawan Singh song")).toEqual({
      ok: true,
      actions: [{ type: "CLICK_TARGET", target: "Pawan Singh" }],
    });
  });

  it("discovers WhatsApp role=listitem chat rows and flags duplicate contacts", () => {
    // Nested role=listitem > role=row > role=gridcell inside ONE Suman chat row must NOT trigger duplicate mismatch
    document.body.innerHTML = `
      <div id="pane-side">
        <div role="listitem">
          <div role="row"><div role="gridcell"><span title="Info Default">Info Default</span></div></div>
        </div>
        <div role="listitem">
          <div role="row"><div role="gridcell"><span title="Suman">Suman</span></div></div>
        </div>
      </div>
    `;
    document.querySelectorAll<HTMLElement>('#pane-side [role="listitem"], #pane-side [role="row"], #pane-side [role="gridcell"]').forEach((el) => {
      const top = el.textContent?.includes("Suman") ? 60 : 0;
      el.getBoundingClientRect = () => ({
        width: 300,
        height: 60,
        top,
        left: 0,
        right: 300,
        bottom: top + 60,
        x: 0,
        y: top,
        toJSON: () => {},
      });
    });

    const hit = resolveTarget("Suman", "clickable");
    expect(hit).not.toBeNull();
    expect(hit?.label).toBe("Suman");
    expect(hit?.mismatch).toBeUndefined();

    // Duplicate contacts -> ask clarification instead of guessing
    document.body.innerHTML = `
      <div id="pane-side">
        <div role="listitem"><span title="Suman">Suman</span></div>
        <div role="listitem"><span title="Suman">Suman</span></div>
      </div>
    `;
    document.querySelectorAll<HTMLElement>('#pane-side [role="listitem"]').forEach((el, idx) => {
      el.getBoundingClientRect = () => ({
        width: 300,
        height: 60,
        top: idx * 60,
        left: 0,
        right: 300,
        bottom: (idx + 1) * 60,
        x: 0,
        y: idx * 60,
        toJSON: () => {},
      });
    });
    const dup = resolveTarget("Suman", "clickable");
    expect(dup?.mismatch).toContain("Multiple visible chats match");
  });

  it("waits for search input readiness after NAVIGATE before typing", async () => {
    let obsCalls = 0;
    const state: TaskState = {
      originalInstruction: "open youtube and search test",
      normalizedTranscript: "open youtube and search test",
      currentSite: "",
      status: "idle",
      completedActions: [],
      failedActions: [],
      entities: {},
      lastObservation: null,
      verificationResults: [],
    };
    const makeObs = (searchReady: boolean): BrowserObservation => ({
      page: { origin: "https://www.youtube.com", path: "/", title: "YouTube", app: "youtube" },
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
      results: [],
      activeChat: null,
      headings: [],
      summaryText: "",
      interactiveLabels: searchReady ? ["Search"] : [],
    });

    const res = await runClosedLoopSteps(
      state,
      [
        { target: "browser", action: { type: "NAVIGATE", url: "https://www.youtube.com" } },
        { target: "browser", action: { type: "TYPE_INTO", target: "search", text: "test", clear: true } },
      ],
      {
        sendBrowserAction: async () => ({ ok: true, detail: "ok" }),
        sendDesktopAction: async () => ({ ok: true, detail: "ok" }),
        observeScreen: async () => {
          obsCalls++;
          return makeObs(obsCalls >= 2);
        },
        isCancelled: () => false,
        onLog: () => {},
      }
    );
    expect(obsCalls).toBeGreaterThanOrEqual(2);
    expect(res.okCount).toBe(2);
    expect(res.state.status).toBe("completed");
  });
});
