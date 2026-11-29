import { createServer } from "node:net";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { Builder, type WebDriver } from "selenium-webdriver";
import chrome from "selenium-webdriver/chrome.js";
import { configureProtectedBrowser, enforceProtectedDownloads } from "./browser-security.js";
import { assertChromeProfileAvailable, configuredChromeProfile, installedChromeBinary } from "./chrome-profile.js";
import {
  chromeDriverStartupLog,
  removeStaleDevToolsPort,
  synchronizeChromeDriver,
} from "./chrome-startup.js";
import type { AutomationContext, SiteId } from "./types.js";
import { configureViewtraderExtension, installViewtraderExtension, prepareViewtraderExtension } from "./viewtrader-extension.js";
import { disableAdblockExtension, installAdblockExtension, prepareAdblockExtension, viewtraderAdblockEnabled } from "./adblock-extension.js";

const isolatedSites = new Set(["ytmonster", "traffup", "netvisiteurs", "viewtrader"]);
const savedProfileNames: Partial<Record<SiteId, string>> = {
  collabpals: "CollabPals", swapcool: "Swapcool", anyweblink: "AnyWeblink",
};

export function findLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close((error) => {
        if (error) reject(error);
        else if (!address || typeof address === "string") reject(new Error("No ChromeDriver port assigned"));
        else resolve(address.port);
      });
    });
  });
}

