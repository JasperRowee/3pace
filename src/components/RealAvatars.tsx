import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  LIVING_PALETTES,
  parseLivingAvatarSpec,
  type LivingPaletteId,
  type ThreePaceShape,
} from "../lib/avatarTokens.ts";
import {
  createThreePaceBotController,
  normalizeBotState,
  renderThreePaceBotSvg,
  renderThreePaceSilhouetteSvg,
  type ThreePaceBotController,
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
  /** Encoded Living Shapes spec: "shape:pattern:acc1+acc2" */
  avatarShape: string;
  /** LivingPaletteId (e.g. "klein", "cyber", "aurora", "red", "matcha") */
  avatarColor: string;
}

export interface LivingCastMember {
  id: string;
  name: string;
  labelZh: string;
  labelEn: string;
  roleZh: string;
  roleEn: string;
  avatarShape: string;
  avatarColor: LivingPaletteId;
  brand: "claude" | "openai" | "gemini" | "grok";
  lineZh: string;
  lineEn: string;
}

/**
 * Curated 3pace Living Shapes Team Cast — powered 100% by the latest
 * 8-shape × 14-pattern × 19-accessory × 24-palette engine from @3pace/ui.
 */
export const LIVING_CAST = {
  architect: {
    id: "living-architect",
    name: "Architect",
    labelZh: "架构师",
    labelEn: "Architect",
    roleZh: "系统架构与工作流",
    roleEn: "Architecture & DAG",
    avatarShape: "squircle:prism:glasses+headphones",
    avatarColor: "klein",
    brand: "claude",
    lineZh: "刚把 3 路并行分支接入 Workflow Net，单测与类型检查全绿",
    lineEn: "Wired 3 parallel branches into the Workflow Net—all checks green",
  },
  reviewer: {
    id: "living-reviewer",
    name: "Reviewer",
    labelZh: "审校官",
    labelEn: "Reviewer",
    roleZh: "原位 Diff 与代码审校",
    roleEn: "Inline Diff & Review",
    avatarShape: "hex:diagonal:monocle+bowtie",
    avatarColor: "cyber",
    brand: "openai",
    lineZh: "在 v0.5-release-plan.md 标出 2 处原位 Hunk Diff，等你逐块确认",
    lineEn: "Proposed 2 inline hunk diffs in v0.5-release-plan.md for review",
  },
  docs: {
    id: "living-docs",
    name: "Editor",
    labelZh: "文档主笔",
    labelEn: "Docs",
    roleZh: "协作文档与规范沉淀",
    roleEn: "Docs & Specs",
    avatarShape: "circle:wave:beret+scarf",
    avatarColor: "red",
    brand: "claude",
    lineZh: "已紧跟你的手动修订补齐发布计划，并自动拍下快照 v13",
    lineEn: "Followed your manual edit with structured specs & snapshot v13",
  },
  sentinel: {
    id: "living-sentinel",
    name: "Sentinel",
    labelZh: "风控护栏",
    labelEn: "Sentinel",
    roleZh: "三层权限与写前拍板",
    roleEn: "3-Tier Guardrails",
    avatarShape: "arch:horizon:crown+shades",
    avatarColor: "black",
    brand: "claude",
    lineZh: "拦截共享项目高危写入，已把改动范围与 P2P 对象列在审批卡",
    lineEn: "Paused privileged write—scope & P2P audience shown in ActionCard",
  },
  router: {
    id: "living-router",
    name: "Router",
    labelZh: "模型路由",
    labelEn: "Model Lab",
    roleZh: "盲测与智能派单路由",
    roleEn: "Blind Arena & Routing",
    avatarShape: "diamond:rings:antenna+star",
    avatarColor: "aurora",
    brand: "gemini",
    lineZh: "按 6 大领域偏好路由任务，静态前缀 KV Cache 命中率 96.4%",
    lineEn: "Routed tasks by domain win-rate with 96.4% KV prefix cache hit",
  },
  vault: {
    id: "living-vault",
    name: "Vault",
    labelZh: "本地托管",
    labelEn: "Vault",
    roleZh: "内容寻址存储与 P2P",
    roleEn: "Local Vault & Iroh",
    avatarShape: "clover:checker:beanie+badge",
    avatarColor: "matcha",
    brand: "gemini",
    lineZh: "文件落盘 ~/.3pace/objects/<sha256>，Iroh E2EE 仅同步 3 位队友",
    lineEn: "Stored blobs in ~/.3pace/objects; Iroh E2EE synced to 3 peers",
  },
  miniapp: {
    id: "living-miniapp",
    name: "MiniApp",
    labelZh: "小程序引擎",
    labelEn: "MiniApps",
    roleZh: "同源 HTML 小程序与 DOM",
    roleEn: "Team MiniApps & DOM",
    avatarShape: "scallop:sunrise:halo+blush",
    avatarColor: "sakura",
    brand: "openai",
    lineZh: "通过 window.ThreePace.state 实时同步团队看板状态，不抢鼠标",
    lineEn: "Synced shared MiniApp state over P2P with direct DOM control",
  },
  designer: {
    id: "living-designer",
    name: "Canvas",
    labelZh: "矢量设计",
    labelEn: "Vector UI",
    avatarShape: "cloud:orb:beret+glasses",
    roleZh: "UI 矢量画布与幻灯片",
    roleEn: "Vector Design & Slides",
    avatarColor: "violet",
    brand: "claude",
    lineZh: "在统一 2D 矢量内核生成对照画板，全部图层仍可 100% 手调",
    lineEn: "Drafted a side-by-side vector frame—every layer stays editable",
  },
  sheet: {
    id: "living-sheet",
    name: "Ledger",
    labelZh: "表格公式",
    labelEn: "Sheets",
    roleZh: "专业表格与跨表核算",
    roleEn: "Spreadsheets & Formulas",
    avatarShape: "squircle:quarter:tophat+tie",
    avatarColor: "cyan",
    brand: "openai",
    lineZh: "核对 18 条跨表公式依赖，单元格幽灵 Diff 支持按列接受回滚",
    lineEn: "Audited 18 cross-sheet formulas with cell-level ghost diffs",
  },
  inbox: {
    id: "living-inbox",
    name: "Triage",
    labelZh: "收件箱降噪",
    labelEn: "Inbox",
    roleZh: "收件箱、邮件与全渠道",
    roleEn: "Inbox & Mail Triage",
    avatarShape: "circle:ribbon:headphones+blush",
    avatarColor: "orange",
    brand: "gemini",
    lineZh: "过滤 148 条外部噪音，只把 2 条需拍板的邀请与邮件置顶",
    lineEn: "Filtered 148 noisy alerts—pinned only 2 decisions in Inbox",
  },
  routine: {
    id: "living-routine",
    name: "Cron",
    labelZh: "定时巡检",
    labelEn: "Routines",
    roleZh: "计划管理与定时任务",
    roleEn: "Plans & Cron Routines",
    avatarShape: "hex:stripes:cap+badge",
    avatarColor: "yellow",
    brand: "grok",
    lineZh: "每日 09:00 本地时区自动巡检项目，0 Token 静默推送日报",
    lineEn: "09:00 local cron audit complete—posted 0-token digest notice",
  },
  remote: {
    id: "living-remote",
    name: "Pocket",
    labelZh: "随身接管",
    labelEn: "Remote Mac",
    roleZh: "iPhone 伴侣与 60fps 触控",
    roleEn: "iPhone & 60fps Trackpad",
    avatarShape: "diamond:split:shades+antenna",
    avatarColor: "mint",
    brand: "gemini",
    lineZh: "12ms 局域网直连 Mac，手机审 Diff、听语音、指尖滑光标",
    lineEn: "12ms LAN P2P link—review diffs, listen to voice, steer Mac cursor",
  },
  media: {
    id: "living-media",
    name: "Director",
    labelZh: "音视频导演",
    labelEn: "Media Studio",
    roleZh: "多轨剪辑与逐字稿快剪",
    roleEn: "Timeline & Transcript Cut",
    avatarShape: "scallop:dots:headphones+star",
    avatarColor: "lava",
    brand: "grok",
    lineZh: "Whisper 逐字稿删字即剪，自动裁掉 6 处停顿并烧录双语字幕",
    lineEn: "Trimmed 6 pauses via Whisper transcript and synced captions",
  },
  connector: {
    id: "living-connector",
    name: "Bridge",
    labelZh: "软件连接",
    labelEn: "MCP & Apps",
    roleZh: "MCP 与 Composio 应用连接",
    roleEn: "MCP & External Apps",
    avatarShape: "arch:arch:glasses+tie",
    avatarColor: "indigo",
    brand: "openai",
    lineZh: "已桥接 GitHub、Linear、Mail 与自定义 MCP，全程走权限审计",
    lineEn: "Bridged GitHub, Linear, Mail & MCP servers under ACL audit",
  },
  pdf: {
    id: "living-pdf",
    name: "Clause",
    labelZh: "PDF 合同",
    labelEn: "PDF & Contracts",
    roleZh: "多页 PDF 批注与模板出片",
    roleEn: "PDF Annotation & Output",
    avatarShape: "clover:horizon:monocle+scarf",
    avatarColor: "celadon",
    brand: "claude",
    lineZh: "解析 18 页合同 PDF，带精确页码引用抽出条款与可编辑表格",
    lineEn: "Parsed 18-page contract PDF with page-cited table extraction",
  },
  board: {
    id: "living-board",
    name: "Sketch",
    labelZh: "无限白板",
    labelEn: "Board",
    roleZh: "自由白板与幽灵层落图",
    roleEn: "Infinite Board & Ghost Layer",
    avatarShape: "cloud:wave:cap+bandaid",
    avatarColor: "burgundy",
    brand: "gemini",
    lineZh: "把群聊架构讨论收敛成拓扑图，虚线幽灵层确认后一键落图",
    lineEn: "Turned group architecture notes into a board ghost layer",
  },
} as const satisfies Record<string, LivingCastMember>;

