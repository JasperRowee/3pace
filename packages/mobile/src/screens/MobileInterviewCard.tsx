import React, { useEffect, useMemo, useState } from "react";
import type { InterviewQuestion, InterviewSession } from "@3pace/shared";
import { AlertCircle, Check, CheckCircle2, ChevronDown, ChevronRight, HelpCircle, Loader2, X } from "lucide-react";

export interface InterviewAnswerSubmission {
  questionId: string;
  answer: string | string[];
  customText?: string;
}

export interface MobileInterviewCardProps {
  session: InterviewSession;
  onAnswer?: (
    interviewId: string,
    answers: InterviewAnswerSubmission[],
  ) => Promise<{ ok: boolean; session?: InterviewSession; error?: string }>;
  onCancel?: (
    interviewId: string,
  ) => Promise<{ ok: boolean; session?: InterviewSession; error?: string }>;
}

function isQuestionAnswered(q: InterviewQuestion, answeredSet: Set<string>): boolean {
  if (answeredSet.has(q.id)) return true;
  if (Array.isArray(q.answer) && q.answer.length > 0) return true;
  if (typeof q.answer === "string" && q.answer.trim().length > 0) return true;
  if (typeof q.customText === "string" && q.customText.trim().length > 0) return true;
  return false;
}

function formatQuestionAnswer(q: InterviewQuestion): string {
  const parts: string[] = [];
  if (Array.isArray(q.answer) && q.answer.length > 0) {
    parts.push(q.answer.join("、"));
  } else if (typeof q.answer === "string" && q.answer.trim()) {
    parts.push(q.answer.trim());
  }
  if (q.customText?.trim()) {
    parts.push(q.customText.trim());
  }
  return parts.join(" · ") || "已跳过";
}

