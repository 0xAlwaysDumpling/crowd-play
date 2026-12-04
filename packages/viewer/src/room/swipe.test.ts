import { describe, expect, it } from "vitest";
import { SWIPE_DURATION_MS, SWIPE_INTERVAL_MS, showSwipeControls, swipeControlsEnabled, swipePath, swipeReady, swipeRejection } from "./swipe";

describe("swipeReady (swipe-night Requirement 9.4)", () => {
  it("uses a 2 s interval", () => {
    expect(SWIPE_INTERVAL_MS).toBe(2000);
  });
  it("is ready before any swipe result", () => {
    expect(swipeReady(null, 0)).toBe(true);
  });
  it("is not ready until the interval has passed", () => {
    expect(swipeReady(10_000, 10_000)).toBe(false);
    expect(swipeReady(10_000, 11_999)).toBe(false);
  });
  it("is ready exactly at and after the interval", () => {
    expect(swipeReady(10_000, 12_000)).toBe(true);
    expect(swipeReady(10_000, 20_000)).toBe(true);
  });
});

describe("swipePath (swipe-night Requirements 5.2, 5.3)", () => {
  const size = { width: 390, height: 844 };
  it("swipes left from 75% to 25% of the width at half height in 300 ms", () => {
    expect(swipePath("left", size)).toEqual({ kind: "swipe", from: { x: 293, y: 422 }, to: { x: 98, y: 422 }, durationMs: 300 });
  });
  it("swipes right from 25% to 75% of the width", () => {
    expect(swipePath("right", size)).toEqual({ kind: "swipe", from: { x: 98, y: 422 }, to: { x: 293, y: 422 }, durationMs: SWIPE_DURATION_MS });
  });
});

describe("Swipe_Controls state (swipe-night Requirements 5.1, 5.5, 5.6, 9.4, 9.5)", () => {
  const size = { width: 390, height: 844 };
  it("shows only under swipe night with swipe allowed", () => {
    expect(showSwipeControls("swipe-night", true)).toBe(true);
    expect(showSwipeControls("swipe-night", false)).toBe(false);
    expect(showSwipeControls("default", true)).toBe(false);
  });
  it("is enabled only when the viewer can act, the interval passed and the screen size is known", () => {
    expect(swipeControlsEnabled({ canAct: true, ready: true, screenSize: size })).toBe(true);
    expect(swipeControlsEnabled({ canAct: false, ready: true, screenSize: size })).toBe(false);
    expect(swipeControlsEnabled({ canAct: true, ready: false, screenSize: size })).toBe(false);
    expect(swipeControlsEnabled({ canAct: true, ready: true, screenSize: null })).toBe(false);
  });
  it("shows the newest rejection that arrived after the press", () => {
    const rejected = { kind: "rejected", at: 1_000, message: "Swiping too fast" };
    expect(swipeRejection([rejected], 900)).toBe("Swiping too fast");
    expect(swipeRejection([rejected], 1_100)).toBeNull();
    expect(swipeRejection([rejected], null)).toBeNull();
    expect(swipeRejection([{ kind: "result", at: 1_200 }, rejected], 900)).toBeNull();
  });
});
