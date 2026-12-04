import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(__dirname, "..");

describe("workspace scaffold", () => {
  it("defaults property tests to at least 100 runs", () => {
    expect(fc.readConfigureGlobal().numRuns).toBeGreaterThanOrEqual(100);
    let runs = 0;
    fc.assert(fc.property(fc.integer(), () => { runs++; return true; }));
    expect(runs).toBeGreaterThanOrEqual(100);
  });

  it("has all eleven packages", () => {
    const names = readdirSync(join(root, "packages")).sort();
    expect(names).toEqual([
      "adapter-contract", "android-adapter", "core", "credential-store", "desktop",
      "room-server", "sharing", "sharing-contract", "sidetap-adapter", "ui", "viewer",
    ]);
  });

  it("both renderers depend on @phone-harness/ui, which depends on neither renderer", () => {
    const allDeps = (pkg: string): Record<string, string> => {
      const json = JSON.parse(readFileSync(join(root, "packages", pkg, "package.json"), "utf8"));
      return { ...json.dependencies, ...json.devDependencies, ...json.peerDependencies };
    };
    expect(existsSync(join(root, "packages/ui/package.json"))).toBe(true);
    expect(allDeps("viewer")).toHaveProperty(["@phone-harness/ui"]);
    expect(allDeps("desktop")).toHaveProperty(["@phone-harness/ui"]);
    const uiDeps = allDeps("ui");
    expect(uiDeps).not.toHaveProperty(["@phone-harness/viewer"]);
    expect(uiDeps).not.toHaveProperty(["@phone-harness/desktop"]);
  });

  it("core dependency rule passes on the current tree", () => {
    const out = execFileSync(process.execPath, [join(root, "scripts/check-core-deps.mjs")]);
    expect(out.toString()).toContain("OK");
  });
});
