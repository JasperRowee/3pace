import React, { useEffect, useMemo, useRef, useState } from "react";
import type {
  AgentWakeup,
  ArtifactItem,
  Bot,
  ReviewDiffItem,
  TaskLineItem,
} from "@3pace/shared";
import { BotAvatar } from "@3pace/ui";
import {
  AlertCircle,
  ArrowUpRight,
  Bell,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Clock,
  FileCode2,
  FileText,
  Loader2,
  Repeat,
  RotateCcw,
  Slash,
  Square,
  Zap,
} from "lucide-react";
import { computeSimpleDiff, formatShortTime } from "../format.ts";

export interface InspectorTasksViewProps {
  tasks: TaskLineItem[];
  wakeups?: AgentWakeup[];
  diffs: ReviewDiffItem[];
  artifacts?: ArtifactItem[];
  bots?: Bot[];
  msgIdByTaskLineId?: Map<string, string>;
  stoppingTaskIds?: Record<string, boolean>;
  wakeupBusyId?: string | null;
  onStopTask?: (taskLineId: string) => void;
  onFireWakeup?: (wakeupId: string) => void;
  onCancelWakeup?: (wakeupId: string) => void;
  onJumpToMessage?: (messageId: string) => void;
  onRevertDiff: (diffId: string, decision: "reverted" | "accepted") => void;
  onPreviewArtifact?: (artifact: ArtifactItem) => void;
}

const MISSION_CONTROL_KEYFRAMES = `
@keyframes tp-mc-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.36; transform: scale(0.82); }
}
@keyframes tp-mc-spin {
  to { transform: rotate(360deg); }
}
.tp-mc-pulse {
  animation: tp-mc-pulse 1.8s ease-in-out infinite;
}
.tp-mc-spin {
  animation: tp-mc-spin 0.9s linear infinite;
}
@media (prefers-reduced-motion: reduce) {
  .tp-mc-pulse, .tp-mc-spin { animation: none; }
}
`;

function formatDurationCompact(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const remSec = sec % 60;
  if (min < 60) return remSec > 0 ? `${min}m ${remSec}s` : `${min}m`;
  const hr = Math.floor(min / 60);
  const remMin = min % 60;
  return remMin > 0 ? `${hr}h ${remMin}m` : `${hr}h`;
}

function formatRelativeCompleted(ts?: number | null, nowMs?: number): string {
  if (!ts || !Number.isFinite(ts)) return "刚刚";
  const now = nowMs ?? Date.now();
  const diffMin = Math.max(0, Math.floor((now - ts) / 60_000));
  if (diffMin < 1) return "刚刚";
  if (diffMin < 60) return `${diffMin}分钟前`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}小时前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

function taskStatusLabel(status: TaskLineItem["status"], phase?: string): string {
  if (phase === "awaiting_approval") return "待确认方案";
  if (phase === "cancelled") return "已取消";
  if (status === "running") return "进行中";
  if (status === "waiting_user") return "待确认";
  if (status === "done") return "已完成";
  if (status === "failed") return "已失败";
  return status;
}

function describeWakeupTrigger(w: AgentWakeup): string {
  switch (w.triggerKind) {
    case "on_bot_complete":
      return `等待 ${(w.targetBotName ?? "").trim() || "成员"} 完成后唤醒`;
    case "on_process_exit":
      return `等待后台进程${w.targetProcessId ? ` (${w.targetProcessId.slice(0, 8)})` : ""} 结束后唤醒`;
    case "on_file_change": {
      const fileLabel = w.targetFilePath ? w.targetFilePath.split("/").pop() || w.targetFilePath : "";
      return `监听文件变更${fileLabel ? `：${fileLabel}` : ""}`;
    }
    case "after_delay":
      return `定时触发${w.triggerAt ? ` · ${formatShortTime(w.triggerAt)}` : ""}`;
    default:
      return "条件触发唤醒";
  }
}

function StepStatusIcon({ status }: { status: string }) {
  if (status === "done") {
    return (
      <span
        style={{
          width: 14,
          height: 14,
          borderRadius: 999,
          background: "#18181B",
          color: "#FFFFFF",
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          flexShrink: 0,
        }}
      >
        <Check size={9} strokeWidth={2.6} />
      </span>
    );
  }
  if (status === "running") {
    return (
      <Loader2
        size={13.5}
        strokeWidth={2.1}
        className="tp-mc-spin"
        style={{ color: "#18181B", flexShrink: 0 }}
      />
    );
  }
  if (status === "blocked" || status === "failed") {
    return (
      <AlertCircle
        size={13.5}
        strokeWidth={2}
        style={{ color: "#DC2626", flexShrink: 0 }}
      />
    );
  }
  return (
    <Circle
      size={12.5}
      strokeWidth={1.75}
      style={{ color: "#A1A1AA", flexShrink: 0 }}
    />
  );
}

const ACTIVE_CARD_STYLE: React.CSSProperties = {
  borderRadius: 16,
  border: "0.5px solid rgba(15, 23, 42, 0.08)",
  background: "#FFFFFF",
  boxShadow: "0 1px 3px rgba(15, 23, 42, 0.04), 0 4px 12px rgba(15, 23, 42, 0.03)",
  overflow: "hidden",
  display: "flex",
  flexDirection: "column",
};

const COMPACT_CARD_STYLE: React.CSSProperties = {
  borderRadius: 14,
  border: "0.5px solid rgba(15, 23, 42, 0.08)",
  background: "#FFFFFF",
  boxShadow: "0 1px 2px rgba(15, 23, 42, 0.03)",
  overflow: "hidden",
  display: "flex",
  flexDirection: "column",
};

const SECTION_HEADER_STYLE: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  fontSize: 11.5,
  fontWeight: 600,
  color: "#71717A",
  padding: "0 2px",
  letterSpacing: "0.01em",
};

