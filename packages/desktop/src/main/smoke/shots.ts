/**
 * Smoke_Run screenshot capture (Requirement 19), run by main.ts when PHONE_HARNESS_SMOKE=1
 * and PHONE_HARNESS_SMOKE_SHOTS=<dir>. The Host_Renderer is driven by SampleHost behind
 * the usual IPC channels (the real preload, no AppController, no phone); the Viewer_Page
 * is the built viewer served by a real RoomServer with a fake phone (SampleRoom).
 * Each PNG is named after its Reference_Image; see plan.ts.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BrowserWindow, type NativeImage, ipcMain, nativeImage } from "electron";
import { DESKTOP_VIEWPORT, HOST_SHOTS, type HostShot, PHONE_VIEWPORT, SMALL_PHONE_VIEWPORT, STRIP, SWIPE_NIGHT_SHOTS, type SwipeNightShot, VIEWER_STRIP, composeStrip } from "./plan.js";
import { PHONE_SCREEN_SIZE, kindlingScreenHtml, phoneScreenHtml } from "./phoneScreen.js";
import { SampleHost } from "./sampleHost.js";
import { SWIPE_NIGHT_FRIENDS, SWIPE_NIGHT_ROOM_RULES, SWIPE_NIGHT_SCRIPT, type SampleFriend, SampleRoom } from "./sampleRoom.js";

export interface SmokeShotsOptions {
  readonly outDir: string;
  /** file:// URL of the built Host renderer's index.html. */
  readonly rendererUrl: string;
  /** The real preload bundle. */
  readonly preload: string;
  /** Build output of packages/viewer. */
  readonly viewerDir: string;
}

export interface ShotRecord {
  readonly file: string;
  readonly width: number;
  readonly height: number;
  /** What was missing when the page did not reach the expected state. */
  readonly problem?: string;
}

export interface SmokeShotsReport {
  readonly shots: ShotRecord[];
  readonly errors: string[];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The theme key renderer/theme.js and useTheme.ts read (THEME_KEY). */
const THEME_KEY = "phone-harness-theme";
/** The route key shell/routes.ts reads (VIEW_KEY). */
const VIEW_KEY = "ph-view";

export async function runSmokeShots(o: SmokeShotsOptions): Promise<SmokeShotsReport> {
  await mkdir(o.outDir, { recursive: true });
  const report: SmokeShotsReport = { shots: [], errors: [] };
  const frame = await renderPhoneScreen();
  await hostShots(o, frame, report);
  await viewerShots(o, frame, report);
  await swipeNightShots(o, await renderPhoneScreen(kindlingScreenHtml()), report);
  return report;
}

// ---- helpers -----------------------------------------------------------------

function hiddenWindow(width: number, height: number, webPreferences: Electron.WebPreferences): BrowserWindow {
  // Offscreen rendering paints at device scale factor 1 whatever the Mac's display is, so
  // captures come out at the CSS size, which is the Reference_Image size.
  const win = new BrowserWindow({ width, height, useContentSize: true, show: false, webPreferences: { ...webPreferences, offscreen: true } });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  return win;
}

function collectErrors(win: BrowserWindow, report: SmokeShotsReport, tag: string): void {
  win.webContents.on("console-message", (e) => {
    if (e.level === "error") report.errors.push(`${tag}: ${e.message}`);
  });
  win.webContents.on("render-process-gone", (_e, d) => report.errors.push(`${tag}: renderer gone (${d.reason})`));
}

/** Polls `expr` in the page until it is truthy. Resolves false on timeout. */
async function waitFor(win: BrowserWindow, expr: string, timeoutMs = 5000): Promise<boolean> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await win.webContents.executeJavaScript(`!!(${expr})`).catch(() => false)) return true;
    await sleep(100);
  }
  return false;
}

/** Fonts loaded and two frames painted, so the capture shows the settled page. */
async function settle(win: BrowserWindow, ms = 400): Promise<void> {
  await win.webContents
    .executeJavaScript("document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))")
    .catch(() => {});
  await sleep(ms);
}

async function resize(win: BrowserWindow, width: number, height: number): Promise<void> {
  win.setContentSize(width, height);
  await waitFor(win, `innerWidth === ${width} && innerHeight === ${height}`, 3000);
  await settle(win);
}

