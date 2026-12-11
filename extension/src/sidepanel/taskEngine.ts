import type { BrowserObservation } from "../content/screenObserver";
import type { Action, ActionResult } from "../shared/types";

export interface TaskState {
  originalInstruction: string;
  normalizedTranscript: string;
  currentSite: string;
  status: "idle" | "running" | "waiting_approval" | "paused" | "completed" | "partial" | "failed" | "cancelled";
  completedActions: string[];
  failedActions: string[];
  entities: {
    contact?: string;
    songTitle?: string;
    ordinal?: number;
    query?: string;
  };
  lastObservation: BrowserObservation | null;
  verificationResults: string[];
}

export interface TaskEngineDeps {
  sendBrowserAction: (action: Action) => Promise<ActionResult>;
  sendDesktopAction?: (action: Record<string, unknown>) => Promise<{ ok: boolean; detail: string; latestFile?: unknown }>;
  observeScreen: () => Promise<BrowserObservation | null>;
  isCancelled: () => boolean;
  onLog: (line: string) => void;
  onFullscreenHandoff?: (detail: string | null) => void;
  lastTypedTarget?: string;
  onTargetTyped?: (target: string) => void;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function waitForCondition(
  observe: () => Promise<BrowserObservation | null>,
  predicate: (obs: BrowserObservation) => boolean,
  timeoutMs = 7000,
  pollMs = 350
): Promise<{ met: boolean; observation: BrowserObservation | null }> {
  const deadline = Date.now() + timeoutMs;
  let latest: BrowserObservation | null = null;
  while (Date.now() < deadline) {
    latest = await observe();
    if (latest && predicate(latest)) {
      return { met: true, observation: latest };
    }
    await sleep(pollMs);
  }
  return { met: false, observation: latest };
}

export interface ExecutionStep {
  target: "browser" | "desktop";
  action: Action | Record<string, unknown>;
}

export async function runClosedLoopSteps(
  state: TaskState,
  steps: ExecutionStep[],
  deps: TaskEngineDeps
): Promise<{ okCount: number; failCount: number; state: TaskState }> {
  state.status = "running";
  let okCount = 0;
  let failCount = 0;
  let lastTypedTarget = deps.lastTypedTarget ?? "";

  for (let i = 0; i < steps.length; i++) {
    if (deps.isCancelled()) {
      state.status = "cancelled";
      deps.onLog("ABORT -> Remaining steps cancelled");
      break;
    }

    const step = steps[i];
    if (step.target === "desktop") {
      if (!deps.sendDesktopAction) {
        failCount++;
        state.failedActions.push("desktop:Desktop action handler unavailable in browser-only mode");
        deps.onLog("DESKTOP -> FAIL Desktop action handler unavailable");
        break;
      }
      const dRes = await deps.sendDesktopAction(step.action as Record<string, unknown>);
      const actType = String((step.action as Record<string, unknown>).type ?? "DESKTOP");
      deps.onLog(`DESKTOP ${actType} -> ${dRes.ok ? "OK" : "FAIL"} ${dRes.detail}`);
      if (dRes.ok) {
        okCount++;
        state.completedActions.push(`desktop:${actType}`);
        if (actType === "OPEN_APP") await sleep(700);
      } else {
        failCount++;
        state.failedActions.push(`desktop:${actType}:${dRes.detail}`);
        break;
      }
      continue;
    }

    let action = step.action as Action;
    if (action.type === "TYPE_INTO" && action.target === "__LAST_FIELD__") {
      action = { ...action, target: lastTypedTarget || "search" };
    }

    // Precondition check: validate HTTP(S) URLs before NAVIGATE / TAB_NEW(url)
    if (action.type === "NAVIGATE" || (action.type === "TAB_NEW" && action.url)) {
      const rawUrl = action.type === "NAVIGATE" ? action.url : action.url!;
      if (!/^https?:\/\//i.test(rawUrl)) {
        const msg = `Precondition failed: unsafe URL "${rawUrl}"`;
        failCount++;
        state.failedActions.push(`${action.type}:${msg}`);
        deps.onLog(`${action.type} -> FAIL ${msg}`);
        break;
      }
    }

    // Universal Smart Back: close active overlays first; on WhatsApp Web clear search instead of leaving tab
    if (action.type === "HISTORY_BACK") {
      const obs = await deps.observeScreen();
      if (obs) state.lastObservation = obs;
      await deps.sendBrowserAction({ type: "PRESS", key: "Escape" });
      if (obs?.page.app === "whatsapp") {
        const r = await deps.sendBrowserAction({ type: "TYPE_INTO", target: "search", text: "", clear: true });
        deps.onLog(`SMART BACK -> Cleared WhatsApp overlay/search (${r.ok ? "OK" : "Escape"})`);
        okCount++;
        state.completedActions.push(action.type);
        state.verificationResults.push("Verified in-app WhatsApp Smart Back");
        continue;
      }
    }

    let res = await deps.sendBrowserAction(action);

    // Fallback for single-"Name" forms (e.g. Google Forms) when "first name" + "last name" split isn't present
    if (
      action.type === "TYPE_INTO" &&
      action.target === "first name" &&
      i + 1 < steps.length &&
      steps[i + 1]?.target === "browser" &&
      (steps[i + 1].action as Action).type === "TYPE_INTO" &&
      ((steps[i + 1].action as Extract<Action, { type: "TYPE_INTO" }>).target === "last name") &&
      (!res.ok || !/first/i.test(res.detail))
    ) {
      const nextAct = steps[i + 1].action as Extract<Action, { type: "TYPE_INTO" }>;
      res = await deps.sendBrowserAction({
        type: "TYPE_INTO",
        target: "name",
        text: `${action.text} ${nextAct.text}`.trim(),
        clear: action.clear,
      });
      if (res.ok) {
        i++; // skip paired last name step
        okCount++;
        state.completedActions.push("TYPE_INTO");
      }
    }

    // Bounded recovery for CLICK_TARGET: WhatsApp sidebar search OR single scroll + re-observe
    if (
      !res.ok &&
      action.type === "CLICK_TARGET" &&
      !/^__NTH_RESULT__:/.test(action.target) &&
      !/multiple|does not match/i.test(res.detail)
    ) {
      const obs = await deps.observeScreen();
      if (obs) state.lastObservation = obs;
      if (obs?.page.app === "whatsapp") {
        deps.onLog(`RECOVER -> Searching "${action.target}" in WhatsApp sidebar...`);
        const sRes = await deps.sendBrowserAction({
          type: "TYPE_INTO",
          target: "search",
          text: action.target,
          clear: true,
        });
        if (sRes.ok) {
          await sleep(500);
          res = await deps.sendBrowserAction(action);
        }
      } else {
        deps.onLog(`RECOVER -> Scrolling down and re-observing before retrying "${action.target}"`);
        await deps.sendBrowserAction({ type: "SCROLL", dy: 380 });
        await sleep(300);
        state.lastObservation = await deps.observeScreen();
        res = await deps.sendBrowserAction(action);
      }
    } else if (!res.ok && action.type === "CLICK_TARGET" && /^__NTH_RESULT__:/.test(action.target) && !/does not match/i.test(res.detail)) {
      deps.onLog(`RECOVER -> Scrolling down and re-observing before retrying "${action.target}"`);
      await deps.sendBrowserAction({ type: "SCROLL", dy: 380 });
      await sleep(300);
      state.lastObservation = await deps.observeScreen();
      res = await deps.sendBrowserAction(action);
    }

    if (res.requiresUserGesture) {
      deps.onFullscreenHandoff?.(res.detail);
    } else if (res.ok && action.type === "MEDIA_CONTROL" && action.command === "fullscreen") {
      deps.onFullscreenHandoff?.(null);
    }

    deps.onLog(`${action.type} -> ${res.ok ? "OK" : "FAIL"} ${res.detail}`);
    if (!res.ok) {
      failCount++;
      state.failedActions.push(`${action.type}:${res.detail}`);
      break;
    }

    if (action.type === "TYPE_INTO" && action.target !== "__LAST_FIELD__") {
      lastTypedTarget = action.target;
      deps.onTargetTyped?.(action.target);
    }

    okCount++;
    state.completedActions.push(action.type);

    // Condition-based post-action waits & state verification (no blind long sleeps)
    const nextStep = i + 1 < steps.length ? steps[i + 1] : null;
    const nextAction = nextStep?.target === "browser" ? (nextStep.action as Action) : null;

    if (action.type === "NAVIGATE") {
      let expectedHost = "";
      try {
        expectedHost = new URL(action.url).hostname.replace(/^www\./, "");
      } catch {
        expectedHost = "";
      }
      const needSearchInput = nextAction?.type === "TYPE_INTO" && /search/i.test(nextAction.target);
      const needWhatsAppChats = expectedHost.includes("whatsapp.com") && nextAction?.type === "CLICK_TARGET";
      const w = await waitForCondition(
        deps.observeScreen,
        (obs) => {
          const originOk = Boolean(obs.page.origin && (!expectedHost || obs.page.origin.includes(expectedHost)));
          if (!originOk) return false;
          if (needSearchInput) {
            return (
              obs.interactiveLabels.some((l) => /search/i.test(l)) ||
              Boolean(obs.activeChat?.hasSearchBox)
            );
          }
          if (needWhatsAppChats) {
            return Boolean(obs.activeChat && obs.activeChat.visibleChats.length > 0);
          }
          return true;
        },
        needWhatsAppChats ? 12000 : 10000
      );
      state.lastObservation = w.observation;
      if (w.observation) state.currentSite = w.observation.page.origin;
      state.verificationResults.push(
        w.met ? `Verified page readiness at ${w.observation?.page.origin}` : "Navigation readiness wait timed out"
      );
      deps.onLog(`OBSERVATION -> ${w.met ? `Page ready (${w.observation?.page.origin})` : "Page readiness timeout"}`);
    } else if (action.type === "PRESS" && action.key === "Enter") {
      const prev = i > 0 ? steps[i - 1]?.action : null;
      const isSearchSubmit =
        prev && "type" in prev && prev.type === "TYPE_INTO" && /search/i.test(String(prev.target ?? ""));
      if (isSearchSubmit) {
        const w = await waitForCondition(deps.observeScreen, (obs) => obs.results.length > 0, 8000);
        state.lastObservation = w.observation;
        state.verificationResults.push(
          w.met ? `Verified ${w.observation?.results.length} search results loaded` : "Search results did not appear"
        );
        deps.onLog(`OBSERVATION -> ${w.met ? `${w.observation?.results.length} results loaded` : "No results detected"}`);
      } else {
        await sleep(250);
      }
    } else if (action.type === "CLICK_TARGET" && state.lastObservation?.page.app === "whatsapp") {
      const w = await waitForCondition(
        deps.observeScreen,
        (obs) => Boolean(obs.activeChat?.hasComposeBox && obs.activeChat.headerTitle),
        5000
      );
      state.lastObservation = w.observation;
      if (w.met && w.observation?.activeChat) {
        const vMsg = `Active chat identity: ${w.observation.activeChat.headerTitle}`;
        state.verificationResults.push(vMsg);
        deps.onLog(`VERIFICATION -> ${vMsg}`);
      }
    } else if (
      action.type === "CLICK_TARGET" &&
      (/^__NTH_RESULT__:/.test(action.target) || state.lastObservation?.page.app === "youtube")
    ) {
      const w = await waitForCondition(
        deps.observeScreen,
        (obs) => obs.media.hasVideo && (obs.media.playing || obs.page.path.includes("/watch")),
        7000
      );
      state.lastObservation = w.observation;
      if (w.observation?.media.hasVideo) {
        const m = w.observation.media;
        const vMsg = `Verified video: ${m.playing ? "PLAYING" : "LOADED"} "${m.title}"`;
        state.verificationResults.push(vMsg);
        deps.onLog(`VERIFY -> ${vMsg}`);
      }
    } else if (action.type === "MEDIA_CONTROL") {
      await sleep(250);
      const obs = await deps.observeScreen();
      state.lastObservation = obs;
      if (obs?.media.hasVideo) {
        const vMsg =
          action.command === "fullscreen"
            ? `Verified fullscreen=${obs.media.fullscreen}`
            : `Verified media playing=${obs.media.playing}, volume=${Math.round(obs.media.volume * 100)}%`;
        state.verificationResults.push(vMsg);
        deps.onLog(`VERIFY -> ${vMsg}`);
      }
    } else {
      await sleep(150);
    }
  }

  if (state.status !== "cancelled") {
    if (failCount > 0) {
      state.status = okCount > 0 ? "partial" : "failed";
    } else {
      state.status = "completed";
    }
  }
  return { okCount, failCount, state };
}
