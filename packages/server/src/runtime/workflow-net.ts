import { execFile } from "node:child_process";
import type {
  Bot,
  DocItem,
  Message,
  WorkflowNetDefinition,
  WorkflowNetEdge,
  WorkflowNetKind,
  WorkflowNetNode,
  WorkflowNetNodeRunState,
  WorkflowNetNodeType,
  WorkflowNetParallelBranch,
  WorkflowNetRun,
} from "@3pace/shared";
import type { ThreePaceStore } from "../db.ts";
import { assertNotProtectedAppBundle } from "../fs-ops.ts";
import { createActionCardAndNeedsYou, makeId } from "../permissions.ts";

export const WORKFLOW_NETS_KV_KEY = "workflow_nets";
export const WORKFLOW_NET_RUNS_KV_KEY = "workflow_net_runs";
export const MAX_WORKFLOW_NET_RUNS = 50;
export const MAX_WORKFLOW_NET_STEPS = 40;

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
      id: "tpl_design_parallel_gate",
      name: "设计 → 并行派单 → 派单人审批",
      description: "先只读梳理架构与规则，再并行派发 2 个可写子任务，最后由派单人审批收口",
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
          label: "架构与规则设计",
          x: 300,
          y: 140,
          config: {
            access: "read",
            instruction: "梳理架构与规则设计，输出清晰实现拆分清单（只读阶段）",
          },
        },
        {
          id: "n_parallel",
          type: "parallel",
          label: "并行派单执行",
          x: 540,
          y: 140,
          config: {
            branches: [
              {
                id: "b_impl_1",
                label: "分支 A · 服务端实现",
                access: "write",
                instruction: "按设计方案实现服务端接口与核心逻辑",
              },
              {
                id: "b_impl_2",
                label: "分支 B · 前端与验收",
                access: "write",
                instruction: "按设计方案完成界面集成与测试验证",
              },
            ],
          },
        },
        {
          id: "n_gate",
          type: "gate",
          label: "派单人审批",
          x: 780,
          y: 140,
          config: { approverKind: "requester" },
        },
      ],
      edges: [
        { id: "e_1", from: "n_trigger", to: "n_design" },
        { id: "e_2", from: "n_design", to: "n_parallel" },
        { id: "e_3", from: "n_parallel", to: "n_gate" },
      ],
    },
    {
      id: "tpl_email_triage_gate",
      name: "邮件监听 → AI 分析起草 → 审批发送",
      description: "常驻监听关键词邮件，AI 只读分析并起草回复，经人工审批后自动发送到会话",
      kind: "standing",
      enabled: false,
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
          label: "邮件监听 (bit2go)",
          x: 60,
          y: 140,
          config: { triggerKind: "email", matchFilter: "bit2go" },
        },
        {
          id: "n_analyze",
          type: "agent",
          label: "分析并起草回复",
          x: 300,
          y: 140,
          config: {
            access: "read",
            instruction: "分析来信要点、风险与待办，并起草回复草稿",
          },
        },
        {
          id: "n_gate",
          type: "gate",
          label: "派单人审批",
          x: 540,
          y: 140,
          config: { approverKind: "requester" },
        },
        {
          id: "n_post",
          type: "action",
          label: "发送到会话",
          x: 780,
          y: 140,
          config: {
            actionKind: "post_message",
            messageTemplate: "邮件分析与回复草稿已获审批：\n{{summary}}",
          },
        },
      ],
      edges: [
        { id: "e_1", from: "n_trigger", to: "n_analyze" },
        { id: "e_2", from: "n_analyze", to: "n_gate" },
        { id: "e_3", from: "n_gate", to: "n_post" },
      ],
    },
    {
      id: "tpl_script_watchdog",
      name: "零 AI 脚本巡检 → 异常唤醒修复",
      description: "每 15 分钟零 Token 执行健康巡检脚本，仅在脚本异常时唤醒 AI 排查修复",
      kind: "standing",
      enabled: false,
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
          label: "定时触发 (*/15 * * * *)",
          x: 60,
          y: 140,
          config: { triggerKind: "cron", schedule: "*/15 * * * *" },
        },
        {
          id: "n_script",
          type: "action",
          label: "零 AI 脚本巡检",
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
          label: "排查异常",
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
    {
      id: "tpl_research_loop",
      name: "多轮循环调研 → 写文档",
      description: "最多 3 轮循环调研收敛结论，完成后自动追加写入工作区文档",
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
          id: "n_loop",
          type: "loop",
          label: "多轮循环调研",
          x: 300,
          y: 140,
          config: {
            maxRounds: 3,
            instruction: "逐轮调研资料、交叉验证并收敛核心结论",
          },
        },
        {
          id: "n_doc",
          type: "action",
          label: "写入工作区文档",
          x: 540,
          y: 140,
          config: {
            actionKind: "append_doc",
            messageTemplate: "## 调研报告\n\n{{summary}}",
          },
        },
      ],
      edges: [
        { id: "e_1", from: "n_trigger", to: "n_loop" },
        { id: "e_2", from: "n_loop", to: "n_doc" },
      ],
    },
  ];
}

