import type {
  WorkflowBlockKind,
  WorkflowConvergeMode,
  WorkflowDispatchCategory,
  WorkflowEffortLevel,
  WorkflowExecuteMode,
  WorkflowNetDefinition,
  WorkflowNetEdge,
  WorkflowNetKind,
  WorkflowNetNode,
  WorkflowNetNodeRunState,
  WorkflowNetParallelBranch,
  WorkflowNetRun,
  WorkflowTestMethod,
} from "@3pace/shared";
import { Switch, cn } from "@3pace/ui";
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Loader2,
  Play,
  Plus,
  Save,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { desktopApi } from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";

type TriggerKind = NonNullable<WorkflowNetNode["config"]["triggerKind"]>;
type ActionKind = NonNullable<WorkflowNetNode["config"]["actionKind"]>;

interface TriggerDraftState {
  nodeId: string;
  triggerKind: TriggerKind;
  matchFilter: string;
  schedule: string;
}

export interface LegoBlockMeta {
  kind: WorkflowBlockKind;
  icon: string;
  title: string;
  shortDesc: string;
  defaultNodeType: WorkflowNetNode["type"];
}

export const LEGO_BLOCK_LIST: readonly LegoBlockMeta[] = [
  {
    kind: "interview",
    icon: "💬",
    title: "采访对齐",
    shortDesc: "先澄清需求边界与关键决策点",
    defaultNodeType: "agent",
  },
  {
    kind: "design",
    icon: "📐",
    title: "方案设计",
    shortDesc: "产出架构与实施计划",
    defaultNodeType: "agent",
  },
  {
    kind: "execute",
    icon: "⚡",
    title: "执行实现",
    shortDesc: "直出编辑、TDD 或只读调研",
    defaultNodeType: "agent",
  },
  {
    kind: "test",
    icon: "🧪",
    title: "测试验证",
    shortDesc: "单测构建、浏览器自检或脚本",
    defaultNodeType: "agent",
  },
  {
    kind: "dispatch",
    icon: "🔀",
    title: "派单分叉",
    shortDesc: "多路盲选、并行拆单或任务池",
    defaultNodeType: "parallel",
  },
  {
    kind: "converge",
    icon: "🧲",
    title: "收拢",
    shortDesc: "盲审选优、多路合并与独立验收",
    defaultNodeType: "agent",
  },
  {
    kind: "return",
    icon: "↩",
    title: "返回",
    shortDesc: "未通过时回到前面步骤重试",
    defaultNodeType: "loop",
  },
  {
    kind: "archive",
    icon: "📄",
    title: "归档与通知",
    shortDesc: "群里发总结、写文档或跑脚本",
    defaultNodeType: "action",
  },
];

export const LEGO_BLOCK_META: Record<WorkflowBlockKind, LegoBlockMeta> = {
  interview: LEGO_BLOCK_LIST[0]!,
  design: LEGO_BLOCK_LIST[1]!,
  execute: LEGO_BLOCK_LIST[2]!,
  test: LEGO_BLOCK_LIST[3]!,
  dispatch: LEGO_BLOCK_LIST[4]!,
  converge: LEGO_BLOCK_LIST[5]!,
  return: LEGO_BLOCK_LIST[6]!,
  archive: LEGO_BLOCK_LIST[7]!,
};

const TRIGGER_KIND_OPTIONS: ReadonlyArray<{ value: TriggerKind; label: string }> = [
  { value: "manual", label: "手动" },
  { value: "email", label: "邮件" },
  { value: "webhook", label: "Webhook" },
  { value: "cron", label: "定时" },
  { value: "script_fail", label: "脚本报错" },
];

const EFFORT_OPTIONS: ReadonlyArray<{ value: WorkflowEffortLevel; label: string }> = [
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
];

const EXECUTE_MODE_OPTIONS: ReadonlyArray<{ value: WorkflowExecuteMode; label: string }> = [
  { value: "direct", label: "直出编辑" },
  { value: "tdd", label: "TDD 测试先行" },
  { value: "readonly", label: "只读调研" },
];

const TEST_METHOD_OPTIONS: ReadonlyArray<{ value: WorkflowTestMethod; label: string }> = [
  { value: "unit_build", label: "单测与构建" },
  { value: "browser_check", label: "浏览器真机自检" },
  { value: "script", label: "自定义脚本" },
];

const DISPATCH_CATEGORY_OPTIONS: ReadonlyArray<{
  value: WorkflowDispatchCategory;
  label: string;
}> = [
  { value: "blind", label: "多路盲选" },
  { value: "parallel", label: "并行拆单" },
  { value: "pool", label: "自领任务池" },
];

const CONVERGE_MODE_OPTIONS: ReadonlyArray<{ value: WorkflowConvergeMode; label: string }> = [
  { value: "blind_judge", label: "盲审选优" },
  { value: "merge", label: "多路合并" },
  { value: "present_all", label: "分别展示交付" },
];

const ARCHIVE_ACTION_OPTIONS: ReadonlyArray<{ value: ActionKind; label: string }> = [
  { value: "post_message", label: "群里发总结" },
  { value: "append_doc", label: "写入项目文档" },
  { value: "script", label: "执行脚本" },
];

const RETURN_COUNT_OPTIONS = [1, 2, 3, 4, 5] as const;

function uid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

/** Infer Lego blockKind for any existing/legacy WorkflowNetNode lacking config.blockKind */
export function inferWorkflowBlockKind(node: WorkflowNetNode): WorkflowBlockKind {
  if (node.config?.blockKind && LEGO_BLOCK_META[node.config.blockKind]) {
    return node.config.blockKind;
  }
  const label = (node.label || "").toLowerCase();
  const c = node.config ?? {};

  if (node.type === "parallel") return "dispatch";
  if (node.type === "loop") return "return";
  if (node.type === "action") {
    if (
      c.actionKind === "script" &&
      /测试|验证|校验|构建|自检|test|check|verify/i.test(label)
    ) {
      return "test";
    }
    return "archive";
  }
  // agent (or fallback)
  if (c.interviewFirst || /采访|对齐|澄清|访谈|interview/i.test(label)) {
    return "interview";
  }
  if (/收拢|终审|合并|盲审|评审|汇总|对比|converge|judge|review/i.test(label)) {
    return "converge";
  }
  if (/设计|架构|方案|规划|blueprint|design|plan/i.test(label)) {
    return "design";
  }
  if (/测试|验证|自检|验收|test|verify/i.test(label)) {
    return "test";
  }
  return "execute";
}

/** Build a compact one-line Lego step preview for RoomWorkflowPanel */
export function formatWorkflowStepsPreview(net: WorkflowNetDefinition): string {
  const ordered = orderNonTriggerNodes(net.nodes, net.edges);
  const labels: string[] = [];
  for (const node of ordered) {
    if (node.type === "gate") continue;
    const kind = inferWorkflowBlockKind(node);
    const meta = LEGO_BLOCK_META[kind];
    const approvalMark = node.config?.requireApproval ? "✋" : "";
    labels.push(`${meta.icon} ${meta.title}${approvalMark}`);
  }
  if (labels.length === 0) return net.description?.trim() || "空工作流";
  return labels.join(" → ");
}

