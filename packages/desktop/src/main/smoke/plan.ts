/**
 * Which Smoke_Run screenshots to take (Requirement 19). Each file is named after the
 * Reference_Image it is compared with (phone-design-1/img), at that image's pixel size;
 * shots run at device scale factor 1, so CSS pixels equal image pixels.
 */
import type { SampleScenario } from "./sampleHost.js";

export type Theme = "dark" | "light";

export interface HostShot {
  readonly file: string;
  readonly scenario: SampleScenario;
  /** The Sidebar page, stored under the renderer's "ph-view" sessionStorage key. */
  readonly view: "room" | "settings";
  readonly theme: Theme;
  readonly width: number;
  readonly height: number;
  /** Something to open before the capture. */
  readonly open?: "rules-editor";
}

const WIDE = { width: 1440, height: 900 } as const;
const NARROW = { width: 1000, height: 700 } as const;

/** Host_Renderer shots (Requirement 19.1). Themes follow the Reference_Images. */
export const HOST_SHOTS: readonly HostShot[] = [
  { file: "live-1440.png", scenario: "live", view: "room", theme: "dark", ...WIDE },
  { file: "live-1440-light.png", scenario: "live", view: "room", theme: "light", ...WIDE },
  { file: "live-1000.png", scenario: "live", view: "room", theme: "dark", ...NARROW },
  { file: "live-rules.png", scenario: "live", view: "room", theme: "light", open: "rules-editor", ...WIDE },
  { file: "s1-device.png", scenario: "platform", view: "room", theme: "light", ...WIDE },
  { file: "s1-signing.png", scenario: "signing", view: "room", theme: "light", ...WIDE },
  { file: "s1-connect.png", scenario: "connect", view: "room", theme: "light", ...WIDE },
  { file: "s2-online.png", scenario: "online", view: "room", theme: "light", ...WIDE },
  { file: "s3-start.png", scenario: "start", view: "room", theme: "light", ...WIDE },
  { file: "s3-start-dark.png", scenario: "start", view: "room", theme: "dark", ...WIDE },
  { file: "s3-start-1000.png", scenario: "start", view: "room", theme: "light", ...NARROW },
  { file: "settings-1440.png", scenario: "live", view: "settings", theme: "light", ...WIDE },
  { file: "settings-1000.png", scenario: "live", view: "settings", theme: "dark", ...NARROW },
  { file: "setup-1440.png", scenario: "connect", view: "room", theme: "dark", ...WIDE },
  { file: "setup-1000.png", scenario: "connect", view: "room", theme: "light", ...NARROW },
];

/** iPhone 13 (Requirement 19.2). */
export const PHONE_VIEWPORT = { width: 390, height: 844 } as const;
/** v-small.png: the small-phone Chat state, 360 by 640. */
export const SMALL_PHONE_VIEWPORT = { width: 360, height: 640 } as const;
/** v-d-chat.png and v-d-shots.png. */
export const DESKTOP_VIEWPORT = { width: 1280, height: 800 } as const;

/** The per-state phone shots, in v-m-strip.png's left-to-right order. */
export const VIEWER_STRIP = ["v-m-controls.png", "v-m-chat.png", "v-m-shots.png", "v-m-join.png"] as const;
/** v-m-strip.png: each state cropped to its top 664 px, 20 px apart on #282828. */
export const STRIP = { file: "v-m-strip.png", panelHeight: 664, gap: 20, gapColor: [0x28, 0x28, 0x28] } as const;

/** Viewer_Page shots (Requirement 19.2). */
export const VIEWER_SHOTS = [...VIEWER_STRIP, STRIP.file, "v-small.png", "v-d-chat.png", "v-d-shots.png"] as const;

/**
 * Swipe-night phone shots (swipe-night Req 12.2): iPhone 13 width. The swipe-night
 * Reference_Images are 780x1328, a 390x664 CSS viewport (the prototype's phone frame, the
 * same height as the v-m-strip panels) at 2x, so these shots render at zoom 2.
 */
export const SWIPE_NIGHT_PHONE_VIEWPORT = { width: PHONE_VIEWPORT.width, height: STRIP.panelHeight, scale: 2 } as const;
/** d-d-chat.png: 1280 by 800 at 1x, like v-d-chat.png. */
export const SWIPE_NIGHT_DESKTOP_VIEWPORT = { ...DESKTOP_VIEWPORT, scale: 1 } as const;
/**
 * Which room state a swipe-night shot shows:
 * - my-turn: the viewer tab (Sam) holds the turn, Swipe_Controls live
 * - their-turn: Maya holds the turn and Sam is next, on the Chat tab
 * - join: a tab that has not joined, with the Join_Sheet open
 */
export type SwipeNightState = "my-turn" | "their-turn" | "join";
export interface SwipeNightShot {
  /** Named after its Reference_Image (the swipe-night design folder's img/). */
  readonly file: string;
  readonly state: SwipeNightState;
  /** CSS viewport size. */
  readonly width: number;
  readonly height: number;
  /** Zoom factor; the PNG is width*scale by height*scale. */
  readonly scale: number;
  /** The viewer tab to show before the capture. */
  readonly tab?: "Controls" | "Chat";
}
/** Viewer_Page shots under the Swipe_Night_Theme. d-m-vote.png is skipped: Room vote is not built. */
export const SWIPE_NIGHT_SHOTS: readonly SwipeNightShot[] = [
  { file: "d-m-controls.png", state: "my-turn", tab: "Controls", ...SWIPE_NIGHT_PHONE_VIEWPORT },
  { file: "d-m-chat.png", state: "their-turn", tab: "Chat", ...SWIPE_NIGHT_PHONE_VIEWPORT },
  { file: "d-m-join.png", state: "join", ...SWIPE_NIGHT_PHONE_VIEWPORT },
  { file: "d-d-chat.png", state: "my-turn", tab: "Chat", ...SWIPE_NIGHT_DESKTOP_VIEWPORT },
];
export const ALL_SHOT_FILES: readonly string[] = [...HOST_SHOTS.map((s) => s.file), ...VIEWER_SHOTS, ...SWIPE_NIGHT_SHOTS.map((s) => s.file)];

/**
 * Lays panels of equal size side by side, `gap` px apart on `gapColor`, as one BGRA bitmap
 * (Electron's nativeImage bitmap layout).
 */
export function composeStrip(
  panels: readonly Uint8Array[],
  panelWidth: number,
  panelHeight: number,
  gap: number,
  gapColor: readonly [number, number, number] | readonly number[],
): { data: Uint8Array; width: number; height: number } {
  const width = panels.length * panelWidth + Math.max(0, panels.length - 1) * gap;
  const data = new Uint8Array(width * panelHeight * 4);
  const [r, g, b] = gapColor;
  for (let i = 0; i < data.length; i += 4) {
    data[i] = b!;
    data[i + 1] = g!;
    data[i + 2] = r!;
    data[i + 3] = 0xff;
  }
  const rowBytes = panelWidth * 4;
  panels.forEach((panel, p) => {
    if (panel.length < rowBytes * panelHeight) throw new Error(`panel ${p} is smaller than ${panelWidth}x${panelHeight}`);
    const x0 = p * (panelWidth + gap) * 4;
    for (let y = 0; y < panelHeight; y++) {
      data.set(panel.subarray(y * rowBytes, (y + 1) * rowBytes), y * width * 4 + x0);
    }
  });
  return { data, width, height: panelHeight };
}
