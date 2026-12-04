import { describe, expect, it } from "vitest";
import { INITIAL_SHOTS, shotFileName, shotsReducer } from "./shots";

describe("shotsReducer", () => {
  it("adds shots newest first and points the notice at the new one", () => {
    let s = shotsReducer(INITIAL_SHOTS, { type: "add", at: 1000, url: "blob:a" });
    s = shotsReducer(s, { type: "add", at: 2000, url: "blob:b" });
    expect(s.shots.map((x) => [x.id, x.url])).toEqual([[2, "blob:b"], [1, "blob:a"]]);
    expect(s.noticeId).toBe(2);
  });

  it("dismisses the notice but keeps the shot", () => {
    const s = shotsReducer(INITIAL_SHOTS, { type: "add", at: 1000, url: "blob:a" });
    const d = shotsReducer(s, { type: "dismiss" });
    expect(d.noticeId).toBeNull();
    expect(d.shots).toHaveLength(1);
    expect(shotsReducer(d, { type: "dismiss" })).toBe(d);
  });
});

describe("shotFileName", () => {
  it("names the file from the local capture time", () => {
    expect(shotFileName(new Date(2026, 11, 4, 9, 42, 7).getTime())).toBe("phone-2026-12-04-09-42-07.png");
  });
});
