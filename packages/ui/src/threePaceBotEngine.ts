import {
  EXTRA_AVATAR_COLORS,
  GROK_COLORS,
  THREE_PACE_SHAPES,
  extraAvatarColorValue,
  type ThreePaceShape,
} from "@3pace/shared";

export type { ThreePaceShape };

export type ThreePaceFace = "sweet" | "smile" | "curious" | "wink" | "cool" | "spark";

export type ThreePaceCoreState =
  | "idle"
  | "listening"
  | "thinking"
  | "working"
  | "approval"
  | "celebrate"
  | "happy"
  | "searching"
  | "writing"
  | "queued"
  | "sleeping"
  | "alerting"
  | "handoff";

export type Quat = readonly [number, number, number, number];
export type Vec3 = readonly [number, number, number];

type Pt2 = readonly [number, number];

export const THREE_PACE_FACES: readonly ThreePaceFace[] = [
  "sweet",
  "smile",
  "curious",
  "wink",
  "cool",
  "spark",
] as const;

export const BASE_COLOR_HEX: Record<string, string> = {
  black: "#181A22",
  brown: "#936439",
  red: "#FF263C",
  orange: "#FF6700",
  yellow: "#FF9800",
  green: "#00C972",
  cyan: "#00BCA6",
  blue: "#1084FE",
  violet: "#9159FE",
  magenta: "#FF309B",
  gray: "#777777",
};

const DEFAULT_PALETTE_IDS: readonly string[] = [
  ...GROK_COLORS.filter((c) => c !== "gray"),
  ...EXTRA_AVATAR_COLORS.map((c) => c.id),
];

