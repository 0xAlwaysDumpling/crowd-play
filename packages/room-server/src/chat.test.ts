// Room chat, rules events, and the shot-saved notice (platform-redesign Requirements 14 and 15).
import { readFileSync } from "node:fs";
import { type ClientRequest, request } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import fc from "fast-check";
import { type Clock, FakeDeviceAdapter, type OwnerIdentity } from "@phone-harness/adapter-contract";
import {
  AdmissionController,
  Coordinator,
  DEFAULT_SETTINGS,
  InMemoryMarkerStore,
  PolicyEngine,
  RoomHolds,
  type Settings,
} from "@phone-harness/core";
import { CHAT_LIMIT, CHAT_REACTIONS, type ChatEntry, RoomServer } from "./server.js";

const room: OwnerIdentity = { kind: "room", id: "r1" };
let server: RoomServer | null = null;
const openRequests: ClientRequest[] = [];
afterEach(async () => {
  for (const r of openRequests.splice(0)) r.destroy();
  await server?.close();
  server = null;
});

/** A clock the test moves by hand; timers never fire. */
function manualClock(start = 1_000_000): Clock & { advance(ms: number): void } {
  let t = start;
  return {
    now: () => t,
    setTimer: () => () => {},
    advance(ms: number) {
      t += ms;
    },
  };
}

async function setup(initial: Partial<Settings> = {}) {
  const clock = manualClock();
  let n = 0;
  const adapter = new FakeDeviceAdapter({
    clock,
    commandOutcome: () => ({ confirmation: "confirmed", nextScreen: { fingerprint: `s${++n}`, uiSummary: "" } }),
  });
  const holds = new RoomHolds(adapter, room, new InMemoryMarkerStore(), () => clock.now());
  await holds.acquire();
  const admission = new AdmissionController(clock, 30_000);
  const settings: { current: Settings } = { current: { ...DEFAULT_SETTINGS, ...initial } };
  const ref: { rs?: RoomServer } = {};
  const coordinator = new Coordinator({
    adapter,
    room,
    holds,
    policy: new PolicyEngine(adapter, room, () => settings.current),
    admission,
    proofs: { save: async () => {} },
    clock,
    onEvent: (e) => ref.rs?.handleCoordinatorEvent(e),
  });
  const hostFeed: ChatEntry[] = [];
  const rs = new RoomServer({
    coordinator,
    admission,
    holds,
    frames: async () => null,
    settings: () => settings.current,
    exposure: { reachabilityToken: () => "probe", endRoom: async () => null },
    clock,
    onChat: (e) => hostFeed.push(e),
    phoneName: () => "Johnny's iPhone",
  });
  ref.rs = rs;
  server = rs;
  const port = await rs.listen();
  const base = new URL(rs.startRoom("https://example.test")).pathname;
  const set = (patch: Partial<Settings>) => {
    settings.current = { ...settings.current, ...patch };
  };
  return { rs, port, base, clock, set, hostFeed, coordinator };
}

function http(port: number, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; json: Record<string, unknown> }>((resolve, reject) => {
    const data = body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body);
    const req = request(
      { host: "127.0.0.1", port, method, path, headers: { ...(data !== undefined ? { "Content-Type": "application/json" } : {}), ...headers } },
      (res) => {
        let b = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (b += c));
        res.on("end", () => {
          let json: Record<string, unknown> = {};
          try {
            json = JSON.parse(b) as Record<string, unknown>;
          } catch {
            // not JSON
          }
          resolve({ status: res.statusCode ?? 0, json });
        });
      },
    );
    req.on("error", reject);
    req.end(data);
  });
}

interface Sse {
  readonly events: { event: string; data: unknown }[];
  /** Resolves once at least `n` events of this type have arrived. */
  waitFor(event: string, n?: number): Promise<{ event: string; data: unknown }[]>;
}

