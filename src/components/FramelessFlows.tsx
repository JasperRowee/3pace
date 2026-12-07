import "../styles/frameless-bands.css";
import { useState, type MouseEvent } from "react";
import { DEMO_BOTS, RealBotAvatar } from "./RealAvatars.tsx";
import { ClaudeLogo, GeminiLogo, OpenAiLogo } from "./BrandIcons.tsx";
import { useFlagshipModels } from "../config/models.ts";
import { useReveal } from "../hooks/useReveal.ts";
import type { Lang } from "../i18n/useLang.ts";

interface ParallelLane {
  key: "architect" | "reviewer" | "researcher";
  bot: (typeof DEMO_BOTS)["architect"];
  shortBrand: "Claude" | "GPT" | "Gemini";
  modelLabel: string;
  taskZh: string;
  taskEn: string;
  duration: string;
  progress: number;
  accent: string;
  delayMs: number;
}

export function FramelessFlows({ lang }: { lang: Lang }) {
  const zh = lang === "zh";
  const models = useFlagshipModels();
  const headerReveal = useReveal(0.16);
  const slicesReveal = useReveal(0.12);

  const [approved, setApproved] = useState(false);
  const [pokeCounts, setPokeCounts] = useState<Record<string, number>>({
    diffArchitect: 0,
    diffReviewer: 0,
    sentinel: 0,
    laneArchitect: 0,
    laneReviewer: 0,
    laneResearcher: 0,
  });

  const bumpPoke = (key: string) => {
    setPokeCounts((prev) => ({ ...prev, [key]: (prev[key] ?? 0) + 1 }));
  };

  const handleBotButtonClick = (key: string) => (e: MouseEvent<HTMLButtonElement>) => {
    // Inner RealBotAvatar span already handles direct pointer clicks;
    // fire pokeKey for padding hits and keyboard activation without double-poking.
    if (e.target === e.currentTarget || e.detail === 0) {
      bumpPoke(key);
    }
  };

  const handleToggleApproval = () => {
    setApproved((prev) => {
      const next = !prev;
      if (next) {
        bumpPoke("sentinel");
      }
      return next;
    });
  };

  const diffLines: readonly { ln: number; kind: "del" | "add"; code: string }[] = [
    { ln: 41, kind: "del", code: "const token = await refresh(session.rt);" },
    { ln: 41, kind: "add", code: "const token = await singleFlight(session.uid, () => refresh(session.rt));" },
    { ln: 42, kind: "add", code: 'auditLog.record("token.rotated", { uid: session.uid, mode: "0600" });' },
  ];

  const lanes: readonly ParallelLane[] = [
    {
      key: "architect",
      bot: DEMO_BOTS.architect,
      shortBrand: "Claude",
      modelLabel: models.claude,
      taskZh: "补丁起草",
      taskEn: "Patch draft",
      duration: "1.4s",
      progress: 96,
      accent: DEMO_BOTS.architect.avatarColor,
      delayMs: 80,
    },
    {
      key: "reviewer",
      bot: DEMO_BOTS.reviewer,
      shortBrand: "GPT",
      modelLabel: models.openai,
      taskZh: "边界审查",
      taskEn: "Edge review",
      duration: "0.8s",
      progress: 82,
      accent: DEMO_BOTS.reviewer.avatarColor,
      delayMs: 200,
    },
    {
      key: "researcher",
      bot: DEMO_BOTS.researcher,
      shortBrand: "Gemini",
      modelLabel: models.gemini,
      taskZh: "长文检索",
      taskEn: "Spec lookup",
      duration: "1.1s",
      progress: 89,
      accent: DEMO_BOTS.researcher.avatarColor,
      delayMs: 320,
    },
  ];

  const renderBrandIcon = (brand: "Claude" | "GPT" | "Gemini") => {
    if (brand === "Claude") return <ClaudeLogo size={13} />;
    if (brand === "GPT") return <OpenAiLogo size={13} />;
    return <GeminiLogo size={13} />;
  };

  return (
    <section
      id="collab"
      className="fl-section"
      aria-label={zh ? "多模型协作与写前护栏" : "Multi-model collaboration and write guardrails"}
    >
      <div className="container">
        <div ref={headerReveal.ref} className={`choreo-group ${headerReveal.visible ? "is-in" : ""}`}>
          <p className="fb-eyebrow st-1">
            <span className="fb-eyebrow-num">01</span>
            <span aria-hidden="true">·</span>
            <span>{zh ? "多模型协作与写前护栏" : "Multi-Model Relay & Write Guardrails"}</span>
          </p>

          <h2 className="fb-title st-2">
            {zh ? (
              <>
                各自带模型上桌，
                <br />
                高危写入必经本人拍板。
              </>
            ) : (
              <>
                Every model at one table.
                <br />
                Every risky write waits for you.
              </>
            )}
          </h2>

          <p className="fb-lead st-3">
            {zh
              ? "同一条线程里，不同模型直接接力改代码、交叉审查与并行调研；一旦触及远端推送或本机写入，写前护栏自动停在命令前等你拍板。"
              : "Models hand off diffs, cross-review, and research in parallel inside one local thread—while write guardrails pause before any push or mutation."}
          </p>
        </div>

        <div ref={slicesReveal.ref} className={`fl-slices choreo-group ${slicesReveal.visible ? "is-in" : ""}`}>
          {/* ── Slice A: Multi-Model Relay Diff ─────────────────── */}
          <article className="fl-slice st-1">
            <div className="fl-slice-kicker">
              <span>{zh ? "A · 多模型接力 DIFF" : "A · MULTI-MODEL RELAY DIFF"}</span>
              <span className="fl-slice-hint">{zh ? "轻触头像可互动" : "Tap avatars to poke"}</span>
            </div>

            <div className="fl-diff-stage">
              <div className="fl-actor-bar">
                <div className="fl-actor-id">
                  <button
                    type="button"
                    className="fb-bot-trigger"
                    onClick={handleBotButtonClick("diffArchitect")}
                    aria-label={zh ? "与 Architect 头像互动" : "Poke Architect avatar"}
                  >
                    <RealBotAvatar
                      bot={DEMO_BOTS.architect}
                      size={36}
                      state="writing"
                      pokeKey={pokeCounts.diffArchitect}
                      pokeKind="bounce"
                    />
                  </button>
                  <div className="fl-actor-meta">
                    <span className="fl-actor-name">{DEMO_BOTS.architect.name}</span>
                    <span className="fl-model-inline">
                      <ClaudeLogo size={13} />
                      <span>{models.claude}</span>
                    </span>
                  </div>
                </div>

                <div className="fl-file-meta">
                  <span className="fl-file-path">src/auth/token-refresh.ts</span>
                  <span className="fl-diff-stats" aria-label={zh ? "新增 14 行，删除 3 行" : "14 additions, 3 deletions"}>
                    <span className="fl-stat-add">+14</span>
                    <span className="fl-stat-sep">/</span>
                    <span className="fl-stat-del">-3</span>
                  </span>
                </div>
              </div>

              <div className="fl-diff-code" role="region" aria-label="src/auth/token-refresh.ts diff">
                {diffLines.map((line, idx) => (
                  <div key={`${line.ln}-${idx}`} className={`fl-diff-line ${line.kind === "add" ? "is-add" : "is-del"}`}>
                    <span className="fl-diff-ln tabular">{line.ln}</span>
                    <span className="fl-diff-sign" aria-hidden="true">
                      {line.kind === "add" ? "+" : "-"}
                    </span>
                    <span className="fl-diff-text">{line.code}</span>
                  </div>
                ))}
              </div>

              <div className="fl-diff-verdict">
                <div className="fl-actor-id">
                  <button
                    type="button"
                    className="fb-bot-trigger"
                    onClick={handleBotButtonClick("diffReviewer")}
                    aria-label={zh ? "与 Reviewer 头像互动" : "Poke Reviewer avatar"}
                  >
                    <RealBotAvatar
                      bot={DEMO_BOTS.reviewer}
                      size={36}
                      state="happy"
                      pokeKey={pokeCounts.diffReviewer}
                      pokeKind="nod"
                    />
                  </button>
                  <div className="fl-verdict-copy">
                    <span className="fl-actor-name">{DEMO_BOTS.reviewer.name}</span>
                    <span className="fl-model-inline">
                      <OpenAiLogo size={13} />
                      <span>{models.openai}</span>
                    </span>
                    <span className="fl-verdict-pass">
                      <span className="fl-verdict-dot" aria-hidden="true" />
                      {zh ? "42/42 单测通过 · 0.8s" : "42/42 unit tests passed · 0.8s"}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </article>

          {/* ── Slice B: Single-Row Interactive Write Guardrail Strip ── */}
          <article className="fl-slice st-2">
            <div className="fl-slice-kicker">
              <span>{zh ? "B · 写前护栏审批条" : "B · PRE-WRITE APPROVAL STRIP"}</span>
              <span className="fl-slice-hint">
                {approved
                  ? zh
                    ? "再次点击可重置演示"
                    : "Click again to reset"
                  : zh
                    ? "点击右侧按钮体验本人拍板"
                    : "Click to test human approval"}
              </span>
            </div>

            <div className="fl-approval-strip">
              <div className="fl-approval-left">
                <button
                  type="button"
                  className="fb-bot-trigger"
                  onClick={handleBotButtonClick("sentinel")}
                  aria-label={zh ? "与 Sentinel 头像互动" : "Poke Sentinel avatar"}
                >
                  <RealBotAvatar
                    bot={DEMO_BOTS.planner}
                    size={42}
                    state={approved ? "celebrate" : "approval"}
                    pokeKey={pokeCounts.sentinel}
                    pokeKind="spin"
                  />
                </button>

                <div className={`fl-approval-rule ${approved ? "is-approved" : ""}`}>
                  <div className="fl-approval-meta">
                    <span className="fl-approval-role">{DEMO_BOTS.planner.name}</span>
                    <span aria-hidden="true">·</span>
                    <span className={`fl-approval-status ${approved ? "is-approved" : ""}`}>
                      {approved
                        ? zh
                          ? "已写入 ~/.3pace/3pace.db 审计日志"
                          : "Logged to ~/.3pace/3pace.db audit trail"
                        : zh
                          ? "拦截远端推送 · 等待本人拍板"
                          : "Remote push paused · awaiting sign-off"}
                    </span>
                  </div>
                  <code className="fl-approval-cmd">
                    <span className="fl-cmd-prompt" aria-hidden="true">
                      $
                    </span>
                    git push origin release/v0.4.4 --follow-tags
                  </code>
                </div>
              </div>

              <button
                type="button"
                className={`fl-approve-btn ${approved ? "is-approved" : ""}`}
                onClick={handleToggleApproval}
                aria-pressed={approved}
              >
                {approved
                  ? zh
                    ? "✓ 已放行并留痕"
                    : "✓ Approved & Logged"
                  : zh
                    ? "单次放行"
                    : "Approve Once"}
              </button>
            </div>
          </article>

          {/* ── Slice C: 3-Way Parallel Lanes & Iroh P2P Key Isolation ── */}
          <article className="fl-slice st-3">
            <div className="fl-slice-kicker">
              <span>{zh ? "C · 三路并行与密钥隔离" : "C · 3-WAY PARALLEL & KEY ISOLATION"}</span>
              <span className="fl-slice-hint">{zh ? "各自独立上下文并发交付" : "Isolated parallel runs"}</span>
            </div>

            <div className="fl-lanes">
              {lanes.map((lane) => {
                const pokeId =
                  lane.key === "architect"
                    ? "laneArchitect"
                    : lane.key === "reviewer"
                      ? "laneReviewer"
                      : "laneResearcher";
                return (
                  <div key={lane.key} className="fl-lane">
                    <div className="fl-lane-who">
                      <button
                        type="button"
                        className="fb-bot-trigger"
                        onClick={handleBotButtonClick(pokeId)}
                        aria-label={zh ? `与 ${lane.bot.name} 头像互动` : `Poke ${lane.bot.name} avatar`}
                      >
                        <RealBotAvatar
                          bot={lane.bot}
                          size={34}
                          state="working"
                          pokeKey={pokeCounts[pokeId]}
                          pokeKind="bounce"
                        />
                      </button>

                      <div className="fl-lane-labels">
                        <span className="fl-lane-title">
                          {renderBrandIcon(lane.shortBrand)}
                          <span>
                            {lane.bot.name} · {lane.shortBrand}
                          </span>
                        </span>
                        <span className="fl-lane-model">{lane.modelLabel}</span>
                      </div>
                    </div>

                    <div className="fl-lane-track" aria-hidden="true">
                      <span
                        className="fl-lane-fill"
                        style={{
                          width: `${lane.progress}%`,
                          background: lane.accent,
                          transitionDelay: `${lane.delayMs}ms`,
                        }}
                      />
                    </div>

                    <div className="fl-lane-metrics">
                      <span className="fl-lane-task">{zh ? lane.taskZh : lane.taskEn}</span>
                      <span className="fl-lane-time">{lane.duration}</span>
                    </div>
                  </div>
                );
              })}
            </div>

            <p className="fl-iroh-foot">
              <span className="fl-iroh-dot" aria-hidden="true" />
              <span>
                {zh
                  ? "Iroh E2EE P2P 直连 · 0600 密钥永不离机"
                  : "Iroh E2EE P2P Direct · 0600 Keys Never Leave Your Mac"}
              </span>
            </p>
          </article>
        </div>
      </div>
    </section>
  );
}
