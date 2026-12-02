import { describe, expect, it } from "vitest";
import {
  createVoiceSession,
  getSpeechRecognitionCtor,
  isTranscriptUnclear,
  mapSpeechError,
  type SpeechRecognitionLike,
  type VoiceState,
} from "../src/sidepanel/voiceAssistant";

class MockSpeechRecognition implements SpeechRecognitionLike {
  lang = "en-IN";
  continuous = true;
  interimResults = false;
  maxAlternatives = 1;
  onstart: (() => void) | null = null;
  onresult: ((event: any) => void) | null = null;
  onerror: ((event: { error?: string }) => void) | null = null;
  onend: (() => void) | null = null;
  started = false;
  stopped = false;
  aborted = false;

  start() {
    this.started = true;
    this.onstart?.();
  }
  stop() {
    this.stopped = true;
    this.onend?.();
  }
  abort() {
    this.aborted = true;
    this.onerror?.({ error: "aborted" });
  }
}

describe("voiceAssistant", () => {
  it("detects SpeechRecognition and webkitSpeechRecognition", () => {
    expect(getSpeechRecognitionCtor({})).toBeNull();
    expect(getSpeechRecognitionCtor({ SpeechRecognition: MockSpeechRecognition })).toBe(MockSpeechRecognition);
    expect(getSpeechRecognitionCtor({ webkitSpeechRecognition: MockSpeechRecognition })).toBe(MockSpeechRecognition);
  });

  it("maps speech errors to actionable user messages", () => {
    expect(mapSpeechError("not-allowed")).toMatch(/permission denied/i);
    expect(mapSpeechError("no-speech")).toMatch(/no speech/i);
    expect(mapSpeechError("audio-capture")).toMatch(/microphone/i);
    expect(mapSpeechError("network")).toMatch(/network/i);
  });

  it("flags short or low-confidence transcripts as unclear", () => {
    expect(isTranscriptUnclear("")).toBe(true);
    expect(isTranscriptUnclear("a")).toBe(true);
    expect(isTranscriptUnclear("Male select karo", 0.4)).toBe(true);
    expect(isTranscriptUnclear("Male select karo", 0.88)).toBe(false);
    expect(isTranscriptUnclear("Male select karo")).toBe(false);
  });

  it("handles unsupported browser gracefully", () => {
    const states: VoiceState[] = [];
    let errMsg = "";
    const session = createVoiceSession(
      {
        onStateChange: (s) => states.push(s),
        onInterim: () => {},
        onResult: () => {},
        onError: (msg) => {
          errMsg = msg;
        },
      },
      null
    );

    session.start("en-IN");
    expect(states).toContain("error");
    expect(errMsg).toMatch(/not supported/i);
  });

  it("captures transcript for review and supports stop/cancel without auto-continuous", () => {
    let instance: MockSpeechRecognition | null = null;
    class CapturingMock extends MockSpeechRecognition {
      constructor() {
        super();
        instance = this;
      }
    }

    const states: VoiceState[] = [];
    const interims: string[] = [];
    let finalResult: { text: string; conf?: number; unclear: boolean } | null = null;

    const session = createVoiceSession(
      {
        onStateChange: (s) => states.push(s),
        onInterim: (t) => interims.push(t),
        onResult: (text, conf, unclear) => {
          finalResult = { text, conf, unclear };
        },
        onError: () => {},
      },
      CapturingMock
    );

    session.start("en-IN");
    expect(instance!.continuous).toBe(false);
    expect(instance!.interimResults).toBe(true);
    expect(states).toEqual(["requesting_permission", "listening"]);

    instance!.onresult?.({
      results: [
        Object.assign([{ transcript: "Mera first name Koushal", confidence: 0.91 }], { isFinal: true }),
      ],
    });
    expect(interims.at(-1)).toBe("Mera first name Koushal");

    session.stop();
    expect(finalResult).toEqual({
      text: "Mera first name Koushal",
      conf: 0.91,
      unclear: false,
    });
    expect(states.at(-1)).toBe("review");

    session.start("hi-IN");
    session.cancel();
    expect(states.at(-1)).toBe("idle");
  });

  it("supports opt-in continuous mode firing multiple sequential commands", () => {
    let instance: MockSpeechRecognition | null = null;
    class CapturingMock extends MockSpeechRecognition {
      constructor() {
        super();
        instance = this;
      }
    }

    const results: string[] = [];
    const session = createVoiceSession(
      {
        onStateChange: () => {},
        onInterim: () => {},
        onResult: (text) => results.push(text),
        onError: () => {},
      },
      CapturingMock
    );

    session.start("en-IN", { continuous: true });
    expect(instance!.continuous).toBe(true);

    instance!.onresult?.({
      results: [Object.assign([{ transcript: "name Koushal Yadav", confidence: 0.9 }], { isFinal: true })],
    });
    instance!.onresult?.({
      results: [
        Object.assign([{ transcript: "name Koushal Yadav", confidence: 0.9 }], { isFinal: true }),
        Object.assign([{ transcript: "male", confidence: 0.92 }], { isFinal: true }),
      ],
    });

    expect(results).toEqual(["name Koushal Yadav", "male"]);
    session.stop();
  });
});
