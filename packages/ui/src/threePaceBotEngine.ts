import {
  EXTRA_AVATAR_COLORS,
  LIVING_PALETTES,
  LIVING_PALETTE_IDS,
  THREE_PACE_SHAPES,
  extraAvatarColorValue,
  normalizeLivingAccessories,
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

const SCRATCH_XS = new Float64Array(LIVING_POLAR_POINTS);
const SCRATCH_YS = new Float64Array(LIVING_POLAR_POINTS);

export function radiiToPath(
  radii: ArrayLike<number>,
  rotRad = 0,
  scaleX = 1,
  scaleY = 1,
): string {
  const n = radii.length;
  const xs = n === LIVING_POLAR_POINTS ? SCRATCH_XS : new Float64Array(n);
  const ys = n === LIVING_POLAR_POINTS ? SCRATCH_YS : new Float64Array(n);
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

export type LivingAccessoriesInput =
  | LivingAccessory
  | readonly LivingAccessory[]
  | null
  | undefined;

function toAccessoryList(
  input?: LivingAccessoriesInput,
  glasses?: boolean,
): LivingAccessory[] {
  return normalizeLivingAccessories(input ?? null, glasses);
}

function resolveAccessoriesFromOptions(opts: {
  accessories?: readonly LivingAccessory[] | null;
  accessory?: LivingAccessory | null;
  glasses?: boolean;
}, fallback: readonly LivingAccessory[]): LivingAccessory[] {
  if (opts.accessories !== undefined && opts.accessories !== null) {
    return normalizeLivingAccessories(opts.accessories, opts.glasses);
  }
  if (opts.accessory !== undefined) {
    return normalizeLivingAccessories(opts.accessory, opts.glasses);
  }
  if (opts.glasses !== undefined) {
    return opts.glasses ? ["glasses"] : [];
  }
  return normalizeLivingAccessories(fallback);
}

const HEADWEAR_SET = new Set<LivingAccessory>(["beanie", "beret", "tophat", "crown"]);
const TOP_AURA_SET = new Set<LivingAccessory>(["antenna", "halo"]);
const NECK_SET = new Set<LivingAccessory>(["scarf", "tie", "bowtie", "badge"]);

export function isHatAccessory(accessory: LivingAccessoriesInput): boolean {
  const list = toAccessoryList(accessory);
  return list.some((a) => HEADWEAR_SET.has(a));
}

export function isAuraAccessory(accessory: LivingAccessoriesInput): boolean {
  const list = toAccessoryList(accessory);
  return list.some((a) => TOP_AURA_SET.has(a));
}

export function isOuterAccessory(accessory: LivingAccessoriesInput): boolean {
  const list = toAccessoryList(accessory);
  return list.some((a) => HEADWEAR_SET.has(a) || TOP_AURA_SET.has(a) || a === "headphones");
}

export function getBodyTransformForAccessory(accessory: LivingAccessoriesInput): string {
  const list = toAccessoryList(accessory);
  const hasHat = list.some((a) => HEADWEAR_SET.has(a));
  const hasTopAura = list.some((a) => TOP_AURA_SET.has(a));
  const hasHeadphones = list.includes("headphones");
  if (hasHat || hasTopAura) {
    return "translate(50 56) scale(0.86) translate(-50 -50)";
  }
  if (hasHeadphones) {
    return "translate(50 53) scale(0.86) translate(-50 -50)";
  }
  return "";
}

/** Back/top outer headwear (`antenna`, `halo`) rendered on an UNCLIPPED `.aura-g` layer behind the body. */
export function renderLivingAuraSvg(
  palette: LivingPalette,
  accessoriesInput: LivingAccessoriesInput,
): string {
  const list = toAccessoryList(accessoriesInput);
  if (list.length === 0) return "";
  const set = new Set<LivingAccessory>(list);
  const main = palette.dark ? palette.c3 : palette.ink;
  const trim = palette.c2;
  const accent = palette.dark ? "#38BDF8" : palette.c1;

  let out = "";

  // 1. Signal Antenna — minimalist precision mast + luminous orb + clean signal arc
  if (set.has("antenna")) {
    out +=
      `<g class="acc-antenna">` +
      `<rect x="46" y="16.2" width="8" height="3.2" rx="1.6" fill="${main}"/>` +
      `<line x1="50" y1="16.5" x2="50" y2="7.2" stroke="${main}" stroke-width="2.4" stroke-linecap="round"/>` +
      `<path d="M43.2 4.6 A7.8 7.8 0 0 1 56.8 4.6" fill="none" stroke="${accent}" stroke-width="1.35" stroke-linecap="round" opacity="0.52"/>` +
      `<circle cx="50" cy="6.2" r="3.4" fill="${accent}"/>` +
      `<circle cx="48.9" cy="5.1" r="1.15" fill="#FFFFFF" opacity="0.88"/>` +
      `</g>`;
  }

  // 2. Floating Halo — minimalist tilted luminous golden ring
  if (set.has("halo")) {
    const cy = 6.8;
    out +=
      `<g class="acc-halo" transform="rotate(-4 50 ${cy})">` +
      `<ellipse cx="50" cy="${cy}" rx="21.5" ry="4.8" fill="none" stroke="#FDE047" stroke-width="4.6" opacity="0.24"/>` +
      `<ellipse cx="50" cy="${cy}" rx="20.8" ry="4.3" fill="none" stroke="#F59E0B" stroke-width="2.6"/>` +
      `<ellipse cx="50" cy="${(cy - 0.3).toFixed(1)}" rx="20.8" ry="4.3" fill="none" stroke="#FEF08A" stroke-width="1.35"/>` +
      `<path d="M34 ${(cy - 1.3).toFixed(1)} Q50 ${(cy - 4.6).toFixed(1)} 66 ${(cy - 1.3).toFixed(1)}" fill="none" stroke="#FFFFFF" stroke-width="1.1" stroke-linecap="round" opacity="0.85"/>` +
      `</g>`;
  }

  return out;
}

/** Neck accessories (`scarf`, `tie`, `bowtie`, `badge`) rendered cleanly at the lower edge inside clip-path. */
export function renderLivingNeckSvg(
  palette: LivingPalette,
  accessoriesInput: LivingAccessoriesInput,
): string {
  const list = toAccessoryList(accessoriesInput);
  if (list.length === 0) return "";
  const set = new Set<LivingAccessory>(list);

  const main = palette.dark ? palette.c3 : palette.ink;
  const deep = palette.dark ? "#0B0D12" : palette.ink;
  const trim = palette.c2;
  const accent = palette.dark ? palette.c2 : palette.c1;
  const light = palette.dark ? palette.c1 : palette.eyeBg;

  let out = "";

  // 1. Scarf — minimalist tailored wrap + clean hanging drape
  if (set.has("scarf")) {
    out +=
      `<g class="acc-scarf">` +
      `<path d="M1 80.5 Q50 87 99 80.5 L99 93 Q50 99 1 93 Z" fill="${deep}" opacity="0.16"/>` +
      `<path d="M1 79 Q50 85.5 99 79 L99 91 Q50 97 1 91 Z" fill="${main}"/>` +
      `<path d="M3 85.2 Q50 91.2 97 85.2" fill="none" stroke="${trim}" stroke-width="2.6" opacity="0.88"/>` +
      `<path d="M62 83.4 Q69.5 84.4 76.5 83.2 L78.5 100.5 L61.5 100.5 Z" fill="${main}"/>` +
      `<line x1="62" y1="92.2" x2="77.8" y2="92.2" stroke="${trim}" stroke-width="2.4" opacity="0.88"/>` +
      `<path d="M69 84.5 L69.8 99" stroke="#FFFFFF" stroke-width="1" opacity="0.16"/>` +
      `</g>`;
  }

  // 2. Tie — crisp architectural collar + sculpted Windsor knot + clean silk blade
  if (set.has("tie")) {
    out +=
      `<g class="acc-tie">` +
      `<polygon points="35,76.5 50,84.8 41.2,89.4" fill="${light}" opacity="0.95"/>` +
      `<polygon points="65,76.5 50,84.8 58.8,89.4" fill="${light}" opacity="0.95"/>` +
      `<polygon points="46.8,83.8 53.2,83.8 57.2,100 42.8,100" fill="${main}"/>` +
      `<polygon points="46.8,83.8 49.4,83.8 46.6,100 42.8,100" fill="#FFFFFF" opacity="0.13"/>` +
      `<line x1="46.2" y1="90.5" x2="54.8" y2="94.4" stroke="${trim}" stroke-width="1.8" stroke-linecap="round" opacity="0.72"/>` +
      `<path d="M45 77.2 Q50 76.2 55 77.2 L53.2 84.2 Q50 85 46.8 84.2 Z" fill="${main}"/>` +
      `<path d="M46.8 78.6 Q50 77.9 53.2 78.6" fill="none" stroke="#FFFFFF" stroke-width="1" stroke-linecap="round" opacity="0.28"/>` +
      `</g>`;
  }

  // 3. Bowtie — minimalist geometric bow wings + refined center knot
  if (set.has("bowtie")) {
    out +=
      `<g class="acc-bowtie">` +
      `<ellipse cx="50" cy="86.8" rx="18" ry="4.4" fill="${deep}" opacity="0.14"/>` +
      `<path d="M48 84.2 L32.2 76.6 Q29.2 84.2 32.2 91.8 Z" fill="${main}"/>` +
      `<path d="M52 84.2 L67.8 76.6 Q70.8 84.2 67.8 91.8 Z" fill="${main}"/>` +
      `<path d="M46.5 83.2 L33.4 78 Q32 80.8 32.4 83.4 Z" fill="#FFFFFF" opacity="0.15"/>` +
      `<path d="M53.5 83.2 L66.6 78 Q68 80.8 67.6 83.4 Z" fill="#FFFFFF" opacity="0.15"/>` +
      `<rect x="45.8" y="79.4" width="8.4" height="9.6" rx="3.2" fill="${accent}"/>` +
      `<line x1="48.5" y1="81.2" x2="48.5" y2="87.2" stroke="#FFFFFF" stroke-width="1.1" stroke-linecap="round" opacity="0.34"/>` +
      `</g>`;
  }

  // 4. Badge — minimalist enamel shield pin with gold rim & 4-point emblem
  if (set.has("badge")) {
    out +=
      `<g class="acc-badge" transform="translate(27.5 82)">` +
      `<path d="M0.5 -6.2 L6.2 -4 L5.7 2.2 Q3.6 6.2 0.5 7.6 Q-2.6 6.2 -4.7 2.2 L-5.2 -4 Z" fill="${deep}" opacity="0.18"/>` +
      `<path d="M0 -6.8 L6 -4.5 L5.4 2 Q3.4 5.9 0 7.4 Q-3.4 5.9 -5.4 2 L-6 -4.5 Z" fill="#F5C451"/>` +
      `<path d="M0 -5.1 L4.4 -3.4 L3.9 1.6 Q2.4 4.5 0 5.7 Q-2.4 4.5 -3.9 1.6 L-4.4 -3.4 Z" fill="${accent}"/>` +
      `<path d="M0 -2.9 L0.9 -0.7 L3.1 0.1 L0.9 0.9 L0 3.1 L-0.9 0.9 L-3.1 0.1 L-0.9 -0.7 Z" fill="#FFFFFF"/>` +
      `</g>`;
  }

  return out;
}

/** Headwear & headphones rendered on an UNCLIPPED `.hat-g` layer at the front-top of the SVG. */
export function renderLivingHatSvg(
  palette: LivingPalette,
  accessoriesInput: LivingAccessoriesInput,
): string {
  const list = toAccessoryList(accessoriesInput);
  if (list.length === 0) return "";
  const set = new Set<LivingAccessory>(list);

  const main = palette.dark ? palette.c3 : palette.ink;
  const deep = palette.dark ? "#0B0D12" : palette.ink;
  const trim = palette.c2;
  const accent = palette.dark ? palette.c2 : palette.c1;

  let out = "";

  // 1. Beanie — clean architectural dome + refined folded cuff + minimal tag
  if (set.has("beanie")) {
    out +=
      `<g class="acc-beanie">` +
      `<path d="M24 23.6 Q50 26.2 76 23.6" fill="none" stroke="${deep}" stroke-width="2.2" stroke-linecap="round" opacity="0.18"/>` +
      `<circle cx="50" cy="6.4" r="4.2" fill="${trim}"/>` +
      `<path d="M47.8 4.6 A2.6 2.6 0 0 1 51.8 4.4" fill="none" stroke="#FFFFFF" stroke-width="1.15" stroke-linecap="round" opacity="0.6"/>` +
      `<path d="M25.5 20.6 C25.5 7.4 74.5 7.4 74.5 20.6 Z" fill="${main}"/>` +
      `<path d="M32 15.2 Q38 10 47 9.8" fill="none" stroke="#FFFFFF" stroke-width="1.5" stroke-linecap="round" opacity="0.24"/>` +
      `<rect x="22.5" y="16.2" width="55" height="8.2" rx="4.1" fill="${trim}"/>` +
      `<line x1="33" y1="17.8" x2="33" y2="22.8" stroke="${main}" stroke-width="1.35" stroke-linecap="round" opacity="0.28"/>` +
      `<line x1="44" y1="17.8" x2="44" y2="22.8" stroke="${main}" stroke-width="1.35" stroke-linecap="round" opacity="0.28"/>` +
      `<line x1="55" y1="17.8" x2="55" y2="22.8" stroke="${main}" stroke-width="1.35" stroke-linecap="round" opacity="0.28"/>` +
      `<rect x="61.5" y="18" width="6.2" height="4.6" rx="1.2" fill="${accent}"/>` +
      `</g>`;
  }

  // 2. Beret — sculpted tilted silhouette + satin highlight + crisp band rim
  if (set.has("beret")) {
    out +=
      `<g class="acc-beret" transform="rotate(-7 50 19)">` +
      `<ellipse cx="50" cy="21.6" rx="25" ry="3" fill="${deep}" opacity="0.2"/>` +
      `<path d="M49.2 9.4 Q50.6 5.4 52.5 4.2" fill="none" stroke="${main}" stroke-width="2.5" stroke-linecap="round"/>` +
      `<path d="M20 20 C20.8 7.8 45.5 6.4 63.5 9.2 C77 11.4 81.5 16 78.6 20.2 C67 24.2 32.5 24.2 20 20 Z" fill="${main}"/>` +
      `<path d="M29.5 12.8 Q46.5 8.8 65.5 11.6" fill="none" stroke="#FFFFFF" stroke-width="1.6" stroke-linecap="round" opacity="0.24"/>` +
      `<path d="M27.5 21.2 Q50 23.6 72.5 20.6" fill="none" stroke="${trim}" stroke-width="2.3" stroke-linecap="round"/>` +
      `</g>`;
  }

  // 3. Top Hat — architectural flared cylinder + contrast ribbon + sleek brim
  if (set.has("tophat")) {
    out +=
      `<g class="acc-tophat">` +
      `<ellipse cx="50" cy="22.6" rx="30" ry="3.4" fill="${deep}" opacity="0.22"/>` +
      `<path d="M33.8 4.8 Q50 2.8 66.2 4.8 L68.4 20.4 L31.6 20.4 Z" fill="${main}"/>` +
      `<path d="M37.5 5.6 L42.2 5.2 L41.4 18.8 L36.8 18.8 Z" fill="#FFFFFF" opacity="0.14"/>` +
      `<path d="M32 15 Q50 17 68 15 L68.4 19.2 Q50 21.2 31.6 19.2 Z" fill="${accent}"/>` +
      `<path d="M19.5 19.8 Q50 24.4 80.5 19.8 Q81.4 22.4 78.2 23.2 Q50 26.6 21.8 23.2 Q18.6 22.4 19.5 19.8 Z" fill="${main}"/>` +
      `<path d="M24 20.8 Q50 24 76 20.8" fill="none" stroke="#FFFFFF" stroke-width="1.1" stroke-linecap="round" opacity="0.28"/>` +
      `</g>`;
  }

  // 4. Crown — minimalist architectural gold crown with clean bevels & single center gem
  if (set.has("crown")) {
    out +=
      `<g class="acc-crown">` +
      `<ellipse cx="50" cy="23.2" rx="22" ry="2.2" fill="${deep}" opacity="0.18"/>` +
      `<polygon points="27.5,22.2 24.5,9.6 38.2,15.4 50,5.6 61.8,15.4 75.5,9.6 72.5,22.2" fill="#F5C451" stroke="#C27803" stroke-width="0.9" stroke-linejoin="round"/>` +
      `<polygon points="29,20.2 26.6,12 38.2,16.8 50,7.8 50,20.2" fill="#FEF08A" opacity="0.44"/>` +
      `<rect x="27" y="19" width="46" height="4" rx="2" fill="#D97706"/>` +
      `<line x1="29.5" y1="20" x2="70.5" y2="20" stroke="#FEF9C3" stroke-width="0.95" stroke-linecap="round" opacity="0.68"/>` +
      `<circle cx="50" cy="5.2" r="2.1" fill="#FDE047"/>` +
      `<polygon points="50,19.4 52,21 50,22.6 48,21" fill="#FFFFFF" opacity="0.92"/>` +
      `</g>`;
  }

  // 5. Headphones — minimalist studio over-ear silhouette (clean single arc + brushed pill earcups)
  if (set.has("headphones")) {
    out +=
      `<g class="acc-headphones">` +
      `<path d="M10 51.5 C10 6.5 90 6.5 90 51.5" fill="none" stroke="${main}" stroke-width="5.2" stroke-linecap="round"/>` +
      `<path d="M27 13.8 C40 7.4 60 7.4 73 13.8" fill="none" stroke="${trim}" stroke-width="2.6" stroke-linecap="round"/>` +
      `<rect x="2.2" y="39" width="11" height="24.5" rx="5.5" fill="${main}"/>` +
      `<rect x="10.2" y="42" width="3.8" height="18.5" rx="1.9" fill="${trim}"/>` +
      `<rect x="4.2" y="44" width="4.4" height="14.5" rx="2.2" fill="${accent}"/>` +
      `<rect x="86.8" y="39" width="11" height="24.5" rx="5.5" fill="${main}"/>` +
      `<rect x="86" y="42" width="3.8" height="18.5" rx="1.9" fill="${trim}"/>` +
      `<rect x="91.4" y="44" width="4.4" height="14.5" rx="2.2" fill="${accent}"/>` +
      `</g>`;
  }

  return out;
}

function renderFaceAccessoriesSvg(
  palette: LivingPalette,
  accessories: readonly LivingAccessory[],
): string {
  if (accessories.length === 0) return "";
  const set = new Set<LivingAccessory>(accessories);
  const stroke = palette.dark ? "#F5C451" : palette.ink;
  const deep = palette.dark ? "#0B0D12" : palette.ink;
  const metal = palette.dark ? "#FDE047" : "#D97706";

  let out = "";

  // 1. Blush — soft minimalist dual-layer rosy cheek glow (no cartoon hash marks)
  if (set.has("blush")) {
    out +=
      `<g class="acc-blush">` +
      `<ellipse cx="20.5" cy="61.5" rx="9" ry="4.8" fill="#FF7B9C" opacity="0.24"/>` +
      `<ellipse cx="79.5" cy="61.5" rx="9" ry="4.8" fill="#FF7B9C" opacity="0.24"/>` +
      `<ellipse cx="20.5" cy="61.5" rx="5.6" ry="3" fill="#FF5C8A" opacity="0.42"/>` +
      `<ellipse cx="79.5" cy="61.5" rx="5.6" ry="3" fill="#FF5C8A" opacity="0.42"/>` +
      `</g>`;
  }

  // 2. Bandaid — minimalist warm-beige adhesive strip + clean center gauze
  if (set.has("bandaid")) {
    out +=
      `<g class="acc-bandaid" transform="translate(76 62) rotate(-16)">` +
      `<rect x="-9" y="-3.2" width="18" height="7" rx="3.5" fill="${deep}" opacity="0.14"/>` +
      `<rect x="-9" y="-3.6" width="18" height="7" rx="3.5" fill="#F2C8A0" stroke="#D49B6A" stroke-width="0.75"/>` +
      `<rect x="-3.4" y="-2.7" width="6.8" height="5.2" rx="1.2" fill="#FFF8F0"/>` +
      `<circle cx="-6" cy="0" r="0.6" fill="#B87D4B" opacity="0.65"/>` +
      `<circle cx="6" cy="0" r="0.6" fill="#B87D4B" opacity="0.65"/>` +
      `</g>`;
  }

  // 3. Star — crisp geometric star cheek charm with clean white rim
  if (set.has("star")) {
    out +=
      `<g class="acc-star" transform="translate(22 61.5) rotate(-10)">` +
      `<path d="M0 -6.6 L1.9 -2.1 L6.8 -1.6 L3.1 1.6 L4.2 6.4 L0 3.8 L-4.2 6.4 L-3.1 1.6 L-6.8 -1.6 L-1.9 -2.1 Z" fill="${deep}" opacity="0.12" transform="translate(0.4 0.7)"/>` +
      `<path d="M0 -6.6 L1.9 -2.1 L6.8 -1.6 L3.1 1.6 L4.2 6.4 L0 3.8 L-4.2 6.4 L-3.1 1.6 L-6.8 -1.6 L-1.9 -2.1 Z" fill="#FACC15" stroke="#FFFFFF" stroke-width="1.8" stroke-linejoin="round"/>` +
      `<path d="M0 -6.6 L1.9 -2.1 L6.8 -1.6 L3.1 1.6 L4.2 6.4 L0 3.8 L-4.2 6.4 L-3.1 1.6 L-6.8 -1.6 L-1.9 -2.1 Z" fill="#FACC15"/>` +
      `<circle cx="-1.5" cy="-1.3" r="0.85" fill="#FFFFFF" opacity="0.85"/>` +
      `</g>`;
  }

  // 4. Glasses — minimalist architectural thin-rimmed round glasses
  if (set.has("glasses")) {
    out +=
      `<g class="acc-glasses">` +
      `<circle cx="34" cy="48" r="13.8" fill="#FFFFFF" opacity="0.12"/>` +
      `<circle cx="66" cy="48" r="13.8" fill="#FFFFFF" opacity="0.12"/>` +
      `<line x1="26.2" y1="43.4" x2="31.8" y2="37.8" stroke="#FFFFFF" stroke-width="1.9" stroke-linecap="round" opacity="0.52"/>` +
      `<line x1="58.2" y1="43.4" x2="63.8" y2="37.8" stroke="#FFFFFF" stroke-width="1.9" stroke-linecap="round" opacity="0.52"/>` +
      `<g fill="none" stroke="${stroke}" stroke-width="2.65" stroke-linecap="round">` +
      `<circle cx="34" cy="48" r="14"/>` +
      `<circle cx="66" cy="48" r="14"/>` +
      `<path d="M48 47.4 Q50 44.8 52 47.4"/>` +
      `<line x1="20" y1="46.6" x2="15" y2="45.6" stroke-width="2.3"/>` +
      `<line x1="80" y1="46.6" x2="85" y2="45.6" stroke-width="2.3"/>` +
      `</g>` +
      `</g>`;
  }

  // 5. Shades — crisp minimalist geometric wayfarer sunglasses
  if (set.has("shades")) {
    const lensFill = palette.dark ? "#0B0D12" : palette.ink;
    const frameStroke = palette.dark ? "#F5C451" : palette.ink;
    out +=
      `<g class="acc-shades">` +
      `<path d="M17.2 40.6 Q17.6 37.8 21.4 37.8 L44.2 37.8 Q47.2 37.8 46.9 41 L45.5 52.8 Q44.6 57.6 38.6 57.6 L24.2 57.6 Q19 57.6 18.2 52.4 Z" fill="${lensFill}" stroke="${frameStroke}" stroke-width="2" stroke-linejoin="round"/>` +
      `<path d="M53.1 41 Q52.8 37.8 55.8 37.8 L78.6 37.8 Q82.4 37.8 82.8 40.6 L81.8 52.4 Q81 57.6 75.8 57.6 L61.4 57.6 Q55.4 57.6 54.5 52.8 Z" fill="${lensFill}" stroke="${frameStroke}" stroke-width="2" stroke-linejoin="round"/>` +
      `<path d="M46.6 40.8 Q50 39 53.4 40.8" fill="none" stroke="${frameStroke}" stroke-width="2.8" stroke-linecap="round"/>` +
      `<line x1="23" y1="53" x2="31.5" y2="41.6" stroke="#FFFFFF" stroke-width="2.2" stroke-linecap="round" opacity="0.36"/>` +
      `<line x1="59" y1="53" x2="67.5" y2="41.6" stroke="#FFFFFF" stroke-width="2.2" stroke-linecap="round" opacity="0.36"/>` +
      `<rect x="19.4" y="40.2" width="2.2" height="1.2" rx="0.6" fill="#E2E8F0" opacity="0.8"/>` +
      `<rect x="78.4" y="40.2" width="2.2" height="1.2" rx="0.6" fill="#E2E8F0" opacity="0.8"/>` +
      `</g>`;
  }

  // 6. Monocle — refined gold-rimmed right-eye monocle with delicate chain arc
  if (set.has("monocle")) {
    out +=
      `<g class="acc-monocle">` +
      `<path d="M80.4 49.4 Q86 62.5 80.8 78.5" fill="none" stroke="${metal}" stroke-width="1.45" stroke-dasharray="2 1.8" stroke-linecap="round"/>` +
      `<circle cx="66" cy="48" r="13.8" fill="#E0F2FE" opacity="0.18"/>` +
      `<path d="M57.2 42.8 A10.6 10.6 0 0 1 67 37.6" fill="none" stroke="#FFFFFF" stroke-width="1.8" stroke-linecap="round" opacity="0.6"/>` +
      `<circle cx="66" cy="48" r="14.1" fill="none" stroke="${metal}" stroke-width="2.65"/>` +
      `</g>`;
  }

  return out ? `<g class="face-acc-g">${out}</g>` : "";
}

export function renderLivingFaceSvg(
  palette: LivingPalette,
  state: ThreePaceCoreState | "poke" = "idle",
  glassesOrAccessory: boolean | LivingAccessoriesInput = false,
): string {
  const mode = stateToFaceMode(state);
  const stroke = palette.dark ? "#F5C451" : palette.ink;
  const accessories: LivingAccessory[] =
    typeof glassesOrAccessory === "boolean"
      ? glassesOrAccessory
        ? ["glasses"]
        : []
      : toAccessoryList(glassesOrAccessory);

  const gl = renderFaceAccessoriesSvg(palette, accessories);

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
  accessories?: readonly LivingAccessory[] | null;
  accessory?: LivingAccessory | null;
  glasses?: boolean;
  state?: string | null;
  size?: number;
  fill?: number;
  id?: string;
}

const STATIC_SVG_CACHE = new Map<string, string>();
const MAX_STATIC_CACHE = 260;
const CLIP_ID_PLACEHOLDER = "__TP_BOT_CLIP_ID__";
let globalClipPathSeq = 0;

function nextClipId(prefix = "tp-bot-clip"): string {
  return `${prefix}-${++globalClipPathSeq}`;
}

export function renderThreePaceBotSvg(opts: StaticBotSvgOptions): string {
  const seed = opts.seed || "bot-default";
  const parsed = parseLivingAvatarSpec(opts.shape, opts.color, seed);
  const shape = parsed.shape;
  const pattern = opts.pattern ?? parsed.pattern;
  const accessories = resolveAccessoriesFromOptions(opts, parsed.accessories);
  const palette = parsed.palette;
  const state = normalizeBotState(opts.state);
  const size = opts.size ?? 32;

  const accKey = accessories.join("+");
  const cacheKey = `${shape}|${pattern}|${palette.id}|${accKey}|${state}|${size}`;
  const clipId = nextClipId("tp-bot-clip");

  const cached = STATIC_SVG_CACHE.get(cacheKey);
  if (cached) {
    STATIC_SVG_CACHE.delete(cacheKey);
    STATIC_SVG_CACHE.set(cacheKey, cached);
    return cached.split(CLIP_ID_PLACEHOLDER).join(clipId);
  }

  const d = radiiToPath(getShapeRadii(shape));
  const bodyTransform = getBodyTransformForAccessory(accessories);
  const auraSvg = renderLivingAuraSvg(palette, accessories);
  const neckSvg = renderLivingNeckSvg(palette, accessories);
  const hatSvg = renderLivingHatSvg(palette, accessories);
  const bodyOpen = bodyTransform ? `<g class="body-scale-g" transform="${bodyTransform}">` : `<g class="body-scale-g">`;
  const template =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100" shape-rendering="geometricPrecision" style="display:block;overflow:visible;">` +
    `<defs><clipPath id="${CLIP_ID_PLACEHOLDER}"><path class="morph-clip-path" d="${d}"/></clipPath></defs>` +
    `<g class="aura-g">${auraSvg}</g>` +
    bodyOpen +
    `<g clip-path="url(#${CLIP_ID_PLACEHOLDER})">` +
    `<g class="bg-g">${renderLivingBgSvg(pattern, palette)}</g>` +
    `<g class="neck-g">${neckSvg}</g>` +
    `<g class="face-g">${renderLivingFaceSvg(palette, state, accessories)}</g>` +
    `</g>` +
    `</g>` +
    `<g class="hat-g">${hatSvg}</g>` +
    `</svg>`;

  if (STATIC_SVG_CACHE.size >= MAX_STATIC_CACHE) {
    const oldest = STATIC_SVG_CACHE.keys().next().value;
    if (oldest !== undefined) STATIC_SVG_CACHE.delete(oldest);
  }
  STATIC_SVG_CACHE.set(cacheKey, template);
  return template.split(CLIP_ID_PLACEHOLDER).join(clipId);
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
  accessories?: readonly LivingAccessory[] | null;
  accessory?: LivingAccessory;
  glasses?: boolean;
}

export interface ThreePaceBotControllerOptions {
  seed: string;
  shape: ThreePaceShape;
  pattern?: LivingPattern;
  palette?: LivingPalette;
  accessories?: readonly LivingAccessory[] | null;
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

// Shared pointer state across all active controllers (bound only when an actor needs pointer tracking)
let pointerNx = 0;
let pointerNy = 0;
let pointerListenerBound = false;
let visibilityListenerBound = false;

function handleGlobalPointerMove(e: PointerEvent) {
  if (typeof window === "undefined" || window.innerWidth <= 0 || window.innerHeight <= 0) return;
  pointerNx = (e.clientX / window.innerWidth - 0.5) * 6.5;
  pointerNy = (e.clientY / window.innerHeight - 0.5) * 5.0;
  if (rafId === null && hasAnimatingController()) {
    scheduleSharedLoop();
  }
}

function syncPointerListener() {
  if (typeof window === "undefined") return;
  let needed = false;
  for (const actor of activeControllers) {
    if (actor.needsPointer()) {
      needed = true;
      break;
    }
  }
  if (needed && !pointerListenerBound) {
    pointerListenerBound = true;
    window.addEventListener("pointermove", handleGlobalPointerMove, { passive: true });
  } else if (!needed && pointerListenerBound) {
    pointerListenerBound = false;
    window.removeEventListener("pointermove", handleGlobalPointerMove);
  }
}

const activeControllers = new Set<LiveLivingBotActor>();
let rafId: number | null = null;
let lastRafMs = 0;

function stopScheduledLoop() {
  if (rafId !== null && typeof cancelAnimationFrame !== "undefined") {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
}

function hasAnimatingController(): boolean {
  if (typeof document !== "undefined" && document.hidden) return false;
  const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
  for (const actor of activeControllers) {
    if (actor.shouldRunLoop(nowMs)) return true;
  }
  return false;
}

function handleVisibilityChange() {
  if (typeof document === "undefined") return;
  if (document.hidden) {
    stopScheduledLoop();
  } else if (hasAnimatingController()) {
    wakeSharedLoop();
  }
}

function ensureVisibilityListener() {
  if (visibilityListenerBound || typeof document === "undefined") return;
  visibilityListenerBound = true;
  document.addEventListener("visibilitychange", handleVisibilityChange);
}

function releaseVisibilityListenerIfIdle() {
  if (!visibilityListenerBound || activeControllers.size > 0 || typeof document === "undefined") return;
  visibilityListenerBound = false;
  document.removeEventListener("visibilitychange", handleVisibilityChange);
}

function tickAllControllers(nowMs: number) {
  rafId = null;
  if (activeControllers.size === 0) return;
  if (typeof document !== "undefined" && document.hidden) return;

  const dt = lastRafMs > 0 ? Math.min(0.05, Math.max(0.001, (nowMs - lastRafMs) * 0.001)) : 1 / 60;
  lastRafMs = nowMs;

  let anyActive = false;

  for (const actor of activeControllers) {
    if (actor.tick(nowMs, dt)) {
      anyActive = true;
    }
  }

  if (activeControllers.size === 0 || !anyActive) return;
  if (typeof document !== "undefined" && document.hidden) return;

  rafId = requestAnimationFrame(tickAllControllers);
}

function scheduleSharedLoop() {
  if (rafId !== null || activeControllers.size === 0) return;
  if (typeof requestAnimationFrame === "undefined") return;
  if (typeof document !== "undefined" && document.hidden) return;
  lastRafMs = typeof performance !== "undefined" ? performance.now() : Date.now();
  rafId = requestAnimationFrame(tickAllControllers);
}

function wakeSharedLoop() {
  scheduleSharedLoop();
}

class LiveLivingBotActor implements ThreePaceBotController {
  private container: HTMLElement;
  private svgEl: SVGSVGElement;
  private clipPathEl: SVGPathElement;
  private rigGroupEl: SVGGElement;
  private auraGroupEl: SVGGElement;
  private bodyScaleGroupEl: SVGGElement;
  private bgGroupEl: SVGGElement;
  private neckGroupEl: SVGGElement;
  private faceGroupEl: SVGGElement;
  private hatGroupEl: SVGGElement;
  private eyesGroupEl: SVGGElement | null = null;
  private pupilsGroupEl: SVGGElement | null = null;
  private faceAccGroupEl: SVGGElement | null = null;

  private shape: ThreePaceShape;
  private pattern: LivingPattern;
  private palette: LivingPalette;
  private accessories: LivingAccessory[];
  private accessoriesKey: string;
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
  private settled = true;
  private clipPathDirty = false;
  private lastBlinkVal = 1.0;

  private observer: IntersectionObserver | null = null;
  private clickHandler: (() => void) | null = null;

  constructor(container: HTMLElement, opts: ThreePaceBotControllerOptions) {
    this.container = container;
    const fallbackSpec: LivingAvatarSpec = parseLivingAvatarSpec(opts.shape, opts.ink ?? null, opts.seed);
    this.shape = opts.shape ?? fallbackSpec.shape;
    this.pattern = opts.pattern ?? fallbackSpec.pattern;
    this.palette = opts.palette ?? fallbackSpec.palette;
    this.accessories = resolveAccessoriesFromOptions(opts, fallbackSpec.accessories);
    this.accessoriesKey = this.accessories.join("+");
    this.state = opts.state;
    this.followPointer = Boolean(opts.followPointer);
    this.phase = ((hashSeed(opts.seed) % 628) / 100);

    const baseRadii = getShapeRadii(this.shape);
    this.curr = new Float32Array(baseRadii);
    this.vel = new Float32Array(LIVING_POLAR_POINTS);

    const clipId = nextClipId("tp-bot-clip");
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

    // Unified rig group so body + headwear + aura + face + neckwear move, tilt, bounce, and squash synchronously
    const rigG = document.createElementNS(SVG_NS, "g");
    rigG.setAttribute("class", "bot-rig-g");

    const auraG = document.createElementNS(SVG_NS, "g");
    auraG.setAttribute("class", "aura-g");
    auraG.innerHTML = renderLivingAuraSvg(this.palette, this.accessories);

    const bodyScaleG = document.createElementNS(SVG_NS, "g");
    bodyScaleG.setAttribute("class", "body-scale-g");
    const initBodyTf = getBodyTransformForAccessory(this.accessories);
    if (initBodyTf) bodyScaleG.setAttribute("transform", initBodyTf);

    const contentG = document.createElementNS(SVG_NS, "g");
    contentG.setAttribute("clip-path", `url(#${clipId})`);

    const bgG = document.createElementNS(SVG_NS, "g");
    bgG.setAttribute("class", "bg-g");
    bgG.innerHTML = renderLivingBgSvg(this.pattern, this.palette);

    const neckG = document.createElementNS(SVG_NS, "g");
    neckG.setAttribute("class", "neck-g");
    neckG.innerHTML = renderLivingNeckSvg(this.palette, this.accessories);

    const faceG = document.createElementNS(SVG_NS, "g");
    faceG.setAttribute("class", "face-g");

    const hatG = document.createElementNS(SVG_NS, "g");
    hatG.setAttribute("class", "hat-g");
    hatG.innerHTML = renderLivingHatSvg(this.palette, this.accessories);

    contentG.appendChild(bgG);
    contentG.appendChild(neckG);
    contentG.appendChild(faceG);
    bodyScaleG.appendChild(contentG);
    rigG.appendChild(auraG);
    rigG.appendChild(bodyScaleG);
    rigG.appendChild(hatG);
    svg.appendChild(rigG);

    this.svgEl = svg;
    this.clipPathEl = pathEl;
    this.rigGroupEl = rigG;
    this.auraGroupEl = auraG;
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
            const wasVisible = this.visible;
            this.visible = entry.isIntersecting;
            if (!wasVisible && this.visible && !this.destroyed && this.shouldRunLoop()) {
              wakeSharedLoop();
            }
          }
        },
        { threshold: 0.01 },
      );
      this.observer.observe(container);
    }

    if (!opts.isStatic) {
      activeControllers.add(this);
      ensureVisibilityListener();
      syncPointerListener();
      if (this.shouldRunLoop()) {
        scheduleSharedLoop();
      }
    }
  }

  private isDomVisible(): boolean {
    if (this.destroyed || !this.visible) return false;
    if (typeof document !== "undefined" && document.hidden) return false;
    if (!this.container.isConnected) return false;
    // Immediately pause/skip when inside a display: none Keep-Alive tab or hidden subtree.
    // Guard against visible position: fixed elements (whose offsetParent is also null) via getClientRects().
    if (this.container.offsetParent === null && this.svgEl.getClientRects().length === 0) {
      return false;
    }
    return true;
  }

  shouldRunLoop(nowMs = typeof performance !== "undefined" ? performance.now() : Date.now()): boolean {
    if (!this.isDomVisible()) return false;
    if (nowMs < this.pokeUntilMs) return true;
    if (this.hovered || this.followPointer) return true;
    if (!this.settled) return true;
    const isQuietState = this.state === "idle" || this.state === "listening" || this.state === "sleeping";
    return !isQuietState;
  }

  private resetToNeutralPose() {
    if (this.rigGroupEl.hasAttribute("transform")) {
      this.rigGroupEl.removeAttribute("transform");
    }
    if (this.faceGroupEl.hasAttribute("transform")) {
      this.faceGroupEl.removeAttribute("transform");
    }
    if (this.hatGroupEl.hasAttribute("transform")) {
      this.hatGroupEl.removeAttribute("transform");
    }
    if (this.auraGroupEl.hasAttribute("transform")) {
      this.auraGroupEl.removeAttribute("transform");
    }
    if (this.neckGroupEl.hasAttribute("transform")) {
      this.neckGroupEl.removeAttribute("transform");
    }
    if (this.pupilsGroupEl?.hasAttribute("transform")) {
      this.pupilsGroupEl.removeAttribute("transform");
    }
    if (this.faceAccGroupEl?.hasAttribute("transform")) {
      this.faceAccGroupEl.removeAttribute("transform");
    }
    if (this.eyesGroupEl && this.lastBlinkVal !== 1.0) {
      this.lastBlinkVal = 1.0;
      this.eyesGroupEl.removeAttribute("transform");
    }
  }

  needsPointer(): boolean {
    return !this.destroyed && this.visible && (this.followPointer || this.hovered);
  }

  private syncFaceDom(state: ThreePaceCoreState | "poke") {
    const mode = stateToFaceMode(state);
    if (this.lastFaceMode === mode) return;
    this.lastFaceMode = mode;
    this.faceGroupEl.innerHTML = renderLivingFaceSvg(this.palette, state, this.accessories);
    this.eyesGroupEl = this.faceGroupEl.querySelector(".eyes-g");
    this.pupilsGroupEl = this.faceGroupEl.querySelector(".pupils-g");
    this.faceAccGroupEl = this.faceGroupEl.querySelector(".face-acc-g");
    this.lastBlinkVal = 1.0;
  }

  private forceRebuildVisuals() {
    this.auraGroupEl.innerHTML = renderLivingAuraSvg(this.palette, this.accessories);
    this.bgGroupEl.innerHTML = renderLivingBgSvg(this.pattern, this.palette);
    const bodyTf = getBodyTransformForAccessory(this.accessories);
    if (bodyTf) {
      this.bodyScaleGroupEl.setAttribute("transform", bodyTf);
    } else {
      this.bodyScaleGroupEl.removeAttribute("transform");
    }
    this.neckGroupEl.innerHTML = renderLivingNeckSvg(this.palette, this.accessories);
    this.hatGroupEl.innerHTML = renderLivingHatSvg(this.palette, this.accessories);
    this.lastFaceMode = null;
    const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
    const isPoking = nowMs < this.pokeUntilMs;
    this.syncFaceDom(isPoking ? "poke" : this.state);
    if (this.shouldRunLoop(nowMs)) {
      wakeSharedLoop();
    }
  }

  setState(next: ThreePaceCoreState) {
    if (this.destroyed) return;
    if (this.state === next) return;
    this.state = next;
    this.settled = false;
    this.clipPathDirty = true;
    const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (nowMs >= this.pokeUntilMs) {
      this.syncFaceDom(this.state);
    }
    wakeSharedLoop();
  }

  setSpec(spec: LivingBotSpecInput) {
    if (this.destroyed) return;
    const nextAccessories = resolveAccessoriesFromOptions(spec, []);
    const nextAccKey = nextAccessories.join("+");
    const shapeChanged = this.shape !== spec.shape;
    const bgChanged =
      this.pattern !== spec.pattern ||
      this.palette.id !== spec.palette.id ||
      this.palette.c1 !== spec.palette.c1;
    const accessoryChanged = this.accessoriesKey !== nextAccKey;

    this.shape = spec.shape;
    this.pattern = spec.pattern;
    this.palette = spec.palette;
    this.accessories = nextAccessories;
    this.accessoriesKey = nextAccKey;

    if (shapeChanged) {
      this.settled = false;
      this.clipPathDirty = true;
      wakeSharedLoop();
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
    if (this.hovered === hovered) return;
    this.hovered = hovered;
    syncPointerListener();
    this.settled = false;
    wakeSharedLoop();
  }

  poke(_kind?: "spin" | "nod" | "bounce") {
    if (this.destroyed) return;
    const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
    this.pokeStartMs = nowMs;
    this.pokeUntilMs = nowMs + 720;
    this.settled = false;
    this.clipPathDirty = true;
    for (let i = 0; i < LIVING_POLAR_POINTS; i++) {
      const th = (i / LIVING_POLAR_POINTS) * Math.PI * 2;
      this.vel[i] = this.vel[i]! + Math.cos(2 * th) * 140;
    }
    this.syncFaceDom("poke");
    wakeSharedLoop();
  }

  tick(nowMs: number, dt: number): boolean {
    if (!this.isDomVisible()) return false;

    const isPoking = nowMs < this.pokeUntilMs;
    const mode: ThreePaceCoreState | "poke" = isPoking ? "poke" : this.state;

    // Sync face when poke finishes
    this.syncFaceDom(mode);

    const isQuietState = mode === "idle" || mode === "listening" || mode === "sleeping";
    const needsActiveLoop = !isQuietState || isPoking || this.hovered || this.followPointer || !this.settled;

    if (!needsActiveLoop) {
      this.resetToNeutralPose();
      return false;
    }

    const effectiveDt =
      this.lastTickMs > 0 ? Math.min(0.05, Math.max(0.001, (nowMs - this.lastTickMs) * 0.001)) : dt;
    this.lastTickMs = nowMs;

    const t = nowMs * 0.001;
    const baseArr = getShapeRadii(this.shape);
    const isThinking = mode === "thinking" || mode === "searching" || mode === "queued";
    const isWorking = mode === "working" || mode === "writing";
    const isCelebrate = mode === "celebrate" || mode === "happy";
    const isHandoff = mode === "handoff";
    const isApproval = mode === "approval" || mode === "alerting";
    const isSleeping = mode === "sleeping";
    const isSad = mode === "sad";

    const needsPolarDeform = isThinking || isCelebrate || isHandoff || isPoking || isSad || !this.settled;

    if (needsPolarDeform) {
      const stiff = mode === "poke" ? 185 : 130;
      const damp = mode === "poke" ? 7.5 : 12;
      let maxDelta = 0;
      let maxVel = 0;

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
      if (this.settled) {
        // Snap cleanly to exact base radii once settled so clipPath stops mutating
        this.curr.set(baseArr);
        this.vel.fill(0);
      }
      this.clipPathDirty = true;
    }

    // Only mutate <clipPath> when shape is actively deforming or rotating (avoids Skia re-rasterization when idle!)
    if (this.clipPathDirty || isWorking) {
      const rot = isWorking ? t * 0.85 : 0;
      const pathD = radiiToPath(this.curr, rot, 1, 1);
      this.clipPathEl.setAttribute("d", pathD);
      this.clipPathDirty = false;
    }

    // If settled into a quiet state (not hovered/poked/following pointer), reset to neutral static pose & stop rAF!
    if (isQuietState && !isPoking && !this.hovered && !this.followPointer && this.settled) {
      this.resetToNeutralPose();
      return false;
    }

    // Unified body rig motion (bob, bounce, tilt, squash & stretch) inherited by body + ALL accessories
    let bodyY = Math.sin(t * 2.1 + this.phase) * 0.85;
    let bodyTiltDeg = Math.sin(t * 1.4 + this.phase) * 1.2;
    let sx = 1;
    let sy = 1;

    if (isCelebrate) {
      bodyY = -Math.abs(Math.sin(t * 7)) * 4.2;
      bodyTiltDeg = Math.sin(t * 6) * 7.5;
      sx = 1 + Math.sin(t * 7.5) * 0.06;
      sy = 1 - Math.sin(t * 7.5) * 0.06;
    } else if (isWorking) {
      bodyY = Math.sin(t * 8.5) * 1.4;
      bodyTiltDeg = Math.sin(t * 4.5) * 2.4;
    } else if (isThinking) {
      bodyY = Math.sin(t * 2.5 + this.phase) * 1.1;
      bodyTiltDeg = Math.sin(t * 1.8 + this.phase) * 3.4;
    } else if (isHandoff) {
      bodyY = Math.sin(t * 5.2 + this.phase) * 1.9;
      bodyTiltDeg = Math.sin(t * 4.2 + this.phase) * 4.2;
    } else if (isApproval) {
      const pulse = 1 + Math.sin(t * 4) * 0.035;
      sx = pulse;
      sy = pulse;
      bodyTiltDeg = Math.sin(t * 3.2) * 1.8;
    } else if (isSleeping) {
      const breath = Math.sin(t * 1.3 + this.phase) * 0.024;
      sx = 1 + breath;
      sy = 1 - breath * 0.8;
      bodyY = 1.2 + Math.sin(t * 1.3 + this.phase) * 0.5;
      bodyTiltDeg = -2.2 + Math.sin(t * 1.1 + this.phase) * 0.8;
    } else if (isSad) {
      bodyY = 1.8 + Math.sin(t * 1.6 + this.phase) * 0.4;
      bodyTiltDeg = -2.5;
    } else if (isPoking) {
      const elapsed = (nowMs - this.pokeStartMs) * 0.001;
      const decay = Math.exp(-elapsed * 5.2);
      bodyY = -Math.sin(elapsed * 18) * decay * 2.8;
      bodyTiltDeg = Math.sin(elapsed * 22) * decay * 6.5;
    }

    if (this.hovered && !isPoking) {
      bodyTiltDeg += pointerNx * 0.75;
      sx *= 1.02;
      sy *= 1.02;
    }

    this.rigGroupEl.setAttribute(
      "transform",
      `translate(50 ${(50 + bodyY).toFixed(2)}) rotate(${bodyTiltDeg.toFixed(2)}) scale(${sx.toFixed(4)} ${sy.toFixed(4)}) translate(-50 -50)`,
    );

    // Secondary polar squish tracking so headwear/aura/neckwear hug the silhouette during poke/morph
    const bodyScaleFactor = isOuterAccessory(this.accessories) ? 0.86 : 1;
    const topSquishY = (baseArr[48]! - this.curr[48]!) * bodyScaleFactor;
    const bottomSquishY = (this.curr[16]! - baseArr[16]!) * bodyScaleFactor;

    const faceSecondaryY = isCelebrate
      ? -Math.abs(Math.sin(t * 7)) * 0.9
      : isWorking
        ? Math.sin(t * 8.5) * 0.5
        : isSad
          ? 0.9
          : Math.sin(t * 2.1 + this.phase) * 0.3;
    this.faceGroupEl.setAttribute("transform", `translate(0 ${faceSecondaryY.toFixed(2)})`);

    if (isHatAccessory(this.accessories) || this.accessories.includes("headphones")) {
      const hatY = topSquishY + faceSecondaryY * 0.25;
      if (Math.abs(hatY) > 0.02) {
        this.hatGroupEl.setAttribute("transform", `translate(0 ${hatY.toFixed(2)})`);
      } else if (this.hatGroupEl.hasAttribute("transform")) {
        this.hatGroupEl.removeAttribute("transform");
      }
    } else if (this.hatGroupEl.hasAttribute("transform")) {
      this.hatGroupEl.removeAttribute("transform");
    }

    if (isAuraAccessory(this.accessories)) {
      const haloFloat = this.accessories.includes("halo") ? Math.sin(t * 2.6 + this.phase) * 0.65 : 0;
      const auraY = topSquishY + haloFloat;
      if (Math.abs(auraY) > 0.02) {
        this.auraGroupEl.setAttribute("transform", `translate(0 ${auraY.toFixed(2)})`);
      } else if (this.auraGroupEl.hasAttribute("transform")) {
        this.auraGroupEl.removeAttribute("transform");
      }
    } else if (this.auraGroupEl.hasAttribute("transform")) {
      this.auraGroupEl.removeAttribute("transform");
    }

    if (this.accessories.some((a) => NECK_SET.has(a))) {
      const neckY = bottomSquishY * 0.5;
      if (Math.abs(neckY) > 0.02) {
        this.neckGroupEl.setAttribute("transform", `translate(0 ${neckY.toFixed(2)})`);
      } else if (this.neckGroupEl.hasAttribute("transform")) {
        this.neckGroupEl.removeAttribute("transform");
      }
    } else if (this.neckGroupEl.hasAttribute("transform")) {
      this.neckGroupEl.removeAttribute("transform");
    }

    if (this.eyesGroupEl) {
      const blink = ((t * 0.3 + this.phase) % 1.0) > 0.96 ? 0.1 : 1.0;
      if (blink !== this.lastBlinkVal) {
        this.lastBlinkVal = blink;
        this.eyesGroupEl.setAttribute("transform", `translate(50 48) scale(1 ${blink}) translate(-50 -48)`);
      }
    }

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

    if (this.pupilsGroupEl) {
      this.pupilsGroupEl.setAttribute("transform", `translate(${gx.toFixed(1)}, ${gy.toFixed(1)})`);
    }

    // Subtle eye-gaze parallax on face accessories (glasses, shades, monocle, blush, star, bandaid)
    if (this.faceAccGroupEl) {
      const ax = gx * 0.28;
      const ay = gy * 0.22;
      if (Math.abs(ax) > 0.03 || Math.abs(ay) > 0.03) {
        this.faceAccGroupEl.setAttribute("transform", `translate(${ax.toFixed(2)}, ${ay.toFixed(2)})`);
      } else if (this.faceAccGroupEl.hasAttribute("transform")) {
        this.faceAccGroupEl.removeAttribute("transform");
      }
    }

    return true;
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
    if (activeControllers.size === 0) {
      stopScheduledLoop();
    }
    syncPointerListener();
    releaseVisibilityListenerIfIdle();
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
