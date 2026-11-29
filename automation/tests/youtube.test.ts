import assert from "node:assert/strict";
import test from "node:test";
import { lowerYouTubeResolution } from "../youtube.js";
import { selectYouTubeQuality } from "../youtube-quality.js";
import { setViewtraderQuality } from "../viewtrader-quality.js";
import { CancelledError } from "../runtime.js";
import { qualityDom } from "./quality-dom.js";

test("the shared 144p selector uses fresh native controls, confirms the result, and never toggles playback", async () => {
  const f = qualityDom();
  assert.equal(await lowerYouTubeResolution(f.driver, 144, "traffup", f.context), true);
  assert.equal(f.selected(), 144);
  assert.equal(f.auto(), false);
  assert.deepEqual(f.actions, ["hover", "hover", "settings", "quality", "select:144", "settings", "settings"]);
});

test("an actual pointer offset reveals controls when the cursor is already centered after reload", async () => {
  const f = qualityDom();
  f.hideControlsUntilNudge();
  assert.equal(await lowerYouTubeResolution(f.driver, 144, "traffup", f.context), true);
  assert.equal(f.selected(), 144);
  assert.equal(f.actions.filter(action => action === "hover").length, 2);
});

test("Auto at 144p is not mistaken for a manually selected 144p quality", async () => {
  const f = qualityDom(undefined, 144);
  assert.equal(await lowerYouTubeResolution(f.driver, 144, "traffup", f.context), true);
  assert.equal(f.auto(), false);
  assert.equal(f.actions.filter(action => action === "select:144").length, 1);
});

test("a selected 144p option survives overlapping old menu rows and all menu nodes being reconstructed", async () => {
  const f = qualityDom();
  f.staleMain();
  assert.equal(await setViewtraderQuality(f.context, f.driver, "test", 144), 144);
  assert.deepEqual(f.logs, []);
  assert.equal(f.actions.filter(action => action === "select:144").length, 1);
});

test("an unavailable 144p option returns false rather than claiming selection or choosing Auto or higher quality", async () => {
  const f = qualityDom([720, 360, 240]);
  assert.equal(await lowerYouTubeResolution(f.driver, 144, "traffup", f.context), false);
  assert.equal(f.auto(), true);
  assert.ok(!f.actions.some(action => action.startsWith("select:")));
});

test("a click ignored by YouTube is not reported as successful selection", async () => {
  const f = qualityDom();
  f.ignoreSelection();
  const result = await selectYouTubeQuality(f.driver, { height: 144, signal: f.context.signal, sleep: f.context.sleep });
  assert.equal(result.height, null);
  assert.equal(result.reason, "selection_not_confirmed");
  assert.equal(f.actions.filter(action => action === "select:144").length, 1);
  assert.ok(f.reads() < 110);
});

test("a successful 144p setting is not selected again on subsequent checks", async () => {
  const f = qualityDom();
  await lowerYouTubeResolution(f.driver, 144, "traffup", f.context);
  assert.equal(await lowerYouTubeResolution(f.driver, 144, "traffup", f.context), true);
  assert.equal(f.actions.filter(action => action === "select:144").length, 1);
});

test("the shared selector operates inside the current YouTube embedded frame", async () => {
  for (const url of ["https://www.youtube.com/embed/test", "https://www.youtube-nocookie.com/embed/test"]) {
    const f = qualityDom([720, 240, 144]);
    f.setUrl(url);
    assert.equal(await lowerYouTubeResolution(f.driver, 240, "traffup", f.context), true);
    assert.equal(f.selected(), 240);
  }
});

test("video changes, reloads, and lookalike origins prevent stale quality actions", async () => {
  for (const change of ["advance", "reload"] as const) {
    const f = qualityDom();
    f[change]();
    assert.equal(await setViewtraderQuality(f.context, f.driver, "test", 144), null);
    assert.ok(!f.actions.some(action => action.startsWith("select:")));
  }
  const f = qualityDom();
  f.setUrl("https://www.youtube.com.evil.example/watch?v=test");
  assert.equal(await lowerYouTubeResolution(f.driver, 144, "traffup", f.context), false);
  assert.deepEqual(f.actions, []);
});

test("Stop prevents shared quality changes and propagates cancellation", async () => {
  const f = qualityDom();
  f.controller.abort();
  await assert.rejects(lowerYouTubeResolution(f.driver, 144, "traffup", f.context), CancelledError);
  assert.deepEqual(f.actions, []);
});
