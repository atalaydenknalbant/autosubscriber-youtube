import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import type { WebDriver } from "selenium-webdriver";
import { YOUTUBE_QUALITY_UI } from "../youtube-quality.js";
import type { AutomationContext } from "../types.js";

export function qualityDom(heights = [720, 360, 144], initial = 360) {
  const controller = new AbortController(), actions: string[] = [], logs: string[] = [];
  let menu = false, options = false, auto = true, selected = initial, timeOrigin = 1;
  let url = new URL("https://www.youtube.com/watch?v=test");
  let ignoreSelection = false, advance = false, reload = false, staleMain = false, reads = 0;
  let revealed = true;
  const shown = { getClientRects: () => [{}], checkVisibility: () => true };
  const text = (value: () => string) => ({ get innerText() { return value(); }, get textContent() { return value(); } });
  const gear = { ...shown, disabled: false,
    getClientRects: () => revealed ? [{}] : [], checkVisibility: () => revealed,
    getAttribute: (name: string) => name === "aria-expanded" ? String(menu) : null,
    click: () => { menu = !menu; options = false; actions.push("settings"); } };
  const qualityRow = () => ({ ...shown, disabled: false,
    getAttribute: () => null,
    querySelector: (selector: string) => selector === ".ytp-menuitem-label" ? text(() => "Quality") :
      selector === ".ytp-menuitem-content" ? text(() => options && staleMain ? "Auto (360p)" : auto ? `Auto (${selected}p)` : `${selected}p`) : null,
    click: () => {
      options = true; actions.push("quality");
      if (advance) url = new URL("https://www.youtube.com/watch?v=next");
      if (reload) timeOrigin++;
    } });
  const optionRows = () => heights.map(height => ({ ...shown, disabled: false, ...text(() => `${height}p`),
    getAttribute: (name: string) => name === "aria-checked" ? String(!auto && selected === height) : null,
    querySelector: (selector: string) => selector === ".ytp-menuitem-label" ? text(() => `${height}p`) : null,
    click: () => {
      actions.push(`select:${height}`);
      if (!ignoreSelection) { selected = height; auto = false; menu = false; options = false; }
    } }));
  const video = { get videoWidth() { return Math.round(selected * 16 / 9); }, get videoHeight() { return selected; },
    paused: false, ended: false, error: null, readyState: 4 };
  const player = { ...shown, classList: { contains: () => false },
    querySelector: (selector: string) => selector === "video" ? video : null,
    querySelectorAll: (selector: string) => {
      if (selector === ".ytp-settings-button") return [gear];
      if (selector === ".ytp-settings-menu .ytp-menuitem") return !menu ? [] : options ? [qualityRow(), ...optionRows()] : [qualityRow()];
      assert.fail(`Unexpected selector ${selector}`);
    } };
  const document = { getElementById: (id: string) => id === "movie_player" ? player : null };
  const context = { options: { siteId: "viewtrader", debugScreenshots: true }, signal: controller.signal,
    log: (line: string) => { logs.push(line); }, sleep: async () => undefined } as unknown as AutomationContext;
  const driver = { executeScript: async (script: string, input: unknown) => {
    assert.equal(script, YOUTUBE_QUALITY_UI);
    reads++;
    return runInNewContext(`(function(){${script}})(input)`, { input, document, location: url, URLSearchParams, performance: { timeOrigin } });
  }, findElements: async () => [player],
    actions: () => ({ move: (point: { x?: number; y?: number }) => ({ perform: async () => {
      actions.push("hover"); if (point.x || point.y) revealed = true;
    } }) }),
  } as unknown as WebDriver;
  return { context, controller, driver, actions, logs, reads: () => reads, selected: () => selected, auto: () => auto,
    setHeights: (value: number[]) => { heights = value; },
    setUrl: (value: string) => { url = new URL(value); }, manuallySelected: (height: number) => { selected = height; auto = false; },
    ignoreSelection: () => { ignoreSelection = true; }, advance: () => { advance = true; }, reload: () => { reload = true; },
    staleMain: () => { staleMain = true; }, hideControlsUntilNudge: () => { revealed = false; } };
}
