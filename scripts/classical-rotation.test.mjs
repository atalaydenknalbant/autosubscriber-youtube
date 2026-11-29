import assert from "node:assert/strict";
import { test } from "node:test";
import cvModule from "@techstark/opencv-js";
import { analyzeRotation, angularError, METHODS, rotateInnerDisc } from "../automation/rotation-matcher.mjs";

const cv = await cvModule;
const geometry = { x: 96, y: 96, radius: 55 };
function image(flat = false) {
  const data = new Uint8Array(192 * 192 * 4);
  for (let y = 0; y < 192; y += 1) {
    for (let x = 0; x < 192; x += 1) {
      const offset = (y * 192 + x) * 4;
      data[offset] = flat ? 120 : 128 + 90 * Math.sin(x * 0.09 + y * 0.035);
      data[offset + 1] = flat ? 120 : 128 + 90 * Math.cos(y * 0.08 - x * 0.015);
      data[offset + 2] = flat ? 120 : 128 + 90 * Math.sin(x * 0.03 - y * 0.07);
      data[offset + 3] = 255;
    }
  }
  return { width: 192, height: 192, data };
}

test("circular angle errors wrap around zero", () => {
  assert.equal(angularError(359, 1), 2);
  assert.equal(angularError(1, 359), 2);
  assert.equal(angularError(360, 0), 0);
});

for (const rotation of [0, 31.5, 90, 180, 270, 359]) {
  test(`recovers clockwise correction for ${rotation} degree input rotation`, () => {
    const puzzle = rotateInnerDisc(cv, image(), geometry, rotation);
    const predictions = analyzeRotation(cv, puzzle, geometry);
    for (const method of METHODS) {
      assert.ok(angularError(predictions[method].clockwiseCorrection, (360 - rotation) % 360) <= 1,
        `${method}: ${JSON.stringify(predictions[method])}`);
    }
  });
}

test("flat images are marked uninformative rather than confident", () => {
  const result = analyzeRotation(cv, image(true), geometry);
  for (const value of Object.values(result)) {
    assert.equal(value.hasTexture, false);
    assert.equal(value.separation, 0);
  }
});

test("90 degree clockwise rotation moves a right hand marker downward", () => {
  const source = image(true);
  const marker = [250, 1, 7, 255];
  source.data.set(marker, (96 * 192 + 126) * 4);
  const rotated = rotateInnerDisc(cv, source, geometry, 90);
  assert.deepEqual([...rotated.data.subarray((126 * 192 + 96) * 4, (126 * 192 + 96) * 4 + 4)], marker);
  assert.deepEqual([...source.data.subarray((96 * 192 + 126) * 4, (96 * 192 + 126) * 4 + 4)], marker);
});

test("concentric symmetric images provide no meaningful angular evidence", () => {
  const source = image(true);
  for (let y = 0; y < 192; y += 1) {
    for (let x = 0; x < 192; x += 1) {
      const value = 128 + 80 * Math.cos(Math.hypot(x - 96, y - 96) * 0.1);
      source.data.set([value, value, value, 255], (y * 192 + x) * 4);
    }
  }
  const puzzle = rotateInnerDisc(cv, source, geometry, 127.5);
  const result = analyzeRotation(cv, puzzle, geometry);
  for (const value of Object.values(result)) assert.equal(value.hasTexture, false);
});

test("rejects malformed image and out of bounds geometry", () => {
  assert.throws(() => analyzeRotation(cv, { ...image(), data: new Uint8Array(1) }, geometry), /RGBA/);
  assert.throws(() => analyzeRotation(cv, image(), { ...geometry, x: 10 }), /geometry/);
  assert.throws(() => analyzeRotation(cv, image(), geometry, { samples: 0 }), /resolution/);
});
