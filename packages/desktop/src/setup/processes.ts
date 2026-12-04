/** Process execution for setup verifiers, behind an interface so tests can fake it. */
import { spawn } from "node:child_process";

export interface RunResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}

export interface RunOptions {
  readonly env?: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
}

export interface LongRunningProcess {
  /** Called for each stdout or stderr line. */
  onLine(listener: (line: string) => void): void;
  readonly exited: Promise<number | null>;
  kill(): void;
}

export interface ProcessRunner {
  run(cmd: string, args: readonly string[], options?: RunOptions): Promise<RunResult>;
  start(cmd: string, args: readonly string[], options?: RunOptions): LongRunningProcess;
}

const MAX_OUTPUT = 4 * 1024 * 1024;

export const nodeProcessRunner: ProcessRunner = {
  run(cmd, args, options = {}) {
    return new Promise((resolve) => {
      const child = spawn(cmd, args, { env: { ...process.env, ...options.env }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      let timedOut = false;
      child.stdout.on("data", (d: Buffer) => {
        if (stdout.length < MAX_OUTPUT) stdout += d.toString();
      });
      child.stderr.on("data", (d: Buffer) => {
        if (stderr.length < MAX_OUTPUT) stderr += d.toString();
      });
      const timer = options.timeoutMs
        ? setTimeout(() => {
            timedOut = true;
            child.kill("SIGTERM");
          }, options.timeoutMs)
        : null;
      const done = (code: number | null) => {
        if (timer) clearTimeout(timer);
        resolve({ code, stdout, stderr, timedOut });
      };
      child.on("error", () => done(null));
      child.on("close", done);
    });
  },
  start(cmd, args, options = {}) {
    const child = spawn(cmd, args, { env: { ...process.env, ...options.env }, stdio: ["ignore", "pipe", "pipe"] });
    const listeners: ((line: string) => void)[] = [];
    const pipe = (stream: NodeJS.ReadableStream) => {
      let buf = "";
      stream.on("data", (d: Buffer) => {
        buf += d.toString();
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const l of lines) for (const fn of listeners) fn(l);
      });
    };
    pipe(child.stdout);
    pipe(child.stderr);
    const exited = new Promise<number | null>((resolve) => {
      child.on("error", () => resolve(null));
      child.on("close", resolve);
    });
    return {
      onLine: (fn) => listeners.push(fn),
      exited,
      kill: () => child.kill("SIGTERM"),
    };
  },
};
