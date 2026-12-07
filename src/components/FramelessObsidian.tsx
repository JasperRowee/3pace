import "../styles/frameless-dark-dl.css";
import { useEffect, useRef, useState, type MouseEvent, type RefObject } from "react";
import { Check, Eye, Minus, Plus, Shuffle, Trophy } from "lucide-react";
import { useFlagshipModels } from "../config/models.ts";
import { useIsMobile } from "../hooks/useIsMobile.ts";
import { useReveal } from "../hooks/useReveal.ts";
import type { Lang } from "../i18n/useLang.ts";
import { ClaudeLogo, GeminiLogo, OpenAiLogo } from "./BrandIcons.tsx";
import { RealBotAvatar, V4_BOT_ROSTER } from "./RealAvatars.tsx";

type BrandKey = "claude" | "chatgpt" | "gemini";

interface ArenaCandidate {
  id: string;
  brand: BrandKey;
  modelName: string;
  ttft: string;
  baseWinRate: number;
  zhHighlight: string;
  enHighlight: string;
  zhDetail: string;
  enDetail: string;
}

const SLOTS = ["A", "B", "C"] as const;

const SLOT_BOTS = [
  V4_BOT_ROSTER.ghost,
  V4_BOT_ROSTER.pumpkin,
  V4_BOT_ROSTER.candy,
] as const;

const SHUFFLE_PERMS: readonly (readonly [number, number, number])[] = [
  [0, 1, 2],
  [1, 2, 0],
  [2, 0, 1],
];

function BrandMark({ brand }: { brand: BrandKey }) {
  if (brand === "claude") return <ClaudeLogo size={15} />;
  if (brand === "chatgpt") return <OpenAiLogo size={15} />;
  return <GeminiLogo size={15} />;
}

