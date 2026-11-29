import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { AutomationContext } from "./types.js";

type TransformersModule = typeof import("@huggingface/transformers");

let modulePromise: Promise<TransformersModule> | null = null;
let configuredCache = "";

export async function loadTransformers(context: AutomationContext): Promise<TransformersModule> {
  const cacheDirectory = join(context.options.runtimeRoot, "automation-cache", "transformers");
  await mkdir(cacheDirectory, { recursive: true });
  modulePromise ??= import("@huggingface/transformers");
  const transformers = await modulePromise;
  if (configuredCache !== cacheDirectory) {
    transformers.env.cacheDir = cacheDirectory;
    configuredCache = cacheDirectory;
  }
  return transformers;
}
