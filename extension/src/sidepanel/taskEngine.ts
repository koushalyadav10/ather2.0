import type { BrowserObservation } from "../content/screenObserver";
import type { Action, ActionResult } from "../shared/types";

export interface TaskState {
  originalInstruction: string;
  normalizedTranscript: string;
  currentSite: string;
  status: "idle" | "running" | "waiting_approval" | "paused" | "completed" | "failed" | "cancelled";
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
  sendDesktopAction: (action: Record<string, unknown>) => Promise<{ ok: boolean; detail: string; latestFile?: unknown }>;
  observeScreen: () => Promise<BrowserObservation | null>;
  isCancelled: () => boolean;
  onLog: (line: string) => void;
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

  for (let i = 0; i < steps.length; i++) {
    if (deps.isCancelled()) {
      state.status = "cancelled";
      deps.onLog("ABORT -> Remaining steps cancelled");
      break;
    }

    const step = steps[i];
    if (step.target === "desktop") {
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

    const action = step.action as Action;
    let res = await deps.sendBrowserAction(action);

    // Bounded recovery: if CLICK_TARGET fails (not a title mismatch), scroll down once, re-observe, and retry
    if (!res.ok && action.type === "CLICK_TARGET" && !/does not match/i.test(res.detail)) {
      deps.onLog(`RECOVER -> Scrolling down and re-observing before retrying "${action.target}"`);
      await deps.sendBrowserAction({ type: "SCROLL", dy: 380 });
      await sleep(350);
      state.lastObservation = await deps.observeScreen();
      res = await deps.sendBrowserAction(action);
    }

    deps.onLog(`${action.type} -> ${res.ok ? "OK" : "FAIL"} ${res.detail}`);
    if (!res.ok) {
      failCount++;
      state.failedActions.push(`${action.type}:${res.detail}`);
      break;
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
    state.status = failCount > 0 ? "failed" : "completed";
  }
  return { okCount, failCount, state };
}
