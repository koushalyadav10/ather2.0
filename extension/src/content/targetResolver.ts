import type { LayoutNode } from "../shared/types";
import { collectSnapshot } from "../sanitizer/domSanitizer";

export type Want = "input" | "clickable";

const norm = (s: string) =>
  s.toLowerCase().replace(/\be-mail\b/g, "email").replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();

function editDist(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp: number[] = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const tmp = dp[j];
      dp[j] = a[i - 1] === b[j - 1] ? prev : 1 + Math.min(prev, dp[j], dp[j - 1]);
      prev = tmp;
    }
  }
  return dp[n];
}

export function scoreLabel(label: string, query: string): number {
  const l = norm(label);
  const q = norm(query);
  if (!l || !q) return 0;
  if (l === q) return 100;

  const lWords = l.split(" ");
  const qt = q.split(" ");
  // Reject weak partial matches where a single short generic word matches inside a long notification/description aria-label
  const isWeakSingleWordInLongLabel =
    qt.length === 1 && lWords.length >= 6 && q.length < 12 && q.length / l.length < 0.2;

  if (l.startsWith(q)) return isWeakSingleWordInLongLabel ? 25 : 85;
  if (l.includes(q)) return isWeakSingleWordInLongLabel ? 20 : 70;
  if (q.includes(l) && l.length >= 3) return 55;
  const lt = new Set(lWords);
  const hit = qt.filter((t) => lt.has(t)).length;
  if (hit > 0) {
    if (isWeakSingleWordInLongLabel) return 20;
    return Math.round((50 * hit) / qt.length);
  }
  // Fuzzy fallback for minor STT phonetic distortions (e.g. "develops" -> "DEVOPS", "support" -> "Sports")
  if (!l.includes(" ") && !q.includes(" ") && l.length >= 4 && q.length >= 4) {
    const maxD = Math.min(2, Math.floor(Math.min(l.length, q.length) / 3));
    const d = editDist(l, q);
    if (d <= maxD) return 52 - d * 5;
  }
  return 0;
}

const NON_TEXT = new Set(["button", "submit", "reset", "checkbox", "radio", "range", "color", "image", "file", "hidden"]);

function isTextInput(n: LayoutNode): boolean {
  if (n.tag === "textarea") return true;
  if (n.tag !== "input") {
    return n.role === "textbox" || n.role === "searchbox";
  }
  const t = n.inputType ?? "text";
  // Never auto-type into password fields. Credentials need explicit human confirmation (Phase 9).
  return t !== "password" && !NON_TEXT.has(t);
}

export function findTarget(
  nodes: LayoutNode[],
  query: string,
  want: Want,
  minScore = 40
): { node: LayoutNode; score: number } | null {
  let best: { node: LayoutNode; score: number } | null = null;
  for (const n of nodes) {
    if (!n.interactive) continue;
    if (want === "input" ? !isTextInput(n) : n.tag === "input" && isTextInput(n)) continue;
    const score = scoreLabel(n.text, query);
    if (score < minScore) continue;
    if (
      !best ||
      score > best.score ||
      (score === best.score && n.rect.y < best.node.rect.y)
    ) {
      best = { node: n, score };
    }
  }
  return best;
}

function resolveNthResult(
  index: number,
  titleFilter?: string
): { x: number; y: number; label: string; mismatch?: string } | null {
  if (typeof document === "undefined" || index < 1) return null;
  const selectors = [
    "ytd-video-renderer a#video-title",
    "ytd-rich-item-renderer a#video-title",
    "ytd-compact-video-renderer a#video-title",
    "a#video-title",
    "#pane-side [role='listitem']",
    "#search a h3",
    "[role='main'] tr[role='row']",
    "table tbody tr[role='row']",
    "[role='main'] [role='listitem']",
    "main a[href]",
    "article a[href]",
  ];
  const seen = new Set<Element>();
  const candidates: HTMLElement[] = [];
  for (const sel of selectors) {
    const els = Array.from(document.querySelectorAll<HTMLElement>(sel));
    for (const el of els) {
      if (el.closest("ytd-ad-slot-renderer, ytd-promoted-sparkles-web-renderer, [data-ad]")) continue;
      const link = (el.closest("a") as HTMLElement | null) ?? el;
      if (seen.has(link)) continue;
      const r = link.getBoundingClientRect();
      const label = (el.textContent || link.getAttribute("aria-label") || "").trim();
      if (r.width > 0 && r.height > 0 && label.length >= 3) {
        seen.add(link);
        candidates.push(link);
      }
    }
    if (candidates.length >= index) break;
  }
  const picked = candidates[index - 1];
  if (!picked) return null;
  const label = (picked.textContent || picked.getAttribute("aria-label") || `Result ${index}`).trim();
  if (titleFilter && scoreLabel(label, titleFilter) < 40) {
    return {
      x: 0,
      y: 0,
      label,
      mismatch: `Result #${index} is "${label}", which does not match "${titleFilter}"`,
    };
  }
  if (typeof picked.scrollIntoView === "function") {
    picked.scrollIntoView({ block: "center", behavior: "instant" });
  }
  const r = picked.getBoundingClientRect();
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), label };
}

