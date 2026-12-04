// Swipe-night pacing on the Viewer_Page (Requirement 9.4). The Room_Server gate is
// authoritative; this only keeps the Swipe_Controls disabled while a swipe would be refused.

/** Mirrors `SWIPE_INTERVAL_MS` in packages/core; the viewer bundle does not depend on core. */
export const SWIPE_INTERVAL_MS = 2000;

/**
 * True when a swipe may be sent: no swipe `result` event seen yet, or at least
 * `SWIPE_INTERVAL_MS` since the last one (both times in this device's clock).
 */
export function swipeReady(lastSwipeAt: number | null, now: number): boolean {
  return lastSwipeAt === null || now - lastSwipeAt >= SWIPE_INTERVAL_MS;
}

/** Mirrors `SWIPE_DURATION_MS` in packages/core. */
export const SWIPE_DURATION_MS = 300;

/**
 * The canned Swipe left / Swipe right path (swipe-night Requirements 5.2, 5.3), in absolute
 * phone points like `PhoneScreen`'s drag: left 75% → 25%, right 25% → 75%, both at 50% height.
 * Mirrors `swipePath` in packages/core.
 */
export function swipePath(dir: "left" | "right", size: { readonly width: number; readonly height: number }) {
  const y = Math.round(size.height * 0.5);
  const [fx, tx] = dir === "left" ? [0.75, 0.25] : [0.25, 0.75];
  return {
    kind: "swipe" as const,
    from: { x: Math.round(size.width * fx), y },
    to: { x: Math.round(size.width * tx), y },
    durationMs: SWIPE_DURATION_MS,
  };
}

/** Whether the Swipe_Controls replace the type box (swipe-night Requirement 5.1). */
export function showSwipeControls(theme: "default" | "swipe-night", allowsSwipe: boolean): boolean {
  return theme === "swipe-night" && allowsSwipe;
}

/**
 * Whether the Swipe_Controls are enabled. `canAct` already covers the turn holder in turn mode,
 * a swipe awaiting its result (`busy`), a blocked viewer and a missing fingerprint
 * (Requirements 5.5, 5.6); the controls also wait for the Swipe_Interval (9.4) and a known
 * screen size, without which the path cannot be computed.
 */
export function swipeControlsEnabled(s: { readonly canAct: boolean; readonly ready: boolean; readonly screenSize: { readonly width: number; readonly height: number } | null }): boolean {
  return s.canAct && s.ready && s.screenSize !== null && s.screenSize.width > 0 && s.screenSize.height > 0;
}

/**
 * The rejection reason to show next to the Swipe_Controls (Requirement 9.5): the newest
 * activity item if it is a rejection that arrived at or after the last press, else null.
 * `activity` is newest first, as `useRoom` keeps it.
 */
export function swipeRejection(activity: readonly { readonly kind: string; readonly at: number; readonly message?: string }[], pressedAt: number | null): string | null {
  if (pressedAt === null) return null;
  // Rejections are stamped with this device's clock, so `at` compares with the press time.
  const latest = activity[0];
  return latest?.kind === "rejected" && latest.at >= pressedAt && typeof latest.message === "string" ? latest.message : null;
}
