export interface DurationExtractionResult {
  /** True if the utterance appears to reference a time/duration quantity or unit. */
  found: boolean;
  /** Total duration in seconds, or null if missing/ambiguous. */
  seconds: number | null;
  /** True if a duration/quantity was mentioned but could not be parsed unambiguously. */
  ambiguous?: boolean;
  /** Human-readable normalized representation (e.g. "90s"). */
  normalizedPhrase?: string;
}

const NUMBER_WORDS: Record<string, number> = {
  // English
  zero: 0,
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
  half: 0.5,
  quarter: 0.25,
  // Hindi / Hinglish + common ASR variants
  ek: 1,
  ik: 1,
  do: 2,
  doo: 2,
  teen: 3,
  tin: 3,
  char: 4,
  chaar: 4,
  paanch: 5,
  panch: 5,
  chhe: 6,
  che: 6,
  saat: 7,
  sat: 7,
  aath: 8,
  ath: 8,
  nau: 9,
  das: 10,
  pandrah: 15,
  pandra: 15,
  bees: 20,
  bis: 20,
  tees: 30,
  tis: 30,
  paitalis: 45,
  paintalis: 45,
  saath: 60,
  sath: 60,
  nabbe: 90,
  aadha: 0.5,
  adha: 0.5,
  aadhe: 0.5,
  adhe: 0.5,
  dedh: 1.5,
  dhai: 2.5,
};

const UNIT_MULTIPLIERS: Array<{ re: RegExp; mult: number }> = [
  { re: /^(?:hours?|hrs?|hr|ghanta|ghante|ghanto)$/i, mult: 3600 },
  { re: /^(?:minutes?|mins?|min|minut|minat|minit|minuts|mints)$/i, mult: 60 },
  { re: /^(?:seconds?|secs?|sec|sekand|secon|secondes)$/i, mult: 1 },
];

const VAGUE_QUANTIFIERS = /\b(?:few|some|couple|kuch|thoda|thodi|thora|kai|many|several)\s+(?:hours?|hrs?|hr|ghanta|ghante|minutes?|mins?|min|minut|minat|minit|seconds?|secs?|sec)\b/i;

function parseNumberTokens(tokens: string[]): number | null {
  if (tokens.length === 0) return null;
  if (tokens.length === 1 && /^\d+(?:\.\d+)?$/.test(tokens[0])) {
    const n = parseFloat(tokens[0]);
    return Number.isFinite(n) ? n : null;
  }
  let total = 0;
  let matchedAny = false;
  for (const tok of tokens) {
    const low = tok.toLowerCase();
    if (low === "and" || low === "aur") continue;
    if (/^\d+(?:\.\d+)?$/.test(low)) {
      total += parseFloat(low);
      matchedAny = true;
    } else if (NUMBER_WORDS[low] !== undefined) {
      total += NUMBER_WORDS[low];
      matchedAny = true;
    } else {
      return null;
    }
  }
  return matchedAny ? total : null;
}

function getUnitMultiplier(unitToken: string): number | null {
  for (const u of UNIT_MULTIPLIERS) {
    if (u.re.test(unitToken)) return u.mult;
  }
  return null;
}

/**
 * Extracts duration in seconds from English, Hindi, or Hinglish text.
 * Supports mixed expressions like "1 minute 30 seconds" or "one minute and thirty seconds",
 * Hindi/English number words ("ek minute", "aadha minute", "do minute"), and ASR variants ("minut").
 * Never silently falls back to 30 seconds when a duration is ambiguous or unparseable.
 */
export function extractDurationSeconds(text: string): DurationExtractionResult {
  const cleaned = text
    .toLowerCase()
    .replace(/[,।!?]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned) return { found: false, seconds: null };

  // Check for explicit vague quantifiers like "kuch minute" or "few seconds"
  if (VAGUE_QUANTIFIERS.test(cleaned)) {
    return { found: true, seconds: null, ambiguous: true };
  }

  // Tokenize numbers+units, keeping number words and digits intact
  const tokens = cleaned.split(/\s+/);
  let totalSeconds = 0;
  let matchedUnits = 0;
  let sawUnitWithoutValidNumber = false;

  for (let i = 0; i < tokens.length; i++) {
    // Handle fused token like "30s", "5min", "1hr", "10sec"
    const fused = tokens[i].match(/^(\d+(?:\.\d+)?)(hours?|hrs?|hr|ghanta|ghante|minutes?|mins?|min|minut|minat|minit|seconds?|secs?|sec|h|m|s)$/i);
    if (fused) {
      const val = parseFloat(fused[1]);
      const u = fused[2].toLowerCase();
      const mult =
        u === "h" ? 3600 : u === "m" ? 60 : u === "s" ? 1 : getUnitMultiplier(u);
      if (Number.isFinite(val) && mult !== null) {
        totalSeconds += val * mult;
        matchedUnits++;
        continue;
      }
    }

    const mult = getUnitMultiplier(tokens[i]);
    if (mult !== null) {
      // Look backwards up to 3 tokens for a number expression (e.g. "one", "thirty", "twenty five", "1", "ek")
      let qty: number | null = null;
      for (let lookback = 1; lookback <= 3 && i - lookback >= 0; lookback++) {
        const slice = tokens.slice(i - lookback, i);
        // Stop if slice hits an earlier unit
        if (slice.some((t) => getUnitMultiplier(t) !== null)) break;
        const candidate = parseNumberTokens(slice);
        if (candidate !== null) {
          qty = candidate;
        } else if (lookback === 1) {
          break;
        }
      }
      if (qty !== null && qty >= 0) {
        totalSeconds += qty * mult;
        matchedUnits++;
      } else {
        sawUnitWithoutValidNumber = true;
      }
    }
  }

  if (matchedUnits > 0) {
    const rounded = Math.round(totalSeconds);
    return {
      found: true,
      seconds: rounded,
      normalizedPhrase: `${rounded}s`,
    };
  }

  if (sawUnitWithoutValidNumber) {
    return { found: true, seconds: null, ambiguous: true };
  }

  return { found: false, seconds: null };
}
