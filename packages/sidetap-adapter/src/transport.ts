/**
 * Line-delimited JSON transport to the Python SideTap bridge (bridge/sidetap_bridge.py).
 * The bridge is a child process on stdio, so there is no network listener.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type BridgeReply =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: { readonly code: string; readonly detail?: string } };

/** Why a request got no bridge reply. "lost" means it may have been delivered. */
export type TransportFailure = "not-running" | "timeout" | "lost";

export class TransportError extends Error {
  constructor(readonly failure: TransportFailure) {
    super(`bridge transport ${failure}`);
  }
}

export interface BridgeTransport {
  /** Rejects with TransportError when no reply arrives. */
  request(op: string, args?: Record<string, unknown>, timeoutMs?: number): Promise<BridgeReply>;
  close(): Promise<void>;
  readonly running: boolean;
}

/** Repo root, computed only when a path is not given (import.meta is unavailable in CJS bundles). */
function repoRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
}

export interface SpawnBridgeOptions {
  /** Python interpreter. Defaults to the spike venv. */
  readonly python?: string;
  readonly script?: string;
  /** Shared with run_sidetap.py so the viewer and Room see the same owner and STOP. */
  readonly stateDir?: string;
  readonly wdaPort?: number;
  readonly mjpegPort?: number;
  readonly defaultTimeoutMs?: number;
  /** Receives bridge stderr lines. Never forwarded to Viewers. */
  readonly onStderr?: (line: string) => void;
}

interface Waiter {
  readonly resolve: (r: BridgeReply) => void;
  readonly reject: (e: TransportError) => void;
  readonly timer: NodeJS.Timeout;
}

export class ProcessBridgeTransport implements BridgeTransport {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly waiters = new Map<number, Waiter>();
  private nextId = 1;
  private buffer = "";
  private alive = true;
  private readonly exited: Promise<void>;
  private readonly defaultTimeoutMs: number;

  constructor(options: SpawnBridgeOptions = {}) {
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 45_000;
    const python = options.python ?? join(repoRoot(), ".spike/sidetap-venv/bin/python");
    const script = options.script ?? join(repoRoot(), "packages/sidetap-adapter/bridge/sidetap_bridge.py");
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      DO_NOT_TRACK: "1",
      NO_PROXY: "127.0.0.1,localhost",
      PYTHONUNBUFFERED: "1",
    };
    for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"]) {
      delete env[key];
    }
    if (options.stateDir) env.SIDETAP_STATE_DIR = options.stateDir;
    if (options.wdaPort) env.WDA_PORT = String(options.wdaPort);
    if (options.mjpegPort) env.MJPEG_PORT = String(options.mjpegPort);
    this.child = spawn(python, [script], { env, stdio: ["pipe", "pipe", "pipe"] });
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk: string) => this.onData(chunk));
    let errBuf = "";
    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (chunk: string) => {
      errBuf += chunk;
      const lines = errBuf.split("\n");
      errBuf = lines.pop() ?? "";
      for (const l of lines) options.onStderr?.(l);
    });
    this.exited = new Promise((done) => {
      const finish = () => {
        this.alive = false;
        for (const [id, w] of this.waiters) {
          clearTimeout(w.timer);
          w.reject(new TransportError("lost"));
          this.waiters.delete(id);
        }
        done();
      };
      this.child.once("exit", finish);
      this.child.once("error", finish);
    });
  }

  get running(): boolean {
    return this.alive;
  }

  request(op: string, args: Record<string, unknown> = {}, timeoutMs = this.defaultTimeoutMs): Promise<BridgeReply> {
    if (!this.alive || !this.child.stdin.writable) return Promise.reject(new TransportError("not-running"));
    const id = this.nextId++;
    return new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(id);
        reject(new TransportError("timeout"));
      }, timeoutMs);
      this.waiters.set(id, { resolve: resolvePromise, reject, timer });
      this.child.stdin.write(JSON.stringify({ id, op, args }) + "\n");
    });
  }

  /** Closes stdin; the bridge releases ownership it acquired and exits. */
  async close(): Promise<void> {
    if (!this.alive) return;
    this.child.stdin.end();
    const killTimer = setTimeout(() => this.child.kill("SIGTERM"), 65_000);
    await this.exited;
    clearTimeout(killTimer);
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    const lines = this.buffer.split("\n");
    this.buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      let msg: { id?: unknown; ok?: unknown; value?: unknown; error?: { code?: unknown; detail?: unknown } };
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (typeof msg.id !== "number") continue;
      const waiter = this.waiters.get(msg.id);
      if (!waiter) continue; // late reply after a timeout
      this.waiters.delete(msg.id);
      clearTimeout(waiter.timer);
      if (msg.ok === true) {
        waiter.resolve({ ok: true, value: msg.value });
      } else {
        const code = typeof msg.error?.code === "string" ? msg.error.code : "unknown";
        const detail = typeof msg.error?.detail === "string" ? msg.error.detail : undefined;
        waiter.resolve({ ok: false, error: detail === undefined ? { code } : { code, detail } });
      }
    }
  }
}
