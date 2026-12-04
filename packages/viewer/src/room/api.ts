// Thin client for the Room server routes under /r/<token>.
import type { ActionOutcome, ActionParams, ChatEntry, Lobby } from "./types";

/** The room path, e.g. "/r/abc123". The page is always served at that path. */
export function roomBase(pathname: string = location.pathname): string {
  return pathname.replace(/\/+$/, "").replace(/\/index\.html$/, "");
}

/** Why the server refused a request, when it said so. */
export type RoomErrorReason = "unauthorized" | "chat-muted" | "rate-limited" | "invalid" | "screenshots-off" | "unknown";

export class RoomError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly reason: RoomErrorReason = "unknown",
  ) {
    super(message);
  }
}

const REASONS: readonly RoomErrorReason[] = ["unauthorized", "chat-muted", "rate-limited", "invalid", "screenshots-off"];

export class RoomClient {
  private key: string | null;
  private name: string | null;

  constructor(readonly base: string) {
    this.key = sessionStorage.getItem(this.storageKey);
    this.name = sessionStorage.getItem(this.nameKey);
  }

  private get storageKey(): string {
    return `vk:${this.base}`;
  }

  private get nameKey(): string {
    return `vn:${this.base}`;
  }

  get viewerKey(): string | null {
    return this.key;
  }

  /** The name this tab joined with, kept for re-joining after a long disconnect. */
  get joinedName(): string | null {
    return this.name;
  }

  /** Joins once per tab; the key is kept in sessionStorage across reloads. */
  async join(name?: string): Promise<string> {
    if (this.key) return this.key;
    const out = await this.post<{ viewerKey: string; name?: string }>("/join", name ? { name } : {});
    this.key = out.viewerKey;
    sessionStorage.setItem(this.storageKey, this.key);
    if (out.name ?? name) {
      this.name = out.name ?? name ?? null;
      if (this.name) sessionStorage.setItem(this.nameKey, this.name);
    }
    return this.key;
  }

  forget(): void {
    this.key = null;
    sessionStorage.removeItem(this.storageKey);
  }

  async lobby(): Promise<Lobby> {
    const r = await fetch(`${this.base}/lobby`);
    if (!r.ok) throw await toError(r);
    return (await r.json()) as Lobby;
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

  /** Posts a chat message or a quick reaction. Throws RoomError with a reason on refusal. */
  async sendChat(kind: "message" | "reaction", text: string): Promise<ChatEntry> {
    return (await this.post<{ entry: ChatEntry }>("/chat", { kind, text })).entry;
  }

  /** Tells the room a screenshot was kept. Sends no image: the shot never leaves this browser. */
  async notifyShotSaved(): Promise<void> {
    await this.post<unknown>("/shot-saved", undefined);
  }

  private async post<T>(path: string, body: unknown): Promise<T> {
    const r = await fetch(this.base + path, {
      method: "POST",
      headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), "X-Viewer-Key": this.key ?? "" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!r.ok) throw await toError(r);
    try {
      return (await r.json()) as T;
    } catch {
      return {} as T;
    }
  }
}

async function toError(r: Response): Promise<RoomError> {
  let j: { error?: unknown; reason?: unknown } = {};
  try {
    j = (await r.json()) as typeof j;
  } catch {
    // Non-JSON error body; fall through to the generic message.
  }
  const reason = REASONS.find((x) => x === j.reason) ?? "unknown";
  return new RoomError(typeof j.error === "string" ? j.error : "Something went wrong.", r.status, reason);
}

/** Data URL for a proof image; the server sends bare base64 PNG or JPEG. */
export function proofImageUrl(b64: string): string {
  return `data:${b64.startsWith("iVBOR") ? "image/png" : "image/jpeg"};base64,${b64}`;
}