const THREE_PACE_SHAPE_SET = new Set<string>(THREE_PACE_SHAPES);
const SAFE_HEX_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;
const SAFE_RGB_COLOR_RE = /^rgba?\([^<>'";]+\)$/;

/* ── 1. Deterministic Seeding & Legacy Mappers ─────────────────────────── */

export function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function pickBySeed<T>(items: readonly T[], seed: string, salt = 0): T {
  const h = hashSeed(salt === 0 ? seed : `${seed}#${salt}`);
  return items[h % items.length]!;
}

/**
 * Resolves any saved or legacy `avatarShape` string to one of the 24 curated
 * `ThreePaceShape` IDs so zero existing SQLite bots ever break or render blank.
 */
export function resolveThreePaceShape(rawShape?: string | null, seed = "bot-default"): ThreePaceShape {
  const s = rawShape?.trim();
  if (s && THREE_PACE_SHAPE_SET.has(s)) {
    return s as ThreePaceShape;
  }
  if (s) {
    switch (s) {
      case "sprout":
        return "penguin";
      case "leaf":
        return "clover";
      case "cat":
        return "bear";
      case "frog":
        return "puffer";
      case "flower":
        return "blossom";
      case "starlet":
      case "star6":
      case "sparkle":
      case "starFlower":
        return "star";
      case "diamond":
      case "crystal":
      case "hexagon":
      case "hex":
        return "gem";
      case "shield":
        return "rocket";
      case "acorn":
      case "mushroom":
        return "pumpkin";
      case "trigon":
      case "wedge":
        return "onigiri";
      case "sphere":
        return "orb";
      case "pebble":
      case "blob":
      case "egg":
      case "bean":
        return "mochi";
      case "squircle":
      case "square":
      case "tablet":
      case "capsule":
      case "cylinder":
        return pickBySeed(["orb", "mochi", "gem"] as const, seed, 17);
      case "teardrop":
        return "drop";
      case "heartChubby":
        return "heart";
      case "house":
      case "dome":
      case "arch":
        return pickBySeed(["bell", "onigiri", "snowman"] as const, seed, 29);
      default:
        break;
    }
  }
  return pickBySeed(THREE_PACE_SHAPES, seed, 7);
}

export function resolveThreePaceFace(seed = "bot-default"): ThreePaceFace {
  return pickBySeed(THREE_PACE_FACES, seed, 41);
}

export function resolveColorHex(raw?: string | null): string | null {
  const c = raw?.trim();
  if (!c) return null;
  const lower = c.toLowerCase();
  return (
    BASE_COLOR_HEX[lower] ??
    extraAvatarColorValue(lower) ??
    (SAFE_HEX_COLOR_RE.test(c) || SAFE_RGB_COLOR_RE.test(c) ? c : null)
  );
}

export function resolveThreePaceColor(rawColor?: string | null, seed = "bot-default"): { color: string; ink: string } {
  const trimmed = rawColor?.trim();
  if (trimmed) {
    const hex = resolveColorHex(trimmed);
    if (hex) {
      return { color: trimmed, ink: hex };
    }
  }
  const pickedId = pickBySeed(DEFAULT_PALETTE_IDS, seed, 13);
  return {
    color: pickedId,
    ink: resolveColorHex(pickedId) ?? "#181A22",
  };
}

export function normalizeBotState(rawState?: string | null): ThreePaceCoreState {
  switch (rawState) {
    case "idle":
    case "listening":
    case "thinking":
    case "working":
    case "approval":
    case "celebrate":
    case "happy":
    case "searching":
    case "writing":
    case "queued":
    case "sleeping":
    case "alerting":
    case "handoff":
      return rawState;
    case "excited":
    case "laughing":
    case "bouncing":
      return "celebrate";
    case "proud":
    case "playful":
      return "happy";
    case "radar":
    case "curious":
    case "orbit":
      return "searching";
    case "drowsy":
    case "bored":
    case "powering-down":
      return "sleeping";
    case "angry":
    case "scared":
    case "sad":
    case "confused":
    case "suspicious":
    case "surprised":
    case "notifying":
      return "alerting";
    case "sending":
    case "receiving":
    case "uploading":
    case "dragging":
    case "waking":
      return "handoff";
    case "loading":
    case "progress":
    case "spawning":
    case "humming":
      return "working";
    case "dictating":
      return "listening";
    case "shy":
      return "queued";
    default:
      return "idle";
  }
}

/* ── 2. Quaternion & Spring Math Helpers ───────────────────────────────── */

export function quatNormalize(q: Quat): Quat {
  const len = Math.hypot(q[0], q[1], q[2], q[3]);
  if (len < 1e-8) return [0, 0, 0, 1];
  const inv = 1 / len;
  return [q[0] * inv, q[1] * inv, q[2] * inv, q[3] * inv];
}

export function quatMultiply(a: Quat, b: Quat): Quat {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

/** Composes yaw (Y), then pitch (X), then roll (Z) into a unit quaternion. */
export function quatFromEuler(yaw: number, pitch: number, roll: number): Quat {
  const hy = yaw * 0.5;
  const hp = pitch * 0.5;
  const hr = roll * 0.5;
  const qYaw: Quat = [0, Math.sin(hy), 0, Math.cos(hy)];
  const qPitch: Quat = [Math.sin(hp), 0, 0, Math.cos(hp)];
  const qRoll: Quat = [0, 0, Math.sin(hr), Math.cos(hr)];
  return quatNormalize(quatMultiply(qRoll, quatMultiply(qPitch, qYaw)));
}

export function quatSlerp(a: Quat, b: Quat, t: number): Quat {
  let dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  let bx = b[0];
  let by = b[1];
  let bz = b[2];
  let bw = b[3];
  if (dot < 0) {
    dot = -dot;
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }
  if (dot > 0.9995) {
    return quatNormalize([
      a[0] + t * (bx - a[0]),
      a[1] + t * (by - a[1]),
      a[2] + t * (bz - a[2]),
      a[3] + t * (bw - a[3]),
    ]);
  }
  const theta = Math.acos(Math.min(1, Math.max(-1, dot)));
  const sinT = Math.sin(theta);
  const w0 = Math.sin((1 - t) * theta) / sinT;
  const w1 = Math.sin(t * theta) / sinT;
  return [
    a[0] * w0 + bx * w1,
    a[1] * w0 + by * w1,
    a[2] * w0 + bz * w1,
    a[3] * w0 + bw * w1,
  ];
}

export function rotateVecByQuat(v: Vec3, q: Quat): [number, number, number] {
  const [vx, vy, vz] = v;
  const [qx, qy, qz, qw] = q;
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return [
    vx + qw * tx + (qy * tz - qz * ty),
    vy + qw * ty + (qz * tx - qx * tz),
    vz + qw * tz + (qx * ty - qy * tx),
  ];
}

export function stepSpring(
  val: number,
  vel: number,
  target: number,
  stiffness: number,
  damping: number,
  dt: number,
): [number, number] {
  const force = (target - val) * stiffness;
  const nextVel = (vel + force * dt) * Math.exp(-damping * dt);
  return [val + nextVel * dt, nextVel];
}

/* ── 3. Studio-Refined 96-Point 2D Contours & 24 Shape Specs ───────────── */

type CubicSegment = readonly [Pt2, Pt2, Pt2, Pt2];

interface BaseContourSpec {
  faceX?: number;
  faceY?: number;
  faceZ?: number;
  live?: "flame" | "ghost";
}

interface LoftSpec extends BaseContourSpec {
  kind: "loft";
  depth: number;
  center: Pt2;
  pts: Pt2[];
}

interface ExtrusionSpec extends BaseContourSpec {
  kind: "extrusion";
  halfDepth: number;
  bevel: number;
  center: Pt2;
  pts: Pt2[];
}

interface Gem3DSpec extends BaseContourSpec {
  kind: "gem3d";
  depth: number;
  center: Pt2;
  pts: Pt2[];
}

interface Puffer3DSpec extends BaseContourSpec {
  kind: "puffer3d";
}

interface RevolveSpec extends BaseContourSpec {
  kind: "revolve";
  profile: (t: number) => readonly [number, number];
}

type ContourSpec = LoftSpec | ExtrusionSpec | Gem3DSpec | Puffer3DSpec | RevolveSpec;

function sampleCubic(p0: Pt2, p1: Pt2, p2: Pt2, p3: Pt2, steps = 22): Pt2[] {
  const out: Pt2[] = [];
  for (let i = 0; i < steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    out.push([
      mt * mt * mt * p0[0] + 3 * mt * mt * t * p1[0] + 3 * mt * t * t * p2[0] + t * t * t * p3[0],
      mt * mt * mt * p0[1] + 3 * mt * mt * t * p1[1] + 3 * mt * t * t * p2[1] + t * t * t * p3[1],
    ]);
  }
  return out;
}

function resampleClosedPolygon(pts: readonly Pt2[], count = 96): Pt2[] {
  const n = pts.length;
  const dists: number[] = [0];
  let total = 0;
  for (let i = 0; i < n; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % n]!;
    total += Math.hypot(b[0] - a[0], b[1] - a[1]);
    dists.push(total);
  }
  const out: Pt2[] = [];
  let seg = 0;
  for (let k = 0; k < count; k++) {
    const target = (k / count) * total;
    while (seg < n - 1 && dists[seg + 1]! < target) seg++;
    const len = dists[seg + 1]! - dists[seg]! || 1e-6;
    const t = (target - dists[seg]!) / len;
    const a = pts[seg]!;
    const b = pts[(seg + 1) % n]!;
    out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  }
  let shoelace = 0;
  for (let i = 0; i < count; i++) {
    const a = out[i]!;
    const b = out[(i + 1) % count]!;
    shoelace += a[0] * b[1] - b[0] * a[1];
  }
  if (shoelace < 0) out.reverse();
  return out;
}

function buildBezierContour(segments: readonly CubicSegment[], count = 96): Pt2[] {
  const raw: Pt2[] = [];
  for (const s of segments) raw.push(...sampleCubic(s[0], s[1], s[2], s[3], 24));
  return resampleClosedPolygon(raw, count);
}

function buildCircleUnionContour(circles: readonly (readonly [number, number, number])[], count = 96): Pt2[] {
  const raw: Pt2[] = [];
  for (let i = 0; i < 200; i++) {
    const a = (i / 200) * Math.PI * 2 - Math.PI * 0.5;
    const dx = Math.cos(a);
    const dy = Math.sin(a);
    let lo = 0;
    let hi = 1.2;
    for (let step = 0; step < 18; step++) {
      const mid = (lo + hi) * 0.5;
      const x = mid * dx;
      const y = mid * dy;
      if (circles.some((c) => (x - c[0]) ** 2 + (y - c[1]) ** 2 <= c[2] * c[2])) lo = mid;
      else hi = mid;
    }
    raw.push([lo * dx, lo * dy]);
  }
  return resampleClosedPolygon(raw, count);
}

const SPEC_CACHE = new Map<ThreePaceShape, ContourSpec>();

function getContourSpec(shapeId: ThreePaceShape): ContourSpec {
  const cached = SPEC_CACHE.get(shapeId);
  if (cached) return cached;

  let spec: ContourSpec;
  switch (shapeId) {
    /* ── 1. CRITTERS & NATURE ── */
    case "bear":
      spec = {
        kind: "loft",
        depth: 0.76,
        center: [0, 0.14],
        faceY: 0.12,
        faceZ: 0.84,
        pts: buildBezierContour([
          [[-0.38, -0.54], [-0.54, -1.02], [-1.04, -0.8], [-0.82, -0.24]],
          [[-0.82, -0.24], [-1.0, 0.24], [-0.76, 0.9], [0, 0.9]],
          [[0, 0.9], [0.76, 0.9], [1.0, 0.24], [0.82, -0.24]],
          [[0.82, -0.24], [1.04, -0.8], [0.54, -1.02], [0.38, -0.54]],
          [[0.38, -0.54], [0.14, -0.66], [-0.14, -0.66], [-0.38, -0.54]],
        ]),
      };
      break;

    case "bunny":
      spec = {
        kind: "loft",
        depth: 0.74,
        center: [0, 0.26],
        faceY: 0.26,
        faceZ: 0.82,
        pts: buildBezierContour([
          [[-0.08, -0.34], [-0.12, -0.82], [-0.26, -1.16], [-0.46, -1.16]],
          [[-0.46, -1.16], [-0.66, -1.16], [-0.68, -0.68], [-0.56, -0.24]],
          [[-0.56, -0.24], [-0.94, 0.04], [-0.86, 0.92], [0, 0.92]],
          [[0, 0.92], [0.86, 0.92], [0.94, 0.04], [0.56, -0.22]],
          [[0.56, -0.22], [0.82, -0.64], [0.84, -1.06], [0.62, -1.12]],
          [[0.62, -1.12], [0.4, -1.16], [0.16, -0.78], [0.08, -0.34]],
          [[0.08, -0.34], [0.02, -0.36], [-0.02, -0.36], [-0.08, -0.34]],
        ]),
      };
      break;

    case "birdie":
      spec = {
        kind: "loft",
        depth: 0.78,
        center: [0, 0.12],
        faceY: 0.1,
        faceZ: 0.86,
        pts: buildBezierContour([
          [[-0.14, -0.66], [-0.12, -1.06], [0.16, -1.04], [0.12, -0.7]],
          [[0.12, -0.7], [0.32, -0.94], [0.46, -0.76], [0.34, -0.58]],
          [[0.34, -0.58], [0.82, -0.46], [0.96, 0.04], [0.92, 0.44]],
          [[0.92, 0.44], [0.86, 0.82], [0.46, 0.94], [0, 0.94]],
          [[0, 0.94], [-0.46, 0.94], [-0.86, 0.82], [-0.92, 0.44]],
          [[-0.92, 0.44], [-0.98, 0.02], [-0.78, -0.54], [-0.14, -0.66]],
        ]),
      };
      break;

    case "puffer":
      spec = {
        kind: "puffer3d",
        faceX: 0,
        faceY: 0.02,
        faceZ: 0.86,
      };
      break;

    case "penguin":
      spec = {
        kind: "loft",
        depth: 0.76,
        center: [0, 0.08],
        faceY: -0.18,
        faceZ: 0.84,
        pts: buildBezierContour([
          [[0, -0.94], [0.56, -0.94], [0.76, -0.52], [0.74, -0.18]],
          [[0.74, -0.18], [1.06, 0.02], [1.14, 0.42], [0.98, 0.56]],
          [[0.98, 0.56], [0.88, 0.62], [0.8, 0.46], [0.76, 0.34]],
          [[0.76, 0.34], [0.82, 0.68], [0.64, 0.88], [0.46, 0.9]],
          [[0.46, 0.9], [0.44, 1.0], [0.18, 1.0], [0.14, 0.9]],
          [[0.14, 0.9], [0.04, 0.92], [-0.04, 0.92], [-0.14, 0.9]],
          [[-0.14, 0.9], [-0.18, 1.0], [-0.44, 1.0], [-0.46, 0.9]],
          [[-0.46, 0.9], [-0.64, 0.88], [-0.82, 0.68], [-0.76, 0.34]],
          [[-0.76, 0.34], [-0.8, 0.46], [-0.88, 0.62], [-0.98, 0.56]],
          [[-0.98, 0.56], [-1.14, 0.42], [-1.06, 0.02], [-0.74, -0.18]],
          [[-0.74, -0.18], [-0.76, -0.52], [-0.56, -0.94], [0, -0.94]],
        ]),
      };
      break;

    case "clover": {
      const circles: [number, number, number][] = [[0, 0, 0.46]];
      for (let k = 0; k < 4; k++) {
        const a = Math.PI * 0.25 + (k * Math.PI * 2) / 4;
        circles.push([Math.cos(a) * 0.5, Math.sin(a) * 0.5, 0.48]);
      }
      spec = {
        kind: "extrusion",
        halfDepth: 0.42,
        bevel: 0.24,
        center: [0, 0],
        faceY: 0.02,
        faceZ: 0.74,
        pts: buildCircleUnionContour(circles, 96),
      };
      break;
    }

    /* ── 2. ELEMENTS & SEASONS ── */
    case "flame":
      spec = {
        kind: "loft",
        depth: 0.72,
        center: [0, 0.24],
        faceY: 0.26,
        faceZ: 0.82,
        live: "flame",
        pts: buildBezierContour([
          [[0.02, -1.1], [0.22, -0.82], [0.58, -0.46], [0.76, -0.04]],
          [[0.76, -0.04], [0.94, 0.36], [0.72, 0.94], [0, 0.94]],
          [[0, 0.94], [-0.72, 0.94], [-0.94, 0.42], [-0.82, -0.02]],
          [[-0.82, -0.02], [-0.74, -0.34], [-0.54, -0.48], [-0.44, -0.24]],
          [[-0.44, -0.24], [-0.36, -0.62], [-0.14, -0.96], [0.02, -1.1]],
        ]),
      };
      break;

    case "drop":
      spec = {
        kind: "revolve",
        faceY: 0.24,
        faceZ: 0.88,
        profile: (t) => {
          if (t <= 0.55) {
            const u = t / 0.55;
            const y = -1.04 + u * 1.24;
            const r = 0.86 * Math.pow(Math.sin(u * Math.PI * 0.5), 1.22);
            return [y, r];
          }
          const u = (t - 0.55) / 0.45;
          const a = u * Math.PI * 0.5;
          const y = 0.2 + Math.sin(a) * 0.74;
          const r = Math.cos(a) * 0.86;
          return [y, r];
        },
      };
      break;

    case "cloud": {
      const puffs: readonly (readonly [number, number, number])[] = [
        [-0.56, 0.16, 0.44],
        [-0.14, -0.22, 0.52],
        [0.36, -0.06, 0.44],
        [0.64, 0.22, 0.38],
        [0.04, 0.18, 0.44],
      ];
      const raw: Pt2[] = [];
      const N = 220;
      const cx0 = 0.02;
      const cy0 = 0.16;
      for (let i = 0; i < N; i++) {
        const a = (i / N) * Math.PI * 2 - Math.PI * 0.5;
        const dx = Math.cos(a);
        const dy = Math.sin(a);
        let lo = 0;
        let hi = 1.3;
        for (let step = 0; step < 18; step++) {
          const mid = (lo + hi) * 0.5;
          const x = cx0 + mid * dx;
          const y = cy0 + mid * dy;
          const inPuff = puffs.some((c) => (x - c[0]) ** 2 + (y - c[1]) ** 2 <= c[2] * c[2]);
          const inBase = x >= -0.56 && x <= 0.64 && y >= 0.05 && y <= 0.6;
          if (inPuff || inBase) lo = mid;
          else hi = mid;
        }
        raw.push([cx0 + lo * dx, cy0 + lo * dy]);
      }
      spec = {
        kind: "loft",
        depth: 0.72,
        center: [0.02, 0.18],
        faceX: 0,
        faceY: 0.18,
        faceZ: 0.8,
        pts: resampleClosedPolygon(raw, 96),
      };
      break;
    }

    case "blossom": {
      const circles: [number, number, number][] = [[0, 0, 0.48]];
      for (let k = 0; k < 6; k++) {
        const a = -Math.PI * 0.5 + (k * Math.PI * 2) / 6;
        circles.push([Math.cos(a) * 0.58, Math.sin(a) * 0.58, 0.42]);
      }
      spec = {
        kind: "extrusion",
        halfDepth: 0.42,
        bevel: 0.24,
        center: [0, 0],
        faceY: 0.02,
        faceZ: 0.74,
        pts: buildCircleUnionContour(circles, 96),
      };
      break;
    }

    case "pumpkin":
      spec = {
        kind: "loft",
        depth: 0.76,
        center: [0, 0.14],
        faceY: 0.16,
        faceZ: 0.84,
        pts: buildBezierContour([
          [[-0.1, -0.62], [-0.08, -1.0], [0.22, -1.0], [0.14, -0.62]],
          [[0.14, -0.62], [0.58, -0.78], [1.06, -0.44], [1.04, 0.12]],
          [[1.04, 0.12], [1.02, 0.66], [0.58, 0.94], [0.24, 0.86]],
          [[0.24, 0.86], [0.08, 0.94], [-0.08, 0.94], [-0.24, 0.86]],
          [[-0.24, 0.86], [-0.58, 0.94], [-1.02, 0.66], [-1.04, 0.12]],
          [[-1.04, 0.12], [-1.06, -0.44], [-0.58, -0.78], [-0.1, -0.62]],
        ]),
      };
      break;

    case "snowman":
      spec = {
        kind: "revolve",
        faceY: -0.22,
        faceZ: 0.64,
        profile: (t) => {
          if (t < 0.12) {
            const u = t / 0.12;
            return [-1.06 + u * 0.24, 0.34 * Math.pow(Math.sin(Math.min(1, u * 4) * Math.PI * 0.5), 0.4)];
          }
          if (t < 0.17) {
            const u = (t - 0.12) / 0.05;
            return [-0.82 + u * 0.07, 0.34 + Math.sin(u * Math.PI) * 0.22];
          }
          if (t < 0.54) {
            const u = (t - 0.17) / 0.37;
            const a = 0.22 + u * (Math.PI - 0.44);
            return [-0.22 - Math.cos(a) * 0.54, Math.sin(a) * 0.58];
          }
          const u = (t - 0.54) / 0.46;
          const a = 0.36 + u * (Math.PI - 0.36);
          return [0.46 - Math.cos(a) * 0.54, Math.sin(a) * 0.74];
        },
      };
      break;

    /* ── 3. COSMOS ── */
    case "ghost":
      spec = {
        kind: "loft",
        depth: 0.74,
        center: [0, 0.02],
        faceY: -0.06,
        faceZ: 0.82,
        live: "ghost",
        pts: buildBezierContour([
          [[0, -0.98], [0.66, -0.98], [0.88, -0.42], [0.9, 0.44]],
          [[0.9, 0.44], [0.92, 0.9], [0.64, 1.0], [0.46, 0.78]],
          [[0.46, 0.78], [0.26, 0.56], [0.18, 1.0], [0, 1.0]],
          [[0, 1.0], [-0.18, 1.0], [-0.26, 0.56], [-0.46, 0.78]],
          [[-0.46, 0.78], [-0.64, 1.0], [-0.92, 0.9], [-0.9, 0.44]],
          [[-0.9, 0.44], [-0.88, -0.42], [-0.66, -0.98], [0, -0.98]],
        ]),
      };
      break;

    case "planet":
      spec = {
        kind: "revolve",
        faceY: 0,
        faceZ: 0.84,
        profile: (t) => {
          const a = t * Math.PI;
          return [-Math.cos(a) * 0.82, Math.sin(a) * 0.82];
        },
      };
      break;

    case "star": {
      const raw: Pt2[] = [];
      for (let i = 0; i < 180; i++) {
        const a = (i / 180) * Math.PI * 2 - Math.PI * 0.5;
        const r = 0.8 + 0.19 * Math.cos(5 * (a + Math.PI * 0.5));
        raw.push([Math.cos(a) * r, Math.sin(a) * r]);
      }
      spec = {
        kind: "extrusion",
        halfDepth: 0.42,
        bevel: 0.24,
        center: [0, 0.04],
        faceY: 0.06,
        faceZ: 0.72,
        pts: resampleClosedPolygon(raw, 96),
      };
      break;
    }

    case "rocket":
      spec = {
        kind: "loft",
        depth: 0.72,
        center: [0, 0.04],
        faceY: 0.04,
        faceZ: 0.82,
        pts: buildBezierContour([
          [[0, -1.06], [0.46, -0.82], [0.68, -0.26], [0.68, 0.24]],
          [[0.68, 0.24], [0.98, 0.42], [1.04, 0.82], [0.84, 0.92]],
          [[0.84, 0.92], [0.66, 0.94], [0.54, 0.76], [0.44, 0.76]],
          [[0.44, 0.76], [0.24, 0.92], [-0.24, 0.92], [-0.44, 0.76]],
          [[-0.44, 0.76], [-0.54, 0.76], [-0.66, 0.94], [-0.84, 0.92]],
          [[-0.84, 0.92], [-1.04, 0.82], [-0.98, 0.42], [-0.68, 0.24]],
          [[-0.68, 0.24], [-0.68, -0.26], [-0.46, -0.82], [0, -1.06]],
        ]),
      };
      break;

    case "crown":
      spec = {
        kind: "extrusion",
        halfDepth: 0.42,
        bevel: 0.22,
        center: [0, 0.22],
        faceY: 0.26,
        faceZ: 0.72,
        pts: buildBezierContour([
          [[-1.04, -0.46], [-1.02, -0.72], [-0.74, -0.7], [-0.46, -0.14]],
          [[-0.46, -0.14], [-0.34, -0.12], [-0.18, -0.88], [0, -0.88]],
          [[0, -0.88], [0.18, -0.88], [0.34, -0.12], [0.46, -0.14]],
          [[0.46, -0.14], [0.74, -0.7], [1.02, -0.72], [1.04, -0.46]],
          [[1.04, -0.46], [0.94, 0.08], [0.84, 0.56], [0.68, 0.72]],
          [[0.68, 0.72], [0.36, 0.82], [-0.36, 0.82], [-0.68, 0.72]],
          [[-0.68, 0.72], [-0.84, 0.56], [-0.94, 0.08], [-1.04, -0.46]],
        ]),
      };
      break;

    case "orb":
      spec = {
        kind: "revolve",
        faceY: 0,
        faceZ: 0.9,
        profile: (t) => {
          const a = t * Math.PI;
          return [-Math.cos(a) * 0.88, Math.sin(a) * 0.88];
        },
      };
      break;

    /* ── 4. TREATS & ICONS ── */
    case "mochi":
      spec = {
        kind: "revolve",
        faceY: 0.12,
        faceZ: 0.96,
        profile: (t) => {
          const a = t * Math.PI;
          const y = -Math.cos(a) * 0.8 + 0.12;
          const r = Math.sin(a) * 0.96 * (0.94 + 0.15 * Math.pow(t, 1.3));
          return [y, r];
        },
      };
      break;

    case "heart":
      spec = {
        kind: "loft",
        depth: 0.72,
        center: [0, 0.04],
        faceY: 0.04,
        faceZ: 0.8,
        pts: buildBezierContour([
          [[0, -0.52], [-0.34, -1.04], [-1.04, -0.84], [-0.98, -0.14]],
          [[-0.98, -0.14], [-0.94, 0.42], [-0.32, 0.88], [0, 0.96]],
          [[0, 0.96], [0.32, 0.88], [0.94, 0.42], [0.98, -0.14]],
          [[0.98, -0.14], [1.04, -0.84], [0.34, -1.04], [0, -0.52]],
        ]),
      };
      break;

    case "onigiri":
      spec = {
        kind: "loft",
        depth: 0.74,
        center: [0, 0.18],
        faceY: 0.16,
        faceZ: 0.82,
        pts: buildBezierContour([
          [[0, -0.96], [0.44, -0.96], [0.96, 0.18], [0.94, 0.64]],
          [[0.94, 0.64], [0.9, 0.96], [-0.9, 0.96], [-0.94, 0.64]],
          [[-0.94, 0.64], [-0.96, 0.18], [-0.44, -0.96], [0, -0.96]],
        ]),
      };
      break;

    case "candy": {
      const basePts = buildBezierContour(
        [
          [[-0.48, -0.22], [-0.4, -0.68], [0.4, -0.68], [0.48, -0.22]],
          [[0.48, -0.22], [0.64, -0.34], [0.88, -0.58], [1.02, -0.44]],
          [[1.02, -0.44], [1.1, -0.34], [0.96, -0.18], [1.04, 0]],
          [[1.04, 0], [0.96, 0.18], [1.1, 0.34], [1.02, 0.44]],
          [[1.02, 0.44], [0.88, 0.58], [0.64, 0.34], [0.48, 0.22]],
          [[0.48, 0.22], [0.4, 0.68], [-0.4, 0.68], [-0.48, 0.22]],
          [[-0.48, 0.22], [-0.64, 0.34], [-0.88, 0.58], [-1.02, 0.44]],
          [[-1.02, 0.44], [-1.1, 0.34], [-0.96, 0.18], [-1.04, 0]],
          [[-1.04, 0], [-0.96, -0.18], [-1.1, -0.34], [-1.02, -0.44]],
          [[-1.02, -0.44], [-0.88, -0.58], [-0.64, -0.34], [-0.48, -0.22]],
        ],
        104,
      );
      const ang = -0.42;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const tilted: Pt2[] = basePts.map(([x, y]) => [x * ca - y * sa, x * sa + y * ca]);
      spec = {
        kind: "loft",
        depth: 0.72,
        center: [0, 0],
        faceY: 0.02,
        faceZ: 0.78,
        pts: tilted,
      };
      break;
    }

    case "bell":
      spec = {
        kind: "revolve",
        faceY: 0.04,
        faceZ: 0.8,
        profile: (t) => {
          if (t < 0.09) {
            const u = t / 0.09;
            return [-1.02 + u * 0.16, 0.16 * Math.sin(u * Math.PI * 0.62)];
          }
          if (t < 0.44) {
            const u = (t - 0.09) / 0.35;
            const a = u * Math.PI * 0.5;
            const y = -0.86 + (1 - Math.cos(a)) * 0.68;
            const r = 0.12 + Math.sin(a) * 0.56;
            return [y, r];
          }
          if (t < 0.76) {
            const u = (t - 0.44) / 0.32;
            const y = -0.18 + u * 0.78;
            const flare = Math.pow(u, 2.2) * 0.28;
            return [y, 0.68 + flare];
          }
          if (t < 0.82) {
            const u = (t - 0.76) / 0.06;
            return [0.6 + u * 0.06, 0.96 - u * 0.72];
          }
          const u = (t - 0.82) / 0.18;
          const a = u * Math.PI;
          return [0.66 + u * 0.32, 0.25 * Math.sin(a * 0.86 + 0.14)];
        },
      };
      break;

    case "gem":
      spec = {
        kind: "gem3d",
        depth: 0.88,
        center: [0, 0],
        faceY: 0,
        faceZ: 0.9,
        pts: buildBezierContour([
          [[0, -1.0], [0.22, -1.0], [0.98, -0.22], [0.98, 0]],
          [[0.98, 0], [0.98, 0.22], [0.22, 1.0], [0, 1.0]],
          [[0, 1.0], [-0.22, 1.0], [-0.98, 0.22], [-0.98, 0]],
          [[-0.98, 0], [-0.98, -0.22], [-0.22, -1.0], [0, -1.0]],
        ]),
      };
      break;
  }

  SPEC_CACHE.set(shapeId, spec);
  return spec;
}

/* ── 4. Full-Depth 3D Solid Mesh Builder (Cached) ──────────────────────── */

interface SolidCap {
  indices: number[];
  nx: number;
  ny: number;
  nz: number;
}

interface SolidMesh {
  spec: ContourSpec;
  verts: Vec3[];
  quads: readonly [number, number, number, number][];
  caps: SolidCap[];
  projX: Float32Array;
  projY: Float32Array;
}

const SOLID_MESH_CACHE = new Map<ThreePaceShape, SolidMesh>();

function buildSolidMesh(shapeId: ThreePaceShape): SolidMesh {
  const cached = SOLID_MESH_CACHE.get(shapeId);
  if (cached) return cached;

  const spec = getContourSpec(shapeId);
  const verts: Vec3[] = [];
  const quads: [number, number, number, number][] = [];
  const caps: SolidCap[] = [];

  if (spec.kind === "loft" || spec.kind === "extrusion" || spec.kind === "gem3d") {
    const pts = spec.pts;
    const M = pts.length;
    const [cx, cy] = spec.center;

    const ringsSpec: { z: number; s: number }[] = [];
    if (spec.kind === "loft") {
      const R = 12;
      const halfD = spec.depth;
      for (let k = 0; k <= R; k++) {
        const ang = (k / R) * Math.PI;
        const z = Math.cos(ang) * halfD;
        const s = Math.max(0.06, Math.pow(Math.sin(ang), 0.72));
        ringsSpec.push({ z, s });
      }
    } else if (spec.kind === "gem3d") {
      const d = spec.depth;
      ringsSpec.push({ z: d, s: 0.42 });
      ringsSpec.push({ z: d * 0.72, s: 0.68 });
      ringsSpec.push({ z: d * 0.32, s: 0.94 });
      ringsSpec.push({ z: 0, s: 1.0 });
      ringsSpec.push({ z: -d * 0.32, s: 0.92 });
      ringsSpec.push({ z: -d * 0.72, s: 0.62 });
      ringsSpec.push({ z: -d, s: 0.34 });
    } else {
      const hd = spec.halfDepth;
      const b = spec.bevel;
      ringsSpec.push({ z: hd + b, s: 0.72 });
      ringsSpec.push({ z: hd + b * 0.78, s: 0.86 });
      ringsSpec.push({ z: hd + b * 0.42, s: 0.96 });
      ringsSpec.push({ z: hd, s: 1.0 });
      ringsSpec.push({ z: -hd, s: 1.0 });
      ringsSpec.push({ z: -hd - b * 0.42, s: 0.96 });
      ringsSpec.push({ z: -hd - b * 0.78, s: 0.86 });
      ringsSpec.push({ z: -hd - b, s: 0.72 });
    }

    const Rcount = ringsSpec.length;
    for (let r = 0; r < Rcount; r++) {
      const { z, s } = ringsSpec[r]!;
      for (let i = 0; i < M; i++) {
        const p = pts[i]!;
        verts.push([cx + (p[0] - cx) * s, cy + (p[1] - cy) * s, z]);
      }
    }

    for (let r = 0; r < Rcount - 1; r++) {
      const r0 = r * M;
      const r1 = (r + 1) * M;
      for (let i = 0; i < M; i++) {
        const j = (i + 1) % M;
        quads.push([r0 + i, r1 + i, r1 + j, r0 + j]);
      }
    }

    const frontCap: number[] = [];
    const backCap: number[] = [];
    const lastBase = (Rcount - 1) * M;
    for (let i = 0; i < M; i++) {
      frontCap.push(i);
      backCap.push(lastBase + (M - 1 - i));
    }
    caps.push({ indices: frontCap, nx: 0, ny: 0, nz: 1 });
    caps.push({ indices: backCap, nx: 0, ny: 0, nz: -1 });
  } else if (spec.kind === "puffer3d") {
    const LAT = 20;
    const LON = 32;
    const rx = 0.85;
    const ry = 0.78;
    const rz = 0.82;
    for (let r = 0; r <= LAT; r++) {
      const theta = (r / LAT) * Math.PI;
      const sinT = Math.sin(theta);
      const cosT = Math.cos(theta);
      for (let i = 0; i < LON; i++) {
        const phi = (i / LON) * Math.PI * 2;
        verts.push([sinT * Math.cos(phi) * rx, -cosT * ry, sinT * Math.sin(phi) * rz]);
      }
    }
    for (let r = 0; r < LAT; r++) {
      const r0 = r * LON;
      const r1 = (r + 1) * LON;
      for (let i = 0; i < LON; i++) {
        const j = (i + 1) % LON;
        quads.push([r0 + i, r0 + j, r1 + j, r1 + i]);
      }
    }

    const addCuteSpike = (dx: number, dy: number, dz: number, tipScale = 1.15, coneBaseR = 0.145) => {
      const ref: Vec3 = Math.abs(dy) < 0.9 ? [0, 1, 0] : [1, 0, 0];
      let ux = dy * ref[2] - dz * ref[1];
      let uy = dz * ref[0] - dx * ref[2];
      let uz = dx * ref[1] - dy * ref[0];
      const uLen = Math.hypot(ux, uy, uz) || 1;
      ux /= uLen;
      uy /= uLen;
      uz /= uLen;
      const vx = dy * uz - dz * uy;
      const vy = dz * ux - dx * uz;
      const vz = dx * uy - dy * ux;

      const baseIdx = verts.length;
      const SIDES = 6;
      const bx = dx * rx * 0.9;
      const by = dy * ry * 0.9;
      const bz = dz * rz * 0.9;
      const mx = dx * rx * (tipScale - 0.04);
      const my = dy * ry * (tipScale - 0.04);
      const mz = dz * rz * (tipScale - 0.04);
      for (let s = 0; s < SIDES; s++) {
        const a = (s / SIDES) * Math.PI * 2;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        verts.push([
          bx + (ux * ca + vx * sa) * coneBaseR,
          by + (uy * ca + vy * sa) * coneBaseR,
          bz + (uz * ca + vz * sa) * coneBaseR,
        ]);
      }
      const midIdx = verts.length;
      const capR = coneBaseR * 0.36;
      for (let s = 0; s < SIDES; s++) {
        const a = (s / SIDES) * Math.PI * 2;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        verts.push([
          mx + (ux * ca + vx * sa) * capR,
          my + (uy * ca + vy * sa) * capR,
          mz + (uz * ca + vz * sa) * capR,
        ]);
      }
      const tipIdx = verts.length;
      verts.push([dx * rx * tipScale, dy * ry * tipScale, dz * rz * tipScale]);
      for (let s = 0; s < SIDES; s++) {
        const nxt = (s + 1) % SIDES;
        quads.push([baseIdx + s, baseIdx + nxt, midIdx + nxt, midIdx + s]);
        quads.push([midIdx + s, midIdx + nxt, tipIdx, tipIdx]);
      }
    };

    // Ring 1 (Z=0 silhouette ring): 10 symmetric spikes
    for (let k = 0; k < 10; k++) {
      const a = (k / 10) * Math.PI * 2 + Math.PI / 10;
      addCuteSpike(Math.cos(a), Math.sin(a), 0, 1.15, 0.11);
    }
    // Ring 2 (mid-back z = -0.52): 8 symmetric spikes
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      const r2 = Math.sqrt(1 - 0.52 * 0.52);
      addCuteSpike(Math.cos(a) * r2, Math.sin(a) * r2, -0.52, 1.15, 0.11);
    }
    // Ring 3 (mid-front z = +0.52): 6 symmetric spikes
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2 + Math.PI / 6;
      const r2 = Math.sqrt(1 - 0.52 * 0.52);
      addCuteSpike(Math.cos(a) * r2, Math.sin(a) * r2, 0.52, 1.13, 0.1);
    }

    // Rear (-z) tail fin: hidden at yaw=0, pops out when turning or spinning 360°
    const tBase = verts.length;
    const finPts: Vec3[] = [
      [-0.06, -0.14, -0.74], [0.06, -0.14, -0.74],
      [0.05, -0.44, -1.16], [-0.05, -0.44, -1.16],
      [-0.05, 0.44, -1.16], [0.05, 0.44, -1.16],
      [0.06, 0.14, -0.74], [-0.06, 0.14, -0.74],
    ];
    for (const p of finPts) verts.push(p);
    quads.push([tBase + 1, tBase + 2, tBase + 5, tBase + 6]);
    quads.push([tBase + 0, tBase + 7, tBase + 4, tBase + 3]);
    quads.push([tBase + 0, tBase + 3, tBase + 2, tBase + 1]);
    quads.push([tBase + 3, tBase + 4, tBase + 5, tBase + 2]);
    quads.push([tBase + 7, tBase + 6, tBase + 5, tBase + 4]);
  } else if (spec.kind === "revolve") {
    const LAT = 24;
    const LON = 40;
    for (let r = 0; r <= LAT; r++) {
      const t = r / LAT;
      const [y, rad] = spec.profile(t);
      for (let i = 0; i < LON; i++) {
        const phi = (i / LON) * Math.PI * 2;
        verts.push([Math.cos(phi) * rad, y, Math.sin(phi) * rad]);
      }
    }
    for (let r = 0; r < LAT; r++) {
      const r0 = r * LON;
      const r1 = (r + 1) * LON;
      for (let i = 0; i < LON; i++) {
        const j = (i + 1) % LON;
        quads.push([r0 + i, r0 + j, r1 + j, r1 + i]);
      }
    }
  }

  const mesh: SolidMesh = {
    spec,
    verts,
    quads,
    caps,
    projX: new Float32Array(verts.length),
    projY: new Float32Array(verts.length),
  };
  SOLID_MESH_CACHE.set(shapeId, mesh);
  return mesh;
}

