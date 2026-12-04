/**
 * Viewer_Shots (Requirement 14): captures of the current phone frame kept in this browser only.
 * Each shot is a `blob:` URL held in React state; no image bytes ever leave the device (Req 14.3).
 */

export interface Shot {
  readonly id: number;
  /** Capture time, epoch ms. */
  readonly at: number;
  /** `blob:` URL of the PNG, revoked when the page unmounts. */
  readonly url: string;
}

export interface ShotsState {
  readonly shots: readonly Shot[];
  /** The shot the "Screenshot saved" notice is showing, or null. */
  readonly noticeId: number | null;
  readonly nextId: number;
}

export type ShotsAction =
  | { readonly type: "add"; readonly at: number; readonly url: string }
  | { readonly type: "dismiss" };

export const INITIAL_SHOTS: ShotsState = { shots: [], noticeId: null, nextId: 1 };

/** Newest shot first, as in the Shots tab. */
export function shotsReducer(state: ShotsState, action: ShotsAction): ShotsState {
  switch (action.type) {
    case "add": {
      const shot: Shot = { id: state.nextId, at: action.at, url: action.url };
      return { shots: [shot, ...state.shots], noticeId: shot.id, nextId: state.nextId + 1 };
    }
    case "dismiss":
      return state.noticeId === null ? state : { ...state, noticeId: null };
  }
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Download name for a shot, from its local capture time: `phone-2026-12-04-09-42-07.png`. */
export function shotFileName(at: number): string {
  const d = new Date(at);
  return `phone-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}.png`;
}

/** Capture time as shown under a shot, e.g. "9:42". */
export function shotTime(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}