async function capture(win: BrowserWindow, o: SmokeShotsOptions, file: string, report: SmokeShotsReport, problem?: string): Promise<NativeImage> {
  let img = await win.webContents.capturePage();
  const [cssWidth, cssHeight] = win.getContentSize() as [number, number];
  // Should offscreen painting ever use a higher scale factor, scale down to the CSS size.
  if (img.getSize().width !== cssWidth) img = img.resize({ width: cssWidth, height: cssHeight, quality: "best" });
  await writeFile(join(o.outDir, file), img.toPNG());
  const { width, height } = img.getSize();
  report.shots.push(problem ? { file, width, height, problem } : { file, width, height });
  return img;
}

/**
 * Clicks the first element matching `selector` (and, if given, containing `text`) with a
 * full pointer and mouse sequence, as the UI kit's tabs and buttons listen to either.
 */
function click(win: BrowserWindow, selector: string, text?: string): Promise<boolean> {
  return win.webContents.executeJavaScript(`(() => {
    const want = ${JSON.stringify(text ?? null)};
    const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => want === null || e.textContent.trim().startsWith(want));
    if (!el) return false;
    const init = { bubbles: true, cancelable: true, button: 0, pointerId: 1, pointerType: "mouse", isPrimary: true };
    el.dispatchEvent(new PointerEvent("pointerdown", init));
    el.dispatchEvent(new MouseEvent("mousedown", init));
    el.dispatchEvent(new PointerEvent("pointerup", init));
    el.dispatchEvent(new MouseEvent("mouseup", init));
    el.click();
    return true;
  })()`);
}

/** Types into a React-controlled input and submits its form. */
function submitInput(win: BrowserWindow, selector: string, value: string): Promise<boolean> {
  return win.webContents.executeJavaScript(`(async () => {
    const input = document.querySelector(${JSON.stringify(selector)});
    if (!input) return false;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise((r) => setTimeout(r, 50));
    input.form?.requestSubmit();
    return true;
  })()`);
}

/** The sample phone screen as a JPEG frame, rendered from phoneScreen.ts. */
async function renderPhoneScreen(html = phoneScreenHtml()): Promise<NativeImage> {
  const win = hiddenWindow(PHONE_SCREEN_SIZE.width, PHONE_SCREEN_SIZE.height, { sandbox: true, contextIsolation: true, javascript: false });
  try {
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    await sleep(300);
    return await win.webContents.capturePage();
  } finally {
    win.destroy();
  }
}

// ---- Host_Renderer -------------------------------------------------------------

async function hostShots(o: SmokeShotsOptions, frame: NativeImage, report: SmokeShotsReport): Promise<void> {
  const host = new SampleHost({ frameDataUrl: frame.toDataURL() });
  const win = hiddenWindow(1440, 900, { preload: o.preload, contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true });
  collectErrors(win, report, "host");
  const fromRenderer = (url: string | undefined) => url === o.rendererUrl;
  ipcMain.handle("ph:invoke", async (event, method: unknown, args: unknown) => {
    if (!fromRenderer(event.senderFrame?.url) || typeof method !== "string" || !Array.isArray(args)) throw new Error("forbidden");
    return host.invoke(method, args);
  });
  ipcMain.handle("ph:latestFrame", async (event) => {
    if (!fromRenderer(event.senderFrame?.url)) throw new Error("forbidden");
    return host.latestFrame();
  });
  const off = host.onChange(() => {
    if (!win.isDestroyed()) win.webContents.send("ph:changed");
  });
  try {
    await win.loadURL(o.rendererUrl);
    for (const shot of HOST_SHOTS) await hostShot(win, host, o, shot, report);
  } finally {
    off();
    ipcMain.removeHandler("ph:invoke");
    ipcMain.removeHandler("ph:latestFrame");
    win.destroy();
  }
}

async function hostShot(win: BrowserWindow, host: SampleHost, o: SmokeShotsOptions, shot: HostShot, report: SmokeShotsReport): Promise<void> {
  host.setScenario(shot.scenario);
  win.setContentSize(shot.width, shot.height);
  // theme.js applies the theme before first paint and useRoute reads the page on mount,
  // so set both and reload.
  await win.webContents.executeJavaScript(
    `localStorage.setItem(${JSON.stringify(THEME_KEY)}, ${JSON.stringify(shot.theme)}); sessionStorage.setItem(${JSON.stringify(VIEW_KEY)}, ${JSON.stringify(shot.view)});`,
  );
  await win.loadURL(o.rendererUrl);
  let problem: string | undefined;
  if (!(await waitFor(win, `document.querySelector("main") && !document.body.innerText.includes("Loading…")`))) problem = "page did not render";
  if (shot.open === "rules-editor") {
    if (!(await click(win, "button", "Edit rules"))) problem = "no Edit rules button";
  }
  await resize(win, shot.width, shot.height);
  await settle(win, 600);
  await capture(win, o, shot.file, report, problem);
}

