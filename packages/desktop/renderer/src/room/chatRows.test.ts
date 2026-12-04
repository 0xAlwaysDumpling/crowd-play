import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ChatStream } from "@phone-harness/ui/components/ui/chat-stream";
import type { RoomChatEntry } from "@/lib/bridge";
import { type RoomSwipe, chatRows } from "./chatRows";

const entries: RoomChatEntry[] = [
  { id: 1, name: "Maya", at: 1000, kind: "text", text: "<b>hi</b>" },
  { id: 2, name: "Leo", at: 2000, kind: "reaction", text: "🔥" },
  { id: 3, name: "Ava", at: 3000, kind: "notice", text: "Ava saved a screenshot" },
  { id: 1, name: "Maya", at: 1000, kind: "text", text: "<b>hi</b>" },
];

describe("chatRows", () => {
  it("maps text, reactions and notices like the Viewer_Page, none as the Host's own", () => {
    expect(chatRows(entries)).toEqual([
      { kind: "message", key: "c1", name: "Maya", at: 1000, text: "<b>hi</b>", mine: false, reaction: false },
      { kind: "message", key: "c2", name: "Leo", at: 2000, text: "🔥", mine: false, reaction: true },
      { kind: "event", key: "c3", text: "Ava saved a screenshot", tone: "neutral" },
    ]);
    expect(chatRows([])).toEqual([]);
  });
  it("renders message text as plain text", () => {
    const html = renderToStaticMarkup(createElement(ChatStream, { items: chatRows(entries) }));
    expect(html).toContain("&lt;b&gt;hi&lt;/b&gt;");
    expect(html).not.toContain("<b>hi</b>");
  });
  describe("swipe night (swipe-night Req 6.3-6.6)", () => {
    const swipes: RoomSwipe[] = [
      { id: "r1", name: "Leo", direction: "right", result: "succeeded", at: 1500 },
      { id: "r2", name: null, direction: "left", result: "failed", at: 2500 },
      { id: "r3", name: "Ava", direction: "up", result: "uncertain", at: 3000 },
    ];
    it("interleaves worded swipe rows with messages by time, green right and coral left", () => {
      expect(chatRows(entries, swipes, "swipe-night")).toEqual([
        { kind: "message", key: "c1", name: "Maya", at: 1000, text: "<b>hi</b>", mine: false, reaction: false },
        { kind: "event", key: "sr1", text: "Leo swiped right · done", tone: "ok", dot: "ok" },
        { kind: "message", key: "c2", name: "Leo", at: 2000, text: "🔥", mine: false, reaction: true },
        { kind: "event", key: "sr2", text: "Someone swiped left · didn't work", tone: "bad", dot: "coral" },
        { kind: "event", key: "c3", text: "Ava saved a screenshot", tone: "neutral" },
        { kind: "event", key: "sr3", text: "Ava swiped up · not sure it worked", tone: "warn" },
      ]);
      const html = renderToStaticMarkup(createElement(ChatStream, { items: chatRows(entries, swipes, "swipe-night") }));
      expect(html).toContain('data-dot="ok"');
      expect(html).toContain("bg-coral");
    });
    it("words each result, names an unknown friend Someone, and dots only left and right", () => {
      const rows = chatRows(
        [],
        [
          { id: "a", name: "  ", direction: "down", result: "succeeded", at: 1 },
          { id: "b", name: "Room", direction: "right", result: "uncertain", at: 2 },
          { id: "c", name: "Maya", direction: "left", result: "succeeded", at: 3 },
        ],
        "swipe-night",
      );
      expect(rows).toEqual([
        { kind: "event", key: "sa", text: "Someone swiped down · done", tone: "ok" },
        { kind: "event", key: "sb", text: "Room swiped right · not sure it worked", tone: "warn", dot: "ok" },
        { kind: "event", key: "sc", text: "Maya swiped left · done", tone: "ok", dot: "coral" },
      ]);
    });
    it("puts a message before a swipe at the same time and shows a repeated swipe once", () => {
      const tie: RoomSwipe = { id: "t", name: "Leo", direction: "right", result: "succeeded", at: 2000 };
      const keys = chatRows(entries, [tie, tie], "swipe-night").map((r) => r.key);
      expect(keys).toEqual(["c1", "c2", "st", "c3"]);
    });
    it("leaves the default theme's chat unchanged", () => {
      expect(chatRows(entries, swipes, "default")).toEqual(chatRows(entries));
    });
  });
});
