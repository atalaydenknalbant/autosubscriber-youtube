import { Worker } from "node:worker_threads";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const target = Number(process.argv[2] || 2);
const limitSeconds = Number(process.argv[3] || 300);
if (!Number.isInteger(target) || target < 1 || target > 5) throw new Error("Expected 1 to 5 confirmed views");
if (!Number.isInteger(limitSeconds) || limitSeconds < 20 || limitSeconds > 600) throw new Error("Expected a 20 to 600 second test limit");
const logs = [];
let confirmed = 0, reason = "worker exit", stopping = false, emptyTimer, killTimer, targetTimer;
const worker = new Worker(resolve("electron-dist/automation-worker.cjs"), {
  workerData: { siteId: "viewtrader", headless: !process.argv.includes("--headed"), debugScreenshots: true,
    configPath: resolve("release/config.ini"), runtimeRoot: resolve("release") },
  env: { ...process.env, AUTOSUBSCRIBER_ASSET_ROOT: resolve("static"), AUTOSUBSCRIBER_EXTENSION_ROOT: resolve("extensions") },
});
function stop(why) {
  if (stopping) return;
  stopping = true;
  reason = why;
  worker.postMessage({ type: "stop" });
  killTimer = setTimeout(() => worker.terminate(), 15_000);
}
const timeout = setTimeout(() => stop(`${limitSeconds} second test limit`), limitSeconds * 1000);
process.once("SIGINT", () => stop("interrupted"));
let code = 1;
try {
  code = await new Promise((resolve, reject) => {
    worker.on("message", message => {
      if (message.type === "log") {
        const line = String(message.line);
        logs.push(line); console.log(line);
        const count = line.match(/Confirmed views: (\d+)/);
        if (count) {
          confirmed = Number(count[1]);
          if (emptyTimer) { clearTimeout(emptyTimer); emptyTimer = undefined; }
          if (confirmed >= target && !targetTimer) targetTimer = setTimeout(() => stop("target reached"), 750);
        }
        if (line.includes("No campaigns available right now") && !emptyTimer) {
          emptyTimer = setTimeout(() => stop("native queue remained empty for 20 seconds"), 20_000);
        }
        if (line.includes("Native player selected") && emptyTimer) { clearTimeout(emptyTimer); emptyTimer = undefined; }
      }
      if (message.type === "exit") { resolve(message.code); void worker.terminate(); }
    });
    worker.on("error", reject);
    worker.on("exit", exitCode => resolve(exitCode));
  });
} finally {
  clearTimeout(timeout); clearTimeout(emptyTimer); clearTimeout(killTimer); clearTimeout(targetTimer);
  await worker.terminate();
  const directory = resolve("output/viewtrader");
  await mkdir(directory, { recursive: true });
  const path = resolve(directory, `worker-${Date.now()}.json`);
  await writeFile(path, JSON.stringify({ target, confirmed, code, reason, logs }, null, 2));
  console.log(JSON.stringify({ target, confirmed, code, reason, report: path }));
  if (confirmed < target) process.exitCode = 1;
}
