import type { Action, ActionResult } from "../shared/types";
import { resolveTarget } from "./targetResolver";
import { expandCollapsedElement } from "./webDiscovery";
/**
 * Resolves the element at a viewport point, descending into open shadow roots.
 * (document.elementFromPoint stops at the shadow host.)
 */
export function deepElementFromPoint(x: number, y: number): Element | null {
  let el: Element | null = document.elementFromPoint(x, y);
  while (el && el.shadowRoot && typeof el.shadowRoot.elementFromPoint === "function") {
    const inner = el.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === el) break;
    el = inner;
  }
  return el;
}

function deepActiveElement(): Element | null {
  let el: Element | null = document.activeElement;
  while (el && el.shadowRoot && el.shadowRoot.activeElement) {
    el = el.shadowRoot.activeElement;
  }
  return el;
}

function fireMouse(el: Element, type: string, x: number, y: number) {
  el.dispatchEvent(
    new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      composed: true,
      clientX: x,
      clientY: y,
      button: 0,
    })
  );
}

function doClick(x: number, y: number): ActionResult {
  const el = deepElementFromPoint(x, y);
  if (!el) return { ok: false, detail: `No element at (${x}, ${y})` };

  fireMouse(el, "mouseover", x, y);
  fireMouse(el, "mousedown", x, y);
  if (el instanceof HTMLElement) el.focus();
  fireMouse(el, "mouseup", x, y);

  // el.click() fires a 'click' event AND triggers native default behaviour
  // (checkbox toggle, link navigation, form submit button).
  if (el instanceof HTMLElement) el.click();
  else fireMouse(el, "click", x, y);

  return { ok: true, detail: `Clicked <${el.tagName.toLowerCase()}> at (${x}, ${y})` };
}

function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  // React/Vue-controlled inputs ignore plain `el.value = x`; use the native setter.
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if (setter) setter.call(el, value);
  else el.value = value;
}

function isContentEditableEl(el: Element | null): el is HTMLElement {
  return (
    el instanceof HTMLElement &&
    (el.isContentEditable || el.getAttribute("contenteditable") === "true" || el.getAttribute("contenteditable") === "")
  );
}

function isEditableElement(el: Element | null): el is HTMLInputElement | HTMLTextAreaElement | HTMLElement {
  if (!el) return false;
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return true;
  return isContentEditableEl(el);
}

function doType(text: string, x?: number, y?: number): ActionResult {
  let el: Element | null =
    typeof x === "number" && typeof y === "number" ? deepElementFromPoint(x, y) : deepActiveElement();

  if (!isEditableElement(el)) {
    // Auto-focus active chat composer (e.g. WhatsApp/ChatGPT) or visible text input if focus is on a non-editable wrapper <div>
    el =
      document.querySelector<HTMLElement>(
        'footer [role="textbox"][contenteditable="true"], footer [contenteditable="true"], [data-testid="conversation-compose-box-input"], [aria-label*="Type a message" i]'
      ) ??
      document.querySelector<HTMLElement>('[role="textbox"][contenteditable="true"], [contenteditable="true"]') ??
      document.querySelector<HTMLElement>('textarea, input[type="text"], input:not([type])');
  }

  if (!el || el === document.body) return { ok: false, detail: "No focusable target to type into" };
  if (el instanceof HTMLElement) el.focus();

  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    setNativeValue(el, el.value + text);
    el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    el.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
    return { ok: true, detail: `Typed ${text.length} chars into <${el.tagName.toLowerCase()}>` };
  }

  if (isContentEditableEl(el)) {
    try {
      const sel = window.getSelection();
      if (sel) {
        const range = document.createRange();
        range.selectNodeContents(el);
        range.collapse(false);
        sel.removeAllRanges();
        sel.addRange(range);
      }
    } catch {
      // Ignore selection error in restricted contexts
    }
    const done = typeof document.execCommand === "function" && document.execCommand("insertText", false, text);
    if (!done) {
      el.textContent = (el.textContent ?? "") + text;
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }
    return { ok: true, detail: `Typed ${text.length} chars into contenteditable` };
  }

  return { ok: false, detail: `<${el.tagName.toLowerCase()}> is not a text-editable element` };
}

function doScroll(dy: number, dx = 0): ActionResult {
  window.scrollBy({ top: dy, left: dx });
  return { ok: true, detail: `Scrolled by (dx=${dx}, dy=${dy})` };
}

