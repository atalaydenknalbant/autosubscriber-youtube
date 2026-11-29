import { error as seleniumError, type WebDriver } from "selenium-webdriver";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createDriver } from "../driver.js";
import { throwIfCancelled } from "../runtime.js";
import { closeViewtrader, pruneViewtraderTabs, refreshViewtraderError, skipViewtraderError } from "../viewtrader-recovery.js";
import { isViewtraderTabCrash, readViewtraderPlayerState, recoverViewtraderTab } from "../viewtrader-browser.js";
import { setViewtraderQuality } from "../viewtrader-quality.js";
import { classifyViewtraderPlayer, readViewtraderState, viewtraderPlaybackAdvanced, viewtraderLoginUrl, viewtraderYouTubeUrl,
  type ViewtraderSnapshot } from "../viewtrader-state.js";
import type { AutomationContext } from "../types.js";

async function diagnoseViewtrader(context: AutomationContext, driver: WebDriver, label: string): Promise<void> {
  if (!context.options.debugScreenshots || context.signal.aborted) return;
  try {
    const directory = join(context.options.runtimeRoot, "debug_screenshots");
    await mkdir(directory, { recursive: true });
    const path = join(directory, `viewtrader-${label}-${Date.now()}.png`);
    await writeFile(path, Buffer.from(await driver.takeScreenshot(), "base64"));
    context.log(`[Viewtrader] Diagnostic screenshot: ${path}`);
  } catch (error) {
    if (!context.signal.aborted) context.log(`[Viewtrader] Diagnostic screenshot unavailable: ${String(error)}`, "warn");
  }
}

async function waitForState(context: AutomationContext, driver: WebDriver,
  ready: (state: ViewtraderSnapshot) => boolean, label: string, timeout = 30_000): Promise<ViewtraderSnapshot> {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    throwIfCancelled(context.signal);
    const state = await readViewtraderState(driver);
    throwIfCancelled(context.signal);
    if (state.error) throw new Error(`[Viewtrader] ${state.error}`);
    if (ready(state)) return state;
    await context.sleep(300);
  }
  throw new Error(`[Viewtrader] Timed out waiting for ${label}. The page was not treated as an empty task queue`);
}

export async function loginViewtrader(context: AutomationContext, driver: WebDriver): Promise<void> {
  const { viewtraderUsername: username, viewtraderPassword: password } = context.config;
  if (!username || !password || [username, password].includes("CHANGE_ME")) throw new Error("Set viewtrader_username and viewtrader_password in config.ini");
  throwIfCancelled(context.signal);
  await driver.get(viewtraderLoginUrl);
  const page = await waitForState(context, driver, state => state.surface === "site" &&
    (state.authenticated || Boolean(state.usernameInput && state.passwordInput && state.loginButton)), "the native login page");
  if (!page.authenticated) {
    throwIfCancelled(context.signal);
    await page.usernameInput!.clear();
    await page.usernameInput!.sendKeys(username);
    await page.passwordInput!.clear();
    await page.passwordInput!.sendKeys(password);
    throwIfCancelled(context.signal);
    await page.loginButton!.click();
    await waitForState(context, driver, state => state.surface === "site" && state.authenticated, "successful sign in");
  }
  context.log("[Viewtrader] Signed in through the native website");
}

async function openMenu(context: AutomationContext, driver: WebDriver): Promise<ViewtraderSnapshot> {
  throwIfCancelled(context.signal);
  let page = await waitForState(context, driver, state => state.surface === "youtube" && Boolean(state.menuButton), "the Viewtrader menu on YouTube");
  if (page.menuOpen) {
    await page.menuButton!.click();
    page = await readViewtraderState(driver);
  }
  throwIfCancelled(context.signal);
  await page.menuButton!.click();
  return waitForState(context, driver, state => state.surface === "youtube" &&
    Boolean(state.watchButton || state.connectButton), "the extension's account controls");
}

