// Pure derivations for the phone-first Viewer_Page (Requirement 17): turn bar text and
// countdown, the join sheet's rules summary, tab visibility and the composer modes.
import type { Connection } from "./useRoom";
import { normalizeTheme, type RoomRules, type RoomTheme, type ViewerState } from "./types";

/** The Room server does not know the phone's name, so the page uses one generic title. */
export const PHONE_NAME = "Shared phone";

/** "0:18", "1:05": whole seconds rounded up, so 0:00 shows only once the time is up. */
export function formatCountdown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** "30 s", "2 min", "1 min 30 s" for the turn length pill. */
export function formatDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  const rest = s % 60;
  return rest ? `${m} min ${rest} s` : `${m} min`;
}

export type Tone = "neutral" | "attention" | "error";

export type TurnView =
  /** Connection or room status in place of a turn (joining, reconnecting, blocked, anarchy). */
  | { readonly kind: "status"; readonly tone: Tone; readonly text: string }
  | {
      readonly kind: "turn";
      /** "Your turn", "Maya's turn" or "Waiting for a turn". */
      readonly label: string;
      readonly mine: boolean;
      /** "You're next", "3 ahead of you", or null. */
      readonly queue: string | null;
      /** Share of the turn left, 0 to 1; null when unknown. */
      readonly left: number | null;
      /** "0:18", or null when unknown. */
      readonly countdown: string | null;
    };

export interface TurnInput {
  readonly connection: Connection;
  readonly error: string | null;
  readonly state: ViewerState | null;
  readonly busy: boolean;
  readonly turnEndsAt: number | null;
  readonly now: number;
}

/** What the turn bar shows (Requirements 17.4, 17.5). */
export function turnView({ connection, error, state, busy, turnEndsAt, now }: TurnInput): TurnView {
  if (connection === "error") return { kind: "status", tone: "error", text: error ?? "Could not join the room." };
  if (connection === "reconnecting") return { kind: "status", tone: "attention", text: "Reconnecting…" };
  if (connection === "lobby" || connection === "joining") return { kind: "status", tone: "neutral", text: "Joining…" };
  if (!state) return { kind: "status", tone: "neutral", text: "Connecting…" };
  if (state.blocked) return { kind: "status", tone: "error", text: state.blocked.message };
  if (state.mode === "anarchy") return { kind: "status", tone: busy ? "attention" : "neutral", text: busy ? "Sending to the phone…" : "Anyone can tap now." };
  const holder = state.yourTurn ? null : (state.viewers ?? []).find((v) => v.id === state.turnHolderId);
  const label = state.yourTurn ? "Your turn" : holder ? `${holder.name}'s turn` : "Waiting for a turn";
  const queue = state.yourTurn || state.queuePosition < 0 ? null : state.queuePosition === 0 ? "You're next" : `${state.queuePosition + 1} ahead of you`;
  const total = state.turnDurationMs ?? 0;
  const remaining = turnEndsAt === null ? null : Math.max(0, turnEndsAt - now);
  return {
    kind: "turn",
    label,
    mine: state.yourTurn,
    queue,
    left: remaining === null || total <= 0 ? null : Math.min(1, remaining / total),
    countdown: remaining === null ? null : formatCountdown(remaining),
  };
}

/** The pills under the join sheet (Requirement 17.1), e.g. "Take turns · 30 s", "Tap, swipe, type". */
export function rulesSummary(rules: RoomRules): string[] {
  const out = [rules.admissionMode === "turn" ? `Take turns · ${formatDuration(rules.turnDurationMs)}` : "Everyone at once"];
  const verbs: string[] = [];
  if (rules.allowedActions.includes("tap")) verbs.push("tap");
  if (rules.allowedActions.includes("swipe")) verbs.push("swipe");
  if (rules.allowedActions.includes("text")) verbs.push("type");
  if (aiOn(rules)) verbs.push("ask the AI");
  // Swipe night (Requirement 4.5): a swipe-only room reads "Swipe only" rather than "Swipe".
  const swipeOnly = rules.allowedActions.length === 1 && rules.allowedActions[0] === "swipe";
  if (swipeOnly && normalizeTheme(rules.roomTheme) === "swipe-night") out.push("Swipe only");
  else out.push(verbs.length ? capitalise(verbs.join(", ")) : "Watch only");
  out.push(rules.screenshotPermission ? "Screenshots on" : "Screenshots off");
  if (rules.chatMute) out.push("Chat off");
  return out;
}

/**
 * The join sheet title. Swipe night (Requirements 4.1, 4.6): the page does not know the
 * Host's name, so the phone name stands in for it.
 */
export function joinTitle(theme: RoomTheme = "default"): string {
  return theme === "swipe-night" ? `Join ${PHONE_NAME}'s swipe night` : "Join the shared phone";
}
/** The join sheet line under the title; swipe night wording per Requirements 4.2 to 4.4. */
export function joinPrompt(viewers: number | null, theme: RoomTheme = "default"): string {
  if (theme === "swipe-night") {
    const blame = "Pick a name so the room knows who to blame.";
    if (viewers === null) return blame;
    if (viewers === 0) return `Be the first to swipe. ${blame}`;
    return `${viewers === 1 ? "1 friend is" : `${viewers} friends are`} swiping. ${blame}`;
  }
  const tail = "Pick a name so they know who's tapping.";
  if (viewers === null) return "Pick a name so friends know who's tapping.";
  if (viewers === 0) return "You're the first one here. Pick a name so friends know who's tapping.";
  return `${viewers === 1 ? "1 friend is" : `${viewers} friends are`} here. ${tail}`;
}

/** AI access for this Viewer: the Host turned AI on and allows the agent-task action. */
export function aiOn(rules: RoomRules | null): boolean {
  return Boolean(rules?.aiEnabled && rules.allowedActions.includes("agent-task"));
}

export type TabId = "controls" | "chat" | "shots";

/**
 * Tabs shown: Controls only under 900px (on wide screens the type box sits under the
 * phone), Shots only while Screenshot_Permission is on (Requirements 14.6, 17.6, 17.7).
 */
export function visibleTabs(wide: boolean, shotsOn: boolean): TabId[] {
  const tabs: TabId[] = wide ? ["chat"] : ["controls", "chat"];
  if (shotsOn) tabs.push("shots");
  return tabs;
}

/** The chosen tab if shown, else the first shown tab. */
export function resolveTab(chosen: TabId, tabs: readonly TabId[]): TabId {
  return tabs.includes(chosen) ? chosen : tabs[0]!;
}

/** The first avatars and the "+N" count for the rest (Requirement 17.3). */
export function avatarStack<T>(viewers: readonly T[], max = 3): { shown: T[]; extra: number } {
  return viewers.length <= max ? { shown: [...viewers], extra: 0 } : { shown: viewers.slice(0, max), extra: viewers.length - max };
}

export type ComposerMode = "type" | "ai";

/** Modes the combined input offers; the toggle shows only when there are two (Requirements 17.8, 17.9). */
export function composerModes(allowsText: boolean, ai: boolean): ComposerMode[] {
  const modes: ComposerMode[] = [];
  if (allowsText) modes.push("type");
  if (ai) modes.push("ai");
  return modes;
}

function capitalise(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
