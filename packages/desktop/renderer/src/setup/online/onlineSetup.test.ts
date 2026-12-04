import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { HostState } from "@/lib/bridge";
import { setupViewOf } from "../steps";
import { StepOnline, StepOnlinePreview } from "../StepOnline";
import type { SetupStepProps } from "../types";
import { canCheckOf, checksPillOf, isNgrokToken, shareCheckRowsOf, tokenRowsOf, type Sharing } from "./onlineSetup";
function sharing(over: Partial<Sharing> = {}): Sharing {
  return {
    offered: [{ id: "ngrok", displayName: "ngrok" }],
    notValidated: [],
    selected: "ngrok",
    state: "unconfigured",
    ready: false,
    checks: [],
    guidance: [],
    steps: [],
    autoSetup: null,
    canAutoSetup: true,
    checking: false,
    ngrok: {
      installed: true,
      tokens: [
        { id: "ngrok", label: "Token ending in 8f2a", source: "saved" },
        { id: "config", label: "From your ngrok config · ending in 1234", source: "config" },
      ],
      activeTokenId: "ngrok",
    },
    toast: null,
    ...over,
  } as Sharing;
}
const passedChecks = [
  { label: "Installed", passed: true },
  { label: "Signed in", passed: true },
  { label: "Tunnel active", passed: true, detail: "a1b2.ngrok-free.app" },
  { label: "Only the Room is exposed", passed: true },
  { label: "Reachable from outside your network", passed: true },
];
function hostState(sh: Sharing, active = false): HostState {
  return {
    platform: "ios",
    room: { active },
    setup: { ready: true, summary: "iPhone 15 is ready", steps: [], signing: null, needsSigningInfo: false },
    sharing: sh,
  } as unknown as HostState;
}
function render(state: HostState) {
  const props: SetupStepProps = {
    state,
    call: async () => undefined,
    navigate: () => {},
    view: setupViewOf(state, "sharing", null),
    setPhoneStage: () => {},
    openStep: () => {},
  };
  return { task: renderToStaticMarkup(createElement(StepOnline, props)), preview: renderToStaticMarkup(createElement(StepOnlinePreview, props)) };
}
describe("Step 2 Go online helpers", () => {
  it("shows tokens by their last 4 characters, with only saved ones removable", () => {
    const rows = tokenRowsOf(sharing());
    expect(rows.map((r) => [r.title, r.active, r.removable])).toEqual([
      ["Token ••••8f2a", true, true],
      ["Token ••••1234", false, false],
    ]);
  });
  it("counts passed checks and lists the five checks before the first run", () => {
    expect(checksPillOf(sharing())).toEqual({ tone: "neutral", text: "Not checked yet" });
    expect(shareCheckRowsOf(sharing()).map((r) => r.mark)).toEqual(["later", "later", "later", "later", "later"]);
    const failed = sharing({ checks: [...passedChecks.slice(0, 4), { label: "Reachable from outside your network", passed: false }] });
    expect(checksPillOf(failed)).toEqual({ tone: "error", text: "4 of 5 passed" });
    expect(shareCheckRowsOf(failed).at(-1)?.mark).toBe("failed");
  });
  it("allows Check again only with a token, ngrok installed and no live room", () => {
    expect(canCheckOf(hostState(sharing()))).toBe(true);
    expect(canCheckOf(hostState(sharing(), true))).toBe(false);
    expect(canCheckOf(hostState(sharing({ checking: true })))).toBe(false);
    expect(canCheckOf(hostState(sharing({ ngrok: { installed: true, tokens: [], activeTokenId: null } })))).toBe(false);
  });
  it("accepts only whole ngrok tokens", () => {
    expect(isNgrokToken("  2abcDEF_ghi-JKLmnoPQRstu  ")).toBe(true);
    expect(isNgrokToken("too-short")).toBe(false);
    expect(isNgrokToken("has spaces in the middle of it ok")).toBe(false);
  });
});
describe("StepOnline", () => {
  it("renders tokens, the paste field, the checks count and a disabled Continue before sharing is ready", () => {
    const { task } = render(hostState(sharing()));
    expect(task).toContain("Token ••••8f2a");
    expect(task).toContain('placeholder="Paste another token"');
    expect(task).toContain("Not checked yet");
    expect(task).toMatch(/<button[^>]* disabled=""[^>]*>Continue<\/button>/);
  });
  it("shows the passed count and an enabled Continue once sharing is ready", () => {
    const { task } = render(hostState(sharing({ ready: true, state: "ready", checks: passedChecks })));
    expect(task).toContain("5 of 5 passed");
    expect(task).toContain("Check again");
    expect(task).not.toMatch(/<button[^>]* disabled=""[^>]*>Continue<\/button>/);
  });
  it("offers Set up for me while ngrok is not installed", () => {
    const { task } = render(hostState(sharing({ ngrok: { installed: false, tokens: [], activeTokenId: null } })));
    expect(task).toContain("Set up for me");
    expect(task).toContain("Not installed");
  });
  it("draws the sharing map from friends to the Mac to the phone", () => {
    const { preview } = render(hostState(sharing()));
    const order = ["Friends&#x27;", "public HTTPS link", "Room page on this Mac", "stays on this Mac", "Cable, never shared"].map((s) => preview.indexOf(s));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(preview).not.toContain("style=");
  });
});