export function buildMesh3D(shapeId: ThreePaceShape): Vec3[] {
  return buildSolidMesh(shapeId).verts;
}

/* ── 5. Zero-Jitter 3D Projection, Planet Ring & Rocket Flame ──────────── */

export interface BotPose {
  yaw: number;
  pitch: number;
  roll: number;
  scaleX: number;
  scaleY: number;
  offsetX: number;
  offsetY: number;
  scale: number;
  eyeLeadX: number;
  eyeLeadY: number;
}

const ANCHOR_Y = 0.88;
const CAM_D = 4.2;
const RAD_BASE = 32.5;

function rotate3D(
  x: number,
  y: number,
  z: number,
  yaw: number,
  pitch: number,
  roll: number,
): [number, number, number] {
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const x1 = x * cy + z * sy;
  const z1 = -x * sy + z * cy;
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const y2 = y * cp - z1 * sp;
  const z2 = y * sp + z1 * cp;
  const cr = Math.cos(roll);
  const sr = Math.sin(roll);
  return [x1 * cr - y2 * sr, x1 * sr + y2 * cr, z2];
}

function projectPoint3D(
  x: number,
  y: number,
  z: number,
  pose: BotPose,
): { px: number; py: number; nz: number; persp: number } {
  const qx = x * pose.scaleX;
  const qy = ANCHOR_Y + (y - ANCHOR_Y) * pose.scaleY;
  const qz = z * pose.scaleX;
  const [rx, ry, rz] = rotate3D(qx, qy, qz, pose.yaw, pose.pitch, pose.roll);
  const persp = CAM_D / (CAM_D - rz);
  return {
    px: 50 + pose.offsetX + rx * persp * RAD_BASE * pose.scale,
    py: 53 + pose.offsetY + ry * persp * RAD_BASE * pose.scale,
    nz: rz,
    persp,
  };
}

