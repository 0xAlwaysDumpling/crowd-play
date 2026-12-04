/**
 * Electron main process. The window runs sandboxed with context isolation and no Node
 * access; it can only call the allow-listed AppController methods below over IPC.
 */
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { BrowserWindow, app, ipcMain, nativeImage, safeStorage, shell } from "electron";
import type { ImageBlurrer } from "@phone-harness/core";
import type { SecretCipher } from "@phone-harness/credential-store";
import { AppController, NO_LATEST_FRAME } from "../app/controller.js";
import { nodeProcessRunner } from "../setup/processes.js";

// The React renderer, built by Vite (packages/desktop/renderer/vite.config.ts) into
// dist/renderer, next to this bundle (dist/main.cjs).
const RENDERER_DIR = join(__dirname, "renderer");
const RENDERER_URL = pathToFileURL(join(RENDERER_DIR, "index.html")).href;
const MAC = process.platform === "darwin";
// The repo root holds the spike WDA project and Python venv until they are bundled.
const REPO_ROOT = process.env.PHONE_HARNESS_ROOT ?? resolve(__dirname, "../../..");

const METHODS = new Set([
  "state",
  "setSigningInfo",
  "joinRoom",
  "refreshSigningTeams",
  "setPlatform",
  "keepScreenAwake",
  "verifySetupStep",
  "selectProvider",
  "saveProviderToken",
  "selectNgrokToken",
  "removeNgrokToken",
  "runSharingChecks",
  "autoSetupSharing",
  "startRoom",
  "endRoom",
  "stop",
  "clearStop",
  "takeover",
  "releaseTakeover",
  "resumeAfterCrash",
  "refreshScreen",
  "restartRunner",
  "updateSettings",
  "setAiKey",
  "aiConnect",
  "aiSubmitCode",
  "aiReopen",
  "aiCancel",
  "aiDisconnect",
  "aiSaveKey",
  "aiConnectLocal",
  "aiCheckAgain",
  "proofHistory",
  "historyUsage",
  "clearHistory",
]);

/** Pixelates by shrinking to 24 px wide and scaling back up. Original bytes are never returned. */
const blurrer: ImageBlurrer = {
  async blur(image) {
    const img = nativeImage.createFromBuffer(Buffer.from(image));
    if (img.isEmpty()) throw new Error("not an image");
    const { width } = img.getSize();
    return new Uint8Array(img.resize({ width: 24, quality: "good" }).resize({ width: Math.min(width, 480), quality: "good" }).toJPEG(60));
  },
};

function keychainCipher(): SecretCipher | undefined {
  if (!safeStorage.isEncryptionAvailable()) return undefined;
  return { encrypt: (s) => safeStorage.encryptString(s), decrypt: (b) => safeStorage.decryptString(b) };
}

let controller: AppController | null = null;
let quitting = false;

async function createWindow(): Promise<void> {
  const win = new BrowserWindow({
    width: 1200,
    height: 820,
    minWidth: 760,
    minHeight: 640,
    title: "Phone Harness",
    // macOS: no title bar; the Sidebar runs under the window controls, which sit in its
    // top-left corner. Other platforms keep the native frame.
    ...(MAC ? { titleBarStyle: "hiddenInset" as const, trafficLightPosition: { x: 16, y: 18 } } : {}),
    // Matches the dark first paint, so the window never flashes white.
    backgroundColor: "#09090b",
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  });
  // Open filling the screen. Smoke runs keep the fixed size so screenshots stay comparable.
  if (!SMOKE) win.maximize();
  // No navigation away from the app; https help links open in the browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  controller?.onChange(() => {
    if (!win.isDestroyed()) win.webContents.send("ph:changed");
  });
  const errors: string[] = [];
  win.webContents.on("console-message", (e) => {
    if (e.level === "error") errors.push(e.message);
  });
  await win.loadURL(RENDERER_URL);
  if (SMOKE) {
    // Wait for the renderer's first state render (and, on Android, for the automatic
    // setup checks to finish, up to 15 s), then report and quit.
    await new Promise((r) => setTimeout(r, 1500));
    for (let i = 0; i < 30; i++) {
      const s = await controller?.state();
      if (!s || s.setup.ready || s.platform !== "android") break;
      await new Promise((r) => setTimeout(r, 500));
    }
    await new Promise((r) => setTimeout(r, 500));
    // What the React renderer shows: the Toolbar title and the Sidebar items.
    const page = await win.webContents.executeJavaScript("document.querySelector('main h1, main h2')?.textContent ?? null");
    const nav = await win.webContents.executeJavaScript("document.querySelectorAll('nav button, nav a').length");
    // PHONE_HARNESS_SMOKE_EVAL: an expression to evaluate in the window (layout debugging).
    const evalResult = process.env.PHONE_HARNESS_SMOKE_EVAL
      ? await win.webContents.executeJavaScript(process.env.PHONE_HARNESS_SMOKE_EVAL).catch((e: Error) => `error: ${e.message}`)
      : undefined;
    const st = await controller?.state();
    const providers = (st?.sharing.offered ?? []).map((p) => p.id).join(",");
    console.log(JSON.stringify({ smoke: true, page, nav, ownership: st?.controls.ownership, providers, errors, evalResult, setupReady: st?.setup.ready, summary: st?.setup.summary, screenAwake: st?.setup.screenAwake }));
    app.quit();
  }
}

