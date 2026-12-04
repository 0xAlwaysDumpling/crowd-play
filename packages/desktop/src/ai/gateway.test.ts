import { describe, expect, it } from "vitest";
import type { Observation } from "@phone-harness/adapter-contract";
import { DEFAULT_SETTINGS, type Settings } from "@phone-harness/core";
import { AiGateway, parsePlan } from "./gateway.js";

const obs: Observation = {
  screenshot: new Uint8Array([0xff, 0xd8, 1]),
  uiSummary: "Cell:Battery",
  fingerprint: "f",
  timestamp: 0,
  screenSize: { width: 440, height: 956 },
};

function setup(settings: Partial<Settings>, key: string | null = "sk-test-SECRET") {
  let s: Settings = { ...DEFAULT_SETTINGS, ...settings };
  const sent: { url: string; body: string }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    sent.push({ url, body: String(init.body) });
    return new Response(JSON.stringify({ content: [{ type: "text", text: '{"kind":"tap","x":100,"y":300}' }] }), { status: 200 });
  }) as unknown as typeof fetch;
  const gw = new AiGateway({ get: async () => key }, () => s, fetchImpl);
  return { gw, sent, set: (p: Partial<Settings>) => (s = { ...s, ...p }) };
}

const aiOn: Partial<Settings> = { aiEnabled: true, allowedActions: ["tap", "swipe", "text", "agent-task"] };

describe("AiGateway", () => {
  it("offers no planner by default, so rooms work without AI", async () => {
    const { gw, sent } = setup({});
    gw.configure({ provider: "anthropic", model: "claude-test" });
    expect(await gw.planner()).toBeNull();
    expect(sent).toHaveLength(0);
  });

  it("offers no planner without a saved key", async () => {
    const { gw } = setup(aiOn, null);
    gw.configure({ provider: "anthropic", model: "claude-test" });
    expect(await gw.planner()).toBeNull();
  });

  it("plans one control when enabled, and stops sending the moment AI is turned off", async () => {
    const { gw, sent, set } = setup(aiOn);
    gw.configure({ provider: "anthropic", model: "claude-test" });
    const planner = await gw.planner();
    expect(await planner!.plan("open battery", obs)).toEqual({ ok: true, action: { kind: "tap", point: { x: 100, y: 300 } } });
    expect(sent).toHaveLength(1);
    set({ aiEnabled: false });
    expect(await planner!.plan("again", obs)).toMatchObject({ ok: false });
    expect(sent).toHaveLength(1);
  });

  it("keeps the key out of the request body", async () => {
    const { gw, sent } = setup(aiOn);
    gw.configure({ provider: "anthropic", model: "claude-test" });
    await (await gw.planner())!.plan("x", obs);
    expect(sent[0]?.body).not.toContain("SECRET");
  });
});

describe("AiGateway room rules for the AI", () => {
  const inHinge: Observation = { ...obs, uiSummary: "Application:Hinge\nButton:Like" };
  function withReply(reply: string, settings: Partial<Settings>) {
    const sent: string[] = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      sent.push(String(init.body));
      return new Response(JSON.stringify({ content: [{ type: "text", text: reply }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const gw = new AiGateway({ get: async () => "sk-test-key" }, () => ({ ...DEFAULT_SETTINGS, ...aiOn, ...settings }), fetchImpl);
    gw.configure({ provider: "anthropic", model: "claude-test" });
    return { gw, sent };
  }

  it("refuses without asking the model when the phone is not in the host's app", async () => {
    const { gw, sent } = withReply('{"kind":"tap","x":100,"y":300}', { aiApp: "Hinge" });
    const r = await (await gw.planner())!.plan("like her", { ...obs, uiSummary: "Application:Settings" });
    expect(r).toEqual({ ok: false, reason: "The phone is not in Hinge. The AI only works there in this room." });
    expect(sent).toHaveLength(0);
  });

  it("tells the model the rules, and lets an allowed action in the app through", async () => {
    const { gw, sent } = withReply('{"kind":"tap","x":100,"y":300}', { aiApp: "Hinge" });
    expect(await (await gw.planner())!.plan("like her", inHinge)).toMatchObject({ ok: true });
    expect(sent[0]).toContain("Stay inside the Hinge app");
  });

  it("refuses an action kind the host did not allow the AI", async () => {
    const { gw } = withReply('{"kind":"text","value":"hi"}', { aiActions: ["tap", "swipe"] });
    expect(await (await gw.planner())!.plan("say hi", inHinge)).toMatchObject({ ok: false, reason: expect.stringContaining("does not allow") });
  });

  it("refuses a swipe from the screen edge, which could leave the app", async () => {
    const { gw } = withReply('{"kind":"swipe","fromX":220,"fromY":940,"toX":220,"toY":400}', { aiApp: "Hinge" });
    expect(await (await gw.planner())!.plan("next", inHinge)).toMatchObject({ ok: false, reason: expect.stringContaining("could leave Hinge") });
  });
});

describe("parsePlan", () => {
  it("accepts only on-screen, well-formed actions", () => {
    expect(parsePlan('{"kind":"tap","x":500,"y":10}', { width: 440, height: 956 })).toMatchObject({ ok: false });
    expect(parsePlan("sure! here you go", undefined)).toMatchObject({ ok: false });
    expect(parsePlan('{"kind":"shell","cmd":"rm"}', undefined)).toMatchObject({ ok: false });
    expect(parsePlan('ok {"kind":"text","value":"hi"}', undefined)).toEqual({ ok: true, action: { kind: "text", value: "hi" } });
  });
});
