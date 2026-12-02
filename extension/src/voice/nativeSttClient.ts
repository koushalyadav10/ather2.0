export type NativeHostState = "idle" | "listening" | "processing" | "error";

export interface NativeModelStatus {
  ready: boolean;
  model: string;
  modelPath: string;
  sha256Ok: boolean;
  version?: string;
  detail: string;
}

export interface NativeHealthResult {
  ok: boolean;
  hostConnected: boolean;
  modelStatus?: NativeModelStatus;
  detail: string;
}

export type NativeVoiceEvent =
  | { type: "STATUS"; state: NativeHostState; detail?: string }
  | { type: "MODEL_STATUS"; ready: boolean; model: string; modelPath: string; sha256Ok: boolean; version?: string; detail: string }
  | { type: "TRANSCRIPT"; text: string; language?: string; confidence?: number; latencyMs?: number }
  | { type: "ERROR"; code?: string; detail: string };

export async function checkNativeHostHealth(): Promise<NativeHealthResult> {
  if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) {
    return { ok: false, hostConnected: false, detail: "Chrome runtime unavailable." };
  }
  return chrome.runtime.sendMessage({ type: "NATIVE_VOICE_HEALTH" });
}

export async function startNativeListening(options: {
  language: "auto" | "en" | "hi";
  continuous: boolean;
}): Promise<{ ok: boolean; detail: string }> {
  if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) {
    return { ok: false, detail: "Chrome runtime unavailable." };
  }
  return chrome.runtime.sendMessage({
    type: "NATIVE_VOICE_START",
    language: options.language,
    continuous: options.continuous,
  });
}

export async function stopNativeListening(): Promise<{ ok: boolean; detail: string }> {
  if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) {
    return { ok: false, detail: "Chrome runtime unavailable." };
  }
  return chrome.runtime.sendMessage({ type: "NATIVE_VOICE_STOP" });
}

export async function cancelNativeListening(): Promise<{ ok: boolean; detail: string }> {
  if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) {
    return { ok: false, detail: "Chrome runtime unavailable." };
  }
  return chrome.runtime.sendMessage({ type: "NATIVE_VOICE_CANCEL" });
}
