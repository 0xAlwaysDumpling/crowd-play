/**
 * SideTap_Adapter: the Phase 1 Device_Adapter (Requirements 2.1, 2.2, 2.3).
 * Every operation goes to the Python bridge; nothing here talks to WDA directly.
 */
import {
  ADAPTER_ERROR_CODES,
  type AdapterErrorCode,
  type AdapterResult,
  type Clock,
  type CommandConfirmation,
  type CommandOperation,
  type CommandReceipt,
  type DeviceAdapter,
  type DeviceOperation,
  type FrameSource,
  type Observation,
  type OwnerIdentity,
  type OwnershipState,
  type Point,
  type SwipeInput,
  fail,
  ok,
  pngPixelHash,
  coarsePixelHash,
  FRAME_PIXEL_HASH_PREFIX,
  type DecodedImage,
  sameOwner,
  systemClock,
} from "@phone-harness/adapter-contract";
import { MjpegFrameSource, isLoopbackUrl } from "./mjpeg.js";
import {
  type BridgeReply,
  type BridgeTransport,
  ProcessBridgeTransport,
  type SpawnBridgeOptions,
  TransportError,
} from "./transport.js";

const CODES = new Set<string>(ADAPTER_ERROR_CODES);
const CONFIRMATIONS = new Set<string>(["confirmed", "definitively-failed", "unconfirmed"]);
const OWNER_KINDS = new Set<string>(["room", "agent", "host"]);

function toCode(code: string): AdapterErrorCode {
  return CODES.has(code) ? (code as AdapterErrorCode) : "unknown";
}

export interface SideTapAdapterOptions {
  readonly transport: BridgeTransport;
  readonly clock?: Clock;
  /** Long enough for a WDA gesture timeout (30 s) to come back as "unconfirmed". */
  readonly commandTimeoutMs?: number;
  readonly queryTimeoutMs?: number;
  /**
   * Decodes a live-screen JPEG to pixels. When set and the live stream is open, an
   * observation reads only the UI tree from WDA and takes its picture from the stream,
   * which saves a WDA screenshot (~0.3 s) each time.
   */
  readonly decodeFrame?: (jpeg: Uint8Array) => DecodedImage | null;
}

/** A frame older than this is not used as an observation's picture. */
const FRAME_FRESH_MS = 1000;
/** How long an observation waits for a frame taken after it started. */
const FRAME_WAIT_MS = 500;

export class SideTapAdapter implements DeviceAdapter {
  private readonly transport: BridgeTransport;
  private readonly clock: Clock;
  private readonly commandTimeoutMs: number;
  private readonly queryTimeoutMs: number;
  private frameSource: MjpegFrameSource | null = null;
  /** Owners this adapter acquired, released on shutdown. */
  private readonly held: OwnerIdentity[] = [];

  constructor(options: SideTapAdapterOptions) {
    this.transport = options.transport;
    this.clock = options.clock ?? systemClock;
    this.commandTimeoutMs = options.commandTimeoutMs ?? 45_000;
    this.queryTimeoutMs = options.queryTimeoutMs ?? 15_000;
    this.decodeFrame = options.decodeFrame ?? null;
  }

  private readonly decodeFrame: ((jpeg: Uint8Array) => DecodedImage | null) | null;

  // ---- lifecycle -----------------------------------------------------------

  /** Whether the bridge answers, WDA is up on loopback, and the phone is locked (null if unknown). */
  async health(): Promise<{ bridge: boolean; wda: boolean; locked: boolean | null }> {
    try {
      const reply = await this.transport.request("health", {}, this.queryTimeoutMs);
      const v = reply.ok && isObject(reply.value) ? reply.value : {};
      return { bridge: true, wda: v.wdaUp === true, locked: typeof v.locked === "boolean" ? v.locked : null };
    } catch {
      return { bridge: false, wda: false, locked: null };
    }
  }

  /** Releases ownership this adapter acquired, then stops the bridge. */
  async shutdown(): Promise<void> {
    for (const owner of [...this.held]) {
      await this.releaseOwnership(owner);
    }
    await this.transport.close();
  }

  // ---- contract ------------------------------------------------------------

  async observe(as: OwnerIdentity): Promise<AdapterResult<Observation>> {
    const live = this.frameSource?.latest();
    if (this.decodeFrame && this.frameSource && live && this.clock.now() - live.timestamp <= FRAME_FRESH_MS) {
      const fromStream = await this.observeFromStream(as, this.frameSource, this.decodeFrame);
      if (fromStream) return fromStream;
    }
    return this.observeWithScreenshot(as);
  }

