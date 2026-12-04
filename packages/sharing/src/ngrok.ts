/**
 * ngrok provider. The auth token comes from the app's CredentialStore (or the Host's
 * existing ngrok config) and is passed through the NGROK_AUTHTOKEN environment
 * variable, never on the command line, where other local users could read it.
 * Status comes from ngrok's own JSON log on stdout.
 *
 * A saved token is written to a private temporary config file (folder 0700, file 0600)
 * passed with --config, because ngrok prefers the authtoken in its default config file
 * over NGROK_AUTHTOKEN (seen live with ngrok 3.37: a stale default config token won).
 * The file is deleted when the tunnel stops.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
import { type CommandRunner, type LongRunningProcess, localOrigin, portOf, waitForLine } from "./process.js";

export interface NgrokTokenSource {
  /** Token saved in the app, or null to rely on the Host's ngrok config file. */
  token(): Promise<string | null>;
}

type NgrokEvent =
  | { kind: "started"; url: string; addr: string }
  | { kind: "auth-failed" }
  | { kind: "error" };

export function parseNgrokLogLine(line: string): NgrokEvent | null {
  let rec: Record<string, unknown>;
  try {
    rec = JSON.parse(line);
  } catch {
    return null;
  }
  if (rec.msg === "started tunnel" && typeof rec.url === "string" && typeof rec.addr === "string") {
    return { kind: "started", url: rec.url, addr: rec.addr };
  }
  const err = typeof rec.err === "string" ? rec.err : "";
  if (/ERR_NGROK_(105|107|4018)|authentication failed|authtoken/i.test(err)) return { kind: "auth-failed" };
  if (rec.lvl === "crit" || (rec.lvl === "eror" && rec.obj === "tunnels")) return { kind: "error" };
  return null;
}

export class NgrokProvider implements SharingProvider {
  readonly id = "ngrok" as const;
  readonly displayName = "ngrok";
  private proc: LongRunningProcess | null = null;
  private running: { localPort: number; publicUrlBase: string } | null = null;
  private configDir: string | null = null;

  constructor(
    private readonly runner: CommandRunner,
    private readonly tokens: NgrokTokenSource,
    private readonly cli = "ngrok",
    private readonly startTimeoutMs = 60_000,
  ) {}

  /** Installs ngrok with Homebrew, then opens the auth-token page if no token is saved. */
  async autoSetup(ctx: AutoSetupContext): Promise<AutoSetupResult> {
    if (!(await this.check("installed")).passed) {
      ctx.progress("Installing ngrok…");
      if (!(await brewInstall(this.runner, ["--cask", "ngrok"])) || !(await this.check("installed")).passed) {
        await ctx.openUrl("https://ngrok.com/download");
        return { status: "waiting", message: "Install ngrok from the page that opened. Setup continues by itself." };
      }
    }
    if ((await this.check("authenticated")).passed) return { status: "done" };
    await ctx.openUrl("https://dashboard.ngrok.com/get-started/your-authtoken");
    return {
      status: "waiting",
      needsToken: true,
      message: "Sign up or sign in to ngrok in the page that opened, copy your auth token, and paste it below.",
    };
  }

  setupSteps(): readonly ProviderSetupStep[] {
    return [
      {
        id: "install",
        title: "Install ngrok",
        instructions: "Install the ngrok agent. With Homebrew: brew install ngrok.",
        helpUrl: "https://ngrok.com/download",
        verify: () => this.check("installed"),
      },
      {
        id: "auth-token",
        title: "Add your ngrok auth token",
        instructions: "Sign in at dashboard.ngrok.com, copy your auth token, and paste it here.",
        helpUrl: "https://dashboard.ngrok.com/get-started/your-authtoken",
        verify: () => this.check("authenticated"),
      },
    ];
  }

  async check(name: ProviderCheckName): Promise<CheckOutcome> {
    if (name === "installed") {
      const r = await this.runner.run(this.cli, ["version"], { timeoutMs: 15_000 });
      return r.code === 0 ? { passed: true } : { passed: false, detail: "The ngrok command was not found" };
    }
    if (await this.tokens.token()) return { passed: true };
    // No saved token: accept an authtoken already in the Host's ngrok config.
    return (await this.configHasToken()) ? { passed: true } : { passed: false, detail: "No ngrok auth token is saved" };
  }

