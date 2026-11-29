import { randomInt } from "node:crypto";
import { By, Key, error as seleniumError, type WebDriver, type WebElement } from "selenium-webdriver";
import { createDriver } from "../driver.js";
import type { AutomationContext } from "../types.js";

const subscribeSelector =
  "#ytbpals-channels > div > div > div > div.col-sm-4.text-center > button.subscribe.yt-btn.ytb-subscribe";
const skipSelector =
  "#ytbpals-channels > div > div > div > div.col-sm-4.text-center > button.skip.yt-btn.ytb-subscribe.ytb-skip";
const channelSelector = "#ytbpals-channels > div > div > div > div.col-sm-8 > h4 > a";
const plansSelector =
  "#inactive-plans > div.panel-heading > div.panel-options > a:nth-child(2)";
const subscribedSelector =
  "#notification-preference-button > ytd-subscription-notification-toggle-button-renderer-next > yt-button-shape > button > div.yt-spec-button-shape-next__button-text-content > span";

async function pause(context: AutomationContext, min: number, max: number): Promise<void> {
  await context.sleep(randomInt(min, max + 1) * 1000);
}

async function moveClick(driver: WebDriver, element: WebElement): Promise<void> {
  await driver.actions().move({ origin: element }).click().perform();
}

async function activateFreePlan(context: AutomationContext, driver: WebDriver): Promise<void> {
  context.log("All channels were subscribed, activating free plan");
  await (await driver.findElement(By.css(
    "body > div.page-container.horizontal-menu > header > div > ul.navbar-nav > li:nth-child(4) > a",
  ))).sendKeys(Key.ENTER);
  for (let count = 0; count < 2; count += 1) {
    await pause(context, 1, 3);
    await (await driver.findElement(By.css(plansSelector))).sendKeys(Key.ENTER);
  }
  await pause(context, 1, 3);
  try {
    await (await driver.findElement(By.css(
      "#inactive-plans > div.panel-body.with-table > table > tbody > tr > td:nth-child(8) > button",
    ))).sendKeys(Key.ENTER);
    await pause(context, 1, 3);
    const button = await driver.findElement(By.id("start-now"));
    await driver.actions().move({ origin: button }).click(button).perform();
    context.log("Started plan successfully");
  } catch (error) {
    if (!(error instanceof seleniumError.TimeoutError) &&
      !(error instanceof seleniumError.ElementNotInteractableError) &&
      !(error instanceof seleniumError.ElementClickInterceptedError)) throw error;
    context.log("Couldn't Press Activate Button, Closing Driver");
  }
}

async function subscribeOnYouTube(context: AutomationContext, driver: WebDriver): Promise<void> {
  await driver.executeScript("window.scrollTo(0, 600);");
  await pause(context, 1, 3);
  await driver.switchTo().defaultContent();
  await pause(context, 1, 3);
  let missingButtons = 0;
  try {
    if (await (await driver.findElement(By.css(subscribedSelector))).getText() === "Subscribed") {
      await moveClick(driver, await driver.findElement(By.id("subscribe-button-shape")));
      await pause(context, 3, 3);
      await moveClick(driver, await driver.findElement(By.css(
        "#items > ytd-menu-service-item-renderer:nth-child(4)",
      )));
      await pause(context, 3, 3);
      await moveClick(driver, await driver.findElement(By.css(
        "#confirm-button > yt-button-shape > button",
      )));
    }
  } catch (error) {
    if (!(error instanceof seleniumError.NoSuchElementError)) throw error;
  }
  for (let index = 0; index < 3; index += 1) {
    try {
      const button = (await driver.findElements(By.id("subscribe-button-shape")))[index];
      if (!button) {
        missingButtons += 1;
        continue;
      }
      await moveClick(driver, button);
    } catch (error) {
      if (!(error instanceof seleniumError.NoSuchElementError) &&
        !(error instanceof seleniumError.ElementNotInteractableError) &&
        !(error instanceof seleniumError.ElementClickInterceptedError)) throw error;
      missingButtons += 1;
    }
  }
  if (missingButtons > 2) context.log("Couldn't find sub button in: ytbpals");
}

