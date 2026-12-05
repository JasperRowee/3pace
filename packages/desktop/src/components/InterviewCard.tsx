import type { InterviewQuestion, InterviewSession } from "@3pace/shared";
import { cn } from "@3pace/ui";
import {
  Check,
  CheckCircle2,
  ClipboardList,
  Loader2,
  Play,
  Sparkles,
  XCircle,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { desktopApi } from "../lib/api.ts";
import { Markdown } from "../lib/markdown.tsx";

export interface InterviewCardProps {
  session: InterviewSession;
  onRefresh?: () => Promise<void>;
  onEnterExecute?: (summaryMarkdown: string, session: InterviewSession) => void;
}

export function InterviewCard({
  session,
  onRefresh,
  onEnterExecute,
}: InterviewCardProps) {
  const [localSession, setLocalSession] = useState<InterviewSession>(session);
  const [selectedMap, setSelectedMap] = useState<Record<string, string | string[]>>({});
  const [customTextMap, setCustomTextMap] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLocalSession(session);
  }, [session]);

  const pageSize = Math.max(1, Math.min(5, localSession.pageSize || 5));

  const { unansweredQuestions, pageQuestions, totalCount, answeredCount } = useMemo(() => {
    const answeredSet = new Set(localSession.answeredIds ?? []);
    const all = localSession.questions ?? [];
    const unanswered = all.filter(
      (q) =>
        !answeredSet.has(q.id) &&
        (q.answer === undefined ||
          q.answer === null ||
          (Array.isArray(q.answer) && q.answer.length === 0) ||
          (typeof q.answer === "string" && q.answer.trim() === "")),
    );
    return {
      unansweredQuestions: unanswered,
      pageQuestions: unanswered.slice(0, pageSize),
      totalCount: all.length,
      answeredCount: Math.max(0, all.length - unanswered.length),
    };
  }, [localSession.questions, localSession.answeredIds, pageSize]);

  const isCompleted = localSession.status === "completed";
  const isCancelled = localSession.status === "cancelled";
  const isActive = localSession.status === "active";

  const toggleOption = (q: InterviewQuestion, option: string) => {
    if (!isActive || submitting) return;
    setError(null);
    setSelectedMap((prev) => {
      if (q.multiSelect) {
        const curr = Array.isArray(prev[q.id]) ? (prev[q.id] as string[]) : [];
        const exists = curr.includes(option);
        const next = exists ? curr.filter((x) => x !== option) : [...curr, option];
        return { ...prev, [q.id]: next };
      }
      const curr = typeof prev[q.id] === "string" ? (prev[q.id] as string) : "";
      return { ...prev, [q.id]: curr === option ? "" : option };
    });
  };

  const hasQuestionInput = (q: InterviewQuestion): boolean => {
    const sel = selectedMap[q.id];
    const custom = (customTextMap[q.id] ?? "").trim();
    if (custom.length > 0) return true;
    if (Array.isArray(sel)) return sel.length > 0;
    return typeof sel === "string" && sel.trim().length > 0;
  };

  const readyCount = pageQuestions.filter(hasQuestionInput).length;
  const canSubmitPage = isActive && !submitting && !cancelling && readyCount > 0;

  const handleSubmitPage = async () => {
    if (!canSubmitPage) return;
    setSubmitting(true);
    setError(null);
    try {
      const answersPayload: Array<{
        questionId: string;
        answer: string | string[];
        customText?: string;
      }> = [];
      for (const q of pageQuestions) {
        const sel = selectedMap[q.id];
        const custom = (customTextMap[q.id] ?? "").trim();
        const hasSel = Array.isArray(sel)
          ? sel.length > 0
          : typeof sel === "string" && sel.trim().length > 0;
        if (!hasSel && !custom) continue;
        answersPayload.push({
          questionId: q.id,
          answer: hasSel ? (sel as string | string[]) : q.multiSelect ? [custom] : custom,
          ...(custom ? { customText: custom } : {}),
        });
      }
      if (answersPayload.length === 0) return;

      const res = await desktopApi.answerInterview(localSession.id, answersPayload);
      if (!res.ok) {
        setError(res.error || "提交失败，请重试");
        return;
      }
      if (res.session) {
        setLocalSession(res.session);
      }
      // Clear submitted questions from local draft maps
      const submittedIds = new Set(answersPayload.map((a) => a.questionId));
      setSelectedMap((prev) => {
        const next = { ...prev };
        for (const id of submittedIds) delete next[id];
        return next;
      });
      setCustomTextMap((prev) => {
        const next = { ...prev };
        for (const id of submittedIds) delete next[id];
        return next;
      });
      await onRefresh?.();
    } catch {
      setError("网络或服务异常，请重试");
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = async () => {
    if (!isActive || submitting || cancelling) return;
    setCancelling(true);
    setError(null);
    try {
      const res = await desktopApi.cancelInterview(localSession.id);
      if (res.ok && res.session) {
        setLocalSession(res.session);
      } else if (res.ok) {
        setLocalSession((prev) => ({ ...prev, status: "cancelled" }));
      }
      await onRefresh?.();
    } finally {
      setCancelling(false);
    }
  };

  const progressPct =
    totalCount > 0 ? Math.min(100, Math.round((answeredCount / totalCount) * 100)) : 0;

  return (
    <div
      className="mt-1.5 flex w-full min-w-0 flex-col overflow-hidden rounded-[14px]"
      style={{
        background: "var(--bg-elevated)",
        border: "0.5px solid var(--edge-hairline)",
        boxShadow: "var(--shadow-xs)",
      }}
    >
      {/* Header */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5"
        style={{
          background: "var(--bg-subtle)",
          borderBottom: "0.5px solid var(--edge-hairline)",
        }}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[8px]"
            style={{
              background: isCompleted
                ? "rgba(16, 185, 129, 0.14)"
                : "color-mix(in srgb, var(--ink-primary) 8%, transparent)",
              color: isCompleted ? "#059669" : "var(--ink-primary)",
            }}
          >
            {isCompleted ? (
              <CheckCircle2 size={13.5} strokeWidth={2} />
            ) : isCancelled ? (
              <XCircle size={13.5} strokeWidth={2} />
            ) : (
              <ClipboardList size={13.5} strokeWidth={2} />
            )}
          </span>
          <div className="min-w-0">
            <div className="truncate text-[13px] font-semibold text-[var(--ink-primary)]">
              {localSession.topic || "采访式追问"}
            </div>
          </div>
        </div>

        <span
          className={cn(
            "inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium",
            isCompleted
              ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
              : isCancelled
                ? "bg-[var(--bg-hover)] text-[var(--ink-tertiary)]"
                : "bg-[var(--bg-elevated)] text-[var(--ink-primary)]",
          )}
          style={{
            border: "0.5px solid var(--edge-hairline)",
          }}
        >
          {isCompleted
            ? "采访式追问 · 已完成"
            : isCancelled
              ? "采访式追问 · 已结束"
              : `采访式追问 · 剩余 ${unansweredQuestions.length} 题`}
        </span>
      </div>

      {/* Progress Bar when Active */}
      {isActive && totalCount > 0 && answeredCount > 0 ? (
        <div className="h-[2px] w-full bg-[var(--bg-hover)]">
          <div
            className="h-full bg-[var(--ink-primary)] transition-all duration-300"
            style={{ width: `${progressPct}%` }}
          />
        </div>
      ) : null}

      {/* Body */}
      {isCompleted ? (
        <div className="flex flex-col gap-3 px-3.5 py-3">
          {localSession.summaryMarkdown ? (
            <div className="text-[13px] leading-[1.6] text-[var(--ink-primary)]">
              <Markdown text={localSession.summaryMarkdown} />
            </div>
          ) : (
            <div className="text-[12.5px] text-[var(--ink-secondary)]">
              已完成全部 {totalCount} 项追问，已汇总决策结论。
            </div>
          )}

          {onEnterExecute ? (
            <div
              className="flex items-center justify-between gap-2 pt-2.5"
              style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
            >
              <span className="inline-flex items-center gap-1 text-[11.5px] text-[var(--ink-tertiary)]">
                <Sparkles size={12} />
                <span>追问结论已就绪，可直接转入执行</span>
              </span>
              <button
                type="button"
                onClick={() =>
                  onEnterExecute(
                    localSession.summaryMarkdown?.trim() || localSession.topic || "按采访结论开始执行",
                    localSession,
                  )
                }
                className="tp-press inline-flex h-[30px] items-center gap-1.5 rounded-[9px] border-0 bg-[var(--ink-primary)] px-3 text-[12px] font-medium text-[var(--bg-canvas)] hover:opacity-90 cursor-pointer"
              >
                <Play size={11.5} strokeWidth={2.2} />
                <span>基于结论进入执行</span>
              </button>
            </div>
          ) : null}
        </div>
      ) : isCancelled ? (
        <div className="px-3.5 py-3 text-[12px] text-[var(--ink-tertiary)]">
          本次采访式追问已结束（已回答 {answeredCount} / {totalCount} 题）。
        </div>
      ) : pageQuestions.length === 0 ? (
        <div className="flex items-center gap-2 px-3.5 py-3 text-[12.5px] text-[var(--ink-secondary)]">
          <Loader2 size={13.5} className="animate-spin" />
          <span>正在整理追问结论…</span>
        </div>
      ) : (
        <div className="flex flex-col gap-3.5 px-3.5 py-3">
          {pageQuestions.map((q, idx) => {
            const sel = selectedMap[q.id];
            const customVal = customTextMap[q.id] ?? "";
            const displayIndex = answeredCount + idx + 1;
            return (
              <div
                key={q.id}
                className="flex flex-col gap-2 rounded-[11px] p-2.5"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="text-[12.5px] font-medium leading-[1.45] text-[var(--ink-primary)]">
                    <span className="mr-1.5 font-mono text-[11.5px] text-[var(--ink-tertiary)]">
                      {displayIndex}.
                    </span>
                    {q.prompt}
                  </div>
                  {q.multiSelect ? (
                    <span
                      className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] text-[var(--ink-tertiary)]"
                      style={{
                        background: "var(--bg-elevated)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      多选
                    </span>
                  ) : null}
                </div>

                {/* Option Pills */}
                {q.options && q.options.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {q.options.map((opt) => {
                      const isSelected = q.multiSelect
                        ? Array.isArray(sel) && sel.includes(opt)
                        : sel === opt;
                      const isRec = Boolean(q.recommended && q.recommended === opt);
                      return (
                        <button
                          key={opt}
                          type="button"
                          disabled={submitting}
                          onClick={() => toggleOption(q, opt)}
                          className={cn(
                            "tp-press inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] transition-all cursor-pointer disabled:opacity-60",
                            isSelected
                              ? "bg-[var(--ink-primary)] font-medium text-[var(--bg-canvas)]"
                              : "bg-[var(--bg-elevated)] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]",
                          )}
                          style={{
                            border: isSelected
                              ? "0.5px solid var(--ink-primary)"
                              : "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          {isSelected ? <Check size={11.5} strokeWidth={2.5} /> : null}
                          <span>{opt}</span>
                          {isRec ? (
                            <span
                              className={cn(
                                "rounded-full px-1.5 py-[1px] text-[9.5px] font-medium",
                                isSelected
                                  ? "bg-white/20 text-current"
                                  : "bg-[var(--bg-subtle)] text-[var(--ink-tertiary)]",
                              )}
                            >
                              推荐
                            </span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                ) : null}

                {/* Optional Free-Text Input */}
                <input
                  type="text"
                  value={customVal}
                  disabled={submitting}
                  onChange={(e) => {
                    setError(null);
                    setCustomTextMap((prev) => ({ ...prev, [q.id]: e.target.value }));
                  }}
                  placeholder="补充说明或自定义回答（可选）…"
                  className="h-7.5 w-full rounded-[8px] px-2.5 text-[12px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] outline-none focus:ring-1 focus:ring-[var(--ink-primary)]/25"
                  style={{
                    background: "var(--bg-elevated)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                />
              </div>
            );
          })}

          {error ? (
            <div className="px-1 text-[11.5px] text-red-500">{error}</div>
          ) : null}

          {/* Page Footer */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <button
              type="button"
              disabled={submitting || cancelling}
              onClick={() => void handleCancel()}
              className="tp-press inline-flex h-[28px] items-center gap-1 rounded-[8px] border-0 bg-transparent px-2 text-[11.5px] text-[var(--ink-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer disabled:opacity-50"
            >
              {cancelling ? <Loader2 size={11.5} className="animate-spin" /> : null}
              <span>结束追问</span>
            </button>

            <div className="flex items-center gap-2">
              <span className="text-[11px] text-[var(--ink-muted)]">
                本页已答 {readyCount}/{pageQuestions.length}
                {unansweredQuestions.length > pageQuestions.length
                  ? ` · 还有 ${unansweredQuestions.length - pageQuestions.length} 题待续`
                  : ""}
              </span>
              <button
                type="button"
                disabled={!canSubmitPage}
                onClick={() => void handleSubmitPage()}
                className={cn(
                  "tp-press inline-flex h-[30px] items-center gap-1.5 rounded-[9px] border-0 px-3.5 text-[12px] font-medium transition-opacity",
                  canSubmitPage
                    ? "bg-[var(--ink-primary)] text-[var(--bg-canvas)] hover:opacity-90 cursor-pointer"
                    : "bg-[var(--ink-primary)] text-[var(--bg-canvas)] opacity-40 cursor-not-allowed",
                )}
              >
                {submitting ? (
                  <>
                    <Loader2 size={12.5} className="animate-spin" />
                    <span>提交中…</span>
                  </>
                ) : (
                  <span>
                    {unansweredQuestions.length > pageQuestions.length
                      ? "提交本页并继续"
                      : "提交回答并汇总"}
                  </span>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
