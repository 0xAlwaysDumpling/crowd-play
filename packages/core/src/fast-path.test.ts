import { describe, expect, it } from "vitest";
import { FakeClock, FakeDeviceAdapter, type OwnerIdentity } from "@phone-harness/adapter-contract";
import { AdmissionController } from "./admission.js";
import { Coordinator, type CoordinatorEvent } from "./coordinator.js";
import { FrameWatch, type ScreenMark, type ScreenSnapshot, type ScreenWatch, signaturesDiffer } from "./frame-watch.js";
import { InMemoryMarkerStore, RoomHolds } from "./holds.js";
import { DEFAULT_SETTINGS, type ActionRequest, type ProofRecord } from "./models.js";
import { PolicyEngine } from "./policy.js";

const room: OwnerIdentity = { kind: "room", id: "r1" };

/** A live screen on the test clock: `move()` is a change on the phone. */
class LiveWatch implements ScreenWatch {
  seq = 1;
  changeAt = Number.NEGATIVE_INFINITY;
  alive = true;
  stillWaits = 0;
  constructor(private readonly clock: FakeClock) {}
  move(): void {
    this.seq++;
    this.changeAt = this.clock.now();
  }
  mark(): ScreenMark | null {
    return this.alive ? { seq: this.seq, hash: `h${this.seq}` } : null;
  }
  unchangedSince(m: ScreenMark): boolean {
    return this.alive && m.seq === this.seq;
  }
  snapshot(): ScreenSnapshot | null {
    const mark = this.mark();
    return mark ? { mark, data: new Uint8Array([this.seq]), mimeType: "image/jpeg", at: this.clock.now() } : null;
  }
  lastChangeAt(): number {
    return this.changeAt;
  }
  async waitUntilStill(): Promise<boolean> {
    this.stillWaits++;
    this.clock.advance(400);
    return true;
  }
}

async function setup(o: { moves?: boolean; backgroundLookMs?: number } = {}) {
  const clock = new FakeClock(10_000);
  const watch = new LiveWatch(clock);
  const adapter = new FakeDeviceAdapter({
    clock,
    commandOutcome: () => {
      if (o.moves ?? true) watch.move();
      return { confirmation: "confirmed" };
    },
  });
  const holds = new RoomHolds(adapter, room, new InMemoryMarkerStore(), () => clock.now());
  await holds.acquire();
  const admission = new AdmissionController(clock, 30_000);
  admission.setMode("anarchy");
  const proofs: ProofRecord[] = [];
  const events: CoordinatorEvent[] = [];
  const coordinator = new Coordinator({
    adapter,
    room,
    holds,
    policy: new PolicyEngine(adapter, room, () => DEFAULT_SETTINGS),
    admission,
    proofs: { save: async (p) => void proofs.push(p) },
    clock,
    onEvent: (e) => events.push(e),
    watch,
    backgroundLookMs: o.backgroundLookMs ?? 60_000,
  });
  const observes = () => adapter.calls.filter((c) => c.op === "observe").length;
  const sent = () => adapter.calls.filter((c) => c.op === "tap").length;
  return { clock, adapter, watch, holds, coordinator, proofs, events, observes, sent };
}

let n = 0;
const tap = (receivedAt: number): ActionRequest => ({
  id: `f${++n}`,
  viewerId: "v1",
  params: { kind: "tap", point: { x: 10, y: 20 } },
  viewerFingerprint: "anything",
  receivedAt,
});

