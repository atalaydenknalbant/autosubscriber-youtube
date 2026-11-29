import { error as seleniumError, type WebDriver } from "selenium-webdriver";
import type chrome from "selenium-webdriver/chrome.js";
import { throwIfCancelled } from "./runtime.js";
import { readViewtraderState, type ViewtraderSnapshot } from "./viewtrader-state.js";
import type { AutomationContext } from "./types.js";

export function isViewtraderReadTimeout(error: unknown): boolean {
  return error instanceof seleniumError.ScriptTimeoutError || error instanceof seleniumError.TimeoutError;
}

export function isViewtraderTabCrash(error: unknown): boolean {
  return error instanceof seleniumError.WebDriverError && /\btab crashed\b/i.test(error.message);
}

export async function recoverViewtraderTab(context: AutomationContext, driver: WebDriver, player: string): Promise<string> {
  if (context.options.siteId !== "viewtrader") throw new Error("Renderer recovery is available only for Viewtrader");
  throwIfCancelled(context.signal);
  try {
    await driver.navigate().refresh();
    await readViewtraderState(driver);
    throwIfCancelled(context.signal);
    context.log("[Viewtrader][Watch] Crashed player reloaded in its original tab. No completed view was inferred");
    return player;
  } catch (error) {
    throwIfCancelled(context.signal);
    if (!isViewtraderTabCrash(error)) throw error;
  }
  // ChromeDriver can retain a crashed WebView even after reload. Browser level BiDi can
  // create its replacement without sending another command to the dead renderer.
  const bidi = await driver.getBidi();
  throwIfCancelled(context.signal);
  const created = await bidi.send({ method: "browsingContext.create",
    params: { type: "tab", referenceContext: player, background: false } }) as { error?: unknown; result?: { context?: unknown } } | null;
  const next = created?.result?.context;
  if (created?.error || typeof next !== "string" || !next || next === player) throw new Error("[Viewtrader] Chrome could not create a replacement player tab");
  throwIfCancelled(context.signal);
  await driver.switchTo().window(next);
  throwIfCancelled(context.signal);
  const closed = await bidi.send({ method: "browsingContext.close", params: { context: player } }) as { error?: unknown } | null;
  if (!closed || closed.error) throw new Error("[Viewtrader] The crashed player tab could not be closed; a second earning player was not started");
  throwIfCancelled(context.signal);
  context.log("[Viewtrader][Watch] Replaced only the crashed tab in the same browser window. The official extension handles release of the interrupted task; no completed view was inferred");
  await context.sleep(2000);
  return next;
}

async function pageCommand(driver: WebDriver, signal: AbortSignal, command: string, params: object): Promise<void> {
  throwIfCancelled(signal);
  const chromium = driver as chrome.Driver;
  if (typeof chromium.sendDevToolsCommand !== "function") return;
  try { await chromium.sendDevToolsCommand(command, params); }
  catch (error) {
    throwIfCancelled(signal);
    if (!(error instanceof seleniumError.UnknownCommandError) && !(error instanceof seleniumError.UnsupportedOperationError) &&
      !isViewtraderReadTimeout(error)) throw error;
  }
  throwIfCancelled(signal);
}

export async function activateViewtraderPage(driver: WebDriver, signal: AbortSignal): Promise<void> {
  // Activate the actual tab through Chrome, without replacing visibility properties or view counters.
  await pageCommand(driver, signal, "Page.setWebLifecycleState", { state: "active" });
  await pageCommand(driver, signal, "Page.bringToFront", {});
}

export async function readViewtraderPlayerState(context: AutomationContext, driver: WebDriver): Promise<ViewtraderSnapshot> {
  for (let attempt = 0; attempt < 3; attempt++) {
    throwIfCancelled(context.signal);
    try {
      const state = await readViewtraderState(driver);
      throwIfCancelled(context.signal);
      if (attempt) context.log("[Viewtrader][Watch] Chrome page state reads recovered. Continuing the native player without inferring completion");
      return state;
    } catch (error) {
      throwIfCancelled(context.signal);
      if (!isViewtraderReadTimeout(error)) throw error;
      if (attempt === 2) throw new Error("[Viewtrader] Chrome remained unreadable after 3 state read attempts, page activation, and 1 refresh. No view or empty queue was inferred", { cause: error });
      if (attempt === 0) {
        context.log("[Viewtrader][Watch] Chrome page state read timed out. Reactivating this tab and retrying without Skip");
        await activateViewtraderPage(driver, context.signal);
      } else {
        // Do not refresh an unrelated origin if the tab redirected during the unreadable transition.
        const url = new URL(await driver.getCurrentUrl());
        throwIfCancelled(context.signal);
        if (url.origin !== "https://www.youtube.com" || url.username || url.password) {
          throw new Error("[Viewtrader] The unreadable player left YouTube. No recovery navigation was attempted", { cause: error });
        }
        context.log("[Viewtrader][Watch] Chrome is still not answering page state reads. Refreshing this same native player once without Skip or completion");
        await pageCommand(driver, context.signal, "Page.stopLoading", {});
        throwIfCancelled(context.signal);
        try { await driver.navigate().refresh(); }
        catch (navigationError) {
          throwIfCancelled(context.signal);
          if (!isViewtraderReadTimeout(navigationError)) throw navigationError;
        }
      }
      await context.sleep(1000);
    }
  }
  throw new Error("[Viewtrader] Page state recovery ended without a readable state");
}
