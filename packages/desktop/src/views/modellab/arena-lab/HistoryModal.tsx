import React, { useEffect, useMemo, useState } from "react";
import { BotAvatar } from "@3pace/ui";
import {
  ArrowLeft,
  ArrowUpRight,
  Ban,
  Clock,
  Coins,
  Trash2,
  Trophy,
  X,
} from "lucide-react";
import { avatarSourceForModel, cleanModelDisplayName, vendorBadgeMeta } from "./data";
import type { ArenaSession } from "./types";

function formatTime(ts: number): string {
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function getContestantAvgScore(session: ArenaSession, contestantId: string): number | null {
  const list = (session.scores ?? []).filter((sc) => sc.contestantId === contestantId);
  if (list.length === 0) return null;
  const total = list.reduce((sum, sc) => sum + sc.score, 0);
  return Math.round((total / list.length) * 10) / 10;
}

export function HistoryModal({
  sessions,
  selectedSession,
  onSelectSession,
  onResumeSession,
  onDeleteSession,
  onToggleRankingExclusion,
  onClose,
}: {
  sessions: ArenaSession[];
  selectedSession?: ArenaSession | null;
  onSelectSession?: (s: ArenaSession | null) => void;
  onResumeSession?: (s: ArenaSession) => void;
  onDeleteSession?: (sessionId: string) => Promise<boolean>;
  onToggleRankingExclusion?: (sessionId: string, excludeFromRanking: boolean) => Promise<ArenaSession | null>;
  onClose: () => void;
}) {
  const [activeId, setActiveId] = useState<string | null>(() => selectedSession?.id ?? sessions[0]?.id ?? null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [togglingExclusion, setTogglingExclusion] = useState(false);

  useEffect(() => {
    if (selectedSession?.id) {
      setActiveId(selectedSession.id);
    }
  }, [selectedSession?.id]);

  useEffect(() => {
    if (sessions.length === 0) {
      setActiveId(null);
      return;
    }
    if (!activeId || !sessions.some((s) => s.id === activeId)) {
      const next = sessions[0] ?? null;
      setActiveId(next?.id ?? null);
      onSelectSession?.(next);
    }
  }, [sessions, activeId, onSelectSession]);

  const active = useMemo(
    () => sessions.find((s) => s.id === activeId) ?? sessions[0] ?? null,
    [sessions, activeId],
  );

  const handleSelect = (s: ArenaSession) => {
    setActiveId(s.id);
    setConfirmDeleteId(null);
    onSelectSession?.(s);
  };

  const handleConfirmDelete = async (sessionId: string) => {
    if (!onDeleteSession || deletingId) return;
    setDeletingId(sessionId);
    const ok = await onDeleteSession(sessionId);
    setDeletingId(null);
    setConfirmDeleteId(null);
    if (ok && activeId === sessionId) {
      const remaining = sessions.filter((s) => s.id !== sessionId);
      const next = remaining[0] ?? null;
      setActiveId(next?.id ?? null);
      onSelectSession?.(next);
    }
  };

  const handleToggleActiveExclusion = async () => {
    if (!active || !onToggleRankingExclusion || togglingExclusion) return;
    setTogglingExclusion(true);
    const updated = await onToggleRankingExclusion(active.id, !active.excludeFromRanking);
    setTogglingExclusion(false);
    if (updated) {
      onSelectSession?.(updated);
    }
  };

  const activeContestantsWithScores = useMemo(() => {
    if (!active) return [];
    const items = active.contestants.map((c) => ({
      contestant: c,
      run: active.runs?.[c.id],
      avgScore: getContestantAvgScore(active, c.id),
      judgeNotes: (active.scores ?? []).filter((sc) => sc.contestantId === c.id && sc.comment),
    }));
    const hasAnyScore = items.some((i) => i.avgScore !== null);
    if (!hasAnyScore) return items;
    return [...items].sort((a, b) => (b.avgScore ?? -1) - (a.avgScore ?? -1));
  }, [active]);

  const topScore = useMemo(() => {
    const scores = activeContestantsWithScores
      .map((i) => i.avgScore)
      .filter((v): v is number => v !== null);
    return scores.length > 0 ? Math.max(...scores) : null;
  }, [activeContestantsWithScores]);

  return (
    <div
      style={{
        position: "relative",
        zIndex: 20,
        flex: 1,
        minHeight: 0,
        width: "100%",
        background: "transparent",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        padding: "16px 28px 24px",
        overflow: "hidden",
      }}
    >
      <div
        style={{
          width: "min(1020px, 100%)",
          flex: 1,
          minHeight: 0,
          display: "flex",
          flexDirection: "column",
          gap: 14,
          background: "transparent",
          overflow: "hidden",
        }}
      >
        {/* Floating Top Pill Bar */}
        <div
          className="arena-float-bar-enter"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            flexShrink: 0,
            background: "transparent",
          }}
        >
          {/* Left: floating 返回大厅 pill */}
          <button
            type="button"
            onClick={onClose}
            style={{
              height: 36,
              padding: "0 14px",
              borderRadius: 999,
              border: "1px solid rgba(15, 23, 42, 0.08)",
              background: "rgba(255, 255, 255, 0.86)",
              backdropFilter: "blur(14px)",
              WebkitBackdropFilter: "blur(14px)",
              boxShadow: "0 4px 16px rgba(15, 23, 42, 0.05)",
              color: "#18181b",
              fontSize: 12.5,
              fontWeight: 600,
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              cursor: "pointer",
              flexShrink: 0,
            }}
          >
            <ArrowLeft size={13.5} />
            <span>返回大厅</span>
          </button>

          {/* Center: floating title pill */}
          <div
            style={{
              height: 36,
              padding: "0 16px",
              borderRadius: 999,
              border: "1px solid rgba(15, 23, 42, 0.08)",
              background: "rgba(255, 255, 255, 0.86)",
              backdropFilter: "blur(14px)",
              WebkitBackdropFilter: "blur(14px)",
              boxShadow: "0 4px 16px rgba(15, 23, 42, 0.05)",
              display: "inline-flex",
              alignItems: "center",
              gap: 8,
              fontSize: 13,
              fontWeight: 650,
              color: "#18181b",
              flexShrink: 0,
            }}
          >
            <span>比赛历史</span>
            <span style={{ color: "#a1a1aa", fontWeight: 500 }}>·</span>
            <span style={{ color: "#52525b", fontWeight: 600 }}>{sessions.length} 场</span>
          </div>

          {/* Right: floating close circle */}
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            style={{
              width: 36,
              height: 36,
              borderRadius: 999,
              border: "1px solid rgba(15, 23, 42, 0.08)",
              background: "rgba(255, 255, 255, 0.86)",
              backdropFilter: "blur(14px)",
              WebkitBackdropFilter: "blur(14px)",
              boxShadow: "0 4px 14px rgba(15, 23, 42, 0.05)",
              color: "#52525b",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
              flexShrink: 0,
            }}
          >
            <X size={14} />
          </button>
        </div>

        {/* 2-Column Floating Frosted-Glass Layout */}
        {sessions.length === 0 ? (
          <div
            className="arena-float-card-enter"
            style={{
              flex: 1,
              minHeight: 0,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <div
              style={{
                padding: "36px 48px",
                borderRadius: 20,
                background: "rgba(255, 255, 255, 0.86)",
                backdropFilter: "blur(16px)",
                WebkitBackdropFilter: "blur(16px)",
                border: "1px solid rgba(15, 23, 42, 0.08)",
                boxShadow: "0 12px 36px rgba(15, 23, 42, 0.05)",
                textAlign: "center",
              }}
            >
              <div style={{ fontSize: 15, fontWeight: 700, color: "#18181b", marginBottom: 6 }}>
                暂无比赛记录
              </div>
              <div style={{ fontSize: 12.5, color: "#71717a" }}>
                回到大厅发起一场模型对战后，记录会自动出现在这里
              </div>
            </div>
          </div>
        ) : (
          <div
            style={{
              flex: 1,
              minHeight: 0,
              display: "flex",
              gap: 16,
              background: "transparent",
              overflow: "hidden",
            }}
          >
            {/* Left Column (320px): Independent Floating Session Cards */}
            <div
              className="scroll-thin"
              style={{
                width: 320,
                flexShrink: 0,
                minHeight: 0,
                overflowY: "auto",
                display: "flex",
                flexDirection: "column",
                gap: 10,
                padding: "2px 4px 18px 2px",
                background: "transparent",
              }}
            >
              {sessions.map((s, idx) => {
                const firstRun = s.contestants[0] ? s.runs?.[s.contestants[0].id] : undefined;
                const isRunning = s.phase === "running";
                const isJudging = s.phase === "judging";
                const isSelected = active?.id === s.id;
                const isConfirming = confirmDeleteId === s.id;
                const isDeleting = deletingId === s.id;

                return (
                  <div
                    key={s.id}
                    onClick={() => {
                      if (isConfirming) {
                        setConfirmDeleteId(null);
                        return;
                      }
                      handleSelect(s);
                    }}
                    className="arena-float-card-enter arena-float-card-hover"
                    style={{
                      width: "100%",
                      padding: "13px 14px",
                      borderRadius: 16,
                      background: isSelected ? "rgba(255, 255, 255, 0.94)" : "rgba(255, 255, 255, 0.84)",
                      backdropFilter: "blur(16px)",
                      WebkitBackdropFilter: "blur(16px)",
                      border: isSelected
                        ? "1.5px solid #18181b"
                        : "1px solid rgba(15, 23, 42, 0.08)",
                      boxShadow: isSelected
                        ? "0 10px 28px rgba(15, 23, 42, 0.08)"
                        : "0 4px 16px rgba(15, 23, 42, 0.04)",
                      color: "#18181b",
                      textAlign: "left",
                      cursor: "pointer",
                      display: "flex",
                      flexDirection: "column",
                      gap: 8,
                      animationDelay: `${Math.min(320, idx * 28)}ms`,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap", minWidth: 0 }}>
                        {isRunning ? (
                          <span
                            style={{
                              fontSize: 10,
                              fontWeight: 700,
                              padding: "1.5px 7px",
                              borderRadius: 999,
                              background: "#e0f2fe",
                              color: "#0369a1",
                              flexShrink: 0,
                            }}
                          >
                            进行中
                          </span>
                        ) : isJudging ? (
                          <span
                            style={{
                              fontSize: 10,
                              fontWeight: 700,
                              padding: "1.5px 7px",
                              borderRadius: 999,
                              background: "#fef3c7",
                              color: "#b45309",
                              flexShrink: 0,
                            }}
                          >
                            待评判
                          </span>
                        ) : (
                          <span
                            style={{
                              fontSize: 10,
                              fontWeight: 600,
                              padding: "1.5px 7px",
                              borderRadius: 999,
                              background: "rgba(24, 24, 27, 0.06)",
                              color: "#52525b",
                              flexShrink: 0,
                            }}
                          >
                            已揭牌
                          </span>
                        )}

                        {s.excludeFromRanking === true && (
                          <span
                            style={{
                              fontSize: 10,
                              fontWeight: 650,
                              padding: "1px 7px",
                              borderRadius: 999,
                              background: "#fffbeb",
                              color: "#b45309",
                              border: "1px solid rgba(217, 119, 6, 0.24)",
                              flexShrink: 0,
                            }}
                          >
                            未计分
                          </span>
                        )}
                      </div>

                      {onDeleteSession && (
                        <div
                          onClick={(e) => e.stopPropagation()}
                          style={{ display: "inline-flex", alignItems: "center", gap: 4, flexShrink: 0 }}
                        >
                          {isConfirming ? (
                            <>
                              <button
                                type="button"
                                disabled={isDeleting}
                                onClick={() => void handleConfirmDelete(s.id)}
                                style={{
                                  height: 24,
                                  padding: "0 9px",
                                  borderRadius: 999,
                                  border: "none",
                                  background: "#dc2626",
                                  color: "#ffffff",
                                  fontSize: 10.5,
                                  fontWeight: 650,
                                  cursor: "pointer",
                                }}
                              >
                                {isDeleting ? "删除中…" : "确认删除?"}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(null)}
                                style={{
                                  width: 22,
                                  height: 22,
                                  borderRadius: 999,
                                  border: "1px solid rgba(15, 23, 42, 0.08)",
                                  background: "#ffffff",
                                  color: "#71717a",
                                  display: "inline-flex",
                                  alignItems: "center",
                                  justifyContent: "center",
                                  cursor: "pointer",
                                }}
                                aria-label="取消删除"
                              >
                                <X size={10.5} />
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(s.id)}
                              title="删除这条记录"
                              aria-label="删除这条记录"
                              style={{
                                width: 26,
                                height: 26,
                                borderRadius: 999,
                                border: "1px solid transparent",
                                background: "transparent",
                                color: "#a1a1aa",
                                display: "inline-flex",
                                alignItems: "center",
                                justifyContent: "center",
                                cursor: "pointer",
                                transition: "color 0.14s ease, background 0.14s ease, border-color 0.14s ease",
                              }}
                              onMouseEnter={(e) => {
                                e.currentTarget.style.color = "#dc2626";
                                e.currentTarget.style.background = "#fef2f2";
                                e.currentTarget.style.borderColor = "rgba(220, 38, 38, 0.2)";
                              }}
                              onMouseLeave={(e) => {
                                e.currentTarget.style.color = "#a1a1aa";
                                e.currentTarget.style.background = "transparent";
                                e.currentTarget.style.borderColor = "transparent";
                              }}
                            >
                              <Trash2 size={13} />
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    <div
                      style={{
                        fontSize: 13,
                        fontWeight: 650,
                        lineHeight: 1.45,
                        color: "#18181b",
                        display: "-webkit-box",
                        WebkitLineClamp: 2,
                        WebkitBoxOrient: "vertical",
                        overflow: "hidden",
                      }}
                    >
                      {s.prompt}
                    </div>

                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        fontSize: 11,
                        color: "#71717a",
                      }}
                    >
                      <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                        <span>{formatTime(s.createdAt)}</span>
                        <span>{s.contestants.length} 位选手</span>
                      </div>
                      {firstRun?.durationMs ? (
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                          <Clock size={10.5} />
                          {(firstRun.durationMs / 1000).toFixed(0)}s
                        </span>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Right Column (flex: 1): Floating Frosted-Glass Detail Card */}
            {active && (
              <div
                key={active.id}
                className="arena-float-card-enter"
                style={{
                  flex: 1,
                  minWidth: 0,
                  minHeight: 0,
                  borderRadius: 20,
                  background: "rgba(255, 255, 255, 0.86)",
                  backdropFilter: "blur(16px)",
                  WebkitBackdropFilter: "blur(16px)",
                  border: "1px solid rgba(15, 23, 42, 0.08)",
                  boxShadow: "0 12px 36px rgba(15, 23, 42, 0.06)",
                  display: "flex",
                  flexDirection: "column",
                  overflow: "hidden",
                  animationDelay: "50ms",
                }}
              >
                {/* Detail Card Header */}
                <div
                  style={{
                    padding: "16px 20px",
                    borderBottom: "1px solid rgba(15, 23, 42, 0.06)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                    flexWrap: "wrap",
                    flexShrink: 0,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <span style={{ fontSize: 15, fontWeight: 750, color: "#18181b", letterSpacing: "-0.015em" }}>
                      比赛详情
                    </span>
                    <span style={{ fontSize: 12, color: "#71717a" }}>
                      {formatTime(active.createdAt)}
                    </span>
                    <span
                      style={{
                        fontSize: 10.5,
                        fontWeight: 650,
                        padding: "2px 8px",
                        borderRadius: 999,
                        background:
                          active.phase === "running"
                            ? "#e0f2fe"
                            : active.phase === "judging"
                              ? "#fef3c7"
                              : "rgba(24, 24, 27, 0.06)",
                        color:
                          active.phase === "running"
                            ? "#0369a1"
                            : active.phase === "judging"
                              ? "#b45309"
                              : "#52525b",
                      }}
                    >
                      {active.phase === "running"
                        ? "进行中"
                        : active.phase === "judging"
                          ? "待评分"
                          : active.phase === "revealed"
                            ? "已揭牌"
                            : active.phase}
                    </span>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    {active.phase === "revealed" && onToggleRankingExclusion && (
                      <button
                        type="button"
                        disabled={togglingExclusion}
                        onClick={() => void handleToggleActiveExclusion()}
                        style={{
                          height: 30,
                          padding: "0 11px",
                          borderRadius: 999,
                          border: active.excludeFromRanking
                            ? "1px solid rgba(217, 119, 6, 0.35)"
                            : "1px solid rgba(15, 23, 42, 0.09)",
                          background: active.excludeFromRanking ? "#fffbeb" : "rgba(255, 255, 255, 0.9)",
                          color: active.excludeFromRanking ? "#b45309" : "#52525b",
                          fontSize: 11.5,
                          fontWeight: 600,
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 5,
                          cursor: "pointer",
                        }}
                      >
                        {active.excludeFromRanking ? <Ban size={11.5} /> : <Trophy size={11.5} />}
                        <span>{active.excludeFromRanking ? "不计入评分（点击恢复）" : "不计入评分"}</span>
                      </button>
                    )}

                    {onResumeSession && (
                      <button
                        type="button"
                        onClick={() => onResumeSession(active)}
                        style={{
                          height: 30,
                          padding: "0 12px",
                          borderRadius: 999,
                          border: "1px solid #18181b",
                          background: "#18181b",
                          color: "#ffffff",
                          fontSize: 11.5,
                          fontWeight: 650,
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 4,
                          cursor: "pointer",
                        }}
                      >
                        <span>
                          {active.phase === "running"
                            ? "回到赛场"
                            : active.phase === "judging"
                              ? "继续排名"
                              : "在赛场查看"}
                        </span>
                        <ArrowUpRight size={12.5} />
                      </button>
                    )}

                    {onDeleteSession && (
                      confirmDeleteId === active.id ? (
                        <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                          <button
                            type="button"
                            disabled={deletingId === active.id}
                            onClick={() => void handleConfirmDelete(active.id)}
                            style={{
                              height: 30,
                              padding: "0 11px",
                              borderRadius: 999,
                              border: "none",
                              background: "#dc2626",
                              color: "#ffffff",
                              fontSize: 11.5,
                              fontWeight: 650,
                              cursor: "pointer",
                            }}
                          >
                            {deletingId === active.id ? "删除中…" : "确认删除?"}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            style={{
                              height: 30,
                              padding: "0 9px",
                              borderRadius: 999,
                              border: "1px solid rgba(15, 23, 42, 0.08)",
                              background: "rgba(255, 255, 255, 0.9)",
                              color: "#71717a",
                              fontSize: 11.5,
                              cursor: "pointer",
                            }}
                          >
                            取消
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(active.id)}
                          title="删除记录"
                          style={{
                            height: 30,
                            padding: "0 10px",
                            borderRadius: 999,
                            border: "1px solid rgba(15, 23, 42, 0.08)",
                            background: "rgba(255, 255, 255, 0.9)",
                            color: "#71717a",
                            fontSize: 11.5,
                            fontWeight: 600,
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 4,
                            cursor: "pointer",
                          }}
                        >
                          <Trash2 size={12} />
                          <span>删除</span>
                        </button>
                      )
                    )}
                  </div>
                </div>

                {/* Detail Card Scrollable Body */}
                <div
                  className="scroll-thin"
                  style={{
                    flex: 1,
                    minHeight: 0,
                    overflowY: "auto",
                    padding: "18px 20px 22px",
                    display: "flex",
                    flexDirection: "column",
                    gap: 14,
                  }}
                >
                  {/* Prompt Box */}
                  <div
                    style={{
                      padding: "14px 16px",
                      borderRadius: 14,
                      background: "rgba(250, 250, 250, 0.82)",
                      border: "1px solid rgba(15, 23, 42, 0.06)",
                    }}
                  >
                    <div
                      style={{
                        fontSize: 10.5,
                        fontWeight: 700,
                        color: "#71717a",
                        letterSpacing: "0.08em",
                        marginBottom: 6,
                      }}
                    >
                      赛题 PROMPT
                    </div>
                    <div style={{ fontSize: 13.5, lineHeight: 1.65, color: "#18181b" }}>
                      {active.prompt}
                    </div>
                  </div>

                  {/* Contestants & Scores */}
                  <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                    {activeContestantsWithScores.map(({ contestant: c, run, avgScore, judgeNotes }, idx) => {
                      const vendor = vendorBadgeMeta(c.engine);
                      const isWinner = topScore !== null && avgScore === topScore;
                      return (
                        <div
                          key={c.id}
                          style={{
                            padding: "14px 16px",
                            borderRadius: 16,
                            background: isWinner
                              ? "rgba(255, 255, 255, 0.96)"
                              : "rgba(255, 255, 255, 0.84)",
                            border: isWinner
                              ? "1px solid rgba(217, 119, 6, 0.34)"
                              : "1px solid rgba(15, 23, 42, 0.075)",
                            boxShadow: isWinner
                              ? "0 6px 20px rgba(217, 119, 6, 0.07)"
                              : "0 2px 10px rgba(15, 23, 42, 0.03)",
                            display: "flex",
                            flexDirection: "column",
                            gap: 10,
                          }}
                        >
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 10,
                              flexWrap: "wrap",
                            }}
                          >
                            <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                              <BotAvatar
                                bot={
                                  c.avatarShape
                                    ? {
                                        id: c.id,
                                        name: c.codename,
                                        avatarShape: c.avatarShape,
                                        avatarColor: c.avatarColor,
                                      }
                                    : avatarSourceForModel(c.model, c.codename, c.engine)
                                }
                                size={36}
                              />
                              <div style={{ minWidth: 0 }}>
                                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                                  <span style={{ fontSize: 14, fontWeight: 700, color: "#18181b" }}>
                                    {c.codename}
                                  </span>
                                  <span style={{ fontSize: 12, fontWeight: 500, color: "#71717a" }}>
                                    {cleanModelDisplayName(c.model)}
                                  </span>
                                  {c.effortLevel && (
                                    <span
                                      style={{
                                        fontSize: 10,
                                        fontWeight: 600,
                                        padding: "1px 6px",
                                        borderRadius: 999,
                                        background: "rgba(24, 24, 27, 0.06)",
                                        color: "#52525b",
                                      }}
                                    >
                                      {c.effortLevel}
                                    </span>
                                  )}
                                </div>
                                <div style={{ marginTop: 3, display: "flex", alignItems: "center", gap: 6 }}>
                                  <span
                                    style={{
                                      fontSize: 10,
                                      fontWeight: 600,
                                      padding: "1px 7px",
                                      borderRadius: 999,
                                      color: vendor.color,
                                      background: vendor.bg,
                                    }}
                                  >
                                    {vendor.label}
                                  </span>
                                  {isWinner && (
                                    <span
                                      style={{
                                        fontSize: 10,
                                        fontWeight: 700,
                                        padding: "1px 7px",
                                        borderRadius: 999,
                                        color: "#D97706",
                                        background: "rgba(217, 119, 6, 0.12)",
                                        display: "inline-flex",
                                        alignItems: "center",
                                        gap: 3,
                                      }}
                                    >
                                      <Trophy size={10} />
                                      胜出
                                    </span>
                                  )}
                                </div>
                              </div>
                            </div>

                            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                              <div style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 11.5, color: "#71717a" }}>
                                {run?.durationMs ? (
                                  <span style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                                    <Clock size={11.5} />
                                    {(run.durationMs / 1000).toFixed(1)}s
                                  </span>
                                ) : null}
                                {run?.tokens ? <span>{run.tokens} tok</span> : null}
                                {typeof run?.estimatedUsd === "number" ? (
                                  <span style={{ display: "inline-flex", alignItems: "center", gap: 2 }}>
                                    <Coins size={11.5} />${run.estimatedUsd.toFixed(4)}
                                  </span>
                                ) : null}
                              </div>

                              {avgScore !== null && (
                                <span
                                  style={{
                                    padding: "3px 10px",
                                    borderRadius: 999,
                                    background: isWinner
                                      ? "rgba(217, 119, 6, 0.12)"
                                      : "rgba(24, 24, 27, 0.06)",
                                    border: isWinner
                                      ? "1px solid rgba(217, 119, 6, 0.25)"
                                      : "1px solid rgba(15, 23, 42, 0.06)",
                                    color: isWinner ? "#B45309" : "#18181b",
                                    fontSize: 12.5,
                                    fontWeight: 800,
                                  }}
                                >
                                  #{idx + 1} · {avgScore} 分
                                </span>
                              )}
                            </div>
                          </div>

                          {judgeNotes.length > 0 && (
                            <div
                              style={{
                                fontSize: 12,
                                color: "#52525b",
                                background: "rgba(250, 250, 250, 0.85)",
                                border: "1px solid rgba(15, 23, 42, 0.05)",
                                borderRadius: 10,
                                padding: "8px 11px",
                                lineHeight: 1.5,
                              }}
                            >
                              {judgeNotes.map((n, noteIdx) => (
                                <div key={`${n.judgeId}_${noteIdx}`}>{n.comment}</div>
                              ))}
                            </div>
                          )}

                          {run?.outputText && (
                            <pre
                              className="scroll-thin"
                              style={{
                                margin: 0,
                                whiteSpace: "pre-wrap",
                                wordBreak: "break-word",
                                fontSize: 12.5,
                                lineHeight: 1.6,
                                color: "#3f3f46",
                                background: "rgba(250, 250, 250, 0.85)",
                                border: "1px solid rgba(15, 23, 42, 0.05)",
                                padding: 12,
                                borderRadius: 12,
                                maxHeight: 220,
                                overflowY: "auto",
                                fontFamily: "inherit",
                              }}
                            >
                              {run.outputText}
                            </pre>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
