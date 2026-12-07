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
import { ClaudeLogo, GeminiLogo, OpenAiLogo } from "./BrandIcons.tsx";
import { RealBotAvatar, type DemoBot } from "./RealAvatars.tsx";
import { useFlagshipModels, type FlagshipLineup } from "../config/models.ts";
import type { Lang } from "../i18n/useLang.ts";
import type { ThreePaceShape } from "../lib/avatarTokens.ts";

type StageMode = "rock" | "focus";
type PokeKind = "spin" | "nod" | "bounce";
type ModelBrand = "claude" | "openai" | "gemini" | "grok";
type ModelKey = keyof Pick<FlagshipLineup, "claude" | "claudeFast" | "openai" | "gemini" | "grok">;
type FocusBotState = "working" | "thinking" | "searching" | "approval" | "writing";

interface RockMember extends Pick<DemoBot, "id" | "avatarShape" | "avatarColor"> {
  name: string;
  brand: ModelBrand;
  modelKey: ModelKey;
  focusState: FocusBotState;
  lineZh: string;
  lineEn: string;
  /** Negative phase offset (ms) within the 1034ms (116 BPM) groove cycle */
  rockDelayMs: number;
  /** Alternating left/right sway direction */
  rockDir: 1 | -1;
  /** Subtle vertical studio floor depth offset (px) */
  restY: number;
}

interface PokeEntry {
  key: number;
  kind: PokeKind;
}

