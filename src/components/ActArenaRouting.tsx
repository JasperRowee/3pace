import { useEffect, useState } from "react";
import { Award, Route, Scale, Sparkles, Trophy, Zap } from "lucide-react";
import type { Lang } from "../i18n/useLang.ts";
import { ClaudeLogo, GeminiLogo, OpenAiLogo } from "./BrandIcons.tsx";
import { DEMO_BOTS, RealBotAvatar } from "./RealAvatars.tsx";
import { useReveal } from "../hooks/useReveal.ts";

interface ArenaEntry {
  slot: "A" | "B" | "C";
  bot: typeof DEMO_BOTS.architect;
  model: string;
  brand: "claude" | "chatgpt" | "gemini";
  latency: string;
  cost: string;
  baseScore: number;
  zhSummary: string;
  enSummary: string;
}

const ARENA_ENTRIES: ArenaEntry[] = [
  {
    slot: "A",
    bot: DEMO_BOTS.architect,
    model: "Claude Opus 4",
    brand: "claude",
    latency: "1.1s",
    cost: "$0.014",
    baseScore: 94,
    zhSummary: "给出幂等状态机 + 指数退避 + 完整竞态测试用例",
    enSummary: "Idempotent FSM + exponential backoff + race condition tests",
  },
  {
    slot: "B",
    bot: DEMO_BOTS.reviewer,
    model: "ChatGPT o3",
    brand: "chatgpt",
    latency: "1.4s",
    cost: "$0.018",
    baseScore: 91,
    zhSummary: "重点指出重连风暴与心跳超时死锁边界",
    enSummary: "Highlights reconnect storm & heartbeat deadlock boundaries",
  },
  {
    slot: "C",
    bot: DEMO_BOTS.researcher,
    model: "Gemini 2.5 Pro",
    brand: "gemini",
    latency: "0.8s",
    cost: "$0.007",
    baseScore: 88,
    zhSummary: "响应最快，结合 12 个仓库历史文件给出精简方案",
    enSummary: "Fastest response synthesizing 12 repo files cleanly",
  },
];

function BrandBadge({ brand }: { brand: "claude" | "chatgpt" | "gemini" }) {
  if (brand === "claude") return <ClaudeLogo size={15} />;
  if (brand === "chatgpt") return <OpenAiLogo size={15} />;
  return <GeminiLogo size={15} />;
}

/**
 * Act 3 — Smart Routing × Blind Arena × Team Model Leaderboard.
 * Automatically plays: 0=Dispatch & Parallel Generation → 1=Blind Pick → 2=3D Flip Reveal & Leaderboard Boost.
 */
