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
import { type ChatEntry, RoomServer, SUPPORTED_REACTIONS } from "./server.js";

const viewerDir = mkdtempSync(join(tmpdir(), "ph-p13-viewer-"));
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
const sseChat = (body: string): unknown[] =>
  [...body.matchAll(/event: chat\ndata: (.*)\n\n/g)].map((m) => JSON.parse(m[1]!));

/** A live room on a FakeClock with chat on and screenshots allowed. */
async function liveRoom() {
  let n = 0;
  const adapter = new FakeDeviceAdapter({
    clock: systemClock,
    commandOutcome: () => ({ confirmation: "confirmed", nextScreen: { fingerprint: `s${++n}`, uiSummary: "" } }),
  });
  const holds = new RoomHolds(adapter, room, new InMemoryMarkerStore(), Date.now);
  await holds.acquire();
  const admission = new AdmissionController(systemClock, 30_000);
  const s: Settings = { ...DEFAULT_SETTINGS, chatMute: false, screenshotPermission: true };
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

/** Display names may only hold letters, digits, space, `_`, `.` and `-`, 1 to 32 UTF-16 units. */
const WELL_FORMED_NAME = /^[\p{L}\p{N} _.-]{1,32}$/u;

// Join names: arbitrary unicode, spoofs of other roles, markup, bidi controls, and non-strings.
const spoofy = fc.constantFrom("Host", "host", "System", "<b>Ana</b>", "Ana\u202Egnp", "  ", "", "Ana\u0000", "𝐀𝐧𝐚", "Zoë", "李雷", "a".repeat(40), `${"a".repeat(31)}𝐀𝐧𝐚`);
const joinName: fc.Arbitrary<unknown> = fc.oneof(
  fc.string({ unit: "binary", maxLength: 40 }),
  fc.string({ maxLength: 40 }),
  spoofy,
  fc.constant(undefined),
  fc.oneof(fc.integer(), fc.constant(null), fc.array(fc.string(), { maxLength: 2 })),
);
// Body-supplied names a sender might try to impersonate with.
const bodyName = (others: string[]): fc.Arbitrary<unknown> =>
  fc.oneof(fc.string({ unit: "binary", maxLength: 20 }), spoofy, fc.constantFrom(...others), fc.constant(undefined), fc.integer());

const chatBody = fc.oneof(
  fc
    .string({ minLength: 1, maxLength: 100 })
    .filter((t) => t.trim().length > 0)
    .map((text) => ({ kind: "text" as const, text })),
  fc.constantFrom(...SUPPORTED_REACTIONS).map((text) => ({ kind: "reaction" as const, text })),
);
type Op = { op: "chat"; viewer: number; body: { kind: "text" | "reaction"; text: string }; name: unknown } | { op: "shot"; viewer: number; name: unknown };

const scenario = fc.array(joinName, { minLength: 1, maxLength: 3 }).chain((names) => {
  const others = ["Host", ...names.filter((x): x is string => typeof x === "string" && x.length > 0)];
  const viewer = fc.integer({ min: 0, max: names.length - 1 });
  const op: fc.Arbitrary<Op> = fc.oneof(
    fc.record({ op: fc.constant("chat" as const), viewer, body: chatBody, name: bodyName(others) }),
    fc.record({ op: fc.constant("shot" as const), viewer, name: bodyName(others) }),
  );
  return fc.tuple(fc.constant(names), fc.array(op, { minLength: 1, maxLength: 12 }));
});

describe("Feature: platform-redesign, Property 13: Sender-name attribution", () => {
  /** **Validates: Requirements 15.10** */
  it("Feature: platform-redesign, Property 13: a Chat_Message's sender name is the name recorded for the Viewer_Key, never the body-supplied name", async () => {
    await fc.assert(
      fc.asyncProperty(scenario, async ([names, ops]) => {
        const { rs, clock, host, base } = await liveRoom();
        try {
          const viewers = [];
          for (const name of names) {
            const join = await call(rs, "POST", `${base}/join`, name === undefined ? {} : { name });
            expect(join.status).toBe(200);
            const { viewerId, viewerKey } = JSON.parse(join.body) as { viewerId: string; viewerKey: string };
            const recorded = rs.viewerName(viewerId);
            // The recorded name is the sanitized join name: always present and well formed.
            expect(recorded).not.toBeNull();
            expect(recorded!).toMatch(WELL_FORMED_NAME);
            const es = await call(rs, "GET", `${base}/events?key=${encodeURIComponent(viewerKey)}`);
            viewers.push({ recorded: recorded!, viewerKey, es });
          }
          const expected: ChatEntry[] = [];
          for (const o of ops) {
            // Stay outside the 1 s per-Viewer windows so every send is otherwise valid.
            clock.advance(1000);
            const v = viewers[o.viewer]!;
            const extra = o.name === undefined ? {} : { name: o.name };
            const res =
              o.op === "chat"
                ? await call(rs, "POST", `${base}/chat`, { ...o.body, ...extra }, { "x-viewer-key": v.viewerKey })
                : await call(rs, "POST", `${base}/shot-saved`, extra, { "x-viewer-key": v.viewerKey });
            expect(res.status).toBe(200);
            const entry = JSON.parse(res.body).entry as ChatEntry;
            expect(entry.name).toBe(v.recorded);
            if (o.op === "shot") expect(entry.text).toBe(`${v.recorded} saved a screenshot`);
            expected.push(entry);
          }
          // Every copy of each entry (stored, Host feed, each Viewer's stream) carries the recorded name.
          expect(rs.chatEntries()).toEqual(expected);
          expect(host).toEqual(expected);
          for (const x of viewers) expect(sseChat(x.es.body)).toEqual(expected);
        } finally {
          await rs.endRoom();
        }
      }),
      { numRuns: 100 },
    );
  });
});
