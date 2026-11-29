import assert from "node:assert/strict";
import test from "node:test";
import { error as seleniumError, type WebDriver } from "selenium-webdriver";
import { isViewtraderReadTimeout, readViewtraderPlayerState } from "../viewtrader-browser.js";
import { CancelledError } from "../runtime.js";
import { monitorViewtrader } from "../sites/viewtrader.js";
import type { ViewtraderSnapshot } from "../viewtrader-state.js";
import type { AutomationContext } from "../types.js";

function snapshot(overrides: Partial<ViewtraderSnapshot> = {}): ViewtraderSnapshot {
  return { url: "https://www.youtube.com/watch?v=test", surface: "youtube", authenticated: false,
    extensionVersion: null, account: "viewer", accountLines: [], usernameInput: null, passwordInput: null,
    loginButton: null, connectButton: null, confirmButton: null, watchButton: null, adSkipButton: null,
    stopButton: null, menuContent: null, menuStopButton: null, watchActive: false, playerError: "", playback: null,
    menuButton: null, menuOpen: false, connectionConfirmed: false, error: "", dockVisible: true,
    mode: "Watching videos", result: "", message: "Watch this video", status: "Watching", credits: 10,
    elapsed: 10, required: 78, videoId: "test", title: "Test video", ...overrides };
}

function fixture(errors: Error[] = []) {
  const controller = new AbortController(), logs: string[] = [], commands: string[] = [];
  let reads = 0, refreshes = 0;
  const context = { options: { headless: true, debugScreenshots: false }, signal: controller.signal,
    log: (line: string) => { logs.push(line); }, sleep: async () => undefined } as unknown as AutomationContext;
  const driver = { executeScript: async () => {
    reads++;
    const error = errors.shift();
    if (error) throw error;
    return snapshot();
  }, sendDevToolsCommand: async (command: string, params: object) => {
    commands.push(command);
    if (command === "Page.setWebLifecycleState") assert.deepEqual(params, { state: "active" });
    else assert.ok(["Page.bringToFront", "Page.stopLoading"].includes(command));
  }, getCurrentUrl: async () => "https://www.youtube.com/watch?v=test",
  navigate: () => ({ refresh: async () => { refreshes++; } }),
  } as unknown as WebDriver;
  return { context, controller, logs, commands, driver, counts: () => ({ reads, refreshes }) };
}

test("ScriptTimeoutError is handled explicitly, not mistaken for Selenium's distinct TimeoutError", () => {
  const error = new seleniumError.ScriptTimeoutError("script timeout");
  assert.equal(error instanceof seleniumError.TimeoutError, false);
  assert.equal(isViewtraderReadTimeout(error), true);
  assert.equal(isViewtraderReadTimeout(new seleniumError.TimeoutError("renderer timeout")), true);
  assert.equal(isViewtraderReadTimeout(new seleniumError.JavascriptError("bug")), false);
});

test("normal player reads do not wake, refresh, navigate, or change timeouts", async () => {
  const f = fixture();
  assert.equal((await readViewtraderPlayerState(f.context, f.driver)).elapsed, 10);
  assert.deepEqual(f.counts(), { reads: 1, refreshes: 0 });
  assert.deepEqual(f.commands, []);
  assert.deepEqual(f.logs, []);
});

test("1 script timeout reactivates and rereads the same tab without refresh or Skip", async () => {
  const f = fixture([new seleniumError.ScriptTimeoutError("script timeout")]);
  assert.equal((await readViewtraderPlayerState(f.context, f.driver)).videoId, "test");
  assert.deepEqual(f.counts(), { reads: 2, refreshes: 0 });
  assert.deepEqual(f.commands, ["Page.setWebLifecycleState", "Page.bringToFront"]);
  assert.ok(f.logs.some(line => line.includes("state reads recovered")));
  assert.ok(!f.logs.some(line => line.includes("Confirmed views:")));
});

test("2 consecutive timeouts refresh only the same YouTube player and permit fresh state reads", async () => {
  const f = fixture([new seleniumError.ScriptTimeoutError("script"), new seleniumError.TimeoutError("renderer")]);
  assert.equal((await readViewtraderPlayerState(f.context, f.driver)).videoId, "test");
  assert.deepEqual(f.counts(), { reads: 3, refreshes: 1 });
  assert.deepEqual(f.commands, ["Page.setWebLifecycleState", "Page.bringToFront", "Page.stopLoading"]);
});

test("a timed out refresh still receives its final state read instead of closing a usable player", async () => {
  const f = fixture([new seleniumError.ScriptTimeoutError("script"), new seleniumError.ScriptTimeoutError("script")]);
  f.driver.navigate = () => ({ refresh: async () => { throw new seleniumError.TimeoutError("pending navigation"); } }) as unknown as ReturnType<WebDriver["navigate"]>;
  assert.equal((await readViewtraderPlayerState(f.context, f.driver)).videoId, "test");
  assert.equal(f.counts().reads, 3);
});

