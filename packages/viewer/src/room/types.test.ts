import { describe, expect, it } from "vitest";
import { DEFAULT_REACTIONS, REACTIONS, SWIPE_NIGHT_REACTIONS, normalizeTheme, reactionsFor } from "./types";

describe("normalizeTheme (swipe-night Requirement 2.7)", () => {
  it("keeps swipe-night", () => {
    expect(normalizeTheme("swipe-night")).toBe("swipe-night");
  });

  it.each([["default"], [undefined], [null], [""], ["Swipe-Night"], ["dating"], [42], [{}]])(
    "maps %j to default",
    (v) => {
      expect(normalizeTheme(v)).toBe("default");
    },
  );
});

describe("reaction sets (swipe-night Requirement 3.4)", () => {
  it("default theme shows the existing reactions", () => {
    expect([...reactionsFor("default")]).toEqual(["😂", "👏", "😱", "🔥"]);
    expect(REACTIONS).toBe(DEFAULT_REACTIONS);
  });

  it("swipe-night shows the dating set, heart in emoji form to match the server", () => {
    expect([...reactionsFor("swipe-night")]).toEqual(["\u2764\uFE0F", "🚩", "😂", "🙈"]);
    expect(reactionsFor("swipe-night")).toBe(SWIPE_NIGHT_REACTIONS);
  });
});
