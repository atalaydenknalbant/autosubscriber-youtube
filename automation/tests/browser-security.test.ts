import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import chrome from "selenium-webdriver/chrome.js";
import type { WebDriver } from "selenium-webdriver";
import { configureProtectedBrowser, enforceProtectedDownloads, protectedBrowserPreferences } from "../browser-security.js";
import { removeStaleDevToolsPort } from "../chrome-startup.js";
import type { AutomationContext } from "../types.js";

test("protected Chrome keeps native security checks and excludes ChromeDriver's disabling switches", () => {
  const options = new chrome.Options();
  configureProtectedBrowser(options);
  assert.equal(options.get("acceptInsecureCerts"), false);
  const value = options.get("goog:chromeOptions") as { args: string[]; excludeSwitches: string[]; prefs: Record<string, unknown> };
  assert.ok(value.args.includes("--site-per-process"));
  assert.ok(!value.args.some(arg => /ignore-certificate-errors|no-sandbox|disable-web-security|disable-site-isolation|disable-client-side-phishing-detection|user-data-dir/.test(arg)));
  for (const flag of ["disable-popup-blocking", "disable-background-networking", "disable-client-side-phishing-detection", "safebrowsing-disable-auto-update"]) {
    assert.ok(value.excludeSwitches.includes(flag), flag);
  }
  assert.equal(value.prefs["safebrowsing.enabled"], true);
  assert.equal(value.prefs["safebrowsing.enhanced"], false);
  assert.equal(value.prefs.download_restrictions, 3);
  assert.equal(value.prefs.https_only_mode_enabled, true);
  for (const permission of ["popups", "automatic_downloads", "notifications", "geolocation", "media_stream_camera", "media_stream_mic", "clipboard"]) {
    assert.equal(protectedBrowserPreferences[`profile.default_content_setting_values.${permission}`], 2);
  }
});

test("downloads are denied at browser scope and inability to enforce the block is fatal", async () => {
  const calls: unknown[] = [];
  const driver = { sendDevToolsCommand: async (...args: unknown[]) => { calls.push(args); } } as unknown as WebDriver;
  await enforceProtectedDownloads(driver);
  assert.deepEqual(calls, [["Browser.setDownloadBehavior", { behavior: "deny" }],
    ["Network.enable", {}], ["Network.setBlockedURLs", { urls: ["http://*"] }]]);
  await assert.rejects(enforceProtectedDownloads({} as WebDriver), /required download block/);
  await assert.rejects(enforceProtectedDownloads({ sendDevToolsCommand: async () => { throw new Error("Denied"); } } as unknown as WebDriver), /Denied/);
});

test("protected sessions do not use the configured personal Chrome profile or an unsafe launch branch", async () => {
  const source = await readFile(new URL("../driver.ts", import.meta.url), "utf8");
  assert.match(source, /!protectedVisits && Boolean\(savedProfileNames/);
  assert.match(source, /if \(!protectedVisits && !isolatedSites.has\(siteId\)\)/);
  assert.match(source, /if \(!protectedVisits\) await removeStaleDevToolsPort/);
  assert.match(source, /if \(protectedVisits\) \{\s*configureProtectedBrowser\(options\)/);
  assert.match(source, /await enforceProtectedDownloads\(driver\)/);
  assert.match(source, /await driver.quit\(\).catch/);
  assert.match(source, /const protectedVisits = settings.protectedVisits === true \|\| context.options.siteId === "netvisiteurs";/);
});

test("isolated site startup recovery does not read the personal profile directory", async () => {
  for (const siteId of ["ytmonster", "traffup", "netvisiteurs"]) {
    const context = { options: { siteId }, get config() { throw new Error("Personal profile accessed"); } } as unknown as AutomationContext;
    assert.equal(await removeStaleDevToolsPort(context), 0);
  }
});
