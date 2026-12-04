import { randomBytes } from "node:crypto";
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
 * Property 7 drives the private router directly (no port), like server.test.ts. One server is
 * shared across runs: a live room with one joined Viewer whose event stream is open, plus a key
 * that was valid in an earlier, ended room. Each run sends one chat request without a valid key.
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
  let s: Settings = { ...DEFAULT_SETTINGS, chatMute: false };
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
  return { rs, setSettings: (patch: Partial<Settings>) => (s = { ...s, ...patch }) };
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
function sseEvents(body: string, name: string): unknown[] {
  return [...body.matchAll(new RegExp(`event: ${name}\\ndata: (.*)\\n\\n`, "g"))].map((m) => JSON.parse(m[1]!));
}
const pathOf = (link: string) => new URL(link).pathname;

const B64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** How the bad credential is built from the live Viewer's real key and an ended room's key. */
type BadKey =
  | { kind: "missing" }
  | { kind: "empty" }
  | { kind: "arbitrary"; value: string }
  | { kind: "unissued"; seed: number }
  | { kind: "mutated"; index: number; shift: number }
  | { kind: "truncated"; drop: number }
  | { kind: "extended"; extra: string }
  | { kind: "stale" };

const badKeyArb: fc.Arbitrary<BadKey> = fc.oneof(
  fc.constant({ kind: "missing" as const }),
  fc.constant({ kind: "empty" as const }),
  fc.string({ maxLength: 64 }).map((value) => ({ kind: "arbitrary" as const, value })),
  fc.nat().map((seed) => ({ kind: "unissued" as const, seed })),
  fc.record({ kind: fc.constant("mutated" as const), index: fc.nat({ max: 31 }), shift: fc.integer({ min: 1, max: 63 }) }),
  fc.record({ kind: fc.constant("truncated" as const), drop: fc.integer({ min: 1, max: 32 }) }),
  fc.record({
    kind: fc.constant("extended" as const),
    extra: fc.string({ unit: fc.constantFrom(...B64URL), minLength: 2, maxLength: 8 }),
  }),
  fc.constant({ kind: "stale" as const }),
);

/** A chat body that a valid Viewer could have posted, so only the key decides the outcome. */
const bodyArb = fc.oneof(
  fc.record({ kind: fc.constant("text"), text: fc.string({ minLength: 1, maxLength: 300 }) }),
  fc.record({ kind: fc.constant("reaction"), text: fc.constantFrom(...SUPPORTED_REACTIONS) }),
  fc.record({ kind: fc.constant("text"), text: fc.string(), name: fc.string() }),
);

describe("Feature: platform-redesign, Property 7: Chat authorization", () => {
  it(
    "Feature: platform-redesign, Property 7: any chat request lacking a valid Viewer_Key is rejected with 401 and posts no Chat_Message",
    async () => {
      const clock = new FakeClock(1_000_000);
      const host: ChatEntry[] = [];
      const { rs, setSettings } = await setup(clock, (e) => host.push(e));

      // A key that was valid in an earlier room, which has since ended.
      const oldBase = pathOf(rs.startRoom("https://example.test"));
      const staleKey: string = JSON.parse((await call(rs, "POST", `${oldBase}/join`, { name: "Old" })).body).viewerKey;
      await rs.endRoom();

      const base = pathOf(rs.startRoom("https://example.test"));
      const realKey: string = JSON.parse((await call(rs, "POST", `${base}/join`, { name: "Ana" })).body).viewerKey;
      expect(realKey).toMatch(/^[A-Za-z0-9_-]{32}$/);
      const es = await call(rs, "GET", `${base}/events?key=${encodeURIComponent(realKey)}`);
      expect(es.status).toBe(200);

      const keyFor = (b: BadKey): string | undefined => {
        switch (b.kind) {
          case "missing":
            return undefined;
          case "empty":
            return "";
          case "arbitrary":
            return b.value;
          case "unissued": {
            const k = randomBytes(24).toString("base64url");
            return k === realKey ? `${k}x` : k;
          }
          case "mutated": {
            // Every char of a 32-char key carries 6 full bits, so any other alphabet char changes the bytes.
            const c = B64URL[(B64URL.indexOf(realKey[b.index]!) + b.shift) % 64]!;
            return realKey.slice(0, b.index) + c + realKey.slice(b.index + 1);
          }
          case "truncated":
            return realKey.slice(0, 32 - b.drop);
          case "extended":
            return realKey + b.extra;
          case "stale":
            return staleKey;
        }
      };

      await fc.assert(
        fc.asyncProperty(badKeyArb, bodyArb, fc.boolean(), fc.nat({ max: 5_000 }), async (bad, body, muted, wait) => {
          clock.advance(wait);
          setSettings({ chatMute: muted });
          const key = keyFor(bad);
          const res = await call(rs, "POST", `${base}/chat`, body, key === undefined ? {} : { "x-viewer-key": key });
          expect(res.status).toBe(401);
          expect(JSON.parse(res.body).entry).toBeUndefined();
          expect(rs.chatEntries()).toEqual([]);
          expect(host).toEqual([]);
          expect(sseEvents(es.body, "chat")).toEqual([]);
        }),
        { numRuns: 200 },
      );

      // The gate is the key, not chat itself: the real Viewer can still post.
      setSettings({ chatMute: false });
      clock.advance(1_000);
      const ok = await call(rs, "POST", `${base}/chat`, { kind: "text", text: "hi" }, { "x-viewer-key": realKey });
      expect(ok.status).toBe(200);
      expect(rs.chatEntries()).toHaveLength(1);
      await rs.endRoom();
    },
    60_000,
  );
});