export function FramelessObsidian({
  lang,
  atmosphereRef,
}: {
  lang: Lang;
  atmosphereRef: RefObject<HTMLElement | null>;
}) {
  const zh = lang === "zh";
  const isMobile = useIsMobile(768);
  const models = useFlagshipModels();
  const revealArena = useReveal(0.14);
  const revealMetrics = useReveal(0.14);
  const revealIndex = useReveal(0.12);

  const [revealed, setRevealed] = useState(false);
  const [roundIdx, setRoundIdx] = useState(0);
  const [selectedSlot, setSelectedSlot] = useState<number>(0);
  const [activeSlide, setActiveSlide] = useState<number>(0);
  const [openRowIdx, setOpenRowIdx] = useState<number | null>(null);

  const [pokeTick, setPokeTick] = useState(0);
  const [starPoke, setStarPoke] = useState(0);
  const [orbPoke, setOrbPoke] = useState(0);

  const railRef = useRef<HTMLDivElement | null>(null);
  const spinTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (spinTimerRef.current !== null) {
        window.clearTimeout(spinTimerRef.current);
      }
    };
  }, []);

  const triggerBotSpin = () => {
    if (spinTimerRef.current !== null) {
      window.clearTimeout(spinTimerRef.current);
    }
    spinTimerRef.current = window.setTimeout(() => {
      setPokeTick((n) => n + 1);
      spinTimerRef.current = null;
    }, 90);
  };

  const baseCandidates: readonly ArenaCandidate[] = [
    {
      id: "claude",
      brand: "claude",
      modelName: models.claude,
      ttft: "0.9s",
      baseWinRate: 95,
      zhHighlight: "给出幂等重连锁 + 指数退避，并附带完整竞态边界单元测试。",
      enHighlight:
        "Delivers an idempotent reconnect lock, exponential backoff, and race-condition unit tests.",
      zhDetail: "3 处状态机边界全覆盖 · 零多余改动",
      enDetail: "Covers all 3 state-machine edges · minimal diff",
    },
    {
      id: "openai",
      brand: "chatgpt",
      modelName: models.openai,
      ttft: "1.1s",
      baseWinRate: 93,
      zhHighlight: "精准定位心跳超时死锁与离线消息队列乱序问题，补丁可直接合并。",
      enHighlight:
        "Pinpoints heartbeat timeout deadlocks and offline queue reordering with a merge-ready patch.",
      zhDetail: "附带降级回滚策略 · 结构清晰",
      enDetail: "Includes rollback guard · clean structure",
    },
    {
      id: "gemini",
      brand: "gemini",
      modelName: models.gemini,
      ttft: "0.7s",
      baseWinRate: 91,
      zhHighlight: "0.7s 首字响应，跨 12 份历史提交提炼出最精简的同步协议修复。",
      enHighlight:
        "0.7s first token, synthesizing 12 historical commits into the leanest sync protocol fix.",
      zhDetail: "长上下文引用准确 · 极速出稿",
      enDetail: "Accurate long-context recall · fastest TTFT",
    },
  ];

  const perm = SHUFFLE_PERMS[roundIdx % SHUFFLE_PERMS.length]!;
  const orderedCandidates = perm.map((idx) => baseCandidates[idx]!);

  const scrollToSlide = (idx: number) => {
    const rail = railRef.current;
    setActiveSlide(idx);
    if (!rail) return;
    rail.scrollTo({
      left: idx * rail.clientWidth,
      behavior: "smooth",
    });
  };

  const handleRailScroll = () => {
    const rail = railRef.current;
    if (!rail || rail.clientWidth <= 0) return;
    const nextIdx = Math.max(
      0,
      Math.min(SLOTS.length - 1, Math.round(rail.scrollLeft / rail.clientWidth)),
    );
    if (nextIdx !== activeSlide) {
      setActiveSlide(nextIdx);
    }
  };

  const handleToggleReveal = () => {
    if (!revealed) {
      setRevealed(true);
      triggerBotSpin();
    } else {
      setRevealed(false);
      setRoundIdx((r) => (r + 1) % SHUFFLE_PERMS.length);
      setSelectedSlot(0);
      if (isMobile) {
        scrollToSlide(0);
      }
    }
  };

  const handleVoteSlot = (slotIdx: number) => {
    setSelectedSlot(slotIdx);
    if (!revealed) {
      setRevealed(true);
    }
    triggerBotSpin();
  };

  const handlePeekPoke = (
    e: MouseEvent<HTMLButtonElement>,
    bump: () => void,
  ) => {
    if (e.target === e.currentTarget || e.detail === 0) {
      bump();
    }
  };

  const metrics = [
    {
      figure: "95%+",
      label: zh ? "前缀缓存命中" : "Prefix Cache",
      desktopLabel: zh ? "前缀缓存命中" : "Prefix Cache Hit",
      desc: zh
        ? "自动分离静态系统提示与实时上下文，长会话与多模型群聊大幅降低 Token 消耗。"
        : "Splits static prompts from live context so long sessions and group threads stay fast and economical.",
    },
    {
      figure: "0B",
      label: zh ? "云端明文经过" : "Cloud Plaintext",
      desktopLabel: zh ? "云端明文经过" : "Cloud Plaintext",
      desc: zh
        ? "会话、密钥与审批全部本机落盘，Iroh 端到端加密直连，APNs 仅发送零明文唤醒信号。"
        : "Chats, keys, and approvals stay local with Iroh E2EE sync and zero-plaintext APNs wake pings.",
    },
    {
      figure: "MIT",
      label: zh ? "本地开源免费" : "Open Source",
      desktopLabel: zh ? "完全本地开源" : "Local Open Source",
      desc: zh
        ? "源码完全透明可审计，零厂商绑定、零中间商抽成，自带原生订阅或本机模型即可运行。"
        : "Transparent, auditable source with zero vendor lock-in and zero markup—bring your own subscriptions.",
    },
  ];

  const indexRows = [
    {
      num: "01",
      title: zh ? "全渠道 9 平台心跳降噪" : "9-Platform Heartbeat Triage",
      tag: zh ? "9 渠道聚合" : "9 Channels",
      desc: zh
        ? "聚合微信、飞书、Slack、Discord、Telegram、邮件等 9 大平台，定时心跳巡检滤除冗余噪音，只把需要你拍板的事项置顶呈现。"
        : "Unifies 9 channels—WeChat, Feishu, Slack, Discord, Telegram, Mail & more—running scheduled heartbeats that filter noise and surface only decisions.",
    },
    {
      num: "02",
      title: zh ? "技能 AST 静态安全审计" : "Skill AST Static Audit",
      tag: "AST Guard",
      desc: zh
        ? "安装第三方 Skill 前自动执行 AST 抽象语法树静态扫描，提前拦截隐蔽外传、越权文件读写与危险 Shell 拼接。"
        : "Runs static AST analysis before any third-party Skill installs—catching covert exfiltration, unsafe file access, and shell injection upfront.",
    },
    {
      num: "03",
      title: zh
        ? "Docs / Sheet / Board / Code IDE 一体化"
        : "Unified Docs, Sheet, Board & Code IDE",
      tag: zh ? "原生工作区" : "All-in-One",
      desc: zh
        ? "告别在聊天框与外部工具间反复粘贴——人与 Agent 在同一张桌面直接协作文档、数据表、看板与代码库。"
        : "Stop copy-pasting across tabs—humans and agents collaborate natively inside Docs, Sheets, Boards, and a live Code IDE in one workspace.",
    },
    {
      num: "04",
      title: zh ? "本地 SQLite WAL + Iroh P2P" : "Local SQLite WAL + Iroh P2P",
      tag: "~/.3pace",
      desc: zh
        ? "全部会话、知识与审计日志持久化于本地 SQLite WAL，配合 Iroh 端到端加密 P2P 直连，实现零中心服务器的跨端与团队同步。"
        : "Every session, doc, and audit log lives in local SQLite WAL, synced across devices and teammates over end-to-end encrypted Iroh P2P.",
    },
    {
      num: "05",
      title: zh ? "3 层零死锁权限护栏" : "3-Tier Zero-Deadlock Guardrails",
      tag: zh ? "多签审批" : "3-Tier Guard",
      desc: zh
        ? "只读放行、沙箱执行、高危多签三层解耦，支持 >= N 多人签批与超时安全回滚，既不越权一步，也绝不卡死工作流。"
        : "Decouples read-only, sandboxed, and privileged execution with >= N multi-sig approvals and timeout rollback—zero overreach, zero stalls.",
    },
    {
      num: "06",
      title: zh ? "原生 CLI 多引擎直连" : "Direct Native CLI Engines",
      tag: "BYO-Model",
      desc: zh
        ? `直接编排 ${models.claude}、${models.openai}、${models.gemini}、${models.grok} 原生 CLI 与本机模型，保留完整工具能力且零代理抽成。`
        : `Directly orchestrates ${models.claude}, ${models.openai}, ${models.gemini}, ${models.grok} native CLIs and local models with zero proxy markup.`,
    },
  ];

  const renderCandidate = (cand: ArenaCandidate, idx: number, mobileSlide: boolean) => {
    const slotLetter = SLOTS[idx]!;
    const slotBot = SLOT_BOTS[idx]!;
    const isWinner = selectedSlot === idx;
    const winRate = Math.min(99, cand.baseWinRate + (isWinner ? 3 : 0));

    return (
      <article
        key={`${roundIdx}-${cand.id}`}
        className={`${mobileSlide ? "fo-arena-slide" : "fo-arena-col"} ${isWinner ? "is-winner" : ""}`}
      >
        <div className="fo-col-header">
          <div className="fo-slot-avatar">
            <RealBotAvatar
              bot={slotBot}
              size={mobileSlide ? 40 : 42}
              state={revealed ? (isWinner ? "celebrate" : "happy") : "idle"}
              pokeKey={pokeTick}
              pokeKind="spin"
              interactive={true}
              playing={true}
            />
          </div>

          <div className={`fo-col-identity ${revealed ? "is-revealed" : ""}`}>
            {/* Blind Face */}
            <div className="fo-face fo-face-blind" aria-hidden={revealed}>
              <div className="fo-slot-group">
                <span className="fo-slot-tag">
                  {zh ? `候选 ${slotLetter}` : `Candidate ${slotLetter}`}
                </span>
                <span className="fo-slot-mask">
                  {zh ? "匿名模型" : "Anonymous"}
                </span>
              </div>
              <span className="fo-ttft">TTFT {cand.ttft}</span>
            </div>

            {/* Revealed Face */}
            <div className="fo-face fo-face-revealed" aria-hidden={!revealed}>
              <div className="fo-model-meta">
                <div className="fo-model-name-row">
                  <BrandMark brand={cand.brand} />
                  <span>{cand.modelName}</span>
                </div>
                <div className="fo-model-sub">
                  {zh ? `原候选 ${slotLetter}` : `Was Candidate ${slotLetter}`} · TTFT{" "}
                  {cand.ttft}
                </div>
              </div>
            </div>
          </div>
        </div>

        <p className="fo-arena-quote">
          {zh ? cand.zhHighlight : cand.enHighlight}
        </p>
        <p className="fo-arena-detail">
          {zh ? cand.zhDetail : cand.enDetail}
        </p>

        {/* Win-rate Hairline Progress */}
        <div
          className={`fo-winrate-wrap ${revealed ? "is-visible" : ""}`}
          aria-hidden={!revealed}
        >
          <div className="fo-winrate-head">
            <span>{zh ? "私有盲测胜率" : "Private Win Rate"}</span>
            <span className={`fo-winrate-pct ${isWinner ? "is-winner" : ""}`}>
              {winRate}%
            </span>
          </div>
          <div className="fo-winrate-track">
            <div
              className={`fo-winrate-fill ${isWinner ? "is-winner" : ""}`}
              style={{ width: revealed ? `${winRate}%` : "0%" }}
            />
          </div>
        </div>

        <div className="fo-col-foot">
          <button
            type="button"
            onClick={() => handleVoteSlot(idx)}
            className={`fo-vote-pill ${isWinner ? "is-winner" : ""}`}
            aria-pressed={isWinner}
          >
            {isWinner ? (
              <>
                {revealed ? <Trophy size={14} /> : <Check size={14} />}
                <span>
                  {revealed
                    ? zh
                      ? "本轮盲选胜出"
                      : "Round Winner"
                    : zh
                      ? "已盲选此回答"
                      : "Selected Blind"}
                </span>
              </>
            ) : (
              <span>{zh ? "盲选此回答" : "Vote This Answer"}</span>
            )}
          </button>

          {revealed && isWinner && <span className="fo-elo-note">+14 ELO</span>}
        </div>
      </article>
    );
  };

  return (
    <section ref={atmosphereRef} id="arena" className="fo-dark-zone">
      <div className="fo-ambient" aria-hidden="true" />

      <div className="container">
        {/* ── Sub-section A: Blind Arena ── */}
        <div
          ref={revealArena.ref}
          className={`choreo-group ${revealArena.visible ? "is-in" : ""}`}
        >
          <div className="fo-head">
            <div className="fo-head-copy">
              <div className="fo-kicker st-1">
                {zh ? "02 · 无限盲测实验室" : "02 · BLIND ARENA LAB"}
              </div>
              <h2 className="fo-title st-2">
                {zh
                  ? "不迷信跑分，用自己的真实任务盲选。"
                  : "Skip the benchmarks. Blind-test on your real tasks."}
              </h2>
            </div>

            {!isMobile && (
              <div className="fo-head-action st-3">
                <button
                  type="button"
                  onClick={handleToggleReveal}
                  className="fo-reveal-btn"
                  aria-pressed={revealed}
                >
                  {revealed ? <Shuffle size={16} /> : <Eye size={16} />}
                  <span>
                    {revealed
                      ? zh
                        ? "重新洗牌隐藏"
                        : "Shuffle & Hide"
                      : zh
                        ? "揭晓本轮模型"
                        : "Reveal Models"}
                  </span>
                </button>
                <span className="fo-head-hint">
                  {revealed
                    ? zh
                      ? "已记录至团队私有胜率榜"
                      : "Logged to your private win-rate board"
                    : zh
                      ? "点击任意候选直接盲选，或一键翻牌"
                      : "Vote any candidate or reveal all at once"}
                </span>
              </div>
            )}
          </div>

          <div className="fo-prompt-bar st-3">
            <div className="fo-prompt-main">
              <span className="fo-prompt-label">PROMPT</span>
              <span className="fo-prompt-text">
                {zh
                  ? "“修复 Iroh 断网重连时的并发消息乱序与心跳死锁，并补齐单测。”"
                  : "“Fix concurrent message reordering and heartbeat deadlock on Iroh reconnect, with unit tests.”"}
              </span>
            </div>
            <span className={`fo-prompt-status ${revealed ? "is-revealed" : ""}`}>
              <span className="fo-status-dot" aria-hidden="true" />
              <span>
                {revealed
                  ? zh
                    ? "身份已揭晓 · 胜率同步更新"
                    : "Models revealed · Leaderboard updated"
                  : zh
                    ? "匿名盲测中 · 模型名已隐藏"
                    : "Blind mode · Model identities hidden"}
              </span>
            </span>
          </div>

          {!isMobile ? (
            <div className="fo-arena-columns st-4">
              {orderedCandidates.map((cand, idx) => renderCandidate(cand, idx, false))}
            </div>
          ) : (
            <div className="fo-arena-mobile st-4">
              <div
                ref={railRef}
                className="fo-arena-rail"
                onScroll={handleRailScroll}
                role="region"
                aria-label={zh ? "盲测候选横滑列表" : "Blind arena candidates"}
              >
                {orderedCandidates.map((cand, idx) => renderCandidate(cand, idx, true))}
              </div>

              <div className="fo-rail-controls">
                <span className="fo-rail-counter tabular">
                  {activeSlide + 1}/{SLOTS.length} ·{" "}
                  {zh ? `候选 ${SLOTS[activeSlide]}` : `Slot ${SLOTS[activeSlide]}`}
                </span>

                <div
                  className="fo-rail-dots"
                  role="tablist"
                  aria-label={zh ? "切换盲测候选" : "Switch blind candidate"}
                >
                  {SLOTS.map((slotLetter, idx) => {
                    const isCurrent = activeSlide === idx;
                    return (
                      <button
                        key={slotLetter}
                        type="button"
                        role="tab"
                        aria-selected={isCurrent}
                        aria-label={
                          zh
                            ? `查看候选 ${slotLetter} (${idx + 1}/3)`
                            : `View Candidate ${slotLetter} (${idx + 1}/3)`
                        }
                        onClick={() => scrollToSlide(idx)}
                        className={`fo-rail-dot-btn ${isCurrent ? "is-active" : ""}`}
                      >
                        <span className="fo-rail-dot" aria-hidden="true" />
                      </button>
                    );
                  })}
                </div>
              </div>

              <button
                type="button"
                onClick={handleToggleReveal}
                className="fo-reveal-btn fo-reveal-btn-mobile"
                aria-pressed={revealed}
              >
                {revealed ? <Shuffle size={16} /> : <Eye size={16} />}
                <span>
                  {revealed
                    ? zh
                      ? "重新洗牌隐藏"
                      : "Shuffle & Hide"
                    : zh
                      ? "揭晓本轮模型"
                      : "Reveal Models"}
                </span>
              </button>
            </div>
          )}
        </div>

        {/* ── Sub-section B: Editorial Numbers + 6-Row Swiss Hairline Index ── */}
        <div id="workflows" className="fo-workflows-block">
          <div
            ref={revealMetrics.ref}
            className={`fo-metrics-wrap choreo-group ${revealMetrics.visible ? "is-in" : ""}`}
          >
            {/* V4 Star gently peeking above/beside the key metrics */}
            <button
              type="button"
              className="fo-peek-bot fo-peek-star"
              onClick={(e) => handlePeekPoke(e, () => setStarPoke((n) => n + 1))}
              aria-label={
                zh
                  ? `戳一下${V4_BOT_ROSTER.star.labelZh}`
                  : `Poke ${V4_BOT_ROSTER.star.labelEn}`
              }
            >
              <RealBotAvatar
                bot={V4_BOT_ROSTER.star}
                size={isMobile ? 34 : 44}
                state="idle"
                pokeKey={starPoke}
                pokeKind="bounce"
                interactive={true}
                playing={true}
              />
            </button>

            <div className="fo-metrics-grid">
              {metrics.map((m, idx) => (
                <div
                  key={m.figure}
                  className={`fo-metric-col ${idx === 0 ? "st-1" : idx === 1 ? "st-2" : "st-3"}`}
                >
                  <div className="fo-metric-figure">{m.figure}</div>
                  <div className="fo-metric-label">
                    {isMobile ? m.label : m.desktopLabel}
                  </div>
                  {!isMobile && <p className="fo-metric-desc">{m.desc}</p>}
                </div>
              ))}
            </div>
          </div>

          <div
            ref={revealIndex.ref}
            className={`choreo-group ${revealIndex.visible ? "is-in" : ""}`}
          >
            <div className="fo-index-head">
              <div className="fo-index-title-wrap">
                <div className="fo-kicker-row st-1">
                  <span className="fo-kicker">
                    {zh ? "03 · 系统能力索引" : "03 · CAPABILITY INDEX"}
                  </span>
                  <button
                    type="button"
                    className="fo-peek-bot fo-peek-orb"
                    onClick={(e) => handlePeekPoke(e, () => setOrbPoke((n) => n + 1))}
                    aria-label={
                      zh
                        ? `戳一下${V4_BOT_ROSTER.orb.labelZh}`
                        : `Poke ${V4_BOT_ROSTER.orb.labelEn}`
                    }
                  >
                    <RealBotAvatar
                      bot={V4_BOT_ROSTER.orb}
                      size={isMobile ? 34 : 40}
                      state="idle"
                      pokeKey={orbPoke}
                      pokeKind="spin"
                      interactive={true}
                      playing={true}
                    />
                  </button>
                </div>
                <h2 className="fo-index-title st-2">
                  {zh
                    ? "六项底层工程能力，全在本地安静运转。"
                    : "Six core systems, engineered to run locally."}
                </h2>
              </div>
              <p className="fo-index-lead st-3">
                {zh
                  ? "从全渠道降噪、静态安全审计到原生工作区与多签护栏，无需拼凑零散插件。"
                  : "From omnichannel triage and AST audits to unified workspaces and multi-sig guardrails—built natively together."}
              </p>
            </div>

            {!isMobile ? (
              <div className="fo-index-list">
                {indexRows.map((row, idx) => (
                  <div
                    key={row.num}
                    className={`fo-index-row ${idx < 2 ? "st-3" : idx < 4 ? "st-4" : "st-5"}`}
                  >
                    <span className="fo-index-num">{row.num}</span>
                    <div className="fo-index-name-col">
                      <h3 className="fo-index-name">{row.title}</h3>
                      <span className="fo-index-tag">{row.tag}</span>
                    </div>
                    <p className="fo-index-desc">{row.desc}</p>
                  </div>
                ))}
              </div>
            ) : (
              <div className="fo-accordion-list">
                {indexRows.map((row, idx) => {
                  const isOpen = openRowIdx === idx;
                  const panelId = `fo-acc-panel-${row.num}`;
                  return (
                    <div
                      key={row.num}
                      className={`fo-acc-item ${isOpen ? "is-open" : ""}`}
                    >
                      <button
                        type="button"
                        className="fo-acc-trigger"
                        aria-expanded={isOpen}
                        aria-controls={panelId}
                        onClick={() => setOpenRowIdx(isOpen ? null : idx)}
                      >
                        <span className="fo-acc-num">{row.num}</span>
                        <span className="fo-acc-title">{row.title}</span>
                        <span className="fo-acc-icon" aria-hidden="true">
                          {isOpen ? <Minus size={16} /> : <Plus size={16} />}
                        </span>
                      </button>

                      <div
                        id={panelId}
                        className="fo-acc-panel"
                        aria-hidden={!isOpen}
                      >
                        <div className="fo-acc-panel-inner">
                          <span className="fo-index-tag">{row.tag}</span>
                          <p className="fo-acc-desc">{row.desc}</p>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
