import { readFile, readdir, stat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { resolve, join } from "node:path";
import { performance } from "node:perf_hooks";
import sharp from "sharp";
import * as ort from "onnxruntime-node";
import { getOpenCv } from "../automation/opencv.js";
import { createSliderRecognizer, SLIDER_MODEL_REVISION } from "../automation/slider-vision.js";

const folder = resolve("output/slider-benchmark/netvisiteurs");
const saved = process.argv.includes("--saved");
const files = (await readdir(folder)).filter(name => /^sample-\d+\.jpg$/.test(name)).sort()
  .map(name => ({ image: join(folder, name), metadata: join(folder, name.replace(".jpg", ".json")) }));
if (saved) {
  const diagnostics = resolve("release/debug_screenshots");
  for (const name of (await readdir(diagnostics)).filter(name => /^netvisiteurs-slider-\d+\.json$/.test(name)).sort()) {
    files.push({ image: join(diagnostics, name.replace(".json", "-puzzle.png")), metadata: join(diagnostics, name) });
  }
}
const modelPath = resolve("output/slider-benchmark/models/captcha-recognizer/slider.onnx");
const smallPath = resolve("output/slider-benchmark/models/solvers/aliyun/best.onnx");
const model = await createSliderRecognizer(modelPath);
const small = await ort.InferenceSession.create(smallPath,
  { executionProviders: ["cpu"], intraOpNumThreads: 2, interOpNumThreads: 1 });
const cv = await getOpenCv();
const records: object[] = [];
const hashes = new Map<string, string>();
try {
  for (const file of files) {
    const bytes = await readFile(file.image);
    const capture = JSON.parse(await readFile(file.metadata, "utf8"));
    const geometry = capture.geometry ?? capture;
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const duplicateOf = hashes.get(sha256) ?? null;
    hashes.set(sha256, duplicateOf ?? file.image);
    await model.predict(bytes, geometry.piece.width, geometry.background.width);
    const runs = [];
    for (let repetition = 0; repetition < 3; repetition += 1) {
      runs.push(await model.predict(bytes, geometry.piece.width, geometry.background.width));
    }
    const prediction = runs[0];
    const { data, info } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const src = cv.matFromArray(info.height, info.width, cv.CV_8UC4, data), gray = new cv.Mat();
    const classical: object[] = [];
    try {
      cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
      for (const threshold of [0, 20, 50, 100]) {
        const search = new cv.Mat(), result = new cv.Mat();
        const started = performance.now();
        let template: InstanceType<typeof cv.Mat> | undefined;
        try {
          if (!threshold) gray.copyTo(search); else cv.Canny(gray, search, threshold, threshold * 3);
          template = search.roi(new cv.Rect(0, 0, Math.round(geometry.piece.width * info.width / geometry.background.width), info.height));
          cv.matchTemplate(search, template, result, cv.TM_CCOEFF_NORMED);
          let peak = -Infinity, offset = -1;
          for (let x = 40; x < result.data32F.length; x += 1) {
            if (result.data32F[x] > peak) { peak = result.data32F[x]; offset = x; }
          }
          classical.push({ method: threshold ? `canny-${threshold}` : "grayscale", offset, score: peak,
            milliseconds: Math.round((performance.now() - started) * 100) / 100 });
        } finally { template?.delete(); search.delete(); result.delete(); }
      }
    } finally { src.delete(); gray.delete(); }
    const size = 320, scale = Math.min(size / info.width, size / info.height);
    const width = Math.round(info.width * scale), height = Math.round(info.height * scale);
    const left = Math.floor((size - width) / 2), top = Math.floor((size - height) / 2);
    const pixels = await sharp(bytes).resize(width, height, { kernel: "linear" })
      .extend({ left, top, right: size - width - left, bottom: size - height - top, background: { r: 114, g: 114, b: 114 } })
      .removeAlpha().raw().toBuffer();
    const values = new Float32Array(3 * size * size);
    for (let pixel = 0; pixel < size * size; pixel += 1) {
      for (let channel = 0; channel < 3; channel += 1) values[channel * size * size + pixel] = pixels[pixel * 3 + channel] / 255;
    }
    const input = new ort.Tensor("float32", values, [1, 3, size, size]);
    const smallRuns = [];
    try {
      for (let repetition = 0; repetition < 4; repetition += 1) {
        const started = performance.now();
        const outputs = await small.run({ images: input });
        try {
          const output = outputs.output0.data as Float32Array;
          const count = Number(outputs.output0.dims[2]);
          let best = 0;
          for (let i = 1; i < count; i += 1) if (output[4 * count + i] > output[4 * count + best]) best = i;
          if (repetition) smallRuns.push({ confidence: output[4 * count + best],
            gapX: (output[best] - output[2 * count + best] / 2 - left) / scale,
            milliseconds: Math.round((performance.now() - started) * 100) / 100 });
        } finally { for (const tensor of Object.values(outputs)) tensor.dispose(); }
      }
    } finally { input.dispose(); }
    const geometryIssues = [];
    if (geometry.track.height <= 0) geometryIssues.push("Track has no positive height");
    if (Math.abs(geometry.handle.x - geometry.track.x) > 3) geometryIssues.push("Handle is displaced from its starting position");
    const record = { file: file.image, sha256, duplicateOf, nativeOutcome: capture.outcome ?? null,
      captchaRecognizer: { ...prediction, timingsMs: runs.map(run => run.inferenceMs),
        repeatOffsetSpread: Math.max(...runs.map(run => run.offset ?? 0)) - Math.min(...runs.map(run => run.offset ?? 0)) },
      aliyun: { ...smallRuns[0], timingsMs: smallRuns.map(run => run.milliseconds) }, classical,
      geometryIssues, observedMovement: capture.movement ?? null,
      screenshotScale: info.width / geometry.background.width };
    records.push(record);
    console.log(JSON.stringify({ file: file.image, nativeOutcome: record.nativeOutcome, duplicate: Boolean(duplicateOf),
      primaryConfidence: prediction.confidence, comparatorConfidence: smallRuns[0].confidence, geometryIssues }));
  }
  const modelInfo = async (path: string) => ({ path, bytes: (await stat(path)).size,
    sha256: createHash("sha256").update(await readFile(path)).digest("hex") });
  const report = { createdAt: new Date().toISOString(), revision: SLIDER_MODEL_REVISION,
    models: { primary: await modelInfo(modelPath), comparator: await modelInfo(smallPath) },
    captures: records.length, uniqueImages: hashes.size, warmupRuns: 1, measuredRuns: 3,
    sources: {
      selected: "https://github.com/chenwei-zhao/captcha-recognizer",
      comparator: "https://huggingface.co/VeyraAgent/cf-solver-models/tree/0257291b5110eeab7d13cab98907ab1347559e22/solvers/aliyun",
      classical: "https://docs.opencv.org/5.0/tutorials/imgproc/histograms/template_matching/template_matching.html",
    },
    scope: "Offline replay of saved visible images. No browser, credentials, viewer, verification submissions, or app changes. Scores from different methods are not interchangeable probabilities.",
    accuracyLimit: "No independent position labels are available. Native outcomes describe earlier recorded runs, not this offline replay. Confidence, repeatability, and timing are not accuracy or acceptance rates. Repeated images are not independent samples.",
    records };
  const path = resolve("output/slider-benchmark/offline-results.json");
  await writeFile(path, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ report: path, captures: records.length, uniqueImages: hashes.size }));
} finally { await model.dispose(); await small.release(); }
