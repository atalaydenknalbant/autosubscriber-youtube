import { app, BrowserWindow, ipcMain, net, protocol, screen } from "electron";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { workerStopTimeout } from "../automation/worker-shutdown.js";
import type { SiteId } from "../automation/types.js";
import { sites } from "../src/lib/sites.js";

let mainWindow: BrowserWindow | null = null;
let automationWorker: Worker | null = null;
let stopping = false;
let stopTimeout = 8000;
let stopTimer: ReturnType<typeof setTimeout> | null = null;
let quitting = false;
let browserHost: ChildProcessWithoutNullStreams | null = null;
let browserBounds: { x: number; y: number; width: number; height: number } | null = null;
let browserHeadless = false;

protocol.registerSchemesAsPrivileged([
  {
    scheme: "autosubscriber",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
    },
  },
]);

function startupLogPath(): string {
  return join(runtimeRoot(), "autosubscriber-startup.log");
}

function logStartup(message: string): void {
  const line = `${new Date().toISOString()} ${message}\n`;
  void appendFile(startupLogPath(), line, "utf8").catch(() => undefined);
}

function signalLoaderReady(): void {
  const readyPath = process.env.AUTOSUBSCRIBER_LOADER_READY_FILE;
  if (!readyPath) return;
  void writeFile(readyPath, "ready", "utf8").catch(() => undefined);
}

function runtimeRoot(): string {
  if (!app.isPackaged) return process.cwd();
  return process.env.PORTABLE_EXECUTABLE_DIR || dirname(process.execPath);
}

function configPath(): string {
  return join(runtimeRoot(), "config.ini");
}

function workerPath(): string {
  return join(app.getAppPath(), "electron-dist", "automation-worker.cjs");
}

function browserHostPath(): string {
  if (!app.isPackaged) return join(process.cwd(), "electron", "loader", "AutosubscriberLoader.exe");
  return join(process.resourcesPath, "AutosubscriberLoader.exe");
}

function updateBrowserHostBounds(): void {
  if (!browserHost || !browserHost.stdin.writable) return;
  if (!mainWindow || !mainWindow.isVisible() || mainWindow.isMinimized() ||
      !browserBounds || browserHeadless) {
    browserHost.stdin.write("HIDE\n");
    return;
  }
  const content = mainWindow.getContentBounds();
  const left = screen.dipToScreenPoint({ x: content.x + browserBounds.x, y: content.y + browserBounds.y });
  const right = screen.dipToScreenPoint({
    x: content.x + browserBounds.x + browserBounds.width,
    y: content.y + browserBounds.y + browserBounds.height,
  });
  browserHost.stdin.write(`RECT ${left.x} ${left.y} ${right.x - left.x} ${right.y - left.y}\n`);
}

function stopBrowserHost(): void {
  const host = browserHost;
  browserHost = null;
  if (host) host.kill();
}

