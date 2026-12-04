/**
 * localhost.run provider: a free tunnel over the ssh client built into macOS, with no
 * account and nothing to install. `ssh -R 80:127.0.0.1:<port> nokey@localhost.run`
 * prints a random https://<id>.lhr.life address that forwards to the Room port.
 *
 * Unlike Cloudflare Quick Tunnels it passes streamed responses through as they are
 * written (tested: events, chat, and the phone's screen arrive live). The free address
 * rotates now and then; a rotation ends the link and the room must be shared again.
 */
import {

  type AutoSetupResult,
  type CheckOutcome,
  type ExposurePlan,
  type ProviderCheckName,
  type ProviderResult,
  type ProviderSetupStep,
  type ProviderStatus,
  type ReachabilityCheckName,
  type SharingProvider,
  providerFail,
  providerOk,
} from "@phone-harness/sharing-contract";
import { type CommandRunner, type LongRunningProcess, waitForLine } from "./process.js";

const TUNNEL_URL = /https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.lhr\.life/;

export class LocalhostRunProvider implements SharingProvider {
  readonly id = "localhost-run" as const;
  readonly displayName = "localhost.run";
  private proc: LongRunningProcess | null = null;
  private running: { localPort: number; publicUrlBase: string } | null = null;

  constructor(
    private readonly runner: CommandRunner,
    private readonly cli = "ssh",
    private readonly startTimeoutMs = 45_000,
  ) {}

  async autoSetup(): Promise<AutoSetupResult> {
    return (await this.check("installed")).passed
      ? { status: "done" }
      : { status: "failed", message: "This Mac's ssh command is missing. It is part of macOS; reinstalling the command line tools restores it." };
  }

  setupSteps(): readonly ProviderSetupStep[] {
    return [
      {
        id: "ssh",
        title: "Nothing to install",
        instructions: "localhost.run uses the ssh command built into macOS. No account is needed.",
        helpUrl: "https://localhost.run/docs/",
        verify: () => this.check("installed"),
      },
    ];
  }

  async check(name: ProviderCheckName): Promise<CheckOutcome> {
    if (name === "installed") {
      const r = await this.runner.run(this.cli, ["-V"], { timeoutMs: 15_000 });
      return r.code === 0 ? { passed: true } : { passed: false, detail: "The ssh command was not found" };
    }
    return { passed: true, detail: "localhost.run needs no account" };
  }

  async start(plan: ExposurePlan): Promise<ProviderResult<{ readonly publicUrlBase: string }>> {
    const route = plan.routes[0];
    if (plan.routes.length !== 1 || !route || route.path !== "/") return providerFail("start-failed", "A tunnel needs exactly one Room route");
    if (this.running) {
      if (this.running.localPort === route.localPort) return providerOk({ publicUrlBase: this.running.publicUrlBase });
      await this.stop();
    }
    const proc = this.runner.start(this.cli, [
      "-o", "StrictHostKeyChecking=accept-new",
      "-o", "ServerAliveInterval=30",
      "-o", "ExitOnForwardFailure=yes",
      "-o", "BatchMode=yes",
      "-T",
      "-R", `80:127.0.0.1:${route.localPort}`,
      "nokey@localhost.run",
    ]);
    const found = await waitForLine(proc, (line) => TUNNEL_URL.exec(line)?.[0] ?? null, this.startTimeoutMs);
    if (found === "exited" || found === "timeout") {
      proc.kill();
      return providerFail("start-failed", found === "timeout" ? "localhost.run did not report a tunnel address in time" : "the ssh tunnel to localhost.run closed");
    }
    this.proc = proc;
    this.running = { localPort: route.localPort, publicUrlBase: found };
    void proc.exited.then(() => {
      if (this.proc === proc) {
        this.proc = null;
        this.running = null;
      }
    });
    return providerOk({ publicUrlBase: found });
  }

  async stop(): Promise<ProviderResult<void>> {
    const proc = this.proc;
    if (!proc) return providerOk(undefined);
    proc.kill();
    const exited = await Promise.race([proc.exited.then(() => true), new Promise<false>((r) => setTimeout(() => r(false), 10_000))]);
    if (!exited) return providerFail("stop-failed", "the ssh tunnel did not exit");
    this.proc = null;
    this.running = null;
    return providerOk(undefined);
  }

  async status(): Promise<ProviderResult<ProviderStatus>> {
    const r = this.running;
    return providerOk({
      active: r !== null,
      exposedRoutes: r ? [{ localPort: r.localPort, path: "/" }] : [],
      publicUrlBase: r?.publicUrlBase ?? null,
    });
  }

  correctiveAction(check: ReachabilityCheckName): string {
    switch (check) {
      case "installed":
        return "This Mac's ssh command is missing. It is part of macOS; reinstall the command line tools, then run the checks again.";
      case "authenticated":
        return "localhost.run needs no account. Run the checks again.";
      case "tunnel-active":
        return "Could not open a localhost.run tunnel. Check this Mac's internet connection (outgoing ssh, port 22, must be allowed), then run the checks again.";
      case "only-room-port-exposed":
        return "The tunnel points at something besides the Room. Stop sharing and start it again.";
      case "reachable-from-outside":
        return "The localhost.run address did not answer yet. Wait a moment, then run the checks again.";
    }
  }
}
