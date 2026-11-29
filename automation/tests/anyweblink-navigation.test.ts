import assert from "node:assert/strict";
import test from "node:test";
import { error as seleniumError, type WebDriver } from "selenium-webdriver";
import { anyweblinkLoginUrl, anyweblinkViewerUrl, type AnyWeblinkSnapshot } from "../anyweblink-state.js";
import { CancelledError } from "../runtime.js";
import { monitorAnyWeblinkAutoSurf, openAnyWeblinkPage } from "../sites/anyweblink.js";
import type { AutomationContext } from "../types.js";

function snapshot(overrides: Partial<AnyWeblinkSnapshot> = {}): AnyWeblinkSnapshot {
  return { url: anyweblinkViewerUrl, authenticated: true, loginRequired: false,
    loginInput: null, passwordInput: null, loginButton: null, loginEnabled: false,
    points: 366.4, siteId: "386", remaining: 0, hasFrame: true, text: "AutoSurf", ...overrides };
}

function fixture(options: { navigations?: Array<Error | null>; states?: AnyWeblinkSnapshot[];
  stopLoading?: () => Promise<void> } = {}) {
  const controller = new AbortController();
  const logs: string[] = [], visited: string[] = [], commands: string[] = [], sleeps: number[] = [];
  const navigations = [...(options.navigations ?? [])];
  const states = [...(options.states ?? [snapshot()])];
  let reads = 0;
  const context = { options: { siteId: "anyweblink", debugScreenshots: false }, signal: controller.signal,
    log: (line: string) => { logs.push(line); }, sleep: async (ms: number) => { sleeps.push(ms); } } as unknown as AutomationContext;
  const driver = {
    get: async (url: string) => {
      visited.push(url);
      const error = navigations.shift();
      if (error) throw error;
    },
    executeScript: async () => { reads += 1; return states.length > 1 ? states.shift() : states[0]; },
    sendDevToolsCommand: async (command: string, params: object) => {
      assert.equal(command, "Page.stopLoading");
      assert.deepEqual(params, {});
      commands.push(command);
      await options.stopLoading?.();
    },
  } as unknown as WebDriver;
  return { context, driver, controller, logs, visited, commands, sleeps, reads: () => reads };
}

const timeout = () => new seleniumError.TimeoutError("Timed out receiving message from renderer: -0.000");
const pending = () => snapshot({ authenticated: false, siteId: null, remaining: null, hasFrame: false, text: "Loading" });

test("normal native navigation does not issue recovery commands or consume a state snapshot", async () => {
  const f = fixture();
  await openAnyWeblinkPage(f.context, f.driver, anyweblinkViewerUrl);
  assert.deepEqual(f.visited, [anyweblinkViewerUrl]);
  assert.deepEqual(f.commands, []);
  assert.equal(f.reads(), 0);
});

test("a renderer navigation timeout stops pending loads and keeps a usable native viewer", async () => {
  const f = fixture({ navigations: [timeout()] });
  await openAnyWeblinkPage(f.context, f.driver, anyweblinkViewerUrl);
  assert.deepEqual(f.visited, [anyweblinkViewerUrl]);
  assert.deepEqual(f.commands, ["Page.stopLoading"]);
  assert.ok(f.logs.some(line => line.includes("outer page is usable (surfing)")));
  assert.ok(!f.logs.some(line => line.includes("balance increased")));
});

test("a timeout may leave the native login, dashboard, visibility prompt, or empty queue usable", async () => {
  for (const state of [
    snapshot({ url: anyweblinkLoginUrl, authenticated: false, loginRequired: true }),
    snapshot({ url: "https://anyweblink.com/autosurf/index.php" }),
    snapshot({ visibilityRequired: true }),
    snapshot({ siteId: null, remaining: null, hasFrame: false, text: "No sites available." }),
  ]) {
    const f = fixture({ navigations: [timeout()], states: [state] });
    await openAnyWeblinkPage(f.context, f.driver, anyweblinkLoginUrl);
    assert.equal(f.visited.length, 1);
    assert.equal(f.commands.length, 1);
  }
});

test("an unusable outer page retries the native URL instead of following an advertiser or skip link", async () => {
  const f = fixture({ navigations: [timeout(), timeout(), null], states: [pending(),
    snapshot({ url: "https://advertiser.example/autosurf/surf.php" })] });
  await openAnyWeblinkPage(f.context, f.driver, anyweblinkViewerUrl);
  assert.deepEqual(f.visited, Array(3).fill(anyweblinkViewerUrl));
  assert.equal(f.commands.length, 2);
  assert.deepEqual(f.sleeps, [1000, 1000]);
});

