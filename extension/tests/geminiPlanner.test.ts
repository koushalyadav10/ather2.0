import { describe, it, expect, vi, beforeEach } from "vitest";
import { buildSanitizedAiContext, PrivacyContextError, type SanitizedAiContext } from "../src/sidepanel/aiContext";
import { planWithGemini, validateAndNormalizeAiPlan } from "../src/sidepanel/geminiPlanner";
import {
  clearGeminiApiKey,
  loadGeminiSettings,
  saveGeminiSettings,
  validateGeminiApiKey,
} from "../src/sidepanel/settingsStorage";
import type { PreviewResult } from "../src/shared/types";

function makeCleanPreview(): PreviewResult {
  return {
    ok: true,
    detail: "Masked 2 region(s)",
    imageDataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    snapshot: {
      page: { origin: "https://demoqa.com", path: "/automation-practice-form", title: "DEMOQA" },
      viewport: { w: 1280, h: 800, dpr: 1 },
      nodes: [
        { id: 1, tag: "input", role: "textbox", inputType: "text", text: "First Name", rect: { x: 100, y: 200, w: 200, h: 35 }, interactive: true, sensitive: false, redactions: 0 },
        { id: 2, tag: "input", role: "textbox", inputType: "text", text: "Last Name", rect: { x: 320, y: 200, w: 200, h: 35 }, interactive: true, sensitive: false, redactions: 0 },
        { id: 3, tag: "textarea", role: "textbox", inputType: "textarea", text: "Current Address", rect: { x: 100, y: 400, w: 300, h: 80 }, interactive: true, sensitive: false, redactions: 0 },
        { id: 4, tag: "label", role: "interactive", text: "Male", rect: { x: 100, y: 300, w: 60, h: 25 }, interactive: true, sensitive: false, redactions: 0 },
        { id: 5, tag: "label", role: "interactive", text: "Sports", rect: { x: 100, y: 350, w: 70, h: 25 }, interactive: true, sensitive: false, redactions: 0 },
        { id: 6, tag: "label", role: "interactive", text: "Reading", rect: { x: 180, y: 350, w: 70, h: 25 }, interactive: true, sensitive: false, redactions: 0 },
        { id: 7, tag: "button", role: "button", text: "Submit", rect: { x: 100, y: 600, w: 90, h: 35 }, interactive: true, sensitive: false, redactions: 0 },
      ],
      maskRects: [],
      stats: { nodes: 7, redactedSpans: 0, maskedRegions: 0, byType: {}, nodesTruncated: false, complete: true },
    },
  };
}

const sampleCtx: SanitizedAiContext = buildSanitizedAiContext(makeCleanPreview());

beforeEach(async () => {
  await clearGeminiApiKey();
});

describe("Privacy-safe AI context builder", () => {
  it("blocks external AI request when sanitization failed or DOM scan is incomplete", () => {
    expect(() => buildSanitizedAiContext({ ok: false, detail: "NameNet failed" })).toThrow(PrivacyContextError);

    const incomplete = makeCleanPreview();
    incomplete.snapshot!.stats.complete = false;
    expect(() => buildSanitizedAiContext(incomplete)).toThrow(PrivacyContextError);

    const noImg = makeCleanPreview();
    noImg.imageDataUrl = undefined;
    expect(() => buildSanitizedAiContext(noImg)).toThrow(PrivacyContextError);
  });

  it("blocks unredacted canary tokens or credentials in DOM metadata", () => {
    const leaky = makeCleanPreview();
    leaky.snapshot!.nodes[0].text = "CANARY_SECRET_999";
    expect(() => buildSanitizedAiContext(leaky)).toThrow(PrivacyContextError);

    const leakyTitle = makeCleanPreview();
    leakyTitle.snapshot!.page.title = "CANARY_TOKEN_ABC";
    expect(() => buildSanitizedAiContext(leakyTitle)).toThrow(PrivacyContextError);
  });
});

