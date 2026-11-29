export type SiteId =
  | "traffup"
  | "ytmonster"
  | "ytbpals"
  | "like4like"
  | "collabpals"
  | "swapcool"
  | "anyweblink"
  | "viewtrader"
  | "netvisiteurs";

export interface SiteDefinition {
  id: SiteId;
  name: string;
  logo: string;
  defaultHeadless: boolean;
  requiredConfigKeys: string[];
}

export interface RuntimeInfo {
  version: string;
  configPath: string;
  configExists: boolean;
}

export interface StartResult {
  accepted: boolean;
  message: string;
}
