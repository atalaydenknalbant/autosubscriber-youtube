import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { error as seleniumError, type WebDriver, type WebElement } from "selenium-webdriver";
import { CancelledError } from "../runtime.js";
import { closeViewtrader, refreshViewtraderError, skipViewtraderError, stopViewtraderPlayer } from "../viewtrader-recovery.js";
import { readViewtraderState, viewtraderPlaybackAdvanced, viewtraderPlayerErrorSelector, type ViewtraderSnapshot } from "../viewtrader-state.js";
import { monitorViewtrader } from "../sites/viewtrader.js";
import { needsNativePlayerStop, workerStopTimeout } from "../worker-shutdown.js";
import type { AutomationContext } from "../types.js";

function snapshot(overrides: Partial<ViewtraderSnapshot> = {}): ViewtraderSnapshot {
  return { url: "https://www.youtube.com/watch?v=test", surface: "youtube", authenticated: false,
    extensionVersion: null, account: "viewer", accountLines: [], usernameInput: null, passwordInput: null,
    loginButton: null, connectButton: null, confirmButton: null, watchButton: null, adSkipButton: null,
    stopButton: null, menuContent: null, menuStopButton: null, watchActive: false, playerError: "", playback: null,
    menuButton: null, menuOpen: false, connectionConfirmed: false, error: "", dockVisible: true,
    mode: "Watching videos", result: "", message: "Watch this video", status: "Watching", credits: 10,
    elapsed: 40, required: 74, videoId: "test", title: "Test video", ...overrides };
}
function fixture() {
  const controller = new AbortController(), logs: string[] = [];
  const context = { options: { debugScreenshots: false }, signal: controller.signal,
    log: (line: string) => { logs.push(line); }, sleep: async () => undefined,
    setDriver: () => undefined } as unknown as AutomationContext;
  return { context, controller, logs };
}
const playbackError = "Something went wrong. Refresh or try again later.";
const removedVideoError = "Video unavailable\nThis video has been removed by the uploader";
const unavailablePanelSelector = 'ytd-background-promo-renderer:has(img[src*="/img/desktop/unavailable/"]) .promo-message';

function playback(time: number, overrides: Partial<NonNullable<ViewtraderSnapshot["playback"]>> = {}) {
  return { time, duration: 600, playing: true, loop: false, ad: false, ...overrides };
}

test("the reader observes only the visible YouTube media element without altering playback", async () => {
  const video = { currentTime: 12.5, duration: 600, paused: false, ended: false, error: null, readyState: 4, loop: false,
    getClientRects: () => [{}], checkVisibility: () => true };
  const document = { title: "Test", getElementById: () => null,
    querySelectorAll: (selector: string) => selector === "#movie_player video" ? [video] : [] };
  const driver = { executeScript: async (script: string) => runInNewContext(`(function(){${script}})()`, {
    document, location: new URL("https://www.youtube.com/watch?v=test"), URLSearchParams,
  }) } as unknown as WebDriver;
  assert.equal((await readViewtraderState(driver)).playback?.time, 12.5);
  assert.equal((await readViewtraderState(driver)).playback?.playing, true);
  video.paused = true;
  assert.equal((await readViewtraderState(driver)).playback?.playing, false);
});

test("advancing media and normal loops count as recovery, but a playing flag alone does not", () => {
  const before = snapshot({ playerError: playbackError, playback: playback(10) });
  assert.equal(viewtraderPlaybackAdvanced(before, snapshot({ playerError: playbackError, playback: playback(11) })), true);
  assert.equal(viewtraderPlaybackAdvanced(before, snapshot({ playerError: playbackError, playback: playback(10) })), false);
  assert.equal(viewtraderPlaybackAdvanced(before, snapshot({ playerError: playbackError, playback: playback(11, { playing: false }) })), false);
  assert.equal(viewtraderPlaybackAdvanced(before, snapshot({ videoId: "next", playback: playback(11) })), false);
  assert.equal(viewtraderPlaybackAdvanced(snapshot({ playback: playback(0.8, { duration: 1, loop: true }) }),
    snapshot({ playback: playback(0.2, { duration: 1, loop: true }) }), 400), true);
});

