/**
 * Grok and Antigravity. Both speak the Agent Client
 * Protocol (ACP, JSON-RPC over stdio). This app gives them no tools and no MCP
 * servers, refuses every permission request, and sends one prompt per call.
 *
 * Grok keeps its sign-in in an app-owned auth.json and runs inside a macOS sandbox
 * that can only read its own private home. Antigravity keeps its Google sign-in in
 * the system keyring, which agy owns; this app stores only a "connected" link.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { mkdir, open, rename } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { type CliCommand, isolatedCliEnv } from "./cli.js";

// ---- Grok -----------------------------------------------------------------------

export function validGrokUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" && !url.username && !url.password && !url.port && !url.hash &&
      ["auth.x.ai", "accounts.x.ai"].includes(url.hostname) && /^\/[A-Za-z0-9/_-]{0,120}$/.test(url.pathname) &&
      [...url.searchParams].every(([k, v]) => k === "user_code" && /^[A-Za-z0-9-]{4,32}$/.test(v))
    );
  } catch {
    return false;
  }
}

/** The public grok-build auth.json schema. Only app-owned files are ever parsed. */
export function validateGrokCredential(credential: string): void {
  if (Buffer.byteLength(credential) > 16 * 1024) throw new Error("Invalid Grok credential");
  const parsed: unknown = JSON.parse(credential);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid Grok credential");
  const entries = Object.entries(parsed);
  if (entries.length !== 1) throw new Error("Invalid Grok credential");
  const [scope, auth] = entries[0] as [string, Record<string, unknown>];
  if (
    !auth || typeof auth !== "object" || Array.isArray(auth) ||
    !/^https:\/\/auth\.x\.ai::[A-Za-z0-9._-]{1,200}$/.test(scope) || auth.auth_mode !== "oidc" ||
    auth.oidc_issuer !== "https://auth.x.ai" || typeof auth.oidc_client_id !== "string" ||
    scope !== "https://auth.x.ai::" + auth.oidc_client_id || typeof auth.key !== "string" || !auth.key ||
    (auth.refresh_token != null && (typeof auth.refresh_token !== "string" || !auth.refresh_token)) ||
    typeof auth.user_id !== "string" || typeof auth.create_time !== "string" || !Number.isFinite(Date.parse(auth.create_time))
  ) {
    throw new Error("Invalid Grok credential");
  }
}

export function grokEnvironment(home: string): Record<string, string> {
  return {
    PATH: "/usr/bin:/bin",
    HOME: home,
    USERPROFILE: home,
    GROK_HOME: join(home, ".grok"),
    XDG_CONFIG_HOME: join(home, "config"),
    XDG_DATA_HOME: join(home, "data"),
    XDG_CACHE_HOME: join(home, "cache"),
    TMPDIR: home,
    TERM: "xterm-256color",
    LANG: "en_US.UTF-8",
    BROWSER: "/usr/bin/false",
  };
}

/** Runs grok under sandbox-exec: no access to /Users except its own private home. */
export function confinedGrok(command: CliCommand, home: string, model = false): CliCommand {
  if (process.platform !== "darwin") throw new Error("Grok currently requires macOS.");
  const binary = realpathSync(command.executable);
  const dir = realpathSync(home);
  const policy = [
    "(version 1)",
    "(allow default)",
    '(deny file-read* file-write* (subpath "/Users") (subpath "/var/root") (subpath "/private/var/root") (subpath "/etc/grok") (subpath "/private/etc/grok"))',
    `(allow file-read* file-write* (subpath ${JSON.stringify(dir)}))`,
    `(allow file-read* (literal ${JSON.stringify(binary)}))`,
    '(deny process-exec (literal "/usr/bin/open") (literal "/usr/bin/security"))',
    ...(model ? ["(deny process-exec)", `(allow process-exec (literal ${JSON.stringify(binary)}))`] : []),
  ].join("\n");
  return { executable: "/usr/bin/sandbox-exec", args: ["-p", policy, binary, ...command.args] };
}

/** Grok config for planning: no tools, subagents, memory, or MCP servers. */
export const GROK_PLAN_CONFIG = `[cli]
auto_update = false
[ui]
permission_mode = "dontAsk"
[permission]
rules = [
  { action = "deny", tool = "read" },
  { action = "deny", tool = "edit" },
  { action = "deny", tool = "bash" }
]
[subagents]
enabled = false
[memory]
enabled = false
[memory_v2]
enabled = false
[managed_mcps]
enabled = false
[compat.claude]
mcps = false
[compat.cursor]
mcps = false
`;

