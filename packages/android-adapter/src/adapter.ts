/**
 * Android_Adapter: the Device_Adapter for Android phones over adb (Requirement 15.5,
 * 15.6). Runs in the Desktop_App process. Nothing is installed on the phone, and no
 * network listener is opened: adb talks to the phone over USB.
 *
 * Ownership follows control_owner's rules: an in-flight command blocks revoke and
 * release, and an unreadable ownership file fails closed. Like the iPhone lock, it only
 * protects cooperative clients; other adb clients and physical touches bypass it.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, existsSync, chmodSync } from "node:fs";
import { join } from "node:path";
import {
  type AdapterResult,
  type Clock,
  type CommandOperation,
  type CommandReceipt,
  type DeviceAdapter,
  type DeviceOperation,
  type Frame,
  type FrameSource,
  type Observation,
  type OwnerIdentity,
  type OwnershipState,
  type Point,
  type SwipeInput,
  coarsePixelHash,
  fail,
  ok,
  systemClock,
} from "@phone-harness/adapter-contract";
import { type AdbExec, type AdbResult, inputTextArg, parseAdbDevices, TYPABLE } from "./adb.js";
import { encodePng, parseRawScreencap, type RawFrame } from "./raw.js";
import { fingerprintNodes, parseKeyboardShown, parseLocked, parseUiNodes, parseWmSize, summarizeNodes } from "./ui.js";
import { createHash } from "node:crypto";
import { ScrcpyFrameSource, type ScrcpyOptions } from "./scrcpy.js";

export interface AndroidAdapterOptions {
  readonly adb: AdbExec;
  /** The phone's adb serial, chosen by setup. Null until setup selects a phone. */
  readonly serial: () => string | null;
  /** Private directory for the ownership and STOP files. */
  readonly stateDir: string;
  readonly clock?: Clock;
  readonly commandTimeoutMs?: number;
  readonly frameIntervalMs?: number;
  /**
   * Turns a raw capture into a small live-screen JPEG (e.g. scaled to 540 px wide by the
   * host's native image library). Without it, frames are full-size PNGs encoded here,
   * which is slow (about 0.5 frames a second on a 1080p phone).
   */
  readonly encodeFrame?: (frame: RawFrame) => Uint8Array | null;
  /**
   * Live video through the bundled scrcpy server and a host H.264 decoder: frames as
   * soon as the screen changes, at up to 30 a second. Screenshots are the fallback.
   */
  readonly video?: Omit<ScrcpyOptions, "adb" | "serial" | "clock">;
}

const COORD_MAX = 20_000;
const OWNER_FILE = "android-owner.json";
const STOP_FILE = "STOP";

function token(o: OwnerIdentity): string {
  return `${o.kind}:${o.id}`;
}

/**
 * Fraction of the screen's top rows left out of the pixel hash: the status bar clock
 * and battery change by themselves.
 */
const STATUS_BAR_FRACTION = 0.05;

interface DumpCache {
  readonly pixelHash: string;
  readonly fingerprint: string;
  readonly uiSummary: string;
}

export class AndroidAdapter implements DeviceAdapter {
  private readonly clock: Clock;
  private inFlight = false;
  /**
   * The last UI dump, keyed by a hash of the screen's pixels below the status bar. A
   * dump takes about 2.3 s and a raw screenshot about 0.6 s on the tested phone, so
   * when the pixels are unchanged the previous dump is reused.
   */
  private dumpCache: DumpCache | null = null;
  private screenSize: { width: number; height: number } | null = null;
  /** For tests and diagnostics: how many observations reused the cached dump. */
  dumpCacheHits = 0;
  private frameSource: (FrameSource & { stopAll(): void }) | null = null;
  private readonly commandTimeoutMs: number;

  constructor(private readonly o: AndroidAdapterOptions) {
    this.clock = o.clock ?? systemClock;
    this.commandTimeoutMs = o.commandTimeoutMs ?? 15_000;
    mkdirSync(o.stateDir, { recursive: true, mode: 0o700 });
    chmodSync(o.stateDir, 0o700);
  }

