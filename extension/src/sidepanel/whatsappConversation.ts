import type { Action, ActionResult } from "../shared/types";
import { deduplicateTranscript } from "./voiceAssistant";

export type WhatsAppConvMode = "dictation" | "hands_free_auto_send";

export type WhatsAppConvStatus =
  | "idle"
  | "listening"
  | "processing"
  | "draft_ready"
  | "sending"
  | "sent"
  | "error";

export type ConversationControlPhrase =
  | "STOP_LISTENING"
  | "PAUSE_LISTENING"
  | "RESUME_LISTENING"
  | "CANCEL_MESSAGE"
  | "SEND_NOW"
  | "DISABLE_AUTO_SEND"
  | "EXIT_CONVERSATION_MODE";

export interface WhatsAppConversationState {
  active: boolean;
  mode: WhatsAppConvMode;
  status: WhatsAppConvStatus;
  lockedRecipient: string | null;
  draft: string;
  lastTranscript: string;
  countdownMs: number;
  silenceMs: number;
  paused: boolean;
  error: string;
}

/**
 * Deterministic, contextual separation between WhatsApp dictation content and
 * explicit conversation control phrases. Ordinary speech (including words like
 * "batao", "open", "search") is NEVER treated as a browser command here.
 */
export function classifyConversationUtterance(
  raw: string
):
  | { kind: "control"; control: ConversationControlPhrase }
  | { kind: "dictation"; text: string } {
  const norm = raw
    .trim()
    .replace(/[.!?।]+$/g, "")
    .replace(/\s+/g, " ")
    .toLowerCase();

  if (/^(?:stop\s+listening|listening\s+band\s*(?:karo|kro)?)$/i.test(norm)) {
    return { kind: "control", control: "STOP_LISTENING" };
  }
  if (/^(?:pause\s+listening|listening\s+pause\s*(?:karo|kro)?)$/i.test(norm)) {
    return { kind: "control", control: "PAUSE_LISTENING" };
  }
  if (/^(?:resume\s+listening|listening\s+(?:chalu|resume)\s*(?:karo|kro)?)$/i.test(norm)) {
    return { kind: "control", control: "RESUME_LISTENING" };
  }
  if (/^(?:cancel\s+(?:message|draft)|message\s+cancel\s*(?:karo|kro)?)$/i.test(norm)) {
    return { kind: "control", control: "CANCEL_MESSAGE" };
  }
  if (/^(?:send\s+now|abhi\s+bhej\s*do|bhej\s*do)$/i.test(norm)) {
    return { kind: "control", control: "SEND_NOW" };
  }
  if (/^(?:disable\s+auto[\s-]?send|auto[\s-]?send\s+(?:off|band)\s*(?:karo|kro)?)$/i.test(norm)) {
    return { kind: "control", control: "DISABLE_AUTO_SEND" };
  }
  if (/^(?:exit\s+conversation\s+mode|close\s+conversation\s+mode|conversation\s+mode\s+(?:band|off)\s*(?:karo|kro)?)$/i.test(norm)) {
    return { kind: "control", control: "EXIT_CONVERSATION_MODE" };
  }

  return { kind: "dictation", text: raw.trim() };
}

export interface WhatsAppConversationDeps {
  sendWhatsAppAction: (action: Extract<Action, { type: "WHATSAPP_ACTION" }>) => Promise<ActionResult>;
  onStateChange: (state: WhatsAppConversationState) => void;
  onLog: (line: string) => void;
  onControl?: (control: ConversationControlPhrase) => void;
  silenceMs?: number;
}

export class WhatsAppConversationEngine {
  private state: WhatsAppConversationState;
  private deps: WhatsAppConversationDeps;
  private silenceTimer: ReturnType<typeof setTimeout> | null = null;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private sendingLock = false;

