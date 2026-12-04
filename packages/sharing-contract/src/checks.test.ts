import { describe, expect, it } from "vitest";
import {
  FakeReachabilityProbe,
  FakeSharingProvider,
  REACHABILITY_CHECKS,
  buildExposurePlan,
  routesMatchPlan,
  runReachabilityChecks,
  sharingGuidance,
} from "./index.js";

const plan = (() => {
  const r = buildExposurePlan({ roomPort: 8780, otherLocalPorts: [8100, 9100, 8770] });
  if (!r.ok) throw new Error("plan");
  return r.plan;
})();

async function run(provider: FakeSharingProvider, probe = new FakeReachabilityProbe()) {
  return runReachabilityChecks({ provider, plan, probe, expectedToken: "t", now: () => 1 });
}

describe("exposure plan builder", () => {
  it("contains exactly the Room port", () => {
    expect(plan.routes).toEqual([{ localPort: 8780, path: "/" }]);
  });
  it("refuses a missing, invalid, or colliding Room port", () => {
    expect(buildExposurePlan({ roomPort: null, otherLocalPorts: [8100] })).toEqual({ ok: false, reason: "no-room-port" });
    expect(buildExposurePlan({ roomPort: 70000, otherLocalPorts: [] })).toEqual({ ok: false, reason: "invalid-room-port" });
    expect(buildExposurePlan({ roomPort: 8100, otherLocalPorts: [8100] })).toEqual({ ok: false, reason: "room-port-collides" });
  });
  it("detects extra exposed routes", () => {
    expect(routesMatchPlan([{ localPort: 8780, path: "/" }], plan)).toBe(true);
    expect(routesMatchPlan([{ localPort: 8780, path: "/" }, { localPort: 8100, path: "/" }], plan)).toBe(false);
  });
});

describe("runReachabilityChecks", () => {
  it("is ready only when all five checks pass, and reports each one in order", async () => {
    const p = new FakeSharingProvider();
    await p.start(plan);
    const r = await run(p);
    expect(r.results.map((x) => x.check)).toEqual([...REACHABILITY_CHECKS]);
    expect(r.ready).toBe(true);
  });

  it("blocks later checks after a failure and still reports all five", async () => {
    const r = await run(new FakeSharingProvider({ authenticated: false }));
    expect(r.ready).toBe(false);
    expect(r.results.map((x) => [x.check, x.passed])).toEqual([
      ["installed", true], ["authenticated", false], ["tunnel-active", false],
      ["only-room-port-exposed", false], ["reachable-from-outside", false],
    ]);
  });

  it("never probes from outside when extra routes are exposed", async () => {
    const p = new FakeSharingProvider({ extraRoutes: [{ localPort: 8100, path: "/" }] });
    await p.start(plan);
    const probe = new FakeReachabilityProbe();
    const r = await run(p, probe);
    expect(r.ready).toBe(false);
    expect(probe.probed).toEqual([]);
  });

  it("is not ready when the outside probe fails even if the other four pass", async () => {
    const p = new FakeSharingProvider();
    await p.start(plan);
    const probe = new FakeReachabilityProbe();
    probe.reachable = false;
    const r = await run(p, probe);
    expect(r.results.filter((x) => x.passed)).toHaveLength(4);
    expect(r.ready).toBe(false);
    const failed = r.results.find((x) => !x.passed);
    expect(failed && sharingGuidance(p, failed)).toMatchObject({ provider: "ngrok", failed: "reachable-from-outside" });
  });
});
