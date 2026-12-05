import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type OwnerIdentity } from "@phone-harness/adapter-contract";
import { SetupGuide, ANDROID_SETUP_STEPS } from "@phone-harness/core";
import { type AdbExec, type AdbResult, inputTextArg, parseAdbDevices } from "./adb.js";
import { AndroidAdapter } from "./adapter.js";
import { AndroidSetup } from "./setup.js";
import { fingerprintNodes, parseKeyboardShown, parseLocked, parseUiNodes, parseWmSize } from "./ui.js";

const room: OwnerIdentity = { kind: "room", id: "r1" };
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);
const XML = (label: string, clock = "9:41") => `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">
<node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.android.settings" content-desc="" bounds="[0,0][1080,2400]">
<node index="0" text="${label}" resource-id="android:id/title" class="android.widget.TextView" package="com.android.settings" content-desc="" bounds="[42,300][500,360]" />
</node>
<node index="1" text="${clock}" resource-id="com.android.systemui:id/clock" class="android.widget.TextView" package="com.android.systemui" content-desc="" bounds="[0,0][100,60]" />
</hierarchy>UI hierchary dumped to: /dev/tty`;

const DEVICES_OK = "List of devices attached\nR5CT12345 device usb:1-1 product:o1q model:SM_S921U device:o1q transport_id:3\n";

class MockAdb {
  devices = DEVICES_OK;
  screenLabel = "Battery";
  tapCode = 0;
  tapStderr = "";
  tapTimesOut = false;
  hold: Promise<void> | null = null;
  /** mInputShown in `dumpsys input_method`; null leaves the field out. */
  keyboard: boolean | null = false;
  readonly calls: string[][] = [];
  props: Record<string, string> = { "ro.product.manufacturer": "samsung", "ro.product.model": "SM-S921U", "ro.build.version.release": "15" };

  exec: AdbExec = async (args): Promise<AdbResult> => {
    this.calls.push([...args]);
    const r = (stdout: Buffer | string, code = 0, stderr = "", timedOut = false): AdbResult => ({ code, stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout), stderr, timedOut });
    if (args[0] === "devices") return r(this.devices);
    const rest = args.slice(2);
    const cmd = rest.join(" ");
    if (cmd === "exec-out screencap -p") return r(PNG);
    if (cmd.startsWith("exec-out uiautomator dump")) return r(XML(this.screenLabel));
    if (cmd === "shell wm size") return r("Physical size: 1080x2400\n");
    if (cmd.startsWith("shell getprop ")) return r(`${this.props[rest[2]!] ?? ""}\n`);
    if (cmd.startsWith("shell input ")) {
      if (this.hold) await this.hold;
      if (this.tapTimesOut) return r("", null as unknown as number, "", true);
      return r("", this.tapCode, this.tapStderr);
    }
    if (cmd === "shell dumpsys window") return r("mShowingLockscreen=false mDreamingLockscreen=false");
    if (cmd === "shell dumpsys power") return r("mWakefulness=Awake");
    if (cmd === "shell dumpsys input_method") {
      return r(`  mIsInputViewShown=true\n${this.keyboard === null ? "" : `  mShowRequested=false mInputShown=${this.keyboard}\n`}`);
    }
    return r("", 1, "unknown");
  };
}

let dir = "";
afterEach(() => dir && rmSync(dir, { recursive: true, force: true }));

function setup() {
  dir = mkdtempSync(join(tmpdir(), "android-"));
  const adb = new MockAdb();
  const adapter = new AndroidAdapter({ adb: adb.exec, serial: () => "R5CT12345", stateDir: join(dir, "state") });
  return { adb, adapter };
}

