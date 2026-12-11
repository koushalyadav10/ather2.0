import { describe, expect, it, beforeEach } from "vitest";
import { extractDurationSeconds } from "../src/planner/durationExtractor";
import { planOfflineCommand, planOfflineCommandWithIR } from "../src/planner/actionMapper";
import { deduplicateTranscript } from "../src/sidepanel/voiceAssistant";
import { executeAction } from "../src/content/actionSynthesizer";
import { scoreLabel } from "../src/content/targetResolver";

describe("A. Generic Duration & Quantity Extraction", () => {
  it("parses English, Hindi, Hinglish, and mixed durations accurately", () => {
    expect(extractDurationSeconds("video ko 30 second peeche karo").seconds).toBe(30);
    expect(extractDurationSeconds("Go back 60 seconds").seconds).toBe(60);
    expect(extractDurationSeconds("video ko 1 minut Piche karo").seconds).toBe(60);
    expect(extractDurationSeconds("ek minute aage karo").seconds).toBe(60);
    expect(extractDurationSeconds("do minute peeche karo").seconds).toBe(120);
    expect(extractDurationSeconds("aadha minute aage karo").seconds).toBe(30);
    expect(extractDurationSeconds("1 minute 30 second aage karo").seconds).toBe(90);
    expect(extractDurationSeconds("Move back one minute and thirty seconds").seconds).toBe(90);
    expect(extractDurationSeconds("Rewind 90 seconds").seconds).toBe(90);
    expect(extractDurationSeconds("Skip forward 1 hour").seconds).toBe(3600);
  });

  it("never silently substitutes 30s for missing or ambiguous durations", () => {
    const missing = extractDurationSeconds("video peeche karo");
    expect(missing.found).toBe(false);
    expect(missing.seconds).toBeNull();

    const ambig = extractDurationSeconds("kuch minute peeche karo");
    expect(ambig.ambiguous).toBe(true);
    expect(ambig.seconds).toBeNull();

    const planAmbig = planOfflineCommand("kuch minute peeche karo");
    expect(planAmbig.ok).toBe(false);
  });

  it("uses documented 10s default only for explicit generic seek commands", () => {
    const p = planOfflineCommand("video thoda peeche karo");
    expect(p.ok).toBe(true);
    if (p.ok) {
      expect(p.actions).toEqual([{ type: "MEDIA_CONTROL", command: "seek_backward", value: 10 }]);
    }
  });
});

describe("B. Fullscreen vs Theater Mode & No Unrelated Clicks", () => {
  it("plans fullscreen without generating unrelated CLICK_TARGET actions", () => {
    for (const cmd of [
      "current video full screen mein chalao",
      "Fullscreen karo",
      "Puri screen par chalao",
      "Enter full screen",
      "Make the video full screen",
      "play the full mode",
    ]) {
      const p = planOfflineCommandWithIR(cmd);
      expect(p.ok).toBe(true);
      if (p.ok) {
        expect(p.actions).toEqual([{ type: "MEDIA_CONTROL", command: "fullscreen" }]);
        expect(p.irList?.[0]?.intent).toBe("MEDIA_FULLSCREEN");
      }
    }
  });

  it("separates Theater mode from Fullscreen", () => {
    const on = planOfflineCommandWithIR("Theater mode on karo");
    expect(on.ok).toBe(true);
    if (on.ok) {
      expect(on.actions).toEqual([{ type: "MEDIA_CONTROL", command: "theater" }]);
      expect(on.irList?.[0]?.intent).toBe("MEDIA_THEATER");
    }

    const off = planOfflineCommand("exit theater mode");
    expect(off.ok).toBe(true);
    if (off.ok) {
      expect(off.actions).toEqual([{ type: "MEDIA_CONTROL", command: "exit_theater" }]);
    }
  });

  it("rejects weak partial matches against long notification aria-labels", () => {
    const notif = "Current setting is all notifications. Tap to change your notification setting for Wave Music";
    expect(scoreLabel(notif, "current")).toBeLessThan(40);
    expect(scoreLabel(notif, "Wave Music")).toBeGreaterThanOrEqual(40);
  });
});

