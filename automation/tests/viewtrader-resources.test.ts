import assert from "node:assert/strict";
import test from "node:test";
import { error as seleniumError, type WebDriver, type WebElement } from "selenium-webdriver";
import { setViewtraderQuality } from "../viewtrader-quality.js";
import { YOUTUBE_QUALITY_UI, type YouTubeQualityState } from "../youtube-quality.js";
import { pruneViewtraderTabs } from "../viewtrader-recovery.js";
import { isViewtraderTabCrash, recoverViewtraderTab } from "../viewtrader-browser.js";
import { monitorViewtrader, monitorViewtraderWithRecovery } from "../sites/viewtrader.js";
import { CancelledError } from "../runtime.js";
import type { ViewtraderSnapshot } from "../viewtrader-state.js";
import type { AutomationContext } from "../types.js";
import { qualityDom } from "./quality-dom.js";

function fixture() {
  const controller = new AbortController(), logs: string[] = [];
  const context = { options: { siteId: "viewtrader", debugScreenshots: false }, signal: controller.signal,
    log: (line: string) => { logs.push(line); }, sleep: async () => undefined } as unknown as AutomationContext;
  return { context, controller, logs };
}

function snapshot(overrides: Partial<ViewtraderSnapshot> = {}): ViewtraderSnapshot {
  return { url: "https://www.youtube.com/watch?v=test", surface: "youtube", authenticated: false,
    extensionVersion: null, account: "viewer", accountLines: [], usernameInput: null, passwordInput: null,
    loginButton: null, connectButton: null, confirmButton: null, watchButton: null, adSkipButton: null,
    stopButton: null, menuContent: null, menuStopButton: null, watchActive: false, playerError: "", playback: null,
    menuButton: null, menuOpen: false, connectionConfirmed: false, error: "", dockVisible: true,
    mode: "Watching videos", result: "", message: "Watch this video", status: "Watching", credits: 10,
    elapsed: 1, required: 60, videoId: "test", title: "Test video", ...overrides };
}

function qualityFixture(heights = [1080, 720, 240, 144], selected = 1080) {
  const f = fixture(), actions: string[] = [];
  let menu = false, options = false, url = "https://www.youtube.com/watch?v=test";
  let optionError: Error | null = null, advanceOnQuality = false;
  let delayedSettings = 0;
  const element = (label: string, click: () => void) => ({
    click: async () => click(), isDisplayed: async () => true, getText: async () => label,
    getAttribute: async () => null, findElements: async () => [],
  }) as unknown as WebElement;
  const player = element("player", () => assert.fail("The quality selector must not click the video"));
  const settings = element("settings", () => { menu = !menu; options = false; actions.push("settings"); });
  settings.getAttribute = async () => menu ? "true" : "false";
  const quality = element("Quality", () => { options = true; actions.push("quality"); if (advanceOnQuality) url = "https://www.youtube.com/watch?v=next"; });
  quality.findElements = async () => [element("Quality", () => undefined)];
  const choices = heights.map(height => {
    const row = element(`${height}p`, () => {
      if (optionError) throw optionError;
      selected = height; menu = false; actions.push(`select:${height}`);
    });
    row.getAttribute = async () => selected === height ? "true" : "false";
    return row;
  });
  const driver = { getCurrentUrl: async () => url,
    executeScript: async (script: string, input: { action: string; videoId: string | null; height: number | null; timeOrigin: number | null }) => {
      assert.equal(script, YOUTUBE_QUALITY_UI);
      const current = new URL(url);
      const state: YouTubeQualityState = { valid: current.origin === "https://www.youtube.com" &&
        current.searchParams.get("v") === (input.videoId || "test") && !current.username,
        reason: "video_changed", videoId: current.searchParams.get("v") || "", timeOrigin: 1,
        player: true, settings: true, open: menu, quality: menu && !options,
        options: menu && options ? heights : [], selected: menu ? selected : null, clicked: false,
        videoWidth: 426, videoHeight: selected, playing: true };
      if (!state.valid) return state;
      state.reason = "controls_not_ready";
      if (delayedSettings > 0) { delayedSettings--; state.settings = false; }
      if (input.action === "open" && !menu && state.settings) { await settings.click(); state.clicked = true; }
      if (input.action === "quality" && menu && !options) { await quality.click(); state.clicked = true; }
      if (input.action === "select" && menu && options) {
        const index = heights.indexOf(input.height!);
        if (index >= 0 && selected !== input.height) { await choices[index].click(); state.clicked = true; }
      }
      if (input.action === "close" && menu) { await settings.click(); state.clicked = true; }
      return state;
    },
    findElements: async (by: { value: string }) => {
      if (by.value.includes("movie_player") && !by.value.includes(" ")) return [player];
      if (by.value === "#movie_player .ytp-settings-button") return [settings];
      if (by.value === "#movie_player .ytp-settings-menu .ytp-menuitem") return !menu ? [] : options ? choices : [quality];
      assert.fail(`Unexpected selector ${by.value}`);
    }, actions: () => ({ move: () => ({ perform: async () => { actions.push("hover"); } }) }),
  } as unknown as WebDriver;
  return { ...f, actions, driver, selected: () => selected, setUrl: (next: string) => { url = next; },
    failOption: (error: Error) => { optionError = error; }, advance: () => { advanceOnQuality = true; },
    delaySettings: (reads: number) => { delayedSettings = reads; } };
}

