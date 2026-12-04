import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeClock, FakeDeviceAdapter, type OwnerIdentity } from "@phone-harness/adapter-contract";
import { AdmissionController } from "./admission.js";
import { Coordinator, type CoordinatorEvent } from "./coordinator.js";
import { FrameWatch, type ScreenMark, type ScreenWatch } from "./frame-watch.js";
import { InMemoryMarkerStore, RoomHolds } from "./holds.js";
import { DEFAULT_SETTINGS, type ActionRequest, type ProofRecord } from "./models.js";
import { PolicyEngine } from "./policy.js";

const A = new Uint8Array([1, 2, 3]);
const B = new Uint8Array([4, 5, 6]);

describe("FrameWatch", () => {
  let t = 0;
  beforeEach(() => {
    vi.useFakeTimers();
    t = 0;
  });
  afterEach(() => vi.useRealTimers());
  const advance = async (ms: number) => {
    t += ms;
    await vi.advanceTimersByTimeAsync(ms);
  };
  /** Feeds `frame` every 100 ms for `ms`. */
  const stream = async (w: FrameWatch, frame: Uint8Array, ms: number) => {
    for (let i = 0; i < ms; i += 100) {
      w.push(frame);
      await advance(100);
    }
  };

  it("has no mark and never says unchanged without frames", () => {
    const w = new FrameWatch({ now: () => t });
    expect(w.mark()).toBeNull();
    expect(w.unchangedSince({ seq: 0, hash: "" })).toBe(false);
  });

  it("says unchanged only while equal frames keep arriving", async () => {
    const w = new FrameWatch({ now: () => t, aliveMs: 500 });
    await stream(w, A, 300);
    const m = w.mark() as ScreenMark;
    await stream(w, A, 1000);
    expect(w.unchangedSince(m)).toBe(true);
    // The stream stalls: no evidence any more.
    await advance(600);
    expect(w.unchangedSince(m)).toBe(false);
  });

  it("a different frame breaks every earlier mark, even if the screen comes back", async () => {
    const w = new FrameWatch({ now: () => t });
    await stream(w, A, 300);
    const m = w.mark() as ScreenMark;
    await stream(w, B, 100);
    await stream(w, A, 300);
    expect(w.unchangedSince(m)).toBe(false);
  });

  it("detach breaks marks", async () => {
    const w = new FrameWatch({ now: () => t });
    await stream(w, A, 300);
    const m = w.mark() as ScreenMark;
    w.detach();
    w.push(A);
    expect(w.unchangedSince(m)).toBe(false);
  });

  it("waits for a change that starts after the call, then for it to stop", async () => {
    const w = new FrameWatch({ now: () => t });
    await stream(w, A, 500);
    let done: boolean | null = null;
    void w.waitUntilStill({ minMs: 300, quietMs: 300 }).then((v) => (done = v));
    await stream(w, A, 100);
    // The gesture's animation, starting 100 ms in: every frame differs.
    for (let i = 0; i < 4; i++) await stream(w, new Uint8Array([9, i]), 100);
    expect(done).toBeNull();
    await stream(w, B, 500);
    expect(done).toBe(true);
    expect(t).toBeGreaterThanOrEqual(500 + 100 + 400 + 300);
  });

  it("resolves at minMs plus the quiet window when nothing moves", async () => {
    const w = new FrameWatch({ now: () => t });
    await stream(w, A, 500);
    let done: boolean | null = null;
    void w.waitUntilStill({ minMs: 300, quietMs: 300 }).then((v) => (done = v));
    await stream(w, A, 400);
    expect(done).toBe(true);
  });

  it("gives up at maxMs on a screen that never stops", async () => {
    const w = new FrameWatch({ now: () => t });
    let done: boolean | null = null;
    void w.waitUntilStill({ maxMs: 1000 }).then((v) => (done = v));
    for (let i = 0; i < 12; i++) await stream(w, i % 2 ? A : B, 100);
    expect(done).toBe(false);
  });

  it("returns false after a short pause when there are no frames", async () => {
    const w = new FrameWatch({ now: () => t });
    let done: boolean | null = null;
    void w.waitUntilStill().then((v) => (done = v));
    await advance(700);
    expect(done).toBe(false);
  });
});

// ---- Coordinator with a live screen -------------------------------------------------

const room: OwnerIdentity = { kind: "room", id: "r1" };

/** A scripted live screen: `move()` is a change on the phone. */
class ScriptedWatch implements ScreenWatch {
  seq = 0;
  stillWaits = 0;
  alive = true;
  move(): void {
    this.seq++;
  }
  mark(): ScreenMark | null {
    return this.alive ? { seq: this.seq, hash: "h" } : null;
  }
  unchangedSince(m: ScreenMark): boolean {
    return this.alive && m.seq === this.seq;
  }
  async waitUntilStill(): Promise<boolean> {
    this.stillWaits++;
    return true;
  }
}

