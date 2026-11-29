export const defaultConfig = `[USERINFO]
chrome_userdata_directory=CHANGE_ME
chrome_profile_name=Default
youtube_email=CHANGE_ME
youtube_channel_id=CHANGE_ME
youtube_useragent=CHANGE_ME
github_token=CHANGE_ME
traffup_email=CHANGE_ME
traffup_password=CHANGE_ME
ytmonster_com_username=CHANGE_ME
ytmonster_com_password=CHANGE_ME
ytbpals_com_email=CHANGE_ME
ytbpals_com_password=CHANGE_ME
like4like_username=CHANGE_ME
like4like_password=CHANGE_ME
swapcool_email=CHANGE_ME
swapcool_password=CHANGE_ME
anyweblink_email=CHANGE_ME
anyweblink_password=CHANGE_ME
viewtrader_username=CHANGE_ME
viewtrader_password=CHANGE_ME
viewtrader_adblock=true
netvisiteurs_email=CHANGE_ME
netvisiteurs_password=CHANGE_ME
`;

export function parseConfig(text: string): Record<string, string> {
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

export function missingConfigKeys(text: string, requiredKeys: string[]): string[] {
  const values = parseConfig(text);
  return requiredKeys.filter((key) => {
    const value = values[key]?.trim();
    return !value || value.toUpperCase() === "CHANGE_ME";
  });
}
