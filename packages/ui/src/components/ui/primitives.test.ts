import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Badge } from "./badge";
import { Card, CardContent, CardHeader, CardTitle } from "./card";
import { RadioGroup, RadioGroupItem } from "./radio-group";
import { Switch } from "./switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./tabs";
import { SegmentedControl, ToggleGroup, ToggleGroupItem, segmentedChange } from "./toggle-group";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./tooltip";

// The root vitest config runs in node with no DOM, so the primitives are checked through
// server rendering: no element a primitive renders (each carries data-slot) may have an
// inline style attribute (renderer CSP style-src 'self', Req 1.5), and the caller's
// className must survive. Base UI's own visually hidden form <input> (Switch, Radio) sets
// a style prop; the renderers mount client-side, where React applies it through the
// CSSOM, which the CSP allows, so that internal element is not counted.
const h = createElement;
const styledSlot = /<[^>]*\sdata-slot="[^"]*"[^>]*\sstyle=|<[^>]*\sstyle=[^>]*\sdata-slot="/;
const primitives: Record<string, (className: string) => ReactElement> = {
  badge: c => h(Badge, { className: c, variant: "live" }, "Live"),
  card: c => h(Card, { className: c }, h(CardHeader, null, h(CardTitle, null, "Room")), h(CardContent, null, "body")),
  switch: c => h(Switch, { className: c, defaultChecked: true, "aria-label": "Chat" }),
  "radio-group": c => h(RadioGroup, { className: c, defaultValue: "a" }, h(RadioGroupItem, { value: "a" }), h(RadioGroupItem, { value: "b" })),
  "toggle-group": c => h(ToggleGroup, { className: c, defaultValue: ["a"] }, h(ToggleGroupItem, { value: "a" }, "A"), h(ToggleGroupItem, { value: "b" }, "B")),
  segmented: c => h(SegmentedControl, { className: c, value: "light", onValueChange: () => {}, items: [{ value: "system", label: "System" }, { value: "light", label: "Light" }, { value: "dark", label: "Dark" }] }),
  tabs: c => h(Tabs, { className: c, defaultValue: "a" }, h(TabsList, null, h(TabsTrigger, { value: "a" }, "A"), h(TabsTrigger, { value: "b" }, "B")), h(TabsContent, { value: "a" }, "panel")),
  tooltip: c => h(TooltipProvider, null, h(Tooltip, null, h(TooltipTrigger, { className: c }, "?"), h(TooltipContent, null, "help"))),
};

describe("shared primitives", () => {
  for (const [name, render] of Object.entries(primitives)) {
    it(`${name} renders with no inline style attribute`, () => {
      const html = renderToStaticMarkup(render("x-probe"));
      expect(html).toContain("x-probe");
      expect(html).not.toMatch(styledSlot);
    });
  }

  it("keeps any caller className and never emits a style attribute", () => {
    const className = fc.stringMatching(/^[a-z][a-z0-9-]{0,11}$/);
    fc.assert(fc.property(fc.constantFrom(...Object.keys(primitives)), className, (name, c) => {
      const html = renderToStaticMarkup(primitives[name]!(c));
      return html.includes(c) && !styledSlot.test(html);
    }));
  });

  it("raises the pressed segment and marks the active tab", () => {
    expect(renderToStaticMarkup(primitives.segmented!(""))).toMatch(/aria-pressed="true"[^>]*>Light</);
    expect(renderToStaticMarkup(primitives.tabs!(""))).toMatch(/data-active=""[^>]*>A</);
  });
});

describe("segmentedChange", () => {
  it("switches to the newly pressed segment", () => {
    expect(segmentedChange("light", ["dark"])).toBe("dark");
  });

  it("ignores pressing the current segment again", () => {
    expect(segmentedChange("light", [])).toBeNull();
    expect(segmentedChange("light", ["light"])).toBeNull();
  });
});
