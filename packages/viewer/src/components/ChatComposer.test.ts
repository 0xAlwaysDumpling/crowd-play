import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CHAT_PLACEHOLDER, ChatComposer } from "./ChatComposer";
import { DEFAULT_REACTIONS, type RoomTheme, SWIPE_NIGHT_REACTIONS } from "../room/types";

const render = (theme?: RoomTheme) =>
  renderToStaticMarkup(
    createElement(ChatComposer, { muted: false, enabled: true, onSend: async () => ({ ok: true as const }), theme }),
  );

const reactionLabels = (html: string) => [...html.matchAll(/aria-label="React ([^"]+)"/g)].map((m) => m[1]);

describe("ChatComposer theme (swipe-night Req 3.4, 3.5, 8.5)", () => {
  it("shows the default reactions when no theme is given", () => {
    expect(reactionLabels(render())).toEqual([...DEFAULT_REACTIONS]);
  });

  it("shows ❤ 🚩 😂 🙈 under swipe night", () => {
    expect(reactionLabels(render("swipe-night"))).toEqual([...SWIPE_NIGHT_REACTIONS]);
  });

  it("swaps the reaction set when the theme prop changes", () => {
    expect(reactionLabels(render("swipe-night"))).not.toEqual(reactionLabels(render("default")));
    expect(reactionLabels(render("default"))).toEqual([...DEFAULT_REACTIONS]);
  });

  it('uses the placeholder "Message the room" under swipe night', () => {
    expect(CHAT_PLACEHOLDER).toBe("Message the room");
    expect(render("swipe-night")).toContain('placeholder="Message the room"');
  });

  it("keeps 44px reaction tap targets", () => {
    expect(render("swipe-night")).toMatch(/class="h-11 min-w-11/);
  });
});