export const GROK_AGENT_PROFILE = {
  name: "phoneharness",
  description: "Plans one phone action",
  tools: [] as string[],
  permissionMode: "dontAsk",
  maxTurns: 1,
  discoverSkills: false,
  agentsMd: false,
  injectDefaultTools: false,
};

// ---- Antigravity ------------------------------------------------------------------

/** What this app stores for Antigravity: a link, never Antigravity's own credentials. */
export const ANTIGRAVITY_LINK = JSON.stringify({ version: 1, kind: "cli-managed" });

export function validateAntigravityCredential(value: string): void {
  if (value !== ANTIGRAVITY_LINK) throw new Error("Invalid Antigravity connection");
}

export function antigravityEnvironment(home: string, command: CliCommand, interactiveLogin = false): Record<string, string> {
  // agy keeps its Google sign-in in the system keyring. On macOS, changing HOME also
  // changes which keychain is used, so keep the real home there; --gemini-dir
  // separately points agy at this call's private settings.
  const env = isolatedCliEnv(home, command);
  if (process.platform === "darwin") env.HOME = homedir();
  for (const k of ["DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR"]) if (process.env[k]) env[k] = process.env[k]!;
  env.AGY_CLI_DISABLE_AUTO_UPDATE = "1";
  // Only an explicit Connect lets agy open its Google sign-in in the browser.
  if (!interactiveLogin) env.BROWSER = "false";
  return env;
}

async function privateWrite(path: string, data: string): Promise<void> {
  const tmp = `${path}.${randomUUID()}.tmp`;
  const f = await open(tmp, "wx", 0o600);
  try {
    await f.writeFile(data);
  } finally {
    await f.close();
  }
  await rename(tmp, path);
}

/** Antigravity settings for this call's private home: every tool denied. */
export async function prepareAntigravityHome(home: string, instructions = ""): Promise<void> {
  await mkdir(join(home, ".gemini", "antigravity-cli"), { recursive: true, mode: 0o700 });
  await privateWrite(
    join(home, ".gemini", "antigravity-cli", "settings.json"),
    JSON.stringify({
      toolPermission: "strict",
      agentMode: "",
      allowNonWorkspaceAccess: false,
      useG1Credits: false,
      disableSlashCommands: true,
      permissions: { allow: [], ask: [], deny: ["command(*)", "read_file(*)", "write_file(*)", "read_url(*)"] },
    }),
  );
  await mkdir(join(home, ".agents", "agents"), { recursive: true, mode: 0o700 });
  await privateWrite(
    join(home, ".agents", "agents", "phoneharness.md"),
    "---\nname: phoneharness\ndescription: Plans one phone action\nmainAgent: true\nsubagent: false\ntools: []\nskills: []\nplugins: []\ncommandExecutionPolicy: off\n---\n" + instructions,
  );
}

export function antigravityArgs(command: CliCommand, home: string): string[] {
  return [...command.args, "acp", "--process-per-session", "--disable-telemetry", "--agent", "phoneharness", "--gemini-dir", join(home, ".gemini")];
}

export async function prepareGrokHome(home: string, credential: string): Promise<void> {
  await mkdir(join(home, ".grok"), { recursive: true, mode: 0o700 });
  await privateWrite(join(home, ".grok", "auth.json"), credential);
  await privateWrite(join(home, ".grok", "config.toml"), GROK_PLAN_CONFIG);
}

// ---- ACP client ---------------------------------------------------------------------

export class AcpError extends Error {}

export const ACP_INITIALIZE = {
  protocolVersion: 1,
  clientInfo: { name: "phone-harness", version: "0.1.0" },
  clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
};

interface Envelope {
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: unknown;
}

export interface AcpClient {
  request(method: string, params: unknown, timeoutMs?: number): Promise<unknown>;
  /** Text the agent streamed since the last call. */
  takeText(): string;
  close(): Promise<void>;
}

const MAX_OUTPUT = 2 * 1024 * 1024;