export function InspectorTasksView({
  tasks,
  wakeups = [],
  diffs,
  artifacts = [],
  bots = [],
  msgIdByTaskLineId,
  stoppingTaskIds = {},
  wakeupBusyId = null,
  onStopTask,
  onFireWakeup,
  onCancelWakeup,
  onJumpToMessage,
  onRevertDiff,
  onPreviewArtifact,
}: InspectorTasksViewProps) {
  const [expandedTaskIds, setExpandedTaskIds] = useState<Record<string, boolean>>({});
  const [expandedDiffId, setExpandedDiffId] = useState<string | null>(null);
  const [completedOpenOverride, setCompletedOpenOverride] = useState<boolean | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const activeSectionRef = useRef<HTMLDivElement | null>(null);
  const wakeupsSectionRef = useRef<HTMLDivElement | null>(null);
  const deliverablesSectionRef = useRef<HTMLDivElement | null>(null);
  const completedSectionRef = useRef<HTMLDivElement | null>(null);

  const botById = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots]);
  const botByName = useMemo(
    () => new Map(bots.map((b) => [(b.name ?? "").trim().toLowerCase(), b])),
    [bots],
  );

  const activeTasks = useMemo(
    () => tasks.filter((tl) => tl.status === "running" || tl.status === "waiting_user"),
    [tasks],
  );
  const completedTasks = useMemo(
    () => tasks.filter((tl) => tl.status !== "running" && tl.status !== "waiting_user"),
    [tasks],
  );

  const deliverablesCount = artifacts.length + diffs.length;
  const completedSectionOpen = completedOpenOverride ?? activeTasks.length === 0;

  // Live 1-second timer only while there is at least one active task
  useEffect(() => {
    if (activeTasks.length === 0) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [activeTasks.length]);

  const resolveTaskMessageId = (tl: TaskLineItem): string | null =>
    tl.cardMessageId ||
    tl.liveTaskCard?.loopState?.cardMessageId ||
    msgIdByTaskLineId?.get(tl.id) ||
    null;

  const scrollToSection = (ref: React.RefObject<HTMLDivElement | null>) => {
    ref.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const statTiles = [
    {
      key: "active",
      label: "进行中",
      count: activeTasks.length,
      pulse: activeTasks.length > 0,
      onClick: () => {
        if (activeTasks.length > 0) scrollToSection(activeSectionRef);
      },
    },
    {
      key: "wakeups",
      label: "待唤醒",
      count: wakeups.length,
      pulse: false,
      onClick: () => {
        if (wakeups.length > 0) scrollToSection(wakeupsSectionRef);
      },
    },
    {
      key: "deliverables",
      label: "产出/变更",
      count: deliverablesCount,
      pulse: false,
      onClick: () => {
        if (deliverablesCount > 0) scrollToSection(deliverablesSectionRef);
      },
    },
    {
      key: "completed",
      label: "已完成",
      count: completedTasks.length,
      pulse: false,
      onClick: () => {
        if (completedTasks.length > 0) {
          setCompletedOpenOverride(true);
          window.requestAnimationFrame(() => scrollToSection(completedSectionRef));
        }
      },
    },
  ];

  const isCompletelyEmpty =
    tasks.length === 0 && wakeups.length === 0 && artifacts.length === 0 && diffs.length === 0;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <style>{MISSION_CONTROL_KEYFRAMES}</style>

      {/* 1. Mission Control Summary Strip */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
          gap: 6,
        }}
      >
        {statTiles.map((tile) => {
          const hasItems = tile.count > 0;
          return (
            <button
              key={tile.key}
              type="button"
              onClick={tile.onClick}
              className={hasItems ? "tp-tap" : undefined}
              style={{
                borderRadius: 12,
                border: "0.5px solid rgba(15, 23, 42, 0.08)",
                background: "#FFFFFF",
                boxShadow: "0 1px 2px rgba(15, 23, 42, 0.03)",
                padding: "9px 6px 8px",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                gap: 3,
                cursor: hasItems ? "pointer" : "default",
                outline: "none",
              }}
            >
              <div
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 5,
                  lineHeight: 1.1,
                }}
              >
                {tile.pulse && (
                  <span
                    className="tp-mc-pulse"
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: 999,
                      background: "#18181B",
                      flexShrink: 0,
                    }}
                  />
                )}
                <span
                  className="tp-tabular"
                  style={{
                    fontSize: 16,
                    fontWeight: 650,
                    fontVariantNumeric: "tabular-nums",
                    letterSpacing: "-0.02em",
                    color: hasItems ? "#18181B" : "#A1A1AA",
                  }}
                >
                  {tile.count}
                </span>
              </div>
              <span
                style={{
                  fontSize: 10.5,
                  fontWeight: 500,
                  color: hasItems ? "#71717A" : "#A1A1AA",
                  whiteSpace: "nowrap",
                }}
              >
                {tile.label}
              </span>
            </button>
          );
        })}
      </div>

      {/* Empty State */}
      {isCompletelyEmpty && (
        <div
          style={{
            padding: "32px 16px",
            borderRadius: 16,
            border: "0.5px dashed #D4D4D8",
            background: "#FFFFFF",
            textAlign: "center",
            fontSize: 12.5,
            color: "#71717A",
            lineHeight: 1.6,
          }}
        >
          暂无运行中任务、待触发唤醒、产出文件或待审变更。
        </div>
      )}

      {/* 2. Active Running Tasks (进行中) */}
      {activeTasks.length > 0 && (
        <div ref={activeSectionRef} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={SECTION_HEADER_STYLE}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <span
                className="tp-mc-pulse"
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: 999,
                  background: "#18181B",
                  flexShrink: 0,
                }}
              />
              <span>进行中</span>
            </span>
            <span
              className="tp-tabular"
              style={{ color: "#A1A1AA", fontVariantNumeric: "tabular-nums" }}
            >
              {activeTasks.length}
            </span>
          </div>

          {activeTasks.map((tl) => {
            const targetMessageId = resolveTaskMessageId(tl);
            const leadBot = botById.get(tl.leadBotId);
            const loopState = tl.liveTaskCard?.loopState;
            const isStopping = Boolean(stoppingTaskIds[tl.id]);
            const isRunning = tl.status === "running";
            const totalSteps = tl.steps.length;
            const doneSteps = tl.steps.filter((s) => s.status === "done").length;
            const pct =
              typeof tl.progressPct === "number"
                ? Math.max(0, Math.min(100, Math.round(tl.progressPct)))
                : totalSteps > 0
                  ? Math.max(0, Math.min(100, Math.round((doneSteps / totalSteps) * 100)))
                  : isRunning
                    ? 24
                    : 0;

            const startTs = tl.liveTaskCard?.startedAt ?? tl.createdAt ?? tl.updatedAt;
            const elapsedMs = startTs && Number.isFinite(startTs) ? Math.max(0, nowMs - startTs) : 0;
            const silentMs =
              isRunning && tl.updatedAt && Number.isFinite(tl.updatedAt)
                ? Math.max(0, nowMs - tl.updatedAt)
                : 0;
            const showSilentTimer = isRunning && silentMs >= 15_000;

            const currentStep =
              tl.steps.find((s) => s.status === "running") ??
              tl.steps.find((s) => s.status === "blocked") ??
              null;

            const hasChecklist = totalSteps > 0 || tl.subagents.length > 0;
            const isExpanded = expandedTaskIds[tl.id] ?? true;

            // Collect unique assignee bots from steps beyond leadBot
            const extraAssignees: string[] = [];
            const leadNameLower = (leadBot?.name ?? "").trim().toLowerCase();
            for (const s of tl.steps) {
              const name = (s.assigneeName ?? "").trim();
              if (!name) continue;
              const lower = name.toLowerCase();
              if (lower === leadNameLower) continue;
              if (!extraAssignees.some((x) => x.toLowerCase() === lower)) {
                extraAssignees.push(name);
              }
            }

            const statusBadge =
              tl.liveTaskCard?.phase === "awaiting_approval" || tl.status === "waiting_user"
                ? taskStatusLabel(tl.status, tl.liveTaskCard?.phase)
                : null;

            return (
              <div key={tl.id} style={ACTIVE_CARD_STYLE}>
                {/* Card Body */}
                <div style={{ padding: "12px 13px 11px", display: "flex", flexDirection: "column", gap: 9 }}>
                  {/* Row 1: Breathing Dark Dot + Title + Live Elapsed / Silent Timer */}
                  <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 8 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, flex: 1, paddingTop: 1 }}>
                      {isRunning ? (
                        <span
                          className="tp-mc-pulse"
                          style={{
                            width: 7.5,
                            height: 7.5,
                            borderRadius: 999,
                            background: "#18181B",
                            flexShrink: 0,
                          }}
                        />
                      ) : (
                        <span
                          style={{
                            width: 7.5,
                            height: 7.5,
                            borderRadius: 999,
                            border: "1.5px solid #71717A",
                            background: "#FFFFFF",
                            flexShrink: 0,
                          }}
                        />
                      )}
                      <span
                        style={{
                          fontSize: 13.5,
                          fontWeight: 600,
                          color: "#18181B",
                          letterSpacing: "-0.01em",
                          lineHeight: 1.35,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {(tl.title ?? "").trim() || "协作任务"}
                      </span>
                    </div>

                    <div style={{ display: "inline-flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
                      {showSilentTimer && (
                        <span
                          className="tp-tabular"
                          style={{
                            padding: "2px 6px",
                            borderRadius: 999,
                            border: "0.5px solid #E4E4E7",
                            background: "#FAFAFA",
                            color: "#71717A",
                            fontSize: 10.5,
                            fontWeight: 500,
                            fontVariantNumeric: "tabular-nums",
                            whiteSpace: "nowrap",
                          }}
                        >
                          静默 {formatDurationCompact(silentMs)}
                        </span>
                      )}
                      <span
                        className="tp-tabular"
                        style={{
                          padding: "2px 7px",
                          borderRadius: 999,
                          background: "#F4F4F5",
                          color: "#18181B",
                          fontSize: 10.5,
                          fontWeight: 600,
                          fontVariantNumeric: "tabular-nums",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {formatDurationCompact(elapsedMs)}
                      </span>
                    </div>
                  </div>

                  {/* Row 2: Thin Monochrome Progress Bar + done/total ratio */}
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <div
                      style={{
                        flex: 1,
                        height: 3,
                        borderRadius: 999,
                        background: "#F4F4F5",
                        overflow: "hidden",
                      }}
                    >
                      <div
                        style={{
                          width: `${Math.max(pct, isRunning ? 10 : 0)}%`,
                          height: "100%",
                          borderRadius: 999,
                          background: isRunning ? "#18181B" : "#71717A",
                          transition: "width 240ms ease",
                        }}
                      />
                    </div>
                    <span
                      className="tp-tabular"
                      style={{
                        fontSize: 11,
                        fontWeight: 600,
                        color: "#18181B",
                        fontVariantNumeric: "tabular-nums",
                        flexShrink: 0,
                      }}
                    >
                      {totalSteps > 0 ? `${doneSteps}/${totalSteps}` : `${pct}%`}
                    </span>
                  </div>

                  {/* Row 3: Current Active Step Highlight */}
                  {currentStep && (
                    <div
                      style={{
                        borderRadius: 10,
                        border: "0.5px solid rgba(15, 23, 42, 0.06)",
                        background: "#FAFAFA",
                        padding: "6px 9px",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, flex: 1 }}>
                        <StepStatusIcon status={currentStep.status} />
                        <span
                          style={{
                            fontSize: 12,
                            fontWeight: 550,
                            color: "#18181B",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {currentStep.title}
                        </span>
                      </div>
                      {(currentStep.assigneeName ?? "").trim() && (
                        <span
                          style={{
                            fontSize: 10.5,
                            color: "#71717A",
                            flexShrink: 0,
                          }}
                        >
                          {currentStep.assigneeName}
                        </span>
                      )}
                    </div>
                  )}

                  {/* Row 4: Assigned Bot Chips + Loop Round + Subagent Worker Badges */}
                  <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 5 }}>
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 5,
                        padding: "2px 8px 2px 4px",
                        borderRadius: 999,
                        background: "#F4F4F5",
                        color: "#18181B",
                        fontSize: 11,
                        fontWeight: 500,
                        maxWidth: "100%",
                      }}
                    >
                      <BotAvatar
                        bot={leadBot ?? { id: tl.leadBotId || tl.id, name: "AI" }}
                        size={15}
                        staticOnly
                      />
                      <span
                        style={{
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {leadBot?.name ?? "AI 助手"}
                      </span>
                    </span>

                    {statusBadge && (
                      <span
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          padding: "2px 7px",
                          borderRadius: 999,
                          border: "0.5px solid #E4E4E7",
                          background: "#FAFAFA",
                          color: "#18181B",
                          fontSize: 10.5,
                          fontWeight: 550,
                        }}
                      >
                        {statusBadge}
                      </span>
                    )}

                    {loopState && (
                      <span
                        className="tp-tabular"
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 3.5,
                          padding: "2px 7px",
                          borderRadius: 999,
                          background: "#F4F4F5",
                          color: "#52525B",
                          fontSize: 10.5,
                          fontWeight: 500,
                          fontVariantNumeric: "tabular-nums",
                        }}
                      >
                        <Repeat size={10} />
                        <span>
                          第 {loopState.currentRound}
                          {loopState.maxRounds ? `/${loopState.maxRounds}` : ""} 轮
                        </span>
                      </span>
                    )}

                    {extraAssignees.map((name) => {
                      const matchedBot = botByName.get(name.toLowerCase());
                      return (
                        <span
                          key={name}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 4,
                            padding: matchedBot ? "2px 7px 2px 4px" : "2px 7px",
                            borderRadius: 999,
                            border: "0.5px solid #E4E4E7",
                            background: "#FFFFFF",
                            color: "#52525B",
                            fontSize: 10.5,
                            fontWeight: 500,
                          }}
                        >
                          {matchedBot && <BotAvatar bot={matchedBot} size={13} staticOnly />}
                          <span>{name}</span>
                        </span>
                      );
                    })}

                    {tl.subagents.map((sub) => (
                      <span
                        key={sub.id}
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 4.5,
                          padding: "2px 7px",
                          borderRadius: 999,
                          border: "0.5px solid #E4E4E7",
                          background: "#FFFFFF",
                          color: sub.status === "running" ? "#18181B" : "#71717A",
                          fontSize: 10.5,
                          fontWeight: 500,
                        }}
                      >
                        <span
                          className={sub.status === "running" ? "tp-mc-pulse" : undefined}
                          style={{
                            width: 5,
                            height: 5,
                            borderRadius: 999,
                            background:
                              sub.status === "running"
                                ? "#18181B"
                                : sub.status === "failed"
                                  ? "#DC2626"
                                  : "#A1A1AA",
                            flexShrink: 0,
                          }}
                        />
                        <span>子代理 · {sub.role}</span>
                      </span>
                    ))}
                  </div>

                  {/* Row 5: Expandable Step Checklist Toggle */}
                  {hasChecklist && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 6, paddingTop: 2 }}>
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedTaskIds((prev) => ({ ...prev, [tl.id]: !isExpanded }))
                        }
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          width: "100%",
                          padding: "3px 0",
                          border: "none",
                          background: "transparent",
                          color: "#71717A",
                          fontSize: 11,
                          fontWeight: 550,
                          cursor: "pointer",
                          textAlign: "left",
                        }}
                      >
                        <span>
                          执行步骤{totalSteps > 0 ? ` (${doneSteps}/${totalSteps})` : ""}
                        </span>
                        {isExpanded ? (
                          <ChevronDown size={13} style={{ color: "#A1A1AA" }} />
                        ) : (
                          <ChevronRight size={13} style={{ color: "#A1A1AA" }} />
                        )}
                      </button>

                      {isExpanded && (
                        <div
                          style={{
                            display: "flex",
                            flexDirection: "column",
                            gap: 6,
                            padding: "8px 10px",
                            borderRadius: 10,
                            background: "#FAFAFA",
                            border: "0.5px solid rgba(15, 23, 42, 0.05)",
                          }}
                        >
                          {tl.steps.map((s) => (
                            <div
                              key={s.id}
                              style={{
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: 8,
                                fontSize: 12,
                                lineHeight: 1.4,
                              }}
                            >
                              <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0, flex: 1 }}>
                                <StepStatusIcon status={s.status} />
                                <span
                                  style={{
                                    overflow: "hidden",
                                    textOverflow: "ellipsis",
                                    whiteSpace: "nowrap",
                                    color:
                                      s.status === "done"
                                        ? "#71717A"
                                        : s.status === "running"
                                          ? "#18181B"
                                          : s.status === "blocked"
                                            ? "#DC2626"
                                            : "#52525B",
                                    fontWeight: s.status === "running" ? 550 : 400,
                                  }}
                                >
                                  {s.title}
                                </span>
                              </div>
                              {(s.assigneeName ?? "").trim() && (
                                <span style={{ fontSize: 10.5, color: "#A1A1AA", flexShrink: 0 }}>
                                  {s.assigneeName}
                                </span>
                              )}
                            </div>
                          ))}

                          {tl.subagents.some((sub) => (sub.summary ?? "").trim()) && (
                            <div
                              style={{
                                display: "flex",
                                flexDirection: "column",
                                gap: 5,
                                paddingTop: tl.steps.length > 0 ? 6 : 0,
                                borderTop:
                                  tl.steps.length > 0 ? "0.5px solid #E4E4E7" : "none",
                              }}
                            >
                              {tl.subagents
                                .filter((sub) => (sub.summary ?? "").trim())
                                .map((sub) => (
                                  <div
                                    key={sub.id}
                                    style={{
                                      fontSize: 11,
                                      color: "#71717A",
                                      lineHeight: 1.45,
                                    }}
                                  >
                                    <span style={{ fontWeight: 550, color: "#18181B" }}>
                                      {sub.role}：
                                    </span>
                                    <span>{sub.summary}</span>
                                  </div>
                                ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Clean Action Footer: 前往气泡 + 停止 */}
                {(Boolean(onJumpToMessage && targetMessageId) || Boolean(onStopTask)) && (
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "flex-end",
                      gap: 7,
                      padding: "8px 12px",
                      background: "#FAFAFA",
                      borderTop: "0.5px solid rgba(15, 23, 42, 0.06)",
                    }}
                  >
                    {onJumpToMessage && targetMessageId && (
                      <button
                        type="button"
                        onClick={() => onJumpToMessage(targetMessageId)}
                        className="tp-tap"
                        style={{
                          height: 28,
                          minHeight: 28,
                          padding: "0 10px",
                          borderRadius: 999,
                          border: "0.5px solid #E4E4E7",
                          background: "#FFFFFF",
                          color: "#18181B",
                          fontSize: 11.5,
                          fontWeight: 500,
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          gap: 4,
                          cursor: "pointer",
                        }}
                      >
                        <ArrowUpRight size={12.5} strokeWidth={1.9} />
                        <span>前往气泡</span>
                      </button>
                    )}

                    {onStopTask && (
                      <button
                        type="button"
                        disabled={isStopping}
                        onClick={() => onStopTask(tl.id)}
                        className="tp-tap"
                        style={{
                          height: 28,
                          minHeight: 28,
                          padding: "0 11px",
                          borderRadius: 999,
                          border: "0.5px solid #E4E4E7",
                          background: "#FFFFFF",
                          color: "#18181B",
                          fontSize: 11.5,
                          fontWeight: 550,
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          gap: 4.5,
                          cursor: isStopping ? "default" : "pointer",
                          opacity: isStopping ? 0.5 : 1,
                        }}
                      >
                        {isStopping ? (
                          <Loader2 size={11} className="tp-mc-spin" />
                        ) : (
                          <Square size={8.5} fill="currentColor" strokeWidth={1.6} />
                        )}
                        <span>{isStopping ? "停止中" : "停止"}</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* 3. Pending Wakeups (待触发唤醒) */}
      {wakeups.length > 0 && (
        <div ref={wakeupsSectionRef} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={SECTION_HEADER_STYLE}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
              <Bell size={12} />
              <span>待触发唤醒</span>
            </span>
            <span
              className="tp-tabular"
              style={{ color: "#A1A1AA", fontVariantNumeric: "tabular-nums" }}
            >
              {wakeups.length}
            </span>
          </div>

          {wakeups.map((w) => {
            const busy = wakeupBusyId === w.id;
            const subscriberBot = botById.get(w.subscriberBotId);
            const instructionText = (w.instruction ?? "").trim();
            const targetBotText = (w.targetBotName ?? "").trim();

            return (
              <div key={w.id} style={ACTIVE_CARD_STYLE}>
                <div style={{ padding: "11px 13px", display: "flex", flexDirection: "column", gap: 8 }}>
                  {/* Header: Subscriber Bot + Badge + Jump */}
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0, flex: 1 }}>
                      <BotAvatar
                        bot={subscriberBot ?? { id: w.subscriberBotId, name: w.subscriberBotName || "AI" }}
                        size={18}
                        staticOnly
                      />
                      <span
                        style={{
                          fontSize: 13,
                          fontWeight: 600,
                          color: "#18181B",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {w.subscriberBotName}
                      </span>
                    </div>

                    <div style={{ display: "inline-flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
                      <span
                        style={{
                          padding: "2px 7px",
                          borderRadius: 999,
                          background: "#F4F4F5",
                          color: "#52525B",
                          fontSize: 10.5,
                          fontWeight: 550,
                        }}
                      >
                        待唤醒
                      </span>
                      {w.cardMessageId && onJumpToMessage && (
                        <button
                          type="button"
                          onClick={() => onJumpToMessage(w.cardMessageId!)}
                          title="前往气泡"
                          aria-label="前往气泡"
                          className="tp-tap"
                          style={{
                            width: 26,
                            height: 26,
                            minWidth: 26,
                            minHeight: 26,
                            padding: 0,
                            borderRadius: 8,
                            border: "none",
                            background: "transparent",
                            color: "#71717A",
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            cursor: "pointer",
                          }}
                        >
                          <ArrowUpRight size={13.5} strokeWidth={1.9} />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Structured Trigger Condition / Target Bot / Scheduled Time Chips */}
                  <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 5 }}>
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 4.5,
                        padding: "3px 8px",
                        borderRadius: 8,
                        background: "#FAFAFA",
                        border: "0.5px solid #E4E4E7",
                        color: "#18181B",
                        fontSize: 11.5,
                        fontWeight: 500,
                      }}
                    >
                      <Bell size={11} style={{ color: "#71717A", flexShrink: 0 }} />
                      <span>{describeWakeupTrigger(w)}</span>
                    </span>

                    {targetBotText && w.triggerKind !== "on_bot_complete" && (
                      <span
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 4,
                          padding: "3px 8px",
                          borderRadius: 8,
                          background: "#F4F4F5",
                          color: "#52525B",
                          fontSize: 11,
                          fontWeight: 500,
                        }}
                      >
                        目标：{targetBotText}
                      </span>
                    )}

                    {w.triggerAt && w.triggerKind !== "after_delay" && (
                      <span
                        className="tp-tabular"
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 4,
                          padding: "3px 8px",
                          borderRadius: 8,
                          background: "#F4F4F5",
                          color: "#52525B",
                          fontSize: 11,
                          fontWeight: 500,
                          fontVariantNumeric: "tabular-nums",
                        }}
                      >
                        <Clock size={10.5} />
                        <span>{formatShortTime(w.triggerAt)}</span>
                      </span>
                    )}
                  </div>

                  {/* Instruction Quote */}
                  {instructionText && (
                    <div
                      style={{
                        fontSize: 12,
                        color: "#52525B",
                        lineHeight: 1.5,
                        background: "#FAFAFA",
                        border: "0.5px solid rgba(15, 23, 42, 0.05)",
                        borderRadius: 10,
                        padding: "7px 9px",
                      }}
                    >
                      {instructionText}
                    </div>
                  )}
                </div>

                {/* Wakeup Action Footer */}
                {(onCancelWakeup || onFireWakeup) && (
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "flex-end",
                      gap: 7,
                      padding: "8px 12px",
                      background: "#FAFAFA",
                      borderTop: "0.5px solid rgba(15, 23, 42, 0.06)",
                    }}
                  >
                    {onCancelWakeup && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => onCancelWakeup(w.id)}
                        className="tp-tap"
                        style={{
                          height: 28,
                          minHeight: 28,
                          padding: "0 11px",
                          borderRadius: 999,
                          border: "0.5px solid #E4E4E7",
                          background: "#FFFFFF",
                          color: "#52525B",
                          fontSize: 11.5,
                          fontWeight: 500,
                          cursor: busy ? "default" : "pointer",
                          opacity: busy ? 0.55 : 1,
                        }}
                      >
                        取消
                      </button>
                    )}
                    {onFireWakeup && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => onFireWakeup(w.id)}
                        className="tp-tap"
                        style={{
                          height: 28,
                          minHeight: 28,
                          padding: "0 12px",
                          borderRadius: 999,
                          border: "none",
                          background: "#18181B",
                          color: "#FFFFFF",
                          fontSize: 11.5,
                          fontWeight: 550,
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          gap: 4.5,
                          cursor: busy ? "default" : "pointer",
                          opacity: busy ? 0.55 : 1,
                        }}
                      >
                        {busy ? <Loader2 size={11} className="tp-mc-spin" /> : <Zap size={11.5} />}
                        <span>立即唤醒</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* 4. Deliverables (产出与变更) */}
      {deliverablesCount > 0 && (
        <div ref={deliverablesSectionRef} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={SECTION_HEADER_STYLE}>
            <span>产出与变更</span>
            <span
              className="tp-tabular"
              style={{ color: "#A1A1AA", fontVariantNumeric: "tabular-nums" }}
            >
              {deliverablesCount}
            </span>
          </div>

          {/* Clickable Artifact / File Cards */}
          {artifacts.map((art) => (
            <button
              key={art.id}
              type="button"
              onClick={() => onPreviewArtifact?.(art)}
              className="tp-tap"
              style={{
                width: "100%",
                borderRadius: 14,
                border: "0.5px solid rgba(15, 23, 42, 0.08)",
                background: "#FFFFFF",
                boxShadow: "0 1px 2px rgba(15, 23, 42, 0.03)",
                padding: "10px 12px",
                color: "#18181B",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
                textAlign: "left",
                cursor: "pointer",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0, flex: 1 }}>
                <span
                  style={{
                    width: 30,
                    height: 30,
                    borderRadius: 9,
                    background: "#F4F4F5",
                    color: "#52525B",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    flexShrink: 0,
                  }}
                >
                  <FileText size={14.5} strokeWidth={1.85} />
                </span>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div
                    style={{
                      fontSize: 13,
                      fontWeight: 550,
                      color: "#18181B",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {art.title}
                  </div>
                  <div style={{ fontSize: 11, color: "#71717A", marginTop: 1.5 }}>
                    {art.createdByName} · {(art.kind ?? "file").toUpperCase()}
                  </div>
                </div>
              </div>
              <ChevronRight size={14} style={{ color: "#A1A1AA", flexShrink: 0 }} />
            </button>
          ))}

          {/* Review Diff Cards */}
          {diffs.map((diff) => {
            const isDiffExpanded = expandedDiffId === diff.id;
            const lines = isDiffExpanded
              ? computeSimpleDiff(diff.beforeText ?? "", diff.afterText ?? "")
              : [];

            return (
              <div key={diff.id} style={COMPACT_CARD_STYLE}>
                <div style={{ padding: "11px 12px", display: "flex", flexDirection: "column", gap: 6 }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0, flex: 1 }}>
                      <FileCode2 size={14} strokeWidth={1.85} style={{ color: "#71717A", flexShrink: 0 }} />
                      <span
                        style={{
                          fontSize: 13,
                          fontWeight: 600,
                          color: "#18181B",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {diff.targetTitle}
                      </span>
                    </div>
                    <span
                      className="tp-tabular"
                      style={{
                        fontSize: 11,
                        fontFamily: "var(--font-mono)",
                        fontVariantNumeric: "tabular-nums",
                        padding: "2px 7px",
                        borderRadius: 999,
                        background: "#F4F4F5",
                        color: "#18181B",
                        fontWeight: 550,
                        flexShrink: 0,
                      }}
                    >
                      +{diff.additions} / -{diff.deletions}
                    </span>
                  </div>

                  <div style={{ fontSize: 12, color: "#71717A", lineHeight: 1.45 }}>
                    <span style={{ fontWeight: 550, color: "#52525B" }}>{diff.botName}</span>
                    {(diff.summary ?? "").trim() ? `：${diff.summary}` : ""}
                  </div>

                  {isDiffExpanded && (
                    <pre
                      style={{
                        margin: "4px 0 0",
                        padding: "8px 10px",
                        borderRadius: 10,
                        border: "0.5px solid #E4E4E7",
                        background: "#FAFAFA",
                        fontFamily: "var(--font-mono)",
                        fontSize: 11,
                        overflowX: "auto",
                        lineHeight: 1.5,
                        color: "#18181B",
                      }}
                    >
                      {lines.map((l, idx) => (
                        <div
                          key={idx}
                          style={{
                            opacity: l.type === "del" ? 0.52 : 1,
                            fontWeight: l.type === "add" ? 600 : 400,
                          }}
                        >
                          {l.type === "add" ? "+ " : l.type === "del" ? "- " : "  "}
                          {l.text}
                        </div>
                      ))}
                    </pre>
                  )}
                </div>

                {/* Diff Action Footer */}
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    padding: "8px 12px",
                    background: "#FAFAFA",
                    borderTop: "0.5px solid rgba(15, 23, 42, 0.06)",
                    flexWrap: "wrap",
                  }}
                >
                  <button
                    type="button"
                    onClick={() => setExpandedDiffId(isDiffExpanded ? null : diff.id)}
                    className="tp-tap"
                    style={{
                      height: 27,
                      minHeight: 27,
                      padding: "0 10px",
                      borderRadius: 999,
                      border: "0.5px solid #E4E4E7",
                      background: "#FFFFFF",
                      color: "#52525B",
                      fontSize: 11,
                      fontWeight: 500,
                      cursor: "pointer",
                    }}
                  >
                    {isDiffExpanded ? "收起 Diff" : "查看 Diff"}
                  </button>

                  <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    {diff.status === "pending" ? (
                      <>
                        <button
                          type="button"
                          onClick={() => onRevertDiff(diff.id, "reverted")}
                          className="tp-tap"
                          style={{
                            height: 27,
                            minHeight: 27,
                            padding: "0 10px",
                            borderRadius: 999,
                            border: "0.5px solid #E4E4E7",
                            background: "#FFFFFF",
                            color: "#18181B",
                            fontSize: 11,
                            fontWeight: 500,
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 4,
                            cursor: "pointer",
                          }}
                        >
                          <RotateCcw size={11} />
                          <span>一键撤回</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onRevertDiff(diff.id, "accepted")}
                          className="tp-tap"
                          style={{
                            height: 27,
                            minHeight: 27,
                            padding: "0 11px",
                            borderRadius: 999,
                            border: "none",
                            background: "#18181B",
                            color: "#FFFFFF",
                            fontSize: 11,
                            fontWeight: 550,
                            cursor: "pointer",
                          }}
                        >
                          确认保留
                        </button>
                      </>
                    ) : (
                      <span
                        style={{
                          padding: "3px 8px",
                          borderRadius: 999,
                          background: "#F4F4F5",
                          color: "#71717A",
                          fontSize: 11,
                          fontWeight: 500,
                        }}
                      >
                        {diff.status === "reverted"
                          ? "已撤回"
                          : diff.status === "partial"
                            ? "部分确认"
                            : "已接受"}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* 5. Completed History (已完成 — Clean Collapsible Section) */}
      {completedTasks.length > 0 && (
        <div ref={completedSectionRef} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <button
            type="button"
            onClick={() => setCompletedOpenOverride(!completedSectionOpen)}
            style={{
              width: "100%",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              padding: "6px 10px",
              borderRadius: 11,
              border: "0.5px solid rgba(15, 23, 42, 0.07)",
              background: "#F4F4F5",
              color: "#52525B",
              fontSize: 12,
              fontWeight: 600,
              cursor: "pointer",
              textAlign: "left",
            }}
          >
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              {completedSectionOpen ? (
                <ChevronDown size={13.5} style={{ color: "#71717A" }} />
              ) : (
                <ChevronRight size={13.5} style={{ color: "#71717A" }} />
              )}
              <span>已完成历史</span>
              <span
                className="tp-tabular"
                style={{
                  padding: "1px 6.5px",
                  borderRadius: 999,
                  background: "#FFFFFF",
                  color: "#18181B",
                  fontSize: 10.5,
                  fontWeight: 600,
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                {completedTasks.length}
              </span>
            </span>
            <span style={{ fontSize: 11, fontWeight: 450, color: "#71717A" }}>
              {completedSectionOpen ? "收起" : "展开查看"}
            </span>
          </button>

          {completedSectionOpen && (
            <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
              {completedTasks.map((tl) => {
                const targetMessageId = resolveTaskMessageId(tl);
                const leadBot = botById.get(tl.leadBotId);
                const isCancelled = tl.liveTaskCard?.phase === "cancelled";
                const isFailed = tl.status === "failed" && !isCancelled;
                const totalSteps = tl.steps.length;
                const doneSteps = tl.steps.filter((s) => s.status === "done").length;
                const hasDetails = totalSteps > 0 || tl.subagents.length > 0;
                const isExpanded = Boolean(expandedTaskIds[tl.id]);

                const startTs = tl.liveTaskCard?.startedAt ?? tl.createdAt;
                const endTs = tl.completedAt ?? tl.updatedAt;
                const durationMs =
                  startTs && endTs && Number.isFinite(startTs) && Number.isFinite(endTs) && endTs > startTs
                    ? endTs - startTs
                    : null;
                const relFinished = formatRelativeCompleted(endTs ?? startTs, nowMs);

                return (
                  <div key={tl.id} style={COMPACT_CARD_STYLE}>
                    <div
                      onClick={() => {
                        if (!hasDetails) return;
                        setExpandedTaskIds((prev) => ({ ...prev, [tl.id]: !isExpanded }));
                      }}
                      style={{
                        padding: "10px 12px",
                        display: "flex",
                        flexDirection: "column",
                        gap: 5,
                        cursor: hasDetails ? "pointer" : "default",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0, flex: 1 }}>
                          {isFailed ? (
                            <AlertCircle size={13.5} strokeWidth={1.9} style={{ color: "#DC2626", flexShrink: 0 }} />
                          ) : isCancelled ? (
                            <Slash size={12.5} strokeWidth={1.9} style={{ color: "#A1A1AA", flexShrink: 0 }} />
                          ) : (
                            <CheckCircle2 size={13.5} strokeWidth={1.9} style={{ color: "#18181B", flexShrink: 0 }} />
                          )}
                          <span
                            style={{
                              fontSize: 13,
                              fontWeight: 550,
                              color: isCancelled ? "#71717A" : "#18181B",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {(tl.title ?? "").trim() || "协作任务"}
                          </span>
                        </div>

                        <div style={{ display: "inline-flex", alignItems: "center", gap: 3, flexShrink: 0 }}>
                          {onJumpToMessage && targetMessageId && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onJumpToMessage(targetMessageId);
                              }}
                              title="前往结果气泡"
                              aria-label="前往结果气泡"
                              className="tp-tap"
                              style={{
                                width: 26,
                                height: 26,
                                minWidth: 26,
                                minHeight: 26,
                                padding: 0,
                                borderRadius: 8,
                                border: "none",
                                background: "transparent",
                                color: "#71717A",
                                display: "inline-flex",
                                alignItems: "center",
                                justifyContent: "center",
                                cursor: "pointer",
                              }}
                            >
                              <ArrowUpRight size={13.5} strokeWidth={1.9} />
                            </button>
                          )}
                          {hasDetails && (
                            isExpanded ? (
                              <ChevronDown size={13} style={{ color: "#A1A1AA" }} />
                            ) : (
                              <ChevronRight size={13} style={{ color: "#A1A1AA" }} />
                            )
                          )}
                        </div>
                      </div>

                      {/* Meta line: Bot · Completion count · Duration · Finished time */}
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          fontSize: 11,
                          color: "#71717A",
                          paddingLeft: 20,
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, flexWrap: "wrap" }}>
                          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {leadBot?.name ?? "AI 助手"}
                          </span>
                          {totalSteps > 0 && (
                            <span
                              className="tp-tabular"
                              style={{ color: "#52525B", fontVariantNumeric: "tabular-nums" }}
                            >
                              · {doneSteps}/{totalSteps} 步
                            </span>
                          )}
                          {durationMs !== null && (
                            <span
                              className="tp-tabular"
                              style={{ color: "#A1A1AA", fontVariantNumeric: "tabular-nums" }}
                            >
                              · 用时 {formatDurationCompact(durationMs)}
                            </span>
                          )}
                        </div>
                        <span
                          className="tp-tabular"
                          style={{ color: "#A1A1AA", fontSize: 10.5, flexShrink: 0, fontVariantNumeric: "tabular-nums" }}
                        >
                          {relFinished}
                        </span>
                      </div>
                    </div>

                    {/* Expanded Completed Steps */}
                    {hasDetails && isExpanded && (
                      <div
                        style={{
                          borderTop: "0.5px solid rgba(15, 23, 42, 0.06)",
                          background: "#FAFAFA",
                          padding: "8px 12px 10px",
                          display: "flex",
                          flexDirection: "column",
                          gap: 6,
                        }}
                      >
                        {tl.steps.map((s) => (
                          <div
                            key={s.id}
                            style={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 8,
                              fontSize: 11.5,
                              lineHeight: 1.4,
                            }}
                          >
                            <div style={{ display: "flex", alignItems: "center", gap: 6.5, minWidth: 0, flex: 1 }}>
                              <StepStatusIcon status={s.status} />
                              <span
                                style={{
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                  whiteSpace: "nowrap",
                                  color: s.status === "blocked" ? "#DC2626" : "#52525B",
                                }}
                              >
                                {s.title}
                              </span>
                            </div>
                            {(s.assigneeName ?? "").trim() && (
                              <span style={{ fontSize: 10.5, color: "#A1A1AA", flexShrink: 0 }}>
                                {s.assigneeName}
                              </span>
                            )}
                          </div>
                        ))}

                        {tl.subagents.length > 0 && (
                          <div
                            style={{
                              display: "flex",
                              flexWrap: "wrap",
                              gap: 5,
                              paddingTop: tl.steps.length > 0 ? 5 : 0,
                              borderTop: tl.steps.length > 0 ? "0.5px solid #E4E4E7" : "none",
                            }}
                          >
                            {tl.subagents.map((sub) => (
                              <span
                                key={sub.id}
                                style={{
                                  padding: "2px 7px",
                                  borderRadius: 999,
                                  border: "0.5px solid #E4E4E7",
                                  background: "#FFFFFF",
                                  color: "#71717A",
                                  fontSize: 10.5,
                                  fontWeight: 500,
                                }}
                              >
                                子代理 · {sub.role}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
