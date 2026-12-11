import React, { useEffect, useMemo, useRef, useState } from "react";
import { BrandLogo } from "../../studio/BrandLogo.tsx";
import type { ArenaV2Session } from "@3pace/shared";
import {
  AlertTriangle,
  ArrowLeft,
  Ban,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Code2,
  Crown,
  Eye,
  Gavel,
  Loader2,
  LogOut,
  Maximize2,
  Minimize2,
  Play,
  RotateCcw,
  Sparkles,
  Square,
  Terminal,
  Trophy,
  User,
  Workflow,
  X,
  XCircle,
} from "lucide-react";
import {
  abandonArenaSession,
  approveArenaContestant,
  cleanModelDisplayName,
  createArenaSession,
  fetchArenaSession,
  formatEffortShortLabel,
  resolveBrandSlug,
  revealArenaSession,
  setArenaSessionRankingExclusion,
  stopArenaContestant,
  submitArenaHumanScores,
  verifySolveCode,
  WORK_MODE_OPTIONS,
} from "./data";
import type { ArenaMode, EffortLevel, SolveChallengeItem, SolveRoundRecord } from "./types";

function formatDuration(ms?: number): string {
  if (!ms || ms <= 0) return "";
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatClock(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/** Inject a lightweight runtime error trap into previewHtml so broken JS code is caught immediately */
function injectPreviewErrorTrap(html: string, contestantId: string): string {
  const trap = `<script>(function(){
    function report(msg){ try{ parent.postMessage({__arenaPreviewError:true,cid:${JSON.stringify(contestantId)},msg:String(msg)}, "*"); }catch(e){} }
    window.addEventListener("error", function(e){ report(e.message || "Runtime error"); });
    window.addEventListener("unhandledrejection", function(e){ report((e.reason && e.reason.message) || e.reason || "Unhandled rejection"); });
  })();</script>`;
  if (/<head[^>]*>/i.test(html)) {
    return html.replace(/<head[^>]*>/i, (m) => `${m}${trap}`);
  }
  return `${trap}${html}`;
}

interface ContestantSolveState {
  currentRound: number;
  status: "idle" | "running_model" | "verifying" | "passed" | "failed_max";
  rounds: SolveRoundRecord[];
  latestOutput: string;
}

export function ArenaLiveStage({
  initialSession,
  arenaMode,
  solveChallenge,
  solveMaxRounds = 5,
  mountedRepoPath,
  customVerifyCmd,
  onSessionUpdated,
  onSessionAbandoned,
  onBackToSetup,
  onExitToLobby,
}: {
  initialSession: ArenaV2Session;
  arenaMode: ArenaMode;
  solveChallenge?: SolveChallengeItem | null;
  solveMaxRounds?: number;
  mountedRepoPath?: string;
  customVerifyCmd?: string;
  onSessionUpdated?: (session: ArenaV2Session) => void;
  onSessionAbandoned?: (sessionId: string) => void;
  onBackToSetup: () => void;
  onExitToLobby?: () => void;
}) {
  const [session, setSession] = useState<ArenaV2Session>(initialSession);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [humanRanking, setHumanRanking] = useState<string[]>([]);
  const [dragCardId, setDragCardId] = useState<string | null>(null);
  const [dropCardId, setDropCardId] = useState<string | null>(null);
  const [solveStates, setSolveStates] = useState<Record<string, ContestantSolveState>>({});
  const [manualSolveVerdicts, setManualSolveVerdicts] = useState<Record<string, "pass" | "fail">>({});
  const [previewErrors, setPreviewErrors] = useState<Record<string, string[]>>({});
  const [viewTabs, setViewTabs] = useState<Record<string, "output" | "preview" | "diff">>({});
  const [stepsCollapsed, setStepsCollapsed] = useState<Record<string, boolean>>({});
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [excludeFromRanking, setExcludeFromRanking] = useState<boolean>(
    Boolean(initialSession.excludeFromRanking),
  );
  const [confirmAbandon, setConfirmAbandon] = useState(false);

  const verifiedRound1Ref = useRef<Set<string>>(new Set());
  const retrySessionIdsRef = useRef<Set<string>>(new Set());
  const cancelledRef = useRef(false);

  const isRevealed = session.phase === "revealed";
  const hasAutoVerifier = arenaMode === "solve" && Boolean(solveChallenge?.id || mountedRepoPath?.trim());

  useEffect(() => {
    cancelledRef.current = false;
    return () => {
      cancelledRef.current = true;
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setExpandedId(null);
    };
    const onMsg = (e: MessageEvent) => {
      const d = e.data as { __arenaPreviewError?: boolean; cid?: string; msg?: string } | null;
      if (d?.__arenaPreviewError && d.cid && d.msg) {
        setPreviewErrors((prev) => {
          const cur = prev[d.cid!] ?? [];
          if (cur.includes(d.msg!)) return prev;
          return { ...prev, [d.cid!]: [...cur.slice(-3), d.msg!] };
        });
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("message", onMsg);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("message", onMsg);
    };
  }, []);

  const hasActiveRuns = useMemo(() => {
    const baseRunning = session.contestants.some((c) => {
      const st = session.runs[c.id]?.status;
      return !st || st === "pending" || st === "running" || st === "awaiting_approval";
    });
    const solveRetrying = Object.values(solveStates).some(
      (s) => s.status === "running_model" || s.status === "verifying",
    );
    return baseRunning || solveRetrying;
  }, [session, solveStates]);

  const hasActiveJudges = useMemo(
    () =>
      arenaMode === "comprehensive" &&
      session.judges.some((j) => {
        if (j.kind !== "ai") return false;
        const st = session.judgeStatuses[j.id];
        return st === "pending" || st === "judging";
      }),
    [session, arenaMode],
  );

  // Poll main Arena session while active
  useEffect(() => {
    if (isRevealed && !hasActiveRuns && !hasActiveJudges) return;
    const timer = window.setInterval(async () => {
      const fresh = await fetchArenaSession(session.id);
      if (fresh && !cancelledRef.current) {
        setSession(fresh);
        onSessionUpdated?.(fresh);
      }
    }, 1100);
    return () => window.clearInterval(timer);
  }, [session.id, isRevealed, hasActiveRuns, hasActiveJudges, onSessionUpdated]);

  useEffect(() => {
    if (!hasActiveRuns) return;
    const t = window.setInterval(() => setNowMs(Date.now()), 500);
    return () => window.clearInterval(t);
  }, [hasActiveRuns]);

  // Auto-open Preview tab when a frontend HTML deliverable completes!
  useEffect(() => {
    setViewTabs((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const c of session.contestants) {
        if (next[c.id]) continue;
        const run = session.runs[c.id];
        if (run?.status === "done" && run.previewHtml) {
          next[c.id] = "preview";
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [session]);

  // Real Multi-Round Iterative Verify-and-Retry Loop for 攻坚解题 mode!
  useEffect(() => {
    if (!hasAutoVerifier) return;
    for (const c of session.contestants) {
      const run = session.runs[c.id];
      if (!run || run.status !== "done" || verifiedRound1Ref.current.has(c.id)) continue;
      verifiedRound1Ref.current.add(c.id);

      const runMultiRoundLoop = async () => {
        let round = 1;
        let currentOutput = run.outputText || "";
        const rounds: SolveRoundRecord[] = [];

        while (!cancelledRef.current && round <= solveMaxRounds) {
          setSolveStates((prev) => ({
            ...prev,
            [c.id]: { currentRound: round, status: "verifying", rounds: [...rounds], latestOutput: currentOutput },
          }));

          const vRes = await verifySolveCode({
            challengeId: solveChallenge?.id,
            codeOutput: currentOutput,
            repoPath: mountedRepoPath?.trim() || undefined,
            verifyCommand: customVerifyCmd?.trim() || solveChallenge?.verifyCommand,
          });

          if (cancelledRef.current) return;

          rounds.push({
            round,
            passed: vRes.passed,
            passCount: vRes.passCount,
            failCount: vRes.failCount,
            durationMs: vRes.durationMs,
            outputText: currentOutput,
            stdout: vRes.stdout,
            stderr: vRes.stderr || vRes.error || "",
          });

          if (vRes.passed) {
            setSolveStates((prev) => ({
              ...prev,
              [c.id]: { currentRound: round, status: "passed", rounds: [...rounds], latestOutput: currentOutput },
            }));
            return;
          }

          if (round >= solveMaxRounds) {
            setSolveStates((prev) => ({
              ...prev,
              [c.id]: { currentRound: round, status: "failed_max", rounds: [...rounds], latestOutput: currentOutput },
            }));
            return;
          }

          // Failed -> automatically launch next round feeding real test failure stderr/stdout back!
          const nextRound = round + 1;
          setSolveStates((prev) => ({
            ...prev,
            [c.id]: { currentRound: nextRound, status: "running_model", rounds: [...rounds], latestOutput: currentOutput },
          }));

          const retryPrompt = [
            session.prompt,
            `\n\n--- 第 ${round} 轮自动化测试未通过（通过 ${vRes.passCount} / 失败 ${vRes.failCount}）---`,
            `以下是真实测试命令的报错输出，请直接修复问题并输出完整更新后的 ${solveChallenge?.targetFile || "solution.mjs"} 代码块：\n`,
            "```text",
            `${vRes.stdout}\n${vRes.stderr}`.trim().slice(0, 2600),
            "```",
          ].join("\n");

          const retryRes = await createArenaSession({
            prompt: retryPrompt,
            mediaKind: "code",
            contestants: [
              {
                ...c,
                id: `${c.id}_r${nextRound}`,
              },
            ],
            judges: [],
          });

          if (!retryRes.ok || !retryRes.session) {
            setSolveStates((prev) => ({
              ...prev,
              [c.id]: { currentRound: nextRound, status: "failed_max", rounds: [...rounds], latestOutput: currentOutput },
            }));
            return;
          }

          // Poll retry session until done (max 90s per round)
          const retrySessionId = retryRes.session.id;
          retrySessionIdsRef.current.add(retrySessionId);
          const retryCid = `${c.id}_r${nextRound}`;
          const deadline = Date.now() + 90_000;
          let retryOutput = "";
          while (!cancelledRef.current && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 1200));
            const polled = await fetchArenaSession(retrySessionId);
            const rRun = polled?.runs[retryCid];
            if (rRun && (rRun.status === "done" || rRun.status === "failed")) {
              retryOutput = rRun.outputText || "";
              break;
            }
          }

          currentOutput = retryOutput || currentOutput;
          round = nextRound;
        }
      };

      void runMultiRoundLoop();
    }
  }, [session, hasAutoVerifier, solveChallenge, solveMaxRounds, mountedRepoPath, customVerifyCmd]);

  const humanJudge = useMemo(
    () => (arenaMode === "comprehensive" ? session.judges.find((j) => j.kind === "human") ?? null : null),
    [session.judges, arenaMode],
  );

  const humanAlreadyScored = useMemo(() => {
    if (!humanJudge) return false;
    return session.scores.some((s) => s.judgeId === humanJudge.id);
  }, [humanJudge, session.scores]);

  const contestantAvgScores = useMemo(() => {
    const map = new Map<string, { avg: number; count: number }>();
    for (const c of session.contestants) {
      const list = session.scores.filter((s) => s.contestantId === c.id);
      if (list.length > 0) {
        const avg = list.reduce((sum, s) => sum + s.score, 0) / list.length;
        map.set(c.id, { avg, count: list.length });
      }
    }
    return map;
  }, [session]);

  const rankedContestants = useMemo(() => {
    return [...session.contestants].sort((a, b) => {
      if (arenaMode === "solve") {
        const sa = solveStates[a.id];
        const sb = solveStates[b.id];
        const aPass = sa ? sa.status === "passed" : manualSolveVerdicts[a.id] === "pass";
        const bPass = sb ? sb.status === "passed" : manualSolveVerdicts[b.id] === "pass";
        if (aPass !== bPass) return bPass ? 1 : -1;
        if (aPass && bPass && sa && sb && sa.currentRound !== sb.currentRound) {
          return sa.currentRound - sb.currentRound;
        }
        return (session.runs[a.id]?.durationMs ?? 9e9) - (session.runs[b.id]?.durationMs ?? 9e9);
      }
      const aAvg = contestantAvgScores.get(a.id)?.avg ?? -1;
      const bAvg = contestantAvgScores.get(b.id)?.avg ?? -1;
      if (bAvg !== aAvg) return bAvg - aAvg;
      const aRank = humanRanking.indexOf(a.id);
      const bRank = humanRanking.indexOf(b.id);
      if (aRank !== -1 && bRank !== -1) return aRank - bRank;
      if (aRank !== -1) return -1;
      if (bRank !== -1) return 1;
      return (session.runs[a.id]?.durationMs ?? 9e9) - (session.runs[b.id]?.durationMs ?? 9e9);
    });
  }, [session, arenaMode, solveStates, manualSolveVerdicts, contestantAvgScores, humanRanking]);

  const winnerId = isRevealed && rankedContestants.length > 1 ? rankedContestants[0]!.id : null;

  // Simplified 1-Click Ranking:
  // - 2 contestants: clicking one immediately ranks [#1 = clicked, #2 = other]
  // - 3..6 contestants: clicking N-1th automatically fills the last remaining contestant as #N!
  const handleRankPick = (cid: string) => {
    if (isRevealed) return;
    const allIds = session.contestants.map((c) => c.id);
    if (allIds.length === 2) {
      const other = allIds.find((id) => id !== cid)!;
      setHumanRanking((prev) => (prev[0] === cid ? [] : [cid, other]));
      return;
    }
    setHumanRanking((prev) => {
      if (prev.includes(cid)) {
        return prev.filter((id) => id !== cid);
      }
      const next = [...prev, cid];
      const remaining = allIds.filter((id) => !next.includes(id));
      if (remaining.length === 1) {
        return [...next, remaining[0]!];
      }
      return next;
    });
  };

  // Direct card-to-card drag swap!
  const handleCardSwapDrop = (targetCid: string) => {
    if (!dragCardId || dragCardId === targetCid) {
      setDragCardId(null);
      setDropCardId(null);
      return;
    }
    const allIds = session.contestants.map((c) => c.id);
    setHumanRanking((prev) => {
      const base = prev.length === allIds.length ? [...prev] : [...allIds];
      const i = base.indexOf(dragCardId);
      const j = base.indexOf(targetCid);
      if (i === -1 || j === -1) return prev;
      [base[i], base[j]] = [base[j]!, base[i]!];
      return base;
    });
    setDragCardId(null);
    setDropCardId(null);
  };

  const handleStop = async (contestantId: string) => {
    setBusyAction(`stop_${contestantId}`);
    const res = await stopArenaContestant(session.id, contestantId);
    setBusyAction(null);
    if (res.ok && res.session) {
      setSession(res.session);
      onSessionUpdated?.(res.session);
    } else if (res.error) {
      setErrorBanner(res.error);
    }
  };

  const handleApprove = async (contestantId: string) => {
    setBusyAction(`approve_${contestantId}`);
    const res = await approveArenaContestant(session.id, contestantId);
    setBusyAction(null);
    if (res.ok && res.session) {
      setSession(res.session);
      onSessionUpdated?.(res.session);
    } else if (res.error) {
      setErrorBanner(res.error);
    }
  };

  const handleAbandonMatch = async () => {
    setErrorBanner(null);
    setBusyAction("abandon");
    cancelledRef.current = true;
    const retryIds = Array.from(retrySessionIdsRef.current);
    retrySessionIdsRef.current.clear();
    await Promise.all([
      abandonArenaSession(session.id),
      ...retryIds.map((rid) => abandonArenaSession(rid)),
    ]);
    setBusyAction(null);
    setConfirmAbandon(false);
    if (onSessionAbandoned) {
      onSessionAbandoned(session.id);
    } else {
      onBackToSetup();
    }
  };

  const handleToggleRankingExclusion = async () => {
    const next = !excludeFromRanking;
    setExcludeFromRanking(next);
    if (!isRevealed) return;
    setErrorBanner(null);
    // Optimistic instant update so toggling never feels sluggish
    const optimisticSession: ArenaV2Session = { ...session, excludeFromRanking: next };
    setSession(optimisticSession);
    onSessionUpdated?.(optimisticSession);
    const res = await setArenaSessionRankingExclusion(session.id, next);
    if (res.ok && res.session) {
      setSession(res.session);
      setExcludeFromRanking(Boolean(res.session.excludeFromRanking));
      onSessionUpdated?.(res.session);
    } else {
      setExcludeFromRanking(!next);
      setSession(session);
      onSessionUpdated?.(session);
      setErrorBanner(res.error || "更新计分状态失败");
    }
  };

  const handleSubmitAndReveal = async () => {
    setErrorBanner(null);
    setBusyAction("reveal");

    if (arenaMode === "comprehensive" && humanJudge && !humanAlreadyScored && humanRanking.length > 0) {
      const remaining = session.contestants.map((c) => c.id).filter((id) => !humanRanking.includes(id));
      const fullOrder = [...humanRanking, ...remaining];
      const n = fullOrder.length;
      const scores = fullOrder.map((cid, idx) => {
        const score = n === 1 ? 10 : Number((10 - (idx * 4) / Math.max(1, n - 1)).toFixed(1));
        return { contestantId: cid, score, comment: `人工排序第 ${idx + 1} 名` };
      });
      const res = await submitArenaHumanScores(session.id, scores, {
        revealNow: true,
        excludeFromRanking,
      });
      setBusyAction(null);
      if (res.ok && res.session) {
        setSession(res.session);
        setExcludeFromRanking(Boolean(res.session.excludeFromRanking));
        onSessionUpdated?.(res.session);
      } else {
        setErrorBanner(res.error || "提交排名失败");
      }
      return;
    }

    const res = await revealArenaSession(session.id, { excludeFromRanking });
    setBusyAction(null);
    if (res.ok && res.session) {
      setSession(res.session);
      setExcludeFromRanking(Boolean(res.session.excludeFromRanking));
      onSessionUpdated?.(res.session);
    } else {
      setErrorBanner(res.error || "揭牌失败");
    }
  };

  const phaseStep = isRevealed ? 3 : hasActiveRuns ? 1 : 2;
  const elapsedMs = Math.max(0, (hasActiveRuns ? nowMs : session.updatedAt) - session.createdAt);
  const count = session.contestants.length;
  const displayedContestants = expandedId
    ? session.contestants.filter((c) => c.id === expandedId)
    : session.contestants;

  const gridTemplateColumns = useMemo(() => {
    if (expandedId || displayedContestants.length === 1) return "minmax(0, 860px)";
    if (displayedContestants.length === 2 || displayedContestants.length === 4) return "repeat(2, minmax(0, 1fr))";
    return "repeat(3, minmax(0, 1fr))";
  }, [expandedId, displayedContestants.length]);

  const cardMaxHeight =
    expandedId || displayedContestants.length <= 3 ? "calc(100vh - 250px)" : "calc(50vh - 135px)";

  return (
    <div
      onClick={() => {
        if (expandedId) setExpandedId(null);
      }}
      style={{
        position: "relative",
        zIndex: 14,
        flex: 1,
        display: "flex",
        flexDirection: "column",
        height: "100%",
        minHeight: 0,
      }}
    >
      {/* Floating Top Bar (3-column alignment) */}
      <header
        style={{
          position: "absolute",
          top: 18,
          left: 24,
          right: 24,
          zIndex: 25,
          display: "grid",
          gridTemplateColumns: "1fr auto 1fr",
          alignItems: "center",
          gap: 12,
          pointerEvents: "none",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8, justifySelf: "start", pointerEvents: "auto" }}>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onBackToSetup();
            }}
            className="stage-pill-btn"
          >
            <ArrowLeft size={14} />
            <span>{hasActiveRuns ? "后台运行并返回" : "返回大厅"}</span>
          </button>

          {!isRevealed && (
            confirmAbandon ? (
              <div
                onClick={(e) => e.stopPropagation()}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  padding: "3px 4px 3px 10px",
                  borderRadius: 999,
                  background: "rgba(254, 242, 242, 0.96)",
                  border: "1px solid rgba(220, 38, 38, 0.28)",
                  backdropFilter: "blur(12px)",
                  WebkitBackdropFilter: "blur(12px)",
                }}
              >
                <span style={{ fontSize: 11.5, fontWeight: 600, color: "#b91c1c" }}>不保存记录？</span>
                <button
                  type="button"
                  disabled={busyAction === "abandon"}
                  onClick={() => void handleAbandonMatch()}
                  style={{
                    height: 28,
                    padding: "0 11px",
                    borderRadius: 999,
                    border: "none",
                    background: "#dc2626",
                    color: "#ffffff",
                    fontSize: 11.5,
                    fontWeight: 650,
                    cursor: "pointer",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                  }}
                >
                  {busyAction === "abandon" && <Loader2 size={11} className="spin" />}
                  <span>确认放弃</span>
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmAbandon(false)}
                  aria-label="取消放弃"
                  style={{
                    width: 26,
                    height: 26,
                    borderRadius: 999,
                    border: "none",
                    background: "rgba(255, 255, 255, 0.85)",
                    color: "#71717a",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    cursor: "pointer",
                  }}
                >
                  <X size={12} />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setConfirmAbandon(true);
                }}
                className="stage-pill-btn is-danger"
                title="中止全部选手并放弃本场比赛（不计入历史与排名）"
              >
                <X size={13.5} />
                <span>放弃比赛</span>
              </button>
            )
          )}
        </div>

        <div
          style={{
            justifySelf: "center",
            pointerEvents: "auto",
            display: "inline-flex",
            alignItems: "center",
            gap: 3,
            padding: 3,
            borderRadius: 999,
            background: "rgba(244, 244, 245, 0.88)",
            backdropFilter: "blur(14px)",
            WebkitBackdropFilter: "blur(14px)",
            border: "1px solid rgba(15, 23, 42, 0.06)",
            boxShadow: "0 4px 16px rgba(15, 23, 42, 0.04)",
          }}
        >
          {[
            { step: 1, label: arenaMode === "solve" ? `多轮攻坚 (≤${solveMaxRounds}轮)` : "盲测作答" },
            { step: 2, label: arenaMode === "solve" ? "验收结算" : "盲测排名" },
            { step: 3, label: "揭牌结算" },
          ].map((item) => {
            const active = phaseStep === item.step;
            const done = phaseStep > item.step;
            return (
              <span
                key={item.step}
                style={{
                  height: 28,
                  padding: "0 12px",
                  borderRadius: 999,
                  background: active ? "#ffffff" : "transparent",
                  color: active ? "#18181b" : done ? "#52525b" : "#a1a1aa",
                  boxShadow: active ? "0 1px 3px rgba(15, 23, 42, 0.08)" : "none",
                  fontSize: 12,
                  fontWeight: active ? 650 : 500,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                }}
              >
                {done && <Check size={11} style={{ color: "#10b981" }} />}
                {item.label}
              </span>
            );
          })}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, justifySelf: "end", pointerEvents: "auto" }}>
          <span
            style={{
              height: 36,
              padding: "0 13px",
              borderRadius: 999,
              background: "rgba(255, 255, 255, 0.9)",
              backdropFilter: "blur(12px)",
              WebkitBackdropFilter: "blur(12px)",
              border: "1px solid rgba(15, 23, 42, 0.08)",
              fontSize: 12,
              fontWeight: 600,
              color: "#52525b",
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              fontVariantNumeric: "tabular-nums",
            }}
          >
            <Clock size={12.5} style={{ color: "#a1a1aa" }} />
            <span>{formatClock(elapsedMs)}</span>
          </span>
        </div>
      </header>

      {/* Upper Quiet Prompt + Judges */}
      <section
        style={{
          position: "relative",
          zIndex: 20,
          paddingTop: 66,
          paddingLeft: 24,
          paddingRight: 24,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 7,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 8, flexWrap: "wrap" }}>
          <div
            style={{
              maxWidth: 580,
              padding: "5px 14px",
              borderRadius: 999,
              background: "rgba(255, 255, 255, 0.9)",
              backdropFilter: "blur(12px)",
              WebkitBackdropFilter: "blur(12px)",
              border: "1px solid rgba(15, 23, 42, 0.07)",
              fontSize: 12,
              color: "#3f3f46",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
            title={session.prompt}
          >
            {solveChallenge ? solveChallenge.title : session.prompt}
          </div>

          {arenaMode === "comprehensive" && session.judges.length > 0 && (
            <div style={{ display: "inline-flex", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
              <Gavel size={11} style={{ color: "#a1a1aa" }} />
              {session.judges.map((j) => {
                const st = session.judgeStatuses[j.id];
                const isJudging = j.kind === "ai" && (st === "judging" || (st === "pending" && !hasActiveRuns));
                const isDone = st === "done" || (j.kind === "human" && humanAlreadyScored);
                const slug = j.kind === "ai" && j.model ? resolveBrandSlug(j.model, j.engine) : null;
                return (
                  <span
                    key={j.id}
                    style={{
                      height: 25,
                      padding: "0 8px 0 6px",
                      borderRadius: 999,
                      background: "rgba(255, 255, 255, 0.92)",
                      border: "1px solid rgba(15, 23, 42, 0.08)",
                      fontSize: 11,
                      fontWeight: 600,
                      color: "#18181b",
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 5,
                    }}
                  >
                    {j.kind === "human" ? (
                      <User size={10} />
                    ) : (
                      <BrandLogo slug={slug!} name={j.codename} size={13} iconSize={11} bare />
                    )}
                    <span>{j.kind === "human" ? "我" : cleanModelDisplayName(j.model || j.codename)}</span>
                    {isJudging && <Loader2 size={10} className="spin" style={{ color: "#71717a" }} />}
                    {isDone && <Check size={10} style={{ color: "#10b981" }} />}
                  </span>
                );
              })}
            </div>
          )}
        </div>

        {errorBanner && (
          <div
            style={{
              padding: "5px 14px",
              borderRadius: 999,
              background: "#fef2f2",
              border: "1px solid rgba(220, 38, 38, 0.18)",
              color: "#b91c1c",
              fontSize: 11.5,
            }}
          >
            {errorBanner}
          </div>
        )}
      </section>

      {/* Main All-On-One-Page Native Hot Bubble Grid */}
      <main
        style={{
          flex: 1,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: "14px 24px 104px",
        }}
      >
        <div
          style={{
            display: "grid",
            gridTemplateColumns,
            justifyContent: expandedId || displayedContestants.length === 1 ? "center" : "stretch",
            gap: count >= 4 ? 14 : 16,
            width: "100%",
            maxWidth: 1380,
          }}
        >
          {displayedContestants.map((c) => {
            const slotIdx = session.contestants.findIndex((item) => item.id === c.id) + 1;
            const run = session.runs[c.id];
            const solveSt = solveStates[c.id];
            const status = run?.status ?? "pending";
            const isBaseRunning = status === "pending" || status === "running";
            const isSolveRunning = solveSt?.status === "running_model" || solveSt?.status === "verifying";
            const isRunning = isBaseRunning || isSolveRunning;
            const isApproval = status === "awaiting_approval";
            const isWinner = winnerId === c.id;
            const isExpanded = expandedId === c.id;
            const slug = resolveBrandSlug(c.model, c.engine);
            const cleanName = cleanModelDisplayName(c.model);
            const effortLabel = formatEffortShortLabel(c.effortLevel as EffortLevel | undefined, c);
            const scoresForC = session.scores.filter((s) => s.contestantId === c.id);
            const manualVerdict = manualSolveVerdicts[c.id];
            const activeTab = viewTabs[c.id] ?? "output";
            const pickedRankIdx = humanRanking.indexOf(c.id);
            const pickedRank = pickedRankIdx >= 0 ? pickedRankIdx + 1 : null;
            const nextRankNum = humanRanking.length + 1;
            const isStepsCollapsed = stepsCollapsed[c.id] ?? (!isRunning && Boolean(run?.outputText));
            const steps = run?.stepsLog ?? [];
            const runtimeErrs = previewErrors[c.id] ?? [];
            const workModeLabel = c.useSystemPrompt
              ? WORK_MODE_OPTIONS.find((w) => w.value === c.workflow?.workMode)?.label ?? "自动"
              : null;

            const canDragCard = arenaMode === "comprehensive" && !isRevealed && !isRunning && count > 1;
            const isDropHighlight = dropCardId === c.id && dragCardId && dragCardId !== c.id;

            const bubbleClass = isApproval
              ? "arena-bot-bubble-approval"
              : isRunning
                ? "arena-bot-bubble-live"
                : `arena-bot-bubble ${isWinner || pickedRank === 1 ? "is-winner" : ""}`;

            return (
              <div
                key={c.id}
                draggable={canDragCard}
                onDragStart={() => {
                  if (canDragCard) setDragCardId(c.id);
                }}
                onDragOver={(e) => {
                  if (!canDragCard || !dragCardId) return;
                  e.preventDefault();
                  if (dropCardId !== c.id) setDropCardId(c.id);
                }}
                onDrop={(e) => {
                  if (!canDragCard) return;
                  e.preventDefault();
                  handleCardSwapDrop(c.id);
                }}
                onDragEnd={() => {
                  setDragCardId(null);
                  setDropCardId(null);
                }}
                onClick={(e) => e.stopPropagation()}
                className={bubbleClass}
                style={{
                  display: "flex",
                  flexDirection: "column",
                  overflow: "hidden",
                  minHeight: count >= 4 && !isExpanded ? 260 : 380,
                  maxHeight: cardMaxHeight,
                  outline: isDropHighlight ? "2px dashed #18181b" : "none",
                }}
              >
                {/* Hot Bubble Header */}
                <div
                  style={{
                    padding: "10px 14px",
                    borderBottom: "1px solid rgba(15, 23, 42, 0.055)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    cursor: canDragCard ? "grab" : "default",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0 }}>
                    <span
                      style={{
                        height: 23,
                        padding: "0 8px",
                        borderRadius: 999,
                        background: isWinner || pickedRank === 1 ? "#18181b" : "#f4f4f5",
                        color: isWinner || pickedRank === 1 ? "#ffffff" : "#18181b",
                        fontSize: 11.5,
                        fontWeight: 700,
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 4,
                        flexShrink: 0,
                      }}
                    >
                      {(isWinner || pickedRank === 1) && <Crown size={10.5} />}
                      <span>{pickedRank && !isRevealed ? `第${pickedRank} · #${slotIdx}` : `#${slotIdx}`}</span>
                    </span>

                    {isRevealed ? (
                      <div
                        className="reveal-flip-in"
                        style={{ display: "inline-flex", alignItems: "center", gap: 5, minWidth: 0 }}
                      >
                        <BrandLogo slug={slug} name={cleanName} size={14} iconSize={12} bare />
                        <span
                          style={{
                            fontSize: 12.5,
                            fontWeight: 650,
                            color: "#18181b",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {cleanName}
                        </span>
                        <span style={{ fontSize: 10.5, color: "#a1a1aa", flexShrink: 0 }}>· {effortLabel}</span>
                      </div>
                    ) : (
                      <span style={{ fontSize: 12, fontWeight: 550, color: "#71717a", whiteSpace: "nowrap" }}>
                        匿名盲测
                      </span>
                    )}

                    {c.useSystemPrompt && (
                      <span
                        style={{
                          fontSize: 10,
                          fontWeight: 600,
                          padding: "1px 7px",
                          borderRadius: 999,
                          background: "#f4f4f5",
                          color: "#52525b",
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 3,
                          flexShrink: 0,
                        }}
                      >
                        <Workflow size={9.5} />
                        {workModeLabel}
                      </span>
                    )}
                  </div>

                  {/* Right Metrics + Controls */}
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                    {runtimeErrs.length > 0 && (
                      <span
                        title={runtimeErrs.join("\n")}
                        style={{
                          height: 20,
                          padding: "0 7px",
                          borderRadius: 999,
                          background: "#fef2f2",
                          border: "1px solid rgba(220, 38, 38, 0.22)",
                          color: "#dc2626",
                          fontSize: 10,
                          fontWeight: 650,
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 3,
                        }}
                      >
                        <AlertTriangle size={10} />
                        运行报错 ({runtimeErrs.length})
                      </span>
                    )}

                    {(run?.previewHtml || run?.codeDiff) && (
                      <div style={{ display: "inline-flex", gap: 2, padding: 2, borderRadius: 999, background: "#f4f4f5" }}>
                        <button
                          type="button"
                          onClick={() => setViewTabs((p) => ({ ...p, [c.id]: "output" }))}
                          style={{
                            height: 20,
                            padding: "0 7px",
                            borderRadius: 999,
                            border: "none",
                            background: activeTab === "output" ? "#ffffff" : "transparent",
                            color: activeTab === "output" ? "#18181b" : "#71717a",
                            fontSize: 10,
                            fontWeight: 600,
                            cursor: "pointer",
                          }}
                        >
                          代码
                        </button>
                        {run.previewHtml && (
                          <button
                            type="button"
                            onClick={() => setViewTabs((p) => ({ ...p, [c.id]: "preview" }))}
                            style={{
                              height: 20,
                              padding: "0 7px",
                              borderRadius: 999,
                              border: "none",
                              background: activeTab === "preview" ? "#ffffff" : "transparent",
                              color: activeTab === "preview" ? "#18181b" : "#71717a",
                              fontSize: 10,
                              fontWeight: 600,
                              cursor: "pointer",
                            }}
                          >
                            实跑预览
                          </button>
                        )}
                        {run.codeDiff && (
                          <button
                            type="button"
                            onClick={() => setViewTabs((p) => ({ ...p, [c.id]: "diff" }))}
                            style={{
                              height: 20,
                              padding: "0 7px",
                              borderRadius: 999,
                              border: "none",
                              background: activeTab === "diff" ? "#ffffff" : "transparent",
                              color: activeTab === "diff" ? "#18181b" : "#71717a",
                              fontSize: 10,
                              fontWeight: 600,
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 3,
                              cursor: "pointer",
                            }}
                          >
                            <Code2 size={9.5} />
                            Diff
                          </button>
                        )}
                      </div>
                    )}

                    {isRunning ? (
                      <>
                        <span style={{ fontSize: 10.5, color: "#0284c7", fontWeight: 600, display: "inline-flex", alignItems: "center", gap: 4 }}>
                          {solveSt?.status === "verifying"
                            ? `第${solveSt.currentRound}轮测试…`
                            : solveSt?.status === "running_model"
                              ? `第${solveSt.currentRound}轮修复…`
                              : <span className="thinking-dots"><i /><i /><i /></span>}
                        </span>
                        {isBaseRunning && (
                          <button
                            type="button"
                            onClick={() => void handleStop(c.id)}
                            disabled={busyAction === `stop_${c.id}`}
                            style={{
                              height: 21,
                              padding: "0 7px",
                              borderRadius: 999,
                              border: "1px solid rgba(220, 38, 38, 0.2)",
                              background: "#fef2f2",
                              color: "#dc2626",
                              fontSize: 10,
                              fontWeight: 600,
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 3,
                              cursor: "pointer",
                            }}
                          >
                            <Square size={7.5} fill="currentColor" />
                            停止
                          </button>
                        )}
                      </>
                    ) : isApproval ? (
                      <button
                        type="button"
                        onClick={() => void handleApprove(c.id)}
                        disabled={busyAction === `approve_${c.id}`}
                        style={{
                          height: 22,
                          padding: "0 9px",
                          borderRadius: 999,
                          border: "none",
                          background: "#d97706",
                          color: "#ffffff",
                          fontSize: 10.5,
                          fontWeight: 650,
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 3,
                          cursor: "pointer",
                        }}
                      >
                        <Play size={8} fill="currentColor" />
                        批准
                      </button>
                    ) : solveSt?.status === "passed" ? (
                      <span
                        style={{
                          fontSize: 10.5,
                          fontWeight: 700,
                          color: "#047857",
                          background: "#ecfdf5",
                          padding: "2px 8px",
                          borderRadius: 999,
                        }}
                      >
                        ✓ {solveSt.currentRound} 轮通关
                      </span>
                    ) : solveSt?.status === "failed_max" ? (
                      <span
                        style={{
                          fontSize: 10.5,
                          fontWeight: 700,
                          color: "#b91c1c",
                          background: "#fef2f2",
                          padding: "2px 8px",
                          borderRadius: 999,
                        }}
                      >
                        ✕ {solveMaxRounds} 轮未过
                      </span>
                    ) : status === "done" ? (
                      <span style={{ fontSize: 10.5, color: "#a1a1aa", fontVariantNumeric: "tabular-nums" }}>
                        {formatDuration(run?.durationMs)}
                        {run?.tokens ? ` · ${run.tokens}t` : ""}
                      </span>
                    ) : status === "failed" ? (
                      <span style={{ fontSize: 10.5, fontWeight: 600, color: "#dc2626" }}>失败</span>
                    ) : null}

                    {count > 1 && (
                      <button
                        type="button"
                        onClick={() => setExpandedId(isExpanded ? null : c.id)}
                        title={isExpanded ? "恢复同屏" : "放大细看"}
                        style={{
                          width: 22,
                          height: 22,
                          borderRadius: 999,
                          border: "none",
                          background: "transparent",
                          color: "#a1a1aa",
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          cursor: "pointer",
                        }}
                      >
                        {isExpanded ? <Minimize2 size={11.5} /> : <Maximize2 size={11.5} />}
                      </button>
                    )}
                  </div>
                </div>

                {/* Hot Bubble Body */}
                <div
                  className="scroll-thin"
                  style={{ flex: 1, overflowY: "auto", padding: "12px 15px", display: "flex", flexDirection: "column", gap: 10 }}
                >
                  {/* Multi-Round Real Test Execution Log (攻坚解题) */}
                  {solveSt && solveSt.rounds.length > 0 && (
                    <div
                      style={{
                        borderRadius: 12,
                        background: "#fafafa",
                        border: "1px solid rgba(15, 23, 42, 0.06)",
                        padding: "8px 10px",
                        display: "flex",
                        flexDirection: "column",
                        gap: 6,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 11, fontWeight: 650, color: "#52525b" }}>
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                          <Terminal size={11.5} />
                          实跑测试记录
                        </span>
                        <span style={{ color: "#a1a1aa", fontWeight: 500 }}>
                          {solveSt.currentRound} / {solveMaxRounds} 轮
                        </span>
                      </div>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
                        {solveSt.rounds.map((r) => (
                          <span
                            key={r.round}
                            title={r.stderr || r.stdout}
                            style={{
                              fontSize: 10.5,
                              fontWeight: 600,
                              padding: "2px 8px",
                              borderRadius: 999,
                              background: r.passed ? "#ecfdf5" : "#fef2f2",
                              color: r.passed ? "#047857" : "#b91c1c",
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 4,
                            }}
                          >
                            {r.passed ? <Check size={10} /> : <XCircle size={10} />}
                            第{r.round}轮 · {r.passCount}/{r.passCount + r.failCount}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Workflow & Subtask Trajectory Panel */}
                  {steps.length > 0 && (
                    <div
                      style={{
                        borderRadius: 12,
                        background: "#fafafa",
                        border: "1px solid rgba(15, 23, 42, 0.06)",
                        overflow: "hidden",
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => setStepsCollapsed((p) => ({ ...p, [c.id]: !isStepsCollapsed }))}
                        style={{
                          width: "100%",
                          padding: "7px 10px",
                          border: "none",
                          background: "transparent",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 6,
                          cursor: "pointer",
                          fontSize: 11,
                          fontWeight: 600,
                          color: "#52525b",
                        }}
                      >
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                          {isStepsCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                          <span>工作流与子任务轨迹</span>
                          <span style={{ color: "#a1a1aa", fontWeight: 500 }}>
                            {steps.filter((s) => s.status === "done").length}/{steps.length}
                          </span>
                        </span>
                      </button>

                      {!isStepsCollapsed && (
                        <div
                          style={{
                            borderTop: "1px solid rgba(15, 23, 42, 0.05)",
                            padding: "6px 10px 8px",
                            display: "flex",
                            flexDirection: "column",
                            gap: 5,
                          }}
                        >
                          {steps.map((st) => (
                            <div key={st.id} style={{ display: "flex", alignItems: "flex-start", gap: 7, fontSize: 11.5 }}>
                              <span style={{ marginTop: 2, flexShrink: 0 }}>
                                {st.status === "running" ? (
                                  <Loader2 size={11} className="spin" style={{ color: "#0284c7" }} />
                                ) : st.status === "done" ? (
                                  <Check size={11} style={{ color: "#10b981" }} />
                                ) : (
                                  <XCircle size={11} style={{ color: "#dc2626" }} />
                                )}
                              </span>
                              <div style={{ minWidth: 0, flex: 1 }}>
                                <div style={{ color: "#18181b", fontWeight: 550 }}>{st.label}</div>
                                {st.detail && <div style={{ fontSize: 10.5, color: "#71717a" }}>{st.detail}</div>}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Runnable Frontend Preview / Diff / Output */}
                  {activeTab === "preview" && run?.previewHtml ? (
                    <iframe
                      title={`${c.codename} preview`}
                      sandbox="allow-scripts"
                      srcDoc={injectPreviewErrorTrap(run.previewHtml, c.id)}
                      style={{
                        width: "100%",
                        height: isExpanded ? 420 : 260,
                        border: "1px solid rgba(15, 23, 42, 0.08)",
                        borderRadius: 12,
                        background: "#ffffff",
                      }}
                    />
                  ) : activeTab === "diff" && run?.codeDiff ? (
                    <pre
                      style={{
                        fontSize: 11.5,
                        lineHeight: 1.55,
                        color: "#18181b",
                        fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                        whiteSpace: "pre-wrap",
                        wordBreak: "break-word",
                      }}
                    >
                      {run.codeDiff}
                    </pre>
                  ) : (solveSt?.latestOutput || run?.outputText) ? (
                    <div
                      style={{
                        fontSize: 13,
                        lineHeight: 1.65,
                        color: "#18181b",
                        whiteSpace: "pre-wrap",
                        wordBreak: "break-word",
                      }}
                    >
                      {solveSt?.latestOutput || run?.outputText}
                    </div>
                  ) : isRunning ? (
                    <div
                      style={{
                        padding: "32px 0",
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "center",
                        gap: 8,
                        color: "#a1a1aa",
                        fontSize: 12,
                      }}
                    >
                      <Loader2 size={16} className="spin" />
                      <span>#{slotIdx} 正在思考与执行…</span>
                    </div>
                  ) : run?.error ? (
                    <div style={{ fontSize: 12, color: "#dc2626", lineHeight: 1.5 }}>{run.error}</div>
                  ) : (
                    <div style={{ fontSize: 12, color: "#a1a1aa" }}>暂无输出</div>
                  )}
                </div>

                {/* Hot Bubble Footer */}
                {!isRunning && (
                  <div
                    style={{
                      padding: "9px 14px",
                      borderTop: "1px solid rgba(15, 23, 42, 0.05)",
                      background: "rgba(250, 250, 250, 0.72)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      flexWrap: "wrap",
                    }}
                  >
                    {arenaMode === "solve" ? (
                      hasAutoVerifier && solveSt ? (
                        <span style={{ fontSize: 11, color: solveSt.status === "passed" ? "#047857" : "#b91c1c", fontWeight: 600 }}>
                          {solveSt.status === "passed"
                            ? `自动验收通过（共 ${solveSt.currentRound} 轮）`
                            : `已跑满 ${solveMaxRounds} 轮仍未全部通过`}
                        </span>
                      ) : (
                        <>
                          <span style={{ fontSize: 11, color: "#a1a1aa" }}>手动验收</span>
                          <div style={{ display: "inline-flex", gap: 6 }}>
                            <button
                              type="button"
                              onClick={() => setManualSolveVerdicts((p) => ({ ...p, [c.id]: "pass" }))}
                              style={{
                                height: 24,
                                padding: "0 10px",
                                borderRadius: 999,
                                border: manualVerdict === "pass" ? "1px solid #059669" : "1px solid rgba(15, 23, 42, 0.1)",
                                background: manualVerdict === "pass" ? "#ecfdf5" : "#ffffff",
                                color: manualVerdict === "pass" ? "#047857" : "#71717a",
                                fontSize: 11,
                                fontWeight: 650,
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 4,
                                cursor: "pointer",
                              }}
                            >
                              <CheckCircle2 size={11.5} />
                              通过
                            </button>
                            <button
                              type="button"
                              onClick={() => setManualSolveVerdicts((p) => ({ ...p, [c.id]: "fail" }))}
                              style={{
                                height: 24,
                                padding: "0 10px",
                                borderRadius: 999,
                                border: manualVerdict === "fail" ? "1px solid #dc2626" : "1px solid rgba(15, 23, 42, 0.1)",
                                background: manualVerdict === "fail" ? "#fef2f2" : "#ffffff",
                                color: manualVerdict === "fail" ? "#b91c1c" : "#71717a",
                                fontSize: 11,
                                fontWeight: 650,
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 4,
                                cursor: "pointer",
                              }}
                            >
                              <XCircle size={11.5} />
                              未通过
                            </button>
                          </div>
                        </>
                      )
                    ) : (
                      <>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                          {scoresForC.map((sc) => {
                            const judge = session.judges.find((j) => j.id === sc.judgeId);
                            const jSlug =
                              judge?.kind === "ai" && judge.model
                                ? resolveBrandSlug(judge.model, judge.engine)
                                : null;
                            return (
                              <span
                                key={`${sc.judgeId}_${sc.contestantId}`}
                                title={sc.comment || undefined}
                                style={{
                                  height: 22,
                                  padding: "0 8px",
                                  borderRadius: 999,
                                  background: "#ffffff",
                                  border: "1px solid rgba(15, 23, 42, 0.07)",
                                  fontSize: 10.5,
                                  fontWeight: 600,
                                  color: "#18181b",
                                  display: "inline-flex",
                                  alignItems: "center",
                                  gap: 4,
                                }}
                              >
                                {jSlug ? (
                                  <BrandLogo slug={jSlug} name={judge?.codename ?? "AI"} size={11} iconSize={10} bare />
                                ) : (
                                  <Sparkles size={9.5} />
                                )}
                                <span>
                                  {judge?.kind === "human"
                                    ? sc.comment || `${sc.score}分`
                                    : `${cleanModelDisplayName(judge?.model || "AI")} ${sc.score.toFixed(1)}`}
                                </span>
                              </span>
                            );
                          })}
                        </div>

                        {/* Simplified 1-Click Ranking (2 players: 选 TA 胜出; 3+ players: auto-fill last!) */}
                        {humanJudge && !humanAlreadyScored && !isRevealed && count > 1 && (
                          <button
                            type="button"
                            onClick={() => handleRankPick(c.id)}
                            style={{
                              height: 26,
                              padding: "0 12px",
                              borderRadius: 999,
                              border: pickedRank ? "1px solid #18181b" : "1px solid rgba(15, 23, 42, 0.12)",
                              background: pickedRank === 1 ? "#18181b" : pickedRank ? "#f4f4f5" : "#ffffff",
                              color: pickedRank === 1 ? "#ffffff" : "#18181b",
                              fontSize: 11.5,
                              fontWeight: 650,
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 4,
                              cursor: "pointer",
                              marginLeft: "auto",
                            }}
                          >
                            {pickedRank === 1 && <Crown size={11} />}
                            <span>
                              {count === 2
                                ? pickedRank === 1
                                  ? "已选胜出"
                                  : pickedRank === 2
                                    ? "第 2 名"
                                    : "选 TA 胜出"
                                : pickedRank
                                  ? `第 ${pickedRank} 名`
                                  : `选为第 ${nextRankNum}`}
                            </span>
                          </button>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </main>

      {/* Bottom Floating Action Capsule */}
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          position: "absolute",
          left: "50%",
          bottom: 20,
          transform: "translateX(-50%)",
          zIndex: 25,
          display: "flex",
          alignItems: "center",
          gap: 10,
          padding: "6px 7px 6px 14px",
          borderRadius: 999,
          background: "rgba(255, 255, 255, 0.88)",
          backdropFilter: "blur(16px)",
          WebkitBackdropFilter: "blur(16px)",
          border: "1px solid rgba(15, 23, 42, 0.09)",
          boxShadow: "0 12px 34px rgba(15, 23, 42, 0.08), 0 2px 6px rgba(15, 23, 42, 0.03)",
          maxWidth: "calc(100% - 32px)",
        }}
      >
        {!isRevealed ? (
          <>
            <span style={{ fontSize: 12, color: "#71717a", whiteSpace: "nowrap" }}>
              {hasActiveRuns
                ? arenaMode === "solve"
                  ? `多轮自动测试攻坚中（最多 ${solveMaxRounds} 轮）…`
                  : `已洗牌匿名 · ${count} 位选手同屏作答中…`
                : arenaMode === "solve"
                  ? "测试全部完成，可揭牌查看通关轮数"
                  : humanRanking.length > 0
                    ? "已排好顺位（可直接互拖卡片微调）"
                    : count === 2
                      ? "点任意卡片「选 TA 胜出」即可揭牌"
                      : count > 2
                        ? "点选前几名（最后一名自动补位）或互拖卡片"
                        : "作答完成，可立即揭牌"}
            </span>

            <button
              type="button"
              onClick={() => void handleToggleRankingExclusion()}
              title={excludeFromRanking ? "本场仅保留在历史记录中，不计入模型排名" : "本场结果将计入模型排名，点击可改为不计入评分"}
              style={{
                height: 30,
                padding: "0 11px",
                borderRadius: 999,
                border: excludeFromRanking
                  ? "1px solid rgba(217, 119, 6, 0.38)"
                  : "1px solid rgba(15, 23, 42, 0.1)",
                background: excludeFromRanking ? "#fffbeb" : "rgba(255, 255, 255, 0.9)",
                color: excludeFromRanking ? "#b45309" : "#52525b",
                fontSize: 11.5,
                fontWeight: 600,
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                cursor: "pointer",
                whiteSpace: "nowrap",
                flexShrink: 0,
              }}
            >
              {excludeFromRanking ? <Ban size={11.5} /> : <Trophy size={11.5} />}
              <span>{excludeFromRanking ? "不计入评分" : "计入模型排名"}</span>
            </button>

            <button
              type="button"
              disabled={busyAction === "reveal"}
              onClick={() => void handleSubmitAndReveal()}
              style={{
                height: 32,
                padding: "0 15px",
                borderRadius: 999,
                border: "none",
                background: hasActiveRuns ? "#f4f4f5" : "#18181b",
                color: hasActiveRuns ? "#71717a" : "#ffffff",
                fontSize: 12,
                fontWeight: 650,
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                cursor: "pointer",
                whiteSpace: "nowrap",
                flexShrink: 0,
              }}
            >
              {busyAction === "reveal" ? <Loader2 size={12.5} className="spin" /> : <Eye size={13} />}
              <span>
                {arenaMode === "solve"
                  ? "揭牌查看轮数"
                  : humanRanking.length > 0 && !humanAlreadyScored
                    ? "确认并揭牌"
                    : "立即揭牌"}
              </span>
            </button>
          </>
        ) : (
          <>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 6, overflowX: "auto" }}>
              {rankedContestants.map((c, idx) => {
                const slug = resolveBrandSlug(c.model, c.engine);
                const cleanName = cleanModelDisplayName(c.model);
                const solveSt = solveStates[c.id];
                return (
                  <span
                    key={c.id}
                    style={{
                      height: 28,
                      padding: "0 10px",
                      borderRadius: 999,
                      background: idx === 0 ? "#18181b" : "#f4f4f5",
                      color: idx === 0 ? "#ffffff" : "#18181b",
                      fontSize: 11.5,
                      fontWeight: 600,
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 5,
                      whiteSpace: "nowrap",
                    }}
                  >
                    <span style={{ opacity: 0.7 }}>第{idx + 1}</span>
                    <span
                      style={{
                        width: 16,
                        height: 16,
                        borderRadius: 999,
                        background: idx === 0 ? "#ffffff" : "transparent",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        flexShrink: 0,
                      }}
                    >
                      <BrandLogo slug={slug} name={cleanName} size={13} iconSize={11} bare />
                    </span>
                    <span>{cleanName}</span>
                    {arenaMode === "solve" && solveSt && (
                      <span
                        style={{
                          fontSize: 10,
                          fontWeight: 700,
                          color: solveSt.status === "passed" ? "#34d399" : "#f87171",
                        }}
                      >
                        {solveSt.status === "passed" ? `${solveSt.currentRound}轮过` : "未过"}
                      </span>
                    )}
                  </span>
                );
              })}
            </div>

            <button
              type="button"
              disabled={busyAction === "ranking_exclusion"}
              onClick={() => void handleToggleRankingExclusion()}
              title={excludeFromRanking ? "当前未计入模型排名，点击恢复计入" : "当前已计入模型排名，点击改为不计入评分"}
              style={{
                height: 30,
                padding: "0 11px",
                borderRadius: 999,
                border: excludeFromRanking
                  ? "1px solid rgba(217, 119, 6, 0.38)"
                  : "1px solid rgba(15, 23, 42, 0.1)",
                background: excludeFromRanking ? "#fffbeb" : "rgba(255, 255, 255, 0.9)",
                color: excludeFromRanking ? "#b45309" : "#52525b",
                fontSize: 11.5,
                fontWeight: 600,
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                cursor: "pointer",
                whiteSpace: "nowrap",
                flexShrink: 0,
              }}
            >
              {busyAction === "ranking_exclusion" ? (
                <Loader2 size={11.5} className="spin" />
              ) : excludeFromRanking ? (
                <Ban size={11.5} />
              ) : (
                <Trophy size={11.5} />
              )}
              <span>{excludeFromRanking ? "不计入评分" : "计入模型排名"}</span>
            </button>

            <button
              type="button"
              onClick={onBackToSetup}
              style={{
                height: 32,
                padding: "0 15px",
                borderRadius: 999,
                border: "none",
                background: "#18181b",
                color: "#ffffff",
                fontSize: 12,
                fontWeight: 650,
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                cursor: "pointer",
                whiteSpace: "nowrap",
                flexShrink: 0,
              }}
            >
              <RotateCcw size={12} />
              <span>再来一局</span>
            </button>

            <button
              type="button"
              onClick={onExitToLobby ?? onBackToSetup}
              style={{
                height: 32,
                padding: "0 14px",
                borderRadius: 999,
                border: "1px solid rgba(15, 23, 42, 0.14)",
                background: "rgba(255, 255, 255, 0.95)",
                color: "#18181b",
                fontSize: 12,
                fontWeight: 650,
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                cursor: "pointer",
                whiteSpace: "nowrap",
                flexShrink: 0,
              }}
            >
              <LogOut size={12} />
              <span>退出比赛</span>
            </button>
          </>
        )}
      </div>
    </div>
  );
}
