/**
 * Configurable in-memory Device_Adapter for tests. It follows every contract rule in
 * contract.ts, and lets tests script observations, receipts, confirmations,
 * ownership, failures, and in-flight commands.
 */
import type { Clock } from "./clock.js";
import { FakeClock } from "./clock.js";
import {
  type AdapterErrorCode,
  type AdapterResult,
  type CommandConfirmation,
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
  DEVICE_OPERATIONS,
  fail,
  ok,
  sameOwner,
  unsupported,
} from "./contract.js";

export interface FakeScreen {
  readonly fingerprint: string;
  readonly uiSummary: string;
  readonly screenshot?: Uint8Array;
}

export type FakeCommandInput =
  | { readonly op: "tap"; readonly point: Point }
  | { readonly op: "swipe"; readonly input: SwipeInput }
  | { readonly op: "text"; readonly value: string };

/** What a scripted command does. `nextScreen` is applied only if the command executes. */
export interface FakeCommandOutcome {
  readonly confirmation: CommandConfirmation;
  readonly nextScreen?: FakeScreen;
}

export interface FakeAdapterOptions {
  readonly clock?: Clock;
  readonly screen?: FakeScreen;
  /** Operations this fake provides. Defaults to all of them. */
  readonly supported?: readonly DeviceOperation[];
  /** Decides each command's outcome. Defaults to confirmed with no screen change. */
  readonly commandOutcome?: (input: FakeCommandInput) => FakeCommandOutcome;
  /** When true, commands stay in flight until `completePending()` is called. */
  readonly holdCommands?: boolean;
}

export interface FakeCallRecord {
  readonly op: DeviceOperation;
  readonly at: number;
  /** True when the call changed phone or ownership state. */
  readonly sideEffect: boolean;
}

interface Pending {
  readonly input: FakeCommandInput;
  readonly resolve: (r: AdapterResult<CommandReceipt>) => void;
}

const DEFAULT_SCREEN: FakeScreen = { fingerprint: "screen-0", uiSummary: "home" };

export class FakeDeviceAdapter implements DeviceAdapter {
  readonly clock: Clock;
  private screen: FakeScreen;
  private owner: OwnerIdentity | null = null;
  private stop = false;
  private pending: Pending | null = null;
  private readonly supported: ReadonlySet<DeviceOperation>;
  private readonly outcome: (input: FakeCommandInput) => FakeCommandOutcome;
  private holdCommands: boolean;
  private readonly failures = new Map<DeviceOperation, AdapterErrorCode[]>();
  private readonly listeners = new Set<(f: Frame) => void>();
  readonly calls: FakeCallRecord[] = [];
  /** Every command that actually executed on the fake phone, in order. */
  readonly executed: FakeCommandInput[] = [];

  constructor(options: FakeAdapterOptions = {}) {
    this.clock = options.clock ?? new FakeClock();
    this.screen = options.screen ?? DEFAULT_SCREEN;
    this.supported = new Set(options.supported ?? DEVICE_OPERATIONS);
    this.outcome = options.commandOutcome ?? (() => ({ confirmation: "confirmed" }));
    this.holdCommands = options.holdCommands ?? false;
  }

  // ---- test controls -------------------------------------------------------

  /** Makes the next call(s) to `op` fail with `code`, one per queued entry. */
  failNext(op: DeviceOperation, code: AdapterErrorCode, times = 1): void {
    const queue = this.failures.get(op) ?? [];
    for (let i = 0; i < times; i++) queue.push(code);
    this.failures.set(op, queue);
  }

  /** Changes the visible screen, as if something outside the Room acted on the phone. */
  setScreen(screen: FakeScreen): void {
    this.screen = screen;
    this.emitFrame();
  }

  currentScreen(): FakeScreen {
    return this.screen;
  }

  setHoldCommands(hold: boolean): void {
    this.holdCommands = hold;
  }

  hasPendingCommand(): boolean {
    return this.pending !== null;
  }

  /**
   * Finishes the in-flight command. `override` replaces the scripted outcome, e.g. to
   * simulate a timeout ("unconfirmed") or a STOP that arrived mid-flight.
   */
  completePending(override?: FakeCommandOutcome): void {
    const p = this.pending;
    if (!p) throw new Error("no pending command");
    this.pending = null;
    p.resolve(this.finish(p.input, override ?? this.outcome(p.input)));
  }

  sideEffectCount(): number {
    return this.calls.filter((c) => c.sideEffect).length;
  }

  // ---- contract ------------------------------------------------------------

  async observe(as: OwnerIdentity): Promise<AdapterResult<Observation>> {
    const pre = this.precheck<Observation>("observe");
    if (pre) return pre;
    if (!sameOwner(this.owner, as)) return this.record("observe", false, fail("observe", "not-owner"));
    const s = this.screen;
    return this.record(
      "observe",
      false,
      ok({
        screenshot: s.screenshot ?? new TextEncoder().encode(`img:${s.fingerprint}`),
        uiSummary: s.uiSummary,
        fingerprint: s.fingerprint,
        timestamp: this.clock.now(),
        screenSize: { width: 440, height: 956 },
      }),
    );
  }

