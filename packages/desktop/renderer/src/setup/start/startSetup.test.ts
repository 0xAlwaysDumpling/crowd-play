import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import type { HostState } from "@/lib/bridge";
import { RULES_PRESETS, type RoomRules } from "@/rules/presets";
import { setupViewOf } from "../steps";
import { StepRules, StepRulesPreview } from "../StepRules";
import type { SetupStepProps } from "../types";
import { draftRules } from "./draftRules";
import { formatClock, friendsPreviewOf, previewAddressOf, readinessOf, SWIPE_NIGHT_PRESET_NOTE } from "./startSetup";

const gameNight = RULES_PRESETS["game-night"];

function hostState(over: { ready?: boolean; sharing?: boolean; crash?: boolean; active?: boolean; settings?: RoomRules; ai?: boolean } = {}): HostState {
  return {
    platform: "ios",
    room: { active: over.active ?? false },
    controls: { crash: over.crash ?? false },
    setup: { ready: over.ready ?? true, summary: "Your phone is ready: iPhone 15, iOS 18.", steps: [], signing: null, needsSigningInfo: false },
    sharing: {
      offered: [{ id: "ngrok", displayName: "ngrok" }],
      selected: "ngrok",
      ready: over.sharing ?? true,
      checks: [{ label: "Tunnel active", passed: true, detail: "a1b2-c3d4.ngrok-free.app" }],
    },
    settings: over.settings ?? gameNight,
    ai: { configured: over.ai ?? false, subscriptions: [] },
  } as unknown as HostState;
}

/** The attributes of the Start room button. */
const startButton = (html: string) => /<button((?:(?!<button)[^>])*)>Start room<\/button>/.exec(html)?.[1] ?? "";

function render(state: HostState) {
  const props: SetupStepProps = {
    state,
    call: async () => undefined,
    navigate: () => {},
    view: setupViewOf(state, "start", null),
    setPhoneStage: () => {},
    openStep: () => {},
  };
  return { task: renderToStaticMarkup(createElement(StepRules, props)), preview: renderToStaticMarkup(createElement(StepRulesPreview, props)) };
}

afterEach(() => draftRules.set(null));

describe("Step 3 readiness", () => {
  it("names the phone and provider when both are ready", () => {
    expect(readinessOf(hostState())).toEqual({ ready: true, text: "iPhone 15 and ngrok are ready" });
  });
  it("blocks Start room until phone and sharing are ready, and after a crash", () => {
    expect(readinessOf(hostState({ ready: false })).ready).toBe(false);
    expect(readinessOf(hostState({ sharing: false })).text).toBe("Finish going online first");
    expect(readinessOf(hostState({ crash: true })).ready).toBe(false);
    expect(readinessOf(hostState({ active: true })).ready).toBe(false);
  });
  it("shows the tunnel host in the preview address", () => {
    expect(previewAddressOf(hostState())).toBe("a1b2-c3d4.ngrok-free.app/r/…");
    expect(formatClock(30_000)).toBe("0:30");
    expect(formatClock(605_000)).toBe("10:05");
  });
});

describe("Friends_Preview model", () => {
  it("follows Game night: turns, three actions, blurred proof, no Shots tab", () => {
    const m = friendsPreviewOf(gameNight, false);
    expect(m.turn).toMatchObject({ mode: "turn", clock: "0:30" });
    expect(m.actions.filter((a) => a.on).map((a) => a.label)).toEqual(["Tap", "Swipe", "Type"]);
    expect(m.proof.mode).toBe("blurred");
    expect(m.tabs.map((t) => t.id)).toEqual(["controls", "chat"]);
  });
  it("offers Ask AI only when allowed, AI on and configured", () => {
    const rules: RoomRules = { ...gameNight, allowedActions: ["tap", "agent-task"], aiEnabled: true };
    const ask = (r: RoomRules, configured: boolean) => friendsPreviewOf(r, configured).actions.find((a) => a.kind === "agent-task")?.on;
    expect(ask(rules, true)).toBe(true);
    expect(ask(rules, false)).toBe(false);
    expect(ask({ ...rules, aiEnabled: false }, true)).toBe(false);
  });
  it("shows anarchy, muted chat and Shots from the rules", () => {
    const m = friendsPreviewOf({ ...gameNight, admissionMode: "anarchy", chatMute: true, screenshotPermission: true }, false);
    expect(m.turn.mode).toBe("anarchy");
    expect(m.tabs.find((t) => t.id === "chat")?.muted).toBe(true);
    expect(m.tabs.map((t) => t.id)).toContain("shots");
  });
});

