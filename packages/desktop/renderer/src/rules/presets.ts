/**
 * Rules presets (platform-redesign Req 9.1-9.3). Pure, client-side: the Rules_Editor applies a
 * preset by writing its values through `updateSettings`, and recomputes the selected preset with
 * `matchPreset` after every change so the selection clears once the rules stop matching.
 */
import type { Settings } from "@phone-harness/core";

export type RulesPresetName = "game-night" | "free-for-all" | "show-and-tell" | "swipe-night";

/** The Room_Rules subset of Settings that presets set. */
export type RoomRules = Pick<
  Settings,
  | "admissionMode"
  | "turnDurationMs"
  | "allowedActions"
  | "proofVisibility"
  | "aiEnabled"
  | "screenshotPermission"
  | "chatMute"
  | "roomTheme"
>;

export const RULES_PRESET_NAMES: readonly RulesPresetName[] = [
  "game-night",
  "free-for-all",
  "show-and-tell",
  "swipe-night",
];

export const RULES_PRESETS: Readonly<Record<RulesPresetName, RoomRules>> = {
  // One friend at a time, short turns, safe sharing.
  "game-night": {
    admissionMode: "turn",
    turnDurationMs: 30_000,
    allowedActions: ["tap", "swipe", "text"],
    proofVisibility: "blurred",
    aiEnabled: false,
    screenshotPermission: false,
    chatMute: false,
    roomTheme: "default",
  },
  // Anyone, any time, relaxed sharing. turnDurationMs is unused in anarchy.
  "free-for-all": {
    admissionMode: "anarchy",
    turnDurationMs: 30_000,
    allowedActions: ["tap", "swipe", "text"],
    proofVisibility: "full",
    aiEnabled: false,
    screenshotPermission: true,
    chatMute: false,
    roomTheme: "default",
  },
  // Longer turns, no typing.
  "show-and-tell": {
    admissionMode: "turn",
    turnDurationMs: 120_000,
    allowedActions: ["tap", "swipe"],
    proofVisibility: "full",
    aiEnabled: false,
    screenshotPermission: true,
    chatMute: false,
    roomTheme: "default",
  },
  // One friend at a time swiping a dating app; profiles stay on the phone (swipe-night Req 1.2).
  "swipe-night": {
    admissionMode: "turn",
    turnDurationMs: 20_000,
    allowedActions: ["swipe"],
    proofVisibility: "result-only",
    aiEnabled: false,
    screenshotPermission: false,
    chatMute: false,
    roomTheme: "swipe-night",
  },
};

export interface AppliedPreset {
  readonly rules: RoomRules;
  readonly selectedPreset: RulesPresetName;
}

/** Returns a copy of the preset's rule values and marks that preset selected (Req 9.2). */
export function applyPreset(name: RulesPresetName): AppliedPreset {
  const preset = RULES_PRESETS[name];
  return { rules: { ...preset, allowedActions: [...preset.allowedActions] }, selectedPreset: name };
}

function sameActionSet(a: RoomRules["allowedActions"], b: RoomRules["allowedActions"]): boolean {
  const sa = new Set(a);
  const sb = new Set(b);
  if (sa.size !== sb.size) return false;
  for (const kind of sa) if (!sb.has(kind)) return false;
  return true;
}

/** True when the Room_Rules fields of `rules` equal `preset` (allowed actions compared as sets). */
export function rulesEqual(rules: RoomRules, preset: RoomRules): boolean {
  return (
    rules.admissionMode === preset.admissionMode &&
    rules.turnDurationMs === preset.turnDurationMs &&
    rules.proofVisibility === preset.proofVisibility &&
    rules.aiEnabled === preset.aiEnabled &&
    rules.screenshotPermission === preset.screenshotPermission &&
    rules.chatMute === preset.chatMute &&
    rules.roomTheme === preset.roomTheme &&
    sameActionSet(rules.allowedActions, preset.allowedActions)
  );
}

/**
 * The preset whose values equal `rules`, or null (Req 9.3). Only Room_Rules fields are compared,
 * so a full Settings object (with e.g. selectedSharingProvider) may be passed.
 */
export function matchPreset(rules: RoomRules): RulesPresetName | null {
  for (const name of RULES_PRESET_NAMES) if (rulesEqual(rules, RULES_PRESETS[name])) return name;
  return null;
}
