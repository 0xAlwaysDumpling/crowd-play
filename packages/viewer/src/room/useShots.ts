import { type RefObject, useCallback, useEffect, useReducer, useRef, useState } from "react";
import { INITIAL_SHOTS, type Shot, shotFileName, shotsReducer } from "./shots";
import type { ChatSendResult } from "./useRoom";

/** How long the "Screenshot saved" notice stays up. */
const NOTICE_MS = 5000;
/** Gap between downloads in Save all, so browsers don't drop any of them. */
const SAVE_ALL_GAP_MS = 200;

export interface Shots {
  /** Screenshot_Permission; the button and the Shots tab are hidden while false (Req 14.6). */
  readonly enabled: boolean;
  readonly shots: readonly Shot[];
  /** The shot shown in the "Screenshot saved" notice, or null. */
  readonly notice: Shot | null;
  /** Why the last capture failed or the room refused the notice, or null. */
  readonly error: string | null;
  readonly capturing: boolean;
  capture(): Promise<void>;
  save(shot: Shot): void;
  saveAll(): void;
  dismiss(): void;
}

/** Draws the frame currently shown in `img` into a PNG. The stream is same-origin, so the canvas is not tainted. */
export function captureFrame(img: HTMLImageElement): Promise<Blob> {
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  if (!img.complete || w === 0 || h === 0) return Promise.reject(new Error("There is no phone screen to capture yet."));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return Promise.reject(new Error("This browser cannot capture the screen."));
  ctx.drawImage(img, 0, 0, w, h);
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("This browser cannot capture the screen."))), "image/png"),
  );
}

/** What one capture needs; the hook passes the browser versions, tests pass fakes. */
export interface CaptureDeps {
  readonly frame: HTMLImageElement | null;
  readonly captureFrame: (img: HTMLImageElement) => Promise<Blob>;
  readonly createObjectURL: (blob: Blob) => string;
  readonly now: () => number;
  /** Keeps the shot in this browser (the reducer's `add`). */
  readonly add: (at: number, url: string) => void;
  /** Tells the room a screenshot was saved; takes no image (Req 14.3). */
  readonly notify: () => Promise<ChatSendResult>;
}

/**
 * One capture: frame → PNG → `blob:` URL kept locally, then a bare "shot saved" notice to the room.
 * Resolves to the message to show, or null when it all went through.
 */
export async function captureShot(deps: CaptureDeps): Promise<string | null> {
  try {
    if (!deps.frame) throw new Error("There is no phone screen to capture yet.");
    const blob = await deps.captureFrame(deps.frame);
    deps.add(deps.now(), deps.createObjectURL(blob));
    const sent = await deps.notify();
    return sent.ok ? null : sent.message;
  } catch (e) {
    return e instanceof Error ? e.message : "Could not capture the screen.";
  }
}

/** Saves a shot to the device through a download link; nothing is sent to the room. */
export function downloadShot(shot: Shot): void {
  const a = document.createElement("a");
  a.href = shot.url;
  a.download = shotFileName(shot.at);
  a.rel = "noopener";
  document.body.append(a);
  a.click();
  a.remove();
}

/**
 * Viewer_Shots state (Requirement 14). `frame` points at the `<img>` showing the live screen.
 * Capturing keeps the PNG in a `blob:` URL in this browser and tells the room only that a
 * screenshot was saved (Req 14.3, 14.5).
 */
export function useShots(
  enabled: boolean,
  frame: RefObject<HTMLImageElement | null>,
  notifyShotSaved: () => Promise<ChatSendResult>,
): Shots {
  const [state, dispatch] = useReducer(shotsReducer, INITIAL_SHOTS);
  const [error, setError] = useState<string | null>(null);
  const [capturing, setCapturing] = useState(false);
  const busy = useRef(false);

  // Revoke every blob: URL when the page goes away (Req 14.4: shots last until the page is left).
  const live = useRef(state.shots);
  live.current = state.shots;
  useEffect(() => () => live.current.forEach((s) => URL.revokeObjectURL(s.url)), []);

  useEffect(() => {
    if (state.noticeId === null) return;
    const t = window.setTimeout(() => dispatch({ type: "dismiss" }), NOTICE_MS);
    return () => window.clearTimeout(t);
  }, [state.noticeId]);

  const capture = useCallback(async () => {
    const img = frame.current;
    if (!enabled || busy.current) return;
    busy.current = true;
    setCapturing(true);
    setError(null);
    try {
      const failed = await captureShot({
        frame: img,
        captureFrame,
        createObjectURL: (blob) => URL.createObjectURL(blob),
        now: Date.now,
        add: (at, url) => dispatch({ type: "add", at, url }),
        notify: notifyShotSaved,
      });
      if (failed) setError(failed);
    } finally {
      busy.current = false;
      setCapturing(false);
    }
  }, [enabled, frame, notifyShotSaved]);

  const saveAll = useCallback(() => {
    state.shots.forEach((s, i) => window.setTimeout(() => downloadShot(s), i * SAVE_ALL_GAP_MS));
  }, [state.shots]);

  const dismiss = useCallback(() => dispatch({ type: "dismiss" }), []);

  return {
    enabled,
    shots: state.shots,
    notice: enabled ? (state.shots.find((s) => s.id === state.noticeId) ?? null) : null,
    error: enabled ? error : null,
    capturing,
    capture,
    save: downloadShot,
    saveAll,
    dismiss,
  };
}
