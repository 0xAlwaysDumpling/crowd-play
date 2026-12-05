/**
 * Live video from an Android phone through the scrcpy server (Apache-2.0, bundled by the
 * host). The server runs on the phone with app_process, encodes the screen to H.264 in
 * hardware and sends packets over an adb-forwarded socket. A host-side decoder turns
 * them into JPEG frames for the room.
 *
 * Compared with `adb exec-out screencap` (about 2 frames a second, 0.5 s behind), the
 * phone sends a frame as soon as its screen changes, at up to 30 a second, and sends
 * nothing while the screen is still. A keep-alive repeats the last frame so the room
 * can still tell a live, still screen from a dead stream.
 *
 * Stream format (scrcpy 3+, send_stream_meta and send_frame_meta on):
 * - codec id, 4 bytes ("h264");
 * - then 12-byte headers. When the top bit of the first byte is set it is a session
 *   header (flags u32, width u32, height u32), sent at start and on every rotation.
 *   Otherwise it is a packet header: pts and flags u64 (bit 62 config, bit 61 key
 *   frame), then size u32, followed by that many bytes of Annex-B H.264.
 */
import { type ChildProcess, spawn as nodeSpawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { connect, type Socket } from "node:net";
import type { Clock, Frame, FrameSource } from "@phone-harness/adapter-contract";
import type { AdbExec } from "./adb.js";

/** The bundled server's version; the server refuses to start for any other. */
export const SCRCPY_VERSION = "5.0.1";
const REMOTE_JAR = "/data/local/tmp/phone-harness-scrcpy.jar";

export interface VideoPacket {
  readonly data: Uint8Array;
  /** SPS/PPS: not a picture, needed before the next key frame. */
  readonly config: boolean;
  readonly keyFrame: boolean;
  /** Microseconds; 0 for config packets. */
  readonly pts: number;
}

export type StreamEvent = { readonly kind: "codec"; readonly codec: string } | { readonly kind: "session"; readonly width: number; readonly height: number } | ({ readonly kind: "packet" } & VideoPacket);

/** Splits the scrcpy video socket into events. Pure; fed in arbitrary chunks. */
export class ScrcpyParser {
  private buf: Buffer = Buffer.alloc(0);
  private codecRead = false;

  push(chunk: Uint8Array): StreamEvent[] {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : Buffer.from(chunk);
    const out: StreamEvent[] = [];
    if (!this.codecRead) {
      if (this.buf.length < 4) return out;
      out.push({ kind: "codec", codec: this.buf.subarray(0, 4).toString("latin1") });
      this.buf = this.buf.subarray(4);
      this.codecRead = true;
    }
    while (this.buf.length >= 12) {
      const hi = this.buf.readUInt32BE(0);
      if (hi & 0x80000000) {
        out.push({ kind: "session", width: this.buf.readUInt32BE(4), height: this.buf.readUInt32BE(8) });
        this.buf = this.buf.subarray(12);
        continue;
      }
      const size = this.buf.readUInt32BE(8);
      if (this.buf.length < 12 + size) break;
      const config = (hi & 0x40000000) !== 0;
      const keyFrame = (hi & 0x20000000) !== 0;
      const pts = config ? 0 : (hi & 0x1fffffff) * 2 ** 32 + this.buf.readUInt32BE(4);
      out.push({ kind: "packet", data: new Uint8Array(this.buf.subarray(12, 12 + size)), config, keyFrame, pts });
      this.buf = this.buf.subarray(12 + size);
    }
    return out;
  }
}

/** Turns H.264 packets into JPEG pictures. The host provides one (Electron uses WebCodecs). */
export interface H264Decoder {
  /** Starts a new stream; frames arrive through `onFrame` from then on. */
  start(onFrame: (jpeg: Uint8Array) => void, onError: (reason: string) => void): void;
  /** A config packet followed by pictures; key frames carry the last config ahead of them. */
  decode(packet: VideoPacket): void;
  stop(): void;
}

export interface ScrcpyOptions {
  readonly adb: AdbExec;
  /** The adb binary, for the long-running server process. */
  readonly adbPath: string;
  readonly serial: () => string | null;
  /** The bundled scrcpy-server file on the host. */
  readonly serverJar: string;
  readonly decoder: () => H264Decoder;
  readonly clock: Clock;
  /** Longest side of the video, in pixels. */
  readonly maxSize?: number;
  readonly maxFps?: number;
  /** A still screen sends nothing, so the last frame is repeated this often. */
  readonly keepAliveMs?: number;
  readonly spawn?: (cmd: string, args: readonly string[]) => ChildProcess;
  readonly connect?: (port: number) => Socket;
  readonly log?: (line: string) => void;
}

/**
 * The live screen from scrcpy, with the screenshot loop as a fallback: if the server
 * cannot start or the stream breaks, frames come from `fallback` until the next try.
 */
export class ScrcpyFrameSource implements FrameSource {
  private readonly listeners = new Set<(f: Frame) => void>();
  private session: { stop: () => void } | null = null;
  private fallbackOff: (() => void) | null = null;
  private last: Uint8Array | null = null;
  private lastAt = 0;
  private keepAlive: ReturnType<typeof setInterval> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private failures = 0;
  /** Bumped on every start and stop, so a late callback from an old session is ignored. */
  private gen = 0;

  constructor(
    private readonly o: ScrcpyOptions,
    private readonly fallback: FrameSource & { stopAll(): void },
  ) {}

  subscribe(onFrame: (frame: Frame) => void): () => void {
    this.listeners.add(onFrame);
    if (this.listeners.size === 1) this.begin();
    return () => {
      this.listeners.delete(onFrame);
      if (this.listeners.size === 0) this.end();
    };
  }

  stopAll(): void {
    this.listeners.clear();
    this.end();
  }

  private emit(data: Uint8Array): void {
    this.last = data;
    this.lastAt = Date.now();
    const frame: Frame = { data, timestamp: this.o.clock.now(), mimeType: "image/jpeg" };
    for (const l of this.listeners) l(frame);
  }

  private begin(): void {
    const keepAliveMs = this.o.keepAliveMs ?? 500;
    this.keepAlive = setInterval(() => {
      if (this.session && this.last && Date.now() - this.lastAt >= keepAliveMs) this.emit(this.last);
    }, Math.max(50, Math.floor(keepAliveMs / 2)));
    void this.startSession();
  }

  private end(): void {
    this.gen++;
    if (this.keepAlive) clearInterval(this.keepAlive);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.keepAlive = this.retryTimer = null;
    this.session?.stop();
    this.session = null;
    this.useFallback(false);
    this.fallback.stopAll();
    this.last = null;
  }

  private useFallback(on: boolean): void {
    if (on && !this.fallbackOff) this.fallbackOff = this.fallback.subscribe((f) => this.listeners.size > 0 && !this.session && this.forward(f));
    if (!on && this.fallbackOff) {
      this.fallbackOff();
      this.fallbackOff = null;
    }
  }

  private forward(f: Frame): void {
    for (const l of this.listeners) l(f);
  }

  private async startSession(): Promise<void> {
    const gen = ++this.gen;
    const s = await startScrcpy(this.o, (jpeg) => {
      if (gen !== this.gen) return;
      if (this.fallbackOff) this.useFallback(false);
      this.failures = 0;
      this.emit(jpeg);
    }, (reason) => {
      if (gen !== this.gen) return;
      this.o.log?.(`scrcpy stopped: ${reason}`);
      this.session?.stop();
      this.session = null;
      this.retry();
    });
    if (gen !== this.gen) {
      s?.stop();
      return;
    }
    if (!s) return this.retry();
    this.session = s;
  }

  /** Screenshots meanwhile; try the video again after a backoff. */
  private retry(): void {
    this.useFallback(true);
    this.failures++;
    const wait = Math.min(30_000, 1000 * 2 ** Math.min(5, this.failures - 1));
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.listeners.size > 0) void this.startSession();
    }, wait);
  }
}

