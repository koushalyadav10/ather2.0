import type { Action, ActionResult, Msg, PreviewResult, SanitizedSnapshot } from "../shared/types";
import { inferNamesInBackground, redactScreenshotInBackground } from "./inferenceAdapter";

export function isSafeHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export async function executeBrowserLevelAction(action: Action): Promise<ActionResult | null> {
  switch (action.type) {
    case "NAVIGATE": {
      if (!isSafeHttpUrl(action.url)) {
        return { ok: false, detail: `Blocked unsafe URL scheme: ${action.url}` };
      }
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (!tab?.id) return { ok: false, detail: "No active tab found" };
      await chrome.tabs.update(tab.id, { url: action.url });
      return { ok: true, detail: `Navigated to ${action.url}` };
    }
    case "TAB_NEW": {
      if (action.url !== undefined && !isSafeHttpUrl(action.url)) {
        return { ok: false, detail: `Blocked unsafe URL scheme: ${action.url}` };
      }
      await chrome.tabs.create(action.url ? { url: action.url } : {});
      return { ok: true, detail: action.url ? `Opened new tab: ${action.url}` : "Opened new tab" };
    }
    case "TAB_CLOSE": {
      const res = await getAutomatableTab();
      if ("error" in res) return { ok: false, detail: res.error };
      await chrome.tabs.remove(res.tab.id);
      return { ok: true, detail: "Closed active tab" };
    }
    case "TAB_CLOSE_BY_QUERY": {
      const tabs = await chrome.tabs.query({ currentWindow: true });
      const rawQ = action.query.toLowerCase().trim();
      const compactQ = rawQ.replace(/\s+/g, "");
      const matches = tabs.filter((t) => {
        const hay = `${t.title || ""} ${t.url || ""}`.toLowerCase();
        const compactHay = hay.replace(/\s+/g, "");
        return hay.includes(rawQ) || compactHay.includes(compactQ);
      });
      if (matches.length === 0) {
        return { ok: false, detail: `No open tab matching "${action.query}" to close` };
      }
      const targetTab = matches[0];
      if (!targetTab?.id) return { ok: false, detail: `Tab matching "${action.query}" has no valid ID` };
      await chrome.tabs.remove(targetTab.id);
      return { ok: true, verified: true, detail: `Closed tab: ${targetTab.title || targetTab.url || action.query}` };
    }
    case "TAB_SWITCH": {
      const tabs = await chrome.tabs.query({ currentWindow: true });
      const idx = action.index - 1;
      if (idx < 0 || idx >= tabs.length || !tabs[idx]?.id) {
        return { ok: false, detail: `Tab #${action.index} not found (${tabs.length} tab(s) open)` };
      }
      await chrome.tabs.update(tabs[idx].id!, { active: true });
      return { ok: true, detail: `Switched to tab #${action.index}: ${tabs[idx].title || tabs[idx].url || ""}` };
    }
    case "TAB_SWITCH_BY_QUERY": {
      const tabs = await chrome.tabs.query({ currentWindow: true });
      const rawQ = action.query.toLowerCase().trim();
      const compactQ = rawQ.replace(/\s+/g, "");
      const matches = tabs.filter((t) => {
        const hay = `${t.title || ""} ${t.url || ""}`.toLowerCase();
        const compactHay = hay.replace(/\s+/g, "");
        return hay.includes(rawQ) || compactHay.includes(compactQ);
      });
      if (matches.length === 0) {
        return { ok: false, detail: `No open tab matching "${action.query}"` };
      }
      const picked =
        action.preferOrdinal && action.preferOrdinal >= 1 && action.preferOrdinal <= matches.length
          ? matches[action.preferOrdinal - 1]
          : matches[0];
      if (!picked?.id) return { ok: false, detail: `Tab matching "${action.query}" has no valid ID` };
      await chrome.tabs.update(picked.id, { active: true });
      return { ok: true, detail: `Switched to tab: ${picked.title || picked.url || action.query}` };
    }
    case "TAB_SWITCH_REL": {
      const tabs = await chrome.tabs.query({ currentWindow: true });
      if (tabs.length === 0) return { ok: false, detail: "No tabs open" };
      const curIdx = tabs.findIndex((t) => t.active);
      const nextIdx = ((curIdx >= 0 ? curIdx : 0) + action.delta + tabs.length) % tabs.length;
      const targetTab = tabs[nextIdx];
      if (!targetTab?.id) return { ok: false, detail: "Target tab has no ID" };
      await chrome.tabs.update(targetTab.id, { active: true });
      return { ok: true, detail: `Switched to ${action.delta > 0 ? "next" : "previous"} tab: ${targetTab.title || ""}` };
    }
    case "TAB_RELOAD": {
      const res = await getAutomatableTab();
      if ("error" in res) return { ok: false, detail: res.error };
      await chrome.tabs.reload(res.tab.id);
      return { ok: true, detail: "Reloaded active tab" };
    }
    case "HISTORY_BACK": {
      const res = await getAutomatableTab();
      if ("error" in res) return { ok: false, detail: res.error };
      try {
        await Promise.race([
          chrome.tabs.goBack(res.tab.id),
          new Promise((_, rej) => setTimeout(() => rej(new Error("goBack timed out")), 2000)),
        ]);
        return { ok: true, detail: "Navigated back in tab history" };
      } catch (err) {
        return { ok: false, detail: `Cannot go back further (${(err as Error).message})` };
      }
    }
    case "HISTORY_FORWARD": {
      const res = await getAutomatableTab();
      if ("error" in res) return { ok: false, detail: res.error };
      await chrome.tabs.goForward(res.tab.id);
      return { ok: true, detail: "Navigated forward in tab history" };
    }
    default:
      return null;
  }
}

