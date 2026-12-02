import type { OffscreenMsg } from "../shared/types";
import { handleOffscreenMessage } from "./handler";

chrome.runtime.onMessage.addListener((msg: OffscreenMsg, _sender, sendResponse) => {
  if (!msg || msg.target !== "offscreen") {
    return false;
  }
  handleOffscreenMessage(msg).then(sendResponse);
  return true;
});

console.log("[AETHERA] offscreen inference document ready");
