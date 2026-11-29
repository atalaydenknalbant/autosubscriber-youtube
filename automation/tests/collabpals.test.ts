import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import type { WebDriver, WebElement } from "selenium-webdriver";
import { classifyCollabPalsState, readCollabPalsState, type CollabPalsSnapshot } from "../collabpals-state.js";
import {
  configuredGoogleEmail,
  advanceVideo,
  CollabPalsLoginRequiredError,
  findGoogleAccount,
  loginCollabPals,
  runCollabPals,
  startAuthenticatedCollabPals,
  waitForCollabPalsTask,
  watchCollabPalsTask,
} from "../sites/collabpals.js";
import { siteRunner } from "../sites/index.js";
import { parseWorkerOptions } from "../worker.js";
import { sites } from "../../src/lib/sites.js";
import type { AutomationContext } from "../types.js";

function snapshot(values: Partial<CollabPalsSnapshot> = {}): CollabPalsSnapshot {
  return {
    durationText: "",
    guideText: "Tap the video\nWatch 35 seconds\nCome back for credits",
    waitingText: "",
    claimText: "",
    launchAvailable: false,
    nextId: null,
    thumbnail: "video-thumbnail",
    text: "Complete today's goal\n00:00 / 25:00",
    ...values,
  };
}

function context(values: Partial<AutomationContext> = {}): AutomationContext {
  return {
    signal: new AbortController().signal,
    options: { siteId: "collabpals", headless: false },
    config: { youtubeEmail: "Configured.User@gmail.com" },
    log: () => undefined,
    sleep: async () => undefined,
    setDriver: () => undefined,
    ...values,
  } as AutomationContext;
}

const dailyCompleteText = "DAILY GOAL ACHIEVED\n+5 credits earned today\n1 DAY STREAK\nYOUR NEXT SESSION STARTS IN\n03:58:31\n(Resets daily at 7:00 AM your local time)\nStart a campaign";

const dailyComplete = { kind: "daily_complete", resetCountdown: "03:58:31", resetTime: "7:00 AM" } as const;

test("the daily goal screen is recognized with the site's local reset information", () => {
  assert.deepEqual(classifyCollabPalsState(snapshot({ text: dailyCompleteText })), dailyComplete);
});

test("daily completion overrides old video and reward controls behind the terminal screen", () => {
  assert.deepEqual(classifyCollabPalsState(snapshot({
    text: dailyCompleteText,
    claimText: "You earned 0.1 credits",
    durationText: "Watch 30 seconds",
    launchAvailable: true,
    nextId: "community-watch-skip-button",
  })), dailyComplete);
});

test("an active daily goal reminder is not treated as daily completion", () => {
  assert.deepEqual(classifyCollabPalsState(snapshot({ text: "Complete today's goal to start your daily streak! 4% 01:05 / 25:00" })), { kind: "pending" });
  assert.deepEqual(classifyCollabPalsState(snapshot({ text: "Daily goal achieved" })), { kind: "pending" });
});

test("a completed day is still detected if the countdown has not rendered yet", () => {
  assert.deepEqual(classifyCollabPalsState(snapshot({ text: "DAILY GOAL ACHIEVED\nYOUR NEXT SESSION STARTS IN" })), {
    kind: "daily_complete", resetCountdown: null, resetTime: null,
  });
});

test("a capped account finishes normally at startup without clicking any controls", async () => {
  const logs: string[] = [];
  let closed = 0;
  let cleared = 0;
  const driver = {
    getWindowHandle: async () => "main",
    executeScript: async () => snapshot({ text: dailyCompleteText }),
    findElements: async () => { assert.fail("A completed day must not click videos or start a campaign"); },
    quit: async () => { closed += 1; },
  } as unknown as WebDriver;
  await runCollabPals(context({ log: (line) => { logs.push(line); }, setDriver: (driver) => { if (driver === null) cleared += 1; } }), async () => driver);
  assert.equal(closed, 1);
  assert.equal(cleared, 1);
  assert.ok(logs.some(line => line.includes("Daily goal achieved. Finished for today.") && line.includes("03:58:31") && line.includes("7:00 AM your local time")));
});

test("daily completion returns immediately from initial and post video task checks", async () => {
  let sleeps = 0;
  const driver = { executeScript: async () => snapshot({ text: dailyCompleteText }) } as unknown as WebDriver;
  const ctx = context({ sleep: async () => { sleeps += 1; } });
  assert.deepEqual(await waitForCollabPalsTask(ctx, driver), dailyComplete);
  assert.deepEqual(await waitForCollabPalsTask(ctx, driver, false), dailyComplete);
  assert.equal(sleeps, 0);
});

