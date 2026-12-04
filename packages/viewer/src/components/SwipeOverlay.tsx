import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ActivityItem, RoomTheme, SwipeDirection } from "../room/types";

/** How long the Viewer_Page shows a swipe (swipe-night Req 7.3). */
export const SWIPE_OVERLAY_MS = 3000;

export interface SwipeOverlayView {
  /** The activity item id; a newer swipe has a higher id and replaces the shown one (Req 7.4). */
  readonly id: number;
  /** When the result arrived, in ms since the epoch. */
  readonly at: number;
  /** The actor's display name as plain text, or "A friend" when the server sent none. */
  readonly label: string;
  readonly direction: SwipeDirection;
  /** Start and end point as fractions (0..1) of the phone screen. */
  readonly from: { readonly x: number; readonly y: number };
  readonly to: { readonly x: number; readonly y: number };
}

/**
 * The swipe to draw (swipe-night Req 7.1, 7.4): the newest swipe `result` that carries a path.
 * Results without a path (unknown screen size) are skipped. Points are clamped to 0..1.
 */
export function swipeOverlayView(activity: readonly ActivityItem[]): SwipeOverlayView | null {
  // useRoom keeps activity newest first; pick by id so the order of the list does not matter.
  let item: Extract<ActivityItem, { kind: "result" }> | undefined;
  for (const a of activity) {
    if (a.kind === "result" && a.swipe?.path && (!item || a.id > item.id)) item = a;
  }
  if (!item?.swipe?.path) return null;
  const path = item.swipe.path;
  const clamp = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);
  const point = (p: { x: number; y: number }) => ({ x: clamp(p.x), y: clamp(p.y) });
  return {
    id: item.id,
    at: item.at,
    label: item.name?.trim() || "A friend",
    direction: item.swipe.direction,
    from: point(path.from),
    to: point(path.to),
  };
}

/**
 * The newest swipe while it is under SWIPE_OVERLAY_MS old (Req 7.3). A timer hides the shown
 * swipe exactly SWIPE_OVERLAY_MS after it arrived; a newer swipe has a new id and replaces it.
 */
export function useSwipeOverlay(activity: readonly ActivityItem[]): SwipeOverlayView | null {
  const [expired, setExpired] = useState<number | null>(null);
  const view = swipeOverlayView(activity);
  const id = view?.id ?? null;
  const at = view?.at ?? 0;
  useEffect(() => {
    if (id === null) return;
    const timer = window.setTimeout(() => setExpired(id), Math.max(0, at + SWIPE_OVERLAY_MS - Date.now()));
    return () => window.clearTimeout(timer);
  }, [id, at]);
  return view && view.id !== expired ? view : null;
}

/**
 * The live swipe on the phone screen, after the design board's d-d-chat.png: a dashed line from start
 * to end, an arrowhead and a ring at the end, and the friend's name as plain text (Req 7.5).
 * Positions are CSS custom properties set through the CSSOM, not a style attribute, because the
 * viewer CSP is style-src 'self'. The arrowhead angle uses the overlay's pixel size because the
 * 0..1 SVG viewBox is stretched to the screen. Left swipes are coral only under swipe night
 * (Req 8.4), so the theme is carried as a data attribute.
 */
export function SwipeOverlay({ swipe, theme }: { swipe: SwipeOverlayView; theme: RoomTheme }) {
  const el = useRef<HTMLDivElement>(null);
  const { from, to } = swipe;
  useLayoutEffect(() => {
    const node = el.current;
    if (!node) return;
    const set = (k: string, v: string) => node.style.setProperty(k, v);
    set("--swipe-x1", `${from.x * 100}%`);
    set("--swipe-y1", `${from.y * 100}%`);
    set("--swipe-x2", `${to.x * 100}%`);
    set("--swipe-y2", `${to.y * 100}%`);
    const w = node.clientWidth || 9;
    const h = node.clientHeight || 19.5;
    set("--swipe-angle", `${(Math.atan2((to.y - from.y) * h, (to.x - from.x) * w) * 180) / Math.PI}deg`);
  }, [from.x, from.y, to.x, to.y]);
  return (
    <div ref={el} className="swipe-overlay" data-direction={swipe.direction} data-theme={theme}>
      <svg className="swipe-overlay-path" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
        <line x1={from.x} y1={from.y} x2={to.x} y2={to.y} vectorEffect="non-scaling-stroke" />
      </svg>
      <span className="swipe-overlay-head" aria-hidden="true" />
      <span className="swipe-overlay-ring" aria-hidden="true" />
      <span className="swipe-overlay-label">{swipe.label}</span>
    </div>
  );
}
