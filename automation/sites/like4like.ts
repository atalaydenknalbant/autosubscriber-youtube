import { randomInt } from "node:crypto";
import { By, error as seleniumError, type WebDriver } from "selenium-webdriver";
import { createDriver } from "../driver.js";
import type { AutomationContext } from "../types.js";

const likeButtons = [
  "/html/body/div[6]/div/div[1]/div/div[2]/div[4]/div[1]/div[2]/div[1]/div/div[3]/div/div/a",
  "/html/body/div[6]/div/div[1]/div/div[2]/div[4]/div[1]/div[2]/div[2]/div/div[3]/div/div/a",
];
const confirmButtons = [
  "/html/body/div[6]/div/div[1]/div/div[2]/div[4]/div[1]/div[2]/div[1]/div/div[1]/a",
  "/html/body/div[6]/div/div[1]/div/div[2]/div[4]/div[1]/div[2]/div[2]/div/div[1]/a",
];
const activeLikeSelector =
  "#top-level-buttons-computed > ytd-toggle-button-renderer.style-scope.ytd-menu-renderer.force-icon-button.style-default-active";

async function pause(context: AutomationContext, min: number, max: number): Promise<void> {
  await context.sleep(randomInt(min, max + 1) * 1000);
}

export async function runLike4LikeTasks(
  context: AutomationContext,
  driver: WebDriver,
): Promise<void> {
  context.log("Loop Started");
  for (let iteration = 0; iteration < 500 && !context.signal.aborted; iteration += 1) {
    await pause(context, 3, 3);
    context.log("Flag1");
    const slot = iteration % 2;
    await pause(context, 3, 3);
    if (slot === 0) {
      context.log("Flag2");
      try {
        await (await driver.findElement(By.xpath(likeButtons[slot]))).click();
      } catch (error) {
        if (!(error instanceof seleniumError.NoSuchElementError)) throw error;
        await context.sleep(250);
      }
    } else {
      await (await driver.findElement(By.xpath(likeButtons[slot]))).click();
    }
    while (!context.signal.aborted && (await driver.getAllWindowHandles()).length === 1) {
      await pause(context, 1, 3);
      context.log("Flag3");
    }
    if (context.signal.aborted) return;
    await pause(context, 3, 3);
    await driver.switchTo().window((await driver.getAllWindowHandles())[1]);
    context.log("Flag4");
    try {
      await pause(context, 3, 3);
      context.log("Flag5");
      if ((await driver.findElements(By.xpath("//*[@id='container']/h1/yt-formatted-string"))).length) {
        if ((await driver.findElements(By.css(activeLikeSelector))).length) {
          await context.sleep(250);
        } else {
          await pause(context, 3, 3);
          const button = (await driver.findElements(By.className("YtLikeButtonViewModelHost")))[0];
          if (button) {
            await driver.actions().move({ origin: button }).click().perform();
            context.log("Liked the Video");
          } else {
            context.log("Couldn't find like button");
          }
        }
        await pause(context, 1, 3);
      } else {
        await context.sleep(250);
      }
    } catch (error) {
      if (!(error instanceof seleniumError.TimeoutError)) throw error;
      await context.sleep(250);
    }
    await pause(context, 1, 3);
    await driver.close();
    await pause(context, 6, 8);
    await driver.switchTo().window((await driver.getAllWindowHandles())[0]);
    context.log("Flag6");
    await (await driver.findElement(By.xpath(confirmButtons[slot]))).click();
    await context.sleep(8000);
  }
}

export async function runLike4Like(context: AutomationContext): Promise<void> {
  const driver = await createDriver(context);
  try {
    await driver.manage().setTimeouts({ implicit: 12_000 });
    await pause(context, 1, 3);
    await driver.get("https://www.like4like.org/login/");
    await (await driver.findElement(By.id("username"))).sendKeys(context.config.like4likeUsername);
    await (await driver.findElement(By.id("password"))).sendKeys(context.config.like4likePassword);
    await (await driver.findElement(By.xpath(
      "/html/body/div[6]/form/fieldset/table/tbody/tr[8]/td/span",
    ))).click();
    await pause(context, 1, 3);
    await driver.get("https://www.like4like.org/user/earn-youtube.php");
    await runLike4LikeTasks(context, driver);
  } finally {
    await driver.quit().catch(() => undefined);
    context.setDriver(null);
  }
}
