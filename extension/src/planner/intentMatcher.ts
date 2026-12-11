import type { Action } from "../shared/types";
import {
  cleanField,
  cleanVal,
  normalizeClause,
  normalizeCommandText,
  splitMultiTargets,
} from "./commandNormalizer";
import {
  FIELD_ALIASES,
  KNOWN_FIELD_RE_PART,
  KNOWN_SITES,
  KNOWN_TEXT_FIELD_KEYS,
  type OfflineIntentId,
} from "./commandRegistry";
import { extractDurationSeconds } from "./durationExtractor";
import {
  buildFieldFillActions,
  fuzzyMatchField,
  normalizeFieldAlias,
  validateSafeUrl,
} from "./parameterExtractor";

export interface IntentIR {
  intent: string;
  target: string;
  direction?: "forward" | "backward";
  durationSeconds?: number;
  state?: "enabled" | "disabled" | "toggle";
  value?: number | string;
  operation?: string;
  confidence: number;
  requiresApproval: boolean;
  verificationCondition: string;
}

export type MatchedClauseResult =
  | {
      ok: true;
      intent: OfflineIntentId;
      actions: Action[];
      readInfo?: boolean;
      control?: "STOP" | "REPEAT";
      ir?: IntentIR;
    }
  | { ok: false; error: string };

function isDiscoveryCommand(c: string): boolean {
  if (/^(?:fill\s+(?:the\s+)?form|form\s+fill\s*(?:kro|karo|karna\s+hai)?)$/i.test(c)) {
    return true;
  }
  const normalized = c.replace(/-/g, " ");
  const hasDiscoveryVerb =
    /\b(?:discover|inspect|check|list|show|tell|explain|summarize|find|batao|bataye|bataiye|dikhao|dekho|dhoondo|dhundo|kya\s+kya|what\s+can\s+i\s+do|kar\s+(?:sakte|sakta|sakti))\b/i.test(
      normalized
    );
  const hasCapabilityNoun =
    /\b(?:controls?|capabilit(?:y|ies)|options?|actions?|buttons?|fields?|inputs?|menus?|elements?|hidden|collapsed|available|visible|page|webpage|website|asking|information)\b/i.test(
      normalized
    );
  if (hasDiscoveryVerb && hasCapabilityNoun) return true;
  if (/\b(?:what\s+can\s+i\s+do|kya\s+kya\s+kar\s+(?:sakte|sakta|sakti))\b/i.test(normalized)) return true;
  if (/\b(?:hidden|collapsed)\s+(?:controls?|menus?|options?|buttons?)\b/i.test(normalized) && !/\b(?:open|expand|kholo)\b/i.test(normalized)) {
    return true;
  }
  return false;
}

const NO_SPLIT_PREV = new Set([
  "in", "into", "on", "and", "aur", "then", "phir", "fir",
  "my", "the", "a", "an", "mera", "meri", "mere", "apna", "apni",
  "first", "last", "second", "seconde", "full", "current", "permanent", "user", "birth",
  "fill", "enter", "type", "write", "likho", "likh", "put", "set", "select", "choose", "pick", "chuno",
  "search", "find", "click", "open", "tell", "show", "check", "remove", "clear", "erase", "hatao",
]);

export function splitCompoundCommand(text: string): string[] {
  const cleanedInput = normalizeCommandText(text);
  const candidate = normalizeClause(cleanedInput || text);
  if (candidate && isDiscoveryCommand(candidate) && !/(?:;|\b(?:scroll|open|click|navigate|and\s+then|then|phir|fir)\b)/i.test(candidate)) {
    return [candidate];
  }
  const rawParts = (cleanedInput || text)
    .split(/\s*(?:;|\band then\b|\bthen\b|\bphir\b|\bfir\b|\bkarke\b(?!\s+(?:batao|bataye|bataiye|dikhao))|\bkrke\b(?!\s+(?:batao|bataye|bataiye|dikhao)))\s*/i)
    .map((p) => p.trim())
    .filter(Boolean);

  // Only split "in full mode / full screen" when it follows an explicit nth-result play command
  // (e.g. "play second song in full mode"), NEVER inside "current video full screen mein chalao".
  const followUpSplitRe =
    /\s+(?=(?:(?:please|plz)\s+)?(?:play\s+(?:the\s+)?(?:first|1st|second|2nd|third|3rd|fourth|4th|fifth|5th|latest|next)\s+(?:one|song|video|result)|(?<!\bplay\s|\bplease\s|\bplz\s|\bmessage\s|\bopen\s|\bselect\s)(?:first|1st|second|2nd|third|3rd|fourth|4th|fifth|5th|latest)\s+one\b|(?:first|1st|second|2nd|third|3rd|fourth|4th|fifth|5th)\s+(?:song|video|result)\s+play\b|(?:please|plz)\s+(?:first|1st|second|2nd|third|3rd|fourth|4th|fifth|5th)\b|(?<!\b(?:current|this|the|active)\s+video\s+|\bvideo\s+(?:ko\s+)?|\bmake\s+it\s+|\bturn\s+on\s+)in\s+(?:full?y?\s*mode|full\s*mood(?:\s*screen)?|ful\s*mode|full\s*screen|ful\s*screen|fullscreen)\b|(?<=\bchat\s)(?:type|write|likho|send)\b))/i;

  const splitClauseRe = new RegExp(
    `(?:\\s*,\\s*|\\s+(?:and|aur)\\s+)(?=(?:(?:fill|enter|type|write|likho|likh|put|set|click|select|choose|check|tick|open|scroll|press|search|find|go|close|stop|repeat|play|make|turn|reduce|increase|tell me|show me|batao|fullscreen|full\\s*screen|theater|speed|rewind|forward|skip|discover|inspect)\\b|.+?\\b(?:search|chat)\\b|(?:(?:my|the|mera|meri|mere)\\s+)?(?:${KNOWN_FIELD_RE_PART})\\b))`,
    "i"
  );
  const boundaryFieldRe = new RegExp(
    `\\b(?:(?:my|the|mera|meri|mere)\\s+)?(${KNOWN_FIELD_RE_PART})\\b(?:\\s+(?:is|as|to|=|:))?(?=\\s|$)`,
    "gi"
  );

  const splitImplicitFields = (seg: string): string[] => {
    if (
      /^(?:please\s+)?(?:remove|clear|erase|cut|cancel|reset|hatao)\b/i.test(seg) ||
      /\bsearch(?:\s+(?:kro|karo|kar\s*do))?$/i.test(seg) ||
      /^(?:close|band)\s+(?:the\s+)?(?:search\s+)?(?:box|drawer|popup|dropdown|menu|panel|modal)\b/i.test(seg)
    ) {
      return [seg];
    }
    const out: string[] = [];
    let lastIdx = 0;
    boundaryFieldRe.lastIndex = 0;
    let bm: RegExpExecArray | null;
    while ((bm = boundaryFieldRe.exec(seg)) !== null) {
      const idx = bm.index;
      if (idx === 0) continue;
      const before = seg.slice(lastIdx, idx).trim();
      const prevWord = before.split(/\s+/).pop()?.toLowerCase() ?? "";
      if (!before || NO_SPLIT_PREV.has(prevWord)) continue;
      // Avoid splitting repeated STT words like "mobile mobile number"
      const nextWord = seg.slice(idx).trim().split(/\s+/)[0]?.toLowerCase() ?? "";
      if (prevWord === nextWord) continue;
      out.push(before);
      lastIdx = idx;
    }
    const tail = seg.slice(lastIdx).trim();
    if (tail) out.push(tail);
    return out.length > 0 ? out : [seg];
  };

  const parts: string[] = [];
  for (const part of rawParts) {
    const sub = part.split(splitClauseRe);
    for (const s of sub) {
      for (const f of s.split(followUpSplitRe)) {
        const trimmed = f.trim();
        if (!trimmed) continue;
        for (const piece of splitImplicitFields(trimmed)) {
          const p = piece.trim();
          if (!p) continue;
          if (/^open\s+(?:the\s+)?chat$/i.test(p) && parts.some((prev) => /\bwhatsapp\b/i.test(prev))) {
            continue; // redundant after "search <contact> in WhatsApp"
          }
          parts.push(p);
        }
      }
    }
  }
  return parts;
}

const EMOJI_MAP: Record<string, string> = {
  laugh: "😂",
  laughing: "😂",
  haha: "😂",
  lol: "😂",
  smile: "😊",
  smiley: "😊",
  happy: "😄",
  love: "❤️",
  loving: "😍",
  heart: "❤️",
  sad: "😢",
  cry: "😭",
  crying: "😭",
  angry: "😡",
  mad: "😡",
  "thumbs up": "👍",
  like: "👍",
  ok: "👌",
  fire: "🔥",
  clap: "👏",
  namaste: "🙏",
  pray: "🙏",
  please: "🙏",
  cool: "😎",
  wink: "😉",
  kiss: "😘",
  party: "🥳",
  celebrate: "🎉",
  sorry: "😔",
};

