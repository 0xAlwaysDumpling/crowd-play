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
import { RoomServer, SWIPE_TOO_FAST, swipeGate } from "./server.js";

/** Swipe-night Requirements 5.4 and 9.3: the room-wide swipe interval on `/action`. */
const owner: OwnerIdentity = { kind: "room", id: "r1" };
let server: RoomServer | null = null;
afterEach(async () => {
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
async function call(rs: RoomServer, path: string, body: unknown, headers: Record<string, string> = {}): Promise<FakeRes> {
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
    method: "POST",
    url: path,
    headers: { "content-type": "application/json", ...headers },
  });
  const res = fakeRes();
  await (rs as unknown as { route(q: unknown, s: unknown): Promise<void> }).route(req, res);
  return res;
}

const SWIPE = { kind: "swipe", from: { x: 300, y: 400 }, to: { x: 100, y: 400 }, durationMs: 300 };
const TAP = { kind: "tap", point: { x: 10, y: 10 } };

async function room(rs: RoomServer, coordinator: Coordinator) {
  const base = new URL(rs.startRoom("https://example.test")).pathname;
  const join = JSON.parse((await call(rs, `${base}/join`, { name: "Ana" })).body);
  const headers = { "x-viewer-key": join.viewerKey as string };
  const act = async (params: unknown, fingerprint?: string) => {
    const fp = fingerprint ?? (await coordinator.refresh())?.fingerprint ?? "";
    const res = await call(rs, `${base}/action`, { params, fingerprint: fp }, headers);
    return { status: res.status, out: JSON.parse(res.body) as Record<string, unknown> };
  };
  return act;
}

describe("Feature: swipe-night, room-wide swipe gate", () => {
  it("swipeGate accepts the first swipe and any swipe at least SWIPE_INTERVAL_MS later", () => {
    expect(swipeGate(null, 5)).toBe(5);
    expect(swipeGate(1_000, 1_000 + SWIPE_INTERVAL_MS - 1)).toBeNull();
    expect(swipeGate(1_000, 1_000 + SWIPE_INTERVAL_MS)).toBe(1_000 + SWIPE_INTERVAL_MS);
  });

  it("rejects a swipe within 2 s of the last accepted one without touching the phone", async () => {
    const clock = new FakeClock(1_000_000);
    const s = { current: { ...DEFAULT_SETTINGS, roomTheme: "swipe-night" } as Settings };
    const { rs, adapter, coordinator } = await setup(clock, s);
    const act = await room(rs, coordinator);

    // A coordinator rejection (stale screen) performs no swipe and does not consume the window.
    const stale = (await act(SWIPE, "stale")).out;
    expect(stale).toMatchObject({ status: "rejected" });
    expect(stale.stage).not.toBe("rate");
    expect(adapter.executed).toHaveLength(0);
    expect((await act(SWIPE)).out).toMatchObject({ status: "completed" });
    expect(adapter.executed).toHaveLength(1);

    clock.advance(1_000);
    const fast = await act(SWIPE);
    expect(fast).toEqual({ status: 200, out: { status: "rejected", stage: "rate", reason: SWIPE_TOO_FAST } });
    expect(adapter.executed).toHaveLength(1);
    // Taps are not paced by the swipe gate.
    expect((await act(TAP)).out).toMatchObject({ status: "completed" });

    // The rejected swipe at +1000 did not move the window: +2000 from the accepted swipe passes.
    clock.advance(SWIPE_INTERVAL_MS - 1_000);
    expect((await act(SWIPE)).out).toMatchObject({ status: "completed" });
    expect(adapter.executed).toHaveLength(3);

    // A new room starts with a fresh window.
    await rs.endRoom();
    const act2 = await room(rs, coordinator);
    expect((await act2(SWIPE)).out).toMatchObject({ status: "completed" });
    await rs.endRoom();
  });

  it("does not pace swipes under the default theme", async () => {
    const clock = new FakeClock(1_000_000);
    const s = { current: { ...DEFAULT_SETTINGS } as Settings };
    const { rs, adapter, coordinator } = await setup(clock, s);
    const act = await room(rs, coordinator);
    expect((await act(SWIPE)).out).toMatchObject({ status: "completed" });
    expect((await act(SWIPE)).out).toMatchObject({ status: "completed" });
    expect(adapter.executed).toHaveLength(2);
    await rs.endRoom();
  });
});