test("Skip is prevented when media advances despite a lingering player error", async t => {
  const f = fixture();
  let now = 0, clicks = 0;
  t.mock.method(Date, "now", () => now);
  const driver = { executeScript: async (_script: string, ...args: unknown[]) => {
    if (args.length) { clicks++; return true; }
    return snapshot({ playerError: playbackError, playback: playback(now / 1000) });
  } } as unknown as WebDriver;
  f.context.sleep = async ms => { now += ms; };
  assert.equal(await skipViewtraderError(f.context, driver, "test"), false);
  assert.equal(clicks, 0);
});

test("ongoing video is not refreshed, skipped, or stopped by stale error text and a stalled overlay counter", async t => {
  const f = fixture();
  let now = 0, reloads = 0;
  t.mock.method(Date, "now", () => now);
  const driver = { switchTo: () => ({ window: async () => undefined }),
    executeScript: async (_script: string, ...args: unknown[]) => {
      assert.equal(args.length, 0, "The playing video must not receive Skip");
      return snapshot({ playerError: playbackError, playback: playback(now / 1000) });
    }, navigate: () => ({ refresh: async () => { reloads++; } }),
  } as unknown as WebDriver;
  f.context.sleep = async ms => { now += ms; if (now > 240_000) f.controller.abort(); };
  await assert.rejects(monitorViewtrader(f.context, driver, "main"), CancelledError);
  assert.equal(reloads, 0);
  assert.ok(!f.logs.some(line => line.includes("Confirmed views:")));
});

test("3 separate interruptions of the same video each get a refresh after playback recovers, never an automatic Skip", async t => {
  const f = fixture();
  let now = 0, reloads = 0;
  t.mock.method(Date, "now", () => now);
  const states = [0, 1, 2].flatMap(round => [
    snapshot({ elapsed: round * 10, playerError: playbackError }),
    snapshot({ elapsed: round * 10, playerError: playbackError }),
    snapshot({ elapsed: round * 10, playerError: playbackError }),
    snapshot({ elapsed: round * 10 + 1 }), snapshot({ elapsed: round * 10 + 2 }),
  ]);
  states.push(snapshot({ result: "View validated", credits: 14 }));
  const driver = { switchTo: () => ({ window: async () => undefined }),
    executeScript: async (_script: string, ...args: unknown[]) => {
      assert.equal(args.length, 0, "A new interruption must refresh instead of using the old failure's Skip path");
      return states.shift();
    }, navigate: () => ({ refresh: async () => { reloads++; } }),
  } as unknown as WebDriver;
  f.context.sleep = async ms => { now += ms; if (!states.length) f.controller.abort(); };
  await assert.rejects(monitorViewtrader(f.context, driver, "main"), CancelledError);
  assert.equal(reloads, 3);
  assert.equal(f.logs.filter(line => line.includes("Confirmed views:")).length, 1);
});

test("only visible player error renderers trigger recovery, not hidden errors or page copy", async () => {
  const node = (innerText: string, visible = true) => ({ innerText, getClientRects: () => visible ? [{}] : [], checkVisibility: () => visible });
  let errors = [node(playbackError, false)];
  const document = { title: "Test", getElementById: () => null,
    querySelectorAll: (selector: string) => selector === viewtraderPlayerErrorSelector ? errors : [] };
  const driver = { executeScript: async (script: string) => runInNewContext(`(function(){${script}})()`, {
    document, location: new URL("https://www.youtube.com/watch?v=test"), URLSearchParams,
  }) } as unknown as WebDriver;
  assert.equal((await readViewtraderState(driver)).playerError, "");
  errors.push(node(playbackError));
  assert.equal((await readViewtraderState(driver)).playerError, playbackError);
});

