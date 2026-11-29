import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { readFile } from "node:fs/promises";
import { error as seleniumError, type WebDriver, type WebElement } from "selenium-webdriver";
import { classifySwapcoolState, observeSwapcoolTiming, readSwapcoolState, swapcoolCategories, swapcoolCategory, validSwapcoolTarget, type SwapcoolSnapshot, type SwapcoolTask } from "../swapcool-state.js";
import { loginSwapcool, runSwapcoolCategories, runSwapcoolCategory, waitSwapcoolViewing } from "../sites/swapcool.js";
import { sites } from "../../src/lib/sites.js";
import { siteRunner } from "../sites/index.js";
import { parseWorkerOptions } from "../worker.js";
import { parseIni } from "../config.js";
import { defaultConfig } from "../../src/lib/config.js";
import type { AutomationContext } from "../types.js";

const observedPaths = [
  "youtube-views", "youtube-live-viewers", "instagram-views", "instagram-live-viewers",
  "tiktok-views", "tiktok-live-viewers", "twitter-views", "twitter-live-viewers", "reddit-views",
  "facebook-views", "facebook-live-viewers", "pinterest-views", "twitch-live-viewers", "kick-live-viewers",
];
const category = (path = "youtube-views") => swapcoolCategory(`https://swapcool.com/exchange/${path}`)!;
const element = {} as WebElement;
const task = (values: Partial<SwapcoolTask> = {}): SwapcoolTask => ({
  id: "11820", label: "Creator", url: "https://youtu.be/QIrXbEvm-jo", viewButton: element, viewVisible: true,
  confirmButton: element, confirmVisible: false, confirmEnabled: true, confirmAction: "confirmFollow('11820')",
  skipButton: element, liveSeconds: 0, chunkSeconds: 0, liveActive: false, liveRemaining: null, ...values,
});
const snapshot = (values: Partial<SwapcoolSnapshot> = {}): SwapcoolSnapshot => ({
  url: category().url, text: "", cardText: "", loggedIn: true, loginRequired: false,
  points: 65, alert: "", task: null, timing: null, ...values,
});
const context = (values: Partial<AutomationContext> = {}) => ({
  options: { siteId: "swapcool", debugScreenshots: false }, signal: new AbortController().signal,
  config: { swapcoolEmail: "account@example.com", swapcoolPassword: "test-password" },
  log: () => undefined, sleep: async () => undefined, ...values,
}) as AutomationContext;

test("Swapcool registers in the GUI, runner, and CLI with separate login fields", () => {
  const site = sites.find(entry => entry.id === "swapcool")!;
  assert.ok(site.requiredConfigKeys.includes("swapcool_email"));
  assert.ok(site.requiredConfigKeys.includes("swapcool_password"));
  assert.equal(typeof siteRunner("swapcool"), "function");
  assert.equal(parseWorkerOptions(["--site", "swapcool", "--config", "config.ini", "--runtime-root", "."]).siteId, "swapcool");
});

test("both packaged and browser default configurations contain only placeholder Swapcool credentials", async () => {
  const bundled = parseIni(await readFile(new URL("../../config.default.ini", import.meta.url), "utf8"));
  const browser = parseIni(defaultConfig);
  for (const values of [bundled, browser]) {
    assert.equal(values.swapcool_email, "CHANGE_ME");
    assert.equal(values.swapcool_password, "CHANGE_ME");
  }
});

test("all 14 observed viewing categories are included without engagement actions", () => {
  const links = observedPaths.map(path => category(path).url);
  const result = swapcoolCategories([...links, ...links, "https://swapcool.com/exchange/youtube-likes", "https://swapcool.com/exchange/twitch-followers"]);
  assert.equal(result.length, 14);
  assert.equal(result.filter(entry => entry.live).length, 7);
  assert.deepEqual(new Set(result.map(entry => entry.url)), new Set(links));
  assert.ok(result.slice(0, 7).every(entry => !entry.live));
  for (const platform of ["instagram", "tiktok", "twitch", "kick"]) assert.ok(result.some(entry => entry.platform === platform));
});

