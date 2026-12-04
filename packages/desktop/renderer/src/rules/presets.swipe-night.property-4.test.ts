import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { applyPreset, matchPreset, RULES_PRESET_NAMES, RULES_PRESETS, type RoomRules } from "./presets";
import { changeRules } from "./rulesEdit";

const anyPreset = fc.constantFrom(...RULES_PRESET_NAMES);

function otherTheme(theme: RoomRules["roomTheme"]): RoomRules["roomTheme"] {
  return theme === "swipe-night" ? "default" : "swipe-night";
}

describe("Feature: swipe-night, Property 4: Swipe night preset round-trips and discriminates on theme", () => {
  /** **Validates: Requirements 1.4, 1.5, 1.6, 2.9** */
  it("Feature: swipe-night, Property 4: applying any preset matches it back, in any action order", () => {
    fc.assert(
      fc.property(anyPreset, fc.boolean(), (name, reverse) => {
        const { rules, selectedPreset } = applyPreset(name);
        expect(selectedPreset).toBe(name);
        expect(matchPreset(rules)).toBe(name);
        // Allowed actions are compared as sets, so order does not matter.
        const reordered: RoomRules = { ...rules, allowedActions: reverse ? [...rules.allowedActions].reverse() : rules.allowedActions };
        expect(matchPreset(reordered)).toBe(name);
      }),
      { numRuns: 100 },
    );
  });

  /** **Validates: Requirements 1.4, 1.5, 1.6, 2.9** */
  it("Feature: swipe-night, Property 4: changing only the theme stops matching the preset, and changing it back restores it", () => {
    fc.assert(
      fc.property(anyPreset, (name) => {
        const { rules } = applyPreset(name);
        const flipped = changeRules(rules, { roomTheme: otherTheme(rules.roomTheme) });

        expect(flipped.rules.roomTheme).not.toBe(RULES_PRESETS[name].roomTheme);
        expect(matchPreset(flipped.rules)).not.toBe(name);
        expect(flipped.selectedPreset).not.toBe(name);

        const restored = changeRules(flipped.rules, { roomTheme: RULES_PRESETS[name].roomTheme });
        expect(restored.selectedPreset).toBe(name);
      }),
      { numRuns: 100 },
    );
  });
});
