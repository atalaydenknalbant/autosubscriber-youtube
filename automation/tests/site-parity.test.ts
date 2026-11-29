import assert from "node:assert/strict";
import test from "node:test";
import { error as seleniumError, type WebDriver, type WebElement } from "selenium-webdriver";
import { runLike4LikeTasks } from "../sites/like4like.js";
import { runYtbpalsSession } from "../sites/ytbpals.js";
import { openYtMonsterWindows } from "../sites/ytmonster.js";
import type { AutomationContext } from "../types.js";

function context(signal = new AbortController().signal): AutomationContext {
  return {
    signal,
    config: { ytbpalsEmail: "email", ytbpalsPassword: "password" },
    log: () => undefined,
    sleep: async () => undefined,
  } as unknown as AutomationContext;
}

test("YTMonster opens 3 clients and returns to the Python window indexes", async () => {
  const handles = ["main"];
  const selected: string[] = [];
  const visited: string[] = [];
  let adSkipWaits = 0, qualityReads = 0;
  const actions = {
    move: () => actions,
    click: () => actions,
    perform: async () => { handles.push(`video${handles.length}`); },
  };
  const driver = {
    switchTo: () => ({
      newWindow: async () => { handles.push(`client${handles.length}`); },
      window: async (handle: string) => { selected.push(handle); },
    }),
    get: async (url: string) => { visited.push(url); },
    manage: () => ({ window: () => ({ setRect: async () => undefined }) }),
    findElement: async (locator: { value: string }) => {
      if (locator.value.includes("startBtn")) return {} as WebElement;
      throw new seleniumError.NoSuchElementError("No player");
    },
    getAllWindowHandles: async () => [...handles],
    actions: () => actions,
    executeScript: async () => { qualityReads++; return { valid: false, reason: "player_not_ready" }; },
    wait: async () => {
      adSkipWaits++;
      throw new seleniumError.TimeoutError("No player control");
    },
  } as unknown as WebDriver;

  await openYtMonsterWindows(context(), driver);
  assert.deepEqual(visited, Array(3).fill("https://www.ytmonster.net/client"));
  assert.deepEqual(selected, ["video1", "main", "client2"]);
  assert.equal(adSkipWaits, 1);
  assert.equal(qualityReads, 1);
});

test("YTBPals activates the free plan after subscriptions are exhausted", async () => {
  const events: string[] = [];
  const actions = {
    move: () => actions,
    click: () => actions,
    perform: async () => { events.push("start plan"); },
  };
  const driver = {
    manage: () => ({ setTimeouts: async () => undefined }),
    get: async () => undefined,
    getAllWindowHandles: async () => ["main"],
    switchTo: () => ({
      window: async () => undefined,
      defaultContent: async () => undefined,
    }),
    actions: () => actions,
    findElement: async (locator: { value: string }) => {
      if (locator.value.includes("button.subscribe")) {
        throw new seleniumError.NoSuchElementError("No subscription");
      }
      if (locator.value.includes("col-sm-8")) {
        return { getText: async () => "Channel A" };
      }
      return {
        sendKeys: async () => { events.push(locator.value); },
      };
    },
  } as unknown as WebDriver;

  assert.equal(await runYtbpalsSession(context(), driver), "done");
  assert.equal(events.filter((event) => event.includes("#inactive-plans > div.panel-heading")).length, 2);
  assert.equal(events.at(-1), "start plan");
});

test("YTBPals requests a fresh driver after 4 unchanged balances", async () => {
  let channelNumber = 0;
  let subscriptionClicks = 0;
  const driver = {
    manage: () => ({ setTimeouts: async () => undefined }),
    get: async () => undefined,
    getAllWindowHandles: async () => ["main", "child"],
    switchTo: () => ({
      window: async () => undefined,
      defaultContent: async () => undefined,
    }),
    findElement: async (locator: { value: string }) => {
      if (locator.value.includes("col-sm-8")) {
        return { getText: async () => `Channel ${++channelNumber}` };
      }
      if (locator.value.includes("button.subscribe")) {
        return { sendKeys: async () => { subscriptionClicks += 1; } };
      }
      if (locator.value.includes("ytbbal")) return { getText: async () => "10" };
      return { sendKeys: async () => undefined };
    },
    findElements: async () => [],
  } as unknown as WebDriver;

  assert.equal(await runYtbpalsSession(context(), driver), "restart");
  assert.equal(subscriptionClicks, 5);
});

test("Like4Like alternates task and confirmation slots without closing early", async () => {
  const controller = new AbortController();
  const events: string[] = [];
  let taskOpen = false;
  let confirms = 0;
  const actions = {
    move: () => actions,
    click: () => actions,
    perform: async () => { events.push("like"); },
  };
  const driver = {
    getAllWindowHandles: async () => taskOpen ? ["main", "child"] : ["main"],
    switchTo: () => ({ window: async () => undefined }),
    findElement: async (locator: { value: string }) => ({
      click: async () => {
        if (locator.value.includes("/div/div[3]/div/div/a")) {
          events.push("task");
          taskOpen = true;
        } else {
          events.push("confirm");
          confirms += 1;
          if (confirms === 2) controller.abort();
        }
      },
    }),
    findElements: async (locator: { value: string }) => {
      if (locator.value.includes("yt-formatted-string")) return [{} as WebElement];
      if (locator.value.includes("YtLikeButtonViewModelHost")) return [{} as WebElement];
      return [];
    },
    actions: () => actions,
    close: async () => { events.push("close"); taskOpen = false; },
  } as unknown as WebDriver;

  await runLike4LikeTasks(context(controller.signal), driver);
  assert.deepEqual(events, ["task", "like", "close", "confirm", "task", "like", "close", "confirm"]);
});
