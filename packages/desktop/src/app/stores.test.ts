import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_DESKTOP_SETTINGS, SettingsStore, sanitizeSettings } from "./stores.js";

describe("sanitizeSettings room rule flags", () => {
  it("defaults screenshotPermission and chatMute to false", () => {
    const s = sanitizeSettings({});
    expect(s.screenshotPermission).toBe(false);
    expect(s.chatMute).toBe(false);
  });

  it("keeps stored booleans and replaces non-booleans with the default", () => {
    expect(sanitizeSettings({ screenshotPermission: true, chatMute: true })).toMatchObject({ screenshotPermission: true, chatMute: true });
    expect(sanitizeSettings({ screenshotPermission: "true", chatMute: 1 })).toMatchObject({ screenshotPermission: false, chatMute: false });
  });
});

describe("sanitizeSettings room theme", () => {
  it("keeps a stored swipe-night theme", () => {
    expect(sanitizeSettings({ roomTheme: "swipe-night" }).roomTheme).toBe("swipe-night");
  });

  it("falls back to default for missing or unknown values", () => {
    expect(sanitizeSettings({}).roomTheme).toBe("default");
    expect(sanitizeSettings({ roomTheme: "neon" }).roomTheme).toBe("default");
    expect(sanitizeSettings({ roomTheme: 1 }).roomTheme).toBe("default");
    const previous = { ...DEFAULT_DESKTOP_SETTINGS, roomTheme: "swipe-night" as const };
    expect(sanitizeSettings({ roomTheme: "bogus" }, previous).roomTheme).toBe("default");
  });
});

describe("sanitizeSettings turn length", () => {
  it("accepts the 5000..600000 ms bounds", () => {
    expect(sanitizeSettings({ turnDurationMs: 5_000 }).turnDurationMs).toBe(5_000);
    expect(sanitizeSettings({ turnDurationMs: 600_000 }).turnDurationMs).toBe(600_000);
  });

  it("keeps the previous valid value when out of range", () => {
    const previous = { ...DEFAULT_DESKTOP_SETTINGS, turnDurationMs: 90_000 };
    expect(sanitizeSettings({ turnDurationMs: 4_999 }, previous).turnDurationMs).toBe(90_000);
    expect(sanitizeSettings({ turnDurationMs: 600_001 }, previous).turnDurationMs).toBe(90_000);
  });
});

describe("SettingsStore.update", () => {
  let dir = "";
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("keeps the last valid turn length when a patch is out of range", async () => {
    dir = await mkdtemp(join(tmpdir(), "ph-settings-"));
    const store = new SettingsStore(join(dir, "settings.json"));
    await store.load();
    await store.update({ turnDurationMs: 120_000, chatMute: true });
    const s = await store.update({ turnDurationMs: 1_000 });
    expect(s.turnDurationMs).toBe(120_000);
    expect(s.chatMute).toBe(true);
  });
});