function doPress(key: string): ActionResult {
  const el = deepActiveElement() ?? document.body;
  const init = { key, bubbles: true, cancelable: true, composed: true };
  el.dispatchEvent(new KeyboardEvent("keydown", init));
  el.dispatchEvent(new KeyboardEvent("keyup", init));

  if (key === "Escape" && el instanceof HTMLElement) {
    el.blur();
  }
  if (key === "Enter" && el instanceof HTMLElement) {
    const form = el.closest("form");
    if (form && typeof form.requestSubmit === "function") form.requestSubmit();
    // Close search autocomplete dropdowns (e.g. YouTube) after submitting search
    if (el.id === "search" || el.getAttribute("name") === "search_query") {
      el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      el.blur();
    }
  }
  if (key === "Escape" && el instanceof HTMLElement && el !== document.body) {
    el.blur();
  }
  return { ok: true, detail: `Pressed key "${key}"` };
}
function findLiveEditableFallback(target: string): HTMLElement | null {
  const q = target.toLowerCase().trim();
  const qSingular = q.replace(/s$/, "");
  const qTokens = q
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !/^(?:the|box|input|field|bar|results?)$/.test(t))
    .map((t) => t.replace(/s$/, ""));
  const candidates = Array.from(
    document.querySelectorAll<HTMLElement>(
      'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]), textarea, [contenteditable="true"], [role="textbox"]'
    )
  );
  for (const el of candidates) {
    const id = el.id ? el.id.toLowerCase() : "";
    const name = el.getAttribute("name")?.toLowerCase() ?? "";
    const placeholder = el.getAttribute("placeholder")?.toLowerCase() ?? "";
    const aria = el.getAttribute("aria-label")?.toLowerCase() ?? "";
    let labelText = "";
    if (el.id) {
      const lbl = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      labelText = lbl?.textContent?.toLowerCase().trim() ?? "";
    }
    const hay = `${labelText} ${placeholder} ${aria} ${name} ${id}`;
    if (q && (hay.includes(q) || (qSingular.length >= 3 && hay.includes(qSingular)))) return el;
    if (qTokens.some((tok) => hay.includes(tok))) return el;
  }
  return null;
}

function doTypeInto(target: string, text: string, clear = false): ActionResult {
  const hit = resolveTarget(target, "input");
  let el: Element | null = hit ? deepElementFromPoint(hit.x, hit.y) : null;

  if (!isEditableElement(el)) {
    const fallback = findLiveEditableFallback(target) ?? (hit ? findLiveEditableFallback(hit.label) : null);
    if (fallback) {
      if (typeof fallback.scrollIntoView === "function") {
        fallback.scrollIntoView({ block: "center", behavior: "instant" });
      }
      el = fallback;
    }
  }

  if (!el || el === document.body) {
    return hit
      ? { ok: false, detail: `Found "${hit.label}" at (${hit.x}, ${hit.y}). No focusable target to type into` }
      : { ok: false, detail: `No visible input matching "${target}"` };
  }

  const hitDesc = hit ? `Found "${hit.label}" at (${hit.x}, ${hit.y})` : `Found "${target}" via live DOM`;
  if (el instanceof HTMLElement) el.focus();

  if (clear) {
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      setNativeValue(el, "");
      el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    }
  }

  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    setNativeValue(el, el.value + text);
    el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    el.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
    return {
      ok: true,
      detail: `${hitDesc}. Typed ${text.length} chars into <${el.tagName.toLowerCase()}>`,
    };
  }

  if (isContentEditableEl(el)) {
    if (clear) {
      if (typeof document.execCommand === "function") {
        document.execCommand("selectAll", false);
        document.execCommand("delete", false);
      }
      el.textContent = "";
      el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    }
    if (text.length === 0) {
      return {
        ok: true,
        verified: true,
        detail: `${hitDesc}. Cleared contenteditable field`,
      };
    }
    const done = typeof document.execCommand === "function" && document.execCommand("insertText", false, text);
    if (!done) {
      el.textContent = (el.textContent ?? "") + text;
      el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    }
    return {
      ok: true,
      detail: `${hitDesc}. Typed ${text.length} chars into contenteditable`,
    };
  }

  const res = hit ? doType(text, hit.x, hit.y) : doType(text);
  return { ok: res.ok, detail: `${hitDesc}. ${res.detail}` };
}

function doClickTarget(target: string, titleFilter?: string): ActionResult {
  if (target === "__EXPAND_COLLAPSED__") {
    return expandCollapsedElement("menu");
  }
  const hit = resolveTarget(target, "clickable", titleFilter);
  if (!hit) return { ok: false, detail: `No visible button/link matching "${target}"` };
  if (hit.mismatch) return { ok: false, detail: hit.mismatch };
  const res = doClick(hit.x, hit.y);
  return { ok: res.ok, detail: `Found "${hit.label}" at (${hit.x}, ${hit.y}). ${res.detail}` };
}

