import type { ActionKind } from "@phone-harness/core";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { applyPreset, RULES_PRESET_NAMES, RULES_PRESETS, type RoomRules, type RulesPresetName } from "./presets";
import { changeRules, toggleAction } from "./rulesEdit";

const KINDS: readonly ActionKind[] = ["tap", "swipe", "text", "agent-task"];

/** Independent oracle: deep equality on the Room_Rules fields, with allowed actions as a sorted set. */
function canonical(r: RoomRules): string {
  return JSON.stringify([
    r.admissionMode,
    r.turnDurationMs,
    [...new Set(r.allowedActions)].sort(),
    r.proofVisibility,
    r.aiEnabled,
    r.screenshotPermission,
    r.chatMute,
    r.roomTheme,
  ]);
}
function presetsDeepEqualTo(r: RoomRules): RulesPresetName[] {
  return RULES_PRESET_NAMES.filter((n) => canonical(RULES_PRESETS[n]) === canonical(r));
}

type Edit = { readonly kind: "patch"; readonly patch: Partial<RoomRules> } | { readonly kind: "toggle"; readonly action: ActionKind };

/** One rule-value change, biased towards preset values so edits often land back on a preset. */
const edit: fc.Arbitrary<Edit> = fc.oneof(
  fc.constantFrom(...KINDS).map((action): Edit => ({ kind: "toggle", action })),
  fc.constantFrom("turn" as const, "anarchy" as const).map((admissionMode): Edit => ({ kind: "patch", patch: { admissionMode } })),
  fc
    .oneof(fc.constantFrom(20_000, 30_000, 120_000), fc.integer({ min: 5, max: 600 }).map((s) => s * 1000))
    .map((turnDurationMs): Edit => ({ kind: "patch", patch: { turnDurationMs } })),
  fc
    .constantFrom("result-only" as const, "blurred" as const, "full" as const)
    .map((proofVisibility): Edit => ({ kind: "patch", patch: { proofVisibility } })),
  fc.boolean().map((aiEnabled): Edit => ({ kind: "patch", patch: { aiEnabled } })),
  fc.boolean().map((screenshotPermission): Edit => ({ kind: "patch", patch: { screenshotPermission } })),
  fc.boolean().map((chatMute): Edit => ({ kind: "patch", patch: { chatMute } })),
  fc.constantFrom("default" as const, "swipe-night" as const).map((roomTheme): Edit => ({ kind: "patch", patch: { roomTheme } })),
  fc.constantFrom(...RULES_PRESET_NAMES).map((n): Edit => ({ kind: "patch", patch: { ...RULES_PRESETS[n] } })),
);

describe("Feature: platform-redesign, Property 6: Preset-selection clearing", () => {
  /** **Validates: Requirements 9.3** */
  it("Feature: platform-redesign, Property 6: after any changes to an applied preset, the selection is set iff the rules still deep-equal a preset", () => {
    fc.assert(
      fc.property(fc.constantFrom(...RULES_PRESET_NAMES), fc.array(edit, { minLength: 1, maxLength: 10 }), (start, edits) => {
        const applied = applyPreset(start);
        let rules = applied.rules;
        expect(applied.selectedPreset).toBe(start);
        for (const e of edits) {
          const patch = e.kind === "toggle" ? { allowedActions: toggleAction(rules.allowedActions, e.action) } : e.patch;
          const result = changeRules(rules, patch);
          const matches = presetsDeepEqualTo(result.rules);
          expect(matches.length).toBeLessThanOrEqual(1);
          expect(result.selectedPreset).toBe(matches[0] ?? null);
          rules = result.rules;
        }
      }),
      { numRuns: 200 },
    );
  });

  /** **Validates: Requirements 9.3** */
  it("Feature: platform-redesign, Property 6: a single change that alters a preset's value clears the selection", () => {
    fc.assert(
      fc.property(fc.constantFrom(...RULES_PRESET_NAMES), edit, (start, e) => {
        const { rules } = applyPreset(start);
        const patch = e.kind === "toggle" ? { allowedActions: toggleAction(rules.allowedActions, e.action) } : e.patch;
        const result = changeRules(rules, patch);
        if (canonical(result.rules) === canonical(RULES_PRESETS[start])) expect(result.selectedPreset).toBe(start);
        else if (presetsDeepEqualTo(result.rules).length === 0) expect(result.selectedPreset).toBeNull();
        else expect(result.selectedPreset).not.toBe(start);
      }),
      { numRuns: 200 },
    );
  });
});
