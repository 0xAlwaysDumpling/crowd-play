// Pure helpers for Step 1 Connect your phone (Req 8.5, 8.6, 8.9, 8.13), ported from
// app.js renderSigning / pickTeam / renderFlow so they can be tested without a window.
import type { HostState } from "@/lib/bridge";
import type { PhoneStage } from "../steps";

export type Platform = HostState["platform"];
export type Signing = NonNullable<HostState["setup"]["signing"]>;
export type SetupState = HostState["setup"];

/** What each Phone type card lists as that platform's needs (prototype `.bigchoice`). */
export const PLATFORM_CHOICES: readonly { readonly id: Platform; readonly title: string; readonly needs: readonly string[] }[] = Object.freeze([
  { id: "ios", title: "iPhone", needs: ["A Mac with Xcode installed", "Any Apple ID (free works)", "A USB or USB‑C cable"] },
  { id: "android", title: "Android", needs: ["A USB cable", "USB debugging turned on", "Nothing to install on the phone"] },
]);

/** The line next to Continue on the Phone type screen. */
export function nextHintOf(platform: Platform): string {
  return platform === "ios" ? "Next: sign the control runner with your Apple ID" : "Next: connect your phone and turn on USB debugging";
}

/** A Team ID is 10 letters and digits, like ABCDE12345 (app.js team dialog). */
export const TEAM_ID = /^[A-Z0-9]{10}$/;
export const TEAM_ID_ERROR = "A Team ID is 10 letters and numbers, like ABCDE12345.";
export const normalizeTeamId = (v: string) => v.trim().toUpperCase();
export const isTeamId = (v: string) => TEAM_ID.test(normalizeTeamId(v));

export interface SigningDraft {
  readonly teamId: string;
  readonly bundleId: string;
}

/** The form values before the Host edits anything: saved values, else the only team and the suggestion. */
export function initialSigningDraft(g: Signing): SigningDraft {
  const only = g.teams.length === 1 ? (g.teams[0]?.teamId ?? "") : "";
  return { teamId: g.teamId || only, bundleId: g.bundleId || g.suggestedBundleId };
}

/** The suggested bundle ID for a team: the base plus the team in lower case, else the controller's suggestion. */
export function suggestedBundleOf(g: Signing, teamId: string): string {
  const t = normalizeTeamId(teamId);
  return TEAM_ID.test(t) ? `${g.bundleBase}.${t.toLowerCase()}` : g.suggestedBundleId;
}

/**
 * Selects a team, moving a suggested bundle ID along with it (app.js pickTeam). A bundle
 * ID the Host typed themselves is kept.
 */
export function pickTeam(g: Signing, draft: SigningDraft, teamId: string): SigningDraft {
  const b = draft.bundleId;
  const follows = !b || b === g.bundleBase || b.startsWith(g.bundleBase + ".");
  return { teamId, bundleId: follows ? `${g.bundleBase}.${teamId.toLowerCase()}` : b };
}

/** True when the draft's team is not one found on this Mac (the Enter a Team ID option). */
export function isCustomTeam(g: Signing, teamId: string): boolean {
  const t = normalizeTeamId(teamId);
  return t !== "" && !g.teams.some((x) => x.teamId === t);
}

/** "ABCDE12345 · expires Jan 1, 2027" for a team row. */
export function teamDetailOf(team: Signing["teams"][number]): string {
  const d = new Date(team.expires);
  const when = Number.isNaN(d.getTime()) ? team.expires : d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  return `${team.teamId} · expires ${when}`;
}

/** The saved signing team's name for the Connect and check header pill, or null when none is saved. */
export function signedByOf(g: Signing | null): string | null {
  if (!g || !g.teamId || !g.bundleId) return null;
  return g.teams.find((t) => t.teamId === g.teamId)?.name ?? g.teamId;
}

export type CheckMark = "done" | "now" | "later";
export interface CheckRow {
  readonly id: string;
  readonly number: number;
  readonly label: string;
  readonly mark: CheckMark;
}

/** The setup checks as list rows: done, the current one ("now"), and later ones. */
export function checkRowsOf(setup: SetupState): CheckRow[] {
  return setup.steps.map((st, i) => ({
    id: st.id,
    number: i + 1,
    label: st.label,
    mark: st.done ? "done" : st.current ? "now" : "later",
  }));
}

/** Short names for what a check waits for, for "Waiting for …" on the phone preview. */
const WAITING_FOR: Readonly<Record<string, string>> = Object.freeze({
  "usb-connected": "the cable",
  "mac-trusted": "Trust This Computer",
  "developer-mode": "Developer Mode",
  "wda-signed": "the runner to be signed",
  "developer-certificate-trusted": "the certificate trust",
  "ui-automation-enabled": "UI Automation",
  "android-developer-options": "Developer options",
  "android-usb-debugging": "USB debugging",
  "android-usb-connected": "the cable",
  "android-usb-authorized": "USB debugging to be allowed",
});

export interface PhonePreviewView {
  /** "waiting" draws the spinner ring, "plug" the plug icon, "ready" a check. */
  readonly kind: "plug" | "waiting" | "ready";
  readonly title: string;
  readonly detail: string;
}

/** What the Step 1 phone preview says setup is waiting for (Req 8.13). */
export function phonePreviewOf(state: HostState, stage: PhoneStage, phoneName: string | null): PhonePreviewView {
  const s = state.setup;
  const device = state.platform === "android" ? "Android phone" : "iPhone";
  if (s.ready) return { kind: "ready", title: "Phone ready", detail: phoneName ?? device };
  if (stage === "platform") return { kind: "plug", title: "Plug in your phone", detail: "Any port on this Mac" };
  if (stage === "signing") return { kind: "plug", title: "Waiting for Apple signing", detail: "Pick a signing team" };
  const current = s.steps.find((st) => st.current);
  if (!current) return { kind: "waiting", title: "Checking your phone", detail: device };
  return { kind: "waiting", title: `Waiting for ${WAITING_FOR[current.id] ?? current.label}`, detail: phoneName ?? device };
}
