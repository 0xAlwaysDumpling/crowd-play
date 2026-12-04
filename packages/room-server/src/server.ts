/**
 * Room server (Requirements 3.1 to 3.5, 4.8, 4.9, 12.4). Binds to 127.0.0.1 only;
 * Viewers reach it through the Active_Sharing_Path, which exposes only this port.
 *
 * Routes (all under the unguessable link token):
 *   GET  /r/<token>            Viewer page (packages/viewer build), or "Room unavailable"
 *   GET  /r/<token>/assets/<f> Viewer script, stylesheet, and fonts
 *   GET  /r/<token>/lobby      { viewers, rules } for the join sheet, before joining
 *   POST /r/<token>/join       { name? } -> { viewerId, viewerKey }
 *   GET  /r/<token>/events     Server-Sent Events (needs ?key=): state, rules, result, ...
 *   GET  /r/<token>/stream     Live screen, multipart MJPEG (needs ?key=)
 *   POST /r/<token>/action     { params, fingerprint } (needs X-Viewer-Key)
 *   POST /r/<token>/refresh    Ask for a fresh look at the screen (needs X-Viewer-Key)
 *   POST /r/<token>/chat       { kind: "text"|"reaction", text } (needs X-Viewer-Key); memory only
 *   POST /r/<token>/shot-saved Posts a "saved a screenshot" notice; no image (needs X-Viewer-Key)
 *   GET  REACHABILITY_PATH     The current reachability token, for the outside probe
 * There is no route for past screenshots or per-Viewer app sessions (Requirement 12.4).
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { type IncomingMessage, type Server, type ServerResponse, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { Clock, Frame, FrameSource } from "@phone-harness/adapter-contract";
import {
  type ActionParameters,
  type ActionRequest,
  type AdmissionController,
  type Coordinator,
  type CoordinatorEvent,
  type ImageBlurrer,
  type RoomHolds,
  type RoomTheme,
  type Settings,
  type SubmitOutcome,
  SWIPE_INTERVAL_MS,
  type SwipeDirection,
  projectProof,
  swipeDirection,
} from "@phone-harness/core";
import { REACHABILITY_PATH } from "@phone-harness/sharing-contract";
import { UNAVAILABLE_HTML, VIEWER_MISSING_HTML } from "./viewer-ui.js";

/** What the Room needs from the Sharing_Path manager. */
export interface ExposureControl {
  reachabilityToken(): string;
  endRoom(): Promise<{ readonly provider: string; readonly message: string } | null>;
}

export interface RoomServerOptions {
  readonly coordinator: Coordinator;
  readonly admission: AdmissionController;
  readonly holds: RoomHolds;
  readonly frames: () => Promise<FrameSource | null>;
  readonly settings: () => Settings;
  readonly exposure: ExposureControl;
  readonly clock: Clock;
  readonly blurrer?: ImageBlurrer | null;
  readonly port?: number;
  readonly maxViewers?: number;
  /** Max actions per Viewer per second. */
  readonly actionRatePerSecond?: number;
  readonly onWarning?: (message: string) => void;
  /** Host feed for Room_Chat (Requirement 15.6): called once per accepted Chat_Message. */
  readonly onChat?: (entry: ChatEntry) => void;
  /** Build output of packages/viewer (index.html and assets/). */
  readonly viewerDir?: string;
}

/** A Room_Chat message, kept in memory only (Requirement 15.7). */
export interface ChatEntry {
  /** Monotonic per room. */
  readonly id: number;
  /** The sender's name as recorded for the Viewer_Key (Requirement 15.10). */
  readonly name: string;
  readonly at: number;
  readonly kind: "text" | "reaction" | "notice";
  /** Plain text, the reaction glyph, or the notice. */
  readonly text: string;
}

/** Requirement 15.11; swipe-night Requirement 3.1: the reaction set of the `default` theme. */
export const DEFAULT_REACTIONS = ["😂", "👏", "😱", "🔥"] as const;
/** Back-compat alias of `DEFAULT_REACTIONS`. */
export const SUPPORTED_REACTIONS = DEFAULT_REACTIONS;
/** Swipe-night Requirement 3.2. The heart is stored in its emoji form, U+2764 U+FE0F. */
export const SWIPE_NIGHT_REACTIONS = ["\u2764\uFE0F", "🚩", "😂", "🙈"] as const;
/**
 * Swipe-night Requirement 3.6: the bare heart (U+2764) and the emoji heart (U+2764 U+FE0F) both
 * become U+2764 U+FE0F. Every other value is returned unchanged, so matching stays exact.
 */
