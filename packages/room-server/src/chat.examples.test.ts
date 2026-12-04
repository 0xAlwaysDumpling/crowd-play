import { Readable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { FakeClock, FakeDeviceAdapter, type Frame, type FrameSource, type OwnerIdentity, systemClock } from "@phone-harness/adapter-contract";
import {
  AdmissionController,
  Coordinator,
  DEFAULT_SETTINGS,
  InMemoryMarkerStore,
  PolicyEngine,
  RoomHolds,
  type Settings,
} from "@phone-harness/core";
import { type ChatEntry, RoomServer } from "./server.js";

/**
 * Example tests for `/shot-saved`, room-end chat discard and the "current screen only" route
 * guarantee (Requirements 14.3, 14.5, 14.7, 15.9). Like chat.property-7.test.ts these drive the
 * private router directly and never bind a port.
 */

const owner: OwnerIdentity = { kind: "room", id: "r1" };
let server: RoomServer | null = null;
afterEach(async () => {
  await server?.close();
  server = null;
});

/** A frame source the test pushes frames into. */
class PushFrames implements FrameSource {
  private readonly listeners = new Set<(f: Frame) => void>();
  subscribe(onFrame: (f: Frame) => void): () => void {
    this.listeners.add(onFrame);
    return () => this.listeners.delete(onFrame);
  }
  push(f: Frame): void {
    for (const l of this.listeners) l(f);
  }
  get subscribers(): number {
    return this.listeners.size;
  }
}

async function setup(settings: Partial<Settings> = {}) {
  const clock = new FakeClock(1_000_000);
  const adapter = new FakeDeviceAdapter({
    clock: systemClock,
    commandOutcome: () => ({ confirmation: "confirmed", nextScreen: { fingerprint: "s1", uiSummary: "" } }),
  });
  const holds = new RoomHolds(adapter, owner, new InMemoryMarkerStore(), Date.now);
  await holds.acquire();
  const admission = new AdmissionController(systemClock, 30_000);
  let s: Settings = { ...DEFAULT_SETTINGS, chatMute: false, screenshotPermission: true, ...settings };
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
  const frames = new PushFrames();
  const host: ChatEntry[] = [];
  const rs = new RoomServer({
    coordinator,
    admission,
    holds,
    frames: async () => frames,
    settings: () => s,
    exposure: { reachabilityToken: () => "probe-token", endRoom: async () => null },
    clock,
    onChat: (e) => host.push(e),
  });
  ref.rs = rs;
  server = rs;
  return { rs, clock, frames, host, setSettings: (patch: Partial<Settings>) => (s = { ...s, ...patch }) };
}

interface FakeRes {
  status: number;
  headers: Record<string, string>;
  chunks: Buffer[];
  headersSent: boolean;
  writableLength: number;
  readonly body: string;
  readonly bytes: Buffer;
  writeHead(status: number, headers?: Record<string, string>): FakeRes;
  write(chunk: string | Uint8Array): boolean;
  end(chunk?: string | Uint8Array): void;
  on(event: string, cb: () => void): FakeRes;
  close(): void;
}
function fakeRes(): FakeRes {
  const closers: (() => void)[] = [];
  const r: FakeRes = {
    status: 0,
    headers: {},
    chunks: [],
    headersSent: false,
    writableLength: 0,
    get bytes() {
      return Buffer.concat(r.chunks);
    },
    get body() {
      return r.bytes.toString("latin1");
    },
    writeHead(status, headers = {}) {
      r.status = status;
      r.headers = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
      r.headersSent = true;
      return r;
    },
    write(chunk) {
      r.chunks.push(Buffer.from(chunk));
      return true;
    },
    end(chunk) {
      if (chunk) r.chunks.push(Buffer.from(chunk));
    },
    on(event, cb) {
      if (event === "close") closers.push(cb);
      return r;
    },
    close() {
      for (const c of closers.splice(0)) c();
    },
  };
  return r;
}
async function call(rs: RoomServer, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<FakeRes> {
  const raw = body === undefined ? null : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
  const req = Object.assign(Readable.from(raw ? [raw] : []), {
    method,
    url: path,
    headers: { ...(raw && !Buffer.isBuffer(body) ? { "content-type": "application/json" } : {}), ...headers },
  });
  const res = fakeRes();
  await (rs as unknown as { route(q: unknown, s: unknown): Promise<void> }).route(req, res);
  return res;
}
function sseEvents(body: string, name: string): unknown[] {
  return [...body.matchAll(new RegExp(`event: ${name}\\ndata: (.*)\\n\\n`, "g"))].map((m) => JSON.parse(m[1]!));
}
const pathOf = (link: string) => new URL(link).pathname;

async function joinRoom(rs: RoomServer, base: string, name: string) {
  const { viewerKey } = JSON.parse((await call(rs, "POST", `${base}/join`, { name })).body) as { viewerKey: string };
  const es = await call(rs, "GET", `${base}/events?key=${encodeURIComponent(viewerKey)}`);
  expect(es.status).toBe(200);
  return { viewerKey, es, h: { "x-viewer-key": viewerKey } };
}

/** True if `needle` appears anywhere in the object graph reachable from `root` (strings and byte buffers). */
function graphContains(root: unknown, needle: Buffer): boolean {
  const seen = new Set<unknown>();
  const text = needle.toString("latin1");
  const visit = (v: unknown): boolean => {
    if (typeof v === "string") return v.includes(text);
    if (v === null || typeof v !== "object" || seen.has(v)) return false;
    seen.add(v);
    if (v instanceof Uint8Array) return Buffer.from(v.buffer, v.byteOffset, v.byteLength).includes(needle);
    if (v instanceof Map) return [...v.entries()].some(([k, x]) => visit(k) || visit(x));
    if (v instanceof Set) return [...v].some(visit);
    return Object.values(v).some(visit);
  };
  return visit(root);
}

const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const jpeg = (marker: string): Frame => ({ data: Buffer.concat([JPEG_MAGIC, Buffer.from(marker)]), timestamp: 0, mimeType: "image/jpeg" });

describe("Feature: platform-redesign, /shot-saved examples", () => {
  it("posts the notice with the recorded name, ignoring any name or image in the body, and stores none of it", async () => {
    const { rs, host } = await setup();
    const base = pathOf(rs.startRoom("https://example.test"));
    const ana = await joinRoom(rs, base, "Ana");
    const bo = await joinRoom(rs, base, "Bo");

    // A small body (under the drain limit) that tries to smuggle a name and image bytes.
    const marker = "SMUGGLED-SHOT-7f3a";
    const res = await call(rs, "POST", `${base}/shot-saved`, { name: "Mallory", image: `data:image/png;base64,${marker}` }, ana.h);
    expect(res.status).toBe(200);
    const notice = { id: 1, name: "Ana", at: 1_000_000, kind: "notice", text: "Ana saved a screenshot" };
    expect(JSON.parse(res.body)).toEqual({ entry: notice });
    expect(sseEvents(ana.es.body, "chat")).toEqual([notice]);
    expect(sseEvents(bo.es.body, "chat")).toEqual([notice]);
    expect(host).toEqual([notice]);
    expect(rs.chatEntries()).toEqual([notice]);

    // Raw image bytes with no JSON type are drained too and kept nowhere.
    const rawMarker = Buffer.concat([PNG_MAGIC, Buffer.from("RAW-PNG-BYTES-91c2")]);
    const bres = await call(rs, "POST", `${base}/shot-saved`, Buffer.concat([rawMarker, Buffer.alloc(64, 7)]), bo.h);
    expect(bres.status).toBe(200);
    expect(JSON.parse(bres.body).entry).toMatchObject({ name: "Bo", kind: "notice", text: "Bo saved a screenshot" });

    // Nothing reachable from the server's own state holds the uploaded bytes.
    const state = Object.fromEntries(Object.entries(rs).filter(([k]) => k !== "o"));
    // The walk does reach the stored chat, so a miss below means the bytes are truly absent.
    expect(graphContains(state, Buffer.from("Ana saved a screenshot"))).toBe(true);
    expect(graphContains(state, Buffer.from(marker))).toBe(false);
    expect(graphContains(state, rawMarker)).toBe(false);
    expect(graphContains(host, Buffer.from(marker))).toBe(false);
    expect(graphContains(host, rawMarker)).toBe(false);
    expect(rs.chatEntries().map((e) => Object.keys(e).sort())).toEqual([
      ["at", "id", "kind", "name", "text"],
      ["at", "id", "kind", "name", "text"],
    ]);
  });

  it("refuses a body declared larger than the limit without posting a notice", async () => {
    const { rs, host } = await setup();
    const base = pathOf(rs.startRoom("https://example.test"));
    const ana = await joinRoom(rs, base, "Ana");
    const res = await call(rs, "POST", `${base}/shot-saved`, undefined, { ...ana.h, "content-length": String(2 * 1024 * 1024) });
    expect(res.status).toBe(413);
    expect(rs.chatEntries()).toEqual([]);
    expect(host).toEqual([]);
    expect(sseEvents(ana.es.body, "chat")).toEqual([]);
  });
});

describe("Feature: platform-redesign, room-end chat discard", () => {
  for (const how of ["endRoom", "invalidateLink"] as const) {
    it(`${how} empties chat, including shot notices, and the next room starts with none`, async () => {
      const { rs, clock } = await setup();
      const base = pathOf(rs.startRoom("https://example.test"));
      const ana = await joinRoom(rs, base, "Ana");
      expect((await call(rs, "POST", `${base}/chat`, { kind: "text", text: "hello" }, ana.h)).status).toBe(200);
      clock.advance(1_000);
      expect((await call(rs, "POST", `${base}/chat`, { kind: "reaction", text: "🔥" }, ana.h)).status).toBe(200);
      expect((await call(rs, "POST", `${base}/shot-saved`, undefined, ana.h)).status).toBe(200);
      expect(rs.chatEntries()).toHaveLength(3);

      if (how === "endRoom") await rs.endRoom();
      else rs.invalidateLink();
      expect(rs.chatEntries()).toEqual([]);
      // The old link answers nothing about the room, chat included.
      expect((await call(rs, "GET", `${base}/events?key=${encodeURIComponent(ana.viewerKey)}`)).status).toBe(404);
      expect((await call(rs, "POST", `${base}/chat`, { kind: "text", text: "late" }, ana.h)).status).toBe(404);

      const next = pathOf(rs.startRoom("https://example.test"));
      const cy = await joinRoom(rs, next, "Cy");
      expect(sseEvents(cy.es.body, "chat")).toEqual([]);
      expect(cy.es.body).not.toContain("hello");
      // Ids restart with the new room, so nothing carries over from the old one.
      const fresh = await call(rs, "POST", `${next}/chat`, { kind: "text", text: "new" }, cy.h);
      expect(JSON.parse(fresh.body).entry).toMatchObject({ id: 1, name: "Cy", text: "new" });
      expect(rs.chatEntries()).toHaveLength(1);
    });
  }
});

describe("Feature: platform-redesign, current screen only", () => {
  const candidates = [
    "/shots",
    "/shot",
    "/screenshots",
    "/screenshot",
    "/frames",
    "/frame",
    "/frame/1",
    "/frames/0",
    "/frame/latest",
    "/frame.jpg",
    "/latest.jpg",
    "/snapshot",
    "/snapshots",
    "/history",
    "/replay",
    "/proof",
    "/proofs",
    "/proof/1",
    "/shot-saved",
    "/shot-saved/1",
    "/shots/1",
    "/screenshots/1",
    "/chat",
    "/chat/1",
    "/stream/1",
    "/stream.jpg",
    "/events/1",
    "/assets/frame.jpg",
    "/assets/shot.png",
    "/assets/1.png",
  ];
  const methods = ["GET", "HEAD", "POST", "PUT", "DELETE"];
  const isImage = (r: FakeRes) =>
    (r.headers["content-type"] ?? "").startsWith("image/") ||
    (r.headers["content-type"] ?? "").startsWith("multipart/") ||
    r.bytes.includes(JPEG_MAGIC) ||
    r.bytes.includes(PNG_MAGIC);

  it("no route serves a past screenshot or frame, with or without a viewer key", async () => {
    const { rs, frames } = await setup();
    const base = pathOf(rs.startRoom("https://example.test"));
    const ana = await joinRoom(rs, base, "Ana");
    // Put real frames and a saved-shot notice through the server first, so there is history to leak.
    const live = await call(rs, "GET", `${base}/stream?key=${encodeURIComponent(ana.viewerKey)}`);
    expect(live.status).toBe(200);
    frames.push(jpeg("FRAME-ONE"));
    frames.push(jpeg("FRAME-TWO"));
    expect((await call(rs, "POST", `${base}/shot-saved`, undefined, ana.h)).status).toBe(200);

    const prefixes = [base, "", "/r", `/r/${"A".repeat(32)}`];
    for (const prefix of prefixes) {
      for (const p of candidates) {
        for (const method of methods) {
          for (const auth of [{}, ana.h]) {
            const path = `${prefix}${p}`;
            const key = "x-viewer-key" in auth ? `?key=${encodeURIComponent(ana.viewerKey)}` : "";
            const r = await call(rs, method, `${path}${key}`, undefined, auth);
            // /shot-saved and /chat exist only as POST and return JSON, never an image.
            const isWrite = prefix === base && method === "POST" && (p === "/shot-saved" || p === "/chat");
            if (!isWrite) expect([404, 405], `${method} ${path}`).toContain(r.status);
            expect(isImage(r), `${method} ${path}`).toBe(false);
            expect(r.body, `${method} ${path}`).not.toMatch(/FRAME-ONE|FRAME-TWO/);
          }
        }
      }
    }
    await rs.endRoom();
  });

  it("the stream route sends a new connection the current frame only, and nothing once the room ends", async () => {
    const { rs, frames } = await setup();
    const base = pathOf(rs.startRoom("https://example.test"));
    const ana = await joinRoom(rs, base, "Ana");
    const bo = await joinRoom(rs, base, "Bo");
    const stream = (key: string) => call(rs, "GET", `${base}/stream?key=${encodeURIComponent(key)}`);

    expect((await call(rs, "GET", `${base}/stream`)).status).toBe(401);
    const a = await stream(ana.viewerKey);
    expect(a.status).toBe(200);
    expect(a.headers["content-type"]).toMatch(/^multipart\/x-mixed-replace/);
    frames.push(jpeg("FRAME-ONE"));
    frames.push(jpeg("FRAME-TWO"));
    expect(a.body).toContain("FRAME-ONE");
    expect(a.body).toContain("FRAME-TWO");

    // A later connection starts at the current frame; earlier frames are not replayed.
    const b = await stream(bo.viewerKey);
    expect(b.status).toBe(200);
    expect(b.body).toContain("FRAME-TWO");
    expect(b.body).not.toContain("FRAME-ONE");
    expect(b.body.match(/--phframe/g)).toHaveLength(1);

    // With every stream closed the server drops the last frame and its subscription.
    a.close();
    b.close();
    expect(frames.subscribers).toBe(0);
    const c = await stream(ana.viewerKey);
    expect(c.status).toBe(200);
    expect(c.body).not.toMatch(/FRAME-ONE|FRAME-TWO/);
    c.close();

    await rs.endRoom();
    const after = await stream(ana.viewerKey);
    expect(after.status).toBe(404);
    expect(isImage(after)).toBe(false);
  });
});
