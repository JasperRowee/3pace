import { execFile } from "node:child_process";
import os from "node:os";
import type {
  Bot,
  DocItem,
  LiveTaskCardPayload,
  LiveTaskWorkerSlot,
  Message,
  TaskLineItem,
  WorkflowExecutionMode,
  WorkflowNetDefinition,
  WorkflowNetEdge,
  WorkflowNetKind,
  WorkflowNetNode,
  WorkflowNetNodeRunState,
  WorkflowNetNodeType,
  WorkflowNetParallelBranch,
  WorkflowNetRun,
} from "@3pace/shared";
import { resolveThreadExecutionWorkspace } from "../ai/mcp-bridge.ts";
import { pushMessageToP2pIfRegistered } from "../chat-engine.ts";
import type { ThreePaceStore } from "../db.ts";
import { assertNotProtectedAppBundle } from "../fs-ops.ts";
import { createActionCardAndNeedsYou, makeId } from "../permissions.ts";
import {
  compileModularLanesWorkflow,
  isModularLanesEnvelope,
  type CompiledModularWorkflow,
  type ModularLanesWorkflowSpec,
} from "./workflow-lanes-compiler.ts";

export const WORKFLOW_NETS_KV_KEY = "workflow_nets";
export const WORKFLOW_NET_RUNS_KV_KEY = "workflow_net_runs";
export const MAX_WORKFLOW_NET_RUNS = 50;
export const MAX_WORKFLOW_NET_STEPS = 40;
export const MAX_WORKFLOW_REWORK_ROUNDS = 2;

type WorkflowRemoteBotStopper = (botId: string) => Promise<unknown> | unknown;
const workflowRemoteBotStoppers = new WeakMap<ThreePaceStore, WorkflowRemoteBotStopper>();

export function registerWorkflowRemoteBotStopper(
  store: ThreePaceStore,
  stopper: WorkflowRemoteBotStopper,
): void {
  workflowRemoteBotStoppers.set(store, stopper);
}

const VALID_NODE_TYPES = new Set<WorkflowNetNodeType>([
  "trigger",
  "agent",
  "parallel",
  "loop",
  "gate",
  "action",
]);

function createBuiltInWorkflowNets(): WorkflowNetDefinition[] {
  const baseTs = 1700000000000;
  return [
    {
      id: "tpl_design_direct",
      name: "设计 + 直出",
      description: "1 路高强度方案设计 → 直接落地编码",
      kind: "run",
      enabled: true,
      builtIn: true,
      threadId: null,
      projectId: null,
      createdBy: "user",
      createdAt: baseTs,
      updatedAt: baseTs,
      nodes: [
        {
          id: "n_trigger",
          type: "trigger",
          label: "手动启动",
          x: 60,
          y: 140,
          config: { triggerKind: "manual" },
        },
        {
          id: "n_design",
          type: "agent",
          label: "高强度方案设计",
          x: 300,
          y: 140,
          config: {
            blockKind: "design",
            access: "read",
            effort: "high",
            instruction: "深入调研上下文与代码边界，输出高强度技术设计方案与清晰变更清单（只读阶段）",
          },
        },
        {
          id: "n_execute",
          type: "agent",
          label: "直接落地编码",
          x: 540,
          y: 140,
          config: {
            blockKind: "execute",
            executeMode: "direct",
            access: "write",
            instruction: "严格按照方案设计直接落地编码并完成自测验证：\n{{n_design.output}}",
          },
        },
      ],
      edges: [
        { id: "e_1", from: "n_trigger", to: "n_design" },
        { id: "e_2", from: "n_design", to: "n_execute" },
      ],
    },
    {
      id: "tpl_design_approve_parallel_tdd_review",
      name: "设计 → 审批 → 并行 TDD → 验收",
      description: "方案设计 → 人工审批 → 多路并行全程 TDD → 终审验收",
      kind: "run",
      enabled: true,
      builtIn: true,
      threadId: null,
      projectId: null,
      createdBy: "user",
      createdAt: baseTs + 1,
      updatedAt: baseTs + 1,
      nodes: [
        {
          id: "n_trigger",
          type: "trigger",
          label: "手动启动",
          x: 60,
          y: 140,
          config: { triggerKind: "manual" },
        },
        {
          id: "n_design",
          type: "agent",
          label: "方案设计",
          x: 300,
          y: 140,
          config: {
            blockKind: "design",
            access: "read",
            effort: "high",
            instruction: "只读调研上下文与代码结构，输出清晰架构设计、模块边界、数据契约与测试用例清单",
          },
        },
        {
          id: "n_gate",
          type: "gate",
          label: "人工审批",
          x: 540,
          y: 140,
          config: { approverKind: "requester" },
        },
        {
          id: "n_parallel",
          type: "parallel",
          label: "多路并行全程 TDD",
          x: 780,
          y: 140,
          config: {
            blockKind: "dispatch",
            dispatchCategory: "parallel",
            branchExecuteMode: "tdd",
            tddMode: true,
            branches: [
              {
                id: "b_tdd_1",
                label: "分支 A · 核心逻辑 (TDD)",
                access: "write",
                instruction:
                  "严格按 Red-Green-Refactor 全程 TDD 落地核心实现（先写失败断言再最小实现转绿并重构），遵循设计方案：\n{{n_design.output}}",
              },
              {
                id: "b_tdd_2",
                label: "分支 B · 集成与边界验证 (TDD)",
                access: "write",
                instruction:
                  "严格按 Red-Green-Refactor 全程 TDD 补全接口集成、边界条件与回归测试，遵循设计方案：\n{{n_design.output}}",
              },
            ],
          },
        },
        {
          id: "n_review",
          type: "agent",
          label: "终审验收",
          x: 1020,
          y: 140,
          config: {
            access: "read",
            instruction:
              "只读终审所有并行分支产出，检查契约一致性、边界缺陷、测试覆盖率并输出验收结论：\n{{n_parallel.output}}",
          },
        },
      ],
      edges: [
        { id: "e_1", from: "n_trigger", to: "n_design" },
        { id: "e_2", from: "n_design", to: "n_gate" },
        { id: "e_3", from: "n_gate", to: "n_parallel" },
        { id: "e_4", from: "n_parallel", to: "n_review" },
      ],
    },
    {
      id: "tpl_blind_design_direct",
      name: "盲选设计 → 直出",
      description: "2 路独立盲选出稿 → 人工拍板 → 按胜出方案直出",
      kind: "run",
      enabled: true,
      builtIn: true,
      threadId: null,
      projectId: null,
      createdBy: "user",
      createdAt: baseTs + 2,
      updatedAt: baseTs + 2,
      nodes: [
        {
          id: "n_trigger",
          type: "trigger",
          label: "手动启动",
          x: 60,
          y: 140,
          config: { triggerKind: "manual" },
        },
        {
          id: "n_blind",
          type: "parallel",
          label: "2 路独立盲选出稿",
          x: 300,
          y: 140,
          config: {
            blockKind: "dispatch",
            dispatchCategory: "blind",
            blindMode: true,
            branches: [
              {
                id: "b_blind_1",
                label: "盲选方案 A",
                access: "read",
                instruction: "独立完成架构与实现方案设计，不参考其他候选输出",
              },
              {
                id: "b_blind_2",
                label: "盲选方案 B",
                access: "read",
                instruction: "独立完成架构与实现方案设计，不参考其他候选输出",
              },
            ],
          },
        },
        {
          id: "n_gate",
          type: "gate",
          label: "人工拍板",
          x: 540,
          y: 140,
          config: { approverKind: "requester" },
        },
        {
          id: "n_execute",
          type: "agent",
          label: "按胜出方案直出",
          x: 780,
          y: 140,
          config: {
            blockKind: "execute",
            executeMode: "direct",
            access: "write",
            instruction: "按照拍板胜出的方案直接落地编码与验证：\n{{n_blind.output}}",
          },
        },
      ],
      edges: [
        { id: "e_1", from: "n_trigger", to: "n_blind" },
        { id: "e_2", from: "n_blind", to: "n_gate" },
        { id: "e_3", from: "n_gate", to: "n_execute" },
      ],
    },
    {
      id: "tpl_design_parallel_tdd_verify_loop",
      name: "设计 → 并行 TDD → 验收循环",
      description: "方案设计 → 多路并行 TDD → 验收复检，不通过打回循环直到全绿",
      kind: "run",
      enabled: true,
      builtIn: true,
      threadId: null,
      projectId: null,
      createdBy: "user",
      createdAt: baseTs + 3,
      updatedAt: baseTs + 3,
      nodes: [
        {
          id: "n_trigger",
          type: "trigger",
          label: "手动启动",
          x: 60,
          y: 140,
          config: { triggerKind: "manual" },
        },
        {
          id: "n_design",
          type: "agent",
          label: "方案设计",
          x: 300,
          y: 140,
          config: {
            blockKind: "design",
            access: "read",
            effort: "high",
            instruction: "只读调研上下文并输出模块边界、接口契约与 TDD 测试清单",
          },
        },
        {
          id: "n_parallel",
          type: "parallel",
          label: "多路并行 TDD",
          x: 540,
          y: 140,
          config: {
            blockKind: "dispatch",
            dispatchCategory: "parallel",
            branchExecuteMode: "tdd",
            tddMode: true,
            branches: [
              {
                id: "b_tdd_1",
                label: "分支 A · 核心实现 (TDD)",
                access: "write",
                instruction: "按 Red-Green-Refactor TDD 完成核心实现：\n{{n_design.output}}",
              },
              {
                id: "b_tdd_2",
                label: "分支 B · 集成与测试 (TDD)",
                access: "write",
                instruction: "按 Red-Green-Refactor TDD 完成集成联调与边界测试：\n{{n_design.output}}",
              },
            ],
          },
        },
        {
          id: "n_loop",
          type: "loop",
          label: "验收复检循环",
          x: 780,
          y: 140,
          config: {
            blockKind: "execute",
            executeMode: "direct",
            maxRounds: 5,
            verifyCommand: "pnpm test",
            instruction: "执行验收复检，若未全绿则定位缺陷、精准修复并重新验证，直至全部通过：\n{{n_parallel.output}}",
          },
        },
      ],
      edges: [
        { id: "e_1", from: "n_trigger", to: "n_design" },
        { id: "e_2", from: "n_design", to: "n_parallel" },
        { id: "e_3", from: "n_parallel", to: "n_loop" },
      ],
    },
    {
      id: "tpl_parallel_direct_cross_review",
      name: "并行直出 → 跨模型终审",
      description: "跳过设计，多路并行实现 → 跨模型严格审核",
      kind: "run",
      enabled: true,
      builtIn: true,
      threadId: null,
      projectId: null,
      createdBy: "user",
      createdAt: baseTs + 4,
      updatedAt: baseTs + 4,
      nodes: [
        {
          id: "n_trigger",
          type: "trigger",
          label: "手动启动",
          x: 60,
          y: 140,
          config: { triggerKind: "manual" },
        },
        {
          id: "n_parallel",
          type: "parallel",
          label: "多路并行实现",
          x: 300,
          y: 140,
          config: {
            blockKind: "dispatch",
            dispatchCategory: "parallel",
            branchExecuteMode: "direct",
            branches: [
              {
                id: "b_impl_1",
                label: "分支 A · 服务端实现",
                access: "write",
                instruction: "直接落地服务端核心逻辑与接口改动",
              },
              {
                id: "b_impl_2",
                label: "分支 B · 前端与集成",
                access: "write",
                instruction: "直接落地前端交互集成与配套测试",
              },
            ],
          },
        },
        {
          id: "n_review",
          type: "agent",
          label: "跨模型严格审核",
          x: 540,
          y: 140,
          config: {
            access: "read",
            instruction: "独立跨模型严格审核各分支代码变更、边界隐患与回归风险，输出终审意见：\n{{n_parallel.output}}",
          },
        },
      ],
      edges: [
        { id: "e_1", from: "n_trigger", to: "n_parallel" },
        { id: "e_2", from: "n_parallel", to: "n_review" },
      ],
    },
    {
      id: "tpl_diagnose_fix_verify",
      name: "排查诊断 → 定点修复 → 回归验收",
      description: "先只读复现定位根因 → 最小修复 → 回归验证",
      kind: "run",
      enabled: true,
      builtIn: true,
      threadId: null,
      projectId: null,
      createdBy: "user",
      createdAt: baseTs + 5,
      updatedAt: baseTs + 5,
      nodes: [
        {
          id: "n_trigger",
          type: "trigger",
          label: "手动启动",
          x: 60,
          y: 140,
          config: { triggerKind: "manual" },
        },
        {
          id: "n_diagnose",
          type: "agent",
          label: "只读复现定位根因",
          x: 300,
          y: 140,
          config: {
            access: "read",
            effort: "high",
            instruction: "只读复现问题、收集日志与调用栈证据，精准定位根因并给出最小修复方案",
          },
        },
        {
          id: "n_fix",
          type: "agent",
          label: "定点最小修复",
          x: 540,
          y: 140,
          config: {
            blockKind: "execute",
            executeMode: "direct",
            access: "write",
            instruction: "基于根因结论实施定点最小修复并补充防回归测试：\n{{n_diagnose.output}}",
          },
        },
        {
          id: "n_verify",
          type: "agent",
          label: "回归验证",
          x: 780,
          y: 140,
          config: {
            access: "read",
            instruction: "执行回归测试与构建验证，确认根因彻底消除且无副作用：\n{{n_fix.output}}",
          },
        },
      ],
      edges: [
        { id: "e_1", from: "n_trigger", to: "n_diagnose" },
        { id: "e_2", from: "n_diagnose", to: "n_fix" },
        { id: "e_3", from: "n_fix", to: "n_verify" },
      ],
    },
    {
      id: "tpl_multi_client_parallel_verify",
      name: "多端联调直出 → 双端实测验收",
      description: "桌面 + 手机并行实现 → 实测截图验收闭环",
      kind: "run",
      enabled: true,
      builtIn: true,
      threadId: null,
      projectId: null,
      createdBy: "user",
      createdAt: baseTs + 6,
      updatedAt: baseTs + 6,
      nodes: [
        {
          id: "n_trigger",
          type: "trigger",
          label: "手动启动",
          x: 60,
          y: 140,
          config: { triggerKind: "manual" },
        },
        {
          id: "n_parallel",
          type: "parallel",
          label: "桌面 + 手机并行实现",
          x: 300,
          y: 140,
          config: {
            blockKind: "dispatch",
            dispatchCategory: "parallel",
            branchExecuteMode: "direct",
            branches: [
              {
                id: "b_desktop",
                label: "分支 A · 桌面端实现",
                access: "write",
                instruction: "完成桌面端界面与接口联调直出",
              },
              {
                id: "b_mobile",
                label: "分支 B · 移动端实现",
                access: "write",
                instruction: "完成移动端界面适配与接口联调直出",
              },
            ],
          },
        },
        {
          id: "n_verify",
          type: "agent",
          label: "双端实测截图验收",
          x: 540,
          y: 140,
          config: {
            access: "read",
            instruction: "对桌面端与移动端完成实测交互与截图核验，输出双端验收闭环报告：\n{{n_parallel.output}}",
          },
        },
      ],
      edges: [
        { id: "e_1", from: "n_trigger", to: "n_parallel" },
        { id: "e_2", from: "n_parallel", to: "n_verify" },
      ],
    },
    {
      id: "tpl_script_watchdog",
      name: "零 Token 巡检 → 异常唤醒修复",
      description: "纯脚本健康巡检 → 异常唤醒 AI 修复",
      kind: "standing",
      enabled: false,
      builtIn: true,
      threadId: null,
      projectId: null,
      createdBy: "user",
      createdAt: baseTs + 7,
      updatedAt: baseTs + 7,
      nodes: [
        {
          id: "n_trigger",
          type: "trigger",
          label: "定时触发 (*/15 * * * *)",
          x: 60,
          y: 140,
          config: { triggerKind: "cron", schedule: "*/15 * * * *" },
        },
        {
          id: "n_script",
          type: "action",
          label: "纯脚本健康巡检",
          x: 300,
          y: 140,
          config: {
            actionKind: "script",
            command: "echo 'healthcheck ok'",
          },
        },
        {
          id: "n_fix",
          type: "agent",
          label: "异常唤醒 AI 修复",
          x: 540,
          y: 140,
          config: {
            access: "write",
            instruction: "根据脚本失败日志排查根因并执行修复",
          },
        },
      ],
      edges: [
        { id: "e_1", from: "n_trigger", to: "n_script" },
        { id: "e_2", from: "n_script", to: "n_fix", condition: "on_error" },
      ],
    },
  ];
}

const BUILTIN_TEMPLATE_IDS = new Set(createBuiltInWorkflowNets().map((t) => t.id));
const WORKFLOW_EPHEMERAL_NETS_KV_KEY = "workflow_ephemeral_nets";
const EPHEMERAL_WORKFLOW_NETS = new Map<string, WorkflowNetDefinition>();
const MAX_EPHEMERAL_WORKFLOW_NETS = 100;
const ACTIVE_WORKFLOW_NET_RUN_IDS = new Set<string>();
const WORKFLOW_NET_RESUME_TIMERS = new Set<ReturnType<typeof setTimeout>>();

function loadPersistedEphemeralWorkflowNets(store: ThreePaceStore): WorkflowNetDefinition[] {
  const raw = store.getKv<WorkflowNetDefinition[]>(WORKFLOW_EPHEMERAL_NETS_KV_KEY);
  return Array.isArray(raw) ? raw : [];
}

function registerEphemeralWorkflowNet(store: ThreePaceStore, net: WorkflowNetDefinition): void {
  EPHEMERAL_WORKFLOW_NETS.set(net.id, net);
  if (EPHEMERAL_WORKFLOW_NETS.size > MAX_EPHEMERAL_WORKFLOW_NETS) {
    const oldestKey = EPHEMERAL_WORKFLOW_NETS.keys().next().value;
    if (oldestKey) EPHEMERAL_WORKFLOW_NETS.delete(oldestKey);
  }
  // Persist in a separate KV bucket (NOT workflow_nets) so server restart can auto-resume
  // interrupted ephemeral runs without polluting snap.workflowNets.
  const existing = loadPersistedEphemeralWorkflowNets(store).filter((n) => n.id !== net.id);
  store.setKv(WORKFLOW_EPHEMERAL_NETS_KV_KEY, [net, ...existing].slice(0, MAX_WORKFLOW_NET_RUNS));
}

export function truncateCleanMarkdown(raw: string, maxLen: number): string {
  const normalized = raw.replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!normalized || normalized.length <= maxLen) return normalized;

  // Collect Markdown link [text](url) and inline code `...` spans so we never split inside them
  const protectedSpans: Array<[number, number]> = [];
  const mdLinkRe = /\[[^\]\n]+\]\([^)\n]+\)/g;
  let m: RegExpExecArray | null;
  while ((m = mdLinkRe.exec(normalized)) !== null) {
    protectedSpans.push([m.index, m.index + m[0].length]);
  }
  const inlineCodeRe = /`[^`\n]+`/g;
  while ((m = inlineCodeRe.exec(normalized)) !== null) {
    protectedSpans.push([m.index, m.index + m[0].length]);
  }

  const enclosingSpanStart = (pos: number): number | null => {
    for (const [start, end] of protectedSpans) {
      if (pos > start && pos < end) return start;
    }
    return null;
  };

  let cut = maxLen;
  const minBoundary = Math.floor(maxLen * 0.55);
  let bestBoundary = -1;
  for (let i = Math.min(maxLen, normalized.length - 1); i >= minBoundary; i -= 1) {
    const ch = normalized[i]!;
    const prev = i > 0 ? normalized[i - 1] : "";
    const isEndPunct =
      ch === "。" ||
      ch === "！" ||
      ch === "？" ||
      ch === "\n" ||
      (ch === " " && (prev === "." || prev === "!" || prev === "?" || prev === ";"));
    if (isEndPunct) {
      const candidate = ch === "\n" || ch === " " ? i : i + 1;
      if (enclosingSpanStart(candidate) === null) {
        bestBoundary = candidate;
        break;
      }
    }
  }

  if (bestBoundary > 0) {
    cut = bestBoundary;
  } else {
    const spanStart = enclosingSpanStart(cut);
    if (spanStart !== null && spanStart > 0) {
      cut = spanStart;
    }
  }

  let sliced = normalized.slice(0, cut).trimEnd();
  // Strip dangling unclosed Markdown link opening like "[label](http..." or "[label"
  sliced = sliced.replace(/\[[^\]\n]*\]\([^)\n]*$/, "").replace(/\[[^\]\n]*$/, "").trimEnd();
  // Strip odd trailing backtick
  const tickCount = (sliced.match(/`/g) ?? []).length;
  if (tickCount % 2 === 1) {
    const lastTick = sliced.lastIndexOf("`");
    if (lastTick > 0) sliced = sliced.slice(0, lastTick).trimEnd();
  }
  return sliced ? `${sliced}…` : `${normalized.slice(0, Math.max(1, maxLen - 1))}…`;
}

function loadStoredWorkflowNets(store: ThreePaceStore): WorkflowNetDefinition[] {
  const raw = store.getKv<WorkflowNetDefinition[]>(WORKFLOW_NETS_KV_KEY);
  return Array.isArray(raw) ? raw : [];
}

function saveStoredWorkflowNets(store: ThreePaceStore, items: WorkflowNetDefinition[]): void {
  store.setKv(WORKFLOW_NETS_KV_KEY, items);
  store.broadcast({ type: "snapshot_updated", reason: "workflow_nets_updated", at: Date.now() });
}

function loadWorkflowNetRuns(store: ThreePaceStore): WorkflowNetRun[] {
  const raw = store.getKv<WorkflowNetRun[]>(WORKFLOW_NET_RUNS_KV_KEY);
  return Array.isArray(raw) ? raw : [];
}

function saveWorkflowNetRuns(store: ThreePaceStore, runs: WorkflowNetRun[]): void {
  const capped = runs.slice(0, MAX_WORKFLOW_NET_RUNS);
  store.setKv(WORKFLOW_NET_RUNS_KV_KEY, capped);
  store.broadcast({ type: "snapshot_updated", reason: "workflow_net_run_updated", at: Date.now() });
}

function mapWorkflowNodeStatusToTaskStep(
  status: WorkflowNetNodeRunState["status"] | undefined,
): "pending" | "running" | "done" | "blocked" {
  if (status === "done" || status === "skipped") return "done";
  if (status === "running") return "running";
  if (status === "waiting_gate" || status === "failed") return "blocked";
  return "pending";
}

