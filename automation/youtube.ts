import { By, until, type WebDriver } from "selenium-webdriver";
import { selectYouTubeQuality } from "./youtube-quality.js";
import { throwIfCancelled } from "./runtime.js";
import type { AutomationContext } from "./types.js";

export async function keepYouTubePlaying(
  context: AutomationContext,
  driver: WebDriver,
  requiredSeconds: number,
): Promise<void> {
  if (!Number.isFinite(requiredSeconds) || requiredSeconds <= 0) {
    throw new Error("The website did not provide a safe viewing duration");
  }
  const deadline = Date.now() + requiredSeconds * 1000 + 1500;
  context.log(`Keeping YouTube selected for ${requiredSeconds + 1.5} seconds`);
  while (Date.now() < deadline) {
    await driver
      .executeScript(`
        const video = document.querySelector('video');
        if (video && video.paused && !video.ended) video.play().catch(() => {});
      `)
      .catch(() => undefined);
    await context.sleep(Math.min(10_000, Math.max(1, deadline - Date.now())));
  }
}

export async function lowerYouTubeResolution(
  driver: WebDriver,
  resolution = 144,
  website = "",
  context?: AutomationContext,
): Promise<boolean> {
  try {
    if (context) throwIfCancelled(context.signal);
    if (website !== "traffup") {
      try {
        const skip = await driver.wait(
          until.elementLocated(By.xpath("//div[contains(text(),'Skip')]")),
          7000,
        );
        await driver.wait(until.elementIsVisible(skip), 3000);
        if (context) throwIfCancelled(context.signal);
        await skip.click();
      } catch {
        // The ad skip control is optional.
      }
    }
    const result = await selectYouTubeQuality(driver, { height: resolution, signal: context?.signal, sleep: context?.sleep });
    return result.height === resolution;
  } catch {
    if (context) throwIfCancelled(context.signal);
    return false;
  }
}

export async function clickYouTubeLike(driver: WebDriver): Promise<boolean> {
  const selectors = [
    "like-button-view-model button",
    "ytd-menu-renderer like-button-view-model button",
    "button[aria-label*='like this video']",
  ];
  for (const selector of selectors) {
    const buttons = await driver.findElements(By.css(selector));
    for (const button of buttons) {
      try {
        if (!(await button.isDisplayed())) continue;
        const pressed = await button.getAttribute("aria-pressed");
        if (pressed !== "true") await driver.executeScript("arguments[0].click();", button);
        return true;
      } catch {
        continue;
      }
    }
  }
  return false;
}

export async function clickYouTubeSubscribe(driver: WebDriver): Promise<boolean> {
  const selectors = [
    "ytd-subscribe-button-renderer button",
    "button[aria-label^='Subscribe']",
  ];
  for (const selector of selectors) {
    const buttons = await driver.findElements(By.css(selector));
    for (const button of buttons) {
      try {
        if (!(await button.isDisplayed())) continue;
        const text = (await button.getText()).trim().toLowerCase();
        if (text.includes("subscribed")) return true;
        await driver.executeScript("arguments[0].click();", button);
        return true;
      } catch {
        continue;
      }
    }
  }
  return false;
}