describe("Gemini AI plan validation & safety guardrails", () => {
  it("normalizes sequential form-fill actions (including field/value aliases)", () => {
    const plan = validateAndNormalizeAiPlan({
      intent: "FORM_FILL",
      summary: "Fill first name, last name, and address",
      requiresConfirmation: false,
      actions: [
        { type: "TYPE_INTO", field: "First Name", value: "Koushal" },
        { type: "TYPE_INTO", target: "Last Name", text: "Yadav" },
        { type: "TYPE_INTO", field: "Current Address", value: "Khalilabad" },
        { type: "CLICK_TARGET", target: "Male" },
      ],
    });

    expect(plan.ok).toBe(true);
    expect(plan.needsApproval).toBe(false);
    expect(plan.actions).toEqual([
      { type: "TYPE_INTO", target: "First Name", text: "Koushal", clear: true },
      { type: "TYPE_INTO", target: "Last Name", text: "Yadav", clear: true },
      { type: "TYPE_INTO", target: "Current Address", text: "Khalilabad", clear: true },
      { type: "CLICK_TARGET", target: "Male" },
    ]);
  });

  it("rejects malformed JSON and unsupported/disallowed actions like NAVIGATE or EVAL", () => {
    expect(() => validateAndNormalizeAiPlan("{bad json")).toThrow(/malformed JSON/i);
    expect(() =>
      validateAndNormalizeAiPlan({
        intent: "CLICK",
        actions: [{ type: "NAVIGATE", url: "https://evil.com" }],
      })
    ).toThrow(/unsupported or disallowed action/i);
    expect(() =>
      validateAndNormalizeAiPlan({
        intent: "CLICK",
        actions: [{ type: "EVAL", code: "alert(1)" }],
      })
    ).toThrow(/unsupported or disallowed action/i);
  });

  it("never executes clicks/typing for READ_INFO or AMBIGUOUS intents", () => {
    const ambiguous = validateAndNormalizeAiPlan({
      intent: "AMBIGUOUS",
      summary: "Multiple phone fields found",
      clarificationQuestion: "Which phone field should I fill?",
      actions: [{ type: "CLICK_TARGET", target: "Submit" }],
    });
    expect(ambiguous.actions).toEqual([]);
    expect(ambiguous.clarificationQuestion).toContain("Which phone field");

    const readInfo = validateAndNormalizeAiPlan({
      intent: "READ_INFO",
      summary: "Visible fields: First Name, Last Name, Current Address",
      actions: [
        { type: "SCROLL", dy: 500 },
        { type: "CLICK_TARGET", target: "Submit" },
      ],
    });
    expect(readInfo.actions).toEqual([{ type: "SCROLL", dy: 500 }]);
  });

  it("requires user approval for consequential actions like Submit or password entry", () => {
    const submitPlan = validateAndNormalizeAiPlan({
      intent: "CLICK",
      actions: [{ type: "CLICK_TARGET", target: "Submit" }],
    });
    expect(submitPlan.needsApproval).toBe(true);
    expect(submitPlan.approvalReasons[0]).toMatch(/submit/i);
  });
});

describe("Gemini API client error handling & fallback signals", () => {
  it("recommends local fallback when API key is missing, invalid, rate-limited, or network fails", async () => {
    const missing = await planWithGemini("Fill address as Khalilabad", sampleCtx, { apiKey: "" });
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.errorCode).toBe("MISSING_KEY");
      expect(missing.fallbackRecommended).toBe(true);
    }

    const invalid = await planWithGemini("Fill address as Khalilabad", sampleCtx, {
      apiKey: "dummy-bad-key",
      fetchFn: vi.fn(async () => new Response("Unauthorized", { status: 403 })) as unknown as typeof fetch,
    });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.errorCode).toBe("INVALID_KEY");
      expect(invalid.fallbackRecommended).toBe(true);
    }

    const rateLimit = await planWithGemini("Fill address as Khalilabad", sampleCtx, {
      apiKey: "dummy-key",
      fetchFn: vi.fn(async () => new Response("Too Many Requests", { status: 429 })) as unknown as typeof fetch,
    });
    expect(rateLimit.ok).toBe(false);
    if (!rateLimit.ok) {
      expect(rateLimit.errorCode).toBe("RATE_LIMIT");
      expect(rateLimit.fallbackRecommended).toBe(true);
    }

    const netErr = await planWithGemini("Fill address as Khalilabad", sampleCtx, {
      apiKey: "dummy-key",
      fetchFn: vi.fn(async () => {
        throw new Error("ECONNREFUSED");
      }) as unknown as typeof fetch,
    });
    expect(netErr.ok).toBe(false);
    if (!netErr.ok) {
      expect(netErr.errorCode).toBe("NETWORK_ERROR");
      expect(netErr.fallbackRecommended).toBe(true);
    }
  });

  it("handles different phrasings of the same instruction via mocked Gemini structured output", async () => {
    const phrasings = [
      "Fill address is Khalilabad",
      "Enter my address as Khalilabad",
      "Put Khalilabad in the current address field",
    ];

    for (const p of phrasings) {
      const mockFetch = vi.fn(async () =>
        new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        intent: "FORM_FILL",
                        summary: "Filling Current Address",
                        requiresConfirmation: false,
                        actions: [{ type: "TYPE_INTO", target: "Current Address", text: "Khalilabad", clear: true }],
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      ) as unknown as typeof fetch;

      const res = await planWithGemini(p, sampleCtx, { apiKey: "dummy-key", fetchFn: mockFetch });
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.actions).toEqual([
          { type: "TYPE_INTO", target: "Current Address", text: "Khalilabad", clear: true },
        ]);
      }
    }
  });
});

describe("Gemini settings storage & key validation", () => {
  it("saves, loads, validates, and clears API keys locally", async () => {
    await saveGeminiSettings({ apiKey: "dummy-test-key", model: "gemini-2.5-flash" });
    const loaded = await loadGeminiSettings();
    expect(loaded.apiKey).toBe("dummy-test-key");
    expect(loaded.model).toBe("gemini-2.5-flash");

    const okVal = await validateGeminiApiKey(
      "dummy-test-key",
      "gemini-2.5-flash",
      vi.fn(async () => new Response("{}", { status: 200 })) as unknown as typeof fetch
    );
    expect(okVal.valid).toBe(true);

    await clearGeminiApiKey();
    const afterClear = await loadGeminiSettings();
    expect(afterClear.apiKey).toBe("");
  });
});
