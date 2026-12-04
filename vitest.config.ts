/**
 * LANGUAGE DECISION (workspace root)
 * TypeScript is the implementation language for the Electron Desktop_App, Room server,
 * Coordinator, Policy_Engine, Sharing_Path manager, and every other new component.
 * The existing Python spike code (SideTap, WDA client, control_owner) is NOT rewritten.
 * It is wrapped by the SideTap_Adapter as a separate process boundary.
 */
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/src/**/*.test.ts", "test/**/*.test.ts"],
    setupFiles: ["./vitest.setup.ts"],
    environment: "node",
  },
});
