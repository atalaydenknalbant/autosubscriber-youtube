import chrome from "selenium-webdriver/chrome.js";
import type { WebDriver } from "selenium-webdriver";

export const protectedBrowserPreferences: Record<string, string | boolean | number> = {
  "safebrowsing.enabled": true,
  "safebrowsing.enhanced": false,
  "safebrowsing.proceed_anyway_disabled": true,
  https_only_mode_enabled: true,
  download_restrictions: 3,
  "profile.password_manager_enabled": false,
  credentials_enable_service: false,
  "autofill.profile_enabled": false,
  "autofill.credit_card_enabled": false,
  "profile.default_content_setting_values.popups": 2,
  "profile.default_content_setting_values.automatic_downloads": 2,
  "profile.default_content_setting_values.notifications": 2,
  "profile.default_content_setting_values.geolocation": 2,
  "profile.default_content_setting_values.media_stream_camera": 2,
  "profile.default_content_setting_values.media_stream_mic": 2,
  "profile.default_content_setting_values.clipboard": 2,
};

export function configureProtectedBrowser(options: chrome.Options): void {
  options.setAcceptInsecureCerts(false);
  // ChromeDriver normally supplies some switches that turn off browser protections.
  options.excludeSwitches("disable-popup-blocking", "disable-background-networking", "disable-component-update",
    "disable-client-side-phishing-detection", "safebrowsing-disable-auto-update", "safebrowsing-disable-download-protection");
  options.addArguments("--site-per-process", "--disable-extensions", "--no-first-run", "--no-default-browser-check",
    "--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding");
  options.setUserPreferences(protectedBrowserPreferences);
}

export async function enforceProtectedDownloads(driver: WebDriver): Promise<void> {
  const chromium = driver as chrome.Driver;
  if (typeof chromium.sendDevToolsCommand !== "function") throw new Error("Chrome cannot enforce the required download block");
  // Browser scope includes downloads initiated by new tabs, not just the current page.
  await chromium.sendDevToolsCommand("Browser.setDownloadBehavior", { behavior: "deny" });
  await chromium.sendDevToolsCommand("Network.enable", {});
  await chromium.sendDevToolsCommand("Network.setBlockedURLs", { urls: ["http://*"] });
}
