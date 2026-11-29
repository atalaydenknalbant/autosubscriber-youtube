import type { WebDriver, WebElement } from "selenium-webdriver";

export const viewtraderLoginUrl = "https://viewtrader.net/login";
export const viewtraderYouTubeUrl = "https://www.youtube.com/?hl=en";
// Removed videos can replace the watch player with YouTube's full page unavailable panel.
export const viewtraderPlayerErrorSelector = "#movie_player .ytp-error, yt-player-error-message-renderer, ytd-player-error-message-renderer, yt-playability-error-supported-renderers, " +
  'ytd-background-promo-renderer:has(img[src*="/img/desktop/unavailable/"]) .promo-message';
export interface ViewtraderSnapshot {
  url: string;
  surface: "site" | "youtube" | "other";
  authenticated: boolean;
  extensionVersion: string | null;
  account: string;
  accountLines: string[];
  usernameInput: WebElement | null;
  passwordInput: WebElement | null;
  loginButton: WebElement | null;
  connectButton: WebElement | null;
  confirmButton: WebElement | null;
  watchButton: WebElement | null;
  adSkipButton: WebElement | null;
  stopButton: WebElement | null;
  menuContent: WebElement | null;
  menuStopButton: WebElement | null;
  watchActive: boolean;
  playerError: string;
  playback: { time: number; duration: number | null; playing: boolean; loop: boolean; ad: boolean } | null;
  menuButton: WebElement | null;
  menuOpen: boolean;
  connectionConfirmed: boolean;
  error: string;
  dockVisible: boolean;
  mode: string;
  result: string;
  message: string;
  status: string;
  credits: number | null;
  elapsed: number | null;
  required: number | null;
  videoId: string;
  title: string;
  documentTimeOrigin?: number;
}

export async function readViewtraderState(driver: WebDriver): Promise<ViewtraderSnapshot> {
  return driver.executeScript<ViewtraderSnapshot>(String.raw`
    const url=location.href;
    const surface=location.origin==='https://viewtrader.net'?'site':location.origin==='https://www.youtube.com'?'youtube':'other';
    const state={url,surface,authenticated:false,extensionVersion:null,account:'',accountLines:[],
      usernameInput:null,passwordInput:null,loginButton:null,connectButton:null,confirmButton:null,watchButton:null,
      adSkipButton:null,stopButton:null,menuContent:null,menuStopButton:null,watchActive:false,playerError:'',playback:null,
      menuButton:null,menuOpen:false,
      connectionConfirmed:false,error:'',dockVisible:false,mode:'',result:'',message:'',status:'',credits:null,
      elapsed:null,required:null,videoId:'',title:''};
    if(surface==='other') return state;
    const visible=node=>Boolean(node && node.getClientRects().length &&
      (!node.checkVisibility || node.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})));
    const text=node=>node?.innerText?.trim()||'';
    const number=value=>{const s=(value||'').trim().replaceAll(',','');return /^\d+(?:\.\d+)?$/.test(s)?Number(s):null;};
    const one=nodes=>{const shown=Array.from(nodes).filter(visible);return shown.length===1?shown[0]:null;};
    if(surface==='site') {
      state.extensionVersion=document.documentElement.getAttribute('data-vt-extension');
      state.authenticated=Boolean(document.querySelector('a[href^="/logout"],a[href^="https://viewtrader.net/logout"]'));
      state.accountLines=text(document.body).split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
      const username=document.getElementById('username'),password=document.getElementById('password');
      if(location.pathname==='/login' && visible(username) && visible(password)) {
        state.usernameInput=username;state.passwordInput=password;
        state.loginButton=one(username.closest('form')?.querySelectorAll('button[type="submit"]')||[]);
      }
      if(location.pathname==='/ext/connect') {
        state.confirmButton=one(Array.from(document.querySelectorAll('button[type="submit"]')).filter(node=>/^Yes, connect$/i.test(text(node))));
        state.connectionConfirmed=/The extension is connected\. You can close this window\./.test(text(document.body));
      }
      state.error=Array.from(document.querySelectorAll('[role="alert"],.alert-danger,.auth-error')).filter(visible).map(text).join(' ');
    }
    if(surface==='youtube') {
      state.documentTimeOrigin=globalThis.performance?.timeOrigin||0;
      const video=one(document.querySelectorAll('#movie_player video'));
      if(video && Number.isFinite(video.currentTime)) state.playback={
        time:video.currentTime,duration:Number.isFinite(video.duration)?video.duration:null,
        playing:!video.paused && !video.ended && !video.error && video.readyState>=2,loop:video.loop,
        ad:Boolean(document.getElementById('movie_player')?.classList.contains('ad-showing'))
      };
      state.playerError=Array.from(document.querySelectorAll(${JSON.stringify(viewtraderPlayerErrorSelector)}))
        .filter(visible).map(text).find(Boolean)||'';
      state.adSkipButton=one(Array.from(document.querySelectorAll('#movie_player button')).filter(node=>
        !node.disabled && node.getAttribute('aria-disabled')!=='true' &&
        (/^Skip(?:\s+ads?)?$/i.test(text(node)) || /^Skip(?:\s+ads?)?$/i.test(node.getAttribute('aria-label')||''))));
      const menu=document.getElementById('vt-top-menu-items'),button=document.getElementById('vt-menu-button');
      state.menuContent=menu?.firstElementChild||null;
      state.menuButton=visible(button)?button:null;
      state.menuOpen=button?.getAttribute('aria-expanded')==='true';
      if(visible(menu) && state.menuOpen) {
        const buttons=Array.from(menu.querySelectorAll('button')).filter(visible);
        state.connectButton=one(buttons.filter(node=>/^Connect your account$/i.test(text(node))));
        state.watchButton=one(buttons.filter(node=>node.matches('.vtm-tile') && text(node.querySelector('.vtm-tile__label'))==='Watch'));
        state.watchActive=Boolean(state.watchButton?.classList.contains('is-active'));
        state.menuStopButton=one(buttons.filter(node=>node.matches('.vtm-stop') && text(node)==='Stop earning in this tab'));
        state.account=text(menu.querySelector('.vtm-head strong'));
        state.credits=number(text(menu.querySelector('.vtm-balance b')));
      }
      state.videoId=location.pathname==='/watch'?new URLSearchParams(location.search).get('v')||'':'';
      state.title=document.title;
      const dock=document.getElementById('vt-dock');
      state.dockVisible=visible(dock) && dock.classList.contains('vtd--open');
      if(state.dockVisible) {
        state.stopButton=one(dock.querySelectorAll('button[aria-label="Stop earning"]:not(:disabled)'));
        state.mode=text(dock.querySelector('.vtd-title'));
        state.result=text(dock.querySelector('.vtd-result__title'));
        state.message=text(dock.querySelector('.vtd-body'));
        state.status=text(dock.querySelector('.vtd-status'));
        state.credits=number(text(dock.querySelector('.vtd-credits > b')));
        state.elapsed=number(text(dock.querySelector('.vtd-count__now')));
        const required=text(dock.querySelector('.vtd-count__of')).match(/^\/\s*(\d+)\s*s$/);
        state.required=required?Number(required[1]):null;
      }
    }
    return state;
  `);
}

