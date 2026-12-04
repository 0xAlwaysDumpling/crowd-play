/**
 * "Connect your AI" for subscriptions, OpenCode, OpenRouter, and local models.
 * The vendor CLIs own sign-in:
 *   Claude:      `claude setup-token` prints a sign-in URL, takes the code the browser
 *                shows, then prints a long-lived token (sk-ant-oat01-…).
 *   ChatGPT:     `codex login --device-auth` prints a URL and a device code, then
 *                writes auth.json once the Host approves in the browser.
 *   Grok:        `grok login --device-auth` (sandboxed) prints a URL and code, then
 *                writes auth.json.
 *   Antigravity: agy's ACP `authenticate` opens Google sign-in itself and keeps the
 *                result in the system keyring; this app stores only a link.
 * OpenCode Zen and OpenRouter take the Host's API key (validated first); a local
 * model takes a loopback server URL. Those three run through the OpenCode CLI.
 * CLIs run with a private temporary HOME, so the Host's own CLI sign-ins are never
 * read or changed. Credentials go to the encrypted CredentialStore. Raw CLI output
 * never leaves this module.
 */
import { lstat, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  ACP_INITIALIZE,
  ANTIGRAVITY_LINK,
  type AcpClient,
  antigravityArgs,
  antigravityEnvironment,
  checkAcpInit,
  confinedGrok,
  grokEnvironment,
  prepareAntigravityHome,
  startAcp,
  validGrokUrl,
  validateAntigravityCredential,
  validateGrokCredential,
} from "./acp.js";
import { AI_SUBSCRIPTIONS, type AiSubscriptionId, CONNECT_KIND, type CliCommand, SUBSCRIPTION_LABEL, aiCliInstalled, isolatedCliEnv, resolveAiCli } from "./cli.js";
import { listLocalModels, normalizeLocalBaseUrl, validateOpenRouterKey, validateZenKey } from "./opencode.js";

export type AiConnectionStatus = "disconnected" | "starting" | "pending" | "connected" | "error";

export interface AiConnectionState {
  readonly provider: AiSubscriptionId;
  readonly status: AiConnectionStatus;
  readonly installed: boolean;
  /** The page to open for sign-in; only the vendor's own sign-in pages. */
  readonly verificationUrl?: string;
  /** ChatGPT or Grok device code to enter on the sign-in page. */
  readonly userCode?: string;
  /** Claude: the Host pastes the code the browser shows back into the app. */
  readonly needsCode?: boolean;
  readonly message?: string;
}

export interface SubscriptionSecrets {
  get(providerId: AiSubscriptionId): Promise<string | null>;
  set(providerId: AiSubscriptionId, value: string): Promise<void>;
  delete(providerId: AiSubscriptionId): Promise<void>;
}

export interface AiLogin {
  readonly done: Promise<string>;
  submit(code: string): void;
  cancel(): Promise<void>;
}

export type LoginProgress = Pick<AiConnectionState, "verificationUrl" | "userCode">;
export type AiLoginFactory = (provider: AiSubscriptionId, progress: (p: LoginProgress) => void) => Promise<AiLogin>;

export function parseSubscription(value: unknown): AiSubscriptionId {
  if (!AI_SUBSCRIPTIONS.includes(value as AiSubscriptionId)) throw new Error("Unknown AI subscription.");
  return value as AiSubscriptionId;
}

export function validLoginUrl(provider: AiSubscriptionId, value: string): boolean {
  if (provider === "grok") return validGrokUrl(value);
  if (provider !== "chatgpt" && provider !== "claude") return false;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port) return false;
    return provider === "chatgpt"
      ? url.hostname === "auth.openai.com" && url.pathname === "/codex/device"
      : (url.hostname === "claude.com" || url.hostname === "claude.ai") && url.pathname.includes("oauth");
  } catch {
    return false;
  }
}

