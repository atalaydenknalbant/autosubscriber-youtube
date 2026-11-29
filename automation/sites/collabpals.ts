import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { By, error as seleniumError, type WebDriver, type WebElement } from "selenium-webdriver";
import { readCollabPalsState, type CollabPalsState } from "../collabpals-state.js";
import { prepareChromeProfileLogin } from "../chrome-profile.js";
import { createDriver } from "../driver.js";
import { clickElement, firstDisplayed, throwIfCancelled, waitForNewWindow } from "../runtime.js";
import type { AutomationContext } from "../types.js";
import { keepYouTubePlaying } from "../youtube.js";

export const collabPalsWatchUrl = "https://www.collabpals.com/community/watch";

export class CollabPalsLoginRequiredError extends Error {
  constructor(headless: boolean) {
    super(headless
      ? "Google sign in is required. Disable Headless so the app can open normal Chrome with the configured profile"
      : "Google sign in must finish in normal Chrome using the configured profile, not in the automated browser");
    this.name = "CollabPalsLoginRequiredError";
  }
}

export function configuredGoogleEmail(context: AutomationContext): string {
  const email = context.config.youtubeEmail.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("Set youtube_email in config.ini to the Google account CollabPals should use");
  }
  return email;
}

async function visibleId(driver: WebDriver, id: string): Promise<WebElement | null> {
  return firstDisplayed(await driver.findElements(By.id(id)));
}

export async function findGoogleAccount(driver: WebDriver, email: string): Promise<WebElement | null> {
  return driver.executeScript<WebElement | null>(String.raw`
    const email = arguments[0];
    const nodes = document.querySelectorAll('[data-identifier], [data-email], [role="link"], [role="button"], a, button');
    return Array.from(nodes).find((node) => {
      if (!node.getClientRects().length) return false;
      const identifier = node.getAttribute('data-identifier') || node.getAttribute('data-email');
      if (identifier?.trim().toLowerCase() === email) return true;
      const addresses = (node.innerText || node.textContent || '').match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/ig) || [];
      return addresses.length === 1 && addresses[0].toLowerCase() === email;
    }) || null;
  `, email);
}

export async function loginCollabPals(context: AutomationContext, driver: WebDriver): Promise<void> {
  const email = configuredGoogleEmail(context);
  let selectedAccount = false;
  let providerOpened = false;

  for (let poll = 0; poll < 300; poll += 1) {
    throwIfCancelled(context.signal);
    const url = new URL(await driver.getCurrentUrl());
    if (url.hostname === "www.collabpals.com" || url.hostname === "collabpals.com") {
      if (url.pathname === "/community/watch") {
        const state = await readCollabPalsState(driver);
        if (state.kind !== "pending" || await visibleId(driver, "member-user-trigger")) {
          context.log("[CollabPals] Logged in using the configured Chrome profile");
          return;
        }
      } else if (url.pathname === "/dashboard") {
        await driver.get(collabPalsWatchUrl);
        continue;
      } else if (!providerOpened) {
        const provider = await visibleId(driver, "auth-consent-continue") ??
          await firstDisplayed(await driver.findElements(By.css('a[href="/oauth/google"]')));
        if (provider) {
          await clickElement(driver, provider);
          providerOpened = true;
          continue;
        }
      }
    } else if (url.hostname === "accounts.google.com") {
      if (/\/rejected(?:\/|$)|\/identifier(?:\/|$)|\/challenge(?:\/|$)/i.test(url.pathname)) {
        throw new CollabPalsLoginRequiredError(context.options.headless);
      }
      if (!selectedAccount && /accountchooser/i.test(url.pathname)) {
        const account = await findGoogleAccount(driver, email);
        if (account) {
          await clickElement(driver, account);
          selectedAccount = true;
          context.log("[CollabPals] Selected the Google account from youtube_email");
          continue;
        }
        throw new CollabPalsLoginRequiredError(context.options.headless);
      }
      if (poll >= 5) {
        throw new CollabPalsLoginRequiredError(context.options.headless);
      }
    }
    await context.sleep(1000);
  }
  throw new Error("Google sign in did not finish within 5 minutes. Sign in using the configured Chrome profile and restart CollabPals");
}

