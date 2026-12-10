import { z } from "zod";

export const THREE_PACE_SHAPES = [
  "circle",
  "squircle",
  "scallop",
  "hex",
  "clover",
  "arch",
  "cloud",
  "diamond",
] as const;

export type ThreePaceShape = (typeof THREE_PACE_SHAPES)[number];

export const THREE_PACE_SHAPE_LABELS: Record<ThreePaceShape, string> = {
  circle: "纯圆",
  squircle: "超椭圆方",
  scallop: "八瓣柔花",
  hex: "柔六边形",
  clover: "四叶柔枕",
  arch: "建筑拱门",
  cloud: "柔云团",
  diamond: "柔菱形",
};

export const THREE_PACE_SHAPE_VIBES: Record<ThreePaceShape, string> = {
  circle: "温和自然",
  squircle: "冷静理性",
  scallop: "鲜活创意",
  hex: "极客工程",
  clover: "俏皮亲和",
  arch: "稳重秩序",
  cloud: "轻盈舒展",
  diamond: "锐利灵动",
};

export const LIVING_PATTERNS = [
  "wave",
  "horizon",
  "diagonal",
  "arch",
  "orb",
  "quarter",
  "stripes",
  "rings",
  "checker",
  "sunrise",
  "split",
  "dots",
  "ribbon",
  "prism",
] as const;

export type LivingPattern = (typeof LIVING_PATTERNS)[number];

export const LIVING_PATTERN_LABELS: Record<LivingPattern, string> = {
  wave: "波浪",
  horizon: "地平线",
  diagonal: "对角线",
  arch: "拱门",
  orb: "光球",
  quarter: "四象限",
  stripes: "斜条纹",
  rings: "同心光环",
  checker: "柔和棋盘",
  sunrise: "日出半轮",
  split: "双色对分",
  dots: "波点气泡",
  ribbon: "丝带",
  prism: "几何折面",
};

export const LIVING_ACCESSORIES = [
  "none",
  // headwear (merged headwear + aura)
  "beanie",
  "beret",
  "tophat",
  "crown",
  "headphones",
  "antenna",
  "halo",
  // face
  "glasses",
  "shades",
  "monocle",
  "blush",
  "star",
  "bandaid",
  // neckwear
  "scarf",
  "tie",
  "bowtie",
  "badge",
] as const;

export type LivingAccessory = (typeof LIVING_ACCESSORIES)[number];
export type WearableLivingAccessory = Exclude<LivingAccessory, "none">;

export type AccessoryCategory = "headwear" | "face" | "neckwear";

export interface AccessoryCategoryMeta {
  id: AccessoryCategory;
  label: string;
  items: readonly WearableLivingAccessory[];
}

export const ACCESSORY_CATEGORIES: readonly AccessoryCategoryMeta[] = [
  {
    id: "headwear",
    label: "头饰",
    items: ["beanie", "beret", "tophat", "crown", "headphones", "antenna", "halo"],
  },
  {
    id: "face",
    label: "眼部与面部",
    items: ["glasses", "shades", "monocle", "blush", "star", "bandaid"],
  },
  {
    id: "neckwear",
    label: "领部",
    items: ["scarf", "tie", "bowtie", "badge"],
  },
] as const;

export const LIVING_ACCESSORY_LABELS: Record<LivingAccessory, string> = {
  none: "无",
  beanie: "针织帽",
  beret: "贝雷帽",
  tophat: "礼帽",
  crown: "皇冠",
  headphones: "头戴耳机",
  antenna: "信号天线",
  halo: "光环",
  glasses: "圆框眼镜",
  shades: "墨镜",
  monocle: "单片镜",
  blush: "腮红",
  star: "星形贴纸",
  bandaid: "创可贴",
  scarf: "围巾",
  tie: "领带",
  bowtie: "领结",
  badge: "胸针徽章",
};

const ACCESSORY_CATEGORY_MAP = new Map<LivingAccessory, AccessoryCategory>(
  ACCESSORY_CATEGORIES.flatMap((cat) => cat.items.map((item) => [item, cat.id] as const)),
);

export function getAccessoryCategory(accessory: LivingAccessory): AccessoryCategory | null {
  return ACCESSORY_CATEGORY_MAP.get(accessory) ?? null;
}

export interface LivingPalette {
  id: LivingPaletteId;
  label: string;
  c1: string;
  c2: string;
  c3: string;
  ink: string;
  eyeBg: string;
  dark?: boolean;
}