function syncWorkflowNetRunToTaskLine(
  store: ThreePaceStore,
  run: WorkflowNetRun,
  netOverride?: WorkflowNetDefinition | null,
  dryRunOverride?: boolean,
): void {
  const net = netOverride ?? getWorkflowNet(store, run.netId);
  if (!net) return;
  const stepNodes = net.nodes.filter((n) => n.type !== "trigger");
  if (stepNodes.length === 0) return;

  const isDryRun =
    typeof dryRunOverride === "boolean"
      ? dryRunOverride
      : run.outputs?.["__dryRun"] === "1";

  const taskLineId = `tl_wf_${run.id}`;
  const cardMsgId = `msg_wfcard_${run.id}`;
  const now = Date.now();
  const snapRead = store.getSnapshot();

  type RichTaskStep = TaskLineItem["steps"][number] & { detail?: string; botName?: string };
  const steps: RichTaskStep[] = [];
  const cardSteps: NonNullable<LiveTaskCardPayload["steps"]> = [];
  const workers: LiveTaskWorkerSlot[] = [];

  for (const n of stepNodes) {
    const nodeState = run.nodeStates[n.id];
    const nodeStepStatus = mapWorkflowNodeStatusToTaskStep(nodeState?.status);
    const nodeBotName = run.outputs?.[`__botName:${n.id}`] || n.config.botName || undefined;

    const explicitBranches = Array.isArray(n.config.branches) ? n.config.branches : [];
    const hasRecordedBranchOutputs = Boolean(
      n.type === "parallel" &&
        Object.keys(run.outputs ?? {}).some((k) => k.startsWith(`__branchOut:${n.id}:`)),
    );
    const branchesToExpand: WorkflowNetParallelBranch[] =
      n.type === "parallel"
        ? explicitBranches.length > 0
          ? explicitBranches
          : !isDryRun && (hasRecordedBranchOutputs || n.config.blockKind === "dispatch")
            ? [
                {
                  id: `${n.id}_b1`,
                  label: n.config.dispatchCategory === "blind" ? "候选方案 A" : "分支 A",
                  access: n.config.branchExecuteMode === "readonly" ? "read" : "write",
                },
                {
                  id: `${n.id}_b2`,
                  label: n.config.dispatchCategory === "blind" ? "候选方案 B" : "分支 B",
                  access: n.config.branchExecuteMode === "readonly" ? "read" : "write",
                },
              ]
            : []
        : [];

    if (branchesToExpand.length > 0) {
      for (let bIdx = 0; bIdx < branchesToExpand.length; bIdx += 1) {
        const br = branchesToExpand[bIdx]!;
        const brOut = (run.outputs?.[`__branchOut:${n.id}:${br.id}`] ?? "").trim();
        const brBotName =
          run.outputs?.[`__branchBot:${n.id}:${br.id}`] ||
          br.botName ||
          nodeBotName ||
          undefined;
        const brBotId = run.outputs?.[`__branchBotId:${n.id}:${br.id}`] || br.botId || undefined;
        const brRawStatus = run.outputs?.[`__branchStatus:${n.id}:${br.id}`];
        const brStatus: "pending" | "running" | "done" | "blocked" =
          nodeStepStatus === "blocked"
            ? "blocked"
            : brRawStatus === "done"
              ? "done"
              : brRawStatus === "failed"
                ? "blocked"
                : brRawStatus === "running"
                  ? "running"
                  : nodeStepStatus;
        const brDetail = brOut
          ? truncateCleanMarkdown(brOut, 220)
          : br.instruction?.trim()
            ? truncateCleanMarkdown(br.instruction.trim(), 160)
            : undefined;
        const stepId = `${n.id}:${br.id}`;
        const stepTitle = `${n.label} · ${br.label}`;
        steps.push({
          id: stepId,
          title: stepTitle,
          status: brStatus,
          ...(brBotName ? { assigneeName: brBotName, botName: brBotName } : {}),
          ...(brDetail ? { detail: brDetail } : {}),
        });
        cardSteps.push({
          id: stepId,
          title: stepTitle,
          status: brStatus,
          ...(brDetail ? { prompt: brDetail } : {}),
          ...(nodeState?.startedAt ? { startedAt: nodeState.startedAt } : {}),
          ...(nodeState?.finishedAt ? { completedAt: nodeState.finishedAt } : {}),
        });

        const matchedBot =
          (brBotId ? snapRead.bots.find((b) => b.id === brBotId) : undefined) ??
          (brBotName ? snapRead.bots.find((b) => b.name.toLowerCase() === brBotName.toLowerCase()) : undefined) ??
          snapRead.bots.find((b) => b.isRemoteFriendBot !== true) ??
          snapRead.bots[0];
        const brMeta = br as unknown as Record<string, unknown>;
        const brModel =
          run.outputs?.[`__branchModel:${n.id}:${br.id}`] ||
          (typeof brMeta.model === "string"
            ? brMeta.model.trim()
            : "") ||
          matchedBot?.model ||
          "default";
        workers.push({
          id: stepId,
          role: br.label || `Worker-${bIdx + 1}`,
          engine: matchedBot?.engine ?? "claude",
          model: brModel,
          task: truncateCleanMarkdown(br.instruction?.trim() || n.label || br.label, 160),
          status: brStatus === "blocked" ? "failed" : brStatus,
          ...(nodeState?.startedAt ? { startedAt: nodeState.startedAt } : {}),
          ...(nodeState?.finishedAt ? { completedAt: nodeState.finishedAt } : {}),
          ...(brDetail ? { summary: brDetail } : {}),
          ...(brOut ? { output: truncateCleanMarkdown(brOut, 1200) } : {}),
        });
      }
      continue;
    }

    const rawOut = (nodeState?.output ?? run.outputs?.[n.id] ?? nodeState?.error ?? "").trim();
    const detail = rawOut
      ? truncateCleanMarkdown(rawOut, 220)
      : n.config.instruction?.trim()
        ? truncateCleanMarkdown(n.config.instruction.trim(), 160)
        : undefined;
    steps.push({
      id: n.id,
      title: n.label || n.id,
      status: nodeStepStatus,
      ...(nodeBotName ? { assigneeName: nodeBotName, botName: nodeBotName } : {}),
      ...(detail ? { detail } : {}),
    });
    cardSteps.push({
      id: n.id,
      title: n.label || n.id,
      status: nodeStepStatus,
      ...(detail ? { prompt: detail } : {}),
      ...(nodeState?.startedAt ? { startedAt: nodeState.startedAt } : {}),
      ...(nodeState?.finishedAt ? { completedAt: nodeState.finishedAt } : {}),
    });
  }

  const doneCount = steps.filter((s) => s.status === "done").length;
  const progressPct =
    run.status === "completed"
      ? 100
      : Math.round((doneCount / Math.max(1, steps.length)) * 100);
  const tlStatus: TaskLineItem["status"] =
    run.status === "completed"
      ? "done"
      : run.status === "waiting_gate"
        ? "waiting_user"
        : run.status === "failed" || run.status === "cancelled"
          ? "failed"
          : "running";

  const hasBlind = stepNodes.some(
    (n) =>
      n.config.blindMode === true ||
      n.config.dispatchCategory === "blind" ||
      n.config.convergeMode === "blind_judge",
  );
  const hasPool = stepNodes.some((n) => n.config.dispatchCategory === "pool");
  const hasParallel = stepNodes.some((n) => n.type === "parallel" || n.config.blockKind === "dispatch");
  const cardMode: WorkflowExecutionMode = hasBlind
    ? "blind"
    : hasPool
      ? "self_claim"
      : hasParallel
        ? "parallel"
        : "solo";
  const cardPhase: LiveTaskCardPayload["phase"] =
    run.status === "completed"
      ? "completed"
      : run.status === "waiting_gate"
        ? "awaiting_approval"
        : run.status === "cancelled" || run.status === "failed"
          ? "cancelled"
          : "running";

  let cardMessageForP2p: Message | null = null;
  store.mutate("workflow_net_taskline_sync", (draft, helpers) => {
    draft.taskLines ??= [];
    const thread = draft.threads.find((t) => t.id === run.threadId);
    const group = thread?.kind === "group" ? draft.groups.find((g) => g.id === thread.targetId) : undefined;
    const initiatorBotId = run.initiatorBotId || net.initiatorBotId;
    const leadBot =
      (initiatorBotId ? draft.bots.find((b) => b.id === initiatorBotId) : undefined) ??
      stepNodes
        .map((n) => {
          const bid = run.outputs?.[`__botId:${n.id}`] || n.config.botId;
          return bid ? draft.bots.find((b) => b.id === bid) : undefined;
        })
        .find(Boolean) ??
      (thread?.kind === "bot_dm" ? draft.bots.find((b) => b.id === thread.targetId) : undefined) ??
      (group ? draft.bots.find((b) => group.memberBotIds.includes(b.id) && b.isRemoteFriendBot !== true) : undefined) ??
      draft.bots.find((b) => b.isRemoteFriendBot !== true) ??
      draft.bots[0];
    const leadBotId = leadBot?.id ?? "bot_workflow";

    const liveTaskCard: LiveTaskCardPayload = {
      taskLineId,
      mode: cardMode,
      specEnabled: stepNodes.some((n) => n.config.blockKind === "design" || n.config.branchDesignFirst === true),
      approvalRequired: stepNodes.some((n) => n.type === "gate" || n.config.requireApproval === true),
      phase: cardPhase,
      leadBotId,
      title: run.netName || net.name,
      startedAt: run.startedAt,
      updatedAt: now,
      steps: cardSteps,
      ...(workers.length > 0 ? { workers } : {}),
    };

    const existing = draft.taskLines.find((t) => t.id === taskLineId);
    if (existing) {
      existing.title = net.name;
      existing.status = tlStatus;
      existing.leadBotId = leadBotId;
      existing.steps = steps;
      existing.liveTaskCard = structuredClone(liveTaskCard);
      if (!isDryRun && run.threadId) {
        existing.cardMessageId = cardMsgId;
      }
      existing.progressPct = progressPct;
      existing.updatedAt = now;
      if (tlStatus === "done" || tlStatus === "failed") {
        existing.completedAt = run.finishedAt ?? now;
      } else {
        existing.completedAt = null;
      }
    } else {
      draft.taskLines.unshift({
        id: taskLineId,
        threadId: run.threadId,
        title: net.name,
        status: tlStatus,
        leadBotId,
        steps,
        subagents: [],
        liveTaskCard: structuredClone(liveTaskCard),
        cardMessageId: !isDryRun && run.threadId ? cardMsgId : null,
        progressPct,
        createdAt: run.startedAt,
        completedAt: tlStatus === "done" || tlStatus === "failed" ? (run.finishedAt ?? now) : null,
        source: "live",
        updatedAt: now,
      });
    }

    if (!isDryRun && run.threadId) {
      const msgList = (draft.messagesByThread[run.threadId] ??= []);
      // Sweep orphaned empty shell bot bubbles (TEXT: "", kind: "text") left behind when a bot dispatches a workflow net
      for (let i = msgList.length - 1; i >= 0; i -= 1) {
        const m = msgList[i]!;
        if (
          m.id !== cardMsgId &&
          m.role === "bot" &&
          m.kind === "text" &&
          m.senderBotId === leadBotId &&
          !(m.text || "").trim() &&
          !m.liveTaskCard &&
          !m.actionCard &&
          !(m.attachments && m.attachments.length > 0) &&
          Math.abs(m.createdAt - run.startedAt) <= 120_000
        ) {
          msgList.splice(i, 1);
        }
      }
      const existingCard = msgList.find((m) => m.id === cardMsgId);
      const completionSummary = run.outputs?.["__completion_summary"]?.trim();
      const cardText = completionSummary || run.netName || net.name;
      if (existingCard) {
        existingCard.text = cardText;
        existingCard.senderBotId = leadBotId;
        existingCard.senderName = leadBot?.name ?? existingCard.senderName ?? "工作流助手";
        existingCard.senderAvatarUrl = leadBot?.avatarUrl ?? existingCard.senderAvatarUrl ?? null;
        existingCard.liveTaskCard = structuredClone(liveTaskCard);
        helpers.emitMessage(existingCard);
        cardMessageForP2p = structuredClone(existingCard);
      } else {
        const cardMsg: Message = {
          id: cardMsgId,
          threadId: run.threadId,
          role: "bot",
          kind: "task_card",
          senderBotId: leadBotId,
          senderName: leadBot?.name ?? "工作流助手",
          senderAvatarUrl: leadBot?.avatarUrl ?? null,
          isRemoteFriend: false,
          text: cardText,
          liveTaskCard: structuredClone(liveTaskCard),
          createdAt: run.startedAt,
        };
        msgList.push(cardMsg);
        helpers.emitMessage(cardMsg);
        cardMessageForP2p = structuredClone(cardMsg);
      }
    }
  });

  if (cardMessageForP2p && run.threadId) {
    pushMessageToP2pIfRegistered(store, run.threadId, cardMessageForP2p);
  }
}

function upsertWorkflowNetRun(
  store: ThreePaceStore,
  run: WorkflowNetRun,
  netOverride?: WorkflowNetDefinition | null,
  dryRunOverride?: boolean,
): void {
  const runs = loadWorkflowNetRuns(store);
  const idx = runs.findIndex((r) => r.id === run.id);
  run.updatedAt = Date.now();
  if (idx === -1) {
    runs.unshift(run);
  } else {
    runs[idx] = run;
  }
  saveWorkflowNetRuns(store, runs);
  syncWorkflowNetRunToTaskLine(store, run, netOverride, dryRunOverride);
}

function sanitizeParallelBranch(
  raw: unknown,
  nodeId: string,
  idx: number,
): (WorkflowNetParallelBranch & {
  model?: string;
  role?: string;
  workMode?: string;
  laneId?: string;
  engine?: string;
  reasoningEffort?: "low" | "medium" | "high";
  allowedFiles?: string[];
  acceptanceCriteria?: string[];
}) | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Record<string, unknown>;
  const id = typeof item.id === "string" && item.id.trim() ? item.id.trim() : `${nodeId}_b${idx + 1}`;
  const role = typeof item.role === "string" && item.role.trim() ? item.role.trim() : undefined;
  const model = typeof item.model === "string" && item.model.trim() ? item.model.trim() : undefined;
  const workMode = typeof item.workMode === "string" && item.workMode.trim() ? item.workMode.trim().toLowerCase() : undefined;
  const laneId = typeof item.laneId === "string" && item.laneId.trim() ? item.laneId.trim() : undefined;
  const engine = typeof item.engine === "string" && item.engine.trim() ? item.engine.trim() : undefined;
  const rawEffort = typeof item.reasoningEffort === "string" ? item.reasoningEffort.trim().toLowerCase() : "";
  const reasoningEffort: "low" | "medium" | "high" | undefined =
    rawEffort === "low" || rawEffort === "medium" || rawEffort === "high" ? rawEffort : undefined;
  const allowedFiles = Array.isArray(item.allowedFiles)
    ? item.allowedFiles
        .filter((f): f is string => typeof f === "string" && f.trim().length > 0)
        .map((f) => f.trim())
        .slice(0, 50)
    : undefined;
  const acceptanceCriteria = Array.isArray(item.acceptanceCriteria)
    ? item.acceptanceCriteria
        .filter((c): c is string => typeof c === "string" && c.trim().length > 0)
        .map((c) => c.trim())
        .slice(0, 20)
    : undefined;
  const label =
    (typeof item.label === "string" && item.label.trim()) ||
    role ||
    model ||
    `分支 ${idx + 1}`;
  const instruction =
    (typeof item.instruction === "string" && item.instruction.trim()) ||
    (typeof item.task === "string" && item.task.trim()) ||
    undefined;
  const access: "read" | "write" | undefined =
    item.access === "read" || item.access === "write"
      ? item.access
      : workMode === "readonly"
        ? "read"
        : workMode === "tdd" || workMode === "direct"
          ? "write"
          : undefined;
  return {
    id,
    label,
    ...(typeof item.botId === "string" && item.botId.trim() ? { botId: item.botId.trim() } : {}),
    ...(typeof item.botName === "string" && item.botName.trim() ? { botName: item.botName.trim() } : {}),
    ...(access ? { access } : {}),
    ...(instruction ? { instruction } : {}),
    ...(model ? { model } : {}),
    ...(role ? { role } : {}),
    ...(workMode ? { workMode } : {}),
    ...(laneId ? { laneId } : {}),
    ...(engine ? { engine } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {}),
    ...(allowedFiles && allowedFiles.length > 0 ? { allowedFiles } : {}),
    ...(acceptanceCriteria && acceptanceCriteria.length > 0 ? { acceptanceCriteria } : {}),
  };
}

function sanitizeNodes(rawNodes: unknown): WorkflowNetNode[] {
  if (!Array.isArray(rawNodes)) return [];
  const result: WorkflowNetNode[] = [];
  for (let i = 0; i < rawNodes.length; i++) {
    const rawItem = rawNodes[i] as Record<string, unknown> | null;
    if (!rawItem || typeof rawItem !== "object") continue;
    const rawType = typeof rawItem.type === "string" ? rawItem.type.trim().toLowerCase() : "";
    const isForkAlias = rawType === "fork";
    const isApprovalAlias = rawType === "approval";
    const isReviewAlias = rawType === "review";
    const type: WorkflowNetNodeType = isForkAlias
      ? "parallel"
      : isApprovalAlias
        ? "gate"
        : isReviewAlias
          ? "agent"
          : VALID_NODE_TYPES.has(rawType as WorkflowNetNodeType)
            ? (rawType as WorkflowNetNodeType)
            : "agent";
    const id = typeof rawItem.id === "string" && rawItem.id.trim() ? rawItem.id.trim() : `n_${i + 1}`;
    const roleTop = typeof rawItem.role === "string" && rawItem.role.trim() ? rawItem.role.trim() : undefined;
    const label =
      (typeof rawItem.label === "string" && rawItem.label.trim()) ||
      roleTop ||
      (isReviewAlias ? "最终审核" : isApprovalAlias ? "人工审批" : isForkAlias ? "并行分支" : type);
    const x = typeof rawItem.x === "number" && Number.isFinite(rawItem.x) ? rawItem.x : 60 + i * 240;
    const y = typeof rawItem.y === "number" && Number.isFinite(rawItem.y) ? rawItem.y : 140;
    const config: Record<string, unknown> =
      rawItem.config && typeof rawItem.config === "object"
        ? { ...(rawItem.config as Record<string, unknown>) }
        : {};

    // Lift shorthand top-level node fields into config when not explicitly set in config
    const liftKeys = [
      "instruction",
      "botId",
      "botName",
      "model",
      "role",
      "workMode",
      "access",
      "requireApproval",
      "approverKind",
      "tddMode",
      "executeMode",
      "branchExecuteMode",
      "verifyCommand",
      "maxRounds",
      "actionKind",
      "command",
      "messageTemplate",
      "blockKind",
      "dispatchCategory",
      "convergeMode",
      "effort",
      "engine",
      "reasoningEffort",
      "allowedFiles",
      "acceptanceCriteria",
      "modularStage",
      "readOnly",
      "permissionMode",
      "modularSourceSpec",
    ];
    for (const key of liftKeys) {
      if (config[key] === undefined && rawItem[key] !== undefined) {
        config[key] = rawItem[key];
      }
    }
    if (typeof config.engine === "string") {
      const trimmedEngine = config.engine.trim();
      if (trimmedEngine) {
        config.engine = trimmedEngine;
      } else {
        delete config.engine;
      }
    }
    if (typeof config.reasoningEffort === "string") {
      const normalizedEffort = config.reasoningEffort.trim().toLowerCase();
      if (normalizedEffort === "low" || normalizedEffort === "medium" || normalizedEffort === "high") {
        config.reasoningEffort = normalizedEffort;
      } else {
        delete config.reasoningEffort;
      }
    }
    if (Array.isArray(config.allowedFiles)) {
      const normalizedAllowed = config.allowedFiles
        .filter((f): f is string => typeof f === "string" && f.trim().length > 0)
        .map((f) => f.trim())
        .slice(0, 50);
      if (normalizedAllowed.length > 0) {
        config.allowedFiles = normalizedAllowed;
      } else {
        delete config.allowedFiles;
      }
    }
    if (Array.isArray(config.acceptanceCriteria)) {
      const normalizedCriteria = config.acceptanceCriteria
        .filter((c): c is string => typeof c === "string" && c.trim().length > 0)
        .map((c) => c.trim())
        .slice(0, 20);
      if (normalizedCriteria.length > 0) {
        config.acceptanceCriteria = normalizedCriteria;
      } else {
        delete config.acceptanceCriteria;
      }
    }
    if (config.instruction === undefined && typeof rawItem.task === "string" && rawItem.task.trim()) {
      config.instruction = rawItem.task.trim();
    }
    if (isReviewAlias) {
      if (!config.access) config.access = "read";
      if (!config.blockKind) config.blockKind = "converge";
    }
    const workMode = typeof config.workMode === "string" ? config.workMode.trim().toLowerCase() : "";
    if (workMode === "tdd") {
      config.tddMode = true;
      if (type === "parallel") {
        if (!config.branchExecuteMode) config.branchExecuteMode = "tdd";
      } else {
        if (!config.executeMode) config.executeMode = "tdd";
        if (!config.access) config.access = "write";
      }
    } else if (workMode === "readonly") {
      if (type === "parallel") {
        if (!config.branchExecuteMode) config.branchExecuteMode = "readonly";
      } else {
        if (!config.executeMode) config.executeMode = "readonly";
        config.access = "read";
      }
    } else if (workMode === "direct") {
      if (type === "parallel") {
        if (!config.branchExecuteMode) config.branchExecuteMode = "direct";
      } else {
        if (!config.executeMode) config.executeMode = "direct";
        if (!config.access) config.access = "write";
      }
    }
    const rawBranches = Array.isArray(config.branches)
      ? config.branches
      : Array.isArray(rawItem.branches)
        ? rawItem.branches
        : null;
    if (rawBranches) {
      const sanitizedBranches = rawBranches
        .map((br, bIdx) => sanitizeParallelBranch(br, id, bIdx))
        .filter((b): b is NonNullable<typeof b> => b !== null);
      config.branches = sanitizedBranches;
    }
    result.push({ id, type, label, x, y, config: config as WorkflowNetNode["config"] });
  }
  return result;
}

function sanitizeEdges(rawEdges: unknown): WorkflowNetEdge[] {
  if (!Array.isArray(rawEdges)) return [];
  const result: WorkflowNetEdge[] = [];
  for (let i = 0; i < rawEdges.length; i++) {
    const item = rawEdges[i] as Partial<WorkflowNetEdge> | null;
    if (!item || typeof item !== "object") continue;
    const from = typeof item.from === "string" ? item.from.trim() : "";
    const to = typeof item.to === "string" ? item.to.trim() : "";
    if (!from || !to) continue;
    const id = typeof item.id === "string" && item.id.trim() ? item.id.trim() : `e_${i + 1}`;
    result.push({
      id,
      from,
      to,
      ...(typeof item.condition === "string" && item.condition.trim()
        ? { condition: item.condition.trim() }
        : {}),
    });
  }
  return result;
}

export function listWorkflowNets(store: ThreePaceStore): WorkflowNetDefinition[] {
  const stored = loadStoredWorkflowNets(store);
  const storedById = new Map(stored.map((n) => [n.id, n]));
  const builtIns = createBuiltInWorkflowNets();
  const mergedBuiltIns = builtIns.map((tpl) => {
    const override = storedById.get(tpl.id);
    return override ? { ...override, builtIn: true } : tpl;
  });
  const custom = stored.filter((n) => !BUILTIN_TEMPLATE_IDS.has(n.id));
  return [...custom, ...mergedBuiltIns];
}

export function getWorkflowNet(store: ThreePaceStore, id: string): WorkflowNetDefinition | null {
  return (
    listWorkflowNets(store).find((n) => n.id === id) ??
    EPHEMERAL_WORKFLOW_NETS.get(id) ??
    loadPersistedEphemeralWorkflowNets(store).find((n) => n.id === id) ??
    null
  );
}

