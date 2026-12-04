// The Host's Phone_Mirror on the Room_Screen (Req 5.5, 6.4-6.7), after phone-design-1
// prototype.html `.stage .phone` and `.cap`. While the room is live it reads the newest
// frame once a second over the `latestFrame` bridge call and shows it as a data: image
// (allowed by the CSP's `img-src 'self' data:`). Its size comes from the window height
// through the `.phone-mirror` CSS class, so the mirror and the tool row fit without scrolling.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { StatusPill, type Tone } from "@phone-harness/ui/components/ui/status-pill";
import { bridge, NO_FRAME, type HostState, type LatestFrame } from "@/lib/bridge";
import { phoneNameOf } from "@/shell/status";
import { frameAge } from "./frameAge";
import { SWIPE_OVERLAY_MS, swipeOverlayView, type SwipeOverlayView } from "./roomView";

/** How often the mirror reads a new frame while the room is live (Req 6.4: at least 1 Hz). */
export const MIRROR_POLL_MS = 1000;

export interface PhoneMirrorProps {
  readonly state: HostState | null;
  /** Reads the newest frame. Defaults to the preload bridge's `latestFrame`. */
  readonly latestFrame?: () => Promise<LatestFrame>;
}

/**
 * Polls `read` every MIRROR_POLL_MS while `live`. A read still in flight is not overlapped
 * (the controller can take most of a second to collect a frame); the tick that finds it
 * busy is skipped. Also returns the tick time, so the frame age moves on between frames.
 */
function useLatestFrame(live: boolean, read: () => Promise<LatestFrame>) {
  const [frame, setFrame] = useState<LatestFrame>(NO_FRAME);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!live) return;
    let cancelled = false;
    let inFlight = false;
    const poll = () => {
      setNow(Date.now());
      if (inFlight) return;
      inFlight = true;
      read()
        .then((next) => {
          if (cancelled) return;
          // An empty result keeps the last frame on screen; its age shows how old it is.
          if (next.dataUrl) setFrame(next);
          setNow(Date.now());
        })
        .catch(() => {
          // A failed read is treated like no new frame; the age warning covers it (Req 6.7).
        })
        .finally(() => {
          inFlight = false;
        });
    };
    poll();
    const timer = setInterval(poll, MIRROR_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [live, read]);
  return { frame, now };
}

/** The short control state under the mirror; the full ownership sentence is its tooltip. */
function controlStateOf(state: HostState | null): { tone: Tone; text: string } {
  const c = state?.controls;
  if (!c) return { tone: "neutral", text: "Loading" };
  if (c.stop) return { tone: "error", text: "Stopped" };
  if (c.blocked) return { tone: "attention", text: "Paused" };
  if (c.takeover) return { tone: "neutral", text: "You have control" };
  if (state?.room.active) return { tone: "neutral", text: "Friends in control" };
  return { tone: "neutral", text: "Room not live" };
}

const defaultRead = () => bridge().latestFrame();
/**
 * The swipe to draw (swipe-night Req 7.2-7.4). `now` is the mirror's poll tick, so a swipe that
 * is already old when the screen opens is not drawn; a timer hides the shown swipe exactly
 * SWIPE_OVERLAY_MS after it arrived. A newer swipe has a new id and replaces it.
 */
function useSwipeOverlay(swipe: HostState["room"]["lastSwipe"] | undefined, now: number): SwipeOverlayView | null {
  const [expired, setExpired] = useState<string | null>(null);
  const id = swipe?.id ?? null;
  const at = swipe?.at ?? 0;
  useEffect(() => {
    if (id === null) return;
    const timer = setTimeout(() => setExpired(id), Math.max(0, at + SWIPE_OVERLAY_MS - Date.now()));
    return () => clearTimeout(timer);
  }, [id, at]);
  const view = swipeOverlayView(swipe, now);
  return view && view.id !== expired ? view : null;
}
/**
 * The live swipe on the mirror: a dashed line from start to end, an arrowhead and a ring at the
 * end, and the friend's name as plain text. Positions are CSS custom properties set through the
 * CSSOM (no style attribute, Req 7.6); the arrowhead angle uses the overlay's pixel size because
 * the 0..1 SVG viewBox is stretched to the screen.
 */
export function SwipeOverlay({ swipe }: { swipe: SwipeOverlayView }) {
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
    <div ref={el} className="swipe-overlay" data-direction={swipe.direction}>
      <svg className="swipe-overlay-path" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
        <line x1={from.x} y1={from.y} x2={to.x} y2={to.y} vectorEffect="non-scaling-stroke" />
      </svg>
      <span className="swipe-overlay-head" aria-hidden="true" />
      <span className="swipe-overlay-ring" aria-hidden="true" />
      <span className="swipe-overlay-label">{swipe.label}</span>
    </div>
  );
}

export function PhoneMirror({ state, latestFrame = defaultRead }: PhoneMirrorProps) {
  const live = state?.room.active ?? false;
  const { frame, now } = useLatestFrame(live, latestFrame);
  const phoneName = phoneNameOf(state?.setup.summary) ?? "Your phone";
  const age = frameAge(frame.capturedAt, now);
  const control = controlStateOf(state);
  const swipe = useSwipeOverlay(live ? state?.room.lastSwipe : null, now);
  return (
    <div className="flex flex-col gap-3.5">
      {frame.dataUrl ? (
        <div className="phone-mirror">
          <img className="phone-mirror-screen" src={frame.dataUrl} alt={`${phoneName} screen`} draggable={false} />
          {swipe && <SwipeOverlay key={swipe.id} swipe={swipe} />}
        </div>
      ) : (
        <div className="phone-mirror phone-mirror-waiting" role="status">
          <span className="phone-mirror-ring" aria-hidden="true" />
          <strong className="font-medium">Waiting for the phone</strong>
          <span className="text-[13px] opacity-60">{phoneName}</span>
        </div>
      )}
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate text-xs text-muted-foreground">
          {phoneName} ·{" "}
          <span className={age.stale ? "font-medium text-attention" : undefined} data-stale={age.stale || undefined}>
            {age.text}
          </span>
        </span>
        <span className="shrink-0" title={state?.controls.ownership}>
          <StatusPill tone={control.tone}>{control.text}</StatusPill>
        </span>
      </div>
    </div>
  );
}
