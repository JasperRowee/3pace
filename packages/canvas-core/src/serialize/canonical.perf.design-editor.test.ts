import { describe, expect, it } from "vitest";
import { bigScene } from "../testing/fixtures.ts";
import { parseScene, serializeScene } from "./canonical.ts";

/**
 * Timing benchmark (not a unit test): runs in the `bench` vitest project — a later sequence group with a single
 * fork — so the full suite's parallel workers are finished and cannot inflate the measurement. It times THIS
 * process's CPU (`process.cpuUsage`; the single fork is its own process), not the wall clock: other processes
 * loading the machine only add time spent waiting for a core, which says nothing about parse / serialize cost.
 * Guarded by `vitest.config.ts` / `bench-isolation.design-editor.test.ts`.
 */
const cpuMs = (f: () => void): number => {
  const c0 = process.cpuUsage();
  f();
  const c = process.cpuUsage(c0);
  return (c.user + c.system) / 1000;
};

describe("canonical JSONL · performance", () => {
  it("5000-node scene: parse + serialize under 50 ms of CPU (three warm-ups, best of 7)", () => {
    const s = bigScene(5000);
    const text = serializeScene(s);
    for (let k = 0; k < 3; k++) serializeScene(parseScene(text).scene); // JIT warm-up, not measured
    let best = Infinity;
    for (let k = 0; k < 7; k++) best = Math.min(best, cpuMs(() => serializeScene(parseScene(text).scene)));
    console.info(`[perf] 5000-node parse+serialize best=${best.toFixed(1)}ms cpu`);
    expect(serializeScene(parseScene(text).scene)).toBe(text); // the timed work is the real round trip
    expect(best).toBeLessThan(50);
  });
});
