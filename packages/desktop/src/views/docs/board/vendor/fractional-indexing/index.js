// SPDX-License-Identifier: MIT — 3pace implementation of variable-length order keys ("fractional indexing").
// Key = integer part + fraction. The integer part's first char encodes its length: "a".."z" → 2..27 chars
// (non-negative, growing), "A".."Z" → 27..2 chars (negative). The fraction is base-62 without trailing zeros.
// Keys sort lexicographically (code-unit order) in the order they were generated. Same format as the
// fractional-indexing package Excalidraw stores in `element.index`, so existing scenes stay valid.

export const BASE_62_DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

function integerLength(head) {
  if (head >= "a" && head <= "z") return head.charCodeAt(0) - 97 + 2;
  if (head >= "A" && head <= "Z") return 90 - head.charCodeAt(0) + 2;
  throw new Error(`invalid order key head: ${head}`);
}

function splitKey(key, digits) {
  const len = integerLength(key[0]);
  if (len > key.length) throw new Error(`invalid order key: ${key}`);
  const int = key.slice(0, len);
  const frac = key.slice(len);
  if (frac.endsWith(digits[0])) throw new Error(`invalid order key: ${key}`);
  return [int, frac];
}

function checkKey(key, digits) {
  if (key === `A${digits[0].repeat(26)}`) throw new Error(`invalid order key: ${key}`);
  splitKey(key, digits);
}

/** A fraction strictly between fractions `lo` and `hi` (hi === null → no upper bound). */
function between(lo, hi, digits) {
  const zero = digits[0];
  if (hi !== null && lo >= hi) throw new Error(`${lo} >= ${hi}`);
  if (lo.endsWith(zero) || (hi !== null && hi.endsWith(zero))) throw new Error("trailing zero");
  if (hi !== null) {
    let common = 0;
    while ((lo[common] ?? zero) === hi[common]) common += 1;
    if (common > 0) return hi.slice(0, common) + between(lo.slice(common), hi.slice(common), digits);
  }
  const a = lo ? digits.indexOf(lo[0]) : 0;
  const b = hi !== null ? digits.indexOf(hi[0]) : digits.length;
  if (b - a > 1) return digits[Math.round((a + b) / 2)];
  if (hi !== null && hi.length > 1) return hi.slice(0, 1);
  return digits[a] + between(lo.slice(1), null, digits);
}

function stepInteger(int, digits, dir) {
  integerLength(int[0]);
  const head = int[0];
  const body = int.slice(1).split("");
  const last = digits.length - 1;
  let carry = true;
  for (let i = body.length - 1; carry && i >= 0; i -= 1) {
    const d = digits.indexOf(body[i]) + dir;
    if (d > last) body[i] = digits[0];
    else if (d < 0) body[i] = digits[last];
    else {
      body[i] = digits[d];
      carry = false;
    }
  }
  if (!carry) return head + body.join("");
  if (dir > 0) {
    if (head === "Z") return `a${digits[0]}`;
    if (head === "z") return null;
    const next = String.fromCharCode(head.charCodeAt(0) + 1);
    if (next > "a") body.push(digits[0]);
    else body.pop();
    return next + body.join("");
  }
  if (head === "a") return `Z${digits[last]}`;
  if (head === "A") return null;
  const next = String.fromCharCode(head.charCodeAt(0) - 1);
  if (next < "Z") body.push(digits[last]);
  else body.pop();
  return next + body.join("");
}

export function generateKeyBetween(a, b, digits = BASE_62_DIGITS) {
  if (a != null) checkKey(a, digits);
  if (b != null) checkKey(b, digits);
  if (a != null && b != null && a >= b) throw new Error(`${a} >= ${b}`);
  if (a == null && b == null) return `a${digits[0]}`;
  if (a == null) {
    const [ib, fb] = splitKey(b, digits);
    if (ib === `A${digits[0].repeat(26)}`) return ib + between("", fb, digits);
    if (ib < b) return ib;
    const prev = stepInteger(ib, digits, -1);
    if (prev == null) throw new Error("cannot decrement any more");
    return prev;
  }
  const [ia, fa] = splitKey(a, digits);
  if (b == null) {
    const next = stepInteger(ia, digits, 1);
    return next == null ? ia + between(fa, null, digits) : next;
  }
  const [ib, fb] = splitKey(b, digits);
  if (ia === ib) return ia + between(fa, fb, digits);
  const next = stepInteger(ia, digits, 1);
  if (next == null) throw new Error("cannot increment any more");
  return next < b ? next : ia + between(fa, null, digits);
}

export function generateNKeysBetween(a, b, n, digits = BASE_62_DIGITS) {
  if (n === 0) return [];
  if (n === 1) return [generateKeyBetween(a, b, digits)];
  if (b == null) {
    const out = [generateKeyBetween(a, b, digits)];
    for (let i = 1; i < n; i += 1) out.push(generateKeyBetween(out[i - 1], b, digits));
    return out;
  }
  if (a == null) {
    const out = [generateKeyBetween(a, b, digits)];
    for (let i = 1; i < n; i += 1) out.push(generateKeyBetween(a, out[i - 1], digits));
    return out.reverse();
  }
  const half = Math.floor(n / 2);
  const mid = generateKeyBetween(a, b, digits);
  return [...generateNKeysBetween(a, mid, half, digits), mid, ...generateNKeysBetween(mid, b, n - half - 1, digits)];
}
