import { detectModelFamily, type LiveTaskBlindResult } from "@3pace/shared";
import { cn } from "@3pace/ui";
import { Bookmark, Check, Columns2, Eye, Loader2, Trophy, X } from "lucide-react";
import { memo, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { desktopApi } from "../../lib/api.ts";
import { Markdown } from "../../lib/markdown.tsx";
import { ModelFamilyIcon } from "./ComposerControls.tsx";
import { formatEffortLabel, formatModelLabel } from "./modelHelpers.ts";

function stripMarkdownFileLinks(text?: string | null): string {
  if (!text) return "";
  return text
    .replace(/\[([^\]]+)\]\((?:file|vscode|cursor|antigravity):\/\/[^)]+\)/gi, "$1")
    .replace(/\[([^\]]+)\]\(\/[^)\s]+\)/g, "$1")
    .trim();
}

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
