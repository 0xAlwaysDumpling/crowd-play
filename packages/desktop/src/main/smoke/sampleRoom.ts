/**
 * A real RoomServer on 127.0.0.1 with a fake phone, for the Smoke_Run Viewer_Page
 * screenshots (Requirement 19.2). Friends join, chat and act over the server's own HTTP
 * routes, so the shots show the built viewer against the real routes, CSP and events.
 * No phone, no tunnel: the "phone" is FakeDeviceAdapter and the screen a fixed image.
 */
import { request } from "node:http";
import { type Clock, FakeDeviceAdapter, type Frame, type FrameSource, type OwnerIdentity } from "@phone-harness/adapter-contract";
import {
  type ActionParameters,
  AdmissionController,
  Coordinator,
  DEFAULT_SETTINGS,
  InMemoryMarkerStore,
  PolicyEngine,
  RoomHolds,
  SWIPE_INTERVAL_MS,
  type Settings,
  type SwipeDirection,
  swipePath,
} from "@phone-harness/core";
import { type ChatEntry, RoomServer, swipeMeta } from "@phone-harness/room-server";

export interface SampleRoomOptions {
  /** Build output of packages/viewer (index.html and assets/). */
  readonly viewerDir: string;
  /** The phone screen every frame shows. */
  readonly frame: Frame;
  readonly screenSize: { readonly width: number; readonly height: number };
  /** The Room_Rules; defaults to SAMPLE_ROOM_RULES. */
  readonly rules?: Partial<Settings>;
}
/** The two Swipe_Controls directions. */
export type SwipeButton = Extract<SwipeDirection, "left" | "right">;
/** What POST /action answered. */
export interface SampleActionOutcome {
  readonly httpStatus: number;
  readonly status?: string;
  readonly stage?: string;
  readonly reason?: string;
}

/** A friend joined over HTTP, with an open events stream so the server keeps them. */
export interface SampleFriend {
  readonly name: string;
  readonly key: string;
  /** The Viewer id the server gave at join. */
  readonly id: string;
  chat(kind: "text" | "reaction", text: string): Promise<number>;
  shotSaved(): Promise<number>;
  tap(x: number, y: number): Promise<number>;
  /** A Swipe_Controls swipe (core `swipePath`) through POST /action, so the `result` event carries swipe metadata. */
  swipe(direction: SwipeButton): Promise<SampleActionOutcome>;
}

const ROOM: OwnerIdentity = { kind: "room", id: "smoke" };

export const SAMPLE_ROOM_RULES: Partial<Settings> = {
  admissionMode: "turn",
  turnDurationMs: 30_000,
  allowedActions: ["tap", "swipe", "text"],
  proofVisibility: "result-only",
  screenshotPermission: true,
  chatMute: false,
};

/** The Swipe_Night_Preset values (renderer rules/presets.ts; smoke.test.ts checks they match). */
export const SWIPE_NIGHT_ROOM_RULES: Partial<Settings> = {
  admissionMode: "turn",
  turnDurationMs: 20_000,
  allowedActions: ["swipe"],
  proofVisibility: "result-only",
  aiEnabled: false,
  screenshotPermission: false,
  chatMute: false,
  roomTheme: "swipe-night",
};
/**
 * One step of a sample swipe night: a friend swipes, chats or reacts, or the turn moves on
 * until `turn` holds it. Steps name friends; the room skips its clock to their turn first.
 */
export type SwipeNightStep =
  | { readonly who: string; readonly swipe: SwipeButton }
  | { readonly who: string; readonly text: string }
  | { readonly who: string; readonly reaction: string }
  | { readonly turn: string };
/**
 * The friends of the swipe-night shots, in join order, after the Reference_Images (avatars
 * M, L, A and one more). The viewer tab joins as "Sam" right after Maya, so Sam is next
 * whenever Maya holds the turn.
 */