describe("adb parsing", () => {
  it("parses devices and tells USB from Wi-Fi", () => {
    const list = parseAdbDevices(DEVICES_OK + "192.168.1.5:5555 device product:x model:Pixel_8 transport_id:4\nZX1 unauthorized usb:1-2 transport_id:5\n");
    expect(list.map((d) => [d.serial, d.state, d.usb])).toEqual([
      ["R5CT12345", "device", true],
      ["192.168.1.5:5555", "device", false],
      ["ZX1", "unauthorized", true],
    ]);
  });

  it("escapes text for the device shell and refuses non-ASCII", () => {
    expect(inputTextArg("it's a test")).toBe(`'it'\\''s%sa%stest'`);
    expect(inputTextArg("$(reboot);`id`")).toBe("'$(reboot);`id`'");
    expect(() => inputTextArg("héllo")).toThrow();
  });

  it("keeps the notification shade and lock screen in the fingerprint but not their clocks", () => {
    const shade = (clock: string, extra = "") => `<hierarchy rotation="0">
<node index="0" text="" resource-id="com.android.systemui:id/status_bar_container" class="android.widget.FrameLayout" package="com.android.systemui" content-desc="" bounds="[0,0][720,60]">
<node index="0" text="85%" resource-id="com.android.systemui:id/battery_text" class="android.widget.TextView" package="com.android.systemui" content-desc="" bounds="[600,0][700,60]" />
<node index="1" text="${clock}" resource-id="" class="android.widget.TextView" package="com.android.systemui" content-desc="" bounds="[0,0][100,60]" />
</node>
<node index="1" text="Wi-Fi" resource-id="com.android.systemui:id/tile_label" class="android.widget.TextView" package="com.android.systemui" content-desc="" bounds="[0,100][200,160]" />${extra}
<node index="2" text="${clock}" resource-id="com.android.systemui:id/common_hour" class="android.widget.TextView" package="com.android.systemui" content-desc="" bounds="[0,200][200,260]" />
<node index="3" text="" resource-id="com.android.systemui:id/mobile_signal" class="android.widget.ImageView" package="com.android.systemui" content-desc="${clock === "9:41" ? "Two bars." : "Three bars."}" bounds="[557,62][584,88]" />
</hierarchy>`;
    const base = fingerprintNodes(parseUiNodes(shade("9:41")));
    expect(fingerprintNodes(parseUiNodes(shade("9:42")))).toBe(base);
    expect(base).not.toBe(fingerprintNodes([]));
    const withNotification = `\n<node index="3" text="New message" resource-id="android:id/title" class="android.widget.TextView" package="com.android.systemui" content-desc="" bounds="[0,300][700,360]" />`;
    expect(fingerprintNodes(parseUiNodes(shade("9:41", withNotification)))).not.toBe(base);
  });

  it("fingerprints ignore the status bar clock", () => {
    const a = fingerprintNodes(parseUiNodes(XML("Battery", "9:41")));
    expect(fingerprintNodes(parseUiNodes(XML("Battery", "9:42")))).toBe(a);
    expect(fingerprintNodes(parseUiNodes(XML("Display")))).not.toBe(a);
  });

  it("reads screen size and lock state", () => {
    expect(parseWmSize("Physical size: 1080x2400\nOverride size: 720x1600")).toEqual({ width: 720, height: 1600 });
    expect(parseLocked("mShowingLockscreen=true", "mWakefulness=Awake")).toBe(true);
    expect(parseLocked("mShowingLockscreen=false", "mWakefulness=Asleep")).toBe(true);
    expect(parseLocked("mShowingLockscreen=false", "mWakefulness=Awake")).toBe(false);
    expect(parseLocked("", "")).toBeNull();
  });
});

