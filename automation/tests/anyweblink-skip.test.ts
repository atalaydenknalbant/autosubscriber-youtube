import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { error as seleniumError, type WebDriver } from "selenium-webdriver";
import { anyweblinkViewerUrl, type AnyWeblinkSnapshot } from "../anyweblink-state.js";
import { CancelledError } from "../runtime.js";
import { monitorAnyWeblinkAutoSurf, READ_NATIVE_SKIP, skipAnyWeblinkSite } from "../sites/anyweblink.js";
import type { AutomationContext } from "../types.js";

function snapshot(overrides: Partial<AnyWeblinkSnapshot> = {}): AnyWeblinkSnapshot {
  return { url: anyweblinkViewerUrl, authenticated: true, loginRequired: false,
    loginInput: null, passwordInput: null, loginButton: null, loginEnabled: false,
    points: 366.4, siteId: "386", remaining: 0, hasFrame: true, text: "AutoSurf", ...overrides };
}

function fixture(options: { url?: string; href?: string; hidden?: boolean; disabled?: boolean;
  ariaDisabled?: boolean; disabledClass?: boolean; ambiguous?: boolean; authenticated?: boolean;
  stale?: boolean; clickTimeout?: boolean; neverAdvances?: boolean; noButton?: boolean;
  emptyAfterSkip?: boolean; remaining?: number; promptAfterRead?: boolean } = {}) {
  const logs: string[] = [], visited: string[] = [], commands: string[] = [];
  const controller = new AbortController();
  let clicks = 0, clickAttempts = 0, reads = 0;
  const button = {
    href: options.href ?? `${anyweblinkViewerUrl}?action=skip&site_id=386`, disabled: options.disabled,
    getClientRects: () => options.hidden ? [] : [{}], checkVisibility: () => !options.hidden,
    getAttribute: (name: string) => name === "aria-disabled" && options.ariaDisabled ? "true" :
      name === "class" && options.disabledClass ? "btn-skip disabled" : null,
    click: async () => {
      clickAttempts += 1;
      if (options.stale && clickAttempts === 1) throw new seleniumError.StaleElementReferenceError("Skip replaced");
      clicks += 1;
      if (options.clickTimeout) throw new seleniumError.TimeoutError("Skip navigation timed out");
    },
  };
  const countdown = { textContent: `${options.remaining ?? 0}s`, getClientRects: () => [{}], checkVisibility: () => true };
  const document = {
    body: { innerText: options.promptAfterRead ? "Press YES below to confirm you can see this page" : "AutoSurf" },
    getElementById: () => countdown,
    querySelector: () => options.authenticated === false ? null : {},
    querySelectorAll: () => options.noButton ? [] : options.ambiguous ? [button, { ...button }] : [button],
  };
  const f = {
    controller, logs, visited, commands, driver: {} as WebDriver, context: {} as AutomationContext,
    read: (): AnyWeblinkSnapshot => {
      reads += 1;
      if (clicks && !options.neverAdvances) {
        return options.emptyAfterSkip ? snapshot({ siteId: null, remaining: null, text: "No sites available." }) :
          snapshot({ siteId: "737", remaining: 20, points: 367.4 });
      }
      return snapshot({ url: options.url ?? anyweblinkViewerUrl, remaining: options.remaining ?? 0,
        authenticated: options.authenticated !== false });
    },
    clicks: () => clicks, attempts: () => clickAttempts, reads: () => reads,
  };
  f.context = { options: { debugScreenshots: false }, signal: controller.signal,
    log: (line: string) => { logs.push(line); }, sleep: async () => undefined } as unknown as AutomationContext;
  f.driver = {
    get: async (url: string) => { visited.push(url); },
    getAllWindowHandles: async () => ["main"],
    switchTo: () => ({ window: async () => undefined, defaultContent: async () => undefined,
      frame: async () => { throw new Error("Skip must not enter advertised frames"); } }),
    executeScript: async (script: string, expectedSiteId: string) => script === READ_NATIVE_SKIP ?
      runInNewContext(`(function(){${script}}).call(null,expectedSiteId)`, {
        document, location: new URL(options.url ?? anyweblinkViewerUrl), URL, expectedSiteId,
      }) : f.read(),
    sendDevToolsCommand: async (command: string) => { commands.push(command); },
  } as unknown as WebDriver;
  return f;
}

