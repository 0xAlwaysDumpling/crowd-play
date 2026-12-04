import { describe, expect, it } from "vitest";
import { buildExposurePlan } from "@phone-harness/sharing-contract";
import { CloudflareTunnelProvider } from "./cloudflare.js";
import { NgrokProvider, parseNgrokLogLine } from "./ngrok.js";
import type { CommandRunner, LongRunningProcess, RunResult } from "./process.js";
import { isNonPublicAddress } from "./probe.js";
import { TailscaleFunnelProvider, parseFunnelRoutes } from "./tailscale.js";

const planResult = buildExposurePlan({ roomPort: 8780, otherLocalPorts: [8100, 9100] });
if (!planResult.ok) throw new Error("plan");
const plan = planResult.plan;

type Handler = (args: readonly string[]) => Partial<RunResult>;

class MockCli implements CommandRunner {
  readonly runs: string[][] = [];
  readonly starts: { args: readonly string[]; env: Record<string, string> }[] = [];
  killed = 0;
  constructor(
    private readonly onRun: Handler,
    private readonly startLines: string[] = [],
  ) {}
  async run(cmd: string, args: readonly string[]): Promise<RunResult> {
    this.runs.push([cmd, ...args]);
    return { code: 0, stdout: "", stderr: "", timedOut: false, ...this.onRun(args) };
  }
  start(_cmd: string, args: readonly string[], options: { env?: Readonly<Record<string, string>> } = {}): LongRunningProcess {
    this.starts.push({ args, env: { ...options.env } });
    let exit: (c: number | null) => void = () => {};
    const exited = new Promise<number | null>((r) => (exit = r));
    return {
      onLine: (fn) => setTimeout(() => this.startLines.forEach(fn), 0),
      exited,
      kill: () => {
        this.killed++;
        exit(0);
      },
    };
  }
}

const tsStatus = (funnel: boolean) =>
  JSON.stringify({
    BackendState: "Running",
    Self: { DNSName: "mac.tail1234.ts.net.", CapMap: funnel ? { "https://tailscale.com/cap/funnel-ports?ports=443,8443,10000": null } : {} },
  });

describe("TailscaleFunnelProvider", () => {
  it("starts Funnel to the Room port on loopback and reports the exposed route", async () => {
    let funnelOn = false;
    const cli = new MockCli((args) => {
      if (args[0] === "status") return { stdout: tsStatus(true) };
      if (args.join(" ") === "funnel status --json") {
        return {
          stdout: funnelOn
            ? 'Warning: version mismatch\n{"TCP":{"443":{"HTTPS":true}},"Web":{"mac.tail1234.ts.net:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:8780"}}}},"AllowFunnel":{"mac.tail1234.ts.net:443":true}}'
            : "{}",
        };
      }
      if (args[0] === "funnel" && args.includes("--bg")) funnelOn = true;
      if (args.at(-1) === "off") funnelOn = false;
      return {};
    });
    const p = new TailscaleFunnelProvider(cli);
    expect(await p.start(plan)).toEqual({ ok: true, value: { publicUrlBase: "https://mac.tail1234.ts.net" } });
    expect(cli.runs).toContainEqual(["tailscale", "funnel", "--bg", "--https=443", "http://127.0.0.1:8780"]);
    expect(await p.status()).toMatchObject({ ok: true, value: { active: true, exposedRoutes: [{ localPort: 8780, path: "/" }] } });
    expect(await p.stop()).toEqual({ ok: true, value: undefined });
    expect(cli.runs).toContainEqual(["tailscale", "funnel", "--https=443", "off"]);
  });

  it("refuses to start when Funnel is not allowed, and never overwrites an existing port 443 config", async () => {
    const notAllowed = new TailscaleFunnelProvider(new MockCli((a) => (a[0] === "status" ? { stdout: tsStatus(false) } : {})));
    expect(await notAllowed.start(plan)).toMatchObject({ ok: false, error: { code: "start-failed" } });

    const busy = new MockCli((a) =>
      a[0] === "status" ? { stdout: tsStatus(true) } : a.join(" ") === "funnel status --json" ? { stdout: '{"TCP":{"443":{}}}' } : {},
    );
    expect(await new TailscaleFunnelProvider(busy).start(plan)).toMatchObject({ ok: false, error: { code: "start-failed" } });
    expect(busy.runs.some((r) => r.includes("--bg"))).toBe(false);
  });

  it("counts only Funnel-enabled routes, including non-proxy handlers", () => {
    const r = parseFunnelRoutes({
      Web: {
        "a:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:8780" }, "/files": { Path: "/tmp" } } },
        "a:8443": { Handlers: { "/": { Proxy: "http://127.0.0.1:8100" } } },
      },
      AllowFunnel: { "a:443": true },
    });
    expect(r.routes).toEqual([{ localPort: 8780, path: "/" }, { localPort: -1, path: "/files" }]);
  });

  it("fails the authenticated check when signed out", async () => {
    const p = new TailscaleFunnelProvider(new MockCli(() => ({ stdout: JSON.stringify({ BackendState: "NeedsLogin" }) })));
    expect((await p.check("authenticated")).passed).toBe(false);
  });
});

