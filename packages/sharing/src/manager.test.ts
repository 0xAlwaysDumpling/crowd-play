import { describe, expect, it } from "vitest";
import { FakeReachabilityProbe, FakeSharingProvider, type SharingProviderId } from "@phone-harness/sharing-contract";
import { NOT_VALIDATED_SHARING_OPTIONS, SharingPathManager } from "./manager.js";

function setup() {
  const providers = {
    "tailscale-funnel": new FakeSharingProvider({ id: "tailscale-funnel" }),
    "cloudflare-tunnel": new FakeSharingProvider({ id: "cloudflare-tunnel" }),
    "localhost-run": new FakeSharingProvider({ id: "localhost-run" }),
    ngrok: new FakeSharingProvider({ id: "ngrok" }),
  };
  const probe = new FakeReachabilityProbe();
  const ended: [SharingProviderId, string][] = [];
  const m = new SharingPathManager({
    providers,
    probe,
    roomPort: 8780,
    otherLocalPorts: [8100, 9100],
    onExposureEnded: (p, r) => ended.push([p, r]),
  });
  return { m, providers, probe, ended };
}

describe("SharingPathManager", () => {
  it("offers every supported provider and lists the unvalidated options separately", () => {
    const { m } = setup();
    expect(m.offeredProviders().map((p) => p.id)).toEqual(["tailscale-funnel", "cloudflare-tunnel", "ngrok", "localhost-run"]);
    expect(NOT_VALIDATED_SHARING_OPTIONS.map((o) => o.id)).toEqual(["local-access", "group-chat"]);
  });

  it("requires all five checks before a Room can start, then stops exposure when the Room ends", async () => {
    const { m, providers, ended } = setup();
    await m.select("ngrok");
    expect(() => m.startRoom()).toThrow();
    const report = await m.check();
    expect(report.ready).toBe(true);
    expect(report.results).toHaveLength(5);
    expect(m.startRoom()).toBe("https://ngrok.example.test");
    expect(await m.endRoom()).toBeNull();
    expect(providers.ngrok.isActive).toBe(false);
    expect(ended).toEqual([["ngrok", "room-ended"]]);
  });

  it("stops the exposure it started when a check fails, with guidance naming check and provider", async () => {
    const { m, providers, probe, ended } = setup();
    probe.reachable = false;
    await m.select("cloudflare-tunnel");
    const r = await m.check();
    expect(r.ready).toBe(false);
    expect(r.guidance).toEqual([expect.objectContaining({ provider: "cloudflare-tunnel", failed: "reachable-from-outside" })]);
    expect(providers["cloudflare-tunnel"].isActive).toBe(false);
    expect(ended).toEqual([["cloudflare-tunnel", "checks-failed"]]);
    expect(() => m.startRoom()).toThrow();
  });

  it("switching stops the previous exposure and requires the new path to pass checks", async () => {
    const { m, providers, ended } = setup();
    await m.select("tailscale-funnel");
    await m.check();
    m.startRoom();
    expect(await m.select("ngrok")).toBeNull();
    expect(providers["tailscale-funnel"].isActive).toBe(false);
    expect(ended).toEqual([["tailscale-funnel", "switched"]]);
    expect(() => m.startRoom()).toThrow();
    await m.check();
    expect(m.startRoom()).toBe("https://ngrok.example.test");
  });

  it("warns when a provider fails to stop but still ends the exposure for the Room", async () => {
    const { m, providers, ended } = setup();
    await m.select("ngrok");
    await m.check();
    m.startRoom();
    providers.ngrok.stopFails = true;
    const warning = await m.endRoom();
    expect(warning?.provider).toBe("ngrok");
    expect(ended).toEqual([["ngrok", "room-ended"]]);
    expect(m.path()?.state).toBe("stopped");
  });

  it("reports a rejected token on the authenticated check, not as a tunnel problem", async () => {
    const { m, providers } = setup();
    providers.ngrok.start = async () => ({ ok: false, error: { code: "not-authenticated", detail: "ngrok rejected the auth token" } });
    await m.select("ngrok");
    const r = await m.check();
    expect(r.results.find((x) => x.check === "authenticated")).toMatchObject({ passed: false, failureDetail: "ngrok rejected the auth token" });
    expect(r.guidance[0]).toMatchObject({ failed: "authenticated" });
  });

  it("refuses a configuration that would expose WDA", () => {
    expect(
      () =>
        new SharingPathManager({
          providers: setup().providers,
          probe: new FakeReachabilityProbe(),
          roomPort: 8100,
          otherLocalPorts: [8100, 9100],
        }),
    ).toThrow(/room-port-collides/);
  });

  it("rotates the reachability token for each check", async () => {
    const { m } = setup();
    await m.select("ngrok");
    const before = m.reachabilityToken();
    await m.check();
    expect(m.reachabilityToken()).not.toBe(before);
  });
});
