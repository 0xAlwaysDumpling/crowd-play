// Shapes of the Room server API (packages/room-server/src/server.ts). Kept here as
// plain types so the browser bundle does not pull in server code.

export type ActionKind = "tap" | "swipe" | "text" | "agent-task";

export interface Point {
  readonly x: number;
  readonly y: number;
}

export type ActionParams =
  | { readonly kind: "tap"; readonly point: Point }
  | { readonly kind: "swipe"; readonly from: Point; readonly to: Point; readonly durationMs: number }
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "agent-task"; readonly instruction: string };

export interface ViewerState {
  readonly viewerId: string;
  readonly mode: "turn" | "anarchy";
  readonly yourTurn: boolean;
  /** Index in the turn queue, or -1 when not queued. */
  readonly queuePosition: number;
  readonly blocked: { readonly flag: string; readonly message: string } | null;
  readonly fingerprint: string | null;
  readonly screenSize: { readonly width: number; readonly height: number } | null;
  readonly allowed: readonly ActionKind[];
  /** Viewers present, in join order (Requirement 17.3). Optional: older servers omit it. */
  readonly viewers?: readonly { readonly id: string; readonly name: string }[];
  /** The turn holder in turn mode, else null. */
  readonly turnHolderId?: string | null;
  /** Time left in the current turn when the event was sent, or null outside turn mode. */
  readonly turnRemainingMs?: number | null;
  readonly turnDurationMs?: number;
}

/** `GET /lobby`: what the join sheet shows before joining (Requirement 17.1). */
export interface Lobby {
  readonly viewers: number;
  readonly rules: RoomRules;
}

/** Payload of the `rules` event: the Host's current Room_Rules. */
export interface RoomRules {
  readonly admissionMode: "turn" | "anarchy";
  readonly turnDurationMs: number;
  readonly allowedActions: readonly ActionKind[];
  readonly proofVisibility: "result-only" | "blurred" | "full";
  readonly aiEnabled: boolean;
  readonly screenshotPermission: boolean;
  readonly chatMute: boolean;
  /**
   * Swipe-night Requirement 2.6. Optional: older servers omit it. Read it through
   * `normalizeTheme`, which maps missing or unknown values to `"default"` (Requirement 2.7).
   */
  readonly roomTheme?: RoomTheme;
}

// Mirrors `RoomTheme` and `SwipeDirection` in packages/core/src/models.ts. Defined locally
// because the viewer bundle does not depend on @phone-harness/core.
export type RoomTheme = "default" | "swipe-night";
export type SwipeDirection = "left" | "right" | "up" | "down";

/** Swipe-night Requirement 2.7: anything other than `"swipe-night"` renders the default theme. */
export function normalizeTheme(v: unknown): RoomTheme {
  return v === "swipe-night" ? "swipe-night" : "default";
}

/** A Room_Chat message, as sent on the `chat` event and returned by `POST /chat`. */
export interface ChatEntry {
  /** Monotonic per room; used to dedupe the replay after a reconnect. */
  readonly id: number;
  /** Sender's display name as recorded by the server. */
  readonly name: string;
  readonly at: number;
  readonly kind: "text" | "reaction" | "notice";
  /** Plain text (never markup), the reaction glyph, or the notice text. */
  readonly text: string;
}

export type ChatSendKind = "text" | "reaction";

/** The reactions of the `default` theme (Requirement 15.11). */
export const DEFAULT_REACTIONS = ["😂", "👏", "😱", "🔥"] as const;
/** Back-compat alias of `DEFAULT_REACTIONS`. */
export const REACTIONS = DEFAULT_REACTIONS;
/**
 * Swipe-night Requirement 3.4. Matches the server's whitelist exactly: the heart is the
 * emoji form U+2764 U+FE0F.
 */
export const SWIPE_NIGHT_REACTIONS = ["\u2764\uFE0F", "🚩", "😂", "🙈"] as const;

export type Reaction = (typeof DEFAULT_REACTIONS)[number] | (typeof SWIPE_NIGHT_REACTIONS)[number];

/** The reaction buttons to show under a Room_Theme (Requirements 3.4, 3.5). */
export function reactionsFor(theme: RoomTheme): readonly Reaction[] {
  return theme === "swipe-night" ? SWIPE_NIGHT_REACTIONS : DEFAULT_REACTIONS;
}

/** Why a chat send or shot-saved notice was refused. */
export type ChatErrorReason =
  | "not-joined" // 401
  | "chat-muted" // 403 chat-muted
  | "screenshots-off" // 403 on /shot-saved
  | "not-allowed" // any other 403
  | "rate-limited" // 429
  | "invalid" // 400 / 413 / 415
  | "room-ended" // 404
  | "network"
  | "unknown";

export type ResultKind = "succeeded" | "failed" | "uncertain";

export interface ViewerProof {
  readonly requestId: string;
  readonly description: string;
  readonly result: ResultKind;
  readonly timestamp: number;
  readonly elapsedMs: number;
  readonly visibility: "result-only" | "blurred" | "full";
  /** Base64 PNG or JPEG. */
  readonly beforeImage?: string;
  readonly afterImage?: string;
}

export type ActionOutcome =
  | { readonly status: "rejected"; readonly stage: string; readonly reason: string; readonly fingerprint?: string }
  | { readonly status: "completed"; readonly result: ResultKind; readonly proof: ViewerProof };

/**
 * A phone action entry for the chat stream. `at` is when it finished (results) or
 * arrived (rejections, uncertain notices), in ms since the epoch.
 */
/**
 * Swipe metadata the server attaches to a swipe action's `result` event (swipe-night
 * Requirement 6.1). `path` points are fractions (0..1) of the phone screen; it is omitted
 * when the server does not know the screen size.
 */
export interface SwipeMeta {
  readonly direction: SwipeDirection;
  readonly path?: { readonly from: Point; readonly to: Point };
}

export type ActivityItem =
  | {
      readonly id: number;
      readonly at: number;
      readonly kind: "result";
      readonly proof: ViewerProof;
      readonly mine: boolean;
      readonly name: string | null;
      /** Present only for swipe actions from a server that sends it. */
      readonly swipe?: SwipeMeta;
    }
  | { readonly id: number; readonly at: number; readonly kind: "rejected"; readonly message: string }
  | { readonly id: number; readonly at: number; readonly kind: "uncertain"; readonly message: string };
