/**
 * Argent control for a physical iPhone. Taps, swipes, and typing go through Argent;
 * everything else (observe, live frames, ownership, STOP, health) stays with the
 * adapter it wraps, normally the SideTap_Adapter.
 *
 * Argent sends gestures to an "app under automation" and brings that app back to the
 * front before each one. Registering SpringBoard instead makes gestures land on
 * whatever is on screen, Home screen included, so this adapter registers it once per
 * tool-server and again if the tool-server forgets it.
 *
 * Every command still follows the contract: STOP and ownership are checked first, one
 * command at a time, and an outcome that might have reached the phone is never
 * reported as failed.
 */
import {
  type AdapterResult,
  type CommandOperation,
  type CommandReceipt,
  type DeviceAdapter,
  type FrameSource,
  type Observation,
  type OwnerIdentity,
  type OwnershipState,
  type Point,
  type SwipeInput,
  fail,
  ok,
  sameOwner,
} from "@phone-harness/adapter-contract";
import type { ArgentCall, ArgentTools } from "./tools.js";

/** The bundle id that makes Argent's gestures system-wide on a physical iPhone. */
export const SPRINGBOARD = "com.apple.springboard";

export interface InnerHealth {
  readonly bridge: boolean;
  readonly wda: boolean;
  readonly locked: boolean | null;
}

/** The adapter Argent control wraps: SideTap in the app, a fake in tests. */
export type InnerAdapter = DeviceAdapter & {
  health?: () => Promise<InnerHealth>;
  shutdown?: () => Promise<void>;
};

export interface ArgentControlOptions {
  readonly inner: InnerAdapter;
  readonly tools: ArgentTools;
  /** The iPhone's hardware UDID (as `devicectl` and Argent's list-devices report it). Null if none is selected. */
  readonly udid: () => string | null;
  /** Per-command wait. Longer than Argent's own gesture timeouts. */
  readonly commandTimeoutMs?: number;
}

const MAX_TEXT = 4096;
const MAX_SWIPE_MS = 10_000;

export class ArgentControlAdapter implements DeviceAdapter {
  private readonly inner: InnerAdapter;
  private readonly tools: ArgentTools;
  private readonly commandTimeoutMs: number;
  private inFlight = false;
  /** The UDID SpringBoard was registered on, or null when it must be registered again. */
  private registeredOn: string | null = null;
  /** Screen size in points from the latest observation; Argent takes fractions of it. */
  private screenSize: { readonly width: number; readonly height: number } | null = null;

  constructor(private readonly o: ArgentControlOptions) {
    this.inner = o.inner;
    this.tools = o.tools;
    this.commandTimeoutMs = o.commandTimeoutMs ?? 30_000;
  }

  // ---- lifecycle -------------------------------------------------------------------

  health(): Promise<InnerHealth> {
    return this.inner.health ? this.inner.health() : Promise.resolve({ bridge: true, wda: true, locked: null });
  }

  /** Releases Argent's claim on the phone, then shuts the wrapped adapter down. */
  async shutdown(): Promise<void> {
    const udid = this.o.udid();
    if (udid && this.registeredOn) await this.tools.call("release-device", { udid }, 10_000).catch(() => undefined);
    this.registeredOn = null;
    await this.inner.shutdown?.();
  }

  // ---- delegated -------------------------------------------------------------------

  async observe(as: OwnerIdentity): Promise<AdapterResult<Observation>> {
    const r = await this.inner.observe(as);
    if (r.ok && r.value.screenSize && r.value.screenSize.width > 0 && r.value.screenSize.height > 0) {
      this.screenSize = r.value.screenSize;
    }
    return r;
  }

  frames(): Promise<AdapterResult<FrameSource>> {
    return this.inner.frames();
  }

  async acquireOwnership(owner: OwnerIdentity): Promise<AdapterResult<OwnershipState>> {
    if (this.inFlight) return fail("acquireOwnership", "command-in-flight");
    return this.withInFlight(await this.inner.acquireOwnership(owner));
  }

  async releaseOwnership(owner: OwnerIdentity): Promise<AdapterResult<OwnershipState>> {
    if (this.inFlight) {
      const cur = await this.inner.getOwnership();
      if (cur.ok && !sameOwner(cur.value.owner, owner)) return fail("releaseOwnership", "not-owner");
      return fail("releaseOwnership", "command-in-flight");
    }
    return this.withInFlight(await this.inner.releaseOwnership(owner));
  }

  async getOwnership(): Promise<AdapterResult<OwnershipState>> {
    return this.withInFlight(await this.inner.getOwnership());
  }

  /** Host Takeover never interrupts a command Argent is running (Requirement 7.4). */
  async revokeOwnership(): Promise<AdapterResult<OwnershipState>> {
    if (this.inFlight) return fail("revokeOwnership", "command-in-flight");
    return this.withInFlight(await this.inner.revokeOwnership());
  }

  getStopState(): Promise<AdapterResult<boolean>> {
    return this.inner.getStopState();
  }

  setStopState(engaged: boolean): Promise<AdapterResult<boolean>> {
    return this.inner.setStopState(engaged);
  }

  // ---- commands --------------------------------------------------------------------

  tap(as: OwnerIdentity, point: Point): Promise<AdapterResult<CommandReceipt>> {
    return this.command("tap", as, (size) => {
      const p = fraction(point, size);
      return p ? { tool: "gesture-tap", args: { x: p.x, y: p.y } } : null;
    });
  }

