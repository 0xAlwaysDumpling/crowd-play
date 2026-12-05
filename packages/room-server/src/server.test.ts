import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FakeDeviceAdapter, type OwnerIdentity, systemClock } from "@phone-harness/adapter-contract";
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
import { RoomServer } from "./server.js";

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

async function setup(settings: Partial<Settings> = {}, viewer: string | undefined = viewerDir) {
  let n = 0;
  const adapter = new FakeDeviceAdapter({
    clock: systemClock,
    commandOutcome: () => ({ confirmation: "confirmed", nextScreen: { fingerprint: `s${++n}`, uiSummary: "" } }),
  });
  const holds = new RoomHolds(adapter, room, new InMemoryMarkerStore(), Date.now);
  await holds.acquire();
  const admission = new AdmissionController(systemClock, 30_000);
  const s: Settings = { ...DEFAULT_SETTINGS, ...settings };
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
    clock: systemClock,
    ...(viewer ? { viewerDir: viewer } : {}),
  });
  ref.rs = rs;
  server = rs;
  const port = await rs.listen();
  return { rs, port, adapter, admission, coordinator, holds, endedCount: () => ended };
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

  it("shows everyone who acts, where, and how far along, while the action runs", async () => {
    const { rs, port, adapter, coordinator } = await setup();
    const base = pathOf(rs.startRoom("https://example.test"));
    const sam = JSON.parse((await http(port, "POST", `${base}/join`, { name: "Sam" })).body);
    const ana = JSON.parse((await http(port, "POST", `${base}/join`, { name: "Ana" })).body);
    await coordinator.refresh();
    // Ana watches the room's event stream.
    const states: { acting: { name: string; mine: boolean; phase?: string; target?: unknown } | null }[] = [];
    const stream = request({ host: "127.0.0.1", port, path: `${base}/events?key=${ana.viewerKey}` }, (res) => {
      let buf = "";
      res.setEncoding("utf8");
      res.on("data", (c: string) => {
        buf += c;
        for (let i = buf.indexOf("\n\n"); i >= 0; i = buf.indexOf("\n\n")) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const data = /^data: (.*)$/m.exec(block)?.[1];
          if (/^event: state$/m.test(block) && data) states.push(JSON.parse(data));
        }
      });
    });
    stream.end();
    const until = async (ok: () => boolean) => {
      for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
      expect(ok()).toBe(true);
    };
    await until(() => states.length > 0);

    adapter.setHoldCommands(true);
    const fp = adapter.currentScreen().fingerprint;
    const act = http(port, "POST", `${base}/action`, { params: { kind: "tap", point: { x: 120, y: 340 } }, fingerprint: fp }, { "X-Viewer-Key": sam.viewerKey });
    await until(() => adapter.hasPendingCommand());
    await until(() => states.some((x) => x.acting?.phase === "running"));
    expect(states.find((x) => x.acting?.phase === "running")?.acting).toEqual({
      name: "Sam",
      kind: "tap",
      mine: false,
      phase: "running",
      target: { point: { x: 120, y: 340 } },
    });
    adapter.completePending();
    await act;
    await until(() => states.at(-1)?.acting === null);
    const phases = states.map((x) => x.acting?.phase ?? null);
    expect(phases.indexOf("running")).toBeLessThan(phases.indexOf("checking"));
    stream.destroy();
  });

  it("keeps showing the running action while a second one waits behind it", async () => {
    const { rs, port, adapter, coordinator } = await setup();
    const base = pathOf(rs.startRoom("https://example.test"));
    const sam = JSON.parse((await http(port, "POST", `${base}/join`, { name: "Sam" })).body);
    await coordinator.refresh();
    const states: { acting: { phase?: string; target?: unknown } | null }[] = [];
    const stream = request({ host: "127.0.0.1", port, path: `${base}/events?key=${sam.viewerKey}` }, (res) => {
      let buf = "";
      res.setEncoding("utf8");
      res.on("data", (c: string) => {
        buf += c;
        for (let i = buf.indexOf("\n\n"); i >= 0; i = buf.indexOf("\n\n")) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const data = /^data: (.*)$/m.exec(block)?.[1];
          if (/^event: state$/m.test(block) && data) states.push(JSON.parse(data));
        }
      });
    });
    stream.end();
    const state = async () => states.at(-1) ?? { acting: undefined };
    const until = async (ok: () => boolean | Promise<boolean>) => {
      for (let i = 0; i < 100 && !(await ok()); i++) await new Promise((r) => setTimeout(r, 10));
      expect(await ok()).toBe(true);
    };
    await until(() => states.length > 0);
    adapter.setHoldCommands(true);
    const fp = adapter.currentScreen().fingerprint;
    const send = (x: number) => http(port, "POST", `${base}/action`, { params: { kind: "tap", point: { x, y: 340 } }, fingerprint: fp }, { "X-Viewer-Key": sam.viewerKey });
    const first = send(100);
    await until(() => adapter.hasPendingCommand());
    const second = send(200);
    // The second request arrived; the first is still the one on the phone.
    await new Promise((r) => setTimeout(r, 50));
    expect((await state()).acting).toMatchObject({ phase: "running", target: { point: { x: 100, y: 340 } } });
    adapter.completePending();
    await first;
    // The second one either runs or is dropped as stale; either way the room ends idle.
    for (let i = 0; i < 50; i++) {
      if (adapter.hasPendingCommand()) adapter.completePending();
      await new Promise((r) => setTimeout(r, 10));
    }
    await second;
    await until(async () => (await state()).acting === null);
    stream.destroy();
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