export const LIVING_PALETTE_IDS = [
  "blue",
  "black",
  "red",
  "cyan",
  "violet",
  "orange",
  "green",
  "magenta",
  "yellow",
  "indigo",
  "brown",
  "gray",
  "matcha",
  "sakura",
  "klein",
  "cyber",
  "mint",
  "lava",
  "lavender",
  "celadon",
  "apricot",
  "burgundy",
  "lemon",
  "aurora",
] as const;

export type LivingPaletteId = (typeof LIVING_PALETTE_IDS)[number];

export const LIVING_PALETTES: Record<LivingPaletteId, LivingPalette> = {
  blue: {
    id: "blue",
    label: "冰蓝波浪",
    c1: "#2563EB",
    c2: "#93C5FD",
    c3: "#DBEAFE",
    ink: "#0F172A",
    eyeBg: "#FFFFFF",
  },
  black: {
    id: "black",
    label: "暗夜鎏金",
    c1: "#181A20",
    c2: "#2E323D",
    c3: "#F5C451",
    ink: "#181A20",
    eyeBg: "#F5C451",
    dark: true,
  },
  red: {
    id: "red",
    label: "珊瑚暖阳",
    c1: "#E0483E",
    c2: "#F5B841",
    c3: "#FAF3E6",
    ink: "#18100E",
    eyeBg: "#FFFFFF",
  },
  cyan: {
    id: "cyan",
    label: "青碧柠檬",
    c1: "#189A8D",
    c2: "#7EE2D4",
    c3: "#F5E663",
    ink: "#0C2422",
    eyeBg: "#FFFFFF",
  },
  violet: {
    id: "violet",
    label: "星云薄荷",
    c1: "#7C5CFF",
    c2: "#C7B8FF",
    c3: "#9EF0E0",
    ink: "#1A1136",
    eyeBg: "#FFFFFF",
  },
  orange: {
    id: "orange",
    label: "陶土暖橘",
    c1: "#DF6D3B",
    c2: "#F5C199",
    c3: "#F7EFE4",
    ink: "#29150B",
    eyeBg: "#FFFFFF",
  },
  green: {
    id: "green",
    label: "森系青柠",
    c1: "#1F9D55",
    c2: "#86EFAC",
    c3: "#FEF08A",
    ink: "#0C2617",
    eyeBg: "#FFFFFF",
  },
  magenta: {
    id: "magenta",
    label: "莓果奶油",
    c1: "#DB2777",
    c2: "#F9A8D4",
    c3: "#FDF2F8",
    ink: "#2B0C1A",
    eyeBg: "#FFFFFF",
  },
  yellow: {
    id: "yellow",
    label: "琥珀日光",
    c1: "#D97706",
    c2: "#FCD34D",
    c3: "#FEF9C3",
    ink: "#2B1805",
    eyeBg: "#FFFFFF",
  },
  indigo: {
    id: "indigo",
    label: "深靛晴空",
    c1: "#4338CA",
    c2: "#A5B4FC",
    c3: "#E0E7FF",
    ink: "#121038",
    eyeBg: "#FFFFFF",
  },
  brown: {
    id: "brown",
    label: "拿铁焦糖",
    c1: "#92400E",
    c2: "#FDBA74",
    c3: "#FFF7ED",
    ink: "#291407",
    eyeBg: "#FFFFFF",
  },
  gray: {
    id: "gray",
    label: "冷雾银灰",
    c1: "#475569",
    c2: "#CBD5E1",
    c3: "#F1F5F9",
    ink: "#0F172A",
    eyeBg: "#FFFFFF",
  },
  matcha: {
    id: "matcha",
    label: "抹茶奶油",
    c1: "#4D7C52",
    c2: "#A7C99B",
    c3: "#F3F6E7",
    ink: "#152917",
    eyeBg: "#FFFFFF",
  },
  sakura: {
    id: "sakura",
    label: "樱花粉雾",
    c1: "#E8799B",
    c2: "#FBCFE8",
    c3: "#FFF5F8",
    ink: "#3B1020",
    eyeBg: "#FFFFFF",
  },
  klein: {
    id: "klein",
    label: "克莱因蓝",
    c1: "#002FA7",
    c2: "#4F7DF3",
    c3: "#DCE6FF",
    ink: "#07143D",
    eyeBg: "#FFFFFF",
    dark: true,
  },
  cyber: {
    id: "cyber",
    label: "黑金赛博",
    c1: "#111318",
    c2: "#272B36",
    c3: "#38BDF8",
    ink: "#111318",
    eyeBg: "#38BDF8",
    dark: true,
  },
  mint: {
    id: "mint",
    label: "薄荷苏打",
    c1: "#0D9488",
    c2: "#5EEAD4",
    c3: "#ECFEFF",
    ink: "#092B28",
    eyeBg: "#FFFFFF",
  },
  lava: {
    id: "lava",
    label: "日落熔岩",
    c1: "#DC2626",
    c2: "#FB923C",
    c3: "#FEF3C7",
    ink: "#2E0C0C",
    eyeBg: "#FFFFFF",
  },
  lavender: {
    id: "lavender",
    label: "薰衣草奶",
    c1: "#8B5CF6",
    c2: "#DDD6FE",
    c3: "#FAF5FF",
    ink: "#221242",
    eyeBg: "#FFFFFF",
  },
  celadon: {
    id: "celadon",
    label: "松石青瓷",
    c1: "#2A7B76",
    c2: "#99D5CF",
    c3: "#F0FAF9",
    ink: "#0D2B29",
    eyeBg: "#FFFFFF",
  },
  apricot: {
    id: "apricot",
    label: "奶油杏子",
    c1: "#EA580C",
    c2: "#FED7AA",
    c3: "#FFF7ED",
    ink: "#301305",
    eyeBg: "#FFFFFF",
  },
  burgundy: {
    id: "burgundy",
    label: "酒红丝绒",
    c1: "#881337",
    c2: "#FB7185",
    c3: "#FFE4E6",
    ink: "#2E0614",
    eyeBg: "#FFF1F2",
    dark: true,
  },
  lemon: {
    id: "lemon",
    label: "柠檬汽水",
    c1: "#CA8A04",
    c2: "#FDE047",
    c3: "#FEFCE8",
    ink: "#2B1E04",
    eyeBg: "#FFFFFF",
  },
  aurora: {
    id: "aurora",
    label: "极光青紫",
    c1: "#4F46E5",
    c2: "#2DD4BF",
    c3: "#E0F2FE",
    ink: "#15123D",
    eyeBg: "#FFFFFF",
  },
};

