import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { error as seleniumError, type WebDriver, type WebElement } from "selenium-webdriver";
import {
  anyweblinkLoginUrl, anyweblinkViewerUrl, classifyAnyWeblinkState,
  readAnyWeblinkState, type AnyWeblinkSnapshot,
} from "../anyweblink-state.js";
import { loginAnyWeblink, monitorAnyWeblinkAutoSurf } from "../sites/anyweblink.js";
import { CancelledError } from "../runtime.js";
import { parseWorkerOptions } from "../worker.js";
import { defaultConfig, missingConfigKeys } from "../../src/lib/config.js";
import { sites } from "../../src/lib/sites.js";
import type { AutomationContext } from "../types.js";

function snapshot(overrides: Partial<AnyWeblinkSnapshot> = {}): AnyWeblinkSnapshot {
  return {
    url: anyweblinkViewerUrl, authenticated: true, loginRequired: false,
    loginInput: null, passwordInput: null, loginButton: null, loginEnabled: false,
    points: 2625, siteId: "370", remaining: 10, hasFrame: true, text: "AutoSurf", ...overrides,
  };
}
function context(overrides: Partial<AutomationContext> = {}): AutomationContext {
  return {
    options: { siteId: "anyweblink", headless: false, debugScreenshots: false },
    config: { anyweblinkEmail: "viewer@example.com", anyweblinkPassword: "test-password" },
    signal: new AbortController().signal, log: () => undefined, sleep: async () => undefined,
    ...overrides,
  } as AutomationContext;
}
function monitoringDriver(read: () => AnyWeblinkSnapshot, visited: string[]): WebDriver {
  return {
    get: async (url: string) => { visited.push(url); },
    getAllWindowHandles: async () => ["main"],
    switchTo: () => ({ window: async () => undefined, defaultContent: async () => undefined }),
    executeScript: async () => read(),
    findElement: async () => { throw new Error("native viewer must not click task controls"); },
  } as unknown as WebDriver;
}

test("AutoSurf requires the separate authenticated account and ignores lookalike domains", () => {
  assert.equal(classifyAnyWeblinkState(snapshot()).kind, "surfing");
  assert.equal(classifyAnyWeblinkState(snapshot({ points: 0 })).kind, "surfing");
  assert.equal(classifyAnyWeblinkState(snapshot({ authenticated: false })).kind, "pending");
  assert.equal(classifyAnyWeblinkState(snapshot({ url: "https://anyweblink.com/dashboard.php" })).kind, "pending");
  assert.equal(classifyAnyWeblinkState(snapshot({ url: "https://anyweblink.com.evil.example/autosurf/surf.php" })).kind, "pending");
  assert.equal(classifyAnyWeblinkState(snapshot({ url: anyweblinkLoginUrl, authenticated: false, loginRequired: true })).kind, "login_required");
});

test("AutoSurf exhaustion requires an explicit outer page message, not a blank or loading frame", () => {
  const base = snapshot({ siteId: null, remaining: null });
  assert.equal(classifyAnyWeblinkState({ ...base, text: "No sites available right now." }).kind, "empty");
  assert.equal(classifyAnyWeblinkState({ ...base, text: "No websites available to surf." }).kind, "empty");
  assert.equal(classifyAnyWeblinkState({ ...base, text: "Loading site..." }).kind, "pending");
  assert.equal(classifyAnyWeblinkState({ ...base, text: "" }).kind, "pending");
  assert.equal(classifyAnyWeblinkState(snapshot({ text: "No sites available right now." })).kind, "surfing");
});

