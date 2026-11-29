import { By, error as seleniumError, type WebDriver } from "selenium-webdriver";
import { sleep as pause, throwIfCancelled } from "./runtime.js";

export interface YouTubeQualityState {
  valid: boolean;
  reason: string;
  videoId: string;
  timeOrigin: number;
  player: boolean;
  settings: boolean;
  open: boolean;
  quality: boolean;
  options: number[];
  selected: number | null;
  clicked: boolean;
  videoWidth: number;
  videoHeight: number;
  playing: boolean;
}

// Resolve and activate current menu nodes in the same DOM turn. Only native UI handlers
// are used, and no menu WebElements survive YouTube's menu reconstruction.
export const YOUTUBE_QUALITY_UI = String.raw`
  const input=arguments[0], text=n=>(n?.innerText||n?.textContent||'').trim();
  const visible=n=>Boolean(n && n.getClientRects().length && !n.closest?.('[aria-hidden="true"],[inert]') &&
    (!n.checkVisibility || n.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})));
  const height=s=>{const match=s.match(/^(\d{3,4})p(?:\d{2,3})?\b/i);return match?Number(match[1]):null;};
  const state={valid:false,reason:'wrong_origin',videoId:'',timeOrigin:globalThis.performance?.timeOrigin||0,
    player:false,settings:false,open:false,quality:false,options:[],selected:null,clicked:false,
    videoWidth:0,videoHeight:0,playing:false};
  if(!['https://www.youtube.com','https://www.youtube-nocookie.com'].includes(location.origin)) return state;
  state.videoId=location.pathname==='/watch'?new URLSearchParams(location.search).get('v')||'':
    location.pathname.match(/^\/(?:embed|shorts)\/([\w-]+)/)?.[1]||'';
  state.reason='video_changed';
  if(!state.videoId || input.videoId && input.videoId!==state.videoId ||
    input.timeOrigin!==null && input.timeOrigin!==state.timeOrigin) return state;
  state.valid=true;state.reason='controls_not_ready';
  const player=document.getElementById('movie_player');
  state.player=visible(player);
  if(!state.player) return state;
  const video=player.querySelector('video');
  state.videoWidth=video?.videoWidth||0;state.videoHeight=video?.videoHeight||0;
  state.playing=Boolean(video && !video.paused && !video.ended && !video.error && video.readyState>=2);
  if(player.classList.contains('ad-showing')) {state.reason='ad_playing';return state;}
  const buttons=Array.from(player.querySelectorAll('.ytp-settings-button')).filter(visible);
  const rows=Array.from(player.querySelectorAll('.ytp-settings-menu .ytp-menuitem')).filter(visible);
  const gear=buttons.length===1?buttons[0]:null;
  state.settings=Boolean(gear);
  state.open=Boolean(gear && (gear.getAttribute('aria-expanded')==='true' || gear.getAttribute('aria-pressed')==='true') || rows.length);
  const quality=rows.filter(row=>/^(Quality|Kalite)$/i.test(text(row.querySelector('.ytp-menuitem-label'))));
  const options=rows.map(row=>({node:row,height:height(text(row.querySelector('.ytp-menuitem-label')))||height(text(row))}))
    .filter(row=>row.height!==null);
  state.quality=quality.length===1;
  state.options=options.map(row=>row.height);
  const checked=options.filter(row=>row.node.getAttribute('aria-checked')==='true');
  if(checked.length===1) state.selected=checked[0].height;
  if(!options.length && quality.length===1) state.selected=height(text(quality[0].querySelector('.ytp-menuitem-content')));
  const click=node=>{if(node && !node.disabled && node.getAttribute('aria-disabled')!=='true') {node.click();state.clicked=true;}};
  if(input.action==='open' && !state.open) click(gear);
  if(input.action==='quality' && !options.length && quality.length===1) click(quality[0]);
  if(input.action==='select') {
    const choices=options.filter(row=>row.height===input.height);
    if(choices.length===1 && choices[0].node.getAttribute('aria-checked')!=='true') click(choices[0].node);
  }
  if(input.action==='close' && state.open) click(gear);
  return state;
`;

export interface YouTubeQualityResult {
  height: number | null;
  reason: string;
  decodedWidth: number;
  decodedHeight: number;
}

