/** The only bridge between the sandboxed window and the main process. */
import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("phoneHarness", {
  invoke: (method: string, ...args: unknown[]) => ipcRenderer.invoke("ph:invoke", method, args),
  onChanged: (fn: () => void) => {
    const listener = () => fn();
    ipcRenderer.on("ph:changed", listener);
    return () => ipcRenderer.removeListener("ph:changed", listener);
  },
});