  /**
   * The UI tree from WDA and the picture from the live stream: the first frame taken
   * after the tree read started. Null when no such frame comes or it cannot be decoded,
   * so the caller takes a WDA screenshot instead.
   */
  private async observeFromStream(
    as: OwnerIdentity,
    source: MjpegFrameSource,
    decode: (jpeg: Uint8Array) => DecodedImage | null,
  ): Promise<AdapterResult<Observation> | null> {
    const started = this.clock.now();
    const r = await this.call("observe", { as, screenshot: false }, this.queryTimeoutMs, "observation-unavailable");
    if (!r.ok) return r;
    const tree = parseTree(r.value);
    if (!tree) return fail("observe", "observation-unavailable", "malformed observation from bridge");
    const frame = await source.frameSince(started, FRAME_WAIT_MS);
    const img = frame ? decode(frame.data) : null;
    if (!frame || !img) return null;
    return ok({
      screenshot: frame.data,
      uiSummary: tree.uiSummary,
      fingerprint: tree.fingerprint,
      timestamp: tree.timestamp,
      ...(tree.screenSize ? { screenSize: tree.screenSize } : {}),
      ...(tree.keyboardVisible !== undefined ? { keyboardVisible: tree.keyboardVisible } : {}),
      // Marked as a frame hash: it is never compared with a PNG screenshot's hash.
      pixelHash: FRAME_PIXEL_HASH_PREFIX + coarsePixelHash(img),
    });
  }

  private async observeWithScreenshot(as: OwnerIdentity): Promise<AdapterResult<Observation>> {
    const r = await this.call("observe", { as }, this.queryTimeoutMs, "observation-unavailable");
    if (!r.ok) return r;
    const v = r.value;
    if (
      !isObject(v) ||
      typeof v.screenshot !== "string" ||
      typeof v.uiSummary !== "string" ||
      typeof v.fingerprint !== "string" ||
      typeof v.timestamp !== "number"
    ) {
      return fail("observe", "observation-unavailable", "malformed observation from bridge");
    }
    const size = isObject(v.screenSize) ? v.screenSize : null;
    const screenSize =
      size && typeof size.width === "number" && typeof size.height === "number" && size.width > 0 && size.height > 0
        ? { width: size.width, height: size.height }
        : undefined;
    const screenshot = new Uint8Array(Buffer.from(v.screenshot, "base64"));
    const pixelHash = pngPixelHash(screenshot);
    return ok({
      screenshot,
      uiSummary: v.uiSummary,
      fingerprint: v.fingerprint,
      timestamp: v.timestamp,
      ...(screenSize ? { screenSize } : {}),
      ...(typeof v.keyboardVisible === "boolean" ? { keyboardVisible: v.keyboardVisible } : {}),
      ...(pixelHash ? { pixelHash } : {}),
    });
  }

  async frames(): Promise<AdapterResult<FrameSource>> {
    if (this.frameSource) return ok(this.frameSource);
    const r = await this.call("frames", {}, this.queryTimeoutMs);
    if (!r.ok) return r;
    const url = isObject(r.value) ? r.value.mjpegUrl : undefined;
    if (typeof url !== "string" || !isLoopbackUrl(url)) {
      return fail("frames", "unknown", "frame source is not on loopback");
    }
    this.frameSource = new MjpegFrameSource(url, this.clock);
    return ok(this.frameSource);
  }

  tap(as: OwnerIdentity, point: Point): Promise<AdapterResult<CommandReceipt>> {
    return this.command("tap", { as, point });
  }

  swipe(as: OwnerIdentity, input: SwipeInput): Promise<AdapterResult<CommandReceipt>> {
    return this.command("swipe", { as, from: input.from, to: input.to, durationMs: input.durationMs });
  }

  text(as: OwnerIdentity, value: string): Promise<AdapterResult<CommandReceipt>> {
    return this.command("text", { as, value });
  }

  async acquireOwnership(owner: OwnerIdentity): Promise<AdapterResult<OwnershipState>> {
    const r = await this.ownership("acquireOwnership", { owner });
    if (r.ok && !this.held.some((o) => sameOwner(o, owner))) this.held.push(owner);
    return r;
  }

  async releaseOwnership(owner: OwnerIdentity): Promise<AdapterResult<OwnershipState>> {
    const r = await this.ownership("releaseOwnership", { owner });
    // Forget the owner once released, or once the bridge says it no longer owns.
    if (r.ok || r.error.code === "not-owner") this.forget(owner);
    return r;
  }

  getOwnership(): Promise<AdapterResult<OwnershipState>> {
    return this.ownership("getOwnership", {});
  }

  async revokeOwnership(): Promise<AdapterResult<OwnershipState>> {
    const r = await this.ownership("revokeOwnership", {});
    if (r.ok) this.held.length = 0;
    return r;
  }

  async getStopState(): Promise<AdapterResult<boolean>> {
    const r = await this.call("getStopState", {}, this.queryTimeoutMs);
    if (!r.ok) return r;
    return typeof r.value === "boolean" ? ok(r.value) : fail("getStopState", "unknown", "malformed reply");
  }

