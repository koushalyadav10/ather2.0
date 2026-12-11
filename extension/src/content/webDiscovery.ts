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

export interface ExtractedTable {
  id: string;
  caption: string;
  kind: "html" | "aria";
  headers: string[];
  rows: Record<string, string>[];
  rawRows: string[][];
  totalRowCount: number;
  truncated: boolean;
  hasPagination: boolean;
  paginationControls: string[];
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
  tables: ExtractedTable[];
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

function detectPaginationNear(el: Element): string[] {
  const container = el.closest("section, main, article, div") ?? el.parentElement;
  if (!container) return [];
  const controls: string[] = [];
  const candidates = Array.from(
    container.querySelectorAll<HTMLElement>(
      'nav[aria-label*="pagination" i] button, nav[aria-label*="pagination" i] a, .pagination button, .pagination a, button[aria-label*="next" i], button[aria-label*="prev" i], a[aria-label*="next" i], a[aria-label*="prev" i]'
    )
  );
  for (const c of candidates) {
    if (el.contains(c)) continue;
    const lbl = getLabel(c);
    if (lbl && !controls.includes(lbl)) {
      controls.push(lbl);
      if (controls.length >= 6) break;
    }
  }
  return controls;
}

export function extractStructuredTables(rootDoc: Document | Element = document): ExtractedTable[] {
  if (typeof document === "undefined") return [];
  const MAX_TABLES = 6;
  const MAX_ROWS = 25;
  const MAX_COLS = 15;
  const tables: ExtractedTable[] = [];

  const cleanCell = (raw: string): string =>
    redactText(raw.replace(/\s+/g, " ").trim().slice(0, 160)).text;

  // 1. Native HTML <table> elements
  const htmlTables = Array.from(rootDoc.querySelectorAll("table"));
  for (const tbl of htmlTables) {
    if (tables.length >= MAX_TABLES) break;
    // Skip nested layout tables unless they explicitly have headers/caption
    if (tbl.parentElement?.closest("table") && !tbl.querySelector("th, caption")) continue;

    const rawCaption =
      tbl.querySelector("caption")?.textContent ||
      tbl.getAttribute("aria-label") ||
      tbl.getAttribute("title") ||
      "";
    const caption = rawCaption ? cleanCell(rawCaption) : "";

    const allRows = Array.from(tbl.querySelectorAll("tr")).filter((tr) => tr.closest("table") === tbl);
    if (allRows.length === 0) continue;

    let headerRowEl: HTMLTableRowElement | null = tbl.querySelector("thead tr");
    if (!headerRowEl) {
      headerRowEl = allRows.find((tr) => tr.querySelector("th") !== null) ?? null;
    }

    let headers: string[] = [];
    if (headerRowEl) {
      const hCells = Array.from(headerRowEl.children).filter(
        (c) => c.tagName === "TH" || c.tagName === "TD"
      );
      for (const hc of hCells) {
        const span = Math.max(1, Math.min(5, parseInt(hc.getAttribute("colspan") || "1", 10) || 1));
        const txt = cleanCell(hc.textContent || "");
        for (let s = 0; s < span; s++) {
          headers.push(txt || `Column ${headers.length + 1}`);
        }
      }
    }

    const bodyRowEls = allRows.filter((tr) => tr !== headerRowEl);
    const totalRowCount = bodyRowEls.length;
    const rawRows: string[][] = [];
    let maxRowCols = headers.length;

    for (const tr of bodyRowEls.slice(0, MAX_ROWS)) {
      const cells = Array.from(tr.children).filter((c) => c.tagName === "TD" || c.tagName === "TH");
      const rowVals: string[] = [];
      for (const cell of cells) {
        const span = Math.max(1, Math.min(5, parseInt(cell.getAttribute("colspan") || "1", 10) || 1));
        const val = cleanCell(cell.textContent || "");
        for (let s = 0; s < span; s++) {
          rowVals.push(val);
        }
      }
      if (rowVals.length > maxRowCols) maxRowCols = rowVals.length;
      rawRows.push(rowVals);
    }

    const colCount = Math.min(MAX_COLS, Math.max(headers.length, maxRowCols));
    while (headers.length < colCount) {
      headers.push(`Column ${headers.length + 1}`);
    }
    headers = headers.slice(0, colCount);

    const normalizedRawRows = rawRows.map((r) => {
      const padded = r.slice(0, colCount);
      while (padded.length < colCount) padded.push("");
      return padded;
    });

    const rows = normalizedRawRows.map((r) => {
      const rec: Record<string, string> = {};
      for (let c = 0; c < colCount; c++) {
        rec[headers[c]] = r[c];
      }
      return rec;
    });

    const paginationControls = detectPaginationNear(tbl);
    tables.push({
      id: `table-${tables.length + 1}`,
      caption: caption || `Table ${tables.length + 1}`,
      kind: "html",
      headers,
      rows,
      rawRows: normalizedRawRows,
      totalRowCount,
      truncated: totalRowCount > MAX_ROWS || maxRowCols > MAX_COLS,
      hasPagination: paginationControls.length > 0,
      paginationControls,
    });
  }

  // 2. ARIA [role="table"], [role="grid"], [role="treegrid"]
  const ariaTables = Array.from(
    rootDoc.querySelectorAll('[role="table"], [role="grid"], [role="treegrid"]')
  );
  for (const at of ariaTables) {
    if (tables.length >= MAX_TABLES) break;
    if (at.closest("#pane-side")) continue; // WhatsApp sidebar handled by observeActiveChat

    const rowEls = Array.from(at.querySelectorAll('[role="row"]'));
    if (rowEls.length === 0) continue;

    const headerRow = rowEls.find((r) => r.querySelector('[role="columnheader"]') !== null);
    let headers: string[] = headerRow
      ? Array.from(headerRow.querySelectorAll('[role="columnheader"]')).map(
          (h, idx) => cleanCell(h.textContent || "") || `Column ${idx + 1}`
        )
      : [];

    const dataRowEls = rowEls.filter((r) => r !== headerRow);
    const totalRowCount = dataRowEls.length;
    const rawRows: string[][] = [];
    let maxRowCols = headers.length;

    for (const r of dataRowEls.slice(0, MAX_ROWS)) {
      const cells = Array.from(r.querySelectorAll('[role="cell"], [role="gridcell"]'));
      if (cells.length === 0) continue;
      const vals = cells.map((c) => cleanCell(c.textContent || ""));
      if (vals.length > maxRowCols) maxRowCols = vals.length;
      rawRows.push(vals);
    }

    if (rawRows.length === 0 && headers.length === 0) continue;
    const colCount = Math.min(MAX_COLS, Math.max(headers.length, maxRowCols));
    while (headers.length < colCount) headers.push(`Column ${headers.length + 1}`);
    headers = headers.slice(0, colCount);

    const normalizedRawRows = rawRows.map((r) => {
      const padded = r.slice(0, colCount);
      while (padded.length < colCount) padded.push("");
      return padded;
    });
    const rows = normalizedRawRows.map((r) => {
      const rec: Record<string, string> = {};
      for (let c = 0; c < colCount; c++) rec[headers[c]] = r[c];
      return rec;
    });

    const paginationControls = detectPaginationNear(at);
    tables.push({
      id: `table-${tables.length + 1}`,
      caption: getLabel(at) || `ARIA Table ${tables.length + 1}`,
      kind: "aria",
      headers,
      rows,
      rawRows: normalizedRawRows,
      totalRowCount,
      truncated: totalRowCount > MAX_ROWS || maxRowCols > MAX_COLS,
      hasPagination: paginationControls.length > 0,
      paginationControls,
    });
  }

  return tables;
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

  const tables = typeof document !== "undefined" ? extractStructuredTables(document) : [];

  const map: PageCapabilityMap = {
    origin: typeof location !== "undefined" ? location.origin : "",
    path: typeof location !== "undefined" ? location.pathname : "",
    title: typeof document !== "undefined" ? redactText(document.title || "").text : "",
    discoveredAt: Date.now(),
    totalElementsScanned: scanned,
    crossOriginIframes: rootInfo.crossOriginCount,
    shadowRootsScanned: rootInfo.shadowCount,
    capabilities,
    tables,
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
