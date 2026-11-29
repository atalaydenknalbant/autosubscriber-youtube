import { Worker } from "node:worker_threads";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";

const target = Number(process.argv[2] ?? 5);
if (!Number.isInteger(target) || target < 1 || target > 10) throw new Error("Choose 1 to 10 completed views");
const output = resolve("output/slider-benchmark");
await mkdir(output, { recursive: true });
const lines = [];
let completed = 0, code = null, reason = "worker exit", stopRequested = false;
const worker = new Worker(resolve("electron-dist/automation-worker.cjs"), {
  workerData: { siteId: "netvisiteurs", headless: false, debugScreenshots: true,
    embedToken: "netvisiteurs-live-worker-test", configPath: resolve("release/config.ini"), runtimeRoot: resolve("release") },
  env: { ...process.env, AUTOSUBSCRIBER_ASSET_ROOT: resolve("static") },
});
let stopTimer;
function stop(why) {
  if (stopRequested) return;
  stopRequested = true; reason = why;
  worker.postMessage({ type: "stop" });
  stopTimer = setTimeout(() => void worker.terminate(), 15000);
}
const timeout = setTimeout(() => stop("10 minute test limit reached"), 600000);
process.once("SIGINT", () => stop("operator stopped test"));
try {
  await new Promise((resolveDone, reject) => {
    worker.on("message", message => {
      if (message.type === "log") {
        lines.push(message.line); console.log(message.line);
        const count = message.line.match(/Native task confirmations: (\d+)/);
        if (count) { completed = Number(count[1]); if (completed >= target) stop("requested view count reached"); }
      }
      if (message.type === "exit") { code = message.code; resolveDone(); }
    });
    worker.once("error", reject);
    worker.once("exit", () => resolveDone());
  });
} finally {
  clearTimeout(timeout); clearTimeout(stopTimer);
  await worker.terminate();
  const report = { target, completed, workerExitCode: code, reason,
    execution: "Compiled Electron automation worker with production ChromeDriver settings and embedded browser launch flags", lines };
  const file = join(output, `netvisiteurs-worker-${Date.now()}.json`);
  await writeFile(file, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ report: file, target, completed, workerExitCode: code, reason }));
  if (completed < target) process.exitCode = 1;
}