test("the AutoSurf reader uses the observed wallet, countdown, frame, and native task ID", async () => {
  const countdown = { textContent: "12s", getClientRects: () => [1] };
  const frame = { getClientRects: () => [1] };
  const document = {
    body: { innerText: "AutoSurf\n2,629 Credits\nNext Site in: 12s" },
    getElementById: (id: string) => id === "countdown" ? countdown : id === "frame" ? frame : null,
    querySelector: (selector: string) => {
      if (selector === "#bar-left .credits-pill") return { textContent: "2,629 Credits" };
      if (selector === "#bar-right .btn-skip") return { href: "https://anyweblink.com/autosurf/surf.php?action=skip&site_id=278" };
      if (selector.includes("logout.php")) return {};
      return null;
    },
  };
  const driver = { executeScript: async (script: string) => new Function("document", "location", "URL", script)(document, { href: anyweblinkViewerUrl }, URL) } as unknown as WebDriver;
  const state = await readAnyWeblinkState(driver);
  assert.equal(state.kind, "surfing");
  assert.equal(state.snapshot.points, 2629);
  assert.equal(state.snapshot.remaining, 12);
  assert.equal(state.snapshot.siteId, "278");
  document.body.innerText = "AutoSurf\nPress YES below to confirm you can see this page";
  assert.equal((await readAnyWeblinkState(driver)).kind, "visibility_confirmation");
});

test("a saved AutoSurf session does not resubmit credentials", async () => {
  const visited: string[] = [];
  await loginAnyWeblink(context(), monitoringDriver(() => snapshot({ url: "https://anyweblink.com/autosurf/index.php" }), visited));
  assert.deepEqual(visited, [anyweblinkLoginUrl]);
});

test("AutoSurf fills only its observed login fields and waits for a ready native form", async () => {
  const fills: string[] = [];
  let reads = 0;
  let submits = 0;
  const input = (name: string) => ({ clear: async () => undefined, sendKeys: async (value: string) => { fills.push(`${name}:${value}`); } }) as unknown as WebElement;
  const button = { click: async () => { submits += 1; } } as unknown as WebElement;
  const driver = {
    get: async () => undefined,
    executeScript: async () => {
      reads += 1;
      return submits ? snapshot({ url: "https://anyweblink.com/autosurf/index.php" }) : snapshot({
        url: anyweblinkLoginUrl, authenticated: false, loginRequired: true,
        loginInput: input("login_input"), passwordInput: input("password"),
        loginButton: reads > 1 ? button : null, loginEnabled: reads > 1,
      });
    },
  } as unknown as WebDriver;
  await loginAnyWeblink(context(), driver);
  assert.deepEqual(fills, ["login_input:viewer@example.com", "password:test-password"]);
  assert.equal(submits, 1);
});

test("a replaced login form is retried without terminating the site run", async () => {
  let fills = 0;
  let submitted = false;
  const input = { clear: async () => undefined, sendKeys: async () => {
    if (++fills === 1) throw new seleniumError.StaleElementReferenceError("login form refreshed");
  } } as unknown as WebElement;
  const driver = {
    get: async () => undefined,
    executeScript: async () => submitted ? snapshot() : snapshot({
      url: anyweblinkLoginUrl, authenticated: false, loginRequired: true,
      loginInput: input, passwordInput: input, loginEnabled: true,
      loginButton: { click: async () => { submitted = true; } } as unknown as WebElement,
    }),
  } as unknown as WebDriver;
  await loginAnyWeblink(context(), driver);
  assert.equal(submitted, true);
  assert.equal(fills, 3);
});

test("the native viewer advances and credits itself without injected timers or manual view clicks", async () => {
  const visited: string[] = [];
  const logs: string[] = [];
  const empty = snapshot({ siteId: null, remaining: null, text: "No sites available right now." });
  const states = [snapshot(), snapshot({ remaining: 5 }), snapshot({ siteId: "278", points: 2628, remaining: 20 }), empty];
  await monitorAnyWeblinkAutoSurf(context({ log: message => { logs.push(message); } }),
    monitoringDriver(() => states.shift() ?? empty, visited), "main");
  assert.deepEqual(visited, [anyweblinkViewerUrl]);
  assert.equal(logs.filter(message => message.includes("selected site")).length, 2);
  assert.equal(logs.filter(message => message.includes("Credits balance increased by 3. Total: 2628")).length, 1);
  assert.equal(logs.at(-1)?.includes("finished normally"), true);
});

