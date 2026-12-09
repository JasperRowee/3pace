import "../styles/rock-stage.css";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
} from "react";
import { ArrowUpRight, Smartphone, Star } from "lucide-react";
import {
  AppleLogo,
  ClaudeLogo,
  GeminiLogo,
  GitHubLogo,
  OpenAiLogo,
} from "./BrandIcons.tsx";
import { RealBotAvatar, V4_BOT_ROSTER, type DemoBot } from "./RealAvatars.tsx";
import { useFlagshipModels, type FlagshipLineup } from "../config/models.ts";
import { SITE_CONFIG, type LiveSiteData } from "../config/site.ts";
import { useIsMobile } from "../hooks/useIsMobile.ts";
import type { Lang } from "../i18n/useLang.ts";
import type { ThreePaceShape } from "../lib/avatarTokens.ts";

export interface HeroRockStageProps {
  lang: Lang;
  siteData: LiveSiteData;
  onDownloadMac: () => void;
  onOpenTestFlight: () => void;
}

type StageMode = "rock" | "focus";
type PokeKind = "spin" | "nod" | "bounce";
type ModelBrand = "claude" | "openai" | "gemini" | "grok";
type ModelKey = keyof Pick<FlagshipLineup, "claude" | "claudeFast" | "openai" | "gemini" | "grok">;
type FocusBotState = "working" | "thinking" | "searching" | "approval" | "writing";

interface HeroBotMember extends Pick<DemoBot, "id" | "avatarShape" | "avatarColor"> {
  name: string;
  brand: ModelBrand;
  modelKey: ModelKey;
  focusState: FocusBotState;
  lineZh: string;
  lineEn: string;
  /** Negative phase offset (ms) within the 1034ms (~116 BPM) groove cycle */
  rockDelayMs: number;
  /** Alternating left/right sway direction */
  rockDir: 1 | -1;
}

interface PlacedDesktopBot {
  member: HeroBotMember;
  size: number;
  xPct: number;
  yCss: string;
  tiltDeg: number;
  zIndex: number;
  waveOrderX: number;
}

interface PlacedMobileBot {
  member: HeroBotMember;
  size: number;
  xCss: string;
  yCss: string;
  tiltDeg: number;
  zIndex: number;
  waveOrderX: number;
}

interface PokeEntry {
  key: number;
  kind: PokeKind;
}

function fromRoster(
  shape: ThreePaceShape,
  override: Omit<HeroBotMember, "id" | "avatarShape" | "avatarColor"> & { color?: string },
): HeroBotMember {
  const base = V4_BOT_ROSTER[shape];
  return {
    id: `hero-${shape}`,
    avatarShape: base.avatarShape,
    avatarColor: override.color ?? base.avatarColor,
    name: override.name,
    brand: override.brand,
    modelKey: override.modelKey,
    focusState: override.focusState,
    lineZh: override.lineZh,
    lineEn: override.lineEn,
    rockDelayMs: override.rockDelayMs,
    rockDir: override.rockDir,
  };
}

