import type {
  ApprovalReleasePolicy,
  Bot,
  BotGuardrailRule,
  DiscussionChannelState,
  DiscussionStyleId,
  Group,
  Project,
  RhythmDesignFirst,
  WorkflowNetDefinition,
  WorkflowNetKind,
  WorkflowNetNodeRunState,
  WorkflowNetRun,
  WorkflowTopMode,
} from "@3pace/shared";
import { Switch, cn } from "@3pace/ui";
import {
  Check,
  GitBranch,
  Loader2,
  Play,
  Plus,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
} from "lucide-react";
import { useMemo, useState } from "react";
import { desktopApi } from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
import {
  buildGroupPatchForRhythm,
  designFirstToSpecSplit,
  extractSlimFieldsFromRhythm,
  resolveEffectiveRhythms,
  slimFieldsToCoreWorkflowRhythm,
} from "./ComposerControls.tsx";
import { WorkflowNetEditorModal } from "./WorkflowNetEditorModal.tsx";

const TOP_MODE_OPTIONS: ReadonlyArray<{
  value: WorkflowTopMode;
  label: string;
  desc: string;
}> = [
  { value: "none", label: "无", desc: "默认零束缚，满血缓存" },
  { value: "discuss", label: "只读", desc: "讨论/调研/审阅，不动手" },
  { value: "execute", label: "可写", desc: "放手执行与交付" },
];

const DISCUSSION_STYLE_OPTIONS: ReadonlyArray<{
  id: DiscussionStyleId;
  label: string;
}> = [
  { id: "free", label: "自由讨论" },
  { id: "listen", label: "倾听收集" },
  { id: "research_first", label: "先调研再聊" },
  { id: "interview", label: "采访式追问" },
];

const DESIGN_FIRST_OPTIONS: ReadonlyArray<{
  value: RhythmDesignFirst;
  label: string;
}> = [
  { value: "auto", label: "自动" },
  { value: "off", label: "直接干" },
  { value: "self_design", label: "先想透再干" },
  { value: "align_first", label: "先拍板再干" },
];

const EXECUTION_STYLE_OPTIONS: ReadonlyArray<{
  value: "auto" | "direct" | "tdd" | "verify_on_edit";
  label: string;
}> = [
  { value: "auto", label: "自动" },
  { value: "direct", label: "直写" },
  { value: "tdd", label: "TDD" },
  { value: "verify_on_edit", label: "改后即验" },
];

const VERIFICATION_OPTIONS: ReadonlyArray<{
  value: "auto" | "off" | "basic_check" | "full_test";
  label: string;
}> = [
  { value: "auto", label: "自动" },
  { value: "off", label: "免验" },
  { value: "basic_check", label: "基础检查" },
  { value: "full_test", label: "全量测试" },
];

interface GuardrailRowEntry {
  key: string;
  scope: "bot" | "project";
  ownerId: string;
  ownerLabel: string;
  rule: BotGuardrailRule;
}

function summarizeStandingTrigger(net: WorkflowNetDefinition): string {
  const trigger = net.nodes.find((n) => n.type === "trigger");
  if (!trigger) return "常驻监听";
  const c = trigger.config ?? {};
  switch (c.triggerKind) {
    case "email":
      return c.matchFilter?.trim() ? `邮件: ${c.matchFilter.trim()}` : "邮件触发";
    case "cron":
      return c.schedule?.trim() ? `定时: ${c.schedule.trim()}` : "定时触发";
    case "webhook":
      return c.matchFilter?.trim() ? `Webhook: ${c.matchFilter.trim()}` : "Webhook";
    case "script_fail":
      return "脚本报错触发";
    default:
      return "手动触发";
  }
}

function runStatusMeta(status: WorkflowNetRun["status"]): { label: string; color: string } {
  switch (status) {
    case "running":
      return { label: "运行中", color: "#3b82f6" };
    case "waiting_gate":
      return { label: "待拍板", color: "#f43f5e" };
    case "completed":
      return { label: "已结束", color: "#10b981" };
    case "failed":
      return { label: "失败", color: "#ef4444" };
    case "cancelled":
      return { label: "已取消", color: "var(--ink-muted)" };
  }
}

function nodeRunDotColor(status?: WorkflowNetNodeRunState["status"]): string {
  switch (status) {
    case "running":
      return "#3b82f6";
    case "waiting_gate":
      return "#f43f5e";
    case "done":
      return "#10b981";
    case "failed":
      return "#ef4444";
    default:
      return "var(--edge-strong)";
  }
}

