import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import type { Action, ActionResult, PreviewResult } from "../shared/types";
import { planCommand } from "./localPlanner";
import { checkDesktopAgentHealth, executeDesktopAction, planWithLocalAgent } from "./desktopClient";
import { runClosedLoopSteps, waitForCondition, type TaskState } from "./taskEngine";
import type { BrowserObservation } from "../content/screenObserver";
import { buildSanitizedAiContext } from "./aiContext";
import {
  isConsequentialAction,
  planWithGemini,
  type AiIntent,
  type ValidatedAiPlan,
} from "./geminiPlanner";
import {
  clearGeminiApiKey,
  DEFAULT_GEMINI_MODEL,
  loadGeminiSettings,
  saveGeminiSettings,
  SUPPORTED_GEMINI_MODELS,
  validateGeminiApiKey,
} from "./settingsStorage";
import {
  createVoiceSession,
  isSpeechRecognitionSupported,
  VOICE_LANGUAGES,
  VOICE_PRIVACY_DISCLOSURE,
  type VoiceLanguage,
  type VoiceSessionController,
  type VoiceState,
} from "./voiceAssistant";
import {
  cancelNativeListening,
  checkNativeHostHealth,
  startNativeListening,
  stopNativeListening,
  type NativeHealthResult,
  type NativeVoiceEvent,
} from "../voice/nativeSttClient";
import { speakOffline, stopOfflineSpeech } from "../voice/offlineTts";
import {
  WhatsAppConversationEngine,
  type WhatsAppConversationState,
} from "./whatsappConversation";

const SAMPLE: Action = { type: "CLICK", x: 200, y: 200 };

const box: CSSProperties = {
  background: "#0f1b2d",
  border: "1px solid #1f6feb55",
  borderRadius: 8,
  padding: 10,
  marginBottom: 12,
};

