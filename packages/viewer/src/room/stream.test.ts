import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { ChatRow, ChatStream } from "../components/ChatStream";
import { actionLine, actionPhrase, formatCountdown, friendlyPhoneName, isSwipeOnly, mergeStream, rulesSummary, swipeAcross } from "./stream";
import type { ActionEntry, ChatEntry } from "./types";

const chatArb = fc.record({
  seq: fc.integer({ min: 1, max: 1_000_000 }),
  at: fc.integer({ min: 0, max: 10_000 }),
  kind: fc.constantFrom("message" as const, "reaction" as const, "notice" as const),
  text: fc.string(),
});
const actionArb = fc.record({
  at: fc.integer({ min: 0, max: 10_000 }),
  result: fc.constantFrom("succeeded" as const, "failed" as const, "uncertain" as const, "rejected" as const),
});

describe("mergeStream", () => {
  it("Property 16: is a time-ordered permutation of all chat and action entries", () => {
    fc.assert(
      fc.property(fc.uniqueArray(chatArb, { selector: (c) => c.seq, maxLength: 30 }), fc.array(actionArb, { maxLength: 30 }), (rawChat, rawActions) => {
        const chat: ChatEntry[] = rawChat.map((c) => ({ ...c, id: `c${c.seq}`, viewerId: "v", name: "Ana" }));
        const actions: ActionEntry[] = rawActions.map((a, i) => ({ ...a, id: `a${i}`, by: "Ana", mine: false, description: "Tap at (1, 2)" }));
        const out = mergeStream(chat, actions);
        expect(out).toHaveLength(chat.length + actions.length);
        for (let i = 1; i < out.length; i++) expect(out[i]!.at).toBeGreaterThanOrEqual(out[i - 1]!.at);
        const ids = out.map((x) => `${x.type}:${x.entry.id}`);
        expect(new Set(ids).size).toBe(ids.length);
        expect(ids.filter((x) => x.startsWith("chat:")).sort()).toEqual(chat.map((c) => `chat:${c.id}`).sort());
        // Chat entries at the same time stay in seq order.
        const chatOut = out.filter((x) => x.type === "chat").map((x) => x.entry as ChatEntry);
        for (let i = 1; i < chatOut.length; i++) {
          if (chatOut[i]!.at === chatOut[i - 1]!.at) expect(chatOut[i]!.seq).toBeGreaterThan(chatOut[i - 1]!.seq);
        }
      }),
    );
  });
});

describe("plain-text chat rendering", () => {
  it("Property 15: chat text renders as text, never as markup", () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.string(), fc.constantFrom("<b>bold</b>", "<img src=x onerror=alert(1)>", "<script>alert(1)</script>", "&amp; &lt;", "a\nb")),
        fc.boolean(),
        (text, mine) => {
          const entry: ChatEntry = { id: "c1", seq: 1, at: 0, kind: "message", viewerId: mine ? "me" : "v", name: "<i>Ana</i>", text };
          const html = renderToStaticMarkup(createElement(ChatRow, { entry, mine }));
          const plain = renderToStaticMarkup(createElement(ChatRow, { entry: { ...entry, text: "x" }, mine }));
          const tags = (h: string) => h.match(/<[^>]*>/g) ?? [];
          // The text adds no elements: the tag structure is the same as for plain "x".
          expect(tags(html)).toEqual(tags(plain));
          const textContent = html
            .replace(/<[^>]*>/g, "")
            .replace(/&lt;/g, "<")
            .replace(/&gt;/g, ">")
            .replace(/&quot;/g, '"')
            .replace(/&#x27;/g, "'")
            .replace(/&amp;/g, "&");
          expect(textContent).toContain(text);
        },
      ),
    );
  });

  it("renders the combined stream with own messages, actions and notices", () => {
    const html = renderToStaticMarkup(
      createElement(ChatStream, {
        me: "me",
        items: mergeStream(
          [
            { id: "c1", seq: 1, at: 1, kind: "message", viewerId: "leo", name: "Leo", text: "open wifi" },
            { id: "c2", seq: 2, at: 3, kind: "message", viewerId: "me", name: "Sam", text: "I'm next" },
            { id: "c3", seq: 3, at: 4, kind: "notice", viewerId: "ava", name: "Ava", text: "Ava saved a screenshot" },
          ],
          [{ id: "a1", at: 2, by: "Maya", mine: false, description: "Tap at (10, 20)", result: "succeeded" }],
        ),
      }),
    );
    const order = ["open wifi", "Maya tapped the screen · done", "I&#x27;m next", "Ava saved a screenshot"].map((s) => html.indexOf(s));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toContain("justify-end");
  });
});

