import test from "node:test";
import assert from "node:assert/strict";
import { matchesCron } from "./solution.mjs";

test("wildcard matches any UTC date", () => {
  assert.equal(matchesCron("* * * * *", new Date("2026-06-15T14:30:00Z")), true);
});

test("step and range expressions", () => {
  assert.equal(matchesCron("*/15 9-17 * * 1-5", new Date("2026-06-15T09:30:00Z")), true); // Monday
  assert.equal(matchesCron("*/15 9-17 * * 1-5", new Date("2026-06-15T09:31:00Z")), false);
  assert.equal(matchesCron("*/15 9-17 * * 1-5", new Date("2026-06-14T10:00:00Z")), false); // Sunday
});

test("sunday as 0 and 7 both match", () => {
  const sun = new Date("2026-06-14T10:00:00Z");
  assert.equal(matchesCron("0 10 * * 0", sun), true);
  assert.equal(matchesCron("0 10 * * 7", sun), true);
});

test("comma lists and range steps", () => {
  assert.equal(matchesCron("5,10,15 0-12/4 * 6 *", new Date("2026-06-01T08:10:00Z")), true);
  assert.equal(matchesCron("5,10,15 0-12/4 * 6 *", new Date("2026-06-01T09:10:00Z")), false);
});

test("invalid cron throws", () => {
  assert.throws(() => matchesCron("* * *", new Date()));
  assert.throws(() => matchesCron("65 * * * *", new Date()));
  assert.throws(() => matchesCron("* 25 * * *", new Date()));
});
