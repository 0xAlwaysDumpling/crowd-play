import { act, createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SWIPE_INTERVAL_MS, swipeReady } from "../room/swipe";
import { type ActionParams, type ActivityItem, normalizeTheme, type RoomRules, type RoomTheme, DEFAULT_REACTIONS, SWIPE_NIGHT_REACTIONS } from "../room/types";
import { ChatComposer } from "./ChatComposer";
import { ControlsPanel, GestureHint } from "./ControlsPanel";
import { PhoneScreen } from "./PhoneScreen";
import { SwipeControls } from "./SwipeControls";
import { SWIPE_OVERLAY_MS, SwipeOverlay, swipeOverlayView, useSwipeOverlay, type SwipeOverlayView } from "./SwipeOverlay";

// Swipe-night Viewer_Page behaviour (Requirements 3.4, 3.5, 5.2, 5.3, 5.5, 5.6, 7.1, 7.3-7.5,
// 8.4, 8.5, 9.4, 9.5, 12.1). The viewer tests run in node without a DOM, so hooks with state and
// effects run in a real React root whose host tree is empty: the probe component calls the
// component or hook under test, keeps what it returned and renders null. Clicks call the
// returned buttons' onClick props.

const SIZE = { width: 390, height: 844 };
const T0 = 1_000_000;

type Captured = { current: unknown };
function Probe({ run, out }: { run: () => unknown; out: Captured }) {
  out.current = run();
  return null;
}

let root: Root | null = null;
const g = globalThis as Record<string, unknown>;
beforeEach(() => {
  g.IS_REACT_ACT_ENVIRONMENT = true;
  // The components schedule with window.setTimeout (faked below); React DOM's commit reads
  // window.HTMLIFrameElement when restoring focus.
  g.window = {
    setTimeout: (...a: Parameters<typeof setTimeout>) => setTimeout(...a),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
    HTMLIFrameElement: class {},
  };
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = null;
  delete g.window;
  vi.useRealTimers();
});

/** A container with only what React DOM needs to mount a tree that renders null. */
function container(): Element {
  const node: Record<string, unknown> = { nodeType: 1, nodeName: "DIV", tagName: "DIV", addEventListener() {}, removeEventListener() {} };
  node.ownerDocument = { nodeType: 9, addEventListener() {}, removeEventListener() {} };
  return node as unknown as Element;
}
function mount(run: () => unknown): Captured {
  const out: Captured = { current: undefined };
  root = createRoot(container());
  act(() => root?.render(createElement(Probe, { run, out })));
  return out;
}

/** Depth-first search of a returned element tree for elements whose text includes `text`. */
function textOf(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement(node)) return textOf((node.props as { children?: ReactNode }).children);
  return "";
}
function find(node: ReactNode, pred: (e: ReactElement<Record<string, unknown>>) => boolean): ReactElement<Record<string, unknown>>[] {
  const hits: ReactElement<Record<string, unknown>>[] = [];
  const walk = (n: ReactNode) => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!isValidElement(n)) return;
    const el = n as ReactElement<Record<string, unknown>>;
    if (pred(el)) hits.push(el);
    walk(el.props.children as ReactNode);
  };
  walk(node);
  return hits;
}
const button = (tree: unknown, label: string) => {
  const [b] = find(tree as ReactNode, (e) => typeof e.props.onClick === "function" && textOf(e.props.children as ReactNode).includes(label));
  if (!b) throw new Error(`no ${label} button`);
  return b;
};

interface ControlsProps {
  screenSize?: { width: number; height: number } | null;
  canAct?: boolean;
  lastSwipeAt?: number | null;
  activity?: readonly ActivityItem[];
  onSwipe?: (p: ActionParams) => void;
}
function controlsProps(p: ControlsProps = {}) {
  const lastSwipeAt = p.lastSwipeAt ?? null;
  return {
    screenSize: p.screenSize === undefined ? SIZE : p.screenSize,
    canAct: p.canAct ?? true,
    lastSwipeAt,
    swipeReady: (now: number) => swipeReady(lastSwipeAt, now),
    activity: p.activity ?? [],
    onSwipe: p.onSwipe ?? (() => {}),
  };
}
const staticControls = (p: ControlsProps = {}) => renderToStaticMarkup(createElement(SwipeControls, controlsProps(p)));
const disabledCount = (html: string) => (html.match(/<button[^>]*\sdisabled=""/g) ?? []).length;