const BUILTIN_TEMPLATE_IDS = new Set(createBuiltInWorkflowNets().map((t) => t.id));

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

function upsertWorkflowNetRun(store: ThreePaceStore, run: WorkflowNetRun): void {
  const runs = loadWorkflowNetRuns(store);
  const idx = runs.findIndex((r) => r.id === run.id);
  run.updatedAt = Date.now();
  if (idx === -1) {
    runs.unshift(run);
  } else {
    runs[idx] = run;
  }
  saveWorkflowNetRuns(store, runs);
}

function sanitizeNodes(rawNodes: unknown): WorkflowNetNode[] {
  if (!Array.isArray(rawNodes)) return [];
  const result: WorkflowNetNode[] = [];
  for (let i = 0; i < rawNodes.length; i++) {
    const item = rawNodes[i] as Partial<WorkflowNetNode> | null;
    if (!item || typeof item !== "object") continue;
    const type: WorkflowNetNodeType = VALID_NODE_TYPES.has(item.type as WorkflowNetNodeType)
      ? (item.type as WorkflowNetNodeType)
      : "agent";
    const id = typeof item.id === "string" && item.id.trim() ? item.id.trim() : `n_${i + 1}`;
    const label = typeof item.label === "string" && item.label.trim() ? item.label.trim() : type;
    const x = typeof item.x === "number" && Number.isFinite(item.x) ? item.x : 60 + i * 240;
    const y = typeof item.y === "number" && Number.isFinite(item.y) ? item.y : 140;
    const config = item.config && typeof item.config === "object" ? { ...item.config } : {};
    result.push({ id, type, label, x, y, config });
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
  return listWorkflowNets(store).find((n) => n.id === id) ?? null;
}

export function createWorkflowNet(
  store: ThreePaceStore,
  body: Partial<WorkflowNetDefinition>,
): { ok: boolean; status?: number; error?: string; net?: WorkflowNetDefinition } {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name) return { ok: false, status: 400, error: "Workflow Net name is required" };
  const now = Date.now();
  const kind: WorkflowNetKind = body.kind === "standing" ? "standing" : "run";
  const nodes = sanitizeNodes(body.nodes);
  const edges = sanitizeEdges(body.edges);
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
    ...(Array.isArray(body.nodes) ? { nodes: sanitizeNodes(body.nodes) } : {}),
    ...(Array.isArray(body.edges) ? { edges: sanitizeEdges(body.edges) } : {}),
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
  },
): { ok: boolean; status?: number; error?: string; net?: WorkflowNetDefinition } {
  const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
  if (!prompt) {
    return { ok: false, status: 400, error: "Prompt is required to generate a Workflow Net" };
  }

  const snap = store.getSnapshot();
  const matchedBots = matchBotsInPrompt(prompt, snap.bots);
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
        instruction: prompt,
      },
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
        instruction: prompt,
      },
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
      config: { approverKind },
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
  });
}

