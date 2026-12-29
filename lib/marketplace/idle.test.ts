import assert from "node:assert/strict";
import test from "node:test";
import { IDLE_AFTER_MS, IDLE_SLOWDOWN, createIdleTracker } from "./idle.ts";

test("polling slows down after two minutes without input and wakes once", () => {
  let now = 1_000;
  const tracker = createIdleTracker(() => now);
  let wakes = 0;
  const stop = tracker.onWake(() => void (wakes += 1));

  assert.equal(tracker.interval(30_000), 30_000);
  now += IDLE_AFTER_MS + 1;
  assert.equal(tracker.interval(30_000), 30_000 * IDLE_SLOWDOWN);

  tracker.input();
  tracker.input();
  assert.equal(wakes, 1);
  assert.equal(tracker.interval(30_000), 30_000);

  // Without anyone to refresh the page on return, never slow down.
  stop();
  now += IDLE_AFTER_MS + 1;
  assert.equal(tracker.interval(30_000), 30_000);
});