/** Throws unless the credential has the shape the CLI produces. */
export function validateCredential(provider: AiSubscriptionId, credential: string): void {
  if (provider === "grok") return validateGrokCredential(credential);
  if (provider === "antigravity") return validateAntigravityCredential(credential);
  if (Buffer.byteLength(credential) > 16 * 1024) throw new Error("Credential too large");
  const parsed = JSON.parse(credential) as Record<string, unknown>;
  if (provider === "opencode" || provider === "openrouter") {
    if (parsed.version !== 1 || parsed.kind !== "api-key" || typeof parsed.apiKey !== "string" || !parsed.apiKey.trim() || /[\r\n]/.test(parsed.apiKey)) {
      throw new Error("Invalid API key credential");
    }
    return;
  }
  if (provider === "local") {
    if (parsed.version !== 1 || parsed.kind !== "local" || normalizeLocalBaseUrl(parsed.baseUrl) !== parsed.baseUrl) throw new Error("Invalid local model connection");
    return;
  }
  if (provider === "claude") {
    if (parsed.version !== 1 || parsed.kind !== "oauth_token" || typeof parsed.token !== "string" || !/^sk-ant-oat01-[A-Za-z0-9_-]{40,}$/.test(parsed.token)) {
      throw new Error("Invalid Claude credential");
    }
    return;
  }
  const tokens = parsed.tokens as Record<string, unknown> | undefined;
  if (parsed.auth_mode !== "chatgpt" || typeof tokens?.access_token !== "string" || !tokens.access_token || typeof tokens.refresh_token !== "string" || !tokens.refresh_token) {
    throw new Error("Invalid ChatGPT credential");
  }
}

/** Every secret string inside a stored credential, for redaction. */
export function credentialSecrets(provider: AiSubscriptionId, credential: string): string[] {
  try {
    const parsed = JSON.parse(credential) as Record<string, unknown>;
    if (provider === "claude") return typeof parsed.token === "string" ? [parsed.token] : [];
    if (provider === "opencode" || provider === "openrouter") return typeof parsed.apiKey === "string" ? [parsed.apiKey] : [];
    if (provider === "grok") {
      const auth = Object.values(parsed)[0] as Record<string, unknown> | undefined;
      return [auth?.key, auth?.refresh_token].filter((v): v is string => typeof v === "string" && v.length >= 8);
    }
    if (provider !== "chatgpt") return [];
    return Object.values((parsed.tokens as Record<string, unknown>) ?? {}).filter((v): v is string => typeof v === "string" && v.length >= 16);
  } catch {
    return [];
  }
}

export function loginCommand(provider: AiSubscriptionId): CliCommand {
  const c = resolveAiCli(provider);
  const args = provider === "claude" ? ["setup-token"] : provider === "grok" ? ["--no-auto-update", "login", "--device-auth"] : ["-c", 'cli_auth_credentials_store="file"', "login", "--device-auth"];
  return { ...c, args: [...c.args, ...args] };
}

export function parseLoginOutput(provider: AiSubscriptionId, raw: string): LoginProgress & { credential?: string } {
  const clean = raw.replace(/\x1b\[[0-9;?]*[a-zA-Z]|\x1b\][^\x07]*\x07/g, "");
  const urls = clean.match(/https:\/\/[^\s\x00-\x1f]+/g) ?? [];
  const verificationUrl = urls.find((u) => validLoginUrl(provider, u));
  if (provider === "claude") {
    const token = /(sk-ant-oat01-[A-Za-z0-9_-]{40,})[\s\x00-\x1f]/.exec(clean)?.[1];
    return { ...(verificationUrl ? { verificationUrl } : {}), ...(token ? { credential: JSON.stringify({ version: 1, kind: "oauth_token", token }) } : {}) };
  }
  if (provider === "grok") {
    const code = /(?:Confirm this code in your browser|Then enter this code):\s*\n\s*([A-Za-z0-9-]{4,32})(?=\s)/.exec(clean)?.[1];
    return { ...(verificationUrl ? { verificationUrl } : {}), ...(code ? { userCode: code } : {}) };
  }
  const userCode = /\b([A-Z0-9]{3,10}-[A-Z0-9]{3,10})\b/.exec(
    clean
      .split("\n")
      .filter((l) => !l.includes("https://"))
      .join("\n"),
  )?.[1];
  return { ...(verificationUrl ? { verificationUrl } : {}), ...(userCode ? { userCode } : {}) };
}

