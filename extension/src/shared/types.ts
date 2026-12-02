/** Coordinates are viewport CSS pixels (same as MouseEvent.clientX/Y). */
export type ClickAction = { type: "CLICK"; x: number; y: number };

export type TypeAction = {
  type: "TYPE";
  text: string;
  /** Optional target point. If omitted, the currently focused element is used. */
  x?: number;
  y?: number;
};

export type ScrollAction = { type: "SCROLL"; dy: number; dx?: number };

export type PressAction = { type: "PRESS"; key: string };

/** Find an input by its label/placeholder, then type into it. */
export type TypeIntoAction = { type: "TYPE_INTO"; target: string; text: string; clear?: boolean };

/** Find a button/link/tab by its visible label, then click it. */
export type ClickTargetAction = { type: "CLICK_TARGET"; target: string; titleFilter?: string };

/** Navigate active tab to a validated http/https URL. */
export type NavigateAction = { type: "NAVIGATE"; url: string };

/** Open a new browser tab (optionally to a validated http/https URL). */
export type TabNewAction = { type: "TAB_NEW"; url?: string };

/** Close the currently active tab. */
export type TabCloseAction = { type: "TAB_CLOSE" };

/** Close an open tab matching a title or site query. */
export type TabCloseByQueryAction = { type: "TAB_CLOSE_BY_QUERY"; query: string };

/** Verified WhatsApp Conversation Mode operations (never touches search boxes). */
export type WhatsAppAction = {
  type: "WHATSAPP_ACTION";
  op: "verify_chat" | "insert_draft" | "send_verified" | "clear_composer";
  text?: string;
  expectedRecipient?: string;
};

/** Switch to a 1-based tab index in the current browser window. */
export type TabSwitchAction = { type: "TAB_SWITCH"; index: number };

/** Switch to an existing tab matching a title or site query. */
export type TabSwitchByQueryAction = { type: "TAB_SWITCH_BY_QUERY"; query: string; preferOrdinal?: number };

/** Move to next (+1) or previous (-1) tab in the current window. */
export type TabSwitchRelAction = { type: "TAB_SWITCH_REL"; delta: 1 | -1 };

/** Reload the currently active tab. */
export type TabReloadAction = { type: "TAB_RELOAD" };

/** Navigate browser history backward or forward in the active tab. */
export type HistoryBackAction = { type: "HISTORY_BACK" };
export type HistoryForwardAction = { type: "HISTORY_FORWARD" };

/** Control active video/audio playback in the page. */
export type MediaControlAction = {
  type: "MEDIA_CONTROL";
  command:
    | "play"
    | "pause"
    | "toggle"
    | "next"
    | "previous"
    | "mute"
    | "unmute"
    | "volume_up"
    | "volume_down"
    | "fullscreen"
    | "exit_fullscreen"
    | "theater"
    | "exit_theater"
    | "speed_up"
    | "speed_down"
    | "speed_normal"
    | "set_speed"
    | "seek_forward"
    | "seek_backward"
    | "seek_to"
    | "discover_tracks"
    | "quality_up"
    | "quality_down"
    | "set_quality"
    | "captions"
    | "settings"
    | "focus_player";
  value?: number | string;
};

export type Action =
  | ClickAction
  | TypeAction
  | ScrollAction
  | PressAction
  | TypeIntoAction
  | ClickTargetAction
  | NavigateAction
  | TabNewAction
  | TabCloseAction
  | TabCloseByQueryAction
  | TabSwitchAction
  | TabSwitchByQueryAction
  | TabSwitchRelAction
  | TabReloadAction
  | HistoryBackAction
  | HistoryForwardAction
  | MediaControlAction
  | WhatsAppAction;

export type ActionResult = {
  ok: boolean;
  detail: string;
  verified?: boolean;
  requiresUserGesture?: boolean;
  data?: Record<string, unknown>;
};

/* ---------- Phase 2: privacy types ---------- */

