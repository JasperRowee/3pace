import { useState } from "react";
import { Check, GitBranch, ShieldCheck, Sparkles, Terminal, Users } from "lucide-react";
import { LIVING_CAST, RealBotAvatar, RealPersonAvatar } from "../components/RealAvatars.tsx";
import { useReveal } from "../hooks/useReveal.ts";
import type { Lang } from "../i18n/useLang.ts";

type WorkflowModeId = "fork" | "design" | "blind" | "queue";

interface WorkflowMode {
  id: WorkflowModeId;
  labelZh: string;
  labelEn: string;
  summaryZh: string;
  summaryEn: string;
  activeEdges: readonly string[];
  activeNodes: readonly string[];
  metricZh: string;
  metricEn: string;
  roomLines: readonly {
    who: "alex" | "mia" | "architect" | "reviewer" | "sentinel";
    name: string;
    roleZh: string;
    roleEn: string;
    textZh: string;
    textEn: string;
    time: string;
  }[];
}

const WORKFLOW_MODES: readonly WorkflowMode[] = [
  {
    id: "fork",
    labelZh: "并行 Fork",
    labelEn: "Parallel Fork",
    summaryZh: "一条需求同时拆出架构实现、安全审查与文档补齐 3 条并行分支，互不阻塞，收敛合流。",
    summaryEn: "One brief forks into 3 parallel branches—architecture, review, and docs—then converges cleanly.",
    activeEdges: ["e-brief-arch", "e-brief-rev", "e-brief-docs", "e-arch-gate", "e-rev-gate", "e-docs-gate"],
    activeNodes: ["brief", "arch", "rev", "docs", "gate"],
    metricZh: "3 路并行 · 耗时缩短 62%",
    metricEn: "3 parallel branches · 62% faster",
    roomLines: [
      {
        who: "alex",
        name: "Alex",
        roleZh: "产品负责人",
        roleEn: "Product Lead",
        textZh: "@Architect @Reviewer 同步推进 Nova Launch 的 blob-store 改造与单测。",
        textEn: "@Architect @Reviewer run the Nova Launch blob-store refactor & tests in parallel.",
        time: "14:02",
      },
      {
        who: "architect",
        name: "Architect",
        roleZh: "架构分支",
        roleEn: "Arch Branch",
        textZh: "Worktree #4 已完成原子落盘，42/42 单测全绿，等待合流。",
        textEn: "Worktree #4 atomic write complete—42/42 tests green, ready to join.",
        time: "14:03",
      },
      {
        who: "reviewer",
        name: "Reviewer",
        roleZh: "审校分支",
        roleEn: "Review Branch",
        textZh: "并行核对完 2 处边界锁竞争，已直接附在原位 Hunk Diff。",
        textEn: "Audited 2 lock edge cases in parallel and attached inline hunk diffs.",
        time: "14:04",
      },
    ],
  },
  {
    id: "design",
    labelZh: "Design First",
    labelEn: "Design First",
    summaryZh: "先落设计规范与接口契约，由队友 P2P 签字锁版后，再自动解锁下游并行编码。",
    summaryEn: "Lock the architecture spec first; peer P2P sign-off automatically unlocks downstream coding.",
    activeEdges: ["e-brief-docs", "e-docs-arch", "e-arch-rev", "e-rev-gate"],
    activeNodes: ["brief", "docs", "arch", "rev", "gate"],
    metricZh: "先审规范 · 返工率下降 78%",
    metricEn: "Spec-locked · 78% fewer rewrites",
    roomLines: [
      {
        who: "mia",
        name: "Mia",
        roleZh: "核心工程师",
        roleEn: "Staff Eng",
        textZh: "先把 v0.5-release-plan.md 的存储契约拍板，再放 Architect 动代码。",
        textEn: "Let's sign off the storage contract in v0.5-release-plan.md before coding.",
        time: "14:10",
      },
      {
        who: "architect",
        name: "Architect",
        roleZh: "契约起草",
        roleEn: "Spec Draft",
        textZh: "已输出 SHA-256 寻址与断网队列 RFC，进入待签字门禁。",
        textEn: "Drafted the SHA-256 addressing & offline queue RFC—awaiting gate sign-off.",
        time: "14:11",
      },
      {
        who: "sentinel",
        name: "Sentinel",
        roleZh: "门禁守卫",
        roleEn: "Gatekeeper",
        textZh: "计划卡已推送给 Alex 与 Mia，任一队友签字即刻解锁编码节点。",
        textEn: "Plan Card sent to Alex & Mia—peer approval unlocks the build stage.",
        time: "14:11",
      },
    ],
  },
  {
    id: "blind",
    labelZh: "多评委盲选",
    labelEn: "Blind Judge",
    summaryZh: "隐藏模型身份，由多模型独立产出方案并交由 Reviewer 盲评打分，择优合并。",
    summaryEn: "Models draft blindly without identity bias; Reviewer scores each patch and merges the winner.",
    activeEdges: ["e-brief-arch", "e-brief-docs", "e-arch-rev", "e-docs-rev", "e-rev-gate"],
    activeNodes: ["brief", "arch", "docs", "rev", "gate"],
    metricZh: "盲评去偏 · 最优补丁直出",
    metricEn: "Unbiased blind pick · best patch wins",
    roomLines: [
      {
        who: "alex",
        name: "Alex",
        roleZh: "发起盲选",
        roleEn: "Blind Prompt",
        textZh: "针对增量同步冲突策略，开两路盲写方案，让 Reviewer 匿名评。",
        textEn: "Run two blind proposals for conflict resolution and let Reviewer score them.",
        time: "14:18",
      },
      {
        who: "reviewer",
        name: "Reviewer",
        roleZh: "盲评裁决",
        roleEn: "Blind Judge",
        textZh: "候选 A 零锁等待且边界更完整（9.4 vs 8.1），已标记为胜出补丁。",
        textEn: "Candidate A is lock-free with stronger edge coverage (9.4 vs 8.1)—selected.",
        time: "14:19",
      },
      {
        who: "sentinel",
        name: "Sentinel",
        roleZh: "审计留痕",
        roleEn: "Audit Trail",
        textZh: "胜率自动回写本地 Model Lab，全程不上传任何私有代码。",
        textEn: "Win-rate logged to local Model Lab with zero private code uploaded.",
        time: "14:20",
      },
    ],
  },
  {
    id: "queue",
    labelZh: "自领队列",
    labelEn: "Self-Claim Queue",
    summaryZh: "空闲 Agent 主动认领积压任务并上报状态环，遇到高危本机命令自动停机等机主拍板。",
    summaryEn: "Idle agents self-claim queued tasks and pause cleanly whenever an owner-only local shell op appears.",
    activeEdges: ["e-brief-arch", "e-arch-rev", "e-brief-docs", "e-rev-gate", "e-docs-gate"],
    activeNodes: ["brief", "arch", "docs", "rev", "gate"],
    metricZh: "空闲自领 · 零死锁等待",
    metricEn: "Autonomous claim · zero deadlock",
    roomLines: [
      {
        who: "architect",
        name: "Architect",
        roleZh: "主动认领",
        roleEn: "Self-Claim",
        textZh: "队列 #18（Safari WebGPU 回退）已认领，正在本机沙盒复现。",
        textEn: "Claimed Queue #18 (WebGPU fallback) and reproducing inside local sandbox.",
        time: "14:26",
      },
      {
        who: "sentinel",
        name: "Sentinel",
        roleZh: "本机护栏",
        roleEn: "Local Guard",
        textZh: "检测到 `git worktree merge` 涉及本机仓库，已挂起等待机主本人确认。",
        textEn: "Paused `git worktree merge`—strictly waiting for host owner approval.",
        time: "14:27",
      },
      {
        who: "mia",
        name: "Mia",
        roleZh: "队友围观",
        roleEn: "Teammate",
        textZh: "我这边看到任务卡了，本机命令只给 Alex 弹确认，边界很干净。",
        textEn: "I see the task card, and local shell stays locked strictly to Alex's Mac.",
        time: "14:28",
      },
    ],
  },
];

