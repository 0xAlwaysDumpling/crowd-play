/**
 * Recovery manager (Requirements 11.1 to 11.6). Polls injected probes, engages the
 * failure hold with Host guidance while a condition lasts, and requires a fresh
 * observation when it clears. A probe that cannot answer (null) leaves the current
 * state unchanged rather than guessing.
 */
import type { Clock } from "@phone-harness/adapter-contract";
import type { FailureCause, RoomHolds } from "./holds.js";
import type { RecoveryGuidance } from "./setup-guide.js";

export interface SharingRecheck {
  readonly ready: boolean;
  /** Provider-specific guidance naming each failed check. */
  readonly guidance: readonly { readonly provider: string; readonly failed: string; readonly title: string; readonly correctiveAction: string }[];
}

export interface RecoveryProbes {
  /** Is the iPhone connected by cable? */
  usbConnected(): Promise<boolean | null>;
  phoneLocked(): Promise<boolean | null>;
  /** Is the WDA runner answering on loopback? */
  runnerUp(): Promise<boolean | null>;
  /** Re-runs the Reachability_Checks on the Active_Sharing_Path, or null when no Room is shared. */
  sharing(): Promise<SharingRecheck | null>;
}

export const RECOVERY_GUIDANCE: Readonly<Record<Exclude<FailureCause, "sharing-unreachable">, RecoveryGuidance>> = {
  "usb-disconnected": {
    failed: "usb-disconnected",
    title: "The iPhone is disconnected",
    correctiveAction: "Plug the iPhone back into this Mac with the USB cable and unlock it. The room is paused until it reconnects.",
  },
  "phone-locked": {
    failed: "phone-locked",
    title: "The iPhone is locked",
    correctiveAction: "Unlock the iPhone. To keep it awake, set Settings > Display & Brightness > Auto-Lock to Never while sharing.",
  },
  "runner-stopped": {
    failed: "runner-stopped",
    title: "The phone control runner stopped",
    correctiveAction:
      "Restart the runner from the setup screen. If it will not start, its signing may have expired: run the setup step \"Sign the phone control runner\" again.",
  },
};

export const CRASH_GUIDANCE: RecoveryGuidance = {
  failed: "crash",
  title: "The app restarted while it controlled the phone",
  correctiveAction:
    "Look at the iPhone and make sure nothing unexpected happened. When it looks right, press Resume. Nothing is sent to the phone until you do.",
};

export interface RecoveryState {
  readonly causes: readonly FailureCause[];
  readonly guidance: readonly RecoveryGuidance[];
}

export class RecoveryManager {
  private sharingGuidance: RecoveryGuidance[] = [];
  private cancel: (() => void) | null = null;
  private running = false;
  private readonly listeners = new Set<(s: RecoveryState) => void>();

  constructor(
    private readonly probes: RecoveryProbes,
    private readonly holds: RoomHolds,
    private readonly clock: Clock,
    /** Takes a fresh observation after a condition clears (the Coordinator's refresh). */
    private readonly refresh: () => Promise<unknown>,
    private readonly intervalMs = 5_000,
  ) {}

  onChange(fn: (s: RecoveryState) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  state(): RecoveryState {
    const causes = this.holds.failureCauses();
    const guidance: RecoveryGuidance[] = [];
    if (this.holds.snapshot().crash) guidance.push(CRASH_GUIDANCE);
    for (const c of causes) {
      if (c === "sharing-unreachable") guidance.push(...this.sharingGuidance);
      else guidance.push(RECOVERY_GUIDANCE[c]);
    }
    return { causes, guidance };
  }

  start(): void {
    if (this.cancel) return;
    const loop = () => {
      this.cancel = this.clock.setTimer(this.intervalMs, async () => {
        await this.tick();
        if (this.cancel) loop();
      });
    };
    loop();
  }

  stop(): void {
    this.cancel?.();
    this.cancel = null;
  }

  /** One round of checks. Safe to call directly. */
  async tick(): Promise<RecoveryState> {
    if (this.running) return this.state();
    this.running = true;
    const before = this.holds.failureCauses().length;
    try {
      const safe = async <T>(fn: () => Promise<T>): Promise<T | null> => {
        try {
          return await fn();
        } catch {
          return null;
        }
      };
      const [usb, locked, runner, sharing] = await Promise.all([
        safe(() => this.probes.usbConnected()),
        safe(() => this.probes.phoneLocked()),
        safe(() => this.probes.runnerUp()),
        safe(() => this.probes.sharing()),
      ]);
      this.apply("usb-disconnected", usb === null ? null : !usb);
      // A locked phone is only meaningful while the cable and runner work.
      this.apply("phone-locked", usb === false || runner === false ? null : locked);
      this.apply("runner-stopped", usb === false || runner === null ? null : !runner);
      if (sharing) {
        this.sharingGuidance = sharing.guidance.map((g) => ({
          failed: `${g.provider}:${g.failed}`,
          title: g.title,
          correctiveAction: g.correctiveAction,
        }));
        this.apply("sharing-unreachable", !sharing.ready);
      }
    } finally {
      this.running = false;
    }
    const after = this.holds.failureCauses().length;
    // Requirement 11.6: when the last condition clears, take a fresh observation.
    if (before > 0 && after === 0) await this.refresh().catch(() => null);
    const s = this.state();
    for (const l of this.listeners) l(s);
    return s;
  }

  private apply(cause: FailureCause, failing: boolean | null): void {
    if (failing === null) return;
    if (failing) this.holds.setFailure(cause);
    else this.holds.clearFailure(cause);
  }
}
