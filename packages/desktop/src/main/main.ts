/**
 * Electron main process. The window runs sandboxed with context isolation and no Node
 * access; it can only call the allow-listed AppController methods below over IPC.
 */
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { BrowserWindow, app, ipcMain, nativeImage, safeStorage, shell } from "electron";
import { type DecodedImage, type Frame, STATUS_BAR_FRACTION } from "@phone-harness/adapter-contract";
import type { ImageBlurrer } from "@phone-harness/core";
import type { SecretCipher } from "@phone-harness/credential-store";
import { AppController } from "../app/controller.js";
import { nodeProcessRunner } from "../setup/processes.js";
import { windowDecoder } from "./decoder.js";

const RENDERER_DIR = resolve(__dirname, "../renderer");
const RENDERER_URL = pathToFileURL(join(RENDERER_DIR, "index.html")).href;
// The repo root holds the spike WDA project and Python venv until they are bundled.
const REPO_ROOT = process.env.PHONE_HARNESS_ROOT ?? resolve(__dirname, "../../..");

const METHODS = new Set([
  "state",
  "setSigningInfo",
  "joinRoom",
  "refreshSigningTeams",
  "setPlatform",
  "setIosControl",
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
  "latestFrame",
  "sendChat",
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

/**
 * Live-screen frames for friends: at most 540 px wide, JPEG quality 65. A phone frame is
 * ~150 KB at full size and ~35 KB after this, which a tunnel and mobile data can carry.
 */
function shrinkFrame(frame: Frame): Frame {
  const img = nativeImage.createFromBuffer(Buffer.from(frame.data));
  if (img.isEmpty()) return frame;
  const { width } = img.getSize();
  const out = width > 540 ? img.resize({ width: 540, quality: "good" }) : img;
  return { data: new Uint8Array(out.toJPEG(65)), timestamp: frame.timestamp, mimeType: "image/jpeg" };
}

/** A live-screen JPEG as pixels, for the iPhone's "did the screen change" check. */
function decodeFrame(jpeg: Uint8Array): DecodedImage | null {
  const img = nativeImage.createFromBuffer(Buffer.from(jpeg));
  if (img.isEmpty()) return null;
  const { width, height } = img.getSize();
  // BGRA: the channel order does not matter, only that every frame uses the same one.
  const pixels = img.toBitmap();
  return pixels.length >= width * height * 4 ? { width, height, channels: 4, pixels } : null;
}

/**
 * An Android raw capture (RGBA) as a live-screen JPEG at most 540 px wide. Native, so it
 * takes a few ms instead of the ~1 s a full-size PNG takes in JavaScript.
 */
function encodeRawFrame(f: { readonly width: number; readonly height: number; readonly rgba: Buffer }): Uint8Array | null {
  const n = f.width * f.height * 4;
  if (f.rgba.length < n) return null;
  // Electron bitmaps are BGRA on macOS.
  const bgra = Buffer.allocUnsafe(n);
  const src = f.rgba;
  for (let i = 0; i < n; i += 4) {
    bgra[i] = src[i + 2]!;
    bgra[i + 1] = src[i + 1]!;
    bgra[i + 2] = src[i]!;
    bgra[i + 3] = 255;
  }
  const img = nativeImage.createFromBitmap(bgra, { width: f.width, height: f.height });
  if (img.isEmpty()) return null;
  const out = f.width > 540 ? img.resize({ width: 540, quality: "good" }) : img;
  return new Uint8Array(out.toJPEG(70));
}

/**
 * A frame's signature for the live-screen watch: grey levels of a 24 px wide thumbnail,
 * without the status bar, so JPEG noise and the clock are not a change on screen.
 */
function frameSignature(data: Uint8Array): Uint8Array | null {
  const img = nativeImage.createFromBuffer(Buffer.from(data));
  if (img.isEmpty()) return null;
  const small = img.resize({ width: 24, quality: "good" });
  const { width, height } = small.getSize();
  const px = small.toBitmap();
  if (px.length < width * height * 4) return null;
  const top = Math.ceil(height * STATUS_BAR_FRACTION);
  const out = new Uint8Array(width * (height - top));
  for (let y = top, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      const o = (y * width + x) * 4;
      out[i] = (px[o]! + px[o + 1]! * 2 + px[o + 2]!) >> 2;
    }
  }
  return out;
}

/** The AI's screenshot: at most 720 px wide, JPEG quality 80. Plenty to choose where to tap. */
function aiImage(image: Uint8Array): Uint8Array {
  const img = nativeImage.createFromBuffer(Buffer.from(image));
  if (img.isEmpty()) return image;
  const { width } = img.getSize();
  return new Uint8Array((width > 720 ? img.resize({ width: 720, quality: "good" }) : img).toJPEG(80));
}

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
    // The sidebar runs under the traffic lights; each page's toolbar is the drag region.
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 18, y: 18 },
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
  // The hidden video decoder window must not keep the app open.
  win.on("closed", () => app.quit());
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
    const ownership = await win.webContents.executeJavaScript("document.getElementById('ownership').textContent");
    const steps = await win.webContents.executeJavaScript("document.querySelectorAll('#setup-steps li').length");
    const providers = ((await controller?.state())?.sharing.offered ?? []).map((p) => p.id).join(",");
    const shots: string[] = [];
    const shotDir = process.env.PHONE_HARNESS_SMOKE_SHOTS;
    if (shotDir) {
      const { writeFile } = await import("node:fs/promises");
      for (const theme of ["dark", "light"]) {
        await win.webContents.executeJavaScript(`window.phTheme.set(${JSON.stringify(theme)})`);
        for (const page of ["room", "settings", "history"]) {
          await win.webContents.executeJavaScript(`document.getElementById(${JSON.stringify(`nav-${page}`)}).click()`);
          await new Promise((r) => setTimeout(r, 300));
          const file = join(shotDir, `${theme}-${page}.png`);
          await writeFile(file, (await win.webContents.capturePage()).toPNG());
          shots.push(file);
        }
        // The join dialog, over the home screen.
        await win.webContents.executeJavaScript(`document.getElementById("nav-room").click(); document.getElementById("btn-join").click()`);
        await new Promise((r) => setTimeout(r, 250));
        await writeFile(join(shotDir, `${theme}-join.png`), (await win.webContents.capturePage()).toPNG());
        shots.push(join(shotDir, `${theme}-join.png`));
        await win.webContents.executeJavaScript(`document.getElementById("join-dialog").close()`);
      }
      await win.webContents.executeJavaScript(`window.phTheme.set("system")`);
    }
    // PHONE_HARNESS_SMOKE_EVAL: an expression to evaluate in the window (layout debugging).
    const evalResult = process.env.PHONE_HARNESS_SMOKE_EVAL
      ? await win.webContents.executeJavaScript(process.env.PHONE_HARNESS_SMOKE_EVAL).catch((e: Error) => `error: ${e.message}`)
      : undefined;
    let signing: unknown = null;
    if (process.env.PHONE_HARNESS_SMOKE_SIGNING) {
      signing = await win.webContents.executeJavaScript(`(async () => {
        const radios = [...document.querySelectorAll('#team-picker .opt')];
        const pick = radios.length > 2 ? radios[1] : radios[0];
        if (pick && radios.length > 1) pick.click();
        await new Promise((r) => setTimeout(r, 100));
        return { teams: radios.length - 1, team: document.getElementById('team-id').value, bundle: document.getElementById('bundle-id').value };
      })()`);
    }
    const st = await controller?.state();
    console.log(JSON.stringify({ smoke: true, ownership, steps, providers, errors, shots: shots.length, signing, evalResult, setupReady: st?.setup.ready, summary: st?.setup.summary, screenAwake: st?.setup.screenAwake }));
    app.quit();
  }
}

