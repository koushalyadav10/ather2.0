export const cleanVal = (s: string): string =>
  s
    .trim()
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, "")
    .trim();

export const cleanField = (s: string): string =>
  cleanVal(s)
    .replace(/^(?:my|the|a|an|mera|meri|mere|apna|apni)\s+/i, "")
    .replace(/\s+(?:par|pe|ko|me|mai|mein)$/i, "")
    .replace(/\s+(?:button|tab|link|page|field|box|input|option|dropdown|बटन)$/i, "")
    .trim();

export function splitMultiTargets(raw: string): string[] {
  return raw
    .split(/\s*(?:,|\band\b|\baur\b)\s*/i)
    .map(cleanField)
    .filter(Boolean);
}

/**
 * Strips conversational greeting/intro fillers at the start of an utterance
 * without altering user-provided names, email addresses, or URLs.
 */
export function normalizeCommandText(text: string): string {
  return text
    .trim()
    .replace(/^(?:hi+|hello+|hey|ok(?:ay)?|suno|sunno|bhai|please|plz)\b[\s,.!]*/i, "")
    .replace(/^(?:(?:so|now|okay\s+now)\s+)+(?:now\s+)?/i, "")
    .replace(/^(?:and|aur|then|phir|fir|do)\s+/i, "")
    .replace(/^(mobile|email|name|address|gender|subject|subjects)\s+\1\b/i, "$1")
    .replace(/^(?:please\s+)?(?:update|rewrite|just\s+write)\s+(?=(?:my|the|first|last|name|email|mobile|registration|subject|address|hobbies|gender)\b)/i, "")
    .replace(
      /^(?:tumhara|tumhra|aapka)\s+(?:kaam|kama|work)\s+(?:hai|h)\s+(?:form\s+)?(?:fill|fil)\s+(?:krna|karna)\s*(?:form\s+ko)?[\s,.!]*/i,
      ""
    )
    .replace(/^(?:aur\s+aage\s+(?:badho|bahna|bado)|chalo\s+shuru\s+kro)[\s,.!]*/i, "")
    .trim();
}

export function normalizeClause(raw: string): string {
  return raw.trim().replace(/[.!?।]+$/, "").trim();
}

export function normalizeSpokenEmail(raw: string): string {
  let s = raw
    .trim()
    .replace(/\s*\bat\s+the\s+rate\s*(?:of\s+)?/gi, "@")
    .replace(/\s*\bdot\s+/gi, ".")
    .replace(/\s*\bunderscore\s+/gi, "_")
    .replace(/\s*\bdash\s+/gi, "-");
  if (!s.includes("@")) {
    s = s.replace(/\s+\bat\s+(?=[a-z0-9.-]+\.[a-z]{2,})/i, "@");
  }
  return s.replace(/\s+/g, "").toLowerCase();
}

export function normalizeSpokenMobile(raw: string): string {
  return raw.trim().replace(/(?<=\d)[\s-]+(?=\d)/g, "");
}