function resolveLiveDynamicClickable(
  query: string
): { x: number; y: number; label: string; mismatch?: string } | null {
  if (typeof document === "undefined") return null;
  const qNorm = norm(query);
  if (!qNorm) return null;

  // Prefer WhatsApp chat sidebar rows first when present
  const chatRows = Array.from(
    document.querySelectorAll<HTMLElement>(
      '#pane-side [role="listitem"], #pane-side [role="row"], #pane-side [role="gridcell"], [data-testid="cell-frame-container"]'
    )
  );
  if (chatRows.length > 0) {
    const exactMatches: { el: HTMLElement; label: string; top: number }[] = [];
    const partialMatches: { el: HTMLElement; label: string; score: number; top: number }[] = [];
    for (const row of chatRows) {
      const r = row.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      const titleEl = row.querySelector<HTMLElement>("span[title]");
      const label = (titleEl?.getAttribute("title") || titleEl?.textContent || row.textContent || "").trim();
      if (!label) continue;
      const lNorm = norm(label);
      if (lNorm === qNorm) {
        // Deduplicate nested role=listitem / role=row / role=gridcell inside the same chat row
        const sameRow = exactMatches.some((m) => Math.abs(m.top - r.top) < 16 || m.el.contains(row) || row.contains(m.el));
        if (!sameRow) exactMatches.push({ el: row, label, top: r.top });
      } else {
        const sc = scoreLabel(label, query);
        if (sc >= 65) {
          const sameRow = partialMatches.some((m) => Math.abs(m.top - r.top) < 16 || m.el.contains(row) || row.contains(m.el));
          if (!sameRow) partialMatches.push({ el: row, label, score: sc, top: r.top });
        }
      }
    }
    if (exactMatches.length > 1) {
      // In WhatsApp Web search results, the same contact name can appear once under "Chats"
      // and again lower down under "Messages". Prefer the top-most match when a "Messages"
      // section divider sits above the later match.
      const sortedExact = [...exactMatches].sort((a, b) => a.top - b.top);
      const paneSide = document.getElementById("pane-side");
      const msgHeader = paneSide
        ? Array.from(paneSide.querySelectorAll<HTMLElement>("div, span")).find(
            (el) => el.childElementCount === 0 && /^messages$/i.test((el.textContent || "").trim())
          )
        : null;
      const msgHeaderTop = msgHeader ? msgHeader.getBoundingClientRect().top : Infinity;
      const topChats = sortedExact.filter((m) => m.top < msgHeaderTop);
      if (msgHeader && topChats.length === 1) {
        const pickedChat = topChats[0];
        if (typeof pickedChat.el.scrollIntoView === "function") {
          pickedChat.el.scrollIntoView({ block: "center", behavior: "instant" });
        }
        const r = pickedChat.el.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), label: pickedChat.label };
      }
      return {
        x: 0,
        y: 0,
        label: query,
        mismatch: `Multiple visible chats match "${query}". Please clarify which contact to open.`,
      };
    }
    const picked = exactMatches[0] ?? partialMatches.sort((a, b) => b.score - a.score)[0];
    if (picked) {
      if (typeof picked.el.scrollIntoView === "function") {
        picked.el.scrollIntoView({ block: "center", behavior: "instant" });
      }
      const r = picked.el.getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), label: picked.label };
    }
  }

  // Generic live DOM fallback for non-button/anchor interactive elements (roles, span[title], aria-label)
  const genericEls = Array.from(
    document.querySelectorAll<HTMLElement>(
      '[role="listitem"], [role="row"], [role="gridcell"], [role="option"], [role="button"], [tabindex="0"], button, a[href], span[title]'
    )
  );
  let best: { el: HTMLElement; label: string; score: number } | null = null;
  for (const el of genericEls) {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    if (el.closest('details:not([open]), [hidden], [aria-hidden="true"]')) continue;
    if ((el as HTMLButtonElement).disabled || el.getAttribute("aria-disabled") === "true") continue;
    const label = (el.getAttribute("aria-label") || el.getAttribute("title") || el.textContent || "").trim();
    if (!label || label.length > 120) continue;
    const sc = scoreLabel(label, query);
    if (sc >= 60 && (!best || sc > best.score)) {
      const clickableParent =
        (el.closest('[role="listitem"], [role="row"], [role="gridcell"], [role="button"], [tabindex="0"], button, a[href]') as HTMLElement | null) ??
        el;
      best = { el: clickableParent, label, score: sc };
    }
  }
  if (!best) {
    // Check collapsed menus/details or offscreen elements before giving up
    const allEls = Array.from(
      document.querySelectorAll<HTMLElement>(
        'button, a[href], summary, [role="button"], [role="link"], [role="menuitem"], [role="tab"]'
      )
    );
    for (const el of allEls) {
      const label = (el.getAttribute("aria-label") || el.getAttribute("title") || el.textContent || "").trim();
      if (!label || scoreLabel(label, query) < 60) continue;
      if ((el as HTMLButtonElement).disabled || el.getAttribute("aria-disabled") === "true") {
        return { x: 0, y: 0, label, mismatch: `Control "${label}" is currently disabled` };
      }
      const details = el.closest("details:not([open])");
      if (details) {
        (details as HTMLDetailsElement).open = true;
      } else {
        const hiddenParent = el.closest('[hidden], [aria-hidden="true"]');
        if (hiddenParent?.id) {
          document.querySelector<HTMLElement>(`[aria-controls="${CSS.escape(hiddenParent.id)}"]`)?.click();
        }
      }
      el.scrollIntoView?.({ block: "center", behavior: "instant" });
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2), label };
      }
    }
    return null;
  }
  const r = best.el.getBoundingClientRect();
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), label: best.label };
}

