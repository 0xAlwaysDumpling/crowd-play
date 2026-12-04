import { describe, expect, it } from "vitest";
import { FakeClock, FakeDeviceAdapter, type OwnerIdentity } from "./index.js";

const room: OwnerIdentity = { kind: "room", id: "r1" };
const other: OwnerIdentity = { kind: "agent", id: "a1" };

describe("FakeDeviceAdapter follows the contract rules", () => {
  it("requires ownership for observe and commands", async () => {
    const d = new FakeDeviceAdapter();
    expect(await d.observe(room)).toMatchObject({ ok: false, error: { code: "not-owner" } });
    expect(await d.tap(room, { x: 1, y: 1 })).toMatchObject({ ok: false, error: { code: "not-owner" } });
    await d.acquireOwnership(room);
    expect(await d.acquireOwnership(other)).toMatchObject({ ok: false, error: { code: "not-owner" } });
    expect((await d.observe(room)).ok).toBe(true);
  });

  it("rejects commands under STOP but still allows observe", async () => {
    const d = new FakeDeviceAdapter();
    await d.acquireOwnership(room);
    await d.setStopState(true);
    expect(await d.tap(room, { x: 1, y: 1 })).toMatchObject({ ok: false, error: { code: "stop-engaged" } });
    expect((await d.observe(room)).ok).toBe(true);
    expect(d.executed).toHaveLength(0);
  });

  it("refuses revoke while a command is in flight", async () => {
    const d = new FakeDeviceAdapter({ holdCommands: true });
    await d.acquireOwnership(room);
    const pending = d.tap(room, { x: 1, y: 1 });
    expect(await d.revokeOwnership()).toMatchObject({ ok: false, error: { code: "command-in-flight" } });
    d.completePending({ confirmation: "unconfirmed" });
    expect(await pending).toEqual({ ok: true, value: { accepted: true, confirmation: "unconfirmed" } });
    expect(await d.revokeOwnership()).toEqual({ ok: true, value: { owner: null, commandInFlight: false } });
  });

  it("returns unsupported-operation with no side effect", async () => {
    const d = new FakeDeviceAdapter({ supported: ["acquireOwnership", "observe"] });
    await d.acquireOwnership(room);
    const before = d.sideEffectCount();
    expect(await d.tap(room, { x: 1, y: 1 })).toMatchObject({ ok: false, error: { code: "unsupported-operation" } });
    expect(d.sideEffectCount()).toBe(before);
    expect(d.executed).toHaveLength(0);
  });

  it("applies scripted outcomes and injected failures", async () => {
    const clock = new FakeClock(1000);
    const d = new FakeDeviceAdapter({
      clock,
      commandOutcome: () => ({ confirmation: "confirmed", nextScreen: { fingerprint: "battery", uiSummary: "Battery" } }),
    });
    await d.acquireOwnership(room);
    await d.tap(room, { x: 1, y: 1 });
    const obs = await d.observe(room);
    expect(obs).toMatchObject({ ok: true, value: { fingerprint: "battery", timestamp: 1000 } });
    d.failNext("observe", "observation-unavailable");
    expect(await d.observe(room)).toMatchObject({ ok: false, error: { code: "observation-unavailable" } });
    expect((await d.observe(room)).ok).toBe(true);
  });

  it("FakeClock fires timers in order only when advanced", () => {
    const clock = new FakeClock();
    const fired: number[] = [];
    clock.setTimer(20, () => fired.push(20));
    const cancel = clock.setTimer(5, () => fired.push(5));
    clock.setTimer(10, () => fired.push(10));
    cancel();
    clock.advance(15);
    expect(fired).toEqual([10]);
    clock.advance(10);
    expect(fired).toEqual([10, 20]);
    expect(clock.now()).toBe(25);
  });
});
