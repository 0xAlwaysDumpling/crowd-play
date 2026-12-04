// Pure helpers for the Room_Screen (Req 5.2, 5.7-5.9): the time since the room started,
// the current turn, the Viewer list, the provider's checks and the Activity rows. Kept free
// of React and the bridge so they can be tested with plain data.
import type { HostState } from "@/lib/bridge";

/** How long ago `at` was, e.g. "just now", "25 s ago", "3 min ago", "2 h ago". */
export function timeSince(at: number, now: number): string {
  const s = Math.floor(Math.max(0, now - at) / 1000);
  if (s < 5) return "just now";
  if (s < 60) return `${s} s ago`;
  const min = Math.floor(s / 60);
  if (min < 60) return `${min} min ago`;
  return `${Math.floor(min / 60)} h ago`;
}

/** The Toolbar's "Started 14 min ago", or null when the start time is unknown. */
export function startedText(startedAt: number | null | undefined, now: number): string | null {
  if (startedAt == null || !Number.isFinite(startedAt)) return null;
  const s = Math.floor(Math.max(0, now - startedAt) / 1000);
  if (s < 60) return "Started just now";
  const min = Math.floor(s / 60);
  if (min < 60) return `Started ${min} min ago`;
  const h = Math.floor(min / 60);
  return min % 60 ? `Started ${h} h ${min % 60} min ago` : `Started ${h} h ago`;
}

export interface TurnView {
  readonly holderName: string;
  /** Whole seconds left, never below 0. */
  readonly secondsLeft: number;
  /** Share of the turn left, 0 to 1, for the bar. */
  readonly fractionLeft: number;
}

/**
 * The current turn while the room takes turns and a present Viewer holds it; null otherwise
 * (no Viewers, or "Anyone, any time").
 */
export function turnView(state: HostState, now: number): TurnView | null {
  const { turn, people } = state.room;
  if (state.settings.admissionMode !== "turn" || !turn?.holder) return null;
  const holder = people?.find((p) => p.id === turn.holder);
  if (!holder) return null;
  const total = state.settings.turnDurationMs;
  const left = turn.startedAt === null || total <= 0 ? total : Math.min(total, Math.max(0, turn.startedAt + total - now));
  return { holderName: holder.name, secondsLeft: Math.ceil(left / 1000), fractionLeft: total > 0 ? left / total : 0 };
}

export interface PersonView {
  readonly id: string;
  readonly name: string;
  readonly initial: string;
  readonly current: boolean;
  readonly next: boolean;
}

/** The present Viewers in join order, marking the turn holder and the next in line (turns only). */
export function peopleView(state: HostState): PersonView[] {
  const turns = state.settings.admissionMode === "turn";
  const turn = state.room.turn;
  const present = new Set((state.room.people ?? []).map((p) => p.id));
  const nextId = turns ? (turn?.queue.find((id) => present.has(id)) ?? null) : null;
  return (state.room.people ?? []).map((p) => ({
    id: p.id,
    name: p.name,
    initial: (Array.from(p.name.trim())[0] ?? "?").toUpperCase(),
    current: turns && turn?.holder === p.id,
    next: p.id === nextId,
  }));
}

/** "5 of 5 checks passed", or null before any check ran. */
export function checksText(state: HostState): string | null {
  const checks = state.sharing.checks;
  if (!checks.length) return null;
  return `${checks.filter((c) => c.passed).length} of ${checks.length} checks passed`;
}

/** One `proofHistory` item as the Room screen reads it. */
export interface ActivityItem {
  readonly requestId: string;
  readonly description: string;
  readonly result: string;
  readonly timestamp: number;
  readonly elapsedMs: number | null;
  /** The Viewer who sent the action, when the app still knows it. */
  readonly actor?: string | null;
}

export type ResultTone = "success" | "error" | "attention" | "secondary";

export interface ActivityRow {
  readonly id: string;
  readonly actor: string;
  readonly action: string;
  readonly resultLabel: string;
  readonly resultTone: ResultTone;
  /** "0.8 s", or null when the action never ran. */
  readonly duration: string | null;
  readonly when: string;
}

const RESULTS: Record<string, { label: string; tone: ResultTone }> = {
  succeeded: { label: "Done", tone: "success" },
  failed: { label: "Did not work", tone: "error" },
  uncertain: { label: "Not sure", tone: "attention" },
};

/** The Activity panel row for one action, with the labels app.js used for results. */
export function activityRow(item: ActivityItem, now: number): ActivityRow {
  const r = RESULTS[item.result] ?? { label: item.result, tone: "secondary" as const };
  return {
    id: item.requestId,
    actor: item.actor || "A friend",
    action: item.description,
    resultLabel: r.label,
    resultTone: r.tone,
    duration: item.elapsedMs === null ? null : `${(item.elapsedMs / 1000).toFixed(1)} s`,
    when: timeSince(item.timestamp, now),
  };
}
/** How long the Phone_Mirror shows a swipe (swipe-night Req 7.3). */
export const SWIPE_OVERLAY_MS = 3000;
type LastSwipe = NonNullable<HostState["room"]["lastSwipe"]>;
export interface SwipeOverlayView {
  readonly id: string;
  /** The Viewer's name as plain text, or "A friend" when the app no longer knows it. */
  readonly label: string;
  readonly direction: LastSwipe["direction"];
  /** Start and end point as fractions (0..1) of the phone screen. */
  readonly from: { readonly x: number; readonly y: number };
  readonly to: { readonly x: number; readonly y: number };
}
/**
 * The swipe to draw on the Phone_Mirror (swipe-night Req 7.2-7.4): the newest swipe while it is
 * under SWIPE_OVERLAY_MS old and has a path; null otherwise (no swipe, unknown screen size, or
 * expired). A newer swipe replaces the older one because the feed only carries the newest.
 */
export function swipeOverlayView(swipe: HostState["room"]["lastSwipe"] | undefined, now: number): SwipeOverlayView | null {
  if (!swipe?.path || now - swipe.at >= SWIPE_OVERLAY_MS) return null;
  const clamp = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);
  const point = (p: { x: number; y: number }) => ({ x: clamp(p.x), y: clamp(p.y) });
  return {
    id: swipe.id,
    label: swipe.name?.trim() || "A friend",
    direction: swipe.direction,
    from: point(swipe.path.from),
    to: point(swipe.path.to),
  };
}
