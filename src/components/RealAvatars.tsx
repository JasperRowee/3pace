import { useEffect, useId, useRef } from "react";
import {
  colorValue,
  createAvatar,
  pinnedColor,
  renderAvatarSvg,
  resolveAvatar,
  type AvatarController,
  type AvatarShape,
} from "grok-bot-avatar-engine";

export interface DemoBot {
  id: string;
  name: string;
  roleZh: string;
  roleEn: string;
  brand: "claude" | "chatgpt" | "gemini";
  model: string;
  ownerZh: string;
  ownerEn: string;
  avatarShape?: AvatarShape;
  avatarColor?: string;
}

/** Public, completely generic demo bots — zero private user/project names */
export const DEMO_BOTS: Record<"architect" | "reviewer" | "researcher" | "planner", DemoBot> = {
  architect: {
    id: "demo-architect-01",
    name: "Architect",
    roleZh: "系统架构",
    roleEn: "Architecture",
    brand: "claude",
    model: "Claude Fable 5.2",
    ownerZh: "Alex 的 Agent",
    ownerEn: "Alex's Agent",
    avatarShape: "blob",
    avatarColor: "#FF5E7E",
  },
  reviewer: {
    id: "demo-reviewer-02",
    name: "Reviewer",
    roleZh: "代码审查",
    roleEn: "Code Review",
    brand: "chatgpt",
    model: "GPT-6.2 Astra",
    ownerZh: "Mia 的 Agent",
    ownerEn: "Mia's Agent",
    avatarShape: "squircle",
    avatarColor: "#14B8A6",
  },
  researcher: {
    id: "demo-researcher-03",
    name: "Researcher",
    roleZh: "长文档调研",
    roleEn: "Research",
    brand: "gemini",
    model: "Gemini 4 Neon",
    ownerZh: "Alex 的 Agent",
    ownerEn: "Alex's Agent",
    avatarShape: "sparkle",
    avatarColor: "#3B82F6",
  },
  planner: {
    id: "demo-planner-04",
    name: "Planner",
    roleZh: "排期与自动化",
    roleEn: "Automation",
    brand: "claude",
    model: "Claude Fable 5.2 Mini",
    ownerZh: "团队公共 Agent",
    ownerEn: "Team Agent",
    avatarShape: "flower",
    avatarColor: "#F97316",
  },
};

function resolveLook(bot: Pick<DemoBot, "id" | "avatarShape" | "avatarColor">) {
  const base = resolveAvatar({ agentId: bot.id, avatarShape: bot.avatarShape });
  const pinned = pinnedColor(base.shape);
  const custom = bot.avatarColor?.trim();
  const ink =
    (pinned ? colorValue(pinned) : null) ??
    (custom ? colorValue(custom) ?? (custom.startsWith("#") ? custom : null) : null) ??
    colorValue(base.color) ??
    "#18181b";
  return { shape: base.shape, ink };
}

/**
 * 100% authentic 3pace live BotAvatar powered by grok-bot-avatar-engine.
 * Supports real animated states: idle, happy, thinking, working, proud, celebrate, etc.
 */
