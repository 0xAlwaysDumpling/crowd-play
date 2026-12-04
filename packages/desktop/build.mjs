// Bundles the Electron main process and preload into dist/ as CommonJS, builds the Host
// renderer into dist/renderer (checked by the CSP guard) and the viewer into dist/viewer.
// Tools run as `node <bin>` rather than through npm.
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { chmod, cp, mkdir, readdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { guardRenderer } from "./csp-guard.mjs";

export { checkCss, checkHtml, checkJs, checkSource, guardRenderer } from "./csp-guard.mjs";
const here = dirname(fileURLToPath(import.meta.url));
// Importing this module (e.g. from a test) only exposes the guard; running it builds.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
async function main() {
  const common = { bundle: true, platform: "node", format: "cjs", target: "node22", external: ["electron", "node-pty"], sourcemap: true, logLevel: "warning" };

  await mkdir(join(here, "dist"), { recursive: true });
  await build({ ...common, entryPoints: [join(here, "src/main/main.ts")], outfile: join(here, "dist/main.cjs") });
  await build({ ...common, entryPoints: [join(here, "src/main/preload.ts")], outfile: join(here, "dist/preload.cjs") });
  // The Rubik font comes from packages/ui (theme.css), bundled by Vite with the renderer.
  const require = createRequire(import.meta.url);
  // node-pty (AI subscription sign-in) ships its macOS spawn-helper without the executable
  // bit; fix it here.
  const ptyRoot = dirname(require.resolve("node-pty/package.json"));
  for (const dir of await readdir(join(ptyRoot, "prebuilds")).catch(() => [])) {
    await chmod(join(ptyRoot, "prebuilds", dir, "spawn-helper"), 0o755).catch(() => {});
  }
  // The Host renderer (React), written by Vite straight into dist/renderer next to main.cjs,
  // then checked against the window CSP: no inline script/style, no style props in source.
  node(toolBin(require, "vite", "bin/vite.js"), ["build", "--config", "renderer/vite.config.ts"], here);
  const violations = await guardRenderer({ outDir: join(here, "dist/renderer"), srcDir: join(here, "renderer/src") });
  if (violations.length > 0) {
    throw new Error(`renderer CSP guard failed:\n  ${violations.join("\n  ")}`);
  }
  // The friend-facing room page (packages/viewer), served by the Room server from dist/viewer.
  const viewerPkg = join(here, "../viewer");
  const viewerRequire = createRequire(join(viewerPkg, "package.json"));
  node(toolBin(viewerRequire, "typescript", "bin/tsc"), ["--noEmit", "-p", "tsconfig.json"], viewerPkg);
  node(toolBin(viewerRequire, "vite", "bin/vite.js"), ["build"], viewerPkg);
  await rm(join(here, "dist/viewer"), { recursive: true, force: true });
  await cp(join(viewerPkg, "dist"), join(here, "dist/viewer"), { recursive: true });
  console.log("built dist/main.cjs, dist/preload.cjs, dist/renderer and dist/viewer");
}

/** Runs a JS tool bin with the current node binary (npm is not required). */
function node(bin, args, cwd) {
  execFileSync(process.execPath, [bin, ...args], { cwd, stdio: ["ignore", "ignore", "inherit"] });
}
/** Path of a package's bin file, resolved via package.json (bins are not in `exports`). */
function toolBin(req, pkg, bin) {
  return join(dirname(req.resolve(`${pkg}/package.json`)), bin);
}
