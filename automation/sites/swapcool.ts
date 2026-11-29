import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { By, error as seleniumError, type WebDriver } from "selenium-webdriver";
import { createDriver } from "../driver.js";
import { clickElement, closeChildWindows, throwIfCancelled, waitForNewWindow } from "../runtime.js";
import { observeSwapcoolTiming, readSwapcoolState, swapcoolCategories, validSwapcoolTarget, type SwapcoolCategory, type SwapcoolState, type SwapcoolTask } from "../swapcool-state.js";
import type { AutomationContext } from "../types.js";

async function diagnose(context: AutomationContext, driver: WebDriver, label: string): Promise<void> {
  if (!context.options.debugScreenshots || context.signal.aborted) return;
  try {
    const directory = join(context.options.runtimeRoot, "debug_screenshots");
    await mkdir(directory, { recursive: true });
    const path = join(directory, `swapcool-${label}-${Date.now()}.png`);
    await writeFile(path, Buffer.from(await driver.takeScreenshot(), "base64"));
    context.log(`[Swapcool] Diagnostic screenshot: ${path}`);
  } catch (error) { context.log(`[Swapcool] Screenshot unavailable: ${String(error)}`, "warn"); }
}

export async function loginSwapcool(context: AutomationContext, driver: WebDriver): Promise<void> {
  throwIfCancelled(context.signal);
  await driver.get("https://swapcool.com/sign-in");
  if (!(await driver.findElements(By.id("email"))).length && (await driver.findElements(By.id("amount_points"))).length) {
    context.log("[Swapcool] Existing Chrome session restored");
    return;
  }
  if (!context.config.swapcoolEmail || !context.config.swapcoolPassword ||
      [context.config.swapcoolEmail, context.config.swapcoolPassword].includes("CHANGE_ME")) throw new Error("Set swapcool_email and swapcool_password in config.ini");
  await (await driver.findElement(By.id("email"))).sendKeys(context.config.swapcoolEmail);
  await (await driver.findElement(By.id("password"))).sendKeys(context.config.swapcoolPassword);
  await (await driver.findElement(By.id("login-btn"))).click();
  for (let poll = 0; poll < 60; poll += 1) {
    throwIfCancelled(context.signal);
    if ((await driver.findElements(By.id("amount_points"))).length) {
      context.log("[Swapcool] Logged in");
      return;
    }
    await context.sleep(500);
  }
  await diagnose(context, driver, "login");
  throw new Error("Swapcool sign in did not complete. Check the login fields or complete any verification in Chrome");
}

async function waitQueue(context: AutomationContext, driver: WebDriver): Promise<SwapcoolState> {
  let state = await readSwapcoolState(driver);
  for (let poll = 0; poll < 30 && state.kind === "pending"; poll += 1) {
    throwIfCancelled(context.signal);
    await context.sleep(500);
    state = await readSwapcoolState(driver);
  }
  return state;
}

async function assignedSeconds(context: AutomationContext, driver: WebDriver, task: SwapcoolTask, live: boolean): Promise<number | null> {
  for (let poll = 0; poll < 30; poll += 1) {
    throwIfCancelled(context.signal);
    const state = await readSwapcoolState(driver);
    if (state.kind === "login_required") throw new Error("Swapcool session expired during a viewing task");
    if (state.kind === "empty" || (state.kind === "task" && state.task.id !== task.id)) return null;
    const timing = state.snapshot.timing;
    const id = live ? timing?.liveId : timing?.attemptId;
    const seconds = live ? timing?.liveSeconds : timing?.attemptSeconds;
    if (id === task.id && typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0 && seconds <= 3600) return seconds;
    await context.sleep(500);
  }
  return null;
}

