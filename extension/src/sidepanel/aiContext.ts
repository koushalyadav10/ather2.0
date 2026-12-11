import type { PreviewResult, SanitizedSnapshot } from "../shared/types";
import type { PageCapabilityMap } from "../content/webDiscovery";

export class PrivacyContextError extends Error {
  constructor(message: string) {
    super(`[PRIVACY GATEWAY BLOCKED]: ${message}`);
    this.name = "PrivacyContextError";
  }
}

export interface SanitizedCapabilitySummary {
  name: string;
  category: string;
  visibilityState: string;
  enabled: boolean;
}

export interface SanitizedTableSummary {
  caption: string;
  headers: string[];
  rowCount: number;
  hasPagination: boolean;
}

export interface SanitizedAiContext {
  page: { origin: string; path: string; title: string };
  viewport: { w: number; h: number };
  elements: Array<{
    id: number;
    tag: string;
    role: string;
    inputType?: string;
    text: string;
    interactive: boolean;
    sensitive: boolean;
  }>;
  capabilities?: SanitizedCapabilitySummary[];
  tables?: SanitizedTableSummary[];
  stats: SanitizedSnapshot["stats"];
  imageBase64: string;
  mimeType: "image/png";
}

const TRUSTED_CONTEXT_SYM = Symbol("aethera_trusted_sanitized_context");
const MAX_IMAGE_BASE64_CHARS = 2_500_000;
const MAX_ELEMENTS = 150;
const CANARY_RE = /CANARY_[A-Za-z0-9_-]+|TEST_SECRET_[A-Za-z0-9_-]+/i;
const UNMASKED_CRED_RE = /\b(?:password|pwd|secret|token|api[_-]?key)\s*[:=]\s*\S+/i;

export function isTrustedSanitizedContext(ctx: SanitizedAiContext): boolean {
  return Boolean((ctx as unknown as Record<symbol, unknown>)[TRUSTED_CONTEXT_SYM] === true);
}

/**
 * Boundary guard enforced right before any external Gemini request.
 * Blocks untrusted, incomplete, oversized, or canary/credential-tainted contexts.
 */
export function assertSafeSanitizedContext(ctx: SanitizedAiContext): void {
  if (!ctx || typeof ctx !== "object") {
    throw new PrivacyContextError("Missing sanitized context.");
  }
  if (!ctx.stats?.complete) {
    throw new PrivacyContextError("Incomplete DOM scan; external AI request blocked.");
  }
  if (ctx.mimeType !== "image/png" || !ctx.imageBase64 || ctx.imageBase64.length < 16) {
    throw new PrivacyContextError("Invalid or missing sanitized PNG image.");
  }
  if (ctx.imageBase64.length > MAX_IMAGE_BASE64_CHARS) {
    throw new PrivacyContextError(`Sanitized PNG exceeds size limit (${MAX_IMAGE_BASE64_CHARS} chars).`);
  }
  if (!Array.isArray(ctx.elements) || ctx.elements.length > MAX_ELEMENTS) {
    throw new PrivacyContextError(`Context element count exceeds limit (${MAX_ELEMENTS}).`);
  }
  const metaFields = [ctx.page?.origin ?? "", ctx.page?.path ?? "", ctx.page?.title ?? ""];
  for (const field of metaFields) {
    if (CANARY_RE.test(field) || UNMASKED_CRED_RE.test(field)) {
      throw new PrivacyContextError("Sensitive pattern detected in page metadata.");
    }
  }
  for (const el of ctx.elements) {
    if (CANARY_RE.test(el.text) || UNMASKED_CRED_RE.test(el.text)) {
      throw new PrivacyContextError(`Unredacted secret or canary detected in element #${el.id}.`);
    }
  }
  if (ctx.capabilities) {
    for (const cap of ctx.capabilities) {
      if (CANARY_RE.test(cap.name) || UNMASKED_CRED_RE.test(cap.name)) {
        throw new PrivacyContextError("Unredacted secret or canary detected in capability summary.");
      }
    }
  }
}

