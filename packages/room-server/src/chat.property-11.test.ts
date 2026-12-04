import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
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

const viewerDir = mkdtempSync(join(tmpdir(), "ph-p11-viewer-"));
writeFileSync(join(viewerDir, "index.html"), "<!doctype html><html><head></head><body></body></html>");
const room: OwnerIdentity = { kind: "room", id: "r1" };

// Drives the router directly, without binding a port.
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
/** All SSE events of a stream body, in order. */
const sseEvents = (body: string): { event: string; data: unknown }[] =>
  [...body.matchAll(/event: ([a-z-]+)\ndata: (.*)\n\n/g)].map((m) => ({ event: m[1]!, data: JSON.parse(m[2]!) }));
const sseChat = (body: string): unknown[] => sseEvents(body).filter((e) => e.event === "chat").map((e) => e.data);

async function liveRoom() {
  let n = 0;
  const adapter = new FakeDeviceAdapter({
    clock: systemClock,
    commandOutcome: () => ({ confirmation: "confirmed", nextScreen: { fingerprint: `s${++n}`, uiSummary: "" } }),
  });
  const holds = new RoomHolds(adapter, room, new InMemoryMarkerStore(), Date.now);
  await holds.acquire();
  const admission = new AdmissionController(systemClock, 30_000);
  const s: Settings = { ...DEFAULT_SETTINGS, chatMute: false };
  const clock = new FakeClock(1_000_000);
  const host: ChatEntry[] = [];
  const ref: { rs?: RoomServer } = {};
  const coordinator = new Coordinator({
    adapter,
    room,
    holds,
    policy: new PolicyEngine(adapter, room, () => s),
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
    exposure: { reachabilityToken: () => "t", endRoom: async () => null },
    clock,
    onChat: (e) => host.push(e),
    viewerDir,
  });
  ref.rs = rs;
  const base = new URL(rs.startRoom("https://example.test")).pathname;
  return { rs, clock, host, base };
}

const bodyArb = fc.oneof(
  fc
    .string({ minLength: 1, maxLength: 60 })
    .filter((t) => t.trim().length > 0)
    .map((text) => ({ kind: "text" as const, text })),
  fc.constantFrom(...SUPPORTED_REACTIONS).map((text) => ({ kind: "reaction" as const, text })),
);
type Body = { kind: "text" | "reaction"; text: string };
type Op =
  | { op: "join" }
  | { op: "reconnect"; viewer: number }
  | { op: "send"; viewer: number; body: Body }
  // Several sends from one Viewer, so the history can pass the retained window.
  | { op: "burst"; viewer: number; count: number; body: Body };
const MAX_VIEWERS = 6;
// Viewer indexes are taken modulo the joined count at run time.
const opArb: fc.Arbitrary<Op> = fc.oneof(
  { arbitrary: fc.constant({ op: "join" as const }), weight: 2 },
  { arbitrary: fc.nat(MAX_VIEWERS - 1).map((viewer) => ({ op: "reconnect" as const, viewer })), weight: 2 },
  { arbitrary: fc.record({ op: fc.constant("send" as const), viewer: fc.nat(MAX_VIEWERS - 1), body: bodyArb }), weight: 5 },
  {
    arbitrary: fc.record({
      op: fc.constant("burst" as const),
      viewer: fc.nat(MAX_VIEWERS - 1),
      count: fc.integer({ min: 1, max: 120 }),
      body: bodyArb,
    }),
    weight: 2,
  },
);

/** One open Event_Stream and what it must have received. */
interface Stream {
  res: FakeRes;
  replay: ChatEntry[];
  live: ChatEntry[];
}

describe("Feature: platform-redesign, Property 11: Chat round-trip and replay", () => {
  /** **Validates: Requirements 15.6, 15.8** */
  it("Feature: platform-redesign, Property 11: connected Viewers get every accepted Chat_Message live, and new Event_Streams replay the stored window oldest first", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(opArb, { minLength: 1, maxLength: 25 }), async (ops) => {
        const { rs, clock, host, base } = await liveRoom();
        const viewers: { name: string; key: string; current: Stream }[] = [];
        const streams: Stream[] = [];
        const accepted: ChatEntry[] = [];
        const connect = async (key: string): Promise<Stream> => {
          const replay = rs.chatEntries();
          // The stored window is the last ≤100 accepted messages, oldest first.
          expect(replay).toEqual(accepted.slice(-CHAT_HISTORY_LIMIT));
          const res = await call(rs, "GET", `${base}/events?key=${encodeURIComponent(key)}`);
          expect(res.status).toBe(200);
          const s: Stream = { res, replay, live: [] };
          streams.push(s);
          return s;
        };
        const send = async (vi: number, body: Body) => {
          const v = viewers[vi]!;
          clock.advance(1000); // stay clear of the per-Viewer rate limit
          const res = await call(rs, "POST", `${base}/chat`, body, { "x-viewer-key": v.key });
          expect(res.status).toBe(200);
          const text = body.kind === "text" ? body.text.trim() : body.text;
          const entry: ChatEntry = { id: accepted.length + 1, name: v.name, kind: body.kind, text, at: clock.now() };
          expect(JSON.parse(res.body).entry).toEqual(entry);
          accepted.push(entry);
          for (const x of viewers) x.current.live.push(entry);
        };
        try {
          for (const o of ops) {
            if (o.op === "join") {
              if (viewers.length >= MAX_VIEWERS) continue;
              const name = `V${viewers.length}`;
              const res = await call(rs, "POST", `${base}/join`, { name });
              expect(res.status).toBe(200);
              const { viewerKey } = JSON.parse(res.body) as { viewerKey: string };
              viewers.push({ name, key: viewerKey, current: await connect(viewerKey) });
              continue;
            }
            if (viewers.length === 0) continue;
            const vi = o.viewer % viewers.length;
            if (o.op === "reconnect") viewers[vi]!.current = await connect(viewers[vi]!.key);
            else if (o.op === "send") await send(vi, o.body);
            else for (let i = 0; i < o.count; i++) await send(vi, o.body);
          }
          expect(host).toEqual(accepted);
          expect(rs.chatEntries()).toEqual(accepted.slice(-CHAT_HISTORY_LIMIT));
          for (const s of streams) {
            const events = sseEvents(s.res.body);
            // Opening order: state, rules, then the stored Chat_Messages oldest first.
            expect(events.slice(0, 2).map((e) => e.event)).toEqual(["state", "rules"]);
            expect(events.slice(2, 2 + s.replay.length)).toEqual(s.replay.map((data) => ({ event: "chat", data })));
            // Everything after the replay is live chat accepted while this stream was current.
            expect(sseChat(s.res.body)).toEqual([...s.replay, ...s.live]);
          }
        } finally {
          await rs.endRoom();
        }
      }),
      { numRuns: 100 },
    );
  });
});
