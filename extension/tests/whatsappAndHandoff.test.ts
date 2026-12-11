import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { planOfflineCommand } from "../src/planner/actionMapper";
import { executeAction } from "../src/content/actionSynthesizer";
import {
  classifyConversationUtterance,
  WhatsAppConversationEngine,
} from "../src/sidepanel/whatsappConversation";

describe("Part A: Fullscreen User-Gesture Handoff", () => {
  beforeEach(() => {
    document.body.innerHTML = `<div class="html5-video-player"><video id="v" width="320" height="180"></video></div>`;
  });

  it("mounts physical-click handoff overlay when fullscreen is blocked without user activation", () => {
    const v = document.getElementById("v") as HTMLVideoElement;
    v.requestFullscreen = () => Promise.reject(new Error("User gesture required"));

    const res = executeAction({ type: "MEDIA_CONTROL", command: "fullscreen" });
    expect(res.ok).toBe(false);
    expect(res.verified).toBe(false);
    expect(res.requiresUserGesture).toBe(true);

    const handoffBtn = document.getElementById("aethera-fullscreen-enter-btn");
    expect(handoffBtn).not.toBeNull();
    expect(handoffBtn?.textContent).toContain("Tap to Enter Fullscreen");
  });

  it("executes fullscreen when user physically clicks the handoff button", () => {
    vi.useFakeTimers();
    const v = document.getElementById("v") as HTMLVideoElement;
    let fsEntered = false;
    v.requestFullscreen = () => Promise.reject(new Error("Blocked initially"));
    executeAction({ type: "MEDIA_CONTROL", command: "fullscreen" });

    const player = document.querySelector(".html5-video-player") as HTMLElement;
    player.requestFullscreen = () => {
      fsEntered = true;
      player.classList.add("ytp-fullscreen");
      return Promise.resolve();
    };

    const handoffBtn = document.getElementById("aethera-fullscreen-enter-btn") as HTMLButtonElement;
    handoffBtn.click();
    expect(fsEntered).toBe(true);

    vi.advanceTimersByTime(200);
    expect(document.getElementById("aethera-fullscreen-handoff")).toBeNull();
    vi.useRealTimers();
  });
});

describe("Part B: Discovery Priority & Never Clicking 'batao'", () => {
  it("routes Hindi/Hinglish/English discovery commands to READ_INFO with zero CLICK_TARGET", () => {
    const cmds = [
      "Is page ke available option discover karke batao.",
      "Is page ke available options batao.",
      "Hidden controls discover karo.",
      "Page par kya-kya kar sakta hoon?",
      "Is website ke options dikhao.",
      "Hidden buttons aur controls dhoondo.",
      "Discover available options on this page.",
      "What can I do on this page?",
      "Find hidden controls.",
      "Show me available actions.",
      "Inspect this webpage.",
    ];
    for (const cmd of cmds) {
      const p = planOfflineCommand(cmd);
      expect(p.ok).toBe(true);
      if (p.ok) {
        expect(p.readInfo).toBe(true);
        expect(p.actions).toEqual([]);
      }
    }
  });

  it("never turns bare 'batao' into a CLICK_TARGET", () => {
    const p = planOfflineCommand("batao");
    expect(p.ok).toBe(false);
  });
});

