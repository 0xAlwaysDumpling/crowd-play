import { describe, expect, it } from "vitest";
import { SWIPE_DURATION_MS, swipeDirection, swipePath } from "./index.js";

// models.test.ts covers the 393×852 case; these add a second screen size whose
// percentages land on .5 values, so the rounding is pinned down too.
describe("swipePath (swipe-night Requirements 5.2, 5.3)", () => {
  const size = { width: 390, height: 844 };

  it("left goes from 75% to 25% of the width at half height in 300 ms", () => {
    expect(swipePath("left", size)).toEqual({
      kind: "swipe",
      from: { x: 293, y: 422 },
      to: { x: 98, y: 422 },
      durationMs: 300,
    });
  });

  it("right goes from 25% to 75% of the width at half height in 300 ms", () => {
    expect(swipePath("right", size)).toEqual({
      kind: "swipe",
      from: { x: 98, y: 422 },
      to: { x: 293, y: 422 },
      durationMs: 300,
    });
  });

  it("uses the shared 300 ms duration and keeps the path horizontal", () => {
    expect(SWIPE_DURATION_MS).toBe(300);
    for (const dir of ["left", "right"] as const) {
      const p = swipePath(dir, { width: 1179, height: 2555 });
      expect(p.from.y).toBe(p.to.y);
      expect(p.from.y).toBe(1278);
      expect(swipeDirection(p.from, p.to)).toBe(dir);
    }
  });
});
