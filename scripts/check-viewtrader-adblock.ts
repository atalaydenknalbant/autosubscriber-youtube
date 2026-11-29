import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { Builder, type WebDriver } from "selenium-webdriver";
import chrome from "selenium-webdriver/chrome.js";
import { disableAdblockExtension, installAdblockExtension, prepareAdblockExtension, UBLOCK_EXTENSION_ID } from "../automation/adblock-extension.js";
import { configureViewtraderExtension, installViewtraderExtension, VIEWTRADER_EXTENSION_VERSION } from "../automation/viewtrader-extension.js";
import type { AutomationContext } from "../automation/types.js";

let adRequests = 0, contentRequests = 0, port = 0;
const server = createServer((request, response) => {
  response.setHeader("Cache-Control", "no-store");
  if (request.url?.startsWith("/pagead/js/adsbygoogle.js")) {
    adRequests += 1;
    response.writeHead(200, { "Content-Type": "text/javascript" });
    response.end("window.adProbe=true;");
    return;
  }
  if (request.url === "/content.js") {
    contentRequests += 1;
    response.writeHead(200, { "Content-Type": "text/javascript" });
    response.end("document.getElementById('content-state').textContent='Content loaded';");
    return;
  }
  response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  response.end(`<html><body><h1>Local ad blocking check</h1><p id="content-state">Loading</p><p id="ad-state">Loading</p>
    <script src="/content.js"></script>
    <script src="http://pagead2.googlesyndication.com:${port}/pagead/js/adsbygoogle.js?probe=${Date.now()}"
      onload="document.getElementById('ad-state').textContent='Ad loaded'"
      onerror="document.getElementById('ad-state').textContent='Ad blocked'"></script></body></html>`);
});
await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
assert.ok(address && typeof address !== "string");
port = address.port;
const logs: string[] = [];
const context = { options: { runtimeRoot: resolve("release") }, signal: new AbortController().signal,
  log: (line: string) => { logs.push(line); console.log(line); } } as unknown as AutomationContext;
let driver: WebDriver | undefined;
try {
  const bundle = await prepareAdblockExtension(context);
  const options = new chrome.Options().setPageLoadStrategy("eager");
  configureViewtraderExtension(options);
  options.addArguments("--headless=new", "--no-first-run", "--no-default-browser-check", "--disable-background-networking",
    "--host-resolver-rules=MAP pagead2.googlesyndication.com 127.0.0.1", "--no-proxy-server");
  driver = await new Builder().forBrowser("chrome").setChromeOptions(options).build();
  const browser = driver;
  await browser.manage().setTimeouts({ implicit: 0, pageLoad: 20_000, script: 10_000 });
  async function probe() {
    await browser.get(`http://127.0.0.1:${port}/fixture`);
    await browser.wait(async () => browser.executeScript("return document.getElementById('ad-state')?.textContent!=='Loading'"), 10_000);
    return browser.executeScript<{ ad: string; content: string }>(
      "return {ad:document.getElementById('ad-state').textContent,content:document.getElementById('content-state').textContent}");
  }
  const baseline = await probe();
  assert.equal(baseline.ad, "Ad loaded");
  assert.equal(adRequests, 1);
  await installAdblockExtension(context, browser, bundle);
  await installViewtraderExtension(context, browser);
  const blocked = await probe();
  assert.equal(blocked.ad, "Ad blocked");
  assert.equal(blocked.content, "Content loaded");
  assert.equal(adRequests, 1);
  const directory = resolve("output/adblock");
  await mkdir(directory, { recursive: true });
  await writeFile(resolve(directory, "blocked.png"), Buffer.from(await browser.takeScreenshot(), "base64"));
  await browser.get(`chrome-extension://${UBLOCK_EXTENSION_ID}/dashboard.html`);
  const mode = await browser.wait(async () => browser.executeScript<string | null>(
    "return document.querySelector('input[name=filteringMode]:checked')?.value||null"), 10_000);
  assert.equal(mode, "2");
  await browser.get("https://viewtrader.net/login");
  const extension = await browser.wait(async () => browser.executeScript<string | null>(
    "return document.getElementById('username') && document.documentElement.getAttribute('data-vt-extension')"), 10_000);
  assert.equal(extension, VIEWTRADER_EXTENSION_VERSION);
  await disableAdblockExtension(context, browser);
  const disabled = await probe();
  assert.equal(disabled.ad, "Ad loaded");
  assert.equal(adRequests, 2);
  await disableAdblockExtension(context, browser);
  await writeFile(resolve(directory, "smoke.json"), JSON.stringify({
    browserVersion: (await browser.getCapabilities()).get("browserVersion"), blockerVersion: bundle.version,
    filteringMode: mode, baseline, blocked, disabled, adRequests, contentRequests, viewtraderExtension: extension,
    scope: "Isolated Chrome profile. The advertising hostname resolves to the controlled loopback server. No advertising payload or Viewtrader task was fetched. Public Viewtrader login compatibility was checked.", logs,
  }, null, 2));
  console.log(JSON.stringify({ passed: true, report: resolve(directory, "smoke.json") }));
} finally {
  try { await driver?.quit(); }
  finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}
