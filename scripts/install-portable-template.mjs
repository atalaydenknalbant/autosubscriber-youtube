import { copyFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = resolve(projectRoot, "electron", "portable-progress.nsi");
const destination = resolve(
  projectRoot,
  "node_modules",
  "app-builder-lib",
  "templates",
  "nsis",
  "portable.nsi",
);

await copyFile(source, destination);
console.log("Installed animated portable extraction template");
