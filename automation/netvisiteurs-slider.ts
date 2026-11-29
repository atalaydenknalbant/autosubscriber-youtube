import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Origin, error as seleniumError, type WebDriver, type WebElement } from "selenium-webdriver";
import { readNetvisiteursState } from "./netvisiteurs-state.js";
import { throwIfCancelled } from "./runtime.js";
import { sliderDragPlan, sliderPointerSteps, type SliderGeometry, type SliderPrediction } from "./slider-vision.js";
import type { AutomationContext } from "./types.js";

export interface NetvisiteursSliderLayout {
  backgroundElement: WebElement;
  geometry: SliderGeometry;
  root: SliderGeometry["background"];
  pixelRatio?: number;
}
export const READ_NETVISITEURS_SLIDER = String.raw`
  if(location.origin!=='https://www.netvisiteurs.com' || location.pathname!=='/member/visio-clic-manual.php') return null;
  if(document.getElementById('timer')?.textContent.trim()!=='0') return null;
  const allowMotionGeometry=arguments[0]===true;
  const root=document.getElementById('captcha');
  const visible=node=>Boolean(node && node.getClientRects().length &&
    (!node.checkVisibility || node.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})));
  const background=root?.querySelector('canvas:not(.block)');
  const piece=root?.querySelector('canvas.block');
  const handle=root?.querySelector('.slider');
  const track=root?.querySelector('.sliderContainer');
  const rect=node=>{const r=node.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};};
  const validRect=value=>[value.x,value.y,value.width,value.height].every(Number.isFinite)&&value.width>0&&value.height>0;
  const overlaps=(a,b)=>Math.max(0,Math.min(a.x+a.width,b.x+b.width)-Math.max(a.x,b.x))*
    Math.max(0,Math.min(a.y+a.height,b.y+b.height)-Math.max(a.y,b.y))>0;
  const adLike=node=>{
    const tag=String(node?.tagName||'').toLowerCase();
    if(['iframe','object','embed'].includes(tag)) return true;
    const attrs=[node?.id,node?.className,node?.getAttribute?.('aria-label'),node?.getAttribute?.('title')]
      .filter(value=>typeof value==='string').join(' ').toLowerCase();
    const text=String(node?.textContent||'').trim();
    return /(?:^|[\s_-])(ad|ads|advert|advertisement|banner|pub)(?:$|[\s_-])/.test(attrs) ||
      /\b(?:advertisement|advert|publicit[ée])\b/i.test(text);
  };
  const hideCoveringAds=zone=>{
    const points=[
      [zone.x+Math.min(20,zone.width/2),zone.y+zone.height/2],
      [zone.x+zone.width/2,zone.y+zone.height/2],
      [zone.x+zone.width-Math.min(20,zone.width/2),zone.y+zone.height/2],
    ];
    for(const [x,y] of points){
      let node=document.elementFromPoint(x,y), candidate=null;
      while(node && node!==document.body && node!==document.documentElement){
        const value=rect(node), isOutside=!root.contains(node)&&!node.contains(root);
        if(isOutside && overlaps(value,zone) && adLike(node) && (!candidate || value.width*value.height>candidate.area)){
          candidate={node,area:value.width*value.height};
        }
        node=node.parentElement;
      }
      if(candidate){
        candidate.node.style.setProperty('visibility','hidden','important');
        candidate.node.style.setProperty('pointer-events','none','important');
      }
    }
  };
  if(!root || !background || !piece || !handle || !track || track.classList.contains('sliderContainer_success') ||
    track.classList.contains('sliderContainer_fail') || ![root,background,piece,handle].every(visible)) return null;
  const rootRect=rect(root);
  const geometry={background:rect(background),piece:rect(piece),handle:rect(handle),track:rect(track)};
  if(allowMotionGeometry){
    if(![rootRect,geometry.background,geometry.piece,geometry.handle].every(validRect)) return null;
    return {backgroundElement:background,pixelRatio:devicePixelRatio,root:rootRect,geometry};
  }
  if(!visible(track) || !validRect(geometry.track)) return null;
  hideCoveringAds(geometry.track);
  const stableRoot=rect(root);
  const stableGeometry={background:rect(background),piece:rect(piece),handle:rect(handle),track:rect(track)};
  const travel=stableGeometry.track.width-stableGeometry.handle.width;
  const handleStartsAtTrack=Math.abs(stableGeometry.handle.x-stableGeometry.track.x)<=3;
  const handleFits=stableGeometry.handle.x>=stableGeometry.track.x-3 &&
    stableGeometry.handle.x+stableGeometry.handle.width<=stableGeometry.track.x+stableGeometry.track.width+3;
  const handleAligned=Math.abs(stableGeometry.handle.y-stableGeometry.track.y)<=Math.max(3,
    (stableGeometry.track.height-stableGeometry.handle.height)/2+3);
  const canvasAligned=Math.abs(stableGeometry.piece.x-stableGeometry.background.x)<=Math.max(8,stableGeometry.background.width*0.05) &&
    Math.abs(stableGeometry.piece.y-stableGeometry.background.y)<=Math.max(8,stableGeometry.background.height*0.05);
  if(![stableRoot,stableGeometry.background,stableGeometry.piece,stableGeometry.handle,stableGeometry.track].every(validRect) || travel<=20 ||
    !handleStartsAtTrack || !handleFits || !handleAligned || !canvasAligned) return null;
  return {backgroundElement:background,pixelRatio:devicePixelRatio,root:stableRoot,geometry:stableGeometry};
`;