test("category and target validation rejects unrelated actions and lookalike domains", () => {
  for (const link of ["https://other.example/exchange/youtube-views", "https://swapcool.com/exchange/youtube-subscribers", "https://swapcool.com/exchange/instagram-comments", "https://swapcool.com/exchange/twitch-views"]) assert.equal(swapcoolCategory(link), null);
  assert.ok(validSwapcoolTarget(category("tiktok-views"), "https://vt.tiktok.com/clip/"));
  assert.ok(validSwapcoolTarget(category("twitter-views"), "https://x.com/user/status/1"));
  assert.ok(validSwapcoolTarget(category("kick-live-viewers"), "https://kick.com/channel"));
  for (const url of ["https://youtube.com.evil.example/video", "https://evil.example/?url=youtube.com", "javascript:alert(1)", "http://youtube.com/watch?v=1"]) assert.equal(validSwapcoolTarget(category(), url), false);
});

test("missing or loading cards are not called empty; only the observed empty message ends a queue", () => {
  for (const text of ["", "Loading...", "Unexpected error occurred. Try again.", "You did not finish the action correctly. Try again."]) assert.equal(classifySwapcoolState(snapshot({ text })).kind, "pending");
  const text = "No profiles available for Kick Live Viewers right now.\nYou've seen all profiles in this category. Other exchange types may still have profiles you can earn points from.";
  assert.equal(classifySwapcoolState(snapshot({ url: category("kick-live-viewers").url, text })).kind, "empty");
  assert.equal(classifySwapcoolState(snapshot({ text, task: task() })).kind, "task");
  assert.equal(classifySwapcoolState(snapshot({ text, loginRequired: true })).kind, "login_required");
  assert.equal(classifySwapcoolState(snapshot({ text, loggedIn: false })).kind, "pending");
  assert.equal(classifySwapcoolState(snapshot({ text, hasViewControl: true })).kind, "pending");
});

test("the DOM snapshot uses exact wallet points instead of a rounded K label", async () => {
  const wallet = { getClientRects: () => [{}], getAttribute: () => "1250" };
  const driver = { executeScript: async (script: string) => runInNewContext(`(function(){${script}})()`, {
    location: { href: category().url }, window: {},
    document: { body: { innerText: "No profiles available for YouTube Views right now." }, getElementById: (id: string) => id === "amount_points" ? wallet : null },
  }) } as unknown as WebDriver;
  const state = await readSwapcoolState(driver);
  assert.equal(state.kind, "empty");
  assert.equal(state.snapshot.points, 1250);
});

test("duration observers preserve the original timer calls and bind durations to the current task", async () => {
  let id = "11820";
  const calls: unknown[][] = [];
  const window = {
    startExchangeCountdown: (...args: unknown[]) => { calls.push(args); return "countdown"; },
    startLiveWatchTimer: (...args: unknown[]) => { calls.push(args); return "live"; },
  } as Record<string, any>;
  const document = { querySelector: () => ({ getAttribute: () => `startLiveWatch('${id}')` }) };
  const driver = { executeScript: async (script: string) => runInNewContext(`(function(){${script}})()`, { window, document }) } as unknown as WebDriver;
  assert.equal(await observeSwapcoolTiming(driver), true);
  const original = window.startExchangeCountdown;
  assert.equal(await observeSwapcoolTiming(driver), true);
  assert.equal(window.startExchangeCountdown, original);
  assert.equal(window.startExchangeCountdown("button", 12), "countdown");
  assert.equal(window.__autosubscriberSwapcoolTiming.attemptSeconds, 12);
  assert.equal(window.__autosubscriberSwapcoolTiming.attemptId, id);
  id = "14776";
  assert.equal(window.startLiveWatchTimer(300), "live");
  assert.equal(window.__autosubscriberSwapcoolTiming.liveId, id);
  assert.equal(window.__autosubscriberSwapcoolTiming.liveSeconds, 300);
  assert.deepEqual(calls, [["button", 12], [300]]);
});

test("every observed viewing category is dispatched, including exhausted Twitch and Kick queues", async () => {
  const categories = swapcoolCategories(observedPaths.map(path => category(path).url));
  const seen: string[] = [];
  await runSwapcoolCategories(context(), {} as WebDriver, "main", categories, async (_context, _driver, _main, current) => { seen.push(current.url); });
  assert.deepEqual(seen, categories.map(entry => entry.url));
});