describe("Coordinator fast path (live screen)", () => {
  it("sends without reading the UI, and judges the result from the frames", async () => {
    const s = await setup();
    const r = await s.coordinator.submit(tap(s.clock.now()));
    expect(r).toMatchObject({ status: "completed", result: "succeeded" });
    expect(s.observes()).toBe(0);
    expect(s.sent()).toBe(1);
    const p = s.proofs[0]!;
    expect(p.before?.pixelHash).toBe("frame:h1");
    expect(p.after?.pixelHash).toBe("frame:h2");
    expect(p.timings).toMatchObject({ path: "frames", checkedMs: 0, sentMs: 0, settledMs: 400 });
  });

  it("lets a touch through on a screen that moves by itself", async () => {
    const s = await setup();
    s.watch.move();
    s.clock.advance(100);
    expect(await s.coordinator.submit(tap(s.clock.now()))).toMatchObject({ status: "completed", result: "succeeded" });
    // Still moving (a video, a spinner): the next touch goes through too.
    s.clock.advance(1000);
    s.watch.move();
    expect(await s.coordinator.submit(tap(s.clock.now()))).toMatchObject({ status: "completed" });
    expect(s.sent()).toBe(2);
  });

  it("refuses a touch made just before an earlier action moved the screen", async () => {
    const s = await setup();
    await s.coordinator.submit(tap(s.clock.now()));
    // Made just after the first tap went out: the friend was looking at the old screen.
    const late = tap(s.clock.now() - 100);
    expect(await s.coordinator.submit(late)).toMatchObject({ status: "rejected", stage: "screen-changed" });
    s.clock.advance(1000);
    expect(await s.coordinator.submit(tap(s.clock.now()))).toMatchObject({ status: "completed" });
  });

  it("drops a queued touch when the action before it changed the screen", async () => {
    const s = await setup();
    const at = s.clock.now();
    const first = s.coordinator.submit(tap(at));
    const second = s.coordinator.submit(tap(at + 50));
    expect(await first).toMatchObject({ status: "completed", result: "succeeded" });
    expect(await second).toMatchObject({ status: "rejected", stage: "screen-changed" });
    expect(s.sent()).toBe(1);
  });

  it("an action that changes nothing is uncertain, but the live screen lets the next one through", async () => {
    const s = await setup({ moves: false });
    expect(await s.coordinator.submit(tap(s.clock.now()))).toMatchObject({ status: "completed", result: "uncertain" });
    expect(s.holds.blockedReason()?.flag).toBe("uncertain");
    expect(await s.coordinator.submit(tap(s.clock.now()))).toMatchObject({ status: "completed" });
    expect(s.sent()).toBe(2);
  });

  it("reads the UI when the live screen is not live", async () => {
    const s = await setup();
    s.watch.alive = false;
    s.adapter.setScreen({ fingerprint: "anything", uiSummary: "" });
    await s.coordinator.submit(tap(s.clock.now()));
    expect(s.observes()).toBeGreaterThan(0);
    expect(s.proofs[0]?.timings?.path).toBe("ui");
  });

  it("reads the UI in the background once the room is quiet", async () => {
    const s = await setup({ backgroundLookMs: 5 });
    await s.coordinator.submit(tap(s.clock.now()));
    await new Promise((r) => setTimeout(r, 30));
    expect(s.observes()).toBe(1);
    expect(s.events.filter((e) => e.type === "observation")).toHaveLength(1);
    s.coordinator.dispose();
  });

  it("a touch waits for a background look already reading the phone instead of colliding", async () => {
    const s = await setup({ backgroundLookMs: 5 });
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const observe = s.adapter.observe.bind(s.adapter);
    s.adapter.observe = async (as) => {
      await held;
      return observe(as);
    };
    await s.coordinator.submit(tap(s.clock.now()));
    await new Promise((r) => setTimeout(r, 30)); // the look is now reading
    s.clock.advance(2000);
    const second = s.coordinator.submit(tap(s.clock.now()));
    await new Promise((r) => setTimeout(r, 20));
    expect(s.sent()).toBe(1);
    release();
    expect(await second).toMatchObject({ status: "completed" });
    expect(s.sent()).toBe(2);
    s.coordinator.dispose();
  });
});

describe("FrameWatch signatures", () => {
  it("treats small differences as the same picture and real ones as a change", () => {
    expect(signaturesDiffer(new Uint8Array([100, 100, 100]), new Uint8Array([104, 98, 101]))).toBe(false);
    expect(signaturesDiffer(new Uint8Array([100, 100, 100]), new Uint8Array([100, 160, 100]))).toBe(true);
    expect(signaturesDiffer(new Uint8Array(100).fill(100), new Uint8Array(100).fill(110))).toBe(true);
  });

  it("does not count encoder noise as a change", () => {
    let t = 0;
    const w = new FrameWatch({ now: () => t, signature: (d) => new Uint8Array([d[0]! * 10]) });
    w.push(new Uint8Array([5, 1]));
    const m = w.mark()!;
    t += 100;
    w.push(new Uint8Array([5, 2])); // different bytes, same picture
    expect(w.unchangedSince(m)).toBe(true);
    t += 100;
    w.push(new Uint8Array([9, 2]));
    expect(w.unchangedSince(m)).toBe(false);
    expect(w.lastChangeAt()).toBe(200);
    expect(w.snapshot()?.data).toEqual(new Uint8Array([9, 2]));
  });
});