function createLegoStepNode(
  kind: WorkflowBlockKind,
  earlierSteps: readonly WorkflowNetNode[] = [],
): WorkflowNetNode {
  const meta = LEGO_BLOCK_META[kind];
  const baseId = uid("step");
  switch (kind) {
    case "interview":
      return {
        id: baseId,
        type: "agent",
        label: meta.title,
        x: 0,
        y: 0,
        config: {
          blockKind: "interview",
          requireApproval: false,
          botId: null,
          botName: null,
          access: "read",
          effort: "medium",
          interviewFirst: true,
          instruction: "",
        },
      };
    case "design":
      return {
        id: baseId,
        type: "agent",
        label: meta.title,
        x: 0,
        y: 0,
        config: {
          blockKind: "design",
          requireApproval: false,
          botId: null,
          botName: null,
          access: "read",
          effort: "high",
          instruction: "",
        },
      };
    case "execute":
      return {
        id: baseId,
        type: "agent",
        label: meta.title,
        x: 0,
        y: 0,
        config: {
          blockKind: "execute",
          requireApproval: false,
          botId: null,
          botName: null,
          executeMode: "direct",
          access: "write",
          tddMode: false,
          effort: "medium",
          instruction: "",
        },
      };
    case "test":
      return {
        id: baseId,
        type: "agent",
        label: meta.title,
        x: 0,
        y: 0,
        config: {
          blockKind: "test",
          requireApproval: false,
          testMethod: "unit_build",
          actionKind: "script",
          command: "",
          botId: null,
          botName: null,
          access: "read",
          instruction: "",
        },
      };
    case "dispatch":
      return {
        id: baseId,
        type: "parallel",
        label: meta.title,
        x: 0,
        y: 0,
        config: {
          blockKind: "dispatch",
          requireApproval: false,
          dispatchCategory: "parallel",
          blindMode: false,
          effort: "medium",
          branchDesignFirst: false,
          branchExecuteMode: "direct",
          branchTestAfter: true,
          branches: [
            { id: uid("br"), label: "分支 1", botId: null, botName: null, access: "write" },
            { id: uid("br"), label: "分支 2", botId: null, botName: null, access: "write" },
          ],
          instruction: "",
        },
      };
    case "converge":
      return {
        id: baseId,
        type: "agent",
        label: meta.title,
        x: 0,
        y: 0,
        config: {
          blockKind: "converge",
          requireApproval: false,
          convergeMode: "merge",
          independentReview: false,
          reviewerBotId: null,
          reviewerBotName: null,
          botId: null,
          botName: null,
          access: "write",
          effort: "medium",
          instruction: "",
        },
      };
    case "return": {
      const defaultTarget =
        earlierSteps.length > 0 ? earlierSteps[earlierSteps.length - 1]!.id : null;
      return {
        id: baseId,
        type: "loop",
        label: meta.title,
        x: 0,
        y: 0,
        config: {
          blockKind: "return",
          requireApproval: false,
          returnTargetNodeId: defaultTarget,
          returnMaxCount: 3,
          maxRounds: 3,
          returnCondition: "on_fail",
          instruction: "",
        },
      };
    }
    case "archive":
      return {
        id: baseId,
        type: "action",
        label: meta.title,
        x: 0,
        y: 0,
        config: {
          blockKind: "archive",
          requireApproval: false,
          actionKind: "post_message",
          command: "",
          messageTemplate: "",
          instruction: "",
        },
      };
  }
}

interface QuickStartTemplate {
  key: string;
  name: string;
  summary: string;
  buildSteps: () => WorkflowNetNode[];
}

const QUICK_START_TEMPLATES: readonly QuickStartTemplate[] = [
  {
    key: "blind-2way-design-direct",
    name: "两路盲选设计直出",
    summary: "🔀 派单分叉(多路盲选 · 2路 · 中强度 · 设计→直出) → 🧲 收拢(分别展示交付 · ✋拍板)",
    buildSteps: () => {
      const dispatch = createLegoStepNode("dispatch");
      dispatch.config = {
        ...dispatch.config,
        dispatchCategory: "blind",
        blindMode: true,
        effort: "medium",
        branchDesignFirst: true,
        branchExecuteMode: "direct",
        branchTestAfter: false,
        branches: [
          { id: uid("br"), label: "分支 1", botId: null, botName: null, access: "write" },
          { id: uid("br"), label: "分支 2", botId: null, botName: null, access: "write" },
        ],
      };
      const converge = createLegoStepNode("converge", [dispatch]);
      converge.config = {
        ...converge.config,
        convergeMode: "present_all",
        independentReview: false,
        requireApproval: true,
      };
      return [dispatch, converge];
    },
  },
  {
    key: "design-tdd-parallel-review",
    name: "先设计 → TDD 并行 → 验收",
    summary:
      "📐 方案设计(✋拍板) → 🔀 派单分叉(并行拆单 · TDD · 后置测试) → 🧲 收拢(多路合并 · 独立验收) → ↩ 返回(第2步 · 最多2次)",
    buildSteps: () => {
      const design = createLegoStepNode("design");
      design.config = {
        ...design.config,
        effort: "high",
        requireApproval: true,
      };
      const dispatch = createLegoStepNode("dispatch", [design]);
      dispatch.config = {
        ...dispatch.config,
        dispatchCategory: "parallel",
        blindMode: false,
        effort: "medium",
        branchDesignFirst: false,
        branchExecuteMode: "tdd",
        branchTestAfter: true,
        branches: [
          { id: uid("br"), label: "分支 1", botId: null, botName: null, access: "write" },
          { id: uid("br"), label: "分支 2", botId: null, botName: null, access: "write" },
        ],
      };
      const converge = createLegoStepNode("converge", [design, dispatch]);
      converge.config = {
        ...converge.config,
        convergeMode: "merge",
        independentReview: true,
        requireApproval: false,
      };
      const ret = createLegoStepNode("return", [design, dispatch, converge]);
      ret.config = {
        ...ret.config,
        returnTargetNodeId: dispatch.id,
        returnMaxCount: 2,
        maxRounds: 2,
        returnCondition: "on_fail",
      };
      return [design, dispatch, converge, ret];
    },
  },
  {
    key: "interview-direct-test",
    name: "采访对齐 → 直出 → 自测",
    summary: "💬 采访对齐(✋拍板) → ⚡ 执行实现(直出编辑) → 🧪 测试验证",
    buildSteps: () => {
      const interview = createLegoStepNode("interview");
      interview.config = {
        ...interview.config,
        interviewFirst: true,
        effort: "medium",
        requireApproval: true,
      };
      const execute = createLegoStepNode("execute", [interview]);
      execute.config = {
        ...execute.config,
        executeMode: "direct",
        tddMode: false,
        access: "write",
        effort: "medium",
      };
      const test = createLegoStepNode("test", [interview, execute]);
      test.config = {
        ...test.config,
        testMethod: "unit_build",
      };
      return [interview, execute, test];
    },
  },
];

const QUICK_START_TEMPLATE_NAMES = new Set(QUICK_START_TEMPLATES.map((t) => t.name));

function orderNonTriggerNodes(
  nodes: readonly WorkflowNetNode[],
  edges: readonly WorkflowNetEdge[],
): WorkflowNetNode[] {
  const byId = new Map<string, WorkflowNetNode>();
  for (const n of nodes) byId.set(n.id, n);

  const adj = new Map<string, string[]>();
  const inDeg = new Map<string, number>();
  for (const n of nodes) {
    adj.set(n.id, []);
    inDeg.set(n.id, 0);
  }
  for (const e of edges) {
    if (!byId.has(e.from) || !byId.has(e.to) || e.from === e.to) continue;
    adj.get(e.from)!.push(e.to);
    inDeg.set(e.to, (inDeg.get(e.to) ?? 0) + 1);
  }

  const ordered: WorkflowNetNode[] = [];
  const visited = new Set<string>();
  const queue: string[] = [];

  for (const n of nodes) {
    if (n.type === "trigger" || (inDeg.get(n.id) ?? 0) === 0) {
      if (!visited.has(n.id)) {
        visited.add(n.id);
        queue.push(n.id);
      }
    }
  }

  let head = 0;
  while (head < queue.length) {
    const id = queue[head++]!;
    const node = byId.get(id);
    if (node && node.type !== "trigger") {
      ordered.push(node);
    }
    for (const next of adj.get(id) ?? []) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }

  for (const n of nodes) {
    if (n.type !== "trigger" && !visited.has(n.id)) {
      ordered.push(n);
    }
  }
  return ordered;
}

