import type { SiteDefinition } from "./types.js";

const commonKeys = [
  "chrome_userdata_directory",
  "chrome_profile_name",
  "youtube_email",
  "youtube_channel_id",
  "youtube_useragent",
];

export const sites: SiteDefinition[] = [
  {
    id: "traffup",
    name: "Traffup",
    logo: "/sites/traffup.png",
    defaultHeadless: true,
    requiredConfigKeys: [
      ...commonKeys,
      "traffup_email",
      "traffup_password",
    ],
  },
  {
    id: "ytmonster",
    name: "YTMonster",
    logo: "/sites/ytmonster.png",
    defaultHeadless: true,
    requiredConfigKeys: [
      ...commonKeys,
      "ytmonster_com_username",
      "ytmonster_com_password",
    ],
  },
  {
    id: "ytbpals",
    name: "YTBPals",
    logo: "/sites/ytbpals.png",
    defaultHeadless: true,
    requiredConfigKeys: [
      ...commonKeys,
      "ytbpals_com_email",
      "ytbpals_com_password",
    ],
  },
  {
    id: "like4like",
    name: "Like4Like",
    logo: "/sites/like4like.png",
    defaultHeadless: false,
    requiredConfigKeys: [
      ...commonKeys,
      "like4like_username",
      "like4like_password",
    ],
  },
  {
    id: "collabpals",
    name: "CollabPals",
    logo: "/sites/collabpals.png",
    defaultHeadless: false,
    requiredConfigKeys: [
      "chrome_userdata_directory",
      "chrome_profile_name",
      "youtube_email",
    ],
  },
  {
    id: "swapcool",
    name: "Swapcool",
    logo: "/sites/swapcool.png",
    defaultHeadless: false,
    requiredConfigKeys: [
      "chrome_userdata_directory",
      "chrome_profile_name",
      "swapcool_email",
      "swapcool_password",
    ],
  },
  {
    id: "anyweblink",
    name: "AnyWeblink",
    logo: "/sites/anyweblink.ico",
    defaultHeadless: false,
    requiredConfigKeys: [
      "chrome_userdata_directory",
      "chrome_profile_name",
      "anyweblink_email",
      "anyweblink_password",
    ],
  },
  {
    id: "netvisiteurs",
    name: "Netvisiteurs",
    logo: "/sites/netvisiteurs.ico",
    defaultHeadless: true,
    requiredConfigKeys: ["netvisiteurs_email", "netvisiteurs_password"],
  },
  {
    id: "viewtrader",
    name: "Viewtrader",
    logo: "/sites/viewtrader.png",
    defaultHeadless: false,
    requiredConfigKeys: ["viewtrader_username", "viewtrader_password"],
  },
];
