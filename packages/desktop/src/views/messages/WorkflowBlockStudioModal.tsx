import type {
  Bot,
  WorkflowBlockKind,
  WorkflowNetDefinition,
  WorkflowNetEdge,
  WorkflowNetNode,
  WorkflowNetNodeConfig,
  WorkflowNetNodeType,
  WorkflowNetRun,
} from "@3pace/shared";
import {
  Check,
  CheckCircle2,
  Compass,
  Cpu,
  GitBranch,
  GitMerge,
  Loader2,
  Lock,
  Play,
  Plus,
  RotateCcw,
  Save,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Undo2,
  User,
  UserCheck,
  UserPlus,
  Waves,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { desktopApi } from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
import { buildLiveModelOptions } from "./modelHelpers.ts";

/* -------------------------------------------------------------------------- */
/* Types & Constants                                                          */
/* -------------------------------------------------------------------------- */

export type WorkflowKind = "fixed" | "fluid";
export type NodeMode = "fixed" | "fluid";

type BlockKind = "start" | "spec" | "execute" | "verify" | "converge" | "rollback";
type DispatchMode = "parallel" | "claim" | "blind" | "auto";
type WorkerType = "auto" | "member" | "temp";
type VerifyWorkerType = "auto" | "self" | "temp" | "member";
type VerifyExitMode = "single" | "dual";

type DesignStrategy = "arch" | "align" | "research";
type ExecuteStrategy = "tdd" | "direct" | "verify_as_you_go";
type VerifyStrategy = "independent" | "blind_pick" | "ai_blind" | "cross_review";
type ApprovalStrategy = "plan" | "delivery" | "sensitive";

type VerifyFailAction = "retry" | "human" | "stop";
type RollbackCondition = "until_pass" | "count_2" | "count_3" | "infinite";
type ConvergeOption = "全部汇总" | "盲选拍板" | "AI 盲评" | "最快通过";
type EffortLevel = "low" | "medium" | "high";

interface AllowedMember {
  id: string;
  name: string;
  source: "本群" | "其他群" | "好友";
  badge?: string;
}

const FALLBACK_MEMBERS: readonly AllowedMember[] = [
  { id: "m_luna", name: "Luna", source: "本群" },
  { id: "m_juno", name: "Juno", source: "本群" },
  { id: "m_lumi", name: "Lumi", source: "本群" },
  { id: "m_kira", name: "Kira", source: "其他群", badge: "研发群" },
  { id: "m_nora", name: "Nora", source: "其他群", badge: "设计群" },
  { id: "m_echo", name: "Echo", source: "好友", badge: "好友" },
];

interface FlowNode {
  id: string;
  kind: BlockKind;
  title: string;
  scopeId: string;
  parentScopeId: string;
  parentIds: string[];

  /** Per-component fixed vs fluid mode (defaults to "fixed") */
  nodeMode?: NodeMode;

  needsConfirm: boolean;
  approvalStrategy?: ApprovalStrategy;
  workerType: WorkerType;
  memberName: string;

  /** Optional locked model / effort; undefined means AI 动态选型 in fluid mode (or member default in fixed mode) */
  model?: string;
  engine?: string;
  reasoningEffort?: EffortLevel;

  /** Rich strategy per block; undefined in fluid mode means AI 动态决定 */
  designStrategy?: DesignStrategy;
  executeStrategy?: ExecuteStrategy;
  verifyStrategy?: VerifyStrategy;

  verifyWorkerType: VerifyWorkerType;
  verifyExitMode: VerifyExitMode;
  verifyFailAction: VerifyFailAction;

  convergeOption: ConvergeOption;

  rollbackToId?: string;
  rollbackCondition: RollbackCondition;

  blindConvergeForScopeId?: string;
  lockedByBlindScopeId?: string;

  readOnly?: boolean;
  originalNode?: WorkflowNetNode;
}

const DESIGN_STRATEGY_OPTIONS: ReadonlyArray<{ id: DesignStrategy; label: string }> = [
  { id: "arch", label: "架构设计" },
  { id: "align", label: "需求对齐" },
  { id: "research", label: "调研拆解" },
];

const EXECUTE_STRATEGY_OPTIONS: ReadonlyArray<{ id: ExecuteStrategy; label: string }> = [
  { id: "tdd", label: "TDD 驱动" },
  { id: "direct", label: "直出落地" },
  { id: "verify_as_you_go", label: "边走边验" },
];

const VERIFY_STRATEGY_OPTIONS: ReadonlyArray<{ id: VerifyStrategy; label: string }> = [
  { id: "independent", label: "独立验收" },
  { id: "blind_pick", label: "盲选拍板" },
  { id: "ai_blind", label: "AI 盲评" },
  { id: "cross_review", label: "交叉复审" },
];

const APPROVAL_STRATEGY_OPTIONS: ReadonlyArray<{ id: ApprovalStrategy; label: string }> = [
  { id: "plan", label: "方案审批" },
  { id: "delivery", label: "交付审批" },
  { id: "sensitive", label: "敏感审批" },
];

const CONVERGE_OPTIONS: readonly ConvergeOption[] = ["全部汇总", "盲选拍板", "AI 盲评", "最快通过"];

const EFFORT_OPTIONS: ReadonlyArray<{ id: EffortLevel; label: string }> = [
  { id: "low", label: "低思考" },
  { id: "medium", label: "中思考" },
  { id: "high", label: "高思考" },
];

const DISPATCH_LABELS: Record<DispatchMode, string> = {
  parallel: "并行派单",
  claim: "自由认领",
  blind: "盲选竞标",
  auto: "AI 动态分叉",
};

const DESIGN_STRATEGY_LABEL: Record<DesignStrategy, string> = {
  arch: "架构设计",
  align: "需求对齐",
  research: "调研拆解",
};

const EXECUTE_STRATEGY_LABEL: Record<ExecuteStrategy, string> = {
  tdd: "TDD 驱动",
  direct: "直出落地",
  verify_as_you_go: "边走边验",
};

const VERIFY_STRATEGY_LABEL: Record<VerifyStrategy, string> = {
  independent: "独立验收",
  blind_pick: "盲选拍板",
  ai_blind: "AI 盲评",
  cross_review: "交叉复审",
};

const APPROVAL_STRATEGY_LABEL: Record<ApprovalStrategy, string> = {
  plan: "方案审批",
  delivery: "交付审批",
  sensitive: "敏感审批",
};

function normalizeDispatchMode(raw: unknown): DispatchMode {
  if (raw === "parallel" || raw === "claim" || raw === "blind" || raw === "auto") return raw;
  if (raw === "self_claim" || raw === "pool") return "claim";
  return "parallel";
}

function normalizeDesignStrategy(raw: unknown): DesignStrategy | undefined {
  if (raw === "arch" || raw === "align" || raw === "research") return raw;
  if (raw === "自我规划" || raw === "契约拆解") return "arch";
  if (raw === "自我追问") return "align";
  if (raw === "采访调研") return "research";
  return undefined;
}

function normalizeExecuteStrategy(raw: unknown): ExecuteStrategy | undefined {
  if (raw === "tdd" || raw === "direct" || raw === "verify_as_you_go") return raw;
  if (raw === "TDD") return "tdd";
  if (raw === "直出" || raw === "只读调研") return "direct";
  if (raw === "边走边验") return "verify_as_you_go";
  return undefined;
}

function normalizeVerifyStrategy(raw: unknown): VerifyStrategy | undefined {
  if (raw === "independent" || raw === "blind_pick" || raw === "ai_blind" || raw === "cross_review") return raw;
  if (raw === "盲审 Diff") return "blind_pick";
  if (raw === "逐条对标") return "cross_review";
  if (raw === "全量测试" || raw === "定向快验") return "independent";
  return undefined;
}

function normalizeApprovalStrategy(raw: unknown): ApprovalStrategy | undefined {
  if (raw === "plan" || raw === "delivery" || raw === "sensitive") return raw;
  return undefined;
}

const KIND_META: Record<BlockKind, { label: string; dot: string }> = {
  start: { label: "起点", dot: "#18181B" },
  spec: { label: "设计", dot: "#6366F1" },
  execute: { label: "执行", dot: "#18181B" },
  verify: { label: "验收", dot: "#059669" },
  converge: { label: "收拢", dot: "#059669" },
  rollback: { label: "回退", dot: "#DC2626" },
};

const BASE_W = 204;
const BASE_H = 62;
const VERIFY_W = 240;
const VERIFY_H = 118;
const GAP_X = 52;
const GAP_Y = 46;

function uid(prefix: string) {
  return `${prefix}_${Math.random().toString(36).slice(2, 7)}`;
}

function getNodeMode(node?: Pick<FlowNode, "nodeMode"> | null): NodeMode {
  return node?.nodeMode === "fluid" ? "fluid" : "fixed";
}

function makeNode(
  overrides: Partial<FlowNode> & Pick<FlowNode, "id" | "kind" | "title" | "scopeId" | "parentScopeId" | "parentIds">,
): FlowNode {
  return {
    nodeMode: "fixed",
    needsConfirm: false,
    workerType: "temp",
    memberName: "Luna",
    designStrategy: "arch",
    executeStrategy: "tdd",
    verifyWorkerType: "temp",
    verifyStrategy: "independent",
    verifyExitMode: "single",
    verifyFailAction: "retry",
    convergeOption: "全部汇总",
    rollbackCondition: "until_pass",
    ...overrides,
  };
}

function makeInitialNodes(
  defaultMemberName: string,
  forbidSelf: boolean,
  workflowKind: WorkflowKind = "fixed",
): FlowNode[] {
  const isFluid = workflowKind === "fluid";
  const mode: NodeMode = isFluid ? "fluid" : "fixed";
  const defaultWorker: WorkerType = isFluid ? "auto" : forbidSelf ? "member" : "temp";
  const defaultVerifyWorker: VerifyWorkerType = isFluid ? "auto" : forbidSelf ? "member" : "temp";
  return [
    makeNode({
      id: "n_start",
      kind: "start",
      title: "任务起点",
      scopeId: "root",
      parentScopeId: "root",
      parentIds: [],
      nodeMode: "fixed",
      workerType: "member",
      memberName: defaultMemberName,
    }),
    makeNode({
      id: "n_spec_1",
      kind: "spec",
      title: "设计",
      scopeId: "root",
      parentScopeId: "root",
      parentIds: ["n_start"],
      nodeMode: mode,
      designStrategy: isFluid ? undefined : "arch",
      workerType: isFluid ? "auto" : "member",
      memberName: defaultMemberName,
    }),
    makeNode({
      id: "n_exec_1",
      kind: "execute",
      title: "执行",
      scopeId: "root",
      parentScopeId: "root",
      parentIds: ["n_spec_1"],
      nodeMode: mode,
      executeStrategy: isFluid ? undefined : "tdd",
      workerType: defaultWorker,
      memberName: defaultMemberName,
    }),
    makeNode({
      id: "n_verify_1",
      kind: "verify",
      title: "验收",
      scopeId: "root",
      parentScopeId: "root",
      parentIds: ["n_exec_1"],
      nodeMode: mode,
      verifyStrategy: isFluid ? undefined : "independent",
      verifyWorkerType: defaultVerifyWorker,
      memberName: defaultMemberName,
      verifyExitMode: "single",
      verifyFailAction: "retry",
      rollbackToId: "n_exec_1",
      needsConfirm: true,
      approvalStrategy: isFluid ? undefined : "delivery",
    }),
  ];
}

/* -------------------------------------------------------------------------- */
/* Graph Helpers & Layout                                                     */
/* -------------------------------------------------------------------------- */

function getUpstreamAncestors(nodes: FlowNode[], nodeId: string): FlowNode[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const start = byId.get(nodeId);
  if (!start) return [];
  const visited = new Set<string>();
  const result: FlowNode[] = [];
  const queue = [...start.parentIds];
  while (queue.length > 0) {
    const curId = queue.shift()!;
    if (visited.has(curId)) continue;
    visited.add(curId);
    const cur = byId.get(curId);
    if (!cur) continue;
    if (cur.kind !== "start") result.push(cur);
    for (const pid of cur.parentIds) {
      if (!visited.has(pid)) queue.push(pid);
    }
  }
  return result;
}

function findInfiniteNodeIds(nodes: FlowNode[]): Set<string> {
  const infinite = new Set<string>();
  const childrenOf = new Map<string, FlowNode[]>();
  for (const n of nodes) {
    for (const pid of n.parentIds) {
      const arr = childrenOf.get(pid) ?? [];
      arr.push(n);
      childrenOf.set(pid, arr);
    }
  }
  const isNodeInfinite = (n: FlowNode) =>
    (n.kind === "rollback" && n.rollbackCondition === "infinite") ||
    (n.kind === "verify" &&
      n.verifyExitMode === "dual" &&
      n.verifyFailAction === "retry" &&
      n.rollbackCondition === "infinite");

  const hasInfiniteDesc = (id: string, scopeId: string, seen = new Set<string>()): boolean => {
    if (seen.has(id)) return false;
    seen.add(id);
    const n = nodes.find((x) => x.id === id);
    if (!n) return false;
    if (isNodeInfinite(n)) return true;
    return (childrenOf.get(id) ?? []).some((k) => k.scopeId === scopeId && hasInfiniteDesc(k.id, scopeId, seen));
  };
  for (const n of nodes) {
    if (isNodeInfinite(n)) infinite.add(n.id);
    else if (n.scopeId !== "root" && hasInfiniteDesc(n.id, n.scopeId)) infinite.add(n.id);
  }
  return infinite;
}

function computeLayout(nodes: FlowNode[]) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const rowOf = new Map<string, number>();

  const getRow = (id: string, visiting = new Set<string>()): number => {
    if (rowOf.has(id)) return rowOf.get(id)!;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const n = byId.get(id);
    if (!n || n.parentIds.length === 0) {
      rowOf.set(id, 0);
      return 0;
    }
    const r = Math.max(...n.parentIds.map((pid) => getRow(pid, visiting))) + 1;
    rowOf.set(id, r);
    return r;
  };
  for (const n of nodes) getRow(n.id);

  const rows = new Map<number, FlowNode[]>();
  for (const n of nodes) {
    const r = rowOf.get(n.id) ?? 0;
    const arr = rows.get(r) ?? [];
    arr.push(n);
    rows.set(r, arr);
  }

  const sizes = new Map<string, { w: number; h: number }>();
  for (const n of nodes) {
    if (n.kind === "verify") sizes.set(n.id, { w: VERIFY_W, h: VERIFY_H });
    else sizes.set(n.id, { w: BASE_W, h: BASE_H });
  }

  const positions = new Map<string, { x: number; y: number; w: number; h: number; row: number }>();
  const sortedRows = Array.from(rows.keys()).sort((a, b) => a - b);

  let curY = 128;
  for (const r of sortedRows) {
    const rowNodes = rows.get(r)!;
    const rowH = Math.max(...rowNodes.map((n) => sizes.get(n.id)!.h));
    const totalW =
      rowNodes.reduce((acc, n) => acc + sizes.get(n.id)!.w, 0) +
      Math.max(0, rowNodes.length - 1) * GAP_X;
    let curX = -totalW / 2;
    for (const n of rowNodes) {
      const sz = sizes.get(n.id)!;
      positions.set(n.id, {
        x: curX,
        y: curY + (rowH - sz.h) / 2,
        w: sz.w,
        h: sz.h,
        row: r,
      });
      curX += sz.w + GAP_X;
    }
    curY += rowH + GAP_Y;
  }

  const scopeGroups = new Map<string, FlowNode[]>();
  for (const n of nodes) {
    if (n.scopeId !== "root") {
      const list = scopeGroups.get(n.scopeId) ?? [];
      list.push(n);
      scopeGroups.set(n.scopeId, list);
    }
  }

  const scopeBoxes: Array<{
    scopeId: string;
    forkNodeId: string;
    branchCount: number;
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
  }> = [];

  for (const [scopeId, members] of scopeGroups) {
    const forkNodeId = scopeId.replace(/^scope_/, "");
    const directBranches = members.filter((m) => m.parentIds.includes(forkNodeId));
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const m of members) {
      const p = positions.get(m.id);
      if (!p) continue;
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x + p.w);
      minY = Math.min(minY, p.y);
      maxY = Math.max(maxY, p.y + p.h);
    }
    if (Number.isFinite(minX)) {
      scopeBoxes.push({
        scopeId,
        forkNodeId,
        branchCount: Math.max(1, directBranches.length),
        minX,
        maxX,
        minY,
        maxY,
      });
    }
  }

  return { positions, scopeBoxes };
}

function verticalBezier(x1: number, y1: number, x2: number, y2: number): string {
  const dy = Math.max(22, Math.abs(y2 - y1) * 0.52);
  return `M ${x1} ${y1} C ${x1} ${y1 + dy}, ${x2} ${y2 - dy}, ${x2} ${y2}`;
}

function validateDeletion(
  nodes: FlowNode[],
  toDelete: Set<string>,
  scopeDispatch: Record<string, DispatchMode>,
  scopeModes: Record<string, NodeMode> = {},
): { canDelete: boolean; reason?: string } {
  if (toDelete.size === 0) return { canDelete: false, reason: "请先选择要删除的积木" };
  if (toDelete.has("n_start")) return { canDelete: false, reason: "「任务起点」是流程入口，不可删除" };

  for (const id of toDelete) {
    const n = nodes.find((x) => x.id === id);
    if (!n) continue;
    if (n.lockedByBlindScopeId && scopeDispatch[n.lockedByBlindScopeId] === "blind") {
      return { canDelete: false, reason: "「盲选」模式必须保留末端「盲审 Diff」验收，取消盲选后才可删除" };
    }
    if (n.blindConvergeForScopeId && scopeDispatch[n.blindConvergeForScopeId] === "blind") {
      return { canDelete: false, reason: "「盲选」模式需要此收拢节点对接「盲审 Diff」验收，取消盲选后才可删除" };
    }
  }

  const remaining = nodes.filter((n) => !toDelete.has(n.id));
  const remainingById = new Map(remaining.map((n) => [n.id, n]));

  for (const n of remaining) {
    const usesRollbackTarget =
      (n.kind === "rollback" ||
        (n.kind === "verify" && n.verifyExitMode === "dual" && n.verifyFailAction === "retry")) &&
      n.rollbackToId &&
      toDelete.has(n.rollbackToId);
    if (usesRollbackTarget) {
      const targetTitle = nodes.find((x) => x.id === n.rollbackToId)?.title ?? "目标节点";
      return { canDelete: false, reason: `「${n.title}」依赖「${targetTitle}」作为打回目标，请按 ⌘ 一并选中删除` };
    }
  }

  for (const n of remaining) {
    if (n.kind === "converge") {
      const survivingParents = n.parentIds.filter((pid) => remainingById.has(pid));
      const fromFluidScope = survivingParents.some((pid) => {
        const p = remainingById.get(pid);
        return p && p.scopeId !== "root" && scopeModes[p.scopeId] === "fluid";
      });
      if (!fromFluidScope && survivingParents.length < 2) {
        return { canDelete: false, reason: `「${n.title}」至少需要 2 条前置分支才能存在，请按 ⌘ 一并选中删除` };
      }
      if (fromFluidScope && survivingParents.length < 1) {
        return { canDelete: false, reason: `「${n.title}」缺少前置分支，请按 ⌘ 一并选中删除` };
      }
    }
  }

  const childrenOf = new Map<string, string[]>();
  for (const n of remaining) {
    for (const pid of n.parentIds) {
      if (remainingById.has(pid)) {
        const arr = childrenOf.get(pid) ?? [];
        arr.push(n.id);
        childrenOf.set(pid, arr);
      }
    }
  }
  const reachable = new Set<string>();
  const queue = ["n_start"];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (reachable.has(cur) || !remainingById.has(cur)) continue;
    reachable.add(cur);
    for (const cid of childrenOf.get(cur) ?? []) {
      if (!reachable.has(cid)) queue.push(cid);
    }
  }

  const orphans = remaining.filter((n) => !reachable.has(n.id));
  if (orphans.length > 0) {
    const names = orphans.slice(0, 2).map((n) => n.title).join("、");
    return {
      canDelete: false,
      reason: `删除后「${names}${orphans.length > 2 ? " 等" : ""}」将失去前置依赖无法单独存在，请按 ⌘ 多选一并删除`,
    };
  }

  return { canDelete: true };
}

