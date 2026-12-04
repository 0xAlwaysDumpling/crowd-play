import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TooltipProvider } from "@phone-harness/ui/components/ui/tooltip";
import { IconRail } from "./IconRail";
import type { NavId } from "./routes";
import { type ShellNavProps, Sidebar } from "./Sidebar";
import { Toolbar } from "./Toolbar";

const props = (over: Partial<ShellNavProps> = {}): ShellNavProps => ({
  current: "room" as NavId,
  live: false,
  dark: false,
  onNavigate: () => {},
  onToggleTheme: () => {},
  ...over,
});
const sidebar = (over?: Partial<ShellNavProps>) => renderToStaticMarkup(createElement(Sidebar, props(over)));
const rail = (over?: Partial<ShellNavProps>) => renderToStaticMarkup(createElement(TooltipProvider, null, createElement(IconRail, props(over))));
/** The buttons with aria-current="page" and their visible text. */
const currentItems = (html: string) => [...html.matchAll(/<button[^>]*aria-current="page"[^>]*>([\s\S]*?)<\/button>/g)].map((m) => m[1]!.replace(/<[^>]+>/g, ""));

describe("Sidebar", () => {
  it("shows the brand, Room / History / Settings, Join a room and the theme toggle", () => {
    const html = sidebar();
    for (const text of ["Phone Harness", ">Room<", ">History<", ">Settings<", ">Join a room<", 'aria-label="Switch to dark mode"']) expect(html).toContain(text);
    expect(sidebar({ dark: true })).toContain('aria-label="Switch to light mode"');
  });

  it("marks only the current item as current", () => {
    expect(currentItems(sidebar({ current: "history" }))).toEqual(["History"]);
    expect(currentItems(sidebar({ current: "join" }))).toEqual(["Join a room"]);
  });

  it("shows the Live badge on Room only while a room is live", () => {
    expect(sidebar({ live: false })).not.toContain("Live");
    expect(currentItems(sidebar({ live: true }))).toEqual(["RoomLive"]);
  });

  it("renders the Status_Block slot above the footer", () => {
    const html = renderToStaticMarkup(createElement(Sidebar, props({ status: createElement("div", { id: "status-slot" }) })));
    expect(html.indexOf("status-slot")).toBeLessThan(html.indexOf("Join a room"));
  });

  it("drags the window from the Sidebar", () => {
    expect(sidebar()).toMatch(/<aside class="[^"]*drag-region/);
  });
});

describe("IconRail", () => {
  it("labels every icon for tooltips and screen readers, and marks the current item", () => {
    const html = rail({ current: "settings" });
    for (const label of ["Room", "History", "Settings", "Join a room", "Switch to dark mode"]) expect(html).toContain(`aria-label="${label}"`);
    expect(html).toMatch(/aria-label="Settings"[^>]*aria-current="page"|aria-current="page"[^>]*aria-label="Settings"/);
    expect(html).toContain("w-[60px]");
  });
});

describe("Toolbar", () => {
  it("is a drag region holding the title and the actions", () => {
    const html = renderToStaticMarkup(createElement(Toolbar, { title: "Room", actions: createElement("button", null, "STOP") }));
    expect(html).toMatch(/^<header class="drag-region /);
    expect(html).toContain("<h1");
    expect(html).toContain(">Room</h1>");
    expect(html).toContain(">STOP</button>");
  });
});

describe("index.css", () => {
  const css = readFileSync(new URL("../index.css", import.meta.url), "utf8");
  it("switches to the Icon_Rail below 1100px and lets the page fill the width", () => {
    expect(css).toMatch(/\.app-shell \{\s*display: grid;\s*grid-template-columns: 232px minmax\(0, 1fr\);/);
    expect(css).toMatch(/@media \(width < 1100px\) \{\s*\.app-shell \{\s*grid-template-columns: 60px minmax\(0, 1fr\);/);
    expect(css).not.toMatch(/max-width:\s*\d+px/);
  });
  it("keeps Toolbar controls clickable inside the drag region", () => {
    expect(css).toContain("-webkit-app-region: drag;");
    expect(css).toMatch(/\.drag-region :is\(button, input[^)]*\) \{\s*-webkit-app-region: no-drag;/);
  });
});
