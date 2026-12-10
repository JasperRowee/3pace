// SPDX-License-Identifier: MIT — 3pace replacement for `robust-predicates` (only `orient2d` is used, by delaunator).
//
// orient2d(a, b, c) > 0 ⇔ a, b, c are in clockwise order for y-down coordinates (same sign convention as the
// original): det = (ay - cy)(bx - cx) - (ax - cx)(by - cy). The float result is returned when its error bound
// proves the sign; otherwise the sign is computed exactly with BigInt (every finite double is an integer multiple
// of 2^-1074, so all products and differences are exact).

const EPSILON = 1.1102230246251565e-16;
const CCW_ERRBOUND = (3 + 16 * EPSILON) * EPSILON;
const view = new DataView(new ArrayBuffer(8));

function exact(x) {
  if (x === 0) return 0n;
  view.setFloat64(0, x);
  const hi = view.getUint32(0);
  const lo = view.getUint32(4);
  const expBits = (hi >>> 20) & 0x7ff;
  let mant = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo);
  let shift;
  if (expBits === 0) shift = 0n; // subnormal: value = mant * 2^-1074
  else {
    mant |= 1n << 52n;
    shift = BigInt(expBits - 1); // value = mant * 2^(expBits - 1075) = (mant << (expBits - 1)) * 2^-1074
  }
  const v = mant << shift;
  return hi >>> 31 ? -v : v;
}

export function orient2d(ax, ay, bx, by, cx, cy) {
  const detleft = (ay - cy) * (bx - cx);
  const detright = (ax - cx) * (by - cy);
  const det = detleft - detright;
  if (!Number.isFinite(det)) return det;
  let detsum;
  if (detleft > 0) {
    if (detright <= 0) return det;
    detsum = detleft + detright;
  } else if (detleft < 0) {
    if (detright >= 0) return det;
    detsum = -detleft - detright;
  } else {
    return det;
  }
  const errbound = CCW_ERRBOUND * detsum;
  if (det >= errbound || -det >= errbound) return det;
  const [Ax, Ay, Bx, By, Cx, Cy] = [ax, ay, bx, by, cx, cy].map(exact);
  const e = (Ay - Cy) * (Bx - Cx) - (Ax - Cx) * (By - Cy);
  return e > 0n ? Number.MIN_VALUE : e < 0n ? -Number.MIN_VALUE : 0;
}
