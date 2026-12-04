// Pure helpers for the combined chat stream and the room's wording. No DOM, so the
// node-environment tests can cover them.
import type { ActionEntry, ActionKind, ActionParams, ChatEntry, ResultKind, RoomRules, StreamItem } from "./types";

/**
 * Interleaves chat entries and phone actions in time order (Requirement 16.2). The sort
 * is stable: items with the same time keep chat before actions, chat in seq order, and
 * actions in arrival order.
 */
export function mergeStream(chat: readonly ChatEntry[], actions: readonly ActionEntry[]): StreamItem[] {
  const items: StreamItem[] = [
    ...[...chat].sort((a, b) => a.seq - b.seq).map((entry) => ({ type: "chat" as const, at: entry.at, entry })),
    ...actions.map((entry) => ({ type: "action" as const, at: entry.at, entry })),
  ];
  // Array.prototype.sort is stable, so equal times keep the order built above.
  return items.sort((a, b) => a.at - b.at);
}

const RESULT_WORD: Record<ResultKind | "rejected", string> = {
  succeeded: "done",
  failed: "didn't work",
  uncertain: "not sure it worked",
  rejected: "not sent",
};

export function resultWord(result: ResultKind | "rejected"): string {
  return RESULT_WORD[result];
}

/**
 * Turns the server's action description ("Tap at (120, 340)", "Swipe from (a, b) to
 * (c, d)", "Type \"hi\"", "AI task") into the past-tense phrase of the stream.
 */
export function actionPhrase(description: string): string {
  const ask = /^Ask AI "(.*)"(?: → (.*))?$/s.exec(description);
  if (ask) {
    const [, question, outcome] = ask;
    if (!outcome) return `asked the AI “${question}”`;
    if (outcome.startsWith("no action")) return `asked the AI “${question}” · ${outcome}`;
    return `asked the AI “${question}” → ${actionPhrase(outcome)}`;
  }
  if (/^Tap at /.test(description)) return "tapped the screen";
  const swipe = /^Swipe from \((-?\d+), (-?\d+)\) to \((-?\d+), (-?\d+)\)/.exec(description);
  if (swipe) {
    const [x1, y1, x2, y2] = swipe.slice(1).map(Number) as [number, number, number, number];
    const dx = x2 - x1;
    const dy = y2 - y1;
    if (Math.abs(dx) >= Math.abs(dy)) return dx < 0 ? "swiped left" : "swiped right";
    return dy < 0 ? "swiped up" : "swiped down";
  }
  const text = /^Type "(.*)"$/s.exec(description);
  if (text) return `typed “${text[1]}”`;
  const typed = /^Type (\d+) characters?$/.exec(description);
  if (typed) return `typed ${typed[1]} character${typed[1] === "1" ? "" : "s"}`;
  if (description === "AI task") return "asked the AI";
  if (/^AI: /.test(description)) return `asked the AI: ${description.slice(4)}`;
  return description.charAt(0).toLowerCase() + description.slice(1);
}

/** "<name> <action> · <result>" (Requirement 16.2). */
export function actionLine(a: ActionEntry): string {
  const who = a.mine ? "You" : (a.by ?? "Someone");
  if (a.result === "rejected") return `${a.mine ? "Your action" : `${who}'s action`} was not sent${a.message ? `: ${a.message}` : ""}`;
  // The question is already in chat as its own bubble: the result line says what the AI did.
  const ask = /^Ask AI "(?:.*)" → (.*)$/s.exec(a.description);
  if (ask) {
    const outcome = ask[1]!;
    return outcome.startsWith("no action")
      ? `The AI didn't act: ${outcome.replace(/^no action: /, "")}`
      : `AI ${actionPhrase(outcome)} · ${resultWord(a.result)}`;
  }
  return `${who} ${actionPhrase(a.description)} · ${resultWord(a.result)}`;
}

/** Swipe Night: only swipes are allowed, so the controls become two big swipe buttons. */
export function isSwipeOnly(allowed: readonly ActionKind[]): boolean {
  return allowed.includes("swipe") && !allowed.includes("tap") && !allowed.includes("text");
}

/** A horizontal swipe across the middle of the screen, 80% to 20% width for left. */
export function swipeAcross(direction: "left" | "right", size: { readonly width: number; readonly height: number }): ActionParams {
  const y = Math.round(size.height / 2);
  const a = Math.round(size.width * 0.8);
  const b = Math.round(size.width * 0.2);
  return direction === "left"
    ? { kind: "swipe", from: { x: a, y }, to: { x: b, y }, durationMs: 300 }
    : { kind: "swipe", from: { x: b, y }, to: { x: a, y }, durationMs: 300 };
}

export const DEFAULT_REACTIONS = ["😂", "👏", "😱", "🔥"] as const;
export const SWIPE_REACTIONS = ["❤️", "🚩", "😂", "🙈"] as const;

/** The pills on the join sheet: admission and turn length, actions, screenshots, chat. */
export function rulesSummary(r: RoomRules): string[] {
  const pills: string[] = [];
  pills.push(r.admissionMode === "turn" ? `Take turns · ${Math.round(r.turnDurationMs / 1000)} s` : "Anyone, any time");
  const allowed = r.allowedActions;
  if (isSwipeOnly(allowed)) pills.push("Swipe only");
  else {
    const words = (["tap", "swipe", "text"] as const).filter((k) => allowed.includes(k)).map((k) => (k === "text" ? "type" : k));
    if (words.length) pills.push(capitalise(words.join(", ")));
  }
  if (allowed.includes("agent-task") && r.aiEnabled) pills.push("Ask the AI");
  pills.push(r.screenshotPermission ? "Screenshots on" : "Screenshots off");
  if (r.chatMute) pills.push("Chat off");
  return pills;
}

function capitalise(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** "0:18" */
export function formatCountdown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** "9:41" in the friend's locale, without seconds. */
export function formatClock(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export function initial(name: string): string {
  return ([...name.trim()][0] ?? "?").toUpperCase();
}

const AVATAR_TONES = ["bg-violet-600", "bg-cyan-600", "bg-orange-600", "bg-pink-600", "bg-emerald-600", "bg-blue-600", "bg-amber-600", "bg-rose-600"] as const;

/** A stable avatar colour class for a person id. */
export function avatarTone(id: string): string {
  // FNV-1a, so short ids still spread over the palette.
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193) >>> 0;
  return AVATAR_TONES[h % AVATAR_TONES.length]!;
}

/** "Johnny's iPhone" -> "Johnny's phone" for the join sheet title. */
export function friendlyPhoneName(name: string | null | undefined): string {
  if (!name) return "the shared phone";
  const friendly = name.replace(/\b(iPhone|Android|Pixel|Galaxy)\b.*$/i, "phone").trim();
  // "Pixel 8" alone would become just "phone"; keep the real name then.
  return friendly.includes(" ") ? friendly : name;
}
