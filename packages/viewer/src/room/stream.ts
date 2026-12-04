// Pure helpers for the combined chat stream (Requirements 16.2, 17.12).
import type { ActivityItem, ChatEntry, ResultKind, RoomTheme } from "./types";

export type StreamEntry =
  | { readonly type: "chat"; readonly at: number; readonly entry: ChatEntry }
  | { readonly type: "action"; readonly at: number; readonly item: ActivityItem };

/**
 * Interleaves Room_Chat entries and phone action entries by time, oldest first.
 * The sort is stable: entries with the same time keep their input order, chat
 * before actions, and within each list oldest first. `actions` may come in any
 * order (useRoom keeps them newest first); they are ordered by `at`, then `id`.
 */
export function mergeStream(chat: readonly ChatEntry[], actions: readonly ActivityItem[]): StreamEntry[] {
  const acts = [...actions].sort((a, b) => a.at - b.at || a.id - b.id);
  const all: StreamEntry[] = [
    ...chat.map((entry): StreamEntry => ({ type: "chat", at: entry.at, entry })),
    ...acts.map((item): StreamEntry => ({ type: "action", at: item.at, item })),
  ];
  return all.sort((a, b) => a.at - b.at);
}

const RESULT_TEXT: Record<ResultKind, string> = { succeeded: "done", failed: "didn't work", uncertain: "not sure it worked" };

/**
 * Turns a Coordinator action description ("Tap at (120, 300)", "Swipe from ...",
 * "Type 5 characters", "AI task: Tap at ...") into the past-tense action words.
 */
export function actionWords(description: string): string {
  const ai = /^AI task(?::\s*(.*))?$/i.exec(description);
  if (ai) return ai[1] ? `asked the AI to ${presentWords(ai[1])}` : "asked the AI";
  if (/^Tap\b/i.test(description)) return "tapped the screen";
  if (/^Swipe\b/i.test(description)) return "swiped";
  const typed = /^Type (\d+) characters?$/i.exec(description);
  if (typed) return `typed ${typed[1]} character${typed[1] === "1" ? "" : "s"}`;
  return description.charAt(0).toLowerCase() + description.slice(1);
}

function presentWords(description: string): string {
  if (/^Tap\b/i.test(description)) return "tap";
  if (/^Swipe\b/i.test(description)) return "swipe";
  if (/^Type\b/i.test(description)) return "type";
  return description.charAt(0).toLowerCase() + description.slice(1);
}

/**
 * "<name> <action> · <result>" for a finished action (Requirement 16.2). Under swipe night a
 * swipe result with a known direction reads "<name> swiped <direction> · <result>"
 * (swipe-night Requirement 6.3), the same words as the Host's chatRows.ts.
 */
export function actionLine(item: Extract<ActivityItem, { kind: "result" }>, theme: RoomTheme = "default"): string {
  const name = item.name ?? (item.mine ? "You" : "Someone");
  const words = theme === "swipe-night" && item.swipe ? `swiped ${item.swipe.direction}` : actionWords(item.proof.description);
  return `${name} ${words} · ${RESULT_TEXT[item.proof.result]}`;
}
/** Swipe night dot colour: green for right, coral for left (swipe-night Requirement 6.4). */
export function swipeDot(item: Extract<ActivityItem, { kind: "result" }>, theme: RoomTheme = "default"): "ok" | "coral" | undefined {
  if (theme !== "swipe-night") return undefined;
  const dir = item.swipe?.direction;
  return dir === "right" ? "ok" : dir === "left" ? "coral" : undefined;
}