test("the full page unavailable panel is detected without a movie player, but hidden panels and unrelated copy are ignored", async () => {
  let shown = true;
  const panel = { innerText: removedVideoError, getClientRects: () => shown ? [{}] : [], checkVisibility: () => shown };
  const document = { title: "YouTube", body: { innerText: removedVideoError }, getElementById: () => null,
    querySelectorAll: (selector: string) => selector.split(", ").includes(unavailablePanelSelector) ? [panel] : [] };
  const driver = { executeScript: async (script: string) => runInNewContext(`(function(){${script}})()`, {
    document, location: new URL("https://www.youtube.com/watch?v=removed"), URLSearchParams,
  }) } as unknown as WebDriver;
  const state = await readViewtraderState(driver);
  assert.equal(state.playerError, removedVideoError);
  assert.equal(state.playback, null);
  shown = false;
  assert.equal((await readViewtraderState(driver)).playerError, "");
});

test("a removed video refreshes once then uses native Skip and continues without crediting the removed visit", async t => {
  const f = fixture();
  let now = 0, reloads = 0, skips = 0, nextReads = 0;
  t.mock.method(Date, "now", () => now);
  const node = (innerText: string) => ({ innerText, getClientRects: () => [{}], checkVisibility: () => true });
  const skip = { ...node("Skip"), disabled: false, getAttribute: () => null, click: () => { skips++; } };
  const dock = { ...node(""), classList: { contains: (name: string) => name === "vtd--open" },
    querySelector: (selector: string) => ({
      ".vtd-title": node("Watching videos"), ".vtd-body": node("Watch this video"), ".vtd-status": node("Watching"),
      ".vtd-credits > b": node(nextReads >= 3 ? "12" : "10"), ".vtd-count__now": node(nextReads >= 3 ? "69" : "0"),
      ".vtd-count__of": node("/69 s"), ".vtd-result__title": nextReads >= 3 ? node("View validated") : null,
    } as Record<string, object | null>)[selector] ?? null,
    querySelectorAll: (selector: string) => selector === ".vtd-foot button.vtd-link" ? [skip] : [],
  };
  const document = { title: "YouTube", getElementById: (id: string) => id === "vt-dock" ? dock : null,
    querySelectorAll: (selector: string) => !skips && selector.split(", ").includes(unavailablePanelSelector)
      ? [node(removedVideoError)] : [] };
  const driver = { switchTo: () => ({ window: async () => undefined }),
    executeScript: async (script: string, ...args: unknown[]) => {
      if (!args.length && skips) nextReads++;
      return runInNewContext(`(function(){${script}})(...args)`, {
        document, location: new URL(`https://www.youtube.com/watch?v=${skips ? "next" : "removed"}`), URLSearchParams, args,
      });
    }, navigate: () => ({ refresh: async () => { reloads++; } }),
  } as unknown as WebDriver;
  f.context.sleep = async ms => { now += ms; if (nextReads >= 5) f.controller.abort(); };
  const progress = { validated: 0, lastReceipt: "" };
  await assert.rejects(monitorViewtrader(f.context, driver, "main", progress), CancelledError);
  assert.equal(reloads, 1);
  assert.equal(skips, 1);
  assert.equal(progress.validated, 1);
  assert.match(progress.lastReceipt, /^next\|12\|View validated$/);
  assert.equal(f.logs.filter(line => line.includes("Confirmed views:")).length, 1);
  assert.ok(f.logs.some(line => line.includes("Native Skip confirmed")));
});

