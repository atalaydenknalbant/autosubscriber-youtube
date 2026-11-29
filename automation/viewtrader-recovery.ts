import { error as seleniumError, type WebDriver } from "selenium-webdriver";
import { sleep, throwIfCancelled } from "./runtime.js";
import { activateViewtraderPage, isViewtraderReadTimeout, readViewtraderPlayerState } from "./viewtrader-browser.js";
import { classifyViewtraderPlayer, readViewtraderState, viewtraderPlaybackAdvanced, viewtraderPlayerErrorSelector,
  type ViewtraderSnapshot } from "./viewtrader-state.js";
import type { AutomationContext } from "./types.js";

export async function refreshViewtraderError(context: AutomationContext, driver: WebDriver, videoId: string): Promise<boolean> {
  throwIfCancelled(context.signal);
  const state = await readViewtraderPlayerState(context, driver);
  throwIfCancelled(context.signal);
  if (state.videoId !== videoId || !state.playerError || classifyViewtraderPlayer(state) !== "watching") return false;
  await context.sleep(1000);
  const current = await readViewtraderPlayerState(context, driver);
  throwIfCancelled(context.signal);
  if (current.videoId !== videoId || !current.playerError || classifyViewtraderPlayer(current) !== "watching" ||
    viewtraderPlaybackAdvanced(state, current)) return false;
  try { await driver.navigate().refresh(); }
  catch (error) {
    throwIfCancelled(context.signal);
    if (!isViewtraderReadTimeout(error)) throw error;
    context.log("[Viewtrader][Watch] Refresh timed out. Checking the current player before any Skip action", "warn");
  }
  // Allow the replacement document to initialize before judging the same video again.
  await context.sleep(5000);
  return true;
}

export async function skipViewtraderError(context: AutomationContext, driver: WebDriver, videoId: string): Promise<boolean> {
  let deadline = Date.now() + 30_000;
  let submitted = false;
  const inspectUntil = Date.now() + 1000;
  let observed: { state: ViewtraderSnapshot; at: number } | null = null;
  let resumed: { required: number; elapsed: number; since: number; increases: number } | null = null;
  while (Date.now() < deadline) {
    throwIfCancelled(context.signal);
    const state = await readViewtraderPlayerState(context, driver);
    throwIfCancelled(context.signal);
    if (state.surface !== "youtube") throw new Error("[Viewtrader] Player left YouTube during playback recovery");
    const kind = classifyViewtraderPlayer(state);
    if ((state.videoId && state.videoId !== videoId) || kind === "waiting") {
      if (submitted) context.log("[Viewtrader][Watch] Native Skip confirmed by the next video or empty queue. This visit was not counted as completed");
      return submitted;
    }
    if (kind === "failed" || kind === "wrong_mode") throw new Error(`[Viewtrader][Watch] ${state.message || "Native player changed mode"}`);
    // The native next task can reuse the same video URL. Timer progress proves that viewing
    // resumed, not that the skipped task earned credits. A status label or duration change alone does not.
    if (submitted && kind === "watching" && !state.playerError && /^Watching\b/i.test(state.status) &&
      state.required !== null && state.elapsed !== null) {
      if (!resumed || resumed.required !== state.required || state.elapsed < resumed.elapsed) {
        resumed = { required: state.required, elapsed: state.elapsed, since: Date.now(), increases: 0 };
      } else if (state.elapsed > resumed.elapsed) {
        resumed.elapsed = state.elapsed;
        resumed.increases++;
        if (resumed.increases >= 2 && Date.now() - resumed.since >= 1000) {
          context.log(`[Viewtrader][Watch] Native viewing resumed on the same video at ${state.elapsed}/${state.required} seconds. Continuing without counting the skipped visit as completed`);
          return true;
        }
      }
    } else {
      resumed = null;
    }
    if (!submitted) {
      if (kind === "validated" || kind === "skipped" || (!state.playerError && kind === "watching")) return false;
      if (observed && viewtraderPlaybackAdvanced(observed.state, state, Date.now() - observed.at)) return false;
      observed = { state, at: Date.now() };
      if (Date.now() < inspectUntil) {
        await context.sleep(300);
        continue;
      }
      // Check identity and click in the same DOM turn. The footer button is reused across tasks.
      try {
        submitted = await driver.executeScript<boolean>(String.raw`
        const visible=n=>Boolean(n && n.getClientRects().length &&
          (!n.checkVisibility || n.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})));
        if(location.origin!=='https://www.youtube.com' || location.pathname!=='/watch' ||
          new URLSearchParams(location.search).get('v')!==arguments[0]) return false;
        const dock=document.getElementById('vt-dock');
        if(!visible(dock) || !dock.classList.contains('vtd--open') ||
          dock.querySelector('.vtd-title')?.innerText?.trim()!=='Watching videos' ||
          dock.querySelector('.vtd-result__title')) return false;
        if(!Array.from(document.querySelectorAll(${JSON.stringify(viewtraderPlayerErrorSelector)}))
          .some(n=>visible(n) && n.innerText?.trim())) return false;
        const videos=Array.from(document.querySelectorAll('#movie_player video')).filter(visible);
        const video=videos.length===1?videos[0]:null,previousTime=arguments[1];
        // Playback may resume between the last observation and this DOM action.
        if(video && !video.paused && !video.ended && !video.error && video.readyState>=2 &&
          (previousTime===null || video.currentTime!==previousTime)) return false;
        const buttons=Array.from(dock.querySelectorAll('.vtd-foot button.vtd-link'))
          .filter(n=>visible(n) && !n.disabled && n.getAttribute('aria-disabled')!=='true' && n.innerText.trim()==='Skip');
        if(buttons.length!==1) return false;
        buttons[0].click();
        return true;
        `, videoId, state.playback?.time ?? null);
        if (submitted) {
          deadline = Date.now() + 30_000;
          context.log("[Viewtrader][Watch] Native Skip requested after refresh. Waiting for viewing to resume; no completed view was counted");
        }
      } catch (error) {
        throwIfCancelled(context.signal);
        if (!isViewtraderReadTimeout(error)) throw error;
        // A timed out command can still have dispatched the native click. Never submit it twice.
        submitted = true;
        deadline = Date.now() + 30_000;
        context.log("[Viewtrader][Watch] Native Skip response timed out. Checking advancement without submitting again or counting completion", "warn");
      }
    }
    await context.sleep(300);
  }
  throw new Error(submitted
    ? "[Viewtrader] Native Skip was submitted, but a next video, resumed viewing, or empty queue was not confirmed within 30 seconds. No completion was inferred"
    : "[Viewtrader] YouTube playback still failed after refresh, but no unambiguous native Skip control became available within 30 seconds");
}

