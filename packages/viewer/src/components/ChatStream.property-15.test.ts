import fc from "fast-check";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ChatEntry } from "../room/types";
import { ChatStream } from "./ChatStream";

/** Decode the entities React's server renderer emits in text content. */
function decode(html: string): string {
  return html
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");
}

/** Inner HTML of every message text element, in order. */
function messageBodies(html: string): string[] {
  // A message text element is a <div> with no nested <div>, so the first </div> after
  // its opening tag closes it. Any child tag would show up as "<" in the captured body.
  const re = /<div data-chat-text=""[^>]*>([\s\S]*?)<\/div>/g;
  return [...html.matchAll(re)].map((m) => m[1]!);
}

const markupLike = fc.constantFrom(
  "<b>hi</b>",
  "<script>alert(1)</script>",
  '<img src=x onerror="alert(1)">',
  "</div><div>",
  "**bold** _it_ `code` [link](http://x)",
  "&amp; &lt; &#39; &#x3C;",
  "<!-- c -->",
  "line1\nline2\t ",
  "👋🏽 héllo 中文 \u202e",
);

const text = fc.oneof(
  fc.string({ unit: "binary" }),
  fc.string({ unit: "grapheme" }),
  fc.array(fc.oneof(markupLike, fc.string()), { maxLength: 5 }).map((parts) => parts.join("")),
);

describe("Feature: platform-redesign, Property 15: Plain-text chat rendering", () => {
  it("Feature: platform-redesign, Property 15: a Chat_Message's rendered text equals the input and no markup in it becomes elements", () => {
    fc.assert(
      fc.property(text, fc.constantFrom<ChatEntry["kind"]>("text", "reaction"), fc.boolean(), (t, kind, mine) => {
        const entry: ChatEntry = { id: 7, name: "Maya", at: 1_000, kind, text: t };
        const html = renderToStaticMarkup(
          createElement(ChatStream, { entries: [entry], myIds: new Set(mine ? [7] : []), actions: [] }),
        );
        const bodies = messageBodies(html);
        expect(bodies).toHaveLength(1);
        const body = bodies[0]!;
        expect(body).not.toContain("<");
        expect(decode(body)).toBe(t);
      }),
      { numRuns: 200 },
    );
  });
});
