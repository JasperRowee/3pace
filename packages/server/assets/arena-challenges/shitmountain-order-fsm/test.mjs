import test from "node:test";
import assert from "node:assert/strict";
import { OrderEngine } from "./solution.mjs";

test("basic pay and partial refund with cent precision (0.1 + 0.2)", () => {
  const e = new OrderEngine();
  e.create("o1", 0.3);
  e.pay("o1", 0.1, "k1");
  e.pay("o1", 0.2, "k2");
  assert.equal(e.get("o1").paid, 0.3);
  e.refund("o1", 0.1, "r1");
  e.refund("o1", 0.2, "r2");
  assert.equal(e.get("o1").refunded, 0.3);
  assert.equal(e.get("o1").status, "REFUNDED");
});

test("idempotent pay ignores duplicate key", () => {
  const e = new OrderEngine();
  e.create("o2", 100);
  e.pay("o2", 100, "dup_pay");
  e.pay("o2", 100, "dup_pay");
  assert.equal(e.get("o2").paid, 100);
});

test("idempotent refund ignores duplicate key", () => {
  const e = new OrderEngine();
  e.create("o3", 50);
  e.pay("o3", 50, "p1");
  e.refund("o3", 20, "dup_ref");
  e.refund("o3", 20, "dup_ref");
  assert.equal(e.get("o3").refunded, 20);
});

test("cannot over-refund beyond paid amount", () => {
  const e = new OrderEngine();
  e.create("o4", 50);
  e.pay("o4", 50, "p1");
  e.refund("o4", 30, "r1");
  assert.throws(() => e.refund("o4", 25, "r2"));
});

test("cannot pay a CANCELLED or REFUNDED order", () => {
  const e = new OrderEngine();
  e.create("o5", 20);
  e.cancel("o5");
  assert.throws(() => e.pay("o5", 20, "p1"));

  e.create("o6", 20);
  e.pay("o6", 20, "p2");
  e.refund("o6", 20, "r2");
  assert.throws(() => e.pay("o6", 10, "p3"));
});

test("cannot cancel an already PAID or REFUNDED order", () => {
  const e = new OrderEngine();
  e.create("o7", 20);
  e.pay("o7", 20, "p1");
  assert.throws(() => e.cancel("o7"));
});

test("negative or zero amounts throw", () => {
  const e = new OrderEngine();
  e.create("o8", 20);
  assert.throws(() => e.pay("o8", 0, "p0"));
  assert.throws(() => e.pay("o8", -5, "pneg"));
});
