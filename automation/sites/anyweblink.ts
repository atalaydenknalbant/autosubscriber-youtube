import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { error as seleniumError, type WebDriver, type WebElement } from "selenium-webdriver";
import { anyweblinkLoginUrl, anyweblinkViewerUrl, readAnyWeblinkState, type AnyWeblinkSnapshot } from "../anyweblink-state.js";
import { createDriver } from "../driver.js";
import { closeChildWindows, throwIfCancelled } from "../runtime.js";
import type { AutomationContext } from "../types.js";

export const READ_VISIBILITY_HOST = String.raw`
  if(location.origin!=='https://anyweblink.com' || location.pathname!=='/autosurf/surf.php') return null;
  const visible=node=>Boolean(node && node.getClientRects().length &&
    (!node.checkVisibility || node.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})));
  const text=(document.body?.innerText||'').replace(/\s+/g,' ');
  if(!/Press YES below to confirm you can see this page/i.test(text) &&
    !(/Can you see this page\?/i.test(text) && /If you can read this, press YES to start surfing:/i.test(text))) return null;
  const frame=document.getElementById('frame');
  let nativeFrame=null;
  if(visible(frame)) {
    try {
      const url=new URL(frame.getAttribute('src')||frame.src,location.href);
      if(url.origin==='https://anyweblink.com' && !url.username && !url.password) nativeFrame=frame;
    } catch {}
  }
  return {frame:nativeFrame};
`;

export const READ_VISIBILITY_BUTTON = String.raw`
  if(location.origin!=='https://anyweblink.com') return null;
  const text=(document.body?.innerText||'').replace(/\s+/g,' ');
  if(!/Can you see this page\?/i.test(text) || !/If you can read this, press YES to start surfing:/i.test(text)) return null;
  const visible=node=>Boolean(node.getClientRects().length &&
    (!node.checkVisibility || node.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})));
  const buttons=Array.from(document.querySelectorAll('button,input[type="button"],input[type="submit"],a,[role="button"],[onclick]'))
    .filter(node=>visible(node) && !node.disabled && node.getAttribute('aria-disabled')!=='true' &&
      /^YES$/i.test((node.innerText||node.value||node.textContent||'').trim()));
  if(buttons.length!==1) return null;
  const button=buttons[0];
  const destination=button.href||button.form?.action;
  if(destination) {
    try { if(new URL(destination,location.href).origin!==location.origin) return null; } catch { return null; }
  }
  return button;
`;

export async function confirmAnyWeblinkVisibility(context: AutomationContext, driver: WebDriver): Promise<boolean> {
  throwIfCancelled(context.signal);
  try {
    await driver.switchTo().defaultContent();
    const host = await driver.executeScript<{ frame: WebElement | null } | null>(READ_VISIBILITY_HOST);
    if (!host) return false;
    let button = await driver.executeScript<WebElement | null>(READ_VISIBILITY_BUTTON);
    if (!button && host.frame) {
      await driver.switchTo().frame(host.frame);
      button = await driver.executeScript<WebElement | null>(READ_VISIBILITY_BUTTON);
    }
    if (!button) return false;
    throwIfCancelled(context.signal);
    await button.click();
    context.log("[AnyWeblink][AutoSurf] Pressed YES on the native visibility check. Waiting for the site countdown");
    return true;
  } catch (error) {
    throwIfCancelled(context.signal);
    if (error instanceof seleniumError.StaleElementReferenceError || error instanceof seleniumError.NoSuchFrameError ||
        error instanceof seleniumError.NoSuchElementError || error instanceof seleniumError.ElementClickInterceptedError ||
        error instanceof seleniumError.ElementNotInteractableError) return false;
    throw error;
  } finally {
    await driver.switchTo().defaultContent().catch(() => undefined);
  }
}

async function diagnose(context: AutomationContext, driver: WebDriver, label: string): Promise<void> {
  if (!context.options.debugScreenshots || context.signal.aborted) return;
  try {
    const directory = join(context.options.runtimeRoot, "debug_screenshots");
    await mkdir(directory, { recursive: true });
    const path = join(directory, `anyweblink-${label}-${Date.now()}.png`);
    await writeFile(path, Buffer.from(await driver.takeScreenshot(), "base64"));
    context.log(`[AnyWeblink] Diagnostic screenshot: ${path}`);
  } catch (error) { context.log(`[AnyWeblink] Screenshot unavailable: ${String(error)}`, "warn"); }
}

export class AnyWeblinkNavigationError extends Error {}

