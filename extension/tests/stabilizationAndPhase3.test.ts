import { describe, expect, it, vi } from "vitest";
import {
  assertSafeSanitizedContext,
  buildSanitizedAiContext,
  isTrustedSanitizedContext,
  PrivacyContextError,
  type SanitizedAiContext,
} from "../src/sidepanel/aiContext";
import { planWithGemini, validateAndNormalizeAiPlan } from "../src/sidepanel/geminiPlanner";
import {
  loadGeminiSettings,
  loadVoicePreferences,
  saveGeminiSettings,
  saveVoicePreferences,
} from "../src/sidepanel/settingsStorage";
import { createVoiceSession, type SpeechRecognitionLike } from "../src/sidepanel/voiceAssistant";
import { planOfflineCommand } from "../src/planner/actionMapper";
import type { PreviewResult } from "../src/shared/types";

function makeValidPreview(overrides: Partial<PreviewResult> = {}): PreviewResult {
  return {
    ok: true,
    detail: "ok",
    imageDataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    snapshot: {
      page: { origin: "https://example.com", path: "/", title: "Test Page" },
      viewport: { w: 1280, h: 800, dpr: 1 },
      stats: { nodes: 2, redactedSpans: 0, maskedRegions: 0, byType: {}, nodesTruncated: false, complete: true },
      maskRects: [],
      nodes: [
        {
          id: 1,
          tag: "input",
          role: "textbox",
          inputType: "text",
          text: "Search",
          rect: { x: 10, y: 10, w: 200, h: 30 },
          interactive: true,
          sensitive: false,
          redactions: 0,
        },
        {
          id: 2,
          tag: "input",
          role: "textbox",
          inputType: "password",
          text: "mysecret123",
          rect: { x: 10, y: 50, w: 200, h: 30 },
          interactive: true,
          sensitive: true,
          redactions: 0,
        },
      ],
    },
    ...overrides,
  };
}

describe("Dropdown & Settings Persistence", () => {
  it("persists voice language, voice backend, and Gemini model across reloads", async () => {
    await saveVoicePreferences({ voiceLang: "hi-IN", voiceBackend: "webspeech" });
    const loadedVoice = await loadVoicePreferences();
    expect(loadedVoice.voiceLang).toBe("hi-IN");
    expect(loadedVoice.voiceBackend).toBe("webspeech");

    await saveGeminiSettings({ model: "gemini-2.5-pro" });
    const loadedGem = await loadGeminiSettings();
    expect(loadedGem.model).toBe("gemini-2.5-pro");
  });
});

describe("Voice Session Isolation & Recovery", () => {
  it("ignores stale callbacks from aborted/previous sessions", () => {
    const instances: SpeechRecognitionLike[] = [];
    class MockRec implements SpeechRecognitionLike {
      lang = "en-IN";
      continuous = false;
      interimResults = true;
      maxAlternatives = 1;
      onstart: (() => void) | null = null;
      onresult: ((e: any) => void) | null = null;
      onerror: ((e: any) => void) | null = null;
      onend: (() => void) | null = null;
      start() {
        instances.push(this);
      }
      stop() {}
      abort() {}
    }

    const results: string[] = [];
    const session = createVoiceSession(
      {
        onStateChange: () => {},
        onInterim: () => {},
        onResult: (t) => results.push(t),
        onError: () => {},
      },
      MockRec as unknown as new () => SpeechRecognitionLike
    );

    session.start("en-IN");
    const firstRec = instances[0];
    session.start("hi-IN"); // starts second session, invalidating first

    // Simulate stale callback on firstRec (if cleanup wasn't enough or async queued)
    firstRec.onresult?.({ results: [[{ transcript: "stale", confidence: 0.9 }]] });
    expect(results).toEqual([]);
  });
});

