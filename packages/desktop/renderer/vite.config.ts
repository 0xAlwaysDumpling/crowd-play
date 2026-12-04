// The Host renderer (the Electron window). `vite build` writes index.html, one script and
// one stylesheet into packages/desktop/dist/renderer, loaded from disk by main.ts. The
// window's CSP is script-src 'self' / style-src 'self', so the output must contain no
// inline script and no inline style: assets are never inlined, there is no modulepreload
// polyfill, and theme.js (the pre-paint theme script) is copied as an external file.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { type Plugin, defineConfig } from "vite";

const themeScript = new URL("./theme.js", import.meta.url);

/** Emits renderer/theme.js unchanged as dist/renderer/theme.js, next to index.html. */
function copyThemeScript(): Plugin {
  return {
    name: "phone-harness:theme-script",
    apply: "build",
    async generateBundle() {
      this.emitFile({ type: "asset", fileName: "theme.js", source: await readFile(themeScript, "utf8") });
    },
  };
}

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  // Relative asset URLs so index.html works when loaded as a file:// URL.
  base: "./",
  publicDir: false,
  plugins: [react(), tailwindcss(), copyThemeScript()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  build: {
    outDir: fileURLToPath(new URL("../dist/renderer", import.meta.url)),
    emptyOutDir: true,
    assetsDir: "assets",
    modulePreload: { polyfill: false },
    assetsInlineLimit: 0,
    // One JS chunk and one CSS file.
    cssCodeSplit: false,
    rolldownOptions: { output: { codeSplitting: false } },
  },
});
