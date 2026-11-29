import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Origin } from "selenium-webdriver";
import sharp from "sharp";
import { createDriver } from "../automation/driver.js";
import { loadConfig } from "../automation/config.js";
import { sleep } from "../automation/runtime.js";
import type { AutomationContext } from "../automation/types.js";

const controller = new AbortController();
const configPath = resolve("config.default.ini");
const context: AutomationContext = {
  options: { siteId: "netvisiteurs", headless: false, debugScreenshots: true,
    embedToken: "local-pointer-check", runtimeRoot: resolve("release"), configPath },
  config: await loadConfig(configPath), signal: controller.signal,
  log: line => console.log(line), sleep: ms => sleep(controller.signal, ms), setDriver: () => undefined,
};
const html = (covered: boolean) => `<html><head><title>Local pointer diagnostics</title></head><body style="margin:0;height:500px;font-family:Arial">
<h1 style="position:absolute;left:80px;top:8px;font-size:20px">Local pointer diagnostics</h1>
<div id="track" style="position:absolute;left:80px;top:80px;width:280px;height:40px;background:#ddd">
<button id="handle" style="position:absolute;left:0;top:0;width:40px;height:40px">Drag</button></div>
${covered ? '<div id="overlay" style="position:absolute;left:0;top:70px;width:102px;height:60px;background:#a33;color:white">Overlapping element</div>' : ''}
<pre id="result" style="position:absolute;left:80px;top:160px"></pre><script>
const handle=document.getElementById('handle');
window.trace=[];window.dragState={started:false,held:false,travel:0,startX:0};
handle.addEventListener('mousedown',e=>{dragState.started=true;dragState.held=true;dragState.startX=e.clientX;});
for(const type of ['mousedown','mousemove','mouseup'])document.addEventListener(type,e=>{
  if(e.buttons||type!=='mousemove')trace.push({type,x:e.clientX,y:e.clientY,time:performance.now(),target:e.target.id});
  if(type==='mousemove'&&dragState.held){dragState.travel=Math.max(0,Math.min(240,e.clientX-dragState.startX));handle.style.left=dragState.travel+'px';}
  if(type==='mouseup')dragState.held=false;
  document.getElementById('result').textContent=JSON.stringify(dragState,null,2);
});
</script></body></html>`;
const driver = await createDriver(context, { protectedVisits: true });
const records: object[] = [];
const directory = resolve("output/slider-benchmark");
const cases = [
  { name: "endpoint", steps: 1, eased: false, covered: false },
  { name: "linear24", steps: 24, eased: false, covered: false },
  { name: "ease24", steps: 24, eased: true, covered: false },
  { name: "ease60", steps: 60, eased: true, covered: false },
  { name: "coveredLinear24", steps: 24, eased: false, covered: true },
  { name: "coveredEase24", steps: 24, eased: true, covered: true },
];
interface PointerEventRecord { type: string; x: number; y: number; time: number; target: string }
interface FixtureState { started: boolean; held: boolean; travel: number; startX: number }
const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : null;
};
try {
  await mkdir(directory, { recursive: true });
  for (const test of cases) {
    for (let repetition = 1; repetition <= 3; repetition += 1) {
      await driver.get(`data:text/html;charset=utf-8,${encodeURIComponent(html(test.covered))}`);
      const target = await driver.executeScript<string>("return document.elementFromPoint(100,100)?.id");
      const actions = driver.actions({ async: true }).move({ origin: Origin.VIEWPORT, x: 100, y: 100 }).press();
      for (let step = 1; step <= test.steps; step += 1) {
        const fraction = step / test.steps;
        const position = test.eased ? fraction * fraction * (3 - 2 * fraction) : fraction;
        actions.move({ origin: Origin.VIEWPORT, x: Math.round(100 + 158 * position), y: 100,
          duration: Math.round(650 * fraction) - Math.round(650 * (step - 1) / test.steps) });
      }
      await actions.release().perform();
      const result = await driver.executeScript<{ events: PointerEventRecord[]; state: FixtureState }>(
        "return {events:window.trace,state:window.dragState}");
      const viewport = await driver.executeScript("return {width:innerWidth,height:innerHeight,dpr:devicePixelRatio}");
      const moves = result.events.filter(event => event.type === "mousemove");
      const press = result.events.find(event => event.type === "mousedown")!;
      const release = result.events.find(event => event.type === "mouseup")!;
      const intervals = moves.map((point, index) => point.time - (index ? moves[index - 1].time : press.time));
      const jumps = moves.map((point, index) => Math.abs(point.x - (index ? moves[index - 1].x : press.x)));
      const record = { case: test.name, repetition, plannedSteps: test.steps, target,
        moveEvents: moves.length, actualTravel: result.state.travel, dragStarted: result.state.started,
        released: !result.state.held, elapsedMs: release.time - press.time,
        medianIntervalMs: median(intervals), maxIntervalMs: Math.max(...intervals),
        maxJumpCssPx: Math.max(...jumps), viewport, events: result.events };
      records.push(record);
      console.log(JSON.stringify({ ...record, events: undefined }));
      if (repetition === 1) {
        const image = Buffer.from(await driver.takeScreenshot(), "base64");
        await writeFile(resolve(directory, `pointer-${test.name}.png`), image);
        const metadata = await sharp(image).metadata();
        console.log(JSON.stringify({ case: test.name, screenshot: { width: metadata.width, height: metadata.height } }));
      }
      if (record.actualTravel !== (test.covered ? 0 : 158) || !record.released ||
          record.moveEvents !== test.steps || record.dragStarted === test.covered) {
        throw new Error(`Unexpected local fixture result: ${test.name}`);
      }
    }
  }
} finally {
  await writeFile(resolve(directory, "offline-pointer-events.json"), JSON.stringify({ createdAt: new Date().toISOString(),
    scope: "Synthetic local drag control only. No challenge, matching model, remote content, site login, or verification request. Personal config is not loaded.",
    cases: cases.length, repetitions: 3, records }, null, 2));
  await driver.quit();
}
