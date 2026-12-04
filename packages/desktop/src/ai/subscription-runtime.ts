/**
 * One planning call through a connected AI account. Each call gets a
 * private temporary HOME that is removed afterwards. The CLI has no tools, no MCP
 * servers, no settings, and no saved session; it sees one screenshot and the
 * instruction, and returns text.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { lstat, mkdir, mkdtemp, open, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import {
  ACP_INITIALIZE,
  GROK_AGENT_PROFILE,
  antigravityArgs,
  antigravityEnvironment,
  checkAcpInit,
  confinedGrok,
  grokEnvironment,
  prepareAntigravityHome,
  prepareGrokHome,
  startAcp,
  validateGrokCredential,
} from "./acp.js";
import { type AiSubscriptionId, type CliCommand, isolatedCliEnv, resolveAiCli, secretCleaner } from "./cli.js";
import { DEFAULT_MODEL, OPENCODE_ENV, type OpenCodeProvider, listLocalModels, opencodePlanConfig } from "./opencode.js";
import { validateCredential } from "./subscription-login.js";

export interface PlanRequest {
  readonly system: string;
  readonly text: string;
  readonly image: Uint8Array;
  readonly mediaType: "image/png" | "image/jpeg";
  /** Empty or "default" uses the CLI's default model. */
  readonly model: string;
}

export interface RuntimeOptions {
  /** Parent directory for the temporary per-call homes. */
  readonly root: string;
  readonly timeoutMs?: number;
  readonly launch?: typeof spawn;
  readonly commandFor?: (provider: AiSubscriptionId) => CliCommand;
}

export class CliRunError extends Error {}

// Codex echoes the request (with its image) back in its events, so leave room for that.
const MAX_OUTPUT = 16 * 1024 * 1024;

async function privateHome(root: string, prefix: string): Promise<string> {
  await mkdir(root, { recursive: true, mode: 0o700 });
  return mkdtemp(join(root, prefix));
}

function killGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  try {
    if (child.pid) process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch {
    // Already exited.
  }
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

/** Runs `claude -p` with the stream-json protocol and returns the final result text. */
export async function runClaudePlan(credential: string, req: PlanRequest, o: RuntimeOptions): Promise<string> {
  validateCredential("claude", credential);
  const token = (JSON.parse(credential) as { token: string }).token;
  const clean = secretCleaner([token]);
  const command = (o.commandFor ?? resolveAiCli)("claude");
  const home = await privateHome(o.root, "claude-");
  try {
    const args = [
      ...command.args,
      "-p",
      "--input-format", "stream-json",
      "--output-format", "stream-json",
      "--verbose",
      "--no-session-persistence",
      "--max-turns", "1",
      "--tools", "",
      "--permission-mode", "dontAsk",
      "--strict-mcp-config",
      "--mcp-config", '{"mcpServers":{}}',
      "--setting-sources", "",
      "--system-prompt", req.system,
    ];
    if (req.model && req.model !== "default") args.push("--model", req.model);
    const env = isolatedCliEnv(home, command, { CLAUDE_CODE_OAUTH_TOKEN: token });
    const message = {
      type: "user",
      message: {
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: req.mediaType, data: Buffer.from(req.image).toString("base64") } },
          { type: "text", text: req.text },
        ],
      },
      parent_tool_use_id: null,
      session_id: "",
    };
    let result: string | null = null;
    let failed = false;
    let assistantText = "";
    await runLines(command, args, home, env, o, JSON.stringify(message) + "\n", (line) => {
      let e: { type?: string; subtype?: string; is_error?: boolean; result?: unknown; message?: { content?: { type: string; text?: string }[] } };
      try {
        e = JSON.parse(line);
      } catch {
        return;
      }
      if (e.type === "assistant" && Array.isArray(e.message?.content)) {
        assistantText += e.message.content.filter((b) => b.type === "text").map((b) => b.text ?? "").join("\n");
      }
      if (e.type === "result") {
        if (e.is_error || e.subtype !== "success") failed = true;
        else if (typeof e.result === "string") result = e.result;
      }
    });
    if (failed) throw new CliRunError("Claude could not answer. Check your Claude plan and usage limits.");
    const text = result ?? assistantText;
    if (!text) throw new CliRunError("Claude stopped before answering.");
    return clean(text);
  } finally {
    await rm(home, { recursive: true, force: true }).catch(() => {});
  }
}

