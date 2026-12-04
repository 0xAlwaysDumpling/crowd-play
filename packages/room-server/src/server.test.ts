import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { type Clock, FakeClock, FakeDeviceAdapter, type OwnerIdentity, systemClock } from "@phone-harness/adapter-contract";
import {
  AdmissionController,
  Coordinator,
  DEFAULT_SETTINGS,
  InMemoryMarkerStore,
  PolicyEngine,
  RoomHolds,
  type Settings,
} from "@phone-harness/core";
import { REACHABILITY_PATH } from "@phone-harness/sharing-contract";
import { type ChatEntry, ROOM_RULE_KEYS, RoomServer, SUPPORTED_REACTIONS, rulesOf } from "./server.js";

// A stand-in for the packages/viewer build output.
const viewerDir = mkdtempSync(join(tmpdir(), "ph-viewer-"));
mkdirSync(join(viewerDir, "assets"));
writeFileSync(
  join(viewerDir, "index.html"),
  '<!doctype html><html><head><script type="module" crossorigin src="./assets/index-abc.js"></script><link rel="stylesheet" href="./assets/index-abc.css"></head><body><div id="root"></div></body></html>',
);
writeFileSync(join(viewerDir, "assets", "index-abc.js"), "console.log(1)");
writeFileSync(join(viewerDir, "assets", "index-abc.css"), "body{}");
writeFileSync(join(viewerDir, "secret.txt"), "no");

const room: OwnerIdentity = { kind: "room", id: "r1" };
let server: RoomServer | null = null;
afterEach(async () => {
  await server?.close();
  server = null;
});

async function setup(
  settings: Partial<Settings> = {},
  viewer: string | undefined = viewerDir,
  listen = true,
  extra: { clock?: Clock; onChat?: (e: ChatEntry) => void } = {},
) {
  let n = 0;
  const adapter = new FakeDeviceAdapter({
    clock: systemClock,
    commandOutcome: () => ({ confirmation: "confirmed", nextScreen: { fingerprint: `s${++n}`, uiSummary: "" } }),
  });
  const holds = new RoomHolds(adapter, room, new InMemoryMarkerStore(), Date.now);
  await holds.acquire();
  const admission = new AdmissionController(systemClock, 30_000);
  let s: Settings = { ...DEFAULT_SETTINGS, ...settings };
  let ended = 0;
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
    frames: async () => {
      const f = await adapter.frames();
      return f.ok ? f.value : null;
    },
    settings: () => s,
    exposure: {
      reachabilityToken: () => "probe-token",
      endRoom: async () => {
        ended++;
        return null;
      },
    },
    clock: extra.clock ?? systemClock,
    ...(extra.onChat ? { onChat: extra.onChat } : {}),
    ...(viewer ? { viewerDir: viewer } : {}),
  });
  ref.rs = rs;
  server = rs;
  const port = listen ? await rs.listen() : 0;
  const setSettings = (patch: Partial<Settings>) => {
    s = { ...s, ...patch };
  };
  return { rs, port, adapter, admission, coordinator, holds, setSettings, endedCount: () => ended };
}

function http(port: number, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; body: string; headers: Record<string, string | string[] | undefined> }>((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = request(
      { host: "127.0.0.1", port, method, path, headers: { ...(data ? { "Content-Type": "application/json" } : {}), ...headers } },
      (res) => {
        let b = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (b += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: b, headers: res.headers }));
      },
    );
    req.on("error", reject);
    req.end(data);
  });
}

const pathOf = (link: string) => new URL(link).pathname;

