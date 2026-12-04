import { describe, expect, it } from "vitest";
import { followSystemTheme, type DarkQuery } from "./system-theme";

function fakeRoot() {
  const classes = new Set<string>();
  return { classes, classList: { toggle: (t: string, force?: boolean) => { if (force ?? !classes.has(t)) classes.add(t); else classes.delete(t); return classes.has(t); } } };
}

function query(matches: boolean) {
  const listeners = new Set<(e: { matches: boolean }) => void>();
  const q: DarkQuery & { fire(m: boolean): void } = {
    matches,
    addEventListener: (_, l) => { listeners.add(l); },
    removeEventListener: (_, l) => { listeners.delete(l); },
    fire: m => { for (const l of listeners) l({ matches: m }); },
  };
  return q;
}

describe("followSystemTheme", () => {
  it("applies the current preference and tracks changes until stopped", () => {
    const root = fakeRoot();
    const q = query(true);
    const stop = followSystemTheme(root, q);
    expect(root.classes.has("dark")).toBe(true);
    q.fire(false);
    expect(root.classes.has("dark")).toBe(false);
    stop();
    q.fire(true);
    expect(root.classes.has("dark")).toBe(false);
  });
});
