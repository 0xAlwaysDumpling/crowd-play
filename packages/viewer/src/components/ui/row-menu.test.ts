import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { nextRowIndex } from "./row-menu";

// RowMenu's roving focus is exercised through this pure helper because the root vitest
// config runs in the node environment: there is no DOM to mount the component in.
describe("nextRowIndex", () => {
  it("advances one row on ArrowDown", () => {
    expect(nextRowIndex("ArrowDown", 0, 4)).toBe(1);
    expect(nextRowIndex("ArrowDown", 2, 4)).toBe(3);
  });

  it("wraps to the first row when ArrowDown leaves the last row", () => {
    expect(nextRowIndex("ArrowDown", 3, 4)).toBe(0);
  });

  it("goes back one row on ArrowUp", () => {
    expect(nextRowIndex("ArrowUp", 3, 4)).toBe(2);
    expect(nextRowIndex("ArrowUp", 1, 4)).toBe(0);
  });

  it("wraps to the last row when ArrowUp leaves the first row", () => {
    expect(nextRowIndex("ArrowUp", 0, 4)).toBe(3);
  });

  it("jumps to the first row on Home", () => {
    expect(nextRowIndex("Home", 2, 4)).toBe(0);
    expect(nextRowIndex("Home", -1, 4)).toBe(0);
  });

  it("jumps to the last row on End", () => {
    expect(nextRowIndex("End", 1, 4)).toBe(3);
    expect(nextRowIndex("End", -1, 4)).toBe(3);
  });

  it("enters at the first row when focus is outside the group and ArrowDown is pressed", () => {
    expect(nextRowIndex("ArrowDown", -1, 4)).toBe(0);
  });

  it("enters at the last row when focus is outside the group and ArrowUp is pressed", () => {
    expect(nextRowIndex("ArrowUp", -1, 4)).toBe(3);
  });

  it("stays on the only row of a single-row group for every key", () => {
    for (const key of ["ArrowDown", "ArrowUp", "Home", "End"] as const) {
      expect(nextRowIndex(key, 0, 1)).toBe(0);
      expect(nextRowIndex(key, -1, 1)).toBe(0);
    }
  });

  it("always lands on a real row", () => {
    fc.assert(fc.property(
      fc.constantFrom("ArrowDown" as const, "ArrowUp" as const, "Home" as const, "End" as const),
      // current = -1 means focus sits outside the group, which is what rows.indexOf returns then.
      fc.integer({ min: 1, max: 50 }).chain(count => fc.tuple(fc.constant(count), fc.integer({ min: -1, max: count - 1 }))),
      (key, [count, current]) => {
        const next = nextRowIndex(key, current, count);
        return Number.isInteger(next) && next >= 0 && next < count;
      },
    ));
  });
});
