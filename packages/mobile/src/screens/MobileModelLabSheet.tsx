import React, { useCallback, useEffect, useMemo, useState } from "react";
import type { AppBootstrapSnapshot } from "@3pace/shared";
import { Award, ChevronDown, ChevronUp, FlaskConical, Loader2, RefreshCw, Trophy, X } from "lucide-react";
import type {
  MobileApiClient,
  MobileModelLabLeaderboardEntry,
  MobileModelLabRun,
} from "../api.ts";
import { formatShortTime } from "../format.ts";
import { BrandLogoIcon, engineToBrand, resolveModelBrand } from "../lib/brandModels.tsx";

export interface MobileModelLabSheetProps {
  open: boolean;
  snapshot: AppBootstrapSnapshot;
  api: MobileApiClient;
  onClose: () => void;
}

function formatDuration(ms?: number): string {
  if (!ms || !Number.isFinite(ms)) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatPct(rate?: number): string {
  if (typeof rate !== "number" || !Number.isFinite(rate)) return "—";
  const pct = rate <= 1 && rate > 0 ? rate * 100 : rate;
  return `${Math.round(pct)}%`;
}

export function MobileModelLabSheet({
  open,
  snapshot,
  api,
  onClose,
}: MobileModelLabSheetProps) {
  const [tab, setTab] = useState<"runs" | "leaderboard">("runs");
  const [runs, setRuns] = useState<MobileModelLabRun[]>([]);
  const [leaderboard, setLeaderboard] = useState<MobileModelLabLeaderboardEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [fetchedRuns, fetchedBoard] = await Promise.all([
        api.fetchModelLabRuns(),
        api.fetchModelLabLeaderboard(),
      ]);
      setRuns(fetchedRuns);
      const boardItems = fetchedBoard?.entries ?? fetchedBoard?.leaderboard ?? [];
      setLeaderboard(boardItems);
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    if (open) {
      void loadData();
    }
  }, [open, loadData]);

  // Combine server leaderboard with fallback derived from runs or snapshot.modelScoreboard
  const effectiveLeaderboard = useMemo<MobileModelLabLeaderboardEntry[]>(() => {
    if (leaderboard.length > 0) return leaderboard;

    // Derive win/run stats from runs if available
    if (runs.length > 0) {
      const stats = new Map<
        string,
        {
          model: string;
          engine?: string;
          label: string;
          wins: number;
          totalRuns: number;
          totalDurationMs: number;
          scoreSum: number;
          scoreCount: number;
        }
      >();

      for (const run of runs) {
        const winnerIds = new Set(
          (run.judgeResults ?? [])
            .map((j) => j.winnerId)
            .filter((x): x is string => Boolean(x)),
        );
        const scoreByCandidate = new Map<string, number[]>();
        for (const jr of run.judgeResults ?? []) {
          for (const sc of jr.scores ?? []) {
            const arr = scoreByCandidate.get(sc.candidateId) ?? [];
            arr.push(sc.score);
            scoreByCandidate.set(sc.candidateId, arr);
          }
        }
        for (const r of run.results) {
          const key = `${r.engine}:${r.model}`;
          const cur = stats.get(key) ?? {
            model: r.model,
            engine: r.engine,
            label: r.label || r.model,
            wins: 0,
            totalRuns: 0,
            totalDurationMs: 0,
            scoreSum: 0,
            scoreCount: 0,
          };
          cur.totalRuns += 1;
          cur.totalDurationMs += r.durationMs || 0;
          if (winnerIds.has(r.id)) cur.wins += 1;
          const scList = scoreByCandidate.get(r.id) ?? [];
          for (const s of scList) {
            cur.scoreSum += s;
            cur.scoreCount += 1;
          }
          stats.set(key, cur);
        }
      }

      return Array.from(stats.values())
        .map((s) => ({
          model: s.model,
          engine: s.engine,
          label: s.label,
          wins: s.wins,
          totalRuns: s.totalRuns,
          winRate: s.totalRuns > 0 ? s.wins / s.totalRuns : 0,
          avgScore: s.scoreCount > 0 ? s.scoreSum / s.scoreCount : undefined,
          avgLatencyMs: s.totalRuns > 0 ? s.totalDurationMs / s.totalRuns : undefined,
        }))
        .sort((a, b) => (b.avgScore ?? b.winRate ?? 0) - (a.avgScore ?? a.winRate ?? 0));
    }

    // Fallback to snapshot.models benchmarks
    const bench = snapshot.models ?? [];
    return bench.slice(0, 20).map((b) => ({
      model: b.model,
      engine: b.engine,
      label: b.displayName || b.model,
      intelligence: b.aaIntelligence ?? undefined,
      coding: b.aaCoding,
      speed: b.aaSpeedTps,
    }));
  }, [leaderboard, runs, snapshot.models]);

  if (!open) return null;

  return (
    <div className="tp-sheet-backdrop" onClick={onClose} style={{ zIndex: 110 }}>
      <div
        className="tp-sheet"
        onClick={(e) => e.stopPropagation()}
        style={{ height: "86vh", maxHeight: "86vh", display: "flex", flexDirection: "column" }}
      >
        <div className="tp-sheet-handle" />

        {/* Header */}
        <div
          className="tp-hairline-b"
          style={{
            padding: "6px 16px 12px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <FlaskConical size={17} style={{ color: "var(--m-ink)" }} />
            <div>
              <div style={{ fontSize: 15.5, fontWeight: 650, color: "var(--m-ink)" }}>
                模型实验室
              </div>
              <div style={{ fontSize: 11, color: "var(--m-ink-3)" }}>
                同步桌面端盲测 PK 与模型排行
              </div>
            </div>
          </div>

          <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <button
              type="button"
              aria-label="刷新"
              disabled={loading}
              onClick={() => void loadData()}
              className="tp-tap"
              style={{
                width: 32,
                minWidth: 32,
                height: 32,
                minHeight: 32,
                borderRadius: 999,
                border: "none",
                background: "var(--m-subtle)",
                color: "var(--m-ink-2)",
              }}
            >
              {loading ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
            </button>
            <button
              type="button"
              aria-label="关闭"
              onClick={onClose}
              className="tp-tap"
              style={{
                width: 32,
                minWidth: 32,
                height: 32,
                minHeight: 32,
                borderRadius: 999,
                border: "none",
                background: "var(--m-subtle)",
                color: "var(--m-ink-2)",
              }}
            >
              <X size={15} />
            </button>
          </div>
        </div>

        {/* Segment Tabs */}
        <div style={{ padding: "10px 16px 6px", display: "flex", gap: 8 }}>
          {(
            [
              { id: "runs", label: `盲测 PK (${runs.length})` },
              { id: "leaderboard", label: `排行榜 (${effectiveLeaderboard.length})` },
            ] as const
          ).map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                style={{
                  flex: 1,
                  height: 34,
                  borderRadius: 999,
                  border: active ? "1px solid var(--m-ink)" : "1px solid var(--m-border)",
                  background: active ? "var(--m-capsule-bg)" : "var(--m-surface)",
                  color: active ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                  fontSize: 12.5,
                  fontWeight: active ? 600 : 500,
                  cursor: "pointer",
                }}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div
          className="tp-scroll-y"
          style={{
            flex: 1,
            padding: "8px 16px calc(22px + env(safe-area-inset-bottom, 0px))",
            display: "flex",
            flexDirection: "column",
            gap: 10,
          }}
        >
          {loading && runs.length === 0 && effectiveLeaderboard.length === 0 ? (
            <div
              style={{
                padding: "48px 16px",
                textAlign: "center",
                color: "var(--m-ink-3)",
                fontSize: 13,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 8,
              }}
            >
              <Loader2 size={20} className="animate-spin" />
              <span>正在加载模型实验室数据…</span>
            </div>
          ) : tab === "runs" ? (
            runs.length === 0 ? (
              <div
                style={{
                  padding: "44px 20px",
                  textAlign: "center",
                  color: "var(--m-ink-3)",
                  fontSize: 13,
                  lineHeight: 1.6,
                }}
              >
                暂无桌面端盲测 PK 记录。
                <br />
                在桌面端「模型实验室」发起一次对战后，这里会自动同步。
              </div>
            ) : (
              runs.map((run) => {
                const expanded = expandedRunId === run.id;
                const firstJudge = run.judgeResults?.[0];
                const winnerItem = firstJudge?.winnerId
                  ? run.results.find((r) => r.id === firstJudge.winnerId)
                  : null;
                return (
                  <div
                    key={run.id}
                    style={{
                      borderRadius: 16,
                      border: "0.5px solid var(--m-border)",
                      background: "var(--m-surface)",
                      overflow: "hidden",
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => setExpandedRunId(expanded ? null : run.id)}
                      style={{
                        width: "100%",
                        border: "none",
                        background: "transparent",
                        padding: "12px 13px",
                        textAlign: "left",
                        cursor: "pointer",
                        display: "flex",
                        flexDirection: "column",
                        gap: 6,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                        <div style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                          {run.domain && (
                            <span
                              style={{
                                fontSize: 10.5,
                                fontWeight: 600,
                                padding: "2px 7px",
                                borderRadius: 999,
                                background: "var(--m-subtle)",
                                color: "var(--m-ink-2)",
                              }}
                            >
                              {run.domain}
                            </span>
                          )}
                          <span style={{ fontSize: 11, color: "var(--m-ink-3)" }}>
                            {run.results.length} 个模型 · {formatShortTime(run.createdAt)}
                          </span>
                        </div>
                        {expanded ? (
                          <ChevronUp size={15} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
                        ) : (
                          <ChevronDown size={15} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
                        )}
                      </div>

                      <div
                        style={{
                          fontSize: 13.5,
                          fontWeight: 550,
                          color: "var(--m-ink)",
                          lineHeight: 1.45,
                          display: "-webkit-box",
                          WebkitLineClamp: expanded ? 12 : 2,
                          WebkitBoxOrient: "vertical",
                          overflow: "hidden",
                        }}
                      >
                        {run.prompt}
                      </div>

                      {(winnerItem || firstJudge?.winnerLabel) && (
                        <div
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 5,
                            fontSize: 11.5,
                            fontWeight: 600,
                            color: "#D97706",
                          }}
                        >
                          <Trophy size={12.5} />
                          <span>胜出：{winnerItem?.label || winnerItem?.model || firstJudge?.winnerLabel}</span>
                        </div>
                      )}
                    </button>

                    {expanded && (
                      <div
                        className="tp-hairline-t"
                        style={{
                          padding: "10px 13px 12px",
                          display: "flex",
                          flexDirection: "column",
                          gap: 8,
                          background: "var(--m-canvas)",
                        }}
                      >
                        {firstJudge?.summary && (
                          <div
                            style={{
                              padding: "8px 10px",
                              borderRadius: 10,
                              background: "rgba(217, 119, 6, 0.08)",
                              color: "var(--m-ink-2)",
                              fontSize: 12,
                              lineHeight: 1.5,
                            }}
                          >
                            <strong style={{ color: "#B45309" }}>评审总结：</strong>
                            {firstJudge.summary}
                          </div>
                        )}
                        {run.results.map((item) => {
                          const brand = engineToBrand(item.engine) ?? resolveModelBrand(item.model);
                          const isWinner = firstJudge?.winnerId === item.id;
                          const scoreObj = firstJudge?.scores?.find((s) => s.candidateId === item.id);
                          return (
                            <div
                              key={item.id}
                              style={{
                                padding: "10px 11px",
                                borderRadius: 12,
                                border: isWinner
                                  ? "1px solid rgba(217, 119, 6, 0.4)"
                                  : "0.5px solid var(--m-border)",
                                background: "var(--m-surface)",
                                display: "flex",
                                flexDirection: "column",
                                gap: 5,
                              }}
                            >
                              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                                <div style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                                  {brand && <BrandLogoIcon brand={brand} size={13} />}
                                  <span
                                    style={{
                                      fontSize: 12.5,
                                      fontWeight: 620,
                                      color: "var(--m-ink)",
                                      overflow: "hidden",
                                      textOverflow: "ellipsis",
                                      whiteSpace: "nowrap",
                                    }}
                                  >
                                    {item.label || item.model}
                                  </span>
                                  {isWinner && <Award size={13} style={{ color: "#D97706", flexShrink: 0 }} />}
                                </div>
                                <div className="tp-tabular" style={{ fontSize: 11, color: "var(--m-ink-3)", flexShrink: 0 }}>
                                  {scoreObj ? `${scoreObj.score}分 · ` : ""}
                                  {formatDuration(item.durationMs)}
                                </div>
                              </div>
                              <div
                                style={{
                                  fontSize: 12,
                                  color: item.ok ? "var(--m-ink-2)" : "#DC2626",
                                  lineHeight: 1.5,
                                  whiteSpace: "pre-wrap",
                                  maxHeight: 140,
                                  overflowY: "auto",
                                }}
                              >
                                {item.ok ? item.output.slice(0, 600) : item.error || "执行失败"}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })
            )
          ) : effectiveLeaderboard.length === 0 ? (
            <div style={{ padding: "44px 20px", textAlign: "center", color: "var(--m-ink-3)", fontSize: 13 }}>
              暂无排行榜数据
            </div>
          ) : (
            effectiveLeaderboard.map((entry, idx) => {
              const brand =
                (entry.engine ? engineToBrand(entry.engine) : null) ?? resolveModelBrand(entry.model);
              return (
                <div
                  key={`${entry.engine || "m"}-${entry.model}-${idx}`}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    padding: "11px 13px",
                    borderRadius: 15,
                    border: "0.5px solid var(--m-border)",
                    background: "var(--m-surface)",
                  }}
                >
                  <span
                    className="tp-tabular"
                    style={{
                      width: 24,
                      height: 24,
                      borderRadius: 999,
                      background:
                        idx === 0
                          ? "rgba(217, 119, 6, 0.16)"
                          : idx === 1
                            ? "rgba(113, 113, 122, 0.16)"
                            : idx === 2
                              ? "rgba(180, 83, 9, 0.14)"
                              : "var(--m-subtle)",
                      color: idx === 0 ? "#B45309" : "var(--m-ink-2)",
                      fontSize: 11.5,
                      fontWeight: 700,
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      flexShrink: 0,
                    }}
                  >
                    {idx + 1}
                  </span>
                  {brand && <BrandLogoIcon brand={brand} size={16} />}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div
                      style={{
                        fontSize: 13.5,
                        fontWeight: 600,
                        color: "var(--m-ink)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {entry.label || entry.model}
                    </div>
                    <div className="tp-tabular" style={{ fontSize: 11, color: "var(--m-ink-3)", marginTop: 2 }}>
                      {entry.totalRuns
                        ? `${entry.wins ?? 0}胜 / ${entry.totalRuns}场 · 均耗时 ${formatDuration(entry.avgLatencyMs)}`
                        : entry.intelligence !== undefined
                          ? `智能 ${entry.intelligence}${entry.coding !== undefined ? ` · 编码 ${entry.coding}` : ""}${entry.speed !== undefined ? ` · ${Math.round(entry.speed)} t/s` : ""}`
                          : entry.model}
                    </div>
                  </div>
                  <div className="tp-tabular" style={{ textAlign: "right", flexShrink: 0 }}>
                    <div style={{ fontSize: 13.5, fontWeight: 650, color: "var(--m-ink)" }}>
                      {entry.avgScore !== undefined
                        ? `${entry.avgScore.toFixed(1)}分`
                        : entry.winRate !== undefined
                          ? formatPct(entry.winRate)
                          : entry.intelligence !== undefined
                            ? `${entry.intelligence}`
                            : "—"}
                    </div>
                    <div style={{ fontSize: 10, color: "var(--m-ink-3)" }}>
                      {entry.avgScore !== undefined ? "均分" : entry.winRate !== undefined ? "胜率" : "综合"}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
