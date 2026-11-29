import { execFile } from "node:child_process";
import { lstat, mkdir, readdir, realpath, rm, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { error as seleniumError } from "selenium-webdriver";
import type { AutomationContext } from "./types.js";

const execFileAsync = promisify(execFile);
const cacheRoot = resolve(process.env.SE_CACHE_PATH || join(homedir(), ".cache", "selenium"));
const driverCache = resolve(cacheRoot, "chromedriver");
const metadataPath = resolve(cacheRoot, "se-metadata.json");
const isolatedSites = new Set(["ytmonster", "traffup", "netvisiteurs", "viewtrader"]);
let versionChecked = false;
let logNextDriverStart = false;

export function needsDriverRefresh(chromeVersion: string | null, cachedVersions: string[]): boolean {
  if (!chromeVersion || !cachedVersions.length) return false;
  const chromeMajor = chromeVersion.split(".")[0];
  return !cachedVersions.some((version) => version.split(".")[0] === chromeMajor);
}

async function installedChromeVersion(): Promise<string | null> {
  if (process.platform !== "win32") return null;
  const registryKeys: Array<[string, string | null]> = [
    ["HKCU\\Software\\Google\\Chrome\\BLBeacon", null],
    ["HKLM\\Software\\Google\\Chrome\\BLBeacon", "64"],
    ["HKLM\\Software\\Google\\Chrome\\BLBeacon", "32"],
  ];
  for (const [key, view] of registryKeys) {
    try {
      const args = ["query", key, "/v", "version"];
      if (view) args.push(`/reg:${view}`);
      const { stdout } = await execFileAsync("reg.exe", args, {
        timeout: 5000,
        windowsHide: true,
      });
      const version = stdout.match(/\bversion\s+REG_SZ\s+(\d+(?:\.\d+){3})/i)?.[1];
      if (version) return version;
    } catch {
      continue;
    }
  }
  return null;
}

async function cachedDriverVersions(): Promise<string[]> {
  try {
    const entries = await readdir(join(driverCache, "win64"), { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory() && /^\d+(?:\.\d+){3}$/.test(entry.name))
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

export async function refreshSeleniumDriverCache(context: AutomationContext): Promise<void> {
  try {
    const entry = await lstat(driverCache).catch(() => null);
    if (entry) {
      if (entry.isSymbolicLink()) throw new Error("ChromeDriver cache is a link");
      const realRoot = await realpath(cacheRoot);
      const realDriver = await realpath(driverCache);
      if (relative(realRoot, realDriver).toLowerCase() !== "chromedriver") {
        throw new Error("ChromeDriver cache is outside the Selenium cache");
      }
      await rm(driverCache, { recursive: true, force: true });
    }
    await unlink(metadataPath).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    context.log("Cleared Selenium Manager's cached ChromeDriver metadata");
  } catch (error) {
    context.log(`ChromeDriver cache refresh skipped: ${String(error)}`, "warn");
  }
  versionChecked = false;
}

export async function synchronizeChromeDriver(context: AutomationContext): Promise<void> {
  if (versionChecked) return;
  versionChecked = true;
  const chromeVersion = await installedChromeVersion();
  const cachedVersions = await cachedDriverVersions();
  if (!needsDriverRefresh(chromeVersion, cachedVersions)) return;
  context.log(`Chrome updated to version ${chromeVersion}. Updating ChromeDriver before start.`);
  await refreshSeleniumDriverCache(context);
  versionChecked = true;
}

export async function removeStaleDevToolsPort(context: AutomationContext): Promise<number> {
  if (isolatedSites.has(context.options.siteId)) return 0;
  const base = context.config.chromeUserdataDirectory;
  if (!base) return 0;
  let removed = 0;
  for (const path of [join(base, "DevToolsActivePort"),
    join(base, context.config.chromeProfileName, "DevToolsActivePort")]) {
    try {
      await unlink(path);
      removed += 1;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        context.log(`Could not remove stale Chrome profile file ${path}: ${String(error)}`, "warn");
      }
    }
  }
  return removed;
}

export async function recoverChromeStartup(context: AutomationContext): Promise<void> {
  const removedPorts = await removeStaleDevToolsPort(context);
  if (removedPorts) context.log(`Removed ${removedPorts} stale Chrome profile startup file(s).`);
  logNextDriverStart = true;
  await refreshSeleniumDriverCache(context);
  await context.sleep(2000);
}

export async function chromeDriverStartupLog(context: AutomationContext): Promise<string | null> {
  if (!logNextDriverStart) return null;
  logNextDriverStart = false;
  try {
    await mkdir(context.options.runtimeRoot, { recursive: true });
    return join(context.options.runtimeRoot, "chromedriver-startup.log");
  } catch (error) {
    context.log(`Could not create ChromeDriver startup log: ${String(error)}`, "warn");
    return null;
  }
}

export async function runWithChromeStartupRecovery(
  context: AutomationContext,
  runSite: () => Promise<void>,
  recover: (context: AutomationContext) => Promise<void> = recoverChromeStartup,
): Promise<void> {
  const startedAt = Date.now();
  try {
    await runSite();
  } catch (error) {
    const sessionNotCreated = error instanceof seleniumError.SessionNotCreatedError;
    const lostSession = error instanceof seleniumError.NoSuchSessionError;
    if (context.signal.aborted || (!sessionNotCreated && (!lostSession || Date.now() - startedAt > 45_000))) {
      throw error;
    }
    const reason = lostSession
      ? "Chrome restarted or disconnected during startup"
      : "Chrome startup failed after a browser or driver change";
    context.log(`[AppWorker] ${reason}. Cleaning startup state and restarting ${context.options.siteId} once.`);
    await recover(context);
    await runSite();
  }
}
