import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The 5000-node parse + serialize threshold (50 ms) is an absolute timing: it runs in the `bench` vitest project, a
 * later sequence group with a single fork, so the parallel full suite cannot inflate it, and it times its own
 * CPU (`process.cpuUsage`, single fork = own process), so other processes loading the machine cannot either
 * (wall-clock runs measured 51–90 ms under load for ~20 ms of CPU work).
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const PERF = "packages/canvas-core/src/serialize/canonical.perf.design-editor.test.ts";

describe("timing benchmarks run isolated from the parallel suite", () => {
  it("bench project: later group, one fork, includes the design benchmark; default excludes it", async () => {
    type P = { test?: { name?: string; include?: string[]; exclude?: string[]; pool?: string; poolOptions?: { forks?: { singleFork?: boolean } }; sequence?: { groupOrder?: number } } };
    const config = (await import("../../../../vitest.config.ts")) as { default: { test?: { projects?: P[] } }; BENCH_TESTS: string[] };
    const projects = config.default.test?.projects ?? [];
    const bench = projects.find((p) => p.test?.name === "bench")?.test;
    const def = projects.find((p) => p.test?.name === "default")?.test;
    expect(bench).toBeDefined();
    expect(bench!.include).toContain(PERF);
    expect(bench!.pool).toBe("forks");
    expect(bench!.poolOptions?.forks?.singleFork).toBe(true);
    for (const p of projects) if (p.test?.name !== "bench") expect(bench!.sequence?.groupOrder ?? 0, p.test?.name).toBeGreaterThan(p.test?.sequence?.groupOrder ?? 0);
    expect(def!.exclude).toContain(PERF);
    for (const f of config.BENCH_TESTS) expect(fs.existsSync(path.join(root, f)), f).toBe(true);
  });

  // 6.2 Astra R8: a later single-fork group cannot shield the benchmark from OTHER processes on the machine (load
  // avg > 100 measured 51–90 ms wall for ~20 ms of work): it must time its own CPU, not the wall clock
  it("the benchmark measures this process's CPU time (process.cpuUsage), never wall-clock time", () => {
    const src = fs.readFileSync(path.join(root, PERF), "utf8");
    expect(src).toMatch(/process\.cpuUsage\(/);
    expect(src).not.toMatch(/performance\.now\(|Date\.now\(/);
  });

  it("the 50 ms threshold lives only in the benchmark file", () => {
    expect(fs.readFileSync(path.join(root, PERF), "utf8")).toMatch(/toBeLessThan\(50\)/);
    expect(fs.readFileSync(path.join(root, "packages/canvas-core/src/serialize/canonical.design-editor.test.ts"), "utf8")).not.toMatch(/5000-node/);
  });
});
