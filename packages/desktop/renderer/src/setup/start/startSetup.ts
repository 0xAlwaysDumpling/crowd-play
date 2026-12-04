// Pure helpers for Step 3 Start the room (Req 9.5-9.8), after phone-design-1 prototype.html
// `#t-setup-start` and viewer-prototype.html: the readiness line next to Start room, and the
// Friends_Preview model (what the Viewer_Page will offer under the current Room_Rules).
// Kept out of the components so they can be tested without a window.
import type { ActionKind } from "@phone-harness/core";
import type { HostState } from "@/lib/bridge";
import { matchPreset, type RoomRules } from "@/rules/presets";
import { phoneNameOf, providerNameOf } from "@/shell/status";

export interface Readiness {
  /** True when Start room can run: phone and sharing ready, no crash hold, no live room. */
  readonly ready: boolean;
  readonly text: string;
}

/** The line next to Start room (Req 9.7), with app.js's btn-start conditions. */
export function readinessOf(state: HostState): Readiness {
  if (state.room.active) return { ready: false, text: "The room is already running" };
  if (!state.setup.ready) return { ready: false, text: "Finish connecting your phone first" };
  if (!state.sharing.ready) return { ready: false, text: "Finish going online first" };
  if (state.controls.crash) return { ready: false, text: "Check the phone and press Resume first" };
  const phone = phoneNameOf(state.setup.summary) ?? (state.platform === "android" ? "Your Android phone" : "Your iPhone");
  return { ready: true, text: `${phone} and ${providerNameOf(state) ?? "sharing"} are ready` };
}

/** "0:30", "1:05", "10:00". */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/**
 * The address shown in the preview's browser bar: the tunnel host from the passed
 * "Tunnel active" check plus a room path, or a generic label before there is one.
 */
export function previewAddressOf(state: HostState): string {
  const detail = state.sharing.checks.find((c) => c.label === "Tunnel active" && c.passed)?.detail ?? "";
  const host = /^(?:https?:\/\/)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)/i.exec(detail.trim())?.[1];
  return host ? `${host}/r/…` : "Your room link";
}

export interface PreviewAction {
  readonly kind: ActionKind;
  readonly label: string;
  /** Whether friends get this control. Off controls are drawn struck through. */
  readonly on: boolean;
}

export type PreviewTabId = "controls" | "chat" | "shots";

export interface PreviewTab {
  readonly id: PreviewTabId;
  readonly label: string;
  /** Chat while Chat_Mute is on: friends read but cannot send. */
  readonly muted?: boolean;
}

export interface FriendsPreviewModel {
  /** The turn bar: one friend's turn with the turn length, or anyone at any time. */
  readonly turn: { readonly mode: "turn"; readonly holder: string; readonly clock: string; readonly seconds: number } | { readonly mode: "anarchy"; readonly text: string };
  readonly actions: readonly PreviewAction[];
  readonly tabs: readonly PreviewTab[];
  /** How past actions appear (proof visibility). */
  readonly proof: { readonly mode: RoomRules["proofVisibility"]; readonly text: string };
  readonly chat: string;
  /** Null when Screenshot_Permission is off (no Shots tab). */
  readonly shots: string | null;
  /** The swipe-night theme preview (swipe-night Req 2.9), or null under the default theme. */
  readonly swipeNight: SwipeNightPreview | null;
}

export interface SwipeNightPreview {
  /** The coral Swipe left / Swipe right controls; off when swipe is not an allowed action. */
  readonly controls: readonly { readonly dir: "left" | "right"; readonly label: string; readonly on: boolean }[];
  /** The swipe-night Reaction_Set (swipe-night Req 3.2). */
  readonly reactions: readonly string[];
  /** The Swipe_Night_Preset note (swipe-night Req 9.2), or null once the rules stop matching it. */
  readonly note: string | null;
}

/** The swipe-night Reaction_Set, the same values as the Room_Server's `SWIPE_NIGHT_REACTIONS`. */
export const SWIPE_NIGHT_PREVIEW_REACTIONS: readonly string[] = ["\u2764\uFE0F", "🚩", "😂", "🙈"];

export const SWIPE_NIGHT_PRESET_NOTE =
  "Swipe only, 20-second turns and screenshots off keep profiles on the phone and swipes at human speed.";

function swipeNightPreviewOf(rules: RoomRules): SwipeNightPreview | null {
  if (rules.roomTheme !== "swipe-night") return null;
  const on = rules.allowedActions.includes("swipe");
  return {
    controls: [
      { dir: "left", label: "Swipe left", on },
      { dir: "right", label: "Swipe right", on },
    ],
    reactions: SWIPE_NIGHT_PREVIEW_REACTIONS,
    note: matchPreset(rules) === "swipe-night" ? SWIPE_NIGHT_PRESET_NOTE : null,
  };
}

const PREVIEW_ACTIONS: readonly { readonly kind: ActionKind; readonly label: string }[] = [
  { kind: "tap", label: "Tap" },
  { kind: "swipe", label: "Swipe" },
  { kind: "text", label: "Type" },
  { kind: "agent-task", label: "Ask AI" },
];

const PROOF_TEXT: Readonly<Record<RoomRules["proofVisibility"], string>> = {
  "result-only": "Past actions show the result only",
  blurred: "Past actions show blurred screenshots",
  full: "Past actions show full screenshots",
};

/**
 * What the Viewer_Page offers under `rules` (Req 9.5, 9.6). Ask AI is offered only while it is
 * an allowed action, "Let friends ask the AI" is on and an AI account is connected.
 */
export function friendsPreviewOf(rules: RoomRules, aiConfigured: boolean): FriendsPreviewModel {
  const actions = PREVIEW_ACTIONS.map(({ kind, label }) => ({
    kind,
    label,
    on: rules.allowedActions.includes(kind) && (kind !== "agent-task" || (rules.aiEnabled && aiConfigured)),
  }));
  const tabs: PreviewTab[] = [
    { id: "controls", label: "Controls" },
    { id: "chat", label: "Chat", ...(rules.chatMute ? { muted: true } : {}) },
  ];
  if (rules.screenshotPermission) tabs.push({ id: "shots", label: "Shots" });
  return {
    turn:
      rules.admissionMode === "turn"
        ? { mode: "turn", holder: "Maya’s turn", clock: formatClock(rules.turnDurationMs), seconds: Math.round(rules.turnDurationMs / 1000) }
        : { mode: "anarchy", text: "Anyone can act, any time" },
    actions,
    tabs,
    proof: { mode: rules.proofVisibility, text: PROOF_TEXT[rules.proofVisibility] },
    chat: rules.chatMute ? "Chat is muted: friends can read it but not send" : "Friends can chat and react",
    shots: rules.screenshotPermission ? "Friends can keep screenshots in Shots" : null,
    swipeNight: swipeNightPreviewOf(rules),
  };
}
