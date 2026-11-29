import { By, error as seleniumError, until, type WebDriver, type WebElement } from "selenium-webdriver";
import { createDriver } from "../driver.js";
import { firstDisplayed, randomDelay } from "../runtime.js";
import type { AutomationContext } from "../types.js";
import { classifyImage, readCaptchaDigits } from "../vision.js";
import { lowerYouTubeResolution } from "../youtube.js";

const websitesUrl = "https://traffup.net/websites/";
const watchUrl = "https://traffup.net/youtube/?type=posts&mode=watchtime";
const collectSelector = "#iframe1_points > table > tbody > tr > td:nth-child(2) > a > img";
const playerErrorSelector =
  "#movie_player > div.ytp-error > div.ytp-error-content > div.ytp-error-content-wrap > div.ytp-error-content-wrap-reason > span";

async function pause(context: AutomationContext, minSeconds: number, maxSeconds: number): Promise<void> {
  await context.sleep(randomDelay(minSeconds, maxSeconds));
}

async function moveClick(driver: WebDriver, element: WebElement): Promise<void> {
  await driver.actions().move({ origin: element }).click().perform();
}

async function first(driver: WebDriver, locator: ReturnType<typeof By.css>): Promise<WebElement> {
  const element = (await driver.findElements(locator))[0];
  if (!element) throw new seleniumError.NoSuchElementError(`Missing Traffup control: ${locator.value}`);
  return element;
}

async function acceptAlert(driver: WebDriver, timeout: number): Promise<void> {
  try {
    await (await driver.wait(until.alertIsPresent(), timeout)).accept();
  } catch (error) {
    if (!(error instanceof seleniumError.TimeoutError)) throw error;
  }
}

export async function predictImage(
  context: AutomationContext,
  driver: WebDriver,
  way: "Youtube Watch" | "Website Visit",
): Promise<void> {
  const container = way === "Youtube Watch" ? "#msg_area" : "#iframe1_msg";
  const imageSelector = `${container} > div > div.res_cb2 > div > img`;
  await acceptAlert(driver, 5_000);
  try {
    await driver.wait(async () => {
      const image = await firstDisplayed(await driver.findElements(By.css(imageSelector)));
      return image || false;
    }, 47_000);
  } catch (error) {
    if (error instanceof seleniumError.TimeoutError) return;
    throw error;
  }
  await acceptAlert(driver, 5_000);
  await pause(context, 2, 3);
  const image = await driver.findElement(By.css(imageSelector));
  const choices = await Promise.all(
    [1, 2, 3].map((index) =>
      driver.findElement(By.css(`${container} > div > div.res_cb3 > a:nth-child(${index})`)),
    ),
  );
  const labels = await Promise.all(choices.map((choice) => choice.getText()));
  const selected = await classifyImage(context, image, labels);
  await moveClick(driver, choices[selected]);
  await pause(context, 5, 7);
  const result = way === "Youtube Watch" ? "#box_close > a" : collectSelector;
  await moveClick(driver, await driver.findElement(By.css(result)));
}

async function login(context: AutomationContext, driver: WebDriver): Promise<void> {
  await driver.get("https://traffup.net/login/");
  await pause(context, 1, 3);
  if (!context.options.embedToken && !context.options.headless) {
    await driver.manage().window().maximize();
  }
  while (!context.signal.aborted) {
    await (await driver.findElement(By.id("email"))).sendKeys(context.config.traffupEmail);
    await pause(context, 1, 3);
    await (await driver.findElement(By.id("password"))).sendKeys(context.config.traffupPassword);
    await pause(context, 1, 3);
    const captcha = await driver.findElement(By.css("[alt='Code']"));
    const digits = await readCaptchaDigits(context, captcha);
    await (await driver.findElement(By.id("code"))).sendKeys(digits);
    await pause(context, 2, 3);
    await (await driver.findElement(By.className("frm_btn"))).click();
    await pause(context, 3, 4);
    if (await driver.getCurrentUrl() === websitesUrl) return;
  }
}

async function reportWebsite(
  context: AutomationContext,
  driver: WebDriver,
  index: number,
): Promise<void> {
  await driver.get(websitesUrl);
  await pause(context, 3, 4);
  await moveClick(driver, (await driver.findElements(By.className("ico_reporting")))[index]);
  await pause(context, 2, 3);
  await moveClick(driver, await driver.findElement(By.css("#rep_1 > td:nth-child(1) > input[type=radio]")));
  await pause(context, 1, 2);
  await moveClick(driver, await driver.findElement(By.className("btn_small")));
  await pause(context, 1, 2);
  await moveClick(driver, await first(driver, By.className("simplebtn")));
}