test("Viewtrader prefers 144p by hovering and using Quality controls without clicking or pausing video", async () => {
  const f = qualityFixture();
  assert.equal(await setViewtraderQuality(f.context, f.driver, "test"), 144);
  assert.equal(f.selected(), 144);
  assert.deepEqual(f.actions, ["hover", "hover", "settings", "quality", "select:144", "settings", "settings"]);
  assert.deepEqual(f.logs, []);
});

test("quality falls back to 240p only when 144p is unavailable and never selects higher quality or Auto", async () => {
  const f = qualityFixture([1080, 720, 240]);
  assert.equal(await setViewtraderQuality(f.context, f.driver, "test"), 240);
  const g = qualityFixture([1080, 720]);
  g.context.options.debugScreenshots = true;
  assert.equal(await setViewtraderQuality(g.context, g.driver, "test"), null);
  assert.equal(g.selected(), 1080);
  assert.ok(!g.actions.some(action => action.startsWith("select:")));
  assert.deepEqual(g.logs, []);
});

test("quality waits for hover controls to become visible instead of failing on their fade in", async () => {
  const f = qualityFixture();
  f.delaySettings(3);
  assert.equal(await setViewtraderQuality(f.context, f.driver, "test"), 144);
  assert.equal(f.actions.filter(action => action === "hover").length, 2);
  assert.equal(f.selected(), 144);
});

test("already selected 240p is not selected again and the app's menu is closed", async () => {
  const f = qualityFixture([720, 360, 240], 240);
  assert.equal(await setViewtraderQuality(f.context, f.driver, "test"), 240);
  assert.ok(!f.actions.includes("select:240"));
  assert.equal(f.actions.at(-1), "settings");
});

test("a manually selected 240p setting is lowered to 144p when offered without emitting quality logs", async () => {
  const f = qualityDom([720, 240, 144]);
  f.manuallySelected(240);
  assert.equal(await setViewtraderQuality(f.context, f.driver, "test"), 144);
  assert.equal(f.selected(), 144);
  assert.equal(f.actions.filter(action => action === "select:144").length, 1);
  assert.deepEqual(f.logs, []);
});

test("replaced quality controls do not end viewing, but actual renderer crashes propagate for recovery", async () => {
  const f = qualityFixture();
  f.failOption(new seleniumError.StaleElementReferenceError("replaced"));
  assert.equal(await setViewtraderQuality(f.context, f.driver, "test"), null);
  const g = qualityFixture();
  g.failOption(new seleniumError.WebDriverError("tab crashed"));
  await assert.rejects(setViewtraderQuality(g.context, g.driver, "test"), /tab crashed/);
});

