import type { Bot, EventTriggerRule, Group, RoutineItem, ScriptRoutineConfig } from "@3pace/shared";
import { BotAvatar, cn } from "@3pace/ui";
import { Clock, Mail, Network, Terminal, Webhook, Workflow, Zap } from "lucide-react";
import { useMemo, useState } from "react";

interface WorkflowNetworkTabProps {
  routines: RoutineItem[];
  scriptRoutines: ScriptRoutineConfig[];
  eventTriggers: EventTriggerRule[];
  bots: Bot[];
  groups: Group[];
  onJumpToTab: (tab: "routines" | "automations") => void;
  onOpenThread: (threadId: string) => void;
}

interface TopologyNode {
  id: string;
  col: 0 | 1 | 2;
  kind: "trigger_cron" | "trigger_email" | "trigger_event" | "ai_routine" | "script" | "automation" | "group_workflow" | "bot" | "group";
  title: string;
  subtitle: string;
  enabled: boolean;
  bot?: Bot;
  onClick: () => void;
}

interface TopologyEdge {
  id: string;
  from: string;
  to: string;
  active: boolean;
}

export function WorkflowNetworkTab({
  routines,
  scriptRoutines,
  eventTriggers,
  bots,
  groups,
  onJumpToTab,
  onOpenThread,
}: WorkflowNetworkTabProps) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const botMap = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots]);
  const groupMap = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups]);

  const { columns, edges } = useMemo(() => {
    const col0: TopologyNode[] = [];
    const col1: TopologyNode[] = [];
    const col2: TopologyNode[] = [];
    const edgeList: TopologyEdge[] = [];

    const col0Ids = new Set<string>();
    const col2Ids = new Set<string>();

    const ensureTrigger = (
      id: string,
      kind: "trigger_cron" | "trigger_email" | "trigger_event",
      title: string,
      subtitle: string,
      onClick: () => void,
    ) => {
      if (col0Ids.has(id)) return;
      col0Ids.add(id);
      col0.push({ id, col: 0, kind, title, subtitle, enabled: true, onClick });
    };

    const ensureBotTarget = (botId: string) => {
      const id = `target-bot-${botId}`;
      if (col2Ids.has(id)) return id;
      col2Ids.add(id);
      const b = botMap.get(botId);
      col2.push({
        id,
        col: 2,
        kind: "bot",
        title: b?.name ?? "Bot",
        subtitle: (b as (Bot & { tagline?: string; role?: string }) | undefined)?.tagline || b?.model || "AI 成员",
        enabled: true,
        bot: b,
        onClick: () => {
          if (b?.dmThreadId) onOpenThread(b.dmThreadId);
        },
      });
      return id;
    };

    const ensureGroupTarget = (groupId: string) => {
      const id = `target-group-${groupId}`;
      if (col2Ids.has(id)) return id;
      col2Ids.add(id);
      const g = groupMap.get(groupId);
      col2.push({
        id,
        col: 2,
        kind: "group",
        title: g?.name ?? "群聊",
        subtitle: `${g?.memberBotIds.length ?? 0} 位成员`,
        enabled: true,
        onClick: () => {
          if (g?.threadId) onOpenThread(g.threadId);
        },
      });
      return id;
    };

    // 1. AI Routines
    for (const rt of routines) {
      const trigId = "trig-cron";
      ensureTrigger(trigId, "trigger_cron", "定时调度 (Cron)", "按计划自动触发", () =>
        onJumpToTab("routines"),
      );
      const midId = `mid-rt-${rt.id}`;
      col1.push({
        id: midId,
        col: 1,
        kind: "ai_routine",
        title: rt.name,
        subtitle: `AI · ${rt.scheduleLabel || rt.cronExpr}`,
        enabled: rt.enabled,
        onClick: () => onJumpToTab("routines"),
      });
      edgeList.push({ id: `${trigId}->${midId}`, from: trigId, to: midId, active: rt.enabled });
      if (rt.botId) {
        const botNodeId = ensureBotTarget(rt.botId);
        edgeList.push({ id: `${midId}->${botNodeId}`, from: midId, to: botNodeId, active: rt.enabled });
      }
      if (rt.targetGroupId) {
        const grpNodeId = ensureGroupTarget(rt.targetGroupId);
        edgeList.push({ id: `${midId}->${grpNodeId}`, from: midId, to: grpNodeId, active: rt.enabled });
      }
    }

    // 2. Script Routines
    for (const sc of scriptRoutines) {
      const isScheduled = Boolean(sc.schedule && sc.schedule.trim());
      const trigId = isScheduled ? "trig-cron" : "trig-event";
      ensureTrigger(
        trigId,
        isScheduled ? "trigger_cron" : "trigger_event",
        isScheduled ? "定时调度 (Cron)" : "事件 / 手动触发",
        isScheduled ? "按计划自动触发" : "条件与手动执行",
        () => onJumpToTab(isScheduled ? "routines" : "automations"),
      );
      const midId = `mid-sc-${sc.id}`;
      col1.push({
        id: midId,
        col: 1,
        kind: "script",
        title: sc.name,
        subtitle: isScheduled ? `脚本 · ${sc.schedule}` : "脚本 · 手动/事件",
        enabled: sc.enabled,
        onClick: () => onJumpToTab(isScheduled ? "routines" : "automations"),
      });
      edgeList.push({ id: `${trigId}->${midId}`, from: trigId, to: midId, active: sc.enabled });
      if (sc.onFailureWakeBotId) {
        const botNodeId = ensureBotTarget(sc.onFailureWakeBotId);
        edgeList.push({ id: `${midId}->${botNodeId}`, from: midId, to: botNodeId, active: sc.enabled });
      }
    }

    // 3. Event Triggers (Email / Webhook / Cron)
    for (const tr of eventTriggers) {
      const trigId =
        tr.source === "email" ? "trig-email" : tr.source === "cron" ? "trig-cron" : "trig-event";
      const trigKind =
        tr.source === "email"
          ? "trigger_email"
          : tr.source === "cron"
            ? "trigger_cron"
            : "trigger_event";
      const trigTitle =
        tr.source === "email"
          ? "邮件触发 (Email)"
          : tr.source === "cron"
            ? "定时调度 (Cron)"
            : "事件 / Webhook";
      const trigSub =
        tr.source === "email"
          ? "收到匹配邮件时触发"
          : tr.source === "cron"
            ? "按计划自动触发"
            : "Webhook 与外部事件";
      ensureTrigger(trigId, trigKind, trigTitle, trigSub, () =>
        onJumpToTab(tr.source === "cron" ? "routines" : "automations"),
      );
      const midId = `mid-tr-${tr.id}`;
      col1.push({
        id: midId,
        col: 1,
        kind: "automation",
        title: tr.name,
        subtitle: `${tr.source.toUpperCase()}${tr.matchFilter ? ` · ${tr.matchFilter}` : ""}`,
        enabled: tr.enabled,
        onClick: () => onJumpToTab(tr.source === "cron" ? "routines" : "automations"),
      });
      edgeList.push({ id: `${trigId}->${midId}`, from: trigId, to: midId, active: tr.enabled });
      if (tr.targetBotId) {
        const botNodeId = ensureBotTarget(tr.targetBotId);
        edgeList.push({ id: `${midId}->${botNodeId}`, from: midId, to: botNodeId, active: tr.enabled });
      }
    }

    // 4. Group Workflows (groups that have workflow nodes configured)
    for (const g of groups) {
      const gExt = g as Group & {
        workflowNet?: { nodes?: unknown[] };
        workflow?: { nodes?: unknown[] };
      };
      const wfNodes = gExt.workflowNet?.nodes ?? gExt.workflow?.nodes ?? [];
      if (wfNodes.length === 0) continue;
      const trigId = "trig-event";
      ensureTrigger(trigId, "trigger_event", "事件 / 群消息触发", "群内协作工作流", () =>
        onOpenThread(g.threadId),
      );
      const midId = `mid-wf-${g.id}`;
      col1.push({
        id: midId,
        col: 1,
        kind: "group_workflow",
        title: `${g.name} · 工作流`,
        subtitle: `${wfNodes.length} 个协作节点`,
        enabled: true,
        onClick: () => onOpenThread(g.threadId),
      });
      edgeList.push({ id: `${trigId}->${midId}`, from: trigId, to: midId, active: true });
      for (const bid of g.memberBotIds.slice(0, 4)) {
        const botNodeId = ensureBotTarget(bid);
        edgeList.push({ id: `${midId}->${botNodeId}`, from: midId, to: botNodeId, active: true });
      }
    }

    return {
      columns: [col0, col1, col2] as const,
      edges: edgeList,
    };
  }, [routines, scriptRoutines, eventTriggers, botMap, groupMap, groups, onJumpToTab, onOpenThread]);

  const highlightedNodes = useMemo(() => {
    if (!hoveredId) return null;
    const set = new Set<string>([hoveredId]);
    for (const e of edges) {
      if (e.from === hoveredId) set.add(e.to);
      if (e.to === hoveredId) set.add(e.from);
    }
    return set;
  }, [hoveredId, edges]);

  // Fixed deterministic SVG coordinates aligned with the 3-column HTML layout
  const ROW_H = 66;
  const ROW_GAP = 10;
  const HEADER_H = 34;
  const COL_X = [0, 340, 680] as const;
  const NODE_W = 240;

  const nodePos = useMemo(() => {
    const map = new Map<string, { x: number; y: number }>();
    columns.forEach((col, cIdx) => {
      col.forEach((node, rIdx) => {
        map.set(node.id, {
          x: COL_X[cIdx]!,
          y: HEADER_H + rIdx * (ROW_H + ROW_GAP),
        });
      });
    });
    return map;
  }, [columns]);

  const maxRows = Math.max(1, columns[0].length, columns[1].length, columns[2].length);
  const canvasHeight = HEADER_H + maxRows * (ROW_H + ROW_GAP) + 16;
  const canvasWidth = 920;

  const isEmpty = columns[1].length === 0;

  if (isEmpty) {
    return (
      <div
        className="flex flex-col items-center justify-center gap-2.5 rounded-[16px] py-16 text-center"
        style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
      >
        <Network size={26} style={{ color: "var(--ink-muted)" }} />
        <div className="text-[14px] font-medium text-[var(--ink-primary)]">
          暂无全局工作流拓扑
        </div>
        <div className="max-w-[380px] text-[12px] text-[var(--ink-tertiary)]">
          添加定时任务、自动化触发器或群组工作流后，这里会自动绘制「触发源 → 任务/工作流 → 执行 Bot」的全局只读网络图。
        </div>
      </div>
    );
  }

  const renderNodeIcon = (node: TopologyNode) => {
    if (node.kind === "bot") {
      return <BotAvatar bot={node.bot ?? { id: node.id, name: node.title }} size={24} />;
    }
    const iconColor =
      node.kind === "script"
        ? "#059669"
        : node.kind === "trigger_email"
          ? "var(--ink-primary)"
          : node.kind === "trigger_cron"
            ? "var(--accent)"
            : "var(--ink-secondary)";
    return (
      <span
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px]"
        style={{ background: "var(--bg-subtle)", color: iconColor }}
      >
        {node.kind === "trigger_cron" ? (
          <Clock size={14} />
        ) : node.kind === "trigger_email" ? (
          <Mail size={14} />
        ) : node.kind === "trigger_event" ? (
          <Webhook size={14} />
        ) : node.kind === "script" ? (
          <Terminal size={14} />
        ) : node.kind === "group_workflow" ? (
          <Workflow size={14} />
        ) : (
          <Zap size={14} />
        )}
      </span>
    );
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
        <div className="flex items-center gap-2">
          <span className="text-[13px] font-medium text-[var(--ink-primary)]">
            全局工作流网络
          </span>
          <span className="text-[11.5px] text-[var(--ink-muted)]">
            {columns[0].length} 触发源 · {columns[1].length} 任务/工作流 · {columns[2].length} 执行目标
          </span>
        </div>
        <span className="text-[11.5px] text-[var(--ink-muted)]">
          悬停高亮链路，点击任意节点跳转
        </span>
      </div>

      <div
        className="w-full overflow-x-auto rounded-[16px] p-5"
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        <div className="relative mx-auto" style={{ width: canvasWidth, height: canvasHeight }}>
          {/* Column Headers */}
          {(
            [
              { x: COL_X[0], label: "触发源 (Triggers)" },
              { x: COL_X[1], label: "工作流 / 定时 / 脚本" },
              { x: COL_X[2], label: "执行 Bot / 目标群" },
            ] as const
          ).map((h) => (
            <div
              key={h.label}
              className="absolute top-0 flex items-center text-[11.5px] font-medium text-[var(--ink-muted)]"
              style={{ left: h.x, width: NODE_W, height: 22 }}
            >
              {h.label}
            </div>
          ))}

          {/* SVG Bezier Edges */}
          <svg
            width={canvasWidth}
            height={canvasHeight}
            className="pointer-events-none absolute inset-0"
            aria-hidden="true"
          >
            {edges.map((edge) => {
              const p1 = nodePos.get(edge.from);
              const p2 = nodePos.get(edge.to);
              if (!p1 || !p2) return null;
              const x1 = p1.x + NODE_W;
              const y1 = p1.y + ROW_H / 2;
              const x2 = p2.x;
              const y2 = p2.y + ROW_H / 2;
              const cx = (x1 + x2) / 2;
              const isHighlighted =
                !hoveredId || edge.from === hoveredId || edge.to === hoveredId;
              return (
                <path
                  key={edge.id}
                  d={`M ${x1} ${y1} C ${cx} ${y1}, ${cx} ${y2}, ${x2} ${y2}`}
                  fill="none"
                  stroke={
                    hoveredId && isHighlighted
                      ? "var(--accent)"
                      : edge.active
                        ? "var(--edge-strong)"
                        : "var(--edge-hairline)"
                  }
                  strokeWidth={hoveredId && isHighlighted ? 2 : 1.25}
                  strokeDasharray={edge.active ? undefined : "4 3"}
                  opacity={isHighlighted ? 0.9 : 0.22}
                  style={{ transition: "opacity 150ms ease, stroke 150ms ease" }}
                />
              );
            })}
          </svg>

          {/* Interactive HTML Nodes */}
          {columns.flat().map((node) => {
            const pos = nodePos.get(node.id);
            if (!pos) return null;
            const dimmed = highlightedNodes !== null && !highlightedNodes.has(node.id);
            const activeHover = hoveredId === node.id;
            return (
              <button
                key={node.id}
                type="button"
                onClick={node.onClick}
                onMouseEnter={() => setHoveredId(node.id)}
                onMouseLeave={() => setHoveredId(null)}
                className={cn(
                  "absolute flex items-center gap-2.5 rounded-[12px] px-3 text-left transition-all duration-150 cursor-pointer outline-none",
                  activeHover && "shadow-[var(--shadow-sm)]",
                )}
                style={{
                  left: pos.x,
                  top: pos.y,
                  width: NODE_W,
                  height: ROW_H,
                  background: "var(--bg-canvas)",
                  border: activeHover
                    ? "1px solid var(--accent)"
                    : "0.5px solid var(--edge-hairline)",
                  opacity: dimmed ? 0.35 : node.enabled ? 1 : 0.62,
                }}
              >
                {renderNodeIcon(node)}
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                    {node.title}
                  </div>
                  <div className="mt-0.5 truncate text-[11px] text-[var(--ink-muted)]">
                    {node.subtitle}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