/** Codex app-server config: no shell, apps, plugins, web search, memories, or other tools. */
export function codexConfig(): Record<string, unknown> {
  const off = [
    "shell_tool", "unified_exec", "shell_snapshot", "apps", "plugins", "remote_plugin", "multi_agent", "multi_agent_v2", "collab", "goals", "hooks",
    "codex_hooks", "plugin_hooks", "memories", "memory_tool", "browser_use", "computer_use", "image_generation", "view_image", "js_repl", "code_mode",
    "tool_search", "tool_search_always_defer_mcp_tools", "non_prefixed_mcp_tool_names", "search_tool", "skill_search", "sleep_tool", "current_time_reminder",
    "request_permissions_tool", "request_permissions", "tool_suggest", "remote_control", "responses_websockets", "responses_websockets_v2",
  ];
  return {
    cli_auth_credentials_store: "file",
    check_for_update_on_startup: false,
    web_search: "disabled",
    project_doc_max_bytes: 0,
    include_environment_context: false,
    include_apps_instructions: false,
    skills: { bundled: { enabled: false }, include_instructions: false },
    features: Object.fromEntries(off.map((k) => [k, false])),
    tools: { update_plan: { enabled: false }, experimental_request_user_input: { enabled: false } },
    mcp_servers: {},
  };
}

function toml(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(toml).join(",") + "]";
  if (value && typeof value === "object") return "{" + Object.entries(value).map(([k, v]) => JSON.stringify(k) + "=" + toml(v)).join(",") + "}";
  return JSON.stringify(value);
}

export interface CodexPlanResult {
  readonly text: string;
  /** Set when the CLI refreshed its tokens; the caller saves it in place of the old one. */
  readonly refreshedCredential: string | null;
}

/** Runs one turn on `codex app-server` (JSON-RPC over stdio) and returns the agent's reply. */
export async function runCodexPlan(credential: string, req: PlanRequest, o: RuntimeOptions): Promise<CodexPlanResult> {
  validateCredential("chatgpt", credential);
  const tokens = (JSON.parse(credential) as { tokens: Record<string, unknown> }).tokens;
  const clean = secretCleaner(Object.values(tokens).filter((v): v is string => typeof v === "string"));
  const command = (o.commandFor ?? resolveAiCli)("chatgpt");
  const home = await privateHome(o.root, "codex-");
  try {
    const env = isolatedCliEnv(home, command);
    await mkdir(env.CODEX_HOME!, { mode: 0o700 });
    const authPath = join(env.CODEX_HOME!, "auth.json");
    await privateWrite(authPath, credential);
    const config = codexConfig();
    const args = [...command.args, ...Object.entries(config).flatMap(([k, v]) => ["-c", `${k}=${toml(v)}`]), "app-server"];
    const launch = o.launch ?? spawn;
    const child = launch(command.executable, args, { cwd: home, env, detached: true, stdio: ["pipe", "pipe", "pipe"] });
    const text = await codexTurn(child, home, config, req, o.timeoutMs ?? 90_000);
    let refreshed: string | null = null;
    try {
      const st = await lstat(authPath);
      if (st.isFile() && !st.isSymbolicLink() && st.size <= 16 * 1024) {
        const updated = await readFile(authPath, "utf8");
        if (updated !== credential) {
          validateCredential("chatgpt", updated);
          const sameAccount = (JSON.parse(updated) as { tokens: { account_id?: unknown } }).tokens.account_id === tokens.account_id;
          if (sameAccount) refreshed = updated;
        }
      }
    } catch {
      // Keep the old credential; the next call refreshes again.
    }
    return { text: clean(text), refreshedCredential: refreshed };
  } finally {
    await rm(home, { recursive: true, force: true }).catch(() => {});
  }
}

