// The Rules_Editor's latest rules in Setup step 3, shared between the task column (StepRules)
// and the Setup_Preview (StepRulesPreview), which SetupPage renders as siblings. The editor
// reports every local change here, so the Friends_Preview re-renders in the same frame as the
// edit instead of after the updateSettings round-trip (Req 9.6).
import { useSyncExternalStore } from "react";
import type { RoomRules } from "@/rules/presets";

let draft: RoomRules | null = null;
const listeners = new Set<() => void>();

export const draftRules = {
  get: (): RoomRules | null => draft,
  /** Stable, so it can be passed straight to RulesEditor's onRulesChange. */
  set(next: RoomRules | null): void {
    if (next === draft) return;
    draft = next;
    for (const fn of listeners) fn();
  },
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

/** The editor's latest rules, or `fallback` (the saved rules) while no editor has reported. */
export function useDraftRules(fallback: RoomRules): RoomRules {
  return useSyncExternalStore(draftRules.subscribe, draftRules.get, draftRules.get) ?? fallback;
}
