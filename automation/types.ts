import type { WebDriver } from "selenium-webdriver";

export type SiteId =
  | "traffup"
  | "ytmonster"
  | "ytbpals"
  | "like4like"
  | "collabpals"
  | "swapcool"
  | "anyweblink"
  | "viewtrader"
  | "netvisiteurs";

export type LogLevel = "info" | "warn" | "error";

export interface WorkerOptions {
  siteId: SiteId;
  headless: boolean;
  debugScreenshots: boolean;
  embedToken?: string;
  configPath: string;
  runtimeRoot: string;
}

export interface SiteConfig {
  chromeUserdataDirectory: string;
  chromeProfileName: string;
  youtubeEmail: string;
  youtubeChannelId: string;
  youtubeUseragent: string;
  githubToken: string;
  traffupEmail: string;
  traffupPassword: string;
  ytmonsterUsername: string;
  ytmonsterPassword: string;
  ytbpalsEmail: string;
  ytbpalsPassword: string;
  like4likeUsername: string;
  like4likePassword: string;
  swapcoolEmail: string;
  swapcoolPassword: string;
  anyweblinkEmail: string;
  anyweblinkPassword: string;
  viewtraderUsername: string;
  viewtraderPassword: string;
  viewtraderAdblock: boolean;
  netvisiteursEmail: string;
  netvisiteursPassword: string;
}

export interface AutomationContext {
  options: WorkerOptions;
  config: SiteConfig;
  signal: AbortSignal;
  log: (message: string, level?: LogLevel) => void;
  sleep: (milliseconds: number) => Promise<void>;
  setDriver: (driver: WebDriver | null) => void;
}

export type SiteRunner = (context: AutomationContext) => Promise<void>;
