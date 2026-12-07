export const THREE_PACE_SHAPES = [
  "bear",
  "bunny",
  "birdie",
  "puffer",
  "penguin",
  "clover",
  "flame",
  "drop",
  "cloud",
  "blossom",
  "pumpkin",
  "snowman",
  "ghost",
  "planet",
  "star",
  "rocket",
  "crown",
  "orb",
  "mochi",
  "heart",
  "onigiri",
  "candy",
  "bell",
  "gem",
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
