import type { WebDriver, WebElement } from "selenium-webdriver";

export const anyweblinkLoginUrl = "https://anyweblink.com/autosurf/login.php";
export const anyweblinkViewerUrl = "https://anyweblink.com/autosurf/surf.php";

export interface AnyWeblinkSnapshot {
  url: string;
  authenticated: boolean;
  loginRequired: boolean;
  loginInput: WebElement | null;
  passwordInput: WebElement | null;
  loginButton: WebElement | null;
  loginEnabled: boolean;
  points: number | null;
  siteId: string | null;
  remaining: number | null;
  hasFrame: boolean;
  visibilityRequired?: boolean;
  text: string;
}

export type AnyWeblinkState = {
  kind: "login_required" | "dashboard" | "visibility_confirmation" | "surfing" | "empty" | "pending";
  snapshot: AnyWeblinkSnapshot;
};

export function classifyAnyWeblinkState(snapshot: AnyWeblinkSnapshot): AnyWeblinkState {
  const result = (kind: AnyWeblinkState["kind"]): AnyWeblinkState => ({ kind, snapshot });
  let url: URL;
  try { url = new URL(snapshot.url); } catch { return result("pending"); }
  if (url.origin !== "https://anyweblink.com" || !url.pathname.startsWith("/autosurf/")) return result("pending");
  if (snapshot.loginRequired) return result("login_required");
  if (!snapshot.authenticated) return result("pending");
  if (["/autosurf/", "/autosurf/index.php"].includes(url.pathname)) return result("dashboard");
  if (url.pathname !== "/autosurf/surf.php") return result("pending");
  if (snapshot.visibilityRequired) return result("visibility_confirmation");
  if (snapshot.hasFrame && snapshot.siteId && snapshot.remaining !== null && snapshot.points !== null) return result("surfing");
  if (!snapshot.siteId && /^\s*No (?:more )?(?:websites|sites) (?:are )?(?:available(?: (?:to (?:view|surf)|right now))?|left(?: to (?:view|surf))?)[.!]?\s*$/im.test(snapshot.text)) return result("empty");
  return result("pending");
}

export async function readAnyWeblinkState(driver: WebDriver): Promise<AnyWeblinkState> {
  const snapshot = await driver.executeScript<AnyWeblinkSnapshot>(String.raw`
    const visible = node => Boolean(node && node.getClientRects().length);
    const loginInput = document.querySelector('input[name="login_input"]');
    const passwordInput = document.querySelector('input[name="password"]');
    const form = loginInput?.closest('form');
    const loginButton = form?.querySelector('button[type="submit"]') || null;
    const wallet = document.querySelector('#bar-left .credits-pill');
    const balance = wallet?.textContent.trim().match(/^([\d,]+(?:\.\d+)?)\s+Credits$/i);
    const points = balance ? Number(balance[1].replaceAll(',', '')) : NaN;
    const countdown = document.getElementById('countdown');
    const remaining = visible(countdown) ? countdown.textContent.trim().match(/^(\d+)s$/) : null;
    const skip = document.querySelector('#bar-right .btn-skip');
    const skipUrl = skip ? new URL(skip.href, location.href) : null;
    const siteId = skipUrl?.origin === 'https://anyweblink.com' && skipUrl.pathname === '/autosurf/surf.php' && skipUrl.searchParams.get('action') === 'skip'
      ? skipUrl.searchParams.get('site_id') : null;
    return {
      url: location.href,
      authenticated: Boolean(document.querySelector('a[href="logout.php"],a[href="/autosurf/logout.php"],a[href="https://anyweblink.com/autosurf/logout.php"],#bar-left a.user-pill[href="https://anyweblink.com/autosurf/profile.php"]')),
      loginRequired: visible(loginInput) && visible(passwordInput), loginInput, passwordInput, loginButton,
      loginEnabled: Boolean(visible(loginButton) && !loginButton.disabled),
      points: Number.isFinite(points) ? points : null, siteId: siteId && /^\d+$/.test(siteId) ? siteId : null,
      remaining: remaining ? Number(remaining[1]) : null, hasFrame: visible(document.getElementById('frame')),
      visibilityRequired: /Press YES below to confirm you can see this page/i.test(
        (document.body?.innerText || '').replace(/\s+/g,' ').trim()) ||
        (/Can you see this page\?/i.test(document.body?.innerText || '') &&
          /If you can read this, press YES to start surfing:/i.test((document.body?.innerText || '').replace(/\s+/g,' '))),
      text: document.body?.innerText || ''
    };
  `);
  return classifyAnyWeblinkState(snapshot);
}
