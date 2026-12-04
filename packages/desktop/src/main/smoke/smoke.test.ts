import { describe, expect, it } from "vitest";
import { pageFor, routeForView } from "../../../renderer/src/shell/routes";
import { setupViewOf } from "../../../renderer/src/setup/steps";
import { RULES_PRESETS, matchPreset } from "../../../renderer/src/rules/presets";
import { SWIPE_NIGHT_REACTIONS } from "@phone-harness/room-server";
import { ALL_SHOT_FILES, HOST_SHOTS, PHONE_VIEWPORT, SWIPE_NIGHT_SHOTS, VIEWER_SHOTS, composeStrip } from "./plan.js";
import { KINDLING_PROFILE, PHONE_SCREEN_SIZE, kindlingScreenHtml } from "./phoneScreen.js";
import { SAMPLE_SCENARIOS, SWIPE_NIGHT_SAMPLE_FRIENDS, SampleHost } from "./sampleHost.js";
import { SWIPE_NIGHT_FRIENDS, SWIPE_NIGHT_ROOM_RULES, SWIPE_NIGHT_SCRIPT, SampleRoom } from "./sampleRoom.js";

// The Reference_Images in phone-design-1/img that the Smoke_Run is compared with, and their sizes.
const REFERENCE_SIZES: Record<string, [number, number]> = {
  "live-1440.png": [1440, 900],
  "live-1440-light.png": [1440, 900],
  "live-1000.png": [1000, 700],
  "live-rules.png": [1440, 900],
  "s1-device.png": [1440, 900],
  "s1-signing.png": [1440, 900],
  "s1-connect.png": [1440, 900],
  "s2-online.png": [1440, 900],
  "s3-start.png": [1440, 900],
  "s3-start-dark.png": [1440, 900],
  "s3-start-1000.png": [1000, 700],
  "settings-1440.png": [1440, 900],
  "settings-1000.png": [1000, 700],
  "setup-1440.png": [1440, 900],
  "setup-1000.png": [1000, 700],
};

describe("smoke shot plan", () => {
  it("names every Host shot after a Reference_Image, at its size", () => {
    expect(HOST_SHOTS.map((s) => s.file).sort()).toEqual(Object.keys(REFERENCE_SIZES).sort());
    for (const s of HOST_SHOTS) expect([s.width, s.height]).toEqual(REFERENCE_SIZES[s.file]);
  });

  it("covers the Viewer_Page reference names and has no duplicates", () => {
    for (const f of ["v-small.png", "v-m-strip.png", "v-d-chat.png", "v-d-shots.png"]) expect(VIEWER_SHOTS).toContain(f);
    for (const f of VIEWER_SHOTS) expect(f).toMatch(/^v-(m-|d-|small)/);
    expect(new Set(ALL_SHOT_FILES).size).toBe(ALL_SHOT_FILES.length);
  });

  it("lists the four swipe-night shots at the reference image sizes", () => {
    // swipe-night Req 12.2: the swipe-night Reference_Images, d-m-vote.png skipped (Room vote not built).
    const expected: Record<string, { state: string; tab?: string; png: [number, number] }> = {
      "d-m-controls.png": { state: "my-turn", tab: "Controls", png: [780, 1328] },
      "d-m-chat.png": { state: "their-turn", tab: "Chat", png: [780, 1328] },
      "d-m-join.png": { state: "join", png: [780, 1328] },
      "d-d-chat.png": { state: "my-turn", tab: "Chat", png: [1280, 800] },
    };
    expect(SWIPE_NIGHT_SHOTS.map((s) => s.file)).toEqual(Object.keys(expected));
    for (const s of SWIPE_NIGHT_SHOTS) {
      const e = expected[s.file]!;
      expect(s.state).toBe(e.state);
      expect(s.tab).toBe(e.tab);
      expect([s.width * s.scale, s.height * s.scale]).toEqual(e.png);
      expect(ALL_SHOT_FILES).toContain(s.file);
    }
    for (const s of SWIPE_NIGHT_SHOTS.filter((x) => x.file.startsWith("d-m-"))) {
      expect({ width: s.width, height: s.height, scale: s.scale }).toEqual({ width: 390, height: 664, scale: 2 });
      expect(s.width).toBe(PHONE_VIEWPORT.width);
    }
    expect(SWIPE_NIGHT_SHOTS.find((s) => s.file === "d-d-chat.png")).toMatchObject({ width: 1280, height: 800, scale: 1 });
    expect(ALL_SHOT_FILES).not.toContain("d-m-vote.png");
  });
  it("lays strip panels side by side with gaps", () => {
    const px = (b: number, g: number, r: number) => [b, g, r, 255];
    const a = Uint8Array.from([...px(1, 1, 1), ...px(2, 2, 2)]); // 2x1
    const b = Uint8Array.from([...px(3, 3, 3), ...px(4, 4, 4)]);
    const { data, width, height } = composeStrip([a, b], 2, 1, 1, [9, 8, 7]);
    expect([width, height]).toEqual([5, 1]);
    expect([...data]).toEqual([...px(1, 1, 1), ...px(2, 2, 2), ...px(7, 8, 9), ...px(3, 3, 3), ...px(4, 4, 4)]);
  });
});

