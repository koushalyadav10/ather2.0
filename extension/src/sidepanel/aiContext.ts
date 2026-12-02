import type { PreviewResult, SanitizedSnapshot } from "../shared/types";

export class PrivacyContextError extends Error {
  constructor(message: string) {
    super(`[PRIVACY GATEWAY BLOCKED]: ${message}`);
    this.name = "PrivacyContextError";
  }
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
  stats: SanitizedSnapshot["stats"];
  imageBase64: string;
  mimeType: "image/png";
}

const CANARY_RE = /CANARY_[A-Za-z0-9_-]+|TEST_SECRET_[A-Za-z0-9_-]+/i;
const UNMASKED_CRED_RE = /\b(?:password|pwd|secret|token|api[_-]?key)\s*[:=]\s*\S+/i;

/**
 * Validates that a PreviewResult is completely sanitized and fail-closed,
 * then builds the minimal context allowed to be sent to Gemini.
 */
export function buildSanitizedAiContext(preview: PreviewResult): SanitizedAiContext {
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
    if (CANARY_RE.test(field)) {
      throw new PrivacyContextError("Canary token detected in page metadata; external AI request blocked.");
    }
  }

  // Prioritize interactive elements and visible labels, capped at 150 elements
  const prioritized = [
    ...snap.nodes.filter((n) => n.interactive),
    ...snap.nodes.filter((n) => !n.interactive && n.text.length > 0),
  ].slice(0, 150);

  const elements = prioritized.map((n) => {
    if (CANARY_RE.test(n.text) || UNMASKED_CRED_RE.test(n.text)) {
      throw new PrivacyContextError(
        `Unredacted secret or canary detected in element #${n.id}; external AI request blocked.`
      );
    }
    return {
      id: n.id,
      tag: n.tag,
      role: n.role,
      ...(n.inputType ? { inputType: n.inputType } : {}),
      text: n.text,
      interactive: n.interactive,
      sensitive: n.sensitive,
    };
  });

  const imageBase64 = preview.imageDataUrl.slice("data:image/png;base64,".length);

  return {
    page: { ...snap.page },
    viewport: { w: snap.viewport.w, h: snap.viewport.h },
    elements,
    stats: snap.stats,
    imageBase64,
    mimeType: "image/png",
  };
}