test("persistent unresponsiveness is bounded and cannot turn into claimed views or an empty queue", async () => {
  const last = new seleniumError.ScriptTimeoutError("script timeout");
  const f = fixture([last, last, last]);
  await assert.rejects(readViewtraderPlayerState(f.context, f.driver), error => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /after 3 state read attempts/);
    assert.equal(error.cause, last);
    return true;
  });
  assert.deepEqual(f.counts(), { reads: 3, refreshes: 1 });
  assert.ok(!f.logs.some(line => line.includes("Confirmed views:") || line.includes("No campaigns available")));
});

test("successful reads restore the next independent timeout's retry allowance", async () => {
  const errors = [new seleniumError.ScriptTimeoutError("script")];
  const f = fixture(errors);
  await readViewtraderPlayerState(f.context, f.driver);
  errors.push(new seleniumError.ScriptTimeoutError("script"));
  await readViewtraderPlayerState(f.context, f.driver);
  assert.deepEqual(f.counts(), { reads: 4, refreshes: 0 });
});

test("unrelated WebDriver faults, lost sessions, alerts, and closed windows are not swallowed as timeouts", async () => {
  for (const error of [new seleniumError.JavascriptError("script bug"), new seleniumError.NoSuchSessionError("closed"),
    new seleniumError.NoSuchWindowError("closed"), new seleniumError.UnexpectedAlertOpenError("alert")]) {
    const f = fixture([error]);
    await assert.rejects(readViewtraderPlayerState(f.context, f.driver), actual => actual === error);
    assert.deepEqual(f.counts(), { reads: 1, refreshes: 0 });
    assert.deepEqual(f.commands, []);
  }
});

test("unsupported lifecycle commands do not prevent the ordinary read retry", async () => {
  const f = fixture([new seleniumError.ScriptTimeoutError("script")]);
  (f.driver as unknown as { sendDevToolsCommand: () => Promise<void> }).sendDevToolsCommand = async () => {
    throw new seleniumError.UnknownCommandError("method unavailable");
  };
  assert.equal((await readViewtraderPlayerState(f.context, f.driver)).videoId, "test");
  assert.deepEqual(f.counts(), { reads: 2, refreshes: 0 });
});

test("a lost browser during activation is not hidden or retried", async () => {
  const f = fixture([new seleniumError.ScriptTimeoutError("script")]);
  (f.driver as unknown as { sendDevToolsCommand: () => Promise<void> }).sendDevToolsCommand = async () => {
    throw new seleniumError.NoSuchSessionError("closed");
  };
  await assert.rejects(readViewtraderPlayerState(f.context, f.driver), seleniumError.NoSuchSessionError);
  assert.deepEqual(f.counts(), { reads: 1, refreshes: 0 });
});

test("recovery does not refresh a redirected, lookalike, or credential bearing origin", async () => {
  for (const url of ["https://www.youtube.com.evil.example/watch?v=test", "https://elsewhere.example/", "https://user@www.youtube.com/watch?v=test"]) {
    const f = fixture([new seleniumError.ScriptTimeoutError("script"), new seleniumError.ScriptTimeoutError("script")]);
    f.driver.getCurrentUrl = async () => url;
    await assert.rejects(readViewtraderPlayerState(f.context, f.driver), /No recovery navigation/);
    assert.equal(f.counts().refreshes, 0);
    assert.ok(!f.commands.includes("Page.stopLoading"));
  }
});

test("Stop before or during activation prevents further commands and navigation", async () => {
  const f = fixture([new seleniumError.ScriptTimeoutError("script")]);
  f.controller.abort();
  await assert.rejects(readViewtraderPlayerState(f.context, f.driver), CancelledError);
  assert.equal(f.counts().reads, 0);
  const g = fixture([new seleniumError.ScriptTimeoutError("script")]);
  (g.driver as unknown as { sendDevToolsCommand: () => Promise<void> }).sendDevToolsCommand = async () => { g.controller.abort(); };
  await assert.rejects(readViewtraderPlayerState(g.context, g.driver), CancelledError);
  assert.deepEqual(g.counts(), { reads: 1, refreshes: 0 });
});

test("the reported timeout after 11 validations can resume into the next video without another completed view being invented", async t => {
  const f = fixture();
  let reads = 0, now = 0;
  t.mock.method(Date, "now", () => now);
  f.driver.switchTo = () => ({ window: async () => undefined }) as unknown as ReturnType<WebDriver["switchTo"]>;
  f.driver.executeScript = (async () => {
    reads++;
    if (reads <= 11) return snapshot({ videoId: `video${reads}`, result: "View validated", credits: 692 + 2 * (reads - 1) });
    if (reads === 12) throw new seleniumError.ScriptTimeoutError("script timeout");
    if (reads === 13) return snapshot({ elapsed: null, required: null, message: "Opening the next video...", playerError: "Something went wrong" });
    if (reads === 14) return snapshot({ videoId: "next", elapsed: 1 });
    return snapshot({ videoId: "next", result: "View validated", credits: 716 });
  }) as WebDriver["executeScript"];
  f.context.sleep = async ms => { now += ms; if (reads >= 15) f.controller.abort(); };
  await assert.rejects(monitorViewtrader(f.context, f.driver, "main"), CancelledError);
  assert.equal(f.counts().refreshes, 0);
  assert.equal(f.logs.filter(line => line.includes("Confirmed views:")).length, 12);
  assert.ok(f.logs.some(line => line.includes("Confirmed views: 12")));
});