describe("RoomServer", () => {
  it("issues unique unguessable links and serves the viewer page with a strict CSP", async () => {
    const { rs, port } = await setup();
    const a = rs.startRoom("https://example.test");
    rs.invalidateLink();
    const b = rs.startRoom("https://example.test/");
    expect(a).not.toBe(b);
    expect(b).toMatch(/^https:\/\/example\.test\/r\/[A-Za-z0-9_-]{32}$/);
    const page = await http(port, "GET", pathOf(b));
    expect(page.status).toBe(200);
    const csp = String(page.headers["content-security-policy"]);
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("style-src 'self'");
    expect(csp).not.toMatch(/unsafe-inline|unsafe-eval/);
    expect(page.body).not.toMatch(/<script(?![^>]*src=)/);
    expect(page.body).toContain(`src="${pathOf(b)}/assets/index-abc.js"`);
    expect(page.body).toContain(`href="${pathOf(b)}/assets/index-abc.css"`);
    expect(page.headers["referrer-policy"]).toBe("no-referrer");
  });

  it("shows Room unavailable for unknown and ended links", async () => {
    const { rs, port, endedCount } = await setup();
    const link = rs.startRoom("https://example.test");
    expect((await http(port, "GET", "/r/AAAAAAAAAAAAAAAAAAAAAAAA")).status).toBe(404);
    await rs.endRoom();
    expect(endedCount()).toBe(1);
    const after = await http(port, "GET", pathOf(link));
    expect(after.status).toBe(404);
    expect(after.body).toContain("not available");
    expect((await http(port, "POST", `${pathOf(link)}/join`, {})).status).toBe(404);
  });

  it("lets a Viewer join and act, and requires the viewer key", async () => {
    const { rs, port, adapter, coordinator } = await setup();
    const base = pathOf(rs.startRoom("https://example.test"));
    expect((await http(port, "POST", `${base}/action`, { params: { kind: "tap", point: { x: 1, y: 1 } }, fingerprint: "screen-0" })).status).toBe(401);
    const joined = JSON.parse((await http(port, "POST", `${base}/join`, { name: "Ana<script>" })).body);
    expect(joined.viewerKey).toBeTruthy();
    await coordinator.refresh();
    const res = await http(
      port,
      "POST",
      `${base}/action`,
      { params: { kind: "tap", point: { x: 10, y: 10 } }, fingerprint: "screen-0" },
      { "X-Viewer-Key": joined.viewerKey },
    );
    const out = JSON.parse(res.body);
    expect(out).toMatchObject({ status: "completed", result: "succeeded", proof: { visibility: "result-only" } });
    expect(out.proof.beforeImage).toBeUndefined();
    expect(adapter.executed).toHaveLength(1);
  });

  it("rejects malformed actions and oversized bodies", async () => {
    const { rs, port } = await setup();
    const base = pathOf(rs.startRoom("https://example.test"));
    const { viewerKey } = JSON.parse((await http(port, "POST", `${base}/join`, {})).body);
    const h = { "X-Viewer-Key": viewerKey };
    expect((await http(port, "POST", `${base}/action`, { params: { kind: "rm" }, fingerprint: "x" }, h)).status).toBe(400);
    expect((await http(port, "POST", `${base}/action`, { params: { kind: "text", value: "x".repeat(20_000) }, fingerprint: "x" }, h)).status).toBe(413);
  });

  it("answers the reachability probe and has no history route", async () => {
    const { rs, port } = await setup();
    const base = pathOf(rs.startRoom("https://example.test"));
    expect((await http(port, "GET", REACHABILITY_PATH)).body).toBe("probe-token");
    expect((await http(port, "GET", `${base}/history`)).status).toBe(404);
    expect((await http(port, "GET", `${base}/screenshots`)).status).toBe(404);
  });

  it("listens on loopback only", async () => {
    const { rs } = await setup();
    const addr = (rs as unknown as { server: { address(): { address: string } } }).server.address();
    expect(addr.address).toBe("127.0.0.1");
  });

  it("serves only flat viewer assets, and only under a live room link", async () => {
    const { rs, port } = await setup();
    const base = pathOf(rs.startRoom("https://example.test"));
    const js = await http(port, "GET", `${base}/assets/index-abc.js`);
    expect(js.status).toBe(200);
    expect(js.headers["content-type"]).toContain("text/javascript");
    expect(js.headers["x-content-type-options"]).toBe("nosniff");
    expect((await http(port, "GET", `${base}/assets/index-abc.css`)).headers["content-type"]).toContain("text/css");
    for (const bad of ["../secret.txt", "..%2Fsecret.txt", "%2E%2E%2Fsecret.txt", "secret.txt", "missing.js", "..", "index-abc.js.map"]) {
      expect((await http(port, "GET", `${base}/assets/${bad}`)).status).toBe(404);
    }
    expect((await http(port, "GET", "/r/AAAAAAAAAAAAAAAAAAAAAAAA/assets/index-abc.js")).status).toBe(404);
    await rs.endRoom();
    expect((await http(port, "GET", `${base}/assets/index-abc.js`)).status).toBe(404);
  });
  it("explains a missing viewer build instead of serving a blank page", async () => {
    const { rs, port } = await setup({}, join(viewerDir, "nope"));
    const page = await http(port, "GET", pathOf(rs.startRoom("https://example.test")));
    expect(page.status).toBe(503);
    expect(page.body).toContain("not ready");
  });
});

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
function sseEvents(body: string, name: string): unknown[] {
  return [...body.matchAll(new RegExp(`event: ${name}\\ndata: (.*)\\n\\n`, "g"))].map((m) => JSON.parse(m[1]!));
}

