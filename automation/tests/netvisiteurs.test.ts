import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { error as seleniumError, type WebDriver, type WebElement } from "selenium-webdriver";
import { classifyNetvisiteursState, netvisiteursLoginUrl, netvisiteursViewerUrl, type NetvisiteursSnapshot } from "../netvisiteurs-state.js";
import { attemptNetvisiteursSlider, READ_NETVISITEURS_SLIDER } from "../netvisiteurs-slider.js";
import { loginNetvisiteurs, monitorNetvisiteurs } from "../sites/netvisiteurs.js";
import { parseWorkerOptions } from "../worker.js";
import { sites } from "../../src/lib/sites.js";
import { defaultConfig, missingConfigKeys } from "../../src/lib/config.js";
import type { AutomationContext } from "../types.js";
import type { SliderPrediction } from "../slider-vision.js";

function snapshot(values: Partial<NetvisiteursSnapshot> = {}): NetvisiteursSnapshot {
  return { url: netvisiteursViewerUrl, loginInput: null, passwordInput: null, submit: null,
    loginEnabled: false, authenticated: true, remaining: 0, captchaVisible: true,
    captchaSuccess: false, captchaFailed: false, taskUrl: "https://example.org/", receipt: "", text: "Slide to validate", ...values };
}
function context(values: Partial<AutomationContext> = {}): AutomationContext {
  return { options: { siteId: "netvisiteurs", debugScreenshots: false },
    signal: new AbortController().signal, config: { netvisiteursEmail: "viewer@example.org", netvisiteursPassword: "test-password" },
    log: () => undefined, sleep: async () => undefined, ...values } as AutomationContext;
}

test("manual viewer classification respects the countdown and never mistakes a slider for exhaustion", () => {
  assert.equal(classifyNetvisiteursState(snapshot({ remaining: 15 })).kind, "watching");
  assert.equal(classifyNetvisiteursState(snapshot()).kind, "slider");
  assert.equal(classifyNetvisiteursState(snapshot({ text: "No more websites available." })).kind, "slider");
  assert.equal(classifyNetvisiteursState(snapshot({ url: "https://www.netvisiteurs.com.evil.example/member/visio-clic-manual.php" })).kind, "pending");
  assert.equal(classifyNetvisiteursState(snapshot({ url: "https://www.netvisiteurs.com/member/surf-auto.php" })).kind, "pending");
  assert.equal(classifyNetvisiteursState(snapshot({ authenticated: false })).kind, "pending");
  const blank = snapshot({ remaining: null, captchaVisible: false, taskUrl: null, text: "" });
  assert.equal(classifyNetvisiteursState(blank).kind, "pending");
  assert.equal(classifyNetvisiteursState({ ...blank, text: "No more websites available." }).kind, "empty");
});

test("Netvisiteurs uses its configured login and skips submission when already authenticated", async () => {
  let submitted = false;
  const entered: string[] = [], visited: string[] = [];
  const input = { clear: async () => undefined, sendKeys: async (value: string) => { entered.push(value); } } as unknown as WebElement;
  const driver = {
    get: async (url: string) => { visited.push(url); }, switchTo: () => ({ defaultContent: async () => undefined }),
    executeScript: async () => submitted ? snapshot({ url: "https://www.netvisiteurs.com/member/dashboard.php" }) : snapshot({
      url: netvisiteursLoginUrl, authenticated: false, loginInput: input, passwordInput: input, loginEnabled: true,
      submit: { click: async () => { submitted = true; } } as unknown as WebElement,
    }),
  } as unknown as WebDriver;
  await loginNetvisiteurs(context(), driver);
  assert.deepEqual(entered, ["viewer@example.org", "test-password"]);
  await loginNetvisiteurs(context(), driver);
  assert.equal(entered.length, 2); assert.deepEqual(visited, [netvisiteursLoginUrl, netvisiteursLoginUrl]);
});

