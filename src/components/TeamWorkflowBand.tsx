import "../styles/redesign.css";
import { useState } from "react";
import { Check, GitBranch, ShieldCheck } from "lucide-react";
import { useFlagshipModels } from "../config/models.ts";
import { useIsMobile } from "../hooks/useIsMobile.ts";
import { useReveal } from "../hooks/useReveal.ts";
import type { Lang } from "../i18n/useLang.ts";
import { LIVING_CAST, RealBotAvatar, RealPersonAvatar } from "./RealAvatars.tsx";

type TeamLens = "roster" | "dag" | "approval";
type RhythmId = "parallel" | "design_first" | "blind" | "self_claim";

export function TeamWorkflowBand({ lang }: { lang: Lang }) {
  const zh = lang === "zh";
  const isMobile = useIsMobile(768);
  const models = useFlagshipModels();
  const reveal = useReveal(0.12);

  const [lens, setLens] = useState<TeamLens>("roster");
  const [rhythm, setRhythm] = useState<RhythmId>("parallel");
  const [planApproved, setPlanApproved] = useState(false);
  const [osApproved, setOsApproved] = useState(false);
  const [pokeTick, setPokeTick] = useState(0);

  const rhythms: readonly {
    id: RhythmId;
    labelZh: string;
    labelEn: string;
    descZh: string;
    descEn: string;
  }[] = [
    {
      id: "parallel",
      labelZh: "并行 Fork 派单",
      labelEn: "Parallel Fork",
      descZh: "主控节点拆成多路并行分支，各自指定模型与隔离 Worktree，完成后汇入终审节点。",
      descEn: "Splits into parallel lanes with explicit models & isolated worktrees before final review.",
    },
    {
      id: "design_first",
      labelZh: "Design First 对齐",
      labelEn: "Design First",
      descZh: "先弹结构化需求对齐卡（<=5 题含推荐项），拍板沉淀 Design Spec 后自动唤醒执行。",
      descEn: "Pops a structured interview card first, commits a Design Spec, then auto-wakes execution.",
    },
    {
      id: "blind",
      labelZh: "多评委盲选",
      labelEn: "Blind Arena",
      descZh: "多个候选模型匿名并行解题，评审择优后再合入主分支，零品牌偏见。",
      descEn: "Multiple models solve anonymously in parallel; best diff merges after unbiased judging.",
    },
    {
      id: "self_claim",
      labelZh: "自领 Ticket 队列",
      labelEn: "Self-Claim Queue",
      descZh: "任务池按成员擅长领域自动认领与交接，支持只读讨论频道与执行频道随时切换。",
      descEn: "Specialists claim tickets from a shared queue with clean handoffs and read-only discuss mode.",
    },
  ];

  const activeRhythm = rhythms.find((r) => r.id === rhythm) ?? rhythms[0]!;

  const roomMembers = [
    {
      kind: "human" as const,
      name: "Alex",
      tagZh: "Owner · 真人",
      tagEn: "Owner · Human",
      actZh: "在群内 @Architect 发起 v0.5 发布流，实时围观共享终端与文档 Diff",
      actEn: "Dispatched v0.5 release flow via @Architect, watching live terminal & diffs",
      statusZh: "在线主持",
      statusEn: "Leading",
    },
    {
      kind: "bot" as const,
      castKey: "architect" as const,
      tagZh: `项目专属 · ${models.claude}`,
      tagEn: `Project Bot · ${models.claude}`,
      actZh: "已按 3pace.md 规范拆出 3 条并行分支，正在隔离 Worktree 跑单测",
      actEn: "Split into 3 parallel lanes under 3pace.md norms; running tests in worktree",
      statusZh: "editing",
      statusEn: "editing",
    },
    {
      kind: "bot" as const,
      castKey: "reviewer" as const,
      tagZh: `全局常驻 · ${models.openai}`,
      tagEn: `Global Bot · ${models.openai}`,
      actZh: "交叉审查并发边界与类型安全，给出 2 处原位 Hunk 修改建议",
      actEn: "Cross-reviewing race conditions & types with 2 inline hunk suggestions",
      statusZh: "reviewing",
      statusEn: "reviewing",
    },
    {
      kind: "bot" as const,
      castKey: "sentinel" as const,
      tagZh: "写前护栏 · 零死锁",
      tagEn: "Guardrail · Zero-Deadlock",
      actZh: "已拦截共享项目发布推送，等待真人确认放行并记录审计日志",
      actEn: "Paused shared release push; waiting for human sign-off & audit log",
      statusZh: "waiting_approval",
      statusEn: "waiting_approval",
      amber: true,
    },
  ];

  return (
    <section
      id="team-flow"
      className="r-band r-band--hairline-top"
      aria-label={zh ? "团队集成、自定义工作流与执行审批" : "Team integration, workflows & approvals"}
    >
      <div className="container">
        <div ref={reveal.ref} className={`choreo-group ${reveal.visible ? "is-in" : ""}`}>
          <p className="r-eyebrow st-1">
            <span className="r-eyebrow-num">01</span>
            <span aria-hidden="true">·</span>
            <span>{zh ? "团队集成 · 工作流派单 · 审批边界" : "TEAM · WORKFLOW NETS · APPROVALS"}</span>
          </p>

          <h2 className="r-h2 st-2">
            {zh ? (
              <>
                多 Agent 融入真实团队，
                <br />
                自定义派单流，审批边界清清楚楚。
              </>
            ) : (
              <>
                Multi-agent teams, custom DAG dispatch,
                <br />
                and crystal-clear approval boundaries.
              </>
            )}
          </h2>

          <p className="r-lead st-3">
            {zh
              ? "真人队友与全局/项目专属 AI 共享同一份 3pace.md 规范与实时画面；用可视化 Workflow Net 编排串行、并行、盲选与评审节点，并把「谁能自动做、谁能跨机批、谁必须本机确认」一次讲透。"
              : "Humans and global/project AI agents share one 3pace.md norm file and live screen. Orchestrate sequential, forked, blind, and review DAGs with unambiguous human sign-off rules."}
          </p>
        </div>

        {/* 3-Lens Hairline Rail */}
        <div className="r-tab-rail" role="tablist" aria-label={zh ? "切换团队与工作流视角" : "Switch team & workflow lens"}>
          <button
            type="button"
            role="tab"
            aria-selected={lens === "roster"}
            className={`r-tab-btn ${lens === "roster" ? "is-active" : ""}`}
            onClick={() => setLens("roster")}
          >
            <span className="r-tab-num">01 / A</span>
            <span className="r-tab-title">{zh ? "多 Agent 与团队集成" : "Multi-Agent Team Rooms"}</span>
            <span className="r-tab-sub">{zh ? "真人 + 专属 Bot + 共享规范与状态环" : "Humans + Bots + shared 3pace.md"}</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={lens === "dag"}
            className={`r-tab-btn ${lens === "dag" ? "is-active" : ""}`}
            onClick={() => setLens("dag")}
          >
            <span className="r-tab-num">01 / B</span>
            <span className="r-tab-title">{zh ? "自定义工作流与派单" : "Custom Workflow Nets"}</span>
            <span className="r-tab-sub">{zh ? "6 种协作节奏 + Lego DAG + 临时流" : "6 rhythms + visual Lego DAG"}</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={lens === "approval"}
            className={`r-tab-btn ${lens === "approval" ? "is-active" : ""}`}
            onClick={() => setLens("approval")}
          >
            <span className="r-tab-num">01 / C</span>
            <span className="r-tab-title">{zh ? "执行审批聊清楚" : "Clear Approval Gates"}</span>
            <span className="r-tab-sub">{zh ? "P2P 跨机审批 vs 本机 OS 权限红线" : "P2P plan sign-off vs local OS lock"}</span>
          </button>
        </div>

        <div className="tw-stage">
          {/* Left Focused Interactive Slice */}
          <div role="tabpanel">
            {lens === "roster" && (
              <div className="tw-roster">
                {roomMembers.map((m) => (
                  <div key={m.kind === "human" ? m.name : m.castKey} className="tw-member-row">
                    {m.kind === "human" ? (
                      <RealPersonAvatar initials="AX" size={40} online={true} />
                    ) : (
                      <RealBotAvatar
                        bot={LIVING_CAST[m.castKey]}
                        size={42}
                        state={m.amber ? "approval" : "working"}
                        playing={!isMobile || m.castKey === "architect"}
                        interactive={true}
                      />
                    )}
                    <div style={{ minWidth: 0 }}>
                      <div className="tw-member-name">
                        <span>{m.kind === "human" ? m.name : LIVING_CAST[m.castKey].name}</span>
                        <span className="tw-tag">{zh ? m.tagZh : m.tagEn}</span>
                      </div>
                      <div className="tw-member-act">{zh ? m.actZh : m.actEn}</div>
                    </div>
                    <span className="tw-status-pill">
                      <span className={`tw-dot ${m.amber ? "is-amber" : ""}`} aria-hidden="true" />
                      <span>{zh ? m.statusZh : m.statusEn}</span>
                    </span>
                  </div>
                ))}
              </div>
            )}

            {lens === "dag" && (
              <div>
                <div className="tw-rhythm-bar" role="group" aria-label={zh ? "切换工作流模式" : "Select workflow mode"}>
                  {rhythms.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      className={`r-pill ${rhythm === r.id ? "is-active" : ""}`}
                      onClick={() => {
                        setRhythm(r.id);
                        setPokeTick((n) => n + 1);
                      }}
                    >
                      <GitBranch size={13} aria-hidden="true" />
                      <span>{zh ? r.labelZh : r.labelEn}</span>
                    </button>
                  ))}
                </div>

                <div className="tw-dag">
                  <div className="tw-dag-row">
                    <span className="tw-dag-stage">STAGE 01</span>
                    <div className="tw-dag-nodes">
                      <span className={`tw-dag-node ${rhythm === "design_first" ? "is-highlight" : ""}`}>
                        <RealBotAvatar bot={LIVING_CAST.docs} size={28} state="idle" playing={false} interactive={false} />
                        <span>{zh ? "需求对齐卡 & Design Spec" : "Interview Card & Design Spec"}</span>
                      </span>
                    </div>
                  </div>

                  <div className="tw-dag-row">
                    <span className="tw-dag-stage">STAGE 02 · FORK</span>
                    <div className="tw-dag-nodes">
                      <span className={`tw-dag-node ${rhythm === "parallel" || rhythm === "blind" ? "is-highlight" : ""}`}>
                        <RealBotAvatar bot={LIVING_CAST.architect} size={28} state="working" playing={!isMobile} interactive={false} pokeKey={pokeTick} />
                        <span>Architect · {models.claude}</span>
                      </span>
                      <span className={`tw-dag-node ${rhythm === "parallel" || rhythm === "blind" ? "is-highlight" : ""}`}>
                        <RealBotAvatar bot={LIVING_CAST.reviewer} size={28} state="working" playing={false} interactive={false} />
                        <span>Reviewer · {models.openai}</span>
                      </span>
                      <span className={`tw-dag-node ${rhythm === "self_claim" ? "is-highlight" : ""}`}>
                        <RealBotAvatar bot={LIVING_CAST.router} size={28} state="searching" playing={false} interactive={false} />
                        <span>Router · {models.gemini}</span>
                      </span>
                    </div>
                  </div>

                  <div className="tw-dag-row">
                    <span className="tw-dag-stage">STAGE 03 · GATE</span>
                    <div className="tw-dag-nodes">
                      <span className="tw-dag-node is-highlight">
                        <RealBotAvatar bot={LIVING_CAST.sentinel} size={28} state="approval" playing={false} interactive={false} />
                        <span>{zh ? "计划审批门 → 终审验收打回闭环" : "Approval Gate → Final Audit Loop"}</span>
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {lens === "approval" && (
              <div className="tw-approval-matrix">
                <div className="tw-boundary-row">
                  <span className="tw-boundary-k">{zh ? "01 · 只读调研" : "01 · READ-ONLY"}</span>
                  <span className="tw-boundary-v">
                    {zh
                      ? "读代码、查文档、跑只读分析或进入「讨论模式」——默认零弹窗畅通，绝不打断思路。"
                      : "Reading files, searching specs, or Discuss Mode—flows freely with zero nagging popups."}
                  </span>
                  <span className="tw-boundary-scope is-green">{zh ? "自动放行" : "Auto-Allow"}</span>
                </div>

                <div className="tw-boundary-row">
                  <span className="tw-boundary-k">{zh ? "02 · 计划与任务卡" : "02 · WORKFLOW PLAN"}</span>
                  <span className="tw-boundary-v">
                    {zh
                      ? "方案审批、任务拆分与执行开工——群内任意真人队友均可通过 Iroh P2P 跨机批准、取消或中止。"
                      : "Plan sign-off & task cards—any human teammate in the room can approve, cancel, or stop via P2P relay."}
                  </span>
                  <button
                    type="button"
                    className={`r-pill ${planApproved ? "is-approved" : ""}`}
                    onClick={() => setPlanApproved((v) => !v)}
                  >
                    {planApproved ? (
                      <>
                        <Check size={13} />
                        <span>{zh ? "队友已 P2P 批准" : "Approved via P2P"}</span>
                      </>
                    ) : (
                      <span>{zh ? "模拟队友批准" : "Approve Plan"}</span>
                    )}
                  </button>
                </div>

                <div className="tw-boundary-row">
                  <span className="tw-boundary-k">{zh ? "03 · 本机 OS 与写入" : "03 · LOCAL OS / SHELL"}</span>
                  <span className="tw-boundary-v">
                    {zh
                      ? "本机终端命令、文件写入、外部副作用与桌面操控——严格锁定在 Bot 机主本人电脑上放行，队友不可越权代批。"
                      : "Terminal mutations, local writes & macOS actions—strictly locked to the Bot owner's own machine."}
                  </span>
                  <button
                    type="button"
                    className={`r-pill ${osApproved ? "is-approved" : "is-primary"}`}
                    onClick={() => setOsApproved((v) => !v)}
                  >
                    <ShieldCheck size={13} />
                    <span>{osApproved ? (zh ? "机主已单次放行" : "Owner Signed Off") : zh ? "仅机主可拍板" : "Owner-Only Gate"}</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Right Editorial Summary Column */}
          <aside className="ws-aside">
            <div className="ws-aside-actors">
              <RealBotAvatar
                bot={lens === "roster" ? LIVING_CAST.architect : lens === "dag" ? LIVING_CAST.router : LIVING_CAST.sentinel}
                size={46}
                state={lens === "approval" && (planApproved || osApproved) ? "celebrate" : "idle"}
                playing={true}
                pokeKey={pokeTick}
              />
            </div>

            <h3 className="ws-aside-heading">
              {lens === "roster"
                ? zh
                  ? "不是各自开十个孤立窗口，而是人机同房实时协同。"
                  : "No ten isolated tabs—humans and agents share one room."
                : lens === "dag"
                  ? zh
                    ? activeRhythm.labelZh
                    : activeRhythm.labelEn
                  : zh
                    ? "把「谁拍板、在哪拍板」写进协议，而不是靠嘴约束。"
                    : "Approval rules live in the protocol, not wishful prompts."}
            </h3>

            <p className="ws-aside-copy">
              {lens === "roster"
                ? zh
                  ? "每个项目拥有共享 3pace.md 记忆与团队角色；支持 @真人 防劫持、按成员/自动/按模型派单，点击顶部状态环即可实时围观任意 Bot 的终端与共享浏览器。"
                  : "Projects share 3pace.md memory and roles, with @human anti-hijack routing and instant live-screen observation from the top room pill."
                : lens === "dag"
                  ? zh
                    ? activeRhythm.descZh
                    : activeRhythm.descEn
                  : zh
                    ? "受限操作永远不会静默报 403 卡死流程，而是生成清晰可交互的 ActionCard 进入待办队列，支持单次放行、永久授权或拒绝，全程本地审计留痕。"
                    : "Restricted actions never silently fail with 403—they surface an interactive ActionCard for allow-once, allow-always, or deny with full local audit logs."}
            </p>
          </aside>
        </div>
      </div>
    </section>
  );
}