function hydrateLegoStep(
  node: WorkflowNetNode,
  earlierSteps: readonly WorkflowNetNode[],
): WorkflowNetNode {
  const kind = inferWorkflowBlockKind(node);
  const c = node.config ?? {};
  const nextConfig: WorkflowNetNode["config"] = {
    ...c,
    blockKind: kind,
    requireApproval: Boolean(c.requireApproval),
  };

  if (kind === "design") {
    nextConfig.effort = c.effort ?? "high";
  } else if (kind === "execute") {
    nextConfig.executeMode =
      c.executeMode ?? (c.tddMode ? "tdd" : c.access === "read" ? "readonly" : "direct");
    nextConfig.effort = c.effort ?? "medium";
  } else if (kind === "test") {
    nextConfig.testMethod =
      c.testMethod ?? (node.type === "action" && c.actionKind === "script" ? "script" : "unit_build");
  } else if (kind === "dispatch") {
    nextConfig.dispatchCategory =
      c.dispatchCategory ??
      (c.blindMode || /盲选/.test(node.label)
        ? "blind"
        : /任务池|自领/.test(node.label)
          ? "pool"
          : "parallel");
    nextConfig.effort = c.effort ?? "medium";
    nextConfig.branchDesignFirst = Boolean(c.branchDesignFirst);
    nextConfig.branchExecuteMode = c.branchExecuteMode ?? "direct";
    nextConfig.branchTestAfter = c.branchTestAfter !== false;
    const rawBranches = Array.isArray(c.branches) ? c.branches : [];
    const normalizedBranches: WorkflowNetParallelBranch[] =
      rawBranches.length >= 2
        ? rawBranches.slice(0, 3).map((b, idx) => ({
            ...b,
            id: b.id || uid("br"),
            label: b.label || `分支 ${idx + 1}`,
          }))
        : [
            { id: uid("br"), label: "分支 1", botId: null, botName: null, access: "write" },
            { id: uid("br"), label: "分支 2", botId: null, botName: null, access: "write" },
          ];
    nextConfig.branches = normalizedBranches;
  } else if (kind === "converge") {
    nextConfig.convergeMode =
      c.convergeMode ?? (/盲审|选优/.test(node.label) ? "blind_judge" : "merge");
    nextConfig.independentReview = Boolean(c.independentReview);
    nextConfig.effort = c.effort ?? "medium";
  } else if (kind === "return") {
    const validTarget =
      c.returnTargetNodeId && earlierSteps.some((s) => s.id === c.returnTargetNodeId)
        ? c.returnTargetNodeId
        : earlierSteps.length > 0
          ? earlierSteps[earlierSteps.length - 1]!.id
          : null;
    nextConfig.returnTargetNodeId = validTarget;
    nextConfig.returnMaxCount = Math.min(5, Math.max(1, c.returnMaxCount ?? c.maxRounds ?? 3));
    nextConfig.maxRounds = nextConfig.returnMaxCount;
    nextConfig.returnCondition = c.returnCondition ?? "on_fail";
  } else if (kind === "archive") {
    nextConfig.actionKind = c.actionKind ?? "post_message";
  }

  return {
    ...node,
    config: nextConfig,
  };
}

function parseNetToEditorState(
  net: WorkflowNetDefinition | null,
  defaultKind: WorkflowNetKind,
  threadId: string,
  projectId?: string | null,
): {
  id: string;
  name: string;
  description: string;
  kind: WorkflowNetKind;
  enabled: boolean;
  builtIn: boolean;
  threadId: string;
  projectId: string | null;
  trigger: TriggerDraftState;
  steps: WorkflowNetNode[];
} {
  if (!net) {
    const step1 = createLegoStepNode("design");
    step1.config.requireApproval = true;
    const step2 = createLegoStepNode("execute", [step1]);
    const step3 = createLegoStepNode("test", [step1, step2]);
    return {
      id: "",
      name: defaultKind === "standing" ? "新常驻工作流" : "新工作流",
      description: "",
      kind: defaultKind,
      enabled: defaultKind === "standing",
      builtIn: false,
      threadId,
      projectId: projectId ?? null,
      trigger: {
        nodeId: uid("trigger"),
        triggerKind: defaultKind === "standing" ? "email" : "manual",
        matchFilter: "",
        schedule: "",
      },
      steps: [step1, step2, step3],
    };
  }

  const triggerNode = net.nodes.find((n) => n.type === "trigger");
  const trigger: TriggerDraftState = {
    nodeId: triggerNode?.id ?? uid("trigger"),
    triggerKind:
      triggerNode?.config?.triggerKind ?? (net.kind === "standing" ? "email" : "manual"),
    matchFilter: triggerNode?.config?.matchFilter ?? "",
    schedule: triggerNode?.config?.schedule ?? "",
  };

  const ordered = orderNonTriggerNodes(net.nodes, net.edges);
  const steps: WorkflowNetNode[] = [];
  for (const node of ordered) {
    if (node.type === "gate") {
      // Convert legacy gate node into universal requireApproval sticker on preceding step
      if (steps.length > 0) {
        const prev = steps[steps.length - 1]!;
        steps[steps.length - 1] = {
          ...prev,
          config: { ...prev.config, requireApproval: true },
        };
      }
      continue;
    }
    steps.push(hydrateLegoStep(node, steps));
  }

  return {
    id: net.id,
    name: net.name,
    description: net.description ?? "",
    kind: net.kind,
    enabled: net.enabled,
    builtIn: Boolean(net.builtIn),
    threadId: net.threadId ?? threadId,
    projectId: net.projectId ?? projectId ?? null,
    trigger,
    steps,
  };
}

function serializeEditorStateToPayload(state: {
  name: string;
  description: string;
  kind: WorkflowNetKind;
  enabled: boolean;
  threadId: string;
  projectId: string | null;
  trigger: TriggerDraftState;
  steps: WorkflowNetNode[];
}): Partial<WorkflowNetDefinition> {
  const triggerLabel =
    TRIGGER_KIND_OPTIONS.find((o) => o.value === state.trigger.triggerKind)?.label ?? "手动";
  const triggerNode: WorkflowNetNode = {
    id: state.trigger.nodeId,
    type: "trigger",
    label: state.kind === "standing" ? `${triggerLabel}触发` : "手动拉起",
    x: 56,
    y: 96,
    config: {
      triggerKind: state.kind === "standing" ? state.trigger.triggerKind : "manual",
      matchFilter: state.kind === "standing" ? state.trigger.matchFilter.trim() : "",
      schedule: state.kind === "standing" ? state.trigger.schedule.trim() : "",
    },
  };

  const positionedSteps: WorkflowNetNode[] = state.steps.map((step, idx) => ({
    ...step,
    x: 56 + (idx + 1) * 260,
    y: 96,
  }));

  const nodes: WorkflowNetNode[] = [triggerNode, ...positionedSteps];
  const edges: WorkflowNetEdge[] = [];
  for (let i = 0; i < nodes.length - 1; i++) {
    edges.push({
      id: uid("edge"),
      from: nodes[i]!.id,
      to: nodes[i + 1]!.id,
    });
  }

  return {
    name: state.name.trim() || "未命名工作流",
    description: state.description,
    kind: state.kind,
    enabled: state.kind === "standing" ? state.enabled : true,
    threadId: state.threadId,
    projectId: state.projectId,
    nodes,
    edges,
  };
}

function runStateLabel(status?: WorkflowNetNodeRunState["status"]): {
  label: string;
  color: string;
} | null {
  switch (status) {
    case "running":
      return { label: "运行中", color: "#3b82f6" };
    case "waiting_gate":
      return { label: "待拍板", color: "#f43f5e" };
    case "done":
      return { label: "已完成", color: "#10b981" };
    case "failed":
      return { label: "失败", color: "#ef4444" };
    case "skipped":
      return { label: "已跳过", color: "var(--ink-muted)" };
    case "pending":
      return { label: "等待中", color: "var(--ink-muted)" };
    default:
      return null;
  }
}

function runStatusLabel(status: WorkflowNetRun["status"]): string {
  switch (status) {
    case "running":
      return "运行中";
    case "waiting_gate":
      return "待拍板";
    case "completed":
      return "已结束";
    case "failed":
      return "执行失败";
    case "cancelled":
      return "已取消";
  }
}

export interface WorkflowNetEditorModalProps {
  open: boolean;
  net: WorkflowNetDefinition | null;
  defaultKind?: WorkflowNetKind;
  activeRun?: WorkflowNetRun | null;
  threadId: string;
  projectId?: string | null;
  onClose: () => void;
  onSaved?: (net: WorkflowNetDefinition) => void;
  onRunStarted?: (run: WorkflowNetRun) => void;
}