test("daily completion is checked before pressing a now missing Next Video button", async () => {
  const driver = {
    executeScript: async () => snapshot({ text: dailyCompleteText }),
    findElements: async () => { assert.fail("Daily completion must not attempt Next Video"); },
  } as unknown as WebDriver;
  assert.deepEqual(await advanceVideo(context(), driver, "community-watch-skip-button"), dailyComplete);
});

test("the final Next Video request can finish the day without a task timeout", async () => {
  let finished = false;
  const next = {
    isDisplayed: async () => true,
    isEnabled: async () => true,
    click: async () => { finished = true; },
  } as unknown as WebElement;
  const driver = {
    findElements: async () => [next],
    executeScript: async (script: string) => script.includes("guideText")
      ? snapshot(finished ? { text: dailyCompleteText } : { claimText: "You earned 0.1 credits" })
      : undefined,
  } as unknown as WebDriver;
  assert.deepEqual(await advanceVideo(context(), driver, "community-watch-skip-button"), dailyComplete);
});

test("the last video can transition directly to daily completion and still finish normally", async (t) => {
  let time = 0;
  let selected = "main";
  let launched = false;
  let videoClosedAt = 0;
  let quit = false;
  let handles = ["main"];
  const logs: string[] = [];
  t.mock.method(Date, "now", () => time);
  const launch = {
    isDisplayed: async () => true,
    click: async () => { launched = true; handles.push("video"); },
  } as unknown as WebElement;
  const driver = {
    getWindowHandle: async () => "main",
    getAllWindowHandles: async () => [...handles],
    getCurrentUrl: async () => "https://www.youtube.com/watch?v=test",
    switchTo: () => ({ window: async (handle: string) => { selected = handle; } }),
    wait: async (condition: () => Promise<boolean>) => { assert.equal(await condition(), true); },
    findElements: async (locator: { value: string }) => {
      assert.ok(locator.value.includes("cw-launch-btn"), "There must not be a Next Video or campaign click after the daily cap");
      return [launch];
    },
    executeScript: async (script: string) => {
      if (!script.includes("guideText")) return undefined;
      assert.equal(selected, "main");
      return launched ? snapshot({ text: dailyCompleteText }) : snapshot({ durationText: "Watch 30 seconds", launchAvailable: true });
    },
    close: async () => { assert.equal(selected, "video"); videoClosedAt = time; handles = handles.filter(handle => handle !== selected); },
    quit: async () => { quit = true; },
  } as unknown as WebDriver;
  await runCollabPals(context({ sleep: async (delay) => { time += delay; }, log: line => { logs.push(line); } }), async () => driver);
  assert.equal(videoClosedAt, 31_500);
  assert.equal(quit, true);
  assert.deepEqual(handles, ["main"]);
  assert.ok(logs.some(line => line.includes("Daily goal achieved")));
  assert.ok(!logs.some(line => line.includes("The site confirmed")), "Daily completion must not invent an individual video reward");
});

test("CollabPals is registered in the GUI and both worker entry points", () => {
  const site = sites.find((entry) => entry.id === "collabpals");
  assert.equal(site?.defaultHeadless, false);
  assert.deepEqual(site?.requiredConfigKeys, ["chrome_userdata_directory", "chrome_profile_name", "youtube_email"]);
  assert.equal(typeof siteRunner("collabpals"), "function");
  assert.equal(parseWorkerOptions(["--site", "collabpals", "--config", "config.ini", "--runtime-root", "."]).siteId, "collabpals");
});

test("Google account selection comes from youtube_email, not a fixed account", () => {
  assert.equal(configuredGoogleEmail(context()), "configured.user@gmail.com");
  assert.equal(configuredGoogleEmail(context({ config: { youtubeEmail: "another@example.com" } as AutomationContext["config"] })), "another@example.com");
  assert.throws(() => configuredGoogleEmail(context({ config: { youtubeEmail: "CHANGE_ME" } as AutomationContext["config"] })), /youtube_email/);
});

test("the assigned watch duration comes from the guide, not the 25 minute daily goal", () => {
  assert.deepEqual(classifyCollabPalsState(snapshot({ launchAvailable: true })), { kind: "ready", seconds: 35, identity: "video-thumbnail" });
  assert.equal(classifyCollabPalsState(snapshot({ launchAvailable: true, guideText: "Watch 110 seconds" })).kind, "ready");
  assert.deepEqual(classifyCollabPalsState(snapshot({ launchAvailable: true, guideText: "" })), { kind: "pending" });
});

