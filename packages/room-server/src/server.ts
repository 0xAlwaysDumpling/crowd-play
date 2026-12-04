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
  readonly port?: number;
  readonly maxViewers?: number;
  /** Max actions per Viewer per second. */
  readonly actionRatePerSecond?: number;
  readonly onWarning?: (message: string) => void;
  /** Build output of packages/viewer (index.html and assets/). */
  readonly viewerDir?: string;
}

interface ViewerConn {
  readonly id: string;
  readonly key: Buffer;
  readonly name: string;
  readonly joinedAt: number;
  events: ServerResponse | null;
  streams: Set<ServerResponse>;
  actionTimes: number[];
  removeTimer: NodeJS.Timeout | null;
}

interface ActiveRoom {
  readonly token: string;
  readonly link: string;
  readonly viewers: Map<string, ViewerConn>;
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
    this.room = { token, link, viewers: new Map() };
    return link;
  }

  currentLink(): string | null {
    return this.room?.link ?? null;
  }

  viewerCount(): number {
    return this.room?.viewers.size ?? 0;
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
    this.stopFrames();
    return true;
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
      void projectProof(e.proof, this.o.settings().proofVisibility, this.o.blurrer ?? null).then((proof) => {
        for (const v of room.viewers.values()) this.sendEvent(v, "result", { ...proof, mine: v.id === e.viewerId });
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
    const m = /^\/r\/([A-Za-z0-9_-]{16,64})(\/[a-z]+)?(?:\/([^/]+))?$/.exec(url.pathname);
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
    const name = raw.replace(/[^\p{L}\p{N} _.-]/gu, "").trim().slice(0, 32) || "Guest";
    const id = randomBytes(9).toString("base64url");
    const key = randomBytes(24);
    const viewer: ViewerConn = { id, key, name, joinedAt: this.o.clock.now(), events: null, streams: new Set(), actionTimes: [], removeTimer: null };
    room.viewers.set(id, viewer);
    this.o.admission.addViewer(id);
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
    const outcome = await this.o.coordinator.submit(request);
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
    return {
      viewerId: v.id,
      mode: this.o.admission.currentMode(),
      yourTurn: this.o.admission.currentMode() === "anarchy" || turn.holder === v.id,
      queuePosition: turn.queue.indexOf(v.id),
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
