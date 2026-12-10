/**
 * SVG path data → polygons (one per subpath, implicitly closed for filling), curves flattened. Same geometry the
 * canvas uses for `new Path2D(d)` clips: absolute / relative M L H V C S Q T A Z. Pure, dependency-free.
 * Returns null on malformed data (the caller must then treat the shape as not rasterisable).
 */
export type Poly = Array<[number, number]>;

const STEPS = 16;
const MAX_POINTS = 200_000;

export function flattenPath(d: string): Poly[] | null {
  const tokens = d.match(/[MmLlHhVvCcSsQqTtAaZz]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g);
  if (!tokens) return [];
  const polys: Poly[] = [];
  let cur: Poly | null = null;
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;
  let lastCtrl: [number, number] | null = null;
  let lastCmd = "";
  let count = 0;
  let i = 0;
  let cmd = "";
  const isCmd = (t: string | undefined) => !!t && /^[A-Za-z]$/.test(t);
  const num = (): number => {
    const t = tokens[i];
    if (t === undefined || isCmd(t)) throw new Error("bad");
    i++;
    const v = Number(t);
    if (!Number.isFinite(v)) throw new Error("bad");
    return v;
  };
  const push = (px: number, py: number) => {
    if (!cur) {
      cur = [[x, y]];
      polys.push(cur);
    }
    cur.push([px, py]);
    if (++count > MAX_POINTS) throw new Error("too big");
  };
  try {
    while (i < tokens.length) {
      if (isCmd(tokens[i])) cmd = tokens[i++]!;
      else if (!cmd || cmd === "Z" || cmd === "z") throw new Error("bad");
      const rel = cmd === cmd.toLowerCase();
      const C = cmd.toUpperCase();
      const ox = rel ? x : 0;
      const oy = rel ? y : 0;
      switch (C) {
        case "M": {
          x = ox + num();
          y = oy + num();
          sx = x;
          sy = y;
          cur = [[x, y]];
          polys.push(cur);
          cmd = rel ? "l" : "L"; // implicit lineto for following pairs
          lastCtrl = null;
          break;
        }
        case "L": {
          const nx = ox + num();
          const ny = oy + num();
          push(nx, ny);
          x = nx;
          y = ny;
          lastCtrl = null;
          break;
        }
        case "H": {
          const nx = (rel ? x : 0) + num();
          push(nx, y);
          x = nx;
          lastCtrl = null;
          break;
        }
        case "V": {
          const ny = (rel ? y : 0) + num();
          push(x, ny);
          y = ny;
          lastCtrl = null;
          break;
        }
        case "C":
        case "S": {
          let c1: [number, number];
          if (C === "C") c1 = [ox + num(), oy + num()];
          else c1 = lastCtrl && /[CcSs]/.test(lastCmd) ? [2 * x - lastCtrl[0], 2 * y - lastCtrl[1]] : [x, y];
          const c2: [number, number] = [ox + num(), oy + num()];
          const e: [number, number] = [ox + num(), oy + num()];
          for (let k = 1; k <= STEPS; k++) {
            const t = k / STEPS;
            const u = 1 - t;
            push(u * u * u * x + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * e[0], u * u * u * y + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * e[1]);
          }
          lastCtrl = c2;
          [x, y] = e;
          break;
        }
        case "Q":
        case "T": {
          let c: [number, number];
          if (C === "Q") c = [ox + num(), oy + num()];
          else c = lastCtrl && /[QqTt]/.test(lastCmd) ? [2 * x - lastCtrl[0], 2 * y - lastCtrl[1]] : [x, y];
          const e: [number, number] = [ox + num(), oy + num()];
          for (let k = 1; k <= STEPS; k++) {
            const t = k / STEPS;
            const u = 1 - t;
            push(u * u * x + 2 * u * t * c[0] + t * t * e[0], u * u * y + 2 * u * t * c[1] + t * t * e[1]);
          }
          lastCtrl = c;
          [x, y] = e;
          break;
        }
        case "A": {
          let rx = Math.abs(num());
          let ry = Math.abs(num());
          const phi = (num() * Math.PI) / 180;
          const large = num() !== 0;
          const sweep = num() !== 0;
          const ex = ox + num();
          const ey = oy + num();
          if (rx === 0 || ry === 0 || (ex === x && ey === y)) {
            push(ex, ey);
          } else {
            // endpoint → centre parameterisation (SVG 1.1 F.6.5)
            const cos = Math.cos(phi);
            const sin = Math.sin(phi);
            const dx = (x - ex) / 2;
            const dy = (y - ey) / 2;
            const x1 = cos * dx + sin * dy;
            const y1 = -sin * dx + cos * dy;
            const lam = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
            if (lam > 1) {
              rx *= Math.sqrt(lam);
              ry *= Math.sqrt(lam);
            }
            const sgn = large === sweep ? -1 : 1;
            const numr = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
            const co = sgn * Math.sqrt(Math.max(0, numr / (rx * rx * y1 * y1 + ry * ry * x1 * x1)));
            const cx1 = (co * rx * y1) / ry;
            const cy1 = (-co * ry * x1) / rx;
            const cx = cos * cx1 - sin * cy1 + (x + ex) / 2;
            const cy = sin * cx1 + cos * cy1 + (y + ey) / 2;
            const ang = (ux: number, uy: number, vx: number, vy: number) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
            const t1 = ang(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry);
            let dt = ang((x1 - cx1) / rx, (y1 - cy1) / ry, (-x1 - cx1) / rx, (-y1 - cy1) / ry);
            if (!sweep && dt > 0) dt -= 2 * Math.PI;
            if (sweep && dt < 0) dt += 2 * Math.PI;
            const n = Math.max(4, Math.ceil((Math.abs(dt) / (Math.PI / 2)) * STEPS));
            for (let k = 1; k <= n; k++) {
              const t = t1 + (dt * k) / n;
              const px = rx * Math.cos(t);
              const py = ry * Math.sin(t);
              push(cos * px - sin * py + cx, sin * px + cos * py + cy);
            }
          }
          x = ex;
          y = ey;
          lastCtrl = null;
          break;
        }
        case "Z": {
          x = sx;
          y = sy;
          cur = null; // a following drawing command starts a new subpath at the start point
          lastCtrl = null;
          break;
        }
        default:
          return null;
      }
      lastCmd = cmd;
      if (C === "Z") cmd = "";
    }
  } catch {
    return null;
  }
  return polys.filter((p) => p.length >= 3);
}

/** Nonzero winding rule (canvas `clip()` / SVG default `clip-rule`). */
export function insidePolysNonzero(polys: readonly Poly[], px: number, py: number): boolean {
  let wn = 0;
  for (const p of polys) {
    for (let k = 0; k < p.length; k++) {
      const [x0, y0] = p[k]!;
      const [x1, y1] = p[(k + 1) % p.length]!;
      if (y0 <= py) {
        if (y1 > py && (x1 - x0) * (py - y0) - (px - x0) * (y1 - y0) > 0) wn++;
      } else if (y1 <= py && (x1 - x0) * (py - y0) - (px - x0) * (y1 - y0) < 0) wn--;
    }
  }
  return wn !== 0;
}
