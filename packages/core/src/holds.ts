/**
 * Room hold-flag state machine (Requirements 7.1 to 7.7, 11.5, 11.6).
 *
 * Requests are admitted only when every flag is clear. The "uncertain" flag means
 * "a fresh observation is required": it is set by an uncertain result and also when
 * a failure condition clears (Requirement 11.6), and only a successful Fresh_Observation
 * clears it.
 */
import type { DeviceAdapter, OwnerIdentity } from "@phone-harness/adapter-contract";
import type { HoldFlags, OwnershipMarker } from "./models.js";
import { NO_HOLDS } from "./models.js";

export type FailureCause = "usb-disconnected" | "phone-locked" | "runner-stopped" | "sharing-unreachable";

/** What Viewers see while a failure pauses the room. Names the cause, never host details. */
const FAILURE_MESSAGES: Readonly<Record<FailureCause, string>> = {
  "phone-locked": "The phone is locked. Waiting for the host to unlock it.",
  "usb-disconnected": "The phone is disconnected. Waiting for the host to plug it back in.",
  "runner-stopped": "The phone connection stopped. Waiting for the host to restart it.",
  "sharing-unreachable": "The room's connection is having trouble. Waiting for the host to fix it.",
};

/** Persists the ownership marker so a crash while owning is detected on restart. */
export interface OwnershipMarkerStore {
  /** Returns null when absent. Throws when present but unreadable. */
  load(): Promise<OwnershipMarker | null>;
  save(marker: OwnershipMarker): Promise<void>;
  clear(): Promise<void>;
}

export class InMemoryMarkerStore implements OwnershipMarkerStore {
  marker: OwnershipMarker | null = null;
  corrupt = false;
  async load(): Promise<OwnershipMarker | null> {
    if (this.corrupt) throw new Error("corrupt marker");
    return this.marker;
  }
  async save(m: OwnershipMarker): Promise<void> {
    this.marker = m;
  }
  async clear(): Promise<void> {
    this.marker = null;
  }
}

export type TakeoverResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: "command-in-flight" | "adapter-error"; readonly message: string };

export interface HoldReason {
  readonly flag: keyof HoldFlags;
  readonly message: string;
}

export class RoomHolds {
  private flags: { -readonly [K in keyof HoldFlags]: boolean } = { ...NO_HOLDS };
  private readonly failures = new Set<FailureCause>();
  private readonly listeners = new Set<(flags: HoldFlags) => void>();

  constructor(
    private readonly adapter: DeviceAdapter,
    private readonly room: OwnerIdentity,
    private readonly markers: OwnershipMarkerStore,
    private readonly now: () => number,
  ) {}

  snapshot(): HoldFlags {
    return { ...this.flags };
  }

  failureCauses(): readonly FailureCause[] {
    return [...this.failures];
  }

  onChange(fn: (flags: HoldFlags) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** The first reason requests are blocked, or null when admission is open. */
  blockedReason(): HoldReason | null {
    const f = this.flags;
    if (f.stop) return { flag: "stop", message: "The host paused the room." };
    if (f.crash) return { flag: "crash", message: "The app restarted while it controlled the phone. The host must check the phone and resume." };
    if (f.takeover) return { flag: "takeover", message: "The host has taken control of the phone." };
    if (f.failure) return { flag: "failure", message: FAILURE_MESSAGES[[...this.failures][0] ?? "runner-stopped"] };
    if (f.uncertain) return { flag: "uncertain", message: "Waiting for a fresh look at the screen." };
    return null;
  }

  // ---- startup ---------------------------------------------------------------

  /**
   * Call once at startup. A marker left by a crash, or an unreadable one, engages the
   * crash hold (fail closed, Requirement 11.5).
   */
  async detectCrash(): Promise<boolean> {
    let marker: OwnershipMarker | null;
    try {
      marker = await this.markers.load();
    } catch {
      marker = { owner: this.room, setAt: this.now() };
    }
    if (marker) this.set({ crash: true });
    return marker !== null;
  }

  /** Host inspected the phone after a crash and explicitly resumes. Needs a fresh observation next. */
  async resumeAfterCrash(): Promise<void> {
    await this.markers.clear();
    this.set({ crash: false, uncertain: true });
  }

  // ---- ownership -------------------------------------------------------------

  /** Persists the marker before acquiring, so a crash after acquire is always detected. */
  async acquire(): Promise<boolean> {
    await this.markers.save({ owner: this.room, setAt: this.now() });
    const r = await this.adapter.acquireOwnership(this.room);
    if (!r.ok) {
      // Only clear the marker if we know nobody else's ownership is ours.
      await this.markers.clear();
      return false;
    }
    return true;
  }

  async release(): Promise<boolean> {
    const r = await this.adapter.releaseOwnership(this.room);
    if (r.ok || r.error.code === "not-owner") {
      await this.markers.clear();
      return true;
    }
    return false;
  }

  // ---- STOP ------------------------------------------------------------------

  /**
   * Engages STOP. The in-memory hold applies immediately, so new requests are
   * rejected without waiting on the device (Requirement 7.1). The adapter's STOP
   * also blocks commands from other cooperative clients.
   */
  async engageStop(): Promise<void> {
    this.set({ stop: true });
    await this.adapter.setStopState(true);
  }

  /** Only the Host clears STOP. Takeover never clears it (Requirement 7.7). */
  async clearStop(): Promise<boolean> {
    const r = await this.adapter.setStopState(false);
    if (!r.ok) return false;
    this.set({ stop: false });
    return true;
  }

  // ---- Takeover --------------------------------------------------------------

  /** Requirement 7.3 and 7.4: revoke ownership, or refuse while a command is in flight. */
  async takeover(): Promise<TakeoverResult> {
    const r = await this.adapter.revokeOwnership();
    if (!r.ok) {
      if (r.error.code === "command-in-flight") {
        return { ok: false, reason: "command-in-flight", message: "A command is still running on the phone. Wait for it to finish, then take over." };
      }
      return { ok: false, reason: "adapter-error", message: "Could not take control. Check the phone connection." };
    }
    await this.markers.clear();
    this.set({ takeover: true });
    return { ok: true };
  }

  /** Requirement 7.6: admission resumes only after an explicit release, with a fresh observation. */
  async releaseTakeover(): Promise<boolean> {
    if (!this.flags.takeover) return true;
    const acquired = await this.acquire();
    if (!acquired) return false;
    this.set({ takeover: false, uncertain: true });
    return true;
  }

  // ---- failures and observation -----------------------------------------------

  setFailure(cause: FailureCause): void {
    this.failures.add(cause);
    this.set({ failure: true });
  }

  /** When the last failure clears, a fresh observation is required (Requirement 11.6). */
  clearFailure(cause: FailureCause): void {
    if (!this.failures.delete(cause)) return;
    if (this.failures.size === 0) this.set({ failure: false, uncertain: true });
  }

  markUncertain(): void {
    this.set({ uncertain: true });
  }

  /** A successful Fresh_Observation clears the observation requirement only. */
  observationSucceeded(): void {
    if (this.flags.uncertain) this.set({ uncertain: false });
  }

  private set(patch: Partial<HoldFlags>): void {
    const before = JSON.stringify(this.flags);
    this.flags = { ...this.flags, ...patch };
    if (JSON.stringify(this.flags) !== before) {
      const snap = this.snapshot();
      for (const l of this.listeners) l(snap);
    }
  }
}