test("sign in uses the supplied config through observed IDs and reuses an existing session", async () => {
  const values: string[] = [];
  let signedIn = false;
  const driver = {
    get: async () => undefined,
    findElements: async (locator: { value: string }) => locator.value.includes("amount_points") ? (signedIn ? [element] : []) : (signedIn ? [] : [element]),
    findElement: async (locator: { value: string }) => ({ sendKeys: async (value: string) => { values.push(value); }, click: async () => { signedIn = true; } }),
  } as unknown as WebDriver;
  await loginSwapcool(context(), driver);
  assert.deepEqual(values, ["account@example.com", "test-password"]);
  await loginSwapcool(context(), driver);
  assert.equal(values.length, 2);
});

function fixture(options: { live?: boolean; tasks?: number; unknown?: boolean; empty?: boolean; missingPopup?: boolean; media?: boolean; credit?: boolean; autoComplete?: boolean; delayedWallet?: boolean } = {}) {
  let time = 0;
  let index = 0;
  let opened = false;
  let selected = "main";
  let points = 65;
  let creditedAt = 0;
  let started: number | null = null;
  let skipModal = false;
  let handles = ["main"];
  const events: { action: string; time: number }[] = [];
  const paths = options.live ? "twitch-live-viewers" : "youtube-views";
  const currentCategory = category(paths);
  const count = options.tasks ?? 2;
  const attemptSeconds = 12;
  const liveSeconds = 300;
  const advance = (credit: boolean) => {
    if (credit && options.credit !== false) { points += options.live ? 100 : 50; creditedAt = time; }
    index += 1; opened = false; started = null;
  };
  const viewButton = { click: async () => { events.push({ action: "open", time }); opened = true; if (!options.missingPopup) handles.push("player"); } } as unknown as WebElement;
  const confirmButton = { click: async () => {
    events.push({ action: options.live ? "start-live" : "confirm", time });
    if (options.live) started = time;
    else advance(true);
  } } as unknown as WebElement;
  const skipButton = { click: async () => { events.push({ action: "skip", time }); skipModal = true; } } as unknown as WebElement;
  const skipConfirm = { isDisplayed: async () => skipModal, click: async () => { events.push({ action: "confirm-skip", time }); skipModal = false; advance(false); } } as unknown as WebElement;
  const finishButton = { click: async () => {
    assert.notEqual(started, null);
    assert.ok(time >= started! + liveSeconds * 1000);
    events.push({ action: "finish", time });
    advance(true);
  } } as unknown as WebElement;
  const read = (): SwapcoolSnapshot => {
    const wallet = options.delayedWallet && time < creditedAt + 1000 ? points - 50 : points;
    if (options.unknown) return snapshot({ url: currentCategory.url, points: wallet, text: "Loading..." });
    if (options.empty || index >= count) return snapshot({ url: currentCategory.url, points: wallet, text: "No profiles available for this category right now." });
    return snapshot({
      url: currentCategory.url, points: wallet,
      task: task({
        id: String(index + 1), label: `Creator ${index + 1}`, url: options.live ? "https://www.twitch.tv/channel" : "https://www.youtube.com/watch?v=test",
        viewButton, viewVisible: !opened, confirmButton, confirmVisible: opened && started === null, confirmEnabled: true,
        confirmAction: `${options.live ? "startLiveWatch" : "confirmFollow"}('${index + 1}')`,
        skipButton, liveSeconds: options.live ? liveSeconds : 0, chunkSeconds: options.live ? 60 : 0,
        liveActive: started !== null, liveRemaining: started === null ? null : Math.max(0, liveSeconds - Math.floor((time - started) / 1000)),
      }),
      timing: { attemptId: opened ? String(index + 1) : null, attemptSeconds: opened ? attemptSeconds : null, liveId: started !== null ? String(index + 1) : null, liveSeconds: started !== null ? liveSeconds : null },
    });
  };
  const driver = {
    get: async () => undefined,
    getAllWindowHandles: async () => [...handles],
    getCurrentUrl: async () => options.live ? "https://www.twitch.tv/channel" : "https://www.youtube.com/watch?v=test",
    switchTo: () => ({ window: async (handle: string) => { selected = handle; }, defaultContent: async () => undefined }),
    close: async () => { events.push({ action: "close", time }); handles = handles.filter(handle => handle !== selected); },
    navigate: () => ({ refresh: async () => { events.push({ action: "refresh", time }); } }),
    wait: async (fn: () => Promise<boolean>) => { if (!await fn()) throw new seleniumError.TimeoutError("Popup did not open"); },
    findElements: async (locator: { using: string; value: string }) => locator.value.includes("exchange_skip_confirm_btn") ? [skipConfirm] : [finishButton],
    executeScript: async (script: string) => {
      if (script.includes("const observation")) return true;
      if (script.includes("const wallet")) { assert.equal(selected, "main"); return read(); }
      if (script.includes("const videos")) { assert.equal(selected, "player"); return { media: options.media !== false, content: false, unavailable: false, login: false }; }
      return undefined;
    },
  } as unknown as WebDriver;
  const sleep = async (delay: number) => {
    time += delay;
    if (options.live && options.autoComplete && started !== null && time >= started + liveSeconds * 1000) advance(true);
  };
  return { driver, sleep, events, category: currentCategory, time: () => time };
}