describe("Step 3 render", () => {
  it("shows the editor with presets, readiness and an enabled Start room", () => {
    const { task } = render(hostState());
    expect(task).toContain("Set the room rules");
    expect(task).toContain("Game night");
    expect(task).toContain("iPhone 15 and ngrok are ready");
    expect(task).toContain(">Start room</button>");
    expect(startButton(task)).not.toContain('disabled=""');
  });
  it("disables Start room when sharing is not ready", () => {
    expect(startButton(render(hostState({ sharing: false })).task)).toContain('disabled=""');
  });
  it("renders the preview from the editor's latest rules before they are saved", () => {
    expect(render(hostState()).preview).toContain("Past actions show blurred screenshots");
    draftRules.set({ ...gameNight, proofVisibility: "full", screenshotPermission: true });
    const { preview } = render(hostState());
    expect(preview).toContain("Past actions show full screenshots");
    expect(preview).toContain(">Shots<");
  });
});

describe("Friends_Preview under swipe night (swipe-night Req 2.9, 9.2)", () => {
  const swipeNight = RULES_PRESETS["swipe-night"];
  it("previews the coral swipe controls, the swipe-night reactions and the preset note", () => {
    const m = friendsPreviewOf(swipeNight, false);
    expect(m.swipeNight?.controls.map((c) => [c.label, c.on])).toEqual([
      ["Swipe left", true],
      ["Swipe right", true],
    ]);
    expect(m.swipeNight?.reactions).toEqual(["\u2764\uFE0F", "🚩", "😂", "🙈"]);
    expect(m.swipeNight?.note).toBe(SWIPE_NIGHT_PRESET_NOTE);
    const { preview } = render(hostState({ settings: swipeNight }));
    expect(preview).toContain("bg-coral");
    expect(preview).toContain("Swipe right");
    expect(preview).toContain("🙈");
    expect(preview).toContain(SWIPE_NIGHT_PRESET_NOTE);
  });
  it("drops the note once the rules leave the preset, and shows nothing under the default theme", () => {
    expect(friendsPreviewOf({ ...swipeNight, turnDurationMs: 30_000 }, false).swipeNight?.note).toBeNull();
    expect(friendsPreviewOf(gameNight, false).swipeNight).toBeNull();
    expect(render(hostState()).preview).not.toContain("coral");
  });
});
describe("Friends_Preview note and theme gaps (swipe-night Req 2.9, 9.2)", () => {
  const swipeNight = RULES_PRESETS["swipe-night"];
  it("drops the preset note after any edit that breaks the Swipe night match", () => {
    const edits: Partial<RoomRules>[] = [
      { screenshotPermission: true },
      { allowedActions: ["tap", "swipe"] },
      { admissionMode: "anarchy" },
      { chatMute: !swipeNight.chatMute },
    ];
    for (const edit of edits) {
      const rules = { ...swipeNight, ...edit };
      expect(friendsPreviewOf(rules, false).swipeNight?.note).toBeNull();
      draftRules.set(rules);
      const { preview } = render(hostState({ settings: swipeNight }));
      expect(preview).toContain("bg-coral");
      expect(preview).not.toContain(SWIPE_NIGHT_PRESET_NOTE);
    }
  });
  it("shows no coral, swipe reactions or note under the default theme", () => {
    const defaults = [RULES_PRESETS["game-night"], RULES_PRESETS["free-for-all"], RULES_PRESETS["show-and-tell"], { ...swipeNight, roomTheme: "default" as const }];
    for (const rules of defaults) {
      expect(friendsPreviewOf(rules, false).swipeNight).toBeNull();
      const { preview } = render(hostState({ settings: rules }));
      expect(preview).not.toContain("coral");
      expect(preview).not.toContain("🚩");
      expect(preview).not.toContain(SWIPE_NIGHT_PRESET_NOTE);
    }
  });
});
