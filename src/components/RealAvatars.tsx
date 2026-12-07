import { useEffect, useId, useRef } from "react";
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

/** Public, completely generic demo bots showcasing 3pace's exclusive 3D quaternion+spring engine */
export const DEMO_BOTS: Record<"architect" | "reviewer" | "researcher" | "planner", DemoBot> = {
  architect: {
    id: "3pace-bot-architect",
    name: "Architect",
    roleZh: "系统架构",
    roleEn: "Architecture",
    brand: "claude",
    model: "Claude Fable 5.2",
    ownerZh: "Alex 的 Agent",
    ownerEn: "Alex's Agent",
    avatarShape: "planet",
    avatarColor: "#6170F0",
  },
  reviewer: {
    id: "3pace-bot-reviewer",
    name: "Reviewer",
    roleZh: "代码审查",
    roleEn: "Code Review",
    brand: "chatgpt",
    model: "GPT-6.2 Astra",
    ownerZh: "Mia 的 Agent",
    ownerEn: "Mia's Agent",
    avatarShape: "cat",
    avatarColor: "#00897B",
  },
  researcher: {
    id: "3pace-bot-researcher",
    name: "Researcher",
    roleZh: "长文档调研",
    roleEn: "Research",
    brand: "gemini",
    model: "Gemini 4 Neon",
    ownerZh: "Alex 的 Agent",
    ownerEn: "Alex's Agent",
    avatarShape: "starlet",
    avatarColor: "#FF6700",
  },
  planner: {
    id: "3pace-bot-planner",
    name: "Sentinel",
    roleZh: "安全与排期",
    roleEn: "Guardrails",
    brand: "claude",
    model: "Claude Fable 5.2 Mini",
    ownerZh: "团队公共 Agent",
    ownerEn: "Team Agent",
    avatarShape: "shield",
    avatarColor: "#181A22",
  },
};

/** Extended cast of 3pace exclusive 3D shapes for interactive showcase */
export const BOT_SHAPE_SHOWCASE: readonly {
  id: string;
  shape: ThreePaceShape;
  color: string;
  labelZh: string;
  labelEn: string;
}[] = [
  { id: "cast-planet", shape: "planet", color: "#6170F0", labelZh: "星环", labelEn: "Planet" },
  { id: "cast-cat", shape: "cat", color: "#00897B", labelZh: "灵猫", labelEn: "Cat" },
  { id: "cast-starlet", shape: "starlet", color: "#FF6700", labelZh: "星芒", labelEn: "Starlet" },
  { id: "cast-shield", shape: "shield", color: "#181A22", labelZh: "盾卫", labelEn: "Shield" },
  { id: "cast-bunny", shape: "bunny", color: "#F06C94", labelZh: "长耳", labelEn: "Bunny" },
  { id: "cast-crown", shape: "crown", color: "#D9A600", labelZh: "王冠", labelEn: "Crown" },
  { id: "cast-sprout", shape: "sprout", color: "#2F9E44", labelZh: "新芽", labelEn: "Sprout" },
  { id: "cast-ghost", shape: "ghost", color: "#9159FE", labelZh: "幽灵", labelEn: "Ghost" },
];

function resolveLook(bot: Pick<DemoBot, "id" | "avatarShape" | "avatarColor">) {
  const shape = resolveThreePaceShape(bot.avatarShape, bot.id);
  const { ink } = resolveThreePaceColor(bot.avatarColor, bot.id);
  return { shape, ink };
}

/**
 * 100% authentic 3pace exclusive 3D quaternion+spring BotAvatar.
 * Supports 20 shapes, live pointer tracking, hover tilt, click poke, and 8-state turn expressions.
 */
export function RealBotAvatar({
  bot,
  size = 38,
  state = "idle",
  busy = false,
  followPointer = true,
  interactive = true,
  playing = true,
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
  pokeKey?: number;
  pokeKind?: "spin" | "nod" | "bounce";
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const ctrlRef = useRef<ThreePaceBotController | null>(null);
  const look = resolveLook(bot);
  const bleedSize = Math.round(size * 1.18);
  const normalizedState = normalizeBotState(state);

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
        isStatic: !playing,
        followPointer: playing && followPointer,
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
  }, [bot.id, look.shape, look.ink, bleedSize, followPointer, interactive, playing]);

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

/* ── Authentic 3pace SVG Cutout GroupAvatar (3pace 3D Engine) ── */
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
