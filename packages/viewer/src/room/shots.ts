// Viewer_Shots (Requirement 14): captures of the current phone frame kept in this
// browser's memory only. The image bytes never leave the browser; the room is only told
// that a shot was kept, so it can post "<name> saved a screenshot".
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

export interface Shot {
  readonly id: number;
  /** blob: URL, revoked when the shot store is cleared or the page goes away. */
  readonly url: string;
  readonly at: number;
}

export interface ShotDeps {
  /** Captures the frame currently on screen, or null when there is none. */
  readonly capture: () => Promise<Blob | null>;
  /** Tells the room a shot was kept. Must not send image data. */
  readonly notify: () => Promise<void>;
  readonly createUrl: (blob: Blob) => string;
  readonly revokeUrl: (url: string) => void;
  readonly now: () => number;
}

export type TakeResult = { readonly ok: true; readonly shot: Shot } | { readonly ok: false; readonly error: string };

export class ShotStore {
  private shots: readonly Shot[] = [];
  private nextId = 1;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly deps: ShotDeps) {}

  list = (): readonly Shot[] => this.shots;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  /** Captures the current frame while the room allows screenshots (Requirement 14.2, 14.6). */
  async take(allowed: boolean): Promise<TakeResult> {
    if (!allowed) return { ok: false, error: "The host has not allowed screenshots." };
    let blob: Blob | null = null;
    try {
      blob = await this.deps.capture();
    } catch {
      blob = null;
    }
    if (!blob) return { ok: false, error: "Could not capture the screen. Try again in a moment." };
    const shot: Shot = { id: this.nextId++, url: this.deps.createUrl(blob), at: this.deps.now() };
    this.shots = [shot, ...this.shots];
    this.emit();
    // Best effort: the shot is kept even if the room does not hear about it.
    void this.deps.notify().catch(() => {});
    return { ok: true, shot };
  }

  clear(): void {
    for (const s of this.shots) this.deps.revokeUrl(s.url);
    this.shots = [];
    this.emit();
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }
}

/** Draws the image's current frame onto a canvas and returns it as PNG. */
export function captureImage(img: HTMLImageElement | null): Promise<Blob | null> {
  if (!img || !img.complete || img.naturalWidth === 0) return Promise.resolve(null);
  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) return Promise.resolve(null);
  ctx.drawImage(img, 0, 0);
  return new Promise((resolve) => {
    try {
      canvas.toBlob((b) => resolve(b), "image/png");
    } catch {
      resolve(null);
    }
  });
}

/** File name for a saved shot, e.g. "phone-2026-12-04-09-41-07.png". */
export function shotFileName(at: number): string {
  const d = new Date(at);
  const p = (n: number) => String(n).padStart(2, "0");
  return `phone-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}.png`;
}

/** Saves a shot to the device through a download link. */
export function downloadShot(shot: Shot): void {
  const a = document.createElement("a");
  a.href = shot.url;
  a.download = shotFileName(shot.at);
  document.body.append(a);
  a.click();
  a.remove();
}

export interface Shots {
  readonly shots: readonly Shot[];
  take(): Promise<TakeResult>;
  save(shot: Shot): void;
  saveAll(): void;
}

export function useShots(opts: { readonly allowed: boolean; readonly capture: () => Promise<Blob | null>; readonly notify: () => Promise<void> }): Shots {
  // The store lives for the page; the latest callbacks are read through a ref.
  const latest = useRef(opts);
  latest.current = opts;
  const [store] = useState(
    () =>
      new ShotStore({
        capture: () => latest.current.capture(),
        notify: () => latest.current.notify(),
        createUrl: (b) => URL.createObjectURL(b),
        revokeUrl: (u) => URL.revokeObjectURL(u),
        now: () => Date.now(),
      }),
  );
  useEffect(() => () => store.clear(), [store]);
  const shots = useSyncExternalStore(store.subscribe, store.list);
  const { allowed } = opts;
  const take = useCallback(() => store.take(allowed), [store, allowed]);
  const save = useCallback((s: Shot) => downloadShot(s), []);
  const saveAll = useCallback(() => {
    // Oldest first, a little apart, so browsers do not drop the downloads.
    [...store.list()].reverse().forEach((s, i) => window.setTimeout(() => downloadShot(s), i * 250));
  }, [store]);
  return { shots, take, save, saveAll };
}
