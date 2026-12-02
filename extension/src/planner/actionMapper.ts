import type { Action } from "../shared/types";
import { matchSingleIntent, splitCompoundCommand, type IntentIR } from "./intentMatcher";
import { fuzzyMatchField } from "./parameterExtractor";

export type OfflinePlan =
  | {
      ok: true;
      actions: Action[];
      irList?: IntentIR[];
      readInfo?: boolean;
      control?: "STOP" | "REPEAT";
      requiresConfirmation?: boolean;
      approvalReasons?: string[];
    }
  | { ok: false; error: string };

export function evaluateOfflineConfirmation(actions: Action[]): {
  requiresConfirmation: boolean;
  approvalReasons: string[];
} {
  const approvalReasons: string[] = [];
  for (let i = 0; i < actions.length; i++) {
    const a = actions[i];
    if (a.type === "PRESS" && a.key === "Enter") {
      const prev = i > 0 ? actions[i - 1] : null;
      if (
        prev &&
        (prev.type === "TYPE" ||
          (prev.type === "TYPE_INTO" && (prev.target === "search" || prev.target === "message")))
      ) {
        continue; // dropdown, search, or explicit chat message send
      }
      approvalReasons.push("Pressing Enter may submit the active form");
    } else if (a.type === "TAB_CLOSE" || a.type === "TAB_CLOSE_BY_QUERY") {
      approvalReasons.push("Closing the current tab may discard unsaved work");
    } else if (a.type === "CLICK_TARGET") {
      if (/\b(submit|login|sign\s*in|buy|purchase|delete|confirm|acknowledge|pay|remove|register|apply|checkout)\b/i.test(a.target)) {
        approvalReasons.push(`Clicking "${a.target}" may submit or mutate data`);
      }
    } else if (a.type === "TYPE_INTO") {
      if (/\b(password|passwd|pwd|cvv|cvc|pin|otp|secret)\b/i.test(a.target)) {
        approvalReasons.push(`Typing into sensitive field "${a.target}"`);
      }
    }
  }
  return {
    requiresConfirmation: approvalReasons.length > 0,
    approvalReasons,
  };
}

export function planOfflineCommandWithIR(text: string): OfflinePlan {
  const parts = splitCompoundCommand(text);
  if (parts.length === 0) return { ok: false, error: "Type a command first." };

  const actions: Action[] = [];
  const irList: IntentIR[] = [];
  let readInfo = false;
  let control: "STOP" | "REPEAT" | undefined;

  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    const res = matchSingleIntent(p);
    if (!res) {
      const isTrailingDanglingField =
        i > 0 &&
        i === parts.length - 1 &&
        Boolean(fuzzyMatchField(p.replace(/^(?:my|the|mera|meri|mere)\s+/i, "")));
      if (isTrailingDanglingField) continue;
      return { ok: false, error: `I don't understand: "${p.trim()}"` };
    }
    if (!res.ok) return { ok: false, error: res.error };

    actions.push(...res.actions);
    if (res.ir) irList.push(res.ir);
    if (res.readInfo) readInfo = true;
    if (res.control) control = res.control;
  }

  const conf = evaluateOfflineConfirmation(actions);
  return {
    ok: true,
    actions,
    ...(irList.length > 0 ? { irList } : {}),
    ...(readInfo ? { readInfo: true } : {}),
    ...(control ? { control } : {}),
    ...(conf.requiresConfirmation
      ? { requiresConfirmation: true, approvalReasons: conf.approvalReasons }
      : {}),
  };
}

export function planOfflineCommand(text: string): OfflinePlan {
  const full = planOfflineCommandWithIR(text);
  if (!full.ok) return full;
  const { irList: _ir, ...compat } = full;
  return compat;
}