test("quality selection does not affect a different video, origin, or website adapter", async () => {
  const f = qualityFixture();
  f.advance();
  assert.equal(await setViewtraderQuality(f.context, f.driver, "test"), null);
  assert.ok(!f.actions.some(action => action.startsWith("select:")));
  for (const url of ["https://www.youtube.com.evil.example/watch?v=test", "https://user@www.youtube.com/watch?v=test"]) {
    const g = qualityFixture();
    g.setUrl(url);
    assert.equal(await setViewtraderQuality(g.context, g.driver, "test"), null);
    assert.deepEqual(g.actions, []);
  }
  const h = qualityFixture();
  h.context.options.siteId = "traffup";
  assert.equal(await setViewtraderQuality(h.context, h.driver, "test"), null);
  assert.deepEqual(h.actions, []);
});

test("Stop prevents quality actions", async () => {
  const f = qualityFixture();
  f.controller.abort();
  await assert.rejects(setViewtraderQuality(f.context, f.driver, "test"), CancelledError);
  assert.deepEqual(f.actions, []);
});

test("a confirmed 144p choice is kept across reloads without more quality actions or messages", async t => {
  const f = qualityFixture();
  let now = 0, reads = 0;
  t.mock.method(Date, "now", () => now);
  const qualityUI = f.driver.executeScript.bind(f.driver);
  f.driver.switchTo = (() => ({ window: async () => undefined })) as unknown as WebDriver["switchTo"];
  f.driver.executeScript = (async (script: string, ...args: unknown[]) => {
    if (script === YOUTUBE_QUALITY_UI) return qualityUI(script, ...args);
    reads++;
    return snapshot({ documentTimeOrigin: reads < 3 ? 1 : 2, playback: { time: reads, duration: 60, playing: true, ad: false, loop: false } });
  }) as WebDriver["executeScript"];
  f.context.sleep = async ms => { now += ms; if (reads >= 4) f.controller.abort(); };
  await assert.rejects(monitorViewtrader(f.context, f.driver, "main"), CancelledError);
  assert.equal(f.actions.filter(action => action === "hover").length, 2);
  assert.equal(f.actions.filter(action => action === "select:144").length, 1);
  assert.ok(!f.logs.some(line => /quality/i.test(line)));
});

test("a 240p fallback only checks for 144p later and stops checking after that silent reduction", async t => {
  const f = qualityDom([720, 360, 240]);
  f.context.options.debugScreenshots = false;
  let now = 0, reads = 0;
  const attempts: number[] = [];
  t.mock.method(Date, "now", () => now);
  const qualityUI = f.driver.executeScript.bind(f.driver);
  f.driver.switchTo = (() => ({ window: async () => undefined })) as unknown as WebDriver["switchTo"];
  f.driver.executeScript = (async (script: string, ...args: unknown[]) => {
    if (script === YOUTUBE_QUALITY_UI) return qualityUI(script, ...args);
    reads++;
    if (now >= 60_000) f.setHeights([720, 360, 240, 144]);
    return snapshot({ documentTimeOrigin: reads, playback: { time: reads, duration: 150, playing: true, ad: false, loop: false } });
  }) as WebDriver["executeScript"];
  const nativeActions = f.driver.actions.bind(f.driver);
  f.driver.actions = (() => { attempts.push(now); return nativeActions(); }) as WebDriver["actions"];
  f.context.sleep = async ms => { now += ms; if (now >= 100_000) f.controller.abort(); };
  await assert.rejects(monitorViewtrader(f.context, f.driver, "main"), CancelledError);
  assert.deepEqual(f.actions.filter(action => action.startsWith("select:")), ["select:240", "select:144"]);
  assert.equal(attempts.length, 6);
  assert.ok(attempts[2] - attempts[0] >= 30_000);
  assert.ok(attempts[4] - attempts[2] >= 30_000);
  assert.ok(!f.logs.some(line => /quality/i.test(line)));
});