export async function startAuthenticatedCollabPals(
  context: AutomationContext,
  driverFactory: (context: AutomationContext) => Promise<WebDriver> = (context) => createDriver(context, { autoplay: true }),
  prepareLogin: (context: AutomationContext, url: string) => Promise<void> = prepareChromeProfileLogin,
): Promise<WebDriver> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    throwIfCancelled(context.signal);
    const driver = await driverFactory(context);
    try {
      await driver.manage().setTimeouts({ implicit: 0, pageLoad: 60_000, script: 10_000 });
      await driver.get(collabPalsWatchUrl);
      await loginCollabPals(context, driver);
      return driver;
    } catch (error) {
      await captureFailure(context, driver);
      await driver.quit().catch(() => undefined);
      context.setDriver(null);
      if (!(error instanceof CollabPalsLoginRequiredError) || context.options.headless || attempt > 0) throw error;
      context.log(`[CollabPals] ${error.message}`, "warn");
      await context.sleep(500);
      await prepareLogin(context, collabPalsWatchUrl);
    }
  }
  throw new Error("CollabPals authentication did not finish");
}

export async function waitForCollabPalsTask(
  context: AutomationContext,
  driver: WebDriver,
  allowEarned = true,
): Promise<CollabPalsState> {
  for (let poll = 0; poll < 60; poll += 1) {
    throwIfCancelled(context.signal);
    const state = await readCollabPalsState(driver);
    if (state.kind === "ready" || state.kind === "empty" || state.kind === "daily_complete" || (allowEarned && state.kind === "earned")) return state;
    await context.sleep(500);
  }
  throw new Error("CollabPals did not provide a video or credit confirmation. The page was not treated as an empty queue");
}

export async function watchCollabPalsTask(
  context: AutomationContext,
  driver: WebDriver,
  mainHandle: string,
  videoHandle: string,
  seconds: number,
): Promise<Extract<CollabPalsState, { kind: "earned" | "daily_complete" }> | null> {
  let remainingSeconds = seconds;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await driver.switchTo().window(videoHandle);
    let onYouTube = false;
    for (let poll = 0; poll < 20; poll += 1) {
      throwIfCancelled(context.signal);
      const url = new URL(await driver.getCurrentUrl());
      onYouTube = url.hostname === "youtube.com" || url.hostname.endsWith(".youtube.com") || url.hostname === "youtu.be";
      if (onYouTube) break;
      await context.sleep(500);
    }
    if (!onYouTube) throw new Error("The CollabPals video window did not navigate to YouTube");
    await keepYouTubePlaying(context, driver, remainingSeconds);
    await driver.switchTo().window(mainHandle);
    let paused: Extract<CollabPalsState, { kind: "watching" }> | null = null;
    for (let poll = 0; poll < 40; poll += 1) {
      throwIfCancelled(context.signal);
      const state = await readCollabPalsState(driver);
      if (state.kind === "earned" || state.kind === "daily_complete") return state;
      if (state.kind === "watching" && state.remainingSeconds > 0 && poll >= 4) {
        paused = state;
        break;
      }
      await context.sleep(500);
    }
    if (!paused) return null;
    remainingSeconds = paused.remainingSeconds;
    context.log(`[CollabPals][Watch] The site still requires ${remainingSeconds} seconds. Returning to the same video`, "warn");
  }
  return null;
}

async function closeVideo(driver: WebDriver, mainHandle: string, videoHandle: string): Promise<void> {
  if ((await driver.getAllWindowHandles()).includes(videoHandle)) {
    await driver.switchTo().window(videoHandle);
    await driver.close();
  }
  await driver.switchTo().window(mainHandle);
}

export async function advanceVideo(context: AutomationContext, driver: WebDriver, id: string): Promise<CollabPalsState> {
  const current = await readCollabPalsState(driver);
  if (current.kind === "daily_complete") return current;
  const next = await visibleId(driver, id);
  if (!next || !(await next.isEnabled())) throw new Error("CollabPals did not enable the next video control");
  await clickElement(driver, next);
  // The site may insert its optional subscription reminder before loading a task.
  if (id !== "cw-sub-nudge-next") {
    for (let poll = 0; poll < 10; poll += 1) {
      const state = await readCollabPalsState(driver);
      if (state.kind === "ready" || state.kind === "empty" || state.kind === "daily_complete") return state;
      const skipReminder = await visibleId(driver, "cw-sub-nudge-next");
      if (skipReminder && await skipReminder.isEnabled()) {
        await clickElement(driver, skipReminder);
        break;
      }
      await context.sleep(300);
    }
  }
  return waitForCollabPalsTask(context, driver, false);
}

