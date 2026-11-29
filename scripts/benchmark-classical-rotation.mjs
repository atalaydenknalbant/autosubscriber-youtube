import { createHash } from "node:crypto";
import { appendFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { performance } from "node:perf_hooks";
import { execFileSync } from "node:child_process";
import sharp from "sharp";
import cvModule from "@techstark/opencv-js";
import { analyzeRotation, angularError, METHODS, rotateInnerDisc } from "../automation/rotation-matcher.mjs";

const output = resolve("output/classical-rotation");
const dataset = join(output, "bsds500/BSDS500/data/images");
const split = process.argv.find(value => value.startsWith("--split="))?.split("=")[1] ?? "val";
const limit = Number(process.argv.find(value => value.startsWith("--limit="))?.split("=")[1] ?? Infinity);
const maxPhotos = Number(process.argv.find(value => value.startsWith("--max-photos="))?.split("=")[1] ?? Infinity);
if (!["val", "test", "synthetic"].includes(split) || !(limit > 0) || !(maxPhotos > 0)) throw new Error("Invalid benchmark options");
const conditions = ["clean", "jpeg40", "missing_border", "geometry_offset"];
const geometry = { x: 160, y: 160, radius: 96 };
const sources = {
  dataset: "https://github.com/BIDS/BSDS500",
  datasetDescription: "https://www2.eecs.berkeley.edu/Research/Projects/CS/vision/grouping/resources.html",
  paper: "https://www.cv-foundation.org/openaccess/content_cvpr_2016/papers/Son_Solving_Small-Piece_Jigsaw_CVPR_2016_paper.pdf",
  opencv: "https://docs.opencv.org/4.x/da/d54/group__imgproc__transform.html",
};

async function pixels(input, resize) {
  let pipeline = sharp(input);
  if (resize) pipeline = pipeline.resize(resize, resize, { fit: "cover" });
  const { data, info } = await pipeline.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data: new Uint8Array(data), width: info.width, height: info.height };
}

function summarize(records, method, threshold = null) {
  const values = records.map(record => record.methods[method]);
  const accepted = values.filter(value => threshold !== null && value.hasTexture && value.separation >= threshold);
  const quantile = (array, q) => [...array].sort((a, b) => a - b)[Math.floor((array.length - 1) * q)] ?? null;
  return {
    samples: values.length,
    within1Degree: values.filter(value => value.angularError <= 1).length / values.length,
    within5Degrees: values.filter(value => value.angularError <= 5).length / values.length,
    medianAngularError: quantile(values.map(value => value.angularError), 0.5),
    p95AngularError: quantile(values.map(value => value.angularError), 0.95),
    accepted: accepted.length,
    coverage: accepted.length / values.length,
    acceptedAccuracy: accepted.length ? accepted.filter(value => value.angularError <= 5).length / accepted.length : null,
    acceptedFailures: accepted.filter(value => value.angularError > 5).length,
  };
}

function calibrate(records) {
  const thresholds = [0, 0.01, 0.02, 0.03, 0.05, 0.08, 0.1, 0.15, 0.2, 0.3, 0.4, 0.5];
  const methods = {};
  for (const method of METHODS) {
    const threshold = thresholds.find(candidate => {
      const summary = summarize(records, method, candidate);
      return summary.accepted >= 30 && summary.acceptedAccuracy >= 0.99;
    }) ?? null;
    methods[method] = { threshold, summary: summarize(records, method, threshold) };
  }
  const selectedMethod = [...METHODS].sort((a, b) =>
    methods[b].summary.within5Degrees - methods[a].summary.within5Degrees)[0];
  return { selectedMethod, methods, rule: "Method selection and separation thresholds use validation photos only" };
}