export async function waitSwapcoolViewing(context: AutomationContext, driver: WebDriver, target: string, category: SwapcoolCategory, seconds: number): Promise<boolean> {
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 3600) throw new Error("Invalid Swapcool viewing duration");
  const loadingDeadline = Date.now() + 20_000;
  let deadline: number | null = null;
  while (deadline === null || Date.now() < deadline) {
    throwIfCancelled(context.signal);
    if (!(await driver.getAllWindowHandles()).includes(target)) {
      if (deadline !== null && Date.now() >= deadline - 1500) {
        await context.sleep(Math.max(0, deadline - Date.now()));
        return true;
      }
      return false;
    }
    try {
      const url = await driver.getCurrentUrl();
      if (url.startsWith("chrome-error:")) return false;
      if (deadline !== null && !validSwapcoolTarget(category, url)) return false;
      const player = await driver.executeScript<{ media: boolean; content: boolean; unavailable: boolean; login: boolean }>(String.raw`
        const visible = node => Boolean(node && node.getClientRects().length);
        const videos = Array.from(document.querySelectorAll('video')).filter(visible);
        for (const video of videos) {
          if (video.paused && !video.ended) { video.muted = true; video.play().catch(() => {}); }
        }
        const live = arguments[0];
        const platform = arguments[1];
        const playing = videos.some(video => video.readyState >= 2 && !video.ended && (!video.paused || video.currentTime > 0));
        const photoPage = (platform === 'tiktok' && location.pathname.includes('/photo/')) ||
          (platform === 'instagram' && location.pathname.startsWith('/p/')) ||
          (platform === 'pinterest' && location.pathname.includes('/pin/'));
        const media = playing || (!live && photoPage && Array.from(document.images).some(img => visible(img) && img.complete && img.naturalWidth > 250 && img.naturalHeight > 250));
        const authPage = /^\/(?:i\/flow|accounts\/login|login|signin|sign-in)(?:\/|$)/i.test(location.pathname);
        const challenge = /^(?:Just a moment(?:\.{3})?|Access Denied|Robot or human\?)$/i.test(document.title || '');
        const content = !authPage && !challenge && Array.from(document.querySelectorAll('article,main,[role="main"]')).some(node => visible(node) && node.innerText.trim().length > 30);
        const text = document.body?.innerText || '';
        const unavailable = (live && videos.length > 0 && videos.every(video => video.ended)) ||
          (!media && /^\s*(?:Offline|Video unavailable|This video (?:is unavailable|has been removed)|This (?:live|stream) has ended|This channel is offline)\s*[.!]?\s*$/im.test(text));
        const login = !media && !content && Array.from(document.querySelectorAll('input[type="password"]')).some(visible);
        return {media, content, unavailable, login};
      `, category.live, category.platform);
      if (player.unavailable || player.login) return false;
      if (deadline === null && validSwapcoolTarget(category, url) && (player.media || (["reddit", "pinterest", "twitter"].includes(category.platform) && player.content))) {
        deadline = Date.now() + seconds * 1000 + 1500;
        context.log(`[Swapcool][${category.label}] Keeping the target selected for ${seconds + 1.5} seconds`);
      }
    } catch (error) {
      if (error instanceof seleniumError.NoSuchWindowError) return false;
      if (!(error instanceof seleniumError.StaleElementReferenceError)) throw error;
    }
    if (deadline === null && Date.now() >= loadingDeadline) return false;
    await context.sleep(deadline === null ? 1000 : Math.min(5000, Math.max(1, deadline - Date.now())));
  }
  return true;
}

async function skipTask(context: AutomationContext, driver: WebDriver, task: SwapcoolTask): Promise<boolean> {
  const state = await readSwapcoolState(driver);
  if (state.kind === "empty" || (state.kind === "task" && state.task.id !== task.id)) return true;
  if (state.kind !== "task" || !state.task.skipButton) return false;
  try { await clickElement(driver, state.task.skipButton); }
  catch (error) {
    if (error instanceof seleniumError.StaleElementReferenceError) return false;
    throw error;
  }
  for (let poll = 0; poll < 20; poll += 1) {
    throwIfCancelled(context.signal);
    const buttons = await driver.findElements(By.id("exchange_skip_confirm_btn"));
    if (buttons.length && await buttons[0].isDisplayed()) { await clickElement(driver, buttons[0]); break; }
    const next = await readSwapcoolState(driver);
    if (next.kind === "empty" || (next.kind === "task" && next.task.id !== task.id)) return true;
    await context.sleep(250);
  }
  for (let poll = 0; poll < 30; poll += 1) {
    throwIfCancelled(context.signal);
    const next = await readSwapcoolState(driver);
    if (next.kind === "empty" || (next.kind === "task" && next.task.id !== task.id)) return true;
    await context.sleep(500);
  }
  return false;
}

async function confirmedPoints(context: AutomationContext, driver: WebDriver, task: SwapcoolTask, before: number | null): Promise<boolean> {
  for (let poll = 0; poll < 30; poll += 1) {
    throwIfCancelled(context.signal);
    const state = await readSwapcoolState(driver);
    if (state.kind === "login_required") throw new Error("Swapcool session expired during credit confirmation");
    const advanced = state.kind === "empty" || (state.kind === "task" && state.task.id !== task.id);
    const reset = state.kind === "task" && state.task.viewVisible && !state.task.confirmVisible && !state.task.liveActive &&
      /Success! Action completed\.|Live watch complete! Points added\./i.test(state.snapshot.alert);
    if (before !== null && state.snapshot.points !== null && state.snapshot.points > before && (advanced || reset)) {
      context.log(`[Swapcool] Points confirmed: +${state.snapshot.points - before} for ${task.label}`);
      return true;
    }
    await context.sleep(500);
  }
  return false;
}