describe("Part C, D & E: WhatsApp Conversation Mode, 2s Silence & Tab Control", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = `
      <div id="side">
        <div role="textbox" contenteditable="true" aria-label="Search input textbox"></div>
      </div>
      <div id="main">
        <header><span title="Suman">Suman</span></header>
        <div data-testid="msg-container">Hello</div>
        <footer>
          <div id="composer" role="textbox" contenteditable="true" aria-label="Type a message"></div>
          <button id="send-btn" aria-label="Send">Send</button>
        </footer>
      </div>
    `;
    const composer = document.getElementById("composer") as HTMLElement;
    const sendBtn = document.getElementById("send-btn") as HTMLButtonElement;
    sendBtn.addEventListener("click", () => {
      const msg = (composer.textContent || "").trim();
      if (!msg) return;
      const bubble = document.createElement("div");
      bubble.setAttribute("data-testid", "msg-container");
      bubble.textContent = msg;
      document.getElementById("main")?.appendChild(bubble);
      composer.textContent = "";
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("separates ordinary Hindi/Hinglish/English dictation from control phrases", () => {
    expect(classifyConversationUtterance("Bada maza aa raha hai na, tum batao kya kar rahi ho?")).toEqual({
      kind: "dictation",
      text: "Bada maza aa raha hai na, tum batao kya kar rahi ho?",
    });
    expect(classifyConversationUtterance("dher natak kar rahi ho tum")).toEqual({
      kind: "dictation",
      text: "dher natak kar rahi ho tum",
    });
    expect(classifyConversationUtterance("send now")).toEqual({ kind: "control", control: "SEND_NOW" });
    expect(classifyConversationUtterance("cancel message")).toEqual({ kind: "control", control: "CANCEL_MESSAGE" });
    expect(classifyConversationUtterance("stop listening")).toEqual({ kind: "control", control: "STOP_LISTENING" });
  });

  it("safe Dictation Mode inserts into composer without auto-sending", async () => {
    const engine = new WhatsAppConversationEngine({
      sendWhatsAppAction: async (a) => executeAction(a),
      onStateChange: () => {},
      onLog: () => {},
    });

    expect(await engine.activate()).toBe(true);
    expect(engine.getState().mode).toBe("dictation");
    expect(engine.getState().lockedRecipient).toBe("Suman");

    await engine.onFinalSpeech("Bada maza aa raha hai na, tum batao");
    vi.advanceTimersByTime(3000);

    const composer = document.getElementById("composer") as HTMLElement;
    expect(composer.textContent).toBe("Bada maza aa raha hai na, tum batao");
    expect(engine.getState().status).toBe("draft_ready");
    engine.dispose();
  });

  it("Hands-Free Auto-Send waits 2s of silence, resets on new speech, verifies send, and continues listening", async () => {
    const engine = new WhatsAppConversationEngine({
      sendWhatsAppAction: async (a) => executeAction(a),
      onStateChange: () => {},
      onLog: () => {},
      silenceMs: 2000,
    });

    await engine.activate();
    engine.setMode("hands_free_auto_send");

    // 1st message with duplicate partial/final transcript
    await engine.onFinalSpeech("Hello Suman Hello Suman");
    vi.advanceTimersByTime(1500);
    // Interim speech arrives -> resets 2s countdown!
    engine.onInterimSpeech();
    vi.advanceTimersByTime(1000);
    // Still not sent yet
    expect(document.getElementById("composer")?.textContent).toBe("Hello Suman");

    // Continuation final speech
    await engine.onFinalSpeech("kaise ho?");
    vi.advanceTimersByTime(2000);
    // Flush microtasks for async sendDraft
    await Promise.resolve();
    await Promise.resolve();

    expect(document.getElementById("composer")?.textContent).toBe("");
    expect(document.getElementById("main")?.textContent).toContain("Hello Suman kaise ho?");
    expect(engine.getState().status).toBe("sent");
    expect(engine.getState().active).toBe(true);

    // 2nd consecutive message without saying "type message" or "send"
    await engine.onFinalSpeech("Kal milte hain");
    vi.advanceTimersByTime(2000);
    await Promise.resolve();
    await Promise.resolve();
    expect(document.getElementById("main")?.textContent).toContain("Kal milte hain");
    engine.dispose();
  });

  it("never auto-sends uncertain transcripts and cancels auto-send if recipient changes", async () => {
    const engine = new WhatsAppConversationEngine({
      sendWhatsAppAction: async (a) => executeAction(a),
      onStateChange: () => {},
      onLog: () => {},
      silenceMs: 2000,
    });

    await engine.activate();
    engine.setMode("hands_free_auto_send");

    await engine.onFinalSpeech("unclear mumble", true);
    vi.advanceTimersByTime(3000);
    expect(engine.getState().status).toBe("draft_ready");
    expect(document.getElementById("composer")?.textContent).toBe("unclear mumble");

    // Recipient switches mid-session -> sendDraft fails safely & preserves draft
    const headerSpan = document.querySelector("#main header span") as HTMLElement;
    headerSpan.setAttribute("title", "Another Contact");
    headerSpan.textContent = "Another Contact";

    const sent = await engine.sendDraft();
    expect(sent).toBe(false);
    expect(engine.getState().status).toBe("error");
    expect(document.getElementById("composer")?.textContent).toBe("unclear mumble");
    engine.dispose();
  });

  it("plans WhatsApp tab open, switch, close, and clear composer correctly", () => {
    expect(planOfflineCommand("open WhatsApp app")).toEqual({
      ok: true,
      actions: [{ type: "NAVIGATE", url: "https://web.whatsapp.com" }],
    });
    expect(planOfflineCommand("close WhatsApp")).toEqual({
      ok: true,
      actions: [{ type: "TAB_CLOSE_BY_QUERY", query: "whatsapp" }],
      requiresConfirmation: true,
      approvalReasons: ["Closing the current tab may discard unsaved work"],
    });
    // Wait: TAB_CLOSE_BY_QUERY isn't TAB_CLOSE, let's check
    expect(planOfflineCommand("WhatsApp type kholo")).toEqual({
      ok: true,
      actions: [{ type: "TAB_SWITCH_BY_QUERY", query: "whatsapp" }],
    });
    expect(planOfflineCommand("remove all message")).toEqual({
      ok: true,
      actions: [{ type: "TYPE_INTO", target: "message", text: "", clear: true }],
    });
  });

  it("handles 'open Suman message', 'cut the search one', 'send a message type hello', and non-editable focus recovery", () => {
    expect(planOfflineCommand("open Suman message")).toEqual({
      ok: true,
      actions: [{ type: "CLICK_TARGET", target: "Suman" }],
    });
    expect(planOfflineCommand("cut the search one")).toEqual({
      ok: true,
      actions: [{ type: "TYPE_INTO", target: "search", text: "", clear: true }],
    });
    expect(planOfflineCommand("click on cut button which is on search bar")).toEqual({
      ok: true,
      actions: [{ type: "TYPE_INTO", target: "search", text: "", clear: true }],
    });
    expect(planOfflineCommand("send a message type hello")).toEqual({
      ok: true,
      actions: [
        { type: "TYPE", text: "hello" },
        { type: "CLICK_TARGET", target: "send" },
      ],
    });
    expect(planOfflineCommand("send a message")).toEqual({
      ok: true,
      actions: [{ type: "CLICK_TARGET", target: "Type a message" }],
    });
    expect(planOfflineCommand("click on message icon where 96 is written")).toEqual({
      ok: true,
      actions: [{ type: "CLICK_TARGET", target: "Unread" }],
    });

    // Simulate a non-editable <div> having focus when user runs TYPE
    document.body.innerHTML = `
      <div id="wrapper" tabindex="0">chat row</div>
      <footer><div id="composer" role="textbox" contenteditable="true" aria-label="Type a message"></div></footer>
    `;
    (document.getElementById("wrapper") as HTMLElement).focus();
    const res = executeAction({ type: "TYPE", text: "hello" });
    expect(res.ok).toBe(true);
    expect(document.getElementById("composer")?.textContent).toBe("hello");

    expect(planOfflineCommand("remove search box")).toEqual({
      ok: true,
      actions: [{ type: "TYPE_INTO", target: "search", text: "", clear: true }],
    });
    expect(planOfflineCommand("remove search Suman")).toEqual({
      ok: true,
      actions: [{ type: "TYPE_INTO", target: "search", text: "", clear: true }],
    });
    expect(planOfflineCommand("select first message")).toEqual({
      ok: true,
      actions: [{ type: "CLICK_TARGET", target: "__NTH_RESULT__:1" }],
    });
    expect(planOfflineCommand("click first message")).toEqual({
      ok: true,
      actions: [{ type: "CLICK_TARGET", target: "__NTH_RESULT__:1" }],
    });
    expect(planOfflineCommand("go back again")).toEqual({
      ok: true,
      actions: [{ type: "HISTORY_BACK" }],
    });
    expect(planOfflineCommand("cut this page")).toEqual({
      ok: true,
      actions: [{ type: "TAB_CLOSE" }],
      requiresConfirmation: true,
      approvalReasons: ["Closing the current tab may discard unsaved work"],
    });
    expect(planOfflineCommand("click on message box")).toEqual({
      ok: true,
      actions: [{ type: "CLICK_TARGET", target: "Type a message" }],
    });
    expect(planOfflineCommand("click on unread message")).toEqual({
      ok: true,
      actions: [{ type: "CLICK_TARGET", target: "Unread" }],
    });
    expect(planOfflineCommand("click on second mail")).toEqual({
      ok: true,
      actions: [{ type: "CLICK_TARGET", target: "__NTH_RESULT__:2" }],
    });

    // Gmail-style Subject input matched even when normalized to "subjects"
    document.body.innerHTML = `<input name="subjectbox" placeholder="Subject" />`;
    const subRes = executeAction({ type: "TYPE_INTO", target: "subjects", text: "I am coming", clear: false });
    expect(subRes.ok).toBe(true);
    expect((document.querySelector('input[name="subjectbox"]') as HTMLInputElement).value).toBe("I am coming");
  });
});
