import { z } from "zod";

export const THREE_PACE_SHAPES = [
  "bear", "bunny", "birdie", "puffer", "penguin", "clover",
  "flame", "drop", "cloud", "blossom", "pumpkin", "snowman",
  "ghost", "planet", "star", "rocket", "crown", "orb",
  "mochi", "heart", "onigiri", "candy", "bell", "gem",
] as const;

export type ThreePaceShape = (typeof THREE_PACE_SHAPES)[number];

export const THREE_PACE_SHAPE_LABELS: Record<ThreePaceShape, string> = {
  bear: "小熊",
  bunny: "兔子",
  birdie: "小鸟",
  puffer: "河豚",
  penguin: "企鹅",
  clover: "四叶草",
  flame: "火焰",
  drop: "水滴",
  cloud: "云朵",
  blossom: "花朵",
  pumpkin: "南瓜",
  snowman: "雪人",
  ghost: "幽灵",
  planet: "星球",
  star: "星星",
  rocket: "火箭",
  crown: "皇冠",
  orb: "圆球",
  mochi: "团子",
  heart: "爱心",
  onigiri: "饭团",
  candy: "糖果",
  bell: "铃铛",
  gem: "宝石",
};

const LEGACY_GROK_SHAPES = [
  "shield", "cat", "sprout", "acorn", "trigon", "pebble", "starlet", "diamond", "flower", "hexagon",
  "frog", "mushroom",
  "blob", "bean", "egg", "squircle", "tablet", "capsule", "cylinder", "hex", "crystal",
  "wedge", "dome", "arch", "teardrop", "leaf", "square", "sparkle", "house",
] as const;

export const GROK_SHAPES = [...THREE_PACE_SHAPES, ...LEGACY_GROK_SHAPES] as const;

export const GROK_COLORS = ["black", "brown", "red", "orange", "yellow", "green", "cyan", "blue", "violet", "magenta", "gray"] as const;

export const EXTRA_AVATAR_COLORS = [
  { id: "coral", label: "Coral", value: "#FF8466" },
  { id: "gold", label: "Gold", value: "#D9A600" },
  { id: "lime", label: "Lime", value: "#7DB91A" },
  { id: "forest", label: "Forest", value: "#2F9E44" },
  { id: "teal", label: "Teal", value: "#00897B" },
  { id: "sky", label: "Sky", value: "#29B6F6" },
  { id: "indigo", label: "Indigo", value: "#6170F0" },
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