describe("AndroidAdapter", () => {
  it("observes with screenshot, summary, fingerprint, and size, only for the owner", async () => {
    const { adapter } = setup();
    expect(await adapter.observe(room)).toMatchObject({ ok: false, error: { code: "not-owner" } });
    await adapter.acquireOwnership(room);
    const o = await adapter.observe(room);
    expect(o).toMatchObject({ ok: true, value: { screenSize: { width: 1080, height: 2400 } } });
    if (o.ok) {
      expect(o.value.uiSummary).toContain("TextView:Battery");
      expect(o.value.uiSummary).not.toContain("9:41");
      expect(o.value.screenshot[0]).toBe(0x89);
    }
  });

  it("says whether the keyboard is up, and leaves it out when the phone does not tell", async () => {
    const { adb, adapter } = setup();
    await adapter.acquireOwnership(room);
    adb.keyboard = true;
    expect(await adapter.observe(room)).toMatchObject({ ok: true, value: { keyboardVisible: true } });
    adb.keyboard = false;
    adb.screenLabel = "Wi-Fi";
    expect(await adapter.observe(room)).toMatchObject({ ok: true, value: { keyboardVisible: false } });
    adb.keyboard = null;
    adb.screenLabel = "Display";
    const o = await adapter.observe(room);
    expect(o.ok && "keyboardVisible" in o.value).toBe(false);
    expect(parseKeyboardShown("mIsInputViewShown=true mInputShown=false")).toBe(false);
    expect(parseKeyboardShown("mIsInputViewShown=true")).toBeNull();
  });

  it("sends taps, swipes, and text with the selected serial, and blocks them under STOP", async () => {
    const { adapter, adb } = setup();
    await adapter.acquireOwnership(room);
    expect(await adapter.tap(room, { x: 100.4, y: 300.6 })).toEqual({ ok: true, value: { accepted: true, confirmation: "confirmed" } });
    await adapter.swipe(room, { from: { x: 500, y: 1800 }, to: { x: 500, y: 600 }, durationMs: 300 });
    await adapter.text(room, "hi there");
    const inputs = adb.calls.filter((c) => c[3] === "input");
    expect(inputs).toEqual([
      ["-s", "R5CT12345", "shell", "input", "tap", "100", "301"],
      ["-s", "R5CT12345", "shell", "input", "swipe", "500", "1800", "500", "600", "300"],
      ["-s", "R5CT12345", "shell", "input", "text", "'hi%sthere'"],
    ]);
    await adapter.setStopState(true);
    expect(await adapter.tap(room, { x: 1, y: 1 })).toMatchObject({ ok: false, error: { code: "stop-engaged" } });
    expect(adb.calls.filter((c) => c[3] === "input")).toHaveLength(3);
  });

  it("reports timeouts as unconfirmed and adb device errors as not delivered", async () => {
    const { adapter, adb } = setup();
    await adapter.acquireOwnership(room);
    adb.tapTimesOut = true;
    expect(await adapter.tap(room, { x: 1, y: 1 })).toMatchObject({ ok: true, value: { confirmation: "unconfirmed" } });
    adb.tapTimesOut = false;
    adb.tapCode = 1;
    adb.tapStderr = "error: device 'R5CT12345' not found";
    expect(await adapter.tap(room, { x: 1, y: 1 })).toMatchObject({ ok: true, value: { confirmation: "definitively-failed" } });
  });

  it("refuses Takeover while a command is in flight", async () => {
    const { adapter, adb } = setup();
    await adapter.acquireOwnership(room);
    let release!: () => void;
    adb.hold = new Promise((r) => (release = r));
    const pending = adapter.tap(room, { x: 1, y: 1 });
    await new Promise((r) => setTimeout(r, 0));
    expect(await adapter.revokeOwnership()).toMatchObject({ ok: false, error: { code: "command-in-flight" } });
    release();
    await pending;
    expect(await adapter.revokeOwnership()).toEqual({ ok: true, value: { owner: null, commandInFlight: false } });
    expect(await adapter.tap(room, { x: 1, y: 1 })).toMatchObject({ ok: false, error: { code: "not-owner" } });
  });

  it("fails closed on a corrupt ownership file and keeps state private", async () => {
    const { adapter } = setup();
    expect((statSync(join(dir, "state")).mode & 0o777).toString(8)).toBe("700");
    writeFileSync(join(dir, "state", "android-owner.json"), "garbage");
    expect(await adapter.getOwnership()).toMatchObject({ ok: false, error: { code: "unknown" } });
    expect(await adapter.tap(room, { x: 1, y: 1 })).toMatchObject({ ok: false, error: { code: "unknown" } });
  });

  it("rejects text Android cannot type", async () => {
    const { adapter } = setup();
    await adapter.acquireOwnership(room);
    expect(await adapter.text(room, "👋")).toMatchObject({ ok: false, error: { code: "unsupported-operation" } });
  });

  it("delivers PNG frames while watched", async () => {
    const { adapter } = setup();
    const src = await adapter.frames();
    if (!src.ok) throw new Error("frames");
    const frame = await new Promise<{ mimeType?: string }>((resolve) => {
      const off = src.value.subscribe((f) => {
        off();
        resolve(f);
      });
    });
    expect(frame.mimeType).toBe("image/png");
  });

  it("delivers frames from the host's JPEG encoder when it has one", async () => {
    dir = mkdtempSync(join(tmpdir(), "android-"));
    const adb = new MockAdb();
    // A 2x2 raw capture: width, height, format (RGBA), color space, then pixels.
    const header = Buffer.alloc(16);
    header.writeUInt32LE(2, 0);
    header.writeUInt32LE(2, 4);
    header.writeUInt32LE(1, 8);
    const raw = Buffer.concat([header, Buffer.alloc(16, 200)]);
    const exec: typeof adb.exec = async (args, t) =>
      args.slice(2).join(" ") === "exec-out screencap" ? { code: 0, stdout: raw, stderr: "", timedOut: false } : adb.exec(args, t);
    const sizes: number[] = [];
    const adapter = new AndroidAdapter({
      adb: exec,
      serial: () => "R5CT12345",
      stateDir: join(dir, "state"),
      encodeFrame: (f) => (sizes.push(f.width), new Uint8Array([0xff, 0xd8, 0xff, 0xd9])),
    });
    const src = await adapter.frames();
    if (!src.ok) throw new Error("frames");
    const frame = await new Promise<{ mimeType?: string; data: Uint8Array }>((resolve) => {
      const off = src.value.subscribe((f) => {
        off();
        resolve(f);
      });
    });
    expect(frame.mimeType).toBe("image/jpeg");
    expect([...frame.data]).toEqual([0xff, 0xd8, 0xff, 0xd9]);
    expect(sizes).toEqual([2]);
  });

  it("reports health with lock state", async () => {
    const { adapter } = setup();
    expect(await adapter.health()).toEqual({ bridge: true, wda: true, locked: false });
  });
});