/** The pieces of node-pty this module uses, so tests can drive a fake terminal. */
export interface Pty {
  onData(cb: (data: string) => void): void;
  onExit(cb: (e: { exitCode: number }) => void): void;
  write(data: string): void;
  kill(): void;
}
export type PtySpawn = (file: string, args: string[], options: { name: string; cols: number; rows: number; cwd: string; env: Record<string, string> }) => Pty;

async function nodePtySpawn(): Promise<PtySpawn> {
  const pty = await import("node-pty");
  return (file, args, options) => {
    const t = pty.spawn(file, args, options);
    return { onData: (cb) => void t.onData(cb), onExit: (cb) => void t.onExit(cb), write: (d) => t.write(d), kill: () => t.kill() };
  };
}

export interface LocalLoginOptions {
  readonly commandFor?: (provider: AiSubscriptionId) => CliCommand;
  readonly spawnPty?: PtySpawn;
  readonly timeoutMs?: number;
  readonly pollMs?: number;
  /** Antigravity's ACP login; replaced in tests. */
  readonly antigravity?: (home: string, signal: AbortSignal, pending: () => void) => Promise<void>;
}

/**
 * Antigravity sign-in: agy opens Google sign-in in the browser and keeps the result in
 * the system keyring. Then a fresh agy process must reuse it before the app links it.
 */
export async function antigravityLogin(root: string, signal: AbortSignal, pending: () => void, commandFor = resolveAiCli): Promise<void> {
  const once = async (interactive: boolean): Promise<void> => {
    const home = await mkdtemp(join(root, "agy-"));
    let client: AcpClient | null = null;
    const stop = () => void client?.close();
    signal.addEventListener("abort", stop, { once: true });
    try {
      const command = commandFor("antigravity");
      await prepareAntigravityHome(home);
      client = startAcp(command.executable, antigravityArgs(command, home), { cwd: home, env: antigravityEnvironment(home, command, interactive) });
      checkAcpInit(await client.request("initialize", ACP_INITIALIZE), "oauth-personal");
      if (interactive) {
        pending();
        await client.request("authenticate", { methodId: "oauth-personal" }, 15 * 60_000);
      }
      // Model discovery never starts a sign-in; it fails if agy is not signed in.
      await client.request("session/new", { cwd: home, mcpServers: [] });
    } finally {
      signal.removeEventListener("abort", stop);
      await client?.close();
      await rm(home, { recursive: true, force: true });
    }
  };
  await mkdir(root, { recursive: true, mode: 0o700 });
  await once(true);
  signal.throwIfAborted();
  await once(false);
}