export function expandModularLanesInput(
  nodesRaw: unknown,
  edgesRaw: unknown,
  nameRaw?: unknown,
): {
  nodes: unknown;
  edges: unknown;
  name?: string;
  compiled?: CompiledModularWorkflow;
  error?: string;
} {
  if (!isModularLanesEnvelope(nodesRaw)) {
    return {
      nodes: nodesRaw,
      edges: edgesRaw,
      ...(typeof nameRaw === "string" ? { name: nameRaw } : {}),
    };
  }
  try {
    const compiled = compileModularLanesWorkflow(nodesRaw.spec);
    const resolvedName =
      typeof nameRaw === "string" && nameRaw.trim() ? nameRaw.trim() : compiled.name;
    return {
      nodes: compiled.nodes,
      edges: compiled.edges,
      name: resolvedName,
      compiled,
    };
  } catch (err) {
    return {
      nodes: nodesRaw,
      edges: edgesRaw,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function createWorkflowNet(
  store: ThreePaceStore,
  body: Partial<WorkflowNetDefinition>,
): { ok: boolean; status?: number; error?: string; net?: WorkflowNetDefinition } {
  const expanded = expandModularLanesInput(body.nodes, body.edges, body.name);
  if (expanded.error) {
    return { ok: false, status: 400, error: expanded.error };
  }
  const name =
    (typeof expanded.name === "string" ? expanded.name : typeof body.name === "string" ? body.name : "").trim();
  if (!name) return { ok: false, status: 400, error: "Workflow Net name is required" };
  const now = Date.now();
  const kind: WorkflowNetKind = body.kind === "standing" ? "standing" : "run";
  const nodes = sanitizeNodes(expanded.nodes);
  const edges = sanitizeEdges(expanded.edges);
  const net: WorkflowNetDefinition = {
    id: typeof body.id === "string" && body.id.trim() ? body.id.trim() : makeId("wfnet"),
    name,
    ...(typeof body.description === "string" && body.description.trim()
      ? { description: body.description.trim() }
      : {}),
    kind,
    enabled: typeof body.enabled === "boolean" ? body.enabled : kind === "run",
    builtIn: false,
    threadId: typeof body.threadId === "string" && body.threadId.trim() ? body.threadId.trim() : null,
    projectId: typeof body.projectId === "string" && body.projectId.trim() ? body.projectId.trim() : null,
    nodes:
      nodes.length > 0
        ? nodes
        : [
            {
              id: "n_trigger",
              type: "trigger",
              label: "手动启动",
              x: 60,
              y: 140,
              config: { triggerKind: "manual" },
            },
          ],
    edges,
    createdBy: body.createdBy === "bot" ? "bot" : "user",
    initiatorBotId: typeof body.initiatorBotId === "string" && body.initiatorBotId.trim() ? body.initiatorBotId.trim() : null,
    createdAt: now,
    updatedAt: now,
  };
  const stored = loadStoredWorkflowNets(store).filter((n) => n.id !== net.id);
  stored.unshift(net);
  saveStoredWorkflowNets(store, stored);
  return { ok: true, net };
}

export function updateWorkflowNet(
  store: ThreePaceStore,
  id: string,
  body: Partial<WorkflowNetDefinition>,
): { ok: boolean; status?: number; error?: string; net?: WorkflowNetDefinition } {
  const expanded = expandModularLanesInput(body.nodes, body.edges, body.name);
  if (expanded.error) {
    return { ok: false, status: 400, error: expanded.error };
  }
  const existing = getWorkflowNet(store, id);
  if (!existing) return { ok: false, status: 404, error: `Workflow Net not found: ${id}` };
  const updated: WorkflowNetDefinition = {
    ...existing,
    ...(typeof body.name === "string" && body.name.trim() ? { name: body.name.trim() } : {}),
    ...("description" in body
      ? {
          description:
            typeof body.description === "string" && body.description.trim()
              ? body.description.trim()
              : undefined,
        }
      : {}),
    ...(body.kind === "standing" || body.kind === "run" ? { kind: body.kind } : {}),
    ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
    ...("threadId" in body
      ? {
          threadId:
            typeof body.threadId === "string" && body.threadId.trim() ? body.threadId.trim() : null,
        }
      : {}),
    ...("projectId" in body
      ? {
          projectId:
            typeof body.projectId === "string" && body.projectId.trim() ? body.projectId.trim() : null,
        }
      : {}),
    ...(expanded.compiled
      ? { nodes: sanitizeNodes(expanded.nodes), edges: sanitizeEdges(expanded.edges) }
      : {
          ...(Array.isArray(body.nodes) ? { nodes: sanitizeNodes(body.nodes) } : {}),
          ...(Array.isArray(body.edges) ? { edges: sanitizeEdges(body.edges) } : {}),
        }),
    updatedAt: Date.now(),
  };
  const stored = loadStoredWorkflowNets(store);
  const idx = stored.findIndex((n) => n.id === id);
  if (idx === -1) {
    stored.unshift(updated);
  } else {
    stored[idx] = updated;
  }
  saveStoredWorkflowNets(store, stored);
  return { ok: true, net: updated };
}

export function deleteWorkflowNet(
  store: ThreePaceStore,
  id: string,
): { ok: boolean; status?: number; error?: string; deletedId?: string } {
  if (BUILTIN_TEMPLATE_IDS.has(id)) {
    return { ok: false, status: 400, error: "Built-in Workflow Net templates cannot be deleted" };
  }
  const stored = loadStoredWorkflowNets(store);
  const next = stored.filter((n) => n.id !== id);
  if (next.length === stored.length) {
    return { ok: false, status: 404, error: `Workflow Net not found: ${id}` };
  }
  saveStoredWorkflowNets(store, next);
  return { ok: true, deletedId: id };
}

export function listWorkflowNetRuns(
  store: ThreePaceStore,
  filter?: { netId?: string; threadId?: string },
): WorkflowNetRun[] {
  let runs = loadWorkflowNetRuns(store);
  if (filter?.netId) runs = runs.filter((r) => r.netId === filter.netId);
  if (filter?.threadId) runs = runs.filter((r) => r.threadId === filter.threadId);
  return runs;
}

export function getWorkflowNetRun(store: ThreePaceStore, runId: string): WorkflowNetRun | null {
  return loadWorkflowNetRuns(store).find((r) => r.id === runId) ?? null;
}

// ── AI One-Sentence Deterministic Generator ───────────────────────────────────

function extractCronFromPrompt(prompt: string): string | null {
  const explicitCron = prompt.match(
    /\b((?:\*|\d+(?:\/\d+)?|\*\/\d+)\s+(?:\*|\d+(?:\/\d+)?|\*\/\d+)\s+(?:\*|\d+)\s+(?:\*|\d+)\s+(?:\*|\d+))\b/,
  );
  if (explicitCron?.[1]) return explicitCron[1].trim();
  const everyMin = prompt.match(/(?:每\s*(\d+)\s*分钟|every\s+(\d+)\s*(?:m|min|mins|minute|minutes))/i);
  if (everyMin) {
    const n = Math.max(1, Math.min(59, Number(everyMin[1] ?? everyMin[2] ?? "15")));
    return `*/${n} * * * *`;
  }
  const everyHour = prompt.match(/(?:每\s*(\d+)\s*小时|every\s+(\d+)\s*(?:h|hr|hrs|hour|hours))/i);
  if (everyHour) {
    const n = Math.max(1, Math.min(23, Number(everyHour[1] ?? everyHour[2] ?? "1")));
    return `0 */${n} * * *`;
  }
  if (/每小时|hourly/i.test(prompt)) return "0 * * * *";
  if (/每天|每日|daily/i.test(prompt)) return "0 9 * * *";
  if (/定时|定期|cron/i.test(prompt)) return "*/15 * * * *";
  return null;
}

function extractEmailFilterFromPrompt(prompt: string): string | null {
  const zhMatch = prompt.match(
    /(?:收到|监听|来自|包含|关于|检测到)\s*([A-Za-z0-9._@-]{2,48})\s*(?:的)?(?:邮件|来信|email|mail)/i,
  );
  if (zhMatch?.[1]) return zhMatch[1].trim();
  const enMatch = prompt.match(
    /(?:email|mail)\s*(?:from|about|containing|matching|:)?\s*([A-Za-z0-9._@-]{2,48})/i,
  );
  if (enMatch?.[1]) return enMatch[1].trim();
  return null;
}

function matchBotsInPrompt(prompt: string, bots: Bot[]): Bot[] {
  const lower = prompt.toLowerCase();
  const hits: Array<{ bot: Bot; index: number }> = [];
  for (const bot of bots) {
    const name = bot.name?.trim();
    if (!name) continue;
    const idx = lower.indexOf(name.toLowerCase());
    if (idx !== -1) {
      hits.push({ bot, index: idx });
    }
  }
  hits.sort((a, b) => a.index - b.index);
  return hits.map((h) => h.bot);
}

export function generateWorkflowNetFromPrompt(
  store: ThreePaceStore,
  input: {
    prompt: string;
    threadId?: string | null;
    projectId?: string | null;
    createdBy?: "user" | "bot";
    initiatorBotId?: string | null;
    persist?: boolean;
  },
): { ok: boolean; status?: number; error?: string; net?: WorkflowNetDefinition } {
  const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
  if (!prompt) {
    return { ok: false, status: 400, error: "Prompt is required to generate a Workflow Net" };
  }

  const snap = store.getSnapshot();
  const localBotsForPrompt = snap.bots.filter((b) => isLocalOwnedBot(b, snap.me?.id));
  const matchedBots = matchBotsInPrompt(prompt, localBotsForPrompt);
  const primaryBot = matchedBots[0] ?? null;

  const isStanding =
    /常驻|如果检测到|收到.{0,24}(?:邮件|email|mail)|每小时|每天|每日|每\s*\d+\s*(?:分钟|小时)|定时|定期|监听|webhook|cron|watch|monitor|every\s+\d+/i.test(
      prompt,
    );
  const kind: WorkflowNetKind = isStanding ? "standing" : "run";

  const nodes: WorkflowNetNode[] = [];
  const edges: WorkflowNetEdge[] = [];

  // 1. Trigger node
  const hasEmail = /邮件|来信|email|mail/i.test(prompt);
  const hasWebhook = /webhook/i.test(prompt);
  const cronExpr = extractCronFromPrompt(prompt);
  const hasScriptFail = /脚本失败|巡检失败|script_fail/i.test(prompt);

  if (hasEmail) {
    const matchFilter = extractEmailFilterFromPrompt(prompt);
    nodes.push({
      id: "n_trigger",
      type: "trigger",
      label: matchFilter ? `邮件监听 (${matchFilter})` : "邮件监听",
      x: 60,
      y: 140,
      config: {
        triggerKind: "email",
        ...(matchFilter ? { matchFilter } : {}),
      },
    });
  } else if (hasWebhook) {
    nodes.push({
      id: "n_trigger",
      type: "trigger",
      label: "Webhook 触发",
      x: 60,
      y: 140,
      config: { triggerKind: "webhook" },
    });
  } else if (cronExpr) {
    nodes.push({
      id: "n_trigger",
      type: "trigger",
      label: `定时触发 (${cronExpr})`,
      x: 60,
      y: 140,
      config: { triggerKind: "cron", schedule: cronExpr },
    });
  } else if (hasScriptFail) {
    nodes.push({
      id: "n_trigger",
      type: "trigger",
      label: "脚本异常触发",
      x: 60,
      y: 140,
      config: { triggerKind: "script_fail" },
    });
  } else {
    nodes.push({
      id: "n_trigger",
      type: "trigger",
      label: "手动启动",
      x: 60,
      y: 140,
      config: { triggerKind: "manual" },
    });
  }

  // 2. Detect script-first watchdog pattern vs standard nodes
  const hasScript = /跑脚本|脚本巡检|执行脚本|shell|健康检查|script/i.test(prompt);
  const hasParallel = /并行|分别|同时交给|两个|多人|分头/i.test(prompt);
  const hasLoop = /循环|反复|持续|多轮|迭代/i.test(prompt);
  const hasGate = /审批|确认|拍板|同意|approve|gate|review/i.test(prompt);
  const hasPostMessage = /发到群|发群|发消息|通知|发送到|发给群|post_message/i.test(prompt);
  const hasAppendDoc = /写文档|写入文档|生成文档|追加文档|append_doc/i.test(prompt);

  let scriptAddedEarly = false;
  if (hasScript && /异常|失败|巡检|监控|watchdog/i.test(prompt)) {
    nodes.push({
      id: `n_script_${nodes.length}`,
      type: "action",
      label: "零 AI 脚本巡检",
      x: 0,
      y: 140,
      config: { actionKind: "script", command: "echo 'ok'" },
    });
    scriptAddedEarly = true;
  }

  // 3. Agent / Parallel / Loop core processing
  const wantsWrite = /修改|修复|写代码|改动|部署|commit|write/i.test(prompt);
  const hasAgentIntent =
    Boolean(primaryBot) ||
    /分析|起草|总结|报告|设计|排查|修复|调研|审查|处理|生成|写代码|执行/i.test(prompt);

  if (hasAgentIntent && !hasParallel && !hasLoop) {
    const actionLabel = /报告/.test(prompt)
      ? "分析并出报告"
      : /起草/.test(prompt)
        ? "分析并起草回复"
        : /修复|排查/.test(prompt)
          ? "排查并修复"
          : /设计/.test(prompt)
            ? "架构与方案设计"
            : "AI 分析处理";
    nodes.push({
      id: `n_agent_${nodes.length}`,
      type: "agent",
      label: primaryBot ? `${primaryBot.name} · ${actionLabel}` : actionLabel,
      x: 0,
      y: 140,
      config: {
        botId: primaryBot?.id ?? null,
        botName: primaryBot?.name ?? null,
        access: wantsWrite ? "write" : "read",
        ...(!wantsWrite ? { readOnly: true, permissionMode: "read_only" } : {}),
        instruction: prompt,
      } as WorkflowNetNode["config"],
    });
  } else if (hasParallel) {
    if (/设计|规划|梳理/i.test(prompt)) {
      nodes.push({
        id: `n_design_${nodes.length}`,
        type: "agent",
        label: primaryBot ? `${primaryBot.name} · 方案设计` : "方案设计",
        x: 0,
        y: 140,
        config: {
          botId: primaryBot?.id ?? null,
          botName: primaryBot?.name ?? null,
          access: "read",
          instruction: prompt,
        },
      });
    }
    const branchBots = matchedBots.length >= 2 ? matchedBots : [matchedBots[0] ?? null, null];
    const branches: WorkflowNetParallelBranch[] = branchBots.map((b, idx) => ({
      id: `b_${idx + 1}`,
      label: b ? `${b.name} · 并行分支 ${idx + 1}` : `并行分支 ${idx + 1}`,
      botId: b?.id ?? null,
      botName: b?.name ?? null,
      access: wantsWrite ? "write" : "read",
      instruction: prompt,
    }));
    nodes.push({
      id: `n_parallel_${nodes.length}`,
      type: "parallel",
      label: "并行派单执行",
      x: 0,
      y: 140,
      config: { branches },
    });
  } else if (hasLoop) {
    const roundsMatch = prompt.match(/(\d+)\s*(?:轮|次|rounds?)/i);
    const maxRounds = roundsMatch ? Math.min(10, Math.max(1, Number(roundsMatch[1]))) : 3;
    nodes.push({
      id: `n_loop_${nodes.length}`,
      type: "loop",
      label: `循环执行 (${maxRounds} 轮)`,
      x: 0,
      y: 140,
      config: {
        botId: primaryBot?.id ?? null,
        botName: primaryBot?.name ?? null,
        maxRounds,
        instruction: prompt,
      },
    });
  } else if (!scriptAddedEarly) {
    nodes.push({
      id: `n_agent_${nodes.length}`,
      type: "agent",
      label: primaryBot ? `${primaryBot.name} · 执行任务` : "AI 执行处理",
      x: 0,
      y: 140,
      config: {
        botId: primaryBot?.id ?? null,
        botName: primaryBot?.name ?? null,
        access: wantsWrite ? "write" : "read",
        ...(!wantsWrite ? { readOnly: true, permissionMode: "read_only" } : {}),
        instruction: prompt,
      } as WorkflowNetNode["config"],
    });
  }

  // 4. Gate node
  if (hasGate) {
    const approverKind = /owner|主人|设备安全|安全权限/i.test(prompt) ? "owner" : "requester";
    nodes.push({
      id: `n_gate_${nodes.length}`,
      type: "gate",
      label: approverKind === "owner" ? "Owner 安全审批" : "派单人审批",
      x: 0,
      y: 140,
      config: {
        approverKind,
        requireApproval: true,
        readOnly: true,
        permissionMode: "read_only",
      } as WorkflowNetNode["config"],
    });
  }

  // 5. Tail action nodes
  if (hasPostMessage) {
    nodes.push({
      id: `n_post_${nodes.length}`,
      type: "action",
      label: "发送到群聊",
      x: 0,
      y: 140,
      config: {
        actionKind: "post_message",
        ...(input.threadId ? { targetThreadId: input.threadId } : {}),
        messageTemplate: "{{summary}}",
      },
    });
  }

  if (hasAppendDoc) {
    nodes.push({
      id: `n_doc_${nodes.length}`,
      type: "action",
      label: "写入工作区文档",
      x: 0,
      y: 140,
      config: {
        actionKind: "append_doc",
        messageTemplate: "## 自动生成报告\n\n{{summary}}",
      },
    });
  }

  if (hasScript && !scriptAddedEarly) {
    nodes.push({
      id: `n_script_${nodes.length}`,
      type: "action",
      label: "执行脚本",
      x: 0,
      y: 140,
      config: { actionKind: "script", command: "echo 'ok'" },
    });
  }

  // Auto-layout horizontal coordinates & connect edges
  for (let i = 0; i < nodes.length; i++) {
    nodes[i]!.x = 60 + i * 240;
    nodes[i]!.y = 140;
    if (i > 0) {
      const prev = nodes[i - 1]!;
      const curr = nodes[i]!;
      const isWatchdogErrorEdge =
        scriptAddedEarly && prev.type === "action" && prev.config.actionKind === "script";
      edges.push({
        id: `e_${i}`,
        from: prev.id,
        to: curr.id,
        ...(isWatchdogErrorEdge ? { condition: "on_error" } : {}),
      });
    }
  }

  const conciseName = prompt.length > 36 ? `${prompt.slice(0, 36).trim()}…` : prompt;
  if (input.persist === false) {
    const now = Date.now();
    const draftNet: WorkflowNetDefinition = {
      id: makeId("wfdraft"),
      name: conciseName,
      description: prompt,
      kind,
      enabled: kind === "run",
      builtIn: false,
      threadId: input.threadId ?? null,
      projectId: input.projectId ?? null,
      nodes: sanitizeNodes(nodes),
      edges: sanitizeEdges(edges),
      createdBy: input.createdBy === "bot" ? "bot" : "user",
      initiatorBotId: input.initiatorBotId ?? null,
      createdAt: now,
      updatedAt: now,
    };
    return { ok: true, net: draftNet };
  }
  return createWorkflowNet(store, {
    name: conciseName,
    description: prompt,
    kind,
    enabled: kind === "run",
    threadId: input.threadId ?? null,
    projectId: input.projectId ?? null,
    nodes,
    edges,
    createdBy: input.createdBy === "bot" ? "bot" : "user",
    initiatorBotId: input.initiatorBotId ?? null,
  });
}

// ── Real DAG Execution Engine (v2: Interpolation, Real Bot Exec & Stop Hook) ──

export interface WorkflowNetAgentExecContext {
  threadId: string;
  botId?: string | null;
  botName?: string | null;
  model?: string | null;
  engine?: string | null;
  reasoningEffort?: "low" | "medium" | "high" | null;
  allowedFiles?: string[];
  role?: string | null;
  access: "read" | "write";
  readOnly: boolean;
  permissionMode: "general" | "read_only";
  workspaceDir?: string;
  taskPrompt?: string;
  prompt: string;
  run: WorkflowNetRun;
  node: WorkflowNetNode;
  branch?: WorkflowNetParallelBranch;
}

export type WorkflowNetAgentExecutor = (
  ctx: WorkflowNetAgentExecContext,
) => Promise<{ output: string; botName?: string }>;

/**
 * Pure helper detecting clear review/audit rejection verdicts while avoiding
 * false positives on negated / zero-count phrases (e.g. `零阻断`, `0 REJECT`, `未退回`, `无阻断`).
 */
export function detectReviewRejection(output: string): { rejected: boolean; reason: string } {
  const text = String(output ?? "").trim();
  if (!text) return { rejected: false, reason: "" };

  const neutralized = text
    .replace(
      /\b(?:0|zero|no|not|without|non[-\s]?)\s*(?:reject(?:ed|ion|s)?|block(?:ed|er|ers|ing)?|stop_unresolved)\b/gi,
      " ",
    )
    .replace(
      /(?:不需要|无需|不用|无须|并非|不是|非|零|无|没有|未|0\s*个?)\s*(?:需要)?(?:阻断|阻塞|退回|打回|返工|不通过|未通过验收)/g,
      " ",
    );

  const rejectionPatterns: RegExp[] = [
    /终审退回/,
    /审核退回/,
    /审阅退回/,
    /未通过验收/,
    /需要返工/,
    /不通过/,
    /\bSTOP_UNRESOLVED\b/i,
    /\bREJECT(?:ED)?\b/i,
    /\bBLOCKED\b/i,
  ];

  for (const re of rejectionPatterns) {
    const match = re.exec(neutralized);
    if (match) {
      const token = match[0];
      const tokenLower = token.toLowerCase();
      const matchingLine = text
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l.toLowerCase().includes(tokenLower));
      return {
        rejected: true,
        reason: (matchingLine || token).slice(0, 240),
      };
    }
  }
  return { rejected: false, reason: "" };
}

function resolveWorkflowWorkspaceDir(
  store: ThreePaceStore,
  threadId: string | null | undefined,
  netProjectId?: string | null,
  explicitCwd?: string,
): string | undefined {
  if (typeof explicitCwd === "string" && explicitCwd.trim()) {
    return explicitCwd.trim();
  }
  const snap = store.getSnapshot();
  const thread = threadId ? snap.threads.find((t) => t.id === threadId) : undefined;
  const group = threadId
    ? snap.groups.find((g) => g.threadId === threadId || (thread?.kind === "group" && g.id === thread.targetId))
    : undefined;
  const projectId = netProjectId ?? thread?.projectId ?? group?.projectId ?? null;
  const project = projectId ? snap.projects.find((p) => p.id === projectId) : undefined;

  const ws = resolveThreadExecutionWorkspace(snap, threadId ?? undefined);
  const homeDir = os.homedir();
  if (ws.cwd && ws.cwd !== homeDir) {
    return ws.cwd;
  }

  const projectMountedPath = (project as (typeof project & { mountedPath?: string | null }) | undefined)?.mountedPath;
  if (typeof projectMountedPath === "string" && projectMountedPath.trim()) {
    return projectMountedPath.trim();
  }

  if (projectId) {
    const configuredMounted = (snap.mountedFolders ?? []).find(
      (f) => f.projectId === projectId && typeof f.rootPath === "string" && f.rootPath.trim().length > 0,
    );
    if (configuredMounted?.rootPath?.trim()) {
      return configuredMounted.rootPath.trim();
    }
  }

  const rawGroupWorkingDir = (group as (typeof group & { workingDir?: string | null }) | undefined)?.workingDir;
  if (typeof rawGroupWorkingDir === "string" && rawGroupWorkingDir.trim()) {
    return rawGroupWorkingDir.trim();
  }

  return ws.cwd || undefined;
}

function resolveWorkflowTaskPrompt(
  store: ThreePaceStore,
  net: WorkflowNetDefinition,
  run: WorkflowNetRun,
  triggerInput?: string,
): string {
  const fromArg = typeof triggerInput === "string" ? triggerInput.trim() : "";
  if (fromArg) return fromArg;
  const persisted = typeof run.outputs?.["__taskPrompt"] === "string" ? run.outputs["__taskPrompt"].trim() : "";
  if (persisted) return persisted;
  const snap = store.getSnapshot();
  if (run.threadId) {
    const msgs = snap.messagesByThread[run.threadId] ?? [];
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      const m = msgs[i]!;
      if (m.role === "user" && typeof m.text === "string" && m.text.trim()) {
        return m.text.trim();
      }
    }
  }
  if (typeof net.description === "string" && net.description.trim()) {
    return net.description.trim();
  }
  return net.name?.trim() || "执行当前工作流任务";
}

function resolveWorkflowNodeExecutionAccess(
  node: WorkflowNetNode,
  branch?: WorkflowNetParallelBranch,
): { access: "read" | "write"; readOnly: boolean; permissionMode: "general" | "read_only" } {
  if (branch) {
    const brExtra = branch as unknown as Record<string, unknown>;
    const brWorkMode = typeof brExtra.workMode === "string" ? brExtra.workMode.trim().toLowerCase() : "";
    if (branch.access === "write" || brWorkMode === "tdd" || brWorkMode === "direct") {
      return { access: "write", readOnly: false, permissionMode: "general" };
    }
    if (
      branch.access === "read" ||
      brWorkMode === "readonly" ||
      node.config.branchExecuteMode === "readonly" ||
      node.config.blindMode === true ||
      node.config.dispatchCategory === "blind"
    ) {
      return { access: "read", readOnly: true, permissionMode: "read_only" };
    }
    return { access: "write", readOnly: false, permissionMode: "general" };
  }

  const extra = node.config as Record<string, unknown>;
  const workMode = typeof extra.workMode === "string" ? extra.workMode.trim().toLowerCase() : "";
  if (
    node.config.access === "write" ||
    node.config.blockKind === "execute" ||
    node.config.executeMode === "direct" ||
    node.config.executeMode === "tdd" ||
    node.config.tddMode === true ||
    workMode === "tdd" ||
    workMode === "direct"
  ) {
    return { access: "write", readOnly: false, permissionMode: "general" };
  }
  if (
    node.config.access === "read" ||
    node.config.executeMode === "readonly" ||
    workMode === "readonly" ||
    node.config.blockKind === "interview" ||
    node.config.blockKind === "design" ||
    node.config.blockKind === "converge"
  ) {
    return { access: "read", readOnly: true, permissionMode: "read_only" };
  }
  // Default execution/agent/implement/fix/code/refactor/verify/loop nodes to writable general mode
  // unless explicitly marked read-only.
  return { access: "write", readOnly: false, permissionMode: "general" };
}

function isReviewOrAuditNode(node: WorkflowNetNode): boolean {
  if (node.type !== "agent") return false;
  if (node.config.blockKind === "converge" || node.config.independentReview === true) return true;
  const extra = node.config as Record<string, unknown>;
  const roleStr = typeof extra.role === "string" ? extra.role : "";
  const haystack = `${node.id} ${node.label} ${roleStr}`;
  return /(?:终审|审核|审阅|审查|验收|复核|审计|review|audit)/i.test(haystack);
}

function findPrecedingImplementationNode(
  net: WorkflowNetDefinition,
  run: WorkflowNetRun,
  reviewNodeId: string,
): WorkflowNetNode | null {
  const nodeMap = new Map(net.nodes.map((n) => [n.id, n]));
  const visited = new Set<string>([reviewNodeId]);
  const bfsQueue: string[] = [reviewNodeId];
  const candidates: WorkflowNetNode[] = [];

  while (bfsQueue.length > 0) {
    const cur = bfsQueue.shift()!;
    for (const edge of net.edges) {
      if (edge.to !== cur || edge.condition === "on_error") continue;
      if (visited.has(edge.from)) continue;
      visited.add(edge.from);
      const pred = nodeMap.get(edge.from);
      if (pred) {
        if (
          (pred.type === "agent" || pred.type === "parallel" || pred.type === "loop") &&
          run.nodeStates[pred.id]?.status === "done"
        ) {
          candidates.push(pred);
        }
        bfsQueue.push(pred.id);
      }
    }
  }

  // Fallback to preceding nodes in definition order if edges weren't traversed
  if (candidates.length === 0) {
    const reviewIdx = net.nodes.findIndex((n) => n.id === reviewNodeId);
    for (let i = reviewIdx - 1; i >= 0; i -= 1) {
      const pred = net.nodes[i]!;
      if (
        (pred.type === "agent" || pred.type === "parallel" || pred.type === "loop") &&
        run.nodeStates[pred.id]?.status === "done"
      ) {
        candidates.push(pred);
      }
    }
  }

  const preferred = candidates.find(
    (n) =>
      n.type === "parallel" ||
      n.type === "loop" ||
      (n.type === "agent" && !isReviewOrAuditNode(n) && resolveWorkflowNodeExecutionAccess(n).access === "write"),
  );
  if (preferred) return preferred;

  return (
    candidates.find(
      (n) =>
        !isReviewOrAuditNode(n) &&
        n.config.blockKind !== "design" &&
        n.config.blockKind !== "interview",
    ) ?? null
  );
}

function collectLabeledUpstreamOutputs(
  net: WorkflowNetDefinition,
  run: WorkflowNetRun,
  currentNodeId: string,
  scopedLaneBranchId?: string,
): string {
  const sections: string[] = [];
  for (const n of net.nodes) {
    if (n.type === "trigger" || n.id === currentNodeId) continue;
    const st = run.nodeStates[n.id];
    if (!st || st.status !== "done") continue;
    if (
      scopedLaneBranchId &&
      n.type === "parallel" &&
      Array.isArray(n.config.branches) &&
      n.config.branches.some((b) => b.id === scopedLaneBranchId)
    ) {
      const laneOut = (run.outputs?.[`__branchOut:${n.id}:${scopedLaneBranchId}`] ?? "").trim();
      if (laneOut) {
        sections.push(`### ${n.label} (${n.id})\n${laneOut}`);
      }
      continue;
    }
    const out = (st.output ?? run.outputs?.[n.id] ?? "").trim();
    if (!out) continue;
    sections.push(`### ${n.label} (${n.id})\n${out}`);
  }
  return sections.join("\n\n");
}

function buildWorkflowNodePrompt(params: {
  net: WorkflowNetDefinition;
  run: WorkflowNetRun;
  node: WorkflowNetNode;
  interpolatedInstruction: string;
  workspaceDir?: string;
  taskPrompt?: string;
  modeHints?: string[];
  reworkFeedback?: string;
  reworkRound?: number;
  scopedLaneBranchId?: string;
  allowedFiles?: string[];
}): string {
  const parts: string[] = [];

  if (params.workspaceDir) {
    parts.push(
      `[目标项目工作目录 / Workspace]\n工作目录：${params.workspaceDir}\n请严格在此目标项目目录内执行读写与命令，切勿询问"要对哪个项目运行"。`,
    );
  }

  const cleanTaskPrompt = (params.taskPrompt ?? "").trim();
  if (cleanTaskPrompt) {
    parts.push(`[原始用户任务 / Original Task]\n${cleanTaskPrompt}`);
  }

  const upstreamBlock = collectLabeledUpstreamOutputs(
    params.net,
    params.run,
    params.node.id,
    params.scopedLaneBranchId,
  );
  if (upstreamBlock) {
    parts.push(`[上游节点产出 / Upstream Outputs]\n${upstreamBlock}`);
  }

  if (params.reworkFeedback?.trim()) {
    const roundLabel = params.reworkRound
      ? `第 ${params.reworkRound}/${MAX_WORKFLOW_REWORK_ROUNDS} 轮`
      : "返工轮";
    parts.push(
      `[审阅退回返工指令 / Review Rejection Rework · ${roundLabel}]\n上游审阅节点已退回上一轮实现，请逐条修复以下所有问题并重新验证后再交付：\n${params.reworkFeedback.trim()}`,
    );
  }

  if (params.modeHints && params.modeHints.length > 0) {
    parts.push(params.modeHints.join("\n"));
  }

  if (params.allowedFiles && params.allowedFiles.length > 0) {
    parts.push(
      `[允许修改的文件范围 / Allowed Files Scope]\n严格限制：仅允许修改以下文件或路径范围，禁止修改范围外的任何文件：\n${params.allowedFiles.map((f) => `- ${f}`).join("\n")}`,
    );
  }

  const effectiveInstruction =
    params.interpolatedInstruction.trim() || cleanTaskPrompt || params.node.label || "执行当前节点任务";
  parts.push(`[当前节点指令 / Node Instruction]\n${effectiveInstruction}`);

  return parts.join("\n\n");
}

/**
 * Structured template variable interpolation supporting:
 * - `{{nodeId.output}}` -> outputs[nodeId]
 * - `{{prev.output}}`   -> prevOutput ?? summary
 * - `{{summary}}`       -> summary ?? prevOutput
 */
export function interpolateWorkflowTemplate(
  template: string,
  outputs: Record<string, string>,
  prevOutput?: string,
  summary?: string,
): string {
  const raw = String(template ?? "");
  if (!raw.includes("{{")) return raw;
  const effectivePrev = prevOutput ?? summary ?? "";
  const effectiveSummary = summary ?? prevOutput ?? "";
  return raw.replace(/\{\{\s*([a-zA-Z0-9_-]+(?:\.output)?)\s*\}\}/g, (match, key: string) => {
    if (key === "prev.output") return effectivePrev;
    if (key === "summary") return effectiveSummary;
    if (key.endsWith(".output")) {
      const nodeId = key.slice(0, -".output".length);
      return nodeId in outputs ? (outputs[nodeId] ?? "") : "";
    }
    return match;
  });
}

function assertSafeShellCommand(cmd: string): void {
  const trimmed = String(cmd ?? "").trim();
  if (!trimmed) return;
  if (/\/applications\/3pace\.app/i.test(trimmed)) {
    assertNotProtectedAppBundle("/Applications/3pace.app");
  }
  const pathTokens = trimmed.match(/(?:\/[^\s"'`|;&<>()]+)+/g) ?? [];
  for (const token of pathTokens) {
    assertNotProtectedAppBundle(token);
  }
}

async function execShellCommandBounded(
  cmd: string,
  timeoutMs: number,
  opts?: { cwd?: string; env?: Record<string, string> },
): Promise<{ exitCode: number; output: string }> {
  assertSafeShellCommand(cmd);
  return await new Promise((resolve) => {
    execFile(
      "/bin/sh",
      ["-lc", cmd],
      {
        timeout: timeoutMs,
        maxBuffer: 512 * 1024,
        ...(opts?.cwd ? { cwd: opts.cwd } : {}),
        env: { ...process.env, ...(opts?.env ?? {}) },
      },
      (err, stdout, stderr) => {
        const out = `${stdout ?? ""}${stdout && stderr ? "\n" : ""}${stderr ?? ""}`.trim();
        if (!err) {
          resolve({ exitCode: 0, output: out.slice(0, 1200) });
          return;
        }
        const rawCode = (err as { code?: number | string }).code;
        const exitCode = typeof rawCode === "number" ? rawCode : 1;
        resolve({
          exitCode,
          output: (out || err.message || "command failed").slice(0, 1200),
        });
      },
    );
  });
}

function isRemotePeerBot(bot: Bot | null | undefined, meId?: string): boolean {
  if (!bot) return false;
  if (bot.isRemoteFriendBot === true) return true;
  if ((bot as { isRemote?: boolean }).isRemote === true) return true;
  const ownerId = typeof bot.ownerId === "string" ? bot.ownerId.trim() : "";
  if (!ownerId) return false;
  if (ownerId === "me") return false;
  if (meId && ownerId === meId) return false;
  return true;
}

function isLocalOwnedBot(bot: Bot | null | undefined, meId?: string): bot is Bot {
  return Boolean(bot && !isRemotePeerBot(bot, meId));
}

function safeLocalFallbackRef(
  store: ThreePaceStore,
  bot: Bot | null,
  rawBotId?: string | null,
  rawBotName?: string | null,
): { botId: string | null; botName: string | null } {
  if (bot) return { botId: bot.id, botName: bot.name };
  const snap = store.getSnapshot();
  const meId = snap.me?.id;
  if (rawBotId) {
    const matchedById = snap.bots.find((b) => b.id === rawBotId);
    if (matchedById && isRemotePeerBot(matchedById, meId)) {
      return { botId: null, botName: null };
    }
  }
  if (rawBotName) {
    const lower = rawBotName.trim().toLowerCase();
    const matchedByName = snap.bots.find((b) => b.name.toLowerCase() === lower);
    if (matchedByName && isRemotePeerBot(matchedByName, meId)) {
      return { botId: null, botName: null };
    }
  }
  return { botId: rawBotId ?? null, botName: rawBotName ?? null };
}

function isRemoteDispatchPlaceholderOutput(output: string | null | undefined): boolean {
  if (!output) return false;
  const trimmed = output.trim();
  return /^已派单给\s*@.+等待对方接单执行/.test(trimmed) || /^已派单给\s*@/.test(trimmed);
}

function resolveTargetBot(
  store: ThreePaceStore,
  threadId: string,
  botId?: string | null,
  botName?: string | null,
  fallbackBotIds?: Array<string | null | undefined>,
): Bot | null {
  const snap = store.getSnapshot();
  const meId = snap.me?.id;
  const localBots = snap.bots.filter((b) => isLocalOwnedBot(b, meId));
  if (botId) {
    const byId = localBots.find((b) => b.id === botId);
    if (byId) return byId;
  }
  if (botName) {
    const lower = botName.trim().toLowerCase();
    const byName = localBots.find((b) => b.name.toLowerCase() === lower);
    if (byName) return byName;
  }
  if (fallbackBotIds?.length) {
    for (const fbId of fallbackBotIds) {
      if (!fbId) continue;
      const byFallback = localBots.find((b) => b.id === fbId);
      if (byFallback) return byFallback;
    }
  }
  const group = snap.groups.find((g) => g.threadId === threadId);
  const defResp = group?.defaultResponder;
  if (defResp?.kind === "bot" && defResp.botId) {
    const defBot = localBots.find((b) => b.id === defResp.botId);
    if (defBot) return defBot;
  }
  if (group?.memberBotIds?.length) {
    const gBot = localBots.find((b) => group.memberBotIds.includes(b.id));
    if (gBot) return gBot;
  }
  return localBots[0] ?? null;
}

function resolveActionCardStatusInStore(
  store: ThreePaceStore,
  cardId: string,
  status: "approved_once" | "denied",
): void {
  store.mutate("workflow_net_gate_resolved", (draft) => {
    for (const msgs of Object.values(draft.messagesByThread)) {
      for (const m of msgs) {
        if (m.actionCard?.id === cardId) {
          m.actionCard.status = status;
          m.actionCard.resolvedAt = Date.now();
        }
      }
    }
    draft.needsYou = draft.needsYou.filter((ny) => ny.actionCardId !== cardId);
  });
}

interface DagExecContext {
  dryRun: boolean;
  triggerInput?: string;
  taskPrompt?: string;
  workspaceDir?: string;
  stepCount: number;
  prevOutput?: string;
  cwd?: string;
  executeAgentNode?: WorkflowNetAgentExecutor;
  lastCheckFailed?: boolean;
}

const EFFORT_LABELS: Record<string, string> = {
  low: "低强度",
  medium: "中强度",
  high: "高强度",
};

const EXECUTE_MODE_LABELS: Record<string, string> = {
  direct: "直出编辑",
  tdd: "TDD 测试先行",
  readonly: "只读调研",
};

const TEST_METHOD_LABELS: Record<string, string> = {
  unit_build: "单测与构建",
  browser_check: "浏览器真机自检",
  script: "自定义脚本",
};

const DISPATCH_CATEGORY_LABELS: Record<string, string> = {
  blind: "多路盲选",
  parallel: "并行拆单",
  pool: "自领任务池",
};

const CONVERGE_MODE_LABELS: Record<string, string> = {
  blind_judge: "盲审选优",
  merge: "多路合并",
  present_all: "分别展示交付",
};

export function synthesizeLegoBlockInstruction(node: WorkflowNetNode): string {
  const cfg = node.config;
  const blockKind = cfg.blockKind;
  if (!blockKind) return node.label;

  const effortTag = cfg.effort ? `（${EFFORT_LABELS[cfg.effort] ?? cfg.effort}）` : "";

  if (blockKind === "interview") {
    return `【需求采访对齐${effortTag}】针对当前目标梳理关键未知点，提出不超过 5 个关键决策问题并附推荐默认值，收敛清晰需求清单。`;
  }
  if (blockKind === "design") {
    return `【方案设计${effortTag}】只读调研代码与上下文，输出清晰架构设计、模块边界、数据契约与实施清单，不直接修改文件。`;
  }
  if (blockKind === "execute") {
    const modeLabel = EXECUTE_MODE_LABELS[cfg.executeMode ?? "direct"] ?? "直出编辑";
    const modeDetail =
      cfg.executeMode === "tdd"
        ? "严格遵循 Red-Green-Refactor：先写失败断言再最小实现转绿并重构"
        : cfg.executeMode === "readonly"
          ? "仅执行只读调研、分析与结论汇总，不修改任何文件"
          : "直接编辑代码并落实改动";
    return `【执行落地 · ${modeLabel}${effortTag}】${modeDetail}，聚焦节点「${node.label}」目标：\n{{prev.output}}`;
  }
  if (blockKind === "test") {
    const methodLabel = TEST_METHOD_LABELS[cfg.testMethod ?? "unit_build"] ?? "单测与构建";
    const methodDetail =
      cfg.testMethod === "browser_check"
        ? "在浏览器中进行真机交互自检、核对页面渲染与控制台报错"
        : cfg.testMethod === "script"
          ? `运行自定义验证脚本${cfg.verifyCommand ? `（${cfg.verifyCommand}）` : ""}并核验退出码`
          : "运行单元测试、类型检查与构建验证，汇总通过/失败结果";
    return `【验收测试 · ${methodLabel}${effortTag}】${methodDetail}，输出明确验收结论（通过/失败及原因）。`;
  }
  if (blockKind === "dispatch") {
    const catLabel = DISPATCH_CATEGORY_LABELS[cfg.dispatchCategory ?? "parallel"] ?? "并行拆单";
    const extras: string[] = [];
    if (cfg.branchDesignFirst) extras.push("每路先只读设计方案");
    if (cfg.branchExecuteMode) extras.push(`执行方式=${EXECUTE_MODE_LABELS[cfg.branchExecuteMode] ?? cfg.branchExecuteMode}`);
    if (cfg.branchTestAfter) extras.push("完成后自测验证");
    const extraText = extras.length > 0 ? `；分支要求：${extras.join("、")}` : "";
    return `【分叉派单 · ${catLabel}${effortTag}】按要求并发推进当前分支任务${extraText}：\n{{prev.output}}`;
  }
  if (blockKind === "converge") {
    const convLabel = CONVERGE_MODE_LABELS[cfg.convergeMode ?? "merge"] ?? "多路合并";
    const reviewNote = cfg.independentReview
      ? `；启用独立验收审查${cfg.reviewerBotName ? `（审查员：${cfg.reviewerBotName}）` : ""}`
      : "";
    return `【汇聚收口 · ${convLabel}${effortTag}】对前序分支结果进行${convLabel}${reviewNote}，输出最终结论与建议：\n{{prev.output}}`;
  }
  if (blockKind === "return") {
    const maxCnt = Math.max(1, Math.min(5, Math.floor(Number(cfg.returnMaxCount) || 2)));
    const condLabel = cfg.returnCondition === "always" ? "总是打回" : "失败时打回";
    return `【打回重做】条件=${condLabel}，最多重试 ${maxCnt} 次。`;
  }
  if (blockKind === "archive") {
    return `【归档沉淀${effortTag}】整理最终产出摘要并归档记录：\n{{prev.output}}`;
  }
  return node.label;
}

function createGateFallbackBot(run: WorkflowNetRun, bot: Bot | null): Bot {
  return (
    bot ??
    ({
      id: "bot_workflow",
      name: "Workflow Net",
      role: "Workflow Engine",
      avatar: "⚡",
      engine: "claude",
      model: "sonnet",
      status: "online",
      dmThreadId: run.threadId,
      permissions: {
        allowShell: false,
        allowBrowser: false,
        allowFileWrite: false,
        allowOsControl: false,
      },
    } as unknown as Bot)
  );
}

function hasOutgoingReturnNode(net: WorkflowNetDefinition, nodeId: string): boolean {
  const nodeMap = new Map(net.nodes.map((n) => [n.id, n]));
  return net.edges.some((e) => e.from === nodeId && nodeMap.get(e.to)?.config.blockKind === "return");
}

function collectReachableNodesFrom(net: WorkflowNetDefinition, startId: string): Set<string> {
  const visited = new Set<string>();
  const stack = [startId];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (visited.has(cur)) continue;
    visited.add(cur);
    for (const edge of net.edges) {
      if (edge.from === cur && !visited.has(edge.to)) {
        stack.push(edge.to);
      }
    }
  }
  return visited;
}

function detectFailureSignal(run: WorkflowNetRun, ctx: DagExecContext): boolean {
  if (ctx.lastCheckFailed) return true;
  if (Object.values(run.nodeStates).some((st) => st.status === "failed")) return true;
  const text = (ctx.prevOutput ?? "").trim();
  if (!text) return false;
  if (/exit=[1-9]\d*/i.test(text)) return true;
  if (/(?:验证失败|测试失败|未通过|不通过|\bFAIL(?:ED)?\b|\bREJECT(?:ED)?\b)/i.test(text) && !/(?:全部通过|exit=0)/i.test(text)) {
    return true;
  }
  return false;
}

async function runStopVerificationHook(params: {
  verifyCmd: string;
  maxVerifyRetries: number;
  initialOutput: string;
  run: WorkflowNetRun;
  node: WorkflowNetNode;
  botId?: string | null;
  botName?: string | null;
  model?: string | null;
  engine?: string | null;
  reasoningEffort?: "low" | "medium" | "high" | null;
  allowedFiles?: string[];
  access: "read" | "write";
  cwd?: string;
  executeAgentNode?: WorkflowNetAgentExecutor;
}): Promise<{ ok: true; output: string } | { ok: false; output: string; error: string }> {
  const {
    verifyCmd,
    maxVerifyRetries,
    run,
    node,
    botId,
    botName,
    model,
    engine,
    reasoningEffort,
    allowedFiles,
    access,
    cwd,
    executeAgentNode,
  } = params;
  let currentOutput = params.initialOutput;

  let res = await execShellCommandBounded(verifyCmd, 15_000, {
    cwd,
    env: {
      THREE_PACE_PREV_OUTPUT: currentOutput.slice(0, 8000),
      THREE_PACE_WORKFLOW_SUMMARY: (run.contextSummary ?? "").slice(0, 8000),
    },
  });
  if (res.exitCode === 0) {
    return { ok: true, output: currentOutput };
  }

  for (let attempt = 1; attempt <= maxVerifyRetries; attempt++) {
    if (executeAgentNode) {
      const fixPrompt = [
        `[Stop Verification Hook Failed · Attempt ${attempt}/${maxVerifyRetries}]`,
        `节点「${node.label}」执行后的验收命令失败：\`${verifyCmd}\` (exitCode=${res.exitCode})`,
        "",
        "[验证失败输出 stdout/stderr]",
        res.output || "(无输出)",
        "",
        "[上一轮产出]",
        currentOutput,
        ...(allowedFiles && allowedFiles.length > 0
          ? [
              "",
              "[允许修改的文件范围 / Allowed Files Scope]",
              ...allowedFiles.map((f) => `- ${f}`),
            ]
          : []),
        "",
        "请根据上述失败输出修复问题，使验收命令退出码为 0。",
      ].join("\n");
      const fixRes = await executeAgentNode({
        threadId: run.threadId,
        botId,
        botName,
        ...(model ? { model } : {}),
        ...(engine ? { engine } : {}),
        ...(reasoningEffort ? { reasoningEffort } : {}),
        ...(allowedFiles && allowedFiles.length > 0 ? { allowedFiles } : {}),
        access,
        readOnly: access === "read",
        permissionMode: access === "read" ? "read_only" : "general",
        workspaceDir: cwd,
        taskPrompt: run.outputs?.["__taskPrompt"],
        prompt: fixPrompt,
        run,
        node,
      });
      currentOutput = fixRes.output;
    }
    res = await execShellCommandBounded(verifyCmd, 15_000, {
      cwd,
      env: {
        THREE_PACE_PREV_OUTPUT: currentOutput.slice(0, 8000),
        THREE_PACE_WORKFLOW_SUMMARY: (run.contextSummary ?? "").slice(0, 8000),
      },
    });
    if (res.exitCode === 0) {
      return { ok: true, output: currentOutput };
    }
  }

  return {
    ok: false,
    output: currentOutput,
    error: `Stop verification failed after ${maxVerifyRetries} retries (exit=${res.exitCode}): ${res.output || verifyCmd}`,
  };
}

async function executeDagFromQueue(
  store: ThreePaceStore,
  net: WorkflowNetDefinition,
  run: WorkflowNetRun,
  initialQueue: string[],
  ctx: DagExecContext,
): Promise<WorkflowNetRun> {
  ACTIVE_WORKFLOW_NET_RUN_IDS.add(run.id);
  try {
    return await executeDagFromQueueInner(store, net, run, initialQueue, ctx);
  } finally {
    ACTIVE_WORKFLOW_NET_RUN_IDS.delete(run.id);
  }
}

async function executeDagFromQueueInner(
  store: ThreePaceStore,
  net: WorkflowNetDefinition,
  run: WorkflowNetRun,
  initialQueue: string[],
  ctx: DagExecContext,
): Promise<WorkflowNetRun> {
  const nodeMap = new Map(net.nodes.map((n) => [n.id, n]));
  const queue = [...initialQueue];
  run.outputs = run.outputs ?? {};
  const workspaceDir = resolveWorkflowWorkspaceDir(store, run.threadId, net.projectId, ctx.workspaceDir ?? ctx.cwd);
  if (workspaceDir) {
    ctx.workspaceDir = workspaceDir;
    ctx.cwd = ctx.cwd || workspaceDir;
    run.outputs["__workspaceDir"] = workspaceDir;
  }
  const taskPrompt = resolveWorkflowTaskPrompt(store, net, run, ctx.taskPrompt ?? ctx.triggerInput);
  if (taskPrompt) {
    ctx.taskPrompt = taskPrompt;
    run.outputs["__taskPrompt"] = taskPrompt;
  }

  while (queue.length > 0) {
    if (ctx.stepCount >= MAX_WORKFLOW_NET_STEPS) {
      run.status = "failed";
      run.currentNodeId = null;
      run.finishedAt = Date.now();
      run.contextSummary = `Workflow Net exceeded MAX_STEPS (${MAX_WORKFLOW_NET_STEPS}) guard`;
      upsertWorkflowNetRun(store, run, net);
      return run;
    }

    const nodeId = queue.shift()!;
    const node = nodeMap.get(nodeId);
    if (!node) continue;

    ctx.stepCount += 1;
    const startedAt = Date.now();
    run.currentNodeId = node.id;
    run.nodeStates[node.id] = { status: "running", startedAt };
    upsertWorkflowNetRun(store, run, net);

    let scriptExitCode: number | null = null;

    try {
      if (node.config.blockKind === "return") {
        const targetId = node.config.returnTargetNodeId?.trim() || null;
        const maxCount = Math.max(1, Math.min(5, Math.floor(Number(node.config.returnMaxCount) || 2)));
        const condition = node.config.returnCondition === "always" ? "always" : "on_fail";
        const countKey = `__return_count:${node.id}`;
        const prevCount = Number(run.outputs[countKey] ?? "0") || 0;
        const shouldReturn = condition === "always" ? true : detectFailureSignal(run, ctx);

        if (shouldReturn && targetId && nodeMap.has(targetId) && prevCount < maxCount) {
          const nextCount = prevCount + 1;
          run.outputs[countKey] = String(nextCount);
          const targetNode = nodeMap.get(targetId)!;
          const resetIds = collectReachableNodesFrom(net, targetId);
          resetIds.add(node.id);
          for (const rid of resetIds) {
            run.nodeStates[rid] = { status: "pending" };
            delete run.outputs[`__approved:${rid}`];
          }
          ctx.lastCheckFailed = false;
          run.contextSummary = `打回重做 (${nextCount}/${maxCount}) → ${targetNode.label}`;
          for (let qi = queue.length - 1; qi >= 0; qi -= 1) {
            if (resetIds.has(queue[qi]!)) queue.splice(qi, 1);
          }
          queue.push(targetId);
          upsertWorkflowNetRun(store, run, net);
          continue;
        }

        const output =
          shouldReturn && prevCount >= maxCount
            ? `已达最大打回次数 (${prevCount}/${maxCount})，停止重试`
            : "验收满足条件，无需打回";
        run.outputs[node.id] = output;
        ctx.prevOutput = output;
        run.nodeStates[node.id] = {
          status: "done",
          output,
          startedAt,
          finishedAt: Date.now(),
        };
        run.contextSummary = output;
      } else if (node.type === "trigger") {
        const triggerKind = node.config.triggerKind ?? "manual";
        const output = ctx.triggerInput
          ? `Triggered (${triggerKind}): ${ctx.triggerInput}`
          : `Triggered (${triggerKind}) at ${new Date(startedAt).toISOString()}`;
        run.outputs[node.id] = output;
        ctx.prevOutput = output;
        run.nodeStates[node.id] = {
          status: "done",
          output,
          startedAt,
          finishedAt: Date.now(),
        };
        if (!run.contextSummary) run.contextSummary = output;
      } else if (node.type === "agent") {
        const useReviewer = node.config.blockKind === "converge" && node.config.independentReview === true;
        const resolvedBotId = useReviewer ? (node.config.reviewerBotId ?? node.config.botId) : node.config.botId;
        const resolvedBotName = useReviewer ? (node.config.reviewerBotName ?? node.config.botName) : node.config.botName;
        const bot = resolveTargetBot(store, run.threadId, resolvedBotId, resolvedBotName, [
          run.initiatorBotId,
          net.initiatorBotId,
        ]);
        const execAccess = resolveWorkflowNodeExecutionAccess(node);
        const access = execAccess.access;
        const rawInstruction = node.config.instruction?.trim() || synthesizeLegoBlockInstruction(node);
        const interpolated = interpolateWorkflowTemplate(
          rawInstruction,
          run.outputs,
          ctx.prevOutput,
          run.contextSummary,
        );
        const nodeConfigExtra = node.config as Record<string, unknown>;
        const nodeModel = typeof nodeConfigExtra.model === "string" && nodeConfigExtra.model.trim() ? nodeConfigExtra.model.trim() : null;
        const nodeEngine = typeof nodeConfigExtra.engine === "string" && nodeConfigExtra.engine.trim() ? nodeConfigExtra.engine.trim() : null;
        const rawNodeEffort = typeof nodeConfigExtra.reasoningEffort === "string" ? nodeConfigExtra.reasoningEffort.trim().toLowerCase() : "";
        const nodeReasoningEffort: "low" | "medium" | "high" | null =
          rawNodeEffort === "low" || rawNodeEffort === "medium" || rawNodeEffort === "high" ? rawNodeEffort : null;
        const nodeAllowedFiles = Array.isArray(nodeConfigExtra.allowedFiles)
          ? nodeConfigExtra.allowedFiles.filter((f): f is string => typeof f === "string" && f.trim().length > 0)
          : undefined;
        const nodeRole = typeof nodeConfigExtra.role === "string" && nodeConfigExtra.role.trim() ? nodeConfigExtra.role.trim() : null;
        const modeHints: string[] = [];
        if (nodeRole) {
          modeHints.push(`[角色] ${nodeRole}`);
        }
        if (node.config.effort) {
          modeHints.push(`[投入强度] ${EFFORT_LABELS[node.config.effort] ?? node.config.effort}`);
        }
        if (node.config.tddMode || node.config.executeMode === "tdd") {
          modeHints.push("[TDD 模式] 严格遵循 Red-Green-Refactor：先写失败断言再最小实现转绿并重构。");
        }
        if (node.config.interviewFirst || node.config.blockKind === "interview") {
          modeHints.push("[先采访对齐] 列出关键决策问题与推荐默认值，确认需求清单后再落地。");
        }
        if (node.config.blockKind === "converge" && node.config.convergeMode) {
          modeHints.push(`[汇聚模式] ${CONVERGE_MODE_LABELS[node.config.convergeMode] ?? node.config.convergeMode}`);
        }
        const reworkFeedback = run.outputs[`__rework_feedback:${node.id}`];
        const reworkRoundNum = Number(run.outputs[`__rework_round_for:${node.id}`] ?? "0") || undefined;
        const finalPrompt = buildWorkflowNodePrompt({
          net,
          run,
          node,
          interpolatedInstruction: interpolated,
          workspaceDir: ctx.workspaceDir,
          taskPrompt: ctx.taskPrompt,
          modeHints,
          reworkFeedback,
          reworkRound: reworkRoundNum,
          allowedFiles: nodeAllowedFiles,
        });
        delete run.outputs[`__rework_feedback:${node.id}`];
        delete run.outputs[`__rework_round_for:${node.id}`];

        const agentBotRef = safeLocalFallbackRef(store, bot, resolvedBotId, resolvedBotName);
        let output: string;
        if (ctx.executeAgentNode) {
          const execRes = await ctx.executeAgentNode({
            threadId: run.threadId,
            botId: agentBotRef.botId,
            botName: agentBotRef.botName,
            model: nodeModel,
            engine: nodeEngine,
            reasoningEffort: nodeReasoningEffort,
            ...(nodeAllowedFiles && nodeAllowedFiles.length > 0 ? { allowedFiles: nodeAllowedFiles } : {}),
            role: nodeRole,
            access,
            readOnly: execAccess.readOnly,
            permissionMode: execAccess.permissionMode,
            workspaceDir: ctx.workspaceDir,
            taskPrompt: ctx.taskPrompt,
            prompt: finalPrompt,
            run,
            node,
          });
          output = execRes.output;
          if (isRemoteDispatchPlaceholderOutput(output)) {
            const errMsg = `节点「${node.label}」返回了远程派单占位文本，不能作为完成产出：${output.trim().slice(0, 120)}`;
            run.outputs[node.id] = errMsg;
            ctx.prevOutput = errMsg;
            run.nodeStates[node.id] = {
              status: "failed",
              output: errMsg,
              error: errMsg,
              startedAt,
              finishedAt: Date.now(),
            };
            run.status = "failed";
            run.currentNodeId = null;
            run.finishedAt = Date.now();
            run.contextSummary = errMsg;
            upsertWorkflowNetRun(store, run, net);
            return run;
          }
          if (execRes.botName) run.outputs[`__botName:${node.id}`] = execRes.botName;
          if (agentBotRef.botId) run.outputs[`__botId:${node.id}`] = agentBotRef.botId;
        } else {
          const botLabel = bot?.name ?? agentBotRef.botName ?? "AI";
          run.outputs[`__botName:${node.id}`] = botLabel;
          if (agentBotRef.botId) run.outputs[`__botId:${node.id}`] = agentBotRef.botId;
          output = `[${botLabel} · ${access}] 完成「${node.label}」：${interpolated.slice(0, 200)}`;
        }

        const verifyCmd = typeof node.config.verifyCommand === "string" ? node.config.verifyCommand.trim() : "";
        if (verifyCmd) {
          const maxRetries =
            typeof node.config.maxVerifyRetries === "number" && Number.isFinite(node.config.maxVerifyRetries)
              ? Math.max(0, Math.min(10, Math.floor(node.config.maxVerifyRetries)))
              : 2;
          const verified = await runStopVerificationHook({
            verifyCmd,
            maxVerifyRetries: maxRetries,
            initialOutput: output,
            run,
            node,
            botId: agentBotRef.botId,
            botName: agentBotRef.botName,
            model: nodeModel,
            engine: nodeEngine,
            reasoningEffort: nodeReasoningEffort,
            ...(nodeAllowedFiles && nodeAllowedFiles.length > 0 ? { allowedFiles: nodeAllowedFiles } : {}),
            access,
            cwd: ctx.cwd,
            executeAgentNode: ctx.executeAgentNode,
          });
          output = verified.output;
          if (!verified.ok) {
            run.outputs[node.id] = output;
            ctx.prevOutput = output;
            run.nodeStates[node.id] = {
              status: "failed",
              output,
              error: verified.error,
              startedAt,
              finishedAt: Date.now(),
            };
            ctx.lastCheckFailed = true;
            if (!hasOutgoingReturnNode(net, node.id)) {
              run.status = "failed";
              run.currentNodeId = null;
              run.finishedAt = Date.now();
              run.contextSummary = verified.error;
              upsertWorkflowNetRun(store, run, net);
              return run;
            }
          }
        }

        // Review-reject auto-rework loop: never mark a rejected workflow as "已全部完成"
        if (
          run.nodeStates[node.id]?.status !== "failed" &&
          isReviewOrAuditNode(node) &&
          !hasOutgoingReturnNode(net, node.id)
        ) {
          const rejection = detectReviewRejection(output);
          if (rejection.rejected) {
            const reworkKey = `__rework_round:${node.id}`;
            const reworkRound = Number(run.outputs[reworkKey] ?? "0") || 0;
            const implNode = findPrecedingImplementationNode(net, run, node.id);
            if (reworkRound < MAX_WORKFLOW_REWORK_ROUNDS && implNode) {
              const nextRound = reworkRound + 1;
              run.outputs[reworkKey] = String(nextRound);
              run.outputs[node.id] = output;
              run.outputs[`__rework_feedback:${implNode.id}`] = output;
              run.outputs[`__rework_round_for:${implNode.id}`] = String(nextRound);

              const resetIds = collectReachableNodesFrom(net, implNode.id);
              resetIds.add(implNode.id);
              resetIds.add(node.id);
              for (const rid of resetIds) {
                run.nodeStates[rid] = { status: "pending" };
                delete run.outputs[`__approved:${rid}`];
              }
              if (implNode.type === "parallel") {
                for (const key of Object.keys(run.outputs)) {
                  if (
                    key.startsWith(`__branchStatus:${implNode.id}:`) ||
                    key.startsWith(`__branchOut:${implNode.id}:`)
                  ) {
                    delete run.outputs[key];
                  }
                }
              }
              ctx.prevOutput = output;
              ctx.lastCheckFailed = false;
              run.contextSummary = `审阅退回，自动返工 (${nextRound}/${MAX_WORKFLOW_REWORK_ROUNDS}) → ${implNode.label}`;
              for (let qi = queue.length - 1; qi >= 0; qi -= 1) {
                if (resetIds.has(queue[qi]!)) queue.splice(qi, 1);
              }
              queue.unshift(implNode.id);
              upsertWorkflowNetRun(store, run, net);
              continue;
            }

            // Rework limit reached or no preceding implementation node -> fail the workflow cleanly
            run.outputs[node.id] = output;
            run.outputs["__review_rejected"] = "1";
            run.outputs["__review_rejection_reason"] = rejection.reason;
            ctx.prevOutput = output;
            run.nodeStates[node.id] = {
              status: "failed",
              output,
              error: `未通过验收：${rejection.reason}`,
              startedAt,
              finishedAt: Date.now(),
            };
            run.status = "failed";
            run.currentNodeId = null;
            run.finishedAt = Date.now();
            run.contextSummary = `工作流「${net.name}」未通过验收（已退回）：${rejection.reason}`;
            postWorkflowNetCompletionSummary(store, net, run, { postToThread: !ctx.dryRun });
            run.outputs["__completion_summary_posted"] = "1";
            upsertWorkflowNetRun(store, run, net);
            return run;
          }
        }

        if (run.nodeStates[node.id]?.status !== "failed") {
          run.outputs[node.id] = output;
          ctx.prevOutput = output;
          run.nodeStates[node.id] = {
            status: "done",
            output,
            startedAt,
            finishedAt: Date.now(),
          };
          run.contextSummary = output;
        }
      } else if (node.type === "parallel") {
        const rawBranches = Array.isArray(node.config.branches) ? node.config.branches : [];
        const branches: WorkflowNetParallelBranch[] =
          rawBranches.length > 0
            ? rawBranches
            : node.config.blockKind === "dispatch"
              ? [
                  {
                    id: `${node.id}_b1`,
                    label: node.config.dispatchCategory === "blind" ? "候选方案 A" : "分支 A",
                    access: node.config.branchExecuteMode === "readonly" ? "read" : "write",
                  },
                  {
                    id: `${node.id}_b2`,
                    label: node.config.dispatchCategory === "blind" ? "候选方案 B" : "分支 B",
                    access: node.config.branchExecuteMode === "readonly" ? "read" : "write",
                  },
                ]
              : [];
        const synthesizedNodeInstr = synthesizeLegoBlockInstruction(node);
        const runOutputs = (run.outputs ??= {});
        const parallelOwnerBot = resolveTargetBot(store, run.threadId, node.config.botId, node.config.botName, [
          run.initiatorBotId,
          net.initiatorBotId,
        ]);
        const parallelOwnerRef = safeLocalFallbackRef(store, parallelOwnerBot, node.config.botId, node.config.botName);
        if (parallelOwnerRef.botId) {
          runOutputs[`__botId:${node.id}`] = parallelOwnerRef.botId;
        }
        if (parallelOwnerRef.botName) {
          runOutputs[`__botName:${node.id}`] = parallelOwnerRef.botName;
        }
        if (branches.length === 0) {
          const emptyErr = "并行节点未配置任何可执行分支，无法完成";
          run.outputs[node.id] = emptyErr;
          ctx.prevOutput = emptyErr;
          run.nodeStates[node.id] = {
            status: "failed",
            output: emptyErr,
            error: emptyErr,
            startedAt,
            finishedAt: Date.now(),
          };
          run.status = "failed";
          run.currentNodeId = null;
          run.finishedAt = Date.now();
          run.contextSummary = emptyErr;
          upsertWorkflowNetRun(store, run, net);
          return run;
        }

        const parallelReworkFeedback = runOutputs[`__rework_feedback:${node.id}`];
        const parallelReworkRound = Number(runOutputs[`__rework_round_for:${node.id}`] ?? "0") || undefined;
        delete runOutputs[`__rework_feedback:${node.id}`];
        delete runOutputs[`__rework_round_for:${node.id}`];

        const branchSettled = await Promise.allSettled(
          branches.map(async (br, idx) => {
            const bot = resolveTargetBot(store, run.threadId, br.botId, br.botName, [
              run.initiatorBotId,
              net.initiatorBotId,
            ]);
            const brBotRef = safeLocalFallbackRef(store, bot, br.botId, br.botName);
            const brExecAccess = resolveWorkflowNodeExecutionAccess(node, br);
            const access = brExecAccess.access;
            const botLabel = bot?.name ?? brBotRef.botName ?? `Worker-${idx + 1}`;
            const rawInstrBase = br.instruction?.trim() || node.config.instruction?.trim() || synthesizedNodeInstr || br.label;
            const rawInstr = rawInstrBase.replace(/\{\{lane:([a-zA-Z0-9_-]+)\.prev\}\}/g, (_match, refLaneId: string) => {
              const targetBranchId = `lane_${refLaneId}`;
              const visited = new Set<string>([node.id]);
              const queue: string[] = [];
              for (const edge of net.edges) {
                if (edge.to === node.id && !visited.has(edge.from)) {
                  visited.add(edge.from);
                  queue.push(edge.from);
                }
              }
              while (queue.length > 0) {
                const curId = queue.shift()!;
                const curNode = net.nodes.find((n) => n.id === curId);
                if (
                  curNode &&
                  curNode.type === "parallel" &&
                  Array.isArray(curNode.config.branches) &&
                  curNode.config.branches.some((b) => b.id === targetBranchId)
                ) {
                  return runOutputs[`__branchOut:${curNode.id}:${targetBranchId}`] ?? "";
                }
                for (const edge of net.edges) {
                  if (edge.to === curId && !visited.has(edge.from)) {
                    visited.add(edge.from);
                    queue.push(edge.from);
                  }
                }
              }
              return "";
            });
            const interpolated = interpolateWorkflowTemplate(
              rawInstr,
              runOutputs,
              ctx.prevOutput,
              run.contextSummary,
            );
            const nodeCfgExtra = node.config as Record<string, unknown>;
            const brExtra = br as unknown as Record<string, unknown>;
            const brModel =
              typeof brExtra.model === "string" && brExtra.model.trim()
                ? brExtra.model.trim()
                : typeof nodeCfgExtra.model === "string" && nodeCfgExtra.model.trim()
                  ? nodeCfgExtra.model.trim()
                  : null;
            const brEngine =
              typeof brExtra.engine === "string" && brExtra.engine.trim()
                ? brExtra.engine.trim()
                : typeof nodeCfgExtra.engine === "string" && nodeCfgExtra.engine.trim()
                  ? nodeCfgExtra.engine.trim()
                  : null;
            const rawBrEffort =
              typeof brExtra.reasoningEffort === "string"
                ? brExtra.reasoningEffort.trim().toLowerCase()
                : typeof nodeCfgExtra.reasoningEffort === "string"
                  ? nodeCfgExtra.reasoningEffort.trim().toLowerCase()
                  : "";
            const brReasoningEffort: "low" | "medium" | "high" | null =
              rawBrEffort === "low" || rawBrEffort === "medium" || rawBrEffort === "high" ? rawBrEffort : null;
            const brAllowedFiles = Array.isArray(brExtra.allowedFiles)
              ? brExtra.allowedFiles.filter((f): f is string => typeof f === "string" && f.trim().length > 0)
              : Array.isArray(nodeCfgExtra.allowedFiles)
                ? nodeCfgExtra.allowedFiles.filter((f): f is string => typeof f === "string" && f.trim().length > 0)
                : undefined;
            const brRole = typeof brExtra.role === "string" && brExtra.role.trim() ? brExtra.role.trim() : null;
            const brWorkMode = typeof brExtra.workMode === "string" ? brExtra.workMode.trim().toLowerCase() : "";
            if (brModel) {
              runOutputs[`__branchModel:${node.id}:${br.id}`] = brModel;
            }
            // Idempotent restart recovery: skip branches that already finished before restart
            const existingBranchStatus = runOutputs[`__branchStatus:${node.id}:${br.id}`];
            const existingBranchOut = runOutputs[`__branchOut:${node.id}:${br.id}`];
            if (
              existingBranchStatus === "done" &&
              typeof existingBranchOut === "string" &&
              existingBranchOut.length > 0 &&
              !isRemoteDispatchPlaceholderOutput(existingBranchOut)
            ) {
              const savedBot = runOutputs[`__branchBot:${node.id}:${br.id}`] || botLabel;
              return `- [${savedBot} · ${access}] ${br.label}: ${existingBranchOut}`;
            }

            const branchHints: string[] = [];
            if (brRole) {
              branchHints.push(`[角色] ${brRole}`);
            }
            if (node.config.effort) {
              branchHints.push(`[投入强度] ${EFFORT_LABELS[node.config.effort] ?? node.config.effort}`);
            }
            if (node.config.branchDesignFirst) {
              branchHints.push("[先设计再实现] 先输出清晰架构方案再开始编码实现。");
            }
            if (node.config.tddMode || node.config.branchExecuteMode === "tdd" || brWorkMode === "tdd") {
              branchHints.push("[TDD 模式] Red-Green-Refactor");
            }
            if (node.config.branchTestAfter) {
              branchHints.push("[完成后自测验证] 实现完成后运行测试/自检并汇报结果。");
            }
            if (node.config.blindMode || node.config.dispatchCategory === "blind") {
              branchHints.push("[盲选独立作答] 请独立给出完整方案，不要参考其他候选。");
            } else if (node.config.dispatchCategory === "pool") {
              branchHints.push("[自领任务池] 独立领取并完成当前子任务项。");
            }
            const branchPrompt = buildWorkflowNodePrompt({
              net,
              run,
              node,
              interpolatedInstruction: interpolated,
              workspaceDir: ctx.workspaceDir,
              taskPrompt: ctx.taskPrompt,
              modeHints: branchHints,
              reworkFeedback: parallelReworkFeedback,
              reworkRound: parallelReworkRound,
              scopedLaneBranchId:
                typeof brExtra.laneId === "string" && brExtra.laneId.trim() ? br.id : undefined,
              allowedFiles: brAllowedFiles,
            });

            if (ctx.executeAgentNode) {
              runOutputs[`__branchStatus:${node.id}:${br.id}`] = "running";
              if (brBotRef.botId) runOutputs[`__branchBotId:${node.id}:${br.id}`] = brBotRef.botId;
              runOutputs[`__branchBot:${node.id}:${br.id}`] = botLabel;
              upsertWorkflowNetRun(store, run, net);
              try {
                const execRes = await ctx.executeAgentNode({
                  threadId: run.threadId,
                  botId: brBotRef.botId,
                  botName: brBotRef.botName,
                  model: brModel,
                  engine: brEngine,
                  reasoningEffort: brReasoningEffort,
                  ...(brAllowedFiles && brAllowedFiles.length > 0 ? { allowedFiles: brAllowedFiles } : {}),
                  role: brRole,
                  access,
                  readOnly: brExecAccess.readOnly,
                  permissionMode: brExecAccess.permissionMode,
                  workspaceDir: ctx.workspaceDir,
                  taskPrompt: ctx.taskPrompt,
                  prompt: branchPrompt,
                  run,
                  node,
                  branch: br,
                });
                if (isRemoteDispatchPlaceholderOutput(execRes.output)) {
                  throw new Error(
                    `分支「${br.label}」返回了远程派单占位文本，不能作为完成产出：${execRes.output.trim().slice(0, 120)}`,
                  );
                }
                const resolvedName = execRes.botName || botLabel;
                runOutputs[`__branchOut:${node.id}:${br.id}`] = execRes.output;
                runOutputs[`__branchBot:${node.id}:${br.id}`] = resolvedName;
                if (brBotRef.botId) runOutputs[`__branchBotId:${node.id}:${br.id}`] = brBotRef.botId;
                runOutputs[`__branchStatus:${node.id}:${br.id}`] = "done";
                upsertWorkflowNetRun(store, run, net);
                return `- [${resolvedName} · ${access}] ${br.label}: ${execRes.output}`;
              } catch (brErr) {
                const errText = brErr instanceof Error ? brErr.message : String(brErr);
                runOutputs[`__branchOut:${node.id}:${br.id}`] = `执行失败：${errText}`;
                runOutputs[`__branchStatus:${node.id}:${br.id}`] = "failed";
                upsertWorkflowNetRun(store, run, net);
                throw brErr;
              }
            }
            const dryOut = interpolated.slice(0, 120);
            runOutputs[`__branchOut:${node.id}:${br.id}`] = dryOut;
            runOutputs[`__branchBot:${node.id}:${br.id}`] = botLabel;
            if (brBotRef.botId) runOutputs[`__branchBotId:${node.id}:${br.id}`] = brBotRef.botId;
            runOutputs[`__branchStatus:${node.id}:${br.id}`] = "done";
            return `- [${botLabel} · ${access}] ${br.label}: ${dryOut}`;
          }),
        );
        const branchOutputs: string[] = [];
        let succeededBranchCount = 0;
        const failedBranchErrors: string[] = [];
        for (let i = 0; i < branchSettled.length; i += 1) {
          const item = branchSettled[i]!;
          if (item.status === "fulfilled") {
            succeededBranchCount += 1;
            branchOutputs.push(item.value);
          } else {
            const br = branches[i];
            const errMsg = item.reason instanceof Error ? item.reason.message : String(item.reason);
            failedBranchErrors.push(`${br?.label ?? `分支 ${i + 1}`}: ${errMsg}`);
            branchOutputs.push(`- [${br?.label ?? `分支 ${i + 1}`}] 失败: ${errMsg}`);
          }
        }
        if (succeededBranchCount === 0) {
          const failSummary = `并行节点所有分支均执行失败（0/${branches.length} 成功）：${failedBranchErrors.join("；")}`;
          run.outputs[node.id] = failSummary;
          ctx.prevOutput = failSummary;
          run.nodeStates[node.id] = {
            status: "failed",
            output: failSummary,
            error: failSummary,
            startedAt,
            finishedAt: Date.now(),
          };
          run.status = "failed";
          run.currentNodeId = null;
          run.finishedAt = Date.now();
          run.contextSummary = failSummary;
          upsertWorkflowNetRun(store, run, net);
          return run;
        }
        if (!runOutputs[`__botId:${node.id}`]) {
          for (const br of branches) {
            const brBid =
              runOutputs[`__branchBotId:${node.id}:${br.id}`] ||
              safeLocalFallbackRef(store, null, br.botId, br.botName).botId;
            if (brBid) {
              runOutputs[`__botId:${node.id}`] = brBid;
              break;
            }
          }
        }
        if (!runOutputs[`__botName:${node.id}`]) {
          for (const br of branches) {
            const brBname =
              runOutputs[`__branchBot:${node.id}:${br.id}`] ||
              safeLocalFallbackRef(store, null, br.botId, br.botName).botName;
            if (brBname) {
              runOutputs[`__botName:${node.id}`] = brBname;
              break;
            }
          }
        }
        let output =
          branchOutputs.length > 0
            ? `并行完成 (${branchOutputs.length} 分支):\n${branchOutputs.join("\n")}`
            : "并行节点无配置分支（已跳过）";

        const verifyCmd = typeof node.config.verifyCommand === "string" ? node.config.verifyCommand.trim() : "";
        if (verifyCmd) {
          const maxRetries =
            typeof node.config.maxVerifyRetries === "number" && Number.isFinite(node.config.maxVerifyRetries)
              ? Math.max(0, Math.min(10, Math.floor(node.config.maxVerifyRetries)))
              : 2;
          const verified = await runStopVerificationHook({
            verifyCmd,
            maxVerifyRetries: maxRetries,
            initialOutput: output,
            run,
            node,
            botId: branches[0]?.botId ?? null,
            botName: branches[0]?.botName ?? null,
            access: branches.some((b) => b.access === "write") ? "write" : "read",
            cwd: ctx.cwd,
            executeAgentNode: ctx.executeAgentNode,
          });
          output = verified.output;
          if (!verified.ok) {
            run.outputs[node.id] = output;
            ctx.prevOutput = output;
            run.nodeStates[node.id] = {
              status: "failed",
              output,
              error: verified.error,
              startedAt,
              finishedAt: Date.now(),
            };
            run.status = "failed";
            run.currentNodeId = null;
            run.finishedAt = Date.now();
            run.contextSummary = verified.error;
            upsertWorkflowNetRun(store, run, net);
            return run;
          }
        }

        run.outputs[node.id] = output;
        ctx.prevOutput = output;
        run.nodeStates[node.id] = {
          status: "done",
          output,
          startedAt,
          finishedAt: Date.now(),
        };
        run.contextSummary = output;
      } else if (node.type === "loop") {
        const maxRounds = Math.min(10, Math.max(1, Number(node.config.maxRounds) || 2));
        const verifyCmd = typeof node.config.verifyCommand === "string" ? node.config.verifyCommand.trim() : "";
        const rawInstruction = node.config.instruction?.trim() || node.label;
        const interpolated = interpolateWorkflowTemplate(
          rawInstruction,
          run.outputs,
          ctx.prevOutput,
          run.contextSummary,
        );
        const bot = resolveTargetBot(store, run.threadId, node.config.botId, node.config.botName, [
          run.initiatorBotId,
          net.initiatorBotId,
        ]);
        const roundLogs: string[] = [];
        let passed = false;

        const loopExecAccess = resolveWorkflowNodeExecutionAccess(node);
        const loopConfigExtra = node.config as Record<string, unknown>;
        const loopModel =
          typeof loopConfigExtra.model === "string" && loopConfigExtra.model.trim()
            ? loopConfigExtra.model.trim()
            : null;
        const loopEngine =
          typeof loopConfigExtra.engine === "string" && loopConfigExtra.engine.trim()
            ? loopConfigExtra.engine.trim()
            : null;
        const rawLoopEffort =
          typeof loopConfigExtra.reasoningEffort === "string"
            ? loopConfigExtra.reasoningEffort.trim().toLowerCase()
            : "";
        const loopReasoningEffort: "low" | "medium" | "high" | null =
          rawLoopEffort === "low" || rawLoopEffort === "medium" || rawLoopEffort === "high"
            ? rawLoopEffort
            : null;
        const loopAllowedFiles = Array.isArray(loopConfigExtra.allowedFiles)
          ? loopConfigExtra.allowedFiles.filter((f): f is string => typeof f === "string" && f.trim().length > 0)
          : undefined;
        const loopReworkFeedback = run.outputs[`__rework_feedback:${node.id}`];
        const loopReworkRound = Number(run.outputs[`__rework_round_for:${node.id}`] ?? "0") || undefined;
        delete run.outputs[`__rework_feedback:${node.id}`];
        delete run.outputs[`__rework_round_for:${node.id}`];

        if (verifyCmd) {
          let lastRes = await execShellCommandBounded(verifyCmd, 10_000, {
            cwd: ctx.cwd,
            env: {
              THREE_PACE_PREV_OUTPUT: (ctx.prevOutput ?? "").slice(0, 8000),
              THREE_PACE_WORKFLOW_SUMMARY: (run.contextSummary ?? "").slice(0, 8000),
            },
          });
          roundLogs.push(`Round 1: exit=${lastRes.exitCode}${lastRes.output ? ` (${lastRes.output})` : ""}`);
          if (lastRes.exitCode === 0) {
            passed = true;
          } else if (ctx.executeAgentNode) {
            for (let round = 1; round <= maxRounds; round++) {
              const loopPrompt = buildWorkflowNodePrompt({
                net,
                run,
                node,
                interpolatedInstruction: `[Loop Round ${round}/${maxRounds}] 验收命令 \`${verifyCmd}\` 失败 (exit=${lastRes.exitCode}):\n${lastRes.output}\n\n目标：${interpolated}`,
                workspaceDir: ctx.workspaceDir,
                taskPrompt: ctx.taskPrompt,
                reworkFeedback: loopReworkFeedback,
                reworkRound: loopReworkRound,
                allowedFiles: loopAllowedFiles,
              });
              const loopBotRef = safeLocalFallbackRef(store, bot, node.config.botId, node.config.botName);
              const stepRes = await ctx.executeAgentNode({
                threadId: run.threadId,
                botId: loopBotRef.botId,
                botName: loopBotRef.botName,
                model: loopModel,
                engine: loopEngine,
                reasoningEffort: loopReasoningEffort,
                ...(loopAllowedFiles && loopAllowedFiles.length > 0 ? { allowedFiles: loopAllowedFiles } : {}),
                access: loopExecAccess.access,
                readOnly: loopExecAccess.readOnly,
                permissionMode: loopExecAccess.permissionMode,
                workspaceDir: ctx.workspaceDir,
                taskPrompt: ctx.taskPrompt,
                prompt: loopPrompt,
                run,
                node,
              });
              roundLogs.push(`Round ${round} fix: ${stepRes.output.slice(0, 200)}`);
              lastRes = await execShellCommandBounded(verifyCmd, 10_000, {
                cwd: ctx.cwd,
                env: {
                  THREE_PACE_PREV_OUTPUT: (ctx.prevOutput ?? "").slice(0, 8000),
                  THREE_PACE_WORKFLOW_SUMMARY: (run.contextSummary ?? "").slice(0, 8000),
                },
              });
              roundLogs.push(
                `Round ${round} verify: exit=${lastRes.exitCode}${lastRes.output ? ` (${lastRes.output})` : ""}`,
              );
              if (lastRes.exitCode === 0) {
                passed = true;
                break;
              }
            }
          } else {
            for (let round = 2; round <= maxRounds; round++) {
              lastRes = await execShellCommandBounded(verifyCmd, 10_000, {
                cwd: ctx.cwd,
                env: {
                  THREE_PACE_PREV_OUTPUT: (ctx.prevOutput ?? "").slice(0, 8000),
                  THREE_PACE_WORKFLOW_SUMMARY: (run.contextSummary ?? "").slice(0, 8000),
                },
              });
              roundLogs.push(`Round ${round}: exit=${lastRes.exitCode}${lastRes.output ? ` (${lastRes.output})` : ""}`);
              if (lastRes.exitCode === 0) {
                passed = true;
                break;
              }
            }
          }
        } else {
          for (let round = 1; round <= maxRounds; round++) {
            if (ctx.executeAgentNode) {
              const loopPrompt = buildWorkflowNodePrompt({
                net,
                run,
                node,
                interpolatedInstruction: `[Loop Round ${round}/${maxRounds}]\n${interpolated}`,
                workspaceDir: ctx.workspaceDir,
                taskPrompt: ctx.taskPrompt,
                reworkFeedback: loopReworkFeedback,
                reworkRound: loopReworkRound,
                allowedFiles: loopAllowedFiles,
              });
              const loopBotRef = safeLocalFallbackRef(store, bot, node.config.botId, node.config.botName);
              const stepRes = await ctx.executeAgentNode({
                threadId: run.threadId,
                botId: loopBotRef.botId,
                botName: loopBotRef.botName,
                model: loopModel,
                engine: loopEngine,
                reasoningEffort: loopReasoningEffort,
                ...(loopAllowedFiles && loopAllowedFiles.length > 0 ? { allowedFiles: loopAllowedFiles } : {}),
                access: loopExecAccess.access,
                readOnly: loopExecAccess.readOnly,
                permissionMode: loopExecAccess.permissionMode,
                workspaceDir: ctx.workspaceDir,
                taskPrompt: ctx.taskPrompt,
                prompt: loopPrompt,
                run,
                node,
              });
              roundLogs.push(`Round ${round}/${maxRounds}: ${stepRes.output}`);
              passed = true;
            } else {
              roundLogs.push(`Round ${round}/${maxRounds}: ${interpolated}`);
              passed = true;
            }
          }
        }

        const output = roundLogs.join("\n");
        run.outputs[node.id] = output;
        ctx.prevOutput = output;
        run.nodeStates[node.id] = {
          status: verifyCmd && !passed ? "failed" : "done",
          output,
          ...(verifyCmd && !passed ? { error: `verifyCommand failed after ${maxRounds} rounds` } : {}),
          startedAt,
          finishedAt: Date.now(),
        };
        run.contextSummary = output;
        if (verifyCmd && !passed) {
          run.status = "failed";
          run.currentNodeId = null;
          run.finishedAt = Date.now();
          upsertWorkflowNetRun(store, run);
          return run;
        }
      } else if (node.type === "gate") {
        const approverKind = node.config.approverKind === "owner" ? "owner" : "requester";
        const snapForGate = store.getSnapshot();
        const meIdForGate = snapForGate.me?.id;
        const initiatorCandidates = [run.initiatorBotId, net.initiatorBotId].filter(
          (id): id is string => typeof id === "string" && id.trim().length > 0,
        );
        let bot: Bot | null = null;
        for (const candId of initiatorCandidates) {
          const found = snapForGate.bots.find((b) => b.id === candId && isLocalOwnedBot(b, meIdForGate));
          if (found) {
            bot = found;
            break;
          }
        }
        if (!bot) {
          const localBots = snapForGate.bots.filter((b) => isLocalOwnedBot(b, meIdForGate));
          const groupForGate = snapForGate.groups.find((g) => g.threadId === run.threadId);
          bot =
            (groupForGate
              ? localBots.find((b) => groupForGate.memberBotIds.includes(b.id))
              : undefined) ??
            localBots[0] ??
            null;
        }
        const effectiveBot: Bot = bot ?? {
          id: "bot_workflow",
          name: "Workflow Net",
          role: "Workflow Engine",
          avatar: "⚡",
          engine: "claude",
          model: "sonnet",
          status: "online",
          dmThreadId: run.threadId,
          permissions: {
            allowShell: false,
            allowBrowser: false,
            allowFileWrite: false,
            allowOsControl: false,
          },
        } as unknown as Bot;

        const createdCardId = store.mutate("workflow_net_gate_created", (draft, helpers) => {
          const cardRes = createActionCardAndNeedsYou(draft, helpers, {
            threadId: run.threadId,
            bot: effectiveBot,
            kind: approverKind === "owner" ? "permission_confirm" : "execution_plan",
            surface: "shell",
            targetName: net.name,
            actionSummary: `工作流审批 · ${node.label}（${net.name}）`,
            approvalScope: approverKind === "owner" ? "asset_security" : "business",
            requesterUserId: run.requesterUserId ?? draft.me.id,
            requesterName: run.requesterName ?? draft.me.name,
          });
          return cardRes.card.id;
        });

        run.status = "waiting_gate";
        run.pendingGateCardId = createdCardId;
        run.nodeStates[node.id] = {
          status: "waiting_gate",
          output: `等待审批（${approverKind === "owner" ? "Owner 安全审批" : "派单人审批"}）`,
          startedAt,
        };
        upsertWorkflowNetRun(store, run);
        return run;
      } else if (node.type === "action") {
        const actionKind = node.config.actionKind ?? "post_message";
        if (actionKind === "script") {
          // Keep script command literal (never unquoted-interpolate templates into shell command)
          // and pass previous/summary outputs safely via environment variables.
          const cmd =
            typeof node.config.command === "string" && node.config.command.trim()
              ? node.config.command.trim()
              : "echo ok";
          const res = await execShellCommandBounded(cmd, 15_000, {
            cwd: ctx.cwd,
            env: {
              THREE_PACE_PREV_OUTPUT: (ctx.prevOutput ?? "").slice(0, 8000),
              THREE_PACE_WORKFLOW_SUMMARY: (run.contextSummary ?? "").slice(0, 8000),
            },
          });
          scriptExitCode = res.exitCode;
          const output = `exit=${res.exitCode}${res.output ? `\n${res.output}` : ""}`;
          run.outputs[node.id] = output;
          ctx.prevOutput = output;
          run.nodeStates[node.id] = {
            status: "done",
            output,
            startedAt,
            finishedAt: Date.now(),
          };
          run.contextSummary = output;
        } else if (actionKind === "post_message") {
          const targetThreadId =
            (typeof node.config.targetThreadId === "string" && node.config.targetThreadId.trim()) ||
            run.threadId;
          const tpl = node.config.messageTemplate?.trim() || "{{summary}}";
          const fallbackSummary = run.contextSummary || `${net.name} 执行完成`;
          const text = interpolateWorkflowTemplate(
            tpl,
            run.outputs,
            ctx.prevOutput ?? fallbackSummary,
            fallbackSummary,
          );
          const bot = resolveTargetBot(store, targetThreadId, null, null);
          const now = Date.now();
          store.mutate("workflow_net_post_message", (draft, helpers) => {
            const msg: Message = {
              id: makeId("msg"),
              threadId: targetThreadId,
              role: "bot",
              senderBotId: bot?.id ?? "bot_workflow",
              senderName: bot?.name ?? "Workflow Net",
              kind: "text",
              text,
              createdAt: now,
            };
            (draft.messagesByThread[targetThreadId] ??= []).push(msg);
            const thread = draft.threads.find((t) => t.id === targetThreadId);
            if (thread) {
              thread.hidden = false;
              thread.lastMessagePreview = text.slice(0, 120);
              thread.lastMessageAt = now;
            }
            helpers.emitMessage(msg);
          });
          const output = `已发送消息到会话 ${targetThreadId}`;
          run.outputs[node.id] = output;
          ctx.prevOutput = output;
          run.nodeStates[node.id] = {
            status: "done",
            output,
            startedAt,
            finishedAt: Date.now(),
          };
        } else if (actionKind === "append_doc") {
          const tpl = node.config.messageTemplate?.trim() || "## 工作流产出\n\n{{summary}}";
          const fallbackSummary = run.contextSummary || `${net.name} 执行完成`;
          const section = interpolateWorkflowTemplate(
            tpl,
            run.outputs,
            ctx.prevOutput ?? fallbackSummary,
            fallbackSummary,
          );
          const now = Date.now();
          const docId = store.mutate("workflow_net_append_doc", (draft) => {
            const targetId = node.config.targetDocId?.trim();
            const existingDoc = targetId ? draft.docs.find((d) => d.id === targetId) : null;
            if (existingDoc) {
              existingDoc.content = `${existingDoc.content}\n\n${section}`.trim();
              existingDoc.updatedAt = now;
              return existingDoc.id;
            }
            const newDoc: DocItem = {
              id: makeId("doc"),
              title: `${net.name} · 产出文档`,
              kind: "doc",
              ownerId: draft.me.id,
              ownerName: draft.me.name,
              projectId: net.projectId ?? null,
              visibility: "private",
              grants: [],
              content: section,
              createdBy: "bot",
              createdAt: now,
              updatedAt: now,
            };
            draft.docs.unshift(newDoc);
            return newDoc.id;
          });
          const output = `已写入文档 ${docId}`;
          run.outputs[node.id] = output;
          ctx.prevOutput = output;
          run.nodeStates[node.id] = {
            status: "done",
            output,
            startedAt,
            finishedAt: Date.now(),
          };
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      run.nodeStates[node.id] = {
        status: "failed",
        error: msg,
        startedAt,
        finishedAt: Date.now(),
      };
      run.status = "failed";
      run.currentNodeId = null;
      run.finishedAt = Date.now();
      run.contextSummary = msg;
      upsertWorkflowNetRun(store, run, net);
      return run;
    }

    // Universal requireApproval sticker on ANY non-gate, non-trigger node
    if (
      node.type !== "gate" &&
      node.type !== "trigger" &&
      node.config.blockKind !== "return" &&
      node.config.requireApproval === true &&
      run.nodeStates[node.id]?.status === "done" &&
      run.outputs[`__approved:${node.id}`] !== "1"
    ) {
      const approverKind = node.config.approverKind === "owner" ? "owner" : "requester";
      const bot = resolveTargetBot(store, run.threadId, node.config.botId, node.config.botName, [
        run.initiatorBotId,
        net.initiatorBotId,
      ]);
      const effectiveBot = createGateFallbackBot(run, bot);
      const createdCardId = store.mutate("workflow_net_gate_created", (draft, helpers) => {
        const cardRes = createActionCardAndNeedsYou(draft, helpers, {
          threadId: run.threadId,
          bot: effectiveBot,
          kind: approverKind === "owner" ? "permission_confirm" : "execution_plan",
          surface: "shell",
          targetName: net.name,
          actionSummary: `节点审批 · ${node.label}（${net.name}）`,
          approvalScope: approverKind === "owner" ? "asset_security" : "business",
          requesterUserId: run.requesterUserId ?? draft.me.id,
          requesterName: run.requesterName ?? draft.me.name,
        });
        return cardRes.card.id;
      });
      run.status = "waiting_gate";
      run.pendingGateCardId = createdCardId;
      run.currentNodeId = node.id;
      run.nodeStates[node.id] = {
        ...run.nodeStates[node.id],
        status: "waiting_gate",
      };
      upsertWorkflowNetRun(store, run, net);
      return run;
    }

    upsertWorkflowNetRun(store, run, net);

    // Enqueue outgoing edges
    const outgoing = net.edges.filter((e) => e.from === node.id);
    for (const edge of outgoing) {
      if (edge.condition === "on_error") {
        if (scriptExitCode !== null && scriptExitCode !== 0) {
          queue.push(edge.to);
        }
      } else {
        queue.push(edge.to);
      }
    }
  }

  if (run.status === "running") {
    const nonTriggerNodes = net.nodes.filter((n) => n.type !== "trigger");
    const completedNonTriggerCount = nonTriggerNodes.filter(
      (n) => run.nodeStates[n.id]?.status === "done",
    ).length;
    if (nonTriggerNodes.length > 0 && completedNonTriggerCount === 0) {
      run.status = "failed";
      run.currentNodeId = null;
      run.finishedAt = Date.now();
      run.contextSummary = "工作流未能执行任何有效步骤（所有节点均未完成）";
      upsertWorkflowNetRun(store, run, net);
      return run;
    }
    run.status = "completed";
    run.currentNodeId = null;
    run.finishedAt = Date.now();
    upsertWorkflowNetRun(store, run, net);
    if (!ctx.dryRun && run.threadId && run.outputs?.["__completion_summary_posted"] !== "1") {
      run.outputs ??= {};
      run.outputs["__completion_summary_posted"] = "1";
      postWorkflowNetCompletionSummary(store, net, run);
      upsertWorkflowNetRun(store, run, net);
    }
  }
  return run;
}

function postWorkflowNetCompletionSummary(
  store: ThreePaceStore,
  net: WorkflowNetDefinition,
  run: WorkflowNetRun,
  opts?: { postToThread?: boolean },
): Message | null {
  const threadId = run.threadId;
  const isRejected = run.outputs?.["__review_rejected"] === "1" || run.status === "failed";

  const sections: string[] = [];
  for (const node of net.nodes) {
    if (node.type === "trigger") continue;
    const st = run.nodeStates[node.id];
    if (!st || (st.status !== "done" && st.status !== "failed")) continue;
    const rawOut = (st.output ?? run.outputs?.[node.id] ?? st.error ?? "").trim();
    const preview = rawOut ? truncateCleanMarkdown(rawOut, 480) : st.status === "failed" ? "未通过验收" : "已完成";
    const resolvedBotName = run.outputs?.[`__botName:${node.id}`] || node.config.botName;
    const botTag = resolvedBotName ? `（${resolvedBotName}）` : "";
    sections.push(`#### ${node.label}${botTag}\n${preview}`);
  }
  const header = isRejected
    ? `### 工作流「${net.name}」未通过验收（已退回）`
    : `### 工作流「${net.name}」已全部完成`;
  const summaryText =
    sections.length > 0 ? `${header}\n\n${sections.join("\n\n")}` : header;

  run.outputs ??= {};
  run.outputs["__completion_summary"] = summaryText;

  if (!threadId || opts?.postToThread === false) return null;

  const snapRead = store.getSnapshot();
  const threadRead = snapRead.threads.find((t) => t.id === threadId);
  const groupRead =
    threadRead?.kind === "group"
      ? snapRead.groups.find((g) => g.id === threadRead.targetId)
      : undefined;

  // Pick initiator Bot first, then last/lead executing Bot, falling back to thread/default local Bot
  const initiatorBotId = run.initiatorBotId || net.initiatorBotId;
  let deliveryBot: Bot | undefined = initiatorBotId
    ? snapRead.bots.find((b) => b.id === initiatorBotId)
    : undefined;
  if (!deliveryBot) {
    for (let i = net.nodes.length - 1; i >= 0; i -= 1) {
      const node = net.nodes[i]!;
      if (node.type === "trigger") continue;
      const st = run.nodeStates[node.id];
      if (!st || (st.status !== "done" && st.status !== "failed")) continue;
      const bid = run.outputs?.[`__botId:${node.id}`] || node.config.botId;
      const bname = run.outputs?.[`__botName:${node.id}`] || node.config.botName;
      if (bid) {
        deliveryBot = snapRead.bots.find((b) => b.id === bid);
        if (deliveryBot) break;
      }
      if (bname) {
        deliveryBot = snapRead.bots.find((b) => b.name.toLowerCase() === bname.trim().toLowerCase());
        if (deliveryBot) break;
      }
    }
  }
  if (!deliveryBot && threadRead?.kind === "bot_dm") {
    deliveryBot = snapRead.bots.find((b) => b.id === threadRead.targetId);
  }
  if (!deliveryBot && groupRead) {
    deliveryBot = snapRead.bots.find(
      (b) => groupRead.memberBotIds.includes(b.id) && b.isRemoteFriendBot !== true,
    );
  }
  if (!deliveryBot) {
    deliveryBot =
      snapRead.bots.find((b) => b.isRemoteFriendBot !== true) ?? snapRead.bots[0];
  }

  const now = Date.now();
  const cardMsgId = `msg_wfcard_${run.id}`;
  let createdOrUpdated: Message | null = null;
  store.mutate("workflow_net_completion_summary", (snap, helpers) => {
    const msgList = (snap.messagesByThread[threadId] ??= []);
    const existingCard = msgList.find((m) => m.id === cardMsgId);
    const thread = snap.threads.find((t) => t.id === threadId);
    if (existingCard) {
      existingCard.text = summaryText;
      if (deliveryBot?.id) {
        existingCard.senderBotId = deliveryBot.id;
        existingCard.senderName = deliveryBot.name || existingCard.senderName || "3pace 助手";
        existingCard.senderAvatarUrl = deliveryBot.avatarUrl ?? existingCard.senderAvatarUrl ?? null;
      }
      if (existingCard.liveTaskCard) {
        existingCard.liveTaskCard.phase = isRejected ? "cancelled" : "completed";
        existingCard.liveTaskCard.updatedAt = now;
      }
      if (thread) {
        thread.lastMessagePreview = truncateCleanMarkdown(summaryText.replace(/^#+\s*/gm, ""), 120);
        thread.lastMessageAt = now;
      }
      helpers.emitMessage(existingCard);
      createdOrUpdated = structuredClone(existingCard);
      return;
    }
    const msg: Message = {
      id: makeId("msg"),
      threadId,
      role: "bot",
      kind: "text",
      senderBotId: deliveryBot?.id,
      senderName: deliveryBot?.name || "3pace 助手",
      senderAvatarUrl: deliveryBot?.avatarUrl ?? null,
      isRemoteFriend: false,
      text: summaryText,
      createdAt: now,
    };
    msgList.push(msg);
    if (thread) {
      thread.lastMessagePreview = truncateCleanMarkdown(summaryText.replace(/^#+\s*/gm, ""), 120);
      thread.lastMessageAt = now;
    }
    helpers.emitMessage(msg);
    createdOrUpdated = msg;
  });
  if (createdOrUpdated) {
    pushMessageToP2pIfRegistered(store, threadId, createdOrUpdated);
  }
  return createdOrUpdated;
}

export interface WorkflowNetRunOptions {
  threadId?: string | null;
  requesterUserId?: string | null;
  requesterName?: string | null;
  initiatorBotId?: string | null;
  triggerInput?: string;
  dryRun?: boolean;
  async?: boolean;
  cwd?: string;
  executeAgentNode?: WorkflowNetAgentExecutor;
}

export interface DynamicLegoBlockSpec {
  id?: string;
  label?: string;
  type?: WorkflowNetNodeType;
  blockKind?: WorkflowNetNode["config"]["blockKind"];
  requireApproval?: boolean;
  effort?: WorkflowNetNode["config"]["effort"];
  executeMode?: WorkflowNetNode["config"]["executeMode"];
  testMethod?: WorkflowNetNode["config"]["testMethod"];
  dispatchCategory?: WorkflowNetNode["config"]["dispatchCategory"];
  branchDesignFirst?: boolean;
  branchExecuteMode?: WorkflowNetNode["config"]["branchExecuteMode"];
  branchTestAfter?: boolean;
  convergeMode?: WorkflowNetNode["config"]["convergeMode"];
  independentReview?: boolean;
  reviewerBotId?: string | null;
  reviewerBotName?: string | null;
  returnTargetNodeId?: string | null;
  returnMaxCount?: number;
  returnCondition?: "on_fail" | "always";
  instruction?: string;
  botId?: string | null;
  botName?: string | null;
  verifyCommand?: string;
  branches?: WorkflowNetParallelBranch[];
}

export function resolveOrCreateDynamicWorkflowNet(
  store: ThreePaceStore,
  input: {
    threadId?: string | null;
    projectId?: string | null;
    netId?: string | null;
    netName?: string | null;
    triggerInput?: string;
    modularLanes?: ModularLanesWorkflowSpec;
    dynamicBlocks?: DynamicLegoBlockSpec[];
    initiatorBotId?: string | null;
  },
): { ok: boolean; status?: number; error?: string; net?: WorkflowNetDefinition } {
  const netId = typeof input.netId === "string" ? input.netId.trim() : "";
  if (netId) {
    const found = getWorkflowNet(store, netId);
    if (found) return { ok: true, net: found };
  }

  const netName = typeof input.netName === "string" ? input.netName.trim() : "";
  if (netName) {
    const lower = netName.toLowerCase();
    const all = listWorkflowNets(store);
    const exact = all.find((n) => n.name.trim().toLowerCase() === lower);
    if (exact) return { ok: true, net: exact };
    const partial = all.find((n) => n.name.trim().toLowerCase().includes(lower));
    if (partial) return { ok: true, net: partial };
  }

  if (input.modularLanes) {
    try {
      const compiled = compileModularLanesWorkflow(input.modularLanes);
      return createWorkflowNet(store, {
        name: netName || compiled.name,
        kind: "run",
        enabled: true,
        threadId: input.threadId ?? null,
        projectId: input.projectId ?? null,
        createdBy: "bot",
        initiatorBotId: input.initiatorBotId ?? null,
        nodes: compiled.nodes,
        edges: compiled.edges,
      });
    } catch (err) {
      return {
        ok: false,
        status: 400,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  const dynamicBlocks = Array.isArray(input.dynamicBlocks) ? input.dynamicBlocks : [];
  if (dynamicBlocks.length > 0) {
    const nodes: WorkflowNetNode[] = [
      {
        id: "n_trigger",
        type: "trigger",
        label: "手动启动",
        x: 60,
        y: 140,
        config: { triggerKind: "manual" },
      },
    ];
    for (let i = 0; i < dynamicBlocks.length; i += 1) {
      const blk = dynamicBlocks[i];
      if (!blk || typeof blk !== "object") continue;
      const bk = blk.blockKind;
      const nodeType: WorkflowNetNodeType =
        blk.type && VALID_NODE_TYPES.has(blk.type)
          ? blk.type
          : bk === "dispatch"
            ? "parallel"
            : bk === "archive"
              ? "action"
              : "agent";
      const id = typeof blk.id === "string" && blk.id.trim() ? blk.id.trim() : `n_blk_${i + 1}`;
      const defaultLabel =
        bk === "interview"
          ? "需求采访"
          : bk === "design"
            ? "方案设计"
            : bk === "execute"
              ? "执行落地"
              : bk === "test"
                ? "验收测试"
                : bk === "dispatch"
                  ? blk.dispatchCategory === "blind"
                    ? "多路盲选"
                    : blk.dispatchCategory === "pool"
                      ? "自领任务池"
                      : "并行拆单"
                  : bk === "converge"
                    ? blk.convergeMode === "blind_judge"
                      ? "盲审选优"
                      : "汇聚收口"
                    : bk === "return"
                      ? "打回重做"
                      : bk === "archive"
                        ? "归档交付"
                        : `步骤 ${i + 1}`;
      const label = typeof blk.label === "string" && blk.label.trim() ? blk.label.trim() : defaultLabel;
      const config: WorkflowNetNode["config"] = {
        ...(bk ? { blockKind: bk } : {}),
        ...(typeof blk.requireApproval === "boolean" ? { requireApproval: blk.requireApproval } : {}),
        ...(blk.effort ? { effort: blk.effort } : {}),
        ...(blk.executeMode ? { executeMode: blk.executeMode } : {}),
        ...(blk.testMethod ? { testMethod: blk.testMethod } : {}),
        ...(blk.dispatchCategory ? { dispatchCategory: blk.dispatchCategory } : {}),
        ...(typeof blk.branchDesignFirst === "boolean" ? { branchDesignFirst: blk.branchDesignFirst } : {}),
        ...(blk.branchExecuteMode ? { branchExecuteMode: blk.branchExecuteMode } : {}),
        ...(typeof blk.branchTestAfter === "boolean" ? { branchTestAfter: blk.branchTestAfter } : {}),
        ...(blk.convergeMode ? { convergeMode: blk.convergeMode } : {}),
        ...(typeof blk.independentReview === "boolean" ? { independentReview: blk.independentReview } : {}),
        ...(blk.reviewerBotId !== undefined ? { reviewerBotId: blk.reviewerBotId } : {}),
        ...(blk.reviewerBotName !== undefined ? { reviewerBotName: blk.reviewerBotName } : {}),
        ...(blk.returnTargetNodeId !== undefined ? { returnTargetNodeId: blk.returnTargetNodeId } : {}),
        ...(typeof blk.returnMaxCount === "number" ? { returnMaxCount: blk.returnMaxCount } : {}),
        ...(blk.returnCondition ? { returnCondition: blk.returnCondition } : {}),
        ...(typeof blk.instruction === "string" && blk.instruction.trim() ? { instruction: blk.instruction.trim() } : {}),
        ...(blk.botId !== undefined ? { botId: blk.botId } : {}),
        ...(blk.botName !== undefined ? { botName: blk.botName } : {}),
        ...(typeof blk.verifyCommand === "string" && blk.verifyCommand.trim() ? { verifyCommand: blk.verifyCommand.trim() } : {}),
        ...(Array.isArray(blk.branches) ? { branches: blk.branches } : {}),
        ...(nodeType === "action" && bk === "archive"
          ? { actionKind: "post_message" as const, messageTemplate: "{{summary}}" }
          : {}),
      };
      nodes.push({
        id,
        type: nodeType,
        label,
        x: 60 + nodes.length * 240,
        y: 140,
        config,
      });
    }
    const edges: WorkflowNetEdge[] = [];
    for (let i = 1; i < nodes.length; i += 1) {
      edges.push({ id: `e_${i}`, from: nodes[i - 1]!.id, to: nodes[i]!.id });
    }
    const derivedName =
      netName ||
      nodes
        .slice(1)
        .map((n) => n.label)
        .join(" → ")
        .slice(0, 48) ||
      "临时乐高工作流";
    return createWorkflowNet(store, {
      name: derivedName,
      description: input.triggerInput ? input.triggerInput.slice(0, 160) : derivedName,
      kind: "run",
      enabled: true,
      threadId: input.threadId ?? null,
      projectId: input.projectId ?? null,
      nodes,
      edges,
      createdBy: "bot",
      initiatorBotId: input.initiatorBotId ?? null,
    });
  }

  if (typeof input.triggerInput === "string" && input.triggerInput.trim()) {
    return generateWorkflowNetFromPrompt(store, {
      prompt: input.triggerInput.trim(),
      threadId: input.threadId ?? null,
      projectId: input.projectId ?? null,
      createdBy: "bot",
      initiatorBotId: input.initiatorBotId ?? null,
    });
  }

  return { ok: false, status: 400, error: "Provide netId, netName, dynamicBlocks, or triggerInput to run a Workflow Net" };
}

export function startWorkflowNetRunAsync(
  store: ThreePaceStore,
  netId: string,
  opts?: WorkflowNetRunOptions,
): { ok: boolean; status?: number; error?: string; async?: boolean; run?: WorkflowNetRun } {
  const net = getWorkflowNet(store, netId);
  if (!net) {
    return { ok: false, status: 404, error: `Workflow Net not found: ${netId}` };
  }
  const snap = store.getSnapshot();
  const threadId =
    (typeof opts?.threadId === "string" && opts.threadId.trim()) ||
    net.threadId ||
    snap.threads[0]?.id ||
    snap.bots[0]?.dmThreadId ||
    "thr_default";

  const now = Date.now();
  const nodeStates: Record<string, WorkflowNetNodeRunState> = {};
  for (const n of net.nodes) {
    nodeStates[n.id] = { status: "pending" };
  }

  const isDryRun = typeof opts?.dryRun === "boolean" ? opts.dryRun : process.env.THREE_PACE_TEST_MODE === "1";
  const run: WorkflowNetRun = {
    id: makeId("wfrun"),
    netId: net.id,
    netName: net.name,
    threadId,
    kind: net.kind,
    status: "running",
    requesterUserId: opts?.requesterUserId ?? snap.me.id,
    requesterName: opts?.requesterName ?? snap.me.name,
    initiatorBotId:
      typeof opts?.initiatorBotId === "string" && opts.initiatorBotId.trim()
        ? opts.initiatorBotId.trim()
        : (net.initiatorBotId ?? null),
    currentNodeId: null,
    pendingGateCardId: null,
    nodeStates,
    outputs: isDryRun ? { __dryRun: "1" } : {},
    startedAt: now,
    finishedAt: null,
    updatedAt: now,
  };

  upsertWorkflowNetRun(store, run, net, isDryRun);

  const incomingTargets = new Set(net.edges.map((e) => e.to));
  const triggerNodes = net.nodes.filter((n) => n.type === "trigger").map((n) => n.id);
  const triggerSet = new Set(triggerNodes);
  const triggerHasOutgoing = net.edges.some((e) => triggerSet.has(e.from));
  const nonTriggerRoots = net.nodes
    .filter((n) => n.type !== "trigger" && !incomingTargets.has(n.id))
    .map((n) => n.id);
  const rootNodes = net.nodes.filter((n) => !incomingTargets.has(n.id)).map((n) => n.id);
  const startNodeIds =
    triggerNodes.length > 0
      ? triggerHasOutgoing
        ? triggerNodes
        : [
            ...triggerNodes,
            ...(nonTriggerRoots.length > 0
              ? nonTriggerRoots
              : net.nodes.filter((n) => n.type !== "trigger").slice(0, 1).map((n) => n.id)),
          ]
      : rootNodes.length > 0
        ? rootNodes
        : net.nodes[0]
          ? [net.nodes[0].id]
          : [];

  const execOpts = {
    dryRun: isDryRun,
    triggerInput: opts?.triggerInput,
    stepCount: 0,
    cwd: opts?.cwd,
    executeAgentNode: opts?.executeAgentNode,
  };

  const initialRunSnapshot = structuredClone(run);
  setImmediate(() => {
    void executeDagFromQueue(store, net, run, startNodeIds, execOpts).catch((err) => {
      const failedAt = Date.now();
      run.status = "failed";
      run.outputs = { ...(run.outputs ?? {}), __error: err instanceof Error ? err.message : String(err) };
      run.finishedAt = failedAt;
      run.updatedAt = failedAt;
      upsertWorkflowNetRun(store, run, net, isDryRun);
    });
  });

  return { ok: true, async: true, run: initialRunSnapshot };
}

export async function startWorkflowNetRun(
  store: ThreePaceStore,
  netId: string,
  opts?: WorkflowNetRunOptions,
): Promise<{ ok: boolean; status?: number; error?: string; async?: boolean; run?: WorkflowNetRun }> {
  const net = getWorkflowNet(store, netId);
  if (!net) {
    return { ok: false, status: 404, error: `Workflow Net not found: ${netId}` };
  }
  const snap = store.getSnapshot();
  const threadId =
    (typeof opts?.threadId === "string" && opts.threadId.trim()) ||
    net.threadId ||
    snap.threads[0]?.id ||
    snap.bots[0]?.dmThreadId ||
    "thr_default";

  const now = Date.now();
  const nodeStates: Record<string, WorkflowNetNodeRunState> = {};
  for (const n of net.nodes) {
    nodeStates[n.id] = { status: "pending" };
  }

  const isDryRun = typeof opts?.dryRun === "boolean" ? opts.dryRun : process.env.THREE_PACE_TEST_MODE === "1";
  const run: WorkflowNetRun = {
    id: makeId("wfrun"),
    netId: net.id,
    netName: net.name,
    threadId,
    kind: net.kind,
    status: "running",
    requesterUserId: opts?.requesterUserId ?? snap.me.id,
    requesterName: opts?.requesterName ?? snap.me.name,
    initiatorBotId:
      typeof opts?.initiatorBotId === "string" && opts.initiatorBotId.trim()
        ? opts.initiatorBotId.trim()
        : (net.initiatorBotId ?? null),
    currentNodeId: null,
    pendingGateCardId: null,
    nodeStates,
    outputs: isDryRun ? { __dryRun: "1" } : {},
    startedAt: now,
    finishedAt: null,
    updatedAt: now,
  };

  upsertWorkflowNetRun(store, run, net, isDryRun);

  const incomingTargets = new Set(net.edges.map((e) => e.to));
  const triggerNodes = net.nodes.filter((n) => n.type === "trigger").map((n) => n.id);
  const triggerSet = new Set(triggerNodes);
  const triggerHasOutgoing = net.edges.some((e) => triggerSet.has(e.from));
  const nonTriggerRoots = net.nodes
    .filter((n) => n.type !== "trigger" && !incomingTargets.has(n.id))
    .map((n) => n.id);
  const rootNodes = net.nodes.filter((n) => !incomingTargets.has(n.id)).map((n) => n.id);
  const startNodeIds =
    triggerNodes.length > 0
      ? triggerHasOutgoing
        ? triggerNodes
        : [
            ...triggerNodes,
            ...(nonTriggerRoots.length > 0
              ? nonTriggerRoots
              : net.nodes.filter((n) => n.type !== "trigger").slice(0, 1).map((n) => n.id)),
          ]
      : rootNodes.length > 0
        ? rootNodes
        : net.nodes[0]
          ? [net.nodes[0].id]
          : [];

  const execOpts = {
    dryRun: isDryRun,
    triggerInput: opts?.triggerInput,
    stepCount: 0,
    cwd: opts?.cwd,
    executeAgentNode: opts?.executeAgentNode,
  };

  if (opts?.async === true && opts?.dryRun !== true) {
    const initialRunSnapshot = structuredClone(run);
    setImmediate(() => {
      void executeDagFromQueue(store, net, run, startNodeIds, execOpts).catch((err) => {
        const failedAt = Date.now();
        run.status = "failed";
        run.outputs = { ...(run.outputs ?? {}), __error: err instanceof Error ? err.message : String(err) };
        run.finishedAt = failedAt;
        run.updatedAt = failedAt;
        upsertWorkflowNetRun(store, run, net, isDryRun);
      });
    });
    return { ok: true, async: true, run: initialRunSnapshot };
  }

  const finalRun = await executeDagFromQueue(store, net, run, startNodeIds, execOpts);
  return { ok: true, run: finalRun };
}

export async function startEphemeralWorkflowNetRun(
  store: ThreePaceStore,
  input: {
    name?: string;
    description?: string;
    nodes: unknown;
    edges?: unknown;
    threadId?: string | null;
    projectId?: string | null;
    createdBy?: "user" | "bot";
    initiatorBotId?: string | null;
  },
  opts?: WorkflowNetRunOptions,
): Promise<{
  ok: boolean;
  status?: number;
  error?: string;
  async?: boolean;
  netId?: string;
  netName?: string;
  run?: WorkflowNetRun;
}> {
  const expanded = expandModularLanesInput(input.nodes, input.edges, input.name);
  if (expanded.error) {
    return { ok: false, status: 400, error: expanded.error };
  }
  const sanitizedNodes = sanitizeNodes(expanded.nodes);
  if (sanitizedNodes.length === 0) {
    return { ok: false, status: 400, error: "Ephemeral Workflow Net requires at least one node" };
  }
  const hadTrigger = sanitizedNodes.some((n) => n.type === "trigger");
  const nodes: WorkflowNetNode[] = hadTrigger
    ? sanitizedNodes
    : [
        {
          id: "n_trigger",
          type: "trigger",
          label: "手动启动",
          x: 60,
          y: 140,
          config: { triggerKind: "manual" },
        },
        ...sanitizedNodes,
      ];
  let edges = sanitizeEdges(expanded.edges);
  if (edges.length === 0 && nodes.length >= 2) {
    edges = [];
    for (let i = 1; i < nodes.length; i += 1) {
      edges.push({ id: `e_${i}`, from: nodes[i - 1]!.id, to: nodes[i]!.id });
    }
  } else if (!hadTrigger && edges.length > 0) {
    // Auto-connect prepended n_trigger to all non-trigger root nodes so they never stay pending!
    const hasTriggerEdge = edges.some((e) => e.from === "n_trigger");
    if (!hasTriggerEdge) {
      const incoming = new Set(edges.map((e) => e.to));
      const rootNonTriggers = sanitizedNodes.filter((n) => !incoming.has(n.id));
      const targets = rootNonTriggers.length > 0 ? rootNonTriggers : sanitizedNodes.slice(0, 1);
      for (let i = 0; i < targets.length; i += 1) {
        edges.unshift({ id: `e_trig_${i + 1}`, from: "n_trigger", to: targets[i]!.id });
      }
    }
  }
  const now = Date.now();
  const netName =
    (typeof expanded.name === "string" && expanded.name.trim()) ||
    (typeof input.name === "string" && input.name.trim()) ||
    nodes
      .filter((n) => n.type !== "trigger")
      .map((n) => n.label)
      .join(" → ")
      .slice(0, 60) ||
    "临时工作流";
  const ephemeralNet: WorkflowNetDefinition = {
    id: makeId("wfeph"),
    name: netName,
    ...(typeof input.description === "string" && input.description.trim()
      ? { description: input.description.trim() }
      : {}),
    kind: "run",
    enabled: true,
    builtIn: false,
    threadId:
      typeof input.threadId === "string" && input.threadId.trim()
        ? input.threadId.trim()
        : typeof opts?.threadId === "string" && opts.threadId.trim()
          ? opts.threadId.trim()
          : null,
    projectId: typeof input.projectId === "string" && input.projectId.trim() ? input.projectId.trim() : null,
    nodes,
    edges,
    createdBy: input.createdBy === "bot" ? "bot" : "user",
    initiatorBotId:
      typeof input.initiatorBotId === "string" && input.initiatorBotId.trim()
        ? input.initiatorBotId.trim()
        : typeof opts?.initiatorBotId === "string" && opts.initiatorBotId.trim()
          ? opts.initiatorBotId.trim()
          : null,
    createdAt: now,
    updatedAt: now,
  };
  // Keep out of snap.workflowNets while persisting ephemeral definition for restart recovery
  registerEphemeralWorkflowNet(store, ephemeralNet);
  const runRes = await startWorkflowNetRun(store, ephemeralNet.id, {
    ...opts,
    threadId: opts?.threadId ?? ephemeralNet.threadId,
    initiatorBotId: opts?.initiatorBotId ?? ephemeralNet.initiatorBotId ?? null,
  });
  return {
    ...runRes,
    netId: ephemeralNet.id,
    netName: ephemeralNet.name,
  };
}

export async function resolveWorkflowNetGate(
  store: ThreePaceStore,
  runId: string,
  body: {
    decision: "approve" | "reject";
    comment?: string;
    cwd?: string;
    dryRun?: boolean;
    executeAgentNode?: WorkflowNetAgentExecutor;
  },
): Promise<{ ok: boolean; status?: number; error?: string; run?: WorkflowNetRun }> {
  const run = getWorkflowNetRun(store, runId);
  if (!run) return { ok: false, status: 404, error: `Workflow Net run not found: ${runId}` };
  if (run.status !== "waiting_gate") {
    return { ok: false, status: 400, error: `Run ${runId} is not waiting at a gate (status: ${run.status})` };
  }
  const net = getWorkflowNet(store, run.netId);
  if (!net) return { ok: false, status: 404, error: `Workflow Net not found: ${run.netId}` };

  run.outputs = run.outputs ?? {};

  const gateNodeId =
    run.currentNodeId ||
    Object.entries(run.nodeStates).find(([, st]) => st.status === "waiting_gate")?.[0] ||
    null;
  const gateNode = gateNodeId ? net.nodes.find((n) => n.id === gateNodeId) ?? null : null;

  const decision = body.decision === "reject" ? "reject" : "approve";
  const comment = typeof body.comment === "string" ? body.comment.trim() : "";

  if (run.pendingGateCardId) {
    resolveActionCardStatusInStore(
      store,
      run.pendingGateCardId,
      decision === "approve" ? "approved_once" : "denied",
    );
    run.pendingGateCardId = null;
  }

  const now = Date.now();
  if (decision === "approve") {
    const gateOutput = comment ? `已审批通过：${comment}` : "已审批通过";
    if (gateNode) {
      run.outputs[`__approved:${gateNode.id}`] = "1";
      if (gateNode.type === "gate") {
        run.outputs[gateNode.id] = gateOutput;
      }
      const preservedOutput =
        gateNode.type === "gate"
          ? gateOutput
          : run.nodeStates[gateNode.id]?.output ?? run.outputs[gateNode.id] ?? gateOutput;
      run.nodeStates[gateNode.id] = {
        ...run.nodeStates[gateNode.id],
        status: "done",
        output: preservedOutput,
        finishedAt: now,
      };
    }
    run.status = "running";
    upsertWorkflowNetRun(store, run, net);

    const nextNodeIds = gateNode
      ? net.edges.filter((e) => e.from === gateNode.id).map((e) => e.to)
      : [];
    const resumed = await executeDagFromQueue(store, net, run, nextNodeIds, {
      dryRun: typeof body.dryRun === "boolean" ? body.dryRun : process.env.THREE_PACE_TEST_MODE === "1",
      stepCount: Object.values(run.nodeStates).filter((s) => s.status === "done").length,
      prevOutput: run.contextSummary,
      cwd: body.cwd,
      executeAgentNode: body.executeAgentNode,
    });
    return { ok: true, run: resumed };
  }

  // Reject path
  const rejectTarget = gateNode?.config.rejectTargetNodeId?.trim() || null;
  if (gateNode) {
    const rejectOutput = comment ? `审批驳回：${comment}` : "审批驳回";
    run.outputs[gateNode.id] = rejectOutput;
    run.nodeStates[gateNode.id] = {
      ...run.nodeStates[gateNode.id],
      status: "skipped",
      output: rejectOutput,
      finishedAt: now,
    };
  }
  if (rejectTarget && net.nodes.some((n) => n.id === rejectTarget)) {
    run.status = "running";
    upsertWorkflowNetRun(store, run);
    const completedSoFar = Object.values(run.nodeStates).filter(
      (s) => s.status === "done" || s.status === "skipped",
    ).length;
    const resumed = await executeDagFromQueue(store, net, run, [rejectTarget], {
      dryRun: typeof body.dryRun === "boolean" ? body.dryRun : process.env.THREE_PACE_TEST_MODE === "1",
      stepCount: completedSoFar,
      prevOutput: run.contextSummary,
      cwd: body.cwd,
      executeAgentNode: body.executeAgentNode,
    });
    return { ok: true, run: resumed };
  }

  run.status = "cancelled";
  run.currentNodeId = null;
  run.finishedAt = now;
  upsertWorkflowNetRun(store, run);
  return { ok: true, run };
}

export async function resumeWorkflowNetRun(
  store: ThreePaceStore,
  runId: string,
  opts?: {
    decision?: "approve" | "reject";
    comment?: string;
    cwd?: string;
    executeAgentNode?: WorkflowNetAgentExecutor;
  },
): Promise<{ ok: boolean; status?: number; error?: string; run?: WorkflowNetRun }> {
  return await resolveWorkflowNetGate(store, runId, {
    decision: opts?.decision === "reject" ? "reject" : "approve",
    comment: opts?.comment,
    cwd: opts?.cwd,
    executeAgentNode: opts?.executeAgentNode,
  });
}

function collectRemotePeerBotIdsForRun(store: ThreePaceStore, run: WorkflowNetRun): string[] {
  const snap = store.getSnapshot();
  const meId = snap.me?.id;
  const remoteBotIds = new Set<string>();
  const addIfRemote = (bot: Bot | null | undefined) => {
    if (bot && isRemotePeerBot(bot, meId)) {
      remoteBotIds.add(bot.id);
    }
  };
  const addByIdOrName = (botId?: string | null, botName?: string | null) => {
    if (botId) {
      addIfRemote(snap.bots.find((b) => b.id === botId));
    }
    if (botName) {
      const lower = botName.trim().toLowerCase();
      if (lower) {
        addIfRemote(snap.bots.find((b) => b.name.trim().toLowerCase() === lower));
      }
    }
  };

  if (run.initiatorBotId) {
    addByIdOrName(run.initiatorBotId, null);
  }

  const net = getWorkflowNet(store, run.netId);
  if (net) {
    for (const node of net.nodes) {
      const nodeState = run.nodeStates?.[node.id];
      const wasWoken =
        nodeState?.status === "running" ||
        nodeState?.status === "waiting_gate" ||
        (run.currentNodeId !== null && run.currentNodeId === node.id);
      if (!wasWoken && nodeState?.status !== "done") continue;
      addByIdOrName(node.config.botId, node.config.botName);
      if (Array.isArray(node.config.branches)) {
        for (const branch of node.config.branches) {
          addByIdOrName(branch.botId, branch.botName);
        }
      }
    }
  }

  if (run.threadId) {
    const wfCardMsg = (snap.messagesByThread[run.threadId] ?? []).find(
      (m) => m.id === `msg_wfcard_${run.id}`,
    );
    if (wfCardMsg?.liveTaskCard) {
      addByIdOrName(wfCardMsg.liveTaskCard.leadBotId, null);
      for (const step of wfCardMsg.liveTaskCard.steps ?? []) {
        addByIdOrName(null, step.assigneeName);
      }
    }
    for (const bot of snap.bots) {
      if (!isRemotePeerBot(bot, meId)) continue;
      const isBusyInRunThread =
        bot.activeThreadId === run.threadId &&
        (bot.busy === true || (bot.turnPhase !== undefined && bot.turnPhase !== "idle"));
      if (isBusyInRunThread) {
        remoteBotIds.add(bot.id);
      }
    }
  }

  return Array.from(remoteBotIds);
}

export function cancelWorkflowNetRun(
  store: ThreePaceStore,
  runId: string,
  opts?: {
    p2pSync?: { stopRemoteBotTurn: (botId: string) => Promise<unknown> | unknown } | null;
  },
): { ok: boolean; status?: number; error?: string; run?: WorkflowNetRun; remoteStoppedBotIds?: string[] } {
  const run = getWorkflowNetRun(store, runId);
  if (!run) return { ok: false, status: 404, error: `Workflow Net run not found: ${runId}` };
  const remoteBotIds = collectRemotePeerBotIdsForRun(store, run);
  if (run.pendingGateCardId) {
    resolveActionCardStatusInStore(store, run.pendingGateCardId, "denied");
    run.pendingGateCardId = null;
  }
  run.status = "cancelled";
  run.currentNodeId = null;
  run.finishedAt = Date.now();
  upsertWorkflowNetRun(store, run);

  const stopRemoteBot: WorkflowRemoteBotStopper | undefined = opts?.p2pSync
    ? (botId: string) => opts.p2pSync!.stopRemoteBotTurn(botId)
    : workflowRemoteBotStoppers.get(store);
  if (stopRemoteBot && remoteBotIds.length > 0) {
    for (const remoteBotId of remoteBotIds) {
      try {
        void Promise.resolve(stopRemoteBot(remoteBotId)).catch(() => {});
      } catch {
        // Best-effort remote bot stop must never block local cancellation
      }
    }
  }

  return {
    ok: true,
    run,
    ...(remoteBotIds.length > 0 ? { remoteStoppedBotIds: remoteBotIds } : {}),
  };
}

export interface ResumeInterruptedWorkflowNetOptions {
  delayMs?: number;
  dryRun?: boolean;
  async?: boolean;
  force?: boolean;
  resolveCwd?: (threadId: string) => string | undefined;
  resolveExecutor?: (dryRun: boolean) => WorkflowNetAgentExecutor | undefined;
  executeAgentNode?: WorkflowNetAgentExecutor;
}

export interface ResumeInterruptedWorkflowNetResult {
  resumedRunIds: string[];
  finalizedRunIds: string[];
  skippedRunIds: string[];
  promise: Promise<void>;
}

export function stopWorkflowNetResumeTimers(): void {
  for (const timer of WORKFLOW_NET_RESUME_TIMERS) {
    clearTimeout(timer);
  }
  WORKFLOW_NET_RESUME_TIMERS.clear();
}

/**
 * Boot-time idempotent recovery hook: finds any persisted WorkflowNetRun stuck in
 * `status === "running"` after a server restart/reboot and cleanly resumes or advances it
 * through the DAG engine. Never touches completed / cancelled / failed / waiting_gate runs.
 */
export function resumeInterruptedWorkflowNetRuns(
  store: ThreePaceStore,
  opts?: ResumeInterruptedWorkflowNetOptions,
): ResumeInterruptedWorkflowNetResult {
  const resumedRunIds: string[] = [];
  const finalizedRunIds: string[] = [];
  const skippedRunIds: string[] = [];

  if (process.env.THREE_PACE_DISABLE_AUTO_RESUME === "1" && opts?.force !== true) {
    return { resumedRunIds, finalizedRunIds, skippedRunIds, promise: Promise.resolve() };
  }

  const runs = loadWorkflowNetRuns(store);
  const workItems: Array<{
    run: WorkflowNetRun;
    net: WorkflowNetDefinition;
    queue: string[];
    isDryRun: boolean;
  }> = [];

  const now = Date.now();
  for (const rawRun of runs) {
    if (rawRun.status !== "running") {
      skippedRunIds.push(rawRun.id);
      continue;
    }
    if (ACTIVE_WORKFLOW_NET_RUN_IDS.has(rawRun.id)) {
      skippedRunIds.push(rawRun.id);
      continue;
    }
    const net = getWorkflowNet(store, rawRun.netId);
    if (!net) {
      skippedRunIds.push(rawRun.id);
      continue;
    }

    const run: WorkflowNetRun = structuredClone(rawRun);
    run.outputs = run.outputs ?? {};
    run.nodeStates = run.nodeStates ?? {};
    const isDryRun =
      typeof opts?.dryRun === "boolean"
        ? opts.dryRun
        : run.outputs["__dryRun"] === "1" || process.env.THREE_PACE_TEST_MODE === "1";

    const runningNodeIds = net.nodes
      .filter((n) => run.nodeStates[n.id]?.status === "running")
      .map((n) => n.id);

    const queue: string[] = [];
    const seen = new Set<string>();
    const enqueue = (id: string) => {
      if (!seen.has(id)) {
        seen.add(id);
        queue.push(id);
      }
    };

    if (runningNodeIds.length > 0) {
      for (const nodeId of runningNodeIds) {
        const node = net.nodes.find((n) => n.id === nodeId);
        if (!node) continue;
        // If a parallel node was running when interrupted, check whether all of its branches
        // had already finished before restart — if so, finalize it and advance downstream!
        const branches = Array.isArray(node.config.branches) ? node.config.branches : [];
        const allBranchesDone =
          node.type === "parallel" &&
          branches.length > 0 &&
          branches.every((br) => run.outputs![`__branchStatus:${node.id}:${br.id}`] === "done");
        if (allBranchesDone) {
          const existingOut = (run.outputs[node.id] ?? "").trim();
          const reconstructed =
            existingOut ||
            `并行完成 (${branches.length} 分支):\n${branches
              .map((br) => {
                const botName = run.outputs![`__branchBot:${node.id}:${br.id}`] || br.botName || br.label;
                const access = br.access === "read" ? "read" : "write";
                const brOut = (run.outputs![`__branchOut:${node.id}:${br.id}`] ?? "").trim();
                return `- [${botName} · ${access}] ${br.label}: ${brOut}`;
              })
              .join("\n")}`;
          run.outputs[node.id] = reconstructed;
          run.contextSummary = reconstructed;
          run.nodeStates[node.id] = {
            ...run.nodeStates[node.id],
            status: "done",
            output: reconstructed,
            finishedAt: now,
          };
          upsertWorkflowNetRun(store, run, net, isDryRun);
          const outgoing = net.edges.filter((e) => e.from === node.id && e.condition !== "on_error");
          for (const edge of outgoing) {
            const targetState = run.nodeStates[edge.to]?.status;
            if (!targetState || targetState === "pending") {
              enqueue(edge.to);
            }
          }
        } else {
          enqueue(node.id);
        }
      }
    } else {
      // No node marked "running": find pending nodes whose incoming predecessors are all done/skipped
      const incomingByTarget = new Map<string, string[]>();
      for (const edge of net.edges) {
        if (edge.condition === "on_error") continue;
        const list = incomingByTarget.get(edge.to) ?? [];
        list.push(edge.from);
        incomingByTarget.set(edge.to, list);
      }
      for (const node of net.nodes) {
        const st = run.nodeStates[node.id]?.status;
        if (st && st !== "pending") continue;
        const preds = incomingByTarget.get(node.id) ?? [];
        const allPredsDone = preds.every((pid) => {
          const ps = run.nodeStates[pid]?.status;
          return ps === "done" || ps === "skipped";
        });
        if (allPredsDone) {
          enqueue(node.id);
        }
      }
    }

    if (queue.length === 0) {
      // Every reachable node is already done/skipped — cleanly finalize the run
      run.status = "completed";
      run.currentNodeId = null;
      run.finishedAt = now;
      run.updatedAt = now;
      upsertWorkflowNetRun(store, run, net, isDryRun);
      finalizedRunIds.push(run.id);
      continue;
    }

    resumedRunIds.push(run.id);
    workItems.push({ run, net, queue, isDryRun });
  }

  if (workItems.length === 0) {
    return { resumedRunIds, finalizedRunIds, skippedRunIds, promise: Promise.resolve() };
  }

  const executeAll = async () => {
    await Promise.all(
      workItems.map(async ({ run, net, queue, isDryRun }) => {
        if (ACTIVE_WORKFLOW_NET_RUN_IDS.has(run.id)) return;
        const completedSoFar = Object.values(run.nodeStates).filter(
          (s) => s.status === "done" || s.status === "skipped",
        ).length;
        const executor = opts?.executeAgentNode ?? opts?.resolveExecutor?.(isDryRun);
        const cwd = opts?.resolveCwd?.(run.threadId);
        try {
          await executeDagFromQueue(store, net, run, queue, {
            dryRun: isDryRun,
            stepCount: completedSoFar,
            prevOutput: run.contextSummary,
            cwd,
            executeAgentNode: executor,
          });
        } catch (err) {
          const failedAt = Date.now();
          run.status = "failed";
          run.currentNodeId = null;
          run.outputs = { ...(run.outputs ?? {}), __error: err instanceof Error ? err.message : String(err) };
          run.finishedAt = failedAt;
          run.updatedAt = failedAt;
          upsertWorkflowNetRun(store, run, net, isDryRun);
        }
      }),
    );
  };

  if (opts?.async === false) {
    const promise = executeAll();
    return { resumedRunIds, finalizedRunIds, skippedRunIds, promise };
  }

  const delayMs = typeof opts?.delayMs === "number" && opts.delayMs > 0 ? opts.delayMs : 0;
  const promise = new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      WORKFLOW_NET_RESUME_TIMERS.delete(timer);
      void executeAll().finally(resolve);
    }, delayMs);
    if (typeof timer.unref === "function") timer.unref();
    WORKFLOW_NET_RESUME_TIMERS.add(timer);
  });

  return { resumedRunIds, finalizedRunIds, skippedRunIds, promise };
}

// ── Distill Thread History into Reusable Workflow Net ("沉淀为工作流") ─────────

export function distillWorkflowNetFromThread(
  store: ThreePaceStore,
  input: {
    threadId: string;
    name?: string;
    hint?: string;
  },
): { ok: boolean; status?: number; error?: string; net?: WorkflowNetDefinition } {
  const threadId = typeof input.threadId === "string" ? input.threadId.trim() : "";
  if (!threadId) {
    return { ok: false, status: 400, error: "threadId is required to distill a Workflow Net" };
  }

  const snap = store.getSnapshot();
  const thread = snap.threads.find((t) => t.id === threadId);
  const recentMsgs = (snap.messagesByThread[threadId] ?? []).slice(-40);
  const threadTasks = (snap.taskLines ?? []).filter((t) => t.threadId === threadId).slice(0, 6);
  const threadRuns = listWorkflowNetRuns(store, { threadId }).slice(0, 3);
  if (!thread && recentMsgs.length === 0 && threadTasks.length === 0 && threadRuns.length === 0) {
    return { ok: false, status: 404, error: `Thread not found: ${threadId}` };
  }

  const group =
    thread?.kind === "group"
      ? snap.groups.find((g) => g.id === thread.targetId || g.threadId === threadId)
      : snap.groups.find((g) => g.threadId === threadId);
  const threadTitle = thread?.title || group?.name || threadRuns[0]?.netName || "会话";
  const hint = typeof input.hint === "string" ? input.hint.trim() : "";

  // Collect participating bots in chronological order of appearance
  const seenBotIds = new Set<string>();
  const participantBots: Bot[] = [];
  const pushBotById = (botId?: string | null) => {
    if (!botId || seenBotIds.has(botId)) return;
    const found = snap.bots.find((b) => b.id === botId && isLocalOwnedBot(b, snap.me?.id));
    if (found) {
      seenBotIds.add(found.id);
      participantBots.push(found);
    }
  };
  for (const m of recentMsgs) {
    if (m.role === "bot" && m.senderBotId) pushBotById(m.senderBotId);
  }
  for (const tl of threadTasks) {
    pushBotById(tl.leadBotId);
    for (const sub of tl.subagents ?? []) pushBotById(sub.botId);
  }
  if (group) {
    for (const bid of group.memberBotIds ?? []) pushBotById(bid);
  }
  const firstLocalBot = snap.bots.find((b) => isLocalOwnedBot(b, snap.me?.id));
  if (participantBots.length === 0 && firstLocalBot) {
    participantBots.push(firstLocalBot);
  }

  const userGoalSummary =
    recentMsgs
      .filter((m) => m.role === "user" && m.text.trim().length > 0)
      .slice(-3)
      .map((m) => m.text.trim().replace(/\s+/g, " "))
      .join(" / ")
      .slice(0, 180) ||
    hint ||
    threadTitle;

  const hadParallelWork =
    threadTasks.some(
      (t) =>
        t.liveTaskCard?.mode === "parallel" ||
        (t.liveTaskCard?.workers?.length ?? 0) >= 2 ||
        (t.subagents?.length ?? 0) >= 2,
    ) ||
    participantBots.length >= 2 ||
    /并行|分头|parallel/i.test(hint);

  const hadApprovalGate =
    recentMsgs.some((m) => Boolean(m.actionCard)) ||
    threadRuns.some((r) => Object.values(r.nodeStates).some((st) => st.output?.includes("审批"))) ||
    /审批|确认|gate|approve/i.test(hint);

  const hadWriteStep =
    recentMsgs.some((m) => (m.reviewDiffIds?.length ?? 0) > 0) ||
    recentMsgs.some((m) => /修改|实现|修复|写代码|落盘|提交|PR|Diff/i.test(m.text)) ||
    /修改|实现|落地|写代码|write|tdd/i.test(hint);

  const hadReviewStep =
    recentMsgs.some((m) => /终审|验收|审查|review|测试通过/i.test(m.text)) ||
    /终审|验收|审查|review/i.test(hint);

  const primaryBot = participantBots[0] ?? null;
  const secondaryBot = participantBots[1] ?? null;

  const nodes: WorkflowNetNode[] = [
    {
      id: "n_trigger",
      type: "trigger",
      label: "手动启动",
      x: 60,
      y: 140,
      config: { triggerKind: "manual" },
    },
    {
      id: "n_design",
      type: "agent",
      label: primaryBot ? `${primaryBot.name} · 调研与方案设计` : "调研与方案设计",
      x: 300,
      y: 140,
      config: {
        botId: primaryBot?.id ?? null,
        botName: primaryBot?.name ?? null,
        access: "read",
        instruction: `基于会话经验先只读分析并输出清晰方案：${userGoalSummary}`,
      },
    },
  ];

  if (hadParallelWork && hadWriteStep) {
    const branchBots =
      participantBots.length >= 2 ? participantBots.slice(0, 3) : [primaryBot, secondaryBot];
    nodes.push({
      id: "n_parallel",
      type: "parallel",
      label: "并行协作实施",
      x: 540,
      y: 140,
      config: {
        tddMode: /tdd|测试先行/i.test(hint),
        branches: branchBots.map((b, idx) => ({
          id: `b_distill_${idx + 1}`,
          label: b ? `${b.name} · 实施分支 ${idx + 1}` : `实施分支 ${idx + 1}`,
          botId: b?.id ?? null,
          botName: b?.name ?? null,
          access: "write",
          instruction: `按前置设计方案落地子任务 ${idx + 1}：\n{{n_design.output}}`,
        })),
      },
    });
  } else if (hadWriteStep) {
    nodes.push({
      id: "n_execute",
      type: "agent",
      label: (secondaryBot ?? primaryBot)
        ? `${(secondaryBot ?? primaryBot)!.name} · 方案落地执行`
        : "方案落地执行",
      x: 540,
      y: 140,
      config: {
        botId: (secondaryBot ?? primaryBot)?.id ?? null,
        botName: (secondaryBot ?? primaryBot)?.name ?? null,
        access: "write",
        instruction: `严格按照设计方案实施并验证：\n{{n_design.output}}`,
      },
    });
  }

  if (hadReviewStep) {
    const reviewerBot = primaryBot ?? secondaryBot;
    nodes.push({
      id: "n_review",
      type: "agent",
      label: reviewerBot ? `${reviewerBot.name} · 验收终审` : "验收终审",
      x: 0,
      y: 140,
      config: {
        botId: reviewerBot?.id ?? null,
        botName: reviewerBot?.name ?? null,
        access: "read",
        instruction: "对前序产出执行只读终审、边界检查与验收总结：\n{{prev.output}}",
      },
    });
  }

  if (hadApprovalGate) {
    nodes.push({
      id: "n_gate",
      type: "gate",
      label: "最终确认收口",
      x: 0,
      y: 140,
      config: { approverKind: "requester" },
    });
  }

  // Ensure at least 3 meaningful nodes (trigger + design + post/execute) even on sparse threads
  if (nodes.length < 3) {
    nodes.push({
      id: "n_deliver",
      type: "action",
      label: "汇总结果发回会话",
      x: 0,
      y: 140,
      config: {
        actionKind: "post_message",
        targetThreadId: threadId,
        messageTemplate: "沉淀工作流执行完成：\n{{prev.output}}",
      },
    });
  }

  const edges: WorkflowNetEdge[] = [];
  for (let i = 0; i < nodes.length; i++) {
    nodes[i]!.x = 60 + i * 240;
    nodes[i]!.y = 140;
    if (i > 0) {
      edges.push({
        id: `e_${i}`,
        from: nodes[i - 1]!.id,
        to: nodes[i]!.id,
      });
    }
  }

  const derivedName =
    (typeof input.name === "string" && input.name.trim()) ||
    `${threadTitle} · 沉淀工作流`;

  return createWorkflowNet(store, {
    name: derivedName,
    description: hint
      ? `从会话「${threadTitle}」沉淀：${hint}`
      : `从会话「${threadTitle}」的真实协作流程自动沉淀（${nodes.length} 个节点）`,
    kind: "run",
    enabled: true,
    threadId,
    projectId: thread?.projectId ?? group?.projectId ?? null,
    nodes,
    edges,
    createdBy: "user",
  });
}
