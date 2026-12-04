import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { HostState } from "@/lib/bridge";
import { AiSection } from "./AiSection";
import { type AiConnection, anyConnected, keyStatus, localStatus, otherBusy, otherStatus, subscriptionView } from "./aiAccounts";
import type { AutoSave } from "./useAutoSave";

const conn = (c: Partial<AiConnection> & Pick<AiConnection, "provider" | "status">): AiConnection => ({ installed: true, ...c });

describe("subscriptionView", () => {
  it("follows the sign-in states from Connect to Disconnect", () => {
    expect(subscriptionView(undefined, "claude")).toMatchObject({ status: "Not connected", action: "connect", signingIn: false });
    expect(subscriptionView(conn({ provider: "claude", status: "starting" }), "claude")).toMatchObject({ action: "cancel", signingIn: true });
    expect(subscriptionView(conn({ provider: "chatgpt", status: "pending", userCode: "ABCD-1234" }), "chatgpt")).toMatchObject({ action: "cancel", signingIn: true });
    expect(subscriptionView(conn({ provider: "claude", status: "error", message: "Timed out." }), "claude")).toMatchObject({ status: "Timed out.", action: "retry" });
    expect(subscriptionView(conn({ provider: "claude", status: "connected" }), "claude")).toMatchObject({ status: "Connected", action: "disconnect", connected: true });
  });
  it("asks to check again when the CLI is not installed", () => {
    const v = subscriptionView(conn({ provider: "chatgpt", status: "disconnected", installed: false }), "chatgpt");
    expect(v.action).toBe("check-again");
    expect(v.status).toContain("Codex CLI");
  });
});

describe("API key row and AI switch", () => {
  it("names the connected key accounts", () => {
    expect(keyStatus([])).toBe("OpenRouter or OpenCode Zen");
    expect(keyStatus([conn({ provider: "openrouter", status: "connected" })])).toBe("OpenRouter key connected");
  });
  it("counts any connected account", () => {
    const ai = (subscriptions: AiConnection[]) => ({ ai: { configured: false, subscriptions } });
    expect(anyConnected(null)).toBe(false);
    expect(anyConnected(ai([conn({ provider: "claude", status: "pending" })]))).toBe(false);
    expect(anyConnected(ai([conn({ provider: "grok", status: "connected" })]))).toBe(true);
  });
});

describe("AiSection", () => {
  const autoSave: AutoSave = { value: () => false as never, error: () => null, save: async () => {} };
  const render = (subscriptions: AiConnection[]) => {
    const state = { ai: { configured: false, subscriptions }, settings: {} } as unknown as HostState;
    return renderToStaticMarkup(createElement(AiSection, { state, call: (async () => undefined) as never, navigate: () => {}, autoSave }));
  };
  it("shows the three AI_Account rows and the switch (prototype order)", () => {
    const html = render([]);
    const order = ["Let friends ask the AI", "Claude subscription", "ChatGPT subscription", "API key"].map((t) => html.indexOf(t));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html.match(/>Connect</g)).toHaveLength(2);
    expect(html).toContain(">Add key<");
    expect(html).not.toMatch(/plug/i);
  });
  it("shows the ChatGPT device code while signing in and Disconnect once connected", () => {
    const html = render([
      conn({ provider: "chatgpt", status: "pending", verificationUrl: "https://auth.openai.com/codex/device", userCode: "ABCD-1234" }),
      conn({ provider: "claude", status: "connected" }),
    ]);
    expect(html).toContain("ABCD-1234");
    expect(html).toContain("Open ChatGPT sign-in");
    expect(html).toContain('aria-label="Disconnect Claude"');
  });
  it("asks for the Claude code while its sign-in waits for one", () => {
    const html = render([conn({ provider: "claude", status: "pending", verificationUrl: "https://claude.ai/oauth/authorize", needsCode: true })]);
    expect(html).toContain("Code from the Claude sign-in page");
    expect(html).toContain(">Submit code<");
  });
  it("keeps app.js's other accounts behind a collapsed Other accounts row", () => {
    const html = render([]);
    expect(html).toContain("Other accounts");
    expect(html).toContain("Antigravity, Grok or a local model");
    expect(html).not.toContain("Local model");
  });
  it("opens Other accounts while one of them is signing in", () => {
    const html = render([conn({ provider: "antigravity", status: "pending" })]);
    expect(html).toContain("browser opened by Antigravity");
    expect(html).toContain("Grok");
    expect(html).toContain("Local model");
  });
});

describe("Other accounts", () => {
  it("names connected other accounts and the local model state", () => {
    expect(otherStatus([conn({ provider: "local", status: "connected" })])).toBe("Local model connected");
    expect(otherBusy([conn({ provider: "grok", status: "starting" })])).toBe(true);
    expect(otherBusy([conn({ provider: "claude", status: "pending" })])).toBe(false);
    expect(localStatus(conn({ provider: "local", status: "disconnected", installed: false }))).toContain("Install OpenCode");
    expect(subscriptionView(conn({ provider: "grok", status: "disconnected", installed: false }), "grok").status).toContain("Grok CLI");
  });
});
