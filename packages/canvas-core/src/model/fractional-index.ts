/**
 * Fractional indices: base-62 digit strings read as fractions 0.d1d2d3… Ordinary string comparison (ASCII order of
 * 0-9 < A-Z < a-z) is numeric order. A key never ends with "0", so there is always room between two keys.
 */
const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const BASE = DIGITS.length;
export const Z_KEY_RE = /^[0-9A-Za-z]*[1-9A-Za-z]$/;

const val = (c: string | undefined): number => (c === undefined ? 0 : DIGITS.indexOf(c));

export function isValidZKey(z: unknown, maxLen = 256): z is string {
  return typeof z === "string" && z.length > 0 && z.length <= maxLen && Z_KEY_RE.test(z);
}

/** a < b (a may be "" = 0, b null = 1) → a key strictly between. */
function midpoint(a: string, b: string | null): string {
  if (b !== null) {
    let n = 0;
    while (n < b.length && (a[n] ?? "0") === b[n]) n++;
    if (n > 0) return b.slice(0, n) + midpoint(a.slice(n), b.slice(n));
  }
  const da = val(a[0]);
  const db = b !== null ? val(b[0]) : BASE;
  if (db - da > 1) return DIGITS[Math.round((da + db) / 2)]!;
  if (b !== null && b.length > 1) return b.slice(0, 1);
  return DIGITS[da]! + midpoint(a.slice(1), null);
}

/** A key strictly between `a` and `b` (null = open end). Throws on a ≥ b or malformed keys. */
export function keyBetween(a: string | null, b: string | null): string {
  if (a !== null && !isValidZKey(a, Infinity)) throw new Error(`invalid z key: ${a}`);
  if (b !== null && !isValidZKey(b, Infinity)) throw new Error(`invalid z key: ${b}`);
  if (a !== null && b !== null && a >= b) throw new Error(`z keys out of order: ${a} >= ${b}`);
  return midpoint(a ?? "", b);
}

/** n ascending keys strictly between a and b. */
export function keysBetween(a: string | null, b: string | null, n: number): string[] {
  if (n <= 0) return [];
  if (n === 1) return [keyBetween(a, b)];
  const mid = keyBetween(a, b);
  const left = Math.floor((n - 1) / 2);
  return [...keysBetween(a, mid, left), mid, ...keysBetween(mid, b, n - 1 - left)];
}

/** Sort comparator for siblings. */
export function compareZ(a: { z: string; id: string }, b: { z: string; id: string }): number {
  return a.z < b.z ? -1 : a.z > b.z ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}
