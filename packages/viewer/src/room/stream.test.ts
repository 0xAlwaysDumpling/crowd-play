import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatComposer, MUTED_TEXT } from "../components/ChatComposer";
import { ChatStream } from "../components/ChatStream";
import { actionLine, actionWords, mergeStream } from "./stream";
import type { ActivityItem, ChatEntry, ViewerProof } from "./types";

const msg = (id: number, at: number, text = `m${id}`, name = "Leo"): ChatEntry => ({ id, at, name, kind: "text", text });
const proof = (description: string, result: ViewerProof["result"] = "succeeded"): ViewerProof => ({
  requestId: "r",
  description,
  result,
  timestamp: 0,
  elapsedMs: 0,
  visibility: "result-only",
});
const done = (id: number, at: number, name = "Maya"): Extract<ActivityItem, { kind: "result" }> => ({ id, at, kind: "result", proof: proof("Tap at (10, 20)"), mine: false, name });

describe("mergeStream", () => {
  it("interleaves chat and actions by time, oldest first", () => {
    const out = mergeStream([msg(1, 10), msg(2, 30)], [done(2, 40), done(1, 20)]);
    expect(out.map((e) => (e.type === "chat" ? `c${e.entry.id}` : `a${e.item.id}`))).toEqual(["c1", "a1", "c2", "a2"]);
  });

  it("keeps a stable order on equal times: chat first, then actions by id", () => {
    const out = mergeStream([msg(1, 5), msg(2, 5)], [done(3, 5), done(1, 5)]);
    expect(out.map((e) => (e.type === "chat" ? `c${e.entry.id}` : `a${e.item.id}`))).toEqual(["c1", "c2", "a1", "a3"]);
  });
});

describe("action lines", () => {
  it("reads as '<name> <action> · <result>'", () => {
    expect(actionLine(done(1, 0))).toBe("Maya tapped the screen · done");
    expect(actionLine({ id: 1, at: 0, kind: "result", proof: proof("Type 3 characters", "failed"), mine: true, name: null })).toBe(
      "You typed 3 characters · didn't work",
    );
    expect(actionWords("AI task: Tap at (1, 2)")).toBe("asked the AI to tap");
    expect(actionWords("Swipe from (1, 2) to (3, 4)")).toBe("swiped");
  });
});

describe("swipe night lines and dots", () => {
  const swiped = (id: number, at: number, direction: "left" | "right" | "up" | "down", result: ViewerProof["result"] = "succeeded", name: string | null = "Maya") =>
    ({ ...done(id, at, name ?? undefined), name, proof: proof("Swipe from (1, 2) to (3, 4)", result), swipe: { direction } }) as Extract<ActivityItem, { kind: "result" }>;
  it("reads '<name> swiped <direction> · <result>' only under swipe night", () => {
    expect(actionLine(swiped(1, 0, "right"), "swipe-night")).toBe("Maya swiped right · done");
    expect(actionLine(swiped(1, 0, "left", "uncertain", null), "swipe-night")).toBe("Someone swiped left · not sure it worked");
    expect(actionLine(swiped(1, 0, "right"))).toBe("Maya swiped · done");
  });
  it("dots right green and left coral, interleaved with messages by time", () => {
    const html = renderToStaticMarkup(
      createElement(ChatStream, { entries: [msg(1, 10), msg(2, 30)], myIds: new Set<number>(), actions: [swiped(2, 40, "left"), swiped(1, 20, "right")], theme: "swipe-night" }),
    );
    const order = ["m1", "Maya swiped right", "m2", "Maya swiped left"].map((t) => html.indexOf(t));
    expect(order.every((i, k) => i >= 0 && (k === 0 || i > order[k - 1]!))).toBe(true);
    expect(html).toContain('data-dot="ok"');
    expect(html).toContain('data-dot="coral"');
    const plain = renderToStaticMarkup(createElement(ChatStream, { entries: [], myIds: new Set<number>(), actions: [swiped(1, 20, "left")] }));
    expect(plain).not.toContain("data-dot");
  });
});

describe("ChatStream render", () => {
  it("renders message text as plain text and aligns own messages right", () => {
    const html = renderToStaticMarkup(
      createElement(ChatStream, { entries: [msg(1, 10, "<b>hi</b>"), msg(2, 20, "mine", "Me")], myIds: new Set([2]), actions: [done(1, 15)] }),
    );
    expect(html).toContain("&lt;b&gt;hi&lt;/b&gt;");
    expect(html).not.toContain("<b>");
    expect(html).toContain("Maya tapped the screen · done");
    expect(html).toMatch(/data-mine="true"[^>]*>.*mine/);
    expect(html.indexOf("hi")).toBeLessThan(html.indexOf("Maya tapped"));
    expect(html).not.toMatch(/\sstyle=/);
  });

  it("disables the reactions and input while chat is muted", () => {
    const html = renderToStaticMarkup(createElement(ChatComposer, { muted: true, enabled: true, onSend: async () => ({ ok: true as const }) }));
    for (const r of ["😂", "👏", "😱", "🔥"]) expect(html).toMatch(new RegExp(`<button[^>]*disabled[^>]*>${r}</button>`, "u"));
    expect(html).toContain(MUTED_TEXT);
    expect(html).toMatch(/<input[^>]*disabled/);
  });
});
