/**
 * Process execution for provider CLIs. Structurally the same as the Desktop_App's
 * ProcessRunner, so the app passes its runner in and tests pass a mock.
 */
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
  onLine(listener: (line: string) => void): void;
  readonly exited: Promise<number | null>;
  kill(): void;
}

export interface CommandRunner {
  run(cmd: string, args: readonly string[], options?: RunOptions): Promise<RunResult>;
  start(cmd: string, args: readonly string[], options?: RunOptions): LongRunningProcess;
}

/** Local origin the tunnel forwards to. Always loopback, never localhost (IPv6 ambiguity). */
export function localOrigin(port: number): string {
  return `http://127.0.0.1:${port}`;
}

export function portOf(url: string): number | null {
  try {
    const u = new URL(url);
    if (u.hostname !== "127.0.0.1" && u.hostname !== "localhost" && u.hostname !== "::1" && u.hostname !== "[::1]") return null;
    const p = Number(u.port || (u.protocol === "https:" ? 443 : 80));
    return Number.isInteger(p) ? p : null;
  } catch {
    return null;
  }
}

/** Waits for a line matching `pick`, the process exiting, or a timeout. */
export function waitForLine<T>(
  proc: LongRunningProcess,
  pick: (line: string) => T | null,
  timeoutMs: number,
): Promise<T | "exited" | "timeout"> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: T | "exited" | "timeout") => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        resolve(v);
      }
    };
    const timer = setTimeout(() => finish("timeout"), timeoutMs);
    proc.onLine((line) => {
      const v = pick(line);
      if (v !== null) finish(v);
    });
    void proc.exited.then(() => finish("exited"));
  });
}