export type PIIType =
  | "AADHAAR"
  | "PAN"
  | "EMAIL"
  | "PHONE"
  | "GEO"
  | "CREDENTIAL"
  | "CARD"
  | "IFSC"
  | "IP"
  | "NAME";

export type Rect = { x: number; y: number; w: number; h: number };

/** One UI element in the sanitized layout. Contains NO raw PII and NO input values. */
export type LayoutNode = {
  id: number;
  tag: string;
  role: string;
  inputType?: string;
  /** Redacted label/text (PII replaced by [TYPE] tokens). */
  text: string;
  /** Viewport CSS pixels. */
  rect: Rect;
  interactive: boolean;
  sensitive: boolean;
  redactions: number;
};

export type SanitizedSnapshot = {
  page: { origin: string; path: string; title: string };
  viewport: { w: number; h: number; dpr: number };
  nodes: LayoutNode[];
  /** Regions (viewport CSS px) that must be blacked out in any screenshot. */
  maskRects: Rect[];
  stats: {
    nodes: number;
    redactedSpans: number;
    maskedRegions: number;
    byType: Record<string, number>;
    nodesTruncated: boolean;
    /** false = the DOM scan hit its safety cap; callers MUST NOT trust masks (fail closed). */
    complete: boolean;
  };
};

export type PreviewResult = {
  ok: boolean;
  detail: string;
  /** Already-redacted PNG data URL. The raw screenshot is never returned. */
  imageDataUrl?: string;
  snapshot?: SanitizedSnapshot;
};

/** Messages: side panel -> background */
export type RunActionMsg = { type: "RUN_ACTION"; action: Action };
export type PingMsg = { type: "PING_ACTIVE_TAB" };
export type PreviewMsg = { type: "GET_SANITIZED_PREVIEW" };
export type ObserveScreenMsg = { type: "OBSERVE_SCREEN" };
export type DiscoverCapabilitiesMsg = { type: "DISCOVER_CAPABILITIES"; forceRefresh?: boolean };
export type NativeVoiceHealthMsg = { type: "NATIVE_VOICE_HEALTH" };
export type NativeVoiceStartMsg = {
  type: "NATIVE_VOICE_START";
  language: "auto" | "en" | "hi";
  continuous: boolean;
};
export type NativeVoiceStopMsg = { type: "NATIVE_VOICE_STOP" };
export type NativeVoiceCancelMsg = { type: "NATIVE_VOICE_CANCEL" };

export type NameSpanEntry = [
  string,
  Array<{ type: "NAME"; start: number; end: number; confidence: number }>
];

/** Messages: background -> content script */
export type ExecuteActionMsg = { type: "EXECUTE_ACTION"; action: Action };
export type ContentPingMsg = { type: "PING" };
export type SnapshotMsg = { type: "SNAPSHOT" };
export type CollectStringsMsg = { type: "COLLECT_STRINGS" };
export type PrimeNamesMsg = {
  type: "PRIME_NAMES";
  entries: NameSpanEntry[];
};

/** Messages: background -> offscreen document */
export type OffscreenInferNamesMsg = {
  target: "offscreen";
  type: "OFFSCREEN_INFER_NAMES";
  strings: string[];
};

export type OffscreenRedactScreenshotMsg = {
  target: "offscreen";
  type: "OFFSCREEN_REDACT_SCREENSHOT";
  dataUrl: string;
  maskRects: Rect[];
  viewport: { w: number; h: number };
};

export type OffscreenMsg = OffscreenInferNamesMsg | OffscreenRedactScreenshotMsg;

export type Msg =
  | RunActionMsg
  | PingMsg
  | PreviewMsg
  | ObserveScreenMsg
  | DiscoverCapabilitiesMsg
  | NativeVoiceHealthMsg
  | NativeVoiceStartMsg
  | NativeVoiceStopMsg
  | NativeVoiceCancelMsg
  | ExecuteActionMsg
  | ContentPingMsg
  | SnapshotMsg
  | CollectStringsMsg
  | PrimeNamesMsg
  | OffscreenMsg;