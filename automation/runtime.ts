import { randomInt } from "node:crypto";
import type { Locator, WebDriver, WebElement } from "selenium-webdriver";
import { until } from "selenium-webdriver";

export class CancelledError extends Error {
  constructor() {
    super("Automation stopped");
    this.name = "CancelledError";
  }
}

export function throwIfCancelled(signal: AbortSignal): void {
  if (signal.aborted) throw new CancelledError();
}

export function sleep(signal: AbortSignal, milliseconds: number): Promise<void> {
  throwIfCancelled(signal);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, milliseconds);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new CancelledError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export function randomDelay(minSeconds: number, maxSeconds: number): number {
  return randomInt(minSeconds * 1000, maxSeconds * 1000 + 1);
}

export async function firstDisplayed(elements: WebElement[]): Promise<WebElement | null> {
  for (const element of elements) {
    try {
      if (await element.isDisplayed()) return element;
    } catch {
      continue;
    }
  }
  return null;
}

export async function safeText(element: WebElement | null): Promise<string> {
  if (!element) return "";
  try {
    return (await element.getText()).trim();
  } catch {
    return "";
  }
}

export async function clickElement(driver: WebDriver, element: WebElement): Promise<void> {
  try {
    await driver.executeScript(
      "arguments[0].scrollIntoView({block:'center', inline:'center'});",
      element,
    );
    await element.click();
  } catch {
    await driver.executeScript("arguments[0].click();", element);
  }
}

export async function waitForNewWindow(
  driver: WebDriver,
  previousHandles: Set<string>,
  timeout = 10_000,
): Promise<string | null> {
  try {
    await driver.wait(async () => {
      const handles = await driver.getAllWindowHandles();
      return handles.some((handle) => !previousHandles.has(handle));
    }, timeout);
    const handles = await driver.getAllWindowHandles();
    return handles.find((handle) => !previousHandles.has(handle)) ?? null;
  } catch {
    return null;
  }
}

export async function closeChildWindows(driver: WebDriver, mainHandle: string): Promise<void> {
  const handles = await driver.getAllWindowHandles().catch(() => [] as string[]);
  for (const handle of handles) {
    if (handle === mainHandle) continue;
    try {
      await driver.switchTo().window(handle);
      await driver.close();
    } catch {
      continue;
    }
  }
  await driver.switchTo().window(mainHandle);
  await driver.switchTo().defaultContent();
}

export async function waitLocated(
  driver: WebDriver,
  locator: Locator,
  timeout = 15_000,
): Promise<WebElement> {
  const element = await driver.wait(until.elementLocated(locator), timeout);
  await driver.wait(until.elementIsVisible(element), timeout);
  return element;
}