  // ---- adb helpers -------------------------------------------------------------

  private async adb(args: readonly string[], timeoutMs = this.commandTimeoutMs): Promise<AdbResult | "no-device"> {
    const serial = this.o.serial();
    if (!serial) return "no-device";
    return this.o.adb(["-s", serial, ...args], timeoutMs);
  }

  /** Lists devices; used for health and recovery. */
  async devices() {
    const r = await this.o.adb(["devices", "-l"], 10_000);
    return r.code === 0 ? parseAdbDevices(r.stdout.toString("utf8")) : null;
  }

  async health(): Promise<{ bridge: boolean; wda: boolean; locked: boolean | null }> {
    const serial = this.o.serial();
    const list = await this.devices();
    const dev = list?.find((d) => d.serial === serial);
    const connected = !!dev && dev.state === "device";
    return { bridge: list !== null, wda: connected, locked: connected ? await this.locked() : null };
  }

  async locked(): Promise<boolean | null> {
    const [w, p] = await Promise.all([this.adb(["shell", "dumpsys", "window"], 10_000), this.adb(["shell", "dumpsys", "power"], 10_000)]);
    if (w === "no-device" || p === "no-device" || w.code !== 0 || p.code !== 0) return null;
    return parseLocked(w.stdout.toString("utf8"), p.stdout.toString("utf8"));
  }

  // ---- ownership state (file-backed, fail closed) ---------------------------------

  private readOwner(): { ok: true; token: string | null } | { ok: false } {
    const path = join(this.o.stateDir, OWNER_FILE);
    if (!existsSync(path)) return { ok: true, token: null };
    try {
      const v = JSON.parse(readFileSync(path, "utf8")) as { owner?: unknown };
      if (v.owner !== null && typeof v.owner !== "string") return { ok: false };
      return { ok: true, token: v.owner };
    } catch {
      return { ok: false };
    }
  }