function unwrapSingletonScopes(nodes: FlowNode[], scopeModes: Record<string, NodeMode> = {}): FlowNode[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const scopeEntries = new Map<string, Set<string>>();
  for (const n of nodes) {
    if (n.scopeId === "root") continue;
    const isEntry = n.parentIds.some((pid) => byId.get(pid)?.scopeId !== n.scopeId);
    if (isEntry) {
      const set = scopeEntries.get(n.scopeId) ?? new Set<string>();
      set.add(n.id);
      scopeEntries.set(n.scopeId, set);
    }
  }
  const singletonScopes = new Set<string>();
  for (const [scopeId, entries] of scopeEntries.entries()) {
    if (entries.size < 2 && scopeModes[scopeId] !== "fluid") singletonScopes.add(scopeId);
  }
  if (singletonScopes.size === 0) return nodes;
  return nodes.map((n) => (singletonScopes.has(n.scopeId) ? { ...n, scopeId: n.parentScopeId } : n));
}

function collapseScopeToSingleLane(nodes: FlowNode[], scopeId: string): {
  nodes: FlowNode[];
  removedIds: Set<string>;
  keptEntryId: string | null;
} {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const scopeMembers = nodes.filter((n) => n.scopeId === scopeId);
  const scopeIdSet = new Set(scopeMembers.map((m) => m.id));
  const laneEntries = scopeMembers.filter((m) =>
    m.parentIds.some((pid) => byId.get(pid)?.scopeId !== scopeId),
  );
  if (laneEntries.length <= 1) {
    return { nodes, removedIds: new Set(), keptEntryId: laneEntries[0]?.id ?? null };
  }

  const keptEntry = laneEntries[0]!;
  const childrenInScope = new Map<string, string[]>();
  for (const m of scopeMembers) {
    for (const pid of m.parentIds) {
      if (scopeIdSet.has(pid)) {
        const list = childrenInScope.get(pid) ?? [];
        list.push(m.id);
        childrenInScope.set(pid, list);
      }
    }
  }

  const keptInScope = new Set<string>();
  const queue = [keptEntry.id];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (keptInScope.has(cur)) continue;
    keptInScope.add(cur);
    for (const cid of childrenInScope.get(cur) ?? []) {
      if (!keptInScope.has(cid)) queue.push(cid);
    }
  }

  const removedIds = new Set<string>();
  for (const m of scopeMembers) {
    if (!keptInScope.has(m.id)) removedIds.add(m.id);
  }
  if (removedIds.size === 0) {
    return { nodes, removedIds, keptEntryId: keptEntry.id };
  }

  // Find leaves of the kept single lane so downstream converge nodes stay connected
  const keptLeaves = Array.from(keptInScope).filter(
    (id) => (childrenInScope.get(id) ?? []).filter((cid) => keptInScope.has(cid)).length === 0,
  );
  const fallbackLeaf = keptLeaves[0] ?? keptEntry.id;

  const nextNodes = nodes
    .filter((n) => !removedIds.has(n.id))
    .map((n) => {
      const hadRemovedParent = n.parentIds.some((pid) => removedIds.has(pid));
      let nextParentIds = hadRemovedParent
        ? n.parentIds.filter((pid) => !removedIds.has(pid))
        : n.parentIds;
      if (hadRemovedParent && nextParentIds.length === 0) {
        nextParentIds = [fallbackLeaf];
      } else if (hadRemovedParent && n.kind === "converge" && !nextParentIds.some((pid) => keptInScope.has(pid))) {
        nextParentIds = [...nextParentIds, fallbackLeaf];
      }
      const nextRollbackToId =
        n.rollbackToId && removedIds.has(n.rollbackToId) ? keptEntry.id : n.rollbackToId;
      if (nextParentIds === n.parentIds && nextRollbackToId === n.rollbackToId) return n;
      return { ...n, parentIds: nextParentIds, rollbackToId: nextRollbackToId };
    });

  return { nodes: nextNodes, removedIds, keptEntryId: keptEntry.id };
}

const STUDIO_CSS = `
@keyframes tpWfIslandIn {
  0% { opacity: 0; transform: translateY(-6px) scale(0.97); }
  100% { opacity: 1; transform: translateY(0) scale(1); }
}
@keyframes tpWfModalIn {
  0% { opacity: 0; transform: scale(0.97) translateY(8px); }
  100% { opacity: 1; transform: scale(1) translateY(0); }
}
.tp-wf-island-anim {
  animation: tpWfIslandIn 190ms cubic-bezier(0.22, 1, 0.36, 1) both;
}
.tp-wf-modal-anim {
  animation: tpWfModalIn 210ms cubic-bezier(0.22, 1, 0.36, 1) both;
}
.tp-wf-smooth-node {
  transition: left 240ms cubic-bezier(0.22, 1, 0.36, 1),
              top 240ms cubic-bezier(0.22, 1, 0.36, 1),
              width 240ms cubic-bezier(0.22, 1, 0.36, 1),
              height 240ms cubic-bezier(0.22, 1, 0.36, 1),
              box-shadow 180ms ease,
              border-color 150ms ease,
              opacity 150ms ease;
}
.tp-wf-smooth-box {
  transition: left 240ms cubic-bezier(0.22, 1, 0.36, 1),
              top 240ms cubic-bezier(0.22, 1, 0.36, 1),
              width 240ms cubic-bezier(0.22, 1, 0.36, 1),
              height 240ms cubic-bezier(0.22, 1, 0.36, 1),
              opacity 150ms ease;
}
`;

/* -------------------------------------------------------------------------- */
/* Net <-> Block Studio Serialization & Preset Mapper                         */
/* -------------------------------------------------------------------------- */

const BLOCK_STUDIO_MARKER = "/*block-studio:";

interface SavedBlockStudioData {
  nodes: FlowNode[];
  scopeDispatch: Record<string, DispatchMode>;
  scopeModes?: Record<string, NodeMode>;
  preservedEdges?: WorkflowNetEdge[];
  workflowKind?: WorkflowKind;
  fixedLaneCount?: number;
}

function hydrateLegacyFlowNode(raw: FlowNode & Record<string, unknown>, isLegacyFluid: boolean): FlowNode {
  const nodeMode: NodeMode =
    raw.nodeMode === "fluid"
      ? "fluid"
      : raw.nodeMode === "fixed"
        ? "fixed"
        : raw.kind === "start"
          ? "fixed"
          : isLegacyFluid
            ? "fluid"
            : "fixed";
  const isFluid = nodeMode === "fluid";
  const designStrategy =
    normalizeDesignStrategy(raw.designStrategy ?? raw.specOption) ?? (isFluid ? undefined : "arch");
  const executeStrategy =
    normalizeExecuteStrategy(raw.executeStrategy ?? raw.executeOption) ?? (isFluid ? undefined : "tdd");
  const verifyStrategy =
    normalizeVerifyStrategy(raw.verifyStrategy ?? raw.verifyOption) ?? (isFluid ? undefined : "independent");
  const approvalStrategy =
    normalizeApprovalStrategy(raw.approvalStrategy) ??
    (raw.needsConfirm && !isFluid ? (raw.kind === "spec" ? "plan" : "delivery") : undefined);
  return {
    ...raw,
    nodeMode,
    designStrategy,
    executeStrategy,
    verifyStrategy,
    approvalStrategy,
    readOnly: raw.readOnly ?? raw.executeOption === "只读调研",
  };
}

function extractSavedBlockStudio(description?: string): SavedBlockStudioData | null {
  if (!description) return null;
  const idx = description.indexOf(BLOCK_STUDIO_MARKER);
  if (idx < 0) return null;
  const endIdx = description.indexOf("*/", idx);
  if (endIdx < 0) return null;
  try {
    const raw = description.slice(idx + BLOCK_STUDIO_MARKER.length, endIdx);
    const parsed = JSON.parse(raw) as {
      nodes?: Array<FlowNode & Record<string, unknown>>;
      scopeDispatch?: Record<string, unknown>;
      scopeModes?: Record<string, unknown>;
      preservedEdges?: WorkflowNetEdge[];
      workflowKind?: unknown;
      fixedLaneCount?: unknown;
    };
    const workflowKind: WorkflowKind | undefined =
      parsed.workflowKind === "fluid"
        ? "fluid"
        : parsed.workflowKind === "fixed"
          ? "fixed"
          : undefined;
    const fixedLaneCount =
      typeof parsed.fixedLaneCount === "number" &&
      Number.isInteger(parsed.fixedLaneCount) &&
      parsed.fixedLaneCount >= 1 &&
      parsed.fixedLaneCount <= 8
        ? parsed.fixedLaneCount
        : undefined;
    if (Array.isArray(parsed.nodes) && parsed.nodes.length > 0) {
      const normalizedDispatch: Record<string, DispatchMode> = {};
      for (const [k, v] of Object.entries(parsed.scopeDispatch ?? {})) {
        normalizedDispatch[k] = normalizeDispatchMode(v);
      }
      const normalizedScopeModes: Record<string, NodeMode> = {};
      for (const [k, v] of Object.entries(parsed.scopeModes ?? {})) {
        normalizedScopeModes[k] = v === "fluid" ? "fluid" : "fixed";
      }
      const isLegacyFluid = workflowKind === "fluid";
      let hydratedNodes = parsed.nodes.map((n) => hydrateLegacyFlowNode(n, isLegacyFluid));
      // Enforce single-lane invariant for any fluid scope
      for (const [scopeId, mode] of Object.entries(normalizedScopeModes)) {
        if (mode === "fluid") {
          hydratedNodes = collapseScopeToSingleLane(hydratedNodes, scopeId).nodes;
        }
      }
      return {
        nodes: hydratedNodes,
        scopeDispatch: normalizedDispatch,
        ...(Object.keys(normalizedScopeModes).length > 0 ? { scopeModes: normalizedScopeModes } : {}),
        ...(Array.isArray(parsed.preservedEdges) ? { preservedEdges: parsed.preservedEdges } : {}),
        ...(workflowKind ? { workflowKind } : {}),
        ...(fixedLaneCount !== undefined ? { fixedLaneCount } : {}),
      };
    }
  } catch {
    // ignore malformed marker
  }
  return null;
}

export function inferWorkflowKindFromNet(net?: WorkflowNetDefinition | null): WorkflowKind {
  if (!net) return "fixed";
  const saved = extractSavedBlockStudio(net.description);
  if (saved?.workflowKind) return saved.workflowKind;
  const triggerNode = (net.nodes ?? []).find((n) => n.type === "trigger");
  const triggerCfg = (triggerNode?.config ?? {}) as Record<string, unknown>;
  if (triggerCfg.workflowKind === "fluid") return "fluid";
  if (triggerCfg.workflowKind === "fixed") return "fixed";
  const modSpec = triggerCfg.modularSourceSpec as Record<string, unknown> | undefined;
  if (modSpec?.workflowKind === "fluid") return "fluid";
  if (modSpec?.workflowKind === "fixed") return "fixed";
  return "fixed";
}

function inferFixedLaneCountFromNet(net?: WorkflowNetDefinition | null): number | undefined {
  if (!net) return undefined;
  const saved = extractSavedBlockStudio(net.description);
  if (saved?.fixedLaneCount !== undefined) return saved.fixedLaneCount;
  const triggerNode = (net.nodes ?? []).find((n) => n.type === "trigger");
  const triggerCfg = (triggerNode?.config ?? {}) as Record<string, unknown>;
  const raw =
    typeof triggerCfg.fixedLaneCount === "number"
      ? triggerCfg.fixedLaneCount
      : typeof (triggerCfg.modularSourceSpec as Record<string, unknown> | undefined)?.fixedLaneCount === "number"
        ? ((triggerCfg.modularSourceSpec as Record<string, unknown>).fixedLaneCount as number)
        : undefined;
  if (raw !== undefined && Number.isInteger(raw) && raw >= 1 && raw <= 8) return raw;
  return undefined;
}

