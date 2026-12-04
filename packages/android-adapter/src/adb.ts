/**
 * Thin adb runner. Every call is an argument array (never a host shell string), has a
 * timeout, and returns stdout as raw bytes so screenshots survive intact.
 */
import { spawn } from "node:child_process";

export interface AdbResult {
  readonly code: number | null;
  readonly stdout: Buffer;
  readonly stderr: string;
  readonly timedOut: boolean;
}

export interface AdbExec {
  (args: readonly string[], timeoutMs: number): Promise<AdbResult>;
}

const MAX_STDOUT = 32 * 1024 * 1024;

export function createAdbExec(adbPath = "adb"): AdbExec {
  return (args, timeoutMs) =>
    new Promise((resolve) => {
      const child = spawn(adbPath, args, { stdio: ["ignore", "pipe", "pipe"] });
      const chunks: Buffer[] = [];
      let size = 0;
      let stderr = "";
      let timedOut = false;
      child.stdout.on("data", (d: Buffer) => {
        size += d.length;
        if (size <= MAX_STDOUT) chunks.push(d);
      });
      child.stderr.on("data", (d: Buffer) => {
        if (stderr.length < 64 * 1024) stderr += d.toString();
      });
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
      }, timeoutMs);
      const done = (code: number | null) => {
        clearTimeout(timer);
        resolve({ code, stdout: Buffer.concat(chunks), stderr, timedOut });
      };
      child.on("error", () => done(null));
      child.on("close", done);
    });
}

/** Default adb location from the Android SDK on macOS, falling back to PATH. */
export function defaultAdbPath(home = process.env.HOME ?? ""): string {
  return process.env.ADB ?? (home ? `${home}/Library/Android/sdk/platform-tools/adb` : "adb");
}

export interface AdbDevice {
  readonly serial: string;
  /** "device" (authorized), "unauthorized", "offline", "no permissions", ... */
  readonly state: string;
  /** True when listed with a usb: transport, i.e. connected by cable rather than Wi-Fi. */
  readonly usb: boolean;
  readonly model: string | null;
}

/** Parses `adb devices -l`. */
export function parseAdbDevices(text: string): AdbDevice[] {
  const out: AdbDevice[] = [];
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("List of devices") || t.startsWith("*")) continue;
    const [serial, state, ...rest] = t.split(/\s+/);
    if (!serial || !state) continue;
    const fields = Object.fromEntries(rest.filter((r) => r.includes(":")).map((r) => [r.slice(0, r.indexOf(":")), r.slice(r.indexOf(":") + 1)]));
    // Wi-Fi debugging serials look like ip:port or adb-XXXX._adb-tls-connect._tcp.
    const wireless = /:\d+$/.test(serial) || serial.includes("._adb-tls-");
    out.push({ serial, state, usb: !wireless && "usb" in fields, model: fields.model ?? null });
  }
  return out;
}

/** Only printable ASCII can be typed with `input text`. */
export const TYPABLE = /^[\x20-\x7E]+$/;

/**
 * Builds the device-shell argument for `input text`. adb joins shell arguments into
 * one device command line, so the text is single-quoted for the device shell, and
 * spaces become %s as `input text` requires.
 */
export function inputTextArg(value: string): string {
  if (!TYPABLE.test(value)) throw new Error("only printable ASCII text can be typed on Android");
  const encoded = value.replace(/ /g, "%s");
  return `'${encoded.replace(/'/g, `'\\''`)}'`;
}
