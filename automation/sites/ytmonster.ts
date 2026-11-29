import { randomInt } from "node:crypto";
import { By, Key, error as seleniumError, type WebDriver } from "selenium-webdriver";
import { createDriver } from "../driver.js";
import type { AutomationContext } from "../types.js";
import { lowerYouTubeResolution } from "../youtube.js";

async function pause(context: AutomationContext, min: number, max: number): Promise<void> {
  await context.sleep(randomInt(min, max + 1) * 1000);
}

export async function openYtMonsterWindows(
  context: AutomationContext,
  driver: WebDriver,
): Promise<void> {
  for (let index = 0; index < 3; index += 1) {
    if (index === 0) await pause(context, 3, 5);
    else await driver.switchTo().newWindow("window");

    await driver.get("https://www.ytmonster.net/client");
    await driver.manage().window().setRect({ width: 1200, height: 900 });
    await pause(context, 3, 4);
    const start = await driver.findElement(By.id("startBtn"));
    await driver.actions().move({ origin: start }).click().perform();
    await pause(context, 4, 5);

    if (index === 0) {
      while (!context.signal.aborted) {
        const handles = await driver.getAllWindowHandles();
        if (handles[1]) {
          await driver.switchTo().window(handles[1]);
          break;
        }
        await driver.switchTo().window(handles[0]);
        await context.sleep(100);
      }
      if (context.signal.aborted) return;
      await lowerYouTubeResolution(driver, 144, "ytmonster", context);
    }
    if (index !== 2) {
      const handles = await driver.getAllWindowHandles();
      await driver.switchTo().window(handles[2 * index]);
    }
    await pause(context, 3, 3);
  }
}

export async function runYtMonster(context: AutomationContext): Promise<void> {
  const driver = await createDriver(context);
  try {
    await driver.manage().setTimeouts({ implicit: 6000 });
    await pause(context, 1, 3);
    await driver.get("https://www.ytmonster.net/login");
    await (await driver.findElement(By.id("inputUsername"))).sendKeys(context.config.ytmonsterUsername);
    await (await driver.findElement(By.id("inputPassword"))).sendKeys(context.config.ytmonsterPassword);
    await (await driver.findElement(By.css("#formLogin > button"))).sendKeys(Key.ENTER);
    await driver.get("https://www.ytmonster.net/exchange/views");
    try {
      await driver.executeScript("document.querySelector('#endAll').click()");
    } catch (error) {
      if (!(error instanceof seleniumError.NoSuchElementError) &&
        !(error instanceof seleniumError.JavascriptError)) throw error;
      await context.sleep(250);
    }
    await pause(context, 1, 3);
    await openYtMonsterWindows(context, driver);
    const endTime = Date.now() + 12 * 60 * 60 * 1000;
    while (!context.signal.aborted && Date.now() < endTime) {
      await context.sleep(60_000);
    }
  } finally {
    await driver.quit().catch(() => undefined);
    context.setDriver(null);
  }
}