export const READ_NATIVE_SKIP = String.raw`
  if(location.origin!=='https://anyweblink.com' || location.pathname!=='/autosurf/surf.php') return null;
  if(!document.querySelector('a[href="logout.php"],a[href="/autosurf/logout.php"],a[href="https://anyweblink.com/autosurf/logout.php"],#bar-left a.user-pill[href="https://anyweblink.com/autosurf/profile.php"]')) return null;
  const text=(document.body?.innerText||'').replace(/\s+/g,' ');
  if(/Press YES below to confirm you can see this page/i.test(text) ||
    /If you can read this, press YES to start surfing:/i.test(text)) return null;
  const visible=node=>Boolean(node && node.getClientRects().length &&
    (!node.checkVisibility || node.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})));
  const countdown=document.getElementById('countdown');
  if(visible(countdown) && Number(countdown.textContent.trim().match(/^(\d+)s$/)?.[1])>0) return null;
  const buttons=Array.from(document.querySelectorAll('#bar-right .btn-skip')).filter(node=>visible(node) &&
    !node.disabled && node.getAttribute('aria-disabled')!=='true' && !/(^|\s)disabled(\s|$)/.test(node.getAttribute('class')||''));
  if(buttons.length!==1) return null;
  const button=buttons[0];
  try {
    const url=new URL(button.href,location.href);
    if(url.origin!==location.origin || url.pathname!=='/autosurf/surf.php' || url.username || url.password ||
      url.searchParams.get('action')!=='skip' || !/^\d+$/.test(url.searchParams.get('site_id')||'') ||
      url.searchParams.get('site_id')!==arguments[0]) return null;
  } catch { return null; }
  return button;
`;

export type AnyWeblinkSkipResult = { kind: "skipped"; snapshot: AnyWeblinkSnapshot } |
  { kind: "changed" | "unavailable" | "unconfirmed" };

export async function skipAnyWeblinkSite(context: AutomationContext, driver: WebDriver,
  expectedSiteId: string | null): Promise<AnyWeblinkSkipResult> {
  throwIfCancelled(context.signal);
  if (!expectedSiteId || !/^\d+$/.test(expectedSiteId)) return { kind: "unavailable" };
  try {
    await driver.switchTo().defaultContent();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      throwIfCancelled(context.signal);
      const before = await readAnyWeblinkState(driver);
      if (before.kind === "visibility_confirmation") return { kind: "unavailable" };
      if (["empty", "login_required"].includes(before.kind) ||
        (before.snapshot.siteId !== null && before.snapshot.siteId !== expectedSiteId)) return { kind: "changed" };
      if (before.snapshot.remaining !== null && before.snapshot.remaining > 0) return { kind: "changed" };
      if (!before.snapshot.authenticated || before.snapshot.siteId !== expectedSiteId) return { kind: "unavailable" };
      const button = await driver.executeScript<WebElement | null>(READ_NATIVE_SKIP, expectedSiteId);
      if (!button) return { kind: "unavailable" };
      throwIfCancelled(context.signal);
      try {
        await button.click();
        break;
      } catch (error) {
        throwIfCancelled(context.signal);
        if (error instanceof seleniumError.StaleElementReferenceError || error instanceof seleniumError.NoSuchElementError) {
          if (attempt === 1) return { kind: "unavailable" };
          await context.sleep(250);
          continue;
        }
        if (!(error instanceof seleniumError.TimeoutError)) throw error;
        // A timed out click may already have submitted Skip. Inspect before considering another action.
        const chrome = driver as WebDriver & { sendDevToolsCommand(command: string, params: object): Promise<void> };
        await chrome.sendDevToolsCommand("Page.stopLoading", {});
        break;
      }
    }
    context.log(`[AnyWeblink][AutoSurf] Pressed native Skip for site ${expectedSiteId}. Waiting for the site to advance; no completed visit recorded`);
    for (let poll = 0; poll < 20; poll += 1) {
      throwIfCancelled(context.signal);
      const after = await readAnyWeblinkState(driver);
      throwIfCancelled(context.signal);
      if (after.kind === "empty" || (after.kind === "surfing" && after.snapshot.siteId !== expectedSiteId)) {
        context.log(`[AnyWeblink][AutoSurf] Skipped site ${expectedSiteId}${after.kind === "empty" ? "; the site reports no more websites" : `; native viewer advanced to site ${after.snapshot.siteId}`}. The skipped visit was not counted as completed`);
        return { kind: "skipped", snapshot: after.snapshot };
      }
      if (after.kind === "login_required" || after.kind === "visibility_confirmation") return { kind: "changed" };
      await context.sleep(500);
    }
    context.log(`[AnyWeblink][AutoSurf] Skip was submitted for site ${expectedSiteId}, but advancement was not confirmed. No duplicate Skip or completed visit was recorded`, "warn");
    return { kind: "unconfirmed" };
  } catch (error) {
    throwIfCancelled(context.signal);
    if (error instanceof seleniumError.TimeoutError || error instanceof seleniumError.ElementClickInterceptedError ||
      error instanceof seleniumError.ElementNotInteractableError) {
      context.log(`[AnyWeblink][AutoSurf] Native Skip is unavailable: ${String(error)}`, "warn");
      return { kind: "unavailable" };
    }
    throw error;
  }
}

