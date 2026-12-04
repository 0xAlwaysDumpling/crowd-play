// Pure helpers for Step 2 Go online (Req 8.11, 8.12, 8.14), ported from app.js
// renderNgrok / saveToken / the sharing part of renderFlow so they can be tested without
// a window. Tokens never reach the window; the controller sends labels ending in the
// token's last 4 characters.
import type { HostState } from "@/lib/bridge";
export type Sharing = HostState["sharing"];
export type NgrokToken = Sharing["ngrok"]["tokens"][number];
/** Where the Host copies an ngrok auth token from (app.js / legacy.html link). */
export const NGROK_TOKEN_URL = "https://dashboard.ngrok.com/get-started/your-authtoken";
/** The shape of an ngrok auth token, as app.js and the controller check it. */
export const NGROK_TOKEN = /^[A-Za-z0-9_-]{20,200}$/;
export const NGROK_TOKEN_ERROR = "That does not look like an ngrok auth token. Copy it again from the ngrok dashboard.";
export const isNgrokToken = (v: string) => NGROK_TOKEN.test(v.trim());
/**
 * The five Reachability_Checks in the order the controller runs them (sharing-contract
 * CHECK_LABELS), listed as not yet run before the first check.
 */
export const PENDING_CHECK_LABELS: readonly string[] = Object.freeze([
  "Installed",
  "Signed in",
  "Tunnel active",
  "Only the Room is exposed",
  "Reachable from outside your network",
]);
export interface TokenRow {
  readonly id: string;
  /** "Token ••••8f2a". */
  readonly title: string;
  /** Where the token comes from. */
  readonly detail: string;
  readonly active: boolean;
  /** Only tokens the app saved can be removed; the ngrok config's one belongs to the Host. */
  readonly removable: boolean;
}
/** The last 4 characters in a controller token label ("… ending in 8f2a"), or null. */
export function tokenTailOf(label: string): string | null {
  return /ending in (\S{1,8})$/.exec(label)?.[1] ?? null;
}
/** The saved ngrok tokens as radio rows (prototype `.opt`). */
export function tokenRowsOf(sharing: Sharing): TokenRow[] {
  const n = sharing.ngrok;
  return n.tokens.map((t) => {
    const tail = tokenTailOf(t.label);
    return {
      id: t.id,
      title: tail ? `Token ••••${tail}` : t.label,
      detail: t.source === "config" ? "From your ngrok config on this Mac" : "Saved on this Mac, encrypted",
      active: t.id === n.activeTokenId,
      removable: t.source === "saved",
    };
  });
}
/** The pill next to "ngrok auth token". */
export function installPillOf(installed: boolean | null): { readonly tone: "success" | "attention" | "neutral"; readonly text: string } {
  if (installed === true) return { tone: "success", text: "Installed" };
  if (installed === false) return { tone: "attention", text: "Not installed" };
  return { tone: "neutral", text: "Looking for ngrok" };
}
export type ShareCheckMark = "done" | "failed" | "later";
export interface ShareCheckRow {
  readonly key: string;
  readonly number: number;
  readonly label: string;
  readonly detail: string | null;
  readonly mark: ShareCheckMark;
}
/** The sharing checks as list rows; before the first check, the five checks as not run. */
export function shareCheckRowsOf(sharing: Sharing): ShareCheckRow[] {
  if (!sharing.checks.length) {
    return PENDING_CHECK_LABELS.map((label, i) => ({ key: label, number: i + 1, label, detail: null, mark: "later" }));
  }
  return sharing.checks.map((c, i) => ({
    key: `${i}-${c.label}`,
    number: i + 1,
    label: c.label,
    detail: c.detail ?? null,
    mark: c.passed ? "done" : "failed",
  }));
}
/** The passed-check count pill (Req 8.11): "5 of 5 passed", or "Not checked yet". */
export function checksPillOf(sharing: Sharing): { readonly tone: "success" | "attention" | "error" | "neutral"; readonly text: string } {
  if (sharing.checking) return { tone: "attention", text: "Checking" };
  const total = sharing.checks.length;
  if (!total) return { tone: "neutral", text: "Not checked yet" };
  const passed = sharing.checks.filter((c) => c.passed).length;
  return { tone: passed === total ? "success" : "error", text: `${passed} of ${total} passed` };
}
/**
 * Whether Check again can run (app.js btn-checks): a provider is chosen, ngrok is
 * installed, a token is in use, no check is running and no room is live.
 */
export function canCheckOf(state: HostState): boolean {
  const sh = state.sharing;
  return !!sh.selected && sh.ngrok.installed !== false && !!sh.ngrok.activeTokenId && !sh.checking && !state.room.active;
}
/** The toast from a check the app ran by itself, while it is under a minute old (app.js renderNgrok). */
export function recentToastOf(sharing: Sharing, now: number): string | null {
  const t = sharing.toast;
  return t && now - t.at < 60_000 ? t.message : null;
}
/** The line next to Continue. */
export function footHintOf(state: HostState): string {
  const sh = state.sharing;
  if (sh.ready) return "Sharing is ready";
  if (sh.checking) return "Running the checks…";
  if (sh.ngrok.installed === false) return "Install ngrok to get a link";
  if (!sh.ngrok.activeTokenId) return "Paste an ngrok auth token to continue";
  if (sh.state === "failed") return "Fix the failed check, then check again";
  return "Run the checks to continue";
}
export interface MapNode {
  readonly id: "friends" | "mac" | "phone";
  readonly title: string;
  readonly detail: string;
}
export interface SharingMap {
  readonly nodes: readonly [MapNode, MapNode, MapNode];
  /** The link between friends and the Mac (public), then between the Mac and the phone (local). */
  readonly links: readonly [string, string];
}
/** The Setup_Preview map (Req 8.12): friends' browsers → public HTTPS link → Mac ← cable → phone. */
export function sharingMapOf(state: HostState, phoneName: string | null, roomPort = 8780): SharingMap {
  const device = state.platform === "android" ? "Android phone" : "iPhone";
  return {
    nodes: [
      { id: "friends", title: "Friends' browsers", detail: "Anywhere, no install" },
      { id: "mac", title: "Room page on this Mac", detail: `Port ${roomPort}` },
      { id: "phone", title: phoneName ?? `Your ${device}`, detail: "Cable, never shared" },
    ],
    links: ["public HTTPS link", "stays on this Mac"],
  };
}
