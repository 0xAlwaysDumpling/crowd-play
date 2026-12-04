// Room_Chat entries → rows for the shared ChatStream (Requirement 16.8). Same mapping as the
// Viewer_Page's components/ChatStream.tsx: notices become neutral event rows, text and
// reactions become message rows. The Host sends no chat, so no row is "mine".
// Under swipe night the Host also sees each swipe result as an event row, interleaved with the
// messages by time (swipe-night Requirements 6.3-6.6), worded and dotted like the Viewer_Page.
import type { ChatStreamItem } from "@phone-harness/ui/components/ui/chat-stream";
import type { HostState, RoomChatEntry } from "@/lib/bridge";
export type RoomSwipe = HostState["room"]["swipes"][number];
type RoomTheme = HostState["settings"]["roomTheme"];
/** The Viewer_Page's result words (viewer room/stream.ts RESULT_TEXT). */
const RESULT_TEXT: Record<RoomSwipe["result"], string> = { succeeded: "done", failed: "didn't work", uncertain: "not sure it worked" };
const RESULT_TONE = { succeeded: "ok", failed: "bad", uncertain: "warn" } as const;
export function chatRow(entry: RoomChatEntry): ChatStreamItem {
  const key = `c${entry.id}`;
  if (entry.kind === "notice") return { kind: "event", key, text: entry.text, tone: "neutral" };
  return { kind: "message", key, name: entry.name, at: entry.at, text: entry.text, mine: false, reaction: entry.kind === "reaction" };
}
/** "<name> swiped <direction> · <result>" (swipe-night Req 6.3). */
export function swipeLine(swipe: RoomSwipe): string {
  const name = swipe.name?.trim() || "Someone";
  return `${name} swiped ${swipe.direction} · ${RESULT_TEXT[swipe.result]}`;
}
/** A swipe result row: green dot for right, coral dot for left (swipe-night Req 6.4). */
export function swipeRow(swipe: RoomSwipe): ChatStreamItem {
  const dot = swipe.direction === "right" ? "ok" : swipe.direction === "left" ? "coral" : undefined;
  return { kind: "event", key: `s${swipe.id}`, text: swipeLine(swipe), tone: RESULT_TONE[swipe.result], ...(dot ? { dot } : {}) };
}
/**
 * Rows oldest first, one per entry id (a repeated id keeps its first entry). Under the
 * swipe-night theme, swipe results are merged in by time; on a tie the message comes first.
 * Under the default theme the swipes are ignored, as before.
 */
export function chatRows(entries: readonly RoomChatEntry[], swipes: readonly RoomSwipe[] = [], theme: RoomTheme = "default"): ChatStreamItem[] {
  const timed: { at: number; row: ChatStreamItem }[] = [];
  const seen = new Set<string>();
  for (const e of entries) {
    const key = `c${e.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    timed.push({ at: e.at, row: chatRow(e) });
  }
  if (theme !== "swipe-night" || swipes.length === 0) return timed.map((t) => t.row);
  for (const s of swipes) {
    const key = `s${s.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    timed.push({ at: s.at, row: swipeRow(s) });
  }
  // Array.prototype.sort is stable, so equal times keep messages before swipes, each in order.
  return timed.sort((a, b) => a.at - b.at).map((t) => t.row);
}
