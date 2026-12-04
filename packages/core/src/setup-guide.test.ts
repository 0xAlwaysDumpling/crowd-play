import { describe, expect, it } from "vitest";
import { SETUP_STEPS, type SetupStep } from "./models.js";
import { SetupGuide, type SetupVerifiers, readySummary } from "./setup-guide.js";

function verifiers(results: Partial<Record<SetupStep, boolean[]>>, calls: SetupStep[]): SetupVerifiers {
  const make = (step: SetupStep) => async () => {
    calls.push(step);
    const next = results[step]?.shift();
    return { passed: next ?? true };
  };
  return Object.fromEntries(SETUP_STEPS.map((s) => [s, make(s)])) as unknown as SetupVerifiers;
}

describe("SetupGuide", () => {
  it("presents steps in the fixed order and only after the previous one verifies", async () => {
    const calls: SetupStep[] = [];
    const g = new SetupGuide(verifiers({ "developer-mode": [false, true] }, calls));
    expect(g.currentStep()).toBe("usb-connected");
    await g.verifyCurrent();
    await g.verifyCurrent();
    const failed = await g.verifyCurrent();
    expect(failed.passed).toBe(false);
    expect(g.currentStep()).toBe("developer-mode");
    while (g.currentStep()) await g.verifyCurrent();
    expect(calls).toEqual([
      "usb-connected", "mac-trusted", "developer-mode", "developer-mode",
      "wda-signed", "developer-certificate-trusted", "ui-automation-enabled",
    ]);
    expect(g.isReady()).toBe(true);
  });

  it("names the failed step and a corrective action", async () => {
    const g = new SetupGuide(verifiers({ "usb-connected": [false] }, []));
    const r = await g.verifyCurrent();
    expect(r.guidance).toMatchObject({ failed: "usb-connected" });
    expect(r.guidance?.correctiveAction.length).toBeGreaterThan(0);
    expect(g.progress().lastFailure?.step).toBe("usb-connected");
  });

  it("treats a throwing verifier as a failure", async () => {
    const v = verifiers({}, []);
    const g = new SetupGuide({ ...v, "usb-connected": async () => { throw new Error("boom"); } });
    expect((await g.verifyCurrent()).passed).toBe(false);
    expect(g.currentStep()).toBe("usb-connected");
  });

  it("ready summary shows model and iOS version", () => {
    expect(readySummary({ model: "iPhone 17 Pro Max", iosVersion: "27.2.1" })).toContain("iPhone 17 Pro Max");
    expect(readySummary({ model: "iPhone 17 Pro Max", iosVersion: "27.2.1" })).toContain("27.2.1");
  });
});