  async setStopState(engaged: boolean): Promise<AdapterResult<boolean>> {
    const r = await this.call("setStopState", { engaged }, this.queryTimeoutMs);
    if (!r.ok) return r;
    return typeof r.value === "boolean" ? ok(r.value) : fail("setStopState", "unknown", "malformed reply");
  }

  // ---- internals -----------------------------------------------------------

  private forget(owner: OwnerIdentity): void {
    const i = this.held.findIndex((o) => sameOwner(o, owner));
    if (i >= 0) this.held.splice(i, 1);
  }

  private async call(
    op: DeviceOperation,
    args: Record<string, unknown>,
    timeoutMs: number,
    transportCode: AdapterErrorCode = "device-unreachable",
  ): Promise<AdapterResult<unknown>> {
    let reply: BridgeReply;
    try {
      reply = await this.transport.request(op, args, timeoutMs);
    } catch (e) {
      const detail = e instanceof TransportError ? `bridge ${e.failure}` : "bridge unavailable";
      return fail(op, transportCode, detail);
    }
    if (reply.ok) return ok(reply.value);
    return fail(op, toCode(reply.error.code), reply.error.detail);
  }

  private async command(op: CommandOperation, args: Record<string, unknown>): Promise<AdapterResult<CommandReceipt>> {
    let reply: BridgeReply;
    try {
      reply = await this.transport.request(op, args, this.commandTimeoutMs);
    } catch (e) {
      if (e instanceof TransportError && e.failure === "not-running") {
        // Nothing was sent.
        return fail(op, "device-unreachable", "bridge not running");
      }
      // The request was written; it may have reached the phone. Never claim either way.
      return ok({ accepted: false, confirmation: "unconfirmed", errorCode: "device-unreachable" });
    }
    if (!reply.ok) return fail(op, toCode(reply.error.code), reply.error.detail);
    const v = reply.value;
    if (!isObject(v) || typeof v.accepted !== "boolean" || typeof v.confirmation !== "string" || !CONFIRMATIONS.has(v.confirmation)) {
      return ok({ accepted: false, confirmation: "unconfirmed", errorCode: "unknown" });
    }
    const receipt: CommandReceipt =
      typeof v.errorCode === "string"
        ? { accepted: v.accepted, confirmation: v.confirmation as CommandConfirmation, errorCode: toCode(v.errorCode) }
        : { accepted: v.accepted, confirmation: v.confirmation as CommandConfirmation };
    return ok(receipt);
  }

  private async ownership(op: DeviceOperation, args: Record<string, unknown>): Promise<AdapterResult<OwnershipState>> {
    const r = await this.call(op, args, this.queryTimeoutMs);
    if (!r.ok) return r;
    const state = parseOwnership(r.value);
    return state ? ok(state) : fail(op, "unknown", "malformed ownership reply");
  }
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function parseOwnership(v: unknown): OwnershipState | null {
  if (!isObject(v) || typeof v.commandInFlight !== "boolean") return null;
  if (v.owner === null) return { owner: null, commandInFlight: v.commandInFlight };
  const o = v.owner;
  if (!isObject(o) || typeof o.kind !== "string" || !OWNER_KINDS.has(o.kind) || typeof o.id !== "string") return null;
  return { owner: { kind: o.kind as OwnerIdentity["kind"], id: o.id }, commandInFlight: v.commandInFlight };
}

export interface CreateSideTapAdapterOptions extends SpawnBridgeOptions {
  readonly clock?: Clock;
  readonly decodeFrame?: (jpeg: Uint8Array) => DecodedImage | null;
}

/** Starts the Python bridge as a child process and returns the adapter. */
export function createSideTapAdapter(options: CreateSideTapAdapterOptions = {}): SideTapAdapter {
  const transport = new ProcessBridgeTransport(options);
  return new SideTapAdapter({
    transport,
    ...(options.clock ? { clock: options.clock } : {}),
    ...(options.decodeFrame ? { decodeFrame: options.decodeFrame } : {}),
  });
}

interface TreeObservation {
  readonly uiSummary: string;
  readonly fingerprint: string;
  readonly timestamp: number;
  readonly screenSize?: { readonly width: number; readonly height: number };
  readonly keyboardVisible?: boolean;
}

/** The tree part of a bridge observation. */
function parseTree(v: unknown): TreeObservation | null {
  if (!isObject(v) || typeof v.uiSummary !== "string" || typeof v.fingerprint !== "string" || typeof v.timestamp !== "number") return null;
  const size = isObject(v.screenSize) ? v.screenSize : null;
  const screenSize =
    size && typeof size.width === "number" && typeof size.height === "number" && size.width > 0 && size.height > 0
      ? { width: size.width, height: size.height }
      : undefined;
  return {
    uiSummary: v.uiSummary,
    fingerprint: v.fingerprint,
    timestamp: v.timestamp,
    ...(screenSize ? { screenSize } : {}),
    ...(typeof v.keyboardVisible === "boolean" ? { keyboardVisible: v.keyboardVisible } : {}),
  };
}