describe("C & D. Discovery & Language-Independent Equivalence", () => {
  it("routes English, Hindi, and Hinglish discovery queries to DISCOVER_CAPABILITIES", () => {
    for (const cmd of [
      "available option batao",
      "Available options batao.",
      "Is page ke hidden controls discover karo.",
      "Is website par kya kya kar sakte hain?",
      "What can I do on this page?",
      "Discover all available options.",
      "Is page ko inspect karo.",
      "Hidden menus check karo.",
    ]) {
      const p = planOfflineCommandWithIR(cmd);
      expect(p.ok).toBe(true);
      if (p.ok) {
        expect(p.readInfo).toBe(true);
        expect(p.actions).toEqual([]);
        expect(p.irList?.[0]?.intent).toBe("DISCOVER_CAPABILITIES");
      }
    }
  });

  it("produces equivalent structured IR across Hindi, Hinglish, and English", () => {
    const pairs: Array<[string, string]> = [
      ["video ko ek minute peeche karo", "Rewind one minute"],
      ["video ko 1 minut Piche karo", "Go back 60 seconds"],
      ["2 minute aage badhao", "Skip forward 2 minutes"],
      ["Speed 1.5x kar do", "Set playback speed 1.5x"],
      ["Quality 1080p kar do", "Set video quality 1080p"],
    ];
    for (const [hi, en] of pairs) {
      const pHi = planOfflineCommandWithIR(hi);
      const pEn = planOfflineCommandWithIR(en);
      expect(pHi.ok).toBe(true);
      expect(pEn.ok).toBe(true);
      if (pHi.ok && pEn.ok) {
        expect(pHi.actions).toEqual(pEn.actions);
        expect(pHi.irList?.[0]?.intent).toBe(pEn.irList?.[0]?.intent);
      }
    }
  });
});

describe("E. Voice Duplicate & Compound Command Handling", () => {
  it("deduplicates repeated/overlapping partial+final ASR transcripts", () => {
    expect(deduplicateTranscript("video ko 30 second aur Piche karo video ko 30 second Piche karo")).toBe(
      "video ko 30 second Piche karo"
    );
    expect(deduplicateTranscript("refresh the tab refresh the tab")).toBe("refresh the tab");
  });

  it("preserves genuinely separate compound commands", () => {
    const compound = "Speed 1.5x karo aur phir fullscreen chalao.";
    expect(deduplicateTranscript(compound)).toBe("Speed 1.5x karo aur phir fullscreen chalao.");
    const p = planOfflineCommand(compound);
    expect(p.ok).toBe(true);
    if (p.ok) {
      expect(p.actions).toEqual([
        { type: "MEDIA_CONTROL", command: "set_speed", value: 1.5 },
        { type: "MEDIA_CONTROL", command: "fullscreen" },
      ]);
    }
  });
});

