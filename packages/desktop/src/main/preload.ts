/** The only bridge between the sandboxed window and the main process. */
import { contextBridge, ipcRenderer } from "electron";
import type { LatestFrame } from "../app/controller.js";

contextBridge.exposeInMainWorld("phoneHarness", {
  invoke: (method: string, ...args: unknown[]) => ipcRenderer.invoke("ph:invoke", method, args),
  onChanged: (fn: () => void) => {
    const listener = () => fn();
    ipcRenderer.on("ph:changed", listener);
    return () => ipcRenderer.removeListener("ph:changed", listener);
  },
  /** The newest phone frame as { dataUrl, capturedAt }; both null when none is available. */
  latestFrame: (): Promise<LatestFrame> => ipcRenderer.invoke("ph:latestFrame"),
});
