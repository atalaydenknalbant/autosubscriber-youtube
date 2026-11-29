import type { WebDriver, WebElement } from "selenium-webdriver";

const platforms = ["youtube", "instagram", "tiktok", "twitter", "reddit", "facebook", "pinterest", "twitch", "kick"] as const;
const names: Record<string, string> = { youtube: "YouTube", instagram: "Instagram", tiktok: "TikTok", twitter: "X", reddit: "Reddit", facebook: "Facebook", pinterest: "Pinterest", twitch: "Twitch", kick: "Kick" };
const domains: Record<string, string[]> = {
  youtube: ["youtube.com", "youtu.be"], instagram: ["instagram.com"], tiktok: ["tiktok.com"],
  twitter: ["twitter.com", "x.com"], reddit: ["reddit.com", "redd.it"], facebook: ["facebook.com", "fb.watch", "fb.com"],
  pinterest: ["pinterest.com", "pin.it"], twitch: ["twitch.tv"], kick: ["kick.com"],
};

export interface SwapcoolCategory { url: string; label: string; platform: string; live: boolean }

export function swapcoolCategory(url: string): SwapcoolCategory | null {
  try {
    const parsed = new URL(url);
    if (parsed.origin !== "https://swapcool.com") return null;
    const match = parsed.pathname.match(/^\/exchange\/([a-z]+)-(views|live-viewers)$/);
    if (!match || !platforms.includes(match[1] as typeof platforms[number])) return null;
    const live = match[2] === "live-viewers";
    if (live && ["reddit", "pinterest"].includes(match[1])) return null;
    if (!live && ["twitch", "kick"].includes(match[1])) return null;
    return { url: `${parsed.origin}${parsed.pathname}`, label: `${names[match[1]]} ${live ? "Live Viewers" : "Views"}`, platform: match[1], live };
  } catch { return null; }
}

export function swapcoolCategories(links: string[]): SwapcoolCategory[] {
  const categories = new Map<string, SwapcoolCategory>();
  for (const link of links) {
    const category = swapcoolCategory(link);
    if (category) categories.set(category.url, category);
  }
  return [...categories.values()].sort((a, b) => Number(a.live) - Number(b.live));
}

export function validSwapcoolTarget(category: SwapcoolCategory, target: string): boolean {
  try {
    const url = new URL(target);
    return url.protocol === "https:" && domains[category.platform].some(domain => url.hostname === domain || url.hostname.endsWith(`.${domain}`));
  } catch { return false; }
}

export interface SwapcoolTask {
  id: string;
  label: string;
  url: string;
  viewButton: WebElement;
  viewVisible: boolean;
  confirmButton: WebElement | null;
  confirmVisible: boolean;
  confirmEnabled: boolean;
  confirmAction: string;
  skipButton: WebElement | null;
  liveSeconds: number;
  chunkSeconds: number;
  liveActive: boolean;
  liveRemaining: number | null;
}

export interface SwapcoolTiming {
  attemptId: string | null;
  attemptSeconds: number | null;
  liveId: string | null;
  liveSeconds: number | null;
}

export interface SwapcoolSnapshot {
  url: string;
  text: string;
  cardText: string;
  loggedIn: boolean;
  loginRequired: boolean;
  points: number | null;
  alert: string;
  task: SwapcoolTask | null;
  timing: SwapcoolTiming | null;
  hasViewControl?: boolean;
}

export type SwapcoolState =
  | { kind: "login_required"; snapshot: SwapcoolSnapshot }
  | { kind: "empty"; snapshot: SwapcoolSnapshot }
  | { kind: "task"; task: SwapcoolTask; snapshot: SwapcoolSnapshot }
  | { kind: "pending"; snapshot: SwapcoolSnapshot };