export async function watchLoop(context: AutomationContext, driver: WebDriver): Promise<void> {
  const endsAt = Date.now() + 14 * 60 * 60 * 1000;
  let way: "Youtube Watch" | "Website Visit" = "Youtube Watch";
  let skip = false;
  let index = 0;
  let resolutionLowered = false;
  context.log("Watch Loop Started");

  while (!context.signal.aborted) {
    try {
      await pause(context, 2, 3);
      const main = (await driver.getAllWindowHandles())[0];
      await driver.switchTo().window(main);
      await driver.switchTo().defaultContent();
      if (Date.now() > endsAt) {
        context.log("Time limit reached, ending watch loop.");
        return;
      }
      if ((await driver.findElements(By.xpath("//p[contains(text(),'Please try again')]"))).length) {
        context.log(`You have hit hourly limit for ${way}`);
        if (way === "Website Visit") return;
        way = "Website Visit";
        index = 0;
        await driver.get(websitesUrl);
        await pause(context, 3, 4);
        await driver.executeScript("window.scrollTo(0, 600)");
        continue;
      }

      if (way === "Website Visit") {
        if (index >= (await driver.findElements(By.className("open_iframe1"))).length) {
          try {
            if (await (await driver.findElement(By.css("#main > p"))).getText() ===
              "No records found. Please use a different search criteria.") {
              context.log("Finished visiting websites exiting...");
              return;
            }
          } catch (error) {
            if (!(error instanceof seleniumError.NoSuchElementError)) throw error;
          }
          index = 0;
          try {
            await moveClick(driver, await driver.findElement(By.css(collectSelector)));
          } catch (error) {
            if (!(error instanceof seleniumError.NoSuchElementError) &&
              !(error instanceof seleniumError.ElementNotInteractableError)) throw error;
          }
          await acceptAlert(driver, 10_000);
          const next = (await driver.findElements(By.className("simplebtn")))[0];
          if (next) {
            await moveClick(driver, next);
          } else {
            await reportWebsite(context, driver, 0);
            index = 0;
          }
          continue;
        }

        try {
          await moveClick(driver, (await driver.findElements(By.className("open_iframe1")))[index]);
        } catch {
          context.log("skipped website");
        }
        await pause(context, 5, 6);
        await acceptAlert(driver, 3_000);
        if (!(await driver.getCurrentUrl()).includes("traffup")) {
          await reportWebsite(context, driver, index);
          index += 1;
          continue;
        }
        index += 1;
        if (!(await driver.getCurrentUrl()).includes("traffup")) {
          await driver.get(websitesUrl);
          continue;
        }
        await predictImage(context, driver, way);
        continue;
      }

      if (skip) {
        await moveClick(driver, await first(driver, By.className("skipbtn")));
        skip = false;
        await moveClick(driver, await first(driver, By.className("simplebtn")));
      }
      await pause(context, 3, 4);
      try {
        const message = await (await driver.findElement(By.css("#main > p"))).getText();
        if (message.includes("No records found.")) {
          context.log("Exhausted watchable YouTube videos");
          way = "Website Visit";
          index = 0;
          await driver.get(websitesUrl);
          continue;
        }
      } catch (error) {
        if (!(error instanceof seleniumError.NoSuchElementError)) throw error;
      }
      if ((await driver.findElements(By.xpath("//p[contains(text(),'Please try again')]"))).length) {
        context.log("You have hit hourly limit for Youtube Watch");
        way = "Website Visit";
        index = 0;
        await driver.get(websitesUrl);
        continue;
      }
      const action = (await driver.findElements(By.className("new_act_btn")))[0];
      if (!action) {
        context.log("You have hit hourly limit for Youtube Watch");
        way = "Website Visit";
        index = 0;
        await driver.get(websitesUrl);
        await driver.executeScript("window.scrollTo(0, 600)");
        continue;
      }
      await moveClick(driver, action);
      await pause(context, 3, 4);
      const target = (await driver.getAllWindowHandles())[1];
      await driver.switchTo().window(target);
      try {
        const frame = await driver.findElement(By.css("iframe#player, iframe[name='player']"));
        await driver.switchTo().frame(frame);
      } catch (error) {
        if (!(error instanceof seleniumError.NoSuchElementError) &&
          !(error instanceof seleniumError.NoSuchFrameError)) throw error;
        skip = true;
        try {
          await (await driver.findElement(By.css("#msg_area > div:nth-child(3) > a"))).click();
        } catch (cancelError) {
          if (!(cancelError instanceof seleniumError.NoSuchElementError)) throw cancelError;
          await driver.close();
        }
        continue;
      }
      if (!resolutionLowered) {
        resolutionLowered = await lowerYouTubeResolution(driver, 240, "traffup", context);
      }
      if ((await driver.findElements(By.css(playerErrorSelector))).length) {
        await driver.switchTo().defaultContent();
        await (await driver.findElement(By.css("#msg_area > div:nth-child(3) > a"))).click();
        skip = true;
        continue;
      }
      await driver.switchTo().defaultContent();
      await driver.executeScript("window.scrollTo(0, 600);");
      await predictImage(context, driver, way);
    } catch (error) {
      if (context.signal.aborted) return;
      context.log(`[Traffup] ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`, "error");
      return;
    }
  }
}

export async function runTraffup(context: AutomationContext): Promise<void> {
  const driver = await createDriver(context, { forceDefaultView: true });
  try {
    await driver.manage().setTimeouts({ implicit: 10_000 });
    await login(context, driver);
    context.log("[Traffup] Logged in");
    await driver.get(watchUrl);
    await pause(context, 3, 4);
    await watchLoop(context, driver);
  } finally {
    await driver.quit().catch(() => undefined);
    context.setDriver(null);
  }
}
