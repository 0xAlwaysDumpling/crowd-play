/**
 * Real setup verifiers for an iPhone on macOS (Requirements 1.1 to 1.5).
 * They read device state with `xcrun devicectl`, sign and build WDA with xcodebuild,
 * then launch the runner and USB forwarding bound to loopback only.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PhoneIdentity, SetupVerifiers, StepVerification } from "@phone-harness/core";
import type { LongRunningProcess, ProcessRunner } from "./processes.js";
import {
  type RunnerSignal,
  type WdaLaunchConfig,
  type WdaLaunchPlan,
  buildWdaLaunchPlan,
  classifyRunnerLine,
  signingFailureAction,
  planIsLoopbackOnly,
} from "./wda-launch.js";

export interface DevicectlDevice {
  readonly udid: string;
  readonly name: string;
  readonly model: string;
  readonly iosVersion: string;
  readonly deviceType: string;
  readonly transportType: string | null;
  readonly pairingState: string | null;
  readonly developerModeStatus: string | null;
}

/** Parses `devicectl list devices --json-output` (shape checked on macOS 26 / Xcode 26). */
export function parseDevicectlDevices(json: unknown): DevicectlDevice[] {
  const devices = (json as { result?: { devices?: unknown[] } })?.result?.devices;
  if (!Array.isArray(devices)) return [];
  const out: DevicectlDevice[] = [];
  for (const d of devices as Record<string, Record<string, unknown> | undefined>[]) {
    const hw = d.hardwareProperties ?? {};
    const dp = d.deviceProperties ?? {};
    const cp = d.connectionProperties ?? {};
    if (hw.platform !== "iOS" || typeof hw.udid !== "string") continue;
    const str = (v: unknown) => (typeof v === "string" ? v : null);
    out.push({
      udid: hw.udid,
      name: str(dp.name) ?? "iPhone",
      model: str(hw.marketingName) ?? str(hw.productType) ?? "iPhone",
      iosVersion: str(dp.osVersionNumber) ?? "unknown",
      deviceType: str(hw.deviceType) ?? "unknown",
      transportType: str(cp.transportType),
      pairingState: str(cp.pairingState),
      developerModeStatus: str(dp.developerModeStatus),
    });
  }
  return out;
}

/** The WebDriverAgent runners on a phone, from `devicectl device info apps --json-output`: their base bundle ids. */
export function parseInstalledRunners(json: unknown): string[] {
  const apps = (json as { result?: { apps?: unknown[] } })?.result?.apps;
  if (!Array.isArray(apps)) return [];
  const out: string[] = [];
  for (const a of apps as { bundleIdentifier?: unknown; name?: unknown }[]) {
    const id = typeof a.bundleIdentifier === "string" ? a.bundleIdentifier : "";
    if (a.name === "WebDriverAgentRunner-Runner" && id.endsWith(".xctrunner")) out.push(id.slice(0, -".xctrunner".length));
  }
  return out;
}

/**
 * The installed runner to reuse, so setup signs over it instead of adding another copy:
 * one whose last part is a signing team on this Mac (Apple ties the bundle id to the
 * team that registered it). The chosen team, when there is one, wins.
 */
export function pickInstalledRunner(bundleIds: readonly string[], teamIds: readonly string[], preferredTeam: string | null): { bundleId: string; teamId: string } | null {
  const teams = preferredTeam ? [preferredTeam, ...teamIds.filter((t) => t !== preferredTeam)] : [...teamIds];
  for (const team of teams) {
    const bundleId = bundleIds.find((b) => b.toLowerCase().endsWith(`.${team.toLowerCase()}`));
    if (bundleId) return { bundleId, teamId: team };
  }
  return null;
}

export interface IosSetupOptions {
  readonly runner: ProcessRunner;
  /** Everything for the WDA plan except the device, which setup discovers. */
  readonly wda: Omit<WdaLaunchConfig, "udid">;
  /** Pin a device; otherwise the single wired iPhone is used. */
  readonly udid?: string;
  readonly buildTimeoutMs?: number;
  readonly runnerTimeoutMs?: number;
  /** Loopback WDA status probe. Injected for tests. */
  readonly probeWda?: (port: number) => Promise<boolean>;
}

const pass: StepVerification = { passed: true };
const failWith = (correctiveAction?: string): StepVerification =>
  correctiveAction === undefined ? { passed: false } : { passed: false, correctiveAction };