function startBrowserHost(token: string, headless: boolean): Promise<void> {
  if (!mainWindow) throw new Error("Application window is unavailable");
  const executable = browserHostPath();
  if (process.platform !== "win32" || !existsSync(executable)) {
    throw new Error("Windows browser host is unavailable. Rebuild the desktop application.");
  }
  stopBrowserHost();
  browserHeadless = headless;
  const handle = mainWindow.getNativeWindowHandle().readBigUInt64LE().toString();
  const host = spawn(executable, ["--browser-host", handle, token, String(process.pid),
    headless ? "headless" : "visible"], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  browserHost = host;
  let lastHostError = "";
  const ready = new Promise<void>((resolveReady, rejectReady) => {
    const timeout = setTimeout(() => rejectReady(new Error("Browser host did not become ready")), 5_000);
    let resolved = false;
    let output = "";
    host.stdout.on("data", (data: Buffer) => {
      output += data.toString();
      if (output.includes("READY") && !resolved) {
        resolved = true;
        clearTimeout(timeout);
        resolveReady();
      }
    });
    host.once("error", (error) => {
      clearTimeout(timeout);
      logStartup(`Browser host failed: ${String(error)}`);
      if (!resolved) rejectReady(error);
    });
    host.once("exit", (code) => {
      clearTimeout(timeout);
      if (!resolved) rejectReady(new Error(`Browser host exited with code ${code}`));
    });
  });
  host.on("exit", (code) => {
    if (browserHost !== host) return;
    browserHost = null;
    logStartup(`Browser host exited: ${code}`);
    mainWindow?.webContents.send("worker:log", "Browser preview stopped unexpectedly");
    requestWorkerStop();
  });
  host.stderr.on("data", (data: Buffer) => {
    const detail = data.toString().trim();
    if (!detail) return;
    logStartup(`Browser host: ${detail}`);
    if (detail !== lastHostError) {
      lastHostError = detail;
      mainWindow?.webContents.send("worker:log", `Browser preview: ${detail}`);
    }
  });
  updateBrowserHostBounds();
  return ready.catch((error) => {
    stopBrowserHost();
    throw error;
  });
}

function seleniumManagerPath(): string {
  if (!app.isPackaged) {
    return join(process.cwd(), "node_modules", "selenium-webdriver", "bin", "windows", "selenium-manager.exe");
  }
  return join(
    process.resourcesPath,
    "app.asar.unpacked",
    "node_modules",
    "selenium-webdriver",
    "bin",
    "windows",
    "selenium-manager.exe",
  );
}

function registerRendererProtocol(): void {
  const rendererRoot = resolve(app.getAppPath(), "build");
  protocol.handle("autosubscriber", (request) => {
    const requestUrl = new URL(request.url);
    const pathname = decodeURIComponent(requestUrl.pathname);
    const relativePath = pathname === "/" ? "index.html" : `.${pathname}`;
    const filePath = resolve(rendererRoot, relativePath);
    if (filePath !== rendererRoot && !filePath.startsWith(`${rendererRoot}${sep}`)) {
      return new Response("Invalid application path", { status: 400 });
    }
    return net.fetch(pathToFileURL(filePath).toString());
  });
}

async function createWindow(): Promise<void> {
  logStartup("Creating application window");
  mainWindow = new BrowserWindow({
    show: false,
    width: 1440,
    height: 900,
    minWidth: 980,
    minHeight: 680,
    backgroundColor: "#090c12",
    autoHideMenuBar: true,
    icon: join(app.getAppPath(), "static", "branding", "autosubscriber-logo.png"),
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  mainWindow.once("ready-to-show", () => {
    logStartup("Renderer ready");
    mainWindow?.show();
    signalLoaderReady();
  });
  mainWindow.once("closed", () => { mainWindow = null; });
  mainWindow.on("close", event => {
    if (!automationWorker) return;
    event.preventDefault();
    quitting = true;
    requestWorkerStop();
  });
  mainWindow.on("move", updateBrowserHostBounds);
  mainWindow.on("resize", updateBrowserHostBounds);
  mainWindow.on("restore", updateBrowserHostBounds);
  mainWindow.on("show", updateBrowserHostBounds);
  mainWindow.on("hide", updateBrowserHostBounds);
  mainWindow.on("minimize", updateBrowserHostBounds);
  mainWindow.webContents.on("did-fail-load", (_event, code, description, url) => {
    logStartup(`Renderer load failed: ${code} ${description} ${url}`);
    const detail = `${description} (${code})`;
    void mainWindow?.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(`
      <!doctype html><html><body style="margin:0;background:#090c12;color:#f4f6fb;font-family:Segoe UI,sans-serif;display:grid;place-items:center;height:100vh">
      <main><h1>Autosubscriber could not start</h1><p>${detail}</p><p>See autosubscriber-startup.log beside the application.</p></main>
      </body></html>
    `)}`);
    mainWindow?.show();
    signalLoaderReady();
  });
  mainWindow.webContents.on("console-message", details => {
    if (details.level === "error") logStartup(`Renderer error: ${details.message}`);
  });
  try {
    if (app.isPackaged) await mainWindow.loadURL("autosubscriber://app/");
    else await mainWindow.loadURL("http://127.0.0.1:1420");
  } catch (error) {
    logStartup(`Window load exception: ${String(error)}`);
    mainWindow.show();
    signalLoaderReady();
  }
}

ipcMain.handle("runtime:info", () => ({
  version: app.getVersion(),
  configPath: configPath(),
  configExists: existsSync(configPath()),
}));

ipcMain.handle("config:read", async () => readFile(configPath(), "utf8"));

ipcMain.handle("config:create", async () => {
  if (existsSync(configPath())) return readFile(configPath(), "utf8");
  const contents = await readFile(join(app.getAppPath(), "config.default.ini"), "utf8");
  await writeFile(configPath(), contents, "utf8");
  return contents;
});

ipcMain.handle("config:save", async (_event, contents: string) => {
  await writeFile(configPath(), contents, "utf8");
});

ipcMain.handle("browser:bounds", (_event, bounds: {
  x: number; y: number; width: number; height: number;
} | null) => {
  browserBounds = bounds && Object.values(bounds).every(Number.isFinite) &&
    bounds.width > 0 && bounds.height > 0 ? bounds : null;
  updateBrowserHostBounds();
});

ipcMain.handle("site:start", async (_event, request: {
  siteId: string;
  headless: boolean;
  debugScreenshots: boolean;
}) => {
  if (automationWorker) return { accepted: false, message: "Another website is already running" };
  if (!sites.some(site => site.id === request.siteId)) return { accepted: false, message: "Unknown website" };
  const token = randomUUID();
  try {
    await startBrowserHost(token, request.headless);
  } catch (error) {
    return { accepted: false, message: `Could not start browser preview: ${String(error)}` };
  }
  process.env.SE_MANAGER_PATH = seleniumManagerPath();
  stopping = false;
  stopTimeout = workerStopTimeout(request.siteId as SiteId);
  try {
    automationWorker = new Worker(workerPath(), {
      workerData: {
        siteId: request.siteId,
        headless: request.headless,
        debugScreenshots: request.debugScreenshots,
        embedToken: token,
        configPath: configPath(),
        runtimeRoot: runtimeRoot(),
      },
      env: { ...process.env, SE_MANAGER_PATH: seleniumManagerPath(),
        AUTOSUBSCRIBER_ASSET_ROOT: join(app.getAppPath(), "static"),
        AUTOSUBSCRIBER_EXTENSION_ROOT: join(app.isPackaged ? process.resourcesPath : app.getAppPath(), "extensions") },
    });
  } catch (error) {
    stopBrowserHost();
    return { accepted: false, message: `Could not start automation: ${String(error)}` };
  }
  const active = automationWorker;
  const finish = (code: number) => {
    if (automationWorker !== active) return;
    if (stopTimer) clearTimeout(stopTimer);
    stopTimer = null;
    stopBrowserHost();
    mainWindow?.webContents.send("worker:exit", code);
    automationWorker = null;
    stopping = false;
    if (quitting) app.quit();
  };
  active.on("message", (message: { type?: string; line?: string; code?: number }) => {
    if (automationWorker !== active) return;
    if (message.type === "log" && message.line) mainWindow?.webContents.send("worker:log", message.line);
    if (message.type === "exit") {
      void active.terminate();
      finish(message.code ?? 1);
    }
  });
  active.on("error", (error) => {
    if (automationWorker !== active) return;
    mainWindow?.webContents.send("worker:log", `Automation worker failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
    finish(1);
  });
  active.on("exit", (code) => {
    finish(stopping ? 15 : code || 1);
  });
  return { accepted: true, message: `Starting ${request.siteId}` };
});

function requestWorkerStop(): boolean {
  if (!automationWorker) return false;
  if (stopping) return true;
  stopping = true;
  automationWorker.postMessage({ type: "stop" });
  const active = automationWorker;
  stopTimer = setTimeout(() => {
    if (automationWorker === active) {
      mainWindow?.webContents.send("worker:log", "Shutdown timed out. Native player release could not be confirmed");
      void active.terminate();
    }
  }, stopTimeout);
  return true;
}

ipcMain.handle("site:stop", () => requestWorkerStop());

app.whenReady().then(() => {
  logStartup("Electron ready");
  if (app.isPackaged) registerRendererProtocol();
  return createWindow();
});
app.on("before-quit", event => {
  if (!automationWorker) return;
  event.preventDefault();
  quitting = true;
  requestWorkerStop();
});
app.on("window-all-closed", () => {
  if (automationWorker) {
    quitting = true;
    requestWorkerStop();
    return;
  }
  stopBrowserHost();
  app.quit();
});
