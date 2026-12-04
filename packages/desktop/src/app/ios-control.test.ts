import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FakeDeviceAdapter } from "@phone-harness/adapter-contract";
import { FakeReachabilityProbe } from "@phone-harness/sharing-contract";
import type { LongRunningProcess, ProcessRunner, RunResult } from "../setup/processes.js";
import { AppController } from "./controller.js";
import { sanitizeSettings } from "./stores.js";

const cli: ProcessRunner = {
  async run(): Promise<RunResult> {
    return { code: 0, stdout: "", stderr: "", timedOut: false };
  },
  start(): LongRunningProcess {
    return { onLine: () => {}, exited: new Promise(() => {}), kill: () => {} };
  },
};

let dir = "";
const controllers: AppController[] = [];
afterEach(async () => {
  for (const c of controllers.splice(0)) await c.shutdown();
  rmSync(dir, { recursive: true, force: true });
});

async function make(): Promise<AppController> {
  const c = await AppController.create({ dataDir: dir, repoRoot: dir, runner: cli, probe: new FakeReachabilityProbe(), adapter: new FakeDeviceAdapter(), roomPort: 8784 });
  controllers.push(c);
  return c;
}

describe("iPhone control choice", () => {
  it("defaults to SideTap, switches to Argent, and keeps the choice", async () => {
    dir = mkdtempSync(join(tmpdir(), "app-ios-control-"));
    const c = await make();
    expect((await c.state()).settings.iosControl).toBe("sidetap");

    await c.setIosControl("argent");
    const s = await c.state();
    expect(s.settings.iosControl).toBe("argent");
    expect(s.notices[0]?.message).toMatch(/Argent/);

    // Only setIosControl changes it: it is what swaps the adapter.
    await c.updateSettings({ iosControl: "sidetap" });
    expect((await c.state()).settings.iosControl).toBe("argent");

    await expect(c.setIosControl("adb" as never)).rejects.toThrow(/SideTap or Argent/);

    await c.shutdown();
    controllers.splice(controllers.indexOf(c), 1);
    const again = await make();
    expect((await again.state()).settings.iosControl).toBe("argent");
  });

  it("falls back to SideTap for any unknown saved value", () => {
    expect(sanitizeSettings({ iosControl: "argent" }).iosControl).toBe("argent");
    expect(sanitizeSettings({ iosControl: "wda" }).iosControl).toBe("sidetap");
    expect(sanitizeSettings({}).iosControl).toBe("sidetap");
  });
});
