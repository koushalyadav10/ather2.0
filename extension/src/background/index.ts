import type { ActionResult, Msg, PreviewResult, SanitizedSnapshot } from "../shared/types";
import { blobToDataUrl, redactImageBlob } from "../sanitizer/canvasMasker";
import { predictNamesBatch } from "../sanitizer/nameModelRunner";

// Clicking the toolbar icon opens the side panel (Chrome MV3; Firefox uses sidebar_action).
chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel
    ?.setPanelBehavior({ openPanelOnActionClick: true })
    .catch((e) => console.error("[AETHERA] sidePanel behavior error", e));
});

type TabResult = { tab: chrome.tabs.Tab & { id: number } } | { error: string };

async function getAutomatableTab(): Promise<TabResult> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab?.id) return { error: "No active tab found" };
  const url = tab.url ?? "";
  if (/^(chrome|chrome-extension|edge|about):/.test(url) || url.includes("chromewebstore.google.com")) {
    return { error: `Cannot automate restricted page: ${url}` };
  }
  return { tab: tab as chrome.tabs.Tab & { id: number } };
}

async function routeToActiveTab(payload: Msg): Promise<ActionResult> {
  const res = await getAutomatableTab();
  if ("error" in res) return { ok: false, detail: res.error };
  try {
    return (await chrome.tabs.sendMessage(res.tab.id, payload)) as ActionResult;
  } catch {
    return { ok: false, detail: "Content script not reachable. Refresh the target tab and try again." };
  }
}

/**
 * Privacy pipeline:
 * 1. Pass 1: collect unprimed DOM strings
 * 2. Local NameNet ONNX inference (fail closed on any model error)
 * 3. Pass 2: prime content script cache -> collect final SanitizedSnapshot
 * 4. Capture screenshot -> black out masks locally -> return ONLY redacted image.
 */
async function getSanitizedPreview(): Promise<PreviewResult> {
  const res = await getAutomatableTab();
  if ("error" in res) return { ok: false, detail: res.error };

  // Pass 1: collect strings for local NameNet inference
  let uncachedStrings: string[] = [];
  try {
    const cRes = await chrome.tabs.sendMessage(res.tab.id, { type: "COLLECT_STRINGS" });
    if (!cRes?.ok) return { ok: false, detail: cRes?.detail ?? "String collection failed" };
    if (!cRes.complete) {
      return { ok: false, detail: "Page too complex to scan completely. Refusing to produce a preview (fail closed)." };
    }
    uncachedStrings = (cRes.strings as string[]) ?? [];
  } catch {
    return { ok: false, detail: "Content script not reachable. Refresh the target tab and try again." };
  }

  // Local on-device NameNet ONNX inference (never leaves the browser; fail closed on error)
  if (uncachedStrings.length > 0) {
    try {
      const predictions = await predictNamesBatch(uncachedStrings);
      const entries = Array.from(predictions.entries()).map(
        ([text, spans]) =>
          [
            text,
            spans.map((s) => ({
              type: "NAME" as const,
              start: s.start,
              end: s.end,
              confidence: s.confidence,
            })),
          ] as [string, Array<{ type: "NAME"; start: number; end: number; confidence: number }>]
      );
      const pRes = await chrome.tabs.sendMessage(res.tab.id, { type: "PRIME_NAMES", entries });
      if (!pRes?.ok) {
        return { ok: false, detail: `Failed to prime NameNet detections (fail closed): ${pRes?.detail ?? "unknown"}` };
      }
    } catch (err) {
      return {
        ok: false,
        detail: `On-device NameNet inference failed, no preview released (fail closed): ${(err as Error).message}`,
      };
    }
  }

  // Pass 2: collect final sanitized snapshot
  let snapshot: SanitizedSnapshot;
  try {
    const r = await chrome.tabs.sendMessage(res.tab.id, { type: "SNAPSHOT" });
    if (!r?.ok) return { ok: false, detail: r?.detail ?? "Snapshot failed" };
    snapshot = r.snapshot as SanitizedSnapshot;
  } catch {
    return { ok: false, detail: "Content script not reachable. Refresh the target tab and try again." };
  }

  if (!snapshot.stats.complete) {
    return { ok: false, detail: "Page too complex to scan completely. Refusing to produce a preview (fail closed)." };
  }

  try {
    const dataUrl = await chrome.tabs.captureVisibleTab(res.tab.windowId, { format: "png" });
    const raw = await (await fetch(dataUrl)).blob();
    const redacted = await redactImageBlob(raw, snapshot.maskRects, snapshot.viewport);
    return {
      ok: true,
      detail: `Masked ${snapshot.stats.maskedRegions} region(s), ${snapshot.stats.redactedSpans} PII span(s)`,
      imageDataUrl: await blobToDataUrl(redacted),
      snapshot,
    };
  } catch (err) {
    return { ok: false, detail: `Redaction failed, no image released: ${(err as Error).message}` };
  }
}

chrome.runtime.onMessage.addListener((msg: Msg, _sender, sendResponse) => {
  if (msg.type === "RUN_ACTION") {
    routeToActiveTab({ type: "EXECUTE_ACTION", action: msg.action }).then(sendResponse);
    return true;
  }
  if (msg.type === "PING_ACTIVE_TAB") {
    routeToActiveTab({ type: "PING" }).then(sendResponse);
    return true;
  }
  if (msg.type === "GET_SANITIZED_PREVIEW") {
    getSanitizedPreview().then(sendResponse);
    return true;
  }
});
