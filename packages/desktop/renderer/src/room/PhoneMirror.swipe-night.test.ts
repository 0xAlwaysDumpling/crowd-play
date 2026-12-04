// Host Phone_Mirror swipe overlay (swipe-night Requirements 7.2, 7.3, 7.4, 7.6). The renderer
// tests run in node without a DOM, so the overlay's timing is checked through the pure
// swipeOverlayView helper the mirror uses, with fake timers driving Date.now(), and the
// SwipeOverlay component is checked by static rendering.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostState } from "@/lib/bridge";
import { SwipeOverlay } from "./PhoneMirror";
import { SWIPE_OVERLAY_MS, swipeOverlayView } from "./roomView";

type LastSwipe = NonNullable<HostState["room"]["lastSwipe"]>;
const START = Date.UTC(2026, 0, 1, 20, 0, 0);

function swipeAt(id: string, at: number, over: Partial<LastSwipe> = {}): LastSwipe {
  return {
    id,
    name: "Leo",
    direction: "right",
    path: { from: { x: 0.3, y: 0.5 }, to: { x: 0.8, y: 0.5 } },
    result: "succeeded",
    at,
    ...over,
  } as LastSwipe;
}

describe("Host Phone_Mirror swipe overlay (swipe-night Req 7.2-7.4)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("draws a swipe from its result and clears it 3 s later", () => {
    expect(SWIPE_OVERLAY_MS).toBe(3000);
    const swipe = swipeAt("r1", Date.now());
    expect(swipeOverlayView(swipe, Date.now())).toMatchObject({ id: "r1", label: "Leo", direction: "right" });
    vi.advanceTimersByTime(SWIPE_OVERLAY_MS - 1);
    expect(swipeOverlayView(swipe, Date.now())?.id).toBe("r1");
    vi.advanceTimersByTime(1);
    expect(swipeOverlayView(swipe, Date.now())).toBeNull();
  });

  it("does not draw a swipe that was already 3 s old when the screen opened", () => {
    const old = swipeAt("r0", Date.now() - SWIPE_OVERLAY_MS);
    expect(swipeOverlayView(old, Date.now())).toBeNull();
  });

  it("replaces the shown swipe with a newer one, which gets its own 3 s", () => {
    const first = swipeAt("r1", Date.now());
    vi.advanceTimersByTime(1000);
    const second = swipeAt("r2", Date.now(), { name: "Ava", direction: "left", path: { from: { x: 0.8, y: 0.4 }, to: { x: 0.1, y: 0.45 } } });
    // The feed carries only the newest swipe, so the mirror now draws the second one.
    expect(swipeOverlayView(second, Date.now())).toEqual({
      id: "r2",
      label: "Ava",
      direction: "left",
      from: { x: 0.8, y: 0.4 },
      to: { x: 0.1, y: 0.45 },
    });
    // At 3 s after the first swipe the first would be gone; the second is still shown.
    vi.advanceTimersByTime(SWIPE_OVERLAY_MS - 1000);
    expect(swipeOverlayView(first, Date.now())).toBeNull();
    expect(swipeOverlayView(second, Date.now())?.id).toBe("r2");
    vi.advanceTimersByTime(1000);
    expect(swipeOverlayView(second, Date.now())).toBeNull();
  });

  it("keeps overlay points inside the screen", () => {
    const view = swipeOverlayView(swipeAt("r3", Date.now(), { path: { from: { x: -0.2, y: Number.NaN }, to: { x: 1.4, y: 0.5 } } }), Date.now());
    expect(view?.from).toEqual({ x: 0, y: 0 });
    expect(view?.to).toEqual({ x: 1, y: 0.5 });
  });
});

describe("SwipeOverlay markup (swipe-night Req 7.2, 7.6)", () => {
  const render = (swipe: LastSwipe) => renderToStaticMarkup(createElement(SwipeOverlay, { swipe: swipeOverlayView(swipe, swipe.at)! }));

  it("draws the path, arrowhead, ring and label with stylesheet classes", () => {
    const html = render(swipeAt("r1", START));
    expect(html).toContain('class="swipe-overlay"');
    expect(html).toContain('class="swipe-overlay-path"');
    expect(html).toContain('x1="0.3"');
    expect(html).toContain('x2="0.8"');
    expect(html).toContain('class="swipe-overlay-head"');
    expect(html).toContain('class="swipe-overlay-ring"');
    expect(html).toContain('<span class="swipe-overlay-label">Leo</span>');
  });

  it("renders zero style attributes for every direction and label", () => {
    const cases: Partial<LastSwipe>[] = [
      { direction: "right" },
      { direction: "left", name: "Room" },
      { direction: "up", name: null },
      { direction: "down", name: '<img src=x onerror="alert(1)">' },
    ];
    for (const c of cases) {
      const html = render(swipeAt("r1", START, c));
      expect(html).toContain(`data-direction="${c.direction}"`);
      expect(html).not.toMatch(/\sstyle=/i);
      expect(html).not.toContain("<img");
    }
    expect(render(swipeAt("r1", START, { name: null }))).toContain(">A friend</span>");
    expect(render(swipeAt("r1", START, { name: "Room" }))).toContain(">Room</span>");
  });
});