export function normalizeReaction(glyph: string): string {
  return glyph === "\u2764" ? "\u2764\uFE0F" : glyph;
}
/** Swipe-night Requirement 3.1 to 3.3: whether `glyph` is in the reaction set of `theme`. */
export function reactionAllowed(theme: RoomTheme, glyph: string): boolean {
  const set: readonly string[] = theme === "swipe-night" ? SWIPE_NIGHT_REACTIONS : DEFAULT_REACTIONS;
  return set.includes(normalizeReaction(glyph));
}
/**
 * Swipe-night Requirement 9.3: the room-wide swipe interval. Returns the new `lastSwipeAt` when a
 * swipe at `now` may go ahead, or `null` when it comes less than SWIPE_INTERVAL_MS after the last
 * accepted swipe. Rejected swipes never move the window.
 */
export function swipeGate(lastSwipeAt: number | null, now: number): number | null {
  if (lastSwipeAt !== null && now - lastSwipeAt < SWIPE_INTERVAL_MS) return null;
  return now;
}
export interface SwipeMeta {
  readonly direction: SwipeDirection;
  /** Start and end point as fractions (0..1) of the phone screen; absent when the size is unknown. */
  readonly path?: { readonly from: { x: number; y: number }; readonly to: { x: number; y: number } };
}
/**
 * Swipe-night Requirements 6.1, 6.2 and 7.1: the swipe metadata added to a `result` event, or
 * `undefined` for non-swipe actions.
 */
export function swipeMeta(
  params: ActionParameters,
  screenSize: { readonly width: number; readonly height: number } | null,
): SwipeMeta | undefined {
  if (params.kind !== "swipe") return undefined;
  const direction = swipeDirection(params.from, params.to);
  if (!screenSize || screenSize.width <= 0 || screenSize.height <= 0) return { direction };
  const frac = (v: number, size: number) => Math.min(1, Math.max(0, v / size));
  const norm = (p: { x: number; y: number }) => ({ x: frac(p.x, screenSize.width), y: frac(p.y, screenSize.height) });
  return { direction, path: { from: norm(params.from), to: norm(params.to) } };
}
export const SWIPE_TOO_FAST = "Swiping too fast. One swipe every 2 seconds keeps the account safe.";
export const CHAT_MAX_LENGTH = 300;
export const CHAT_HISTORY_LIMIT = 100;
const CHAT_MIN_INTERVAL_MS = 1000;
/** `/shot-saved` carries no image (Requirement 14.3): a larger body is refused and discarded. */
const SHOT_SAVED_MAX_BODY = 256;

interface ViewerConn {
  readonly id: string;
  readonly key: Buffer;
  readonly name: string;
  readonly joinedAt: number;
  events: ServerResponse | null;
  streams: Set<ServerResponse>;
  actionTimes: number[];
  /** Time of this Viewer's last accepted Chat_Message (Requirement 15.4). */
  lastChatAt: number | null;
  /** Time of this Viewer's last accepted `/shot-saved` notice; limits notice spam. */
  lastShotAt: number | null;
  removeTimer: NodeJS.Timeout | null;
}

interface ActiveRoom {
  readonly token: string;
  readonly link: string;
  readonly viewers: Map<string, ViewerConn>;
  /** Ring buffer of the most recent Chat_Messages, oldest first. */
  chat: ChatEntry[];
  chatSeq: number;
  /** Time of the last swipe that cleared the room-wide swipe-night gate (swipe-night Requirement 9.3). */
  lastSwipeAt: number | null;
}

/** The Room_Rules a Viewer sees (Requirement 7.1), sent as the `rules` SSE event. */
export interface RoomRules {
  readonly admissionMode: Settings["admissionMode"];
  readonly turnDurationMs: number;
  readonly allowedActions: Settings["allowedActions"];
  readonly proofVisibility: Settings["proofVisibility"];
  readonly aiEnabled: boolean;
  readonly screenshotPermission: boolean;
  readonly chatMute: boolean;
  readonly roomTheme: Settings["roomTheme"];
}

/** The Settings fields that make up the Room_Rules. */
export const ROOM_RULE_KEYS = [
  "admissionMode",
  "turnDurationMs",
  "allowedActions",
  "proofVisibility",
  "aiEnabled",
  "screenshotPermission",
  "chatMute",
  "roomTheme",
] as const satisfies readonly (keyof Settings & keyof RoomRules)[];

