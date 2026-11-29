import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Worker } from "node:worker_threads";

const runs = [];
async function startAndStop() {
  const logs = [];
  const worker = new Worker(resolve("electron-dist/automation-worker.cjs"), {
    workerData: { siteId: "viewtrader", headless: true, debugScreenshots: true,
      configPath: resolve("release/config.ini"), runtimeRoot: resolve("release") },
    env: { ...process.env, AUTOSUBSCRIBER_ASSET_ROOT: resolve("static"), AUTOSUBSCRIBER_EXTENSION_ROOT: resolve("extensions") },
  });
  let stopping = false, selected = false, released = false, stopTimer, killTimer;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    worker.postMessage({ type: "stop" });
    killTimer = setTimeout(() => worker.terminate(), 30_000);
  };
  const limit = setTimeout(stop, 60_000);
  process.once("SIGINT", stop);
  try {
    const code = await new Promise((done, reject) => {
      worker.on("message", message => {
        if (message.type === "log") {
          const line = String(message.line);
          logs.push(line); console.log(line);
          if (line.includes("Native player selected") && !selected) {
            selected = true;
            stopTimer = setTimeout(stop, 1500);
          }
          if (line.includes("Extension confirms this tab is no longer running")) released = true;
        }
        if (message.type === "exit") done(message.code);
      });
      worker.on("error", reject);
      worker.on("exit", done);
    });
    runs.push({ code, selected, released, logs });
    assert.equal(selected, true, "The native extension did not assign a video");
    assert.equal(code, 15, "The worker did not complete an intentional Stop");
    assert.equal(released, true, "The extension did not confirm that this tab stopped");
  } finally {
    clearTimeout(limit); clearTimeout(stopTimer); clearTimeout(killTimer);
    process.removeListener("SIGINT", stop);
    await worker.terminate();
  }
}

try {
  await startAndStop();
  await startAndStop();
  console.log("2 native start and Stop cycles passed, including restart without a player limit error");
} finally {
  await mkdir(resolve("output/viewtrader"), { recursive: true });
  await writeFile(resolve("output/viewtrader/stop-restart.json"), JSON.stringify({ runs }, null, 2));
}
