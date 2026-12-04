/**
 * Pure helpers behind the Rules_Editor and the rules summary pills (platform-redesign Req 7.7-7.9,
 * 9.2-9.4). Kept out of the components so the editing logic can be tested without rendering.
 */
import type { ActionKind } from "@phone-harness/core";
import { matchPreset, type RoomRules, type RulesPresetName } from "./presets";

export const MIN_TURN_SECONDS = 5;
export const MAX_TURN_SECONDS = 600;

/** The allowed-action chips in prototype order. "agent-task" is Ask the AI. */
export const ACTION_CHIPS: readonly { readonly kind: ActionKind; readonly label: string }[] = [
  { kind: "tap", label: "Tap" },
  { kind: "swipe", label: "Swipe" },
  { kind: "text", label: "Type" },
  { kind: "agent-task", label: "Ask the AI" },
];

export const PRESET_LABELS: Readonly<Record<RulesPresetName, string>> = {
  "game-night": "Game night",
  "free-for-all": "Free for all",
  "show-and-tell": "Show and tell",
  "swipe-night": "Swipe night",
};

/** Turns shorter than this under swipe night get the safety warning (swipe-night Req 9.1). */
export const SWIPE_SAFE_TURN_MS = 15_000;
export const SWIPE_PACE_WARNING = "Dating apps watch for fast, automated swiping. Turns under 15 s could get the account flagged.";

/** True while the swipe-night theme is selected and the turn length is below 15 s (swipe-night Req 9.1). */
export function showSwipePaceWarning(rules: Pick<RoomRules, "roomTheme" | "turnDurationMs">): boolean {
  return rules.roomTheme === "swipe-night" && rules.turnDurationMs < SWIPE_SAFE_TURN_MS;
}

export type TurnLengthInput =
  | { readonly ok: true; readonly turnDurationMs: number }
  | { readonly ok: false; readonly message: string };

/**
 * Reads the turn length field (whole seconds). Values outside 5-600 s, or not a whole number,
 * are rejected with a message naming the last valid value, which stays in effect (Req 7.7, 7.8).
 */
export function parseTurnSeconds(text: string, lastValidMs: number): TurnLengthInput {
  const trimmed = text.trim();
  const seconds = /^\d+$/.test(trimmed) ? Number(trimmed) : NaN;
  if (Number.isInteger(seconds) && seconds >= MIN_TURN_SECONDS && seconds <= MAX_TURN_SECONDS) {
    return { ok: true, turnDurationMs: seconds * 1000 };
  }
  return {
    ok: false,
    message: `Enter ${MIN_TURN_SECONDS} to ${MAX_TURN_SECONDS} seconds. Keeping ${Math.round(lastValidMs / 1000)} s.`,
  };
}

/** Adds or removes one action kind, keeping chip order. */
export function toggleAction(actions: readonly ActionKind[], kind: ActionKind): ActionKind[] {
  const next = new Set(actions);
  if (next.has(kind)) next.delete(kind);
  else next.add(kind);
  return ACTION_CHIPS.map((c) => c.kind).filter((k) => next.has(k));
}

export interface RulesChange {
  readonly rules: RoomRules;
  readonly selectedPreset: RulesPresetName | null;
}

/** Applies a patch and recomputes the selected preset, which clears once no preset matches (Req 9.3). */
export function changeRules(rules: RoomRules, patch: Partial<RoomRules>): RulesChange {
  const next: RoomRules = { ...rules, ...patch };
  return { rules: next, selectedPreset: matchPreset(next) };
}

export interface ThemeChange extends RulesChange {
  /** What the Room theme control sends to `onUpdate`: only `roomTheme` (swipe-night Req 2.3, 2.4). */
  readonly patch: Pick<RoomRules, "roomTheme">;
}

/** The Room theme control's change: a `{ roomTheme }` patch and the rules it produces. */
export function themeChange(rules: RoomRules, roomTheme: RoomRules["roomTheme"]): ThemeChange {
  const patch = { roomTheme };
  return { patch, ...changeRules(rules, patch) };
}

/** The Room_Rules fields of a full Settings object. */
export function pickRules(s: RoomRules): RoomRules {
  return {
    admissionMode: s.admissionMode,
    turnDurationMs: s.turnDurationMs,
    allowedActions: [...s.allowedActions],
    proofVisibility: s.proofVisibility,
    aiEnabled: s.aiEnabled,
    screenshotPermission: s.screenshotPermission,
    chatMute: s.chatMute,
    roomTheme: s.roomTheme,
  };
}

const PROOF_LABELS: Readonly<Record<RoomRules["proofVisibility"], string>> = {
  "result-only": "Results only",
  blurred: "Blurred screenshots",
  full: "Full screenshots",
};

function joinActions(rules: RoomRules, aiConfigured: boolean): string {
  const labels = ACTION_CHIPS.filter((c) => rules.allowedActions.includes(c.kind) && (c.kind !== "agent-task" || aiConfigured)).map((c) =>
    c.kind === "agent-task" ? "ask the AI" : c.label.toLowerCase(),
  );
  if (labels.length === 0) return "Watch only";
  const text = labels.join(", ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The summary pills for the Room screen's rules panel, e.g. "Take turns · 30 s", "Tap, swipe, type". */
export function summarizeRules(rules: RoomRules, aiConfigured: boolean): string[] {
  return [
    // The theme pill only appears under swipe night, so the default summary is unchanged.
    ...(rules.roomTheme === "swipe-night" ? ["Swipe night"] : []),
    rules.admissionMode === "turn" ? `Take turns · ${Math.round(rules.turnDurationMs / 1000)} s` : "Anyone, any time",
    joinActions(rules, aiConfigured),
    PROOF_LABELS[rules.proofVisibility],
    rules.aiEnabled && aiConfigured ? "AI on" : "AI off",
    rules.screenshotPermission ? "Screenshots allowed" : "No screenshots",
    rules.chatMute ? "Chat off" : "Chat on",
  ];
}
