import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { HostState } from "@/lib/bridge";
import { StepPhone, StepPhonePreview } from "../StepPhone";
import { setupViewOf, type PhoneStage } from "../steps";
import type { SetupStepProps } from "../types";
import { checkRowsOf, initialSigningDraft, isCustomTeam, phonePreviewOf, pickTeam, type Signing, suggestedBundleOf } from "./phoneSetup";

const signing: Signing = {
  teamId: "",
  bundleId: "",
  teams: [
    { teamId: "ABCDE12345", name: "Johnny Appleseed (Personal Team)", expires: "2027-01-01T00:00:00Z" },
    { teamId: "ZX9Y8W7V6U", name: "Example Inc.", expires: "2027-08-03T00:00:00Z" },
  ],
  suggestedBundleId: "com.johnny.phoneharness.abcde12345",
  bundleBase: "com.johnny.phoneharness",
};

function hostState(over: { platform?: HostState["platform"]; setup?: Partial<HostState["setup"]> } = {}): HostState {
  return {
    platform: over.platform ?? "ios",
    room: { active: false },
    setup: {
      ready: false,
      summary: null,
      failure: null,
      autoChecking: false,
      needsSigningInfo: false,
      instructions: [],
      screenAwake: null,
      signing,
      steps: [
        { id: "usb-connected", label: "Connect the iPhone by USB", done: true, current: false },
        { id: "developer-mode", label: "Turn on Developer Mode", done: false, current: true },
        { id: "wda-signed", label: "Sign the phone control runner", done: false, current: false },
      ],
      ...over.setup,
    },
    sharing: { offered: [], selected: null, state: "unconfigured", ready: false, checking: false, autoSetup: null, checks: [] },
  } as unknown as HostState;
}

function render(state: HostState, stage: PhoneStage) {
  const props: SetupStepProps = {
    state,
    call: async () => undefined,
    navigate: () => {},
    view: setupViewOf(state, "phone", stage),
    setPhoneStage: () => {},
    openStep: () => {},
  };
  return renderToStaticMarkup(createElement("div", null, createElement(StepPhone, props), createElement(StepPhonePreview, props)));
}

describe("signing helpers", () => {
  it("prefills the only team and the suggested bundle ID, keeping saved values", () => {
    expect(initialSigningDraft({ ...signing, teams: signing.teams.slice(0, 1) })).toEqual({ teamId: "ABCDE12345", bundleId: signing.suggestedBundleId });
    expect(initialSigningDraft(signing).teamId).toBe("");
    expect(initialSigningDraft({ ...signing, teamId: "ZX9Y8W7V6U", bundleId: "com.me.x" })).toEqual({ teamId: "ZX9Y8W7V6U", bundleId: "com.me.x" });
  });
  it("moves a suggested bundle ID with the team but keeps one the Host typed", () => {
    const draft = { teamId: "ABCDE12345", bundleId: signing.suggestedBundleId };
    expect(pickTeam(signing, draft, "ZX9Y8W7V6U").bundleId).toBe("com.johnny.phoneharness.zx9y8w7v6u");
    expect(pickTeam(signing, { ...draft, bundleId: "com.mine.runner" }, "ZX9Y8W7V6U").bundleId).toBe("com.mine.runner");
    expect(suggestedBundleOf(signing, "bad")).toBe(signing.suggestedBundleId);
  });
  it("treats a team not found on this Mac as a custom Team ID", () => {
    expect(isCustomTeam(signing, "ABCDE12345")).toBe(false);
    expect(isCustomTeam(signing, "QWERTY1234")).toBe(true);
    expect(isCustomTeam(signing, "")).toBe(false);
  });
});

describe("checks and phone preview", () => {
  it("marks checks done, now and later", () => {
    expect(checkRowsOf(hostState().setup).map((r) => r.mark)).toEqual(["done", "now", "later"]);
  });
  it("states what setup is waiting for", () => {
    expect(phonePreviewOf(hostState(), "connect", null).title).toBe("Waiting for Developer Mode");
    expect(phonePreviewOf(hostState(), "platform", null).title).toBe("Plug in your phone");
    expect(phonePreviewOf(hostState({ setup: { ready: true } }), "connect", "iPhone 15")).toEqual({ kind: "ready", title: "Phone ready", detail: "iPhone 15" });
  });
});

describe("StepPhone", () => {
  it("renders the platform cards with the selected one checked", () => {
    const html = render(hostState({ platform: "android" }), "platform");
    expect(html).toContain("Which phone are you sharing?");
    expect(html).toMatch(/aria-checked="true"[^>]*>.*?Android/);
    expect(html).toContain("USB debugging turned on");
    expect(html).toContain("Plug in your phone");
  });
  it("renders the signing team list, Enter a Team ID and the help preview", () => {
    const html = render(hostState({ setup: { needsSigningInfo: true } }), "signing");
    expect(html).toContain("ABCDE12345 · expires");
    expect(html).toContain("Enter a Team ID");
    expect(html).toContain(`value="${signing.suggestedBundleId}"`);
    expect(html).toContain("No developer account yet?");
  });
  it("shows the current check's how-to under it and Check now", () => {
    const html = render(hostState({ setup: { instructions: ["Open Settings > Privacy & Security > Developer Mode."] } }), "connect");
    const now = html.indexOf("Turn on Developer Mode</strong>");
    const howto = html.indexOf("Open Settings &gt; Privacy");
    const later = html.indexOf("Sign the phone control runner");
    expect(now).toBeGreaterThan(-1);
    expect(howto).toBeGreaterThan(now);
    expect(later).toBeGreaterThan(howto);
    expect(html).toContain("Check now");
    expect(html).not.toContain("style=");
  });
});
