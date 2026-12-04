import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { TabId } from "../room/layout";
import type { RoomTheme } from "../room/types";
import { TopBar } from "./TopBar";
import { TurnBar } from "./TurnBar";
import { ViewerTabs } from "./ViewerTabs";

// Requirement 8.2-8.4: coral on the selected tab and the room title only under swipe night;
// "Your turn" stays brand green under both themes.
const TABS: readonly TabId[] = ["controls", "chat", "shots"];

function tabs(theme: RoomTheme | undefined, wide: boolean): string {
  return renderToStaticMarkup(
    createElement(ViewerTabs, { tabs: wide ? ["chat", "shots"] : TABS, active: "chat", onChange: () => {}, unread: 2, wide, panes: {}, theme }),
  );
}
function top(theme: RoomTheme | undefined): string {
  return renderToStaticMarkup(createElement(TopBar, { viewers: [{ id: "m", name: "Maya" }], live: true, wide: false, theme }));
}

describe("coral accents", () => {
  it("default theme (explicit or omitted) emits no coral on tabs or title", () => {
    for (const theme of ["default", undefined] as const) {
      for (const wide of [true, false]) expect(tabs(theme, wide)).not.toMatch(/coral/);
      expect(top(theme)).not.toMatch(/coral/);
    }
  });

  it("swipe night marks the selected tab and the room title in coral", () => {
    for (const wide of [true, false]) expect(tabs("swipe-night", wide)).toMatch(/data-\[active\]:text-coral/);
    expect(top("swipe-night")).toMatch(/<h1 class="[^"]*text-coral/);
    expect(top("swipe-night")).toMatch(/bg-coral/);
  });

  // TurnBar takes no theme, so its "Your turn" styling is the same under both themes.
  it('"Your turn" stays brand green with no coral', () => {
    const html = renderToStaticMarkup(
      createElement(TurnBar, { view: { kind: "turn", label: "Your turn", mine: true, left: null, countdown: null, queue: null }, wide: false }),
    );
    expect(html).toContain("Your turn");
    expect(html).toMatch(/border-live bg-live-soft/);
    expect(html).not.toMatch(/coral/);
  });
});
