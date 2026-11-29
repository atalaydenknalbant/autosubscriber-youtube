import assert from "node:assert/strict";
import test from "node:test";
import { selectSliderPair, suppressSliderBoxes, sliderDragPlan, sliderPointerSteps, validSliderGeometry, type SliderPrediction } from "../slider-vision.js";
import { ensureSliderModel, verifySliderModel } from "../slider-model.js";
import type { AutomationContext } from "../types.js";

const piece = { x: 5, y: 4, width: 59, height: 55, score: 0.95 };
const gap = { x: 149.4, y: 5, width: 59, height: 54, score: 0.90 };

test("the slider model selects distinct piece and gap detections without guessing from a single box", () => {
  const match = selectSliderPair([gap, piece], 63);
  assert.equal(match.piece, piece); assert.equal(match.gap, gap);
  assert.equal(match.offset, 144.4); assert.equal(match.confidence, 0.90);
  assert.equal(selectSliderPair([gap], 63).offset, null);
  assert.equal(selectSliderPair([piece], 63).offset, null);
});

test("low confidence, mismatched shapes, and competing gaps do not produce a drag", () => {
  for (const boxes of [
    [{ ...piece, score: 0.79 }, gap], [piece, { ...gap, score: 0.79 }],
    [piece, { ...gap, y: 60 }], [piece, { ...gap, width: 100 }],
    [piece, gap, { ...gap, x: 200, score: 0.89 }],
  ]) assert.equal(selectSliderPair(boxes, 63).offset, null);
});

test("overlapping detections are suppressed before selecting the pair", () => {
  const kept = suppressSliderBoxes([piece, gap, { ...piece, x: 6, score: 0.8 }, { ...gap, x: 150, score: 0.85 }]);
  assert.deepEqual(kept, [piece, gap]);
});

test("the observed slider mapping accounts for both handle travel and screenshot scale", () => {
  const geometry = { background: { x: 101, y: 16, width: 278, height: 85 },
    piece: { x: 100, y: 16, width: 63, height: 85 }, handle: { x: 100, y: 107, width: 40, height: 40 },
    track: { x: 100, y: 107, width: 280, height: 40 } };
  const prediction = { ...selectSliderPair([piece, gap], 63), boxes: [piece, gap], width: 278, height: 85,
    inferenceMs: 130, fingerprint: "example" } as SliderPrediction;
  const plan = sliderDragPlan(prediction, geometry)!;
  assert.deepEqual(plan.from, [120, 127]); assert.deepEqual(plan.to, [278, 129]);
  assert.ok(Math.abs(plan.ratio - 220 / 240) < 1e-10);
  assert.deepEqual(sliderDragPlan({ ...prediction, width: 556, height: 170, offset: 288.8 }, geometry), plan);
  assert.equal(sliderDragPlan(prediction, { ...geometry, handle: { ...geometry.handle, x: 110 } }), null);
  assert.equal(sliderDragPlan({ ...prediction, offset: 300 }, geometry), null);
  assert.equal(sliderDragPlan({ ...prediction, confidence: 0.79 }, geometry), null);
});

test("invalid or displaced slider geometry is rejected before pointer planning", () => {
  const geometry = { background: { x: 101, y: 16, width: 278, height: 85 },
    piece: { x: 100, y: 16, width: 63, height: 85 }, handle: { x: 100, y: 107, width: 40, height: 40 },
    track: { x: 100, y: 107, width: 280, height: 40 } };
  assert.equal(validSliderGeometry(geometry), true);
  assert.equal(validSliderGeometry({ ...geometry, track: { ...geometry.track, height: 0 } }), false);
  assert.equal(validSliderGeometry({ ...geometry, handle: { ...geometry.handle, x: 140 } }), false);
  assert.equal(validSliderGeometry({ ...geometry, piece: { ...geometry.piece, y: 30 } }), false);
});

test("model integrity checks reject unexpected bytes and Stop cancels before a download", async () => {
  assert.equal(verifySliderModel(Buffer.from("not a model")), false);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(ensureSliderModel({ signal: controller.signal } as AutomationContext), /Automation stopped/);
});

test("Selenium receives a complete pointer path rather than a duration only jump", () => {
  const steps = sliderPointerSteps({ from: [100, 100], to: [258, 102], distance: 158,
    ratio: 220 / 240, fingerprint: "fixture", confidence: 0.95 });
  assert.equal(steps.length, 36);
  assert.equal(steps.reduce((sum, step) => sum + step.duration, 0), 720);
  assert.deepEqual(steps.at(-1), { x: 258, y: 102, duration: 20 });
  assert.ok(steps.every((step, index) => !index || step.x >= steps[index - 1].x));
  assert.deepEqual([...new Set(steps.map(step => step.y))], [100, 101, 102]);
});
