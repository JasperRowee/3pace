import type {
  Bot,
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
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  Compass,
  FileText,
  FlaskConical,
  GitFork,
  GitMerge,
  Loader2,
  MessageSquare,
  Play,
  Plus,
  RotateCcw,
  Save,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import { type DragEvent, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { desktopApi } from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
import {
  UnifiedWorkflowEditor,
  unifiedDraftToWorkflowNetGraph,
  workflowNetToUnifiedDraft,
  type UnifiedWorkflowDraft,
} from "./UnifiedWorkflowEditor.tsx";

type TriggerKind = NonNullable<WorkflowNetNode["config"]["triggerKind"]>;
type ActionKind = NonNullable<WorkflowNetNode["config"]["actionKind"]>;

interface TriggerDraftState {
  nodeId: string;
  triggerKind: TriggerKind;
  matchFilter: string;
  schedule: string;
}

type DragPayload =
  | { kind: "palette"; blockKind: WorkflowBlockKind }
  | { kind: "node"; stepId: string; fromIndex: number };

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
    title: "归档通知",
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

function BlockIcon({
  kind,
  size = 13,
  className,
}: {
  kind: WorkflowBlockKind;
  size?: number;
  className?: string;
}) {
  const props = { size, strokeWidth: 1.75, className: cn("shrink-0", className) };
  switch (kind) {
    case "interview":
      return <MessageSquare {...props} />;
    case "design":
      return <Compass {...props} />;
    case "execute":
      return <Zap {...props} />;
    case "test":
      return <FlaskConical {...props} />;
    case "dispatch":
      return <GitFork {...props} />;
    case "converge":
      return <GitMerge {...props} />;
    case "return":
      return <RotateCcw {...props} />;
    case "archive":
      return <FileText {...props} />;
  }
}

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
  { value: "tdd", label: "TDD" },
  { value: "readonly", label: "只读" },
];

const TEST_METHOD_OPTIONS: ReadonlyArray<{ value: WorkflowTestMethod; label: string }> = [
  { value: "unit_build", label: "单测构建" },
  { value: "browser_check", label: "浏览器自检" },
  { value: "script", label: "自定义脚本" },
];

const DISPATCH_CATEGORY_OPTIONS: ReadonlyArray<{
  value: WorkflowDispatchCategory;
  label: string;
}> = [
  { value: "blind", label: "多路盲选" },
  { value: "parallel", label: "并行拆单" },
  { value: "pool", label: "自领" },
];

const CONVERGE_MODE_OPTIONS: ReadonlyArray<{ value: WorkflowConvergeMode; label: string }> = [
  { value: "blind_judge", label: "盲审选优" },
  { value: "merge", label: "多路合并" },
  { value: "present_all", label: "分别展示" },
];

const ARCHIVE_ACTION_OPTIONS: ReadonlyArray<{ value: ActionKind; label: string }> = [
  { value: "post_message", label: "群里发总结" },
  { value: "append_doc", label: "写文档" },
  { value: "script", label: "跑脚本" },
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

/** Validate whether inserting `kind` at `insertIndex` obeys structural workflow grammar. */
export function validateBlockInsertion(
  steps: readonly WorkflowNetNode[],
  insertIndex: number,
  kind: WorkflowBlockKind,
): { valid: boolean; reason?: string } {
  const idx = Math.max(0, Math.min(insertIndex, steps.length));

  // No step may ever be inserted after an archive block
  for (let i = 0; i < idx; i += 1) {
    if (inferWorkflowBlockKind(steps[i]!) === "archive") {
      return { valid: false, reason: "归档通知之后不能再插入步骤" };
    }
  }

  if (kind === "archive") {
    if (idx < steps.length) {
      return { valid: false, reason: "归档通知只能放在流程末尾" };
    }
    if (steps.some((s) => inferWorkflowBlockKind(s) === "archive")) {
      return { valid: false, reason: "流程末尾已有归档通知" };
    }
    return { valid: true };
  }

  if (kind === "converge") {
    let openDispatches = 0;
    for (let i = 0; i < idx; i += 1) {
      const k = inferWorkflowBlockKind(steps[i]!);
      if (k === "dispatch") openDispatches += 1;
      else if (k === "converge" && openDispatches > 0) openDispatches -= 1;
    }
    if (openDispatches <= 0) {
      return { valid: false, reason: "需放在「派单分叉」之后" };
    }
    return { valid: true };
  }

  if (kind === "return") {
    if (idx === 0) {
      return { valid: false, reason: "不能作为第一步" };
    }
    if (idx > 0 && inferWorkflowBlockKind(steps[idx - 1]!) === "return") {
      return { valid: false, reason: "不能连续放置返回" };
    }
    if (idx < steps.length && inferWorkflowBlockKind(steps[idx]!) === "return") {
      return { valid: false, reason: "不能连续放置返回" };
    }
    return { valid: true };
  }

  if (kind === "interview") {
    for (let i = 0; i < idx; i += 1) {
      const k = inferWorkflowBlockKind(steps[i]!);
      if (k === "execute" || k === "dispatch" || k === "archive") {
        return { valid: false, reason: "采访对齐应放在执行之前" };
      }
    }
    return { valid: true };
  }

  return { valid: true };
}

function validateWholeFlowOrder(
  steps: readonly WorkflowNetNode[],
): { valid: boolean; reason?: string } {
  let openDispatches = 0;
  let seenExecutionStage = false;
  for (let i = 0; i < steps.length; i += 1) {
    const k = inferWorkflowBlockKind(steps[i]!);
    if (k === "archive" && i < steps.length - 1) {
      return { valid: false, reason: "归档通知只能放在流程末尾" };
    }
    if (k === "return") {
      if (i === 0) return { valid: false, reason: "不能作为第一步" };
      if (inferWorkflowBlockKind(steps[i - 1]!) === "return") {
        return { valid: false, reason: "不能连续放置返回" };
      }
    }
    if (k === "interview" && seenExecutionStage) {
      return { valid: false, reason: "采访对齐应放在执行之前" };
    }
    if (k === "converge") {
      if (openDispatches <= 0) {
        return { valid: false, reason: "需放在「派单分叉」之后" };
      }
      openDispatches -= 1;
    }
    if (k === "dispatch") {
      openDispatches += 1;
      seenExecutionStage = true;
    } else if (k === "execute" || k === "archive") {
      seenExecutionStage = true;
    }
  }
  return { valid: true };
}

function validateStepReorder(
  steps: readonly WorkflowNetNode[],
  fromIndex: number,
  slotIndex: number,
): { valid: boolean; reason?: string; isNoOp?: boolean } {
  if (fromIndex < 0 || fromIndex >= steps.length) {
    return { valid: false, reason: "无效步骤" };
  }
  if (slotIndex === fromIndex || slotIndex === fromIndex + 1) {
    return { valid: false, isNoOp: true };
  }
  const moved = steps[fromIndex]!;
  const movedKind = inferWorkflowBlockKind(moved);
  const remaining = steps.filter((_, i) => i !== fromIndex);
  const targetIdx = Math.max(
    0,
    Math.min(fromIndex < slotIndex ? slotIndex - 1 : slotIndex, remaining.length),
  );
  const insertCheck = validateBlockInsertion(remaining, targetIdx, movedKind);
  if (!insertCheck.valid) return insertCheck;
  const simulated = [...remaining];
  simulated.splice(targetIdx, 0, moved);
  return validateWholeFlowOrder(simulated);
}

/** Build a compact one-line step preview */
export function formatWorkflowStepsPreview(net: WorkflowNetDefinition): string {
  const ordered = orderNonTriggerNodes(net.nodes, net.edges);
  const labels: string[] = [];
  for (const node of ordered) {
    if (node.type === "gate") continue;
    const kind = inferWorkflowBlockKind(node);
    const meta = LEGO_BLOCK_META[kind];
    labels.push(meta.title);
  }
  if (labels.length === 0) return net.description?.trim() || "空工作流";
  return labels.join(" → ");
}

function formatNodeSubtitle(
  step: WorkflowNetNode,
  allSteps: readonly WorkflowNetNode[],
): string {
  const kind = inferWorkflowBlockKind(step);
  const cfg = step.config ?? {};
  const effortLabel = cfg.effort === "low" ? "低" : cfg.effort === "high" ? "高" : "中";

  switch (kind) {
    case "interview":
      return cfg.botName || "自动 Bot";
    case "design":
      return cfg.botName ? `${cfg.botName} · ${effortLabel}` : `思考 · ${effortLabel}`;
    case "execute": {
      const modeLabel =
        cfg.executeMode === "tdd"
          ? "TDD"
          : cfg.executeMode === "readonly"
            ? "只读"
            : "直出编辑";
      return `${modeLabel} · ${effortLabel}`;
    }
    case "test":
      return cfg.testMethod === "browser_check"
        ? "浏览器自检"
        : cfg.testMethod === "script"
          ? "自定义脚本"
          : "单测构建";
    case "dispatch": {
      const catLabel =
        cfg.dispatchCategory === "blind"
          ? "多路盲选"
          : cfg.dispatchCategory === "pool"
            ? "自领"
            : "并行拆单";
      const count = cfg.branches?.length ?? 2;
      return `${catLabel} · ${count}路`;
    }
    case "converge": {
      const modeLabel =
        cfg.convergeMode === "blind_judge"
          ? "盲审选优"
          : cfg.convergeMode === "present_all"
            ? "分别展示"
            : "多路合并";
      return cfg.independentReview ? `${modeLabel} · 验收` : modeLabel;
    }
    case "return": {
      const targetIdx = allSteps.findIndex((s) => s.id === cfg.returnTargetNodeId);
      const count = cfg.returnMaxCount ?? cfg.maxRounds ?? 3;
      if (targetIdx >= 0) {
        return `返回第${targetIdx + 1}步 · ${count}次`;
      }
      return `最多 ${count}次`;
    }
    case "archive":
      return cfg.actionKind === "append_doc"
        ? "写入文档"
        : cfg.actionKind === "script"
          ? "执行脚本"
          : "群里发总结";
  }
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
  buildSteps: () => WorkflowNetNode[];
}

const QUICK_START_TEMPLATES: readonly QuickStartTemplate[] = [
  {
    key: "blind-2way-design-direct",
    name: "两路盲选设计直出",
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
        ? rawBranches.slice(0, 4).map((b, idx) => ({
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
  ephemeralMode = false,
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
      name: ephemeralMode
        ? "临时工作流"
        : defaultKind === "standing"
          ? "新常驻工作流"
          : "新工作流",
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
      return { label: "运行中", color: "var(--ink-primary)" };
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
  ephemeralMode?: boolean;
  initialDraft?: UnifiedWorkflowDraft | null;
  roomBots?: Bot[];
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
  ephemeralMode = false,
  initialDraft = null,
  roomBots,
  threadId,
  projectId,
  onClose,
  onSaved,
  onRunStarted,
}: WorkflowNetEditorModalProps) {
  const { snapshot, refreshSnapshot } = useAppState();
  const [editor, setEditor] = useState(() =>
    parseNetToEditorState(net, defaultKind, threadId, projectId, ephemeralMode),
  );
  const [simpleDraft, setSimpleDraft] = useState<UnifiedWorkflowDraft>(() =>
    initialDraft ?? workflowNetToUnifiedDraft(net),
  );
  const [showAdvancedGraph, setShowAdvancedGraph] = useState<boolean>(
    () => (net?.kind ?? defaultKind) === "standing",
  );
  const [selectedStepId, setSelectedStepId] = useState<string | null>(null);
  const [focusedBranchId, setFocusedBranchId] = useState<string | null>(null);
  const [slotMenuIndex, setSlotMenuIndex] = useState<number | null>(null);
  const [dragPayload, setDragPayload] = useState<DragPayload | null>(null);
  const [activeDropSlot, setActiveDropSlot] = useState<number | null>(null);
  const [hoveredIllegalSlot, setHoveredIllegalSlot] = useState<number | null>(null);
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
    const nextEditor = parseNetToEditorState(net, defaultKind, threadId, projectId, ephemeralMode);
    setEditor(nextEditor);
    setSimpleDraft(initialDraft ?? workflowNetToUnifiedDraft(net));
    setShowAdvancedGraph((net?.kind ?? defaultKind) === "standing");
    setSelectedStepId(null);
    setFocusedBranchId(null);
    setSlotMenuIndex(null);
    setDragPayload(null);
    setActiveDropSlot(null);
    setHoveredIllegalSlot(null);
    setAppliedQuickTemplateKey(null);
    setExpandedInstructionIds({});
    setFeedback(null);
    setLocalRun(activeRun ?? null);
  }, [open, net, defaultKind, threadId, projectId, activeRun, ephemeralMode, initialDraft]);

  const isStandingNet = editor.kind === "standing";
  const isSimpleView = !isStandingNet || !showAdvancedGraph;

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
        if (slotMenuIndex !== null) {
          setSlotMenuIndex(null);
        } else if (selectedStepId !== null) {
          setSelectedStepId(null);
          setFocusedBranchId(null);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose, slotMenuIndex, selectedStepId]);

  const botNameById = useMemo(() => {
    const m = new Map<string, string>();
    for (const b of snapshot.bots) m.set(b.id, b.name);
    return m;
  }, [snapshot.bots]);

  const selectedIndex = useMemo(
    () => (selectedStepId ? editor.steps.findIndex((s) => s.id === selectedStepId) : -1),
    [editor.steps, selectedStepId],
  );
  const selectedStep = selectedIndex >= 0 ? editor.steps[selectedIndex]! : null;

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
        trimmedName === "临时工作流" ||
        QUICK_START_TEMPLATE_NAMES.has(trimmedName);
      return {
        ...prev,
        name: shouldReplaceName ? tpl.name : prev.name,
        steps: nextSteps,
      };
    });
    setAppliedQuickTemplateKey(tpl.key);
    setSelectedStepId(null);
    setFocusedBranchId(null);
    setSlotMenuIndex(null);
    setExpandedInstructionIds({});
    setFeedback(null);
  };

  const handleInsertBlockAt = (kind: WorkflowBlockKind, slotIndex: number) => {
    const clamped = Math.max(0, Math.min(slotIndex, editor.steps.length));
    const check = validateBlockInsertion(editor.steps, clamped, kind);
    if (!check.valid) {
      setFeedback({ kind: "error", text: check.reason ?? "当前位置不能插入此积木" });
      return;
    }
    const nextStep = createLegoStepNode(kind, editor.steps.slice(0, clamped));
    setEditor((prev) => {
      const safeIdx = Math.max(0, Math.min(clamped, prev.steps.length));
      const nextSteps = [...prev.steps];
      nextSteps.splice(safeIdx, 0, nextStep);
      return { ...prev, steps: nextSteps };
    });
    setFeedback(null);
    setSlotMenuIndex(null);
    setSelectedStepId(nextStep.id);
    setFocusedBranchId(null);
  };

  const handleReorderToSlot = (fromIndex: number, slotIndex: number) => {
    const check = validateStepReorder(editor.steps, fromIndex, slotIndex);
    if (!check.valid) {
      if (!check.isNoOp && check.reason) {
        setFeedback({ kind: "error", text: check.reason });
      }
      return;
    }
    setEditor((prev) => {
      if (fromIndex < 0 || fromIndex >= prev.steps.length) return prev;
      const targetIndex = fromIndex < slotIndex ? slotIndex - 1 : slotIndex;
      const clamped = Math.max(0, Math.min(targetIndex, prev.steps.length - 1));
      if (clamped === fromIndex) return prev;
      const nextSteps = [...prev.steps];
      const [moved] = nextSteps.splice(fromIndex, 1);
      nextSteps.splice(clamped, 0, moved!);
      return { ...prev, steps: nextSteps };
    });
    setFeedback(null);
  };

  const handleAddDispatchBranch = (stepId: string) => {
    let addedBranchId: string | null = null;
    updateStep(stepId, (s) => {
      const current = s.config.branches ?? [];
      if (current.length >= 4) return s;
      const nextId = uid("br");
      addedBranchId = nextId;
      return {
        ...s,
        config: {
          ...s.config,
          branches: [
            ...current,
            {
              id: nextId,
              label: `分支 ${current.length + 1}`,
              botId: null,
              botName: null,
              access: "write",
            },
          ],
        },
      };
    });
    setSelectedStepId(stepId);
    if (addedBranchId) setFocusedBranchId(addedBranchId);
  };

  const handleDeleteStep = (stepId: string) => {
    setEditor((prev) => ({
      ...prev,
      steps: prev.steps.filter((s) => s.id !== stepId),
    }));
    if (selectedStepId === stepId) {
      setSelectedStepId(null);
      setFocusedBranchId(null);
    }
  };

  const getSlotDragValidation = (
    slotIndex: number,
  ): { valid: boolean; reason?: string; isNoOp?: boolean } => {
    if (!dragPayload) return { valid: true };
    if (dragPayload.kind === "palette") {
      return validateBlockInsertion(editor.steps, slotIndex, dragPayload.blockKind);
    }
    return validateStepReorder(editor.steps, dragPayload.fromIndex, slotIndex);
  };

  const handleDropOnSlot = (e: DragEvent, slotIndex: number) => {
    e.preventDefault();
    e.stopPropagation();
    const payload = dragPayload;
    setDragPayload(null);
    setActiveDropSlot(null);
    setHoveredIllegalSlot(null);

    if (payload) {
      if (payload.kind === "palette") {
        handleInsertBlockAt(payload.blockKind, slotIndex);
      } else {
        handleReorderToSlot(payload.fromIndex, slotIndex);
      }
      return;
    }

    const blockKind = e.dataTransfer.getData("application/x-3pace-block") as WorkflowBlockKind;
    if (blockKind && LEGO_BLOCK_META[blockKind]) {
      handleInsertBlockAt(blockKind, slotIndex);
      return;
    }
    const draggedStepId = e.dataTransfer.getData("application/x-3pace-node");
    if (draggedStepId) {
      const fromIdx = editor.steps.findIndex((s) => s.id === draggedStepId);
      if (fromIdx >= 0) {
        handleReorderToSlot(fromIdx, slotIndex);
      }
    }
  };

  const buildCurrentPayload = () => {
    if (isSimpleView) {
      const existingTrigger = net?.nodes.find((n) => n.type === "trigger") ?? null;
      const { nodes, edges } = unifiedDraftToWorkflowNetGraph(simpleDraft, existingTrigger);
      return {
        name: simpleDraft.title.trim() || editor.name.trim() || "新工作流",
        description: editor.description,
        kind: editor.kind,
        enabled: editor.enabled,
        threadId: editor.threadId,
        projectId: editor.projectId,
        nodes,
        edges,
      };
    }
    return serializeEditorStateToPayload(editor);
  };

  const handleRunOnceEphemeral = () => {
    const hasSteps = isSimpleView ? simpleDraft.branches.length > 0 : editor.steps.length > 0;
    if (!hasSteps) {
      setFeedback({ kind: "error", text: "请至少添加一个支线或步骤" });
      return;
    }
    const payload = buildCurrentPayload();
    const nodes = payload.nodes ?? [];
    const edges = payload.edges ?? [];
    const netName = (payload.name || simpleDraft.title || editor.name || "临时工作流").trim();
    window.dispatchEvent(
      new CustomEvent("3pace:attach-workflow", {
        detail: {
          threadId,
          ephemeral: true,
          netName,
          nodes,
          edges,
        },
      }),
    );
    onClose();
  };

  const persistDraft = async (): Promise<WorkflowNetDefinition | null> => {
    const payload = buildCurrentPayload();
    const res = editor.id
      ? await desktopApi.updateWorkflowNet(editor.id, payload)
      : await desktopApi.createWorkflowNet(payload);

    if (!res.ok || !res.net) {
      setFeedback({ kind: "error", text: res.error ?? "保存失败" });
      return null;
    }
    setEditor(parseNetToEditorState(res.net, res.net.kind, threadId, projectId));
    setSimpleDraft(workflowNetToUnifiedDraft(res.net));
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

  const isDragging = dragPayload !== null;
  const selectClass =
    "h-[28px] w-full cursor-pointer rounded-[7px] bg-transparent px-2 text-[11.5px] text-[var(--ink-primary)] outline-none transition-colors hover:bg-[var(--bg-subtle)]";

  const renderSlotConnector = (slotIndex: number, isTrailing: boolean, isLeading = false) => {
    const dragCheck = getSlotDragValidation(slotIndex);
    const isDropLegal = !isDragging || dragCheck.valid;
    const isDropOver = activeDropSlot === slotIndex && isDropLegal;
    const isIllegalHover = isDragging && !dragCheck.valid && !dragCheck.isNoOp && hoveredIllegalSlot === slotIndex;
    const isMenuOpen = slotMenuIndex === slotIndex;

    if (isLeading && !isDragging && !isMenuOpen) {
      return null;
    }

    return (
      <div
        key={`slot-${slotIndex}`}
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (isDragging && !dragCheck.valid) {
            e.dataTransfer.dropEffect = "none";
            if (activeDropSlot === slotIndex) setActiveDropSlot(null);
            if (!dragCheck.isNoOp && hoveredIllegalSlot !== slotIndex) {
              setHoveredIllegalSlot(slotIndex);
            }
            return;
          }
          e.dataTransfer.dropEffect = dragPayload?.kind === "node" ? "move" : "copy";
          if (hoveredIllegalSlot === slotIndex) setHoveredIllegalSlot(null);
          if (activeDropSlot !== slotIndex) setActiveDropSlot(slotIndex);
        }}
        onDragLeave={() => {
          if (activeDropSlot === slotIndex) setActiveDropSlot(null);
          if (hoveredIllegalSlot === slotIndex) setHoveredIllegalSlot(null);
        }}
        onDrop={(e) => {
          if (isDragging && !dragCheck.valid) {
            e.preventDefault();
            e.stopPropagation();
            setDragPayload(null);
            setActiveDropSlot(null);
            setHoveredIllegalSlot(null);
            if (!dragCheck.isNoOp && dragCheck.reason) {
              setFeedback({ kind: "error", text: dragCheck.reason });
            }
            return;
          }
          handleDropOnSlot(e, slotIndex);
        }}
        onClick={(e) => e.stopPropagation()}
        title={isDragging && !dragCheck.valid && dragCheck.reason ? dragCheck.reason : undefined}
        className={cn(
          "group/slot relative flex shrink-0 items-center justify-center transition-all duration-150",
          isDropOver
            ? "mx-1.5 h-[68px] w-[58px]"
            : isDragging
              ? "mx-1 h-[68px] w-[38px]"
              : isTrailing
                ? "h-[68px] w-[46px]"
                : "h-[68px] w-[40px]",
        )}
      >
        {isDropOver ? (
          <div
            className="flex h-full w-full items-center justify-center rounded-[10px] transition-all"
            style={{
              border: "1.5px dashed var(--ink-primary)",
              background: "color-mix(in srgb, var(--ink-primary) 7%, transparent)",
            }}
          >
            <Plus size={14} className="text-[var(--ink-primary)]" />
          </div>
        ) : isDragging ? (
          <div
            className={cn(
              "flex h-[50px] w-[28px] items-center justify-center rounded-[8px] transition-all",
              isDropLegal ? "opacity-100" : "cursor-not-allowed opacity-30",
            )}
            style={
              isDropLegal
                ? {
                    border: "1px dashed color-mix(in srgb, var(--ink-primary) 45%, var(--edge-hairline))",
                    background: "color-mix(in srgb, var(--ink-primary) 4%, transparent)",
                  }
                : {
                    border: "0.5px dashed var(--edge-hairline)",
                    background: "transparent",
                  }
            }
          >
            {isDropLegal ? (
              <Plus size={11} className="text-[var(--ink-secondary)]" />
            ) : (
              <X size={10} className="text-[var(--ink-muted)]" />
            )}
          </div>
        ) : (
          <>
            {/* Hairline trunk + arrow connector */}
            <div className="pointer-events-none flex w-full items-center justify-center text-[var(--ink-muted)] opacity-65">
              <span
                className="h-[1px] flex-1"
                style={{ background: "var(--edge-strong)" }}
              />
              <ArrowRight size={12} strokeWidth={1.7} className="-ml-1 shrink-0" />
            </div>
            {/* Hover / trailing + button */}
            <button
              type="button"
              onClick={() => setSlotMenuIndex((prev) => (prev === slotIndex ? null : slotIndex))}
              title="在此插入积木"
              aria-label="在此插入积木"
              className={cn(
                "tp-press absolute flex h-[20px] w-[20px] cursor-pointer items-center justify-center rounded-full transition-all",
                isMenuOpen
                  ? "scale-100 bg-[var(--ink-primary)] text-[var(--bg-canvas)] opacity-100"
                  : isTrailing
                    ? "bg-[var(--bg-surface)] text-[var(--ink-tertiary)] opacity-90 hover:scale-105 hover:text-[var(--ink-primary)]"
                    : "bg-[var(--bg-surface)] text-[var(--ink-secondary)] opacity-0 hover:scale-105 hover:text-[var(--ink-primary)] group-hover/slot:opacity-100",
              )}
              style={
                isMenuOpen
                  ? undefined
                  : {
                      border: "0.5px solid var(--edge-hairline)",
                    }
              }
            >
              <Plus size={11} strokeWidth={2.2} />
            </button>
          </>
        )}

        {/* Subtle illegal drop reason hint on hover during drag */}
        {isIllegalHover && dragCheck.reason ? (
          <div
            className="pointer-events-none absolute left-1/2 top-[calc(100%+4px)] z-30 -translate-x-1/2 whitespace-nowrap rounded-[6px] px-2 py-0.5 text-[10px] text-[var(--ink-secondary)]"
            style={{
              background: "var(--bg-surface)",
              border: "0.5px solid var(--edge-hairline)",
              boxShadow: "0 4px 12px rgba(0, 0, 0, 0.1)",
            }}
          >
            {dragCheck.reason}
          </div>
        ) : null}

        {/* Compact insert popover with strict legality checks */}
        {isMenuOpen ? (
          <div
            className="absolute left-1/2 top-[calc(50%+16px)] z-30 w-[210px] -translate-x-1/2 rounded-[10px] p-1"
            style={{
              background: "var(--bg-surface)",
              border: "0.5px solid var(--edge-hairline)",
              boxShadow: "0 12px 32px rgba(0, 0, 0, 0.16)",
            }}
          >
            {LEGO_BLOCK_LIST.map((block) => {
              const check = validateBlockInsertion(editor.steps, slotIndex, block.kind);
              return (
                <button
                  key={block.kind}
                  type="button"
                  disabled={!check.valid}
                  title={check.valid ? block.shortDesc : check.reason}
                  onClick={() => {
                    if (check.valid) handleInsertBlockAt(block.kind, slotIndex);
                  }}
                  className={cn(
                    "flex h-[28px] w-full items-center justify-between gap-2 rounded-[6px] border-0 bg-transparent px-2 text-left text-[11.5px] transition-colors",
                    check.valid
                      ? "cursor-pointer text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)]"
                      : "cursor-not-allowed text-[var(--ink-muted)] opacity-45",
                  )}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <BlockIcon
                      kind={block.kind}
                      size={12.5}
                      className={check.valid ? "text-[var(--ink-secondary)]" : "text-[var(--ink-muted)]"}
                    />
                    <span className="truncate font-medium">{block.title}</span>
                  </span>
                  {!check.valid && check.reason ? (
                    <span className="max-w-[92px] shrink-0 truncate text-[9.5px] text-[var(--ink-muted)]">
                      {check.reason}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        ) : null}
      </div>
    );
  };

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
        className={cn(
          "flex flex-col overflow-hidden rounded-[14px]",
          isSimpleView
            ? "max-h-[86vh] w-[min(92vw,680px)]"
            : "h-[min(86vh,720px)] w-[min(94vw,1060px)]",
        )}
        style={{
          background: isSimpleView ? "var(--bg-elevated)" : "var(--bg-canvas)",
          border: "0.5px solid var(--edge-hairline)",
          boxShadow: "0 24px 64px rgba(0, 0, 0, 0.18)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Bar */}
        <div
          className="flex h-[50px] shrink-0 items-center justify-between gap-2.5 px-4"
          style={{
            background: isSimpleView ? "var(--bg-elevated)" : "var(--bg-surface)",
            borderBottom: "0.5px solid var(--edge-hairline)",
          }}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <input
              value={isSimpleView ? simpleDraft.title : editor.name}
              onChange={(e) => {
                const nextTitle = e.target.value;
                setSimpleDraft((prev) => ({ ...prev, title: nextTitle }));
                setEditor((prev) => ({ ...prev, name: nextTitle }));
              }}
              placeholder="输入工作流名称…"
              className="h-[30px] w-[200px] min-w-[120px] max-w-[280px] flex-1 rounded-[7px] bg-transparent px-2 text-[13.5px] font-medium text-[var(--ink-primary)] outline-none transition-colors hover:bg-[var(--bg-hover)] focus:bg-[var(--bg-elevated)]"
              style={{ border: "0.5px solid var(--edge-hairline)" }}
            />

            {/* Optional collapsible 高级图谱 toggle ONLY for legacy standing automation nets */}
            {isStandingNet ? (
              <>
                <button
                  type="button"
                  onClick={() => setShowAdvancedGraph((v) => !v)}
                  className="tp-press inline-flex h-[26px] shrink-0 cursor-pointer items-center gap-1 rounded-[6px] bg-transparent px-2 text-[11.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                  style={{ border: "0.5px solid var(--edge-hairline)" }}
                >
                  <span>{showAdvancedGraph ? "极简编辑" : "高级图谱"}</span>
                </button>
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
              </>
            ) : null}

            {feedback ? (
              <span
                className="truncate text-[11px]"
                style={{
                  color:
                    feedback.kind === "ok"
                      ? "var(--ink-secondary)"
                      : "var(--status-danger, #ef4444)",
                }}
              >
                {feedback.text}
              </span>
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

            {!ephemeralMode ? (
              <button
                type="button"
                disabled={
                  saving ||
                  running ||
                  (isSimpleView ? simpleDraft.branches.length === 0 : editor.steps.length === 0)
                }
                onClick={handleRunOnceEphemeral}
                title="不保存到预设，直接挂载到当前会话输入框执行一次"
                className="tp-press inline-flex h-[28px] cursor-pointer items-center gap-1 rounded-[7px] bg-transparent px-2.5 text-[12px] font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)] disabled:opacity-45"
                style={{ border: "0.5px solid var(--edge-hairline)" }}
              >
                <Zap size={11.5} />
                <span>仅本次运行</span>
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
              className={cn(
                "tp-press inline-flex h-[28px] cursor-pointer items-center gap-1 rounded-[7px] px-2.5 text-[12px] font-medium disabled:opacity-45",
                ephemeralMode
                  ? "bg-transparent text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)]"
                  : "border-0 bg-[var(--ink-primary)] text-[var(--bg-canvas)]",
              )}
              style={ephemeralMode ? { border: "0.5px solid var(--edge-hairline)" } : undefined}
            >
              {running ? <Loader2 size={12} className="animate-spin" /> : <Play size={11.5} />}
              <span>保存并运行</span>
            </button>

            {ephemeralMode ? (
              <button
                type="button"
                disabled={
                  saving ||
                  running ||
                  (isSimpleView ? simpleDraft.branches.length === 0 : editor.steps.length === 0)
                }
                onClick={handleRunOnceEphemeral}
                title="不保存到预设，直接挂载到当前会话输入框执行一次"
                className="tp-press inline-flex h-[28px] cursor-pointer items-center gap-1 rounded-[7px] border-0 bg-[var(--ink-primary)] px-2.5 text-[12px] font-medium text-[var(--bg-canvas)] disabled:opacity-45"
              >
                <Zap size={11.5} />
                <span>仅本次运行</span>
              </button>
            ) : null}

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

        {/* Standing Trigger Selector Row (only when 常驻 & 高级图谱) */}
        {isStandingNet && showAdvancedGraph ? (
          <div
            className="flex shrink-0 flex-wrap items-center gap-2 px-4 py-2"
            style={{
              background: "var(--bg-surface)",
              borderBottom: "0.5px solid var(--edge-hairline)",
            }}
          >
            <span className="text-[11px] font-medium text-[var(--ink-tertiary)]">触发方式</span>
            <SegmentedPills
              options={TRIGGER_KIND_OPTIONS}
              value={editor.trigger.triggerKind}
              onChange={(triggerKind) =>
                setEditor((prev) => ({
                  ...prev,
                  trigger: { ...prev.trigger, triggerKind },
                }))
              }
            />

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
                          : "var(--ink-primary)",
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

        {/* Workspace Body: Minimalist Unified Editor (default for run) OR Legacy Graph Canvas */}
        {isSimpleView ? (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <UnifiedWorkflowEditor
              value={simpleDraft}
              onChange={(next) => {
                setSimpleDraft(next);
                setEditor((prev) => ({ ...prev, name: next.title }));
              }}
              showTitleInput={false}
              roomBots={roomBots}
            />
          </div>
        ) : (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* Left/Center Column: Quick-start strip + Airy Flow Canvas + Bottom Palette */}
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
            {/* 1-line Quick-Start Chip Bar for fresh/new workflows */}
            {!editor.id ? (
              <div
                className="flex shrink-0 items-center gap-2 px-4 py-2"
                style={{
                  background: "var(--bg-surface)",
                  borderBottom: "0.5px solid var(--edge-hairline)",
                }}
              >
                <span className="shrink-0 text-[11px] text-[var(--ink-muted)]">快捷起步</span>
                <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                  {QUICK_START_TEMPLATES.map((tpl) => {
                    const active = appliedQuickTemplateKey === tpl.key;
                    return (
                      <button
                        key={tpl.key}
                        type="button"
                        onClick={() => handleApplyQuickTemplate(tpl)}
                        className={cn(
                          "tp-press inline-flex h-[24px] shrink-0 cursor-pointer items-center gap-1 rounded-full px-2.5 text-[11px] transition-colors",
                          active
                            ? "bg-[var(--ink-primary)] font-medium text-[var(--bg-canvas)]"
                            : "bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]",
                        )}
                        style={active ? undefined : { border: "0.5px solid var(--edge-hairline)" }}
                      >
                        {active ? <Check size={10} strokeWidth={2.4} /> : null}
                        <span>{tpl.name}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {/* Main Airy Horizontal Structural Flowchart Canvas (ZERO wrapping / ZERO overlap) */}
            <div
              className="relative flex-1 overflow-x-auto overflow-y-auto px-10 py-14"
              style={{ background: "var(--bg-canvas)" }}
              onClick={() => {
                setSelectedStepId(null);
                setFocusedBranchId(null);
                setSlotMenuIndex(null);
              }}
              onDragOver={(e) => {
                e.preventDefault();
              }}
              onDrop={(e) => {
                if (editor.steps.length === 0) {
                  handleDropOnSlot(e, 0);
                } else {
                  const endCheck = getSlotDragValidation(editor.steps.length);
                  if (endCheck.valid) {
                    handleDropOnSlot(e, editor.steps.length);
                  } else {
                    e.preventDefault();
                    setDragPayload(null);
                    setActiveDropSlot(null);
                    setHoveredIllegalSlot(null);
                    if (!endCheck.isNoOp && endCheck.reason) {
                      setFeedback({ kind: "error", text: endCheck.reason });
                    }
                  }
                }
              }}
            >
              <div className="mx-auto flex min-h-full min-w-max flex-col items-center justify-center">
                {editor.steps.length === 0 ? (
                  <div
                    className="flex w-[360px] flex-col items-center justify-center gap-2 rounded-[12px] px-6 py-12 text-center transition-colors"
                    style={{
                      border: isDragging
                        ? "1px dashed var(--ink-primary)"
                        : "0.5px dashed var(--edge-hairline)",
                      background: isDragging
                        ? "color-mix(in srgb, var(--ink-primary) 4%, transparent)"
                        : "transparent",
                    }}
                  >
                    <span className="text-[12.5px] font-medium text-[var(--ink-secondary)]">
                      画布为空
                    </span>
                    <span className="text-[11.5px] text-[var(--ink-muted)]">
                      从下方拖拽或点击积木添加到流程
                    </span>
                  </div>
                ) : (
                  <div className="flex flex-nowrap items-center">
                    {renderSlotConnector(0, false, true)}

                    {editor.steps.map((step, idx) => {
                      const kind = inferWorkflowBlockKind(step);
                      const meta = LEGO_BLOCK_META[kind];
                      const cfg = step.config ?? {};
                      const requireApproval = Boolean(cfg.requireApproval);
                      const isSelected = selectedStepId === step.id;
                      const isBeingDragged =
                        dragPayload?.kind === "node" && dragPayload.stepId === step.id;
                      const subtitle = formatNodeSubtitle(step, editor.steps);
                      const nodeRun = effectiveRun?.nodeStates?.[step.id];
                      const nodeRunMeta = runStateLabel(nodeRun?.status);

                      if (kind === "dispatch") {
                        const branches =
                          cfg.branches && cfg.branches.length >= 2
                            ? cfg.branches
                            : [
                                { id: `${step.id}-b1`, label: "分支 1", botId: null, botName: null },
                                { id: `${step.id}-b2`, label: "分支 2", botId: null, botName: null },
                              ];
                        const catTitle =
                          cfg.dispatchCategory === "blind"
                            ? "多路盲选"
                            : cfg.dispatchCategory === "pool"
                              ? "自领任务"
                              : "并行拆单";
                        const effortLabel =
                          cfg.effort === "low" ? "低" : cfg.effort === "high" ? "高" : "中";
                        const branchExecLabel =
                          cfg.branchExecuteMode === "tdd"
                            ? "TDD"
                            : cfg.branchExecuteMode === "readonly"
                              ? "只读调研"
                              : "直出编辑";
                        const innerPipeline: string[] = [
                          ...(cfg.branchDesignFirst ? ["方案设计"] : []),
                          branchExecLabel,
                          ...(cfg.branchTestAfter !== false ? ["测试"] : []),
                        ];

                        const ROW_H = 56;
                        const ROW_GAP = 10;
                        const SVG_W = 36;
                        const stackH =
                          branches.length * ROW_H + Math.max(0, branches.length - 1) * ROW_GAP;
                        const midY = stackH / 2;
                        const midX = SVG_W / 2;
                        const strokeColor = isSelected
                          ? "var(--ink-primary)"
                          : "var(--edge-strong)";

                        const buildForkPath = (targetY: number) => {
                          if (Math.abs(targetY - midY) < 1) {
                            return `M 0 ${midY} L ${SVG_W} ${targetY}`;
                          }
                          const sign = targetY > midY ? 1 : -1;
                          const r = Math.min(7, Math.abs(targetY - midY) / 2);
                          return `M 0 ${midY} L ${midX - r} ${midY} Q ${midX} ${midY} ${midX} ${midY + sign * r} L ${midX} ${targetY - sign * r} Q ${midX} ${targetY} ${midX + r} ${targetY} L ${SVG_W} ${targetY}`;
                        };

                        const buildJoinPath = (sourceY: number) => {
                          if (Math.abs(sourceY - midY) < 1) {
                            return `M 0 ${sourceY} L ${SVG_W} ${midY}`;
                          }
                          const sign = midY > sourceY ? 1 : -1;
                          const r = Math.min(7, Math.abs(midY - sourceY) / 2);
                          return `M 0 ${sourceY} L ${midX - r} ${sourceY} Q ${midX} ${sourceY} ${midX} ${sourceY + sign * r} L ${midX} ${midY - sign * r} Q ${midX} ${midY} ${midX + r} ${midY} L ${SVG_W} ${midY}`;
                        };

                        return (
                          <div key={step.id} className="flex shrink-0 flex-nowrap items-center">
                            <div
                              className={cn(
                                "relative flex shrink-0 flex-nowrap items-center transition-opacity",
                                isBeingDragged && "opacity-40",
                              )}
                            >
                              {/* Left Fork Header Node */}
                              <div
                                role="button"
                                tabIndex={0}
                                draggable
                                onDragStart={(e) => {
                                  e.dataTransfer.effectAllowed = "move";
                                  e.dataTransfer.setData("application/x-3pace-node", step.id);
                                  setDragPayload({ kind: "node", stepId: step.id, fromIndex: idx });
                                  setSlotMenuIndex(null);
                                }}
                                onDragEnd={() => {
                                  setDragPayload(null);
                                  setActiveDropSlot(null);
                                  setHoveredIllegalSlot(null);
                                }}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSelectedStepId(step.id);
                                  setFocusedBranchId(null);
                                  setSlotMenuIndex(null);
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter" || e.key === " ") {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    setSelectedStepId(step.id);
                                    setFocusedBranchId(null);
                                    setSlotMenuIndex(null);
                                  }
                                }}
                                className="relative flex min-h-[68px] w-[142px] shrink-0 cursor-grab flex-col justify-center gap-1.5 rounded-[10px] px-3 py-2.5 text-left transition-all active:cursor-grabbing"
                                style={{
                                  background: "var(--bg-surface)",
                                  border:
                                    isSelected && !focusedBranchId
                                      ? "1.5px solid var(--ink-primary)"
                                      : isSelected
                                        ? "1px solid color-mix(in srgb, var(--ink-primary) 55%, var(--edge-hairline))"
                                        : "0.5px solid var(--edge-hairline)",
                                  boxShadow: isSelected
                                    ? "0 4px 14px rgba(0, 0, 0, 0.08)"
                                    : "0 1px 2px rgba(0, 0, 0, 0.02)",
                                }}
                              >
                                {requireApproval || nodeRunMeta ? (
                                  <div className="absolute right-2 top-1.5 flex items-center gap-1">
                                    {nodeRunMeta ? (
                                      <span
                                        title={nodeRunMeta.label}
                                        className="h-1.5 w-1.5 rounded-full"
                                        style={{ background: nodeRunMeta.color }}
                                      />
                                    ) : null}
                                    {requireApproval ? (
                                      <span
                                        title="需我拍板"
                                        className="text-[11px] leading-none"
                                        aria-label="需我拍板"
                                      >
                                        ✋
                                      </span>
                                    ) : null}
                                  </div>
                                ) : null}

                                <div className="flex items-center gap-1.5 pr-4">
                                  <GitFork
                                    size={13}
                                    strokeWidth={1.85}
                                    className="shrink-0 text-[var(--ink-secondary)]"
                                  />
                                  <span className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                                    {catTitle}
                                  </span>
                                </div>
                                <div className="flex items-center">
                                  <span
                                    className="inline-flex max-w-full truncate rounded-[5px] px-1.5 py-[1px] text-[10.5px] leading-[1.35] text-[var(--ink-muted)]"
                                    style={{ background: "var(--bg-subtle)" }}
                                  >
                                    {`${branches.length} 路并行 · 深度${effortLabel}`}
                                  </span>
                                </div>
                              </div>

                              {/* Left SVG Orthogonal Fork Lines */}
                              <svg
                                width={SVG_W}
                                height={stackH}
                                viewBox={`0 0 ${SVG_W} ${stackH}`}
                                className="shrink-0 overflow-visible"
                                aria-hidden="true"
                              >
                                {branches.map((br, bIdx) => {
                                  const y = bIdx * (ROW_H + ROW_GAP) + ROW_H / 2;
                                  const branchFocused = isSelected && focusedBranchId === br.id;
                                  return (
                                    <path
                                      key={br.id}
                                      d={buildForkPath(y)}
                                      fill="none"
                                      stroke={branchFocused ? "var(--ink-primary)" : strokeColor}
                                      strokeWidth={branchFocused ? 1.6 : 1.15}
                                      strokeLinecap="round"
                                    />
                                  );
                                })}
                              </svg>

                              {/* Middle Stacked Parallel Branch Tracks */}
                              <div
                                className="relative flex shrink-0 flex-col"
                                style={{ gap: ROW_GAP }}
                              >
                                {branches.map((br, bIdx) => {
                                  const branchFocused = isSelected && focusedBranchId === br.id;
                                  const assignedBot =
                                    br.botName ||
                                    (br.botId ? botNameById.get(br.botId) : null) ||
                                    "自动 Bot";
                                  return (
                                    <button
                                      key={br.id}
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setSelectedStepId(step.id);
                                        setFocusedBranchId(br.id);
                                        setSlotMenuIndex(null);
                                      }}
                                      style={{
                                        height: ROW_H,
                                        background: "var(--bg-surface)",
                                        border: branchFocused
                                          ? "1.5px solid var(--ink-primary)"
                                          : isSelected
                                            ? "0.75px solid color-mix(in srgb, var(--ink-primary) 40%, var(--edge-hairline))"
                                            : "0.5px solid var(--edge-hairline)",
                                        boxShadow: branchFocused
                                          ? "0 4px 12px rgba(0, 0, 0, 0.08)"
                                          : "0 1px 2px rgba(0, 0, 0, 0.02)",
                                      }}
                                      className="flex w-[212px] shrink-0 cursor-pointer flex-col justify-center gap-1 rounded-[9px] px-2.5 py-1.5 text-left transition-all hover:bg-[var(--bg-subtle)]/40"
                                    >
                                      <div className="flex w-full items-center justify-between gap-2">
                                        <span className="truncate text-[11.5px] font-medium text-[var(--ink-primary)]">
                                          {br.label || `分支 ${bIdx + 1}`}
                                        </span>
                                        <span
                                          className="max-w-[98px] shrink-0 truncate rounded-full px-1.5 py-[1px] text-[10px] text-[var(--ink-secondary)]"
                                          style={{ background: "var(--bg-subtle)" }}
                                        >
                                          {assignedBot}
                                        </span>
                                      </div>
                                      <div className="flex w-full items-center gap-1 overflow-hidden">
                                        {innerPipeline.map((stage, sIdx) => (
                                          <span
                                            key={`${br.id}-${stage}-${sIdx}`}
                                            className="inline-flex shrink-0 items-center gap-1"
                                          >
                                            {sIdx > 0 ? (
                                              <span className="text-[9.5px] text-[var(--ink-muted)]">
                                                →
                                              </span>
                                            ) : null}
                                            <span
                                              className="rounded-[4px] px-1.5 py-[1px] text-[10px] leading-tight text-[var(--ink-muted)]"
                                              style={{ background: "var(--bg-subtle)" }}
                                            >
                                              {stage}
                                            </span>
                                          </span>
                                        ))}
                                      </div>
                                    </button>
                                  );
                                })}

                                {/* Subtle + 加一路 button below tracks (up to 4 branches) */}
                                {branches.length < 4 ? (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleAddDispatchBranch(step.id);
                                    }}
                                    className="tp-press absolute left-1/2 top-full mt-2 inline-flex h-[22px] -translate-x-1/2 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full bg-[var(--bg-surface)] px-2.5 text-[10.5px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                                    style={{ border: "0.5px dashed var(--edge-strong)" }}
                                  >
                                    <Plus size={10} strokeWidth={2.2} />
                                    <span>加一路</span>
                                  </button>
                                ) : null}
                              </div>

                              {/* Right SVG Orthogonal Join Lines */}
                              <svg
                                width={SVG_W}
                                height={stackH}
                                viewBox={`0 0 ${SVG_W} ${stackH}`}
                                className="shrink-0 overflow-visible"
                                aria-hidden="true"
                              >
                                {branches.map((br, bIdx) => {
                                  const y = bIdx * (ROW_H + ROW_GAP) + ROW_H / 2;
                                  const branchFocused = isSelected && focusedBranchId === br.id;
                                  return (
                                    <path
                                      key={br.id}
                                      d={buildJoinPath(y)}
                                      fill="none"
                                      stroke={branchFocused ? "var(--ink-primary)" : strokeColor}
                                      strokeWidth={branchFocused ? 1.6 : 1.15}
                                      strokeLinecap="round"
                                    />
                                  );
                                })}
                              </svg>
                            </div>

                            {/* Drop-Target Connector after dispatch block */}
                            {renderSlotConnector(idx + 1, idx === editor.steps.length - 1)}
                          </div>
                        );
                      }

                      const returnTargetIdx =
                        kind === "return"
                          ? editor.steps.findIndex((s) => s.id === cfg.returnTargetNodeId)
                          : -1;
                      const returnMaxCount = cfg.returnMaxCount ?? cfg.maxRounds ?? 3;

                      return (
                        <div key={step.id} className="flex shrink-0 flex-nowrap items-center">
                          <div className="relative flex shrink-0 flex-col items-center">
                            {/* Minimal Hairline Node Card (Zero form controls on card!) */}
                            <div
                              role="button"
                              tabIndex={0}
                              draggable
                              onDragStart={(e) => {
                                e.dataTransfer.effectAllowed = "move";
                                e.dataTransfer.setData("application/x-3pace-node", step.id);
                                setDragPayload({ kind: "node", stepId: step.id, fromIndex: idx });
                                setSlotMenuIndex(null);
                              }}
                              onDragEnd={() => {
                                setDragPayload(null);
                                setActiveDropSlot(null);
                                setHoveredIllegalSlot(null);
                              }}
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedStepId(step.id);
                                setFocusedBranchId(null);
                                setSlotMenuIndex(null);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" || e.key === " ") {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  setSelectedStepId(step.id);
                                  setFocusedBranchId(null);
                                  setSlotMenuIndex(null);
                                }
                              }}
                              className={cn(
                                "relative flex min-h-[68px] w-[168px] shrink-0 cursor-grab flex-col justify-center gap-1.5 rounded-[10px] px-3 py-2.5 text-left transition-all active:cursor-grabbing",
                                isBeingDragged && "opacity-40",
                              )}
                              style={{
                                background: "var(--bg-surface)",
                                border: isSelected
                                  ? "1.5px solid var(--ink-primary)"
                                  : "0.5px solid var(--edge-hairline)",
                                boxShadow: isSelected
                                  ? "0 4px 14px rgba(0, 0, 0, 0.08)"
                                  : "0 1px 2px rgba(0, 0, 0, 0.02)",
                              }}
                            >
                              {/* Top-right ✋ approval badge & run-state dot */}
                              {requireApproval || nodeRunMeta ? (
                                <div className="absolute right-2 top-1.5 flex items-center gap-1">
                                  {nodeRunMeta ? (
                                    <span
                                      title={nodeRunMeta.label}
                                      className="h-1.5 w-1.5 rounded-full"
                                      style={{ background: nodeRunMeta.color }}
                                    />
                                  ) : null}
                                  {requireApproval ? (
                                    <span
                                      title="需我拍板"
                                      className="text-[11px] leading-none"
                                      aria-label="需我拍板"
                                    >
                                      ✋
                                    </span>
                                  ) : null}
                                </div>
                              ) : null}

                              {/* Icon + Step Title */}
                              <div className="flex items-center gap-1.5 pr-4">
                                <BlockIcon
                                  kind={kind}
                                  size={13}
                                  className="text-[var(--ink-secondary)]"
                                />
                                <span className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                                  {meta.title}
                                </span>
                              </div>

                              {/* Single short muted subtitle pill */}
                              <div className="flex items-center">
                                <span
                                  className="inline-flex max-w-full truncate rounded-[5px] px-1.5 py-[1px] text-[10.5px] leading-[1.35] text-[var(--ink-muted)]"
                                  style={{ background: "var(--bg-subtle)" }}
                                >
                                  {subtitle}
                                </span>
                              </div>
                            </div>

                            {/* Visual Return Loopback Indicator underneath `return` cards */}
                            {kind === "return" ? (
                              <div className="pointer-events-none absolute left-1/2 top-full mt-1.5 flex -translate-x-1/2 flex-col items-center">
                                <svg
                                  width="54"
                                  height="10"
                                  viewBox="0 0 54 10"
                                  className="overflow-visible text-[var(--ink-muted)]"
                                  aria-hidden="true"
                                >
                                  <path
                                    d="M 46 0 L 46 5 Q 46 9 42 9 L 12 9 Q 8 9 8 5 L 8 2"
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth="1"
                                    strokeDasharray="2.5 2.5"
                                    opacity="0.7"
                                  />
                                  <path
                                    d="M 5 4.5 L 8 1.5 L 11 4.5"
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth="1"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                    opacity="0.7"
                                  />
                                </svg>
                                <span
                                  className="mt-0.5 whitespace-nowrap rounded-full px-2 py-[1px] text-[10px] text-[var(--ink-muted)]"
                                  style={{
                                    background: "var(--bg-surface)",
                                    border: "0.5px dashed var(--edge-strong)",
                                  }}
                                >
                                  {returnTargetIdx >= 0
                                    ? `↩ 返回第 ${returnTargetIdx + 1} 步 · 最多 ${returnMaxCount} 次`
                                    : `↩ 返回前序步骤 · 最多 ${returnMaxCount} 次`}
                                </span>
                              </div>
                            ) : null}
                          </div>

                          {/* Drop-Target Connector after each node */}
                          {renderSlotConnector(idx + 1, idx === editor.steps.length - 1)}
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Subtle bottom canvas hint */}
                {editor.steps.length > 0 && !selectedStep ? (
                  <span className="pointer-events-none mt-12 text-[11px] text-[var(--ink-muted)] opacity-75">
                    点击节点或分支编辑属性 · 拖拽节点或下方积木调整流程
                  </span>
                ) : null}
              </div>
            </div>

            {/* Bottom Block Palette Dock (single-row draggable Lego blocks with grammar legality) */}
            <div
              className="flex shrink-0 items-center gap-2 px-4 py-2.5"
              style={{
                background: "var(--bg-surface)",
                borderTop: "0.5px solid var(--edge-hairline)",
              }}
            >
              <span className="shrink-0 text-[10.5px] font-medium text-[var(--ink-muted)]">
                积木
              </span>
              <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {LEGO_BLOCK_LIST.map((block) => {
                  const appendCheck = validateBlockInsertion(
                    editor.steps,
                    editor.steps.length,
                    block.kind,
                  );
                  let bestLegalSlot = appendCheck.valid ? editor.steps.length : -1;
                  if (bestLegalSlot < 0) {
                    for (let i = editor.steps.length; i >= 0; i -= 1) {
                      if (validateBlockInsertion(editor.steps, i, block.kind).valid) {
                        bestLegalSlot = i;
                        break;
                      }
                    }
                  }
                  const hasAnyLegalSlot = bestLegalSlot >= 0;
                  const disabledReason = !hasAnyLegalSlot
                    ? appendCheck.reason ?? "当前流程暂无合法插入位置"
                    : undefined;

                  return (
                    <button
                      key={block.kind}
                      type="button"
                      draggable={hasAnyLegalSlot}
                      disabled={!hasAnyLegalSlot}
                      onDragStart={(e) => {
                        if (!hasAnyLegalSlot) {
                          e.preventDefault();
                          return;
                        }
                        e.dataTransfer.effectAllowed = "copy";
                        e.dataTransfer.setData("application/x-3pace-block", block.kind);
                        setDragPayload({ kind: "palette", blockKind: block.kind });
                        setSlotMenuIndex(null);
                      }}
                      onDragEnd={() => {
                        setDragPayload(null);
                        setActiveDropSlot(null);
                        setHoveredIllegalSlot(null);
                      }}
                      onClick={() => {
                        if (hasAnyLegalSlot) {
                          handleInsertBlockAt(block.kind, bestLegalSlot);
                        } else if (disabledReason) {
                          setFeedback({ kind: "error", text: disabledReason });
                        }
                      }}
                      title={
                        hasAnyLegalSlot
                          ? `${block.title} — ${block.shortDesc}（拖拽到合法槽位或点击添加）`
                          : `${block.title} — ${disabledReason}`
                      }
                      className={cn(
                        "tp-press inline-flex h-[28px] shrink-0 items-center gap-1.5 rounded-[7px] bg-transparent px-2.5 text-[11.5px] font-medium transition-colors",
                        hasAnyLegalSlot
                          ? "cursor-grab text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)] active:cursor-grabbing"
                          : "cursor-not-allowed text-[var(--ink-muted)] opacity-45",
                      )}
                      style={{ border: "0.5px solid var(--edge-hairline)" }}
                    >
                      <BlockIcon kind={block.kind} size={12} />
                      <span>{block.title}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Click-to-Edit Right Inspector Drawer (ONLY visible when a node is selected) */}
          {selectedStep ? (
            <aside
              onClick={(e) => e.stopPropagation()}
              className="flex w-[300px] shrink-0 flex-col overflow-hidden"
              style={{
                background: "var(--bg-surface)",
                borderLeft: "0.5px solid var(--edge-hairline)",
              }}
            >
              {(() => {
                const kind = inferWorkflowBlockKind(selectedStep);
                const meta = LEGO_BLOCK_META[kind];
                const cfg = selectedStep.config ?? {};
                const requireApproval = Boolean(cfg.requireApproval);
                const earlierSteps = editor.steps.slice(0, selectedIndex);
                const instructionOpen = Boolean(expandedInstructionIds[selectedStep.id]);
                const hasInstruction = Boolean(cfg.instruction?.trim());

                return (
                  <>
                    {/* Inspector Header */}
                    <div
                      className="flex h-[46px] shrink-0 items-center justify-between gap-2 px-3.5"
                      style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
                    >
                      <div className="flex min-w-0 items-center gap-1.5">
                        <BlockIcon
                          kind={kind}
                          size={13.5}
                          className="text-[var(--ink-secondary)]"
                        />
                        <span className="truncate text-[13px] font-medium text-[var(--ink-primary)]">
                          {meta.title}
                        </span>
                        <span className="shrink-0 text-[10.5px] text-[var(--ink-muted)]">
                          {`#${selectedIndex + 1}`}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-0.5">
                        <button
                          type="button"
                          onClick={() => handleDeleteStep(selectedStep.id)}
                          title="删除此步骤"
                          aria-label="删除此步骤"
                          className="tp-press inline-flex h-[26px] w-[26px] cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent text-[var(--ink-tertiary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--status-danger)]"
                        >
                          <Trash2 size={12.5} />
                        </button>
                        <button
                          type="button"
                          onClick={() => setSelectedStepId(null)}
                          title="收起属性面板"
                          aria-label="收起属性面板"
                          className="tp-press inline-flex h-[26px] w-[26px] cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent text-[var(--ink-tertiary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                        >
                          <X size={13.5} />
                        </button>
                      </div>
                    </div>

                    {/* Inspector Body */}
                    <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-3.5 py-3.5">
                      {/* Universal ✋ 需我拍板 toggle pill */}
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            updateStep(selectedStep.id, (s) => ({
                              ...s,
                              config: { ...s.config, requireApproval: !s.config.requireApproval },
                            }))
                          }
                          aria-pressed={requireApproval}
                          className="tp-press inline-flex h-[26px] cursor-pointer items-center gap-1 rounded-full px-2.5 text-[11.5px] font-medium transition-colors"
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
                                  color: "var(--ink-secondary)",
                                }
                          }
                        >
                          <span>✋</span>
                          <span>需我拍板</span>
                        </button>
                        <span className="text-[10.5px] text-[var(--ink-muted)]">
                          {requireApproval ? "完成后暂停审批" : "自动继续下一步"}
                        </span>
                      </div>

                      <div
                        className="flex flex-col gap-3.5 pt-3"
                        style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                      >
                        {/* 1. 采访对齐 */}
                        {kind === "interview" ? (
                          <InspectorField label="执行角色">
                            <select
                              value={cfg.botId ?? ""}
                              onChange={(e) => {
                                const botId = e.target.value || null;
                                updateStep(selectedStep.id, (s) => ({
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
                          </InspectorField>
                        ) : null}

                        {/* 2. 方案设计 */}
                        {kind === "design" ? (
                          <>
                            <InspectorField label="模型 / Bot">
                              <select
                                value={cfg.botId ?? ""}
                                onChange={(e) => {
                                  const botId = e.target.value || null;
                                  updateStep(selectedStep.id, (s) => ({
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
                            </InspectorField>
                            <InspectorField label="思考深度">
                              <SegmentedPills
                                options={EFFORT_OPTIONS}
                                value={cfg.effort ?? "high"}
                                onChange={(effort) =>
                                  updateStep(selectedStep.id, (s) => ({
                                    ...s,
                                    config: { ...s.config, effort },
                                  }))
                                }
                              />
                            </InspectorField>
                          </>
                        ) : null}

                        {/* 3. 执行实现 */}
                        {kind === "execute" ? (
                          <>
                            <InspectorField label="执行模式">
                              <SegmentedPills
                                options={EXECUTE_MODE_OPTIONS}
                                value={cfg.executeMode ?? "direct"}
                                onChange={(executeMode) =>
                                  updateStep(selectedStep.id, (s) => ({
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
                            </InspectorField>
                            <InspectorField label="模型 / Bot">
                              <select
                                value={cfg.botId ?? ""}
                                onChange={(e) => {
                                  const botId = e.target.value || null;
                                  updateStep(selectedStep.id, (s) => ({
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
                            </InspectorField>
                            <InspectorField label="思考深度">
                              <SegmentedPills
                                options={EFFORT_OPTIONS}
                                value={cfg.effort ?? "medium"}
                                onChange={(effort) =>
                                  updateStep(selectedStep.id, (s) => ({
                                    ...s,
                                    config: { ...s.config, effort },
                                  }))
                                }
                              />
                            </InspectorField>
                          </>
                        ) : null}

                        {/* 4. 测试验证 */}
                        {kind === "test" ? (
                          <>
                            <InspectorField label="验证方式">
                              <SegmentedPills
                                options={TEST_METHOD_OPTIONS}
                                value={cfg.testMethod ?? "unit_build"}
                                onChange={(testMethod) =>
                                  updateStep(selectedStep.id, (s) => ({
                                    ...s,
                                    type: testMethod === "script" ? "action" : "agent",
                                    config: {
                                      ...s.config,
                                      testMethod,
                                      actionKind:
                                        testMethod === "script" ? "script" : s.config.actionKind,
                                    },
                                  }))
                                }
                              />
                            </InspectorField>
                            {(cfg.testMethod ?? "unit_build") === "script" ? (
                              <InspectorField label="校验命令">
                                <input
                                  value={cfg.command ?? ""}
                                  onChange={(e) =>
                                    updateStep(selectedStep.id, (s) => ({
                                      ...s,
                                      config: { ...s.config, command: e.target.value },
                                    }))
                                  }
                                  placeholder="例如 pnpm test && pnpm build"
                                  className="font-mono-code h-[28px] w-full rounded-[7px] bg-transparent px-2 text-[11.5px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
                                  style={{ border: "0.5px solid var(--edge-hairline)" }}
                                />
                              </InspectorField>
                            ) : null}
                          </>
                        ) : null}

                        {/* 5. 派单分叉 */}
                        {kind === "dispatch" ? (
                          <>
                            <InspectorField label="派单方式">
                              <SegmentedPills
                                options={DISPATCH_CATEGORY_OPTIONS}
                                value={cfg.dispatchCategory ?? "parallel"}
                                onChange={(dispatchCategory) =>
                                  updateStep(selectedStep.id, (s) => ({
                                    ...s,
                                    config: {
                                      ...s.config,
                                      dispatchCategory,
                                      blindMode: dispatchCategory === "blind",
                                    },
                                  }))
                                }
                              />
                            </InspectorField>

                            <div className="flex items-center justify-between gap-2">
                              <InspectorField label="分支数">
                                <SegmentedPills
                                  options={[
                                    { value: "2" as const, label: "2路" },
                                    { value: "3" as const, label: "3路" },
                                    { value: "4" as const, label: "4路" },
                                  ]}
                                  value={
                                    (cfg.branches?.length ?? 2) >= 4
                                      ? "4"
                                      : (cfg.branches?.length ?? 2) === 3
                                        ? "3"
                                        : "2"
                                  }
                                  onChange={(countStr) => {
                                    const targetCount = Number(countStr) || 2;
                                    updateStep(selectedStep.id, (s) => {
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
                              </InspectorField>

                              <InspectorField label="深度">
                                <SegmentedPills
                                  options={EFFORT_OPTIONS}
                                  value={cfg.effort ?? "medium"}
                                  onChange={(effort) =>
                                    updateStep(selectedStep.id, (s) => ({
                                      ...s,
                                      config: { ...s.config, effort },
                                    }))
                                  }
                                />
                              </InspectorField>
                            </div>

                            <InspectorField label="分支 Bot">
                              <div className="flex flex-col gap-1.5">
                                {(cfg.branches ?? []).map((br, bIdx) => {
                                  const isFocusedRow = focusedBranchId === br.id;
                                  return (
                                    <div
                                      key={br.id}
                                      onClick={() => setFocusedBranchId(br.id)}
                                      className="flex items-center gap-1.5 rounded-[7px] px-1.5 py-1 transition-colors"
                                      style={{
                                        background: isFocusedRow
                                          ? "color-mix(in srgb, var(--ink-primary) 5%, transparent)"
                                          : "transparent",
                                        border: isFocusedRow
                                          ? "0.5px solid color-mix(in srgb, var(--ink-primary) 38%, transparent)"
                                          : "0.5px solid transparent",
                                      }}
                                    >
                                      <span className="w-[34px] shrink-0 text-[11px] font-medium text-[var(--ink-muted)]">
                                        {`分支${bIdx + 1}`}
                                      </span>
                                      <select
                                        value={br.botId ?? ""}
                                        onChange={(e) => {
                                          const botId = e.target.value || null;
                                          updateStep(selectedStep.id, (s) => ({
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
                                      {(cfg.branches?.length ?? 0) > 2 ? (
                                        <button
                                          type="button"
                                          title="移除此分支"
                                          aria-label={`移除分支 ${bIdx + 1}`}
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            updateStep(selectedStep.id, (s) => ({
                                              ...s,
                                              config: {
                                                ...s.config,
                                                branches: (s.config.branches ?? []).filter(
                                                  (item) => item.id !== br.id,
                                                ),
                                              },
                                            }));
                                            if (focusedBranchId === br.id) {
                                              setFocusedBranchId(null);
                                            }
                                          }}
                                          className="tp-press inline-flex h-[24px] w-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[5px] border-0 bg-transparent text-[var(--ink-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--status-danger)]"
                                        >
                                          <X size={11} />
                                        </button>
                                      ) : null}
                                    </div>
                                  );
                                })}
                              </div>
                            </InspectorField>

                            <InspectorField label="路内流程">
                              <div className="flex flex-col gap-1.5">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      updateStep(selectedStep.id, (s) => ({
                                        ...s,
                                        config: {
                                          ...s.config,
                                          branchDesignFirst: !s.config.branchDesignFirst,
                                        },
                                      }))
                                    }
                                    className={cn(
                                      "tp-press inline-flex h-[24px] cursor-pointer items-center gap-1 rounded-[6px] px-2 text-[11px] transition-colors",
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
                                    <span>设计</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      updateStep(selectedStep.id, (s) => ({
                                        ...s,
                                        config: {
                                          ...s.config,
                                          branchTestAfter: !s.config.branchTestAfter,
                                        },
                                      }))
                                    }
                                    className={cn(
                                      "tp-press inline-flex h-[24px] cursor-pointer items-center gap-1 rounded-[6px] px-2 text-[11px] transition-colors",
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
                                    <span>测试</span>
                                  </button>
                                </div>
                                <SegmentedPills
                                  options={EXECUTE_MODE_OPTIONS}
                                  value={cfg.branchExecuteMode ?? "direct"}
                                  onChange={(branchExecuteMode) =>
                                    updateStep(selectedStep.id, (s) => ({
                                      ...s,
                                      config: { ...s.config, branchExecuteMode },
                                    }))
                                  }
                                />
                              </div>
                            </InspectorField>
                          </>
                        ) : null}

                        {/* 6. 收拢 */}
                        {kind === "converge" ? (
                          <>
                            <InspectorField label="收拢方式">
                              <SegmentedPills
                                options={CONVERGE_MODE_OPTIONS}
                                value={cfg.convergeMode ?? "merge"}
                                onChange={(convergeMode) =>
                                  updateStep(selectedStep.id, (s) => ({
                                    ...s,
                                    config: { ...s.config, convergeMode },
                                  }))
                                }
                              />
                            </InspectorField>
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[11.5px] text-[var(--ink-secondary)]">
                                独立验收
                              </span>
                              <Switch
                                checked={Boolean(cfg.independentReview)}
                                onChange={(checked) =>
                                  updateStep(selectedStep.id, (s) => ({
                                    ...s,
                                    config: { ...s.config, independentReview: checked },
                                  }))
                                }
                                ariaLabel="开关收拢后独立验收"
                              />
                            </div>
                            {cfg.independentReview ? (
                              <InspectorField label="验收 Bot">
                                <select
                                  value={cfg.reviewerBotId ?? ""}
                                  onChange={(e) => {
                                    const reviewerBotId = e.target.value || null;
                                    updateStep(selectedStep.id, (s) => ({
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
                              </InspectorField>
                            ) : null}
                          </>
                        ) : null}

                        {/* 7. 返回 */}
                        {kind === "return" ? (
                          <>
                            <InspectorField label="返回目标">
                              <select
                                value={cfg.returnTargetNodeId ?? ""}
                                onChange={(e) =>
                                  updateStep(selectedStep.id, (s) => ({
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
                                        {`第 ${pIdx + 1} 步 · ${prevMeta.title}`}
                                      </option>
                                    );
                                  })
                                )}
                              </select>
                            </InspectorField>
                            <InspectorField label="最多次数">
                              <SegmentedPills
                                options={RETURN_COUNT_OPTIONS.map((n) => ({
                                  value: String(n),
                                  label: String(n),
                                }))}
                                value={String(cfg.returnMaxCount ?? cfg.maxRounds ?? 3)}
                                onChange={(val) => {
                                  const num = Number(val) || 3;
                                  updateStep(selectedStep.id, (s) => ({
                                    ...s,
                                    config: {
                                      ...s.config,
                                      returnMaxCount: num,
                                      maxRounds: num,
                                    },
                                  }));
                                }}
                              />
                            </InspectorField>
                            <span className="text-[11px] text-[var(--ink-muted)]">
                              触发条件：测试或验收未通过时自动返回重试
                            </span>
                          </>
                        ) : null}

                        {/* 8. 归档通知 */}
                        {kind === "archive" ? (
                          <>
                            <InspectorField label="执行动作">
                              <SegmentedPills
                                options={ARCHIVE_ACTION_OPTIONS}
                                value={cfg.actionKind ?? "post_message"}
                                onChange={(actionKind) =>
                                  updateStep(selectedStep.id, (s) => ({
                                    ...s,
                                    config: { ...s.config, actionKind },
                                  }))
                                }
                              />
                            </InspectorField>
                            {cfg.actionKind === "script" ? (
                              <InspectorField label="脚本命令">
                                <input
                                  value={cfg.command ?? ""}
                                  onChange={(e) =>
                                    updateStep(selectedStep.id, (s) => ({
                                      ...s,
                                      config: { ...s.config, command: e.target.value },
                                    }))
                                  }
                                  placeholder="输入归档脚本命令…"
                                  className="font-mono-code h-[28px] w-full rounded-[7px] bg-transparent px-2 text-[11.5px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
                                  style={{ border: "0.5px solid var(--edge-hairline)" }}
                                />
                              </InspectorField>
                            ) : null}
                          </>
                        ) : null}
                      </div>

                      {/* Collapsed-by-default 补充要求（可选） */}
                      <div
                        className="pt-3"
                        style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                      >
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedInstructionIds((prev) => ({
                              ...prev,
                              [selectedStep.id]: !prev[selectedStep.id],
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
                            rows={3}
                            value={cfg.instruction ?? ""}
                            onChange={(e) =>
                              updateStep(selectedStep.id, (s) => ({
                                ...s,
                                config: { ...s.config, instruction: e.target.value },
                              }))
                            }
                            placeholder="填写这一步的额外约束、验收标准或上下文说明…"
                            className="mt-2 block w-full resize-y rounded-[7px] bg-transparent px-2.5 py-1.5 text-[11.5px] leading-[1.45] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
                            style={{ border: "0.5px solid var(--edge-hairline)" }}
                          />
                        ) : null}
                      </div>
                    </div>
                  </>
                );
              })()}
            </aside>
          ) : null}
        </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

function InspectorField({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[11px] font-medium text-[var(--ink-tertiary)]">{label}</span>
      {children}
    </div>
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
      className="inline-flex flex-wrap items-center gap-0.5 rounded-[7px] p-0.5"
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
