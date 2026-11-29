import type { WebDriver } from "selenium-webdriver";
import { installBundledExtension, prepareBundledExtension, validateBundledExtension } from "./bundled-extension.js";
import { throwIfCancelled } from "./runtime.js";
import type { AutomationContext, SiteConfig, SiteId } from "./types.js";

export const UBLOCK_EXTENSION_ID = "ddkjiahejlhfcafbddmgiahcphecmpfh";
export const UBLOCK_EXTENSION_VERSION = "2026.1021.1354";
const definition = { slug: "ublock-origin-lite", label: "uBlock Origin Lite", id: UBLOCK_EXTENSION_ID,
  version: UBLOCK_EXTENSION_VERSION,
  integritySha256: "e064f0f9e89392315c7551eee45eab9a28821e40185c9e7f3e81963d38b68e5f",
  crxSha256: "0887559eb9e6864e91b52e4a0c660995ade47c084dcc7150ed9ae743c9475a76" };

export function viewtraderAdblockEnabled(siteId: SiteId, config: Pick<SiteConfig, "viewtraderAdblock">): boolean {
  return siteId === "viewtrader" && config.viewtraderAdblock !== false;
}
export function validateAdblockExtension(root?: string) { return validateBundledExtension(definition, root); }
export function prepareAdblockExtension(context: AutomationContext, root?: string) {
  context.log(`[Viewtrader][AdBlock] Preparing bundled uBlock Origin Lite ${UBLOCK_EXTENSION_VERSION}`);
  return prepareBundledExtension(context, definition, root);
}
export async function installAdblockExtension(context: AutomationContext, driver: WebDriver,
  prepared?: Awaited<ReturnType<typeof prepareAdblockExtension>>): Promise<void> {
  const bundle = prepared ?? await prepareAdblockExtension(context);
  await installBundledExtension(context, driver, bundle);
  context.log(`[Viewtrader][AdBlock] uBlock Origin Lite ${bundle.version} loaded automatically in this profile`);
}
export async function disableAdblockExtension(context: AutomationContext, driver: WebDriver): Promise<void> {
  throwIfCancelled(context.signal);
  const { WebExtension } = await import("selenium-webdriver/bidi/generated/webextension.js");
  const extensions = await WebExtension.create(driver);
  try { await extensions.uninstall({ extension: UBLOCK_EXTENSION_ID }); }
  catch (error) {
    if (!/no such (?:web )?extension|extension.*(?:not found|not installed)/i.test(String(error))) throw error;
  }
  context.log("[Viewtrader][AdBlock] Disabled by viewtrader_adblock=false");
}