test("the ready card is recognized when the introductory guide is not rendered", () => {
  assert.deepEqual(classifyCollabPalsState(snapshot({
    guideText: "",
    durationText: "Watch 30 seconds",
    launchAvailable: true,
    text: "Cloud\nWatch 30 seconds\nClouderall - Love MEE\n00:00 / 00:30\n01:05 / 25:00",
  })), { kind: "ready", seconds: 30, identity: "video-thumbnail" });
});

test("the current card duration takes priority over an old introductory guide", () => {
  assert.deepEqual(classifyCollabPalsState(snapshot({
    guideText: "Watch 35 seconds",
    durationText: "Watch 30 seconds",
    launchAvailable: true,
  })), { kind: "ready", seconds: 30, identity: "video-thumbnail" });
});

test("the browser snapshot reads the duration chip even when the guide element is absent", async () => {
  const node = (text: string) => ({ innerText: text, textContent: text, disabled: false, getClientRects: () => [{}] });
  const nodes: Record<string, object> = {
    "cw-launch-duration-chip": node("Watch 30 seconds"),
    "cw-launch-btn": node("Tap to watch on YouTube"),
    "cw-launch-thumbnail": { ...node(""), src: "current-video.png" },
    "community-watch-skip-button": node("Skip Video"),
  };
  const driver = {
    executeScript: async (script: string) => runInNewContext(`(function () { ${script} })()`, {
      document: {
        getElementById: (id: string) => nodes[id] ?? null,
        querySelector: () => ({ innerText: "01:05 / 25:00" }),
      },
    }),
  } as unknown as WebDriver;
  assert.deepEqual(await readCollabPalsState(driver), { kind: "ready", seconds: 30, identity: "current-video.png" });
});

test("a completed countdown is not a credited task until CollabPals confirms the reward", () => {
  assert.deepEqual(classifyCollabPalsState(snapshot({ waitingText: "35 of 35 seconds done" })), { kind: "watching", remainingSeconds: 0 });
  assert.deepEqual(classifyCollabPalsState(snapshot({ claimText: "You earned 0.12 credits", nextId: "community-watch-skip-button" })), { kind: "earned", credits: 0.12, nextId: "community-watch-skip-button" });
  assert.deepEqual(classifyCollabPalsState(snapshot({ claimText: "You earned 0 credits" })), { kind: "pending" });
  assert.deepEqual(classifyCollabPalsState(snapshot({ waitingText: "22 of 35 seconds done" })), { kind: "watching", remainingSeconds: 13 });
});

test("account chooser finds only the configured visible Google account", async () => {
  const account = (email: string, visible = true, text = email, identifier: string | null = email) => ({
    getClientRects: () => visible ? [{}] : [],
    getAttribute: () => identifier,
    innerText: text,
  });
  const expected = account("wanted@example.com", true, "Wanted\nwanted@example.com", null);
  const nodes = [account("other@example.com"), account("wanted@example.com", false), expected];
  const driver = {
    executeScript: async (script: string, email: string) => runInNewContext(`(function () { ${script} }).apply(null, [email])`, {
      document: { querySelectorAll: () => nodes },
      email,
    }),
  } as unknown as WebDriver;
  assert.equal(await findGoogleAccount(driver, "wanted@example.com"), expected);
  assert.equal(await findGoogleAccount(driver, "missing@example.com"), null);
});

test("saved Google session logs in through the matching account without entering credentials", async () => {
  let url = "https://accounts.google.com/v3/signin/accountchooser";
  let selectedEmail = "";
  const account = {
    click: async () => { url = "https://www.collabpals.com/community/watch"; },
  } as unknown as WebElement;
  const driver = {
    getCurrentUrl: async () => url,
    executeScript: async (script: string, email?: string) => {
      if (script.includes("querySelectorAll")) { selectedEmail = email ?? ""; return account; }
      if (script.includes("guideText")) return snapshot({ launchAvailable: true });
      return undefined;
    },
  } as unknown as WebDriver;
  await loginCollabPals(context(), driver);
  assert.equal(selectedEmail, "configured.user@gmail.com");
  assert.equal(url, "https://www.collabpals.com/community/watch");
});

