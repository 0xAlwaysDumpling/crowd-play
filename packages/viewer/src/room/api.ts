// Thin client for the Room server routes under /r/<token>.
import { chatFailure } from "./chat";
import type { ActionOutcome, ActionParams, ChatEntry, ChatErrorReason, ChatSendKind, Lobby } from "./types";

/** The room path, e.g. "/r/abc123". The page is always served at that path. */
export function roomBase(pathname: string = location.pathname): string {
  return pathname.replace(/\/+$/, "").replace(/\/index\.html$/, "");
}

export class RoomError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** A refused chat send or shot-saved notice; `message` is safe to show (Requirement 16.7). */
export class ChatError extends RoomError {
  constructor(
    message: string,
    status: number,
    readonly reason: ChatErrorReason,
  ) {
    super(message, status);
  }
}

export class RoomClient {
  private key: string | null;

  constructor(readonly base: string) {
    this.key = sessionStorage.getItem(this.storageKey);
  }

  private get storageKey(): string {
    return `vk:${this.base}`;
  }

  get viewerKey(): string | null {
    return this.key;
  }

  /** Joins once per tab; the key is kept in sessionStorage across reloads. */
  async join(name?: string): Promise<string> {
    if (this.key) return this.key;
    const out = await this.post<{ viewerKey: string }>("/join", name ? { name } : {});
    this.key = out.viewerKey;
    sessionStorage.setItem(this.storageKey, this.key);
    return this.key;
  }

  /** Viewer count and Room_Rules for the join sheet; needs no key (Requirement 17.1). */
  async lobby(): Promise<Lobby> {
    const r = await fetch(`${this.base}/lobby`);
    const j = await readBody(r);
    if (!r.ok) throw new RoomError((j as { error?: string }).error ?? "Something went wrong.", r.status);
    return j as Lobby;
  }

  forget(): void {
    this.key = null;
    sessionStorage.removeItem(this.storageKey);
  }

  streamUrl(): string {
    return `${this.base}/stream?key=${encodeURIComponent(this.key ?? "")}`;
  }

  eventsUrl(): string {
    return `${this.base}/events?key=${encodeURIComponent(this.key ?? "")}`;
  }

  act(params: ActionParams, fingerprint: string): Promise<ActionOutcome> {
    return this.post<ActionOutcome>("/action", { params, fingerprint });
  }

  refresh(): Promise<{ fingerprint: string }> {
    return this.post<{ fingerprint: string }>("/refresh", {});
  }

  /** Posts a Chat_Message; throws `ChatError` with a typed reason when refused. */
  async sendChat(kind: ChatSendKind, text: string): Promise<ChatEntry> {
    const out = await this.chatPost<{ entry: ChatEntry }>("/chat", { kind, text });
    return out.entry;
  }

  /** Tells the room this Viewer saved a screenshot (Requirement 14.5); sends no image. */
  async notifyShotSaved(): Promise<ChatEntry | null> {
    const out = await this.chatPost<{ entry?: ChatEntry }>("/shot-saved", undefined);
    return out.entry ?? null;
  }

  private async chatPost<T>(path: string, body: unknown): Promise<T> {
    let r: Response;
    try {
      r = await this.rawPost(path, body);
    } catch {
      throw new ChatError("Could not reach the room. Check your connection.", 0, "network");
    }
    const j = await readBody(r);
    if (!r.ok) {
      const f = chatFailure(r.status, j);
      throw new ChatError(f.message, r.status, f.reason);
    }
    return j as T;
  }

  private rawPost(path: string, body: unknown): Promise<Response> {
    const headers: Record<string, string> = { "X-Viewer-Key": this.key ?? "" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    return fetch(this.base + path, {
      method: "POST",
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  private async post<T>(path: string, body: unknown): Promise<T> {
    const r = await this.rawPost(path, body);
    const j = await readBody(r);
    if (!r.ok) throw new RoomError((j as { error?: string }).error ?? "Something went wrong.", r.status);
    return j as T;
  }
}

async function readBody(r: Response): Promise<unknown> {
  try {
    return await r.json();
  } catch {
    // Non-JSON or empty body; callers fall back to a generic message.
    return {};
  }
}

/** Data URL for a proof image; the server sends bare base64 PNG or JPEG. */
export function proofImageUrl(b64: string): string {
  return `data:${b64.startsWith("iVBOR") ? "image/png" : "image/jpeg"};base64,${b64}`;
}
