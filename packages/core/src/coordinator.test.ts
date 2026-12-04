import { describe, expect, it } from "vitest";
import { FakeClock, FakeDeviceAdapter, type FakeAdapterOptions, type OwnerIdentity } from "@phone-harness/adapter-contract";
import { AdmissionController } from "./admission.js";
import { Coordinator, type CoordinatorEvent } from "./coordinator.js";
import { InMemoryMarkerStore, RoomHolds } from "./holds.js";
import { DEFAULT_SETTINGS, type ActionRequest, type ProofRecord, type Settings } from "./models.js";
import { PolicyEngine } from "./policy.js";

const room: OwnerIdentity = { kind: "room", id: "r1" };
let seq = 0;
const tapReq = (viewerId: string, fingerprint = "screen-0"): ActionRequest => ({
  id: `q${++seq}`,
  viewerId,
  params: { kind: "tap", point: { x: 10, y: 20 } },
  viewerFingerprint: fingerprint,
  receivedAt: 0,
});

async function setup(opts: FakeAdapterOptions = {}, settings: Settings = DEFAULT_SETTINGS) {
  const clock = new FakeClock(1000);
  let n = 0;
  const adapter = new FakeDeviceAdapter({
    clock,
    commandOutcome: () => ({ confirmation: "confirmed", nextScreen: { fingerprint: `screen-${++n}`, uiSummary: "next" } }),
    ...opts,
  });
  const holds = new RoomHolds(adapter, room, new InMemoryMarkerStore(), () => clock.now());
  await holds.acquire();
  const admission = new AdmissionController(clock, 30_000);
  const proofs: ProofRecord[] = [];
  const events: CoordinatorEvent[] = [];
  const coordinator = new Coordinator({
    adapter,
    room,
    holds,
    policy: new PolicyEngine(adapter, room, () => settings),
    admission,
    proofs: { save: async (p) => void proofs.push(p) },
    clock,
    onEvent: (e) => events.push(e),
    settle: { retries: 2, delayMs: 0, sleep: async () => {} },
  });
  return { clock, adapter, holds, admission, coordinator, proofs, events };
}

describe("AdmissionController", () => {
  it("defaults to turn mode and passes the turn in queue order when time runs out", () => {
    const clock = new FakeClock();
    const a = new AdmissionController(clock, 10_000);
    expect(a.currentMode()).toBe("turn");
    a.addViewer("v1");
    a.addViewer("v2");
    a.addViewer("v3");
    expect(a.decide(a.ticket("v2"))).toEqual({ accepted: false, reason: "It is not your turn yet." });
    clock.advance(10_000);
    expect(a.turnState()).toMatchObject({ holder: "v2", queue: ["v3", "v1"] });
    clock.advance(10_000);
    expect(a.turnState().holder).toBe("v3");
  });

  it("keeps the turn when nobody is waiting, and hands it on when the holder leaves", () => {
    const clock = new FakeClock();
    const a = new AdmissionController(clock, 10_000);
    a.addViewer("v1");
    clock.advance(30_000);
    expect(a.turnState().holder).toBe("v1");
    a.addViewer("v2");
    a.removeViewer("v1");
    expect(a.turnState()).toMatchObject({ holder: "v2", queue: [] });
  });

  it("anarchy admits everyone; a ticket keeps the mode from when it was taken", () => {
    const a = new AdmissionController(new FakeClock(), 10_000);
    a.addViewer("v1");
    const early = a.ticket("v2");
    a.setMode("anarchy");
    expect(a.decide(early)).toMatchObject({ accepted: false });
    expect(a.decide(a.ticket("v2"))).toEqual({ accepted: true });
  });
});

