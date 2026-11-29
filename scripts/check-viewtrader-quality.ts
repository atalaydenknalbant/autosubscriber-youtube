import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Builder, type WebDriver } from "selenium-webdriver";
import chrome from "selenium-webdriver/chrome.js";
import { configureViewtraderExtension } from "../automation/viewtrader-extension.js";
import { installAdblockExtension } from "../automation/adblock-extension.js";
import { setViewtraderQuality } from "../automation/viewtrader-quality.js";
import { selectYouTubeQuality, YOUTUBE_QUALITY_UI, type YouTubeQualityState } from "../automation/youtube-quality.js";
import { lowerYouTubeResolution } from "../automation/youtube.js";
import { sleep } from "../automation/runtime.js";
import { createDriver } from "../automation/driver.js";
import { loadConfig } from "../automation/config.js";
import type { AutomationContext } from "../automation/types.js";

const arg = (name: string) => { const index = process.argv.indexOf(name); return index < 0 ? undefined : process.argv[index + 1]; };
const appProfile = process.argv.includes("--app-profile"), shared = process.argv.includes("--shared") || process.argv.includes("--legacy");
const expectedUnavailable = process.argv.includes("--expect-unavailable");
const height = Number(arg("--height") || (shared ? 144 : 240));
const startHeight = Number(arg("--start-height") || 0);
const videoIds = (arg("--videos") || arg("--video") || "GoVO5TqD4rE").split(",");
if (![144, 240].includes(height) || !videoIds.every(id => /^[\w-]{11}$/.test(id))) throw new Error("Expected 144 or 240 and valid YouTube video IDs");
const options = new chrome.Options();
options.setPageLoadStrategy("none");
configureViewtraderExtension(options);
options.addArguments("--headless=new", "--window-size=1920,1080", "--autoplay-policy=no-user-gesture-required",
  "--mute-audio", "--no-first-run", "--no-default-browser-check");
const controller = new AbortController(), logs: string[] = [], cases: unknown[] = [];
const context = { options: { siteId: "viewtrader", headless: true, debugScreenshots: true, runtimeRoot: resolve("release"), configPath: resolve("release/config.ini") },
  signal: controller.signal, config: appProfile ? await loadConfig(resolve("release/config.ini")) : {}, setDriver: () => undefined,
  log: (line: string) => { logs.push(line); console.log(line); }, sleep: (ms: number) => sleep(controller.signal, ms) } as unknown as AutomationContext;
const driver = appProfile ? await createDriver(context, { autoplay: true }) :
  await new Builder().forBrowser("chrome").setChromeOptions(options).build();
const ui = (videoId: string, action = "read") => driver.executeScript<YouTubeQualityState>(YOUTUBE_QUALITY_UI,
  { videoId, action, height: null, timeOrigin: null });
const media = () => driver.executeScript<{ videoId: string; ad: boolean; width: number; height: number; playing: boolean; time: number }>(`
  const p=document.getElementById('movie_player'),v=p?.querySelector('video');
  return {videoId:new URLSearchParams(location.search).get('v')||'',ad:Boolean(p?.classList.contains('ad-showing')),
    width:v?.videoWidth||0,height:v?.videoHeight||0,playing:Boolean(v && !v.paused && !v.ended && v.readyState>=2),time:v?.currentTime||0};
`);
const directory = resolve("output/viewtrader"), mode = shared ? "shared" : "viewtrader";
try {
  await driver.manage().setTimeouts({ implicit: 0, pageLoad: 15_000, script: 10_000 });
  if (!appProfile) await installAdblockExtension(context, driver);
  for (const videoId of videoIds) {
    await driver.get(`https://www.youtube.com/watch?v=${videoId}&hl=en`);
    await driver.wait(async () => { const value=await media(); return value.videoId===videoId && value.playing && !value.ad; }, 20_000);
    if (startHeight) {
      const start = await selectYouTubeQuality(driver, { height: startHeight, videoId, signal: controller.signal, sleep: context.sleep });
      if (start.height === null) console.log(JSON.stringify({ videoId, start }));
      assert.equal(start.height, startHeight);
      await driver.wait(async () => {
        const value = await media();
        return value.playing && Math.min(value.width, value.height) >= startHeight;
      }, 10_000);
    }
    const before = await media();
    const selected = shared ? (await lowerYouTubeResolution(driver, height, "traffup", context) ? height : null) :
      await setViewtraderQuality(context, driver, videoId, height);
    let menu = await ui(videoId);
    for (let attempt = 0; attempt < 15; attempt++) {
      if (menu.open && (selected === null ? menu.quality || menu.options.length > 0 : menu.selected === selected)) break;
      await ui(videoId, "open");
      await context.sleep(100);
      menu = await ui(videoId);
    }
    let available: number[] = [];
    if (selected === null) {
      await ui(videoId, "quality");
      for (let attempt = 0; attempt < 15; attempt++) {
        available = (await ui(videoId)).options;
        if (available.length) break;
        await context.sleep(100);
      }
    }
    await ui(videoId, "close");
    let after = await media();
    for (let attempt = 0; selected !== null && attempt < 50; attempt++) {
      if (after.playing && after.width > 0 && after.height > 0 && Math.min(after.width, after.height) <= selected) break;
      await context.sleep(200);
      after = await media();
    }
    const entry = { videoId, target: height, selected, nativeMenuSelected: menu.selected, available, before, after };
    cases.push(entry); console.log(JSON.stringify(entry));
    await mkdir(directory, { recursive: true });
    await writeFile(resolve(directory, `quality-${mode}-${videoId}.png`), Buffer.from(await driver.takeScreenshot(), "base64"));
    if (expectedUnavailable) {
      assert.equal(selected, null);
      assert.ok(available.length > 0 && !available.includes(height));
    } else {
      assert.ok(selected !== null && selected <= height, "Native quality selection did not confirm the target");
      assert.equal(menu.selected, selected, "The reopened native menu disagreed with the reported quality");
      assert.ok(after.playing && after.width > 0 && after.height > 0 && Math.min(after.width, after.height) <= selected,
        "The decoded video did not reach the selected low resolution while playing");
    }
  }
} finally {
  await driver.quit().catch(() => undefined);
  await mkdir(directory, { recursive: true });
  await writeFile(resolve(directory, `quality-${mode}-${height}${expectedUnavailable ? '-unavailable' : ''}${startHeight ? `-from-${startHeight}` : ''}.json`),
    JSON.stringify({ mode, target: height, startHeight, appProfile, expectedUnavailable, cases, logs }, null, 2));
}
