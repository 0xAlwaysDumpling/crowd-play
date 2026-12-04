import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Point } from "@phone-harness/adapter-contract";
import { swipeDirection, type SwipeDirection } from "./index.js";

const coord = fc.integer({ min: -2000, max: 2000 });
const point = fc.record({ x: coord, y: coord });

/** Arbitrary endpoints, plus pairs on an exact diagonal or a single axis so ties and zeros come up often. */
const endpoints: fc.Arbitrary<{ from: Point; to: Point }> = fc.oneof(
  fc.record({ from: point, to: point }),
  fc
    .tuple(point, fc.integer({ min: 0, max: 1000 }), fc.constantFrom(-1, 1), fc.constantFrom(-1, 1))
    .map(([from, d, sx, sy]) => ({ from, to: { x: from.x + sx * d, y: from.y + sy * d } })),
  fc
    .tuple(point, fc.integer({ min: -1000, max: 1000 }), fc.boolean())
    .map(([from, d, horizontal]) => ({ from, to: horizontal ? { x: from.x + d, y: from.y } : { x: from.x, y: from.y + d } })),
);

function expected(from: Point, to: Point): SwipeDirection {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? "right" : "left";
  return dy >= 0 ? "down" : "up";
}

describe("swipeDirection", () => {
  // Feature: swipe-night, Property 3: Swipe direction derivation
  // **Validates: Requirements 6.2**
  it("Feature: swipe-night, Property 3: horizontal exactly when |dx| >= |dy|, side chosen by the sign of the dominant delta", () => {
    fc.assert(
      fc.property(endpoints, ({ from, to }) => {
        const dx = to.x - from.x;
        const dy = to.y - from.y;
        const dir = swipeDirection(from, to);
        const horizontal = dir === "left" || dir === "right";
        expect(horizontal).toBe(Math.abs(dx) >= Math.abs(dy));
        expect(dir).toBe(expected(from, to));
      }),
      { numRuns: 300 },
    );
  });
});