export function projectSolidPath(shapeId: ThreePaceShape, pose: BotPose, liveTime = 0): string {
  const mesh = buildSolidMesh(shapeId);
  const { spec, verts, quads, caps, projX, projY } = mesh;
  const radScale = RAD_BASE * pose.scale;
  const cx = 50 + pose.offsetX;
  const cy = 53 + pose.offsetY;

  const cyaw = Math.cos(pose.yaw);
  const syaw = Math.sin(pose.yaw);
  const cpitch = Math.cos(pose.pitch);
  const spitch = Math.sin(pose.pitch);
  const croll = Math.cos(pose.roll);
  const sroll = Math.sin(pose.roll);
  const liveMode = spec.live;

  for (let i = 0; i < verts.length; i++) {
    const v = verts[i]!;
    let vx = v[0];
    let vy = v[1];
    let vz = v[2];

    if (liveMode === "flame" && vy < 0.25) {
      const h = Math.max(0, (0.25 - vy) / 1.35);
      const h2 = h * h;
      vx += Math.sin(liveTime * 5.2 - vy * 2.6) * 0.16 * h2;
      vy -= Math.sin(liveTime * 6.8 + vx * 2.0) * 0.08 * h2;
      vz += Math.cos(liveTime * 4.4 - vy * 2.2) * 0.08 * h2;
    } else if (liveMode === "ghost" && vy > 0.18) {
      const w = Math.max(0, (vy - 0.18) / 0.82);
      const w2 = w * w;
      vy += Math.sin(liveTime * 4.6 + vx * 4.2) * 0.12 * w2;
      vx += Math.cos(liveTime * 3.4 + vy * 2.2) * 0.06 * w2;
    }

    const qx = vx * pose.scaleX;
    const qy = ANCHOR_Y + (vy - ANCHOR_Y) * pose.scaleY;
    const qz = vz * pose.scaleX;
    const x1 = qx * cyaw + qz * syaw;
    const z1 = -qx * syaw + qz * cyaw;
    const y2 = qy * cpitch - z1 * spitch;
    const z2 = qy * spitch + z1 * cpitch;
    const rx = x1 * croll - y2 * sroll;
    const ry = x1 * sroll + y2 * croll;
    const persp = CAM_D / (CAM_D - z2);
    projX[i] = cx + rx * persp * radScale;
    projY[i] = cy + ry * persp * radScale;
  }

  const parts: string[] = [];
  for (let c = 0; c < caps.length; c++) {
    const cap = caps[c]!;
    const [, , nz] = rotate3D(cap.nx, cap.ny, cap.nz, pose.yaw, pose.pitch, pose.roll);
    if (nz > -0.06) {
      const idx = cap.indices;
      let s = `M${projX[idx[0]!]!.toFixed(1)} ${projY[idx[0]!]!.toFixed(1)}`;
      for (let k = 1; k < idx.length; k++) {
        s += `L${projX[idx[k]!]!.toFixed(1)} ${projY[idx[k]!]!.toFixed(1)}`;
      }
      parts.push(`${s}Z`);
    }
  }

  for (let q = 0; q < quads.length; q++) {
    const [a, b, c, d] = quads[q]!;
    const ax = projX[a]!;
    const ay = projY[a]!;
    const bx = projX[b]!;
    const by = projY[b]!;
    const cx2 = projX[c]!;
    const cy2 = projY[c]!;
    const dx = projX[d]!;
    const dy = projY[d]!;
    const cross =
      (bx - ax) * (cy2 - ay) - (by - ay) * (cx2 - ax) +
      (cx2 - ax) * (dy - ay) - (cy2 - ay) * (dx - ax);
    if (cross > -0.08) {
      parts.push(
        `M${ax.toFixed(1)} ${ay.toFixed(1)}L${bx.toFixed(1)} ${by.toFixed(1)}L${cx2.toFixed(1)} ${cy2.toFixed(1)}L${dx.toFixed(1)} ${dy.toFixed(1)}Z`,
      );
    }
  }

  return parts.join("");
}

export function projectSilhouettePath(shapeId: ThreePaceShape, pose: BotPose): string {
  return projectSolidPath(shapeId, pose, 0.4);
}

