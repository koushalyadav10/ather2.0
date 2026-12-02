import { describe, expect, it, vi } from "vitest";
import { getLocalOnlyVoices, pickLocalVoice, speakOffline } from "../src/voice/offlineTts";

describe("Stage 2: Offline TTS (localService === true only)", () => {
  it("filters out cloud voices and never falls back to cloud TTS", async () => {
    const cloudOnlySynth = {
      getVoices: () => [
        { name: "Google हिन्दी", lang: "hi-IN", localService: false },
        { name: "Google US English", lang: "en-US", localService: false },
      ] as unknown as SpeechSynthesisVoice[],
      speak: vi.fn(),
      cancel: vi.fn(),
    } as unknown as SpeechSynthesis;

    expect(getLocalOnlyVoices(cloudOnlySynth)).toEqual([]);

    const res = await speakOffline("Form filled", {
      enabled: true,
      lang: "en-IN",
      synthOverride: cloudOnlySynth,
    });
    expect(res.ok).toBe(false);
    expect(res.detail).toMatch(/no local offline tts voice/i);
    expect((cloudOnlySynth as any).speak).not.toHaveBeenCalled();
  });

  it("picks matching local Hindi or English voice when installed", () => {
    const voices = [
      { name: "Google Cloud Voice", lang: "hi-IN", localService: false },
      { name: "Microsoft Heera", lang: "en-IN", localService: true },
      { name: "Microsoft Kalpana", lang: "hi-IN", localService: true },
    ] as unknown as SpeechSynthesisVoice[];

    expect(pickLocalVoice(voices, "hi-IN")?.name).toBe("Microsoft Kalpana");
    expect(pickLocalVoice(voices, "en-IN")?.name).toBe("Microsoft Heera");
  });

  it("respects mute/disabled state", async () => {
    const res = await speakOffline("Hello", { enabled: false });
    expect(res.ok).toBe(true);
    expect(res.detail).toMatch(/muted/i);
  });
});
