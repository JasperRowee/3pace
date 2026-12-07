export const THREE_PACE_SHAPES = [
  "planet",
  "shield",
  "cat",
  "bear",
  "bunny",
  "ghost",
  "flame",
  "sprout",
  "crown",
  "bell",
  "acorn",
  "trigon",
  "drop",
  "cloud",
  "pebble",
  "starlet",
  "heart",
  "diamond",
  "flower",
  "hexagon",
] as const;

export type ThreePaceShape = (typeof THREE_PACE_SHAPES)[number];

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
  { id: "indigo", label: "Indigo", value: "#6170F0" },
  { id: "lavender", label: "Lavender", value: "#B08CFF" },
  { id: "plum", label: "Plum", value: "#B04CD6" },
  { id: "rose", label: "Rose", value: "#F06C94" },
  { id: "tan", label: "Tan", value: "#C29A6B" },
] as const;

export function extraAvatarColorValue(id: string): string | null {
  return EXTRA_AVATAR_COLORS.find((c) => c.id === id)?.value ?? null;
}