describe("F. Execution & Actual State Verification", () => {
  beforeEach(() => {
    document.body.innerHTML = `<video id="v" width="320" height="180"></video>`;
    const v = document.getElementById("v") as HTMLVideoElement;
    let _time = 100;
    Object.defineProperty(v, "duration", { value: 300, configurable: true });
    Object.defineProperty(v, "currentTime", {
      get: () => _time,
      set: (val: number) => {
        _time = val;
      },
      configurable: true,
    });
  });

  it("verifies playbackRate and seek currentTime", () => {
    const speedRes = executeAction({ type: "MEDIA_CONTROL", command: "set_speed", value: 1.5 });
    expect(speedRes.ok).toBe(true);
    expect(speedRes.verified).toBe(true);
    expect((document.getElementById("v") as HTMLVideoElement).playbackRate).toBe(1.5);

    const seekRes = executeAction({ type: "MEDIA_CONTROL", command: "seek_backward", value: 60 });
    expect(seekRes.ok).toBe(true);
    expect(seekRes.verified).toBe(true);
    expect((document.getElementById("v") as HTMLVideoElement).currentTime).toBe(40);
  });

  it("does not claim fullscreen success when blocked/unverified", () => {
    const v = document.getElementById("v") as HTMLVideoElement;
    v.requestFullscreen = () => Promise.reject(new Error("User gesture required"));
    const fsRes = executeAction({ type: "MEDIA_CONTROL", command: "fullscreen" });
    expect(fsRes.ok).toBe(false);
    expect(fsRes.verified).toBe(false);
  });

  it("handles ASR speed '21.5', 'play in 1.5 x', quality '2 720P', and hidden theater button", () => {
    for (const cmd of ["change the speed 21.5 x", "change the speed 21.5", "play in 1.5 x", "play the song in 1.5x"]) {
      const m = planOfflineCommand(cmd);
      expect(m.ok).toBe(true);
      if (m.ok) {
        expect(m.actions[0]).toEqual({ type: "MEDIA_CONTROL", command: "set_speed", value: 1.5 });
      }
    }

    const q = planOfflineCommand("change the quality 2 720P");
    expect(q.ok).toBe(true);
    if (q.ok) {
      expect(q.actions[0]).toEqual({ type: "MEDIA_CONTROL", command: "set_quality", value: "720p" });
    }

    document.body.innerHTML = `
      <ytd-watch-flexy>
        <div class="html5-video-player">
          <video width="320" height="180"></video>
          <button class="ytp-size-button" aria-label="Theater mode (t)"></button>
        </div>
      </ytd-watch-flexy>
    `;
    const flexy = document.querySelector("ytd-watch-flexy")!;
    const btn = document.querySelector(".ytp-size-button")!;
    btn.addEventListener("click", () => flexy.setAttribute("theater", ""));
    const thRes = executeAction({ type: "MEDIA_CONTROL", command: "theater" });
    expect(thRes.ok).toBe(true);
    expect(thRes.verified).toBe(true);
  });

  it("handles 'exit from full screen', 'Into X mode', 'box cut karo', and hands-free video viewport fullscreen", () => {
    const ex = planOfflineCommand("exit from full screen");
    expect(ex.ok).toBe(true);
    if (ex.ok) expect(ex.actions[0]).toEqual({ type: "MEDIA_CONTROL", command: "exit_fullscreen" });

    for (const cmd of ["Into X mode", "play Into X"]) {
      const sp = planOfflineCommand(cmd);
      expect(sp.ok).toBe(true);
      if (sp.ok) expect(sp.actions[0]).toEqual({ type: "MEDIA_CONTROL", command: "set_speed", value: 2 });
    }

    const box = planOfflineCommand("yah Jo box Dikh Raha Hai Isko cut karo");
    expect(box.ok).toBe(true);
    if (box.ok) expect(box.actions[0]).toEqual({ type: "PRESS", key: "Escape" });

    // Simulate voice mode where navigator.userActivation.isActive is false
    const origUA = (navigator as { userActivation?: unknown }).userActivation;
    Object.defineProperty(navigator, "userActivation", { value: { isActive: false }, configurable: true });
    try {
      document.body.innerHTML = `<div class="html5-video-player"><video width="320" height="180"></video></div>`;
      const enterRes = executeAction({ type: "MEDIA_CONTROL", command: "fullscreen" });
      expect(enterRes.ok).toBe(true);
      expect(document.documentElement.getAttribute("data-aethera-vp-fs")).toBe("1");

      const exitRes = executeAction({ type: "MEDIA_CONTROL", command: "exit_fullscreen" });
      expect(exitRes.ok).toBe(true);
      expect(document.documentElement.hasAttribute("data-aethera-vp-fs")).toBe(false);
    } finally {
      Object.defineProperty(navigator, "userActivation", { value: origUA, configurable: true });
    }
  });
});
