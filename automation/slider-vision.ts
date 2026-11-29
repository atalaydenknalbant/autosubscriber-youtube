import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";

export const SLIDER_MODEL_REVISION = "1bbabc16352e7c16da64de58fd5b52e8889fb6c7";
export const SLIDER_MODEL_SHA256 = "caabd60274af1748d9bc8d5c3b2231521000f4d3c10608485ce251503bb97d9a";
export const SLIDER_MODEL_URL = `https://raw.githubusercontent.com/chenwei-zhao/captcha-recognizer/${SLIDER_MODEL_REVISION}/captcha_recognizer/models/slider.onnx`;

export interface SliderBox { x: number; y: number; width: number; height: number; score: number }
export interface SliderPrediction {
  boxes: SliderBox[];
  piece: SliderBox | null;
  gap: SliderBox | null;
  offset: number | null;
  confidence: number;
  width: number;
  height: number;
  inferenceMs: number;
  fingerprint: string;
}
export interface SliderRect { x: number; y: number; width: number; height: number }
export interface SliderGeometry {
  background: SliderRect;
  piece: SliderRect;
  handle: SliderRect;
  track: SliderRect;
}

export function validSliderGeometry(geometry: SliderGeometry): boolean {
  const { background, piece, handle, track } = geometry;
  const rects = [background, piece, handle, track];
  if (!rects.every(rect => Object.values(rect).every(Number.isFinite) && rect.width > 0 && rect.height > 0)) {
    return false;
  }
  const travel = track.width - handle.width;
  const handleRight = handle.x + handle.width;
  const trackRight = track.x + track.width;
  const handleFits = handle.x >= track.x - 3 && handleRight <= trackRight + 3;
  const handleStartsAtTrack = Math.abs(handle.x - track.x) <= 3;
  const handleAligned = Math.abs(handle.y - track.y) <= Math.max(3, (track.height - handle.height) / 2 + 3);
  const canvasAligned = Math.abs(piece.x - background.x) <= Math.max(8, background.width * 0.05) &&
    Math.abs(piece.y - background.y) <= Math.max(8, background.height * 0.05);
  return travel > 20 && handleFits && handleStartsAtTrack && handleAligned && canvasAligned;
}

function overlap(a: SliderBox, b: SliderBox): number {
  const area = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
    Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  return area / Math.max(1, a.width * a.height + b.width * b.height - area);
}

export function suppressSliderBoxes(boxes: SliderBox[]): SliderBox[] {
  const kept: SliderBox[] = [];
  for (const box of [...boxes].sort((a, b) => b.score - a.score)) {
    if (kept.every(other => overlap(box, other) <= 0.7)) kept.push(box);
    if (kept.length >= 20) break;
  }
  return kept;
}

export function selectSliderPair(boxes: SliderBox[], pieceCanvasWidth: number): {
  piece: SliderBox | null; gap: SliderBox | null; confidence: number; offset: number | null;
} {
  const piece = boxes.filter(box => box.x >= -3 && box.x < pieceCanvasWidth / 2 &&
    box.x + box.width <= pieceCanvasWidth + 10).sort((a, b) => b.score - a.score)[0];
  if (!piece || piece.score < 0.8) return { piece: piece ?? null, gap: null, confidence: 0, offset: null };
  const candidates = boxes.filter(box => {
    if (box === piece || box.x <= piece.x + 15 || box.score < 0.8) return false;
    const yOverlap = Math.max(0, Math.min(box.y + box.height, piece.y + piece.height) - Math.max(box.y, piece.y));
    const yUnion = Math.max(box.y + box.height, piece.y + piece.height) - Math.min(box.y, piece.y);
    return yOverlap / Math.max(1, yUnion) >= 0.7 && box.width / piece.width >= 0.65 &&
      box.width / piece.width <= 1.5 && box.height / piece.height >= 0.65 && box.height / piece.height <= 1.5;
  }).sort((a, b) => b.score - a.score);
  const gap = candidates[0];
  if (!gap || (candidates[1] && gap.score - candidates[1].score < 0.08)) {
    return { piece, gap: null, confidence: 0, offset: null };
  }
  return { piece, gap, confidence: Math.min(piece.score, gap.score), offset: gap.x - piece.x };
}