async function defaultProbe(port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/status`, { signal: AbortSignal.timeout(5000) });
    return res.ok;
  } catch {
    return false;
  }
}

const DEVTOOLS_ACTION =
  "This Mac asked for your password to let developer tools control the iPhone. Open Terminal, run: sudo DevToolsSecurity -enable  then enter your Mac password and try again.";

export class IosSetup {
  private device: DevicectlDevice | null = null;
  private runnerProc: LongRunningProcess | null = null;
  private forwardProc: LongRunningProcess | null = null;
  private lastSignal: RunnerSignal | "exited" | null = null;
  private readonly probe: (port: number) => Promise<boolean>;

  constructor(private readonly options: IosSetupOptions) {
    this.probe = options.probeWda ?? defaultProbe;
  }

  phoneIdentity(): PhoneIdentity | null {
    return this.device ? { model: this.device.model, iosVersion: this.device.iosVersion } : null;
  }

  selectedUdid(): string | null {
    return this.device?.udid ?? null;
  }

  verifiers(): SetupVerifiers {
    return {
      "usb-connected": () => this.verifyUsb(),
      "mac-trusted": () => this.verifyDevice((d) => d.pairingState === "paired"),
      "developer-mode": () => this.verifyDevice((d) => d.developerModeStatus === "enabled"),
      "wda-signed": () => this.verifySigned(),
      "developer-certificate-trusted": () => this.verifyCertificateTrusted(),
      "ui-automation-enabled": () => this.verifyAutomation(),
    };
  }

  /** For the Recovery manager: is the selected iPhone still on the cable? Null if unknown. */
  async isConnected(): Promise<boolean | null> {
    if (!this.device) return null;
    const devices = await this.listDevices();
    if (!devices) return null;
    const d = devices.find((x) => x.udid === this.device?.udid);
    return !!d && d.transportType === "wired";
  }

  /** Base bundle ids of the WebDriverAgent runners on the connected iPhone; empty if none or unknown. */
  async installedRunners(): Promise<string[]> {
    const devices = await this.listDevices();
    const phones = (devices ?? []).filter((d) => (this.options.udid ? d.udid === this.options.udid : d.deviceType === "iPhone") && d.pairingState === "paired" && d.transportType !== null);
    const phone = phones.find((d) => d.transportType === "wired") ?? (phones.length === 1 ? phones[0] : undefined);
    if (!phone) return [];
    const dir = await mkdtemp(join(tmpdir(), "devicectl-"));
    const file = join(dir, "apps.json");
    try {
      const r = await this.options.runner.run("xcrun", ["devicectl", "device", "info", "apps", "--device", phone.udid, "--json-output", file], { timeoutMs: 60_000 });
      if (r.code !== 0) return [];
      return parseInstalledRunners(JSON.parse(await readFile(file, "utf8")));
    } catch {
      return [];
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /** True when setup started the runner and it reported ready. */
  runnerStarted(): boolean {
    return this.runnerProc !== null && this.lastSignal === "ready";
  }

  /** Restarts the runner and forwarding, e.g. after it stopped. */
  async restartRunner(): Promise<boolean> {
    if (!this.device) return false;
    this.lastSignal = null;
    return (await this.launchRunner()) === "ready";
  }

  /** Stops the runner and forwarding started by setup. */
  async stop(): Promise<void> {
    for (const p of [this.runnerProc, this.forwardProc]) p?.kill();
    await Promise.all([this.runnerProc?.exited, this.forwardProc?.exited]);
    this.runnerProc = this.forwardProc = null;
  }

  // ---- steps ---------------------------------------------------------------

  private async listDevices(): Promise<DevicectlDevice[] | null> {
    const dir = await mkdtemp(join(tmpdir(), "devicectl-"));
    const file = join(dir, "devices.json");
    try {
      const r = await this.options.runner.run("xcrun", ["devicectl", "list", "devices", "--json-output", file], {
        timeoutMs: 60_000,
      });
      if (r.code !== 0) return null;
      return parseDevicectlDevices(JSON.parse(await readFile(file, "utf8")));
    } catch {
      return null;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  private async verifyUsb(): Promise<StepVerification> {
    const devices = await this.listDevices();
    if (!devices) return failWith("Xcode's device tools did not answer. Open Xcode once so it can finish installing, then try again.");
    const candidates = this.options.udid ? devices.filter((d) => d.udid === this.options.udid) : devices.filter((d) => d.deviceType === "iPhone");
    const wired = candidates.filter((d) => d.transportType === "wired");
    if (wired.length === 1 && wired[0]) {
      this.device = wired[0];
      return pass;
    }
    if (wired.length > 1) return failWith("More than one iPhone is plugged in. Unplug the ones you are not sharing.");
    if (candidates.some((d) => d.transportType === "localNetwork")) {
      return failWith("Your iPhone is only connected over Wi-Fi. Plug it into this Mac with a USB cable.");
    }
    return failWith();
  }

  /** Re-reads the selected device so each step sees current state. */
  private async verifyDevice(check: (d: DevicectlDevice) => boolean): Promise<StepVerification> {
    if (!this.device) return failWith("Go back and connect the iPhone by USB first.");
    const devices = await this.listDevices();
    const current = devices?.find((d) => d.udid === this.device?.udid);
    if (!current) return failWith("The iPhone is no longer connected. Plug it back in and unlock it.");
    this.device = current;
    return check(current) ? pass : failWith();
  }

  private plan(): WdaLaunchPlan {
    if (!this.device) throw new Error("no device selected");
    const plan = buildWdaLaunchPlan({ ...this.options.wda, udid: this.device.udid });
    if (!planIsLoopbackOnly(plan)) throw new Error("WDA launch plan is not loopback-only");
    return plan;
  }

  private async verifySigned(): Promise<StepVerification> {
    if (!this.device) return failWith("Go back and connect the iPhone by USB first.");
    const { build } = this.plan();
    const r = await this.options.runner.run(build.cmd, build.args, {
      env: build.env,
      timeoutMs: this.options.buildTimeoutMs ?? 15 * 60_000,
    });
    if (r.code === 0) return pass;
    if (r.timedOut) return failWith("Signing took too long. Keep the iPhone connected and unlocked, then try again.");
    const output = `${r.stdout}\n${r.stderr}`;
    const specific = signingFailureAction(output, this.options.wda.teamId, this.options.wda.bundleId);
    if (specific) return failWith(specific);
    const signing = output.split("\n").some((l) => classifyRunnerLine(l)?.signal === "signing-failed");
    return signing ? failWith() : failWith("The runner could not be built. Make sure Xcode is installed and up to date, then try again.");
  }

  /** Starts the runner and forwarding if needed and waits for a decisive signal. */
  private async launchRunner(): Promise<RunnerSignal | "exited" | "timeout"> {
    if (this.runnerProc && this.lastSignal === "ready") return "ready";
    await this.stop();
    const plan = this.plan();
    this.lastSignal = null;
    const runner = this.options.runner.start(plan.run.cmd, plan.run.args, { env: plan.run.env });
    this.runnerProc = runner;
    const outcome = new Promise<RunnerSignal | "exited">((resolve) => {
      runner.onLine((line) => {
        const c = classifyRunnerLine(line);
        if (c && c.signal !== "signing-failed") resolve(c.signal);
      });
      void runner.exited.then(() => resolve("exited"));
    });
    const timeout = new Promise<"timeout">((resolve) => {
      setTimeout(() => resolve("timeout"), this.options.runnerTimeoutMs ?? 180_000).unref?.();
    });
    const result = await Promise.race([outcome, timeout]);
    this.lastSignal = result === "timeout" ? null : result;
    if (result === "ready") {
      this.forwardProc = this.options.runner.start(plan.forward.cmd, plan.forward.args, { env: plan.forward.env });
    } else {
      await this.stop();
    }
    return result;
  }

  private async verifyCertificateTrusted(): Promise<StepVerification> {
    if (!this.device) return failWith("Go back and connect the iPhone by USB first.");
    const r = await this.launchRunner();
    if (r === "devtools-password") return failWith(DEVTOOLS_ACTION);
    // Getting as far as the automation check proves iOS accepted the certificate.
    if (r === "ready" || r === "automation-disabled") return pass;
    if (r === "untrusted-certificate") return failWith();
    return failWith("The runner did not start. Keep the iPhone unlocked and connected, then try again.");
  }

  private async verifyAutomation(): Promise<StepVerification> {
    if (!this.device) return failWith("Go back and connect the iPhone by USB first.");
    const r = await this.launchRunner();
    if (r === "devtools-password") return failWith(DEVTOOLS_ACTION);
    if (r === "automation-disabled") return failWith();
    if (r === "untrusted-certificate") return failWith("iOS no longer trusts the developer certificate. Trust it again in Settings > General > VPN & Device Management.");
    if (r !== "ready") return failWith("The runner did not start. Keep the iPhone unlocked and connected, then try again.");
    // Wait briefly for iproxy, then confirm WDA answers on loopback.
    for (let i = 0; i < 10; i++) {
      if (await this.probe(this.options.wda.wdaPort)) return pass;
      await new Promise((r2) => setTimeout(r2, 500));
    }
    return failWith("The runner started but this Mac cannot reach it. Install libusbmuxd (it provides iproxy), then try again.");
  }
}