describe("CloudflareTunnelProvider", () => {
  it("runs a quick tunnel to loopback and reads the trycloudflare address", async () => {
    const cli = new MockCli(() => ({}), ["INF |  https://quiet-river-maple.trycloudflare.com  |"]);
    const p = new CloudflareTunnelProvider(cli);
    expect(await p.start(plan)).toEqual({ ok: true, value: { publicUrlBase: "https://quiet-river-maple.trycloudflare.com" } });
    expect(cli.starts[0]?.args).toEqual(["tunnel", "--no-autoupdate", "--url", "http://127.0.0.1:8780"]);
    expect(await p.status()).toMatchObject({ ok: true, value: { active: true, exposedRoutes: [{ localPort: 8780, path: "/" }] } });
    await p.stop();
    expect(await p.status()).toMatchObject({ ok: true, value: { active: false } });
    expect(await p.stop()).toEqual({ ok: true, value: undefined });
  });

  it("reports Cloudflare rate limiting with its own guidance", async () => {
    const cli = new MockCli(() => ({}), ["ERR Error unmarshaling QuickTunnel response: error code: 1015", 'status_code="429 Too Many Requests"']);
    const p = new CloudflareTunnelProvider(cli, "cloudflared", 50);
    const r = await p.start(plan);
    expect(r).toMatchObject({ ok: false, error: { code: "start-failed", detail: expect.stringContaining("rate-limited") } });
    expect(p.correctiveAction("tunnel-active", r.ok ? "" : r.error.detail)).toMatch(/Wait about 10 minutes/);
  });

  it("does not mistake the quick-tunnel API host for a tunnel address", async () => {
    const cli = new MockCli(() => ({}), ["INF Requesting https://api.trycloudflare.com/tunnel", "INF |  https://quiet-river-maple.trycloudflare.com  |"]);
    expect(await new CloudflareTunnelProvider(cli).start(plan)).toEqual({ ok: true, value: { publicUrlBase: "https://quiet-river-maple.trycloudflare.com" } });
  });

  it("fails start when no address appears before the timeout", async () => {
    const cli = new MockCli(() => ({}), ["INF Starting tunnel"]);
    expect(await new CloudflareTunnelProvider(cli, "cloudflared", 20).start(plan)).toMatchObject({ ok: false, error: { code: "start-failed" } });
    expect(cli.killed).toBe(1);
  });
});

describe("NgrokProvider", () => {
  const started = JSON.stringify({ lvl: "info", msg: "started tunnel", obj: "tunnels", addr: "http://127.0.0.1:8780", url: "https://ab12.ngrok-free.app" });

  it("passes a saved token in a private temporary config, never on the command line", async () => {
    const { readFileSync, statSync, existsSync } = await import("node:fs");
    const { dirname } = await import("node:path");
    const cli = new MockCli(() => ({}), [started]);
    const p = new NgrokProvider(cli, { token: async () => "2abcSECRETtoken" });
    expect(await p.start(plan)).toEqual({ ok: true, value: { publicUrlBase: "https://ab12.ngrok-free.app" } });
    const args = cli.starts[0]?.args ?? [];
    expect(args.join(" ")).not.toContain("SECRET");
    expect(args.slice(0, 6)).toEqual(["http", "http://127.0.0.1:8780", "--log", "stdout", "--log-format", "json"]);
    const file = args[args.indexOf("--config") + 1] as string;
    expect(readFileSync(file, "utf8")).toContain("authtoken: 2abcSECRETtoken");
    expect((statSync(file).mode & 0o777).toString(8)).toBe("600");
    expect((statSync(dirname(file)).mode & 0o777).toString(8)).toBe("700");
    await p.stop();
    expect(existsSync(file)).toBe(false);
  });

  it("uses the Host's own ngrok config when no token is saved", async () => {
    const cli = new MockCli(() => ({}), [started]);
    await new NgrokProvider(cli, { token: async () => null }).start(plan);
    expect(cli.starts[0]?.args).not.toContain("--config");
  });

  it("maps a rejected token to not-authenticated", async () => {
    const cli = new MockCli(() => ({}), [JSON.stringify({ lvl: "eror", err: "authentication failed: ERR_NGROK_105" })]);
    expect(await new NgrokProvider(cli, { token: async () => "bad" }).start(plan)).toMatchObject({
      ok: false,
      error: { code: "not-authenticated" },
    });
  });

  it("reports unauthenticated with no saved token and no config token", async () => {
    const p = new NgrokProvider(new MockCli(() => ({ code: 1 })), { token: async () => null });
    expect((await p.check("authenticated")).passed).toBe(false);
  });

  it("reads the authtoken from the Host's ngrok config, quoted or not", async () => {
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const file = join(mkdtempSync(join(tmpdir(), "ngrok-cfg-")), "ngrok.yml");
    const cli = new MockCli((args) => (args[0] === "config" ? { stdout: `Valid configuration file at ${file}\n` } : {}));
    const p = new NgrokProvider(cli, { token: async () => null });
    writeFileSync(file, 'version: "3"\nagent:\n  authtoken: "2cfgTOKENabc123"\n');
    expect(await p.configToken()).toBe("2cfgTOKENabc123");
    writeFileSync(file, 'version: "3"\nagent:\n  authtoken: 2cfgTOKENxyz789\n');
    expect(await p.configToken()).toBe("2cfgTOKENxyz789");
    expect((await p.check("authenticated")).passed).toBe(true);
    writeFileSync(file, 'version: "3"\n');
    expect(await p.configToken()).toBeNull();
  });
  it("parses log lines defensively", () => {
    expect(parseNgrokLogLine("not json")).toBeNull();
    expect(parseNgrokLogLine(started)).toEqual({ kind: "started", url: "https://ab12.ngrok-free.app", addr: "http://127.0.0.1:8780" });
  });
});

describe("probe address filter", () => {
  it("treats private, loopback, and tailnet addresses as non-public", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "100.101.102.103", "192.168.1.1", "172.20.0.1", "fd7a:115c:a1e0::1"]) {
      expect(isNonPublicAddress(ip)).toBe(true);
    }
    expect(isNonPublicAddress("104.16.1.1")).toBe(false);
  });
});
