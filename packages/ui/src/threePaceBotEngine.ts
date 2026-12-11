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
  const sheenTopOp = palette.dark ? "0.10" : "0.15";
  const sheenDotOp = palette.dark ? "0.09" : "0.13";
  const shadeBotFill = palette.dark ? "#000000" : palette.ink;
  const shadeBotOp = palette.dark ? "0.16" : "0.10";
  const sheen =
    `<g class="bg-sheen" pointer-events="none">` +
    `<ellipse cx="32" cy="23" rx="34" ry="19" transform="rotate(-18 32 23)" fill="#FFFFFF" opacity="${sheenTopOp}"/>` +
    `<ellipse cx="26" cy="18" rx="14" ry="7" transform="rotate(-18 26 18)" fill="#FFFFFF" opacity="${sheenDotOp}"/>` +
    `<ellipse cx="52" cy="91" rx="48" ry="18" fill="${shadeBotFill}" opacity="${shadeBotOp}"/>` +
    `</g>`;

  const base = (fill: string) => `<g class="bg-base"><rect x="-50" y="-50" width="200" height="200" fill="${fill}"/></g>`;

  switch (pattern) {
    case "wave":
      return (
        base(c1) +
        `<g class="bg-flow"><path d="M-50 38 Q-12 56 12 34 Q32 16 55 42 Q84 62 118 36 Q135 24 150 36 L150 150 L-50 150 Z" fill="${c2}"/></g>` +
        `<g class="bg-accent"><path d="M-50 76 Q-12 86 14 72 Q38 60 66 80 Q96 94 128 74 Q140 68 150 74 L150 150 L-50 150 Z" fill="${c3}"/></g>` +
        sheen
      );
    case "horizon":
      return (
        base(c1) +
        `<g class="bg-flow"><rect x="-48" y="55" width="196" height="95" fill="${c2}"/></g>` +
        `<g class="bg-accent"><rect x="-48" y="83" width="196" height="67" fill="${c3}"/></g>` +
        sheen
      );
    case "diagonal":
      return (
        base(c1) +
        `<g class="bg-flow"><polygon points="-50,-50 150,-50 -50,150" fill="${c2}"/></g>` +
        `<g class="bg-accent"><circle cx="82" cy="82" r="26" fill="${c3}"/></g>` +
        sheen
      );
    case "arch":
      return (
        base(c3) +
        `<g class="bg-flow">` +
        `<path d="M10 148 L10 46 A40 40 0 0 1 90 46 L90 148 Z" fill="${c1}"/>` +
        `<path d="M10 46.8 A40 40 0 0 1 90 46.8 Z" fill="${c2}"/>` +
        `</g>` +
        sheen
      );
    case "orb":
      return (
        base(c1) +
        `<g class="bg-flow"><circle cx="28" cy="26" r="46" fill="${c2}"/></g>` +
        `<g class="bg-accent"><circle cx="82" cy="82" r="28" fill="${c3}"/></g>` +
        sheen
      );
    case "stripes":
      return (
        base(c1) +
        `<g class="bg-flow"><polygon points="-50,92 92,-50 144,-50 -50,144" fill="${c2}"/></g>` +
        `<g class="bg-accent"><polygon points="0,150 150,0 150,50 50,150" fill="${c3}"/></g>` +
        sheen
      );
    case "rings":
      return (
        base(c1) +
        `<g class="bg-flow"><circle cx="56" cy="54" r="46" fill="${c2}"/></g>` +
        `<g class="bg-accent"><circle cx="56" cy="54" r="25" fill="${c3}"/></g>` +
        sheen
      );
    case "checker":
      return (
        base(c1) +
        `<g class="bg-flow">` +
        `<rect x="33.1" y="-48" width="33.9" height="81.9" fill="${c2}"/>` +
        `<rect x="-48" y="33.1" width="81.9" height="33.9" fill="${c2}"/>` +
        `<rect x="66.4" y="33.1" width="81.9" height="33.9" fill="${c2}"/>` +
        `<rect x="33.1" y="66.4" width="33.9" height="81.9" fill="${c2}"/>` +
        `<rect x="66.4" y="-48" width="81.9" height="81.9" fill="${c3}"/>` +
        `<rect x="-48" y="66.4" width="81.9" height="81.9" fill="${c3}"/>` +
        `</g>` +
        sheen
      );
    case "sunrise":
      return (
        base(c1) +
        `<g class="bg-accent"><circle cx="50" cy="66" r="38" fill="${c3}"/></g>` +
        `<g class="bg-flow"><rect x="-48" y="64" width="196" height="86" fill="${c2}"/></g>` +
        sheen
      );
    case "split":
      return (
        base(c1) +
        `<g class="bg-flow"><rect x="50" y="-48" width="98" height="196" fill="${c2}"/></g>` +
        `<g class="bg-accent"><circle cx="84" cy="20" r="24" fill="${c3}"/></g>` +
        sheen
      );
    case "dots":
      return (
        base(c1) +
        `<g class="bg-flow">` +
        `<circle cx="18" cy="20" r="16" fill="${c2}"/>` +
        `<circle cx="80" cy="80" r="15" fill="${c2}"/>` +
        `</g>` +
        `<g class="bg-accent">` +
        `<circle cx="82" cy="24" r="19" fill="${c3}"/>` +
        `<circle cx="22" cy="82" r="20" fill="${c3}"/>` +
        `</g>` +
        sheen
      );
    case "ribbon":
      return (
        base(c1) +
        `<g class="bg-flow"><path d="M-48 26 C4 -10 42 58 148 16 L148 58 C44 100 2 32 -48 68 Z" fill="${c2}"/></g>` +
        `<g class="bg-accent"><path d="M-48 68 C10 40 54 96 148 64 L148 150 L-48 150 Z" fill="${c3}"/></g>` +
        sheen
      );
    case "prism":
      return (
        base(c1) +
        `<g class="bg-flow">` +
        `<polygon points="-48,-48 148,-48 52,58" fill="${c2}"/>` +
        `<polygon points="148,-48 148,148 51.5,57.5" fill="${c3}"/>` +
        `</g>` +
        sheen
      );
    case "quarter":
    default:
      return (
        base(c1) +
        `<g class="bg-flow">` +
        `<rect x="49.7" y="-48" width="98.6" height="98.6" fill="${c2}"/>` +
        `<rect x="-48" y="49.7" width="98.6" height="98.6" fill="${c3}"/>` +
        `</g>` +
        sheen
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
const NECK_SET = new Set<LivingAccessory>(["scarf", "tie", "bowtie"]);
const LIVING_REF_RADIUS = 44;

type PatternMotionFamily = "fluid" | "orbs" | "facets";

function getPatternMotionFamily(pattern: LivingPattern): PatternMotionFamily {
  switch (pattern) {
    case "wave":
    case "ribbon":
    case "horizon":
    case "sunrise":
      return "fluid";
    case "orb":
    case "rings":
    case "dots":
      return "orbs";
    default:
      return "facets";
  }
}

function clampVal(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function computeContourMetrics(
  radii: ArrayLike<number>,
  bodyScaleFactor: number,
): { liveTopY: number; liveBottomY: number; bottomWidthRatio: number } {
  const liveTopY = (LIVING_REF_RADIUS - radii[48]!) * bodyScaleFactor;
  const liveBottomY = (radii[16]! - LIVING_REF_RADIUS) * bodyScaleFactor;
  const bottomWidthRatio = clampVal(((radii[12]! + radii[20]!) * 0.5) / LIVING_REF_RADIUS, 0.72, 1.12);
  return { liveTopY, liveBottomY, bottomWidthRatio };
}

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
    return "translate(50 55) scale(0.90) translate(-50 -50)";
  }
  if (hasHeadphones) {
    return "translate(50 52.5) scale(0.90) translate(-50 -50)";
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

  // 1. Signal Antenna — anodized collar seated into the head contour + tapered mast + concentric signal arcs
  if (set.has("antenna")) {
    out +=
      `<g class="acc-antenna">` +
      `<ellipse cx="50" cy="14.6" rx="6.2" ry="1.8" fill="rgba(0,0,0,0.14)"/>` +
      `<rect x="45.6" y="12.2" width="8.8" height="3.6" rx="1.8" fill="${main}"/>` +
      `<rect x="47.2" y="12.8" width="5.6" height="1.1" rx="0.55" fill="#FFFFFF" opacity="0.24"/>` +
      `<line x1="50" y1="12.8" x2="50" y2="5.4" stroke="${main}" stroke-width="2.2" stroke-linecap="round"/>` +
      `<path d="M43.8 3.8 A7.2 7.2 0 0 1 56.2 3.8" fill="none" stroke="${accent}" stroke-width="1.25" stroke-linecap="round" opacity="0.48"/>` +
      `<path d="M40.6 1.6 A10.8 10.8 0 0 1 59.4 1.6" fill="none" stroke="${trim}" stroke-width="1.05" stroke-linecap="round" opacity="0.24"/>` +
      `<circle cx="50" cy="4.8" r="3.6" fill="${accent}"/>` +
      `<circle cx="50" cy="4.8" r="2.2" fill="#FFFFFF" opacity="0.22"/>` +
      `<circle cx="48.8" cy="3.6" r="1.15" fill="#FFFFFF" opacity="0.9"/>` +
      `</g>`;
  }

  // 2. Floating Halo — luminous translucent concentric golden aura + subtle head-top light spill
  if (set.has("halo")) {
    const cy = 5.4;
    out +=
      `<g class="acc-halo" transform="rotate(-3.5 50 ${cy})">` +
      `<ellipse cx="50" cy="13.8" rx="16.5" ry="2.6" fill="#FDE68A" opacity="0.16"/>` +
      `<ellipse cx="50" cy="${cy}" rx="22.4" ry="4.9" fill="none" stroke="#FDE68A" stroke-width="6.2" opacity="0.18"/>` +
      `<ellipse cx="50" cy="${cy}" rx="21.4" ry="4.4" fill="none" stroke="#FBBF24" stroke-width="3.2" opacity="0.46"/>` +
      `<ellipse cx="50" cy="${(cy - 0.15).toFixed(2)}" rx="21.2" ry="4.2" fill="none" stroke="#FEF08A" stroke-width="1.8" opacity="0.92"/>` +
      `<path d="M34.5 ${(cy - 1.4).toFixed(1)} Q50 ${(cy - 4.5).toFixed(1)} 65.5 ${(cy - 1.4).toFixed(1)}" fill="none" stroke="#FFFFFF" stroke-width="1.15" stroke-linecap="round" opacity="0.88"/>` +
      `</g>`;
  }

  return out;
}

/** Neck accessories (`scarf`, `tie`, `bowtie`) rendered on an UNCLIPPED `.neck-g` layer hugging the lower contour. */
export function renderLivingNeckSvg(
  palette: LivingPalette,
  accessoriesInput: LivingAccessoriesInput,
): string {
  const list = toAccessoryList(accessoriesInput);
  if (list.length === 0) return "";
  const set = new Set<LivingAccessory>(list);

  const main = palette.dark ? palette.c3 : palette.ink;
  const trim = palette.c2;
  const accent = palette.dark ? palette.c2 : palette.c1;
  const light = palette.dark ? "#F8FAFC" : palette.eyeBg;

  let out = "";

  // 1. Scarf — self-contained wrapped collar seated cleanly around lower contour (y ~ 80..95) + tailored drape tail
  if (set.has("scarf")) {
    out +=
      `<g class="acc-scarf">` +
      `<path d="M20.5 81.2 Q50 89.2 79.5 81.2 C81.4 83.2 81.4 86.2 79.2 87.8 Q50 96.0 20.8 87.8 C18.6 86.2 18.6 83.2 20.5 81.2 Z" fill="rgba(0,0,0,0.14)" transform="translate(0 1.4)"/>` +
      `<path d="M58.8 86.0 Q64.8 87.2 70.6 85.4 L72.2 98.2 Q65.5 100.2 58.6 98.4 Z" fill="rgba(0,0,0,0.14)" transform="translate(-1.0 1.1)"/>` +
      `<path d="M59.2 85.6 Q64.8 86.8 70.4 85.0 L71.8 98.0 Q65.4 99.8 59.0 98.0 Z" fill="${main}"/>` +
      `<line x1="59.4" y1="92.0" x2="71.2" y2="92.0" stroke="${trim}" stroke-width="2.1" opacity="0.88"/>` +
      `<line x1="59.3" y1="95.2" x2="71.5" y2="95.2" stroke="${accent}" stroke-width="1.2" opacity="0.72"/>` +
      `<path d="M20.5 80.6 Q50 88.6 79.5 80.6 C81.4 82.6 81.4 86.4 79.0 88.2 Q50 96.4 21.0 88.2 C18.6 86.4 18.6 82.6 20.5 80.6 Z" fill="${main}"/>` +
      `<path d="M22.8 82.2 Q50 89.6 77.2 82.2" fill="none" stroke="#FFFFFF" stroke-width="1.05" stroke-linecap="round" opacity="0.20"/>` +
      `<path d="M22.2 86.2 Q50 93.4 77.8 86.2" fill="none" stroke="${trim}" stroke-width="2.2" stroke-linecap="round" opacity="0.86"/>` +
      `</g>`;
  }

  // 2. Tie — crisp frosted collar lapels + sculpted Windsor knot & pointed satin blade (y ~ 79..99)
  if (set.has("tie")) {
    out +=
      `<g class="acc-tie">` +
      `<polygon points="36.2,80.4 50,87.4 42.4,91.0" fill="rgba(0,0,0,0.14)"/>` +
      `<polygon points="63.8,80.4 50,87.4 57.6,91.0" fill="rgba(0,0,0,0.14)"/>` +
      `<polygon points="36.6,79.4 50,86.2 42.6,89.8" fill="${light}" opacity="0.94"/>` +
      `<polygon points="63.4,79.4 50,86.2 57.4,89.8" fill="${light}" opacity="0.94"/>` +
      `<path d="M46.8 85.4 L53.2 85.4 L55.4 95.4 L50 99.6 L44.6 95.4 Z" fill="rgba(0,0,0,0.14)" transform="translate(0 1.0)"/>` +
      `<path d="M46.8 85.0 L53.2 85.0 L55.4 95.0 L50 99.2 L44.6 95.0 Z" fill="${main}"/>` +
      `<path d="M46.8 85.0 L49.4 85.0 L47.4 96.4 L44.6 95.0 Z" fill="#FFFFFF" opacity="0.14"/>` +
      `<line x1="46.2" y1="89.8" x2="54.0" y2="92.8" stroke="${trim}" stroke-width="1.6" stroke-linecap="round" opacity="0.78"/>` +
      `<line x1="45.6" y1="93.4" x2="53.4" y2="96.4" stroke="${accent}" stroke-width="1.15" stroke-linecap="round" opacity="0.58"/>` +
      `<path d="M45.4 79.8 Q50 78.8 54.6 79.8 L53.1 85.8 Q50 86.7 46.9 85.8 Z" fill="${main}"/>` +
      `<path d="M47.2 81.2 Q50 80.5 52.8 81.2" fill="none" stroke="#FFFFFF" stroke-width="1.0" stroke-linecap="round" opacity="0.30"/>` +
      `</g>`;
  }

  // 3. Bowtie — sculpted geometric silk wings with inward pinch pleats + refined center knot (y ~ 81..93)
  if (set.has("bowtie")) {
    out +=
      `<g class="acc-bowtie">` +
      `<ellipse cx="50" cy="89.2" rx="18.2" ry="4.2" fill="rgba(0,0,0,0.14)"/>` +
      `<path d="M47.8 86.6 C41.2 82.0 34.8 79.4 31.8 81.0 C29.6 84.2 29.6 89.0 31.8 92.2 C34.8 93.8 41.2 91.2 47.8 86.6 Z" fill="${main}"/>` +
      `<path d="M52.2 86.6 C58.8 82.0 65.2 79.4 68.2 81.0 C70.4 84.2 70.4 89.0 68.2 92.2 C65.2 93.8 58.8 91.2 52.2 86.6 Z" fill="${main}"/>` +
      `<path d="M46.4 85.6 C41.2 82.4 36.0 80.8 33.0 81.9 C32.0 83.6 32.2 85.2 33.0 86.1 Z" fill="#FFFFFF" opacity="0.16"/>` +
      `<path d="M53.6 85.6 C58.8 82.4 64.0 80.8 67.0 81.9 C68.0 83.6 67.8 85.2 67.0 86.1 Z" fill="#FFFFFF" opacity="0.16"/>` +
      `<line x1="45.6" y1="86.6" x2="39.0" y2="86.6" stroke="rgba(0,0,0,0.2)" stroke-width="1.05" stroke-linecap="round"/>` +
      `<line x1="54.4" y1="86.6" x2="61.0" y2="86.6" stroke="rgba(0,0,0,0.2)" stroke-width="1.05" stroke-linecap="round"/>` +
      `<rect x="45.8" y="82.0" width="8.4" height="9.2" rx="3.2" fill="${accent}"/>` +
      `<line x1="48.4" y1="83.6" x2="48.4" y2="89.6" stroke="#FFFFFF" stroke-width="1.1" stroke-linecap="round" opacity="0.36"/>` +
      `</g>`;
  }

  return out;
}

/** Headwear & headphones rendered on an UNCLIPPED `.hat-g` layer contoured to hug the top/side silhouette curve. */
export function renderLivingHatSvg(
  palette: LivingPalette,
  accessoriesInput: LivingAccessoriesInput,
): string {
  const list = toAccessoryList(accessoriesInput);
  if (list.length === 0) return "";
  const set = new Set<LivingAccessory>(list);

  const main = palette.dark ? palette.c3 : palette.ink;
  const trim = palette.c2;
  const accent = palette.dark ? palette.c2 : palette.c1;

  let out = "";

  // 1. Beanie — contoured dome + curved folded cuff seated cleanly at y = 14..21 (generous forehead clearance)
  if (set.has("beanie")) {
    out +=
      `<g class="acc-beanie">` +
      `<path d="M24.2 19.8 Q50 23.4 75.8 19.8" fill="none" stroke="rgba(0,0,0,0.14)" stroke-width="2.2" stroke-linecap="round"/>` +
      `<circle cx="50" cy="3.8" r="3.6" fill="${trim}"/>` +
      `<path d="M48.2 2.3 A2.2 2.2 0 0 1 51.8 2.2" fill="none" stroke="#FFFFFF" stroke-width="1.05" stroke-linecap="round" opacity="0.62"/>` +
      `<path d="M25.5 16.4 C25.5 4.2 74.5 4.2 74.5 16.4 Q50 13.8 25.5 16.4 Z" fill="${main}"/>` +
      `<path d="M33.0 11.4 Q40.5 6.8 49.5 6.8" fill="none" stroke="#FFFFFF" stroke-width="1.35" stroke-linecap="round" opacity="0.22"/>` +
      `<path d="M22.8 14.4 Q50 18.2 77.2 14.4 C78.4 17.4 77.2 19.8 74.6 20.4 Q50 23.4 25.4 20.4 C22.8 19.8 21.6 17.4 22.8 14.4 Z" fill="${trim}"/>` +
      `<path d="M25.0 15.6 Q50 19.2 75.0 15.6" fill="none" stroke="#FFFFFF" stroke-width="0.95" stroke-linecap="round" opacity="0.32"/>` +
      `<line x1="34.2" y1="16.4" x2="33.8" y2="20.6" stroke="${main}" stroke-width="1.15" stroke-linecap="round" opacity="0.24"/>` +
      `<line x1="44.4" y1="17.2" x2="44.4" y2="21.4" stroke="${main}" stroke-width="1.15" stroke-linecap="round" opacity="0.24"/>` +
      `<line x1="55.6" y1="17.2" x2="55.6" y2="21.4" stroke="${main}" stroke-width="1.15" stroke-linecap="round" opacity="0.24"/>` +
      `<rect x="61.6" y="16.2" width="5.8" height="3.8" rx="1.1" transform="rotate(-5 64.5 18.1)" fill="${accent}"/>` +
      `<line x1="63.0" y1="18.1" x2="65.9" y2="17.8" stroke="#FFFFFF" stroke-width="0.8" stroke-linecap="round" opacity="0.65"/>` +
      `</g>`;
  }

  // 2. Beret — sculpted tilted silhouette contoured to the head dome + recessed band & satin highlight
  if (set.has("beret")) {
    out +=
      `<g class="acc-beret" transform="rotate(-6 50 18)">` +
      `<path d="M23 23.2 Q50 27.4 77 22.0" fill="none" stroke="rgba(0,0,0,0.15)" stroke-width="2.6" stroke-linecap="round"/>` +
      `<path d="M49.2 8.8 Q50.6 4.8 52.6 3.6" fill="none" stroke="${main}" stroke-width="2.3" stroke-linecap="round"/>` +
      `<path d="M19.5 19.8 C20.4 7.2 45.5 5.8 64.0 8.8 C77.6 11.0 82.0 15.8 79.0 20.2 C67.0 25.2 32.0 25.2 19.5 19.8 Z" fill="${main}"/>` +
      `<path d="M29.2 12.4 Q46.5 8.2 66.0 11.2" fill="none" stroke="#FFFFFF" stroke-width="1.55" stroke-linecap="round" opacity="0.24"/>` +
      `<path d="M25.5 21.6 Q50 25.6 74.5 20.8" fill="none" stroke="${trim}" stroke-width="2.4" stroke-linecap="round"/>` +
      `</g>`;
  }

  // 3. Top Hat — refined cylinder + curved head-hugging brim seated cleanly at y = 14..18 (zero forehead overlap)
  if (set.has("tophat")) {
    out +=
      `<g class="acc-tophat">` +
      `<path d="M23.5 18.2 Q50 21.6 76.5 18.2" fill="none" stroke="rgba(0,0,0,0.15)" stroke-width="2.4" stroke-linecap="round"/>` +
      `<path d="M34.8 1.6 Q50 0.2 65.2 1.6 L66.8 15.2 Q50 17.4 33.2 15.2 Z" fill="${main}"/>` +
      `<path d="M38.2 2.4 L41.8 2.1 L41.2 14.4 L37.6 14.2 Z" fill="#FFFFFF" opacity="0.14"/>` +
      `<path d="M33.6 11.2 Q50 13.0 66.4 11.2 L66.7 14.6 Q50 16.6 33.3 14.6 Z" fill="${accent}"/>` +
      `<rect x="47.2" y="12.2" width="5.6" height="3.2" rx="0.9" fill="none" stroke="#F3D37A" stroke-width="1.05" opacity="0.9"/>` +
      `<path d="M22.2 14.6 Q50 18.8 77.8 14.6 Q78.6 16.8 75.8 17.6 Q50 21.2 24.2 17.6 Q21.4 16.8 22.2 14.6 Z" fill="${main}"/>` +
      `<path d="M26.2 15.6 Q50 18.8 73.8 15.6" fill="none" stroke="#FFFFFF" stroke-width="1.0" stroke-linecap="round" opacity="0.28"/>` +
      `</g>`;
  }

  // 4. Crown — brushed-gold architectural diadem hugging the top curve + palette-harmonized center jewel
  if (set.has("crown")) {
    out +=
      `<g class="acc-crown">` +
      `<path d="M25.5 23.2 Q50 27.0 74.5 23.2" fill="none" stroke="rgba(0,0,0,0.15)" stroke-width="2.5" stroke-linecap="round"/>` +
      `<path d="M26.5 20.2 L23.8 8.8 L37.8 14.6 L50 4.6 L62.2 14.6 L76.2 8.8 L73.5 20.2 Q50 23.4 26.5 20.2 Z" fill="#EBBF4E" stroke="#B7791F" stroke-width="0.85" stroke-linejoin="round"/>` +
      `<path d="M27.8 19.6 L25.6 11.0 L37.8 15.8 L50 6.8 L50 21.4 Q38 21.2 27.8 19.6 Z" fill="#FEF08A" opacity="0.40"/>` +
      `<path d="M25.6 18.8 Q50 22.6 74.4 18.8 L73.4 22.8 Q50 26.2 26.6 22.8 Z" fill="#D49523"/>` +
      `<path d="M28.2 20.2 Q50 23.6 71.8 20.2" fill="none" stroke="#FEF9C3" stroke-width="0.95" stroke-linecap="round" opacity="0.72"/>` +
      `<circle cx="23.8" cy="8.4" r="1.55" fill="#FDE047"/>` +
      `<circle cx="50" cy="4.4" r="2.0" fill="#FEF08A"/>` +
      `<circle cx="76.2" cy="8.4" r="1.55" fill="#FDE047"/>` +
      `<polygon points="50,19.8 52.4,21.6 50,23.4 47.6,21.6" fill="${accent}" stroke="#FFFFFF" stroke-width="0.65" stroke-linejoin="round"/>` +
      `</g>`;
  }

  // 5. Headphones — AirPods Max / studio over-ear silhouette clamping onto the sides with inner cushion shadows
  if (set.has("headphones")) {
    out +=
      `<g class="acc-headphones">` +
      `<rect x="10.2" y="40.5" width="3.2" height="23" rx="1.6" fill="rgba(0,0,0,0.15)"/>` +
      `<rect x="86.6" y="40.5" width="3.2" height="23" rx="1.6" fill="rgba(0,0,0,0.15)"/>` +
      `<path d="M8.8 49.5 C8.8 4.8 91.2 4.8 91.2 49.5" fill="none" stroke="${main}" stroke-width="4.8" stroke-linecap="round"/>` +
      `<path d="M13 31 C22 10.5 78 10.5 87 31" fill="none" stroke="#FFFFFF" stroke-width="1.05" stroke-linecap="round" opacity="0.22"/>` +
      `<path d="M25 12.6 C38.5 6.2 61.5 6.2 75 12.6" fill="none" stroke="${trim}" stroke-width="2.5" stroke-linecap="round"/>` +
      `<rect x="1.6" y="39.5" width="10.8" height="24.5" rx="5.4" fill="${main}"/>` +
      `<rect x="9.4" y="42.2" width="3.6" height="19.1" rx="1.8" fill="${trim}"/>` +
      `<rect x="3.5" y="44.2" width="4.4" height="15.1" rx="2.2" fill="${accent}"/>` +
      `<line x1="4.4" y1="45.8" x2="4.4" y2="57.8" stroke="#FFFFFF" stroke-width="0.9" stroke-linecap="round" opacity="0.34"/>` +
      `<rect x="87.6" y="39.5" width="10.8" height="24.5" rx="5.4" fill="${main}"/>` +
      `<rect x="87.0" y="42.2" width="3.6" height="19.1" rx="1.8" fill="${trim}"/>` +
      `<rect x="92.1" y="44.2" width="4.4" height="15.1" rx="2.2" fill="${accent}"/>` +
      `<line x1="95.6" y1="45.8" x2="95.6" y2="57.8" stroke="#FFFFFF" stroke-width="0.9" stroke-linecap="round" opacity="0.34"/>` +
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
  const stroke = palette.dark ? "#F3D37A" : palette.ink;
  const metal = palette.dark ? "#FDE047" : "#D49523";

  let out = "";

  // 1. Bandaid — minimalist translucent matte plaster + frosted center gauze + micro perforations
  if (set.has("bandaid")) {
    out +=
      `<g class="acc-bandaid" transform="translate(76.5 61.8) rotate(-14)">` +
      `<rect x="-8.4" y="-2.5" width="16.8" height="6.4" rx="3.2" fill="rgba(0,0,0,0.12)"/>` +
      `<rect x="-8.4" y="-3.2" width="16.8" height="6.4" rx="3.2" fill="#F5D0A9" fill-opacity="0.92" stroke="#D9A373" stroke-width="0.65"/>` +
      `<rect x="-3.1" y="-2.4" width="6.2" height="4.8" rx="1.1" fill="#FFF9F2" fill-opacity="0.92"/>` +
      `<circle cx="-5.8" cy="-1.0" r="0.48" fill="#B87D4B" opacity="0.55"/>` +
      `<circle cx="-5.8" cy="1.0" r="0.48" fill="#B87D4B" opacity="0.55"/>` +
      `<circle cx="5.8" cy="-1.0" r="0.48" fill="#B87D4B" opacity="0.55"/>` +
      `<circle cx="5.8" cy="1.0" r="0.48" fill="#B87D4B" opacity="0.55"/>` +
      `</g>`;
  }

  // 3. Star — sleek 4-point sparkle cheek charm + tiny companion glint
  if (set.has("star")) {
    out +=
      `<g class="acc-star" transform="translate(21.8 61.4) rotate(-8)">` +
      `<path d="M0 -6.0 Q0.9 -1.1 6.0 0 Q0.9 1.1 0 6.0 Q-0.9 1.1 -6.0 0 Q-0.9 -1.1 0 -6.0 Z" fill="rgba(0,0,0,0.12)" transform="translate(0.5 0.8)"/>` +
      `<path d="M0 -6.0 Q0.9 -1.1 6.0 0 Q0.9 1.1 0 6.0 Q-0.9 1.1 -6.0 0 Q-0.9 -1.1 0 -6.0 Z" fill="#FACC15" stroke="#FFFFFF" stroke-width="1.35" stroke-linejoin="round"/>` +
      `<path d="M0 -6.0 Q0.9 -1.1 6.0 0 Q0.9 1.1 0 6.0 Q-0.9 1.1 -6.0 0 Q-0.9 -1.1 0 -6.0 Z" fill="#FACC15"/>` +
      `<circle cx="5.8" cy="-3.8" r="1.05" fill="#FEF08A" opacity="0.92"/>` +
      `</g>`;
  }

  // 4. Glasses — sleek architectural thin-rimmed round frames proportioned cleanly around eyes (y=48)
  if (set.has("glasses")) {
    out +=
      `<g class="acc-glasses">` +
      `<circle cx="34" cy="49.2" r="13.6" fill="none" stroke="rgba(0,0,0,0.10)" stroke-width="2.2"/>` +
      `<circle cx="66" cy="49.2" r="13.6" fill="none" stroke="rgba(0,0,0,0.10)" stroke-width="2.2"/>` +
      `<circle cx="34" cy="48" r="13.4" fill="#E0F2FE" opacity="0.13"/>` +
      `<circle cx="66" cy="48" r="13.4" fill="#E0F2FE" opacity="0.13"/>` +
      `<line x1="25.8" y1="43.8" x2="31.4" y2="38.2" stroke="#FFFFFF" stroke-width="1.75" stroke-linecap="round" opacity="0.56"/>` +
      `<line x1="28.6" y1="45.2" x2="31.2" y2="42.6" stroke="#FFFFFF" stroke-width="1.05" stroke-linecap="round" opacity="0.38"/>` +
      `<line x1="57.8" y1="43.8" x2="63.4" y2="38.2" stroke="#FFFFFF" stroke-width="1.75" stroke-linecap="round" opacity="0.56"/>` +
      `<line x1="60.6" y1="45.2" x2="63.2" y2="42.6" stroke="#FFFFFF" stroke-width="1.05" stroke-linecap="round" opacity="0.38"/>` +
      `<g fill="none" stroke="${stroke}" stroke-width="2.15" stroke-linecap="round">` +
      `<circle cx="34" cy="48" r="13.6"/>` +
      `<circle cx="66" cy="48" r="13.6"/>` +
      `<path d="M47.6 47.2 Q50 44.6 52.4 47.2"/>` +
      `<path d="M20.4 46.6 Q15.5 45.8 11.4 44.6" stroke-width="2.0"/>` +
      `<path d="M79.6 46.6 Q84.5 45.8 88.6 44.6" stroke-width="2.0"/>` +
      `</g>` +
      `<circle cx="20.6" cy="46.6" r="1.0" fill="${metal}" opacity="0.85"/>` +
      `<circle cx="79.4" cy="46.6" r="1.0" fill="${metal}" opacity="0.85"/>` +
      `</g>`;
  }

  // 5. Shades — sleek architectural tinted sunglasses with translucent smoked lenses & crisp diagonal glass glint
  if (set.has("shades")) {
    const lensFill = palette.dark ? "#090B10" : palette.ink;
    const frameStroke = palette.dark ? "#F3D37A" : palette.ink;
    out +=
      `<g class="acc-shades">` +
      `<path d="M18.2 42.8 Q18.6 39.8 22.4 39.8 L43.6 39.8 Q46.8 39.8 46.6 43.0 L45.4 53.6 Q44.4 58.2 38.4 58.2 L24.6 58.2 Q19.4 58.2 18.6 53.2 Z" fill="rgba(0,0,0,0.14)"/>` +
      `<path d="M53.4 43.0 Q53.2 39.8 56.4 39.8 L77.6 39.8 Q81.4 39.8 81.8 42.8 L81.4 53.2 Q80.6 58.2 75.4 58.2 L61.6 58.2 Q55.6 58.2 54.6 53.6 Z" fill="rgba(0,0,0,0.14)"/>` +
      `<path d="M18.0 41.4 Q18.4 38.6 22.2 38.6 L43.8 38.6 Q47.0 38.6 46.8 41.8 L45.5 52.6 Q44.5 57.2 38.5 57.2 L24.5 57.2 Q19.3 57.2 18.5 52.2 Z" fill="${lensFill}" fill-opacity="0.88" stroke="${frameStroke}" stroke-width="1.8" stroke-linejoin="round"/>` +
      `<path d="M53.2 41.8 Q53.0 38.6 56.2 38.6 L77.8 38.6 Q81.6 38.6 82.0 41.4 L81.5 52.2 Q80.7 57.2 75.5 57.2 L61.5 57.2 Q55.5 57.2 54.5 52.6 Z" fill="${lensFill}" fill-opacity="0.88" stroke="${frameStroke}" stroke-width="1.8" stroke-linejoin="round"/>` +
      `<path d="M46.6 41.6 Q50 39.6 53.4 41.6" fill="none" stroke="${frameStroke}" stroke-width="2.3" stroke-linecap="round"/>` +
      `<path d="M18.2 41.6 Q14.4 41.2 11.4 40.2" fill="none" stroke="${frameStroke}" stroke-width="2.0" stroke-linecap="round"/>` +
      `<path d="M81.8 41.6 Q85.6 41.2 88.6 40.2" fill="none" stroke="${frameStroke}" stroke-width="2.0" stroke-linecap="round"/>` +
      `<line x1="23.2" y1="53.0" x2="31.2" y2="41.8" stroke="#FFFFFF" stroke-width="2.0" stroke-linecap="round" opacity="0.34"/>` +
      `<line x1="27.2" y1="53.6" x2="33.2" y2="45.2" stroke="#FFFFFF" stroke-width="1.05" stroke-linecap="round" opacity="0.22"/>` +
      `<line x1="59.2" y1="53.0" x2="67.2" y2="41.8" stroke="#FFFFFF" stroke-width="2.0" stroke-linecap="round" opacity="0.34"/>` +
      `<line x1="63.2" y1="53.6" x2="69.2" y2="45.2" stroke="#FFFFFF" stroke-width="1.05" stroke-linecap="round" opacity="0.22"/>` +
      `<rect x="19.6" y="40.6" width="2.0" height="1.1" rx="0.55" fill="#E2E8F0" opacity="0.82"/>` +
      `<rect x="78.4" y="40.6" width="2.0" height="1.1" rx="0.55" fill="#E2E8F0" opacity="0.82"/>` +
      `</g>`;
  }

  // 6. Monocle — refined brushed-gold right-eye monocle with translucent tint, glint & delicate chain
  if (set.has("monocle")) {
    out +=
      `<g class="acc-monocle">` +
      `<path d="M80.4 49.4 Q86.6 62.5 81.0 78.6" fill="none" stroke="${metal}" stroke-width="1.25" stroke-dasharray="1.8 1.6" stroke-linecap="round" opacity="0.88"/>` +
      `<circle cx="66" cy="49.2" r="13.8" fill="none" stroke="rgba(0,0,0,0.10)" stroke-width="2.1"/>` +
      `<circle cx="66" cy="48" r="13.5" fill="#E0F2FE" opacity="0.16"/>` +
      `<path d="M57.6 42.8 A10.2 10.2 0 0 1 67.2 37.8" fill="none" stroke="#FFFFFF" stroke-width="1.65" stroke-linecap="round" opacity="0.62"/>` +
      `<circle cx="66" cy="48" r="13.8" fill="none" stroke="${metal}" stroke-width="2.15"/>` +
      `<circle cx="80.1" cy="48.8" r="1.35" fill="${metal}"/>` +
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

  const shapeRadii = getShapeRadii(shape);
  const d = radiiToPath(shapeRadii);
  const bodyTransform = getBodyTransformForAccessory(accessories);
  const bodyScaleFactor = isOuterAccessory(accessories) ? 0.90 : 1;
  const { liveTopY, liveBottomY, bottomWidthRatio } = computeContourMetrics(shapeRadii, bodyScaleFactor);
  const auraSvg = renderLivingAuraSvg(palette, accessories);
  const neckSvg = renderLivingNeckSvg(palette, accessories);
  const hatSvg = renderLivingHatSvg(palette, accessories);
  const auraTf = isAuraAccessory(accessories) ? ` transform="translate(0 ${liveTopY.toFixed(2)})"` : "";
  const hatTf = isHatAccessory(accessories)
    ? ` transform="translate(0 ${liveTopY.toFixed(2)})"`
    : accessories.includes("headphones")
      ? ` transform="translate(0 ${(liveTopY * 0.25).toFixed(2)})"`
      : "";
  const neckTf = accessories.some((a) => NECK_SET.has(a))
    ? ` transform="translate(50 ${(86 + liveBottomY).toFixed(2)}) scale(${bottomWidthRatio.toFixed(4)} 1) translate(-50 -86)"`
    : "";
  const bodyOpen = bodyTransform ? `<g class="body-scale-g" transform="${bodyTransform}">` : `<g class="body-scale-g">`;
  const template =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100" shape-rendering="geometricPrecision" style="display:block;overflow:visible;">` +
    `<defs><clipPath id="${CLIP_ID_PLACEHOLDER}"><path class="morph-clip-path" d="${d}"/></clipPath></defs>` +
    `<g class="aura-g"${auraTf}>${auraSvg}</g>` +
    bodyOpen +
    `<g clip-path="url(#${CLIP_ID_PLACEHOLDER})">` +
    `<g class="bg-g">${renderLivingBgSvg(pattern, palette)}</g>` +
    `<g class="face-g">${renderLivingFaceSvg(palette, state, accessories)}</g>` +
    `</g>` +
    `<g class="neck-g"${neckTf}>${neckSvg}</g>` +
    `</g>` +
    `<g class="hat-g"${hatTf}>${hatSvg}</g>` +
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
  private bgFlowEl: SVGGElement | null = null;
  private bgAccentEl: SVGGElement | null = null;
  private bgSheenEl: SVGGElement | null = null;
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

  // Spring-lagged internal color slosh & squeeze state
  private colorLagX = 0;
  private colorLagVX = 0;
  private colorLagY = 0;
  private colorLagVY = 0;
  private colorSquashX = 1;
  private colorSquashVX = 0;
  private colorSquashY = 1;
  private colorSquashVY = 0;
  private colorRotDeg = 0;
  private colorRotVel = 0;

  // Spring-lagged accessory follow-through state
  private accLagY = 0;
  private accLagVY = 0;
  private accLagTilt = 0;
  private accLagTiltV = 0;
  private accSquashX = 1;
  private accSquashVX = 0;
  private accSquashY = 1;
  private accSquashVY = 0;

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
    contentG.appendChild(faceG);
    bodyScaleG.appendChild(contentG);
    bodyScaleG.appendChild(neckG);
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

    this.cacheBgLayers();
    this.syncFaceDom(this.state);
    this.applyStaticAccessoryContourTransforms();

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

  private applyStaticAccessoryContourTransforms() {
    const bodyScaleFactor = isOuterAccessory(this.accessories) ? 0.90 : 1;
    const { liveTopY, liveBottomY, bottomWidthRatio } = computeContourMetrics(this.curr, bodyScaleFactor);
    this.accLagY = liveTopY;
    if (isHatAccessory(this.accessories)) {
      this.hatGroupEl.setAttribute("transform", `translate(0 ${liveTopY.toFixed(2)})`);
    } else if (this.accessories.includes("headphones")) {
      this.hatGroupEl.setAttribute("transform", `translate(0 ${(liveTopY * 0.25).toFixed(2)})`);
    } else if (this.hatGroupEl.hasAttribute("transform")) {
      this.hatGroupEl.removeAttribute("transform");
    }
    if (isAuraAccessory(this.accessories)) {
      this.auraGroupEl.setAttribute("transform", `translate(0 ${liveTopY.toFixed(2)})`);
    } else if (this.auraGroupEl.hasAttribute("transform")) {
      this.auraGroupEl.removeAttribute("transform");
    }
    if (this.accessories.some((a) => NECK_SET.has(a))) {
      this.neckGroupEl.setAttribute(
        "transform",
        `translate(50 ${(86 + liveBottomY).toFixed(2)}) scale(${bottomWidthRatio.toFixed(4)} 1) translate(-50 -86)`,
      );
    } else if (this.neckGroupEl.hasAttribute("transform")) {
      this.neckGroupEl.removeAttribute("transform");
    }
  }

  private cacheBgLayers() {
    this.bgFlowEl = this.bgGroupEl.querySelector(".bg-flow");
    this.bgAccentEl = this.bgGroupEl.querySelector(".bg-accent");
    this.bgSheenEl = this.bgGroupEl.querySelector(".bg-sheen");
  }

  shouldRunLoop(nowMs = typeof performance !== "undefined" ? performance.now() : Date.now()): boolean {
    if (!this.isDomVisible()) return false;
    if (this.hovered || nowMs < this.pokeUntilMs || this.followPointer) return true;
    if (this.state !== "idle" && this.state !== "listening" && this.state !== "sleeping") return true;
    return !this.settled || this.clipPathDirty;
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
    if (this.bgFlowEl?.hasAttribute("transform")) {
      this.bgFlowEl.removeAttribute("transform");
    }
    if (this.bgAccentEl?.hasAttribute("transform")) {
      this.bgAccentEl.removeAttribute("transform");
    }
    if (this.bgSheenEl?.hasAttribute("transform")) {
      this.bgSheenEl.removeAttribute("transform");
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
    this.cacheBgLayers();
    const bodyTf = getBodyTransformForAccessory(this.accessories);
    if (bodyTf) {
      this.bodyScaleGroupEl.setAttribute("transform", bodyTf);
    } else {
      this.bodyScaleGroupEl.removeAttribute("transform");
    }
    this.neckGroupEl.innerHTML = renderLivingNeckSvg(this.palette, this.accessories);
    this.hatGroupEl.innerHTML = renderLivingHatSvg(this.palette, this.accessories);
    this.applyStaticAccessoryContourTransforms();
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
    // Inject disciplined elastic impulse into internal color layers (scale always >= 1.0) + accessories
    const dir = Math.sin(nowMs * 0.017 + this.phase) >= 0 ? 1 : -1;
    const motionFamily = getPatternMotionFamily(this.pattern);
    if (motionFamily === "fluid") {
      this.colorLagVX += dir * 18;
      this.colorLagVY += 16;
      this.colorSquashVX += 0.42;
      this.colorSquashVY += 0.18;
      this.colorRotVel += -dir * 18;
    } else if (motionFamily === "orbs") {
      this.colorLagVX += dir * 20;
      this.colorLagVY += 18;
      this.colorSquashVX += 0.52;
      this.colorSquashVY += 0.44;
      this.colorRotVel += dir * 12;
    } else {
      this.colorLagVX += dir * 10;
      this.colorLagVY += 9;
      this.colorSquashVX += 0.36;
      this.colorSquashVY += 0.24;
      this.colorRotVel += dir * 4;
    }
    this.accLagVY += 22;
    this.accLagTiltV += dir * 52;
    this.accSquashVX += 0.95;
    this.accSquashVY -= 0.95;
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
    if (isQuietState && !this.hovered && !isPoking && !this.followPointer && this.settled && !this.clipPathDirty) {
      this.resetToNeutralPose();
      this.applyStaticAccessoryContourTransforms();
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

    // Unified body rig motion (bob, bounce, tilt, squash & stretch) inherited by body + ALL accessories
    const idleBreath = Math.sin(t * 1.7 + this.phase) * 0.014;
    let bodyY = Math.sin(t * 1.7 + this.phase) * 0.72;
    let bodyTiltDeg = Math.sin(t * 1.15 + this.phase) * 1.05;
    let sx = 1 + idleBreath;
    let sy = 1 - idleBreath * 0.85;

    if (isCelebrate) {
      bodyY = -Math.abs(Math.sin(t * 7)) * 4.2;
      bodyTiltDeg = Math.sin(t * 6) * 7.5;
      sx = 1 + Math.sin(t * 7.5) * 0.065;
      sy = 1 - Math.sin(t * 7.5) * 0.065;
    } else if (isWorking) {
      bodyY = Math.sin(t * 8.5) * 1.4;
      bodyTiltDeg = Math.sin(t * 4.5) * 2.4;
      sx = 1 + Math.sin(t * 8.5) * 0.025;
      sy = 1 - Math.sin(t * 8.5) * 0.025;
    } else if (isThinking) {
      bodyY = Math.sin(t * 2.5 + this.phase) * 1.1;
      bodyTiltDeg = Math.sin(t * 1.8 + this.phase) * 3.4;
      sx = 1 + Math.sin(t * 2.5 + this.phase) * 0.022;
      sy = 1 - Math.sin(t * 2.5 + this.phase) * 0.022;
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
      sx = 1.015;
      sy = 0.985;
    } else if (isPoking) {
      const elapsed = (nowMs - this.pokeStartMs) * 0.001;
      const decay = Math.exp(-elapsed * 5.2);
      bodyY = -Math.sin(elapsed * 18) * decay * 2.8;
      bodyTiltDeg = Math.sin(elapsed * 22) * decay * 6.5;
      sx = 1 + Math.sin(elapsed * 18) * decay * 0.08;
      sy = 1 - Math.sin(elapsed * 18) * decay * 0.08;
    }

    const trackingPointer = this.hovered || this.followPointer;
    if (this.hovered && !isPoking) {
      bodyTiltDeg += pointerNx * 0.75;
      sx *= 1.02;
      sy *= 1.02;
    }

    this.rigGroupEl.setAttribute(
      "transform",
      `translate(50 ${(50 + bodyY).toFixed(2)}) rotate(${bodyTiltDeg.toFixed(2)}) scale(${sx.toFixed(4)} ${sy.toFixed(4)}) translate(-50 -50)`,
    );

    // Live shape-contour tracking relative to reference circle (REF_R = 44)
    const bodyScaleFactor = isOuterAccessory(this.accessories) ? 0.90 : 1;
    const { liveTopY, liveBottomY, bottomWidthRatio } = computeContourMetrics(this.curr, bodyScaleFactor);
    const polarBulgeX = ((this.curr[0]! - baseArr[0]!) + (this.curr[32]! - baseArr[32]!)) * 0.5 / 46;
    const polarBulgeY = ((this.curr[16]! - baseArr[16]!) + (this.curr[48]! - baseArr[48]!)) * 0.5 / 46;

    // ── 1. Disciplined Pattern-Family Motion (scales ALWAYS >= 1.0 to prevent edge exposure) ──
    const pX = trackingPointer ? pointerNx : 0;
    const pY = trackingPointer ? pointerNy : 0;
    const motionFamily = getPatternMotionFamily(this.pattern);

    let tgtColorX = 0;
    let tgtColorY = 0;
    let tgtColorRot = 0;
    let tgtColorSx = 1;
    let tgtColorSy = 1;

    const outwardStretchX = Math.max(0, (sx - 1) * 0.72 + Math.max(0, polarBulgeX) * 0.55);
    const outwardStretchY = Math.max(0, (sy - 1) * 0.72 + Math.max(0, polarBulgeY) * 0.55);

    if (motionFamily === "fluid") {
      // Fluid Band (wave, ribbon, horizon, sunrise): liquid counter-tilt + gentle wave drift + subtle vertical surge
      let waveX = Math.sin(t * 1.05 + this.phase) * 2.2;
      let surgeY = Math.cos(t * 0.85 + this.phase) * 1.0;
      if (isWorking) {
        waveX += Math.cos(t * 3.8 + this.phase) * 1.6;
        surgeY += Math.sin(t * 5.5) * 1.1;
      } else if (isThinking) {
        waveX += Math.cos(t * 1.8 + this.phase) * 2.2;
        surgeY += Math.sin(t * 1.5 + this.phase) * 1.2;
      } else if (isCelebrate) {
        surgeY += Math.sin(t * 6.5) * 2.0;
      } else if (isHandoff) {
        waveX += Math.sin(t * 3.8 + this.phase) * 2.4;
      } else if (isSleeping) {
        waveX *= 0.4;
        surgeY *= 0.4;
      } else if (isSad) {
        waveX *= 0.3;
        surgeY += 2.2;
      } else if (isPoking) {
        surgeY += 1.6;
      }
      tgtColorX = waveX + pX * 0.42;
      tgtColorY = surgeY + bodyY * 0.45 + pY * 0.34;
      // Counter-tilt like real liquid staying level inside a tilting vessel
      tgtColorRot = -bodyTiltDeg * 0.35 + Math.sin(t * 0.9 + this.phase) * 0.75;
      const fluidBreath = (0.5 + 0.5 * Math.sin(t * 1.25 + this.phase)) * 0.016;
      tgtColorSx = clampVal(1 + outwardStretchX + fluidBreath, 1.0, 1.07);
      tgtColorSy = clampVal(1 + outwardStretchY + fluidBreath * 0.8, 1.0, 1.07);
    } else if (motionFamily === "orbs") {
      // Floating Orbs (orb, rings, dots): jelly-suspended orbital buoyancy + elastic outward squeeze + 3D parallax
      let orbX = Math.cos(t * 0.95 + this.phase) * 1.8;
      let orbY = Math.sin(t * 0.95 + this.phase) * 1.6;
      if (isWorking) {
        orbX += Math.cos(t * 3.6 + this.phase) * 1.6;
        orbY += Math.sin(t * 3.6 + this.phase) * 1.4;
      } else if (isThinking) {
        orbX += Math.cos(t * 1.85 + this.phase) * 2.4;
        orbY += Math.sin(t * 1.55 + this.phase) * 2.0;
      } else if (isCelebrate) {
        orbY += Math.sin(t * 6.8) * 2.4;
      } else if (isHandoff) {
        orbX += Math.sin(t * 3.8 + this.phase) * 2.2;
      } else if (isSleeping) {
        orbX *= 0.4;
        orbY *= 0.4;
      } else if (isSad) {
        orbX *= 0.3;
        orbY += 2.0;
      }
      tgtColorX = orbX + bodyTiltDeg * 0.28 + pX * 0.68;
      tgtColorY = orbY + bodyY * 0.55 + pY * 0.58;
      tgtColorRot = bodyTiltDeg * 0.22 + Math.sin(t * 0.75 + this.phase) * 1.1;
      const orbPulse = (0.5 + 0.5 * Math.sin(t * 1.55 + this.phase)) * 0.024;
      tgtColorSx = clampVal(1 + orbPulse + outwardStretchX * 1.1, 1.0, 1.07);
      tgtColorSy = clampVal(1 + orbPulse + outwardStretchY * 1.1, 1.0, 1.07);
    } else {
      // Architectural Facets (split, diagonal, stripes, prism, arch, quarter, checker): crisp discipline + acrylic parallax
      let facetX = Math.sin(t * 0.7 + this.phase) * 0.65;
      let facetY = Math.cos(t * 0.65 + this.phase) * 0.55;
      if (isWorking || isCelebrate) {
        facetX += Math.sin(t * 4.0 + this.phase) * 0.65;
        facetY += Math.cos(t * 4.0 + this.phase) * 0.55;
      } else if (isSleeping) {
        facetX *= 0.35;
        facetY *= 0.35;
      } else if (isSad) {
        facetX *= 0.3;
        facetY += 1.2;
      }
      tgtColorX = facetX + pX * 0.40;
      tgtColorY = facetY + bodyY * 0.30 + pY * 0.32;
      tgtColorRot = bodyTiltDeg * 0.10;
      const facetLift = isWorking || isCelebrate ? 0.014 : 0.006;
      tgtColorSx = clampVal(1 + outwardStretchX + facetLift, 1.0, 1.07);
      tgtColorSy = clampVal(1 + outwardStretchY + facetLift, 1.0, 1.07);
    }

    const cStiff = isPoking ? 112 : motionFamily === "facets" ? 92 : 76;
    const cDamp = isPoking ? 6.8 : motionFamily === "facets" ? 9.5 : 8.2;
    [this.colorLagX, this.colorLagVX] = stepSpring(this.colorLagX, this.colorLagVX, tgtColorX, cStiff, cDamp, effectiveDt);
    [this.colorLagY, this.colorLagVY] = stepSpring(this.colorLagY, this.colorLagVY, tgtColorY, cStiff, cDamp, effectiveDt);
    [this.colorSquashX, this.colorSquashVX] = stepSpring(this.colorSquashX, this.colorSquashVX, tgtColorSx, cStiff * 1.15, cDamp, effectiveDt);
    [this.colorSquashY, this.colorSquashVY] = stepSpring(this.colorSquashY, this.colorSquashVY, tgtColorSy, cStiff * 1.15, cDamp, effectiveDt);
    [this.colorRotDeg, this.colorRotVel] = stepSpring(this.colorRotDeg, this.colorRotVel, tgtColorRot, cStiff * 0.9, cDamp, effectiveDt);

    if (this.bgFlowEl) {
      const fSx = clampVal(this.colorSquashX, 1.0, 1.07);
      const fSy = clampVal(this.colorSquashY, 1.0, 1.07);
      this.bgFlowEl.setAttribute(
        "transform",
        `translate(${(50 + this.colorLagX).toFixed(2)} ${(50 + this.colorLagY).toFixed(2)}) rotate(${this.colorRotDeg.toFixed(2)}) scale(${fSx.toFixed(4)} ${fSy.toFixed(4)}) translate(-50 -50)`,
      );
    }

    if (this.bgAccentEl) {
      let accX: number;
      let accY: number;
      let accRot: number;
      if (motionFamily === "fluid") {
        accX = this.colorLagX * 1.26 + Math.cos(t * 1.2 + this.phase * 1.7) * 1.3 + pX * 0.32;
        accY = this.colorLagY * 1.20 + Math.sin(t * 1.0 + this.phase) * 0.85 + pY * 0.25;
        accRot = this.colorRotDeg * 1.12;
      } else if (motionFamily === "orbs") {
        accX = this.colorLagX * 1.38 + Math.sin(t * 1.15 + this.phase * 2.0) * 1.4 + pX * 0.46;
        accY = this.colorLagY * 1.38 + Math.cos(t * 1.05 + this.phase * 1.5) * 1.2 + pY * 0.38;
        accRot = this.colorRotDeg * 1.1;
      } else {
        accX = this.colorLagX * 1.32 + pX * 0.30;
        accY = this.colorLagY * 1.32 + pY * 0.24;
        accRot = this.colorRotDeg * 0.9;
      }
      const aSx = clampVal(1 + Math.max(0, this.colorSquashX - 1) * 1.15, 1.0, 1.07);
      const aSy = clampVal(1 + Math.max(0, this.colorSquashY - 1) * 1.15, 1.0, 1.07);
      this.bgAccentEl.setAttribute(
        "transform",
        `translate(${(50 + accX).toFixed(2)} ${(50 + accY).toFixed(2)}) rotate(${accRot.toFixed(2)}) scale(${aSx.toFixed(4)} ${aSy.toFixed(4)}) translate(-50 -50)`,
      );
    }

    if (this.bgSheenEl) {
      const sheenX = -this.colorLagX * 0.42 - pX * 0.85;
      const sheenY = -this.colorLagY * 0.34 - pY * 0.65;
      this.bgSheenEl.setAttribute("transform", `translate(${sheenX.toFixed(2)} ${sheenY.toFixed(2)})`);
    }

    // ── 2. Spring-Lagged Accessory Follow-Through & Live Contour Tracking ─────
    const aStiff = isPoking ? 150 : 105;
    const aDamp = isPoking ? 6.4 : 8.8;
    const tgtAccY = liveTopY + bodyY * 0.22;
    const tgtAccTilt = bodyTiltDeg * 1.15;
    const tgtAccSx = clampVal(sx * (1 + polarBulgeX * 0.85), 0.86, 1.20);
    const tgtAccSy = clampVal(sy * (1 + polarBulgeY * 0.85), 0.86, 1.20);

    [this.accLagY, this.accLagVY] = stepSpring(this.accLagY, this.accLagVY, tgtAccY, aStiff, aDamp, effectiveDt);
    [this.accLagTilt, this.accLagTiltV] = stepSpring(this.accLagTilt, this.accLagTiltV, tgtAccTilt, aStiff * 0.95, aDamp, effectiveDt);
    [this.accSquashX, this.accSquashVX] = stepSpring(this.accSquashX, this.accSquashVX, tgtAccSx, aStiff * 1.1, aDamp, effectiveDt);
    [this.accSquashY, this.accSquashVY] = stepSpring(this.accSquashY, this.accSquashVY, tgtAccSy, aStiff * 1.1, aDamp, effectiveDt);

    const faceSecondaryY = isCelebrate
      ? -Math.abs(Math.sin(t * 7)) * 0.9
      : isWorking
        ? Math.sin(t * 8.5) * 0.5
        : isSad
          ? 0.9
          : Math.sin(t * 1.7 + this.phase) * 0.28;
    // Strongest 3D pointer parallax on face layer (bg-flow < bg-accent < face, bg-sheen inverse)
    const facePx = pX * 0.85;
    const facePy = faceSecondaryY + pY * 0.68;
    this.faceGroupEl.setAttribute("transform", `translate(${facePx.toFixed(2)} ${facePy.toFixed(2)})`);

    if (isHatAccessory(this.accessories) || this.accessories.includes("headphones")) {
      const isHeadphonesOnly = !isHatAccessory(this.accessories) && this.accessories.includes("headphones");
      const hatY = (isHeadphonesOnly ? this.accLagY * 0.25 : this.accLagY) + faceSecondaryY * 0.25;
      const hatDeltaTilt = (this.accLagTilt - bodyTiltDeg) * 0.45 + bodyTiltDeg * 0.15;
      const hatSx = clampVal(1 + (this.accSquashX - 1) * 0.7, 0.86, 1.18);
      const hatSy = clampVal(1 + (this.accSquashY - 1) * 0.85, 0.86, 1.18);
      this.hatGroupEl.setAttribute(
        "transform",
        `translate(50 ${(20 + hatY).toFixed(2)}) rotate(${hatDeltaTilt.toFixed(2)}) scale(${hatSx.toFixed(4)} ${hatSy.toFixed(4)}) translate(-50 -20)`,
      );
    } else if (this.hatGroupEl.hasAttribute("transform")) {
      this.hatGroupEl.removeAttribute("transform");
    }

    if (isAuraAccessory(this.accessories)) {
      const haloFloat = this.accessories.includes("halo")
        ? Math.sin(t * 2.6 + this.phase) * 0.85
        : Math.sin(t * 2.2 + this.phase) * 0.35;
      const auraY = this.accLagY * 0.92 + haloFloat;
      const auraTilt = (this.accLagTilt - bodyTiltDeg) * 0.55 + Math.sin(t * 1.9 + this.phase) * 1.2;
      this.auraGroupEl.setAttribute(
        "transform",
        `translate(50 ${(12 + auraY).toFixed(2)}) rotate(${auraTilt.toFixed(2)}) translate(-50 -12)`,
      );
    } else if (this.auraGroupEl.hasAttribute("transform")) {
      this.auraGroupEl.removeAttribute("transform");
    }

    if (this.accessories.some((a) => NECK_SET.has(a))) {
      const neckY = liveBottomY + (this.accLagY - liveTopY) * 0.35;
      const neckSx = clampVal(bottomWidthRatio * (1 + (this.accSquashX - 1) * 0.65 + polarBulgeX * 0.45), 0.68, 1.22);
      const neckSy = clampVal(1 + (this.accSquashY - 1) * 0.60 + polarBulgeY * 0.40, 0.88, 1.15);
      this.neckGroupEl.setAttribute(
        "transform",
        `translate(50 ${(86 + neckY).toFixed(2)}) scale(${neckSx.toFixed(4)} ${neckSy.toFixed(4)}) translate(-50 -86)`,
      );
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
    } else if (trackingPointer) {
      gx = pointerNx;
      gy = pointerNy;
    }

    if (this.pupilsGroupEl) {
      this.pupilsGroupEl.setAttribute("transform", `translate(${gx.toFixed(1)}, ${gy.toFixed(1)})`);
    }

    // Eye-gaze parallax + subtle squash follow-through on face accessories (glasses, shades, monocle, blush, star, bandaid)
    if (this.faceAccGroupEl) {
      const ax = gx * 0.28;
      const ay = gy * 0.22;
      const faSx = Math.max(0.92, Math.min(1.10, 1 + (this.accSquashX - 1) * 0.45));
      const faSy = Math.max(0.92, Math.min(1.10, 1 + (this.accSquashY - 1) * 0.45));
      this.faceAccGroupEl.setAttribute(
        "transform",
        `translate(${(50 + ax).toFixed(2)} ${(48 + ay).toFixed(2)}) scale(${faSx.toFixed(4)} ${faSy.toFixed(4)}) translate(-50 -48)`,
      );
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