describe("Coordinator pipeline", () => {
  it("runs policy, admission, observation, execution, and records before/after proof", async () => {
    const { coordinator, admission, proofs, adapter, clock } = await setup();
    admission.addViewer("v1");
    const out = await coordinator.submit(tapReq("v1"));
    expect(out).toMatchObject({ status: "completed", result: "succeeded" });
    expect(adapter.executed).toHaveLength(1);
    const p = proofs[0]!;
    expect(p.before?.fingerprint).toBe("screen-0");
    expect(p.after?.fingerprint).toBe("screen-1");
    expect(p.elapsedMs).toBe((p.after?.timestamp ?? 0) - p.timestamp);
    expect(p.timestamp).toBe(clock.now());
  });

  it("rejects other Viewers in turn mode without touching the phone", async () => {
    const { coordinator, admission, adapter } = await setup();
    admission.addViewer("v1");
    admission.addViewer("v2");
    expect(await coordinator.submit(tapReq("v2"))).toMatchObject({ status: "rejected", stage: "admission" });
    expect(adapter.executed).toHaveLength(0);
  });

  it("rejects a stale screen and reports the current fingerprint", async () => {
    const { coordinator, admission, adapter } = await setup();
    admission.setMode("anarchy");
    adapter.setScreen({ fingerprint: "moved", uiSummary: "" });
    expect(await coordinator.submit(tapReq("v1", "screen-0"))).toMatchObject({
      status: "rejected",
      stage: "screen-changed",
      currentFingerprint: "moved",
    });
    expect(adapter.executed).toHaveLength(0);
  });

  it("fails without executing when the fresh observation is unavailable", async () => {
    const { coordinator, admission, adapter, proofs } = await setup();
    admission.setMode("anarchy");
    adapter.failNext("observe", "observation-unavailable");
    expect(await coordinator.submit(tapReq("v1"))).toMatchObject({ status: "completed", result: "failed" });
    expect(adapter.executed).toHaveLength(0);
    expect(proofs[0]?.elapsedMs).toBeNull();
  });

  it("marks a successful receipt with no screen change as uncertain, never retries, and blocks until refreshed", async () => {
    const { coordinator, admission, adapter, holds, events } = await setup({ commandOutcome: () => ({ confirmation: "confirmed" }) });
    admission.setMode("anarchy");
    expect(await coordinator.submit(tapReq("v1"))).toMatchObject({ result: "uncertain" });
    expect(adapter.executed).toHaveLength(1);
    expect(events.some((e) => e.type === "uncertain")).toBe(true);
    expect(await coordinator.submit(tapReq("v1"))).toMatchObject({ status: "rejected", stage: "gate" });
    expect(adapter.executed).toHaveLength(1);
    await coordinator.refresh();
    expect(holds.blockedReason()).toBeNull();
  });

  it("looks again while the screen is still animating, without resending the command", async () => {
    let looks = 0;
    const { coordinator, admission, adapter } = await setup({ commandOutcome: () => ({ confirmation: "confirmed" }) });
    admission.setMode("anarchy");
    const realObserve = adapter.observe.bind(adapter);
    adapter.observe = async (as) => {
      // The change appears on the third look after the command.
      if (adapter.executed.length > 0 && ++looks === 3) adapter.setScreen({ fingerprint: "control-center", uiSummary: "" });
      return realObserve(as);
    };
    expect(await coordinator.submit(tapReq("v1"))).toMatchObject({ status: "completed", result: "succeeded" });
    expect(adapter.executed).toHaveLength(1);
    expect(looks).toBe(3);
  });

  it("reports an in-flight action as uncertain when STOP is pressed mid-flight", async () => {
    const { coordinator, admission, adapter, holds } = await setup({ holdCommands: true });
    admission.setMode("anarchy");
    const pending = coordinator.submit(tapReq("v1"));
    await new Promise((r) => setTimeout(r, 0));
    while (!adapter.hasPendingCommand()) await new Promise((r) => setTimeout(r, 0));
    await holds.engageStop();
    adapter.completePending({ confirmation: "unconfirmed", nextScreen: { fingerprint: "x", uiSummary: "" } });
    expect(await pending).toMatchObject({ result: "uncertain" });
    expect(await coordinator.submit(tapReq("v1", "x"))).toMatchObject({ status: "rejected", stage: "gate" });
  });

  it("rejects agent tasks with no AI provider", async () => {
    const settings = { ...DEFAULT_SETTINGS, allowedActions: [...DEFAULT_SETTINGS.allowedActions, "agent-task" as const] };
    const { coordinator, admission } = await setup({}, settings);
    admission.setMode("anarchy");
    const req: ActionRequest = { ...tapReq("v1"), params: { kind: "agent-task", instruction: "open battery" } };
    expect(await coordinator.submit(req)).toMatchObject({ status: "rejected", stage: "agent" });
  });

  it("emits the request's params on the result event of a completed swipe (swipe-night 6.1)", async () => {
    const { coordinator, admission, events } = await setup();
    admission.setMode("anarchy");
    const params = { kind: "swipe" as const, from: { x: 293, y: 422 }, to: { x: 98, y: 422 }, durationMs: 300 };
    const req: ActionRequest = { ...tapReq("v1"), params };
    expect(await coordinator.submit(req)).toMatchObject({ status: "completed", result: "succeeded" });
    const result = events.find((e) => e.type === "result");
    expect(result).toMatchObject({ type: "result", viewerId: "v1", params });
  });
  it("processes requests one at a time in receipt order", async () => {
    const { coordinator, admission, proofs } = await setup();
    admission.setMode("anarchy");
    const a = coordinator.submit(tapReq("v1", "screen-0"));
    const b = coordinator.submit(tapReq("v2", "screen-1"));
    await Promise.all([a, b]);
    expect(proofs.map((p) => p.before?.fingerprint)).toEqual(["screen-0", "screen-1"]);
  });
});
