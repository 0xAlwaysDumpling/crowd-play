import { ChatStream as StreamList, type ChatStreamItem } from "@phone-harness/ui/components/ui/chat-stream";
import { proofImageUrl } from "../room/api";
import { actionLine, mergeStream, swipeDot, type StreamEntry } from "../room/stream";
import type { ActivityItem, ChatEntry, RoomTheme } from "../room/types";

interface Props {
  readonly entries: readonly ChatEntry[];
  readonly myIds: ReadonlySet<number>;
  readonly actions: readonly ActivityItem[];
  readonly className?: string;
  /** Swipe night words and dots for swipe results (swipe-night Requirements 6.3, 6.4). */
  readonly theme?: RoomTheme;
}

/**
 * The Room_Chat stream with phone actions interleaved in time order (Requirements
 * 16.1, 16.2, 16.4, 17.12). Rendering lives in @phone-harness/ui so the Host
 * Room_Screen shows the same stream.
 */
export function ChatStream({ entries, myIds, actions, className, theme = "default" }: Props) {
  const items = mergeStream(entries, actions).map((e) => toItem(e, myIds, theme));
  return <StreamList items={items} className={className} empty="No messages yet. Say hi to the room." />;
}

export function toItem(e: StreamEntry, myIds: ReadonlySet<number>, theme: RoomTheme = "default"): ChatStreamItem {
  if (e.type === "chat") {
    const { entry } = e;
    const key = `c${entry.id}`;
    if (entry.kind === "notice") return { kind: "event", key, text: entry.text, tone: "neutral" };
    return { kind: "message", key, name: entry.name, at: entry.at, text: entry.text, mine: myIds.has(entry.id), reaction: entry.kind === "reaction" };
  }
  const { item } = e;
  const key = `a${item.id}`;
  if (item.kind === "result") {
    const tone = item.proof.result === "succeeded" ? "ok" : item.proof.result === "failed" ? "bad" : "warn";
    const image = item.proof.afterImage ?? item.proof.beforeImage;
    const dot = swipeDot(item, theme);
    return { kind: "event", key, text: actionLine(item, theme), tone, ...(dot ? { dot } : {}), ...(image ? { thumb: proofImageUrl(image) } : {}) };
  }
  return { kind: "event", key, text: item.message, tone: item.kind === "uncertain" ? "warn" : "bad" };
}
