// Retired YTMonster RU integration. Reference only; never imported by the app.
// Normal login and playback code recovered from the October 30, 2026 app archive.
// This is the compiled JavaScript snapshot, not the original TypeScript source.
// Verification handlers and model loaders are excluded. The old task reader is not available.
//
// Former Famecup desktop handoff:
//   await shell.openExternal("https://famecup.com/");
//
// async function playbackState(driver2) {
//   return driver2.executeScript(`
//     const video = document.querySelector('video');
//     const player = document.getElementById('movie_player');
//     return {
//       playerState: typeof player?.getPlayerState === 'function' ? player.getPlayerState() : null,
//       paused: video?.paused ?? null,
//       ended: video?.ended ?? null,
//       readyState: video?.readyState ?? null,
//       currentTime: video?.currentTime ?? null,
//     };
//   `).catch(() => null);
// }
//
// function isPlaying(state) {
//   return state?.playerState === 1 || state?.paused === false && state.ended === false && (state.readyState ?? 0) >= 2;
// }
//
// async function waitForPlayback(context, driver2, timeout) {
//   const deadline = Date.now() + timeout;
//   do {
//     if (isPlaying(await playbackState(driver2))) return true;
//     if (Date.now() >= deadline) return false;
//     await context.sleep(Math.min(500, deadline - Date.now()));
//   } while (true);
// }
//
// async function startEmbeddedYouTube(context, driver2) {
//   const frame = await firstDisplayed(await driver2.findElements(import_selenium_webdriver23.By.id("video-start")));
//   if (!frame) return false;
//   await driver2.switchTo().frame(frame);
//   if (await waitForPlayback(context, driver2, 2e3)) return true;
//   if ((await playbackState(driver2))?.playerState === 3 && await waitForPlayback(context, driver2, 12e3)) return true;
//   const targets = await driver2.findElements(import_selenium_webdriver23.By.css(
//     ".ytmCueOverlayPlayButton, .ytp-cued-thumbnail-overlay, .ytp-large-play-button, .ytp-play-button"
//   ));
//   for (const target of targets) {
//     if (!await target.isDisplayed().catch(() => false)) continue;
//     if (await waitForPlayback(context, driver2, 500)) return true;
//     const state2 = await playbackState(driver2);
//     if (state2?.playerState === 3) {
//       if (await waitForPlayback(context, driver2, 12e3)) return true;
//       continue;
//     }
//     const isToggle = (await target.getAttribute("class").catch(() => ""))?.includes("ytp-play-button");
//     if (isToggle && state2?.paused !== true && state2?.playerState !== 2) continue;
//     try {
//       await target.click();
//     } catch {
//       if (await waitForPlayback(context, driver2, 2e3)) return true;
//       continue;
//     }
//     if (await waitForPlayback(context, driver2, 12e3)) return true;
//   }
//   if (await waitForPlayback(context, driver2, 1e3)) return true;
//   await driver2.executeScript(`
//     const player = document.getElementById('movie_player');
//     if (player?.getPlayerState?.() !== 1) player?.playVideo?.();
//   `).catch(() => void 0);
//   if (await waitForPlayback(context, driver2, 8e3)) return true;
//   await driver2.executeScript(`
//     const video = document.querySelector('video');
//     if (video?.paused && !video.ended) {
//       video.muted = true;
//       video.play().catch(() => {});
//     }
//   `).catch(() => void 0);
//   if (await waitForPlayback(context, driver2, 8e3)) return true;
//   const state = await playbackState(driver2);
//   context.log(
//     `[YTMonsterRU][Watch] YouTube playback remained stopped | player=${state?.playerState ?? "unknown"} | paused=${state?.paused ?? "unknown"} | ready=${state?.readyState ?? "unknown"} | time=${state?.currentTime ?? "unknown"}`,
//     "warn"
//   );
//   return false;
// }
//
// async function runYtMonsterRu(context) {
//   const driver2 = await createDriver(context, { autoplay: true });
//   try {
//     await driver2.get("https://ytmonster.ru/");
//     await context.sleep(2500);
//     const loginNav = await firstDisplayed(await driver2.findElements(import_selenium_webdriver23.By.css("#nav > li:nth-child(2) > a")));
//     if (loginNav) {
//       await clickElement(driver2, loginNav);
//       await context.sleep(2e3);
//       const passwordLogin = await firstDisplayed(await driver2.findElements(import_selenium_webdriver23.By.css(".auth-with-password")));
//       if (passwordLogin) await clickElement(driver2, passwordLogin);
//       await context.sleep(1500);
//       const inputs = await driver2.findElements(import_selenium_webdriver23.By.className("auth-input"));
//       if (inputs.length >= 2) {
//         await inputs[0].sendKeys(context.config.ytmonsterruEmail);
//         await inputs[1].sendKeys(context.config.ytmonsterruPassword);
//         const submit = await firstDisplayed(await driver2.findElements(import_selenium_webdriver23.By.className("auth-button")));
//         if (submit) await clickElement(driver2, submit);
//       }
//     }
//     context.log("[YTMonsterRU] Logged in or existing session restored");
//     const mainHandle = await driver2.getWindowHandle();
//     let watched = 0;
//     while (!context.signal.aborted) {
//       await closeChildWindows(driver2, mainHandle);
//       const taskLink = await firstDisplayed(await driver2.findElements(import_selenium_webdriver23.By.css("a[href='/task/youtube/']")));
//       if (!taskLink) throw new Error("YTMonster RU YouTube task link is unavailable");
//       const before = new Set(await driver2.getAllWindowHandles());
//       await clickElement(driver2, taskLink);
//       const target = await waitForNewWindow(driver2, before, 15e3);
//       if (!target) {
//         context.log("[YTMonsterRU][Watch] Task window did not open", "warn");
//         continue;
//       }
//       await driver2.switchTo().window(target);
//       const task = await waitForYtMonsterRuTask(context, driver2);
//       if (task.kind === "empty") {
//         context.log("[YTMonsterRU][Watch] No YouTube videos left");
//         return;
//       }
//       if (task.kind !== "video") {
//         const errorButton = await firstDisplayed(
//           await driver2.findElements(import_selenium_webdriver23.By.css("body > div.top > div.buttError > input[type=submit]"))
//         );
//         if (errorButton) await clickElement(driver2, errorButton);
//         continue;
//       }
//       const timer = task.seconds;
//       if (!await startEmbeddedYouTube(context, driver2)) {
//         await driver2.switchTo().defaultContent();
//         const errorButton = await firstDisplayed(
//           await driver2.findElements(import_selenium_webdriver23.By.css("body > div.top > div.buttError > input[type=submit]"))
//         );
//         if (errorButton) await clickElement(driver2, errorButton);
//         context.log(`[YTMonsterRU][Watch] Video did not start for ${timer} second task`, "warn");
//         continue;
//       }
//       context.log(`[YTMonsterRU][Watch] Playback confirmed. Waiting ${timer + 3} seconds`);
//       await context.sleep((timer + 3) * 1e3);
//       await driver2.switchTo().defaultContent();
//       const claim = await firstDisplayed(
//         await driver2.findElements(import_selenium_webdriver23.By.css("body > div.top > div.butt > input[type=submit]"))
//       );
//       if (claim) await clickElement(driver2, claim);
//       watched += 1;
//       context.log(`[YTMonsterRU][Watch] Total watched videos: ${watched}`);
//     }
//   } finally {
//     await driver2.quit().catch(() => void 0);
//     context.setDriver(null);
//   }
// }