/** Pushes and starts the server, connects, and feeds the decoder. Null when it cannot start. */
async function startScrcpy(o: ScrcpyOptions, onFrame: (jpeg: Uint8Array) => void, onError: (reason: string) => void): Promise<{ stop: () => void } | null> {
  const serial = o.serial();
  if (!serial) return null;
  const log = o.log ?? (() => {});
  const adb = (args: string[], ms = 10_000) => o.adb(["-s", serial, ...args], ms);
  // The server deletes its file once started, so it is pushed every time.
  const pushed = await adb(["push", o.serverJar, REMOTE_JAR], 20_000);
  if (pushed.code !== 0) {
    log(`scrcpy push failed: ${pushed.stderr.trim()}`);
    return null;
  }
  const scid = randomBytes(4).readUInt32BE(0) & 0x7fffffff;
  const name = `scrcpy_${scid.toString(16).padStart(8, "0")}`;
  const fwd = await adb(["forward", "tcp:0", `localabstract:${name}`]);
  const port = Number(fwd.stdout.toString("utf8").trim());
  if (fwd.code !== 0 || !Number.isInteger(port) || port <= 0) {
    log(`scrcpy forward failed: ${fwd.stderr.trim()}`);
    return null;
  }
  const args = [
    "-s",
    serial,
    "shell",
    `CLASSPATH=${REMOTE_JAR} app_process / com.genymobile.scrcpy.Server ${SCRCPY_VERSION}`,
    `scid=${scid.toString(16).padStart(8, "0")}`,
    "tunnel_forward=true",
    "audio=false",
    "control=false",
    "cleanup=false",
    "video_codec=h264",
    `max_size=${o.maxSize ?? 960}`,
    `max_fps=${o.maxFps ?? 30}`,
    "video_bit_rate=4000000",
    "send_device_meta=false",
    "send_dummy_byte=false",
    "log_level=warn",
  ];
  const child = (o.spawn ?? ((c, a) => nodeSpawn(c, a as string[], { stdio: ["ignore", "pipe", "pipe"] })))(o.adbPath, args);
  let stopped = false;
  let socket: Socket | null = null;
  let decoder: H264Decoder | null = null;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    socket?.destroy();
    decoder?.stop();
    child.kill();
    void adb(["forward", "--remove", `tcp:${port}`]).catch(() => {});
  };
  const fail = (reason: string) => {
    if (stopped) return;
    stop();
    onError(reason);
  };
  child.stderr?.on("data", (d: Buffer) => log(`scrcpy: ${d.toString().trim()}`));
  child.stdout?.on("data", (d: Buffer) => log(`scrcpy: ${d.toString().trim()}`));
  child.on("exit", () => fail("server exited"));
  child.on("error", () => fail("server did not start"));

  // The server listens a moment after starting; connect with retries.
  const dial = o.connect ?? ((p: number) => connect(p, "127.0.0.1"));
  for (let i = 0; i < 30 && !stopped && !socket; i++) {
    await new Promise((r) => setTimeout(r, 100));
    socket = await new Promise<Socket | null>((resolve) => {
      const s = dial(port);
      // adb accepts the local connection even before the server listens, then closes it
      // with no data: wait for the first bytes to know the server is there.
      const off = () => {
        s.off("data", onData);
        s.off("error", onBad);
        s.off("close", onBad);
      };
      const onData = (d: Buffer) => {
        off();
        s.pause();
        s.unshift(d);
        resolve(s);
      };
      const onBad = () => {
        off();
        s.destroy();
        resolve(null);
      };
      s.on("data", onData);
      s.once("error", onBad);
      s.once("close", onBad);
    });
  }
  if (!socket || stopped) {
    stop();
    log("scrcpy: no video connection");
    return null;
  }
  decoder = o.decoder();
  decoder.start(onFrame, (reason) => fail(`decoder: ${reason}`));
  const parser = new ScrcpyParser();
  let config: Uint8Array | null = null;
  const sock = socket;
  sock.on("data", (d: Buffer) => {
    for (const e of parser.push(d)) {
      if (e.kind === "codec" && e.codec !== "h264") return fail(`unexpected codec ${e.codec}`);
      if (e.kind !== "packet") continue;
      if (e.config) {
        config = e.data;
        continue;
      }
      const data = e.keyFrame && config ? concat(config, e.data) : e.data;
      decoder?.decode({ data, config: false, keyFrame: e.keyFrame, pts: e.pts });
    }
  });
  sock.on("close", () => fail("video connection closed"));
  sock.on("error", () => fail("video connection error"));
  sock.resume();
  return { stop };
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}
