import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { sanitizeSettings } from "./stores.js";

/** Any JSON-ish value a corrupted or hand-edited settings file could hold, booleans included. */
const anyValue = fc.oneof(fc.boolean(), fc.anything(), fc.constantFrom(0, 1, "true", "false", null, undefined, [], {}));
/** A flag is either absent from the stored object or present with any value. */
const flag = fc.option(anyValue, { nil: undefined, freq: 4 }).map((v) => ({ present: v !== undefined, v }));

describe("sanitizeSettings rule flags", () => {
  // Feature: platform-redesign, Property 2: Rule-flag sanitization defaults
  // **Validates: Requirements 7.2, 7.3, 7.4**
  it("Feature: platform-redesign, Property 2: screenshotPermission and chatMute keep stored booleans and default to false otherwise", () => {
    fc.assert(
      fc.property(flag, flag, fc.dictionary(fc.string(), fc.anything()), (shot, mute, extra) => {
        const raw: Record<string, unknown> = { ...extra };
        delete raw.screenshotPermission;
        delete raw.chatMute;
        if (shot.present) raw.screenshotPermission = shot.v;
        if (mute.present) raw.chatMute = mute.v;
        const s = sanitizeSettings(raw);
        for (const [key, f] of [["screenshotPermission", shot], ["chatMute", mute]] as const) {
          const out = s[key];
          expect(typeof out).toBe("boolean");
          expect(out).toBe(typeof f.v === "boolean" ? f.v : false);
        }
      }),
      { numRuns: 200 },
    );
  });
});
