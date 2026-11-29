import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { SLIDER_MODEL_REVISION, SLIDER_MODEL_SHA256, SLIDER_MODEL_URL } from "./slider-vision.js";
import { throwIfCancelled } from "./runtime.js";
import type { AutomationContext } from "./types.js";

export function verifySliderModel(bytes: Buffer): boolean {
  return bytes.length === 40_533_656 && createHash("sha256").update(bytes).digest("hex") === SLIDER_MODEL_SHA256;
}

export async function ensureSliderModel(context: AutomationContext): Promise<string> {
  throwIfCancelled(context.signal);
  const directory = join(context.options.runtimeRoot, "automation-cache", "slider");
  const destination = join(directory, `netvisiteurs-${SLIDER_MODEL_REVISION.slice(0, 12)}.onnx`);
  const cached = await readFile(destination).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (cached && verifySliderModel(cached)) return destination;
  context.log("[Netvisiteurs][Slider] Downloading the pinned 40.5 MB local vision model. Later runs reuse its verified cache");
  const response = await fetch(SLIDER_MODEL_URL, { signal: context.signal });
  if (!response.ok || !response.body) throw new Error(`Slider model download returned HTTP ${response.status}`);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0, lastBucket = -1;
  try {
    while (true) {
      throwIfCancelled(context.signal);
      const item = await reader.read();
      if (item.done) break;
      received += item.value.length;
      if (received > 40_533_656) throw new Error("Slider model download exceeds the pinned asset size");
      chunks.push(item.value);
      const bucket = Math.floor(received / 40_533_656 * 4) * 25;
      if (bucket !== lastBucket) { context.log(`[Netvisiteurs][Slider] Model download: ${bucket}%`); lastBucket = bucket; }
    }
  } finally { await reader.cancel().catch(() => undefined); }
  const bytes = Buffer.concat(chunks);
  if (!verifySliderModel(bytes)) throw new Error("Slider model checksum verification failed; inference was not started");
  throwIfCancelled(context.signal);
  await mkdir(directory, { recursive: true });
  const temporary = join(directory, `${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, bytes, { flag: "wx" });
    throwIfCancelled(context.signal);
    await rename(temporary, destination);
  } finally { await unlink(temporary).catch(() => undefined); }
  return destination;
}