async function montage(cv, imageFile, rotation, predicted, file) {
  const image = await pixels(imageFile, 320);
  const puzzle = rotateInnerDisc(cv, image, geometry, rotation, { outerRadius: 140 });
  const restored = rotateInnerDisc(cv, puzzle, geometry, predicted);
  const columns = [image, puzzle, restored];
  const labels = ["Source image", "Rotated disc", `Estimated correction ${predicted.toFixed(1)} deg`];
  const parts = [];
  for (let column = 0; column < columns.length; column += 1) {
    const item = columns[column];
    parts.push({ input: await sharp(item.data, { raw: { width: 320, height: 320, channels: 4 } }).png().toBuffer(),
      left: column * 320, top: 36 });
    parts.push({ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="320" height="36"><text x="12" y="24" fill="white" font-size="16" font-family="Arial">${labels[column]}</text></svg>`),
      left: column * 320, top: 0 });
  }
  await sharp({ create: { width: 960, height: 356, channels: 4, background: "#191b1f" } })
    .composite(parts).png().toFile(file);
}

await mkdir(output, { recursive: true });
const started = performance.now();
const cv = await cvModule;
const loadMs = performance.now() - started;
const cpuStarted = process.cpuUsage();
let peakRss = process.memoryUsage().rss;
const records = [];
const timings = [];
let calibration = null;
let complete = true;
let checkpoint = null;
if (split === "test") {
  calibration = JSON.parse(await readFile(join(output, "validation-selection.json"), "utf8"));
  if (!Number.isFinite(limit)) {
    checkpoint = join(output, "test-checkpoint.jsonl");
    const fingerprint = createHash("sha256").update(await readFile(resolve("automation/rotation-matcher.mjs")))
      .update(JSON.stringify(calibration)).update(JSON.stringify({ conditions, geometry, version: 1 })).digest("hex");
    if (process.argv.includes("--resume")) {
      const lines = (await readFile(checkpoint, "utf8")).trim().split("\n").map(line => JSON.parse(line));
      if (lines[0].fingerprint !== fingerprint) throw new Error("Checkpoint configuration changed");
      for (const batch of lines.slice(1)) records.push(...batch.records);
      timings.push(...records.map(record => record.solverMs));
    } else {
      await writeFile(checkpoint, JSON.stringify({ fingerprint }) + "\n", { flag: "wx" });
    }
  }
}

function solve(image, circle, expected) {
  const started = performance.now();
  const methods = analyzeRotation(cv, image, circle);
  timings.push(performance.now() - started);
  // Ground truth is provided to scoring only, never to analyzeRotation.
  for (const value of Object.values(methods)) value.angularError = angularError(value.clockwiseCorrection, expected);
  peakRss = Math.max(peakRss, process.memoryUsage().rss);
  return methods;
}

if (split === "synthetic") {
  const fixtures = resolve("output/vlm-rotation");
  const manifest = JSON.parse(await readFile(join(fixtures, "fixtures.json"), "utf8"));
  for (const record of manifest.records) {
    records.push({ file: record.file, expected: record.clockwiseCorrection, condition: "synthetic",
      methods: solve(await pixels(join(fixtures, record.file)), { x: 256, y: 256, radius: 134 }, record.clockwiseCorrection) });
  }
} else {
  const files = (await readdir(join(dataset, split))).filter(file => file.endsWith(".jpg")).sort().slice(0, limit);
  const completedFiles = new Set(records.map(record => record.file));
  const pendingFiles = files.filter(file => !completedFiles.has(file)).slice(0, maxPhotos);
  for (let index = 0; index < pendingFiles.length; index += 1) {
    const file = pendingFiles[index];
    const hash = createHash("sha256").update(`classical-rotation-v1/${split}/${file}`).digest();
    const rotation = (hash.readUInt32LE(0) % 1440) / 4;
    const expected = (360 - rotation) % 360;
    const image = await pixels(join(dataset, split, file), 320);
    const clean = rotateInnerDisc(cv, image, geometry, rotation, { outerRadius: 140 });
    for (const condition of conditions) {
      let puzzle = clean;
      let circle = geometry;
      if (condition === "jpeg40") {
        const buffer = await sharp(clean.data, { raw: { width: 320, height: 320, channels: 4 } })
          .jpeg({ quality: 40, chromaSubsampling: "4:2:0" }).toBuffer();
        puzzle = await pixels(buffer);
      } else if (condition === "missing_border") {
        puzzle = rotateInnerDisc(cv, image, geometry, rotation, { outerRadius: 140, gapWidth: 3 });
      } else if (condition === "geometry_offset") {
        circle = { x: geometry.x + 1, y: geometry.y - 1, radius: geometry.radius + 2 };
      }
      const methods = solve(puzzle, circle, expected);
      records.push({ file, condition, rotation, expected, methods, solverMs: timings.at(-1) });
    }
    if (checkpoint) await appendFile(checkpoint, JSON.stringify({ records: records.slice(-conditions.length) }) + "\n");
    if ((index + 1) % 10 === 0) console.log(JSON.stringify({ split, photos: completedFiles.size + index + 1, samples: records.length }));
  }
  complete = records.length === files.length * conditions.length;
  if (split === "val" && !Number.isFinite(limit)) {
    calibration = calibrate(records);
    await writeFile(join(output, "validation-selection.json"), JSON.stringify(calibration, null, 2));
  }
}

const summaries = Object.fromEntries(METHODS.map(method => [method,
  Object.fromEntries([...new Set(records.map(record => record.condition))].map(condition => [condition,
    summarize(records.filter(record => record.condition === condition), method, calibration?.methods[method].threshold ?? null)]))]));
const times = [...timings].sort((a, b) => a - b);
const cpu = process.cpuUsage(cpuStarted);
let datasetRevision = null;
if (split !== "synthetic") datasetRevision = execFileSync("git", ["rev-parse", "HEAD"], { cwd: join(output, "bsds500"), encoding: "utf8" }).trim();
const report = {
  date: new Date().toISOString(), split, datasetRevision, sources, methods: METHODS,
  complete,
  scope: "Offline circular puzzles constructed from known images. No live verification was solved or submitted",
  implementation: "Circular adaptation of color SSD and Son et al. local gradient and tangential derivative compatibility; not the paper's complete square puzzle assembly algorithm",
  geometry: "Known center and radius, except the explicitly perturbed geometry_offset condition. No automatic crop or circle detection",
  inputResolution: split === "synthetic" ? 512 : 320,
  angularStepDegrees: 0.5, scoringToleranceDegrees: 5,
  modelsLoaded: 0, integrated: false, calibration,
  samples: records.length, summaries,
  medianSolverMs: times[Math.floor(times.length / 2)], p95SolverMs: times[Math.floor((times.length - 1) * 0.95)],
  timingScope: "All 3 methods together, including OpenCV color conversion and resampling. Excludes image generation, file decoding, module loading, and network",
  openCvLoadMs: loadMs, peakProcessRssMiB: peakRss / 1048576,
  totalCpuMs: (cpu.user + cpu.system) / 1000,
  records,
};
const suffix = Number.isFinite(limit) ? "screen" : complete ? "results" : "progress";
await writeFile(join(output, `${split}-${suffix}.json`), JSON.stringify(report, null, 2));
if (split === "test" && !Number.isFinite(limit) && complete) {
  const method = calibration.selectedMethod;
  const clean = records.filter(record => record.condition === "clean");
  const examples = [clean.find(record => record.methods[method].angularError <= 1),
    clean.find(record => record.methods[method].angularError > 5)].filter(Boolean);
  for (let index = 0; index < examples.length; index += 1) {
    const record = examples[index];
    await montage(cv, join(dataset, "test", record.file), record.rotation, record.methods[method].clockwiseCorrection,
      join(output, `example-${index + 1}.png`));
  }
}
console.log(JSON.stringify({ status: complete ? "completed" : "checkpoint_saved", split, samples: report.samples, medianSolverMs: report.medianSolverMs,
  peakProcessRssMiB: report.peakProcessRssMiB, selectedMethod: calibration?.selectedMethod, summaries }, null, 2));
