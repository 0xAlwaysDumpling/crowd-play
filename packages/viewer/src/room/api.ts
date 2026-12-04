// Thin client for the Room server routes under /r/<token>.
import type { ActionOutcome, ActionParams } from "./types";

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

  private async post<T>(path: string, body: unknown): Promise<T> {
    const r = await fetch(this.base + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Viewer-Key": this.key ?? "" },
      body: JSON.stringify(body),
    });
    let j: unknown = {};
    try {
      j = await r.json();
    } catch {
      // Non-JSON error body; fall through to the generic message.
    }
    if (!r.ok) throw new RoomError((j as { error?: string }).error ?? "Something went wrong.", r.status);
    return j as T;
  }
}

/** Data URL for a proof image; the server sends bare base64 PNG or JPEG. */
export function proofImageUrl(b64: string): string {
  return `data:${b64.startsWith("iVBOR") ? "image/png" : "image/jpeg"};base64,${b64}`;
}