test("headless authentication requiring user input stops with a clear instruction", async () => {
  const driver = {
    getCurrentUrl: async () => "https://accounts.google.com/v3/signin/identifier",
    executeScript: async () => null,
  } as unknown as WebDriver;
  await assert.rejects(loginCollabPals(context({ options: { headless: true } as AutomationContext["options"] }), driver), /Disable Headless/);
});

test("the password step does not attempt credentials in the automated browser", async () => {
  const driver = {
    getCurrentUrl: async () => "https://accounts.google.com/v3/signin/challenge/pwd",
    findElements: async () => [],
    executeScript: async () => { assert.fail("The password step must not click an account badge"); },
  } as unknown as WebDriver;
  await assert.rejects(loginCollabPals(context(), driver), CollabPalsLoginRequiredError);
});

test("the screenshot's Google rejection stops immediately instead of waiting 5 minutes", async () => {
  let sleeps = 0;
  const driver = {
    getCurrentUrl: async () => "https://accounts.google.com/v3/signin/rejected?access_type=offline",
  } as unknown as WebDriver;
  await assert.rejects(loginCollabPals(context({ sleep: async () => { sleeps += 1; } }), driver), CollabPalsLoginRequiredError);
  assert.equal(sleeps, 0);
});

function loginDriver(url: string, onQuit: () => void): WebDriver {
  return {
    manage: () => ({ setTimeouts: async () => undefined }),
    get: async () => undefined,
    getCurrentUrl: async () => url,
    executeScript: async () => snapshot({ launchAvailable: true }),
    quit: async () => { onQuit(); },
  } as unknown as WebDriver;
}

test("normal Chrome login occurs after closing Selenium and reuses the exact same configuration", async () => {
  const events: string[] = [];
  let attempts = 0;
  const configured = context({ setDriver: (driver) => { if (driver === null) events.push("driver cleared"); } });
  const loggedIn = loginDriver("https://www.collabpals.com/community/watch", () => undefined);
  const result = await startAuthenticatedCollabPals(configured, async (actual) => {
    assert.equal(actual, configured);
    events.push("driver created");
    attempts += 1;
    return attempts === 1
      ? loginDriver("https://accounts.google.com/v3/signin/rejected", () => events.push("driver closed"))
      : loggedIn;
  }, async (actual, url) => {
    assert.equal(actual.config, configured.config);
    assert.equal(url, "https://www.collabpals.com/community/watch");
    events.push("normal Chrome login completed");
  });
  assert.equal(result, loggedIn);
  assert.deepEqual(events, ["driver created", "driver closed", "driver cleared", "normal Chrome login completed", "driver created"]);
});

test("an existing CollabPals session starts without opening a login window", async () => {
  const loggedIn = loginDriver("https://www.collabpals.com/community/watch", () => undefined);
  assert.equal(await startAuthenticatedCollabPals(context(), async () => loggedIn, async () => {
    assert.fail("An authenticated profile must not open a login window");
  }), loggedIn);
});

test("headless runs do not open an unexpected visible authentication window", async () => {
  let closed = false;
  await assert.rejects(startAuthenticatedCollabPals(
    context({ options: { headless: true } as AutomationContext["options"] }),
    async () => loginDriver("https://accounts.google.com/v3/signin/identifier", () => { closed = true; }),
    async () => { assert.fail("Headless must not open a login window"); },
  ), /Disable Headless/);
  assert.equal(closed, true);
});

test("closing normal Chrome without finishing login does not trigger a reopening loop", async () => {
  let windows = 0;
  let attempts = 0;
  await assert.rejects(startAuthenticatedCollabPals(context(), async () => {
    attempts += 1;
    return loginDriver("https://accounts.google.com/v3/signin/rejected", () => undefined);
  }, async () => { windows += 1; }), CollabPalsLoginRequiredError);
  assert.equal(windows, 1);
  assert.equal(attempts, 2);
});

test("blank and loading pages are never mistaken for an empty video queue", async () => {
  const driver = { executeScript: async () => snapshot() } as unknown as WebDriver;
  await assert.rejects(waitForCollabPalsTask(context(), driver), /not treated as an empty queue/);
});

test("next video wait ignores an old reward while the new task is loading", async () => {
  let reads = 0;
  const driver = {
    executeScript: async () => ++reads === 1
      ? snapshot({ claimText: "You earned 0.12 credits", nextId: "community-watch-skip-button" })
      : snapshot({ launchAvailable: true, guideText: "Watch 110 seconds" }),
  } as unknown as WebDriver;
  assert.deepEqual(await waitForCollabPalsTask(context(), driver, false), { kind: "ready", seconds: 110, identity: "video-thumbnail" });
  assert.equal(reads, 2);
});

