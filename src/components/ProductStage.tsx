import { useEffect, useState } from "react";
import { Check, GitBranch, Layers, ShieldCheck, Sparkles, Zap } from "lucide-react";
import type { Lang } from "../i18n/useLang.ts";
import { useFlagshipModels } from "../config/models.ts";
import { ClaudeLogo, GeminiLogo, OpenAiLogo } from "./BrandIcons.tsx";
import { BOT_SHAPE_SHOWCASE, DEMO_BOTS, RealBotAvatar, RealPersonAvatar } from "./RealAvatars.tsx";

type MomentId = "handoff" | "approval" | "parallel";

/**
 * Focused Editorial Collaboration Showcase (NOT a shrunken desktop frontend).
 * Highlights 3pace's exclusive 3D quaternion+spring Bot cast and 3 single-focus
 * product moments that stay crisp and legible on both desktop and mobile.
 */
export function ProductStage({ lang }: { lang: Lang }) {
  const zh = lang === "zh";
  const models = useFlagshipModels();
  const [moment, setMoment] = useState<MomentId>("handoff");
  const [userInteracted, setUserInteracted] = useState(false);
  const [approved, setApproved] = useState(false);
  const [pokeTicks, setPokeTicks] = useState<Record<string, number>>({});
  const [activeCastIdx, setActiveCastIdx] = useState(0);

  useEffect(() => {
    if (userInteracted) return;
    const seq: MomentId[] = ["handoff", "approval", "parallel"];
    let i = 0;
    const id = window.setInterval(() => {
      i = (i + 1) % seq.length;
      setMoment(seq[i]!);
    }, 4600);
    return () => window.clearInterval(id);
  }, [userInteracted]);

  const selectMoment = (next: MomentId) => {
    setUserInteracted(true);
    setMoment(next);
  };

  const triggerPoke = (botId: string) => {
    setPokeTicks((prev) => ({ ...prev, [botId]: (prev[botId] ?? 0) + 1 }));
  };

  const handleApproveToggle = () => {
    setUserInteracted(true);
    setApproved((prev) => {
      const next = !prev;
      if (next) {
        triggerPoke(DEMO_BOTS.planner.id);
        triggerPoke(DEMO_BOTS.architect.id);
      }
      return next;
    });
  };

  const bots = [
    {
      bot: DEMO_BOTS.architect,
      model: models.claude,
      brand: "claude" as const,
      state: approved && moment === "approval" ? "celebrate" : moment === "handoff" ? "working" : "thinking",
      statusZh: moment === "handoff" ? "输出 Diff" : moment === "approval" ? (approved ? "已放行" : "待签批") : "架构拆解",
      statusEn: moment === "handoff" ? "Writing diff" : moment === "approval" ? (approved ? "Approved" : "Waiting") : "Architecting",
    },
    {
      bot: DEMO_BOTS.reviewer,
      model: models.openai,
      brand: "chatgpt" as const,
      state: moment === "handoff" ? "searching" : moment === "parallel" ? "working" : "idle",
      statusZh: moment === "handoff" ? "边界复核" : moment === "parallel" ? "并行审计" : "待命",
      statusEn: moment === "handoff" ? "Auditing" : moment === "parallel" ? "Reviewing" : "Ready",
    },
    {
      bot: DEMO_BOTS.researcher,
      model: models.gemini,
      brand: "gemini" as const,
      state: moment === "parallel" ? "working" : "listening",
      statusZh: moment === "parallel" ? "上下文聚合" : "长文检索",
      statusEn: moment === "parallel" ? "Synthesizing" : "Indexing",
    },
    {
      bot: DEMO_BOTS.planner,
      model: models.claudeFast,
      brand: "claude" as const,
      state: moment === "approval" ? (approved ? "celebrate" : "approval") : "idle",
      statusZh: moment === "approval" ? (approved ? "护栏放行" : "写前拦截") : "权限护栏",
      statusEn: moment === "approval" ? (approved ? "Cleared" : "Guarding") : "Guardrail",
    },
  ];

  const moments: { id: MomentId; num: string; labelZh: string; labelEn: string }[] = [
    { id: "handoff", num: "01", labelZh: "多模型接力", labelEn: "Handoff" },
    { id: "approval", num: "02", labelZh: "写前审批", labelEn: "Approval" },
    { id: "parallel", num: "03", labelZh: "并行派单", labelEn: "Parallel" },
  ];

  const BrandBadge = ({ brand }: { brand: "claude" | "chatgpt" | "gemini" }) =>
    brand === "claude" ? <ClaudeLogo size={13} /> : brand === "chatgpt" ? <OpenAiLogo size={13} /> : <GeminiLogo size={13} />;

  return (
    <section className="stage-section" aria-label={zh ? "核心协作瞬间" : "Core Collaboration Moments"}>
      <div className="container">
        <div className="vignette-shell">
          {/* Top Bar: Focused Moment Switcher + Live E2EE Signal */}
          <div className="vignette-head">
            <div className="vignette-tabs" role="tablist" aria-label={zh ? "场景切换" : "Moment Switcher"}>
              {moments.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={moment === item.id}
                  onClick={() => selectMoment(item.id)}
                  className={`vignette-tab ${moment === item.id ? "is-active" : ""}`}
                >
                  <span className="vignette-tab-num tabular">{item.num}</span>
                  <span>{zh ? item.labelZh : item.labelEn}</span>
                </button>
              ))}
            </div>

            <div className="vignette-live-badge tabular">
              <span className="live-dot-sm" />
              <span>{zh ? "本机直连 · 0 云端中转" : "Local Engine · Zero Relay"}</span>
            </div>
          </div>

          {/* Main Editorial Split: Left Focused Product Moment, Right Living 3D Bot Cast */}
          <div className="vignette-grid">
            <div className="vignette-canvas">
              {moment === "handoff" && (
                <div className="vignette-moment" key="handoff">
                  <div className="vm-prompt-row">
                    <RealPersonAvatar initials="AX" bg="#0B0C0F" color="#FFFFFF" size={32} />
                    <div className="vm-prompt-copy">
                      <div className="vm-meta-row">
                        <span className="vm-actor">Alex</span>
                        <span className="vm-sub">{zh ? "项目群 · Nova App" : "Room · Nova App"}</span>
                      </div>
                      <p className="vm-text">
                        {zh
                          ? "@Architect 修复登录态刷新竞态；@Reviewer 顺手补齐边界单测。"
                          : "@Architect fix the auth refresh race; @Reviewer verify edge-case tests."}
                      </p>
                    </div>
                  </div>

                  <div className="vm-divider" />

                  <div className="vm-agent-block">
                    <div className="vm-agent-head">
                      <RealBotAvatar
                        bot={DEMO_BOTS.architect}
                        size={40}
                        state="working"
                        busy
                        pokeKey={pokeTicks[DEMO_BOTS.architect.id]}
                        pokeKind="nod"
                      />
                      <div className="vm-agent-meta">
                        <div className="vm-agent-title-row">
                          <span className="vm-actor">Architect</span>
                          <span className="vm-model-tag">
                            <ClaudeLogo size={12} />
                            <span>{models.claude}</span>
                          </span>
                        </div>
                        <span className="vm-sub">{zh ? "已生成幂等刷新补丁 · 1.1s" : "Idempotent refresh patch · 1.1s"}</span>
                      </div>
                      <span className="vm-diff-pill tabular">+14 / -3</span>
                    </div>

                    <div className="vm-code-slice" aria-label="Code diff preview">
                      <div className="vm-code-file">
                        <GitBranch size={12} />
                        <span>src/auth/token-refresh.ts</span>
                      </div>
                      <div className="vm-code-line is-del">- const next = await fetchToken();</div>
                      <div className="vm-code-line is-add">+ if (inflightRefresh) return inflightRefresh;</div>
                      <div className="vm-code-line is-add">+ inflightRefresh = fetchToken().finally(() =&gt; clear());</div>
                    </div>

                    <div className="vm-handoff-foot">
                      <RealBotAvatar
                        bot={DEMO_BOTS.reviewer}
                        size={30}
                        state="searching"
                        pokeKey={pokeTicks[DEMO_BOTS.reviewer.id]}
                      />
                      <span className="vm-handoff-copy">
                        <strong>Reviewer</strong> ({models.openai})
                        {zh ? " 已接力跑通 42/42 并发边界单测" : " verified 42/42 concurrency edge tests"}
                      </span>
                      <span className="vm-ok-pill">
                        <Check size={12} />
                        <span>PASS</span>
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {moment === "approval" && (
                <div className="vignette-moment" key="approval">
                  <div className="vm-approval-head">
                    <RealBotAvatar
                      bot={DEMO_BOTS.planner}
                      size={46}
                      state={approved ? "celebrate" : "approval"}
                      pokeKey={pokeTicks[DEMO_BOTS.planner.id]}
                      pokeKind="spin"
                    />
                    <div>
                      <div className="vm-agent-title-row">
                        <span className="vm-actor">{zh ? "写前物理拦截 · ActionCard" : "Approve-Before-Write · ActionCard"}</span>
                      </div>
                      <p className="vm-sub" style={{ margin: "4px 0 0" }}>
                        {zh
                          ? "高危写入与远端推送默认挂起，必须经真人审批才放行。"
                          : "Privileged writes & remote pushes pause automatically until a human signs off."}
                      </p>
                    </div>
                  </div>

                  <div className={`vm-sticker ${approved ? "is-approved" : ""}`}>
                    <div className="vm-sticker-top">
                      <span className="vm-scope-badge">
                        <ShieldCheck size={13} />
                        <span>{approved ? (zh ? "已放行 · 留痕记录" : "Approved · Audited") : (zh ? "等待确认 · 远端推送" : "Awaiting Sign-off · Remote Push")}</span>
                      </span>
                      <span className="vm-sub tabular">~/.3pace/audit.db</span>
                    </div>

                    <code className="vm-cmd-block">
                      git push origin release/v0.4.4 --follow-tags
                    </code>

                    <div className="vm-sticker-meta">
                      <span>{zh ? "发起：Architect · 目标仓：3pace" : "By: Architect · Repo: 3pace"}</span>
                      <span className="tabular">{zh ? "影响：1 标签 / 0 强制覆盖" : "Impact: 1 tag / 0 force-push"}</span>
                    </div>

                    <div className="vm-sticker-actions">
                      <button type="button" onClick={handleApproveToggle} className={`vm-approve-btn ${approved ? "is-done" : ""}`}>
                        <Check size={15} />
                        <span>
                          {approved
                            ? zh ? "已批准放行（点击重置演示）" : "Approved (Tap to reset)"
                            : zh ? "单次批准并执行" : "Approve Once & Run"}
                        </span>
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {moment === "parallel" && (
                <div className="vignette-moment" key="parallel">
                  <div className="vm-parallel-head">
                    <div>
                      <div className="vm-actor">{zh ? "三路并行派单 · 同屏汇合" : "3-Way Parallel Dispatch"}</div>
                      <p className="vm-sub" style={{ margin: "4px 0 0" }}>
                        {zh
                          ? "复杂任务自动拆分给不同模型并发推进，各自走本机 CLI 额度池。"
                          : "Complex tasks fan out to distinct models concurrently using each member's local quota."}
                      </p>
                    </div>
                    <span className="vm-diff-pill tabular">
                      <Zap size={12} />
                      <span>96.4% Cache</span>
                    </span>
                  </div>

                  <div className="vm-lanes">
                    {[
                      {
                        bot: DEMO_BOTS.architect,
                        brand: "claude" as const,
                        model: models.claude,
                        taskZh: "重构核心状态机与类型契约",
                        taskEn: "Refactor core state machine & types",
                        pct: 100,
                        time: "18.4s",
                      },
                      {
                        bot: DEMO_BOTS.reviewer,
                        brand: "chatgpt" as const,
                        model: models.openai,
                        taskZh: "并发单测与边界条件压测",
                        taskEn: "Concurrency tests & edge-case fuzzing",
                        pct: 86,
                        time: "14.2s",
                      },
                      {
                        bot: DEMO_BOTS.researcher,
                        brand: "gemini" as const,
                        model: models.gemini,
                        taskZh: "汇总 12 份文档生成发版说明",
                        taskEn: "Synthesize 12 docs into release notes",
                        pct: 94,
                        time: "9.7s",
                      },
                    ].map((lane) => (
                      <div key={lane.bot.id} className="vm-lane-row">
                        <RealBotAvatar
                          bot={lane.bot}
                          size={38}
                          state={lane.pct === 100 ? "celebrate" : "working"}
                          busy={lane.pct < 100}
                          pokeKey={pokeTicks[lane.bot.id]}
                        />
                        <div className="vm-lane-body">
                          <div className="vm-lane-top">
                            <span className="vm-lane-name">
                              <strong>{lane.bot.name}</strong>
                              <span className="vm-lane-model">
                                <BrandBadge brand={lane.brand} />
                                <span>{lane.model}</span>
                              </span>
                            </span>
                            <span className="vm-lane-stat tabular">
                              {lane.pct}% · {lane.time}
                            </span>
                          </div>
                          <div className="vm-lane-desc">{zh ? lane.taskZh : lane.taskEn}</div>
                          <div className="vm-lane-track">
                            <div className="vm-lane-fill" style={{ width: `${lane.pct}%` }} />
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Right Column: Live 3pace Exclusive 3D Bot Roster */}
            <aside className="vignette-roster" aria-label={zh ? "实时 Bot 团队状态" : "Live Bot Team"}>
              <div className="vr-head">
                <span className="vr-kicker">
                  <Sparkles size={13} />
                  <span>{zh ? "3pace 专属 3D 弹簧形象" : "3pace 3D Spring Bots"}</span>
                </span>
                <span className="vr-hint">{zh ? "轻点互动" : "Tap to poke"}</span>
              </div>

              <div className="vr-bot-list">
                {bots.map((item) => (
                  <button
                    key={item.bot.id}
                    type="button"
                    className="vr-bot-row"
                    onClick={() => triggerPoke(item.bot.id)}
                  >
                    <RealBotAvatar
                      bot={item.bot}
                      size={44}
                      state={item.state}
                      followPointer
                      interactive={false}
                      pokeKey={pokeTicks[item.bot.id]}
                      pokeKind="bounce"
                    />
                    <div className="vr-bot-info">
                      <div className="vr-bot-name-row">
                        <span className="vr-bot-name">{item.bot.name}</span>
                        <span className="vr-bot-status">{zh ? item.statusZh : item.statusEn}</span>
                      </div>
                      <div className="vr-bot-model">
                        <BrandBadge brand={item.brand} />
                        <span>{item.model}</span>
                      </div>
                    </div>
                  </button>
                ))}
              </div>

              <div className="vr-foot-note">
                <Layers size={13} />
                <span>{zh ? "20 种专属几何体 · 12 种物理动作 · 8 态实时工作反馈" : "20 exclusive shapes · 12 spring motions · 8 live states"}</span>
              </div>
            </aside>
          </div>

          {/* Bottom Interactive 3D Shape Gallery Strip */}
          <div className="bot-cast-strip" aria-label={zh ? "3pace 3D Bot 形态一览" : "3pace 3D Bot Shapes"}>
            <div className="bot-cast-label">
              <span>{zh ? "全自研四元数 3D 形象" : "Native 3D Quaternion Cast"}</span>
              <span className="tabular">20 {zh ? "款形态" : "Shapes"}</span>
            </div>
            <div className="bot-cast-scroll">
              {BOT_SHAPE_SHOWCASE.map((item, i) => {
                const isSelected = activeCastIdx === i;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`bot-cast-chip ${isSelected ? "is-selected" : ""}`}
                    onClick={() => {
                      setActiveCastIdx(i);
                      triggerPoke(item.id);
                    }}
                  >
                    <RealBotAvatar
                      bot={{ id: item.id, avatarShape: item.shape, avatarColor: item.color }}
                      size={36}
                      state={isSelected ? "happy" : "idle"}
                      followPointer
                      interactive={false}
                      pokeKey={pokeTicks[item.id]}
                      pokeKind="spin"
                    />
                    <span>{zh ? item.labelZh : item.labelEn}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
