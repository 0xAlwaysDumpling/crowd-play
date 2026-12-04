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
}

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

export type ActivityItem =
  | { readonly id: number; readonly kind: "result"; readonly proof: ViewerProof; readonly mine: boolean }
  | { readonly id: number; readonly kind: "rejected"; readonly message: string }
  | { readonly id: number; readonly kind: "uncertain"; readonly message: string };