export function classifySwapcoolState(snapshot: SwapcoolSnapshot): SwapcoolState {
  if (snapshot.loginRequired) return { kind: "login_required", snapshot };
  const category = swapcoolCategory(snapshot.url);
  if (!category || !snapshot.loggedIn) return { kind: "pending", snapshot };
  if (snapshot.task) return { kind: "task", task: snapshot.task, snapshot };
  if (snapshot.hasViewControl) return { kind: "pending", snapshot };
  const text = snapshot.cardText || snapshot.text;
  if (/^\s*No profiles available for [^\n]+ right now\.\s*$/im.test(text) ||
      /^\s*You've seen all profiles in this category\./im.test(text)) return { kind: "empty", snapshot };
  return { kind: "pending", snapshot };
}

export async function readSwapcoolState(driver: WebDriver): Promise<SwapcoolState> {
  const snapshot = await driver.executeScript<SwapcoolSnapshot>(String.raw`
    const visible = node => Boolean(node && node.getClientRects().length);
    const card = document.getElementById('exchange_container');
    const view = card?.querySelector('#confirm_button');
    const confirm = card?.querySelector('#confirm_wrapper .sc_confirm_button');
    const live = card?.querySelector('#live_watch_wrapper');
    const id = (view?.getAttribute('onclick') || confirm?.getAttribute('onclick') || '').match(/(?:setExchangeId|confirmFollow|startLiveWatch)\(\s*['"](\d+)['"]\s*\)/)?.[1];
    const wallet = document.getElementById('amount_points');
    const exact = wallet?.getAttribute('data-exact-points');
    const points = exact != null && exact.trim() !== '' ? Number(exact) : NaN;
    const timer = document.getElementById('live_watch_timer')?.textContent?.trim().match(/^(\d+):(\d{2})$/);
    const alert = document.getElementById('show_alert');
    return {
      url: location.href, text: document.body?.innerText || '', cardText: card?.innerText || '',
      loggedIn: visible(wallet), loginRequired: visible(document.getElementById('email')) && visible(document.getElementById('password')),
      points: Number.isFinite(points) ? points : null, alert: visible(alert) ? alert.innerText.trim() : '',
      timing: window.__autosubscriberSwapcoolTiming || null,
      hasViewControl: Boolean(view || confirm),
      task: id && view ? {
        id, label: card.querySelector('.sc_exchange_text_1')?.textContent?.trim() || 'View task', url: view.href,
        viewButton: view, viewVisible: visible(view), confirmButton: confirm,
        confirmVisible: visible(confirm), confirmEnabled: Boolean(confirm && !confirm.disabled), confirmAction: confirm?.getAttribute('onclick') || '',
        skipButton: card.querySelector('.sc_exchange_skip_btn'),
        liveSeconds: Number(live?.getAttribute('data-watch-seconds')) || 0, chunkSeconds: Number(live?.getAttribute('data-chunk-seconds')) || 0,
        liveActive: visible(live), liveRemaining: timer ? Number(timer[1]) * 60 + Number(timer[2]) : null
      } : null
    };
  `);
  return classifySwapcoolState(snapshot);
}

export async function observeSwapcoolTiming(driver: WebDriver): Promise<boolean> {
  // Observe supplied durations without changing the site's timers, requests, or verification.
  return driver.executeScript<boolean>(String.raw`
    if (window.__autosubscriberSwapcoolTiming) return true;
    if (typeof window.startExchangeCountdown !== 'function' || typeof window.startLiveWatchTimer !== 'function') return false;
    const observation = window.__autosubscriberSwapcoolTiming = {attemptId:null, attemptSeconds:null, liveId:null, liveSeconds:null};
    const currentId = () => document.querySelector('#confirm_wrapper .sc_confirm_button')?.getAttribute('onclick')?.match(/['"](\d+)['"]/)?.[1] || null;
    const countdown = window.startExchangeCountdown;
    window.startExchangeCountdown = function(button, seconds) {
      observation.attemptId = currentId();
      observation.attemptSeconds = Math.max(1, parseInt(seconds, 10) || 6);
      return Reflect.apply(countdown, this, arguments);
    };
    const liveTimer = window.startLiveWatchTimer;
    window.startLiveWatchTimer = function(seconds) {
      observation.liveId = currentId();
      observation.liveSeconds = Number(seconds);
      return Reflect.apply(liveTimer, this, arguments);
    };
    return true;
  `);
}