test("regular views watch for the supplied duration before closing, confirm credits, and advance twice", async t => {
  const setup = fixture();
  t.mock.method(Date, "now", setup.time);
  const logs: string[] = [];
  await runSwapcoolCategory(context({ sleep: setup.sleep, log: line => { logs.push(line); } }), setup.driver, "main", setup.category);
  assert.equal(setup.events.filter(event => event.action === "confirm").length, 2);
  assert.equal(setup.events.filter(event => event.action === "skip").length, 0);
  assert.equal(setup.events.find(event => event.action === "close")?.time, 13_500);
  assert.equal(logs.filter(line => line.includes("Points confirmed: +50")).length, 2);
  assert.ok(logs.some(line => line.includes("No profiles available")));
});

test("live sessions finish only after their full 300 seconds, not after the initial attempt wait", async t => {
  const setup = fixture({ live: true, tasks: 1 });
  t.mock.method(Date, "now", setup.time);
  const logs: string[] = [];
  await runSwapcoolCategory(context({ sleep: setup.sleep, log: line => { logs.push(line); } }), setup.driver, "main", setup.category);
  assert.equal(setup.events.find(event => event.action === "start-live")?.time, 13_500);
  assert.equal(setup.events.find(event => event.action === "finish")?.time, 315_000);
  assert.equal(setup.events.find(event => event.action === "close")?.time, 315_000);
  assert.ok(logs.some(line => line.includes("Points confirmed: +100")));
});

test("an automatically completed live session needs no early finish action", async t => {
  const setup = fixture({ live: true, tasks: 1, autoComplete: true });
  t.mock.method(Date, "now", setup.time);
  const logs: string[] = [];
  await runSwapcoolCategory(context({ sleep: setup.sleep, log: line => { logs.push(line); } }), setup.driver, "main", setup.category);
  assert.ok(!setup.events.some(event => event.action === "finish"));
  assert.ok(logs.some(line => line.includes("Points confirmed: +100")));
});

test("credit confirmation tolerates a delayed wallet update", async t => {
  const setup = fixture({ tasks: 1, delayedWallet: true });
  t.mock.method(Date, "now", setup.time);
  const logs: string[] = [];
  await runSwapcoolCategory(context({ sleep: setup.sleep, log: line => { logs.push(line); } }), setup.driver, "main", setup.category);
  assert.ok(logs.some(line => line.includes("Points confirmed: +50")));
});

test("an unconfirmed task cannot claim success from queue advancement alone", async t => {
  const setup = fixture({ tasks: 1, credit: false });
  t.mock.method(Date, "now", setup.time);
  const logs: string[] = [];
  await runSwapcoolCategory(context({ sleep: setup.sleep, log: line => { logs.push(line); } }), setup.driver, "main", setup.category);
  assert.ok(!logs.some(line => line.includes("Points confirmed")));
  assert.ok(logs.some(line => line.includes("credit was not confirmed")));
});

test("missing popups and unplayable targets skip only their tasks using the actual Skip dialog", async t => {
  for (const options of [{ missingPopup: true }, { media: false }]) {
    const setup = fixture({ ...options, tasks: 3 });
    t.mock.method(Date, "now", setup.time);
    const logs: string[] = [];
    await runSwapcoolCategory(context({ sleep: setup.sleep, log: line => { logs.push(line); } }), setup.driver, "main", setup.category);
    assert.equal(setup.events.filter(event => event.action === "confirm-skip").length, 3);
    assert.ok(!setup.events.some(event => event.action === "confirm"));
    assert.ok(!logs.some(line => line.includes("Points confirmed")));
    t.mock.restoreAll();
  }
});