test("a new video gets its own silent quality choice", async t => {
  const f = qualityDom([720, 240, 144]);
  let now = 0, reads = 0;
  t.mock.method(Date, "now", () => now);
  const qualityUI = f.driver.executeScript.bind(f.driver);
  f.driver.switchTo = (() => ({ window: async () => undefined })) as unknown as WebDriver["switchTo"];
  f.driver.executeScript = (async (script: string, ...args: unknown[]) => {
    if (script === YOUTUBE_QUALITY_UI) return qualityUI(script, ...args);
    reads++;
    const videoId = reads < 4 ? "test" : "next";
    f.setUrl(`https://www.youtube.com/watch?v=${videoId}`);
    return snapshot({ videoId, documentTimeOrigin: 1, playback: { time: reads, duration: 60, playing: true, ad: false, loop: false } });
  }) as WebDriver["executeScript"];
  f.context.sleep = async ms => { now += ms; if (reads >= 6) f.controller.abort(); };
  await assert.rejects(monitorViewtrader(f.context, f.driver, "main"), CancelledError);
  assert.equal(f.actions.filter(action => action === "hover").length, 4);
  assert.equal(f.actions.filter(action => action === "select:144").length, 1);
  assert.ok(!f.logs.some(line => /quality/i.test(line)));
});

test("unready quality controls receive only 3 spaced attempts without interrupting playback", async t => {
  const f = qualityFixture([1080, 720]);
  let now = 0, reads = 0;
  t.mock.method(Date, "now", () => now);
  const qualityUI = f.driver.executeScript.bind(f.driver);
  f.driver.switchTo = (() => ({ window: async () => undefined })) as unknown as WebDriver["switchTo"];
  f.driver.executeScript = (async (script: string, ...args: unknown[]) => {
    if (script === YOUTUBE_QUALITY_UI) return qualityUI(script, ...args);
    reads++;
    return snapshot({ documentTimeOrigin: 1, playback: { time: reads, duration: 60, playing: true, ad: false, loop: false } });
  }) as WebDriver["executeScript"];
  f.context.sleep = async ms => { now += ms; if (now >= 25_000) f.controller.abort(); };
  await assert.rejects(monitorViewtrader(f.context, f.driver, "main"), CancelledError);
  assert.equal(f.actions.filter(action => action === "hover").length, 6);
  assert.ok(!f.logs.some(line => /quality/i.test(line)));
});

test("managed tab cleanup closes unused login and extension tabs, retains the player and restores selection", async () => {
  const f = fixture(), handles = new Set(["player", "login", "onboarding"]), closed: string[] = [];
  let current = "player";
  const driver = { getAllWindowHandles: async () => [...handles],
    switchTo: () => ({ window: async (handle: string) => { current = handle; } }),
    getCurrentUrl: async () => current === "login" ? "https://viewtrader.net/" : "chrome-extension://blocker/onboarding.html",
    close: async () => { assert.notEqual(current, "player"); closed.push(current); handles.delete(current); },
  } as unknown as WebDriver;
  await pruneViewtraderTabs(f.context, driver, "player");
  assert.deepEqual(closed, ["login", "onboarding"]);
  assert.deepEqual([...handles], ["player"]);
  assert.equal(current, "player");
});

test("tab cleanup refuses a missing player and cannot operate on other site sessions or after Stop", async () => {
  const f = fixture();
  const driver = { getAllWindowHandles: async () => [] } as unknown as WebDriver;
  await assert.rejects(pruneViewtraderTabs(f.context, driver, "missing"), seleniumError.NoSuchWindowError);
  f.context.options.siteId = "traffup";
  await pruneViewtraderTabs(f.context, driver, "missing");
  f.context.options.siteId = "viewtrader";
  f.controller.abort();
  await assert.rejects(pruneViewtraderTabs(f.context, driver, "missing"), CancelledError);
});

test("only actual WebDriver tab crash errors trigger renderer recovery", () => {
  assert.equal(isViewtraderTabCrash(new seleniumError.WebDriverError("tab crashed\nSession info")), true);
  assert.equal(isViewtraderTabCrash(new Error("web page says tab crashed")), false);
  assert.equal(isViewtraderTabCrash(new seleniumError.ScriptTimeoutError("script timeout")), false);
  assert.equal(isViewtraderTabCrash(new seleniumError.NoSuchWindowError("closed")), false);
});

test("a recoverable renderer reload keeps the original tab and does not create a second player", async () => {
  const f = fixture();
  let refreshes = 0;
  const driver = { navigate: () => ({ refresh: async () => { refreshes++; } }),
    executeScript: async () => snapshot(),
    getBidi: async () => { assert.fail("No replacement is needed"); },
  } as unknown as WebDriver;
  assert.equal(await recoverViewtraderTab(f.context, driver, "player"), "player");
  assert.equal(refreshes, 1);
});

