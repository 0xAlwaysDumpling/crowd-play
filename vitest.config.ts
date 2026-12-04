/**
 * LANGUAGE DECISION (workspace root)
 * TypeScript is the implementation language for the Electron Desktop_App, Room server,
 * Coordinator, Policy_Engine, Sharing_Path manager, and every other new component.
 * The existing Python spike code (SideTap, WDA client, control_owner) is NOT rewritten.
 * It is wrapped by the SideTap_Adapter as a separate process boundary.
 */
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // The Host renderer's "@/..." imports (its vite.config.ts alias), for renderer page tests.
  resolve: { alias: { "@": fileURLToPath(new URL("./packages/desktop/renderer/src", import.meta.url)) } },
  test: {
    include: ["packages/*/src/**/*.test.ts", "packages/desktop/renderer/src/**/*.test.ts", "test/**/*.test.ts"],
    setupFiles: ["./vitest.setup.ts"],
    environment: "node",
  },
});
