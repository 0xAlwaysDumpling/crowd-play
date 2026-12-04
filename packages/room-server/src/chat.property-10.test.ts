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

const viewerDir = mkdtempSync(join(tmpdir(), "ph-p10-viewer-"));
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

/** A live room on a FakeClock with joined viewers, Host feed capture, and a live settings setter. */
async function mutableRoom(viewerNames: string[], initialMute: boolean) {
  let n = 0;
  const adapter = new FakeDeviceAdapter({
    clock: systemClock,
    commandOutcome: () => ({ confirmation: "confirmed", nextScreen: { fingerprint: `s${++n}`, uiSummary: "" } }),
  });
  const holds = new RoomHolds(adapter, room, new InMemoryMarkerStore(), Date.now);
  await holds.acquire();
  const admission = new AdmissionController(systemClock, 30_000);
  let s: Settings = { ...DEFAULT_SETTINGS, chatMute: initialMute };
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
  const viewers = [];
  for (const name of viewerNames) {
    const { viewerKey } = JSON.parse((await call(rs, "POST", `${base}/join`, { name })).body) as { viewerKey: string };
    const es = await call(rs, "GET", `${base}/events?key=${encodeURIComponent(viewerKey)}`);
    const send = (body: unknown) => call(rs, "POST", `${base}/chat`, body, { "x-viewer-key": viewerKey });
    viewers.push({ name, es, send });
  }
  const setMute = (chatMute: boolean) => {
    s = { ...s, chatMute };
  };
  return { rs, clock, host, viewers, setMute };
}

const validBody = fc.oneof(
  fc
    .string({ minLength: 1, maxLength: 300 })
    .filter((t) => t.trim().length > 0)
    .map((text) => ({ kind: "text" as const, text })),
  fc.constantFrom(...SUPPORTED_REACTIONS).map((text) => ({ kind: "reaction" as const, text })),
);
type Op = { op: "mute"; on: boolean } | { op: "send"; viewer: number; body: { kind: "text" | "reaction"; text: string }; waitMs: number };
const opArb = (viewerCount: number): fc.Arbitrary<Op> =>
  fc.oneof(
    fc.boolean().map((on) => ({ op: "mute" as const, on })),
    fc.record({
      op: fc.constant("send" as const),
      viewer: fc.integer({ min: 0, max: viewerCount - 1 }),
      body: validBody,
      // Muted sends may arrive inside the 1 s window: mute is checked before the rate limit.
      waitMs: fc.integer({ min: 0, max: 2000 }),
    }),
  );
const scenario = fc
  .integer({ min: 1, max: 3 })
  .chain((viewerCount) => fc.tuple(fc.constant(viewerCount), fc.boolean(), fc.array(opArb(viewerCount), { minLength: 1, maxLength: 30 })));

describe("Feature: platform-redesign, Property 10: Chat mute", () => {
  /** **Validates: Requirements 15.5** */
  it("Feature: platform-redesign, Property 10: valid chat sends while Chat_Mute is on are rejected as chat-muted and broadcast nothing", async () => {
    await fc.assert(
      fc.asyncProperty(scenario, async ([viewerCount, initialMute, ops]) => {
        const names = ["Ana", "Bo", "Cy"].slice(0, viewerCount);
        const { rs, clock, host, viewers, setMute } = await mutableRoom(names, initialMute);
        let muted = initialMute;
        // Last accepted send time per viewer; drives when an unmuted send must wait.
        const lastAccepted = new Map<number, number>();
        const expected: ChatEntry[] = [];
        try {
          for (const o of ops) {
            if (o.op === "mute") {
              muted = o.on;
              setMute(o.on);
              continue;
            }
            const v = viewers[o.viewer]!;
            if (muted) {
              clock.advance(o.waitMs);
              const before = { stored: rs.chatEntries(), host: host.length, sse: viewers.map((x) => x.es.body) };
              const res = await v.send(o.body);
              expect(res.status).toBe(403);
              expect(JSON.parse(res.body).error).toBe("chat-muted");
              expect(rs.chatEntries()).toEqual(before.stored);
              expect(host).toHaveLength(before.host);
              expect(viewers.map((x) => x.es.body)).toEqual(before.sse);
            } else {
              // Keep unmuted sends out of the 1 s per-viewer window so they are otherwise valid.
              const last = lastAccepted.get(o.viewer);
              if (last !== undefined && clock.now() - last < 1000) clock.advance(1000 - (clock.now() - last));
              const res = await v.send(o.body);
              expect(res.status).toBe(200);
              const text = o.body.kind === "text" ? o.body.text.trim() : o.body.text;
              const entry: ChatEntry = { id: expected.length + 1, name: v.name, kind: o.body.kind, text, at: clock.now() };
              expect(JSON.parse(res.body).entry).toEqual(entry);
              expected.push(entry);
              lastAccepted.set(o.viewer, clock.now());
            }
          }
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
