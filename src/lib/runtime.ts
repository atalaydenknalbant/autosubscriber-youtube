import { defaultConfig } from "./config";
import { version } from "../../package.json";
import type { RuntimeInfo, SiteId, StartResult } from "./types";

const browserStorageKey = "autosubscriber.config";

function desktopRuntime() {
  return typeof window !== "undefined" ? window.autosubscriber : undefined;
}

export async function getRuntimeInfo(): Promise<RuntimeInfo> {
  if (desktopRuntime()) return desktopRuntime()!.runtimeInfo();
  return {
    version,
    configPath: "Browser preview storage",
    configExists: localStorage.getItem(browserStorageKey) !== null,
  };
}

export async function readConfig(): Promise<string> {
  if (desktopRuntime()) return desktopRuntime()!.readConfig();
  return localStorage.getItem(browserStorageKey) ?? defaultConfig;
}

export async function createDefaultConfig(): Promise<string> {
  if (desktopRuntime()) return desktopRuntime()!.createDefaultConfig();
  localStorage.setItem(browserStorageKey, defaultConfig);
  return defaultConfig;
}

export async function saveConfig(contents: string): Promise<void> {
  if (desktopRuntime()) {
    await desktopRuntime()!.saveConfig(contents);
    return;
  }
  localStorage.setItem(browserStorageKey, contents);
}

export async function startSite(
  siteId: SiteId,
  headless: boolean,
  debugScreenshots: boolean,
): Promise<StartResult> {
  if (desktopRuntime()) return desktopRuntime()!.startSite(siteId, headless, debugScreenshots);
  return {
    accepted: false,
    message: `${siteId} requires the native desktop runtime`,
  };
}

export async function stopSite(): Promise<boolean> {
  if (desktopRuntime()) return desktopRuntime()!.stopSite();
  return false;
}

export function setBrowserBounds(bounds: { x: number; y: number; width: number; height: number } | null): void {
  void desktopRuntime()?.setBrowserBounds(bounds);
}

export function onWorkerLog(callback: (line: string) => void): () => void {
  return desktopRuntime()?.onWorkerLog(callback) ?? (() => undefined);
}

export function onWorkerExit(callback: (code: number) => void): () => void {
  return desktopRuntime()?.onWorkerExit(callback) ?? (() => undefined);
}
