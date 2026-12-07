import { useEffect, useId, useRef, useState } from "react";
import {
  createThreePaceBotController,
  normalizeBotState,
  renderThreePaceBotSvg,
  renderThreePaceSilhouetteSvg,
  resolveThreePaceColor,
  resolveThreePaceShape,
  type ThreePaceBotController,
  type ThreePaceShape,
} from "../lib/threePaceBotEngine.ts";

export interface DemoBot {
  id: string;
  name: string;
  roleZh: string;
  roleEn: string;
  brand: "claude" | "chatgpt" | "gemini";
  model: string;
  ownerZh: string;
  ownerEn: string;
  avatarShape: ThreePaceShape;
  avatarColor: string;
}

/** Public demo bots powered by 3pace's V4 24-shape 3D quaternion+spring engine */
export const DEMO_BOTS: Record<"architect" | "reviewer" | "researcher" | "planner", DemoBot> = {
  architect: {
    id: "3pace-v4-architect",
    name: "Architect",
    roleZh: "系统架构",
    roleEn: "Architecture",
    brand: "claude",
    model: "Claude Fable 5.2",
    ownerZh: "Alex 的 Agent",
    ownerEn: "Alex's Agent",
    avatarShape: "rocket",
    avatarColor: "#6170F0",
  },
  reviewer: {
    id: "3pace-v4-reviewer",
    name: "Reviewer",
    roleZh: "代码审查",
    roleEn: "Code Review",
    brand: "chatgpt",
    model: "GPT-6.2 Astra",
    ownerZh: "Mia 的 Agent",
    ownerEn: "Mia's Agent",
    avatarShape: "penguin",
    avatarColor: "#00897B",
  },
  researcher: {
    id: "3pace-v4-researcher",
    name: "Researcher",
    roleZh: "长文档调研",
    roleEn: "Research",
    brand: "gemini",
    model: "Gemini 4 Neon",
    ownerZh: "Alex 的 Agent",
    ownerEn: "Alex's Agent",
    avatarShape: "puffer",
    avatarColor: "#FF6700",
  },
  planner: {
    id: "3pace-v4-sentinel",
    name: "Sentinel",
    roleZh: "安全护栏",
    roleEn: "Guardrails",
    brand: "claude",
    model: "Claude Fable 5.2 Mini",
    ownerZh: "团队公共 Agent",
    ownerEn: "Team Agent",
    avatarShape: "crown",
    avatarColor: "#181A22",
  },
};

/** Full V4 24-shape helper palette for scattered page choreography */
export const V4_BOT_ROSTER: Record<
  ThreePaceShape,
  { id: string; avatarShape: ThreePaceShape; avatarColor: string; labelZh: string; labelEn: string }