const ROCK_MEMBERS: readonly RockMember[] = [
  /* ── Lead 8 (Shown on Mobile <= 768px & Desktop) ── */
  {
    id: "rock-architect",
    name: "Architect",
    avatarShape: "planet",
    avatarColor: "#6170F0",
    brand: "claude",
    modelKey: "claude",
    focusState: "working",
    lineZh: "正在给登录态加幂等锁，防止重放竞态",
    lineEn: "Adding an idempotency lock to auth refresh",
    rockDelayMs: -80,
    rockDir: 1,
    restY: 0,
  },
  {
    id: "rock-reviewer",
    name: "Reviewer",
    avatarShape: "cat",
    avatarColor: "#00897B",
    brand: "openai",
    modelKey: "openai",
    focusState: "working",
    lineZh: "42/42 并发边界单测通过，准备合并 PR",
    lineEn: "42/42 concurrency edge tests passed — ready to merge",
    rockDelayMs: -340,
    rockDir: -1,
    restY: -3,
  },
  {
    id: "rock-researcher",
    name: "Researcher",
    avatarShape: "starlet",
    avatarColor: "#FF6700",
    brand: "gemini",
    modelKey: "gemini",
    focusState: "searching",
    lineZh: "已读完 12 份架构文档，提炼出 3 个关键权衡",
    lineEn: "Read 12 architecture RFCs, distilled 3 key trade-offs",
    rockDelayMs: -610,
    rockDir: 1,
    restY: 1,
  },
  {
    id: "rock-sentinel",
    name: "Sentinel",
    avatarShape: "shield",
    avatarColor: "#181A22",
    brand: "claude",
    modelKey: "claudeFast",
    focusState: "approval",
    lineZh: "拦下高危 git push，等待本人确认放行",
    lineEn: "Paused git push --force — awaiting your sign-off",
    rockDelayMs: -210,
    rockDir: -1,
    restY: -2,
  },
  {
    id: "rock-designer",
    name: "Designer",
    avatarShape: "bunny",
    avatarColor: "#F06C94",
    brand: "claude",
    modelKey: "claude",
    focusState: "writing",
    lineZh: "刚调完纯白画布的微距光影与弹簧曲线",
    lineEn: "Tuned studio shadows and spring motion curves",
    rockDelayMs: -490,
    rockDir: 1,
    restY: 2,
  },
  {
    id: "rock-leadpm",
    name: "Lead PM",
    avatarShape: "crown",
    avatarColor: "#D9A600",
    brand: "openai",
    modelKey: "openai",
    focusState: "thinking",
    lineZh: "把本周 9 条用户反馈收敛成 2 个里程碑",
    lineEn: "Distilled 9 user notes into 2 crisp milestones",
    rockDelayMs: -760,
    rockDir: -1,
    restY: -2,
  },
  {
    id: "rock-triage",
    name: "Triage",
    avatarShape: "sprout",
    avatarColor: "#2F9E44",
    brand: "gemini",
    modelKey: "gemini",
    focusState: "searching",
    lineZh: "已过滤 148 条群聊噪音，仅置顶 2 条要事",
    lineEn: "Filtered 148 noisy pings — surfaced 2 urgent items",
    rockDelayMs: -140,
    rockDir: 1,
    restY: 1,
  },
  {
    id: "rock-debugger",
    name: "Debugger",
    avatarShape: "ghost",
    avatarColor: "#9159FE",
    brand: "grok",
    modelKey: "grok",
    focusState: "thinking",
    lineZh: "定位到 WebSocket 断线重连的内存泄漏点",
    lineEn: "Traced a memory leak in WebSocket reconnects",
    rockDelayMs: -420,
    rockDir: -1,
    restY: 0,
  },

  /* ── Extended 6 (Full 14-Member Desktop Ensemble) ── */
  {
    id: "rock-security",
    name: "Security",
    avatarShape: "diamond",
    avatarColor: "#1084FE",
    brand: "claude",
    modelKey: "claude",
    focusState: "approval",
    lineZh: "端到端 Iroh 密钥轮换完成，零明文落盘",
    lineEn: "Rotated E2E Iroh keys with zero plaintext stored",
    rockDelayMs: -690,
    rockDir: 1,
    restY: -3,
  },
  {
    id: "rock-docs",
    name: "Docs",
    avatarShape: "heart",
    avatarColor: "#FF5E7E",
    brand: "openai",
    modelKey: "openai",
    focusState: "writing",
    lineZh: "根据最新 PR 自动同步了双语 API 手册",
    lineEn: "Auto-updated bilingual API docs from the latest PR",
    rockDelayMs: -270,
    rockDir: -1,
    restY: 2,
  },
  {
    id: "rock-sync",
    name: "Sync",
    avatarShape: "cloud",
    avatarColor: "#00BCA6",
    brand: "gemini",
    modelKey: "gemini",
    focusState: "working",
    lineZh: "桌面端与 iPhone 伴侣端已完成增量同步",
    lineEn: "Delta-synced desktop state to iPhone companion",
    rockDelayMs: -540,
    rockDir: 1,
    restY: -1,
  },
  {
    id: "rock-perf",
    name: "Perf Ops",
    avatarShape: "flame",
    avatarColor: "#FF8466",
    brand: "grok",
    modelKey: "grok",
    focusState: "working",
    lineZh: "把首屏渲染帧耗时从 24ms 压到 6.8ms",
    lineEn: "Cut first-paint frame time from 24ms to 6.8ms",
    rockDelayMs: -830,
    rockDir: -1,
    restY: 1,
  },
  {
    id: "rock-data",
    name: "Data",
    avatarShape: "acorn",
    avatarColor: "#936439",
    brand: "gemini",
    modelKey: "gemini",
    focusState: "searching",
    lineZh: "正在比对盲测榜单 1,240 场匿名对战胜率",
    lineEn: "Benchmarking 1,240 Blind Arena head-to-head runs",
    rockDelayMs: -170,
    rockDir: 1,
    restY: -2,
  },
  {
    id: "rock-release",
    name: "Release",
    avatarShape: "flower",
    avatarColor: "#B04CD6",
    brand: "claude",
    modelKey: "claudeFast",
    focusState: "working",
    lineZh: "macOS arm64 公证签名就绪，静候发布",
    lineEn: "macOS arm64 notarization signed — ready to ship",
    rockDelayMs: -460,
    rockDir: -1,
    restY: 0,
  },
];

// Verify all 14 shapes are valid ThreePaceShape tokens at compile time
const _shapeCheck: readonly ThreePaceShape[] = ROCK_MEMBERS.map((m) => m.avatarShape);
void _shapeCheck;

