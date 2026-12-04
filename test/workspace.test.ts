import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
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
      "adapter-contract", "android-adapter", "argent-adapter", "core", "credential-store", "desktop",
      "room-server", "sharing", "sharing-contract", "sidetap-adapter", "viewer",
    ]);
  });

  it("core dependency rule passes on the current tree", () => {
    const out = execFileSync(process.execPath, [join(root, "scripts/check-core-deps.mjs")]);
    expect(out.toString()).toContain("OK");
  });
});
