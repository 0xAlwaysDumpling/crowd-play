import { Readable } from "node:stream";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { FakeClock, FakeDeviceAdapter, type OwnerIdentity, systemClock } from "@phone-harness/adapter-contract";
import {
  AdmissionController,
  Coordinator,
  DEFAULT_SETTINGS,
  InMemoryMarkerStore,
  PolicyEngine,
  RoomHolds,
  type Settings,
} from "@phone-harness/core";
import { type ChatEntry, RoomServer, SUPPORTED_REACTIONS } from "./server.js";

/**
 * Property 14 drives the private router directly (no port), like chat.property-7.test.ts. One
 * joined Viewer sends one reaction (or a message of some other kind) per run; the clock moves past
 * the 1 s chat limit before each send so only validation decides the outcome. Whitelist matching
 * is exact: no trimming or Unicode normalisation, so " 🔥", "👏🏽" and "😱\uFE0F" are refused.
 */

const owner: OwnerIdentity = { kind: "room", id: "r1" };
let server: RoomServer | null = null;
afterEach(async () => {
  await server?.close();
  server = null;
});

async function setup(clock: FakeClock, onChat: (e: ChatEntry) => void) {
  const adapter = new FakeDeviceAdapter({
    clock: systemClock,
    commandOutcome: () => ({ confirmation: "confirmed", nextScreen: { fingerprint: "s1", uiSummary: "" } }),
  });
  const holds = new RoomHolds(adapter, owner, new InMemoryMarkerStore(), Date.now);
  await holds.acquire();
  const admission = new AdmissionController(systemClock, 30_000);
  const s: Settings = { ...DEFAULT_SETTINGS, chatMute: false };
  const ref: { rs?: RoomServer } = {};
  const coordinator = new Coordinator({
    adapter,
    room: owner,
    holds,
    policy: new PolicyEngine(adapter, owner, () => s),
    admission,
    proofs: { save: async () => {} },
    clock: systemClock,
    onEvent: (e) => ref.rs?.handleCoordinatorEvent(e),
  });
  const rs = new RoomServer({
    coordinator,
    admission,
    holds,
    frames: async () => null,
    settings: () => s,
    exposure: { reachabilityToken: () => "probe-token", endRoom: async () => null },
    clock,
    onChat,
  });
  ref.rs = rs;
  server = rs;
  return rs;
}

interface FakeRes {
  status: number;
  body: string;
  headersSent: boolean;
  writeHead(status: number): FakeRes;
  write(chunk: string): boolean;
  end(chunk?: string): void;
  on(): FakeRes;
}
function fakeRes(): FakeRes {
  const r: FakeRes = {
    status: 0,
    body: "",
    headersSent: false,
    writeHead(status) {
      r.status = status;
      r.headersSent = true;
      return r;
    },
    write(chunk) {
      r.body += chunk;
      return true;
    },
    end(chunk) {
      if (chunk) r.body += chunk;
    },
    on: () => r,
  };
  return r;
}
async function call(rs: RoomServer, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<FakeRes> {
  const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), {
    method,
    url: path,
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
  });
  const res = fakeRes();
  await (rs as unknown as { route(q: unknown, s: unknown): Promise<void> }).route(req, res);
  return res;
}
const pathOf = (link: string) => new URL(link).pathname;

const SUPPORTED: readonly string[] = SUPPORTED_REACTIONS;
const SKIN_TONES = ["\u{1F3FB}", "\u{1F3FC}", "\u{1F3FD}", "\u{1F3FE}", "\u{1F3FF}"];
const OTHER_EMOJI = ["❤️", "👍", "😀", "🎉", "🤣", "🙌", "😨", "🔥🔥", "😂😂", "🧯", "👏🏻👏", ""];
const PADDING = [" ", "\t", "\n", "\u00A0", "\u200B", "\uFE0F", "\uFE0E", "\u200D"];

