import { describe, expect, it } from "vitest";
import { compareZ, isValidZKey, keyBetween, keysBetween } from "./fractional-index.ts";

describe("fractional index", () => {
  it("produces a key strictly between its bounds, never ending in 0", () => {
    const cases: Array<[string | null, string | null]> = [
      [null, null],
      [null, "V"],
      ["V", null],
      ["a", "b"],
      ["a", "a1"],
      ["a0V", "a1"],
      ["1", "2"],
      ["z", null],
      [null, "1"],
    ];
    for (const [a, b] of cases) {
      const k = keyBetween(a, b);
      expect(isValidZKey(k, Infinity), `${a}..${b} → ${k}`).toBe(true);
      if (a !== null) expect(k > a, `${k} > ${a}`).toBe(true);
      if (b !== null) expect(k < b, `${k} < ${b}`).toBe(true);
    }
  });

  it("rejects malformed or out-of-order bounds", () => {
    expect(() => keyBetween("b", "a")).toThrow();
    expect(() => keyBetween("a", "a")).toThrow();
    expect(() => keyBetween("a0", null)).toThrow();
    expect(() => keyBetween("a-b", null)).toThrow();
  });

  it("10 000 random insertions keep a strict total order", () => {
    let seed = 42;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const keys: string[] = [];
    for (let i = 0; i < 10_000; i++) {
      const at = Math.floor(rnd() * (keys.length + 1));
      const k = keyBetween(keys[at - 1] ?? null, keys[at] ?? null);
      keys.splice(at, 0, k);
    }
    for (let i = 1; i < keys.length; i++) expect(keys[i - 1]! < keys[i]!).toBe(true);
    expect(new Set(keys).size).toBe(keys.length);
    expect(Math.max(...keys.map((k) => k.length))).toBeLessThan(64);
  });

  it("keysBetween returns n ascending keys inside the bounds", () => {
    const ks = keysBetween("a", "b", 25);
    expect(ks).toHaveLength(25);
    for (let i = 0; i < ks.length; i++) {
      expect(ks[i]! > (ks[i - 1] ?? "a")).toBe(true);
      expect(ks[i]! < "b").toBe(true);
    }
  });

  it("compareZ orders by z then id", () => {
    const xs = [
      { z: "b", id: "nd_1" },
      { z: "a", id: "nd_9" },
      { z: "a", id: "nd_2" },
    ].sort(compareZ);
    expect(xs.map((x) => x.id)).toEqual(["nd_2", "nd_9", "nd_1"]);
  });
});
