import test from "node:test";
import assert from "node:assert/strict";
import { BowlingGame } from "./solution.mjs";

const rollMany = (g, arr) => arr.forEach((p) => g.roll(p));

test("gutter game scores 0", () => {
  const g = new BowlingGame();
  rollMany(g, Array(20).fill(0));
  assert.equal(g.score(), 0);
});

test("all open frames", () => {
  const g = new BowlingGame();
  rollMany(g, [3, 6, 3, 6, 3, 6, 3, 6, 3, 6, 3, 6, 3, 6, 3, 6, 3, 6, 3, 6]);
  assert.equal(g.score(), 90);
});

test("spare adds next roll bonus", () => {
  const g = new BowlingGame();
  rollMany(g, [6, 4, 3, 0, ...Array(16).fill(0)]);
  assert.equal(g.score(), 16);
});

test("strike adds next two rolls bonus", () => {
  const g = new BowlingGame();
  rollMany(g, [10, 5, 3, ...Array(16).fill(0)]);
  assert.equal(g.score(), 26);
});

test("perfect game scores 300", () => {
  const g = new BowlingGame();
  rollMany(g, Array(12).fill(10));
  assert.equal(g.score(), 300);
});

test("10th frame spare gets one bonus roll", () => {
  const g = new BowlingGame();
  rollMany(g, [...Array(18).fill(0), 7, 3, 7]);
  assert.equal(g.score(), 17);
});

test("10th frame strike followed by non-strike fill balls cannot exceed 10", () => {
  const g = new BowlingGame();
  rollMany(g, [...Array(18).fill(0), 10, 6]);
  assert.throws(() => g.roll(5));
});

test("negative or >10 pins throws", () => {
  const g = new BowlingGame();
  assert.throws(() => g.roll(-1));
  assert.throws(() => g.roll(11));
});

test("two rolls in open frame exceeding 10 throws", () => {
  const g = new BowlingGame();
  g.roll(5);
  assert.throws(() => g.roll(6));
});

test("incomplete game cannot be scored", () => {
  const g = new BowlingGame();
  rollMany(g, [0, 0]);
  assert.throws(() => g.score());
});

test("cannot roll after game is over", () => {
  const g = new BowlingGame();
  rollMany(g, Array(20).fill(0));
  assert.throws(() => g.roll(0));
});
