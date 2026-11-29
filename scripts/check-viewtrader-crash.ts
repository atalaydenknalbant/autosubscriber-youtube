import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Builder } from "selenium-webdriver";
import chrome from "selenium-webdriver/chrome.js";
import { configureViewtraderExtension } from "../automation/viewtrader-extension.js";
import { recoverViewtraderTab } from "../automation/viewtrader-browser.js";
import { sleep } from "../automation/runtime.js";
import type { AutomationContext } from "../automation/types.js";

const options = new chrome.Options();
options.setPageLoadStrategy("none");
configureViewtraderExtension(options);
options.addArguments("--headless=new", "--window-size=1920,1080", "--no-first-run", "--no-default-browser-check");
const driver = await new Builder().forBrowser("chrome").setChromeOptions(options).build() as chrome.Driver;
const fixture = "data:text/html,<title>Renderer recovery check</title><h1>Renderer recovery check</h1>";
try {
  await driver.manage().setTimeouts({ implicit: 0, pageLoad: 5000, script: 1000 });
  await driver.get(fixture);
  await driver.wait(async () => await driver.getTitle() === "Renderer recovery check", 5000);
  const handle = await driver.getWindowHandle();
  const beforeRect = await driver.manage().window().getRect();
  const beforeSession = (await driver.getSession()).getId();
  try { await driver.sendDevToolsCommand("Page.crash", {}); }
  catch (error) { if (!/tab crashed/i.test(String(error))) throw error; }
  await assert.rejects(driver.executeScript("return document.title"), /tab crashed/i);
  const controller = new AbortController(), logs: string[] = [];
  const context = { options: { siteId: "viewtrader", headless: true }, signal: controller.signal,
    log: (line: string) => { logs.push(line); console.log(line); }, sleep: (ms: number) => sleep(controller.signal, ms) } as unknown as AutomationContext;
  const replacement = await recoverViewtraderTab(context, driver, handle);
  await driver.get(fixture);
  await driver.wait(async () => await driver.getTitle() === "Renderer recovery check", 5000);
  assert.deepEqual(await driver.getAllWindowHandles(), [replacement]);
  const afterRect = await driver.manage().window().getRect();
  assert.equal(afterRect.width, beforeRect.width);
  assert.equal(afterRect.height, beforeRect.height);
  assert.equal((await driver.getSession()).getId(), beforeSession);
  const report = { browserVersion: (await driver.getCapabilities()).get("browserVersion"),
    forcedRendererCrash: true, productionRecovery: true, replacementRecovered: replacement !== handle,
    viewportUnchanged: true, sessionPreserved: true, tabCount: 1, logs,
    viewport: afterRect, isolatedProfile: true, advertisedSitesOpened: 0 };
  await mkdir(resolve("output/viewtrader"), { recursive: true });
  await writeFile(resolve("output/viewtrader/crash-recovery.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} finally { await driver.quit().catch(() => undefined); }