function sse(port: number, path: string): Promise<Sse> {
  return new Promise((resolve, reject) => {
    const events: { event: string; data: unknown }[] = [];
    const waiters: (() => void)[] = [];
    const req = request({ host: "127.0.0.1", port, method: "GET", path }, (res) => {
      if (res.statusCode !== 200) return reject(new Error(`events ${res.statusCode}`));
      let buf = "";
      res.setEncoding("utf8");
      res.on("data", (c: string) => {
        buf += c;
        let i: number;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const ev = /^event: (.+)$/m.exec(block)?.[1];
          const data = /^data: (.+)$/m.exec(block)?.[1];
          if (ev && data) events.push({ event: ev, data: JSON.parse(data) });
        }
        for (const w of waiters.splice(0)) w();
      });
      const s: Sse = {
        events,
        waitFor: (event, n = 1) =>
          new Promise((done, fail) => {
            const timeout = setTimeout(() => fail(new Error(`timed out waiting for ${n} ${event}`)), 2000);
            const check = () => {
              const got = events.filter((e) => e.event === event);
              if (got.length >= n) {
                clearTimeout(timeout);
                done(got);
              } else waiters.push(check);
            };
            check();
          }),
      };
      resolve(s);
    });
    openRequests.push(req);
    req.on("error", () => {});
    req.end();
  });
}

async function join(port: number, base: string, name: string) {
  const r = await http(port, "POST", `${base}/join`, { name });
  return { key: String(r.json.viewerKey), id: String(r.json.viewerId), h: { "X-Viewer-Key": String(r.json.viewerKey) } };
}

const chat = (port: number, base: string, h: Record<string, string>, body: unknown) => http(port, "POST", `${base}/chat`, body, h);