export function rulesOf(s: Settings): RoomRules {
  return {
    admissionMode: s.admissionMode,
    turnDurationMs: s.turnDurationMs,
    allowedActions: [...s.allowedActions],
    proofVisibility: s.proofVisibility,
    aiEnabled: s.aiEnabled,
    screenshotPermission: s.screenshotPermission,
    chatMute: s.chatMute,
    roomTheme: s.roomTheme,
  };
}

const MAX_BODY = 16 * 1024;
const VIEWER_GRACE_MS = 15_000;
/** Only flat, hashed build files with known types are served from the Viewer build. */
const ASSET_TYPES: Record<string, string> = {
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  woff2: "font/woff2",
  svg: "image/svg+xml",
  png: "image/png",
};
const ASSET_NAME = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*\.([a-z0-9]+)$/;
/** The Viewer page: its own script, stylesheet, and fonts only; no inline script or style. */
const VIEWER_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data: blob:; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'";
const SECURITY_HEADERS: Record<string, string> = {
  "Content-Security-Policy": "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Cache-Control": "no-store",
};

export class RoomServer {
  private server: Server | null = null;
  private room: ActiveRoom | null = null;
  private lastObservation: { fingerprint: string; timestamp: number; screenSize?: { width: number; height: number } } | null = null;
  private frameSource: FrameSource | null = null;
  private unsubscribeFrames: (() => void) | null = null;
  private latestFrame: Frame | null = null;
  private readonly unsubs: (() => void)[] = [];

  constructor(private readonly o: RoomServerOptions) {}