function showFullscreenHandoff(video: HTMLMediaElement): void {
  if (typeof document === "undefined") return;
  const existing = document.getElementById("aethera-fullscreen-handoff");
  if (existing) existing.remove();

  const bar = document.createElement("div");
  bar.id = "aethera-fullscreen-handoff";
  Object.assign(bar.style, {
    position: "fixed",
    top: "16px",
    left: "50%",
    transform: "translateX(-50%)",
    zIndex: "2147483647",
    display: "flex",
    alignItems: "center",
    gap: "8px",
    padding: "10px 14px",
    borderRadius: "999px",
    background: "#0f172a",
    color: "#f8fafc",
    border: "1px solid #38bdf8",
    boxShadow: "0 8px 28px rgba(0,0,0,0.45)",
    fontFamily: "system-ui, sans-serif",
    fontSize: "13px",
  });

  const enterBtn = document.createElement("button");
  enterBtn.type = "button";
  enterBtn.id = "aethera-fullscreen-enter-btn";
  enterBtn.textContent = "⛶ Tap to Enter Fullscreen";
  Object.assign(enterBtn.style, {
    background: "#0284c7",
    color: "#ffffff",
    border: "none",
    borderRadius: "999px",
    padding: "6px 12px",
    fontWeight: "600",
    cursor: "pointer",
  });

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.id = "aethera-fullscreen-dismiss-btn";
  closeBtn.textContent = "✕";
  Object.assign(closeBtn.style, {
    background: "transparent",
    color: "#94a3b8",
    border: "none",
    cursor: "pointer",
    fontSize: "14px",
    padding: "2px 6px",
  });

  enterBtn.addEventListener("click", () => {
    const fsBtn = document.querySelector<HTMLElement>(
      ".ytp-fullscreen-button, button[aria-label*='Full screen' i], button[aria-label*='Fullscreen' i]"
    );
    const playerContainer =
      document.querySelector<HTMLElement>(".html5-video-player, #movie_player") ?? video;
    try {
      if (fsBtn && fsBtn.getBoundingClientRect().width > 0) {
        fsBtn.click();
      }
      if (!document.fullscreenElement && typeof playerContainer.requestFullscreen === "function") {
        void playerContainer.requestFullscreen().catch(() => {});
      }
    } catch {
      // ignore; verified below
    }
    setTimeout(() => {
      const active =
        Boolean(document.fullscreenElement) ||
        Boolean(document.querySelector(".html5-video-player.ytp-fullscreen"));
      if (active) {
        bar.remove();
      } else {
        enterBtn.textContent = "Blocked by player — use native fullscreen button";
      }
    }, 150);
  });

  closeBtn.addEventListener("click", () => bar.remove());
  bar.append(enterBtn, closeBtn);
  (document.body ?? document.documentElement).appendChild(bar);
}