describe("wording", () => {
  it("phrases actions as '<name> <action> · <result>'", () => {
    const a = (description: string, extra: Partial<ActionEntry> = {}): ActionEntry => ({ id: "a", at: 0, by: "Maya", mine: false, description, result: "succeeded", ...extra });
    expect(actionLine(a("Tap at (1, 2)"))).toBe("Maya tapped the screen · done");
    expect(actionLine(a("Swipe from (300, 400) to (80, 410)"))).toBe("Maya swiped left · done");
    expect(actionLine(a("Swipe from (80, 400) to (300, 410)", { mine: true }))).toBe("You swiped right · done");
    expect(actionPhrase("Swipe from (10, 600) to (12, 100)")).toBe("swiped up");
    expect(actionLine(a("Type 3 characters", { result: "failed" }))).toBe("Maya typed 3 characters · didn't work");
    expect(actionLine(a('Type "hey you"'))).toBe("Maya typed “hey you” · done");
    expect(actionLine(a('Ask AI "open Settings" → Tap at (40, 300)'))).toBe("Maya asked the AI “open Settings” → tapped the screen · done");
    expect(actionLine(a('Ask AI "open Settings" → no action: The AI provider did not answer.', { result: "failed" }))).toBe(
      "Maya asked the AI “open Settings” · no action: The AI provider did not answer. · didn't work",
    );
    expect(actionLine(a("AI task", { result: "uncertain" }))).toBe("Maya asked the AI · not sure it worked");
    expect(actionLine(a("", { mine: true, result: "rejected", message: "It is not your turn yet." }))).toBe("Your action was not sent: It is not your turn yet.");
  });

  it("detects Swipe Night and swipes across the middle of the screen", () => {
    expect(isSwipeOnly(["swipe"])).toBe(true);
    expect(isSwipeOnly(["swipe", "agent-task"])).toBe(true);
    expect(isSwipeOnly(["tap", "swipe"])).toBe(false);
    expect(isSwipeOnly(["text"])).toBe(false);
    expect(swipeAcross("left", { width: 400, height: 800 })).toEqual({ kind: "swipe", from: { x: 320, y: 400 }, to: { x: 80, y: 400 }, durationMs: 300 });
    expect(swipeAcross("right", { width: 400, height: 800 })).toEqual({ kind: "swipe", from: { x: 80, y: 400 }, to: { x: 320, y: 400 }, durationMs: 300 });
  });

  it("summarises the rules for the join sheet", () => {
    const base = { proofVisibility: "result-only", aiEnabled: false, chatMute: false } as const;
    expect(rulesSummary({ ...base, allowedActions: ["tap", "swipe", "text"], turnDurationMs: 30_000, admissionMode: "turn", screenshotPermission: true })).toEqual([
      "Take turns · 30 s",
      "Tap, swipe, type",
      "Screenshots on",
    ]);
    expect(rulesSummary({ ...base, allowedActions: ["swipe"], turnDurationMs: 20_000, admissionMode: "turn", screenshotPermission: false })).toEqual([
      "Take turns · 20 s",
      "Swipe only",
      "Screenshots off",
    ]);
    expect(rulesSummary({ ...base, aiEnabled: true, chatMute: true, allowedActions: ["tap", "agent-task"], turnDurationMs: 5000, admissionMode: "anarchy", screenshotPermission: false })).toEqual([
      "Anyone, any time",
      "Tap",
      "Ask the AI",
      "Screenshots off",
      "Chat off",
    ]);
  });

  it("formats the countdown and the phone name", () => {
    expect(formatCountdown(18_000)).toBe("0:18");
    expect(formatCountdown(17_001)).toBe("0:18");
    expect(formatCountdown(65_000)).toBe("1:05");
    expect(formatCountdown(-5)).toBe("0:00");
    expect(friendlyPhoneName("Johnny's iPhone")).toBe("Johnny's phone");
    expect(friendlyPhoneName("Pixel 8")).toBe("Pixel 8");
    expect(friendlyPhoneName(null)).toBe("the shared phone");
  });
});
