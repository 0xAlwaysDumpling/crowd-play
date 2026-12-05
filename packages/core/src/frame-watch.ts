/**
 * Watches the live screen (the adapter's frames) so the Coordinator can tell when the
 * phone has stopped moving and whether anything changed since it last looked, without
 * paying for a full observation (a screenshot plus the UI tree, ~1.1 s on an iPhone).
 *
 * It only ever answers "unchanged" on evidence: frames kept arriving and none differed.
 * With no frames (no stream, a stalled stream) every question falls back to "changed".
 */
import { createHash } from "node:crypto";
import type { FrameSource } from "@phone-harness/adapter-contract";

/** The live screen at one moment. */
export interface ScreenMark {
  /** Increments whenever a frame differs from the one before it (and on attach/detach). */
  readonly seq: number;
  readonly hash: string;
}

export interface StillOptions {
  /** Never resolve sooner than this, so a gesture's animation has time to start. Default 300. */
  readonly minMs?: number;
  /** How long the screen must stay the same. Default 300, more on a slow stream. */
  readonly quietMs?: number;
  /** Give up waiting after this. Default 2500. */
  readonly maxMs?: number;
}

/** The newest frame of the live screen, with the mark it was taken under. */
export interface ScreenSnapshot {
  readonly mark: ScreenMark;
  readonly data: Uint8Array;
  readonly mimeType: "image/jpeg" | "image/png";
  /** When the frame arrived. */
  readonly at: number;
}

export interface ScreenWatch {
  /** The live screen now, or null when no recent frame says what it is. */
  mark(): ScreenMark | null;
  /** The newest frame while the stream is live, or null. */
  snapshot?(): ScreenSnapshot | null;
  /** When a frame last differed from the one before it. -Infinity when never seen. */
  lastChangeAt?(): number;
  /** True only when frames are still arriving and none has differed since the mark. */
  unchangedSince(mark: ScreenMark): boolean;
  /**
   * Resolves once no different frame has arrived for the quiet window (counted from the
   * call, so a change that has not started yet is waited for), or at maxMs. Resolves true
   * when the screen was seen to be still, false on timeout or without frames.
   */
  waitUntilStill(options?: StillOptions): Promise<boolean>;
}

export interface FrameWatchOptions {
  readonly now?: () => number;
  /** A frame older than this means the stream is not live. Default 1500. */
  readonly aliveMs?: number;
  /**
   * A small picture of a frame (e.g. grey levels of a 24-wide thumbnail below the status
   * bar) so that encoder noise and the clock do not count as a change. Two frames differ
   * when their signatures differ by more than the tolerance. Without it, or when it
   * returns null, frames are compared byte for byte.
   */
  readonly signature?: (data: Uint8Array) => Uint8Array | null;
}

/** Signatures differ when any cell moves by more than this, out of 255. */
const CELL_TOLERANCE = 28;
/** ...or when the cells move by more than this on average. */
const MEAN_TOLERANCE = 3;

/** True when two signatures show different screens. */
export function signaturesDiffer(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return true;
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i]! - b[i]!);
    if (d > CELL_TOLERANCE) return true;
    sum += d;
  }
  return a.length > 0 && sum / a.length > MEAN_TOLERANCE;
}

const POLL_MS = 40;

export class FrameWatch implements ScreenWatch {
  private readonly now: () => number;
  private readonly aliveMs: number;
  private readonly signature: ((data: Uint8Array) => Uint8Array | null) | null;
  private seq = 0;
  private hash = "";
  private sig: Uint8Array | null = null;
  private latest: { data: Uint8Array; mimeType: "image/jpeg" | "image/png"; at: number } | null = null;
  private lastFrameAt = Number.NEGATIVE_INFINITY;
  private changeAt = Number.NEGATIVE_INFINITY;
  /** Smoothed time between frames, to stretch the quiet window on a slow stream. */
  private intervalMs = 100;
  private unsubscribe: (() => void) | null = null;

  constructor(options: FrameWatchOptions = {}) {
    this.now = options.now ?? Date.now;
    this.aliveMs = options.aliveMs ?? 1500;
    this.signature = options.signature ?? null;
  }

  /** Follows a frame source, replacing any earlier one. */
  attach(source: FrameSource): void {
    this.detach();
    this.unsubscribe = source.subscribe((f) => this.push(f.data, f.mimeType));
  }

  /** Stops following frames. Every earlier mark stops matching. */
  detach(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.seq++;
    this.hash = "";
    this.sig = null;
    this.latest = null;
    this.lastFrameAt = Number.NEGATIVE_INFINITY;
  }

  /** Feeds one frame. Public for tests. */
  push(data: Uint8Array, mimeType: "image/jpeg" | "image/png" = "image/jpeg"): void {
    const at = this.now();
    if (Number.isFinite(this.lastFrameAt)) {
      const gap = Math.min(Math.max(at - this.lastFrameAt, 0), 2000);
      this.intervalMs = this.intervalMs * 0.8 + gap * 0.2;
    }
    this.lastFrameAt = at;
    this.latest = { data, mimeType, at };
    const hash = createHash("sha1").update(data).digest("hex");
    if (hash === this.hash) return;
    let sig: Uint8Array | null = null;
    try {
      sig = this.signature?.(data) ?? null;
    } catch {
      sig = null;
    }
    // Different bytes, but the same picture within the tolerance: not a change.
    const changed = !sig || !this.sig || signaturesDiffer(sig, this.sig);
    if (sig) this.sig = changed ? sig : this.sig;
    else this.sig = null;
    if (changed) {
      // The first frame after attaching is where the watch starts, not a change on screen.
      if (this.hash !== "") this.changeAt = at;
      this.hash = hash;
      this.seq++;
    }
  }

  snapshot(): ScreenSnapshot | null {
    const l = this.latest;
    if (!l || !this.alive()) return null;
    return { mark: { seq: this.seq, hash: this.hash }, data: l.data, mimeType: l.mimeType, at: l.at };
  }

  lastChangeAt(): number {
    return this.changeAt;
  }

  private alive(): boolean {
    return this.now() - this.lastFrameAt <= this.aliveMs;
  }

  mark(): ScreenMark | null {
    return this.alive() ? { seq: this.seq, hash: this.hash } : null;
  }

  unchangedSince(mark: ScreenMark): boolean {
    return this.alive() && mark.seq === this.seq && mark.hash === this.hash;
  }

  waitUntilStill(options: StillOptions = {}): Promise<boolean> {
    const start = this.now();
    const minMs = options.minMs ?? 300;
    const maxMs = options.maxMs ?? 2500;
    return new Promise((resolve) => {
      const check = () => {
        const now = this.now();
        // Three frame gaps at least: one equal frame in a row is not "still" on a slow stream.
        // ...but never more than 700 ms: a slow stream should not make every action slow.
        const quiet = Math.min(Math.max(options.quietMs ?? 300, this.intervalMs * 3), Math.max(options.quietMs ?? 300, 700));
        const quietFrom = Math.max(start, this.changeAt);
        // At least one frame taken after the wait began, so "still" is seen, not assumed.
        const seenSince = this.lastFrameAt > start;
        if (now - start >= minMs && this.alive() && seenSince && now - quietFrom >= quiet) return resolve(true);
        if (now - start >= maxMs) return resolve(false);
        // No frames at all: nothing to wait for beyond a short fixed pause.
        if (!this.alive() && now - start >= Math.max(minMs, 600)) return resolve(false);
        setTimeout(check, POLL_MS);
      };
      setTimeout(check, Math.min(POLL_MS, minMs));
    });
  }
}
