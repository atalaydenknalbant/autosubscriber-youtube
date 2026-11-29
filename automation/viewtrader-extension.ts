import type chrome from "selenium-webdriver/chrome.js";
import type { WebDriver } from "selenium-webdriver";
import type { AutomationContext } from "./types.js";
import { installBundledExtension, prepareBundledExtension, validateBundledExtension } from "./bundled-extension.js";

export const VIEWTRADER_EXTENSION_ID = "iggdbnnianeainhgjgabdjnlmbcdgajf";
export const VIEWTRADER_EXTENSION_VERSION = "3.0.3";
export const VIEWTRADER_INTEGRITY_SHA256 = "a61290b7657349c158de994b7363d5479f083e69a249abd37fb6283e33c5fc8a";
const definition = { slug: "viewtrader", label: "Viewtrader", id: VIEWTRADER_EXTENSION_ID,
  version: VIEWTRADER_EXTENSION_VERSION, integritySha256: VIEWTRADER_INTEGRITY_SHA256,
  crxSha256: "05b9cea6554bfc1b696175151136d21871527967bf5a4c7de2eacc7434d6d9a5" };

export function configureViewtraderExtension(options: chrome.Options): void {
  // Chrome's supported extension API requires a private DevTools pipe, not a debugging port.
  options.addArguments("--remote-debugging-pipe", "--enable-unsafe-extension-debugging");
  options.enableBidi();
}

export function validateViewtraderExtension(root?: string) {
  return validateBundledExtension(definition, root);
}

export function prepareViewtraderExtension(context: AutomationContext, sourceRoot?: string) {
  return prepareBundledExtension(context, definition, sourceRoot);
}

export async function installViewtraderExtension(context: AutomationContext, driver: WebDriver,
  prepared?: Awaited<ReturnType<typeof prepareViewtraderExtension>>): Promise<void> {
  const bundle = prepared ?? await prepareViewtraderExtension(context);
  await installBundledExtension(context, driver, bundle);
  context.log(`[Viewtrader] Official extension ${bundle.version} loaded automatically (${bundle.id})`);
}