  swipe(as: OwnerIdentity, input: SwipeInput): Promise<AdapterResult<CommandReceipt>> {
    return this.command("swipe", as, (size) => {
      const from = fraction(input.from, size);
      const to = fraction(input.to, size);
      const ms = input.durationMs;
      if (!from || !to || !(typeof ms === "number" && ms > 0 && ms <= MAX_SWIPE_MS)) return null;
      return { tool: "gesture-swipe", args: { fromX: from.x, fromY: from.y, toX: to.x, toY: to.y, durationMs: Math.round(ms) } };
    });
  }

  /** Typed into whatever has focus, as one batch. */
  text(as: OwnerIdentity, value: string): Promise<AdapterResult<CommandReceipt>> {
    if (typeof value !== "string" || value.length === 0 || value.length > MAX_TEXT) {
      return Promise.resolve(fail("text", "unknown", "text must be 1 to 4096 characters"));
    }
    return this.command("text", as, () => ({ tool: "keyboard", args: { text: value } }), false);
  }

  private async command(
    op: CommandOperation,
    as: OwnerIdentity,
    build: (size: { width: number; height: number }) => { tool: string; args: Record<string, unknown> } | null,
    needsScreen = true,
  ): Promise<AdapterResult<CommandReceipt>> {
    // Claimed before the first await, so two commands can never both pass the checks.
    if (this.inFlight) return fail(op, "command-in-flight");
    this.inFlight = true;
    try {
      const blocked = await this.blocked(op, as);
      if (blocked) return blocked;
      const udid = this.o.udid();
      if (!udid) return fail(op, "device-unreachable", "no iPhone selected");
      const size = this.screenSize;
      if (needsScreen && !size) return fail(op, "observation-unavailable", "look at the screen before acting");
      const request = build(size ?? { width: 1, height: 1 });
      if (!request) return fail(op, "unknown", `${op} is off screen`);

      // Registering SpringBoard never changes the screen, so if it fails the
      // gesture was not sent.
      const reg = await this.register(udid);
      if (!reg.ok) return fail(op, "device-unreachable", reg.detail);
      // The first registration can take seconds; STOP may have been engaged meanwhile.
      const stopped = await this.blocked(op, as);
      if (stopped) return stopped;
      let r = await this.tools.call(request.tool, { udid, ...request.args }, this.commandTimeoutMs);
      if (!r.ok && r.noTarget) {
        // The tool-server forgot SpringBoard (it restarted) and refused before running
        // the gesture, so sending it once more cannot double it.
        this.registeredOn = null;
        const again = await this.register(udid);
        if (!again.ok) return fail(op, "device-unreachable", again.detail);
        r = await this.tools.call(request.tool, { udid, ...request.args }, this.commandTimeoutMs);
      }
      return receipt(r);
    } finally {
      this.inFlight = false;
    }
  }

  /** STOP, ownership, and the wrapped adapter's own in-flight command, in that order. */
  private async blocked(op: CommandOperation, as: OwnerIdentity): Promise<AdapterResult<CommandReceipt> | null> {
    const stop = await this.inner.getStopState();
    if (!stop.ok) return fail(op, stop.error.code, stop.error.detail);
    if (stop.value) return fail(op, "stop-engaged");
    const own = await this.inner.getOwnership();
    if (!own.ok) return fail(op, own.error.code, own.error.detail);
    if (!sameOwner(own.value.owner, as)) return fail(op, "not-owner");
    if (own.value.commandInFlight) return fail(op, "command-in-flight");
    return null;
  }

  /** Registers SpringBoard as the app under automation, once per tool-server. */
  private async register(udid: string): Promise<ArgentCall> {
    if (this.registeredOn === udid) return { ok: true, data: null };
    const r = await this.tools.call("launch-app", { udid, bundleId: SPRINGBOARD }, this.commandTimeoutMs);
    if (r.ok) this.registeredOn = udid;
    return r;
  }

  private withInFlight(r: AdapterResult<OwnershipState>): AdapterResult<OwnershipState> {
    return r.ok && this.inFlight && !r.value.commandInFlight ? ok({ ...r.value, commandInFlight: true }) : r;
  }
}

function receipt(r: ArgentCall): AdapterResult<CommandReceipt> {
  if (r.ok) return ok({ accepted: true, confirmation: "confirmed" });
  if (r.kind === "refused") return ok({ accepted: false, confirmation: "definitively-failed", errorCode: "unknown" });
  if (r.kind === "unreachable") return ok({ accepted: false, confirmation: "definitively-failed", errorCode: "device-unreachable" });
  // Timed out or failed mid-call: the gesture may have landed. Never claim either way.
  return ok({ accepted: true, confirmation: "unconfirmed", errorCode: "unknown" });
}

/** A point in screen points as fractions of the screen, or null when it is off screen. */
export function fraction(p: Point, size: { width: number; height: number }): Point | null {
  if (!p || ![p.x, p.y].every((v) => typeof v === "number" && Number.isFinite(v))) return null;
  if (p.x < 0 || p.y < 0 || p.x > size.width || p.y > size.height) return null;
  const round = (v: number) => Math.round(v * 10_000) / 10_000;
  return { x: round(p.x / size.width), y: round(p.y / size.height) };
}