interface DagNodePos {
  id: string;
  x: number;
  y: number;
  labelZh: string;
  labelEn: string;
  subZh: string;
  subEn: string;
}

const DAG_NODES: readonly DagNodePos[] = [
  { id: "brief", x: 64, y: 162, labelZh: "Alex 需求", labelEn: "Alex Brief", subZh: "房间触发", subEn: "Room Trigger" },
  { id: "docs", x: 248, y: 66, labelZh: "Editor", labelEn: "Editor", subZh: "规范 / RFC", subEn: "Spec / RFC" },
  { id: "arch", x: 248, y: 162, labelZh: "Architect", labelEn: "Architect", subZh: "并行实现", subEn: "Worktree" },
  { id: "rev", x: 248, y: 258, labelZh: "Reviewer", labelEn: "Reviewer", subZh: "审校 / 盲评", subEn: "Review / Judge" },
  { id: "gate", x: 458, y: 162, labelZh: "Sentinel 门禁", labelEn: "Sentinel Gate", subZh: "合流拍板", subEn: "Merge Sign-off" },
];

const DAG_EDGES: readonly { id: string; d: string }[] = [
  { id: "e-brief-docs", d: "M 102 152 C 154 140, 166 66, 206 66" },
  { id: "e-brief-arch", d: "M 104 162 C 148 162, 166 162, 206 162" },
  { id: "e-brief-rev", d: "M 102 172 C 154 184, 166 258, 206 258" },
  { id: "e-docs-arch", d: "M 248 92 C 276 114, 276 122, 248 136" },
  { id: "e-arch-rev", d: "M 248 188 C 276 210, 276 218, 248 232" },
  { id: "e-docs-rev", d: "M 288 78 C 344 102, 344 222, 288 246" },
  { id: "e-docs-gate", d: "M 290 66 C 356 66, 366 144, 404 154" },
  { id: "e-arch-gate", d: "M 290 162 C 340 162, 364 162, 404 162" },
  { id: "e-rev-gate", d: "M 290 258 C 356 258, 366 180, 404 170" },
];