function projectPlanetRingPaths(pose: BotPose): { back: string; front: string } {
  const steps = 44;
  const tiltX = 0.4;
  const tiltZ = -0.3;
  const backSegs: string[] = [];
  const frontSegs: string[] = [];
  const pts: { px: number; py: number; nz: number; persp: number }[] = [];

  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    const rx0 = Math.cos(a) * 1.32;
    const rz0 = Math.sin(a) * 1.32;
    const ry1 = -rz0 * Math.sin(tiltX) + 0.14;
    const rz1 = rz0 * Math.cos(tiltX);
    const rx2 = rx0 * Math.cos(tiltZ) - ry1 * Math.sin(tiltZ);
    const ry2 = rx0 * Math.sin(tiltZ) + ry1 * Math.cos(tiltZ);
    pts.push(projectPoint3D(rx2, ry2, rz1, pose));
  }

  const buildPath = (arr: { px: number; py: number }[]): string => {
    if (arr.length < 2) return "";
    let d = `M${arr[0]!.px.toFixed(1)} ${arr[0]!.py.toFixed(1)}`;
    for (let i = 1; i < arr.length; i++) {
      d += `L${arr[i]!.px.toFixed(1)} ${arr[i]!.py.toFixed(1)}`;
    }
    return d;
  };

  let curBack: { px: number; py: number }[] = [];
  let curFront: { px: number; py: number }[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    if (p.nz < 0) {
      curBack.push(p);
      if (curFront.length > 0) {
        curFront.push(p);
        frontSegs.push(buildPath(curFront));
        curFront = [];
      }
    } else {
      curFront.push(p);
      if (curBack.length > 0) {
        curBack.push(p);
        backSegs.push(buildPath(curBack));
        curBack = [];
      }
    }
  }
  if (curBack.length > 1) backSegs.push(buildPath(curBack));
  if (curFront.length > 1) frontSegs.push(buildPath(curFront));
  return { back: backSegs.join(" "), front: frontSegs.join(" ") };
}

function renderPlanetRings(pose: BotPose, color: string): { back: string; front: string } {
  const r = projectPlanetRingPaths(pose);
  const sw = (5.2 * pose.scale).toFixed(2);
  const back = r.back
    ? `<path d="${r.back}" fill="none" stroke="${color}" stroke-width="${sw}" stroke-linecap="round" />`
    : "";
  const front = r.front
    ? `<path d="${r.front}" fill="none" stroke="${color}" stroke-width="${sw}" stroke-linecap="round" />`
    : "";
  return { back, front };
}

function projectRocketFlame(
  pose: BotPose,
  lt: number,
  effectiveState: ThreePaceCoreState,
  pokeTimer: number,
): { d: string; opacity: number } {
  const cycle = (lt % 3.4) / 3.4;
  const burst =
    effectiveState === "happy" ||
    effectiveState === "celebrate" ||
    effectiveState === "working" ||
    effectiveState === "writing" ||
    pokeTimer > 0
      ? 1
      : cycle < 0.32
        ? Math.sin((cycle / 0.32) * Math.PI)
        : 0;

  if (burst <= 0.04) return { d: "", opacity: 0 };

  const flicker = 0.85 + 0.28 * Math.sin(lt * 26);
  const sway = Math.sin(lt * 18) * 0.08;
  const len = (0.48 + 0.28 * burst) * flicker;
  const baseL = projectPoint3D(-0.22, 0.84, 0, pose);
  const baseR = projectPoint3D(0.22, 0.84, 0, pose);
  const tip = projectPoint3D(sway, 0.86 + len, 0, pose);
  const midL = projectPoint3D(-0.26 + sway * 0.4, 0.86 + len * 0.48, 0, pose);
  const midR = projectPoint3D(0.26 + sway * 0.4, 0.86 + len * 0.48, 0, pose);
  const d =
    `M${baseL.px.toFixed(1)} ${baseL.py.toFixed(1)} ` +
    `Q${midL.px.toFixed(1)} ${midL.py.toFixed(1)} ${tip.px.toFixed(1)} ${tip.py.toFixed(1)} ` +
    `Q${midR.px.toFixed(1)} ${midR.py.toFixed(1)} ${baseR.px.toFixed(1)} ${baseR.py.toFixed(1)} Z`;
  return { d, opacity: 0.72 * burst };
}

/* ── 6. Refined Optical Faces (Clean, Symmetric, Expressive) ───────────── */

function getFaceMarkup(
  faceType: ThreePaceFace,
  state: ThreePaceCoreState,
): { eyeL: string; eyeR: string; mouth: string } {
  const c = state === "approval" ? "#FDE68A" : "#FFFFFF";
  let eyeL: string;
  let eyeR: string;
  let mouth = "";

  if (state === "happy" || state === "celebrate") {
    eyeL = `<path d="M-5.2 1.6 C-3 -4.6 3 -4.6 5.2 1.6" fill="none" stroke="${c}" stroke-width="3.6" stroke-linecap="round" />`;
    eyeR = eyeL;
    mouth = `<path d="M-4.0 -0.6 C-1.8 3.6 1.8 3.6 4.0 -0.6" fill="none" stroke="${c}" stroke-width="2.6" stroke-linecap="round" />`;
  } else if (state === "sleeping") {
    eyeL = `<path d="M-5.0 -0.6 C-2.6 4.4 2.6 4.4 5.0 -0.6" fill="none" stroke="${c}" stroke-width="3.2" stroke-linecap="round" />`;
    eyeR = eyeL;
  } else if (state === "working" || state === "writing") {
    eyeL = `<path d="M-5.2 -1.4 C-2.2 -1.0 2.4 -0.2 5.2 0.8 C5.0 4.0 2.4 5.4 -0.2 5.2 C-3.2 5.0 -5.2 2.4 -5.2 -1.4 Z" fill="${c}" />`;
    eyeR = `<path d="M5.2 -1.4 C2.2 -1.0 -2.4 -0.2 -5.2 0.8 C-5.0 4.0 -2.4 5.4 0.2 5.2 C3.2 5.0 5.2 2.4 5.2 -1.4 Z" fill="${c}" />`;
  } else if (state === "thinking") {
    eyeL = `<ellipse cx="0" cy="-1.2" rx="4.2" ry="4.6" fill="${c}" />`;
    eyeR = `<ellipse cx="0" cy="-1.4" rx="4.8" ry="5.2" fill="${c}" />`;
    mouth = `<ellipse cx="0" cy="0.2" rx="2.0" ry="1.7" fill="${c}" />`;
  } else if (state === "approval") {
    eyeL = `<ellipse cx="0" cy="0" rx="4.6" ry="5.0" fill="${c}" />`;
    eyeR = `<ellipse cx="0" cy="0" rx="4.6" ry="5.0" fill="${c}" />`;
    mouth = `<path d="M-3.2 0.2 C-1.2 1.2 1.2 1.2 3.2 0.2" fill="none" stroke="${c}" stroke-width="2.5" stroke-linecap="round" />`;
  } else if (state === "listening" || state === "alerting") {
    const rx = state === "alerting" ? "4.8" : "4.5";
    const ry = state === "alerting" ? "5.2" : "4.9";
    eyeL = `<ellipse cx="0" cy="0" rx="${rx}" ry="${ry}" fill="${c}" />`;
    eyeR = eyeL;
    mouth =
      state === "alerting"
        ? `<circle cx="0" cy="0.4" r="2.1" fill="${c}" />`
        : `<circle cx="0" cy="0.1" r="1.7" fill="${c}" opacity="0.88" />`;
  } else if (state === "searching") {
    eyeL = `<ellipse cx="0" cy="0" rx="5.0" ry="4.2" fill="${c}" />`;
    eyeR = eyeL;
  } else if (state === "queued") {
    eyeL = `<ellipse cx="0" cy="0" rx="4.2" ry="4.6" fill="${c}" />`;
    eyeR = eyeL;
    mouth = `<path d="M-3.2 0 L3.2 0" fill="none" stroke="${c}" stroke-width="2.4" stroke-linecap="round" />`;
  } else {
    switch (faceType) {
      case "sweet":
        eyeL = `<ellipse cx="0" cy="0" rx="4.2" ry="4.7" fill="${c}" />`;
        eyeR = `<ellipse cx="0" cy="0" rx="4.2" ry="4.7" fill="${c}" />`;
        mouth = `<path d="M-3.0 -0.6 C-1.2 2.2 1.2 2.2 3.0 -0.6" fill="none" stroke="${c}" stroke-width="2.4" stroke-linecap="round" />`;
        break;
      case "smile":
        eyeL = `<path d="M-5.0 1.5 C-2.8 -4.4 2.8 -4.4 5.0 1.5" fill="none" stroke="${c}" stroke-width="3.5" stroke-linecap="round" />`;
        eyeR = eyeL;
        mouth = `<path d="M-2.6 -0.3 C-0.9 2.0 0.9 2.0 2.6 -0.3" fill="none" stroke="${c}" stroke-width="2.3" stroke-linecap="round" opacity="0.92" />`;
        break;
      case "cool":
        eyeL = `<path d="M-5.0 -0.2 C-3.2 -3.2 3.2 -3.2 5.0 -0.2 C3.8 3.6 -3.8 3.6 -5.0 -0.2 Z" fill="${c}" />`;
        eyeR = eyeL;
        mouth = `<path d="M-2.8 -0.2 C-1.0 2.0 1.4 2.0 3.0 -0.4" fill="none" stroke="${c}" stroke-width="2.3" stroke-linecap="round" opacity="0.9" />`;
        break;
      case "wink":
        eyeL = `<ellipse cx="0" cy="0" rx="4.2" ry="4.7" fill="${c}" />`;
        eyeR = `<path d="M-4.8 1.4 C-2.6 -4.0 2.6 -4.0 4.8 1.4" fill="none" stroke="${c}" stroke-width="3.4" stroke-linecap="round" />`;
        mouth = `<path d="M-3.0 -0.5 C-1.2 2.4 1.2 2.4 3.0 -0.5" fill="none" stroke="${c}" stroke-width="2.4" stroke-linecap="round" />`;
        break;
      case "spark":
        eyeL = `<path d="M0 -4.6 C2.3 -2.1 3.6 -1.1 5.2 0 C3.6 1.1 2.3 2.1 0 4.6 C-2.3 2.1 -3.6 1.1 -5.2 0 C-3.6 -1.1 -2.3 -2.1 0 -4.6 Z" fill="${c}" />`;
        eyeR = eyeL;
        mouth = `<path d="M-2.6 -0.2 C-0.8 1.8 0.8 1.8 2.6 -0.2" fill="none" stroke="${c}" stroke-width="2.3" stroke-linecap="round" opacity="0.9" />`;
        break;
      case "curious":
      default:
        eyeL = `<ellipse cx="0" cy="0" rx="4.3" ry="4.8" fill="${c}" />`;
        eyeR = `<ellipse cx="0" cy="0" rx="4.3" ry="4.8" fill="${c}" />`;
        mouth = `<circle cx="0" cy="0.2" r="1.7" fill="${c}" opacity="0.9" />`;
        break;
    }
  }
  return { eyeL, eyeR, mouth };
}