function resolveEmojiFromText(text: string): string | null {
  const low = text.toLowerCase();
  for (const key of Object.keys(EMOJI_MAP).sort((a, b) => b.length - a.length)) {
    if (new RegExp(`\\b${key}\\b`, "i").test(low)) {
      return EMOJI_MAP[key];
    }
  }
  return null;
}

const ORDINAL_MAP: Record<string, number> = {
  first: 1, "1st": 1, "1": 1, one: 1, pehla: 1, pahla: 1,
  second: 2, "2nd": 2, "2": 2, two: 2, doosra: 2, dusra: 2,
  third: 3, "3rd": 3, "3": 3, three: 3, teesra: 3, tisra: 3,
  fourth: 4, "4th": 4, "4": 4, four: 4, chautha: 4,
  fifth: 5, "5th": 5, "5": 5, five: 5, panchwa: 5,
  sixth: 6, "6th": 6, "6": 6, six: 6,
  seventh: 7, "7th": 7, "7": 7, seven: 7,
  eighth: 8, "8th": 8, "8": 8, eight: 8,
  ninth: 9, "9th": 9, "9": 9, nine: 9,
  tenth: 10, "10th": 10, "10": 10, ten: 10,
};

function parseTabOrdinal(token: string): number | null {
  const low = token.toLowerCase().trim();
  if (ORDINAL_MAP[low]) return ORDINAL_MAP[low];
  const m = low.match(/^(\d+)(?:st|nd|rd|th)?$/);
  if (m) {
    const n = parseInt(m[1], 10);
    return n >= 1 && n <= 30 ? n : null;
  }
  return null;
}

