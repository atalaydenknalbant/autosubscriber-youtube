import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import type { WebDriver, WebElement } from "selenium-webdriver";
import chrome from "selenium-webdriver/chrome.js";
import { CancelledError } from "../runtime.js";
import { classifyViewtraderPlayer, readViewtraderState, viewtraderLoginUrl, viewtraderYouTubeUrl,
  type ViewtraderSnapshot } from "../viewtrader-state.js";
import { configureViewtraderExtension, prepareViewtraderExtension, validateViewtraderExtension, VIEWTRADER_EXTENSION_ID } from "../viewtrader-extension.js";
import { connectViewtrader, loginViewtrader, monitorViewtrader, startViewtraderWatch } from "../sites/viewtrader.js";
import { parseWorkerOptions } from "../worker.js";
import type { AutomationContext } from "../types.js";
import { sites } from "../../src/lib/sites.js";
import { defaultConfig, missingConfigKeys } from "../../src/lib/config.js";

const missingBundle = existsSync(resolve("extensions/viewtrader-integrity.json")) ? false : "Local Viewtrader bundle not supplied";

function snapshot(overrides: Partial<ViewtraderSnapshot> = {}): ViewtraderSnapshot {
  return { url: "https://www.youtube.com/watch?v=test", surface: "youtube", authenticated: false,
    extensionVersion: null, account: "viewer", accountLines: [], usernameInput: null, passwordInput: null,
    loginButton: null, connectButton: null, confirmButton: null, watchButton: null, adSkipButton: null,
    stopButton: null, menuContent: null, menuStopButton: null, watchActive: false, playerError: "", playback: null,
    menuButton: null, menuOpen: false, connectionConfirmed: false, error: "", dockVisible: true,
    mode: "Watching videos", result: "", message: "Watch this video", status: "Watching", credits: 10,
    elapsed: 0, required: 30, videoId: "test", title: "Test video", ...overrides };
}
function fixture() {
  const controller = new AbortController(), logs: string[] = [];
  const context = { options: { debugScreenshots: false }, config: { viewtraderUsername: "viewer", viewtraderPassword: "test-password" },
    signal: controller.signal, log: (line: string) => { logs.push(line); }, sleep: async () => undefined } as unknown as AutomationContext;
  return { controller, logs, context };
}
async function copyViewtraderBundle(destination: string): Promise<void> {
  await mkdir(destination, { recursive: true });
  for (const name of ["viewtrader", "viewtrader.crx", "viewtrader-integrity.json"]) {
    await cp(resolve("extensions", name), join(destination, name), { recursive: true });
  }
}

test("only the native View validated receipt confirms a Viewtrader view", () => {
  assert.equal(classifyViewtraderPlayer(snapshot({ elapsed: 30 })), "watching");
  assert.equal(classifyViewtraderPlayer(snapshot({ credits: 12 })), "watching");
  assert.equal(classifyViewtraderPlayer(snapshot({ result: "View validated" })), "validated");
  for (const result of ["Skipped", "Already done", "Not validated"]) assert.equal(classifyViewtraderPlayer(snapshot({ result })), "skipped");
  assert.equal(classifyViewtraderPlayer(snapshot({ result: "No campaigns available right now" })), "waiting");
  assert.equal(classifyViewtraderPlayer(snapshot({ result: "Can't continue" })), "failed");
  assert.equal(classifyViewtraderPlayer(snapshot({ mode: "Liking videos" })), "wrong_mode");
  assert.equal(classifyViewtraderPlayer(snapshot({ mode: "", result: "View validated" })), "loading");
  assert.equal(classifyViewtraderPlayer(snapshot({ dockVisible: false, message: "No videos" })), "loading");
});

test("an unrelated origin cannot supply Viewtrader controls or a completion receipt", async () => {
  const driver = { executeScript: async (script: string) => runInNewContext(`(function(){${script}})()`, {
    location: new URL("https://www.youtube.com.evil.example/watch?v=test"),
  }) } as unknown as WebDriver;
  const state = await readViewtraderState(driver);
  assert.equal(state.surface, "other");
  assert.equal(state.watchButton, null);
  assert.equal(classifyViewtraderPlayer(state), "loading");
});

test("the ad reader scopes Skip to the YouTube player and ignores advertiser actions", async () => {
  const button = (label: string, disabled = false) => ({ innerText: label, disabled,
    getClientRects: () => [{}], checkVisibility: () => true, getAttribute: () => null });
  const skip = button("Skip"), advertisement = button("Play now"), disabled = button("Skip ad", true);
  let buttons = [skip, advertisement, disabled];
  const document = { title: "Test", getElementById: () => null,
    querySelectorAll: (selector: string) => selector === "#movie_player button" ? buttons : [] };
  const driver = { executeScript: async (script: string) => runInNewContext(`(function(){${script}})()`, {
    document, location: new URL("https://www.youtube.com/watch?v=test"), URLSearchParams,
  }) } as unknown as WebDriver;
  assert.equal((await readViewtraderState(driver)).adSkipButton, skip);
  buttons = [advertisement, disabled];
  assert.equal((await readViewtraderState(driver)).adSkipButton, null);
});