export const SWIPE_NIGHT_FRIENDS = ["Maya", "Sam", "Leo", "Ava"] as const;
/**
 * The swipe-night room's history, after the swipe-night prototype (prototype.html?app=dating): Maya swipes
 * left, Leo swipes right on the "kindling" sample profile, the room reacts with the
 * swipe-night Reaction_Set, and the turn ends with Maya holding it and Sam next.
 */
export const SWIPE_NIGHT_SCRIPT: readonly SwipeNightStep[] = [
  { who: "Maya", swipe: "left" },
  { who: "Ava", text: "NO not that one, he had a sailboat" },
  { who: "Leo", text: "my turn. jordan climbs, johnny climbs. it's fate" },
  { who: "Leo", swipe: "right" },
  { who: "Ava", reaction: "\u2764\uFE0F" },
  { who: "Maya", text: "\"will judge your coffee order\" is a red flag" },
  { who: "Maya", reaction: "🚩" },
  { turn: "Maya" },
];
/**
 * The rooms' clock: real time plus a skew that `skip` moves forward, firing due timers, so
 * turns can pass and the 2 s swipe gate can clear without waiting.
 */
class SkippableClock implements Clock {
  private skew = 0;
  private seq = 0;
  private readonly timers = new Map<number, { dueAt: number; fn: () => void; handle: ReturnType<typeof setTimeout> }>();
  now(): number {
    return Date.now() + this.skew;
  }
  setTimer(delayMs: number, fn: () => void): () => void {
    const id = ++this.seq;
    this.arm(id, this.now() + Math.max(0, delayMs), fn);
    return () => {
      const t = this.timers.get(id);
      if (t) clearTimeout(t.handle);
      this.timers.delete(id);
    };
  }
  skip(ms: number): void {
    this.skew += Math.max(0, ms);
    for (;;) {
      const now = this.now();
      const due = [...this.timers].filter(([, t]) => t.dueAt <= now).sort((a, b) => a[1].dueAt - b[1].dueAt || a[0] - b[0])[0];
      if (!due) break;
      this.fire(due[0]);
    }
    // Re-arm the rest against the new skew.
    for (const [id, t] of [...this.timers]) {
      clearTimeout(t.handle);
      this.arm(id, t.dueAt, t.fn);
    }
  }
  private arm(id: number, dueAt: number, fn: () => void): void {
    const handle = setTimeout(() => this.fire(id), Math.max(0, dueAt - this.now()));
    this.timers.set(id, { dueAt, fn, handle });
  }
  private fire(id: number): void {
    const t = this.timers.get(id);
    if (!t) return;
    clearTimeout(t.handle);
    this.timers.delete(id);
    t.fn();
  }
}
/** A swipe that went through, as the Room_Server's `result` event names it. */
export interface SampleSwipeResult {
  readonly name: string | null;
  readonly direction: SwipeDirection;
  readonly result: string;
}
export class SampleRoom {
  /** The last screen fingerprint a friend saw. */
  private fingerprint = "screen-0";
  /** Swipe results of the current room, oldest first. */
  private readonly swipes: SampleSwipeResult[] = [];

  private constructor(
    private readonly server: RoomServer,
    private readonly coordinator: Coordinator,
    private readonly port: number,
    private readonly options: SampleRoomOptions,
    private readonly closers: (() => void)[],
    private readonly clock: SkippableClock,
    private readonly admission: AdmissionController,
  ) {}