test("refresh rechecks video identity and never reloads a completed or recovered task", async () => {
  const f = fixture();
  let state = snapshot({ playerError: playbackError }), reloads = 0, waited = 0;
  const driver = { executeScript: async () => state,
    navigate: () => ({ refresh: async () => { reloads++; } }) } as unknown as WebDriver;
  f.context.sleep = async ms => { waited += ms; };
  assert.equal(await refreshViewtraderError(f.context, driver, "test"), true);
  assert.equal(reloads, 1);
  assert.equal(waited, 6000);
  assert.deepEqual(f.logs, []);
  for (const changes of [{ videoId: "next" }, { result: "View validated" }, { playerError: "" }]) {
    state = snapshot({ playerError: playbackError, ...changes });
    assert.equal(await refreshViewtraderError(f.context, driver, "test"), false);
  }
  assert.equal(reloads, 1);
});

test("YouTube refresh emits no warning or screenshot even with diagnostics enabled", async t => {
  const directory = await mkdtemp(join(tmpdir(), "viewtrader-quiet-test-"));
  try {
    const f = fixture();
    f.context.options.debugScreenshots = true;
    f.context.options.runtimeRoot = directory;
    let now = 0, reloads = 0, screenshots = 0;
    t.mock.method(Date, "now", () => now);
    const driver = { switchTo: () => ({ window: async () => undefined }),
      executeScript: async () => snapshot({ playerError: now >= 16_000 ? playbackError : "" }),
      navigate: () => ({ refresh: async () => { reloads++; } }),
      takeScreenshot: async () => { screenshots++; return ""; },
    } as unknown as WebDriver;
    f.context.sleep = async () => { now = 16_000; if (reloads) f.controller.abort(); };
    await assert.rejects(monitorViewtrader(f.context, driver, "main"), CancelledError);
    assert.equal(reloads, 1);
    assert.equal(screenshots, 0);
    assert.ok(!f.logs.some(line => /YouTube player error|Refreshing this video|diagnostic/i.test(line)));
    assert.deepEqual(await readdir(directory), []);
  } finally {
    assert.equal(dirname(directory), resolve(tmpdir()));
    assert.ok(basename(directory).startsWith("viewtrader-quiet-test-"));
    await rm(directory, { recursive: true, force: true });
  }
});

test("refresh timeout still allows inspection and Stop interrupts the recovery delay", async () => {
  const f = fixture();
  const driver = { executeScript: async () => snapshot({ playerError: playbackError }),
    navigate: () => ({ refresh: async () => { throw new seleniumError.TimeoutError("renderer"); } }) } as unknown as WebDriver;
  assert.equal(await refreshViewtraderError(f.context, driver, "test"), true);
  assert.ok(f.logs.some(line => line.includes("Refresh timed out")));
  f.controller.abort();
  await assert.rejects(refreshViewtraderError(f.context, driver, "test"), CancelledError);
  await assert.rejects(skipViewtraderError(f.context, driver, "test"), CancelledError);
});

test("persistent playback error refreshes once then skips once, without counting the failed task", async t => {
  const f = fixture();
  let now = 0, reloads = 0, skips = 0, afterSkip = 0;
  t.mock.method(Date, "now", () => now);
  const driver = { switchTo: () => ({ window: async () => undefined }),
    executeScript: async (_script: string, ...args: unknown[]) => {
      if (args.length) { skips++; return true; }
      if (!skips) return snapshot({ playerError: playbackError });
      afterSkip++;
      // A stale validation message during Skip must not be counted.
      if (afterSkip < 3) return snapshot({ result: "View validated" });
      return snapshot({ videoId: "next", elapsed: 0, playerError: "" });
    }, navigate: () => ({ refresh: async () => { reloads++; } }),
  } as unknown as WebDriver;
  f.context.sleep = async ms => { now += ms; if (afterSkip > 4) f.controller.abort(); };
  await assert.rejects(monitorViewtrader(f.context, driver, "main"), CancelledError);
  assert.equal(reloads, 1);
  assert.equal(skips, 1);
  assert.ok(f.logs.some(line => line.includes("Native Skip confirmed")));
  assert.ok(f.logs.some(line => line.includes("Native player selected Test video")));
  assert.ok(!f.logs.some(line => line.includes("Confirmed views:")));
});

