import { createHash } from "node:crypto";
import { cp, mkdir, readFile, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { WebDriver } from "selenium-webdriver";
import { throwIfCancelled } from "./runtime.js";
import type { AutomationContext } from "./types.js";

export interface BundledExtensionDefinition {
  slug: string;
  label: string;
  id: string;
  version: string;
  integritySha256: string;
  crxSha256: string;
}
const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");

export async function validateBundledExtension(definition: BundledExtensionDefinition,
  root = process.env.AUTOSUBSCRIBER_EXTENSION_ROOT || resolve("extensions")) {
  const metadataBytes = await readFile(join(root, `${definition.slug}-integrity.json`)).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    throw new Error(`Local ${definition.label} extension package is missing. See the Viewtrader setup in the README.`, { cause: error });
  });
  if (sha256(metadataBytes) !== definition.integritySha256) throw new Error(`Bundled ${definition.label} extension integrity metadata does not match this build`);
  const metadata = JSON.parse(metadataBytes.toString("utf8")) as {
    id: string; version: string; files: Record<string, string>; license?: { file: string; sha256: string };
  };
  if (metadata.id !== definition.id || metadata.version !== definition.version ||
    sha256(await readFile(join(root, `${definition.slug}.crx`))) !== definition.crxSha256) {
    throw new Error(`Bundled ${definition.label} CRX identity or checksum is invalid`);
  }
  const directory = await realpath(join(root, definition.slug));
  const files = Object.entries(metadata.files);
  // Small batches keep large ruleset bundles from serializing thousands of filesystem requests.
  for (let offset = 0; offset < files.length; offset += 8) {
    await Promise.all(files.slice(offset, offset + 8).map(async ([name, hash]) => {
      const path = await realpath(join(directory, name));
      const local = relative(directory, path);
      if (isAbsolute(local) || local === ".." || local.startsWith(`..${sep}`) || sha256(await readFile(path)) !== hash) {
        throw new Error(`Bundled ${definition.label} extension file failed validation: ${name}`);
      }
    }));
  }
  if (metadata.license && sha256(await readFile(join(root, metadata.license.file))) !== metadata.license.sha256) {
    throw new Error(`Bundled ${definition.label} license failed validation`);
  }
  return { directory, root: resolve(root), id: metadata.id, version: metadata.version, license: metadata.license?.file };
}

export async function prepareBundledExtension(context: AutomationContext, definition: BundledExtensionDefinition, sourceRoot?: string) {
  throwIfCancelled(context.signal);
  const source = await validateBundledExtension(definition, sourceRoot);
  const runtime = resolve(context.options.runtimeRoot);
  const cache = join(runtime, "automation-cache", "extensions", definition.slug, source.version);
  await mkdir(cache, { recursive: true });
  const local = relative(await realpath(runtime), await realpath(cache)).split(sep).join("/");
  if (local !== `automation-cache/extensions/${definition.slug}/${source.version}`) throw new Error(`The ${definition.label} extension cache is outside its expected directory`);
  const existing = await validateBundledExtension(definition, cache).catch(() => null);
  if (existing) return existing;
  throwIfCancelled(context.signal);
  await cp(source.directory, join(cache, definition.slug), { recursive: true });
  await cp(join(source.root, `${definition.slug}.crx`), join(cache, `${definition.slug}.crx`));
  await cp(join(source.root, `${definition.slug}-integrity.json`), join(cache, `${definition.slug}-integrity.json`));
  if (source.license) await cp(join(source.root, source.license), join(cache, source.license));
  throwIfCancelled(context.signal);
  return validateBundledExtension(definition, cache);
}

export async function installBundledExtension(context: AutomationContext, driver: WebDriver,
  bundle: Awaited<ReturnType<typeof validateBundledExtension>>): Promise<void> {
  throwIfCancelled(context.signal);
  const { WebExtension } = await import("selenium-webdriver/bidi/generated/webextension.js");
  const extensions = await WebExtension.create(driver);
  const result = await extensions.install({ extensionData: { type: "path", path: bundle.directory } });
  if (result.extension !== bundle.id) throw new Error("Chrome returned an unexpected ID for the bundled extension");
  throwIfCancelled(context.signal);
}