test("next video skips the optional channel support reminder without subscribing", async () => {
  const clicks: string[] = [];
  let stage = "earned";
  const element = (id: string) => ({
    isDisplayed: async () => true,
    isEnabled: async () => true,
    click: async () => { clicks.push(id); stage = id === "cw-sub-nudge-next" ? "ready" : "reminder"; },
  });
  const driver = {
    findElements: async (locator: { value: string }) => {
      if (locator.value.includes("community-watch-skip-button")) return [element("community-watch-skip-button")];
      if (locator.value.includes("cw-sub-nudge-next") && stage === "reminder") return [element("cw-sub-nudge-next")];
      return [];
    },
    executeScript: async (script: string) => script.includes("guideText")
      ? snapshot({ launchAvailable: stage === "ready" })
      : undefined,
  } as unknown as WebDriver;
  await advanceVideo(context(), driver, "community-watch-skip-button");
  assert.deepEqual(clicks, ["community-watch-skip-button", "cw-sub-nudge-next"]);
});

test("watching stays on YouTube for the full task plus 1.5 seconds before checking credit", async (t) => {
  let time = 0;
  let selected = "main";
  let returnedAt = 0;
  const switches: string[] = [];
  t.mock.method(Date, "now", () => time);
  const driver = {
    switchTo: () => ({ window: async (handle: string) => {
      selected = handle;
      switches.push(handle);
      if (handle === "main") returnedAt = time;
    } }),
    getCurrentUrl: async () => "https://www.youtube.com/watch?v=test",
    executeScript: async (script: string) => {
      if (script.includes("guideText")) {
        assert.equal(selected, "main");
        return snapshot({ claimText: "You earned 0.12 credits", nextId: "community-watch-skip-button" });
      }
      assert.equal(selected, "video");
      return undefined;
    },
  } as unknown as WebDriver;
  const result = await watchCollabPalsTask(context({ sleep: async (delay) => { time += delay; } }), driver, "main", "video", 110);
  assert.equal(returnedAt, 111_500);
  assert.deepEqual(switches, ["video", "main"]);
  assert.equal(result?.kind === "earned" ? result.credits : null, 0.12);
});

test("an incomplete site timer resumes the same video for its remaining duration", async (t) => {
  let time = 0;
  let selected = "main";
  const returns: number[] = [];
  t.mock.method(Date, "now", () => time);
  const driver = {
    switchTo: () => ({ window: async (handle: string) => {
      selected = handle;
      if (handle === "main") returns.push(time);
    } }),
    getCurrentUrl: async () => "https://www.youtube.com/watch?v=test",
    executeScript: async (script: string) => {
      if (!script.includes("guideText")) { assert.equal(selected, "video"); return undefined; }
      return returns.length === 1
        ? snapshot({ waitingText: "22 of 35 seconds done" })
        : snapshot({ claimText: "You earned 0.12 credits" });
    },
  } as unknown as WebDriver;
  const result = await watchCollabPalsTask(context({ sleep: async (delay) => { time += delay; } }), driver, "main", "video", 35);
  assert.deepEqual(returns, [36_500, 53_000]);
  assert.equal(result?.kind === "earned" ? result.credits : null, 0.12);
});

test("missing credit confirmation is bounded and does not return success or close a tab", async (t) => {
  let time = 0;
  t.mock.method(Date, "now", () => time);
  const driver = {
    switchTo: () => ({ window: async () => undefined }),
    getCurrentUrl: async () => "https://www.youtube.com/watch?v=test",
    executeScript: async (script: string) => script.includes("guideText") ? snapshot({ waitingText: "35 of 35 seconds done" }) : undefined,
  } as unknown as WebDriver;
  assert.equal(await watchCollabPalsTask(context({ sleep: async (delay) => { time += delay; } }), driver, "main", "video", 35), null);
  assert.equal(time, 56_500);
});

test("cancellation interrupts authentication and pending tasks", async () => {
  const controller = new AbortController();
  controller.abort();
  const driver = {} as WebDriver;
  const cancelled = context({ signal: controller.signal });
  await assert.rejects(loginCollabPals(cancelled, driver), /Automation stopped/);
  await assert.rejects(waitForCollabPalsTask(cancelled, driver), /Automation stopped/);
});