describe("Swipe_Controls buttons (Requirements 5.2, 5.3)", () => {
  it("sends the canned left and right paths with a 300 ms duration through onSwipe", () => {
    const sent: ActionParams[] = [];
    const out = mount(() => SwipeControls(controlsProps({ onSwipe: (a) => sent.push(a) })));
    act(() => (button(out.current, "Swipe left").props.onClick as () => void)());
    act(() => (button(out.current, "Swipe right").props.onClick as () => void)());
    expect(sent).toEqual([
      { kind: "swipe", from: { x: 293, y: 422 }, to: { x: 98, y: 422 }, durationMs: 300 },
      { kind: "swipe", from: { x: 98, y: 422 }, to: { x: 293, y: 422 }, durationMs: 300 },
    ]);
  });

  it("renders both buttons enabled with 44 px targets when the viewer can swipe", () => {
    const html = staticControls();
    expect(html).toContain("Swipe left");
    expect(html).toContain("Swipe right");
    expect(disabledCount(html)).toBe(0);
    expect((html.match(/class="[^"]*\bh-11 min-w-11\b/g) ?? []).length).toBe(2);
  });
});

describe("Swipe_Controls disabled states (Requirements 5.5, 5.6, 9.4)", () => {
  it("disables both buttons when not the turn holder or while a swipe awaits its result (canAct false)", () => {
    expect(disabledCount(staticControls({ canAct: false }))).toBe(2);
  });

  it("disables both buttons when the screen size is unknown or empty", () => {
    expect(disabledCount(staticControls({ screenSize: null }))).toBe(2);
    expect(disabledCount(staticControls({ screenSize: { width: 0, height: 844 } }))).toBe(2);
  });

  it("disables both buttons within 2 s of the last swipe result and re-enables after", () => {
    expect(disabledCount(staticControls({ lastSwipeAt: T0 - (SWIPE_INTERVAL_MS - 1) }))).toBe(2);
    expect(disabledCount(staticControls({ lastSwipeAt: T0 - SWIPE_INTERVAL_MS }))).toBe(0);
  });

  it("re-renders on its own when the 2 s interval ends", () => {
    const out = mount(() => SwipeControls(controlsProps({ lastSwipeAt: T0 })));
    expect(button(out.current, "Swipe right").props.disabled).toBe(true);
    act(() => vi.advanceTimersByTime(SWIPE_INTERVAL_MS - 100));
    expect(button(out.current, "Swipe right").props.disabled).toBe(true);
    act(() => vi.advanceTimersByTime(200));
    expect(button(out.current, "Swipe right").props.disabled).toBe(false);
  });

  it("does not send when pressed while disabled", () => {
    const sent: ActionParams[] = [];
    const out = mount(() => SwipeControls(controlsProps({ canAct: false, onSwipe: (a) => sent.push(a) })));
    act(() => (button(out.current, "Swipe left").props.onClick as () => void)());
    expect(sent).toEqual([]);
  });
});

describe("Swipe_Controls rejection reason (Requirement 9.5)", () => {
  it("shows the server's reason after a press and not before", () => {
    let activity: ActivityItem[] = [];
    const out = mount(() => SwipeControls(controlsProps({ activity })));
    const status = () => find(out.current as ReactNode, (e) => e.props.role === "status").map((e) => textOf(e.props.children as ReactNode));
    expect(status()).toEqual([]);
    act(() => (button(out.current, "Swipe right").props.onClick as () => void)());
    activity = [{ id: 1, at: Date.now(), kind: "rejected", message: "Wait a moment before swiping again" }];
    act(() => root?.render(createElement(Probe, { run: () => SwipeControls(controlsProps({ activity })), out })));
    expect(status()).toEqual(["Wait a moment before swiping again"]);
  });

  it("ignores a rejection from before the press", () => {
    const old: ActivityItem[] = [{ id: 1, at: T0 - 1, kind: "rejected", message: "Old reason" }];
    const out = mount(() => SwipeControls(controlsProps({ activity: old })));
    act(() => (button(out.current, "Swipe left").props.onClick as () => void)());
    expect(find(out.current as ReactNode, (e) => e.props.role === "status")).toEqual([]);
  });
});

describe("Reactions and placeholder (Requirements 3.4, 3.5, 8.5)", () => {
  const reactions = (theme: RoomTheme) =>
    [...renderToStaticMarkup(createElement(ChatComposer, { muted: false, enabled: true, onSend: async () => ({ ok: true as const }), theme })).matchAll(/aria-label="React ([^"]+)"/g)].map((m) => m[1]);
  // useRoom: theme = normalizeTheme(rules?.roomTheme), rules parsed from each `rules` event.
  const themeAfter = (data: string | null) => normalizeTheme(data === null ? undefined : (JSON.parse(data) as RoomRules).roomTheme);

  it("swaps the reaction buttons on the next rules event, both ways", () => {
    expect(reactions(themeAfter(null))).toEqual([...DEFAULT_REACTIONS]);
    expect(reactions(themeAfter('{"roomTheme":"swipe-night"}'))).toEqual([...SWIPE_NIGHT_REACTIONS]);
    expect(reactions(themeAfter('{"roomTheme":"default"}'))).toEqual([...DEFAULT_REACTIONS]);
    expect(reactions(themeAfter('{"roomTheme":"disco"}'))).toEqual([...DEFAULT_REACTIONS]);
  });

  it('shows "Message the room" under both themes', () => {
    for (const theme of ["swipe-night", "default"] as const) {
      expect(renderToStaticMarkup(createElement(ChatComposer, { muted: false, enabled: true, onSend: async () => ({ ok: true as const }), theme }))).toContain('placeholder="Message the room"');
    }
  });
});

