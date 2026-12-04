import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { DEFAULT_DESKTOP_SETTINGS, sanitizeSettings } from "./stores.js";
/** Strings that look close to the valid theme, so near-misses are exercised often. */
const nearMiss = fc.constantFrom("Swipe-Night", "swipe-night ", " swipe-night", "swipenight", "swipe_night", "SWIPE-NIGHT", "default", "");
/** The roomTheme slot is absent, exactly "swipe-night", or any other value. */
const slot = fc.oneof(
  fc.constant({ present: false as const, v: undefined as unknown }),
  fc.constant({ present: true as const, v: "swipe-night" as unknown }),
  fc.oneof(nearMiss, fc.string(), fc.anything()).map((v) => ({ present: true as const, v: v as unknown })),
);
describe("sanitizeSettings roomTheme", () => {
  // Feature: swipe-night, Property 1: Room theme sanitization fallback
  // **Validates: Requirements 2.1, 2.2**
  it("Feature: swipe-night, Property 1: roomTheme is swipe-night iff the input is exactly \"swipe-night\", default otherwise", () => {
    fc.assert(
      fc.property(slot, fc.dictionary(fc.string(), fc.anything()), fc.constantFrom("default", "swipe-night"), (s, extra, prevTheme) => {
        const raw: Record<string, unknown> = { ...extra };
        delete raw.roomTheme;
        if (s.present) raw.roomTheme = s.v;
        const previous = { ...DEFAULT_DESKTOP_SETTINGS, roomTheme: prevTheme } as typeof DEFAULT_DESKTOP_SETTINGS;
        const out = sanitizeSettings(raw, previous).roomTheme;
        expect(out).toBe(s.present && s.v === "swipe-night" ? "swipe-night" : "default");
      }),
      { numRuns: 300 },
    );
  });
});
