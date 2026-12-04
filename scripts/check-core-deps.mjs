// Dependency rule: packages/core may depend only on the contract packages.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const allowed = new Set([
  "@phone-harness/adapter-contract",
  "@phone-harness/sharing-contract",
]);
const forbidden = ["@phone-harness/sidetap-adapter", "@phone-harness/sharing"];

const pkg = JSON.parse(readFileSync(join(root, "packages/core/package.json"), "utf8"));
const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies });
const errors = deps
  .filter((d) => d.startsWith("@phone-harness/") && !allowed.has(d))
  .map((d) => `packages/core/package.json depends on ${d}`);

function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(ts|tsx|mjs|js)$/.test(name)) {
      const src = readFileSync(p, "utf8");
      for (const f of forbidden) {
        // Matches `from "pkg"`, side-effect `import "pkg"`, `import("pkg")`, and `require("pkg")`.
        const re = new RegExp(`(?:\\bfrom|\\bimport|\\brequire)\\s*\\(?\\s*["']${f}(/[^"']*)?["']`);
        if (re.test(src)) errors.push(`${p} imports ${f}`);
      }
    }
  }
}
walk(join(root, "packages/core/src"));

if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log("core dependency rule OK");
