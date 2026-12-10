import React, { useEffect, useState } from "react";
import { BotAvatar } from "@3pace/ui";
import { ArrowLeft, ChevronRight, Clock, Coins, X } from "lucide-react";
import { avatarSourceForModel, vendorBadgeMeta } from "./data";
import type { ArenaSession } from "./types";

function formatTime(ts: number): string {
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function HistoryModal({
  sessions,
  onResumeSession,
  onClose,
}: {
  sessions: ArenaSession[];
  selectedSession?: ArenaSession | null;
  onSelectSession?: (s: ArenaSession | null) => void;
  onResumeSession?: (s: ArenaSession) => void;
  onClose: () => void;
}) {
  const [active, setActive] = useState<ArenaSession | null>(null);

  useEffect(() => {
    setActive(null);
  }, [sessions]);

  return (
    <div
      style={{
        position: "absolute",
        inset: 0,
        zIndex: 55,
        background: "rgba(255, 255, 255, 0.72)",
        backdropFilter: "blur(14px)",
        WebkitBackdropFilter: "blur(14px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
      }}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "min(760px, 100%)",
          maxHeight: "84vh",
          borderRadius: 22,
          background: "#ffffff",
          border: "1px solid rgba(15, 23, 42, 0.08)",
          boxShadow: "0 24px 64px rgba(15, 23, 42, 0.09), 0 2px 8px rgba(15, 23, 42, 0.03)",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
      >
        {/* Header: switches cleanly between List and Detail */}
        <div
          style={{
            padding: "18px 24px 14px",
            borderBottom: "1px solid rgba(15, 23, 42, 0.06)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
          }}
        >
          {active ? (
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <button
                type="button"
                onClick={() => setActive(null)}
                style={{
                  height: 30,
                  padding: "0 10px",
                  borderRadius: 999,
                  border: "1px solid rgba(15, 23, 42, 0.08)",
                  background: "#fafafa",
                  color: "#18181b",
                  fontSize: 12,
                  fontWeight: 600,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  cursor: "pointer",
                }}
              >
                <ArrowLeft size={13} />
                <span>返回列表</span>
              </button>
              <span style={{ fontSize: 15, fontWeight: 700, color: "#18181b" }}>比赛详情</span>
              <span style={{ fontSize: 12, color: "#a1a1aa" }}>{formatTime(active.createdAt)}</span>
            </div>
          ) : (
            <div style={{ display: "flex", alignItems: "baseline", gap: 10 }}>
              <span style={{ fontSize: 17, fontWeight: 750, letterSpacing: "-0.02em", color: "#18181b" }}>
                历史记录
              </span>
              <span style={{ fontSize: 12, color: "#a1a1aa" }}>
                {sessions.length} 场比赛
              </span>
            </div>
          )}

          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            style={{
              width: 30,
              height: 30,
              borderRadius: 999,
              border: "1px solid rgba(15, 23, 42, 0.08)",
              background: "#fafafa",
              color: "#71717a",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
            }}
          >
            <X size={14} />
          </button>
        </div>

        {/* Body: Level 1 (Match Records List) -> Click -> Level 2 (Match Detail) */}
        <div className="scroll-thin" style={{ flex: 1, overflowY: "auto", padding: "18px 24px 24px" }}>
          {!active ? (
            sessions.length === 0 ? (
              <div style={{ padding: "56px 16px", textAlign: "center", fontSize: 13.5, color: "#a1a1aa" }}>
                暂无比赛记录
              </div>
            ) : (
              <div
                style={{
                  borderRadius: 16,
                  border: "1px solid rgba(15, 23, 42, 0.07)",
                  overflow: "hidden",
                  background: "#ffffff",
                }}
              >
                {sessions.map((s, idx) => {
                  const firstRun = s.contestants[0] ? s.runs?.[s.contestants[0].id] : undefined;
                  const isRunning = s.phase === "running";
                  const isJudging = s.phase === "judging";
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => {
                        if ((isRunning || isJudging) && onResumeSession) {
                          onResumeSession(s);
                        } else {
                          setActive(s);
                        }
                      }}
                      style={{
                        width: "100%",
                        padding: "14px 16px",
                        border: "none",
                        borderTop: idx === 0 ? "none" : "1px solid rgba(15, 23, 42, 0.055)",
                        background: "#ffffff",
                        color: "#18181b",
                        textAlign: "left",
                        cursor: "pointer",
                        display: "flex",
                        alignItems: "center",
                        gap: 14,
                        transition: "background 0.14s ease",
                      }}
                      onMouseEnter={(e) => {
                        e.currentTarget.style.background = "#fafafa";
                      }}
                      onMouseLeave={(e) => {
                        e.currentTarget.style.background = "#ffffff";
                      }}
                    >
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          {isRunning ? (
                            <span style={{ fontSize: 10, fontWeight: 700, padding: "1px 7px", borderRadius: 999, background: "#e0f2fe", color: "#0369a1", flexShrink: 0 }}>
                              进行中 · 回到赛场
                            </span>
                          ) : isJudging ? (
                            <span style={{ fontSize: 10, fontWeight: 700, padding: "1px 7px", borderRadius: 999, background: "#fef3c7", color: "#b45309", flexShrink: 0 }}>
                              待评判 · 继续排名
                            </span>
                          ) : (
                            <span style={{ fontSize: 10, fontWeight: 600, padding: "1px 7px", borderRadius: 999, background: "#f4f4f5", color: "#71717a", flexShrink: 0 }}>
                              已揭牌
                            </span>
                          )}
                          <div
                            style={{
                              fontSize: 13.5,
                              fontWeight: 600,
                              color: "#18181b",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {s.prompt}
                          </div>
                        </div>
                        <div style={{ marginTop: 5, display: "flex", alignItems: "center", gap: 10, fontSize: 11.5, color: "#a1a1aa" }}>
                          <span>{formatTime(s.createdAt)}</span>
                          <span>{s.contestants.length} 位选手</span>
                          {firstRun?.durationMs ? (
                            <span style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                              <Clock size={11} />
                              {(firstRun.durationMs / 1000).toFixed(0)}s
                            </span>
                          ) : null}
                          <span
                            style={{
                              padding: "1px 7px",
                              borderRadius: 999,
                              background: "#f4f4f5",
                              color: "#52525b",
                              fontSize: 10.5,
                              fontWeight: 600,
                            }}
                          >
                            {s.phase === "judging" ? "待评分" : s.phase}
                          </span>
                        </div>
                      </div>
                      <ChevronRight size={16} style={{ color: "#a1a1aa", flexShrink: 0 }} />
                    </button>
                  );
                })}
              </div>
            )
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <div
                style={{
                  padding: 15,
                  borderRadius: 16,
                  background: "#fafafa",
                  border: "1px solid rgba(15, 23, 42, 0.06)",
                }}
              >
                <div style={{ fontSize: 11, fontWeight: 650, color: "#a1a1aa", letterSpacing: "0.06em", marginBottom: 6 }}>
                  赛题 PROMPT
                </div>
                <div style={{ fontSize: 13.5, lineHeight: 1.65, color: "#18181b" }}>{active.prompt}</div>
              </div>

              {active.contestants.map((c) => {
                const run = active.runs?.[c.id];
                const vendor = vendorBadgeMeta(c.engine);
                return (
                  <div
                    key={c.id}
                    style={{
                      padding: 15,
                      borderRadius: 16,
                      background: "#ffffff",
                      border: "1px solid rgba(15, 23, 42, 0.08)",
                      display: "flex",
                      flexDirection: "column",
                      gap: 10,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                        <BotAvatar
                          bot={
                            c.avatarShape
                              ? { id: c.id, name: c.codename, avatarShape: c.avatarShape, avatarColor: c.avatarColor }
                              : avatarSourceForModel(c.model, c.codename, c.engine)
                          }
                          size={34}
                        />
                        <div>
                          <div style={{ fontSize: 14, fontWeight: 700, color: "#18181b" }}>
                            {c.codename}
                            <span style={{ fontSize: 12, fontWeight: 500, color: "#a1a1aa", marginLeft: 6 }}>
                              {c.model}
                            </span>
                          </div>
                          <span style={{ fontSize: 10, fontWeight: 600, padding: "1px 7px", borderRadius: 999, color: vendor.color, background: vendor.bg }}>
                            {vendor.label}
                          </span>
                        </div>
                      </div>

                      <div style={{ display: "flex", alignItems: "center", gap: 12, fontSize: 11.5, color: "#a1a1aa" }}>
                        {run?.durationMs ? (
                          <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                            <Clock size={12} />
                            {(run.durationMs / 1000).toFixed(1)}s
                          </span>
                        ) : null}
                        {run?.tokens ? <span>{run.tokens} tok</span> : null}
                        {typeof run?.estimatedUsd === "number" ? (
                          <span style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                            <Coins size={12} />${run.estimatedUsd.toFixed(4)}
                          </span>
                        ) : null}
                      </div>
                    </div>

                    {run?.outputText && (
                      <pre
                        style={{
                          whiteSpace: "pre-wrap",
                          wordBreak: "break-word",
                          fontSize: 12.5,
                          lineHeight: 1.6,
                          color: "#3f3f46",
                          background: "#fafafa",
                          border: "1px solid rgba(15, 23, 42, 0.05)",
                          padding: 13,
                          borderRadius: 12,
                          maxHeight: 240,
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
          )}
        </div>
      </div>
    </div>
  );
}