  async frames(): Promise<AdapterResult<FrameSource>> {
    const pre = this.precheck<FrameSource>("frames");
    if (pre) return pre;
    const source: FrameSource = {
      subscribe: (onFrame) => {
        this.listeners.add(onFrame);
        return () => this.listeners.delete(onFrame);
      },
    };
    return this.record("frames", false, ok(source));
  }

  tap(as: OwnerIdentity, point: Point): Promise<AdapterResult<CommandReceipt>> {
    return this.command("tap", as, { op: "tap", point });
  }

  swipe(as: OwnerIdentity, input: SwipeInput): Promise<AdapterResult<CommandReceipt>> {
    return this.command("swipe", as, { op: "swipe", input });
  }

  text(as: OwnerIdentity, value: string): Promise<AdapterResult<CommandReceipt>> {
    return this.command("text", as, { op: "text", value });
  }

  async acquireOwnership(owner: OwnerIdentity): Promise<AdapterResult<OwnershipState>> {
    const pre = this.precheck<OwnershipState>("acquireOwnership");
    if (pre) return pre;
    if (this.owner && !sameOwner(this.owner, owner)) {
      return this.record("acquireOwnership", false, fail("acquireOwnership", "not-owner", "owned by another owner"));
    }
    const changed = !this.owner;
    this.owner = owner;
    return this.record("acquireOwnership", changed, ok(this.ownership()));
  }

  async releaseOwnership(owner: OwnerIdentity): Promise<AdapterResult<OwnershipState>> {
    const pre = this.precheck<OwnershipState>("releaseOwnership");
    if (pre) return pre;
    if (!sameOwner(this.owner, owner)) {
      return this.record("releaseOwnership", false, fail("releaseOwnership", "not-owner"));
    }
    if (this.pending) return this.record("releaseOwnership", false, fail("releaseOwnership", "command-in-flight"));
    this.owner = null;
    return this.record("releaseOwnership", true, ok(this.ownership()));
  }

  async getOwnership(): Promise<AdapterResult<OwnershipState>> {
    const pre = this.precheck<OwnershipState>("getOwnership");
    if (pre) return pre;
    return this.record("getOwnership", false, ok(this.ownership()));
  }

  async revokeOwnership(): Promise<AdapterResult<OwnershipState>> {
    const pre = this.precheck<OwnershipState>("revokeOwnership");
    if (pre) return pre;
    if (this.pending) return this.record("revokeOwnership", false, fail("revokeOwnership", "command-in-flight"));
    const changed = this.owner !== null;
    this.owner = null;
    return this.record("revokeOwnership", changed, ok(this.ownership()));
  }

  async getStopState(): Promise<AdapterResult<boolean>> {
    const pre = this.precheck<boolean>("getStopState");
    if (pre) return pre;
    return this.record("getStopState", false, ok(this.stop));
  }

  async setStopState(engaged: boolean): Promise<AdapterResult<boolean>> {
    const pre = this.precheck<boolean>("setStopState");
    if (pre) return pre;
    const changed = this.stop !== engaged;
    this.stop = engaged;
    return this.record("setStopState", changed, ok(this.stop));
  }

  // ---- internals -----------------------------------------------------------

  private ownership(): OwnershipState {
    return { owner: this.owner, commandInFlight: this.pending !== null };
  }

  /** Unsupported operations and injected failures, checked before anything else. */
  private precheck<T>(op: DeviceOperation): AdapterResult<T> | null {
    if (!this.supported.has(op)) return this.record(op, false, unsupported<T>(op));
    const queued = this.failures.get(op);
    const code = queued?.shift();
    if (code) return this.record(op, false, fail<T>(op, code, "injected failure"));
    return null;
  }

  private command(
    op: CommandOperation,
    as: OwnerIdentity,
    input: FakeCommandInput,
  ): Promise<AdapterResult<CommandReceipt>> {
    const pre = this.precheck<CommandReceipt>(op);
    if (pre) return Promise.resolve(pre);
    if (this.stop) return Promise.resolve(this.record(op, false, fail(op, "stop-engaged")));
    if (!sameOwner(this.owner, as)) return Promise.resolve(this.record(op, false, fail(op, "not-owner")));
    if (this.pending) return Promise.resolve(this.record(op, false, fail(op, "command-in-flight")));
    this.record(op, true, null);
    if (this.holdCommands) {
      return new Promise((resolve) => {
        this.pending = { input, resolve };
      });
    }
    return Promise.resolve(this.finish(input, this.outcome(input)));
  }

  private finish(input: FakeCommandInput, outcome: FakeCommandOutcome): AdapterResult<CommandReceipt> {
    if (outcome.confirmation !== "definitively-failed") {
      this.executed.push(input);
      if (outcome.nextScreen) this.setScreen(outcome.nextScreen);
    }
    return ok({
      accepted: outcome.confirmation !== "definitively-failed",
      confirmation: outcome.confirmation,
    });
  }

  private emitFrame(): void {
    const frame: Frame = {
      data: this.screen.screenshot ?? new TextEncoder().encode(`img:${this.screen.fingerprint}`),
      timestamp: this.clock.now(),
    };
    for (const l of this.listeners) l(frame);
  }

  private record<R>(op: DeviceOperation, sideEffect: boolean, result: R): R {
    this.calls.push({ op, at: this.clock.now(), sideEffect });
    return result;
  }
}