test("native Skip targets the stuck site's own control and confirms advancement without recording completion", async () => {
  const f = fixture();
  const result = await skipAnyWeblinkSite(f.context, f.driver, "386");
  assert.equal(result.kind, "skipped");
  assert.equal(f.clicks(), 1);
  assert.equal(result.kind === "skipped" && result.snapshot.siteId, "737");
  assert.ok(f.logs.some(line => line.includes("not counted as completed")));
  assert.ok(!f.logs.some(line => line.includes("Credits balance increased")));
});

test("Skip cannot click advertiser links, lookalike domains, wrong tasks, credentials in URLs, or other actions", async () => {
  for (const options of [
    { url: "https://advertiser.example/autosurf/surf.php" },
    { url: "https://anyweblink.com.evil.example/autosurf/surf.php" },
    { url: "https://anyweblink.com/another.php" },
    { href: "https://advertiser.example/autosurf/surf.php?action=skip&site_id=386" },
    { href: "https://anyweblink.com.evil.example/autosurf/surf.php?action=skip&site_id=386" },
    { href: "https://user@anyweblink.com/autosurf/surf.php?action=skip&site_id=386" },
    { href: "http://anyweblink.com/autosurf/surf.php?action=skip&site_id=386" },
    { href: `${anyweblinkViewerUrl}?action=skip&site_id=737` },
    { href: `${anyweblinkViewerUrl}?action=claim&site_id=386` },
    { href: "javascript:alert(1)" },
    { href: "https://anyweblink.com/autosurf/report.php?action=skip&site_id=386" },
  ]) {
    const f = fixture(options);
    assert.equal((await skipAnyWeblinkSite(f.context, f.driver, "386")).kind, "unavailable");
    assert.equal(f.clicks(), 0);
  }
});

test("missing, hidden, disabled, ambiguous, and unauthenticated Skip controls are not activated", async () => {
  for (const options of [{ noButton: true }, { hidden: true }, { disabled: true }, { ariaDisabled: true },
    { disabledClass: true }, { ambiguous: true }, { authenticated: false }, { promptAfterRead: true }]) {
    const f = fixture(options);
    assert.equal((await skipAnyWeblinkSite(f.context, f.driver, "386")).kind, "unavailable");
    assert.equal(f.clicks(), 0);
  }
});

test("a progressing countdown, new task, login, or empty queue is left for normal monitoring", async () => {
  for (const state of [snapshot({ remaining: 10 }), snapshot({ siteId: "737" }),
    snapshot({ loginRequired: true }),
    snapshot({ siteId: null, remaining: null, text: "No sites available." })]) {
    const f = fixture();
    f.read = () => state;
    assert.equal((await skipAnyWeblinkSite(f.context, f.driver, "386")).kind, "changed");
    assert.equal(f.clicks(), 0);
  }
});

test("a visibility prompt or a countdown that restarts before the button read blocks Skip", async () => {
  const f = fixture();
  f.read = () => snapshot({ visibilityRequired: true });
  assert.equal((await skipAnyWeblinkSite(f.context, f.driver, "386")).kind, "unavailable");
  assert.equal(f.clicks(), 0);
  const g = fixture({ remaining: 10 });
  g.read = () => snapshot();
  assert.equal((await skipAnyWeblinkSite(g.context, g.driver, "386")).kind, "unavailable");
  assert.equal(g.clicks(), 0);
});

test("a replaced Skip control is reacquired, but a newly advanced task is never skipped", async () => {
  const f = fixture({ stale: true });
  assert.equal((await skipAnyWeblinkSite(f.context, f.driver, "386")).kind, "skipped");
  assert.equal(f.attempts(), 2);
  assert.equal(f.clicks(), 1);
  const g = fixture({ stale: true });
  let reads = 0;
  g.read = () => snapshot({ siteId: ++reads > 1 ? "737" : "386" });
  assert.equal((await skipAnyWeblinkSite(g.context, g.driver, "386")).kind, "changed");
  assert.equal(g.attempts(), 1);
  assert.equal(g.clicks(), 0);
});