test("a refresh that repairs playback never skips and normal validation remains counted", async t => {
  const f = fixture();
  let now = 0, reloads = 0, reads = 0;
  t.mock.method(Date, "now", () => now);
  const driver = { switchTo: () => ({ window: async () => undefined }),
    executeScript: async (_script: string, ...args: unknown[]) => {
      assert.equal(args.length, 0);
      reads++;
      return !reloads ? snapshot({ playerError: playbackError }) : snapshot({ result: "View validated" });
    }, navigate: () => ({ refresh: async () => { reloads++; } }),
  } as unknown as WebDriver;
  f.context.sleep = async ms => { now += ms; if (reads > 3) f.controller.abort(); };
  await assert.rejects(monitorViewtrader(f.context, driver, "main"), CancelledError);
  assert.equal(reloads, 1);
  assert.equal(f.logs.filter(line => line.includes("Confirmed views:")).length, 1);
});

test("native Skip waits for a next video or explicit empty queue and does not repeat submission", async t => {
  const f = fixture();
  let now = 0, clicks = 0;
  t.mock.method(Date, "now", () => now);
  const driver = { executeScript: async (_script: string, ...args: unknown[]) => {
    if (args.length) { clicks++; return true; }
    return !clicks || now < 2500 ? snapshot({ playerError: playbackError }) : snapshot({ result: "No campaigns available right now" });
  } } as unknown as WebDriver;
  f.context.sleep = async ms => { now += ms; };
  assert.equal(await skipViewtraderError(f.context, driver, "test"), true);
  assert.equal(clicks, 1);
  assert.ok(!f.logs.some(line => line.includes("Confirmed views:")));
});

test("Skip accepts resumed timer progress on the same video, with changed or unchanged duration", async t => {
  let now = 0;
  t.mock.method(Date, "now", () => now);
  for (const required of [137, 136]) {
    const f = fixture();
    let clicks = 0;
    const started = now;
    const driver = { executeScript: async (_script: string, ...args: unknown[]) => {
      if (args.length) { clicks++; return true; }
      return !clicks ? snapshot({ required: 136, elapsed: 51, playerError: playbackError }) :
        snapshot({ required, elapsed: Math.min(27, Math.floor((now - started) / 1000)), status: "Watching - time is counting" });
    } } as unknown as WebDriver;
    f.context.sleep = async ms => { now += ms; };
    assert.equal(await skipViewtraderError(f.context, driver, "test"), true);
    assert.equal(clicks, 1);
    assert.ok(now - started < 5000);
    assert.ok(f.logs.some(line => line.includes("Native viewing resumed")));
    assert.ok(!f.logs.some(line => line.includes("Confirmed views:")));
  }
});

test("a new duration or a stale Watching label without healthy progress does not confirm Skip", async t => {
  let now = 0;
  t.mock.method(Date, "now", () => now);
  for (const stillError of [true, false]) {
    const f = fixture();
    let clicks = 0;
    const driver = { executeScript: async (_script: string, ...args: unknown[]) => {
      if (args.length) { clicks++; return true; }
      return !clicks ? snapshot({ required: 136, elapsed: 51, playerError: playbackError }) :
        snapshot({ required: 137, elapsed: stillError ? Math.floor(now / 1000) : 27, playerError: stillError ? playbackError : "" });
    } } as unknown as WebDriver;
    f.context.sleep = async ms => { now += ms; };
    await assert.rejects(skipViewtraderError(f.context, driver, "test"), /within 30 seconds/);
    assert.equal(clicks, 1);
    assert.ok(!f.logs.some(line => line.includes("Native viewing resumed") || line.includes("Confirmed views:")));
  }
});

