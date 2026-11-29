import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { error as seleniumError, type WebDriver } from "selenium-webdriver";
import { anyweblinkViewerUrl, classifyAnyWeblinkState, type AnyWeblinkSnapshot } from "../anyweblink-state.js";
import { confirmAnyWeblinkVisibility, monitorAnyWeblinkAutoSurf,
  READ_VISIBILITY_BUTTON, READ_VISIBILITY_HOST } from "../sites/anyweblink.js";
import type { AutomationContext } from "../types.js";

const notice = "Press YES below to confirm you can see this page";
const prompt = "Can you see this page? Before your surfing timer starts, we need to make sure websites are actually visible to you in this frame. If you can read this, press YES to start surfing:";

function snapshot(overrides: Partial<AnyWeblinkSnapshot> = {}): AnyWeblinkSnapshot {
  return { url: anyweblinkViewerUrl, authenticated: true, loginRequired: false,
    loginInput: null, passwordInput: null, loginButton: null, loginEnabled: false,
    points: 0.3, siteId: null, remaining: null, hasFrame: true, text: notice,
    visibilityRequired: true, ...overrides };
}

function fixture(options: { hostUrl?: string; frameUrl?: string; redirectedFrameUrl?: string; inline?: boolean;
  noPrompt?: boolean; hidden?: boolean; disabled?: boolean; ambiguous?: boolean; stale?: boolean } = {}) {
  let clicks = 0, inFrame = false, frameEntries = 0, restores = 0, attempts = 0;
  const logs: string[] = [], visited: string[] = [];
  const controller = new AbortController();
  const button = { innerText: "YES", disabled: options.disabled, getAttribute: () => null,
    getClientRects: () => options.hidden ? [] : [{}], checkVisibility: () => !options.hidden,
    click: async () => {
      attempts += 1;
      if (options.stale && attempts === 1) throw new seleniumError.StaleElementReferenceError("Control replaced");
      clicks += 1;
    },
  };
  const frameUrl = options.frameUrl ?? "https://anyweblink.com/autosurf/test-confirmation.php";
  const frame = { getClientRects: () => [{}], checkVisibility: () => true, src: frameUrl,
    getAttribute: () => frameUrl };
  const host = { body: { innerText: options.noPrompt ? "An unrelated page with YES" : options.inline ? prompt : notice },
    getElementById: () => options.inline ? null : frame,
    querySelectorAll: () => options.inline ? [button] : [],
  };
  const child = { body: { innerText: options.noPrompt ? "Do you agree?" : prompt },
    querySelectorAll: () => options.ambiguous ? [button, { ...button }] : [button],
  };
  const context = { options: { debugScreenshots: false }, signal: controller.signal,
    log: (line: string) => { logs.push(line); }, sleep: async () => undefined } as unknown as AutomationContext;
  const f = { context, driver: {} as WebDriver, controller, logs, visited,
    read: () => snapshot(), clicks: () => clicks, attempts: () => attempts,
    frameEntries: () => frameEntries, inFrame: () => inFrame, restores: () => restores };
  f.driver = {
    get: async (url: string) => { visited.push(url); },
    getAllWindowHandles: async () => ["main"],
    switchTo: () => ({ window: async () => undefined,
      defaultContent: async () => { inFrame = false; restores += 1; },
      frame: async (selected: unknown) => { assert.equal(selected, frame); inFrame = true; frameEntries += 1; },
    }),
    executeScript: async (script: string) => {
      if (script !== READ_VISIBILITY_HOST && script !== READ_VISIBILITY_BUTTON) return f.read();
      const location = new URL(inFrame ? options.redirectedFrameUrl ?? frameUrl : options.hostUrl ?? anyweblinkViewerUrl);
      return runInNewContext(`(function(){${script}})()`, { document: inFrame ? child : host, location, URL });
    },
  } as unknown as WebDriver;
  return f;
}

test("the native visibility prompt takes precedence over stale countdown and empty text", () => {
  assert.equal(classifyAnyWeblinkState(snapshot({ siteId: "123", remaining: 10 })).kind, "visibility_confirmation");
  assert.equal(classifyAnyWeblinkState(snapshot({ text: `${notice}\nNo sites available.` })).kind, "visibility_confirmation");
  assert.equal(classifyAnyWeblinkState(snapshot({ authenticated: false })).kind, "pending");
});

