/** Bridge for the hidden video decoder window: packets in, JPEG frames out. */
import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("phDecoder", {
  onStart: (fn: (id: number) => void) => ipcRenderer.on("dec:start", (_e, id: number) => fn(id)),
  onPacket: (fn: (id: number, p: { data: Uint8Array; keyFrame: boolean; pts: number }) => void) =>
    ipcRenderer.on("dec:packet", (_e, id: number, p: { data: Uint8Array; keyFrame: boolean; pts: number }) => fn(id, p)),
  onStop: (fn: (id: number) => void) => ipcRenderer.on("dec:stop", (_e, id: number) => fn(id)),
  frame: (id: number, jpeg: Uint8Array) => ipcRenderer.send("dec:frame", id, jpeg),
  error: (id: number, reason: string) => ipcRenderer.send("dec:error", id, reason),
  ready: () => ipcRenderer.send("dec:ready"),
});
