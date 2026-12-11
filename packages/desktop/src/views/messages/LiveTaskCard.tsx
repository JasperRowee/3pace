import {
  detectModelFamily,
  getNativeEffortOptions,
  mapWorkflowEffortToNative,
  type AiEngineId,
  type Bot,
  type ChatAttachment,
  type LiveTaskBlindResult,
  type LiveTaskCardPayload,
  type LiveTaskClaimItem,
  type LiveTaskWorkerSlot,
  type ReviewDiffItem,
  type WorkflowExecutionMode,
} from "@3pace/shared";
import { BotAvatar, cn } from "@3pace/ui";
import {
  AlertCircle,
  Bookmark,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Columns2,
  Eye,
  GripVertical,
  Loader2,
  Plus,
  RotateCcw,
  Sparkles,
  Square,
  Trash2,
  Trophy,
  Wrench,
  X,
} from "lucide-react";
import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { createPortal } from "react-dom";
import { desktopApi } from "../../lib/api.ts";
import { Markdown } from "../../lib/markdown.tsx";
import { useAppState } from "../../state/AppStateContext.tsx";
import { ModelFamilyIcon } from "./ComposerControls.tsx";
import { formatEffortLabel, formatModelLabel, type QuickModelOption } from "./modelHelpers.ts";
import { UnifiedWorkflowBubbleCard } from "./UnifiedWorkflowBubbleCard.tsx";

const MODE_LABELS: Record<WorkflowExecutionMode, string> = {
  solo: "单人推进",
  parallel: "并行派单",
  self_claim: "自领任务",
  blind: "盲选对比",
};

function CompactModelEffortPill({
  engine,
  model,
  effort,
  selectableModels,
  onChangeModel,
  onChangeEffort,
}: {
  engine: AiEngineId;
  model: string;
  effort: Bot["effortLevel"] | undefined;
  selectableModels: QuickModelOption[];
  onChangeModel: (nextEngine: AiEngineId, nextModel: string) => void;
  onChangeEffort: (nextEffort: NonNullable<Bot["effortLevel"]>) => void;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const nativeEffortOptions = useMemo(
    () => getNativeEffortOptions(engine, model),
    [engine, model],
  );
  const effectiveEffort =
    mapWorkflowEffortToNative(effort, engine, model) ??
    nativeEffortOptions[Math.floor((nativeEffortOptions.length - 1) / 2)]?.value;
  const family = detectModelFamily(model, engine);
  const effortLabel =
    nativeEffortOptions.length > 0 && effectiveEffort
      ? (nativeEffortOptions.find((o) => o.value === effectiveEffort)?.label ??
        formatEffortLabel(effectiveEffort))
      : null;

  const openPopover = () => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect || typeof window === "undefined") {
      setOpen((v) => !v);
      return;
    }
    const width = 260;
    const estHeight = 290;
    const pad = 10;
    const left = Math.min(
      Math.max(pad, rect.right - width),
      Math.max(pad, window.innerWidth - width - pad),
    );
    const spaceBelow = window.innerHeight - rect.bottom;
    const top =
      spaceBelow >= estHeight + pad
        ? rect.bottom + 6
        : Math.max(pad, rect.top - estHeight - 6);
    setPos({ left, top });
    setOpen((v) => !v);
  };

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const currentKey = `${engine}:${model}`.toLowerCase();
  const hasCurrent = selectableModels.some(
    (o) => `${o.engine}:${o.model}`.toLowerCase() === currentKey,
  );

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={openPopover}
        title="切换模型与思考强度"
        className="tp-press inline-flex h-[24px] max-w-[220px] shrink-0 items-center gap-1 rounded-full px-2 text-[11px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
        style={{
          background: "var(--bg-subtle)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        <ModelFamilyIcon family={family} size={10.5} />
        <span className="truncate font-medium text-[var(--ink-primary)]">
          {formatModelLabel(model)}
        </span>
        {effortLabel ? (
          <>
            <span className="shrink-0 text-[var(--ink-muted)]">·</span>
            <span className="shrink-0 text-[var(--ink-tertiary)]">{effortLabel}</span>
          </>
        ) : null}
        <ChevronDown size={10.5} className="shrink-0 text-[var(--ink-muted)]" />
      </button>

      {open && pos && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={popoverRef}
              role="dialog"
              aria-label="选择模型与思考强度"
              className="flex w-[260px] flex-col gap-2 rounded-[12px] p-2.5 select-none"
              style={{
                position: "fixed",
                left: pos.left,
                top: pos.top,
                zIndex: 9600,
                background: "var(--bg-elevated)",
                border: "0.5px solid var(--edge-strong)",
                boxShadow: "var(--shadow-popover)",
              }}
            >
              {nativeEffortOptions.length > 0 ? (
                <>
                  <div className="flex items-center justify-between gap-2 px-0.5">
                    <span className="shrink-0 text-[11px] text-[var(--ink-tertiary)]">思考强度</span>
                    <div
                      role="radiogroup"
                      aria-label="思考强度"
                      className="grid flex-1 gap-0.5 rounded-[8px] p-0.5"
                      style={{
                        gridTemplateColumns: `repeat(${nativeEffortOptions.length}, minmax(0, 1fr))`,
                        background: "var(--bg-subtle)",
                      }}
                    >
                      {nativeEffortOptions.map((opt) => {
                        const active = effectiveEffort === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            onClick={() => onChangeEffort(opt.value)}
                            className={cn(
                              "tp-press flex h-[22px] items-center justify-center rounded-[6px] border-0 px-1 text-[11px] transition-all cursor-pointer",
                              active
                                ? "bg-[var(--bg-elevated)] font-medium text-[var(--ink-primary)] shadow-[var(--shadow-xs)]"
                                : "bg-transparent font-normal text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
                            )}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div
                    className="h-[0.5px] w-full shrink-0"
                    style={{ background: "var(--edge-hairline)" }}
                  />
                </>
              ) : null}

              <div className="flex max-h-[196px] flex-col gap-0.5 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {!hasCurrent ? (
                  <button
                    type="button"
                    onClick={() => setOpen(false)}
                    className="flex w-full items-center gap-2 rounded-[8px] border-0 px-2 py-1.5 text-left text-[12px] font-medium text-[var(--ink-primary)] cursor-pointer"
                    style={{ background: "var(--bg-active)" }}
                  >
                    <ModelFamilyIcon family={family} size={11.5} />
                    <span className="min-w-0 flex-1 truncate">{formatModelLabel(model)}</span>
                    <Check size={11.5} strokeWidth={2.2} className="shrink-0" />
                  </button>
                ) : null}
                {selectableModels.map((opt) => {
                  const isCurrent = `${opt.engine}:${opt.model}`.toLowerCase() === currentKey;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => {
                        onChangeModel(opt.engine, opt.model);
                        setOpen(false);
                      }}
                      className={cn(
                        "tp-press flex w-full items-center gap-2 rounded-[8px] border-0 px-2 py-1.5 text-left text-[12px] transition-colors cursor-pointer",
                        isCurrent
                          ? "font-medium text-[var(--ink-primary)]"
                          : "bg-transparent font-normal text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]",
                      )}
                      style={isCurrent ? { background: "var(--bg-active)" } : undefined}
                    >
                      <ModelFamilyIcon family={opt.family} size={11.5} />
                      <span className="min-w-0 flex-1 truncate">{opt.label}</span>
                      {isCurrent ? (
                        <Check size={11.5} strokeWidth={2.2} className="shrink-0" />
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

export function stripMarkdownFileLinks(text?: string | null): string {
  if (!text) return "";
  return text
    .replace(/\[([^\]]+)\]\((?:file|vscode|cursor|antigravity):\/\/[^)]+\)/gi, "$1")
    .replace(/\[([^\]]+)\]\(\/[^)\s]+\)/g, "$1")
    .trim();
}

const WORKFLOW_STAGE_PREFIX_RE =
  /^\[\s*(Wave\s*\d+[^\]]*|Stage\s*\d+[^\]]*|Phase\s*\d+[^\]]*|阶段\s*\d*[^\]]*|设计[^\]]*|规划[^\]]*|方案[^\]]*|执行[^\]]*|实现[^\]]*|并行[^\]]*|审查[^\]]*|评审[^\]]*|验证[^\]]*|验收[^\]]*|测试[^\]]*|汇总[^\]]*|总结[^\]]*|Design[^\]]*|Plan[^\]]*|Implement[^\]]*|Execute[^\]]*|Parallel[^\]]*|Review[^\]]*|Verify[^\]]*|Test[^\]]*|Summary[^\]]*)\s*\]\s*(.*)$/i;

function parseWaveStepTitle(title: string): { waveLabel: string | null; cleanTitle: string } {
  const m = WORKFLOW_STAGE_PREFIX_RE.exec(title.trim());
  if (!m) return { waveLabel: null, cleanTitle: title };
  const waveLabel = m[1]!.replace(/\s+/g, " ").trim();
  const rest = m[2]!.trim();
  return { waveLabel, cleanTitle: rest || title };
}

function isMultiStageWorkflowCard(card: LiveTaskCardPayload): boolean {
  if (card.mode !== "solo") return true;
  if (card.specEnabled || Boolean(card.blindResult) || Boolean(card.loopState)) return true;
  if ((card.workers?.length ?? 0) > 1) return true;
  const steps = card.steps ?? [];
  if (steps.some((st) => Boolean(parseWaveStepTitle(st.title).waveLabel))) return true;
  return false;
}

function aggregateStageStatus(
  statuses: Array<"pending" | "running" | "claimed" | "done" | "failed" | "blocked" | "idle">,
  isTerminalPhase: boolean,
): "pending" | "running" | "done" | "failed" | "blocked" {
  if (statuses.length === 0) return isTerminalPhase ? "done" : "pending";
  if (statuses.some((s) => s === "failed")) return "failed";
  if (statuses.some((s) => s === "running" || s === "claimed")) {
    return isTerminalPhase ? "blocked" : "running";
  }
  if (statuses.every((s) => s === "done")) return "done";
  if (statuses.some((s) => s === "blocked")) return "blocked";
  if (statuses.some((s) => s === "done")) return isTerminalPhase ? "blocked" : "running";
  return "pending";
}