// ---- Viewer_Page ---------------------------------------------------------------

let partitionSeq = 0;

function viewerWindow(width: number, height: number, report: SmokeShotsReport): BrowserWindow {
  // Each window is its own browser tab with its own in-memory storage, like a friend's phone.
  const win = hiddenWindow(width, height, { partition: `smoke-viewer-${++partitionSeq}`, contextIsolation: true, sandbox: true, nodeIntegration: false });
  collectErrors(win, report, `viewer-${partitionSeq}`);
  return win;
}

const TABS = '[role="tab"]';

async function joinAs(win: BrowserWindow, link: string, name: string): Promise<boolean> {
  await win.loadURL(link);
  if (!(await waitFor(win, `document.querySelector('input[aria-label="Your name"]')`))) return false;
  await submitInput(win, 'input[aria-label="Your name"]', name);
  return waitFor(win, `document.querySelector('${TABS}') && !document.querySelector('input[aria-label="Your name"]')`);
}

async function viewerShots(o: SmokeShotsOptions, frame: NativeImage, report: SmokeShotsReport): Promise<void> {
  const room = await SampleRoom.start({
    viewerDir: o.viewerDir,
    frame: { data: new Uint8Array(frame.toJPEG(85)), timestamp: Date.now(), mimeType: "image/jpeg" },
    screenSize: PHONE_SCREEN_SIZE,
  });
  const windows: BrowserWindow[] = [];
  const panels = new Map<string, NativeImage>();
  try {
    // Room 1: Maya holds the turn and Sam (this tab) is next.
    const link = await room.newRoom();
    const maya = await room.join(link, "Maya");
    const phone = viewerWindow(PHONE_VIEWPORT.width, PHONE_VIEWPORT.height, report);
    windows.push(phone);
    const joined = await joinAs(phone, link, "Sam");
    const leo = await room.join(link, "Leo");
    const ava = await room.join(link, "Ava");
    await maya.tap(120, 200);
    await leo.chat("text", "ok now open wifi and switch it off 😈");
    await maya.chat("text", "on it");
    await sleep(1100);
    await maya.tap(120, 250);
    await ava.chat("text", "johnny is going to be so mad");
    await sleep(500);

    const screen = await waitForScreen(phone);
    await click(phone, TABS, "Chat");
    await settle(phone, 500);
    await phoneState(phone, o, "v-m-chat.png", report, panels, joined && screen ? undefined : "join failed or no phone screen");
    await resize(phone, SMALL_PHONE_VIEWPORT.width, SMALL_PHONE_VIEWPORT.height);
    await capture(phone, o, "v-small.png", report);
    await resize(phone, PHONE_VIEWPORT.width, PHONE_VIEWPORT.height);
    const saved = await click(phone, 'button[aria-label="Save a screenshot"]');
    await sleep(300);
    await click(phone, TABS, "Shots");
    await settle(phone, 300);
    await phoneState(phone, o, "v-m-shots.png", report, panels, saved ? undefined : "no Save a screenshot button");

    // A fifth tab that has not joined: the join sheet over the room.
    const visitor = viewerWindow(PHONE_VIEWPORT.width, PHONE_VIEWPORT.height, report);
    windows.push(visitor);
    await visitor.loadURL(link);
    const sheet = await waitFor(visitor, `document.querySelector('input[aria-label="Your name"]')`);
    await fillJoinName(visitor, "Sam");
    await settle(visitor, 800);
    await phoneState(visitor, o, "v-m-join.png", report, panels, sheet ? undefined : "no join sheet");

    // Room 2: Sam (this tab) holds the turn.
    const link2 = await room.newRoom();
    const mine = viewerWindow(PHONE_VIEWPORT.width, PHONE_VIEWPORT.height, report);
    windows.push(mine);
    const joined2 = await joinAs(mine, link2, "Sam");
    const maya2 = await room.join(link2, "Maya");
    const leo2 = await room.join(link2, "Leo");
    const ava2 = await room.join(link2, "Ava");
    await leo2.chat("text", "ok now open wifi and switch it off 😈");
    await maya2.chat("text", "on it");
    await ava2.chat("text", "johnny is going to be so mad");
    await ava2.shotSaved();
    await settle(mine, 600);
    const screen2 = await waitForScreen(mine);
    await phoneState(mine, o, "v-m-controls.png", report, panels, joined2 && screen2 ? undefined : "join failed or no phone screen");

    await resize(mine, DESKTOP_VIEWPORT.width, DESKTOP_VIEWPORT.height);
    await click(mine, TABS, "Chat");
    const sent = await submitInput(mine, 'input[aria-label="Message the room"]', "I'm next, don't touch anything");
    await settle(mine, 600);
    await capture(mine, o, "v-d-chat.png", report, sent ? undefined : "no chat input");
    await click(mine, 'button[aria-label="Save a screenshot"]');
    await sleep(1100);
    await click(mine, 'button[aria-label="Save a screenshot"]');
    await sleep(300);
    await click(mine, TABS, "Shots");
    await settle(mine, 500);
    await capture(mine, o, "v-d-shots.png", report);

    await writeStrip(o, panels, report);
  } finally {
    for (const w of windows) w.destroy();
    await room.close();
  }
}