  private writeOwner(t: string | null): void {
    const path = join(this.o.stateDir, OWNER_FILE);
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, JSON.stringify({ owner: t }), { mode: 0o600 });
    renameSync(tmp, path);
  }

  private ownershipState(t: string | null): OwnershipState {
    if (t === null) return { owner: null, commandInFlight: this.inFlight };
    const i = t.indexOf(":");
    const kind = t.slice(0, i);
    const owner: OwnerIdentity =
      i > 0 && (kind === "room" || kind === "agent" || kind === "host") ? { kind, id: t.slice(i + 1) } : { kind: "agent", id: t };
    return { owner, commandInFlight: this.inFlight };
  }

  private stopEngaged(): boolean {
    return existsSync(join(this.o.stateDir, STOP_FILE));
  }

  private checkOwner(op: DeviceOperation, as: OwnerIdentity): AdapterResult<null> {
    const cur = this.readOwner();
    if (!cur.ok) return fail(op, "unknown", "ownership state unavailable; input is blocked");
    return cur.token === token(as) ? ok(null) : fail(op, "not-owner");
  }

  // ---- contract ------------------------------------------------------------------

  async observe(as: OwnerIdentity): Promise<AdapterResult<Observation>> {
    const owner = this.checkOwner("observe", as);
    if (!owner.ok) return owner;
    // The keyboard check is cheap (about 0.07 s) and runs alongside the capture.
    const keyboard = this.keyboardShown();
    const captured = await this.captureSettled();
    if (captured === "no-device") return fail("observe", "device-unreachable", "no Android phone selected");
    if (!captured) return this.withKeyboard(await this.observeSlow(), await keyboard);
    const { frame, pixelHash } = captured;
    let ui = this.dumpCache && this.dumpCache.pixelHash === pixelHash ? this.dumpCache : null;
    if (ui) {
      this.dumpCacheHits++;
    } else {
      const [dump, size] = await Promise.all([
        this.adb(["exec-out", "uiautomator", "dump", "/dev/tty"], 20_000),
        this.screenSize ? Promise.resolve(null) : this.adb(["shell", "wm", "size"], 10_000),
      ]);
      if (dump === "no-device" || size === "no-device") return fail("observe", "device-unreachable", "no Android phone selected");
      const xml = dump.stdout.toString("utf8");
      if (dump.code !== 0 || !xml.includes("<hierarchy")) {
        return fail("observe", "observation-unavailable", "the screen's UI could not be read");
      }
      if (size && size.code === 0) this.screenSize = parseWmSize(size.stdout.toString("utf8"));
      // The screen may have moved while the dump ran; key the cache on a fresh capture.
      const nodes = parseUiNodes(xml);
      ui = { pixelHash, fingerprint: fingerprintNodes(nodes), uiSummary: summarizeNodes(nodes) };
      this.dumpCache = ui;
    }
    const screenSize = this.screenSize ?? { width: frame.width, height: frame.height };
    const keyboardVisible = await keyboard;
    return ok({
      ...(keyboardVisible !== null ? { keyboardVisible } : {}),
      screenshot: new Uint8Array(encodePng(frame)),
      uiSummary: ui.uiSummary,
      fingerprint: ui.fingerprint,
      timestamp: this.clock.now(),
      screenSize,
      // Coarse, noise-tolerant hash for the success check; the exact hash stays the cache key.
      pixelHash: coarsePixelHash({ width: frame.width, height: frame.height, channels: 4, pixels: frame.rgba }),
    });
  }

  /**
   * Raw capture. Right after input (no cached dump), keeps capturing until two frames in
   * a row match, so the UI dump and the cache key describe the settled screen rather
   * than an animation frame. Gives up waiting after about 2 s and uses the last frame.
   */
  private async captureSettled(): Promise<{ frame: RawFrame; pixelHash: string } | null | "no-device"> {
    const grab = async () => {
      const r = await this.adb(["exec-out", "screencap"]);
      if (r === "no-device") return "no-device" as const;
      const frame = r.code === 0 ? parseRawScreencap(r.stdout) : null;
      return frame ? { frame, pixelHash: hashBelowStatusBar(frame) } : null;
    };
    let last = await grab();
    if (last === "no-device" || !last) return last;
    if (this.dumpCache) return last;
    const deadline = Date.now() + 2_000;
    while (Date.now() < deadline) {
      const next = await grab();
      if (next === "no-device" || !next) return next;
      if (next.pixelHash === last.pixelHash) return next;
      last = next;
    }
    return last;
  }

  private async keyboardShown(): Promise<boolean | null> {
    const r = await this.adb(["shell", "dumpsys", "input_method"], 5_000).catch(() => null);
    return r && r !== "no-device" && r.code === 0 ? parseKeyboardShown(r.stdout.toString("utf8")) : null;
  }

  private withKeyboard(r: AdapterResult<Observation>, keyboardVisible: boolean | null): AdapterResult<Observation> {
    return r.ok && keyboardVisible !== null ? ok({ ...r.value, keyboardVisible }) : r;
  }

  /** Fallback when raw capture is not available on this phone: PNG capture plus a dump every time. */
  private async observeSlow(): Promise<AdapterResult<Observation>> {
    const [shot, dump, size] = await Promise.all([
      this.adb(["exec-out", "screencap", "-p"]),
      this.adb(["exec-out", "uiautomator", "dump", "/dev/tty"], 20_000),
      this.adb(["shell", "wm", "size"], 10_000),
    ]);
    if (shot === "no-device" || dump === "no-device" || size === "no-device") {
      return fail("observe", "device-unreachable", "no Android phone selected");
    }
    if (shot.code !== 0 || shot.stdout.length < 8 || shot.stdout[0] !== 0x89) {
      return fail("observe", shot.timedOut ? "observation-unavailable" : "device-unreachable", "screenshot failed");
    }
    const xml = dump.stdout.toString("utf8");
    if (dump.code !== 0 || !xml.includes("<hierarchy")) {
      return fail("observe", "observation-unavailable", "the screen's UI could not be read");
    }
    const nodes = parseUiNodes(xml);
    const screenSize = size.code === 0 ? parseWmSize(size.stdout.toString("utf8")) : null;
    return ok({
      screenshot: new Uint8Array(shot.stdout),
      uiSummary: summarizeNodes(nodes),
      fingerprint: fingerprintNodes(nodes),
      timestamp: this.clock.now(),
      ...(screenSize ? { screenSize } : {}),
    });
  }

  async frames(): Promise<AdapterResult<FrameSource>> {
    if (!this.o.serial()) return fail("frames", "device-unreachable", "no Android phone selected");
    if (this.frameSource) return ok(this.frameSource);
    const screenshots = new ScreencapFrameSource(
      async () => {
        const raw = await this.adb(["exec-out", "screencap"]);
        if (raw === "no-device") return null;
        const frame = raw.code === 0 ? parseRawScreencap(raw.stdout) : null;
        if (frame && this.o.encodeFrame) {
          let jpeg: Uint8Array | null = null;
          try {
            jpeg = this.o.encodeFrame(frame);
          } catch {
            jpeg = null;
          }
          if (jpeg) return { data: jpeg, mimeType: "image/jpeg" as const };
        }
        // A lighter PNG for the live view: speed over compression.
        if (frame) return { data: new Uint8Array(encodePng(frame, 1)), mimeType: "image/png" as const };
        const r = await this.adb(["exec-out", "screencap", "-p"]);
        return r !== "no-device" && r.code === 0 && r.stdout[0] === 0x89 ? { data: new Uint8Array(r.stdout), mimeType: "image/png" as const } : null;
      },
      this.clock,
      this.o.frameIntervalMs ?? 300,
    );
    this.frameSource = this.o.video
      ? new ScrcpyFrameSource({ ...this.o.video, adb: this.o.adb, serial: this.o.serial, clock: this.clock }, screenshots)
      : screenshots;
    return ok(this.frameSource);
  }

  tap(as: OwnerIdentity, p: Point): Promise<AdapterResult<CommandReceipt>> {
    if (!validPoint(p)) return Promise.resolve(fail("tap", "unknown", "point off screen"));
    return this.command("tap", as, ["shell", "input", "tap", String(Math.round(p.x)), String(Math.round(p.y))]);
  }

  swipe(as: OwnerIdentity, s: SwipeInput): Promise<AdapterResult<CommandReceipt>> {
    if (!validPoint(s.from) || !validPoint(s.to) || !(s.durationMs > 0 && s.durationMs <= 10_000)) {
      return Promise.resolve(fail("swipe", "unknown", "swipe off screen"));
    }
    const n = (v: number) => String(Math.round(v));
    return this.command("swipe", as, ["shell", "input", "swipe", n(s.from.x), n(s.from.y), n(s.to.x), n(s.to.y), n(s.durationMs)]);
  }

  text(as: OwnerIdentity, value: string): Promise<AdapterResult<CommandReceipt>> {
    if (!value || value.length > 4096 || !TYPABLE.test(value)) {
      return Promise.resolve(fail("text", "unsupported-operation", "Android can only type plain English letters, digits, and symbols"));
    }
    return this.command("text", as, ["shell", "input", "text", inputTextArg(value)]);
  }

  async acquireOwnership(owner: OwnerIdentity): Promise<AdapterResult<OwnershipState>> {
    const cur = this.readOwner();
    if (!cur.ok) return fail("acquireOwnership", "unknown", "ownership state unavailable; input is blocked");
    if (this.inFlight) return fail("acquireOwnership", "command-in-flight");
    if (cur.token !== null && cur.token !== token(owner)) return fail("acquireOwnership", "not-owner", "owned by another owner");
    this.writeOwner(token(owner));
    return ok(this.ownershipState(token(owner)));
  }

  async releaseOwnership(owner: OwnerIdentity): Promise<AdapterResult<OwnershipState>> {
    const cur = this.readOwner();
    if (!cur.ok) return fail("releaseOwnership", "unknown", "ownership state unavailable; input is blocked");
    if (cur.token !== token(owner)) return fail("releaseOwnership", "not-owner");
    if (this.inFlight) return fail("releaseOwnership", "command-in-flight");
    this.writeOwner(null);
    return ok(this.ownershipState(null));
  }

  async getOwnership(): Promise<AdapterResult<OwnershipState>> {
    const cur = this.readOwner();
    return cur.ok ? ok(this.ownershipState(cur.token)) : fail("getOwnership", "unknown", "ownership state unavailable; input is blocked");
  }

  async revokeOwnership(): Promise<AdapterResult<OwnershipState>> {
    if (this.inFlight) return fail("revokeOwnership", "command-in-flight");
    this.writeOwner(null);
    return ok(this.ownershipState(null));
  }

  async getStopState(): Promise<AdapterResult<boolean>> {
    return ok(this.stopEngaged());
  }

  async setStopState(engaged: boolean): Promise<AdapterResult<boolean>> {
    const path = join(this.o.stateDir, STOP_FILE);
    if (engaged) writeFileSync(path, "", { mode: 0o600 });
    else rmSync(path, { force: true });
    return ok(this.stopEngaged());
  }

  async shutdown(): Promise<void> {
    this.frameSource?.stopAll();
  }

  // ---- commands ----------------------------------------------------------------------

  private async command(op: CommandOperation, as: OwnerIdentity, args: readonly string[]): Promise<AdapterResult<CommandReceipt>> {
    // Input is about to change the screen; never reuse a dump from before it.
    this.dumpCache = null;
    if (this.stopEngaged()) return fail(op, "stop-engaged");
    const owner = this.checkOwner(op, as);
    if (!owner.ok) return owner;
    if (this.inFlight) return fail(op, "command-in-flight");
    if (!this.o.serial()) return fail(op, "device-unreachable", "no Android phone selected");
    this.inFlight = true;
    try {
      const r = await this.adb(args);
      if (r === "no-device") return fail(op, "device-unreachable");
      // adb did not answer in time: the input may still land. Never claim either way.
      if (r.timedOut) return ok({ accepted: true, confirmation: "unconfirmed", errorCode: "unknown" });
      if (r.code === 0) return ok({ accepted: true, confirmation: "confirmed" });
      // adb itself failed (device gone or unauthorized): the command did not reach the phone.
      if (/device .* not found|no devices|unauthorized|offline/i.test(r.stderr)) {
        return ok({ accepted: false, confirmation: "definitively-failed", errorCode: "device-unreachable" });
      }
      return ok({ accepted: false, confirmation: "unconfirmed", errorCode: "unknown" });
    } finally {
      this.inFlight = false;
    }
  }
}

