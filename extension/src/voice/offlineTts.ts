export interface OfflineTtsResult {
  ok: boolean;
  detail: string;
  voiceName?: string;
}

export interface OfflineVoiceInfo {
  name: string;
  lang: string;
  localService: boolean;
}

function getSynth(): SpeechSynthesis | null {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return null;
  return window.speechSynthesis ?? null;
}

/**
 * Returns ONLY strictly local OS voices (`localService === true`).
 * Cloud/network voices (`localService === false`) are always excluded.
 */
export function getLocalOnlyVoices(synthOverride?: Pick<SpeechSynthesis, "getVoices"> | null): OfflineVoiceInfo[] {
  const synth = synthOverride !== undefined ? synthOverride : getSynth();
  if (!synth || typeof synth.getVoices !== "function") return [];
  return synth
    .getVoices()
    .filter((v) => v.localService === true)
    .map((v) => ({ name: v.name, lang: v.lang, localService: true }));
}

export async function waitForLocalVoices(
  timeoutMs = 800,
  synthOverride?: SpeechSynthesis | null
): Promise<OfflineVoiceInfo[]> {
  const synth = synthOverride !== undefined ? synthOverride : getSynth();
  if (!synth) return [];
  const immediate = getLocalOnlyVoices(synth);
  if (immediate.length > 0) return immediate;

  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve(getLocalOnlyVoices(synth));
    };
    const timer = setTimeout(finish, timeoutMs);
    if ("onvoiceschanged" in synth) {
      const prev = synth.onvoiceschanged;
      synth.onvoiceschanged = (ev: Event) => {
        if (typeof prev === "function") prev.call(synth, ev);
        clearTimeout(timer);
        finish();
      };
    } else {
      clearTimeout(timer);
      finish();
    }
  });
}

export function pickLocalVoice(
  voices: SpeechSynthesisVoice[],
  preferredLang: "en-IN" | "hi-IN" | "en-US" | string
): SpeechSynthesisVoice | null {
  const localOnly = voices.filter((v) => v.localService === true);
  if (localOnly.length === 0) return null;

  const langLower = preferredLang.toLowerCase();
  const baseLang = langLower.split("-")[0];

  return (
    localOnly.find((v) => v.lang.toLowerCase() === langLower) ??
    localOnly.find((v) => v.lang.toLowerCase().startsWith(`${baseLang}-`) || v.lang.toLowerCase() === baseLang) ??
    localOnly.find((v) => v.lang.toLowerCase().startsWith("en")) ??
    localOnly[0] ??
    null
  );
}

export async function speakOffline(
  text: string,
  options: {
    enabled: boolean;
    lang?: string;
    synthOverride?: SpeechSynthesis | null;
  }
): Promise<OfflineTtsResult> {
  if (!options.enabled) {
    return { ok: true, detail: "Offline voice feedback is muted." };
  }
  const cleanText = text.trim();
  if (!cleanText) {
    return { ok: false, detail: "Nothing to speak." };
  }

  const synth = options.synthOverride !== undefined ? options.synthOverride : getSynth();
  if (!synth || typeof synth.getVoices !== "function") {
    return { ok: false, detail: "Local speechSynthesis API is unavailable in this browser." };
  }

  // Wait briefly for async voice loading if needed
  let voices = synth.getVoices().filter((v) => v.localService === true);
  if (voices.length === 0) {
    await waitForLocalVoices(500, synth);
    voices = synth.getVoices().filter((v) => v.localService === true);
  }

  const chosen = pickLocalVoice(voices, options.lang ?? "en-IN");
  if (!chosen) {
    return {
      ok: false,
      detail: "No local offline TTS voice installed (cloud voices are disabled).",
    };
  }

  if (typeof SpeechSynthesisUtterance === "undefined") {
    return { ok: false, detail: "Local speechSynthesis API is unavailable in this browser." };
  }

  try {
    synth.cancel();
    const utter = new SpeechSynthesisUtterance(cleanText);
    utter.voice = chosen;
    utter.lang = chosen.lang;
    utter.rate = 1.05;
    synth.speak(utter);
    return {
      ok: true,
      detail: `Spoke locally via "${chosen.name}" (${chosen.lang})`,
      voiceName: chosen.name,
    };
  } catch (err) {
    return {
      ok: false,
      detail: `Local TTS error: ${(err as Error).message || "failed"}`,
    };
  }
}

export function stopOfflineSpeech(synthOverride?: SpeechSynthesis | null): void {
  const synth = synthOverride !== undefined ? synthOverride : getSynth();
  try {
    synth?.cancel();
  } catch {
    // ignore
  }
}