// Clicking the toolbar icon opens the side panel (Chrome MV3; Firefox uses sidebar_action).
if (typeof chrome !== "undefined" && chrome.runtime?.onInstalled) {
  chrome.runtime.onInstalled.addListener(() => {
    chrome.sidePanel
      ?.setPanelBehavior({ openPanelOnActionClick: true })
      .catch((e) => console.error("[AETHERA] sidePanel behavior error", e));
  });
}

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

function isMissingReceiverError(err: unknown): boolean {
  const msg = (err as Error)?.message ?? String(err);
  return /receiving end does not exist|could not establish connection/i.test(msg);
}

async function sendToTabWithAutoInject<T>(tabId: number, payload: Msg): Promise<T> {
  try {
    return (await chrome.tabs.sendMessage(tabId, payload)) as T;
  } catch (err) {
    if (!isMissingReceiverError(err)) throw err;
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
    return (await chrome.tabs.sendMessage(tabId, payload)) as T;
  }
}

async function routeToActiveTab(payload: Msg): Promise<ActionResult> {
  const res = await getAutomatableTab();
  if ("error" in res) return { ok: false, detail: res.error };
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await sendToTabWithAutoInject<ActionResult>(res.tab.id, payload);
    } catch {
      if (attempt === 0) await new Promise((r) => setTimeout(r, 300));
    }
  }
  return { ok: false, detail: "Content script not reachable. Refresh the target tab and try again." };
}

/**
 * Privacy pipeline (10 steps, strictly fail closed):
 * 1. Collect unprimed DOM strings
 * 2. Run local NameNet ONNX (in Chrome Offscreen Document or Firefox background page)
 * 3. Prime NameNet results in content script
 * 4. Generate final sanitized DOM snapshot
 * 5. Capture screenshot locally
 * 6-9. Run local UltraFace ONNX + blur faces + black out DOM PII masks (in Offscreen / Firefox bg)
 * 10. Release ONLY the fully sanitized PNG image.
 */