/**
 * Validates that a PreviewResult is completely sanitized and fail-closed,
 * then builds the minimal context allowed to be sent to Gemini.
 */
export function buildSanitizedAiContext(
  preview: PreviewResult,
  capabilityMap?: PageCapabilityMap | null
): SanitizedAiContext {
  if (!preview.ok || !preview.snapshot) {
    throw new PrivacyContextError(
      preview.detail || "Sanitized preview unavailable; external AI request blocked."
    );
  }
  const snap = preview.snapshot;
  if (!snap.stats.complete) {
    throw new PrivacyContextError(
      "DOM scan was incomplete (hit complexity cap); external AI request blocked (fail closed)."
    );
  }
  if (!preview.imageDataUrl || !preview.imageDataUrl.startsWith("data:image/png;base64,")) {
    throw new PrivacyContextError("Missing valid sanitized PNG image; external AI request blocked.");
  }

  const metaFields = [snap.page.origin, snap.page.path, snap.page.title];
  for (const field of metaFields) {
    if (CANARY_RE.test(field) || UNMASKED_CRED_RE.test(field)) {
      throw new PrivacyContextError("Canary token or credential detected in page metadata; external AI request blocked.");
    }
  }

  // Scan ALL nodes for canaries/credentials before prioritizing
  for (const n of snap.nodes) {
    if (CANARY_RE.test(n.text) || UNMASKED_CRED_RE.test(n.text)) {
      throw new PrivacyContextError(
        `Unredacted secret or canary detected in element #${n.id}; external AI request blocked.`
      );
    }
  }

  // Prioritize interactive elements and visible labels, capped at 150 elements
  const prioritized = [
    ...snap.nodes.filter((n) => n.interactive),
    ...snap.nodes.filter((n) => !n.interactive && n.text.length > 0),
  ].slice(0, MAX_ELEMENTS);

  const elements = prioritized.map((n) => ({
    id: n.id,
    tag: n.tag,
    role: n.role,
    ...(n.inputType ? { inputType: n.inputType } : {}),
    text: n.inputType === "password" ? "[REDACTED_PASSWORD]" : n.text,
    interactive: n.interactive,
    sensitive: n.sensitive,
  }));

  const capabilities = capabilityMap?.capabilities
    ?.slice(0, 40)
    .map((c) => {
      if (CANARY_RE.test(c.name) || UNMASKED_CRED_RE.test(c.name)) {
        throw new PrivacyContextError("Canary or credential detected in capability map.");
      }
      return {
        name: c.name,
        category: c.category,
        visibilityState: c.visibilityState,
        enabled: c.enabled,
      };
    });

  const tables = capabilityMap?.tables
    ?.slice(0, 5)
    .map((t) => {
      if (CANARY_RE.test(t.caption) || UNMASKED_CRED_RE.test(t.caption)) {
        throw new PrivacyContextError("Canary or credential detected in table caption.");
      }
      for (const h of t.headers) {
        if (CANARY_RE.test(h) || UNMASKED_CRED_RE.test(h)) {
          throw new PrivacyContextError("Canary or credential detected in table header.");
        }
      }
      return {
        caption: t.caption,
        headers: t.headers.slice(0, 12),
        rowCount: t.totalRowCount,
        hasPagination: t.hasPagination,
      };
    });

  const imageBase64 = preview.imageDataUrl.slice("data:image/png;base64,".length);
  const out: SanitizedAiContext = {
    page: { ...snap.page },
    viewport: { w: snap.viewport.w, h: snap.viewport.h },
    elements,
    ...(capabilities && capabilities.length > 0 ? { capabilities } : {}),
    ...(tables && tables.length > 0 ? { tables } : {}),
    stats: snap.stats,
    imageBase64,
    mimeType: "image/png",
  };
  Object.defineProperty(out, TRUSTED_CONTEXT_SYM, { value: true, enumerable: false });
  assertSafeSanitizedContext(out);
  return out;
}