export function viewtraderPlaybackAdvanced(previous: ViewtraderSnapshot | null, current: ViewtraderSnapshot,
  intervalMs = 1000): boolean {
  if (!previous || previous.surface !== "youtube" || current.surface !== "youtube" ||
    !current.videoId || previous.videoId !== current.videoId) return false;
  const before = previous.playback, after = current.playback;
  if (before && after?.playing && before.ad === after.ad) {
    const delta = after.time - before.time;
    if (delta > 0.05) return true;
    const duration = after.duration;
    if (delta < 0 && after.loop && duration && duration === before.duration &&
      duration - before.time + after.time > 0 && duration - before.time + after.time <= intervalMs / 1000 + 0.5) return true;
  }
  return !previous.playerError && !current.playerError && classifyViewtraderPlayer(current) === "watching" &&
    previous.required === current.required && previous.elapsed !== null && current.elapsed !== null &&
    current.elapsed > previous.elapsed;
}

export type ViewtraderPlayerState = "watching" | "validated" | "skipped" | "waiting" | "failed" | "loading" | "wrong_mode";
export function classifyViewtraderPlayer(snapshot: ViewtraderSnapshot): ViewtraderPlayerState {
  if (snapshot.surface !== "youtube" || !snapshot.dockVisible) return "loading";
  if (!snapshot.mode) return "loading";
  if (snapshot.mode && snapshot.mode !== "Watching videos") return "wrong_mode";
  if (snapshot.result === "View validated") return "validated";
  if (["Skipped", "Not validated", "Already done"].includes(snapshot.result)) return "skipped";
  if (snapshot.result === "No campaigns available right now") return "waiting";
  if (["Can't continue", "Could not start"].includes(snapshot.result)) return "failed";
  if (snapshot.elapsed !== null && snapshot.required !== null && snapshot.required > 0) return "watching";
  return "loading";
}
