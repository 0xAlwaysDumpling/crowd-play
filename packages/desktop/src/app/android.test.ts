import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AdbExec, AdbResult } from "@phone-harness/android-adapter";
import { FakeReachabilityProbe } from "@phone-harness/sharing-contract";
import type { LongRunningProcess, ProcessRunner, RunResult } from "../setup/processes.js";
import { AppController } from "./controller.js";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const xml = (screen: string) =>
  `<hierarchy rotation="0"><node index="0" text="${screen}" resource-id="" class="android.widget.TextView" package="com.example" content-desc="" bounds="[0,0][1080,200]" /></hierarchy>`;

/** Mocked adb for one authorized USB phone. A tap moves to the next screen. */
function mockAdb() {
  let screen = 0;
  const inputs: string[][] = [];
  const exec: AdbExec = async (args): Promise<AdbResult> => {
    const r = (out: Buffer | string): AdbResult => ({ code: 0, stdout: Buffer.isBuffer(out) ? out : Buffer.from(out), stderr: "", timedOut: false });
    if (args[0] === "devices") return r("List of devices attached\nR5CT1 device usb:1-1 model:Pixel_8 transport_id:1\n");
    const cmd = args.slice(2).join(" ");
    // The picture changes with the screen, as on a real phone (trailing bytes after IEND).
    if (cmd === "exec-out screencap -p") return r(Buffer.concat([Buffer.from(PNG), Buffer.from([screen])]));
    if (cmd.startsWith("exec-out uiautomator")) return r(xml(`screen-${screen}`));
    if (cmd === "shell wm size") return r("Physical size: 1080x2400");
    if (cmd === "shell getprop ro.product.manufacturer") return r("Google");
    if (cmd === "shell getprop ro.product.model") return r("Pixel 8");
    if (cmd === "shell getprop ro.build.version.release") return r("15");
    if (cmd === "shell dumpsys window") return r("mShowingLockscreen=false");
    if (cmd === "shell dumpsys power") return r("mWakefulness=Awake");
    if (cmd.startsWith("shell input")) {
      inputs.push(args.slice(2));
      screen++;
      return r("");
    }
    return { code: 1, stdout: Buffer.alloc(0), stderr: "unexpected", timedOut: false };
  };
  return { exec, inputs };
}

const ROOM_PORT = 8782;
const NGROK_STARTED = JSON.stringify({ lvl: "info", msg: "started tunnel", obj: "tunnels", addr: `http://127.0.0.1:${ROOM_PORT}`, url: "https://ab12.ngrok-free.app" });
const cli: ProcessRunner = {
  async run(): Promise<RunResult> {
    return { code: 0, stdout: "", stderr: "", timedOut: false };
  },
  start(cmd): LongRunningProcess {
    let exit: (c: number | null) => void = () => {};
    const exited = new Promise<number | null>((r) => (exit = r));
    return { onLine: (fn) => setTimeout(() => (cmd === "ngrok" ? [NGROK_STARTED] : []).forEach(fn), 0), exited, kill: () => exit(0) };
  },
};

function http(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = request({ host: "127.0.0.1", port: ROOM_PORT, method, path, headers: { ...(data ? { "Content-Type": "application/json" } : {}), ...headers } }, (res) => {
      let b = "";
      res.on("data", (c) => (b += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: b }));
    });
    req.on("error", reject);
    req.end(data);
  });
}

let dir = "";
let controller: AppController | null = null;
afterEach(async () => {
  await controller?.shutdown();
  controller = null;
  rmSync(dir, { recursive: true, force: true });
});

describe("AppController with an Android phone", () => {
  it("sets up Android, shares the room, and runs a Viewer tap through adb", async () => {
    dir = mkdtempSync(join(tmpdir(), "app-android-"));
    const adb = mockAdb();
    controller = await AppController.create({
      dataDir: dir,
      repoRoot: dir,
      runner: cli,
      androidAdb: adb.exec,
      androidUsbScan: async () => true,
      probe: new FakeReachabilityProbe(),
      roomPort: ROOM_PORT,
      androidPollMs: 20,
    });
    const c = controller;

    await c.setPlatform("android");
    let s = await c.state();
    expect(s.platform).toBe("android");
    expect(s.setup.needsSigningInfo).toBe(false);
    expect(s.setup.steps.map((x) => x.label)).toEqual([
      "Turn on Developer options",
      "Turn on USB debugging",
      "Connect the phone by USB",
      "Allow USB debugging for this Mac",
    ]);
    // No clicks: the app polls adb and ticks the steps off by itself.
    for (let i = 0; i < 100 && !(await c.state()).setup.ready; i++) await new Promise((r) => setTimeout(r, 20));
    s = await c.state();
    expect(s.setup.ready).toBe(true);
    expect(s.setup.autoChecking).toBe(false);
    expect(s.setup.summary).toBe("Your phone is ready: Google Pixel 8, Android 15.");

    await c.selectProvider("ngrok");
    await c.saveProviderToken("ngrok", "2abcdefghijklmnopqrstuvwxyz_TOKEN");
    await c.runSharingChecks();
    const link = await c.startRoom();
    const base = new URL(link).pathname;
    const { viewerKey } = JSON.parse((await http("POST", `${base}/join`, {})).body);
    const out = JSON.parse(
      (await http("POST", `${base}/action`, { params: { kind: "tap", point: { x: 540, y: 1200 } }, fingerprint: await fingerprintOf(c) }, { "X-Viewer-Key": viewerKey })).body,
    );
    expect(out).toMatchObject({ status: "completed", result: "succeeded" });
    expect(adb.inputs).toEqual([["shell", "input", "tap", "540", "1200"]]);
    await expect(c.setPlatform("ios")).rejects.toThrow(/End the room/);
    await c.endRoom();
    await c.setPlatform("ios");
    expect((await c.state()).platform).toBe("ios");
  }, 30_000);
});

/** The fingerprint the Room last observed, which the Viewer page receives in its state event. */
async function fingerprintOf(c: AppController): Promise<string> {
  return (c as unknown as { room: { lastObservation: { fingerprint: string } } }).room.lastObservation.fingerprint;
}
