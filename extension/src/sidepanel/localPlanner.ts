import { planOfflineCommand, type OfflinePlan } from "../planner/actionMapper";

export type Plan = OfflinePlan;

/**
 * Fast, offline, multilingual (English + Hinglish/Hindi) local command planner.
 * Delegates to the modular Stage 1 offline command engine in `src/planner/`.
 */
export function planCommand(text: string): Plan {
  return planOfflineCommand(text);
}
