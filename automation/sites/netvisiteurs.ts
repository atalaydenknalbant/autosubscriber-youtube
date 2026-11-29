import { error as seleniumError, type WebDriver } from "selenium-webdriver";
import { createDriver } from "../driver.js";
import { netvisiteursLoginUrl, netvisiteursViewerUrl, readNetvisiteursState } from "../netvisiteurs-state.js";
import { attemptNetvisiteursSlider } from "../netvisiteurs-slider.js";
import { createSliderRecognizer } from "../slider-vision.js";
import { ensureSliderModel } from "../slider-model.js";
import { closeChildWindows, throwIfCancelled } from "../runtime.js";
import type { AutomationContext } from "../types.js";

export async function loginNetvisiteurs(context: AutomationContext, driver: WebDriver): Promise<void> {
  throwIfCancelled(context.signal);
  await driver.get(netvisiteursLoginUrl);
  let filled = false, submitted = false;
  for (let poll = 0; poll < 120; poll += 1) {
    throwIfCancelled(context.signal);
    const state = await readNetvisiteursState(driver);
    if (["dashboard", "watching", "slider", "verified", "empty"].includes(state.kind)) {
      context.log("[Netvisiteurs] Signed in"); return;
    }
    if (state.kind === "login_required") {
      const { loginInput, passwordInput, submit, loginEnabled } = state.snapshot;
      if (submitted && /incorrect|invalid password|mot de passe (?:incorrect|invalide)|identifiants incorrects/i.test(state.snapshot.text)) {
        throw new Error("Netvisiteurs rejected the login; credentials were not repeatedly submitted");
      }
      if (!submitted && loginInput && passwordInput) {
        try {
          if (!filled) {
            const email = context.config.netvisiteursEmail, password = context.config.netvisiteursPassword;
            if (!email || !password || [email, password].includes("CHANGE_ME")) throw new Error("Set netvisiteurs_email and netvisiteurs_password in the local config.ini");
            await loginInput.clear(); await loginInput.sendKeys(email);
            await passwordInput.clear(); await passwordInput.sendKeys(password);
            filled = true;
          }
          if (submit && loginEnabled) { await submit.click(); submitted = true; }
        } catch (error) {
          if (!(error instanceof seleniumError.StaleElementReferenceError) && !(error instanceof seleniumError.NoSuchElementError)) throw error;
          filled = false;
        }
      }
    }
    await context.sleep(500);
  }
  throw new Error("Netvisiteurs login was not confirmed. Check the credentials or any visible login verification");
}

export async function monitorNetvisiteurs(context: AutomationContext, driver: WebDriver,
  mainHandle: string, solve: typeof attemptNetvisiteursSlider, predict: Parameters<typeof attemptNetvisiteursSlider>[2]["predict"]): Promise<void> {
  await driver.get(netvisiteursViewerUrl);
  context.log("[Netvisiteurs][Manual] Native manual viewer opened. Waiting for its countdown before slider validation");
  let lastProgress = Date.now(), previousTimer: number | null = null;
  let sliderGraceApplied = false;
  let failures = 0, completed = 0, sliderRefreshes = 0;
  while (true) {
    throwIfCancelled(context.signal);
    if (!(await driver.getAllWindowHandles()).includes(mainHandle)) return;
    await closeChildWindows(driver, mainHandle);
    const state = await readNetvisiteursState(driver);
    if (state.kind === "login_required") {
      await loginNetvisiteurs(context, driver);
      await driver.get(netvisiteursViewerUrl);
      lastProgress = Date.now(); previousTimer = null;
      continue;
    }
    if (state.kind === "empty") {
      context.log("[Netvisiteurs][Manual] The provider reports no viewing tasks available"); return;
    }
    if (state.kind === "watching") {
      sliderGraceApplied = false;
      if (previousTimer !== state.snapshot.remaining) lastProgress = Date.now();
      if (previousTimer === null || state.snapshot.remaining! > previousTimer) {
        context.log(`[Netvisiteurs][Manual] Waiting for the site's ${state.snapshot.remaining} second timer`);
      }
      previousTimer = state.snapshot.remaining;
    } else if (state.kind === "slider") {
      if (!sliderGraceApplied) {
        sliderGraceApplied = true;
        context.log("[Netvisiteurs][Slider] Timer reached 0; waiting 1 second for the new challenge to render");
        await context.sleep(1000);
        continue;
      }
      const outcome = await solve(context, driver, { predict });
      if (outcome === "closed") return;
      if (outcome === "empty") {
        context.log("[Netvisiteurs][Manual] The provider reports no viewing tasks available; no extra completion was inferred");
        return;
      }
      if (outcome === "accepted") {
        failures = 0; sliderRefreshes = 0; completed += 1; previousTimer = null; sliderGraceApplied = false; lastProgress = Date.now();
        context.log(`[Netvisiteurs][Manual] Native task confirmations: ${completed}`);
      } else if (outcome === "rejected" || outcome === "uncertain") {
        failures += 1;
        context.log(`[Netvisiteurs][Slider] Attempt ${failures} was ${outcome}; checking for a fresh challenge`, "warn");
        if (outcome === "uncertain" && failures >= 3) {
          sliderRefreshes += 1;
          if (sliderRefreshes > 3) {
            throw new Error("Netvisiteurs slider remained uncertain after 3 viewer refreshes. No extra clicks or credits were claimed");
          }
          context.log(`[Netvisiteurs][Slider] 3 uncertain captures; refreshing the viewer for a new challenge (${sliderRefreshes}/3)`, "warn");
          failures = 0; previousTimer = null; sliderGraceApplied = false; lastProgress = Date.now();
          await driver.navigate().refresh();
          await context.sleep(1000);
          continue;
        }
        if (failures >= 3) throw new Error("Netvisiteurs slider could not be confirmed after 3 attempts. No extra clicks or credits were claimed");
        await context.sleep(3000);
      }
    } else {
      sliderGraceApplied = false;
    }
    if (Date.now() - lastProgress >= 180_000) {
      throw new Error("Netvisiteurs viewer stopped progressing. The page was not treated as an empty queue");
    }
    await context.sleep(500);
  }
}

export async function runNetvisiteurs(context: AutomationContext): Promise<void> {
  const driver = await createDriver(context, { protectedVisits: true, autoplay: true });
  await driver.manage().setTimeouts({ implicit: 0, pageLoad: 60_000, script: 20_000 });
  let recognizer: Awaited<ReturnType<typeof createSliderRecognizer>> | undefined;
  try {
    await loginNetvisiteurs(context, driver);
    await monitorNetvisiteurs(context, driver, await driver.getWindowHandle(), attemptNetvisiteursSlider,
      async (image, pieceWidth, backgroundWidth) => {
        recognizer ??= await createSliderRecognizer(await ensureSliderModel(context));
        throwIfCancelled(context.signal);
        return recognizer.predict(image, pieceWidth, backgroundWidth);
      });
  } finally { await recognizer?.dispose(); }
}
