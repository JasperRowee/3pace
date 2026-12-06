import { z } from "zod";

export const THREE_PACE_SHAPES = [
  "planet", "shield", "cat", "bear", "bunny", "ghost", "flame", "sprout", "crown", "bell",
  "acorn", "trigon", "drop", "cloud", "pebble", "starlet", "heart", "diamond", "flower", "hexagon",
] as const;

export type ThreePaceShape = (typeof THREE_PACE_SHAPES)[number];

const LEGACY_GROK_SHAPES = [
  "blob", "bean", "egg", "squircle", "tablet", "capsule", "cylinder", "hex", "gem", "crystal",
  "wedge", "dome", "arch", "teardrop", "leaf", "square", "sparkle", "clover", "house", "star", "pumpkin",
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
