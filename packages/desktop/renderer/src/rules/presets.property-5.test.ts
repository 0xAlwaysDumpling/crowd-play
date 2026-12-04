import type { ActionKind } from "@phone-harness/core";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { applyPreset, matchPreset, RULES_PRESET_NAMES, RULES_PRESETS, type RoomRules } from "./presets";
import { changeRules } from "./rulesEdit";

const ACTION_KINDS: readonly ActionKind[] = ["tap", "swipe", "text", "agent-task"];

/** Any Room_Rules the editor could hold, including ones matching a preset. */
const anyRules: fc.Arbitrary<RoomRules> = fc.oneof(
  fc.record({
    admissionMode: fc.constantFrom("anarchy" as const, "turn" as const),
    turnDurationMs: fc.integer({ min: 5, max: 600 }).map((s) => s * 1000),
    allowedActions: fc.subarray([...ACTION_KINDS]),
    proofVisibility: fc.constantFrom("full" as const, "blurred" as const, "result-only" as const),
    aiEnabled: fc.boolean(),
    screenshotPermission: fc.boolean(),
    chatMute: fc.boolean(),
    roomTheme: fc.constantFrom("default" as const, "swipe-night" as const),
  }),
  fc.constantFrom(...RULES_PRESET_NAMES).map((n) => RULES_PRESETS[n]),
);

const anyPreset = fc.constantFrom(...RULES_PRESET_NAMES);

describe("Feature: platform-redesign, Property 5: Preset application", () => {
  /** **Validates: Requirements 9.2** */
  it("Feature: platform-redesign, Property 5: applying any preset over any starting rules yields the preset's values and selects it", () => {
    fc.assert(
      fc.property(anyRules, fc.array(anyRules.map((r) => ({ chatMute: r.chatMute, aiEnabled: r.aiEnabled })), { maxLength: 3 }), anyPreset, (start, edits, name) => {
        // Reach the starting state the way the editor does, then apply the preset.
        let rules = start;
        for (const patch of edits) rules = changeRules(rules, patch).rules;
        const before = structuredClone(RULES_PRESETS[name]);

        const applied = applyPreset(name);

        expect(applied.rules).toEqual(RULES_PRESETS[name]);
        expect(applied.selectedPreset).toBe(name);
        expect(matchPreset(applied.rules)).toBe(name);

        // The returned values are a copy: editing them later must not change the preset definition.
        expect(applied.rules.allowedActions).not.toBe(RULES_PRESETS[name].allowedActions);
        const mutableActions = applied.rules.allowedActions as unknown as ActionKind[];
        mutableActions.splice(0, mutableActions.length);
        expect(RULES_PRESETS[name]).toEqual(before);
      }),
      { numRuns: 200 },
    );
  });
});
