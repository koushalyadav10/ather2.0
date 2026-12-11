export type VoiceState =
  | "idle"
  | "requesting_permission"
  | "listening"
  | "processing"
  | "review"
  | "error";

export type VoiceLanguage = "en-IN" | "hi-IN" | "en-US";

export const VOICE_LANGUAGES: { code: VoiceLanguage; label: string }[] = [
  { code: "en-IN", label: "Hinglish / English (India)" },
  { code: "hi-IN", label: "Hindi (हिन्दी)" },
  { code: "en-US", label: "English (US)" },
];

export const VOICE_PRIVACY_DISCLOSURE =
  "Speech-to-Text uses the browser Web Speech API, which may process audio on browser vendor speech servers (e.g., Google in Chrome). Audio is never sent to Gemini; only the reviewed text transcript and sanitized page context are sent.";

export interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onresult: ((event: SpeechRecognitionResultEventLike) => void) | null;
  onerror: ((event: { error?: string; message?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

export interface SpeechRecognitionResultEventLike {
  resultIndex?: number;
  results: ArrayLike<
    ArrayLike<{ transcript: string; confidence?: number }> & { isFinal?: boolean }
  >;
}

export type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

export function getSpeechRecognitionCtor(
  win: Record<string, unknown> | undefined = typeof window !== "undefined"
    ? (window as unknown as Record<string, unknown>)
    : undefined
): SpeechRecognitionCtor | null {
  if (!win) return null;
  const ctor = win.SpeechRecognition ?? win.webkitSpeechRecognition;
  return typeof ctor === "function" ? (ctor as SpeechRecognitionCtor) : null;
}

export function isSpeechRecognitionSupported(): boolean {
  return getSpeechRecognitionCtor() !== null;
}

export function mapSpeechError(errorCode: string | undefined): string {
  switch (errorCode) {
    case "not-allowed":
    case "service-not-allowed":
      return "Microphone permission denied. Allow microphone access for this extension in browser settings, or use text input.";
    case "no-speech":
      return "No speech detected. Please speak clearly and try again.";
    case "audio-capture":
      return "No working microphone found. Check your audio input device.";
    case "network":
      return "Speech recognition network error. Web Speech API requires internet connectivity; text input is still available.";
    case "aborted":
      return "Voice capture cancelled.";
    case "language-not-supported":
      return "Selected voice language is not supported by this browser.";
    default:
      return errorCode
        ? `Voice recognition error (${errorCode}). You can still type your command.`
        : "Voice recognition failed. You can still type your command.";
  }
}

export function isTranscriptUnclear(transcript: string, confidence?: number): boolean {
  const trimmed = transcript.trim();
  if (trimmed.length < 2) return true;
  if (typeof confidence === "number" && confidence > 0 && confidence < 0.55) {
    return true;
  }
  return false;
}

/**
 * Collapses accidental duplicate/overlapping Web Speech API transcripts such as
 * "video ko 30 second aur Piche karo video ko 30 second Piche karo" or
 * "refresh the tab refresh the tab", while preserving genuinely distinct compound clauses.
 */
export function deduplicateTranscript(raw: string): string {
  const cleaned = raw.trim().replace(/\s+/g, " ");
  const words = cleaned.split(" ");
  if (words.length < 4) return cleaned;

  const normWord = (w: string) => w.toLowerCase().replace(/[^a-z0-9\u0900-\u097f]/g, "");
  const nWords = words.map(normWord);

  // Check exact or near-duplicate two-part repetition (e.g. partial + final concatenated by ASR)
  const minSplit = Math.max(2, Math.floor(words.length * 0.35));
  const maxSplit = Math.min(words.length - 2, Math.ceil(words.length * 0.65));
  for (let mid = minSplit; mid <= maxSplit; mid++) {
    const left = nWords.slice(0, mid);
    const right = nWords.slice(mid);
    if (Math.abs(left.length - right.length) > 2) continue;

    // Exact match
    if (left.length === right.length && left.every((w, i) => w === right[i])) {
      return words.slice(0, mid).join(" ");
    }

    // High overlap (>= 75%) and same numeric values -> overlapping partial/final duplicate
    const leftNums = left.filter((w) => /^\d+$/.test(w)).join(",");
    const rightNums = right.filter((w) => /^\d+$/.test(w)).join(",");
    if (leftNums !== rightNums) continue;

    const rightSet = new Set(right);
    const shared = left.filter((w) => w && rightSet.has(w)).length;
    const ratio = shared / Math.max(left.length, right.length);
    if (ratio >= 0.75) {
      return words.slice(mid).join(" ");
    }
  }

  return cleaned;
}

export interface VoiceSessionCallbacks {
  onStateChange: (state: VoiceState) => void;
  onInterim: (text: string) => void;
  onResult: (transcript: string, confidence: number | undefined, unclear: boolean) => void;
  onError: (message: string, code?: string) => void;
}

export interface VoiceSessionController {
  start: (lang: VoiceLanguage, options?: { continuous?: boolean }) => void;
  stop: () => void;
  cancel: () => void;
}

export function createVoiceSession(
  callbacks: VoiceSessionCallbacks,
  ctorOverride?: SpeechRecognitionCtor | null
): VoiceSessionController {
  let recognition: SpeechRecognitionLike | null = null;
  let cancelled = false;
  let manuallyStopped = false;
  let isContinuous = false;
  let activeLang: VoiceLanguage = "en-IN";
  let processedFinalCount = 0;
  let finalTranscript = "";
  let latestInterim = "";
  let finalConfidence: number | undefined;
  let lastEmittedNorm = "";
  let lastEmittedAt = 0;
  let activeSeq = 0;

  const cleanup = () => {
    if (recognition) {
      recognition.onstart = null;
      recognition.onresult = null;
      recognition.onerror = null;
      recognition.onend = null;
      recognition = null;
    }
  };

  const startInternal = (
    Ctor: SpeechRecognitionCtor,
    lang: VoiceLanguage,
    continuous: boolean,
    isAutoResume = false
  ) => {
    if (recognition) {
      try {
        recognition.abort();
      } catch {
        // ignore
      }
      cleanup();
    }

    cancelled = false;
    if (!isAutoResume) manuallyStopped = false;
    isContinuous = continuous;
    activeLang = lang;
    processedFinalCount = 0;
    finalTranscript = "";
    latestInterim = "";
    finalConfidence = undefined;
    const mySeq = ++activeSeq;

    try {
      const rec = new Ctor();
      recognition = rec;
      // Never enable continuous listening by default; user must explicitly opt in.
      rec.continuous = isContinuous;
      rec.interimResults = true;
      rec.maxAlternatives = 1;
      rec.lang = lang;

      if (!isAutoResume) {
        callbacks.onStateChange("requesting_permission");
      }

      rec.onstart = () => {
        if (cancelled || mySeq !== activeSeq) return;
        callbacks.onStateChange("listening");
      };

      rec.onresult = (event) => {
        if (cancelled || mySeq !== activeSeq) return;
        let finals = "";
        let interims = "";
        let conf: number | undefined;

        if (isContinuous) {
          for (let i = processedFinalCount; i < event.results.length; i++) {
            const res = event.results[i];
            const alt = res?.[0];
            if (!alt?.transcript) continue;
            if (res.isFinal) {
              const segment = deduplicateTranscript(alt.transcript.trim());
              const segConf =
                typeof alt.confidence === "number" && alt.confidence > 0 ? alt.confidence : undefined;
              processedFinalCount = i + 1;
              const segNorm = segment.toLowerCase();
              const now = Date.now();
              if (segment && !(segNorm === lastEmittedNorm && now - lastEmittedAt < 2500)) {
                lastEmittedNorm = segNorm;
                lastEmittedAt = now;
                callbacks.onResult(segment, segConf, isTranscriptUnclear(segment, segConf));
              }
            } else {
              interims += (interims ? " " : "") + alt.transcript.trim();
            }
          }
          latestInterim = interims;
          callbacks.onInterim(latestInterim);
          return;
        }

        for (let i = 0; i < event.results.length; i++) {
          const res = event.results[i];
          const alt = res?.[0];
          if (!alt?.transcript) continue;
          if (res.isFinal) {
            const seg = alt.transcript.trim();
            if (seg && (!finals || finals.toLowerCase() !== seg.toLowerCase())) {
              finals += (finals ? " " : "") + seg;
            }
            if (typeof alt.confidence === "number" && alt.confidence > 0) {
              conf = alt.confidence;
            }
          } else {
            interims += (interims ? " " : "") + alt.transcript.trim();
          }
        }

        if (finals) finalTranscript = deduplicateTranscript(finals);
        if (conf !== undefined) finalConfidence = conf;
        latestInterim = interims;
        callbacks.onInterim((finalTranscript + " " + latestInterim).trim());
      };

      rec.onerror = (event) => {
        if (mySeq !== activeSeq) return;
        if (cancelled || event.error === "aborted") {
          cleanup();
          callbacks.onStateChange("idle");
          return;
        }
        // In continuous mode, ignore transient no-speech timeout and let onend auto-resume
        if (isContinuous && event.error === "no-speech" && !manuallyStopped) {
          return;
        }
        const msg = mapSpeechError(event.error);
        cleanup();
        callbacks.onStateChange("error");
        callbacks.onError(msg, event.error);
      };

      rec.onend = () => {
        if (mySeq !== activeSeq) return;
        const text = (finalTranscript || latestInterim).trim();
        const conf = finalConfidence;
        cleanup();
        if (cancelled) {
          callbacks.onStateChange("idle");
          return;
        }
        if (isContinuous) {
          if (!manuallyStopped) {
            startInternal(Ctor, activeLang, true, true);
            return;
          }
          if (latestInterim.trim()) {
            const flushed = deduplicateTranscript(latestInterim.trim());
            const fNorm = flushed.toLowerCase();
            if (flushed && fNorm !== lastEmittedNorm) {
              lastEmittedNorm = fNorm;
              lastEmittedAt = Date.now();
              callbacks.onResult(flushed, conf, isTranscriptUnclear(flushed, conf));
            }
          }
          callbacks.onInterim("");
          callbacks.onStateChange("idle");
          return;
        }
        if (!text) {
          callbacks.onStateChange("error");
          callbacks.onError(mapSpeechError("no-speech"), "no-speech");
          return;
        }
        callbacks.onStateChange("review");
        callbacks.onResult(text, conf, isTranscriptUnclear(text, conf));
      };

      rec.start();
    } catch (err) {
      cleanup();
      callbacks.onStateChange("error");
      callbacks.onError(
        `Could not start microphone: ${(err as Error).message || "unknown error"}`,
        "start-failed"
      );
    }
  };

  return {
    start(lang: VoiceLanguage, options?: { continuous?: boolean }) {
      const Ctor = ctorOverride !== undefined ? ctorOverride : getSpeechRecognitionCtor();
      if (!Ctor) {
        callbacks.onStateChange("error");
        callbacks.onError(
          "Speech-to-Text is not supported in this browser. Text input remains available.",
          "unsupported"
        );
        return;
      }
      startInternal(Ctor, lang, Boolean(options?.continuous), false);
    },

    stop() {
      manuallyStopped = true;
      if (!recognition) {
        callbacks.onStateChange("idle");
        return;
      }
      callbacks.onStateChange("processing");
      try {
        recognition.stop();
      } catch {
        cleanup();
        callbacks.onStateChange("idle");
      }
    },

    cancel() {
      cancelled = true;
      manuallyStopped = true;
      if (recognition) {
        try {
          recognition.abort();
        } catch {
          // ignore
        }
        cleanup();
      }
      callbacks.onInterim("");
      callbacks.onStateChange("idle");
    },
  };
}