function sliderFixture() {
  const image = Buffer.from("test screenshot pixels");
  let submitted = false, drags = 0, releases = 0, captures = 0, changed = false;
  let held = false, movement = 0;
  const pointerMoves: Array<{ x: number; y: number }> = [];
  const controller = new AbortController(), logs: string[] = [];
  const ctx = context({ signal: controller.signal, log: line => { logs.push(line); } });
  const prediction: SliderPrediction = { boxes: [], piece: null, gap: null, offset: 144.4, confidence: 0.90,
    width: 278, height: 85, inferenceMs: 130, fingerprint: createHash("sha256").update(image).digest("hex") };
  const f = { ctx, controller, logs, prediction, drags: () => drags, releases: () => releases,
    pointerMoves, movementRatio: 220 / 240,
    change: () => { changed = true; }, resetSubmission: () => { submitted = false; },
    after: () => snapshot({ remaining: 15, captchaVisible: false }), driver: {} as WebDriver };
  const layout = { backgroundElement: { takeScreenshot: async () => {
    captures += 1; return (changed && captures > 1 ? Buffer.from("new picture") : image).toString("base64");
  } }, geometry: { background: { x: 101, y: 16, width: 278, height: 85 }, piece: { x: 100, y: 16, width: 63, height: 85 },
    handle: { x: 100, y: 107, width: 40, height: 40 }, track: { x: 100, y: 107, width: 280, height: 40 } },
    root: { x: 100, y: 16, width: 280, height: 131 } };
  f.driver = {
    switchTo: () => ({ defaultContent: async () => undefined }),
    executeScript: async (script: string) => script === READ_NETVISITEURS_SLIDER ? {
      ...layout, root: { ...layout.root, x: layout.root.x + (held ? 8 : 0), height: held ? 91 : layout.root.height },
      geometry: { ...layout.geometry,
        piece: { ...layout.geometry.piece, x: layout.geometry.piece.x + (held ? 8 + movement * f.movementRatio : 0) },
        handle: { ...layout.geometry.handle, x: layout.geometry.handle.x + (held ? 8 + Math.max(0, movement - 1) : 0) },
        track: { ...layout.geometry.track, height: held ? 0 : layout.geometry.track.height },
      },
    } : submitted ? f.after() : snapshot(),
    actions: () => {
      const commands: Array<() => void> = [];
      const actions = {
        move: (point: { x: number; y: number }) => {
          commands.push(() => { if (held) { movement = point.x - 120; pointerMoves.push(point); } }); return actions;
        },
        press: () => { commands.push(() => { held = true; movement = 0; }); return actions; },
        release: () => {
          commands.push(() => { releases += 1; if (held && movement > 0) { drags += 1; submitted = true; } held = false; }); return actions;
        },
        perform: async () => { for (const command of commands) command(); },
      };
      return actions;
    },
  } as unknown as WebDriver;
  return f;
}

test("a model drag is accepted only after a native receipt or a new native countdown", async () => {
  for (const after of [() => snapshot({ remaining: 15, captchaVisible: false }),
    () => snapshot({ captchaSuccess: true, receipt: "+0.8 click" })]) {
    const f = sliderFixture(); f.after = after;
    assert.equal(await attemptNetvisiteursSlider(f.ctx, f.driver, { predict: async () => f.prediction }), "accepted");
    assert.equal(f.drags(), 1); assert.ok(f.releases() >= 1);
    assert.equal(f.pointerMoves.length, 36);
    assert.ok(new Set(f.pointerMoves.map(point => point.y)).size > 1);
    assert.ok(f.logs.some(line => line.includes("Accepted by the native viewer")));
  }
});

test("unexpected piece movement returns the handle without submitting", async () => {
  const f = sliderFixture(); f.movementRatio = 0.5;
  assert.equal(await attemptNetvisiteursSlider(f.ctx, f.driver, { predict: async () => f.prediction }), "changed");
  assert.equal(f.drags(), 0);
  assert.equal(f.pointerMoves.at(-1)?.x, 120);
  assert.ok(f.logs.some(line => line.includes("did not match")));
});

test("a changed image, uncertain model, and declined test hook cause no drag", async () => {
  const changed = sliderFixture();
  assert.equal(await attemptNetvisiteursSlider(changed.ctx, changed.driver, { predict: async () => {
    changed.change(); return changed.prediction;
  } }), "changed");
  assert.equal(changed.drags(), 0);
  const uncertain = sliderFixture();
  assert.equal(await attemptNetvisiteursSlider(uncertain.ctx, uncertain.driver, { predict: async () => ({ ...uncertain.prediction, confidence: 0.79 }) }), "uncertain");
  assert.equal(uncertain.drags(), 0);
  const declined = sliderFixture();
  assert.equal(await attemptNetvisiteursSlider(declined.ctx, declined.driver, { predict: async () => declined.prediction, beforeDrag: async () => false }), "not_ready");
  assert.equal(declined.drags(), 0);
});

test("a rejected image is not submitted again without changing", async () => {
  const f = sliderFixture(); f.after = () => snapshot({ captchaFailed: true });
  assert.equal(await attemptNetvisiteursSlider(f.ctx, f.driver, { predict: async () => f.prediction }), "rejected");
  f.resetSubmission();
  assert.equal(await attemptNetvisiteursSlider(f.ctx, f.driver, { predict: async () => f.prediction }), "rejected");
  assert.equal(f.drags(), 1);
});

test("a success style alone and an empty queue do not fabricate a credited completion", async () => {
  const f = sliderFixture(); f.after = () => snapshot({ captchaSuccess: true });
  assert.equal(await attemptNetvisiteursSlider(f.ctx, f.driver, { predict: async () => f.prediction }), "rejected");
  const empty = sliderFixture();
  empty.after = () => snapshot({ captchaVisible: false, remaining: null, taskUrl: null, text: "No websites available." });
  assert.equal(await attemptNetvisiteursSlider(empty.ctx, empty.driver, { predict: async () => empty.prediction }), "empty");
  assert.ok(!empty.logs.some(line => line.includes("Accepted by the native viewer")));
});