  constructor(deps: WhatsAppConversationDeps) {
    this.deps = deps;
    this.state = {
      active: false,
      mode: "dictation", // Safe default: never auto-send silently
      status: "idle",
      lockedRecipient: null,
      draft: "",
      lastTranscript: "",
      countdownMs: 0,
      silenceMs: deps.silenceMs ?? 2000,
      paused: false,
      error: "",
    };
  }

  getState(): WhatsAppConversationState {
    return { ...this.state };
  }

  private emit() {
    this.deps.onStateChange({ ...this.state });
  }

  private clearTimers() {
    if (this.silenceTimer) {
      clearTimeout(this.silenceTimer);
      this.silenceTimer = null;
    }
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    this.state.countdownMs = 0;
  }

  async activate(): Promise<boolean> {
    this.clearTimers();
    const res = await this.deps.sendWhatsAppAction({
      type: "WHATSAPP_ACTION",
      op: "verify_chat",
    });
    const recipient = typeof res.data?.recipient === "string" ? res.data.recipient.trim() : "";
    if (!res.ok || !recipient) {
      this.state.active = false;
      this.state.status = "error";
      this.state.error = res.detail || "Open a WhatsApp chat first before activating Conversation Mode.";
      this.emit();
      return false;
    }
    this.state.active = true;
    this.state.lockedRecipient = recipient;
    this.state.status = "listening";
    this.state.paused = false;
    this.state.error = "";
    this.state.draft = typeof res.data?.composerText === "string" ? res.data.composerText : "";
    this.deps.onLog(`WA CONV -> Activated for locked recipient "${recipient}" (mode=${this.state.mode})`);
    this.emit();
    return true;
  }

  deactivate() {
    this.clearTimers();
    this.state.active = false;
    this.state.status = "idle";
    this.state.lockedRecipient = null;
    this.state.paused = false;
    this.state.error = "";
    this.deps.onLog("WA CONV -> Exited WhatsApp Conversation Mode");
    this.emit();
  }

  setMode(mode: WhatsAppConvMode) {
    this.state.mode = mode;
    if (mode !== "hands_free_auto_send") {
      this.clearTimers();
    }
    this.deps.onLog(`WA CONV -> Mode switched to ${mode}`);
    this.emit();
  }

  setSilenceMs(ms: number) {
    this.state.silenceMs = Math.max(500, Math.min(10000, Math.round(ms)));
    this.emit();
  }

  onInterimSpeech() {
    if (!this.state.active || this.state.paused) return;
    if (this.silenceTimer || this.state.countdownMs > 0) {
      this.clearTimers();
      this.state.status = this.state.draft ? "draft_ready" : "listening";
      this.emit();
    }
  }