async function setup(changesScreen = true) {
  const clock = new FakeClock(1000);
  const watch = new ScriptedWatch();
  let n = 0;
  const adapter = new FakeDeviceAdapter({
    clock,
    commandOutcome: () => {
      if (changesScreen) watch.move();
      return changesScreen
        ? { confirmation: "confirmed", nextScreen: { fingerprint: `screen-${++n}`, uiSummary: "next" } }
        : { confirmation: "confirmed" };
    },
  });
  const holds = new RoomHolds(adapter, room, new InMemoryMarkerStore(), () => clock.now());
  await holds.acquire();
  const admission = new AdmissionController(clock, 30_000);
  admission.setMode("anarchy");
  const proofs: ProofRecord[] = [];
  const events: CoordinatorEvent[] = [];
  let saveGate: Promise<void> = Promise.resolve();
  const coordinator = new Coordinator({
    adapter,
    room,
    holds,
    policy: new PolicyEngine(adapter, room, () => DEFAULT_SETTINGS),
    admission,
    proofs: {
      save: async (p) => {
        events.push({ type: "observation", fingerprint: "SAVING", timestamp: 0 });
        await saveGate;
        proofs.push(p);
      },
    },
    clock,
    onEvent: (e) => events.push(e),
    settle: { retries: 2, delayMs: 0, sleep: async () => {} },
    watch,
  });
  const observes = () => adapter.calls.filter((c) => c.op === "observe").length;
  return { clock, adapter, watch, coordinator, proofs, events, observes, holdSaves: (p: Promise<void>) => (saveGate = p) };
}

let seq = 0;
const tap = (fingerprint: string): ActionRequest => ({
  id: `w${++seq}`,
  viewerId: "v1",
  params: { kind: "tap", point: { x: 10, y: 20 } },
  viewerFingerprint: fingerprint,
  receivedAt: 0,
});

describe("Coordinator with a live screen", () => {
  it("reuses the after-look as the next action's before-look when nothing moved", async () => {
    const s = await setup();
    const first = await s.coordinator.submit(tap("screen-0"));
    expect(first).toMatchObject({ status: "completed", result: "succeeded" });
    expect(s.observes()).toBe(2); // before + one after
    const second = await s.coordinator.submit(tap("screen-1"));
    expect(second).toMatchObject({ status: "completed", result: "succeeded" });
    expect(s.observes()).toBe(3); // reused before, one after
    expect(second.status === "completed" && second.proof.before?.fingerprint).toBe("screen-1");
  });

  it("looks again when the live screen moved since the last look", async () => {
    const s = await setup();
    await s.coordinator.submit(tap("screen-0"));
    s.watch.move(); // e.g. a notification slid in
    await s.coordinator.submit(tap("screen-1"));
    expect(s.observes()).toBe(4);
  });

  it("looks again when the live screen is not live, or the last look is too old", async () => {
    const s = await setup();
    await s.coordinator.submit(tap("screen-0"));
    s.watch.alive = false;
    await s.coordinator.submit(tap("screen-1"));
    expect(s.observes()).toBe(4);
    s.watch.alive = true;
    await s.coordinator.refresh();
    s.clock.advance(16_000);
    await s.coordinator.submit(tap("screen-2"));
    expect(s.observes()).toBe(5 + 2);
  });

  it("still rejects a stale request against a reused observation", async () => {
    const s = await setup();
    await s.coordinator.submit(tap("screen-0"));
    const r = await s.coordinator.submit(tap("screen-0"));
    expect(r).toMatchObject({ status: "rejected", stage: "screen-changed", currentFingerprint: "screen-1" });
    expect(s.observes()).toBe(2);
  });

  it("waits for the screen to settle, and looks only once when nothing moves after a tap", async () => {
    const s = await setup(false);
    const r = await s.coordinator.submit(tap("screen-0"));
    expect(r.status).toBe("completed");
    expect(s.watch.stillWaits).toBe(1);
    expect(s.observes()).toBe(2); // not 1 + 3 retries
  });

  it("tells the room where the command goes, then that it came back, before the result", async () => {
    const s = await setup();
    await s.coordinator.submit(tap("screen-0"));
    const types = s.events.map((e) => e.type);
    expect(types.indexOf("executing")).toBeLessThan(types.indexOf("executed"));
    expect(types.indexOf("executed")).toBeLessThan(types.indexOf("result"));
    expect(s.events.find((e) => e.type === "executing")).toMatchObject({ viewerId: "v1", action: { kind: "tap", point: { x: 10, y: 20 } } });
  });

  it("announces the result before the proof is written", async () => {
    const s = await setup();
    let release = () => {};
    s.holdSaves(new Promise<void>((r) => (release = r)));
    const run = s.coordinator.submit(tap("screen-0"));
    for (let i = 0; i < 20 && !s.events.some((e) => e.type === "result"); i++) await Promise.resolve();
    expect(s.events.some((e) => e.type === "result")).toBe(true);
    expect(s.proofs).toHaveLength(0);
    release();
    await run;
    expect(s.proofs).toHaveLength(1);
  });
});
