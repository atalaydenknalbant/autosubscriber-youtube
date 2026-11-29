import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Builder } from "selenium-webdriver";
import chrome from "selenium-webdriver/chrome.js";
import { configureViewtraderExtension, installViewtraderExtension, VIEWTRADER_EXTENSION_VERSION } from "../automation/viewtrader-extension.js";
import type { AutomationContext } from "../automation/types.js";

const logs: string[] = [];
const options = new chrome.Options().setPageLoadStrategy("eager");
configureViewtraderExtension(options);
options.addArguments("--headless=new", "--no-first-run", "--no-default-browser-check");
const driver = await new Builder().forBrowser("chrome").setChromeOptions(options).build();
try {
  await driver.manage().setTimeouts({ pageLoad: 30_000, script: 10_000, implicit: 0 });
  const context = { options: { runtimeRoot: resolve("release") }, signal: new AbortController().signal,
    log: (line: string) => { logs.push(line); console.log(line); } } as unknown as AutomationContext;
  await installViewtraderExtension(context, driver);
  await driver.get("https://viewtrader.net/login");
  const version = await driver.wait(async () => driver.executeScript<string | null>(
    "return document.documentElement.getAttribute('data-vt-extension')"), 10_000);
  assert.equal(version, VIEWTRADER_EXTENSION_VERSION);
  const capabilities = await driver.getCapabilities();
  const root = resolve("output/viewtrader");
  await mkdir(root, { recursive: true });
  await writeFile(resolve(root, "extension-smoke.json"), JSON.stringify({
    browserVersion: capabilities.get("browserVersion"), extensionVersion: version,
    url: await driver.getCurrentUrl(), privatePipe: true, temporaryProfile: true, headless: true, logs,
  }, null, 2));
  await writeFile(resolve(root, "extension-smoke.png"), Buffer.from(await driver.takeScreenshot(), "base64"));
  console.log("Viewtrader extension injected successfully in regular Chrome");
} finally { await driver.quit(); }
