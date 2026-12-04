/**
 * WDA runner and USB forwarding launch plans (Requirement 1.5). Every bind and
 * forward source address is loopback. Pure functions, so the rule can be checked
 * without a phone.
 */

export const LOOPBACK_ADDRESS = "127.0.0.1";

export interface WdaLaunchConfig {
  readonly udid: string;
  /** Path to WebDriverAgent.xcodeproj. */
  readonly projectPath: string;
  readonly derivedDataPath: string;
  readonly teamId: string;
  /** Bundle id prefix for the runner, e.g. com.example.phoneharness.wda. */
  readonly bundleId: string;
  readonly wdaPort: number;
  readonly mjpegPort: number;
}

export interface CommandPlan {
  readonly cmd: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
}

export interface WdaLaunchPlan {
  readonly build: CommandPlan;
  readonly run: CommandPlan;
  readonly forward: CommandPlan;
  /** Every address the plan binds or forwards from. All must be loopback. */
  readonly bindAddresses: readonly string[];
}

function assertPort(port: number, name: string): void {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`${name} must be a TCP port`);
}

const SAFE_ID = /^[A-Za-z0-9.-]+$/;

export function buildWdaLaunchPlan(c: WdaLaunchConfig): WdaLaunchPlan {
  assertPort(c.wdaPort, "wdaPort");
  assertPort(c.mjpegPort, "mjpegPort");
  if (!/^[A-Za-z0-9-]+$/.test(c.udid)) throw new Error("udid has unexpected characters");
  if (!SAFE_ID.test(c.bundleId) || !SAFE_ID.test(c.teamId)) throw new Error("bundleId or teamId has unexpected characters");
  const common = [
    "-project", c.projectPath,
    "-scheme", "WebDriverAgentRunner",
    "-destination", `id=${c.udid}`,
    "-derivedDataPath", c.derivedDataPath,
  ];
  // xcodebuild passes TEST_RUNNER_-prefixed variables into the runner with the prefix
  // removed. Setting USE_IP on the host alone does not reach the runner (spike finding).
  const runnerEnv = {
    TEST_RUNNER_USE_IP: LOOPBACK_ADDRESS,
    TEST_RUNNER_USE_PORT: String(c.wdaPort),
    TEST_RUNNER_MJPEG_SERVER_PORT: String(c.mjpegPort),
  };
  return {
    build: {
      cmd: "xcodebuild",
      args: [
        "build-for-testing", ...common,
        "-allowProvisioningUpdates",
        `DEVELOPMENT_TEAM=${c.teamId}`,
        `PRODUCT_BUNDLE_IDENTIFIER=${c.bundleId}`,
        "CODE_SIGN_STYLE=Automatic",
      ],
      env: {},
    },
    run: { cmd: "xcodebuild", args: ["test-without-building", ...common], env: runnerEnv },
    forward: {
      cmd: "iproxy",
      args: [
        "--udid", c.udid,
        "--source", LOOPBACK_ADDRESS,
        `${c.wdaPort}:${c.wdaPort}`,
        `${c.mjpegPort}:${c.mjpegPort}`,
      ],
      env: {},
    },
    bindAddresses: [runnerEnv.TEST_RUNNER_USE_IP, LOOPBACK_ADDRESS],
  };
}

/**
 * A specific corrective action for a failed signing build, from xcodebuild's own
 * error lines. Null when no known signing error is present.
 */
export function signingFailureAction(output: string, teamId: string, bundleId: string): string | null {
  if (/No Account for Team/i.test(output)) {
    return `Xcode has no working sign-in for team ${teamId}. Pick a team from the list, or open Xcode > Settings > Accounts and check that the account for this team does not ask you to sign in again.`;
  }
  if (/has no devices from which to generate a provisioning profile|device .* is not registered/i.test(output)) {
    return "Apple does not know this iPhone yet for this team. Keep it plugged in and unlocked, then try again so Xcode can register it.";
  }
  if (/maximum number of apps for free development profiles|limit on the number of App IDs/i.test(output)) {
    return `A free team can only create a few new bundle IDs per week. Use a bundle ID this team signed before, or wait and try again.`;
  }
  if (/No profiles for|Failed Registering Bundle Identifier|is not available\. Please enter a different string/i.test(output)) {
    return `Xcode could not make a provisioning profile for ${bundleId}. Try a different bundle ID (it must be unique across all Apple apps), then try again.`;
  }
  if (/No signing certificate/i.test(output)) {
    return `This Mac has no signing certificate for team ${teamId}. In Xcode > Settings > Accounts, select the account, press Manage Certificates, then + and Apple Development.`;
  }
  if (/requires a development team/i.test(output)) return "Pick a signing team above and press Save.";
  return null;
}

export function isLoopbackAddress(addr: string): boolean {
  return addr === "127.0.0.1" || addr === "::1" || addr === "localhost";
}

/** True when every bind and forward source in the plan is loopback. */
export function planIsLoopbackOnly(plan: WdaLaunchPlan): boolean {
  const sourceIdx = plan.forward.args.indexOf("--source");
  const source = sourceIdx >= 0 ? plan.forward.args[sourceIdx + 1] : undefined;
  return (
    source !== undefined &&
    isLoopbackAddress(source) &&
    plan.run.env.TEST_RUNNER_USE_IP !== undefined &&
    isLoopbackAddress(plan.run.env.TEST_RUNNER_USE_IP) &&
    plan.bindAddresses.every(isLoopbackAddress)
  );
}

export type RunnerSignal = "untrusted-certificate" | "automation-disabled" | "ready" | "signing-failed" | "devtools-password";

export interface RunnerLine {
  readonly signal: RunnerSignal;
  /** For "ready": the URL WDA reported it is serving on. */
  readonly serverUrl?: string;
}

/** Classifies one line of xcodebuild runner output, using strings seen in the spike logs. */
export function classifyRunnerLine(line: string): RunnerLine | null {
  if (/Developer App Certificate is not trusted|profile has not been explicitly trusted/i.test(line)) {
    return { signal: "untrusted-certificate" };
  }
  if (/Timed out while enabling automation mode/i.test(line)) return { signal: "automation-disabled" };
  // With macOS developer tools access off, xcodebuild stops at a password prompt.
  if (/^\s*Password:\s*$/.test(line)) return { signal: "devtools-password" };
  const ready = /ServerURLHere->(\S+?)<-ServerURLHere/.exec(line);
  if (ready?.[1]) return { signal: "ready", serverUrl: ready[1] };
  if (/No Account for Team|No profiles for|requires a development team|No signing certificate/i.test(line)) {
    return { signal: "signing-failed" };
  }
  return null;
}
