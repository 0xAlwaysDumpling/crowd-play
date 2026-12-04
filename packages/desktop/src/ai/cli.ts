/**
 * The AI accounts the Host can connect, and finding the CLIs that run them. Only the
 * executable is resolved; the user's own CLI config and sign-in are never read.
 */
import { accessSync, constants, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";

/** The order the "Connect your AI" list shows them in. */
export const AI_SUBSCRIPTIONS = ["chatgpt", "claude", "antigravity", "grok", "opencode", "openrouter", "local"] as const;
export type AiSubscriptionId = (typeof AI_SUBSCRIPTIONS)[number];

/** How each account connects. */
export type ConnectKind = "cli-login" | "api-key" | "local-url";
export const CONNECT_KIND: Record<AiSubscriptionId, ConnectKind> = {
  chatgpt: "cli-login",
  claude: "cli-login",
  antigravity: "cli-login",
  grok: "cli-login",
  opencode: "api-key",
  openrouter: "api-key",
  local: "local-url",
};

type CliName = "codex" | "claude" | "agy" | "grok" | "opencode";
const CLI_OF: Record<AiSubscriptionId, CliName> = {
  chatgpt: "codex",
  claude: "claude",
  antigravity: "agy",
  grok: "grok",
  opencode: "opencode",
  openrouter: "opencode",
  local: "opencode",
};

export const SUBSCRIPTION_LABEL: Record<AiSubscriptionId, { readonly product: string; readonly cli: string; readonly install: string }> = {
  chatgpt: { product: "ChatGPT", cli: "Codex CLI", install: "npm install -g @openai/codex" },
  claude: { product: "Claude", cli: "Claude Code CLI", install: "npm install -g @anthropic-ai/claude-code" },
  antigravity: { product: "Antigravity", cli: "Antigravity CLI", install: "see antigravity.google to install agy" },
  grok: { product: "Grok", cli: "Grok CLI", install: "see x.ai to install grok" },
  opencode: { product: "OpenCode Zen", cli: "OpenCode", install: "curl -fsSL https://opencode.ai/install | bash" },
  openrouter: { product: "OpenRouter", cli: "OpenCode", install: "curl -fsSL https://opencode.ai/install | bash" },
  local: { product: "Local model", cli: "OpenCode", install: "curl -fsSL https://opencode.ai/install | bash" },
};

export interface CliCommand {
  readonly executable: string;
  readonly args: readonly string[];
}

export function resolveAiCli(provider: AiSubscriptionId, env: NodeJS.ProcessEnv = process.env, home = homedir()): CliCommand {
  const name = CLI_OF[provider];
  if (name === "grok" && process.platform !== "darwin") throw new Error("Grok currently requires macOS.");
  // Electron apps started from Finder get a minimal PATH, so also look where npm,
  // Homebrew, Volta, asdf, nvm, and the vendor installers put binaries.
  const dirs = [
    ...(name === "grok" ? [join(home, ".grok", "bin")] : []),
    ...(name === "opencode" ? [join(home, ".opencode", "bin")] : []),
    ...(env.PATH ?? "").split(delimiter),
    join(home, ".local", "bin"),
    join(home, ".npm-global", "bin"),
    join(home, ".volta", "bin"),
    join(home, ".asdf", "shims"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
  if (env.NVM_BIN) dirs.push(env.NVM_BIN);
  const nvm = join(env.NVM_DIR || join(home, ".nvm"), "versions", "node");
  try {
    for (const v of readdirSync(nvm).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))) dirs.push(join(nvm, v, "bin"));
  } catch {
    // nvm is optional.
  }
  for (const dir of [...new Set(dirs)].filter(isAbsolute)) {
    const file = join(dir, name);
    try {
      accessSync(file, constants.X_OK);
      if (statSync(file).isFile()) return { executable: file, args: [] };
    } catch {
      // Try the next directory.
    }
  }
  throw new Error(`${SUBSCRIPTION_LABEL[provider].cli} is not installed.`);
}

export function aiCliInstalled(provider: AiSubscriptionId): boolean {
  try {
    resolveAiCli(provider);
    return true;
  } catch {
    return false;
  }
}

/**
 * The environment for a CLI run: no inherited model keys, proxies, or real config
 * paths; HOME is a private temporary directory.
 */
export function isolatedCliEnv(home: string, command: CliCommand, extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of ["PATH", "TMPDIR", "LANG", "LC_ALL"]) {
    const v = process.env[key];
    if (v) env[key] = v;
  }
  return {
    ...env,
    // npm-installed CLIs are node scripts; their node sits next to them.
    PATH: dirname(command.executable) + delimiter + (env.PATH ?? ""),
    HOME: home,
    CODEX_HOME: join(home, ".codex"),
    CLAUDE_CONFIG_DIR: join(home, ".claude"),
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_DATA_HOME: join(home, ".data"),
    XDG_CACHE_HOME: join(home, ".cache"),
    DISABLE_AUTOUPDATER: "1",
    DISABLE_TELEMETRY: "1",
    ...extra,
  };
}

/** Replaces every given secret in text; used before any CLI output reaches a log or the UI. */
export function secretCleaner(values: readonly string[]): (text: string) => string {
  const bound = values.filter((v) => v.length >= 8).sort((a, b) => b.length - a.length);
  return (text) => bound.reduce((s, v) => s.split(v).join("[redacted]"), text).replace(/sk-ant-[A-Za-z0-9_-]+/g, "[redacted]");
}
