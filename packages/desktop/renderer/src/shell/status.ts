// What the Status_Block shows for Phone, Sharing and AI (Req 4), derived from the
// AppController state. Pure, so it can be tested without a window.
//
// Tones: "ok" when the subsystem is ready (the only tone drawn in brand green), "waiting"
// while it is being set up, checked or needs a fix, and "off" when nothing is set up yet.
import type { HostState } from "../lib/bridge";
import type { Route } from "./routes";

export type StatusTone = "ok" | "waiting" | "off";
export type StatusId = "phone" | "sharing" | "ai";

export interface StatusEntry {
  readonly id: StatusId;
  readonly label: string;
  readonly tone: StatusTone;
  /** The status word shown after the label. */
  readonly word: string;
  /** Where clicking the entry goes: the screen where the subsystem is set up or fixed (Req 4.6). */
  readonly target: Route;
}

export interface Status {
  readonly phone: StatusEntry;
  readonly sharing: StatusEntry;
  readonly ai: StatusEntry;
}

export const STATUS_TARGETS: Readonly<Record<StatusId, Route>> = Object.freeze({
  phone: Object.freeze({ nav: "room", step: "phone" }),
  sharing: Object.freeze({ nav: "room", step: "sharing" }),
  ai: Object.freeze({ nav: "settings", section: "ai" }),
});

const PHONE_CAUSES = new Set(["usb-disconnected", "phone-locked", "runner-stopped"]);

/**
 * The phone's name from the ready summary ("Your phone is ready: iPhone 15, iOS 17.2."),
 * without the OS version. Null when the summary is missing or does not name a phone.
 */
export function phoneNameOf(summary: string | null | undefined): string | null {
  if (!summary) return null;
  const rest = summary.replace(/^Your phone is ready:\s*/, "").replace(/\.$/, "").trim();
  const name = rest.replace(/,\s*(iOS|Android)\b[^,]*$/, "").trim();
  return name || null;
}

export function providerNameOf(state: HostState): string | null {
  return state.sharing.offered.find((p) => p.id === state.sharing.selected)?.displayName ?? null;
}

function entry(id: StatusId, tone: StatusTone, word: string): StatusEntry {
  const label = id === "phone" ? "Phone" : id === "sharing" ? "Sharing" : "AI";
  return { id, label, tone, word, target: STATUS_TARGETS[id] };
}

function phoneStatus(s: HostState): StatusEntry {
  const causes = s.recovery?.causes ?? [];
  if (causes.some((c) => PHONE_CAUSES.has(c))) return entry("phone", "waiting", "Needs a fix");
  if (s.setup.ready) return entry("phone", "ok", phoneNameOf(s.setup.summary) ?? "Ready");
  if (s.setup.failure) return entry("phone", "waiting", "Needs a fix");
  if (s.setup.autoChecking || s.setup.steps.some((step) => step.done)) return entry("phone", "waiting", "Setting up");
  return entry("phone", "off", "Not set up");
}

function sharingStatus(s: HostState): StatusEntry {
  const sh = s.sharing;
  if ((s.recovery?.causes ?? []).includes("sharing-unreachable")) return entry("sharing", "waiting", "Needs a fix");
  if (sh.ready) return entry("sharing", "ok", providerNameOf(s) ?? "Ready");
  if (sh.checking || sh.autoSetup?.running || sh.state === "checking") return entry("sharing", "waiting", "Checking");
  if (sh.state === "failed") return entry("sharing", "waiting", "Needs a fix");
  return entry("sharing", "off", "Not set up");
}

function aiStatus(s: HostState): StatusEntry {
  const subs = s.ai.subscriptions;
  if (s.ai.configured || subs.some((a) => a.status === "connected")) return entry("ai", "ok", "Connected");
  // No AI_Account is connected, so the word stays "Connect" (Req 4.5); a sign-in in progress waits.
  const signingIn = subs.some((a) => a.status === "starting" || a.status === "pending");
  return entry("ai", signingIn ? "waiting" : "off", "Connect");
}

/** The three Status_Block entries. Before the first state arrives every entry is off. */
export function statusOf(state: HostState | null | undefined): Status {
  if (!state) {
    return { phone: entry("phone", "off", "Loading"), sharing: entry("sharing", "off", "Loading"), ai: entry("ai", "off", "Loading") };
  }
  return { phone: phoneStatus(state), sharing: sharingStatus(state), ai: aiStatus(state) };
}

export function statusEntries(status: Status): readonly StatusEntry[] {
  return [status.phone, status.sharing, status.ai];
}