export function RealBotAvatar({
  bot,
  size = 34,
  state = "idle",
  busy = false,
  followPointer = true,
}: {
  bot: Pick<DemoBot, "id" | "avatarShape" | "avatarColor">;
  size?: number;
  state?: string;
  busy?: boolean;
  followPointer?: boolean;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const ctrlRef = useRef<AvatarController | null>(null);
  const uid = `web-av-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const look = resolveLook(bot);
  const bleedSize = Math.round(size * 1.32);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    el.replaceChildren();
    let ctrl: AvatarController | null = null;
    try {
      ctrl = createAvatar(el, {
        id: uid,
        agentId: bot.id,
        seed: bot.id,
        shape: look.shape,
        color: look.ink,
        state,
        size: bleedSize,
        isStatic: false,
        isFollowingPointer: followPointer,
      } as Parameters<typeof createAvatar>[1]);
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
  }, [uid, bot.id, look.shape, look.ink, bleedSize, followPointer]);

  useEffect(() => {
    try {
      ctrlRef.current?.setState(state);
    } catch {
      // ignore
    }
  }, [state]);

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
            width: Math.max(8, Math.round(size * 0.25)),
            height: Math.max(8, Math.round(size * 0.25)),
            borderRadius: 999,
            background: "#16A34A",
            border: "2px solid #FFFFFF",
          }}
        />
      )}
    </span>
  );
}

/* ── Authentic 3pace SVG <defs><mask> GroupAvatar ─────────── */
type Slot = { left: number; top: number; size: number };
type Face = { slot: Slot; box: Slot; outline: string | null };

const OVERLAP = 0.24;
const PACK_SCALE: Record<2 | 3 | 4, number> = {
  2: 1 / (1 + (1 - OVERLAP) / Math.SQRT2),
  3: 1 / (2 - OVERLAP),
  4: 1 / (2 - OVERLAP),
};
const MASCOT_FILL = 0.6;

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

function mascotOutline(svg: string): string {
  return svg
    .replace(/ mask="url\(#[^)]*\)"/g, "")
    .replace(/<path d="(M[^Z"]*Z)[^"]*"([^>]*?) fill-rule="evenodd"/g, '<path d="$1"$2');
}

const svgCache = new Map<string, string>();
function getMascotSvg(bot: Pick<DemoBot, "id" | "avatarShape" | "avatarColor">, size: number, id: string): string {
  const look = resolveLook(bot);
  const key = JSON.stringify([bot.id, look.shape, look.ink, size, id]);
  if (!svgCache.has(key)) {
    try {
      svgCache.set(
        key,
        renderAvatarSvg({
          agentId: bot.id,
          seed: bot.id,
          shape: look.shape,
          color: look.ink,
          state: "happy",
          size,
          isStatic: true,
          id,
        }),
      );
    } catch {
      svgCache.set(key, "");
    }
  }
  return svgCache.get(key) ?? "";
}

export function RealGroupAvatar({
  members,
  size = 38,
}: {
  members: readonly Pick<DemoBot, "id" | "avatarShape" | "avatarColor">[];
  size?: number;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const shown = members.slice(0, 4);
  const slots = slotsFor(shown.length, size);
  const ring = Math.max(1.1, size / 16);
  const strokeWidth = Math.round(Math.max(1.6, ring * 2) * 1000) / 1000;

  const faces: Face[] = shown.map((bot, i) => {
    const slot = slots[i]!;
    const box = shown.length === 1 ? slot : boxFor(slot);
    const raw = i === 0 ? "" : getMascotSvg(bot, box.size, `wgf-${uid}-${i}`);
    return { slot, box, outline: raw ? mascotOutline(raw) : null };
  });

  const defsHtml: string[] = [];
  const layersHtml: string[] = [];
  const maskPad = Math.round(size * 0.3);
  const maskSpan = Math.round(size * 1.6);

  shown.forEach((bot, i) => {
    const { box } = faces[i]!;
    const front = faces.slice(i + 1).filter((f) => f.outline !== null);
    let maskAttr = "";
    if (front.length > 0) {
      const maskId = `wgm-${uid}-${i}`;
      const cuts = front
        .map((f) => {
          const vectorCut = (f.outline ?? "")
            .replace(/\sfill="[^"]*"/g, "")
            .replace(/\sstroke="[^"]*"/g, "")
            .replace(/\sstroke-width="[^"]*"/g, "")
            .replace(
              /<path\b/g,
              `<path fill="#000" stroke="#000" stroke-width="${strokeWidth}" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"`,
            );
          return `<svg x="${f.box.left}" y="${f.box.top}" width="${f.box.size}" height="${f.box.size}" overflow="visible">${vectorCut}</svg>`;
        })
        .join("");
      defsHtml.push(
        `<mask id="${maskId}" maskUnits="userSpaceOnUse" x="${-maskPad}" y="${-maskPad}" width="${maskSpan}" height="${maskSpan}"><rect x="${-maskPad}" y="${-maskPad}" width="${maskSpan}" height="${maskSpan}" fill="#fff"/><g>${cuts}</g></mask>`,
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
