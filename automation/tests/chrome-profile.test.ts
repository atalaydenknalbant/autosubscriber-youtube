import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { chromeLoginArguments, chromeProcessUsesProfile, configuredChromeProfile } from "../chrome-profile.js";
import type { SiteConfig } from "../types.js";

async function fixture(t: { after: (fn: () => Promise<void>) => void }): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "chrome-profile-test-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  for (const name of ["Default", "Profile 1"]) {
    await mkdir(join(root, name));
    await writeFile(join(root, name, "Preferences"), JSON.stringify({ account_info: [] }));
  }
  await writeFile(join(root, "Local State"), JSON.stringify({ profile: { info_cache: {
    Default: { user_name: "first@example.com" },
    "Profile 1": { user_name: "second@example.com" },
  } } }));
  return root;
}

function config(directory: string, profile = "Default"): SiteConfig {
  return { chromeUserdataDirectory: directory, chromeProfileName: profile } as SiteConfig;
}

test("the configured profile is preserved instead of selecting the first available account", async (t) => {
  const root = await fixture(t);
  const profile = await configuredChromeProfile(config(root, "Profile 1"));
  assert.equal(profile.userDataDirectory, resolve(root));
  assert.equal(profile.profileDirectory, join(root, "Profile 1"));
  assert.deepEqual(profile.recordedEmails, ["second@example.com"]);
});

test("a full profile folder is interpreted without creating a nested Default folder", async (t) => {
  const root = await fixture(t);
  const profile = await configuredChromeProfile(config(join(root, "Default")));
  assert.equal(profile.userDataDirectory, resolve(root));
  assert.equal(profile.profileDirectory, join(root, "Default"));
});

test("missing profiles fail explicitly instead of creating a signed out replacement", async (t) => {
  const root = await fixture(t);
  await assert.rejects(configuredChromeProfile(config(root, "Profile 9")), /No empty replacement profile was created/);
  await assert.rejects(configuredChromeProfile(config(join(root, "Default"), "Profile 1")), /differs from chrome_profile_name/);
  await assert.rejects(configuredChromeProfile(config(root, "../Default")), /profile folder name/);
});

test("normal Chrome authentication uses the same root and profile with no automation or embedding flags", async (t) => {
  const root = await fixture(t);
  const profile = await configuredChromeProfile(config(root));
  const args = chromeLoginArguments(profile, "https://www.collabpals.com/community/watch");
  assert.deepEqual(args, [
    `--user-data-dir=${root}`,
    "--profile-directory=Default",
    "--new-window",
    "--disable-background-mode",
    "https://www.collabpals.com/community/watch",
  ]);
  assert.ok(args.every((arg) => !/automation|debugging|headless|app-token|user-agent|ignore-certificate|disable-security/i.test(arg)));
});

test("profile busy checks distinguish quoted custom paths from the regular Chrome profile", () => {
  const root = resolve("Chrome Profile With Spaces");
  const regular = resolve("Regular Chrome Profile");
  assert.equal(chromeProcessUsesProfile(`chrome.exe --user-data-dir="${root}" --profile-directory=Default`, root, regular), true);
  assert.equal(chromeProcessUsesProfile("chrome.exe", root, regular), false);
  assert.equal(chromeProcessUsesProfile("chrome.exe", regular, regular), true);
  assert.equal(chromeProcessUsesProfile(`chrome.exe --user-data-dir="${regular}"`, root, regular), false);
});
