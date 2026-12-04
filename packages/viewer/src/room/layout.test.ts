import { describe, expect, it } from "vitest";
import { avatarStack, composerModes, formatCountdown, joinPrompt, joinTitle, resolveTab, rulesSummary, turnView, visibleTabs } from "./layout";
import type { Lobby, RoomRules, ViewerState } from "./types";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { JoinSheet } from "../components/JoinSheet";

const rules: RoomRules = {
  admissionMode: "turn",
  turnDurationMs: 30_000,
  allowedActions: ["tap", "swipe", "text"],
  proofVisibility: "result-only",
  aiEnabled: false,
  screenshotPermission: true,
  chatMute: false,
};

const state: ViewerState = {
  viewerId: "me",
  mode: "turn",
  yourTurn: false,
  queuePosition: 0,
  blocked: null,
  fingerprint: "f",
  screenSize: null,
  allowed: ["tap"],
  viewers: [
    { id: "m", name: "Maya" },
    { id: "me", name: "Sam" },
  ],
  turnHolderId: "m",
  turnRemainingMs: 18_000,
  turnDurationMs: 30_000,
};

const live = { connection: "live" as const, error: null, busy: false, now: 1_000 };

describe("turnView", () => {
  it("names the holder, shows the time left and You're next", () => {
    expect(turnView({ ...live, state, turnEndsAt: 1_000 + 18_000 })).toEqual({
      kind: "turn",
      label: "Maya's turn",
      mine: false,
      queue: "You're next",
      left: 0.6,
      countdown: "0:18",
    });
  });

  it("shows Your turn for the holder and the queue place for others", () => {
    expect(turnView({ ...live, state: { ...state, yourTurn: true, queuePosition: -1, turnHolderId: "me" }, turnEndsAt: 1_500 })).toMatchObject({
      label: "Your turn",
      mine: true,
      queue: null,
      countdown: "0:01",
    });
    expect(turnView({ ...live, state: { ...state, queuePosition: 2 }, turnEndsAt: null })).toMatchObject({ queue: "3 ahead of you", left: null, countdown: null });
  });

  it("shows status instead of a turn while not live, blocked or in anarchy", () => {
    expect(turnView({ ...live, connection: "reconnecting", state, turnEndsAt: null })).toMatchObject({ kind: "status", tone: "attention" });
    expect(turnView({ ...live, state: { ...state, blocked: { flag: "x", message: "Paused by the host" } }, turnEndsAt: null })).toEqual({
      kind: "status",
      tone: "error",
      text: "Paused by the host",
    });
    expect(turnView({ ...live, state: { ...state, mode: "anarchy", yourTurn: true }, turnEndsAt: null })).toMatchObject({ kind: "status", text: "Anyone can tap now." });
  });
});

describe("join sheet text", () => {
  it("summarises the rules as pills", () => {
    expect(rulesSummary(rules)).toEqual(["Take turns · 30 s", "Tap, swipe, type", "Screenshots on"]);
    expect(rulesSummary({ ...rules, admissionMode: "anarchy", allowedActions: ["tap", "agent-task"], aiEnabled: true, screenshotPermission: false, chatMute: true })).toEqual([
      "Everyone at once",
      "Tap, ask the AI",
      "Screenshots off",
      "Chat off",
    ]);
    expect(rulesSummary({ ...rules, turnDurationMs: 120_000 })[0]).toBe("Take turns · 2 min");
  });

  it("counts the viewers present", () => {
    expect(joinPrompt(4)).toBe("4 friends are here. Pick a name so they know who's tapping.");
    expect(joinPrompt(1)).toMatch(/^1 friend is here/);
    expect(joinPrompt(0)).toMatch(/first one here/);
  });

  it("uses swipe night copy and pills under the swipe-night theme", () => {
    expect(joinTitle()).toBe("Join the shared phone");
    expect(joinTitle("swipe-night")).toBe("Join Shared phone's swipe night");
    const blame = "Pick a name so the room knows who to blame.";
    expect(joinPrompt(5, "swipe-night")).toBe(`5 friends are swiping. ${blame}`);
    expect(joinPrompt(1, "swipe-night")).toBe(`1 friend is swiping. ${blame}`);
    expect(joinPrompt(0, "swipe-night")).toBe(`Be the first to swipe. ${blame}`);
    const swipe: RoomRules = { ...rules, allowedActions: ["swipe"], turnDurationMs: 20_000, screenshotPermission: false };
    expect(rulesSummary({ ...swipe, roomTheme: "swipe-night" })).toEqual(["Take turns · 20 s", "Swipe only", "Screenshots off"]);
    expect(rulesSummary(swipe)).toEqual(["Take turns · 20 s", "Swipe", "Screenshots off"]);
  });
});

