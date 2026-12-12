import type {
  Bot,
  DiscussionChannelState,
  Group,
  Project,
  WorkflowNetDefinition,
  WorkflowNetEdge,
  WorkflowNetKind,
  WorkflowNetNode,
  WorkflowNetRun,
} from "@3pace/shared";
import {
  Check,
  ChevronDown,
  ChevronRight,
  GitBranch,
  Layers,
  Loader2,
  Pencil,
  Play,
  Plus,
  Sparkles,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { desktopApi } from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
import type { UnifiedWorkflowDraft } from "./UnifiedWorkflowEditor.tsx";
import { WorkflowBlockStudioModal } from "./WorkflowBlockStudioModal.tsx";

export const THREAD_DISCUSSION_SYNC_EVENT = "3pace:thread-discussion-sync";
export const ATTACH_WORKFLOW_EVENT = "3pace:attach-workflow";

const cachedThreadDiscussionMap = new Map<string, DiscussionChannelState>();

export function getCachedThreadDiscussion(threadId: string): DiscussionChannelState | undefined {
  return cachedThreadDiscussionMap.get(threadId);
}

export function setCachedThreadDiscussion(
  threadId: string,
  state: DiscussionChannelState,
): void {
  cachedThreadDiscussionMap.set(threadId, state);
}

function runStatusMeta(status: WorkflowNetRun["status"]): {
  label: string;
  dotColor: string;
  pulse?: boolean;
} {
  switch (status) {
    case "running":
      return { label: "运行中", dotColor: "var(--ink-primary)", pulse: true };
    case "waiting_gate":
      return { label: "待拍板", dotColor: "var(--status-warning)", pulse: true };
    case "completed":
      return { label: "已结束", dotColor: "var(--status-online)" };
    case "failed":
      return { label: "失败", dotColor: "var(--status-danger)" };
    case "cancelled":
      return { label: "已取消", dotColor: "var(--ink-muted)" };
  }
}

interface PresetWorkflowTemplate {
  key: string;
  name: string;
  description: string;
  buildDraft: () => UnifiedWorkflowDraft;
}

const FALLBACK_RUN_PRESETS: ReadonlyArray<PresetWorkflowTemplate> = [
  {
    key: "preset-design-tdd-parallel-review",
    name: "先设计 → TDD 并行派单 → 统一终审",
    description: "架构先行，多路 TDD 并行实现后统一审查交付",
    buildDraft: () => ({
      title: "先设计 → TDD 并行派单 → 统一终审",
      dispatchMode: "parallel",
      blindDecisionMode: "human_preview",
      branches: [
        {
          id: "preset_br_1",
          title: "核心逻辑与单测",
          instruction: "按设计文档先写单元测试，再实现核心业务逻辑并确保测试通过。",
          effort: "high",
          skills: [],
        },
        {
          id: "preset_br_2",
          title: "界面与集成联调",
          instruction: "完成交互界面或外部接口适配，并补充端到端验证。",
          effort: "medium",
          skills: [],
        },
      ],
      planMode: "design_first",
      executeMode: "tdd",
      verifyMode: "independent",
      maxRetries: 2,
    }),
  },
  {
    key: "preset-interview-direct",
    name: "采访对齐 → 直接执行",
    description: "先澄清关键边界与决策点，确认后高效直出",
    buildDraft: () => ({
      title: "采访对齐 → 直接执行",
      dispatchMode: "solo",
      blindDecisionMode: "human_preview",
      branches: [
        {
          id: "preset_br_direct",
          title: "直接实现并自验",
          instruction: "先轻量对齐边界条件，随后直接实施改动并验证结果。",
          effort: "medium",
          skills: [],
        },
      ],
      planMode: "light",
      executeMode: "direct",
      verifyMode: "self",
      maxRetries: 1,
    }),
  },
  {
    key: "preset-blind-arena",
    name: "多模型盲选",
    description: "多模型独立作答匿名对比，择优采纳最佳方案",
    buildDraft: () => ({
      title: "多模型盲选",
      dispatchMode: "blind",
      blindDecisionMode: "human_preview",
      branches: [
        {
          id: "preset_br_blind_1",
          title: "候选方案 A",
          instruction: "独立分析问题并给出高质量完整实现方案。",
          effort: "high",
          skills: [],
        },
        {
          id: "preset_br_blind_2",
          title: "候选方案 B",
          instruction: "从另一思路独立设计并给出完整实现方案。",
          effort: "high",
          skills: [],
        },
      ],
      planMode: "light",
      executeMode: "direct",
      verifyMode: "self",
      maxRetries: 0,
    }),
  },
  {
    key: "preset-loop-grind",
    name: "循环攻坚",
    description: "自动多轮迭代修复与命令验收，直至全部通过",
    buildDraft: () => ({
      title: "循环攻坚",
      dispatchMode: "solo",
      blindDecisionMode: "human_preview",
      branches: [
        {
          id: "preset_br_loop",
          title: "迭代修复与验收",
          instruction: "定位根因并修改代码，每轮自动校验构建与测试，未通过则复盘重试直至全绿。",
          effort: "high",
          skills: [],
        },
      ],
      planMode: "light",
      executeMode: "tdd",
      verifyMode: "independent",
      maxRetries: 3,
    }),
  },
];

export interface RoomWorkflowPanelProps {
  threadId: string;
  group?: Group;
  project?: Project;
  memberBots: Bot[];
  discussionEnabled?: boolean;
}

export function RoomWorkflowPanel({
  threadId,
  group,
  project,
  memberBots,
}: RoomWorkflowPanelProps) {
  const { snapshot, refreshSnapshot } = useAppState();
  const [createPanelOpen, setCreatePanelOpen] = useState(false);
  const [promptInput, setPromptInput] = useState("");
  const [generating, setGenerating] = useState(false);
  const [distilling, setDistilling] = useState(false);
  const [netFeedback, setNetFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(
    null,
  );
  const [busyRunId, setBusyRunId] = useState<string | null>(null);
  const [deletingNetId, setDeletingNetId] = useState<string | null>(null);
  const [standingOpen, setStandingOpen] = useState(false);
  const [mountedNetByThread, setMountedNetByThread] = useState<Record<string, string | null>>({});
  const mountedNetId = mountedNetByThread[threadId] ?? null;

  useEffect(() => {
    const onAttachSync = (e: Event) => {
      const detail = (
        e as CustomEvent<{
          threadId?: string;
          netId?: string | null;
          detach?: boolean;
        }>
      ).detail;
      if (!detail?.threadId) return;
      setMountedNetByThread((prev) => ({
        ...prev,
        [detail.threadId!]: detail.detach ? null : (detail.netId ?? null),
      }));
    };
    window.addEventListener(ATTACH_WORKFLOW_EVENT, onAttachSync);
    return () => window.removeEventListener(ATTACH_WORKFLOW_EVENT, onAttachSync);
  }, []);
  const [editorState, setEditorState] = useState<{
    open: boolean;
    net: WorkflowNetDefinition | null;
    defaultKind: WorkflowNetKind;
    activeRun: WorkflowNetRun | null;
    ephemeralMode: boolean;
    initialDraft: UnifiedWorkflowDraft | null;
  }>({
    open: false,
    net: null,
    defaultKind: "run",
    activeRun: null,
    ephemeralMode: false,
    initialDraft: null,
  });

  const allNets = snapshot.workflowNets ?? [];

  const workflowPresets = useMemo(
    () =>
      [...allNets].sort(
        (a, b) =>
          Number(Boolean(b.builtIn)) - Number(Boolean(a.builtIn)) || b.updatedAt - a.updatedAt,
      ),
    [allNets],
  );

  const runPresets = useMemo(
    () => workflowPresets.filter((n) => n.kind !== "standing"),
    [workflowPresets],
  );

  const standingPresets = useMemo(
    () => workflowPresets.filter((n) => n.kind === "standing"),
    [workflowPresets],
  );

  const netById = useMemo(() => {
    const m = new Map<string, WorkflowNetDefinition>();
    for (const n of allNets) m.set(n.id, n);
    return m;
  }, [allNets]);

  const activeRuns = useMemo(() => {
    const runs = (snapshot.workflowNetRuns ?? []).filter(
      (r) =>
        (r.threadId === threadId || !r.threadId) &&
        (r.status === "running" || r.status === "waiting_gate"),
    );
    return [...runs].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 4);
  }, [snapshot.workflowNetRuns, threadId]);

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
        setNetFeedback({ kind: "error", text: res.error ?? "生成失败，请稍后重试" });
        return;
      }
      setPromptInput("");
      setCreatePanelOpen(false);
      await refreshSnapshot();
      setEditorState({
        open: true,
        net: res.net,
        defaultKind: res.net.kind,
        activeRun: null,
        ephemeralMode: false,
        initialDraft: null,
      });
    } finally {
      setGenerating(false);
    }
  };

  const handleDistillFromThread = async () => {
    if (distilling) return;
    setDistilling(true);
    setNetFeedback(null);
    try {
      const res = await desktopApi.distillWorkflowNet({ threadId });
      if (!res.ok || !res.net) {
        setNetFeedback({
          kind: "error",
          text: res.error ?? "沉淀失败：当前会话暂无可提炼的协作步骤",
        });
        return;
      }
      setNetFeedback({ kind: "ok", text: `已沉淀为「${res.net.name}」` });
      setCreatePanelOpen(false);
      await refreshSnapshot();
      setEditorState({
        open: true,
        net: res.net,
        defaultKind: res.net.kind,
        activeRun: null,
        ephemeralMode: false,
        initialDraft: null,
      });
    } finally {
      setDistilling(false);
    }
  };

  const handleToggleMountNet = (net: Pick<WorkflowNetDefinition, "id" | "name">) => {
    const isCurrentlyMounted = mountedNetId === net.id;
    if (isCurrentlyMounted) {
      setMountedNetByThread((prev) => ({ ...prev, [threadId]: null }));
      window.dispatchEvent(
        new CustomEvent(ATTACH_WORKFLOW_EVENT, {
          detail: { threadId, netId: null, netName: "", detach: true },
        }),
      );
      setNetFeedback({ kind: "ok", text: `已取消挂载「${net.name}」` });
      return;
    }
    setMountedNetByThread((prev) => ({ ...prev, [threadId]: net.id }));
    window.dispatchEvent(
      new CustomEvent(ATTACH_WORKFLOW_EVENT, {
        detail: { threadId, netId: net.id, netName: net.name },
      }),
    );
    setNetFeedback({ kind: "ok", text: `已挂载到输入框：「${net.name}」` });
  };

  const handleToggleMountPreset = (preset: PresetWorkflowTemplate) => {
    const presetMountKey = `preset:${preset.key}`;
    const isCurrentlyMounted = mountedNetId === presetMountKey;
    if (isCurrentlyMounted) {
      setMountedNetByThread((prev) => ({ ...prev, [threadId]: null }));
      window.dispatchEvent(
        new CustomEvent(ATTACH_WORKFLOW_EVENT, {
          detail: { threadId, netId: null, netName: "", detach: true },
        }),
      );
      setNetFeedback({ kind: "ok", text: `已取消挂载「${preset.name}」` });
      return;
    }
    const draft = preset.buildDraft();
    const ephemeralNodes: WorkflowNetNode[] = [
      {
        id: "n_trigger",
        type: "trigger",
        label: "任务起点",
        x: 0,
        y: 0,
        config: { triggerKind: "manual" },
      },
    ];
    const ephemeralEdges: WorkflowNetEdge[] = [];
    let prevId = "n_trigger";
    let rowY = 120;
    if (draft.planMode === "design_first") {
      ephemeralNodes.push({
        id: "n_design",
        type: "agent",
        label: "方案设计",
        x: 0,
        y: rowY,
        config: { access: "read", instruction: "先做只读方案设计与边界对齐。" },
      });
      ephemeralEdges.push({ id: "e_start_design", from: prevId, to: "n_design" });
      prevId = "n_design";
      rowY += 120;
    }
    const branches = Array.isArray(draft.branches) && draft.branches.length > 0 ? draft.branches : [];
    const execIds: string[] = [];
    branches.forEach((br, idx) => {
      const nid = `n_exec_${idx + 1}`;
      ephemeralNodes.push({
        id: nid,
        type: "agent",
        label: br.title || `执行分支 ${idx + 1}`,
        x: idx * 240,
        y: rowY,
        config: {
          access: "write",
          instruction: br.instruction || preset.description,
          ...(br.effort ? { reasoningEffort: br.effort } : {}),
        },
      });
      ephemeralEdges.push({ id: `e_${prevId}_${nid}`, from: prevId, to: nid });
      execIds.push(nid);
    });
    if (draft.verifyMode && execIds.length > 0) {
      ephemeralNodes.push({
        id: "n_review",
        type: "agent",
        label: draft.dispatchMode === "blind" ? "盲选终审" : "统一验收",
        x: 0,
        y: rowY + 120,
        config: { access: "read", instruction: "独立核查交付质量、测试与边界问题，不通过则退回返工。" },
      });
      execIds.forEach((eid, idx) => {
        ephemeralEdges.push({ id: `e_${eid}_review_${idx}`, from: eid, to: "n_review" });
      });
    }
    setMountedNetByThread((prev) => ({ ...prev, [threadId]: presetMountKey }));
    window.dispatchEvent(
      new CustomEvent(ATTACH_WORKFLOW_EVENT, {
        detail: {
          threadId,
          netId: presetMountKey,
          netName: preset.name,
          ephemeral: true,
          nodes: ephemeralNodes,
          edges: ephemeralEdges,
        },
      }),
    );
    setNetFeedback({ kind: "ok", text: `已挂载到输入框：「${preset.name}」` });
  };

  const handleOpenPresetInEditor = (preset: PresetWorkflowTemplate) => {
    setNetFeedback(null);
    setEditorState({
      open: true,
      net: null,
      defaultKind: "run",
      activeRun: null,
      ephemeralMode: false,
      initialDraft: preset.buildDraft(),
    });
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

  const handleOpenMasterGraph = () => {
    const preferred = activeRuns[0] ? (netById.get(activeRuns[0].netId) ?? null) : null;
    setEditorState({
      open: true,
      net: preferred ?? workflowPresets[0] ?? null,
      defaultKind: preferred?.kind ?? workflowPresets[0]?.kind ?? "run",
      activeRun: activeRuns[0] ?? null,
      ephemeralMode: false,
      initialDraft: null,
    });
  };

  const handleDeleteNet = async (tpl: WorkflowNetDefinition) => {
    if (deletingNetId) return;
    setDeletingNetId(tpl.id);
    setNetFeedback(null);
    try {
      const res = await desktopApi.deleteWorkflowNet(tpl.id);
      if (!res.ok) {
        setNetFeedback({ kind: "error", text: res.error ?? "删除失败" });
        return;
      }
      await refreshSnapshot();
      setNetFeedback({ kind: "ok", text: `已删除「${tpl.name}」` });
    } finally {
      setDeletingNetId(null);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto px-3 py-2.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {/* Section 1: 工作流预设列表 */}
      <section className="flex flex-col gap-1.5 pb-2.5">
        <div className="flex items-center justify-between gap-1.5">
          <span className="shrink-0 text-[11px] font-medium text-[var(--ink-tertiary)]">
            工作流预设
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setCreatePanelOpen((v) => !v)}
              title={createPanelOpen ? "收起 AI 生成" : "AI 一句话生成 / 沉淀工作流"}
              className="tp-press inline-flex h-[22px] w-[22px] shrink-0 cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent text-[var(--ink-tertiary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
            >
              {createPanelOpen ? <X size={11} /> : <Sparkles size={11} />}
            </button>
          </div>
        </div>

        {/* Toggleable compact 1-sentence AI generator + 沉淀为工作流 */}
        {createPanelOpen ? (
          <div className="flex flex-col gap-1.5 pb-1.5">
            <div
              className="flex items-center gap-1.5 rounded-[8px] px-2 py-1"
              style={{
                background: "var(--bg-elevated)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              <Sparkles size={12} className="shrink-0 text-[var(--ink-tertiary)]" />
              <input
                value={promptInput}
                onChange={(e) => setPromptInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void handleGenerateFromPrompt();
                  }
                }}
                placeholder="一句话生成工作流…"
                className="h-[22px] min-w-0 flex-1 border-0 bg-transparent text-[11.5px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
              />
              <button
                type="button"
                disabled={!promptInput.trim() || generating}
                onClick={() => void handleGenerateFromPrompt()}
                className="tp-press inline-flex h-[22px] shrink-0 cursor-pointer items-center rounded-[5px] border-0 bg-[var(--ink-primary)] px-2 text-[10.5px] font-medium text-[var(--bg-canvas)] disabled:opacity-40"
              >
                {generating ? <Loader2 size={10.5} className="animate-spin" /> : "生成"}
              </button>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={distilling}
                onClick={() => void handleDistillFromThread()}
                className="tp-press flex h-[26px] flex-1 cursor-pointer items-center justify-center gap-1 rounded-[7px] bg-transparent px-2 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)] disabled:opacity-50"
                style={{ border: "0.5px solid var(--edge-hairline)" }}
              >
                {distilling ? <Loader2 size={11} className="animate-spin" /> : <Layers size={11} />}
                <span>{distilling ? "沉淀中…" : "沉淀为工作流"}</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  setEditorState({
                    open: true,
                    net: null,
                    defaultKind: "run",
                    activeRun: null,
                    ephemeralMode: false,
                    initialDraft: null,
                  })
                }
                className="tp-press inline-flex h-[26px] shrink-0 cursor-pointer items-center gap-1 rounded-[7px] bg-transparent px-2 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                style={{ border: "0.5px solid var(--edge-hairline)" }}
              >
                <GitBranch size={11} />
                <span>空白方案</span>
              </button>
            </div>
          </div>
        ) : null}

        {netFeedback ? (
          <div className="flex items-center gap-1.5 text-[10.5px] text-[var(--ink-secondary)]">
            <span
              className="h-1.5 w-1.5 shrink-0 rounded-full"
              style={{
                background:
                  netFeedback.kind === "ok"
                    ? "var(--status-online)"
                    : "var(--status-danger)",
              }}
            />
            <span>{netFeedback.text}</span>
          </div>
        ) : null}

        {/* Active Runs (if any) */}
        {activeRuns.length > 0 ? (
          <div className="flex flex-col pb-1">
            {activeRuns.map((run) => {
              const status = runStatusMeta(run.status);
              const linkedNet = netById.get(run.netId) ?? null;
              const busy = busyRunId === run.id;

              return (
                <div
                  key={run.id}
                  className="flex items-center justify-between gap-2 py-1.5"
                  style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
                >
                  <button
                    type="button"
                    onClick={() => {
                      if (!linkedNet) return;
                      setEditorState({
                        open: true,
                        net: linkedNet,
                        defaultKind: linkedNet.kind,
                        activeRun: run,
                        ephemeralMode: false,
                        initialDraft: null,
                      });
                    }}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-left"
                  >
                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-full${status.pulse ? " animate-pulse" : ""}`}
                      style={{ background: status.dotColor }}
                    />
                    <span className="truncate text-[11.5px] font-medium text-[var(--ink-primary)]">
                      {run.netName}
                    </span>
                    <span className="shrink-0 text-[10.5px] text-[var(--ink-tertiary)]">
                      {status.label}
                    </span>
                  </button>
                  {run.status === "waiting_gate" ? (
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleResolveGate(run, "approve")}
                        className="tp-press inline-flex h-[20px] cursor-pointer items-center gap-0.5 rounded-[5px] border-0 bg-[var(--ink-primary)] px-1.5 text-[10px] font-medium text-[var(--bg-canvas)] disabled:opacity-50"
                      >
                        <Check size={9.5} />
                        <span>通过</span>
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleResolveGate(run, "reject")}
                        className="tp-press inline-flex h-[20px] cursor-pointer items-center rounded-[5px] bg-transparent px-1.5 text-[10px] text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] disabled:opacity-50"
                        style={{ border: "0.5px solid var(--edge-hairline)" }}
                      >
                        驳回
                      </button>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : null}

        {/* Clean flat workflow rows: uncluttered title + right-side play/mount + edit/delete */}
        <div className="flex flex-col">
          {runPresets.length > 0
            ? runPresets.map((tpl, idx) => {
                const isMounted = mountedNetId === tpl.id;
                return (
                  <div
                    key={tpl.id}
                    className="group flex min-h-[38px] items-center justify-between gap-2 py-1"
                    style={{
                      borderTop: idx > 0 ? "0.5px solid var(--edge-hairline)" : undefined,
                    }}
                  >
                    <button
                      type="button"
                      onClick={() =>
                        setEditorState({
                          open: true,
                          net: tpl,
                          defaultKind: tpl.kind,
                          activeRun: null,
                          ephemeralMode: false,
                          initialDraft: null,
                        })
                      }
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-left"
                      title={`点击打开编辑「${tpl.name}」`}
                    >
                      <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-[var(--ink-primary)]">
                        {tpl.name}
                      </span>
                    </button>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => handleToggleMountNet(tpl)}
                        title={isMounted ? "已挂载到输入框（点击取消）" : "挂载到输入框并准备运行"}
                        aria-label={isMounted ? `取消挂载 ${tpl.name}` : `运行工作流 ${tpl.name}`}
                        aria-pressed={isMounted}
                        className="tp-press inline-flex h-[24px] w-[24px] cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                        style={{
                          color: isMounted ? "var(--status-online)" : "var(--ink-tertiary)",
                        }}
                      >
                        <Play
                          size={11.5}
                          strokeWidth={1.9}
                          fill={isMounted ? "currentColor" : "none"}
                        />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setEditorState({
                            open: true,
                            net: tpl,
                            defaultKind: tpl.kind,
                            activeRun: null,
                            ephemeralMode: false,
                            initialDraft: null,
                          })
                        }
                        title="编辑工作流"
                        aria-label={`编辑 ${tpl.name}`}
                        className="tp-press inline-flex h-[24px] w-[24px] cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent text-[var(--ink-tertiary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                      >
                        <Pencil size={11.5} strokeWidth={1.8} />
                      </button>
                      <button
                        type="button"
                        disabled={deletingNetId === tpl.id}
                        onClick={() => void handleDeleteNet(tpl)}
                        title="删除工作流"
                        aria-label={`删除 ${tpl.name}`}
                        className="tp-press inline-flex h-[24px] w-[24px] cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent text-[var(--ink-muted)] hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40"
                      >
                        {deletingNetId === tpl.id ? (
                          <Loader2 size={11} className="animate-spin" />
                        ) : (
                          <Trash2 size={11.5} strokeWidth={1.8} />
                        )}
                      </button>
                    </div>
                  </div>
                );
              })
            : standingPresets.length === 0
              ? FALLBACK_RUN_PRESETS.map((preset, idx) => {
                  const presetMountKey = `preset:${preset.key}`;
                  const isMounted = mountedNetId === presetMountKey;
                  return (
                    <div
                      key={preset.key}
                      className="group flex min-h-[38px] items-center justify-between gap-2 py-1"
                      style={{
                        borderTop: idx > 0 ? "0.5px solid var(--edge-hairline)" : undefined,
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => handleOpenPresetInEditor(preset)}
                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-left"
                        title={preset.description}
                      >
                        <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-[var(--ink-primary)]">
                          {preset.name}
                        </span>
                      </button>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => handleToggleMountPreset(preset)}
                          title={isMounted ? "已挂载到输入框（点击取消）" : "挂载到输入框并准备运行"}
                          aria-label={isMounted ? `取消挂载 ${preset.name}` : `运行工作流 ${preset.name}`}
                          aria-pressed={isMounted}
                          className="tp-press inline-flex h-[24px] w-[24px] cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                          style={{
                            color: isMounted ? "var(--status-online)" : "var(--ink-tertiary)",
                          }}
                        >
                          <Play
                            size={11.5}
                            strokeWidth={1.9}
                            fill={isMounted ? "currentColor" : "none"}
                          />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleOpenPresetInEditor(preset)}
                          title="编辑工作流"
                          aria-label={`编辑 ${preset.name}`}
                          className="tp-press inline-flex h-[24px] w-[24px] cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent text-[var(--ink-tertiary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                        >
                          <Pencil size={11.5} strokeWidth={1.8} />
                        </button>
                      </div>
                    </div>
                  );
                })
              : null}
        </div>

        {/* Collapsed disclosure for background/standing automations */}
        {standingPresets.length > 0 ? (
          <div
            className="pt-1.5"
            style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
          >
            <button
              type="button"
              onClick={() => setStandingOpen((v) => !v)}
              aria-expanded={standingOpen}
              className="flex h-[26px] w-full cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-[11px] font-medium text-[var(--ink-tertiary)] transition-colors hover:text-[var(--ink-secondary)]"
            >
              {standingOpen ? <ChevronDown size={11.5} /> : <ChevronRight size={11.5} />}
              <span>{`常驻自动化 (${standingPresets.length})`}</span>
            </button>
            {standingOpen ? (
              <div className="flex flex-col pt-0.5">
                {standingPresets.map((tpl, idx) => {
                  const isMounted = mountedNetId === tpl.id;
                  return (
                    <div
                      key={tpl.id}
                      className="group flex min-h-[36px] items-center justify-between gap-2 py-1 pl-2"
                      style={{
                        borderTop: idx > 0 ? "0.5px solid var(--edge-hairline)" : undefined,
                      }}
                    >
                      <button
                        type="button"
                        onClick={() =>
                          setEditorState({
                            open: true,
                            net: tpl,
                            defaultKind: tpl.kind,
                            activeRun: null,
                            ephemeralMode: false,
                            initialDraft: null,
                          })
                        }
                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-left"
                        title={tpl.name}
                      >
                        <span
                          className="h-1.5 w-1.5 shrink-0 rounded-full"
                          style={{
                            background: tpl.enabled
                              ? "var(--status-online)"
                              : "var(--ink-muted)",
                          }}
                        />
                        <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--ink-secondary)] group-hover:text-[var(--ink-primary)]">
                          {tpl.name}
                        </span>
                      </button>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => handleToggleMountNet(tpl)}
                          title={isMounted ? "已挂载到输入框（点击取消）" : "挂载到输入框并准备运行"}
                          aria-label={isMounted ? `取消挂载 ${tpl.name}` : `运行工作流 ${tpl.name}`}
                          aria-pressed={isMounted}
                          className="tp-press inline-flex h-[22px] w-[22px] cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                          style={{
                            color: isMounted ? "var(--status-online)" : "var(--ink-tertiary)",
                          }}
                        >
                          <Play
                            size={11}
                            strokeWidth={1.9}
                            fill={isMounted ? "currentColor" : "none"}
                          />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setEditorState({
                              open: true,
                              net: tpl,
                              defaultKind: tpl.kind,
                              activeRun: null,
                              ephemeralMode: false,
                              initialDraft: null,
                            })
                          }
                          title="编辑工作流"
                          aria-label={`编辑 ${tpl.name}`}
                          className="tp-press inline-flex h-[22px] w-[22px] cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent text-[var(--ink-tertiary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                        >
                          <Pencil size={11} strokeWidth={1.8} />
                        </button>
                        <button
                          type="button"
                          disabled={deletingNetId === tpl.id}
                          onClick={() => void handleDeleteNet(tpl)}
                          title="删除工作流"
                          aria-label={`删除 ${tpl.name}`}
                          className="tp-press inline-flex h-[22px] w-[22px] cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent text-[var(--ink-muted)] hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40"
                        >
                          {deletingNetId === tpl.id ? (
                            <Loader2 size={10.5} className="animate-spin" />
                          ) : (
                            <Trash2 size={11} strokeWidth={1.8} />
                          )}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : null}
          </div>
        ) : null}
      </section>

      {/* Section 2: 底部操作区（临时拼一次 + 新建工作流） */}
      <section
        className="flex items-center gap-1.5 pt-2.5"
        style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
      >
        <button
          type="button"
          onClick={() =>
            setEditorState({
              open: true,
              net: null,
              defaultKind: "run",
              activeRun: null,
              ephemeralMode: true,
              initialDraft: null,
            })
          }
          title="临时拼装一次工作流，仅本次执行，不保存到预设"
          className="tp-press flex h-[32px] flex-1 cursor-pointer items-center justify-center gap-1 rounded-[8px] bg-transparent px-2.5 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
          style={{ border: "0.5px solid var(--edge-hairline)" }}
        >
          <Zap size={12.5} strokeWidth={1.8} />
          <span>临时拼一次</span>
        </button>
        <button
          type="button"
          onClick={() =>
            setEditorState({
              open: true,
              net: null,
              defaultKind: "run",
              activeRun: null,
              ephemeralMode: false,
              initialDraft: null,
            })
          }
          className="tp-press flex h-[32px] flex-1 cursor-pointer items-center justify-center gap-1 rounded-[8px] border-0 bg-[var(--ink-primary)] px-2.5 text-[12px] font-medium text-[var(--bg-canvas)] transition-opacity hover:opacity-90"
        >
          <Plus size={13} strokeWidth={2} />
          <span>新建工作流</span>
        </button>
      </section>

      {/* Centered Workflow Block Studio Modal */}
      <WorkflowBlockStudioModal
        open={editorState.open}
        net={editorState.net}
        ephemeralMode={editorState.ephemeralMode}
        roomName={group?.name}
        roomBots={memberBots}
        threadId={threadId}
        projectId={project?.id ?? null}
        onClose={() => setEditorState((prev) => ({ ...prev, open: false }))}
      />
    </div>
  );
}
