import type { SiteId, SiteRunner } from "../types.js";
import { runCollabPals } from "./collabpals.js";
import { runSwapcool } from "./swapcool.js";
import { runAnyWeblink } from "./anyweblink.js";
import { runNetvisiteurs } from "./netvisiteurs.js";
import { runViewtrader } from "./viewtrader.js";
import { runLike4Like } from "./like4like.js";
import { runTraffup } from "./traffup.js";
import { runYtbpals } from "./ytbpals.js";
import { runYtMonster } from "./ytmonster.js";

const runners: Record<SiteId, SiteRunner> = {
  traffup: runTraffup,
  ytmonster: runYtMonster,
  ytbpals: runYtbpals,
  like4like: runLike4Like,
  collabpals: runCollabPals,
  swapcool: runSwapcool,
  anyweblink: runAnyWeblink,
  netvisiteurs: runNetvisiteurs,
  viewtrader: runViewtrader,
};

export function siteRunner(siteId: SiteId): SiteRunner {
  return runners[siteId];
}