test("a task change without an increased balance is not reported as earned credits", async () => {
  const logs: string[] = [];
  const empty = snapshot({ siteId: null, remaining: null, text: "No sites available right now." });
  const states = [snapshot(), snapshot({ siteId: "278" }), empty];
  await monitorAnyWeblinkAutoSurf(context({ log: message => { logs.push(message); } }), monitoringDriver(() => states.shift() ?? empty, []), "main");
  assert.equal(logs.some(message => message.includes("balance increased")), false);
});

test("login expiry resumes the same native viewer rather than creating an external surf tab", async () => {
  const visited: string[] = [];
  const empty = snapshot({ siteId: null, remaining: null, text: "No sites available right now." });
  const states = [snapshot({ url: anyweblinkLoginUrl, authenticated: false, loginRequired: true }),
    snapshot({ url: "https://anyweblink.com/autosurf/index.php" }), empty];
  await monitorAnyWeblinkAutoSurf(context(), monitoringDriver(() => states.shift() ?? empty, visited), "main");
  assert.deepEqual(visited, [anyweblinkViewerUrl, anyweblinkLoginUrl, anyweblinkViewerUrl]);
});

test("a decreasing long native countdown is not interrupted by a fixed watch timeout", async t => {
  let elapsed = 0;
  t.mock.method(Date, "now", () => elapsed);
  const visited: string[] = [];
  let reads = 0;
  const empty = snapshot({ siteId: null, remaining: null, text: "No sites available right now." });
  await monitorAnyWeblinkAutoSurf(context({ sleep: async ms => { elapsed += ms; } }), monitoringDriver(() => {
    return reads++ < 150 ? snapshot({ remaining: 900 - reads * 2 }) : empty;
  }, visited), "main");
  assert.ok(elapsed > 120_000);
  assert.deepEqual(visited, [anyweblinkViewerUrl]);
});

test("a genuinely stalled native viewer has bounded reloads and is not called exhausted", async t => {
  let elapsed = 0;
  t.mock.method(Date, "now", () => elapsed);
  const visited: string[] = [];
  const logs: string[] = [];
  await monitorAnyWeblinkAutoSurf(context({ sleep: async ms => { elapsed += ms; }, log: message => { logs.push(message); } }),
    monitoringDriver(() => snapshot({ siteId: null, remaining: null, hasFrame: false, text: "Loading site..." }), visited), "main");
  assert.equal(visited.length, 3);
  assert.equal(logs.some(message => message.includes("finished normally")), false);
  assert.equal(logs.at(-1)?.includes("not treated as an empty queue"), true);
});

test("Stop immediately interrupts native monitoring without collecting or advancing a task", async () => {
  const controller = new AbortController();
  controller.abort();
  const visited: string[] = [];
  await assert.rejects(monitorAnyWeblinkAutoSurf(context({ signal: controller.signal }), monitoringDriver(() => snapshot(), visited), "main"), CancelledError);
  assert.deepEqual(visited, []);
});

test("AnyWeblink GUI, worker, and default configs register the separate AutoSurf login", async () => {
  const site = sites.find(site => site.id === "anyweblink")!;
  assert.equal(site.defaultHeadless, false);
  assert.deepEqual(missingConfigKeys(defaultConfig, site.requiredConfigKeys), ["chrome_userdata_directory", "anyweblink_email", "anyweblink_password"]);
  assert.equal(parseWorkerOptions(["--site", "anyweblink", "--config", "config.ini", "--runtime-root", "App"]).siteId, "anyweblink");
  const template = await readFile(new URL("../../config.default.ini", import.meta.url), "utf8");
  assert.match(template, /^anyweblink_email=CHANGE_ME$/m);
  assert.match(template, /^anyweblink_password=CHANGE_ME$/m);
});
