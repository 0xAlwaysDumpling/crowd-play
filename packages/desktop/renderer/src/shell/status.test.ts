import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TooltipProvider } from "@phone-harness/ui/components/ui/tooltip";
import type { HostState } from "../lib/bridge";
import { StatusBlock } from "./StatusBlock";
import { phoneNameOf, statusOf } from "./status";

/** A HostState with only the fields statusOf reads; nothing set up yet. */
function hostState(over: { setup?: Partial<HostState["setup"]>; sharing?: Partial<HostState["sharing"]>; ai?: Partial<HostState["ai"]>; causes?: string[] } = {}): HostState {
  return {
    setup: { ready: false, summary: null, failure: null, autoChecking: false, steps: [], ...over.setup },
    sharing: { offered: [{ id: "ngrok", displayName: "ngrok" }], selected: null, state: "unconfigured", ready: false, checking: false, autoSetup: null, ...over.sharing },
    ai: { configured: false, subscriptions: [], ...over.ai },
    recovery: { causes: over.causes ?? [], guidance: [] },
  } as unknown as HostState;
}

describe("statusOf", () => {
  it("is off with Connect for AI when nothing is set up", () => {
    const s = statusOf(hostState());
    expect([s.phone.tone, s.sharing.tone, s.ai.tone]).toEqual(["off", "off", "off"]);
    expect(s.ai.word).toBe("Connect");
  });

  it("names the phone and the provider when ready", () => {
    const s = statusOf(
      hostState({
        setup: { ready: true, summary: "Your phone is ready: iPhone 15, iOS 17.2." },
        sharing: { ready: true, selected: "ngrok", state: "ready" },
        ai: { configured: true },
      }),
    );
    expect(s.phone).toMatchObject({ tone: "ok", word: "iPhone 15" });
    expect(s.sharing).toMatchObject({ tone: "ok", word: "ngrok" });
    expect(s.ai).toMatchObject({ tone: "ok", word: "Connected" });
  });

  it("waits while setting up or checking, and keeps Connect during AI sign-in", () => {
    const s = statusOf(
      hostState({
        setup: { steps: [{ id: "a", label: "A", done: true, current: false }] },
        sharing: { checking: true, selected: "ngrok" },
        ai: { subscriptions: [{ provider: "claude", status: "pending", installed: true }] as HostState["ai"]["subscriptions"] },
      }),
    );
    expect([s.phone.tone, s.sharing.tone, s.ai.tone]).toEqual(["waiting", "waiting", "waiting"]);
    expect(s.ai.word).toBe("Connect");
  });

  it("points each entry at its setup or settings screen", () => {
    const s = statusOf(null);
    expect(s.phone.target).toEqual({ nav: "room", step: "phone" });
    expect(s.sharing.target).toEqual({ nav: "room", step: "sharing" });
    expect(s.ai.target).toEqual({ nav: "settings", section: "ai" });
  });

  it("reads the phone name from the ready summary", () => {
    expect(phoneNameOf("Your phone is ready: Pixel 8, Android 14.")).toBe("Pixel 8");
    expect(phoneNameOf(null)).toBeNull();
  });

  it("keeps multi-word phone names and drops only the OS version", () => {
    expect(phoneNameOf("Your phone is ready: iPhone 17 Pro Max, iOS 27.2.1.")).toBe("iPhone 17 Pro Max");
    expect(phoneNameOf("Your phone is ready: Google Pixel 8, Android 15.")).toBe("Google Pixel 8");
    expect(phoneNameOf("")).toBeNull();
    expect(phoneNameOf(undefined)).toBeNull();
  });

  it("shows Loading, off, for every entry before the first state arrives", () => {
    for (const s of [statusOf(null), statusOf(undefined)]) {
      expect([s.phone, s.sharing, s.ai].map((e) => [e.tone, e.word])).toEqual([
        ["off", "Loading"],
        ["off", "Loading"],
        ["off", "Loading"],
      ]);
    }
  });

  it("labels the entries Phone, Sharing and AI", () => {
    const s = statusOf(hostState());
    expect([s.phone.label, s.sharing.label, s.ai.label]).toEqual(["Phone", "Sharing", "AI"]);
    expect(s.phone.word).toBe("Not set up");
    expect(s.sharing.word).toBe("Not set up");
  });

  describe("phone", () => {
    const ready = { ready: true, summary: "Your phone is ready: iPhone 15, iOS 17.2." };

    it("falls back to Ready when the summary has no name", () => {
      expect(statusOf(hostState({ setup: { ready: true, summary: null } })).phone).toMatchObject({ tone: "ok", word: "Ready" });
    });

    it("waits while the auto-check runs", () => {
      expect(statusOf(hostState({ setup: { autoChecking: true } })).phone).toMatchObject({ tone: "waiting", word: "Setting up" });
    });

    it("waits with Needs a fix on a setup failure", () => {
      const failure = { title: "Trust this computer", detail: "", action: "" } as unknown as HostState["setup"]["failure"];
      expect(statusOf(hostState({ setup: { failure } })).phone).toMatchObject({ tone: "waiting", word: "Needs a fix" });
    });

    it("waits with Needs a fix on a phone recovery cause, even when ready", () => {
      for (const cause of ["usb-disconnected", "phone-locked", "runner-stopped"]) {
        expect(statusOf(hostState({ setup: ready, causes: [cause] })).phone).toMatchObject({ tone: "waiting", word: "Needs a fix" });
      }
    });

    it("ignores recovery causes that belong to sharing", () => {
      expect(statusOf(hostState({ setup: ready, causes: ["sharing-unreachable"] })).phone).toMatchObject({ tone: "ok", word: "iPhone 15" });
    });
  });

  describe("sharing", () => {
    it("falls back to Ready when the selected provider is not offered", () => {
      const s = statusOf(hostState({ sharing: { ready: true, selected: "cloudflare-tunnel", state: "ready" } }));
      expect(s.sharing).toMatchObject({ tone: "ok", word: "Ready" });
    });

    it("waits with Checking while auto-setup runs or the state is checking", () => {
      const autoSetup = { running: true } as unknown as HostState["sharing"]["autoSetup"];
      for (const sharing of [{ autoSetup }, { state: "checking" }] as Partial<HostState["sharing"]>[]) {
        expect(statusOf(hostState({ sharing })).sharing).toMatchObject({ tone: "waiting", word: "Checking" });
      }
    });

    it("waits with Needs a fix when the check failed or sharing is unreachable", () => {
      expect(statusOf(hostState({ sharing: { state: "failed" } })).sharing).toMatchObject({ tone: "waiting", word: "Needs a fix" });
      const s = statusOf(hostState({ sharing: { ready: true, selected: "ngrok", state: "ready" }, causes: ["sharing-unreachable"] }));
      expect(s.sharing).toMatchObject({ tone: "waiting", word: "Needs a fix" });
    });
  });

  describe("AI", () => {
    const subs = (...statuses: string[]) =>
      statuses.map((status) => ({ provider: "claude", status, installed: true })) as unknown as HostState["ai"]["subscriptions"];

    it("is ok when any subscription is connected", () => {
      expect(statusOf(hostState({ ai: { subscriptions: subs("failed", "connected") } })).ai).toMatchObject({ tone: "ok", word: "Connected" });
    });

    it("waits with Connect while a sign-in is starting", () => {
      expect(statusOf(hostState({ ai: { subscriptions: subs("starting") } })).ai).toMatchObject({ tone: "waiting", word: "Connect" });
    });

    it("stays off with Connect when no account is connected or signing in", () => {
      expect(statusOf(hostState({ ai: { subscriptions: subs("failed") } })).ai).toMatchObject({ tone: "off", word: "Connect" });
    });
  });

  it("keeps the same targets whatever the state", () => {
    const states = [
      hostState(),
      hostState({ setup: { ready: true }, sharing: { ready: true, selected: "ngrok" }, ai: { configured: true } }),
      hostState({ sharing: { state: "failed" }, causes: ["usb-disconnected"] }),
    ];
    for (const st of states) {
      const s = statusOf(st);
      expect(s.phone.target).toEqual({ nav: "room", step: "phone" });
      expect(s.sharing.target).toEqual({ nav: "room", step: "sharing" });
      expect(s.ai.target).toEqual({ nav: "settings", section: "ai" });
    }
  });
});

describe("StatusBlock", () => {
  it("shows a dot and word for each entry, full and compact", () => {
    const state = hostState({ setup: { ready: true, summary: "Your phone is ready: iPhone 15, iOS 17.2." } });
    const full = renderToStaticMarkup(createElement(StatusBlock, { state, onNavigate: () => {} }));
    for (const text of [">Phone<", ">iPhone 15<", ">Sharing<", ">Not set up<", ">AI<", ">Connect<"]) expect(full).toContain(text);
    expect(full.match(/data-tone=/g)).toHaveLength(3);
    const compact = renderToStaticMarkup(createElement(TooltipProvider, null, createElement(StatusBlock, { state, onNavigate: () => {}, compact: true })));
    expect(compact).toContain('aria-label="Phone: iPhone 15"');
    expect(compact.match(/data-tone=/g)).toHaveLength(3);
  });
});