/** Reaction values: the four, near misses built from them, other emoji, and arbitrary text. */
const reactionArb: fc.Arbitrary<string> = fc.oneof(
  fc.constantFrom(...SUPPORTED),
  fc.tuple(fc.constantFrom(...SUPPORTED), fc.constantFrom(...SKIN_TONES)).map(([e, t]) => e + t),
  fc
    .tuple(fc.constantFrom(...PADDING), fc.constantFrom(...SUPPORTED), fc.constantFrom(...PADDING), fc.nat({ max: 2 }))
    .map(([a, e, b, where]) => (where === 0 ? a + e : where === 1 ? e + b : a + e + b)),
  fc.tuple(fc.constantFrom(...SUPPORTED), fc.constantFrom(...SUPPORTED)).map(([a, b]) => a + b),
  fc.constantFrom(...SUPPORTED).map((e) => e.normalize("NFKD") + "\u0301"),
  fc.constantFrom(...OTHER_EMOJI),
  fc.string({ maxLength: 8 }),
  fc.string({ unit: "grapheme", maxLength: 3 }),
);

/** Any kind other than the two a Viewer may send, including non-strings and a missing kind. */
const otherKindArb: fc.Arbitrary<unknown> = fc.oneof(
  fc.constantFrom("notice", "Notice", "REACTION", "reaction ", " text", "Text", "", "system", "host"),
  fc.string({ maxLength: 12 }).filter((k) => k !== "text" && k !== "reaction"),
  fc.integer(),
  fc.boolean(),
  fc.constant(null),
  fc.constant(undefined),
  fc.array(fc.constantFrom("reaction", "text"), { maxLength: 2 }),
);

/** Message bodies; the whitelist decides only for kind "reaction", any other kind is refused. */
type Case = { kind: "reaction"; text: unknown } | { kind: "other"; body: Record<string, unknown> };
const caseArb: fc.Arbitrary<Case> = fc.oneof(
  { weight: 3, arbitrary: reactionArb.map((text): Case => ({ kind: "reaction", text })) },
  { weight: 1, arbitrary: fc.oneof(fc.integer(), fc.constant(null), fc.constant(undefined)).map((text): Case => ({ kind: "reaction", text })) },
  {
    weight: 2,
    arbitrary: fc
      .tuple(otherKindArb, fc.oneof(fc.constantFrom(...SUPPORTED), fc.string({ minLength: 1, maxLength: 20 })))
      .map(([kind, text]): Case => ({ kind: "other", body: kind === undefined ? { text } : { kind, text } })),
  },
);

describe("Feature: platform-redesign, Property 14: Reaction whitelist", () => {
  it(
    "Feature: platform-redesign, Property 14: a reaction is accepted when and only when its value is exactly one of 😂 👏 😱 🔥, and no other kind besides text is accepted",
    async () => {
      const clock = new FakeClock(1_000_000);
      const host: ChatEntry[] = [];
      const rs = await setup(clock, (e) => host.push(e));
      const base = pathOf(rs.startRoom("https://example.test"));
      const key: string = JSON.parse((await call(rs, "POST", `${base}/join`, { name: "Ana" })).body).viewerKey;
      const headers = { "x-viewer-key": key };

      await fc.assert(
        fc.asyncProperty(caseArb, async (c) => {
          clock.advance(1_000);
          const before = rs.chatEntries().length;
          const hostBefore = host.length;
          const body = c.kind === "reaction" ? (c.text === undefined ? { kind: "reaction" } : { kind: "reaction", text: c.text }) : c.body;
          const res = await call(rs, "POST", `${base}/chat`, body, headers);
          const accept = c.kind === "reaction" && typeof c.text === "string" && SUPPORTED.includes(c.text);
          if (accept) {
            expect(res.status).toBe(200);
            const entry = JSON.parse(res.body).entry as ChatEntry;
            expect(entry).toMatchObject({ kind: "reaction", text: c.text, name: "Ana" });
            expect(rs.chatEntries().at(-1)).toEqual(entry);
            expect(host.length).toBe(hostBefore + 1);
          } else {
            expect(res.status).toBe(400);
            expect(JSON.parse(res.body).entry).toBeUndefined();
            expect(rs.chatEntries()).toHaveLength(before);
            expect(host.length).toBe(hostBefore);
          }
        }),
        { numRuns: 300 },
      );

      // Both branches ran, and validation, not the rate limit, decided every outcome above.
      expect(rs.chatEntries().some((e) => e.kind === "reaction")).toBe(true);
      clock.advance(1_000);
      expect((await call(rs, "POST", `${base}/chat`, { kind: "text", text: "hi" }, headers)).status).toBe(200);
      await rs.endRoom();
    },
    60_000,
  );
});