const ROCK_POKE_KINDS: readonly PokeKind[] = ["bounce", "nod", "bounce", "spin", "nod"];
const ROCK_TWO_BEATS_MS = 1034; // 2 beats at ~116 BPM (517ms / beat)
const WAVE_STEP_MS = 65;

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
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, [query]);

  return matches;
}

export function HeroRockStage({ lang }: { lang: Lang }) {
  const zh = lang === "zh";
  const models = useFlagshipModels();

  const isMobile = useMediaQuery("(max-width: 768px)");
  const isTablet = useMediaQuery("(max-width: 1024px)");
  const prefersReducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");

  const [mode, setMode] = useState<StageMode>(() => (prefersReducedMotion ? "focus" : "rock"));
  const [activeId, setActiveId] = useState<string>(ROCK_MEMBERS[0]!.id);
  const [isInView, setIsInView] = useState<boolean>(true);
  const [isPageVisible, setIsPageVisible] = useState<boolean>(true);
  const [isWaving, setIsWaving] = useState<boolean>(false);
  const [waveHitIds, setWaveHitIds] = useState<Record<string, boolean>>({});
  const [celebrateIds, setCelebrateIds] = useState<Record<string, boolean>>({});
  const [pokes, setPokes] = useState<Record<string, PokeEntry>>({});

  const stageRef = useRef<HTMLElement | null>(null);
  const lastHoverPokeRef = useRef<Record<string, number>>({});
  const lastRandomIdsRef = useRef<string[]>([]);
  const waveTimersRef = useRef<number[]>([]);

  // Sync default mode when reduced motion preference toggles
  useEffect(() => {
    if (prefersReducedMotion) {
      setMode("focus");
    }
  }, [prefersReducedMotion]);

  // Pause completely when scrolled out of viewport (CPU -> 0%)
  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) {
          setIsInView(entry.isIntersecting);
        }
      },
      { threshold: 0.05, rootMargin: "100px 0px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Also pause when browser tab is backgrounded
  useEffect(() => {
    if (typeof document === "undefined") return;
    const onVisChange = () => setIsPageVisible(!document.hidden);
    document.addEventListener("visibilitychange", onVisChange);
    return () => document.removeEventListener("visibilitychange", onVisChange);
  }, []);

  const visibleMembers = useMemo(
    () => (isMobile ? ROCK_MEMBERS.slice(0, 8) : ROCK_MEMBERS),
    [isMobile],
  );

  const avatarSize = isMobile ? 62 : isTablet ? 68 : 76;
  const effectiveMode: StageMode = prefersReducedMotion ? "focus" : mode;
  const isPlaying = isInView && isPageVisible && !prefersReducedMotion;

  const activeMember = useMemo(
    () => visibleMembers.find((m) => m.id === activeId) ?? visibleMembers[0]!,
    [visibleMembers, activeId],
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

  // Periodic random native 3D quaternion pokes in Rock mode (~116 BPM)
  useEffect(() => {
    if (effectiveMode !== "rock" || !isPlaying || isWaving) return;

    const subTimers: number[] = [];
    const intervalId = window.setInterval(() => {
      const pool = visibleMembers.filter((m) => !lastRandomIdsRef.current.includes(m.id));
      const candidates = pool.length >= 2 ? pool : visibleMembers;
      const count = Math.random() < 0.48 ? 2 : 1;
      const chosen: RockMember[] = [];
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
          // Slight 16th-note syncopation for the second member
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
  }, [effectiveMode, isPlaying, isWaving, visibleMembers, triggerPoke]);

  const handleBotPointerEnter = useCallback(
    (member: RockMember, event: PointerEvent<HTMLButtonElement>) => {
      setActiveId(member.id);
      // Avoid firing hover-poke on touch pointers (touch uses onClick cleanly)
      if (event.pointerType !== "mouse" || !isPlaying) return;
      const now = Date.now();
      const last = lastHoverPokeRef.current[member.id] ?? 0;
      if (now - last < 300) return;
      lastHoverPokeRef.current[member.id] = now;
      triggerPoke(member.id, "spin");
    },
    [isPlaying, triggerPoke],
  );

  const handleBotClick = useCallback(
    (member: RockMember) => {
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

    const cols = isMobile ? 4 : 7;
    let maxDelay = 0;

    visibleMembers.forEach((member, index) => {
      const col = index % cols;
      const row = Math.floor(index / cols);
      // 65ms left-to-right column stagger with a subtle 28ms row sweep
      const delay = col * WAVE_STEP_MS + row * 28;
      if (delay > maxDelay) maxDelay = delay;

      const startTimer = window.setTimeout(() => {
        setWaveHitIds((prev) => ({ ...prev, [member.id]: true }));
        setCelebrateIds((prev) => ({ ...prev, [member.id]: true }));
        triggerPoke(member.id, "spin");

        const jumpEndTimer = window.setTimeout(() => {
          setWaveHitIds((prev) => {
            if (!prev[member.id]) return prev;
            const next = { ...prev };
            delete next[member.id];
            return next;
          });
        }, 700);
        waveTimersRef.current.push(jumpEndTimer);

        const celebrateEndTimer = window.setTimeout(() => {
          setCelebrateIds((prev) => {
            if (!prev[member.id]) return prev;
            const next = { ...prev };
            delete next[member.id];
            return next;
          });
        }, 1260);
        waveTimersRef.current.push(celebrateEndTimer);
      }, delay);

      waveTimersRef.current.push(startTimer);
    });

    const finishTimer = window.setTimeout(() => {
      setIsWaving(false);
    }, maxDelay + 1320);
    waveTimersRef.current.push(finishTimer);
  }, [clearWaveTimers, isMobile, isPlaying, visibleMembers, triggerPoke]);

  const activeModelLabel = models[activeMember.modelKey];

  return (
    <section
      ref={stageRef}
      className="rock-stage"
      data-mode={effectiveMode}
      data-paused={isPlaying ? "false" : "true"}
      data-reduced={prefersReducedMotion ? "true" : "false"}
      aria-label={zh ? "3pace 3D 成员群像舞台" : "3pace 3D Agent Ensemble Stage"}
    >
      {/* 3D Sculpture Band Directly on Pure White Canvas */}
      <div className="rock-ensemble">
        {visibleMembers.map((member) => {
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

          const slotStyle = {
            "--rock-delay": `${member.rockDelayMs}ms`,
            "--rock-dir": member.rockDir,
            "--rest-y": `${member.restY}px`,
          } as CSSProperties;

          return (
            <button
              key={member.id}
              type="button"
              className={`rock-bot-slot${isActive ? " is-active" : ""}${isWaveHit ? " is-wave-hit" : ""}`}
              style={slotStyle}
              aria-pressed={isActive}
              aria-label={`${member.name} · ${models[member.modelKey]} — ${zh ? member.lineZh : member.lineEn}`}
              onPointerEnter={(e) => handleBotPointerEnter(member, e)}
              onClick={() => handleBotClick(member)}
              onFocus={() => setActiveId(member.id)}
            >
              <span className="rock-bot-figure">
                <span className="rock-bot-mover">
                  <RealBotAvatar
                    bot={member}
                    size={avatarSize}
                    state={botState}
                    followPointer={isPlaying}
                    interactive={false}
                    playing={isPlaying}
                    pokeKey={poke?.key}
                    pokeKind={poke?.kind ?? "spin"}
                  />
                </span>
                <span className="rock-bot-shadow" aria-hidden="true" />
              </span>

              <span className="rock-bot-role">
                <span
                  className="rock-bot-role-dot"
                  style={{ background: member.avatarColor }}
                  aria-hidden="true"
                />
                <span>{member.name}</span>
              </span>
            </button>
          );
        })}
      </div>

      {/* Frameless Live Caption Line (>= 14px, wraps naturally) */}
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

      {/* Ultra-Light Monochrome Control Pills */}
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
    </section>
  );
}
