import { LoaderCircle } from "lucide-react";
import { type PointerEvent, useRef, useState } from "react";
import { cn } from "../lib/utils";
import type { ActionParams, Point } from "../room/types";

interface Props {
  readonly streamUrl: string | null;
  readonly screenSize: { readonly width: number; readonly height: number } | null;
  readonly enabled: boolean;
  readonly busy: boolean;
  readonly onAction: (params: ActionParams) => void;
  readonly onStreamError: () => void;
}

/** Below this distance in phone points a press is a tap, not a swipe. */
const TAP_SLOP = 10;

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

export function PhoneScreen({ streamUrl, screenSize, enabled, busy, onAction, onStreamError }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const press = useRef<Press | null>(null);
  const [marker, setMarker] = useState<Marker | null>(null);
  const markerId = useRef(0);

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

  return (
    <div
      ref={box}
      role="application"
      aria-label="Phone screen. Click to tap, drag to swipe."
      aria-disabled={!enabled}
      className={cn(
        "relative mx-auto max-w-full touch-none select-none overflow-hidden rounded-[22px] border border-border bg-black",
        "h-[min(72vh,780px)] shadow-sm",
        enabled ? "cursor-crosshair" : "cursor-not-allowed",
      )}
      style={{ aspectRatio: String(aspect) }}
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onContextMenu={(e) => e.preventDefault()}
    >
      {streamUrl ? (
        <img
          src={streamUrl}
          alt="Live phone screen"
          draggable={false}
          onError={() => window.setTimeout(onStreamError, 2000)}
          className={cn("pointer-events-none block h-full w-full object-contain transition-opacity", enabled || busy ? "opacity-100" : "opacity-60")}
        />
      ) : (
        <div className="grid h-full place-items-center text-sm text-white/60">Connecting to the phone…</div>
      )}
      {marker && <GestureMarker marker={marker} />}
      {busy && (
        <span className="absolute right-3 bottom-3 grid size-8 place-items-center rounded-full bg-black/60 text-white" aria-hidden="true">
          <LoaderCircle className="size-5 animate-spin" />
        </span>
      )}
    </div>
  );
}

function GestureMarker({ marker }: { marker: Marker }) {
  const dot = (p: { x: number; y: number }, strong: boolean) => (
    <span
      className={cn(
        "pointer-events-none absolute size-9 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white/90",
        strong ? "animate-ping bg-white/30" : "bg-white/20",
      )}
      style={{ left: `${p.x * 100}%`, top: `${p.y * 100}%` }}
    />
  );
  return (
    <>
      {dot(marker.from, marker.to === null)}
      {marker.to && (
        <svg className="pointer-events-none absolute inset-0 h-full w-full" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
          <line x1={marker.from.x} y1={marker.from.y} x2={marker.to.x} y2={marker.to.y} stroke="white" strokeOpacity="0.85" strokeWidth="3" vectorEffect="non-scaling-stroke" strokeLinecap="round" />
        </svg>
      )}
      {marker.to && dot(marker.to, true)}
    </>
  );
}
