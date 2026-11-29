import type { WebDriver } from "selenium-webdriver";
import { selectYouTubeQuality } from "./youtube-quality.js";
import type { AutomationContext } from "./types.js";

export async function setViewtraderQuality(context: AutomationContext, driver: WebDriver, videoId: string,
  maximumHeight = 240): Promise<number | null> {
  if (context.options.siteId !== "viewtrader" || typeof driver.findElements !== "function") return null;
  const result = await selectYouTubeQuality(driver, { height: Math.min(144, maximumHeight),
    fallbackHeight: maximumHeight > 144 ? maximumHeight : undefined, allowLower: true, videoId,
    signal: context.signal, sleep: context.sleep });
  return result.height;
}