  /** Starts listening on 127.0.0.1. Returns the bound port. */
  async listen(): Promise<number> {
    if (this.server) return (this.server.address() as AddressInfo).port;
    const server = createServer((req, res) => {
      this.route(req, res).catch(() => {
        if (!res.headersSent) this.send(res, 500, "text/plain", "error");
        else res.end();
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(this.o.port ?? 0, "127.0.0.1", () => resolve());
    });
    this.server = server;
    this.unsubs.push(this.o.holds.onChange(() => this.broadcastState()));
    this.unsubs.push(this.o.admission.onTurnChange(() => this.broadcastState()));
    return (server.address() as AddressInfo).port;
  }

  async close(): Promise<void> {
    await this.endRoom();
    for (const u of this.unsubs.splice(0)) u();
    const s = this.server;
    this.server = null;
    if (s) await new Promise<void>((r) => s.close(() => r()));
  }

  // ---- Room lifecycle ----------------------------------------------------------

  /** Requirement 3.1: a new, unguessable Room_Link built from the public origin. */
  startRoom(publicUrlBase: string): string {
    if (this.room) throw new Error("a Room is already running");
    const token = randomBytes(24).toString("base64url");
    const link = `${publicUrlBase.replace(/\/+$/, "")}/r/${token}`;
    this.room = { token, link, viewers: new Map(), chat: [], chatSeq: 0, lastSwipeAt: null };
    return link;
  }

  /** The stored Chat_Messages of the live room, oldest first (for the Host's Room screen). */
  chatEntries(): ChatEntry[] {
    return [...(this.room?.chat ?? [])];
  }

  currentLink(): string | null {
    return this.room?.link ?? null;
  }

  viewerCount(): number {
    return this.room?.viewers.size ?? 0;
  }
  /** The Viewers present, in join order (for the Host's Room screen). */
  viewerList(): { id: string; name: string; joinedAt: number }[] {
    return [...(this.room?.viewers.values() ?? [])].map((v) => ({ id: v.id, name: v.name, joinedAt: v.joinedAt }));
  }
  /** The display name of a present Viewer, or null. */
  viewerName(id: string): string | null {
    return this.room?.viewers.get(id)?.name ?? null;
  }

  /**
   * Requirement 3.4 and 4.8: disconnect everyone, invalidate the link, and stop
   * exposure on the Active_Sharing_Path.
   */
  async endRoom(): Promise<void> {
    const had = this.invalidateLink();
    if (had) {
      const warning = await this.o.exposure.endRoom().catch(() => ({ provider: "sharing", message: "Could not confirm sharing stopped." }));
      if (warning) this.o.onWarning?.(warning.message);
    }
  }

  /** Requirement 4.9: used when the Active_Sharing_Path changes. Does not stop exposure itself. */
  invalidateLink(): boolean {
    const room = this.room;
    if (!room) return false;
    this.room = null;
    // Requirement 15.9: the room's Chat_Messages go with it.
    room.chat = [];
    for (const v of room.viewers.values()) this.disconnect(room, v);
    room.viewers.clear();
    this.stopFrames();
    return true;
  }

  /**
   * Requirement 7.6: the Host changed the Room_Rules. Settings are read through the
   * `settings()` getter on every request, so the new values already apply; this pushes
   * them to connected Viewers as a `rules` event plus a fresh `state` (mode, allowed).
   */
  notifyRulesChanged(): void {
    const room = this.room;
    if (!room) return;
    const rules = rulesOf(this.o.settings());
    for (const v of room.viewers.values()) {
      this.sendEvent(v, "rules", rules);
      this.sendEvent(v, "state", this.stateFor(v));
    }
  }

  /** Feed for Coordinator events. */
  handleCoordinatorEvent(e: CoordinatorEvent): void {
    const room = this.room;
    if (e.type === "observation") {
      this.lastObservation = e.screenSize
        ? { fingerprint: e.fingerprint, timestamp: e.timestamp, screenSize: e.screenSize }
        : { fingerprint: e.fingerprint, timestamp: e.timestamp };
      this.broadcastState();
      return;
    }
    if (!room) return;
    if (e.type === "result") {
      // The actor's name lets the chat stream show "<name> <action> · <result>" (Requirement 16.2).
      const name = room.viewers.get(e.viewerId)?.name ?? null;
      // Swipe-night Requirements 6.1 and 7.1: swipes carry their direction and, when the screen
      // size is known, the path as 0..1 fractions so any viewport can draw the overlay.
      const swipe = swipeMeta(e.params, this.lastObservation?.screenSize ?? null);
      void projectProof(e.proof, this.o.settings().proofVisibility, this.o.blurrer ?? null).then((proof) => {
        for (const v of room.viewers.values()) {
          this.sendEvent(v, "result", swipe ? { ...proof, name, mine: v.id === e.viewerId, swipe } : { ...proof, name, mine: v.id === e.viewerId });
        }
      });
    } else if (e.type === "uncertain" || e.type === "rejected") {
      const v = room.viewers.get(e.viewerId);
      if (v) this.sendEvent(v, e.type, e.type === "uncertain" ? { message: e.message } : { stage: e.stage, reason: e.reason });
    }
  }

  // ---- HTTP --------------------------------------------------------------------

  private async route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://room.local");
    if (url.pathname === REACHABILITY_PATH && req.method === "GET") {
      return this.send(res, 200, "text/plain; charset=utf-8", this.o.exposure.reachabilityToken());
    }
    const m = /^\/r\/([A-Za-z0-9_-]{16,64})(\/[a-z]+(?:-[a-z]+)*)?(?:\/([^/]+))?$/.exec(url.pathname);
    if (!m) return this.send(res, 404, "text/plain", "Not found");
    const room = this.matchRoom(m[1]!);
    const sub = m[2] ?? "";
    if (room && sub === "/assets" && m[3] !== undefined && req.method === "GET") return this.asset(m[3], res);
    if (m[3] !== undefined) return this.json(res, 404, { error: "Not found" });
    if (!room) {
      // Requirement 3.3: an unknown, ended, or invalidated link gives no Room detail.
      return sub === "" && req.method === "GET"
        ? this.send(res, 404, "text/html; charset=utf-8", UNAVAILABLE_HTML)
        : this.json(res, 404, { error: "This room is not available." });
    }
    if (sub === "" && req.method === "GET") return this.viewerPage(room, res);
    if (sub === "/lobby" && req.method === "GET") {
      // Requirement 17.1: the join sheet shows how many are here and the Room_Rules.
      return this.json(res, 200, { viewers: room.viewers.size, rules: rulesOf(this.o.settings()) });
    }
    if (sub === "/join" && req.method === "POST") return this.join(room, req, res);
    if (sub === "/events" && req.method === "GET") return this.events(room, url, res);
    if (sub === "/stream" && req.method === "GET") return this.stream(room, url, res);
    if (sub === "/action" && req.method === "POST") return this.action(room, req, res);
    if (sub === "/refresh" && req.method === "POST") return this.refresh(room, req, res);
    if (sub === "/chat" && req.method === "POST") return this.chat(room, req, res);
    if (sub === "/shot-saved" && req.method === "POST") return this.shotSaved(room, req, res);
    return this.json(res, 404, { error: "Not found" });
  }

  private async viewerPage(room: ActiveRoom, res: ServerResponse): Promise<void> {
    const html = this.o.viewerDir ? await readFile(join(this.o.viewerDir, "index.html"), "utf8").catch(() => null) : null;
    if (html === null) return this.send(res, 503, "text/html; charset=utf-8", VIEWER_MISSING_HTML);
    // The build uses relative asset URLs; the page path has no trailing slash, so point
    // them at this room's asset route.
    const page = html.replace(/(src|href)="\.\/assets\//g, `$1="/r/${room.token}/assets/`);
    this.send(res, 200, "text/html; charset=utf-8", page, { "Content-Security-Policy": VIEWER_CSP });
  }

  private async asset(name: string, res: ServerResponse): Promise<void> {
    const type = ASSET_NAME.exec(name)?.[1];
    const mime = type ? ASSET_TYPES[type] : undefined;
    const data = mime && this.o.viewerDir ? await readFile(join(this.o.viewerDir, "assets", name)).catch(() => null) : null;
    if (!data || !mime) return this.json(res, 404, { error: "Not found" });
    res.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": mime, "Cache-Control": "private, max-age=3600" });
    res.end(data);
  }

  private matchRoom(token: string): ActiveRoom | null {
    const room = this.room;
    if (!room) return null;
    const a = Buffer.from(token);
    const b = Buffer.from(room.token);
    return a.length === b.length && timingSafeEqual(a, b) ? room : null;
  }

  private async join(room: ActiveRoom, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await this.readJson(req, res);
    if (body === undefined) return;
    if (room.viewers.size >= (this.o.maxViewers ?? 50)) return this.json(res, 429, { error: "This room is full." });
    const raw = typeof (body as { name?: unknown })?.name === "string" ? (body as { name: string }).name : "";
    // Cap at 32 UTF-16 units without splitting a surrogate pair.
    const name = raw.replace(/[^\p{L}\p{N} _.-]/gu, "").trim().slice(0, 32).replace(/[\uD800-\uDBFF]$/, "").trim() || "Guest";
    const id = randomBytes(9).toString("base64url");
    const key = randomBytes(24);
    const viewer: ViewerConn = { id, key, name, joinedAt: this.o.clock.now(), events: null, streams: new Set(), actionTimes: [], lastChatAt: null, lastShotAt: null, removeTimer: null };
    room.viewers.set(id, viewer);
    this.o.admission.addViewer(id);
    // addViewer emits a turn change, which sends everyone the new viewers list (Requirement 17.3).
    this.scheduleRemoval(room, viewer);
    this.json(res, 200, { viewerId: id, viewerKey: key.toString("base64url") });
  }

  private authViewer(room: ActiveRoom, key: string | null | undefined): ViewerConn | null {
    if (!key) return null;
    const k = Buffer.from(key, "base64url");
    for (const v of room.viewers.values()) {
      if (k.length === v.key.length && timingSafeEqual(k, v.key)) return v;
    }
    return null;
  }

  private events(room: ActiveRoom, url: URL, res: ServerResponse): void {
    const v = this.authViewer(room, url.searchParams.get("key"));
    if (!v) return this.json(res, 401, { error: "Join the room first." });
    v.events?.end();
    if (v.removeTimer) clearTimeout(v.removeTimer);
    v.removeTimer = null;
    res.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": "text/event-stream", Connection: "keep-alive" });
    res.write(": connected\n\n");
    v.events = res;
    this.sendEvent(v, "state", this.stateFor(v));
    // Late joiners and reconnects get the current Room_Rules straight away.
    this.sendEvent(v, "rules", rulesOf(this.o.settings()));
    // Requirement 15.8: replay the stored Chat_Messages, oldest first.
    for (const entry of room.chat) this.sendEvent(v, "chat", entry);
    res.on("close", () => {
      if (v.events === res) {
        v.events = null;
        if (this.room === room) this.scheduleRemoval(room, v);
      }
    });
  }

  private async stream(room: ActiveRoom, url: URL, res: ServerResponse): Promise<void> {
    const v = this.authViewer(room, url.searchParams.get("key"));
    if (!v) return this.json(res, 401, { error: "Join the room first." });
    if (v.streams.size >= 2) return this.json(res, 429, { error: "Too many open streams." });
    if (!(await this.ensureFrames())) return this.json(res, 503, { error: "The phone screen is not available right now." });
    const boundary = "phframe";
    res.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": `multipart/x-mixed-replace; boundary=${boundary}` });
    v.streams.add(res);
    if (this.latestFrame) this.writeFrame(res, this.latestFrame);
    res.on("close", () => {
      v.streams.delete(res);
      if (this.totalStreams() === 0) this.stopFrames();
    });
  }

  private async action(room: ActiveRoom, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const v = this.authViewer(room, header(req, "x-viewer-key"));
    if (!v) return this.json(res, 401, { error: "Join the room first." });
    if (!this.allowAction(v)) return this.json(res, 429, { error: "Slow down a little." });
    const body = (await this.readJson(req, res)) as { params?: unknown; fingerprint?: unknown } | undefined;
    if (body === undefined) return;
    const params = parseParams(body?.params);
    if (!params || typeof body?.fingerprint !== "string" || body.fingerprint.length > 128) {
      return this.json(res, 400, { error: "That action is not valid." });
    }
    const request: ActionRequest = {
      id: randomBytes(12).toString("base64url"),
      viewerId: v.id,
      params,
      viewerFingerprint: body.fingerprint,
      receivedAt: this.o.clock.now(),
    };
    // Swipe-night Requirement 9.3: one swipe per SWIPE_INTERVAL_MS across the whole room. The
    // window is reserved before the coordinator runs so concurrent swipes cannot both pass.
    let reserved: { previous: number | null; at: number } | null = null;
    if (this.o.settings().roomTheme === "swipe-night" && params.kind === "swipe") {
      const next = swipeGate(room.lastSwipeAt, this.o.clock.now());
      if (next === null) return this.json(res, 200, { status: "rejected", stage: "rate", reason: SWIPE_TOO_FAST });
      reserved = { previous: room.lastSwipeAt, at: next };
      room.lastSwipeAt = next;
    }
    const outcome = await this.o.coordinator.submit(request);
    // A coordinator rejection performs no phone swipe, so it hands the window back, unless a
    // later swipe has already reserved it.
    if (reserved && outcome.status === "rejected" && room.lastSwipeAt === reserved.at) room.lastSwipeAt = reserved.previous;
    this.json(res, 200, await this.viewerOutcome(outcome));
  }

  private async refresh(room: ActiveRoom, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const v = this.authViewer(room, header(req, "x-viewer-key"));
    if (!v) return this.json(res, 401, { error: "Join the room first." });
    if (!this.allowAction(v)) return this.json(res, 429, { error: "Slow down a little." });
    // A fresh look is only taken when nothing else blocks the room.
    const blocked = this.o.holds.blockedReason();
    if (blocked && blocked.flag !== "uncertain") return this.json(res, 409, { error: blocked.message });
    const obs = await this.o.coordinator.refresh();
    this.json(res, obs ? 200 : 503, obs ? { fingerprint: obs.fingerprint } : { error: "The phone could not be observed." });
  }

  /** Requirement 15.1 to 15.7, 15.10, 15.11: `{ kind: "text" | "reaction", text }`. */
  private async chat(room: ActiveRoom, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const v = this.authViewer(room, header(req, "x-viewer-key"));
    if (!v) return this.json(res, 401, { error: "Join the room first." });
    if (this.o.settings().chatMute) return this.json(res, 403, { error: "chat-muted", message: "The host has turned chat off." });
    if (!this.chatAllowed(v)) return this.json(res, 429, { error: "Slow down a little." });
    const body = (await this.readJson(req, res)) as { kind?: unknown; text?: unknown } | undefined;
    if (body === undefined) return;
    const text = typeof body?.text === "string" ? body.text : null;
    let entryText: string | null = null;
    if (body?.kind === "text" && text !== null) {
      const trimmed = text.trim();
      if (trimmed.length > 0 && trimmed.length <= CHAT_MAX_LENGTH) entryText = trimmed;
    } else if (body?.kind === "reaction" && text !== null) {
      // Read the theme per request so a host change applies to the next reaction (Req 2.8).
      if (reactionAllowed(this.o.settings().roomTheme, text)) entryText = normalizeReaction(text);
    }
    if (entryText === null) return this.json(res, 400, { error: "That message is not valid." });
    // Re-check after the body read: another send from this Viewer may have landed meanwhile.
    if (this.room !== room || !room.viewers.has(v.id)) return this.json(res, 404, { error: "This room is not available." });
    if (!this.chatAllowed(v)) return this.json(res, 429, { error: "Slow down a little." });
    v.lastChatAt = this.o.clock.now();
    const entry = this.postChat(room, v.name, body.kind as "text" | "reaction", entryText);
    this.json(res, 200, { entry });
  }

  /**
   * Requirement 14.3, 14.5: the Viewer kept a Viewer_Shot in its browser. Only this signal
   * reaches the server; any body beyond a tiny one is refused and never stored.
   */
  private async shotSaved(room: ActiveRoom, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const v = this.authViewer(room, header(req, "x-viewer-key"));
    if (!v) return this.json(res, 401, { error: "Join the room first." });
    if (!this.o.settings().screenshotPermission) return this.json(res, 403, { error: "screenshots-off", message: "The host has turned screenshots off." });
    const declared = Number(header(req, "content-length") ?? 0);
    if (!(declared <= SHOT_SAVED_MAX_BODY) || !(await this.drainSmall(req, SHOT_SAVED_MAX_BODY))) {
      return this.json(res, 413, { error: "Screenshots stay in your browser; send no image." });
    }
    if (this.room !== room || !room.viewers.has(v.id)) return this.json(res, 404, { error: "This room is not available." });
    const now = this.o.clock.now();
    if (v.lastShotAt !== null && now - v.lastShotAt < CHAT_MIN_INTERVAL_MS) return this.json(res, 429, { error: "Slow down a little." });
    v.lastShotAt = now;
    const entry = this.postChat(room, v.name, "notice", `${v.name} saved a screenshot`);
    this.json(res, 200, { entry });
  }

  /** Reads and discards a request body; false once it exceeds `limit` bytes. */
  private async drainSmall(req: IncomingMessage, limit: number): Promise<boolean> {
    let size = 0;
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > limit) return false;
    }
    return true;
  }

  private chatAllowed(v: ViewerConn): boolean {
    return v.lastChatAt === null || this.o.clock.now() - v.lastChatAt >= CHAT_MIN_INTERVAL_MS;
  }

  /** Stores a Chat_Message in the room's ring buffer and sends it to every Viewer and the Host. */
  private postChat(room: ActiveRoom, name: string, kind: ChatEntry["kind"], text: string): ChatEntry {
    const entry: ChatEntry = { id: ++room.chatSeq, name, at: this.o.clock.now(), kind, text };
    room.chat.push(entry);
    if (room.chat.length > CHAT_HISTORY_LIMIT) room.chat.splice(0, room.chat.length - CHAT_HISTORY_LIMIT);
    for (const viewer of room.viewers.values()) this.sendEvent(viewer, "chat", entry);
    try {
      this.o.onChat?.(entry);
    } catch {
      // A Host feed failure must not affect the Viewer's send.
    }
    return entry;
  }

  private async viewerOutcome(outcome: SubmitOutcome): Promise<unknown> {
    if (outcome.status === "rejected") {
      return { status: "rejected", stage: outcome.stage, reason: outcome.reason, ...(outcome.currentFingerprint ? { fingerprint: outcome.currentFingerprint } : {}) };
    }
    const proof = await projectProof(outcome.proof, this.o.settings().proofVisibility, this.o.blurrer ?? null);
    return { status: "completed", result: outcome.result, proof };
  }

  // ---- helpers -------------------------------------------------------------------

  private stateFor(v: ViewerConn): unknown {
    const turn = this.o.admission.turnState();
    const blocked = this.o.holds.blockedReason();
    const mode = this.o.admission.currentMode();
    const turnDurationMs = this.o.settings().turnDurationMs;
    // Remaining time rather than an end time, so a Viewer's clock skew does not matter.
    const turnRemainingMs =
      mode === "turn" && turn.holder && turn.turnStartedAt !== null ? Math.max(0, turn.turnStartedAt + turnDurationMs - this.o.clock.now()) : null;
    return {
      viewerId: v.id,
      mode,
      yourTurn: mode === "anarchy" || turn.holder === v.id,
      queuePosition: turn.queue.indexOf(v.id),
      // Requirement 17.3, 17.4: avatars in the top bar, holder and countdown in the turn bar.
      viewers: [...(this.room?.viewers.values() ?? [])].map((x) => ({ id: x.id, name: x.name })),
      turnHolderId: mode === "turn" ? turn.holder : null,
      turnRemainingMs,
      turnDurationMs,
      blocked: blocked ? { flag: blocked.flag, message: blocked.message } : null,
      fingerprint: this.lastObservation?.fingerprint ?? null,
      screenSize: this.lastObservation?.screenSize ?? null,
      allowed: this.o.settings().allowedActions,
    };
  }

  private broadcastState(): void {
    const room = this.room;
    if (!room) return;
    for (const v of room.viewers.values()) this.sendEvent(v, "state", this.stateFor(v));
  }

  private sendEvent(v: ViewerConn, event: string, data: unknown): void {
    v.events?.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  private scheduleRemoval(room: ActiveRoom, v: ViewerConn): void {
    if (v.removeTimer) clearTimeout(v.removeTimer);
    v.removeTimer = setTimeout(() => {
      if (!v.events && room.viewers.get(v.id) === v) {
        this.disconnect(room, v);
        room.viewers.delete(v.id);
        // removeViewer above broadcast while this Viewer was still listed.
        if (this.room === room) this.broadcastState();
      }
    }, VIEWER_GRACE_MS);
    v.removeTimer.unref?.();
  }

  private disconnect(_room: ActiveRoom, v: ViewerConn): void {
    if (v.removeTimer) clearTimeout(v.removeTimer);
    v.removeTimer = null;
    v.events?.end();
    v.events = null;
    for (const s of v.streams) s.end();
    v.streams.clear();
    this.o.admission.removeViewer(v.id);
  }

  private allowAction(v: ViewerConn): boolean {
    const now = this.o.clock.now();
    v.actionTimes = v.actionTimes.filter((t) => now - t < 1000);
    if (v.actionTimes.length >= (this.o.actionRatePerSecond ?? 4)) return false;
    v.actionTimes.push(now);
    return true;
  }

  private async ensureFrames(): Promise<boolean> {
    if (this.unsubscribeFrames) return true;
    this.frameSource ??= await this.o.frames();
    if (!this.frameSource) return false;
    this.unsubscribeFrames = this.frameSource.subscribe((frame) => {
      this.latestFrame = frame;
      const room = this.room;
      if (!room) return;
      for (const v of room.viewers.values()) for (const s of v.streams) this.writeFrame(s, frame);
    });
    return true;
  }

  private stopFrames(): void {
    this.unsubscribeFrames?.();
    this.unsubscribeFrames = null;
    this.latestFrame = null;
    // Ask for the source again next time: the phone platform may have changed.
    this.frameSource = null;
  }

  private totalStreams(): number {
    let n = 0;
    for (const v of this.room?.viewers.values() ?? []) n += v.streams.size;
    return n;
  }

  private writeFrame(res: ServerResponse, frame: Frame): void {
    // Drop frames for slow clients instead of buffering without limit.
    if (res.writableLength > 2 * 1024 * 1024) return;
    res.write(`--phframe\r\nContent-Type: ${frame.mimeType ?? "image/jpeg"}\r\nContent-Length: ${frame.data.length}\r\n\r\n`);
    res.write(frame.data);
    res.write("\r\n");
  }

  private async readJson(req: IncomingMessage, res: ServerResponse): Promise<unknown | undefined> {
    if (!(header(req, "content-type") ?? "").startsWith("application/json")) {
      this.json(res, 415, { error: "JSON required" });
      return undefined;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > MAX_BODY) {
        this.json(res, 413, { error: "Request too large" });
        return undefined;
      }
      chunks.push(c as Buffer);
    }
    try {
      return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
    } catch {
      this.json(res, 400, { error: "Invalid JSON" });
      return undefined;
    }
  }

  private send(res: ServerResponse, status: number, type: string, body: string, extra: Record<string, string> = {}): void {
    res.writeHead(status, { ...SECURITY_HEADERS, ...extra, "Content-Type": type });
    res.end(body);
  }

  private json(res: ServerResponse, status: number, body: unknown): void {
    this.send(res, status, "application/json", JSON.stringify(body));
  }
}

function header(req: IncomingMessage, name: string): string | undefined {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const pt = (v: unknown): { x: number; y: number } | null => {
  const o = v as { x?: unknown; y?: unknown } | null;
  const x = num(o?.x);
  const y = num(o?.y);
  return x === null || y === null ? null : { x, y };
};

/** Shape check at the trust boundary; the Policy_Engine checks ranges and permissions. */
export function parseParams(v: unknown): ActionParameters | null {
  const o = v as Record<string, unknown> | null;
  switch (o?.kind) {
    case "tap": {
      const point = pt(o.point);
      return point ? { kind: "tap", point } : null;
    }
    case "swipe": {
      const from = pt(o.from);
      const to = pt(o.to);
      const durationMs = num(o.durationMs);
      return from && to && durationMs !== null ? { kind: "swipe", from, to, durationMs } : null;
    }
    case "text":
      return typeof o.value === "string" ? { kind: "text", value: o.value } : null;
    case "agent-task":
      return typeof o.instruction === "string" ? { kind: "agent-task", instruction: o.instruction } : null;
    default:
      return null;
  }
}
