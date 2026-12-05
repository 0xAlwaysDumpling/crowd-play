// Bundles the Electron main process and preload into dist/ as CommonJS.
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { chmod, copyFile, cp, mkdir, readdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const common = { bundle: true, platform: "node", format: "cjs", target: "node22", external: ["electron", "node-pty", "@swmansion/argent"], sourcemap: true, logLevel: "warning" };

await mkdir(join(here, "dist"), { recursive: true });
await build({ ...common, entryPoints: [join(here, "src/main/main.ts")], outfile: join(here, "dist/main.cjs") });
await build({ ...common, entryPoints: [join(here, "src/main/preload.ts")], outfile: join(here, "dist/preload.cjs") });
await build({ ...common, entryPoints: [join(here, "src/main/decoder-preload.ts")], outfile: join(here, "dist/decoder-preload.cjs") });
// Bundle the Rubik variable font into the renderer.
const require = createRequire(import.meta.url);
const fontDir = join(dirname(require.resolve("@fontsource-variable/rubik/package.json")), "files");
await mkdir(join(here, "renderer/fonts"), { recursive: true });
for (const f of ["rubik-latin-wght-normal.woff2", "rubik-latin-ext-wght-normal.woff2"]) {
  await copyFile(join(fontDir, f), join(here, "renderer/fonts", f));
}
// node-pty (AI subscription sign-in) ships its macOS spawn-helper without the executable
// bit; fix it here.
const ptyRoot = dirname(require.resolve("node-pty/package.json"));
for (const dir of await readdir(join(ptyRoot, "prebuilds")).catch(() => [])) {
  await chmod(join(ptyRoot, "prebuilds", dir, "spawn-helper"), 0o755).catch(() => {});
}
// The friend-facing room page (packages/viewer), served by the Room server from dist/viewer.
// PH_SKIP_VIEWER=1 keeps the last dist/viewer, for quick Host-only rebuilds.
const viewerPkg = join(here, "../viewer");
if (process.env.PH_SKIP_VIEWER !== "1") {
  execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", ["run", "build"], { cwd: viewerPkg, stdio: ["ignore", "ignore", "inherit"] });
  await rm(join(here, "dist/viewer"), { recursive: true, force: true });
  await cp(join(viewerPkg, "dist"), join(here, "dist/viewer"), { recursive: true });
}
console.log(`built dist/main.cjs, dist/preload.cjs${process.env.PH_SKIP_VIEWER === "1" ? "" : ", and dist/viewer"}`);