test("monitoring continues after same video recovery and counts only its later native receipt", async t => {
  const f = fixture();
  let now = 0, reloads = 0, clicks = 0, resumedAt = 0;
  t.mock.method(Date, "now", () => now);
  const driver = { switchTo: () => ({ window: async () => undefined }),
    executeScript: async (_script: string, ...args: unknown[]) => {
      if (args.length) { clicks++; resumedAt = now; return true; }
      if (!clicks) return snapshot({ required: 136, elapsed: 51, playerError: playbackError });
      const elapsed = Math.floor((now - resumedAt) / 1000);
      return elapsed < 137 ? snapshot({ required: 137, elapsed }) :
        snapshot({ required: 137, elapsed: 137, result: "View validated", credits: 14 });
    }, navigate: () => ({ refresh: async () => { reloads++; } }),
  } as unknown as WebDriver;
  f.context.sleep = async ms => { now += ms; if (clicks && now - resumedAt > 140_000) f.controller.abort(); };
  await assert.rejects(monitorViewtrader(f.context, driver, "main"), CancelledError);
  assert.equal(reloads, 1);
  assert.equal(clicks, 1);
  assert.equal(f.logs.filter(line => line.includes("Confirmed views:")).length, 1);
  assert.ok(f.logs.some(line => line.includes("Confirmed views: 1")));
});

test("a timed out native Skip is inspected without submitting a duplicate", async t => {
  const f = fixture();
  let now = 0, clicks = 0;
  t.mock.method(Date, "now", () => now);
  const driver = { executeScript: async (_script: string, ...args: unknown[]) => {
    if (args.length) { clicks++; throw new seleniumError.TimeoutError("navigation"); }
    return snapshot({ videoId: clicks ? "next" : "test", playerError: playbackError });
  } } as unknown as WebDriver;
  f.context.sleep = async ms => { now += ms; };
  assert.equal(await skipViewtraderError(f.context, driver, "test"), true);
  assert.equal(clicks, 1);
});

test("unconfirmed Skip is bounded and missing controls never claim success", async t => {
  t.mock.method(Date, "now", () => now);
  let now = 0;
  for (const accepted of [true, false]) {
    const f = fixture();
    let clicks = 0;
    const driver = { executeScript: async (_script: string, ...args: unknown[]) => {
      if (args.length) { clicks++; return accepted; }
      return snapshot({ playerError: playbackError });
    } } as unknown as WebDriver;
    f.context.sleep = async ms => { now += ms; };
    await assert.rejects(skipViewtraderError(f.context, driver, "test"), /within 30 seconds/);
    if (accepted) assert.equal(clicks, 1);
    assert.ok(!f.logs.some(line => line.includes("Native Skip confirmed")));
  }
});

test("the atomic Skip guard rejects changed video, disabled or ambiguous controls and never clicks ad Skip", async t => {
  let now = 0, clicked = 0;
  t.mock.method(Date, "now", () => now);
  const visible = { getClientRects: () => [{}], checkVisibility: () => true };
  const button = { ...visible, innerText: "Skip", disabled: false, getAttribute: () => null, click: () => { clicked++; } };
  let buttons = [button], location = new URL("https://www.youtube.com/watch?v=next");
  let videos: object[] = [];
  const dock = { ...visible, classList: { contains: () => true },
    querySelector: (selector: string) => selector === ".vtd-title" ? { innerText: "Watching videos" } : null,
    querySelectorAll: (selector: string) => { assert.equal(selector, ".vtd-foot button.vtd-link"); return buttons; } };
  const document = { getElementById: () => dock,
    querySelectorAll: (selector: string) => {
      if (selector === '#movie_player video') return videos;
      assert.equal(selector, viewtraderPlayerErrorSelector);
      return [{ ...visible, innerText: playbackError }];
    } };
  const driver = { executeScript: async (script: string, ...args: unknown[]) => args.length
    ? runInNewContext(`(function(){${script}})(...args)`, { document, location, URLSearchParams, args })
    : snapshot({ videoId: clicked ? "next" : "test", playerError: playbackError }),
  } as unknown as WebDriver;
  const f = fixture();
  f.context.sleep = async ms => { now += ms; };
  await assert.rejects(skipViewtraderError(f.context, driver, "test"), /no unambiguous/);
  location = new URL("https://www.youtube.com/watch?v=test");
  for (const candidates of [[{ ...button, disabled: true }], [button, button], []]) {
    buttons = candidates;
    await assert.rejects(skipViewtraderError(f.context, driver, "test"), /no unambiguous/);
  }
  assert.equal(clicked, 0);
  buttons = [button];
  videos = [{ ...visible, paused: false, ended: false, error: null, readyState: 4, currentTime: 10 }];
  await assert.rejects(skipViewtraderError(f.context, driver, "test"), /no unambiguous/);
  assert.equal(clicked, 0, "The DOM action must protect media that resumed after its observation");
  videos = [];
  assert.equal(await skipViewtraderError(f.context, driver, "test"), true);
  assert.equal(clicked, 1);
});