export function ActArenaRouting({ lang }: { lang: Lang }) {
  const zh = lang === "zh";
  const reveal = useReveal();
  const [phase, setPhase] = useState<0 | 1 | 2>(0);
  const [winnerIdx, setWinnerIdx] = useState(0);

  useEffect(() => {
    const id = window.setInterval(() => {
      setPhase((prev) => {
        if (prev === 2) {
          setWinnerIdx((w) => (w + 1) % ARENA_ENTRIES.length);
          return 0;
        }
        return (prev + 1) as 0 | 1 | 2;
      });
    }, 2600);
    return () => window.clearInterval(id);
  }, []);

  const revealed = phase === 2;
  const picked = phase >= 1;

  const handleManualPick = (idx: number) => {
    setWinnerIdx(idx);
    setPhase(2);
  };

  return (
    <section id="arena" className="chapter">
      <div ref={reveal.ref} className={`container reveal-block ${reveal.visible ? "is-visible" : ""}`}>
        <div className="chapter-head-split">
          <div>
            <div className="chapter-tag">
              <Scale size={13} />
              <span>{zh ? "02 · 派单路由 × 盲测实验室 × 模型榜单" : "02 · SMART ROUTING × BLIND ARENA"}</span>
            </div>
            <h2 className="chapter-title">
              {zh ? (
                <>
                  告别盲猜模型，
                  <br />
                  让真实胜率决定谁来接单。
                </>
              ) : (
                <>
                  Stop guessing models.
                  <br />
                  Let real blind win-rates route the work.
                </>
              )}
            </h2>
          </div>

          <p className="chapter-lead">
            {zh
              ? "3pace 内置智能派单路由与盲测实验室：复杂难题可一键匿名并发给多个模型盲评，选出最佳回答后才揭晓模型身份，每一票都会沉淀为属于你们团队的真实能力与性价比榜单。"
              : "Dispatch tasks automatically by specialty, speed, or cost—or run a Blind Arena to pit models side-by-side anonymously. Reveal identities only after voting, continuously calibrating your team's live leaderboard."}
          </p>
        </div>

        <div className="theater-frame" style={{ marginTop: 36 }}>
          {/* Top Dispatch Prompt + Animated 3-Way SVG Fan-Out */}
          <div className="arena-dispatch-head">
            <div className="arena-prompt-pill">
              <Route size={15} style={{ color: "#2563EB", flexShrink: 0 }} />
              <span style={{ fontWeight: 620, color: "var(--ink)" }}>
                {zh
                  ? "需求：重构 WebSocket 断线重连状态机，确保离线队列零丢失"
                  : "Task: Refactor WebSocket reconnect FSM with zero dropped offline frames"}
              </span>
              <span className="arena-phase-pill">
                {phase === 0 && (zh ? "1/3 并发路由生成中" : "1/3 Parallel Dispatch")}
                {phase === 1 && (zh ? "2/3 匿名盲评选中" : "2/3 Blind Vote")}
                {phase === 2 && (zh ? "3/3 揭晓身份 · 榜单更新" : "3/3 Identity Revealed")}
              </span>
            </div>

            <svg className="arena-fanout-svg" viewBox="0 0 900 54" fill="none" aria-hidden="true">
              <path d="M450 2 C450 28, 150 18, 150 52" stroke="rgba(11,12,15,0.09)" strokeWidth="1.5" />
              <path d="M450 2 V52" stroke="rgba(11,12,15,0.09)" strokeWidth="1.5" />
              <path d="M450 2 C450 28, 750 18, 750 52" stroke="rgba(11,12,15,0.09)" strokeWidth="1.5" />

              <path
                d="M450 2 C450 28, 150 18, 150 52"
                stroke={picked && winnerIdx === 0 ? "#16A34A" : "#2563EB"}
                strokeWidth="2.4"
                strokeLinecap="round"
                className="arena-ray-anim"
              />
              <path
                d="M450 2 V52"
                stroke={picked && winnerIdx === 1 ? "#16A34A" : "#0B0C0F"}
                strokeWidth="2.4"
                strokeLinecap="round"
                className="arena-ray-anim delay-1"
              />
              <path
                d="M450 2 C450 28, 750 18, 750 52"
                stroke={picked && winnerIdx === 2 ? "#16A34A" : "#7C3AED"}
                strokeWidth="2.4"
                strokeLinecap="round"
                className="arena-ray-anim delay-2"
              />
            </svg>
          </div>

          {/* 3 Blind-to-Reveal 3D Flip Cards */}
          <div className="arena-cards-grid">
            {ARENA_ENTRIES.map((entry, idx) => {
              const isWinner = picked && winnerIdx === idx;
              return (
                <div
                  key={entry.slot}
                  className="arena-flip-outer"
                  onClick={() => handleManualPick(idx)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      handleManualPick(idx);
                    }
                  }}
                >
                  <div className={`arena-flip-inner ${revealed ? "is-flipped" : ""}`}>
                    {/* Front: Blind Anonymous Candidate */}
                    <div className={`arena-face arena-face-front ${isWinner ? "is-winner" : ""}`}>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%" }}>
                        <span className="arena-slot-badge">
                          {zh ? `匿名候选 ${entry.slot}` : `Blind ${entry.slot}`}
                        </span>
                        <span className="tabular" style={{ fontSize: 11.5, color: "var(--ink-3)" }}>
                          {entry.latency}
                        </span>
                      </div>

                      <div className="arena-shimmer-lines">
                        <div className="arena-shimmer-bar w-88" />
                        <div className="arena-shimmer-bar w-72" />
                        <div className="arena-shimmer-bar w-60" />
                      </div>

                      <p style={{ margin: 0, fontSize: 12.5, color: "var(--ink-2)", lineHeight: 1.55 }}>
                        {zh ? entry.zhSummary : entry.enSummary}
                      </p>

                      <div className="arena-card-foot">
                        {isWinner ? (
                          <span className="winner-pill">
                            <Award size={12} />
                            {zh ? "盲评胜出 · 即将揭晓" : "Blind Winner"}
                          </span>
                        ) : (
                          <span style={{ fontSize: 11.5, color: "var(--ink-3)" }}>
                            {zh ? "点击投票采用此方案" : "Click to vote"}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Back: Revealed Model Identity */}
                    <div className={`arena-face arena-face-back ${isWinner ? "is-winner" : ""}`}>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <RealBotAvatar
                            bot={entry.bot}
                            size={34}
                            state={isWinner ? "celebrate" : "happy"}
                          />
                          <div>
                            <div style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 13.5, fontWeight: 740 }}>
                              <BrandBadge brand={entry.brand} />
                              <span>{entry.model}</span>
                            </div>
                            <div style={{ fontSize: 11, color: "var(--ink-3)" }}>
                              {zh ? `匿名候选 ${entry.slot}` : `Was Blind ${entry.slot}`}
                            </div>
                          </div>
                        </div>
                        {isWinner && (
                          <span className="winner-pill">
                            <Trophy size={11} />
                            +14 ELO
                          </span>
                        )}
                      </div>

                      <p style={{ margin: 0, fontSize: 12.5, color: "var(--ink-2)", lineHeight: 1.55 }}>
                        {zh ? entry.zhSummary : entry.enSummary}
                      </p>

                      <div className="arena-metrics-row tabular">
                        <span>{zh ? "首字延迟" : "TTFT"} {entry.latency}</span>
                        <span>·</span>
                        <span>{zh ? "单次成本" : "Cost"} {entry.cost}</span>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Live Team Leaderboard Bar Panel */}
          <div className="leaderboard-strip">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 14, gap: 12, flexWrap: "wrap" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <Trophy size={15} style={{ color: "#EAB308" }} />
                <span style={{ fontSize: 13.5, fontWeight: 720 }}>
                  {zh ? "团队私有模型榜单（基于真实任务盲测实时校准）" : "Private Team Leaderboard (Calibrated from Real Blind Votes)"}
                </span>
              </div>
              <span style={{ fontSize: 12, color: "var(--ink-3)" }}>
                {zh ? "自动按场景路由：架构 · 审查 · 长文档" : "Auto-routed by domain: Architecture · Review · Docs"}
              </span>
            </div>

            <div className="leaderboard-bars">
              {ARENA_ENTRIES.map((entry, idx) => {
                const boosted = revealed && winnerIdx === idx;
                const score = entry.baseScore + (boosted ? 3 : 0);
                return (
                  <div key={entry.model} className="lb-row">
                    <div className="lb-model">
                      <BrandBadge brand={entry.brand} />
                      <span style={{ fontWeight: 660 }}>{entry.model}</span>
                    </div>
                    <div className="lb-track">
                      <div
                        className="lb-fill"
                        style={{
                          width: `${score}%`,
                          background: boosted ? "#16A34A" : "var(--ink)",
                        }}
                      />
                    </div>
                    <div className="lb-score tabular">
                      <span style={{ fontWeight: 740, color: boosted ? "#16A34A" : "var(--ink)" }}>
                        {score}%
                      </span>
                      <span style={{ color: "var(--ink-3)", fontSize: 11.5 }}>{entry.latency}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="pillar-strip">
            <div className="pillar-item">
              <Route size={15} />
              <div>
                <strong>{zh ? "规则 + 语义自动派单" : "Rule & Semantic Routing"}</strong>
                <span>{zh ? "写代码派 Opus、审边界派 o3、长文速览派 Gemini" : "Dispatch coding, review, and long-doc tasks automatically"}</span>
              </div>
            </div>
            <div className="pillar-item">
              <Sparkles size={15} />
              <div>
                <strong>{zh ? "无偏见盲测对比" : "Unbiased Blind Arena"}</strong>
                <span>{zh ? "隐藏品牌先看答案质量，投票后瞬间翻转揭晓" : "Judge answers purely on quality before revealing model names"}</span>
              </div>
            </div>
            <div className="pillar-item">
              <Zap size={15} />
              <div>
                <strong>{zh ? "越用越懂你们的榜单" : "Living Team Benchmarks"}</strong>
                <span>{zh ? "公开跑分会骗人，你们自己的真实业务胜率不会" : "Track real win-rate, latency, and cost on your own codebase"}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
