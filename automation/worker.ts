import { createInterface } from "node:readline";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import "selenium-webdriver/lib/atoms/find-elements.js";
import "selenium-webdriver/lib/atoms/get-attribute.js";
import "selenium-webdriver/lib/atoms/is-displayed.js";
import type { WebDriver } from "selenium-webdriver";
import { runWithChromeStartupRecovery } from "./chrome-startup.js";
import { loadConfig } from "./config.js";
import { CancelledError, sleep } from "./runtime.js";
import { siteRunner } from "./sites/index.js";
import { formatLocalTimestamp } from "./time.js";
import { needsNativePlayerStop } from "./worker-shutdown.js";
import type { AutomationContext, LogLevel, SiteId, WorkerOptions } from "./types.js";

const siteIds = new Set<SiteId>([
  "traffup",
  "ytmonster",
  "ytbpals",
  "like4like",
  "collabpals",
  "swapcool",
  "anyweblink",
  "viewtrader",
  "netvisiteurs",
]);

export function parseWorkerOptions(
  args: string[],
): WorkerOptions & { checkOnly: boolean; checkDriver: boolean } {
  const values = new Map<string, string>();
  let checkOnly = false;
  let checkDriver = false;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--check") {
      checkOnly = true;
      continue;
    }
    if (argument === "--check-driver") {
      checkDriver = true;
      continue;
    }
    if (!argument.startsWith("--")) continue;
    const value = args[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`Missing value for ${argument}`);
    values.set(argument, value);
    index += 1;
  }

  const siteId = values.get("--site") as SiteId | undefined;
  if (!siteId || !siteIds.has(siteId)) throw new Error("A recognized --site is required");
  const configPath = values.get("--config");
  const runtimeRoot = values.get("--runtime-root");
  if (!configPath) throw new Error("--config is required");
  if (!runtimeRoot) throw new Error("--runtime-root is required");

  return {
    siteId,
    headless: values.get("--headless") === "true",
    debugScreenshots: values.get("--debug-screenshots") === "true",
    configPath,
    runtimeRoot,
    checkOnly,
    checkDriver,
  };
}

function log(message: string, level: LogLevel = "info"): void {
  process.stdout.write(`${formatLocalTimestamp()} | ${level.toUpperCase()} | ${message}\n`);
}

async function captureFailureScreenshot(
  options: WorkerOptions,
  driver: WebDriver | null,
): Promise<void> {
  if (!options.debugScreenshots || !driver) return;
  try {
    const directory = join(options.runtimeRoot, "debug_screenshots");
    await mkdir(directory, { recursive: true });
    const path = join(directory, `${options.siteId}-failure-${Date.now()}.png`);
    await writeFile(path, Buffer.from(await driver.takeScreenshot(), "base64"));
    log(`Saved failure screenshot: ${path}`);
  } catch (error) {
    log(`Could not save failure screenshot: ${String(error)}`, "warn");
  }
}

async function main(): Promise<number> {
  let options: ReturnType<typeof parseWorkerOptions>;
  try {
    options = parseWorkerOptions(process.argv.slice(2));
  } catch (error) {
    log(String(error), "error");
    return 2;
  }

  let config;
  try {
    config = await loadConfig(options.configPath);
  } catch (error) {
    log(`Could not load configuration: ${String(error)}`, "error");
    return 2;
  }
  if (options.checkOnly) {
    log(`JavaScript worker is ready for ${options.siteId}`);
    return 0;
  }

  const controller = new AbortController();
  let driver: WebDriver | null = null;
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    log("Stop requested");
    controller.abort();
    if (!needsNativePlayerStop(options.siteId)) void driver?.quit().catch(() => undefined);
  };

  const input = createInterface({ input: process.stdin, terminal: false });
  input.on("line", (line) => {
    try {
      const command = JSON.parse(line) as { type?: string };
      if (command.type === "stop") stop();
    } catch {
      log("Ignored an invalid worker command", "warn");
    }
  });
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  try {
    log(`[AppWorker] Starting ${options.siteId}`);
    const context: AutomationContext = {
      options,
      config,
      signal: controller.signal,
      log,
      sleep: (milliseconds) => sleep(controller.signal, milliseconds),
      setDriver: (nextDriver) => {
        driver = nextDriver;
      },
    };
    if (options.checkDriver) {
      const { createDriver } = await import("./driver.js");
      const smokeDriver = await createDriver(context);
      await smokeDriver.get("data:text/html,<title>Autosubscriber driver check</title>");
      log("Chrome driver check passed");
      return 0;
    }
    await runWithChromeStartupRecovery(context, () => siteRunner(options.siteId)(context));
    log(`[AppWorker] Finished ${options.siteId}`);
    return 0;
  } catch (error) {
    if (error instanceof CancelledError || controller.signal.aborted) {
      log(`[AppWorker] Stopped ${options.siteId}`);
      return 15;
    }
    await captureFailureScreenshot(options, driver);
    const detail = error instanceof Error ? error.stack ?? error.message : String(error);
    log(`[AppWorker] Site run failed\n${detail}`, "error");
    return 1;
  } finally {
    input.close();
    const activeDriver = driver as WebDriver | null;
    await activeDriver?.quit().catch(() => undefined);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}
