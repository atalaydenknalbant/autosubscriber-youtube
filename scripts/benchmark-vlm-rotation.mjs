import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { performance } from "node:perf_hooks";
import sharp from "sharp";
import { AutoModelForVision2Seq, AutoProcessor, RawImage, env } from "@huggingface/transformers";

// Standalone synthetic visual reasoning experiment. No browser, site challenge, or app worker imports.
const output = resolve("output/vlm-rotation");
const angles = Array.from({ length: 12 }, (_, i) => i * 30);
const modelId = process.argv.slice(2).find(value => !value.startsWith("--")) || "HuggingFaceTB/SmolVLM-256M-Instruct";
const mode = process.argv.includes("--fixtures") ? "fixtures" : process.argv.includes("--sanity") ? "sanity" : "benchmark";
const limitArg = process.argv.find(value => value.startsWith("--limit="));
const limit = limitArg ? Number(limitArg.split("=")[1]) : angles.length;
const prompt = mode === "sanity" ? "Briefly describe the visible shapes and their colors in this image." :
  "This is an image alignment exercise. The outer ring is fixed. The inner circular image has been rotated. " +
  "How many degrees CLOCKWISE must the inner circle turn to make the colored shapes and lines continue across its boundary? " +
  "Choose from 0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330. Reply with the number only.";

function pattern(seed) {
  const palette = ["#2463a0", "#279457", "#cf3949", "#e4ad28", "#805ca5", "#343a40"];
  let result = '<rect width="512" height="512" fill="#f4f6f8"/>';
  for (let i = 0; i < 7; i += 1) {
    const x = 20 + ((i * 67 + seed * 23) % 430);
    const y = 15 + ((i * 89 + seed * 41) % 430);
    const color = palette[(i + seed) % palette.length];
    result += `<path d="M ${x - 45} -30 L ${x + 130} 550" stroke="${color}" stroke-width="${12 + (i % 3) * 9}"/>`;
    result += `<circle cx="${x}" cy="${y}" r="${18 + i * 2}" fill="${color}" stroke="#ffffff" stroke-width="4"/>`;
  }
  result += '<path d="M 30 220 L 470 300" stroke="#171b20" stroke-width="11"/>';
  result += '<path d="M 100 60 L 430 100 L 370 210 Z" fill="#da654b" stroke="#ffffff" stroke-width="3"/>';
  return result;
}