test("a timed out Skip click is inspected once rather than submitted again", async () => {
  const f = fixture({ clickTimeout: true });
  assert.equal((await skipAnyWeblinkSite(f.context, f.driver, "386")).kind, "skipped");
  assert.equal(f.clicks(), 1);
  assert.deepEqual(f.commands, ["Page.stopLoading"]);
});

test("a Skip that does not advance has a finite wait and is not reported as completed or retried", async () => {
  const f = fixture({ neverAdvances: true });
  assert.equal((await skipAnyWeblinkSite(f.context, f.driver, "386")).kind, "unconfirmed");
  assert.equal(f.clicks(), 1);
  assert.equal(f.reads(), 21);
  assert.ok(!f.logs.some(line => line.includes("Skipped site")));
});

test("an empty queue after Skip is a provider observation rather than a successful visit", async () => {
  const f = fixture({ emptyAfterSkip: true });
  const result = await skipAnyWeblinkSite(f.context, f.driver, "386");
  assert.equal(result.kind, "skipped");
  assert.equal(result.kind === "skipped" && result.snapshot.siteId, null);
  assert.equal(f.clicks(), 1);
  assert.ok(!f.logs.some(line => line.includes("Credits balance increased")));
});

test("Stop prevents Skip before the click and interrupts confirmation without a duplicate submission", async () => {
  const f = fixture();
  f.controller.abort();
  await assert.rejects(skipAnyWeblinkSite(f.context, f.driver, "386"), CancelledError);
  assert.equal(f.clicks(), 0);
  const g = fixture({ neverAdvances: true });
  g.context.sleep = async () => { g.controller.abort(); };
  await assert.rejects(skipAnyWeblinkSite(g.context, g.driver, "386"), CancelledError);
  assert.equal(g.clicks(), 1);
});

for (const timedOut of [false, true]) {
  test(`monitoring continues after ${timedOut ? "timed out" : "ineffective"} reloads and never credits the skipped visit`, async t => {
    const f = fixture();
    let elapsed = 0, resumedPolls = 0;
    t.mock.method(Date, "now", () => elapsed);
    const originalRead = f.read;
    f.read = () => f.clicks() && resumedPolls >= 2 ? snapshot({ siteId: null, remaining: null, text: "No sites available." }) : originalRead();
    f.context.sleep = async ms => { elapsed += ms; if (f.clicks()) resumedPolls += 1; };
    if (timedOut) {
      f.driver.get = async (url: string) => {
        f.visited.push(url);
        if (f.visited.length > 1) throw new seleniumError.TimeoutError("Renderer timeout");
      };
      f.read = () => {
        if (!f.clicks() && f.visited.length > 1) return snapshot({ hasFrame: false, remaining: null });
        return f.clicks() && resumedPolls >= 2 ? snapshot({ siteId: null, remaining: null, text: "No sites available." }) : originalRead();
      };
    }
    await monitorAnyWeblinkAutoSurf(f.context, f.driver, "main");
    assert.equal(f.clicks(), 1);
    assert.equal(f.visited.length, timedOut ? 4 : 3);
    assert.ok(f.logs.some(line => line.includes("Skipped site 386")));
    assert.ok(f.logs.some(line => line.includes("Wallet balance after Skip: 367.4")));
    assert.ok(!f.logs.some(line => line.includes("Credits balance increased")));
    assert.ok(f.logs.at(-1)?.includes("finished normally"));
  });
}

test("genuine wallet increases on later tasks are still reported after the skipped balance is excluded", async t => {
  const f = fixture();
  let elapsed = 0, resumedPolls = 0;
  t.mock.method(Date, "now", () => elapsed);
  const originalRead = f.read;
  f.read = () => !f.clicks() ? originalRead() : resumedPolls === 0 ?
    snapshot({ siteId: "737", remaining: 20, points: 367.4 }) : resumedPolls === 1 ?
      snapshot({ siteId: "855", remaining: 20, points: 368.4 }) :
      snapshot({ siteId: null, remaining: null, text: "No sites available." });
  f.context.sleep = async ms => { elapsed += ms; if (f.clicks()) resumedPolls += 1; };
  await monitorAnyWeblinkAutoSurf(f.context, f.driver, "main");
  assert.equal(f.clicks(), 1);
  assert.deepEqual(f.logs.filter(line => line.includes("Credits balance increased")),
    ["[AnyWeblink][AutoSurf] Credits balance increased by 1. Total: 368.4"]);
});
