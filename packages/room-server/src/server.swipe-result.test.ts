import { Readable } from "node:stream";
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
import { RoomServer, swipeMeta } from "./server.js";
/** Swipe-night Requirements 6.1, 6.2 and 7.1: swipe metadata on the `result` event. */
const owner: OwnerIdentity = { kind: "room", id: "r1" };
let server: RoomServer | null = null;
afterEach(async () => {
  await server?.close();
  server = null;
});
async function setup() {
  let n = 0;
  const adapter = new FakeDeviceAdapter({
    clock: systemClock,
    commandOutcome: () => ({ confirmation: "confirmed", nextScreen: { fingerprint: `s${++n}`, uiSummary: "" } }),
  });
  const holds = new RoomHolds(adapter, owner, new InMemoryMarkerStore(), Date.now);
  await holds.acquire();
  const admission = new AdmissionController(systemClock, 30_000);
  const settings: Settings = { ...DEFAULT_SETTINGS };
  const ref: { rs?: RoomServer } = {};
  const coordinator = new Coordinator({
    adapter,
    room: owner,
    holds,
    policy: new PolicyEngine(adapter, owner, () => settings),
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
    settings: () => settings,
    exposure: { reachabilityToken: () => "probe-token", endRoom: async () => null },
    clock: systemClock,
  });
  ref.rs = rs;
  server = rs;
  return { rs, coordinator };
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
function resultEvents(sse: FakeRes): Record<string, unknown>[] {
  return [...sse.body.matchAll(/event: result\ndata: (.*)\n\n/g)].map((m) => JSON.parse(m[1]!) as Record<string, unknown>);
}
describe("Feature: swipe-night, swipe metadata on result events", () => {
  it("swipeMeta derives the direction and normalises the path, omitting it without a screen size", () => {
    const params = { kind: "swipe", from: { x: 330, y: 478 }, to: { x: 110, y: 478 }, durationMs: 300 } as const;
    expect(swipeMeta(params, { width: 440, height: 956 })).toEqual({
      direction: "left",
      path: { from: { x: 0.75, y: 0.5 }, to: { x: 0.25, y: 0.5 } },
    });
    expect(swipeMeta(params, null)).toEqual({ direction: "left" });
    expect(swipeMeta({ kind: "tap", point: { x: 1, y: 1 } }, { width: 440, height: 956 })).toBeUndefined();
  });
  it("adds name and swipe to swipe results and leaves tap results unchanged", async () => {
    const { rs, coordinator } = await setup();
    const base = new URL(rs.startRoom("https://example.test")).pathname;
    const join = JSON.parse((await call(rs, "POST", `${base}/join`, { name: "Ana" })).body) as { viewerKey: string };
    const sse = await call(rs, "GET", `${base}/events?key=${encodeURIComponent(join.viewerKey)}`);
    expect(sse.status).toBe(200);
    const headers = { "x-viewer-key": join.viewerKey };
    const act = async (params: unknown) => {
      const fingerprint = (await coordinator.refresh())?.fingerprint ?? "";
      return JSON.parse((await call(rs, "POST", `${base}/action`, { params, fingerprint }, headers)).body) as Record<string, unknown>;
    };
    expect(await act({ kind: "swipe", from: { x: 110, y: 478 }, to: { x: 330, y: 478 }, durationMs: 300 })).toMatchObject({ status: "completed" });
    expect(await act({ kind: "tap", point: { x: 10, y: 10 } })).toMatchObject({ status: "completed" });
    // Proof projection is asynchronous; wait for both result events.
    for (let i = 0; i < 50 && resultEvents(sse).length < 2; i++) await new Promise((r) => setTimeout(r, 10));
    const [swipe, tap] = resultEvents(sse);
    expect(swipe).toMatchObject({
      name: "Ana",
      mine: true,
      swipe: { direction: "right", path: { from: { x: 0.25, y: 0.5 }, to: { x: 0.75, y: 0.5 } } },
    });
    expect(tap).toMatchObject({ name: "Ana", mine: true });
    expect(tap).not.toHaveProperty("swipe");
    await rs.endRoom();
  });
});
