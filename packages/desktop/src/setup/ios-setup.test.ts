import { writeFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { SetupGuide } from "@phone-harness/core";
import { IosSetup, parseDevicectlDevices, parseInstalledRunners, pickInstalledRunner } from "./ios-setup.js";
import type { LongRunningProcess, ProcessRunner, RunResult } from "./processes.js";
import { buildWdaLaunchPlan, classifyRunnerLine, planIsLoopbackOnly } from "./wda-launch.js";

const WDA = {
  projectPath: "/wda/WebDriverAgent.xcodeproj",
  derivedDataPath: "/dd",
  teamId: "ABCDE12345",
  bundleId: "com.example.wda",
  wdaPort: 8100,
  mjpegPort: 9100,
};

function deviceJson(transportType: string | null, overrides: Record<string, string> = {}) {
  return {
    result: {
      devices: [
        {
          hardwareProperties: { platform: "iOS", udid: "00008150-AAAA", marketingName: "iPhone 17 Pro Max", deviceType: "iPhone" },
          deviceProperties: { name: "Phone", osVersionNumber: "27.2.1", developerModeStatus: "enabled", ...overrides },
          connectionProperties: { pairingState: "paired", transportType },
        },
      ],
    },
  };
}

class FakeRunner implements ProcessRunner {
  devices: unknown = deviceJson("wired");
  buildResult: RunResult = { code: 0, stdout: "", stderr: "", timedOut: false };
  runnerLines: string[][] = [["ServerURLHere->http://127.0.0.1:8100<-ServerURLHere"]];
  readonly started: { cmd: string; args: readonly string[]; env: Record<string, string> }[] = [];

  async run(cmd: string, args: readonly string[]): Promise<RunResult> {
    if (cmd === "xcrun") {
      const out = args[args.indexOf("--json-output") + 1] as string;
      await writeFile(out, JSON.stringify(this.devices));
      return { code: 0, stdout: "", stderr: "", timedOut: false };
    }
    return this.buildResult;
  }

  start(cmd: string, args: readonly string[], options: { env?: Readonly<Record<string, string>> } = {}): LongRunningProcess {
    this.started.push({ cmd, args, env: { ...options.env } });
    const lines = cmd === "xcodebuild" ? this.runnerLines.shift() ?? [] : [];
    let resolveExit: (c: number | null) => void = () => {};
    const exited = new Promise<number | null>((r) => (resolveExit = r));
    return {
      onLine: (fn) => setTimeout(() => lines.forEach(fn), 0),
      exited,
      kill: () => resolveExit(0),
    };
  }
}

describe("WDA launch plan", () => {
  it("binds the runner and forwards only on loopback", () => {
    const plan = buildWdaLaunchPlan({ ...WDA, udid: "00008150-AAAA" });
    expect(planIsLoopbackOnly(plan)).toBe(true);
    expect(plan.run.env.TEST_RUNNER_USE_IP).toBe("127.0.0.1");
    expect(plan.forward.args).toEqual(["--udid", "00008150-AAAA", "--source", "127.0.0.1", "8100:8100", "9100:9100"]);
  });

  it("rejects unsafe identifiers", () => {
    expect(() => buildWdaLaunchPlan({ ...WDA, udid: "x; rm -rf /" })).toThrow();
  });

  it("classifies the runner messages seen in the spike", () => {
    expect(classifyRunnerLine("could not be launched because the Developer App Certificate is not trusted.")?.signal).toBe("untrusted-certificate");
    expect(classifyRunnerLine("Timed out while enabling automation mode.")?.signal).toBe("automation-disabled");
    expect(classifyRunnerLine("ServerURLHere->http://127.0.0.1:8100<-ServerURLHere")).toEqual({ signal: "ready", serverUrl: "http://127.0.0.1:8100" });
    expect(classifyRunnerLine("Password:")?.signal).toBe("devtools-password");
    expect(classifyRunnerLine("Password: ok")).toBeNull();
  });
});

describe("IosSetup with SetupGuide", () => {
  it("parses devicectl output and skips non-iOS devices", () => {
    const json = deviceJson("wired");
    (json.result.devices as unknown[]).push({ hardwareProperties: { platform: "macOS", udid: "mac" } });
    expect(parseDevicectlDevices(json)).toHaveLength(1);
  });

  it("walks every step to ready and starts loopback forwarding", async () => {
    const runner = new FakeRunner();
    const setup = new IosSetup({ runner, wda: WDA, probeWda: async () => true });
    const guide = new SetupGuide(setup.verifiers());
    while (guide.currentStep()) {
      const r = await guide.verifyCurrent();
      expect(r.passed).toBe(true);
    }
    expect(setup.phoneIdentity()).toEqual({ model: "iPhone 17 Pro Max", iosVersion: "27.2.1" });
    expect(runner.started.map((s) => s.cmd)).toEqual(["xcodebuild", "iproxy"]);
    expect(runner.started[0]?.env.TEST_RUNNER_USE_IP).toBe("127.0.0.1");
    await setup.stop();
  });

  it("asks for a cable when the phone is only on Wi-Fi", async () => {
    const runner = new FakeRunner();
    runner.devices = deviceJson("localNetwork");
    const guide = new SetupGuide(new IosSetup({ runner, wda: WDA }).verifiers());
    const r = await guide.verifyCurrent();
    expect(r.passed).toBe(false);
    expect(r.guidance?.correctiveAction).toMatch(/USB cable/);
  });

  it("fails developer mode when it is off", async () => {
    const runner = new FakeRunner();
    runner.devices = deviceJson("wired", { developerModeStatus: "disabled" });
    const guide = new SetupGuide(new IosSetup({ runner, wda: WDA }).verifiers());
    await guide.verifyCurrent();
    await guide.verifyCurrent();
    const r = await guide.verifyCurrent();
    expect(r).toMatchObject({ step: "developer-mode", passed: false });
  });

  it("explains the macOS developer tools password prompt", async () => {
    const runner = new FakeRunner();
    runner.runnerLines = [["Password:"]];
    const setup = new IosSetup({ runner, wda: WDA, probeWda: async () => true });
    const guide = new SetupGuide(setup.verifiers());
    for (let i = 0; i < 4; i++) await guide.verifyCurrent();
    const r = await guide.verifyCurrent();
    expect(r).toMatchObject({ step: "developer-certificate-trusted", passed: false });
    expect(r.guidance?.correctiveAction).toMatch(/DevToolsSecurity -enable/);
    await setup.stop();
  });

  it("fails certificate trust, then passes after trust, then fails automation until enabled", async () => {
    const runner = new FakeRunner();
    runner.runnerLines = [
      ["error: the Developer App Certificate is not trusted."],
      ["Timed out while enabling automation mode."],
      ["Timed out while enabling automation mode."],
      ["ServerURLHere->http://127.0.0.1:8100<-ServerURLHere"],
    ];
    const setup = new IosSetup({ runner, wda: WDA, probeWda: async () => true });
    const guide = new SetupGuide(setup.verifiers());
    for (let i = 0; i < 4; i++) await guide.verifyCurrent();
    expect(guide.currentStep()).toBe("developer-certificate-trusted");
    expect(await guide.verifyCurrent()).toMatchObject({ step: "developer-certificate-trusted", passed: false });
    expect((await guide.verifyCurrent()).passed).toBe(true);
    const auto = await guide.verifyCurrent();
    expect(auto).toMatchObject({ step: "ui-automation-enabled", passed: false });
    expect((await guide.verifyCurrent()).passed).toBe(true);
    expect(guide.isReady()).toBe(true);
    await setup.stop();
  });
});

describe("reusing a runner already on the phone", () => {
  const apps = {
    result: {
      apps: [
        { name: "Argent Runner", bundleIdentifier: "com.argent.runner.tpt272ld634.uitests.xctrunner" },
        { name: "WebDriverAgentRunner-Runner", bundleIdentifier: "com.johnny.phoneharness.pt272ld634.xctrunner" },
        { name: "WebDriverAgentRunner-Runner", bundleIdentifier: "com.johnny.phoneharness.49skk29b59.xctrunner" },
        { name: "Maps", bundleIdentifier: "com.apple.Maps" },
      ],
    },
  };

  it("lists only WebDriverAgent runners, without the .xctrunner suffix", () => {
    expect(parseInstalledRunners(apps)).toEqual(["com.johnny.phoneharness.pt272ld634", "com.johnny.phoneharness.49skk29b59"]);
    expect(parseInstalledRunners({})).toEqual([]);
  });

  it("picks one signed by a team on this Mac, the chosen team first", () => {
    const ids = parseInstalledRunners(apps);
    expect(pickInstalledRunner(ids, ["PT272LD634", "49SKK29B59"], null)).toEqual({ bundleId: "com.johnny.phoneharness.pt272ld634", teamId: "PT272LD634" });
    expect(pickInstalledRunner(ids, ["PT272LD634", "49SKK29B59"], "49SKK29B59")).toEqual({ bundleId: "com.johnny.phoneharness.49skk29b59", teamId: "49SKK29B59" });
    expect(pickInstalledRunner(ids, ["ZZZZZZZZZZ"], null)).toBeNull();
  });
});