test("Stop during local inference prevents mouse actions", async () => {
  const f = sliderFixture();
  await assert.rejects(attemptNetvisiteursSlider(f.ctx, f.driver, { predict: async () => {
    f.controller.abort(); return f.prediction;
  } }), /Automation stopped/);
  assert.equal(f.drags(), 0);
});

test("closed browser sessions do not count as acceptance", async () => {
  const f = sliderFixture();
  f.driver.executeScript = async () => { throw new seleniumError.NoSuchWindowError("Closed"); };
  assert.equal(await attemptNetvisiteursSlider(f.ctx, f.driver, { predict: async () => f.prediction }), "closed");
  assert.equal(f.drags(), 0);
});

function viewerDriver(states: NetvisiteursSnapshot[], visited: string[], refreshes?: { count: number }) {
  return { get: async (url: string) => { visited.push(url); }, getAllWindowHandles: async () => ["main"],
    switchTo: () => ({ defaultContent: async () => undefined, window: async () => undefined }),
    navigate: () => ({ refresh: async () => { if (refreshes) refreshes.count += 1; } }),
    executeScript: async () => states.length > 1 ? states.shift()! : states[0],
  } as unknown as WebDriver;
}
const unusedPredict = async (): Promise<SliderPrediction> => { throw new Error("Unneeded inference"); };

test("the manual loop waits for countdown zero and ends only on an explicit empty queue", async () => {
  const visited: string[] = [], logs: string[] = [];
  let solved = 0;
  const states = [snapshot({ remaining: 15 }), snapshot({ remaining: 1 }), snapshot(), snapshot(), snapshot({ remaining: 15 }),
    snapshot({ captchaVisible: false, remaining: null, taskUrl: null, text: "No more websites available." })];
  await monitorNetvisiteurs(context({ log: line => { logs.push(line); } }), viewerDriver(states, visited), "main",
    async () => { solved += 1; return "accepted"; }, unusedPredict);
  assert.equal(solved, 1); assert.deepEqual(visited, [netvisiteursViewerUrl]);
  assert.ok(logs.some(line => line.includes("confirmations: 1")));
});

test("a zero timer gets 1 second for the new slider image before inference", async () => {
  const waits: number[] = [];
  let solved = 0;
  const empty = snapshot({ captchaVisible: false, remaining: null, taskUrl: null, text: "No websites available." });
  const states = [snapshot({ remaining: 1 }), snapshot(), snapshot(), empty];
  await monitorNetvisiteurs(context({ sleep: async milliseconds => { waits.push(milliseconds); } }), viewerDriver(states, []), "main",
    async () => { solved += 1; return "accepted"; }, unusedPredict);
  assert.equal(solved, 1);
  assert.deepEqual(waits, [500, 1000, 500]);
});

test("3 uncertain predictions refresh the viewer for a new challenge", async () => {
  let attempts = 0;
  const refreshes = { count: 0 };
  const empty = snapshot({ captchaVisible: false, remaining: null, taskUrl: null, text: "No websites available." });
  await monitorNetvisiteurs(context(), viewerDriver([snapshot(), snapshot(), snapshot(), snapshot(), empty], [], refreshes), "main", async () => {
    attempts += 1; return "uncertain";
  }, unusedPredict);
  assert.equal(attempts, 3);
  assert.equal(refreshes.count, 1);
});

test("a decreasing long timer is preserved while a truly idle page has a bounded wait", async t => {
  let time = 0;
  t.mock.method(Date, "now", () => time);
  const empty = snapshot({ captchaVisible: false, remaining: null, taskUrl: null, text: "No websites available." });
  const states = [...Array.from({ length: 400 }, (_, i) => snapshot({ remaining: 600 - i })), empty];
  await monitorNetvisiteurs(context({ sleep: async ms => { time += ms; } }), viewerDriver(states, []), "main", async () => "uncertain", unusedPredict);
  assert.ok(time >= 200000);
  const pending = snapshot({ remaining: null, captchaVisible: false, taskUrl: null, text: "Loading" });
  await assert.rejects(monitorNetvisiteurs(context({ sleep: async ms => { time += ms; } }), viewerDriver([pending], []), "main", async () => "uncertain", unusedPredict), /not treated as an empty queue/);
});

test("Netvisiteurs is registered with its own credentials and the manual viewer", async () => {
  const site = sites.find(site => site.id === "netvisiteurs")!;
  assert.equal(site.defaultHeadless, true);
  assert.deepEqual(missingConfigKeys(defaultConfig, site.requiredConfigKeys), ["netvisiteurs_email", "netvisiteurs_password"]);
  assert.equal(parseWorkerOptions(["--site", "netvisiteurs", "--config", "config.ini", "--runtime-root", "App"]).siteId, "netvisiteurs");
  const template = await readFile(new URL("../../config.default.ini", import.meta.url), "utf8");
  assert.match(template, /^netvisiteurs_email=CHANGE_ME$/m);
  assert.match(template, /^netvisiteurs_password=CHANGE_ME$/m);
});
