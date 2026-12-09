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
      figure: "0B",
      label: zh ? "云端明文经过" : "Cloud Plaintext",
      desktopLabel: zh ? "云端明文经过" : "Cloud Plaintext",
      desc: zh
        ? "项目文件、版本快照、会话与密钥全部本机落盘，Iroh 端到端加密直连，APNs 仅发零明文唤醒信号。"
        : "Files, snapshots, chats, and keys stay local with Iroh E2EE sync and zero-plaintext APNs wake pings.",
    },
    {
      figure: "95%+",
      label: zh ? "前缀缓存命中" : "Prefix Cache",
      desktopLabel: zh ? "前缀缓存命中" : "Prefix Cache Hit",
      desc: zh
        ? "自动分离静态规范与实时上下文胶囊，让长项目与多模型并行审阅保持高速低成本。"
        : "Splits static project norms from live selection pills so long projects and multi-model reviews stay fast.",
    },
    {
      figure: "MIT",
      label: zh ? "本地开源免费" : "Open Source",
      desktopLabel: zh ? "纯净开源内核" : "Open-Source Core",
      desc: zh
        ? "客户端与全部编辑器选型坚持 MIT / Apache-2.0，零商业收费墙，自带原生订阅即可运行。"
        : "Client and editor cores stay MIT / Apache-2.0 with zero paywalls—bring your own model subscriptions.",
    },
  ];

  const indexRows = [
    {
      num: "01",
      title: zh ? "内容寻址托管仓 + 写前快照" : "Content-Addressed Vault & Snapshots",
      tag: "~/.3pace/objects",
      desc: zh
        ? "SQLite FTS5 元数据与 ~/.3pace/objects/<sha256> 冷热分离，每次人工保存或 AI 落盘前自动拍照留底并配 30 天回收站。"
        : "Separates SQLite FTS5 metadata from deduplicated ~/.3pace/objects blobs with automatic pre-write snapshots and 30-day trash.",
    },
    {
      num: "02",
      title: zh ? "3 层零死锁写前权限护栏" : "3-Tier Zero-Deadlock Guardrails",
      tag: zh ? "操作旁拍板" : "3-Tier Guard",
      desc: zh
        ? "覆盖 Bot 调用策略、项目共享策略与文件 ACL；只读默认放行，受限写操作直接弹出可交互 ActionCard，绝不静默卡死。"
        : "Enforces bot, project, and file ACLs—reads flow freely while restricted mutations pause with an interactive ActionCard.",
    },
    {
      num: "03",
      title: zh ? "原生多模型直连与零加价" : "Direct Native Multi-Model Engines",
      tag: "BYO-Model",
      desc: zh
        ? `直接编排你本机已有的 ${models.claude}、${models.openai}、${models.gemini}、${models.grok} CLI 与 API，零厂商锁死、零代理抽成。`
        : `Orchestrates your existing ${models.claude}, ${models.openai}, ${models.gemini}, and ${models.grok} native CLIs and APIs with zero markup.`,
    },
    {
      num: "04",
      title: zh ? "团队小程序 MiniApps + AST 安全审计" : "Team MiniApps & Skill AST Audit",
      tag: "P2P State",
      desc: zh
        ? "在项目里直接构建共享交互式 HTML 小程序，状态经 Iroh P2P 实时同步；安装任何第三方技能前自动做 AST 静态安全扫描。"
        : "Build shared interactive HTML MiniApps with Iroh P2P synced state, protected by static AST security scans on every installed skill.",
    },
    {
      num: "05",
      title: zh ? "全渠道心跳降噪与定时任务" : "Omnichannel Triage & Routines",
      tag: zh ? "定时巡检" : "Routines",
      desc: zh
        ? "支持 Cron 定时驱动 AI 巡检文件、聚合外部消息渠道噪音，并只把真正需要人拍板的事项置顶提醒。"
        : "Cron-driven routines inspect projects and filter noisy channels, surfacing only items that need human decisions.",
    },
    {
      num: "06",
      title: zh ? "Iroh E2EE 端到端团队直连" : "Iroh E2EE Peer-to-Peer Sync",
      tag: "Iroh P2P",
      desc: zh
        ? "消息、项目文档、小程序状态与审批卡片经 Iroh QUIC 加密直连队友和手机，不依赖中心云服务器中转明文。"
        : "Messages, hosted docs, MiniApp state, and approvals sync directly over encrypted Iroh QUIC without central plaintext servers.",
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
                {zh ? "03 · 自带多模型与盲测实验室" : "03 · BYO MODELS & BLIND ARENA"}
              </div>
              <h2 className="fo-title st-2">
                {zh
                  ? "自带你的模型订阅，在真实文件里盲选。"
                  : "Bring your own models. Blind-test on real work."}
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
                    {zh ? "04 · 本地底座与平台能力" : "04 · LOCAL FOUNDATION"}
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
