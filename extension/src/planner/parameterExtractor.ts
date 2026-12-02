import type { Action } from "../shared/types";
import {
  cleanField,
  cleanVal,
  normalizeSpokenEmail,
  normalizeSpokenMobile,
} from "./commandNormalizer";
import {
  FIELD_ALIASES,
  KNOWN_SITES,
  KNOWN_TEXT_FIELD_KEYS,
} from "./commandRegistry";

export const normalizeFieldAlias = (s: string): string => {
  const cleaned = cleanField(s);
  return FIELD_ALIASES[cleaned.toLowerCase()] ?? cleaned;
};

export function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp: number[] = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const tmp = dp[j];
      dp[j] = a[i - 1] === b[j - 1] ? prev : 1 + Math.min(prev, dp[j], dp[j - 1]);
      prev = tmp;
    }
  }
  return dp[n];
}

export function fuzzyMatchField(phrase: string): string | null {
  const cleaned = cleanField(phrase).toLowerCase();
  if (!cleaned) return null;
  if (FIELD_ALIASES[cleaned]) return FIELD_ALIASES[cleaned];
  if (cleaned === "state" || cleaned === "city") return cleaned;

  const words = cleaned.split(/\s+/).length;
  let bestKey: string | null = null;
  let bestDist = Infinity;

  for (const key of KNOWN_TEXT_FIELD_KEYS) {
    if (key.split(/\s+/).length !== words) continue;
    const maxDist = key.length >= 6 ? 2 : key.length >= 4 ? 1 : 0;
    if (maxDist === 0) continue;
    const dist = levenshtein(cleaned, key);
    if (dist <= maxDist && dist < bestDist) {
      bestDist = dist;
      bestKey = key;
    }
  }
  return bestKey ? FIELD_ALIASES[bestKey] : null;
}

const BLOCKED_SCHEME_RE = /^(?:javascript|data|vbscript|file|chrome|chrome-extension|edge|about):/i;

export function validateSafeUrl(rawTarget: string): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = cleanVal(rawTarget);
  if (!trimmed) return { ok: false, error: "Empty URL target." };

  if (BLOCKED_SCHEME_RE.test(trimmed)) {
    return { ok: false, error: `Blocked unsafe URL scheme: "${trimmed}"` };
  }

  const lower = trimmed.toLowerCase();
  if (KNOWN_SITES[lower]) {
    return { ok: true, url: KNOWN_SITES[lower] };
  }

  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withProto);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { ok: false, error: `Unsupported URL protocol: ${parsed.protocol}` };
    }
    if (!parsed.hostname.includes(".") && parsed.hostname !== "localhost") {
      return { ok: false, error: `Unknown site or invalid host: "${trimmed}"` };
    }
    return { ok: true, url: parsed.toString() };
  } catch {
    return { ok: false, error: `Invalid URL: "${trimmed}"` };
  }
}

export function buildFieldFillActions(target: string, value: string, clear = true): Action[] {
  let val = cleanVal(value);
  if (target === "email") {
    val = normalizeSpokenEmail(val);
  } else if (
    target === "mobile" ||
    target === "registration" ||
    target === "roll" ||
    target === "enrollment" ||
    target === "pin"
  ) {
    val = normalizeSpokenMobile(val);
  } else if (target === "name") {
    const parts = val.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return [
        { type: "TYPE_INTO", target: "first name", text: parts[0], clear },
        { type: "TYPE_INTO", target: "last name", text: parts.slice(1).join(" "), clear },
      ];
    }
  }
  return [{ type: "TYPE_INTO", target, text: val, clear }];
}