const FALLBACK_RUN_PRESETS: ReadonlyArray<{
  key: string;
  name: string;
  prompt: string;
}> = [
  {
    key: "preset-design-parallel-gate",
    name: "设计→并行派单→审批",
    prompt: "先设计方案，再并行派单给多个 Bot 执行，最后找我审批拍板",
  },
  {
    key: "preset-loop-research-doc",
    name: "循环调研→写文档",
    prompt: "循环调研收集信息并验证，然后整理输出写入文档",
  },
];

export interface RoomWorkflowPanelProps {
  threadId: string;
  group?: Group;
  project?: Project;
  memberBots: Bot[];
}

export function RoomWorkflowPanel({
  threadId,
  group,
  project,
  memberBots,
}: RoomWorkflowPanelProps) {
  const { snapshot, updateGroup, refreshSnapshot } = useAppState();
  const [busyGuardrailKey, setBusyGuardrailKey] = useState<string | null>(null);
  const [localTopMode, setLocalTopMode] = useState<WorkflowTopMode | null>(null);
  const [localPolicy, setLocalPolicy] = useState<ApprovalReleasePolicy | null>(null);

  // Workflow Net UI states
  const [promptInput, setPromptInput] = useState("");
  const [generating, setGenerating] = useState(false);
  const [netFeedback, setNetFeedback] = useState<string | null>(null);
  const [busyNetId, setBusyNetId] = useState<string | null>(null);
  const [busyRunId, setBusyRunId] = useState<string | null>(null);
  const [editorState, setEditorState] = useState<{
    open: boolean;
    net: WorkflowNetDefinition | null;
    defaultKind: WorkflowNetKind;
    activeRun: WorkflowNetRun | null;
  }>({
    open: false,
    net: null,
    defaultKind: "run",
    activeRun: null,
  });

  const activeTopMode: WorkflowTopMode = useMemo(() => {
    if (localTopMode) return localTopMode;
    if (
      group?.workflowTopMode === "none" ||
      group?.workflowTopMode === "discuss" ||
      group?.workflowTopMode === "execute"
    ) {
      return group.workflowTopMode;
    }
    if (group?.discussionState?.enabled) return "discuss";
    return "none";
  }, [localTopMode, group?.workflowTopMode, group?.discussionState?.enabled]);

  const discussionStyle: DiscussionStyleId = group?.discussionState?.style ?? "free";

  const rhythms = useMemo(
    () => resolveEffectiveRhythms(snapshot.coreWorkflows),
    [snapshot.coreWorkflows],
  );

  const activeRhythm = useMemo(() => {
    if (group?.activeRhythmId) {
      const found = rhythms.find((r) => r.id === group.activeRhythmId);
      if (found) return found;
    }
    return rhythms[0]!;
  }, [rhythms, group?.activeRhythmId]);

  const activeSlim = useMemo(
    () => extractSlimFieldsFromRhythm(activeRhythm),
    [activeRhythm],
  );

  const approvalPolicy: ApprovalReleasePolicy =
    localPolicy ?? group?.approvalPolicy ?? "auto_internal";

  const allNets = snapshot.workflowNets ?? [];

  const standingNets = useMemo(
    () =>
      allNets
        .filter((n) => n.kind === "standing")
        .sort((a, b) => Number(b.enabled) - Number(a.enabled) || b.updatedAt - a.updatedAt),
    [allNets],
  );

  const runTemplates = useMemo(
    () =>
      allNets
        .filter((n) => n.kind === "run")
        .sort((a, b) => Number(Boolean(b.builtIn)) - Number(Boolean(a.builtIn)) || b.updatedAt - a.updatedAt),
    [allNets],
  );

  const netById = useMemo(() => {
    const m = new Map<string, WorkflowNetDefinition>();
    for (const n of allNets) m.set(n.id, n);
    return m;
  }, [allNets]);

  const threadRuns = useMemo(() => {
    const runs = (snapshot.workflowNetRuns ?? []).filter(
      (r) => r.threadId === threadId || !r.threadId,
    );
    return [...runs].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 8);
  }, [snapshot.workflowNetRuns, threadId]);

  const handleSelectTopMode = (next: WorkflowTopMode) => {
    setLocalTopMode(next);
    if (!group) return;
    const nextDisc: DiscussionChannelState = {
      enabled: next === "discuss",
      style: discussionStyle,
    };
    if (next === "none") {
      void updateGroup(group.id, {
        workflowTopMode: "none",
        activeRhythmId: null,
        workflowMode: "chat",
        discussionState: nextDisc,
      }).finally(() => setLocalTopMode(null));
    } else if (next === "discuss") {
      void updateGroup(group.id, {
        workflowTopMode: "discuss",
        activeRhythmId: null,
        workflowMode: "chat",
        discussionState: nextDisc,
      }).finally(() => setLocalTopMode(null));
    } else {
      void updateGroup(group.id, {
        ...buildGroupPatchForRhythm(activeRhythm),
        workflowTopMode: "execute",
        discussionState: nextDisc,
      }).finally(() => setLocalTopMode(null));
    }
  };

  const handleSelectDiscussionStyle = (style: DiscussionStyleId) => {
    if (!group) return;
    const nextDisc: DiscussionChannelState = {
      enabled: true,
      style,
    };
    void updateGroup(group.id, {
      workflowTopMode: "discuss",
      discussionState: nextDisc,
      activeRhythmId: null,
      workflowMode: "chat",
    });
  };

  const handlePatchActiveRhythmSlim = async (
    patch: Partial<{
      designFirst: RhythmDesignFirst;
      execution: "auto" | "direct" | "tdd" | "verify_on_edit";
      verification: "auto" | "off" | "basic_check" | "full_test";
    }>,
  ) => {
    const nextSlim = {
      ...activeSlim,
      ...patch,
      ...(patch.designFirst ? { specSplit: designFirstToSpecSplit(patch.designFirst) } : {}),
    };
    const updatedRhythm = slimFieldsToCoreWorkflowRhythm(activeRhythm, nextSlim);
    const nextList = rhythms.map((r) => (r.id === updatedRhythm.id ? updatedRhythm : r));
    await desktopApi.saveCoreWorkflows(nextList);
    if (group) {
      await updateGroup(group.id, {
        ...buildGroupPatchForRhythm(updatedRhythm),
        workflowTopMode: "execute",
      });
    }
    await refreshSnapshot();
  };

  const handleSelectApprovalPolicy = (next: ApprovalReleasePolicy) => {
    setLocalPolicy(next);
    if (!group) return;
    void updateGroup(group.id, { approvalPolicy: next }).finally(() => setLocalPolicy(null));
  };

  const handleGenerateFromPrompt = async () => {
    const prompt = promptInput.trim();
    if (!prompt || generating) return;
    setGenerating(true);
    setNetFeedback(null);
    try {
      const res = await desktopApi.generateWorkflowNet({
        prompt,
        threadId,
        projectId: project?.id ?? null,
      });
      if (!res.ok || !res.net) {
        setNetFeedback(res.error ?? "生成失败，请稍后重试");
        return;
      }
      setPromptInput("");
      await refreshSnapshot();
      setEditorState({
        open: true,
        net: res.net,
        defaultKind: res.net.kind,
        activeRun: null,
      });
    } finally {
      setGenerating(false);
    }
  };

  const handleToggleStandingNet = async (net: WorkflowNetDefinition) => {
    if (busyNetId) return;
    setBusyNetId(net.id);
    try {
      await desktopApi.updateWorkflowNet(net.id, { enabled: !net.enabled });
      await refreshSnapshot();
    } finally {
      setBusyNetId(null);
    }
  };

  const handleRunNet = async (net: WorkflowNetDefinition) => {
    if (busyNetId) return;
    setBusyNetId(net.id);
    setNetFeedback(null);
    try {
      const res = await desktopApi.runWorkflowNet(net.id, {
        threadId,
        requesterName: snapshot.me.name,
      });
      if (!res.ok) {
        setNetFeedback(res.error ?? "启动失败");
      }
      await refreshSnapshot();
    } finally {
      setBusyNetId(null);
    }
  };

  const handleLaunchFallbackPreset = async (
    preset: (typeof FALLBACK_RUN_PRESETS)[number],
    editOnly: boolean,
  ) => {
    if (busyNetId) return;
    setBusyNetId(preset.key);
    setNetFeedback(null);
    try {
      const gen = await desktopApi.generateWorkflowNet({
        prompt: preset.prompt,
        threadId,
        projectId: project?.id ?? null,
      });
      if (!gen.ok || !gen.net) {
        setNetFeedback(gen.error ?? "创建模板失败");
        return;
      }
      await refreshSnapshot();
      if (editOnly) {
        setEditorState({
          open: true,
          net: gen.net,
          defaultKind: "run",
          activeRun: null,
        });
      } else {
        await desktopApi.runWorkflowNet(gen.net.id, {
          threadId,
          requesterName: snapshot.me.name,
        });
        await refreshSnapshot();
      }
    } finally {
      setBusyNetId(null);
    }
  };

  const handleResolveGate = async (run: WorkflowNetRun, decision: "approve" | "reject") => {
    if (busyRunId) return;
    setBusyRunId(run.id);
    try {
      await desktopApi.resolveWorkflowNetGate(run.id, decision);
      await refreshSnapshot();
    } finally {
      setBusyRunId(null);
    }
  };

  const guardrails = useMemo<GuardrailRowEntry[]>(() => {
    const rows: GuardrailRowEntry[] = [];
    if (project?.guardrailRules?.length) {
      for (const rule of project.guardrailRules) {
        rows.push({
          key: `project:${project.id}:${rule.id}`,
          scope: "project",
          ownerId: project.id,
          ownerLabel: project.name,
          rule,
        });
      }
    }
    for (const bot of memberBots) {
      const botRules = bot.callPolicy?.customGuardrails;
      if (!botRules?.length) continue;
      for (const rule of botRules) {
        rows.push({
          key: `bot:${bot.id}:${rule.id}`,
          scope: "bot",
          ownerId: bot.id,
          ownerLabel: bot.name,
          rule,
        });
      }
    }
    return rows;
  }, [project, memberBots]);

  const handleToggleGuardrail = async (entry: GuardrailRowEntry) => {
    if (busyGuardrailKey) return;
    setBusyGuardrailKey(entry.key);
    const nextEnabled = entry.rule.enabled === false;
    try {
      if (entry.scope === "project") {
        await desktopApi.updateProjectGuardrail(entry.ownerId, entry.rule.id, {
          enabled: nextEnabled,
        });
      } else {
        await desktopApi.updateBotGuardrail(entry.ownerId, entry.rule.id, {
          enabled: nextEnabled,
        });
      }
      await refreshSnapshot();
    } finally {
      setBusyGuardrailKey(null);
    }
  };

  const handleDeleteGuardrail = async (entry: GuardrailRowEntry) => {
    if (busyGuardrailKey) return;
    setBusyGuardrailKey(entry.key);
    try {
      if (entry.scope === "project") {
        await desktopApi.deleteProjectGuardrail(entry.ownerId, entry.rule.id);
      } else {
        await desktopApi.deleteBotGuardrail(entry.ownerId, entry.rule.id);
      }
      await refreshSnapshot();
    } finally {
      setBusyGuardrailKey(null);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto px-3 py-2.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {/* Section 1: 当前会话基础模式 + 放行策略 + 一句话生成工作流 */}
      <section className="flex flex-col gap-2 pb-3">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-medium text-[var(--ink-tertiary)]">
            当前会话基础模式
          </span>
          <span className="text-[10.5px] text-[var(--ink-muted)]">
            {activeTopMode === "none"
              ? "默认零束缚"
              : activeTopMode === "discuss"
                ? "只读模式"
                : "可写执行"}
          </span>
        </div>

        <div
          role="radiogroup"
          aria-label="工作流模式"
          className="grid grid-cols-3 gap-0.5 rounded-[9px] p-0.5"
          style={{ border: "0.5px solid var(--edge-hairline)" }}
        >
          {TOP_MODE_OPTIONS.map((opt) => {
            const active = activeTopMode === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => handleSelectTopMode(opt.value)}
                title={opt.desc}
                className={cn(
                  "tp-press flex h-[27px] cursor-pointer items-center justify-center rounded-[7px] border-0 text-[11.5px] outline-none transition-all",
                  active
                    ? "bg-[var(--ink-primary)] font-medium text-[var(--bg-canvas)]"
                    : "bg-transparent font-normal text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]",
                )}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        {activeTopMode === "discuss" ? (
          <div className="grid grid-cols-2 gap-1 pt-0.5">
            {DISCUSSION_STYLE_OPTIONS.map((opt) => {
              const active = discussionStyle === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => handleSelectDiscussionStyle(opt.id)}
                  className={cn(
                    "tp-press flex h-[25px] cursor-pointer items-center justify-center rounded-[7px] text-[11px] outline-none transition-colors",
                    active
                      ? "bg-[var(--bg-active)] font-medium text-[var(--ink-primary)]"
                      : "bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)]",
                  )}
                  style={{
                    border: active
                      ? "0.5px solid var(--edge-strong)"
                      : "0.5px solid var(--edge-hairline)",
                  }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        ) : null}

        {activeTopMode === "execute" ? (
          <div className="flex flex-col gap-1.5 pt-0.5">
            <div className="grid grid-cols-4 gap-0.5 rounded-[8px] p-0.5" style={{ border: "0.5px solid var(--edge-hairline)" }}>
              {DESIGN_FIRST_OPTIONS.map((opt) => {
                const active = activeSlim.designFirst === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => void handlePatchActiveRhythmSlim({ designFirst: opt.value })}
                    className={cn(
                      "tp-press flex h-[23px] cursor-pointer items-center justify-center rounded-[6px] border-0 text-[10.5px] outline-none",
                      active
                        ? "bg-[var(--bg-active)] font-medium text-[var(--ink-primary)]"
                        : "bg-transparent text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
                    )}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            <div className="grid grid-cols-4 gap-0.5 rounded-[8px] p-0.5" style={{ border: "0.5px solid var(--edge-hairline)" }}>
              {EXECUTION_STYLE_OPTIONS.map((opt) => {
                const active = activeSlim.execution === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => void handlePatchActiveRhythmSlim({ execution: opt.value })}
                    className={cn(
                      "tp-press flex h-[23px] cursor-pointer items-center justify-center rounded-[6px] border-0 text-[10.5px] outline-none",
                      active
                        ? "bg-[var(--bg-active)] font-medium text-[var(--ink-primary)]"
                        : "bg-transparent text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
                    )}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            <div className="grid grid-cols-4 gap-0.5 rounded-[8px] p-0.5" style={{ border: "0.5px solid var(--edge-hairline)" }}>
              {VERIFICATION_OPTIONS.map((opt) => {
                const active = activeSlim.verification === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => void handlePatchActiveRhythmSlim({ verification: opt.value })}
                    className={cn(
                      "tp-press flex h-[23px] cursor-pointer items-center justify-center rounded-[6px] border-0 text-[10.5px] outline-none",
                      active
                        ? "bg-[var(--bg-active)] font-medium text-[var(--ink-primary)]"
                        : "bg-transparent text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
                    )}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}

        {/* Compact Approval Release Policy */}
        <div className="flex items-center justify-between gap-2 pt-1">
          <span className="shrink-0 text-[10.5px] text-[var(--ink-tertiary)]">放行策略</span>
          <div
            className="grid flex-1 grid-cols-2 gap-0.5 rounded-[8px] p-0.5"
            style={{ border: "0.5px solid var(--edge-hairline)" }}
          >
            {(
              [
                { value: "auto_internal" as const, label: "内部静默放行" },
                { value: "strict" as const, label: "每步审批" },
              ] as const
            ).map((opt) => {
              const active = approvalPolicy === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => handleSelectApprovalPolicy(opt.value)}
                  className={cn(
                    "tp-press flex h-[23px] cursor-pointer items-center justify-center rounded-[6px] border-0 text-[10.5px] outline-none transition-colors",
                    active
                      ? "bg-[var(--bg-active)] font-medium text-[var(--ink-primary)]"
                      : "bg-transparent text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
                  )}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* 一句话生成工作流 */}
        <div className="flex flex-col gap-1 pt-1.5">
          <div
            className="flex items-center gap-1.5 rounded-[9px] px-2 py-1"
            style={{
              background: "var(--bg-canvas)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <Sparkles size={12.5} className="shrink-0 text-[var(--ink-tertiary)]" />
            <input
              value={promptInput}
              onChange={(e) => setPromptInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void handleGenerateFromPrompt();
                }
              }}
              placeholder="一句话生成：如收到 Bit2Go 邮件交给 Simon 分析后找我审批"
              className="h-[24px] min-w-0 flex-1 border-0 bg-transparent text-[11.5px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
            />
            <button
              type="button"
              disabled={!promptInput.trim() || generating}
              onClick={() => void handleGenerateFromPrompt()}
              className="tp-press inline-flex h-[24px] shrink-0 cursor-pointer items-center gap-1 rounded-[6px] border-0 bg-[var(--ink-primary)] px-2 text-[10.5px] font-medium text-[var(--bg-canvas)] disabled:opacity-40"
            >
              {generating ? <Loader2 size={11} className="animate-spin" /> : <span>生成</span>}
            </button>
          </div>
          {netFeedback ? (
            <span className="text-[10.5px] text-[var(--status-danger,#ef4444)]">{netFeedback}</span>
          ) : null}
        </div>
      </section>

      {/* Section 2: 常驻工作流（长期监听） */}
      <section
        className="flex flex-col gap-1.5 py-3"
        style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-[var(--ink-tertiary)]">
            常驻工作流（长期监听）
          </span>
          <button
            type="button"
            onClick={() =>
              setEditorState({
                open: true,
                net: null,
                defaultKind: "standing",
                activeRun: null,
              })
            }
            className="tp-press inline-flex h-[20px] cursor-pointer items-center gap-0.5 rounded-[5px] border-0 bg-transparent px-1 text-[10.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
          >
            <Plus size={11} />
            <span>新建</span>
          </button>
        </div>

        {standingNets.length === 0 ? (
          <div className="py-1.5 text-[11px] leading-[1.45] text-[var(--ink-muted)]">
            暂无常驻监听工作流。可用上方一句话生成或点击「+ 新建」。
          </div>
        ) : (
          <div className="flex flex-col">
            {standingNets.map((net, idx) => {
              const busy = busyNetId === net.id;
              return (
                <div
                  key={net.id}
                  className="flex flex-col gap-1.5 py-2"
                  style={{
                    borderTop: idx > 0 ? "0.5px solid var(--edge-hairline)" : undefined,
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-1 flex-col">
                      <span
                        className={cn(
                          "truncate text-[12px] font-medium",
                          net.enabled ? "text-[var(--ink-primary)]" : "text-[var(--ink-muted)]",
                        )}
                      >
                        {net.name}
                      </span>
                      <span className="truncate text-[10px] text-[var(--ink-muted)]">
                        {summarizeStandingTrigger(net)} · {net.nodes.length} 节点
                      </span>
                    </div>
                    <Switch
                      checked={net.enabled}
                      disabled={busy}
                      onChange={() => void handleToggleStandingNet(net)}
                      label={`开关常驻工作流 ${net.name}`}
                    />
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        setEditorState({
                          open: true,
                          net,
                          defaultKind: "standing",
                          activeRun: null,
                        })
                      }
                      className="tp-press inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-[6px] bg-transparent px-2 text-[10.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                      style={{ border: "0.5px solid var(--edge-hairline)" }}
                    >
                      <GitBranch size={10.5} />
                      <span>结构图</span>
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleRunNet(net)}
                      className="tp-press inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-[6px] bg-transparent px-2 text-[10.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)] disabled:opacity-50"
                      style={{ border: "0.5px solid var(--edge-hairline)" }}
                    >
                      {busy ? <Loader2 size={10.5} className="animate-spin" /> : <Play size={10} />}
                      <span>测试触发</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Section 3: 运行中 & 一次性工作流（结束即归档） */}
      <section
        className="flex flex-col gap-2 py-3"
        style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-[var(--ink-tertiary)]">
            运行中 &amp; 一次性工作流（结束即归档）
          </span>
          <button
            type="button"
            onClick={() =>
              setEditorState({
                open: true,
                net: null,
                defaultKind: "run",
                activeRun: null,
              })
            }
            className="tp-press inline-flex h-[20px] cursor-pointer items-center gap-0.5 rounded-[5px] border-0 bg-transparent px-1 text-[10.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
          >
            <Plus size={11} />
            <span>新建结构图</span>
          </button>
        </div>

        {/* Active / Recent Runs */}
        {threadRuns.length > 0 ? (
          <div className="flex flex-col">
            {threadRuns.map((run, idx) => {
              const status = runStatusMeta(run.status);
              const linkedNet = netById.get(run.netId) ?? null;
              const nodeIds = linkedNet
                ? linkedNet.nodes.map((n) => ({ id: n.id, label: n.label }))
                : Object.keys(run.nodeStates ?? {}).map((id) => ({ id, label: id }));
              const busy = busyRunId === run.id;

              return (
                <div
                  key={run.id}
                  className="flex flex-col gap-1.5 py-2"
                  style={{
                    borderTop: idx > 0 ? "0.5px solid var(--edge-hairline)" : undefined,
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span
                        className={cn(
                          "h-1.5 w-1.5 shrink-0 rounded-full",
                          (run.status === "running" || run.status === "waiting_gate") &&
                            "animate-pulse",
                        )}
                        style={{ background: status.color }}
                      />
                      <span className="truncate text-[12px] font-medium text-[var(--ink-primary)]">
                        {run.netName}
                      </span>
                    </div>
                    <span
                      className="shrink-0 text-[10.5px] font-medium"
                      style={{ color: status.color }}
                    >
                      {status.label}
                    </span>
                  </div>

                  {/* Clickable node progress pills */}
                  {nodeIds.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-1">
                      {nodeIds.map((node) => {
                        const st = run.nodeStates?.[node.id]?.status;
                        return (
                          <button
                            key={node.id}
                            type="button"
                            onClick={() => {
                              if (!linkedNet) return;
                              setEditorState({
                                open: true,
                                net: linkedNet,
                                defaultKind: linkedNet.kind,
                                activeRun: run,
                              });
                            }}
                            className="tp-press inline-flex h-[20px] cursor-pointer items-center gap-1 rounded-[5px] bg-transparent px-1.5 text-[10px] text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)]"
                            style={{ border: "0.5px solid var(--edge-hairline)" }}
                          >
                            <span
                              className="h-1.5 w-1.5 shrink-0 rounded-full"
                              style={{ background: nodeRunDotColor(st) }}
                            />
                            <span className="max-w-[78px] truncate">{node.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  ) : null}

                  <div className="flex flex-wrap items-center gap-1.5">
                    {linkedNet ? (
                      <button
                        type="button"
                        onClick={() =>
                          setEditorState({
                            open: true,
                            net: linkedNet,
                            defaultKind: linkedNet.kind,
                            activeRun: run,
                          })
                        }
                        className="tp-press inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-[6px] bg-transparent px-2 text-[10.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                        style={{ border: "0.5px solid var(--edge-hairline)" }}
                      >
                        <GitBranch size={10.5} />
                        <span>查看图</span>
                      </button>
                    ) : null}

                    {run.status === "waiting_gate" ? (
                      <>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleResolveGate(run, "approve")}
                          className="tp-press inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-[6px] border-0 bg-[var(--ink-primary)] px-2 text-[10.5px] font-medium text-[var(--bg-canvas)] disabled:opacity-50"
                        >
                          <Check size={10.5} />
                          <span>通过</span>
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleResolveGate(run, "reject")}
                          className="tp-press inline-flex h-[22px] cursor-pointer items-center rounded-[6px] bg-transparent px-2 text-[10.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] disabled:opacity-50"
                          style={{ border: "0.5px solid var(--edge-hairline)" }}
                        >
                          驳回
                        </button>
                      </>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}

        {/* Quick-launch row of run templates */}
        <div
          className="flex flex-col pt-1"
          style={{
            borderTop: threadRuns.length > 0 ? "0.5px solid var(--edge-hairline)" : undefined,
          }}
        >
          {runTemplates.length > 0
            ? runTemplates.map((tpl, idx) => {
                const busy = busyNetId === tpl.id;
                return (
                  <div
                    key={tpl.id}
                    className="flex items-center justify-between gap-2 py-1.5"
                    style={{
                      borderTop: idx > 0 ? "0.5px solid var(--edge-hairline)" : undefined,
                    }}
                  >
                    <div className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-[11.5px] font-medium text-[var(--ink-primary)]">
                        {tpl.name}
                      </span>
                      <span className="truncate text-[10px] text-[var(--ink-muted)]">
                        {tpl.nodes.length} 节点
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleRunNet(tpl)}
                        className="tp-press inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-[6px] border-0 bg-[var(--ink-primary)] px-2 text-[10.5px] font-medium text-[var(--bg-canvas)] disabled:opacity-50"
                      >
                        {busy ? <Loader2 size={10} className="animate-spin" /> : <Play size={9.5} />}
                        <span>拉起运行</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setEditorState({
                            open: true,
                            net: tpl,
                            defaultKind: "run",
                            activeRun: null,
                          })
                        }
                        className="tp-press inline-flex h-[22px] cursor-pointer items-center rounded-[6px] bg-transparent px-1.5 text-[10.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                        style={{ border: "0.5px solid var(--edge-hairline)" }}
                      >
                        编辑图
                      </button>
                    </div>
                  </div>
                );
              })
            : FALLBACK_RUN_PRESETS.map((preset, idx) => {
                const busy = busyNetId === preset.key;
                return (
                  <div
                    key={preset.key}
                    className="flex items-center justify-between gap-2 py-1.5"
                    style={{
                      borderTop: idx > 0 ? "0.5px solid var(--edge-hairline)" : undefined,
                    }}
                  >
                    <span className="min-w-0 flex-1 truncate text-[11.5px] font-medium text-[var(--ink-primary)]">
                      {preset.name}
                    </span>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleLaunchFallbackPreset(preset, false)}
                        className="tp-press inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-[6px] border-0 bg-[var(--ink-primary)] px-2 text-[10.5px] font-medium text-[var(--bg-canvas)] disabled:opacity-50"
                      >
                        {busy ? <Loader2 size={10} className="animate-spin" /> : <Play size={9.5} />}
                        <span>拉起运行</span>
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleLaunchFallbackPreset(preset, true)}
                        className="tp-press inline-flex h-[22px] cursor-pointer items-center rounded-[6px] bg-transparent px-1.5 text-[10.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)] disabled:opacity-50"
                        style={{ border: "0.5px solid var(--edge-hairline)" }}
                      >
                        编辑图
                      </button>
                    </div>
                  </div>
                );
              })}
        </div>
      </section>

      {/* Section 4: 生效中的 Poteto 护栏与工程铁律 */}
      <section
        className="flex flex-col gap-1.5 pt-3"
        style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-medium text-[var(--ink-tertiary)]">
            生效中的 Poteto 护栏与工程铁律
          </span>
          <span className="tp-tabular text-[10.5px] text-[var(--ink-muted)]">
            {guardrails.filter((g) => g.rule.enabled !== false).length}/{guardrails.length}
          </span>
        </div>

        {guardrails.length === 0 ? (
          <div className="py-2 text-[11px] leading-[1.5] text-[var(--ink-muted)]">
            暂无护栏规则。在对话中纠偏 Bot 后可一键沉淀为 Poteto 护栏。
          </div>
        ) : (
          <div className="flex flex-col">
            {guardrails.map((entry, idx) => {
              const enabled = entry.rule.enabled !== false;
              const isHard = entry.rule.kind === "hard_block";
              const hits = entry.rule.hitCount ?? 0;
              const busy = busyGuardrailKey === entry.key;
              return (
                <div
                  key={entry.key}
                  className="group flex items-center justify-between gap-2 py-2"
                  style={{
                    borderTop: idx > 0 ? "0.5px solid var(--edge-hairline)" : undefined,
                  }}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-1.5">
                    {isHard ? (
                      <ShieldAlert
                        size={12}
                        className="shrink-0"
                        style={{ color: enabled ? "var(--status-warning)" : "var(--ink-muted)" }}
                      />
                    ) : (
                      <ShieldCheck
                        size={12}
                        className="shrink-0"
                        style={{ color: enabled ? "var(--ink-secondary)" : "var(--ink-muted)" }}
                      />
                    )}
                    <div className="flex min-w-0 flex-1 flex-col">
                      <span
                        className={cn(
                          "truncate text-[11.5px] font-medium",
                          enabled ? "text-[var(--ink-primary)]" : "text-[var(--ink-muted)] line-through",
                        )}
                        title={entry.rule.description || entry.rule.name}
                      >
                        {entry.rule.name}
                      </span>
                      <span className="truncate text-[10px] text-[var(--ink-muted)]">
                        {entry.ownerLabel}
                        {hits > 0 ? ` · 已拦截 ${hits} 次` : ""}
                      </span>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <Switch
                      checked={enabled}
                      disabled={busy}
                      onChange={() => void handleToggleGuardrail(entry)}
                      label={`开关护栏 ${entry.rule.name}`}
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleDeleteGuardrail(entry)}
                      title="删除护栏"
                      aria-label={`删除护栏 ${entry.rule.name}`}
                      className="inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded border-0 bg-transparent text-[var(--ink-muted)] opacity-0 transition-opacity hover:text-[var(--status-danger)] group-hover:opacity-100"
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Visual Workflow Net Editor Modal */}
      <WorkflowNetEditorModal
        open={editorState.open}
        net={editorState.net}
        defaultKind={editorState.defaultKind}
        activeRun={editorState.activeRun}
        threadId={threadId}
        projectId={project?.id ?? null}
        onClose={() => setEditorState((prev) => ({ ...prev, open: false }))}
      />
    </div>
  );
}
