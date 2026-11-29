import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createSliderRecognizer, sliderDragPlan, type SliderGeometry } from "../automation/slider-vision.js";

const name = process.argv[2];
if (!name || !/^sample-\d+$/.test(name)) throw new Error("Supply a captured sample name");
const folder = resolve("output/slider-benchmark/netvisiteurs");
const geometry = JSON.parse(await readFile(`${folder}/${name}.json`, "utf8")) as SliderGeometry;
const recognizer = await createSliderRecognizer(resolve("output/slider-benchmark/models/captcha-recognizer/slider.onnx"));
try {
  const prediction = await recognizer.predict(await readFile(`${folder}/${name}.jpg`), geometry.piece.width, geometry.background.width);
  const plan = sliderDragPlan(prediction, geometry);
  await writeFile(`${folder}/${name}-result.json`, JSON.stringify({ prediction, plan }, null, 2));
  console.log(JSON.stringify({ sample: name, prediction, plan }));
} finally { await recognizer.dispose(); }