export function createLocalAiLogin(root: string, o: LocalLoginOptions = {}): AiLoginFactory {
  const commandFor = o.commandFor ?? loginCommand;
  return async (provider, progress) => {
    if (provider === "antigravity") {
      const abort = new AbortController();
      const done = (o.antigravity ?? ((h, sig, p) => antigravityLogin(h, sig, p)))(root, abort.signal, () => progress({})).then(() => ANTIGRAVITY_LINK);
      void done.catch(() => {});
      return {
        done,
        submit() {
          throw new Error("Complete sign-in in your browser.");
        },
        async cancel() {
          abort.abort();
          await done.catch(() => {});
        },
      };
    }
    if (CONNECT_KIND[provider] !== "cli-login") throw new Error("This account connects with a key or URL.");
    await mkdir(root, { recursive: true, mode: 0o700 });
    const home = await mkdtemp(join(root, "login-"));
    await mkdir(join(home, ".codex"), { mode: 0o700 });
    await mkdir(join(home, ".claude"), { mode: 0o700 });
    await mkdir(join(home, ".grok"), { mode: 0o700 });
    let terminal: Pty;
    try {
      let command = commandFor(provider);
      // BROWSER=echo: the CLI prints the URL instead of opening a browser itself; the
      // app opens only validated sign-in pages. Grok runs sandboxed with its own env.
      let env = isolatedCliEnv(home, command, { TERM: "xterm-256color", BROWSER: "echo" });
      if (provider === "grok") {
        if (!o.commandFor) command = confinedGrok(command, home);
        env = grokEnvironment(home);
      }
      const spawnPty = o.spawnPty ?? (await nodePtySpawn());
      terminal = spawnPty(command.executable, [...command.args], { name: "xterm-256color", cols: 2000, rows: 50, cwd: home, env });
    } catch {
      await rm(home, { recursive: true, force: true });
      throw new Error("Could not start the sign-in.");
    }
    let resolve!: (v: string) => void;
    let reject!: (e: Error) => void;
    const done = new Promise<string>((y, n) => {
      resolve = y;
      reject = n;
    });
    void done.catch(() => {});
    let exited = false;
    let exitCode: number | undefined;
    let resolveExit!: () => void;
    const exit = new Promise<void>((y) => (resolveExit = y));
    let finishing: Promise<void> | undefined;
    let timer: NodeJS.Timeout | undefined;
    let submitTimer: NodeJS.Timeout | undefined;
    let buffer = "";
    let previous = "";
    const finish = (credential?: string): Promise<void> => {
      finishing ??= (async () => {
        clearTimeout(timer);
        clearTimeout(submitTimer);
        clearTimeout(deadline);
        if (!exited) {
          try {
            terminal.kill();
          } catch {
            // Already exited.
          }
          await Promise.race([exit, new Promise<void>((y) => setTimeout(y, 1500))]);
        }
        buffer = "";
        try {
          await rm(home, { recursive: true, force: true });
          if (credential) {
            validateCredential(provider, credential);
            resolve(credential);
          } else reject(new Error("Sign-in ended."));
        } catch {
          reject(new Error("Sign-in could not finish."));
        }
      })();
      return finishing;
    };
    const deadline = setTimeout(() => void finish(), o.timeoutMs ?? 15 * 60_000);
    terminal.onData((data) => {
      if (finishing) return;
      buffer = (buffer + data).slice(-64 * 1024);
      const parsed = parseLoginOutput(provider, buffer);
      if (parsed.credential) {
        void finish(parsed.credential);
        return;
      }
      const safe: LoginProgress = {
        ...(parsed.verificationUrl ? { verificationUrl: parsed.verificationUrl } : {}),
        ...(parsed.userCode ? { userCode: parsed.userCode } : {}),
      };
      if (safe.verificationUrl && (provider === "claude" || safe.userCode)) {
        const sig = JSON.stringify(safe);
        if (sig !== previous) {
          previous = sig;
          progress(safe);
        }
      }
    });
    terminal.onExit((e) => {
      exited = true;
      exitCode = e.exitCode;
      resolveExit();
    });
    const poll = async (): Promise<void> => {
      if (finishing) return;
      // Codex writes auth.json while running; Grok's is read only after a clean exit.
      if (provider === "chatgpt" || (provider === "grok" && exited && exitCode === 0)) {
        try {
          const file = join(home, provider === "grok" ? ".grok" : ".codex", "auth.json");
          const st = await lstat(file);
          if (!st.isFile() || st.isSymbolicLink() || st.size > 16 * 1024) throw new Error("bad file");
          const credential = await readFile(file, "utf8");
          validateCredential(provider, credential);
          await finish(credential);
          return;
        } catch {
          // The CLI may still be writing; only this private login directory is read.
        }
      }
      if (exited) {
        await finish();
        return;
      }
      timer = setTimeout(() => void poll(), o.pollMs ?? 300);
    };
    void poll();
    return {
      done,
      submit(code) {
        if (provider !== "claude" || finishing || exited || submitTimer) throw new Error("Sign-in is not waiting for a code.");
        terminal.write(`${code}\r`);
        // Claude's input can treat code + Enter as one paste; press Enter again once
        // the field has rendered.
        submitTimer = setTimeout(() => {
          submitTimer = undefined;
          if (finishing || exited) return;
          try {
            terminal.write("\r");
          } catch {
            void finish();
          }
        }, 1000);
      },
      cancel: () => finish(),
    };
  };
}

