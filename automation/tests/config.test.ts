import assert from "node:assert/strict";
import test from "node:test";
import { parseIni } from "../config.js";
import { parseWorkerOptions } from "../worker.js";
import { sites } from "../../src/lib/sites.js";
import { defaultConfig, parseConfig } from "../../src/lib/config.js";

test("parseIni reads only USERINFO values and preserves equals signs", () => {
  const values = parseIni(`
[OTHER]
ignored=yes
[USERINFO]
viewtrader_username=viewer
github_token=abc=123
`);
  assert.deepEqual(values, {
    viewtrader_username: "viewer",
    github_token: "abc=123",
  });
});

test("retired providers are absent from the menu and config and cannot be started", () => {
  const values = parseConfig(defaultConfig);
  for (const id of ["tenkhits", "kingdomlikes", "ytmonsterru", "famecup", "youlikehits"]) {
    assert.ok(!sites.some(site => (site.id as string) === id));
    assert.ok(!(`${id}_email` in values));
    assert.ok(!(`${id}_username` in values));
    assert.ok(!(`${id}_password` in values));
    assert.throws(() => parseWorkerOptions(["--site", id, "--config", "config.ini", "--runtime-root", "App"]), /recognized/);
  }
  assert.ok(sites.some(site => site.id === "ytmonster"));
  assert.equal(parseWorkerOptions(["--site", "ytmonster", "--config", "config.ini", "--runtime-root", "App"]).siteId, "ytmonster");
});

test("parseWorkerOptions reads the desktop worker contract", () => {
  const options = parseWorkerOptions([
    "--site",
    "traffup",
    "--headless",
    "true",
    "--debug-screenshots",
    "false",
    "--config",
    "C:\\App\\config.ini",
    "--runtime-root",
    "C:\\App",
    "--check",
  ]);
  assert.equal(options.siteId, "traffup");
  assert.equal(options.headless, true);
  assert.equal(options.debugScreenshots, false);
  assert.equal(options.checkOnly, true);
});
