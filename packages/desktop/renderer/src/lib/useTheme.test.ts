import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { THEME_KEY, applyTheme, isDark, readTheme } from "./useTheme";

const storage = (v: string | null) => ({ getItem: () => v, setItem: () => {} });

describe("useTheme helpers", () => {
  it("uses the same localStorage key as the pre-paint theme.js", () => {
    const themeJs = readFileSync(new URL("../../theme.js", import.meta.url), "utf8");
    expect(themeJs).toContain(`const KEY = "${THEME_KEY}"`);
  });

  it("reads light and dark, and treats anything else as system", () => {
    expect(readTheme(storage("light"))).toBe("light");
    expect(readTheme(storage("dark"))).toBe("dark");
    expect(readTheme(storage(null))).toBe("system");
    expect(readTheme(storage("purple"))).toBe("system");
  });

  it("is dark for dark, or for system when the OS is dark", () => {
    expect(isDark("dark", false)).toBe(true);
    expect(isDark("light", true)).toBe(false);
    expect(isDark("system", true)).toBe(true);
    expect(isDark("system", false)).toBe(false);
  });

  it("toggles the dark class on the root", () => {
    const classes = new Set<string>(["dark"]);
    const root = { classList: { toggle: (t: string, force?: boolean) => (force ? classes.add(t) : classes.delete(t), !!force) } };
    applyTheme(root, "light", true);
    expect(classes.has("dark")).toBe(false);
    applyTheme(root, "system", true);
    expect(classes.has("dark")).toBe(true);
  });
});