function validPoint(p: Point): boolean {
  return [p?.x, p?.y].every((v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= COORD_MAX);
}

/** Polls screenshots while at least one subscriber is watching. JPEG or PNG frames. */
export class ScreencapFrameSource implements FrameSource {
  private readonly listeners = new Set<(f: Frame) => void>();
  private running = false;

  constructor(
    private readonly capture: () => Promise<{ data: Uint8Array; mimeType: "image/jpeg" | "image/png" } | null>,
    private readonly clock: Clock,
    private readonly intervalMs: number,
  ) {}

  subscribe(onFrame: (frame: Frame) => void): () => void {
    this.listeners.add(onFrame);
    if (!this.running) void this.loop();
    return () => this.listeners.delete(onFrame);
  }

  stopAll(): void {
    this.listeners.clear();
  }

  private async loop(): Promise<void> {
    this.running = true;
    try {
      while (this.listeners.size > 0) {
        const started = Date.now();
        const img = await this.capture().catch(() => null);
        if (img) {
          const frame: Frame = { data: img.data, timestamp: this.clock.now(), mimeType: img.mimeType };
          for (const l of this.listeners) l(frame);
        }
        const wait = Math.max(50, this.intervalMs - (Date.now() - started));
        await new Promise((r) => setTimeout(r, img ? wait : 1000));
      }
    } finally {
      this.running = false;
    }
  }
}

function hashBelowStatusBar(f: RawFrame): string {
  const skipRows = Math.floor(f.height * STATUS_BAR_FRACTION);
  return createHash("sha256").update(f.rgba.subarray(skipRows * f.width * 4)).digest("hex");
}
