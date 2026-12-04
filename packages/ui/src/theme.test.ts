import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

// theme.css is plain text to vitest (no Tailwind pipeline in node), so these checks read
// the token blocks directly.
const css = readFileSync(join(__dirname, "theme.css"), "utf8");
const block = (selector: string) => {
  const match = css.match(new RegExp(`^${selector.replace(".", "\\.")} \\{([\\s\\S]*?)^\\}`, "m"));
  if (!match) throw new Error(`no ${selector} block`);
  return match[1]!;
};

describe("Design_Tokens", () => {
  it("uses the bundled Rubik Variable font as the default typeface", () => {
    expect(css).toMatch(/@font-face\s*\{[^}]*font-family: "Rubik Variable";[^}]*url\("\.\/fonts\/rubik\.woff2"\)/);
    expect(css).toMatch(/--font-sans: "Rubik Variable",/);
    const font = join(__dirname, "fonts", "rubik.woff2");
    expect(existsSync(font) && statSync(font).size).toBeGreaterThan(0);
  });

  it("defines the page ground, raised panel and sunken fill surfaces for light and dark", () => {
    for (const selector of [":root", ".dark"]) {
      for (const token of ["--ground", "--panel", "--sunken"]) expect(block(selector)).toMatch(new RegExp(`${token}: `));
    }
    for (const util of ["ground", "panel", "sunken"]) expect(css).toContain(`--color-${util}: var(--${util});`);
  });

  it("uses the shadcn zinc neutrals", () => {
    // zinc-950 / zinc-900 / zinc-500 / zinc-200 as shipped by shadcn.
    expect(block(":root")).toContain("--foreground: oklch(0.141 0.005 285.823);");
    expect(block(":root")).toContain("--primary: oklch(0.21 0.006 285.885);");
    expect(block(":root")).toContain("--muted-foreground: oklch(0.552 0.016 285.938);");
    expect(block(":root")).toContain("--border: oklch(0.92 0.004 286.32);");
    expect(block(".dark")).toContain("--border: oklch(0.274 0.006 286.033);");
  });

  it("exposes the brand green only through live and done utilities", () => {
    expect(block(":root")).toContain("--brand: #32d15a;");
    expect(css).not.toMatch(/--color-brand/);
    const users = [...css.matchAll(/@utility ([\w-]+) \{[^}]*var\(--brand\)/g)].map(m => m[1]!);
    expect(users.length).toBeGreaterThan(0);
    for (const name of users) expect(name).toMatch(/-(live|done)(-soft)?$/);
    // Outside the utilities, --brand appears only in its own declarations.
    const rest = css.replace(/@utility [\w-]+ \{[^}]*\}/g, "").replace(/--brand: #32d15a;/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(rest).not.toContain("--brand");
  });

  it("defines the Swipe night coral for light and dark, exposed only through coral utilities", () => {
    for (const selector of [":root", ".dark"]) {
      expect(block(selector)).toContain("--coral: #e8505b;");
      expect(block(selector)).toContain("--brand: #32d15a;");
    }
    expect(css).not.toMatch(/--color-coral/);
    const users = [...css.matchAll(/@utility ([\w-]+) \{[^}]*var\(--coral\)/g)].map(m => m[1]!);
    expect(users.sort()).toEqual(["bg-coral", "bg-coral-soft", "border-coral", "ring-coral", "text-coral"]);
    const rest = css.replace(/@utility [\w-]+ \{[^}]*\}/g, "").replace(/--coral: #e8505b;/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(rest).not.toContain("--coral");
  });
});
