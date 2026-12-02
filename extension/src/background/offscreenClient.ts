import type { OffscreenMsg } from "../shared/types";
import type { OffscreenResult } from "../offscreen/handler";

const OFFSCREEN_PATH = "offscreen.html";
const DEFAULT_TIMEOUT_MS = 20_000;

let creatingPromise: Promise<void> | null = null;

async function hasOffscreenDocument(): Promise<boolean> {
  const runtimeAny = chrome.runtime as unknown as {
    getContexts?: (filter: { contextTypes: string[]; documentUrls?: string[] }) => Promise<unknown[]>;
  };
  if (typeof runtimeAny.getContexts === "function") {
    const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_PATH);
    const contexts = await runtimeAny.getContexts({
      contextTypes: ["OFFSCREEN_DOCUMENT"],
      documentUrls: [offscreenUrl],
    });
    return contexts.length > 0;
  }
  return false;
}

/**
 * Ensures the Chrome MV3 Offscreen Document exists, using a concurrency lock
 * so simultaneous requests share one creation operation.
 */
export async function ensureOffscreenDocument(): Promise<void> {
  if (!chrome.offscreen?.createDocument) {
    throw new Error("chrome.offscreen API is unavailable in this browser context");
  }
  if (await hasOffscreenDocument()) return;
  if (creatingPromise) return creatingPromise;

  creatingPromise = (async () => {
    try {
      await chrome.offscreen.createDocument({
        url: OFFSCREEN_PATH,
        reasons: [chrome.offscreen.Reason.WORKERS, chrome.offscreen.Reason.BLOBS],
        justification: "Run local ONNX Runtime Web (WASM) inference for NameNet and UltraFace outside ServiceWorkerGlobalScope.",
      });
    } catch (err) {
      const msg = (err as Error)?.message ?? String(err);
      // Chrome throws if another context created it concurrently before getContexts was available
      if (!/single offscreen document/i.test(msg)) {
        throw err;
      }
    } finally {
      creatingPromise = null;
    }
  })();

  return creatingPromise;
}

function sendWithTimeout<T>(msg: OffscreenMsg, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Offscreen inference timed out after ${timeoutMs}ms (${msg.type})`));
    }, timeoutMs);

    chrome.runtime
      .sendMessage(msg)
      .then((res) => {
        clearTimeout(timer);
        if (!res) {
          reject(new Error(`Empty response from offscreen document (${msg.type})`));
        } else {
          resolve(res as T);
        }
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

function isClosedChannelError(err: unknown): boolean {
  const msg = (err as Error)?.message ?? String(err);
  return /receiving end does not exist|message port closed|could not establish connection/i.test(msg);
}

/**
 * Sends a message to the Offscreen Document with timeout and automatic recreation
 * if Chrome terminated an idle offscreen document.
 */
export async function sendToOffscreen<T extends OffscreenResult>(
  msg: OffscreenMsg,
  timeoutMs = DEFAULT_TIMEOUT_MS
): Promise<T> {
  await ensureOffscreenDocument();
  try {
    return await sendWithTimeout<T>(msg, timeoutMs);
  } catch (err) {
    if (!isClosedChannelError(err)) {
      throw err;
    }
    // Offscreen document may have been closed while idle; recreate and retry once.
    await ensureOffscreenDocument();
    return await sendWithTimeout<T>(msg, timeoutMs);
  }
}
