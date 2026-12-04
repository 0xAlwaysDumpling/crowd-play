/**
 * Room, action, proof, and settings models (design: Data Models).
 * Observation, CommandReceipt, and ownership types come from the adapter contract.
 */
import type { Observation, OwnerIdentity, Point } from "@phone-harness/adapter-contract";
import type { SharingProviderId } from "@phone-harness/sharing-contract";

export type AdmissionMode = "anarchy" | "turn";
/** Requirement 5.7. */
export const DEFAULT_ADMISSION_MODE: AdmissionMode = "turn";

export type ProofVisibility = "full" | "blurred" | "result-only";
/** Requirement 9.11. */
export const DEFAULT_PROOF_VISIBILITY: ProofVisibility = "result-only";

export type ActionResult = "succeeded" | "failed" | "uncertain";

export interface HoldFlags {
  readonly stop: boolean;
  readonly takeover: boolean;
  readonly failure: boolean;
  readonly crash: boolean;
  readonly uncertain: boolean;
}

export const NO_HOLDS: HoldFlags = {
  stop: false,
  takeover: false,
  failure: false,
  crash: false,
  uncertain: false,
};

export type RoomState = "active" | "paused" | "ended";

export interface Viewer {
  readonly id: string;
  readonly joinedAt: number;
  readonly connected: boolean;
}

export interface Room {
  readonly id: string;
  /** Unguessable token embedded in the Room_Link. */
  readonly linkToken: string;
  readonly state: RoomState;
  readonly admissionMode: AdmissionMode;
  readonly turnDurationMs: number;
  readonly viewers: readonly Viewer[];
  readonly holds: HoldFlags;
  readonly activeSharingProvider: SharingProviderId | null;
}

export interface TurnState {
  readonly holder: string | null;
  /** Viewer ids waiting for a turn, in order. */
  readonly queue: readonly string[];
  readonly turnStartedAt: number | null;
}

export type ActionKind = "tap" | "swipe" | "text" | "agent-task";

export type ActionParameters =
  | { readonly kind: "tap"; readonly point: Point }
  | { readonly kind: "swipe"; readonly from: Point; readonly to: Point; readonly durationMs: number }
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "agent-task"; readonly instruction: string };

export interface ActionRequest {
  readonly id: string;
  readonly viewerId: string;
  readonly params: ActionParameters;
  /** Fingerprint of the screen the Viewer acted on (Requirement 8.3). */
  readonly viewerFingerprint: string;
  readonly receivedAt: number;
}

export type Verdict =
  | { readonly accepted: true }
  | { readonly accepted: false; readonly reason: string };

export type PolicyVerdict = Verdict;
export type AdmissionDecision = Verdict;

export interface ProofRecord {
  readonly requestId: string;
  readonly description: string;
  readonly before: Observation | null;
  readonly after: Observation | null;
  readonly timestamp: number;
  readonly result: ActionResult;
  /** Admission to after-observation, in ms (Requirement 12.1). Null if not executed. */
  readonly elapsedMs: number | null;
}

/** Room theme (swipe-night Requirement 2.1). "default" reproduces the standard room. */
export type RoomTheme = "default" | "swipe-night";
export const DEFAULT_ROOM_THEME: RoomTheme = "default";

/** Direction of a swipe, derived from its path (swipe-night Requirement 6.2). */
export type SwipeDirection = "left" | "right" | "up" | "down";

/** Horizontal wins ties, so a perfect diagonal reads as left/right. */
export function swipeDirection(from: Point, to: Point): SwipeDirection {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? "right" : "left";
  return dy >= 0 ? "down" : "up";
}

/** Duration of a canned swipe-button swipe (swipe-night Requirements 5.2, 5.3). */
export const SWIPE_DURATION_MS = 300;
/** Minimum gap between room-wide swipes under swipe night (swipe-night Requirement 9.3). */
export const SWIPE_INTERVAL_MS = 2000;

/**
 * Canned swipe path for the swipe buttons, in absolute phone points (rounded).
 * Left: 75% → 25% of width; right: 25% → 75%; both at 50% of height.
 */
export function swipePath(
  dir: "left" | "right",
  size: { readonly width: number; readonly height: number },
): Extract<ActionParameters, { kind: "swipe" }> {
  const y = Math.round(size.height * 0.5);
  const [fx, tx] = dir === "left" ? [0.75, 0.25] : [0.25, 0.75];
  return {
    kind: "swipe",
    from: { x: Math.round(size.width * fx), y },
    to: { x: Math.round(size.width * tx), y },
    durationMs: SWIPE_DURATION_MS,
  };
}

export interface Settings {
  /** Action kinds the Host allows. */
  readonly allowedActions: readonly ActionKind[];
  readonly proofVisibility: ProofVisibility;
  readonly turnDurationMs: number;
  readonly admissionMode: AdmissionMode;
  readonly aiEnabled: boolean;
  readonly selectedSharingProvider: SharingProviderId | null;
  /** "Friends can save screenshots" (Requirement 7.2). */
  readonly screenshotPermission: boolean;
  /** Room chat off for Viewers (Requirement 7.3). */
  readonly chatMute: boolean;
  /** Room theme (swipe-night Requirement 2.1). */
  readonly roomTheme: RoomTheme;
}

export const DEFAULT_SETTINGS: Settings = {
  allowedActions: ["tap", "swipe", "text"],
  proofVisibility: DEFAULT_PROOF_VISIBILITY,
  turnDurationMs: 30_000,
  admissionMode: DEFAULT_ADMISSION_MODE,
  aiEnabled: false,
  selectedSharingProvider: null,
  screenshotPermission: false,
  chatMute: false,
  roomTheme: DEFAULT_ROOM_THEME,
};

/** Persisted before the Room acquires ownership; used for crash detection (Requirement 11.5). */
export interface OwnershipMarker {
  readonly owner: OwnerIdentity;
  readonly setAt: number;
}

export type PhonePlatform = "ios" | "android";

/** iPhone setup steps, in order (Requirement 1.1). */
export const SETUP_STEPS = [
  "usb-connected",
  "mac-trusted",
  "developer-mode",
  "wda-signed",
  "developer-certificate-trusted",
  "ui-automation-enabled",
] as const;
export const IOS_SETUP_STEPS = SETUP_STEPS;

/** Android setup steps, in order (Requirement 15.2). */
export const ANDROID_SETUP_STEPS = [
  "android-developer-options",
  "android-usb-debugging",
  "android-usb-connected",
  "android-usb-authorized",
] as const;

export type IosSetupStep = (typeof IOS_SETUP_STEPS)[number];
export type AndroidSetupStep = (typeof ANDROID_SETUP_STEPS)[number];
export type SetupStep = IosSetupStep | AndroidSetupStep;

export const SETUP_STEPS_BY_PLATFORM: Readonly<Record<PhonePlatform, readonly SetupStep[]>> = {
  ios: IOS_SETUP_STEPS,
  android: ANDROID_SETUP_STEPS,
};

export interface SetupProgress {
  readonly currentStep: SetupStep | null;
  readonly verifiedSteps: readonly SetupStep[];
  readonly lastFailure: { readonly step: SetupStep; readonly guidance: string } | null;
}
