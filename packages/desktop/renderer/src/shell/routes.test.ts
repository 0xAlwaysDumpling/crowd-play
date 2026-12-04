import { describe, expect, it } from "vitest";
import { HOME, PAGE_TITLES, type PageId, type Route, VIEW_KEY, pageFor, readRoute, routeForView, writeRoute } from "./routes";

const memory = (initial: string | null = null) => {
  let v = initial;
  return { getItem: (k: string) => (k === VIEW_KEY ? v : null), setItem: (_k: string, value: string) => void (v = value) };
};

describe("routes", () => {
  it("maps every app.js view state to a page", () => {
    const cases: [string, boolean, PageId][] = [
      ["home", false, "setup"], // host flow
      ["home", true, "room"], // live room
      ["history", false, "history"],
      ["settings", true, "settings"],
      ["join", false, "join"], // join dialog
      ["ai", false, "settings"], // AI dialog
    ];
    for (const [view, live, page] of cases) expect(pageFor(routeForView(view), live), view).toBe(page);
    expect(routeForView("ai")).toEqual({ nav: "settings", section: "ai" });
  });

  it("keeps the Room item on Setup until the room is live", () => {
    const route: Route = { nav: "room", step: "sharing" };
    expect(pageFor(route, false)).toBe("setup");
    expect(pageFor(route, true)).toBe("room");
  });

  it("opens Home for an unknown or missing stored view", () => {
    expect(readRoute(memory())).toEqual(HOME);
    expect(readRoute(memory("somewhere"))).toEqual(HOME);
  });

  it("restores the last page from sessionStorage", () => {
    const s = memory();
    writeRoute(s, { nav: "history" });
    expect(readRoute(s)).toEqual({ nav: "history" });
    writeRoute(s, { nav: "room", step: "start" });
    expect(readRoute(s)).toEqual(HOME);
  });

  it("titles every page", () => {
    expect(Object.keys(PAGE_TITLES).sort()).toEqual(["history", "join", "room", "settings", "setup"]);
  });
});