/* ── 14 Authentic V4 3D Members (Workspace & File Hosting Story) ── */
const HERO_BOTS = {
  // 4 Title-flanking peekers (desktop wide margins; top 3 also peek on mobile)
  star: fromRoster("star", {
    name: "Arena",
    brand: "gemini",
    modelKey: "gemini",
    focusState: "searching",
    lineZh: "已在真实项目里对比 3 个模型，筛出最稳的文档改写方案",
    lineEn: "Blind-tested 3 models on your real files to pick the cleanest edit",
    rockDelayMs: -120,
    rockDir: 1,
  }),
  birdie: fromRoster("birdie", {
    name: "Reviewer",
    brand: "openai",
    modelKey: "openai",
    focusState: "searching",
    lineZh: "在 v0.5-release-plan.md 标出 2 处原位 Diff，等你逐块确认",
    lineEn: "Proposed 2 inline hunk diffs in v0.5-release-plan.md for review",
    rockDelayMs: -410,
    rockDir: -1,
  }),
  clover: fromRoster("clover", {
    name: "Vault",
    brand: "claude",
    modelKey: "claude",
    focusState: "approval",
    lineZh: "已为写前操作拍下 v12 快照，文件落盘 ~/.3pace/objects",
    lineEn: "Captured pre-write snapshot v12 under ~/.3pace/objects",
    rockDelayMs: -680,
    rockDir: 1,
  }),
  candy: fromRoster("candy", {
    name: "Release",
    brand: "openai",
    modelKey: "openai",
    focusState: "working",
    lineZh: "发布计划与变更日志已核对一致，等待本人放行同步",
    lineEn: "Release notes verified against hosted specs—ready for sign-off",
    rockDelayMs: -260,
    rockDir: -1,
  }),

  // 4 Foreground Heroes (76–88px desktop)
  rocket: fromRoster("rocket", {
    name: "Architect",
    brand: "claude",
    modelKey: "claude",
    focusState: "working",
    lineZh: "刚在代码 Worktree 补齐按块写入与单测，原位 Diff 已就绪",
    lineEn: "Prepared atomic blob-store patch & tests in an isolated worktree",
    rockDelayMs: -80,
    rockDir: 1,
  }),
  planet: fromRoster("planet", {
    color: "#1084FE",
    name: "Sync",
    brand: "gemini",
    modelKey: "gemini",
    focusState: "working",
    lineZh: "已把变更块经 Iroh P2P 加密直传给队友和 iPhone，0B 经云端",
    lineEn: "Delta-synced encrypted file chunks over Iroh P2P with 0B cloud transit",
    rockDelayMs: -540,
    rockDir: -1,
  }),
  penguin: fromRoster("penguin", {
    name: "Sheet Ops",
    brand: "openai",
    modelKey: "openai",
    focusState: "working",
    lineZh: "核对完预算表 18 条跨表公式，已标出单元格幽灵 Diff",
    lineEn: "Audited 18 cross-sheet formulas with cell-level ghost diffs",
    rockDelayMs: -330,
    rockDir: 1,
  }),
  bear: fromRoster("bear", {
    name: "Sentinel",
    brand: "claude",
    modelKey: "claudeFast",
    focusState: "approval",
    lineZh: "共享项目写入已触发写前护栏，明确标出改动范围等你拍板",
    lineEn: "Paused shared-project write—exact scope shown for your sign-off",
    rockDelayMs: -760,
    rockDir: -1,
  }),

  // 5 Midground Musicians (56–66px desktop)
  puffer: fromRoster("puffer", {
    name: "PDF Reader",
    brand: "gemini",
    modelKey: "gemini",
    focusState: "searching",
    lineZh: "读完 18 页合同 PDF，带精确页码引用抽出报价表",
    lineEn: "Parsed 18-page contract PDF with page-cited table extraction",
    rockDelayMs: -200,
    rockDir: -1,
  }),
  mochi: fromRoster("mochi", {
    name: "Docs",
    brand: "openai",
    modelKey: "openai",
    focusState: "writing",
    lineZh: "紧跟你的手动修改，按块补齐中英双语发布说明",
    lineEn: "Followed your manual edit with block-level bilingual release notes",
    rockDelayMs: -610,
    rockDir: 1,
  }),
  bunny: fromRoster("bunny", {
    name: "Designer",
    brand: "claude",
    modelKey: "claude",
    focusState: "writing",
    lineZh: "在矢量画布生成 375px 手机对照画板，每个图层均可手调",
    lineEn: "Generated a live-editable 375px vector artboard side by side",
    rockDelayMs: -470,
    rockDir: -1,
  }),
  ghost: fromRoster("ghost", {
    name: "Debugger",
    brand: "grok",
    modelKey: "grok",
    focusState: "thinking",
    lineZh: "把终端报错行直接装进上下文胶囊，定位到竞态锁缺口",
    lineEn: "Attached terminal stack trace pill and isolated the race condition",
    rockDelayMs: -840,
    rockDir: 1,
  }),
  crown: fromRoster("crown", {
    name: "Slides",
    brand: "openai",
    modelKey: "openai",
    focusState: "thinking",
    lineZh: "从托管文档生成 12 页矢量幻灯片，支持逐页勾选采纳",
    lineEn: "Turned hosted docs into 12 vector slides with per-slide diff review",
    rockDelayMs: -150,
    rockDir: -1,
  }),

  // 1 Background Edge (46–50px desktop)
  onigiri: fromRoster("onigiri", {
    name: "Director",
    brand: "grok",
    modelKey: "grok",
    focusState: "working",
    lineZh: "通过 Whisper 逐字稿裁掉 6 处停顿气口并生成双语字幕",
    lineEn: "Trimmed 6 pauses via Whisper transcript and synced bilingual captions",
    rockDelayMs: -390,
    rockDir: 1,
  }),
} as const;

/* ── Desktop Freeform Choreography (4 Margin Peekers + 10 Stage) ── */
const DESKTOP_PEEKERS: readonly PlacedDesktopBot[] = [
  { member: HERO_BOTS.star, size: 48, xPct: 6.5, yCss: "56px", tiltDeg: -7, zIndex: 2, waveOrderX: 3 },
  { member: HERO_BOTS.clover, size: 44, xPct: 11.5, yCss: "212px", tiltDeg: 6, zIndex: 2, waveOrderX: 8 },
  { member: HERO_BOTS.birdie, size: 50, xPct: 93.5, yCss: "66px", tiltDeg: 7, zIndex: 2, waveOrderX: 95 },
  { member: HERO_BOTS.candy, size: 44, xPct: 88.5, yCss: "218px", tiltDeg: -6, zIndex: 2, waveOrderX: 90 },
];