describe("SampleHost", () => {
  const host = new SampleHost({ now: () => 1_000_000_000, frameDataUrl: "data:image/jpeg;base64,AA==" });
  const expected = {
    platform: { page: "setup", shown: "phone", stage: "platform" },
    signing: { page: "setup", shown: "phone", stage: "signing" },
    connect: { page: "setup", shown: "phone", stage: "connect" },
    online: { page: "setup", shown: "sharing" },
    start: { page: "setup", shown: "start" },
    live: { page: "room" },
    "swipe-night": { page: "room" },
  } as const;

  it.each(SAMPLE_SCENARIOS)("puts the renderer on the intended screen for %s", (scenario) => {
    host.setScenario(scenario);
    const state = host.state();
    const want = expected[scenario];
    expect(pageFor(routeForView("room"), state.room.active)).toBe(want.page);
    if ("shown" in want) {
      const view = setupViewOf(state, null, null);
      expect(view.shown).toBe(want.shown);
      if ("stage" in want) expect(view.phoneStage).toBe(want.stage);
    }
  });

  it("answers state and settings calls, and shows a frame only in a live room", async () => {
    host.setScenario("connect");
    expect(await host.latestFrame()).toEqual({ dataUrl: null, capturedAt: null });
    host.setScenario("live");
    expect((await host.latestFrame()).dataUrl).toBe("data:image/jpeg;base64,AA==");
    let changed = 0;
    const off = host.onChange(() => changed++);
    await host.invoke("updateSettings", [{ chatMute: true }]);
    off();
    expect(changed).toBe(1);
    expect(((await host.invoke("state", [])) as ReturnType<SampleHost["state"]>).settings.chatMute).toBe(true);
    expect(await host.invoke("startRoom", [])).toBeNull();
  });
});

describe("swipe-night sample data", () => {
  it("uses the Swipe_Night_Preset in the sample room and the sample host", () => {
    expect(SWIPE_NIGHT_ROOM_RULES).toEqual(RULES_PRESETS["swipe-night"]);
    const host = new SampleHost({ now: () => 1_000_000_000 });
    host.setScenario("swipe-night");
    expect(matchPreset(host.state().settings)).toBe("swipe-night");
  });
  it("draws the made-up kindling app with an illustrated profile, no photos", () => {
    const html = kindlingScreenHtml();
    expect(html).toContain(">kindling<");
    expect(html).toContain(">Jordan<");
    expect(html).not.toMatch(/<img|url\(/);
    expect(KINDLING_PROFILE.app).toBe("kindling");
  });
  it("has swipes from named friends and reactions from the swipe-night set", () => {
    const reactions = SWIPE_NIGHT_SCRIPT.flatMap((s) => ("reaction" in s ? [s.reaction] : []));
    expect(reactions.length).toBeGreaterThan(0);
    for (const r of reactions) expect(SWIPE_NIGHT_REACTIONS).toContain(r);
    const host = new SampleHost({ now: () => 1_000_000_000 });
    host.setScenario("swipe-night");
    const room = host.state().room;
    expect(room.swipes.map((s) => [s.name, s.direction])).toEqual([["Maya", "left"], ["Leo", "right"]]);
    for (const c of room.chat) if (c.kind === "reaction") expect(SWIPE_NIGHT_REACTIONS).toContain(c.text);
    expect(SWIPE_NIGHT_SAMPLE_FRIENDS.map((f) => f.name)).toEqual([...SWIPE_NIGHT_FRIENDS]);
  });
  it("plays the script through the real routes: swipes pass the 2 s gate and the turn ends with Maya, Sam next", async () => {
    const room = await SampleRoom.start({
      viewerDir: "/nonexistent",
      frame: { data: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), timestamp: Date.now(), mimeType: "image/jpeg" },
      screenSize: PHONE_SCREEN_SIZE,
      rules: SWIPE_NIGHT_ROOM_RULES,
    });
    try {
      const link = await room.newRoom();
      const friends = [];
      for (const name of SWIPE_NIGHT_FRIENDS) friends.push(await room.join(link, name));
      const [maya] = friends;
      await room.play(friends, SWIPE_NIGHT_SCRIPT);
      expect(room.swipeResults()).toEqual([
        { name: "Maya", direction: "left", result: "succeeded" },
        { name: "Leo", direction: "right", result: "succeeded" },
      ]);
      expect(room.chat().filter((c) => c.kind === "reaction").map((c) => c.text)).toEqual(["\u2764\uFE0F", "🚩"]);
      expect(room.turnHolder()).toBe("Maya");
      // A second swipe right away is refused by the room-wide gate.
      expect((await maya!.swipe("right")).status).toBe("completed");
      expect(await maya!.swipe("left")).toMatchObject({ status: "rejected", stage: "rate" });
      expect(room.turnTo("Sam")).toBe(true);
    } finally {
      await room.close();
    }
  });
});
