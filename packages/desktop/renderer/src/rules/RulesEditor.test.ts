import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RULES_PRESETS, type RoomRules } from "./presets";
import { RulesEditor, type RulesEditorProps } from "./RulesEditor";
import { RulesSummary } from "./RulesSummary";
import {
  changeRules,
  parseTurnSeconds,
  pickRules,
  showSwipePaceWarning,
  summarizeRules,
  SWIPE_PACE_WARNING,
  themeChange,
  toggleAction,
} from "./rulesEdit";

const gameNight = RULES_PRESETS["game-night"];

describe("parseTurnSeconds", () => {
  it("accepts whole seconds from 5 to 600", () => {
    expect(parseTurnSeconds("5", 30_000)).toEqual({ ok: true, turnDurationMs: 5_000 });
    expect(parseTurnSeconds(" 600 ", 30_000)).toEqual({ ok: true, turnDurationMs: 600_000 });
  });
  it("rejects values outside the range and names the kept value", () => {
    for (const text of ["4", "601", "", "abc", "12.5", "-10"]) {
      const r = parseTurnSeconds(text, 30_000);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.message).toContain("Keeping 30 s");
    }
  });
});

describe("rule changes", () => {
  it("toggles an action and keeps chip order", () => {
    expect(toggleAction(["swipe", "tap"], "text")).toEqual(["tap", "swipe", "text"]);
    expect(toggleAction(["tap", "swipe", "text"], "text")).toEqual(["tap", "swipe"]);
  });
  it("clears the preset once the rules stop matching and restores it when they match again", () => {
    const changed = changeRules(gameNight, { proofVisibility: "full" });
    expect(changed.selectedPreset).toBeNull();
    expect(changeRules(changed.rules, { proofVisibility: "blurred" }).selectedPreset).toBe("game-night");
  });
});

describe("summarizeRules", () => {
  it("matches the prototype pills for Game night", () => {
    expect(summarizeRules(gameNight, false).slice(0, 4)).toEqual(["Take turns · 30 s", "Tap, swipe, type", "Blurred screenshots", "AI off"]);
  });
  it("hides Ask the AI and AI access while no AI account is connected", () => {
    const rules: RoomRules = { ...gameNight, allowedActions: ["tap", "agent-task"], aiEnabled: true };
    expect(summarizeRules(rules, false)).toEqual(expect.arrayContaining(["Tap", "AI off"]));
    expect(summarizeRules(rules, true)).toEqual(expect.arrayContaining(["Tap, ask the AI", "AI on"]));
  });

  it("adds a Swipe night pill only under the swipe night theme", () => {
    expect(summarizeRules(gameNight, false)).not.toContain("Swipe night");
    expect(summarizeRules(RULES_PRESETS["swipe-night"], false)[0]).toBe("Swipe night");
  });
});

const editor = (over: Partial<RulesEditorProps> = {}) =>
  renderToStaticMarkup(createElement(RulesEditor, { rules: gameNight, aiConfigured: false, onUpdate: () => {}, onConnectAi: () => {}, ...over }));