test("YES is clicked in the provider's own frame and the parent context is restored", async () => {
  const f = fixture();
  assert.equal(await confirmAnyWeblinkVisibility(f.context, f.driver), true);
  assert.equal(f.clicks(), 1); assert.equal(f.frameEntries(), 1); assert.equal(f.inFrame(), false);
  assert.ok(f.logs.some(line => line.includes("Pressed YES")));
});

test("the same confirmation can render directly in the native viewer", async () => {
  const f = fixture({ inline: true });
  assert.equal(await confirmAnyWeblinkVisibility(f.context, f.driver), true);
  assert.equal(f.clicks(), 1); assert.equal(f.frameEntries(), 0);
});

test("external pages, advertised frames, and redirected frames cannot provide YES confirmation", async () => {
  for (const options of [
    { hostUrl: "https://anyweblink.com.evil.example/autosurf/surf.php" },
    { hostUrl: "https://anyweblink.com/another-page.php", inline: true },
    { frameUrl: "https://advertiser.example/confirmation" },
    { redirectedFrameUrl: "https://advertiser.example/confirmation" },
    { frameUrl: "http://anyweblink.com/autosurf/confirmation" },
    { noPrompt: true },
  ]) {
    const f = fixture(options);
    assert.equal(await confirmAnyWeblinkVisibility(f.context, f.driver), false);
    assert.equal(f.clicks(), 0); assert.equal(f.inFrame(), false);
  }
});

test("hidden, disabled, and ambiguous YES controls are not clicked", async () => {
  for (const options of [{ hidden: true }, { disabled: true }, { ambiguous: true }]) {
    const f = fixture(options);
    assert.equal(await confirmAnyWeblinkVisibility(f.context, f.driver), false);
    assert.equal(f.clicks(), 0);
  }
});

test("a replaced YES control is retried with a fresh read instead of failing the run", async () => {
  const f = fixture({ stale: true });
  assert.equal(await confirmAnyWeblinkVisibility(f.context, f.driver), false);
  assert.equal(f.inFrame(), false);
  assert.equal(await confirmAnyWeblinkVisibility(f.context, f.driver), true);
  assert.equal(f.clicks(), 1); assert.equal(f.attempts(), 2);
});

test("monitoring confirms each appearance once and waits for a real countdown before reporting startup", async () => {
  const f = fixture();
  const active = snapshot({ visibilityRequired: false, siteId: "123", remaining: 10 });
  const empty = snapshot({ visibilityRequired: false, text: "No sites available." });
  const states = [snapshot(), snapshot(), active, snapshot(), active, empty];
  f.read = () => states.shift() ?? empty;
  await monitorAnyWeblinkAutoSurf(f.context, f.driver, "main");
  assert.equal(f.clicks(), 2);
  assert.equal(f.logs.filter(line => line.includes("Native auto viewing started")).length, 2);
  assert.ok(f.logs.findIndex(line => line.includes("Pressed YES")) < f.logs.findIndex(line => line.includes("Native auto viewing started")));
  assert.deepEqual(f.visited, [anyweblinkViewerUrl]);
  assert.ok(!f.logs.some(line => line.includes("Credits balance increased")));
});

test("Stop before confirmation leaves the page untouched", async () => {
  const f = fixture();
  f.controller.abort();
  await assert.rejects(confirmAnyWeblinkVisibility(f.context, f.driver), /Automation stopped/);
  assert.equal(f.clicks(), 0); assert.equal(f.frameEntries(), 0);
});

test("a confirmation that does not clear uses existing bounded recovery rather than repeated YES clicks", async t => {
  const f = fixture();
  let time = 0;
  t.mock.method(Date, "now", () => time);
  f.context.sleep = async ms => { time += ms; };
  await monitorAnyWeblinkAutoSurf(f.context, f.driver, "main");
  assert.equal(f.clicks(), 3); assert.equal(f.visited.length, 3);
  assert.ok(!f.logs.some(line => line.includes("Native auto viewing started")));
  assert.ok(f.logs.at(-1)?.includes("not treated as an empty queue"));
});