export function renderProjectedFace(
  face: ThreePaceFace,
  state: ThreePaceCoreState,
  pose: BotPose,
  blinkScale: number,
  shape?: ThreePaceShape,
): string {
  const spec = shape ? getContourSpec(shape) : null;
  const faceX = spec?.faceX ?? 0;
  const faceY = spec?.faceY ?? 0;
  const faceZ = spec?.faceZ ?? 0.82;
  const eyeSpread = shape === "snowman" ? 0.2 : 0.24;

  const eyeYaw = pose.yaw * 1.06 + pose.eyeLeadX;
  const eyePitch = pose.pitch * 1.06 + pose.eyeLeadY;
  const fPose: BotPose = { ...pose, yaw: eyeYaw, pitch: eyePitch };

  const left = projectPoint3D(faceX - eyeSpread, faceY, faceZ, fPose);
  const right = projectPoint3D(faceX + eyeSpread, faceY, faceZ, fPose);
  const mouthPt = projectPoint3D(faceX, faceY + 0.2, faceZ, fPose);
  const rot = (pose.roll * 180) / Math.PI;
  const m = getFaceMarkup(face, state);

  const wrap = (
    markup: string,
    pt: { px: number; py: number; nz: number; persp: number },
    useBlink: boolean,
  ): string => {
    if (!markup || pt.nz < 0.14) return "";
    const vis = Math.min(1, (pt.nz - 0.14) / 0.34);
    const fx = Math.max(0.42, Math.min(1.04, pt.nz / faceZ)) * pt.persp * pose.scale;
    const fy = pt.persp * pose.scale * (useBlink && state !== "sleeping" ? blinkScale : 1);
    const tf = `translate(${pt.px.toFixed(2)} ${pt.py.toFixed(2)}) rotate(${rot.toFixed(1)}) scale(${fx.toFixed(3)} ${fy.toFixed(3)})`;
    return `<g transform="${tf}" opacity="${vis.toFixed(2)}">${markup}</g>`;
  };

  return wrap(m.eyeL, left, true) + wrap(m.eyeR, right, true) + wrap(m.mouth, mouthPt, false);
}

function renderAccessories(state: ThreePaceCoreState, color: string, t: number): string {
  if (state === "celebrate") {
    const s1 = 0.5 + 0.5 * Math.sin(t * 6.5);
    const s2 = 0.5 + 0.5 * Math.sin(t * 6.5 + 2);
    const s3 = 0.5 + 0.5 * Math.sin(t * 6.5 + 4);
    return (
      `<circle cx="14" cy="20" r="2.4" fill="#F97316" opacity="${s1.toFixed(2)}" />` +
      `<circle cx="86" cy="18" r="2.2" fill="#10B981" opacity="${s2.toFixed(2)}" />` +
      `<circle cx="88" cy="46" r="1.8" fill="#3B82F6" opacity="${s3.toFixed(2)}" />`
    );
  }
  if (state === "thinking") {
    const p1 = 0.45 + 0.45 * Math.sin(t * 3.8);
    const p2 = 0.45 + 0.45 * Math.sin(t * 3.8 - 1.1);
    return (
      `<circle cx="84" cy="20" r="2.5" fill="${color}" opacity="${p1.toFixed(2)}" />` +
      `<circle cx="91" cy="12" r="1.6" fill="${color}" opacity="${p2.toFixed(2)}" />`
    );
  }
  if (state === "working") {
    const deg = (t * 170) % 360;
    return `<circle cx="50" cy="53" r="44" fill="none" stroke="${color}" stroke-width="2.2" stroke-dasharray="22 254" stroke-linecap="round" opacity="0.55" transform="rotate(${deg.toFixed(1)} 50 53)" />`;
  }
  if (state === "searching") {
    const phase = (t * 0.95) % 1;
    const r = 34 + phase * 14;
    const op = (1 - phase) * 0.55;
    return `<circle cx="50" cy="53" r="${r.toFixed(2)}" fill="none" stroke="${color}" stroke-width="2" opacity="${op.toFixed(2)}" />`;
  }
  if (state === "sleeping") {
    const floatY = (t * 0.45) % 1;
    const z1Y = 24 - floatY * 12;
    const z1Op = Math.sin(floatY * Math.PI) * 0.78;
    return `<text x="79" y="${z1Y.toFixed(1)}" font-family="system-ui,sans-serif" font-size="11" font-weight="700" fill="${color}" opacity="${z1Op.toFixed(2)}">z</text>`;
  }
  if (state === "alerting") {
    const pulse = 0.4 + 0.5 * Math.abs(Math.sin(t * 9));
    return `<circle cx="84" cy="18" r="3.4" fill="#EF4444" opacity="${pulse.toFixed(2)}" />`;
  }
  return "";
}

/* ── 7. Static Zero-Timer SVG Renderer (LRU Cached for 50+ Chat Rows) ──── */

export interface StaticBotSvgOptions {
  seed?: string;
  shape?: string | null;
  color?: string | null;
  state?: string | null;
  size?: number;
  fill?: number;
  id?: string;
}

const REST_POSE_BASE: BotPose = {
  yaw: 0.08,
  pitch: -0.03,
  roll: -0.02,
  scaleX: 1,
  scaleY: 1,
  offsetX: 0,
  offsetY: 0,
  scale: 1,
  eyeLeadX: 0,
  eyeLeadY: 0,
};

const STATIC_SVG_CACHE = new Map<string, string>();
const MAX_STATIC_CACHE = 240;

function computePoseScale(fill?: number): number {
  if (typeof fill !== "number" || !Number.isFinite(fill)) return 1;
  return Math.max(0.55, Math.min(1.25, fill / 0.6));
}

export function renderThreePaceBotInnerMarkup(
  shape: ThreePaceShape,
  face: ThreePaceFace,
  ink: string,
  state: ThreePaceCoreState,
  pose: BotPose,
  blinkScale = 1,
  t = 0,
): { backRing: string; bodyPath: string; faceMarkup: string; frontRing: string; accMarkup: string } {
  const bodyPath = projectSolidPath(shape, pose, t);
  const faceMarkup = renderProjectedFace(face, state, pose, blinkScale, shape);
  const accMarkup = renderAccessories(state, ink, t);
  if (shape === "planet") {
    const rings = renderPlanetRings(pose, ink);
    return { backRing: rings.back, bodyPath, faceMarkup, frontRing: rings.front, accMarkup };
  }
  return { backRing: "", bodyPath, faceMarkup, frontRing: "", accMarkup };
}

export function renderThreePaceBotSvg(opts: StaticBotSvgOptions): string {
  const seed = opts.seed || "bot-default";
  const shape = resolveThreePaceShape(opts.shape, seed);
  const face = resolveThreePaceFace(seed);
  const { ink } = resolveThreePaceColor(opts.color, seed);
  const state = normalizeBotState(opts.state);
  const size = opts.size ?? 32;
  const scale = computePoseScale(opts.fill);

  const cacheKey = `${shape}|${face}|${ink}|${state}|${size}|${scale.toFixed(2)}`;
  const cached = STATIC_SVG_CACHE.get(cacheKey);
  if (cached) {
    STATIC_SVG_CACHE.delete(cacheKey);
    STATIC_SVG_CACHE.set(cacheKey, cached);
    return cached;
  }

  const pose: BotPose = { ...REST_POSE_BASE, scale };
  const parts = renderThreePaceBotInnerMarkup(shape, face, ink, state, pose, 1, 0.4);
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100" shape-rendering="geometricPrecision" style="display:block;overflow:visible;">` +
    parts.backRing +
    `<path d="${parts.bodyPath}" fill="${ink}" stroke="${ink}" stroke-width="1.0" stroke-linejoin="round" />` +
    parts.faceMarkup +
    parts.frontRing +
    parts.accMarkup +
    `</svg>`;

  if (STATIC_SVG_CACHE.size >= MAX_STATIC_CACHE) {
    const oldest = STATIC_SVG_CACHE.keys().next().value;
    if (oldest !== undefined) STATIC_SVG_CACHE.delete(oldest);
  }
  STATIC_SVG_CACHE.set(cacheKey, svg);
  return svg;
}

/** Returns just the solid silhouette SVG (used by GroupAvatar mask cutouts). */
export function renderThreePaceSilhouetteSvg(opts: StaticBotSvgOptions): string {
  const seed = opts.seed || "bot-default";
  const shape = resolveThreePaceShape(opts.shape, seed);
  const size = opts.size ?? 32;
  const scale = computePoseScale(opts.fill);
  const pose: BotPose = { ...REST_POSE_BASE, scale };
  const bodyPath = projectSolidPath(shape, pose, 0.4);
  const rings = shape === "planet" ? renderPlanetRings(pose, "#000000") : { back: "", front: "" };
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100" shape-rendering="geometricPrecision" style="display:block;overflow:visible;">` +
    rings.back +
    `<path d="${bodyPath}" fill="#000000" stroke="#000000" stroke-width="1.05" stroke-linejoin="round" />` +
    rings.front +
    `</svg>`
  );
}

/* ── 8. Shared Single-rAF Choreographed 3D Live Controller ─────────────── */

export interface ThreePaceBotControllerOptions {
  seed: string;
  shape: ThreePaceShape;
  ink: string;
  state: ThreePaceCoreState;
  size: number;
  fill?: number;
  isStatic?: boolean;
  followPointer?: boolean;
  interactive?: boolean;
}

export interface ThreePaceBotController {
  setState(next: ThreePaceCoreState): void;
  setHovered(hovered: boolean): void;
  poke(kind?: "spin" | "nod" | "bounce"): void;
  destroy(): void;
}

const activeControllers = new Set<LiveBotActor>();
const IDLE_FRAME_INTERVAL_MS = 70; // ~14fps cap when all avatars are pure idle
let masterRafId: number | null = null;
let masterLastTime = 0;

let globalPointerX = 0;
let globalPointerY = 0;
let globalPointerActive = false;
let pointerListenersAttached = false;
let visibilityListenerAttached = false;

function onGlobalPointerMove(e: PointerEvent) {
  globalPointerX = e.clientX;
  globalPointerY = e.clientY;
  globalPointerActive = true;
}

function ensurePointerListener() {
  if (pointerListenersAttached || typeof window === "undefined") return;
  pointerListenersAttached = true;
  window.addEventListener("pointermove", onGlobalPointerMove, { passive: true });
}

function onVisibilityChange() {
  if (typeof document === "undefined") return;
  if (document.hidden) {
    if (masterRafId !== null && typeof window !== "undefined") {
      window.cancelAnimationFrame(masterRafId);
      masterRafId = null;
    }
  } else if (activeControllers.size > 0) {
    scheduleMasterLoop();
  }
}

function ensureVisibilityListener() {
  if (visibilityListenerAttached || typeof document === "undefined") return;
  visibilityListenerAttached = true;
  document.addEventListener("visibilitychange", onVisibilityChange);
}

function scheduleMasterLoop() {
  if (masterRafId !== null || typeof window === "undefined") return;
  ensureVisibilityListener();
  if (typeof document !== "undefined" && document.hidden) return;
  masterLastTime = performance.now();
  masterRafId = window.requestAnimationFrame(masterTick);
}

function masterTick(now: number) {
  masterRafId = null;
  if (activeControllers.size === 0) return;
  if (typeof document !== "undefined" && document.hidden) return;

  let hasHighPriority = false;
  for (const actor of activeControllers) {
    if (actor.isHighPriority()) {
      hasHighPriority = true;
      break;
    }
  }

  // When all bots are pure idle (no hover/speaking/thinking/working/poke), cap to ~14fps
  if (!hasHighPriority && now - masterLastTime < IDLE_FRAME_INTERVAL_MS) {
    masterRafId = window.requestAnimationFrame(masterTick);
    return;
  }

  const dt = Math.min(0.04, Math.max(0.001, (now - masterLastTime) / 1000));
  masterLastTime = now;
  const t = now / 1000;

  for (const actor of Array.from(activeControllers)) {
    const keepRunning = actor.step(dt, t);
    if (!keepRunning) {
      activeControllers.delete(actor);
    }
  }

  if (activeControllers.size > 0 && !(typeof document !== "undefined" && document.hidden)) {
    masterRafId = window.requestAnimationFrame(masterTick);
  }
}

type IdleClipType = "rest" | "look_l" | "look_r" | "hop" | "tilt_curious" | "bob";
const IDLE_CLIPS: readonly Exclude<IdleClipType, "rest">[] = [
  "look_l",
  "look_r",
  "hop",
  "tilt_curious",
  "bob",
];

class LiveBotActor implements ThreePaceBotController {
  private container: HTMLElement;
  private shape: ThreePaceShape;
  private face: ThreePaceFace;
  private ink: string;
  private state: ThreePaceCoreState;
  private poseScale: number;
  private isStatic: boolean;
  private followPointer: boolean;
  private interactive: boolean;
  private hovered = false;
  private destroyed = false;