function doMediaControl(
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
    | "focus_player",
  value?: number | string
): ActionResult {
  const video =
    document.querySelector<HTMLMediaElement>("video.html5-main-video") ??
    document.querySelector<HTMLMediaElement>("video") ??
    document.querySelector<HTMLMediaElement>("audio");

  if (command === "next") {
    const nextBtn = document.querySelector<HTMLElement>(
      ".ytp-next-button, button[aria-label*='Next' i], a[aria-label*='Next' i]"
    );
    if (nextBtn && nextBtn.getBoundingClientRect().width > 0) {
      nextBtn.click();
      return { ok: true, detail: "Clicked Next track/video button" };
    }
    return { ok: false, detail: "No visible Next video/song button found" };
  }
  if (command === "previous") {
    const prevBtn = document.querySelector<HTMLElement>(
      ".ytp-prev-button, button[aria-label*='Previous' i], a[aria-label*='Previous' i]"
    );
    if (prevBtn && prevBtn.getBoundingClientRect().width > 0) {
      prevBtn.click();
      return { ok: true, detail: "Clicked Previous track/video button" };
    }
    if (video && video.currentTime > 3) {
      video.currentTime = 0;
      return { ok: true, detail: "Restarted current media from 0s" };
    }
    return { ok: false, detail: "No visible Previous video/song button found" };
  }

  if (!video) {
    const playBtn = document.querySelector<HTMLElement>(".ytp-play-button, button[aria-label*='Play' i]");
    if (playBtn && (command === "play" || command === "toggle")) {
      playBtn.click();
      return { ok: true, detail: "Clicked Play control" };
    }
    return { ok: false, detail: "No active video or audio player found on this page" };
  }

  switch (command) {
    case "play":
      void video.play().catch(() => {});
      return { ok: true, detail: "Started media playback" };
    case "pause":
      video.pause();
      return { ok: true, detail: "Paused media playback" };
    case "toggle":
      if (video.paused) {
        void video.play().catch(() => {});
        return { ok: true, detail: "Resumed media playback" };
      }
      video.pause();
      return { ok: true, detail: "Paused media playback" };
    case "mute":
      video.muted = true;
      return { ok: true, detail: "Muted audio" };
    case "unmute":
      video.muted = false;
      return { ok: true, detail: "Unmuted audio" };
    case "volume_up":
      video.muted = false;
      video.volume = Math.min(1, Math.round((video.volume + 0.2) * 100) / 100);
      return { ok: true, detail: `Volume increased to ${Math.round(video.volume * 100)}%` };
    case "volume_down":
      video.volume = Math.max(0, Math.round((video.volume - 0.2) * 100) / 100);
      return { ok: true, detail: `Volume decreased to ${Math.round(video.volume * 100)}%` };
    case "fullscreen": {
      const checkFs = () =>
        Boolean(document.fullscreenElement) ||
        Boolean(document.querySelector(".html5-video-player.ytp-fullscreen"));
      if (checkFs()) return { ok: true, verified: true, detail: "Verified: video player is already in fullscreen" };

      const hasActivation =
        typeof navigator !== "undefined" && "userActivation" in navigator
          ? Boolean((navigator as { userActivation?: { isActive?: boolean } }).userActivation?.isActive)
          : true;
      const isYouTube = typeof location !== "undefined" && location.hostname.includes("youtube.com");

      const fsBtn = document.querySelector<HTMLElement>(
        ".ytp-fullscreen-button, button[aria-label*='Full screen' i], button[aria-label*='Fullscreen' i]"
      );

      // Never synthetically click YouTube's fullscreen button without user activation
      // (causes YouTube to show "Full screen is unavailable. Learn More.").
      if (fsBtn && fsBtn.getBoundingClientRect().width > 0 && (!isYouTube || hasActivation)) {
        fsBtn.click();
        const verified = checkFs() || fsBtn.getAttribute("aria-pressed") === "true";
        if (verified) {
          return { ok: true, verified: true, detail: "Verified: enabled video player fullscreen" };
        }
      }

      if (hasActivation && typeof video.requestFullscreen === "function") {
        let blocked = false;
        try {
          const p = video.requestFullscreen();
          if (p && typeof p.catch === "function") {
            void p.catch(() => {
              blocked = true;
            });
          }
        } catch {
          blocked = true;
        }
        if (!blocked && checkFs()) {
          return { ok: true, verified: true, detail: "Verified: entered fullscreen via media API" };
        }
      }

      if (!hasActivation) {
        document.getElementById("aethera-fullscreen-handoff")?.remove();
        let styleEl = document.getElementById("aethera-video-fullscreen-style") as HTMLStyleElement | null;
        if (!styleEl) {
          styleEl = document.createElement("style");
          styleEl.id = "aethera-video-fullscreen-style";
          styleEl.textContent = `
            html[data-aethera-vp-fs="1"], html[data-aethera-vp-fs="1"] body {
              overflow: hidden !important;
            }
            html[data-aethera-vp-fs="1"] #masthead-container,
            html[data-aethera-vp-fs="1"] ytd-mini-guide-renderer,
            html[data-aethera-vp-fs="1"] #secondary {
              display: none !important;
            }
            html[data-aethera-vp-fs="1"] .html5-video-player {
              position: fixed !important;
              top: 0 !important;
              left: 0 !important;
              width: 100vw !important;
              height: 100vh !important;
              max-width: 100vw !important;
              max-height: 100vh !important;
              z-index: 2147483647 !important;
              background: #000 !important;
            }
            html[data-aethera-vp-fs="1"] .html5-video-player video,
            html[data-aethera-vp-fs="1"] video[data-aethera-vp-fs-target="1"] {
              width: 100% !important;
              height: 100% !important;
              max-width: 100vw !important;
              max-height: 100vh !important;
              object-fit: contain !important;
            }
            html[data-aethera-vp-fs="1"] video[data-aethera-vp-fs-target="1"] {
              position: fixed !important;
              top: 0 !important;
              left: 0 !important;
              z-index: 2147483647 !important;
              background: #000 !important;
            }
          `;
          document.head.appendChild(styleEl);
        }
        document.documentElement.setAttribute("data-aethera-vp-fs", "1");
        if (!document.querySelector(".html5-video-player")) {
          video.setAttribute("data-aethera-vp-fs-target", "1");
        }
        window.dispatchEvent(new Event("resize"));
        return {
          ok: true,
          verified: true,
          detail: "Verified: expanded video player to full viewport (hands-free)",
        };
      }

      showFullscreenHandoff(video);
      return {
        ok: false,
        verified: false,
        requiresUserGesture: true,
        detail: "Fullscreen requires a physical click. Tap 'Tap to Enter Fullscreen' on the page.",
      };
    }
    case "exit_fullscreen": {
      if (document.documentElement.hasAttribute("data-aethera-vp-fs")) {
        document.documentElement.removeAttribute("data-aethera-vp-fs");
        document.getElementById("aethera-video-fullscreen-style")?.remove();
        document.querySelectorAll("[data-aethera-vp-fs-target]").forEach((el) => {
          el.removeAttribute("data-aethera-vp-fs-target");
        });
        window.dispatchEvent(new Event("resize"));
        return { ok: true, verified: true, detail: "Verified: exited video viewport fullscreen" };
      }
      if (document.fullscreenElement && typeof document.exitFullscreen === "function") {
        void document.exitFullscreen().catch(() => {});
        const exited = !document.fullscreenElement;
        return {
          ok: exited,
          verified: exited,
          detail: exited ? "Verified: exited fullscreen" : "Exit fullscreen attempted but not verified",
        };
      }
      const fsBtn = document.querySelector<HTMLElement>(
        ".ytp-fullscreen-button[aria-pressed='true'], button[aria-label*='Exit full screen' i]"
      );
      if (fsBtn && fsBtn.getBoundingClientRect().width > 0) {
        fsBtn.click();
        const exited = !document.fullscreenElement && !document.querySelector(".html5-video-player.ytp-fullscreen");
        return {
          ok: exited,
          verified: exited,
          detail: exited ? "Verified: exited video player fullscreen" : "Exit fullscreen attempted but not verified",
        };
      }
      return { ok: true, verified: true, detail: "Video player is not in fullscreen" };
    }
    case "theater":
    case "exit_theater": {
      document.getElementById("aethera-fullscreen-handoff")?.remove();
      const wantTheater = command === "theater";
      const isTheater = () =>
        Boolean(document.querySelector(".html5-video-player.ytp-big-mode")) ||
        Boolean(document.querySelector("ytd-watch-flexy[theater]"));
      if (isTheater() === wantTheater) {
        return {
          ok: true,
          verified: true,
          detail: wantTheater ? "Verified: theater mode already active" : "Verified: theater mode already off",
        };
      }
      const theaterBtn = document.querySelector<HTMLElement>(
        ".ytp-size-button, [data-tooltip-target-id='ytp-size-button'], button[aria-label*='Theater' i], button[aria-label*='Theatre' i], button[aria-label*='Cinema' i], button[title*='Theater' i], button[title*='Theatre' i]"
      );
      if (theaterBtn) {
        theaterBtn.click();
      }
      if (isTheater() !== wantTheater) {
        const player = document.querySelector<HTMLElement>(".html5-video-player, ytd-watch-flexy");
        if (player) {
          player.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "t",
              code: "KeyT",
              keyCode: 84,
              which: 84,
              bubbles: true,
              cancelable: true,
            })
          );
        } else if (!theaterBtn) {
          return { ok: false, verified: false, detail: "Theater mode control not found on this player" };
        }
      }
      const verified = isTheater() === wantTheater;
      return {
        ok: verified,
        verified,
        detail: verified
          ? wantTheater
            ? "Verified: theater mode enabled"
            : "Verified: theater mode disabled"
          : "Theater mode attempted but not verified",
      };
    }
    case "speed_up": {
      const targetRate = Math.min(2, Math.round((video.playbackRate + 0.25) * 100) / 100);
      video.playbackRate = targetRate;
      const verified = Math.abs(video.playbackRate - targetRate) < 0.01;
      return {
        ok: verified,
        verified,
        detail: verified
          ? `Verified: playback speed set to ${video.playbackRate}x`
          : `Attempted speed ${targetRate}x but actual playbackRate is ${video.playbackRate}x`,
      };
    }
    case "speed_down": {
      const targetRate = Math.max(0.25, Math.round((video.playbackRate - 0.25) * 100) / 100);
      video.playbackRate = targetRate;
      const verified = Math.abs(video.playbackRate - targetRate) < 0.01;
      return {
        ok: verified,
        verified,
        detail: verified
          ? `Verified: playback speed set to ${video.playbackRate}x`
          : `Attempted speed ${targetRate}x but actual playbackRate is ${video.playbackRate}x`,
      };
    }
    case "speed_normal": {
      video.playbackRate = 1;
      const verified = Math.abs(video.playbackRate - 1) < 0.01;
      return {
        ok: verified,
        verified,
        detail: verified
          ? "Verified: playback speed reset to 1x"
          : `Attempted speed 1x but actual playbackRate is ${video.playbackRate}x`,
      };
    }
    case "set_speed": {
      const rate = typeof value === "number" ? value : parseFloat(String(value ?? "1"));
      if (!Number.isFinite(rate) || rate < 0.25 || rate > 4) {
        return { ok: false, verified: false, detail: `Invalid playback speed: ${value}` };
      }
      video.defaultPlaybackRate = rate;
      video.playbackRate = rate;
      video.dispatchEvent(new Event("ratechange"));
      const verified = Math.abs(video.playbackRate - rate) < 0.01;
      return {
        ok: verified,
        verified,
        detail: verified
          ? `Verified: playback speed set to ${video.playbackRate}x`
          : `Attempted speed ${rate}x but actual playbackRate is ${video.playbackRate}x`,
      };
    }
    case "seek_forward": {
      const sec = typeof value === "number" ? value : parseFloat(String(value ?? "10"));
      const delta = Number.isFinite(sec) ? Math.abs(sec) : 10;
      const before = video.currentTime;
      const targetTime =
        Number.isFinite(video.duration) && video.duration > 0
          ? Math.min(video.duration, before + delta)
          : before + delta;
      video.currentTime = targetTime;
      const after = video.currentTime;
      const verified = Math.abs(after - targetTime) <= 2 || Boolean(video.seeking);
      return {
        ok: true,
        verified,
        detail: verified
          ? `Verified: seeked forward ${delta}s to ${Math.round(after)}s`
          : `Attempted seek forward ${delta}s to ${Math.round(targetTime)}s (not verified: currentTime=${Math.round(after)}s)`,
      };
    }
    case "seek_backward": {
      const sec = typeof value === "number" ? value : parseFloat(String(value ?? "10"));
      const delta = Number.isFinite(sec) ? Math.abs(sec) : 10;
      const before = video.currentTime;
      const targetTime = Math.max(0, before - delta);
      video.currentTime = targetTime;
      const after = video.currentTime;
      const verified = Math.abs(after - targetTime) <= 2 || Boolean(video.seeking);
      return {
        ok: true,
        verified,
        detail: verified
          ? `Verified: seeked backward ${delta}s to ${Math.round(after)}s`
          : `Attempted seek backward ${delta}s to ${Math.round(targetTime)}s (not verified: currentTime=${Math.round(after)}s)`,
      };
    }
    case "seek_to": {
      const sec = typeof value === "number" ? value : parseFloat(String(value ?? "0"));
      if (!Number.isFinite(sec) || sec < 0) return { ok: false, verified: false, detail: `Invalid timestamp: ${value}` };
      const targetTime = Number.isFinite(video.duration) && video.duration > 0 ? Math.min(video.duration, sec) : sec;
      video.currentTime = targetTime;
      const after = video.currentTime;
      const verified = Math.abs(after - targetTime) <= 2 || Boolean(video.seeking);
      return {
        ok: true,
        verified,
        detail: verified
          ? `Verified: jumped to ${Math.round(after)}s`
          : `Attempted jump to ${Math.round(targetTime)}s (not verified: currentTime=${Math.round(after)}s)`,
      };
    }
    case "discover_tracks": {
      const tracks = Array.from(video.textTracks || []).map((t) => `${t.label || t.language || "track"} (${t.kind}, ${t.mode})`);
      return {
        ok: true,
        verified: true,
        detail: tracks.length ? `Available tracks: ${tracks.join(", ")}` : "No caption/subtitle tracks exposed by this media element",
      };
    }
    case "quality_up":
    case "quality_down":
    case "set_quality": {
      const setBtn = document.querySelector<HTMLElement>(".ytp-settings-button");
      if (!setBtn) return { ok: false, verified: false, detail: "Player settings button not found for quality selection" };
      setBtn.click();
      const menuItems = Array.from(document.querySelectorAll<HTMLElement>(".ytp-settings-menu .ytp-menuitem"));
      const qualityItem = menuItems.find((el) => /quality/i.test(el.textContent || ""));
      if (!qualityItem) return { ok: false, verified: false, detail: "Quality menu item not found in player settings" };
      qualityItem.click();
      const qOptions = Array.from(
        document.querySelectorAll<HTMLElement>(".ytp-quality-menu .ytp-menuitem, .ytp-panel-menu .ytp-menuitem")
      )
        .map((el) => {
          const txt = (el.textContent || "").trim();
          const m = txt.match(/(\d{3,4})p/i);
          return { el, txt, p: m ? parseInt(m[1], 10) : 0 };
        })
        .filter((o) => o.p > 0);
      if (qOptions.length === 0) return { ok: false, verified: false, detail: "Quality options not exposed by player UI" };
      let chosen = qOptions[0];
      if (command === "quality_up") {
        chosen = qOptions.sort((a, b) => b.p - a.p)[0];
      } else if (command === "quality_down") {
        chosen = qOptions.sort((a, b) => a.p - b.p)[0];
      } else if (value) {
        const wantP = parseInt(String(value).replace(/\D/g, ""), 10);
        const exact = qOptions.find((o) => o.p === wantP);
        if (!exact) {
          return { ok: false, verified: false, detail: `Requested quality ${wantP}p not available in player menu` };
        }
        chosen = exact;
      }
      chosen.el.click();
      const activeEl = document.querySelector<HTMLElement>(".ytp-quality-menu .ytp-menuitem[aria-checked='true']");
      const verified = Boolean(activeEl && (activeEl === chosen.el || (activeEl.textContent || "").includes(`${chosen.p}p`)));
      return {
        ok: true,
        verified,
        detail: verified
          ? `Verified: video quality set to ${chosen.txt}`
          : `Attempted quality ${chosen.txt} (not verified — player did not expose active quality confirmation)`,
      };
    }
    case "captions": {
      const ccBtn = document.querySelector<HTMLElement>(".ytp-subtitles-button, button[aria-label*='Subtitles' i]");
      if (ccBtn) {
        ccBtn.click();
        return { ok: true, detail: "Toggled captions/subtitles" };
      }
      return { ok: false, detail: "Captions button not found" };
    }
    case "settings": {
      const setBtn = document.querySelector<HTMLElement>(".ytp-settings-button, button[aria-label*='Settings' i]");
      if (setBtn) {
        setBtn.click();
        return { ok: true, detail: "Opened video player settings (quality/speed)" };
      }
      return { ok: false, detail: "Player settings button not found" };
    }
    case "focus_player": {
      const player = document.querySelector<HTMLElement>("#movie_player, video.html5-main-video, video");
      if (player) {
        const r = player.getBoundingClientRect();
        const cx = Math.round(r.left + r.width / 2);
        const cy = Math.round(r.top + r.height / 2);
        fireMouse(player, "mousemove", cx, cy);
        player.click();
        return { ok: true, detail: `Clicked active video player at (${cx}, ${cy})` };
      }
      return { ok: false, detail: "No active video player found" };
    }
  }
}

