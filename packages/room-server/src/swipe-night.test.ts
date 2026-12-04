import { Readable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { FakeClock, FakeDeviceAdapter, type OwnerIdentity, systemClock } from "@phone-harness/adapter-contract";
import {
  AdmissionController,
  Coordinator,
  DEFAULT_SETTINGS,
  InMemoryMarkerStore,
  PolicyEngine,
  RoomHolds,
  SWIPE_INTERVAL_MS,
  type Settings,
} from "@phone-harness/core";
import { RoomServer, SWIPE_TOO_FAST } from "./server.js";

/**
 * Swipe-night Room_Server integration: the Room_Theme in `/lobby` and in the `rules` events
 * (Requirements 2.5, 2.6), the room-wide swipe gate on `/action` (5.4, 9.3) and the swipe
 * metadata on `result` events (6.1). Requests go straight to `route()`; nothing listens.
 */
const owner: OwnerIdentity = { kind: "room", id: "r1" };
let server: RoomServer | null = null;

afterEach(async () => {
  await server?.endRoom();
  await server?.close();
  server = null;
});

async function setup(clock: FakeClock, s: { current: Settings }) {
  let n = 0;
  const adapter = new FakeDeviceAdapter({
    clock: systemClock,
    commandOutcome: () => ({ confirmation: "confirmed", nextScreen: { fingerprint: `s${++n}`, uiSummary: "" } }),
  });
  const holds = new RoomHolds(adapter, owner, new InMemoryMarkerStore(), Date.now);
  await holds.acquire();
  const admission = new AdmissionController(systemClock, 30_000);
  const ref: { rs?: RoomServer } = {};
  const coordinator = new Coordinator({
    adapter,
    room: owner,
    holds,
    policy: new PolicyEngine(adapter, owner, () => s.current),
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
    settings: () => s.current,
    exposure: { reachabilityToken: () => "probe-token", endRoom: async () => null },
    clock,
  });
  ref.rs = rs;
  server = rs;
  return { rs, adapter, coordinator };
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
    headers: { "content-type": "application/json", ...headers },
  });
  const res = fakeRes();
  await (rs as unknown as { route(q: unknown, s: unknown): Promise<void> }).route(req, res);
  return res;
}

function events(sse: FakeRes, name: string): Record<string, unknown>[] {
  const re = new RegExp(`event: ${name}\\ndata: (.*)\\n\\n`, "g");
  return [...sse.body.matchAll(re)].map((m) => JSON.parse(m[1]!) as Record<string, unknown>);
}

/** Starts a room, joins `name` and opens its event stream. */
async function joinRoom(rs: RoomServer, coordinator: Coordinator, name = "Ana") {
  const base = new URL(rs.startRoom("https://example.test")).pathname;
  return { base, ...(await joinAs(rs, coordinator, base, name)) };
}

async function joinAs(rs: RoomServer, coordinator: Coordinator, base: string, name: string) {
  const { viewerKey } = JSON.parse((await call(rs, "POST", `${base}/join`, { name })).body) as { viewerKey: string };
  const sse = await call(rs, "GET", `${base}/events?key=${encodeURIComponent(viewerKey)}`);
  expect(sse.status).toBe(200);
  const act = async (params: unknown) => {
    const fingerprint = (await coordinator.refresh())?.fingerprint ?? "";
    const res = await call(rs, "POST", `${base}/action`, { params, fingerprint }, { "x-viewer-key": viewerKey });
    return { status: res.status, out: JSON.parse(res.body) as Record<string, unknown> };
  };
  return { sse, act };
}

const SWIPE_RIGHT = { kind: "swipe", from: { x: 110, y: 478 }, to: { x: 330, y: 478 }, durationMs: 300 };
const SWIPE_LEFT = { kind: "swipe", from: { x: 330, y: 478 }, to: { x: 110, y: 478 }, durationMs: 300 };

