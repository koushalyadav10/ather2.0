import type { Action } from "../shared/types";
import { assertSafeSanitizedContext, type SanitizedAiContext } from "./aiContext";
import { DEFAULT_GEMINI_MODEL } from "./settingsStorage";

export type AiIntent =
  | "FORM_FILL"
  | "CLICK"
  | "SCROLL"
  | "READ_INFO"
  | "SEARCH"
  | "AMBIGUOUS"
  | "UNSUPPORTED";

const ALLOWED_INTENTS = new Set<AiIntent>([
  "FORM_FILL",
  "CLICK",
  "SCROLL",
  "READ_INFO",
  "SEARCH",
  "AMBIGUOUS",
  "UNSUPPORTED",
]);

export type AiErrorCode =
  | "MISSING_KEY"
  | "INVALID_KEY"
  | "RATE_LIMIT"
  | "TIMEOUT"
  | "NETWORK_ERROR"
  | "INVALID_RESPONSE"
  | "CANCELLED";

export interface ValidatedAiPlan {
  ok: true;
  intent: AiIntent;
  summary: string;
  clarificationQuestion?: string;
  actions: Action[];
  needsApproval: boolean;
  approvalReasons: string[];
  model: string;
}

export interface FailedAiPlan {
  ok: false;
  errorCode: AiErrorCode;
  error: string;
  fallbackRecommended: boolean;
}

export type AiPlanResult = ValidatedAiPlan | FailedAiPlan;

export function isConsequentialAction(action: Action): { consequential: boolean; reason: string } {
  if (action.type === "TAB_CLOSE") {
    return { consequential: true, reason: "Closing the current tab may discard unsaved work" };
  }
  if (action.type === "PRESS" && action.key === "Enter") {
    return { consequential: true, reason: "Pressing Enter may submit the active form" };
  }
  if (action.type === "CLICK_TARGET") {
    const t = action.target.toLowerCase();
    if (/\b(submit|login|sign\s*in|buy|purchase|delete|confirm|acknowledge|pay|remove|register|apply|checkout)\b/i.test(t)) {
      return { consequential: true, reason: `Clicking "${action.target}" may submit or mutate data` };
    }
  }
  if (action.type === "TYPE_INTO") {
    const t = action.target.toLowerCase();
    if (/\b(password|passwd|pwd|cvv|cvc|pin|otp|secret)\b/i.test(t)) {
      return { consequential: true, reason: `Typing into sensitive field "${action.target}"` };
    }
  }
  return { consequential: false, reason: "" };
}

function stripJsonFences(raw: string): string {
  const trimmed = raw.trim();
  const fence = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fence ? fence[1].trim() : trimmed;
}

function normalizeAndValidateAction(item: unknown): Action {
  if (!item || typeof item !== "object") {
    throw new Error("Action entry must be a JSON object");
  }
  const a = item as Record<string, unknown>;
  const type = String(a.type ?? "").toUpperCase();

  switch (type) {
    case "CLICK": {
      if (
        typeof a.x !== "number" ||
        typeof a.y !== "number" ||
        !Number.isFinite(a.x) ||
        !Number.isFinite(a.y) ||
        a.x < 0 ||
        a.y < 0
      ) {
        throw new Error("CLICK requires finite non-negative numeric x and y");
      }
      return { type: "CLICK", x: Math.round(a.x), y: Math.round(a.y) };
    }
    case "TYPE": {
      const text = a.text ?? a.value;
      if (typeof text !== "string") throw new Error("TYPE requires string text");
      const out: Action = { type: "TYPE", text };
      if (typeof a.x === "number" && typeof a.y === "number") {
        out.x = Math.round(a.x);
        out.y = Math.round(a.y);
      }
      return out;
    }
    case "TYPE_INTO": {
      const target = a.target ?? a.field;
      const text = a.text ?? a.value;
      if (typeof target !== "string" || !target.trim()) {
        throw new Error("TYPE_INTO requires non-empty target/field");
      }
      if (typeof text !== "string") {
        throw new Error("TYPE_INTO requires string text/value");
      }
      return {
        type: "TYPE_INTO",
        target: target.trim(),
        text,
        clear: typeof a.clear === "boolean" ? a.clear : true,
      };
    }
    case "CLICK_TARGET": {
      const target = a.target ?? a.field;
      if (typeof target !== "string" || !target.trim()) {
        throw new Error("CLICK_TARGET requires non-empty target/field");
      }
      return { type: "CLICK_TARGET", target: target.trim() };
    }
    case "SCROLL": {
      const dy = a.dy;
      if (typeof dy !== "number" || !Number.isFinite(dy)) {
        throw new Error("SCROLL requires finite numeric dy");
      }
      const out: Action = { type: "SCROLL", dy: Math.round(dy) };
      if (typeof a.dx === "number" && Number.isFinite(a.dx)) out.dx = Math.round(a.dx);
      return out;
    }
    case "PRESS": {
      if (typeof a.key !== "string" || !a.key.trim()) {
        throw new Error("PRESS requires non-empty key");
      }
      return { type: "PRESS", key: a.key.trim() };
    }
    default:
      throw new Error(`Unsupported or disallowed action type: "${type || "unknown"}"`);
  }
}