describe("Swipe_Overlay lifetime (Requirements 7.1, 7.3, 7.4, 7.5)", () => {
  const proof = { requestId: "r", description: "Swipe", result: "succeeded", timestamp: 0, elapsedMs: 10, visibility: "result-only" } as const;
  const swipe = (id: number, name: string, at: number, direction: "left" | "right" = "right"): ActivityItem => ({
    id, at, kind: "result", proof, mine: false, name,
    swipe: { direction, path: direction === "right" ? { from: { x: 0.25, y: 0.5 }, to: { x: 0.75, y: 0.5 } } : { from: { x: 0.75, y: 0.5 }, to: { x: 0.25, y: 0.5 } } },
  });
  const view = (out: Captured) => out.current as SwipeOverlayView | null;

  it("draws the newest swipe and clears it 3 s after it arrived", () => {
    const activity = [swipe(1, "Maya", T0)];
    const out = mount(() => useSwipeOverlay(activity));
    expect(SWIPE_OVERLAY_MS).toBe(3000);
    expect(view(out)?.label).toBe("Maya");
    act(() => vi.advanceTimersByTime(SWIPE_OVERLAY_MS - 1));
    expect(view(out)?.id).toBe(1);
    act(() => vi.advanceTimersByTime(1));
    expect(view(out)).toBeNull();
  });

  it("is replaced by a newer swipe, which gets its own 3 s", () => {
    let activity = [swipe(1, "Maya", T0)];
    const out = mount(() => useSwipeOverlay(activity));
    act(() => vi.advanceTimersByTime(2000));
    activity = [swipe(2, "Sam", Date.now(), "left"), ...activity];
    act(() => root?.render(createElement(Probe, { run: () => useSwipeOverlay(activity), out })));
    expect(view(out)).toMatchObject({ id: 2, label: "Sam", direction: "left" });
    // Past the first swipe's 3 s the newer one is still shown.
    act(() => vi.advanceTimersByTime(1500));
    expect(view(out)?.id).toBe(2);
    act(() => vi.advanceTimersByTime(1500));
    expect(view(out)).toBeNull();
  });

  it("draws the path and arrow and shows the name as plain text", () => {
    const v = swipeOverlayView([swipe(1, "<img src=x onerror=alert(1)>", T0, "left")]);
    if (!v) throw new Error("expected a view");
    const html = renderToStaticMarkup(createElement(SwipeOverlay, { swipe: v, theme: "swipe-night" }));
    expect(html).toContain('<line x1="0.75" y1="0.5" x2="0.25" y2="0.5"');
    expect(html).toContain('class="swipe-overlay-head"');
    expect(html).toContain('<span class="swipe-overlay-label">&lt;img src=x onerror=alert(1)&gt;</span>');
    expect(html).not.toContain("<img");
  });
});

describe("Default theme renders zero coral (Requirements 8.4, 12.1)", () => {
  const coral = /coral/;

  it("the default room shows no Swipe_Controls, no coral and the default hint", () => {
    const html = renderToStaticMarkup(createElement(ControlsPanel, { theme: "default", children: createElement("input", { "aria-label": "Type" }) }));
    expect(html).not.toMatch(coral);
    expect(html).not.toContain("Swipe left");
    expect(html).toContain("Tap the screen to tap. Drag to swipe.");
    expect(renderToStaticMarkup(createElement(GestureHint, {}))).not.toMatch(coral);
  });

  it("the default chat composer and phone screen emit no coral", () => {
    expect(renderToStaticMarkup(createElement(ChatComposer, { muted: false, enabled: true, onSend: async () => ({ ok: true as const }) }))).not.toMatch(coral);
    const activity = [swipe(1, "Maya")];
    const html = renderToStaticMarkup(createElement(PhoneScreen, { streamUrl: null, screenSize: SIZE, enabled: true, busy: false, onAction: () => {}, onStreamError: () => {}, activity }));
    expect(html).toContain('data-theme="default"');
    expect(html).not.toMatch(coral);
  });

  it("the swipe-night controls do use coral", () => {
    const html = renderToStaticMarkup(createElement(ControlsPanel, { theme: "swipe-night", swipe: createElement(SwipeControls, controlsProps()), children: null }));
    expect(html).toMatch(/border-coral[^"]*text-coral/);
    expect(html).toMatch(/bg-coral/);
  });

  function swipe(id: number, name: string): ActivityItem {
    return {
      id, at: T0, kind: "result", mine: false, name,
      proof: { requestId: "r", description: "Swipe", result: "succeeded", timestamp: 0, elapsedMs: 10, visibility: "result-only" },
      swipe: { direction: "left", path: { from: { x: 0.75, y: 0.5 }, to: { x: 0.25, y: 0.5 } } },
    };
  }
});