export async function connectViewtrader(context: AutomationContext, driver: WebDriver): Promise<void> {
  throwIfCancelled(context.signal);
  await driver.get(viewtraderYouTubeUrl);
  let popup = await openMenu(context, driver);
  if (!popup.watchButton) {
    const previous = new Set(await driver.getAllWindowHandles());
    const controllerHandle = await driver.getWindowHandle();
    throwIfCancelled(context.signal);
    try { await popup.connectButton!.click(); }
    catch (error) { if (!(error instanceof seleniumError.NoSuchWindowError)) throw error; }
    let connectionHandle: string | null = null;
    const end = Date.now() + 30_000;
    while (!connectionHandle && Date.now() < end) {
      throwIfCancelled(context.signal);
      for (const handle of await driver.getAllWindowHandles()) {
        if (previous.has(handle)) continue;
        await driver.switchTo().window(handle);
        const state = await readViewtraderState(driver);
        if (state.surface === "site" && new URL(state.url).pathname === "/ext/connect") {
          connectionHandle = handle;
          break;
        }
      }
      if (!connectionHandle) await context.sleep(300);
    }
    if (!connectionHandle) throw new Error("[Viewtrader] The extension did not open its native account connection window");
    const confirmation = await waitForState(context, driver, state => Boolean(state.confirmButton), "account connection confirmation");
    if (!confirmation.accountLines.some(line => line.toLowerCase() === context.config.viewtraderUsername.toLowerCase())) {
      throw new Error("[Viewtrader] The browser is signed in to a different account than viewtrader_username. No account connection was approved");
    }
    throwIfCancelled(context.signal);
    try { await confirmation.confirmButton!.click(); }
    catch (error) { if (!(error instanceof seleniumError.NoSuchWindowError)) throw error; }

    const handles = await driver.getAllWindowHandles();
    if (handles.includes(controllerHandle)) await driver.switchTo().window(controllerHandle);
    else throw new Error("[Viewtrader] The YouTube controller tab closed during account connection");
    // Keep the connection page alive until the extension itself confirms that it received the account token.
    for (let attempt = 0; attempt < 10; attempt += 1) {
      popup = await openMenu(context, driver);
      if (popup.watchButton) break;
      await context.sleep(1000);
    }
    if (!popup.watchButton) throw new Error("[Viewtrader] The site accepted the connection, but the extension has not confirmed it");
    const current = await driver.getWindowHandle();
    if (connectionHandle !== current && (await driver.getAllWindowHandles()).includes(connectionHandle)) {
      await driver.switchTo().window(connectionHandle);
      await driver.close();
      await driver.switchTo().window(current);
    }
  }
  if (popup.account.toLowerCase() !== context.config.viewtraderUsername.toLowerCase()) {
    throw new Error("[Viewtrader] The extension account does not match viewtrader_username. Use the account username shown by Viewtrader, not an email address");
  }
  context.log(`[Viewtrader] Official extension connected to ${popup.account}`);
}

export async function startViewtraderWatch(context: AutomationContext, driver: WebDriver): Promise<string> {
  const popup = await readViewtraderState(driver);
  if (popup.surface !== "youtube" || !popup.watchButton) throw new Error("[Viewtrader] The native Watch button is unavailable");
  const player = await driver.getWindowHandle();
  throwIfCancelled(context.signal);
  try { await popup.watchButton.click(); }
  catch (error) { if (!(error instanceof seleniumError.NoSuchWindowError)) throw error; }
  await waitForState(context, driver, state => state.surface === "youtube" && state.dockVisible, "the native viewing panel");
  context.log("[Viewtrader][Watch] Native viewing player started. The official extension controls playback, verification, rewards, and the next video");
  return player;
}

export interface ViewtraderProgress { validated: number; lastReceipt: string }