function resolveLiveInputTarget(query: string): { x: number; y: number; label: string } | null {
  if (typeof document === "undefined") return null;
  const q = query.toLowerCase().trim();
  if (q === "search" || q.includes("search")) {
    const searchEl =
      document.querySelector<HTMLElement>(
        'input#search, input[name="search_query"], input[type="search"], [role="searchbox"], #side [contenteditable="true"], [aria-label*="Search" i], [placeholder*="Search" i]'
      );
    if (searchEl) {
      const r = searchEl.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        const label = searchEl.getAttribute("aria-label") || searchEl.getAttribute("placeholder") || "Search";
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), label };
      }
    }
  }
  if (q === "message" || q.includes("message") || q.includes("chat")) {
    const msgEl =
      document.querySelector<HTMLElement>(
        'footer [role="textbox"][contenteditable="true"], #main [role="textbox"][contenteditable="true"], [aria-label*="Type a message" i]'
      );
    if (msgEl) {
      const r = msgEl.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        const label = msgEl.getAttribute("aria-label") || "Message";
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), label };
      }
    }
  }
  return null;
}

export function resolveTarget(
  query: string,
  want: Want,
  titleFilter?: string
): { x: number; y: number; label: string; mismatch?: string } | null {
  if (want === "clickable") {
    const nthMatch = query.match(/^__NTH_RESULT__:(\d+)$/);
    if (nthMatch) {
      return resolveNthResult(parseInt(nthMatch[1], 10), titleFilter);
    }
  }
  const snap = collectSnapshot();
  const hit = findTarget(snap.nodes, query, want);
  if (hit && hit.node.rect.w > 0 && hit.node.rect.h > 0) {
    const { x, y, w, h } = hit.node.rect;
    const cx = Math.round(x + w / 2);
    const cy = Math.round(y + h / 2);
    let atPoint: Element | null = typeof document !== "undefined" ? document.elementFromPoint(cx, cy) : null;
    while (atPoint && atPoint.shadowRoot && typeof atPoint.shadowRoot.elementFromPoint === "function") {
      const inner = atPoint.shadowRoot.elementFromPoint(cx, cy);
      if (!inner || inner === atPoint) break;
      atPoint = inner;
    }
    const atContainer = atPoint?.closest?.('button, a, [role="button"], [role="link"], [role="menuitem"], [role="tab"]') ?? atPoint;
    const atLabel = atContainer
      ? (
          atContainer.getAttribute("aria-label") ||
          atContainer.getAttribute("title") ||
          atContainer.getAttribute("placeholder") ||
          atContainer.textContent ||
          ""
        ).trim()
      : "";
    const isHitVisible =
      !atPoint ||
      (atPoint !== document.documentElement &&
        atPoint !== document.body &&
        !atPoint.closest('details:not([open]), [hidden], [aria-hidden="true"]') &&
        !(atPoint as HTMLButtonElement).disabled &&
        atPoint.getAttribute("aria-disabled") !== "true" &&
        (want !== "clickable" || !hit.node.text || !atLabel || scoreLabel(atLabel, hit.node.text) >= 20));
    if (isHitVisible) {
      return { x: cx, y: cy, label: hit.node.text };
    }
  }
  if (want === "clickable") {
    return resolveLiveDynamicClickable(query);
  }
  return resolveLiveInputTarget(query);
}