test("persistent navigation timeouts end after 3 attempts without inventing exhaustion or credits", async () => {
  const f = fixture({ navigations: [timeout(), timeout(), timeout()], states: [pending()] });
  await assert.rejects(openAnyWeblinkPage(f.context, f.driver, anyweblinkViewerUrl),
    /did not recover after 3 navigation attempts/);
  assert.equal(f.visited.length, 3);
  assert.equal(f.commands.length, 3);
  assert.equal(f.sleeps.length, 2);
  assert.ok(!f.logs.some(line => /finished normally|balance increased/.test(line)));
});

test("a timeout while stopping or inspecting the page also uses the finite navigation budget", async () => {
  const f = fixture({ navigations: [timeout(), null], stopLoading: async () => { throw timeout(); } });
  await openAnyWeblinkPage(f.context, f.driver, anyweblinkViewerUrl);
  assert.equal(f.visited.length, 2);
  assert.equal(f.reads(), 0);
  const g = fixture({ navigations: [timeout(), null] });
  g.driver.executeScript = async () => { throw timeout(); };
  await openAnyWeblinkPage(g.context, g.driver, anyweblinkViewerUrl);
  assert.equal(g.visited.length, 2);
});

test("closed sessions and unrelated WebDriver errors are not swallowed as page load timeouts", async () => {
  for (const error of [new seleniumError.NoSuchSessionError("Session closed"), new Error("Network refused")]) {
    const f = fixture({ navigations: [error] });
    await assert.rejects(openAnyWeblinkPage(f.context, f.driver, anyweblinkViewerUrl), error);
    assert.equal(f.visited.length, 1);
    assert.equal(f.commands.length, 0);
  }
  const error = new seleniumError.NoSuchSessionError("Session closed during recovery");
  const f = fixture({ navigations: [timeout()], stopLoading: async () => { throw error; } });
  await assert.rejects(openAnyWeblinkPage(f.context, f.driver, anyweblinkViewerUrl), error);
  assert.equal(f.visited.length, 1);
});

test("Stop during navigation or recovery prevents another command or navigation", async () => {
  const f = fixture();
  f.driver.get = async () => { f.controller.abort(); throw timeout(); };
  await assert.rejects(openAnyWeblinkPage(f.context, f.driver, anyweblinkViewerUrl), CancelledError);
  assert.equal(f.commands.length, 0);
  const g = fixture({ navigations: [timeout()] });
  g.driver.executeScript = async <T>() => { g.controller.abort(); return snapshot() as unknown as T; };
  await assert.rejects(openAnyWeblinkPage(g.context, g.driver, anyweblinkViewerUrl), CancelledError);
  assert.equal(g.visited.length, 1);
  assert.ok(!g.logs.some(line => line.includes("resuming monitoring")));
});

test("the screenshot's stalled zero countdown recovers from a reload timeout and continues monitoring", async t => {
  let elapsed = 0, navigations = 0, resumedPolls = 0, stoppedLoads = 0;
  t.mock.method(Date, "now", () => elapsed);
  const f = fixture();
  const driver = {
    get: async (url: string) => {
      assert.equal(url, anyweblinkViewerUrl);
      if (++navigations === 2) throw timeout();
    },
    getAllWindowHandles: async () => ["main"],
    switchTo: () => ({ window: async () => undefined, defaultContent: async () => undefined }),
    executeScript: async () => navigations < 2 ? snapshot() : resumedPolls < 2 ?
      snapshot({ siteId: "737", remaining: 20, points: 367.4 }) :
      snapshot({ siteId: null, remaining: null, text: "No sites available." }),
    sendDevToolsCommand: async (command: string) => { assert.equal(command, "Page.stopLoading"); stoppedLoads += 1; },
  } as unknown as WebDriver;
  f.context.sleep = async ms => { elapsed += ms; if (navigations >= 2) resumedPolls += 1; };
  await monitorAnyWeblinkAutoSurf(f.context, driver, "main");
  assert.equal(navigations, 2);
  assert.equal(stoppedLoads, 1);
  assert.ok(f.logs.some(line => line.includes("Native countdown stalled")));
  assert.ok(f.logs.some(line => line.includes("outer page is usable")));
  assert.equal(f.logs.filter(line => line.includes("balance increased")).length, 1);
  assert.ok(f.logs.at(-1)?.includes("finished normally"));
});
