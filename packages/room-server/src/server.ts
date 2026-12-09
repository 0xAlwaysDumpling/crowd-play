/**
 * Room server (Requirements 3.1 to 3.5, 4.8, 4.9, 12.4). Binds to 127.0.0.1 only;
 * Viewers reach it through the Active_Sharing_Path, which exposes only this port.
 *
 * Routes (all under the unguessable link token):
 *   GET  /r/<token>            Viewer page (packages/viewer build), or "Room unavailable"
 *   GET  /r/<token>/assets/<f> Viewer script, stylesheet, and fonts
 *   POST /r/<token>/join       { name? } -> { viewerId, viewerKey }
 *   GET  /r/<token>/events     Server-Sent Events (needs ?key=)
 *   GET  /r/<token>/stream     Live screen, multipart MJPEG (needs ?key=)
 *   POST /r/<token>/action     { params, fingerprint } (needs X-Viewer-Key)
 *   POST /r/<token>/refresh    Ask for a fresh look at the screen (needs X-Viewer-Key)
 *   POST /r/<token>/chat       { kind: "message" | "reaction", text } (needs X-Viewer-Key)
 *   POST /r/<token>/shot-saved Tell the room a screenshot was kept; carries no image (needs X-Viewer-Key)
 *   GET  /r/<token>/lobby      Phone name, people present, and the room rules, for the join sheet
 *   GET  REACHABILITY_PATH     The current reachability token, for the outside probe
 * There is no route for past screenshots or per-Viewer app sessions (Requirement 12.4,
 * as amended by platform-redesign Requirement 14.7). Viewer_Shots are taken in the
 * Viewer's browser; the server never receives or stores their bytes.
 *
 * Room chat (platform-redesign Requirement 15) lives only in memory: a ring buffer of the
 * last CHAT_LIMIT entries per room, cleared when the room ends. It is never written to disk.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { type IncomingMessage, type Server, type ServerResponse, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { Clock, Frame, FrameSource, Point } from "@phone-harness/adapter-contract";
import {
  type ActionParameters,
  type ActionRequest,
  type AdmissionController,
  type Coordinator,
  type CoordinatorEvent,
  type ImageBlurrer,
  type RoomHolds,
  type Settings,
  type SubmitOutcome,
  projectProof,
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
  /** Most frames per second sent to each Viewer. Default 30; the newest frame always goes out. */
  readonly streamFps?: number;
  /**
   * Makes a frame smaller before it is sent (e.g. scale down and re-encode). Runs once per
   * frame sent, shared by all Viewers. A frame it cannot handle should be returned unchanged.
   */
  readonly shrinkFrame?: (frame: Frame) => Frame;
  readonly port?: number;
  readonly maxViewers?: number;
  /** Max actions per Viewer per second. */
  readonly actionRatePerSecond?: number;
  readonly onWarning?: (message: string) => void;
  /** Build output of packages/viewer (index.html and assets/). */
  readonly viewerDir?: string;
  /** Called for every accepted chat entry (Viewer, Host, or notice), for the Host feed. */
  readonly onChat?: (entry: ChatEntry) => void;
  /** The shared phone's display name, shown in the Viewer top bar and join sheet. */
  readonly phoneName?: () => string | null;
}

/** One Room_Chat entry. Text is plain text; clients must never interpret it as markup. */
export interface ChatEntry {
  /** Unique within the room, e.g. "c12". */
  readonly id: string;
  /** Monotonic per room, starting at 1. */
  readonly seq: number;
  /** clock.now() when accepted. */
  readonly at: number;
  /** "ai": a question a friend asked the AI, posted as it is sent so everyone sees it. */
  readonly kind: "message" | "reaction" | "notice" | "ai";
  /** The sender's viewer id, or "host" for the Host. For a notice, the Viewer it is about. */
  readonly viewerId: string;
  /** The display name recorded at join (never taken from the chat request). */
  readonly name: string;
  readonly text: string;
}

