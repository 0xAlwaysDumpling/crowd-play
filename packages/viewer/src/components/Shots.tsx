import { Camera, Download, LoaderCircle } from "lucide-react";
import { Button } from "@phone-harness/ui/components/ui/button";
import { shotTime } from "../room/shots";
import type { Shots } from "../room/useShots";

/** The round 44×44 buttons over the phone screen (Save a screenshot, Look again). */
export const FAB =
  "grid size-11 place-items-center rounded-full border-0 bg-[rgb(20_20_22/0.72)] text-white shadow-[0_2px_8px_rgb(0_0_0/0.3)] backdrop-blur-md " +
  "outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60 [&_svg]:size-5";

/** The round Save a screenshot button over the phone screen; rendered only while Screenshot_Permission is on (Req 14.1, 14.6). */
export function ShotButton({ shots }: { shots: Shots }) {
  if (!shots.enabled) return null;
  return (
    <button
      type="button"
      className={FAB}
      title="Save a screenshot"
      aria-label="Save a screenshot"
      disabled={shots.capturing}
      onClick={() => void shots.capture()}
    >
      {shots.capturing ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <Camera aria-hidden="true" />}
    </button>
  );
}

/** The "Screenshot saved" notice with a Save button (Req 14.2), or the reason a capture failed. */
export function ShotNotice({ shots }: { shots: Shots }) {
  const { notice, error } = shots;
  if (!notice && !error) return null;
  return (
    <div
      role="status"
      className="flex items-center gap-2.5 whitespace-nowrap rounded-[14px] border border-border bg-panel p-2 text-panel-foreground shadow-[0_12px_30px_-10px_rgb(0_0_0/0.5)]"
    >
      {notice && <img src={notice.url} alt="" className="h-[54px] w-[30px] rounded-md bg-muted object-cover" />}
      <div className="min-w-0 pr-1">
        <div className="font-medium">{notice ? "Screenshot saved" : "Screenshot not saved"}</div>
        <div className="truncate text-xs text-muted-foreground">{error ?? "In Shots on this device"}</div>
      </div>
      {notice && (
        <Button variant="outline" size="sm" className="h-11 rounded-[10px] bg-transparent px-3 text-sm" onClick={() => shots.save(notice)}>
          <Download aria-hidden="true" />
          Save
        </Button>
      )}
    </div>
  );
}

/** The Shots_Tab content: this device's shots with capture time, per-shot save and Save all (Req 14.4). */
export function ShotsPanel({ shots }: { shots: Shots }) {
  if (!shots.enabled) return null;
  const list = shots.shots;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 px-4 pt-3">
        <strong className="font-medium">Your shots</strong>
        <span className="text-[13px] text-muted-foreground">{list.length} · kept on this device</span>
        <span className="flex-1" />
        <Button variant="outline" size="sm" className="h-11 rounded-[10px] bg-transparent px-3 text-sm" disabled={list.length === 0} onClick={shots.saveAll}>
          <Download aria-hidden="true" />
          Save all
        </Button>
      </div>
      {list.length === 0 ? (
        <p className="m-0 flex-1 px-4 py-6 text-center text-sm text-muted-foreground">
          No shots yet. Use the camera button on the phone screen to save one.
        </p>
      ) : (
        <ul className="m-0 grid flex-1 list-none content-start gap-2.5 overflow-auto px-4 py-3 [grid-template-columns:repeat(auto-fill,minmax(92px,1fr))]">
          {list.map((s) => (
            <li key={s.id} className="flex flex-col gap-1 text-xs text-muted-foreground">
              <button
                type="button"
                className="group relative block overflow-hidden rounded-[10px] border border-border bg-muted p-0 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-label={`Save the shot from ${shotTime(s.at)} to this device`}
                title="Save to this device"
                onClick={() => shots.save(s)}
              >
                <img src={s.url} alt={`Phone screen at ${shotTime(s.at)}`} className="block aspect-[9/19.5] w-full object-cover" />
                <span className="absolute right-1.5 bottom-1.5 grid size-7 place-items-center rounded-full bg-black/60 text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100 [&_svg]:size-4">
                  <Download aria-hidden="true" />
                </span>
              </button>
              <time dateTime={new Date(s.at).toISOString()}>{shotTime(s.at)}</time>
            </li>
          ))}
        </ul>
      )}
      <p className="m-0 px-4 pb-3 text-xs text-muted-foreground">
        Shots stay in this browser until you save or leave. The host decides whether the room allows them.
      </p>
    </div>
  );
}