// PHONE_HARNESS_DATA_DIR keeps test runs away from the Host's real data.
if (process.env.PHONE_HARNESS_DATA_DIR) app.setPath("userData", process.env.PHONE_HARNESS_DATA_DIR);
const SMOKE = process.env.PHONE_HARNESS_SMOKE === "1";
// Smoke_Run screenshots (Requirement 19): sample data only, never the real controller,
// phone or sharing provider. See smoke/shots.ts and the README's "Screenshots" section.
const SMOKE_SHOTS = SMOKE ? process.env.PHONE_HARNESS_SMOKE_SHOTS || null : null;

app.whenReady().then(async () => {
  if (SMOKE_SHOTS) {
    const { runSmokeShots } = await import("./smoke/shots.js");
    const outDir = resolve(SMOKE_SHOTS);
    const report = await runSmokeShots({
      outDir,
      rendererUrl: RENDERER_URL,
      preload: join(__dirname, "preload.cjs"),
      viewerDir: join(__dirname, "viewer"),
    }).catch((e: Error) => ({ shots: [], errors: [`smoke shots failed: ${e.stack ?? e.message}`] }));
    console.log(JSON.stringify({ smoke: true, sample: true, outDir, ...report }));
    if (report.shots.length === 0) process.exitCode = 1;
    app.quit();
    return;
  }
  controller = await AppController.create({
    dataDir: app.getPath("userData"),
    repoRoot: REPO_ROOT,
    viewerDir: join(__dirname, "viewer"),
    runner: nodeProcessRunner,
    appVersion: app.getVersion(),
    cipher: keychainCipher(),
    blurrer,
    ...(process.env.PHONE_HARNESS_ROOM_PORT ? { roomPort: Number(process.env.PHONE_HARNESS_ROOM_PORT) } : {}),
    // The controller only passes pages on provider hosts; this adds the https check again.
    openUrl: async (url) => {
      if (url.startsWith("https://")) await shell.openExternal(url);
    },
    // The controller has already checked the link is a room link.
    openRoomUrl: async (url) => {
      await shell.openExternal(url);
    },
    logSink: (level, line) => (level === "error" || level === "warn" ? console.error(line) : undefined),
  });
  ipcMain.handle("ph:invoke", async (event, method: unknown, args: unknown) => {
    if (event.senderFrame?.url !== RENDERER_URL) throw new Error("forbidden");
    if (typeof method !== "string" || !METHODS.has(method) || !Array.isArray(args) || args.length > 3) {
      throw new Error("unknown method");
    }
    const c = controller as unknown as Record<string, (...a: unknown[]) => unknown>;
    try {
      return await c[method]!.apply(controller, args);
    } catch (e) {
      // Errors cross to the renderer as plain messages, with secrets removed.
      throw new Error(controller?.redact(e instanceof Error ? e.message : "Something went wrong.") ?? "error");
    }
  });
  ipcMain.handle("ph:latestFrame", async (event) => {
    if (event.senderFrame?.url !== RENDERER_URL) throw new Error("forbidden");
    // latestFrame() never throws; an empty result means "waiting for the phone".
    return (await controller?.latestFrame()) ?? NO_LATEST_FRAME;
  });
  await createWindow();
});

app.on("before-quit", (e) => {
  if (quitting || !controller) return;
  e.preventDefault();
  quitting = true;
  void controller.shutdown().finally(() => app.quit());
});

// The screenshot run opens and closes its own windows and quits when done.
app.on("window-all-closed", () => {
  if (!SMOKE_SHOTS) app.quit();
});
