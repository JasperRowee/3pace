import type { Bot } from "@3pace/shared";
import { BotAvatar, cn } from "@3pace/ui";
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  Circle,
  Maximize2,
  MessageSquarePlus,
  Play,
  Square,
  Terminal,
  X,
} from "lucide-react";
import { useState } from "react";
import { formatModelLabel } from "../modelHelpers.ts";
import {
  formatDurationCompact,
  type DrawerStep,
  type DrawerTask,
  type StepStatus,
} from "./TasksDrawerModel.ts";

export interface TasksRunningCardProps {
  task: DrawerTask;
  nowMs: number;
  botById: Map<string, Bot>;
  workflowName?: string;
  threadTitle?: string;
  expanded: boolean;
  isStopping?: boolean;
  isFocused?: boolean;
  onToggleExpand: () => void;
  onOpenDetail?: (task: DrawerTask) => void;
  onStop?: (task: DrawerTask) => void;
  onSteer?: (task: DrawerTask) => void;
  onContinue?: (task: DrawerTask) => void;
  onJumpToMessage?: (threadId: string, msgId?: string) => void;
  registerItemRef?: (taskId: string, el: HTMLDivElement | null) => void;
}

function StepGlyph({ status }: { status: StepStatus }) {
  if (status === "done") {
    return (
      <span
        className="inline-flex h-[14px] w-[14px] shrink-0 items-center justify-center rounded-full"
        style={{
          background: "color-mix(in srgb, var(--status-online) 14%, transparent)",
          color: "var(--status-online)",
        }}
      >
        <Check size={9.5} strokeWidth={2.4} />
      </span>
    );
  }
  if (status === "running") {
    return (
      <span className="inline-flex h-[14px] w-[14px] shrink-0 items-center justify-center">
        <span
          className="tp-mission-pulse h-[7px] w-[7px] rounded-full"
          style={{ background: "var(--accent)" }}
        />
      </span>
    );
  }
  if (status === "failed") {
    return (
      <span
        className="inline-flex h-[14px] w-[14px] shrink-0 items-center justify-center rounded-full"
        style={{
          background: "color-mix(in srgb, var(--status-danger) 14%, transparent)",
          color: "var(--status-danger)",
        }}
      >
        <X size={9.5} strokeWidth={2.4} />
      </span>
    );
  }
  return (
    <span className="inline-flex h-[14px] w-[14px] shrink-0 items-center justify-center">
      <Circle size={10} strokeWidth={1.75} style={{ color: "var(--ink-muted)" }} />
    </span>
  );
}

interface StepGroup {
  kind: "single" | "parallel";
  key: string;
  steps: DrawerStep[];
}

function groupStepsForPipeline(steps: DrawerStep[]): StepGroup[] {
  const groups: StepGroup[] = [];
  for (const step of steps) {
    if (step.parallelGroup) {
      const prev = groups[groups.length - 1];
      if (prev && prev.kind === "parallel" && prev.key === `par:${step.parallelGroup}`) {
        prev.steps.push(step);
        continue;
      }
      groups.push({ kind: "parallel", key: `par:${step.parallelGroup}`, steps: [step] });
    } else {
      groups.push({ kind: "single", key: step.id, steps: [step] });
    }
  }
  return groups;
}

