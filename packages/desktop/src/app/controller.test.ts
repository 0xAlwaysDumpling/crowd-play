import { mkdtempSync, rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FakeDeviceAdapter, systemClock } from "@phone-harness/adapter-contract";
import { FakeReachabilityProbe } from "@phone-harness/sharing-contract";
import { IosSetup } from "../setup/ios-setup.js";
import type { LongRunningProcess, ProcessRunner, RunResult } from "../setup/processes.js";
import { AppController, parseRoomLink } from "./controller.js";

const ROOM_PORT = 8781;
const NGROK_STARTED = JSON.stringify({ lvl: "info", msg: "started tunnel", obj: "tunnels", addr: `http://127.0.0.1:${ROOM_PORT}`, url: "https://ab12.ngrok-free.app" });

/** Fakes xcrun/xcodebuild/iproxy and the ngrok CLI. */
class FakeHost implements ProcessRunner {
  readonly commands: string[] = [];
  constructor(private readonly ngrok: { installed?: boolean; lines?: string[] } = {}) {}
  async run(cmd: string, args: readonly string[]): Promise<RunResult> {
    this.commands.push([cmd, ...args].join(" "));
    if (cmd === "ngrok" && this.ngrok.installed === false) return { code: 127, stdout: "", stderr: "not found", timedOut: false };
    if (cmd === "xcrun") {
      const out = args[args.indexOf("--json-output") + 1] as string;
      await writeFile(out, JSON.stringify({ result: { devices: [{
        hardwareProperties: { platform: "iOS", udid: "00008150-AAAA", marketingName: "iPhone 17 Pro Max", deviceType: "iPhone" },
        deviceProperties: { osVersionNumber: "27.2.1", developerModeStatus: "enabled" },
        connectionProperties: { pairingState: "paired", transportType: "wired" },
      }] } }));
    }
    return { code: 0, stdout: "", stderr: "", timedOut: false };
  }
  start(cmd: string, args: readonly string[]): LongRunningProcess {
    this.commands.push([cmd, ...args].join(" "));
    const lines = cmd === "xcodebuild" ? ["ServerURLHere->http://127.0.0.1:8100<-ServerURLHere"] : cmd === "ngrok" ? (this.ngrok.lines ?? [NGROK_STARTED]) : [];
    let exit: (c: number | null) => void = () => {};
    const exited = new Promise<number | null>((r) => (exit = r));
    return { onLine: (fn) => setTimeout(() => lines.forEach(fn), 0), exited, kill: () => exit(0) };
  }
}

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

