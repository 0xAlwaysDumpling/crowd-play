import { describe, expect, it } from "vitest";
import type { AutoSetupContext } from "@phone-harness/sharing-contract";
import { CloudflareTunnelProvider } from "./cloudflare.js";
import { isAllowedSetupUrl } from "./install.js";
import { NgrokProvider } from "./ngrok.js";
import type { CommandRunner, LongRunningProcess, RunResult } from "./process.js";
import { TailscaleFunnelProvider } from "./tailscale.js";

type Run = (cmd: string, args: readonly string[]) => Partial<RunResult>;

function mock(onRun: Run, startLines: (args: readonly string[]) => string[] = () => []) {
  const runs: string[] = [];
  const starts: string[] = [];
  const runner: CommandRunner = {
    async run(cmd, args) {
      runs.push([cmd, ...args].join(" "));
      return { code: 0, stdout: "", stderr: "", timedOut: false, ...onRun(cmd, args) };
    },
    start(cmd, args): LongRunningProcess {
      starts.push([cmd, ...args].join(" "));
      let exit: (c: number | null) => void = () => {};
      const exited = new Promise<number | null>((r) => (exit = r));
      return { onLine: (fn) => setTimeout(() => startLines(args).forEach(fn), 0), exited, kill: () => exit(0) };
    },
  };
  return { runner, runs, starts };
}

function ctx() {
  const opened: string[] = [];
  const c: AutoSetupContext = { openUrl: async (u) => void opened.push(u), progress: () => {} };
  return { c, opened };
}

const status = (o: { running?: boolean; funnel?: boolean }) =>
  JSON.stringify({
    BackendState: o.running === false ? "NeedsLogin" : "Running",
    Self: { DNSName: "mac.tail1.ts.net.", CapMap: o.funnel ? { "https://tailscale.com/cap/funnel-ports?ports=443": null } : {} },
  });

describe("setup URL allow-list", () => {
  it("allows only https provider pages", () => {
    expect(isAllowedSetupUrl("https://login.tailscale.com/a/abc")).toBe(true);
    expect(isAllowedSetupUrl("http://login.tailscale.com/a/abc")).toBe(false);
    expect(isAllowedSetupUrl("https://login.tailscale.com.evil.test/a")).toBe(false);
    expect(isAllowedSetupUrl("file:///etc/passwd")).toBe(false);
  });
});

describe("Tailscale autoSetup", () => {
  it("opens the sign-in page printed by `tailscale up`", async () => {
    const m = mock((_c, a) => (a[0] === "status" ? { stdout: status({ running: false }) } : {}), () => [
      "To authenticate, visit:",
      "\thttps://login.tailscale.com/a/1a2b3c",
    ]);
    const { c, opened } = ctx();
    expect(await new TailscaleFunnelProvider(m.runner).autoSetup(c)).toMatchObject({ status: "waiting" });
    expect(m.starts).toEqual(["tailscale up"]);
    expect(opened).toEqual(["https://login.tailscale.com/a/1a2b3c"]);
  });

  it("opens Tailscale's Funnel consent page, and ignores URLs on other hosts", async () => {
    const m = mock(
      (_c, a) => (a[0] === "status" ? { stdout: status({ funnel: false }) } : a.join(" ") === "funnel status --json" ? { stdout: "{}" } : {}),
      () => ["Funnel is not enabled. See https://evil.test/x", "To enable, visit:", "   https://login.tailscale.com/f/funnel?node=n1"],
    );
    const { c, opened } = ctx();
    expect(await new TailscaleFunnelProvider(m.runner, "tailscale", 8780).autoSetup(c)).toMatchObject({ status: "waiting" });
    expect(m.starts).toEqual(["tailscale funnel --bg --https=443 http://127.0.0.1:8780"]);
    expect(opened).toEqual(["https://login.tailscale.com/f/funnel?node=n1"]);
  });

  it("never touches an existing port 443 Serve or Funnel", async () => {
    const m = mock((_c, a) =>
      a[0] === "status" ? { stdout: status({ funnel: false }) } : a.join(" ") === "funnel status --json" ? { stdout: '{"TCP":{"443":{}}}' } : {},
    );
    expect(await new TailscaleFunnelProvider(m.runner).autoSetup(ctx().c)).toMatchObject({ status: "failed" });
    expect(m.starts).toEqual([]);
  });

  it("is done when signed in with Funnel allowed, and turns off its own temporary Funnel", async () => {
    const m = mock((_c, a) =>
      a[0] === "status"
        ? { stdout: status({ funnel: true }) }
        : a.join(" ") === "funnel status --json"
          ? { stdout: '{"Web":{"mac:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:8780"}}}},"AllowFunnel":{"mac:443":true}}' }
          : {},
    );
    expect(await new TailscaleFunnelProvider(m.runner, "tailscale", 8780).autoSetup(ctx().c)).toEqual({ status: "done" });
    expect(m.runs).toContain("tailscale funnel --https=443 off");
  });

  it("opens the download page when Tailscale is not installed", async () => {
    const m = mock((_c, a) => (a[0] === "version" ? { code: 1 } : {}));
    const { c, opened } = ctx();
    expect(await new TailscaleFunnelProvider(m.runner).autoSetup(c)).toMatchObject({ status: "waiting" });
    expect(opened).toEqual(["https://tailscale.com/download/mac"]);
  });
});

describe("ngrok autoSetup", () => {
  it("installs with Homebrew, then opens the token page and waits for the token", async () => {
    let installed = false;
    const m = mock((cmd, a) => {
      if (cmd === "ngrok" && a[0] === "version") return installed ? {} : { code: 1 };
      if (cmd.endsWith("/brew") && a[0] === "install") installed = true;
      if (cmd === "ngrok" && a[0] === "config") return { code: 1 };
      return {};
    });
    const { c, opened } = ctx();
    const r = await new NgrokProvider(m.runner, { token: async () => null }).autoSetup(c);
    expect(r).toMatchObject({ status: "waiting", needsToken: true });
    expect(m.runs.some((x) => x.endsWith("brew install --cask ngrok"))).toBe(true);
    expect(opened).toEqual(["https://dashboard.ngrok.com/get-started/your-authtoken"]);
  });

  it("is done when installed with a saved token", async () => {
    const m = mock(() => ({}));
    expect(await new NgrokProvider(m.runner, { token: async () => "tok" }).autoSetup(ctx().c)).toEqual({ status: "done" });
  });
});

describe("Cloudflare autoSetup", () => {
  it("installs cloudflared with Homebrew", async () => {
    let installed = false;
    const m = mock((cmd, a) => {
      if (cmd === "cloudflared") return installed ? {} : { code: 1 };
      if (cmd.endsWith("/brew") && a[0] === "install") installed = true;
      return {};
    });
    expect(await new CloudflareTunnelProvider(m.runner).autoSetup(ctx().c)).toEqual({ status: "done" });
    expect(m.runs.some((x) => x.endsWith("brew install cloudflared"))).toBe(true);
  });

  it("opens the download page when Homebrew is missing", async () => {
    const m = mock((cmd) => (cmd === "cloudflared" || cmd.endsWith("/brew") ? { code: 1 } : {}));
    const { c, opened } = ctx();
    expect(await new CloudflareTunnelProvider(m.runner).autoSetup(c)).toMatchObject({ status: "waiting" });
    expect(opened[0]).toMatch(/^https:\/\/developers\.cloudflare\.com\//);
  });
});
