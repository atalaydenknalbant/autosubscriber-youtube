import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { throwIfCancelled } from "./runtime.js";
import type { AutomationContext, SiteConfig } from "./types.js";

const execFileAsync = promisify(execFile);

export interface ChromeProfile {
  userDataDirectory: string;
  profileName: string;
  profileDirectory: string;
  recordedEmails: string[];
}

export async function configuredChromeProfile(config: SiteConfig): Promise<ChromeProfile> {
  let userDataDirectory = resolve(config.chromeUserdataDirectory);
  const profileName = config.chromeProfileName.trim() || "Default";
  if (!config.chromeUserdataDirectory.trim() || config.chromeUserdataDirectory === "CHANGE_ME") {
    throw new Error("Set chrome_userdata_directory to an existing Chrome user data directory");
  }
  if (profileName === "." || profileName === ".." || /[\\/]/.test(profileName)) {
    throw new Error("chrome_profile_name must be a profile folder name such as Default or Profile 1");
  }
  // A supplied profile folder must not accidentally become Default/Default.
  if (existsSync(join(userDataDirectory, "Preferences"))) {
    if (basename(userDataDirectory).toLowerCase() !== profileName.toLowerCase()) {
      throw new Error("chrome_userdata_directory points to a profile folder that differs from chrome_profile_name");
    }
    userDataDirectory = dirname(userDataDirectory);
  }
  userDataDirectory = await realpath(userDataDirectory).catch(() => userDataDirectory);
  const profileDirectory = join(userDataDirectory, profileName);
  if (!(await stat(join(profileDirectory, "Preferences")).catch(() => null))?.isFile()) {
    throw new Error(`Configured Chrome profile does not exist: ${profileDirectory}. No empty replacement profile was created`);
  }
  const localState = JSON.parse(await readFile(join(userDataDirectory, "Local State"), "utf8").catch(() => "{}"));
  const preferences = JSON.parse(await readFile(join(profileDirectory, "Preferences"), "utf8"));
  const recordedEmails = new Set<string>();
  const primaryEmail = localState.profile?.info_cache?.[profileName]?.user_name;
  if (typeof primaryEmail === "string" && primaryEmail.trim()) recordedEmails.add(primaryEmail.trim().toLowerCase());
  for (const account of preferences.account_info ?? []) {
    if (typeof account.email === "string" && account.email.trim()) recordedEmails.add(account.email.trim().toLowerCase());
  }
  return { userDataDirectory, profileName, profileDirectory, recordedEmails: [...recordedEmails] };
}

export function chromeProcessUsesProfile(commandLine: string, directory: string, defaultDirectory: string): boolean {
  const match = commandLine.match(/--user-data-dir(?:=|\s+)(?:"([^"]+)"|(\S+))/i);
  const processDirectory = match?.[1] ?? match?.[2] ?? defaultDirectory;
  return Boolean(processDirectory && resolve(processDirectory).toLowerCase() === resolve(directory).toLowerCase());
}

export async function assertChromeProfileAvailable(directory: string): Promise<void> {
  if (process.platform !== "win32") return;
  const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    "@(Get-CimInstance Win32_Process -Filter \"Name='chrome.exe'\" | Where-Object { $_.CommandLine -and $_.CommandLine -notmatch '--type=' } | ForEach-Object { $_.CommandLine }) | ConvertTo-Json -Compress"],
  { windowsHide: true, timeout: 10_000 });
  const parsed: string | string[] = stdout.trim() ? JSON.parse(stdout) : [];
  const commands = Array.isArray(parsed) ? parsed : [parsed];
  const defaultDirectory = join(process.env.LOCALAPPDATA || "", "Google", "Chrome", "User Data");
  if (commands.some((command) => chromeProcessUsesProfile(command, directory, defaultDirectory))) {
    throw new Error(`Chrome is already using ${directory}. Close Chrome windows using this profile before starting. No browser was terminated`);
  }
}

export async function installedChromeBinary(): Promise<string> {
  const candidates = [
    join(process.env.PROGRAMFILES || "C:/Program Files", "Google", "Chrome", "Application", "chrome.exe"),
    join(process.env["PROGRAMFILES(X86)"] || "C:/Program Files (x86)", "Google", "Chrome", "Application", "chrome.exe"),
    join(process.env.LOCALAPPDATA || "", "Google", "Chrome", "Application", "chrome.exe"),
  ];
  for (const candidate of candidates) if (existsSync(candidate)) return candidate;
  for (const hive of ["HKCU", "HKLM"]) {
    try {
      const { stdout } = await execFileAsync("reg.exe", ["query", `${hive}\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\chrome.exe`, "/ve"],
        { windowsHide: true, timeout: 5000 });
      const candidate = stdout.match(/REG_SZ\s+([^\r\n]+)/)?.[1].trim().replace(/^"|"$/g, "");
      if (candidate && existsSync(candidate)) return candidate;
    } catch {
      continue;
    }
  }
  throw new Error("Installed Google Chrome could not be located");
}

export function chromeLoginArguments(profile: ChromeProfile, url: string): string[] {
  return [
    `--user-data-dir=${profile.userDataDirectory}`,
    `--profile-directory=${profile.profileName}`,
    "--new-window",
    "--disable-background-mode",
    url,
  ];
}

export async function prepareChromeProfileLogin(context: AutomationContext, url: string): Promise<void> {
  throwIfCancelled(context.signal);
  const profile = await configuredChromeProfile(context.config);
  await assertChromeProfileAvailable(profile.userDataDirectory);
  const executable = await installedChromeBinary();
  context.log(`[CollabPals] Opening normal Chrome with the same profile: ${profile.profileDirectory}`);
  context.log(`[CollabPals] Finish CollabPals sign in using ${context.config.youtubeEmail}, then close that Chrome window. The app will continue automatically`, "warn");
  const child = spawn(executable, chromeLoginArguments(profile, url), { windowsHide: true, stdio: "ignore" });
  let exited = false;
  let exitCode: number | null = null;
  let failure: Error | null = null;
  child.once("error", (error) => { failure = error; exited = true; });
  child.once("exit", (code) => { exitCode = code; exited = true; });
  for (let poll = 0; poll < 600; poll += 1) {
    throwIfCancelled(context.signal);
    if (exited) {
      if (failure) throw failure;
      if (exitCode !== 0) throw new Error(`Normal Chrome exited with code ${exitCode}`);
      await context.sleep(500);
      return;
    }
    await context.sleep(1000);
  }
  throw new Error("Chrome sign in did not finish within 10 minutes. The Chrome window was left open and no profile data was changed by the app");
}