export async function selectYouTubeQuality(driver: WebDriver, options: {
  height: number;
  fallbackHeight?: number;
  allowLower?: boolean;
  videoId?: string;
  signal?: AbortSignal;
  sleep?: (milliseconds: number) => Promise<void>;
}): Promise<YouTubeQualityResult> {
  const signal = options.signal ?? new AbortController().signal;
  const sleep = options.sleep ?? ((ms: number) => pause(signal, ms));
  let videoId = options.videoId, timeOrigin: number | null = null, touched = false;
  const result = (reason: string, state?: YouTubeQualityState, height: number | null = null): YouTubeQualityResult =>
    ({ height, reason, decodedWidth: state?.videoWidth ?? 0, decodedHeight: state?.videoHeight ?? 0 });
  const ui = async (action = "read", height: number | null = null) => {
    throwIfCancelled(signal);
    const state = await driver.executeScript<YouTubeQualityState>(YOUTUBE_QUALITY_UI, { action, height, videoId: videoId ?? null, timeOrigin });
    throwIfCancelled(signal);
    if (state.valid && timeOrigin === null) { timeOrigin = state.timeOrigin; videoId = state.videoId; }
    return state;
  };
  const softError = (error: unknown) => error instanceof seleniumError.StaleElementReferenceError ||
    error instanceof seleniumError.ElementClickInterceptedError || error instanceof seleniumError.ElementNotInteractableError ||
    error instanceof seleniumError.TimeoutError || error instanceof seleniumError.ScriptTimeoutError;
  try {
    throwIfCancelled(signal);
    if (!Number.isInteger(options.height) || options.height < 1) return result("invalid_target");
    const initial = await ui();
    if (!initial.valid) return result(initial.reason, initial);
    if (initial.reason === "ad_playing") return result(initial.reason, initial);
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const player = await driver.findElements(By.id("movie_player"));
        if (player.length !== 1) return result("player_not_ready");
        await driver.actions().move({ origin: player[0], x: attempt ? 5 : 0, y: attempt ? 5 : 0 }).perform();
        // The cursor can already be at the center after reload. An actual offset reveals auto-hidden controls.
        await driver.actions().move({ origin: player[0], x: attempt ? 0 : 5, y: attempt ? 0 : 5 }).perform();
        break;
      } catch (error) {
        throwIfCancelled(signal);
        if (!(error instanceof seleniumError.StaleElementReferenceError) || attempt) throw error;
        await sleep(100);
      }
    }
    const deadline = Date.now() + 6500;
    let selected: number | null = null, awaitingOptions = false;
    for (let step = 0; step < 50 && Date.now() < deadline; step++) {
      const state = await ui();
      if (!state.valid || state.reason === "ad_playing") return result(state.reason, state);
      touched = true;
      if (state.selected !== null && (selected !== null ? state.selected === selected :
        options.allowLower ? state.selected <= options.height : state.selected === options.height)) {
        return result("confirmed", state, state.selected);
      }
      if (!state.open) {
        await ui("open");
        if (selected === null) awaitingOptions = false;
      } else if (selected === null && state.options.length) {
        const choices = state.options.filter(height => options.allowLower ? height <= options.height : height === options.height)
          .sort((a, b) => b - a);
        const choice = choices[0] ?? state.options.find(height => height === options.fallbackHeight);
        if (choice === undefined) return result("quality_not_offered", state);
        const clicked = await ui("select", choice);
        if (!clicked.valid) return result(clicked.reason, clicked);
        if (clicked.clicked || clicked.selected === choice) selected = choice;
      } else if (selected === null && state.quality && !awaitingOptions) {
        const clicked = await ui("quality");
        if (!clicked.valid) return result(clicked.reason, clicked);
        awaitingOptions = clicked.clicked;
      }
      await sleep(150);
    }
    return result(selected === null ? "controls_not_ready" : "selection_not_confirmed");
  } catch (error) {
    throwIfCancelled(signal);
    if (!softError(error)) throw error;
    return result(error instanceof seleniumError.StaleElementReferenceError ? "controls_replaced" : "controls_not_ready");
  } finally {
    if (touched && !signal.aborted) {
      try { await ui("close"); }
      catch (error) { if (!softError(error)) throw error; }
    }
  }
}