export function WorkflowNetEditorModal({
  open,
  net,
  defaultKind = "run",
  activeRun,
  threadId,
  projectId,
  onClose,
  onSaved,
  onRunStarted,
}: WorkflowNetEditorModalProps) {
  const { snapshot, refreshSnapshot } = useAppState();
  const [editor, setEditor] = useState(() =>
    parseNetToEditorState(net, defaultKind, threadId, projectId),
  );
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [appliedQuickTemplateKey, setAppliedQuickTemplateKey] = useState<string | null>(null);
  const [expandedInstructionIds, setExpandedInstructionIds] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const [gateBusy, setGateBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [localRun, setLocalRun] = useState<WorkflowNetRun | null>(activeRun ?? null);

  useEffect(() => {
    if (!open) return;
    setEditor(parseNetToEditorState(net, defaultKind, threadId, projectId));
    setAddMenuOpen(false);
    setAppliedQuickTemplateKey(null);
    setExpandedInstructionIds({});
    setFeedback(null);
    setLocalRun(activeRun ?? null);
  }, [open, net, defaultKind, threadId, projectId, activeRun]);

  const effectiveRun = useMemo(() => {
    const targetId = localRun?.id ?? activeRun?.id;
    if (!targetId) return null;
    const live = (snapshot.workflowNetRuns ?? []).find((r) => r.id === targetId);
    return live ?? localRun ?? activeRun ?? null;
  }, [snapshot.workflowNetRuns, localRun, activeRun]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose]);

  const botNameById = useMemo(() => {
    const m = new Map<string, string>();
    for (const b of snapshot.bots) m.set(b.id, b.name);
    return m;
  }, [snapshot.bots]);

  const updateStep = (stepId: string, updater: (step: WorkflowNetNode) => WorkflowNetNode) => {
    setEditor((prev) => ({
      ...prev,
      steps: prev.steps.map((s) => (s.id === stepId ? updater(s) : s)),
    }));
  };

  const handleApplyQuickTemplate = (tpl: QuickStartTemplate) => {
    const nextSteps = tpl.buildSteps();
    setEditor((prev) => {
      const trimmedName = prev.name.trim();
      const shouldReplaceName =
        !trimmedName ||
        trimmedName === "新工作流" ||
        trimmedName === "新常驻工作流" ||
        QUICK_START_TEMPLATE_NAMES.has(trimmedName);
      return {
        ...prev,
        name: shouldReplaceName ? tpl.name : prev.name,
        steps: nextSteps,
      };
    });
    setAppliedQuickTemplateKey(tpl.key);
    setExpandedInstructionIds({});
    setAddMenuOpen(false);
    setFeedback(null);
  };

  const handleAddBlock = (kind: WorkflowBlockKind) => {
    setEditor((prev) => {
      const nextStep = createLegoStepNode(kind, prev.steps);
      return {
        ...prev,
        steps: [...prev.steps, nextStep],
      };
    });
    setAddMenuOpen(false);
  };

  const handleMoveStep = (index: number, delta: -1 | 1) => {
    setEditor((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.steps.length) return prev;
      const next = [...prev.steps];
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item!);
      return { ...prev, steps: next };
    });
  };

  const handleDeleteStep = (stepId: string) => {
    setEditor((prev) => ({
      ...prev,
      steps: prev.steps.filter((s) => s.id !== stepId),
    }));
  };

  const persistDraft = async (): Promise<WorkflowNetDefinition | null> => {
    const payload = serializeEditorStateToPayload(editor);
    const res = editor.id
      ? await desktopApi.updateWorkflowNet(editor.id, payload)
      : await desktopApi.createWorkflowNet(payload);

    if (!res.ok || !res.net) {
      setFeedback({ kind: "error", text: res.error ?? "保存失败" });
      return null;
    }
    setEditor(parseNetToEditorState(res.net, res.net.kind, threadId, projectId));
    onSaved?.(res.net);
    await refreshSnapshot();
    return res.net;
  };

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    setFeedback(null);
    try {
      const saved = await persistDraft();
      if (saved) {
        setFeedback({ kind: "ok", text: "已保存工作流" });
      }
    } finally {
      setSaving(false);
    }
  };

  const handleSaveAndRun = async () => {
    if (running) return;
    setRunning(true);
    setFeedback(null);
    try {
      const saved = await persistDraft();
      if (!saved) return;
      const res = await desktopApi.runWorkflowNet(saved.id, {
        threadId,
        requesterName: snapshot.me.name,
      });
      if (!res.ok || !res.run) {
        setFeedback({ kind: "error", text: res.error ?? "启动运行失败" });
        return;
      }
      setLocalRun(res.run);
      onRunStarted?.(res.run);
      setFeedback({ kind: "ok", text: "工作流已启动运行" });
      await refreshSnapshot();
    } finally {
      setRunning(false);
    }
  };

  const handleDeleteNet = async () => {
    if (!editor.id || deleting) return;
    setDeleting(true);
    try {
      const res = await desktopApi.deleteWorkflowNet(editor.id);
      if (res.ok) {
        await refreshSnapshot();
        onClose();
      } else {
        setFeedback({ kind: "error", text: res.error ?? "删除失败" });
      }
    } finally {
      setDeleting(false);
    }
  };

  const handleResolveGate = async (decision: "approve" | "reject") => {
    if (!effectiveRun || gateBusy) return;
    setGateBusy(true);
    try {
      const res = await desktopApi.resolveWorkflowNetGate(effectiveRun.id, decision);
      if (res.ok && res.run) {
        setLocalRun(res.run);
        setFeedback({ kind: "ok", text: decision === "approve" ? "已通过审批" : "已驳回" });
        await refreshSnapshot();
      } else {
        setFeedback({ kind: "error", text: res.error ?? "审批操作失败" });
      }
    } finally {
      setGateBusy(false);
    }
  };

  const handleCancelRun = async () => {
    if (!effectiveRun || gateBusy) return;
    setGateBusy(true);
    try {
      const res = await desktopApi.cancelWorkflowNetRun(effectiveRun.id);
      if (res.ok && res.run) {
        setLocalRun(res.run);
        setFeedback({ kind: "ok", text: "已取消本次运行" });
        await refreshSnapshot();
      }
    } finally {
      setGateBusy(false);
    }
  };

  if (!open) return null;

  const selectClass =
    "h-[26px] max-w-[160px] cursor-pointer rounded-[6px] bg-transparent px-2 text-[11.5px] text-[var(--ink-primary)] outline-none transition-colors hover:bg-[var(--bg-subtle)]";

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="工作流积木编辑器"
      className="fixed inset-0 z-[120] flex items-center justify-center p-4"
      style={{ background: "rgba(15, 18, 24, 0.36)", backdropFilter: "blur(6px)" }}
      onClick={onClose}
    >
      <div
        className="flex h-[min(86vh,780px)] w-[min(92vw,760px)] flex-col overflow-hidden rounded-[14px]"
        style={{
          background: "var(--bg-canvas)",
          border: "0.5px solid var(--edge-hairline)",
          boxShadow: "0 24px 64px rgba(0, 0, 0, 0.22)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Bar */}
        <div
          className="flex h-[52px] shrink-0 items-center justify-between gap-2.5 px-4"
          style={{
            background: "var(--bg-surface)",
            borderBottom: "0.5px solid var(--edge-hairline)",
          }}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <input
              value={editor.name}
              onChange={(e) => setEditor((prev) => ({ ...prev, name: e.target.value }))}
              placeholder="输入工作流名称…"
              className="h-[30px] w-[200px] min-w-[120px] flex-1 max-w-[260px] rounded-[7px] bg-transparent px-2 text-[13.5px] font-medium text-[var(--ink-primary)] outline-none transition-colors hover:bg-[var(--bg-subtle)] focus:bg-[var(--bg-canvas)]"
              style={{ border: "0.5px solid var(--edge-hairline)" }}
            />

            {/* Kind pill: 单次运行 / 常驻触发 */}
            <div
              className="flex shrink-0 items-center gap-0.5 rounded-[8px] p-0.5"
              style={{ border: "0.5px solid var(--edge-hairline)" }}
            >
              {(
                [
                  { value: "run" as const, label: "单次运行" },
                  { value: "standing" as const, label: "常驻触发" },
                ] as const
              ).map((opt) => {
                const active = editor.kind === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setEditor((prev) => ({ ...prev, kind: opt.value }))}
                    className={cn(
                      "tp-press h-[24px] cursor-pointer rounded-[6px] border-0 px-2.5 text-[11.5px] outline-none transition-colors",
                      active
                        ? "bg-[var(--ink-primary)] font-medium text-[var(--bg-canvas)]"
                        : "bg-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]",
                    )}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            {editor.kind === "standing" ? (
              <div className="flex shrink-0 items-center gap-1.5">
                <Switch
                  checked={editor.enabled}
                  onChange={(checked) => setEditor((prev) => ({ ...prev, enabled: checked }))}
                  ariaLabel="启用或暂停常驻触发"
                />
                <span className="text-[11px] text-[var(--ink-secondary)]">
                  {editor.enabled ? "监听中" : "已暂停"}
                </span>
              </div>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {editor.id && !editor.builtIn ? (
              <button
                type="button"
                disabled={deleting}
                onClick={() => void handleDeleteNet()}
                title="删除此工作流"
                className="tp-press inline-flex h-[28px] w-[28px] cursor-pointer items-center justify-center rounded-[7px] border-0 bg-transparent text-[var(--ink-tertiary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--status-danger)] disabled:opacity-45"
              >
                {deleting ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
              </button>
            ) : null}

            <button
              type="button"
              disabled={saving || running}
              onClick={() => void handleSave()}
              className="tp-press inline-flex h-[28px] cursor-pointer items-center gap-1 rounded-[7px] bg-transparent px-2.5 text-[12px] font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)] disabled:opacity-45"
              style={{ border: "0.5px solid var(--edge-hairline)" }}
            >
              {saving ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />}
              <span>保存</span>
            </button>

            <button
              type="button"
              disabled={saving || running}
              onClick={() => void handleSaveAndRun()}
              className="tp-press inline-flex h-[28px] cursor-pointer items-center gap-1 rounded-[7px] border-0 bg-[var(--ink-primary)] px-2.5 text-[12px] font-medium text-[var(--bg-canvas)] disabled:opacity-45"
            >
              {running ? <Loader2 size={12} className="animate-spin" /> : <Play size={11.5} />}
              <span>保存并运行</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="关闭"
              className="tp-press inline-flex h-[28px] w-[28px] cursor-pointer items-center justify-center rounded-[7px] border-0 bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
            >
              <X size={15} />
            </button>
          </div>
        </div>

        {/* Standing Trigger Selector Row */}
        {editor.kind === "standing" ? (
          <div
            className="flex shrink-0 flex-wrap items-center gap-2 px-4 py-2"
            style={{
              background: "var(--bg-surface)",
              borderBottom: "0.5px solid var(--edge-hairline)",
            }}
          >
            <span className="text-[11px] font-medium text-[var(--ink-tertiary)]">触发方式</span>
            <div
              className="flex items-center gap-0.5 rounded-[7px] p-0.5"
              style={{ border: "0.5px solid var(--edge-hairline)" }}
            >
              {TRIGGER_KIND_OPTIONS.map((opt) => {
                const active = editor.trigger.triggerKind === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() =>
                      setEditor((prev) => ({
                        ...prev,
                        trigger: { ...prev.trigger, triggerKind: opt.value },
                      }))
                    }
                    className={cn(
                      "tp-press h-[22px] cursor-pointer rounded-[5px] border-0 px-2 text-[11px] transition-colors",
                      active
                        ? "bg-[var(--ink-primary)] font-medium text-[var(--bg-canvas)]"
                        : "bg-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]",
                    )}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            {editor.trigger.triggerKind === "cron" ? (
              <input
                value={editor.trigger.schedule}
                onChange={(e) =>
                  setEditor((prev) => ({
                    ...prev,
                    trigger: { ...prev.trigger, schedule: e.target.value },
                  }))
                }
                placeholder="Cron 表达式（如 0 9 * * 1-5）"
                className="h-[26px] min-w-[180px] flex-1 rounded-[6px] bg-transparent px-2 text-[11.5px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
                style={{ border: "0.5px solid var(--edge-hairline)" }}
              />
            ) : editor.trigger.triggerKind !== "manual" ? (
              <input
                value={editor.trigger.matchFilter}
                onChange={(e) =>
                  setEditor((prev) => ({
                    ...prev,
                    trigger: { ...prev.trigger, matchFilter: e.target.value },
                  }))
                }
                placeholder={
                  editor.trigger.triggerKind === "email"
                    ? "发件人或主题过滤…"
                    : editor.trigger.triggerKind === "webhook"
                      ? "Webhook 路径标识…"
                      : "报错脚本命令或关键词…"
                }
                className="h-[26px] min-w-[180px] flex-1 rounded-[6px] bg-transparent px-2 text-[11.5px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
                style={{ border: "0.5px solid var(--edge-hairline)" }}
              />
            ) : null}
          </div>
        ) : null}

        {/* Active Run Status Banner */}
        {effectiveRun ? (
          <div
            className="flex shrink-0 items-center justify-between gap-2 px-4 py-2 text-[11.5px]"
            style={{
              background: "color-mix(in srgb, var(--bg-subtle) 65%, transparent)",
              borderBottom: "0.5px solid var(--edge-hairline)",
            }}
          >
            <div className="flex min-w-0 items-center gap-2">
              <span
                className={cn(
                  "h-2 w-2 shrink-0 rounded-full",
                  (effectiveRun.status === "running" || effectiveRun.status === "waiting_gate") &&
                    "animate-pulse",
                )}
                style={{
                  background:
                    effectiveRun.status === "completed"
                      ? "#10b981"
                      : effectiveRun.status === "waiting_gate"
                        ? "#f43f5e"
                        : effectiveRun.status === "failed"
                          ? "#ef4444"
                          : "#3b82f6",
                }}
              />
              <span className="font-medium text-[var(--ink-primary)]">
                最近运行：{runStatusLabel(effectiveRun.status)}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {effectiveRun.status === "waiting_gate" ? (
                <>
                  <button
                    type="button"
                    disabled={gateBusy}
                    onClick={() => void handleResolveGate("approve")}
                    className="tp-press inline-flex h-[22px] cursor-pointer items-center gap-0.5 rounded-[5px] border-0 bg-[var(--ink-primary)] px-2 text-[11px] font-medium text-[var(--bg-canvas)] disabled:opacity-50"
                  >
                    <Check size={10.5} />
                    <span>通过</span>
                  </button>
                  <button
                    type="button"
                    disabled={gateBusy}
                    onClick={() => void handleResolveGate("reject")}
                    className="tp-press inline-flex h-[22px] cursor-pointer items-center rounded-[5px] bg-transparent px-2 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] disabled:opacity-50"
                    style={{ border: "0.5px solid var(--edge-hairline)" }}
                  >
                    驳回
                  </button>
                </>
              ) : null}
              {effectiveRun.status === "running" || effectiveRun.status === "waiting_gate" ? (
                <button
                  type="button"
                  disabled={gateBusy}
                  onClick={() => void handleCancelRun()}
                  className="tp-press inline-flex h-[22px] cursor-pointer items-center rounded-[5px] bg-transparent px-2 text-[11px] text-[var(--status-danger)] hover:bg-[var(--bg-subtle)] disabled:opacity-50"
                  style={{ border: "0.5px solid var(--edge-hairline)" }}
                >
                  取消运行
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        {/* Vertical Lego Step Builder */}
        <div className="flex-1 overflow-y-auto px-6 py-5">
          <div className="mx-auto flex w-full max-w-[640px] flex-col">
            {feedback ? (
              <div
                className="mb-3 rounded-[8px] px-3 py-1.5 text-[11.5px]"
                style={{
                  border: "0.5px solid var(--edge-hairline)",
                  color:
                    feedback.kind === "ok"
                      ? "var(--status-online, #10b981)"
                      : "var(--status-danger, #ef4444)",
                }}
              >
                {feedback.text}
              </div>
            ) : null}

            {/* 1-row Quick Start Templates strip for fresh/new workflows */}
            {!editor.id ? (
              <div
                className="mb-4 flex items-center gap-2 rounded-[10px] px-3 py-2"
                style={{
                  background: "var(--bg-surface)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <span className="shrink-0 text-[11px] font-medium text-[var(--ink-tertiary)]">
                  快捷起步模板
                </span>
                <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                  {QUICK_START_TEMPLATES.map((tpl) => {
                    const active = appliedQuickTemplateKey === tpl.key;
                    return (
                      <button
                        key={tpl.key}
                        type="button"
                        title={tpl.summary}
                        onClick={() => handleApplyQuickTemplate(tpl)}
                        className={cn(
                          "tp-press inline-flex h-[24px] shrink-0 cursor-pointer items-center gap-1 rounded-full px-2.5 text-[11px] transition-colors",
                          active
                            ? "bg-[var(--ink-primary)] font-medium text-[var(--bg-canvas)]"
                            : "bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]",
                        )}
                        style={
                          active
                            ? undefined
                            : { border: "0.5px solid var(--edge-hairline)" }
                        }
                      >
                        {active ? <Check size={10} strokeWidth={2.4} /> : null}
                        <span>{tpl.name}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {editor.steps.length === 0 ? (
              <div
                className="flex flex-col items-center justify-center gap-1.5 rounded-[12px] px-6 py-10 text-center"
                style={{ border: "0.5px dashed var(--edge-hairline)" }}
              >
                <span className="text-[12.5px] font-medium text-[var(--ink-secondary)]">
                  还没有步骤
                </span>
                <span className="text-[11.5px] text-[var(--ink-muted)]">
                  点击下方「+ 添加步骤」像搭积木一样组合工作流
                </span>
              </div>
            ) : (
              editor.steps.map((step, idx) => {
                const kind = inferWorkflowBlockKind(step);
                const meta = LEGO_BLOCK_META[kind];
                const cfg = step.config ?? {};
                const requireApproval = Boolean(cfg.requireApproval);
                const instructionOpen = Boolean(expandedInstructionIds[step.id]);
                const hasInstruction = Boolean(cfg.instruction?.trim());
                const earlierSteps = editor.steps.slice(0, idx);
                const nodeRun = effectiveRun?.nodeStates?.[step.id];
                const nodeRunMeta = runStateLabel(nodeRun?.status);

                return (
                  <div key={step.id} className="flex flex-col">
                    {/* Hairline vertical connector between steps */}
                    {idx > 0 ? (
                      <div className="flex justify-center py-0.5" aria-hidden="true">
                        <div
                          className="h-4 w-px"
                          style={{ background: "var(--edge-hairline)" }}
                        />
                      </div>
                    ) : null}

                    {/* Lego Step Card */}
                    <div
                      className="flex flex-col gap-2.5 rounded-[12px] px-4 py-3 transition-colors"
                      style={{
                        background: "var(--bg-surface)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      {/* Card Header Row */}
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <span
                            className="tp-tabular inline-flex h-[20px] min-w-[20px] shrink-0 items-center justify-center rounded-full px-1 text-[10.5px] font-medium text-[var(--ink-secondary)]"
                            style={{
                              border: "0.5px solid var(--edge-hairline)",
                              background: "var(--bg-canvas)",
                            }}
                          >
                            {idx + 1}
                          </span>
                          <span className="shrink-0 text-[14px] leading-none" aria-hidden="true">
                            {meta.icon}
                          </span>
                          <span className="truncate text-[13px] font-medium text-[var(--ink-primary)]">
                            {meta.title}
                          </span>
                          {nodeRunMeta ? (
                            <span
                              className="shrink-0 rounded-full px-1.5 py-[1px] text-[10px] font-medium"
                              style={{
                                color: nodeRunMeta.color,
                                border: `0.5px solid ${nodeRunMeta.color}`,
                              }}
                            >
                              {nodeRunMeta.label}
                            </span>
                          ) : null}
                        </div>

                        {/* Universal ✋ 需我拍板 sticker + reorder + delete */}
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() =>
                              updateStep(step.id, (s) => ({
                                ...s,
                                config: { ...s.config, requireApproval: !s.config.requireApproval },
                              }))
                            }
                            aria-pressed={requireApproval}
                            className="tp-press inline-flex h-[24px] cursor-pointer items-center gap-1 rounded-full px-2.5 text-[11px] font-medium transition-colors"
                            style={
                              requireApproval
                                ? {
                                    background:
                                      "color-mix(in srgb, var(--status-warning, #f59e0b) 14%, transparent)",
                                    border:
                                      "0.5px solid color-mix(in srgb, var(--status-warning, #f59e0b) 45%, transparent)",
                                    color: "var(--status-warning, #d97706)",
                                  }
                                : {
                                    background: "transparent",
                                    border: "0.5px solid var(--edge-hairline)",
                                    color: "var(--ink-tertiary)",
                                  }
                            }
                          >
                            <span>✋</span>
                            <span>需我拍板</span>
                          </button>

                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => handleMoveStep(idx, -1)}
                            title="上移"
                            aria-label="上移步骤"
                            className="tp-press inline-flex h-[24px] w-[24px] cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent text-[var(--ink-tertiary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)] disabled:opacity-30"
                          >
                            <ArrowUp size={12} />
                          </button>
                          <button
                            type="button"
                            disabled={idx === editor.steps.length - 1}
                            onClick={() => handleMoveStep(idx, 1)}
                            title="下移"
                            aria-label="下移步骤"
                            className="tp-press inline-flex h-[24px] w-[24px] cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent text-[var(--ink-tertiary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)] disabled:opacity-30"
                          >
                            <ArrowDown size={12} />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteStep(step.id)}
                            title="删除步骤"
                            aria-label="删除步骤"
                            className="tp-press inline-flex h-[24px] w-[24px] cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent text-[var(--ink-tertiary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--status-danger)]"
                          >
                            <X size={12.5} />
                          </button>
                        </div>
                      </div>

                      {/* Block-Specific Inline Controls */}
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pl-[28px]">
                        {/* 1. 💬 采访对齐 */}
                        {kind === "interview" ? (
                          <label className="flex items-center gap-1.5 text-[11.5px] text-[var(--ink-secondary)]">
                            <span>执行角色</span>
                            <select
                              value={cfg.botId ?? ""}
                              onChange={(e) => {
                                const botId = e.target.value || null;
                                updateStep(step.id, (s) => ({
                                  ...s,
                                  config: {
                                    ...s.config,
                                    botId,
                                    botName: botId ? (botNameById.get(botId) ?? null) : null,
                                  },
                                }));
                              }}
                              className={selectClass}
                              style={{ border: "0.5px solid var(--edge-hairline)" }}
                            >
                              <option value="">自动选择 Bot</option>
                              {snapshot.bots.map((b) => (
                                <option key={b.id} value={b.id}>
                                  {b.name}
                                </option>
                              ))}
                            </select>
                          </label>
                        ) : null}

                        {/* 2. 📐 方案设计 */}
                        {kind === "design" ? (
                          <>
                            <label className="flex items-center gap-1.5 text-[11.5px] text-[var(--ink-secondary)]">
                              <span>模型 / Bot</span>
                              <select
                                value={cfg.botId ?? ""}
                                onChange={(e) => {
                                  const botId = e.target.value || null;
                                  updateStep(step.id, (s) => ({
                                    ...s,
                                    config: {
                                      ...s.config,
                                      botId,
                                      botName: botId ? (botNameById.get(botId) ?? null) : null,
                                    },
                                  }));
                                }}
                                className={selectClass}
                                style={{ border: "0.5px solid var(--edge-hairline)" }}
                              >
                                <option value="">自动选择 Bot</option>
                                {snapshot.bots.map((b) => (
                                  <option key={b.id} value={b.id}>
                                    {b.name}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--ink-secondary)]">
                              <span>思考深度</span>
                              <SegmentedPills
                                options={EFFORT_OPTIONS}
                                value={cfg.effort ?? "high"}
                                onChange={(effort) =>
                                  updateStep(step.id, (s) => ({
                                    ...s,
                                    config: { ...s.config, effort },
                                  }))
                                }
                              />
                            </div>
                          </>
                        ) : null}

                        {/* 3. ⚡ 执行实现 */}
                        {kind === "execute" ? (
                          <>
                            <SegmentedPills
                              options={EXECUTE_MODE_OPTIONS}
                              value={cfg.executeMode ?? "direct"}
                              onChange={(executeMode) =>
                                updateStep(step.id, (s) => ({
                                  ...s,
                                  config: {
                                    ...s.config,
                                    executeMode,
                                    tddMode: executeMode === "tdd",
                                    access: executeMode === "readonly" ? "read" : "write",
                                  },
                                }))
                              }
                            />
                            <select
                              value={cfg.botId ?? ""}
                              onChange={(e) => {
                                const botId = e.target.value || null;
                                updateStep(step.id, (s) => ({
                                  ...s,
                                  config: {
                                    ...s.config,
                                    botId,
                                    botName: botId ? (botNameById.get(botId) ?? null) : null,
                                  },
                                }));
                              }}
                              className={selectClass}
                              style={{ border: "0.5px solid var(--edge-hairline)" }}
                            >
                              <option value="">自动选择 Bot</option>
                              {snapshot.bots.map((b) => (
                                <option key={b.id} value={b.id}>
                                  {b.name}
                                </option>
                              ))}
                            </select>
                            <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--ink-secondary)]">
                              <span>深度</span>
                              <SegmentedPills
                                options={EFFORT_OPTIONS}
                                value={cfg.effort ?? "medium"}
                                onChange={(effort) =>
                                  updateStep(step.id, (s) => ({
                                    ...s,
                                    config: { ...s.config, effort },
                                  }))
                                }
                              />
                            </div>
                          </>
                        ) : null}

                        {/* 4. 🧪 测试验证 */}
                        {kind === "test" ? (
                          <div className="flex w-full flex-col gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <SegmentedPills
                                options={TEST_METHOD_OPTIONS}
                                value={cfg.testMethod ?? "unit_build"}
                                onChange={(testMethod) =>
                                  updateStep(step.id, (s) => ({
                                    ...s,
                                    type: testMethod === "script" ? "action" : "agent",
                                    config: {
                                      ...s.config,
                                      testMethod,
                                      actionKind: testMethod === "script" ? "script" : s.config.actionKind,
                                    },
                                  }))
                                }
                              />
                            </div>
                            {(cfg.testMethod ?? "unit_build") === "script" ? (
                              <input
                                value={cfg.command ?? ""}
                                onChange={(e) =>
                                  updateStep(step.id, (s) => ({
                                    ...s,
                                    config: { ...s.config, command: e.target.value },
                                  }))
                                }
                                placeholder="输入校验命令，例如 pnpm test && pnpm build"
                                className="font-mono-code h-[28px] w-full rounded-[6px] bg-transparent px-2.5 text-[11.5px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
                                style={{ border: "0.5px solid var(--edge-hairline)" }}
                              />
                            ) : null}
                          </div>
                        ) : null}

                        {/* 5. 🔀 派单分叉 */}
                        {kind === "dispatch" ? (
                          <div className="flex w-full flex-col gap-2.5">
                            <div className="flex flex-wrap items-center gap-2.5">
                              <SegmentedPills
                                options={DISPATCH_CATEGORY_OPTIONS}
                                value={cfg.dispatchCategory ?? "parallel"}
                                onChange={(dispatchCategory) =>
                                  updateStep(step.id, (s) => ({
                                    ...s,
                                    config: {
                                      ...s.config,
                                      dispatchCategory,
                                      blindMode: dispatchCategory === "blind",
                                    },
                                  }))
                                }
                              />
                              <SegmentedPills
                                options={[
                                  { value: "2" as const, label: "2路" },
                                  { value: "3" as const, label: "3路" },
                                ]}
                                value={(cfg.branches?.length ?? 2) >= 3 ? "3" : "2"}
                                onChange={(countStr) => {
                                  const targetCount = countStr === "3" ? 3 : 2;
                                  updateStep(step.id, (s) => {
                                    const current = s.config.branches ?? [];
                                    const nextBranches = [...current];
                                    while (nextBranches.length < targetCount) {
                                      nextBranches.push({
                                        id: uid("br"),
                                        label: `分支 ${nextBranches.length + 1}`,
                                        botId: null,
                                        botName: null,
                                        access: "write",
                                      });
                                    }
                                    return {
                                      ...s,
                                      config: {
                                        ...s.config,
                                        branches: nextBranches.slice(0, targetCount),
                                      },
                                    };
                                  });
                                }}
                              />
                              <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--ink-secondary)]">
                                <span>深度</span>
                                <SegmentedPills
                                  options={EFFORT_OPTIONS}
                                  value={cfg.effort ?? "medium"}
                                  onChange={(effort) =>
                                    updateStep(step.id, (s) => ({
                                      ...s,
                                      config: { ...s.config, effort },
                                    }))
                                  }
                                />
                              </div>
                            </div>

                            {/* Per-branch Bot selectors */}
                            <div className="flex flex-wrap items-center gap-2">
                              {(cfg.branches ?? []).map((br, bIdx) => (
                                <label
                                  key={br.id}
                                  className="flex items-center gap-1 text-[11px] text-[var(--ink-tertiary)]"
                                >
                                  <span>{`路${bIdx + 1}`}</span>
                                  <select
                                    value={br.botId ?? ""}
                                    onChange={(e) => {
                                      const botId = e.target.value || null;
                                      updateStep(step.id, (s) => ({
                                        ...s,
                                        config: {
                                          ...s.config,
                                          branches: (s.config.branches ?? []).map((item) =>
                                            item.id === br.id
                                              ? {
                                                  ...item,
                                                  botId,
                                                  botName: botId
                                                    ? (botNameById.get(botId) ?? null)
                                                    : null,
                                                }
                                              : item,
                                          ),
                                        },
                                      }));
                                    }}
                                    className={selectClass}
                                    style={{ border: "0.5px solid var(--edge-hairline)" }}
                                  >
                                    <option value="">自动选择 Bot</option>
                                    {snapshot.bots.map((b) => (
                                      <option key={b.id} value={b.id}>
                                        {b.name}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                              ))}
                            </div>

                            {/* Inner-branch pipeline toggles */}
                            <div
                              className="flex flex-wrap items-center gap-1.5 rounded-[8px] px-2.5 py-1.5 text-[11px]"
                              style={{
                                border: "0.5px solid var(--edge-hairline)",
                                background: "var(--bg-canvas)",
                              }}
                            >
                              <span className="mr-0.5 text-[10.5px] text-[var(--ink-muted)]">
                                路内流程
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  updateStep(step.id, (s) => ({
                                    ...s,
                                    config: {
                                      ...s.config,
                                      branchDesignFirst: !s.config.branchDesignFirst,
                                    },
                                  }))
                                }
                                className={cn(
                                  "tp-press inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-[5px] px-2 text-[11px] transition-colors",
                                  cfg.branchDesignFirst
                                    ? "bg-[var(--ink-primary)] font-medium text-[var(--bg-canvas)]"
                                    : "bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)]",
                                )}
                                style={
                                  cfg.branchDesignFirst
                                    ? undefined
                                    : { border: "0.5px solid var(--edge-hairline)" }
                                }
                              >
                                {cfg.branchDesignFirst ? <Check size={10} /> : null}
                                <span>前置方案设计</span>
                              </button>
                              <span className="text-[var(--ink-muted)]">→</span>
                              <SegmentedPills
                                options={EXECUTE_MODE_OPTIONS}
                                value={cfg.branchExecuteMode ?? "direct"}
                                onChange={(branchExecuteMode) =>
                                  updateStep(step.id, (s) => ({
                                    ...s,
                                    config: { ...s.config, branchExecuteMode },
                                  }))
                                }
                              />
                              <span className="text-[var(--ink-muted)]">→</span>
                              <button
                                type="button"
                                onClick={() =>
                                  updateStep(step.id, (s) => ({
                                    ...s,
                                    config: {
                                      ...s.config,
                                      branchTestAfter: !s.config.branchTestAfter,
                                    },
                                  }))
                                }
                                className={cn(
                                  "tp-press inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-[5px] px-2 text-[11px] transition-colors",
                                  cfg.branchTestAfter
                                    ? "bg-[var(--ink-primary)] font-medium text-[var(--bg-canvas)]"
                                    : "bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)]",
                                )}
                                style={
                                  cfg.branchTestAfter
                                    ? undefined
                                    : { border: "0.5px solid var(--edge-hairline)" }
                                }
                              >
                                {cfg.branchTestAfter ? <Check size={10} /> : null}
                                <span>后置测试验证</span>
                              </button>
                            </div>
                          </div>
                        ) : null}

                        {/* 6. 🧲 收拢 */}
                        {kind === "converge" ? (
                          <div className="flex w-full flex-col gap-2">
                            <div className="flex flex-wrap items-center gap-2.5">
                              <SegmentedPills
                                options={CONVERGE_MODE_OPTIONS}
                                value={cfg.convergeMode ?? "merge"}
                                onChange={(convergeMode) =>
                                  updateStep(step.id, (s) => ({
                                    ...s,
                                    config: { ...s.config, convergeMode },
                                  }))
                                }
                              />
                              <button
                                type="button"
                                onClick={() =>
                                  updateStep(step.id, (s) => ({
                                    ...s,
                                    config: {
                                      ...s.config,
                                      independentReview: !s.config.independentReview,
                                    },
                                  }))
                                }
                                className={cn(
                                  "tp-press inline-flex h-[24px] cursor-pointer items-center gap-1 rounded-[6px] px-2 text-[11px] transition-colors",
                                  cfg.independentReview
                                    ? "bg-[var(--ink-primary)] font-medium text-[var(--bg-canvas)]"
                                    : "bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)]",
                                )}
                                style={
                                  cfg.independentReview
                                    ? undefined
                                    : { border: "0.5px solid var(--edge-hairline)" }
                                }
                              >
                                {cfg.independentReview ? <Check size={10.5} /> : null}
                                <span>收拢后独立验收</span>
                              </button>
                            </div>
                            {cfg.independentReview ? (
                              <label className="flex items-center gap-1.5 text-[11.5px] text-[var(--ink-secondary)]">
                                <span>验收 Bot</span>
                                <select
                                  value={cfg.reviewerBotId ?? ""}
                                  onChange={(e) => {
                                    const reviewerBotId = e.target.value || null;
                                    updateStep(step.id, (s) => ({
                                      ...s,
                                      config: {
                                        ...s.config,
                                        reviewerBotId,
                                        reviewerBotName: reviewerBotId
                                          ? (botNameById.get(reviewerBotId) ?? null)
                                          : null,
                                      },
                                    }));
                                  }}
                                  className={selectClass}
                                  style={{ border: "0.5px solid var(--edge-hairline)" }}
                                >
                                  <option value="">自动指派独立验收 Bot</option>
                                  {snapshot.bots.map((b) => (
                                    <option key={b.id} value={b.id}>
                                      {b.name}
                                    </option>
                                  ))}
                                </select>
                              </label>
                            ) : null}
                          </div>
                        ) : null}

                        {/* 7. ↩ 返回 */}
                        {kind === "return" ? (
                          <div className="flex flex-wrap items-center gap-2.5 text-[11.5px] text-[var(--ink-secondary)]">
                            <label className="flex items-center gap-1.5">
                              <span>目标</span>
                              <select
                                value={cfg.returnTargetNodeId ?? ""}
                                onChange={(e) =>
                                  updateStep(step.id, (s) => ({
                                    ...s,
                                    config: {
                                      ...s.config,
                                      returnTargetNodeId: e.target.value || null,
                                    },
                                  }))
                                }
                                className={selectClass}
                                style={{ border: "0.5px solid var(--edge-hairline)" }}
                              >
                                {earlierSteps.length === 0 ? (
                                  <option value="">无前置步骤可返回</option>
                                ) : (
                                  earlierSteps.map((prevStep, pIdx) => {
                                    const prevMeta = LEGO_BLOCK_META[inferWorkflowBlockKind(prevStep)];
                                    return (
                                      <option key={prevStep.id} value={prevStep.id}>
                                        {`返回到第 ${pIdx + 1} 步（${prevMeta.title}）`}
                                      </option>
                                    );
                                  })
                                )}
                              </select>
                            </label>

                            <div className="flex items-center gap-1.5">
                              <span>最多次数</span>
                              <SegmentedPills
                                options={RETURN_COUNT_OPTIONS.map((n) => ({
                                  value: String(n),
                                  label: String(n),
                                }))}
                                value={String(cfg.returnMaxCount ?? cfg.maxRounds ?? 3)}
                                onChange={(val) => {
                                  const num = Number(val) || 3;
                                  updateStep(step.id, (s) => ({
                                    ...s,
                                    config: {
                                      ...s.config,
                                      returnMaxCount: num,
                                      maxRounds: num,
                                    },
                                  }));
                                }}
                              />
                            </div>

                            <span
                              className="rounded-full px-2 py-0.5 text-[10.5px] text-[var(--ink-muted)]"
                              style={{ border: "0.5px solid var(--edge-hairline)" }}
                            >
                              触发：测试/验收未通过时
                            </span>
                          </div>
                        ) : null}

                        {/* 8. 📄 归档与通知 */}
                        {kind === "archive" ? (
                          <div className="flex w-full flex-col gap-2">
                            <SegmentedPills
                              options={ARCHIVE_ACTION_OPTIONS}
                              value={cfg.actionKind ?? "post_message"}
                              onChange={(actionKind) =>
                                updateStep(step.id, (s) => ({
                                  ...s,
                                  config: { ...s.config, actionKind },
                                }))
                              }
                            />
                            {cfg.actionKind === "script" ? (
                              <input
                                value={cfg.command ?? ""}
                                onChange={(e) =>
                                  updateStep(step.id, (s) => ({
                                    ...s,
                                    config: { ...s.config, command: e.target.value },
                                  }))
                                }
                                placeholder="输入要执行的归档脚本命令…"
                                className="font-mono-code h-[28px] w-full rounded-[6px] bg-transparent px-2.5 text-[11.5px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
                                style={{ border: "0.5px solid var(--edge-hairline)" }}
                              />
                            ) : null}
                          </div>
                        ) : null}
                      </div>

                      {/* Collapsed-by-default 补充要求（可选） */}
                      <div className="pl-[28px]">
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedInstructionIds((prev) => ({
                              ...prev,
                              [step.id]: !prev[step.id],
                            }))
                          }
                          className="inline-flex cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-[11px] text-[var(--ink-muted)] transition-colors hover:text-[var(--ink-secondary)]"
                        >
                          {instructionOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                          <span>补充要求（可选）</span>
                          {hasInstruction && !instructionOpen ? (
                            <span
                              className="h-1.5 w-1.5 rounded-full"
                              style={{ background: "var(--ink-secondary)" }}
                            />
                          ) : null}
                        </button>
                        {instructionOpen ? (
                          <textarea
                            rows={2}
                            value={cfg.instruction ?? ""}
                            onChange={(e) =>
                              updateStep(step.id, (s) => ({
                                ...s,
                                config: { ...s.config, instruction: e.target.value },
                              }))
                            }
                            placeholder="填写这一步的额外约束、验收标准或上下文说明…"
                            className="mt-1.5 block w-full resize-y rounded-[7px] bg-transparent px-2.5 py-1.5 text-[11.5px] leading-[1.45] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
                            style={{ border: "0.5px solid var(--edge-hairline)" }}
                          />
                        ) : null}
                      </div>
                    </div>
                  </div>
                );
              })
            )}

            {/* Connector + Add Step Button & Picker Strip */}
            <div className="flex flex-col items-center pt-1">
              {editor.steps.length > 0 ? (
                <div
                  className="h-4 w-px"
                  style={{ background: "var(--edge-hairline)" }}
                  aria-hidden="true"
                />
              ) : null}

              <button
                type="button"
                onClick={() => setAddMenuOpen((v) => !v)}
                className="tp-press inline-flex h-[32px] cursor-pointer items-center gap-1.5 rounded-full bg-transparent px-4 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                style={{ border: "0.5px solid var(--edge-hairline)" }}
              >
                <Plus size={13} />
                <span>添加步骤</span>
              </button>

              {addMenuOpen ? (
                <div
                  className="mt-2.5 grid w-full grid-cols-2 gap-1.5 rounded-[12px] p-2.5 sm:grid-cols-4"
                  style={{
                    background: "var(--bg-surface)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  {LEGO_BLOCK_LIST.map((block) => (
                    <button
                      key={block.kind}
                      type="button"
                      onClick={() => handleAddBlock(block.kind)}
                      className="tp-press flex cursor-pointer flex-col items-start gap-0.5 rounded-[8px] bg-transparent px-2.5 py-2 text-left transition-colors hover:bg-[var(--bg-subtle)]"
                      style={{ border: "0.5px solid var(--edge-hairline)" }}
                    >
                      <div className="flex items-center gap-1.5">
                        <span className="text-[13px] leading-none">{block.icon}</span>
                        <span className="text-[12px] font-medium text-[var(--ink-primary)]">
                          {block.title}
                        </span>
                      </div>
                      <span className="line-clamp-1 text-[10.5px] text-[var(--ink-muted)]">
                        {block.shortDesc}
                      </span>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function SegmentedPills<T extends string>({
  options,
  value,
  onChange,
}: {
  options: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div
      className="inline-flex items-center gap-0.5 rounded-[7px] p-0.5"
      style={{ border: "0.5px solid var(--edge-hairline)" }}
    >
      {options.map((opt) => {
        const active = value === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            onClick={() => onChange(opt.value)}
            className={cn(
              "tp-press h-[22px] cursor-pointer rounded-[5px] border-0 px-2 text-[11px] outline-none transition-colors",
              active
                ? "bg-[var(--ink-primary)] font-medium text-[var(--bg-canvas)]"
                : "bg-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]",
            )}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
