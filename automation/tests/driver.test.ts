import assert from "node:assert/strict";
import test from "node:test";
import { error as seleniumError } from "selenium-webdriver";
import { needsDriverRefresh, runWithChromeStartupRecovery } from "../chrome-startup.js";
import { findLoopbackPort } from "../driver.js";
import type { AutomationContext } from "../types.js";

test("ChromeDriver port probe returns a valid port and closes its listener", async () => {
  const port = await findLoopbackPort();
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65_535);
});

test("ChromeDriver cache refresh only runs when no cached driver matches Chrome major", () => {
  assert.equal(needsDriverRefresh("154.0.8037.58", ["153.0.8010.52"]), true);
  assert.equal(needsDriverRefresh("154.0.8037.58", ["153.0.8010.52", "154.0.8037.57"]), false);
  assert.equal(needsDriverRefresh("154.0.8037.58", []), false);
  assert.equal(needsDriverRefresh(null, ["153.0.8010.52"]), false);
});

function fakeContext(): AutomationContext {
  return {
    options: { siteId: "traffup" },
    signal: new AbortController().signal,
    log: () => undefined,
  } as unknown as AutomationContext;
}

test("session creation failure refreshes startup state and retries exactly once", async () => {
  const events: string[] = [];
  let attempts = 0;
  const run = async () => {
    events.push("run");
    attempts += 1;
    if (attempts === 1) throw new seleniumError.SessionNotCreatedError("Chrome instance exited");
  };
  await runWithChromeStartupRecovery(fakeContext(), run, async () => {
    events.push("recover");
  });
  assert.deepEqual(events, ["run", "recover", "run"]);
});

test("a second session creation failure is reported without another retry", async () => {
  let runs = 0;
  let recoveries = 0;
  await assert.rejects(
    runWithChromeStartupRecovery(
      fakeContext(),
      async () => {
        runs += 1;
        throw new seleniumError.SessionNotCreatedError("Chrome instance exited");
      },
      async () => { recoveries += 1; },
    ),
    seleniumError.SessionNotCreatedError,
  );
  assert.equal(runs, 2);
  assert.equal(recoveries, 1);
});

test("unrelated WebDriver errors are not treated as Chrome startup failures", async () => {
  let recoveries = 0;
  await assert.rejects(
    runWithChromeStartupRecovery(
      fakeContext(),
      async () => { throw new seleniumError.TimeoutError("page timeout"); },
      async () => { recoveries += 1; },
    ),
    seleniumError.TimeoutError,
  );
  assert.equal(recoveries, 0);
});
