import { describe, expect, it } from "vitest";
import { applyPreset, matchPreset, RULES_PRESET_NAMES, RULES_PRESETS } from "./presets";

describe("rules presets", () => {
  it("defines the confirmed values", () => {
    expect(RULES_PRESETS["game-night"]).toMatchObject({
      admissionMode: "turn",
      turnDurationMs: 30_000,
      allowedActions: ["tap", "swipe", "text"],
      proofVisibility: "blurred",
      screenshotPermission: false,
    });
    expect(RULES_PRESETS["free-for-all"]).toMatchObject({ admissionMode: "anarchy", proofVisibility: "full", screenshotPermission: true });
    expect(RULES_PRESETS["show-and-tell"]).toMatchObject({ turnDurationMs: 120_000, allowedActions: ["tap", "swipe"], proofVisibility: "full", screenshotPermission: true });
    expect(RULES_PRESETS["swipe-night"]).toEqual({
      admissionMode: "turn",
      turnDurationMs: 20_000,
      allowedActions: ["swipe"],
      proofVisibility: "result-only",
      aiEnabled: false,
      screenshotPermission: false,
      chatMute: false,
      roomTheme: "swipe-night",
    });
    expect(RULES_PRESET_NAMES).toEqual(["game-night", "free-for-all", "show-and-tell", "swipe-night"]);
    for (const name of ["game-night", "free-for-all", "show-and-tell"] as const) expect(RULES_PRESETS[name].roomTheme).toBe("default");
    for (const name of RULES_PRESET_NAMES) {
      expect(RULES_PRESETS[name].aiEnabled).toBe(false);
      expect(RULES_PRESETS[name].chatMute).toBe(false);
    }
  });

  it("keeps the three existing presets at the platform-redesign values plus roomTheme default", () => {
    // platform-redesign design.md "Rules presets", unchanged by swipe-night except roomTheme (Req 1.3).
    expect(RULES_PRESETS["game-night"]).toEqual({
      admissionMode: "turn",
      turnDurationMs: 30_000,
      allowedActions: ["tap", "swipe", "text"],
      proofVisibility: "blurred",
      aiEnabled: false,
      screenshotPermission: false,
      chatMute: false,
      roomTheme: "default",
    });
    expect(RULES_PRESETS["free-for-all"]).toEqual({
      admissionMode: "anarchy",
      turnDurationMs: 30_000,
      allowedActions: ["tap", "swipe", "text"],
      proofVisibility: "full",
      aiEnabled: false,
      screenshotPermission: true,
      chatMute: false,
      roomTheme: "default",
    });
    expect(RULES_PRESETS["show-and-tell"]).toEqual({
      admissionMode: "turn",
      turnDurationMs: 120_000,
      allowedActions: ["tap", "swipe"],
      proofVisibility: "full",
      aiEnabled: false,
      screenshotPermission: true,
      chatMute: false,
      roomTheme: "default",
    });
  });
  it("applyPreset returns the preset values as a copy and selects it", () => {
    for (const name of RULES_PRESET_NAMES) {
      const applied = applyPreset(name);
      expect(applied.selectedPreset).toBe(name);
      expect(applied.rules).toEqual(RULES_PRESETS[name]);
      expect(applied.rules.allowedActions).not.toBe(RULES_PRESETS[name].allowedActions);
      expect(matchPreset(applied.rules)).toBe(name);
    }
  });

  it("matchPreset compares allowed actions as sets and ignores non-rule fields", () => {
    const rules = { ...RULES_PRESETS["game-night"], allowedActions: ["text", "tap", "swipe"] as const, selectedSharingProvider: null };
    expect(matchPreset(rules)).toBe("game-night");
  });

  it("matchPreset returns null once a value no longer matches any preset", () => {
    expect(matchPreset({ ...RULES_PRESETS["game-night"], turnDurationMs: 45_000 })).toBeNull();
    expect(matchPreset({ ...RULES_PRESETS["game-night"], chatMute: true })).toBeNull();
    expect(matchPreset({ ...RULES_PRESETS["show-and-tell"], allowedActions: ["tap"] })).toBeNull();
    expect(matchPreset({ ...RULES_PRESETS["swipe-night"], turnDurationMs: 30_000 })).toBeNull();
  });

  it("matchPreset compares the room theme", () => {
    expect(matchPreset({ ...RULES_PRESETS["swipe-night"], roomTheme: "default" })).toBeNull();
    expect(matchPreset({ ...RULES_PRESETS["game-night"], roomTheme: "swipe-night" })).toBeNull();
  });
});
