import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import test from "node:test";
import { Capabilities, type WebDriver } from "selenium-webdriver";
import { disableAdblockExtension, installAdblockExtension, UBLOCK_EXTENSION_ID, UBLOCK_EXTENSION_VERSION,
  validateAdblockExtension, viewtraderAdblockEnabled } from "../adblock-extension.js";
import { loadConfig } from "../config.js";
import type { AutomationContext } from "../types.js";

const missingBundle = existsSync(resolve("extensions/ublock-origin-lite-integrity.json")) ? false : "Local uBlock Origin Lite bundle not supplied";

test("ad blocking is enabled by default only for Viewtrader and can be disabled", () => {
  assert.equal(viewtraderAdblockEnabled("viewtrader", { viewtraderAdblock: true }), true);
  assert.equal(viewtraderAdblockEnabled("viewtrader", {} as never), true);
  assert.equal(viewtraderAdblockEnabled("viewtrader", { viewtraderAdblock: false }), false);
  for (const site of ["anyweblink", "netvisiteurs", "ytmonster", "traffup", "collabpals"] as const) {
    assert.equal(viewtraderAdblockEnabled(site, { viewtraderAdblock: true }), false);
  }
});

test("older configs enable the blocker while explicit opt out values are honored", async () => {
  const directory = await mkdtemp(join(tmpdir(), "adblock-config-test-"));
  try {
    const path = join(directory, "config.ini");
    for (const value of ["", "true", "FALSE", "0", "off", "no"]) {
      await writeFile(path, `[USERINFO]\n${value ? `viewtrader_adblock=${value}\n` : ""}`);
      assert.equal((await loadConfig(path)).viewtraderAdblock, value === "" || value === "true");
    }
  } finally {
    assert.equal(dirname(directory), resolve(tmpdir()));
    assert.ok(basename(directory).startsWith("adblock-config-test-"));
    await rm(directory, { recursive: true, force: true });
  }
});

test("the official MV3 blocker, original CRX, license, and unpacked assets validate", { skip: missingBundle }, async () => {
  const bundle = await validateAdblockExtension(resolve("extensions"));
  assert.equal(bundle.id, UBLOCK_EXTENSION_ID);
  assert.equal(bundle.version, UBLOCK_EXTENSION_VERSION);
  assert.equal(bundle.license, "ublock-origin-lite-LICENSE.txt");
  const manifest = JSON.parse(await readFile(join(bundle.directory, "manifest.json"), "utf8"));
  assert.equal(manifest.manifest_version, 3);
  assert.ok(manifest.permissions.includes("declarativeNetRequest"));
});

function fakeBrowser(response: object) {
  const sent: Array<{ method: string; params: object }> = [];
  const driver = { getCapabilities: async () => new Capabilities().set("webSocketUrl", "ws://127.0.0.1/test"),
    getBidi: async () => ({ send: async (command: { method: string; params: object }) => { sent.push(command); return response; } }),
  } as unknown as WebDriver;
  const logs: string[] = [];
  const context = { signal: new AbortController().signal, log: (line: string) => { logs.push(line); } } as unknown as AutomationContext;
  return { driver, context, sent, logs };
}

test("installation uses the verified package and the official extension ID", { skip: missingBundle }, async () => {
  const bundle = await validateAdblockExtension(resolve("extensions"));
  const f = fakeBrowser({ type: "success", result: { extension: UBLOCK_EXTENSION_ID } });
  await installAdblockExtension(f.context, f.driver, bundle);
  assert.deepEqual(f.sent, [{ method: "webExtension.install", params: { extensionData: { type: "path", path: bundle.directory } } }]);
  const wrong = fakeBrowser({ type: "success", result: { extension: "wrong" } });
  await assert.rejects(installAdblockExtension(wrong.context, wrong.driver, bundle), /unexpected ID/);
});

test("opt out removes only uBlock Lite and tolerates an already absent blocker", async () => {
  const f = fakeBrowser({ type: "success", result: {} });
  await disableAdblockExtension(f.context, f.driver);
  assert.deepEqual(f.sent, [{ method: "webExtension.uninstall", params: { extension: UBLOCK_EXTENSION_ID } }]);
  const absent = fakeBrowser({ type: "error", error: "no such web extension", message: "not installed" });
  await disableAdblockExtension(absent.context, absent.driver);
  const broken = fakeBrowser({ type: "error", error: "invalid session id", message: "closed" });
  await assert.rejects(disableAdblockExtension(broken.context, broken.driver), /invalid session/);
});

test("the portable build includes the blocker and its license", async () => {
  const pkg = JSON.parse(await readFile(resolve("package.json"), "utf8"));
  const resources = pkg.build.extraResources.find((item: { from: string }) => item.from === "extensions");
  for (const name of ["ublock-origin-lite/**/*", "ublock-origin-lite.crx", "ublock-origin-lite-integrity.json", "ublock-origin-lite-LICENSE.txt"]) {
    assert.ok(resources.filter.includes(name));
  }
});
