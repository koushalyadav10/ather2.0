import { redactText } from "../sanitizer/detector";
import { collectSnapshot } from "../sanitizer/domSanitizer";
import { extractStructuredTables, type ExtractedTable } from "./webDiscovery";

export interface MediaState {
  hasVideo: boolean;
  playing: boolean;
  paused: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  muted: boolean;
  fullscreen: boolean;
  title: string;
}

export interface SearchResultItem {
  index: number;
  title: string;
  subtitle: string;
}

export interface WhatsAppMessagePreview {
  sender: "incoming" | "outgoing" | "unknown";
  author: string;
  text: string;
}

export interface BrowserObservation {
  page: {
    origin: string;
    path: string;
    title: string;
    app: "youtube" | "whatsapp" | "google" | "generic";
  };
  media: MediaState;
  results: SearchResultItem[];
  activeChat: {
    hasComposeBox: boolean;
    composeTextLength: number;
    headerTitle: string;
    hasSearchBox: boolean;
    visibleChats: string[];
    recentMessages?: WhatsAppMessagePreview[];
  } | null;
  headings: string[];
  summaryText: string;
  interactiveLabels: string[];
  tables?: ExtractedTable[];
}

function isVisibleEl(el: Element): boolean {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

function detectApp(origin: string): BrowserObservation["page"]["app"] {
  const low = origin.toLowerCase();
  if (low.includes("youtube.com")) return "youtube";
  if (low.includes("web.whatsapp.com")) return "whatsapp";
  if (low.includes("google.")) return "google";
  return "generic";
}

function observeMedia(app: BrowserObservation["page"]["app"]): MediaState {
  const video =
    document.querySelector<HTMLMediaElement>("video.html5-main-video") ??
    document.querySelector<HTMLMediaElement>("video") ??
    document.querySelector<HTMLMediaElement>("audio");

  let title = "";
  if (app === "youtube") {
    const ytTitle =
      document.querySelector<HTMLElement>("h1.ytd-watch-metadata yt-formatted-string, #title h1 yt-formatted-string, #title h1") ??
      document.querySelector<HTMLElement>("title");
    title = (ytTitle?.textContent ?? document.title ?? "").replace(/\s*-\s*YouTube$/i, "").trim();
  } else {
    title = document.title ?? "";
  }

  const isFullscreen =
    Boolean(document.fullscreenElement) ||
    Boolean(document.querySelector(".html5-video-player.ytp-fullscreen"));

  if (!video) {
    return {
      hasVideo: false,
      playing: false,
      paused: true,
      currentTime: 0,
      duration: 0,
      volume: 1,
      muted: false,
      fullscreen: isFullscreen,
      title: redactText(title).text,
    };
  }

  const playing = !video.paused && !video.ended && video.readyState >= 2;
  return {
    hasVideo: true,
    playing,
    paused: video.paused,
    currentTime: Math.round(video.currentTime * 10) / 10,
    duration: Number.isFinite(video.duration) ? Math.round(video.duration * 10) / 10 : 0,
    volume: Math.round(video.volume * 100) / 100,
    muted: video.muted,
    fullscreen: isFullscreen,
    title: redactText(title).text,
  };
}

function observeResults(app: BrowserObservation["page"]["app"]): SearchResultItem[] {
  const items: SearchResultItem[] = [];
  if (app === "youtube") {
    const cards = Array.from(
      document.querySelectorAll<HTMLElement>("ytd-video-renderer, ytd-rich-item-renderer, ytd-compact-video-renderer")
    );
    for (const card of cards) {
      if (!isVisibleEl(card)) continue;
      if (card.closest("ytd-ad-slot-renderer, ytd-promoted-sparkles-web-renderer")) continue;
      const titleEl = card.querySelector<HTMLElement>("a#video-title");
      const title = (titleEl?.textContent || titleEl?.getAttribute("aria-label") || "").trim();
      if (!title) continue;
      const channelEl = card.querySelector<HTMLElement>("#channel-name a, ytd-channel-name a");
      const subtitle = (channelEl?.textContent || "").trim();
      items.push({
        index: items.length + 1,
        title: redactText(title).text,
        subtitle: redactText(subtitle).text,
      });
      if (items.length >= 8) break;
    }
    return items;
  }

  if (app === "google") {
    const headings = Array.from(document.querySelectorAll<HTMLElement>("#search a h3"));
    for (const h of headings) {
      if (!isVisibleEl(h)) continue;
      const title = (h.textContent || "").trim();
      if (!title) continue;
      items.push({ index: items.length + 1, title: redactText(title).text, subtitle: "" });
      if (items.length >= 8) break;
    }
    return items;
  }

  return items;
}

function observeActiveChat(app: BrowserObservation["page"]["app"]): BrowserObservation["activeChat"] {
  if (app !== "whatsapp") return null;
  const compose =
    document.querySelector<HTMLElement>('footer [role="textbox"][contenteditable="true"]') ??
    document.querySelector<HTMLElement>('#main [contenteditable="true"][role="textbox"]');
  const header = document.querySelector<HTMLElement>("#main header span[title], #main header");
  const headerTitle = redactText((header?.textContent || "").trim()).text;
  const searchBox = document.querySelector<HTMLElement>(
    '#side [role="textbox"][contenteditable="true"], #side [contenteditable="true"], [aria-label*="Search" i][contenteditable="true"], input[placeholder*="Search" i]'
  );
  const visibleChats: string[] = [];
  const rows = Array.from(
    document.querySelectorAll<HTMLElement>('#pane-side [role="listitem"], #pane-side [role="row"], #pane-side [role="gridcell"]')
  );
  for (const row of rows) {
    if (!isVisibleEl(row)) continue;
    const titleEl = row.querySelector<HTMLElement>("span[title]");
    const rawName = (titleEl?.getAttribute("title") || titleEl?.textContent || "").trim();
    if (rawName) {
      visibleChats.push(redactText(rawName).text);
      if (visibleChats.length >= 12) break;
    }
  }
  const recentMessages: WhatsAppMessagePreview[] = [];
  const msgNodes = Array.from(
    document.querySelectorAll<HTMLElement>('#main [data-testid="msg-container"], #main .message-in, #main .message-out')
  );
  for (const node of msgNodes.slice(-8)) {
    const isOut = node.classList.contains("message-out") || Boolean(node.querySelector('[data-testid="msg-dblcheck"], [data-icon="msg-dblcheck"], [data-icon="msg-check"]'));
    const isIn = node.classList.contains("message-in");
    const sender: WhatsAppMessagePreview["sender"] = isOut ? "outgoing" : isIn ? "incoming" : "unknown";
    const prePlain = node.getAttribute("data-pre-plain-text") || node.querySelector("[data-pre-plain-text]")?.getAttribute("data-pre-plain-text") || "";
    const authorMatch = prePlain.match(/\]\s*([^:]+):/);
    const rawAuthor = isOut ? "You" : (authorMatch?.[1]?.trim() || headerTitle || "Contact");
    const txtEl = node.querySelector<HTMLElement>('[data-testid="selectable-text"], .selectable-text, span.copyable-text') ?? node;
    const rawText = (txtEl.textContent || "").replace(/\s+/g, " ").trim().slice(0, 220);
    if (!rawText) continue;
    recentMessages.push({
      sender,
      author: redactText(rawAuthor).text,
      text: redactText(rawText).text,
    });
  }

  return {
    hasComposeBox: Boolean(compose && isVisibleEl(compose)),
    composeTextLength: compose ? (compose.textContent || "").trim().length : 0,
    headerTitle,
    hasSearchBox: Boolean(searchBox && isVisibleEl(searchBox)),
    visibleChats,
    ...(recentMessages.length > 0 ? { recentMessages } : {}),
  };
}

