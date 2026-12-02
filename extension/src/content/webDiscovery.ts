import { redactText } from "../sanitizer/detector";

export type VisibilityState =
  | "visible"
  | "offscreen"
  | "collapsed"
  | "hidden_css"
  | "disabled"
  | "restricted";

export type CapabilityCategory =
  | "search"
  | "navigation"
  | "form"
  | "media"
  | "menu"
  | "download"
  | "upload"
  | "sort_filter"
  | "dialog"
  | "action";

export type ExecutionMethod =
  | "media_api"
  | "dom_direct"
  | "expand_and_click"
  | "scroll_and_click"
  | "browser_api";

export interface PageCapability {
  id: string;
  name: string;
  category: CapabilityCategory;
  description: string;
  accessibleName: string;
  currentState: string;
  visibilityState: VisibilityState;
  enabled: boolean;
  supportedActions: string[];
  confidence: number;
  executionMethod: ExecutionMethod;
  verificationMethod: string;
  restrictions: string[];
}

export interface PageCapabilityMap {
  origin: string;
  path: string;
  title: string;
  discoveredAt: number;
  totalElementsScanned: number;
  crossOriginIframes: number;
  shadowRootsScanned: number;
  capabilities: PageCapability[];
}

let cachedMap: PageCapabilityMap | null = null;
let cacheUrl = "";
let observerInstalled = false;

export function invalidateDiscoveryCache(): void {
  cachedMap = null;
}

export function installDiscoveryObserver(): void {
  if (observerInstalled || typeof document === "undefined" || typeof MutationObserver === "undefined") return;
  observerInstalled = true;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const obs = new MutationObserver(() => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      cachedMap = null;
    }, 150);
  });
  if (document.body) {
    obs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-expanded", "open", "hidden", "disabled", "class"] });
  }
}

function getLabel(el: Element): string {
  const raw =
    el.getAttribute("aria-label") ||
    el.getAttribute("title") ||
    el.getAttribute("placeholder") ||
    (el instanceof HTMLInputElement && el.type !== "password" ? el.name || el.id : "") ||
    el.textContent ||
    "";
  return redactText(raw.replace(/\s+/g, " ").trim().slice(0, 100)).text;
}

function isDisabled(el: Element): boolean {
  if ((el as HTMLButtonElement).disabled === true) return true;
  if (el.getAttribute("aria-disabled") === "true") return true;
  return false;
}

function findCollapsedTrigger(el: Element): HTMLElement | null {
  const details = el.closest("details:not([open])");
  if (details) {
    return details.querySelector<HTMLElement>("summary") ?? (details as HTMLElement);
  }
  const hiddenMenu = el.closest('[hidden], [aria-hidden="true"], [style*="display: none"], [style*="display:none"]');
  if (hiddenMenu) {
    if (hiddenMenu.id) {
      const ctrl = document.querySelector<HTMLElement>(`[aria-controls="${CSS.escape(hiddenMenu.id)}"]`);
      if (ctrl) return ctrl;
    }
    const prev = hiddenMenu.previousElementSibling as HTMLElement | null;
    if (prev && (prev.hasAttribute("aria-expanded") || prev.tagName === "BUTTON")) return prev;
  }
  return null;
}

export function classifyVisibility(el: Element): VisibilityState {
  if (isDisabled(el)) return "disabled";
  if (findCollapsedTrigger(el)) return "collapsed";
  const style = typeof getComputedStyle === "function" ? getComputedStyle(el) : null;
  if (style && (style.display === "none" || style.visibility === "hidden")) return "hidden_css";
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return "hidden_css";
  const vw = typeof window !== "undefined" ? window.innerWidth || 1280 : 1280;
  const vh = typeof window !== "undefined" ? window.innerHeight || 800 : 800;
  if (r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw) return "offscreen";
  return "visible";
}

function inferCategory(el: Element, label: string): CapabilityCategory {
  const tag = el.tagName.toLowerCase();
  const role = (el.getAttribute("role") || "").toLowerCase();
  const low = label.toLowerCase();
  const type = (el.getAttribute("type") || "").toLowerCase();

  if (tag === "video" || tag === "audio") return "media";
  if (type === "file") return "upload";
  if (el.hasAttribute("download") || /\bdownload\b/i.test(low)) return "download";
  if (type === "search" || role === "searchbox" || /\bsearch\b/i.test(low)) return "search";
  if (/\bsort\b|\bfilter\b|\bnewest\b|\boldest\b/i.test(low)) return "sort_filter";
  if (el.hasAttribute("aria-expanded") || tag === "summary" || role === "menuitem" || /\bmenu\b/i.test(low)) return "menu";
  if (role === "dialog") return "dialog";
  if (tag === "input" || tag === "textarea" || tag === "select" || tag === "form") return "form";
  if (tag === "a" || role === "link" || /\bnext\b|\bprev\b|\bpage\b/i.test(low)) return "navigation";
  return "action";
}

function collectRoots(root: ParentNode, out: { roots: ParentNode[]; shadowCount: number; crossOriginCount: number }) {
  out.roots.push(root);
  const all = Array.from(root.querySelectorAll("*")).slice(0, 400);
  for (const el of all) {
    if ((el as HTMLElement).shadowRoot) {
      out.shadowCount++;
      collectRoots((el as HTMLElement).shadowRoot!, out);
    }
    if (el.tagName === "IFRAME") {
      try {
        const doc = (el as HTMLIFrameElement).contentDocument;
        if (doc) collectRoots(doc, out);
        else out.crossOriginCount++;
      } catch {
        out.crossOriginCount++;
      }
    }
  }
}