export async function runYtbpalsSession(
  context: AutomationContext,
  driver: WebDriver,
): Promise<"done" | "restart"> {
  await driver.manage().setTimeouts({ implicit: 7000 });
  await driver.get("https://ytbpals.com/");
  await (await driver.findElement(By.css("#main_menu > ul > li:nth-child(6) > a"))).sendKeys(Key.ENTER);
  try {
    await (await driver.findElement(By.id("email"))).sendKeys(context.config.ytbpalsEmail);
    await (await driver.findElement(By.id("password"))).sendKeys(context.config.ytbpalsPassword);
    await (await driver.findElement(By.css(
      "#form_login > div:nth-child(3) > button",
    ))).sendKeys(Key.ENTER);
  } catch (error) {
    if (!(error instanceof seleniumError.NoSuchElementError)) throw error;
  }
  await (await driver.findElement(By.css(
    "body > div.page-container.horizontal-menu > header > div > ul.navbar-nav > li:nth-child(5) > a",
  ))).sendKeys(Key.ENTER);

  let remainingRepeated = 0;
  let lastRemaining = "";
  let lastChannel = "";
  for (let iteration = 0; iteration < 10_000 && !context.signal.aborted; iteration += 1) {
    context.log("Loop Started");
    const main = (await driver.getAllWindowHandles())[0];
    await driver.switchTo().window(main);
    await driver.switchTo().defaultContent();
    await pause(context, 6, 7);
    try {
      const channel = await (await driver.findElement(By.css(channelSelector))).getText();
      if (lastChannel === channel) {
        context.log("same channel 2 times, skipping channel");
        await (await driver.findElement(By.css(skipSelector))).sendKeys(Key.ENTER);
        while (!context.signal.aborted &&
          lastChannel === await (await driver.findElement(By.css(channelSelector))).getText()) {
          await pause(context, 2, 3);
        }
        continue;
      }
      lastChannel = channel;
      context.log(channel);
    } catch (error) {
      if (!(error instanceof seleniumError.NoSuchElementError)) throw error;
    }

    try {
      await (await driver.findElement(By.css(subscribeSelector))).sendKeys(Key.ENTER);
      const balance = await (await driver.findElement(By.id("ytbbal"))).getText();
      context.log("Remaining Videos:" + balance);
      if (balance === lastRemaining) {
        remainingRepeated += 1;
        if (remainingRepeated > 3) {
          context.log("same remaining videos 4 times, resetting to begin function");
          return "restart";
        }
      } else {
        lastRemaining = balance;
        remainingRepeated = 0;
      }
    } catch (error) {
      if (!(error instanceof seleniumError.NoSuchElementError)) throw error;
      await activateFreePlan(context, driver);
      return "done";
    }

    await pause(context, 1, 3);
    const child = (await driver.getAllWindowHandles())[1];
    await driver.switchTo().window(child);
    if ((await driver.findElements(By.xpath("//*[@id='container']/h1/yt-formatted-string"))).length) {
      await subscribeOnYouTube(context, driver);
      await driver.switchTo().window(main);
      await driver.switchTo().defaultContent();
      context.log("Subbed to Channel");
      try {
        await pause(context, 1, 3);
        await (await driver.findElement(By.id("ytbconfirm"))).click();
        context.log("confirm button was clicked");
      } catch (error) {
        if (!(error instanceof seleniumError.NoSuchElementError)) throw error;
        await pause(context, 1, 3);
        const childToClose = (await driver.getAllWindowHandles())[1];
        await driver.switchTo().window(childToClose);
        await driver.close();
        await driver.switchTo().window(main);
        context.log("couldn't find confirm button");
      }
    }
  }
  return "done";
}

export async function runYtbpals(context: AutomationContext): Promise<void> {
  while (!context.signal.aborted) {
    const driver = await createDriver(context);
    let result: "done" | "restart";
    try {
      result = await runYtbpalsSession(context, driver);
    } finally {
      await driver.quit().catch(() => undefined);
      context.setDriver(null);
    }
    if (result !== "restart") return;
  }
}