export function observeBrowserScreen(): BrowserObservation {
  const origin = typeof location !== "undefined" ? location.origin : "";
  const path = typeof location !== "undefined" ? location.pathname : "";
  const app = detectApp(origin);
  const snap = collectSnapshot();

  const headings: string[] = [];
  for (const el of Array.from(document.querySelectorAll<HTMLElement>("h1, h2, h3"))) {
    if (!isVisibleEl(el)) continue;
    const t = (el.textContent || "").trim();
    if (t.length >= 2) {
      headings.push(redactText(t).text);
      if (headings.length >= 8) break;
    }
  }

  const mainEl = document.querySelector<HTMLElement>("main, article, [role='main']") ?? document.body;
  const rawBody = (mainEl?.innerText || mainEl?.textContent || "").replace(/\s+/g, " ").trim().slice(0, 1500);
  const summaryText = redactText(rawBody).text;

  const interactiveLabels = snap.nodes
    .filter((n) => n.interactive && n.text)
    .map((n) => n.text)
    .slice(0, 30);

  // Include live search inputs (e.g. YouTube input#search, WhatsApp contenteditable searchbox) if not already in labels
  if (typeof document !== "undefined") {
    const liveSearch = document.querySelector<HTMLElement>(
      'input#search, input[name="search_query"], input[type="search"], [role="searchbox"], [aria-label*="Search" i]'
    );
    if (liveSearch && isVisibleEl(liveSearch)) {
      const sLabel =
        liveSearch.getAttribute("aria-label") || liveSearch.getAttribute("placeholder") || "Search";
      if (!interactiveLabels.some((l) => /search/i.test(l))) {
        interactiveLabels.unshift(redactText(sLabel).text);
      }
    }
  }

  const tables = typeof document !== "undefined" ? extractStructuredTables(document) : [];

  return {
    page: {
      origin,
      path,
      title: redactText(document.title || "").text,
      app,
    },
    media: observeMedia(app),
    results: observeResults(app),
    activeChat: observeActiveChat(app),
    headings,
    summaryText,
    interactiveLabels,
    ...(tables.length > 0 ? { tables } : {}),
  };
}