export function parseWorkflowNetToBlocks(
  net: WorkflowNetDefinition | null | undefined,
  defaultMemberName: string,
  forbidSelf: boolean,
): {
  nodes: FlowNode[];
  scopeDispatch: Record<string, DispatchMode>;
  scopeModes: Record<string, NodeMode>;
  preservedEdges?: WorkflowNetEdge[];
  workflowKind: WorkflowKind;
  fixedLaneCount?: number;
} {
  if (!net) {
    return {
      nodes: makeInitialNodes(defaultMemberName, forbidSelf, "fixed"),
      scopeDispatch: {},
      scopeModes: {},
      workflowKind: "fixed",
    };
  }

  const inferredKind = inferWorkflowKindFromNet(net);
  const inferredFixedLanes = inferFixedLaneCountFromNet(net);

  const saved = extractSavedBlockStudio(net.description);
  if (saved) {
    return {
      ...saved,
      scopeModes: saved.scopeModes ?? {},
      workflowKind: saved.workflowKind ?? inferredKind,
      ...(saved.fixedLaneCount !== undefined
        ? { fixedLaneCount: saved.fixedLaneCount }
        : inferredFixedLanes !== undefined
          ? { fixedLaneCount: inferredFixedLanes }
          : {}),
    };
  }

  const isFluid = inferredKind === "fluid";
  const w: WorkerType = isFluid ? "auto" : forbidSelf ? "member" : "temp";
  const vw: VerifyWorkerType = isFluid ? "auto" : forbidSelf ? "member" : "temp";
  const name = net.name || "";

  const triggerNode = (net.nodes ?? []).find((n) => n.type === "trigger");
  const start = makeNode({
    id: "n_start",
    kind: "start",
    title: triggerNode?.label || "任务起点",
    scopeId: "root",
    parentScopeId: "root",
    parentIds: [],
    workerType: "member",
    memberName: defaultMemberName,
    ...(triggerNode ? { originalNode: triggerNode } : {}),
  });

  // Only match hardcoded name-based preset templates for built-in nets (or nets without explicit nodes).
  const useBuiltInPresetHeuristics = Boolean(net.builtIn) || (net.nodes ?? []).filter((n) => n.type !== "trigger").length === 0;

  // 1. 盲选设计 → 直出 (or any blind-selection preset)
  if (useBuiltInPresetHeuristics && /盲选/.test(name)) {
    const scopeId = "scope_n_start";
    const s1 = makeNode({
      id: "n_b_1",
      kind: "spec",
      title: "方案 A",
      scopeId,
      parentScopeId: "root",
      parentIds: ["n_start"],
      designStrategy: "arch",
      workerType: "member",
      memberName: defaultMemberName,
    });
    const s2 = makeNode({
      id: "n_b_2",
      kind: "spec",
      title: "方案 B",
      scopeId,
      parentScopeId: "root",
      parentIds: ["n_start"],
      designStrategy: "align",
      workerType: w,
      memberName: defaultMemberName,
    });
    const conv = makeNode({
      id: "n_b_conv",
      kind: "converge",
      title: "盲选收拢",
      scopeId: "root",
      parentScopeId: "root",
      parentIds: ["n_b_1", "n_b_2"],
      convergeOption: "盲选拍板",
      workerType: w,
      memberName: defaultMemberName,
      blindConvergeForScopeId: scopeId,
    });
    const ver = makeNode({
      id: "n_b_ver",
      kind: "verify",
      title: "盲审验收",
      scopeId: "root",
      parentScopeId: "root",
      parentIds: ["n_b_conv"],
      verifyStrategy: "blind_pick",
      verifyWorkerType: vw,
      memberName: defaultMemberName,
      needsConfirm: true,
      approvalStrategy: "delivery",
      lockedByBlindScopeId: scopeId,
    });
    const nodes: FlowNode[] = [start, s1, s2, conv, ver];
    if (/直出|执行/.test(name)) {
      nodes.push(
        makeNode({
          id: "n_b_exec",
          kind: "execute",
          title: "执行",
          scopeId: "root",
          parentScopeId: "root",
          parentIds: ["n_b_ver"],
          executeStrategy: "direct",
          workerType: w,
          memberName: defaultMemberName,
        }),
      );
    }
    return { nodes, scopeDispatch: { [scopeId]: "blind" }, scopeModes: {}, workflowKind: inferredKind };
  }

  // 2. 并行 presets
  if (useBuiltInPresetHeuristics && /并行/.test(name)) {
    const hasSpec = /设计|规格/.test(name);
    const hasConfirm = /审批|确认/.test(name);
    const isTdd = /TDD/i.test(name);
    const hasLoop = /循环/.test(name);
    const nodes: FlowNode[] = [start];
    let forkId = "n_start";
    if (hasSpec) {
      nodes.push(
        makeNode({
          id: "n_spec_1",
          kind: "spec",
          title: "设计",
          scopeId: "root",
          parentScopeId: "root",
          parentIds: ["n_start"],
          designStrategy: "arch",
          workerType: "member",
          memberName: defaultMemberName,
          needsConfirm: hasConfirm,
          approvalStrategy: hasConfirm ? "plan" : undefined,
        }),
      );
      forkId = "n_spec_1";
    }
    const scopeId = `scope_${forkId}`;
    const e1 = makeNode({
      id: "n_p_1",
      kind: "execute",
      title: "执行 A",
      scopeId,
      parentScopeId: "root",
      parentIds: [forkId],
      executeStrategy: isTdd ? "tdd" : "direct",
      workerType: "member",
      memberName: defaultMemberName,
    });
    const e2 = makeNode({
      id: "n_p_2",
      kind: "execute",
      title: "执行 B",
      scopeId,
      parentScopeId: "root",
      parentIds: [forkId],
      executeStrategy: isTdd ? "tdd" : "direct",
      workerType: w,
      memberName: defaultMemberName,
    });
    const conv = makeNode({
      id: "n_p_conv",
      kind: "converge",
      title: "收拢",
      scopeId: "root",
      parentScopeId: "root",
      parentIds: ["n_p_1", "n_p_2"],
      convergeOption: "全部汇总",
      workerType: w,
      memberName: defaultMemberName,
    });
    const ver = makeNode({
      id: "n_p_ver",
      kind: "verify",
      title: /终审/.test(name) ? "跨模型终审" : "验收",
      scopeId: "root",
      parentScopeId: "root",
      parentIds: ["n_p_conv"],
      verifyStrategy: /终审/.test(name) ? "cross_review" : "independent",
      verifyWorkerType: vw,
      memberName: defaultMemberName,
      verifyExitMode: hasLoop ? "dual" : "single",
      verifyFailAction: "retry",
      rollbackToId: "n_p_1",
      rollbackCondition: "count_3",
      needsConfirm: true,
      approvalStrategy: "delivery",
    });
    nodes.push(e1, e2, conv, ver);
    return { nodes, scopeDispatch: { [scopeId]: "parallel" }, scopeModes: {}, workflowKind: inferredKind };
  }

  // 3. 排查诊断 → 定点修复 → 回归验收
  if (useBuiltInPresetHeuristics && /排查|诊断/.test(name)) {
    return {
      nodes: [
        start,
        makeNode({
          id: "n_diag",
          kind: "spec",
          title: "排查诊断",
          scopeId: "root",
          parentScopeId: "root",
          parentIds: ["n_start"],
          designStrategy: "research",
          workerType: "member",
          memberName: defaultMemberName,
          readOnly: true,
        }),
        makeNode({
          id: "n_fix",
          kind: "execute",
          title: "定点修复",
          scopeId: "root",
          parentScopeId: "root",
          parentIds: ["n_diag"],
          executeStrategy: "direct",
          workerType: w,
          memberName: defaultMemberName,
        }),
        makeNode({
          id: "n_reg",
          kind: "verify",
          title: "回归验收",
          scopeId: "root",
          parentScopeId: "root",
          parentIds: ["n_fix"],
          verifyStrategy: "independent",
          verifyWorkerType: vw,
          memberName: defaultMemberName,
          verifyExitMode: "dual",
          verifyFailAction: "retry",
          rollbackToId: "n_fix",
          rollbackCondition: "count_2",
        }),
      ],
      scopeDispatch: {},
      scopeModes: {},
      workflowKind: inferredKind,
    };
  }

  // 4. 多端联调直出 → 双端实测验收
  if (useBuiltInPresetHeuristics && /联调|双端/.test(name)) {
    return {
      nodes: [
        start,
        makeNode({
          id: "n_e1",
          kind: "execute",
          title: "多端联调",
          scopeId: "root",
          parentScopeId: "root",
          parentIds: ["n_start"],
          executeStrategy: "verify_as_you_go",
          workerType: w,
          memberName: defaultMemberName,
        }),
        makeNode({
          id: "n_v1",
          kind: "verify",
          title: "双端实测",
          scopeId: "root",
          parentScopeId: "root",
          parentIds: ["n_e1"],
          verifyStrategy: "independent",
          verifyWorkerType: vw,
          memberName: defaultMemberName,
          needsConfirm: true,
          approvalStrategy: "delivery",
        }),
      ],
      scopeDispatch: {},
      scopeModes: {},
      workflowKind: inferredKind,
    };
  }

  // 5. 设计 + 直出
  if (useBuiltInPresetHeuristics && /设计\s*\+\s*直出/.test(name)) {
    return {
      nodes: [
        start,
        makeNode({
          id: "n_s1",
          kind: "spec",
          title: "设计",
          scopeId: "root",
          parentScopeId: "root",
          parentIds: ["n_start"],
          designStrategy: "align",
          workerType: "member",
          memberName: defaultMemberName,
        }),
        makeNode({
          id: "n_e1",
          kind: "execute",
          title: "执行",
          scopeId: "root",
          parentScopeId: "root",
          parentIds: ["n_s1"],
          executeStrategy: "direct",
          workerType: w,
          memberName: defaultMemberName,
        }),
      ],
      scopeDispatch: {},
      scopeModes: {},
      workflowKind: inferredKind,
    };
  }

  // 6. Lossless generic mapper from existing net.nodes + net.edges
  const rawSteps = (net.nodes ?? []).filter((n) => n.type !== "trigger");
  if (rawSteps.length > 0) {
    const triggerId = triggerNode?.id ?? "n_trigger";
    const idMap = new Map<string, string>([[triggerId, "n_start"]]);
    const usedIds = new Set<string>(["n_start"]);
    rawSteps.forEach((step, idx) => {
      const baseId = step.id?.trim() || `n_step_${idx + 1}`;
      const mappedId = usedIds.has(baseId) ? `n_step_${idx + 1}` : baseId;
      usedIds.add(mappedId);
      idMap.set(step.id, mappedId);
    });

    const incomingParents = new Map<string, string[]>();
    for (const edge of net.edges ?? []) {
      const fromMapped = idMap.get(edge.from);
      const toMapped = idMap.get(edge.to);
      if (!fromMapped || !toMapped || fromMapped === toMapped) continue;
      if (edge.condition === "reject") continue;
      const list = incomingParents.get(toMapped) ?? [];
      if (!list.includes(fromMapped)) list.push(fromMapped);
      incomingParents.set(toMapped, list);
    }

    const out: FlowNode[] = [start];
    const scopeDispatchOut: Record<string, DispatchMode> = {};
    let prevId = "n_start";
    rawSteps.forEach((step, idx) => {
      const label = step.label || `步骤 ${idx + 1}`;
      const cfgExtra = (step.config ?? {}) as Record<string, unknown>;
      const blockKind = step.config?.blockKind;
      const isGate = step.type === "gate";
      const isReadOnly =
        isGate ||
        cfgExtra.readOnly === true ||
        cfgExtra.access === "read" ||
        cfgExtra.permissionMode === "read_only" ||
        step.config?.executeMode === "readonly";
      const isVerify = !isGate && (blockKind === "test" || /验收|复审|审查|测试|终审/.test(label));
      const isSpec = !isGate && !isVerify && (blockKind === "design" || blockKind === "interview" || /设计|规格|方案|拆解|调研/.test(label));
      const restoredMemberName =
        (isVerify ? step.config?.reviewerBotName || step.config?.botName : step.config?.botName) ||
        defaultMemberName;
      const id = idMap.get(step.id) ?? `n_step_${idx + 1}`;
      const mappedParents = incomingParents.get(id);
      const parentIds = mappedParents && mappedParents.length > 0 ? mappedParents : [prevId];

      const explicitStrategy = typeof cfgExtra.stageStrategy === "string" ? cfgExtra.stageStrategy : undefined;
      const restoredModel = typeof cfgExtra.model === "string" && cfgExtra.model.trim() ? cfgExtra.model.trim() : undefined;
      const restoredEngine = typeof cfgExtra.engine === "string" && cfgExtra.engine.trim() ? cfgExtra.engine.trim() : undefined;
      const restoredEffort =
        cfgExtra.reasoningEffort === "low" || cfgExtra.reasoningEffort === "medium" || cfgExtra.reasoningEffort === "high"
          ? cfgExtra.reasoningEffort
          : step.config?.effort;

      const explicitNodeMode: NodeMode =
        cfgExtra.nodeMode === "fluid"
          ? "fluid"
          : cfgExtra.nodeMode === "fixed"
            ? "fixed"
            : isFluid
              ? "fluid"
              : "fixed";
      const stepIsFluid = explicitNodeMode === "fluid";

      const designStrategy: DesignStrategy | undefined =
        normalizeDesignStrategy(explicitStrategy) ??
        (stepIsFluid ? undefined : step.config?.interviewFirst ? "research" : "arch");
      const executeStrategy: ExecuteStrategy | undefined =
        normalizeExecuteStrategy(explicitStrategy) ??
        (stepIsFluid
          ? undefined
          : step.config?.tddMode || step.config?.executeMode === "tdd"
            ? "tdd"
            : "direct");
      const verifyStrategy: VerifyStrategy | undefined =
        normalizeVerifyStrategy(explicitStrategy) ??
        (stepIsFluid ? undefined : step.config?.blindMode ? "blind_pick" : "independent");
      const approvalStrategy: ApprovalStrategy | undefined =
        normalizeApprovalStrategy(explicitStrategy) ??
        (isGate || step.config?.requireApproval ? (stepIsFluid ? undefined : "delivery") : undefined);

      out.push(
        makeNode({
          id,
          kind: isVerify ? "verify" : isSpec ? "spec" : "execute",
          title: label,
          scopeId: "root",
          parentScopeId: "root",
          parentIds,
          nodeMode: explicitNodeMode,
          designStrategy,
          executeStrategy,
          verifyStrategy,
          approvalStrategy,
          model: restoredModel,
          engine: restoredEngine,
          reasoningEffort: restoredEffort,
          workerType: step.config?.botName ? "member" : stepIsFluid ? "auto" : w,
          verifyWorkerType: step.config?.reviewerBotName || step.config?.botName ? "member" : stepIsFluid ? "auto" : vw,
          memberName: restoredMemberName,
          needsConfirm: isGate || Boolean(step.config?.requireApproval),
          readOnly: isReadOnly,
          rollbackToId: isVerify && prevId !== "n_start" ? prevId : undefined,
          originalNode: step,
        }),
      );
      prevId = id;
    });

    const mappedPreservedEdges: WorkflowNetEdge[] = (net.edges ?? []).map((e) => ({
      ...e,
      from: idMap.get(e.from) ?? e.from,
      to: idMap.get(e.to) ?? e.to,
    }));
    return {
      nodes: out,
      scopeDispatch: scopeDispatchOut,
      scopeModes: {},
      preservedEdges: mappedPreservedEdges,
      workflowKind: inferredKind,
      ...(inferredFixedLanes !== undefined ? { fixedLaneCount: inferredFixedLanes } : {}),
    };
  }

  return {
    nodes: makeInitialNodes(defaultMemberName, forbidSelf, inferredKind),
    scopeDispatch: {},
    scopeModes: {},
    workflowKind: inferredKind,
    ...(inferredFixedLanes !== undefined ? { fixedLaneCount: inferredFixedLanes } : {}),
  };
}

export function compileBlocksToWorkflowNet(
  name: string,
  nodes: FlowNode[],
  scopeDispatch: Record<string, DispatchMode>,
  preservedEdges?: WorkflowNetEdge[],
  options?: { workflowKind?: WorkflowKind; fixedLaneCount?: number; scopeModes?: Record<string, NodeMode> },
): {
  name: string;
  description: string;
  nodes: WorkflowNetNode[];
  edges: WorkflowNetEdge[];
  workflowKind: WorkflowKind;
  fixedLaneCount?: number;
  summary: string;
} {
  const scopeModes = options?.scopeModes ?? {};
  const hasFluidComponent =
    nodes.some((n) => n.kind !== "start" && getNodeMode(n) === "fluid") ||
    Object.values(scopeModes).some((m) => m === "fluid");
  const workflowKind: WorkflowKind = options?.workflowKind ?? (hasFluidComponent ? "fluid" : "fixed");
  const fixedLaneCount = options?.fixedLaneCount;

  const netNodes: WorkflowNetNode[] = nodes.map((n, idx) => {
    const orig = n.originalNode;
    const type: WorkflowNetNodeType =
      n.kind === "start"
        ? "trigger"
        : orig && (orig.type === "gate" || orig.type === "parallel" || orig.type === "action" || orig.type === "loop")
          ? orig.type
          : n.kind === "rollback"
            ? "loop"
            : n.needsConfirm && n.kind !== "verify" && n.kind !== "spec" && n.kind !== "execute"
              ? "gate"
              : "agent";

    const blockKind: WorkflowBlockKind | undefined =
      n.kind === "start"
        ? undefined
        : n.kind === "spec"
          ? n.designStrategy === "research"
            ? "interview"
            : "design"
          : n.kind === "execute"
            ? "execute"
            : n.kind === "verify"
              ? "test"
              : n.kind === "converge"
                ? "converge"
                : "return";

    const isReadOnlyExecute = n.kind === "execute" && n.readOnly === true && n.executeStrategy !== "tdd" && n.executeStrategy !== "verify_as_you_go";
    const modelMeta: Record<string, unknown> = {
      ...(n.model ? { model: n.model } : {}),
      ...(n.engine ? { engine: n.engine } : {}),
      ...(n.reasoningEffort ? { effort: n.reasoningEffort, reasoningEffort: n.reasoningEffort } : {}),
    };

    const scopeDispatchForNode = n.scopeId !== "root" ? scopeDispatch[n.scopeId] : undefined;
    const scopeModeForNode = n.scopeId !== "root" ? (scopeModes[n.scopeId] ?? "fixed") : undefined;
    const nodeModeForNode = getNodeMode(n);
    const dispatchCategoryMeta: Record<string, unknown> = {
      ...(scopeModeForNode ? { scopeMode: scopeModeForNode } : {}),
      ...(scopeDispatchForNode && scopeDispatchForNode !== "auto"
        ? {
            dispatchCategory:
              scopeDispatchForNode === "blind"
                ? "blind"
                : scopeDispatchForNode === "claim"
                  ? "pool"
                  : "parallel",
            forkStrategy: scopeDispatchForNode,
          }
        : {}),
    };

    const derivedConfig: WorkflowNetNodeConfig =
      n.kind === "start"
        ? ({
            ...(orig?.config ?? {}),
            triggerKind: orig?.config?.triggerKind ?? "manual",
            workflowKind,
            ...(Object.keys(scopeModes).length > 0 ? { scopeModes } : {}),
            ...(fixedLaneCount !== undefined ? { fixedLaneCount } : {}),
          } as WorkflowNetNodeConfig)
        : ({
            ...(orig?.config ?? {}),
            nodeMode: nodeModeForNode,
            ...(blockKind && !orig?.config?.blockKind ? { blockKind } : {}),
            requireApproval: Boolean(n.needsConfirm || type === "gate"),
            ...(n.needsConfirm && n.approvalStrategy ? { approvalStrategy: n.approvalStrategy } : {}),
            ...modelMeta,
            ...dispatchCategoryMeta,
            ...(type === "gate"
              ? {
                  approverKind: orig?.config?.approverKind ?? "requester",
                  readOnly: true,
                  permissionMode: "read_only",
                  ...(n.approvalStrategy ? { stageStrategy: n.approvalStrategy } : {}),
                }
              : {}),
            ...(n.kind === "spec" && type === "agent"
              ? {
                  botName: n.workerType === "member" ? n.memberName || null : null,
                  interviewFirst: n.designStrategy === "research",
                  access: "read",
                  readOnly: true,
                  permissionMode: "read_only",
                  ...(n.designStrategy ? { stageStrategy: n.designStrategy } : {}),
                  instruction:
                    orig?.config?.instruction ||
                    (n.designStrategy ? DESIGN_STRATEGY_LABEL[n.designStrategy] : "AI 动态决定"),
                }
              : {}),
            ...(n.kind === "execute" && type === "agent"
              ? {
                  botName: n.workerType === "member" ? n.memberName || null : null,
                  executeMode:
                    n.executeStrategy === "tdd"
                      ? "tdd"
                      : isReadOnlyExecute
                        ? "readonly"
                        : "direct",
                  tddMode: n.executeStrategy === "tdd",
                  access: isReadOnlyExecute ? "read" : "write",
                  readOnly: isReadOnlyExecute,
                  permissionMode: isReadOnlyExecute ? "read_only" : "general",
                  ...(n.executeStrategy ? { stageStrategy: n.executeStrategy } : {}),
                  instruction:
                    orig?.config?.instruction ||
                    (n.executeStrategy ? EXECUTE_STRATEGY_LABEL[n.executeStrategy] : "AI 动态决定"),
                }
              : {}),
            ...(n.kind === "verify" && type === "agent"
              ? {
                  botName: n.verifyWorkerType === "member" ? n.memberName || null : null,
                  reviewerBotName: n.verifyWorkerType === "member" ? n.memberName || null : null,
                  independentReview: n.verifyWorkerType !== "self",
                  blindMode: n.verifyStrategy === "blind_pick" || n.verifyStrategy === "ai_blind",
                  ...(n.verifyStrategy ? { stageStrategy: n.verifyStrategy } : {}),
                  ...(n.rollbackToId ? { returnTargetNodeId: n.rollbackToId } : {}),
                  instruction:
                    orig?.config?.instruction ||
                    (n.verifyStrategy ? VERIFY_STRATEGY_LABEL[n.verifyStrategy] : "AI 动态决定"),
                }
              : {}),
            ...(n.kind === "converge" && type === "agent"
              ? {
                  botName: n.workerType === "member" ? n.memberName || null : null,
                  convergeMode:
                    n.convergeOption === "盲选拍板" || n.convergeOption === "AI 盲评"
                      ? "blind_judge"
                      : n.convergeOption === "最快通过"
                        ? "merge"
                        : "present_all",
                  instruction: orig?.config?.instruction || n.convergeOption,
                }
              : {}),
            ...(n.kind === "rollback"
              ? {
                  returnTargetNodeId: n.rollbackToId ?? null,
                  ...(n.rollbackCondition === "count_2"
                    ? { returnMaxCount: 2 }
                    : n.rollbackCondition === "count_3"
                      ? { returnMaxCount: 3 }
                      : {}),
                  returnCondition: n.rollbackCondition === "infinite" ? "always" : "on_fail",
                }
              : {}),
          } as WorkflowNetNodeConfig);

    return {
      id: n.id,
      type,
      label: n.title,
      x: orig?.x ?? 200,
      y: orig?.y ?? idx * 120,
      config: derivedConfig,
    };
  });

  const preservedConditionByPair = new Map<string, string>();
  for (const pe of preservedEdges ?? []) {
    if (pe.condition) {
      preservedConditionByPair.set(`${pe.from}->${pe.to}`, pe.condition);
    }
  }

  const netEdges: WorkflowNetEdge[] = [];
  for (const n of nodes) {
    for (const pid of n.parentIds) {
      const cond = preservedConditionByPair.get(`${pid}->${n.id}`);
      netEdges.push({
        id: `e_${pid}_${n.id}`,
        from: pid,
        to: n.id,
        ...(cond ? { condition: cond } : {}),
      });
    }
    if (
      (n.kind === "rollback" || (n.kind === "verify" && n.verifyExitMode === "dual" && n.verifyFailAction === "retry")) &&
      n.rollbackToId
    ) {
      netEdges.push({
        id: `e_rb_${n.id}_${n.rollbackToId}`,
        from: n.id,
        to: n.rollbackToId,
        condition: "reject",
      });
    }
  }

  const serializedPayload: SavedBlockStudioData = {
    workflowKind,
    ...(fixedLaneCount !== undefined ? { fixedLaneCount } : {}),
    nodes,
    scopeDispatch,
    ...(Object.keys(scopeModes).length > 0 ? { scopeModes } : {}),
    ...(preservedEdges && preservedEdges.length > 0 ? { preservedEdges } : {}),
  };
  const serialized = `${BLOCK_STUDIO_MARKER}${JSON.stringify(serializedPayload)}*/`;

  const stepLabels = nodes
    .filter((n) => n.kind !== "start")
    .slice(0, 5)
    .map((n) => n.title);
  const kindLabel = workflowKind === "fluid" ? "流动" : "固定";
  const laneLabel =
    fixedLaneCount !== undefined
      ? `固定 ${fixedLaneCount} 路`
      : workflowKind === "fluid"
        ? "AI 动态拆路"
        : undefined;
  const summary = [kindLabel, laneLabel, stepLabels.join(" → ")].filter(Boolean).join(" · ");

  return {
    name: name.trim() || (workflowKind === "fluid" ? "流动工作流" : "固定工作流"),
    description: serialized,
    nodes: netNodes,
    edges: netEdges,
    workflowKind,
    ...(fixedLaneCount !== undefined ? { fixedLaneCount } : {}),
    summary,
  };
}