const btn: CSSProperties = {
  background: "#1f6feb",
  color: "#fff",
  border: 0,
  borderRadius: 6,
  padding: "6px 12px",
  cursor: "pointer",
  marginRight: 6,
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type ActiveMode = "IDLE" | "GEMINI_AI" | "LOCAL_FALLBACK";

export function App() {
  const [json, setJson] = useState(JSON.stringify(SAMPLE, null, 2));
  const [cmd, setCmd] = useState("");
  const [log, setLog] = useState<string[]>([]);
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState("");

  // Gemini Settings state
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [savedKeyPresent, setSavedKeyPresent] = useState(false);
  const [model, setModel] = useState<string>(DEFAULT_GEMINI_MODEL);
  const [keyStatus, setKeyStatus] = useState<{ connected: boolean; text: string }>({
    connected: false,
    text: "Not configured (Local mode)",
  });

  // AI Plan / Execution state
  const [activeMode, setActiveMode] = useState<ActiveMode>("IDLE");
  const [lastIntent, setLastIntent] = useState<AiIntent | null>(null);
  const [aiSummary, setAiSummary] = useState<string>("");
  const [plannedActions, setPlannedActions] = useState<Action[]>([]);
  const [pendingApproval, setPendingApproval] = useState<ValidatedAiPlan | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const cancelExecRef = useRef(false);
  const lastLocalCmdRef = useRef<string>("");
  const lastTypedTargetRef = useRef<string>("");
  const sessionHistoryRef = useRef<Array<{ role: string; text: string }>>([]);

  // Voice Assistant state (explicit user start only; never continuous by default)
  const [voiceState, setVoiceState] = useState<VoiceState>("idle");
  const [voiceLang, setVoiceLang] = useState<VoiceLanguage>("en-IN");
  const [voiceInterim, setVoiceInterim] = useState("");
  const [voiceTranscript, setVoiceTranscript] = useState("");
  const [voiceUnclear, setVoiceUnclear] = useState(false);
  const [voiceError, setVoiceError] = useState("");
  const [voiceErrorCode, setVoiceErrorCode] = useState<string | undefined>(undefined);
  const [voiceContinuous, setVoiceContinuous] = useState(false);
  const voiceContinuousRef = useRef(false);
  const runCommandRef = useRef<(overrideCmd?: string) => Promise<void>>(async () => {});
  const voiceQueueRef = useRef<string[]>([]);
  const voiceDrainingRef = useRef(false);
  const [fullscreenHandoffMsg, setFullscreenHandoffMsg] = useState("");
  const [waConvState, setWaConvState] = useState<WhatsAppConversationState>({
    active: false,
    mode: "dictation",
    status: "idle",
    lockedRecipient: null,
    draft: "",
    lastTranscript: "",
    countdownMs: 0,
    silenceMs: 2000,
    paused: false,
    error: "",
  });
  const waEngineRef = useRef<WhatsAppConversationEngine | null>(null);

  // Stage 2: Native Offline Voice Host & Local Offline TTS
  const [voiceBackend, setVoiceBackend] = useState<"native" | "webspeech">("native");
  const [nativeHealth, setNativeHealth] = useState<NativeHealthResult | null>(null);
  const [offlineTtsEnabled, setOfflineTtsEnabled] = useState(false);
  const offlineTtsRef = useRef(false);
  const voiceLangRef = useRef<VoiceLanguage>("en-IN");

  useEffect(() => {
    offlineTtsRef.current = offlineTtsEnabled;
  }, [offlineTtsEnabled]);

  useEffect(() => {
    voiceLangRef.current = voiceLang;
  }, [voiceLang]);

  const refreshNativeHealth = async () => {
    const res = await checkNativeHostHealth();
    setNativeHealth(res);
    // Strict offline mode: never silently fall back to online Web Speech API.
    if (res.ok && res.hostConnected) {
      setVoiceBackend("native");
    }
    return res;
  };

  const drainVoiceQueue = async () => {
    if (voiceDrainingRef.current) return;
    voiceDrainingRef.current = true;
    try {
      while (voiceQueueRef.current.length > 0) {
        const next = voiceQueueRef.current.shift()!;
        setCmd(next);
        setStatusMsg(`🎙️ Continuous run: "${next}"`);
        await runCommandRef.current(next);
      }
    } finally {
      voiceDrainingRef.current = false;
    }
  };
  const [micSetupStatus, setMicSetupStatus] = useState<string>("");
  const isMicSetupTab =
    typeof window !== "undefined" && new URLSearchParams(window.location.search).get("micSetup") === "1";
  const voiceSupported = isSpeechRecognitionSupported();
  const voiceSessionRef = useRef<VoiceSessionController | null>(null);

  const push = (line: string) =>
    setLog((l) => [`${new Date().toLocaleTimeString()}  ${line}`, ...l].slice(0, 120));

  useEffect(() => {
    voiceContinuousRef.current = voiceContinuous;
  }, [voiceContinuous]);

  useEffect(() => {
    const waEngine = new WhatsAppConversationEngine({
      sendWhatsAppAction: (action) => send(action),
      onStateChange: (st) => setWaConvState(st),
      onLog: push,
      onControl: (ctrl) => {
        if (ctrl === "STOP_LISTENING" || ctrl === "EXIT_CONVERSATION_MODE") {
          voiceSessionRef.current?.stop();
        }
      },
    });
    waEngineRef.current = waEngine;

    voiceSessionRef.current = createVoiceSession({
      onStateChange: (s) => setVoiceState(s),
      onInterim: (text) => {
        setVoiceInterim(text);
        if (waEngineRef.current?.getState().active) {
          waEngineRef.current.onInterimSpeech();
        }
      },
      onResult: (transcript, confidence, unclear) => {
        setVoiceInterim("");
        setVoiceError("");
        setVoiceErrorCode(undefined);
        const confText = typeof confidence === "number" ? ` (${Math.round(confidence * 100)}%)` : "";
        push(`VOICE -> Recognized${confText}: "${transcript}"`);

        if (waEngineRef.current?.getState().active) {
          void waEngineRef.current.onFinalSpeech(transcript, unclear);
          return;
        }

        if (voiceContinuousRef.current && !unclear) {
          voiceQueueRef.current.push(transcript);
          void drainVoiceQueue();
          return;
        }

        setVoiceTranscript(transcript);
        setVoiceUnclear(unclear);
        if (unclear) {
          setStatusMsg("Voice transcript looks unclear — please review/edit before running.");
        } else {
          setStatusMsg("Voice transcript ready — review and click Run Voice Command.");
        }
      },
      onError: (msg, code) => {
        setVoiceError(msg);
        setVoiceErrorCode(code);
        setVoiceInterim("");
        push(`VOICE ERROR -> ${code ? `[${code}] ` : ""}${msg}`);
      },
    });
    void refreshNativeHealth();

    const onRuntimeMsg = (msg: any) => {
      if (msg?.type !== "NATIVE_VOICE_EVENT" || !msg.event) return;
      const ev = msg.event as NativeVoiceEvent;
      if (ev.type === "STATUS") {
        setVoiceState(ev.state === "listening" ? "listening" : ev.state === "processing" ? "processing" : "idle");
        if (ev.detail) setStatusMsg(ev.detail);
      } else if (ev.type === "MODEL_STATUS") {
        setNativeHealth({
          ok: ev.ready,
          hostConnected: true,
          modelStatus: ev,
          detail: ev.detail,
        });
      } else if (ev.type === "TRANSCRIPT") {
        const text = ev.text.trim();
        const unclear = text.length < 2;
        const lat = ev.latencyMs ? ` (${ev.latencyMs}ms)` : "";
        push(`OFFLINE VOICE${lat} -> "${text}"`);
        if (waEngineRef.current?.getState().active) {
          void waEngineRef.current.onFinalSpeech(text, unclear);
        } else if (voiceContinuousRef.current && !unclear) {
          voiceQueueRef.current.push(text);
          void drainVoiceQueue();
        } else {
          setVoiceTranscript(text);
          setVoiceUnclear(unclear);
          setVoiceState("review");
          setStatusMsg(
            unclear
              ? "Voice transcript looks unclear — please review/edit before running."
              : "Offline voice transcript ready — review and click Run Voice Command."
          );
        }
      } else if (ev.type === "ERROR") {
        setVoiceState("error");
        setVoiceError(ev.detail);
        setVoiceErrorCode(ev.code);
        push(`OFFLINE VOICE ERROR -> ${ev.code ? `[${ev.code}] ` : ""}${ev.detail}`);
      }
    };

    if (typeof chrome !== "undefined" && chrome.runtime?.onMessage) {
      chrome.runtime.onMessage.addListener(onRuntimeMsg);
    }

    return () => {
      voiceSessionRef.current?.cancel();
      if (typeof chrome !== "undefined" && chrome.runtime?.onMessage) {
        chrome.runtime.onMessage.removeListener(onRuntimeMsg);
      }
    };
  }, []);

  const openMicPermissionTab = () => {
    if (typeof chrome !== "undefined" && chrome.tabs?.create && chrome.runtime?.getURL) {
      chrome.tabs.create({ url: chrome.runtime.getURL("sidepanel.html?micSetup=1") });
    }
  };

  const requestMicInSetupTab = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((t) => t.stop());
      setMicSetupStatus("granted");
    } catch (err) {
      setMicSetupStatus(`denied:${(err as Error).message || "Permission denied"}`);
    }
  };

  const startVoiceListening = async () => {
    setVoiceError("");
    setVoiceErrorCode(undefined);
    setVoiceTranscript("");
    setVoiceInterim("");
    setVoiceUnclear(false);
    if (voiceBackend === "native") {
      setVoiceState("requesting_permission");
      const langParam = voiceLang === "hi-IN" ? "hi" : voiceLang === "en-US" ? "en" : "auto";
      const res = await startNativeListening({ language: langParam, continuous: voiceContinuous });
      if (!res.ok) {
        setVoiceState("error");
        setVoiceError(res.detail);
        push(`OFFLINE VOICE ERROR -> ${res.detail}`);
      }
      return;
    }
    voiceSessionRef.current?.start(voiceLang, { continuous: voiceContinuous });
  };

  const stopVoiceListening = async () => {
    if (voiceBackend === "native") {
      setVoiceState("processing");
      await stopNativeListening();
      return;
    }
    voiceSessionRef.current?.stop();
  };

  const cancelVoice = async () => {
    if (voiceBackend === "native") {
      await cancelNativeListening();
    } else {
      voiceSessionRef.current?.cancel();
    }
    setVoiceTranscript("");
    setVoiceInterim("");
    setVoiceUnclear(false);
    setVoiceError("");
    setVoiceState("idle");
  };

  const executeReviewedVoice = async () => {
    const cleaned = voiceTranscript.trim();
    if (!cleaned) return;
    setCmd(cleaned);
    setVoiceTranscript("");
    setVoiceUnclear(false);
    setVoiceState("idle");
    await runCommand(cleaned);
  };

  useEffect(() => {
    loadGeminiSettings().then((s) => {
      setModel(s.model);
      if (s.apiKey) {
        setApiKeyInput(s.apiKey);
        setSavedKeyPresent(true);
        setKeyStatus({ connected: true, text: `Configured (${s.model})` });
      }
    });
  }, []);

  const send = (action: Action): Promise<ActionResult> =>
    chrome.runtime.sendMessage({ type: "RUN_ACTION", action });

  const cancelCurrent = () => {
    cancelExecRef.current = true;
    abortRef.current?.abort();
    setPendingApproval(null);
    setBusy(false);
    setStatusMsg("Cancelled by user.");
    push("CANCEL -> Execution / AI request cancelled");
  };

  const executeActions = async (actions: Action[], label: string) => {
    cancelExecRef.current = false;
    setPlannedActions(actions);
    if (actions.length === 0) return;

    push(`${label} -> ${actions.map((a) => a.type).join(", ")}`);
    let okCount = 0;
    let failCount = 0;
    for (let i = 0; i < actions.length; i++) {
      let a = actions[i];
      if (cancelExecRef.current) {
        push("ABORT -> Remaining actions cancelled");
        break;
      }
      if (a.type === "TYPE_INTO" && a.target === "__LAST_FIELD__") {
        const prevTarget = lastTypedTargetRef.current || "search";
        a = { ...a, target: prevTarget };
      }
      // Universal Smart Back: close any active search dropdown/overlay first; on WhatsApp stay in-app
      if (a.type === "HISTORY_BACK") {
        const obsRes = (await chrome.runtime.sendMessage({ type: "OBSERVE_SCREEN" }).catch(() => null)) as {
          ok?: boolean;
          observation?: BrowserObservation;
        } | null;
        await send({ type: "PRESS", key: "Escape" });
        if (obsRes?.ok && obsRes.observation?.page.app === "whatsapp") {
          const r = await send({ type: "TYPE_INTO", target: "search", text: "", clear: true });
          push(`SMART BACK -> Cleared WhatsApp overlay/search (${r.ok ? "OK" : "Escape"})`);
          okCount++;
          continue;
        }
      }
      let res = await send(a);
      // Fallback for single-"Name" forms (e.g. Google Forms) when "first name" + "last name" split isn't present
      if (
        a.type === "TYPE_INTO" &&
        a.target === "first name" &&
        i + 1 < actions.length &&
        actions[i + 1].type === "TYPE_INTO" &&
        (actions[i + 1] as Extract<Action, { type: "TYPE_INTO" }>).target === "last name" &&
        (!res.ok || !/first/i.test(res.detail))
      ) {
        const nextAct = actions[i + 1] as Extract<Action, { type: "TYPE_INTO" }>;
        res = await send({
          type: "TYPE_INTO",
          target: "name",
          text: `${a.text} ${nextAct.text}`.trim(),
          clear: a.clear,
        });
        if (res.ok) {
          i++; // skip paired last name action
          okCount++; // count both combined
        }
      }
      if (
        !res.ok &&
        a.type === "CLICK_TARGET" &&
        !/^__NTH_RESULT__:/.test(a.target) &&
        !/multiple|does not match/i.test(res.detail)
      ) {
        const obsRes = (await chrome.runtime.sendMessage({ type: "OBSERVE_SCREEN" }).catch(() => null)) as {
          ok?: boolean;
          observation?: BrowserObservation;
        } | null;
        if (obsRes?.ok && obsRes.observation?.page.app === "whatsapp") {
          push(`RECOVER -> Searching "${a.target}" in WhatsApp sidebar...`);
          const sRes = await send({ type: "TYPE_INTO", target: "search", text: a.target, clear: true });
          if (sRes.ok) {
            await sleep(600);
            res = await send(a);
          }
        }
      }
      if (res.requiresUserGesture) {
        setFullscreenHandoffMsg(res.detail);
      } else if (res.ok && a.type === "MEDIA_CONTROL" && a.command === "fullscreen") {
        setFullscreenHandoffMsg("");
      }
      push(`${a.type} -> ${res.ok ? "OK" : "FAIL"} ${res.detail}`);
      if (res.ok) {
        if (a.type === "TYPE_INTO" && a.target !== "__LAST_FIELD__") {
          lastTypedTargetRef.current = a.target;
        }
        okCount++;
        // Condition-based wait for multi-step Stage 1 chains (NAVIGATE, search Enter, result click)
        if (i + 1 < actions.length) {
          const observe = async () => {
            const r = (await chrome.runtime.sendMessage({ type: "OBSERVE_SCREEN" }).catch(() => null)) as {
              ok?: boolean;
              observation?: BrowserObservation;
            } | null;
            return r?.ok && r.observation ? r.observation : null;
          };
          if (a.type === "NAVIGATE") {
            let host = "";
            try {
              host = new URL(a.url).hostname.replace(/^www\./, "");
            } catch {
              host = "";
            }
            const nextAct = actions[i + 1];
            const needSearch = nextAct?.type === "TYPE_INTO" && /search/i.test(nextAct.target);
            const needWhatsAppChats = host.includes("whatsapp.com") && nextAct?.type === "CLICK_TARGET";
            const w = await waitForCondition(
              observe,
              (obs) => {
                const originOk = Boolean(obs.page.origin && (!host || obs.page.origin.includes(host)));
                if (!originOk) return false;
                if (needSearch) {
                  return obs.interactiveLabels.some((l) => /search/i.test(l)) || Boolean(obs.activeChat?.hasSearchBox);
                }
                if (needWhatsAppChats) {
                  return Boolean(obs.activeChat && obs.activeChat.visibleChats.length > 0);
                }
                return true;
              },
              needWhatsAppChats ? 12000 : 10000
            );
            push(`OBSERVATION -> ${w.met ? `Page ready (${w.observation?.page.origin})` : "Waiting for page readiness timed out"}`);
          } else if (a.type === "PRESS" && a.key === "Enter" && i > 0 && actions[i - 1].type === "TYPE_INTO") {
            const w = await waitForCondition(observe, (obs) => obs.results.length > 0, 8000);
            push(`OBSERVATION -> ${w.met ? `${w.observation?.results.length} results loaded` : "No results detected"}`);
          } else if (a.type === "CLICK_TARGET" && /^__NTH_RESULT__:/.test(a.target)) {
            const w = await waitForCondition(
              observe,
              (obs) => obs.media.hasVideo && (obs.media.playing || obs.page.path.includes("/watch")),
              7000
            );
            if (w.observation?.media.hasVideo) {
              push(`VERIFICATION -> ${w.observation.media.playing ? "PLAYING" : "LOADED"} "${w.observation.media.title}"`);
            }
          } else {
            await sleep(250);
          }
        }
      } else {
        failCount++;
        break;
      }
      await sleep(300);
    }
    const reportMsg = `${okCount} of ${actions.length} actions completed${failCount ? `, ${failCount} failed` : ""}`;
    push(`REPORT -> ${okCount}/${actions.length} actions completed${failCount ? ` (${failCount} failed)` : ""}`);
    if (offlineTtsRef.current) {
      const ttsRes = await speakOffline(reportMsg, {
        enabled: true,
        lang: voiceLangRef.current,
      });
      if (!ttsRes.ok) {
        push(`OFFLINE TTS -> WARN ${ttsRes.detail}`);
      }
    }
  };

  const runFallbackLocal = async (reason?: string, textOverride?: string) => {
    setActiveMode("LOCAL_FALLBACK");
    if (reason) {
      setStatusMsg(`AI mode unavailable (${reason}). Local command mode active.`);
      push(`FALLBACK -> ${reason}`);
    } else {
      setStatusMsg("Local command mode active.");
    }

    const activeCmd = (textOverride ?? cmd).trim();
    const needsDeepReasoning =
      /\b(?:file\s+explorer|downloads|documents|desktop|pdf|padho|samjhao|important|explain|summarize|bhejne\s+se\s+pehle)\b/i.test(
        activeCmd
      );
    const plan = needsDeepReasoning ? { ok: false as const, error: "Routing to Local NLU Agent" } : planCommand(activeCmd);

    if (!plan.ok) {
      const obsRes = (await chrome.runtime.sendMessage({ type: "OBSERVE_SCREEN" }).catch(() => null)) as {
        ok?: boolean;
        observation?: BrowserObservation;
      } | null;
      const browserObs = obsRes?.ok ? obsRes.observation ?? null : null;

      // Browser-native page summary if user asked to read/explain the page without Desktop Agent
      if (/\b(?:padho|samjhao|important|explain|summarize)\b/i.test(activeCmd) && browserObs) {
        const headingPart = browserObs.headings.length ? `Headings: ${browserObs.headings.join(" | ")}. ` : "";
        const summary = `${headingPart}${browserObs.summaryText.slice(0, 400)}`.trim();
        setAiSummary(summary || "No readable text found on this page.");
        push(`PAGE READ -> ${summary || "No readable text found on this page."}`);
        setStatusMsg("Page summary ready.");
        return;
      }

      const desktopUp = needsDeepReasoning ? (await checkDesktopAgentHealth()).ok : false;
      if (!desktopUp) {
        push(`FAIL ${plan.error}`);
        setStatusMsg("Could not understand command in browser mode.");
        return;
      }

      setStatusMsg("Observing screen & planning locally...");
      const agentRes = await planWithLocalAgent(activeCmd, browserObs, sessionHistoryRef.current.slice(-6));
      if (!agentRes.ok || !agentRes.plan) {
        push(`FAIL ${plan.error}`);
        return;
      }

      const ap = agentRes.plan;
      sessionHistoryRef.current = [
        ...sessionHistoryRef.current.slice(-6),
        { role: "user", text: activeCmd },
        { role: "assistant", text: ap.summary || ap.answer || ap.clarification || "Planned" },
      ];
      if (agentRes.metrics) {
        push(`LOCAL NLU -> ${agentRes.metrics.model} (${agentRes.metrics.inferMs}ms, ${agentRes.metrics.rssMb}MB RSS)`);
      }

      if (ap.intent === "READ_PAGE" && ap.answer) {
        setAiSummary(ap.answer);
        setStatusMsg("Page summary ready.");
        push(`PAGE READ -> ${ap.answer}`);
        return;
      }
      if (ap.intent === "CLARIFY" && ap.clarification) {
        setAiSummary(ap.clarification);
        setStatusMsg("Clarification needed.");
        push(`CLARIFY -> ${ap.clarification}`);
        return;
      }

      const steps = ap.steps ?? [];
      if (ap.requiresApproval && steps.length > 0) {
        const browserOnlyActions = steps.filter((s) => s.target === "browser").map((s) => s.action as unknown as Action);
        setPendingApproval({
          ok: true,
          intent: "CLICK",
          summary: ap.summary || "Local NLU command requires confirmation",
          actions: browserOnlyActions,
          needsApproval: true,
          approvalReasons: [ap.approvalReason || "Confirm before sending or mutating data"],
          model: "local-qwen",
        });
        setStatusMsg("Waiting for your approval before executing.");
        push(`APPROVAL REQUIRED -> ${ap.approvalReason || ap.summary}`);
        return;
      }

      const taskState: TaskState = {
        originalInstruction: activeCmd,
        normalizedTranscript: activeCmd,
        currentSite: (browserObs as { page?: { origin?: string } } | null)?.page?.origin ?? "",
        status: "running",
        completedActions: [],
        failedActions: [],
        entities: {},
        lastObservation: (browserObs as unknown as BrowserObservation) ?? null,
        verificationResults: [],
      };
      const loopRes = await runClosedLoopSteps(taskState, steps, {
        sendBrowserAction: send,
        sendDesktopAction: executeDesktopAction,
        observeScreen: async () => {
          const r = (await chrome.runtime.sendMessage({ type: "OBSERVE_SCREEN" }).catch(() => null)) as {
            ok?: boolean;
            observation?: BrowserObservation;
          } | null;
          return r?.ok && r.observation ? r.observation : null;
        },
        isCancelled: () => cancelExecRef.current,
        onLog: push,
      });
      push(
        `REPORT -> ${loopRes.okCount}/${steps.length} steps completed${loopRes.failCount ? ` (${loopRes.failCount} failed)` : ""}`
      );
      setStatusMsg(loopRes.failCount ? "Completed with errors." : "Task completed.");
      return;
    }

    if (plan.control === "STOP") {
      cancelCurrent();
      if (voiceState === "listening" || voiceState === "requesting_permission") {
        stopVoiceListening();
      }
      return;
    }

    if (plan.control === "REPEAT") {
      const prev = lastLocalCmdRef.current.trim();
      if (!prev) {
        setStatusMsg("No previous command to repeat.");
        push("REPEAT -> FAIL No previous command recorded");
        return;
      }
      push(`REPEAT -> Re-running "${prev}"`);
      await runFallbackLocal(undefined, prev);
      return;
    }

    lastLocalCmdRef.current = activeCmd;

    // Check consequential actions even in local mode (except dropdown/search/chat Enter)
    const reasons: string[] = [];
    for (let i = 0; i < plan.actions.length; i++) {
      const a = plan.actions[i];
      if (a.type === "PRESS" && a.key === "Enter") {
        const prev = i > 0 ? plan.actions[i - 1] : null;
        if (
          (prev &&
            (prev.type === "TYPE" ||
              (prev.type === "TYPE_INTO" &&
                /\b(?:search|message|query|find)\b/i.test(prev.target)))) ||
          plan.actions.length === 1
        ) {
          continue; // search submit, chat send, dropdown selection, or explicit "press enter"
        }
      }
      const c = isConsequentialAction(a);
      if (c.consequential) reasons.push(c.reason);
    }

    if (reasons.length > 0) {
      const localPlan: ValidatedAiPlan = {
        ok: true,
        intent: "CLICK",
        summary: "Local command requires confirmation",
        actions: plan.actions,
        needsApproval: true,
        approvalReasons: reasons,
        model: "local",
      };
      setPendingApproval(localPlan);
      setPlannedActions(plan.actions);
      setStatusMsg("Waiting for your approval before executing consequential action.");
      push(`APPROVAL REQUIRED -> ${reasons.join("; ")}`);
      return;
    }

    setLastIntent(plan.readInfo ? "READ_INFO" : null);
    setAiSummary("");
    await executeActions(plan.actions, "LOCAL PLAN");

    if (plan.readInfo) {
      if (plan.actions.length > 0 && /^(?:message|msg)\b/i.test(activeCmd)) {
        const msgPrompt = "Chat opened. What message would you like to type?";
        setAiSummary(msgPrompt);
        push(`CLARIFY -> ${msgPrompt}`);
        setStatusMsg(msgPrompt);
        return;
      }
      setStatusMsg("Discovering page capabilities locally...");
      const discRes = (await chrome.runtime.sendMessage({ type: "DISCOVER_CAPABILITIES" }).catch(() => null)) as {
        ok?: boolean;
        capabilityMap?: {
          totalElementsScanned: number;
          crossOriginIframes: number;
          shadowRootsScanned: number;
          capabilities: Array<{ name: string; category: string; visibilityState: string; executionMethod: string }>;
        };
      } | null;
      if (discRes?.ok && discRes.capabilityMap) {
        const cm = discRes.capabilityMap;
        const previewList = cm.capabilities
          .slice(0, 12)
          .map((c) => `${c.name} [${c.category}/${c.visibilityState}]`)
          .join(", ");
        const capSummary = `Discovered ${cm.capabilities.length} capabilities (${cm.shadowRootsScanned} shadow roots, ${cm.crossOriginIframes} restricted iframes): ${previewList}`;
        setAiSummary(capSummary);
        push(`DISCOVERY -> ${capSummary}`);
        setStatusMsg("Capability discovery complete.");
        return;
      }
      setStatusMsg("Inspecting visible fields locally...");
      const pRes: PreviewResult = await chrome.runtime.sendMessage({ type: "GET_SANITIZED_PREVIEW" });
      setPreview(pRes);
      if (pRes.ok && pRes.snapshot) {
        const labels = pRes.snapshot.nodes
          .filter((n) => n.interactive && n.text)
          .map((n) => n.text)
          .filter((v, idx, arr) => arr.indexOf(v) === idx)
          .slice(0, 20);
        const summary = labels.length
          ? `Visible interactive fields: ${labels.join(", ")}`
          : "No labeled interactive fields detected in current viewport.";
        setAiSummary(summary);
        push(`LOCAL READ -> ${summary}`);
        setStatusMsg("Done (READ_INFO)");
      }
    }
  };

  const runCommand = async (overrideCmd?: string) => {
    const activeText = (typeof overrideCmd === "string" ? overrideCmd : cmd).trim();
    if (!activeText) return;
    setBusy(true);
    cancelExecRef.current = false;
    setLastIntent(null);
    setAiSummary("");
    setPlannedActions([]);
    setPendingApproval(null);

    try {
      const settings = await loadGeminiSettings();
      if (!settings.apiKey) {
        await runFallbackLocal(undefined, activeText);
        return;
      }

      // 1. Privacy-first observation: sanitize DOM + blur faces + blackout PII locally
      setStatusMsg("Sanitizing page locally (NameNet + UltraFace)...");
      const previewRes: PreviewResult = await chrome.runtime.sendMessage({
        type: "GET_SANITIZED_PREVIEW",
      });
      setPreview(previewRes);

      if (!previewRes.ok) {
        // Fail closed: never call Gemini if sanitization failed
        setStatusMsg(`Blocked: ${previewRes.detail}`);
        push(`PRIVACY BLOCKED -> ${previewRes.detail}`);
        return;
      }

      let context;
      try {
        context = buildSanitizedAiContext(previewRes);
      } catch (ctxErr) {
        const msg = (ctxErr as Error).message;
        setStatusMsg(msg);
        push(`PRIVACY BLOCKED -> ${msg}`);
        return;
      }

      // 2. Call Gemini with ONLY sanitized screenshot + redacted DOM
      setActiveMode("GEMINI_AI");
      setStatusMsg(`AI Thinking (${settings.model})...`);
      const ctrl = new AbortController();
      abortRef.current = ctrl;

      const aiRes = await planWithGemini(activeText, context, {
        apiKey: settings.apiKey,
        model: settings.model,
        signal: ctrl.signal,
      });
      abortRef.current = null;

      if (!aiRes.ok) {
        if (aiRes.errorCode === "CANCELLED") {
          setStatusMsg("Cancelled.");
          return;
        }
        if (aiRes.fallbackRecommended) {
          await runFallbackLocal(aiRes.error, activeText);
          return;
        }
        setStatusMsg(`AI Error: ${aiRes.error}`);
        push(`AI FAIL -> ${aiRes.error}`);
        return;
      }

      setLastIntent(aiRes.intent);
      setAiSummary(aiRes.clarificationQuestion ?? aiRes.summary);
      setPlannedActions(aiRes.actions);
      setStatusMsg(`AI Intent: ${aiRes.intent}`);
      push(`AI (${aiRes.model}) -> intent=${aiRes.intent}, actions=${aiRes.actions.length}`);
      if (aiRes.clarificationQuestion) {
        push(`AI QUESTION -> ${aiRes.clarificationQuestion}`);
      } else if (aiRes.summary) {
        push(`AI SUMMARY -> ${aiRes.summary}`);
      }

      if (aiRes.actions.length === 0) return;

      if (aiRes.needsApproval) {
        setPendingApproval(aiRes);
        setStatusMsg("Waiting for your approval before executing consequential action.");
        push(`APPROVAL REQUIRED -> ${aiRes.approvalReasons.join("; ")}`);
        return;
      }

      await executeActions(aiRes.actions, "AI PLAN");
      setStatusMsg(`Done (${aiRes.intent})`);
    } finally {
      abortRef.current = null;
      setBusy(false);
    }
  };

  runCommandRef.current = runCommand;

  const approveAndRun = async () => {
    if (!pendingApproval) return;
    const plan = pendingApproval;
    setPendingApproval(null);
    setBusy(true);
    try {
      await executeActions(plan.actions, "APPROVED AI PLAN");
      setStatusMsg(`Done (${plan.intent})`);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveAndValidateKey = async () => {
    const trimmed = apiKeyInput.trim();
    if (!trimmed) {
      setKeyStatus({ connected: false, text: "Enter an API key first." });
      return;
    }
    setBusy(true);
    setStatusMsg("Validating Gemini API key...");
    try {
      const check = await validateGeminiApiKey(trimmed, model);
      await saveGeminiSettings({ apiKey: trimmed, model });
      setSavedKeyPresent(true);
      setKeyStatus({ connected: check.valid, text: check.detail });
      push(`GEMINI KEY -> ${check.valid ? "OK" : "WARN"} ${check.detail}`);
      setStatusMsg(check.detail);
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveKey = async () => {
    await clearGeminiApiKey();
    setApiKeyInput("");
    setSavedKeyPresent(false);
    setKeyStatus({ connected: false, text: "Not configured (Local mode)" });
    setStatusMsg("Gemini API key removed. Local command mode active.");
    push("GEMINI KEY -> Removed from local storage");
  };

  const ping = async () => {
    const res: ActionResult = await chrome.runtime.sendMessage({ type: "PING_ACTIVE_TAB" });
    push(`PING -> ${res.ok ? "OK" : "FAIL"} ${res.detail}`);
  };

  const run = async () => {
    let action: Action;
    try {
      action = JSON.parse(json);
    } catch {
      push("FAIL Invalid JSON");
      return;
    }
    const res = await send(action);
    push(`${action.type} -> ${res.ok ? "OK" : "FAIL"} ${res.detail}`);
  };

  const runPreview = async () => {
    setBusy(true);
    setStatusMsg("Running local NameNet + UltraFace privacy scan...");
    try {
      const res: PreviewResult = await chrome.runtime.sendMessage({ type: "GET_SANITIZED_PREVIEW" });
      setPreview(res);
      push(`PREVIEW -> ${res.ok ? "OK" : "FAIL"} ${res.detail}`);
      setStatusMsg(res.ok ? "Sanitized preview ready." : res.detail);
    } finally {
      setBusy(false);
    }
  };

  const snap = preview?.snapshot;

  if (isMicSetupTab) {
    return (
      <div style={{ padding: 24, maxWidth: 520, margin: "40px auto", fontFamily: "system-ui, sans-serif" }}>
        <div style={box}>
          <h2 style={{ marginTop: 0 }}>🎙️ Aethera AI · Microphone Setup</h2>
          <p style={{ fontSize: 13, lineHeight: 1.5 }}>
            Chrome extensions cannot show the microphone permission prompt inside a Side Panel directly.
            Click the button below to grant microphone access for Aethera AI, then close this tab and use{" "}
            <b>🎙️ Speak</b> in the Side Panel.
          </p>
          <button style={{ ...btn, background: "#8957e5", padding: "8px 16px" }} onClick={requestMicInSetupTab}>
            Allow Microphone Access
          </button>
          {micSetupStatus === "granted" && (
            <div style={{ marginTop: 12, padding: 10, borderRadius: 6, background: "#0f2d1b", border: "1px solid #238636", color: "#7ee787", fontSize: 13 }}>
              ✅ Microphone permission granted! You can close this tab and click <b>🎙️ Speak</b> in the Side Panel.
            </div>
          )}
          {micSetupStatus.startsWith("denied:") && (
            <div style={{ marginTop: 12, padding: 10, borderRadius: 6, background: "#2b1215", border: "1px solid #f85149", color: "#ffa198", fontSize: 13 }}>
              ❌ {micSetupStatus.slice(7)} — Check Chrome Settings → Privacy and security → Site settings → Microphone.
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div style={{ padding: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
        <h3 style={{ margin: 0 }}>🛰️ Aethera AI · Console</h3>
        <span
          style={{
            fontSize: 11,
            padding: "2px 8px",
            borderRadius: 12,
            background: keyStatus.connected ? "#238636" : "#30363d",
            color: "#fff",
          }}
        >
          {keyStatus.connected ? `AI: ${model}` : "Local Mode"}
        </span>
      </div>

      {/* ---------- Approval Banner ---------- */}
      {pendingApproval && (
        <div style={{ ...box, background: "#2d1600", borderColor: "#f0883e" }}>
          <div style={{ fontWeight: 700, color: "#f0883e", marginBottom: 4 }}>
            ⚠️ Confirm Consequential Action
          </div>
          <div style={{ fontSize: 12, marginBottom: 6 }}>
            {pendingApproval.approvalReasons.join(" · ")}
          </div>
          <pre style={{ fontSize: 11, margin: "0 0 8px", whiteSpace: "pre-wrap" }}>
            {JSON.stringify(pendingApproval.actions, null, 1)}
          </pre>
          <button style={{ ...btn, background: "#238636" }} onClick={approveAndRun}>
            Approve & Execute
          </button>
          <button style={{ ...btn, background: "#da3633" }} onClick={cancelCurrent}>
            Cancel
          </button>
        </div>
      )}

      {/* ---------- Agent command ---------- */}
      <div style={box}>
        <div style={{ marginBottom: 6 }}>Tell Aethera what to do</div>
        <input
          value={cmd}
          onChange={(e) => setCmd(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && !busy && runCommand()}
          placeholder={
            savedKeyPresent
              ? 'e.g. Fill my first name as Koushal and select Male'
              : 'e.g. open telemetry then search bus'
          }
          style={{
            width: "100%",
            boxSizing: "border-box",
            background: "#07101c",
            color: "#9ef",
            border: "1px solid #234",
            padding: 8,
            borderRadius: 6,
          }}
        />
        <div style={{ marginTop: 8, display: "flex", alignItems: "center", flexWrap: "wrap", gap: 4 }}>
          <button style={btn} onClick={() => runCommand()} disabled={busy}>
            {busy ? "Working..." : "Run"}
          </button>
          {voiceState === "listening" || voiceState === "requesting_permission" ? (
            <>
              <button
                style={{ ...btn, background: "#f0883e" }}
                onClick={stopVoiceListening}
                disabled={voiceState === "requesting_permission"}
              >
                Stop Listening
              </button>
              <button style={{ ...btn, background: "#da3633" }} onClick={cancelVoice}>
                Cancel Mic
              </button>
            </>
          ) : (
            <button
              style={{ ...btn, background: voiceSupported ? "#8957e5" : "#30363d" }}
              onClick={startVoiceListening}
              disabled={busy || voiceState === "processing"}
              title={voiceSupported ? "Start voice command (explicit click only)" : "Speech recognition unsupported"}
            >
              🎙️ {voiceState === "processing" ? "Processing..." : "Speak"}
            </button>
          )}
          <select
            aria-label="Voice language"
            value={voiceLang}
            onChange={(e) => setVoiceLang(e.target.value as VoiceLanguage)}
            disabled={voiceState === "listening" || voiceState === "requesting_permission"}
            style={{
              background: "#07101c",
              color: "#9ef",
              border: "1px solid #234",
              borderRadius: 6,
              padding: "5px 6px",
              fontSize: 11,
            }}
          >
            {VOICE_LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>
                {l.label}
              </option>
            ))}
          </select>
          <label
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              fontSize: 11,
              cursor: "pointer",
              color: voiceContinuous ? "#7ee787" : "#9ef",
            }}
            title="When enabled, continuous voice executes each spoken command automatically and keeps listening until you click Stop."
          >
            <input
              type="checkbox"
              checked={voiceContinuous}
              disabled={voiceState === "listening" || voiceState === "requesting_permission"}
              onChange={(e) => setVoiceContinuous(e.target.checked)}
            />
            ⚡ Continuous
          </label>
          <select
            aria-label="Voice engine"
            value={voiceBackend}
            disabled={voiceState === "listening" || voiceState === "requesting_permission"}
            onChange={(e) => setVoiceBackend(e.target.value as "native" | "webspeech")}
            style={{
              background: "#07101c",
              color: voiceBackend === "native" ? "#7ee787" : "#9ef",
              border: "1px solid #234",
              borderRadius: 6,
              padding: "5px 6px",
              fontSize: 11,
            }}
          >
            <option value="native">🔒 Offline Whisper.cpp</option>
            <option value="webspeech">🌐 Web Speech (Online)</option>
          </select>
          <label
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              fontSize: 11,
              cursor: "pointer",
              color: offlineTtsEnabled ? "#7ee787" : "#9ef",
            }}
            title="Speak confirmation/status using strictly local OS voices (no cloud TTS)"
          >
            <input
              type="checkbox"
              checked={offlineTtsEnabled}
              onChange={(e) => {
                const next = e.target.checked;
                setOfflineTtsEnabled(next);
                if (!next) stopOfflineSpeech();
              }}
            />
            🔊 Offline TTS
          </label>
          {busy && (
            <button style={{ ...btn, background: "#da3633" }} onClick={cancelCurrent}>
              Cancel
            </button>
          )}
          <span style={{ fontSize: 11, opacity: 0.8 }}>{statusMsg}</span>
        </div>

        {/* ---------- Voice Status / Transcript Review ---------- */}
        {(voiceState === "requesting_permission" ||
          voiceState === "listening" ||
          voiceState === "processing") && (
          <div style={{ marginTop: 8, padding: 8, borderRadius: 6, background: "#1b1433", border: "1px solid #8957e5" }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: "#d2a8ff" }}>
              {voiceState === "requesting_permission"
                ? "🎙️ Requesting microphone permission..."
                : voiceState === "listening"
                ? `🎙️ Listening (${voiceLang})... speak now`
                : "⏳ Processing speech..."}
            </div>
            {voiceInterim && (
              <div style={{ fontSize: 12, marginTop: 4, color: "#9ef" }}>
                "{voiceInterim}"
              </div>
            )}
          </div>
        )}

        {voiceState === "review" && voiceTranscript && (
          <div style={{ marginTop: 8, padding: 8, borderRadius: 6, background: "#0d2136", border: "1px solid #58a6ff" }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: "#58a6ff", marginBottom: 4 }}>
              🎙️ Review Voice Transcript Before Running
            </div>
            {voiceUnclear && (
              <div style={{ fontSize: 11, color: "#f0883e", marginBottom: 4 }}>
                ⚠️ Low-confidence or unclear speech detected. Please verify or edit the text below.
              </div>
            )}
            <input
              aria-label="Voice transcript review"
              value={voiceTranscript}
              onChange={(e) => {
                setVoiceTranscript(e.target.value);
                setVoiceUnclear(false);
              }}
              style={{
                width: "100%",
                boxSizing: "border-box",
                background: "#07101c",
                color: "#fff",
                border: "1px solid #58a6ff",
                padding: 6,
                borderRadius: 6,
                marginBottom: 6,
              }}
            />
            <button style={{ ...btn, background: "#238636" }} onClick={executeReviewedVoice} disabled={busy}>
              Run Voice Command
            </button>
            <button style={{ ...btn, background: "#da3633" }} onClick={cancelVoice}>
              Cancel
            </button>
          </div>
        )}

        {voiceError && (
          <div style={{ marginTop: 8, padding: 8, borderRadius: 6, background: "#2b1215", border: "1px solid #f85149", fontSize: 11, color: "#ffa198" }}>
            <div>{voiceError}</div>
            {(voiceErrorCode === "not-allowed" || voiceErrorCode === "service-not-allowed") && (
              <button
                style={{ ...btn, background: "#8957e5", marginTop: 6, fontSize: 11, padding: "4px 10px" }}
                onClick={openMicPermissionTab}
              >
                🔓 Grant Mic Permission (Opens Tab)
              </button>
            )}
          </div>
        )}

        {fullscreenHandoffMsg && (
          <div style={{ marginTop: 8, padding: 8, borderRadius: 6, background: "#1b2436", border: "1px solid #38bdf8", fontSize: 11, color: "#bae6fd" }}>
            <div style={{ fontWeight: 700, marginBottom: 4 }}>⛶ Physical Click Required for Fullscreen</div>
            <div>{fullscreenHandoffMsg}</div>
            <button
              style={{ ...btn, background: "#334155", marginTop: 6, fontSize: 11, padding: "3px 8px" }}
              onClick={() => setFullscreenHandoffMsg("")}
            >
              Dismiss
            </button>
          </div>
        )}

        <div style={{ marginTop: 10, padding: 8, borderRadius: 6, background: "#081826", border: "1px solid #2ea04366" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, flexWrap: "wrap" }}>
            <span style={{ fontSize: 12, fontWeight: 700, color: "#7ee787" }}>
              💬 WhatsApp Conversation Mode
            </span>
            {waConvState.active && waConvState.mode === "hands_free_auto_send" && (
              <span style={{ fontSize: 10, fontWeight: 700, padding: "2px 6px", borderRadius: 4, background: "#da3633", color: "#fff" }}>
                AUTO-SEND ON
              </span>
            )}
          </div>
          <div style={{ fontSize: 11, marginTop: 4, opacity: 0.9 }}>
            {waConvState.active ? (
              <>
                Recipient: <b>{waConvState.lockedRecipient}</b> · Status: <b>{waConvState.status}</b>
                {waConvState.countdownMs > 0 && (
                  <span style={{ color: "#f0883e", marginLeft: 6 }}>
                    ⏳ Sending in {(waConvState.countdownMs / 1000).toFixed(1)}s...
                  </span>
                )}
              </>
            ) : (
              "Open a WhatsApp chat and activate to dictate messages naturally without repeating 'type message'."
            )}
          </div>
          {waConvState.active && waConvState.draft && (
            <div style={{ marginTop: 6, padding: 6, borderRadius: 4, background: "#0d2136", fontSize: 11 }}>
              Draft: "{waConvState.draft}"
            </div>
          )}
          {waConvState.error && (
            <div style={{ marginTop: 4, fontSize: 11, color: "#ffa198" }}>{waConvState.error}</div>
          )}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 6, alignItems: "center" }}>
            {!waConvState.active ? (
              <button
                style={{ ...btn, background: "#238636", fontSize: 11 }}
                onClick={async () => {
                  const ok = await waEngineRef.current?.activate();
                  if (ok && voiceState === "idle") {
                    setVoiceContinuous(true);
                    voiceSessionRef.current?.start(voiceLang, { continuous: true });
                  }
                }}
              >
                ▶ Start Conversation Mode
              </button>
            ) : (
              <>
                <label style={{ fontSize: 11, display: "inline-flex", alignItems: "center", gap: 4, cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={waConvState.mode === "hands_free_auto_send"}
                    onChange={(e) =>
                      waEngineRef.current?.setMode(e.target.checked ? "hands_free_auto_send" : "dictation")
                    }
                  />
                  Hands-Free Auto-Send (2s)
                </label>
                <button
                  style={{ ...btn, background: "#1f6feb", fontSize: 11 }}
                  disabled={!waConvState.draft.trim() || waConvState.status === "sending"}
                  onClick={() => void waEngineRef.current?.sendDraft()}
                >
                  Send Now
                </button>
                <button
                  style={{ ...btn, background: "#9e6a03", fontSize: 11 }}
                  onClick={() => void waEngineRef.current?.cancelDraft()}
                >
                  Cancel Draft
                </button>
                <button
                  style={{ ...btn, background: "#da3633", fontSize: 11 }}
                  onClick={() => {
                    voiceSessionRef.current?.stop();
                    waEngineRef.current?.deactivate();
                  }}
                >
                  Exit Conversation
                </button>
              </>
            )}
          </div>
        </div>

        <div style={{ marginTop: 6, fontSize: 10, opacity: 0.85, display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
          <span>
            {voiceBackend === "native"
              ? `🔒 Offline Voice Host: ${
                  nativeHealth?.hostConnected
                    ? nativeHealth.modelStatus?.ready
                      ? `Connected · ${nativeHealth.modelStatus.model} (SHA-256 OK)`
                      : `Connected · ${nativeHealth.modelStatus?.detail ?? "Model not ready"}`
                    : nativeHealth?.detail ?? "Not connected (run setup_model.ps1 + register_host.ps1)"
                }`
              : VOICE_PRIVACY_DISCLOSURE}
          </span>
          {voiceBackend === "native" && (
            <button
              style={{ ...btn, padding: "2px 7px", fontSize: 10, background: "#30363d" }}
              onClick={() => void refreshNativeHealth()}
            >
              Check Host
            </button>
          )}
        </div>

        {(activeMode !== "IDLE" || lastIntent || aiSummary || plannedActions.length > 0) && (
          <div style={{ marginTop: 8, paddingTop: 8, borderTop: "1px solid #1f6feb33", fontSize: 12 }}>
            <div>
              <b>Mode:</b>{" "}
              {activeMode === "GEMINI_AI"
                ? `Gemini AI (${model})`
                : activeMode === "LOCAL_FALLBACK"
                ? "Local Fallback"
                : "-"}
              {lastIntent && (
                <>
                  {" "}
                  · <b>Intent:</b> {lastIntent}
                </>
              )}
            </div>
            {aiSummary && <div style={{ marginTop: 4, color: "#9ef" }}>{aiSummary}</div>}
            {plannedActions.length > 0 && (
              <details style={{ marginTop: 4 }}>
                <summary style={{ cursor: "pointer", fontSize: 11 }}>
                  Planned actions ({plannedActions.length})
                </summary>
                <pre style={{ fontSize: 11, whiteSpace: "pre-wrap", margin: "4px 0 0" }}>
                  {JSON.stringify(plannedActions, null, 1)}
                </pre>
              </details>
            )}
          </div>
        )}

        <div style={{ fontSize: 11, opacity: 0.7, marginTop: 6 }}>
          {savedKeyPresent
            ? "Natural language enabled via Gemini (sanitized context only). Falls back to local commands if offline."
            : "Local mode: search for X · type X in Y · click/open Z · scroll down · press enter · chain with \"then\""}
        </div>
      </div>

      {/* ---------- Gemini Settings ---------- */}
      <details style={box}>
        <summary style={{ cursor: "pointer" }}>
          Gemini AI Settings ({keyStatus.text})
        </summary>
        <div style={{ marginTop: 8, fontSize: 12 }}>
          <label style={{ display: "block", marginBottom: 4 }}>Gemini API Key</label>
          <input
            type="password"
            value={apiKeyInput}
            onChange={(e) => setApiKeyInput(e.target.value)}
            placeholder="Paste your Gemini API key"
            style={{
              width: "100%",
              boxSizing: "border-box",
              background: "#07101c",
              color: "#9ef",
              border: "1px solid #234",
              padding: 6,
              borderRadius: 6,
            }}
          />
          <label style={{ display: "block", marginTop: 8, marginBottom: 4 }}>Model</label>
          <select
            value={model}
            onChange={(e) => setModel(e.target.value)}
            style={{
              width: "100%",
              background: "#07101c",
              color: "#9ef",
              border: "1px solid #234",
              padding: 6,
              borderRadius: 6,
            }}
          >
            {SUPPORTED_GEMINI_MODELS.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
          <div style={{ marginTop: 8 }}>
            <button style={btn} onClick={handleSaveAndValidateKey} disabled={busy}>
              Save & Validate
            </button>
            <button
              style={{ ...btn, background: "#30363d" }}
              onClick={handleRemoveKey}
              disabled={busy || !savedKeyPresent}
            >
              Remove Key
            </button>
          </div>
          <div style={{ fontSize: 11, opacity: 0.75, marginTop: 6 }}>
            Stored locally via chrome.storage.local. Note: a key stored in a client-side extension is accessible to the extension owner and is not equivalent to a server-side secret.
          </div>
        </div>
      </details>

      {/* ---------- Sanitized preview ---------- */}
      <div style={box}>
        <div style={{ marginBottom: 6 }}>Privacy: Sanitized Preview</div>
        <button style={btn} onClick={runPreview} disabled={busy}>
          {busy ? "Working..." : "Preview sanitized view"}
        </button>

        {preview && !preview.ok && <div style={{ color: "#ff7b72", marginTop: 8 }}>{preview.detail}</div>}

        {preview?.ok && preview.imageDataUrl && snap && (
          <div style={{ marginTop: 10 }}>
            <img
              src={preview.imageDataUrl}
              alt="redacted view"
              style={{ width: "100%", border: "1px solid #234", borderRadius: 4 }}
            />
            <div style={{ fontSize: 12, marginTop: 6 }}>
              nodes: {snap.stats.nodes} · PII spans: {snap.stats.redactedSpans} · masked regions:{" "}
              {snap.stats.maskedRegions}
            </div>
            <div style={{ fontSize: 12, wordBreak: "break-all" }}>
              by type: {JSON.stringify(snap.stats.byType)}
            </div>
            <details style={{ marginTop: 6 }}>
              <summary style={{ cursor: "pointer" }}>Sanitized layout JSON (first 15 nodes)</summary>
              <pre style={{ fontSize: 11, whiteSpace: "pre-wrap", maxHeight: 220, overflow: "auto" }}>
                {JSON.stringify(snap.nodes.slice(0, 15), null, 1)}
              </pre>
            </details>
          </div>
        )}
      </div>

      {/* ---------- Manual console (debug) ---------- */}
      <details style={box}>
        <summary style={{ cursor: "pointer" }}>Manual action console (debug)</summary>
        <div style={{ marginTop: 8 }}>
          <button style={btn} onClick={ping}>
            Ping active tab
          </button>
        </div>
        <textarea
          value={json}
          onChange={(e) => setJson(e.target.value)}
          rows={7}
          style={{
            width: "100%",
            boxSizing: "border-box",
            background: "#07101c",
            color: "#9ef",
            border: "1px solid #234",
            fontFamily: "monospace",
            marginTop: 8,
          }}
        />
        <div style={{ marginTop: 8 }}>
          <button style={btn} onClick={run}>
            Execute
          </button>
          <button
            style={{ ...btn, background: "#30363d" }}
            onClick={() =>
              setJson(JSON.stringify({ type: "TYPE_INTO", target: "search", text: "bus", clear: true }, null, 2))
            }
          >
            TYPE_INTO sample
          </button>
          <button
            style={{ ...btn, background: "#30363d" }}
            onClick={() => setJson(JSON.stringify({ type: "CLICK_TARGET", target: "operators" }, null, 2))}
          >
            CLICK_TARGET sample
          </button>
        </div>
      </details>

      <div style={box}>
        <div style={{ marginBottom: 6 }}>Log</div>
        <pre style={{ margin: 0, fontSize: 12, whiteSpace: "pre-wrap" }}>{log.join("\n") || "-"}</pre>
      </div>
    </div>
  );
}
