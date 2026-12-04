/**
 * Removes stored secret values from log lines, provider error details, and payloads
 * before they leave the process (Requirements 4.11, 10.2).
 */

export const REDACTED = "[redacted]";

export class Redactor {
  private secrets: string[] = [];

  constructor(secrets: readonly string[] = []) {
    this.setSecrets(secrets);
  }

  /** Replaces the known secrets. Longest first, so a secret containing another is fully removed. */
  setSecrets(secrets: readonly string[]): void {
    this.secrets = [...new Set(secrets.filter((s) => s.length > 0))].sort((a, b) => b.length - a.length);
  }

  addSecret(secret: string): void {
    this.setSecrets([...this.secrets, secret]);
  }

  redact(text: string): string {
    let out = text;
    for (const s of this.secrets) out = out.split(s).join(REDACTED);
    return out;
  }

  /** Redacts every string inside a JSON-like value, including object keys. */
  redactDeep<T>(value: T): T {
    const walk = (v: unknown): unknown => {
      if (typeof v === "string") return this.redact(v);
      if (Array.isArray(v)) return v.map(walk);
      if (v instanceof Uint8Array) return v;
      if (v && typeof v === "object") {
        return Object.fromEntries(Object.entries(v).map(([k, x]) => [this.redact(k), walk(x)]));
      }
      return v;
    };
    return walk(value) as T;
  }

  /** True when any known secret appears in the serialized value. */
  containsSecret(value: unknown): boolean {
    const text = typeof value === "string" ? value : JSON.stringify(value) ?? "";
    return this.secrets.some((s) => text.includes(s));
  }
}

export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogSink = (level: LogLevel, line: string) => void;

export interface Logger {
  log(level: LogLevel, message: string, fields?: Record<string, unknown>): void;
}

/** Every line passes through the Redactor before it reaches the sink. */
export function createRedactingLogger(redactor: Redactor, sink: LogSink): Logger {
  return {
    log(level, message, fields) {
      const suffix = fields ? " " + JSON.stringify(fields) : "";
      sink(level, redactor.redact(message + suffix));
    },
  };
}