export function TasksRunningCard({
  task,
  nowMs,
  botById,
  workflowName,
  threadTitle,
  expanded,
  isStopping,
  isFocused,
  onToggleExpand,
  onOpenDetail,
  onStop,
  onSteer,
  onContinue,
  onJumpToMessage,
  registerItemRef,
}: TasksRunningCardProps) {
  const [logExpanded, setLogExpanded] = useState(false);

  const leadBot = task.leadBotId ? botById.get(task.leadBotId) : undefined;
  const displayTitle = workflowName?.trim() || task.title;
  const elapsedMs = task.startedAt > 0 ? Math.max(0, nowMs - task.startedAt) : 0;
  const elapsedLabel = formatDurationCompact(elapsedMs);
  const doneSteps = task.steps.filter((s) => s.status === "done").length;
  const totalSteps = task.steps.length;
  const stepGroups = groupStepsForPipeline(task.steps);

  const allToolLines = task.toolLines ?? [];
  const visibleToolLines = logExpanded ? allToolLines : allToolLines.slice(-3);
  const hasHiddenLogs = allToolLines.length > 3;

  return (
    <div
      ref={(el) => registerItemRef?.(task.id, el)}
      data-task-id={task.id}
      className="flex flex-col overflow-hidden rounded-[12px] transition-colors"
      style={{
        background: "var(--bg-elevated)",
        border: isFocused
          ? "1px solid var(--accent)"
          : "0.5px solid var(--edge-strong)",
        boxShadow: "var(--shadow-xs)",
      }}
    >
      {/* Header Row */}
      <div className="flex items-start gap-2 px-2.5 pt-2.5 pb-2">
        <button
          type="button"
          onClick={() => {
            if (onOpenDetail) {
              onOpenDetail(task);
            } else {
              onToggleExpand();
            }
          }}
          title="查看工作流详情"
          className="group flex min-w-0 flex-1 cursor-pointer items-start gap-2 border-0 bg-transparent p-0 text-left outline-none"
        >
          <span className="relative mt-0.5 inline-flex shrink-0">
            <BotAvatar
              bot={leadBot ?? { id: task.leadBotId || task.id, name: "AI" }}
              size={20}
              staticOnly
            />
            <span
              className="tp-mission-pulse absolute -right-[1px] -bottom-[1px] h-[6.5px] w-[6.5px] rounded-full ring-[1.5px] ring-[var(--bg-elevated)]"
              style={{ background: "var(--accent)" }}
            />
          </span>

          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="flex items-center justify-between gap-1.5">
              <span className="truncate text-[12.5px] font-medium leading-[1.35] text-[var(--ink-primary)] group-hover:underline">
                {displayTitle}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] text-[var(--ink-tertiary)]">
              <span className="truncate">{leadBot?.name ?? "AI 助手"}</span>
              {threadTitle ? (
                <span className="max-w-[96px] truncate text-[var(--ink-muted)]">
                  · {threadTitle}
                </span>
              ) : null}
              {totalSteps > 0 ? (
                <span className="tp-tabular text-[var(--ink-secondary)]">
                  · {doneSteps}/{totalSteps} 步
                </span>
              ) : null}
            </div>
          </div>
        </button>

        <div className="flex shrink-0 items-center gap-1">
          <span
            className="tp-tabular rounded-full px-1.5 py-[2px] text-[10.5px] font-medium"
            style={{
              background: "var(--bg-subtle)",
              color: "var(--ink-secondary)",
            }}
          >
            {elapsedLabel}
          </span>
          {onOpenDetail ? (
            <button
              type="button"
              onClick={() => onOpenDetail(task)}
              title="查看详情"
              aria-label="查看工作流详情"
              className="tp-press inline-flex h-[20px] cursor-pointer items-center gap-1 rounded-[6px] px-1.5 text-[10px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
              style={{
                background: "var(--bg-subtle)",
                color: "var(--ink-secondary)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              <Maximize2 size={9.5} strokeWidth={1.9} />
              <span>详情</span>
            </button>
          ) : null}
          {onJumpToMessage && task.msgId ? (
            <button
              type="button"
              onClick={() => onJumpToMessage(task.threadId, task.msgId)}
              title="跳到消息"
              aria-label="跳到消息"
              className="tp-icon-btn tp-icon-btn-sm"
            >
              <ArrowUpRight size={12.5} strokeWidth={1.85} />
            </button>
          ) : null}
          <button
            type="button"
            onClick={onToggleExpand}
            aria-label={expanded ? "收起详情" : "展开详情"}
            className="tp-icon-btn tp-icon-btn-sm"
          >
            {expanded ? <ChevronDown size={12.5} /> : <ChevronRight size={12.5} />}
          </button>
        </div>
      </div>

      {/* Worker / Model Chips */}
      {task.workers.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1 px-2.5 pb-2">
          {task.workers.map((w, idx) => {
            const wBot = w.botId ? botById.get(w.botId) : undefined;
            const chipLabel =
              w.role ||
              (w.model ? formatModelLabel(w.model) : undefined) ||
              wBot?.name ||
              `Worker ${idx + 1}`;
            return (
              <span
                key={`${w.botId ?? ""}-${w.model ?? ""}-${w.role ?? ""}-${idx}`}
                className="inline-flex max-w-full items-center gap-1 rounded-[8px] px-1.5 py-[2px] text-[10.5px]"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                  color: "var(--ink-secondary)",
                }}
              >
                <span
                  className={cn(
                    "h-[5px] w-[5px] shrink-0 rounded-full",
                    w.status === "running" && "tp-mission-pulse",
                  )}
                  style={{
                    background:
                      w.status === "done"
                        ? "var(--status-online)"
                        : w.status === "failed"
                          ? "var(--status-danger)"
                          : w.status === "running"
                            ? "var(--accent)"
                            : "var(--ink-muted)",
                  }}
                />
                <span className="truncate">{chipLabel}</span>
                {w.model && w.role ? (
                  <span className="truncate text-[9.5px] text-[var(--ink-muted)]">
                    · {formatModelLabel(w.model)}
                  </span>
                ) : null}
              </span>
            );
          })}
        </div>
      ) : null}

      {/* Expanded Details: Step Pipeline + Tool Log */}
      {expanded ? (
        <div
          className="flex flex-col gap-2 px-2.5 pt-2 pb-2"
          style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
        >
          {/* Step Pipeline */}
          {stepGroups.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              {stepGroups.map((group) => {
                if (group.kind === "parallel" && group.steps.length > 1) {
                  return (
                    <div
                      key={group.key}
                      className="flex flex-col gap-1 rounded-[8px] px-2 py-1.5"
                      style={{
                        background: "var(--bg-subtle)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      <span className="text-[10px] font-medium text-[var(--ink-tertiary)]">
                        并行协作 · {group.steps.length} 项
                      </span>
                      {group.steps.map((st) => (
                        <div key={st.id} className="flex items-center justify-between gap-1.5 text-[11px]">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <StepGlyph status={st.status} />
                            <span
                              className={cn(
                                "truncate",
                                st.status === "done"
                                  ? "text-[var(--ink-muted)]"
                                  : st.status === "running"
                                    ? "font-medium text-[var(--ink-primary)]"
                                    : st.status === "failed"
                                      ? "text-[var(--status-danger)]"
                                      : "text-[var(--ink-secondary)]",
                              )}
                            >
                              {st.title}
                            </span>
                          </div>
                          {st.assigneeName ? (
                            <span className="shrink-0 text-[10px] text-[var(--ink-tertiary)]">
                              {st.assigneeName}
                            </span>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  );
                }

                const st = group.steps[0]!;
                return (
                  <div key={st.id} className="flex items-center justify-between gap-1.5 text-[11.5px]">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <StepGlyph status={st.status} />
                      <span
                        className={cn(
                          "truncate",
                          st.status === "done"
                            ? "text-[var(--ink-muted)]"
                            : st.status === "running"
                              ? "font-medium text-[var(--ink-primary)]"
                              : st.status === "failed"
                                ? "text-[var(--status-danger)]"
                                : "text-[var(--ink-secondary)]",
                        )}
                      >
                        {st.title}
                      </span>
                    </div>
                    {st.assigneeName ? (
                      <span className="shrink-0 text-[10px] text-[var(--ink-tertiary)]">
                        {st.assigneeName}
                      </span>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : null}

          {/* Last 3 Tool Lines + Expandable Full Log */}
          {visibleToolLines.length > 0 ? (
            <div
              className="flex flex-col gap-1 rounded-[8px] px-2 py-1.5"
              style={{
                background: "var(--bg-card)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              <div className="flex items-center justify-between gap-1">
                <span className="flex items-center gap-1 text-[10px] font-medium text-[var(--ink-tertiary)]">
                  <Terminal size={10} strokeWidth={1.8} />
                  <span>工具日志</span>
                </span>
                {hasHiddenLogs ? (
                  <button
                    type="button"
                    onClick={() => setLogExpanded((v) => !v)}
                    className="cursor-pointer border-0 bg-transparent p-0 text-[10px] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  >
                    {logExpanded ? "收起日志" : `展开全部 (${allToolLines.length})`}
                  </button>
                ) : null}
              </div>
              <div className="flex max-h-[140px] flex-col gap-0.5 overflow-y-auto">
                {visibleToolLines.map((line, i) => (
                  <div
                    key={`${i}-${line.slice(0, 24)}`}
                    className="truncate font-mono text-[10.5px] leading-[1.45] text-[var(--ink-secondary)]"
                    title={line}
                  >
                    {line}
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Controls Bar: 停止 / 插话引导 / 继续 */}
      <div
        className="flex items-center justify-end gap-1.5 px-2.5 py-1.5"
        style={{
          background: "var(--bg-panel)",
          borderTop: "0.5px solid var(--edge-hairline)",
        }}
      >
        {onSteer ? (
          <button
            type="button"
            onClick={() => onSteer(task)}
            className="tp-press inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-[6px] px-2 text-[10.5px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
            style={{
              background: "var(--bg-elevated)",
              color: "var(--ink-secondary)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <MessageSquarePlus size={10.5} strokeWidth={1.8} />
            <span>插话引导</span>
          </button>
        ) : null}

        {onContinue ? (
          <button
            type="button"
            onClick={() => onContinue(task)}
            className="tp-press inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-[6px] px-2 text-[10.5px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
            style={{
              background: "var(--bg-elevated)",
              color: "var(--ink-primary)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <Play size={9.5} fill="currentColor" />
            <span>继续</span>
          </button>
        ) : null}

        {onStop ? (
          <button
            type="button"
            disabled={isStopping}
            onClick={() => onStop(task)}
            className="tp-press inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-[6px] px-2 text-[10.5px] font-medium transition-colors disabled:opacity-45"
            style={{
              background: "color-mix(in srgb, var(--status-danger) 10%, transparent)",
              color: "var(--status-danger)",
              border: "0.5px solid color-mix(in srgb, var(--status-danger) 28%, transparent)",
            }}
          >
            <Square size={8} fill="currentColor" />
            <span>{isStopping ? "停止中…" : "停止"}</span>
          </button>
        ) : null}
      </div>
    </div>
  );
}
