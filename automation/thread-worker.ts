import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import type { WebDriver } from "selenium-webdriver";
import { runWithChromeStartupRecovery } from "./chrome-startup.js";
import { loadConfig } from "./config.js";
import { CancelledError, sleep } from "./runtime.js";
import { siteRunner } from "./sites/index.js";
import { formatLocalTimestamp } from "./time.js";
import { needsNativePlayerStop } from "./worker-shutdown.js";
import type { AutomationContext, LogLevel, WorkerOptions } from "./types.js";

if (!parentPort) throw new Error("Automation worker requires a parent thread");
const port = parentPort;

const options = workerData as WorkerOptions;
const controller = new AbortController();
let driver: WebDriver | null = null;
let stopping = false;

function log(message: string, level: LogLevel = "info"): void {
  port.postMessage({
    type: "log",
    line: `${formatLocalTimestamp()} | ${level.toUpperCase()} | ${message}`,
  });
}

async function stop(): Promise<void> {
  if (stopping) return;
  stopping = true;
  log("Stop requested");
  controller.abort();
  if (!needsNativePlayerStop(options.siteId)) await driver?.quit().catch(() => undefined);
}

port.on("message", (message: { type?: string }) => {
  if (message.type === "stop") void stop();
});

async function captureFailureScreenshot(): Promise<void> {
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

async function run(): Promise<number> {
  try {
    const config = await loadConfig(options.configPath);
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
    await runWithChromeStartupRecovery(context, () => siteRunner(options.siteId)(context));
    log(`[AppWorker] Finished ${options.siteId}`);
    return 0;
  } catch (error) {
    if (error instanceof CancelledError || controller.signal.aborted) {
      log(`[AppWorker] Stopped ${options.siteId}`);
      return 15;
    }
    await captureFailureScreenshot();
    const detail = error instanceof Error ? error.stack ?? error.message : String(error);
    log(`[AppWorker] Site run failed\n${detail}`, "error");
    return 1;
  } finally {
    await driver?.quit().catch(() => undefined);
  }
}

void run().then((code) => port.postMessage({ type: "exit", code }));
