import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Builder, error as seleniumError, type WebDriver } from "selenium-webdriver";
import chrome from "selenium-webdriver/chrome.js";
import { readViewtraderPlayerState } from "../automation/viewtrader-browser.js";
import { configureViewtraderExtension } from "../automation/viewtrader-extension.js";
import { readViewtraderState } from "../automation/viewtrader-state.js";
import { sleep } from "../automation/runtime.js";
import type { AutomationContext } from "../automation/types.js";

const controller = new AbortController(), logs: string[] = [];
const options = new chrome.Options().setPageLoadStrategy("none");
configureViewtraderExtension(options);
options.addArguments("--headless=new", "--window-size=1920,1080", "--window-position=-32000,-32000",
  "--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding",
  "--enable-gpu", "--mute-audio", "--no-first-run", "--no-default-browser-check");
const driver = await new Builder().forBrowser("chrome").setChromeOptions(options).build();
try {
  await driver.manage().setTimeouts({ implicit: 0, pageLoad: 5000, script: 1000 });
  await driver.get("data:text/html,<title>Headless recovery check</title><h1>Headless recovery check</h1><p>No advertised site or account is used.</p>");
  await driver.wait(async () => await driver.getTitle() === "Headless recovery check", 5000);
  await driver.sendDevToolsCommand("Page.setWebLifecycleState", { state: "frozen" });
  let suspensionTimeout = false;
  try { await readViewtraderState(driver); }
  catch (error) {
    if (!(error instanceof seleniumError.ScriptTimeoutError)) throw error;
    suspensionTimeout = true;
  }
  await driver.sendDevToolsCommand("Page.setWebLifecycleState", { state: "active" });
  console.log(`Lifecycle suspension caused a read timeout: ${suspensionTimeout}`);
  // Inject a never resolving evaluation in this anonymous fixture only. ChromeDriver, not a mock,
  // must produce the same ScriptTimeoutError as the reported log. No production reader is modified.
  let refreshes = 0;
  const delayed = new Proxy(driver, { get(target, property) {
    if (property === "executeScript") return (script: string, ...args: unknown[]) => target.executeScript(`
      if(document.documentElement.dataset.delayRead==='yes') {
        document.documentElement.dataset.delayRead='no';
        return new Promise(()=>{});
      }
      ${script}`, ...args);
    if (property === "navigate") return () => ({ refresh: async () => { refreshes++; throw new Error("Unexpected refresh"); } });
    const value = Reflect.get(target, property);
    return typeof value === "function" ? value.bind(target) : value;
  } }) as WebDriver;
  const delayRead = () => driver.executeScript("document.documentElement.dataset.delayRead='yes'");
  await delayRead();
  await assert.rejects(readViewtraderState(delayed), seleniumError.ScriptTimeoutError);
  await delayRead();
  const context = { options: { headless: true }, signal: controller.signal,
    log: (line: string) => { logs.push(line); console.log(line); },
    sleep: (ms: number) => sleep(controller.signal, ms) } as unknown as AutomationContext;
  const state = await readViewtraderPlayerState(context, delayed);
  assert.equal(state.surface, "other");
  assert.equal(await driver.getTitle(), "Headless recovery check");
  assert.ok(logs.some(line => line.includes("state reads recovered")));
  assert.equal(refreshes, 0);
  const directory = resolve("output/viewtrader");
  await mkdir(directory, { recursive: true });
  await writeFile(resolve(directory, "headless-recovery.json"), JSON.stringify({
    browserVersion: (await driver.getCapabilities()).get("browserVersion"), suspensionTimeout,
    fault: "unresolved browser evaluation", actualScriptTimeout: true, originalIncidentReproduced: false,
    recovered: true, refreshes, isolatedProfile: true, advertisedSitesOpened: 0, logs,
  }, null, 2));
  await writeFile(resolve(directory, "headless-recovery.png"), Buffer.from(await driver.takeScreenshot(), "base64"));
  console.log("Actual headless read timeout recovered through the production reader without refresh, Skip, or account access");
} finally {
  await driver.sendDevToolsCommand("Page.setWebLifecycleState", { state: "active" }).catch(() => undefined);
  await driver.quit();
}