  async onFinalSpeech(rawTranscript: string, unclear = false): Promise<void> {
    if (!this.state.active) return;

    const deduped = deduplicateTranscript(rawTranscript);
    if (!deduped) return;

    const classified = classifyConversationUtterance(deduped);
    if (classified.kind === "control") {
      this.deps.onLog(`WA CONV CONTROL -> ${classified.control}`);
      switch (classified.control) {
        case "PAUSE_LISTENING":
          this.clearTimers();
          this.state.paused = true;
          this.state.status = "idle";
          this.emit();
          break;
        case "RESUME_LISTENING":
          this.state.paused = false;
          this.state.status = this.state.draft ? "draft_ready" : "listening";
          this.emit();
          break;
        case "STOP_LISTENING":
          this.clearTimers();
          this.state.paused = true;
          this.state.status = "idle";
          this.emit();
          break;
        case "CANCEL_MESSAGE":
          await this.cancelDraft();
          break;
        case "SEND_NOW":
          await this.sendDraft();
          break;
        case "DISABLE_AUTO_SEND":
          this.setMode("dictation");
          break;
        case "EXIT_CONVERSATION_MODE":
          this.deactivate();
          break;
      }
      this.deps.onControl?.(classified.control);
      return;
    }

    if (this.state.paused) return;

    this.clearTimers();
    this.state.status = "processing";
    this.state.lastTranscript = classified.text;
    this.state.error = "";
    this.emit();

    const combined = this.state.draft
      ? `${this.state.draft} ${classified.text}`.trim()
      : classified.text;

    if (unclear) {
      // Keep uncertain transcript as draft; NEVER auto-send uncertain speech.
      this.state.draft = combined;
      this.state.status = "draft_ready";
      this.state.error = "Uncertain speech recognition — kept as draft, not auto-sent.";
      if (this.state.lockedRecipient) {
        await this.deps.sendWhatsAppAction({
          type: "WHATSAPP_ACTION",
          op: "insert_draft",
          text: combined,
          expectedRecipient: this.state.lockedRecipient,
        });
      }
      this.deps.onLog(`WA CONV -> Uncertain transcript kept as draft: "${combined}"`);
      this.emit();
      return;
    }

    const res = await this.deps.sendWhatsAppAction({
      type: "WHATSAPP_ACTION",
      op: "insert_draft",
      text: combined,
      expectedRecipient: this.state.lockedRecipient ?? undefined,
    });

    if (!res.ok) {
      this.state.status = "error";
      this.state.error = res.detail;
      this.deps.onLog(`WA CONV -> Draft insert failed: ${res.detail}`);
      this.emit();
      return;
    }

    this.state.draft = combined;
    this.state.status = "draft_ready";
    this.deps.onLog(`WA CONV -> Draft ready for "${this.state.lockedRecipient}": "${combined}"`);

    if (this.state.mode === "hands_free_auto_send") {
      this.startSilenceCountdown();
    } else {
      this.emit();
    }
  }

  private startSilenceCountdown() {
    this.clearTimers();
    const total = this.state.silenceMs;
    const deadline = Date.now() + total;
    this.state.countdownMs = total;
    this.emit();

    this.tickTimer = setInterval(() => {
      const rem = Math.max(0, deadline - Date.now());
      this.state.countdownMs = rem;
      this.emit();
    }, 100);

    this.silenceTimer = setTimeout(() => {
      this.clearTimers();
      void this.sendDraft();
    }, total);
  }

  async sendDraft(): Promise<boolean> {
    if (this.sendingLock) return false;
    this.clearTimers();
    if (!this.state.active || !this.state.lockedRecipient) return false;
    if (!this.state.draft.trim()) {
      this.state.error = "Draft is empty — nothing to send.";
      this.emit();
      return false;
    }

    this.sendingLock = true;
    this.state.status = "sending";
    this.state.error = "";
    this.emit();

    try {
      const res = await this.deps.sendWhatsAppAction({
        type: "WHATSAPP_ACTION",
        op: "send_verified",
        expectedRecipient: this.state.lockedRecipient,
      });
      if (res.ok && res.verified) {
        this.deps.onLog(`WA CONV -> Verified sent to "${this.state.lockedRecipient}": "${this.state.draft}"`);
        this.state.draft = "";
        this.state.status = "sent";
        this.emit();
        return true;
      }
      this.state.status = "error";
      this.state.error = res.detail || "Message send could not be verified.";
      this.deps.onLog(`WA CONV -> Send unverified/failed: ${this.state.error}`);
      this.emit();
      return false;
    } finally {
      this.sendingLock = false;
    }
  }

  async cancelDraft(): Promise<void> {
    this.clearTimers();
    this.state.draft = "";
    this.state.error = "";
    if (this.state.lockedRecipient) {
      await this.deps.sendWhatsAppAction({
        type: "WHATSAPP_ACTION",
        op: "clear_composer",
        expectedRecipient: this.state.lockedRecipient,
      });
    }
    this.state.status = this.state.active && !this.state.paused ? "listening" : "idle";
    this.deps.onLog("WA CONV -> Draft cancelled and composer cleared");
    this.emit();
  }

  dispose() {
    this.clearTimers();
  }
}
