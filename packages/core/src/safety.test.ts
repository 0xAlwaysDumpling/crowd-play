import { describe, expect, it } from "vitest";
import { FakeDeviceAdapter, type Observation, type OwnerIdentity } from "@phone-harness/adapter-contract";
import { classifyResult, screenChanged } from "./classifier.js";
import { InMemoryMarkerStore, RoomHolds } from "./holds.js";
import { DEFAULT_SETTINGS, type ActionRequest } from "./models.js";
import { PolicyEngine, decidePolicy } from "./policy.js";

const room: OwnerIdentity = { kind: "room", id: "r1" };
const tap = (x = 10): ActionRequest => ({ id: "a", viewerId: "v", params: { kind: "tap", point: { x, y: 10 } }, viewerFingerprint: "f", receivedAt: 0 });
const obs = (fingerprint: string): Observation => ({ screenshot: new Uint8Array(), uiSummary: "", fingerprint, timestamp: 0 });

describe("RoomHolds", () => {
  async function setup() {
    const adapter = new FakeDeviceAdapter({ holdCommands: true });
    const markers = new InMemoryMarkerStore();
    const holds = new RoomHolds(adapter, room, markers, () => 1);
    await holds.acquire();
    return { adapter, markers, holds };
  }

  it("persists the ownership marker before acquiring and clears it on release", async () => {
    const { markers, holds } = await setup();
    expect(markers.marker?.owner).toEqual(room);
    await holds.release();
    expect(markers.marker).toBeNull();
  });

  it("STOP blocks immediately, survives Takeover, and only the Host clears it", async () => {
    const { adapter, holds } = await setup();
    const stopping = holds.engageStop();
    expect(holds.blockedReason()?.flag).toBe("stop");
    await stopping;
    expect(await adapter.getStopState()).toEqual({ ok: true, value: true });
    expect((await holds.takeover()).ok).toBe(true);
    await holds.releaseTakeover();
    expect(holds.snapshot().stop).toBe(true);
    await holds.clearStop();
    expect(holds.snapshot().stop).toBe(false);
  });

  it("refuses Takeover while a command is in flight and leaves ownership alone", async () => {
    const { adapter, holds } = await setup();
    const pending = adapter.tap(room, { x: 1, y: 1 });
    const r = await holds.takeover();
    expect(r).toMatchObject({ ok: false, reason: "command-in-flight" });
    expect(holds.snapshot().takeover).toBe(false);
    expect((await adapter.getOwnership())).toMatchObject({ ok: true, value: { owner: room } });
    adapter.completePending();
    await pending;
    expect((await holds.takeover()).ok).toBe(true);
    expect(holds.blockedReason()?.flag).toBe("takeover");
  });

  it("resumes after Takeover only on explicit release, then needs a fresh observation", async () => {
    const { holds } = await setup();
    await holds.takeover();
    expect(holds.blockedReason()?.flag).toBe("takeover");
    expect(await holds.releaseTakeover()).toBe(true);
    expect(holds.blockedReason()?.flag).toBe("uncertain");
    holds.observationSucceeded();
    expect(holds.blockedReason()).toBeNull();
  });

  it("requires a fresh observation after the last failure clears", async () => {
    const { holds } = await setup();
    holds.setFailure("usb-disconnected");
    holds.setFailure("phone-locked");
    expect(holds.blockedReason()?.message).toMatch(/disconnected/);
    holds.clearFailure("usb-disconnected");
    expect(holds.blockedReason()).toMatchObject({ flag: "failure", message: expect.stringMatching(/locked/) });
    holds.clearFailure("phone-locked");
    expect(holds.blockedReason()?.flag).toBe("uncertain");
  });

  it("detects a crash from a leftover or unreadable marker", async () => {
    const markers = new InMemoryMarkerStore();
    markers.marker = { owner: room, setAt: 0 };
    const holds = new RoomHolds(new FakeDeviceAdapter(), room, markers, () => 1);
    expect(await holds.detectCrash()).toBe(true);
    expect(holds.blockedReason()?.flag).toBe("crash");
    await holds.resumeAfterCrash();
    expect(holds.blockedReason()?.flag).toBe("uncertain");

    const corrupt = new InMemoryMarkerStore();
    corrupt.corrupt = true;
    const h2 = new RoomHolds(new FakeDeviceAdapter(), room, corrupt, () => 1);
    expect(await h2.detectCrash()).toBe(true);
  });
});

