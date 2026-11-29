import type { WebDriver } from "selenium-webdriver";

export interface CollabPalsSnapshot {
  durationText: string;
  guideText: string;
  waitingText: string;
  claimText: string;
  launchAvailable: boolean;
  nextId: string | null;
  thumbnail: string;
  text: string;
}

export type CollabPalsState =
  | { kind: "ready"; seconds: number; identity: string }
  | { kind: "earned"; credits: number; nextId: string | null }
  | { kind: "watching"; remainingSeconds: number }
  | { kind: "daily_complete"; resetCountdown: string | null; resetTime: string | null }
  | { kind: "empty" }
  | { kind: "pending" };

export function classifyCollabPalsState(snapshot: CollabPalsSnapshot): CollabPalsState {
  if (/\bdaily\s+goal\s+achieved\b/i.test(snapshot.text) && /your\s+next\s+session\s+starts\s+in/i.test(snapshot.text)) {
    const resetCountdown = snapshot.text.match(/your\s+next\s+session\s+starts\s+in\s*(\d{1,2}:[0-5]\d:[0-5]\d)\b/i)?.[1] ?? null;
    const resetTime = snapshot.text.match(/resets\s+daily\s+at\s+([^\r\n()]+?)\s+your\s+local\s+time/i)?.[1].trim() ?? null;
    return { kind: "daily_complete", resetCountdown, resetTime };
  }
  const earned = snapshot.claimText.match(/you\s+earned\s+([\d,.]+)\s+credits?/i);
  if (earned) {
    const credits = Number(earned[1].replaceAll(",", ""));
    if (Number.isFinite(credits) && credits > 0) {
      return { kind: "earned", credits, nextId: snapshot.nextId };
    }
  }
  const durationPattern = /watch\s+(\d+(?:\.\d+)?)\s+seconds?/i;
  const duration = snapshot.durationText.match(durationPattern) ?? snapshot.guideText.match(durationPattern);
  if (snapshot.launchAvailable && duration) {
    const seconds = Number(duration[1]);
    if (Number.isFinite(seconds) && seconds > 0) {
      return { kind: "ready", seconds, identity: snapshot.thumbnail };
    }
  }
  const progress = snapshot.waitingText.match(/(\d+)\s+(?:of|\/)\s+(\d+)\s+seconds?/i);
  if (progress) {
    return { kind: "watching", remainingSeconds: Math.max(0, Number(progress[2]) - Number(progress[1])) };
  }
  if (/no (?:more )?videos (?:available|left|right now)|no videos to watch/i.test(snapshot.text)) {
    return { kind: "empty" };
  }
  return { kind: "pending" };
}

export async function readCollabPalsState(driver: WebDriver): Promise<CollabPalsState> {
  const snapshot = await driver.executeScript<CollabPalsSnapshot>(String.raw`
    const visible = (node) => Boolean(node && node.getClientRects().length);
    const text = (id) => {
      const node = document.getElementById(id);
      return visible(node) ? (node.innerText || node.textContent || '').trim() : '';
    };
    const launch = document.getElementById('cw-launch-btn');
    const thumbnail = document.getElementById('cw-launch-thumbnail');
    const next = ['cw-sub-nudge-next', 'community-watch-skip-button'].find((id) => {
      const node = document.getElementById(id);
      return visible(node) && !node.disabled && /^next video$/i.test(node.textContent.trim());
    });
    return {
      durationText: text('cw-launch-duration-chip'),
      guideText: text('cw-guide-steps'),
      waitingText: text('cw-waiting-title'),
      claimText: text('cw-claim-title'),
      launchAvailable: visible(launch) && !launch.disabled,
      nextId: next || null,
      thumbnail: thumbnail ? (thumbnail.currentSrc || thumbnail.src || '') : '',
      text: text('community-watch-container') || document.querySelector('main')?.innerText || ''
    };
  `);
  return classifyCollabPalsState(snapshot);
}