describe("Room chat", () => {
  it("Property 7: rejects chat without a valid viewer key and posts nothing", async () => {
    const { rs, port, base, hostFeed } = await setup();
    await join(port, base, "Ana");
    await fc.assert(
      fc.asyncProperty(fc.option(fc.base64String({ minLength: 0, maxLength: 40 }), { nil: undefined }), async (key) => {
        const r = await chat(port, base, key === undefined ? {} : { "X-Viewer-Key": key }, { kind: "message", text: "hi" });
        expect(r.status).toBe(401);
      }),
      { numRuns: 50 },
    );
    expect(rs.chat()).toHaveLength(0);
    expect(hostFeed).toHaveLength(0);
  });

  it("Property 8: accepts text when and only when its trimmed length is 1..300", async () => {
    const { rs, port, base, clock } = await setup();
    const { h } = await join(port, base, "Ana");
    const text = fc.oneof(
      fc.string({ maxLength: 20 }),
      fc.constantFrom("", "   ", "\n\t", " x ", "x".repeat(300), ` ${"y".repeat(300)} `, "z".repeat(301), "😂".repeat(300), "😂".repeat(301)),
      fc.string({ minLength: 280, maxLength: 320 }),
    );
    await fc.assert(
      fc.asyncProperty(text, async (t) => {
        clock.advance(1000);
        const before = rs.chat().length;
        const r = await chat(port, base, h, { kind: "message", text: t });
        const len = [...t.trim()].length;
        if (len >= 1 && len <= 300) {
          expect(r.status).toBe(200);
          expect((r.json.entry as ChatEntry).text).toBe(t.trim());
        } else {
          expect(r.status).toBe(400);
          expect(rs.chat().length).toBe(before);
        }
      }),
      { numRuns: 60 },
    );
  });

  it("Property 9: one viewer may send at most once per second, measured from the last accepted send", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.integer({ min: 0, max: 2500 }), { minLength: 1, maxLength: 8 }), async (gaps) => {
        const { port, base, clock, rs } = await setup();
        const { h } = await join(port, base, "Ana");
        let lastAccepted: number | null = null;
        for (const g of gaps) {
          clock.advance(g);
          const r = await chat(port, base, h, { kind: "reaction", text: "🔥" });
          const ok = lastAccepted === null || clock.now() - lastAccepted >= 1000;
          expect(r.status).toBe(ok ? 200 : 429);
          if (ok) lastAccepted = clock.now();
        }
        await rs.close();
      }),
      { numRuns: 20 },
    );
  });

  it("Property 10: while chat is muted, valid viewer chat is refused with chat-muted", async () => {
    const { rs, port, base, set, clock } = await setup({ chatMute: true });
    const { h } = await join(port, base, "Ana");
    await fc.assert(
      fc.asyncProperty(fc.oneof(fc.constantFrom(...CHAT_REACTIONS).map((t) => ({ kind: "reaction", text: t })), fc.string({ minLength: 1, maxLength: 50 }).filter((s) => s.trim().length > 0).map((t) => ({ kind: "message", text: t }))), async (body) => {
        clock.advance(1000);
        const r = await chat(port, base, h, body);
        expect(r.status).toBe(403);
        expect(r.json.reason).toBe("chat-muted");
      }),
      { numRuns: 30 },
    );
    expect(rs.chat()).toHaveLength(0);
    set({ chatMute: false });
    expect((await chat(port, base, h, { kind: "message", text: "back" })).status).toBe(200);
  });

  it("Property 11: accepted chat is broadcast, and replayed to viewers who connect later", async () => {
    const { port, base, clock, hostFeed } = await setup();
    const a = await join(port, base, "Ana");
    const live = await sse(port, `${base}/events?key=${encodeURIComponent(a.key)}`);
    await live.waitFor("state");
    const texts = ["one", "two", "three"];
    for (const t of texts) {
      clock.advance(1000);
      expect((await chat(port, base, a.h, { kind: "message", text: t })).status).toBe(200);
    }
    const got = await live.waitFor("chat", 3);
    expect(got.map((e) => (e.data as ChatEntry).text)).toEqual(texts);
    expect(hostFeed.map((e) => e.text)).toEqual(texts);

    const b = await join(port, base, "Bo");
    const later = await sse(port, `${base}/events?key=${encodeURIComponent(b.key)}`);
    const replay = await later.waitFor("chat", 3);
    expect(replay.map((e) => (e.data as ChatEntry).text)).toEqual(texts);
    // The state and rules events come first.
    expect(later.events[0]?.event).toBe("state");
    expect(later.events[1]?.event).toBe("rules");
  });

  it("Property 12: keeps exactly the last 100 entries in send order", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 260 }), async (n) => {
        const { rs } = await setup();
        for (let i = 0; i < n; i++) expect(rs.hostChat(`m${i}`).ok).toBe(true);
        const kept = rs.chat();
        expect(kept).toHaveLength(Math.min(n, CHAT_LIMIT));
        expect(kept.map((e) => e.text)).toEqual(Array.from({ length: Math.min(n, CHAT_LIMIT) }, (_, i) => `m${n - Math.min(n, CHAT_LIMIT) + i}`));
        const seqs = kept.map((e) => e.seq);
        expect([...seqs].sort((x, y) => x - y)).toEqual(seqs);
        await rs.close();
      }),
      { numRuns: 25 },
    );
  });

  it("writes no chat to disk: the server has no file-writing code path", () => {
    const src = readFileSync(new URL("./server.ts", import.meta.url), "utf8");
    expect(src).not.toMatch(/writeFile|appendFile|createWriteStream|writeSync|mkdir/);
  });

  it("Property 13: the sender name is the one recorded at join, never one from the body", async () => {
    const { port, base, clock } = await setup();
    const { h } = await join(port, base, "Ana");
    await fc.assert(
      fc.asyncProperty(fc.string({ maxLength: 40 }), async (bodyName) => {
        clock.advance(1000);
        const r = await chat(port, base, h, { kind: "message", text: "hello", name: bodyName, viewerId: "host" });
        expect(r.status).toBe(200);
        expect((r.json.entry as ChatEntry).name).toBe("Ana");
        expect((r.json.entry as ChatEntry).viewerId).not.toBe("host");
      }),
      { numRuns: 30 },
    );
  });

  it("Property 14: accepts a reaction when and only when it is in the whitelist", async () => {
    const { port, base, clock } = await setup();
    const { h } = await join(port, base, "Ana");
    await fc.assert(
      fc.asyncProperty(fc.oneof(fc.constantFrom(...CHAT_REACTIONS), fc.constantFrom("😀", "👍", "<b>", "🔥🔥", " 🔥"), fc.string({ maxLength: 4 })), async (r) => {
        clock.advance(1000);
        const res = await chat(port, base, h, { kind: "reaction", text: r });
        expect(res.status).toBe(CHAT_REACTIONS.includes(r) ? 200 : 400);
      }),
      { numRuns: 60 },
    );
  });

  it("rejects unknown kinds and non-JSON bodies", async () => {
    const { port, base, clock } = await setup();
    const { h } = await join(port, base, "Ana");
    expect((await chat(port, base, h, { kind: "html", text: "x" })).status).toBe(400);
    clock.advance(1000);
    expect((await chat(port, base, h, "{nope")).status).toBe(400);
    expect((await http(port, "POST", `${base}/chat`, undefined, h)).status).toBe(415);
  });
});