describe("Phase 3 Privacy Gateway & Gemini Schema Hardening", () => {
  it("marks built context as trusted and redacts password input text", () => {
    const ctx = buildSanitizedAiContext(makeValidPreview());
    expect(isTrustedSanitizedContext(ctx)).toBe(true);
    const pwNode = ctx.elements.find((e) => e.inputType === "password");
    expect(pwNode?.text).toBe("[REDACTED_PASSWORD]");
  });

  it("blocks canary, invalid PNG, incomplete scan, and oversized context without calling fetch", async () => {
    const fetchSpy = vi.fn();

    // Canary in non-prioritized node
    const canaryPreview = makeValidPreview();
    canaryPreview.snapshot!.nodes.push({
      id: 99,
      tag: "div",
      role: "generic",
      text: "CANARY_LEAK_999",
      rect: { x: 0, y: 0, w: 10, h: 10 },
      interactive: false,
      sensitive: false,
      redactions: 0,
    });
    expect(() => buildSanitizedAiContext(canaryPreview)).toThrow(PrivacyContextError);

    // Invalid PNG / Oversized base64 passed directly to planWithGemini
    const badCtx: SanitizedAiContext = {
      page: { origin: "https://example.com", path: "/", title: "Test" },
      viewport: { w: 1280, h: 800 },
      elements: [],
      stats: { nodes: 1, redactedSpans: 0, maskedRegions: 0, byType: {}, nodesTruncated: false, complete: true },
      imageBase64: "x".repeat(2_600_000),
      mimeType: "image/png",
    };
    await expect(planWithGemini("click", badCtx, { apiKey: "k", fetchFn: fetchSpy as unknown as typeof fetch })).rejects.toThrow(
      PrivacyContextError
    );
    expect(fetchSpy).not.toHaveBeenCalled();

    // Incomplete scan blocked before fetch
    const incompleteCtx = { ...badCtx, imageBase64: "a".repeat(32), stats: { ...badCtx.stats, complete: false } };
    await expect(
      planWithGemini("click", incompleteCtx, { apiKey: "k", fetchFn: fetchSpy as unknown as typeof fetch })
    ).rejects.toThrow(PrivacyContextError);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("enforces max action count (15) and retries once on transient HTTP 503", async () => {
    const tooMany = Array.from({ length: 16 }, () => ({ type: "SCROLL", dy: 100 }));
    expect(() =>
      validateAndNormalizeAiPlan(JSON.stringify({ intent: "SCROLL", summary: "s", actions: tooMany }))
    ).toThrow(/maximum allowed action count/i);

    let calls = 0;
    const fetchRetry = vi.fn(async () => {
      calls++;
      if (calls === 1) return new Response("unavailable", { status: 503 });
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: JSON.stringify({ intent: "SCROLL", summary: "Scrolled", actions: [{ type: "SCROLL", dy: 200 }] }) }],
              },
            },
          ],
        }),
        { status: 200 }
      );
    });

    const ctx = buildSanitizedAiContext(makeValidPreview());
    const res = await planWithGemini("scroll down", ctx, {
      apiKey: "test-key",
      fetchFn: fetchRetry as unknown as typeof fetch,
    });
    expect(calls).toBe(2);
    expect(res.ok).toBe(true);
  });
});

describe("Hindi / Hinglish / English Realistic Command Coverage", () => {
  it("handles pause, restart from beginning, WhatsApp draft prompt, and blocks non-clickable bare words", () => {
    expect(planOfflineCommand("Is video ko pause karo.")).toEqual({
      ok: true,
      actions: [{ type: "MEDIA_CONTROL", command: "pause" }],
    });
    expect(planOfflineCommand("Video ko shuru se chalao.")).toEqual({
      ok: true,
      actions: [
        { type: "MEDIA_CONTROL", command: "seek_to", value: 0 },
        { type: "MEDIA_CONTROL", command: "play" },
      ],
    });
    expect(planOfflineCommand("Search box mein cloud computing likho.")).toEqual({
      ok: true,
      actions: [{ type: "TYPE_INTO", target: "search", text: "cloud computing", clear: true }],
    });
    expect(planOfflineCommand("Suman ko message bhejna hai.")).toEqual({
      ok: true,
      readInfo: true,
      actions: [{ type: "CLICK_TARGET", target: "Suman" }],
    });
    for (const badBare of ["batao", "kholna", "discover", "search"]) {
      expect(planOfflineCommand(badBare).ok).toBe(false);
    }
  });
});
