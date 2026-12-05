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
  /** Milliseconds from receipt to each step, for tuning. */
  readonly timings?: {
    readonly startedMs: number;
    readonly checkedMs: number;
    readonly sentMs: number | null;
    readonly settledMs: number | null;
    readonly path: "frames" | "ui";
  };
}

export interface Settings {
  /** Action kinds the Host allows. */
  readonly allowedActions: readonly ActionKind[];
  readonly proofVisibility: ProofVisibility;
  readonly turnDurationMs: number;
  readonly admissionMode: AdmissionMode;
  readonly aiEnabled: boolean;
  /** Friends may save screenshots of the live screen in their own browser. */
  readonly screenshotPermission: boolean;
  /** Room chat is turned off: friends cannot send messages or reactions. */
  readonly chatMute: boolean;
  /** The one app the AI may act in (its name as the phone shows it); "" = any app. */
  readonly aiApp: string;
  /** What the AI may do on the phone. */
  readonly aiActions: readonly AiActionKind[];
  readonly selectedSharingProvider: SharingProviderId | null;
}

export type AiActionKind = "tap" | "swipe" | "text";
export const AI_ACTION_KINDS: readonly AiActionKind[] = ["tap", "swipe", "text"];

/** The app on screen, from an observation's UI summary ("Application:Hinge"). */
export function foregroundApp(uiSummary: string): string | null {
  const m = /^Application:(.+)$/m.exec(uiSummary);
  return m ? m[1]!.trim() || null : null;
}

export const DEFAULT_SETTINGS: Settings = {
  allowedActions: ["tap", "swipe", "text"],
  proofVisibility: DEFAULT_PROOF_VISIBILITY,
  turnDurationMs: 30_000,
  admissionMode: DEFAULT_ADMISSION_MODE,
  aiEnabled: false,
  screenshotPermission: false,
  chatMute: false,
  aiApp: "",
  aiActions: AI_ACTION_KINDS,
  selectedSharingProvider: null,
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
