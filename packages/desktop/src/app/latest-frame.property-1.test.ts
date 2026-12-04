import { describe, expect, it } from "vitest";
import fc from "fast-check";
import type { Frame, FrameSource } from "@phone-harness/adapter-contract";
import { NO_LATEST_FRAME, latestOf, toLatestFrame } from "./controller.js";

/**
 * A FrameSource that delivers `syncCount` frames before subscribe returns and the rest on a
 * timer. Records live subscriptions so the test can check latestOf always unsubscribes.
 */
function fakeSource(frames: Frame[], syncCount: number, asyncDelayMs: number) {
  let live = 0;
  const source: FrameSource = {
    subscribe(onFrame) {
      live++;
      frames.slice(0, syncCount).forEach(onFrame);
      const timer = setTimeout(() => frames.slice(syncCount).forEach(onFrame), asyncDelayMs);
      return () => {
        clearTimeout(timer);
        live--;
      };
    },
  };
  return { source, live: () => live };
}

const frameArb: fc.Arbitrary<Frame> = fc.record({
  data: fc.uint8Array({ minLength: 1, maxLength: 16 }),
  timestamp: fc.integer({ min: 0, max: 2_000_000_000_000 }),
});

const caseArb = fc
  .array(frameArb, { maxLength: 12 })
  .chain((frames) =>
    fc.record({
      frames: fc.constant(frames),
      syncCount: fc.integer({ min: 0, max: frames.length }),
      asyncDelayMs: fc.integer({ min: 0, max: 3 }),
    }),
  );

describe("Feature: platform-redesign, Property 1: Latest-frame selection", () => {
  it("returns the max-timestamp frame, or the empty result without throwing when no frame arrives", async () => {
    await fc.assert(
      fc.asyncProperty(caseArb, async ({ frames, syncCount, asyncDelayMs }) => {
        const f = fakeSource(frames, syncCount, asyncDelayMs);
        // settleMs comfortably exceeds the async delivery delay, so every frame is delivered in time.
        const picked = await latestOf(f.source, { timeoutMs: 15, settleMs: 10 });
        const result = toLatestFrame(picked);
        expect(f.live()).toBe(0);

        if (frames.length === 0) {
          expect(picked).toBeNull();
          expect(result).toEqual(NO_LATEST_FRAME);
          return;
        }
        const maxTs = Math.max(...frames.map((fr) => fr.timestamp));
        expect(picked).not.toBeNull();
        expect(frames).toContain(picked);
        expect(picked!.timestamp).toBe(maxTs);
        expect(result.capturedAt).toBe(maxTs);
        expect(result.dataUrl).toBe(`data:image/jpeg;base64,${Buffer.from(picked!.data).toString("base64")}`);
      }),
      { numRuns: 100 },
    );
  }, 30_000);
});
