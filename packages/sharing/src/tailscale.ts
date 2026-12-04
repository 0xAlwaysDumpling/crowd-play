/**
 * Tailscale Funnel provider (Requirement 4.1). Uses the Host's own Tailscale sign-in;
 * this app stores no Tailscale secret. Funnel serves https://<machine>.<tailnet>.ts.net/
 * on port 443 and proxies to the Room port on loopback.
 */
import {
  type AutoSetupContext,
  type AutoSetupResult,
  type CheckOutcome,
  type ExposedRoute,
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
import { waitForSetupUrl } from "./install.js";
import { type CommandRunner, type LongRunningProcess, localOrigin, portOf } from "./process.js";

const FUNNEL_CAP = "https://tailscale.com/cap/funnel-ports";

interface TsStatus {
  readonly running: boolean;
  readonly dnsName: string | null;
  readonly funnelAllowed: boolean;
}

export function parseTailscaleStatus(json: unknown): TsStatus {
  const d = json as { BackendState?: unknown; Self?: { DNSName?: unknown; CapMap?: Record<string, unknown> } };
  const dns = typeof d?.Self?.DNSName === "string" ? d.Self.DNSName.replace(/\.$/, "") : null;
  const caps = Object.keys(d?.Self?.CapMap ?? {});
  return {
    running: d?.BackendState === "Running",
    dnsName: dns || null,
    funnelAllowed: caps.some((k) => k.startsWith(FUNNEL_CAP)),
  };
}

/**
 * Routes publicly exposed by Funnel, from `tailscale funnel status --json`.
 * Only hosts with AllowFunnel are public; tailnet-only Serve entries are not counted.
 */
export function parseFunnelRoutes(json: unknown): { routes: ExposedRoute[]; uses443: boolean } {
  const d = json as {
    Web?: Record<string, { Handlers?: Record<string, { Proxy?: unknown }> }>;
    AllowFunnel?: Record<string, unknown>;
    TCP?: Record<string, unknown>;
  };
  const routes: ExposedRoute[] = [];
  const allow = d?.AllowFunnel ?? {};
  for (const [hostPort, web] of Object.entries(d?.Web ?? {})) {
    if (allow[hostPort] !== true) continue;
    for (const [path, handler] of Object.entries(web?.Handlers ?? {})) {
      const port = typeof handler?.Proxy === "string" ? portOf(handler.Proxy) : null;
      // A non-proxy handler (files, text) or a non-loopback proxy still counts as exposed.
      routes.push({ localPort: port ?? -1, path });
    }
  }
  const uses443 = Object.keys(d?.TCP ?? {}).includes("443") || Object.keys(d?.Web ?? {}).some((k) => k.endsWith(":443"));
  return { routes, uses443 };
}

export class TailscaleFunnelProvider implements SharingProvider {
  readonly id = "tailscale-funnel" as const;
  readonly displayName = "Tailscale Funnel";
  private ownsFunnel = false;
  private pending: LongRunningProcess | null = null;

  constructor(
    private readonly runner: CommandRunner,
    private readonly cli = "tailscale",
    /** Room port, used only to trigger Tailscale's own "enable Funnel" page during setup. */
    private readonly roomPort = 8780,
  ) {}

  /**
   * Install: opens Tailscale's download page (the Mac app needs an administrator
   * password, so it is not installed silently). Sign-in: runs `tailscale up` and opens
   * the sign-in page it prints. Funnel: asks Tailscale to start Funnel, which prints
   * the tailnet's consent page when Funnel is not yet allowed, opens it, and turns
   * the temporary Funnel off again once allowed.
   */
  async autoSetup(ctx: AutoSetupContext): Promise<AutoSetupResult> {
    if (!(await this.check("installed")).passed) {
      await ctx.openUrl("https://tailscale.com/download/mac");
      return { status: "waiting", message: "Install Tailscale from the page that opened, then open it once. Setup continues by itself." };
    }
    let s = await this.readStatus();
    if (!s?.running || !s.dnsName) {
      ctx.progress("Opening Tailscale sign-in…");
      const url = await this.runForUrl(["up"]);
      if (url) await ctx.openUrl(url);
      else await this.runner.run("open", ["-a", "Tailscale"], { timeoutMs: 15_000 });
      return { status: "waiting", message: url ? "Sign in to Tailscale in the page that opened." : "Sign in from the Tailscale icon in the menu bar." };
    }
    if (!s.funnelAllowed) {
      const current = await this.readFunnel();
      if (current?.uses443) {
        return { status: "failed", message: "Port 443 on this Mac's Tailscale address is already used by another Serve or Funnel. Turn it off first, or pick another provider." };
      }
      ctx.progress("Asking Tailscale to allow Funnel…");
      const url = await this.runForUrl(["funnel", "--bg", "--https=443", localOrigin(this.roomPort)]);
      if (url) {
        await ctx.openUrl(url);
        return { status: "waiting", message: "Approve Funnel for this Mac in the Tailscale page that opened." };
      }
      s = await this.readStatus();
      if (!s?.funnelAllowed) {
        await ctx.openUrl("https://tailscale.com/kb/1223/funnel");
        return { status: "waiting", message: "Allow Funnel for this Mac in the Tailscale admin console." };
      }
    }
    await this.clearSetupFunnel();
    return { status: "done" };
  }

  /** Turns off a Funnel left by the setup consent flow. Never touches the Host's own config. */
  private async clearSetupFunnel(): Promise<void> {
    this.pending?.kill();
    this.pending = null;
    const f = await this.readFunnel();
    const ours = f?.routes.length === 1 && f.routes[0]?.localPort === this.roomPort && f.routes[0]?.path === "/";
    if (ours && !this.ownsFunnel) await this.runner.run(this.cli, ["funnel", "--https=443", "off"], { timeoutMs: 30_000 });
  }

  /** Starts a CLI command that may print a sign-in or consent URL, and returns that URL. */
  private async runForUrl(args: readonly string[]): Promise<string | null> {
    this.pending?.kill();
    const proc = this.runner.start(this.cli, args);
    this.pending = proc;
    const url = await waitForSetupUrl(proc, 20_000);
    // Leave the command running while the Host approves; it finishes by itself.
    setTimeout(() => {
      if (this.pending === proc) {
        proc.kill();
        this.pending = null;
      }
    }, 10 * 60_000).unref?.();
    return url;
  }

  setupSteps(): readonly ProviderSetupStep[] {
    return [
      {
        id: "install",
        title: "Install Tailscale",
        instructions: "Install the Tailscale app for macOS and open it once.",
        helpUrl: "https://tailscale.com/download/mac",
        verify: () => this.check("installed"),
      },
      {
        id: "sign-in",
        title: "Sign in to Tailscale",
        instructions: "Open Tailscale from the menu bar and sign in.",
        verify: () => this.check("authenticated"),
      },
      {
        id: "enable-funnel",
        title: "Allow Funnel for this Mac",
        instructions:
          "In the Tailscale admin console, turn on HTTPS certificates and add the Funnel attribute for this Mac in the access controls.",
        helpUrl: "https://tailscale.com/kb/1223/funnel",
        verify: async () => {
          const s = await this.readStatus();
          if (!s?.funnelAllowed) return { passed: false, detail: "Funnel is not allowed for this Mac" };
          await this.clearSetupFunnel();
          return { passed: true };
        },
      },
    ];
  }

  async check(name: ProviderCheckName): Promise<CheckOutcome> {
    if (name === "installed") {
      const r = await this.runner.run(this.cli, ["version"], { timeoutMs: 15_000 });
      return r.code === 0 ? { passed: true } : { passed: false, detail: "The tailscale command was not found" };
    }
    const s = await this.readStatus();
    if (!s) return { passed: false, detail: "Tailscale did not report its status" };
    if (!s.running || !s.dnsName) return { passed: false, detail: "Tailscale is not signed in and connected" };
    return { passed: true };
  }

  async start(plan: ExposurePlan): Promise<ProviderResult<{ readonly publicUrlBase: string }>> {
    const route = plan.routes[0];
    if (plan.routes.length !== 1 || !route || route.path !== "/") return providerFail("start-failed", "Funnel needs exactly one Room route");
    const s = await this.readStatus();
    if (!s) return providerFail("status-unavailable");
    if (!s.running || !s.dnsName) return providerFail("not-authenticated");
    if (!s.funnelAllowed) return providerFail("start-failed", "Funnel is not allowed for this Mac");
    const current = await this.readFunnel();
    if (!current) return providerFail("status-unavailable");
    if (current.uses443 && !this.ownsFunnel) {
      // Never overwrite a Serve or Funnel config the Host set up themselves.
      return providerFail("start-failed", "Port 443 on this Mac's Tailscale address is already in use by another Serve or Funnel");
    }
    const r = await this.runner.run(this.cli, ["funnel", "--bg", "--https=443", localOrigin(route.localPort)], {
      timeoutMs: 60_000,
    });
    if (r.code !== 0) return providerFail("start-failed", "Tailscale could not start Funnel");
    this.ownsFunnel = true;
    return providerOk({ publicUrlBase: `https://${s.dnsName}` });
  }

  async stop(): Promise<ProviderResult<void>> {
    if (!this.ownsFunnel) return providerOk(undefined);
    const r = await this.runner.run(this.cli, ["funnel", "--https=443", "off"], { timeoutMs: 30_000 });
    if (r.code !== 0) return providerFail("stop-failed", "Tailscale did not confirm Funnel was turned off");
    this.ownsFunnel = false;
    return providerOk(undefined);
  }

  async status(): Promise<ProviderResult<ProviderStatus>> {
    const [s, f] = await Promise.all([this.readStatus(), this.readFunnel()]);
    if (!s || !f) return providerFail("status-unavailable");
    const active = f.routes.length > 0;
    return providerOk({
      active,
      exposedRoutes: f.routes,
      publicUrlBase: active && s.dnsName ? `https://${s.dnsName}` : null,
    });
  }

  correctiveAction(check: ReachabilityCheckName, detail?: string): string {
    switch (check) {
      case "installed":
        return "Install the Tailscale app from tailscale.com/download/mac, open it, then run the checks again.";
      case "authenticated":
        return "Open Tailscale from the menu bar and sign in, then run the checks again.";
      case "tunnel-active":
        return detail?.includes("443")
          ? "Another Tailscale Serve or Funnel uses port 443. Turn it off with `tailscale funnel status`, or pick a different sharing provider."
          : "Make sure Funnel is allowed for this Mac in the Tailscale admin console, then start sharing again.";
      case "only-room-port-exposed":
        return "Tailscale Funnel is exposing something besides the Room. Run `tailscale funnel status` and turn off the extra entries.";
      case "reachable-from-outside":
        return "Funnel can take a minute to reach the public internet after it starts. Wait a minute, then run the checks again.";
    }
  }

  private async readStatus(): Promise<TsStatus | null> {
    const r = await this.runner.run(this.cli, ["status", "--json"], { timeoutMs: 15_000 });
    if (r.code !== 0) return null;
    try {
      return parseTailscaleStatus(JSON.parse(r.stdout));
    } catch {
      return null;
    }
  }

  private async readFunnel(): Promise<{ routes: ExposedRoute[]; uses443: boolean } | null> {
    const r = await this.runner.run(this.cli, ["funnel", "status", "--json"], { timeoutMs: 15_000 });
    if (r.code !== 0) return null;
    try {
      // The CLI may print a version warning before the JSON.
      const start = r.stdout.indexOf("{");
      return parseFunnelRoutes(JSON.parse(start >= 0 ? r.stdout.slice(start) : "{}"));
    } catch {
      return null;
    }
  }
}