async function getSanitizedPreview(): Promise<PreviewResult> {
  const res = await getAutomatableTab();
  if ("error" in res) return { ok: false, detail: res.error };

  // Step 1: Collect unprimed DOM strings
  let uncachedStrings: string[] = [];
  try {
    const cRes = await sendToTabWithAutoInject<{ ok?: boolean; detail?: string; complete?: boolean; strings?: string[] }>(
      res.tab.id,
      { type: "COLLECT_STRINGS" }
    );
    if (!cRes?.ok) return { ok: false, detail: cRes?.detail ?? "String collection failed" };
    if (!cRes.complete) {
      return { ok: false, detail: "Page too complex to scan completely. Refusing to produce a preview (fail closed)." };
    }
    uncachedStrings = (cRes.strings as string[]) ?? [];
  } catch {
    return { ok: false, detail: "Content script not reachable. Refresh the target tab and try again." };
  }

  // Step 2-3: Local NameNet ONNX inference & priming (fail closed on error)
  if (uncachedStrings.length > 0) {
    try {
      const inferRes = await inferNamesInBackground(uncachedStrings);
      if (!inferRes.ok) {
        return { ok: false, detail: inferRes.detail };
      }
      const pRes = await chrome.tabs.sendMessage(res.tab.id, {
        type: "PRIME_NAMES",
        entries: inferRes.entries,
      });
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

  // Step 4: Collect final sanitized snapshot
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

  // Step 5-10: Capture screenshot locally, detect/blur faces + black out PII masks offscreen
  try {
    const dataUrl = await chrome.tabs.captureVisibleTab(res.tab.windowId, { format: "png" });
    const redacted = await redactScreenshotInBackground(dataUrl, snapshot.maskRects, snapshot.viewport);
    if (!redacted.ok) {
      return { ok: false, detail: redacted.detail };
    }
    return {
      ok: true,
      detail: `Masked ${snapshot.stats.maskedRegions} PII region(s), blurred ${redacted.faceCount} face(s), ${snapshot.stats.redactedSpans} PII span(s)`,
      imageDataUrl: redacted.imageDataUrl,
      snapshot,
    };
  } catch (err) {
    return {
      ok: false,
      detail: `Privacy redaction failed, no image released (fail closed): ${(err as Error).message}`,
    };
  }
}

const NATIVE_HOST_NAME = "com.aethera.voice_host";
let nativePort: chrome.runtime.Port | null = null;
let pendingHealthResolver: ((res: { ok: boolean; hostConnected: boolean; modelStatus?: any; detail: string }) => void) | null = null;

function broadcastNativeEvent(event: unknown) {
  chrome.runtime.sendMessage({ type: "NATIVE_VOICE_EVENT", event }).catch(() => {});
}

function ensureNativePort(): { ok: true; port: chrome.runtime.Port } | { ok: false; detail: string } {
  if (nativePort) return { ok: true, port: nativePort };
  if (typeof chrome === "undefined" || typeof chrome.runtime?.connectNative !== "function") {
    return { ok: false, detail: "Native Messaging is not supported in this browser context." };
  }
  try {
    const port = chrome.runtime.connectNative(NATIVE_HOST_NAME);
    nativePort = port;
    port.onMessage.addListener((msg: any) => {
      if (msg?.type === "MODEL_STATUS" && pendingHealthResolver) {
        const resolve = pendingHealthResolver;
        pendingHealthResolver = null;
        resolve({
          ok: Boolean(msg.ready),
          hostConnected: true,
          modelStatus: msg,
          detail: msg.detail || (msg.ready ? "Offline host & model ready" : "Model not ready"),
        });
      }
      broadcastNativeEvent(msg);
    });
    port.onDisconnect.addListener(() => {
      const errMsg = chrome.runtime.lastError?.message ?? "Native host disconnected";
      nativePort = null;
      if (pendingHealthResolver) {
        const resolve = pendingHealthResolver;
        pendingHealthResolver = null;
        resolve({
          ok: false,
          hostConnected: false,
          detail: `Native host not installed or disconnected: ${errMsg}`,
        });
      }
      broadcastNativeEvent({
        type: "ERROR",
        code: "host-disconnected",
        detail: `Native voice host disconnected (${errMsg}). Run register_host.ps1 for this extension ID.`,
      });
    });
    return { ok: true, port };
  } catch (err) {
    return { ok: false, detail: `Failed to connect native host: ${(err as Error).message}` };
  }
}

async function checkNativeHealth(): Promise<{ ok: boolean; hostConnected: boolean; modelStatus?: any; detail: string }> {
  const conn = ensureNativePort();
  if (!conn.ok) return { ok: false, hostConnected: false, detail: conn.detail };
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (pendingHealthResolver) {
        pendingHealthResolver = null;
        resolve({ ok: false, hostConnected: false, detail: "Native host health check timed out." });
      }
    }, 2500);
    pendingHealthResolver = (res) => {
      clearTimeout(timer);
      resolve(res);
    };
    try {
      conn.port.postMessage({ type: "HEALTH_CHECK" });
    } catch (err) {
      clearTimeout(timer);
      pendingHealthResolver = null;
      resolve({ ok: false, hostConnected: false, detail: (err as Error).message });
    }
  });
}