export async function runSwapcoolCategory(context: AutomationContext, driver: WebDriver, mainHandle: string, category: SwapcoolCategory): Promise<void> {
  throwIfCancelled(context.signal);
  await closeChildWindows(driver, mainHandle);
  await driver.get(category.url);
  context.log(`[Swapcool][${category.label}] Loop started`);
  let pendingRefreshes = 0;
  let failures = 0;
  while (!context.signal.aborted) {
    const state = await waitQueue(context, driver);
    if (state.kind === "login_required") { await loginSwapcool(context, driver); await driver.get(category.url); continue; }
    if (state.kind === "empty") { context.log(`[Swapcool][${category.label}] No profiles available. Continuing to the next viewing category`); return; }
    if (state.kind !== "task") {
      if (++pendingRefreshes > 2) { await diagnose(context, driver, "queue"); context.log(`[Swapcool][${category.label}] The queue could not be read. It was not treated as exhausted`, "warn"); return; }
      await driver.navigate().refresh();
      continue;
    }
    pendingRefreshes = 0;
    const task = state.task;
    const beforePoints = state.snapshot.points;
    let viewed = false;
    context.log(`[Swapcool][${category.label}] Current task: ${task.label}`);
    try {
      if (task.viewVisible && validSwapcoolTarget(category, task.url) && await observeSwapcoolTiming(driver)) {
        const beforeWindows = new Set(await driver.getAllWindowHandles());
        await clickElement(driver, task.viewButton);
        const target = await waitForNewWindow(driver, beforeWindows, 10_000);
        const seconds = await assignedSeconds(context, driver, task, false);
        if (target && seconds !== null) {
          await driver.switchTo().window(target);
          viewed = await waitSwapcoolViewing(context, driver, target, category, seconds);
          await driver.switchTo().window(mainHandle);
          if (viewed && category.live) {
            const start = await readSwapcoolState(driver);
            if (start.kind === "task" && start.task.id === task.id && start.task.confirmVisible && start.task.confirmEnabled && /^startLiveWatch\(/.test(start.task.confirmAction)) {
              await clickElement(driver, start.task.confirmButton!);
              const liveSeconds = await assignedSeconds(context, driver, task, true);
              if (liveSeconds !== null) {
                await driver.switchTo().window(target);
                viewed = await waitSwapcoolViewing(context, driver, target, category, liveSeconds);
                await driver.switchTo().window(mainHandle);
                const end = await readSwapcoolState(driver);
                if (viewed && end.kind === "task" && end.task.id === task.id && end.task.liveActive && end.task.liveRemaining === 0) {
                  const finish = await driver.findElements(By.css('#live_watch_wrapper button[onclick^="finishLiveWatch("]'));
                  if (finish.length) await clickElement(driver, finish[0]);
                }
              } else viewed = false;
            } else viewed = false;
          }
          await closeChildWindows(driver, mainHandle);
          if (viewed && !category.live) {
            const end = await readSwapcoolState(driver);
            if (end.kind === "task" && end.task.id === task.id && end.task.confirmVisible && end.task.confirmEnabled && /^confirmFollow\(/.test(end.task.confirmAction)) await clickElement(driver, end.task.confirmButton!);
            else viewed = false;
          }
        }
      }
    } catch (error) {
      if (!(error instanceof seleniumError.StaleElementReferenceError) && !(error instanceof seleniumError.NoSuchWindowError)) throw error;
      context.log(`[Swapcool][${category.label}] Task or target changed. Reading the current queue again`, "warn");
    }
    await closeChildWindows(driver, mainHandle);
    if (viewed && await confirmedPoints(context, driver, task, beforePoints)) { failures = 0; continue; }
    context.log(`[Swapcool][${category.label}] This task was unavailable or credit was not confirmed. Skipping only this task`, "warn");
    await diagnose(context, driver, "task");
    if (!await skipTask(context, driver, task)) {
      failures += 1;
      if (failures >= 3) { context.log(`[Swapcool][${category.label}] This task did not advance after retries. Continuing to the next viewing category`, "warn"); return; }
      await driver.navigate().refresh();
    } else failures = 0;
  }
  throwIfCancelled(context.signal);
}

export async function runSwapcoolCategories(context: AutomationContext, driver: WebDriver, mainHandle: string, categories: SwapcoolCategory[], runCategory = runSwapcoolCategory): Promise<void> {
  for (const category of categories) { throwIfCancelled(context.signal); await runCategory(context, driver, mainHandle, category); }
}

export async function runSwapcool(context: AutomationContext): Promise<void> {
  const driver = await createDriver(context, { autoplay: true });
  try {
    await driver.manage().setTimeouts({ implicit: 0, pageLoad: 60_000, script: 10_000 });
    await loginSwapcool(context, driver);
    const mainHandle = await driver.getWindowHandle();
    const links = await driver.executeScript<string[]>("return Array.from(document.querySelectorAll('#accordionSidebar a[href]')).map(link => link.href);");
    const categories = swapcoolCategories(links);
    if (!categories.length) { await diagnose(context, driver, "categories"); throw new Error("Swapcool did not expose any supported viewing categories"); }
    context.log(`[Swapcool] Found ${categories.length} viewing categories. No likes, follows, subscriptions, comments, shares, or reports will be submitted`);
    await runSwapcoolCategories(context, driver, mainHandle, categories);
  } catch (error) {
    await diagnose(context, driver, "failure");
    throw error;
  } finally { await driver.quit().catch(() => undefined); context.setDriver(null); }
}
