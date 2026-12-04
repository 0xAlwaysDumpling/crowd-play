import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ActivityItem, SwipeMeta } from "../room/types";
import { PhoneScreen } from "./PhoneScreen";
import { SwipeOverlay, swipeOverlayView } from "./SwipeOverlay";

// Swipe-night Requirements 7.1, 7.4, 7.5: the newest swipe result with a path is drawn with the
// actor's name as plain text, without inline style attributes (viewer CSP).
const proof = { requestId: "r", description: "Swipe", result: "succeeded", timestamp: 0, elapsedMs: 10, visibility: "result-only" } as const;
function result(id: number, name: string | null, swipe?: SwipeMeta): ActivityItem {
  return { id, at: 1000 + id, kind: "result", proof, mine: false, name, swipe };
}
const PATH = { from: { x: 0.2, y: 0.5 }, to: { x: 0.8, y: 0.45 } };

describe("swipeOverlayView", () => {
  it("picks the newest swipe result with a path and skips ones without", () => {
    const activity: ActivityItem[] = [
      result(1, "Maya", { direction: "left", path: PATH }),
      result(2, "Sam", { direction: "right", path: PATH }),
      result(3, "Jo", { direction: "up" }),
      { id: 4, at: 2000, kind: "rejected", message: "nope" },
      result(5, "Kim"),
    ];
    expect(swipeOverlayView(activity)).toEqual({ id: 2, at: 1002, label: "Sam", direction: "right", from: PATH.from, to: PATH.to });
    // useRoom keeps activity newest first; the pick goes by id, not position.
    expect(swipeOverlayView([...activity].reverse())?.label).toBe("Sam");
  });

  it("returns null with no swipe path, labels a missing name and clamps points", () => {
    expect(swipeOverlayView([])).toBeNull();
    expect(swipeOverlayView([result(1, "Jo", { direction: "up" })])).toBeNull();
    const v = swipeOverlayView([result(1, "  ", { direction: "down", path: { from: { x: -1, y: Number.NaN }, to: { x: 2, y: 0.5 } } })]);
    expect(v?.label).toBe("A friend");
    expect(v?.from).toEqual({ x: 0, y: 0 });
    expect(v?.to).toEqual({ x: 1, y: 0.5 });
  });
});

describe("SwipeOverlay", () => {
  it("renders the name as escaped plain text with no style attribute", () => {
    const view = swipeOverlayView([result(1, "<b>Maya</b>", { direction: "left", path: PATH })]);
    if (!view) throw new Error("expected a view");
    const html = renderToStaticMarkup(createElement(SwipeOverlay, { swipe: view, theme: "swipe-night" }));
    expect(html).toContain('viewBox="0 0 1 1"');
    expect(html).toContain('data-direction="left"');
    expect(html).toContain("&lt;b&gt;Maya&lt;/b&gt;");
    expect(html).not.toContain("<b>");
    expect(html).not.toMatch(/style=/);
  });

  it("is drawn by PhoneScreen from the room activity", () => {
    const props = { streamUrl: null, screenSize: { width: 390, height: 844 }, enabled: true, busy: false, onAction: () => {}, onStreamError: () => {} };
    const html = renderToStaticMarkup(createElement(PhoneScreen, { ...props, activity: [result(1, "Maya", { direction: "right", path: PATH })], theme: "swipe-night" }));
    expect(html).toContain('class="swipe-overlay"');
    expect(html).toContain(">Maya</span>");
    expect(html).not.toMatch(/style=/);
    expect(renderToStaticMarkup(createElement(PhoneScreen, props))).not.toContain("swipe-overlay");
  });
});
