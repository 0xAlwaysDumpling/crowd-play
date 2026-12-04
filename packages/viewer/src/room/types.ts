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

export interface Person {
  readonly id: string;
  readonly name: string;
}

/** The turn as the server last reported it. */
export interface TurnInfo {
  readonly holder: Person | null;
  readonly queue: readonly Person[];
  readonly durationMs: number;
  /** Time left in the current turn when the state was sent, or null with no turn running. */
  readonly remainingMs: number | null;
}

export interface ViewerState {
  readonly viewerId: string;
  readonly mode: "turn" | "anarchy";
  readonly yourTurn: boolean;
  /** Index in the turn queue, or -1 when not queued. */
  readonly queuePosition: number;
  readonly blocked: { readonly flag: string; readonly message: string } | null;
  readonly fingerprint: string | null;
  readonly screenSize: { readonly width: number; readonly height: number } | null;
  /** The action running on the phone right now (anyone's); input waits until it ends. */
  readonly acting?: Acting | null;
  /** Whether the phone's keyboard is showing; null when the phone cannot tell. */
  readonly keyboard?: boolean | null;
  readonly allowed: readonly ActionKind[];
  /** Added with the platform redesign; absent from older servers. */
  readonly phoneName?: string | null;
  readonly viewers?: readonly Person[];
  readonly turn?: TurnInfo;
}

/** Room rules, from the `rules` event and the lobby. */
export interface RoomRules {
  readonly allowedActions: readonly ActionKind[];
  readonly proofVisibility: "result-only" | "blurred" | "full";
  readonly turnDurationMs: number;
  readonly admissionMode: "turn" | "anarchy";
  readonly aiEnabled: boolean;
  readonly screenshotPermission: boolean;
  readonly chatMute: boolean;
}

/** What the join sheet shows before the friend picks a name. */
export interface Lobby {
  readonly phoneName: string | null;
  readonly viewers: number;
  readonly names: readonly string[];
  readonly rules: RoomRules;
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

/** The `result` event: a proof plus who acted. */
export type ResultEvent = ViewerProof & { readonly mine: boolean; readonly viewerId?: string; readonly by?: string | null };

/** One Room_Chat entry. `text` is plain text and is only ever rendered as a React child. */
export interface ChatEntry {
  readonly id: string;
  readonly seq: number;
  readonly at: number;
  /** "ai": a question someone asked the AI. */
  readonly kind: "message" | "reaction" | "notice" | "ai";
  readonly viewerId: string;
  readonly name: string;
  readonly text: string;
}

/** A phone action (or a refused one) for the combined chat stream. */
export interface ActionEntry {
  readonly id: string;
  readonly at: number;
  /** The actor's name; null when unknown. */
  readonly by: string | null;
  readonly mine: boolean;
  readonly description: string;
  readonly result: ResultKind | "rejected";
  /** For a refused or uncertain action: why. */
  readonly message?: string;
}

export type StreamItem =
  | { readonly type: "chat"; readonly at: number; readonly entry: ChatEntry }
  | { readonly type: "action"; readonly at: number; readonly entry: ActionEntry };

/** Where the running action touches the screen. */
export type ActingTarget = { readonly point: Point } | { readonly from: Point; readonly to: Point };

/** The action running on the phone, as everyone sees it. phase and target are absent from older servers. */
export interface Acting {
  readonly name: string;
  readonly kind: string;
  readonly mine: boolean;
  /** waiting: queued or the phone is being read; running: sent to the phone; checking: confirming what happened. */
  readonly phase?: "waiting" | "running" | "checking";
  readonly target?: ActingTarget;
}