export function MobileInterviewCard({
  session: propSession,
  onAnswer,
  onCancel,
}: MobileInterviewCardProps) {
  const [localSession, setLocalSession] = useState<InterviewSession | null>(null);
  const session = useMemo(() => {
    if (!localSession) return propSession;
    return (propSession.updatedAt ?? 0) > (localSession.updatedAt ?? 0) ? propSession : localSession;
  }, [propSession, localSession]);

  const [selectedByQ, setSelectedByQ] = useState<Record<string, string | string[]>>({});
  const [customByQ, setCustomByQ] = useState<Record<string, string>>({});
  const [customExpandedByQ, setCustomExpandedByQ] = useState<Record<string, boolean>>({});
  const [submitting, setSubmitting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [summaryDetailsOpen, setSummaryDetailsOpen] = useState(false);

  // Sync local override when session ID changes
  useEffect(() => {
    setLocalSession(null);
    setSelectedByQ({});
    setCustomByQ({});
    setCustomExpandedByQ({});
    setErrorMsg(null);
  }, [propSession.id]);

  const pageSize = Math.max(1, Math.min(5, session.pageSize || 5));
  const answeredSet = useMemo(() => new Set(session.answeredIds ?? []), [session.answeredIds]);

  const unansweredQuestions = useMemo(
    () => (session.questions ?? []).filter((q) => !isQuestionAnswered(q, answeredSet)),
    [session.questions, answeredSet],
  );
  const answeredQuestions = useMemo(
    () => (session.questions ?? []).filter((q) => isQuestionAnswered(q, answeredSet)),
    [session.questions, answeredSet],
  );

  const pageQuestions = useMemo(
    () => unansweredQuestions.slice(0, pageSize),
    [unansweredQuestions, pageSize],
  );

  const totalQuestions = session.questions?.length ?? 0;
  const remainingCount = unansweredQuestions.length;
  const isCompleted = session.status === "completed" || (session.status === "active" && remainingCount === 0 && totalQuestions > 0);
  const isCancelled = session.status === "cancelled";

  const toggleOption = (q: InterviewQuestion, opt: string) => {
    setErrorMsg(null);
    setSelectedByQ((prev) => {
      if (q.multiSelect) {
        const cur = Array.isArray(prev[q.id]) ? (prev[q.id] as string[]) : [];
        const exists = cur.includes(opt);
        const next = exists ? cur.filter((x) => x !== opt) : [...cur, opt];
        return { ...prev, [q.id]: next };
      }
      const cur = typeof prev[q.id] === "string" ? (prev[q.id] as string) : "";
      return { ...prev, [q.id]: cur === opt ? "" : opt };
    });
  };

  const buildPageSubmissions = (): InterviewAnswerSubmission[] => {
    const list: InterviewAnswerSubmission[] = [];
    for (const q of pageQuestions) {
      const sel = selectedByQ[q.id];
      const custom = (customByQ[q.id] ?? "").trim();
      const hasSel = Array.isArray(sel) ? sel.length > 0 : typeof sel === "string" && sel.trim().length > 0;
      if (!hasSel && !custom) continue;
      const answerValue: string | string[] = hasSel
        ? sel!
        : q.multiSelect
          ? [custom]
          : custom;
      list.push({
        questionId: q.id,
        answer: answerValue,
        ...(custom ? { customText: custom } : {}),
      });
    }
    return list;
  };

  const pendingSubmissions = buildPageSubmissions();
  const canSubmit = pendingSubmissions.length > 0 && !submitting && !cancelling && Boolean(onAnswer);

  const handleSubmitPage = async () => {
    if (!onAnswer || submitting || cancelling) return;
    const answers = buildPageSubmissions();
    if (answers.length === 0) {
      setErrorMsg("请至少选择或填写一个问题的回答");
      return;
    }
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await onAnswer(session.id, answers);
      if (res.ok) {
        if (res.session) {
          setLocalSession(res.session);
        } else {
          // Optimistically mark submitted questions as answered
          const submittedMap = new Map(answers.map((a) => [a.questionId, a]));
          const nextAnsweredIds = Array.from(
            new Set([...(session.answeredIds ?? []), ...answers.map((a) => a.questionId)]),
          );
          const nextQuestions = session.questions.map((q) => {
            const sub = submittedMap.get(q.id);
            if (!sub) return q;
            return { ...q, answer: sub.answer, customText: sub.customText };
          });
          const stillRemaining = nextQuestions.filter((q) => !isQuestionAnswered(q, new Set(nextAnsweredIds))).length;
          setLocalSession({
            ...session,
            questions: nextQuestions,
            answeredIds: nextAnsweredIds,
            status: stillRemaining === 0 ? "completed" : "active",
            updatedAt: Date.now(),
          });
        }
        // Clear inputs for submitted questions
        setSelectedByQ((prev) => {
          const copy = { ...prev };
          for (const a of answers) delete copy[a.questionId];
          return copy;
        });
        setCustomByQ((prev) => {
          const copy = { ...prev };
          for (const a of answers) delete copy[a.questionId];
          return copy;
        });
      } else {
        setErrorMsg(res.error ?? "提交失败，请重试");
      }
    } catch {
      setErrorMsg("网络异常，提交失败");
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = async () => {
    if (!onCancel || submitting || cancelling) return;
    setCancelling(true);
    setErrorMsg(null);
    try {
      const res = await onCancel(session.id);
      if (res.ok) {
        setLocalSession(
          res.session ?? {
            ...session,
            status: "cancelled",
            updatedAt: Date.now(),
          },
        );
      } else {
        setErrorMsg(res.error ?? "结束访谈失败");
      }
    } catch {
      setErrorMsg("网络异常，操作失败");
    } finally {
      setCancelling(false);
    }
  };

  const questionIndexMap = useMemo(() => {
    const map = new Map<string, number>();
    (session.questions ?? []).forEach((q, idx) => map.set(q.id, idx + 1));
    return map;
  }, [session.questions]);

  return (
    <div
      className="tp-action-card"
      style={{
        width: "100%",
        padding: "11px 12px",
        borderRadius: 14,
        border: "0.5px solid var(--m-border)",
        background: "var(--m-surface)",
        display: "flex",
        flexDirection: "column",
        gap: 10,
      }}
    >
      {/* Header */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0, flex: 1 }}>
          {isCompleted ? (
            <CheckCircle2 size={15} strokeWidth={2} style={{ color: "var(--status-online, #16A34A)", flexShrink: 0 }} />
          ) : isCancelled ? (
            <X size={15} strokeWidth={2} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
          ) : (
            <HelpCircle size={15} strokeWidth={2} style={{ color: "var(--m-ink)", flexShrink: 0 }} />
          )}
          <span
            style={{
              fontSize: 13.5,
              fontWeight: 650,
              color: "var(--m-ink)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {session.topic || "访谈式追问"}
          </span>
        </div>

        <span
          className="tp-tabular"
          style={{
            fontSize: 11,
            fontWeight: 600,
            padding: "2px 8px",
            borderRadius: 999,
            background: isCompleted
              ? "rgba(22, 163, 74, 0.12)"
              : isCancelled
                ? "var(--m-subtle)"
                : "var(--m-capsule-bg)",
            color: isCompleted
              ? "#15803D"
              : isCancelled
                ? "var(--m-ink-3)"
                : "var(--m-capsule-ink)",
            flexShrink: 0,
          }}
        >
          {isCompleted ? "已完成" : isCancelled ? "已取消" : `剩余 ${remainingCount} 题`}
        </span>
      </div>

      {/* Progress Hairline when active */}
      {!isCompleted && !isCancelled && totalQuestions > 0 && (
        <div
          style={{
            height: 2.5,
            borderRadius: 999,
            background: "var(--m-subtle)",
            overflow: "hidden",
          }}
        >
          <div
            style={{
              width: `${Math.round(((totalQuestions - remainingCount) / totalQuestions) * 100)}%`,
              height: "100%",
              borderRadius: 999,
              background: "var(--m-ink)",
              transition: "width 220ms ease",
            }}
          />
        </div>
      )}

      {/* Completed Decision Summary */}
      {isCompleted && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {session.summaryMarkdown?.trim() ? (
            <div
              style={{
                padding: "9px 11px",
                borderRadius: 11,
                background: "var(--m-card-soft)",
                border: "0.5px solid var(--m-hairline)",
                fontSize: 12.5,
                lineHeight: 1.55,
                color: "var(--m-ink)",
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
              }}
            >
              {session.summaryMarkdown.trim()}
            </div>
          ) : (
            <div
              style={{
                padding: "8px 10px",
                borderRadius: 10,
                background: "var(--m-card-soft)",
                border: "0.5px solid var(--m-hairline)",
                fontSize: 12.5,
                color: "var(--m-ink-2)",
              }}
            >
              已完成全部 {totalQuestions} 个问题的决策确认。
            </div>
          )}

          {answeredQuestions.length > 0 && (
            <div>
              <button
                type="button"
                onClick={() => setSummaryDetailsOpen((v) => !v)}
                style={{
                  border: "none",
                  background: "transparent",
                  padding: 0,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  fontSize: 11.5,
                  fontWeight: 550,
                  color: "var(--m-ink-3)",
                  cursor: "pointer",
                }}
              >
                <span>{summaryDetailsOpen ? "收起决策明细" : `查看已确认的 ${answeredQuestions.length} 项决策`}</span>
                {summaryDetailsOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              </button>

              {summaryDetailsOpen && (
                <div
                  style={{
                    marginTop: 6,
                    borderRadius: 10,
                    background: "var(--m-card-soft)",
                    border: "0.5px solid var(--m-hairline)",
                    overflow: "hidden",
                  }}
                >
                  {answeredQuestions.map((q, idx) => (
                    <div
                      key={q.id}
                      className={idx > 0 ? "tp-hairline-t" : undefined}
                      style={{
                        padding: "7px 10px",
                        display: "flex",
                        flexDirection: "column",
                        gap: 2,
                      }}
                    >
                      <div style={{ fontSize: 11.5, color: "var(--m-ink-3)", lineHeight: 1.4 }}>
                        {questionIndexMap.get(q.id) ?? idx + 1}. {q.prompt}
                      </div>
                      <div style={{ fontSize: 12.5, fontWeight: 550, color: "var(--m-ink)" }}>
                        {formatQuestionAnswer(q)}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Cancelled State */}
      {isCancelled && (
        <div
          style={{
            padding: "8px 10px",
            borderRadius: 10,
            background: "var(--m-card-soft)",
            fontSize: 12,
            color: "var(--m-ink-3)",
          }}
        >
          本次访谈已结束{answeredQuestions.length > 0 ? `（已记录 ${answeredQuestions.length} 题回答）` : ""}。
        </div>
      )}

      {/* Active Paginated Questions (<=5 per page) */}
      {!isCompleted && !isCancelled && pageQuestions.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {pageQuestions.map((q, idx) => {
            const sel = selectedByQ[q.id];
            const customVal = customByQ[q.id] ?? "";
            const showCustomInput = Boolean(customExpandedByQ[q.id] || customVal.length > 0 || q.options.length === 0);
            const qNum = questionIndexMap.get(q.id) ?? idx + 1;
            return (
              <div
                key={q.id}
                style={{
                  padding: "9px 10px",
                  borderRadius: 11,
                  background: "var(--m-card-soft)",
                  border: "0.5px solid var(--m-hairline)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                }}
              >
                <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 6 }}>
                  <div style={{ fontSize: 13, fontWeight: 560, color: "var(--m-ink)", lineHeight: 1.45 }}>
                    <span className="tp-tabular" style={{ color: "var(--m-ink-3)", marginRight: 5 }}>
                      {qNum}.
                    </span>
                    {q.prompt}
                  </div>
                  {q.multiSelect && (
                    <span
                      style={{
                        fontSize: 10,
                        padding: "1.5px 6px",
                        borderRadius: 999,
                        background: "var(--m-subtle)",
                        color: "var(--m-ink-3)",
                        flexShrink: 0,
                      }}
                    >
                      多选
                    </span>
                  )}
                </div>

                {/* Selectable Option Pills */}
                {q.options.length > 0 && (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                    {q.options.map((opt) => {
                      const active = q.multiSelect
                        ? Array.isArray(sel) && sel.includes(opt)
                        : sel === opt;
                      const isRec = Boolean(q.recommended && q.recommended === opt);
                      return (
                        <button
                          key={opt}
                          type="button"
                          disabled={submitting || cancelling}
                          onClick={() => toggleOption(q, opt)}
                          className="tp-tap"
                          style={{
                            minHeight: 32,
                            padding: "5px 11px",
                            borderRadius: 999,
                            border: active ? "1px solid var(--m-ink)" : "0.5px solid var(--m-border)",
                            background: active ? "var(--m-capsule-bg)" : "var(--m-surface)",
                            color: active ? "var(--m-capsule-ink)" : "var(--m-ink)",
                            fontSize: 12.5,
                            fontWeight: active ? 600 : 450,
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 5,
                            textAlign: "left",
                            lineHeight: 1.3,
                          }}
                        >
                          {active && <Check size={12} strokeWidth={2.4} style={{ flexShrink: 0 }} />}
                          <span>{opt}</span>
                          {isRec && !active && (
                            <span
                              style={{
                                fontSize: 10,
                                padding: "0.5px 5px",
                                borderRadius: 999,
                                background: "var(--m-subtle)",
                                color: "var(--m-ink-2)",
                                fontWeight: 550,
                              }}
                            >
                              推荐
                            </span>
                          )}
                        </button>
                      );
                    })}

                    {!showCustomInput && (
                      <button
                        type="button"
                        disabled={submitting || cancelling}
                        onClick={() => setCustomExpandedByQ((prev) => ({ ...prev, [q.id]: true }))}
                        className="tp-tap"
                        style={{
                          minHeight: 32,
                          padding: "5px 10px",
                          borderRadius: 999,
                          border: "0.5px dashed var(--m-border-strong)",
                          background: "transparent",
                          color: "var(--m-ink-3)",
                          fontSize: 12,
                          fontWeight: 500,
                        }}
                      >
                        自定义…
                      </button>
                    )}
                  </div>
                )}

                {/* Optional Custom Text Input */}
                {showCustomInput && (
                  <input
                    type="text"
                    value={customVal}
                    disabled={submitting || cancelling}
                    onChange={(e) => {
                      setErrorMsg(null);
                      setCustomByQ((prev) => ({ ...prev, [q.id]: e.target.value }));
                    }}
                    placeholder="补充说明或自定义回答（可选）"
                    style={{
                      width: "100%",
                      height: 34,
                      borderRadius: 9,
                      border: "0.5px solid var(--m-border)",
                      background: "var(--m-surface)",
                      color: "var(--m-ink)",
                      padding: "0 10px",
                      fontSize: 12.5,
                      outline: "none",
                      boxSizing: "border-box",
                    }}
                  />
                )}
              </div>
            );
          })}

          {errorMsg && (
            <div
              style={{
                padding: "6px 9px",
                borderRadius: 9,
                border: "0.5px solid rgba(220, 38, 38, 0.28)",
                background: "rgba(220, 38, 38, 0.08)",
                color: "#DC2626",
                fontSize: 11.5,
                display: "flex",
                alignItems: "center",
                gap: 6,
              }}
            >
              <AlertCircle size={12.5} style={{ flexShrink: 0 }} />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Footer Submit / Cancel */}
          <div
            className="tp-hairline-t"
            style={{
              paddingTop: 8,
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>
              本页已填 {pendingSubmissions.length}/{pageQuestions.length}
              {remainingCount > pageQuestions.length ? ` · 后续还有 ${remainingCount - pageQuestions.length} 题` : ""}
            </span>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              {onCancel && (
                <button
                  type="button"
                  disabled={submitting || cancelling}
                  onClick={() => void handleCancel()}
                  className="tp-tap"
                  style={{
                    height: 32,
                    minHeight: 32,
                    padding: "0 11px",
                    borderRadius: 999,
                    border: "0.5px solid var(--m-border)",
                    background: "var(--m-surface)",
                    color: "var(--m-ink-2)",
                    fontSize: 12,
                    fontWeight: 500,
                  }}
                >
                  {cancelling ? "取消中…" : "结束"}
                </button>
              )}
              <button
                type="button"
                disabled={!canSubmit}
                onClick={() => void handleSubmitPage()}
                className="tp-tap"
                style={{
                  height: 32,
                  minHeight: 32,
                  padding: "0 14px",
                  borderRadius: 999,
                  border: "none",
                  background: canSubmit ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                  color: canSubmit ? "var(--m-capsule-ink)" : "var(--m-ink-3)",
                  fontSize: 12.5,
                  fontWeight: 600,
                  gap: 5,
                }}
              >
                {submitting && <Loader2 size={12.5} className="animate-spin" />}
                <span>
                  {submitting
                    ? "提交中…"
                    : remainingCount <= pageQuestions.length
                      ? "提交并完成"
                      : "提交本页"}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
