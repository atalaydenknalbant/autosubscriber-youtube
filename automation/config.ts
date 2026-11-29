import { readFile } from "node:fs/promises";
import type { SiteConfig } from "./types.js";

export function parseIni(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  let inUserInfo = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    if (line.startsWith("[") && line.endsWith("]")) {
      inUserInfo = line.toLowerCase() === "[userinfo]";
      continue;
    }
    if (!inUserInfo) continue;
    const separator = line.indexOf("=");
    if (separator < 1) continue;
    values[line.slice(0, separator).trim().toLowerCase()] = line
      .slice(separator + 1)
      .trim();
  }
  return values;
}

function value(values: Record<string, string>, key: string): string {
  return values[key] ?? "";
}

export async function loadConfig(path: string): Promise<SiteConfig> {
  const values = parseIni(await readFile(path, "utf8"));
  return {
    chromeUserdataDirectory: value(values, "chrome_userdata_directory"),
    chromeProfileName: value(values, "chrome_profile_name") || "Default",
    youtubeEmail: value(values, "youtube_email"),
    youtubeChannelId: value(values, "youtube_channel_id"),
    youtubeUseragent: value(values, "youtube_useragent"),
    githubToken: value(values, "github_token"),
    traffupEmail: value(values, "traffup_email"),
    traffupPassword: value(values, "traffup_password"),
    ytmonsterUsername: value(values, "ytmonster_com_username"),
    ytmonsterPassword: value(values, "ytmonster_com_password"),
    ytbpalsEmail: value(values, "ytbpals_com_email"),
    ytbpalsPassword: value(values, "ytbpals_com_password"),
    like4likeUsername: value(values, "like4like_username"),
    like4likePassword: value(values, "like4like_password"),
    swapcoolEmail: value(values, "swapcool_email"),
    swapcoolPassword: value(values, "swapcool_password"),
    anyweblinkEmail: value(values, "anyweblink_email"),
    anyweblinkPassword: value(values, "anyweblink_password"),
    viewtraderUsername: value(values, "viewtrader_username"),
    viewtraderPassword: value(values, "viewtrader_password"),
    viewtraderAdblock: !["false", "0", "off", "no"].includes(value(values, "viewtrader_adblock").toLowerCase()),
    netvisiteursEmail: value(values, "netvisiteurs_email"),
    netvisiteursPassword: value(values, "netvisiteurs_password"),
  };
}
