import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { HostState } from "../lib/bridge";
import { Stepper } from "./Stepper";
import { nextPhoneStage, phoneStageOf, phoneStagesFor, previousPhoneStage, setupViewOf, shownStepOf } from "./steps";

/** A HostState with only the fields the setup helpers read; nothing set up yet. */
function hostState(over: { platform?: HostState["platform"]; setup?: Partial<HostState["setup"]>; sharing?: Partial<HostState["sharing"]> } = {}): HostState {
  return {
    platform: over.platform ?? "ios",
    setup: { ready: false, summary: null, failure: null, autoChecking: false, needsSigningInfo: true, steps: [], ...over.setup },
    sharing: { offered: [{ id: "ngrok", displayName: "ngrok" }], selected: "ngrok", state: "unconfigured", ready: false, checking: false, autoSetup: null, checks: [], ...over.sharing },
  } as unknown as HostState;
}

const marks = (s: HostState, step?: "phone" | "sharing" | "start" | null) => setupViewOf(s, step).steps.map((x) => x.mark);

describe("setupViewOf", () => {
  it("starts on Step 1 with the iPhone sub-steps and neutral upcoming steps", () => {
    const v = setupViewOf(hostState());
    expect(v.number).toBe(1);
    expect(marks(hostState())).toEqual(["current", "upcoming", "upcoming"]);
    expect(v.subSteps?.map((x) => [x.label, x.mark])).toEqual([
      ["Phone type", "current"],
      ["Apple signing", "upcoming"],
      ["Connect and check", "upcoming"],
    ]);
    expect(v.steps.map((x) => x.status)).toEqual(["iPhone", "ngrok link for friends", "Pick the rules"]);
  });

  it("skips Apple signing on Android", () => {
    const s = hostState({ platform: "android", setup: { needsSigningInfo: false } });
    expect(setupViewOf(s, null, "connect").subSteps?.map((x) => x.id)).toEqual(["platform", "connect"]);
    expect(phoneStageOf(s, "signing")).toBe("connect");
    expect(nextPhoneStage("android", "platform")).toBe("connect");
    expect(nextPhoneStage("ios", "platform")).toBe("signing");
  });

  it("sends an iPhone without signing info back to signing", () => {
    expect(phoneStageOf(hostState(), "connect")).toBe("signing");
    expect(phoneStageOf(hostState({ setup: { needsSigningInfo: false } }), null)).toBe("connect");
  });

  it("moves on as steps finish and allows reopening a done step", () => {
    const phoneReady = hostState({ setup: { ready: true, needsSigningInfo: false, summary: "Your phone is ready: iPhone 15, iOS 17.2." } });
    expect(setupViewOf(phoneReady).number).toBe(2);
    expect(marks(phoneReady)).toEqual(["done", "current", "upcoming"]);
    expect(setupViewOf(phoneReady).steps[0]?.status).toBe("iPhone 15 · ready");
    expect(setupViewOf(phoneReady).subSteps).toBeNull();
    // Step 3 is not reachable yet, so asking for it shows the current step.
    expect(setupViewOf(phoneReady, "start").shown).toBe("sharing");
    expect(marks(phoneReady, "phone")).toEqual(["current", "upcoming", "upcoming"]);

    const allReady = hostState({
      setup: { ready: true, needsSigningInfo: false },
      sharing: { ready: true, state: "ready", checks: [{ label: "a", passed: true }, { label: "b", passed: true }] },
    });
    expect(setupViewOf(allReady).number).toBe(3);
    expect(marks(allReady)).toEqual(["done", "done", "current"]);
    expect(setupViewOf(allReady).steps[1]?.status).toBe("ngrok · 2 of 2 checks");
  });
});

const doneStep = { id: "connect", label: "Connect", done: true, current: false };
const phoneReady = (platform: HostState["platform"] = "ios") =>
  hostState({ platform, setup: { ready: true, needsSigningInfo: false } });
const allReady = () =>
  hostState({ setup: { ready: true, needsSigningInfo: false }, sharing: { ready: true, state: "ready" } });