  static async start(options: SampleRoomOptions): Promise<SampleRoom> {
    // Each command changes the screen, so friends' taps classify as done.
    let screen = 0;
    // One clock for the room and the phone, so a swipe's result time (admitted time plus the
    // phone's elapsed time) sits on the same timeline as chat when the room skips ahead.
    const clock = new SkippableClock();
    const adapter = new FakeDeviceAdapter({
      clock,
      commandOutcome: () => ({ confirmation: "confirmed", nextScreen: { fingerprint: `screen-${++screen}`, uiSummary: "" } }),
    });
    const holds = new RoomHolds(adapter, ROOM, new InMemoryMarkerStore(), Date.now);
    await holds.acquire();
    const settings: Settings = { ...DEFAULT_SETTINGS, ...(options.rules ?? SAMPLE_ROOM_RULES) };
    const admission = new AdmissionController(clock, settings.turnDurationMs);
    admission.setMode(settings.admissionMode);
    const ref: { rs?: RoomServer; room?: SampleRoom } = {};
    const coordinator = new Coordinator({
      adapter,
      room: ROOM,
      holds,
      policy: new PolicyEngine(adapter, ROOM, () => settings),
      admission,
      proofs: { save: async () => {} },
      clock,
      onEvent: (e) => {
        if (e.type === "result") {
          const meta = swipeMeta(e.params, options.screenSize);
          if (meta) ref.room?.swipes.push({ name: ref.rs?.viewerName(e.viewerId) ?? null, direction: meta.direction, result: e.proof.result });
        }
        ref.rs?.handleCoordinatorEvent(e);
      },
    });
    const frames: FrameSource = {
      subscribe(onFrame) {
        const send = () => onFrame({ ...options.frame, timestamp: Date.now() });
        send();
        const timer = setInterval(send, 1000);
        return () => clearInterval(timer);
      },
    };
    const server = new RoomServer({
      coordinator,
      admission,
      holds,
      frames: async () => frames,
      settings: () => settings,
      exposure: { reachabilityToken: () => "smoke", endRoom: async () => null },
      clock,
      viewerDir: options.viewerDir,
    });
    ref.rs = server;
    const port = await server.listen();
    ref.room = new SampleRoom(server, coordinator, port, options, [], clock, admission);
    return ref.room;
  }

  /** Starts a new room (ending any current one) and returns its link on 127.0.0.1. */
  async newRoom(): Promise<string> {
    for (const c of this.closers.splice(0)) c();
    await this.server.endRoom();
    this.swipes.length = 0;
    const link = this.server.startRoom(`http://127.0.0.1:${this.port}`);
    // A first look, so the viewer knows the screen size and friends' taps have a fingerprint.
    const obs = await this.coordinator.refresh();
    this.fingerprint = obs?.fingerprint ?? this.fingerprint;
    this.server.handleCoordinatorEvent({
      type: "observation",
      fingerprint: this.fingerprint,
      timestamp: Date.now(),
      screenSize: this.options.screenSize,
    });
    return link;
  }

