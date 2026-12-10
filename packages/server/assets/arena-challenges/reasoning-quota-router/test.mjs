import test from "node:test";
import assert from "node:assert/strict";
import { selectAccount } from "./solution.mjs";

const ACCOUNTS = [
  { id: "a_cheap_full", tier: "flagship", costPer1M: 10, fiveHourPct: 80, sevenDayPct: 70, activeRuns: 4, maxConcurrency: 4, supportsTools: true },
  { id: "b_low_quota", tier: "flagship", costPer1M: 12, fiveHourPct: 10, sevenDayPct: 60, activeRuns: 0, maxConcurrency: 4, supportsTools: true },
  { id: "c_no_tools", tier: "flagship", costPer1M: 8, fiveHourPct: 90, sevenDayPct: 90, activeRuns: 0, maxConcurrency: 4, supportsTools: false },
  { id: "d_sub_ok", tier: "sub_flagship", costPer1M: 15, fiveHourPct: 50, sevenDayPct: 50, activeRuns: 1, maxConcurrency: 3, supportsTools: true },
  { id: "e_flag_ok_1", tier: "flagship", costPer1M: 20, fiveHourPct: 60, sevenDayPct: 40, activeRuns: 1, maxConcurrency: 3, supportsTools: true },
  { id: "f_flag_ok_2", tier: "flagship", costPer1M: 20, fiveHourPct: 75, sevenDayPct: 40, activeRuns: 1, maxConcurrency: 3, supportsTools: true },
  { id: "g_value", tier: "value", costPer1M: 1, fiveHourPct: 99, sevenDayPct: 99, activeRuns: 0, maxConcurrency: 5, supportsTools: true },
];

test("filters concurrency, quota, tools, tier and picks highest 5h on cost tie", () => {
  const id = selectAccount(ACCOUNTS, { minTier: "flagship", requiresTools: true, min5h: 15, min7d: 10 });
  assert.equal(id, "f_flag_ok_2");
});

test("allows higher tier when minTier is sub_flagship and prefers lower cost", () => {
  const id = selectAccount(ACCOUNTS, { minTier: "sub_flagship", requiresTools: true, min5h: 15, min7d: 10 });
  assert.equal(id, "d_sub_ok");
});

test("when tools not required, c_no_tools wins on lowest cost", () => {
  const id = selectAccount(ACCOUNTS, { minTier: "flagship", requiresTools: false, min5h: 15, min7d: 10 });
  assert.equal(id, "c_no_tools");
});

test("returns null if no account satisfies constraints", () => {
  const id = selectAccount(ACCOUNTS, { minTier: "flagship", requiresTools: true, min5h: 95, min7d: 10 });
  assert.equal(id, null);
});

test("tie-breaks identically priced and quotaed accounts by id lexicographically", () => {
  const tied = [
    { id: "z_acc", tier: "mainstream", costPer1M: 5, fiveHourPct: 50, sevenDayPct: 50, activeRuns: 0, maxConcurrency: 2, supportsTools: true },
    { id: "a_acc", tier: "mainstream", costPer1M: 5, fiveHourPct: 50, sevenDayPct: 50, activeRuns: 0, maxConcurrency: 2, supportsTools: true },
  ];
  assert.equal(selectAccount(tied, { minTier: "value", requiresTools: false, min5h: 10, min7d: 10 }), "a_acc");
});