describe("step marks and the shown step (Req 8.2)", () => {
  it.each([
    ["nothing ready", hostState(), "phone", ["current", "upcoming", "upcoming"], [true, false, false]],
    ["phone ready", phoneReady(), "sharing", ["done", "current", "upcoming"], [true, true, false]],
    ["all ready", allReady(), "start", ["done", "done", "current"], [true, true, true]],
    // Sharing can be ready from a past session while the phone is not: Step 2 is done but not reachable.
    ["sharing ready only", hostState({ sharing: { ready: true, state: "ready" } }), "phone", ["current", "done", "upcoming"], [true, false, false]],
  ] as const)("%s", (_name, s, current, expected, reachable) => {
    const v = setupViewOf(s);
    expect(v.current).toBe(current);
    expect(v.shown).toBe(current);
    expect(v.number).toBe(["phone", "sharing", "start"].indexOf(current) + 1);
    expect(v.steps.map((x) => x.mark)).toEqual(expected);
    expect(v.steps.map((x) => x.reachable)).toEqual(reachable);
    expect(v.steps.map((x) => [x.number, x.title])).toEqual([
      [1, "Connect your phone"],
      [2, "Go online"],
      [3, "Start the room"],
    ]);
  });

  it("opens a requested reachable step and shows its number", () => {
    const s = allReady();
    expect(shownStepOf(s, "phone")).toBe("phone");
    expect(setupViewOf(s, "phone").number).toBe(1);
    expect(marks(s, "phone")).toEqual(["current", "done", "upcoming"]);
    expect(setupViewOf(s, "phone").subSteps).not.toBeNull();
    expect(setupViewOf(s, "sharing").number).toBe(2);
    expect(marks(s, "sharing")).toEqual(["done", "current", "upcoming"]);
  });

  it("shows the current step for an unreachable, missing or current request", () => {
    expect(shownStepOf(hostState(), "sharing")).toBe("phone");
    expect(shownStepOf(hostState(), "start")).toBe("phone");
    expect(shownStepOf(phoneReady(), "start")).toBe("sharing");
    expect(shownStepOf(phoneReady(), null)).toBe("sharing");
    expect(shownStepOf(phoneReady(), undefined)).toBe("sharing");
    expect(shownStepOf(phoneReady(), "sharing")).toBe("sharing");
  });
});

describe("Step 1 sub-steps (Req 8.3, 8.8)", () => {
  it("marks earlier iPhone screens done and later ones upcoming", () => {
    const s = hostState({ setup: { needsSigningInfo: true } });
    expect(setupViewOf(s, null, "signing").subSteps?.map((x) => x.mark)).toEqual(["done", "current", "upcoming"]);
  });

  it("marks every other screen done once the phone is ready", () => {
    const s = phoneReady();
    expect(setupViewOf(s, "phone", "connect").subSteps?.map((x) => x.mark)).toEqual(["done", "done", "current"]);
    expect(setupViewOf(s, "phone", "platform").subSteps?.map((x) => x.mark)).toEqual(["current", "done", "done"]);
  });

  it("omits Apple signing on Android at every stage", () => {
    const s = hostState({ platform: "android", setup: { needsSigningInfo: false } });
    expect(phoneStagesFor("android")).toEqual(["platform", "connect"]);
    expect(phoneStagesFor("ios")).toEqual(["platform", "signing", "connect"]);
    const fresh = setupViewOf(s);
    expect(fresh.phoneStage).toBe("platform");
    expect(fresh.subSteps?.map((x) => [x.label, x.mark])).toEqual([
      ["Phone type", "current"],
      ["Connect and check", "upcoming"],
    ]);
    const signing = setupViewOf(s, null, "signing");
    expect(signing.phoneStage).toBe("connect");
    expect(signing.subSteps?.map((x) => [x.id, x.mark])).toEqual([
      ["platform", "done"],
      ["connect", "current"],
    ]);
    expect(setupViewOf(phoneReady("android"), "phone").subSteps?.map((x) => x.label)).not.toContain("Apple signing");
  });

  it("has no sub-steps when Step 1 is not shown", () => {
    expect(setupViewOf(allReady()).subSteps).toBeNull();
    expect(setupViewOf(phoneReady(), "sharing").subSteps).toBeNull();
  });
});

