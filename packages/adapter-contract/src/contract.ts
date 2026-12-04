/**
 * Device_Adapter contract (backend-neutral). Requirements 2.1, 2.5.
 *
 * Nothing here names a WDA session, a SideTap route, or a control_owner file.
 * Every operation returns an AdapterResult instead of throwing, so callers must
 * handle each code in the closed error set.
 */

/** Every operation in the contract. Used for capability checks and tests. */
export const DEVICE_OPERATIONS = [
  "observe",
  "frames",
  "tap",
  "swipe",
  "text",
  "acquireOwnership",
  "releaseOwnership",
  "getOwnership",
  "revokeOwnership",
  "getStopState",
  "setStopState",
] as const;
export type DeviceOperation = (typeof DEVICE_OPERATIONS)[number];

/** Operations that send input to the phone. */
export const COMMAND_OPERATIONS = ["tap", "swipe", "text"] as const;
export type CommandOperation = (typeof COMMAND_OPERATIONS)[number];

/** The closed error set. No other code may be returned. */
export const ADAPTER_ERROR_CODES = [
  "unsupported-operation",
  "not-owner",
  "stop-engaged",
  "observation-unavailable",
  "device-unreachable",
  "command-in-flight",
  "unknown",
] as const;
export type AdapterErrorCode = (typeof ADAPTER_ERROR_CODES)[number];

export interface AdapterError {
  readonly code: AdapterErrorCode;
  readonly operation: DeviceOperation;
  /** Human-readable detail. Must not contain credentials or raw backend output. */
  readonly detail?: string;
}

export type AdapterResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: AdapterError };

export function ok<T>(value: T): AdapterResult<T> {
  return { ok: true, value };
}

export function fail<T = never>(
  operation: DeviceOperation,
  code: AdapterErrorCode,
  detail?: string,
): AdapterResult<T> {
  return { ok: false, error: detail === undefined ? { code, operation } : { code, operation, detail } };
}

/** Convenience for implementations that do not provide an operation (Requirement 2.5). */
export function unsupported<T = never>(operation: DeviceOperation): AdapterResult<T> {
  return fail(operation, "unsupported-operation", `${operation} is not supported by this adapter`);
}

/** Screen coordinates in device points. */
export interface Point {
  readonly x: number;
  readonly y: number;
}

/** A fresh capture of the phone. Never served from a cache. */
export interface Observation {
  /** Encoded screenshot bytes (JPEG or PNG). */
  readonly screenshot: Uint8Array;
  /** Backend-neutral summary of the UI state, for staleness checks and agents. */
  readonly uiSummary: string;
  /** Stable identifier of the visible screen state. Equal fingerprints mean the same screen. */
  readonly fingerprint: string;
  /** Capture time in epoch milliseconds, from the adapter's Clock. */
  readonly timestamp: number;
  /** Screen size in points (the unit tap coordinates use), when the backend reports it. */
  readonly screenSize?: { readonly width: number; readonly height: number };
  /** Whether the on-screen keyboard is showing, when the backend can tell. */
  readonly keyboardVisible?: boolean;
  /**
   * Coarse hash of the screenshot's pixels below the status bar. Used only to decide
   * whether an action changed the screen, for overlays the UI tree does not show
   * (iOS Control Center). Not used for the stale-screen check.
   */
  readonly pixelHash?: string;
}

/** One frame of the live screen for Viewers. */
export interface Frame {
  readonly data: Uint8Array;
  readonly timestamp: number;
  /** Defaults to "image/jpeg". */
  readonly mimeType?: "image/jpeg" | "image/png";
}

/** The live screen. The raw backend source stays on loopback; this is the only way out. */
export interface FrameSource {
  /** Registers a frame listener and returns a function that removes it. */
  subscribe(onFrame: (frame: Frame) => void): () => void;
}

/**
 * What the adapter knows about a command after sending it.
 * - "confirmed": the backend definitively executed the command. This is still NOT
 *   evidence that the intended screen change happened (Requirement 8.4).
 * - "definitively-failed": the backend definitively did not execute it.
 * - "unconfirmed": the outcome is unknown (timeout, dropped connection, STOP mid-flight).
 */
export type CommandConfirmation = "confirmed" | "definitively-failed" | "unconfirmed";

export interface CommandReceipt {
  /** The backend accepted the request for execution. */
  readonly accepted: boolean;
  readonly confirmation: CommandConfirmation;
  /** Set when the backend reported a problem; always within the closed set. */
  readonly errorCode?: AdapterErrorCode;
}

export type OwnerKind = "room" | "agent" | "host";

export interface OwnerIdentity {
  readonly kind: OwnerKind;
  readonly id: string;
}

export function sameOwner(a: OwnerIdentity | null | undefined, b: OwnerIdentity | null | undefined): boolean {
  return !!a && !!b && a.kind === b.kind && a.id === b.id;
}

export interface OwnershipState {
  readonly owner: OwnerIdentity | null;
  readonly commandInFlight: boolean;
}

export interface SwipeInput {
  readonly from: Point;
  readonly to: Point;
  readonly durationMs: number;
}

/**
 * The backend-neutral phone interface. The Coordinator and Policy_Engine reach the
 * phone only through this (Requirements 2.3, 2.4).
 *
 * Rules every implementation follows:
 * - observe and every command require `as` to be the current owner, else "not-owner".
 * - Commands are rejected with "stop-engaged" while STOP is engaged. observe and
 *   frames still work under STOP, so the Host can see the phone.
 * - revokeOwnership returns "command-in-flight" instead of queueing (Requirement 7.4).
 * - An operation the implementation does not provide returns "unsupported-operation"
 *   and has no side effect on the phone (Requirement 2.5).
 */
export interface DeviceAdapter {
  observe(as: OwnerIdentity): Promise<AdapterResult<Observation>>;
  frames(): Promise<AdapterResult<FrameSource>>;
  tap(as: OwnerIdentity, point: Point): Promise<AdapterResult<CommandReceipt>>;
  swipe(as: OwnerIdentity, input: SwipeInput): Promise<AdapterResult<CommandReceipt>>;
  /** Text is delivered as one batch; per-keystroke input is not validated (spike finding). */
  text(as: OwnerIdentity, value: string): Promise<AdapterResult<CommandReceipt>>;
  acquireOwnership(owner: OwnerIdentity): Promise<AdapterResult<OwnershipState>>;
  releaseOwnership(owner: OwnerIdentity): Promise<AdapterResult<OwnershipState>>;
  getOwnership(): Promise<AdapterResult<OwnershipState>>;
  /** Host Takeover. Clears the current owner unless a command is in flight. */
  revokeOwnership(): Promise<AdapterResult<OwnershipState>>;
  getStopState(): Promise<AdapterResult<boolean>>;
  setStopState(engaged: boolean): Promise<AdapterResult<boolean>>;
}
