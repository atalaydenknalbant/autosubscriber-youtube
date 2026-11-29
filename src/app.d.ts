import type { RuntimeInfo, SiteId, StartResult } from "$lib/types";

declare global {
  interface Window {
    autosubscriber?: {
      runtimeInfo: () => Promise<RuntimeInfo>;
      readConfig: () => Promise<string>;
      createDefaultConfig: () => Promise<string>;
      saveConfig: (contents: string) => Promise<void>;
      startSite: (siteId: SiteId, headless: boolean, debugScreenshots: boolean) => Promise<StartResult>;
      stopSite: () => Promise<boolean>;
      setBrowserBounds: (bounds: { x: number; y: number; width: number; height: number } | null) => Promise<void>;
      onWorkerLog: (callback: (line: string) => void) => () => void;
      onWorkerExit: (callback: (code: number) => void) => () => void;
    };
  }
}

export {};
