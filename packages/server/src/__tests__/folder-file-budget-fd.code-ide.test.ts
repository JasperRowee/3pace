import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileWithinBudget } from "../fs-ops.ts";

/**
 * Track 3 round 2 #4: the budget is enforced on the OPENED descriptor — at most budget+1 bytes are read, no matter
 * what an earlier stat said — and the WHOLE in-budget buffer is checked for binary before anything is returned.
 */
const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
function file(name: string, body: Buffer | string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "tp-budget-fd-"));
  dirs.push(d);
  const p = path.join(d, name);
  fs.writeFileSync(p, body);
  return p;
}
const withSize = (st: fs.Stats, size: number) => Object.assign(Object.create(Object.getPrototypeOf(st)), st, { size }) as fs.Stats;

describe("readFileWithinBudget · fd-bound budget", () => {
  it("a file that grew after stat (stat says 9,000, disk has 11,000; budget 10,000) is tooLarge, no text returned", () => {
    const p = file("grow.ts", "x".repeat(11_000));
    const realStat = fs.statSync;
    const realFstat = fs.fstatSync;
    // simulate the stale metadata seen before the growth landed
    vi.spyOn(fs, "statSync").mockImplementation(((target: fs.PathLike, opts?: never) => {
      const st = realStat(target, opts) as fs.Stats;
      return String(target) === p ? withSize(st, 9_000) : st;
    }) as typeof fs.statSync);
    vi.spyOn(fs, "fstatSync").mockImplementation(((fd: number, opts?: never) => withSize(realFstat(fd, opts) as fs.Stats, 9_000)) as typeof fs.fstatSync);
    const read = readFileWithinBudget(p, 10_000);
    expect(read.kind).toBe("tooLarge");
    expect(read).not.toHaveProperty("content");
  });

  it("never reads more than budget+1 bytes from the descriptor", () => {
    const p = file("huge.txt", "y".repeat(500_000));
    const realStat = fs.statSync;
    const realFstat = fs.fstatSync;
    vi.spyOn(fs, "statSync").mockImplementation(((t: fs.PathLike) => withSize(realStat(t) as fs.Stats, 1)) as never);
    vi.spyOn(fs, "fstatSync").mockImplementation(((fd: number) => withSize(realFstat(fd), 1)) as never);
    const spy = vi.spyOn(fs, "readSync");
    expect(readFileWithinBudget(p, 10_000).kind).toBe("tooLarge");
    const total = spy.mock.results.reduce((n, r) => n + (r.value as number), 0);
    expect(total).toBeLessThanOrEqual(10_001);
  });

  it("an extensionless file with a NUL after the first 8 KiB (still in budget) is binary", () => {
    const p = file("LICENSEISH", Buffer.concat([Buffer.alloc(9_000, 0x61), Buffer.from([0]), Buffer.alloc(100, 0x62)]));
    const read = readFileWithinBudget(p, 50_000);
    expect(read.kind).toBe("binary");
    expect(read).not.toHaveProperty("content");
  });

  it("plain in-budget text still comes back whole", () => {
    const p = file("ok.ts", "const foo = 1;\n".repeat(1_000));
    expect(readFileWithinBudget(p, 100_000)).toEqual({ kind: "text", content: "const foo = 1;\n".repeat(1_000), size: 15_000 });
  });
});
