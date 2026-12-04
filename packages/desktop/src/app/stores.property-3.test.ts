import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import { DEFAULT_DESKTOP_SETTINGS, SettingsStore, sanitizeSettings } from "./stores.js";

const MIN = 5_000;
const MAX = 600_000;

/** Any number, biased towards the range edges plus non-finite values. */
const anyTurn = fc.oneof(
  fc.integer({ min: MIN, max: MAX }),
  fc.integer({ min: MIN - 2, max: MIN + 2 }),
  fc.integer({ min: MAX - 2, max: MAX + 2 }),
  fc.double({ min: -1e9, max: 1e9 }),
  fc.constantFrom(Number.NaN, Infinity, -Infinity, -0, 0, MIN - 0.5, MAX + 0.5),
);
const validPrevious = fc.integer({ min: MIN, max: MAX }).map((t) => ({ ...DEFAULT_DESKTOP_SETTINGS, turnDurationMs: t }));
const inRange = (t: number) => t >= MIN && t <= MAX;

describe("Feature: platform-redesign, Property 3: Turn-length range", () => {
  /** **Validates: Requirements 7.7, 7.8** */
  it("Feature: platform-redesign, Property 3: in-range turn lengths are accepted unchanged, others keep the previous valid value", () => {
    fc.assert(
      fc.property(anyTurn, validPrevious, (turn, previous) => {
        const s = sanitizeSettings({ ...previous, turnDurationMs: turn }, previous);
        expect(s.turnDurationMs).toBe(inRange(turn) ? turn : previous.turnDurationMs);
        expect(inRange(s.turnDurationMs)).toBe(true);
      }),
      { numRuns: 200 },
    );
  });

  const dirs: string[] = [];
  afterAll(async () => {
    await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
  });

  /** **Validates: Requirements 7.7, 7.8** */
  it("Feature: platform-redesign, Property 3: SettingsStore.update keeps the last valid turn length across a sequence of updates", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ph-p3-"));
    dirs.push(dir);
    await fc.assert(
      fc.asyncProperty(fc.array(anyTurn, { minLength: 1, maxLength: 8 }), async (turns) => {
        const store = new SettingsStore(join(dir, "settings.json"));
        let expected = store.get().turnDurationMs;
        for (const t of turns) {
          const s = await store.update({ turnDurationMs: t });
          if (inRange(t)) expected = t;
          expect(s.turnDurationMs).toBe(expected);
        }
      }),
      { numRuns: 100 },
    );
  });
});