describe("Host chat API", () => {
  it("posts as Host without a rate limit, validates text, and lists viewers", async () => {
    const { rs, port, base, hostFeed, set } = await setup({ chatMute: true });
    await join(port, base, "Ana");
    await join(port, base, "Bo");
    expect(rs.viewers().map((v) => v.name)).toEqual(["Ana", "Bo"]);
    const a = rs.hostChat("  welcome  ");
    const b = rs.hostChat("second");
    expect(a).toMatchObject({ ok: true, entry: { name: "Host", viewerId: "host", text: "welcome", kind: "message" } });
    expect(b.ok).toBe(true);
    expect(rs.hostChat("   ")).toMatchObject({ ok: false });
    expect(rs.hostChat("x".repeat(301)).ok).toBe(false);
    expect(hostFeed).toHaveLength(2);
    set({ chatMute: false });
    await rs.endRoom();
    expect(rs.chat()).toEqual([]);
    expect(rs.hostChat("after").ok).toBe(false);
  });
});

describe("Rules and room info", () => {
  it("sends rules on connect and again on rulesChanged, and exposes a lobby", async () => {
    const { rs, port, base, set } = await setup({ screenshotPermission: true });
    const lobby0 = await http(port, "GET", `${base}/lobby`);
    expect(lobby0.json).toMatchObject({ phoneName: "Johnny's iPhone", viewers: 0, rules: { screenshotPermission: true, chatMute: false } });
    const a = await join(port, base, "Ana");
    const s = await sse(port, `${base}/events?key=${encodeURIComponent(a.key)}`);
    const [first] = await s.waitFor("rules");
    expect(first!.data).toMatchObject({ screenshotPermission: true, chatMute: false, allowedActions: ["tap", "swipe", "text"], aiEnabled: false });
    const [state] = await s.waitFor("state");
    expect(state!.data).toMatchObject({ phoneName: "Johnny's iPhone", viewers: [{ name: "Ana" }], turn: { holder: { name: "Ana" }, durationMs: 30_000 } });
    set({ chatMute: true, allowedActions: ["swipe"] });
    rs.rulesChanged();
    const rules = await s.waitFor("rules", 2);
    expect(rules[1]!.data).toMatchObject({ chatMute: true, allowedActions: ["swipe"] });
    expect((await http(port, "GET", `${base}/lobby`)).json).toMatchObject({ viewers: 1, names: ["Ana"] });
  });
});

describe("Shot-saved notice and route guarantees", () => {
  it("posts '<name> saved a screenshot' and accepts no image bytes", async () => {
    const { rs, port, base, clock, set } = await setup({ screenshotPermission: true });
    const a = await join(port, base, "Ana");
    expect((await http(port, "POST", `${base}/shot-saved`)).status).toBe(401);
    const ok = await http(port, "POST", `${base}/shot-saved`, undefined, a.h);
    expect(ok.status).toBe(200);
    expect(ok.json.entry).toMatchObject({ kind: "notice", name: "Ana", text: "Ana saved a screenshot" });
    clock.advance(1000);
    const big = await http(port, "POST", `${base}/shot-saved`, { image: "A".repeat(5000) }, a.h);
    expect(big.status).toBe(413);
    expect(rs.chat()).toHaveLength(1);
    set({ screenshotPermission: false });
    clock.advance(1000);
    expect((await http(port, "POST", `${base}/shot-saved`, undefined, a.h)).status).toBe(403);
  });

  it("discards chat when the room ends", async () => {
    const { rs, port, base } = await setup();
    const a = await join(port, base, "Ana");
    expect((await chat(port, base, a.h, { kind: "message", text: "hi" })).status).toBe(200);
    expect(rs.chat()).toHaveLength(1);
    rs.invalidateLink();
    expect(rs.chat()).toEqual([]);
    const next = new URL(rs.startRoom("https://example.test")).pathname;
    expect(rs.chat()).toEqual([]);
    expect((await chat(port, base, a.h, { kind: "message", text: "hi" })).status).toBe(404);
    expect((await http(port, "GET", `${next}/lobby`)).status).toBe(200);
  });

  it("has no route for past screenshots or frames", async () => {
    const { port, base } = await setup({ screenshotPermission: true });
    const a = await join(port, base, "Ana");
    for (const p of ["/shots", "/screenshots", "/screenshot", "/frames", "/frame", "/history", "/shot-saved/1", "/shots/1", "/proofs"]) {
      for (const m of ["GET", "POST"]) {
        expect((await http(port, m, `${base}${p}`, undefined, a.h)).status).toBe(404);
      }
    }
    expect((await http(port, "GET", `${base}/shot-saved`, undefined, a.h)).status).toBe(404);
  });
});