function formatElapsed(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function formatSilentDuration(totalSec: number): string {
  const sec = Math.max(0, Math.floor(totalSec));
  if (sec < 60) return `${sec}s`;
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const remSec = sec % 60;
  if (hrs > 0) {
    return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
  }
  return remSec > 0 ? `${mins}m ${remSec}s` : `${mins}m`;
}

function StatusDot({
  tone,
  pulse = false,
}: {
  tone: "warning" | "active" | "done" | "danger" | "muted";
  pulse?: boolean;
}) {
  const bg =
    tone === "warning"
      ? "var(--status-warning)"
      : tone === "done"
        ? "var(--status-online)"
        : tone === "danger"
          ? "var(--status-danger)"
          : tone === "active"
            ? "var(--ink-primary)"
            : "var(--ink-muted)";
  return (
    <span
      aria-hidden="true"
      className={cn("inline-block h-[6px] w-[6px] shrink-0 rounded-full", pulse && "animate-pulse")}
      style={{ background: bg }}
    />
  );
}

function StatusGlyph({
  status,
}: {
  status: "pending" | "running" | "claimed" | "done" | "failed" | "blocked" | "idle";
}) {
  if (status === "done") {
    return (
      <CheckCircle2
        size={12}
        strokeWidth={1.85}
        className="shrink-0"
        style={{ color: "var(--status-online)" }}
      />
    );
  }
  if (status === "running" || status === "claimed") {
    return (
      <Loader2
        size={12}
        strokeWidth={1.9}
        className="shrink-0 animate-spin"
        style={{ color: "var(--ink-primary)" }}
      />
    );
  }
  if (status === "failed") {
    return (
      <AlertCircle
        size={12}
        strokeWidth={1.85}
        className="shrink-0"
        style={{ color: "var(--status-danger)" }}
      />
    );
  }
  if (status === "blocked") {
    return (
      <AlertCircle
        size={12}
        strokeWidth={1.85}
        className="shrink-0"
        style={{ color: "var(--status-warning)" }}
      />
    );
  }
  return (
    <Circle
      size={10.5}
      strokeWidth={1.65}
      className="shrink-0"
      style={{ color: "var(--ink-muted)" }}
    />
  );
}

function resolveDefaultModelChoice(modelOptions: QuickModelOption[]): {
  engine: AiEngineId;
  model: string;
} {
  const available = modelOptions.find((o) => o.available) ?? modelOptions[0];
  if (available) {
    return { engine: available.engine, model: available.model };
  }
  return { engine: "codex", model: "gpt-5.3-codex" };
}

function computeProgressRatio(card: LiveTaskCardPayload): {
  done: number;
  total: number;
  pct: number;
  label: string;
} {
  const isTerminal =
    card.phase === "completed" ||
    card.phase === "cancelled" ||
    (card.phase as string) === "failed";

  if (card.mode === "solo") {
    const steps = card.steps ?? [];
    const done = steps.filter((s) => s.status === "done").length;
    const running = steps.filter((s) => s.status === "running").length;
    const pct =
      steps.length > 0
        ? isTerminal
          ? Math.round((done / steps.length) * 100)
          : Math.max(8, Math.min(96, Math.round(((done + running * 0.35) / steps.length) * 100)))
        : card.phase === "completed"
          ? 100
          : card.phase === "cancelled"
            ? 0
            : 12;
    return {
      done,
      total: steps.length,
      pct,
      label:
        steps.length > 0
          ? `${done}/${steps.length}`
          : card.phase === "cancelled"
            ? "已中断"
            : card.phase === "completed"
              ? "已完成"
              : "执行中",
    };
  }

  if (card.mode === "self_claim") {
    const tasks = card.claimPool?.tasks ?? [];
    const done = tasks.filter((t) => t.status === "done").length;
    const claimed = tasks.filter((t) => t.status === "claimed").length;
    const pct =
      tasks.length > 0
        ? isTerminal
          ? Math.round((done / tasks.length) * 100)
          : Math.max(8, Math.min(96, Math.round(((done + claimed * 0.35) / tasks.length) * 100)))
        : card.phase === "completed"
          ? 100
          : card.phase === "cancelled"
            ? 0
            : 12;
    return {
      done,
      total: tasks.length,
      pct,
      label:
        tasks.length > 0
          ? `${done}/${tasks.length}`
          : card.phase === "cancelled"
            ? "已中断"
            : card.phase === "completed"
              ? "已完成"
              : "准备中",
    };
  }

  const workers = card.workers ?? [];
  const done = workers.filter((w) => w.status === "done").length;
  const running = workers.filter((w) => w.status === "running").length;
  const pct =
    workers.length > 0
      ? isTerminal
        ? Math.round((done / workers.length) * 100)
        : Math.max(8, Math.min(96, Math.round(((done + running * 0.35) / workers.length) * 100)))
      : card.phase === "completed"
        ? 100
        : card.phase === "cancelled"
          ? 0
          : 12;
  return {
    done,
    total: workers.length,
    pct,
    label:
      workers.length > 0
        ? `${done}/${workers.length}`
        : card.phase === "cancelled"
          ? "已中断"
          : card.phase === "completed"
            ? "已完成"
            : "派单中",
  };
}

/* -------------------------------------------------------------------------- */
/* BlindResultFooter                                                          */
/* -------------------------------------------------------------------------- */

export interface BlindResultFooterProps {
  blindResult: LiveTaskBlindResult;
  taskLineId?: string | null;
  onRefresh?: () => Promise<void>;
}

function BlindComparisonModal({
  open,
  blindResult,
  initialWorkerId,
  taskLineId,
  adoptingId,
  adoptedId,
  onAdopt,
  onClose,
}: {
  open: boolean;
  blindResult: LiveTaskBlindResult;
  initialWorkerId: string | null;
  taskLineId?: string | null;
  adoptingId: string | null;
  adoptedId: string | null;
  onAdopt: (workerId: string) => void;
  onClose: () => void;
}) {
  const rankings = useMemo(() => blindResult.rankings ?? [], [blindResult.rankings]);
  const [viewMode, setViewMode] = useState<"tabs" | "side_by_side">("tabs");
  const [activeWorkerId, setActiveWorkerId] = useState<string>(
    () => initialWorkerId || rankings[0]?.workerId || "",
  );

  useEffect(() => {
    if (!open) return;
    setActiveWorkerId(initialWorkerId || rankings[0]?.workerId || "");
  }, [open, initialWorkerId, rankings]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open || typeof document === "undefined") return null;

  const activeItem =
    rankings.find((r) => r.workerId === activeWorkerId) ?? rankings[0] ?? null;

  return createPortal(
    <div
      className="tp-modal-backdrop fixed inset-0 z-[9650] flex items-center justify-center p-5"
      style={{ background: "rgba(0, 0, 0, 0.42)", backdropFilter: "blur(4px)" }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="盲选方案对比预览"
        className="flex h-[min(86vh,780px)] w-[min(92vw,1080px)] flex-col overflow-hidden rounded-[16px]"
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-strong)",
          boxShadow: "var(--shadow-popover)",
          color: "var(--ink-primary)",
        }}
      >
        {/* Header */}
        <div
          className="flex shrink-0 items-center justify-between gap-3 px-4 py-3"
          style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
        >
          <div className="flex min-w-0 items-center gap-2">
            <Trophy size={14} strokeWidth={1.75} className="shrink-0 text-[var(--ink-secondary)]" />
            <span className="truncate text-[14px] font-medium text-[var(--ink-primary)]">
              盲选方案对比
            </span>
            <span className="tp-tabular shrink-0 text-[11.5px] text-[var(--ink-muted)]">
              · {rankings.length} 个候选方案
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {rankings.length > 1 ? (
              <div
                className="flex items-center rounded-full p-[2px]"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <button
                  type="button"
                  onClick={() => setViewMode("tabs")}
                  className={cn(
                    "inline-flex h-[24px] items-center gap-1 rounded-full border-0 px-2.5 text-[11.5px] cursor-pointer transition-colors",
                    viewMode === "tabs"
                      ? "bg-[var(--bg-elevated)] font-medium text-[var(--ink-primary)] shadow-[var(--shadow-xs)]"
                      : "bg-transparent font-normal text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
                  )}
                >
                  <Eye size={11.5} />
                  <span>标签页</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode("side_by_side")}
                  className={cn(
                    "inline-flex h-[24px] items-center gap-1 rounded-full border-0 px-2.5 text-[11.5px] cursor-pointer transition-colors",
                    viewMode === "side_by_side"
                      ? "bg-[var(--bg-elevated)] font-medium text-[var(--ink-primary)] shadow-[var(--shadow-xs)]"
                      : "bg-transparent font-normal text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
                  )}
                >
                  <Columns2 size={11.5} />
                  <span>并排对比</span>
                </button>
              </div>
            ) : null}

            <button
              type="button"
              aria-label="关闭对比预览"
              onClick={onClose}
              className="tp-icon-btn"
              style={{ width: 28, height: 28 }}
            >
              <X size={15} />
            </button>
          </div>
        </div>

        {/* Body */}
        {viewMode === "tabs" ? (
          <div className="flex min-h-0 flex-1 flex-col">
            {/* Contender Tabs */}
            <div
              className="flex shrink-0 items-center gap-1.5 overflow-x-auto px-4 py-2.5"
              style={{
                background: "var(--bg-canvas)",
                borderBottom: "0.5px solid var(--edge-hairline)",
              }}
            >
              {rankings.map((item, idx) => {
                const isSelected = activeItem?.workerId === item.workerId;
                const isWinner =
                  (blindResult.winnerWorkerId && blindResult.winnerWorkerId === item.workerId) ||
                  (!blindResult.winnerWorkerId && idx === 0);
                const family = detectModelFamily(item.model, null);
                const contenderLabel = item.role?.trim() || `方案 ${String.fromCharCode(65 + idx)}`;
                return (
                  <button
                    key={item.workerId}
                    type="button"
                    onClick={() => setActiveWorkerId(item.workerId)}
                    className={cn(
                      "tp-press inline-flex h-[30px] shrink-0 items-center gap-1.5 rounded-full px-3 text-[12px] transition-colors cursor-pointer",
                      isSelected
                        ? "font-medium text-[var(--bg-canvas)]"
                        : "font-normal text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]",
                    )}
                    style={
                      isSelected
                        ? {
                            background: "var(--ink-primary)",
                            border: "0.5px solid var(--ink-primary)",
                          }
                        : {
                            background: "var(--bg-elevated)",
                            border: "0.5px solid var(--edge-hairline)",
                          }
                    }
                  >
                    <span className="tp-tabular opacity-75">#{idx + 1}</span>
                    {!isSelected ? <ModelFamilyIcon family={family} size={11} /> : null}
                    <span>{contenderLabel}</span>
                    <span className="opacity-75">· {formatModelLabel(item.model)}</span>
                    {typeof item.durationMs === "number" && item.durationMs > 0 ? (
                      <span className="tp-tabular text-[11px] opacity-70">
                        {(item.durationMs / 1000).toFixed(1)}s
                      </span>
                    ) : null}
                    {isWinner ? (
                      <span className="text-[10.5px] opacity-85">推荐</span>
                    ) : null}
                  </button>
                );
              })}
            </div>

            {activeItem ? (
              <>
                <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5" style={{ background: "var(--bg-canvas)" }}>
                  <div className="mx-auto flex max-w-[46rem] flex-col gap-3">
                    {activeItem.comment ? (
                      <div
                        className="rounded-[10px] px-3.5 py-2.5 text-[12.5px] leading-[1.55] text-[var(--ink-secondary)]"
                        style={{
                          background: "var(--bg-elevated)",
                          border: "0.5px solid var(--edge-hairline)",
                        }}
                      >
                        {stripMarkdownFileLinks(activeItem.comment)}
                      </div>
                    ) : null}
                    <div
                      className="rounded-[12px] px-5 py-4 text-[14px] leading-[1.7] text-[var(--ink-primary)]"
                      style={{
                        background: "var(--bg-elevated)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      {activeItem.output?.trim() ? (
                        <Markdown text={activeItem.output} />
                      ) : (
                        <div className="py-8 text-center text-[12.5px] text-[var(--ink-muted)]">
                          该候选方案暂无正文输出
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* Modal Footer with Adopt CTA */}
                <div
                  className="flex shrink-0 items-center justify-between gap-3 px-5 py-3"
                  style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                >
                  <div className="flex min-w-0 items-center gap-2 text-[12px] text-[var(--ink-secondary)]">
                    <ModelFamilyIcon family={detectModelFamily(activeItem.model, null)} size={12.5} />
                    <span className="truncate font-medium text-[var(--ink-primary)]">
                      {formatModelLabel(activeItem.model)}
                    </span>
                    {activeItem.effortLevel ? (
                      <span className="text-[var(--ink-muted)]">
                        · {formatEffortLabel(activeItem.effortLevel)}
                      </span>
                    ) : null}
                    {typeof activeItem.durationMs === "number" && activeItem.durationMs > 0 ? (
                      <span className="tp-tabular text-[var(--ink-muted)]">
                        · 耗时 {(activeItem.durationMs / 1000).toFixed(1)}s
                      </span>
                    ) : null}
                    {typeof activeItem.score === "number" ? (
                      <span className="tp-tabular font-medium text-[var(--ink-primary)]">
                        · 评分 {activeItem.score.toFixed(1)}
                      </span>
                    ) : null}
                  </div>

                  {taskLineId ? (
                    <button
                      type="button"
                      disabled={Boolean(adoptingId) || adoptedId === activeItem.workerId}
                      onClick={() => onAdopt(activeItem.workerId)}
                      className="tp-press inline-flex h-[32px] items-center gap-1.5 rounded-full border-0 px-4 text-[12.5px] font-medium cursor-pointer disabled:opacity-55"
                      style={
                        adoptedId === activeItem.workerId
                          ? {
                              background: "var(--bg-subtle)",
                              color: "var(--status-online)",
                              border: "0.5px solid var(--edge-hairline)",
                            }
                          : {
                              background: "var(--ink-primary)",
                              color: "var(--bg-canvas)",
                            }
                      }
                    >
                      {adoptingId === activeItem.workerId ? (
                        <Loader2 size={12} className="animate-spin" />
                      ) : adoptedId === activeItem.workerId ? (
                        <Check size={12} />
                      ) : null}
                      <span>{adoptedId === activeItem.workerId ? "已采用此方案" : "一键采用此方案"}</span>
                    </button>
                  ) : null}
                </div>
              </>
            ) : null}
          </div>
        ) : (
          <div
            className="grid min-h-0 flex-1 gap-3 overflow-auto p-4"
            style={{
              background: "var(--bg-canvas)",
              gridTemplateColumns: `repeat(${Math.min(3, Math.max(1, rankings.length))}, minmax(280px, 1fr))`,
            }}
          >
            {rankings.map((item, idx) => {
              const isAdopted = adoptedId === item.workerId;
              const isAdopting = adoptingId === item.workerId;
              const family = detectModelFamily(item.model, null);
              const contenderLabel = item.role?.trim() || `方案 ${String.fromCharCode(65 + idx)}`;
              return (
                <div
                  key={item.workerId}
                  className="flex min-h-0 flex-col overflow-hidden rounded-[12px]"
                  style={{
                    background: "var(--bg-elevated)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <div
                    className="flex shrink-0 items-center justify-between gap-2 px-3.5 py-2.5"
                    style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
                  >
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="tp-tabular text-[11px] font-medium text-[var(--ink-muted)]">
                        #{idx + 1}
                      </span>
                      <ModelFamilyIcon family={family} size={11.5} />
                      <span className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                        {contenderLabel} · {formatModelLabel(item.model)}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-2 text-[11px] text-[var(--ink-muted)]">
                      {typeof item.score === "number" ? (
                        <span className="tp-tabular font-medium text-[var(--ink-primary)]">
                          {item.score.toFixed(1)}
                        </span>
                      ) : null}
                      {typeof item.durationMs === "number" && item.durationMs > 0 ? (
                        <span className="tp-tabular">{(item.durationMs / 1000).toFixed(1)}s</span>
                      ) : null}
                    </div>
                  </div>

                  <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 text-[13px] leading-[1.65] text-[var(--ink-primary)]">
                    {item.output?.trim() ? (
                      <Markdown text={item.output} />
                    ) : (
                      <div className="py-6 text-center text-[12px] text-[var(--ink-muted)]">
                        暂无输出
                      </div>
                    )}
                  </div>

                  {taskLineId ? (
                    <div
                      className="flex shrink-0 items-center justify-end px-3.5 py-2.5"
                      style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                    >
                      <button
                        type="button"
                        disabled={Boolean(adoptingId) || isAdopted}
                        onClick={() => onAdopt(item.workerId)}
                        className="tp-press inline-flex h-[28px] items-center gap-1 rounded-full border-0 px-3 text-[11.5px] font-medium cursor-pointer disabled:opacity-55"
                        style={
                          isAdopted
                            ? {
                                background: "var(--bg-subtle)",
                                color: "var(--status-online)",
                                border: "0.5px solid var(--edge-hairline)",
                              }
                            : {
                                background: "var(--ink-primary)",
                                color: "var(--bg-canvas)",
                              }
                        }
                      >
                        {isAdopting ? (
                          <Loader2 size={11} className="animate-spin" />
                        ) : isAdopted ? (
                          <Check size={11} />
                        ) : null}
                        <span>{isAdopted ? "已采用此方案" : "一键采用此方案"}</span>
                      </button>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

export const BlindResultFooter = memo(function BlindResultFooter({
  blindResult,
  taskLineId,
  onRefresh,
}: BlindResultFooterProps) {
  const [adoptingId, setAdoptingId] = useState<string | null>(null);
  const [adoptedId, setAdoptedId] = useState<string | null>(null);
  const [compareModalWorkerId, setCompareModalWorkerId] = useState<string | null>(null);
  const [compareModalOpen, setCompareModalOpen] = useState(false);
  const [savingRef, setSavingRef] = useState(false);
  const [savedRefLocally, setSavedRefLocally] = useState(false);

  const rankings = useMemo(() => blindResult.rankings ?? [], [blindResult.rankings]);
  const isSavedRef = Boolean(blindResult.savedAsReference || savedRefLocally);

  const handleAdopt = async (workerId: string) => {
    if (!taskLineId || adoptingId) return;
    setAdoptingId(workerId);
    try {
      const res = await desktopApi.adoptBlindResult(taskLineId, workerId);
      if (res.ok) {
        setAdoptedId(workerId);
        if (onRefresh) await onRefresh();
      }
    } finally {
      setAdoptingId(null);
    }
  };

  const handleSaveReference = async () => {
    if (!taskLineId || savingRef || isSavedRef) return;
    setSavingRef(true);
    try {
      const res = await desktopApi.saveBlindReference(taskLineId);
      if (res.ok) {
        setSavedRefLocally(true);
        if (onRefresh) await onRefresh();
      }
    } finally {
      setSavingRef(false);
    }
  };

  const openComparisonModal = (workerId?: string) => {
    setCompareModalWorkerId(workerId ?? rankings[0]?.workerId ?? null);
    setCompareModalOpen(true);
  };

  return (
    <>
      <div
        className="flex w-full max-w-[560px] flex-col overflow-hidden rounded-[13px]"
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between gap-2 px-3.5 py-2.5"
          style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
        >
          <div className="flex min-w-0 items-center gap-2">
            <Trophy size={13} strokeWidth={1.75} className="shrink-0 text-[var(--ink-secondary)]" />
            <span className="truncate text-[13px] font-medium text-[var(--ink-primary)]">
              盲选对比
            </span>
            {rankings.length > 0 ? (
              <span className="tp-tabular shrink-0 text-[11.5px] text-[var(--ink-muted)]">
                · {rankings.length} 个方案
              </span>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {taskLineId ? (
              <button
                type="button"
                disabled={savingRef || isSavedRef}
                onClick={() => void handleSaveReference()}
                className={cn(
                  "tp-press inline-flex h-[24px] shrink-0 items-center gap-1 rounded-md border-0 bg-transparent px-2 text-[11.5px] transition-colors",
                  isSavedRef
                    ? "text-[var(--ink-muted)] cursor-default"
                    : "text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer",
                )}
              >
                {savingRef ? (
                  <Loader2 size={11} className="animate-spin" />
                ) : isSavedRef ? (
                  <Check size={11} />
                ) : (
                  <Bookmark size={11} />
                )}
                <span>{isSavedRef ? "已保存参考" : "保存为参考"}</span>
              </button>
            ) : null}

            {rankings.length > 0 ? (
              <button
                type="button"
                onClick={() => openComparisonModal()}
                className="tp-press inline-flex h-[24px] shrink-0 items-center gap-1 rounded-md px-2 text-[11.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <Eye size={11} />
                <span>对比预览</span>
              </button>
            ) : null}
          </div>
        </div>

        {blindResult.summary ? (
          <div
            className="px-3.5 py-2 text-[12px] leading-[1.55] text-[var(--ink-secondary)]"
            style={{ borderBottom: rankings.length > 0 ? "0.5px solid var(--edge-hairline)" : undefined }}
          >
            {stripMarkdownFileLinks(blindResult.summary)}
          </div>
        ) : null}

        {rankings.length > 0 ? (
          <div className="flex flex-col divide-y" style={{ borderColor: "var(--edge-hairline)" }}>
            {rankings.map((item, idx) => {
              const isWinner =
                (blindResult.winnerWorkerId && blindResult.winnerWorkerId === item.workerId) ||
                (!blindResult.winnerWorkerId && idx === 0);
              const isAdopted = adoptedId === item.workerId;
              const isAdopting = adoptingId === item.workerId;
              const family = detectModelFamily(item.model, null);

              return (
                <div
                  key={item.workerId}
                  className="flex flex-col gap-1.5 px-3.5 py-2.5 transition-colors hover:bg-[var(--bg-hover)]/40"
                  style={{ borderColor: "var(--edge-hairline)" }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => openComparisonModal(item.workerId)}
                      title="点击打开对比预览"
                      className="flex min-w-0 flex-1 items-center gap-2 border-0 bg-transparent p-0 text-left cursor-pointer"
                    >
                      <span className="tp-tabular w-4 shrink-0 text-[11px] font-medium text-[var(--ink-muted)]">
                        #{idx + 1}
                      </span>
                      <ModelFamilyIcon family={family} size={12} />
                      <span className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                        {formatModelLabel(item.model)}
                      </span>
                      {item.effortLevel ? (
                        <span className="shrink-0 text-[11px] text-[var(--ink-muted)]">
                          {formatEffortLabel(item.effortLevel)}
                        </span>
                      ) : null}
                      {isWinner ? (
                        <span className="shrink-0 text-[10.5px] font-medium text-[var(--ink-primary)]">
                          · 推荐
                        </span>
                      ) : null}
                    </button>

                    <div className="flex shrink-0 items-center gap-2.5">
                      {typeof item.score === "number" ? (
                        <span className="tp-tabular text-[11.5px] font-medium text-[var(--ink-primary)]">
                          {item.score.toFixed(1)}
                        </span>
                      ) : null}
                      {typeof item.durationMs === "number" && item.durationMs > 0 ? (
                        <span className="tp-tabular text-[11px] text-[var(--ink-muted)]">
                          {(item.durationMs / 1000).toFixed(1)}s
                        </span>
                      ) : null}
                      {taskLineId ? (
                        <button
                          type="button"
                          disabled={Boolean(adoptingId) || isAdopted}
                          onClick={() => void handleAdopt(item.workerId)}
                          className={cn(
                            "tp-press inline-flex h-[24px] items-center gap-1 rounded-full px-2.5 text-[11px] transition-colors cursor-pointer",
                            isAdopted && "opacity-80 cursor-default",
                          )}
                          style={
                            isAdopted
                              ? {
                                  background: "transparent",
                                  border: "0.5px solid var(--edge-hairline)",
                                  color: "var(--status-online)",
                                }
                              : isWinner
                                ? {
                                    background: "var(--ink-primary)",
                                    border: "none",
                                    color: "var(--bg-canvas)",
                                    fontWeight: 500,
                                  }
                                : {
                                    background: "transparent",
                                    border: "0.5px solid var(--edge-strong)",
                                    color: "var(--ink-primary)",
                                  }
                          }
                        >
                          {isAdopting ? (
                            <Loader2 size={10.5} className="animate-spin" />
                          ) : isAdopted ? (
                            <Check size={10.5} />
                          ) : null}
                          <span>{isAdopted ? "已采用" : "一键采用"}</span>
                        </button>
                      ) : null}
                    </div>
                  </div>

                  {item.comment ? (
                    <div className="pl-6 text-[11.5px] leading-[1.5] text-[var(--ink-tertiary)]">
                      {stripMarkdownFileLinks(item.comment)}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : null}
      </div>

      <BlindComparisonModal
        open={compareModalOpen}
        blindResult={blindResult}
        initialWorkerId={compareModalWorkerId}
        taskLineId={taskLineId}
        adoptingId={adoptingId}
        adoptedId={adoptedId}
        onAdopt={(wid) => void handleAdopt(wid)}
        onClose={() => setCompareModalOpen(false)}
      />
    </>
  );
});

/* -------------------------------------------------------------------------- */
/* LiveTaskCard                                                               */
/* -------------------------------------------------------------------------- */

export interface LiveTaskCardProps {
  card: LiveTaskCardPayload;
  modelOptions: QuickModelOption[];
  onRefresh: () => Promise<void>;
  canApprove?: boolean;
  approverOwnerName?: string;
  createdAt?: number;
  reviewDiffs?: ReviewDiffItem[];
  attachments?: ChatAttachment[];
  onPreviewDiff?: (rev: ReviewDiffItem) => void;
  onResolveReview?: (id: string, decision: "accepted" | "reverted") => void;
  onOpenAttachment?: (att: ChatAttachment) => void;
}

export function isUnifiedWorkflowCard(card: LiveTaskCardPayload): boolean {
  return (
    card.phase === "proposed" ||
    card.mode === "parallel" ||
    card.mode === "blind" ||
    card.mode === "self_claim" ||
    (card.steps?.length ?? 0) > 1 ||
    Boolean(card.reviewGate && card.reviewGate.mode !== "none") ||
    Boolean(card.approvalGate?.required || card.approvalGate?.status === "waiting") ||
    Boolean(card.specEnabled) ||
    Boolean(card.proposedWorkflow)
  );
}

type SoloStepDraft = NonNullable<LiveTaskCardPayload["steps"]>[number];
type ClaimWorkerDraft = NonNullable<LiveTaskCardPayload["claimPool"]>["workers"][number];

export const LiveTaskCard = memo(function LiveTaskCard(props: LiveTaskCardProps) {
  const { snapshot } = useAppState();
  const card = props.card;
  const leadBot = useMemo(
    () => (snapshot?.bots ?? []).find((b) => b.id === card.leadBotId),
    [snapshot?.bots, card.leadBotId],
  );
  const handleStop = useCallback(() => {
    void desktopApi.stopTaskLine(card.taskLineId).then(() => props.onRefresh());
  }, [card.taskLineId, props.onRefresh]);

  const shouldUseUnifiedBubbleCard = isUnifiedWorkflowCard(card);

  if (shouldUseUnifiedBubbleCard) {
    return (
      <div className="my-1 flex flex-col gap-2">
        <UnifiedWorkflowBubbleCard
          card={card}
          bot={leadBot}
          onRefresh={props.onRefresh}
          onStop={handleStop}
          canApprove={props.canApprove}
          approverOwnerName={props.approverOwnerName}
          reviewDiffs={props.reviewDiffs}
          attachments={props.attachments}
          onPreviewDiff={props.onPreviewDiff}
          onResolveReview={props.onResolveReview}
          onOpenAttachment={props.onOpenAttachment}
        />
        {card.phase === "completed" && card.blindResult ? (
          <BlindResultFooter
            blindResult={card.blindResult}
            taskLineId={card.taskLineId}
            onRefresh={props.onRefresh}
          />
        ) : null}
      </div>
    );
  }
  return <LiveTaskCardBody {...props} />;
});

const LiveTaskCardBody = memo(function LiveTaskCardBody({
  card: rawCard,
  modelOptions,
  onRefresh,
  canApprove = true,
  approverOwnerName,
  createdAt,
}: LiveTaskCardProps) {
  const isFailedPhase = (rawCard.phase as string) === "failed";
  const lastActivityTs = rawCard.updatedAt || rawCard.startedAt || createdAt || 0;
  const hasUnstartedLegacyPlanOnly =
    !rawCard.approvalGate &&
    !rawCard.reviewGate &&
    !rawCard.proposedWorkflow &&
    !rawCard.scopeSummary &&
    (((rawCard.steps?.length ?? 0) > 0 && rawCard.steps!.every((s) => s.status === "pending")) ||
      ((rawCard.workers?.length ?? 0) > 0 &&
        rawCard.workers!.every((w) => w.status === "pending")) ||
      ((rawCard.claimPool?.tasks?.length ?? 0) > 0 &&
        rawCard.claimPool!.tasks.every((t) => t.status === "pending")));
  const isWorkflowGateWaiting =
    rawCard.approvalGate?.status === "waiting" ||
    (rawCard.phase === "awaiting_approval" && !hasUnstartedLegacyPlanOnly);
  const isLegacyPreExecApproval =
    rawCard.phase === "awaiting_approval" && hasUnstartedLegacyPlanOnly;
  const isStaleZombie =
    rawCard.phase !== "completed" &&
    rawCard.phase !== "cancelled" &&
    !isFailedPhase &&
    rawCard.phase !== "awaiting_approval" &&
    !isWorkflowGateWaiting &&
    lastActivityTs > 0 &&
    Date.now() - lastActivityTs > 30 * 60 * 1000;
  const card: LiveTaskCardPayload = rawCard;
  const isTerminalPhase =
    !isWorkflowGateWaiting &&
    (card.phase === "completed" || card.phase === "cancelled" || isFailedPhase || isStaleZombie);
  const isActiveExecution = !isTerminalPhase && !isLegacyPreExecApproval && !isWorkflowGateWaiting;
  const { snapshot } = useAppState();
  const [addTaskOpen, setAddTaskOpen] = useState(false);
  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [newTaskDesc, setNewTaskDesc] = useState("");
  const [newTaskBotId, setNewTaskBotId] = useState("");
  const [addingTask, setAddingTask] = useState(false);
  const [addTaskError, setAddTaskError] = useState<string | null>(null);

  // ALL hooks declared unconditionally at top — auto-collapse on completed/cancelled/stale
  const [expanded, setExpanded] = useState<boolean>(
    isLegacyPreExecApproval ||
      isWorkflowGateWaiting ||
      (!isTerminalPhase &&
        (card.phase === "dispatching" ||
          card.phase === "running" ||
          card.phase === "summarizing")),
  );
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [expandedOutputIds, setExpandedOutputIds] = useState<Record<string, boolean>>({});
  const [expandedToolStepIds, setExpandedToolStepIds] = useState<Record<string, boolean>>({});
  const [expandedStageOverrides, setExpandedStageOverrides] = useState<Record<string, boolean>>({});

  // Approval editor states
  const [draftTitle, setDraftTitle] = useState<string>(card.title);
  const [draftSteps, setDraftSteps] = useState<SoloStepDraft[]>(() => card.steps ?? []);
  const [draftWorkers, setDraftWorkers] = useState<LiveTaskWorkerSlot[]>(() => card.workers ?? []);
  const [draftClaimTasks, setDraftClaimTasks] = useState<LiveTaskClaimItem[]>(
    () => card.claimPool?.tasks ?? [],
  );
  const [draftClaimWorkers, setDraftClaimWorkers] = useState<ClaimWorkerDraft[]>(
    () => card.claimPool?.workers ?? [],
  );
  const [sharedBlindPrompt, setSharedBlindPrompt] = useState<string>(
    () => card.workers?.[0]?.task ?? "",
  );
  const [expandedEditorKey, setExpandedEditorKey] = useState<string | null>(null);
  const [rewritingKey, setRewritingKey] = useState<string | null>(null);
  const [dragWorkerId, setDragWorkerId] = useState<string | null>(null);
  const [dragOverWorkerId, setDragOverWorkerId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState<"approve" | "cancel" | null>(null);
  const [stoppingTask, setStoppingTask] = useState(false);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [gateResolving, setGateResolving] = useState<"approve" | "rework" | null>(null);
  const [gateFeedback, setGateFeedback] = useState<string>("");
  const [gateError, setGateError] = useState<string | null>(null);

  const resolveCardBot = useMemo(() => {
    const list = snapshot?.bots ?? [];
    return (botId?: string | null, botName?: string | null): Bot | undefined => {
      if (botId) {
        const byId = list.find((b) => b.id === botId);
        if (byId) return byId;
      }
      const clean = (botName ?? "").replace(/^@/, "").trim().toLowerCase();
      if (clean) {
        return list.find((b) => b.name.trim().toLowerCase() === clean);
      }
      return undefined;
    };
  }, [snapshot?.bots]);

  // Live 1s elapsed timer during active execution
  useEffect(() => {
    if (!isActiveExecution) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isActiveExecution]);

  // Expand on awaiting_approval / gate waiting; auto-collapse cleanly when completed, cancelled, failed, or stale
  useEffect(() => {
    if (card.phase === "awaiting_approval" || isWorkflowGateWaiting) {
      setExpanded(true);
    } else if (isTerminalPhase) {
      setExpanded(false);
    }
  }, [card.phase, isWorkflowGateWaiting, isTerminalPhase]);

  // Sync draft state when card identity/version updates in approval mode
  useEffect(() => {
    if (card.phase !== "awaiting_approval") return;
    setDraftTitle(card.title);
    setDraftSteps(card.steps ?? []);
    setDraftWorkers(card.workers ?? []);
    setDraftClaimTasks(card.claimPool?.tasks ?? []);
    setDraftClaimWorkers(card.claimPool?.workers ?? []);
    if (card.mode === "blind" && card.workers?.[0]?.task) {
      setSharedBlindPrompt(card.workers[0].task);
    }
  }, [card.taskLineId, card.updatedAt, card.phase]);

  const progress = useMemo(() => computeProgressRatio(card), [card]);
  const isMultiStageWorkflow = useMemo(() => isMultiStageWorkflowCard(card), [card]);
  const soloWorkflowStages = useMemo(() => {
    if (!isMultiStageWorkflow || card.mode !== "solo") return [];
    const steps = card.steps ?? [];
    const groups: Array<{ key: string; label: string; steps: SoloStepDraft[] }> = [];
    const byLabel = new Map<string, { key: string; label: string; steps: SoloStepDraft[] }>();
    for (const st of steps) {
      const parsed = parseWaveStepTitle(st.title);
      const label = parsed.waveLabel || "执行任务";
      let grp = byLabel.get(label);
      if (!grp) {
        grp = { key: `solo-stage:${label}`, label, steps: [] };
        byLabel.set(label, grp);
        groups.push(grp);
      }
      grp.steps.push(st);
    }
    return groups;
  }, [isMultiStageWorkflow, card.mode, card.steps]);

  const totalToolCalls = useMemo(() => {
    if (typeof card.toolCallCount === "number" && card.toolCallCount > 0) {
      return card.toolCallCount;
    }
    let count = 0;
    for (const st of card.steps ?? []) count += st.toolCalls?.length ?? 0;
    for (const w of card.workers ?? []) count += w.toolCalls?.length ?? 0;
    return count;
  }, [card.toolCallCount, card.steps, card.workers]);

  const elapsedMs = useMemo(() => {
    const end = isTerminalPhase ? (card.updatedAt || nowMs) : nowMs;
    return Math.max(0, end - (card.startedAt || end));
  }, [isTerminalPhase, card.startedAt, card.updatedAt, nowMs]);

  const silentSec = useMemo(() => {
    if (!isActiveExecution || lastActivityTs <= 0) return 0;
    return Math.max(0, Math.floor((nowMs - lastActivityTs) / 1000));
  }, [isActiveExecution, lastActivityTs, nowMs]);

  const hasRunningTool = useMemo(() => {
    if (!isActiveExecution) return false;
    for (const st of card.steps ?? []) {
      if (st.toolCalls?.some((tc) => tc.status === "running")) return true;
    }
    for (const w of card.workers ?? []) {
      if (w.toolCalls?.some((tc) => tc.status === "running")) return true;
    }
    return false;
  }, [isActiveExecution, card.steps, card.workers]);

  const groupedClaimTasks = useMemo(() => {
    const tasks = card.claimPool?.tasks ?? [];
    return {
      done: tasks.filter((t) => t.status === "done" || t.status === "failed"),
      claimed: tasks.filter((t) => t.status === "claimed"),
      pending: tasks.filter((t) => t.status === "pending"),
    };
  }, [card.claimPool?.tasks]);

  const selectableModels = useMemo(() => {
    const seen = new Set<string>();
    const out: QuickModelOption[] = [];
    for (const opt of modelOptions) {
      const k = `${opt.engine}:${opt.model}`.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(opt);
    }
    return out;
  }, [modelOptions]);

  const handleRewritePrompt = async (
    key: string,
    draft: string,
    context: string,
    onApply: (rewritten: string) => void,
  ) => {
    const trimmed = draft.trim();
    if (!trimmed || rewritingKey) return;
    setRewritingKey(key);
    setEditorError(null);
    try {
      const res = await desktopApi.rewriteTaskCardPrompt(card.taskLineId, {
        draft: trimmed,
        context,
        botId: card.leadBotId,
      });
      if (res.ok && res.rewritten) {
        onApply(res.rewritten);
      } else {
        setEditorError(res.error ?? "提示词重写失败");
      }
    } finally {
      setRewritingKey(null);
    }
  };

  const handleApprove = async () => {
    if (submitting) return;
    setSubmitting("approve");
    setEditorError(null);
    try {
      const patch: Partial<LiveTaskCardPayload> = {
        title: draftTitle.trim() || card.title,
      };
      if (card.mode === "solo") {
        patch.steps = draftSteps;
      } else if (card.mode === "parallel" || card.mode === "blind") {
        patch.workers = draftWorkers;
      } else if (card.mode === "self_claim") {
        patch.claimPool = {
          tasks: draftClaimTasks,
          workers: draftClaimWorkers,
        };
      }
      const patchRes = await desktopApi.patchTaskCard(card.taskLineId, patch);
      if (!patchRes.ok) {
        setEditorError(patchRes.error ?? "保存修改失败");
        return;
      }
      const appRes = await desktopApi.approveTaskCard(card.taskLineId);
      if (!appRes.ok) {
        setEditorError(appRes.error ?? "启动执行失败");
        return;
      }
      await onRefresh();
    } finally {
      setSubmitting(null);
    }
  };

  const handleCancel = async () => {
    if (submitting) return;
    setSubmitting("cancel");
    setEditorError(null);
    try {
      const res = await desktopApi.cancelTaskCard(card.taskLineId);
      if (!res.ok) {
        setEditorError(res.error ?? "取消任务失败");
        return;
      }
      await onRefresh();
    } finally {
      setSubmitting(null);
    }
  };

  const handleStopTask = async () => {
    if (stoppingTask) return;
    setStoppingTask(true);
    try {
      await desktopApi.stopTaskLine(card.taskLineId);
      await onRefresh();
    } finally {
      setStoppingTask(false);
    }
  };

  const handleAddSubtask = async () => {
    const title = newTaskTitle.trim();
    if (!title || addingTask) return;
    setAddingTask(true);
    setAddTaskError(null);
    try {
      const res = await desktopApi.addTaskToCard(card.taskLineId, {
        title,
        ...(newTaskBotId ? { assigneeBotId: newTaskBotId } : {}),
        ...(newTaskDesc.trim() ? { description: newTaskDesc.trim() } : {}),
      });
      if (!res.ok) {
        setAddTaskError(res.error ?? "追加子任务失败");
        return;
      }
      setNewTaskTitle("");
      setNewTaskDesc("");
      setNewTaskBotId("");
      setAddTaskOpen(false);
      setExpanded(true);
      await onRefresh();
    } catch {
      setAddTaskError("网络异常，请重试");
    } finally {
      setAddingTask(false);
    }
  };

  const handleWorkerDrop = (e: DragEvent<HTMLDivElement>, targetId: string) => {
    e.preventDefault();
    const sourceId = dragWorkerId || e.dataTransfer.getData("text/plain");
    setDragWorkerId(null);
    setDragOverWorkerId(null);
    if (!sourceId || sourceId === targetId) return;
    setDraftWorkers((prev) => {
      const srcIdx = prev.findIndex((w) => w.id === sourceId);
      const dstIdx = prev.findIndex((w) => w.id === targetId);
      if (srcIdx < 0 || dstIdx < 0) return prev;
      const src = prev[srcIdx]!;
      const dst = prev[dstIdx]!;
      return prev.map((w, idx) => {
        if (idx === srcIdx) return { ...w, task: dst.task };
        if (idx === dstIdx) return { ...w, task: src.task };
        return w;
      });
    });
  };

  const handleResolveWorkflowGate = async (decision: "approve" | "rework") => {
    if (gateResolving || !canApprove) return;
    setGateResolving(decision);
    setGateError(null);
    try {
      const trimmedFeedback = gateFeedback.trim();
      const res = await desktopApi.resolveWorkflowGate(card.taskLineId, {
        decision,
        ...(trimmedFeedback ? { feedback: trimmedFeedback } : {}),
      });
      if (!res.ok) {
        setGateError(res.error ?? "审批提交失败，请重试");
        return;
      }
      setGateFeedback("");
      await onRefresh?.();
    } catch {
      setGateError("网络异常，请重试");
    } finally {
      setGateResolving(null);
    }
  };

  const modeLabel = MODE_LABELS[card.mode] ?? "执行方案";
  const isInterrupted =
    card.phase === "cancelled" ||
    (card.phase === "completed" && progress.total > 0 && progress.done < progress.total);
  const stageLabel =
    card.phase === "awaiting_approval" || isWorkflowGateWaiting
      ? "待你审批"
      : isStaleZombie
        ? "已超时收口"
        : isFailedPhase
          ? "已超时"
          : isInterrupted
            ? "已中断"
            : card.phase === "completed"
              ? card.mode === "blind" && card.blindResult
                ? "盲选对比"
                : "已完成"
              : card.phase === "summarizing"
                ? "汇总中"
                : card.phase === "dispatching"
                  ? "派单中"
                  : "执行中";

  /* ======================================================================== */
  /* LEGACY PRE-EXECUTION PLAN APPROVAL MODE                                  */
  /* ======================================================================== */
  if (isLegacyPreExecApproval && !canApprove) {
    return (
      <div
        className="flex w-full max-w-[560px] flex-col gap-2 overflow-hidden rounded-[13px] px-4 py-3"
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        {card.title ? (
          <div className="flex items-center gap-2 text-[13px] font-medium text-[var(--ink-primary)]">
            <StatusDot tone="warning" pulse />
            <span className="truncate">{card.title}</span>
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <span
            className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11.5px] font-normal text-[var(--ink-secondary)]"
            style={{
              background: "var(--bg-subtle)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <StatusDot tone="warning" pulse />
            <span>等待 {approverOwnerName || "对方"} 审批中…</span>
          </span>
        </div>
      </div>
    );
  }

  if (isLegacyPreExecApproval) {
    const defChoice = resolveDefaultModelChoice(selectableModels);

    return (
      <div
        className="flex w-full max-w-[560px] flex-col overflow-hidden rounded-[13px]"
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-strong)",
        }}
      >
        {/* Clean Single-Line Header */}
        <div
          className="flex items-center justify-between gap-2 px-4 py-2.5"
          style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <StatusDot tone="warning" />
            <span className="truncate text-[13px] font-medium text-[var(--ink-primary)]">
              {modeLabel}
            </span>
            <span className="shrink-0 text-[11.5px] text-[var(--ink-muted)]">·</span>
            <span
              className="shrink-0 text-[11.5px]"
              style={{ color: "var(--status-warning)" }}
            >
              {stageLabel}
            </span>
            {card.specEnabled ? (
              <span className="shrink-0 text-[11px] text-[var(--ink-muted)]">· 规格</span>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              aria-label={expanded ? "收起方案" : "展开方案"}
              onClick={() => setExpanded((v) => !v)}
              className="tp-icon-btn"
              style={{ width: 24, height: 24 }}
            >
              {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            </button>
            <button
              type="button"
              aria-label="取消任务"
              title="取消任务"
              disabled={Boolean(submitting)}
              onClick={() => void handleCancel()}
              className="tp-icon-btn"
              style={{ width: 24, height: 24 }}
            >
              <X size={13} />
            </button>
          </div>
        </div>

        {/* Crisp Body */}
        {expanded ? (
          <div className="flex flex-col">
            {/* Editable Task Title */}
            <div
              className="px-4 py-2.5"
              style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
            >
              <input
                value={draftTitle}
                onChange={(e) => setDraftTitle(e.target.value)}
                placeholder="任务标题"
                className="w-full border-0 bg-transparent text-[13.5px] font-medium text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
              />
            </div>

            {/* SOLO EDITOR */}
            {card.mode === "solo" ? (
              <div className="flex flex-col">
                <div className="flex items-center justify-between px-4 pt-2.5 pb-1.5">
                  <span className="text-[11px] text-[var(--ink-muted)]">
                    执行步骤 ({draftSteps.length})
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setDraftSteps((prev) => [
                        ...prev,
                        {
                          id: `step-${Date.now()}-${prev.length + 1}`,
                          title: `步骤 ${prev.length + 1}`,
                          prompt: "",
                          status: "pending",
                        },
                      ])
                    }
                    className="inline-flex items-center gap-1 border-0 bg-transparent px-1.5 py-0.5 text-[11px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
                  >
                    <Plus size={11} />
                    <span>添加步骤</span>
                  </button>
                </div>

                <div className="flex flex-col divide-y" style={{ borderColor: "var(--edge-hairline)" }}>
                  {draftSteps.map((st, idx) => {
                    const key = `solo:${st.id}`;
                    const isOpen = expandedEditorKey === key;
                    return (
                      <div
                        key={st.id}
                        className="group/row flex flex-col gap-2 px-4 py-2 transition-colors hover:bg-[var(--bg-hover)]/45"
                        style={{ borderColor: "var(--edge-hairline)" }}
                      >
                        <div className="flex items-center gap-2">
                          <span className="tp-tabular w-4 shrink-0 text-[11px] text-[var(--ink-muted)]">
                            {idx + 1}
                          </span>
                          <input
                            value={st.title}
                            onChange={(e) =>
                              setDraftSteps((prev) =>
                                prev.map((item) =>
                                  item.id === st.id ? { ...item, title: e.target.value } : item,
                                ),
                              )
                            }
                            placeholder="步骤标题"
                            className="min-w-0 flex-1 border-0 bg-transparent text-[12.5px] text-[var(--ink-primary)] outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => setExpandedEditorKey(isOpen ? null : key)}
                            className="shrink-0 border-0 bg-transparent px-1.5 py-0.5 text-[11px] text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)] cursor-pointer"
                          >
                            {isOpen ? "收起" : "提示词"}
                          </button>
                          <button
                            type="button"
                            aria-label="删除步骤"
                            onClick={() =>
                              setDraftSteps((prev) => prev.filter((item) => item.id !== st.id))
                            }
                            className="shrink-0 border-0 bg-transparent p-1 text-[var(--ink-muted)] opacity-0 transition-opacity group-hover/row:opacity-100 hover:text-[var(--status-danger)] cursor-pointer"
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>

                        {isOpen ? (
                          <div className="flex flex-col gap-1.5 pl-6">
                            <textarea
                              rows={3}
                              value={st.prompt ?? ""}
                              onChange={(e) =>
                                setDraftSteps((prev) =>
                                  prev.map((item) =>
                                    item.id === st.id ? { ...item, prompt: e.target.value } : item,
                                  ),
                                )
                              }
                              placeholder="输入该步骤的具体执行提示词…"
                              className="w-full resize-y rounded-[8px] p-2 text-[12px] leading-[1.55] text-[var(--ink-primary)] outline-none"
                              style={{
                                background: "var(--bg-canvas)",
                                border: "0.5px solid var(--edge-hairline)",
                              }}
                            />
                            <div className="flex justify-end">
                              <button
                                type="button"
                                disabled={!(st.prompt || st.title).trim() || Boolean(rewritingKey)}
                                onClick={() =>
                                  void handleRewritePrompt(
                                    key,
                                    st.prompt?.trim() || st.title,
                                    `主任务：${draftTitle}\n步骤：${st.title}`,
                                    (rewritten) =>
                                      setDraftSteps((prev) =>
                                        prev.map((item) =>
                                          item.id === st.id ? { ...item, prompt: rewritten } : item,
                                        ),
                                      ),
                                  )
                                }
                                className="inline-flex h-[24px] items-center gap-1 rounded-full px-2.5 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer disabled:opacity-45"
                                style={{
                                  background: "transparent",
                                  border: "0.5px solid var(--edge-hairline)",
                                }}
                              >
                                {rewritingKey === key ? (
                                  <Loader2 size={11} className="animate-spin" />
                                ) : (
                                  <Sparkles size={11} />
                                )}
                                <span>AI 重写提示词</span>
                              </button>
                            </div>
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {/* PARALLEL EDITOR */}
            {card.mode === "parallel" ? (
              <div className="flex flex-col">
                <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-2.5 pb-1.5">
                  <span className="text-[11px] text-[var(--ink-muted)]">
                    并行执行分配 ({draftWorkers.length}) · 拖拽左侧手柄可交换任务
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const newId = `w-${Date.now()}-${draftWorkers.length + 1}`;
                        setDraftWorkers((prev) => [
                          ...prev,
                          {
                            id: newId,
                            role: `子任务 ${prev.length + 1}`,
                            engine: defChoice.engine,
                            model: defChoice.model,
                            effortLevel: "medium",
                            task: "请补充该子任务的具体目标与交付物",
                            status: "pending",
                          },
                        ]);
                        setExpandedEditorKey(`parallel:${newId}`);
                      }}
                      className="inline-flex items-center gap-1 border-0 bg-transparent px-1 py-0.5 text-[11px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
                    >
                      <Plus size={11} />
                      <span>添加任务</span>
                    </button>
                  </div>
                </div>

                <div className="flex flex-col divide-y" style={{ borderColor: "var(--edge-hairline)" }}>
                  {draftWorkers.map((w) => {
                    const key = `parallel:${w.id}`;
                    const isOpen = expandedEditorKey === key;
                    const isDropTarget = dragOverWorkerId === w.id && dragWorkerId !== w.id;
                    return (
                      <div
                        key={w.id}
                        draggable
                        onDragStart={(e) => {
                          setDragWorkerId(w.id);
                          e.dataTransfer.setData("text/plain", w.id);
                          e.dataTransfer.effectAllowed = "move";
                        }}
                        onDragOver={(e) => {
                          e.preventDefault();
                          e.dataTransfer.dropEffect = "move";
                          if (dragOverWorkerId !== w.id) setDragOverWorkerId(w.id);
                        }}
                        onDragLeave={() => {
                          if (dragOverWorkerId === w.id) setDragOverWorkerId(null);
                        }}
                        onDrop={(e) => handleWorkerDrop(e, w.id)}
                        onDragEnd={() => {
                          setDragWorkerId(null);
                          setDragOverWorkerId(null);
                        }}
                        className={cn(
                          "group/row flex flex-col gap-1.5 px-4 py-2.5 transition-colors hover:bg-[var(--bg-hover)]/45",
                          isDropTarget && "bg-[var(--bg-subtle)]",
                        )}
                        style={{ borderColor: "var(--edge-hairline)" }}
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className="cursor-grab text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                            title="拖拽以交换任务归属"
                          >
                            <GripVertical size={12} />
                          </span>
                          <input
                            value={w.role}
                            onChange={(e) =>
                              setDraftWorkers((prev) =>
                                prev.map((item) =>
                                  item.id === w.id ? { ...item, role: e.target.value } : item,
                                ),
                              )
                            }
                            placeholder="角色名"
                            className="min-w-[80px] flex-1 border-0 bg-transparent text-[12.5px] font-medium text-[var(--ink-primary)] outline-none"
                          />
                          <CompactModelEffortPill
                            engine={w.engine}
                            model={w.model}
                            effort={w.effortLevel}
                            selectableModels={selectableModels}
                            onChangeModel={(engine, model) =>
                              setDraftWorkers((prev) =>
                                prev.map((item) =>
                                  item.id === w.id ? { ...item, engine, model } : item,
                                ),
                              )
                            }
                            onChangeEffort={(effortLevel) =>
                              setDraftWorkers((prev) =>
                                prev.map((item) =>
                                  item.id === w.id ? { ...item, effortLevel } : item,
                                ),
                              )
                            }
                          />
                          <button
                            type="button"
                            aria-label="删除任务行"
                            onClick={() =>
                              setDraftWorkers((prev) => prev.filter((item) => item.id !== w.id))
                            }
                            className="border-0 bg-transparent p-1 text-[var(--ink-muted)] opacity-0 transition-opacity group-hover/row:opacity-100 hover:text-[var(--status-danger)] cursor-pointer"
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>

                        <button
                          type="button"
                          onClick={() => setExpandedEditorKey(isOpen ? null : key)}
                          className="flex items-center justify-between gap-2 border-0 bg-transparent pl-5 text-left text-[11.5px] text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)] cursor-pointer"
                        >
                          <span className="truncate">{w.task || "点击编辑完整提示词…"}</span>
                          <span className="shrink-0 text-[10.5px] text-[var(--ink-muted)]">
                            {isOpen ? "收起" : "编辑"}
                          </span>
                        </button>

                        {isOpen ? (
                          <div className="flex flex-col gap-1.5 pt-1 pl-5">
                            <textarea
                              rows={3}
                              value={w.task}
                              onChange={(e) =>
                                setDraftWorkers((prev) =>
                                  prev.map((item) =>
                                    item.id === w.id ? { ...item, task: e.target.value } : item,
                                  ),
                                )
                              }
                              placeholder="输入交给该代理的完整提示词…"
                              className="w-full resize-y rounded-[8px] p-2 text-[12px] leading-[1.55] text-[var(--ink-primary)] outline-none"
                              style={{
                                background: "var(--bg-canvas)",
                                border: "0.5px solid var(--edge-hairline)",
                              }}
                            />
                            <div className="flex justify-end">
                              <button
                                type="button"
                                disabled={!w.task.trim() || Boolean(rewritingKey)}
                                onClick={() =>
                                  void handleRewritePrompt(
                                    key,
                                    w.task,
                                    `主任务：${draftTitle}\n角色：${w.role}\n模型：${w.model}`,
                                    (rewritten) =>
                                      setDraftWorkers((prev) =>
                                        prev.map((item) =>
                                          item.id === w.id ? { ...item, task: rewritten } : item,
                                        ),
                                      ),
                                  )
                                }
                                className="inline-flex h-[24px] items-center gap-1 rounded-full px-2.5 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer disabled:opacity-45"
                                style={{
                                  background: "transparent",
                                  border: "0.5px solid var(--edge-hairline)",
                                }}
                              >
                                {rewritingKey === key ? (
                                  <Loader2 size={11} className="animate-spin" />
                                ) : (
                                  <Sparkles size={11} />
                                )}
                                <span>AI 重写提示词</span>
                              </button>
                            </div>
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {/* SELF_CLAIM EDITOR */}
            {card.mode === "self_claim" ? (
              <div className="flex flex-col">
                <div className="flex items-center justify-between px-4 pt-2.5 pb-1.5">
                  <span className="text-[11px] text-[var(--ink-muted)]">
                    任务池 ({draftClaimTasks.length})
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      const newId = `ct-${Date.now()}-${draftClaimTasks.length + 1}`;
                      setDraftClaimTasks((prev) => [
                        ...prev,
                        {
                          id: newId,
                          title: `任务 ${prev.length + 1}`,
                          prompt: "",
                          status: "pending",
                        },
                      ]);
                      setExpandedEditorKey(`claim:${newId}`);
                    }}
                    className="inline-flex items-center gap-1 border-0 bg-transparent px-1 py-0.5 text-[11px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
                  >
                    <Plus size={11} />
                    <span>添加任务</span>
                  </button>
                </div>

                <div className="flex flex-col divide-y" style={{ borderColor: "var(--edge-hairline)" }}>
                  {draftClaimTasks.map((t, idx) => {
                    const key = `claim:${t.id}`;
                    const isOpen = expandedEditorKey === key;
                    return (
                      <div
                        key={t.id}
                        className="group/row flex flex-col gap-1.5 px-4 py-2 transition-colors hover:bg-[var(--bg-hover)]/45"
                        style={{ borderColor: "var(--edge-hairline)" }}
                      >
                        <div className="flex items-center gap-2">
                          <span className="tp-tabular w-4 shrink-0 text-[11px] text-[var(--ink-muted)]">
                            {idx + 1}
                          </span>
                          <input
                            value={t.title}
                            onChange={(e) =>
                              setDraftClaimTasks((prev) =>
                                prev.map((item) =>
                                  item.id === t.id ? { ...item, title: e.target.value } : item,
                                ),
                              )
                            }
                            placeholder="任务标题"
                            className="min-w-0 flex-1 border-0 bg-transparent text-[12.5px] text-[var(--ink-primary)] outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => setExpandedEditorKey(isOpen ? null : key)}
                            className="shrink-0 border-0 bg-transparent px-1.5 py-0.5 text-[11px] text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)] cursor-pointer"
                          >
                            {isOpen ? "收起" : "提示词"}
                          </button>
                          <button
                            type="button"
                            aria-label="删除任务"
                            onClick={() =>
                              setDraftClaimTasks((prev) => prev.filter((item) => item.id !== t.id))
                            }
                            className="shrink-0 border-0 bg-transparent p-1 text-[var(--ink-muted)] opacity-0 transition-opacity group-hover/row:opacity-100 hover:text-[var(--status-danger)] cursor-pointer"
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>

                        {isOpen ? (
                          <div className="flex flex-col gap-1.5 pl-6">
                            <textarea
                              rows={3}
                              value={t.prompt}
                              onChange={(e) =>
                                setDraftClaimTasks((prev) =>
                                  prev.map((item) =>
                                    item.id === t.id ? { ...item, prompt: e.target.value } : item,
                                  ),
                                )
                              }
                              placeholder="输入任务完整提示词…"
                              className="w-full resize-y rounded-[8px] p-2 text-[12px] leading-[1.55] text-[var(--ink-primary)] outline-none"
                              style={{
                                background: "var(--bg-canvas)",
                                border: "0.5px solid var(--edge-hairline)",
                              }}
                            />
                            <div className="flex justify-end">
                              <button
                                type="button"
                                disabled={!(t.prompt || t.title).trim() || Boolean(rewritingKey)}
                                onClick={() =>
                                  void handleRewritePrompt(
                                    key,
                                    t.prompt.trim() || t.title,
                                    `主任务：${draftTitle}\n子任务：${t.title}`,
                                    (rewritten) =>
                                      setDraftClaimTasks((prev) =>
                                        prev.map((item) =>
                                          item.id === t.id ? { ...item, prompt: rewritten } : item,
                                        ),
                                      ),
                                  )
                                }
                                className="inline-flex h-[24px] items-center gap-1 rounded-full px-2.5 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer disabled:opacity-45"
                                style={{
                                  background: "transparent",
                                  border: "0.5px solid var(--edge-hairline)",
                                }}
                              >
                                {rewritingKey === key ? (
                                  <Loader2 size={11} className="animate-spin" />
                                ) : (
                                  <Sparkles size={11} />
                                )}
                                <span>AI 重写提示词</span>
                              </button>
                            </div>
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>

                {/* Worker Pool */}
                <div
                  className="flex items-center justify-between px-4 pt-3 pb-1.5"
                  style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                >
                  <span className="text-[11px] text-[var(--ink-muted)]">
                    执行模型池 ({draftClaimWorkers.length})
                  </span>
                </div>

                <div className="flex flex-col divide-y" style={{ borderColor: "var(--edge-hairline)" }}>
                  {draftClaimWorkers.map((cw) => (
                    <div
                      key={cw.id}
                      className="group/row flex flex-wrap items-center gap-2 px-4 py-2 transition-colors hover:bg-[var(--bg-hover)]/45"
                      style={{ borderColor: "var(--edge-hairline)" }}
                    >
                      <input
                        value={cw.role}
                        onChange={(e) =>
                          setDraftClaimWorkers((prev) =>
                            prev.map((item) =>
                              item.id === cw.id ? { ...item, role: e.target.value } : item,
                            ),
                          )
                        }
                        placeholder="执行者名称"
                        className="min-w-[80px] flex-1 border-0 bg-transparent text-[12.5px] text-[var(--ink-primary)] outline-none"
                      />
                      <CompactModelEffortPill
                        engine={cw.engine}
                        model={cw.model}
                        effort={cw.effortLevel}
                        selectableModels={selectableModels}
                        onChangeModel={(engine, model) =>
                          setDraftClaimWorkers((prev) =>
                            prev.map((item) =>
                              item.id === cw.id ? { ...item, engine, model } : item,
                            ),
                          )
                        }
                        onChangeEffort={(effortLevel) =>
                          setDraftClaimWorkers((prev) =>
                            prev.map((item) =>
                              item.id === cw.id ? { ...item, effortLevel } : item,
                            ),
                          )
                        }
                      />
                      <button
                        type="button"
                        aria-label="移除执行者"
                        onClick={() =>
                          setDraftClaimWorkers((prev) => prev.filter((item) => item.id !== cw.id))
                        }
                        className="border-0 bg-transparent p-1 text-[var(--ink-muted)] opacity-0 transition-opacity group-hover/row:opacity-100 hover:text-[var(--status-danger)] cursor-pointer"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            {/* BLIND EDITOR */}
            {card.mode === "blind" ? (
              <div className="flex flex-col">
                <div
                  className="flex flex-col gap-2 px-4 py-3"
                  style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-[var(--ink-muted)]">盲选统一题目</span>
                    <button
                      type="button"
                      disabled={!sharedBlindPrompt.trim() || Boolean(rewritingKey)}
                      onClick={() =>
                        void handleRewritePrompt(
                          "blind:shared",
                          sharedBlindPrompt,
                          `盲选主题：${draftTitle}`,
                          (rewritten) => {
                            setSharedBlindPrompt(rewritten);
                            setDraftWorkers((prev) =>
                              prev.map((item) => ({ ...item, task: rewritten })),
                            );
                          },
                        )
                      }
                      className="inline-flex h-[24px] items-center gap-1 rounded-full px-2.5 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer disabled:opacity-45"
                      style={{
                        background: "transparent",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      {rewritingKey === "blind:shared" ? (
                        <Loader2 size={11} className="animate-spin" />
                      ) : (
                        <Sparkles size={11} />
                      )}
                      <span>AI 重写提示词</span>
                    </button>
                  </div>
                  <textarea
                    rows={3}
                    value={sharedBlindPrompt}
                    onChange={(e) => {
                      const next = e.target.value;
                      setSharedBlindPrompt(next);
                      setDraftWorkers((prev) => prev.map((item) => ({ ...item, task: next })));
                    }}
                    placeholder="输入所有参赛模型共同作答的完整提示词…"
                    className="w-full resize-y rounded-[8px] p-2.5 text-[12px] leading-[1.55] text-[var(--ink-primary)] outline-none"
                    style={{
                      background: "var(--bg-canvas)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  />
                </div>

                <div className="flex items-center justify-between px-4 pt-2.5 pb-1.5">
                  <span className="text-[11px] text-[var(--ink-muted)]">
                    参赛模型 ({draftWorkers.length})
                  </span>
                </div>

                <div className="flex flex-col divide-y" style={{ borderColor: "var(--edge-hairline)" }}>
                  {draftWorkers.map((w) => {
                    const key = `blind:${w.id}`;
                    const isOpen = expandedEditorKey === key;
                    return (
                      <div
                        key={w.id}
                        className="group/row flex flex-col gap-1.5 px-4 py-2 transition-colors hover:bg-[var(--bg-hover)]/45"
                        style={{ borderColor: "var(--edge-hairline)" }}
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            value={w.role}
                            onChange={(e) =>
                              setDraftWorkers((prev) =>
                                prev.map((item) =>
                                  item.id === w.id ? { ...item, role: e.target.value } : item,
                                ),
                              )
                            }
                            placeholder="方案名"
                            className="min-w-[72px] flex-1 border-0 bg-transparent text-[12.5px] font-medium text-[var(--ink-primary)] outline-none"
                          />
                          <CompactModelEffortPill
                            engine={w.engine}
                            model={w.model}
                            effort={w.effortLevel}
                            selectableModels={selectableModels}
                            onChangeModel={(engine, model) =>
                              setDraftWorkers((prev) =>
                                prev.map((item) =>
                                  item.id === w.id ? { ...item, engine, model } : item,
                                ),
                              )
                            }
                            onChangeEffort={(effortLevel) =>
                              setDraftWorkers((prev) =>
                                prev.map((item) =>
                                  item.id === w.id ? { ...item, effortLevel } : item,
                                ),
                              )
                            }
                          />
                          <button
                            type="button"
                            onClick={() => setExpandedEditorKey(isOpen ? null : key)}
                            className="border-0 bg-transparent px-1 py-0.5 text-[11px] text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)] cursor-pointer"
                          >
                            {isOpen ? "收起" : "独立提示词"}
                          </button>
                          <button
                            type="button"
                            aria-label="移除参赛模型"
                            onClick={() =>
                              setDraftWorkers((prev) => prev.filter((item) => item.id !== w.id))
                            }
                            className="border-0 bg-transparent p-1 text-[var(--ink-muted)] opacity-0 transition-opacity group-hover/row:opacity-100 hover:text-[var(--status-danger)] cursor-pointer"
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>

                        {isOpen ? (
                          <div className="flex flex-col gap-1.5 pt-1">
                            <textarea
                              rows={2}
                              value={w.task}
                              onChange={(e) =>
                                setDraftWorkers((prev) =>
                                  prev.map((item) =>
                                    item.id === w.id ? { ...item, task: e.target.value } : item,
                                  ),
                                )
                              }
                              className="w-full resize-y rounded-[8px] p-2 text-[11.5px] leading-[1.55] text-[var(--ink-primary)] outline-none"
                              style={{
                                background: "var(--bg-canvas)",
                                border: "0.5px solid var(--edge-hairline)",
                              }}
                            />
                            <div className="flex justify-end">
                              <button
                                type="button"
                                disabled={!w.task.trim() || Boolean(rewritingKey)}
                                onClick={() =>
                                  void handleRewritePrompt(
                                    key,
                                    w.task,
                                    `盲选参赛者：${w.role} (${w.model})`,
                                    (rewritten) =>
                                      setDraftWorkers((prev) =>
                                        prev.map((item) =>
                                          item.id === w.id ? { ...item, task: rewritten } : item,
                                        ),
                                      ),
                                  )
                                }
                                className="inline-flex h-[24px] items-center gap-1 rounded-full px-2.5 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer disabled:opacity-45"
                                style={{
                                  background: "transparent",
                                  border: "0.5px solid var(--edge-hairline)",
                                }}
                              >
                                {rewritingKey === key ? (
                                  <Loader2 size={11} className="animate-spin" />
                                ) : (
                                  <Sparkles size={11} />
                                )}
                                <span>AI 重写提示词</span>
                              </button>
                            </div>
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {editorError ? (
              <div className="px-4 py-2 text-[11.5px] text-[var(--status-danger)]">
                {editorError}
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Clean Footer */}
        <div
          className="flex items-center justify-end gap-2 px-4 py-2.5"
          style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
        >
          <button
            type="button"
            disabled={Boolean(submitting)}
            onClick={() => void handleCancel()}
            className="tp-press inline-flex h-[28px] items-center rounded-full border-0 bg-transparent px-3 text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer disabled:opacity-45"
          >
            {submitting === "cancel" ? "取消中…" : "取消"}
          </button>
          <button
            type="button"
            disabled={Boolean(submitting)}
            onClick={() => void handleApprove()}
            className="tp-press inline-flex h-[28px] items-center gap-1.5 rounded-full border-0 px-3.5 text-[12px] font-medium cursor-pointer disabled:opacity-45"
            style={{
              background: "var(--ink-primary)",
              color: "var(--bg-canvas)",
            }}
          >
            {submitting === "approve" ? (
              <Loader2 size={12} className="animate-spin" />
            ) : (
              <Check size={12} strokeWidth={2.2} />
            )}
            <span>{submitting === "approve" ? "启动中…" : "批准执行"}</span>
          </button>
        </div>
      </div>
    );
  }

  /* ======================================================================== */
  /* EXECUTION & COMPLETED MODE                                               */
  /* ======================================================================== */
  const terminalStepCount =
    progress.total > 0
      ? progress.total
      : card.mode === "solo"
        ? (card.steps?.length ?? 0)
        : card.mode === "self_claim"
          ? (card.claimPool?.tasks?.length ?? 0)
          : (card.workers?.length ?? 0);
  const terminalSummaryLabel = [
    isStaleZombie ? "已超时收口" : isFailedPhase ? "已超时" : isInterrupted ? "已中断" : "已完成",
    terminalStepCount > 0 ? `${terminalStepCount} 步` : null,
    card.reviewGate?.status === "passed" ? "验收通过" : null,
    card.approvalGate?.status === "approved" ? "已批准交付" : null,
    `耗时 ${formatElapsed(elapsedMs)}`,
  ]
    .filter(Boolean)
    .join(" · ");

  const toggleStageExpanded = (stageKey: string, defaultOpen: boolean) => {
    setExpandedStageOverrides((prev) => ({
      ...prev,
      [stageKey]: !(prev[stageKey] ?? defaultOpen),
    }));
  };

  const renderNativeSubtaskRow = (st: SoloStepDraft, compact: boolean) => {
    const parsed = parseWaveStepTitle(st.title);
    const stepElapsed =
      st.startedAt != null ? Math.max(0, (st.completedAt ?? nowMs) - st.startedAt) : null;
    const tools = st.toolCalls ?? [];
    const toolsOpen = Boolean(expandedToolStepIds[st.id]);
    const p = st.prompt || "";
    const rawAssignee = (st.assigneeName ?? "").trim();
    const matchedStepBot =
      st.assigneeKind === "temp_worker" || st.assigneeKind === "human"
        ? undefined
        : resolveCardBot(st.assigneeBotId, rawAssignee);
    const displayAssignee =
      rawAssignee.replace(/^@/, "") ||
      matchedStepBot?.name ||
      (st.assigneeKind === "temp_worker" ? "临时工" : "");
    const stepModelLabel = st.model?.trim() ? formatModelLabel(st.model.trim()) : null;
    const stepDescription = (st.description ?? "").trim();
    const statusBadge = /已接单/.test(p) ? (
      <span
        className="shrink-0 rounded-full px-1.5 py-[0.5px] text-[10px] font-medium text-[var(--ink-primary)]"
        style={{
          background: "var(--bg-subtle)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        已接单（执行中）
      </span>
    ) : /已派单|等待对方接单/.test(p) ? (
      <span
        className="shrink-0 rounded-full px-1.5 py-[0.5px] text-[10px] text-[var(--ink-tertiary)]"
        style={{
          background: "var(--bg-subtle)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        已派单
      </span>
    ) : /^已完成\s*·\s*@/.test(p) ? (
      <span
        className="shrink-0 rounded-full px-1.5 py-[0.5px] text-[10px]"
        style={{
          background: "var(--bg-subtle)",
          border: "0.5px solid var(--edge-hairline)",
          color: "var(--status-online)",
        }}
      >
        已完成
      </span>
    ) : null;

    return (
      <div
        key={st.id}
        className={cn(
          "flex flex-col gap-1",
          compact ? "px-3 py-1.5" : "px-3.5 py-2",
        )}
        style={{ borderColor: "var(--edge-hairline)" }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <StatusGlyph
              status={isTerminalPhase && st.status === "running" ? "blocked" : st.status}
            />
            <span
              className={cn(
                "truncate",
                compact ? "text-[12px]" : "text-[12.5px]",
                !isTerminalPhase && st.status === "running"
                  ? "font-medium text-[var(--ink-primary)]"
                  : st.status === "done"
                    ? "text-[var(--ink-secondary)]"
                    : "text-[var(--ink-tertiary)]",
              )}
            >
              {parsed.cleanTitle}
            </span>
            {matchedStepBot ? (
              <span
                className="inline-flex shrink-0 items-center gap-1 rounded-full py-[0.5px] pr-1.5 pl-0.5 text-[10.5px] font-medium text-[var(--ink-secondary)]"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <BotAvatar bot={matchedStepBot} size={13} staticOnly />
                <span className="max-w-[96px] truncate">{displayAssignee}</span>
              </span>
            ) : displayAssignee ? (
              <span
                className="inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-[0.5px] text-[10.5px] text-[var(--ink-secondary)]"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <span className="max-w-[96px] truncate">{displayAssignee}</span>
              </span>
            ) : null}
            {statusBadge}
          </div>
          <div className="flex shrink-0 items-center gap-2 text-[11px] text-[var(--ink-muted)]">
            {stepModelLabel ? (
              <span className="max-w-[100px] truncate text-[10.5px] text-[var(--ink-tertiary)]">
                {stepModelLabel}
              </span>
            ) : null}
            {tools.length > 0 ? (
              <button
                type="button"
                onClick={() =>
                  setExpandedToolStepIds((prev) => ({
                    ...prev,
                    [st.id]: !prev[st.id],
                  }))
                }
                className="inline-flex items-center gap-0.5 border-0 bg-transparent px-1 py-0.5 text-[10.5px] text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)] cursor-pointer"
              >
                <Wrench size={10} />
                <span className="tp-tabular">{tools.length}</span>
                {toolsOpen ? <ChevronDown size={10} /> : <ChevronRight size={10} />}
              </button>
            ) : null}
            {stepElapsed !== null ? (
              <span className="tp-tabular">{formatElapsed(stepElapsed)}</span>
            ) : null}
          </div>
        </div>

        {stepDescription && stepDescription !== parsed.cleanTitle ? (
          <div
            title={stepDescription}
            className="truncate pl-5 text-[11px] leading-[1.4] text-[var(--ink-tertiary)]"
          >
            {stepDescription}
          </div>
        ) : null}

        {toolsOpen && tools.length > 0 ? (
          <div
            className="ml-5 flex flex-col gap-1 rounded-[8px] px-2.5 py-1.5 text-[11px]"
            style={{
              background: "var(--bg-subtle)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            {tools.map((tc) => (
              <div key={tc.id} className="flex items-center gap-1.5">
                <StatusGlyph status={tc.status} />
                <span className="font-mono-code font-medium text-[var(--ink-primary)]">
                  {tc.name}
                </span>
                {tc.summary ? (
                  <span className="min-w-0 flex-1 truncate text-[var(--ink-tertiary)]">
                    {stripMarkdownFileLinks(tc.summary)}
                  </span>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}
      </div>
    );
  };

  const parallelWorkersList = card.workers ?? [];
  const parallelStageStatus = aggregateStageStatus(
    parallelWorkersList.map((w) => {
      if (
        (card.phase === "cancelled" || isInterrupted || isStaleZombie || isFailedPhase) &&
        (w.status === "running" || w.status === "pending")
      ) {
        return w.status === "running" ? "failed" : "idle";
      }
      if (card.phase === "completed" && w.status === "running") return "failed";
      return w.status;
    }),
    isTerminalPhase,
  );
  const claimTasksAll = card.claimPool?.tasks ?? [];
  const claimStageStatus = aggregateStageStatus(
    claimTasksAll.map((t) => t.status),
    isTerminalPhase,
  );

  return (
    <div className="flex w-full max-w-[560px] flex-col gap-2">
      <div
        className={cn(
          "flex w-full flex-col overflow-hidden",
          isMultiStageWorkflow ? "rounded-[12px]" : "rounded-[10px]",
        )}
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        {/* Slim Single-Line Top Bar: Collapsed Terminal Summary OR Active Title + Progress/Elapsed + Stop */}
        <div
          className={cn(
            "flex w-full items-center justify-between gap-2 transition-colors hover:bg-[var(--bg-hover)]/40",
            isMultiStageWorkflow ? "px-3.5 py-2" : "px-3 py-1.5",
          )}
        >
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            aria-expanded={expanded}
            className="flex min-w-0 flex-1 items-center gap-2 border-0 bg-transparent p-0 text-left cursor-pointer"
          >
            <StatusDot
              tone={
                isWorkflowGateWaiting
                  ? "warning"
                  : isStaleZombie || isInterrupted
                    ? "muted"
                    : isFailedPhase
                      ? "danger"
                      : card.phase === "completed"
                        ? "done"
                        : "active"
              }
              pulse={isActiveExecution || isWorkflowGateWaiting}
            />
            {isTerminalPhase && !expanded ? (
              <span className="min-w-0 truncate text-[12px] text-[var(--ink-secondary)]">
                {terminalSummaryLabel}
              </span>
            ) : (
              <span
                className={cn(
                  "min-w-0 truncate font-medium text-[var(--ink-primary)]",
                  isMultiStageWorkflow ? "text-[13px]" : "text-[12.5px]",
                )}
              >
                {card.title || modeLabel}
              </span>
            )}
          </button>

          <div className="flex shrink-0 items-center gap-2 text-[11px] text-[var(--ink-muted)]">
            {isWorkflowGateWaiting ? (
              <span
                className="inline-flex shrink-0 items-center rounded-full px-2 py-[1px] text-[10.5px] font-medium"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                  color: "var(--status-warning)",
                }}
              >
                待你审批
              </span>
            ) : null}
            {isStaleZombie && expanded ? (
              <span
                className="inline-flex items-center rounded-full px-2 py-[1px] text-[10.5px] text-[var(--ink-tertiary)]"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                已超时收口
              </span>
            ) : null}
            {isActiveExecution && !card.activityHeartbeat?.trim() && silentSec >= 2 ? (
              <span
                title={
                  hasRunningTool
                    ? "当前工具仍在执行中，如需中断可点击右侧「停止」"
                    : "模型正在深入思考与推理中，如需中断可点击右侧「停止」"
                }
                className="tp-tabular inline-flex shrink-0 items-center rounded-full px-2 py-[1px] text-[10.5px] text-[var(--ink-secondary)]"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                {hasRunningTool
                  ? `执行中 · ${formatSilentDuration(silentSec)}`
                  : silentSec >= 25
                    ? `深度思考中 · ${formatSilentDuration(silentSec)}`
                    : `思考中 · ${formatSilentDuration(silentSec)}`}
              </span>
            ) : null}
            {!(isTerminalPhase && !expanded) ? (
              <span className="tp-tabular text-[var(--ink-tertiary)]">
                {progress.label ? `${progress.label} · ${formatElapsed(elapsedMs)}` : formatElapsed(elapsedMs)}
              </span>
            ) : null}
            {isActiveExecution ? (
              <button
                type="button"
                disabled={stoppingTask}
                onClick={(e) => {
                  e.stopPropagation();
                  void handleStopTask();
                }}
                title="停止此任务"
                className="tp-press inline-flex h-[22px] shrink-0 items-center gap-1 rounded-full px-2 text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50"
                style={{
                  background: "transparent",
                  border: "0.5px solid var(--edge-hairline)",
                  color: "var(--ink-secondary)",
                }}
              >
                <Square size={7.5} fill="currentColor" className="shrink-0" />
                <span>{stoppingTask ? "停止中" : "停止"}</span>
              </button>
            ) : null}
            <button
              type="button"
              aria-label={expanded ? "收起详情" : "展开详情"}
              onClick={() => setExpanded((v) => !v)}
              className="tp-icon-btn"
              style={{ width: 20, height: 20 }}
            >
              {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            </button>
          </div>
        </div>

        {/* Compact 1.5px Hairline Progress Bar */}
        {isActiveExecution ? (
          <div
            className="h-[1.5px] w-full overflow-hidden"
            style={{ background: "var(--edge-hairline)" }}
          >
            <div
              className="h-full transition-[width] duration-300 ease-out"
              style={{
                width: `${progress.pct}%`,
                background: "var(--ink-primary)",
              }}
            />
          </div>
        ) : null}

        {/* Live Activity Heartbeat Strip */}
        {isActiveExecution && card.activityHeartbeat?.trim() ? (
          <div
            className="flex items-center justify-between gap-2 px-3.5 py-1.5 text-[11.5px] text-[var(--ink-secondary)]"
            style={{
              background: "var(--bg-subtle)",
              borderBottom: expanded ? "0.5px solid var(--edge-hairline)" : undefined,
            }}
          >
            <div className="flex min-w-0 items-center gap-1.5">
              <Loader2 size={11} className="shrink-0 animate-spin text-[var(--ink-tertiary)]" />
              <span className="truncate">{card.activityHeartbeat.trim()}</span>
            </div>
            <span className="tp-tabular shrink-0 text-[10.5px] text-[var(--ink-muted)]">
              {silentSec >= 2 ? formatSilentDuration(silentSec) : formatElapsed(elapsedMs)}
            </span>
          </div>
        ) : null}

        {/* Mid-Flight Add Subtask Inline Form */}
        {isActiveExecution && addTaskOpen ? (
          <div
            className="flex flex-col gap-2 px-3.5 py-2.5"
            style={{
              background: "var(--bg-elevated)",
              borderTop: "0.5px solid var(--edge-hairline)",
              borderBottom: "0.5px solid var(--edge-hairline)",
            }}
          >
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                autoFocus
                value={newTaskTitle}
                disabled={addingTask}
                onChange={(e) => {
                  setAddTaskError(null);
                  setNewTaskTitle(e.target.value);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void handleAddSubtask();
                  } else if (e.key === "Escape") {
                    setAddTaskOpen(false);
                  }
                }}
                placeholder="输入要追加的子任务标题…"
                className="h-7.5 min-w-0 flex-1 rounded-[8px] px-2.5 text-[12px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] outline-none focus:ring-1 focus:ring-[var(--ink-primary)]/25"
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              />
              {snapshot.bots.length > 0 ? (
                <select
                  aria-label="指定执行成员"
                  value={newTaskBotId}
                  disabled={addingTask}
                  onChange={(e) => setNewTaskBotId(e.target.value)}
                  className="h-7.5 max-w-[132px] rounded-[8px] px-2 text-[11.5px] text-[var(--ink-secondary)] outline-none cursor-pointer"
                  style={{
                    background: "var(--bg-elevated)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <option value="">自动分配成员</option>
                  {snapshot.bots.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              ) : null}
            </div>
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                value={newTaskDesc}
                disabled={addingTask}
                onChange={(e) => setNewTaskDesc(e.target.value)}
                placeholder="补充执行要求或上下文（可选）…"
                className="h-7 min-w-0 flex-1 rounded-[8px] px-2.5 text-[11.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] outline-none focus:ring-1 focus:ring-[var(--ink-primary)]/25"
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              />
              <button
                type="button"
                disabled={addingTask}
                onClick={() => setAddTaskOpen(false)}
                className="tp-press h-7 rounded-[7px] border-0 bg-transparent px-2 text-[11.5px] text-[var(--ink-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                disabled={addingTask || !newTaskTitle.trim()}
                onClick={() => void handleAddSubtask()}
                className="tp-press inline-flex h-7 items-center gap-1 rounded-[7px] border-0 bg-[var(--ink-primary)] px-2.5 text-[11.5px] font-medium text-[var(--bg-canvas)] hover:opacity-90 cursor-pointer disabled:opacity-45"
              >
                {addingTask ? <Loader2 size={11} className="animate-spin" /> : <Plus size={11} />}
                <span>{addingTask ? "追加中" : "加入队列"}</span>
              </button>
            </div>
            {addTaskError ? (
              <div className="text-[11px] text-red-500">{addTaskError}</div>
            ) : null}
          </div>
        ) : null}

        {/* Expanded Body */}
        {expanded ? (
          <div
            className="flex flex-col"
            style={{ borderTop: isActiveExecution ? undefined : "0.5px solid var(--edge-hairline)" }}
          >
            {/* 1. COMPACT NATIVE SUBTASKS LIST (simple non-parallel solo execution without multi-stage workflow phases) */}
            {!isMultiStageWorkflow && card.mode === "solo" ? (
              <div className="flex flex-col divide-y" style={{ borderColor: "var(--edge-hairline)" }}>
                {(card.steps ?? []).length === 0 ? (
                  <div className="px-3 py-2 text-[12px] text-[var(--ink-muted)]">正在执行中…</div>
                ) : (
                  (card.steps ?? []).map((st) => renderNativeSubtaskRow(st, true))
                )}
              </div>
            ) : null}

            {/* 2. MULTI-STAGE SOLO WORKFLOW (clickable stage rows expanding underlying native subtasks) */}
            {isMultiStageWorkflow && card.mode === "solo" ? (
              <div className="flex flex-col divide-y" style={{ borderColor: "var(--edge-hairline)" }}>
                {card.specEnabled &&
                !soloWorkflowStages.some((g) => /设计|规划|方案|design|plan/i.test(g.label)) ? (
                  (() => {
                    const specKey = "stage:spec";
                    const specOpen = expandedStageOverrides[specKey] ?? false;
                    return (
                      <div className="flex flex-col" style={{ borderColor: "var(--edge-hairline)" }}>
                        <button
                          type="button"
                          onClick={() => toggleStageExpanded(specKey, false)}
                          aria-expanded={specOpen}
                          className="flex w-full items-center justify-between gap-2 border-0 bg-transparent px-3.5 py-2 text-left transition-colors hover:bg-[var(--bg-hover)]/35 cursor-pointer"
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-2">
                            <StatusGlyph status="done" />
                            <span className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                              方案设计
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-2 text-[11px] text-[var(--ink-muted)]">
                            <span className="text-[var(--ink-tertiary)]">已完成</span>
                            {specOpen ? <ChevronDown size={11.5} /> : <ChevronRight size={11.5} />}
                          </div>
                        </button>
                        {specOpen ? (
                          <div
                            className="mx-3.5 mb-2 ml-6 pl-2.5 text-[11.5px] leading-[1.5] text-[var(--ink-secondary)]"
                            style={{ borderLeft: "1.5px solid var(--edge-hairline)" }}
                          >
                            已确认规格与执行计划：{card.title || modeLabel}
                          </div>
                        ) : null}
                      </div>
                    );
                  })()
                ) : null}

                {soloWorkflowStages.length === 0 ? (
                  <div className="px-3.5 py-2.5 text-[12px] text-[var(--ink-muted)]">暂无阶段记录</div>
                ) : (
                  soloWorkflowStages.map((stage) => {
                    const stageStatus = aggregateStageStatus(
                      stage.steps.map((s) => s.status),
                      isTerminalPhase,
                    );
                    const doneCount = stage.steps.filter((s) => s.status === "done").length;
                    const defaultOpen =
                      stageStatus === "running" ||
                      stageStatus === "failed" ||
                      soloWorkflowStages.length === 1;
                    const stageOpen = expandedStageOverrides[stage.key] ?? defaultOpen;
                    const stageStart = stage.steps.reduce<number | null>(
                      (acc, s) =>
                        s.startedAt != null ? (acc == null ? s.startedAt : Math.min(acc, s.startedAt)) : acc,
                      null,
                    );
                    const stageEnd = stage.steps.every((s) => s.completedAt != null)
                      ? stage.steps.reduce((acc, s) => Math.max(acc, s.completedAt ?? 0), 0)
                      : isTerminalPhase
                        ? card.updatedAt || nowMs
                        : nowMs;
                    const stageElapsed = stageStart != null ? Math.max(0, stageEnd - stageStart) : null;

                    return (
                      <div key={stage.key} className="flex flex-col" style={{ borderColor: "var(--edge-hairline)" }}>
                        <button
                          type="button"
                          onClick={() => toggleStageExpanded(stage.key, defaultOpen)}
                          aria-expanded={stageOpen}
                          className="flex w-full items-center justify-between gap-2 border-0 bg-transparent px-3.5 py-2 text-left transition-colors hover:bg-[var(--bg-hover)]/35 cursor-pointer"
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-2">
                            <StatusGlyph status={stageStatus} />
                            <span className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                              {stage.label}
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-2 text-[11px] text-[var(--ink-muted)]">
                            <span className="tp-tabular text-[var(--ink-tertiary)]">
                              {doneCount}/{stage.steps.length} 项
                            </span>
                            {stageElapsed !== null ? (
                              <span className="tp-tabular">{formatElapsed(stageElapsed)}</span>
                            ) : null}
                            {stageOpen ? <ChevronDown size={11.5} /> : <ChevronRight size={11.5} />}
                          </div>
                        </button>

                        {stageOpen ? (
                          <div
                            className="mb-1.5 ml-6 mr-2 flex flex-col divide-y pl-1"
                            style={{
                              borderLeft: "1.5px solid var(--edge-hairline)",
                              borderColor: "var(--edge-hairline)",
                            }}
                          >
                            {stage.steps.map((st) => renderNativeSubtaskRow(st, true))}
                          </div>
                        ) : null}
                      </div>
                    );
                  })
                )}
              </div>
            ) : null}

            {/* 3. MULTI-STAGE PARALLEL & BLIND WORKFLOW (expandable workflow stage rows -> native worker subtasks) */}
            {card.mode === "parallel" || card.mode === "blind" ? (
              <div className="flex flex-col divide-y" style={{ borderColor: "var(--edge-hairline)" }}>
                {card.specEnabled ? (
                  (() => {
                    const specKey = "parallel:spec";
                    const specOpen = expandedStageOverrides[specKey] ?? false;
                    return (
                      <div className="flex flex-col" style={{ borderColor: "var(--edge-hairline)" }}>
                        <button
                          type="button"
                          onClick={() => toggleStageExpanded(specKey, false)}
                          aria-expanded={specOpen}
                          className="flex w-full items-center justify-between gap-2 border-0 bg-transparent px-3.5 py-2 text-left transition-colors hover:bg-[var(--bg-hover)]/35 cursor-pointer"
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-2">
                            <StatusGlyph status="done" />
                            <span className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                              方案设计
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-2 text-[11px] text-[var(--ink-muted)]">
                            <span className="text-[var(--ink-tertiary)]">已完成</span>
                            {specOpen ? <ChevronDown size={11.5} /> : <ChevronRight size={11.5} />}
                          </div>
                        </button>
                        {specOpen ? (
                          <div
                            className="mx-3.5 mb-2 ml-6 pl-2.5 text-[11.5px] leading-[1.5] text-[var(--ink-secondary)]"
                            style={{ borderLeft: "1.5px solid var(--edge-hairline)" }}
                          >
                            已拆分 {parallelWorkersList.length} 个{card.mode === "blind" ? "盲选对比方案" : "并行执行子任务"}：{card.title || modeLabel}
                          </div>
                        ) : null}
                      </div>
                    );
                  })()
                ) : null}

                {/* Primary Parallel / Blind Execution Stage */}
                {(() => {
                  const execKey = "parallel:exec";
                  const execDefaultOpen = true;
                  const execOpen = expandedStageOverrides[execKey] ?? execDefaultOpen;
                  const doneWorkers = parallelWorkersList.filter((w) => w.status === "done").length;
                  return (
                    <div className="flex flex-col" style={{ borderColor: "var(--edge-hairline)" }}>
                      <button
                        type="button"
                        onClick={() => toggleStageExpanded(execKey, execDefaultOpen)}
                        aria-expanded={execOpen}
                        className="flex w-full items-center justify-between gap-2 border-0 bg-transparent px-3.5 py-2 text-left transition-colors hover:bg-[var(--bg-hover)]/35 cursor-pointer"
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          <StatusGlyph status={parallelStageStatus} />
                          <span className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                            {card.mode === "blind" ? "盲选并发执行" : "并行执行"}
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-2 text-[11px] text-[var(--ink-muted)]">
                          <span className="tp-tabular text-[var(--ink-tertiary)]">
                            {doneWorkers}/{parallelWorkersList.length} 项
                          </span>
                          {execOpen ? <ChevronDown size={11.5} /> : <ChevronRight size={11.5} />}
                        </div>
                      </button>

                      {execOpen ? (
                        <div
                          className="mb-1.5 ml-6 mr-2 flex flex-col divide-y pl-1"
                          style={{
                            borderLeft: "1.5px solid var(--edge-hairline)",
                            borderColor: "var(--edge-hairline)",
                          }}
                        >
                          {parallelWorkersList.map((w) => {
                            const isOpen = Boolean(expandedOutputIds[w.id]);
                            const effectiveStatus =
                              (card.phase === "cancelled" || isInterrupted || isStaleZombie || isFailedPhase) &&
                              (w.status === "running" || w.status === "pending")
                                ? w.status === "running"
                                  ? "failed"
                                  : "idle"
                                : card.phase === "completed" && w.status === "running"
                                  ? "failed"
                                  : w.status;
                            const wEndMs =
                              w.completedAt ??
                              (effectiveStatus === "done" || effectiveStatus === "failed"
                                ? card.updatedAt
                                : nowMs);
                            const wElapsed =
                              w.startedAt != null ? Math.max(0, wEndMs - w.startedAt) : null;
                            const cleanSummary = stripMarkdownFileLinks(w.summary);
                            const cleanOutput = stripMarkdownFileLinks(w.output);
                            const workerTools = w.toolCalls ?? [];
                            const expandableText = cleanOutput || cleanSummary;
                            const hasExpandable = Boolean(
                              expandableText || workerTools.length > 0 || w.task?.trim(),
                            );
                            const branchTitle = w.role?.trim() || formatModelLabel(w.model);
                            const modelLabel = formatModelLabel(w.model);
                            const showSeparateModel =
                              w.role?.trim() &&
                              w.role.trim().toLowerCase() !== modelLabel.toLowerCase();

                            return (
                              <div
                                key={w.id}
                                className="flex flex-col gap-1 px-2.5 py-1.5 transition-colors hover:bg-[var(--bg-hover)]/35"
                                style={{ borderColor: "var(--edge-hairline)" }}
                              >
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (!hasExpandable) return;
                                    setExpandedOutputIds((prev) => ({
                                      ...prev,
                                      [w.id]: !prev[w.id],
                                    }));
                                  }}
                                  aria-expanded={isOpen}
                                  className={cn(
                                    "flex w-full items-center justify-between gap-2 border-0 bg-transparent p-0 text-left",
                                    hasExpandable ? "cursor-pointer" : "cursor-default",
                                  )}
                                >
                                  <div className="flex min-w-0 flex-1 items-center gap-2">
                                    <StatusGlyph status={effectiveStatus} />
                                    {(() => {
                                      const matchedWorkerBot = resolveCardBot(null, w.role);
                                      return matchedWorkerBot ? (
                                        <BotAvatar bot={matchedWorkerBot} size={13.5} staticOnly />
                                      ) : null;
                                    })()}
                                    <span className="min-w-0 truncate text-[12px] font-medium text-[var(--ink-primary)]">
                                      {branchTitle}
                                    </span>
                                    {showSeparateModel ? (
                                      <span className="shrink-0 text-[11px] text-[var(--ink-tertiary)]">
                                        {modelLabel}
                                      </span>
                                    ) : null}
                                  </div>

                                  <div className="flex shrink-0 items-center gap-2 text-[11px] text-[var(--ink-muted)]">
                                    {workerTools.length > 0 ? (
                                      <span className="tp-tabular text-[var(--ink-tertiary)]">
                                        {workerTools.filter((t) => t.status === "done").length}/
                                        {workerTools.length} 步
                                      </span>
                                    ) : null}
                                    {wElapsed !== null ? (
                                      <span className="tp-tabular">{formatElapsed(wElapsed)}</span>
                                    ) : null}
                                    {hasExpandable ? (
                                      isOpen ? (
                                        <ChevronDown size={11} />
                                      ) : (
                                        <ChevronRight size={11} />
                                      )
                                    ) : null}
                                  </div>
                                </button>

                                {isOpen && hasExpandable ? (
                                  <div
                                    className="mt-1 ml-5 flex flex-col gap-1.5 pl-2.5 text-[11.5px] leading-[1.55] text-[var(--ink-secondary)]"
                                    style={{ borderLeft: "1.5px solid var(--edge-hairline)" }}
                                  >
                                    {workerTools.length > 0 ? (
                                      <div className="flex flex-col gap-1">
                                        {workerTools.map((tc) => (
                                          <div
                                            key={tc.id}
                                            className="flex items-center gap-1.5 text-[11px]"
                                          >
                                            <StatusGlyph status={tc.status} />
                                            <span className="font-mono-code font-medium text-[var(--ink-primary)]">
                                              {tc.name}
                                            </span>
                                            {tc.summary ? (
                                              <span className="min-w-0 flex-1 truncate text-[var(--ink-tertiary)]">
                                                {stripMarkdownFileLinks(tc.summary)}
                                              </span>
                                            ) : null}
                                          </div>
                                        ))}
                                      </div>
                                    ) : null}
                                    {expandableText ? (
                                      <div className="max-h-[200px] overflow-y-auto whitespace-pre-wrap">
                                        {expandableText}
                                      </div>
                                    ) : w.task?.trim() ? (
                                      <div className="text-[var(--ink-tertiary)]">
                                        {w.task.trim()}
                                      </div>
                                    ) : null}
                                  </div>
                                ) : null}
                              </div>
                            );
                          })}
                        </div>
                      ) : null}
                    </div>
                  );
                })()}

                {/* Review / Summary Stage when summarizing, completed, or blindResult exists */}
                {card.phase === "summarizing" ||
                card.phase === "completed" ||
                Boolean(card.blindResult) ? (
                  (() => {
                    const reviewKey = "parallel:review";
                    const reviewDefaultOpen = card.phase === "summarizing";
                    const reviewOpen = expandedStageOverrides[reviewKey] ?? reviewDefaultOpen;
                    const reviewStatus =
                      card.phase === "completed"
                        ? "done"
                        : card.phase === "summarizing"
                          ? "running"
                          : "pending";
                    const reviewLabel = card.mode === "blind" ? "盲选评审" : "汇总验收";
                    return (
                      <div className="flex flex-col" style={{ borderColor: "var(--edge-hairline)" }}>
                        <button
                          type="button"
                          onClick={() => toggleStageExpanded(reviewKey, reviewDefaultOpen)}
                          aria-expanded={reviewOpen}
                          className="flex w-full items-center justify-between gap-2 border-0 bg-transparent px-3.5 py-2 text-left transition-colors hover:bg-[var(--bg-hover)]/35 cursor-pointer"
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-2">
                            <StatusGlyph status={reviewStatus} />
                            <span className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                              {reviewLabel}
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-2 text-[11px] text-[var(--ink-muted)]">
                            <span className="text-[var(--ink-tertiary)]">
                              {reviewStatus === "done"
                                ? "已完成"
                                : reviewStatus === "running"
                                  ? "进行中"
                                  : "待开始"}
                            </span>
                            {reviewOpen ? <ChevronDown size={11.5} /> : <ChevronRight size={11.5} />}
                          </div>
                        </button>
                        {reviewOpen ? (
                          <div
                            className="mx-3.5 mb-2 ml-6 pl-2.5 text-[11.5px] leading-[1.5] text-[var(--ink-secondary)]"
                            style={{ borderLeft: "1.5px solid var(--edge-hairline)" }}
                          >
                            {card.blindResult?.summary
                              ? stripMarkdownFileLinks(card.blindResult.summary)
                              : reviewStatus === "running"
                                ? "正在整合各子任务产出并生成最终结论…"
                                : "已完成各子任务产出汇总。"}
                          </div>
                        ) : null}
                      </div>
                    );
                  })()
                ) : null}
              </div>
            ) : null}

            {/* 4. MULTI-STAGE SELF_CLAIM WORKFLOW (expandable stage rows -> worker pool & claim subtasks) */}
            {card.mode === "self_claim" ? (
              <div className="flex flex-col divide-y" style={{ borderColor: "var(--edge-hairline)" }}>
                {card.specEnabled ? (
                  (() => {
                    const specKey = "claim:spec";
                    const specOpen = expandedStageOverrides[specKey] ?? false;
                    return (
                      <div className="flex flex-col" style={{ borderColor: "var(--edge-hairline)" }}>
                        <button
                          type="button"
                          onClick={() => toggleStageExpanded(specKey, false)}
                          aria-expanded={specOpen}
                          className="flex w-full items-center justify-between gap-2 border-0 bg-transparent px-3.5 py-2 text-left transition-colors hover:bg-[var(--bg-hover)]/35 cursor-pointer"
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-2">
                            <StatusGlyph status="done" />
                            <span className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                              方案设计
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-2 text-[11px] text-[var(--ink-muted)]">
                            <span className="text-[var(--ink-tertiary)]">已完成</span>
                            {specOpen ? <ChevronDown size={11.5} /> : <ChevronRight size={11.5} />}
                          </div>
                        </button>
                        {specOpen ? (
                          <div
                            className="mx-3.5 mb-2 ml-6 pl-2.5 text-[11.5px] leading-[1.5] text-[var(--ink-secondary)]"
                            style={{ borderLeft: "1.5px solid var(--edge-hairline)" }}
                          >
                            已生成 {claimTasksAll.length} 项任务池子任务，分配给{" "}
                            {card.claimPool?.workers.length ?? 0} 位执行成员。
                          </div>
                        ) : null}
                      </div>
                    );
                  })()
                ) : null}

                {(() => {
                  const poolKey = "claim:exec";
                  const poolDefaultOpen = true;
                  const poolOpen = expandedStageOverrides[poolKey] ?? poolDefaultOpen;
                  const doneClaims = claimTasksAll.filter((t) => t.status === "done").length;
                  return (
                    <div className="flex flex-col" style={{ borderColor: "var(--edge-hairline)" }}>
                      <button
                        type="button"
                        onClick={() => toggleStageExpanded(poolKey, poolDefaultOpen)}
                        aria-expanded={poolOpen}
                        className="flex w-full items-center justify-between gap-2 border-0 bg-transparent px-3.5 py-2 text-left transition-colors hover:bg-[var(--bg-hover)]/35 cursor-pointer"
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          <StatusGlyph status={claimStageStatus} />
                          <span className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                            协同认领执行
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-2 text-[11px] text-[var(--ink-muted)]">
                          <span className="tp-tabular text-[var(--ink-tertiary)]">
                            {doneClaims}/{claimTasksAll.length} 项
                          </span>
                          {poolOpen ? <ChevronDown size={11.5} /> : <ChevronRight size={11.5} />}
                        </div>
                      </button>

                      {poolOpen ? (
                        <div
                          className="mb-1.5 ml-6 mr-2 flex flex-col pl-1"
                          style={{ borderLeft: "1.5px solid var(--edge-hairline)" }}
                        >
                          {(card.claimPool?.workers.length ?? 0) > 0 ? (
                            <div
                              className="flex flex-wrap items-center gap-x-3 gap-y-1 px-2.5 py-1.5 text-[11px] text-[var(--ink-tertiary)]"
                              style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
                            >
                              {(card.claimPool?.workers ?? []).map((cw) => {
                                const family = detectModelFamily(cw.model, cw.engine);
                                return (
                                  <span key={cw.id} className="inline-flex items-center gap-1.5">
                                    <StatusGlyph status={cw.status} />
                                    <ModelFamilyIcon family={family} size={10.5} />
                                    <span className="font-medium text-[var(--ink-primary)]">
                                      {formatModelLabel(cw.model)}
                                    </span>
                                    <span className="text-[var(--ink-muted)]">{cw.role}</span>
                                  </span>
                                );
                              })}
                            </div>
                          ) : null}

                          <div className="flex flex-col divide-y" style={{ borderColor: "var(--edge-hairline)" }}>
                            {[
                              ...groupedClaimTasks.claimed,
                              ...groupedClaimTasks.pending,
                              ...groupedClaimTasks.done,
                            ].map((t) => {
                              const isOpen = Boolean(expandedOutputIds[t.id]);
                              const tElapsed =
                                t.startedAt != null
                                  ? Math.max(0, (t.completedAt ?? nowMs) - t.startedAt)
                                  : null;
                              const cleanOut = stripMarkdownFileLinks(t.output || t.summary);
                              return (
                                <div
                                  key={t.id}
                                  className="flex flex-col gap-1 px-2.5 py-1.5 transition-colors hover:bg-[var(--bg-hover)]/40"
                                  style={{ borderColor: "var(--edge-hairline)" }}
                                >
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (!cleanOut) return;
                                      setExpandedOutputIds((prev) => ({
                                        ...prev,
                                        [t.id]: !prev[t.id],
                                      }));
                                    }}
                                    className={cn(
                                      "flex w-full items-center justify-between gap-2 border-0 bg-transparent p-0 text-left",
                                      cleanOut ? "cursor-pointer" : "cursor-default",
                                    )}
                                  >
                                    <div className="flex min-w-0 flex-1 items-center gap-2">
                                      <StatusGlyph status={t.status} />
                                      <span className="truncate text-[12px] text-[var(--ink-primary)]">
                                        {t.title}
                                      </span>
                                    </div>
                                    <div className="flex shrink-0 items-center gap-2 text-[11px] text-[var(--ink-muted)]">
                                      {t.claimedByLabel ? <span>{t.claimedByLabel}</span> : null}
                                      {tElapsed !== null ? (
                                        <span className="tp-tabular">{formatElapsed(tElapsed)}</span>
                                      ) : null}
                                    </div>
                                  </button>

                                  {!isOpen && t.summary ? (
                                    <div className="truncate pl-5 text-[11.5px] text-[var(--ink-tertiary)]">
                                      {stripMarkdownFileLinks(t.summary)}
                                    </div>
                                  ) : null}

                                  {isOpen && cleanOut ? (
                                    <div
                                      className="mt-1 ml-5 max-h-[180px] overflow-y-auto rounded-[8px] px-2.5 py-1.5 text-[11.5px] leading-[1.55] whitespace-pre-wrap text-[var(--ink-secondary)]"
                                      style={{
                                        background: "var(--bg-subtle)",
                                        border: "0.5px solid var(--edge-hairline)",
                                      }}
                                    >
                                      {cleanOut}
                                    </div>
                                  ) : null}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  );
                })()}

                {card.phase === "summarizing" || card.phase === "completed" ? (
                  (() => {
                    const sumKey = "claim:summary";
                    const sumDefaultOpen = card.phase === "summarizing";
                    const sumOpen = expandedStageOverrides[sumKey] ?? sumDefaultOpen;
                    const sumStatus = card.phase === "completed" ? "done" : "running";
                    return (
                      <div className="flex flex-col" style={{ borderColor: "var(--edge-hairline)" }}>
                        <button
                          type="button"
                          onClick={() => toggleStageExpanded(sumKey, sumDefaultOpen)}
                          aria-expanded={sumOpen}
                          className="flex w-full items-center justify-between gap-2 border-0 bg-transparent px-3.5 py-2 text-left transition-colors hover:bg-[var(--bg-hover)]/35 cursor-pointer"
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-2">
                            <StatusGlyph status={sumStatus} />
                            <span className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                              汇总验收
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-2 text-[11px] text-[var(--ink-muted)]">
                            <span className="text-[var(--ink-tertiary)]">
                              {sumStatus === "done" ? "已完成" : "进行中"}
                            </span>
                            {sumOpen ? <ChevronDown size={11.5} /> : <ChevronRight size={11.5} />}
                          </div>
                        </button>
                        {sumOpen ? (
                          <div
                            className="mx-3.5 mb-2 ml-6 pl-2.5 text-[11.5px] leading-[1.5] text-[var(--ink-secondary)]"
                            style={{ borderLeft: "1.5px solid var(--edge-hairline)" }}
                          >
                            {sumStatus === "done"
                              ? "已完成任务池所有子任务的汇总验收。"
                              : "正在汇总各成员认领任务的产出…"}
                          </div>
                        ) : null}
                      </div>
                    );
                  })()
                ) : null}
              </div>
            ) : null}

            {/* Subtle bottom action to add mid-flight subtask when expanded & active */}
            {isActiveExecution && !addTaskOpen ? (
              <div
                className="flex items-center justify-end px-3.5 py-1.5"
                style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
              >
                <button
                  type="button"
                  onClick={() => setAddTaskOpen(true)}
                  className="inline-flex cursor-pointer items-center gap-1 border-0 bg-transparent px-1.5 py-0.5 text-[11px] text-[var(--ink-tertiary)] transition-colors hover:text-[var(--ink-primary)]"
                >
                  <Plus size={10.5} />
                  <span>追加子任务</span>
                </button>
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Review Gate & Approval Gate Status Strip + Inline Resolve Actions */}
        {(() => {
          const revGate = card.reviewGate;
          const appGate = card.approvalGate;
          const showReviewRow = Boolean(revGate && revGate.mode !== "none" && (expanded || isWorkflowGateWaiting));
          const showApprovalRow = Boolean(
            isWorkflowGateWaiting ||
              (expanded && appGate && (appGate.required || appGate.status !== "not_required")),
          );
          if (!showReviewRow && !showApprovalRow) return null;

          const reviewerBot = revGate
            ? (resolveCardBot(revGate.reviewerBotId, revGate.reviewerName) ??
              (revGate.mode === "self" ? resolveCardBot(card.leadBotId, null) : undefined))
            : undefined;
          const reviewerDisplay = revGate
            ? (revGate.reviewerName || "").replace(/^@/, "").trim() ||
              reviewerBot?.name ||
              (revGate.mode === "independent" ? "独立验收" : "本人自验")
            : "";
          const reviewStatusGlyph: "pending" | "running" | "done" | "failed" | "idle" =
            revGate?.status === "running"
              ? "running"
              : revGate?.status === "passed"
                ? "done"
                : revGate?.status === "failed"
                  ? "failed"
                  : "pending";
          const reviewStatusText =
            revGate?.status === "running"
              ? "验收中…"
              : revGate?.status === "passed"
                ? "验收通过"
                : revGate?.status === "failed"
                  ? "未通过 · 返工中"
                  : revGate?.status === "skipped"
                    ? "已跳过"
                    : "待验收";

          return (
            <div
              className="flex flex-col divide-y text-[11.5px]"
              style={{
                background: "var(--bg-subtle)",
                borderTop: "0.5px solid var(--edge-hairline)",
                borderColor: "var(--edge-hairline)",
              }}
            >
              {showReviewRow && revGate ? (
                <div
                  className="flex flex-col gap-1 px-3.5 py-2"
                  style={{ borderColor: "var(--edge-hairline)" }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <StatusGlyph status={reviewStatusGlyph} />
                      <span className="shrink-0 text-[var(--ink-tertiary)]">
                        {revGate.mode === "independent" ? "独立验收" : "本人自验"}
                      </span>
                      <span className="inline-flex min-w-0 items-center gap-1 font-medium text-[var(--ink-primary)]">
                        {reviewerBot ? (
                          <BotAvatar bot={reviewerBot} size={13.5} staticOnly />
                        ) : null}
                        <span className="truncate">{reviewerDisplay}</span>
                      </span>
                      {revGate.reviewerModel ? (
                        <span className="shrink-0 text-[11px] text-[var(--ink-tertiary)]">
                          · {formatModelLabel(revGate.reviewerModel)}
                        </span>
                      ) : null}
                      {(revGate.retryCount ?? 0) > 0 ? (
                        <span
                          className="tp-tabular shrink-0 rounded-full px-1.5 py-[0.5px] text-[10px] text-[var(--ink-secondary)]"
                          style={{
                            background: "var(--bg-elevated)",
                            border: "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          {`返工 ${revGate.retryCount}${
                            typeof revGate.maxRetries === "number" && revGate.maxRetries > 0
                              ? `/${revGate.maxRetries}`
                              : ""
                          }`}
                        </span>
                      ) : null}
                    </div>
                    <span
                      className={cn(
                        "shrink-0 text-[11px] font-medium",
                        revGate.status === "passed"
                          ? "text-[var(--status-online)]"
                          : revGate.status === "failed"
                            ? "text-[var(--status-danger)]"
                            : "text-[var(--ink-tertiary)]",
                      )}
                    >
                      {reviewStatusText}
                    </span>
                  </div>
                  {revGate.summary?.trim() ? (
                    <div className="pl-5 text-[11px] leading-[1.45] text-[var(--ink-secondary)]">
                      {stripMarkdownFileLinks(revGate.summary)}
                    </div>
                  ) : null}
                </div>
              ) : null}

              {showApprovalRow ? (
                <div
                  className="flex flex-col gap-2 px-3.5 py-2.5"
                  style={{ borderColor: "var(--edge-hairline)" }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      {isWorkflowGateWaiting ? (
                        <StatusDot tone="warning" pulse />
                      ) : appGate?.status === "approved" ? (
                        <StatusGlyph status="done" />
                      ) : appGate?.status === "rework_requested" ? (
                        <StatusGlyph status="blocked" />
                      ) : (
                        <StatusGlyph status="pending" />
                      )}
                      <span
                        className={cn(
                          "truncate",
                          isWorkflowGateWaiting
                            ? "font-medium text-[var(--ink-primary)]"
                            : "text-[var(--ink-secondary)]",
                        )}
                      >
                        {appGate?.label?.trim() ||
                          (isWorkflowGateWaiting
                            ? "执行与验收已完成，等待你审批交付"
                            : appGate?.status === "approved"
                              ? "人工审批已通过并交付"
                              : appGate?.status === "rework_requested"
                                ? "已打回返工"
                                : "验收完成后需人工审批")}
                      </span>
                    </div>
                    {!isWorkflowGateWaiting && appGate ? (
                      <span
                        className={cn(
                          "shrink-0 text-[11px] font-medium",
                          appGate.status === "approved"
                            ? "text-[var(--status-online)]"
                            : appGate.status === "rework_requested"
                              ? "text-[var(--status-warning)]"
                              : "text-[var(--ink-tertiary)]",
                        )}
                      >
                        {appGate.status === "approved"
                          ? "已批准"
                          : appGate.status === "rework_requested"
                            ? "返工中"
                            : "待审批"}
                      </span>
                    ) : null}
                  </div>

                  {!isWorkflowGateWaiting && appGate?.feedback?.trim() ? (
                    <div className="pl-5 text-[11px] text-[var(--ink-tertiary)]">
                      备注：{appGate.feedback.trim()}
                    </div>
                  ) : null}

                  {isWorkflowGateWaiting ? (
                    !canApprove ? (
                      <div className="pl-3.5 text-[11.5px] text-[var(--ink-tertiary)]">
                        等待 {approverOwnerName || "任务发起人"} 审批交付…
                      </div>
                    ) : (
                      <div className="flex flex-col gap-2">
                        <input
                          type="text"
                          value={gateFeedback}
                          disabled={gateResolving !== null}
                          onChange={(e) => {
                            setGateFeedback(e.target.value);
                            if (gateError) setGateError(null);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && !e.nativeEvent.isComposing && gateFeedback.trim()) {
                              e.preventDefault();
                              void handleResolveWorkflowGate("rework");
                            }
                          }}
                          placeholder="补充返工意见或审批备注（可选）…"
                          className="h-7.5 w-full rounded-[8px] px-2.5 text-[11.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] outline-none"
                          style={{
                            background: "var(--bg-elevated)",
                            border: "0.5px solid var(--edge-hairline)",
                          }}
                        />

                        {gateError ? (
                          <div className="text-[11px]" style={{ color: "var(--status-danger)" }}>
                            {gateError}
                          </div>
                        ) : null}

                        <div className="flex flex-wrap items-center justify-end gap-2">
                          <button
                            type="button"
                            disabled={gateResolving !== null}
                            onClick={() => void handleResolveWorkflowGate("rework")}
                            className="tp-press inline-flex h-[28px] items-center gap-1 rounded-full px-3 text-[11.5px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer disabled:opacity-50"
                            style={{
                              background: "var(--bg-elevated)",
                              border: "0.5px solid var(--edge-strong)",
                            }}
                          >
                            {gateResolving === "rework" ? (
                              <Loader2 size={11.5} className="animate-spin" />
                            ) : (
                              <RotateCcw size={11} />
                            )}
                            <span>打回返工</span>
                          </button>

                          <button
                            type="button"
                            disabled={gateResolving !== null}
                            onClick={() => void handleResolveWorkflowGate("approve")}
                            className="tp-press inline-flex h-[28px] items-center gap-1.5 rounded-full border-0 px-3.5 text-[11.5px] font-medium cursor-pointer disabled:opacity-50"
                            style={{
                              background: "var(--ink-primary)",
                              color: "var(--bg-canvas)",
                            }}
                          >
                            {gateResolving === "approve" ? (
                              <Loader2 size={11.5} className="animate-spin" />
                            ) : (
                              <Check size={12} strokeWidth={2.2} />
                            )}
                            <span>批准并交付</span>
                          </button>
                        </div>
                      </div>
                    )
                  ) : null}
                </div>
              ) : null}
            </div>
          );
        })()}
      </div>

      {card.phase === "completed" && card.blindResult ? (
        <BlindResultFooter
          blindResult={card.blindResult}
          taskLineId={card.taskLineId}
          onRefresh={onRefresh}
        />
      ) : null}
    </div>
  );
});
