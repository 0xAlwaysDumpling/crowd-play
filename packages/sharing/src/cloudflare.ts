/**
 * Cloudflare Tunnel provider using a Quick Tunnel (TryCloudflare), which needs no
 * Cloudflare account. cloudflared runs as a child process forwarding a random
 * https://<words>.trycloudflare.com hostname to the Room port on loopback.
 *
 * Quick Tunnels are meant for testing and have no uptime guarantee. A named tunnel
 * with the Host's own Cloudflare account and domain is a possible later addition.
 */
import {
  type AutoSetupContext,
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
import { brewInstall } from "./install.js";
import { type CommandRunner, type LongRunningProcess, localOrigin, waitForLine } from "./process.js";

const QUICK_URL = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/;

export class CloudflareTunnelProvider implements SharingProvider {
  readonly id = "cloudflare-tunnel" as const;
  readonly displayName = "Cloudflare Tunnel";
  private proc: LongRunningProcess | null = null;
  private running: { localPort: number; publicUrlBase: string } | null = null;

  constructor(
    private readonly runner: CommandRunner,
    private readonly cli = "cloudflared",
    private readonly startTimeoutMs = 60_000,
  ) {}

  /** Installs cloudflared with Homebrew. Quick Tunnels need no account. */
  async autoSetup(ctx: AutoSetupContext): Promise<AutoSetupResult> {
    if ((await this.check("installed")).passed) return { status: "done" };
    ctx.progress("Installing cloudflared…");
    if (await brewInstall(this.runner, ["cloudflared"])) {
      return (await this.check("installed")).passed ? { status: "done" } : { status: "failed", message: "cloudflared installed but did not start." };
    }
    await ctx.openUrl("https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/");
    return { status: "waiting", message: "Install cloudflared from the page that opened. Setup continues by itself." };
  }

  setupSteps(): readonly ProviderSetupStep[] {
    return [
      {
        id: "install",
        title: "Install cloudflared",
        instructions: "Install Cloudflare's cloudflared tool. With Homebrew: brew install cloudflared.",
        helpUrl: "https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/",
        verify: () => this.check("installed"),
      },
    ];
  }

  async check(name: ProviderCheckName): Promise<CheckOutcome> {
    if (name === "installed") {
      const r = await this.runner.run(this.cli, ["--version"], { timeoutMs: 15_000 });
      return r.code === 0 ? { passed: true } : { passed: false, detail: "The cloudflared command was not found" };
    }
    // Quick Tunnels need no account, so there is nothing to sign in to.
    return { passed: true, detail: "Quick Tunnels need no Cloudflare account" };
  }

  async start(plan: ExposurePlan): Promise<ProviderResult<{ readonly publicUrlBase: string }>> {
    const route = plan.routes[0];
    if (plan.routes.length !== 1 || !route || route.path !== "/") return providerFail("start-failed", "A tunnel needs exactly one Room route");
    if (this.running) {
      if (this.running.localPort === route.localPort) return providerOk({ publicUrlBase: this.running.publicUrlBase });
      await this.stop();
    }
    const proc = this.runner.start(this.cli, ["tunnel", "--no-autoupdate", "--url", localOrigin(route.localPort)], {
      env: { NO_AUTOUPDATE: "true" },
    });
    let rateLimited = false;
    const found = await waitForLine(
      proc,
      (line) => {
        if (/429 Too Many Requests|error code: 1015/.test(line)) rateLimited = true;
        // The quick-tunnel API host is not a tunnel address.
        const url = QUICK_URL.exec(line)?.[0] ?? null;
        return url && !url.startsWith("https://api.") ? url : null;
      },
      this.startTimeoutMs,
    );
    if (found === "exited" || found === "timeout") {
      proc.kill();
      if (rateLimited) return providerFail("start-failed", "rate-limited: Cloudflare is limiting new Quick Tunnels from this network");
      return providerFail("start-failed", found === "timeout" ? "cloudflared did not report a tunnel address in time" : "cloudflared exited");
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
    if (!exited) return providerFail("stop-failed", "cloudflared did not exit");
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

  correctiveAction(check: ReachabilityCheckName, detail?: string): string {
    switch (check) {
      case "installed":
        return "Install cloudflared (with Homebrew: brew install cloudflared), then run the checks again.";
      case "authenticated":
        return "Quick Tunnels need no account. Run the checks again.";
      case "tunnel-active":
        return detail?.includes("rate-limited")
          ? "Cloudflare is limiting new free tunnels from your network for a few minutes. Wait about 10 minutes and try again, or use ngrok or Tailscale Funnel."
          : "cloudflared could not open a tunnel. Check this Mac's internet connection, then start sharing again.";
      case "only-room-port-exposed":
        return "The tunnel points at something besides the Room. Stop sharing and start it again.";
      case "reachable-from-outside":
        return "New Cloudflare tunnel addresses can take up to a minute to work. Wait, then run the checks again.";
    }
  }
}
