import type { Bot } from "@3pace/shared";
import { BotAvatar, cn } from "@3pace/ui";
import { AlertCircle, ArrowUpRight, Check, Play, X } from "lucide-react";
import type { DrawerTask, NeedsYouKind } from "./TasksDrawerModel.ts";

export interface TasksNeedsYouSectionProps {
  tasks: DrawerTask[];
  botById: Map<string, Bot>;
  resolvingCardId?: string | null;
  focusedTaskId?: string | null;
  onApproveCard: (task: DrawerTask) => void;
  onRejectCard: (task: DrawerTask) => void;
  onResumeLoop?: (threadId: string) => void;
  onJumpToMessage?: (threadId: string, msgId?: string) => void;
  registerItemRef?: (taskId: string, el: HTMLDivElement | null) => void;
}

function needsYouKindLabel(kind: NeedsYouKind): string {
  if (kind === "login_otp") return "登录验证";
  if (kind === "blind_pick") return "盲评选择";
  if (kind === "paused_loop") return "循环暂停";
  return "待确认";
}

export function TasksNeedsYouSection({
  tasks,
  botById,
  resolvingCardId,
  focusedTaskId,
  onApproveCard,
  onRejectCard,
  onResumeLoop,
  onJumpToMessage,
  registerItemRef,
}: TasksNeedsYouSectionProps) {
  if (tasks.length === 0) return null;

  return (
    <section
      aria-label="需要你处理"
      className="flex flex-col gap-1.5 rounded-[12px] p-2"
      style={{
        background: "color-mix(in srgb, var(--status-warning) 7%, var(--bg-elevated))",
        border: "0.5px solid color-mix(in srgb, var(--status-warning) 35%, var(--edge-hairline))",
      }}
    >
      <div className="flex items-center justify-between gap-2 px-1">
        <div className="flex items-center gap-1.5">
          <AlertCircle
            size={12.5}
            strokeWidth={2}
            className="shrink-0"
            style={{ color: "var(--status-warning)" }}
          />
          <span
            className="text-[11.5px] font-medium tracking-[-0.005em]"
            style={{ color: "var(--status-warning)" }}
          >
            需要你
          </span>
        </div>
        <span
          className="tp-tabular inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1.5 text-[10.5px] font-medium"
          style={{
            background: "color-mix(in srgb, var(--status-warning) 16%, transparent)",
            color: "var(--status-warning)",
          }}
        >
          {tasks.length}
        </span>
      </div>

      <div className="flex flex-col gap-1.5">
        {tasks.map((task) => {
          const ny = task.needsYou;
          const kind: NeedsYouKind = ny?.kind ?? (task.status === "paused" ? "paused_loop" : "approval");
          const resolveKey = ny?.cardId
            ? `card:${ny.cardId}`
            : ny?.taskLineId
              ? `taskline:${ny.taskLineId}`
              : null;
          const botId = ny?.botId ?? task.leadBotId;
          const bot = botId ? botById.get(botId) : undefined;
          const botName = bot?.name ?? ny?.botName ?? "AI 助手";
          const summary = ny?.summary ?? task.title;
          const isResolving = Boolean(resolveKey && resolvingCardId === resolveKey);
          const isFocused = Boolean(focusedTaskId && focusedTaskId === task.id);
          const canApproveReject = kind === "approval" && Boolean(ny?.cardId || ny?.taskLineId);
          const canResume = kind === "paused_loop" && Boolean(onResumeLoop);

          return (
            <div
              key={task.id}
              ref={(el) => registerItemRef?.(task.id, el)}
              data-task-id={task.id}
              className={cn(
                "flex flex-col gap-2 rounded-[10px] px-2.5 py-2 transition-colors",
              )}
              style={{
                background: "var(--bg-elevated)",
                border: isFocused
                  ? "1px solid var(--status-warning)"
                  : "0.5px solid var(--edge-hairline)",
              }}
            >
              <div className="flex items-start gap-2">
                <div className="mt-0.5 shrink-0">
                  <BotAvatar
                    bot={bot ?? { id: botId || task.id, name: botName }}
                    size={18}
                    staticOnly
                  />
                </div>
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="truncate text-[11px] font-medium text-[var(--ink-secondary)]">
                      {botName}
                    </span>
                    <span
                      className="shrink-0 rounded-full px-1.5 py-[1px] text-[10px] font-medium"
                      style={{
                        background: "color-mix(in srgb, var(--status-warning) 12%, transparent)",
                        color: "var(--status-warning)",
                      }}
                    >
                      {needsYouKindLabel(kind)}
                    </span>
                  </div>
                  <p className="m-0 line-clamp-2 break-words text-[12px] leading-[1.4] text-[var(--ink-primary)]">
                    {summary}
                  </p>
                </div>
              </div>

              <div className="flex items-center justify-end gap-1.5">
                {canApproveReject ? (
                  <>
                    <button
                      type="button"
                      disabled={isResolving}
                      onClick={() => onRejectCard(task)}
                      className="tp-press inline-flex h-[24px] cursor-pointer items-center gap-1 rounded-[7px] px-2 text-[11px] font-medium transition-colors disabled:opacity-45"
                      style={{
                        background: "var(--bg-subtle)",
                        color: "var(--ink-secondary)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      <X size={11} strokeWidth={2} />
                      <span>拒绝</span>
                    </button>
                    <button
                      type="button"
                      disabled={isResolving}
                      onClick={() => onApproveCard(task)}
                      className="tp-press inline-flex h-[24px] cursor-pointer items-center gap-1 rounded-[7px] px-2.5 text-[11px] font-medium transition-opacity hover:opacity-90 disabled:opacity-45"
                      style={{
                        background: "var(--accent)",
                        color: "var(--accent-ink)",
                        border: "0.5px solid var(--accent)",
                      }}
                    >
                      <Check size={11} strokeWidth={2.2} />
                      <span>{isResolving ? "处理中…" : "允许"}</span>
                    </button>
                  </>
                ) : null}

                {canResume ? (
                  <button
                    type="button"
                    onClick={() => onResumeLoop?.(task.threadId)}
                    className="tp-press inline-flex h-[24px] cursor-pointer items-center gap-1 rounded-[7px] px-2.5 text-[11px] font-medium transition-opacity hover:opacity-90"
                    style={{
                      background: "var(--accent)",
                      color: "var(--accent-ink)",
                      border: "0.5px solid var(--accent)",
                    }}
                  >
                    <Play size={10} fill="currentColor" />
                    <span>继续</span>
                  </button>
                ) : null}

                {onJumpToMessage ? (
                  <button
                    type="button"
                    onClick={() => onJumpToMessage(task.threadId, ny?.msgId ?? task.msgId)}
                    className="tp-press inline-flex h-[24px] cursor-pointer items-center gap-0.5 rounded-[7px] px-2 text-[11px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
                    style={{
                      background: "transparent",
                      color: "var(--ink-secondary)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <span>跳到消息</span>
                    <ArrowUpRight size={11} strokeWidth={1.9} />
                  </button>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