const DESKTOP_STAGE_BOTS: readonly PlacedDesktopBot[] = [
  { member: HERO_BOTS.onigiri, size: 48, xPct: 7, yCss: "36%", tiltDeg: -7, zIndex: 1, waveOrderX: 7 },
  { member: HERO_BOTS.puffer, size: 64, xPct: 16, yCss: "66%", tiltDeg: 6, zIndex: 2, waveOrderX: 16 },
  { member: HERO_BOTS.mochi, size: 62, xPct: 24, yCss: "26%", tiltDeg: -5, zIndex: 2, waveOrderX: 24 },
  { member: HERO_BOTS.rocket, size: 86, xPct: 33, yCss: "64%", tiltDeg: -4, zIndex: 4, waveOrderX: 33 },
  { member: HERO_BOTS.ghost, size: 58, xPct: 43, yCss: "22%", tiltDeg: 7, zIndex: 2, waveOrderX: 43 },
  { member: HERO_BOTS.planet, size: 84, xPct: 52, yCss: "72%", tiltDeg: 3, zIndex: 4, waveOrderX: 52 },
  { member: HERO_BOTS.crown, size: 64, xPct: 62, yCss: "34%", tiltDeg: -6, zIndex: 3, waveOrderX: 62 },
  { member: HERO_BOTS.penguin, size: 80, xPct: 72, yCss: "68%", tiltDeg: 5, zIndex: 4, waveOrderX: 72 },
  { member: HERO_BOTS.bunny, size: 60, xPct: 82, yCss: "28%", tiltDeg: -8, zIndex: 2, waveOrderX: 82 },
  { member: HERO_BOTS.bear, size: 78, xPct: 91, yCss: "60%", tiltDeg: 4, zIndex: 4, waveOrderX: 91 },
];

const MOBILE_LIVE_IDS = new Set<string>([HERO_BOTS.rocket.id, HERO_BOTS.planet.id]);

/* ── Dedicated Mobile Choreography (2 Edge Peekers + 6 Freeform) ─── */
const MOBILE_TOP_PEEKERS: readonly PlacedMobileBot[] = [
  { member: HERO_BOTS.birdie, size: 42, xCss: "24px", yCss: "24px", tiltDeg: -7, zIndex: 2, waveOrderX: 10 },
  { member: HERO_BOTS.clover, size: 36, xCss: "88px", yCss: "30px", tiltDeg: 6, zIndex: 2, waveOrderX: 34 },
];

const MOBILE_STAGE_BOTS: readonly PlacedMobileBot[] = [
  { member: HERO_BOTS.mochi, size: 52, xCss: "12%", yCss: "36%", tiltDeg: -7, zIndex: 2, waveOrderX: 12 },
  { member: HERO_BOTS.planet, size: 68, xCss: "26%", yCss: "72%", tiltDeg: 5, zIndex: 3, waveOrderX: 26 },
  { member: HERO_BOTS.bunny, size: 46, xCss: "43%", yCss: "20%", tiltDeg: 8, zIndex: 1, waveOrderX: 43 },
  { member: HERO_BOTS.rocket, size: 74, xCss: "58%", yCss: "62%", tiltDeg: -4, zIndex: 4, waveOrderX: 58 },
  { member: HERO_BOTS.crown, size: 50, xCss: "78%", yCss: "26%", tiltDeg: -6, zIndex: 2, waveOrderX: 78 },
  { member: HERO_BOTS.bear, size: 60, xCss: "88%", yCss: "74%", tiltDeg: 6, zIndex: 3, waveOrderX: 88 },
];

const ROCK_POKE_KINDS: readonly PokeKind[] = ["bounce", "nod", "bounce", "spin", "nod"];
const ROCK_TWO_BEATS_MS = 1034; // 2 beats at ~116 BPM
const WAVE_DURATION_SPREAD_MS = 560;

function GrokGlyph({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="8.2" stroke="currentColor" strokeWidth="2.1" />
      <path d="M17.8 5.2L6.2 18.8" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  );
}