test("unknown queues retry without being called exhausted; exhausted queues finish normally", async () => {
  const setup = fixture({ unknown: true });
  const logs: string[] = [];
  await runSwapcoolCategory(context({ sleep: setup.sleep, log: line => { logs.push(line); } }), setup.driver, "main", setup.category);
  assert.equal(setup.events.filter(event => event.action === "refresh").length, 2);
  assert.ok(logs.some(line => line.includes("not treated as exhausted")));
  assert.ok(!logs.some(line => line.includes("No profiles available")));
  const empty = fixture({ empty: true });
  await runSwapcoolCategory(context(), empty.driver, "main", empty.category);
  assert.equal(empty.events.length, 0);
});

test("Stop interrupts viewing and never confirms or finishes a partially watched live task", async t => {
  const setup = fixture({ live: true, tasks: 1 });
  t.mock.method(Date, "now", setup.time);
  const controller = new AbortController();
  await assert.rejects(runSwapcoolCategory(context({
    signal: controller.signal,
    sleep: async delay => { await setup.sleep(delay); if (setup.time() >= 60_000) controller.abort(); },
  }), setup.driver, "main", setup.category), /Automation stopped/);
  assert.ok(!setup.events.some(event => event.action === "finish" || event.action === "confirm"));
});

test("invalid viewing durations fail instead of waiting indefinitely", async () => {
  const setup = fixture();
  for (const seconds of [0, NaN, 999999]) await assert.rejects(waitSwapcoolViewing(context(), setup.driver, "player", setup.category, seconds), /Invalid Swapcool viewing duration/);
});

test("a live channel's offline artwork and unloaded video do not count as live playback", async () => {
  const visible = { getClientRects: () => [{}] };
  const video = { ...visible, readyState: 0, ended: false, paused: true, currentTime: 0, play: async () => undefined };
  const document = {
    title: "Channel", body: { innerText: "OFFLINE" }, images: [{...visible,complete:true,naturalWidth:800,naturalHeight:600}],
    querySelectorAll: (selector: string) => selector === "video" ? [video] : [],
  };
  const driver = {
    getAllWindowHandles: async () => ["main", "player"],
    getCurrentUrl: async () => "https://www.twitch.tv/channel",
    executeScript: async (script: string, ...args: unknown[]) => runInNewContext(`(function(){${script}}).apply(null, args)`, {document, location:{pathname:"/channel"}, args}),
  } as unknown as WebDriver;
  assert.equal(await waitSwapcoolViewing(context(), driver, "player", category("twitch-live-viewers"), 300), false);
});

test("login artwork cannot stand in for an Instagram view, but a TikTok photo post is supported", async t => {
  let time = 0;
  t.mock.method(Date, "now", () => time);
  const visible = { getClientRects: () => [{}] };
  const document = {
    title: "Instagram", body: { innerText: "Log in" }, images: [{...visible,complete:true,naturalWidth:800,naturalHeight:600}],
    querySelectorAll: (selector: string) => selector.includes("password") ? [visible] : [],
  };
  let path = "/accounts/login/";
  let host = "www.instagram.com";
  const driver = {
    getAllWindowHandles: async () => ["main", "player"],
    getCurrentUrl: async () => `https://${host}${path}`,
    executeScript: async (script: string, ...args: unknown[]) => runInNewContext(`(function(){${script}}).apply(null, args)`, {document, location:{pathname:path}, args}),
  } as unknown as WebDriver;
  assert.equal(await waitSwapcoolViewing(context(), driver, "player", category("instagram-views"), 6), false);
  document.querySelectorAll = () => [];
  document.title = "TikTok";
  document.body.innerText = "Photo post";
  path = "/@creator/photo/123";
  host = "www.tiktok.com";
  assert.equal(await waitSwapcoolViewing(context({sleep:async delay => {time += delay;}}), driver, "player", category("tiktok-views"), 6), true);
  assert.equal(time, 7500);
});

test("a target that closes after the full assigned watch time still completes the final grace interval", async t => {
  let time = 0;
  t.mock.method(Date, "now", () => time);
  const driver = {
    getAllWindowHandles: async () => time >= 15_000 ? ["main"] : ["main", "player"],
    getCurrentUrl: async () => "https://www.youtube.com/watch?v=test",
    executeScript: async () => ({media:true,content:false,unavailable:false,login:false}),
  } as unknown as WebDriver;
  assert.equal(await waitSwapcoolViewing(context({sleep:async delay => {time += delay;}}), driver, "player", category(), 15), true);
  assert.equal(time, 16_500);
});