describe("AndroidSetup with SetupGuide", () => {
  function guide(adb: MockAdb) {
    const s = new AndroidSetup(adb.exec);
    return { s, g: new SetupGuide(s.verifiers(), ANDROID_SETUP_STEPS) };
  }

  it("reads and sets Stay awake", async () => {
    const adb = new MockAdb();
    let stay = "0";
    const base = adb.exec;
    adb.exec = async (args, t) => {
      const cmd = args.slice(2).join(" ");
      if (cmd === "shell settings get global stay_on_while_plugged_in") return { code: 0, stdout: Buffer.from(stay + "\n"), stderr: "", timedOut: false };
      if (cmd === "shell settings get system screen_off_timeout") return { code: 0, stdout: Buffer.from("30000\n"), stderr: "", timedOut: false };
      if (cmd === "shell settings put global stay_on_while_plugged_in 7") {
        stay = "7";
        return { code: 0, stdout: Buffer.alloc(0), stderr: "", timedOut: false };
      }
      return base(args, t);
    };
    const { s, g } = guide(adb);
    while (g.currentStep()) await g.verifyCurrent();
    expect(await s.screenAwake()).toEqual({ stayOn: false, timeoutMs: 30000 });
    expect(await s.keepScreenAwake()).toBe(true);
    expect(await s.screenAwake()).toEqual({ stayOn: true, timeoutMs: 30000 });
  });

  it("walks all four steps and shows model and Android version", async () => {
    const adb = new MockAdb();
    const { s, g } = guide(adb);
    while (g.currentStep()) expect((await g.verifyCurrent()).passed).toBe(true);
    expect(s.phoneIdentity()).toEqual({ model: "samsung SM-S921U", iosVersion: "15", platform: "android" });
    expect(s.serial()).toBe("R5CT12345");
  });

  it("fails the first step with guidance when no phone is visible", async () => {
    const adb = new MockAdb();
    adb.devices = "List of devices attached\n\n";
    const r = await guide(adb).g.verifyCurrent();
    expect(r).toMatchObject({ step: "android-developer-options", passed: false });
    expect(r.guidance?.correctiveAction).toMatch(/No phone is visible/);
  });

  it("says USB debugging is off when the phone is on USB but adb cannot see it", async () => {
    const adb = new MockAdb();
    adb.devices = "List of devices attached\n\n";
    const g = new SetupGuide(new AndroidSetup(adb.exec, undefined, async () => true).verifiers(), ANDROID_SETUP_STEPS);
    expect((await g.verifyCurrent()).guidance?.correctiveAction).toMatch(/plugged in, but USB debugging is off/);
  });

  it("asks for the Allow prompt when unauthorized, and rejects multiple phones and Wi-Fi", async () => {
    const adb = new MockAdb();
    adb.devices = "List of devices attached\nR5CT12345 unauthorized usb:1-1 transport_id:3\n";
    const { g } = guide(adb);
    for (let i = 0; i < 3; i++) await g.verifyCurrent();
    const r = await g.verifyCurrent();
    expect(r).toMatchObject({ step: "android-usb-authorized", passed: false });
    expect(r.guidance?.correctiveAction).toMatch(/Allow USB debugging/);

    const many = new MockAdb();
    many.devices = DEVICES_OK + "ZX1 device usb:1-2 transport_id:5\n";
    expect((await guide(many).g.verifyCurrent()).guidance?.correctiveAction).toMatch(/More than one/);

    const wifi = new MockAdb();
    wifi.devices = "List of devices attached\n192.168.1.5:5555 device model:Pixel_8 transport_id:4\n";
    const w = guide(wifi).g;
    await w.verifyCurrent();
    await w.verifyCurrent();
    expect((await w.verifyCurrent()).guidance?.correctiveAction).toMatch(/Wi-Fi/);
  });
});