/**
 * One phone state: `file` at the iPhone 13 viewport, plus a panel for v-m-strip.png taken
 * at the strip's 664 px height (the sheet and bars sit at the bottom of the viewport).
 */
async function phoneState(win: BrowserWindow, o: SmokeShotsOptions, file: string, report: SmokeShotsReport, panels: Map<string, NativeImage>, problem?: string): Promise<void> {
  await capture(win, o, file, report, problem);
  await resize(win, PHONE_VIEWPORT.width, STRIP.panelHeight);
  panels.set(file, await win.webContents.capturePage());
  await resize(win, PHONE_VIEWPORT.width, PHONE_VIEWPORT.height);
}

/** Waits for the live phone image to show. */
function waitForScreen(win: BrowserWindow): Promise<boolean> {
  return waitFor(win, `[...document.images].some((i) => i.complete && i.naturalWidth > 0)`, 8000);
}

/** Fills the join sheet's name without submitting, as in the Reference_Image. */
function fillJoinName(win: BrowserWindow, value: string): Promise<unknown> {
  return win.webContents.executeJavaScript(`(() => {
    const input = document.querySelector('input[aria-label="Your name"]');
    if (!input) return false;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  })()`);
}

async function writeStrip(o: SmokeShotsOptions, panels: Map<string, NativeImage>, report: SmokeShotsReport): Promise<void> {
  const { width } = PHONE_VIEWPORT;
  const bitmaps = VIEWER_STRIP.map((file) => {
    const img = panels.get(file);
    if (!img) throw new Error(`strip: ${file} was not captured`);
    return new Uint8Array(img.crop({ x: 0, y: 0, width, height: STRIP.panelHeight }).toBitmap());
  });
  const strip = composeStrip(bitmaps, width, STRIP.panelHeight, STRIP.gap, STRIP.gapColor);
  const img = nativeImage.createFromBitmap(Buffer.from(strip.data), { width: strip.width, height: strip.height });
  await writeFile(join(o.outDir, STRIP.file), img.toPNG());
  report.shots.push({ file: STRIP.file, ...img.getSize() });
}
// ---- Swipe night (swipe-night Req 12.2) ---------------------------------------------
function swipeNightShot(file: string): SwipeNightShot {
  const shot = SWIPE_NIGHT_SHOTS.find((s) => s.file === file);
  if (!shot) throw new Error(`swipe night: ${file} is not in the plan`);
  return shot;
}
/**
 * Sizes the window to the shot's CSS viewport at its zoom: the window is width*scale by
 * height*scale device pixels and the page zoom makes the CSS viewport width by height, so
 * the 1x offscreen capture comes out at the Reference_Image size (780x1328 for the phone).
 * Zoom is per page in Chromium, so call this again after each load.
 */