export function validateAndNormalizeAiPlan(
  rawTextOrObj: string | Record<string, unknown>,
  model: string = DEFAULT_GEMINI_MODEL
): ValidatedAiPlan {
  let parsed: unknown;
  if (typeof rawTextOrObj === "string") {
    const cleaned = stripJsonFences(rawTextOrObj);
    try {
      parsed = JSON.parse(cleaned);
    } catch (err) {
      throw new Error(`Gemini returned malformed JSON: ${(err as Error).message}`);
    }
  } else {
    parsed = rawTextOrObj;
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("AI plan must be a JSON object");
  }
  const obj = parsed as Record<string, unknown>;
  const rawIntent = String(obj.intent ?? "").toUpperCase() as AiIntent;
  if (!ALLOWED_INTENTS.has(rawIntent)) {
    throw new Error(`Invalid intent: "${String(obj.intent)}"`);
  }

  const summary = typeof obj.summary === "string" ? obj.summary.trim() : "";
  const clarificationQuestion =
    typeof obj.clarificationQuestion === "string" && obj.clarificationQuestion.trim()
      ? obj.clarificationQuestion.trim()
      : undefined;

  const rawActions = Array.isArray(obj.actions) ? obj.actions : [];
  if (!Array.isArray(obj.actions)) {
    throw new Error("AI plan missing actions array");
  }
  if (rawActions.length > 15) {
    throw new Error(`AI plan exceeds maximum allowed action count (15, got ${rawActions.length})`);
  }

  // Ambiguous/unsupported intents must never execute actions; READ_INFO may only scroll if requested
  let actions: Action[] = [];
  if (rawIntent === "READ_INFO") {
    actions = rawActions
      .map(normalizeAndValidateAction)
      .filter((a): a is Extract<Action, { type: "SCROLL" }> => a.type === "SCROLL");
  } else if (rawIntent !== "AMBIGUOUS" && rawIntent !== "UNSUPPORTED") {
    actions = rawActions.map(normalizeAndValidateAction);
  }

  const approvalReasons: string[] = [];
  for (const a of actions) {
    const check = isConsequentialAction(a);
    if (check.consequential) approvalReasons.push(check.reason);
  }
  if (obj.requiresConfirmation === true && actions.length > 0 && approvalReasons.length === 0) {
    approvalReasons.push("AI flagged this plan as consequential");
  }

  return {
    ok: true,
    intent: rawIntent,
    summary,
    clarificationQuestion,
    actions,
    needsApproval: approvalReasons.length > 0,
    approvalReasons,
    model,
  };
}

