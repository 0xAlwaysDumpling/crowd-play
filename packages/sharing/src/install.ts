/** Shared helpers for automatic provider setup. */
import type { CommandRunner, LongRunningProcess } from "./process.js";

const BREW_PATHS = ["/opt/homebrew/bin/brew", "/usr/local/bin/brew"];

/** Finds Homebrew, or null when it is not installed. */
export async function findBrew(runner: CommandRunner): Promise<string | null> {
  for (const path of BREW_PATHS) {
    const r = await runner.run(path, ["--version"], { timeoutMs: 15_000 });
    if (r.code === 0) return path;
  }
  return null;
}

/**
 * Installs a Homebrew formula or cask without prompts. Only packages that need no
 * administrator password are installed this way.
 */
export async function brewInstall(runner: CommandRunner, args: readonly string[]): Promise<boolean> {
  const brew = await findBrew(runner);
  if (!brew) return false;
  const r = await runner.run(brew, ["install", ...args], {
    env: { HOMEBREW_NO_AUTO_UPDATE: "1", HOMEBREW_NO_INSTALL_CLEANUP: "1", NONINTERACTIVE: "1" },
    timeoutMs: 10 * 60_000,
  });
  return r.code === 0;
}

/** Hosts whose pages automatic setup may open in the Host's browser. */
export const SETUP_URL_HOSTS = new Set([
  "login.tailscale.com",
  "tailscale.com",
  "dashboard.ngrok.com",
  "ngrok.com",
  "developers.cloudflare.com",
]);

export function isAllowedSetupUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && SETUP_URL_HOSTS.has(u.hostname);
  } catch {
    return false;
  }
}

/** Waits for the first allowed setup URL printed by a CLI, or null. */
export function waitForSetupUrl(proc: LongRunningProcess, timeoutMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: string | null) => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        resolve(v);
      }
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    proc.onLine((line) => {
      for (const m of line.matchAll(/https:\/\/[^\s"'<>]+/g)) {
        if (isAllowedSetupUrl(m[0])) return finish(m[0]);
      }
    });
    void proc.exited.then(() => finish(null));
  });
}
