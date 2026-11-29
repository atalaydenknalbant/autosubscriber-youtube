import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { Builder, type WebDriver } from "selenium-webdriver";
import chrome from "selenium-webdriver/chrome.js";
import { anyweblinkViewerUrl, readAnyWeblinkState, type AnyWeblinkSnapshot } from "../automation/anyweblink-state.js";
import { openAnyWeblinkPage, READ_NATIVE_SKIP, skipAnyWeblinkSite } from "../automation/sites/anyweblink.js";
import type { AutomationContext } from "../automation/types.js";

const logs: string[] = [], requests: string[] = [];
const controller = new AbortController();
const html = `<html><body><div id="bar-left">
<a class="user-pill" href="https://anyweblink.com/autosurf/profile.php">Local fixture</a>
<span class="credits-pill">366.4 Credits</span></div>
<div id="bar-right"><span id="countdown">0s</span>
<a class="btn-skip" href="https://anyweblink.com/autosurf/surf.php?action=skip&site_id=386">Skip</a></div>
<iframe id="frame" srcdoc="Local content only"></iframe>
<script>
window.fixtureSkips=0;
document.querySelector('.btn-skip').addEventListener('click',event=>{
  event.preventDefault();
  window.fixtureSkips++;
  document.querySelector('.btn-skip').href='https://anyweblink.com/autosurf/surf.php?action=skip&site_id=737';
  document.getElementById('countdown').textContent='20s';
});
</script>
<script src="/blocking.js"></script></body></html>`;
const server = createServer((request, response) => {
  requests.push(request.url ?? "");
  if (request.url === "/blocking.js") {
    const timer = setTimeout(() => response.end(""), 60_000);
    timer.unref();
    response.on("close", () => clearTimeout(timer));
    return;
  }
  response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  response.end(html);
});
await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
assert.ok(address && typeof address !== "string");
const fixtureUrl = `http://127.0.0.1:${address.port}/viewer`;
let driver: WebDriver | undefined;
try {
  driver = await new Builder().forBrowser("chrome").setChromeOptions(new chrome.Options()
    .setPageLoadStrategy("eager")
    .addArguments("--headless=new", "--disable-background-networking", "--no-first-run", "--no-default-browser-check"))
    .build();
  await driver.manage().setTimeouts({ implicit: 0, pageLoad: 1000, script: 3000 });
  const actual = driver;
  const cdp = actual as WebDriver & { sendDevToolsCommand(command: string, params: object): Promise<void> };
  let navigations = 0, stoppedLoads = 0;
  // Map only the native URL and returned origin to the loopback fixture. All browser work stays local.
  const fixtureDriver = {
    get: async (url: string) => {
      assert.equal(url, anyweblinkViewerUrl);
      navigations += 1;
      await actual.get(fixtureUrl);
    },
    sendDevToolsCommand: async (command: string, params: object) => {
      assert.equal(command, "Page.stopLoading");
      stoppedLoads += 1;
      await cdp.sendDevToolsCommand(command, params);
    },
    switchTo: () => actual.switchTo(),
    executeScript: async (script: string, ...args: unknown[]) => {
      if (script === READ_NATIVE_SKIP) {
        return actual.executeScript(`return (function(expectedSiteId,location){${script}})(arguments[0],arguments[1]);`,
          args[0], { origin: "https://anyweblink.com", pathname: "/autosurf/surf.php", href: anyweblinkViewerUrl });
      }
      const snapshot = await actual.executeScript<AnyWeblinkSnapshot>(script);
      assert.equal(snapshot.url, fixtureUrl);
      return { ...snapshot, url: anyweblinkViewerUrl };
    },
  } as unknown as WebDriver;
  const context = { options: { siteId: "anyweblink", debugScreenshots: false }, signal: controller.signal,
    log: (line: string) => { logs.push(line); console.log(line); },
    sleep: async (ms: number) => { await new Promise(resolve => setTimeout(resolve, ms)); } } as unknown as AutomationContext;
  await openAnyWeblinkPage(context, fixtureDriver, anyweblinkViewerUrl);
  const state = await readAnyWeblinkState(fixtureDriver);
  assert.equal(state.kind, "surfing");
  assert.equal(state.snapshot.remaining, 0);
  assert.equal(state.snapshot.points, 366.4);
  assert.equal(navigations, 1);
  assert.equal(stoppedLoads, 1);
  assert.ok(logs.some(line => line.includes("load timed out")));
  assert.ok(logs.some(line => line.includes("outer page is usable")));
  assert.ok(!logs.some(line => line.includes("balance increased")));
  const skip = await skipAnyWeblinkSite(context, fixtureDriver, "386");
  assert.equal(skip.kind, "skipped");
  assert.equal(skip.kind === "skipped" && skip.snapshot.siteId, "737");
  assert.equal(skip.kind === "skipped" && skip.snapshot.points, 366.4);
  assert.equal(await actual.executeScript("return window.fixtureSkips"), 1);
  assert.equal((await skipAnyWeblinkSite(context, fixtureDriver, "737")).kind, "changed");
  assert.equal(await actual.executeScript("return window.fixtureSkips"), 1);
  assert.ok(logs.some(line => line.includes("not counted as completed")));
  assert.ok(!logs.some(line => line.includes("Credits balance increased")));
  const report = { timestamp: new Date().toISOString(), browserVersion: (await actual.getCapabilities()).get("browserVersion"),
    fixtureUrl, originMappedAtTestBoundary: true, navigations, stoppedLoads, state: state.kind,
    countdown: state.snapshot.remaining, points: state.snapshot.points, skipOutcome: skip.kind,
    nextSiteId: skip.kind === "skipped" ? skip.snapshot.siteId : null, skipClicks: 1, requests, logs,
    scope: "Real Chrome with a loopback fixture and a deliberately blocked script. No AnyWeblink login, advertised site, completion submission, or live credit collection." };
  const directory = resolve("output/navigation-check");
  await mkdir(directory, { recursive: true });
  await writeFile(resolve(directory, "anyweblink-skip-fallback.json"), JSON.stringify(report, null, 2));
  await writeFile(resolve(directory, "anyweblink-skip-fallback.png"), Buffer.from(await actual.takeScreenshot(), "base64"));
  console.log(JSON.stringify({ report: resolve(directory, "anyweblink-skip-fallback.json"), passed: true }));
} finally {
  try { await driver?.quit(); }
  finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}
