import { cn } from "@3pace/ui";
import {
  AlertCircle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Copy,
  Eye,
  FileText,
  Forward,
  Maximize2,
  RotateCcw,
  Slash,
  X,
} from "lucide-react";
import { useCallback, useRef, useState, type DragEvent } from "react";
import {
  formatCompletedSummary,
  type DrawerFile,
  type DrawerTask,
  type StepStatus,
} from "./TasksDrawerModel.ts";

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:"
    ? "http://127.0.0.1:19300"
    : "";

export interface TasksCompletedRowProps {
  task: DrawerTask;
  expanded: boolean;
  isFocused?: boolean;
  isRetrying?: boolean;
  workflowName?: string;
  threadTitle?: string;
  onToggleExpand: () => void;
  onOpenDetail?: (task: DrawerTask) => void;
  onRetry?: (task: DrawerTask) => void;
  onJumpToMessage?: (threadId: string, msgId?: string) => void;
  onPreviewFile?: (file: DrawerFile, task: DrawerTask) => void;
  onCopyFile?: (file: DrawerFile, task: DrawerTask) => void;
  onForwardFile?: (file: DrawerFile, task: DrawerTask) => void;
  registerItemRef?: (taskId: string, el: HTMLDivElement | null) => void;
}

function TimelineStepIcon({ status }: { status: StepStatus }) {
  if (status === "done") {
    return (
      <CheckCircle2
        size={11}
        strokeWidth={1.9}
        className="shrink-0"
        style={{ color: "var(--status-online)" }}
      />
    );
  }
  if (status === "failed") {
    return (
      <X
        size={11}
        strokeWidth={2.2}
        className="shrink-0"
        style={{ color: "var(--status-danger)" }}
      />
    );
  }
  return (
    <Circle
      size={10}
      strokeWidth={1.7}
      className="shrink-0"
      style={{ color: "var(--ink-muted)" }}
    />
  );
}