/** The room rules Viewers see, sent as the `rules` event. */
export interface ViewerRules {
  readonly allowedActions: Settings["allowedActions"];
  readonly proofVisibility: Settings["proofVisibility"];
  readonly turnDurationMs: number;
  readonly admissionMode: Settings["admissionMode"];
  readonly aiEnabled: boolean;
  readonly screenshotPermission: boolean;
  readonly chatMute: boolean;
}

export type HostChatResult = { readonly ok: true; readonly entry: ChatEntry } | { readonly ok: false; readonly error: string };

/** Quick reactions a chat request may carry (Requirement 15.11, plus the Swipe Night set). */
export const CHAT_REACTIONS: readonly string[] = ["😂", "👏", "😱", "🔥", "❤️", "🚩", "🙈"];
export const CHAT_LIMIT = 100;
export const CHAT_MAX_LENGTH = 300;
/** Minimum gap between one Viewer's accepted chat sends. */
export const CHAT_INTERVAL_MS = 1000;
export const HOST_VIEWER_ID = "host";

interface ViewerConn {
  readonly id: string;
  readonly key: Buffer;
  readonly name: string;
  readonly joinedAt: number;
  events: ServerResponse | null;
  streams: Set<ServerResponse>;
  actionTimes: number[];
  /** clock.now() of the last accepted chat send, for the 1 s chat rate limit. */
  lastChatAt: number | null;
  lastShotAt: number | null;
  removeTimer: NodeJS.Timeout | null;
}

interface ActiveRoom {
  readonly token: string;
  readonly link: string;
  readonly viewers: Map<string, ViewerConn>;
  /** Ring buffer of the last CHAT_LIMIT chat entries. Memory only. */
  chat: ChatEntry[];
  chatSeq: number;
}

