import { describe, expect, it } from "vitest";
import { CHAT_LIMIT, chatFailure, mergeChat, unreadCount } from "./chat";
import type { ChatEntry } from "./types";

const entry = (id: number, name = "Ana"): ChatEntry => ({ id, name, at: id * 1000, kind: "text", text: `m${id}` });

describe("mergeChat", () => {
  it("appends new entries in id order", () => {
    const out = mergeChat([entry(1)], [entry(3), entry(2)]);
    expect(out.map((e) => e.id)).toEqual([1, 2, 3]);
  });

  it("dedupes the replay sent after a reconnect and returns the same list", () => {
    const list = mergeChat([], [entry(1), entry(2)]);
    expect(mergeChat(list, [entry(1), entry(2)])).toBe(list);
    expect(mergeChat(list, [entry(2), entry(3), entry(3)]).map((e) => e.id)).toEqual([1, 2, 3]);
  });

  it("keeps the newest entries up to the limit", () => {
    const many = Array.from({ length: CHAT_LIMIT + 5 }, (_, i) => entry(i + 1));
    const out = mergeChat([], many);
    expect(out).toHaveLength(CHAT_LIMIT);
    expect(out[0]?.id).toBe(6);
  });
});

describe("unreadCount", () => {
  it("counts entries after the read mark, skipping own entries", () => {
    const list = [entry(1), entry(2), entry(3), entry(4)];
    expect(unreadCount(list, 0, new Set())).toBe(4);
    expect(unreadCount(list, 2, new Set())).toBe(2);
    expect(unreadCount(list, 2, new Set([3]))).toBe(1);
    expect(unreadCount([], 0, new Set())).toBe(0);
  });
});

describe("chatFailure", () => {
  it("maps server statuses to typed reasons with a readable message", () => {
    expect(chatFailure(401, { error: "Join the room first." })).toEqual({ reason: "not-joined", message: "Join the room first." });
    expect(chatFailure(403, { error: "chat-muted", message: "The host has turned chat off." })).toEqual({
      reason: "chat-muted",
      message: "The host has turned chat off.",
    });
    expect(chatFailure(403, { error: "chat-muted" })).toEqual({ reason: "chat-muted", message: "The host has turned chat off." });
    expect(chatFailure(403, { error: "screenshots-off", message: "Off." }).reason).toBe("screenshots-off");
    expect(chatFailure(429, { error: "Slow down a little." }).reason).toBe("rate-limited");
    expect(chatFailure(400, {}).reason).toBe("invalid");
    expect(chatFailure(413, {}).reason).toBe("invalid");
    expect(chatFailure(415, {}).reason).toBe("invalid");
    expect(chatFailure(404, {}).reason).toBe("room-ended");
    expect(chatFailure(500, null)).toEqual({ reason: "unknown", message: "Something went wrong." });
  });
});
