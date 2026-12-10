import test from "node:test";
import assert from "node:assert/strict";
import { TokenManager } from "./solution.mjs";

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

test("10 concurrent calls trigger refreshFn only once", async () => {
  let calls = 0;
  const tm = new TokenManager(async () => {
    calls++;
    await delay(30);
    return { token: `tok_${calls}`, ttlMs: 500 };
  });
  const results = await Promise.all(Array.from({ length: 10 }, () => tm.getToken()));
  assert.equal(calls, 1);
  assert.ok(results.every((t) => t === "tok_1"));
});

test("failed refresh does not poison subsequent calls", async () => {
  let calls = 0;
  const tm = new TokenManager(async () => {
    calls++;
    await delay(15);
    if (calls === 1) throw new Error("network blip");
    return { token: "recovered", ttlMs: 500 };
  });
  await assert.rejects(() => Promise.all([tm.getToken(), tm.getToken()]));
  assert.equal(calls, 1);
  const tok = await tm.getToken();
  assert.equal(tok, "recovered");
  assert.equal(calls, 2);
});

test("invalidate forces a fresh token even during active cache", async () => {
  let calls = 0;
  const tm = new TokenManager(async () => {
    calls++;
    return { token: `v${calls}`, ttlMs: 5000 };
  });
  assert.equal(await tm.getToken(), "v1");
  tm.invalidate();
  assert.equal(await tm.getToken(), "v2");
  assert.equal(calls, 2);
});

test("expired token refreshes automatically", async () => {
  let calls = 0;
  const tm = new TokenManager(async () => {
    calls++;
    return { token: `t${calls}`, ttlMs: 30 };
  });
  assert.equal(await tm.getToken(), "t1");
  await delay(45);
  assert.equal(await tm.getToken(), "t2");
});
