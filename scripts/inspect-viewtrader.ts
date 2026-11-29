import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { By } from "selenium-webdriver";
import { createDriver } from "../automation/driver.js";
import { loadConfig } from "../automation/config.js";
import { sleep } from "../automation/runtime.js";
import type { AutomationContext } from "../automation/types.js";
import { connectViewtrader } from "../automation/sites/viewtrader.js";

const controller = new AbortController();
const configPath = resolve("release/config.ini");
const context: AutomationContext = {
  options: { siteId: "viewtrader", headless: !process.argv.includes("--headed"), debugScreenshots: true,
    configPath, runtimeRoot: resolve("release") },
  config: await loadConfig(configPath), signal: controller.signal,
  log: line => console.log(line), sleep: ms => sleep(controller.signal, ms), setDriver: () => undefined,
};
const driver = await createDriver(context, { autoplay: true });
try {
  await driver.manage().setTimeouts({ implicit: 0, pageLoad: 30_000, script: 10_000 });
  await driver.get("https://viewtrader.net/login");
  await driver.wait(async () => {
    for (const element of await driver.findElements(By.css("#username,#connect-btn,#verify-btn"))) if (await element.isDisplayed()) return true;
    return false;
  }, 20_000);
  if (process.argv.includes("--login") && new URL(await driver.getCurrentUrl()).pathname === "/login") {
    assertViewtraderUrl(await driver.getCurrentUrl());
    await driver.findElement(By.id("username")).sendKeys(context.config.viewtraderUsername);
    await driver.findElement(By.id("password")).sendKeys(context.config.viewtraderPassword);
    await driver.findElement(By.css('button.auth-btn[type="submit"]')).click();
    await driver.wait(async () => new URL(await driver.getCurrentUrl()).pathname !== "/login", 20_000);
    await driver.wait(async () => driver.executeScript("return Boolean(document.querySelector('main h2, .sidebar'))"), 10_000).catch(() => undefined);
  }
  if (new URL(await driver.getCurrentUrl()).pathname === "/welcome") {
    await driver.wait(async () => {
      for (const button of await driver.findElements(By.css("#connect-btn,#verify-btn"))) if (await button.isDisplayed()) return true;
      return false;
    }, 10_000);
  }
  if (process.argv.includes("--connect")) {
    assertViewtraderUrl(await driver.getCurrentUrl());
    const buttons = await driver.findElements(By.id("connect-btn"));
    if (buttons[0] && await buttons[0].isDisplayed()) {
      await buttons[0].click();
      await driver.wait(async () => (await driver.getAllWindowHandles()).length > 1, 10_000);
      const handles = await driver.getAllWindowHandles();
      await driver.switchTo().window(handles.at(-1)!);
      await driver.wait(async () => (await driver.findElements(By.css('button[type="submit"]'))).length > 0, 20_000);
    }
  }
  if (process.argv.includes("--approve-connect") && new URL(await driver.getCurrentUrl()).pathname === "/ext/connect") {
    assertViewtraderUrl(await driver.getCurrentUrl());
    const text = await driver.findElement(By.css("body")).getText();
    if (!text.split(/\r?\n/).some(line => line.trim().toLowerCase() === context.config.viewtraderUsername.toLowerCase())) {
      throw new Error("Extension connection account does not match the configured login");
    }
    const handle = await driver.getWindowHandle();
    await driver.findElement(By.css('button[type="submit"]')).click();
    await driver.wait(async () => {
      const handles = await driver.getAllWindowHandles();
      if (!handles.includes(handle)) { await driver.switchTo().window(handles[0]); return true; }
      return (await driver.findElement(By.css("body")).getText()).includes("connected");
    }, 10_000);
  }
  if (process.argv.includes("--menu")) await connectViewtrader(context, driver);
  const state = await driver.executeScript(`
    const safeUrl=value=>{try{const u=new URL(value,location.href);return u.origin+u.pathname;}catch{return null;}};
    const root=location.origin==='https://www.youtube.com'?document.getElementById('vt-top-menu-items'):document.body;
    return {url:safeUrl(location.href),extension:document.documentElement.getAttribute('data-vt-extension'),
      text:root?.innerText||'',
      inputs:Array.from(root?.querySelectorAll('input')||[]).map(e=>({id:e.id,name:e.name,type:e.type,placeholder:e.placeholder,autocomplete:e.autocomplete})),
      buttons:Array.from(root?.querySelectorAll('button')||[]).map(e=>({id:e.id,type:e.type,text:e.innerText,className:e.className,visible:e.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})})),
      links:Array.from(root?.querySelectorAll('a[href]')||[]).map(e=>({id:e.id,text:e.innerText,href:safeUrl(e.href)}))};
  `);
  const root = resolve("output/viewtrader");
  await mkdir(root, { recursive: true });
  await writeFile(resolve(root, "inspection.json"), JSON.stringify(state, null, 2));
  await writeFile(resolve(root, "inspection.png"), Buffer.from(await driver.takeScreenshot(), "base64"));
  console.log(JSON.stringify(state, null, 2));
} finally { await driver.quit(); }

function assertViewtraderUrl(url: string): void {
  if (new URL(url).origin !== "https://viewtrader.net") throw new Error("Unexpected login origin");
}