  async start(plan: ExposurePlan): Promise<ProviderResult<{ readonly publicUrlBase: string }>> {
    const route = plan.routes[0];
    if (plan.routes.length !== 1 || !route || route.path !== "/") return providerFail("start-failed", "A tunnel needs exactly one Room route");
    if (this.running) {
      if (this.running.localPort === route.localPort) return providerOk({ publicUrlBase: this.running.publicUrlBase });
      await this.stop();
    }
    const token = await this.tokens.token();
    const args = ["http", localOrigin(route.localPort), "--log", "stdout", "--log-format", "json"];
    if (token) {
      if (!/^[A-Za-z0-9_-]{10,200}$/.test(token)) return providerFail("not-authenticated", "The saved ngrok token is not valid");
      await this.removeConfig();
      this.configDir = await mkdtemp(join(tmpdir(), "ph-ngrok-"));
      const file = join(this.configDir, "ngrok.yml");
      await writeFile(file, `version: "3"\nagent:\n  authtoken: ${token}\n`, { mode: 0o600 });
      args.push("--config", file);
    }
    const proc = this.runner.start(this.cli, args);
    const ev = await waitForLine(
      proc,
      (line) => {
        const e = parseNgrokLogLine(line);
        return e && (e.kind !== "started" || portOf(e.addr) === route.localPort) ? e : null;
      },
      this.startTimeoutMs,
    );
    if (ev === "exited" || ev === "timeout" || ev.kind !== "started") {
      proc.kill();
      await this.removeConfig();
      if (typeof ev === "object" && ev.kind === "auth-failed") return providerFail("not-authenticated", "ngrok rejected the auth token");
      return providerFail("start-failed", ev === "timeout" ? "ngrok did not report a tunnel in time" : "ngrok could not start a tunnel");
    }
    const publicUrlBase = new URL(ev.url).origin;
    this.proc = proc;
    this.running = { localPort: route.localPort, publicUrlBase };
    void proc.exited.then(() => {
      if (this.proc === proc) {
        this.proc = null;
        this.running = null;
        void this.removeConfig();
      }
    });
    return providerOk({ publicUrlBase });
  }

  private removing: Promise<void> = Promise.resolve();

  /** Deletes the temporary config. Concurrent callers wait for the same deletion. */
  private removeConfig(): Promise<void> {
    const dir = this.configDir;
    this.configDir = null;
    if (dir) this.removing = this.removing.then(() => rm(dir, { recursive: true, force: true }));
    return this.removing;
  }

  async stop(): Promise<ProviderResult<void>> {
    const proc = this.proc;
    if (!proc) return providerOk(undefined);
    proc.kill();
    const exited = await Promise.race([proc.exited.then(() => true), new Promise<false>((r) => setTimeout(() => r(false), 10_000))]);
    if (!exited) return providerFail("stop-failed", "ngrok did not exit");
    this.proc = null;
    this.running = null;
    await this.removeConfig();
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
        return "Install ngrok (with Homebrew: brew install ngrok), then run the checks again.";
      case "authenticated":
        return "Copy your auth token from dashboard.ngrok.com/get-started/your-authtoken and paste it into the sharing settings.";
      case "tunnel-active":
        return detail?.includes("auth")
          ? "ngrok rejected the auth token. Paste a current token from the ngrok dashboard."
          : "ngrok could not open a tunnel. Free accounts allow one tunnel at a time, so close other ngrok windows and try again.";
      case "only-room-port-exposed":
        return "The ngrok tunnel points at something besides the Room. Stop sharing and start it again.";
      case "reachable-from-outside":
        if (detail?.includes("ERR_NGROK_725")) {
          return "This ngrok account has used up its free monthly limit, so ngrok refuses every visit. Paste a token from another ngrok account, or upgrade the plan at dashboard.ngrok.com/billing.";
        }
        return `ngrok's tunnel is running but did not answer from outside${detail ? ` (${detail})` : ""}. Wait a moment, then run the checks again.`;
    }
  }

  private async configHasToken(): Promise<boolean> {
    return (await this.configToken()) !== null;
  }
  /**
   * The authtoken in the Host's own ngrok config file, or null. Used when no token is
   * saved in the app. Callers show only its last characters and must redact it.
   */
  async configToken(): Promise<string | null> {
    const r = await this.runner.run(this.cli, ["config", "check"], { timeoutMs: 15_000 });
    if (r.code !== 0) return null;
    const path = /configuration file at (.+?)\s*$/m.exec(r.stdout)?.[1];
    if (!path) return null;
    try {
      const { readFile } = await import("node:fs/promises");
      const m = /^\s*authtoken:\s*["']?([^\s"']+)/m.exec(await readFile(path, "utf8"));
      return m?.[1] ?? null;
    } catch {
      return null;
    }
  }
}