describe("RoomServer live Room_Rules", () => {
  it("carries roomTheme in the rules and the rule keys", () => {
    expect(ROOM_RULE_KEYS).toContain("roomTheme");
    expect(rulesOf(DEFAULT_SETTINGS).roomTheme).toBe("default");
    expect(rulesOf({ ...DEFAULT_SETTINGS, roomTheme: "swipe-night" }).roomTheme).toBe("swipe-night");
  });
  it("sends the current rules on connect and broadcasts rule changes", async () => {
    const { rs, setSettings } = await setup({ chatMute: false, screenshotPermission: false }, viewerDir, false);
    const base = pathOf(rs.startRoom("https://example.test"));
    const { viewerKey } = JSON.parse((await call(rs, "POST", `${base}/join`, { name: "Ana" })).body);
    const es = await call(rs, "GET", `${base}/events?key=${encodeURIComponent(viewerKey)}`);
    expect(es.status).toBe(200);
    expect(sseEvents(es.body, "rules")).toEqual([rulesOf({ ...DEFAULT_SETTINGS, chatMute: false, screenshotPermission: false })]);

    setSettings({ chatMute: true, screenshotPermission: true, aiEnabled: true, allowedActions: ["tap"], admissionMode: "anarchy" });
    rs.notifyRulesChanged();
    const rules = sseEvents(es.body, "rules");
    expect(rules).toHaveLength(2);
    expect(rules[1]).toMatchObject({ chatMute: true, screenshotPermission: true, aiEnabled: true, allowedActions: ["tap"], admissionMode: "anarchy" });
    expect(sseEvents(es.body, "state").at(-1)).toMatchObject({ allowed: ["tap"] });
    await rs.endRoom();
  });

  it("gives the join sheet the viewer count and rules, and state the viewers and turn", async () => {
    const { rs } = await setup({ admissionMode: "turn", turnDurationMs: 30_000 }, viewerDir, false);
    const base = pathOf(rs.startRoom("https://example.test"));
    const empty = await call(rs, "GET", `${base}/lobby`);
    expect(empty.status).toBe(200);
    expect(JSON.parse(empty.body)).toEqual({ viewers: 0, rules: rulesOf({ ...DEFAULT_SETTINGS, admissionMode: "turn", turnDurationMs: 30_000 }) });
    const ana = JSON.parse((await call(rs, "POST", `${base}/join`, { name: "Ana" })).body);
    await call(rs, "POST", `${base}/join`, { name: "Bo" });
    expect(JSON.parse((await call(rs, "GET", `${base}/lobby`)).body).viewers).toBe(2);
    const es = await call(rs, "GET", `${base}/events?key=${encodeURIComponent(ana.viewerKey)}`);
    const state = sseEvents(es.body, "state").at(-1) as Record<string, unknown>;
    expect(state).toMatchObject({ viewers: [{ name: "Ana" }, { name: "Bo" }], turnHolderId: ana.viewerId, turnDurationMs: 30_000 });
    expect(state.turnRemainingMs).toBeGreaterThan(25_000);
    expect(state.turnRemainingMs).toBeLessThanOrEqual(30_000);
    expect((await call(rs, "GET", "/r/" + "x".repeat(32) + "/lobby")).status).toBe(404);
    await rs.endRoom();
  });

  it("does nothing when no room is live", async () => {
    const { rs } = await setup({}, viewerDir, false);
    expect(() => rs.notifyRulesChanged()).not.toThrow();
  });
});

