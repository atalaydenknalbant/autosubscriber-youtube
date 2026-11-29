import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { WebElement } from "selenium-webdriver";
import type { AutomationContext } from "./types.js";
import { loadTransformers } from "./transformers.js";

type Pipeline = (...args: unknown[]) => Promise<unknown>;

let ocrPipeline: Promise<Pipeline> | null = null;
let clipPipeline: Promise<Pipeline> | null = null;

async function screenshotPath(
  context: AutomationContext,
  element: WebElement,
  name: string,
): Promise<string> {
  const cache = join(context.options.runtimeRoot, "automation-cache");
  await mkdir(cache, { recursive: true });
  const path = join(cache, `${name}-${Date.now()}.png`);
  const base64 = await element.takeScreenshot(true);
  await writeFile(path, Buffer.from(base64, "base64"));
  return path;
}

async function loadPipeline(context: AutomationContext, task: string, model: string): Promise<Pipeline> {
  const { pipeline } = await loadTransformers(context);
  return (await pipeline(task as never, model, { dtype: "q8" })) as unknown as Pipeline;
}

export async function readCaptchaDigits(
  context: AutomationContext,
  element: WebElement,
): Promise<string> {
  context.log("Loading JavaScript OCR model");
  ocrPipeline ??= loadPipeline(context, "image-to-text", "Xenova/trocr-small-printed");
  const path = await screenshotPath(context, element, "captcha");
  const result = (await (await ocrPipeline)(path)) as Array<{ generated_text?: string }>;
  return String(result?.[0]?.generated_text ?? "").replace(/\D/g, "");
}

export async function classifyImage(
  context: AutomationContext,
  element: WebElement,
  labels: string[],
): Promise<number> {
  context.log("Loading JavaScript CLIP model");
  clipPipeline ??= loadPipeline(
    context,
    "zero-shot-image-classification",
    "Xenova/clip-vit-base-patch32",
  );
  const path = await screenshotPath(context, element, "classification");
  const result = (await (await clipPipeline)(path, labels)) as Array<{
    label: string;
    score: number;
  }>;
  if (!result.length) return 0;
  const best = result.reduce((current, candidate) =>
    candidate.score > current.score ? candidate : current,
  );
  return Math.max(0, labels.indexOf(best.label));
}