export async function monitorViewtrader(context: AutomationContext, driver: WebDriver, player: string,
  progress: ViewtraderProgress = { validated: 0, lastReceipt: "" }): Promise<void> {
  let lastVideo = "", lastNotice = "", lastProgress = Date.now(), lastSignature = "";
  let balance: number | null = null, reloads = 0;
  let qualityVideo = "", qualityDocument = "", qualityAttempts = 0, qualityHeight: number | null = null;
  let nextQualityAttempt = 0, lastTabCleanup = -Infinity;
  let lastAdSkip = -Infinity;
  let lastProgressLog = Date.now();
  let progressVideo = "", highestCounted = -1;
  let refreshedErrorVideo = "";
  let observedPlayback: { state: ViewtraderSnapshot; at: number } | null = null;
  const startedAt = Date.now();
  let initialDiagnostic = false;
  let selected = false;
  while (!context.signal.aborted) {
    throwIfCancelled(context.signal);
    let state: ViewtraderSnapshot;
    try {
      if (!selected) { await driver.switchTo().window(player); selected = true; }
      state = await readViewtraderPlayerState(context, driver);
    }
    catch (error) {
      throwIfCancelled(context.signal);
      if (!(error instanceof seleniumError.NoSuchWindowError)) throw error;
      context.log("[Viewtrader][Watch] The native player window closed. No completion was inferred", "warn");
      return;
    }
    const kind = classifyViewtraderPlayer(state);
    if (!initialDiagnostic && !state.playerError && context.options.debugScreenshots && Date.now() - startedAt > 15_000) {
      initialDiagnostic = true;
      context.log(`[Viewtrader][Watch] Player status: ${kind}; ${state.status || state.message || "waiting for the extension panel"}`);
      await diagnoseViewtrader(context, driver, "player");
    }
    if (kind === "wrong_mode") throw new Error("[Viewtrader] The player is not in viewing mode. No likes, subscriptions, or comments were automated");
    if (kind === "failed") throw new Error(`[Viewtrader][Watch] ${state.message}`);
    if (context.options.siteId === "viewtrader" && Date.now() - lastTabCleanup >= 60_000) {
      await pruneViewtraderTabs(context, driver, player);
      lastTabCleanup = Date.now();
    }
    const documentKey = `${state.videoId}|${state.documentTimeOrigin ?? 0}`;
    if (state.videoId && qualityVideo !== state.videoId) {
      qualityVideo = state.videoId;
      qualityHeight = null;
      qualityAttempts = 0;
      nextQualityAttempt = 0;
    }
    if (qualityDocument !== documentKey) {
      qualityDocument = documentKey;
      if (qualityHeight === null) { qualityAttempts = 0; nextQualityAttempt = 0; }
    }
    if (context.options.siteId === "viewtrader" && kind === "watching" && state.videoId && state.playback?.playing &&
      !state.playback.ad && !state.playerError && qualityHeight !== 144 &&
      (qualityHeight !== null || qualityAttempts < 3) && Date.now() >= nextQualityAttempt) {
      qualityAttempts++;
      // Keep a confirmed choice across reloads. A 240p fallback only needs a later check for 144p.
      const height = await setViewtraderQuality(context, driver, state.videoId, qualityHeight === null ? 240 : 144);
      if (height !== null) qualityHeight = height;
      nextQualityAttempt = Date.now() + (qualityHeight === 240 ? 30_000 : 5000);
      continue;
    }
    const playbackAdvanced = observedPlayback && viewtraderPlaybackAdvanced(observedPlayback.state, state, Date.now() - observedPlayback.at);
    observedPlayback = { state, at: Date.now() };
    // Recovery belongs to an uninterrupted failure, not the entire video. A later failure gets a new refresh.
    if (playbackAdvanced) { refreshedErrorVideo = ""; reloads = 0; }
    if (state.videoId && state.videoId !== lastVideo) refreshedErrorVideo = "";
    if (kind === "watching" && state.videoId && state.playerError && !playbackAdvanced) {
      if (refreshedErrorVideo !== state.videoId) {
        if (await refreshViewtraderError(context, driver, state.videoId)) {
          refreshedErrorVideo = state.videoId;
          lastVideo = state.videoId;
        }
      } else {
        if (await skipViewtraderError(context, driver, state.videoId)) {
          // A new native task can use the same video ID and a lower starting counter.
          refreshedErrorVideo = "";
          progressVideo = "";
          highestCounted = -1;
          lastVideo = "";
          reloads = 0;
        }
      }
      lastProgress = Date.now();
      await context.sleep(1000);
      continue;
    }
    if (/^Ad playing/i.test(state.status) && state.adSkipButton && Date.now() - lastAdSkip > 2500) {
      throwIfCancelled(context.signal);
      lastAdSkip = Date.now();
      try {
        await state.adSkipButton.click();
        context.log("[Viewtrader][Watch] Used YouTube's visible Skip ad control. Ad time was not counted as a completed view");
      } catch (error) {
        throwIfCancelled(context.signal);
        if (!(error instanceof seleniumError.StaleElementReferenceError) && !(error instanceof seleniumError.ElementNotInteractableError) &&
          !(error instanceof seleniumError.ElementClickInterceptedError)) throw error;
      }
    }
    if (state.videoId && state.videoId !== lastVideo) {
      lastVideo = state.videoId;
      context.log(`[Viewtrader][Watch] Native player selected ${state.title || state.videoId}`);
    }
    if (kind === "watching" && state.elapsed !== null) {
      if (state.videoId !== progressVideo) { progressVideo = state.videoId; highestCounted = -1; }
      if (state.elapsed > highestCounted) { highestCounted = state.elapsed; reloads = 0; }
    }
    const receipt = `${state.videoId}|${state.credits}|${state.result}`;
    // The extension's visible validation receipt is required; elapsed time alone is not completion.
    if (kind === "validated" && receipt !== progress.lastReceipt) {
      progress.lastReceipt = receipt;
      progress.validated += 1;
      reloads = 0;
      context.log(`[Viewtrader][Watch] View validated by the official extension. Confirmed views: ${progress.validated}. Balance: ${state.credits ?? "unavailable"}`);
      if (progress.validated === 1) await diagnoseViewtrader(context, driver, "validated");
    }
    if (state.credits !== null) {
      if (balance !== null && state.credits > balance && kind !== "validated") {
        context.log(`[Viewtrader][Watch] Wallet balance increased to ${state.credits}; no additional completed view was inferred`);
      }
      balance = state.credits;
    }
    if (kind === "watching" && Date.now() - lastProgressLog > 30_000) {
      lastProgressLog = Date.now();
      context.log(`[Viewtrader][Watch] Native progress: ${state.elapsed}/${state.required} seconds. ${state.status}`);
    }
    const notice = kind === "waiting" ? "No campaigns available right now. The native player is retrying" :
      kind === "skipped" ? `${state.result}; this visit was not counted as completed` : "";
    if (notice && notice !== lastNotice) context.log(`[Viewtrader][Watch] ${notice}`, kind === "skipped" ? "warn" : "info");
    lastNotice = notice;
    const signature = `${state.videoId}|${state.elapsed}|${state.credits}|${state.message}|${state.status}`;
    if (signature !== lastSignature || kind === "waiting" || playbackAdvanced) { lastSignature = signature; lastProgress = Date.now(); }
    const adPlaying = /^Ad playing/i.test(state.status);
    const stallLimit = adPlaying ? 120_000 : kind === "watching" ? 60_000 : 180_000;
    if (Date.now() - lastProgress > stallLimit) {
      if (++reloads > 2) throw new Error("[Viewtrader] The native player stopped progressing after 2 reloads. This was not treated as an empty queue");
      context.log(adPlaying
        ? "[Viewtrader][Watch] Ad state stayed unchanged for 120 seconds. Reloading the native player without counting ad time or completing the task"
        : "[Viewtrader][Watch] Native player stalled. Reloading its current tab without completing or skipping the task", "warn");
      await diagnoseViewtrader(context, driver, adPlaying ? "ad-stalled" : "stalled");
      await driver.navigate().refresh();
      lastProgress = Date.now();
    }
    await context.sleep(1000);
  }
  throwIfCancelled(context.signal);
}