  private phase: number;
  private yaw = REST_POSE_BASE.yaw;
  private vyaw = 0;
  private pitch = REST_POSE_BASE.pitch;
  private vpitch = 0;
  private roll = REST_POSE_BASE.roll;
  private vroll = 0;
  private sx = 1;
  private vsx = 0;
  private sy = 1;
  private vsy = 0;
  private ox = 0;
  private vox = 0;
  private oy = 0;
  private voy = 0;
  private eyeLeadX = 0;
  private veyeLeadX = 0;
  private eyeLeadY = 0;
  private veyeLeadY = 0;

  private pokeTimer = 0;
  private blinkTimer: number;
  private blinkScale = 1;

  private clipType: IdleClipType = "rest";
  private clipTimer: number;
  private clipDuration = 1.8;
  private clipElapsed = 0;
  private renderedFaceKey = "";

  private ringBackEl: SVGPathElement;
  private rocketFlameEl: SVGPathElement;
  private bodyEl: SVGPathElement;
  private eyeLEl: SVGGElement;
  private eyeREl: SVGGElement;
  private mouthEl: SVGGElement;
  private ringFrontEl: SVGPathElement;
  private accEl: SVGGElement;

  constructor(container: HTMLElement, opts: ThreePaceBotControllerOptions) {
    this.container = container;
    this.shape = opts.shape;
    this.face = resolveThreePaceFace(opts.seed);
    this.ink = opts.ink;
    this.state = opts.state;
    this.poseScale = computePoseScale(opts.fill);
    this.isStatic = Boolean(opts.isStatic);
    this.followPointer = Boolean(opts.followPointer);
    this.interactive = opts.interactive ?? true;
    const h = hashSeed(opts.seed);
    this.phase = (h % 628) / 100;
    this.blinkTimer = 1.4 + ((hashSeed(opts.seed + ":b") % 340) / 100);
    this.clipTimer = 0.5 + ((h % 5) * 0.55);

    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("width", String(opts.size));
    svg.setAttribute("height", String(opts.size));
    svg.setAttribute("viewBox", "0 0 100 100");
    svg.setAttribute("shape-rendering", "geometricPrecision");
    svg.style.display = "block";
    svg.style.overflow = "visible";

    const ringSw = (5.2 * this.poseScale).toFixed(2);
    this.ringBackEl = document.createElementNS(svgNS, "path");
    this.ringBackEl.setAttribute("fill", "none");
    this.ringBackEl.setAttribute("stroke", this.ink);
    this.ringBackEl.setAttribute("stroke-width", ringSw);
    this.ringBackEl.setAttribute("stroke-linecap", "round");

    this.rocketFlameEl = document.createElementNS(svgNS, "path");
    this.rocketFlameEl.setAttribute("fill", this.ink);
    this.rocketFlameEl.setAttribute("opacity", "0");

    this.bodyEl = document.createElementNS(svgNS, "path");
    this.bodyEl.setAttribute("fill", this.ink);
    this.bodyEl.setAttribute("stroke", this.ink);
    this.bodyEl.setAttribute("stroke-width", "1.0");
    this.bodyEl.setAttribute("stroke-linejoin", "round");

    this.eyeLEl = document.createElementNS(svgNS, "g");
    this.eyeREl = document.createElementNS(svgNS, "g");
    this.mouthEl = document.createElementNS(svgNS, "g");

    this.ringFrontEl = document.createElementNS(svgNS, "path");
    this.ringFrontEl.setAttribute("fill", "none");
    this.ringFrontEl.setAttribute("stroke", this.ink);
    this.ringFrontEl.setAttribute("stroke-width", ringSw);
    this.ringFrontEl.setAttribute("stroke-linecap", "round");

    this.accEl = document.createElementNS(svgNS, "g");

    svg.appendChild(this.ringBackEl);
    svg.appendChild(this.rocketFlameEl);
    svg.appendChild(this.bodyEl);
    svg.appendChild(this.eyeLEl);
    svg.appendChild(this.eyeREl);
    svg.appendChild(this.mouthEl);
    svg.appendChild(this.ringFrontEl);
    svg.appendChild(this.accEl);

    container.replaceChildren(svg);

    if (!this.isStatic && (this.followPointer || this.interactive)) {
      ensurePointerListener();
    }

    this.renderFrame(0.4);
    this.syncActivation();
  }

  isHighPriority(): boolean {
    if (this.destroyed || this.isStatic) return false;
    return this.state !== "idle" || (this.hovered && this.interactive) || this.pokeTimer > 0;
  }

  private needsLoop(): boolean {
    if (this.destroyed || this.isStatic) return false;
    if (this.state !== "idle") return true;
    if (this.hovered && this.interactive) return true;
    if (this.followPointer) return true;
    if (this.pokeTimer > 0) return true;
    return false;
  }

  private isSettled(): boolean {
    const eps = 0.004;
    return (
      Math.abs(this.yaw - REST_POSE_BASE.yaw) < eps &&
      Math.abs(this.vyaw) < eps &&
      Math.abs(this.pitch - REST_POSE_BASE.pitch) < eps &&
      Math.abs(this.vpitch) < eps &&
      Math.abs(this.roll - REST_POSE_BASE.roll) < eps &&
      Math.abs(this.vroll) < eps &&
      Math.abs(this.sx - 1) < eps &&
      Math.abs(this.vsx) < eps &&
      Math.abs(this.sy - 1) < eps &&
      Math.abs(this.vsy) < eps &&
      Math.abs(this.ox) < 0.05 &&
      Math.abs(this.vox) < 0.05 &&
      Math.abs(this.oy) < 0.05 &&
      Math.abs(this.voy) < 0.05 &&
      Math.abs(this.blinkScale - 1) < 0.02
    );
  }

  private syncActivation() {
    if (this.destroyed || this.isStatic) return;
    if (this.needsLoop()) {
      activeControllers.add(this);
      scheduleMasterLoop();
    }
  }

  setState(next: ThreePaceCoreState) {
    if (this.destroyed || this.state === next) return;
    this.state = next;
    this.yaw = this.yaw % (Math.PI * 2);
    if (this.isStatic) {
      this.renderFrame(0.4);
      return;
    }
    activeControllers.add(this);
    scheduleMasterLoop();
  }

  setHovered(hovered: boolean) {
    if (this.destroyed || this.isStatic || this.hovered === hovered) return;
    this.hovered = hovered;
    if (hovered) {
      this.vsy += 1.8;
      this.vsx -= 1.4;
      this.voy -= 6.0;
      this.vroll += (Math.random() > 0.5 ? 1 : -1) * 2.2;
    }
    activeControllers.add(this);
    scheduleMasterLoop();
  }

  poke(kind: "spin" | "nod" | "bounce" = "bounce") {
    if (this.destroyed || this.isStatic) return;
    this.pokeTimer = 0.58;
    if (kind === "spin") {
      this.vyaw += 11.5;
      this.voy -= 14;
      this.vsx += 3.2;
      this.vsy -= 3.4;
    } else if (kind === "nod") {
      this.vpitch += 5.4;
      this.voy -= 8;
    } else {
      this.vsx += 3.2;
      this.vsy -= 3.4;
      this.voy -= 26;
      this.vyaw += (Math.random() > 0.5 ? 1 : -1) * 5.2;
      this.vroll += (Math.random() > 0.5 ? 1 : -1) * 4.8;
    }
    activeControllers.add(this);
    scheduleMasterLoop();
  }

  step(dt: number, t: number): boolean {
    if (this.destroyed || this.isStatic) return false;

    const lt = t + this.phase;
    const activeLoop = this.needsLoop();

    let tYaw = REST_POSE_BASE.yaw;
    let tPitch = REST_POSE_BASE.pitch;
    let tRoll = REST_POSE_BASE.roll;
    let tSx = 1;
    let tSy = 1;
    let tOx = 0;
    let tOy = 0;
    let tEyeLeadX = 0;
    let tEyeLeadY = 0;

    let gazeYaw = 0;
    let gazePitch = 0;
    if ((this.followPointer || this.hovered) && globalPointerActive) {
      const rect = this.container.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const cx = rect.left + rect.width * 0.5;
        const cy = rect.top + rect.height * 0.5;
        const dx = globalPointerX - cx;
        const dy = globalPointerY - cy;
        const dist = Math.hypot(dx, dy);
        const gazeWeight = 0.35 + 0.65 * Math.exp(-dist / 360);
        const ndx = dx / 260;
        const ndy = dy / 260;
        const mag = Math.hypot(ndx, ndy);
        const clamp = mag > 1 ? 1 / mag : 1;
        gazeYaw = ndx * clamp * 0.42 * gazeWeight;
        gazePitch = ndy * clamp * 0.28 * gazeWeight;
      }
    }