function ModelBrandIcon({ brand, size = 14 }: { brand: ModelBrand; size?: number }) {
  switch (brand) {
    case "claude":
      return <ClaudeLogo size={size} />;
    case "openai":
      return <OpenAiLogo size={size} />;
    case "gemini":
      return <GeminiLogo size={size} />;
    case "grok":
      return <GrokGlyph size={size} />;
  }
}

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState<boolean>(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return false;
    }
    return window.matchMedia(query).matches;
  });

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mql = window.matchMedia(query);
    setMatches(mql.matches);
    const onChange = (event: MediaQueryListEvent) => setMatches(event.matches);
    if (typeof mql.addEventListener === "function") {
      mql.addEventListener("change", onChange);
      return () => mql.removeEventListener("change", onChange);
    }
    mql.addListener(onChange);
    return () => mql.removeListener(onChange);
  }, [query]);

  return matches;
}

export function HeroRockStage({
  lang,
  siteData,
  onDownloadMac,
  onOpenTestFlight,
}: HeroRockStageProps) {
  const zh = lang === "zh";
  const models = useFlagshipModels();
  const isMobile = useIsMobile(768);
  const showDesktopPeekers = useMediaQuery("(min-width: 1121px)");
  const prefersReducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");

  const [mode, setMode] = useState<StageMode>(() => (prefersReducedMotion ? "focus" : "rock"));
  const [activeId, setActiveId] = useState<string>(HERO_BOTS.rocket.id);
  const [isInView, setIsInView] = useState<boolean>(true);
  const [isPageVisible, setIsPageVisible] = useState<boolean>(true);
  const [isWaving, setIsWaving] = useState<boolean>(false);
  const [waveHitIds, setWaveHitIds] = useState<Record<string, boolean>>({});
  const [celebrateIds, setCelebrateIds] = useState<Record<string, boolean>>({});
  const [pokes, setPokes] = useState<Record<string, PokeEntry>>({});

  const sectionRef = useRef<HTMLElement | null>(null);
  const lastHoverPokeRef = useRef<Record<string, number>>({});
  const lastRandomIdsRef = useRef<string[]>([]);
  const waveTimersRef = useRef<number[]>([]);

  useEffect(() => {
    if (prefersReducedMotion) {
      setMode("focus");
    }
  }, [prefersReducedMotion]);

  // Pause CSS groove & periodic pokes when scrolled out of viewport (0% CPU)
  useEffect(() => {
    const el = sectionRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) {
          setIsInView(entry.isIntersecting);
        }
      },
      { threshold: 0.04, rootMargin: "100px 0px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Also pause when tab is backgrounded
  useEffect(() => {
    if (typeof document === "undefined") return;
    const onVisChange = () => setIsPageVisible(!document.hidden);
    document.addEventListener("visibilitychange", onVisChange);
    return () => document.removeEventListener("visibilitychange", onVisChange);
  }, []);

  const effectiveMode: StageMode = prefersReducedMotion ? "focus" : mode;
  const isPlaying = isInView && isPageVisible && !prefersReducedMotion;

  const activeEntries = useMemo(() => {
    if (isMobile) {
      return [...MOBILE_TOP_PEEKERS, ...MOBILE_STAGE_BOTS];
    }
    return showDesktopPeekers
      ? [...DESKTOP_PEEKERS, ...DESKTOP_STAGE_BOTS]
      : [...DESKTOP_STAGE_BOTS];
  }, [isMobile, showDesktopPeekers]);

  const activeMembers = useMemo(
    () => activeEntries.map((entry) => entry.member),
    [activeEntries],
  );

  const activeMember = useMemo(
    () => activeMembers.find((m) => m.id === activeId) ?? HERO_BOTS.rocket,
    [activeMembers, activeId],
  );

  const triggerPoke = useCallback((id: string, kind: PokeKind) => {
    setPokes((prev) => ({
      ...prev,
      [id]: { key: (prev[id]?.key ?? 0) + 1, kind },
    }));
  }, []);

  const clearWaveTimers = useCallback(() => {
    for (const tid of waveTimersRef.current) {
      window.clearTimeout(tid);
    }
    waveTimersRef.current = [];
  }, []);

  useEffect(() => () => clearWaveTimers(), [clearWaveTimers]);

  // Periodic random 3D quaternion pokes in Rock mode (~116 BPM)
  useEffect(() => {
    if (effectiveMode !== "rock" || !isPlaying || isWaving) return;

    const subTimers: number[] = [];
    const intervalId = window.setInterval(() => {
      const pool = activeMembers.filter((m) => !lastRandomIdsRef.current.includes(m.id));
      const candidates = pool.length >= 2 ? pool : activeMembers;
      const count = !isMobile && Math.random() < 0.45 ? 2 : 1;
      const chosen: HeroBotMember[] = [];
      const used = new Set<string>();

      for (let i = 0; i < count && used.size < candidates.length; i++) {
        const pick = candidates[Math.floor(Math.random() * candidates.length)]!;
        if (!used.has(pick.id)) {
          used.add(pick.id);
          chosen.push(pick);
        }
      }

      lastRandomIdsRef.current = chosen.map((m) => m.id);

      chosen.forEach((member, idx) => {
        const kind = ROCK_POKE_KINDS[Math.floor(Math.random() * ROCK_POKE_KINDS.length)]!;
        if (idx === 0) {
          triggerPoke(member.id, kind);
        } else {
          const tid = window.setTimeout(() => triggerPoke(member.id, kind), 130);
          subTimers.push(tid);
        }
      });
    }, ROCK_TWO_BEATS_MS);

    return () => {
      window.clearInterval(intervalId);
      for (const tid of subTimers) {
        window.clearTimeout(tid);
      }
    };
  }, [effectiveMode, isPlaying, isWaving, isMobile, activeMembers, triggerPoke]);

  const handleBotPointerEnter = useCallback(
    (member: HeroBotMember, event: PointerEvent<HTMLButtonElement>) => {
      setActiveId(member.id);
      if (event.pointerType !== "mouse" || !isPlaying) return;
      const now = Date.now();
      const last = lastHoverPokeRef.current[member.id] ?? 0;
      if (now - last < 280) return;
      lastHoverPokeRef.current[member.id] = now;
      triggerPoke(member.id, "spin");
    },
    [isPlaying, triggerPoke],
  );

  const handleBotClick = useCallback(
    (member: HeroBotMember) => {
      setActiveId(member.id);
      if (!isPlaying) return;
      lastHoverPokeRef.current[member.id] = Date.now();
      triggerPoke(member.id, "spin");
    },
    [isPlaying, triggerPoke],
  );

  const handleWaveTrigger = useCallback(() => {
    clearWaveTimers();
    if (!isPlaying) return;

    setIsWaving(true);
    setWaveHitIds({});
    setCelebrateIds({});

    const sorted = [...activeEntries].sort((a, b) => a.waveOrderX - b.waveOrderX);
    const minX = sorted[0]?.waveOrderX ?? 0;
    const maxX = sorted[sorted.length - 1]?.waveOrderX ?? 100;
    const span = Math.max(1, maxX - minX);
    let maxDelay = 0;

    sorted.forEach((entry) => {
      const delay = Math.round(((entry.waveOrderX - minX) / span) * WAVE_DURATION_SPREAD_MS);
      if (delay > maxDelay) maxDelay = delay;

      const startTimer = window.setTimeout(() => {
        setWaveHitIds((prev) => ({ ...prev, [entry.member.id]: true }));
        setCelebrateIds((prev) => ({ ...prev, [entry.member.id]: true }));
        triggerPoke(entry.member.id, "spin");

        const jumpEndTimer = window.setTimeout(() => {
          setWaveHitIds((prev) => {
            if (!prev[entry.member.id]) return prev;
            const next = { ...prev };
            delete next[entry.member.id];
            return next;
          });
        }, 700);
        waveTimersRef.current.push(jumpEndTimer);

        const celebrateEndTimer = window.setTimeout(() => {
          setCelebrateIds((prev) => {
            if (!prev[entry.member.id]) return prev;
            const next = { ...prev };
            delete next[entry.member.id];
            return next;
          });
        }, 1240);
        waveTimersRef.current.push(celebrateEndTimer);
      }, delay);

      waveTimersRef.current.push(startTimer);
    });

    const finishTimer = window.setTimeout(() => {
      setIsWaving(false);
    }, maxDelay + 1300);
    waveTimersRef.current.push(finishTimer);
  }, [clearWaveTimers, isPlaying, activeEntries, triggerPoke]);

  const renderBotButton = (opts: {
    member: HeroBotMember;
    size: number;
    tiltDeg: number;
    slotClassName: string;
    slotStyle: CSSProperties;
    isPeeker?: boolean;
    hidden?: boolean;
  }) => {
    const { member, size, tiltDeg, slotClassName, slotStyle, isPeeker = false, hidden = false } = opts;
    const isActive = member.id === activeMember.id;
    const isWaveHit = Boolean(waveHitIds[member.id]);
    const isCelebrating = Boolean(celebrateIds[member.id]);
    const poke = pokes[member.id];

    const botState = prefersReducedMotion
      ? "happy"
      : isCelebrating
        ? "celebrate"
        : effectiveMode === "focus"
          ? member.focusState
          : "idle";

    const shadowW = Math.max(22, Math.round(size * 0.58));
    const shadowH = Math.max(6, Math.round(size * 0.12));

    const isMobileHeroLive =
      !isMobile || MOBILE_LIVE_IDS.has(member.id) || isActive || isWaveHit || isCelebrating;
    const avatarPlaying = isPlaying && !hidden && isMobileHeroLive;

    const btnStyle = {
      ...slotStyle,
      "--rock-delay": `${member.rockDelayMs}ms`,
      "--rock-dir": member.rockDir,
      "--rest-rot": `${tiltDeg}deg`,
      "--shadow-w": `${shadowW}px`,
      "--shadow-h": `${shadowH}px`,
    } as CSSProperties;

    return (
      <button
        key={member.id}
        type="button"
        className={`rock-bot-btn ${slotClassName}${isPeeker ? " rock-bot-btn--peeker" : ""}${isActive ? " is-active" : ""}${isWaveHit ? " is-wave-hit" : ""}${!isMobileHeroLive ? " is-mobile-calm" : ""}`}
        style={btnStyle}
        tabIndex={hidden ? -1 : 0}
        aria-hidden={hidden || undefined}
        aria-pressed={isActive}
        aria-label={`${member.name} · ${models[member.modelKey]} — ${zh ? member.lineZh : member.lineEn}`}
        onPointerEnter={(e) => handleBotPointerEnter(member, e)}
        onClick={() => handleBotClick(member)}
        onFocus={() => setActiveId(member.id)}
      >
        <span className="rock-bot-figure">
          <span className="rock-bot-tilt">
            <span className="rock-bot-mover">
              <RealBotAvatar
                bot={member}
                size={size}
                state={botState}
                followPointer={avatarPlaying && !isMobile}
                interactive={false}
                playing={avatarPlaying}
                pokeKey={poke?.key}
                pokeKind={poke?.kind ?? "spin"}
              />
            </span>
          </span>
          <span className="rock-bot-shadow" aria-hidden="true" />
        </span>
      </button>
    );
  };

  const activeModelLabel = models[activeMember.modelKey];

  return (
    <section
      ref={sectionRef}
      className="rh-section"
      data-mode={effectiveMode}
      data-paused={isPlaying ? "false" : "true"}
      data-reduced={prefersReducedMotion ? "true" : "false"}
      aria-label={zh ? "3pace 首屏与 3D 成员舞台" : "3pace Hero and 3D Agent Stage"}
    >
      {isMobile ? (
        /* ═══════════════════════════════════════════════════════════
           NATIVE MOBILE FIRST-SCREEN (375px – 430px)
           ═══════════════════════════════════════════════════════════ */
        <div className="rh-mobile">
          {/* 3 Playful Staggered V4 Peekers in Top Whitespace */}
          <div className="rh-m-peekers">
            {MOBILE_TOP_PEEKERS.map((item) =>
              renderBotButton({
                member: item.member,
                size: item.size,
                tiltDeg: item.tiltDeg,
                slotClassName: "rh-m-peeker-slot",
                slotStyle: {
                  "--bot-x": item.xCss,
                  "--bot-y": item.yCss,
                  "--bot-z": item.zIndex,
                } as CSSProperties,
                isPeeker: true,
              }),
            )}
          </div>

          {/* Left-Aligned Minimalist Editorial Copy */}
          <div className="rh-m-eyebrow">
            <span className="rh-version-tag">{siteData.release.version}</span>
            <span>{zh ? "本地文件托管 · 多模型 AI 团队" : "Local File Vault · Multi-Model Team"}</span>
          </div>

          <h1 className="rh-m-title">
            {zh ? (
              <>
                你的文件与 AI 团队，
                <br />
                住在一起。
              </>
            ) : (
              <>
                Your files and AI team,
                <br />
                living together locally.
              </>
            )}
          </h1>

          <p className="rh-m-subtitle">
            {zh
              ? "把文件托管在本机，自己直接编辑，或选中片段让多模型 AI 原位给出 Diff，审阅后加密同步。"
              : "Host files locally, edit them yourself, or ask your multi-model AI team for inline diffs you review and sync over P2P."}
          </p>

          {/* Mobile-First CTA: 1 Full-Width Primary + Ultra-Light Secondary Links */}
          <div className="rh-m-actions">
            <button type="button" className="rh-m-primary-cta" onClick={onOpenTestFlight}>
              <Smartphone size={17} aria-hidden="true" />
              <span>{zh ? "加入 iOS TestFlight" : "Join iOS TestFlight"}</span>
            </button>

            <div className="rh-m-sub-links">
              <button type="button" className="rh-m-text-link" onClick={onDownloadMac}>
                <AppleLogo size={14} />
                <span>{zh ? "macOS (.dmg)" : "macOS (.dmg)"}</span>
              </button>

              <span className="rh-m-link-sep" aria-hidden="true">
                ·
              </span>

              <a href="./editors.html" className="rh-m-text-link">
                <span>{zh ? "9 大编辑器" : "9 Editors"}</span>
                <ArrowUpRight size={13} aria-hidden="true" />
              </a>

              <span className="rh-m-link-sep" aria-hidden="true">
                ·
              </span>

              <a
                href={SITE_CONFIG.githubUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="rh-m-text-link"
              >
                <GitHubLogo size={14} />
                <span>{siteData.stars.toLocaleString()}</span>
              </a>
            </div>
          </div>

          {/* Open Frameless 6-Bot Freeform Stage (Zero Grid, Zero Fixed Labels) */}
          <div
            className="rh-m-stage"
            role="group"
            aria-label={zh ? "3pace 3D 成员自由舞台" : "3pace 3D Agent Freeform Stage"}
          >
            {MOBILE_STAGE_BOTS.map((item) =>
              renderBotButton({
                member: item.member,
                size: item.size,
                tiltDeg: item.tiltDeg,
                slotClassName: "rock-scatter-slot",
                slotStyle: {
                  "--bot-x": item.xCss,
                  "--bot-y": item.yCss,
                  "--bot-z": item.zIndex,
                } as CSSProperties,
              }),
            )}
          </div>

          {/* Single-Line Frameless Live Status */}
          <div className="rh-m-caption-wrap" aria-live="polite">
            <div key={activeMember.id} className="rh-m-caption">
              <span
                className="rock-caption-dot"
                style={{ background: activeMember.avatarColor }}
                aria-hidden="true"
              />
              <span className="rock-caption-name">{activeMember.name}</span>
              <span className="rock-caption-model-icon">
                <ModelBrandIcon brand={activeMember.brand} size={13} />
              </span>
              <span className="rh-m-caption-line">
                {zh ? activeMember.lineZh : activeMember.lineEn}
              </span>
            </div>
          </div>

          {/* Compact Monochrome Rock / Wave Capsule Controls */}
          <div className="rh-m-controls">
            <div
              className="rock-mode-group"
              role="group"
              aria-label={zh ? "舞台动态模式" : "Stage motion mode"}
            >
              <button
                type="button"
                className={`rock-pill${effectiveMode === "rock" ? " is-selected" : ""}`}
                aria-pressed={effectiveMode === "rock"}
                disabled={prefersReducedMotion}
                onClick={() => setMode("rock")}
              >
                <span className="rock-control-glyph" aria-hidden="true">
                  ♫
                </span>
                <span>{zh ? "Rock" : "Rock"}</span>
              </button>

              <button
                type="button"
                className={`rock-pill${effectiveMode === "focus" ? " is-selected" : ""}`}
                aria-pressed={effectiveMode === "focus"}
                onClick={() => setMode("focus")}
              >
                <span className="rock-control-dot" aria-hidden="true" />
                <span>{zh ? "专注" : "Focus"}</span>
              </button>
            </div>

            <button
              type="button"
              className={`rock-pill rock-pill--wave${isWaving ? " is-waving" : ""}`}
              disabled={prefersReducedMotion}
              onClick={handleWaveTrigger}
            >
              <span>{zh ? "全员 Wave" : "Wave"}</span>
            </button>
          </div>
        </div>
      ) : (
        /* ═══════════════════════════════════════════════════════════
           DESKTOP UNIFIED PURE-WHITE HERO + 14-BOT SCATTERED STAGE
           ═══════════════════════════════════════════════════════════ */
        <div className="rh-desktop">
          {/* Headline + CTA Block with 4 Wide-Margin Peeking Bots */}
          <div className="rh-head-wrap">
            <div className="rh-peekers" aria-hidden={!showDesktopPeekers || undefined}>
              {DESKTOP_PEEKERS.map((item) =>
                renderBotButton({
                  member: item.member,
                  size: item.size,
                  tiltDeg: item.tiltDeg,
                  slotClassName: "rh-peeker-slot",
                  slotStyle: {
                    "--bot-x": `${item.xPct}%`,
                    "--bot-y": item.yCss,
                    "--bot-z": item.zIndex,
                  } as CSSProperties,
                  isPeeker: true,
                  hidden: !showDesktopPeekers,
                }),
              )}
            </div>

            <div className="rh-copy">
              <div className="rh-eyebrow">
                <span className="rh-version-tag">{siteData.release.version}</span>
                <span>
                  {zh
                    ? "本地文件托管 · 专业编辑器 · 多模型 AI 团队"
                    : "Local File Vault · Pro Editors · Multi-Model AI Team"}
                </span>
              </div>

              <h1 className="rh-title">
                {zh ? (
                  <>
                    你的文件与 AI 团队，
                    <br />
                    住在一起。
                  </>
                ) : (
                  <>
                    Your files and AI team,
                    <br />
                    living together locally.
                  </>
                )}
              </h1>

              <p className="rh-subtitle">
                {zh
                  ? "文件默认托管在本机，自己直接编辑，或框选片段交给不同模型的 AI 成员原位给出 Diff——由你逐块确认，经 Iroh P2P 加密同步。"
                  : "Keep files hosted locally on your Mac. Edit them directly or let Claude, GPT, Gemini & Grok propose inline diffs—reviewed hunk by hunk and synced over encrypted P2P."}
              </p>

              <div className="rh-cta-row">
                <button
                  type="button"
                  className="rh-cta rh-cta--primary"
                  onClick={onDownloadMac}
                >
                  <AppleLogo size={16} />
                  <span>{zh ? "下载 macOS 版 (.dmg)" : "Download for macOS (.dmg)"}</span>
                </button>

                <button
                  type="button"
                  className="rh-cta rh-cta--secondary"
                  onClick={onOpenTestFlight}
                >
                  <Smartphone size={16} aria-hidden="true" />
                  <span>{zh ? "iOS TestFlight" : "iOS TestFlight"}</span>
                </button>

                <a href="./editors.html" className="rh-cta rh-cta--secondary">
                  <span>{zh ? "探索 9 大编辑器" : "Explore 9 Editors"}</span>
                  <ArrowUpRight size={15} aria-hidden="true" />
                </a>

                <a
                  href={SITE_CONFIG.githubUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rh-cta rh-cta--secondary rh-cta--github"
                  aria-label={`GitHub ${siteData.stars.toLocaleString()} Stars`}
                >
                  <GitHubLogo size={15} />
                  <Star size={14} fill="currentColor" className="rh-star-icon" aria-hidden="true" />
                  <span>{siteData.stars.toLocaleString()}</span>
                </a>
              </div>
            </div>
          </div>

          {/* 10-Bot Freeform Scattered Stage (3 Depth Tiers, Irregular Heights, Zero Grid) */}
          <div
            className="rock-free-stage"
            role="group"
            aria-label={zh ? "3pace 3D 成员群像舞台" : "3pace 3D Agent Ensemble Stage"}
          >
            {DESKTOP_STAGE_BOTS.map((item) =>
              renderBotButton({
                member: item.member,
                size: item.size,
                tiltDeg: item.tiltDeg,
                slotClassName: "rock-scatter-slot",
                slotStyle: {
                  "--bot-x": `${item.xPct}%`,
                  "--bot-y": item.yCss,
                  "--bot-z": item.zIndex,
                } as CSSProperties,
              }),
            )}
          </div>

          {/* Single Frameless Status Line (14.5px) */}
          <div className="rock-caption-wrap" aria-live="polite">
            <div key={activeMember.id} className="rock-caption">
              <span className="rock-caption-identity">
                <span
                  className="rock-caption-dot"
                  style={{ background: activeMember.avatarColor }}
                  aria-hidden="true"
                />
                <span className="rock-caption-name">{activeMember.name}</span>
                <span className="rock-caption-sep" aria-hidden="true">
                  ·
                </span>
                <span className="rock-caption-model">
                  <span className="rock-caption-model-icon">
                    <ModelBrandIcon brand={activeMember.brand} size={14} />
                  </span>
                  <span>{activeModelLabel}</span>
                </span>
              </span>
              <span className="rock-caption-sep" aria-hidden="true">
                —
              </span>
              <span className="rock-caption-line">
                {zh ? activeMember.lineZh : activeMember.lineEn}
              </span>
            </div>
          </div>

          {/* Ultra-Light Monochrome Control Bar */}
          <div className="rock-controls">
            <div
              className="rock-mode-group"
              role="group"
              aria-label={zh ? "舞台动态模式" : "Stage motion mode"}
            >
              <button
                type="button"
                className={`rock-pill${effectiveMode === "rock" ? " is-selected" : ""}`}
                aria-pressed={effectiveMode === "rock"}
                disabled={prefersReducedMotion}
                onClick={() => setMode("rock")}
              >
                <span className="rock-control-glyph" aria-hidden="true">
                  ♫
                </span>
                <span>{zh ? "Rock 律动" : "Rock Groove"}</span>
              </button>

              <button
                type="button"
                className={`rock-pill${effectiveMode === "focus" ? " is-selected" : ""}`}
                aria-pressed={effectiveMode === "focus"}
                onClick={() => setMode("focus")}
              >
                <span className="rock-control-dot" aria-hidden="true" />
                <span>{zh ? "专注协作" : "Focus Mode"}</span>
              </button>
            </div>

            <button
              type="button"
              className={`rock-pill rock-pill--wave${isWaving ? " is-waving" : ""}`}
              disabled={prefersReducedMotion}
              onClick={handleWaveTrigger}
            >
              <span>{zh ? "全员起跳 Wave" : "Stadium Wave"}</span>
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