export async function createDriver(
  context: AutomationContext,
  settings: { forceDefaultView?: boolean; autoplay?: boolean; protectedVisits?: boolean } = {},
): Promise<WebDriver> {
  let profile = null;
  const viewtraderProfile = context.options.siteId === "viewtrader"
    ? join(context.options.runtimeRoot, "browser_profiles", "viewtrader") : null;
  if (viewtraderProfile) {
    await mkdir(viewtraderProfile, { recursive: true });
    await assertChromeProfileAvailable(viewtraderProfile);
    context.log(`[Viewtrader] Dedicated Chrome profile: ${viewtraderProfile}`);
  }
  const viewtraderExtension = viewtraderProfile ? await prepareViewtraderExtension(context) : null;
  const adblockExtension = viewtraderAdblockEnabled(context.options.siteId, context.config) ? await prepareAdblockExtension(context) : null;
  const protectedVisits = settings.protectedVisits === true || context.options.siteId === "netvisiteurs";
  const savedProfileSite = !protectedVisits && Boolean(savedProfileNames[context.options.siteId]);
  if (savedProfileSite) {
    profile = await configuredChromeProfile(context.config);
    const defaultDirectory = process.env.LOCALAPPDATA
      ? join(process.env.LOCALAPPDATA, "Google", "Chrome", "User Data").replaceAll("\\", "/").toLowerCase()
      : "";
    if (profile.userDataDirectory.replaceAll("\\", "/").toLowerCase() === defaultDirectory) {
      throw new Error("Chrome 136 and newer do not allow Selenium to control the default Chrome user data directory. Use an existing automation profile signed in to Google. The default profile was not copied or changed");
    }
    await assertChromeProfileAvailable(profile.userDataDirectory);
    const label = savedProfileNames[context.options.siteId];
    context.log(`[${label}] Config file: ${context.options.configPath}`);
    context.log(`[${label}] Chrome profile: ${profile.profileDirectory}`);
    if (context.options.siteId === "collabpals") {
      context.log(`[CollabPals] Google account requested by youtube_email: ${context.config.youtubeEmail}`);
      context.log(`[CollabPals] Chrome account metadata: ${profile.recordedEmails.join(", ") || "no recorded account"}. Website sign in will be checked separately`);
    }
  }
  await synchronizeChromeDriver(context);
  if (!protectedVisits) await removeStaleDevToolsPort(profile ? {
    ...context,
    config: { ...context.config, chromeUserdataDirectory: profile.userDataDirectory, chromeProfileName: profile.profileName },
  } : context);
  const options = new chrome.Options();
  if (profile || protectedVisits || viewtraderProfile) options.setChromeBinaryPath(await installedChromeBinary());
  const { headless, siteId } = context.options;
  if (siteId === "anyweblink" || protectedVisits) options.setPageLoadStrategy("eager");
  if (viewtraderProfile) {
    options.setPageLoadStrategy("none");
    options.addArguments(`--user-data-dir=${viewtraderProfile}`, "--profile-directory=Default");
    options.setUserPreferences({ "profile.password_manager_enabled": false, credentials_enable_service: false });
    configureViewtraderExtension(options);
  }
  const forceDefaultView = settings.forceDefaultView || headless || Boolean(context.options.embedToken);

  if (context.options.embedToken) {
    options.addArguments(`--autosubscriber-app-token=${context.options.embedToken}`);
  }

  if (!protectedVisits && !isolatedSites.has(siteId)) {
    options.addArguments(
      `--user-data-dir=${profile?.userDataDirectory ?? context.config.chromeUserdataDirectory}`,
      `--profile-directory=${profile?.profileName ?? context.config.chromeProfileName}`,
    );
  }
  if (headless) options.addArguments("--headless=new", "--window-position=-32000,-32000");
  else {
    await context.sleep(250);
  }
  if (!headless && context.options.embedToken) {
    options.addArguments(
      "--window-position=-32000,-32000",
      "--disable-background-timer-throttling",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
    );
  }
  if (settings.autoplay) options.addArguments("--autoplay-policy=no-user-gesture-required");
  if (!protectedVisits && !savedProfileSite && context.config.youtubeUseragent) {
    options.addArguments(`--user-agent=${context.config.youtubeUseragent}`);
  }
  if (protectedVisits) {
    configureProtectedBrowser(options);
  } else if (savedProfileSite || viewtraderProfile) {
    options.addArguments(
      "--disable-notifications",
      "--disable-popup-blocking",
      "--no-default-browser-check",
      "--no-first-run",
    );
    if (siteId === "swapcool" || siteId === "anyweblink" || viewtraderProfile) options.addArguments("--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding");
  } else {
    options.addArguments(
      "--disable-extensions",
      "--disable-component-extensions-with-background-pages",
      "--disable-default-apps",
      "--disable-blink-features=AutomationControlled",
      "--disable-dev-shm-usage",
      "--ignore-certificate-errors",
      "--disable-notifications",
      "--proxy-server=direct://",
      "--proxy-bypass-list=*",
      "--disable-popup-blocking",
      "--disable-client-side-phishing-detection",
      "--disable-features=InterestFeedContentSuggestion,Translate",
      "--no-default-browser-check",
      "--no-first-run",
      "--disable-search-engine-choice-screen",
      "--ash-no-nudges",
      "--propagate-iph-for-testing",
    );
    if (!forceDefaultView) options.addArguments("--force-device-scale-factor=1");
    options.setUserPreferences({
      "disk-cache-size": 4096,
      "profile.password_manager_enabled": false,
      credentials_enable_service: false,
    });
    options.excludeSwitches("enable-automation");
  }
  options.addArguments("--enable-gpu", "--mute-audio");
  if (!forceDefaultView) options.addArguments("--window-size=1920,1080", "--start-maximized");

  context.log(`Creating Chrome driver for ${siteId}`);
  const service = new chrome.ServiceBuilder().setPort(await findLoopbackPort());
  const startupLog = await chromeDriverStartupLog(context);
  if (startupLog) service.loggingTo(startupLog).enableChromeLogging();
  let driver: WebDriver;
  try {
    driver = await new Builder()
      .forBrowser("chrome")
      .setChromeOptions(options)
      .setChromeService(service)
      .build();
  } catch (error) {
    if (startupLog) context.log(`ChromeDriver startup log: ${startupLog}`, "error");
    throw error;
  }
  await driver.manage().setTimeouts({ implicit: 6_000, pageLoad: 1_000_000, script: 60_000 });
  if (viewtraderProfile) {
    context.setDriver(driver);
    try {
      if (adblockExtension) await installAdblockExtension(context, driver, adblockExtension);
      else await disableAdblockExtension(context, driver);
      await installViewtraderExtension(context, driver, viewtraderExtension!);
    }
    catch (error) { await driver.quit().catch(() => undefined); throw error; }
  }
  if (protectedVisits) {
    try {
      await enforceProtectedDownloads(driver);
      context.log("Protected visit browser: isolated profile, Safe Browsing enabled, downloads denied, sensitive site permissions blocked");
    } catch (error) {
      await driver.quit().catch(() => undefined);
      throw error;
    }
  }
  if (headless) await driver.manage().window().setRect({ width: 1920, height: 1080, x: -32_000, y: -32_000 });
  context.setDriver(driver);
  context.log("Driver created");
  return driver;
}