describe("Feature: swipe-night, Room_Server integration", () => {
  it("includes the Room_Theme in /lobby and in the connect-time rules event", async () => {
    const s = { current: { ...DEFAULT_SETTINGS, roomTheme: "swipe-night" } as Settings };
    const { rs, coordinator } = await setup(new FakeClock(1_000_000), s);
    const base = new URL(rs.startRoom("https://example.test")).pathname;

    const lobby = await call(rs, "GET", `${base}/lobby`);
    expect(lobby.status).toBe(200);
    expect(JSON.parse(lobby.body)).toMatchObject({ viewers: 0, rules: { roomTheme: "swipe-night" } });

    const { sse } = await joinAs(rs, coordinator, base, "Ana");
    expect(events(sse, "rules")).toEqual([expect.objectContaining({ roomTheme: "swipe-night" })]);
  });

  it("re-broadcasts a changed Room_Theme to every connected Viewer straight away", async () => {
    const s = { current: { ...DEFAULT_SETTINGS } as Settings };
    const { rs, coordinator } = await setup(new FakeClock(1_000_000), s);
    const { base, sse: ana } = await joinRoom(rs, coordinator, "Ana");
    const { sse: ben } = await joinAs(rs, coordinator, base, "Ben");
    expect(events(ana, "rules").at(-1)).toMatchObject({ roomTheme: "default" });

    s.current = { ...s.current, roomTheme: "swipe-night" };
    // The push is synchronous, well inside the 1 s bound of Requirement 2.5.
    rs.notifyRulesChanged();
    for (const sse of [ana, ben]) expect(events(sse, "rules").at(-1)).toMatchObject({ roomTheme: "swipe-night" });
    expect(JSON.parse((await call(rs, "GET", `${base}/lobby`)).body).rules.roomTheme).toBe("swipe-night");

    s.current = { ...s.current, roomTheme: "default" };
    rs.notifyRulesChanged();
    for (const sse of [ana, ben]) expect(events(sse, "rules").at(-1)).toMatchObject({ roomTheme: "default" });
  });

  it("rejects a second swipe within 2 s with stage rate and performs no swipe; the result carries name, direction and path", async () => {
    const clock = new FakeClock(1_000_000);
    const s = { current: { ...DEFAULT_SETTINGS, roomTheme: "swipe-night" } as Settings };
    const { rs, adapter, coordinator } = await setup(clock, s);
    const { sse, act } = await joinRoom(rs, coordinator, "Ana");

    expect((await act(SWIPE_RIGHT)).out).toMatchObject({ status: "completed" });
    expect(adapter.executed).toHaveLength(1);

    clock.advance(SWIPE_INTERVAL_MS - 1);
    expect(await act(SWIPE_LEFT)).toEqual({ status: 200, out: { status: "rejected", stage: "rate", reason: SWIPE_TOO_FAST } });
    expect(adapter.executed).toHaveLength(1);

    clock.advance(1);
    expect((await act(SWIPE_LEFT)).out).toMatchObject({ status: "completed" });
    expect(adapter.executed).toHaveLength(2);

    // Proof projection is asynchronous; wait for both result events.
    for (let i = 0; i < 50 && events(sse, "result").length < 2; i++) await new Promise((r) => setTimeout(r, 10));
    const results = events(sse, "result");
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({
      name: "Ana",
      swipe: { direction: "right", path: { from: { x: 0.25, y: 0.5 }, to: { x: 0.75, y: 0.5 } } },
    });
    expect(results[1]).toMatchObject({
      name: "Ana",
      swipe: { direction: "left", path: { from: { x: 0.75, y: 0.5 }, to: { x: 0.25, y: 0.5 } } },
    });
  });

  it("has no swipe gate under the default theme, and the gate follows a live theme change", async () => {
    const clock = new FakeClock(1_000_000);
    const s = { current: { ...DEFAULT_SETTINGS } as Settings };
    const { rs, adapter, coordinator } = await setup(clock, s);
    const { act } = await joinRoom(rs, coordinator, "Ana");

    expect((await act(SWIPE_RIGHT)).out).toMatchObject({ status: "completed" });
    expect((await act(SWIPE_LEFT)).out).toMatchObject({ status: "completed" });
    expect(adapter.executed).toHaveLength(2);

    s.current = { ...s.current, roomTheme: "swipe-night" };
    rs.notifyRulesChanged();
    clock.advance(SWIPE_INTERVAL_MS);
    expect((await act(SWIPE_RIGHT)).out).toMatchObject({ status: "completed" });
    expect((await act(SWIPE_LEFT)).out).toMatchObject({ status: "rejected", stage: "rate" });
    expect(adapter.executed).toHaveLength(3);
  });
});