> = {
  bear: { id: "v4-bear", avatarShape: "bear", avatarColor: "#936439", labelZh: "小熊", labelEn: "Bear" },
  bunny: { id: "v4-bunny", avatarShape: "bunny", avatarColor: "#F06C94", labelZh: "兔子", labelEn: "Bunny" },
  birdie: { id: "v4-birdie", avatarShape: "birdie", avatarColor: "#29B6F6", labelZh: "小鸟", labelEn: "Birdie" },
  puffer: { id: "v4-puffer", avatarShape: "puffer", avatarColor: "#FF6700", labelZh: "河豚", labelEn: "Puffer" },
  penguin: { id: "v4-penguin", avatarShape: "penguin", avatarColor: "#181A22", labelZh: "企鹅", labelEn: "Penguin" },
  clover: { id: "v4-clover", avatarShape: "clover", avatarColor: "#2F9E44", labelZh: "四叶草", labelEn: "Clover" },
  flame: { id: "v4-flame", avatarShape: "flame", avatarColor: "#FF263C", labelZh: "火焰", labelEn: "Flame" },
  drop: { id: "v4-drop", avatarShape: "drop", avatarColor: "#1084FE", labelZh: "水滴", labelEn: "Drop" },
  cloud: { id: "v4-cloud", avatarShape: "cloud", avatarColor: "#00BCA6", labelZh: "云朵", labelEn: "Cloud" },
  blossom: { id: "v4-blossom", avatarShape: "blossom", avatarColor: "#FF8466", labelZh: "花朵", labelEn: "Blossom" },
  pumpkin: { id: "v4-pumpkin", avatarShape: "pumpkin", avatarColor: "#FF6700", labelZh: "南瓜", labelEn: "Pumpkin" },
  snowman: { id: "v4-snowman", avatarShape: "snowman", avatarColor: "#29B6F6", labelZh: "雪人", labelEn: "Snowman" },
  ghost: { id: "v4-ghost", avatarShape: "ghost", avatarColor: "#9159FE", labelZh: "幽灵", labelEn: "Ghost" },
  planet: { id: "v4-planet", avatarShape: "planet", avatarColor: "#6170F0", labelZh: "星球", labelEn: "Planet" },
  star: { id: "v4-star", avatarShape: "star", avatarColor: "#D9A600", labelZh: "星星", labelEn: "Star" },
  rocket: { id: "v4-rocket", avatarShape: "rocket", avatarColor: "#6170F0", labelZh: "火箭", labelEn: "Rocket" },
  crown: { id: "v4-crown", avatarShape: "crown", avatarColor: "#D9A600", labelZh: "皇冠", labelEn: "Crown" },
  orb: { id: "v4-orb", avatarShape: "orb", avatarColor: "#B08CFF", labelZh: "圆球", labelEn: "Orb" },
  mochi: { id: "v4-mochi", avatarShape: "mochi", avatarColor: "#00897B", labelZh: "团子", labelEn: "Mochi" },
  heart: { id: "v4-heart", avatarShape: "heart", avatarColor: "#FF309B", labelZh: "爱心", labelEn: "Heart" },
  onigiri: { id: "v4-onigiri", avatarShape: "onigiri", avatarColor: "#181A22", labelZh: "饭团", labelEn: "Onigiri" },
  candy: { id: "v4-candy", avatarShape: "candy", avatarColor: "#B04CD6", labelZh: "糖果", labelEn: "Candy" },
  bell: { id: "v4-bell", avatarShape: "bell", avatarColor: "#FF9800", labelZh: "铃铛", labelEn: "Bell" },
  gem: { id: "v4-gem", avatarShape: "gem", avatarColor: "#1084FE", labelZh: "宝石", labelEn: "Gem" },
};

export const BOT_SHAPE_SHOWCASE = [
  V4_BOT_ROSTER.planet,
  V4_BOT_ROSTER.rocket,
  V4_BOT_ROSTER.penguin,
  V4_BOT_ROSTER.puffer,
  V4_BOT_ROSTER.mochi,
  V4_BOT_ROSTER.bunny,
  V4_BOT_ROSTER.ghost,
  V4_BOT_ROSTER.crown,
].map((item) => ({
  id: item.id,
  shape: item.avatarShape,
  color: item.avatarColor,
  labelZh: item.labelZh,
  labelEn: item.labelEn,
}));

function resolveLook(bot: Pick<DemoBot, "id" | "avatarShape" | "avatarColor">) {
  const shape = resolveThreePaceShape(bot.avatarShape, bot.id);
  const { ink } = resolveThreePaceColor(bot.avatarColor, bot.id);
  return { shape, ink };
}

/**
 * 100% authentic 3pace V4 24-shape 3D quaternion+spring BotAvatar.
 * Built-in viewport observer pauses off-screen instances at 0% CPU automatically.
 */