export function discoverPageCapabilities(forceRefresh = false): PageCapabilityMap {
  installDiscoveryObserver();
  const curUrl = typeof location !== "undefined" ? location.href : "";
  if (!forceRefresh && cachedMap && cacheUrl === curUrl) {
    return cachedMap;
  }

  const rootInfo = { roots: [] as ParentNode[], shadowCount: 0, crossOriginCount: 0 };
  if (typeof document !== "undefined") {
    collectRoots(document, rootInfo);
  }

  const capabilities: PageCapability[] = [];
  const selector =
    'video, audio, button, a[href], input:not([type="hidden"]), textarea, select, summary, [role="button"], [role="link"], [role="searchbox"], [role="menuitem"], [role="tab"], [aria-expanded]';

  let scanned = 0;
  for (const root of rootInfo.roots) {
    const els = Array.from(root.querySelectorAll(selector));
    for (const el of els) {
      if (scanned >= 350 || capabilities.length >= 80) break;
      scanned++;

      const tag = el.tagName.toLowerCase();
      if (tag === "video" || tag === "audio") {
        const m = el as HTMLMediaElement;
        const tracks = m.textTracks ? m.textTracks.length : 0;
        capabilities.push({
          id: `media-${capabilities.length + 1}`,
          name: tag === "video" ? "HTML5 Video Player" : "HTML5 Audio Player",
          category: "media",
          description: `Controls ${tag} playback, speed, volume, seek, and ${tracks} caption track(s)`,
          accessibleName: getLabel(el) || tag,
          currentState: m.paused ? "paused" : "playing",
          visibilityState: classifyVisibility(el),
          enabled: true,
          supportedActions: ["play", "pause", "seek", "set_speed", "volume", "mute", "fullscreen"],
          confidence: 0.98,
          executionMethod: "media_api",
          verificationMethod: "Check HTMLMediaElement.paused, currentTime, playbackRate, volume",
          restrictions: tracks === 0 ? ["No textTracks exposed"] : [],
        });
        continue;
      }

      const label = getLabel(el);
      if (!label) continue;
      const vis = classifyVisibility(el);
      const cat = inferCategory(el, label);
      const method: ExecutionMethod =
        vis === "collapsed" ? "expand_and_click" : vis === "offscreen" ? "scroll_and_click" : "dom_direct";

      capabilities.push({
        id: `cap-${capabilities.length + 1}`,
        name: label,
        category: cat,
        description: `${cat} control (<${tag}>)`,
        accessibleName: label,
        currentState: el.getAttribute("aria-expanded") === "true" ? "expanded" : el.getAttribute("aria-expanded") === "false" ? "collapsed" : vis,
        visibilityState: vis,
        enabled: vis !== "disabled",
        supportedActions: tag === "input" || tag === "textarea" ? ["type", "clear"] : ["click"],
        confidence: vis === "visible" ? 0.95 : 0.8,
        executionMethod: method,
        verificationMethod: "Re-observe DOM state / attribute change",
        restrictions: vis === "disabled" ? ["Element is disabled"] : vis === "hidden_css" ? ["Hidden by CSS"] : [],
      });
    }
  }

  if (rootInfo.crossOriginCount > 0) {
    capabilities.push({
      id: "restricted-iframes",
      name: `${rootInfo.crossOriginCount} cross-origin iframe(s)`,
      category: "dialog",
      description: "Cross-origin embedded frame(s) inaccessible due to browser same-origin policy",
      accessibleName: "Cross-origin iframe",
      currentState: "restricted",
      visibilityState: "restricted",
      enabled: false,
      supportedActions: [],
      confidence: 1,
      executionMethod: "browser_api",
      verificationMethod: "Cannot inspect cross-origin DOM",
      restrictions: ["Blocked by browser same-origin security policy"],
    });
  }

  const map: PageCapabilityMap = {
    origin: typeof location !== "undefined" ? location.origin : "",
    path: typeof location !== "undefined" ? location.pathname : "",
    title: typeof document !== "undefined" ? redactText(document.title || "").text : "",
    discoveredAt: Date.now(),
    totalElementsScanned: scanned,
    crossOriginIframes: rootInfo.crossOriginCount,
    shadowRootsScanned: rootInfo.shadowCount,
    capabilities,
  };

  cachedMap = map;
  cacheUrl = curUrl;
  return map;
}

export function expandCollapsedElement(query: string): { ok: boolean; detail: string; element?: HTMLElement } {
  if (typeof document === "undefined") return { ok: false, detail: "No document" };
  const q = query.toLowerCase().trim();
  const triggers = Array.from(
    document.querySelectorAll<HTMLElement>('[aria-expanded="false"], details:not([open]) > summary')
  );
  for (const trig of triggers) {
    const label = getLabel(trig).toLowerCase();
    if (!q || q === "menu" || q === "hidden" || label.includes(q)) {
      trig.scrollIntoView?.({ block: "center", behavior: "instant" });
      trig.click();
      invalidateDiscoveryCache();
      return { ok: true, detail: `Expanded collapsed control "${getLabel(trig) || trig.tagName}"`, element: trig };
    }
  }
  return { ok: false, detail: `No collapsed menu/control matching "${query}"` };
}