export function DesktopTeamFlow({ lang }: { lang: Lang }) {
  const zh = lang === "zh";
  const reveal = useReveal(0.14);

  const [modeId, setModeId] = useState<WorkflowModeId>("fork");
  const [planApproved, setPlanApproved] = useState(false);
  const [shellApproved, setShellApproved] = useState(false);
  const [sentinelPoke, setSentinelPoke] = useState(0);

  const mode = WORKFLOW_MODES.find((m) => m.id === modeId) ?? WORKFLOW_MODES[0]!;
  const anyApproved = planApproved || shellApproved;

  const togglePlan = () => {
    setPlanApproved((prev) => !prev);
    setSentinelPoke((n) => n + 1);
  };

  const toggleShell = () => {
    setShellApproved((prev) => !prev);
    setSentinelPoke((n) => n + 1);
  };

  return (
    <section id="team-flow" className="dk-band dk-team-band">
      <div
        ref={reveal.ref}
        className={`dk-shell dk-reveal ${reveal.visible ? "is-in" : ""}`}
      >
        {/* Asymmetric Offset Editorial Header */}
        <header className="dk-team-head">
          <div className="dk-team-head-left">
            <span className="dk-act-index tabular">ACT 01 / WORKFLOW NET</span>
            <h2 className="dk-display-h2">
              {zh ? (
                <>
                  不是人聊人的群，
                  <br />
                  是会自己派单的协作剧场。
                </>
              ) : (
                <>
                  Not a noisy chat room—
                  <br />a self-orchestrating theater.
                </>
              )}
            </h2>
          </div>

          <div className="dk-team-head-right">
            <p className="dk-editorial-lead">
              {zh
                ? "真人与多个专属 Agent 同处一个项目房间，任务沿着可视化 Workflow Net 自动分叉、盲评与合流；跨机审批与本机权限严格分层。"
                : "Humans and specialized agents share one project room. Work forks, blind-reviews, and converges along a live Workflow Net with crisp approval boundaries."}
            </p>

            <div className="dk-mode-ribbon" role="tablist" aria-label={zh ? "工作流模式" : "Workflow Modes"}>
              {WORKFLOW_MODES.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={modeId === item.id}
                  onClick={() => setModeId(item.id)}
                  className={`dk-mode-pill ${modeId === item.id ? "is-active" : ""}`}
                >
                  <GitBranch size={12.5} />
                  <span>{zh ? item.labelZh : item.labelEn}</span>
                </button>
              ))}
            </div>
          </div>
        </header>

        {/* Three-Plane Layered Theater (1260px wide) */}
        <div className="dk-theater">
          {/* Plane 1 (Left Foreground): Organic Paper Live Room Slice */}
          <div className="dk-plane-room">
            <div className="dk-room-bar">
              <div className="dk-room-ident">
                <span className="dk-live-dot" aria-hidden="true" />
                <strong>#nova-launch</strong>
                <span className="dk-room-count tabular">
                  {zh ? "2 真人 · 3 Agent" : "2 Humans · 3 Agents"}
                </span>
              </div>
              <span className="dk-room-badge">Iroh E2EE</span>
            </div>

            <div className="dk-room-feed">
              {mode.roomLines.map((line, idx) => (
                <div key={`${mode.id}-${idx}`} className="dk-room-entry">
                  <div className="dk-room-av">
                    {line.who === "alex" ? (
                      <RealPersonAvatar initials="AL" bg="#EFECE6" color="#1B1D22" size={34} />
                    ) : line.who === "mia" ? (
                      <RealPersonAvatar initials="MI" bg="#E8EFF8" color="#173056" size={34} />
                    ) : (
                      <span className="dk-bot-ring">
                        <RealBotAvatar
                          bot={LIVING_CAST[line.who]}
                          size={36}
                          state={line.who === "sentinel" && anyApproved ? "happy" : "working"}
                          followPointer={false}
                        />
                      </span>
                    )}
                  </div>
                  <div className="dk-room-copy">
                    <div className="dk-room-meta">
                      <span className="dk-room-who">{line.name}</span>
                      <span className="dk-room-role">{zh ? line.roleZh : line.roleEn}</span>
                      <span className="dk-room-time tabular">{line.time}</span>
                    </div>
                    <p className="dk-room-text">{zh ? line.textZh : line.textEn}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Plane 2 (Center Main Stage): True SVG Bezier Workflow Net DAG */}
          <div className="dk-plane-dag">
            <div className="dk-dag-top">
              <div className="dk-dag-title">
                <Sparkles size={14} />
                <span>{zh ? mode.labelZh : mode.labelEn}</span>
              </div>
              <span className="dk-dag-metric tabular">
                {zh ? mode.metricZh : mode.metricEn}
              </span>
            </div>

            <p className="dk-dag-caption">{zh ? mode.summaryZh : mode.summaryEn}</p>

            <div className="dk-dag-canvas">
              <svg
                viewBox="0 0 532 320"
                className="dk-dag-svg"
                role="img"
                aria-label={zh ? "Workflow Net 有向无环图" : "Workflow Net DAG"}
              >
                <defs>
                  <linearGradient id="dkFlowGrad" x1="0%" y1="0%" x2="100%" y2="0%">
                    <stop offset="0%" stopColor="#0B0C0F" stopOpacity="0.22" />
                    <stop offset="50%" stopColor="#16A34A" stopOpacity="0.95" />
                    <stop offset="100%" stopColor="#0B0C0F" stopOpacity="0.88" />
                  </linearGradient>
                  <filter id="dkGlow" x="-20%" y="-20%" width="140%" height="140%">
                    <feGaussianBlur stdDeviation="2.5" result="blur" />
                    <feMerge>
                      <feMergeNode in="blur" />
                      <feMergeNode in="SourceGraphic" />
                    </feMerge>
                  </filter>
                </defs>

                {/* Base muted edges */}
                {DAG_EDGES.map((edge) => {
                  const isActive = mode.activeEdges.includes(edge.id);
                  return (
                    <g key={edge.id}>
                      <path
                        d={edge.d}
                        fill="none"
                        stroke={isActive ? "rgba(11, 12, 15, 0.16)" : "rgba(11, 12, 15, 0.06)"}
                        strokeWidth={isActive ? 2.2 : 1.25}
                        strokeLinecap="round"
                      />
                      {isActive && (
                        <path
                          d={edge.d}
                          fill="none"
                          stroke="url(#dkFlowGrad)"
                          strokeWidth={2.4}
                          strokeLinecap="round"
                          strokeDasharray="10 14"
                          filter="url(#dkGlow)"
                          className="dk-dag-flow-path"
                        />
                      )}
                    </g>
                  );
                })}

                {/* DAG Nodes */}
                {DAG_NODES.map((node) => {
                  const isActive = mode.activeNodes.includes(node.id);
                  const isGate = node.id === "gate";
                  const gateGreen = isGate && anyApproved;
                  return (
                    <g
                      key={node.id}
                      transform={`translate(${node.x}, ${node.y})`}
                      className={`dk-dag-node ${isActive ? "is-active" : ""}`}
                    >
                      <rect
                        x={isGate ? -58 : -48}
                        y={-26}
                        width={isGate ? 116 : 96}
                        height={52}
                        rx={14}
                        fill={gateGreen ? "#ECFDF3" : isActive ? "#FFFFFF" : "#F6F6F4"}
                        stroke={
                          gateGreen
                            ? "#16A34A"
                            : isActive
                              ? "rgba(11, 12, 15, 0.24)"
                              : "rgba(11, 12, 15, 0.08)"
                        }
                        strokeWidth={isActive ? 1.4 : 1}
                      />
                      <circle
                        cx={isGate ? -44 : -33}
                        cy={-8}
                        r={3.8}
                        fill={gateGreen ? "#16A34A" : isActive ? "#0B0C0F" : "rgba(11,12,15,0.22)"}
                      />
                      <text
                        x={isGate ? -34 : -23}
                        y={-4}
                        fontSize="11.5"
                        fontWeight="680"
                        fill="#0B0C0F"
                        fontFamily="var(--font-sans)"
                      >
                        {zh ? node.labelZh : node.labelEn}
                      </text>
                      <text
                        x={-36}
                        y={14}
                        fontSize="9.8"
                        fontWeight="500"
                        fill="#646A76"
                        fontFamily="var(--font-sans)"
                      >
                        {zh ? node.subZh : node.subEn}
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>
          </div>

          {/* Plane 3 (Bottom-Right Overlapping Tilted Stamp Ticket) */}
          <aside className="dk-plane-ticket" aria-label={zh ? "双层审批边界" : "Dual Approval Boundaries"}>
            <div className="dk-ticket-head">
              <div className="dk-ticket-sentinel">
                <RealBotAvatar
                  bot={LIVING_CAST.sentinel}
                  size={48}
                  state={planApproved && shellApproved ? "celebrate" : anyApproved ? "happy" : "approval"}
                  pokeKey={sentinelPoke}
                  pokeKind="bounce"
                  followPointer
                />
                <div>
                  <div className="dk-ticket-kicker">
                    <ShieldCheck size={12.5} />
                    <span>{zh ? "Sentinel 审批邮戳" : "Sentinel Sign-Off Ticket"}</span>
                  </div>
                  <div className="dk-ticket-sub">
                    {planApproved && shellApproved
                      ? zh
                        ? "两层边界均已清晰放行"
                        : "Both tiers cleanly signed off"
                      : zh
                        ? "点按体验两类边界的严格隔离"
                        : "Click to test both approval tiers"}
                  </div>
                </div>
              </div>
            </div>

            <div className="dk-ticket-perf" aria-hidden="true" />

            {/* Row 01: Peer P2P Plan Card */}
            <div className={`dk-stamp-row ${planApproved ? "is-approved" : ""}`}>
              <div className="dk-stamp-meta">
                <span className="dk-stamp-num tabular">01</span>
                <span className="dk-stamp-title">
                  <Users size={12.5} />
                  <span>{zh ? "计划任务卡 · 队友 P2P 跨机批准" : "Plan Card · Peer P2P Approval"}</span>
                </span>
              </div>
              <div className="dk-stamp-detail">
                <code>Nova Launch · v0.5-release-plan.md</code>
                <button
                  type="button"
                  onClick={togglePlan}
                  className={`dk-stamp-btn ${planApproved ? "is-done" : ""}`}
                >
                  {planApproved ? (
                    <>
                      <Check size={13} />
                      <span>{zh ? "已跨机放行" : "Peer Approved"}</span>
                    </>
                  ) : (
                    <span>{zh ? "队友一键批准" : "Approve as Peer"}</span>
                  )}
                </button>
              </div>
            </div>

            {/* Row 02: Host-Only Local OS / Shell */}
            <div className={`dk-stamp-row ${shellApproved ? "is-approved" : ""}`}>
              <div className="dk-stamp-meta">
                <span className="dk-stamp-num tabular">02</span>
                <span className="dk-stamp-title">
                  <Terminal size={12.5} />
                  <span>{zh ? "本机 OS / Shell · 仅机主本人放行" : "Local OS / Shell · Owner-Only"}</span>
                </span>
              </div>
              <div className="dk-stamp-detail">
                <code>git worktree merge --ff-only</code>
                <button
                  type="button"
                  onClick={toggleShell}
                  className={`dk-stamp-btn dk-stamp-btn-owner ${shellApproved ? "is-done" : ""}`}
                >
                  {shellApproved ? (
                    <>
                      <Check size={13} />
                      <span>{zh ? "机主已放行" : "Owner Signed"}</span>
                    </>
                  ) : (
                    <span>{zh ? "仅机主确认" : "Host Sign-Off"}</span>
                  )}
                </button>
              </div>
            </div>
          </aside>
        </div>
      </div>
    </section>
  );
}
