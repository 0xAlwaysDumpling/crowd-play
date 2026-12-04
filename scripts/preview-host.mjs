// Builds a browser preview of the Host window with fake state, no phone needed.
//   node scripts/preview-host.mjs   then open the printed file:// URL.
// Scenes: ?s=platform | signing | connect | sharing | start | live   (&theme=light|dark)
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const renderer = join(root, "packages/desktop/renderer");
const out = join(root, "packages/desktop/dist/preview");
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
for (const f of ["style.css", "theme.js", "app.js"]) await cp(join(renderer, f), join(out, f));
await cp(join(renderer, "fonts"), join(out, "fonts"), { recursive: true }).catch(() => console.warn("fonts missing: run the desktop build once"));
await cp(join(root, "packages/desktop/preview/mock.js"), join(out, "mock.js"));
const html = (await readFile(join(renderer, "index.html"), "utf8")).replace('<script src="app.js"></script>', '<script src="mock.js"></script><script src="app.js"></script>');
await writeFile(join(out, "index.html"), html);
console.log(pathToFileURL(join(out, "index.html")).href + "?s=live&theme=dark");
