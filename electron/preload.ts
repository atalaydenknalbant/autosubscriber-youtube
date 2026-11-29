import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("autosubscriber", {
  runtimeInfo: () => ipcRenderer.invoke("runtime:info"),
  readConfig: () => ipcRenderer.invoke("config:read"),
  createDefaultConfig: () => ipcRenderer.invoke("config:create"),
  saveConfig: (contents: string) => ipcRenderer.invoke("config:save", contents),
  startSite: (siteId: string, headless: boolean, debugScreenshots: boolean) =>
    ipcRenderer.invoke("site:start", { siteId, headless, debugScreenshots }),
  stopSite: () => ipcRenderer.invoke("site:stop"),
  setBrowserBounds: (bounds: { x: number; y: number; width: number; height: number } | null) =>
    ipcRenderer.invoke("browser:bounds", bounds),
  onWorkerLog: (callback: (line: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, line: string) => callback(line);
    ipcRenderer.on("worker:log", listener);
    return () => ipcRenderer.removeListener("worker:log", listener);
  },
  onWorkerExit: (callback: (code: number) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, code: number) => callback(code);
    ipcRenderer.on("worker:exit", listener);
    return () => ipcRenderer.removeListener("worker:exit", listener);
  },
});