export async function stopViewtraderPlayer(context: AutomationContext, driver: WebDriver, player: string,
  timeoutMs = 12_000): Promise<boolean> {
  // Cleanup deliberately outlives the run's aborted signal, but has its own deadline.
  const cleanup = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = async (): Promise<boolean> => {
    await driver.switchTo().window(player);
    throwIfCancelled(cleanup.signal);
    if (context.options.headless) await activateViewtraderPage(driver, cleanup.signal);
    let state = await readViewtraderState(driver);
    let clicked = false;
    while (!cleanup.signal.aborted) {
      if (state.surface !== "youtube") return false;
      if (!clicked && (state.stopButton || state.menuStopButton)) {
        throwIfCancelled(cleanup.signal);
        try {
          await (state.stopButton || state.menuStopButton)!.click();
          clicked = true;
          context.log("[Viewtrader][Stop] Native Stop earning requested. Waiting for the extension to finish before closing Chrome");
        } catch (error) {
          if (!(error instanceof seleniumError.StaleElementReferenceError) &&
            !(error instanceof seleniumError.ElementClickInterceptedError) &&
            !(error instanceof seleniumError.ElementNotInteractableError)) throw error;
        }
        throwIfCancelled(cleanup.signal);
        state = await readViewtraderState(driver);
      }
      if (state.menuButton) {
        if (state.menuOpen) {
          throwIfCancelled(cleanup.signal);
          await state.menuButton.click();
          state = await readViewtraderState(driver);
        }
        const previous = await state.menuContent?.getId();
        throwIfCancelled(cleanup.signal);
        await state.menuButton!.click();
        // The panel hides immediately. A freshly rendered menu reads the background's tab state
        // after its asynchronous stop request, unlike the optimistic panel close.
        do {
          await sleep(cleanup.signal, 200);
          state = await readViewtraderState(driver);
          throwIfCancelled(cleanup.signal);
        } while (!state.menuOpen || !state.menuContent || await state.menuContent.getId() === previous);
        if (state.watchButton && !state.watchActive && !state.menuStopButton) {
          context.log("[Viewtrader][Stop] Extension confirms this tab is no longer running. Closing Chrome");
          return true;
        }
      }
      await sleep(cleanup.signal, 200);
      state = await readViewtraderState(driver);
    }
    return false;
  };
  try {
    const result = await Promise.race([stop(), new Promise<false>(resolve => {
      timer = setTimeout(() => { cleanup.abort(); resolve(false); }, timeoutMs);
    })]);
    if (!result) context.log("[Viewtrader][Stop] Native stop could not be confirmed before shutdown. The server may retain the player until its lease expires", "warn");
    return result;
  } catch (error) {
    context.log(`[Viewtrader][Stop] Native stop could not be confirmed: ${String(error)}. Closing Chrome without claiming completion`, "warn");
    return false;
  } finally {
    clearTimeout(timer);
    cleanup.abort();
  }
}

export async function closeViewtrader(context: AutomationContext, driver: WebDriver, player: string | null): Promise<void> {
  try {
    if (player) await stopViewtraderPlayer(context, driver, player);
  } finally {
    await driver.quit().catch(() => undefined);
    context.setDriver(null);
  }
}

export async function pruneViewtraderTabs(context: AutomationContext, driver: WebDriver, keep: string): Promise<void> {
  if (context.options.siteId !== "viewtrader" || typeof driver.getAllWindowHandles !== "function") return;
  throwIfCancelled(context.signal);
  const handles = await driver.getAllWindowHandles();
  if (!handles.includes(keep)) throw new seleniumError.NoSuchWindowError("The managed Viewtrader player closed before tab cleanup");
  let closed = 0;
  try {
    for (const handle of handles) {
      if (handle === keep) continue;
      throwIfCancelled(context.signal);
      try {
        await driver.switchTo().window(handle);
        const url = new URL(await driver.getCurrentUrl());
        throwIfCancelled(context.signal);
        if (url.origin === "https://www.youtube.com") await stopViewtraderPlayer(context, driver, handle);
        throwIfCancelled(context.signal);
        await driver.close();
        closed++;
      } catch (error) {
        throwIfCancelled(context.signal);
        if (!(error instanceof seleniumError.NoSuchWindowError)) throw error;
      }
    }
  } finally {
    if (!context.signal.aborted) await driver.switchTo().window(keep);
  }
  if (closed) context.log(`[Viewtrader] Closed ${closed} unused managed browser tab(s). Only the current player is retained`);
}
