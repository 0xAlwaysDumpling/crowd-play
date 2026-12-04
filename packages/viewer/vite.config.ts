// The friend-facing Viewer page. `vite build` writes static files that the Room
// server serves under /r/<token>; asset URLs are relative so they resolve under the
// room path. In dev, open http://localhost:5173/r/<token> while the app has a room
// running; room API calls are proxied to the Room server. Without a room, open
// http://localhost:5173/?demo=1 for a preview fed by sample data (see src/room/demo.ts).
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const roomPort = Number(process.env.PHONE_HARNESS_ROOM_PORT ?? 8780);

/** Ships the emoji picker's data with the page, so the Room server can serve it (CSP: no CDN). */
function emojiData(): Plugin {
  const require = createRequire(import.meta.url);
  return {
    name: "emoji-data",
    apply: "build",
    generateBundle() {
      for (const f of ["data.json", "messages.json"]) {
        this.emitFile({ type: "asset", fileName: `emoji/en/${f}`, source: readFileSync(require.resolve(`emojibase-data/en/${f}`)) });
      }
    },
  };
}

export default defineConfig({
  base: "./",
  plugins: [react(), tailwindcss(), emojiData()],
  // The @ alias the shadcn CLI expects (see components.json); mirrored in tsconfig paths.
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    assetsDir: "assets",
    // One script and one stylesheet; no inline scripts, so the page works under
    // a CSP of script-src 'self'.
    modulePreload: { polyfill: false },
    assetsInlineLimit: 0,
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "^/r/[A-Za-z0-9_-]+/(join|events|stream|action|refresh|chat|shot-saved|lobby)": { target: `http://127.0.0.1:${roomPort}`, changeOrigin: false },
    },
  },
});