export type LivingCastKey = keyof typeof LIVING_CAST;

export function getLivingPalettePrimary(paletteId: string): string {
  const p = LIVING_PALETTES[paletteId as LivingPaletteId];
  return p ? p.c1 : "#2563EB";
}

/* ── Backwards-compatible exports for any auxiliary legacy components ── */
export const DEMO_BOTS: Record<"architect" | "reviewer" | "researcher" | "planner", DemoBot> = {
  architect: {
    id: LIVING_CAST.architect.id,
    name: "Architect",
    roleZh: "系统架构",
    roleEn: "Architecture",
    brand: "claude",
    model: "Claude Fable 5.2",
    ownerZh: "Alex 的 Agent",
    ownerEn: "Alex's Agent",
    avatarShape: LIVING_CAST.architect.avatarShape,
    avatarColor: LIVING_CAST.architect.avatarColor,
  },
  reviewer: {
    id: LIVING_CAST.reviewer.id,
    name: "Reviewer",
    roleZh: "代码审查",
    roleEn: "Code Review",
    brand: "chatgpt",
    model: "GPT-6.2 Astra",
    ownerZh: "Mia 的 Agent",
    ownerEn: "Mia's Agent",
    avatarShape: LIVING_CAST.reviewer.avatarShape,
    avatarColor: LIVING_CAST.reviewer.avatarColor,
  },
  researcher: {
    id: LIVING_CAST.router.id,
    name: "Router",
    roleZh: "模型与调研",
    roleEn: "Routing & Research",
    brand: "gemini",
    model: "Gemini 4 Neon",
    ownerZh: "Alex 的 Agent",
    ownerEn: "Alex's Agent",
    avatarShape: LIVING_CAST.router.avatarShape,
    avatarColor: LIVING_CAST.router.avatarColor,
  },
  planner: {
    id: LIVING_CAST.sentinel.id,
    name: "Sentinel",
    roleZh: "安全护栏",
    roleEn: "Guardrails",
    brand: "claude",
    model: "Claude Fable 5.2 Mini",
    ownerZh: "团队公共 Agent",
    ownerEn: "Team Agent",
    avatarShape: LIVING_CAST.sentinel.avatarShape,
    avatarColor: LIVING_CAST.sentinel.avatarColor,
  },
};