describe("join sheet theme fallback (swipe-night Req 2.7, 4.1-4.6)", () => {
  const swipe: RoomRules = { ...rules, allowedActions: ["swipe"], turnDurationMs: 20_000, screenshotPermission: false };
  it("keeps the default copy when no theme or the default theme is given", () => {
    expect(joinTitle("default")).toBe(joinTitle());
    expect(joinPrompt(5, "default")).toBe("5 friends are here. Pick a name so they know who's tapping.");
    expect(joinPrompt(null)).toBe("Pick a name so friends know who's tapping.");
    expect(joinPrompt(null, "swipe-night")).toBe("Pick a name so the room knows who to blame.");
  });
  it("renders default pills when the theme is missing or unknown", () => {
    const unknown = { ...swipe, roomTheme: "disco" } as unknown as RoomRules;
    expect(rulesSummary(unknown)).toEqual(rulesSummary(swipe));
    expect(rulesSummary(unknown)[1]).toBe("Swipe");
    // "Swipe only" needs swipe to be the only allowed action.
    expect(rulesSummary({ ...swipe, allowedActions: ["swipe", "tap"], roomTheme: "swipe-night" })[1]).toBe("Tap, swipe");
  });
});
describe("JoinSheet static render", () => {
  const swipe: RoomRules = { ...rules, allowedActions: ["swipe"], turnDurationMs: 20_000, screenshotPermission: false };
  const render = (lobby: Lobby | null) =>
    renderToStaticMarkup(createElement(JoinSheet, { lobby, error: null, wide: false, onJoin: () => {} })).replaceAll("&#x27;", "'");
  const pills = (html: string) => [...html.matchAll(/<li><span[^>]*>([^<]+)<\/span><\/li>/g)].map((m) => m[1]);
  it("shows the swipe night title, N=5 prompt and pills from the lobby rules", () => {
    const html = render({ viewers: 5, rules: { ...swipe, roomTheme: "swipe-night" } });
    expect(html).toContain("Join Shared phone's swipe night");
    expect(html).toContain("5 friends are swiping. Pick a name so the room knows who to blame.");
    expect(pills(html)).toEqual(["Take turns · 20 s", "Swipe only", "Screenshots off"]);
  });
  it("falls back to the default copy for an unknown theme", () => {
    const html = render({ viewers: 0, rules: { ...swipe, roomTheme: "neon" } as unknown as RoomRules });
    expect(html).toContain("Join the shared phone");
    expect(html).toContain("You're the first one here.");
    expect(html).not.toContain("swipe night");
    expect(pills(html)).toEqual(["Take turns · 20 s", "Swipe", "Screenshots off"]);
  });
  it("shows the default copy and no pills before the lobby loads", () => {
    const html = render(null);
    expect(html).toContain("Join the shared phone");
    expect(html).not.toContain("Room rules");
  });
});
describe("tabs, avatars and composer modes", () => {
  it("shows Controls only on narrow screens and Shots only when allowed", () => {
    expect(visibleTabs(false, true)).toEqual(["controls", "chat", "shots"]);
    expect(visibleTabs(true, false)).toEqual(["chat"]);
    expect(resolveTab("controls", visibleTabs(true, true))).toBe("chat");
    expect(resolveTab("shots", visibleTabs(false, false))).toBe("controls");
  });

  it("stacks up to three avatars and a +N", () => {
    expect(avatarStack([1, 2, 3])).toEqual({ shown: [1, 2, 3], extra: 0 });
    expect(avatarStack([1, 2, 3, 4])).toEqual({ shown: [1, 2, 3], extra: 1 });
  });

  it("offers Ask the AI only while AI is on", () => {
    expect(composerModes(true, false)).toEqual(["type"]);
    expect(composerModes(true, true)).toEqual(["type", "ai"]);
    expect(composerModes(false, true)).toEqual(["ai"]);
  });

  it("formats the countdown", () => {
    expect(formatCountdown(65_000)).toBe("1:05");
    expect(formatCountdown(-5)).toBe("0:00");
  });
});