describe("phoneStageOf", () => {
  it("starts a returning Host on Connect and check", () => {
    expect(phoneStageOf(hostState({ platform: "android", setup: { needsSigningInfo: false, steps: [doneStep] } }), null)).toBe("connect");
    expect(phoneStageOf(hostState({ platform: "android", setup: { needsSigningInfo: false } }), null)).toBe("platform");
    expect(phoneStageOf(hostState({ setup: { needsSigningInfo: false } }), null)).toBe("connect");
  });

  it("sends an iPhone without signing info to signing until the phone is ready", () => {
    expect(phoneStageOf(hostState({ setup: { needsSigningInfo: true, steps: [doneStep] } }), null)).toBe("signing");
    expect(phoneStageOf(hostState({ setup: { needsSigningInfo: true } }), "connect")).toBe("signing");
    expect(phoneStageOf(hostState({ setup: { needsSigningInfo: true } }), "platform")).toBe("platform");
    expect(phoneStageOf(hostState({ setup: { ready: true, needsSigningInfo: true } }), "connect")).toBe("connect");
  });

  it("keeps the chosen screen when it is allowed", () => {
    const s = hostState({ setup: { needsSigningInfo: false } });
    expect(phoneStageOf(s, "platform")).toBe("platform");
    expect(phoneStageOf(s, "signing")).toBe("signing");
    expect(phoneStageOf(s, "connect")).toBe("connect");
  });
});

describe("next and previous phone stage", () => {
  it("walks the iPhone screens", () => {
    expect(nextPhoneStage("ios", "signing")).toBe("connect");
    expect(nextPhoneStage("ios", "connect")).toBeNull();
    expect(previousPhoneStage("ios", "connect")).toBe("signing");
    expect(previousPhoneStage("ios", "signing")).toBe("platform");
    expect(previousPhoneStage("ios", "platform")).toBeNull();
  });

  it("walks the Android screens without Apple signing", () => {
    expect(nextPhoneStage("android", "platform")).toBe("connect");
    expect(nextPhoneStage("android", "connect")).toBeNull();
    expect(previousPhoneStage("android", "connect")).toBe("platform");
    expect(previousPhoneStage("android", "platform")).toBeNull();
  });
});

describe("status lines (Req 8.1)", () => {
  const phoneLine = (s: HostState, stage?: "platform" | "signing" | "connect") => setupViewOf(s, null, stage).steps[0]?.status;
  const sharingLine = (sharing: Partial<HostState["sharing"]>) => setupViewOf(hostState({ sharing })).steps[1]?.status;

  it("describes the phone step", () => {
    expect(phoneLine(hostState({ platform: "android", setup: { needsSigningInfo: false } }))).toBe("Android");
    expect(phoneLine(hostState({ setup: { failure: { title: "x", correctiveAction: "y" } } }))).toBe("iPhone · needs a fix");
    expect(phoneLine(hostState({ platform: "android", setup: { needsSigningInfo: false, autoChecking: true } }))).toBe("Android · checking");
    expect(phoneLine(hostState({ setup: { needsSigningInfo: false } }), "connect")).toBe("iPhone · checking");
    expect(phoneLine(phoneReady("android"))).toBe("Android · ready");
  });

  it("describes the sharing step", () => {
    expect(sharingLine({ checking: true })).toBe("Checking ngrok");
    expect(sharingLine({ state: "checking" })).toBe("Checking ngrok");
    expect(sharingLine({ autoSetup: { running: true, message: "", needsToken: false } })).toBe("Checking ngrok");
    expect(sharingLine({ state: "failed" })).toBe("ngrok · needs a fix");
    expect(sharingLine({ ready: true, state: "ready" })).toBe("ngrok · ready");
    expect(sharingLine({ ready: true, state: "ready", checks: [{ label: "a", passed: true }, { label: "b", passed: false }] })).toBe(
      "ngrok · 1 of 2 checks",
    );
    expect(sharingLine({ selected: null })).toBe("A link for friends");
  });
});

describe("Stepper", () => {
  it("marks the current step and never shows a Not checked pill", () => {
    const v = setupViewOf(hostState());
    const html = renderToStaticMarkup(createElement(Stepper, { steps: v.steps, subSteps: v.subSteps, onOpenStep: () => {} }));
    expect(html).toContain('aria-current="step"');
    expect(html).toContain("Connect your phone");
    expect(html).not.toContain("Not checked");
  });
});