export async function openAnyWeblinkPage(context: AutomationContext, driver: WebDriver,
  url: typeof anyweblinkLoginUrl | typeof anyweblinkViewerUrl): Promise<void> {
  const page = url === anyweblinkViewerUrl ? "native viewer" : "login page";
  let lastTimeout: unknown;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    throwIfCancelled(context.signal);
    try {
      await driver.get(url);
      throwIfCancelled(context.signal);
      return;
    } catch (error) {
      throwIfCancelled(context.signal);
      if (!(error instanceof seleniumError.TimeoutError)) throw error;
      lastTimeout = error;
    }
    context.log(`[AnyWeblink][Navigation] ${page} load timed out (${attempt}/3). Stopping pending loads and checking the outer page`, "warn");
    try {
      const chrome = driver as WebDriver & { sendDevToolsCommand(command: string, params: object): Promise<void> };
      await chrome.sendDevToolsCommand("Page.stopLoading", {});
      throwIfCancelled(context.signal);
      const state = await readAnyWeblinkState(driver);
      throwIfCancelled(context.signal);
      if (state.kind !== "pending") {
        context.log(`[AnyWeblink][Navigation] The native outer page is usable (${state.kind}); resuming monitoring without claiming a completed visit`);
        return;
      }
    } catch (error) {
      throwIfCancelled(context.signal);
      if (!(error instanceof seleniumError.TimeoutError)) throw error;
      lastTimeout = error;
    }
    if (attempt < 3) {
      context.log(`[AnyWeblink][Navigation] The native outer page is not ready. Retrying the ${page}`, "warn");
      await context.sleep(1000);
    }
  }
  await diagnose(context, driver, "navigation-timeout");
  throw new AnyWeblinkNavigationError(`AnyWeblink ${page} did not recover after 3 navigation attempts. No visit completion or empty queue was assumed`,
    { cause: lastTimeout });
}

export async function loginAnyWeblink(context: AutomationContext, driver: WebDriver): Promise<void> {
  throwIfCancelled(context.signal);
  await openAnyWeblinkPage(context, driver, anyweblinkLoginUrl);
  let filled = false;
  let submitted = false;
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    throwIfCancelled(context.signal);
    const state = await readAnyWeblinkState(driver);
    if (["dashboard", "visibility_confirmation", "surfing", "empty"].includes(state.kind)) {
      context.log("[AnyWeblink] AutoSurf account signed in");
      return;
    }
    const { loginInput, passwordInput, loginButton, loginEnabled } = state.snapshot;
    if (state.kind === "login_required" && !submitted && loginInput && passwordInput) {
      try {
        if (!filled) {
          const { anyweblinkEmail: email, anyweblinkPassword: password } = context.config;
          if (!email || !password || [email, password].includes("CHANGE_ME")) throw new Error("Set anyweblink_email and anyweblink_password for the separate AutoSurf account in config.ini");
          await loginInput.clear();
          await loginInput.sendKeys(email);
          await passwordInput.clear();
          await passwordInput.sendKeys(password);
          filled = true;
        }
        if (loginButton && loginEnabled) { await loginButton.click(); submitted = true; }
      } catch (error) {
        if (!(error instanceof seleniumError.StaleElementReferenceError) && !(error instanceof seleniumError.NoSuchElementError)) throw error;
        filled = false;
      }
    }
    await context.sleep(500);
  }
  await diagnose(context, driver, "login");
  throw new Error("AnyWeblink AutoSurf login did not complete. Check the AutoSurf account credentials or complete any visible verification in Chrome");
}