function buildSystemPrompt(instruction: string, ctx: SanitizedAiContext): string {
  return [
    "You are AETHERA, a privacy-first browser automation planner.",
    "You ONLY receive a sanitized screenshot (faces blurred, PII blacked out) and redacted DOM elements.",
    "Convert the user's natural-language instruction into a STRICT JSON action plan.",
    "",
    "ALLOWED INTENTS: FORM_FILL, CLICK, SCROLL, READ_INFO, SEARCH, AMBIGUOUS, UNSUPPORTED.",
    "ALLOWED ACTION TYPES ONLY:",
    '- { "type": "TYPE_INTO", "target": "<exact visible element label/placeholder from elements list>", "text": "<value to type>", "clear": true }',
    '- { "type": "CLICK_TARGET", "target": "<exact visible button/link/label/checkbox/radio text from elements list>" }',
    '- { "type": "SCROLL", "dy": <pixels, e.g. 500 down or -500 up> }',
    '- { "type": "PRESS", "key": "Enter" }',
    '- { "type": "CLICK", "x": <int>, "y": <int> }',
    '- { "type": "TYPE", "text": "<string>" }',
    "",
    "STRICT RULES:",
    "1. NEVER emit NAVIGATE, EVAL, JavaScript, or any action outside the 6 allowed types.",
    "2. Match targets ONLY against the provided DOM elements (use exact label text like 'First Name', 'Last Name', 'Current Address', 'Male', 'Sports', 'Reading').",
    "3. If the user asks a question or asks what fields/information are visible (e.g. 'Tell me what fields are visible', 'Scroll down and tell me...'), if scrolling is requested include SCROLL, or use intent READ_INFO with actions: [] and list the visible fields clearly in 'summary'.",
    "4. If a requested field is ambiguous or missing from the page, use intent AMBIGUOUS, actions: [], and set 'clarificationQuestion'.",
    "5. Do NOT submit forms (do not click Submit / press Enter) unless explicitly requested by the user. If the user asks to click Submit/Confirm/Pay/Delete, emit the CLICK_TARGET and set requiresConfirmation: true.",
    "6. Understand English, Hindi (Devanagari & Romanized), and Hinglish (including spoken voice transcripts). Examples:",
    '   - "Mera first name Koushal likho." -> intent: FORM_FILL, [{ "type": "TYPE_INTO", "target": "First Name", "text": "Koushal", "clear": true }]',
    '   - "Address Khalilabad kar do." -> intent: FORM_FILL, [{ "type": "TYPE_INTO", "target": "Current Address", "text": "Khalilabad", "clear": true }]',
    '   - "Male select karo." -> intent: CLICK, [{ "type": "CLICK_TARGET", "target": "Male" }]',
    '   - "Sports aur Reading choose karo." -> intent: CLICK, [{ "type": "CLICK_TARGET", "target": "Sports" }, { "type": "CLICK_TARGET", "target": "Reading" }]',
    '   - "Thoda neeche scroll karo." or "scroll down little bit" -> intent: SCROLL, [{ "type": "SCROLL", "dy": 250 }]',
    '   - "name Koushal Kumar Yadav" -> if First Name & Last Name exist (no Middle Name), split automatically: First Name="Koushal", Last Name="Kumar Yadav" (or Middle Name="Kumar" if Middle Name exists).',
    '   - "Submit button par click karo." -> intent: CLICK, requiresConfirmation: true, [{ "type": "CLICK_TARGET", "target": "Submit" }]',
    "7. Return ONLY valid JSON with keys: intent, summary, clarificationQuestion (optional), requiresConfirmation (boolean), actions (array).",
    "",
    `PAGE: origin=${ctx.page.origin} path=${ctx.page.path} title=${ctx.page.title} viewport=${ctx.viewport.w}x${ctx.viewport.h}`,
    `DOM ELEMENTS (${ctx.elements.length}):`,
    JSON.stringify(ctx.elements),
    ...(ctx.capabilities?.length
      ? [`DISCOVERED CAPABILITIES (${ctx.capabilities.length}):`, JSON.stringify(ctx.capabilities)]
      : []),
    ...(ctx.tables?.length
      ? [`STRUCTURED TABLES (${ctx.tables.length}):`, JSON.stringify(ctx.tables)]
      : []),
    "",
    `USER INSTRUCTION: ${instruction}`,
  ].join("\n");
}

export interface PlanWithGeminiOptions {
  apiKey: string;
  model?: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
}