export const V4_BOT_ROSTER: Record<
  string,
  { id: string; avatarShape: string; avatarColor: string; labelZh: string; labelEn: string }
> = {
  bear: LIVING_CAST.sentinel,
  bunny: LIVING_CAST.designer,
  birdie: LIVING_CAST.reviewer,
  puffer: LIVING_CAST.pdf,
  penguin: LIVING_CAST.sheet,
  clover: LIVING_CAST.vault,
  flame: LIVING_CAST.media,
  drop: LIVING_CAST.connector,
  cloud: LIVING_CAST.board,
  blossom: LIVING_CAST.miniapp,
  pumpkin: LIVING_CAST.inbox,
  snowman: LIVING_CAST.remote,
  ghost: LIVING_CAST.router,
  planet: LIVING_CAST.remote,
  star: LIVING_CAST.router,
  rocket: LIVING_CAST.architect,
  crown: LIVING_CAST.sentinel,
  orb: LIVING_CAST.miniapp,
  mochi: LIVING_CAST.docs,
  heart: LIVING_CAST.docs,
  onigiri: LIVING_CAST.routine,
  candy: LIVING_CAST.miniapp,
  bell: LIVING_CAST.inbox,
  gem: LIVING_CAST.sheet,
};

export const BOT_SHAPE_SHOWCASE = Object.values(LIVING_CAST)
  .slice(0, 8)
  .map((item) => ({
    id: item.id,
    shape: item.avatarShape as ThreePaceShape,
    color: item.avatarColor,
    labelZh: item.labelZh,
    labelEn: item.labelEn,
  }));