test("native login uses configured credentials and does not resubmit an authenticated session", async () => {
  const f = fixture(), actions: string[] = [];
  let submitted = false;
  const input = (name: string) => ({ clear: async () => undefined,
    sendKeys: async (value: string) => { actions.push(`${name}:${value}`); } }) as unknown as WebElement;
  const driver = { get: async (url: string) => { assert.equal(url, viewtraderLoginUrl); },
    executeScript: async () => snapshot({ surface: "site", authenticated: submitted,
      usernameInput: input("username"), passwordInput: input("password"),
      loginButton: { click: async () => { submitted = true; } } as unknown as WebElement }),
  } as unknown as WebDriver;
  await loginViewtrader(f.context, driver);
  await loginViewtrader(f.context, driver);
  assert.deepEqual(actions, ["username:viewer", "password:test-password"]);
});

function menuFixture(connectedInitially: boolean, account = "viewer") {
  const f = fixture();
  let connected = connectedInitially, menuOpen = false, started = false, current = "main", confirmed = 0, connects = 0;
  const handles = new Set(["main"]);
  const watch = { click: async () => { started = true; menuOpen = false; } } as unknown as WebElement;
  const menu = { click: async () => { menuOpen = !menuOpen; } } as unknown as WebElement;
  const connect = { click: async () => { connects += 1; handles.add("connection"); } } as unknown as WebElement;
  const confirm = { click: async () => { confirmed += 1; connected = true; } } as unknown as WebElement;
  const driver = { get: async (url: string) => { assert.equal(url, viewtraderYouTubeUrl); },
    getWindowHandle: async () => current, getAllWindowHandles: async () => [...handles],
    switchTo: () => ({ window: async (handle: string) => { assert.ok(handles.has(handle)); current = handle; } }),
    close: async () => { assert.equal(current, "connection"); handles.delete(current); },
    executeScript: async () => current === "connection" ? snapshot({ surface: "site",
      url: "https://viewtrader.net/ext/connect?state=test", accountLines: [account], confirmButton: confirm }) :
      snapshot({ url: viewtraderYouTubeUrl, account, menuButton: menu, menuOpen,
        connectButton: menuOpen && !connected ? connect : null, watchButton: menuOpen && connected ? watch : null,
        dockVisible: started }),
  } as unknown as WebDriver;
  return { ...f, driver, handles, counts: () => ({ confirmed, connects, started }) };
}

test("the official YouTube menu connects once, preserves its tab, and starts only Watch", async () => {
  const f = menuFixture(false);
  await connectViewtrader(f.context, f.driver);
  assert.deepEqual(f.counts(), { confirmed: 1, connects: 1, started: false });
  assert.deepEqual([...f.handles], ["main"]);
  assert.equal(await startViewtraderWatch(f.context, f.driver), "main");
  assert.equal(f.counts().started, true);
});

test("an already connected extension is reused without reopening account approval", async () => {
  const f = menuFixture(true);
  await connectViewtrader(f.context, f.driver);
  assert.deepEqual(f.counts(), { confirmed: 0, connects: 0, started: false });
});

test("a different website or extension account never starts watching or gets approved", async () => {
  for (const connected of [false, true]) {
    const f = menuFixture(connected, "another-user");
    await assert.rejects(connectViewtrader(f.context, f.driver), /different account|does not match/);
    assert.equal(f.counts().confirmed, 0);
    assert.equal(f.counts().started, false);
  }
});

test("completion countdown updates do not double count and skipped tasks remain uncounted", async () => {
  const f = fixture();
  const states = [snapshot(), snapshot({ elapsed: 30 }),
    snapshot({ result: "View validated", credits: 11, message: "View validated. Next campaign in 4 s" }),
    snapshot({ result: "View validated", credits: 11, message: "View validated. Next campaign in 3 s" }),
    snapshot({ result: "Not validated", credits: 11, videoId: "next" }),
    snapshot({ result: "No campaigns available right now", credits: 11 })];
  const driver = { switchTo: () => ({ window: async () => undefined }), executeScript: async () => states.shift() } as unknown as WebDriver;
  f.context.sleep = async () => { if (!states.length) f.controller.abort(); };
  await assert.rejects(monitorViewtrader(f.context, driver, "main"), CancelledError);
  assert.equal(f.logs.filter(line => line.includes("View validated by the official extension")).length, 1);
  assert.ok(f.logs.some(line => line.includes("Confirmed views: 1")));
  assert.ok(f.logs.some(line => line.includes("not counted as completed")));
  assert.ok(f.logs.some(line => line.includes("native player is retrying")));
});