const MAX_BODY = 16 * 1024;
const SHOT_SAVED_MAX_BODY = 64;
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
  private lastObservation: { fingerprint: string; timestamp: number; screenSize?: { width: number; height: number }; keyboardVisible?: boolean } | null = null;
  private frameSource: FrameSource | null = null;
  private unsubscribeFrames: (() => void) | null = null;
  private latestFrame: Frame | null = null;
  /** The newest frame from the phone that has not been sent yet, and the send timer. */
  private pendingFrame: Frame | null = null;
  private frameTimer: ReturnType<typeof setTimeout> | null = null;
  private lastFrameSentAt = 0;
  /** The phone's bytes for the last frame sent, to skip resending an unchanged screen. */
  private lastSentRaw: Uint8Array | null = null;
  /** The action running on the phone right now, so every Viewer can show it and wait. */
  /**
   * The action running on the phone, shown to everyone at once: who, what, where, and
   * how far along it is (waiting for its turn on the phone, sent, being checked).
   */
  private acts: {
    requestId: string;
    viewerId: string;
    name: string;
    kind: string;
    phase: "waiting" | "running" | "checking";
    target: ActingTarget | null;
  }[] = [];
  /** The first pending action is the one the phone is on; the rest wait behind it in order. */
  private get acting() {
    return this.acts[0] ?? null;
  }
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
    this.room = { token, link, viewers: new Map(), chat: [], chatSeq: 0 };
    return link;
  }

  currentLink(): string | null {
    return this.room?.link ?? null;
  }

  viewerCount(): number {
    return this.room?.viewers.size ?? 0;
  }

  /** The Viewers currently in the room, in join order. */
  viewers(): { id: string; name: string; joinedAt: number }[] {
    return [...(this.room?.viewers.values() ?? [])].map((v) => ({ id: v.id, name: v.name, joinedAt: v.joinedAt }));
  }

  /** The stored chat of the live room, oldest first. Empty when no room is running. */
  chat(): readonly ChatEntry[] {
    return [...(this.room?.chat ?? [])];
  }

  /**
   * Posts a chat message from the Host (name "Host", viewerId "host"). Same text
   * validation as Viewer messages; no rate limit, and Chat_Mute does not apply.
   */
  /** A line from the room itself (e.g. "The AI ended up outside Hinge"), shown to everyone. */
  postNotice(text: string): void {
    const room = this.room;
    if (room) this.postChat(room, "notice", HOST_VIEWER_ID, "Room", text.slice(0, 300));
  }

  hostChat(text: string): HostChatResult {
    const room = this.room;
    if (!room) return { ok: false, error: "No room is running." };
    const checked = validateChat("message", text);
    if (!checked.ok) return checked;
    return { ok: true, entry: this.postChat(room, "message", HOST_VIEWER_ID, "Host", checked.text) };
  }

  /**
   * Call after the room rules (Settings) change: Viewers get the new rules and
   * a fresh state. Chat_Mute is also read live on each chat request.
   */
  rulesChanged(): void {
    const room = this.room;
    if (!room) return;
    const rules = this.rules();
    for (const v of room.viewers.values()) {
      this.sendEvent(v, "rules", rules);
      this.sendEvent(v, "state", this.stateFor(v));
    }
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
    for (const v of room.viewers.values()) this.disconnect(room, v);
    room.viewers.clear();
    // Requirement 15.9: chat goes with the room.
    room.chat = [];
    this.stopFrames();
    return true;
  }

  /** Feed for Coordinator events. */
  handleCoordinatorEvent(e: CoordinatorEvent): void {
    const room = this.room;
    if (e.type === "observation") {
      this.lastObservation = {
        fingerprint: e.fingerprint,
        timestamp: e.timestamp,
        ...(e.screenSize ? { screenSize: e.screenSize } : {}),
        ...(e.keyboardVisible !== undefined ? { keyboardVisible: e.keyboardVisible } : {}),
      };
      this.broadcastState();
      return;
    }
    if (!room) return;
    if (e.type === "executing" || e.type === "executed") {
      const i = this.acts.findIndex((x) => x.requestId === e.requestId);
      const a = this.acts[i];
      if (!a) return;
      // An AI request learns where it taps only now.
      this.acts[i] = e.type === "executing" ? { ...a, phase: "running", target: targetOf(e.action) ?? a.target } : { ...a, phase: "checking" };
      this.broadcastState();
      return;
    }
    if (e.type === "result") {
      const by = room.viewers.get(e.viewerId)?.name ?? null;
      void projectProof(e.proof, this.o.settings().proofVisibility, this.o.blurrer ?? null).then((proof) => {
        for (const v of room.viewers.values()) this.sendEvent(v, "result", { ...proof, mine: v.id === e.viewerId, viewerId: e.viewerId, by });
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
    const emoji = /^\/r\/([A-Za-z0-9_-]{16,64})\/emoji\/en\/(data|messages)\.json$/.exec(url.pathname);
    if (emoji && (req.method === "GET" || req.method === "HEAD") && this.matchRoom(emoji[1]!)) return this.emojiData(emoji[2]!, req, res);
    const m = /^\/r\/([A-Za-z0-9_-]{16,64})(\/[a-z-]+)?(?:\/([^/]+))?$/.exec(url.pathname);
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
    if (sub === "/join" && req.method === "POST") return this.join(room, req, res);
    if (sub === "/events" && req.method === "GET") return this.events(room, url, res);
    if (sub === "/stream" && req.method === "GET") return this.stream(room, url, res);
    if (sub === "/action" && req.method === "POST") return this.action(room, req, res);
    if (sub === "/refresh" && req.method === "POST") return this.refresh(room, req, res);
    if (sub === "/chat" && req.method === "POST") return this.chatRoute(room, req, res);
    if (sub === "/shot-saved" && req.method === "POST") return this.shotSaved(room, req, res);
    if (sub === "/lobby" && req.method === "GET") return this.json(res, 200, this.lobby(room));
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

  /** The emoji picker's data (emojibase), copied into the Viewer build. */
  private async emojiData(file: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const data = this.o.viewerDir ? await readFile(join(this.o.viewerDir, "emoji", "en", `${file}.json`)).catch(() => null) : null;
    if (!data) return this.json(res, 404, { error: "Not found" });
    res.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": "application/json", "Cache-Control": "private, max-age=86400" });
    res.end(req.method === "HEAD" ? undefined : data);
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
    const name = raw.replace(/[^\p{L}\p{N} _.-]/gu, "").trim().slice(0, 32) || "Guest";
    const id = randomBytes(9).toString("base64url");
    const key = randomBytes(24);
    const viewer: ViewerConn = {
      id,
      key,
      name,
      joinedAt: this.o.clock.now(),
      events: null,
      streams: new Set(),
      actionTimes: [],
      lastChatAt: null,
      lastShotAt: null,
      removeTimer: null,
    };
    room.viewers.set(id, viewer);
    this.o.admission.addViewer(id);
    this.scheduleRemoval(room, viewer);
    this.json(res, 200, { viewerId: id, viewerKey: key.toString("base64url"), name });
    // Everyone else sees the new face in the top bar.
    this.broadcastState();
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
    this.sendEvent(v, "rules", this.rules());
    // Requirement 15.8: replay the stored chat, oldest first.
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
    if (!(await this.ensureFrames())) return this.json(res, 503, { error: "The phone screen is not available right now." });
    // A reload or a dropped connection can leave the old streams open for a while (a tunnel
    // may not pass the close on). The newest is the one on screen: close the oldest instead
    // of refusing the new one, which left the reloaded page black.
    while (v.streams.size >= 2) {
      const oldest = v.streams.values().next().value!;
      v.streams.delete(oldest);
      oldest.end();
    }
    const boundary = "phframe";
    res.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": `multipart/x-mixed-replace; boundary=${boundary}` });
    res.write(`--${boundary}\r\n`);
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
    if (params.kind === "agent-task") this.postAsk(room, v, params.instruction);
    const act = { requestId: request.id, viewerId: v.id, name: v.name, kind: params.kind, phase: "waiting" as const, target: targetOf(params) };
    this.acts.push(act);
    this.broadcastState();
    let outcome: SubmitOutcome;
    try {
      outcome = await this.o.coordinator.submit(request);
    } finally {
      this.acts = this.acts.filter((x) => x.requestId !== request.id);
      this.broadcastState();
    }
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

  /** Requirement 15: auth (401), mute (403), rate limit (429), validation (400), then post. */
  private async chatRoute(room: ActiveRoom, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const v = this.authViewer(room, header(req, "x-viewer-key"));
    if (!v) return this.json(res, 401, { error: "Join the room first.", reason: "unauthorized" });
    if (this.o.settings().chatMute) return this.json(res, 403, { error: "The host turned chat off.", reason: "chat-muted" });
    const now = this.o.clock.now();
    if (v.lastChatAt !== null && now - v.lastChatAt < CHAT_INTERVAL_MS) {
      return this.json(res, 429, { error: "Slow down a little.", reason: "rate-limited" });
    }
    const body = (await this.readJson(req, res)) as { kind?: unknown; text?: unknown } | undefined;
    if (body === undefined) return;
    const kind = body?.kind === "reaction" ? "reaction" : body?.kind === "message" || body?.kind === "text" ? "message" : null;
    const checked = kind ? validateChat(kind, body?.text) : { ok: false as const, error: "That message is not valid." };
    if (!checked.ok || !kind) return this.json(res, 400, { error: checked.ok ? "That message is not valid." : checked.error, reason: "invalid" });
    // The Viewer may have left while the body was read.
    if (room.viewers.get(v.id) !== v || this.room !== room) return this.json(res, 404, { error: "This room is not available." });
    v.lastChatAt = now;
    // Requirement 15.10: the name recorded at join, never one from the request.
    const entry = this.postChat(room, kind, v.id, v.name, checked.text);
    this.json(res, 200, { entry });
  }

  /** Requirement 14.5: a notice that a Viewer kept a screenshot. Carries no image. */
  private async shotSaved(room: ActiveRoom, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const v = this.authViewer(room, header(req, "x-viewer-key"));
    if (!v) return this.json(res, 401, { error: "Join the room first.", reason: "unauthorized" });
    if (!this.o.settings().screenshotPermission) {
      return this.json(res, 403, { error: "The host has not allowed screenshots.", reason: "screenshots-off" });
    }
    // Accept no image bytes: anything beyond a tiny body is refused.
    if (Number(header(req, "content-length") ?? 0) > SHOT_SAVED_MAX_BODY) return this.json(res, 413, { error: "Request too large" });
    let size = 0;
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > SHOT_SAVED_MAX_BODY) return this.json(res, 413, { error: "Request too large" });
    }
    const now = this.o.clock.now();
    if (v.lastShotAt !== null && now - v.lastShotAt < CHAT_INTERVAL_MS) {
      return this.json(res, 429, { error: "Slow down a little.", reason: "rate-limited" });
    }
    v.lastShotAt = now;
    const entry = this.postChat(room, "notice", v.id, v.name, `${v.name} saved a screenshot`);
    this.json(res, 200, { entry });
  }

  private lastAsk: { viewerId: string; text: string; at: number } | null = null;
  /** The question goes to chat before the AI works on it; a retried request is not posted twice. */
  private postAsk(room: ActiveRoom, v: ViewerConn, instruction: string): void {
    const text = instruction.trim().slice(0, 300);
    const now = this.o.clock.now();
    const last = this.lastAsk;
    if (last && last.viewerId === v.id && last.text === text && now - last.at < 10_000) return;
    this.lastAsk = { viewerId: v.id, text, at: now };
    this.postChat(room, "ai", v.id, v.name, text);
  }

  private postChat(room: ActiveRoom, kind: ChatEntry["kind"], viewerId: string, name: string, text: string): ChatEntry {
    const seq = ++room.chatSeq;
    const entry: ChatEntry = { id: `c${seq}`, seq, at: this.o.clock.now(), kind, viewerId, name, text };
    room.chat.push(entry);
    if (room.chat.length > CHAT_LIMIT) room.chat.splice(0, room.chat.length - CHAT_LIMIT);
    for (const v of room.viewers.values()) this.sendEvent(v, "chat", entry);
    try {
      this.o.onChat?.(entry);
    } catch {
      // A Host feed error must not break the room.
    }
    return entry;
  }

  private rules(): ViewerRules {
    const s = this.o.settings();
    return {
      allowedActions: s.allowedActions,
      proofVisibility: s.proofVisibility,
      turnDurationMs: s.turnDurationMs,
      admissionMode: s.admissionMode,
      aiEnabled: s.aiEnabled,
      screenshotPermission: s.screenshotPermission,
      chatMute: s.chatMute,
    };
  }

  /** What the join sheet shows before a name is picked. The link token is the credential. */
  private lobby(room: ActiveRoom): unknown {
    return {
      phoneName: this.o.phoneName?.() ?? null,
      viewers: room.viewers.size,
      names: [...room.viewers.values()].map((v) => v.name),
      rules: this.rules(),
    };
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
    const room = this.room;
    const person = (id: string) => ({ id, name: room?.viewers.get(id)?.name ?? "Someone" });
    const turnMs = this.o.settings().turnDurationMs;
    const now = this.o.clock.now();
    return {
      viewerId: v.id,
      mode: this.o.admission.currentMode(),
      yourTurn: this.o.admission.currentMode() === "anarchy" || turn.holder === v.id,
      queuePosition: turn.queue.indexOf(v.id),
      blocked: blocked ? { flag: blocked.flag, message: blocked.message } : null,
      fingerprint: this.lastObservation?.fingerprint ?? null,
      screenSize: this.lastObservation?.screenSize ?? null,
      acting: this.acting
        ? {
            name: this.acting.name,
            kind: this.acting.kind,
            mine: this.acting.viewerId === v.id,
            phase: this.acting.phase,
            ...(this.acting.target ? { target: this.acting.target } : {}),
          }
        : null,
      // Null when the phone cannot tell (Android): friends may always type then.
      keyboard: this.lastObservation?.keyboardVisible ?? null,
      allowed: this.o.settings().allowedActions,
      phoneName: this.o.phoneName?.() ?? null,
      // Present Viewers, in join order, for the avatars.
      viewers: [...(room?.viewers.values() ?? [])].map((x) => ({ id: x.id, name: x.name })),
      turn: {
        holder: turn.holder ? person(turn.holder) : null,
        queue: turn.queue.map(person),
        durationMs: turnMs,
        // Relative, so the Viewer's countdown does not depend on clock skew.
        remainingMs: turn.turnStartedAt === null ? null : Math.max(0, turn.turnStartedAt + turnMs - now),
      },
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
    if (v.actionTimes.length >= (this.o.actionRatePerSecond ?? 8)) return false;
    v.actionTimes.push(now);
    return true;
  }

  private async ensureFrames(): Promise<boolean> {
    if (this.unsubscribeFrames) return true;
    this.frameSource ??= await this.o.frames();
    if (!this.frameSource) return false;
    // The phone can produce 30+ large frames a second, far more than a tunnel or a phone on
    // mobile data can carry per Viewer. Send at most streamFps, always the newest frame.
    this.unsubscribeFrames = this.frameSource.subscribe((frame) => {
      this.pendingFrame = frame;
      if (this.frameTimer) return;
      const interval = 1000 / Math.max(1, this.o.streamFps ?? 30);
      const wait = Math.max(0, this.lastFrameSentAt + interval - Date.now());
      this.frameTimer = setTimeout(() => this.sendPendingFrame(), wait);
      this.frameTimer.unref?.();
    });
    return true;
  }

  private sendPendingFrame(): void {
    this.frameTimer = null;
    const raw = this.pendingFrame;
    this.pendingFrame = null;
    if (!raw) return;
    // A still screen keeps producing the same image: sending it again only costs bandwidth.
    if (this.lastSentRaw && sameBytes(this.lastSentRaw, raw.data)) return;
    this.lastSentRaw = raw.data;
    this.lastFrameSentAt = Date.now();
    let frame = raw;
    try {
      if (this.o.shrinkFrame) frame = this.o.shrinkFrame(raw);
    } catch {
      frame = raw;
    }
    this.latestFrame = frame;
    const room = this.room;
    if (!room) return;
    for (const v of room.viewers.values()) for (const s of v.streams) this.writeFrame(s, frame);
  }

  private stopFrames(): void {
    this.unsubscribeFrames?.();
    this.unsubscribeFrames = null;
    if (this.frameTimer) clearTimeout(this.frameTimer);
    this.frameTimer = null;
    this.pendingFrame = null;
    this.lastSentRaw = null;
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
    // Drop frames for slow clients instead of queueing them: a queue only adds delay.
    if (res.writableLength > 256 * 1024) return;
    // Each part ends with the next boundary, written at once: browsers show a part only when
    // they see the boundary after it, so a still screen (one frame, then nothing) stayed black.
    res.write(`Content-Type: ${frame.mimeType ?? "image/jpeg"}\r\nContent-Length: ${frame.data.length}\r\n\r\n`);
    res.write(frame.data);
    res.write("\r\n--phframe\r\n");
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

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && Buffer.compare(a, b) === 0;
}

/** Text checks shared by Viewer and Host chat (Requirements 15.3 and 15.11). */
export function validateChat(kind: "message" | "reaction", text: unknown): { ok: true; text: string } | { ok: false; error: string } {
  if (typeof text !== "string") return { ok: false, error: "That message is not valid." };
  if (kind === "reaction") return CHAT_REACTIONS.includes(text) ? { ok: true, text } : { ok: false, error: "That reaction is not available." };
  const trimmed = text.trim();
  if (trimmed.length === 0) return { ok: false, error: "Type a message first." };
  // Count code points, so an emoji counts as one character.
  if ([...trimmed].length > CHAT_MAX_LENGTH) return { ok: false, error: `Messages can be up to ${CHAT_MAX_LENGTH} characters.` };
  return { ok: true, text: trimmed };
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

/** Where an action touches the screen, for everyone's marker. Typing has no place. */
type ActingTarget = { readonly point: Point } | { readonly from: Point; readonly to: Point };

function targetOf(p: { kind: string; point?: Point; from?: Point; to?: Point }): ActingTarget | null {
  if (p.kind === "tap" && p.point) return { point: p.point };
  if (p.kind === "swipe" && p.from && p.to) return { from: p.from, to: p.to };
  return null;
}