    let directYaw = false;
    if (this.state === "idle") {
      if (activeLoop) {
        tYaw = 0;
        tPitch = 0;
        tRoll = 0;

        if (this.clipType === "rest") {
          this.clipTimer -= dt;
          if (this.clipTimer <= 0) {
            this.clipType = IDLE_CLIPS[Math.floor(Math.random() * IDLE_CLIPS.length)]!;
            this.clipElapsed = 0;
            this.clipDuration =
              this.clipType === "hop" ? 0.95 : this.clipType === "bob" ? 1.1 : 1.9;
          }
        } else {
          this.clipElapsed += dt;
          const u = Math.min(1, this.clipElapsed / this.clipDuration);
          const env =
            u < 0.22
              ? Math.sin((u / 0.22) * Math.PI * 0.5)
              : u > 0.76
                ? Math.sin(((1 - u) / 0.24) * Math.PI * 0.5)
                : 1;
          if (this.clipType === "look_l") {
            tYaw = -0.44 * env;
            tPitch = -0.1 * env;
            tRoll = -0.1 * env;
            tEyeLeadX = -0.12 * env;
          } else if (this.clipType === "look_r") {
            tYaw = 0.44 * env;
            tPitch = -0.08 * env;
            tRoll = 0.1 * env;
            tEyeLeadX = 0.12 * env;
          } else if (this.clipType === "tilt_curious") {
            tRoll = 0.22 * env;
            tPitch = -0.16 * env;
            tYaw = 0.18 * env;
            tOy = -2.2 * env;
          } else if (this.clipType === "hop") {
            if (u < 0.22) {
              const k = Math.sin((u / 0.22) * Math.PI);
              tSx = 1 + k * 0.12;
              tSy = 1 - k * 0.13;
              tOy = k * 2.0;
            } else if (u < 0.76) {
              const p = (u - 0.22) / 0.54;
              const arc = Math.sin(p * Math.PI);
              tSx = 1 - arc * 0.07;
              tSy = 1 + arc * 0.09;
              tOy = -arc * 8.5;
              tYaw = Math.sin(p * Math.PI) * 0.24;
              tPitch = -0.14 * arc;
            } else {
              const p = (u - 0.76) / 0.24;
              const k = Math.sin(p * Math.PI);
              tSx = 1 + k * 0.11;
              tSy = 1 - k * 0.11;
              tOy = k * 1.6;
            }
          } else if (this.clipType === "bob") {
            const b2 = Math.sin(u * Math.PI * 2);
            tPitch = Math.max(0, b2) * 0.22;
            tSx = 1 + Math.max(0, b2) * 0.07;
            tSy = 1 - Math.max(0, b2) * 0.07;
            tOy = -Math.max(0, -b2) * 2.5;
          }
          if (u >= 1) {
            this.clipType = "rest";
            this.clipTimer = 1.0 + Math.random() * 2.2;
          }
        }

        tYaw = tYaw * 0.65 + gazeYaw;
        tPitch = tPitch * 0.7 + gazePitch;
        tRoll += gazeYaw * 0.18;
        tEyeLeadX += gazeYaw * 0.14;
        tEyeLeadY += gazePitch * 0.1;

        const breathe = Math.sin(lt * 2.1);
        const squish = this.shape === "mochi" ? 0.042 : 0.026;
        tSx += breathe * squish;
        tSy -= breathe * squish;
        tOy -= Math.max(0, breathe) * 1.4;
        if (this.shape === "ghost") {
          tOy += Math.sin(lt * 2.4) * 2.6 - 2.0;
        }
      }
    } else if (this.state === "listening") {
      const breathe = Math.sin(lt * 2.6);
      tYaw = gazeYaw * 0.45 + Math.sin(lt * 1.3) * 0.08;
      tPitch = 0.16 + gazePitch * 0.3;
      tRoll = Math.sin(lt * 1.3) * 0.06;
      tSx = 1.02 + breathe * 0.02;
      tSy = 1.02 - breathe * 0.02;
      tOy = -2.0;
      tEyeLeadX = gazeYaw * 0.14;
      tEyeLeadY = -0.05;
    } else if (this.state === "thinking") {
      tYaw = -0.38 + Math.sin(lt * 1.2) * 0.14;
      tPitch = -0.32 + Math.cos(lt * 1.5) * 0.08;
      tRoll = -0.18 + Math.sin(lt * 1.2) * 0.06;
      tSx = 0.97;
      tSy = 1.04;
      tOy = -2.4 + Math.sin(lt * 2.1) * 1.4;
      tEyeLeadX = -0.12;
      tEyeLeadY = -0.14;
    } else if (this.state === "working") {
      const beat = Math.sin(lt * 7.2);
      tYaw = gazeYaw * 0.35 + Math.sin(lt * 3.2) * 0.24;
      tPitch = 0.12 + beat * 0.11;
      tRoll = Math.sin(lt * 3.2) * 0.09;
      tSx = 1 + beat * 0.055;
      tSy = 1 - beat * 0.055;
      tOy = -Math.max(0, beat) * 2.8;
    } else if (this.state === "approval") {
      const sway = Math.sin(lt * 2.5);
      tYaw = gazeYaw * 0.45 + sway * 0.28;
      tPitch = -0.06;
      tRoll = sway * 0.14;
      tSx = 1.03;
      tSy = 1.03;
      tOy = -2.2;
    } else if (this.state === "happy") {
      const bounce = Math.abs(Math.sin(lt * 4.5));
      tYaw = Math.sin(lt * 2.25) * 0.36;
      tPitch = -0.14 * bounce;
      tRoll = Math.sin(lt * 4.5) * 0.16;
      tSx = 1.08 - bounce * 0.12;
      tSy = 0.92 + bounce * 0.13;
      tOy = -bounce * 7.5;
    } else if (this.state === "celebrate") {
      const cycle = (lt % 2.1) / 2.1;
      if (cycle < 0.18) {
        const k = Math.sin((cycle / 0.18) * Math.PI);
        tSx = 1 + k * 0.18;
        tSy = 1 - k * 0.2;
        tOy = k * 3;
      } else if (cycle < 0.78) {
        const p = (cycle - 0.18) / 0.6;
        const ease = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
        const arc = Math.sin(p * Math.PI);
        this.yaw = ease * Math.PI * 2;
        this.vyaw = 0;
        directYaw = true;
        tPitch = -0.2 * arc;
        tRoll = Math.sin(p * Math.PI * 2) * 0.15;
        tSx = 0.92;
        tSy = 1.09;
        tOy = -arc * 14;
      } else {
        const p = (cycle - 0.78) / 0.22;
        const k = Math.sin(p * Math.PI);
        tYaw = 0;
        tSx = 1 + k * 0.16;
        tSy = 1 - k * 0.16;
        tOy = k * 2.5;
      }
    } else if (this.state === "searching") {
      const scan = Math.sin(lt * 2.4);
      tYaw = scan * 0.46;
      tPitch = 0.06 + Math.cos(lt * 4.8) * 0.05;
      tRoll = scan * 0.08;
      tEyeLeadX = scan * 0.18;
    } else if (this.state === "writing") {
      const tap = Math.sin(lt * 11.5);
      tYaw = Math.sin(lt * 3.1) * 0.16;
      tPitch = 0.18 + tap * 0.09;
      tRoll = Math.sin(lt * 5.75) * 0.05;
      tSx = 1 + tap * 0.035;
      tSy = 1 - tap * 0.035;
      tOy = Math.abs(tap) * 1.4;
    } else if (this.state === "queued") {
      const pend = Math.sin(lt * 1.7);
      tYaw = pend * 0.18;
      tRoll = pend * 0.11;
      tOx = pend * 2.4;
      tOy = -Math.abs(pend) * 1.2;
    } else if (this.state === "sleeping") {
      const deepBreath = Math.sin(lt * 1.15);
      tYaw = 0.06;
      tPitch = 0.16 + deepBreath * 0.04;
      tRoll = 0.12;
      tSx = 1.04 + deepBreath * 0.045;
      tSy = 0.94 - deepBreath * 0.045;
      tOy = 2.6 - deepBreath * 1.2;
    } else if (this.state === "alerting") {
      const tremor = Math.sin(lt * 24);
      tYaw = tremor * 0.24;
      tRoll = tremor * 0.12;
      tOx = tremor * 2.2;
      tSx = 1.04;
      tSy = 0.98;
    } else if (this.state === "handoff") {
      const cycle = (lt % 1.6) / 1.6;
      const glance = Math.sin(cycle * Math.PI);
      tYaw = 0.42 * glance;
      tRoll = 0.12 * glance;
      tOx = 3.2 * glance;
      tOy = -4.2 * Math.sin(cycle * Math.PI);
      tSx = 1 - 0.05 * glance;
      tSy = 1 + 0.06 * glance;
      tEyeLeadX = 0.16 * glance;
    }

    if (!directYaw) {
      [this.yaw, this.vyaw] = stepSpring(this.yaw, this.vyaw, tYaw, 92, 10.5, dt);
    }
    [this.pitch, this.vpitch] = stepSpring(this.pitch, this.vpitch, tPitch, 92, 10.5, dt);
    [this.roll, this.vroll] = stepSpring(this.roll, this.vroll, tRoll, 88, 10.0, dt);
    [this.sx, this.vsx] = stepSpring(this.sx, this.vsx, tSx, 185, 11.2, dt);
    [this.sy, this.vsy] = stepSpring(this.sy, this.vsy, tSy, 185, 11.2, dt);
    [this.ox, this.vox] = stepSpring(this.ox, this.vox, tOx, 165, 11.2, dt);
    [this.oy, this.voy] = stepSpring(this.oy, this.voy, tOy, 175, 11.5, dt);
    [this.eyeLeadX, this.veyeLeadX] = stepSpring(this.eyeLeadX, this.veyeLeadX, tEyeLeadX, 110, 11, dt);
    [this.eyeLeadY, this.veyeLeadY] = stepSpring(this.eyeLeadY, this.veyeLeadY, tEyeLeadY, 110, 11, dt);

    if (activeLoop) {
      this.blinkTimer -= dt;
      if (this.blinkTimer <= 0) {
        this.blinkTimer = 2.2 + Math.random() * 4.0;
      }
      const isBlinkWindow =
        this.blinkTimer < 0.12 &&
        this.state !== "happy" &&
        this.state !== "celebrate" &&
        this.state !== "sleeping";
      this.blinkScale += ((isBlinkWindow ? 0.05 : 1) - this.blinkScale) * Math.min(1, dt * 34);
    } else {
      this.blinkScale += (1 - this.blinkScale) * Math.min(1, dt * 20);
    }

    if (this.pokeTimer > 0) {
      this.pokeTimer = Math.max(0, this.pokeTimer - dt);
    }

    this.renderFrame(lt);

    if (!activeLoop && this.isSettled()) {
      this.yaw = REST_POSE_BASE.yaw;
      this.pitch = REST_POSE_BASE.pitch;
      this.roll = REST_POSE_BASE.roll;
      this.sx = 1;
      this.sy = 1;
      this.ox = 0;
      this.oy = 0;
      this.eyeLeadX = 0;
      this.eyeLeadY = 0;
      this.blinkScale = 1;
      this.renderFrame(0.4);
      return false;
    }

    return true;
  }

  private syncFaceDomIfNeeded(effectiveState: ThreePaceCoreState) {
    const key = `${this.face}:${effectiveState}`;
    if (this.renderedFaceKey === key) return;
    this.renderedFaceKey = key;
    const m = getFaceMarkup(this.face, effectiveState);
    this.eyeLEl.innerHTML = m.eyeL;
    this.eyeREl.innerHTML = m.eyeR;
    this.mouthEl.innerHTML = m.mouth;
  }

  private renderFrame(lt: number) {
    const pose: BotPose = {
      yaw: this.yaw,
      pitch: this.pitch,
      roll: this.roll,
      scaleX: this.sx,
      scaleY: this.sy,
      offsetX: this.ox,
      offsetY: this.oy,
      scale: this.poseScale,
      eyeLeadX: this.eyeLeadX,
      eyeLeadY: this.eyeLeadY,
    };

    const effectiveState: ThreePaceCoreState = this.pokeTimer > 0.12 ? "happy" : this.state;
    this.syncFaceDomIfNeeded(effectiveState);

    this.bodyEl.setAttribute("d", projectSolidPath(this.shape, pose, lt));

    // Update face element transforms directly (zero DOM re-parse per frame)
    const spec = getContourSpec(this.shape);
    const faceX = spec.faceX ?? 0;
    const faceY = spec.faceY ?? 0;
    const faceZ = spec.faceZ ?? 0.82;
    const eyeSpread = this.shape === "snowman" ? 0.2 : 0.24;

    const eyeYaw = pose.yaw * 1.06 + pose.eyeLeadX;
    const eyePitch = pose.pitch * 1.06 + pose.eyeLeadY;
    const fPose: BotPose = { ...pose, yaw: eyeYaw, pitch: eyePitch };

    const left = projectPoint3D(faceX - eyeSpread, faceY, faceZ, fPose);
    const right = projectPoint3D(faceX + eyeSpread, faceY, faceZ, fPose);
    const mouthPt = projectPoint3D(faceX, faceY + 0.2, faceZ, fPose);
    const rot = (pose.roll * 180) / Math.PI;

    const applyTransform = (
      el: SVGGElement,
      pt: { px: number; py: number; nz: number; persp: number },
      useBlink: boolean,
    ) => {
      if (pt.nz < 0.14) {
        el.setAttribute("opacity", "0");
        return;
      }
      const vis = Math.min(1, (pt.nz - 0.14) / 0.34);
      const fx = Math.max(0.42, Math.min(1.04, pt.nz / faceZ)) * pt.persp * pose.scale;
      const fy =
        pt.persp * pose.scale * (useBlink && effectiveState !== "sleeping" ? this.blinkScale : 1);
      el.setAttribute("opacity", vis.toFixed(2));
      el.setAttribute(
        "transform",
        `translate(${pt.px.toFixed(2)} ${pt.py.toFixed(2)}) rotate(${rot.toFixed(1)}) scale(${fx.toFixed(3)} ${fy.toFixed(3)})`,
      );
    };

    applyTransform(this.eyeLEl, left, true);
    applyTransform(this.eyeREl, right, true);
    applyTransform(this.mouthEl, mouthPt, false);

    if (this.shape === "planet") {
      const r = projectPlanetRingPaths(pose);
      this.ringBackEl.setAttribute("d", r.back);
      this.ringFrontEl.setAttribute("d", r.front);
    } else {
      if (this.ringBackEl.hasAttribute("d")) this.ringBackEl.removeAttribute("d");
      if (this.ringFrontEl.hasAttribute("d")) this.ringFrontEl.removeAttribute("d");
    }

    if (this.shape === "rocket") {
      const flame = projectRocketFlame(pose, lt, effectiveState, this.pokeTimer);
      if (flame.opacity > 0) {
        this.rocketFlameEl.setAttribute("d", flame.d);
        this.rocketFlameEl.setAttribute("opacity", flame.opacity.toFixed(2));
      } else {
        this.rocketFlameEl.setAttribute("opacity", "0");
      }
    }

    this.accEl.innerHTML = renderAccessories(effectiveState, this.ink, lt);
  }

  destroy() {
    this.destroyed = true;
    activeControllers.delete(this);
    this.container.replaceChildren();
  }
}

export function createThreePaceBotController(
  container: HTMLElement,
  opts: ThreePaceBotControllerOptions,
): ThreePaceBotController {
  return new LiveBotActor(container, opts);
}
