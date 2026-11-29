import assert from "node:assert/strict";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { WebDriver } from "selenium-webdriver";
import type chrome from "selenium-webdriver/chrome.js";
import { createDriver } from "../automation/driver.js";
import { loadConfig } from "../automation/config.js";
import { closeViewtrader, pruneViewtraderTabs } from "../automation/viewtrader-recovery.js";
import { connectViewtrader, loginViewtrader, monitorViewtraderWithRecovery, startViewtraderWatch } from "../automation/sites/viewtrader.js";
import { sleep } from "../automation/runtime.js";
import type { AutomationContext } from "../automation/types.js";
import type { ViewtraderSnapshot } from "../automation/viewtrader-state.js";
import { YOUTUBE_QUALITY_UI, type YouTubeQualityState } from "../automation/youtube-quality.js";

const controller = new AbortController(), logs: string[] = [];
const observedQualities = new Set<number>();
let injectedCrashAt: string | null = null, targetReached = false, limitReached = false;
let targetTimer: ReturnType<typeof setTimeout> | undefined;
const context = { options: { siteId: "viewtrader", headless: true, debugScreenshots: true,
  configPath: resolve("release/config.ini"), runtimeRoot: resolve("release") },
  config: await loadConfig(resolve("release/config.ini")), signal: controller.signal,
  setDriver: () => undefined, sleep: (ms: number) => sleep(controller.signal, ms),
  log: (line: string) => {
    logs.push(line); console.log(line);
    if (injectedCrashAt && /Confirmed views: [1-9]/.test(line)) {
      targetReached = true;
      targetTimer ??= setTimeout(() => controller.abort(), 750);
    }
  } } as unknown as AutomationContext;
const reports = resolve("release/browser_profiles/viewtrader/Crashpad/reports");
const beforeReports = new Set(await readdir(reports).catch(() => []));
const driver = await createDriver(context, { autoplay: true });
const session = { player: "", progress: { validated: 0, lastReceipt: "" } };
const beforeRect = await driver.manage().window().getRect();
const beforeSession = (await driver.getSession()).getId();
const limit = setTimeout(() => { limitReached = true; controller.abort(); }, 240_000);
const observer = new Proxy(driver, { get(target, property) {
  if (property === "executeScript") return async (script: string, ...args: unknown[]) => {
    const result = await target.executeScript(script, ...args);
    if (script === YOUTUBE_QUALITY_UI) {
      const quality = result as YouTubeQualityState;
      if (quality.valid && quality.selected !== null && quality.selected <= 240) observedQualities.add(quality.selected);
      return result;
    }
    const state = result as ViewtraderSnapshot | null;
    if (!injectedCrashAt && state?.surface === "youtube" && state.mode === "Watching videos" &&
      state.elapsed !== null && state.elapsed >= 5) {
      injectedCrashAt = new Date().toISOString();
      console.log(`TEST ONLY: Injecting a renderer crash at ${injectedCrashAt}`);
      await (target as chrome.Driver).sendDevToolsCommand("Page.crash", {});
      await target.executeScript("return document.title");
    }
    return result;
  };
  const value = Reflect.get(target, property);
  return typeof value === "function" ? value.bind(target) : value;
} }) as WebDriver;
let afterRect: { width: number; height: number } | undefined;
let tabCount = 0, sessionPreserved = false;
try {
  await driver.manage().setTimeouts({ implicit: 0, pageLoad: 30_000, script: 10_000 });
  await loginViewtrader(context, driver);
  await connectViewtrader(context, driver);
  session.player = await driver.getWindowHandle();
  await pruneViewtraderTabs(context, driver, session.player);
  await startViewtraderWatch(context, driver);
  try { await monitorViewtraderWithRecovery(context, observer, session); }
  catch (error) { if (!controller.signal.aborted) throw error; }
  afterRect = await driver.manage().window().getRect();
  tabCount = (await driver.getAllWindowHandles()).length;
  sessionPreserved = (await driver.getSession()).getId() === beforeSession;
  assert.equal(limitReached, false);
  assert.equal(targetReached, true);
  assert.equal(session.progress.validated, 1);
  assert.equal(tabCount, 1);
  assert.equal(sessionPreserved, true);
  assert.equal(afterRect.width, beforeRect.width);
  assert.equal(afterRect.height, beforeRect.height);
  assert.ok(observedQualities.size > 0);
  assert.ok(!logs.some(line => /quality/i.test(line)));
} finally {
  clearTimeout(limit); clearTimeout(targetTimer);
  await closeViewtrader(context, driver, session.player || null);
  const directory = resolve("output/viewtrader");
  await mkdir(directory, { recursive: true });
  await writeFile(resolve(directory, "resources-live.json"), JSON.stringify({ injectedCrashAt,
    testCrashDumps: (await readdir(reports).catch(() => [])).filter(name => !beforeReports.has(name)),
    targetReached, limitReached, validated: session.progress.validated, beforeRect, afterRect, tabCount, sessionPreserved,
    observedQualities: [...observedQualities], logs }, null, 2));
}