/** Key and server checks; replaced in tests. */
export interface KeyChecks {
  readonly zen?: (key: string) => Promise<string | undefined>;
  readonly openrouter?: (key: string) => Promise<string | undefined>;
  readonly localModels?: (baseUrl: string) => Promise<string[]>;
}

/**
 * The connection state machine the "Connect your AI" dialog shows. One sign-in runs at a
 * time. Credentials are written only after validation.
 */
export class AiConnections {
  private readonly states = new Map<AiSubscriptionId, AiConnectionState>();
  private active: { provider: AiSubscriptionId; cancelled: boolean; login?: AiLogin; work: Promise<void> } | undefined;

  constructor(
    private readonly secrets: SubscriptionSecrets,
    private readonly factory: AiLoginFactory,
    /** Opens the sign-in page when the Host asks (it is not opened automatically). */
    private readonly openBrowser: (url: string) => Promise<void>,
    private readonly onChange: () => void,
    private readonly installed: (p: AiSubscriptionId) => boolean = aiCliInstalled,
    private readonly onConnected: (p: AiSubscriptionId, credential: string) => void = () => {},
    private readonly checks: KeyChecks = {},
  ) {}

  private validating = false;

  async status(): Promise<AiConnectionState[]> {
    return Promise.all(
      AI_SUBSCRIPTIONS.map(async (provider): Promise<AiConnectionState> => {
        const installed = this.installed(provider);
        const s = this.states.get(provider);
        if (s && s.status !== "connected") return { ...s, installed };
        try {
          const has = (await this.secrets.get(provider)) !== null;
          if (!installed) {
            return { provider, installed, status: has ? "error" : "disconnected", message: `Install ${SUBSCRIPTION_LABEL[provider].cli} to use ${SUBSCRIPTION_LABEL[provider].product}: ${SUBSCRIPTION_LABEL[provider].install}` };
          }
          return { provider, installed, status: has ? "connected" : "disconnected" };
        } catch {
          return { provider, installed, status: "error", message: `Sign in to ${SUBSCRIPTION_LABEL[provider].product} again to keep using it.` };
        }
      }),
    );
  }

  /** OpenCode Zen or OpenRouter: validates the key, then saves it. */
  async saveKey(value: unknown, key: unknown): Promise<{ ok: boolean; message?: string }> {
    const provider = parseSubscription(value);
    if (provider !== "opencode" && provider !== "openrouter") return { ok: false, message: "This account does not use an API key." };
    const k = typeof key === "string" ? key.trim() : "";
    if (!k || k.length > 4096 || /[\r\n\s]/.test(k)) return { ok: false, message: "Paste the whole API key." };
    if (!this.installed(provider)) return { ok: false, message: `${SUBSCRIPTION_LABEL[provider].product} runs through OpenCode, which is not installed. Install it and check again.` };
    if (this.validating) return { ok: false, message: "Validation is already in progress." };
    this.validating = true;
    try {
      const error = await (provider === "opencode" ? (this.checks.zen ?? validateZenKey) : (this.checks.openrouter ?? validateOpenRouterKey))(k);
      if (error) return { ok: false, message: error };
      const credential = JSON.stringify({ version: 1, kind: "api-key", apiKey: k });
      await this.secrets.set(provider, credential);
      this.onConnected(provider, credential);
      this.states.delete(provider);
      this.onChange();
      return { ok: true };
    } catch {
      return { ok: false, message: "Could not save the API key. Please retry." };
    } finally {
      this.validating = false;
    }
  }

  /** A local OpenAI-compatible server (Ollama, LM Studio, vLLM) on this Mac. */
  async connectLocal(raw: unknown): Promise<{ ok: boolean; message?: string }> {
    const baseUrl = normalizeLocalBaseUrl(raw);
    if (!baseUrl) return { ok: false, message: "Enter a loopback URL such as http://127.0.0.1:11434/v1." };
    if (!this.installed("local")) return { ok: false, message: "OpenCode is not installed. Install it and check again." };
    let models: string[];
    try {
      models = await (this.checks.localModels ?? listLocalModels)(baseUrl);
    } catch {
      return { ok: false, message: "Could not reach a model server at that URL. Start it and retry." };
    }
    if (!models.length) return { ok: false, message: "The server has no models. Pull or load a model and retry." };
    try {
      const credential = JSON.stringify({ version: 1, kind: "local", baseUrl });
      await this.secrets.set("local", credential);
      this.onConnected("local", credential);
      this.states.delete("local");
      this.onChange();
      return { ok: true };
    } catch {
      return { ok: false, message: "Could not save the connection. Try connecting again." };
    }
  }

