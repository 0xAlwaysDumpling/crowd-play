// Feature: swipe-night, Property 5: Room-wide swipe interval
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
  SWIPE_INTERVAL_MS,
  type Settings,
} from "@phone-harness/core";
import { RoomServer, SWIPE_TOO_FAST, swipeGate } from "./server.js";

/**
 * Feature: swipe-night, Property 5: For any sequence of swipe arrival times, folding `swipeGate`
 * over the sequence accepts a swipe exactly when at least SWIPE_INTERVAL_MS have elapsed since the
 * previously accepted swipe, and the stored last-accepted time advances only on accepted swipes, so
 * rejected swipes never move the window forward and never perform a phone swipe.
 *
 * **Validates: Requirements 9.3, 9.4**
 */

/** Gaps cluster around the 2000 ms boundary so both sides of it are exercised often. */
const gap = fc.oneof(
  fc.integer({ min: 0, max: 3 * SWIPE_INTERVAL_MS }),
  fc.integer({ min: SWIPE_INTERVAL_MS - 2, max: SWIPE_INTERVAL_MS + 2 }),
  fc.constant(0),
);

describe("Feature: swipe-night, Property 5: Room-wide swipe interval", () => {
  it("folding swipeGate accepts exactly the swipes 2 s after the last accepted one", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 1e12 }), fc.array(gap, { maxLength: 40 }), (start, gaps) => {
        let now = start;
        let last: number | null = null;
        // Independent model: the times of accepted swipes.
        const accepted: number[] = [];
        for (const g of gaps) {
          now += g;
          const prev = accepted.at(-1) ?? null;
          const shouldAccept = prev === null || now - prev >= SWIPE_INTERVAL_MS;
          const next = swipeGate(last, now);
          if (shouldAccept) {
            expect(next).toBe(now);
            accepted.push(now);
            last = next;
          } else {
            expect(next).toBeNull();
            // A rejected swipe leaves the stored window where it was.
          }
          expect(last).toBe(accepted.at(-1) ?? null);
        }
        // Consecutive accepted swipes are at least SWIPE_INTERVAL_MS apart.
        accepted.slice(1).forEach((t, i) => expect(t - accepted[i]!).toBeGreaterThanOrEqual(SWIPE_INTERVAL_MS));
      }),
      { numRuns: 200 },
    );
  });

  it("the /action route paces swipes room-wide and rejected swipes never touch the phone or the window", async () => {
    // Two Viewers share one window: the gate is room-wide, not per Viewer.
    const step = fc.record({ gap, viewer: fc.constantFrom(0, 1), kind: fc.constantFrom("swipe", "swipe", "stale-swipe", "tap") });
    await fc.assert(
      fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 12 }), async (steps) => {
        const clock = new FakeClock(1_000_000);
        const { rs, adapter, coordinator } = await setup(clock);
        try {
          const act = await room(rs, coordinator);
          let lastAccepted: number | null = null;
          let executed = 0;
          for (const { gap: g, viewer, kind } of steps) {
            clock.advance(g);
            const now = clock.now();
            const gateOpen = lastAccepted === null || now - lastAccepted >= SWIPE_INTERVAL_MS;
            if (kind === "tap") {
              // Taps are not paced by the swipe gate.
              expect((await act(viewer, TAP)).out).toMatchObject({ status: "completed" });
              executed++;
            } else if (!gateOpen) {
              expect((await act(viewer, SWIPE, kind === "stale-swipe" ? "stale" : undefined)).out).toEqual({
                status: "rejected",
                stage: "rate",
                reason: SWIPE_TOO_FAST,
              });
            } else if (kind === "stale-swipe") {
              // The coordinator rejects it, so the reserved window is handed back.
              const out = (await act(viewer, SWIPE, "stale")).out;
              expect(out).toMatchObject({ status: "rejected" });
              expect(out.stage).not.toBe("rate");
            } else {
              expect((await act(viewer, SWIPE)).out).toMatchObject({ status: "completed" });
              lastAccepted = now;
              executed++;
            }
            expect(adapter.executed).toHaveLength(executed);
          }
        } finally {
          await rs.endRoom();
          await rs.close();
        }
      }),
      { numRuns: 100 },
    );
  }, 60_000);
});

const owner: OwnerIdentity = { kind: "room", id: "r1" };

async function setup(clock: FakeClock) {
  const s: Settings = { ...DEFAULT_SETTINGS, roomTheme: "swipe-night", admissionMode: "anarchy" } as Settings;
  let n = 0;
  const adapter = new FakeDeviceAdapter({
    clock: systemClock,
    commandOutcome: () => ({ confirmation: "confirmed", nextScreen: { fingerprint: `s${++n}`, uiSummary: "" } }),
  });
  const holds = new RoomHolds(adapter, owner, new InMemoryMarkerStore(), Date.now);
  await holds.acquire();
  const admission = new AdmissionController(systemClock, 30_000);
  // Anarchy lets both Viewers act, so the room-wide gate is the only thing pacing their swipes.
  admission.setMode("anarchy");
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
  const rs = new RoomServer({
    coordinator,
    admission,
    holds,
    frames: async () => null,
    settings: () => s,
    exposure: { reachabilityToken: () => "probe-token", endRoom: async () => null },
    clock,
    // The separate per-Viewer action cap is not under test here.
    actionRatePerSecond: 1_000,
  });
  ref.rs = rs;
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
  const keys: string[] = [];
  for (const name of ["Ana", "Ben"]) keys.push(JSON.parse((await call(rs, `${base}/join`, { name })).body).viewerKey as string);
  return async (viewer: number, params: unknown, fingerprint?: string) => {
    const fp = fingerprint ?? (await coordinator.refresh())?.fingerprint ?? "";
    const res = await call(rs, `${base}/action`, { params, fingerprint: fp }, { "x-viewer-key": keys[viewer]! });
    return { status: res.status, out: JSON.parse(res.body) as Record<string, unknown> };
  };
}
