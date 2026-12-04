// Pure Room_Chat helpers for the Viewer_Page (Requirements 15.6, 15.8, 16.5, 16.7).
import type { ChatEntry, ChatErrorReason } from "./types";

/** The client keeps as many entries as the server stores (Requirement 15.7). */
export const CHAT_LIMIT = 100;

/**
 * Adds entries to the chat list, oldest first. Entries are deduped by id, so the
 * replay the server sends after a reconnect (Requirement 15.8) adds nothing twice.
 * Returns the same array when nothing changed.
 */
export function mergeChat(list: readonly ChatEntry[], incoming: readonly ChatEntry[]): readonly ChatEntry[] {
  const seen = new Set(list.map((e) => e.id));
  const fresh = incoming.filter((e) => {
    if (seen.has(e.id)) return false;
    seen.add(e.id);
    return true;
  });
  if (fresh.length === 0) return list;
  const merged = [...list, ...fresh].sort((a, b) => a.id - b.id);
  return merged.length > CHAT_LIMIT ? merged.slice(merged.length - CHAT_LIMIT) : merged;
}

/**
 * Chat_Messages after `lastReadId`, not counting the Viewer's own messages or
 * server notices about the Viewer's own screenshots (which are in `mine` too).
 */
export function unreadCount(list: readonly ChatEntry[], lastReadId: number, mine: ReadonlySet<number>): number {
  let n = 0;
  for (const e of list) if (e.id > lastReadId && !mine.has(e.id)) n++;
  return n;
}

/** Maps a failed chat or shot-saved response to a typed reason and a message to show. */
export function chatFailure(status: number, body: unknown): { reason: ChatErrorReason; message: string } {
  const b = (body && typeof body === "object" ? body : {}) as { error?: unknown; message?: unknown };
  const serverText = typeof b.message === "string" ? b.message : typeof b.error === "string" && !/^[a-z-]+$/.test(b.error) ? b.error : null;
  switch (status) {
    case 401:
      return { reason: "not-joined", message: serverText ?? "Join the room first." };
    case 403:
      if (b.error === "chat-muted") return { reason: "chat-muted", message: serverText ?? "The host has turned chat off." };
      if (b.error === "screenshots-off") return { reason: "screenshots-off", message: serverText ?? "The host has turned screenshots off." };
      return { reason: "not-allowed", message: serverText ?? "The host does not allow this." };
    case 429:
      return { reason: "rate-limited", message: serverText ?? "Slow down a little." };
    case 400:
    case 413:
    case 415:
      return { reason: "invalid", message: serverText ?? "That message is not valid." };
    case 404:
      return { reason: "room-ended", message: serverText ?? "This room is not available." };
    default:
      return { reason: "unknown", message: serverText ?? "Something went wrong." };
  }
}