// PHONE_HARNESS_DATA_DIR keeps test runs away from the Host's real data.
if (process.env.PHONE_HARNESS_DATA_DIR) app.setPath("userData", process.env.PHONE_HARNESS_DATA_DIR);
const SMOKE = process.env.PHONE_HARNESS_SMOKE === "1";

app.whenReady().then(async () => {
  controller = await AppController.create({
    dataDir: app.getPath("userData"),
    repoRoot: REPO_ROOT,
    viewerDir: join(__dirname, "viewer"),
    runner: nodeProcessRunner,
    cipher: keychainCipher(),
    blurrer,
    shrinkFrame,
    decodeFrame,
    frameSignature,
    encodeRawFrame,
    // PHONE_HARNESS_ANDROID_VIDEO=screenshots turns the scrcpy video off.
    ...(process.env.PHONE_HARNESS_ANDROID_VIDEO === "screenshots"
      ? {}
      : { androidVideo: { serverJar: join(__dirname, "../vendor/scrcpy/scrcpy-server-v5.0.1"), decoder: windowDecoder(__dirname) } }),
    aiImage,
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
  await createWindow();
});

app.on("before-quit", (e) => {
  if (quitting || !controller) return;
  e.preventDefault();
  quitting = true;
  void controller.shutdown().finally(() => app.quit());
});

app.on("window-all-closed", () => app.quit());
