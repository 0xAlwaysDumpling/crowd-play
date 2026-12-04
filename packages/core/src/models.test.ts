import { describe, expect, it } from "vitest";
import {
  DEFAULT_ROOM_THEME,
  DEFAULT_SETTINGS,
  SWIPE_DURATION_MS,
  SWIPE_INTERVAL_MS,
  swipeDirection,
  swipePath,
} from "./index.js";

describe("room theme defaults", () => {
  it("defaults to the standard theme", () => {
    expect(DEFAULT_ROOM_THEME).toBe("default");
    expect(DEFAULT_SETTINGS.roomTheme).toBe("default");
    expect(SWIPE_INTERVAL_MS).toBe(2000);
  });
});

describe("swipeDirection", () => {
  it("reads the dominant axis", () => {
    expect(swipeDirection({ x: 300, y: 400 }, { x: 100, y: 420 })).toBe("left");
    expect(swipeDirection({ x: 100, y: 400 }, { x: 300, y: 380 })).toBe("right");
    expect(swipeDirection({ x: 100, y: 400 }, { x: 110, y: 100 })).toBe("up");
    expect(swipeDirection({ x: 100, y: 100 }, { x: 90, y: 400 })).toBe("down");
  });

  it("lets horizontal win ties", () => {
    expect(swipeDirection({ x: 0, y: 0 }, { x: 50, y: 50 })).toBe("right");
    expect(swipeDirection({ x: 0, y: 0 }, { x: -50, y: -50 })).toBe("left");
  });
});

describe("swipePath", () => {
  const size = { width: 393, height: 852 };

  it("swipes left from 75% to 25% at half height", () => {
    expect(swipePath("left", size)).toEqual({
      kind: "swipe",
      from: { x: 295, y: 426 },
      to: { x: 98, y: 426 },
      durationMs: SWIPE_DURATION_MS,
    });
  });

  it("swipes right from 25% to 75% and round-trips through swipeDirection", () => {
    const right = swipePath("right", size);
    expect(right.from).toEqual({ x: 98, y: 426 });
    expect(right.to).toEqual({ x: 295, y: 426 });
    expect(right.durationMs).toBe(300);
    expect(swipeDirection(right.from, right.to)).toBe("right");
    const left = swipePath("left", size);
    expect(swipeDirection(left.from, left.to)).toBe("left");
  });
});
