import { build } from "esbuild";
import { mkdir } from "node:fs/promises";

await mkdir("electron-dist", { recursive: true });

const shared = {
  bundle: true,
  platform: "node",
  target: "node22",
  packages: "external",
  sourcemap: false,
  minify: false,
};

await Promise.all([
  build({ ...shared, entryPoints: ["electron/main.ts"], outfile: "electron-dist/main.cjs", format: "cjs" }),
  build({ ...shared, entryPoints: ["electron/preload.ts"], outfile: "electron-dist/preload.cjs", format: "cjs" }),
  build({
    ...shared,
    entryPoints: ["automation/thread-worker.ts"],
    outfile: "electron-dist/automation-worker.cjs",
    format: "cjs",
  }),
]);