export function sliderDragPlan(prediction: SliderPrediction, geometry: SliderGeometry) {
  const { handle, track, background } = geometry;
  const remaining = track.width - handle.width;
  if (prediction.offset === null || prediction.confidence < 0.8 || remaining <= 20 ||
      !validSliderGeometry(geometry)) return null;
  // The observed SliderCaptcha widget moves the canvas less than the handle.
  const ratio = (remaining - handle.width / 2) / remaining;
  const distance = prediction.offset * background.width / prediction.width / ratio;
  if (!Number.isFinite(distance) || distance <= 0 || distance > remaining) return null;
  return { from: [handle.x + handle.width / 2, handle.y + handle.height / 2],
    to: [handle.x + handle.width / 2 + Math.round(distance), handle.y + handle.height / 2 + 2],
    distance, ratio, fingerprint: prediction.fingerprint, confidence: prediction.confidence };
}

export function sliderPointerSteps(plan: NonNullable<ReturnType<typeof sliderDragPlan>>) {
  const steps = 36, duration = 720;
  return Array.from({ length: steps }, (_, index) => {
    const fraction = (index + 1) / steps;
    const eased = fraction * fraction * (3 - 2 * fraction);
    return {
      x: Math.round(plan.from[0] + (plan.to[0] - plan.from[0]) * eased),
      y: Math.round(plan.from[1] + (plan.to[1] - plan.from[1]) * eased),
      duration: Math.round(duration * fraction) - Math.round(duration * index / steps),
    };
  });
}

export async function createSliderRecognizer(modelPath: string) {
  const ort = await import("onnxruntime-node");
  const sharp = (await import("sharp")).default;
  const session = await ort.InferenceSession.create(modelPath, {
    executionProviders: ["cpu"], intraOpNumThreads: 2, interOpNumThreads: 1,
  });
  return {
    async predict(image: Buffer, pieceCanvasWidth: number, backgroundCssWidth?: number): Promise<SliderPrediction> {
      const metadata = await sharp(image).metadata();
      const width = metadata.width!, height = metadata.height!;
      if (!(width >= 80 && width <= 4096 && height >= 30 && height <= 4096)) throw new Error("Unsupported slider image size");
      const size = 640, scale = Math.min(size / width, size / height);
      const resizedWidth = Math.round(width * scale), resizedHeight = Math.round(height * scale);
      const left = Math.floor((size - resizedWidth) / 2), top = Math.floor((size - resizedHeight) / 2);
      const pixels = await sharp(image).resize(resizedWidth, resizedHeight, { kernel: "linear" })
        .extend({ left, right: size - resizedWidth - left, top, bottom: size - resizedHeight - top,
          background: { r: 114, g: 114, b: 114 } }).removeAlpha().raw().toBuffer();
      const input = new Float32Array(3 * size * size);
      for (let pixel = 0; pixel < size * size; pixel += 1) {
        for (let channel = 0; channel < 3; channel += 1) input[channel * size * size + pixel] = pixels[pixel * 3 + channel] / 255;
      }
      const tensor = new ort.Tensor("float32", input, [1, 3, size, size]);
      let outputs: Record<string, import("onnxruntime-node").Tensor> | undefined;
      const started = performance.now();
      try {
        outputs = await session.run({ images: tensor });
        const result = outputs.output0;
        if (!result || result.dims.length !== 3 || result.dims[1] !== 37) throw new Error("Unexpected slider model output");
        const count = Number(result.dims[2]), data = result.data as Float32Array;
        const candidates: SliderBox[] = [];
        for (let index = 0; index < count; index += 1) {
          const score = data[4 * count + index];
          if (!Number.isFinite(score) || score < 0.25) continue;
          const box = { x: (data[index] - data[2 * count + index] / 2 - left) / scale,
            y: (data[count + index] - data[3 * count + index] / 2 - top) / scale,
            width: data[2 * count + index] / scale, height: data[3 * count + index] / scale, score };
          if (Object.values(box).every(Number.isFinite) && box.width > 5 && box.height > 5 &&
              box.x >= -3 && box.y >= -3 && box.x + box.width <= width + 3 && box.y + box.height <= height + 3) candidates.push(box);
        }
        const boxes = suppressSliderBoxes(candidates);
        return { boxes, ...selectSliderPair(boxes, pieceCanvasWidth * width / (backgroundCssWidth ?? width)), width, height,
          inferenceMs: Math.round(performance.now() - started), fingerprint: createHash("sha256").update(image).digest("hex") };
      } finally {
        tensor.dispose();
        for (const tensor of Object.values(outputs ?? {})) tensor.dispose();
      }
    },
    async dispose() { await session.release(); },
  };
}