describe("RulesEditor", () => {
  it("shows the presets with the matching one selected", () => {
    const html = editor();
    for (const label of ["Game night", "Free for all", "Show and tell", "Swipe night"]) expect(html).toContain(label);
    expect(html).toMatch(/aria-pressed="true"[^>]*>Game night</);
    expect(editor({ rules: { ...gameNight, chatMute: true } })).not.toMatch(/aria-pressed="true"[^>]*>Game night</);
    const swipeNight = RULES_PRESETS["swipe-night"];
    const presetRow = (rules: RoomRules) => editor({ rules }).match(/aria-label="Rules presets"[\s\S]*?<\/div>/)?.[0] ?? "";
    expect(presetRow(swipeNight)).toMatch(/aria-pressed="true"[^>]*>Swipe night</);
    expect(presetRow({ ...swipeNight, turnDurationMs: 25_000 })).not.toMatch(/aria-pressed="true"[^>]*>Swipe night</);
  });
  it("offers Connect AI and disables Ask the AI without an AI account", () => {
    const html = editor();
    expect(html).toContain("Connect AI");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Ask the AI</);
    const connected = editor({ aiConfigured: true });
    expect(connected).not.toContain("Connect AI");
    expect(connected).not.toMatch(/<button[^>]*disabled=""[^>]*>Ask the AI</);
  });
  it("shows the Room theme control with Standard and Swipe night", () => {
    const html = editor();
    expect(html).toContain('aria-label="Room theme"');
    expect(html).toContain("Standard");
    const theme = (rules: RoomRules) => editor({ rules }).match(/aria-label="Room theme"[\s\S]*?<\/div>/)?.[0] ?? "";
    expect(theme(gameNight)).toMatch(/aria-pressed="true"[^>]*>Standard</);
    expect(theme(RULES_PRESETS["swipe-night"])).toMatch(/aria-pressed="true"[^>]*>Swipe night</);
  });

  it("a theme change is a rules patch that moves the preset match", () => {
    expect(changeRules(gameNight, { roomTheme: "swipe-night" }).rules.roomTheme).toBe("swipe-night");
    expect(changeRules(gameNight, { roomTheme: "swipe-night" }).selectedPreset).toBeNull();
    const swipeNight = RULES_PRESETS["swipe-night"];
    expect(changeRules({ ...swipeNight, roomTheme: "default" }, { roomTheme: "swipe-night" }).selectedPreset).toBe("swipe-night");
  });

  it("warns about fast swiping only under swipe night with turns under 15 s", () => {
    const swipeNight = RULES_PRESETS["swipe-night"];
    expect(showSwipePaceWarning({ roomTheme: "swipe-night", turnDurationMs: 14_000 })).toBe(true);
    expect(showSwipePaceWarning({ roomTheme: "swipe-night", turnDurationMs: 15_000 })).toBe(false);
    expect(showSwipePaceWarning({ roomTheme: "default", turnDurationMs: 5_000 })).toBe(false);
    expect(editor({ rules: { ...swipeNight, turnDurationMs: 10_000 } })).toContain(SWIPE_PACE_WARNING);
    expect(editor({ rules: swipeNight })).not.toContain(SWIPE_PACE_WARNING);
    expect(editor({ rules: { ...gameNight, turnDurationMs: 10_000 } })).not.toContain(SWIPE_PACE_WARNING);
  });

  it("can hide the preset row and render a header", () => {
    const html = editor({ showPresets: false, header: createElement("header", null, "Changes apply right away") });
    expect(html).not.toContain("Start from");
    expect(html).toContain("Changes apply right away");
  });
});

describe("Room theme change (swipe-night Req 2.3, 2.4)", () => {
  it("sends only roomTheme to onUpdate and applies it to the rules", () => {
    const toSwipe = themeChange(gameNight, "swipe-night");
    expect(toSwipe.patch).toEqual({ roomTheme: "swipe-night" });
    expect(toSwipe.rules).toEqual({ ...pickRules(gameNight), roomTheme: "swipe-night" });
    expect(toSwipe.selectedPreset).toBeNull();
    const toDefault = themeChange(RULES_PRESETS["swipe-night"], "default");
    expect(toDefault.patch).toEqual({ roomTheme: "default" });
    expect(toDefault.rules.roomTheme).toBe("default");
  });
});
describe("swipe pace warning boundary (swipe-night Req 9.1)", () => {
  const swipeNight = RULES_PRESETS["swipe-night"];
  it("shows at 14 999 ms and hides at 15 000 ms under swipe night", () => {
    expect(showSwipePaceWarning({ roomTheme: "swipe-night", turnDurationMs: 14_999 })).toBe(true);
    expect(editor({ rules: { ...swipeNight, turnDurationMs: 14_999 } })).toContain(SWIPE_PACE_WARNING);
    expect(editor({ rules: { ...swipeNight, turnDurationMs: 15_000 } })).not.toContain(SWIPE_PACE_WARNING);
  });
  it("never shows under the default theme, even at 5 s", () => {
    expect(editor({ rules: { ...swipeNight, roomTheme: "default", turnDurationMs: 5_000 } })).not.toContain(SWIPE_PACE_WARNING);
  });
});
describe("RulesSummary", () => {
  it("renders one pill per rule", () => {
    const html = renderToStaticMarkup(createElement(RulesSummary, { rules: gameNight, aiConfigured: false }));
    expect(html.match(/<li>/g)).toHaveLength(6);
    expect(html).toContain("Take turns · 30 s");
  });
});