/* -------------------------------------------------------------------------- */
/* Modal Component                                                            */
/* -------------------------------------------------------------------------- */

export interface TurnOverrideDraft {
  netName: string;
  workflowKind: "fixed" | "fluid";
  nodes: unknown[];
  edges: unknown[];
  fixedLaneCount?: number;
  summary?: string;
}

export interface WorkflowBlockStudioModalProps {
  open: boolean;
  onClose: () => void;
  net?: WorkflowNetDefinition | null;
  ephemeralMode?: boolean;
  turnOverrideMode?: boolean;
  onApplyTurnOverride?: (draft: TurnOverrideDraft) => void;
  roomName?: string;
  roomBots?: Bot[];
  threadId?: string;
  projectId?: string | null;
  onSaved?: (net: WorkflowNetDefinition) => void;
  onRunStarted?: (run: WorkflowNetRun) => void;
}

export function WorkflowBlockStudioModal({
  open,
  onClose,
  net = null,
  ephemeralMode = false,
  turnOverrideMode = false,
  onApplyTurnOverride,
  roomName,
  roomBots,
  threadId,
  projectId,
  onSaved,
  onRunStarted,
}: WorkflowBlockStudioModalProps) {
  const { snapshot, refreshSnapshot } = useAppState();

  // Assemble allowed formal members from live 3pace workspace: 本群 / 其他群 / 好友
  const allowedMembers = useMemo<AllowedMember[]>(() => {
    const seen = new Set<string>();
    const list: AllowedMember[] = [];

    const roomBotIds = new Set((roomBots ?? []).map((b) => b.id));
    for (const b of roomBots ?? []) {
      if (!b.name || seen.has(b.name)) continue;
      seen.add(b.name);
      list.push({ id: b.id, name: b.name, source: "本群" });
    }

    // Bots from other groups in snapshot
    const allBots = snapshot?.bots ?? [];
    const groups = snapshot?.groups ?? [];
    for (const g of groups) {
      const gBotIds = (g as { memberBotIds?: string[]; botIds?: string[] }).memberBotIds
        ?? (g as { botIds?: string[] }).botIds
        ?? [];
      for (const bid of gBotIds) {
        if (roomBotIds.has(bid)) continue;
        const bot = allBots.find((b) => b.id === bid);
        if (!bot?.name || seen.has(bot.name)) continue;
        seen.add(bot.name);
        list.push({ id: bot.id, name: bot.name, source: "其他群", badge: g.name.slice(0, 6) });
      }
    }

    // Remaining bots not in roomBots -> treat as 其他群
    for (const bot of allBots) {
      if (roomBotIds.has(bot.id) || !bot.name || seen.has(bot.name)) continue;
      seen.add(bot.name);
      list.push({ id: bot.id, name: bot.name, source: "其他群", badge: "空间" });
    }

    // Friends from snapshot (if any)
    const friends = (snapshot as { friends?: Array<{ id: string; name?: string; displayName?: string }> } | null)?.friends ?? [];
    for (const f of friends) {
      const name = f.displayName || f.name;
      if (!name || seen.has(name)) continue;
      seen.add(name);
      list.push({ id: f.id, name, source: "好友", badge: "好友" });
    }

    return list.length > 0 ? list : [...FALLBACK_MEMBERS];
  }, [roomBots, snapshot]);

  const defaultMemberName = allowedMembers[0]?.name ?? "Luna";

  const memberDisplayLabel = useCallback(
    (name: string) => {
      const m = allowedMembers.find((x) => x.name === name);
      if (!m) return name;
      return m.badge ? `${m.name}·${m.badge}` : m.name;
    },
    [allowedMembers],
  );

  const composerModelOptions = useMemo(
    () =>
      buildLiveModelOptions([], snapshot?.models ?? []).map((opt) => ({
        model: opt.model,
        label: opt.label,
        engine: opt.engine,
      })),
    [snapshot?.models],
  );

  const forbidSelfExecute = false;
  const [memberSourceTab, setMemberSourceTab] = useState<"本群" | "其他群" | "好友">("本群");
  const [workflowName, setWorkflowName] = useState<string>(() => (net?.name ? net.name : ""));
  const [saving, setSaving] = useState(false);
  const [nodes, setNodes] = useState<FlowNode[]>(() => parseWorkflowNetToBlocks(net, defaultMemberName, false).nodes);
  const [scopeDispatch, setScopeDispatch] = useState<Record<string, DispatchMode>>(
    () => parseWorkflowNetToBlocks(net, defaultMemberName, false).scopeDispatch,
  );
  const [scopeModes, setScopeModes] = useState<Record<string, NodeMode>>(
    () => parseWorkflowNetToBlocks(net, defaultMemberName, false).scopeModes,
  );
  const [preservedEdges, setPreservedEdges] = useState<WorkflowNetEdge[]>(
    () => parseWorkflowNetToBlocks(net, defaultMemberName, false).preservedEdges ?? [],
  );
  const [selectedIds, setSelectedIds] = useState<string[]>(["n_start"]);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [selectedScopeId, setSelectedScopeId] = useState<string | null>(null);

  const forbidSelfRef = useRef(forbidSelfExecute);
  forbidSelfRef.current = forbidSelfExecute;

  useEffect(() => {
    if (!open) return;
    const parsed = parseWorkflowNetToBlocks(net, defaultMemberName, forbidSelfRef.current);
    setWorkflowName(net?.name ? net.name : "");
    setNodes(parsed.nodes);
    setScopeDispatch(parsed.scopeDispatch);
    setScopeModes(parsed.scopeModes);
    setPreservedEdges(parsed.preservedEdges ?? []);
    const initialSelected = parsed.nodes[Math.min(1, parsed.nodes.length - 1)]?.id ?? "n_start";
    setSelectedIds([initialSelected]);
    setFocusedId(initialSelected !== "n_start" ? initialSelected : null);
    setSelectedScopeId(null);
    setConvergeMode(false);
    setConvergePickedIds([]);
    setPan({ x: 0, y: 0 });
    setZoom(1);
  }, [open, net, defaultMemberName]);

  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [convergeMode, setConvergeMode] = useState(false);
  const [convergePickedIds, setConvergePickedIds] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [panning, setPanning] = useState<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

  const counterRef = useRef(2);

  const flash = useCallback((msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice((cur) => (cur === msg ? null : cur)), 2800);
  }, []);

  const selectedId = selectedIds[selectedIds.length - 1] ?? "n_start";
  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const nodeMap = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const { positions, scopeBoxes } = useMemo(() => computeLayout(nodes), [nodes]);
  const infiniteIds = useMemo(() => findInfiniteNodeIds(nodes), [nodes]);
  const deleteCheck = useMemo(
    () => validateDeletion(nodes, selectedIdSet, scopeDispatch, scopeModes),
    [nodes, selectedIdSet, scopeDispatch, scopeModes],
  );

  const lockedConvergeScope = useMemo(() => {
    if (!convergeMode || convergePickedIds.length === 0) return null;
    return nodeMap.get(convergePickedIds[0]!)?.scopeId ?? null;
  }, [convergeMode, convergePickedIds, nodeMap]);

  const updateNode = useCallback((id: string, patch: Partial<FlowNode>) => {
    setNodes((prev) => prev.map((n) => (n.id === id ? { ...n, ...patch } : n)));
  }, []);

  const handleSetNodeMode = useCallback(
    (nodeId: string, nextMode: NodeMode) => {
      setNodes((prev) =>
        prev.map((n) => {
          if (n.id !== nodeId) return n;
          if (getNodeMode(n) === nextMode) return n;
          const isBlindLocked = Boolean(
            n.lockedByBlindScopeId && scopeDispatch[n.lockedByBlindScopeId] === "blind",
          );
          if (nextMode === "fluid") {
            return {
              ...n,
              nodeMode: "fluid",
              workerType: "auto",
              verifyWorkerType: "auto",
              designStrategy: n.kind === "spec" ? undefined : n.designStrategy,
              executeStrategy: n.kind === "execute" ? undefined : n.executeStrategy,
              verifyStrategy: n.kind === "verify" ? (isBlindLocked ? n.verifyStrategy : undefined) : n.verifyStrategy,
              approvalStrategy: n.needsConfirm ? undefined : n.approvalStrategy,
              model: undefined,
              engine: undefined,
              reasoningEffort: undefined,
            };
          }
          return {
            ...n,
            nodeMode: "fixed",
            workerType: n.workerType === "auto" ? (forbidSelfExecute ? "member" : "temp") : n.workerType,
            verifyWorkerType:
              n.verifyWorkerType === "auto" ? (forbidSelfExecute ? "member" : "temp") : n.verifyWorkerType,
            designStrategy: n.kind === "spec" ? (n.designStrategy ?? "arch") : n.designStrategy,
            executeStrategy: n.kind === "execute" ? (n.executeStrategy ?? "tdd") : n.executeStrategy,
            verifyStrategy: n.kind === "verify" ? (n.verifyStrategy ?? "independent") : n.verifyStrategy,
            approvalStrategy: n.needsConfirm
              ? (n.approvalStrategy ?? (n.kind === "spec" ? "plan" : "delivery"))
              : n.approvalStrategy,
          };
        }),
      );
      flash(
        nextMode === "fluid"
          ? "已切换为「流动」：策略、模型与指派默认由 AI 动态决定"
          : "已切换为「固定」：显式锁定此组件的策略、模型与指派",
      );
    },
    [scopeDispatch, forbidSelfExecute, flash],
  );

  const handleSetScopeDispatch = useCallback(
    (scopeId: string, nextMode: DispatchMode) => {
      const current = scopeDispatch[scopeId] ?? "parallel";
      if (current === nextMode) return;
      setScopeDispatch((prev) => ({ ...prev, [scopeId]: nextMode }));

      if (nextMode === "blind") {
        setNodes((prev) => {
          const scopeMembers = prev.filter((n) => n.scopeId === scopeId);
          if (scopeMembers.length === 0) return prev;
          const parentScopeId = scopeMembers[0]!.parentScopeId;

          const existingConv = prev.find((n) => n.blindConvergeForScopeId === scopeId);
          if (existingConv) {
            return prev.map((n) =>
              n.id === existingConv.id
                ? { ...n, convergeOption: "盲选拍板" }
                : n.parentIds.includes(existingConv.id) && n.kind === "verify"
                  ? { ...n, verifyStrategy: "blind_pick", lockedByBlindScopeId: scopeId }
                  : n,
            );
          }

          const scopeIds = new Set(scopeMembers.map((m) => m.id));
          const hasChildInScope = new Set<string>();
          for (const m of scopeMembers) {
            for (const pid of m.parentIds) {
              if (scopeIds.has(pid)) hasChildInScope.add(pid);
            }
          }
          const leaves = scopeMembers.filter((m) => !hasChildInScope.has(m.id));

          const existingOrdinaryConv = prev.find(
            (n) => n.kind === "converge" && n.parentIds.some((pid) => scopeIds.has(pid)),
          );
          if (existingOrdinaryConv) {
            const existingVerifyChild = prev.find(
              (n) => n.kind === "verify" && n.parentIds.includes(existingOrdinaryConv.id),
            );
            if (existingVerifyChild) {
              return prev.map((n) =>
                n.id === existingOrdinaryConv.id
                  ? { ...n, convergeOption: "盲选拍板", blindConvergeForScopeId: scopeId }
                  : n.id === existingVerifyChild.id
                    ? { ...n, verifyStrategy: "blind_pick", lockedByBlindScopeId: scopeId }
                    : n,
              );
            }
            const vId = uid("verify");
            return [
              ...prev.map((n) =>
                n.id === existingOrdinaryConv.id
                  ? { ...n, convergeOption: "盲选拍板" as const, blindConvergeForScopeId: scopeId }
                  : n,
              ),
              makeNode({
                id: vId,
                kind: "verify",
                title: "盲审验收",
                scopeId: existingOrdinaryConv.scopeId,
                parentScopeId: existingOrdinaryConv.parentScopeId,
                parentIds: [existingOrdinaryConv.id],
                verifyStrategy: "blind_pick",
                verifyWorkerType: forbidSelfExecute ? "member" : "temp",
                memberName: defaultMemberName,
                needsConfirm: true,
                approvalStrategy: "delivery",
                lockedByBlindScopeId: scopeId,
              }),
            ];
          }

          const convId = uid("conv");
          const vId = uid("verify");
          return [
            ...prev,
            makeNode({
              id: convId,
              kind: "converge",
              title: "盲选收拢",
              scopeId: parentScopeId,
              parentScopeId: "root",
              parentIds: leaves.map((l) => l.id),
              convergeOption: "盲选拍板",
              workerType: forbidSelfExecute ? "member" : "temp",
              memberName: defaultMemberName,
              blindConvergeForScopeId: scopeId,
            }),
            makeNode({
              id: vId,
              kind: "verify",
              title: "盲审验收",
              scopeId: parentScopeId,
              parentScopeId: "root",
              parentIds: [convId],
              verifyStrategy: "blind_pick",
              verifyWorkerType: forbidSelfExecute ? "member" : "temp",
              memberName: defaultMemberName,
              needsConfirm: true,
              approvalStrategy: "delivery",
              lockedByBlindScopeId: scopeId,
            }),
          ];
        });
        flash("已切换为「盲选竞标」：自动绑定末端「收拢 → 盲选拍板验收」");
      } else if (current === "blind") {
        setNodes((prev) =>
          prev.map((n) => {
            if (n.lockedByBlindScopeId === scopeId) {
              return {
                ...n,
                lockedByBlindScopeId: undefined,
                verifyStrategy: getNodeMode(n) === "fluid" ? undefined : "independent",
              };
            }
            if (n.blindConvergeForScopeId === scopeId) {
              return { ...n, blindConvergeForScopeId: undefined };
            }
            return n;
          }),
        );
        flash("已退出「盲选竞标」：末端验收已解锁，可自由编辑或删除");
      }
    },
    [scopeDispatch, forbidSelfExecute, defaultMemberName, flash],
  );

  const handleSetScopeMode = useCallback(
    (scopeId: string, nextMode: NodeMode) => {
      const currentMode = scopeModes[scopeId] ?? "fixed";
      if (currentMode === nextMode) return;
      setScopeModes((prev) => ({ ...prev, [scopeId]: nextMode }));

      if (nextMode === "fluid") {
        setScopeDispatch((prev) => ({ ...prev, [scopeId]: "auto" }));
        setNodes((prev) => {
          const unlocked = prev.map((n) => {
            if (n.lockedByBlindScopeId === scopeId) {
              return { ...n, lockedByBlindScopeId: undefined };
            }
            if (n.blindConvergeForScopeId === scopeId) {
              return { ...n, blindConvergeForScopeId: undefined };
            }
            return n;
          });
          const collapsed = collapseScopeToSingleLane(unlocked, scopeId);
          if (collapsed.removedIds.size > 0 && collapsed.keptEntryId) {
            setSelectedIds((sel) =>
              sel.some((id) => collapsed.removedIds.has(id)) ? [collapsed.keptEntryId!] : sel,
            );
            setFocusedId((fid) => (fid && collapsed.removedIds.has(fid) ? null : fid));
          }
          return collapsed.nodes;
        });
        flash("已切换为「流动并行」：收拢为单路模板，运行时由 AI 动态展开为 N 路");
      } else {
        setScopeDispatch((prev) => ({
          ...prev,
          [scopeId]: prev[scopeId] === "auto" || !prev[scopeId] ? "parallel" : prev[scopeId],
        }));
        flash("已切换为「固定并行」：可自由添加多条独立分支");
      }
    },
    [scopeModes, flash],
  );

  const handleAddBlock = useCallback(
    (kind: "spec" | "execute" | "verify" | "rollback") => {
      setConvergeMode(false);
      setConvergePickedIds([]);
      const anchor = nodeMap.get(selectedId) ?? nodes[nodes.length - 1];
      if (!anchor) return;
      const id = uid(kind);
      const defaultWorker: WorkerType = forbidSelfExecute ? "member" : "temp";
      const next = makeNode({
        id,
        kind,
        title: `${KIND_META[kind].label} ${counterRef.current++}`,
        scopeId: anchor.scopeId,
        parentScopeId: anchor.parentScopeId,
        parentIds: [anchor.id],
        nodeMode: "fixed",
        designStrategy: "arch",
        executeStrategy: "tdd",
        verifyStrategy: "independent",
        workerType: defaultWorker,
        verifyWorkerType: forbidSelfExecute ? "member" : "temp",
        memberName: defaultMemberName,
        rollbackToId: kind === "rollback" || kind === "verify" ? (anchor.kind === "start" ? undefined : anchor.id) : undefined,
      });

      setNodes((prev) => {
        const blindConv = prev.find(
          (n) => n.blindConvergeForScopeId === anchor.scopeId && n.parentIds.includes(anchor.id),
        );
        if (blindConv) {
          return [
            ...prev.map((n) =>
              n.id === blindConv.id
                ? { ...n, parentIds: n.parentIds.map((pid) => (pid === anchor.id ? id : pid)) }
                : n,
            ),
            next,
          ];
        }
        return [...prev, next];
      });
      setSelectedIds([id]);
      setFocusedId(id);
      setSelectedScopeId(null);
    },
    [nodeMap, selectedId, nodes, forbidSelfExecute, defaultMemberName],
  );

  const handleInsertBetween = useCallback(
    (parentId: string, childId: string) => {
      const parent = nodeMap.get(parentId);
      const child = nodeMap.get(childId);
      if (!parent || !child) return;
      const id = uid("exec");
      const newBlock = makeNode({
        id,
        kind: "execute",
        title: `执行 ${counterRef.current++}`,
        scopeId: child.scopeId,
        parentScopeId: child.parentScopeId,
        parentIds: [parentId],
        workerType: forbidSelfExecute ? "member" : "temp",
        memberName: defaultMemberName,
      });
      setNodes((prev) => [
        ...prev.map((n) =>
          n.id === childId
            ? { ...n, parentIds: n.parentIds.map((p) => (p === parentId ? id : p)) }
            : n,
        ),
        newBlock,
      ]);
      setSelectedIds([id]);
      setFocusedId(null);
    },
    [nodeMap, forbidSelfExecute, defaultMemberName],
  );

  const spawnBranchFromNode = useCallback(
    (forkNodeId: string) => {
      const forkNode = nodeMap.get(forkNodeId);
      if (!forkNode) return;
      const childScopeId = `scope_${forkNode.id}`;
      if (scopeModes[childScopeId] === "fluid") {
        flash("流动并行仅设计单路模板，切换为「固定」后可添加多路分支");
        return;
      }
      const directChildren = nodes.filter((n) => n.parentIds.includes(forkNode.id));
      const existingInChildScope = directChildren.filter((n) => n.scopeId === childScopeId);
      const defaultWorker: WorkerType = forbidSelfExecute ? "member" : "temp";

      if (existingInChildScope.length > 0) {
        const bNew = uid("exec");
        const newNode = makeNode({
          id: bNew,
          kind: "execute",
          title: `执行 ${counterRef.current++}`,
          scopeId: childScopeId,
          parentScopeId: forkNode.scopeId,
          parentIds: [forkNode.id],
          workerType: defaultWorker,
          memberName: defaultMemberName,
        });
        setNodes((prev) => {
          const blindConv = prev.find((n) => n.blindConvergeForScopeId === childScopeId);
          if (blindConv) {
            return [
              ...prev.map((n) => (n.id === blindConv.id ? { ...n, parentIds: [...n.parentIds, bNew] } : n)),
              newNode,
            ];
          }
          return [...prev, newNode];
        });
        setSelectedIds([bNew]);
        setFocusedId(null);
        return;
      }

      if (directChildren.length > 0) {
        setScopeDispatch((prev) => ({ ...prev, [childScopeId]: prev[childScopeId] ?? "parallel" }));
        const toPromote = new Set<string>();
        const queue = directChildren.map((c) => c.id);
        while (queue.length > 0) {
          const cid = queue.shift()!;
          if (toPromote.has(cid)) continue;
          toPromote.add(cid);
          for (const n of nodes) {
            if (n.parentIds.includes(cid) && n.scopeId === forkNode.scopeId) queue.push(n.id);
          }
        }
        const bNew = uid("exec");
        const cloneKind = directChildren[0]!.kind === "spec" ? "spec" : "execute";
        setNodes((prev) => [
          ...prev.map((n) => (toPromote.has(n.id) ? { ...n, scopeId: childScopeId, parentScopeId: forkNode.scopeId } : n)),
          makeNode({
            id: bNew,
            kind: cloneKind,
            title: `${KIND_META[cloneKind].label} ${counterRef.current++}`,
            scopeId: childScopeId,
            parentScopeId: forkNode.scopeId,
            parentIds: [forkNode.id],
            workerType: defaultWorker,
            memberName: defaultMemberName,
          }),
        ]);
        setSelectedIds([bNew]);
        setFocusedId(null);
        return;
      }

      setScopeDispatch((prev) => ({ ...prev, [childScopeId]: prev[childScopeId] ?? "parallel" }));
      const b1 = uid("exec");
      const b2 = uid("exec");
      setNodes((prev) => [
        ...prev,
        makeNode({
          id: b1,
          kind: "execute",
          title: `执行 ${counterRef.current++}`,
          scopeId: childScopeId,
          parentScopeId: forkNode.scopeId,
          parentIds: [forkNode.id],
          workerType: "member",
          memberName: defaultMemberName,
        }),
        makeNode({
          id: b2,
          kind: "execute",
          title: `执行 ${counterRef.current++}`,
          scopeId: childScopeId,
          parentScopeId: forkNode.scopeId,
          parentIds: [forkNode.id],
          workerType: defaultWorker,
          memberName: defaultMemberName,
        }),
      ]);
      setSelectedIds([b2]);
      setFocusedId(null);
      setSelectedScopeId(childScopeId);
    },
    [nodeMap, nodes, scopeModes, forbidSelfExecute, defaultMemberName, flash],
  );

  const handleToggleConverge = useCallback(() => {
    setFocusedId(null);
    if (convergeMode) {
      setConvergeMode(false);
      setConvergePickedIds([]);
      return;
    }
    if (!nodes.some((n) => n.scopeId !== "root")) {
      flash("请先添加一个「分支」，再点选同一空间内的模块收拢");
      return;
    }
    setConvergeMode(true);
    setConvergePickedIds([]);
  }, [convergeMode, nodes, flash]);

  const commitConverge = useCallback(
    (pickedIds: string[]) => {
      if (pickedIds.length < 2) {
        flash("请至少点击 2 个同一分支空间内的模块");
        return;
      }
      const picked = pickedIds.map((id) => nodeMap.get(id)).filter((n): n is FlowNode => Boolean(n));
      const scope = picked[0]!.scopeId;
      if (picked.some((n) => n.scopeId !== scope)) {
        flash("不能跨多个分支空间收拢");
        return;
      }
      if (picked.some((n) => infiniteIds.has(n.id))) {
        flash("包含「无限回退 ∞」的分支不可收拢");
        return;
      }
      const id = uid("conv");
      setNodes((prev) => [
        ...prev,
        makeNode({
          id,
          kind: "converge",
          title: `收拢 ${counterRef.current++}`,
          scopeId: picked[0]!.parentScopeId,
          parentScopeId: "root",
          parentIds: picked.map((n) => n.id),
          workerType: forbidSelfExecute ? "member" : "temp",
          memberName: defaultMemberName,
          convergeOption: scopeDispatch[scope] === "blind" ? "盲选拍板" : "全部汇总",
        }),
      ]);
      setSelectedIds([id]);
      setFocusedId(null);
      setConvergeMode(false);
      setConvergePickedIds([]);
    },
    [nodeMap, infiniteIds, scopeDispatch, forbidSelfExecute, defaultMemberName, flash],
  );

  const handleNodeClick = useCallback(
    (node: FlowNode, e: React.MouseEvent) => {
      if (convergeMode) {
        if (node.scopeId === "root") {
          flash("请点击分支空间内的模块");
          return;
        }
        if (infiniteIds.has(node.id)) {
          flash("无限循环分支不可收拢");
          return;
        }
        if (convergePickedIds.includes(node.id)) {
          setConvergePickedIds((prev) => prev.filter((id) => id !== node.id));
          return;
        }
        if (lockedConvergeScope && node.scopeId !== lockedConvergeScope) {
          flash("不能跨多个分支空间收拢");
          return;
        }
        setConvergePickedIds((prev) => [...prev, node.id]);
        return;
      }

      if (e.metaKey || e.ctrlKey) {
        setFocusedId(null);
        setSelectedScopeId(null);
        setSelectedIds((prev) => (prev.includes(node.id) ? prev.filter((id) => id !== node.id) : [...prev, node.id]));
        return;
      }

      setSelectedIds([node.id]);
      setSelectedScopeId(null);
      setFocusedId(node.kind === "start" ? null : node.id);
    },
    [convergeMode, infiniteIds, convergePickedIds, lockedConvergeScope, flash],
  );

  const handleToggleEdit = useCallback(
    (node: FlowNode) => {
      if (convergeMode || node.kind === "start") return;
      setSelectedIds([node.id]);
      setSelectedScopeId(null);
      setFocusedId((cur) => (cur === node.id ? null : node.id));
    },
    [convergeMode],
  );

  const handleDeleteSelected = useCallback(() => {
    const check = validateDeletion(nodes, selectedIdSet, scopeDispatch, scopeModes);
    if (!check.canDelete) {
      if (check.reason) flash(check.reason);
      return;
    }
    const nextNodes = unwrapSingletonScopes(
      nodes
        .filter((n) => !selectedIdSet.has(n.id))
        .map((n) => ({
          ...n,
          parentIds: n.parentIds.filter((pid) => !selectedIdSet.has(pid)),
          rollbackToId: n.rollbackToId && selectedIdSet.has(n.rollbackToId) ? undefined : n.rollbackToId,
        })),
      scopeModes,
    );
    setNodes(nextNodes);
    const fallback = nextNodes[nextNodes.length - 1]?.id ?? "n_start";
    setSelectedIds([fallback]);
    setFocusedId(null);
    setSelectedScopeId(null);
  }, [nodes, selectedIdSet, scopeDispatch, scopeModes, flash]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
        return;
      }
      if (e.key === "Backspace" || e.key === "Delete") {
        if (!convergeMode && selectedIds.length > 0) {
          e.preventDefault();
          handleDeleteSelected();
        }
      } else if (e.key === "Escape") {
        e.preventDefault();
        if (focusedId || selectedScopeId || convergeMode || selectedIds.length > 1) {
          setFocusedId(null);
          setSelectedScopeId(null);
          setConvergeMode(false);
          setConvergePickedIds([]);
          if (selectedIds.length > 1) {
            setSelectedIds([selectedIds[selectedIds.length - 1]!]);
          }
        } else {
          onClose();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, convergeMode, focusedId, selectedScopeId, selectedIds, handleDeleteSelected, onClose]);

  const handleSaveOrRun = useCallback(async () => {
    if (saving) return;
    setSaving(true);
    try {
      const compiled = compileBlocksToWorkflowNet(
        workflowName,
        nodes,
        scopeDispatch,
        preservedEdges,
        { scopeModes },
      );

      if (turnOverrideMode) {
        onApplyTurnOverride?.({
          netName: compiled.name,
          workflowKind: compiled.workflowKind,
          nodes: compiled.nodes,
          edges: compiled.edges,
          ...(compiled.fixedLaneCount !== undefined ? { fixedLaneCount: compiled.fixedLaneCount } : {}),
          summary: compiled.summary,
        });
        onClose();
        return;
      }

      const existingTargetId = net?.id ?? null;
      if (ephemeralMode) {
        if (!threadId) {
          flash("缺少会话上下文，无法直接启动");
          return;
        }
        const res = await desktopApi.runEphemeralWorkflowNet({
          name: compiled.name,
          nodes: compiled.nodes,
          edges: compiled.edges,
          threadId,
        });
        if (res.ok && res.run) {
          onRunStarted?.(res.run);
          await refreshSnapshot();
          onClose();
        } else {
          flash(res.error ?? "启动失败，请稍后重试");
        }
        return;
      }

      if (existingTargetId) {
        const res = await desktopApi.updateWorkflowNet(existingTargetId, {
          name: compiled.name,
          description: compiled.description,
          nodes: compiled.nodes,
          edges: compiled.edges,
        });
        if (res.ok && res.net) {
          await refreshSnapshot();
          onSaved?.(res.net);
          flash(`已保存「${res.net.name}」`);
          if (!net?.id) onClose();
        } else {
          flash(res.error ?? "保存失败");
        }
      } else {
        const res = await desktopApi.createWorkflowNet({
          name: compiled.name,
          description: compiled.description,
          kind: "run",
          nodes: compiled.nodes,
          edges: compiled.edges,
          projectId: projectId ?? null,
        });
        if (res.ok && res.net) {
          await refreshSnapshot();
          onSaved?.(res.net);
          flash(`已创建「${res.net.name}」`);
          onClose();
        } else {
          flash(res.error ?? "创建失败");
        }
      }
    } finally {
      setSaving(false);
    }
  }, [
    saving,
    workflowName,
    nodes,
    scopeDispatch,
    scopeModes,
    preservedEdges,
    turnOverrideMode,
    onApplyTurnOverride,
    ephemeralMode,
    threadId,
    projectId,
    net,
    onRunStarted,
    onSaved,
    refreshSnapshot,
    onClose,
    flash,
  ]);

  const handleReset = () => {
    counterRef.current = 2;
    const parsed = parseWorkflowNetToBlocks(net, defaultMemberName, forbidSelfExecute);
    setNodes(parsed.nodes);
    setScopeDispatch(parsed.scopeDispatch);
    setScopeModes(parsed.scopeModes);
    setPreservedEdges(parsed.preservedEdges ?? []);
    const initialSelected = parsed.nodes[Math.min(1, parsed.nodes.length - 1)]?.id ?? "n_start";
    setSelectedIds([initialSelected]);
    setFocusedId(initialSelected !== "n_start" ? initialSelected : null);
    setSelectedScopeId(null);
    setConvergeMode(false);
    setConvergePickedIds([]);
    setPan({ x: 0, y: 0 });
    setZoom(1);
  };

  const globalBounds = useMemo(() => {
    let minX = -BASE_W / 2;
    let maxX = BASE_W / 2;
    for (const p of positions.values()) {
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x + p.w);
    }
    return { minX, maxX };
  }, [positions]);

  const renderCardValue = (node: FlowNode): { text: string; isDynamic: boolean } => {
    const isFluid = getNodeMode(node) === "fluid";
    const modelTag = node.model ? ` · ${node.model.split("/").pop()?.slice(0, 14) ?? node.model}` : "";
    if (node.kind === "start") {
      return { text: "流程入口", isDynamic: false };
    }
    if (node.kind === "spec") {
      if (isFluid && !node.designStrategy) {
        return { text: `AI 动态决定${modelTag}`, isDynamic: true };
      }
      const label = node.designStrategy ? DESIGN_STRATEGY_LABEL[node.designStrategy] : "架构设计";
      return { text: `${label}${modelTag}`, isDynamic: false };
    }
    if (node.kind === "execute") {
      if (isFluid && !node.executeStrategy) {
        return { text: `AI 动态决定${modelTag}`, isDynamic: true };
      }
      const label = node.executeStrategy ? EXECUTE_STRATEGY_LABEL[node.executeStrategy] : "TDD 驱动";
      return { text: `${label}${modelTag}`, isDynamic: false };
    }
    if (node.kind === "verify") {
      const strategyText =
        isFluid && !node.verifyStrategy
          ? "AI 动态决定"
          : node.verifyStrategy
            ? VERIFY_STRATEGY_LABEL[node.verifyStrategy]
            : "独立验收";
      const who =
        node.verifyWorkerType === "auto"
          ? "AI 动态"
          : node.verifyWorkerType === "self"
            ? "自验"
            : node.verifyWorkerType === "temp"
              ? "临时工"
              : memberDisplayLabel(node.memberName);
      return {
        text: `${strategyText} · ${who}`,
        isDynamic: isFluid && (!node.verifyStrategy || node.verifyWorkerType === "auto"),
      };
    }
    if (node.kind === "converge") return { text: `${node.convergeOption}${modelTag}`, isDynamic: false };
    if (node.kind === "rollback") {
      const t = node.rollbackToId ? nodeMap.get(node.rollbackToId)?.title ?? "上游" : "上游";
      const c =
        node.rollbackCondition === "infinite"
          ? "无限 ∞"
          : node.rollbackCondition === "until_pass"
            ? "直到通过"
            : node.rollbackCondition === "count_2"
              ? "最多 2 次"
              : "最多 3 次";
      return { text: `→ ${t} · ${c}`, isDynamic: false };
    }
    return { text: "", isDynamic: false };
  };

  type SegOption = {
    key: string;
    label: string;
    active: boolean;
    danger?: boolean;
    fluid?: boolean;
    disabled?: boolean;
    icon?: "confirm" | "member" | "temp" | "self" | "lock" | "auto";
    onClick: () => void;
  };

  const renderSegStrip = (items: SegOption[]) => (
    <div className="inline-flex items-center rounded-full bg-zinc-100/95 p-0.5">
      {items.map((item) => (
        <button
          key={item.key}
          type="button"
          disabled={item.disabled}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            if (!item.disabled) item.onClick();
          }}
          className="inline-flex h-6.5 items-center gap-1 whitespace-nowrap rounded-full border-0 px-2.5 text-[11px] font-medium transition-colors disabled:opacity-45 cursor-pointer"
          style={{
            background: item.active
              ? item.danger
                ? "#DC2626"
                : item.fluid
                  ? "#059669"
                  : "#0D0D0D"
              : "transparent",
            color: item.active
              ? "#FFFFFF"
              : item.danger
                ? "#B91C1C"
                : item.fluid
                  ? "#047857"
                  : "#52525B",
          }}
        >
          {item.icon === "auto" ? <Sparkles size={10} /> : null}
          {item.icon === "temp" ? <UserPlus size={10.5} /> : null}
          {item.icon === "member" ? <User size={10.5} /> : null}
          {item.icon === "self" ? <UserCheck size={10.5} /> : null}
          {item.icon === "confirm" ? <ShieldCheck size={10.5} /> : null}
          {item.icon === "lock" ? <Lock size={10} /> : null}
          <span>{item.label}</span>
        </button>
      ))}
    </div>
  );

  const focusedNode = !convergeMode && focusedId ? nodeMap.get(focusedId) ?? null : null;
  const selectedScopeBox = useMemo(
    () => (!convergeMode && selectedScopeId ? scopeBoxes.find((b) => b.scopeId === selectedScopeId) ?? null : null),
    [convergeMode, selectedScopeId, scopeBoxes],
  );

  const focusedConfig = useMemo(() => {
    if (!focusedNode || focusedNode.kind === "start") return null;
    const isFluid = getNodeMode(focusedNode) === "fluid";

    const confirmGroup: SegOption[] = [
      {
        key: "confirm-off",
        label: "免审批",
        active: !focusedNode.needsConfirm,
        onClick: () => updateNode(focusedNode.id, { needsConfirm: false }),
      },
      {
        key: "confirm-on",
        label: "需审批",
        active: focusedNode.needsConfirm,
        icon: "confirm",
        onClick: () =>
          updateNode(focusedNode.id, {
            needsConfirm: true,
            approvalStrategy:
              focusedNode.approvalStrategy ??
              (isFluid ? undefined : focusedNode.kind === "spec" ? "plan" : "delivery"),
          }),
      },
    ];

    const approvalStrategyGroup: SegOption[] | null = focusedNode.needsConfirm
      ? [
          ...(isFluid
            ? [
                {
                  key: "ap-auto",
                  label: "AI 动态决定",
                  active: !focusedNode.approvalStrategy,
                  fluid: true,
                  icon: "auto" as const,
                  onClick: () => updateNode(focusedNode.id, { approvalStrategy: undefined }),
                },
              ]
            : []),
          ...APPROVAL_STRATEGY_OPTIONS.map((opt) => ({
            key: `ap-${opt.id}`,
            label: opt.label,
            active: focusedNode.approvalStrategy === opt.id,
            onClick: () => updateNode(focusedNode.id, { approvalStrategy: opt.id }),
          })),
        ]
      : null;

    if (focusedNode.kind === "rollback") {
      const targets = getUpstreamAncestors(nodes, focusedNode.id);
      return {
        isFluid,
        workerGroup: null as SegOption[] | null,
        showMemberPicker: false,
        showModelRow: false,
        primaryGroup: targets.map((t) => ({
          key: `t-${t.id}`,
          label: `→ ${t.title}`,
          active: focusedNode.rollbackToId === t.id,
          danger: true,
          onClick: () => updateNode(focusedNode.id, { rollbackToId: t.id }),
        })),
        secondaryGroup: [
          { key: "until_pass", label: "直到通过", active: focusedNode.rollbackCondition === "until_pass", onClick: () => updateNode(focusedNode.id, { rollbackCondition: "until_pass" }) },
          { key: "count_2", label: "最多 2 次", active: focusedNode.rollbackCondition === "count_2", onClick: () => updateNode(focusedNode.id, { rollbackCondition: "count_2" }) },
          { key: "count_3", label: "最多 3 次", active: focusedNode.rollbackCondition === "count_3", onClick: () => updateNode(focusedNode.id, { rollbackCondition: "count_3" }) },
          { key: "infinite", label: "无限 ∞", active: focusedNode.rollbackCondition === "infinite", danger: true, onClick: () => updateNode(focusedNode.id, { rollbackCondition: "infinite" }) },
        ] as SegOption[],
        confirmGroup,
        approvalStrategyGroup,
        verifyDualGroups: null,
      };
    }

    if (focusedNode.kind === "verify") {
      const isBlindLocked = Boolean(
        focusedNode.lockedByBlindScopeId && scopeDispatch[focusedNode.lockedByBlindScopeId] === "blind",
      );
      const workerGroup: SegOption[] = [
        ...(isFluid
          ? [
              {
                key: "v-auto",
                label: "AI 动态决定",
                active: focusedNode.verifyWorkerType === "auto",
                fluid: true,
                icon: "auto" as const,
                onClick: () => updateNode(focusedNode.id, { verifyWorkerType: "auto" }),
              },
            ]
          : []),
        {
          key: "v-self",
          label: "自验",
          active: focusedNode.verifyWorkerType === "self",
          icon: "self",
          onClick: () => updateNode(focusedNode.id, { verifyWorkerType: "self" }),
        },
        ...(!forbidSelfExecute
          ? [
              {
                key: "v-temp",
                label: "临时工",
                active: focusedNode.verifyWorkerType === "temp",
                icon: "temp" as const,
                onClick: () => updateNode(focusedNode.id, { verifyWorkerType: "temp" }),
              },
            ]
          : []),
        {
          key: "v-member",
          label: "正式成员",
          active: focusedNode.verifyWorkerType === "member",
          icon: "member",
          onClick: () => updateNode(focusedNode.id, { verifyWorkerType: "member" }),
        },
      ];

      const primaryGroup: SegOption[] = isBlindLocked
        ? [
            {
              key: "v-blind-locked",
              label: "盲选拍板（盲选锁定）",
              active: true,
              icon: "lock",
              onClick: () => flash("「盲选竞标」模式固定使用盲选拍板，取消盲选后可修改"),
            },
          ]
        : [
            ...(isFluid
              ? [
                  {
                    key: "v-strategy-auto",
                    label: "AI 动态决定",
                    active: !focusedNode.verifyStrategy,
                    fluid: true,
                    icon: "auto" as const,
                    onClick: () => updateNode(focusedNode.id, { verifyStrategy: undefined }),
                  },
                ]
              : []),
            ...VERIFY_STRATEGY_OPTIONS.map((opt) => ({
              key: `v-${opt.id}`,
              label: opt.label,
              active: focusedNode.verifyStrategy === opt.id,
              onClick: () => updateNode(focusedNode.id, { verifyStrategy: opt.id }),
            })),
          ];

      const targets = getUpstreamAncestors(nodes, focusedNode.id);
      const verifyDualGroups =
        focusedNode.verifyExitMode === "dual"
          ? {
              failGroup: [
                {
                  key: "vf-retry",
                  label: "不过·打回重跑",
                  active: focusedNode.verifyFailAction === "retry",
                  danger: true,
                  onClick: () =>
                    updateNode(focusedNode.id, {
                      verifyFailAction: "retry",
                      rollbackToId: focusedNode.rollbackToId ?? targets[0]?.id,
                    }),
                },
                {
                  key: "vf-human",
                  label: "不过·转人工",
                  active: focusedNode.verifyFailAction === "human",
                  onClick: () => updateNode(focusedNode.id, { verifyFailAction: "human" }),
                },
                {
                  key: "vf-stop",
                  label: "不过·终止",
                  active: focusedNode.verifyFailAction === "stop",
                  onClick: () => updateNode(focusedNode.id, { verifyFailAction: "stop" }),
                },
              ] as SegOption[],
              retryTargetGroup:
                focusedNode.verifyFailAction === "retry" && targets.length > 0
                  ? targets.map((t) => ({
                      key: `vt-${t.id}`,
                      label: `→ ${t.title}`,
                      active: focusedNode.rollbackToId === t.id,
                      danger: true,
                      onClick: () => updateNode(focusedNode.id, { rollbackToId: t.id }),
                    }))
                  : null,
              retryCondGroup:
                focusedNode.verifyFailAction === "retry"
                  ? ([
                      { key: "vc-pass", label: "直到通过", active: focusedNode.rollbackCondition === "until_pass", onClick: () => updateNode(focusedNode.id, { rollbackCondition: "until_pass" }) },
                      { key: "vc-2", label: "最多 2 次", active: focusedNode.rollbackCondition === "count_2", onClick: () => updateNode(focusedNode.id, { rollbackCondition: "count_2" }) },
                      { key: "vc-3", label: "最多 3 次", active: focusedNode.rollbackCondition === "count_3", onClick: () => updateNode(focusedNode.id, { rollbackCondition: "count_3" }) },
                      { key: "vc-inf", label: "无限 ∞", active: focusedNode.rollbackCondition === "infinite", danger: true, onClick: () => updateNode(focusedNode.id, { rollbackCondition: "infinite" }) },
                    ] as SegOption[])
                  : null,
            }
          : null;

      return {
        isFluid,
        workerGroup,
        showMemberPicker: focusedNode.verifyWorkerType === "member",
        showModelRow: true,
        primaryGroup,
        secondaryGroup: null,
        confirmGroup,
        approvalStrategyGroup,
        verifyDualGroups,
      };
    }

    const workerGroup: SegOption[] = [
      ...(isFluid
        ? [
            {
              key: "w-auto",
              label: "AI 动态决定",
              active: focusedNode.workerType === "auto",
              fluid: true,
              icon: "auto" as const,
              onClick: () => updateNode(focusedNode.id, { workerType: "auto" }),
            },
          ]
        : []),
      ...(!forbidSelfExecute
        ? [
            {
              key: "w-temp",
              label: "临时工",
              active: focusedNode.workerType === "temp",
              icon: "temp" as const,
              onClick: () => updateNode(focusedNode.id, { workerType: "temp" }),
            },
          ]
        : []),
      {
        key: "w-member",
        label: "正式成员",
        active: focusedNode.workerType === "member",
        icon: "member",
        onClick: () => updateNode(focusedNode.id, { workerType: "member" }),
      },
    ];

    const primaryGroup: SegOption[] =
      focusedNode.kind === "spec"
        ? [
            ...(isFluid
              ? [
                  {
                    key: "d-auto",
                    label: "AI 动态决定",
                    active: !focusedNode.designStrategy,
                    fluid: true,
                    icon: "auto" as const,
                    onClick: () => updateNode(focusedNode.id, { designStrategy: undefined }),
                  },
                ]
              : []),
            ...DESIGN_STRATEGY_OPTIONS.map((opt) => ({
              key: `d-${opt.id}`,
              label: opt.label,
              active: focusedNode.designStrategy === opt.id,
              onClick: () => updateNode(focusedNode.id, { designStrategy: opt.id }),
            })),
          ]
        : focusedNode.kind === "execute"
          ? [
              ...(isFluid
                ? [
                    {
                      key: "e-auto",
                      label: "AI 动态决定",
                      active: !focusedNode.executeStrategy,
                      fluid: true,
                      icon: "auto" as const,
                      onClick: () => updateNode(focusedNode.id, { executeStrategy: undefined }),
                    },
                  ]
                : []),
              ...EXECUTE_STRATEGY_OPTIONS.map((opt) => ({
                key: `e-${opt.id}`,
                label: opt.label,
                active: focusedNode.executeStrategy === opt.id,
                onClick: () => updateNode(focusedNode.id, { executeStrategy: opt.id }),
              })),
            ]
          : CONVERGE_OPTIONS.map((o) => ({
              key: o,
              label: o,
              active: focusedNode.convergeOption === o,
              onClick: () => updateNode(focusedNode.id, { convergeOption: o }),
            }));

    return {
      isFluid,
      workerGroup,
      showMemberPicker: focusedNode.workerType === "member",
      showModelRow: true,
      primaryGroup,
      secondaryGroup: null,
      confirmGroup,
      approvalStrategyGroup,
      verifyDualGroups: null,
    };
  }, [focusedNode, nodes, forbidSelfExecute, scopeDispatch, updateNode, flash]);

  if (!open) return null;

  const modalContent = (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center bg-black/28 p-5 backdrop-blur-[3px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <style>{STUDIO_CSS}</style>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="工作流编辑器"
        className="tp-wf-modal-anim relative h-[88vh] w-[92vw] max-w-[1220px] overflow-hidden rounded-[24px] border border-zinc-200/90 shadow-2xl select-none"
        style={{
          backgroundColor: "#FAFAFA",
          backgroundImage: "radial-gradient(rgba(13, 13, 13, 0.13) 1px, transparent 1px)",
          backgroundSize: "20px 20px",
          cursor: panning ? "grabbing" : "default",
        }}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          setFocusedId(null);
          setSelectedScopeId(null);
          setPanning({ startX: e.clientX, startY: e.clientY, origX: pan.x, origY: pan.y });
        }}
        onPointerMove={(e) => {
          if (!panning) return;
          setPan({
            x: panning.origX + (e.clientX - panning.startX),
            y: panning.origY + (e.clientY - panning.startY),
          });
        }}
        onPointerUp={() => setPanning(null)}
        onWheel={(e) => {
          if (e.ctrlKey || e.metaKey) {
            e.preventDefault();
            const factor = e.deltaY > 0 ? 0.92 : 1.08;
            setZoom((z) => Math.max(0.5, Math.min(1.6, Number((z * factor).toFixed(3)))));
          } else {
            setPan((p) => ({ x: p.x - e.deltaX, y: p.y - e.deltaY }));
          }
        }}
      >
        {/* Top-Left Editable Workflow Title Badge */}
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className="absolute left-4 top-4 z-30 inline-flex h-8 max-w-[300px] items-center gap-2 rounded-full border border-zinc-200/90 bg-white/92 px-3 text-[12px] font-medium text-zinc-800 shadow-2xs backdrop-blur-md"
        >
          <span
            className="h-2 w-2 shrink-0 rounded-full"
            style={{ backgroundColor: "#18181B" }}
          />
          <input
            value={workflowName}
            onChange={(e) => setWorkflowName(e.target.value)}
            placeholder="输入工作流名称"
            className="w-full min-w-[100px] border-0 bg-transparent text-[12px] font-medium text-zinc-900 outline-none placeholder:text-zinc-400"
          />
          {turnOverrideMode ? (
            <span className="shrink-0 rounded-full bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">
              本轮调整
            </span>
          ) : roomName ? (
            <span className="shrink-0 text-[10.5px] text-zinc-400">· {roomName}</span>
          ) : null}
        </div>

        {/* Top-Right Save/Run/Apply + Close Modal Button */}
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className="absolute right-4 top-4 z-30 flex items-center gap-2"
        >
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSaveOrRun()}
            className="inline-flex h-8 items-center gap-1.5 rounded-full border-0 bg-zinc-900 px-3 text-[11.5px] font-medium text-white shadow-2xs hover:bg-zinc-700 disabled:opacity-50 cursor-pointer"
          >
            {saving ? (
              <Loader2 size={12} className="animate-spin" />
            ) : turnOverrideMode ? (
              <Check size={12} />
            ) : ephemeralMode ? (
              <Play size={11.5} />
            ) : (
              <Save size={11.5} />
            )}
            <span>{turnOverrideMode ? "应用到本轮" : ephemeralMode ? "立即运行" : "保存"}</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            title="关闭工作流弹窗 (Esc)"
            className="flex h-8 w-8 items-center justify-center rounded-full border border-zinc-200/90 bg-white/92 text-zinc-500 shadow-2xs backdrop-blur-md hover:border-zinc-900 hover:text-zinc-900 cursor-pointer"
          >
            <X size={14} />
          </button>
        </div>

        {notice ? (
          <div className="pointer-events-none absolute left-1/2 top-14 z-40 -translate-x-1/2 whitespace-nowrap rounded-full bg-zinc-900/92 px-3.5 py-1.5 text-[12px] text-white shadow-md">
            {notice}
          </div>
        ) : null}

        {/* Bottom Selected-Component Configuration Bar (Parallel Scope Inspector) */}
        {selectedScopeBox && !focusedNode ? (() => {
          const sMode = scopeModes[selectedScopeBox.scopeId] ?? "fixed";
          const isFluidScope = sMode === "fluid";
          const currentDispatch = scopeDispatch[selectedScopeBox.scopeId] ?? (isFluidScope ? "auto" : "parallel");
          const dispatchOptions: SegOption[] = [
            ...(isFluidScope
              ? [
                  {
                    key: "sd-auto",
                    label: "AI 动态分叉",
                    active: currentDispatch === "auto",
                    fluid: true,
                    icon: "auto" as const,
                    onClick: () => handleSetScopeDispatch(selectedScopeBox.scopeId, "auto"),
                  },
                ]
              : []),
            {
              key: "sd-parallel",
              label: "并行派单",
              active: currentDispatch === "parallel",
              onClick: () => handleSetScopeDispatch(selectedScopeBox.scopeId, "parallel"),
            },
            {
              key: "sd-claim",
              label: "自由认领",
              active: currentDispatch === "claim",
              onClick: () => handleSetScopeDispatch(selectedScopeBox.scopeId, "claim"),
            },
            {
              key: "sd-blind",
              label: "盲选竞标",
              active: currentDispatch === "blind",
              onClick: () => handleSetScopeDispatch(selectedScopeBox.scopeId, "blind"),
            },
          ];
          return (
            <div className="pointer-events-none absolute inset-x-0 bottom-[72px] z-40 flex justify-center px-4">
              <div
                key={`scope-inspector-${selectedScopeBox.scopeId}`}
                onPointerDown={(e) => e.stopPropagation()}
                className="tp-wf-island-anim pointer-events-auto flex w-auto max-w-[min(860px,94%)] flex-col items-center gap-1.5 overflow-hidden rounded-2xl border border-zinc-200/90 bg-white/96 px-3.5 py-2 shadow-xl backdrop-blur-md"
              >
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <div className="flex shrink-0 items-center gap-1.5 pr-0.5 text-[12px] font-semibold text-zinc-900">
                    <GitBranch size={13} className={isFluidScope ? "text-emerald-600" : "text-amber-600"} />
                    <span>并行分支</span>
                  </div>

                  {/* Per-Component [ 固定 | 流动 ] Toggle */}
                  <div className="inline-flex items-center rounded-full bg-zinc-100/95 p-0.5">
                    <button
                      type="button"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => handleSetScopeMode(selectedScopeBox.scopeId, "fixed")}
                      className="inline-flex h-6.5 items-center gap-1 whitespace-nowrap rounded-full border-0 px-2.5 text-[11px] font-medium transition-colors cursor-pointer"
                      style={{
                        background: !isFluidScope ? "#0D0D0D" : "transparent",
                        color: !isFluidScope ? "#FFFFFF" : "#52525B",
                      }}
                    >
                      <Lock size={10} />
                      <span>固定</span>
                    </button>
                    <button
                      type="button"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => handleSetScopeMode(selectedScopeBox.scopeId, "fluid")}
                      className="inline-flex h-6.5 items-center gap-1 whitespace-nowrap rounded-full border-0 px-2.5 text-[11px] font-medium transition-colors cursor-pointer"
                      style={{
                        background: isFluidScope ? "#059669" : "transparent",
                        color: isFluidScope ? "#FFFFFF" : "#047857",
                      }}
                    >
                      <Waves size={10.5} />
                      <span>流动</span>
                    </button>
                  </div>

                  {renderSegStrip(dispatchOptions)}

                  {!isFluidScope ? (
                    <button
                      type="button"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => spawnBranchFromNode(selectedScopeBox.forkNodeId)}
                      className="inline-flex h-6.5 items-center gap-1 rounded-full border border-zinc-200 bg-white px-2.5 text-[11px] font-medium text-zinc-700 hover:border-zinc-900 hover:text-zinc-900 cursor-pointer"
                    >
                      <Plus size={11} />
                      <span>添加分支 ({selectedScopeBox.branchCount} 路)</span>
                    </button>
                  ) : null}

                  <button
                    type="button"
                    onClick={() => setSelectedScopeId(null)}
                    title="收起配置栏 (Esc)"
                    className="flex h-6.5 w-6.5 shrink-0 items-center justify-center rounded-full border-0 bg-zinc-100 text-zinc-500 hover:bg-zinc-200 hover:text-zinc-900 cursor-pointer"
                  >
                    <X size={12} />
                  </button>
                </div>

                {isFluidScope ? (
                  <div className="flex w-full items-center justify-center gap-1.5 border-t border-zinc-100 pt-1.5 text-[11px] text-emerald-700">
                    <Sparkles size={11} className="shrink-0" />
                    <span>流动并行 · 仅设计单路模板，运行时由 AI 动态展开为 N 路</span>
                  </div>
                ) : null}
              </div>
            </div>
          );
        })() : null}

        {/* Bottom Selected-Component Configuration Bar (Single-Step Inspector) */}
        {focusedNode && focusedConfig ? (
          <div className="pointer-events-none absolute inset-x-0 bottom-[72px] z-40 flex justify-center px-4">
            <div
              key={`island-${focusedNode.id}`}
              onPointerDown={(e) => e.stopPropagation()}
              className="tp-wf-island-anim pointer-events-auto flex w-auto max-w-[min(880px,94%)] flex-col items-center gap-1.5 overflow-hidden rounded-2xl border border-zinc-200/90 bg-white/96 px-3.5 py-2 shadow-xl backdrop-blur-md"
            >
              <div className="flex flex-wrap items-center justify-center gap-2">
                <div className="flex shrink-0 items-center gap-1.5 pr-0.5 text-[12px] font-semibold text-zinc-900">
                  <span className="h-2 w-2 rounded-full" style={{ backgroundColor: KIND_META[focusedNode.kind].dot }} />
                  <span>{focusedNode.title}</span>
                </div>

                {/* Per-Component [ 固定 | 流动 ] Toggle */}
                <div className="inline-flex items-center rounded-full bg-zinc-100/95 p-0.5">
                  <button
                    type="button"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => handleSetNodeMode(focusedNode.id, "fixed")}
                    className="inline-flex h-6.5 items-center gap-1 whitespace-nowrap rounded-full border-0 px-2.5 text-[11px] font-medium transition-colors cursor-pointer"
                    style={{
                      background: !focusedConfig.isFluid ? "#0D0D0D" : "transparent",
                      color: !focusedConfig.isFluid ? "#FFFFFF" : "#52525B",
                    }}
                  >
                    <Lock size={10} />
                    <span>固定</span>
                  </button>
                  <button
                    type="button"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => handleSetNodeMode(focusedNode.id, "fluid")}
                    className="inline-flex h-6.5 items-center gap-1 whitespace-nowrap rounded-full border-0 px-2.5 text-[11px] font-medium transition-colors cursor-pointer"
                    style={{
                      background: focusedConfig.isFluid ? "#059669" : "transparent",
                      color: focusedConfig.isFluid ? "#FFFFFF" : "#047857",
                    }}
                  >
                    <Waves size={10.5} />
                    <span>流动</span>
                  </button>
                </div>

                {focusedConfig.workerGroup ? renderSegStrip(focusedConfig.workerGroup) : null}
                {focusedConfig.primaryGroup.length > 0 ? renderSegStrip(focusedConfig.primaryGroup) : null}
                {focusedConfig.secondaryGroup ? renderSegStrip(focusedConfig.secondaryGroup) : null}
                {renderSegStrip(focusedConfig.confirmGroup)}

                {focusedNode.scopeId !== "root" ? (
                  <button
                    type="button"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => {
                      setFocusedId(null);
                      setSelectedScopeId(focusedNode.scopeId);
                    }}
                    title="配置所属并行区域的固定/流动与派单模式"
                    className="inline-flex h-6.5 items-center gap-1 rounded-full border border-zinc-200 bg-zinc-50 px-2 text-[10.5px] font-medium text-zinc-600 hover:border-zinc-900 hover:text-zinc-900 cursor-pointer"
                  >
                    <GitBranch size={10} />
                    <span>并行设置</span>
                  </button>
                ) : null}

                <button
                  type="button"
                  onClick={() => setFocusedId(null)}
                  title="收起配置栏 (Esc)"
                  className="flex h-6.5 w-6.5 shrink-0 items-center justify-center rounded-full border-0 bg-zinc-100 text-zinc-500 hover:bg-zinc-200 hover:text-zinc-900 cursor-pointer"
                >
                  <X size={12} />
                </button>
              </div>

              {focusedConfig.approvalStrategyGroup ? (
                <div className="flex w-full flex-wrap items-center justify-center gap-2 border-t border-zinc-100 pt-1.5">
                  <span className="inline-flex items-center gap-1 text-[10.5px] font-medium text-zinc-500">
                    <ShieldCheck size={11} />
                    审批策略
                  </span>
                  {renderSegStrip(focusedConfig.approvalStrategyGroup)}
                </div>
              ) : null}

              {focusedConfig.showModelRow ? (
                <div className="flex w-full flex-wrap items-center justify-center gap-2 border-t border-zinc-100 pt-1.5">
                  <span className="inline-flex items-center gap-1 text-[10.5px] font-medium text-zinc-500">
                    <Cpu size={11} />
                    模型与思考
                  </span>
                  <select
                    value={focusedNode.model ?? ""}
                    onPointerDown={(e) => e.stopPropagation()}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (!val) {
                        updateNode(focusedNode.id, { model: undefined, engine: undefined });
                        return;
                      }
                      const found = composerModelOptions.find((m) => m.model === val);
                      updateNode(focusedNode.id, { model: val, engine: found?.engine });
                    }}
                    className="h-6.5 max-w-[200px] cursor-pointer rounded-full border border-zinc-200 bg-zinc-50 px-2.5 text-[11px] font-medium text-zinc-800 outline-none"
                  >
                    <option value="">{focusedConfig.isFluid ? "AI 动态决定" : "跟随成员默认"}</option>
                    {composerModelOptions.map((opt) => (
                      <option key={`${opt.engine}:${opt.model}`} value={opt.model}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  {renderSegStrip([
                    ...(focusedConfig.isFluid
                      ? [
                          {
                            key: "eff-auto",
                            label: "AI 动态决定",
                            active: !focusedNode.reasoningEffort,
                            fluid: true,
                            icon: "auto" as const,
                            onClick: () => updateNode(focusedNode.id, { reasoningEffort: undefined }),
                          },
                        ]
                      : [
                          {
                            key: "eff-default",
                            label: "默认思考",
                            active: !focusedNode.reasoningEffort,
                            onClick: () => updateNode(focusedNode.id, { reasoningEffort: undefined }),
                          },
                        ]),
                    ...EFFORT_OPTIONS.map((eff) => ({
                      key: `eff-${eff.id}`,
                      label: eff.label,
                      active: focusedNode.reasoningEffort === eff.id,
                      onClick: () => updateNode(focusedNode.id, { reasoningEffort: eff.id }),
                    })),
                  ])}
                </div>
              ) : null}

              {focusedConfig.showMemberPicker ? (
                <div className="flex w-full min-w-0 items-center gap-2 border-t border-zinc-100 pt-1.5">
                  <div className="inline-flex shrink-0 items-center rounded-full bg-zinc-100 p-0.5">
                    {(["本群", "其他群", "好友"] as const).map((group) => {
                      const count = allowedMembers.filter((m) => m.source === group).length;
                      if (count === 0) return null;
                      const active = memberSourceTab === group;
                      return (
                        <button
                          key={group}
                          type="button"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            setMemberSourceTab(group);
                          }}
                          className="inline-flex h-5.5 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border-0 px-2 text-[10.5px] font-medium transition-colors cursor-pointer"
                          style={{
                            background: active ? "#0D0D0D" : "transparent",
                            color: active ? "#FFFFFF" : "#52525B",
                          }}
                        >
                          <span>{group}</span>
                          <span className="text-[9.5px] opacity-65">{count}</span>
                        </button>
                      );
                    })}
                  </div>
                  <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                    {allowedMembers
                      .filter((m) => m.source === memberSourceTab)
                      .map((m) => {
                        const active = focusedNode.memberName === m.name;
                        return (
                          <button
                            key={m.id}
                            type="button"
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.stopPropagation();
                              updateNode(focusedNode.id, { memberName: m.name });
                            }}
                            className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2.5 text-[11px] font-medium transition-colors cursor-pointer"
                            style={{
                              background: active ? "#0D0D0D" : "#FFFFFF",
                              borderColor: active ? "#0D0D0D" : "rgba(13,13,13,0.1)",
                              color: active ? "#FFFFFF" : "#3F3F46",
                            }}
                          >
                            <span>{m.name}</span>
                            {m.badge && m.source !== "本群" ? (
                              <span className="text-[9.5px] opacity-65">{m.badge}</span>
                            ) : null}
                          </button>
                        );
                      })}
                  </div>
                </div>
              ) : null}

              {focusedConfig.verifyDualGroups ? (
                <div className="flex flex-wrap items-center justify-center gap-2 border-t border-zinc-100 pt-1.5">
                  <span className="text-[10.5px] font-medium text-emerald-700">左斜边：通过 ↓</span>
                  <span className="text-zinc-300">|</span>
                  {renderSegStrip(focusedConfig.verifyDualGroups.failGroup)}
                  {focusedConfig.verifyDualGroups.retryTargetGroup
                    ? renderSegStrip(focusedConfig.verifyDualGroups.retryTargetGroup)
                    : null}
                  {focusedConfig.verifyDualGroups.retryCondGroup
                    ? renderSegStrip(focusedConfig.verifyDualGroups.retryCondGroup)
                    : null}
                </div>
              ) : null}
            </div>
          </div>
        ) : null}

        {/* Converge Mode Pill */}
        {convergeMode ? (
          <div
            onPointerDown={(e) => e.stopPropagation()}
            className="absolute bottom-20 left-1/2 z-40 flex -translate-x-1/2 items-center gap-2.5 rounded-full border border-emerald-200 bg-white/95 px-4 py-1.5 text-[12px] text-zinc-800 shadow-md backdrop-blur-md"
          >
            <GitMerge size={13.5} className="text-emerald-600" />
            <span>
              点选同一分支空间内要收拢的模块 <strong className="text-emerald-700">已选 {convergePickedIds.length} 个</strong>
            </span>
            <button
              type="button"
              disabled={convergePickedIds.length < 2}
              onClick={() => commitConverge(convergePickedIds)}
              className="inline-flex h-6 items-center gap-1 rounded-full border-0 bg-emerald-600 px-2.5 text-[11px] font-medium text-white disabled:opacity-35 cursor-pointer"
            >
              <Check size={11.5} /> 确认收拢
            </button>
            <button
              type="button"
              onClick={() => {
                setConvergeMode(false);
                setConvergePickedIds([]);
              }}
              className="flex h-6 w-6 items-center justify-center rounded-full border-0 bg-zinc-100 text-zinc-500 hover:text-zinc-900 cursor-pointer"
            >
              <X size={11.5} />
            </button>
          </div>
        ) : null}

        {/* World Layer */}
        <div
          className="pointer-events-none absolute left-1/2 top-0 h-full w-0"
          style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
        >
          {/* Branch Scope Boxes */}
          {scopeBoxes.map((box) => {
            const sMode = scopeModes[box.scopeId] ?? "fixed";
            const isFluidScope = sMode === "fluid";
            const mode = scopeDispatch[box.scopeId] ?? (isFluidScope ? "auto" : "parallel");
            const isBlind = mode === "blind";
            const isScopeSelected = selectedScopeId === box.scopeId;
            const isLockedMatch = lockedConvergeScope === box.scopeId;
            const isLockedOther = Boolean(lockedConvergeScope && lockedConvergeScope !== box.scopeId);
            return (
              <div
                key={box.scopeId}
                className="tp-wf-smooth-box pointer-events-none absolute rounded-2xl"
                style={{
                  left: box.minX - 20,
                  top: box.minY - 26,
                  width: box.maxX - box.minX + 40,
                  height: box.maxY - box.minY + (isFluidScope ? 64 : 44),
                  border: isLockedMatch || isFluidScope
                    ? "1.5px dashed rgba(5,150,105,0.52)"
                    : isScopeSelected
                      ? "1.5px dashed rgba(13,13,13,0.48)"
                      : isBlind
                        ? "1.5px dashed rgba(217,119,6,0.45)"
                        : "1px dashed rgba(13,13,13,0.14)",
                  background: isLockedMatch || isFluidScope
                    ? "rgba(5,150,105,0.03)"
                    : isBlind
                      ? "rgba(217,119,6,0.025)"
                      : "rgba(13,13,13,0.014)",
                  opacity: isLockedOther ? 0.3 : 1,
                }}
              >
                <div className="pointer-events-auto absolute -top-3 left-3 inline-flex items-center gap-1">
                  <button
                    type="button"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => {
                      setFocusedId(null);
                      setSelectedScopeId((cur) => (cur === box.scopeId ? null : box.scopeId));
                    }}
                    title="点击在底部配置栏切换固定/流动与分叉策略"
                    className="inline-flex h-5 items-center gap-1 rounded-full border px-2 text-[10.5px] font-medium shadow-2xs transition-colors cursor-pointer"
                    style={{
                      background: isScopeSelected
                        ? isFluidScope
                          ? "#059669"
                          : "#0D0D0D"
                        : isFluidScope
                          ? "#ECFDF5"
                          : isBlind
                            ? "#FFFBEB"
                            : "#FFFFFF",
                      borderColor: isScopeSelected
                        ? isFluidScope
                          ? "#059669"
                          : "#0D0D0D"
                        : isFluidScope
                          ? "#10B981"
                          : isBlind
                            ? "#F59E0B"
                            : "#E4E4E7",
                      color: isScopeSelected
                        ? "#FFFFFF"
                        : isFluidScope
                          ? "#047857"
                          : isBlind
                            ? "#B45309"
                            : "#52525B",
                    }}
                  >
                    {isFluidScope ? <Waves size={10} /> : <GitBranch size={10} />}
                    <span>
                      {isFluidScope
                        ? `流动并行 · ${DISPATCH_LABELS[mode]}`
                        : `${DISPATCH_LABELS[mode]} · ${box.branchCount} 路`}
                    </span>
                  </button>
                  <button
                    type="button"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => handleSetScopeMode(box.scopeId, isFluidScope ? "fixed" : "fluid")}
                    title={isFluidScope ? "点击切回「固定并行」（可配多路）" : "点击切为「流动并行」（单路模板按事件动态拆 N 路）"}
                    className="inline-flex h-5 items-center gap-0.5 rounded-full border px-1.5 text-[10px] font-medium shadow-2xs transition-colors cursor-pointer"
                    style={
                      isFluidScope
                        ? { background: "#059669", borderColor: "#059669", color: "#FFFFFF" }
                        : { background: "#FFFFFF", borderColor: "#D4D4D8", color: "#52525B" }
                    }
                  >
                    {isFluidScope ? <Waves size={9.5} /> : <Lock size={9} />}
                    <span>{isFluidScope ? "流动" : "固定"}</span>
                  </button>
                </div>

                {isFluidScope ? (
                  <div className="pointer-events-none absolute inset-x-2 bottom-1.5 flex items-center justify-center">
                    <span className="truncate rounded-full bg-emerald-50/95 px-2 py-0.5 text-[9.5px] font-medium text-emerald-700">
                      流动并行 · 仅设计单路模板，运行时由 AI 动态展开为 N 路
                    </span>
                  </div>
                ) : null}

                {!convergeMode && !isFluidScope ? (
                  <button
                    type="button"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => spawnBranchFromNode(box.forkNodeId)}
                    title="在分支边界加一个新分支"
                    className="group pointer-events-auto absolute -right-[40px] top-1/2 flex h-[54px] w-[28px] -translate-y-1/2 items-center justify-center rounded-xl border border-dashed border-zinc-300 bg-white/75 text-zinc-400 transition-all hover:-right-[82px] hover:w-[70px] hover:border-zinc-900 hover:bg-white hover:text-zinc-900 cursor-pointer"
                  >
                    <Plus size={13.5} className="shrink-0" />
                    <span className="hidden whitespace-nowrap pl-1 text-[11px] font-medium group-hover:inline">加分支</span>
                  </button>
                ) : null}
              </div>
            );
          })}

          {/* SVG Edges */}
          <svg className="absolute left-0 top-0 h-1 w-1 overflow-visible">
            <defs>
              <marker id="wf-v-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto">
                <path d="M 1 1.5 L 8.5 5 L 1 8.5" fill="none" stroke="rgba(13,13,13,0.34)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              </marker>
              <marker id="wf-v-arrow-pass" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto">
                <path d="M 1 1.5 L 8.5 5 L 1 8.5" fill="none" stroke="rgba(5,150,105,0.8)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              </marker>
              <marker id="wf-v-arrow-rb" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto">
                <path d="M 1 1.5 L 8.5 5 L 1 8.5" fill="none" stroke="rgba(220,38,38,0.72)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              </marker>
            </defs>

            {nodes.flatMap((node) => {
              const pTo = positions.get(node.id);
              if (!pTo) return [];
              return node.parentIds.map((pid) => {
                const pFrom = positions.get(pid);
                if (!pFrom) return null;
                const parentNode = nodeMap.get(pid);
                const isVerifyDualPass = parentNode?.kind === "verify" && parentNode.verifyExitMode === "dual";
                const startX = isVerifyDualPass ? pFrom.x + pFrom.w * 0.25 : pFrom.x + pFrom.w / 2;
                const startY = isVerifyDualPass ? pFrom.y + pFrom.h * 0.75 : pFrom.y + pFrom.h;
                const highlight = selectedIdSet.has(node.id) || selectedIdSet.has(pid);
                return (
                  <path
                    key={`${pid}->${node.id}`}
                    d={verticalBezier(startX, startY, pTo.x + pTo.w / 2, pTo.y)}
                    fill="none"
                    stroke={
                      isVerifyDualPass
                        ? "rgba(5,150,105,0.75)"
                        : highlight
                          ? "rgba(13,13,13,0.5)"
                          : "rgba(13,13,13,0.22)"
                    }
                    strokeWidth={highlight || isVerifyDualPass ? 1.8 : 1.45}
                    markerEnd={isVerifyDualPass ? "url(#wf-v-arrow-pass)" : "url(#wf-v-arrow)"}
                  />
                );
              });
            })}

            {nodes.map((node) => {
              const isVerifyDualRetry =
                node.kind === "verify" && node.verifyExitMode === "dual" && node.verifyFailAction === "retry";
              const hasLoopBack = (node.kind === "rollback" || isVerifyDualRetry) && Boolean(node.rollbackToId);
              if (!hasLoopBack || !node.rollbackToId) return null;
              const pFrom = positions.get(node.id);
              const pTo = positions.get(node.rollbackToId);
              if (!pFrom || !pTo) return null;
              const routeLeft = !isVerifyDualRetry && pTo.x < pFrom.x;
              const x1 = isVerifyDualRetry
                ? pFrom.x + pFrom.w * 0.75
                : routeLeft
                  ? pFrom.x
                  : pFrom.x + pFrom.w;
              const y1 = isVerifyDualRetry ? pFrom.y + pFrom.h * 0.75 : pFrom.y + pFrom.h / 2;
              const x2 = routeLeft ? pTo.x : pTo.x + pTo.w;
              const y2 = pTo.y + pTo.h / 2;
              const outerX = routeLeft
                ? Math.min(x1, x2, globalBounds.minX) - 56
                : Math.max(x1, x2, globalBounds.maxX) + 60;
              return (
                <path
                  key={`rb-${node.id}`}
                  d={`M ${x1} ${y1} C ${outerX} ${y1}, ${outerX} ${y2}, ${x2} ${y2}`}
                  fill="none"
                  stroke="rgba(220,38,38,0.65)"
                  strokeWidth={selectedIdSet.has(node.id) ? 2 : 1.5}
                  strokeDasharray="4 4"
                  markerEnd="url(#wf-v-arrow-rb)"
                />
              );
            })}
          </svg>

          {/* Semantic Exit Labels for Verify Diamond in Dual Mode */}
          {nodes.map((node) => {
            if (node.kind !== "verify" || node.verifyExitMode !== "dual") return null;
            const pFrom = positions.get(node.id);
            if (!pFrom) return null;
            const pTo = node.rollbackToId ? positions.get(node.rollbackToId) : null;
            const condLabel =
              node.rollbackCondition === "infinite"
                ? "∞"
                : node.rollbackCondition === "until_pass"
                  ? "直到通过"
                  : node.rollbackCondition === "count_2"
                    ? "最多2次"
                    : "最多3次";
            const failLabel =
              node.verifyFailAction === "retry"
                ? `未通过 · ${condLabel}`
                : node.verifyFailAction === "human"
                  ? "未通过 · 转人工"
                  : "未通过 · 终止";

            const x1 = pFrom.x + pFrom.w * 0.75;
            const y1 = pFrom.y + pFrom.h * 0.75;
            const x2 = pTo ? pTo.x + pTo.w : x1 + 40;
            const y2 = pTo ? pTo.y + pTo.h / 2 : y1;
            const outerX = Math.max(x1, x2, globalBounds.maxX) + 60;
            const midX = node.verifyFailAction === "retry" && pTo ? (x1 + x2) * 0.125 + outerX * 0.75 : x1 + 48;
            const midY = node.verifyFailAction === "retry" && pTo ? (y1 + y2) / 2 : y1 + 8;

            return (
              <div key={`v-exit-${node.id}`}>
                <span
                  className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded-full border border-emerald-200 bg-white/95 px-1.5 py-0.5 text-[9.5px] font-medium text-emerald-700 shadow-2xs"
                  style={{ left: pFrom.x + pFrom.w * 0.25 - 24, top: pFrom.y + pFrom.h * 0.75 + 14 }}
                >
                  通过
                </span>
                <span
                  className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded-full border border-rose-200 bg-white/95 px-2 py-0.5 text-[10px] font-medium text-rose-600 shadow-2xs"
                  style={{ left: midX, top: midY }}
                >
                  {failLabel}
                </span>
              </div>
            );
          })}

          {/* Subtle Edge-Midpoint "+" Inline Insert Buttons */}
          {!convergeMode
            ? nodes.flatMap((node) => {
                const pTo = positions.get(node.id);
                if (!pTo || node.parentIds.length !== 1) return [];
                const pid = node.parentIds[0]!;
                const pFrom = positions.get(pid);
                if (!pFrom) return null;
                const parentNode = nodeMap.get(pid);
                const isVerifyDualPass = parentNode?.kind === "verify" && parentNode.verifyExitMode === "dual";
                const startX = isVerifyDualPass ? pFrom.x + pFrom.w * 0.25 : pFrom.x + pFrom.w / 2;
                const startY = isVerifyDualPass ? pFrom.y + pFrom.h * 0.75 : pFrom.y + pFrom.h;
                const mx = (startX + pTo.x + pTo.w / 2) / 2;
                const my = (startY + pTo.y) / 2;
                return (
                  <button
                    key={`mid-${pid}-${node.id}`}
                    type="button"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => handleInsertBetween(pid, node.id)}
                    title="在此处插入新积木"
                    className="pointer-events-auto absolute flex h-5 w-5 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-zinc-200 bg-white text-zinc-400 opacity-0 shadow-2xs transition-opacity hover:border-zinc-900 hover:text-zinc-900 hover:opacity-100 cursor-pointer"
                    style={{ left: mx, top: my }}
                  >
                    <Plus size={11} />
                  </button>
                );
              })
            : null}

          {/* Nodes Layer */}
          {nodes.map((node) => {
            const pos = positions.get(node.id);
            if (!pos) return null;
            const meta = KIND_META[node.kind];
            const isSelected = !convergeMode && selectedIdSet.has(node.id);
            const isMultiSelected = isSelected && selectedIds.length > 1;
            const isEditing = !convergeMode && focusedId === node.id && node.kind !== "start";
            const isPicked = convergeMode && convergePickedIds.includes(node.id);
            const isInf = infiniteIds.has(node.id);
            const isDisabledInConverge =
              convergeMode &&
              (node.scopeId === "root" || isInf || (lockedConvergeScope !== null && node.scopeId !== lockedConvergeScope));
            const isBlindLocked = Boolean(
              node.lockedByBlindScopeId && scopeDispatch[node.lockedByBlindScopeId] === "blind",
            );
            const isNodeFluid = node.kind !== "start" && getNodeMode(node) === "fluid";

            if (node.kind === "verify") {
              const isDual = node.verifyExitMode === "dual";
              const strokeColor = isPicked
                ? "#059669"
                : isSelected
                  ? "#0D0D0D"
                  : isBlindLocked
                    ? "rgba(217,119,6,0.55)"
                    : "rgba(13,13,13,0.14)";
              const strokeW = isPicked || isSelected ? 1.8 : 1.15;

              const activateDual = (e: React.MouseEvent) => {
                e.stopPropagation();
                const targets = getUpstreamAncestors(nodes, node.id);
                updateNode(node.id, {
                  verifyExitMode: "dual",
                  rollbackToId: node.rollbackToId ?? targets[0]?.id,
                });
                setSelectedIds([node.id]);
                setFocusedId(node.id);
                flash("验收已切换为「双向出口」：左斜边通过 / 右斜边未通过（点击底尖切回单向）");
              };

              const activateSingle = (e: React.MouseEvent) => {
                e.stopPropagation();
                updateNode(node.id, { verifyExitMode: "single" });
                setSelectedIds([node.id]);
                flash("验收已切回「单向出口」");
              };

              return (
                <div
                  key={node.id}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => handleNodeClick(node, e)}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    handleToggleEdit(node);
                  }}
                  className="group tp-wf-smooth-node pointer-events-auto absolute flex items-center justify-center"
                  style={{
                    left: pos.x,
                    top: pos.y,
                    width: pos.w,
                    height: pos.h,
                    opacity: isDisabledInConverge ? 0.34 : 1,
                    cursor: isDisabledInConverge ? "not-allowed" : "pointer",
                    filter: isSelected
                      ? "drop-shadow(0 8px 14px rgba(13,13,13,0.12))"
                      : "drop-shadow(0 2px 6px rgba(13,13,13,0.06))",
                  }}
                >
                  <svg
                    width={pos.w}
                    height={pos.h}
                    viewBox={`0 0 ${pos.w} ${pos.h}`}
                    className="pointer-events-none absolute inset-0 overflow-visible"
                  >
                    <polygon
                      points={`${pos.w / 2},4 ${pos.w - 4},${pos.h / 2} ${pos.w / 2},${pos.h - 4} 4,${pos.h / 2}`}
                      fill="#FFFFFF"
                      stroke={strokeColor}
                      strokeWidth={strokeW}
                      strokeLinejoin="round"
                    />
                  </svg>

                  <span className="pointer-events-none absolute -top-[1px] left-1/2 h-2 w-2 -translate-x-1/2 rounded-full border border-zinc-300 bg-white" />

                  <button
                    type="button"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={activateDual}
                    title="点击左斜边进入「双向模式」（左斜边：通过 / 右斜边：未通过）"
                    className="pointer-events-auto absolute z-20 flex h-4 w-4 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border transition-transform hover:scale-125 cursor-pointer"
                    style={{
                      left: "25%",
                      top: "75%",
                      background: isDual ? "#059669" : "#FFFFFF",
                      borderColor: isDual ? "#059669" : "rgba(5,150,105,0.45)",
                    }}
                  >
                    <span className={`h-1.5 w-1.5 rounded-full ${isDual ? "bg-white" : "bg-emerald-500/60"}`} />
                  </button>

                  <button
                    type="button"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={activateDual}
                    title="点击右斜边进入「双向模式」（左斜边：通过 / 右斜边：未通过）"
                    className="pointer-events-auto absolute z-20 flex h-4 w-4 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border transition-transform hover:scale-125 cursor-pointer"
                    style={{
                      left: "75%",
                      top: "75%",
                      background: isDual ? "#DC2626" : "#FFFFFF",
                      borderColor: isDual ? "#DC2626" : "rgba(220,38,38,0.45)",
                    }}
                  >
                    <span className={`h-1.5 w-1.5 rounded-full ${isDual ? "bg-white" : "bg-rose-500/60"}`} />
                  </button>

                  <button
                    type="button"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={activateSingle}
                    title="点击底尖切回「单向模式」"
                    className="pointer-events-auto absolute bottom-[-4px] left-1/2 z-20 flex h-4 w-4 -translate-x-1/2 items-center justify-center rounded-full border transition-transform hover:scale-125 cursor-pointer"
                    style={{
                      background: !isDual ? "#0D0D0D" : "#FFFFFF",
                      borderColor: !isDual ? "#0D0D0D" : "#A1A1AA",
                    }}
                  >
                    <span className={`h-1.5 w-1.5 rounded-full ${!isDual ? "bg-white" : "bg-zinc-400"}`} />
                  </button>

                  <div className="relative z-10 flex max-w-[144px] flex-col items-center text-center">
                    <div className="flex items-center gap-1">
                      <span className="h-2 w-2 rounded-full" style={{ backgroundColor: meta.dot }} />
                      <span className="text-[12px] font-semibold text-zinc-900">{node.title}</span>
                      {isNodeFluid ? (
                        <span
                          className="inline-flex h-3.5 shrink-0 items-center gap-0.5 rounded-full px-1 text-[8.5px] font-medium text-emerald-700"
                          style={{ background: "rgba(16, 185, 129, 0.12)" }}
                          title="流动组件：未锁定项由 AI 动态决定"
                        >
                          <span className="h-1 w-1 rounded-full bg-emerald-500" />
                          <span>流动</span>
                        </span>
                      ) : null}
                      {isBlindLocked ? <Lock size={10} className="text-amber-600" /> : null}
                      {node.needsConfirm ? (
                        <span className="rounded-full bg-zinc-100 px-1.5 text-[9px] font-medium text-zinc-600">确认</span>
                      ) : null}
                      {isInf ? (
                        <span className="rounded-full bg-rose-50 px-1 text-[9.5px] font-semibold text-rose-600">∞</span>
                      ) : null}
                      {isPicked ? (
                        <span className="flex h-3.5 w-3.5 items-center justify-center rounded-full bg-emerald-600 text-white">
                          <Check size={9} />
                        </span>
                      ) : isMultiSelected ? (
                        <span className="flex h-3.5 w-3.5 items-center justify-center rounded-full bg-zinc-900 text-white">
                          <Check size={9} />
                        </span>
                      ) : null}
                    </div>
                    <div
                      className={`mt-0.5 max-w-[144px] truncate text-[10.5px] ${
                        renderCardValue(node).isDynamic ? "font-medium text-emerald-700" : "text-zinc-500"
                      }`}
                    >
                      {renderCardValue(node).text}
                    </div>
                    {!convergeMode && !isMultiSelected ? (
                      <button
                        type="button"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleToggleEdit(node);
                        }}
                        title={isEditing ? "完成编辑" : "编辑此验收模块"}
                        className={`mt-1 inline-flex h-4.5 items-center gap-1 rounded-full border-0 px-2 text-[9.5px] font-medium transition-all cursor-pointer ${
                          isEditing
                            ? "bg-zinc-900 text-white hover:bg-zinc-700"
                            : isSelected
                              ? "bg-zinc-100 text-zinc-700 hover:bg-zinc-900 hover:text-white"
                              : "bg-zinc-100/80 text-zinc-500 opacity-0 group-hover:opacity-100 hover:bg-zinc-900 hover:text-white"
                        }`}
                      >
                        {isEditing ? (
                          <>
                            <Check size={9} /> 完成
                          </>
                        ) : (
                          <>
                            <SlidersHorizontal size={9} /> 编辑
                          </>
                        )}
                      </button>
                    ) : null}
                  </div>
                </div>
              );
            }

            return (
              <div
                key={node.id}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => handleNodeClick(node, e)}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  handleToggleEdit(node);
                }}
                className="group tp-wf-smooth-node pointer-events-auto absolute flex flex-col justify-center overflow-hidden rounded-2xl bg-white px-3.5"
                style={{
                  left: pos.x,
                  top: pos.y,
                  width: pos.w,
                  height: pos.h,
                  opacity: isDisabledInConverge ? 0.34 : 1,
                  cursor: isDisabledInConverge ? "not-allowed" : "pointer",
                  border: isPicked
                    ? "1.5px solid #059669"
                    : isSelected
                      ? "1.5px solid #0D0D0D"
                      : "1px solid rgba(13,13,13,0.09)",
                  boxShadow: isPicked
                    ? "0 0 0 3px rgba(5,150,105,0.14)"
                    : isSelected
                      ? "0 8px 22px -10px rgba(13,13,13,0.2)"
                      : "0 2px 10px -4px rgba(13,13,13,0.07)",
                }}
              >
                {node.parentIds.length > 0 ? (
                  <span className="absolute -top-[4px] left-1/2 h-2 w-2 -translate-x-1/2 rounded-full border border-zinc-300 bg-white" />
                ) : null}
                <span className="absolute -bottom-[4px] left-1/2 h-2 w-2 -translate-x-1/2 rounded-full border border-zinc-300 bg-white" />

                <div className="flex items-center justify-between gap-1">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: meta.dot }} />
                    <span className="truncate text-[12.5px] font-semibold text-zinc-900">{node.title}</span>
                    {node.kind !== "start" ? (
                      <button
                        type="button"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleSetNodeMode(node.id, isNodeFluid ? "fixed" : "fluid");
                        }}
                        className="inline-flex h-4 shrink-0 items-center gap-0.5 rounded-full border px-1.5 text-[9px] font-medium transition-colors cursor-pointer"
                        style={
                          isNodeFluid
                            ? { background: "rgba(16, 185, 129, 0.14)", borderColor: "rgba(16, 185, 129, 0.4)", color: "#047857" }
                            : { background: "#F4F4F5", borderColor: "#E4E4E7", color: "#52525B" }
                        }
                        title={isNodeFluid ? "当前流动（点击切为固定）" : "当前固定（点击切为流动，由 AI 动态决定）"}
                      >
                        {isNodeFluid ? <Waves size={8.5} /> : <Lock size={8} />}
                        <span>{isNodeFluid ? "流动" : "固定"}</span>
                      </button>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-1">
                    {node.needsConfirm ? (
                      <span className="inline-flex h-4 items-center rounded-full bg-zinc-100 px-1.5 text-[9.5px] font-medium text-zinc-700">
                        {node.approvalStrategy ? APPROVAL_STRATEGY_LABEL[node.approvalStrategy] : "需审批"}
                      </span>
                    ) : null}
                    {node.kind !== "start" && node.kind !== "rollback" ? (
                      <span
                        className={`max-w-[76px] truncate text-[10px] ${
                          node.workerType === "auto" ? "font-medium text-emerald-600" : "text-zinc-400"
                        }`}
                      >
                        {node.workerType === "auto"
                          ? "AI 动态"
                          : node.workerType === "temp"
                            ? "临时工"
                            : memberDisplayLabel(node.memberName)}
                      </span>
                    ) : null}
                    {isInf ? (
                      <span className="rounded-full bg-rose-50 px-1.5 text-[10px] font-semibold text-rose-600">∞</span>
                    ) : null}
                    {isPicked ? (
                      <span className="flex h-4 w-4 items-center justify-center rounded-full bg-emerald-600 text-white">
                        <Check size={10} />
                      </span>
                    ) : isMultiSelected ? (
                      <span className="flex h-4 w-4 items-center justify-center rounded-full bg-zinc-900 text-white">
                        <Check size={9.5} />
                      </span>
                    ) : null}
                  </div>
                </div>

                <div className="mt-1 flex items-center justify-between gap-1.5">
                  <div
                    className={`min-w-0 truncate text-[11px] ${
                      renderCardValue(node).isDynamic ? "font-medium text-emerald-700" : "text-zinc-500"
                    }`}
                  >
                    {renderCardValue(node).text}
                  </div>
                  {!convergeMode && !isMultiSelected && node.kind !== "start" ? (
                    <button
                      type="button"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleToggleEdit(node);
                      }}
                      title={isEditing ? "完成编辑" : "编辑此模块"}
                      className={`inline-flex h-5 shrink-0 items-center gap-1 rounded-full border-0 px-1.5 text-[10px] font-medium transition-all cursor-pointer ${
                        isEditing
                          ? "bg-zinc-900 text-white hover:bg-zinc-700"
                          : isSelected
                            ? "bg-zinc-100 text-zinc-700 hover:bg-zinc-900 hover:text-white"
                            : "bg-zinc-100/80 text-zinc-500 opacity-0 group-hover:opacity-100 hover:bg-zinc-900 hover:text-white"
                      }`}
                    >
                      {isEditing ? (
                        <>
                          <Check size={9.5} /> 完成
                        </>
                      ) : (
                        <>
                          <SlidersHorizontal size={9.5} />
                          {isSelected ? <span>编辑</span> : null}
                        </>
                      )}
                    </button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>

        {/* Bottom Builder Dock */}
        <div className="pointer-events-none absolute inset-x-0 bottom-5 z-30 flex justify-center px-4">
          <div
            onPointerDown={(e) => e.stopPropagation()}
            className="pointer-events-auto flex items-center gap-0.5 rounded-full border border-zinc-200/90 bg-white/95 px-2 py-1.5 shadow-lg backdrop-blur-md"
          >
            <button
              type="button"
              onClick={() => {
                setConvergeMode(false);
                setConvergePickedIds([]);
                const anchor = nodeMap.get(selectedId) ?? nodes[0];
                if (anchor) spawnBranchFromNode(anchor.id);
              }}
              className="inline-flex h-8 items-center gap-1.5 rounded-full border-0 bg-transparent px-2.5 text-[12px] font-medium text-zinc-800 hover:bg-zinc-100 cursor-pointer"
            >
              <GitBranch size={13} className="text-amber-600" /> 分支
            </button>

            <div className="mx-0.5 h-4 w-[1px] bg-zinc-200" />

            <button
              type="button"
              onClick={() => handleAddBlock("spec")}
              className="inline-flex h-8 items-center gap-1.5 rounded-full border-0 bg-transparent px-2.5 text-[12px] font-medium text-zinc-800 hover:bg-zinc-100 cursor-pointer"
            >
              <Compass size={13} className="text-indigo-600" /> 设计
            </button>

            <button
              type="button"
              onClick={() => handleAddBlock("execute")}
              className="inline-flex h-8 items-center gap-1.5 rounded-full border-0 bg-transparent px-2.5 text-[12px] font-medium text-zinc-800 hover:bg-zinc-100 cursor-pointer"
            >
              <Play size={12.5} className="text-zinc-900" /> 执行
            </button>

            <button
              type="button"
              onClick={() => handleAddBlock("verify")}
              className="inline-flex h-8 items-center gap-1.5 rounded-full border-0 bg-transparent px-2.5 text-[12px] font-medium text-zinc-800 hover:bg-zinc-100 cursor-pointer"
            >
              <CheckCircle2 size={13} className="text-emerald-600" /> 验收
            </button>

            <div className="mx-0.5 h-4 w-[1px] bg-zinc-200" />

            <button
              type="button"
              onClick={handleToggleConverge}
              className="inline-flex h-8 items-center gap-1.5 rounded-full border-0 px-2.5 text-[12px] font-medium cursor-pointer"
              style={{
                background: convergeMode ? "#059669" : "transparent",
                color: convergeMode ? "#FFFFFF" : "#27272A",
              }}
            >
              <GitMerge size={13} className={convergeMode ? "text-white" : "text-emerald-600"} /> 收拢
            </button>

            <button
              type="button"
              onClick={() => handleAddBlock("rollback")}
              className="inline-flex h-8 items-center gap-1.5 rounded-full border-0 bg-transparent px-2.5 text-[12px] font-medium text-zinc-800 hover:bg-zinc-100 cursor-pointer"
            >
              <Undo2 size={13} className="text-rose-600" /> 回退
            </button>

            <div className="mx-0.5 h-4 w-[1px] bg-zinc-200" />

            <button
              type="button"
              onClick={handleDeleteSelected}
              title={deleteCheck.canDelete ? `删除已选 ${selectedIds.length} 个积木 (⌫)` : deleteCheck.reason}
              className={`inline-flex h-8 items-center justify-center gap-1 rounded-full border-0 transition-colors cursor-pointer ${
                selectedIds.length > 1 ? "px-2.5 text-[11.5px] font-medium" : "w-8"
              } ${
                deleteCheck.canDelete
                  ? "bg-transparent text-zinc-700 hover:bg-rose-50 hover:text-rose-600"
                  : "bg-transparent text-zinc-300 hover:bg-zinc-100 hover:text-zinc-500"
              }`}
            >
              <Trash2 size={13} />
              {selectedIds.length > 1 ? <span>{selectedIds.length}</span> : null}
            </button>
            <button
              type="button"
              onClick={handleReset}
              title="重置画布"
              className="flex h-8 w-8 items-center justify-center rounded-full border-0 bg-transparent text-zinc-400 hover:bg-zinc-100 hover:text-zinc-900 cursor-pointer"
            >
              <RotateCcw size={12.5} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  return createPortal(modalContent, document.body);
}
