/**
 * Reads the WDA MJPEG stream on loopback and emits one Frame per JPEG.
 * The raw stream never leaves this process; Viewers get frames only through the Room.
 */
import { request } from "node:http";
import type { Clock, Frame, FrameSource } from "@phone-harness/adapter-contract";

const LOOPBACK = new Set(["127.0.0.1", "::1", "[::1]", "localhost"]);
/** Upper bound on buffered bytes between JPEG markers, as in the spike probe. */
const MAX_BUFFER = 8 * 1024 * 1024;

export function isLoopbackUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "http:" && LOOPBACK.has(u.hostname);
  } catch {
    return false;
  }
}

/** Splits a byte stream into complete JPEGs (SOI 0xFFD8 to EOI 0xFFD9). */
export class JpegSplitter {
  private buf: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): Buffer[] {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    const frames: Buffer[] = [];
    for (;;) {
      const start = this.buf.indexOf(SOI);
      if (start < 0) {
        // Keep a trailing 0xFF in case it is half of a marker.
        this.buf = this.buf.subarray(Math.max(0, this.buf.length - 1));
        break;
      }
      const end = this.buf.indexOf(EOI, start + 2);
      if (end < 0) {
        this.buf = this.buf.subarray(start);
        if (this.buf.length > MAX_BUFFER) this.buf = Buffer.alloc(0);
        break;
      }
      frames.push(Buffer.from(this.buf.subarray(start, end + 2)));
      this.buf = this.buf.subarray(end + 2);
    }
    return frames;
  }
}

const SOI = Buffer.from([0xff, 0xd8]);
const EOI = Buffer.from([0xff, 0xd9]);

/**
 * One shared loopback connection, opened on the first subscriber and closed after
 * the last one leaves. A dropped stream is reopened after `reconnectMs`.
 */
export class MjpegFrameSource implements FrameSource {
  private readonly listeners = new Set<(f: Frame) => void>();
  private stopCurrent: (() => void) | null = null;
  private retry: NodeJS.Timeout | null = null;
  /** The newest frame while the stream is open. */
  private last: Frame | null = null;

  constructor(
    private readonly url: string,
    private readonly clock: Clock,
    private readonly reconnectMs = 1000,
  ) {
    if (!isLoopbackUrl(url)) throw new Error("MJPEG source must be an http loopback URL");
  }

  subscribe(onFrame: (frame: Frame) => void): () => void {
    this.listeners.add(onFrame);
    if (!this.stopCurrent) this.connect();
    return () => {
      this.listeners.delete(onFrame);
      if (this.listeners.size === 0) this.disconnect();
    };
  }

  private connect(): void {
    const splitter = new JpegSplitter();
    const req = request(this.url, { method: "GET", headers: { Connection: "close" } }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return;
      }
      res.on("data", (chunk: Buffer) => {
        for (const jpeg of splitter.push(chunk)) {
          const frame: Frame = { data: new Uint8Array(jpeg), timestamp: this.clock.now() };
          this.last = frame;
          for (const l of this.listeners) l(frame);
        }
      });
    });
    let closed = false;
    const onClose = () => {
      if (closed) return;
      closed = true;
      if (this.stopCurrent && this.listeners.size > 0) {
        this.stopCurrent = null;
        this.retry = setTimeout(() => {
          this.retry = null;
          if (this.listeners.size > 0 && !this.stopCurrent) this.connect();
        }, this.reconnectMs);
      }
    };
    req.on("error", onClose);
    req.on("close", onClose);
    req.end();
    this.stopCurrent = () => {
      closed = true;
      req.destroy();
    };
  }

  /** The newest frame, or null when the stream is closed or has not sent one yet. */
  latest(): Frame | null {
    return this.stopCurrent ? this.last : null;
  }

  /**
   * The first frame taken at or after `since`: the newest one if it already is, else the
   * next to arrive within `waitMs`. Null if none does. Does not open the stream.
   */
  frameSince(since: number, waitMs: number): Promise<Frame | null> {
    const now = this.latest();
    if (now && now.timestamp >= since) return Promise.resolve(now);
    if (!this.stopCurrent) return Promise.resolve(null);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.listeners.delete(onFrame);
        resolve(null);
      }, waitMs);
      const onFrame = (f: Frame) => {
        if (f.timestamp < since) return;
        clearTimeout(timer);
        this.listeners.delete(onFrame);
        resolve(f);
      };
      this.listeners.add(onFrame);
    });
  }

  private disconnect(): void {
    this.last = null;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    const stop = this.stopCurrent;
    this.stopCurrent = null;
    stop?.();
  }
}