/**
 * Spawns an ACP agent. Every request from the agent (permissions, file or terminal
 * access) is refused; only agent_message_chunk text is collected.
 */
export function startAcp(
  executable: string,
  args: string[],
  opts: { cwd: string; env: Record<string, string>; launch?: typeof spawn; requestMs?: number },
): AcpClient {
  const child: ChildProcess = (opts.launch ?? spawn)(executable, args, { cwd: opts.cwd, env: opts.env, detached: true, stdio: ["pipe", "pipe", "pipe"] });
  let seq = 0;
  let buffer = "";
  let bytes = 0;
  let text = "";
  let failure: Error | null = null;
  let closed = false;
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  const send = (v: unknown) => {
    if (failure || closed) return;
    child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", ...(v as object) }) + "\n");
  };
  const fail = (e: Error) => {
    if (failure) return;
    failure = e;
    for (const p of pending.values()) {
      clearTimeout(p.timer);
      p.reject(e);
    }
    pending.clear();
  };
  const consume = (line: string) => {
    let e: Envelope;
    try {
      e = JSON.parse(line) as Envelope;
    } catch {
      return;
    }
    if (e.method && e.id !== undefined) {
      // Never authorize native tools, files, or terminals.
      if (e.method === "session/request_permission") send({ id: e.id, result: { outcome: { outcome: "cancelled" } } });
      else send({ id: e.id, error: { code: -32601, message: "Not supported." } });
      return;
    }
    if (e.method === "session/update") {
      const update = (e.params?.update ?? {}) as { sessionUpdate?: string; content?: { type?: string; text?: unknown } };
      if (update.sessionUpdate === "agent_message_chunk" && update.content?.type === "text" && typeof update.content.text === "string") text += update.content.text;
      return;
    }
    if (typeof e.id !== "number") return;
    const p = pending.get(e.id);
    if (!p) return;
    pending.delete(e.id);
    clearTimeout(p.timer);
    if (e.error) p.reject(new AcpError("The AI refused the request."));
    else p.resolve(e.result);
  };
  child.stdout!.setEncoding("utf8");
  child.stdout!.on("data", (chunk: string) => {
    bytes += Buffer.byteLength(chunk);
    if (bytes > MAX_OUTPUT) return fail(new AcpError("The AI answered with too much output."));
    buffer += chunk;
    let i;
    while ((i = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, i);
      buffer = buffer.slice(i + 1);
      if (line.trim()) consume(line);
    }
  });
  child.stderr!.on("data", () => {}); // Never log raw CLI output.
  child.stdin!.on("error", () => {});
  child.on("error", () => fail(new AcpError("Could not start the AI CLI.")));
  const exited = new Promise<void>((y) => child.once("close", () => y()));
  void exited.then(() => fail(new AcpError("The AI CLI exited before answering.")));
  const kill = (signal: NodeJS.Signals) => {
    try {
      if (child.pid) process.kill(-child.pid, signal);
    } catch {
      // Already exited.
    }
  };
  return {
    request(method, params, timeoutMs = opts.requestMs ?? 30_000) {
      return new Promise((resolve, reject) => {
        if (failure) return reject(failure);
        const id = ++seq;
        const timer = setTimeout(() => fail(new AcpError("The AI took too long to answer.")), timeoutMs);
        pending.set(id, { resolve, reject, timer });
        send({ id, method, params });
      });
    },
    takeText() {
      const t = text;
      text = "";
      return t;
    },
    async close() {
      closed = true;
      for (const p of pending.values()) clearTimeout(p.timer);
      pending.clear();
      kill("SIGTERM");
      const force = setTimeout(() => kill("SIGKILL"), 1000);
      await exited;
      clearTimeout(force);
    },
  };
}

/** Checks the agent offers the sign-in this app relies on. */
export function checkAcpInit(value: unknown, authMethod: string | null): { image: boolean } {
  const v = value as { protocolVersion?: unknown; authMethods?: { id?: unknown }[]; agentCapabilities?: { promptCapabilities?: { image?: unknown } } };
  if (v?.protocolVersion !== 1 || !Array.isArray(v.authMethods) || (authMethod !== null && !v.authMethods.some((m) => m?.id === authMethod))) {
    throw new AcpError("Update the CLI to use this sign-in.");
  }
  return { image: v.agentCapabilities?.promptCapabilities?.image === true };
}