function logDailyCompletion(context: AutomationContext, state: Extract<CollabPalsState, { kind: "daily_complete" }>): void {
  const countdown = state.resetCountdown ? ` Next session starts in ${state.resetCountdown}.` : "";
  const resetTime = state.resetTime ? ` Resets daily at ${state.resetTime} your local time.` : "";
  context.log(`[CollabPals][Watch] Daily goal achieved. Finished for today.${countdown}${resetTime}`);
}

async function captureFailure(context: AutomationContext, driver: WebDriver): Promise<void> {
  if (!context.options.debugScreenshots || context.signal.aborted) return;
  try {
    const directory = join(context.options.runtimeRoot, "debug_screenshots");
    await mkdir(directory, { recursive: true });
    const path = join(directory, `collabpals-failure-${Date.now()}.png`);
    await writeFile(path, Buffer.from(await driver.takeScreenshot(), "base64"));
    context.log(`[CollabPals] Saved failure screenshot: ${path}`);
  } catch (error) {
    context.log(`[CollabPals] Could not save failure screenshot: ${String(error)}`, "warn");
  }
}

export async function runCollabPals(
  context: AutomationContext,
  startDriver: (context: AutomationContext) => Promise<WebDriver> = startAuthenticatedCollabPals,
): Promise<void> {
  configuredGoogleEmail(context);
  const driver = await startDriver(context);
  try {
    const mainHandle = await driver.getWindowHandle();
    while (!context.signal.aborted) {
      const state = await waitForCollabPalsTask(context, driver);
      if (state.kind === "daily_complete") {
        logDailyCompletion(context, state);
        return;
      }
      if (state.kind === "empty") {
        context.log("[CollabPals][Watch] No videos currently available");
        return;
      }
      if (state.kind === "earned") {
        if (!state.nextId) throw new Error("CollabPals confirmed credits but did not provide a next video control");
        const next = await advanceVideo(context, driver, state.nextId);
        if (next.kind === "daily_complete") {
          logDailyCompletion(context, next);
          return;
        }
        continue;
      }
      if (state.kind !== "ready") continue;
      const handles = new Set(await driver.getAllWindowHandles());
      const launch = await visibleId(driver, "cw-launch-btn");
      if (!launch) continue;
      try {
        await clickElement(driver, launch);
      } catch (error) {
        if (error instanceof seleniumError.StaleElementReferenceError) continue;
        throw error;
      }
      const videoHandle = await waitForNewWindow(driver, handles, 10_000);
      if (!videoHandle) throw new Error("CollabPals did not open its YouTube video. Allow popups for CollabPals in Chrome");
      context.log(`[CollabPals][Watch] Watching the assigned ${state.seconds} second task`);
      const earned = await watchCollabPalsTask(context, driver, mainHandle, videoHandle, state.seconds);
      if (!earned) {
        throw new Error("CollabPals did not confirm credits after viewing. Stopping instead of marking the task completed");
      }
      if (earned.kind === "daily_complete") {
        await closeVideo(driver, mainHandle, videoHandle);
        logDailyCompletion(context, earned);
        return;
      }
      context.log(`[CollabPals][Watch] The site confirmed ${earned.credits} credits`);
      await closeVideo(driver, mainHandle, videoHandle);
      const afterVideo = await readCollabPalsState(driver);
      if (afterVideo.kind === "daily_complete") {
        logDailyCompletion(context, afterVideo);
        return;
      }
      if (!earned.nextId) throw new Error("CollabPals did not provide a next video control");
      const next = await advanceVideo(context, driver, earned.nextId);
      if (next.kind === "daily_complete") {
        logDailyCompletion(context, next);
        return;
      }
    }
  } catch (error) {
    await captureFailure(context, driver);
    throw error;
  } finally {
    await driver.quit().catch(() => undefined);
    context.setDriver(null);
  }
}