function stopFixture() {
  const f = fixture(), order: string[] = [];
  let open = false, generation = 0, stopped = false, clicked = false, reads = 0;
  const element = (click: () => void) => ({ click: async () => click() }) as unknown as WebElement;
  const stop = element(() => { clicked = true; order.push("stop"); });
  const watch = element(() => { assert.fail("Cleanup must never start a new task"); });
  const menu = element(() => { open = !open; if (open) generation++; });
  const driver = { switchTo: () => ({ window: async () => undefined }),
    executeScript: async () => {
      if (clicked && ++reads >= 4) { stopped = true; }
      return snapshot({ stopButton: clicked ? null : stop, dockVisible: !clicked,
        menuOpen: open, menuButton: menu, menuContent: { getId: async () => String(generation) } as WebElement,
        menuStopButton: open && !stopped ? stop : null, watchButton: open ? watch : null, watchActive: !stopped });
    }, quit: async () => { assert.ok(stopped); order.push("quit"); },
  } as unknown as WebDriver;
  f.context.setDriver = value => { assert.equal(value, null); order.push("clear"); };
  return { ...f, driver, order };
}

test("Stop finishes the native action after cancellation and only then quits Chrome", async () => {
  const f = stopFixture();
  f.controller.abort();
  await closeViewtrader(f.context, f.driver, "main");
  assert.deepEqual(f.order, ["stop", "quit", "clear"]);
  assert.ok(f.logs.some(line => line.includes("Extension confirms this tab is no longer running")));
});

test("a visually hidden panel is not sufficient to confirm asynchronous Stop", async () => {
  const f = fixture();
  const driver = { switchTo: () => ({ window: async () => undefined }),
    executeScript: async () => snapshot({ dockVisible: false }),
  } as unknown as WebDriver;
  assert.equal(await stopViewtraderPlayer(f.context, driver, "main", 25), false);
  assert.ok(!f.logs.some(line => line.includes("Extension confirms")));
});

test("an unresponsive or closed player cannot trap shutdown or be reported as released", async () => {
  const f = fixture();
  const driver = { switchTo: () => ({ window: async () => undefined }),
    executeScript: async () => new Promise(() => undefined),
  } as unknown as WebDriver;
  assert.equal(await stopViewtraderPlayer(f.context, driver, "main", 25), false);
  const closed = { switchTo: () => ({ window: async () => { throw new seleniumError.NoSuchWindowError("closed"); } }) } as unknown as WebDriver;
  assert.equal(await stopViewtraderPlayer(f.context, closed, "main", 25), false);
  assert.ok(!f.logs.some(line => line.includes("Extension confirms")));
});

test("only Viewtrader defers immediate browser quit and receives time for native cleanup", () => {
  assert.equal(needsNativePlayerStop("viewtrader"), true);
  assert.equal(workerStopTimeout("viewtrader"), 30_000);
  assert.equal(needsNativePlayerStop("traffup"), false);
  assert.equal(workerStopTimeout("traffup"), 8000);
});
