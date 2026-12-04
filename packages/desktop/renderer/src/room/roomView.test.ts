import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { HostState } from "@/lib/bridge";
import { RoomPage } from "@/pages/RoomPage";
import { SwipeOverlay } from "./PhoneMirror";
import { activityRow, checksText, peopleView, startedText, SWIPE_OVERLAY_MS, swipeOverlayView, timeSince, turnView } from "./roomView";

const NOW = 1_700_000_000_000;

function hostState(over: { mode?: "turn" | "anarchy"; turnStartedAt?: number | null } = {}): HostState {
  return {
    setup: { summary: "Your phone is ready: iPhone 15, iOS 17.2." },
    sharing: {
      offered: [{ id: "ngrok", displayName: "ngrok" }],
      selected: "ngrok",
      checks: [
        { label: "a", passed: true },
        { label: "b", passed: true },
        { label: "c", passed: false },
      ],
    },
    room: {
      active: true,
      link: "https://a1b2.ngrok-free.app/r/k7Qp2",
      viewers: 3,
      startedAt: NOW - 14 * 60_000,
      people: [
        { id: "m", name: "Maya" },
        { id: "l", name: "Leo" },
        { id: "a", name: "ava" },
      ],
      turn: { holder: "m", queue: ["l", "a"], startedAt: over.turnStartedAt === undefined ? NOW - 12_000 : over.turnStartedAt },
    },
    controls: { stop: false, takeover: false, crash: false, blocked: null, ownership: "Friends are in control." },
    recovery: { causes: [], guidance: [] },
    settings: {
      admissionMode: over.mode ?? "turn",
      turnDurationMs: 30_000,
      allowedActions: ["tap", "swipe", "text"],
      proofVisibility: "blurred",
      aiEnabled: false,
      screenshotPermission: false,
      chatMute: false,
    },
    ai: { configured: false, subscriptions: [] },
  } as unknown as HostState;
}

describe("room view helpers", () => {
  it("says how long ago the room started", () => {
    expect(startedText(null, NOW)).toBeNull();
    expect(startedText(NOW - 20_000, NOW)).toBe("Started just now");
    expect(startedText(NOW - 14 * 60_000, NOW)).toBe("Started 14 min ago");
    expect(startedText(NOW - 65 * 60_000, NOW)).toBe("Started 1 h 5 min ago");
    expect(timeSince(NOW - 25_000, NOW)).toBe("25 s ago");
    expect(timeSince(NOW + 5_000, NOW)).toBe("just now");
  });

  it("shows the turn holder and the time left only while taking turns", () => {
    expect(turnView(hostState(), NOW)).toEqual({ holderName: "Maya", secondsLeft: 18, fractionLeft: 0.6 });
    expect(turnView(hostState({ turnStartedAt: NOW - 90_000 }), NOW)?.secondsLeft).toBe(0);
    expect(turnView(hostState({ mode: "anarchy" }), NOW)).toBeNull();
  });

  it("marks the current and next Viewer", () => {
    const people = peopleView(hostState());
    expect(people.map((p) => [p.name, p.initial, p.current, p.next])).toEqual([
      ["Maya", "M", true, false],
      ["Leo", "L", false, true],
      ["ava", "A", false, false],
    ]);
    expect(peopleView(hostState({ mode: "anarchy" })).some((p) => p.current || p.next)).toBe(false);
  });

  it("counts passed checks and labels activity like app.js", () => {
    expect(checksText(hostState())).toBe("2 of 3 checks passed");
    const row = activityRow({ requestId: "r1", description: "Tap at (10, 20)", result: "uncertain", timestamp: NOW - 60_000, elapsedMs: 1400, actor: "Leo" }, NOW);
    expect(row).toMatchObject({ actor: "Leo", action: "Tap at (10, 20)", resultLabel: "Not sure", resultTone: "attention", duration: "1.4 s", when: "1 min ago" });
    expect(activityRow({ requestId: "r2", description: "AI task", result: "failed", timestamp: NOW, elapsedMs: null }, NOW)).toMatchObject({ actor: "A friend", resultLabel: "Did not work", duration: null });
  });
});

describe("RoomPage", () => {
  it("renders the toolbar actions, tools and the three panels", () => {
    const html = renderToStaticMarkup(
      createElement(RoomPage, {
        state: hostState(),
        call: (async () => undefined) as never,
        route: { nav: "room" },
        navigate: () => undefined,
        loadActivity: async () => [],
      }),
    );
    for (const text of ["Live", "End room", "STOP", "Take control", "Look again", "Reconnect", "Invite friends", "Copy link", "Room rules", "Edit rules", "Activity", "All history"]) {
      expect(html).toContain(text);
    }
    expect(html).toContain("2 of 3 checks passed");
    expect(html).toContain("· next");
    expect(html).not.toContain("style=");
  });
  it("shows the Room_Chat read-only, with a muted state", () => {
    const render = (chatMute: boolean) => {
      const state = hostState();
      const withChat = {
        ...state,
        room: { ...state.room, chat: [{ id: 1, name: "Maya", at: NOW, kind: "text", text: "nice tap" }] },
        settings: { ...state.settings, chatMute },
      } as unknown as HostState;
      return renderToStaticMarkup(
        createElement(RoomPage, { state: withChat, call: (async () => undefined) as never, route: { nav: "room" }, navigate: () => undefined, loadActivity: async () => [] }),
      );
    };
    const html = render(false);
    expect(html).toContain('aria-label="Room chat"');
    expect(html).toContain("nice tap");
    expect(html).toContain("Mute chat in Room rules.");
    expect(html).not.toContain("<textarea");
    expect(render(true)).toContain("Muted");
  });
});
describe("swipe overlay (swipe-night Req 7.2-7.6)", () => {
  const swipe = { id: "r9", name: "Leo", direction: "right" as const, path: { from: { x: 0.3, y: 0.5 }, to: { x: 0.8, y: 0.5 } }, result: "succeeded" as const, at: NOW };
  it("shows the newest swipe with a path for 3 s", () => {
    expect(swipeOverlayView(swipe, NOW + 100)).toEqual({ id: "r9", label: "Leo", direction: "right", from: { x: 0.3, y: 0.5 }, to: { x: 0.8, y: 0.5 } });
    expect(swipeOverlayView(swipe, NOW + SWIPE_OVERLAY_MS - 1)).not.toBeNull();
    expect(swipeOverlayView(swipe, NOW + SWIPE_OVERLAY_MS)).toBeNull();
    expect(swipeOverlayView({ id: "r10", name: null, direction: "left", result: "failed", at: NOW }, NOW)).toBeNull();
    expect(swipeOverlayView(null, NOW)).toBeNull();
    expect(swipeOverlayView({ ...swipe, name: " " }, NOW)?.label).toBe("A friend");
  });
  it("draws the arrow and the name as plain text with no style attribute", () => {
    const view = swipeOverlayView({ ...swipe, name: "<b>Leo</b>" }, NOW)!;
    const html = renderToStaticMarkup(createElement(SwipeOverlay, { swipe: view }));
    expect(html).toContain('data-direction="right"');
    expect(html).toContain('viewBox="0 0 1 1"');
    expect(html).toContain("swipe-overlay-head");
    expect(html).toContain("&lt;b&gt;Leo&lt;/b&gt;");
    expect(html).not.toContain("style=");
  });
});
