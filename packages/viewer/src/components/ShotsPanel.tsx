import { ChevronLeft, ChevronRight, Download, ImageIcon, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { formatClock } from "../room/stream";
import type { Shot } from "../room/shots";
import { Button } from "./ui/button";

/**
 * The Shots tab: this browser's Viewer_Shots (Requirement 14.4). Tapping a shot opens it
 * full size; saving is its own button, on the tile and in the full view.
 */
export function ShotsPanel({ shots, onSave, onSaveAll }: { shots: readonly Shot[]; onSave: (s: Shot) => void; onSaveAll: () => void }) {
  const [openId, setOpenId] = useState<number | null>(null);
  const open = shots.find((s) => s.id === openId) ?? null;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 px-4 pt-3">
        <strong className="font-medium">Your shots</strong>
        <span className="text-[13px] text-muted-foreground">{shots.length} · kept on this device</span>
        <span className="flex-1" />
        <Button variant="outline" size="touch-sm" disabled={shots.length === 0} onClick={onSaveAll}>
          <Download aria-hidden="true" />
          Save all
        </Button>
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-[repeat(auto-fill,minmax(92px,1fr))] content-start gap-2.5 overflow-auto px-4 py-3">
        {shots.length === 0 && (
          <p className="col-span-full m-0 flex flex-col items-center gap-2 py-6 text-center text-[13px] text-muted-foreground">
            <ImageIcon aria-hidden="true" className="size-6 opacity-60" />
            Tap the camera button over the phone to keep a shot of the screen.
          </p>
        )}
        {shots.map((s) => (
          <div key={s.id} className="flex flex-col gap-1 text-xs text-muted-foreground">
            <button type="button" onClick={() => setOpenId(s.id)} className="group rounded-[10px]" aria-label={`Open the shot from ${formatClock(s.at)}`}>
              <img src={s.url} alt="" className="aspect-[9/19.5] w-full rounded-[10px] border border-border bg-black object-cover transition-opacity group-hover:opacity-85" />
            </button>
            <span className="flex items-center justify-between gap-1">
              {formatClock(s.at)}
              <button
                type="button"
                onClick={() => onSave(s)}
                className="relative inline-flex items-center gap-1 rounded-md px-1 py-0.5 hover:bg-sunken hover:text-foreground before:absolute before:-inset-2"
                aria-label={`Save the shot from ${formatClock(s.at)}`}
              >
                <Download aria-hidden="true" className="size-3" />
                Save
              </button>
            </span>
          </div>
        ))}
      </div>
      <p className="m-0 px-4 pb-3 text-xs text-muted-foreground">Shots stay in this browser until you save or leave. The host decides whether the room allows them.</p>
      {open && <ShotViewer shots={shots} shot={open} onShow={(s) => setOpenId(s.id)} onSave={onSave} onClose={() => setOpenId(null)} />}
    </div>
  );
}

/** One shot full size, over everything, with Save, Close, and previous / next. */
export function ShotViewer({
  shots,
  shot,
  onShow,
  onSave,
  onClose,
}: {
  shots: readonly Shot[];
  shot: Shot;
  onShow: (s: Shot) => void;
  onSave: (s: Shot) => void;
  onClose: () => void;
}) {
  const i = shots.findIndex((s) => s.id === shot.id);
  const prev = i > 0 ? shots[i - 1] : undefined;
  const next = i >= 0 && i < shots.length - 1 ? shots[i + 1] : undefined;
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    close.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowLeft" && prev) onShow(prev);
      else if (e.key === "ArrowRight" && next) onShow(next);
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [onClose, onShow, prev, next]);

  // Rendered on <body>: a panel's transform or overflow must not clip the full view.
  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={`Shot from ${formatClock(shot.at)}`} className="fixed inset-0 z-50 flex flex-col bg-black text-white">
      <div className="flex items-center gap-2 px-3 pt-[max(12px,env(safe-area-inset-top))] pb-2">
        <Button ref={close} variant="ghost" size="touch-icon" className="text-white hover:bg-white/10 hover:text-white" onClick={onClose} aria-label="Close" title="Close">
          <X aria-hidden="true" />
        </Button>
        <span className="flex-1 text-center text-sm font-medium">
          {formatClock(shot.at)}
          {shots.length > 1 && <span className="text-white/60"> · {i + 1} of {shots.length}</span>}
        </span>
        <Button variant="outline" size="touch-sm" className="border-white/25 bg-transparent text-white hover:bg-white/10 hover:text-white" onClick={() => onSave(shot)}>
          <Download aria-hidden="true" />
          Save
        </Button>
      </div>
      <div className="relative flex min-h-0 flex-1 items-center justify-center px-3 pb-[max(12px,env(safe-area-inset-bottom))]" onClick={(e) => e.target === e.currentTarget && onClose()}>
        <img src={shot.url} alt={`Shot of the phone screen from ${formatClock(shot.at)}`} className="h-full w-full object-contain" />
        {prev && (
          <Button variant="ghost" size="touch-icon" className="absolute top-1/2 left-2 -translate-y-1/2 bg-black/40 text-white hover:bg-black/60 hover:text-white" onClick={() => onShow(prev)} aria-label="Previous shot">
            <ChevronLeft aria-hidden="true" />
          </Button>
        )}
        {next && (
          <Button variant="ghost" size="touch-icon" className="absolute top-1/2 right-2 -translate-y-1/2 bg-black/40 text-white hover:bg-black/60 hover:text-white" onClick={() => onShow(next)} aria-label="Next shot">
            <ChevronRight aria-hidden="true" />
          </Button>
        )}
      </div>
    </div>,
    document.body,
  );
}