async function fitShot(win: BrowserWindow, shot: SwipeNightShot): Promise<boolean> {
  win.setContentSize(shot.width * shot.scale, shot.height * shot.scale);
  win.webContents.setZoomFactor(shot.scale);
  const ok = await waitFor(win, `innerWidth === ${shot.width} && innerHeight === ${shot.height}`, 3000);
  await settle(win);
  return ok;
}
async function swipeNightCapture(win: BrowserWindow, o: SmokeShotsOptions, shot: SwipeNightShot, report: SmokeShotsReport, problem?: string): Promise<void> {
  const fits = await fitShot(win, shot);
  if (shot.tab) {
    await click(win, TABS, shot.tab);
    await settle(win, 300);
  }
  // On the Viewer's turn, wait out the 2 s swipe gate (Req 9.4) so Swipe_Controls show enabled,
  // as in the Reference_Image; the last swipe's 3 s overlay is still up.
  if (shot.state === "my-turn") {
    await waitFor(win, `[...document.querySelectorAll("button")].some((b) => b.textContent.includes("Swipe right") && !b.disabled)`, 2500);
    await settle(win, 100);
  }
  await capture(win, o, shot.file, report, problem ?? (fits ? undefined : `viewport is not ${shot.width}x${shot.height}`));
}
/** Joins the viewer tab, adding it to `windows` so it is closed at the end. */
async function swipeNightTab(link: string, shot: SwipeNightShot, report: SmokeShotsReport, windows: BrowserWindow[]): Promise<{ win: BrowserWindow; joined: boolean }> {
  const win = viewerWindow(shot.width * shot.scale, shot.height * shot.scale, report);
  windows.push(win);
  win.webContents.on("did-finish-load", () => win.webContents.setZoomFactor(shot.scale));
  const joined = await joinAs(win, link, "Sam");
  return { win, joined };
}
/**
 * The swipe-night Viewer_Page shots, on their own RoomServer under the Swipe_Night_Preset
 * with the "kindling" sample screen, so the v-* shots are unaffected. Swipe results are not
 * replayed to late joiners, so the viewer tab (Sam) joins right after Maya, before the script
 * plays. The script's last swipe is captured within the 3 s Swipe_Overlay window.
 */
async function swipeNightShots(o: SmokeShotsOptions, frame: NativeImage, report: SmokeShotsReport): Promise<void> {
  const room = await SampleRoom.start({
    viewerDir: o.viewerDir,
    frame: { data: new Uint8Array(frame.toJPEG(85)), timestamp: Date.now(), mimeType: "image/jpeg" },
    screenSize: PHONE_SCREEN_SIZE,
    rules: SWIPE_NIGHT_ROOM_RULES,
  });
  const windows: BrowserWindow[] = [];
  const [first, ...rest] = SWIPE_NIGHT_FRIENDS.filter((n) => n !== "Sam");
  const joinFriends = async (link: string): Promise<{ win: BrowserWindow; joined: boolean; friends: SampleFriend[] }> => {
    const friends = [await room.join(link, first!)];
    const tab = await swipeNightTab(link, swipeNightShot("d-m-chat.png"), report, windows);
    for (const name of rest) friends.push(await room.join(link, name));
    return { ...tab, friends };
  };
  try {
    // Room 1: Maya holds the turn and Sam (this tab) is next.
    const link = await room.newRoom();
    const a = await joinFriends(link);
    let played: string | undefined;
    await room.play(a.friends, SWIPE_NIGHT_SCRIPT).catch((e: unknown) => (played = String(e)));
    const screen = await waitForScreen(a.win);
    await swipeNightCapture(a.win, o, swipeNightShot("d-m-chat.png"), report, played ?? (a.joined && screen ? undefined : "join failed or no phone screen"));
    // A tab that has not joined: the Join_Sheet over the room.
    const joinShot = swipeNightShot("d-m-join.png");
    const visitor = viewerWindow(joinShot.width * joinShot.scale, joinShot.height * joinShot.scale, report);
    windows.push(visitor);
    visitor.webContents.on("did-finish-load", () => visitor.webContents.setZoomFactor(joinShot.scale));
    await visitor.loadURL(link);
    const sheet = await waitFor(visitor, `document.querySelector('input[aria-label="Your name"]')`);
    await fillJoinName(visitor, "Sam");
    await waitForScreen(visitor);
    await settle(visitor, 800);
    await swipeNightCapture(visitor, o, joinShot, report, sheet ? undefined : "no join sheet");
    // Room 2: the same night, then the turn passes to Sam (this tab).
    const link2 = await room.newRoom();
    const b = await joinFriends(link2);
    let played2: string | undefined;
    await room.play(b.friends, SWIPE_NIGHT_SCRIPT).catch((e: unknown) => (played2 = String(e)));
    const mine = room.turnTo("Sam");
    const screen2 = await waitForScreen(b.win);
    await swipeNightCapture(
      b.win,
      o,
      swipeNightShot("d-m-controls.png"),
      report,
      played2 ?? (!b.joined || !screen2 ? "join failed or no phone screen" : mine ? undefined : "the turn never reached Sam"),
    );
    const desk = swipeNightShot("d-d-chat.png");
    await fitShot(b.win, desk);
    await click(b.win, TABS, "Chat");
    const sent = await submitInput(b.win, 'input[aria-label="Message the room"]', "if it's a match I'm writing the first message");
    await settle(b.win, 600);
    await swipeNightCapture(b.win, o, desk, report, sent ? undefined : "no chat input");
  } finally {
    for (const w of windows) w.destroy();
    await room.close();
  }
}
