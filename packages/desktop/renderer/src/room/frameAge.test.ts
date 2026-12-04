import { describe, expect, it } from "vitest";
import { FRAME_STALE_MS, frameAge } from "./frameAge";

// Req 6.7: the frame age shows as a warning only when the newest frame is older than 5 s.
describe("frameAge", () => {
  const now = 1_700_000_000_000;

  it("formats recent ages and keeps them out of the warning state", () => {
    expect(frameAge(now, now)).toEqual({ text: "updated just now", stale: false });
    expect(frameAge(now - 300, now)).toEqual({ text: "updated just now", stale: false });
    expect(frameAge(now - 999, now)).toEqual({ text: "updated just now", stale: false });
    expect(frameAge(now - 1000, now)).toEqual({ text: "updated 1 s ago", stale: false });
    expect(frameAge(now - 1200, now)).toEqual({ text: "updated 1 s ago", stale: false });
  });

  it("uses 5000 ms as the stale threshold", () => {
    expect(FRAME_STALE_MS).toBe(5000);
  });

  it("warns only when the frame is older than 5 s", () => {
    expect(frameAge(now - 4999, now)).toEqual({ text: "updated 4 s ago", stale: false });
    expect(frameAge(now - 5000, now)).toEqual({ text: "updated 5 s ago", stale: false });
    expect(frameAge(now - 5001, now)).toEqual({ text: "updated 5 s ago", stale: true });
    expect(frameAge(now - 30_000, now)).toEqual({ text: "updated 30 s ago", stale: true });
  });

  it("switches to minutes at 60 s and to hours at 60 min", () => {
    expect(frameAge(now - 59_999, now)).toEqual({ text: "updated 59 s ago", stale: true });
    expect(frameAge(now - 60_000, now)).toEqual({ text: "updated 1 min ago", stale: true });
    expect(frameAge(now - 125_000, now)).toEqual({ text: "updated 2 min ago", stale: true });
    expect(frameAge(now - 3_599_999, now)).toEqual({ text: "updated 59 min ago", stale: true });
    expect(frameAge(now - 3_600_000, now)).toEqual({ text: "updated 1 h ago", stale: true });
    expect(frameAge(now - 3 * 3_600_000 - 59 * 60_000, now)).toEqual({ text: "updated 3 h ago", stale: true });
  });

  it("shows no warning when there is no frame", () => {
    expect(frameAge(null, now)).toEqual({ text: "no frame yet", stale: false });
    expect(frameAge(Number.NaN, now)).toEqual({ text: "no frame yet", stale: false });
  });

  it("treats a capture time in the future as age 0", () => {
    expect(frameAge(now + 1, now)).toEqual({ text: "updated just now", stale: false });
    expect(frameAge(now + 2000, now)).toEqual({ text: "updated just now", stale: false });
    expect(frameAge(now + 60_000, now)).toEqual({ text: "updated just now", stale: false });
  });
});