async function codexTurn(child: ChildProcess, home: string, config: Record<string, unknown>, req: PlanRequest, timeoutMs: number): Promise<string> {
  let seq = 0;
  let buffer = "";
  let bytes = 0;
  let threadId = "";
  let reply = "";
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  let finish!: () => void;
  let fail!: (e: Error) => void;
  const completed = new Promise<void>((y, n) => {
    finish = y;
    fail = (e) => {
      for (const p of pending.values()) p.reject(e);
      pending.clear();
      n(e);
    };
  });
  void completed.catch(() => {});
  const send = (v: unknown) => child.stdin!.write(JSON.stringify(v) + "\n");
  const request = (method: string, params: unknown) =>
    new Promise<unknown>((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      send({ id, method, params });
    });
  const consume = (line: string) => {
    let e: { id?: number | string; method?: string; params?: Record<string, unknown>; result?: unknown; error?: unknown };
    try {
      e = JSON.parse(line);
    } catch {
      return;
    }
    if (e.id !== undefined && e.method) {
      // The server asked us for something (approval, tool call). Nothing is allowed.
      send({ id: e.id, error: { code: -32601, message: "Not supported." } });
      return;
    }
    if (typeof e.id === "number") {
      const p = pending.get(e.id);
      if (!p) return;
      pending.delete(e.id);
      if (e.error) p.reject(new CliRunError("Codex refused the request."));
      else p.resolve(e.result);
      return;
    }
    const params = e.params ?? {};
    if (threadId && typeof params.threadId === "string" && params.threadId !== threadId) return;
    if (e.method === "item/completed") {
      const item = params.item as { type?: string; text?: unknown } | undefined;
      if (item?.type === "agentMessage" && typeof item.text === "string") reply = item.text;
    } else if (e.method === "turn/completed") {
      const turn = params.turn as { status?: string; error?: unknown } | undefined;
      if (turn?.status !== "completed" || turn.error) fail(new CliRunError("Codex could not answer. Check your ChatGPT plan and usage limits."));
      else finish();
    } else if (e.method === "error" && params.willRetry !== true) {
      fail(new CliRunError("Codex could not answer. Check your ChatGPT plan and usage limits."));
    }
  };
  child.stdout!.setEncoding("utf8");
  child.stdout!.on("data", (chunk: string) => {
    bytes += Buffer.byteLength(chunk);
    if (bytes > MAX_OUTPUT) return fail(new CliRunError("Codex answered with too much output."));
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
  child.on("error", () => fail(new CliRunError("Could not start Codex.")));
  const closed = new Promise<void>((y) => child.once("close", () => y()));
  void closed.then(() => fail(new CliRunError("Codex exited before answering.")));
  const timer = setTimeout(() => fail(new CliRunError("Codex took too long to answer.")), timeoutMs);
  try {
    await request("initialize", { clientInfo: { name: "phone-harness", version: "0.1.0" }, capabilities: { experimentalApi: true } });
    send({ method: "initialized", params: {} });
    const started = (await request("thread/start", {
      ...(req.model && req.model !== "default" ? { model: req.model } : {}),
      cwd: home,
      ephemeral: true,
      environments: [],
      approvalPolicy: "never",
      sandbox: "read-only",
      baseInstructions: req.system,
      config,
    })) as { thread?: { id?: string } };
    threadId = started.thread?.id ?? "";
    if (!threadId) throw new CliRunError("Codex did not start a conversation.");
    const url = `data:${req.mediaType};base64,${Buffer.from(req.image).toString("base64")}`;
    await request("turn/start", { threadId, input: [{ type: "image", url }, { type: "text", text: req.text, text_elements: [] }] });
    await completed;
    if (!reply) throw new CliRunError("Codex stopped before answering.");
    return reply;
  } finally {
    clearTimeout(timer);
    killGroup(child, "SIGTERM");
    const force = setTimeout(() => killGroup(child, "SIGKILL"), 1000);
    await closed;
    clearTimeout(force);
  }
}

/** Spawns a CLI, writes stdin, and feeds stdout lines to `onLine` until it exits. */
function runLines(
  command: CliCommand,
  args: string[],
  home: string,
  env: Record<string, string>,
  o: RuntimeOptions,
  stdin: string,
  onLine: (line: string) => void,
): Promise<void> {
  const launch = o.launch ?? spawn;
  return new Promise<void>((resolve, reject) => {
    const child = launch(command.executable, args, { cwd: home, env, detached: true, stdio: ["pipe", "pipe", "pipe"] });
    let buffer = "";
    let bytes = 0;
    let force: NodeJS.Timeout | undefined;
    let error: Error | null = null;
    const stop = (e: Error) => {
      error ??= e;
      killGroup(child, "SIGTERM");
      force = setTimeout(() => killGroup(child, "SIGKILL"), 1500);
    };
    const timeout = setTimeout(() => stop(new CliRunError("The AI took too long to answer.")), o.timeoutMs ?? 90_000);
    child.stdout!.setEncoding("utf8");
    child.stdout!.on("data", (d: string) => {
      bytes += d.length;
      if (bytes > MAX_OUTPUT) return stop(new CliRunError("The AI answered with too much output."));
      buffer += d;
      let i;
      while ((i = buffer.indexOf("\n")) >= 0) {
        onLine(buffer.slice(0, i));
        buffer = buffer.slice(i + 1);
      }
    });
    child.stderr!.on("data", () => {}); // Never log raw CLI output or credentials.
    child.stdin!.on("error", () => {});
    child.on("error", () => {
      clearTimeout(timeout);
      clearTimeout(force);
      reject(new CliRunError("Could not start the AI CLI."));
    });
    child.on("close", () => {
      clearTimeout(timeout);
      clearTimeout(force);
      if (buffer.trim()) onLine(buffer);
      if (error) reject(error);
      else resolve();
    });
    child.stdin!.end(stdin);
  });
}

// ---- Grok and Antigravity (ACP) ------------------------------------------------------

export interface AcpPlanResult {
  readonly text: string;
  /** Grok rotates its tokens; set when auth.json changed during the call. */
  readonly refreshedCredential: string | null;
}

/**
 * One ACP prompt with the screenshot (both agents accept images) and the
 * instruction. No tools, MCP servers, or saved session.
 */
export async function runAcpPlan(provider: "grok" | "antigravity", credential: string, req: PlanRequest, o: RuntimeOptions): Promise<AcpPlanResult> {
  validateCredential(provider, credential);
  const command = (o.commandFor ?? resolveAiCli)(provider);
  const home = await privateHome(o.root, provider + "-");
  const clean = provider === "grok" ? secretCleaner(grokSecrets(credential)) : (t: string) => t;
  let client: ReturnType<typeof startAcp> | null = null;
  try {
    let exe: CliCommand;
    let env: Record<string, string>;
    if (provider === "grok") {
      await prepareGrokHome(home, credential);
      const c = o.commandFor ? command : confinedGrok(command, home, true);
      exe = { executable: c.executable, args: [...c.args, "--no-auto-update", "agent", "stdio"] };
      env = grokEnvironment(home);
    } else {
      await prepareAntigravityHome(home, req.system);
      exe = { executable: command.executable, args: antigravityArgs(command, home) };
      env = antigravityEnvironment(home, command);
    }
    client = startAcp(exe.executable, [...exe.args], { cwd: home, env, ...(o.launch ? { launch: o.launch } : {}) });
    const caps = checkAcpInit(await client.request("initialize", ACP_INITIALIZE), provider === "antigravity" ? "oauth-personal" : null);
    const session = (await client.request("session/new", {
      cwd: home,
      mcpServers: [],
      ...(provider === "grok" ? { _meta: { agentProfile: GROK_AGENT_PROFILE } } : {}),
    })) as { sessionId?: unknown; configOptions?: unknown };
    if (typeof session?.sessionId !== "string") throw new CliRunError("The AI did not start a conversation.");
    const sessionId = session.sessionId;
    if (req.model && req.model !== "default") {
      if (provider === "grok") await client.request("session/set_model", { sessionId, modelId: req.model }).catch(() => undefined);
      else {
        const opt = (Array.isArray(session.configOptions) ? session.configOptions : []).find(
          (c: { category?: unknown; id?: unknown }) => c?.category === "model" && typeof c.id === "string",
        ) as { id: string } | undefined;
        if (opt) await client.request("session/set_config_option", { sessionId, configId: opt.id, value: req.model });
      }
    }
    // Grok takes the instructions in the prompt; Antigravity has them in its agent file.
    const prompt = [
      ...(caps.image ? [{ type: "image", mimeType: req.mediaType, data: Buffer.from(req.image).toString("base64") }] : []),
      { type: "text", text: (provider === "grok" ? req.system + "\n\n" : "") + "Current user message:\n" + req.text + (caps.image ? "" : "\n(No screenshot is available.)") },
    ];
    const result = (await client.request("session/prompt", { sessionId, prompt }, o.timeoutMs ?? 90_000)) as { stopReason?: unknown };
    const text = client.takeText();
    if (result?.stopReason !== "end_turn" && !text) throw new CliRunError("The AI stopped before answering.");
    await client.close();
    client = null;
    let refreshed: string | null = null;
    if (provider === "grok") {
      try {
        const file = join(home, ".grok", "auth.json");
        const st = await lstat(file);
        if (st.isFile() && !st.isSymbolicLink() && st.size <= 16 * 1024) {
          const updated = await readFile(file, "utf8");
          if (updated !== credential) {
            validateGrokCredential(updated);
            refreshed = updated;
          }
        }
      } catch {
        // Keep the old sign-in; the next call refreshes again.
      }
    }
    return { text: clean(text), refreshedCredential: refreshed };
  } finally {
    await client?.close();
    await rm(home, { recursive: true, force: true }).catch(() => {});
  }
}

function grokSecrets(credential: string): string[] {
  try {
    const auth = Object.values(JSON.parse(credential) as Record<string, Record<string, unknown>>)[0];
    return [auth?.key, auth?.refresh_token].filter((v): v is string => typeof v === "string");
  } catch {
    return [];
  }
}

// ---- OpenCode Zen, OpenRouter, local (OpenCode CLI) ------------------------------------

/** `opencode run` with the screenshot attached; returns the reply text. */
export async function runOpenCodePlan(provider: OpenCodeProvider, credential: string, req: PlanRequest, o: RuntimeOptions & { request?: typeof fetch }): Promise<string> {
  validateCredential(provider, credential);
  const saved = JSON.parse(credential) as { apiKey?: string; baseUrl?: string };
  let model = req.model && req.model !== "default" ? req.model : "";
  if (!model && provider === "local") model = (await listLocalModels(saved.baseUrl!, o.request))[0] ?? "";
  if (!model && provider !== "local") model = DEFAULT_MODEL[provider];
  if (!model) throw new CliRunError("The local model server has no models.");
  const command = (o.commandFor ?? resolveAiCli)(provider);
  const home = await privateHome(o.root, "opencode-");
  const clean = secretCleaner(saved.apiKey ? [saved.apiKey] : []);
  try {
    // OpenCode fetches ripgrep when none is on PATH; tools are denied, so a stub is enough.
    await mkdir(join(home, "bin"), { mode: 0o700 });
    const rg = await open(join(home, "bin", "rg"), "wx", 0o700);
    await rg.writeFile('#!/bin/sh\necho "ripgrep 15.1.0"\n');
    await rg.close();
    const image = join(home, req.mediaType === "image/png" ? "screen.png" : "screen.jpg");
    const f = await open(image, "wx", 0o600);
    await f.writeFile(req.image);
    await f.close();
    const env = isolatedCliEnv(home, command, {
      ...OPENCODE_ENV,
      OPENCODE_CONFIG_CONTENT: JSON.stringify(
        opencodePlanConfig(req.system, { provider, model, ...(saved.apiKey ? { apiKey: saved.apiKey } : {}), ...(saved.baseUrl ? { baseUrl: saved.baseUrl } : {}) }),
      ),
      ...(saved.apiKey ? { PH_PROVIDER_KEY: saved.apiKey } : {}),
    });
    env.PATH = join(home, "bin") + ":" + env.PATH;
    const providerID = provider === "opencode" ? "opencode" : provider;
    const args = [...command.args, "run", "--pure", "--format", "json", "-m", `${providerID}/${model}`, "--agent", "phoneharness", req.text, "-f", image];
    let text = "";
    let failed = false;
    await runLines(command, args, home, env, o, "", (line) => {
      let e: { type?: string; part?: { type?: string; text?: unknown; reason?: unknown }; error?: unknown };
      try {
        e = JSON.parse(line);
      } catch {
        return;
      }
      if (e.type === "text" && e.part?.type === "text" && typeof e.part.text === "string") text += e.part.text;
      if (e.type === "error" || e.error) failed = true;
    });
    if (!text) throw new CliRunError(failed ? "The AI could not answer. Check the account and model." : "The AI stopped before answering.");
    return clean(text);
  } finally {
    await rm(home, { recursive: true, force: true }).catch(() => {});
  }
}
