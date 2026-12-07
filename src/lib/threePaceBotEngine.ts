import {
  EXTRA_AVATAR_COLORS,
  GROK_COLORS,
  THREE_PACE_SHAPES,
  extraAvatarColorValue,
  type ThreePaceShape,
} from "./avatarTokens.ts";

export type { ThreePaceShape };

export type ThreePaceFace = "boba" | "chill" | "wide" | "crescent" | "wink" | "oval";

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

export const THREE_PACE_FACES: readonly ThreePaceFace[] = [
  "boba",
  "chill",
  "wide",
  "crescent",
  "wink",
  "oval",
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

export function resolveThreePaceShape(rawShape?: string | null, seed = "bot-default"): ThreePaceShape {
  const s = rawShape?.trim();
  if (s && THREE_PACE_SHAPE_SET.has(s)) {
    return s as ThreePaceShape;
  }
  if (s) {
    switch (s) {
      case "blob":
      case "sphere":
      case "egg":
      case "bean":
        return "pebble";
      case "squircle":
      case "square":
      case "tablet":
      case "capsule":
      case "cylinder":
        return pickBySeed(["hexagon", "diamond", "shield"] as const, seed, 17);
      case "teardrop":
        return "drop";
      case "leaf":
        return "sprout";
      case "star":
      case "star6":
      case "sparkle":
      case "starFlower":
        return "starlet";
      case "heartChubby":
        return "heart";
      case "hex":
        return "hexagon";
      case "gem":
      case "crystal":
        return "diamond";
      case "clover":
        return "flower";
      case "house":
      case "dome":
      case "arch":
      case "wedge":
        return pickBySeed(["bell", "trigon", "acorn"] as const, seed, 29);
      case "pumpkin":
        return "acorn";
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

/* ── 2. True Quaternion Math (Anti-Gimbal-Lock) ────────────────────────── */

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
  // t = 2 * cross(q.xyz, v)
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  // v' = v + qw * t + cross(q.xyz, t)
  return [
    vx + qw * tx + (qy * tz - qz * ty),
    vy + qw * ty + (qz * tx - qx * tz),
    vz + qw * tz + (qx * ty - qy * tx),
  ];
}

/* ── 3. Second-Order Spring Physics ────────────────────────────────────── */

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

/* ── 4. All 20 Sculpted 3D Meshes (Cached) ─────────────────────────────── */

const MESH_CACHE = new Map<ThreePaceShape, Vec3[]>();

export function buildMesh3D(shapeId: ThreePaceShape): Vec3[] {
  const cached = MESH_CACHE.get(shapeId);
  if (cached) return cached;

  const pts: Vec3[] = [];
  const uSteps = 18;
  const vSteps = 26;

  for (let i = 0; i <= uSteps; i++) {
    const theta = (i / uSteps) * Math.PI;
    const sinT = Math.sin(theta);
    const cosT = Math.cos(theta);

    for (let j = 0; j < vSteps; j++) {
      const phi = (j / vSteps) * Math.PI * 2;
      const cosP = Math.cos(phi);
      const sinP = Math.sin(phi);

      let x = sinT * cosP;
      let y = -cosT; // -1 = top, +1 = bottom
      let z = sinT * sinP;

      if (shapeId === "planet") {
        // Plump smooth sphere body (leaves clean breathing room for the 3D orbital Saturn ring)
        x *= 0.86;
        y *= 0.86;
        z *= 0.86;
      } else if (shapeId === "shield") {
        // Sculpted soft-beveled 3D emblem shield (flat top arch tapering smoothly into rounded lower point)
        const t = (y + 1) * 0.5; // 0 top .. 1 bottom
        const topArch = y < -0.58 ? 1 - 0.14 * Math.pow((-y - 0.58) / 0.42, 2) : 1;
        const lowerTaper = t > 0.42 ? 1 - 0.78 * Math.pow((t - 0.42) / 0.58, 1.55) : 1;
        const capBlend = t < 0.08 ? Math.sin((t / 0.08) * Math.PI * 0.5) : 1;
        const width = 0.98 * topArch * lowerTaper * capBlend;
        const sq = (v: number) => Math.sign(v) * Math.pow(Math.abs(v), 0.76);
        x = sq(cosP) * width;
        z = sq(sinP) * width * 0.64;
        const crestLift = (1 - Math.min(1, x * x * 1.4)) * (y < -0.5 ? 0.12 : 0);
        y = -0.92 + t * 1.94 - crestLift;
      } else if (shapeId === "drop") {
        const topTaper = y < 0 ? 1 - 0.56 * Math.pow(-y, 1.35) : 1 + 0.1 * Math.sin(y * Math.PI);
        x *= 0.96 * topTaper;
        z *= 0.94 * topTaper;
        y = y < 0 ? y * 1.12 : y * 0.92;
        if (y < -0.5) x += 0.08 * Math.pow((-y - 0.5) / 0.62, 2);
      } else if (shapeId === "cat") {
        x *= 1.0;
        z *= 0.9;
        y *= 0.92;
        const earLeft = Math.exp(-((x + 0.54) ** 2 + (y + 0.66) ** 2 + (z - 0.04) ** 2) / 0.075);
        const earRight = Math.exp(-((x - 0.54) ** 2 + (y + 0.66) ** 2 + (z - 0.04) ** 2) / 0.075);
        y -= (earLeft + earRight) * 0.52;
        x += (earRight - earLeft) * 0.16;
      } else if (shapeId === "ghost") {
        if (y > 0.2) {
          const t = (y - 0.2) / 0.8;
          const wave = Math.cos(phi * 4) * 0.2 * t;
          y = 0.2 + t * 0.74 + wave;
          const skirt = 0.92 + 0.09 * t;
          x = cosP * skirt;
          z = sinP * skirt;
        } else {
          x *= 0.92;
          z *= 0.92;
          y *= 1.02;
        }
      } else if (shapeId === "trigon") {
        const t = (y + 1) * 0.5;
        const width = 0.24 + 0.9 * Math.pow(t, 0.72) * (1 - 0.18 * Math.pow(t, 4));
        x = cosP * width;
        z = sinP * width * 0.88;
        y = -1.04 + t * 1.96;
      } else if (shapeId === "sprout") {
        x *= 0.96;
        y *= 0.94;
        z *= 0.94;
        const sproutBump = Math.exp(-((x - 0.18) ** 2 + (y + 0.86) ** 2 + z ** 2) / 0.08);
        y -= sproutBump * 0.36;
        x += sproutBump * 0.22;
      } else if (shapeId === "cloud") {
        const peakL = Math.exp(-((x + 0.44) ** 2 + (y + 0.62) ** 2) / 0.16);
        const peakR = Math.exp(-((x - 0.44) ** 2 + (y + 0.62) ** 2) / 0.16);
        const dip = Math.exp(-(x ** 2 + (y + 0.85) ** 2) / 0.08);
        x *= 1.04;
        z *= 0.9;
        y = y * 0.92 - (peakL + peakR) * 0.26 + dip * 0.22;
      } else if (shapeId === "pebble") {
        const sq = (v: number) => Math.sign(v) * Math.pow(Math.abs(v), 0.84);
        x = sq(x) * 1.02;
        y = sq(y) * 0.93 + 0.03;
        z = sq(z) * 0.92;
      } else if (shapeId === "starlet") {
        const lobe = 1 + 0.2 * Math.cos(4 * Math.atan2(y, x)) * Math.pow(Math.max(0, 1 - Math.abs(z)), 0.7);
        x *= 0.94 * lobe;
        y *= 0.94 * lobe;
        z *= 0.86;
      } else if (shapeId === "bear") {
        x *= 0.98;
        y *= 0.94;
        z *= 0.92;
        const earL = Math.exp(-((x + 0.62) ** 2 + (y + 0.68) ** 2 + (z - 0.04) ** 2) / 0.095);
        const earR = Math.exp(-((x - 0.62) ** 2 + (y + 0.68) ** 2 + (z - 0.04) ** 2) / 0.095);
        x += (earR - earL) * 0.22;
        y -= (earL + earR) * 0.34;
      } else if (shapeId === "bunny") {
        x *= 0.92;
        y = y * 0.84 + 0.14;
        z *= 0.88;
        const bL = Math.exp(-((x + 0.36) ** 2 / 0.055 + (y + 0.62) ** 2 / 0.12 + z ** 2 / 0.09));
        const bR = Math.exp(-((x - 0.36) ** 2 / 0.055 + (y + 0.62) ** 2 / 0.12 + z ** 2 / 0.09));
        y -= (bL + bR) * 0.62;
        x += (bR - bL) * 0.1;
      } else if (shapeId === "crown") {
        x *= 1.0;
        y = y * 0.86 + 0.1;
        z *= 0.9;
        const cL = Math.exp(-((x + 0.58) ** 2 + (y + 0.6) ** 2) / 0.065);
        const cM = Math.exp(-(x ** 2 + (y + 0.72) ** 2) / 0.06);
        const cR = Math.exp(-((x - 0.58) ** 2 + (y + 0.6) ** 2) / 0.065);
        y -= cL * 0.52 + cM * 0.62 + cR * 0.52;
      } else if (shapeId === "acorn") {
        const cap = y < -0.15 ? 1.12 : 0.92 * (1 - 0.16 * Math.pow(Math.max(0, y), 2));
        x *= cap;
        z *= cap * 0.92;
        y *= 0.96;
        const stem = Math.exp(-(x ** 2 + (y + 0.92) ** 2 + z ** 2) / 0.035);
        y -= stem * 0.28;
      } else if (shapeId === "heart") {
        const topDip = Math.exp(-(x ** 2 + (y + 0.85) ** 2) / 0.12);
        const lobeL = Math.exp(-((x + 0.46) ** 2 + (y + 0.55) ** 2) / 0.22);
        const lobeR = Math.exp(-((x - 0.46) ** 2 + (y + 0.55) ** 2) / 0.22);
        const bottomTaper = y > 0 ? 1 - 0.46 * Math.pow(y, 1.35) : 1.04;
        x *= bottomTaper;
        z *= bottomTaper * 0.88;
        y = y * 0.94 + topDip * 0.28 - (lobeL + lobeR) * 0.16;
      } else if (shapeId === "diamond") {
        const a = Math.pow(Math.abs(x), 1.35) + Math.pow(Math.abs(y), 1.35) + Math.pow(Math.abs(z), 1.5);
        const norm = a > 0.0001 ? 1 / Math.pow(a, 1 / 1.35) : 1;
        x *= norm * 1.04;
        y *= norm * 1.06;
        z *= norm * 0.88;
      } else if (shapeId === "flower") {
        const ang = Math.atan2(y, x);
        const pet = 1 + 0.16 * Math.cos(5 * ang - Math.PI * 0.5) * Math.pow(Math.max(0, 1 - Math.abs(z)), 0.6);
        x *= 0.94 * pet;
        y *= 0.94 * pet;
        z *= 0.86;
      } else if (shapeId === "bell") {
        const flare = y > -0.1 ? 0.86 + 0.26 * Math.pow((y + 0.1) / 1.1, 1.2) : 0.86;
        x *= flare;
        z *= flare * 0.9;
        y = y * 0.92 + 0.04;
        const finial = Math.exp(-(x ** 2 + (y + 0.86) ** 2 + z ** 2) / 0.05);
        y -= finial * 0.28;
      } else if (shapeId === "hexagon") {
        const ang = Math.atan2(y, x);
        const hexR = 0.96 + 0.075 * Math.cos(6 * ang) * Math.pow(Math.max(0, 1 - Math.abs(z)), 0.5);
        x *= hexR;
        y *= hexR;
        z *= 0.88;
      } else if (shapeId === "flame") {
        const taper = y < 0 ? 1 - 0.52 * Math.pow(-y, 1.2) : 1.02;
        const flick = y < -0.25 ? Math.sin((-y - 0.25) * 4.2) * 0.18 : 0;
        x = x * 0.95 * taper + flick;
        z *= 0.9 * taper;
        y = y < 0 ? y * 1.15 : y * 0.9;
      }

      pts.push([x, y, z]);
    }
  }

  MESH_CACHE.set(shapeId, pts);
  return pts;
}

/* ── 5. 3D Projection & Saturn Ring Depth-Sorting ──────────────────────── */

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

const ANCHOR_Y = 0.85;
const CAM_D = 4.4;
const RAD_BASE = 34;

export function projectSilhouettePath(shapeId: ThreePaceShape, pose: BotPose): string {
  const pts = buildMesh3D(shapeId);
  const SECTORS = 64;
  const maxR = new Float32Array(SECTORS);
  const q = quatFromEuler(pose.yaw, pose.pitch, pose.roll);

  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    const qx = p[0] * pose.scaleX;
    const qy = ANCHOR_Y + (p[1] - ANCHOR_Y) * pose.scaleY;
    const qz = p[2] * pose.scaleX;

    const [rx, ry, rz] = rotateVecByQuat([qx, qy, qz], q);
    const persp = CAM_D / (CAM_D - rz);
    const px = rx * persp;
    const py = ry * persp;

    const r = Math.hypot(px, py);
    if (r < 0.001) continue;
    let a = Math.atan2(py, px);
    if (a < 0) a += Math.PI * 2;
    const idx = Math.floor((a / (Math.PI * 2)) * SECTORS) % SECTORS;
    if (r > maxR[idx]!) maxR[idx] = r;
    const prev = (idx + SECTORS - 1) % SECTORS;
    const next = (idx + 1) % SECTORS;
    if (r * 0.975 > maxR[prev]!) maxR[prev] = r * 0.975;
    if (r * 0.975 > maxR[next]!) maxR[next] = r * 0.975;
  }

  const smooth = new Float32Array(SECTORS);
  for (let k = 0; k < SECTORS; k++) {
    const km = (k + SECTORS - 1) % SECTORS;
    const kp = (k + 1) % SECTORS;
    smooth[k] = maxR[km]! * 0.15 + maxR[k]! * 0.7 + maxR[kp]! * 0.15;
  }

  const cx = 50 + pose.offsetX;
  const cy = 53 + pose.offsetY;
  const radScale = RAD_BASE * pose.scale;
  const ring: [number, number][] = [];
  for (let k = 0; k < SECTORS; k++) {
    const a = ((k + 0.5) / SECTORS) * Math.PI * 2;
    ring.push([cx + Math.cos(a) * smooth[k]! * radScale, cy + Math.sin(a) * smooth[k]! * radScale]);
  }

  const n = ring.length;
  const mid = (a: [number, number], b: [number, number]): [number, number] => [
    (a[0] + b[0]) * 0.5,
    (a[1] + b[1]) * 0.5,
  ];
  const start = mid(ring[n - 1]!, ring[0]!);
  let d = `M${start[0].toFixed(2)} ${start[1].toFixed(2)}`;
  for (let k = 0; k < n; k++) {
    const curr = ring[k]!;
    const next = ring[(k + 1) % n]!;
    const m = mid(curr, next);
    d += ` Q${curr[0].toFixed(2)} ${curr[1].toFixed(2)} ${m[0].toFixed(2)} ${m[1].toFixed(2)}`;
  }
  return `${d} Z`;
}

/** Projects the 3D orbital Saturn ring for `planet` into back (`rz <= 0`) and front (`rz > 0`) SVG arcs. */
function renderPlanetRings(
  pose: BotPose,
  color: string,
): { back: string; front: string } {
  const SEGMENTS = 48;
  const RING_RADIUS = 1.24;
  // Tilted ring plane: pitched ~18 deg forward and rolled ~-22 deg for iconic Saturn angle
  const qTilt = quatFromEuler(0, 0.34, -0.38);
  const qBody = quatFromEuler(pose.yaw, pose.pitch, pose.roll);
  const cx = 50 + pose.offsetX;
  const cy = 53 + pose.offsetY;
  const radScale = RAD_BASE * pose.scale;

  const projected: { x: number; y: number; z: number }[] = [];
  for (let i = 0; i <= SEGMENTS; i++) {
    const a = (i / SEGMENTS) * Math.PI * 2;
    // Equatorial circle in XZ plane, then tilted into local planet space
    const local = rotateVecByQuat([Math.cos(a) * RING_RADIUS, 0, Math.sin(a) * RING_RADIUS], qTilt);
    const qx = local[0] * pose.scaleX;
    const qy = ANCHOR_Y + (local[1] - ANCHOR_Y) * pose.scaleY;
    const qz = local[2] * pose.scaleX;
    const [rx, ry, rz] = rotateVecByQuat([qx, qy, qz], qBody);
    const persp = CAM_D / (CAM_D - rz);
    projected.push({
      x: cx + rx * persp * radScale,
      y: cy + ry * persp * radScale,
      z: rz,
    });
  }

  let backD = "";
  let frontD = "";
  let inBack = false;
  let inFront = false;

  for (let i = 0; i < SEGMENTS; i++) {
    const p0 = projected[i]!;
    const p1 = projected[i + 1]!;
    const avgZ = (p0.z + p1.z) * 0.5;
    if (avgZ <= 0) {
      backD += inBack
        ? ` L${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`
        : ` M${p0.x.toFixed(2)} ${p0.y.toFixed(2)} L${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`;
      inBack = true;
      inFront = false;
    } else {
      frontD += inFront
        ? ` L${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`
        : ` M${p0.x.toFixed(2)} ${p0.y.toFixed(2)} L${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`;
      inFront = true;
      inBack = false;
    }
  }

  const sw = (5.2 * pose.scale).toFixed(2);
  const hlSw = (2.1 * pose.scale).toFixed(2);
  const back = backD
    ? `<path d="${backD.trim()}" fill="none" stroke="${color}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" opacity="0.72" />`
    : "";
  const front = frontD
    ? `<path d="${frontD.trim()}" fill="none" stroke="${color}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" />` +
      `<path d="${frontD.trim()}" fill="none" stroke="#FFFFFF" stroke-width="${hlSw}" stroke-linecap="round" stroke-linejoin="round" opacity="0.34" />`
    : "";

  return { back, front };
}

function projectPoint3D(
  x: number,
  y: number,
  z: number,
  pose: BotPose,
  q: Quat,
): { px: number; py: number; nz: number; persp: number } {
  const qx = x * pose.scaleX;
  const qy = ANCHOR_Y + (y - ANCHOR_Y) * pose.scaleY;
  const qz = z * pose.scaleX;
  const [rx, ry, rz] = rotateVecByQuat([qx, qy, qz], q);
  const persp = CAM_D / (CAM_D - rz);
  return {
    px: 50 + pose.offsetX + rx * persp * RAD_BASE * pose.scale,
    py: 53 + pose.offsetY + ry * persp * RAD_BASE * pose.scale,
    nz: rz,
    persp,
  };
}

/* ── 6. 3D Surface-Projected Expressive Faces (ZERO Grok `||`) ─────────── */

export function renderProjectedFace(
  face: ThreePaceFace,
  state: ThreePaceCoreState,
  pose: BotPose,
  blinkScale: number,
): string {
  const eyeYaw = pose.yaw * 1.04 + pose.eyeLeadX;
  const eyePitch = pose.pitch * 1.04 + pose.eyeLeadY;
  const qFace = quatFromEuler(eyeYaw, eyePitch, pose.roll);

  const left = projectPoint3D(-0.25, -0.02, 0.92, pose, qFace);
  const right = projectPoint3D(0.25, -0.02, 0.92, pose, qFace);
  const mouth = projectPoint3D(0, 0.21, 0.92, pose, qFace);

  const c = state === "approval" ? "#FDE68A" : "#FFFFFF";
  const rotDeg = (pose.roll * 180) / Math.PI;
  let out = "";

  const drawEye = (pt: { px: number; py: number; nz: number; persp: number }, side: "L" | "R"): string => {
    if (pt.nz < 0.14) return "";
    const vis = Math.min(1, (pt.nz - 0.14) / 0.35);
    const foreshortenX = Math.max(0.42, pt.nz) * pt.persp * pose.scale;
    const scaleY = pt.persp * pose.scale * (state === "sleeping" ? 1 : blinkScale);
    const tf = `translate(${pt.px.toFixed(2)} ${pt.py.toFixed(2)}) rotate(${rotDeg.toFixed(1)}) scale(${foreshortenX.toFixed(3)} ${scaleY.toFixed(3)})`;

    if (state === "happy" || state === "celebrate") {
      return `<g transform="${tf}" opacity="${vis.toFixed(2)}"><path d="M-5.5 1.8 Q0 -5 5.5 1.8" fill="none" stroke="${c}" stroke-width="3.4" stroke-linecap="round" /></g>`;
    }
    if (state === "sleeping") {
      return `<g transform="${tf}" opacity="${vis.toFixed(2)}"><path d="M-5.2 -0.6 Q0 4.6 5.2 -0.6" fill="none" stroke="${c}" stroke-width="3.2" stroke-linecap="round" /></g>`;
    }
    if (state === "working" || state === "writing") {
      const slant =
        side === "L"
          ? "M-5.8 -2.2 L5.8 0.2 C5.8 3.6 3.2 5.4 0 5.4 C-3.2 5.4 -5.8 2.8 -5.8 -2.2 Z"
          : "M5.8 -2.2 L-5.8 0.2 C-5.8 3.6 -3.2 5.4 0 5.4 C3.2 5.4 5.8 2.8 5.8 -2.2 Z";
      return `<g transform="${tf}" opacity="${vis.toFixed(2)}"><path d="${slant}" fill="${c}" /></g>`;
    }
    if (state === "thinking") {
      const r = side === "L" ? 4.3 : 5.3;
      return `<g transform="${tf}" opacity="${vis.toFixed(2)}"><circle cx="0" cy="-1.2" r="${r}" fill="${c}" /></g>`;
    }
    if (state === "approval") {
      return `<g transform="${tf}" opacity="${vis.toFixed(2)}"><circle cx="0" cy="0" r="5.2" fill="${c}" /></g>`;
    }
    if (state === "listening" || state === "alerting") {
      const r = state === "alerting" ? 5.4 : 5.1;
      return `<g transform="${tf}" opacity="${vis.toFixed(2)}"><circle cx="0" cy="0" r="${r}" fill="${c}" /></g>`;
    }
    if (state === "searching") {
      return `<g transform="${tf}" opacity="${vis.toFixed(2)}"><ellipse cx="0" cy="0" rx="5.2" ry="4.4" fill="${c}" /></g>`;
    }

    switch (face) {
      case "boba": {
        const r = side === "L" ? 5.2 : 4.2;
        return `<g transform="${tf}" opacity="${vis.toFixed(2)}"><circle cx="0" cy="0" r="${r}" fill="${c}" /></g>`;
      }
      case "crescent":
        return `<g transform="${tf}" opacity="${vis.toFixed(2)}"><path d="M-5.2 1.8 Q0 -4.5 5.2 1.8" fill="none" stroke="${c}" stroke-width="3.3" stroke-linecap="round" /></g>`;
      case "chill":
        return `<g transform="${tf}" opacity="${vis.toFixed(2)}"><path d="M-5.4 -1.6 L5.4 -1.6 C5.4 2.4 3 4.8 0 4.8 C-3 4.8 -5.4 2.4 -5.4 -1.6 Z" fill="${c}" /></g>`;
      case "wink":
        return side === "L"
          ? `<g transform="${tf}" opacity="${vis.toFixed(2)}"><circle cx="0" cy="0" r="4.8" fill="${c}" /></g>`
          : `<g transform="${tf}" opacity="${vis.toFixed(2)}"><path d="M-5 1.6 Q0 -4.2 5 1.6" fill="none" stroke="${c}" stroke-width="3.3" stroke-linecap="round" /></g>`;
      case "oval":
        return `<g transform="${tf}" opacity="${vis.toFixed(2)}"><rect x="-5.6" y="-2.9" width="11.2" height="5.8" rx="2.9" fill="${c}" /></g>`;
      case "wide":
      default:
        return `<g transform="${tf}" opacity="${vis.toFixed(2)}"><circle cx="0" cy="0" r="4.8" fill="${c}" /></g>`;
    }
  };

  out += drawEye(left, "L") + drawEye(right, "R");

  if (mouth.nz > 0.25) {
    const mVis = Math.min(1, (mouth.nz - 0.25) / 0.35);
    const mTf = `translate(${mouth.px.toFixed(2)} ${mouth.py.toFixed(2)}) rotate(${rotDeg.toFixed(1)}) scale(${(Math.max(0.45, mouth.nz) * mouth.persp * pose.scale).toFixed(3)} ${(mouth.persp * pose.scale).toFixed(3)})`;
    if (state === "happy" || state === "celebrate") {
      out += `<g transform="${mTf}" opacity="${mVis.toFixed(2)}"><path d="M-4.2 -0.5 Q0 4.2 4.2 -0.5" fill="none" stroke="${c}" stroke-width="2.6" stroke-linecap="round" /></g>`;
    } else if (state === "thinking" || state === "listening") {
      out += `<g transform="${mTf}" opacity="${(mVis * 0.85).toFixed(2)}"><circle cx="0" cy="0" r="1.9" fill="${c}" /></g>`;
    } else if (state === "approval" || state === "queued") {
      out += `<g transform="${mTf}" opacity="${mVis.toFixed(2)}"><path d="M-3.5 0 L3.5 0" fill="none" stroke="${c}" stroke-width="2.5" stroke-linecap="round" /></g>`;
    } else if (state === "alerting") {
      out += `<g transform="${mTf}" opacity="${mVis.toFixed(2)}"><circle cx="0" cy="0.5" r="2.3" fill="${c}" /></g>`;
    } else if (state === "idle" && (face === "boba" || face === "wink")) {
      out += `<g transform="${mTf}" opacity="${(mVis * 0.88).toFixed(2)}"><path d="M-3.4 -0.4 Q0 2.8 3.4 -0.4" fill="none" stroke="${c}" stroke-width="2.4" stroke-linecap="round" /></g>`;
    } else if (state === "idle" && face === "wide") {
      out += `<g transform="${mTf}" opacity="${(mVis * 0.82).toFixed(2)}"><circle cx="0" cy="0" r="1.7" fill="${c}" /></g>`;
    }
  }

  return out;
}

function renderAccessories(state: ThreePaceCoreState, color: string, t: number): string {
  if (state === "celebrate") {
    const s1 = 0.65 + 0.45 * Math.sin(t * 7);
    const s2 = 0.65 + 0.45 * Math.sin(t * 7 + 2);
    const s3 = 0.65 + 0.45 * Math.sin(t * 7 + 4);
    return (
      `<circle cx="14" cy="20" r="${(2.6 * s1).toFixed(2)}" fill="#F97316" opacity="${s1.toFixed(2)}" />` +
      `<circle cx="86" cy="18" r="${(2.4 * s2).toFixed(2)}" fill="#10B981" opacity="${s2.toFixed(2)}" />` +
      `<circle cx="88" cy="46" r="${(2.0 * s3).toFixed(2)}" fill="#3B82F6" opacity="${s3.toFixed(2)}" />`
    );
  }
  if (state === "thinking") {
    const p1 = 0.45 + 0.45 * Math.sin(t * 4);
    const p2 = 0.45 + 0.45 * Math.sin(t * 4 - 1.2);
    return (
      `<circle cx="83" cy="22" r="2.6" fill="${color}" opacity="${p1.toFixed(2)}" />` +
      `<circle cx="90" cy="13" r="1.7" fill="${color}" opacity="${p2.toFixed(2)}" />`
    );
  }
  if (state === "working") {
    const deg = (t * 170) % 360;
    return `<circle cx="50" cy="53" r="44" fill="none" stroke="${color}" stroke-width="2.2" stroke-dasharray="22 254" stroke-linecap="round" opacity="0.6" transform="rotate(${deg.toFixed(1)} 50 53)" />`;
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
  // Default fill in BotAvatar is 0.6; map 0.6 -> 1.0 nicely while honoring custom fills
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
  const bodyPath = projectSilhouettePath(shape, pose);
  const faceMarkup = renderProjectedFace(face, state, pose, blinkScale);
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
  const parts = renderThreePaceBotInnerMarkup(shape, face, ink, state, pose, 1, 0);
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100" shape-rendering="geometricPrecision" style="display:block;overflow:visible;">` +
    parts.accMarkup +
    parts.backRing +
    `<path d="${parts.bodyPath}" fill="${ink}" />` +
    parts.faceMarkup +
    parts.frontRing +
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
  const bodyPath = projectSilhouettePath(shape, pose);
  const rings = shape === "planet" ? renderPlanetRings(pose, "#000000") : { back: "", front: "" };
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100" shape-rendering="geometricPrecision" style="display:block;overflow:visible;">` +
    rings.back +
    `<path d="${bodyPath}" fill="#000000" />` +
    rings.front +
    `</svg>`
  );
}

/* ── 8. Shared Single-rAF Live Spring Controller ───────────────────────── */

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
let masterRafId: number | null = null;
let masterLastTime = 0;

let globalPointerX = 0;
let globalPointerY = 0;
let globalPointerActive = false;
let pointerListenersAttached = false;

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

function scheduleMasterLoop() {
  if (masterRafId !== null || typeof window === "undefined") return;
  masterLastTime = performance.now();
  masterRafId = window.requestAnimationFrame(masterTick);
}

function masterTick(now: number) {
  masterRafId = null;
  if (activeControllers.size === 0) return;

  const dt = Math.min(0.05, Math.max(0.001, (now - masterLastTime) / 1000));
  masterLastTime = now;
  const t = now / 1000;

  for (const actor of Array.from(activeControllers)) {
    const keepRunning = actor.step(dt, t);
    if (!keepRunning) {
      activeControllers.delete(actor);
    }
  }

  if (activeControllers.size > 0) {
    masterRafId = window.requestAnimationFrame(masterTick);
  }
}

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

  private accEl: SVGGElement;
  private backRingEl: SVGGElement;
  private bodyEl: SVGPathElement;
  private faceEl: SVGGElement;
  private frontRingEl: SVGGElement;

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
    this.phase = (hashSeed(opts.seed) % 628) / 100;
    this.blinkTimer = 1.6 + ((hashSeed(opts.seed + ":b") % 350) / 100);

    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("width", String(opts.size));
    svg.setAttribute("height", String(opts.size));
    svg.setAttribute("viewBox", "0 0 100 100");
    svg.setAttribute("shape-rendering", "geometricPrecision");
    svg.style.display = "block";
    svg.style.overflow = "visible";

    this.accEl = document.createElementNS(svgNS, "g");
    this.backRingEl = document.createElementNS(svgNS, "g");
    this.bodyEl = document.createElementNS(svgNS, "path");
    this.bodyEl.setAttribute("fill", this.ink);
    this.faceEl = document.createElementNS(svgNS, "g");
    this.frontRingEl = document.createElementNS(svgNS, "g");

    svg.appendChild(this.accEl);
    svg.appendChild(this.backRingEl);
    svg.appendChild(this.bodyEl);
    svg.appendChild(this.faceEl);
    svg.appendChild(this.frontRingEl);

    container.replaceChildren(svg);

    if (!this.isStatic && (this.followPointer || this.interactive)) {
      ensurePointerListener();
    }

    // Immediate zero-timer rest render
    this.renderFrame(0);
    this.syncActivation();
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
    if (this.isStatic) {
      this.renderFrame(0);
      return;
    }
    // Kick the loop so even returning to "idle" smoothly spring-settles to rest before sleeping!
    activeControllers.add(this);
    scheduleMasterLoop();
  }

  setHovered(hovered: boolean) {
    if (this.destroyed || this.isStatic || this.hovered === hovered) return;
    this.hovered = hovered;
    if (hovered) {
      this.vsy += 1.4;
      this.vsx -= 1.1;
      this.voy -= 4.5;
    }
    activeControllers.add(this);
    scheduleMasterLoop();
  }

  poke(kind: "spin" | "nod" | "bounce" = "bounce") {
    if (this.destroyed || this.isStatic) return;
    this.pokeTimer = 0.65;
    if (kind === "spin") {
      this.vyaw += 11.5;
      this.voy -= 14;
      this.vsx += 3.2;
      this.vsy -= 3.4;
    } else if (kind === "nod") {
      this.vpitch += 5.4;
      this.voy -= 8;
    } else {
      this.vsx += 4.6;
      this.vsy -= 4.8;
      this.voy -= 16;
      this.vroll += (Math.random() > 0.5 ? 1 : -1) * 4.2;
      this.vyaw += (Math.random() > 0.5 ? 1 : -1) * 3.8;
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
        const dx = (globalPointerX - cx) / 280;
        const dy = (globalPointerY - cy) / 280;
        const mag = Math.hypot(dx, dy);
        const clamp = mag > 1 ? 1 / mag : 1;
        gazeYaw = dx * clamp * 0.34;
        gazePitch = dy * clamp * 0.24;
      }
    }

    let directYaw = false;
    if (this.state === "idle") {
      if (activeLoop) {
        const breathe = Math.sin(lt * 2.1);
        tYaw = this.hovered || this.followPointer ? gazeYaw : REST_POSE_BASE.yaw;
        tPitch = this.hovered || this.followPointer ? gazePitch : REST_POSE_BASE.pitch;
        tRoll = (this.hovered || this.followPointer ? gazeYaw * 0.16 : REST_POSE_BASE.roll) + Math.sin(lt * 1.4) * 0.025;
        tSx = 1 + breathe * 0.022;
        tSy = 1 - breathe * 0.022;
        tOy = -Math.abs(breathe) * 1.5;
        tEyeLeadX = gazeYaw * 0.12;
        tEyeLeadY = gazePitch * 0.1;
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
      tYaw = -0.34 + Math.sin(lt * 1.2) * 0.16;
      tPitch = -0.34 + Math.cos(lt * 1.6) * 0.09;
      tRoll = -0.18 + Math.sin(lt * 1.2) * 0.06;
      tSx = 0.98;
      tSy = 1.03;
      tOy = -2.2 + Math.sin(lt * 2) * 1.4;
      tEyeLeadX = -0.14;
      tEyeLeadY = -0.18;
    } else if (this.state === "working") {
      const beat = Math.sin(lt * 7.5);
      tYaw = gazeYaw * 0.3 + Math.sin(lt * 3.6) * 0.22;
      tPitch = 0.12 + beat * 0.12;
      tRoll = Math.sin(lt * 3.6) * 0.08;
      tSx = 1 + beat * 0.055;
      tSy = 1 - beat * 0.055;
      tOy = -Math.max(0, beat) * 2.5;
    } else if (this.state === "approval") {
      const sway = Math.sin(lt * 2.6);
      const nod = Math.sin(lt * 5.2) * 0.08;
      tYaw = gazeYaw * 0.4 + sway * 0.24;
      tPitch = -0.04 + nod;
      tRoll = sway * 0.12;
      tSx = 1.03;
      tSy = 1.03;
      tOy = -2;
    } else if (this.state === "happy") {
      const bounce = Math.abs(Math.sin(lt * 4.4));
      tYaw = Math.sin(lt * 2.2) * 0.3;
      tPitch = -0.1 * bounce;
      tRoll = Math.sin(lt * 4.4) * 0.14;
      tSx = 1.05 - bounce * 0.09;
      tSy = 0.95 + bounce * 0.1;
      tOy = -bounce * 5.5;
    } else if (this.state === "celebrate") {
      const cycle = (lt % 2.1) / 2.1;
      if (cycle < 0.18) {
        const k = Math.sin((cycle / 0.18) * Math.PI);
        tSx = 1 + k * 0.18;
        tSy = 1 - k * 0.2;
        tOy = k * 3;
      } else if (cycle < 0.78) {
        const p = (cycle - 0.18) / 0.6;
        const arc = Math.sin(p * Math.PI);
        this.yaw = p * Math.PI * 2;
        this.vyaw = 0;
        directYaw = true;
        tPitch = -0.18 * arc;
        tRoll = Math.sin(p * Math.PI * 2) * 0.14;
        tSx = 0.93;
        tSy = 1.08;
        tOy = -arc * 12;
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
      [this.yaw, this.vyaw] = stepSpring(this.yaw, this.vyaw, tYaw, 90, 9.5, dt);
    }
    [this.pitch, this.vpitch] = stepSpring(this.pitch, this.vpitch, tPitch, 90, 9.5, dt);
    [this.roll, this.vroll] = stepSpring(this.roll, this.vroll, tRoll, 85, 8.8, dt);
    [this.sx, this.vsx] = stepSpring(this.sx, this.vsx, tSx, 180, 10.5, dt);
    [this.sy, this.vsy] = stepSpring(this.sy, this.vsy, tSy, 180, 10.5, dt);
    [this.ox, this.vox] = stepSpring(this.ox, this.vox, tOx, 160, 11, dt);
    [this.oy, this.voy] = stepSpring(this.oy, this.voy, tOy, 160, 11, dt);
    [this.eyeLeadX, this.veyeLeadX] = stepSpring(this.eyeLeadX, this.veyeLeadX, tEyeLeadX, 110, 11, dt);
    [this.eyeLeadY, this.veyeLeadY] = stepSpring(this.eyeLeadY, this.veyeLeadY, tEyeLeadY, 110, 11, dt);

    if (activeLoop) {
      this.blinkTimer -= dt;
      if (this.blinkTimer <= 0) {
        this.blinkTimer = 2.4 + Math.random() * 4.2;
      }
      const isBlinkWindow =
        this.blinkTimer < 0.13 &&
        this.state !== "happy" &&
        this.state !== "celebrate" &&
        this.state !== "sleeping";
      this.blinkScale += ((isBlinkWindow ? 0.08 : 1) - this.blinkScale) * Math.min(1, dt * 28);
    } else {
      this.blinkScale += (1 - this.blinkScale) * Math.min(1, dt * 20);
    }

    if (this.pokeTimer > 0) {
      this.pokeTimer = Math.max(0, this.pokeTimer - dt);
    }

    this.renderFrame(lt);

    if (!activeLoop && this.isSettled()) {
      // Snap cleanly to rest pose and sleep with 0% CPU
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
      this.renderFrame(0);
      return false;
    }

    return true;
  }

  private renderFrame(t: number) {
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
    const visualState: ThreePaceCoreState = this.pokeTimer > 0.15 ? "happy" : this.state;
    const parts = renderThreePaceBotInnerMarkup(this.shape, this.face, this.ink, visualState, pose, this.blinkScale, t);
    this.accEl.innerHTML = parts.accMarkup;
    this.backRingEl.innerHTML = parts.backRing;
    this.bodyEl.setAttribute("d", parts.bodyPath);
    this.faceEl.innerHTML = parts.faceMarkup;
    this.frontRingEl.innerHTML = parts.frontRing;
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
