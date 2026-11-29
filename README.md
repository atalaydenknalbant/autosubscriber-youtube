# Autosubscriber App

![Made with JavaScript](https://img.shields.io/badge/Made%20with-JavaScript-F7DF1E)
![App version 4.0.0](https://img.shields.io/badge/App%20version-4.0.0-007ACC)

<img src="static/branding/autosubscriber-logo.png" width="120" alt="Autosubscriber App logo">

Autosubscriber is a JavaScript desktop app for Windows built with Electron, Svelte 5, and Selenium WebDriver. The app source is written primarily in TypeScript and compiled to JavaScript.

## Architecture

The interface uses Electron and Svelte 5. Browser automation runs in an internal Node worker thread so Chrome activity cannot block the interface thread. The worker code is stored inside the application archive and is not distributed as a separate executable.

Selenium controls Google Chrome. No separate worker executable or language runtime is required to use the portable build.

Vision models load only when a site needs them. The 1st use can take longer because the required model is downloaded into `automation-cache/transformers` beside the portable application data. Later runs reuse that cache.

Electron Builder produces 1 portable Windows executable. The application archive contains the interface, automation modules, Selenium Manager, Transformers.js, OpenCV.js, and required runtime libraries. It extracts internal runtime files into a temporary folder while running, but users publish, download, and launch only 1 `.exe` file.

## Supported Websites

| Website | Setup notes |
| --- | --- |
| Traffup | Traffup account |
| YTMonster (ytmonster.com) | YTMonster account |
| YTBPals | YTBPals account and configured YouTube profile |
| Like4Like | Like4Like account and configured YouTube profile |
| CollabPals | Signed in Chrome profile for Google sign in |
| Swapcool | Swapcool account and configured Chrome profile |
| AnyWeblink AutoSurf | AutoSurf account and configured Chrome profile |
| Netvisiteurs | Netvisiteurs account, isolated Chrome profile |
| Viewtrader | Viewtrader account and local extension package |

YouLikeHits and YTMonster RU (Famecup) are no longer supported. YTMonster on ytmonster.com is a separate integration and remains available. Only use automation where the provider permits it.

## Development

Use Windows, Google Chrome, and Node.js 24 or later with npm. For portable builds, the Windows .NET Framework C# compiler is also required.

```powershell
npm ci
npm run build
npm run desktop:dev
```

The native application reads and writes `config.ini` beside the executable. During development, it uses the project root. Start with `config.default.ini` or create the config in the app. Keep your real `config.ini` private. It is ignored by Git and is not included in the portable build.

## CollabPals

CollabPals uses Chrome's persistent profile from `chrome_userdata_directory` and `chrome_profile_name`. Its Google account is the existing `youtube_email` value in `config.ini`. The runner selects that account in Google's chooser and reuses the saved Google session to log in to CollabPals. There is no hardcoded email or Google password in the app. The activity log shows the exact config file and profile path. Missing profiles fail instead of silently creating an empty profile. Close other Chrome instances using that same profile before starting.

If Google rejects automation or requests credentials, the app closes Selenium and opens normal installed Chrome with the exact same user data directory and profile. Complete CollabPals sign in there, then close that Chrome window. The app resumes automatically with the saved session. This setup window is intentionally outside the embedded browser. No passwords, cookies, or account data are copied from another profile, and Google's security checks are not hidden or disabled. Headless runs ask you to disable Headless for setup instead of opening a surprise window.

Since Chrome 136, Selenium cannot control Chrome's default user data directory. Use an existing automation profile signed in to Google, not the default `Google/Chrome/User Data` directory. A Google account signed in to a different directory does not sign in the configured profile.

Only Community Watch is automated. The runner reads the assigned duration, keeps YouTube selected for that duration plus 1.5 seconds, returns to CollabPals, and waits for its earned credit confirmation before closing the video and choosing Next Video. An incomplete timer resumes the same video. An unconfirmed reward stops with a diagnostic instead of falsely reporting success. Likes, subscriptions, campaigns, and the optional CollabPals extension are not automated.

The Daily Goal Achieved screen is checked before starting videos, after viewing, and while advancing to the next task. Reaching the daily cap ends the run successfully instead of timing out. The log includes the next session countdown and local reset time displayed by CollabPals. No new campaign is started and the app does not remain open waiting for the daily reset.

## Swapcool

Swapcool reuses the configured Chrome profile and signs in with `swapcool_email` and `swapcool_password` from `config.ini`. Its viewing categories are discovered from the site's menu: YouTube, Instagram, TikTok, X, Reddit, Facebook, and Pinterest views, and YouTube, Instagram, TikTok, X, Facebook, Twitch, and Kick live viewers. Only these 14 viewing categories are allowed. Likes, follows, subscriptions, comments, shares, saves, reactions, reports, and campaign purchases are not submitted.

Regular views use the wait returned by Swapcool's existing countdown function, plus 1.5 seconds. Live tasks first complete that opening wait, start the site's live session, and stay open for its assigned duration, typically 300 seconds. Swapcool's own page handles the minute credit requests. The finish control is used only after the full live duration has elapsed and its timer reaches 00:00. The worker does not shorten timers or send its own credit requests.

Credit collection is confirmed from the exact points balance and completion or queue advancement. Missing windows and unavailable tasks use the site's Skip dialog. The explicit No profiles available message ends a category normally; blank, loading, or unreadable queues are not called exhausted. Debug screenshots capture failed tasks when enabled. Some providers require their own saved sessions; provider credentials and verification are not automated.

## AnyWeblink AutoSurf

AnyWeblink uses its separate AutoSurf account, not the manual exchange account. The login fields are `anyweblink_email` and `anyweblink_password` in the local `config.ini`; the normal configured Chrome profile is reused. The native AutoSurf viewer at `https://anyweblink.com/autosurf/surf.php` starts automatically. It is opened in the existing embedded window instead of clicking the dashboard link, which opens a separate tab.

The application monitors the site's visible countdown, current site ID, and credits balance. When the native viewer displays its "Can you see this page?" check, it clicks the visible YES control only when the matching instruction is present on AnyWeblink's own page or its own embedded frame. It waits for the actual countdown before reporting that viewing has started. Replaced controls are inspected again, and each appearance is clicked at most once before the existing stall recovery applies. Advertised websites and external frames cannot supply this confirmation. AutoSurf itself selects websites, manages viewing times, collects credits, and advances to the next website. No custom timer, credit request, manual Skip, Report, Block, purchase, website submission, filter change, or daily chest action is added. Chrome uses eager page loading and unthrottled background timers so a slow advertised website does not block startup or pause the native countdown.

Stop closes the browser through the existing worker cancellation path. A signed out AutoSurf session is restored using the supplied local login. Only an explicit no sites message without an active site ends the queue normally. Loading or unreadable pages are not called exhausted. If the native viewer stops progressing for 120 seconds, its page can be reloaded at most 2 consecutive times without claiming or skipping the unfinished task. Persistent stalls end with a warning and optional debug screenshot. Increasing credit balances are reported as observed balance changes, not fabricated per website receipts.

## Netvisiteurs

Netvisiteurs uses `netvisiteurs_email` and `netvisiteurs_password` from the local config. The adapter opens the requested manual viewer at `https://www.netvisiteurs.com/member/visio-clic-manual.php`, not the automatic Credits viewer. It waits for the native countdown to reach 0 before inspecting `#captcha`. Manual rewards are recorded by Netvisiteurs as Clicks, separate from automatic Credits.

The local Captcha Recognizer ONNX model detects both the movable piece and the gap from the visible puzzle screenshot. The app converts the resulting image displacement into the observed slider handle travel, respecting screenshot scaling. It checks the current image again before moving the pointer. It does not read hidden answer fields, call verification endpoints, modify timers, or issue credit requests. Predictions below 0.80 confidence, ambiguous gaps, and changed images do not trigger a drag. A submitted image is not dragged again until it changes. Repeated unsuccessful evaluations stop after 3 attempts with an explicit error, not a false empty queue.

The model is pinned to revision `1bbabc16352e7c16da64de58fd5b52e8889fb6c7` of `chenwei-zhao/captcha-recognizer`. Its 40.5 MB download is verified by SHA256, cached in `automation-cache/slider`, and loaded only when a slider appears. Inference uses 2 CPU threads through ONNX Runtime in JavaScript without uploading images. Its MIT license is included in `static/licenses/captcha-recognizer.txt`.

The browser uses an isolated profile, native Safe Browsing and certificate checks, download blocking, and restricted sensitive permissions. It does not expose the configured personal Chrome profile to viewed sites. HTTP content is blocked. Report, purchase, and advertisement controls are never clicked. The provider owns task selection, viewing time, rewards, and advancement.

Validation on 2026/10/24 compared 2 local ONNX models and 4 grayscale or edge matching configurations on 4 screenshot captures. Captcha Recognizer took approximately 130 to 148 ms per inference in that run. The captures are not a statistically representative accuracy benchmark. Its model generated drag was accepted in 1 approved Chrome test: the site displayed `+0.8 click`, and the dashboard Clicks balance increased from 0.80 to 1.60. The test used the connected Chrome browser, not the packaged Electron executable. The report and reproducible benchmark script are `output/slider-benchmark/results.json` and `scripts/benchmark-netvisiteurs-slider.ts`. Enable Debug screenshots to retain puzzle images, predictions, and acceptance or rejection details from application runs.

## Viewtrader

Set `viewtrader_username` to the account username shown by Viewtrader and set `viewtrader_password` in the local `config.ini`. These values are not included in the portable executable. Viewtrader uses its own persistent Chrome profile under `browser_profiles/viewtrader` beside the application's data, keeping its extension and account connection separate from other site sessions.

Extension packages are not distributed in this source repository. For local Viewtrader builds, prepare the pinned official Viewtrader 3.0.3 CRX with `npm run extension:viewtrader -- <path-to-crx>`. If using the optional blocker, prepare the pinned official uBlock Origin Lite 2026.1021.1354 CRX with `npm run extension:ublock -- <path-to-crx>`; otherwise set `viewtrader_adblock=false` in your local config. The commands prepare build assets under `extensions`. Keep these local and review the extension licenses before distributing any build that includes them.

Before Chrome starts, the app validates and prepares a persistent copy under `automation-cache/extensions/viewtrader/3.0.3`. Chrome therefore does not depend on the portable executable's temporary extraction directory surviving between launches. Corrupt cached files are replaced from the validated bundled copy before launching the browser.

When enabled and supplied, uBlock Origin Lite loads only in the dedicated Viewtrader profile. Other site profiles and personal Chrome are unaffected. Setting `viewtrader_adblock=false` removes the blocker from this profile on the next start.

If the native Ad playing state remains unchanged for 120 seconds, the app captures a diagnostic and reloads the same player. Ads are no longer exempt from recovery. This uses the same bounded consecutive recovery budget as other stalls and never converts ad time, skipped ads or reloads into completed visits. Blocking effectiveness can change as YouTube changes; this is why the bounded recovery remains in place.

The adapter signs in through the website, connects the extension through its native account confirmation, and selects Watch from the extension's menu on YouTube. It does not open the toolbar popup HTML as a tab, which the extension does not support as a trusted popup context. Only viewing is started. Likes, subscriptions, comments, channel linking, video imports, purchases, and campaign creation are not automated.

The official extension handles playback, watch timers, verification, credits, and the next video. The app records a completed view only from the visible `View validated` receipt. Repeated receipt countdowns are not counted again. Skipped or rejected tasks remain uncompleted. The native empty queue retry continues normally, and the app can use YouTube's visible Skip ad control when an ad is playing. No counter, heartbeat, payment response, or extension code is modified. Unchanging native counters receive bounded page reload recovery; genuine progress restores the recovery budget. Stop closes only this managed browser session.

Debug screenshots capture the initial player, the 1st validated view, and failures or stalled states. The extension's publisher notice is retained in `extensions/NOTICE.txt`; no redistribution license was supplied with the CRX. Updating the bundled extension requires importing an official CRX with `npm run extension:viewtrader -- <path-to-crx>`, reviewing the changes, and updating the version and integrity pins in `automation/viewtrader-extension.ts`.

Visible YouTube playback errors trigger 1 refresh per continuous failure, after checking that the video is not advancing. Recovered playback resets that refresh allowance, so a later interruption of the same video gets a new refresh rather than an automatic Skip. Advancing media prevents refresh or Skip even when old error text remains visible. If the current failure persists after refresh with no playback progress, the app uses the extension's native Skip button and waits for the next video, resumed native timer progress on the same video, or an explicit empty queue. After a submitted Skip, resumed viewing requires 2 counter increases with no visible player error; a duration change or Watching label alone is insufficient. The app checks the current video again before acting. Skipped tasks and stale receipts during recovery are not counted as completed. The initial YouTube error refresh is silent and does not capture a diagnostic screenshot, even when debug screenshots are enabled. Native Skip requests are ordinary informational logs. Other diagnostics remain available.

An individual `ScriptTimeoutError` during player state reads no longer ends the run immediately. The app reactivates its existing Chrome tab and retries the read. If Chrome remains unreadable, it verifies that the tab is still on YouTube, stops the stalled load, refreshes that same player once, and reads again. Recovery allows 3 consecutive read attempts; a successful read restores the allowance. It never treats a timeout as completed viewing or an empty queue, and it never presses Skip as part of read recovery. Stop remains interruptible between commands. The headless startup flags and browser security settings are unchanged. `scripts/check-viewtrader-headless.ts` checks lifecycle suspension behavior and an actual browser evaluation timeout in anonymous headless Chrome, without opening advertised sites; that controlled test does not establish the original long run's renderer failure cause.

Viewtrader prefers 144p through YouTube's native Quality menu and uses 240p when 144p is unavailable. It checks quietly for 144p while using the fallback, then stops checking for that video after confirming 144p. It does not toggle playback or write quality changes to the activity log. The app retains only the current player tab in its dedicated Viewtrader browser and periodically closes unused managed tabs.

The shared JavaScript quality selector and Viewtrader use `automation/youtube-quality.ts`. Settings and Quality choices are queried fresh and activated in the same DOM turn, avoiding stale menu references while YouTube replaces its menus. Success requires the native selected option or the reopened Quality label to confirm the requested value; Auto decoding at 144p is not a manual 144p selection. A click that is ignored does not return success. Exact 144p or 240p requests in the YTMonster and Traffup flows keep their existing heights, iframe context, viewing duration, and failure behavior. Quality work is bounded and cancellation aware. No private YouTube quality API, playback toggle, or view counter changes are used. `scripts/check-viewtrader-quality.ts` tests shared or Viewtrader selection, reopened menu confirmation, decoded dimensions, and continuing playback across supplied video IDs; `--expect-unavailable` covers clips without the requested option and `--start-height 360 --height 144` tests an actual reduction from a higher stream.

An actual `tab crashed` renderer fault has its own recovery, limited to 2 occurrences per run. The app tries the same tab's reload first. If ChromeDriver still reports the dead renderer, browser level BiDi creates a replacement tab referenced to the original browser window and closes only the dead context. Chrome's session, profile, extension installation, and viewport are retained. The official extension handles release of the interrupted task when the old tab is removed; the app reconnects its native Watch mode without counting the interrupted visit as completed. Confirmed view totals and receipt deduplication survive recovery. Ordinary playback interruptions do not consume this crash limit. This is recovery from crashes, not a guarantee against native Chrome faults. `scripts/check-viewtrader-crash.ts` verifies a forced renderer crash in anonymous Chrome, while `scripts/test-viewtrader-resources.ts` checks native viewing after a controlled crash and records the test dump filenames separately in `output/viewtrader/resources-live.json`.

Stop and application exit now request the extension's native Stop earning action before Chrome closes. A fresh native menu must report that the tab is no longer running; hiding the panel alone is not confirmation. Native cleanup has a 12 second deadline, and the desktop worker has a 30 second shutdown budget. Failed cleanup is logged without claiming that a server lease was released. An existing server lease from an interrupted older build may still need to expire. The app does not override player limits or stop sessions on other devices. `scripts/test-viewtrader-stop.mjs` checks 2 real worker start and Stop cycles, including an immediate restart.

Update the blocker separately with `npm run extension:ublock -- <official-crx>`, review the release and refresh the pins in `automation/adblock-extension.ts`, then rebuild. Filters are bundled with this version rather than downloaded through an unverified updater. `scripts/check-viewtrader-adblock.ts` checks blocking, normal content loading, opt out, and compatibility with Viewtrader in isolated Chrome against a controlled local fixture.

## Checks

```powershell
npm run check
npm run check:automation
npm run test:automation
npm run build
npm run desktop:code
npm run desktop:build
```

`npm run desktop:build` creates `release/AutosubscriberApp-4.0.0-portable.exe`. No separate worker executable is needed. Tests for extension bundles are skipped only when the corresponding local package has not been supplied.