export interface LivingAvatarSpec {
  shape: ThreePaceShape;
  pattern: LivingPattern;
  paletteId: LivingPaletteId;
  palette: LivingPalette;
  /** Active layered accessories (empty array means none). */
  accessories: LivingAccessory[];
  /** Primary accessory (first item in `accessories`, or `"none"`), kept for backwards compatibility. */
  accessory: LivingAccessory;
  glasses: boolean;
}

const LIVING_SHAPE_SET = new Set<string>(THREE_PACE_SHAPES);
const LIVING_PATTERN_SET = new Set<string>(LIVING_PATTERNS);
const LIVING_PALETTE_SET = new Set<string>(LIVING_PALETTE_IDS);
const LIVING_ACCESSORY_SET = new Set<string>(LIVING_ACCESSORIES);

function hashLivingSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const LEGACY_COLOR_TO_PALETTE: Record<string, LivingPaletteId> = {
  coral: "red",
  rose: "magenta",
  gold: "yellow",
  lime: "green",
  forest: "green",
  teal: "cyan",
  sky: "blue",
  plum: "magenta",
  tan: "brown",
};

const HEX_TO_PALETTE: Record<string, LivingPaletteId> = {
  "#2563eb": "blue",
  "#1084fe": "blue",
  "#181a20": "black",
  "#181a22": "black",
  "#e0483e": "red",
  "#ff263c": "red",
  "#189a8d": "cyan",
  "#00bca6": "cyan",
  "#7c5cff": "violet",
  "#9159fe": "violet",
  "#df6d3b": "orange",
  "#ff6700": "orange",
  "#1f9d55": "green",
  "#00c972": "green",
  "#db2777": "magenta",
  "#ff309b": "magenta",
  "#d97706": "yellow",
  "#ff9800": "yellow",
  "#4338ca": "indigo",
  "#6170f0": "indigo",
  "#92400e": "brown",
  "#936439": "brown",
  "#475569": "gray",
  "#777777": "gray",
  "#4d7c52": "matcha",
  "#e8799b": "sakura",
  "#002fa7": "klein",
  "#111318": "cyber",
  "#0d9488": "mint",
  "#dc2626": "lava",
  "#8b5cf6": "lavender",
  "#2a7b76": "celadon",
  "#ea580c": "apricot",
  "#881337": "burgundy",
  "#ca8a04": "lemon",
  "#4f46e5": "aurora",
};

