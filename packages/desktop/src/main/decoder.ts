/**
 * The host's H.264 decoder for Android video (scrcpy): a hidden window decodes with
 * WebCodecs, in hardware, and sends back JPEG frames. One window serves every stream.
 */
import { join } from "node:path";
import { BrowserWindow, ipcMain } from "electron";
import type { H264Decoder, VideoPacket } from "@phone-harness/android-adapter";

interface Handlers {
  readonly onFrame: (jpeg: Uint8Array) => void;
  readonly onError: (reason: string) => void;
}

let win: BrowserWindow | null = null;
let ready: Promise<void> | null = null;
const handlers = new Map<number, Handlers>();
let nextId = 1;

function ensureWindow(dir: string): Promise<void> {
  if (win && !win.isDestroyed() && ready) return ready;
  win = new BrowserWindow({
    show: false,
    width: 64,
    height: 64,
    webPreferences: {
      preload: join(dir, "decoder-preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.on("closed", () => {
    win = null;
    ready = null;
    for (const [, h] of handlers) h.onError("decoder window closed");
    handlers.clear();
  });
  ready = new Promise<void>((resolve) => ipcMain.once("dec:ready", () => resolve()));
  void win.loadFile(join(dir, "../renderer/decoder.html"));
  return ready;
}

let wired = false;
function wire(): void {
  if (wired) return;
  wired = true;
  ipcMain.on("dec:frame", (e, id: number, jpeg: Uint8Array) => {
    if (win && e.sender === win.webContents) handlers.get(id)?.onFrame(jpeg);
  });
  ipcMain.on("dec:error", (e, id: number, reason: string) => {
    if (!win || e.sender !== win.webContents) return;
    const h = handlers.get(id);
    handlers.delete(id);
    h?.onError(reason);
  });
}

/** `dir` is the folder of main.cjs; the page is in ../renderer. */
export function windowDecoder(dir: string): () => H264Decoder {
  return () => {
    const id = nextId++;
    let started: Promise<void> | null = null;
    return {
      start(onFrame, onError) {
        wire();
        handlers.set(id, { onFrame, onError });
        started = ensureWindow(dir).then(() => win?.webContents.send("dec:start", id));
      },
      decode(p: VideoPacket) {
        // Packets wait for the window; they stay in order because each waits on the same promise.
        void started?.then(() => win?.webContents.send("dec:packet", id, { data: p.data, keyFrame: p.keyFrame, pts: p.pts }));
      },
      stop() {
        handlers.delete(id);
        void started?.then(() => win?.webContents.send("dec:stop", id));
      },
    };
  };
}