describe("RoomServer chat", () => {
  async function chatRoom(settings: Partial<Settings> = {}) {
    const clock = new FakeClock(1_000_000);
    const host: ChatEntry[] = [];
    const ctx = await setup(settings, viewerDir, false, { clock, onChat: (e) => host.push(e) });
    const base = pathOf(ctx.rs.startRoom("https://example.test"));
    const join = async (name: string) => {
      const { viewerKey } = JSON.parse((await call(ctx.rs, "POST", `${base}/join`, { name })).body);
      const es = await call(ctx.rs, "GET", `${base}/events?key=${encodeURIComponent(viewerKey)}`);
      const send = (body: unknown) => call(ctx.rs, "POST", `${base}/chat`, body, { "x-viewer-key": viewerKey });
      return { viewerKey, es, send };
    };
    return { ...ctx, clock, host, base, join };
  }

  it("posts with the recorded name and broadcasts to every viewer and the host", async () => {
    const { rs, host, join } = await chatRoom();
    const ana = await join("Ana");
    const bo = await join("Bo");
    const res = await ana.send({ kind: "text", text: "  hi there  ", name: "Mallory" });
    expect(res.status).toBe(200);
    const expected = { id: 1, name: "Ana", kind: "text", text: "hi there", at: 1_000_000 };
    expect(JSON.parse(res.body).entry).toEqual(expected);
    expect(sseEvents(ana.es.body, "chat")).toEqual([expected]);
    expect(sseEvents(bo.es.body, "chat")).toEqual([expected]);
    expect(host).toEqual([expected]);
    expect(rs.chatEntries()).toEqual([expected]);
    await rs.endRoom();
  });

  it("rejects missing keys, muted chat, fast repeats, and invalid messages", async () => {
    const { rs, base, clock, host, join, setSettings } = await chatRoom();
    const ana = await join("Ana");
    expect((await call(rs, "POST", `${base}/chat`, { kind: "text", text: "x" })).status).toBe(401);
    expect((await call(rs, "POST", `${base}/chat`, { kind: "text", text: "x" }, { "x-viewer-key": "bogus" })).status).toBe(401);

    setSettings({ chatMute: true });
    const muted = await ana.send({ kind: "text", text: "x" });
    expect(muted.status).toBe(403);
    expect(JSON.parse(muted.body).error).toBe("chat-muted");
    setSettings({ chatMute: false });

    for (const bad of [{ kind: "text", text: "   " }, { kind: "text", text: "x".repeat(301) }, { kind: "reaction", text: "💩" }, { kind: "shout", text: "x" }, { kind: "text" }]) {
      expect((await ana.send(bad)).status).toBe(400);
    }
    // Rejected sends do not start the rate-limit window.
    expect((await ana.send({ kind: "text", text: "x".repeat(300) })).status).toBe(200);
    clock.advance(999);
    expect((await ana.send({ kind: "reaction", text: "🔥" })).status).toBe(429);
    clock.advance(1);
    for (const r of SUPPORTED_REACTIONS) {
      expect((await ana.send({ kind: "reaction", text: r })).status).toBe(200);
      clock.advance(1000);
    }
    expect(host.map((e) => e.kind)).toEqual(["text", "reaction", "reaction", "reaction", "reaction"]);
    await rs.endRoom();
  });

  it("keeps only the last 100 messages", async () => {
    const { rs, clock, join } = await chatRoom();
    const ana = await join("Ana");
    for (let i = 1; i <= 105; i++) {
      expect((await ana.send({ kind: "text", text: `m${i}` })).status).toBe(200);
      clock.advance(1000);
    }
    const stored = rs.chatEntries();
    expect(stored).toHaveLength(100);
    expect(stored[0]!.text).toBe("m6");
    expect(stored.at(-1)!.text).toBe("m105");
    await rs.endRoom();
  });

  it("replays stored chat after state and rules on connect, and discards it when the room ends", async () => {
    const { rs, base, join } = await chatRoom();
    const ana = await join("Ana");
    await ana.send({ kind: "text", text: "first" });
    const late = await join("Bo");
    expect(sseEvents(late.es.body, "chat")).toEqual(rs.chatEntries());
    expect(late.es.body.indexOf("event: rules")).toBeLessThan(late.es.body.indexOf("event: chat"));
    expect(late.es.body.indexOf("event: state")).toBeLessThan(late.es.body.indexOf("event: chat"));
    await rs.endRoom();
    expect(rs.chatEntries()).toEqual([]);
    expect((await call(rs, "POST", `${base}/shot-saved`)).status).toBe(404);
    const next = pathOf(rs.startRoom("https://example.test"));
    const { viewerKey } = JSON.parse((await call(rs, "POST", `${next}/join`, { name: "Cy" })).body);
    const es = await call(rs, "GET", `${next}/events?key=${encodeURIComponent(viewerKey)}`);
    expect(sseEvents(es.body, "chat")).toEqual([]);
    rs.invalidateLink();
  });

  it("posts a notice for /shot-saved without accepting any image", async () => {
    const { rs, base, clock, host, join, setSettings } = await chatRoom({ screenshotPermission: true });
    const ana = await join("Ana");
    const shot = (body?: unknown, key = ana.viewerKey) => call(rs, "POST", `${base}/shot-saved`, body, { "x-viewer-key": key });
    expect((await call(rs, "POST", `${base}/shot-saved`)).status).toBe(401);
    expect((await shot({ image: "x".repeat(10_000) })).status).toBe(413);
    const ok = await shot();
    expect(ok.status).toBe(200);
    const notice = { id: 1, name: "Ana", at: 1_000_000, kind: "notice", text: "Ana saved a screenshot" };
    expect(JSON.parse(ok.body).entry).toEqual(notice);
    expect(sseEvents(ana.es.body, "chat")).toEqual([notice]);
    expect(host).toEqual([notice]);
    expect((await shot()).status).toBe(429);
    clock.advance(1000);
    setSettings({ screenshotPermission: false });
    expect((await shot()).status).toBe(403);
    expect(rs.chatEntries()).toEqual([notice]);
    await rs.endRoom();
  });
});