export async function monitorViewtraderWithRecovery(context: AutomationContext, driver: WebDriver,
  session: { player: string; progress: ViewtraderProgress }): Promise<void> {
  let crashes = 0;
  while (true) {
    throwIfCancelled(context.signal);
    try { await monitorViewtrader(context, driver, session.player, session.progress); return; }
    catch (error) {
      throwIfCancelled(context.signal);
      if (!isViewtraderTabCrash(error)) throw error;
      if (crashes >= 2) throw new Error("[Viewtrader] Renderer crashed again after 2 recovery attempts. No unfinished visit was counted as completed", { cause: error });
      crashes++;
      context.log(`[Viewtrader][Watch] Renderer crashed. Recovery ${crashes}/2; interrupted viewing is not completed`, "warn");
      const previous = session.player;
      session.player = await recoverViewtraderTab(context, driver, previous);
      if (session.player !== previous) {
        await connectViewtrader(context, driver);
        await pruneViewtraderTabs(context, driver, session.player);
        await startViewtraderWatch(context, driver);
      }
    }
  }
}

export async function runViewtrader(context: AutomationContext): Promise<void> {
  const driver = await createDriver(context, { autoplay: true });
  let player: string | null = null;
  let session: { player: string; progress: ViewtraderProgress } | null = null;
  try {
    await driver.manage().setTimeouts({ implicit: 0, pageLoad: 30_000, script: 10_000 });
    await loginViewtrader(context, driver);
    await connectViewtrader(context, driver);
    player = await driver.getWindowHandle();
    await pruneViewtraderTabs(context, driver, player);
    await startViewtraderWatch(context, driver);
    session = { player, progress: { validated: 0, lastReceipt: "" } };
    await monitorViewtraderWithRecovery(context, driver, session);
  } catch (error) {
    if (!isViewtraderTabCrash(error) && !(error instanceof Error && isViewtraderTabCrash(error.cause))) {
      await diagnoseViewtrader(context, driver, "failure");
    }
    throw error;
  } finally {
    await closeViewtrader(context, driver, session?.player ?? player);
  }
}