function getVerifiedWhatsAppContext(): {
  recipient: string;
  composer: HTMLElement | null;
} {
  const header =
    document.querySelector<HTMLElement>("#main header span[title]") ??
    document.querySelector<HTMLElement>("#main header h1, #main header span");
  const recipient = (header?.getAttribute("title") || header?.textContent || "").trim();

  // Strictly match the active chat message composer; never #side search, contact search, or status input.
  const candidates = Array.from(
    document.querySelectorAll<HTMLElement>(
      '#main footer [role="textbox"][contenteditable="true"], #main footer [contenteditable="true"], footer [role="textbox"][contenteditable="true"]'
    )
  );
  const composer =
    candidates.find((el) => {
      if (el.closest("#side")) return false;
      const aria = (el.getAttribute("aria-label") || el.getAttribute("data-placeholder") || "").toLowerCase();
      if (aria.includes("search") || aria.includes("status")) return false;
      return true;
    }) ?? null;

  return { recipient, composer };
}

function doWhatsAppAction(action: Extract<Action, { type: "WHATSAPP_ACTION" }>): ActionResult {
  const { recipient, composer } = getVerifiedWhatsAppContext();
  if (!recipient) {
    return { ok: false, verified: false, detail: "No active WhatsApp chat detected" };
  }
  if (!composer) {
    return { ok: false, verified: false, detail: `WhatsApp message composer not found for "${recipient}"` };
  }
  if (
    action.expectedRecipient &&
    recipient.toLowerCase().trim() !== action.expectedRecipient.toLowerCase().trim()
  ) {
    return {
      ok: false,
      verified: false,
      detail: `Recipient changed from "${action.expectedRecipient}" to "${recipient}" — action cancelled`,
      data: { recipient },
    };
  }

  if (action.op === "verify_chat") {
    return {
      ok: true,
      verified: true,
      detail: `Verified active WhatsApp chat: ${recipient}`,
      data: { recipient, composerText: (composer.textContent || "").trim() },
    };
  }

  if (action.op === "clear_composer") {
    composer.focus();
    if (typeof document.execCommand === "function") {
      document.execCommand("selectAll", false);
      document.execCommand("delete", false);
    }
    composer.textContent = "";
    composer.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    const cleared = (composer.textContent || "").trim().length === 0;
    return {
      ok: cleared,
      verified: cleared,
      detail: cleared ? "Cleared WhatsApp message composer" : "Failed to clear composer",
      data: { recipient, composerText: "" },
    };
  }

  if (action.op === "insert_draft") {
    const text = (action.text ?? "").trim();
    if (!text) {
      return { ok: false, verified: false, detail: "Cannot insert empty draft" };
    }
    composer.focus();
    if (typeof document.execCommand === "function") {
      document.execCommand("selectAll", false);
      document.execCommand("delete", false);
    }
    composer.textContent = "";
    const inserted =
      typeof document.execCommand === "function" && document.execCommand("insertText", false, text);
    if (!inserted || !(composer.textContent || "").includes(text)) {
      composer.textContent = text;
      composer.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    }
    const actual = (composer.textContent || "").trim();
    const verified = actual.includes(text);
    return {
      ok: verified,
      verified,
      detail: verified ? `Draft ready for ${recipient}: "${actual}"` : "Failed to verify draft insertion",
      data: { recipient, composerText: actual },
    };
  }

  // send_verified
  const draft = (composer.textContent || "").trim();
  if (!draft) {
    return { ok: false, verified: false, detail: "Composer is empty — refusing to send empty message" };
  }
  const msgSelector = '#main [data-testid="msg-container"], #main .message-out, #main [role="row"]';
  const beforeCount = document.querySelectorAll(msgSelector).length;

  const sendBtn =
    document.querySelector<HTMLElement>('#main footer button[aria-label*="Send" i]') ??
    document.querySelector<HTMLElement>('#main footer span[data-icon="send"]')?.closest("button, [role='button']") ??
    document.querySelector<HTMLElement>('button[aria-label="Send" i], span[data-icon="send"]');

  if (sendBtn && sendBtn instanceof HTMLElement) {
    sendBtn.click();
  } else {
    composer.focus();
    composer.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
    composer.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
  }

  const afterText = (composer.textContent || "").trim();
  const afterCount = document.querySelectorAll(msgSelector).length;
  const composerCleared = afterText.length === 0;
  const messageAppeared = afterCount > beforeCount || Array.from(document.querySelectorAll(msgSelector)).some((el) => (el.textContent || "").includes(draft));
  const verified = composerCleared && (beforeCount === 0 || messageAppeared);

  return {
    ok: verified,
    verified,
    detail: verified
      ? `Verified sent to ${recipient}: "${draft}"`
      : `Send attempted to ${recipient} (not verified: composerCleared=${composerCleared}, messageAppeared=${messageAppeared})`,
    data: { recipient, sentText: draft, composerCleared, messageAppeared },
  };
}

export function executeAction(action: Action): ActionResult {
  try {
    switch (action.type) {
      case "CLICK":
        return doClick(action.x, action.y);
      case "TYPE":
        return doType(action.text, action.x, action.y);
      case "SCROLL":
        return doScroll(action.dy, action.dx);
      case "PRESS":
        return doPress(action.key);
      case "TYPE_INTO":
        return doTypeInto(action.target, action.text, action.clear);
      case "CLICK_TARGET":
        return doClickTarget(action.target, action.titleFilter);
      case "MEDIA_CONTROL":
        return doMediaControl(action.command, action.value);
      case "WHATSAPP_ACTION":
        return doWhatsAppAction(action);
      default:
        return { ok: false, detail: `Unknown action: ${JSON.stringify(action)}` };
    }
  } catch (err) {
    return { ok: false, detail: `Exception: ${(err as Error).message}` };
  }
}