export function TasksCompletedRow({
  task,
  expanded,
  isFocused,
  isRetrying,
  workflowName,
  threadTitle,
  onToggleExpand,
  onOpenDetail,
  onRetry,
  onJumpToMessage,
  onPreviewFile,
  onCopyFile,
  onForwardFile,
  registerItemRef,
}: TasksCompletedRowProps) {
  const [copiedFileId, setCopiedFileId] = useState<string | null>(null);
  const [resolvedPaths, setResolvedPaths] = useState<Record<string, string>>({});
  const materializedPathRef = useRef<Map<string, string>>(new Map());
  const inflightMaterializeRef = useRef<Map<string, Promise<string | null>>>(new Map());
  const isFailed = task.status === "failed";
  const isCancelled = task.status === "cancelled";
  const displayTitle = workflowName?.trim();
  const summaryLine = formatCompletedSummary(
    displayTitle && displayTitle !== task.title ? { ...task, title: displayTitle } : task,
  );
  const hasDetails = task.steps.length > 0 || task.files.length > 0 || Boolean(task.error);

  const prewarmDocPath = useCallback(async (docId: string): Promise<string | null> => {
    if (typeof window === "undefined") return null;
    const bridge = (
      window as Window & {
        threePace?: { startFileDrag?: (filePath: string) => void };
      }
    ).threePace;
    if (typeof bridge?.startFileDrag !== "function") return null;
    const cached = materializedPathRef.current.get(docId);
    if (cached) return cached;
    const inflight = inflightMaterializeRef.current.get(docId);
    if (inflight) return inflight;

    const req = (async () => {
      try {
        const res = await fetch(
          `${API_ORIGIN}/api/docs/${encodeURIComponent(docId)}/materialize-path`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: "{}",
          },
        );
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          filePath?: string;
        } | null;
        if (res.ok && data?.ok && data.filePath) {
          materializedPathRef.current.set(docId, data.filePath);
          setResolvedPaths((prev) =>
            prev[docId] === data.filePath ? prev : { ...prev, [docId]: data.filePath! },
          );
          return data.filePath;
        }
        return null;
      } catch {
        return null;
      } finally {
        inflightMaterializeRef.current.delete(docId);
      }
    })();

    inflightMaterializeRef.current.set(docId, req);
    return req;
  }, []);

  const handleDragStart = (e: DragEvent<HTMLDivElement>, file: DrawerFile) => {
    const materializedPath = file.docId
      ? (materializedPathRef.current.get(file.docId) ?? resolvedPaths[file.docId] ?? null)
      : null;
    const nativeDrag = (
      window as Window & {
        threePace?: { startFileDrag?: (filePath: string) => void };
      }
    ).threePace?.startFileDrag;
    // Only allow native drag-out for server-validated materialized doc paths; never trust raw localPath
    if (materializedPath && typeof nativeDrag === "function") {
      e.preventDefault();
      nativeDrag(materializedPath);
    }
  };

  const handleCopy = (file: DrawerFile) => {
    if (onCopyFile) {
      onCopyFile(file, task);
    } else if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(file.localPath || file.path || file.url || file.name);
    }
    setCopiedFileId(file.id);
    window.setTimeout(() => {
      setCopiedFileId((prev) => (prev === file.id ? null : prev));
    }, 1400);
  };

  return (
    <div
      ref={(el) => registerItemRef?.(task.id, el)}
      data-task-id={task.id}
      className="flex flex-col overflow-hidden rounded-[10px] transition-colors"
      style={{
        background: isFailed
          ? "color-mix(in srgb, var(--status-danger) 5%, var(--bg-elevated))"
          : "var(--bg-elevated)",
        border: isFocused
          ? "1px solid var(--accent)"
          : isFailed
            ? "0.5px solid color-mix(in srgb, var(--status-danger) 32%, var(--edge-hairline))"
            : "0.5px solid var(--edge-hairline)",
      }}
    >
      {/* One-line Summary Row */}
      <div className="flex items-center gap-1.5 px-2.5 py-2">
        <button
          type="button"
          onClick={() => {
            if (onOpenDetail) {
              onOpenDetail(task);
            } else if (hasDetails) {
              onToggleExpand();
            }
          }}
          title={onOpenDetail ? `查看详情：${summaryLine}` : summaryLine}
          className={cn(
            "group flex min-w-0 flex-1 items-center gap-1.5 border-0 bg-transparent p-0 text-left outline-none",
            onOpenDetail || hasDetails ? "cursor-pointer" : "cursor-default",
          )}
        >
          {isFailed ? (
            <AlertCircle
              size={12.5}
              strokeWidth={2}
              className="shrink-0"
              style={{ color: "var(--status-danger)" }}
            />
          ) : isCancelled ? (
            <Slash
              size={12}
              strokeWidth={1.9}
              className="shrink-0"
              style={{ color: "var(--ink-muted)" }}
            />
          ) : (
            <CheckCircle2
              size={12.5}
              strokeWidth={1.9}
              className="shrink-0"
              style={{ color: "var(--status-online)" }}
            />
          )}

          <span
            className="tp-tabular min-w-0 flex-1 truncate text-[11.5px] leading-[1.4] text-[var(--ink-primary)] group-hover:underline"
            title={summaryLine}
          >
            {summaryLine}
          </span>
        </button>

        <div className="flex shrink-0 items-center gap-1">
          {threadTitle ? (
            <span className="max-w-[68px] truncate text-[10px] text-[var(--ink-muted)]">
              {threadTitle}
            </span>
          ) : null}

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

          {isFailed && onRetry ? (
            <button
              type="button"
              disabled={isRetrying}
              onClick={() => onRetry(task)}
              className="tp-press inline-flex h-[20px] cursor-pointer items-center gap-1 rounded-[6px] px-1.5 text-[10.5px] font-medium transition-colors disabled:opacity-45"
              style={{
                background: "color-mix(in srgb, var(--status-danger) 10%, transparent)",
                color: "var(--status-danger)",
                border: "0.5px solid color-mix(in srgb, var(--status-danger) 28%, transparent)",
              }}
            >
              <RotateCcw size={9.5} strokeWidth={2} />
              <span>{isRetrying ? "重试中…" : "重试"}</span>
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
              <ArrowUpRight size={12} strokeWidth={1.85} />
            </button>
          ) : null}

          {hasDetails ? (
            <button
              type="button"
              onClick={onToggleExpand}
              aria-label={expanded ? "收起详情" : "展开详情"}
              className="tp-icon-btn tp-icon-btn-sm"
            >
              {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            </button>
          ) : null}
        </div>
      </div>

      {/* Inline Error Banner for Failed Rows */}
      {isFailed && task.error ? (
        <div
          className="mx-2.5 mb-2 rounded-[7px] px-2 py-1 text-[11px] leading-[1.45]"
          style={{
            background: "color-mix(in srgb, var(--status-danger) 8%, transparent)",
            color: "var(--status-danger)",
          }}
        >
          {task.error}
        </div>
      ) : null}

      {/* Expanded Timeline + File List */}
      {expanded && hasDetails ? (
        <div
          className="flex flex-col gap-2 px-2.5 pt-2 pb-2.5"
          style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
        >
          {task.steps.length > 0 ? (
            <div className="flex flex-col gap-1">
              <span className="text-[10px] font-medium text-[var(--ink-tertiary)]">
                执行时间线 ({task.steps.length})
              </span>
              {task.steps.map((st) => (
                <div key={st.id} className="flex items-center justify-between gap-2 text-[11px]">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <TimelineStepIcon status={st.status} />
                    <span
                      className={cn(
                        "truncate",
                        st.status === "failed"
                          ? "text-[var(--status-danger)]"
                          : "text-[var(--ink-secondary)]",
                      )}
                    >
                      {st.title}
                    </span>
                  </div>
                  {st.assigneeName ? (
                    <span className="shrink-0 text-[10px] text-[var(--ink-muted)]">
                      {st.assigneeName}
                    </span>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}

          {task.files.length > 0 ? (
            <div
              className={cn("flex flex-col gap-1", task.steps.length > 0 && "pt-1.5")}
              style={
                task.steps.length > 0
                  ? { borderTop: "0.5px solid var(--edge-hairline)" }
                  : undefined
              }
            >
              <span className="text-[10px] font-medium text-[var(--ink-tertiary)]">
                产出文件 ({task.files.length})
              </span>
              {task.files.map((file) => {
                const isCopied = copiedFileId === file.id;
                const materializedPath = file.docId ? resolvedPaths[file.docId] : undefined;
                const canDragOut = Boolean(materializedPath);
                return (
                  <div
                    key={file.id}
                    draggable={canDragOut}
                    onMouseEnter={() => {
                      if (file.docId) void prewarmDocPath(file.docId);
                    }}
                    onDragStart={canDragOut ? (e) => handleDragStart(e, file) : undefined}
                    title={canDragOut ? "可拖拽导出或使用右侧操作" : file.name}
                    className="flex items-center justify-between gap-1.5 rounded-[8px] px-2 py-1"
                    style={{
                      background: "var(--bg-subtle)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <div className="flex min-w-0 items-center gap-1.5">
                      <FileText
                        size={11.5}
                        strokeWidth={1.8}
                        className="shrink-0 text-[var(--ink-tertiary)]"
                      />
                      <span className="truncate text-[11px] text-[var(--ink-primary)]">
                        {file.name}
                      </span>
                    </div>

                    <div className="flex shrink-0 items-center gap-0.5">
                      {onPreviewFile ? (
                        <button
                          type="button"
                          onClick={() => onPreviewFile(file, task)}
                          title="预览"
                          aria-label="预览文件"
                          className="tp-icon-btn tp-icon-btn-sm"
                        >
                          <Eye size={11.5} strokeWidth={1.8} />
                        </button>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => handleCopy(file)}
                        title={isCopied ? "已复制" : "复制路径"}
                        aria-label="复制文件路径"
                        className="tp-icon-btn tp-icon-btn-sm"
                      >
                        {isCopied ? (
                          <Check size={11.5} style={{ color: "var(--status-online)" }} />
                        ) : (
                          <Copy size={11.5} strokeWidth={1.8} />
                        )}
                      </button>
                      {onForwardFile ? (
                        <button
                          type="button"
                          onClick={() => onForwardFile(file, task)}
                          title="转发"
                          aria-label="转发文件"
                          className="tp-icon-btn tp-icon-btn-sm"
                        >
                          <Forward size={11.5} strokeWidth={1.8} />
                        </button>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
