import type { SiteId } from "./types.js";

// Viewtrader must release its native player before Chrome is closed.
export function needsNativePlayerStop(siteId: SiteId): boolean {
  return siteId === "viewtrader";
}

export function workerStopTimeout(siteId: SiteId): number {
  return needsNativePlayerStop(siteId) ? 30_000 : 8000;
}