function resolvePaletteId(avatarColor?: string | null, seed = "bot-default"): LivingPaletteId {
  const raw = avatarColor?.trim().toLowerCase();
  if (raw) {
    if (LIVING_PALETTE_SET.has(raw)) {
      return raw as LivingPaletteId;
    }
    if (LEGACY_COLOR_TO_PALETTE[raw]) {
      return LEGACY_COLOR_TO_PALETTE[raw]!;
    }
    if (HEX_TO_PALETTE[raw]) {
      return HEX_TO_PALETTE[raw]!;
    }
  }
  const vibrantIds = LIVING_PALETTE_IDS.filter((id) => id !== "gray");
  return vibrantIds[hashLivingSeed(`${seed}#palette`) % vibrantIds.length]!;
}

export function normalizeLivingAccessories(
  input?: readonly (LivingAccessory | string)[] | LivingAccessory | null,
  glasses?: boolean,
): LivingAccessory[] {
  const byCategory = new Map<AccessoryCategory, WearableLivingAccessory>();
  const add = (rawToken: string) => {
    const token = rawToken.trim().toLowerCase();
    if (!token || token === "none") return;
    const normalized = token === "glass" || token === "g" ? "glasses" : token;
    if (!LIVING_ACCESSORY_SET.has(normalized) || normalized === "none") return;
    const acc = normalized as WearableLivingAccessory;
    const cat = getAccessoryCategory(acc);
    if (cat) {
      byCategory.set(cat, acc);
    }
  };

  if (Array.isArray(input)) {
    for (const item of input) {
      if (typeof item === "string") add(item);
    }
  } else if (typeof input === "string") {
    for (const part of input.split("+")) {
      add(part);
    }
  }

  if (glasses && !byCategory.has("face")) {
    byCategory.set("face", "glasses");
  }

  const result: LivingAccessory[] = [];
  for (const cat of ACCESSORY_CATEGORIES) {
    const chosen = byCategory.get(cat.id);
    if (chosen) result.push(chosen);
  }
  return result;
}

/**
 * Parses a plain shape (`"circle"`), encoded Living Shapes spec (`"squircle:horizon:beanie+glasses+tie"`,
 * `"squircle:horizon:glasses"`, `"circle:wave"`, `":glasses"`), or legacy shape (`"bear"`, `"bunny"`, `"orb"`, etc.)
 * into a full `LivingAvatarSpec`.
 */
export function parseLivingAvatarSpec(
  avatarShape?: string | null,
  avatarColor?: string | null,
  seed = "bot-default",
): LivingAvatarSpec {
  const raw = avatarShape?.trim() ?? "";
  const rawParts = raw ? raw.split(":").map((p) => p.trim().toLowerCase()) : [];

  let shape: ThreePaceShape | null = null;
  let pattern: LivingPattern | null = null;
  const accessoryTokens: string[] = [];

  if (rawParts.length > 0) {
    const first = rawParts[0]!;
    if (first && LIVING_SHAPE_SET.has(first)) {
      shape = first as ThreePaceShape;
    }
    for (let i = 1; i < rawParts.length; i++) {
      const token = rawParts[i]!;
      if (!token) continue;
      if (LIVING_PATTERN_SET.has(token)) {
        pattern = token as LivingPattern;
      } else {
        for (const sub of token.split("+")) {
          const clean = sub.trim();
          if (clean) accessoryTokens.push(clean);
        }
      }
    }
  }

  const accessories = normalizeLivingAccessories(accessoryTokens);
  const accessory: LivingAccessory = accessories[0] ?? "none";

  const hShape = hashLivingSeed(`${seed}#shape`);
  const hPat = hashLivingSeed(`${seed}#pattern`);

  const resolvedShape: ThreePaceShape =
    shape ?? THREE_PACE_SHAPES[hShape % THREE_PACE_SHAPES.length]!;
  const resolvedPattern: LivingPattern =
    pattern ?? LIVING_PATTERNS[hPat % LIVING_PATTERNS.length]!;
  const paletteId = resolvePaletteId(avatarColor, seed);
  const palette = LIVING_PALETTES[paletteId];

  return {
    shape: resolvedShape,
    pattern: resolvedPattern,
    paletteId,
    palette,
    accessories,
    accessory,
    glasses: accessories.includes("glasses"),
  };
}

