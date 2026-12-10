import { describe, expect, it } from "vitest";
import { MEDIA_JSON_MAX_DEPTH, checkMediaContentIntegrity, findDuplicateJsonKey, mediaNumberLiteralProblem, scanMediaJsonText } from "./media";

describe("mediaNumberLiteralProblem · value-exact round trip of a JSON number lexeme", () => {
  // R9: magnitude ≤ Number.MAX_SAFE_INTEGER (2^53 − 1) — every double above it is an integer outside the safe range
  const LOSSLESS = ["0", "0.0", "0e5", "1", "1.0", "100.000", "1e3", "1E+3", "1e-3", "0.1", "0.30000000000000004", "9007199254740991", "-9007199254740991", "9.007199254740991e15", "90071992547409.91e2", "5e-324", "2.2250738585072014e-308", "-1.5e-7", "1e15"];
  const LOSSY = ["9007199254740993", "0.1000000000000000000001", "1.00000000000000011", "123456789012345678901234567890", "1e400", "-1e400", "1e-400", "2e-324", "-0", "-0.0", "-0e10", "1e99999999999999999999",
    "9007199254740992", "-9007199254740992", "9.007199254740992e15", "-9.007199254740992e15", "9007199254740992.0", "1e16", "1e21", "123456789012345680000", "1.7976931348623157e308", "-1.7976931348623157e308"];
  for (const l of LOSSLESS) it(`lossless: ${l}`, () => expect(mediaNumberLiteralProblem(l)).toBeNull());
  for (const l of LOSSY) it(`lossy: ${l}`, () => expect(mediaNumberLiteralProblem(l)).toEqual(expect.any(String)));
});

describe("scanMediaJsonText · non-recursive, constant stack", () => {
  it("1 000 000 nested arrays / objects → LIMIT, no RangeError", () => {
    expect(scanMediaJsonText(`${"[".repeat(1_000_000)}${"]".repeat(1_000_000)}`)).toMatchObject({ code: "LIMIT" });
    expect(scanMediaJsonText(`${'{"k":'.repeat(1_000_000)}1${"}".repeat(1_000_000)}`)).toMatchObject({ code: "LIMIT" });
    expect(checkMediaContentIntegrity(`${"[".repeat(1_000_000)}${"]".repeat(1_000_000)}`)).toMatchObject({ ok: false, code: "LIMIT" });
  });
  it(`depth exactly ${MEDIA_JSON_MAX_DEPTH} passes the lexical limit, one more does not`, () => {
    const at = (n: number) => `${"[".repeat(n)}${"]".repeat(n)}`;
    expect(scanMediaJsonText(at(MEDIA_JSON_MAX_DEPTH))).toBeNull();
    expect(scanMediaJsonText(at(MEDIA_JSON_MAX_DEPTH + 1))).toMatchObject({ code: "LIMIT" });
  });
  it("numbers inside strings and keys are not number literals; brackets inside strings do not nest", () => {
    expect(scanMediaJsonText(`{"9007199254740993":"0.1000000000000000000001 [[[[ {{{{","a":[1,2.5,-3e2]}`)).toBeNull();
    expect(scanMediaJsonText(`{"s":"${"[".repeat(1000)}"}`)).toBeNull();
  });
  it("escaped quotes and backslashes inside strings are lexed exactly", () => {
    expect(scanMediaJsonText(String.raw`{"a":"x\"y\\","b":9007199254740993}`)).toMatchObject({ code: "BAD_VALUE" });
    expect(scanMediaJsonText(String.raw`{"a":"\\","a":1}`)).toMatchObject({ code: "BAD_JSON" });
  });
  it("findDuplicateJsonKey keeps reporting only keys (a lossy number elsewhere does not hide a duplicate)", () => {
    expect(findDuplicateJsonKey(`{"n":1e400,"a":1,"a":2}`)).toBe('"a"');
    expect(findDuplicateJsonKey(`{"n":1e400,"a":1}`)).toBeNull();
  });
});

describe("R9 · long number lexemes are checked in linear time", () => {
  const cpuMs = (f: () => void) => {
    const c0 = process.cpuUsage();
    f();
    const c = process.cpuUsage(c0);
    return (c.user + c.system) / 1000;
  };
  // finite values with long digit strings (an overflow returns early): inner / trailing zeros, long fractions
  const SHAPES: Array<[string, (n: number) => string]> = [
    ["0.1 + n zeros + 1", (n) => `0.1${"0".repeat(n)}1`],
    ["1 + n zeros + 1, scaled down", (n) => `1${"0".repeat(n)}1e-${n + 1}`],
    ["n nines, scaled down", (n) => `${"9".repeat(n)}e-${n}`],
    ["1 + n zeros, scaled down (trailing zeros)", (n) => `1${"0".repeat(n)}e-${n}`],
  ];
  // exact verdicts for long-exponent / long-zero spellings (value-equal to small numbers)
  for (const [label, lexeme, lossless] of [
    ["exponent with 40 000 leading zeros (= 10)", `1e${"0".repeat(40_000)}1`, true],
    ["fraction with 40 000 zeros, scaled up (= 1)", `0.${"0".repeat(40_000)}1e40001`, true],
    ["40 000 zeros (= 0)", `0.${"0".repeat(40_000)}`, true],
    ["underflow with 40 000-digit exponent", `1e-${"9".repeat(40_000)}`, false],
  ] as const) {
    it(`${label}: judged ${lossless ? "lossless" : "lossy"} in < 50 ms CPU`, () => {
      let out: string | null = null;
      const ms = cpuMs(() => (out = mediaNumberLiteralProblem(lexeme)));
      expect(out).toEqual(lossless ? null : expect.any(String));
      expect(ms, `${ms.toFixed(1)} ms`).toBeLessThan(50);
    });
  }
  for (const [label, make] of SHAPES) {
    it(`${label}: 40 000 digits stays fast (best of 3 CPU < 50 ms) and is judged correctly`, () => {
      const lexeme = make(40_000);
      // verdict on the 40 000-digit lexeme: only "1000…0e-n" (exactly 1) round-trips; the others need > 17 digits
      expect(mediaNumberLiteralProblem(lexeme)).toEqual(label.startsWith("1 + n zeros, scaled") ? null : expect.any(String));
      let best = Infinity;
      for (let k = 0; k < 3; k += 1) best = Math.min(best, cpuMs(() => mediaNumberLiteralProblem(lexeme)));
      expect(best, `${best.toFixed(1)} ms`).toBeLessThan(50);
    });
  }
});
