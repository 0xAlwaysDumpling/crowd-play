// Pure helpers for the History_View (Req 13): one row per `proofHistory` record with the
// fields app.js's History list showed (result, description, time, duration, before/after
// screenshots) plus the actor. Kept free of React and the bridge so they test with plain data.
import { activityRow, type ActivityItem, type ActivityRow } from "@/room/roomView";

/** How many actions the History_View reads (app.js's History view asked for 100). */
export const HISTORY_LIMIT = 100;

/** One `proofHistory` item as the History_View reads it. Images are base64, as the main process sends them. */
export interface HistoryItem extends ActivityItem {
  readonly beforeImage?: string;
  readonly afterImage?: string;
}

export interface HistoryShot {
  readonly label: "Before" | "After";
  /** A data: URL, allowed by the window's CSP (img-src 'self' data:). */
  readonly src: string;
}

export interface HistoryRow extends ActivityRow {
  /** The local clock time of the action, as app.js showed it. */
  readonly time: string;
  readonly shots: readonly HistoryShot[];
}

/** A data: URL for a base64 screenshot: PNG when it starts with the PNG signature, else JPEG (as app.js). */
export function shotSrc(base64: string): string {
  return `data:${base64.startsWith("iVBOR") ? "image/png" : "image/jpeg"};base64,${base64}`;
}

/** The History_View row for one action. */
export function historyRow(item: HistoryItem, now: number, formatTime: (at: number) => string = (at) => new Date(at).toLocaleTimeString()): HistoryRow {
  const shots: HistoryShot[] = [];
  if (item.beforeImage) shots.push({ label: "Before", src: shotSrc(item.beforeImage) });
  if (item.afterImage) shots.push({ label: "After", src: shotSrc(item.afterImage) });
  return { ...activityRow(item, now), time: formatTime(item.timestamp), shots };
}
