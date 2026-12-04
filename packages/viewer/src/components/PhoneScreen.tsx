import { type PointerEvent, type ReactNode, type RefObject, useRef, useState } from "react";
import { useCssVars } from "../lib/css-vars";
import { cn } from "../lib/utils";
import type { ActionParams, Point } from "../room/types";

interface Props {
  readonly streamUrl: string | null;
  readonly screenSize: { readonly width: number; readonly height: number } | null;
  readonly enabled: boolean;
  readonly busy: boolean;
  readonly onAction: (params: ActionParams) => void;
  readonly onStreamError: () => void;
  /** The live image, for capturing a Viewer_Shot of the current frame. */
  readonly imgRef?: RefObject<HTMLImageElement | null>;
  /** Overlays drawn over the screen, such as the camera flash. */
  readonly children?: ReactNode;
  readonly placeholder?: string;
  /** Full-bleed on a phone: no frame, as large as the stage allows. */
  readonly bleed?: boolean;
  /** Where someone else's running action touches the screen, in phone points. */
  readonly remote?: { readonly from: Point; readonly to: Point | null } | null;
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

export function PhoneScreen({ streamUrl, screenSize, enabled, busy, onAction, onStreamError, imgRef, children, placeholder, remote, bleed = false }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const press = useRef<Press | null>(null);
  const [marker, setMarker] = useState<Marker | null>(null);
  const markerId = useRef(0);
  useCssVars(box, { "--ar": screenSize ? (screenSize.width / screenSize.height).toFixed(4) : null });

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

  return (
    <div
      ref={box}
      role="application"
      aria-label="Phone screen. Tap to tap, drag to swipe."
      aria-disabled={!enabled}
      className={cn(
        "relative max-w-full touch-none select-none overflow-hidden bg-black",
        bleed ? "ph-screen-bleed" : "ph-screen rounded-3xl ring-1 ring-border",
        enabled ? "cursor-crosshair" : "cursor-default",
      )}
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onContextMenu={(e) => e.preventDefault()}
    >
      {streamUrl ? (
        <img
          ref={imgRef}
          src={streamUrl}
          alt="Live phone screen"
          draggable={false}
          onError={() => window.setTimeout(onStreamError, 2000)}
          className={cn("pointer-events-none block h-full w-full object-contain transition-opacity", enabled || busy ? "opacity-100" : "opacity-90")}
        />
      ) : (
        <div className="grid h-full place-items-center px-4 text-center text-sm text-white/60">{placeholder ?? "Connecting to the phone…"}</div>
      )}
      {marker && <GestureMarker marker={marker} />}
      {!marker && remote && screenSize && (
        <GestureMarker marker={{ id: -1, from: fracOf(remote.from), to: remote.to ? fracOf(remote.to) : null }} />
      )}
      {children}
    </div>
  );
}

function Dot({ at, strong }: { at: { x: number; y: number }; strong: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  useCssVars(ref, { "--x": at.x.toFixed(4), "--y": at.y.toFixed(4) });
  return (
    <span
      ref={ref}
      className={cn(
        "ph-at pointer-events-none absolute size-9 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-brand",
        strong ? "animate-ping bg-brand/30" : "bg-brand/25",
      )}
    />
  );
}

function GestureMarker({ marker }: { marker: Marker }) {
  return (
    <>
      <Dot at={marker.from} strong={marker.to === null} />
      {marker.to && (
        <svg className="pointer-events-none absolute inset-0 h-full w-full" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
          <line
            x1={marker.from.x}
            y1={marker.from.y}
            x2={marker.to.x}
            y2={marker.to.y}
            className="stroke-brand"
            strokeOpacity="0.9"
            strokeWidth="3"
            strokeDasharray="8 6"
            vectorEffect="non-scaling-stroke"
            strokeLinecap="round"
          />
        </svg>
      )}
      {marker.to && <Dot at={marker.to} strong />}
    </>
  );
}
