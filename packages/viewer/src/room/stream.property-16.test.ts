import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { mergeStream, type StreamEntry } from "./stream";
import type { ActivityItem, ChatEntry, ViewerProof } from "./types";
/**
 * Property 16 checks the pure merge behind the Viewer_Page chat stream. Times come from a small
 * range so that ties between and within the two sources are common.
 */
const time = fc.integer({ min: 0, max: 8 });

const chatEntry: fc.Arbitrary<ChatEntry> = fc.record({
  id: fc.nat({ max: 1000 }),
  name: fc.constantFrom("Leo", "Maya", "Me"),
  at: time,
  kind: fc.constantFrom("text", "reaction", "notice"),
  text: fc.string({ maxLength: 8 }),
});

const proof = (result: ViewerProof["result"]): ViewerProof => ({
  requestId: "r",
  description: "Tap at (1, 2)",
  result,
  timestamp: 0,
  elapsedMs: 0,
  visibility: "result-only",
});

/** Builds an action with the given id; its kind and time are arbitrary. */
const actionFor = (id: number): fc.Arbitrary<ActivityItem> =>
  fc.oneof(
    fc.record({ at: time, result: fc.constantFrom<ViewerProof["result"][]>("succeeded", "failed", "uncertain"), mine: fc.boolean() }).map(
      ({ at, result, mine }): ActivityItem => ({ id, at, kind: "result", proof: proof(result), mine, name: mine ? null : "Maya" }),
    ),
    fc.record({ at: time, kind: fc.constantFrom<("rejected" | "uncertain")[]>("rejected", "uncertain") }).map(({ at, kind }): ActivityItem => ({ id, at, kind, message: "m" })),
  );

/** Action ids are unique per page (useRoom counts them up); input order is arbitrary. */
const actions: fc.Arbitrary<ActivityItem[]> = fc
  .uniqueArray(fc.nat({ max: 1000 }), { maxLength: 20 })
  .chain((ids) => fc.tuple(...ids.map(actionFor)))
  .map((items) => [...items]);

const source = (e: StreamEntry): ChatEntry | ActivityItem => (e.type === "chat" ? e.entry : e.item);

describe("Feature: platform-redesign, Property 16: Time-ordered interleaving", () => {
  it("Feature: platform-redesign, Property 16: the chat stream is a time-ordered permutation of all chat and action entries", () => {
    // **Validates: Requirements 16.2**
    fc.assert(
      fc.property(fc.array(chatEntry, { maxLength: 20 }), actions, (chat, acts) => {
        const out = mergeStream(chat, acts);

        // No entry lost or duplicated: every input object appears exactly once.
        expect(out).toHaveLength(chat.length + acts.length);
        const seen = out.map(source);
        expect(new Set(seen).size).toBe(seen.length);
        for (const c of chat) expect(seen.filter((x) => x === c)).toHaveLength(1);
        for (const a of acts) expect(seen.filter((x) => x === a)).toHaveLength(1);
        for (const e of out) expect(e.at).toBe(source(e).at);

        // Non-decreasing by time.
        for (let i = 1; i < out.length; i++) expect(out[i]!.at).toBeGreaterThanOrEqual(out[i - 1]!.at);

        // Tie-break: on equal time chat comes first (in input order), then actions by id.
        const chatIndex = new Map(chat.map((c, i) => [c, i]));
        for (let i = 1; i < out.length; i++) {
          const prev = out[i - 1]!;
          const cur = out[i]!;
          if (prev.at !== cur.at) continue;
          expect(prev.type === "action" && cur.type === "chat").toBe(false);
          if (prev.type === "chat" && cur.type === "chat") expect(chatIndex.get(prev.entry)!).toBeLessThan(chatIndex.get(cur.entry)!);
          if (prev.type === "action" && cur.type === "action") expect(prev.item.id).toBeLessThan(cur.item.id);
        }
      }),
      { numRuns: 200 },
    );
  });
});
