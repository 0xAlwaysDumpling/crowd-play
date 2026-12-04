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

export interface ScreenWatch {
  /** The live screen now, or null when no recent frame says what it is. */
  mark(): ScreenMark | null;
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
}

const POLL_MS = 40;

export class FrameWatch implements ScreenWatch {
  private readonly now: () => number;
  private readonly aliveMs: number;
  private seq = 0;
  private hash = "";
  private lastFrameAt = Number.NEGATIVE_INFINITY;
  private lastChangeAt = Number.NEGATIVE_INFINITY;
  /** Smoothed time between frames, to stretch the quiet window on a slow stream. */
  private intervalMs = 100;
  private unsubscribe: (() => void) | null = null;

  constructor(options: FrameWatchOptions = {}) {
    this.now = options.now ?? Date.now;
    this.aliveMs = options.aliveMs ?? 1500;
  }

  /** Follows a frame source, replacing any earlier one. */
  attach(source: FrameSource): void {
    this.detach();
    this.unsubscribe = source.subscribe((f) => this.push(f.data));
  }

  /** Stops following frames. Every earlier mark stops matching. */
  detach(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.seq++;
    this.hash = "";
    this.lastFrameAt = Number.NEGATIVE_INFINITY;
  }

  /** Feeds one frame. Public for tests. */
  push(data: Uint8Array): void {
    const at = this.now();
    if (Number.isFinite(this.lastFrameAt)) {
      const gap = Math.min(Math.max(at - this.lastFrameAt, 0), 2000);
      this.intervalMs = this.intervalMs * 0.8 + gap * 0.2;
    }
    this.lastFrameAt = at;
    const hash = createHash("sha1").update(data).digest("hex");
    if (hash !== this.hash) {
      this.hash = hash;
      this.seq++;
      this.lastChangeAt = at;
    }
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
        const quiet = Math.max(options.quietMs ?? 300, this.intervalMs * 3);
        const quietFrom = Math.max(start, this.lastChangeAt);
        if (now - start >= minMs && this.alive() && now - quietFrom >= quiet) return resolve(true);
        if (now - start >= maxMs) return resolve(false);
        // No frames at all: nothing to wait for beyond a short fixed pause.
        if (!this.alive() && now - start >= Math.max(minMs, 600)) return resolve(false);
        setTimeout(check, POLL_MS);
      };
      setTimeout(check, Math.min(POLL_MS, minMs));
    });
  }
}
