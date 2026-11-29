import assert from "node:assert/strict";
import test from "node:test";
import { error as seleniumError, type WebDriver, type WebElement } from "selenium-webdriver";
import { predictImage, watchLoop } from "../sites/traffup.js";
import type { AutomationContext } from "../types.js";

function context(signal = new AbortController().signal): AutomationContext {
  return {
    signal,
    log: () => undefined,
    sleep: async () => undefined,
  } as unknown as AutomationContext;
}

test("Traffup moves from exhausted watch tasks to website visits", async () => {
  let page = "watch";
  const visited: string[] = [];
  const driver = {
    getAllWindowHandles: async () => ["main"],
    switchTo: () => ({
      window: async () => undefined,
      defaultContent: async () => undefined,
    }),
    findElements: async () => [],
    findElement: async (locator: { value: string }) => {
      if (locator.value !== "#main > p") throw new Error(`Unexpected selector ${locator.value}`);
      return {
        getText: async () => page === "watch"
          ? "No records found."
          : "No records found. Please use a different search criteria.",
      };
    },
    get: async (url: string) => {
      visited.push(url);
      page = "visits";
    },
  } as unknown as WebDriver;

  await watchLoop(context(), driver);
  assert.deepEqual(visited, ["https://traffup.net/websites/"]);
});

test("Traffup cancels only when the player frame is missing", async () => {
  const controller = new AbortController();
  const steps: string[] = [];
  let targetOpen = false;
  const action = {} as WebElement;
  const actions = {
    move: () => actions,
    click: () => actions,
    perform: async () => {
      steps.push("open task");
      targetOpen = true;
    },
  };
  const driver = {
    getAllWindowHandles: async () => targetOpen ? ["main", "task"] : ["main"],
    switchTo: () => ({
      window: async () => undefined,
      defaultContent: async () => undefined,
    }),
    findElements: async (locator: { value: string }) =>
      locator.value.includes("new_act_btn") ? [action] : [],
    findElement: async (locator: { value: string }) => {
      if (locator.value === "#main > p" || locator.value.includes("iframe#player")) {
        throw new seleniumError.NoSuchElementError("Missing");
      }
      if (locator.value === "#msg_area > div:nth-child(3) > a") {
        return {
          click: async () => {
            steps.push("cancel task");
            controller.abort();
          },
        };
      }
      throw new Error(`Unexpected selector ${locator.value}`);
    },
    actions: () => actions,
    close: async () => {
      steps.push("close window");
    },
  } as unknown as WebDriver;

  await watchLoop(context(controller.signal), driver);
  assert.deepEqual(steps, ["open task", "cancel task"]);
});

test("Traffup leaves an unfinished watch task open when no challenge appears", async () => {
  let waitCalls = 0;
  let clicked = false;
  const driver = {
    wait: async (_condition: unknown) => {
      waitCalls += 1;
      if (waitCalls === 1) return { accept: async () => undefined };
      throw new seleniumError.TimeoutError("Challenge absent");
    },
    findElements: async () => [],
    actions: () => {
      clicked = true;
      throw new Error("Unexpected click");
    },
  } as unknown as WebDriver;

  await predictImage(context(), driver, "Youtube Watch");
  assert.equal(waitCalls, 2);
  assert.equal(clicked, false);
});
