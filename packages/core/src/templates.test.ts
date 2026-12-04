import { describe, expect, it } from "vitest";
import { FakeClock, FakeDeviceAdapter, type OwnerIdentity } from "@phone-harness/adapter-contract";
import { AdmissionController } from "./admission.js";
import { type AgentPlanner, Coordinator } from "./coordinator.js";
import { InMemoryMarkerStore, RoomHolds } from "./holds.js";
import { DEFAULT_SETTINGS, type Settings } from "./models.js";
import { PolicyEngine } from "./policy.js";
import { TemplateEngine, parseTemplate } from "./templates.js";

const room: OwnerIdentity = { kind: "room", id: "r1" };

const SETTINGS_TEMPLATE = {
  id: "settings",
  app: "Settings",
  controls: [
    { id: "open-battery", label: "Open Battery", action: { kind: "tap", point: { x: 100, y: 300 } }, precondition: { allOf: ["Cell:Battery"] }, success: { allOf: ["Battery Health"] }, fallbackInstruction: "Open Battery settings" },
    { id: "reset", label: "Reset", action: { kind: "tap", point: { x: 10, y: 10 } }, precondition: {}, success: {}, requiresApproval: true },
  ],
};

async function setup(opts: { nextSummary?: string; fallback?: boolean; approve?: boolean; settings?: Partial<Settings> } = {}) {
  const clock = new FakeClock(0);
  const adapter = new FakeDeviceAdapter({
    clock,
    screen: { fingerprint: "home", uiSummary: "Cell:Battery\nCell:General" },
    commandOutcome: () => ({ confirmation: "confirmed", nextScreen: { fingerprint: "next", uiSummary: opts.nextSummary ?? "Battery Health" } }),
  });
  const holds = new RoomHolds(adapter, room, new InMemoryMarkerStore(), () => 0);
  await holds.acquire();
  const admission = new AdmissionController(clock, 30_000);
  admission.setMode("anarchy");
  const settings = { ...DEFAULT_SETTINGS, ...opts.settings };
  let aiCalls = 0;
  const planner: AgentPlanner = { plan: async () => (aiCalls++, { ok: true, action: { kind: "tap", point: { x: 5, y: 5 } } }) };
  const coordinator = new Coordinator({ adapter, room, holds, policy: new PolicyEngine(adapter, room, () => settings), admission, proofs: { save: async () => {} }, clock, planner, settle: { retries: 0, delayMs: 0 } });
  const approvals: string[] = [];
  let id = 0;
  const engine = new TemplateEngine({
    coordinator,
    requestApproval: async (c) => (approvals.push(c.id), opts.approve ?? false),
    agentFallbackEnabled: () => opts.fallback ?? false,
    now: () => clock.now(),
    newId: () => `t${++id}`,
  });
  engine.setActive(parseTemplate(SETTINGS_TEMPLATE));
  return { engine, adapter, approvals, aiCalls: () => aiCalls };
}

describe("parseTemplate", () => {
  it("rejects controls that would call AI or have unsafe input", () => {
    expect(() => parseTemplate({ ...SETTINGS_TEMPLATE, controls: [{ ...SETTINGS_TEMPLATE.controls[0], action: { kind: "agent-task", instruction: "x" } }] })).toThrow(/never call AI/);
    expect(() => parseTemplate({ ...SETTINGS_TEMPLATE, controls: [{ ...SETTINGS_TEMPLATE.controls[0], action: { kind: "tap", point: { x: -1, y: 0 } } }] })).toThrow();
    expect(() => parseTemplate({ ...SETTINGS_TEMPLATE, id: "../x" })).toThrow();
  });
});

describe("TemplateEngine", () => {
  it("runs a matching control without any AI call and succeeds on the expected screen", async () => {
    const { engine, aiCalls } = await setup();
    expect(await engine.run("v1", "open-battery", "home")).toMatchObject({ status: "completed", result: "succeeded" });
    expect(aiCalls()).toBe(0);
  });

  it("never reports success when the success check fails", async () => {
    const { engine } = await setup({ nextSummary: "Something else" });
    const out = await engine.run("v1", "open-battery", "home");
    expect(out).toMatchObject({ status: "completed" });
    expect(out.status === "completed" && out.result).not.toBe("succeeded");
  });

  it("pauses on an unsupported screen, and offers a fallback only when the Host enabled it", async () => {
    const off = await setup();
    off.adapter.setScreen({ fingerprint: "other", uiSummary: "Cell:Wi-Fi" });
    expect(await off.engine.run("v1", "open-battery", "other")).toEqual({ status: "unsupported-screen", reason: expect.any(String), fallback: null });
    expect(off.adapter.executed).toHaveLength(0);

    const on = await setup({ fallback: true, settings: { allowedActions: ["tap", "agent-task"] } });
    on.adapter.setScreen({ fingerprint: "other", uiSummary: "Cell:Wi-Fi" });
    const out = await on.engine.run("v1", "open-battery", "other");
    expect(out).toMatchObject({ status: "unsupported-screen", fallback: { instruction: "Open Battery settings" } });
    if (out.status === "unsupported-screen" && out.fallback) await on.engine.runFallback("v1", out.fallback, "other");
    expect(on.aiCalls()).toBe(1);
  });

  it("waits for Host approval and does not touch the phone when denied", async () => {
    const denied = await setup({ approve: false });
    expect(await denied.engine.run("v1", "reset", "home")).toMatchObject({ status: "rejected", stage: "approval" });
    expect(denied.approvals).toEqual(["reset"]);
    expect(denied.adapter.executed).toHaveLength(0);
    const approved = await setup({ approve: true });
    expect(await approved.engine.run("v1", "reset", "home")).toMatchObject({ status: "completed" });
    expect(approved.adapter.executed).toHaveLength(1);
  });
});