export function encodeLivingAvatarSpec(spec: {
  shape: ThreePaceShape;
  pattern: LivingPattern;
  accessories?: readonly LivingAccessory[] | null;
  accessory?: LivingAccessory | null;
  glasses?: boolean;
}): string {
  const accessories =
    spec.accessories !== undefined && spec.accessories !== null
      ? normalizeLivingAccessories(spec.accessories, spec.glasses)
      : normalizeLivingAccessories(spec.accessory, spec.glasses);
  return accessories.length > 0
    ? `${spec.shape}:${spec.pattern}:${accessories.join("+")}`
    : `${spec.shape}:${spec.pattern}`;
}

const LEGACY_GROK_SHAPES = [
  "bear", "bunny", "birdie", "puffer", "penguin",
  "flame", "drop", "blossom", "pumpkin", "snowman",
  "ghost", "planet", "star", "rocket", "crown", "orb",
  "mochi", "heart", "onigiri", "candy", "bell", "gem",
  "shield", "cat", "sprout", "acorn", "trigon", "pebble", "starlet", "flower", "hexagon",
  "frog", "mushroom",
  "blob", "bean", "egg", "tablet", "capsule", "cylinder", "crystal",
  "wedge", "dome", "teardrop", "leaf", "square", "sparkle", "house",
] as const;

export const GROK_SHAPES = [...THREE_PACE_SHAPES, ...LEGACY_GROK_SHAPES] as const;

export const GROK_COLORS = [
  "black",
  "brown",
  "red",
  "orange",
  "yellow",
  "green",
  "cyan",
  "blue",
  "violet",
  "magenta",
  "gray",
] as const;

export const EXTRA_AVATAR_COLORS = [
  { id: "coral", label: "Coral", value: "#FF8466" },
  { id: "gold", label: "Gold", value: "#D9A600" },
  { id: "lime", label: "Lime", value: "#7DB91A" },
  { id: "forest", label: "Forest", value: "#2F9E44" },
  { id: "teal", label: "Teal", value: "#00897B" },
  { id: "sky", label: "Sky", value: "#29B6F6" },
  { id: "indigo", label: "Indigo", value: "#4338CA" },
  { id: "lavender", label: "Lavender", value: "#B08CFF" },
  { id: "plum", label: "Plum", value: "#B04CD6" },
  { id: "rose", label: "Rose", value: "#F06C94" },
  { id: "tan", label: "Tan", value: "#C29A6B" },
] as const;

export const AVATAR_COLORS: readonly string[] = [...GROK_COLORS, ...EXTRA_AVATAR_COLORS.map((c) => c.id)];

export function extraAvatarColorValue(id: string): string | null {
  return EXTRA_AVATAR_COLORS.find((c) => c.id === id)?.value ?? null;
}

export const GROK_PICKABLE_SHAPES: readonly string[] = THREE_PACE_SHAPES;

export const MAUS_STATES = [
  "sleeping", "waking", "idle", "listening", "thinking", "searching", "working", "excited", "surprised", "suspicious",
  "angry", "drowsy", "happy", "curious", "confused", "bored", "proud", "shy", "sad", "laughing", "scared", "playful",
  "celebrate", "orbit", "radar", "progress", "spawning", "humming", "loading", "dictating", "sending", "receiving",
  "uploading", "writing", "notifying", "alerting", "bouncing", "dragging", "powering-down",
  "queued", "handoff", "approval",
] as const;

export type MausState = (typeof MAUS_STATES)[number];

export const MAUS_MOTIONS = [
  "arrive", "switch", "customize", "alert", "thinking", "working", "launch", "success", "celebrate", "blink", "surprise", "failure",
] as const;

export type MausMotion = "none" | (typeof MAUS_MOTIONS)[number];

export const BOT_AVATAR_CROPS = ["mascot", "circle", "rounded", "square"] as const;
export const botAvatarCropSchema = z.enum(BOT_AVATAR_CROPS);
export type BotAvatarCrop = z.infer<typeof botAvatarCropSchema>;

export function avatarCropRadius(crop: BotAvatarCrop): string {
  if (crop === "circle") return "50%";
  if (crop === "rounded") return "22%";
  return "0";
}

export function clampAvatarZoom(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number.NaN;
  if (!Number.isFinite(parsed)) return 1;
  return Math.round(Math.min(3, Math.max(1, parsed)) * 100) / 100;
}

export function clampAvatarFocus(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number.NaN;
  if (!Number.isFinite(parsed)) return 0.5;
  return Math.round(Math.min(1, Math.max(0, parsed)) * 1000) / 1000;
}