if (typeof chrome !== "undefined" && chrome.runtime?.onMessage) {
  chrome.runtime.onMessage.addListener((msg: Msg, _sender, sendResponse) => {
    if ((msg as { target?: string })?.target === "offscreen") {
      return false;
    }
    if (msg.type === "RUN_ACTION") {
      executeBrowserLevelAction(msg.action)
        .then(async (browserRes) => {
          if (browserRes !== null) return browserRes;
          const res = await routeToActiveTab({ type: "EXECUTE_ACTION", action: msg.action });
          if (
            msg.action?.type === "MEDIA_CONTROL" &&
            msg.action.command === "fullscreen" &&
            res &&
            !res.ok &&
            res.requiresUserGesture
          ) {
            const tabRes = await getAutomatableTab();
            if ("tab" in tabRes && tabRes.tab.windowId !== undefined) {
              await routeToActiveTab({
                type: "EXECUTE_ACTION",
                action: { type: "MEDIA_CONTROL", command: "theater" },
              }).catch(() => {});
              await chrome.windows.update(tabRes.tab.windowId, { state: "fullscreen" });
              return {
                ok: true,
                verified: true,
                detail: "Enabled hands-free browser fullscreen (with player theater expansion)",
              };
            }
          }
          if (
            msg.action?.type === "MEDIA_CONTROL" &&
            msg.action.command === "exit_fullscreen" &&
            res?.ok
          ) {
            const tabRes = await getAutomatableTab();
            if ("tab" in tabRes && tabRes.tab.windowId !== undefined) {
              const win = await chrome.windows.get(tabRes.tab.windowId).catch(() => null);
              if (win?.state === "fullscreen") {
                await chrome.windows.update(tabRes.tab.windowId, { state: "normal" }).catch(() => {});
              }
            }
          }
          return res;
        })
        .then(sendResponse);
      return true;
    }
    if (msg.type === "PING_ACTIVE_TAB") {
      routeToActiveTab({ type: "PING" }).then(sendResponse);
      return true;
    }
    if (msg.type === "OBSERVE_SCREEN") {
      routeToActiveTab({ type: "OBSERVE_SCREEN" }).then(sendResponse);
      return true;
    }
    if (msg.type === "DISCOVER_CAPABILITIES") {
      routeToActiveTab({ type: "DISCOVER_CAPABILITIES", forceRefresh: msg.forceRefresh }).then(sendResponse);
      return true;
    }
    if (msg.type === "GET_SANITIZED_PREVIEW") {
      getSanitizedPreview().then(sendResponse);
      return true;
    }
    if (msg.type === "NATIVE_VOICE_HEALTH") {
      checkNativeHealth().then(sendResponse);
      return true;
    }
    if (msg.type === "NATIVE_VOICE_START") {
      const conn = ensureNativePort();
      if (!conn.ok) {
        sendResponse({ ok: false, detail: conn.detail });
        return false;
      }
      conn.port.postMessage({
        type: "START_LISTENING",
        language: msg.language,
        continuous: msg.continuous,
      });
      sendResponse({ ok: true, detail: "Started offline voice listening" });
      return false;
    }
    if (msg.type === "NATIVE_VOICE_STOP") {
      if (nativePort) {
        nativePort.postMessage({ type: "STOP_LISTENING" });
        sendResponse({ ok: true, detail: "Stopping offline voice listening" });
      } else {
        sendResponse({ ok: false, detail: "Native voice host is not connected." });
      }
      return false;
    }
    if (msg.type === "NATIVE_VOICE_CANCEL") {
      if (nativePort) {
        nativePort.postMessage({ type: "CANCEL_LISTENING" });
      }
      sendResponse({ ok: true, detail: "Cancelled offline voice listening" });
      return false;
    }
    return false;
  });
}