  async start(value: unknown): Promise<void> {
    const provider = parseSubscription(value);
    if (CONNECT_KIND[provider] !== "cli-login") throw new Error("This account connects with a key or URL.");
    if (!this.installed(provider)) {
      this.set(provider, { status: "error", message: `${SUBSCRIPTION_LABEL[provider].cli} is not installed. Run ${SUBSCRIPTION_LABEL[provider].install}, then try again.` });
      return;
    }
    if (this.active) {
      if (this.active.provider === provider) return;
      await this.cancel();
    }
    const entry: { provider: AiSubscriptionId; cancelled: boolean; login?: AiLogin; work: Promise<void> } = { provider, cancelled: false, work: Promise.resolve() };
    this.active = entry;
    this.set(provider, { status: "starting" });
    entry.work = (async () => {
      try {
        entry.login = await this.factory(provider, (p) => {
          if (entry.cancelled || this.active !== entry) return;
          if (p.verificationUrl && !validLoginUrl(provider, p.verificationUrl)) return;
          this.set(provider, { status: "pending", ...p, ...(provider === "claude" ? { needsCode: true } : {}) });
        });
        if (entry.cancelled) {
          await entry.login.cancel();
          return;
        }
        const credential = await entry.login.done;
        if (entry.cancelled) return;
        validateCredential(provider, credential);
        await this.secrets.set(provider, credential);
        this.onConnected(provider, credential);
        this.set(provider, { status: "connected" });
      } catch {
        if (!entry.cancelled) {
          this.set(provider, {
            status: "error",
            message:
              provider === "antigravity"
                ? "Antigravity sign-in could not finish. Retry Connect and complete Google sign-in in your browser. If no browser opens, check that Antigravity CLI is up to date."
                : "Sign-in could not finish. Try again and complete the browser sign-in before it expires.",
          });
        }
      } finally {
        if (this.active === entry) this.active = undefined;
      }
    })();
  }

  submitCode(value: unknown, code: unknown): void {
    const provider = parseSubscription(value);
    const a = this.active;
    if (provider !== "claude" || a?.provider !== provider || a.cancelled || !a.login || typeof code !== "string") throw new Error("No Claude sign-in is waiting for a code.");
    const c = code.trim();
    if (!/^[A-Za-z0-9#_-]{8,512}$/.test(c)) throw new Error("That code does not look right. Copy the whole code from the browser.");
    a.login.submit(c);
    this.set(provider, { ...(this.states.get(provider) ?? { status: "pending" }), status: "pending", needsCode: false, message: "Checking the code…" });
  }

  async reopen(): Promise<void> {
    const a = this.active;
    const url = a && !a.cancelled ? this.states.get(a.provider)?.verificationUrl : undefined;
    if (!a || !url || !validLoginUrl(a.provider, url)) throw new Error("No sign-in page is open right now.");
    await this.openBrowser(url);
  }

  async cancel(): Promise<void> {
    const prev = this.active;
    if (!prev) return;
    prev.cancelled = true;
    await prev.login?.cancel();
    await prev.work;
    if (this.active === prev) this.active = undefined;
    this.states.delete(prev.provider);
    this.onChange();
  }

  async disconnect(value: unknown): Promise<void> {
    const provider = parseSubscription(value);
    if (this.active?.provider === provider) await this.cancel();
    await this.secrets.delete(provider);
    this.states.delete(provider);
    this.onChange();
  }

  close(): Promise<void> {
    return this.cancel();
  }

  private set(provider: AiSubscriptionId, s: Omit<AiConnectionState, "provider" | "installed">): void {
    this.states.set(provider, { provider, installed: true, ...s });
    this.onChange();
  }
}
