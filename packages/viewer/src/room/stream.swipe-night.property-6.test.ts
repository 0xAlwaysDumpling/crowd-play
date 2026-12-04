import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { actionLine } from "./stream";
import type { ActivityItem, ResultKind, SwipeDirection, ViewerProof } from "./types";
/**
 * Property 6 checks the swipe-night chat line built by the Viewer_Page. The Host's
 * renderer room/chatRows.ts swipeLine uses the same words, but it lives in another package
 * with its own path aliases, so this test covers the viewer only and pins the shared result
 * words literally.
 */
type ResultItem = Extract<ActivityItem, { kind: "result" }>;
const RESULT_WORD: Record<ResultKind, string> = { succeeded: "done", failed: "didn't work", uncertain: "not sure it worked" };

const direction = fc.constantFrom<SwipeDirection>("left", "right", "up", "down");
const result = fc.constantFrom<ResultKind>("succeeded", "failed", "uncertain");
/** Display names as the server records them: non-empty and trimmed. */
const name = fc
  .string({ minLength: 1, maxLength: 24 })
  .map((s) => s.trim())
  .filter((s) => s.length > 0);
/** The description should not matter once the swipe direction is known. */
const description = fc.oneof(
  fc.constant("Swipe from (10, 20) to (300, 20)"),
  fc.constant("Tap at (1, 2)"),
  fc.string({ maxLength: 20 }),
);

function item(n: string | null, mine: boolean, dir: SwipeDirection, res: ResultKind, desc: string): ResultItem {
  const proof: ViewerProof = { requestId: "r", description: desc, result: res, timestamp: 0, elapsedMs: 0, visibility: "result-only" };
  return { id: 1, at: 0, kind: "result", proof, mine, name: n, swipe: { direction: dir } };
}

describe("swipe-night chat wording", () => {
  it("Feature: swipe-night, Property 6: the line is \"<name> swiped <direction> · <result-word>\"", () => {
    /** **Validates: Requirements 6.3** */
    fc.assert(
      fc.property(name, fc.boolean(), direction, result, description, (n, mine, dir, res, desc) => {
        const line = actionLine(item(n, mine, dir, res, desc), "swipe-night");
        expect(line).toBe(`${n} swiped ${dir} · ${RESULT_WORD[res]}`);
        const parts = line.split(" · ");
        expect(parts[parts.length - 1]).toBe(RESULT_WORD[res]);
        expect(line.startsWith(`${n} swiped ${dir}`)).toBe(true);
      }),
      { numRuns: 200 },
    );
  });

  it("Feature: swipe-night, Property 6: a missing name reads You for my swipe, Someone otherwise", () => {
    /** **Validates: Requirements 6.3** */
    fc.assert(
      fc.property(fc.boolean(), direction, result, description, (mine, dir, res, desc) => {
        const line = actionLine(item(null, mine, dir, res, desc), "swipe-night");
        expect(line).toBe(`${mine ? "You" : "Someone"} swiped ${dir} · ${RESULT_WORD[res]}`);
      }),
      { numRuns: 100 },
    );
  });
});
