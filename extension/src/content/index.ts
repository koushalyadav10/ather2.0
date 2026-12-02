import type { Msg } from "../shared/types";
import { executeAction } from "./actionSynthesizer";
import { observeBrowserScreen } from "./screenObserver";
import { discoverPageCapabilities } from "./webDiscovery";
import { collectSnapshot } from "../sanitizer/domSanitizer";
import { hasCachedNameSpans, setNameSpans, withRecording } from "../sanitizer/nameCache";

// Guard against double-injection (e.g., extension reloaded while tab open)
const FLAG = "__aethera_content_loaded__";
if (!(window as any)[FLAG]) {
  (window as any)[FLAG] = true;

  chrome.runtime.onMessage.addListener((msg: Msg, _sender, sendResponse) => {
    if (msg.type === "PING") {
      sendResponse({ ok: true, detail: `Content script alive on ${location.href}` });
      return;
    }
    if (msg.type === "EXECUTE_ACTION") {
      sendResponse(executeAction(msg.action));
      return;
    }
    if (msg.type === "COLLECT_STRINGS") {
      try {
        const { result, strings } = withRecording(() => collectSnapshot());
        const uncached = strings.filter((s) => !hasCachedNameSpans(s));
        sendResponse({ ok: true, strings: uncached, complete: result.stats.complete });
      } catch (err) {
        sendResponse({ ok: false, detail: `String collection failed: ${(err as Error).message}` });
      }
      return;
    }
    if (msg.type === "PRIME_NAMES") {
      try {
        for (const [text, spans] of msg.entries) {
          setNameSpans(text, spans);
        }
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, detail: `Priming failed: ${(err as Error).message}` });
      }
      return;
    }
    if (msg.type === "SNAPSHOT") {
      try {
        sendResponse({ ok: true, snapshot: collectSnapshot() });
      } catch (err) {
        sendResponse({ ok: false, detail: `Snapshot failed: ${(err as Error).message}` });
      }
      return;
    }
    if (msg.type === "OBSERVE_SCREEN") {
      try {
        sendResponse({ ok: true, observation: observeBrowserScreen() });
      } catch (err) {
        sendResponse({ ok: false, detail: `Observation failed: ${(err as Error).message}` });
      }
      return;
    }
    if (msg.type === "DISCOVER_CAPABILITIES") {
      try {
        sendResponse({ ok: true, capabilityMap: discoverPageCapabilities(Boolean(msg.forceRefresh)) });
      } catch (err) {
        sendResponse({ ok: false, detail: `Discovery failed: ${(err as Error).message}` });
      }
      return;
    }
  });

  console.log("[AETHERA] content script ready");
}