function puzzleSvg(rotation, seed) {
  const art = pattern(seed);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
    <defs>
      <clipPath id="disc"><circle cx="256" cy="256" r="218"/></clipPath>
      <clipPath id="inner"><circle cx="256" cy="256" r="134"/></clipPath>
      <mask id="ring"><rect width="512" height="512" fill="white"/><circle cx="256" cy="256" r="134" fill="black"/></mask>
    </defs>
    <rect width="512" height="512" fill="#ffffff"/>
    <g clip-path="url(#disc)" mask="url(#ring)">${art}</g>
    <g clip-path="url(#inner)"><g transform="rotate(${rotation} 256 256)">${art}</g></g>
    <circle cx="256" cy="256" r="218" fill="none" stroke="#9ba6b0" stroke-width="2"/>
    <circle cx="256" cy="256" r="134" fill="none" stroke="#9ba6b0" stroke-width="1"/>
  </svg>`;
}

async function fixtures() {
  await mkdir(output, { recursive: true });
  const records = [];
  for (let i = 0; i < angles.length; i += 1) {
    const file = `puzzle-${String(i + 1).padStart(2, "0")}.png`;
    await sharp(Buffer.from(puzzleSvg(angles[i], i % 3))).png().toFile(join(output, file));
    records.push({ file, innerRotation: angles[i], clockwiseCorrection: (360 - angles[i]) % 360, seed: i % 3 });
  }
  await writeFile(join(output, "fixtures.json"), JSON.stringify({
    description: "Original synthetic circular image alignment exercise, not a website verification challenge",
    answerIsolation: "Only pixel data and the fixed question are passed to the model; reference answers are used only for scoring",
    resolution: 512, records,
  }, null, 2));
  return records;
}

await mkdir(output, { recursive: true });
let records;
try { records = JSON.parse(await readFile(join(output, "fixtures.json"), "utf8")).records; }
catch { records = await fixtures(); }
if (mode === "fixtures") {
  await fixtures();
  console.log(JSON.stringify({ status: "fixtures_ready", count: angles.length, output }));
  process.exit(0);
}
if (!Number.isInteger(limit) || limit <= 0 || limit > records.length) throw new Error("Invalid sample limit");

const metadataResponse = await fetch(`https://huggingface.co/api/models/${modelId}?blobs=true`);
if (!metadataResponse.ok) throw new Error(`Model metadata request failed: ${metadataResponse.status}`);
const metadata = await metadataResponse.json();
const dtype = { embed_tokens: "q8", vision_encoder: "q8", decoder_model_merged: "q4" };
const files = ["onnx/embed_tokens_quantized.onnx", "onnx/vision_encoder_quantized.onnx", "onnx/decoder_model_merged_q4.onnx"];
const weightBytes = files.reduce((sum, file) => sum + (metadata.siblings.find(item => item.rfilename === file)?.size || 0), 0);
env.cacheDir = resolve("release/automation-cache/transformers");
env.allowLocalModels = false;
let peakRss = process.memoryUsage().rss;
const memoryTimer = setInterval(() => { peakRss = Math.max(peakRss, process.memoryUsage().rss); }, 100);
let model;
const results = [];
const loadStarted = performance.now();
const cpuStarted = process.cpuUsage();
try {
  console.log(JSON.stringify({ status: "loading", model: modelId, revision: metadata.sha, weightMiB: Math.round(weightBytes / 1048576), intraOpThreadsPerSession: 2 }));
  const processor = await AutoProcessor.from_pretrained(modelId, { revision: metadata.sha });
  processor.image_processor.size = { longest_edge: 512 };
  model = await AutoModelForVision2Seq.from_pretrained(modelId, {
    revision: metadata.sha, device: "cpu", dtype,
    session_options: { intraOpNumThreads: 2, interOpNumThreads: 1, executionMode: "sequential" },
    progress_callback: progress => {
      if (progress.status === "done") console.log(JSON.stringify({ status: "file_ready", file: progress.file }));
    },
  });
  const loadMs = performance.now() - loadStarted;
  const messages = [{ role: "user", content: [{ type: "image" }, { type: "text", text: prompt }] }];
  const text = processor.apply_chat_template(messages, { add_generation_prompt: true });
  for (const record of mode === "sanity" ? [records[3]] : records.slice(0, limit)) {
    const started = performance.now();
    const cpu = process.cpuUsage();
    const image = await RawImage.read(join(output, record.file));
    const inputs = await processor(text, image, { do_image_splitting: false });
    const generated = await model.generate({ ...inputs, max_new_tokens: mode === "sanity" ? 64 : 24, do_sample: false });
    const inputLength = inputs.input_ids.dims.at(-1);
    const decoded = processor.batch_decode(generated.slice(null, [inputLength, null]), { skip_special_tokens: true })[0].trim();
    const match = decoded.match(/^\s*(\d{1,3})(?:\s*(?:degrees|deg|\u00b0))?\s*[.!]?\s*$/i);
    const predicted = match && angles.includes(Number(match[1])) ? Number(match[1]) : null;
    const delta = predicted === null ? null : Math.abs(predicted - record.clockwiseCorrection);
    const angularError = delta === null ? null : Math.min(delta, 360 - delta);
    const cpuUsed = process.cpuUsage(cpu);
    const result = {
      file: record.file, expected: record.clockwiseCorrection, predicted, raw: decoded,
      correct: angularError !== null && angularError <= 5, angularError,
      milliseconds: Math.round(performance.now() - started),
      cpuMilliseconds: Math.round((cpuUsed.user + cpuUsed.system) / 1000),
      imageTensorShape: inputs.pixel_values.dims,
    };
    results.push(result);
    peakRss = Math.max(peakRss, process.memoryUsage().rss);
    console.log(JSON.stringify({ status: "sample", ...result }));
  }
  const valid = results.filter(result => result.angularError !== null);
  const used = process.cpuUsage(cpuStarted);
  const report = mode === "sanity" ? {
    model: modelId, revision: metadata.sha, test: "Image description control, not a rotation prediction",
    file: results[0].file, description: results[0].raw, milliseconds: results[0].milliseconds,
    imageTensorShape: results[0].imageTensorShape,
  } : {
    model: modelId, revision: metadata.sha, transformersVersion: env.version, device: "cpu", intraOpThreadsPerSession: 2, dtype,
    resolution: 512, imageSplitting: false, maxNewTokens: 24,
    benchmark: "Synthetic circular image alignment; not validated on TikTok or a live verification service",
    acceptanceThreshold: { accuracy: 0.95, maximumAngularErrorDegrees: 5 },
    samples: results.length, correct: results.filter(result => result.correct).length,
    accuracy: results.filter(result => result.correct).length / results.length,
    invalidOutputs: results.length - valid.length,
    meanAngularError: valid.length ? valid.reduce((sum, result) => sum + result.angularError, 0) / valid.length : null,
    medianInferenceMs: results.map(result => result.milliseconds).sort((a, b) => a - b)[Math.floor(results.length / 2)],
    loadMs: Math.round(loadMs), weightMiB: Math.round(weightBytes / 1048576),
    peakRssMiB: Math.round(peakRss / 1048576), totalCpuMs: Math.round((used.user + used.system) / 1000),
    integrated: false, results,
  };
  const reportFile = join(output, `${modelId.split("/").at(-1)}-${mode === "sanity" ? "sanity" : "results"}.json`);
  await writeFile(reportFile, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ status: "completed", reportFile, accuracy: report.accuracy, medianInferenceMs: report.medianInferenceMs, peakRssMiB: report.peakRssMiB }));
} finally {
  clearInterval(memoryTimer);
  await model?.dispose();
}
