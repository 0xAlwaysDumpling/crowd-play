import { LoaderCircle } from "lucide-react";
import { type PointerEvent, type RefObject, useLayoutEffect, useRef, useState } from "react";
import { cn } from "@phone-harness/ui/lib/utils";
import type { ActionParams, ActivityItem, Point, RoomTheme } from "../room/types";
import { SwipeOverlay, useSwipeOverlay } from "./SwipeOverlay";

interface Props {
  readonly streamUrl: string | null;
  readonly screenSize: { readonly width: number; readonly height: number } | null;
  readonly enabled: boolean;
  readonly busy: boolean;
  readonly onAction: (params: ActionParams) => void;
  readonly onStreamError: () => void;
  /** Receives the `<img>` showing the live frame, so Viewer_Shots can capture it (Req 14.2). */
  readonly frameRef?: RefObject<HTMLImageElement | null>;
  /** The room's phone actions; the newest swipe result with a path is drawn for 3 s (swipe-night Req 7.1). */
  readonly activity?: readonly ActivityItem[];
  readonly theme?: RoomTheme;
}

/** Below this distance in phone points a press is a tap, not a swipe. */
const TAP_SLOP = 10;
const NO_ACTIVITY: readonly ActivityItem[] = [];

interface Press {
  readonly p: Point;
  readonly t: number;
  readonly pointerId: number;
}

interface Marker {
  readonly id: number;
  readonly from: { x: number; y: number };
  readonly to: { x: number; y: number } | null;
}

export function PhoneScreen({ streamUrl, screenSize, enabled, busy, onAction, onStreamError, frameRef, activity = NO_ACTIVITY, theme = "default" }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const press = useRef<Press | null>(null);
  const [marker, setMarker] = useState<Marker | null>(null);
  const markerId = useRef(0);
  const swipe = useSwipeOverlay(activity);

  // Map a pointer position to phone points, clamped to the screen.
  const toPoint = (clientX: number, clientY: number): { point: Point; frac: { x: number; y: number } } | null => {
    const el = box.current;
    if (!el || !screenSize) return null;
    const r = el.getBoundingClientRect();
    const fx = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
    const fy = Math.min(1, Math.max(0, (clientY - r.top) / r.height));
    return { point: { x: Math.round(fx * screenSize.width), y: Math.round(fy * screenSize.height) }, frac: { x: fx, y: fy } };
  };

  const fracOf = (p: Point) => (screenSize ? { x: p.x / screenSize.width, y: p.y / screenSize.height } : { x: 0, y: 0 });

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (!enabled || press.current) return;
    const hit = toPoint(e.clientX, e.clientY);
    if (!hit) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    press.current = { p: hit.point, t: Date.now(), pointerId: e.pointerId };
  };

  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const d = press.current;
    if (!d || d.pointerId !== e.pointerId) return;
    press.current = null;
    const hit = toPoint(e.clientX, e.clientY);
    if (!hit) return;
    const dist = Math.hypot(hit.point.x - d.p.x, hit.point.y - d.p.y);
    const id = ++markerId.current;
    if (dist < TAP_SLOP) {
      setMarker({ id, from: fracOf(d.p), to: null });
      onAction({ kind: "tap", point: d.p });
    } else {
      setMarker({ id, from: fracOf(d.p), to: hit.frac });
      onAction({ kind: "swipe", from: d.p, to: hit.point, durationMs: Math.min(1000, Math.max(100, Date.now() - d.t)) });
    }
    window.setTimeout(() => setMarker((m) => (m?.id === id ? null : m)), 900);
  };

  const onPointerCancel = () => {
    press.current = null;
  };

  const aspect = screenSize ? screenSize.width / screenSize.height : 0.46;
  // Set through the CSSOM, not a style attribute: the page CSP is style-src 'self' (Req 1.5).
  useLayoutEffect(() => {
    box.current?.style.setProperty("aspect-ratio", String(aspect));
    // Read by the height rule below, which fits the phone inside the stage container.
    box.current?.style.setProperty("--phone-aspect", String(aspect));
  }, [aspect]);

  return (
    <div
      ref={box}
      role="application"
      aria-label="Phone screen. Click to tap, drag to swipe."
      aria-disabled={!enabled}
      className={cn(
        "relative mx-auto max-w-full touch-none select-none overflow-hidden rounded-[24px] border border-border bg-black",
        // Fill the height of the nearest size container (the stage), or its width at the
        // phone's aspect ratio, whichever is smaller, keeping 12px / 16px clear around it.
        "h-[min(calc(100cqh-24px),calc((100cqw-32px)/var(--phone-aspect,0.46)))]",
        enabled ? "cursor-crosshair" : "cursor-not-allowed",
      )}
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onContextMenu={(e) => e.preventDefault()}
    >
      {streamUrl ? (
        <img
          ref={frameRef}
          src={streamUrl}
          alt="Live phone screen"
          draggable={false}
          onError={() => window.setTimeout(onStreamError, 2000)}
          // Not dimmed while it is someone else's turn: the mockups show the frame at full brightness.
          className="pointer-events-none block h-full w-full object-contain"
        />
      ) : (
        <div className="grid h-full place-items-center text-sm text-white/60">Connecting to the phone…</div>
      )}
      {swipe && <SwipeOverlay key={swipe.id} swipe={swipe} theme={theme} />}
      {marker && <GestureMarker marker={marker} />}
      {busy && (
        <span className="absolute right-3 bottom-3 grid size-8 place-items-center rounded-full bg-black/60 text-white" aria-hidden="true">
          <LoaderCircle className="size-5 animate-spin" />
        </span>
      )}
    </div>
  );
}

/** A gesture dot positioned through the CSSOM (no style attribute, Req 1.5). */
function Dot({ p, strong }: { p: { x: number; y: number }; strong: boolean }) {
  const el = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    el.current?.style.setProperty("left", `${p.x * 100}%`);
    el.current?.style.setProperty("top", `${p.y * 100}%`);
  }, [p.x, p.y]);
  return (
    <span
      ref={el}
      className={cn(
        "pointer-events-none absolute size-9 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white/90",
        strong ? "animate-ping bg-white/30" : "bg-white/20",
      )}
    />
  );
}
function GestureMarker({ marker }: { marker: Marker }) {
  return (
    <>
      <Dot p={marker.from} strong={marker.to === null} />
      {marker.to && (
        <svg className="pointer-events-none absolute inset-0 h-full w-full" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
          <line x1={marker.from.x} y1={marker.from.y} x2={marker.to.x} y2={marker.to.y} stroke="white" strokeOpacity="0.85" strokeWidth="3" vectorEffect="non-scaling-stroke" strokeLinecap="round" />
        </svg>
      )}
      {marker.to && <Dot p={marker.to} strong />}
    </>
  );
}
