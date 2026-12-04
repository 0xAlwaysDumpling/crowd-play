// swipe-night Req 10.1, 10.2: the product calls the dating app "dating app" or the made-up
// "kindling" and never names a real dating app. Scans the product source (which holds the
// swipe-night feature and the Smoke_Run sample data under packages/desktop/src/main/smoke).
// Spec docs under .kiro/specs are out of scope: they cite the design folder's path.
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const packagesDir = join(root, "packages");

const REAL_NAMES = ["tinder", "hinge", "bumble", "grindr", "okcupid", "match.com", "raya", "feeld"];
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Word boundaries keep ordinary words that contain a name ("array", "unhinged") from matching.
const NAME_RE = new RegExp(`\\b(?:${REAL_NAMES.map(escape).join("|")})\\b`, "gi");

const SKIP_DIRS = new Set(["node_modules", "dist", ".spike"]);
const TEXT_EXT = /\.(?:ts|tsx|js|jsx|mjs|cjs|css|html|json|md|svg)$/;

function walk(dir: string, out: string[]): string[] {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (TEXT_EXT.test(name)) out.push(p);
  }
  return out;
}

function scanRoots(): string[] {
  const roots = readdirSync(packagesDir)
    .map((pkg) => join(packagesDir, pkg, "src"))
    .filter((p) => statSync(p, { throwIfNoEntry: false })?.isDirectory());
  roots.push(join(packagesDir, "desktop", "renderer", "src"));
  return roots;
}

function findNames(text: string): string[] {
  return [...text.matchAll(NAME_RE)].map((m) => m[0]);
}

describe("no real dating app names (swipe-night Req 10)", () => {
  it("the name pattern catches real names and leaves ordinary words alone", () => {
    expect(findNames("After Tinder-crm img, HINGE, Match.com and raya")).toEqual([
      "Tinder",
      "HINGE",
      "Match.com",
      "raya",
    ]);
    expect(findNames("array.map(matches) unhinged feelda kindling dating app matchcom")).toEqual([]);
  });

  it("scans the smoke sample data along with the rest of the product source", () => {
    const files = scanRoots().flatMap((r) => walk(r, []));
    const rel = files.map((f) => relative(root, f));
    expect(rel).toContain(join("packages", "desktop", "src", "main", "smoke", "sampleRoom.ts"));
    expect(rel.some((f) => f.startsWith(join("packages", "desktop", "renderer", "src")))).toBe(true);
    expect(rel.some((f) => f.startsWith(join("packages", "viewer", "src")))).toBe(true);
  });

  it("finds zero real dating app names in the product source", () => {
    const hits: string[] = [];
    for (const file of scanRoots().flatMap((r) => walk(r, []))) {
      readFileSync(file, "utf8")
        .split("\n")
        .forEach((line, i) => {
          for (const name of findNames(line)) hits.push(`${relative(root, file)}:${i + 1}: ${name}`);
        });
    }
    expect(hits).toEqual([]);
  });
});
