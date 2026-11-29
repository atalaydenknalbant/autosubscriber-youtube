import assert from "node:assert/strict";
import test from "node:test";
import { formatLocalTimestamp } from "../time.js";

test("formatLocalTimestamp uses local date and time fields", () => {
  const localDate = new Date(2026, 8, 22, 17, 21, 24, 776);

  assert.equal(formatLocalTimestamp(localDate), "2026-09-22 17:21:24.776");
});
