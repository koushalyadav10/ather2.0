export const SUPPORTED_GEMINI_MODELS = [
  "gemini-3.8-flash",
  "gemini-3.0-flash",
  "gemini-2.5-flash",
  "gemini-2.0-flash",
  "gemini-2.5-pro",
] as const;

export type GeminiModelId = (typeof SUPPORTED_GEMINI_MODELS)[number] | string;

export interface GeminiSettings {
  apiKey: string;
  model: GeminiModelId;
}

export const DEFAULT_GEMINI_MODEL: GeminiModelId = "gemini-3.8-flash";
const STORAGE_KEY_API = "aethera_gemini_api_key";
const STORAGE_KEY_MODEL = "aethera_gemini_model";
const STORAGE_KEY_VOICE_LANG = "aethera_voice_lang";
const STORAGE_KEY_VOICE_BACKEND = "aethera_voice_backend";

export interface VoicePreferences {
  voiceLang: "en-IN" | "hi-IN" | "en-US";
  voiceBackend: "native" | "webspeech";
}

export async function loadVoicePreferences(): Promise<VoicePreferences> {
  const validLang = (v: unknown): v is VoicePreferences["voiceLang"] =>
    v === "en-IN" || v === "hi-IN" || v === "en-US";
  const validBackend = (v: unknown): v is VoicePreferences["voiceBackend"] =>
    v === "native" || v === "webspeech";

  if (hasChromeStorage()) {
    const res = await chrome.storage.local.get([STORAGE_KEY_VOICE_LANG, STORAGE_KEY_VOICE_BACKEND]);
    return {
      voiceLang: validLang(res[STORAGE_KEY_VOICE_LANG]) ? res[STORAGE_KEY_VOICE_LANG] : "en-IN",
      voiceBackend: validBackend(res[STORAGE_KEY_VOICE_BACKEND]) ? res[STORAGE_KEY_VOICE_BACKEND] : "native",
    };
  }
  const l = memoryFallback.get(STORAGE_KEY_VOICE_LANG);
  const b = memoryFallback.get(STORAGE_KEY_VOICE_BACKEND);
  return {
    voiceLang: validLang(l) ? l : "en-IN",
    voiceBackend: validBackend(b) ? b : "native",
  };
}

export async function saveVoicePreferences(prefs: Partial<VoicePreferences>): Promise<VoicePreferences> {
  const cur = await loadVoicePreferences();
  const next: VoicePreferences = {
    voiceLang: prefs.voiceLang ?? cur.voiceLang,
    voiceBackend: prefs.voiceBackend ?? cur.voiceBackend,
  };
  if (hasChromeStorage()) {
    await chrome.storage.local.set({
      [STORAGE_KEY_VOICE_LANG]: next.voiceLang,
      [STORAGE_KEY_VOICE_BACKEND]: next.voiceBackend,
    });
  } else {
    memoryFallback.set(STORAGE_KEY_VOICE_LANG, next.voiceLang);
    memoryFallback.set(STORAGE_KEY_VOICE_BACKEND, next.voiceBackend);
  }
  return next;
}

const memoryFallback = new Map<string, string>();

function hasChromeStorage(): boolean {
  return typeof chrome !== "undefined" && Boolean(chrome.storage?.local);
}

export async function loadGeminiSettings(): Promise<GeminiSettings> {
  if (hasChromeStorage()) {
    const res = await chrome.storage.local.get([STORAGE_KEY_API, STORAGE_KEY_MODEL]);
    return {
      apiKey: typeof res[STORAGE_KEY_API] === "string" ? res[STORAGE_KEY_API].trim() : "",
      model:
        typeof res[STORAGE_KEY_MODEL] === "string" && res[STORAGE_KEY_MODEL].trim()
          ? res[STORAGE_KEY_MODEL].trim()
          : DEFAULT_GEMINI_MODEL,
    };
  }
  return {
    apiKey: memoryFallback.get(STORAGE_KEY_API) ?? "",
    model: memoryFallback.get(STORAGE_KEY_MODEL) ?? DEFAULT_GEMINI_MODEL,
  };
}

export async function saveGeminiSettings(settings: Partial<GeminiSettings>): Promise<GeminiSettings> {
  const cur = await loadGeminiSettings();
  const next: GeminiSettings = {
    apiKey: settings.apiKey !== undefined ? settings.apiKey.trim() : cur.apiKey,
    model: settings.model !== undefined && settings.model.trim() ? settings.model.trim() : cur.model,
  };

  if (hasChromeStorage()) {
    await chrome.storage.local.set({
      [STORAGE_KEY_API]: next.apiKey,
      [STORAGE_KEY_MODEL]: next.model,
    });
  } else {
    memoryFallback.set(STORAGE_KEY_API, next.apiKey);
    memoryFallback.set(STORAGE_KEY_MODEL, next.model);
  }
  return next;
}

export async function clearGeminiApiKey(): Promise<void> {
  if (hasChromeStorage()) {
    await chrome.storage.local.remove(STORAGE_KEY_API);
  } else {
    memoryFallback.delete(STORAGE_KEY_API);
  }
}

export interface KeyValidationResult {
  valid: boolean;
  detail: string;
}

/**
 * Validates a Gemini API key by querying the model metadata endpoint (no prompt cost).
 * Never logs or returns the API key string.
 */
export async function validateGeminiApiKey(
  apiKey: string,
  model: string = DEFAULT_GEMINI_MODEL,
  fetchFn: typeof fetch = fetch,
  timeoutMs = 10_000
): Promise<KeyValidationResult> {
  const key = apiKey.trim();
  if (!key) return { valid: false, detail: "API key is empty." };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}?key=${encodeURIComponent(key)}`;
    const resp = await fetchFn(url, { method: "GET", signal: ctrl.signal });
    if (resp.ok) {
      const meta = (await resp.json().catch(() => ({}))) as { supportedGenerationMethods?: string[] };
      if (
        Array.isArray(meta.supportedGenerationMethods) &&
        !meta.supportedGenerationMethods.includes("generateContent")
      ) {
        return {
          valid: false,
          detail: `Model "${model}" does not support generateContent. Choose another model.`,
        };
      }
      return { valid: true, detail: `Connected (${model})` };
    }
    if (resp.status === 404) {
      return {
        valid: false,
        detail: `Model "${model}" not found (HTTP 404). Try gemini-2.0-flash or gemini-1.5-flash.`,
      };
    }
    if (resp.status === 400 || resp.status === 401 || resp.status === 403) {
      return { valid: false, detail: `Invalid or unauthorized API key (HTTP ${resp.status}).` };
    }
    if (resp.status === 429) {
      return { valid: false, detail: "Rate limit exceeded (HTTP 429). Key format accepted, retry shortly." };
    }
    return { valid: false, detail: `Gemini API returned HTTP ${resp.status}.` };
  } catch (err) {
    if ((err as Error).name === "AbortError") {
      return { valid: false, detail: "Validation request timed out." };
    }
    return { valid: false, detail: `Network error while validating key: ${(err as Error).message}` };
  } finally {
    clearTimeout(timer);
  }
}