describe("AppController end to end (fake phone, fake CLIs)", () => {
  it("goes from setup to a shared room, runs a Viewer action, and ends cleanly", async () => {
    dir = mkdtempSync(join(tmpdir(), "app-"));
    const host = new FakeHost();
    let n = 0;
    const adapter = new FakeDeviceAdapter({
      clock: systemClock,
      commandOutcome: () => ({ confirmation: "confirmed", nextScreen: { fingerprint: `s${++n}`, uiSummary: "" } }),
    });
    const iosSetup = new IosSetup({
      runner: host,
      wda: { projectPath: "/wda.xcodeproj", derivedDataPath: "/dd", teamId: "ABCDE12345", bundleId: "com.example.wda", wdaPort: 8100, mjpegPort: 9100 },
      probeWda: async () => true,
    });
    const logs: string[] = [];
    controller = await AppController.create({ dataDir: dir, repoRoot: dir, runner: host, adapter, iosSetup, probe: new FakeReachabilityProbe(), logSink: (_l, line) => logs.push(line), roomPort: ROOM_PORT });
    const c = controller;

    // Phone setup
    await c.setSigningInfo("ABCDE12345", "com.example.wda");
    expect((await c.verifySetupStep()).passed).toBe(true);
    let s = await c.state();
    expect(s.setup.ready).toBe(true);
    expect(s.setup.summary).toBe("Your phone is ready: iPhone 17 Pro Max, iOS 27.2.1.");
    expect(host.commands.some((x) => x.startsWith("iproxy") && x.includes("--source 127.0.0.1"))).toBe(true);

    // Sharing
    await expect(c.startRoom()).rejects.toThrow(/sharing checks/);
    await c.selectProvider("ngrok");
    await c.saveProviderToken("ngrok", "2abcdefghijklmnopqrstuvwxyz_SECRET");
    await c.runSharingChecks();
    s = await c.state();
    expect(s.sharing.checks.map((x) => x.passed)).toEqual([true, true, true, true, true]);
    expect(s.sharing.notValidated.map((x) => x.id)).toEqual(["local-access", "group-chat"]);

    // Room
    const link = await c.startRoom();
    expect(link).toMatch(/^https:\/\/ab12\.ngrok-free\.app\/r\//);
    const base = new URL(link).pathname;
    const { viewerKey } = JSON.parse((await http("POST", `${base}/join`, {})).body);
    const action = await http("POST", `${base}/action`, { params: { kind: "tap", point: { x: 10, y: 10 } }, fingerprint: "screen-0" }, { "X-Viewer-Key": viewerKey });
    expect(JSON.parse(action.body)).toMatchObject({ status: "completed", result: "succeeded" });
    expect((await c.proofHistory())[0]).toMatchObject({ result: "succeeded", visibility: "full" });
    // Swipe-night Req 7.2: a tap is not a swipe; a swipe result reaches the Room_Screen feed.
    expect((await c.state()).room.lastSwipe).toBeNull();
    const swipe = await http("POST", `${base}/action`, { params: { kind: "swipe", from: { x: 300, y: 400 }, to: { x: 100, y: 400 }, durationMs: 300 }, fingerprint: "s1" }, { "X-Viewer-Key": viewerKey });
    expect(JSON.parse(swipe.body)).toMatchObject({ status: "completed" });
    const lastSwipe = (await c.state()).room.lastSwipe;
    expect(lastSwipe).toMatchObject({ direction: "left" });
    expect(lastSwipe?.id).toBe((await c.proofHistory())[0]!.requestId);
    // Swipe-night Req 6.6: the Room_Screen chat gets every recent swipe with its result.
    expect((await c.state()).room.swipes).toEqual([lastSwipe]);
    expect(lastSwipe?.result).toBe((await c.proofHistory())[0]!.result);
    expect((await c.state()).controls.ownership).toBe("Viewers are controlling the phone");

    // Host controls: STOP blocks Viewers; Takeover and release; STOP stays until cleared
    await c.stop();
    const blocked = await http("POST", `${base}/action`, { params: { kind: "tap", point: { x: 10, y: 10 } }, fingerprint: "s1" }, { "X-Viewer-Key": viewerKey });
    expect(JSON.parse(blocked.body)).toMatchObject({ status: "rejected", stage: "gate" });
    expect((await c.takeover()).ok).toBe(true);
    await c.releaseTakeover();
    expect((await c.state()).controls.stop).toBe(true);
    await c.clearStop();
    expect((await c.state()).controls.blocked).toBeNull();

    // End: link invalid, exposure stopped, ownership released
    await c.endRoom();
    expect((await http("GET", base)).status).toBe(404);
    expect((await adapter.getOwnership())).toEqual({ ok: true, value: { owner: null, commandInFlight: false } });
    expect(logs.join("\n")).not.toContain("SECRET");
  }, 30_000);

  it("sets up ngrok automatically: opens the token page, then runs the checks once the token is pasted", async () => {
    dir = mkdtempSync(join(tmpdir(), "app-"));
    const opened: string[] = [];
    controller = await AppController.create({
      dataDir: dir,
      repoRoot: dir,
      runner: new FakeHost(),
      adapter: new FakeDeviceAdapter(),
      probe: new FakeReachabilityProbe(),
      roomPort: ROOM_PORT,
      sharingPollMs: 20,
      openUrl: async (u) => void opened.push(u),
    });
    const c = controller;
    await c.selectProvider("ngrok");
    await c.autoSetupSharing();
    let s = await c.state();
    expect(opened).toEqual(["https://dashboard.ngrok.com/get-started/your-authtoken"]);
    expect(s.sharing.autoSetup).toMatchObject({ running: true, needsToken: true });
    await c.saveProviderToken("ngrok", "2abcdefghijklmnopqrstuvwxyz_SECRET");
    // Deadline-based wait: the full suite runs in parallel, so a fixed iteration count can expire under load.
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline && !(await c.state()).sharing.ready) await new Promise((r) => setTimeout(r, 20));
    s = await c.state();
    expect(s.sharing.ready).toBe(true);
    expect(s.sharing.autoSetup).toMatchObject({ running: false, message: "Sharing is ready." });
  }, 30_000);

  it("saves pasted ngrok tokens, checks each one right away, and switches between them", async () => {
    dir = mkdtempSync(join(tmpdir(), "app-"));
    const host = new FakeHost();
    const iosSetup = new IosSetup({
      runner: host,
      wda: { projectPath: "/wda.xcodeproj", derivedDataPath: "/dd", teamId: "ABCDE12345", bundleId: "com.example.wda", wdaPort: 8100, mjpegPort: 9100 },
      probeWda: async () => true,
    });
    controller = await AppController.create({ dataDir: dir, repoRoot: dir, runner: host, adapter: new FakeDeviceAdapter(), iosSetup, probe: new FakeReachabilityProbe(), roomPort: ROOM_PORT });
    const c = controller;
    const waitReady = async () => {
      for (let i = 0; i < 100 && !(await c.state()).sharing.ready; i++) await new Promise((r) => setTimeout(r, 10));
      return c.state();
    };
    const tunnels = () => host.commands.filter((x) => x.startsWith("ngrok http")).length;
    await c.setSigningInfo("ABCDE12345", "com.example.wda");
    await c.verifySetupStep();
    let s = await c.state();
    expect(s.sharing.ngrok).toEqual({ installed: true, tokens: [], activeTokenId: null });
    expect(s.sharing.checking).toBe(false);
    // Saving is enough: the checks start by themselves.
    await c.saveProviderToken("ngrok", "2aaaaaaaaaaaaaaaaaaaaaaaaa_TOKA");
    expect((await c.state()).sharing.checking).toBe(true);
    s = await waitReady();
    expect(s.sharing.ready).toBe(true);
    expect(s.sharing.ngrok).toEqual({ installed: true, tokens: [{ id: "ngrok", label: "Token ending in TOKA", source: "saved" }], activeTokenId: "ngrok" });
    expect(tunnels()).toBe(1);
    // A second token is added, used, and the tunnel opened with the first one is replaced.
    await c.saveProviderToken("ngrok", "2bbbbbbbbbbbbbbbbbbbbbbbbb_TOKB");
    s = await waitReady();
    expect(s.sharing.ngrok.tokens.map((t) => t.label)).toEqual(["Token ending in TOKA", "Token ending in TOKB"]);
    expect(s.sharing.ngrok.activeTokenId).toBe("ngrok-2");
    expect(tunnels()).toBe(2);
    // Pasting a saved token again selects it instead of saving a copy.
    await c.saveProviderToken("ngrok", "2aaaaaaaaaaaaaaaaaaaaaaaaa_TOKA");
    s = await waitReady();
    expect(s.sharing.ngrok.tokens).toHaveLength(2);
    expect(s.sharing.ngrok.activeTokenId).toBe("ngrok");
    // A second Check while one runs joins it instead of opening another tunnel.
    await c.selectNgrokToken("ngrok-2");
    await Promise.all([c.runSharingChecks(), c.runSharingChecks()]);
    expect(tunnels()).toBe(4);
    expect((await c.state()).sharing.ngrok.activeTokenId).toBe("ngrok-2");
    // The token cannot change while a room uses it.
    await c.startRoom();
    await expect(c.selectNgrokToken("ngrok")).rejects.toThrow(/End the room/);
    await expect(c.saveProviderToken("ngrok", "2ccccccccccccccccccccccccc_TOKC")).rejects.toThrow(/End the room/);
    await expect(c.removeNgrokToken("ngrok-2")).rejects.toThrow(/End the room/);
    await c.updateSettings({ ngrokTokenId: "ngrok" });
    expect((await c.state()).sharing.ngrok.activeTokenId).toBe("ngrok-2");
    await c.endRoom();
    // Removing the token in use falls back to the other one and checks it.
    await c.removeNgrokToken("ngrok-2");
    s = await waitReady();
    expect(s.sharing.ngrok.tokens.map((t) => t.id)).toEqual(["ngrok"]);
    expect(s.sharing.ngrok.activeTokenId).toBe("ngrok");
    expect(s.sharing.ready).toBe(true);
  }, 30_000);
  it("waits for the phone step before checking a saved token, then shows a toast when ngrok cannot open the tunnel", async () => {
    dir = mkdtempSync(join(tmpdir(), "app-"));
    const opts = { dataDir: dir, repoRoot: dir, adapter: new FakeDeviceAdapter(), probe: new FakeReachabilityProbe(), roomPort: ROOM_PORT };
    const first = await AppController.create({ ...opts, runner: new FakeHost() });
    await first.setSigningInfo("ABCDE12345", "com.example.wda");
    await first.saveProviderToken("ngrok", "2aaaaaaaaaaaaaaaaaaaaaaaaa_TOKA");
    await first.shutdown();
    // ngrok is busy elsewhere (free accounts allow one agent session).
    const busy = new FakeHost({ lines: [JSON.stringify({ lvl: "crit", msg: "session closed", err: "your account is limited to 1 simultaneous ngrok agent session" })] });
    const iosSetup = new IosSetup({
      runner: busy,
      wda: { projectPath: "/wda.xcodeproj", derivedDataPath: "/dd", teamId: "ABCDE12345", bundleId: "com.example.wda", wdaPort: 8100, mjpegPort: 9100 },
      probeWda: async () => true,
    });
    controller = await AppController.create({ ...opts, runner: busy, iosSetup });
    const c = controller;
    // On step 1 no tunnel opens, even with a token saved.
    let s = await c.state();
    expect(s.setup.ready).toBe(false);
    expect(s.sharing.checking).toBe(false);
    expect(busy.commands.some((x) => x.startsWith("ngrok http"))).toBe(false);
    // The phone step passing starts the checks by itself.
    await c.verifySetupStep();
    expect((await c.state()).sharing.checking).toBe(true);
    for (let i = 0; i < 100 && !s.sharing.toast; i++) s = await new Promise((r) => setTimeout(r, 10)).then(() => c.state());
    expect(busy.commands.some((x) => x.startsWith("ngrok http"))).toBe(true);
    expect(s.sharing.ready).toBe(false);
    expect(s.sharing.toast?.message).toMatch(/ngrok could not open a tunnel/);
  }, 30_000);
  it("knows when ngrok is not installed, and does not check without it", async () => {
    dir = mkdtempSync(join(tmpdir(), "app-"));
    const host = new FakeHost({ installed: false });
    controller = await AppController.create({ dataDir: dir, repoRoot: dir, runner: host, adapter: new FakeDeviceAdapter(), probe: new FakeReachabilityProbe(), roomPort: ROOM_PORT });
    await controller.saveProviderToken("ngrok", "2aaaaaaaaaaaaaaaaaaaaaaaaa_TOKA");
    const s = await controller.state();
    expect(s.sharing.ngrok.installed).toBe(false);
    expect(s.sharing.checking).toBe(false);
    expect(host.commands.some((x) => x.startsWith("ngrok http"))).toBe(false);
  });
  it("signs with the saved Team ID after a restart, without pressing Save again", async () => {
    dir = mkdtempSync(join(tmpdir(), "app-"));
    const opts = { dataDir: dir, repoRoot: dir, adapter: new FakeDeviceAdapter(), probe: new FakeReachabilityProbe(), roomPort: ROOM_PORT };
    const first = await AppController.create({ ...opts, runner: new FakeHost() });
    await first.setSigningInfo("ABCDE12345", "com.example.wda");
    await first.shutdown();
    const host = new FakeHost();
    controller = await AppController.create({ ...opts, runner: host });
    await controller.verifySetupStep().catch(() => undefined);
    const build = host.commands.filter((x) => x.startsWith("xcodebuild"));
    expect(build.length).toBeGreaterThan(0);
    expect(build.join("\n")).toContain("DEVELOPMENT_TEAM=ABCDE12345");
    expect(build.join("\n")).not.toContain("UNSET00000");
  }, 30_000);
  it("holds the room after a crash until the Host resumes", async () => {
    dir = mkdtempSync(join(tmpdir(), "app-"));
    await writeFile(join(dir, "ownership-marker.json"), JSON.stringify({ owner: { kind: "room", id: "host-room" }, setAt: 1 }));
    controller = await AppController.create({ dataDir: dir, repoRoot: dir, runner: new FakeHost(), adapter: new FakeDeviceAdapter(), probe: new FakeReachabilityProbe(), roomPort: 8783 });
    let s = await controller.state();
    expect(s.controls.crash).toBe(true);
    expect(s.recovery.guidance[0]?.title).toMatch(/restarted/);
    await controller.resumeAfterCrash();
    s = await controller.state();
    expect(s.controls.crash).toBe(false);
  });
});

describe("parseRoomLink", () => {
  it("accepts room links and rejects anything else", () => {
    const token = "AbCdEfGhIjKlMnOpQrStUvWxYz012345";
    expect(parseRoomLink(` https://ab12.ngrok-free.app/r/${token}/ `)).toBe(`https://ab12.ngrok-free.app/r/${token}`);
    expect(parseRoomLink(`http://127.0.0.1:8780/r/${token}`)).toBe(`http://127.0.0.1:8780/r/${token}`);
    expect(parseRoomLink(`http://example.com/r/${token}`)).toBeNull();
    expect(parseRoomLink(`https://example.com/admin`)).toBeNull();
    expect(parseRoomLink(`javascript:alert(1)`)).toBeNull();
    expect(parseRoomLink(`file:///r/${token}`)).toBeNull();
    expect(parseRoomLink(`https://user:pw@example.com/r/${token}`)).toBeNull();
  });
});
