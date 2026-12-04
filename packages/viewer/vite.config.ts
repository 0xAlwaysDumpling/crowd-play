// The friend-facing Viewer page. `vite build` writes static files that the Room
// server serves under /r/<token>; asset URLs are relative so they resolve under the
// room path. In dev, open http://localhost:5173/r/<token> while the app has a room
// running; room API calls are proxied to the Room server. Without a room, open
// http://localhost:5173/?demo=1 for a preview fed by sample data (see src/room/demo.ts).
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const roomPort = Number(process.env.PHONE_HARNESS_ROOM_PORT ?? 8780);

export default defineConfig({
  base: "./",
  plugins: [react(), tailwindcss()],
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
