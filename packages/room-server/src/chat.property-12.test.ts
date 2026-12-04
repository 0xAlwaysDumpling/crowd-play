import { createRequire, syncBuiltinESMExports } from "node:module";
import { Readable } from "node:stream";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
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
import { CHAT_HISTORY_LIMIT, type ChatEntry, RoomServer, SUPPORTED_REACTIONS } from "./server.js";

/**
 * Property 12 drives the private router directly (no port), like chat.property-7.test.ts. One
 * server is shared across runs; each run starts a fresh room, joins two Viewers and sends N
 * Chat_Messages (text, reactions and screenshot notices), mixed with sends the server must refuse.
 */

const owner: OwnerIdentity = { kind: "room", id: "r1" };
let server: RoomServer | null = null;
afterEach(async () => {
  vi.restoreAllMocks();
  syncBuiltinESMExports();
  await server?.close();
  server = null;
});

async function setup(clock: FakeClock) {
  const adapter = new FakeDeviceAdapter({
    clock: systemClock,
    commandOutcome: () => ({ confirmation: "confirmed", nextScreen: { fingerprint: "s1", uiSummary: "" } }),
  });
  const holds = new RoomHolds(adapter, owner, new InMemoryMarkerStore(), Date.now);
  await holds.acquire();
  const admission = new AdmissionController(systemClock, 30_000);
  const s: Settings = { ...DEFAULT_SETTINGS, chatMute: false, screenshotPermission: true };
  const proofSaves: unknown[] = [];
  const ref: { rs?: RoomServer } = {};
  const coordinator = new Coordinator({
    adapter,
    room: owner,
    holds,
    policy: new PolicyEngine(adapter, owner, () => s),
    admission,
    proofs: { save: async (p: unknown) => void proofSaves.push(p) },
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
  });
  ref.rs = rs;
  server = rs;
  return { rs, proofSaves };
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

/** Spies on every node:fs write entry point (pass-through), including the ESM named bindings. */
function spyOnFsWrites() {
  const require = createRequire(import.meta.url);
  const fs = require("node:fs") as typeof import("node:fs");
  const fsp = require("node:fs/promises") as typeof import("node:fs/promises");
  const spies = [
    ...(["writeFile", "writeFileSync", "appendFile", "appendFileSync", "createWriteStream", "write", "writeSync"] as const).map((k) =>
      vi.spyOn(fs, k),
    ),
    ...(["writeFile", "appendFile"] as const).map((k) => vi.spyOn(fs.promises, k)),
    ...(["writeFile", "appendFile"] as const).map((k) => vi.spyOn(fsp, k)),
  ];
  syncBuiltinESMExports();
  return spies;
}

/** One send. `burst` repeats it at once from the same Viewer, which the rate limit must refuse. */
type Op =
  | { kind: "text"; who: 0 | 1; text: string; burst: boolean }
  | { kind: "reaction"; who: 0 | 1; text: string; burst: boolean }
  | { kind: "notice"; who: 0 | 1; burst: boolean }
  | { kind: "invalid"; who: 0 | 1; text: string };

const who = fc.constantFrom(0 as const, 1 as const);
const opArb: fc.Arbitrary<Op> = fc.oneof(
  { weight: 5, arbitrary: fc.record({ kind: fc.constant("text" as const), who, text: fc.string({ minLength: 1, maxLength: 40 }).map((t) => `m${t}`), burst: fc.boolean() }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant("reaction" as const), who, text: fc.constantFrom(...SUPPORTED_REACTIONS), burst: fc.boolean() }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant("notice" as const), who, burst: fc.boolean() }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("invalid" as const), who, text: fc.constantFrom("", "   ", "x".repeat(301)) }) },
);

// Mostly small runs, with enough long ones to overflow the 100-entry buffer well past its limit.
const opsArb = fc.oneof(
  { weight: 3, arbitrary: fc.array(opArb, { maxLength: 30 }) },
  { weight: 2, arbitrary: fc.array(opArb, { minLength: 90, maxLength: 120 }) },
  { weight: 2, arbitrary: fc.array(opArb, { minLength: 150, maxLength: 250 }) },
);

describe("Feature: platform-redesign, Property 12: Chat ring buffer", () => {
  it(
    "Feature: platform-redesign, Property 12: after N accepted Chat_Messages the room keeps exactly the last min(N, 100) in send order and writes none to disk",
    async () => {
      expect(CHAT_HISTORY_LIMIT).toBe(100);
      const clock = new FakeClock(1_000_000);
      const { rs, proofSaves } = await setup(clock);
      const names = ["Ana", "Bo"];

      await fc.assert(
        fc.asyncProperty(opsArb, async (ops) => {
          await rs.endRoom();
          const base = pathOf(rs.startRoom("https://example.test"));
          const keys: string[] = [];
          for (const name of names) {
            const j = await call(rs, "POST", `${base}/join`, { name });
            expect(j.status).toBe(200);
            keys.push(JSON.parse(j.body).viewerKey);
          }
          expect(rs.chatEntries()).toEqual([]);

          const spies = spyOnFsWrites();
          const saves = proofSaves.length;
          const accepted: ChatEntry[] = [];
          try {
            for (const op of ops) {
              clock.advance(1_000); // past the per-Viewer chat and notice intervals
              const h = { "x-viewer-key": keys[op.who]! };
              const send = () =>
                op.kind === "notice"
                  ? call(rs, "POST", `${base}/shot-saved`, undefined, h)
                  : call(rs, "POST", `${base}/chat`, { kind: op.kind === "reaction" ? "reaction" : "text", text: op.text }, h);
              const res = await send();
              if (op.kind === "invalid") {
                expect(res.status).toBe(400);
                continue;
              }
              expect(res.status).toBe(200);
              const entry = JSON.parse(res.body).entry as ChatEntry;
              expect(entry.name).toBe(names[op.who]);
              expect(entry.kind).toBe(op.kind);
              accepted.push(entry);
              if (op.burst) expect((await send()).status).toBe(429);
            }

            const kept = rs.chatEntries();
            expect(kept).toEqual(accepted.slice(-CHAT_HISTORY_LIMIT));
            expect(kept).toHaveLength(Math.min(accepted.length, CHAT_HISTORY_LIMIT));
            for (let i = 1; i < kept.length; i++) expect(kept[i]!.id).toBeGreaterThan(kept[i - 1]!.id);
            // chatEntries() is a copy: changing it leaves the stored buffer alone.
            kept.pop();
            expect(rs.chatEntries()).toHaveLength(Math.min(accepted.length, CHAT_HISTORY_LIMIT));

            for (const s of spies) expect(s).not.toHaveBeenCalled();
            expect(proofSaves.length).toBe(saves);
          } finally {
            for (const s of spies) s.mockRestore();
            syncBuiltinESMExports();
          }
        }),
        { numRuns: 100 },
      );
      await rs.endRoom();
    },
    120_000,
  );
});
