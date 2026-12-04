// The age of the frame shown in the Phone_Mirror (Req 5.5) and when it counts as stale
// (Req 6.7). Pure, so it can be tested without a window or a clock.

/** A frame older than this is shown with the warning style (Req 6.7). */
export const FRAME_STALE_MS = 5000;

export interface FrameAge {
  /** What the mirror caption shows, e.g. "updated 3 s ago". */
  readonly text: string;
  /** True when the frame is older than FRAME_STALE_MS. */
  readonly stale: boolean;
}

/**
 * The caption for a frame captured at `capturedAt` (epoch ms), seen at `now`. A capture time
 * slightly in the future (clock skew between processes) counts as age 0. With no frame the
 * text says so and the age is not a warning: the mirror shows its waiting state instead.
 */
export function frameAge(capturedAt: number | null, now: number): FrameAge {
  if (capturedAt === null || !Number.isFinite(capturedAt)) return { text: "no frame yet", stale: false };
  const ms = Math.max(0, now - capturedAt);
  return { text: `updated ${formatAge(ms)}`, stale: ms > FRAME_STALE_MS };
}

function formatAge(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 1) return "just now";
  if (s < 60) return `${s} s ago`;
  const min = Math.floor(s / 60);
  if (min < 60) return `${min} min ago`;
  return `${Math.floor(min / 60)} h ago`;
}
