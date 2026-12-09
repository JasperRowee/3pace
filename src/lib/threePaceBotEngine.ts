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
} from "./avatarTokens.ts";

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

const HEADWEAR_SET = new Set<LivingAccessory>(["beanie", "cap", "beret", "tophat", "crown"]);
const TOP_AURA_SET = new Set<LivingAccessory>(["antenna", "halo"]);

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
  if (hasHat && hasTopAura) {
    return "translate(50 58) scale(0.82) translate(-50 -50)";
  }
  if (hasHat || hasTopAura) {
    return "translate(50 56) scale(0.86) translate(-50 -50)";
  }
  if (hasHeadphones) {
    return "translate(50 53) scale(0.86) translate(-50 -50)";
  }
  return "";
}

/** Back/top outer aura accessories (`antenna`, `halo`) rendered on an UNCLIPPED `.aura-g` layer behind the body. */
export function renderLivingAuraSvg(
  palette: LivingPalette,
  accessoriesInput: LivingAccessoriesInput,
): string {
  const list = toAccessoryList(accessoriesInput);
  if (list.length === 0) return "";
  const set = new Set<LivingAccessory>(list);
  const hasHat = list.some((a) => HEADWEAR_SET.has(a));
  const main = palette.dark ? palette.c3 : palette.ink;
  const trim = palette.c2;
  const accent = palette.dark ? "#38BDF8" : palette.c1;

  let out = "";

  // 1. Signal Antenna (sleek dual-segment stalk + glowing orb + signal halo)
  if (set.has("antenna")) {
    const tf = hasHat ? ` transform="translate(17 3) rotate(22 50 18)"` : "";
    out +=
      `<g class="acc-antenna"${tf}>` +
      // Base mount collar
      `<ellipse cx="50" cy="18.2" rx="4.6" ry="2" fill="${main}"/>` +
      `<ellipse cx="50" cy="17.7" rx="3" ry="1" fill="${trim}" opacity="0.7"/>` +
      // Dual-segment tapered stalk
      `<line x1="50" y1="17.8" x2="50" y2="11.2" stroke="${main}" stroke-width="2.8" stroke-linecap="round"/>` +
      `<line x1="50" y1="11.5" x2="50" y2="6.6" stroke="${trim}" stroke-width="1.9" stroke-linecap="round"/>` +
      `<circle cx="50" cy="11.4" r="1.7" fill="${main}"/>` +
      // Signal halo rings
      `<circle cx="50" cy="5.4" r="6.4" fill="none" stroke="${accent}" stroke-width="1.2" opacity="0.38"/>` +
      `<path d="M42.8 3.2 A8 8 0 0 1 57.2 3.2" fill="none" stroke="${accent}" stroke-width="1.1" stroke-linecap="round" opacity="0.5"/>` +
      // Glowing orb tip + specular
      `<circle cx="50" cy="5.4" r="3.6" fill="${accent}" stroke="${main}" stroke-width="0.9"/>` +
      `<circle cx="48.8" cy="4.2" r="1.25" fill="#FFFFFF" opacity="0.88"/>` +
      `</g>`;
  }

  // 2. Floating Halo (tilted luminous double-ring above the head)
  if (set.has("halo")) {
    const cy = hasHat ? 2.2 : 6.2;
    out +=
      `<g class="acc-halo" transform="rotate(-4 50 ${cy})">` +
      // Soft luminous outer aura
      `<ellipse cx="50" cy="${cy}" rx="23" ry="5.4" fill="none" stroke="#FDE047" stroke-width="5.2" opacity="0.28"/>` +
      // Main golden ring
      `<ellipse cx="50" cy="${cy}" rx="22" ry="4.7" fill="none" stroke="#F59E0B" stroke-width="3.0"/>` +
      `<ellipse cx="50" cy="${(cy - 0.3).toFixed(1)}" rx="22" ry="4.7" fill="none" stroke="#FDE047" stroke-width="1.7"/>` +
      // Crisp specular arc
      `<path d="M32 ${(cy - 1.2).toFixed(1)} Q50 ${(cy - 5.2).toFixed(1)} 68 ${(cy - 1.2).toFixed(1)}" fill="none" stroke="#FFFBEB" stroke-width="1.15" stroke-linecap="round" opacity="0.9"/>` +
      // 4-point star sparkle glint
      `<path d="M72.5 ${(cy - 3.6).toFixed(1)} L73.4 ${(cy - 1.3).toFixed(1)} L75.7 ${(cy - 0.4).toFixed(1)} L73.4 ${(cy + 0.5).toFixed(1)} L72.5 ${(cy + 2.8).toFixed(1)} L71.6 ${(cy + 0.5).toFixed(1)} L69.3 ${(cy - 0.4).toFixed(1)} L71.6 ${(cy - 1.3).toFixed(1)} Z" fill="#FFFBEB"/>` +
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

  // Z-order: scarf -> tie -> bowtie -> badge
  if (set.has("scarf")) {
    out +=
      `<g class="acc-scarf">` +
      // Soft drop shadow beneath wrap
      `<path d="M2 81.5 Q50 88.5 98 81.5 L98 94.5 Q50 100.5 2 94.5 Z" fill="${deep}" opacity="0.22"/>` +
      // Cozy wrapped neck band
      `<path d="M1 78.5 Q50 85.5 99 78.5 L99 91.5 Q50 97.5 1 91.5 Z" fill="${main}"/>` +
      // Soft top fold highlight
      `<path d="M4 80.5 Q50 87 96 80.5" fill="none" stroke="#FFFFFF" stroke-width="1.3" opacity="0.26"/>` +
      // Woven knit stripe along wrap
      `<path d="M3 85.2 Q50 91.8 97 85.2" fill="none" stroke="${trim}" stroke-width="2.8" opacity="0.88"/>` +
      `<path d="M3 88.6 Q50 95 97 88.6" fill="none" stroke="${deep}" stroke-width="1.1" opacity="0.25"/>` +
      // Hanging tail drop shadow
      `<path d="M60.2 84.5 L59 101 L63.5 101 L64.2 84.5 Z" fill="${deep}" opacity="0.26"/>` +
      // Overlapping hanging scarf tail
      `<path d="M61.5 83.2 Q70 84.5 77.5 82.8 L80 100.5 L75.8 98.2 L73.2 100.8 L70.2 98.2 L67.2 100.8 L64.5 98.2 L60.8 100.5 Z" fill="${main}"/>` +
      // Tail knit stripe + fold crease
      `<path d="M61.8 91.2 L78.8 91.2" stroke="${trim}" stroke-width="2.6" opacity="0.88"/>` +
      `<path d="M61.5 94.8 L79.2 94.8" stroke="${trim}" stroke-width="1.2" opacity="0.55"/>` +
      `<path d="M69.5 84 L70.5 97.5" stroke="#FFFFFF" stroke-width="1" opacity="0.16"/>` +
      `</g>`;
  }

  if (set.has("tie")) {
    out +=
      `<g class="acc-tie">` +
      // Crisp V-shaped collar flaps with subtle shadow
      `<polygon points="34,76.5 50,85.5 40.5,90.5" fill="${deep}" opacity="0.16"/>` +
      `<polygon points="66,76.5 50,85.5 59.5,90.5" fill="${deep}" opacity="0.16"/>` +
      `<polygon points="35,75.5 50,84.2 41,89" fill="${light}" opacity="0.96"/>` +
      `<polygon points="65,75.5 50,84.2 59,89" fill="${light}" opacity="0.96"/>` +
      // Tie shadow
      `<polygon points="46.2,84.5 53.8,84.5 59.2,100 41.8,100" fill="${deep}" opacity="0.2"/>` +
      // Tapered silk blade
      `<polygon points="46.6,83.5 53.4,83.5 58,100 42,100" fill="${main}"/>` +
      // Diagonal silk stripe creases & sheen
      `<line x1="47.2" y1="87.5" x2="54.2" y2="90.8" stroke="${trim}" stroke-width="1.9" stroke-linecap="round" opacity="0.72"/>` +
      `<line x1="45.2" y1="93.2" x2="55.8" y2="98" stroke="${trim}" stroke-width="1.9" stroke-linecap="round" opacity="0.72"/>` +
      `<polygon points="46.6,83.5 49.4,83.5 46.8,100 42,100" fill="#FFFFFF" opacity="0.12"/>` +
      // Sculpted Windsor knot
      `<path d="M44.6 76.8 Q50 75.5 55.4 76.8 L53.4 84.4 Q50 85.4 46.6 84.4 Z" fill="${main}" stroke="${deep}" stroke-width="0.6" opacity="0.98"/>` +
      `<path d="M46.5 78.2 Q50 77.4 53.5 78.2" fill="none" stroke="#FFFFFF" stroke-width="1.1" stroke-linecap="round" opacity="0.28"/>` +
      `</g>`;
  }

  if (set.has("bowtie")) {
    out +=
      `<g class="acc-bowtie">` +
      // Subtle contact shadow
      `<ellipse cx="50" cy="87.2" rx="19" ry="5.2" fill="${deep}" opacity="0.18"/>` +
      // Left & right pleated wings
      `<path d="M48 84 L31 75.8 Q27.5 84 31 92.2 Z" fill="${main}"/>` +
      `<path d="M52 84 L69 75.8 Q72.5 84 69 92.2 Z" fill="${main}"/>` +
      // Top wing bevel highlights
      `<path d="M46.5 83 L32.2 77.2 Q30.8 80.5 31.2 83.2 Z" fill="#FFFFFF" opacity="0.16"/>` +
      `<path d="M53.5 83 L67.8 77.2 Q69.2 80.5 68.8 83.2 Z" fill="#FFFFFF" opacity="0.16"/>` +
      // Pleat fold shading
      `<line x1="44.5" y1="83.4" x2="35" y2="80.8" stroke="${deep}" stroke-width="1.3" stroke-linecap="round" opacity="0.35"/>` +
      `<line x1="44.5" y1="84.8" x2="35" y2="87.4" stroke="${deep}" stroke-width="1.3" stroke-linecap="round" opacity="0.35"/>` +
      `<line x1="55.5" y1="83.4" x2="65" y2="80.8" stroke="${deep}" stroke-width="1.3" stroke-linecap="round" opacity="0.35"/>` +
      `<line x1="55.5" y1="84.8" x2="65" y2="87.4" stroke="${deep}" stroke-width="1.3" stroke-linecap="round" opacity="0.35"/>` +
      // Central wrapped knot
      `<rect x="45.6" y="79" width="8.8" height="10" rx="3.2" fill="${accent}" stroke="${light}" stroke-width="1.1"/>` +
      `<line x1="48.5" y1="80.6" x2="48.5" y2="87.4" stroke="#FFFFFF" stroke-width="1.1" stroke-linecap="round" opacity="0.35"/>` +
      `</g>`;
  }

  if (set.has("badge")) {
    out +=
      `<g class="acc-badge" transform="translate(26.5 82)">` +
      // Drop shadow
      `<path d="M0.6 -6.6 L6.8 -4.2 L6.2 2.6 Q4 6.8 0.6 8.4 Q-2.8 6.8 -5 2.6 L-5.6 -4.2 Z" fill="${deep}" opacity="0.22"/>` +
      // Metallic gold shield frame
      `<path d="M0 -7.2 L6.4 -4.8 L5.8 2.2 Q3.6 6.4 0 8 Q-3.6 6.4 -5.8 2.2 L-6.4 -4.8 Z" fill="#F5C451" stroke="#B45309" stroke-width="0.9" stroke-linejoin="round"/>` +
      // Enamel inner shield
      `<path d="M0 -5.4 L4.7 -3.6 L4.2 1.7 Q2.6 4.8 0 6.1 Q-2.6 4.8 -4.2 1.7 L-4.7 -3.6 Z" fill="${accent}"/>` +
      // Crisp 4-point star emblem
      `<path d="M0 -3.2 L1 -0.8 L3.4 0.1 L1 1 L0 3.4 L-1 1 L-3.4 0.1 L-1 -0.8 Z" fill="#FFFFFF"/>` +
      // Diagonal enamel gloss
      `<path d="M-4.2 -3.4 L0.8 -5 L-3.6 0.6 Z" fill="#FFFFFF" opacity="0.26"/>` +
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
  const light = palette.dark ? "#FFF7D6" : "#FFFFFF";

  let out = "";

  // Render headwear first, then headphones arching cleanly over/around
  if (set.has("beanie")) {
    out +=
      `<g class="acc-beanie">` +
      // Contact shadow under cuff
      `<path d="M23 23.8 Q50 27 77 23.8" fill="none" stroke="${deep}" stroke-width="2.6" stroke-linecap="round" opacity="0.22"/>` +
      // Fluffy top pom-pom
      `<circle cx="50" cy="5.8" r="4.8" fill="${trim}"/>` +
      `<path d="M47.2 3.8 A3.2 3.2 0 0 1 52.2 3.4" fill="none" stroke="#FFFFFF" stroke-width="1.3" stroke-linecap="round" opacity="0.65"/>` +
      // Curved knit dome
      `<path d="M24.5 20.5 C24.5 6.5 75.5 6.5 75.5 20.5 Z" fill="${main}"/>` +
      // Subtle vertical knit texture curves
      `<path d="M37 19.5 Q39 11.5 45 9.2" fill="none" stroke="#FFFFFF" stroke-width="1.1" stroke-linecap="round" opacity="0.16"/>` +
      `<path d="M50 19.5 L50 8.8" fill="none" stroke="#FFFFFF" stroke-width="1.1" stroke-linecap="round" opacity="0.14"/>` +
      `<path d="M63 19.5 Q61 11.5 55 9.2" fill="none" stroke="#FFFFFF" stroke-width="1.1" stroke-linecap="round" opacity="0.16"/>` +
      // Top-left specular highlight arc
      `<path d="M31 15.5 Q37 9.5 46 9.5" fill="none" stroke="#FFFFFF" stroke-width="1.6" stroke-linecap="round" opacity="0.28"/>` +
      // Ribbed folded cuff
      `<rect x="21.5" y="15.8" width="57" height="8.8" rx="4.4" fill="${trim}"/>` +
      `<path d="M25 17.2 L75 17.2" stroke="#FFFFFF" stroke-width="1" stroke-linecap="round" opacity="0.4"/>` +
      `<line x1="29.5" y1="17.2" x2="29.5" y2="23.2" stroke="${main}" stroke-width="1.4" stroke-linecap="round" opacity="0.38"/>` +
      `<line x1="37.5" y1="17.2" x2="37.5" y2="23.2" stroke="${main}" stroke-width="1.4" stroke-linecap="round" opacity="0.38"/>` +
      `<line x1="45.5" y1="17.2" x2="45.5" y2="23.2" stroke="${main}" stroke-width="1.4" stroke-linecap="round" opacity="0.38"/>` +
      `<line x1="53.5" y1="17.2" x2="53.5" y2="23.2" stroke="${main}" stroke-width="1.4" stroke-linecap="round" opacity="0.38"/>` +
      `<line x1="69.5" y1="17.2" x2="69.5" y2="23.2" stroke="${main}" stroke-width="1.4" stroke-linecap="round" opacity="0.38"/>` +
      // Woven brand label tab on cuff
      `<rect x="59" y="17.6" width="6.8" height="5.2" rx="1.2" fill="${accent}"/>` +
      `<line x1="60.8" y1="20.2" x2="64" y2="20.2" stroke="#FFFFFF" stroke-width="1.1" stroke-linecap="round" opacity="0.85"/>` +
      `</g>`;
  }

  if (set.has("cap")) {
    out +=
      `<g class="acc-cap">` +
      // Visor underside shadow
      `<path d="M44 21.2 Q73 18.2 89.5 23.2 Q74 26.8 43.5 23.8 Z" fill="${deep}" opacity="0.32"/>` +
      // Top squatchee button
      `<circle cx="48" cy="7.8" r="2.6" fill="${trim}"/>` +
      `<circle cx="47.2" cy="7.1" r="0.85" fill="#FFFFFF" opacity="0.7"/>` +
      // Structured 6-panel crown
      `<path d="M22.5 22.2 C22.5 7.5 73.5 7.5 73.5 22.2 Z" fill="${main}"/>` +
      // Panel seam arcs
      `<path d="M48 8.8 Q41 14.5 40 21.4" fill="none" stroke="#FFFFFF" stroke-width="1.1" opacity="0.22"/>` +
      `<path d="M48 8.8 Q56 14.5 58 21.4" fill="none" stroke="#FFFFFF" stroke-width="1.1" opacity="0.22"/>` +
      `<path d="M30 15.5 Q37 10 45 9.8" fill="none" stroke="#FFFFFF" stroke-width="1.5" stroke-linecap="round" opacity="0.24"/>` +
      // Curved visor
      `<path d="M42.5 17.6 Q72 14.6 90 21.4 Q74 24.6 42 22.6 Z" fill="${trim}"/>` +
      // Visor curved top stitch + rim highlight
      `<path d="M46.5 19.3 Q70 17.2 84.8 21.1" fill="none" stroke="${light}" stroke-width="1.1" stroke-dasharray="2.4 1.6" stroke-linecap="round" opacity="0.65"/>` +
      `<path d="M23.5 21.2 Q48 19.4 72 21.2" fill="none" stroke="${light}" stroke-width="1.2" opacity="0.35"/>` +
      `</g>`;
  }

  if (set.has("beret")) {
    out +=
      `<g class="acc-beret" transform="rotate(-8 50 18)">` +
      // Soft inner rim shadow
      `<ellipse cx="50" cy="21.5" rx="26.5" ry="3.4" fill="${deep}" opacity="0.26"/>` +
      // Sculpted top stem
      `<path d="M49 9.5 Q50.5 5 52.6 3.5" fill="none" stroke="${main}" stroke-width="2.8" stroke-linecap="round"/>` +
      // Plump pleated silhouette
      `<path d="M18.5 19.8 C19 6.8 45 5.6 64 8.6 C78.5 11 83.2 16 80 20.4 C68 24.6 31.5 24.6 18.5 19.8 Z" fill="${main}"/>` +
      // Soft pleat shadow & velvet sheen
      `<path d="M24 18.8 Q49 22.2 76.5 19.4" fill="none" stroke="${deep}" stroke-width="2.2" stroke-linecap="round" opacity="0.24"/>` +
      `<path d="M28 12.6 Q46 8.2 66.5 11.2" fill="none" stroke="#FFFFFF" stroke-width="1.8" stroke-linecap="round" opacity="0.26"/>` +
      // Crisp contrast band rim
      `<path d="M26 21 Q50 23.8 74 20.4" fill="none" stroke="${trim}" stroke-width="2.5" stroke-linecap="round"/>` +
      `</g>`;
  }

  if (set.has("tophat")) {
    out +=
      `<g class="acc-tophat">` +
      // Brim underside shadow
      `<ellipse cx="50" cy="22.8" rx="31.5" ry="4" fill="${deep}" opacity="0.28"/>` +
      // Tapered cylinder crown
      `<path d="M33.2 4.2 Q50 1.8 66.8 4.2 L69.2 20.5 L30.8 20.5 Z" fill="${main}"/>` +
      // Vertical silk sheen on left side
      `<path d="M37 5.2 L42.5 4.8 L41.5 19 L36 19 Z" fill="#FFFFFF" opacity="0.16"/>` +
      // Satin contrast ribbon band
      `<path d="M31.4 14.5 Q50 16.8 68.6 14.5 L69.2 19.2 Q50 21.4 30.8 19.2 Z" fill="${accent}"/>` +
      `<path d="M37 15.2 L42 15.6 L41.8 19.6 L36.8 19.2 Z" fill="#FFFFFF" opacity="0.22"/>` +
      // Curved brim
      `<path d="M18.2 19.8 Q50 24.8 81.8 19.8 Q82.8 22.8 79.2 23.6 Q50 27.2 20.8 23.6 Q17.2 22.8 18.2 19.8 Z" fill="${main}"/>` +
      // Crisp brim top highlight
      `<path d="M22.5 20.8 Q50 24.4 77.5 20.8" fill="none" stroke="#FFFFFF" stroke-width="1.2" stroke-linecap="round" opacity="0.32"/>` +
      `</g>`;
  }

  if (set.has("crown")) {
    out +=
      `<g class="acc-crown">` +
      // Base contact shadow
      `<ellipse cx="50" cy="23.4" rx="23.5" ry="2.4" fill="${deep}" opacity="0.22"/>` +
      // Back inner points for 3D depth
      `<polygon points="32,21.5 36.2,10.5 44,16 56,16 63.8,10.5 68,21.5" fill="#B45309"/>` +
      // 5-point royal crown body
      `<polygon points="26.5,22.5 22.8,8.8 37.5,15.2 50,4.6 62.5,15.2 77.2,8.8 73.5,22.5" fill="#F5C451" stroke="#B45309" stroke-width="1.1" stroke-linejoin="round"/>` +
      // Left golden bevel highlight
      `<polygon points="28.2,20.5 25.2,11.6 37.5,16.8 50,7 50,20.5" fill="#FDE68A" opacity="0.46"/>` +
      // Base band + upper gold rim highlight
      `<rect x="26" y="19" width="48" height="4.4" rx="2" fill="#D97706"/>` +
      `<line x1="28.5" y1="20" x2="71.5" y2="20" stroke="#FEF08A" stroke-width="1" stroke-linecap="round" opacity="0.72"/>` +
      // Tip pearls with specular dots
      `<circle cx="22.8" cy="8.2" r="2.3" fill="#FDE047" stroke="#B45309" stroke-width="0.7"/>` +
      `<circle cx="50" cy="4" r="2.6" fill="#FDE047" stroke="#B45309" stroke-width="0.7"/>` +
      `<circle cx="77.2" cy="8.2" r="2.3" fill="#FDE047" stroke="#B45309" stroke-width="0.7"/>` +
      `<circle cx="49.2" cy="3.2" r="0.85" fill="#FFFFFF" opacity="0.9"/>` +
      // Faceted jewel accents on base band
      `<polygon points="50,19.4 52.2,21.2 50,23 47.8,21.2" fill="#EF4444"/>` +
      `<circle cx="49.5" cy="20.7" r="0.6" fill="#FFFFFF" opacity="0.85"/>` +
      `<circle cx="37.5" cy="21.2" r="1.4" fill="#38BDF8"/>` +
      `<circle cx="62.5" cy="21.2" r="1.4" fill="#34D399"/>` +
      `</g>`;
  }

  if (set.has("headphones")) {
    out +=
      `<g class="acc-headphones">` +
      // Padded arching headband
      `<path d="M9.5 52 C9.5 5.5 90.5 5.5 90.5 52" fill="none" stroke="${main}" stroke-width="5.8" stroke-linecap="round"/>` +
      `<path d="M25 14.5 C38 6.8 62 6.8 75 14.5" fill="none" stroke="${trim}" stroke-width="3.2" stroke-linecap="round"/>` +
      `<path d="M31 11.4 C42 7.4 58 7.4 69 11.4" fill="none" stroke="#FFFFFF" stroke-width="1.2" stroke-linecap="round" opacity="0.45"/>` +
      // Left earcup assembly (outer shell + metallic plate + soft cushion)
      `<rect x="1.5" y="38.5" width="11.5" height="25.5" rx="5.6" fill="${main}"/>` +
      `<rect x="9.8" y="41.2" width="4.4" height="20" rx="2.2" fill="${trim}"/>` +
      `<rect x="3.2" y="43.2" width="5.2" height="16" rx="2.6" fill="${accent}"/>` +
      `<line x1="4.8" y1="45.8" x2="4.8" y2="56.6" stroke="#FFFFFF" stroke-width="1.2" stroke-linecap="round" opacity="0.5"/>` +
      // Right earcup assembly
      `<rect x="87" y="38.5" width="11.5" height="25.5" rx="5.6" fill="${main}"/>` +
      `<rect x="85.8" y="41.2" width="4.4" height="20" rx="2.2" fill="${trim}"/>` +
      `<rect x="91.6" y="43.2" width="5.2" height="16" rx="2.6" fill="${accent}"/>` +
      `<line x1="95.2" y1="45.8" x2="95.2" y2="56.6" stroke="#FFFFFF" stroke-width="1.2" stroke-linecap="round" opacity="0.5"/>` +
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

  // Z-order inside face: blush -> bandaid -> star -> glasses -> shades -> monocle
  if (set.has("blush")) {
    out +=
      `<g class="acc-blush">` +
      // Outer soft dual-layer cheek glow
      `<ellipse cx="20.5" cy="61.5" rx="9.2" ry="5.1" fill="#FF7B9C" opacity="0.26"/>` +
      `<ellipse cx="79.5" cy="61.5" rx="9.2" ry="5.1" fill="#FF7B9C" opacity="0.26"/>` +
      `<ellipse cx="20.5" cy="61.5" rx="6.2" ry="3.3" fill="#FF5C8A" opacity="0.44"/>` +
      `<ellipse cx="79.5" cy="61.5" rx="6.2" ry="3.3" fill="#FF5C8A" opacity="0.44"/>` +
      // Cute subtle diagonal shimmer/hash strokes
      `<line x1="17.2" y1="62.8" x2="19.2" y2="59.8" stroke="#FF4D7D" stroke-width="1.15" stroke-linecap="round" opacity="0.5"/>` +
      `<line x1="20.4" y1="63.1" x2="22.4" y2="60.1" stroke="#FF4D7D" stroke-width="1.15" stroke-linecap="round" opacity="0.5"/>` +
      `<line x1="77.6" y1="63.1" x2="79.6" y2="60.1" stroke="#FF4D7D" stroke-width="1.15" stroke-linecap="round" opacity="0.5"/>` +
      `<line x1="80.8" y1="62.8" x2="82.8" y2="59.8" stroke="#FF4D7D" stroke-width="1.15" stroke-linecap="round" opacity="0.5"/>` +
      `</g>`;
  }

  if (set.has("bandaid")) {
    out +=
      `<g class="acc-bandaid" transform="translate(76.5 62.5) rotate(-18)">` +
      `<rect x="-9.5" y="-3.2" width="19" height="7.6" rx="3.8" fill="${deep}" opacity="0.16"/>` +
      `<rect x="-9.5" y="-3.8" width="19" height="7.6" rx="3.8" fill="#F4C9A0" stroke="#D49B6A" stroke-width="0.85"/>` +
      `<rect x="-3.6" y="-2.9" width="7.2" height="5.8" rx="1.2" fill="#FFF7EE" stroke="#E2B58A" stroke-width="0.6"/>` +
      `<circle cx="-6.8" cy="-1.2" r="0.65" fill="#B87D4B" opacity="0.75"/>` +
      `<circle cx="-5.4" cy="1.2" r="0.65" fill="#B87D4B" opacity="0.75"/>` +
      `<circle cx="5.4" cy="-1.2" r="0.65" fill="#B87D4B" opacity="0.75"/>` +
      `<circle cx="6.8" cy="1.2" r="0.65" fill="#B87D4B" opacity="0.75"/>` +
      `</g>`;
  }

  if (set.has("star")) {
    out +=
      `<g class="acc-star" transform="translate(21.5 61.5) rotate(-12)">` +
      // Glossy white die-cut sticker backing + shadow
      `<path d="M0 -7.2 L2.1 -2.3 L7.4 -1.8 L3.4 1.7 L4.6 6.9 L0 4.1 L-4.6 6.9 L-3.4 1.7 L-7.4 -1.8 L-2.1 -2.3 Z" fill="${deep}" opacity="0.14" transform="translate(0.4 0.8)"/>` +
      `<path d="M0 -7.2 L2.1 -2.3 L7.4 -1.8 L3.4 1.7 L4.6 6.9 L0 4.1 L-4.6 6.9 L-3.4 1.7 L-7.4 -1.8 L-2.1 -2.3 Z" fill="#FACC15" stroke="#FFFFFF" stroke-width="2.1" stroke-linejoin="round"/>` +
      `<path d="M0 -7.2 L2.1 -2.3 L7.4 -1.8 L3.4 1.7 L4.6 6.9 L0 4.1 L-4.6 6.9 L-3.4 1.7 L-7.4 -1.8 L-2.1 -2.3 Z" fill="#FACC15"/>` +
      // Glossy inner highlight
      `<path d="M0 -5.2 L1.3 -2.2 L-1.5 -1.4 L-4.2 -1.2 L-1.8 -2.1 Z" fill="#FEF9C3" opacity="0.88"/>` +
      `<circle cx="-1.8" cy="-1.4" r="0.9" fill="#FFFFFF" opacity="0.9"/>` +
      `</g>`;
  }

  if (set.has("glasses")) {
    out +=
      `<g class="acc-glasses">` +
      // Subtle lens tint
      `<circle cx="34" cy="48" r="13.8" fill="#FFFFFF" opacity="0.14"/>` +
      `<circle cx="66" cy="48" r="13.8" fill="#FFFFFF" opacity="0.14"/>` +
      // Crisp diagonal lens specular reflection
      `<line x1="25.5" y1="43.5" x2="31.5" y2="37.5" stroke="#FFFFFF" stroke-width="2.1" stroke-linecap="round" opacity="0.52"/>` +
      `<line x1="29.5" y1="45.2" x2="33.2" y2="41.5" stroke="#FFFFFF" stroke-width="1.2" stroke-linecap="round" opacity="0.34"/>` +
      `<line x1="57.5" y1="43.5" x2="63.5" y2="37.5" stroke="#FFFFFF" stroke-width="2.1" stroke-linecap="round" opacity="0.52"/>` +
      `<line x1="61.5" y1="45.2" x2="65.2" y2="41.5" stroke="#FFFFFF" stroke-width="1.2" stroke-linecap="round" opacity="0.34"/>` +
      // Dual-frame rims + arched bridge + temple hints
      `<g fill="none" stroke="${stroke}" stroke-width="3.0" stroke-linecap="round">` +
      `<circle cx="34" cy="48" r="14.2"/>` +
      `<circle cx="66" cy="48" r="14.2"/>` +
      `<path d="M48.2 47.2 Q50 44.6 51.8 47.2"/>` +
      `<line x1="19.8" y1="46.5" x2="14.5" y2="45.2" stroke-width="2.6"/>` +
      `<line x1="80.2" y1="46.5" x2="85.5" y2="45.2" stroke-width="2.6"/>` +
      `</g>` +
      `<circle cx="20.4" cy="46.5" r="1.2" fill="${palette.eyeBg}" opacity="0.85"/>` +
      `<circle cx="79.6" cy="46.5" r="1.2" fill="${palette.eyeBg}" opacity="0.85"/>` +
      `</g>`;
  }

  if (set.has("shades")) {
    const lensFill = palette.dark ? "#0B0D12" : palette.ink;
    const frameStroke = palette.dark ? "#F5C451" : palette.ink;
    out +=
      `<g class="acc-shades">` +
      // Sculpted wayfarer/aviator dark tinted lenses
      `<path d="M16.5 40.5 Q17 37.5 21 37.5 L44.5 37.5 Q47.5 37.5 47.2 41 L45.6 53.2 Q44.6 58.2 38.5 58.2 L24 58.2 Q18.5 58.2 17.6 52.8 Z" fill="${lensFill}" stroke="${frameStroke}" stroke-width="2.2" stroke-linejoin="round"/>` +
      `<path d="M52.8 41 Q52.5 37.5 55.5 37.5 L79 37.5 Q83 37.5 83.5 40.5 L82.4 52.8 Q81.5 58.2 76 58.2 L61.5 58.2 Q55.4 58.2 54.4 53.2 Z" fill="${lensFill}" stroke="${frameStroke}" stroke-width="2.2" stroke-linejoin="round"/>` +
      // Metallic brow bar & sculpted bridge
      `<path d="M46.4 40.8 Q50 38.8 53.6 40.8" fill="none" stroke="${frameStroke}" stroke-width="3.0" stroke-linecap="round"/>` +
      `<path d="M47 41.2 Q50 39.6 53 41.2" fill="none" stroke="#FFFFFF" stroke-width="0.9" stroke-linecap="round" opacity="0.55"/>` +
      // Twin diagonal glare streaks per lens
      `<line x1="22" y1="53.5" x2="31.5" y2="41.2" stroke="#FFFFFF" stroke-width="2.6" stroke-linecap="round" opacity="0.38"/>` +
      `<line x1="28.5" y1="53.8" x2="35.5" y2="44.8" stroke="#FFFFFF" stroke-width="1.3" stroke-linecap="round" opacity="0.22"/>` +
      `<line x1="58" y1="53.5" x2="67.5" y2="41.2" stroke="#FFFFFF" stroke-width="2.6" stroke-linecap="round" opacity="0.38"/>` +
      `<line x1="64.5" y1="53.8" x2="71.5" y2="44.8" stroke="#FFFFFF" stroke-width="1.3" stroke-linecap="round" opacity="0.22"/>` +
      // Metallic corner hinge studs
      `<rect x="18.8" y="40" width="2.4" height="1.3" rx="0.6" fill="#E2E8F0" opacity="0.85"/>` +
      `<rect x="78.8" y="40" width="2.4" height="1.3" rx="0.6" fill="#E2E8F0" opacity="0.85"/>` +
      `</g>`;
  }

  if (set.has("monocle")) {
    out +=
      `<g class="acc-monocle">` +
      // Delicate curved gold chain draping down right cheek
      `<path d="M80.8 49.5 Q86.8 63 81.2 79.5" fill="none" stroke="${metal}" stroke-width="1.6" stroke-dasharray="2.1 1.7" stroke-linecap="round"/>` +
      `<circle cx="80.6" cy="49.2" r="1.8" fill="none" stroke="${metal}" stroke-width="1.3"/>` +
      // Subtle glass tint + specular highlight on right eye
      `<circle cx="66" cy="48" r="14.2" fill="#E0F2FE" opacity="0.2"/>` +
      `<path d="M56.8 42.8 A11 11 0 0 1 67.2 37.2" fill="none" stroke="#FFFFFF" stroke-width="2" stroke-linecap="round" opacity="0.62"/>` +
      // Ornate gold rim
      `<circle cx="66" cy="48" r="14.4" fill="none" stroke="${metal}" stroke-width="3.0"/>` +
      `<circle cx="66" cy="48" r="14.4" fill="none" stroke="#FEF08A" stroke-width="1.0" opacity="0.72"/>` +
      `</g>`;
  }

  return out;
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
  const accessories = resolveAccessoriesFromOptions(opts, parsed.accessories);
  const palette = parsed.palette;
  const state = normalizeBotState(opts.state);
  const size = opts.size ?? 32;

  const accKey = accessories.join("+");
  const cacheKey = `${shape}|${pattern}|${palette.id}|${accKey}|${state}|${size}|${opts.id ?? ""}`;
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
  const bodyTransform = getBodyTransformForAccessory(accessories);
  const auraSvg = renderLivingAuraSvg(palette, accessories);
  const neckSvg = renderLivingNeckSvg(palette, accessories);
  const hatSvg = renderLivingHatSvg(palette, accessories);
  const bodyOpen = bodyTransform ? `<g class="body-scale-g" transform="${bodyTransform}">` : `<g class="body-scale-g">`;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100" shape-rendering="geometricPrecision" style="display:block;overflow:visible;">` +
    `<defs><clipPath id="${clipId}"><path class="morph-clip-path" d="${d}"/></clipPath></defs>` +
    `<g class="aura-g">${auraSvg}</g>` +
    bodyOpen +
    `<g clip-path="url(#${clipId})">` +
    `<g class="bg-g">${renderLivingBgSvg(pattern, palette)}</g>` +
    `<g class="neck-g">${neckSvg}</g>` +
    `<g class="face-g">${renderLivingFaceSvg(palette, state, accessories)}</g>` +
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
  private auraGroupEl: SVGGElement;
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
  private settled = false;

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
    svg.appendChild(auraG);
    svg.appendChild(bodyScaleG);
    svg.appendChild(hatG);

    this.svgEl = svg;
    this.clipPathEl = pathEl;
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
    this.faceGroupEl.innerHTML = renderLivingFaceSvg(this.palette, state, this.accessories);
    this.eyesGroupEl = this.faceGroupEl.querySelector(".eyes-g");
    this.pupilsGroupEl = this.faceGroupEl.querySelector(".pupils-g");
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
    if (isHatAccessory(this.accessories) || this.accessories.includes("headphones")) {
      const hatBob = isHatAccessory(this.accessories) ? faceY * 0.6 : faceY * 0.3;
      this.hatGroupEl.setAttribute("transform", `translate(0, ${hatBob.toFixed(2)})`);
    } else if (this.hatGroupEl.hasAttribute("transform")) {
      this.hatGroupEl.removeAttribute("transform");
    }
    if (isAuraAccessory(this.accessories)) {
      const auraBob = faceY * 0.45 + Math.sin(t * 2.6 + this.phase) * 0.5;
      this.auraGroupEl.setAttribute("transform", `translate(0, ${auraBob.toFixed(2)})`);
    } else if (this.auraGroupEl.hasAttribute("transform")) {
      this.auraGroupEl.removeAttribute("transform");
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
