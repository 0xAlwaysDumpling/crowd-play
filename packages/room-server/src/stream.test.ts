// The live-screen stream: capped frame rate, newest frame wins, frames shrunk once.
import { type ClientRequest, request } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { type Clock, FakeDeviceAdapter, type Frame, type OwnerIdentity } from "@phone-harness/adapter-contract";
import { AdmissionController, Coordinator, DEFAULT_SETTINGS, InMemoryMarkerStore, PolicyEngine, RoomHolds } from "@phone-harness/core";
import { RoomServer } from "./server.js";

const room: OwnerIdentity = { kind: "room", id: "r1" };
let server: RoomServer | null = null;
const open: ClientRequest[] = [];
afterEach(async () => {
  for (const r of open.splice(0)) r.destroy();
  await server?.close();
  server = null;
});

const clock: Clock = { now: () => Date.now(), setTimer: () => () => {} };

/** A frame source the test pushes frames into. */
function pushSource() {
  const subs = new Set<(f: Frame) => void>();
  return {
    source: {
      subscribe(fn: (f: Frame) => void) {
        subs.add(fn);
        return () => subs.delete(fn);
      },
    },
    push(n: number, content = `frame-${n}`) {
      for (const fn of subs) fn({ data: new TextEncoder().encode(content), timestamp: n });
    },
  };
}

async function setup(push: ReturnType<typeof pushSource>, shrinks: number[]) {
  const adapter = new FakeDeviceAdapter({ clock });
  const holds = new RoomHolds(adapter, room, new InMemoryMarkerStore(), () => clock.now());
  await holds.acquire();
  const admission = new AdmissionController(clock, 30_000);
  const coordinator = new Coordinator({
    adapter,
    room,
    holds,
    policy: new PolicyEngine(adapter, room, () => DEFAULT_SETTINGS),
    admission,
    proofs: { save: async () => {} },
    clock,
  });
  const rs = new RoomServer({
    coordinator,
    admission,
    holds,
    frames: async () => push.source,
    settings: () => DEFAULT_SETTINGS,
    exposure: { reachabilityToken: () => "probe", endRoom: async () => null },
    clock,
    streamFps: 10,
    shrinkFrame: (f) => {
      shrinks.push(f.timestamp);
      return { ...f, data: new TextEncoder().encode(`small-${f.timestamp}`) };
    },
  });
  server = rs;
  const port = await rs.listen();
  const base = new URL(rs.startRoom("https://example.test")).pathname;
  return { port, base };
}

function post(port: number, path: string, body: unknown): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, method: "POST", path, headers: { "Content-Type": "application/json" } }, (res) => {
      let b = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (b += c));
      res.on("end", () => resolve(JSON.parse(b) as Record<string, unknown>));
    });
    req.on("error", reject);
    req.end(JSON.stringify(body));
  });
}

/** Opens the stream and collects the body text of each part. */
function stream(port: number, path: string): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const parts: string[] = [];
    const req = request({ host: "127.0.0.1", port, method: "GET", path }, (res) => {
      if (res.statusCode !== 200) return reject(new Error(`stream ${res.statusCode}`));
      let buf = "";
      res.setEncoding("utf8");
      res.on("data", (c: string) => {
        buf += c;
        let m: RegExpExecArray | null;
        while ((m = /--phframe\r\n[^]*?\r\n\r\n([^\r]*)\r\n/.exec(buf))) {
          parts.push(m[1]!);
          buf = buf.slice(m.index + m[0].length);
        }
      });
      resolve(parts);
    });
    open.push(req);
    req.on("error", reject);
    req.end();
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("live-screen stream", () => {
  it("sends at most streamFps frames, always ends on the newest, and shrinks each sent frame once", async () => {
    const push = pushSource();
    const shrinks: number[] = [];
    const { port, base } = await setup(push, shrinks);
    const { viewerKey } = (await post(port, `${base}/join`, { name: "Maya" })) as { viewerKey: string };
    const parts = await stream(port, `${base}/stream?key=${viewerKey}`);
    await sleep(50);

    // 60 frames over ~300 ms: a 10 fps cap allows about 4 of them through.
    for (let n = 1; n <= 60; n++) {
      push.push(n);
      await sleep(5);
    }
    await sleep(250);

    expect(parts.length).toBeGreaterThanOrEqual(2);
    expect(parts.length).toBeLessThanOrEqual(6);
    expect(parts[parts.length - 1]).toBe("small-60");
    expect(parts.every((p) => p.startsWith("small-"))).toBe(true);
    expect(shrinks.length).toBe(parts.length);
  });

  it("does not resend a screen that has not changed", async () => {
    const push = pushSource();
    const shrinks: number[] = [];
    const { port, base } = await setup(push, shrinks);
    const { viewerKey } = (await post(port, `${base}/join`, { name: "Maya" })) as { viewerKey: string };
    const parts = await stream(port, `${base}/stream?key=${viewerKey}`);
    await sleep(50);

    // A still screen: the phone keeps sending the same image for ~400 ms.
    for (let n = 1; n <= 40; n++) {
      push.push(n, "same-screen");
      await sleep(10);
    }
    await sleep(150);
    expect(parts).toEqual(["small-1"]);

    // The screen changes: the new image goes out.
    push.push(41, "new-screen");
    await sleep(150);
    expect(parts).toEqual(["small-1", "small-41"]);
  });
});

/** Opens the stream and keeps the raw bytes and whether the server closed it. */
function rawStream(port: number, path: string) {
  const s = { body: "", ended: false, status: 0 };
  const req = request({ host: "127.0.0.1", port, method: "GET", path }, (res) => {
    s.status = res.statusCode ?? 0;
    res.setEncoding("utf8");
    res.on("data", (c: string) => (s.body += c));
    res.on("end", () => (s.ended = true));
  });
  open.push(req);
  req.end();
  return s;
}

describe("live-screen stream on reload", () => {
  it("ends each frame with the next boundary, so one frame of a still screen shows at once", async () => {
    const push = pushSource();
    const { port, base } = await setup(push, []);
    const { viewerKey } = (await post(port, `${base}/join`, { name: "Maya" })) as { viewerKey: string };
    const s = rawStream(port, `${base}/stream?key=${viewerKey}`);
    await sleep(50);
    push.push(1);
    await sleep(200);
    expect(s.body.endsWith("small-1\r\n--phframe\r\n")).toBe(true);
  });

  it("a new stream closes the oldest instead of being refused", async () => {
    const push = pushSource();
    const { port, base } = await setup(push, []);
    const { viewerKey } = (await post(port, `${base}/join`, { name: "Maya" })) as { viewerKey: string };
    const path = `${base}/stream?key=${viewerKey}`;
    const a = rawStream(port, path);
    await sleep(30);
    const b = rawStream(port, path);
    await sleep(30);
    const c = rawStream(port, path);
    await sleep(50);
    expect([a.status, b.status, c.status]).toEqual([200, 200, 200]);
    expect([a.ended, b.ended, c.ended]).toEqual([true, false, false]);
    push.push(2);
    await sleep(200);
    expect(c.body).toContain("small-2");
  });
});