export function matchSingleIntent(raw: string): MatchedClauseResult | null {
  const c = normalizeClause(raw);
  if (!c) return null;
  let m: RegExpMatchArray | null;

  // 0) Control intents: Stop & Repeat
  if (
    /^(?:stop(?:\s+automation|\s+listening)?|cancel\s+automation|automation\s+band\s*(?:kro|karo)|ruk\s*jao|band\s*(?:kro|karo))$/i.test(
      c
    )
  ) {
    return { ok: true, intent: "CONTROL_STOP", actions: [], control: "STOP" };
  }
  if (
    /^(?:repeat(?:\s+(?:the\s+)?(?:last|previous)\s+command)?|run\s+last\s+command|dobara\s*(?:kro|karo)|phir\s+se\s*(?:kro|karo))$/i.test(
      c
    )
  ) {
    return { ok: true, intent: "CONTROL_REPEAT", actions: [], control: "REPEAT" };
  }

  // 1) Read / inspect page fields & capability discovery
  if (isDiscoveryCommand(c)) {
    return {
      ok: true,
      intent: "READ_INFO",
      actions: [],
      readInfo: true,
      ir: {
        intent: "DISCOVER_CAPABILITIES",
        target: "page",
        operation: "summarize_available_capabilities",
        confidence: 0.95,
        requiresApproval: false,
        verificationCondition: "capability_map_returned",
      },
    };
  }

  // 2) Tab management & browser history
  if (/^(?:refresh|reload)(?:\s+(?:the\s+)?(?:tab|page|[a-z0-9.-]+))?$/i.test(c)) {
    return { ok: true, intent: "TAB_NEW", actions: [{ type: "TAB_RELOAD" }] };
  }
  if (
    /^(?:open\s+(?:a\s+)?new\s+tab|new\s+tab|naya\s+tab\s*(?:kholo|open\s*(?:kro|karo)?)?)$/i.test(c)
  ) {
    return { ok: true, intent: "TAB_NEW", actions: [{ type: "TAB_NEW" }] };
  }
  if (
    /^(?:close|band\s*(?:kro|karo)?)\s+(?:the\s+)?whatsapp(?:\s+(?:tab|app|web))?$/i.test(c) ||
    /^whatsapp\s+(?:tab\s+)?band\s*(?:kro|karo)?$/i.test(c)
  ) {
    return { ok: true, intent: "TAB_CLOSE", actions: [{ type: "TAB_CLOSE_BY_QUERY", query: "whatsapp" }] };
  }
  if (
    /^whatsapp\s+(?:tab|tap|type)\s+(?:open|kholo)\s*(?:kro|karo)?$/i.test(c) ||
    /^(?:go\s+back\s+to|switch\s+to)\s+whatsapp(?:\s+(?:tab|app))?$/i.test(c)
  ) {
    return { ok: true, intent: "TAB_NEW", actions: [{ type: "TAB_SWITCH_BY_QUERY", query: "whatsapp" }] };
  }
  if (
    /^(?:close\s+(?:(?:the\s+)?(?:this|current)|the)?\s*tab|(?:this|current|ye|yeh)\s+tab\s+band\s*(?:kro|karo)|tab\s+band\s*(?:kro|karo))$/i.test(
      c
    )
  ) {
    return { ok: true, intent: "TAB_CLOSE", actions: [{ type: "TAB_CLOSE" }] };
  }
  if (
    (m = c.match(/^(?:open|switch\s+to|go\s+to)\s+(?:the\s+)?(?:chrome\s+|browser\s+)?([a-z0-9]+)\s+tab$/i)) ||
    (m = c.match(/^(?:open|switch\s+to|go\s+to)\s+tab\s+(?:number\s+)?([a-z0-9]+)$/i)) ||
    (m = c.match(/^([a-z0-9]+)\s+tab\s+(?:open|kholo|switch)\s*(?:kro|karo)?$/i))
  ) {
    const idx = parseTabOrdinal(m[1]);
    if (idx !== null) {
      return { ok: true, intent: "TAB_NEW", actions: [{ type: "TAB_SWITCH", index: idx }] };
    }
  }
  if (/^(?:next|agla)\s+tab(?:\s+(?:open|switch|par\s+jao)\s*(?:kro|karo)?)?$/i.test(c)) {
    return { ok: true, intent: "TAB_NEW", actions: [{ type: "TAB_SWITCH_REL", delta: 1 }] };
  }
  if (/^(?:previous|prev|pichla)\s+tab(?:\s+(?:open|switch|par\s+jao)\s*(?:kro|karo)?)?$/i.test(c)) {
    return { ok: true, intent: "TAB_NEW", actions: [{ type: "TAB_SWITCH_REL", delta: -1 }] };
  }
  if ((m = c.match(/^(.+?)\s+(?:wale|waale)\s+tab\s+(?:par|pe|me)\s+(?:switch|jao|open)\s*(?:kro|karo)?$/i))) {
    return { ok: true, intent: "TAB_NEW", actions: [{ type: "TAB_SWITCH_BY_QUERY", query: m[1].trim() }] };
  }
  // Tab switching by site/title ("open WhatsApp second tab", "open WhatsApp tab", "switch to chat GPT")
  if ((m = c.match(/^(?:open|switch\s+to|go\s+to)\s+(.+?)\s+new\s+tab$/i))) {
    const siteKey = m[1].trim().toLowerCase().replace(/\s+/g, "");
    const knownUrl = KNOWN_SITES[siteKey] ?? (siteKey === "chatgpt" ? "https://chatgpt.com" : undefined);
    return {
      ok: true,
      intent: "TAB_NEW",
      actions: [knownUrl ? { type: "TAB_NEW", url: knownUrl } : { type: "TAB_SWITCH_BY_QUERY", query: m[1].trim() }],
    };
  }
  if ((m = c.match(/^(?:open|switch\s+to|go\s+to)\s+(.+?)(?:\s+([a-z0-9]+))?\s+(?:tab|tap)$/i))) {
    const query = m[1].trim();
    const compactSite = query.toLowerCase().replace(/\s+/g, "");
    const ord = m[2] ? parseTabOrdinal(m[2]) ?? undefined : undefined;
    const isKnownBrowserTab =
      Boolean(KNOWN_SITES[compactSite]) ||
      Boolean(KNOWN_SITES[query.toLowerCase()]) ||
      /^(?:chatgpt|whatsapp|youtube|google|gmail|github)$/i.test(compactSite) ||
      /^switch\s+to\b/i.test(c) ||
      Boolean(ord);
    if (query && isKnownBrowserTab && !/^(?:new|this|current|chrome|browser)$/i.test(query)) {
      return {
        ok: true,
        intent: "TAB_NEW",
        actions: [{ type: "TAB_SWITCH_BY_QUERY", query, ...(ord ? { preferOrdinal: ord } : {}) }],
      };
    }
  }
  if ((m = c.match(/^switch\s+to\s+(.+)$/i))) {
    return {
      ok: true,
      intent: "TAB_NEW",
      actions: [{ type: "TAB_SWITCH_BY_QUERY", query: m[1].trim() }],
    };
  }
  if (/^(?:(?:please\s+)?go\s+back(?:\s+one\s+step)?|back|peeche\s+jao|piche\s+jao|wapas\s+jao)$/i.test(c)) {
    return { ok: true, intent: "HISTORY_BACK", actions: [{ type: "HISTORY_BACK" }] };
  }
  if (/^(?:go\s+forward|forward|aage\s+jao|age\s+jao)$/i.test(c)) {
    return { ok: true, intent: "HISTORY_FORWARD", actions: [{ type: "HISTORY_FORWARD" }] };
  }

  // 3) Press Enter / Escape / Close overlay-drawer-searchbox
  if (/^(?:press|hit)\s+enter$/i.test(c) || /^enter\s+(?:dabao|daba|press)\s*(?:kro|karo)?$/i.test(c)) {
    return { ok: true, intent: "PRESS_KEY", actions: [{ type: "PRESS", key: "Enter" }] };
  }
  if (
    /^(?:(?:press|hit)\s+)?(?:escape|esc)$/i.test(c) ||
    /^(?:close|band\s*(?:kro|karo)?)\s+(?:the\s+)?(?:popup|modal|dialog|emoji|search(?:\s+box)?|drawer|dropdown|box|panel|menu)\b/i.test(
      c
    )
  ) {
    return { ok: true, intent: "PRESS_KEY", actions: [{ type: "PRESS", key: "Escape" }] };
  }

  // 3b) Media & Playback Controls ("next song", "agla gaana chalao", "volume thoda kam kar do", "pause video")
  if (
    /^(?:(?:ab|please|plz)\s+)?(?:play\s+)?(?:next|agla)\s+(?:song|video|track|gaana|gana)(?:\s+(?:chalao|play|karo|kro))?$/i.test(
      c
    ) ||
    /^(?:ab\s+)?agla\s+(?:wala\s+)?(?:chala\s*do|chalao|play\s*(?:karo|kro)?)$/i.test(c)
  ) {
    return { ok: true, intent: "CLICK_TARGET", actions: [{ type: "MEDIA_CONTROL", command: "next" }] };
  }
  if (/^(?:(?:go\s+)?(?:to\s+)?(?:the\s+)?(?:previous|pichla|prev)\s+(?:song|video|track|gaana|gana)(?:\s+(?:chalao|play|karo|kro))?)$/i.test(c)) {
    return { ok: true, intent: "CLICK_TARGET", actions: [{ type: "MEDIA_CONTROL", command: "previous" }] };
  }
  if (/^(?:click|tap)\s+(?:on\s+)?(?:the\s+)?(?:video|player)(?:\s+screen)?$/i.test(c)) {
    return { ok: true, intent: "CLICK_TARGET", actions: [{ type: "MEDIA_CONTROL", command: "focus_player" }] };
  }

  // Generic language-independent media seek (supports Hindi/Hinglish/English digits, number words, mixed durations)
  const isSeekForward =
    /\b(?:aage|age|forward|ahead|skip(?:\s+forward)?)\b/i.test(c) &&
    !/\b(?:go\s+forward|aage\s+jao|age\s+jao)\b$/i.test(c);
  const isSeekBackward =
    /\b(?:peeche|piche|pichhe|backward|rewind)\b/i.test(c) ||
    (/\bback\b/i.test(c) && (extractDurationSeconds(c).found || /\b(?:video|audio|media|move|go\s+back\s+\S+)\b/i.test(c)));
  if (isSeekForward || isSeekBackward) {
    const dur = extractDurationSeconds(c);
    if (dur.ambiguous) {
      return {
        ok: false,
        error: "Duration is ambiguous. Please specify a clear number of seconds or minutes.",
      };
    }
    const hasExplicitGenericSeek =
      /\b(?:rewind|skip\s+forward|skip\s+back(?:ward)?)\b/i.test(c) ||
      /\b(?:video|audio|media|thoda|thodi|zara)\b/i.test(c);
    if ((dur.found && dur.seconds !== null && dur.seconds > 0) || (!dur.found && hasExplicitGenericSeek)) {
      const sec = dur.found && dur.seconds !== null ? dur.seconds : 10;
      const direction: "forward" | "backward" = isSeekForward && !isSeekBackward ? "forward" : "backward";
      const command = direction === "forward" ? "seek_forward" : "seek_backward";
      return {
        ok: true,
        intent: "CLICK_TARGET",
        actions: [{ type: "MEDIA_CONTROL", command, value: sec }],
        ir: {
          intent: "MEDIA_SEEK",
          target: "active_media",
          direction,
          durationSeconds: sec,
          confidence: dur.found ? 0.96 : 0.85,
          requiresApproval: false,
          verificationCondition: "media_currentTime_changed",
        },
      };
    }
  }
  if ((m = c.match(/(?:jump|seek|go)\s+to\s+(?:(\d+)\s*(?:minutes?|mins?|min)\s*)?(?:(\d+)\s*(?:seconds?|secs?|sec))?/i)) && (m[1] || m[2])) {
    const secs = (m[1] ? parseInt(m[1], 10) * 60 : 0) + (m[2] ? parseInt(m[2], 10) : 0);
    return {
      ok: true,
      intent: "CLICK_TARGET",
      actions: [{ type: "MEDIA_CONTROL", command: "seek_to", value: secs }],
      ir: {
        intent: "MEDIA_SEEK",
        target: "active_media",
        durationSeconds: secs,
        confidence: 0.95,
        requiresApproval: false,
        verificationCondition: "media_currentTime_changed",
      },
    };
  }
  if (/(?:available\s+tracks|caption\s+tracks|discover\s+tracks)/i.test(c)) {
    return { ok: true, intent: "CLICK_TARGET", actions: [{ type: "MEDIA_CONTROL", command: "discover_tracks" }] };
  }
  if (/(?:hidden|collapsed)\s+(?:menu|option|drawer).*?(?:open|expand|kholo)|(?:open|expand)\s+(?:the\s+)?(?:hidden|collapsed)\s+menu/i.test(c) || /jo\s+menu\s+hidden\s+hai/i.test(c)) {
    return { ok: true, intent: "CLICK_TARGET", actions: [{ type: "CLICK_TARGET", target: "__EXPAND_COLLAPSED__" }] };
  }
  if (/\bnewest\b.*\bsort\b|\bsort\b.*\bnewest\b/i.test(c)) {
    return { ok: true, intent: "CLICK_TARGET", actions: [{ type: "CLICK_TARGET", target: "newest" }] };
  }
  if (/download\s+option.*\buse\b|\buse\b.*download/i.test(c)) {
    return { ok: true, intent: "CLICK_TARGET", actions: [{ type: "CLICK_TARGET", target: "download" }] };
  }
  if (
    ((m = c.match(/(?:speed|playback).*?\b(\d+(?:\.\d+)?)\s*x?\b/i)) ||
      (m = c.match(/(?:^|\b)(?:play(?:\s+(?:the\s+)?(?:song|video|this))?\s+(?:in|at|on)|at|in)\s+(\d+(?:\.\d+)?)\s*x\b/i)) ||
      (m = c.match(/^(?:play\s+)?(\d+(?:\.\d+)?)\s*x$/i))) &&
    !/normal/i.test(c)
  ) {
    const rawNum = m[1];
    let rate = parseFloat(rawNum);
    // Indian-English Web Speech often transcribes "to" as "2", fusing "to 1.5" -> "21.5"
    if (rate > 4 && /^2(?:\d\.\d+|[0-4](?:\.\d+)?)$/.test(rawNum)) {
      const stripped = parseFloat(rawNum.slice(1));
      if (stripped >= 0.25 && stripped <= 4) {
        rate = stripped;
      }
    }
    if (rate >= 0.25 && rate <= 4) {
      return {
        ok: true,
        intent: "CLICK_TARGET",
        actions: [{ type: "MEDIA_CONTROL", command: "set_speed", value: rate }],
        ir: {
          intent: "MEDIA_SPEED",
          target: "active_media",
          value: rate,
          confidence: 0.96,
          requiresApproval: false,
          verificationCondition: "media_playbackRate_equals",
        },
      };
    }
  }
  if (/^(?:(?:please|plz)\s+)?(?:play(?:\s+(?:the\s+)?(?:song|video|this))?\s+)?into\s*x(?:\s+mode)?$/i.test(c)) {
    return {
      ok: true,
      intent: "CLICK_TARGET",
      actions: [{ type: "MEDIA_CONTROL", command: "set_speed", value: 2 }],
      ir: {
        intent: "MEDIA_SPEED",
        target: "active_media",
        value: 2,
        confidence: 0.93,
        requiresApproval: false,
        verificationCondition: "media_playbackRate_equals",
      },
    };
  }
  if (/\b(?:speed\s+double|double\s+speed|2x\s+speed)\b/i.test(c)) {
    return {
      ok: true,
      intent: "CLICK_TARGET",
      actions: [{ type: "MEDIA_CONTROL", command: "set_speed", value: 2 }],
      ir: {
        intent: "MEDIA_SPEED",
        target: "active_media",
        value: 2,
        confidence: 0.95,
        requiresApproval: false,
        verificationCondition: "media_playbackRate_equals",
      },
    };
  }
  if (/\b(?:aadhi\s+speed|half\s+speed)\b/i.test(c)) {
    return {
      ok: true,
      intent: "CLICK_TARGET",
      actions: [{ type: "MEDIA_CONTROL", command: "set_speed", value: 0.5 }],
      ir: {
        intent: "MEDIA_SPEED",
        target: "active_media",
        value: 0.5,
        confidence: 0.95,
        requiresApproval: false,
        verificationCondition: "media_playbackRate_equals",
      },
    };
  }
  if (/(?:speed|playback).*(?:fast|up|badha|zyada|jyada|increase)/i.test(c) || /\b(?:video\s+)?tez\s+chalao\b/i.test(c)) {
    return {
      ok: true,
      intent: "CLICK_TARGET",
      actions: [{ type: "MEDIA_CONTROL", command: "speed_up" }],
      ir: {
        intent: "MEDIA_SPEED",
        target: "active_media",
        operation: "increase",
        confidence: 0.92,
        requiresApproval: false,
        verificationCondition: "media_playbackRate_changed",
      },
    };
  }
  if (/(?:speed|playback).*(?:slow|down|kam|decrease|chota)/i.test(c) || /\b(?:video\s+)?(?:dhire|dheere)\s+chalao\b/i.test(c)) {
    return {
      ok: true,
      intent: "CLICK_TARGET",
      actions: [{ type: "MEDIA_CONTROL", command: "speed_down" }],
      ir: {
        intent: "MEDIA_SPEED",
        target: "active_media",
        operation: "decrease",
        confidence: 0.92,
        requiresApproval: false,
        verificationCondition: "media_playbackRate_changed",
      },
    };
  }
  if (/(?:speed|playback).*normal/i.test(c)) {
    return {
      ok: true,
      intent: "CLICK_TARGET",
      actions: [{ type: "MEDIA_CONTROL", command: "speed_normal" }],
      ir: {
        intent: "MEDIA_SPEED",
        target: "active_media",
        value: 1,
        confidence: 0.95,
        requiresApproval: false,
        verificationCondition: "media_playbackRate_equals",
      },
    };
  }
  if (/(?:captions|subtitles|\bcc\b)/i.test(c)) {
    return { ok: true, intent: "CLICK_TARGET", actions: [{ type: "MEDIA_CONTROL", command: "captions" }] };
  }
  if ((m = c.match(/quality\s+(?:ko\s+)?(?:(?:set\s+)?(?:to|2|at|par|pe)\s+)?(\d{3,4})\s*p?\b/i))) {
    const qVal = `${m[1]}p`;
    return {
      ok: true,
      intent: "CLICK_TARGET",
      actions: [{ type: "MEDIA_CONTROL", command: "set_quality", value: qVal }],
      ir: {
        intent: "MEDIA_QUALITY",
        target: "active_media",
        value: qVal,
        confidence: 0.94,
        requiresApproval: false,
        verificationCondition: "player_quality_verified",
      },
    };
  }
  if (/quality.*(?:increase|high|highest|up|badha|zyada|jyada|max|best)/i.test(c) || /(?:best|highest)(?:\s+available)?\s+quality/i.test(c)) {
    return {
      ok: true,
      intent: "CLICK_TARGET",
      actions: [{ type: "MEDIA_CONTROL", command: "quality_up" }],
      ir: {
        intent: "MEDIA_QUALITY",
        target: "active_media",
        operation: "highest",
        confidence: 0.92,
        requiresApproval: false,
        verificationCondition: "player_quality_verified",
      },
    };
  }
  if (/quality.*(?:decrease|low|lowest|down|kam|min)/i.test(c) || /lowest\s+quality/i.test(c)) {
    return {
      ok: true,
      intent: "CLICK_TARGET",
      actions: [{ type: "MEDIA_CONTROL", command: "quality_down" }],
      ir: {
        intent: "MEDIA_QUALITY",
        target: "active_media",
        operation: "lowest",
        confidence: 0.92,
        requiresApproval: false,
        verificationCondition: "player_quality_verified",
      },
    };
  }
  if (/(?:quality|player\s+settings|video\s+settings)/i.test(c)) {
    return { ok: true, intent: "CLICK_TARGET", actions: [{ type: "MEDIA_CONTROL", command: "settings" }] };
  }
  if (
    /\b(?:shuru\s+se|start\s+from\s+(?:the\s+)?beginning|from\s+start|restart)\b/i.test(c) &&
    /\b(?:video|song|gaana|gana|media|chalao|play|karo|kro)\b/i.test(c)
  ) {
    return {
      ok: true,
      intent: "CLICK_TARGET",
      actions: [
        { type: "MEDIA_CONTROL", command: "seek_to", value: 0 },
        { type: "MEDIA_CONTROL", command: "play" },
      ],
    };
  }
  if (
    /^(?:pause|rok\s*do|roko)(?:\s+(?:video|song|music|gaana))?$/i.test(c) ||
    /^(?:(?:is|this|current)\s+)?(?:video|song|music|gaana)\s+(?:ko\s+)?(?:pause|rok\s*do|roko)(?:\s+(?:karo|kro|kar\s*do))?$/i.test(c)
  ) {
    return { ok: true, intent: "CLICK_TARGET", actions: [{ type: "MEDIA_CONTROL", command: "pause" }] };
  }
  if (/^(?:close|band\s*(?:kro|karo)?)\s+(?:the\s+)?(?:video|player|miniplayer)$/i.test(c) || /^video\s+band\s*(?:kro|karo)?$/i.test(c)) {
    return { ok: true, intent: "CLICK_TARGET", actions: [{ type: "MEDIA_CONTROL", command: "pause" }] };
  }
  if (/^(?:resume|play)(?:\s+(?:video|song|music|gaana))?$/i.test(c)) {
    return { ok: true, intent: "CLICK_TARGET", actions: [{ type: "MEDIA_CONTROL", command: "play" }] };
  }
  if (/^(?:mute|awaz\s+band\s*(?:karo|kro)?)$/i.test(c)) {
    return { ok: true, intent: "CLICK_TARGET", actions: [{ type: "MEDIA_CONTROL", command: "mute" }] };
  }
  if (/^(?:unmute|awaz\s+chalu\s*(?:karo|kro)?)$/i.test(c)) {
    return { ok: true, intent: "CLICK_TARGET", actions: [{ type: "MEDIA_CONTROL", command: "unmute" }] };
  }
  if (/(?:volume|awaz|sound).*(?:kam|low|down|decrease|chota)/i.test(c)) {
    return { ok: true, intent: "CLICK_TARGET", actions: [{ type: "MEDIA_CONTROL", command: "volume_down" }] };
  }
  if (/(?:volume|awaz|sound).*(?:zyada|jyada|high|up|increase|badha)/i.test(c)) {
    return { ok: true, intent: "CLICK_TARGET", actions: [{ type: "MEDIA_CONTROL", command: "volume_up" }] };
  }

  // Theater mode is strictly separate from Fullscreen
  if (/\b(?:exit|close|band|off|hatao)\b.*\b(?:theat(?:er|re)|cinema)\s*(?:mode)?\b|\b(?:theat(?:er|re)|cinema)\s*(?:mode)?\b.*\b(?:band|off|exit|hatao)\b/i.test(c)) {
    return {
      ok: true,
      intent: "CLICK_TARGET",
      actions: [{ type: "MEDIA_CONTROL", command: "exit_theater" }],
      ir: {
        intent: "MEDIA_THEATER",
        target: "active_media",
        state: "disabled",
        confidence: 0.96,
        requiresApproval: false,
        verificationCondition: "player_theater_disabled",
      },
    };
  }
  if (/\b(?:theat(?:er|re)|cinema)\s*(?:mode)?\b/i.test(c)) {
    return {
      ok: true,
      intent: "CLICK_TARGET",
      actions: [{ type: "MEDIA_CONTROL", command: "theater" }],
      ir: {
        intent: "MEDIA_THEATER",
        target: "active_media",
        state: "enabled",
        confidence: 0.96,
        requiresApproval: false,
        verificationCondition: "player_theater_enabled",
      },
    };
  }

  if (
    /(?:exit|leave|close|band|out\s+of)\s+(?:from\s+|the\s+)?(?:full\s*screen|fullscreen|puri\s*screen)/i.test(c) ||
    /(?:full\s*screen|fullscreen|puri\s*screen)\s*(?:se\s+bahar|band|hatao|exit|off)/i.test(c)
  ) {
    return {
      ok: true,
      intent: "CLICK_TARGET",
      actions: [{ type: "MEDIA_CONTROL", command: "exit_fullscreen" }],
      ir: {
        intent: "MEDIA_FULLSCREEN",
        target: "active_media",
        state: "disabled",
        confidence: 0.96,
        requiresApproval: false,
        verificationCondition: "document_fullscreenElement_null",
      },
    };
  }
  if (
    /(?:full?y?\s*mode|full\s*mood(?:\s*screen)?|ful\s*mode|full\s*screen|ful\s*screen|fullscreen|puri\s+screen|badi\s+screen)/i.test(c) ||
    /(?:video|screen)\s+(?:bada|badaa)\s+kar/i.test(c)
  ) {
    return {
      ok: true,
      intent: "CLICK_TARGET",
      actions: [{ type: "MEDIA_CONTROL", command: "fullscreen" }],
      ir: {
        intent: "MEDIA_FULLSCREEN",
        target: "active_media",
        state: "enabled",
        confidence: 0.96,
        requiresApproval: false,
        verificationCondition: "document_fullscreenElement_or_player_fullscreen",
      },
    };
  }

  // 4) Scroll (English + Hinglish + Devanagari + numeric offsets)
  if ((m = c.match(/^(?:(?:page|screen)\s+(?:ko\s+)?)?(?:(thoda|thodi|zara)\s+)?(niche|neeche|upar|uper|oopar|down|up)\s+(?:le\s+jao|karo|kro|kar)$/i))) {
    const isLittle = Boolean(m[1]);
    const dir = m[2].toLowerCase();
    const isUp = dir === "up" || dir === "upar" || dir === "uper" || dir === "oopar";
    const px = isLittle ? 300 : 500;
    return { ok: true, intent: "SCROLL", actions: [{ type: "SCROLL", dy: isUp ? -px : px }] };
  }
  if ((m = c.match(/^scroll\s+(-?\d+)(?:\s+(down|up|niche|neeche|upar|uper|oopar))?$/i))) {
    const rawNum = parseInt(m[1], 10);
    const dir = m[2]?.toLowerCase();
    let dy = rawNum;
    if (dir === "up" || dir === "upar" || dir === "uper" || dir === "oopar") {
      dy = -Math.abs(rawNum);
    } else if (dir === "down" || dir === "niche" || dir === "neeche") {
      dy = Math.abs(rawNum);
    }
    return { ok: true, intent: "SCROLL", actions: [{ type: "SCROLL", dy }] };
  }
  if (
    (m = c.match(
      /^(?:little\s+bit\s+)?scroll\s+(down|up|niche|neeche|upar|uper|oopar)(?:\s+(?:a\s+)?little\s+bit|\s+thoda|\s+(\d+))?$/i
    ))
  ) {
    const dir = m[1].toLowerCase();
    const isLittle = /little\s+bit|thoda/i.test(c);
    const px = m[2] ? parseInt(m[2], 10) : isLittle ? 250 : 500;
    const isDown = dir === "down" || dir === "niche" || dir === "neeche";
    return { ok: true, intent: "SCROLL", actions: [{ type: "SCROLL", dy: isDown ? px : -px }] };
  }
  if (
    (m = c.match(
      /^(?:(thoda|thodi|zara|jara|please|plz|page|pager|screen)\s+)*(niche|neeche|upar|uper|oopar|नीचे|ऊपर)\s+(?:(?:scroll|स्क्रॉल)\s+)?(?:kro|karo|kar|kr|करो|कर)?(?:\s+(?:page|pager|screen))?(?:\s+(\d+))?$/i
    ))
  ) {
    const mod = m[1]?.toLowerCase();
    const dir = m[2].toLowerCase();
    const px = m[3] ? parseInt(m[3], 10) : mod === "thoda" || mod === "thodi" || mod === "zara" || mod === "jara" ? 300 : 500;
    const isDown = dir === "niche" || dir === "neeche" || dir === "नीचे";
    return { ok: true, intent: "SCROLL", actions: [{ type: "SCROLL", dy: isDown ? px : -px }] };
  }
  if ((m = c.match(/^(niche|neeche|upar|uper|oopar)\s+(?:kro|karo|kar|kr)\s+(?:page|pager|screen)$/i))) {
    const dir = m[1].toLowerCase();
    const isDown = dir === "niche" || dir === "neeche";
    return { ok: true, intent: "SCROLL", actions: [{ type: "SCROLL", dy: isDown ? 500 : -500 }] };
  }
  if (
    (m = c.match(
      /^(?:(?:please|plz)\s+)?(?:page|pager|screen)\s+(?:ko\s+)?(up|down|upar|uper|oopar|niche|neeche)(?:\s+(?:kro|karo|kar|kr))?$/i
    ))
  ) {
    const dir = m[1].toLowerCase();
    const isDown = dir === "down" || dir === "niche" || dir === "neeche";
    return { ok: true, intent: "SCROLL", actions: [{ type: "SCROLL", dy: isDown ? 500 : -500 }] };
  }
  if (
    (m = c.match(
      /^(?:scroll\s+(?:kro|karo|kar)\s+(?:page|screen)(?:\s+ko)?(?:\s+(up|down|upar|uper|oopar|niche|neeche))?)$/i
    ))
  ) {
    const dir = m[1]?.toLowerCase();
    const isUp = dir === "up" || dir === "upar" || dir === "uper" || dir === "oopar";
    return { ok: true, intent: "SCROLL", actions: [{ type: "SCROLL", dy: isUp ? -500 : 500 }] };
  }

  // 4b) Clear / Remove / Cut / Cancel field or search result without confirmation
  if (
    /^(?:please\s+)?(?:cut|clear|close|cancel|reset|remove|hatao)\s+(?:the\s+)?search(?:\s+.+)?$/i.test(
      c
    ) ||
    /^(?:please\s+)?(?:click|tap|press)\s+(?:on\s+)?(?:the\s+)?(?:cut|clear|cross|close|x)\s+(?:button|icon)(?:\s+(?:which\s+is\s+)?(?:on|in)\s+(?:the\s+)?search(?:\s+bar)?)?$/i.test(
      c
    )
  ) {
    return {
      ok: true,
      intent: "FORM_FILL",
      actions: [{ type: "TYPE_INTO", target: "search", text: "", clear: true }],
    };
  }
  if (
    /^(?:please\s+)?(?:remove|clear|erase|delete|cut|cancel|hatao)\s+(?:what\s+(?:you|i)\s+(?:have\s+)?typed(?:\s+please\s+cut)?|that|it|last\s+(?:text|message|input)|(?:the\s+)?results?(?:\s+which\s+you\s+have\s+got)?)$/i.test(
      c
    ) ||
    /^(?:what\s+you\s+have\s+type(?:d)?\s+(?:please\s+)?(?:cut|clear|remove|delete))$/i.test(c) ||
    /^(?:remove|clear|erase|cut|hatao|undo)$/i.test(c)
  ) {
    return {
      ok: true,
      intent: "FORM_FILL",
      actions: [{ type: "TYPE_INTO", target: "__LAST_FIELD__", text: "", clear: true }],
    };
  }
  if (
    (m = c.match(
      /^(?:please\s+)?(?:remove|clear|erase|hatao|saaf\s*(?:kro|karo))\s+(?:the\s+|my\s+)?(.+)$/i
    ))
  ) {
    const rawTarget = m[1].trim();
    const isMsgComposer = /^(?:all\s+)?(?:message|messages|msg|draft|composer|chat\s+text)$/i.test(rawTarget);
    const field = isMsgComposer ? "message" : (fuzzyMatchField(rawTarget) ?? normalizeFieldAlias(rawTarget));
    return {
      ok: true,
      intent: "FORM_FILL",
      actions: [{ type: "TYPE_INTO", target: field, text: "", clear: true }],
    };
  }

  // 4c) Dismiss / Close / Cut open dropdown, suggestion box, drawer, popup, or modal
  if (
    /^(?:please\s+)?(?:go\s+back\s+again|(?:go\s+back|cut)\s+[a-z0-9 ._+-]{2,30}\s+(?:message|chat))$/i.test(c)
  ) {
    return { ok: true, intent: "HISTORY_BACK", actions: [{ type: "HISTORY_BACK" }] };
  }
  if (/^(?:please\s+)?(?:cut|close)\s+(?:this|the|current)\s+(?:page|tab)$/i.test(c)) {
    return { ok: true, intent: "TAB_CLOSE", actions: [{ type: "TAB_CLOSE" }] };
  }
  if (
    /(?:box|dropdown|drawer|popup|suggestions?|modal)\b.*?(?:cut|close|band|hatao|dismiss|clear)\b/i.test(c) ||
    /^(?:please\s+)?(?:close|cut|band|hatao|dismiss)\s+(?:the\s+|this\s+|ye\s+|yeh\s+)?(?:box|dropdown|drawer|popup|suggestions?|modal)\b/i.test(
      c
    )
  ) {
    return { ok: true, intent: "PRESS_KEY", actions: [{ type: "PRESS", key: "Escape" }] };
  }

  // 5) Explicit URL / Known Site Navigation ("open youtube", "open WhatsApp app", "youtube kholo")
  if ((m = c.match(/^(?:open|go\s+to|visit|navigate\s+to)\s+(?:the\s+)?(.+?)\s+in\s+(?:another|new)\s+tab$/i))) {
    const rawTarget = m[1].trim().replace(/\s+(?:app|web|site)$/i, "");
    const checked = validateSafeUrl(rawTarget);
    if (checked.ok && (KNOWN_SITES[rawTarget.toLowerCase()] || /\./.test(rawTarget))) {
      return { ok: true, intent: "TAB_NEW", actions: [{ type: "TAB_NEW", url: checked.url }] };
    }
  }
  if ((m = c.match(/^(?:open|go\s+to|visit|navigate\s+to)\s+(?:the\s+|in\s+)?(.+?)(?:\s+in\s+(?:this|same|current)\s+(?:tab|app))?$/i))) {
    const rawTarget = m[1].trim();
    const cleanedSite = rawTarget.replace(/\s+(?:app|web|site)$/i, "").trim();
    const hasUiSuffix = /\b(?:tab|button|link|menu|section|page)\b$/i.test(rawTarget);
    const isKnownSite = Boolean(KNOWN_SITES[cleanedSite.toLowerCase()]);
    const looksLikeUrlOrScheme =
      /^(?:https?|javascript|data|vbscript|file|chrome|chrome-extension|edge|about):/i.test(cleanedSite) ||
      /^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/.*)?$/i.test(cleanedSite);

    if (!hasUiSuffix && (isKnownSite || looksLikeUrlOrScheme)) {
      const checked = validateSafeUrl(cleanedSite);
      if (!checked.ok) return { ok: false, error: checked.error };
      return { ok: true, intent: "NAVIGATE", actions: [{ type: "NAVIGATE", url: checked.url }] };
    }
  }
  if ((m = c.match(/^([a-z0-9.-]+)\s+(?:kholo|open\s*(?:kro|karo)?)$/i))) {
    const cand = m[1].toLowerCase();
    if (KNOWN_SITES[cand] || /^[a-z0-9-]+(?:\.[a-z]{2,})+$/.test(cand)) {
      const checked = validateSafeUrl(cand);
      if (!checked.ok) return { ok: false, error: checked.error };
      return { ok: true, intent: "NAVIGATE", actions: [{ type: "NAVIGATE", url: checked.url }] };
    }
  }

  // 5b) Siri-like Messaging ("suman ko msg kro hii", "send message hi to Suman", "message Suman")
  if (
    (m = c.match(
      /^([a-z0-9 ._+-]{2,30}?)\s+ko\s+(?:msg|message|massege|mgs|sms|text)\s*(?:kro|karo|bhejo|send\s*(?:kro|karo)?)\s+(.+)$/i
    )) ||
    (m = c.match(
      /^(?:send\s+(?:a\s+)?)?(?:msg|message|text)\s+(.+?)\s+to\s+([a-z0-9 ._+-]{2,30})$/i
    ))
  ) {
    const isSendTo = /^(?:send|msg|message|text)/i.test(c) && /\bto\b/i.test(c);
    const recipient = cleanVal(isSendTo ? m[2] : m[1]);
    const msgText = cleanVal(isSendTo ? m[1] : m[2]);
    return {
      ok: true,
      intent: "FORM_FILL",
      actions: [
        { type: "TYPE_INTO", target: "search", text: recipient, clear: true },
        { type: "CLICK_TARGET", target: recipient },
        { type: "TYPE_INTO", target: "message", text: msgText },
        { type: "PRESS", key: "Enter" },
      ],
    };
  }
  if (
    (m = c.match(/^([a-z0-9 ._+-]{2,30}?)\s+ko\s+(?:msg|message|massege|mgs|sms|text)\s+bhejna\s+(?:hai|h)$/i))
  ) {
    return {
      ok: true,
      intent: "CLICK_TARGET",
      actions: [{ type: "CLICK_TARGET", target: cleanVal(m[1]) }],
      readInfo: true,
    };
  }
  // Focus message box ("go to the message box", "focus message box")
  if (/^(?:go\s+to|focus)\s+(?:the\s+)?message\s+box$/i.test(c)) {
    return {
      ok: true,
      intent: "FORM_FILL",
      actions: [{ type: "TYPE_INTO", target: "message", text: "" }],
    };
  }
  if (/^click(?:\s+on)?\s+(?:the\s+)?message\s+box$/i.test(c)) {
    return {
      ok: true,
      intent: "CLICK_TARGET",
      actions: [{ type: "CLICK_TARGET", target: "Type a message" }],
    };
  }
  // Open Nth visible chat/result ("message first one", "open first one")
  if ((m = c.match(/^(?:message|open|select)\s+(?:the\s+)?(first|1st|second|2nd|third|3rd|fourth|4th|fifth|5th)\s+one$/i))) {
    const idx = parseTabOrdinal(m[1]);
    if (idx !== null) {
      return { ok: true, intent: "CLICK_TARGET", actions: [{ type: "CLICK_TARGET", target: `__NTH_RESULT__:${idx}` }] };
    }
  }
  // Open contact chat without message text ("message Suman", "open chat Suman", "select Suman chat", "open first Suman chat")
  if (
    (m = c.match(/^(?:message|msg)\s+([a-z0-9 ._+-]{2,40})$/i)) ||
    (m = c.match(/^(?:open|select|click(?:\s+on)?)\s+(?:first\s+)?chat\s+([a-z0-9 ._+-]{2,40}?)(?:\s+in\s+whatsapp)?$/i)) ||
    (m = c.match(/^(?:open|select|click(?:\s+on)?)\s+(?:first\s+)?([a-z0-9 ._+-]{2,40}?)\s+chat(?:\s+in\s+whatsapp)?$/i)) ||
    (m = c.match(/^([a-z0-9 ._+-]{2,40}?)\s+(?:ki|ka)\s+chat\s+(?:open|kholo)\s*(?:kro|karo)?$/i))
  ) {
    const contact = cleanField(m[1]);
    return {
      ok: true,
      intent: "CLICK_TARGET",
      actions: [{ type: "CLICK_TARGET", target: contact }],
      readInfo: /^(?:message|msg)\b/i.test(c),
    };
  }
  // Search contact in WhatsApp and open ("search Suman in WhatsApp")
  if ((m = c.match(/^(?:search|find)\s+(?:for\s+)?([a-z0-9 ._+-]{2,40}?)\s+(?:in|on)\s+whatsapp$/i))) {
    const contact = cleanVal(m[1]);
    return {
      ok: true,
      intent: "SEARCH",
      actions: [
        { type: "TYPE_INTO", target: "search", text: contact, clear: true },
        { type: "CLICK_TARGET", target: contact },
      ],
    };
  }
  // 5c) Active chat quick send ("send hello message", "send a message type hello", "send mujhe nahin pata", "सेंड हेलो मैसेज")
  if (/^(?:send|bhejo|सेंड)\s+(?:a\s+)?(?:message|msg|मैसेज)$/i.test(c)) {
    return { ok: true, intent: "CLICK_TARGET", actions: [{ type: "CLICK_TARGET", target: "Type a message" }] };
  }
  if (
    (m = c.match(/^(?:send|bhejo|सेंड)\s+(.+?)\s+(?:message|msg|मैसेज)$/i)) ||
    (m = c.match(/^(?:send|bhejo|सेंड)\s+(?:a\s+)?(?:message|msg|मैसेज)\s+(?:(?:type|write|likho|लिखो)\s+)?(.+)$/i))
  ) {
    return {
      ok: true,
      intent: "FORM_FILL",
      actions: [
        { type: "TYPE", text: cleanVal(m[1]) },
        { type: "CLICK_TARGET", target: "send" },
      ],
    };
  }
  if (
    (m = c.match(/^(?:send|सेंड)\s+(.+)$/i)) &&
    !/\bemoji\b/i.test(m[1]) &&
    !/^button\b/i.test(m[1])
  ) {
    return {
      ok: true,
      intent: "FORM_FILL",
      actions: [
        { type: "TYPE", text: cleanVal(m[1]) },
        { type: "CLICK_TARGET", target: "send" },
      ],
    };
  }

  // 6) Dropdown / Radio Select with value: "select state as uttar pradesh", "choose my profile as devops"
  if (
    (m = c.match(
      /^(?:(?:please|plz)\s+)?(?:select|choose|pick|chuno)\s+(?:my\s+|the\s+)?(.+?)\s+(?:as|is|are|to|=|:)\s+(.+)$/i
    ))
  ) {
    const field = normalizeFieldAlias(m[1]);
    const val = cleanVal(m[2]);
    if (/^(?:gender|hobbies|hobby|profile|role|option|choice)$/i.test(field)) {
      const targets = splitMultiTargets(val);
      if (targets.length > 0) {
        return {
          ok: true,
          intent: "CLICK_TARGET",
          actions: targets.map((t) => ({ type: "CLICK_TARGET", target: t })),
        };
      }
    }
    return {
      ok: true,
      intent: "DROPDOWN_SELECT",
      actions: [
        { type: "CLICK_TARGET", target: field },
        { type: "TYPE", text: val },
        { type: "PRESS", key: "Enter" },
      ],
    };
  }

  // 7) Natural English form fill: "fill my first name as Koushal"
  if (
    (m = c.match(
      /^(?:fill|set|update|enter|type|write|put)\s+(?:my\s+|the\s+)?(.+?)\s+(?:as|is|to|with|=|:)\s+(.+)$/i
    ))
  ) {
    return {
      ok: true,
      intent: "FORM_FILL",
      actions: buildFieldFillActions(normalizeFieldAlias(m[1]), m[2], true),
    };
  }

  // 8) "type/enter/write/put <value> in/into/on <field>"
  if (
    (m = c.match(
      /^(?:type|enter|write|put|fill)\s+(.+?)\s+(?:in|into|on)\s+(?:the\s+)?(.+)$/i
    ))
  ) {
    return {
      ok: true,
      intent: "FORM_FILL",
      actions: [{ type: "TYPE_INTO", target: normalizeFieldAlias(m[2]), text: cleanVal(m[1]) }],
    };
  }

  // 9) Hinglish/Hindi fill: "<field> me/mai/mein/par/pe <value> bharo/likho/daalo"
  if (
    (m = c.match(
      /^(.+?)\s+(?:me|mai|mein|par|pe)\s+(.+?)\s+(?:bharo|bhar|likho|likh|daalo|dalo|dal|type\s*(?:kro|karo)?|fill\s*(?:kro|karo)?)$/i
    ))
  ) {
    return {
      ok: true,
      intent: "FORM_FILL",
      actions: buildFieldFillActions(normalizeFieldAlias(m[1]), m[2], true),
    };
  }

  // 10) Search: "search a contact", "search in the main search", "search youtube", "search <q> on youtube", "search for X [in Y]"
  if (/^(?:search\s+(?:a\s+|for\s+a\s+)?contacts?|search\s+in\s+(?:the\s+)?main\s+search)$/i.test(c)) {
    return {
      ok: true,
      intent: "CLICK_TARGET",
      actions: [{ type: "CLICK_TARGET", target: "Search or start a new chat" }],
    };
  }
  if ((m = c.match(/^search\s+(?:contact|chat)\s+(.+)$/i))) {
    return {
      ok: true,
      intent: "SEARCH",
      actions: [{ type: "TYPE_INTO", target: "Search or start a new chat", text: cleanVal(m[1]), clear: true }],
    };
  }
  if (/^(?:search|open)\s+youtube$/i.test(c)) {
    return { ok: true, intent: "NAVIGATE", actions: [{ type: "NAVIGATE", url: "https://www.youtube.com" }] };
  }
  if (/^(?:(?:do|now)\s+)?(?:like|select\s+like)\s+(?:the\s+|this\s+)?(?:video|song|reel|short)(?:\s+button)?$/i.test(c)) {
    return { ok: true, intent: "CLICK_TARGET", actions: [{ type: "CLICK_TARGET", target: "like" }] };
  }
  if (/^(?:(?:do|now)\s+)?(?:dislike|this\s+like|dis\s+like)\s+(?:the\s+|this\s+)?(?:video|song|reel|short)(?:\s+button)?$/i.test(c) || /^(?:dislike\s+dislike|this\s+like)$/i.test(c)) {
    return { ok: true, intent: "CLICK_TARGET", actions: [{ type: "CLICK_TARGET", target: "dislike" }] };
  }
  if (
    (m = c.match(/^(?:youtube)\s+(?:par|pe|me|mein)\s+(.+?)\s+search\s*(?:kro|karo|kar\s*do)?$/i)) ||
    (m = c.match(/^(?:search\s+)?youtube\s+(?:for|pe|par|me)\s+(.+)$/i)) ||
    (m = c.match(/^(?:search|find)(?:\s+for)?\s+(.+?)\s+(?:on|in)\s+youtube$/i))
  ) {
    const q = encodeURIComponent(cleanVal(m[1]));
    return {
      ok: true,
      intent: "NAVIGATE",
      actions: [{ type: "NAVIGATE", url: `https://www.youtube.com/results?search_query=${q}` }],
    };
  }
  if (
    (m = c.match(/^(?:google)\s+(?:par|pe|me|mein)\s+(.+?)\s+search\s*(?:kro|karo|kar\s*do)?$/i)) ||
    (m = c.match(/^(?:search\s+)?google\s+(?:for\s+)?(.+)$/i)) ||
    (m = c.match(/^(?:search|find)(?:\s+for)?\s+(.+?)\s+(?:on|in)\s+google$/i))
  ) {
    const q = encodeURIComponent(cleanVal(m[1]));
    return {
      ok: true,
      intent: "NAVIGATE",
      actions: [{ type: "NAVIGATE", url: `https://www.google.com/search?q=${q}` }],
    };
  }
  if ((m = c.match(/^(.+?)\s+search(?:\s+(?:kro|karo|kar\s*do))?$/i)) && m[1].trim().length >= 2) {
    return {
      ok: true,
      intent: "SEARCH",
      actions: [
        { type: "TYPE_INTO", target: "search", text: cleanVal(m[1]), clear: true },
        { type: "PRESS", key: "Enter" },
      ],
    };
  }
  if ((m = c.match(/^(?:search|find)(?:\s+for)?\s+(.+?)(?:\s+(?:in|on)\s+(.+))?$/i))) {
    const target = m[2] ? cleanField(m[2]) : "search";
    const actions: Action[] = [{ type: "TYPE_INTO", target, text: cleanVal(m[1]), clear: true }];
    if (!m[2]) {
      actions.push({ type: "PRESS", key: "Enter" });
    }
    return {
      ok: true,
      intent: "SEARCH",
      actions,
    };
  }

  // 10b) Smart Emoji Insertion ("also include a smiley emoji", "click on emoji which is laughing", "send laughing emoji")
  if (/\bemoji\b/i.test(c) && !/^(?:open|click(?:\s+on)?)\s+emoji(?:\s+tab|\s+picker)?$/i.test(c)) {
    const emojiChar = resolveEmojiFromText(c);
    if (emojiChar) {
      return {
        ok: true,
        intent: "TYPE_FOCUSED",
        actions: [{ type: "TYPE", text: ` ${emojiChar}` }],
      };
    }
  }
  const shortCore = c
    .replace(/^(?:fill|set|update|enter|type|write|put|select|choose|pick|chuno|check)\s+(?:my\s+|the\s+|mera\s+|meri\s+|mere\s+)?/i, "")
    .replace(/^(?:my|the|mera|meri|mere|apna|apni)\s+/i, "")
    .replace(/\s+(?:bharo|bhar|likho|likh|daalo|dalo|dal|kar\s*do|kardo|kar\s*de|karde|karo|kro|kr|type\s*(?:kro|karo)?|fill\s*(?:kro|karo)?|लिखो|भरो|कर\s*दो|करो|डालो)$/i, "")
    .trim();

  if ((m = shortCore.match(/^([a-z][a-z0-9 ]{1,25}?)\s+(?:hai\s+mera|hai\s+meri|mera\s+hai|meri\s+hai|mera|meri)\s+(.+?)(?:\s+hai)?$/i))) {
    const field = fuzzyMatchField(m[1]) ?? normalizeFieldAlias(m[1]);
    const val = m[2].trim();
    if (field === "gender" || field === "hobbies" || field === "hobby") {
      const targets = splitMultiTargets(val);
      if (targets.length > 0) {
        return {
          ok: true,
          intent: "CLICK_TARGET",
          actions: targets.map((t) => ({ type: "CLICK_TARGET", target: t })),
        };
      }
    }
    if (field === "state" || field === "city") {
      return {
        ok: true,
        intent: "DROPDOWN_SELECT",
        actions: [
          { type: "CLICK_TARGET", target: field },
          { type: "TYPE", text: cleanVal(val) },
          { type: "PRESS", key: "Enter" },
        ],
      };
    }
    return { ok: true, intent: "FORM_FILL", actions: buildFieldFillActions(field, val, true) };
  }

  if (/^choose\s+file\b/i.test(c)) {
    return { ok: true, intent: "CLICK_TARGET", actions: [{ type: "CLICK_TARGET", target: "choose file" }] };
  }

  if ((m = shortCore.match(/^(?:gender|hobbies|hobby)\s+(?:as|is|are|to|=|:)?\s*(.+)$/i))) {
    const targets = splitMultiTargets(m[1]);
    if (targets.length > 0) {
      return {
        ok: true,
        intent: "CLICK_TARGET",
        actions: targets.map((t) => ({ type: "CLICK_TARGET", target: t })),
      };
    }
  }

  if ((m = shortCore.match(/^(state|city)\s+(?:as|is|to|=|:)?\s*(.+)$/i))) {
    return {
      ok: true,
      intent: "DROPDOWN_SELECT",
      actions: [
        { type: "CLICK_TARGET", target: m[1].toLowerCase() },
        { type: "TYPE", text: cleanVal(m[2]) },
        { type: "PRESS", key: "Enter" },
      ],
    };
  }

  if ((m = shortCore.match(/^([a-z][a-z0-9 ]{1,30}?)\s*[:=]\s*(.+)$/i))) {
    const field = fuzzyMatchField(m[1]) ?? normalizeFieldAlias(m[1]);
    return { ok: true, intent: "FORM_FILL", actions: buildFieldFillActions(field, m[2], true) };
  }
  if ((m = shortCore.match(/^([a-z][a-z0-9 ]{1,25}?)\s+(?:me|mai|mein)\s+(.+)$/i))) {
    const matchedField = fuzzyMatchField(m[1]);
    if (matchedField) {
      return { ok: true, intent: "FORM_FILL", actions: buildFieldFillActions(matchedField, m[2], true) };
    }
  }

  for (const key of KNOWN_TEXT_FIELD_KEYS) {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`^${escaped}(?:\\s+(?:as|is|to|=|:|hai))?\\s+(.+)$`, "i");
    if ((m = shortCore.match(re))) {
      return {
        ok: true,
        intent: "FORM_FILL",
        actions: buildFieldFillActions(FIELD_ALIASES[key], m[1], true),
      };
    }
  }

  const tokens = shortCore.split(/\s+/);
  for (const wc of [3, 2, 1]) {
    if (tokens.length > wc) {
      const candField = tokens.slice(0, wc).join(" ");
      const restVal = tokens.slice(wc).join(" ").replace(/^(?:as|is|to|=|:)\s+/i, "");
      const matched = fuzzyMatchField(candField);
      if (matched && restVal.trim()) {
        if (matched === "state" || matched === "city") {
          return {
            ok: true,
            intent: "DROPDOWN_SELECT",
            actions: [
              { type: "CLICK_TARGET", target: matched },
              { type: "TYPE", text: cleanVal(restVal) },
              { type: "PRESS", key: "Enter" },
            ],
          };
        }
        return { ok: true, intent: "FORM_FILL", actions: buildFieldFillActions(matched, restVal, true) };
      }
    }
  }

  // 11b) Generic "<field words> <digits/code>" (e.g. "registration number 12300 505" -> "registration", "12300505")
  if ((m = shortCore.match(/^([a-z][a-z ]{1,28}?)\s+(\d[\d\s-]{1,24})$/i))) {
    const field = fuzzyMatchField(m[1]) ?? normalizeFieldAlias(m[1]);
    const val = m[2].replace(/[\s-]+/g, "");
    return {
      ok: true,
      intent: "FORM_FILL",
      actions: [{ type: "TYPE_INTO", target: field, text: val, clear: true }],
    };
  }

  // 12) Direct "type/write/likho [this message | message] <text>" or "<text> likho" into focused element
  if (
    (m = c.match(
      /^(?:type|write|likho|likh|लिखो|लिख)(?:\s+(?:karo|kro|kr|do|करो|दो))?\s+(?:(?:this|the|ye|yeh)\s+(?:message|msg|मैसेज)\s+|(?:message|msg|मैसेज)\s+)?(.+)$/i
    )) ||
    (m = c.match(/^(.+?)\s+(?:likho|likh|लिखो|लिख|type\s*(?:karo|kro|kr))$/i))
  ) {
    return { ok: true, intent: "TYPE_FOCUSED", actions: [{ type: "TYPE", text: cleanVal(m[1]) }] };
  }

  // 13) Hinglish/Hindi click/select
  if (
    (m = c.match(
      /^(.+?)\s+(?:click|select|choose|tick|check|dabao|daba|kholo|chuno|क्लिक|चुनो|दबाओ)\s*(?:kro|karo|kar\s*do|do|de|करो|कर\s*दो)?$/i
    ))
  ) {
    const targets = splitMultiTargets(m[1]);
    if (targets.length > 0) {
      return {
        ok: true,
        intent: "CLICK_TARGET",
        actions: targets.map((t) => ({ type: "CLICK_TARGET", target: t })),
      };
    }
  }

  // 14) English click/select/choose/open/export/play + ordinal video/song/result (with optional title constraint)
  if (/^(?:(?:please|plz)\s+)?(?:play\s+(?:the\s+)?)?latest\s+(?:one|song|video|result)$/i.test(c)) {
    return { ok: true, intent: "CLICK_TARGET", actions: [{ type: "CLICK_TARGET", target: "__NTH_RESULT__:1" }] };
  }
  if (
    (m = c.match(
      /^(?:(?:please|plz)\s+)?(?:(?:click|tap|open|go\s+to|select|play)\s+(?:on\s+)?(?:the\s+)?)?([a-z0-9]+)\s+(?:song|video|result|link|item|track|gaana|gana|message|chat|mail|email|thread|row|one)(?:\s+(?:play|chalao|bajao|kholo)(?:\s+(?:karo|kro|kar\s*do))?)?(?:\s+(.+))?$/i
    )) ||
    (m = c.match(/^(?:(?:please|plz)\s+)?(first|1st|second|2nd|third|3rd|fourth|4th|fifth|5th)$/i))
  ) {
    const idx = parseTabOrdinal(m[1]);
    if (idx !== null) {
      const titleFilter = m[2] ? cleanField(m[2]) : undefined;
      return {
        ok: true,
        intent: "CLICK_TARGET",
        actions: [
          titleFilter
            ? { type: "CLICK_TARGET", target: `__NTH_RESULT__:${idx}`, titleFilter }
            : { type: "CLICK_TARGET", target: `__NTH_RESULT__:${idx}` },
        ],
      };
    }
  }
  if (
    (m = c.match(/^play\s+(?:the\s+)?(.+)$/i)) ||
    (m = c.match(/^(.+?)\s+(?:play\s*(?:kro|karo)?|chalao|bajao)$/i))
  ) {
    const rawTitle = cleanField(m[1]).replace(/\s+(?:song|video|track|gaana|gana)$/i, "").trim();
    if (rawTitle) {
      return { ok: true, intent: "CLICK_TARGET", actions: [{ type: "CLICK_TARGET", target: rawTitle }] };
    }
  }
  if (/^(?:click|tap)\s+(?:on\s+)?(?:the\s+)?unread(?:\s+message)?$/i.test(c)) {
    return { ok: true, intent: "CLICK_TARGET", actions: [{ type: "CLICK_TARGET", target: "Unread" }] };
  }
  if (
    (m = c.match(/^(?:(?:click|tap|open|go\s+to)\s+(?:on\s+)?(?:the\s+)?)?([a-z0-9 ._+-]{2,30}?)\s+(?:message|messages|msg|chat)$/i)) &&
    !/^(?:a|the|complete|new|recent|last|unread|send|type|open|all|first|1st|second|2nd|third|3rd|fourth|4th|fifth|5th|select|click)$/i.test(
      m[1].trim()
    )
  ) {
    return { ok: true, intent: "CLICK_TARGET", actions: [{ type: "CLICK_TARGET", target: cleanField(m[1]) }] };
  }
  if (/^(?:click|tap)\s+(?:on\s+)?(?:the\s+)?message\s+icon(?:\s+where\s+\d+\s+is\s+written)?$/i.test(c)) {
    return { ok: true, intent: "CLICK_TARGET", actions: [{ type: "CLICK_TARGET", target: "Unread" }] };
  }
  if (
    (m = c.match(
      /^(click|tap|open|go to|select|choose|check|tick|press|export|download)\s+(?:on\s+)?(.+)$/i
    ))
  ) {
    const verb = m[1].toLowerCase();
    if (verb === "export" || verb === "download") {
      return {
        ok: true,
        intent: "CLICK_TARGET",
        actions: [{ type: "CLICK_TARGET", target: `${verb} ${cleanField(m[2])}` }],
      };
    }
    const targets = splitMultiTargets(m[2]);
    if (targets.length > 0) {
      return {
        ok: true,
        intent: "CLICK_TARGET",
        actions: targets.map((t) => ({ type: "CLICK_TARGET", target: t })),
      };
    }
  }

  // 14b) Emoji selection ("laughing emoji", "send laughing emoji", "loving emoji")
  if ((m = c.match(/^(?:send\s+)?([a-z0-9 ]{2,20})\s+emoji$/i))) {
    return { ok: true, intent: "CLICK_TARGET", actions: [{ type: "CLICK_TARGET", target: m[1].trim() }] };
  }

  // 14c) Bare "<artist/title> song|video|gaana" -> CLICK_TARGET (auto-searches YouTube if not on screen)
  if (
    (m = c.match(/^([a-z0-9 ._'-]{2,50})\s+(?:song|video|gaana|gana)$/i)) &&
    !/^(?:play|search|open|click|like|dislike|next|previous|close|current|this|that|active|full|fullscreen|theater|normal)\b/i.test(
      m[1]
    )
  ) {
    return { ok: true, intent: "CLICK_TARGET", actions: [{ type: "CLICK_TARGET", target: m[1].trim() }] };
  }
  const NON_CLICKABLE_BARE_WORDS = new Set([
    "batao", "bataye", "bataiye", "dikhao", "dekho", "dhoondo", "dhundo",
    "karo", "kro", "jao", "kholo", "kholna", "discover", "search",
    "option", "options", "control", "controls",
    "button", "buttons", "page", "website", "current", "video", "message", "msg",
  ]);
  if (!/[?]$/.test(c) && !/^(?:who|what|where|when|why|how|kya|kaise|kaun)\b/i.test(c)) {
    if (KNOWN_SITES[c.toLowerCase()]) {
      return { ok: true, intent: "NAVIGATE", actions: [{ type: "NAVIGATE", url: KNOWN_SITES[c.toLowerCase()] }] };
    }
    const hasComma = c.includes(",");
    const singleWord =
      /^[a-z0-9_-]{2,24}$/i.test(c) &&
      /[aeiouy0-9]/i.test(c) &&
      !NON_CLICKABLE_BARE_WORDS.has(c.toLowerCase());
    if (singleWord || (hasComma && splitMultiTargets(c).every((t) => /^[a-z0-9 _-]{2,24}$/i.test(t) && !NON_CLICKABLE_BARE_WORDS.has(t.toLowerCase())))) {
      const targets = splitMultiTargets(c);
      if (targets.length > 0) {
        return {
          ok: true,
          intent: "CLICK_TARGET",
          actions: targets.map((t) => ({ type: "CLICK_TARGET", target: t })),
        };
      }
    }
  }

  return null;
}