export async function monitorAnyWeblinkAutoSurf(context: AutomationContext, driver: WebDriver, mainHandle: string): Promise<void> {
  throwIfCancelled(context.signal);
  // Open in the existing embedded window; the dashboard's Start link opens a separate tab.
  await openAnyWeblinkPage(context, driver, anyweblinkViewerUrl);
  context.log("[AnyWeblink][AutoSurf] Native viewer opened. Waiting for visibility confirmation or the site countdown");
  let points: number | null = null;
  let siteId: string | null = null;
  let remaining: number | null = null;
  let lastProgress = Date.now();
  let recoveries = 0;
  let recoverySiteId: string | null = null;
  let visibilityClicked = false;
  let surfingStarted = false;
  const tryNativeSkip = async (failedSiteId: string | null): Promise<boolean> => {
    context.log(`[AnyWeblink][AutoSurf] Reload recovery did not restore progress. Trying the native Skip control for site ${failedSiteId ?? "unknown"}`, "warn");
    const result = await skipAnyWeblinkSite(context, driver, failedSiteId);
    if (result.kind === "unavailable" || result.kind === "unconfirmed") {
      await diagnose(context, driver, "skip-unconfirmed");
      return false;
    }
    if (result.kind === "skipped") {
      // A wallet reading during Skip is not evidence that the discarded visit completed.
      points = result.snapshot.points;
      context.log(`[AnyWeblink][AutoSurf] Wallet balance after Skip: ${points ?? "unavailable"}. Balance baseline updated without counting the skipped visit`);
    }
    lastProgress = Date.now();
    recoveries = 0;
    recoverySiteId = null;
    siteId = null;
    remaining = null;
    visibilityClicked = false;
    surfingStarted = false;
    return true;
  };
  while (!context.signal.aborted) {
    throwIfCancelled(context.signal);
    await closeChildWindows(driver, mainHandle);
    const state = await readAnyWeblinkState(driver);
    if (state.kind === "login_required") {
      await loginAnyWeblink(context, driver);
      await openAnyWeblinkPage(context, driver, anyweblinkViewerUrl);
      siteId = null;
      remaining = null;
      visibilityClicked = false;
      surfingStarted = false;
      lastProgress = Date.now();
      continue;
    }
    if (state.kind === "empty") {
      context.log("[AnyWeblink][AutoSurf] The site reports no sites available. AutoSurf finished normally");
      return;
    }
    if (state.kind === "visibility_confirmation") {
      surfingStarted = false;
      if (!visibilityClicked && await confirmAnyWeblinkVisibility(context, driver)) {
        visibilityClicked = true;
        lastProgress = Date.now();
      }
    } else {
      visibilityClicked = false;
    }
    if (state.kind === "surfing") {
      if (!surfingStarted) {
        context.log("[AnyWeblink][AutoSurf] Native auto viewing started. The site controls the countdown, credits, and next site");
        surfingStarted = true;
      }
      const current = state.snapshot;
      if (recoverySiteId !== null && current.siteId !== recoverySiteId) {
        recoveries = 0;
        recoverySiteId = null;
      }
      const advanced = siteId !== current.siteId;
      const counted = remaining !== null && current.remaining! < remaining;
      const balanceChanged = points !== null && current.points !== points;
      if (advanced || counted || balanceChanged) lastProgress = Date.now();
      if (advanced) context.log(`[AnyWeblink][AutoSurf] Native viewer selected site ${current.siteId}`);
      if (points !== null && current.points! > points) {
        context.log(`[AnyWeblink][AutoSurf] Credits balance increased by ${current.points! - points}. Total: ${current.points}`);
        recoveries = 0;
      }
      points = current.points;
      siteId = current.siteId;
      remaining = current.remaining;
    }
    if (Date.now() - lastProgress > 120_000) {
      await diagnose(context, driver, "native-viewer");
      const failedSiteId: string | null = state.snapshot.siteId ?? siteId;
      recoverySiteId = failedSiteId;
      if (++recoveries > 2) {
        if (await tryNativeSkip(failedSiteId)) continue;
        context.log("[AnyWeblink][AutoSurf] The native viewer stopped progressing. This was not treated as an empty queue", "warn");
        return;
      }
      context.log("[AnyWeblink][AutoSurf] Native countdown stalled. Reloading the native viewer without claiming or skipping a task", "warn");
      try {
        await openAnyWeblinkPage(context, driver, anyweblinkViewerUrl);
      } catch (error) {
        throwIfCancelled(context.signal);
        if (!(error instanceof AnyWeblinkNavigationError)) throw error;
        if (await tryNativeSkip(failedSiteId)) continue;
        throw error;
      }
      lastProgress = Date.now();
      siteId = null;
      remaining = null;
      visibilityClicked = false;
      surfingStarted = false;
    }
    await context.sleep(2000);
  }
  throwIfCancelled(context.signal);
}

export async function runAnyWeblink(context: AutomationContext): Promise<void> {
  const driver = await createDriver(context, { autoplay: true });
  await driver.manage().setTimeouts({ implicit: 0, pageLoad: 60_000, script: 20_000 });
  const mainHandle = await driver.getWindowHandle();
  await loginAnyWeblink(context, driver);
  await monitorAnyWeblinkAutoSurf(context, driver, mainHandle);
}