export function RealBotAvatar({
  bot,
  size = 40,
  state = "idle",
  busy = false,
  followPointer = true,
  interactive = true,
  playing = true,
  observeViewport = true,
  pokeKey,
  pokeKind = "bounce",
}: {
  bot: Pick<DemoBot, "id" | "avatarShape" | "avatarColor">;
  size?: number;
  state?: string;
  busy?: boolean;
  followPointer?: boolean;
  interactive?: boolean;
  playing?: boolean;
  observeViewport?: boolean;
  pokeKey?: number;
  pokeKind?: "spin" | "nod" | "bounce";
}) {
  const wrapRef = useRef<HTMLSpanElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const ctrlRef = useRef<ThreePaceBotController | null>(null);
  const [inView, setInView] = useState(true);
  const look = resolveLook(bot);
  const bleedSize = Math.round(size * 1.18);
  const normalizedState = normalizeBotState(state);

  useEffect(() => {
    if (!observeViewport) {
      setInView(true);
      return;
    }
    const el = wrapRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          setInView(entry.isIntersecting);
        }
      },
      { rootMargin: "120px 0px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [observeViewport]);

  const activePlaying = playing && inView;

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    el.replaceChildren();
    let ctrl: ThreePaceBotController | null = null;
    try {
      ctrl = createThreePaceBotController(el, {
        seed: bot.id,
        shape: look.shape,
        ink: look.ink,
        state: normalizedState,
        size: bleedSize,
        fill: 0.62,
        isStatic: !activePlaying,
        followPointer: activePlaying && followPointer,
        interactive,
      });
    } catch {
      ctrl = null;
    }
    ctrlRef.current = ctrl;
    return () => {
      ctrlRef.current = null;
      try {
        ctrl?.destroy();
      } catch {
        // ignore
      }
      el.replaceChildren();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bot.id, look.shape, look.ink, bleedSize, followPointer, interactive, activePlaying]);

  useEffect(() => {
    try {
      ctrlRef.current?.setState(normalizedState);
    } catch {
      // ignore
    }
  }, [normalizedState]);

  useEffect(() => {
    if (!pokeKey) return;
    try {
      ctrlRef.current?.poke(pokeKind);
    } catch {
      // ignore
    }
  }, [pokeKey, pokeKind]);

  return (
    <span
      ref={wrapRef}
      onPointerEnter={() => interactive && ctrlRef.current?.setHovered(true)}
      onPointerLeave={() => interactive && ctrlRef.current?.setHovered(false)}
      onClick={() => interactive && ctrlRef.current?.poke(pokeKind)}
      style={{
        position: "relative",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: size,
        height: size,
        flexShrink: 0,
        overflow: "visible",
        cursor: interactive ? "pointer" : "default",
      }}
      aria-hidden="true"
    >
      <div
        ref={hostRef}
        style={{
          width: bleedSize,
          height: bleedSize,
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          pointerEvents: "none",
        }}
      />
      {busy && (
        <span
          className="busy-pulse-dot"
          style={{
            position: "absolute",
            right: -1,
            bottom: -1,
            width: Math.max(8, Math.round(size * 0.24)),
            height: Math.max(8, Math.round(size * 0.24)),
            borderRadius: 999,
            background: "#16A34A",
            border: "2px solid #FFFFFF",
          }}
        />
      )}
    </span>
  );
}

/* ── Authentic 3pace SVG Cutout GroupAvatar (V4 Engine) ── */
type Slot = { left: number; top: number; size: number };
type Face = { slot: Slot; box: Slot; outline: string | null };

const OVERLAP = 0.24;
const PACK_SCALE: Record<2 | 3 | 4, number> = {
  2: 1 / (1 + (1 - OVERLAP) / Math.SQRT2),
  3: 1 / (2 - OVERLAP),
  4: 1 / (2 - OVERLAP),
};
const MASCOT_FILL = 0.76;
const CANON_ID = "__tp_web_ga__";

function slotsFor(count: number, size: number): Slot[] {
  if (count <= 0) return [];
  if (count === 1) return [{ left: 0, top: 0, size }];
  const pad = Math.max(2.5, Math.round(size * 0.095));
  const usable = Math.max(8, size - pad * 2);
  const shown = Math.min(count, 4) as 2 | 3 | 4;
  const face = Math.round(usable * PACK_SCALE[shown]);
  const far = usable - face;
  const corners: [number, number][] =
    shown === 2
      ? [[0, 0], [far, far]]
      : shown === 3
        ? [[0, 0], [far, 0], [Math.round(far / 2), far]]
        : [[0, 0], [far, 0], [0, far], [far, far]];
  return corners.map(([left, top]) => ({ left: pad + left, top: pad + top, size: face }));
}

function boxFor(slot: Slot): Slot {
  const size = Math.round(slot.size / MASCOT_FILL);
  const inset = (size - slot.size) / 2;
  return { left: slot.left - inset, top: slot.top - inset, size };
}

const svgCache = new Map<string, string>();
const outlineCache = new Map<string, string | null>();

function getMascotSvg(bot: Pick<DemoBot, "id" | "avatarShape" | "avatarColor">, size: number, id: string): string {
  const look = resolveLook(bot);
  const key = JSON.stringify([bot.id, look.shape, look.ink, size]);
  if (!svgCache.has(key)) {
    try {
      svgCache.set(
        key,
        renderThreePaceBotSvg({
          seed: bot.id,
          shape: look.shape,
          color: look.ink,
          state: "idle",
          size,
          id: CANON_ID,
        }),
      );
    } catch {
      svgCache.set(key, "");
    }
  }
  return (svgCache.get(key) ?? "").split(CANON_ID).join(id);
}