  /** Joins a friend over POST /join and keeps their events stream open. */
  async join(link: string, name: string): Promise<SampleFriend> {
    const base = new URL(link).pathname;
    const res = await this.http("POST", `${base}/join`, { name });
    const { viewerKey, viewerId } = JSON.parse(res.body) as { viewerKey: string; viewerId: string };
    const req = request({ host: "127.0.0.1", port: this.port, path: `${base}/events?key=${encodeURIComponent(viewerKey)}`, method: "GET" });
    req.on("response", (r) => r.resume());
    req.on("error", () => {});
    req.end();
    this.closers.push(() => req.destroy());
    const headers = { "X-Viewer-Key": viewerKey };
    const act = async (params: ActionParameters): Promise<SampleActionOutcome> => {
      // The server names the current screen when an action is refused as stale; act again on it.
      let fingerprint = this.fingerprint;
      for (let attempt = 0; attempt < 2; attempt++) {
        const r = await this.http("POST", `${base}/action`, { params, fingerprint }, headers);
        const out = JSON.parse(r.body) as { status?: string; stage?: string; reason?: string; fingerprint?: string };
        if (out.status !== "rejected" || !out.fingerprint) return { httpStatus: r.status, status: out.status, stage: out.stage, reason: out.reason };
        fingerprint = this.fingerprint = out.fingerprint;
      }
      return { httpStatus: 409, status: "rejected", stage: "fingerprint" };
    };
    return {
      name,
      key: viewerKey,
      id: viewerId,
      chat: async (kind, text) => (await this.http("POST", `${base}/chat`, { kind, text }, headers)).status,
      shotSaved: async () => (await this.http("POST", `${base}/shot-saved`, {}, headers)).status,
      tap: async (x, y) => (await act({ kind: "tap", point: { x, y } })).httpStatus,
      swipe: (direction) => act(swipePath(direction, this.options.screenSize)),
    };
  }
  /** The current room's Room_Chat, oldest first. */
  chat(): ChatEntry[] {
    return this.server.chatEntries();
  }
  /** The current room's swipe results, oldest first. */
  swipeResults(): SampleSwipeResult[] {
    return [...this.swipes];
  }
  /** Moves the room's clock forward by `ms`: turns that end meanwhile pass, rate windows clear. */
  skip(ms: number): void {
    this.clock.skip(ms);
  }
  /** The name of the Viewer holding the turn, or null. */
  turnHolder(): string | null {
    const holder = this.admission.turnState().holder;
    return holder ? this.server.viewerName(holder) : null;
  }
  /**
   * Ends turns until the Viewer named `name` holds the turn. False if they are not in the
   * room or the turn never reaches them.
   */
  turnTo(name: string): boolean {
    for (let i = 0; i <= this.server.viewerCount(); i++) {
      if (this.turnHolder() === name) return true;
      const t = this.admission.turnState();
      const left = t.turnStartedAt === null ? 0 : t.turnStartedAt + this.turnDurationMs() - this.clock.now();
      this.clock.skip(Math.max(0, left) + 1);
    }
    return this.turnHolder() === name;
  }
  /**
   * Plays a sample script through the real routes. `friends` are the HTTP friends by name;
   * steps naming anyone else (the viewer tab) only move the turn. Throws on a refused step,
   * so a broken script shows in the smoke report rather than as a silently empty chat.
   */
  async play(friends: readonly SampleFriend[], script: readonly SwipeNightStep[]): Promise<void> {
    const byName = new Map(friends.map((f) => [f.name, f]));
    for (const step of script) {
      if ("turn" in step) {
        if (!this.turnTo(step.turn)) throw new Error(`sample room: the turn never reached ${step.turn}`);
        continue;
      }
      const friend = byName.get(step.who);
      if (!friend) throw new Error(`sample room: ${step.who} has not joined`);
      if ("swipe" in step) {
        if (!this.turnTo(step.who)) throw new Error(`sample room: the turn never reached ${step.who}`);
        let out = await friend.swipe(step.swipe);
        // Swipe-night Req 9.3: one swipe per 2 s across the room; skip past the window.
        if (out.status === "rejected" && out.stage === "rate") {
          this.clock.skip(SWIPE_INTERVAL_MS);
          out = await friend.swipe(step.swipe);
        }
        if (out.status !== "completed") throw new Error(`sample room: ${step.who}'s swipe ${step.swipe} was ${out.status ?? out.httpStatus}: ${out.reason ?? ""}`);
        // The next message would otherwise share the swipe's millisecond, and the chat stream
        // puts chat first on a tie; a second's pause keeps the swipe above the reactions to it.
        this.clock.skip(1000);
        continue;
      }
      const [kind, text] = "text" in step ? (["text", step.text] as const) : (["reaction", step.reaction] as const);
      let status = await friend.chat(kind, text);
      // One message per second per Viewer.
      if (status === 429) {
        this.clock.skip(1000);
        status = await friend.chat(kind, text);
      }
      if (status !== 200) throw new Error(`sample room: ${step.who}'s ${kind} "${text}" was refused (${status})`);
    }
  }

  private turnDurationMs(): number {
    return (this.options.rules ?? SAMPLE_ROOM_RULES).turnDurationMs ?? DEFAULT_SETTINGS.turnDurationMs;
  }
  async close(): Promise<void> {
    for (const c of this.closers.splice(0)) c();
    await this.server.close();
  }

  private http(method: string, path: string, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
    const data = JSON.stringify(body);
    return new Promise((resolve, reject) => {
      const req = request(
        { host: "127.0.0.1", port: this.port, path, method, headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data), ...headers } },
        (res) => {
          let text = "";
          res.setEncoding("utf8");
          res.on("data", (c: string) => (text += c));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text }));
        },
      );
      req.on("error", reject);
      req.end(data);
    });
  }
}
