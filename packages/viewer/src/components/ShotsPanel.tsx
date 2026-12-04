import { Download, ImageIcon } from "lucide-react";
import { formatClock } from "../room/stream";
import type { Shot } from "../room/shots";
import { Button } from "./ui/button";

/** The Shots tab: this browser's Viewer_Shots, with per-shot save and Save all (Requirement 14.4). */
export function ShotsPanel({ shots, onSave, onSaveAll }: { shots: readonly Shot[]; onSave: (s: Shot) => void; onSaveAll: () => void }) {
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
          <button
            key={s.id}
            type="button"
            onClick={() => onSave(s)}
            className="group flex flex-col gap-1 text-left text-xs text-muted-foreground"
            aria-label={`Save the shot from ${formatClock(s.at)}`}
          >
            <img src={s.url} alt="" className="aspect-[9/19.5] w-full rounded-[10px] border border-border bg-black object-cover transition-opacity group-hover:opacity-85" />
            <span className="flex items-center gap-1">
              {formatClock(s.at)}
              <span aria-hidden="true">·</span>
              <Download aria-hidden="true" className="size-3" />
              Save
            </span>
          </button>
        ))}
      </div>
      <p className="m-0 px-4 pb-3 text-xs text-muted-foreground">Shots stay in this browser until you save or leave. The host decides whether the room allows them.</p>
    </div>
  );
}
