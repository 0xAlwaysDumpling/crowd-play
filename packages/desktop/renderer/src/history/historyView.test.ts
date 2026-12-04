import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { HostState } from "@/lib/bridge";
import { HistoryPage } from "@/pages/HistoryPage";
import { HISTORY_LIMIT, historyRow, shotSrc, type HistoryItem } from "./historyView";

const PNG = "iVBORw0KGgo";
const JPEG = "/9j/4AAQ";
const item = (over: Partial<HistoryItem> = {}): HistoryItem => ({
  requestId: "r1",
  description: "Tap Settings",
  result: "succeeded",
  timestamp: 1_000,
  elapsedMs: 800,
  actor: "Mia",
  ...over,
});

describe("historyRow", () => {
  it("keeps app.js's fields: result label, description, time, duration and actor", () => {
    const r = historyRow(item(), 31_000, () => "10:00:01");
    expect(r).toMatchObject({ id: "r1", actor: "Mia", action: "Tap Settings", resultLabel: "Done", duration: "0.8 s", time: "10:00:01", when: "30 s ago", shots: [] });
    expect(historyRow(item({ result: "failed", elapsedMs: null, actor: null }), 1_000)).toMatchObject({ resultLabel: "Did not work", duration: null, actor: "A friend" });
  });

  it("turns before/after screenshots into data: URLs typed as app.js did", () => {
    expect(shotSrc(PNG)).toBe(`data:image/png;base64,${PNG}`);
    expect(shotSrc(JPEG)).toBe(`data:image/jpeg;base64,${JPEG}`);
    expect(historyRow(item({ beforeImage: PNG, afterImage: JPEG }), 1_000).shots.map((s) => s.label)).toEqual(["Before", "After"]);
    expect(historyRow(item({ afterImage: JPEG }), 1_000).shots.map((s) => s.label)).toEqual(["After"]);
  });
});

describe("HistoryPage", () => {
  const render = (items: readonly HistoryItem[] | null, notices: HostState["notices"] = []) =>
    renderToStaticMarkup(
      createElement(HistoryPage, {
        state: { notices } as unknown as HostState,
        call: (async () => undefined) as never,
        route: { nav: "history" },
        navigate: () => {},
        loadHistory: async () => [],
        initialItems: items,
      }),
    );

  it("shows its Toolbar with Refresh, the Actions panel with screenshots and the Messages panel", () => {
    const html = render([item({ beforeImage: PNG })], [{ level: "warning", message: "Phone went to sleep", at: 2_000 }]);
    for (const text of ["<h1", ">History<", "Refresh", ">Actions<", "Tap Settings", ">Done<", "0.8 s", `src="data:image/png;base64,${PNG}"`, ">Messages<", "Phone went to sleep"]) expect(html).toContain(text);
    expect(html).not.toContain("style=");
  });

  it("shows the empty and loading states", () => {
    expect(render([])).toContain("No actions yet.");
    expect(render([])).toContain("No messages.");
    expect(render(null)).toContain("Loading…");
  });

  it("reads as many actions as app.js's History view", () => {
    expect(HISTORY_LIMIT).toBe(100);
  });
});