describe("Policy", () => {
  const ctx = { settings: DEFAULT_SETTINGS, owner: room, stopEngaged: false };

  it("accepts allowed actions while the room owns the phone", () => {
    expect(decidePolicy(tap(), room, ctx)).toEqual({ accepted: true });
  });

  it("rejects with a reason for STOP, disallowed kinds, bad input, and lost ownership", () => {
    expect(decidePolicy(tap(), room, { ...ctx, stopEngaged: true })).toMatchObject({ accepted: false });
    const agent: ActionRequest = { ...tap(), params: { kind: "agent-task", instruction: "open settings" } };
    expect(decidePolicy(agent, room, ctx)).toMatchObject({ accepted: false, reason: expect.stringContaining("not allowed") });
    expect(decidePolicy(tap(-5), room, ctx)).toMatchObject({ accepted: false });
    expect(decidePolicy(tap(), room, { ...ctx, owner: { kind: "agent", id: "x" } })).toMatchObject({ accepted: false });
  });

  it("gives agent tasks the same checks once allowed", () => {
    const settings = { ...DEFAULT_SETTINGS, allowedActions: [...DEFAULT_SETTINGS.allowedActions, "agent-task" as const] };
    const agent: ActionRequest = { ...tap(), params: { kind: "agent-task", instruction: "open settings" } };
    expect(decidePolicy(agent, room, { ...ctx, settings })).toEqual({ accepted: true });
    expect(decidePolicy(agent, room, { ...ctx, settings, stopEngaged: true })).toMatchObject({ accepted: false });
  });

  it("fails closed when the adapter cannot report state", async () => {
    const adapter = new FakeDeviceAdapter();
    await adapter.acquireOwnership(room);
    adapter.failNext("getOwnership", "unknown");
    const engine = new PolicyEngine(adapter, room, () => DEFAULT_SETTINGS);
    expect(await engine.check(tap())).toMatchObject({ accepted: false });
    expect(await engine.check(tap())).toEqual({ accepted: true });
  });
});

describe("classifyResult", () => {
  const base = {
    freshObservationObtained: true,
    stopEngagedMidFlight: false,
    before: obs("a"),
    after: obs("b"),
    expectedChangeVerified: true as boolean | null,
  };
  const confirmed = { receipt: { accepted: true, confirmation: "confirmed" as const } };

  it("succeeds only with a verified screen change", () => {
    expect(classifyResult({ ...base, command: confirmed })).toBe("succeeded");
    expect(classifyResult({ ...base, command: confirmed, expectedChangeVerified: false })).toBe("uncertain");
    expect(classifyResult({ ...base, command: confirmed, after: null, expectedChangeVerified: null })).toBe("uncertain");
  });

  it("fails when nothing could have run", () => {
    expect(classifyResult({ ...base, freshObservationObtained: false, command: null })).toBe("failed");
    expect(classifyResult({ ...base, command: { error: "stop-engaged" } })).toBe("failed");
    expect(classifyResult({ ...base, command: { receipt: { accepted: false, confirmation: "definitively-failed" } } })).toBe("failed");
  });

  it("is uncertain for STOP mid-flight unless confirmed, and for unknown errors", () => {
    const unconfirmed = { receipt: { accepted: true, confirmation: "unconfirmed" as const } };
    expect(classifyResult({ ...base, command: unconfirmed, stopEngagedMidFlight: true })).toBe("uncertain");
    expect(classifyResult({ ...base, command: { error: "unknown" } })).toBe("uncertain");
  });

  it("screenChanged compares fingerprints, then pixels for overlays the tree misses", () => {
    expect(screenChanged(obs("a"), obs("a"))).toBe(false);
    expect(screenChanged({ ...obs("a"), pixelHash: "p1" }, { ...obs("a"), pixelHash: "p2" })).toBe(true);
    expect(screenChanged({ ...obs("a"), pixelHash: "p1" }, { ...obs("a"), pixelHash: "p1" })).toBe(false);
    expect(screenChanged({ ...obs("a"), pixelHash: "p1" }, obs("a"))).toBe(false);
    expect(screenChanged(obs("a"), obs("b"))).toBe(true);
    expect(screenChanged(null, obs("b"))).toBeNull();
  });
});