const DEFAULT_FILL = 0.94;

/**
 * 100% authentic 3pace Living Shapes BotAvatar (synced directly from @3pace/ui).
 * - Zero-timer static SVG when paused or scrolled out of viewport (0% CPU)
 * - Smooth 60fps liquid morphing via `setSpec` when shape/pattern/palette/accessories change
 */
export function RealBotAvatar({
  bot,
  size = 44,
  state = "idle",
  busy = false,
  followPointer = true,
  interactive = true,
  playing = true,
  observeViewport = true,
  fill = DEFAULT_FILL,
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
  fill?: number;
  pokeKey?: number;
  pokeKind?: "spin" | "nod" | "bounce";
}) {
  const wrapRef = useRef<HTMLSpanElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const ctrlRef = useRef<ThreePaceBotController | null>(null);
  const [inView, setInView] = useState(true);

  const spec = useMemo(
    () => parseLivingAvatarSpec(bot.avatarShape, bot.avatarColor, bot.id),
    [bot.avatarShape, bot.avatarColor, bot.id],
  );
  const normalizedState = normalizeBotState(state);
  const accessoriesKey = spec.accessories.join("+");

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

  const staticSvg = useMemo(() => {
    if (activePlaying) return "";
    try {
      return renderThreePaceBotSvg({
        seed: bot.id,
        shape: spec.shape,
        pattern: spec.pattern,
        accessories: spec.accessories,
        accessory: spec.accessory,
        glasses: spec.glasses,
        color: spec.paletteId,
        state: normalizedState,
        size,
        fill,
      });
    } catch {
      return "";
    }
  }, [
    activePlaying,
    bot.id,
    spec.shape,
    spec.pattern,
    accessoriesKey,
    spec.accessory,
    spec.glasses,
    spec.paletteId,
    normalizedState,
    size,
    fill,
  ]);

  useEffect(() => {
    const el = hostRef.current;
    if (!el || !activePlaying) return;
    el.replaceChildren();
    let ctrl: ThreePaceBotController | null = null;
    try {
      ctrl = createThreePaceBotController(el, {
        seed: bot.id,
        shape: spec.shape,
        pattern: spec.pattern,
        palette: spec.palette,
        accessories: spec.accessories,
        accessory: spec.accessory,
        glasses: spec.glasses,
        ink: spec.palette.c1,
        state: normalizedState,
        size,
        fill,
        isStatic: false,
        followPointer,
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
    // Live spec/size/state flow via setters below for 60fps liquid morphing
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bot.id, activePlaying, followPointer, interactive, fill]);

  useEffect(() => {
    if (!activePlaying) return;
    try {
      ctrlRef.current?.setSpec({
        shape: spec.shape,
        pattern: spec.pattern,
        palette: spec.palette,
        accessories: spec.accessories,
        accessory: spec.accessory,
        glasses: spec.glasses,
      });
    } catch {
      // ignore
    }
  }, [activePlaying, spec.shape, spec.pattern, spec.palette, accessoriesKey, spec.accessory, spec.glasses]);

  useEffect(() => {
    if (!activePlaying) return;
    try {
      ctrlRef.current?.setSize(size);
    } catch {
      // ignore
    }
  }, [activePlaying, size]);

  useEffect(() => {
    if (!activePlaying) return;
    try {
      ctrlRef.current?.setState(normalizedState);
    } catch {
      // ignore
    }
  }, [activePlaying, normalizedState]);

  useEffect(() => {
    if (!pokeKey || !activePlaying) return;
    try {
      ctrlRef.current?.poke(pokeKind);
    } catch {
      // ignore
    }
  }, [pokeKey, pokeKind, activePlaying]);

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
      {activePlaying ? (
        <div
          ref={hostRef}
          style={{
            width: size,
            height: size,
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            pointerEvents: "none",
          }}
        />
      ) : (
        <div
          style={{
            width: size,
            height: size,
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            pointerEvents: "none",
          }}
          dangerouslySetInnerHTML={{ __html: staticSvg }}
        />
      )}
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

/* ── Authentic 3pace SVG Cutout GroupAvatar (Living Shapes Engine) ── */
type Slot = { left: number; top: number; size: number };
type Face = { slot: Slot; box: Slot; outline: string | null };

const OVERLAP = 0.24;
const PACK_SCALE: Record<2 | 3 | 4, number> = {
  2: 1 / (1 + (1 - OVERLAP) / Math.SQRT2),
  3: 1 / (2 - OVERLAP),
  4: 1 / (2 - OVERLAP),
};
const MASCOT_FILL = 0.86;
const CANON_ID = "__tp_web_ga__";

function slotsFor(count: number, size: number): Slot[] {
  if (count <= 0) return [];
  if (count === 1) return [{ left: 0, top: 0, size }];
  const pad = Math.max(2.5, Math.round(size * 0.08));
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
  const spec = parseLivingAvatarSpec(bot.avatarShape, bot.avatarColor, bot.id);
  const key = JSON.stringify([bot.id, spec.shape, spec.pattern, spec.paletteId, spec.accessories, size]);
  if (!svgCache.has(key)) {
    try {
      svgCache.set(
        key,
        renderThreePaceBotSvg({
          seed: bot.id,
          shape: spec.shape,
          pattern: spec.pattern,
          accessories: spec.accessories,
          accessory: spec.accessory,
          glasses: spec.glasses,
          color: spec.paletteId,
          state: "idle",
          size,
          fill: DEFAULT_FILL,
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
  const spec = parseLivingAvatarSpec(bot.avatarShape, bot.avatarColor, bot.id);
  const key = JSON.stringify([bot.id, spec.shape, size]);
  if (!outlineCache.has(key)) {
    try {
      outlineCache.set(
        key,
        renderThreePaceSilhouetteSvg({
          seed: bot.id,
          shape: spec.shape,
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