function getOutlineSvg(bot: Pick<DemoBot, "id" | "avatarShape" | "avatarColor">, size: number): string | null {
  const look = resolveLook(bot);
  const key = JSON.stringify([bot.id, look.shape, size]);
  if (!outlineCache.has(key)) {
    try {
      outlineCache.set(
        key,
        renderThreePaceSilhouetteSvg({
          seed: bot.id,
          shape: look.shape,
          size,
        }),
      );
    } catch {
      outlineCache.set(key, null);
    }
  }
  return outlineCache.get(key) ?? null;
}

export function RealGroupAvatar({
  members,
  size = 40,
}: {
  members: readonly Pick<DemoBot, "id" | "avatarShape" | "avatarColor">[];
  size?: number;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const shown = members.slice(0, 4);
  const slots = slotsFor(shown.length, size);
  const ring = Math.max(1.2, Math.round((size / 22) * 100) / 100);

  const faces: Face[] = shown.map((bot, i) => {
    const slot = slots[i]!;
    const box = shown.length === 1 ? slot : boxFor(slot);
    const outline = i === 0 ? null : getOutlineSvg(bot, box.size);
    return { slot, box, outline };
  });

  const defsHtml: string[] = [];
  const layersHtml: string[] = [];
  const maskPad = Math.round(size * 0.35);
  const maskSpan = Math.round(size * 1.7);

  shown.forEach((bot, i) => {
    const { box } = faces[i]!;
    const front = faces.slice(i + 1).filter((f) => f.outline !== null);
    let maskAttr = "";
    if (front.length > 0) {
      const maskId = `wgm-${uid}-${i}`;
      const filterId = `wgf-${uid}-${i}`;
      defsHtml.push(
        `<filter id="${filterId}" x="-25%" y="-25%" width="150%" height="150%"><feMorphology operator="dilate" radius="${ring}"/></filter>`,
      );
      const cuts = front
        .map((f, j) => {
          const out = (f.outline ?? "").split(CANON_ID).join(`wgmo-${uid}-${i}-${j}`);
          return `<svg x="${f.box.left}" y="${f.box.top}" width="${f.box.size}" height="${f.box.size}" overflow="visible">${out}</svg>`;
        })
        .join("");
      defsHtml.push(
        `<mask id="${maskId}" maskUnits="userSpaceOnUse" x="${-maskPad}" y="${-maskPad}" width="${maskSpan}" height="${maskSpan}"><rect x="${-maskPad}" y="${-maskPad}" width="${maskSpan}" height="${maskSpan}" fill="#fff"/><g filter="url(#${filterId})">${cuts}</g></mask>`,
      );
      maskAttr = ` mask="url(#${maskId})"`;
    }
    const rawSvg = getMascotSvg(bot, box.size, `wga-${uid}-${i}`);
    layersHtml.push(
      `<g${maskAttr}><svg x="${box.left}" y="${box.top}" width="${box.size}" height="${box.size}" overflow="visible">${rawSvg}</svg></g>`,
    );
  });

  const innerHtml = `${defsHtml.length ? `<defs>${defsHtml.join("")}</defs>` : ""}${layersHtml.join("")}`;

  return (
    <span
      style={{
        position: "relative",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: size,
        height: size,
        flexShrink: 0,
        overflow: "visible",
      }}
      aria-hidden="true"
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        shapeRendering="geometricPrecision"
        style={{ width: size, height: size, display: "block", overflow: "visible" }}
        dangerouslySetInnerHTML={{ __html: innerHtml }}
      />
    </span>
  );
}

export function RealPersonAvatar({
  initials,
  bg = "#F1F5F9",
  color = "#334155",
  size = 30,
  online = true,
}: {
  initials: string;
  bg?: string;
  color?: string;
  size?: number;
  online?: boolean;
}) {
  const dot = Math.max(7, Math.round(size * 0.25));
  return (
    <span
      style={{
        position: "relative",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: size,
        height: size,
        borderRadius: "32%",
        background: bg,
        color,
        fontSize: Math.round(size * 0.36),
        fontWeight: 650,
        letterSpacing: "-0.02em",
        flexShrink: 0,
        border: "0.5px solid rgba(11, 12, 15, 0.08)",
      }}
    >
      {initials}
      {online && (
        <span
          style={{
            position: "absolute",
            right: -1,
            bottom: -1,
            width: dot,
            height: dot,
            borderRadius: 999,
            background: "#16A34A",
            border: "2px solid #FFFFFF",
          }}
        />
      )}
    </span>
  );
}