export interface NetvisiteursSliderOptions {
  predict: (image: Buffer, pieceWidth: number, backgroundWidth: number) => Promise<SliderPrediction>;
  beforeDrag?: (plan: NonNullable<ReturnType<typeof sliderDragPlan>>) => Promise<boolean>;
}
export type NetvisiteursSliderOutcome = "accepted" | "rejected" | "uncertain" | "changed" | "closed" | "empty" | "not_ready";

const attemptedImages = new WeakMap<WebDriver, Set<string>>();

export async function attemptNetvisiteursSlider(context: AutomationContext, driver: WebDriver,
  options: NetvisiteursSliderOptions): Promise<NetvisiteursSliderOutcome> {
  throwIfCancelled(context.signal);
  let image: Buffer | undefined, prediction: SliderPrediction | undefined;
  const diagnostics: Record<string, unknown> = {};
  const diagnose = async (outcome: string) => {
    if (!context.options.debugScreenshots || context.signal.aborted) return;
    try {
      const directory = join(context.options.runtimeRoot, "debug_screenshots");
      await mkdir(directory, { recursive: true });
      const base = join(directory, `netvisiteurs-slider-${Date.now()}`);
      if (image) await writeFile(`${base}-puzzle.png`, image);
      await writeFile(`${base}.json`, JSON.stringify({ outcome, prediction, ...diagnostics }, null, 2));
      await writeFile(`${base}.png`, Buffer.from(await driver.takeScreenshot(), "base64"));
      context.log(`[Netvisiteurs][Slider] Diagnostics: ${base}.json`);
    } catch { context.log("[Netvisiteurs][Slider] Could not save all diagnostics", "warn"); }
  };
  try {
    await driver.switchTo().defaultContent();
    const layout = await driver.executeScript<NetvisiteursSliderLayout | null>(READ_NETVISITEURS_SLIDER);
    if (!layout) return "not_ready";
    const before = await readNetvisiteursState(driver);
    if (before.kind !== "slider") return "changed";
    image = Buffer.from(await layout.backgroundElement.takeScreenshot(true), "base64");
    const fingerprint = createHash("sha256").update(image).digest("hex");
    if (attemptedImages.get(driver)?.has(fingerprint)) {
      context.log("[Netvisiteurs][Slider] The previously submitted image has not changed; duplicate drag suppressed", "warn");
      return "rejected";
    }
    prediction = await options.predict(image, layout.geometry.piece.width, layout.geometry.background.width);
    Object.assign(diagnostics, { geometry: layout.geometry, pixelRatio: layout.pixelRatio,
      screenshotScale: prediction.width / layout.geometry.background.width });
    throwIfCancelled(context.signal);
    let plan = sliderDragPlan(prediction, layout.geometry);
    context.log(`[Netvisiteurs][Slider] Local model inference ${prediction.inferenceMs} ms; confidence ${prediction.confidence.toFixed(3)}; image offset ${prediction.offset?.toFixed(2) ?? "unknown"} px`);
    if (!plan) { await diagnose("uncertain"); return "uncertain"; }
    if (options.beforeDrag && !await options.beforeDrag(plan)) return "not_ready";
    throwIfCancelled(context.signal);
    const current = await driver.executeScript<NetvisiteursSliderLayout | null>(READ_NETVISITEURS_SLIDER);
    if (!current) return "changed";
    const currentImage = Buffer.from(await current.backgroundElement.takeScreenshot(true), "base64");
    if (createHash("sha256").update(currentImage).digest("hex") !== prediction.fingerprint) return "changed";
    plan = sliderDragPlan(prediction, current.geometry);
    if (!plan) return "changed";
    throwIfCancelled(context.signal);
    const steps = sliderPointerSteps(plan);
    diagnostics.plan = plan;
    diagnostics.pointerSteps = steps.length;
    context.log(`[Netvisiteurs][Slider] Applying model drag: ${plan.distance.toFixed(2)} CSS px in ${steps.length} pointer steps; screenshot scale ${(prediction.width / current.geometry.background.width).toFixed(2)}`);
    let released = false;
    try {
      const actions = driver.actions({ async: true })
        .move({ origin: Origin.VIEWPORT, x: Math.round(plan.from[0]), y: Math.round(plan.from[1]) })
        .press();
      // ChromeDriver sends 1 mousemove per action, regardless of its duration.
      for (const step of steps) actions.move({ origin: Origin.VIEWPORT, ...step });
      await actions.perform();
      throwIfCancelled(context.signal);
      const moved = await driver.executeScript<NetvisiteursSliderLayout | null>(READ_NETVISITEURS_SLIDER, true);
      const expectedPieceTravel = prediction.offset! * current.geometry.background.width / prediction.width;
      const relativeX = (layout: NetvisiteursSliderLayout, rect: SliderGeometry["background"]) => rect.x - layout.root.x;
      const actualPieceTravel = moved ? relativeX(moved, moved.geometry.piece) - relativeX(current, current.geometry.piece) : null;
      const actualHandleTravel = moved ? relativeX(moved, moved.geometry.handle) - relativeX(current, current.geometry.handle) : null;
      diagnostics.movement = { expectedPieceTravel, actualPieceTravel, actualHandleTravel,
        rootShift: moved ? moved.root.x - current.root.x : null };
      if (actualPieceTravel === null || actualHandleTravel === null ||
          Math.abs(actualPieceTravel - expectedPieceTravel) > 3 || Math.abs(actualHandleTravel - plan.distance) > 3) {
        context.log("[Netvisiteurs][Slider] Observed piece movement did not match the model plan; returning the handle without confirming", "warn");
        await diagnose("movement-mismatch"); return "changed";
      }
      context.log(`[Netvisiteurs][Slider] Piece moved ${actualPieceTravel.toFixed(2)} CSS px; model target ${expectedPieceTravel.toFixed(2)} CSS px`);
      throwIfCancelled(context.signal);
      const attempted = attemptedImages.get(driver) ?? new Set<string>();
      attempted.add(prediction.fingerprint);
      attemptedImages.set(driver, attempted);
      await driver.actions({ async: true }).release().perform();
      released = true;
    } finally {
      if (!released) {
        await driver.actions({ async: true }).move({ origin: Origin.VIEWPORT,
          x: Math.round(plan.from[0]), y: Math.round(plan.from[1]), duration: 100 }).release().perform().catch(() => undefined);
      }
    }
    for (let poll = 0; poll < 30; poll += 1) {
      await context.sleep(400);
      throwIfCancelled(context.signal);
      const state = await readNetvisiteursState(driver);
      if (state.kind === "watching" ||
          (state.kind === "verified" && state.snapshot.receipt && state.snapshot.receipt !== before.snapshot.receipt)) {
        context.log(`[Netvisiteurs][Slider] Accepted by the native viewer${state.snapshot.receipt ? `; provider displayed ${state.snapshot.receipt}` : "; the task advanced"}`);
        attemptedImages.delete(driver);
        await diagnose("accepted"); return "accepted";
      }
      if (state.kind === "empty") return "empty";
      if (state.snapshot.captchaFailed) { await diagnose("rejected"); return "rejected"; }
      if (state.kind === "login_required") return "changed";
    }
    context.log("[Netvisiteurs][Slider] Acceptance was not confirmed; no completion was claimed", "warn");
    await diagnose("unconfirmed"); return "rejected";
  } catch (error) {
    throwIfCancelled(context.signal);
    if (error instanceof seleniumError.NoSuchWindowError || error instanceof seleniumError.NoSuchSessionError) return "closed";
    if (error instanceof seleniumError.StaleElementReferenceError || error instanceof seleniumError.NoSuchElementError) return "changed";
    await diagnose("error"); throw error;
  }
}