test("wallet changes alone never become confirmed views", async () => {
  const f = fixture();
  const states = [snapshot(), snapshot({ credits: 12 })];
  const driver = { switchTo: () => ({ window: async () => undefined }), executeScript: async () => states.shift() } as unknown as WebDriver;
  f.context.sleep = async () => { if (!states.length) f.controller.abort(); };
  await assert.rejects(monitorViewtrader(f.context, driver, "main"), CancelledError);
  assert.ok(!f.logs.some(line => line.includes("Confirmed views:")));
  assert.ok(f.logs.some(line => line.includes("no additional completed view was inferred")));
});

test("native ad Skip is used only while the extension reports an ad, never as a completed view", async () => {
  const f = fixture();
  let clicks = 0;
  const button = { click: async () => { clicks += 1; } } as unknown as WebElement;
  const states = [snapshot({ adSkipButton: button }), snapshot({ status: "Ad playing", adSkipButton: button })];
  const driver = { switchTo: () => ({ window: async () => undefined }), executeScript: async () => states.shift() } as unknown as WebDriver;
  f.context.sleep = async () => { if (!states.length) f.controller.abort(); };
  await assert.rejects(monitorViewtrader(f.context, driver, "main"), CancelledError);
  assert.equal(clicks, 1);
  assert.ok(!f.logs.some(line => line.includes("Confirmed views:")));
});

test("a long progressing view and the native empty queue retries are not interrupted", async t => {
  const f = fixture();
  let time = 0, reads = 0, reloads = 0;
  t.mock.method(Date, "now", () => time);
  const driver = { switchTo: () => ({ window: async () => undefined }),
    executeScript: async () => ++reads < 240 ? snapshot({ required: 600, elapsed: reads }) :
      snapshot({ result: "No campaigns available right now" }),
    navigate: () => ({ refresh: async () => { reloads += 1; } }),
  } as unknown as WebDriver;
  f.context.sleep = async ms => { time += ms; if (reads > 480) f.controller.abort(); };
  await assert.rejects(monitorViewtrader(f.context, driver, "main"), CancelledError);
  assert.equal(reloads, 0);
});

test("a blank player has bounded recovery and never becomes an empty queue", async t => {
  const f = fixture();
  let time = 0, reloads = 0;
  t.mock.method(Date, "now", () => time);
  const driver = { switchTo: () => ({ window: async () => undefined }),
    executeScript: async () => snapshot({ dockVisible: false }),
    navigate: () => ({ refresh: async () => { reloads += 1; } }),
  } as unknown as WebDriver;
  f.context.sleep = async ms => { time += ms; };
  await assert.rejects(monitorViewtrader(f.context, driver, "main"), /stopped progressing after 2 reloads/);
  assert.equal(reloads, 2);
  assert.ok(!f.logs.some(line => line.includes("No campaigns available")));
});

test("the reported persistent ad state reloads after 120 seconds instead of waiting forever", async t => {
  const f = fixture();
  let time = 0;
  const reloadTimes: number[] = [];
  t.mock.method(Date, "now", () => time);
  const driver = { switchTo: () => ({ window: async () => undefined }),
    executeScript: async () => snapshot({ elapsed: 0, required: 124, status: "Ad playing" }),
    navigate: () => ({ refresh: async () => { reloadTimes.push(time); } }),
  } as unknown as WebDriver;
  f.context.sleep = async ms => { time += ms; };
  await assert.rejects(monitorViewtrader(f.context, driver, "main"), /stopped progressing after 2 reloads/);
  assert.deepEqual(reloadTimes, [121_000, 242_000]);
  assert.ok(f.logs.some(line => line.includes("Ad state stayed unchanged for 120 seconds")));
  assert.ok(!f.logs.some(line => line.includes("Confirmed views:")));
});

test("an ad that ends before the watchdog limit does not interrupt subsequent genuine viewing", async t => {
  const f = fixture();
  let time = 0, reloads = 0;
  t.mock.method(Date, "now", () => time);
  const driver = { switchTo: () => ({ window: async () => undefined }),
    executeScript: async () => time < 90_000 ? snapshot({ status: "Ad playing" }) :
      snapshot({ elapsed: (time - 90_000) / 1000, required: 600 }),
    navigate: () => ({ refresh: async () => { reloads += 1; } }),
  } as unknown as WebDriver;
  f.context.sleep = async ms => { time += ms; if (time > 180_000) f.controller.abort(); };
  await assert.rejects(monitorViewtrader(f.context, driver, "main"), CancelledError);
  assert.equal(reloads, 0);
});