test("a dead renderer is replaced in its original browser window and only the dead context is closed", async () => {
  const f = fixture(), commands: unknown[] = [];
  let selected = "dead";
  const driver = { navigate: () => ({ refresh: async () => { throw new seleniumError.WebDriverError("tab crashed"); } }),
    getBidi: async () => ({ send: async (command: { method: string }) => {
      commands.push(command);
      return command.method === "browsingContext.create" ? { result: { context: "replacement" } } : { result: {} };
    } }), switchTo: () => ({ window: async (handle: string) => { selected = handle; } }),
  } as unknown as WebDriver;
  assert.equal(await recoverViewtraderTab(f.context, driver, "dead"), "replacement");
  assert.equal(selected, "replacement");
  assert.deepEqual(commands, [
    { method: "browsingContext.create", params: { type: "tab", referenceContext: "dead", background: false } },
    { method: "browsingContext.close", params: { context: "dead" } },
  ]);
});

test("renderer recovery is scoped and cancellation, unrelated errors, or failed old tab closure cannot start another earning player", async () => {
  const f = fixture();
  f.context.options.siteId = "traffup";
  await assert.rejects(recoverViewtraderTab(f.context, {} as WebDriver, "dead"), /only for Viewtrader/);
  f.context.options.siteId = "viewtrader";
  f.controller.abort();
  await assert.rejects(recoverViewtraderTab(f.context, {} as WebDriver, "dead"), CancelledError);
  const g = fixture();
  const driver = { navigate: () => ({ refresh: async () => { throw new seleniumError.JavascriptError("unrelated bug"); } }) } as unknown as WebDriver;
  await assert.rejects(recoverViewtraderTab(g.context, driver, "dead"), seleniumError.JavascriptError);
  const failed = { navigate: () => ({ refresh: async () => { throw new seleniumError.WebDriverError("tab crashed"); } }),
    getBidi: async () => ({ send: async (command: { method: string }) => command.method === "browsingContext.create"
      ? { result: { context: "new" } } : { error: "unable to close" } }),
    switchTo: () => ({ window: async () => undefined }),
  } as unknown as WebDriver;
  await assert.rejects(recoverViewtraderTab(g.context, failed, "dead"), /second earning player was not started/);
});

test("renderer recovery preserves confirmed view totals and does not recount a receipt shown after reload", async () => {
  const f = fixture();
  const states: (ViewtraderSnapshot | Error)[] = [
    snapshot({ result: "View validated", credits: 12 }), new seleniumError.WebDriverError("tab crashed"),
    snapshot(), snapshot({ result: "View validated", credits: 12 }),
    snapshot({ videoId: "next" }), snapshot({ videoId: "next", result: "View validated", credits: 14 }),
  ];
  const driver = { switchTo: () => ({ window: async () => undefined }),
    executeScript: async () => { const state = states.shift(); if (state instanceof Error) throw state; return state; },
    navigate: () => ({ refresh: async () => undefined }),
  } as unknown as WebDriver;
  f.context.sleep = async () => { if (!states.length) f.controller.abort(); };
  const session = { player: "main", progress: { validated: 0, lastReceipt: "" } };
  await assert.rejects(monitorViewtraderWithRecovery(f.context, driver, session), CancelledError);
  assert.equal(session.progress.validated, 2);
  assert.equal(f.logs.filter(line => line.includes("Confirmed views:")).length, 2);
});

test("repeated renderer crashes stop after 2 recovery attempts without inferring views", async () => {
  const f = fixture();
  let refreshing = false, refreshes = 0;
  const driver = { switchTo: () => ({ window: async () => undefined }),
    executeScript: async () => {
      if (refreshing) { refreshing = false; return snapshot(); }
      throw new seleniumError.WebDriverError("tab crashed");
    }, navigate: () => ({ refresh: async () => { refreshing = true; refreshes++; } }),
  } as unknown as WebDriver;
  await assert.rejects(monitorViewtraderWithRecovery(f.context, driver, { player: "main", progress: { validated: 0, lastReceipt: "" } }),
    /after 2 recovery attempts/);
  assert.equal(refreshes, 2);
  assert.ok(!f.logs.some(line => line.includes("Confirmed views:")));
});
