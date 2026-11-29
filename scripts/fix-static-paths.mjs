import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const indexPath = resolve("build", "index.html");
const source = await readFile(indexPath, "utf8");
const fixed = source.replaceAll('"/_app/', '"./_app/');

if (fixed === source || fixed.includes('"/_app/')) {
  throw new Error("The static Electron entry paths were not rewritten correctly");
}

await writeFile(indexPath, fixed, "utf8");
