import { describe, expect, it } from "vitest";
import { FakeClock, FakeDeviceAdapter, type OwnerIdentity } from "@phone-harness/adapter-contract";
import { InMemoryMarkerStore, RoomHolds } from "./holds.js";
import { RecoveryManager, type RecoveryProbes, type SharingRecheck } from "./recovery.js";

const room: OwnerIdentity = { kind: "room", id: "r1" };

function setup() {
  const clock = new FakeClock();
  const holds = new RoomHolds(new FakeDeviceAdapter({ clock }), room, new InMemoryMarkerStore(), () => clock.now());
  const probe = { usb: true as boolean | null, locked: false as boolean | null, runner: true as boolean | null, sharing: null as SharingRecheck | null };
  const probes: RecoveryProbes = {
    usbConnected: async () => probe.usb,
    phoneLocked: async () => probe.locked,
    runnerUp: async () => probe.runner,
    sharing: async () => probe.sharing,
  };
  let refreshes = 0;
  const rm = new RecoveryManager(probes, holds, clock, async () => {
    refreshes++;
    holds.observationSucceeded();
  });
  return { rm, holds, probe, clock, refreshes: () => refreshes };
}

describe("RecoveryManager", () => {
  it("pauses the room on a USB disconnect and requires a fresh observation after reconnect", async () => {
    const { rm, holds, probe, refreshes } = setup();
    probe.usb = false;
    const s = await rm.tick();
    expect(s.causes).toEqual(["usb-disconnected"]);
    expect(s.guidance[0]?.correctiveAction).toMatch(/USB cable/);
    expect(holds.blockedReason()?.flag).toBe("failure");
    probe.usb = true;
    await rm.tick();
    expect(refreshes()).toBe(1);
    expect(holds.blockedReason()).toBeNull();
  });

  it("does not report a lock or runner problem while the cable is out", async () => {
    const { rm, probe } = setup();
    probe.usb = false;
    probe.runner = false;
    probe.locked = true;
    expect((await rm.tick()).causes).toEqual(["usb-disconnected"]);
  });

  it("shows provider-specific guidance when the sharing path becomes unreachable", async () => {
    const { rm, probe, holds } = setup();
    probe.sharing = {
      ready: false,
      guidance: [{ provider: "ngrok", failed: "tunnel-active", title: 'ngrok: "Tunnel active" check failed', correctiveAction: "Restart ngrok." }],
    };
    const s = await rm.tick();
    expect(s.causes).toEqual(["sharing-unreachable"]);
    expect(s.guidance[0]).toMatchObject({ failed: "ngrok:tunnel-active", correctiveAction: "Restart ngrok." });
    probe.sharing = { ready: true, guidance: [] };
    await rm.tick();
    expect(holds.failureCauses()).toEqual([]);
  });

  it("leaves state alone when a probe cannot answer", async () => {
    const { rm, probe, holds } = setup();
    probe.runner = false;
    await rm.tick();
    probe.runner = null;
    await rm.tick();
    expect(holds.failureCauses()).toEqual(["runner-stopped"]);
  });

  it("polls on its interval", async () => {
    const { rm, probe, clock, holds } = setup();
    rm.start();
    probe.locked = true;
    clock.advance(5_000);
    await new Promise((r) => setTimeout(r, 0));
    expect(holds.failureCauses()).toEqual(["phone-locked"]);
    rm.stop();
  });
});