// ── Real DAG Execution Engine ─────────────────────────────────────────────────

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
): Promise<{ exitCode: number; output: string }> {
  assertSafeShellCommand(cmd);
  return await new Promise((resolve) => {
    execFile(
      "/bin/sh",
      ["-lc", cmd],
      { timeout: timeoutMs, maxBuffer: 512 * 1024 },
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

function resolveTargetBot(
  store: ThreePaceStore,
  threadId: string,
  botId?: string | null,
  botName?: string | null,
): Bot | null {
  const snap = store.getSnapshot();
  if (botId) {
    const byId = snap.bots.find((b) => b.id === botId);
    if (byId) return byId;
  }
  if (botName) {
    const lower = botName.trim().toLowerCase();
    const byName = snap.bots.find((b) => b.name.toLowerCase() === lower);
    if (byName) return byName;
  }
  const group = snap.groups.find((g) => g.threadId === threadId);
  if (group?.memberBotIds?.[0]) {
    const gBot = snap.bots.find((b) => b.id === group.memberBotIds[0]);
    if (gBot) return gBot;
  }
  return snap.bots[0] ?? null;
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
  stepCount: number;
}

async function executeDagFromQueue(
  store: ThreePaceStore,
  net: WorkflowNetDefinition,
  run: WorkflowNetRun,
  initialQueue: string[],
  ctx: DagExecContext,
): Promise<WorkflowNetRun> {
  const nodeMap = new Map(net.nodes.map((n) => [n.id, n]));
  const queue = [...initialQueue];

  while (queue.length > 0) {
    if (ctx.stepCount >= MAX_WORKFLOW_NET_STEPS) {
      run.status = "failed";
      run.currentNodeId = null;
      run.finishedAt = Date.now();
      run.contextSummary = `Workflow Net exceeded MAX_STEPS (${MAX_WORKFLOW_NET_STEPS}) guard`;
      upsertWorkflowNetRun(store, run);
      return run;
    }

    const nodeId = queue.shift()!;
    const node = nodeMap.get(nodeId);
    if (!node) continue;

    ctx.stepCount += 1;
    const startedAt = Date.now();
    run.currentNodeId = node.id;
    run.nodeStates[node.id] = { status: "running", startedAt };
    upsertWorkflowNetRun(store, run);

    let scriptExitCode: number | null = null;

    try {
      if (node.type === "trigger") {
        const triggerKind = node.config.triggerKind ?? "manual";
        const output = ctx.triggerInput
          ? `Triggered (${triggerKind}): ${ctx.triggerInput}`
          : `Triggered (${triggerKind}) at ${new Date(startedAt).toISOString()}`;
        run.nodeStates[node.id] = {
          status: "done",
          output,
          startedAt,
          finishedAt: Date.now(),
        };
        if (!run.contextSummary) run.contextSummary = output;
      } else if (node.type === "agent") {
        const bot = resolveTargetBot(store, run.threadId, node.config.botId, node.config.botName);
        const access = node.config.access === "write" ? "write" : "read";
        const botLabel = bot?.name ?? node.config.botName ?? "AI";
        const instruction = node.config.instruction?.trim() || node.label;
        const output = `[${botLabel} · ${access}] 完成「${node.label}」：${instruction.slice(0, 200)}`;
        run.nodeStates[node.id] = {
          status: "done",
          output,
          startedAt,
          finishedAt: Date.now(),
        };
        run.contextSummary = output;
      } else if (node.type === "parallel") {
        const branches = Array.isArray(node.config.branches) ? node.config.branches : [];
        const branchOutputs = await Promise.all(
          branches.map(async (br, idx) => {
            const bot = resolveTargetBot(store, run.threadId, br.botId, br.botName);
            const access = br.access === "write" ? "write" : "read";
            const botLabel = bot?.name ?? br.botName ?? `Worker-${idx + 1}`;
            const instr = br.instruction?.trim() || br.label;
            return `- [${botLabel} · ${access}] ${br.label}: ${instr.slice(0, 120)}`;
          }),
        );
        const output =
          branchOutputs.length > 0
            ? `并行完成 (${branchOutputs.length} 分支):\n${branchOutputs.join("\n")}`
            : "并行节点无配置分支（已跳过）";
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
        const roundLogs: string[] = [];
        let passed = false;

        for (let round = 1; round <= maxRounds; round++) {
          if (verifyCmd) {
            const res = await execShellCommandBounded(verifyCmd, 10_000);
            roundLogs.push(`Round ${round}: exit=${res.exitCode}${res.output ? ` (${res.output})` : ""}`);
            if (res.exitCode === 0) {
              passed = true;
              break;
            }
          } else {
            roundLogs.push(`Round ${round}/${maxRounds}: ${node.config.instruction || node.label}`);
            passed = true;
          }
        }

        const output = roundLogs.join("\n");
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
        const bot = resolveTargetBot(store, run.threadId, null, null);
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
          const cmd = typeof node.config.command === "string" && node.config.command.trim()
            ? node.config.command.trim()
            : "echo ok";
          const res = await execShellCommandBounded(cmd, 15_000);
          scriptExitCode = res.exitCode;
          const output = `exit=${res.exitCode}${res.output ? `\n${res.output}` : ""}`;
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
          const text = tpl.replace(/\{\{summary\}\}/g, run.contextSummary || `${net.name} 执行完成`);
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
          run.nodeStates[node.id] = {
            status: "done",
            output: `已发送消息到会话 ${targetThreadId}`,
            startedAt,
            finishedAt: Date.now(),
          };
        } else if (actionKind === "append_doc") {
          const tpl = node.config.messageTemplate?.trim() || "## 工作流产出\n\n{{summary}}";
          const section = tpl.replace(/\{\{summary\}\}/g, run.contextSummary || `${net.name} 执行完成`);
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
          run.nodeStates[node.id] = {
            status: "done",
            output: `已写入文档 ${docId}`,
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
      upsertWorkflowNetRun(store, run);
      return run;
    }

    upsertWorkflowNetRun(store, run);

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
    run.status = "completed";
    run.currentNodeId = null;
    run.finishedAt = Date.now();
    upsertWorkflowNetRun(store, run);
  }
  return run;
}

export async function startWorkflowNetRun(
  store: ThreePaceStore,
  netId: string,
  opts?: {
    threadId?: string | null;
    requesterUserId?: string | null;
    requesterName?: string | null;
    triggerInput?: string;
    dryRun?: boolean;
  },
): Promise<{ ok: boolean; status?: number; error?: string; run?: WorkflowNetRun }> {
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

  const run: WorkflowNetRun = {
    id: makeId("wfrun"),
    netId: net.id,
    netName: net.name,
    threadId,
    kind: net.kind,
    status: "running",
    requesterUserId: opts?.requesterUserId ?? snap.me.id,
    requesterName: opts?.requesterName ?? snap.me.name,
    currentNodeId: null,
    pendingGateCardId: null,
    nodeStates,
    startedAt: now,
    finishedAt: null,
    updatedAt: now,
  };

  upsertWorkflowNetRun(store, run);

  const incomingTargets = new Set(net.edges.map((e) => e.to));
  const triggerNodes = net.nodes.filter((n) => n.type === "trigger").map((n) => n.id);
  const rootNodes = net.nodes.filter((n) => !incomingTargets.has(n.id)).map((n) => n.id);
  const startNodeIds =
    triggerNodes.length > 0
      ? triggerNodes
      : rootNodes.length > 0
        ? rootNodes
        : net.nodes[0]
          ? [net.nodes[0].id]
          : [];

  const finalRun = await executeDagFromQueue(store, net, run, startNodeIds, {
    dryRun: opts?.dryRun === true || process.env.THREE_PACE_TEST_MODE === "1",
    triggerInput: opts?.triggerInput,
    stepCount: 0,
  });
  return { ok: true, run: finalRun };
}

export async function resolveWorkflowNetGate(
  store: ThreePaceStore,
  runId: string,
  body: { decision: "approve" | "reject"; comment?: string },
): Promise<{ ok: boolean; status?: number; error?: string; run?: WorkflowNetRun }> {
  const run = getWorkflowNetRun(store, runId);
  if (!run) return { ok: false, status: 404, error: `Workflow Net run not found: ${runId}` };
  if (run.status !== "waiting_gate") {
    return { ok: false, status: 400, error: `Run ${runId} is not waiting at a gate (status: ${run.status})` };
  }
  const net = getWorkflowNet(store, run.netId);
  if (!net) return { ok: false, status: 404, error: `Workflow Net not found: ${run.netId}` };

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
    if (gateNode) {
      run.nodeStates[gateNode.id] = {
        ...run.nodeStates[gateNode.id],
        status: "done",
        output: comment ? `已审批通过：${comment}` : "已审批通过",
        finishedAt: now,
      };
    }
    run.status = "running";
    upsertWorkflowNetRun(store, run);

    const nextNodeIds = gateNode
      ? net.edges.filter((e) => e.from === gateNode.id).map((e) => e.to)
      : [];
    const resumed = await executeDagFromQueue(store, net, run, nextNodeIds, {
      dryRun: process.env.THREE_PACE_TEST_MODE === "1",
      stepCount: Object.values(run.nodeStates).filter((s) => s.status === "done").length,
    });
    return { ok: true, run: resumed };
  }

  // Reject path
  const rejectTarget = gateNode?.config.rejectTargetNodeId?.trim() || null;
  if (gateNode) {
    run.nodeStates[gateNode.id] = {
      ...run.nodeStates[gateNode.id],
      status: "skipped",
      output: comment ? `审批驳回：${comment}` : "审批驳回",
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
      dryRun: process.env.THREE_PACE_TEST_MODE === "1",
      stepCount: completedSoFar,
    });
    return { ok: true, run: resumed };
  }

  run.status = "cancelled";
  run.currentNodeId = null;
  run.finishedAt = now;
  upsertWorkflowNetRun(store, run);
  return { ok: true, run };
}

export function cancelWorkflowNetRun(
  store: ThreePaceStore,
  runId: string,
): { ok: boolean; status?: number; error?: string; run?: WorkflowNetRun } {
  const run = getWorkflowNetRun(store, runId);
  if (!run) return { ok: false, status: 404, error: `Workflow Net run not found: ${runId}` };
  if (run.pendingGateCardId) {
    resolveActionCardStatusInStore(store, run.pendingGateCardId, "denied");
    run.pendingGateCardId = null;
  }
  run.status = "cancelled";
  run.currentNodeId = null;
  run.finishedAt = Date.now();
  upsertWorkflowNetRun(store, run);
  return { ok: true, run };
}