async function resolveAvailableFlashModel(
  apiKey: string,
  fetchFn: typeof fetch,
  signal: AbortSignal
): Promise<string | null> {
  try {
    const resp = await fetchFn(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`,
      { method: "GET", signal }
    );
    if (!resp.ok) return null;
    const data = (await resp.json()) as {
      models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
    };
    const candidates = (data.models ?? [])
      .filter((m) => m.name && m.supportedGenerationMethods?.includes("generateContent"))
      .map((m) => m.name!.replace(/^models\//, ""));
    const preferred = [
      "gemini-3.8-flash",
      "gemini-3.0-flash",
      "gemini-2.5-flash",
      "gemini-2.0-flash",
      "gemini-2.0-flash-lite",
      "gemini-1.5-flash",
      "gemini-2.5-pro",
    ];
    for (const p of preferred) {
      if (candidates.includes(p)) return p;
    }
    return candidates.find((c) => c.includes("flash") && c.startsWith("gemini-")) ??
      candidates.find((c) => c.startsWith("gemini-")) ??
      null;
  } catch {
    return null;
  }
}

export async function planWithGemini(
  instruction: string,
  context: SanitizedAiContext,
  opts: PlanWithGeminiOptions
): Promise<AiPlanResult> {
  assertSafeSanitizedContext(context);
  const apiKey = opts.apiKey.trim();
  if (!apiKey) {
    return {
      ok: false,
      errorCode: "MISSING_KEY",
      error: "Gemini API key is not configured.",
      fallbackRecommended: true,
    };
  }

  let model = (opts.model || DEFAULT_GEMINI_MODEL).trim();
  const fetchFn = opts.fetchFn ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 25_000;

  const ctrl = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => ctrl.abort();
  opts.signal?.addEventListener("abort", onExternalAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, timeoutMs);

  try {
    const callGenerate = (m: string) =>
      fetchFn(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [
              {
                role: "user",
                parts: [
                  { text: buildSystemPrompt(instruction, context) },
                  {
                    inline_data: {
                      mime_type: context.mimeType,
                      data: context.imageBase64,
                    },
                  },
                ],
              },
            ],
            generationConfig: {
              temperature: 0.1,
              responseMimeType: "application/json",
            },
          }),
          signal: ctrl.signal,
        }
      );

    let resp = await callGenerate(model);

    // If selected model returned 404, auto-discover an available generateContent model and retry once
    if (resp.status === 404) {
      const discovered = await resolveAvailableFlashModel(apiKey, fetchFn, ctrl.signal);
      if (discovered && discovered !== model) {
        model = discovered;
        resp = await callGenerate(model);
      }
    } else if (resp.status >= 500 && resp.status <= 503 && !ctrl.signal.aborted) {
      await new Promise((r) => setTimeout(r, 350));
      if (!ctrl.signal.aborted) {
        resp = await callGenerate(model);
      }
    }

    if (resp.status === 400 || resp.status === 401 || resp.status === 403) {
      const errBody = (await resp.json().catch(() => ({}))) as { error?: { message?: string } };
      const detail = errBody?.error?.message ? `: ${errBody.error.message}` : "";
      return {
        ok: false,
        errorCode: "INVALID_KEY",
        error: `Gemini API rejected request (HTTP ${resp.status})${detail}`,
        fallbackRecommended: true,
      };
    }
    if (resp.status === 429) {
      return {
        ok: false,
        errorCode: "RATE_LIMIT",
        error: "Gemini API rate limit exceeded (HTTP 429). Using local fallback.",
        fallbackRecommended: true,
      };
    }
    if (!resp.ok) {
      const errBody = (await resp.json().catch(() => ({}))) as { error?: { message?: string } };
      const detail = errBody?.error?.message ? ` (${errBody.error.message})` : "";
      return {
        ok: false,
        errorCode: "NETWORK_ERROR",
        error: `Gemini API failed with HTTP ${resp.status}${detail}.`,
        fallbackRecommended: true,
      };
    }

    const data = (await resp.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) {
      return {
        ok: false,
        errorCode: "INVALID_RESPONSE",
        error: "Gemini returned an empty response.",
        fallbackRecommended: true,
      };
    }

    try {
      return validateAndNormalizeAiPlan(rawText, model);
    } catch (valErr) {
      return {
        ok: false,
        errorCode: "INVALID_RESPONSE",
        error: (valErr as Error).message,
        fallbackRecommended: false,
      };
    }
  } catch (err) {
    if ((err as Error).name === "AbortError") {
      if (timedOut) {
        return {
          ok: false,
          errorCode: "TIMEOUT",
          error: `Gemini request timed out after ${timeoutMs}ms.`,
          fallbackRecommended: true,
        };
      }
      return {
        ok: false,
        errorCode: "CANCELLED",
        error: "AI request cancelled by user.",
        fallbackRecommended: false,
      };
    }
    return {
      ok: false,
      errorCode: "NETWORK_ERROR",
      error: `Network failure contacting Gemini: ${(err as Error).message}`,
      fallbackRecommended: true,
    };
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onExternalAbort);
  }
}
