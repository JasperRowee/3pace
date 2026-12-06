import type {
  WorkflowNetDefinition,
  WorkflowNetEdge,
  WorkflowNetKind,
  WorkflowNetNode,
  WorkflowNetNodeRunState,
  WorkflowNetNodeType,
  WorkflowNetParallelBranch,
  WorkflowNetRun,
} from "@3pace/shared";
import { Switch, cn } from "@3pace/ui";
import {
  Check,
  LayoutGrid,
  Loader2,
  Play,
  Plus,
  Save,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { desktopApi } from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";

const NODE_W = 204;
const NODE_H = 74;
const COL_GAP = 272;
const ROW_GAP = 114;
const CANVAS_PAD_X = 56;
const CANVAS_PAD_Y = 76;

const ZOOM_LEVELS = [0.75, 1, 1.25] as const;

const NODE_TYPE_META: Record<
  WorkflowNetNodeType,
  { label: string; shortLabel: string; dotColor: string; defaultLabel: string }
> = {
  trigger: {
    label: "触发",
    shortLabel: "触发",
    dotColor: "#10b981",
    defaultLabel: "触发入口",
  },
  agent: {
    label: "AI 节点",
    shortLabel: "AI",
    dotColor: "#3b82f6",
    defaultLabel: "AI 处理",
  },
  parallel: {
    label: "并行分叉",
    shortLabel: "并行",
    dotColor: "#8b5cf6",
    defaultLabel: "并行执行",
  },
  loop: {
    label: "循环",
    shortLabel: "循环",
    dotColor: "#f59e0b",
    defaultLabel: "迭代循环",
  },
  gate: {
    label: "审批拍板",
    shortLabel: "审批",
    dotColor: "#f43f5e",
    defaultLabel: "人工审批",
  },
  action: {
    label: "零 AI 动作",
    shortLabel: "动作",
    dotColor: "#64748b",
    defaultLabel: "自动化动作",
  },
};

const NODE_TYPE_ORDER: readonly WorkflowNetNodeType[] = [
  "trigger",
  "agent",
  "parallel",
  "loop",
  "gate",
  "action",
];

const TRIGGER_KIND_OPTIONS: ReadonlyArray<{
  value: NonNullable<WorkflowNetNode["config"]["triggerKind"]>;
  label: string;
}> = [
  { value: "manual", label: "手动触发" },
  { value: "email", label: "收到邮件" },
  { value: "webhook", label: "Webhook" },
  { value: "cron", label: "定时 Cron" },
  { value: "script_fail", label: "脚本报错" },
];

const ACTION_KIND_OPTIONS: ReadonlyArray<{
  value: NonNullable<WorkflowNetNode["config"]["actionKind"]>;
  label: string;
}> = [
  { value: "script", label: "执行脚本" },
  { value: "post_message", label: "发送消息" },
  { value: "append_doc", label: "追加文档" },
];

function uid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function createDefaultNodeConfig(type: WorkflowNetNodeType): WorkflowNetNode["config"] {
  switch (type) {
    case "trigger":
      return { triggerKind: "manual", matchFilter: "", schedule: "" };
    case "agent":
      return { botId: null, botName: null, access: "read", instruction: "" };
    case "parallel":
      return {
        branches: [
          { id: uid("br"), label: "分支 A", botId: null, botName: null, access: "read", instruction: "" },
          { id: uid("br"), label: "分支 B", botId: null, botName: null, access: "read", instruction: "" },
        ],
      };
    case "loop":
      return { maxRounds: 3, verifyCommand: "", intervalMs: undefined };
    case "gate":
      return { approverKind: "requester", rejectTargetNodeId: null };
    case "action":
      return { actionKind: "post_message", command: "", targetThreadId: "", messageTemplate: "" };
  }
}

function createFreshDraftNet(
  kind: WorkflowNetKind,
  threadId: string,
  projectId?: string | null,
): WorkflowNetDefinition {
  const now = Date.now();
  const n1Id = uid("node");
  const n2Id = uid("node");
  const n3Id = uid("node");
  return {
    id: "",
    name: kind === "standing" ? "新常驻工作流" : "新一次性工作流",
    description: "",
    kind,
    enabled: kind === "standing",
    threadId,
    projectId: projectId ?? null,
    nodes: [
      {
        id: n1Id,
        type: "trigger",
        label: kind === "standing" ? "事件触发" : "手动拉起",
        x: CANVAS_PAD_X,
        y: CANVAS_PAD_Y + 40,
        config: { triggerKind: kind === "standing" ? "email" : "manual", matchFilter: "" },
      },
      {
        id: n2Id,
        type: "agent",
        label: "AI 分析执行",
        x: CANVAS_PAD_X + COL_GAP,
        y: CANVAS_PAD_Y + 40,
        config: { botId: null, access: "read", instruction: "" },
      },
      {
        id: n3Id,
        type: "gate",
        label: "人工拍板",
        x: CANVAS_PAD_X + COL_GAP * 2,
        y: CANVAS_PAD_Y + 40,
        config: { approverKind: "requester", rejectTargetNodeId: n2Id },
      },
    ],
    edges: [
      { id: uid("edge"), from: n1Id, to: n2Id },
      { id: uid("edge"), from: n2Id, to: n3Id },
    ],
    createdBy: "user",
    createdAt: now,
    updatedAt: now,
  };
}

/** Topological left-to-right layout (Kahn's algorithm, cycle-safe) */
function computeAutoLayout(nodes: WorkflowNetNode[], edges: WorkflowNetEdge[]): WorkflowNetNode[] {
  if (nodes.length === 0) return nodes;
  const nodeIds = new Set(nodes.map((n) => n.id));
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const n of nodes) {
    inDegree.set(n.id, 0);
    adj.set(n.id, []);
  }
  for (const e of edges) {
    if (!nodeIds.has(e.from) || !nodeIds.has(e.to) || e.from === e.to) continue;
    adj.get(e.from)!.push(e.to);
    inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1);
  }

  const level = new Map<string, number>();
  const queue: string[] = [];
  for (const n of nodes) {
    if ((inDegree.get(n.id) ?? 0) === 0) {
      level.set(n.id, 0);
      queue.push(n.id);
    }
  }
  // If every node is in a cycle, seed from triggers or first node
  if (queue.length === 0) {
    const startNode = nodes.find((n) => n.type === "trigger") ?? nodes[0]!;
    level.set(startNode.id, 0);
    queue.push(startNode.id);
  }

  let head = 0;
  const visited = new Set<string>(queue);
  while (head < queue.length) {
    const cur = queue[head++]!;
    const curLv = level.get(cur) ?? 0;
    for (const next of adj.get(cur) ?? []) {
      const nextDeg = (inDegree.get(next) ?? 1) - 1;
      inDegree.set(next, nextDeg);
      const proposed = curLv + 1;
      if ((level.get(next) ?? -1) < proposed) {
        level.set(next, proposed);
      }
      if (nextDeg <= 0 && !visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }

  // Place any remaining unvisited cycle nodes
  let maxLv = 0;
  for (const lv of level.values()) {
    if (lv > maxLv) maxLv = lv;
  }
  for (const n of nodes) {
    if (!level.has(n.id)) {
      maxLv += 1;
      level.set(n.id, maxLv);
    }
  }

  const columns = new Map<number, WorkflowNetNode[]>();
  for (const n of nodes) {
    const lv = level.get(n.id) ?? 0;
    const col = columns.get(lv) ?? [];
    col.push(n);
    columns.set(lv, col);
  }

  const posById = new Map<string, { x: number; y: number }>();
  for (const [lv, colNodes] of columns.entries()) {
    colNodes.forEach((n, rowIdx) => {
      posById.set(n.id, {
        x: CANVAS_PAD_X + lv * COL_GAP,
        y: CANVAS_PAD_Y + rowIdx * ROW_GAP,
      });
    });
  }

  return nodes.map((n) => {
    const pos = posById.get(n.id);
    return pos ? { ...n, x: pos.x, y: pos.y } : n;
  });
}

function summarizeNodePill(node: WorkflowNetNode, botNameById: Map<string, string>): string {
  const c = node.config ?? {};
  switch (node.type) {
    case "trigger": {
      const kindLabel =
        TRIGGER_KIND_OPTIONS.find((o) => o.value === (c.triggerKind ?? "manual"))?.label ?? "手动";
      if (c.matchFilter?.trim()) return `${kindLabel}: ${c.matchFilter.trim()}`;
      if (c.schedule?.trim()) return `${kindLabel}: ${c.schedule.trim()}`;
      return kindLabel;
    }
    case "agent": {
      const botLabel = (c.botId && botNameById.get(c.botId)) || c.botName || "自动选择 Bot";
      const accessLabel = c.access === "write" ? "可写" : "只读";
      const tags: string[] = [];
      if (c.tddMode) tags.push("TDD");
      if (c.blindMode) tags.push("盲选");
      if (c.interviewFirst) tags.push("先采访");
      if (c.verifyCommand?.trim()) tags.push("Stop Hook");
      return tags.length > 0
        ? `${botLabel} · ${accessLabel} · ${tags.join(" / ")}`
        : `${botLabel} · ${accessLabel}`;
    }
    case "parallel": {
      const count = c.branches?.length ?? 0;
      return `${count} 个并行分支`;
    }
    case "loop": {
      const rounds = c.maxRounds ?? 3;
      return c.verifyCommand?.trim() ? `≤${rounds} 轮 · 校验命令` : `≤${rounds} 轮循环`;
    }
    case "gate": {
      return c.approverKind === "owner" ? "资产主人拍板" : "派单人拍板";
    }
    case "action": {
      const kindLabel =
        ACTION_KIND_OPTIONS.find((o) => o.value === (c.actionKind ?? "post_message"))?.label ?? "动作";
      return kindLabel;
    }
  }
}

function runStateDotColor(status?: WorkflowNetNodeRunState["status"]): string | null {
  switch (status) {
    case "running":
      return "#3b82f6";
    case "waiting_gate":
      return "#f43f5e";
    case "done":
      return "#10b981";
    case "failed":
      return "#ef4444";
    case "skipped":
    case "pending":
      return "var(--ink-muted)";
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
  const [draft, setDraft] = useState<WorkflowNetDefinition>(() =>
    net ? structuredClone(net) : createFreshDraftNet(defaultKind, threadId, projectId),
  );
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [zoom, setZoom] = useState<(typeof ZOOM_LEVELS)[number]>(1);
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const [gateBusy, setGateBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null);
  const [localRun, setLocalRun] = useState<WorkflowNetRun | null>(activeRun ?? null);

  const dragRef = useRef<{
    nodeId: string;
    startClientX: number;
    startClientY: number;
    origX: number;
    origY: number;
  } | null>(null);

  useEffect(() => {
    if (!open) return;
    const nextDraft = net
      ? structuredClone(net)
      : createFreshDraftNet(defaultKind, threadId, projectId);
    setDraft(nextDraft);
    setSelectedNodeId(nextDraft.nodes[0]?.id ?? null);
    setFeedback(null);
    setLocalRun(activeRun ?? null);
  }, [open, net, defaultKind, threadId, projectId, activeRun]);

  // Keep live run synced with snapshot.workflowNetRuns if available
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

  const selectedNode = useMemo(
    () => draft.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [draft.nodes, selectedNodeId],
  );

  const updateSelectedNode = useCallback(
    (updater: (node: WorkflowNetNode) => WorkflowNetNode) => {
      if (!selectedNodeId) return;
      setDraft((prev) => ({
        ...prev,
        nodes: prev.nodes.map((n) => (n.id === selectedNodeId ? updater(n) : n)),
      }));
    },
    [selectedNodeId],
  );

  const handleAddNode = (type: WorkflowNetNodeType) => {
    const meta = NODE_TYPE_META[type];
    const maxX = draft.nodes.reduce((acc, n) => Math.max(acc, n.x), CANVAS_PAD_X - COL_GAP);
    const baseY =
      draft.nodes.length > 0
        ? draft.nodes[draft.nodes.length - 1]!.y
        : CANVAS_PAD_Y + 40;
    const newNode: WorkflowNetNode = {
      id: uid("node"),
      type,
      label: meta.defaultLabel,
      x: Math.round(maxX + COL_GAP),
      y: Math.round(baseY),
      config: createDefaultNodeConfig(type),
    };
    setDraft((prev) => {
      const nextEdges = [...prev.edges];
      if (selectedNodeId && prev.nodes.some((n) => n.id === selectedNodeId)) {
        nextEdges.push({ id: uid("edge"), from: selectedNodeId, to: newNode.id });
      }
      return {
        ...prev,
        nodes: [...prev.nodes, newNode],
        edges: nextEdges,
      };
    });
    setSelectedNodeId(newNode.id);
  };

  const handleDeleteNode = (nodeId: string) => {
    setDraft((prev) => ({
      ...prev,
      nodes: prev.nodes.filter((n) => n.id !== nodeId),
      edges: prev.edges.filter((e) => e.from !== nodeId && e.to !== nodeId),
    }));
    if (selectedNodeId === nodeId) {
      setSelectedNodeId(null);
    }
  };

  const handleToggleOutgoingEdge = (fromId: string, toId: string) => {
    if (fromId === toId) return;
    setDraft((prev) => {
      const exists = prev.edges.some((e) => e.from === fromId && e.to === toId);
      if (exists) {
        return {
          ...prev,
          edges: prev.edges.filter((e) => !(e.from === fromId && e.to === toId)),
        };
      }
      return {
        ...prev,
        edges: [...prev.edges, { id: uid("edge"), from: fromId, to: toId }],
      };
    });
  };

  const handleDeleteEdge = (edgeId: string) => {
    setDraft((prev) => ({
      ...prev,
      edges: prev.edges.filter((e) => e.id !== edgeId),
    }));
  };

  const handleInsertStepOnEdge = (edge: WorkflowNetEdge) => {
    const newNode: WorkflowNetNode = {
      id: uid("node"),
      type: "agent",
      label: "新增步骤",
      x: CANVAS_PAD_X,
      y: CANVAS_PAD_Y,
      config: {
        botId: null,
        botName: null,
        access: "write",
        instruction: "",
        verifyCommand: "",
        maxVerifyRetries: 2,
      },
    };
    setDraft((prev) => {
      const nextNodes = [...prev.nodes, newNode];
      const nextEdges = [
        ...prev.edges.filter((e) => e.id !== edge.id),
        {
          id: uid("edge"),
          from: edge.from,
          to: newNode.id,
          ...(edge.condition ? { condition: edge.condition } : {}),
        },
        {
          id: uid("edge"),
          from: newNode.id,
          to: edge.to,
        },
      ];
      return {
        ...prev,
        nodes: computeAutoLayout(nextNodes, nextEdges),
        edges: nextEdges,
      };
    });
    setSelectedNodeId(newNode.id);
    setHoveredEdgeId(null);
  };

  const handleAutoLayout = () => {
    setDraft((prev) => ({
      ...prev,
      nodes: computeAutoLayout(prev.nodes, prev.edges),
    }));
  };

  const persistDraft = async (): Promise<WorkflowNetDefinition | null> => {
    const trimmedName = draft.name.trim() || "未命名工作流";
    const payload: Partial<WorkflowNetDefinition> = {
      name: trimmedName,
      description: draft.description ?? "",
      kind: draft.kind,
      enabled: draft.kind === "standing" ? draft.enabled : true,
      threadId: draft.threadId ?? threadId,
      projectId: draft.projectId ?? projectId ?? null,
      nodes: draft.nodes,
      edges: draft.edges,
    };

    const res = draft.id
      ? await desktopApi.updateWorkflowNet(draft.id, payload)
      : await desktopApi.createWorkflowNet(payload);

    if (!res.ok || !res.net) {
      setFeedback({ kind: "error", text: res.error ?? "保存失败" });
      return null;
    }
    setDraft(structuredClone(res.net));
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
        setFeedback({ kind: "ok", text: "已保存结构图" });
      }
    } finally {
      setSaving(false);
    }
  };

  const handleRunNow = async () => {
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
    if (!draft.id || deleting) return;
    setDeleting(true);
    try {
      const res = await desktopApi.deleteWorkflowNet(draft.id);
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

  // Pointer-capture drag handlers
  const handleNodePointerDown = (e: React.PointerEvent<HTMLDivElement>, node: WorkflowNetNode) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setSelectedNodeId(node.id);
    dragRef.current = {
      nodeId: node.id,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origX: node.x,
      origY: node.y,
    };
  };

  const handleNodePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = (e.clientX - drag.startClientX) / zoom;
    const dy = (e.clientY - drag.startClientY) / zoom;
    const nextX = Math.max(16, Math.round(drag.origX + dx));
    const nextY = Math.max(16, Math.round(drag.origY + dy));
    setDraft((prev) => ({
      ...prev,
      nodes: prev.nodes.map((n) => (n.id === drag.nodeId ? { ...n, x: nextX, y: nextY } : n)),
    }));
  };

  const handleNodePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragRef.current) {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      dragRef.current = null;
    }
  };

  const canvasBounds = useMemo(() => {
    let maxX = 960;
    let maxY = 580;
    for (const n of draft.nodes) {
      maxX = Math.max(maxX, n.x + NODE_W + 140);
      maxY = Math.max(maxY, n.y + NODE_H + 140);
    }
    return { width: maxX, height: maxY };
  }, [draft.nodes]);

  const nodeById = useMemo(() => {
    const map = new Map<string, WorkflowNetNode>();
    for (const n of draft.nodes) map.set(n.id, n);
    return map;
  }, [draft.nodes]);

  if (!open) return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="工作流编辑器"
      className="fixed inset-0 z-[120] flex items-center justify-center p-4"
      style={{ background: "rgba(15, 18, 24, 0.36)", backdropFilter: "blur(6px)" }}
      onClick={onClose}
    >
      <div
        className="flex h-[min(86vh,780px)] w-[min(94vw,1220px)] flex-col overflow-hidden rounded-[14px]"
        style={{
          background: "var(--bg-canvas)",
          border: "0.5px solid var(--edge-hairline)",
          boxShadow: "0 24px 64px rgba(0, 0, 0, 0.22)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Bar */}
        <div
          className="flex h-[52px] shrink-0 items-center justify-between gap-3 px-4"
          style={{
            background: "var(--bg-surface)",
            borderBottom: "0.5px solid var(--edge-hairline)",
          }}
        >
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <input
              value={draft.name}
              onChange={(e) => setDraft((prev) => ({ ...prev, name: e.target.value }))}
              placeholder="输入工作流名称…"
              className="h-[30px] w-[220px] min-w-[140px] rounded-[7px] bg-transparent px-2 text-[13.5px] font-medium text-[var(--ink-primary)] outline-none transition-colors hover:bg-[var(--bg-subtle)] focus:bg-[var(--bg-canvas)]"
              style={{ border: "0.5px solid var(--edge-hairline)" }}
            />

            {/* Segmented toggle: standing | run */}
            <div
              className="flex shrink-0 items-center gap-0.5 rounded-[8px] p-0.5"
              style={{ border: "0.5px solid var(--edge-hairline)" }}
            >
              {(
                [
                  { value: "standing" as const, label: "常驻工作流" },
                  { value: "run" as const, label: "一次性工作流" },
                ] as const
              ).map((opt) => {
                const active = draft.kind === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setDraft((prev) => ({ ...prev, kind: opt.value }))}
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

            {draft.kind === "standing" ? (
              <div className="flex shrink-0 items-center gap-1.5 pl-1">
                <Switch
                  checked={draft.enabled}
                  onChange={(checked) => setDraft((prev) => ({ ...prev, enabled: checked }))}
                  ariaLabel="启用或暂停常驻工作流"
                />
                <span className="text-[11.5px] text-[var(--ink-secondary)]">
                  {draft.enabled ? "监听中" : "已暂停"}
                </span>
              </div>
            ) : null}

            {feedback ? (
              <span
                className="truncate text-[11.5px]"
                style={{
                  color: feedback.kind === "ok" ? "var(--status-success, #10b981)" : "var(--status-danger, #ef4444)",
                }}
              >
                {feedback.text}
              </span>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={handleAutoLayout}
              className="tp-press inline-flex h-[28px] cursor-pointer items-center gap-1.5 rounded-[7px] bg-transparent px-2.5 text-[11.5px] font-medium text-[var(--ink-secondary)] outline-none transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
              style={{ border: "0.5px solid var(--edge-hairline)" }}
            >
              <LayoutGrid size={12.5} />
              <span>自动排版</span>
            </button>

            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave()}
              className="tp-press inline-flex h-[28px] cursor-pointer items-center gap-1.5 rounded-[7px] bg-transparent px-2.5 text-[11.5px] font-medium text-[var(--ink-primary)] outline-none transition-colors hover:bg-[var(--bg-subtle)] disabled:opacity-50"
              style={{ border: "0.5px solid var(--edge-strong)" }}
            >
              {saving ? <Loader2 size={12.5} className="animate-spin" /> : <Save size={12.5} />}
              <span>保存</span>
            </button>

            <button
              type="button"
              disabled={running}
              onClick={() => void handleRunNow()}
              className="tp-press inline-flex h-[28px] cursor-pointer items-center gap-1.5 rounded-[7px] border-0 bg-[var(--ink-primary)] px-3 text-[11.5px] font-medium text-[var(--bg-canvas)] outline-none transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              {running ? <Loader2 size={12.5} className="animate-spin" /> : <Play size={12} />}
              <span>立即运行</span>
            </button>

            <button
              type="button"
              aria-label="关闭工作流编辑器"
              onClick={onClose}
              className="tp-icon-btn ml-1"
              style={{ width: 28, height: 28 }}
            >
              <X size={14} />
            </button>
          </div>
        </div>

        {/* Main Workspace: Left/Center DAG Canvas + Right Hairline Inspector */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* Canvas Column */}
          <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
            {/* Toolbar Strip */}
            <div
              className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-3 py-2"
              style={{
                background: "var(--bg-canvas)",
                borderBottom: "0.5px solid var(--edge-hairline)",
              }}
            >
              <div className="flex flex-wrap items-center gap-1">
                <span className="mr-1 text-[11px] font-medium text-[var(--ink-tertiary)]">
                  + 添加节点
                </span>
                {NODE_TYPE_ORDER.map((t) => {
                  const meta = NODE_TYPE_META[t];
                  return (
                    <button
                      key={t}
                      type="button"
                      onClick={() => handleAddNode(t)}
                      className="tp-press inline-flex h-[25px] cursor-pointer items-center gap-1.5 rounded-[7px] bg-transparent px-2 text-[11.5px] text-[var(--ink-secondary)] outline-none transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                      style={{ border: "0.5px solid var(--edge-hairline)" }}
                    >
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ background: meta.dotColor }}
                      />
                      <span>{meta.label}</span>
                    </button>
                  );
                })}
              </div>

              {/* Zoom controls */}
              <div
                className="flex items-center gap-0.5 rounded-[7px] p-0.5"
                style={{ border: "0.5px solid var(--edge-hairline)" }}
              >
                {ZOOM_LEVELS.map((z) => {
                  const active = zoom === z;
                  return (
                    <button
                      key={z}
                      type="button"
                      onClick={() => setZoom(z)}
                      className={cn(
                        "tp-tabular h-[21px] cursor-pointer rounded-[5px] border-0 px-2 text-[10.5px] outline-none transition-colors",
                        active
                          ? "bg-[var(--bg-active)] font-medium text-[var(--ink-primary)]"
                          : "bg-transparent text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
                      )}
                    >
                      {Math.round(z * 100)}%
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Live Run Status Strip (if inspecting a run) */}
            {effectiveRun ? (
              <div
                className="flex shrink-0 items-center justify-between gap-2 px-3.5 py-1.5 text-[11.5px]"
                style={{
                  background: "var(--bg-surface)",
                  borderBottom: "0.5px solid var(--edge-hairline)",
                }}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{
                      background:
                        effectiveRun.status === "waiting_gate"
                          ? "#f43f5e"
                          : effectiveRun.status === "running"
                            ? "#3b82f6"
                            : effectiveRun.status === "completed"
                              ? "#10b981"
                              : "#ef4444",
                    }}
                  />
                  <span className="font-medium text-[var(--ink-primary)]">
                    实时运行 · {runStatusLabel(effectiveRun.status)}
                  </span>
                  {effectiveRun.contextSummary ? (
                    <span className="truncate text-[var(--ink-tertiary)]">
                      {effectiveRun.contextSummary}
                    </span>
                  ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {effectiveRun.status === "waiting_gate" ? (
                    <>
                      <button
                        type="button"
                        disabled={gateBusy}
                        onClick={() => void handleResolveGate("approve")}
                        className="tp-press inline-flex h-[24px] cursor-pointer items-center gap-1 rounded-[6px] border-0 bg-[var(--ink-primary)] px-2.5 text-[11px] font-medium text-[var(--bg-canvas)] disabled:opacity-50"
                      >
                        <Check size={11} />
                        <span>通过</span>
                      </button>
                      <button
                        type="button"
                        disabled={gateBusy}
                        onClick={() => void handleResolveGate("reject")}
                        className="tp-press inline-flex h-[24px] cursor-pointer items-center rounded-[6px] bg-transparent px-2.5 text-[11px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] disabled:opacity-50"
                        style={{ border: "0.5px solid var(--edge-hairline)" }}
                      >
                        驳回
                      </button>
                    </>
                  ) : effectiveRun.status === "running" ? (
                    <button
                      type="button"
                      disabled={gateBusy}
                      onClick={() => void handleCancelRun()}
                      className="tp-press inline-flex h-[24px] cursor-pointer items-center rounded-[6px] bg-transparent px-2 text-[11px] text-[var(--ink-secondary)] hover:text-[var(--status-danger)]"
                      style={{ border: "0.5px solid var(--edge-hairline)" }}
                    >
                      取消运行
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}

            {/* Scrollable Interactive Dot-Grid Canvas */}
            <div
              className="relative min-h-0 flex-1 overflow-auto"
              style={{
                backgroundColor: "var(--bg-canvas)",
                backgroundImage:
                  "radial-gradient(circle, var(--edge-hairline) 1px, transparent 1px)",
                backgroundSize: `${Math.round(20 * zoom)}px ${Math.round(20 * zoom)}px`,
              }}
              onClick={() => setSelectedNodeId(null)}
            >
              <div
                className="relative origin-top-left"
                style={{
                  width: canvasBounds.width * zoom,
                  height: canvasBounds.height * zoom,
                }}
              >
                <div
                  className="relative origin-top-left"
                  style={{
                    width: canvasBounds.width,
                    height: canvasBounds.height,
                    transform: `scale(${zoom})`,
                  }}
                >
                  {/* SVG Bezier Edges Layer */}
                  <svg
                    width={canvasBounds.width}
                    height={canvasBounds.height}
                    className="pointer-events-none absolute inset-0 overflow-visible"
                  >
                    <defs>
                      <marker
                        id="wf-arrow"
                        markerWidth="8"
                        markerHeight="8"
                        refX="7"
                        refY="4"
                        orient="auto"
                      >
                        <path d="M 0 1 L 7 4 L 0 7 z" fill="var(--ink-tertiary)" />
                      </marker>
                      <marker
                        id="wf-arrow-danger"
                        markerWidth="8"
                        markerHeight="8"
                        refX="7"
                        refY="4"
                        orient="auto"
                      >
                        <path d="M 0 1 L 7 4 L 0 7 z" fill="#ef4444" />
                      </marker>
                    </defs>

                    {draft.edges.map((edge) => {
                      const fromNode = nodeById.get(edge.from);
                      const toNode = nodeById.get(edge.to);
                      if (!fromNode || !toNode) return null;

                      const isBackward = toNode.x + NODE_W / 2 < fromNode.x + NODE_W / 2;
                      let pathD: string;
                      let midX: number;
                      let midY: number;

                      if (!isBackward) {
                        const x1 = fromNode.x + NODE_W;
                        const y1 = fromNode.y + NODE_H / 2;
                        const x2 = toNode.x;
                        const y2 = toNode.y + NODE_H / 2;
                        const ctrlOffset = Math.max(48, Math.abs(x2 - x1) * 0.45);
                        pathD = `M ${x1} ${y1} C ${x1 + ctrlOffset} ${y1}, ${x2 - ctrlOffset} ${y2}, ${x2} ${y2}`;
                        midX = (x1 + x2) / 2;
                        midY = (y1 + y2) / 2 - 8;
                      } else {
                        // Loop-back arc under the nodes
                        const x1 = fromNode.x + NODE_W / 2;
                        const y1 = fromNode.y + NODE_H;
                        const x2 = toNode.x + NODE_W / 2;
                        const y2 = toNode.y + NODE_H;
                        const archY = Math.max(y1, y2) + 56;
                        pathD = `M ${x1} ${y1} C ${x1} ${archY}, ${x2} ${archY}, ${x2} ${y2}`;
                        midX = (x1 + x2) / 2;
                        midY = archY - 12;
                      }

                      const hovered = hoveredEdgeId === edge.id;
                      return (
                        <g key={edge.id} className="pointer-events-auto">
                          {/* Invisible wide click hit-target */}
                          <path
                            d={pathD}
                            fill="none"
                            stroke="transparent"
                            strokeWidth={14}
                            className="cursor-pointer"
                            onMouseEnter={() => setHoveredEdgeId(edge.id)}
                            onMouseLeave={() => setHoveredEdgeId(null)}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDeleteEdge(edge.id);
                            }}
                          >
                            <title>点击断开此连线</title>
                          </path>
                          {/* Visible Bezier stroke */}
                          <path
                            d={pathD}
                            fill="none"
                            stroke={hovered ? "#ef4444" : "var(--ink-tertiary)"}
                            strokeWidth={hovered ? 2 : 1.35}
                            strokeDasharray={isBackward ? "5 4" : undefined}
                            markerEnd={hovered ? "url(#wf-arrow-danger)" : "url(#wf-arrow)"}
                            className="pointer-events-none transition-colors"
                          />
                          {edge.condition || hovered ? (
                            <g className="pointer-events-none">
                              <rect
                                x={midX - 36}
                                y={isBackward ? midY - 10 : midY - 26}
                                width={72}
                                height={18}
                                rx={9}
                                fill="var(--bg-canvas)"
                                stroke={hovered ? "#ef4444" : "var(--edge-hairline)"}
                                strokeWidth={0.75}
                              />
                              <text
                                x={midX}
                                y={isBackward ? midY + 2.5 : midY - 13.5}
                                textAnchor="middle"
                                fontSize={10}
                                fill={hovered ? "#ef4444" : "var(--ink-secondary)"}
                              >
                                {hovered ? "点击断开" : edge.condition}
                              </text>
                            </g>
                          ) : null}
                        </g>
                      );
                    })}
                  </svg>

                  {/* Edge Midpoint "+ 插入步骤" Quick Insert Buttons (Forward Edges) */}
                  {draft.edges.map((edge) => {
                    const fromNode = nodeById.get(edge.from);
                    const toNode = nodeById.get(edge.to);
                    if (!fromNode || !toNode) return null;
                    const isBackward = toNode.x + NODE_W / 2 < fromNode.x + NODE_W / 2;
                    if (isBackward) return null;

                    const x1 = fromNode.x + NODE_W;
                    const y1 = fromNode.y + NODE_H / 2;
                    const x2 = toNode.x;
                    const y2 = toNode.y + NODE_H / 2;
                    const midX = (x1 + x2) / 2;
                    const midY = (y1 + y2) / 2;
                    const hovered = hoveredEdgeId === edge.id;

                    return (
                      <div
                        key={`insert-${edge.id}`}
                        className="absolute z-[5] -translate-x-1/2 -translate-y-1/2"
                        style={{ left: midX, top: midY }}
                        onMouseEnter={() => setHoveredEdgeId(edge.id)}
                        onMouseLeave={() => setHoveredEdgeId(null)}
                      >
                        <button
                          type="button"
                          title="在此两步之间插入新步骤（自动重连与排版）"
                          aria-label="插入步骤"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleInsertStepOnEdge(edge);
                          }}
                          className={cn(
                            "tp-press inline-flex h-[22px] cursor-pointer items-center justify-center gap-1 rounded-full px-1.5 text-[10px] font-medium outline-none transition-all",
                            hovered
                              ? "bg-[var(--ink-primary)] text-[var(--bg-canvas)] shadow-sm"
                              : "bg-[var(--bg-canvas)] text-[var(--ink-secondary)] hover:bg-[var(--ink-primary)] hover:text-[var(--bg-canvas)]",
                          )}
                          style={{
                            border: hovered
                              ? "0.5px solid var(--ink-primary)"
                              : "0.5px solid var(--edge-strong)",
                          }}
                        >
                          <Plus size={11} strokeWidth={2.2} />
                          {hovered ? <span className="pr-0.5 whitespace-nowrap">插入步骤</span> : null}
                        </button>
                      </div>
                    );
                  })}

                  {/* Draggable Nodes Layer */}
                  {draft.nodes.map((node) => {
                    const meta = NODE_TYPE_META[node.type];
                    const selected = selectedNodeId === node.id;
                    const nodeRun = effectiveRun?.nodeStates?.[node.id];
                    const liveDot = runStateDotColor(nodeRun?.status);
                    const pillText = summarizeNodePill(node, botNameById);

                    return (
                      <div
                        key={node.id}
                        role="button"
                        tabIndex={0}
                        onPointerDown={(e) => handleNodePointerDown(e, node)}
                        onPointerMove={handleNodePointerMove}
                        onPointerUp={handleNodePointerUp}
                        onPointerCancel={handleNodePointerUp}
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedNodeId(node.id);
                        }}
                        className="absolute flex select-none flex-col justify-between rounded-[10px] px-3 py-2.5 transition-shadow cursor-grab active:cursor-grabbing"
                        style={{
                          left: node.x,
                          top: node.y,
                          width: NODE_W,
                          minHeight: NODE_H,
                          background: "var(--bg-canvas)",
                          border: selected
                            ? "1.5px solid var(--ink-primary)"
                            : "0.5px solid var(--edge-hairline)",
                          boxShadow: selected
                            ? "0 6px 20px rgba(0,0,0,0.08)"
                            : "0 1px 3px rgba(0,0,0,0.04)",
                          touchAction: "none",
                        }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span
                              className="h-2 w-2 shrink-0 rounded-full"
                              style={{ background: meta.dotColor }}
                            />
                            <span className="text-[10.5px] font-medium text-[var(--ink-tertiary)]">
                              {meta.label}
                            </span>
                          </div>
                          {liveDot ? (
                            <span
                              className={cn(
                                "h-2 w-2 shrink-0 rounded-full",
                                (nodeRun?.status === "running" ||
                                  nodeRun?.status === "waiting_gate") &&
                                  "animate-pulse",
                              )}
                              style={{ background: liveDot }}
                              title={`运行状态: ${nodeRun?.status}`}
                            />
                          ) : null}
                        </div>

                        <div className="mt-1 truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                          {node.label || meta.defaultLabel}
                        </div>

                        <div className="mt-1 truncate text-[10.5px] text-[var(--ink-muted)]">
                          {pillText}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>

          {/* Right Flat Hairline Node Inspector */}
          <aside
            className="flex w-[312px] shrink-0 flex-col overflow-y-auto px-4 py-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            style={{
              background: "var(--bg-surface)",
              borderLeft: "0.5px solid var(--edge-hairline)",
            }}
          >
            {!selectedNode ? (
              <div className="flex flex-col gap-3">
                <div className="text-[11px] font-medium text-[var(--ink-tertiary)]">
                  工作流属性
                </div>
                <div className="flex flex-col gap-1">
                  <label className="text-[11px] text-[var(--ink-secondary)]">说明</label>
                  <textarea
                    rows={3}
                    value={draft.description ?? ""}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, description: e.target.value }))
                    }
                    placeholder="简述这个工作流的触发条件与目标…"
                    className="w-full resize-none rounded-[8px] bg-transparent p-2 text-[12px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
                    style={{ border: "0.5px solid var(--edge-hairline)" }}
                  />
                </div>
                <p
                  className="m-0 pt-2 text-[11px] leading-[1.5] text-[var(--ink-muted)]"
                  style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                >
                  点击画布中的节点可编辑配置；点击任意连线中点的「+」可直接插入步骤并自动重连排版；点击箭头连线可断开。
                </p>

                {draft.id && !draft.builtIn ? (
                  <div
                    className="pt-3"
                    style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                  >
                    <button
                      type="button"
                      disabled={deleting}
                      onClick={() => void handleDeleteNet()}
                      className="tp-press inline-flex h-[30px] w-full cursor-pointer items-center justify-center gap-1.5 rounded-[8px] bg-transparent text-[11.5px] font-medium text-[var(--status-danger,#ef4444)] outline-none hover:bg-[var(--bg-subtle)] disabled:opacity-50"
                      style={{ border: "0.5px solid var(--edge-hairline)" }}
                    >
                      <Trash2 size={12.5} />
                      <span>删除此工作流</span>
                    </button>
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="flex flex-col gap-3">
                {/* Inspector Header: Type + Delete */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ background: NODE_TYPE_META[selectedNode.type].dotColor }}
                    />
                    <span className="text-[11.5px] font-medium text-[var(--ink-secondary)]">
                      {NODE_TYPE_META[selectedNode.type].label}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDeleteNode(selectedNode.id)}
                    className="tp-press inline-flex h-[24px] cursor-pointer items-center gap-1 rounded-[6px] border-0 bg-transparent px-1.5 text-[11px] text-[var(--ink-muted)] hover:text-[var(--status-danger,#ef4444)]"
                    title="删除节点"
                  >
                    <Trash2 size={12} />
                    <span>删除</span>
                  </button>
                </div>

                {/* Node Label */}
                <div className="flex flex-col gap-1">
                  <label className="text-[11px] text-[var(--ink-tertiary)]">节点名称</label>
                  <input
                    value={selectedNode.label}
                    onChange={(e) =>
                      updateSelectedNode((n) => ({ ...n, label: e.target.value }))
                    }
                    className="h-[30px] w-full rounded-[7px] bg-transparent px-2.5 text-[12px] text-[var(--ink-primary)] outline-none"
                    style={{ border: "0.5px solid var(--edge-hairline)" }}
                  />
                </div>

                {/* Contextual Config Fields */}
                <div
                  className="flex flex-col gap-2.5 pt-3"
                  style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                >
                  {selectedNode.type === "trigger" ? (
                    <>
                      <div className="flex flex-col gap-1">
                        <label className="text-[11px] text-[var(--ink-tertiary)]">触发方式</label>
                        <select
                          value={selectedNode.config.triggerKind ?? "manual"}
                          onChange={(e) =>
                            updateSelectedNode((n) => ({
                              ...n,
                              config: {
                                ...n.config,
                                triggerKind: e.target
                                  .value as WorkflowNetNode["config"]["triggerKind"],
                              },
                            }))
                          }
                          className="h-[30px] w-full rounded-[7px] bg-transparent px-2 text-[12px] text-[var(--ink-primary)] outline-none"
                          style={{ border: "0.5px solid var(--edge-hairline)" }}
                        >
                          {TRIGGER_KIND_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="flex flex-col gap-1">
                        <label className="text-[11px] text-[var(--ink-tertiary)]">
                          匹配关键词 (matchFilter)
                        </label>
                        <input
                          value={selectedNode.config.matchFilter ?? ""}
                          onChange={(e) =>
                            updateSelectedNode((n) => ({
                              ...n,
                              config: { ...n.config, matchFilter: e.target.value },
                            }))
                          }
                          placeholder="如：bit2go / invoice / prod"
                          className="h-[30px] w-full rounded-[7px] bg-transparent px-2.5 text-[12px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
                          style={{ border: "0.5px solid var(--edge-hairline)" }}
                        />
                      </div>

                      <div className="flex flex-col gap-1">
                        <label className="text-[11px] text-[var(--ink-tertiary)]">
                          定时表达式 (Cron)
                        </label>
                        <input
                          value={selectedNode.config.schedule ?? ""}
                          onChange={(e) =>
                            updateSelectedNode((n) => ({
                              ...n,
                              config: { ...n.config, schedule: e.target.value },
                            }))
                          }
                          placeholder="如：0 9 * * 1-5"
                          className="h-[30px] w-full rounded-[7px] bg-transparent px-2.5 font-mono text-[11.5px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
                          style={{ border: "0.5px solid var(--edge-hairline)" }}
                        />
                      </div>
                    </>
                  ) : null}

                  {selectedNode.type === "agent" ? (
                    <>
                      <div className="flex flex-col gap-1">
                        <label className="text-[11px] text-[var(--ink-tertiary)]">执行 Bot</label>
                        <select
                          value={selectedNode.config.botId ?? ""}
                          onChange={(e) => {
                            const botId = e.target.value || null;
                            const botName = botId ? botNameById.get(botId) ?? null : null;
                            updateSelectedNode((n) => ({
                              ...n,
                              config: { ...n.config, botId, botName },
                            }));
                          }}
                          className="h-[30px] w-full rounded-[7px] bg-transparent px-2 text-[12px] text-[var(--ink-primary)] outline-none"
                          style={{ border: "0.5px solid var(--edge-hairline)" }}
                        >
                          <option value="">自动选择</option>
                          {snapshot.bots.map((b) => (
                            <option key={b.id} value={b.id}>
                              {b.name}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="flex flex-col gap-1">
                        <label className="text-[11px] text-[var(--ink-tertiary)]">读写权限</label>
                        <div
                          className="grid grid-cols-2 gap-0.5 rounded-[8px] p-0.5"
                          style={{ border: "0.5px solid var(--edge-hairline)" }}
                        >
                          {(
                            [
                              { value: "read" as const, label: "只读" },
                              { value: "write" as const, label: "可写" },
                            ] as const
                          ).map((opt) => {
                            const active = (selectedNode.config.access ?? "read") === opt.value;
                            return (
                              <button
                                key={opt.value}
                                type="button"
                                onClick={() =>
                                  updateSelectedNode((n) => ({
                                    ...n,
                                    config: { ...n.config, access: opt.value },
                                  }))
                                }
                                className={cn(
                                  "tp-press h-[25px] cursor-pointer rounded-[6px] border-0 text-[11.5px] outline-none",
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
                      </div>

                      <div className="flex flex-col gap-1">
                        <label className="text-[11px] text-[var(--ink-tertiary)]">节点指令</label>
                        <textarea
                          rows={4}
                          value={selectedNode.config.instruction ?? ""}
                          onChange={(e) =>
                            updateSelectedNode((n) => ({
                              ...n,
                              config: { ...n.config, instruction: e.target.value },
                            }))
                          }
                          placeholder="描述该 AI 节点要完成的任务与输出要求…"
                          className="w-full resize-y rounded-[8px] bg-transparent p-2 text-[12px] leading-[1.45] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
                          style={{ border: "0.5px solid var(--edge-hairline)" }}
                        />
                        <span className="font-mono-code text-[10px] leading-[1.4] text-[var(--ink-muted)]">
                          支持引用上游输出 {"{{nodeId.output}}"} / {"{{prev.output}}"}
                        </span>
                      </div>

                      {/* Execution Hint Chips: TDD / 盲选 / 先采访 */}
                      <div className="flex flex-col gap-1">
                        <span className="text-[11px] text-[var(--ink-tertiary)]">执行约束（可选）</span>
                        <div className="grid grid-cols-3 gap-1">
                          {(
                            [
                              { key: "tddMode" as const, label: "TDD" },
                              { key: "blindMode" as const, label: "盲选" },
                              { key: "interviewFirst" as const, label: "先采访" },
                            ] as const
                          ).map((item) => {
                            const active = Boolean(selectedNode.config[item.key]);
                            return (
                              <button
                                key={item.key}
                                type="button"
                                onClick={() =>
                                  updateSelectedNode((n) => ({
                                    ...n,
                                    config: { ...n.config, [item.key]: !active },
                                  }))
                                }
                                className={cn(
                                  "tp-press h-[24px] cursor-pointer rounded-[6px] text-[11px] outline-none transition-colors",
                                  active
                                    ? "bg-[var(--ink-primary)] font-medium text-[var(--bg-canvas)]"
                                    : "bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]",
                                )}
                                style={{
                                  border: active
                                    ? "0.5px solid var(--ink-primary)"
                                    : "0.5px solid var(--edge-hairline)",
                                }}
                              >
                                {item.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      {/* Stop Hook Verify Command + Max Verify Retries */}
                      <div
                        className="flex flex-col gap-2 pt-2"
                        style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                      >
                        <div className="flex flex-col gap-1">
                          <label className="text-[11px] text-[var(--ink-tertiary)]">
                            验收命令 (Stop Hook)
                          </label>
                          <input
                            value={selectedNode.config.verifyCommand ?? ""}
                            onChange={(e) =>
                              updateSelectedNode((n) => ({
                                ...n,
                                config: { ...n.config, verifyCommand: e.target.value },
                              }))
                            }
                            placeholder="如：pnpm test 或 pnpm typecheck"
                            className="font-mono-code h-[30px] w-full rounded-[7px] bg-transparent px-2.5 text-[11.5px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
                            style={{ border: "0.5px solid var(--edge-hairline)" }}
                          />
                        </div>

                        <div className="flex items-center justify-between gap-2">
                          <label className="text-[11px] text-[var(--ink-tertiary)]">
                            最大重试次数
                          </label>
                          <input
                            type="number"
                            min={0}
                            max={10}
                            value={selectedNode.config.maxVerifyRetries ?? 2}
                            onChange={(e) => {
                              const raw = Number(e.target.value);
                              const val = Number.isFinite(raw)
                                ? Math.min(10, Math.max(0, Math.round(raw)))
                                : 0;
                              updateSelectedNode((n) => ({
                                ...n,
                                config: { ...n.config, maxVerifyRetries: val },
                              }));
                            }}
                            className="tp-tabular h-[28px] w-[68px] rounded-[7px] bg-transparent px-2 text-right text-[12px] text-[var(--ink-primary)] outline-none"
                            style={{ border: "0.5px solid var(--edge-hairline)" }}
                          />
                        </div>
                      </div>
                    </>
                  ) : null}

                  {selectedNode.type === "parallel" ? (
                    <div className="flex flex-col gap-2">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] text-[var(--ink-tertiary)]">
                          并行分支 ({selectedNode.config.branches?.length ?? 0})
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            const nextBranch: WorkflowNetParallelBranch = {
                              id: uid("br"),
                              label: `分支 ${(selectedNode.config.branches?.length ?? 0) + 1}`,
                              botId: null,
                              botName: null,
                              access: "read",
                              instruction: "",
                            };
                            updateSelectedNode((n) => ({
                              ...n,
                              config: {
                                ...n.config,
                                branches: [...(n.config.branches ?? []), nextBranch],
                              },
                            }));
                          }}
                          className="tp-press inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-[6px] bg-transparent px-2 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                          style={{ border: "0.5px solid var(--edge-hairline)" }}
                        >
                          <Plus size={11} />
                          <span>添加并行分支</span>
                        </button>
                      </div>

                      <div className="flex flex-col">
                        {(selectedNode.config.branches ?? []).map((br, idx) => (
                          <div
                            key={br.id}
                            className="flex flex-col gap-1.5 py-2.5"
                            style={{
                              borderTop: idx > 0 ? "0.5px solid var(--edge-hairline)" : undefined,
                            }}
                          >
                            <div className="flex items-center gap-1.5">
                              <input
                                value={br.label}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  updateSelectedNode((n) => ({
                                    ...n,
                                    config: {
                                      ...n.config,
                                      branches: (n.config.branches ?? []).map((b) =>
                                        b.id === br.id ? { ...b, label: val } : b,
                                      ),
                                    },
                                  }));
                                }}
                                placeholder="分支名称"
                                className="h-[26px] min-w-0 flex-1 rounded-[6px] bg-transparent px-2 text-[11.5px] text-[var(--ink-primary)] outline-none"
                                style={{ border: "0.5px solid var(--edge-hairline)" }}
                              />
                              <button
                                type="button"
                                onClick={() =>
                                  updateSelectedNode((n) => ({
                                    ...n,
                                    config: {
                                      ...n.config,
                                      branches: (n.config.branches ?? []).filter(
                                        (b) => b.id !== br.id,
                                      ),
                                    },
                                  }))
                                }
                                className="inline-flex h-[24px] w-[24px] shrink-0 cursor-pointer items-center justify-center rounded border-0 bg-transparent text-[var(--ink-muted)] hover:text-[var(--status-danger,#ef4444)]"
                                title="移除分支"
                              >
                                <X size={12} />
                              </button>
                            </div>

                            <div className="flex items-center gap-1.5">
                              <select
                                value={br.botId ?? ""}
                                onChange={(e) => {
                                  const botId = e.target.value || null;
                                  const botName = botId ? botNameById.get(botId) ?? null : null;
                                  updateSelectedNode((n) => ({
                                    ...n,
                                    config: {
                                      ...n.config,
                                      branches: (n.config.branches ?? []).map((b) =>
                                        b.id === br.id ? { ...b, botId, botName } : b,
                                      ),
                                    },
                                  }));
                                }}
                                className="h-[26px] min-w-0 flex-1 rounded-[6px] bg-transparent px-1.5 text-[11px] text-[var(--ink-primary)] outline-none"
                                style={{ border: "0.5px solid var(--edge-hairline)" }}
                              >
                                <option value="">自动选择 Bot</option>
                                {snapshot.bots.map((bot) => (
                                  <option key={bot.id} value={bot.id}>
                                    {bot.name}
                                  </option>
                                ))}
                              </select>
                              <button
                                type="button"
                                onClick={() =>
                                  updateSelectedNode((n) => ({
                                    ...n,
                                    config: {
                                      ...n.config,
                                      branches: (n.config.branches ?? []).map((b) =>
                                        b.id === br.id
                                          ? {
                                              ...b,
                                              access: b.access === "write" ? "read" : "write",
                                            }
                                          : b,
                                      ),
                                    },
                                  }))
                                }
                                className="h-[26px] shrink-0 cursor-pointer rounded-[6px] bg-transparent px-2 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)]"
                                style={{ border: "0.5px solid var(--edge-hairline)" }}
                              >
                                {br.access === "write" ? "可写" : "只读"}
                              </button>
                            </div>

                            <input
                              value={br.instruction ?? ""}
                              onChange={(e) => {
                                const val = e.target.value;
                                updateSelectedNode((n) => ({
                                  ...n,
                                  config: {
                                    ...n.config,
                                    branches: (n.config.branches ?? []).map((b) =>
                                      b.id === br.id ? { ...b, instruction: val } : b,
                                    ),
                                  },
                                }));
                              }}
                              placeholder="分支指令（可选）"
                              className="h-[26px] w-full rounded-[6px] bg-transparent px-2 text-[11px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
                              style={{ border: "0.5px solid var(--edge-hairline)" }}
                            />
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  {selectedNode.type === "loop" ? (
                    <>
                      <div className="flex items-center justify-between gap-2">
                        <label className="text-[11px] text-[var(--ink-tertiary)]">
                          最大循环轮数 (1–10)
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={10}
                          value={selectedNode.config.maxRounds ?? 3}
                          onChange={(e) => {
                            const val = Math.min(10, Math.max(1, Number(e.target.value) || 1));
                            updateSelectedNode((n) => ({
                              ...n,
                              config: { ...n.config, maxRounds: val },
                            }));
                          }}
                          className="tp-tabular h-[28px] w-[68px] rounded-[7px] bg-transparent px-2 text-right text-[12px] text-[var(--ink-primary)] outline-none"
                          style={{ border: "0.5px solid var(--edge-hairline)" }}
                        />
                      </div>

                      <div className="flex flex-col gap-1">
                        <label className="text-[11px] text-[var(--ink-tertiary)]">
                          外部校验命令（可选）
                        </label>
                        <input
                          value={selectedNode.config.verifyCommand ?? ""}
                          onChange={(e) =>
                            updateSelectedNode((n) => ({
                              ...n,
                              config: { ...n.config, verifyCommand: e.target.value },
                            }))
                          }
                          placeholder="如：pnpm test"
                          className="h-[30px] w-full rounded-[7px] bg-transparent px-2.5 font-mono text-[11.5px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
                          style={{ border: "0.5px solid var(--edge-hairline)" }}
                        />
                      </div>

                      <div className="flex items-center justify-between gap-2">
                        <label className="text-[11px] text-[var(--ink-tertiary)]">
                          轮次间隔 (ms，可选)
                        </label>
                        <input
                          type="number"
                          min={0}
                          step={500}
                          value={selectedNode.config.intervalMs ?? ""}
                          onChange={(e) => {
                            const raw = e.target.value.trim();
                            updateSelectedNode((n) => ({
                              ...n,
                              config: {
                                ...n.config,
                                intervalMs: raw ? Math.max(0, Number(raw) || 0) : undefined,
                              },
                            }));
                          }}
                          placeholder="0"
                          className="tp-tabular h-[28px] w-[90px] rounded-[7px] bg-transparent px-2 text-right text-[12px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
                          style={{ border: "0.5px solid var(--edge-hairline)" }}
                        />
                      </div>
                    </>
                  ) : null}

                  {selectedNode.type === "gate" ? (
                    <>
                      <div className="flex flex-col gap-1">
                        <label className="text-[11px] text-[var(--ink-tertiary)]">拍板人角色</label>
                        <div
                          className="grid grid-cols-2 gap-0.5 rounded-[8px] p-0.5"
                          style={{ border: "0.5px solid var(--edge-hairline)" }}
                        >
                          {(
                            [
                              { value: "requester" as const, label: "派单人" },
                              { value: "owner" as const, label: "资产主人" },
                            ] as const
                          ).map((opt) => {
                            const active =
                              (selectedNode.config.approverKind ?? "requester") === opt.value;
                            return (
                              <button
                                key={opt.value}
                                type="button"
                                onClick={() =>
                                  updateSelectedNode((n) => ({
                                    ...n,
                                    config: { ...n.config, approverKind: opt.value },
                                  }))
                                }
                                className={cn(
                                  "tp-press h-[25px] cursor-pointer rounded-[6px] border-0 text-[11.5px] outline-none",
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
                      </div>

                      <div className="flex flex-col gap-1">
                        <label className="text-[11px] text-[var(--ink-tertiary)]">
                          驳回后回退到节点（可选）
                        </label>
                        <select
                          value={selectedNode.config.rejectTargetNodeId ?? ""}
                          onChange={(e) =>
                            updateSelectedNode((n) => ({
                              ...n,
                              config: {
                                ...n.config,
                                rejectTargetNodeId: e.target.value || null,
                              },
                            }))
                          }
                          className="h-[30px] w-full rounded-[7px] bg-transparent px-2 text-[12px] text-[var(--ink-primary)] outline-none"
                          style={{ border: "0.5px solid var(--edge-hairline)" }}
                        >
                          <option value="">不回退（直接结束）</option>
                          {draft.nodes
                            .filter((n) => n.id !== selectedNode.id)
                            .map((n) => (
                              <option key={n.id} value={n.id}>
                                {n.label}
                              </option>
                            ))}
                        </select>
                      </div>
                    </>
                  ) : null}

                  {selectedNode.type === "action" ? (
                    <>
                      <div className="flex flex-col gap-1">
                        <label className="text-[11px] text-[var(--ink-tertiary)]">动作类型</label>
                        <select
                          value={selectedNode.config.actionKind ?? "post_message"}
                          onChange={(e) =>
                            updateSelectedNode((n) => ({
                              ...n,
                              config: {
                                ...n.config,
                                actionKind: e.target
                                  .value as WorkflowNetNode["config"]["actionKind"],
                              },
                            }))
                          }
                          className="h-[30px] w-full rounded-[7px] bg-transparent px-2 text-[12px] text-[var(--ink-primary)] outline-none"
                          style={{ border: "0.5px solid var(--edge-hairline)" }}
                        >
                          {ACTION_KIND_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>

                      {(selectedNode.config.actionKind ?? "post_message") === "script" ? (
                        <div className="flex flex-col gap-1">
                          <label className="text-[11px] text-[var(--ink-tertiary)]">
                            Shell 命令
                          </label>
                          <input
                            value={selectedNode.config.command ?? ""}
                            onChange={(e) =>
                              updateSelectedNode((n) => ({
                                ...n,
                                config: { ...n.config, command: e.target.value },
                              }))
                            }
                            placeholder="如：./scripts/notify.sh"
                            className="h-[30px] w-full rounded-[7px] bg-transparent px-2.5 font-mono text-[11.5px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
                            style={{ border: "0.5px solid var(--edge-hairline)" }}
                          />
                        </div>
                      ) : (
                        <>
                          {(selectedNode.config.actionKind ?? "post_message") === "post_message" ? (
                            <div className="flex flex-col gap-1">
                              <label className="text-[11px] text-[var(--ink-tertiary)]">
                                目标会话 ID（留空为当前会话）
                              </label>
                              <input
                                value={selectedNode.config.targetThreadId ?? ""}
                                onChange={(e) =>
                                  updateSelectedNode((n) => ({
                                    ...n,
                                    config: { ...n.config, targetThreadId: e.target.value },
                                  }))
                                }
                                placeholder={threadId}
                                className="h-[30px] w-full rounded-[7px] bg-transparent px-2.5 text-[11.5px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
                                style={{ border: "0.5px solid var(--edge-hairline)" }}
                              />
                            </div>
                          ) : (
                            <div className="flex flex-col gap-1">
                              <label className="text-[11px] text-[var(--ink-tertiary)]">
                                目标文档 ID
                              </label>
                              <input
                                value={selectedNode.config.targetDocId ?? ""}
                                onChange={(e) =>
                                  updateSelectedNode((n) => ({
                                    ...n,
                                    config: { ...n.config, targetDocId: e.target.value },
                                  }))
                                }
                                placeholder="输入文档 ID"
                                className="h-[30px] w-full rounded-[7px] bg-transparent px-2.5 text-[11.5px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
                                style={{ border: "0.5px solid var(--edge-hairline)" }}
                              />
                            </div>
                          )}

                          <div className="flex flex-col gap-1">
                            <label className="text-[11px] text-[var(--ink-tertiary)]">
                              消息 / 追加模板
                            </label>
                            <textarea
                              rows={3}
                              value={selectedNode.config.messageTemplate ?? ""}
                              onChange={(e) =>
                                updateSelectedNode((n) => ({
                                  ...n,
                                  config: { ...n.config, messageTemplate: e.target.value },
                                }))
                              }
                              placeholder="支持引用上游输出摘要…"
                              className="w-full resize-y rounded-[8px] bg-transparent p-2 text-[12px] leading-[1.45] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
                              style={{ border: "0.5px solid var(--edge-hairline)" }}
                            />
                            <span className="font-mono-code text-[10px] leading-[1.4] text-[var(--ink-muted)]">
                              支持引用上游输出 {"{{nodeId.output}}"} / {"{{prev.output}}"}
                            </span>
                          </div>
                        </>
                      )}
                    </>
                  ) : null}
                </div>

                {/* Outgoing Connections */}
                <div
                  className="flex flex-col gap-2 pt-3"
                  style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                >
                  <span className="text-[11px] font-medium text-[var(--ink-tertiary)]">
                    连向下一节点
                  </span>
                  {draft.nodes.filter((n) => n.id !== selectedNode.id).length === 0 ? (
                    <span className="text-[11px] text-[var(--ink-muted)]">暂无其他节点可连接</span>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {draft.nodes
                        .filter((n) => n.id !== selectedNode.id)
                        .map((target) => {
                          const connected = draft.edges.some(
                            (e) => e.from === selectedNode.id && e.to === target.id,
                          );
                          return (
                            <button
                              key={target.id}
                              type="button"
                              onClick={() => handleToggleOutgoingEdge(selectedNode.id, target.id)}
                              className={cn(
                                "tp-press inline-flex h-[25px] cursor-pointer items-center gap-1.5 rounded-[7px] px-2 text-[11px] outline-none transition-colors",
                                connected
                                  ? "bg-[var(--ink-primary)] font-medium text-[var(--bg-canvas)]"
                                  : "bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]",
                              )}
                              style={{
                                border: connected
                                  ? "0.5px solid var(--ink-primary)"
                                  : "0.5px solid var(--edge-hairline)",
                              }}
                            >
                              <span
                                className="h-1.5 w-1.5 rounded-full"
                                style={{
                                  background: connected
                                    ? "var(--bg-canvas)"
                                    : NODE_TYPE_META[target.type].dotColor,
                                }}
                              />
                              <span className="max-w-[140px] truncate">{target.label}</span>
                            </button>
                          );
                        })}
                    </div>
                  )}
                </div>

                {/* Live Run Output for selected node */}
                {effectiveRun?.nodeStates?.[selectedNode.id] ? (
                  <div
                    className="flex flex-col gap-1.5 pt-3"
                    style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                  >
                    <span className="text-[11px] font-medium text-[var(--ink-tertiary)]">
                      本次运行记录 · {effectiveRun.nodeStates[selectedNode.id]!.status}
                    </span>
                    {effectiveRun.nodeStates[selectedNode.id]!.error ? (
                      <div className="text-[11px] leading-[1.45] text-[var(--status-danger,#ef4444)]">
                        {effectiveRun.nodeStates[selectedNode.id]!.error}
                      </div>
                    ) : null}
                    {effectiveRun.nodeStates[selectedNode.id]!.output ? (
                      <div className="max-h-[140px] overflow-y-auto whitespace-pre-wrap text-[11px] leading-[1.45] text-[var(--ink-secondary)]">
                        {effectiveRun.nodeStates[selectedNode.id]!.output}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            )}
          </aside>
        </div>
      </div>
    </div>,
    document.body,
  );
}
