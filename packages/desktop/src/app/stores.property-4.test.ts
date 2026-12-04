import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FakeDeviceAdapter } from "@phone-harness/adapter-contract";
import { ROOM_RULE_KEYS } from "@phone-harness/room-server";
import { FakeReachabilityProbe } from "@phone-harness/sharing-contract";
import type { LongRunningProcess, ProcessRunner, RunResult } from "../setup/processes.js";
import { AppController } from "./controller.js";
import { type DesktopSettings, SettingsStore, sanitizeSettings } from "./stores.js";

/**
 * Property 4 drives the real AppController (fake phone adapter, fake CLIs, temp data dir), so the
 * patch goes through `updateSettings` exactly as the Room_Rules editor sends it, then reads the
 * settings file back with a fresh SettingsStore. One controller is shared across runs to keep the
 * cost per run to one disk write and one read.
 */

/** Every CLI is "not installed", so nothing real starts. */
class NoCliHost implements ProcessRunner {
  async run(): Promise<RunResult> {
    return { code: 127, stdout: "", stderr: "not found", timedOut: false };
  }
  start(): LongRunningProcess {
    return { onLine: () => {}, exited: Promise.resolve(127), kill: () => {} };
  }
}

const ROOM_PORT = 8791;

/** A valid Room_Rules patch: any non-empty subset of the rule fields, each with a valid value. */
const rulesPatch = fc
  .record(
    {
      admissionMode: fc.constantFrom("anarchy", "turn"),
      turnDurationMs: fc.integer({ min: 5_000, max: 600_000 }),
      allowedActions: fc.uniqueArray(fc.constantFrom("tap", "swipe", "text", "agent-task")),
      proofVisibility: fc.constantFrom("full", "blurred", "result-only"),
      aiEnabled: fc.boolean(),
      screenshotPermission: fc.boolean(),
      chatMute: fc.boolean(),
    },
    { requiredKeys: [] },
  )
  .filter((p) => Object.keys(p).length > 0) as fc.Arbitrary<Partial<DesktopSettings>>;

const rulesOf = (s: DesktopSettings) => Object.fromEntries(ROOM_RULE_KEYS.map((k) => [k, s[k]]));

describe("Feature: platform-redesign, Property 4: Settings persistence round-trip", () => {
  let dir = "";
  let controller: AppController | null = null;
  const create = () =>
    AppController.create({ dataDir: dir, repoRoot: dir, runner: new NoCliHost(), adapter: new FakeDeviceAdapter(), probe: new FakeReachabilityProbe(), roomPort: ROOM_PORT });

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "prop4-"));
    controller = await create();
  });
  afterAll(async () => {
    await controller?.shutdown();
    await rm(dir, { recursive: true, force: true });
  });

  /** **Validates: Requirements 7.5** */
  it("Feature: platform-redesign, Property 4: updateSettings then reloading from disk returns the sanitized patched values", async () => {
    const c = controller!;
    await fc.assert(
      fc.asyncProperty(rulesPatch, async (patch) => {
        const before = (await c.state()).settings;
        const expected = sanitizeSettings({ ...before, ...patch }, before);
        const returned = await c.updateSettings(patch);
        expect(returned).toEqual(expected);
        // A valid patch is kept as given.
        for (const [k, v] of Object.entries(patch)) expect(returned[k as keyof DesktopSettings]).toEqual(v);
        const reloaded = await new SettingsStore(join(dir, "settings.json")).load();
        expect(reloaded).toEqual(expected);
      }),
      { numRuns: 100 },
    );
  });

  /** **Validates: Requirements 7.5** */
  it("Feature: platform-redesign, Property 4: the next controller starts with the changed rules", async () => {
    const saved = await controller!.updateSettings({ admissionMode: "turn", turnDurationMs: 45_000, allowedActions: ["tap"], proofVisibility: "blurred", aiEnabled: true, screenshotPermission: true, chatMute: true });
    await controller!.shutdown();
    controller = null;
    controller = await create();
    expect(rulesOf((await controller.state()).settings)).toEqual(rulesOf(saved));
  });
});