test("genuine viewing progress restores the consecutive recovery budget", async t => {
  const f = fixture();
  let time = 0, reloads = 0, selections = 0;
  t.mock.method(Date, "now", () => time);
  const driver = { switchTo: () => ({ window: async () => { selections += 1; } }),
    executeScript: async () => snapshot({ elapsed: reloads * 10, required: 600 }),
    navigate: () => ({ refresh: async () => { reloads += 1; } }),
  } as unknown as WebDriver;
  f.context.sleep = async ms => { time += ms; if (reloads === 3) f.controller.abort(); };
  await assert.rejects(monitorViewtrader(f.context, driver, "main"), CancelledError);
  assert.equal(reloads, 3);
  assert.equal(selections, 1);
});

test("Stop prevents login, connection, or Watch actions", async () => {
  const f = menuFixture(true);
  f.controller.abort();
  await assert.rejects(loginViewtrader(f.context, f.driver), CancelledError);
  await assert.rejects(connectViewtrader(f.context, f.driver), CancelledError);
  assert.equal(f.counts().started, false);
});

test("the extension uses the supported pipe and BiDi configuration without disabling browser protections", () => {
  const options = new chrome.Options();
  configureViewtraderExtension(options);
  assert.equal(options.get("webSocketUrl"), true);
  const args = (options.get("goog:chromeOptions") as { args: string[] }).args;
  assert.ok(args.includes("--remote-debugging-pipe"));
  assert.ok(args.includes("--enable-unsafe-extension-debugging"));
  assert.ok(!args.some(arg => /disable-web-security|ignore-certificate-errors|load-extension=/.test(arg)));
});

test("the local CRX and unpacked files match their pinned identity and hashes", { skip: missingBundle }, async () => {
  const bundle = await validateViewtraderExtension(resolve("extensions"));
  assert.equal(bundle.id, VIEWTRADER_EXTENSION_ID);
  assert.equal(bundle.version, "3.0.3");
});

test("a changed extension file is rejected before installation", { skip: missingBundle }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "viewtrader-bundle-test-"));
  try {
    await copyViewtraderBundle(directory);
    await writeFile(join(directory, "viewtrader", "src", "site.js"), "corrupt test fixture");
    await assert.rejects(validateViewtraderExtension(directory), /file failed validation/);
  } finally {
    assert.equal(dirname(directory), resolve(tmpdir()));
    assert.ok(basename(directory).startsWith("viewtrader-bundle-test-"));
    await rm(directory, { recursive: true, force: true });
  }
});

test("portable extraction changes do not change Chrome's persistent extension path", { skip: missingBundle }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "viewtrader-cache-test-"));
  try {
    const resources1 = join(directory, "resources1"), resources2 = join(directory, "resources2");
    await copyViewtraderBundle(resources1);
    await copyViewtraderBundle(resources2);
    const f = fixture();
    f.context.options.runtimeRoot = join(directory, "app-data");
    const first = await prepareViewtraderExtension(f.context, resources1);
    const second = await prepareViewtraderExtension(f.context, resources2);
    assert.equal(first.directory, second.directory);
    assert.ok(first.directory.startsWith(resolve(f.context.options.runtimeRoot)));
    await writeFile(join(first.directory, "src", "site.js"), "corrupt cached fixture");
    assert.equal((await prepareViewtraderExtension(f.context, resources2)).directory, first.directory);
    await validateViewtraderExtension(second.root);
  } finally {
    assert.equal(dirname(directory), resolve(tmpdir()));
    assert.ok(basename(directory).startsWith("viewtrader-cache-test-"));
    await rm(directory, { recursive: true, force: true });
  }
});

test("Viewtrader is registered and the extension is included without local credentials or profiles", async () => {
  const site = sites.find(item => item.id === "viewtrader")!;
  assert.equal(site.defaultHeadless, false);
  assert.deepEqual(missingConfigKeys(defaultConfig, site.requiredConfigKeys), ["viewtrader_username", "viewtrader_password"]);
  assert.equal(parseWorkerOptions(["--site", "viewtrader", "--config", "config.ini", "--runtime-root", "App"]).siteId, "viewtrader");
  const pkg = JSON.parse(await readFile(resolve("package.json"), "utf8"));
  assert.ok(pkg.build.extraResources.some((item: { from: string; to: string }) => item.from === "extensions" && item.to === "extensions"));
  assert.ok(!pkg.build.files.some((item: string) => item.includes("release/config.ini") || item.includes("browser_profiles")));
  const template = await readFile(resolve("config.default.ini"), "utf8");
  assert.match(template, /^viewtrader_username=CHANGE_ME$/m);
  assert.match(template, /^viewtrader_password=CHANGE_ME$/m);
});
