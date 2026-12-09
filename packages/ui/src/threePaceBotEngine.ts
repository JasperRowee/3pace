import {
  EXTRA_AVATAR_COLORS,
  LIVING_PALETTES,
  LIVING_PALETTE_IDS,
  THREE_PACE_SHAPES,
  extraAvatarColorValue,
  parseLivingAvatarSpec,
  type LivingAccessory,
  type LivingAvatarSpec,
  type LivingPalette,
  type LivingPattern,
  type ThreePaceShape,
} from "@3pace/shared";

export type { LivingAccessory, ThreePaceShape };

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
  | "handoff"
  | "sad";

export type Quat = readonly [number, number, number, number];
export type Vec3 = readonly [number, number, number];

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

export const THREE_PACE_FACES: readonly ThreePaceFace[] = [
  "sweet",
  "smile",
  "curious",
  "wink",
  "cool",
  "spark",
] as const;

export const BASE_COLOR_HEX: Record<string, string> = Object.fromEntries(
  LIVING_PALETTE_IDS.map((id) => [id, LIVING_PALETTES[id].c1]),
);

const SAFE_HEX_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;
const SAFE_RGB_COLOR_RE = /^rgba?\([^<>'";]+\)$/;

/* ── 1. Deterministic Seeding & Compatibility Resolvers ─────────────────── */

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
  return parseLivingAvatarSpec(rawShape, null, seed).shape;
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

export function resolveThreePaceColor(
  rawColor?: string | null,
  seed = "bot-default",
): { color: string; ink: string } {
  const spec = parseLivingAvatarSpec(null, rawColor, seed);
  return {
    color: spec.paletteId,
    ink: spec.palette.c1,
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
    case "sad":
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
    case "failure":
    case "confused":
      return "sad";
    case "angry":
    case "scared":
    case "suspicious":
    case "surprised":
    case "notifying":
      return "alerting";
    case "sending":
    case "receiving":
    case "spawning":
    case "dragging":
    case "waking":
      return "handoff";
    case "editing":
    case "testing":
    case "uploading":
    case "loading":
    case "progress":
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

/* ── 2. Compatibility Math Helpers ──────────────────────────────────────── */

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

/* ── 3. 64-Point Polar Living Shapes Engine ─────────────────────────────── */

export const LIVING_POLAR_POINTS = 64;

export function evalShapeRadius(shapeId: ThreePaceShape | "pokeSquish" | string, theta: number): number {
  switch (shapeId) {
    case "circle":
      return 46.5;
    case "squircle": {
      // Superellipse n=4.2 (Apple app-icon fullness)
      const c = Math.abs(Math.cos(theta));
      const s = Math.abs(Math.sin(theta));
      return 45.5 / Math.pow(Math.pow(c, 4.2) + Math.pow(s, 4.2), 1 / 4.2);
    }
    case "hex": {
      // Soft rounded hexagon
      const sector = Math.PI / 3;
      const a = (((theta + Math.PI / 6) % sector) + sector) % sector - sector / 2;
      const flatR = 42.5 / Math.cos(a);
      return 46.5 * 0.42 + flatR * 0.58;
    }
    case "scallop":
      // Material 3 Expressive 8-lobe soft flower (high fill area)
      return 43.2 + 4.4 * Math.cos(8 * theta);
    case "clover":
      // Soft 4-lobe pillow clover
      return 42.8 + 4.8 * Math.cos(4 * (theta - Math.PI / 4));
    case "arch": {
      // Architectural dome top + crisp rounded square base
      if (Math.sin(theta) < 0) return 46.2;
      const c = Math.abs(Math.cos(theta));
      const s = Math.abs(Math.sin(theta));
      return 45.2 / Math.pow(Math.pow(c, 5.0) + Math.pow(s, 5.0), 1 / 5.0);
    }
    case "cloud":
      // 6-lobe soft cloud with high fill area
      return 43.5 + 4.2 * Math.cos(6 * theta + Math.PI / 6);
    case "diamond": {
      // Soft rounded diamond superellipse rotated 45°
      const a = theta - Math.PI / 4;
      const c = Math.abs(Math.cos(a));
      const s = Math.abs(Math.sin(a));
      return 45.2 / Math.pow(Math.pow(c, 3.2) + Math.pow(s, 3.2), 1 / 3.2);
    }
    case "pokeSquish": {
      const c = Math.cos(theta);
      const s = Math.sin(theta);
      const rx = 50.5;
      const ry = 37.5;
      return (rx * ry) / Math.hypot(ry * c, rx * s) + 2.2 * Math.sin(2 * theta);
    }
    default:
      return 46.5;
  }
}

const SHAPE_RADII_CACHE = new Map<string, Float32Array>();

export function getShapeRadii(shapeId: ThreePaceShape | "pokeSquish" | string): Float32Array {
  const cached = SHAPE_RADII_CACHE.get(shapeId);
  if (cached) return cached;
  const arr = new Float32Array(LIVING_POLAR_POINTS);
  for (let i = 0; i < LIVING_POLAR_POINTS; i++) {
    arr[i] = evalShapeRadius(shapeId, (i / LIVING_POLAR_POINTS) * Math.PI * 2);
  }
  SHAPE_RADII_CACHE.set(shapeId, arr);
  return arr;
}

export function radiiToPath(
  radii: ArrayLike<number>,
  rotRad = 0,
  scaleX = 1,
  scaleY = 1,
): string {
  const n = radii.length;
  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const th = (i / n) * Math.PI * 2 + rotRad;
    const r = radii[i]!;
    xs[i] = 50 + Math.cos(th) * r * scaleX;
    ys[i] = 50 + Math.sin(th) * r * scaleY;
  }
  let d = "";
  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;
    const mx = (xs[i]! + xs[next]!) * 0.5;
    const my = (ys[i]! + ys[next]!) * 0.5;
    if (i === 0) {
      d += `M ${mx.toFixed(2)} ${my.toFixed(2)} `;
    } else {
      d += `Q ${xs[i]!.toFixed(2)} ${ys[i]!.toFixed(2)} ${mx.toFixed(2)} ${my.toFixed(2)} `;
    }
  }
  const mx0 = (xs[0]! + xs[1]!) * 0.5;
  const my0 = (ys[0]! + ys[1]!) * 0.5;
  d += `Q ${xs[0]!.toFixed(2)} ${ys[0]!.toFixed(2)} ${mx0.toFixed(2)} ${my0.toFixed(2)} Z`;
  return d;
}

/* ── 4. Geometric Pattern & Living Face Renderers ───────────────────────── */

export function renderLivingBgSvg(pattern: LivingPattern, palette: LivingPalette): string {
  const { c1, c2, c3 } = palette;
  switch (pattern) {
    case "wave":
      return (
        `<rect width="100" height="100" fill="${c1}"/>` +
        `<path d="M-10 42 Q25 18 55 42 T115 38 L115 110 L-10 110 Z" fill="${c2}"/>` +
        `<path d="M-10 78 Q30 62 65 80 T115 74 L115 110 L-10 110 Z" fill="${c3}"/>`
      );
    case "horizon":
      return (
        `<rect width="100" height="100" fill="${c1}"/>` +
        `<rect y="56" width="100" height="44" fill="${c2}"/>` +
        `<rect y="84" width="100" height="16" fill="${c3}"/>`
      );
    case "diagonal":
      return (
        `<rect width="100" height="100" fill="${c1}"/>` +
        `<polygon points="0,0 100,0 0,100" fill="${c2}"/>` +
        `<circle cx="84" cy="84" r="24" fill="${c3}"/>`
      );
    case "arch":
      return (
        `<rect width="100" height="100" fill="${c3}"/>` +
        `<path d="M12 105 L12 46 A38 38 0 0 1 88 46 L88 105 Z" fill="${c1}"/>` +
        `<path d="M12 46 A38 38 0 0 1 88 46 Z" fill="${c2}"/>`
      );
    case "orb":
      return (
        `<rect width="100" height="100" fill="${c1}"/>` +
        `<circle cx="28" cy="26" r="44" fill="${c2}"/>` +
        `<circle cx="82" cy="82" r="26" fill="${c3}"/>`
      );
    case "stripes":
      return (
        `<rect width="100" height="100" fill="${c1}"/>` +
        `<polygon points="-20,65 65,-20 112,-20 -20,112" fill="${c2}"/>` +
        `<polygon points="28,120 120,28 120,66 66,120" fill="${c3}"/>`
      );
    case "rings":
      return (
        `<rect width="100" height="100" fill="${c1}"/>` +
        `<circle cx="56" cy="54" r="44" fill="${c2}"/>` +
        `<circle cx="56" cy="54" r="24" fill="${c3}"/>`
      );
    case "checker":
      return (
        `<rect width="100" height="100" fill="${c1}"/>` +
        `<rect x="33.33" y="0" width="33.34" height="33.34" fill="${c2}"/>` +
        `<rect x="0" y="33.33" width="33.34" height="33.34" fill="${c2}"/>` +
        `<rect x="66.66" y="33.33" width="33.34" height="33.34" fill="${c2}"/>` +
        `<rect x="33.33" y="66.66" width="33.34" height="33.34" fill="${c2}"/>` +
        `<rect x="66.66" y="0" width="33.34" height="33.34" fill="${c3}"/>` +
        `<rect x="0" y="66.66" width="33.34" height="33.34" fill="${c3}"/>`
      );
    case "sunrise":
      return (
        `<rect width="100" height="100" fill="${c1}"/>` +
        `<path d="M12 66 A38 38 0 0 1 88 66 Z" fill="${c3}"/>` +
        `<rect y="64" width="100" height="36" fill="${c2}"/>`
      );
    case "split":
      return (
        `<rect width="50" height="100" fill="${c1}"/>` +
        `<rect x="50" width="50" height="100" fill="${c2}"/>` +
        `<circle cx="84" cy="20" r="22" fill="${c3}"/>`
      );
    case "dots":
      return (
        `<rect width="100" height="100" fill="${c1}"/>` +
        `<circle cx="18" cy="20" r="15" fill="${c2}"/>` +
        `<circle cx="82" cy="24" r="18" fill="${c3}"/>` +
        `<circle cx="22" cy="82" r="19" fill="${c3}"/>` +
        `<circle cx="80" cy="80" r="14" fill="${c2}"/>`
      );
    case "ribbon":
      return (
        `<rect width="100" height="100" fill="${c1}"/>` +
        `<path d="M-12 22 C22 -6 44 58 112 20 L112 60 C46 98 20 34 -12 62 Z" fill="${c2}"/>` +
        `<path d="M-12 66 C26 42 54 96 112 68 L112 112 L-12 112 Z" fill="${c3}"/>`
      );
    case "prism":
      return (
        `<rect width="100" height="100" fill="${c1}"/>` +
        `<polygon points="0,0 100,0 52,58" fill="${c2}"/>` +
        `<polygon points="100,0 100,100 52,58" fill="${c3}"/>`
      );
    case "quarter":
    default:
      return (
        `<rect width="50" height="50" fill="${c1}"/>` +
        `<rect x="50" width="50" height="50" fill="${c2}"/>` +
        `<rect y="50" width="50" height="50" fill="${c3}"/>` +
        `<rect x="50" y="50" width="50" height="50" fill="${c1}"/>`
      );
  }
}

export type LivingFaceMode =
  | "idle"
  | "thinking"
  | "working"
  | "celebrate"
  | "poke"
  | "approval"
  | "sleeping"
  | "sad"
  | "handoff";

function stateToFaceMode(state: ThreePaceCoreState | "poke"): LivingFaceMode {
  switch (state) {
    case "poke":
      return "poke";
    case "celebrate":
    case "happy":
      return "celebrate";
    case "working":
    case "writing":
      return "working";
    case "thinking":
    case "searching":
    case "queued":
      return "thinking";
    case "approval":
    case "alerting":
      return "approval";
    case "sleeping":
      return "sleeping";
    case "sad":
      return "sad";
    case "handoff":
      return "handoff";
    default:
      return "idle";
  }
}

export function isHatAccessory(accessory: LivingAccessory): boolean {
  return (
    accessory === "beanie" ||
    accessory === "cap" ||
    accessory === "beret" ||
    accessory === "tophat" ||
    accessory === "crown"
  );
}

export function isOuterAccessory(accessory: LivingAccessory): boolean {
  return isHatAccessory(accessory) || accessory === "headphones";
}

export function getBodyTransformForAccessory(accessory: LivingAccessory): string {
  if (isHatAccessory(accessory)) {
    return "translate(50 55) scale(0.88) translate(-50 -50)";
  }
  if (accessory === "headphones") {
    return "translate(50 52) scale(0.88) translate(-50 -50)";
  }
  return "";
}

function resolveAccessoryArg(
  accessory?: LivingAccessory | null,
  glasses?: boolean,
): LivingAccessory {
  if (accessory && accessory !== "none") return accessory;
  return glasses ? "glasses" : "none";
}

/** Neck accessories rendered cleanly at the lower edge inside clip-path (y=76..99). */
export function renderLivingNeckSvg(palette: LivingPalette, accessory: LivingAccessory): string {
  const main = palette.dark ? palette.c3 : palette.ink;
  const sub = palette.dark ? palette.c1 : palette.eyeBg;
  switch (accessory) {
    case "tie":
      return (
        `<polygon points="37,76 50,84 42,88" fill="${sub}" opacity="0.92"/>` +
        `<polygon points="63,76 50,84 58,88" fill="${sub}" opacity="0.92"/>` +
        `<polygon points="45,76 55,76 53.5,83 46.5,83" fill="${main}"/>` +
        `<polygon points="46.5,83 53.5,83 57.5,99 42.5,99" fill="${main}"/>`
      );
    case "bowtie":
      return (
        `<polygon points="50,84 32,76.5 32,91.5" fill="${main}"/>` +
        `<polygon points="50,84 68,76.5 68,91.5" fill="${main}"/>` +
        `<rect x="46.2" y="79.5" width="7.6" height="9" rx="2.8" fill="${palette.dark ? palette.c2 : main}" stroke="${sub}" stroke-width="1.2"/>`
      );
    case "scarf":
      return (
        `<rect x="2" y="77" width="96" height="13.5" rx="6.5" fill="${main}"/>` +
        `<line x1="8" y1="83.75" x2="92" y2="83.75" stroke="${palette.c2}" stroke-width="2.4" opacity="0.78"/>` +
        `<path d="M62 84 L75 84 L77 101 L60 101 Z" fill="${main}"/>` +
        `<line x1="63" y1="93" x2="75" y2="93" stroke="${palette.c2}" stroke-width="2.2" opacity="0.8"/>`
      );
    default:
      return "";
  }
}

/** Hat & outer accessories rendered on an UNCLIPPED `.hat-g` layer at the top of the SVG. */
export function renderLivingHatSvg(palette: LivingPalette, accessory: LivingAccessory): string {
  const main = palette.dark ? palette.c3 : palette.ink;
  const trim = palette.dark ? palette.c2 : palette.c2;
  const light = palette.dark ? palette.c1 : palette.eyeBg;
  switch (accessory) {
    case "beanie":
      return (
        `<circle cx="50" cy="6.5" r="4.6" fill="${trim}"/>` +
        `<path d="M26 21 C26 7 74 7 74 21 Z" fill="${main}"/>` +
        `<rect x="23" y="16.5" width="54" height="8" rx="4" fill="${trim}"/>` +
        `<line x1="33" y1="17.5" x2="33" y2="23.5" stroke="${main}" stroke-width="1.6" stroke-linecap="round" opacity="0.45"/>` +
        `<line x1="44" y1="17.5" x2="44" y2="23.5" stroke="${main}" stroke-width="1.6" stroke-linecap="round" opacity="0.45"/>` +
        `<line x1="56" y1="17.5" x2="56" y2="23.5" stroke="${main}" stroke-width="1.6" stroke-linecap="round" opacity="0.45"/>` +
        `<line x1="67" y1="17.5" x2="67" y2="23.5" stroke="${main}" stroke-width="1.6" stroke-linecap="round" opacity="0.45"/>`
      );
    case "cap":
      return (
        `<circle cx="48" cy="9" r="2.4" fill="${trim}"/>` +
        `<path d="M24 21.5 C24 8 72 8 72 21.5 Z" fill="${main}"/>` +
        `<path d="M48 17.5 Q76 15.5 87 21.5 Q74 24.5 46 22 Z" fill="${trim}"/>` +
        `<path d="M24 20.5 Q48 18.5 72 20.5" fill="none" stroke="${light}" stroke-width="1.3" opacity="0.4"/>`
      );
    case "beret":
      return (
        `<g transform="rotate(-9 50 17)">` +
        `<path d="M50 9 L51.5 3.5" fill="none" stroke="${main}" stroke-width="2.6" stroke-linecap="round"/>` +
        `<path d="M21 20 C22 7.5 78 7 80 19 Q50 24.5 21 20 Z" fill="${main}"/>` +
        `<path d="M27 19.5 Q50 22.5 73 19" fill="none" stroke="${trim}" stroke-width="2.4" stroke-linecap="round"/>` +
        `</g>`
      );
    case "tophat":
      return (
        `<rect x="32" y="3.5" width="36" height="16.5" rx="3" fill="${main}"/>` +
        `<rect x="32" y="14" width="36" height="4.2" fill="${palette.dark ? palette.c2 : palette.c1}"/>` +
        `<rect x="21" y="18.2" width="58" height="4.8" rx="2.4" fill="${main}"/>`
      );
    case "crown":
      return (
        `<polygon points="28,22.5 25,8.5 39,15 50,5.5 61,15 75,8.5 72,22.5" fill="#F5C451" stroke="#D97706" stroke-width="1.4" stroke-linejoin="round"/>` +
        `<rect x="27.5" y="19.2" width="45" height="3.8" rx="1.6" fill="#D97706"/>` +
        `<circle cx="25" cy="8" r="2.2" fill="#FDE047"/>` +
        `<circle cx="50" cy="4.8" r="2.5" fill="#FDE047"/>` +
        `<circle cx="75" cy="8" r="2.2" fill="#FDE047"/>`
      );
    case "headphones":
      return (
        `<path d="M10 52 C10 8 90 8 90 52" fill="none" stroke="${main}" stroke-width="5.6" stroke-linecap="round"/>` +
        `<path d="M24 16 C38 8 62 8 76 16" fill="none" stroke="${trim}" stroke-width="2.6" stroke-linecap="round"/>` +
        `<rect x="2.5" y="39" width="11.5" height="25" rx="5.5" fill="${main}"/>` +
        `<rect x="11" y="42.5" width="3.8" height="18" rx="1.9" fill="${trim}"/>` +
        `<rect x="86" y="39" width="11.5" height="25" rx="5.5" fill="${main}"/>` +
        `<rect x="85.2" y="42.5" width="3.8" height="18" rx="1.9" fill="${trim}"/>`
      );
    default:
      return "";
  }
}

export function renderLivingFaceSvg(
  palette: LivingPalette,
  state: ThreePaceCoreState | "poke" = "idle",
  glassesOrAccessory: boolean | LivingAccessory = false,
): string {
  const mode = stateToFaceMode(state);
  const stroke = palette.dark ? "#F5C451" : palette.ink;
  const accessory: LivingAccessory =
    typeof glassesOrAccessory === "boolean"
      ? glassesOrAccessory
        ? "glasses"
        : "none"
      : glassesOrAccessory;

  const blushMarkup =
    accessory === "blush"
      ? `<ellipse cx="21.5" cy="61.5" rx="7.8" ry="4.4" fill="#FF7B9C" opacity="0.56"/>` +
        `<ellipse cx="78.5" cy="61.5" rx="7.8" ry="4.4" fill="#FF7B9C" opacity="0.56"/>`
      : "";

  let eyeOverlay = "";
  if (accessory === "glasses") {
    eyeOverlay =
      `<g fill="none" stroke="${stroke}" stroke-width="3.2">` +
      `<circle cx="34" cy="48" r="14.5"/>` +
      `<circle cx="66" cy="48" r="14.5"/>` +
      `<line x1="48.5" y1="48" x2="51.5" y2="48"/>` +
      `</g>`;
  } else if (accessory === "shades") {
    const lensFill = palette.dark ? "#0B0D12" : palette.ink;
    const frameStroke = palette.dark ? "#F5C451" : palette.ink;
    eyeOverlay =
      `<g>` +
      `<rect x="18.5" y="38.5" width="29" height="19.5" rx="6" fill="${lensFill}" stroke="${frameStroke}" stroke-width="2.4"/>` +
      `<rect x="52.5" y="38.5" width="29" height="19.5" rx="6" fill="${lensFill}" stroke="${frameStroke}" stroke-width="2.4"/>` +
      `<line x1="47.5" y1="44" x2="52.5" y2="44" stroke="${frameStroke}" stroke-width="3.2" stroke-linecap="round"/>` +
      `<line x1="23.5" y1="53" x2="32.5" y2="42.5" stroke="#FFFFFF" stroke-width="2.4" stroke-linecap="round" opacity="0.34"/>` +
      `<line x1="57.5" y1="53" x2="66.5" y2="42.5" stroke="#FFFFFF" stroke-width="2.4" stroke-linecap="round" opacity="0.34"/>` +
      `</g>`;
  }

  const gl = blushMarkup + eyeOverlay;

  if (mode === "celebrate") {
    return (
      `<path d="M24 50 Q34 36 44 50" fill="none" stroke="${stroke}" stroke-width="5.4" stroke-linecap="round"/>` +
      `<path d="M56 50 Q66 36 76 50" fill="none" stroke="${stroke}" stroke-width="5.4" stroke-linecap="round"/>` +
      `<path d="M40 64 Q50 74 60 64" fill="none" stroke="${stroke}" stroke-width="4.2" stroke-linecap="round"/>` +
      gl
    );
  }

  if (mode === "poke") {
    return (
      `<circle cx="34" cy="46" r="14" fill="${palette.eyeBg}"/>` +
      `<circle cx="66" cy="46" r="14" fill="${palette.eyeBg}"/>` +
      `<circle cx="34" cy="46" r="5.5" fill="${palette.ink}"/>` +
      `<circle cx="66" cy="46" r="5.5" fill="${palette.ink}"/>` +
      `<circle cx="50" cy="69" r="5.5" fill="${stroke}"/>` +
      gl
    );
  }

  if (mode === "working") {
    return (
      `<path d="M22 48 A12 12 0 0 0 46 48 Z" fill="${palette.eyeBg}"/>` +
      `<path d="M54 48 A12 12 0 0 0 78 48 Z" fill="${palette.eyeBg}"/>` +
      `<g class="pupils-g">` +
      `<circle cx="34" cy="51.5" r="5.2" fill="${palette.ink}"/>` +
      `<circle cx="66" cy="51.5" r="5.2" fill="${palette.ink}"/>` +
      `</g>` +
      `<line x1="21" y1="45" x2="47" y2="48.5" stroke="${stroke}" stroke-width="3.6" stroke-linecap="round"/>` +
      `<line x1="79" y1="45" x2="53" y2="48.5" stroke="${stroke}" stroke-width="3.6" stroke-linecap="round"/>` +
      gl
    );
  }

  if (mode === "sleeping") {
    return (
      `<path d="M24 50 Q34 59 44 50" fill="none" stroke="${stroke}" stroke-width="4.8" stroke-linecap="round"/>` +
      `<path d="M56 50 Q66 59 76 50" fill="none" stroke="${stroke}" stroke-width="4.8" stroke-linecap="round"/>` +
      gl
    );
  }

  if (mode === "sad") {
    return (
      `<g class="eyes-g">` +
      `<circle cx="34" cy="51" r="11.5" fill="${palette.eyeBg}"/>` +
      `<circle cx="66" cy="51" r="11.5" fill="${palette.eyeBg}"/>` +
      `<g class="pupils-g">` +
      `<circle cx="34" cy="54" r="5.8" fill="${palette.ink}"/>` +
      `<circle cx="66" cy="54" r="5.8" fill="${palette.ink}"/>` +
      `</g>` +
      `</g>` +
      `<line x1="23" y1="39.5" x2="43" y2="35.5" stroke="${stroke}" stroke-width="3.4" stroke-linecap="round"/>` +
      `<line x1="77" y1="39.5" x2="57" y2="35.5" stroke="${stroke}" stroke-width="3.4" stroke-linecap="round"/>` +
      `<path d="M43 70 Q50 64 57 70" fill="none" stroke="${stroke}" stroke-width="3.6" stroke-linecap="round"/>` +
      gl
    );
  }

  if (mode === "approval") {
    return (
      `<g class="eyes-g">` +
      `<circle cx="34" cy="47.5" r="13.4" fill="${palette.eyeBg}"/>` +
      `<circle cx="66" cy="47.5" r="13.4" fill="${palette.eyeBg}"/>` +
      `<g class="pupils-g">` +
      `<circle cx="34.5" cy="47.5" r="6.4" fill="${palette.ink}"/>` +
      `<circle cx="66.5" cy="47.5" r="6.4" fill="${palette.ink}"/>` +
      `<circle cx="37" cy="44.8" r="2.2" fill="${palette.eyeBg}"/>` +
      `<circle cx="69" cy="44.8" r="2.2" fill="${palette.eyeBg}"/>` +
      `</g>` +
      `</g>` +
      gl
    );
  }

  // idle / thinking / handoff
  return (
    `<g class="eyes-g">` +
    `<circle cx="34" cy="48" r="12" fill="${palette.eyeBg}"/>` +
    `<circle cx="66" cy="48" r="12" fill="${palette.eyeBg}"/>` +
    `<g class="pupils-g">` +
    `<circle cx="35" cy="48.5" r="6.2" fill="${palette.ink}"/>` +
    `<circle cx="67" cy="48.5" r="6.2" fill="${palette.ink}"/>` +
    `</g>` +
    `</g>` +
    gl
  );
}

/* ── 5. Static Zero-Timer SVG Renderer (LRU Cached) ─────────────────────── */

export interface StaticBotSvgOptions {
  seed?: string;
  shape?: string | null;
  color?: string | null;
  pattern?: LivingPattern | null;
  accessory?: LivingAccessory | null;
  glasses?: boolean;
  state?: string | null;
  size?: number;
  fill?: number;
  id?: string;
}

const STATIC_SVG_CACHE = new Map<string, string>();
const MAX_STATIC_CACHE = 260;
let svgUidSeq = 1;

function nextClipId(prefix: string, customId?: string): string {
  if (customId) return `${prefix}_${customId}`;
  svgUidSeq = (svgUidSeq + 1) % 1_000_000;
  return `${prefix}_${svgUidSeq}`;
}

export function renderThreePaceBotSvg(opts: StaticBotSvgOptions): string {
  const seed = opts.seed || "bot-default";
  const parsed = parseLivingAvatarSpec(opts.shape, opts.color, seed);
  const shape = parsed.shape;
  const pattern = opts.pattern ?? parsed.pattern;
  const accessory: LivingAccessory =
    opts.accessory !== undefined
      ? resolveAccessoryArg(opts.accessory, opts.glasses)
      : opts.glasses !== undefined
        ? opts.glasses
          ? "glasses"
          : "none"
        : parsed.accessory;
  const palette = parsed.palette;
  const state = normalizeBotState(opts.state);
  const size = opts.size ?? 32;

  const cacheKey = `${shape}|${pattern}|${palette.id}|${accessory}|${state}|${size}|${opts.id ?? ""}`;
  if (opts.id) {
    const cached = STATIC_SVG_CACHE.get(cacheKey);
    if (cached) {
      STATIC_SVG_CACHE.delete(cacheKey);
      STATIC_SVG_CACHE.set(cacheKey, cached);
      return cached;
    }
  }

  const clipId = nextClipId("tp_ls_clip", opts.id);
  const d = radiiToPath(getShapeRadii(shape));
  const bodyTransform = getBodyTransformForAccessory(accessory);
  const neckSvg = renderLivingNeckSvg(palette, accessory);
  const hatSvg = renderLivingHatSvg(palette, accessory);
  const bodyOpen = bodyTransform ? `<g class="body-scale-g" transform="${bodyTransform}">` : `<g class="body-scale-g">`;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100" shape-rendering="geometricPrecision" style="display:block;overflow:visible;">` +
    `<defs><clipPath id="${clipId}"><path class="morph-clip-path" d="${d}"/></clipPath></defs>` +
    bodyOpen +
    `<g clip-path="url(#${clipId})">` +
    `<g class="bg-g">${renderLivingBgSvg(pattern, palette)}</g>` +
    `<g class="neck-g">${neckSvg}</g>` +
    `<g class="face-g">${renderLivingFaceSvg(palette, state, accessory)}</g>` +
    `</g>` +
    `</g>` +
    `<g class="hat-g">${hatSvg}</g>` +
    `</svg>`;

  if (opts.id) {
    if (STATIC_SVG_CACHE.size >= MAX_STATIC_CACHE) {
      const oldest = STATIC_SVG_CACHE.keys().next().value;
      if (oldest !== undefined) STATIC_SVG_CACHE.delete(oldest);
    }
    STATIC_SVG_CACHE.set(cacheKey, svg);
  }
  return svg;
}

/** Returns just the solid silhouette SVG (kept for backwards compatibility). */
export function renderThreePaceSilhouetteSvg(opts: StaticBotSvgOptions): string {
  const seed = opts.seed || "bot-default";
  const shape = resolveThreePaceShape(opts.shape, seed);
  const size = opts.size ?? 32;
  const d = radiiToPath(getShapeRadii(shape));
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100" shape-rendering="geometricPrecision" style="display:block;overflow:visible;">` +
    `<path d="${d}" fill="#000000"/>` +
    `</svg>`
  );
}

/* ── 6. Shared Single-rAF 64-Point Living Morph Controller ──────────────── */

export interface LivingBotSpecInput {
  shape: ThreePaceShape;
  pattern: LivingPattern;
  palette: LivingPalette;
  accessory?: LivingAccessory;
  glasses?: boolean;
}

export interface ThreePaceBotControllerOptions {
  seed: string;
  shape: ThreePaceShape;
  pattern?: LivingPattern;
  palette?: LivingPalette;
  accessory?: LivingAccessory;
  glasses?: boolean;
  ink?: string;
  state: ThreePaceCoreState;
  size: number;
  fill?: number;
  isStatic?: boolean;
  followPointer?: boolean;
  interactive?: boolean;
}

export interface ThreePaceBotController {
  setState: (state: ThreePaceCoreState) => void;
  setSpec: (spec: LivingBotSpecInput) => void;
  setSize: (size: number) => void;
  setHovered: (hovered: boolean) => void;
  poke: (kind?: "spin" | "nod" | "bounce") => void;
  destroy: () => void;
}

const SVG_NS = "http://www.w3.org/2000/svg";

// Shared pointer state across all active controllers
let pointerNx = 0;
let pointerNy = 0;
let pointerListenerBound = false;

function handleGlobalPointerMove(e: PointerEvent) {
  if (typeof window === "undefined" || window.innerWidth <= 0 || window.innerHeight <= 0) return;
  pointerNx = (e.clientX / window.innerWidth - 0.5) * 6.5;
  pointerNy = (e.clientY / window.innerHeight - 0.5) * 5.0;
}

function ensurePointerListener() {
  if (pointerListenerBound || typeof window === "undefined") return;
  pointerListenerBound = true;
  window.addEventListener("pointermove", handleGlobalPointerMove, { passive: true });
}

function releasePointerListenerIfIdle() {
  if (!pointerListenerBound || activeControllers.size > 0 || typeof window === "undefined") return;
  pointerListenerBound = false;
  window.removeEventListener("pointermove", handleGlobalPointerMove);
}

const activeControllers = new Set<LiveLivingBotActor>();
let rafId: number | null = null;
let lastRafMs = 0;

function tickAllControllers(nowMs: number) {
  rafId = null;
  if (activeControllers.size === 0) return;

  if (typeof document !== "undefined" && document.hidden) {
    lastRafMs = nowMs;
    rafId = requestAnimationFrame(tickAllControllers);
    return;
  }

  const dt = lastRafMs > 0 ? Math.min(0.05, Math.max(0.001, (nowMs - lastRafMs) * 0.001)) : 1 / 60;
  lastRafMs = nowMs;

  for (const actor of activeControllers) {
    actor.tick(nowMs, dt);
  }

  if (activeControllers.size > 0) {
    rafId = requestAnimationFrame(tickAllControllers);
  }
}

function scheduleSharedLoop() {
  if (rafId !== null || activeControllers.size === 0 || typeof requestAnimationFrame === "undefined") return;
  lastRafMs = typeof performance !== "undefined" ? performance.now() : Date.now();
  rafId = requestAnimationFrame(tickAllControllers);
}

const IDLE_THROTTLE_MS = 83; // ~12fps when settled in idle

class LiveLivingBotActor implements ThreePaceBotController {
  private container: HTMLElement;
  private svgEl: SVGSVGElement;
  private clipPathEl: SVGPathElement;
  private bodyScaleGroupEl: SVGGElement;
  private bgGroupEl: SVGGElement;
  private neckGroupEl: SVGGElement;
  private faceGroupEl: SVGGElement;
  private hatGroupEl: SVGGElement;
  private eyesGroupEl: SVGGElement | null = null;
  private pupilsGroupEl: SVGGElement | null = null;

  private shape: ThreePaceShape;
  private pattern: LivingPattern;
  private palette: LivingPalette;
  private accessory: LivingAccessory;
  private state: ThreePaceCoreState;
  private followPointer: boolean;
  private hovered = false;
  private visible = true;
  private destroyed = false;

  private curr: Float32Array;
  private vel: Float32Array;
  private phase: number;
  private pokeStartMs = 0;
  private pokeUntilMs = 0;
  private lastFaceMode: LivingFaceMode | null = null;
  private lastTickMs = 0;
  private settled = false;

  private observer: IntersectionObserver | null = null;
  private clickHandler: (() => void) | null = null;

  constructor(container: HTMLElement, opts: ThreePaceBotControllerOptions) {
    this.container = container;
    const fallbackSpec: LivingAvatarSpec = parseLivingAvatarSpec(opts.shape, opts.ink ?? null, opts.seed);
    this.shape = opts.shape ?? fallbackSpec.shape;
    this.pattern = opts.pattern ?? fallbackSpec.pattern;
    this.palette = opts.palette ?? fallbackSpec.palette;
    this.accessory =
      opts.accessory !== undefined
        ? resolveAccessoryArg(opts.accessory, opts.glasses)
        : opts.glasses !== undefined
          ? opts.glasses
            ? "glasses"
            : "none"
          : fallbackSpec.accessory;
    this.state = opts.state;
    this.followPointer = Boolean(opts.followPointer);
    this.phase = ((hashSeed(opts.seed) % 628) / 100);

    const baseRadii = getShapeRadii(this.shape);
    this.curr = new Float32Array(baseRadii);
    this.vel = new Float32Array(LIVING_POLAR_POINTS);

    const clipId = nextClipId("tp_live_clip");
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 100 100");
    svg.setAttribute("width", String(opts.size));
    svg.setAttribute("height", String(opts.size));
    svg.setAttribute("shape-rendering", "geometricPrecision");
    svg.style.display = "block";
    svg.style.width = "100%";
    svg.style.height = "100%";
    svg.style.overflow = "visible";

    const defs = document.createElementNS(SVG_NS, "defs");
    const clipPath = document.createElementNS(SVG_NS, "clipPath");
    clipPath.setAttribute("id", clipId);
    const pathEl = document.createElementNS(SVG_NS, "path");
    pathEl.setAttribute("class", "morph-clip-path");
    pathEl.setAttribute("d", radiiToPath(this.curr));
    clipPath.appendChild(pathEl);
    defs.appendChild(clipPath);
    svg.appendChild(defs);

    const bodyScaleG = document.createElementNS(SVG_NS, "g");
    bodyScaleG.setAttribute("class", "body-scale-g");
    const initBodyTf = getBodyTransformForAccessory(this.accessory);
    if (initBodyTf) bodyScaleG.setAttribute("transform", initBodyTf);

    const contentG = document.createElementNS(SVG_NS, "g");
    contentG.setAttribute("clip-path", `url(#${clipId})`);

    const bgG = document.createElementNS(SVG_NS, "g");
    bgG.setAttribute("class", "bg-g");
    bgG.innerHTML = renderLivingBgSvg(this.pattern, this.palette);

    const neckG = document.createElementNS(SVG_NS, "g");
    neckG.setAttribute("class", "neck-g");
    neckG.innerHTML = renderLivingNeckSvg(this.palette, this.accessory);

    const faceG = document.createElementNS(SVG_NS, "g");
    faceG.setAttribute("class", "face-g");

    const hatG = document.createElementNS(SVG_NS, "g");
    hatG.setAttribute("class", "hat-g");
    hatG.innerHTML = renderLivingHatSvg(this.palette, this.accessory);

    contentG.appendChild(bgG);
    contentG.appendChild(neckG);
    contentG.appendChild(faceG);
    bodyScaleG.appendChild(contentG);
    svg.appendChild(bodyScaleG);
    svg.appendChild(hatG);

    this.svgEl = svg;
    this.clipPathEl = pathEl;
    this.bodyScaleGroupEl = bodyScaleG;
    this.bgGroupEl = bgG;
    this.neckGroupEl = neckG;
    this.faceGroupEl = faceG;
    this.hatGroupEl = hatG;

    this.syncFaceDom(this.state);

    container.replaceChildren(svg);

    if (opts.interactive !== false) {
      this.clickHandler = () => this.poke("bounce");
      svg.addEventListener("click", this.clickHandler);
    }

    if (typeof IntersectionObserver !== "undefined") {
      this.observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            this.visible = entry.isIntersecting;
          }
        },
        { threshold: 0.01 },
      );
      this.observer.observe(container);
    }

    if (!opts.isStatic) {
      activeControllers.add(this);
      ensurePointerListener();
      scheduleSharedLoop();
    }
  }

  private syncFaceDom(state: ThreePaceCoreState | "poke") {
    const mode = stateToFaceMode(state);
    if (this.lastFaceMode === mode) return;
    this.lastFaceMode = mode;
    this.faceGroupEl.innerHTML = renderLivingFaceSvg(this.palette, state, this.accessory);
    this.eyesGroupEl = this.faceGroupEl.querySelector(".eyes-g");
    this.pupilsGroupEl = this.faceGroupEl.querySelector(".pupils-g");
  }

  private forceRebuildVisuals() {
    this.bgGroupEl.innerHTML = renderLivingBgSvg(this.pattern, this.palette);
    const bodyTf = getBodyTransformForAccessory(this.accessory);
    if (bodyTf) {
      this.bodyScaleGroupEl.setAttribute("transform", bodyTf);
    } else {
      this.bodyScaleGroupEl.removeAttribute("transform");
    }
    this.neckGroupEl.innerHTML = renderLivingNeckSvg(this.palette, this.accessory);
    this.hatGroupEl.innerHTML = renderLivingHatSvg(this.palette, this.accessory);
    this.lastFaceMode = null;
    const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
    const isPoking = nowMs < this.pokeUntilMs;
    this.syncFaceDom(isPoking ? "poke" : this.state);
  }

  setState(next: ThreePaceCoreState) {
    if (this.destroyed) return;
    if (this.state === next) return;
    this.state = next;
    this.settled = false;
    const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (nowMs >= this.pokeUntilMs) {
      this.syncFaceDom(this.state);
    }
  }

  setSpec(spec: LivingBotSpecInput) {
    if (this.destroyed) return;
    const nextAccessory: LivingAccessory =
      spec.accessory !== undefined
        ? resolveAccessoryArg(spec.accessory, spec.glasses)
        : spec.glasses !== undefined
          ? spec.glasses
            ? "glasses"
            : "none"
          : "none";
    const shapeChanged = this.shape !== spec.shape;
    const bgChanged =
      this.pattern !== spec.pattern ||
      this.palette.id !== spec.palette.id ||
      this.palette.c1 !== spec.palette.c1;
    const accessoryChanged = this.accessory !== nextAccessory;

    this.shape = spec.shape;
    this.pattern = spec.pattern;
    this.palette = spec.palette;
    this.accessory = nextAccessory;

    if (shapeChanged) {
      this.settled = false;
    }
    if (bgChanged || accessoryChanged) {
      this.forceRebuildVisuals();
    }
  }

  setSize(size: number) {
    if (this.destroyed) return;
    this.svgEl.setAttribute("width", String(size));
    this.svgEl.setAttribute("height", String(size));
  }

  setHovered(hovered: boolean) {
    if (this.destroyed) return;
    this.hovered = hovered;
    if (hovered) this.settled = false;
  }

  poke(_kind?: "spin" | "nod" | "bounce") {
    if (this.destroyed) return;
    const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
    this.pokeStartMs = nowMs;
    this.pokeUntilMs = nowMs + 720;
    this.settled = false;
    for (let i = 0; i < LIVING_POLAR_POINTS; i++) {
      const th = (i / LIVING_POLAR_POINTS) * Math.PI * 2;
      this.vel[i] = this.vel[i]! + Math.cos(2 * th) * 140;
    }
    this.syncFaceDom("poke");
  }

  tick(nowMs: number, dt: number) {
    if (this.destroyed || !this.visible) return;

    const isPoking = nowMs < this.pokeUntilMs;
    const mode: ThreePaceCoreState | "poke" = isPoking ? "poke" : this.state;

    // Sync face when poke finishes
    this.syncFaceDom(mode);

    const isQuietState = mode === "idle" || mode === "listening" || mode === "sleeping";
    const needsHighFps = !isQuietState || isPoking || this.hovered || this.followPointer || !this.settled;

    if (!needsHighFps && nowMs - this.lastTickMs < IDLE_THROTTLE_MS) {
      return;
    }
    const effectiveDt = this.lastTickMs > 0 ? Math.min(0.05, Math.max(0.001, (nowMs - this.lastTickMs) * 0.001)) : dt;
    this.lastTickMs = nowMs;

    const t = nowMs * 0.001;
    const baseArr = getShapeRadii(this.shape);
    const stiff = mode === "poke" ? 185 : 130;
    const damp = mode === "poke" ? 7.5 : 12;

    let maxDelta = 0;
    let maxVel = 0;
    const isThinking = mode === "thinking" || mode === "searching" || mode === "queued";
    const isWorking = mode === "working" || mode === "writing";
    const isCelebrate = mode === "celebrate" || mode === "happy";
    const isHandoff = mode === "handoff";
    const isApproval = mode === "approval" || mode === "alerting";
    const isSleeping = mode === "sleeping";
    const isSad = mode === "sad";

    for (let i = 0; i < LIVING_POLAR_POINTS; i++) {
      const ang = (i / LIVING_POLAR_POINTS) * Math.PI * 2;
      let tgt = baseArr[i]!;

      if (isThinking) {
        tgt += Math.sin(3 * ang + t * 2.8 + this.phase) * 2.5 + Math.cos(2 * ang - t * 2.0) * 1.6;
      } else if (isCelebrate) {
        tgt += Math.sin(6 * ang + t * 4.5) * 2.2 + Math.sin(t * 7) * 1.4;
      } else if (isHandoff) {
        tgt += Math.sin(4 * ang + t * 4.2 + this.phase) * 2.0;
      } else if (mode === "poke") {
        const elapsed = (nowMs - this.pokeStartMs) * 0.001;
        if (elapsed < 0.22) {
          tgt += Math.cos(2 * ang) * 8.5;
        }
      } else if (isSad) {
        // Subtle downward droop
        tgt += Math.sin(ang) * 1.6;
      }

      const prevCurr = this.curr[i]!;
      const nextVel = (this.vel[i]! + (tgt - prevCurr) * stiff * effectiveDt) * Math.exp(-damp * effectiveDt);
      const nextCurr = prevCurr + nextVel * effectiveDt;
      this.vel[i] = nextVel;
      this.curr[i] = nextCurr;

      const dErr = Math.abs(tgt - nextCurr);
      if (dErr > maxDelta) maxDelta = dErr;
      const vAbs = Math.abs(nextVel);
      if (vAbs > maxVel) maxVel = vAbs;
    }

    this.settled = isQuietState && maxDelta < 0.08 && maxVel < 0.4;

    const rot = isWorking
      ? t * 0.85
      : isCelebrate
        ? Math.sin(t * 6) * 0.14
        : 0;

    let sx = 1;
    let sy = 1;
    if (isCelebrate) {
      sx = 1 + Math.sin(t * 7.5) * 0.06;
      sy = 1 - Math.sin(t * 7.5) * 0.06;
    } else if (isApproval) {
      const pulse = 1 + Math.sin(t * 4) * 0.035;
      sx = pulse;
      sy = pulse;
    } else if (isSleeping) {
      const breath = Math.sin(t * 1.3 + this.phase) * 0.025;
      sx = 1 + breath;
      sy = 1 - breath * 0.8;
    }

    const pathD = radiiToPath(this.curr, rot, sx, sy);
    this.clipPathEl.setAttribute("d", pathD);

    // Face motion & gaze
    let faceY = Math.sin(t * 2.2 + this.phase) * 1.0;
    if (isCelebrate) {
      faceY = -Math.abs(Math.sin(t * 7)) * 4.0;
    } else if (isWorking) {
      faceY = Math.sin(t * 9) * 1.8;
    } else if (isHandoff) {
      faceY = Math.sin(t * 5.2 + this.phase) * 2.2;
    } else if (isSleeping) {
      faceY = 1.6 + Math.sin(t * 1.3 + this.phase) * 0.8;
    } else if (isSad) {
      faceY = 2.4 + Math.sin(t * 1.6 + this.phase) * 0.5;
    }
    this.faceGroupEl.setAttribute("transform", `translate(0, ${faceY.toFixed(2)})`);
    if (isOuterAccessory(this.accessory)) {
      const hatBob = isHatAccessory(this.accessory) ? faceY * 0.6 : faceY * 0.3;
      this.hatGroupEl.setAttribute("transform", `translate(0, ${hatBob.toFixed(2)})`);
    } else if (this.hatGroupEl.hasAttribute("transform")) {
      this.hatGroupEl.removeAttribute("transform");
    }

    if (this.eyesGroupEl) {
      const blink = ((t * 0.3 + this.phase) % 1.0) > 0.96 ? 0.1 : 1.0;
      this.eyesGroupEl.setAttribute("transform", `translate(50 48) scale(1 ${blink}) translate(-50 -48)`);
    }

    if (this.pupilsGroupEl) {
      let gx = 0;
      let gy = 0;
      if (isThinking) {
        gx = Math.cos(t * 2.4) * 3.8;
        gy = -3.2 + Math.sin(t * 2.4) * 1.4;
      } else if (isHandoff) {
        gx = Math.cos(t * 3.4 + this.phase) * 3.2;
        gy = Math.sin(t * 2.2) * 1.2;
      } else if (isWorking) {
        gx = Math.sin(t * 4.5) * 1.8;
        gy = 0.6;
      } else if (isSad) {
        gx = 0;
        gy = 1.4;
      } else if (this.hovered || this.followPointer) {
        gx = pointerNx;
        gy = pointerNy;
      }
      this.pupilsGroupEl.setAttribute("transform", `translate(${gx.toFixed(1)}, ${gy.toFixed(1)})`);
    }
  }

  destroy() {
    this.destroyed = true;
    activeControllers.delete(this);
    if (this.observer) {
      this.observer.disconnect();
      this.observer = null;
    }
    if (this.clickHandler) {
      this.svgEl.removeEventListener("click", this.clickHandler);
      this.clickHandler = null;
    }
    this.container.replaceChildren();
    releasePointerListenerIfIdle();
  }
}

export function createThreePaceBotController(
  container: HTMLElement,
  opts: ThreePaceBotControllerOptions,
): ThreePaceBotController {
  return new LiveLivingBotActor(container, opts);
}

// Re-export EXTRA_AVATAR_COLORS reference guard if needed internally
void EXTRA_AVATAR_COLORS;
void THREE_PACE_SHAPES;
