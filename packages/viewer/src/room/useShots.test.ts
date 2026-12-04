// Viewer_Shots capture flow and permission gating (Requirements 14.2, 14.3, 14.6).
// The room side of 14.3 (the shot-saved notice is posted with an empty body) is covered in api.test.ts.
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ShotButton, ShotNotice, ShotsPanel } from "../components/Shots";
import { INITIAL_SHOTS, shotsReducer, type ShotsState } from "./shots";
import { type CaptureDeps, captureShot, type Shots } from "./useShots";
import type { ChatSendResult } from "./useRoom";

const img = {} as HTMLImageElement;
const png = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" });

/** Fake browser around `captureShot`, recording what reached the reducer and the room. */
function setup(over: Partial<CaptureDeps> = {}, reply: ChatSendResult = { ok: true }) {
  let state: ShotsState = INITIAL_SHOTS;
  const notifyCalls: unknown[][] = [];
  const deps: CaptureDeps = {
    frame: img,
    captureFrame: async () => png,
    createObjectURL: () => "blob:local/1",
    now: () => 1_000,
    add: (at, url) => {
      state = shotsReducer(state, { type: "add", at, url });
    },
    notify: async (...args: unknown[]) => {
      notifyCalls.push(args);
      return reply;
    },
    ...over,
  };
  return { deps, notifyCalls, state: () => state };
}

describe("captureShot", () => {
  it("adds the shot locally and notifies the room once, with no image data", async () => {
    const t = setup();
    expect(await captureShot(t.deps)).toBeNull();
    expect(t.state().shots).toEqual([{ id: 1, at: 1_000, url: "blob:local/1" }]);
    expect(t.state().noticeId).toBe(1);
    expect(t.notifyCalls).toEqual([[]]);
  });

  it("keeps the shot but reports the reason when the room refuses the notice", async () => {
    const t = setup({}, { ok: false, reason: "screenshots-off", message: "The host has turned screenshots off." } as ChatSendResult);
    expect(await captureShot(t.deps)).toBe("The host has turned screenshots off.");
    expect(t.state().shots).toHaveLength(1);
  });

  it("adds nothing and tells no one when there is no frame or the capture fails", async () => {
    const none = setup({ frame: null });
    expect(await captureShot(none.deps)).toBe("There is no phone screen to capture yet.");
    const broken = setup({ captureFrame: () => Promise.reject(new Error("This browser cannot capture the screen.")) });
    expect(await captureShot(broken.deps)).toBe("This browser cannot capture the screen.");
    for (const t of [none, broken]) {
      expect(t.state().shots).toEqual([]);
      expect(t.notifyCalls).toEqual([]);
    }
  });
});

describe("permission gating", () => {
  const shot = { id: 1, at: 1_000, url: "blob:local/1" };
  const shots = (enabled: boolean): Shots => ({
    enabled,
    shots: [shot],
    notice: null,
    error: null,
    capturing: false,
    capture: async () => {},
    save: () => {},
    saveAll: () => {},
    dismiss: () => {},
  });

  it("renders no button and no Shots tab content while Screenshot_Permission is off", () => {
    expect(renderToStaticMarkup(createElement(ShotButton, { shots: shots(false) }))).toBe("");
    expect(renderToStaticMarkup(createElement(ShotsPanel, { shots: shots(false) }))).toBe("");
  });

  it("renders the button and the shot list while it is on", () => {
    expect(renderToStaticMarkup(createElement(ShotButton, { shots: shots(true) }))).toContain('aria-label="Save a screenshot"');
    expect(renderToStaticMarkup(createElement(ShotsPanel, { shots: shots(true) }))).toContain('src="blob:local/1"');
  });

  it("shows the Screenshot saved notice for a fresh shot", () => {
    const html = renderToStaticMarkup(createElement(ShotNotice, { shots: { ...shots(true), notice: shot } }));
    expect(html).toContain("Screenshot saved");
  });
});
