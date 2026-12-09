import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AiEngineId,
  AppBootstrapSnapshot,
  ArenaContestantRunState,
  ArenaContestantSpec,
  ArenaV2Session,
  EngineAccountStatus,
} from "@3pace/shared";
import { BotAvatar } from "@3pace/ui";
import {
  Award,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  Cpu,
  Crown,
  Eye,
  FlaskConical,
  Footprints,
  History,
  Layers,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Swords,
  Trophy,
  X,
} from "lucide-react";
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

type LabTab = "leaderboard" | "routing" | "arena" | "replays";
type ArenaWizardStep = 1 | 2 | 3;
type LeaderboardDomain = "all" | "coding" | "design" | "research";
type VerdictChoice = "A" | "tie" | "B";

const DOMAIN_PILLS: ReadonlyArray<{
  id: LeaderboardDomain;
  label: string;
  placeholder: string;
}> = [
  { id: "all", label: "全能", placeholder: "输入题目发起 1v1 盲评，例如：对比两种状态管理方案的取舍…" },
  { id: "coding", label: "编码", placeholder: "输入编码题，例如：写一个带并发限流与重试的 TypeScript 请求队列…" },
  { id: "design", label: "设计", placeholder: "输入设计题，例如：设计一个极简黑白风格的移动端音频播放器布局…" },
  { id: "research", label: "调研", placeholder: "输入调研题，例如：深度对比 SQLite WAL 与 DuckDB 在端侧分析的场景…" },
];

const MASKED_SLOTS = [
  {
    codename: "选手 A",
    avatarShape: "squircle:horizon",
    avatarColor: "blue",
  },
  {
    codename: "选手 B",
    avatarShape: "hexagon:split",
    avatarColor: "coral",
  },
] as const;

interface RankedModelRow {
  key: string;
  model: string;
  engine?: string;
  label: string;
  elo: number;
  wins: number;
  losses: number;
  draws: number;
  totalRuns: number;
  winRate: number;
  avgLatencyMs?: number;
  avgScore?: number;
}

function formatDuration(ms?: number | null): string {
  if (!ms || !Number.isFinite(ms)) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatTokens(tokens?: number | null): string {
  if (!tokens || !Number.isFinite(tokens) || tokens <= 0) return "—";
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(1)}k`;
  return `${Math.round(tokens)}`;
}

function formatPct(rate?: number): string {
  if (typeof rate !== "number" || !Number.isFinite(rate)) return "—";
  const pct = rate <= 1 && rate >= 0 ? rate * 100 : rate;
  return `${Math.round(Math.max(0, Math.min(100, pct)))}%`;
}

function normalizeDomainBucket(raw?: string | null): LeaderboardDomain {
  const s = String(raw ?? "").toLowerCase();
  if (!s || s === "overall" || s === "all") return "all";
  if (s.includes("code") || s.includes("coding") || s.includes("backend") || s.includes("debug") || s.includes("mobile")) {
    return "coding";
  }
  if (s.includes("design") || s.includes("frontend") || s.includes("ui") || s.includes("image")) {
    return "design";
  }
  if (s.includes("research") || s.includes("docs") || s.includes("doc") || s.includes("analysis")) {
    return "research";
  }
  return "all";
}

function resolveSessionWinnerSide(session: ArenaV2Session): VerdictChoice | null {
  const cA = session.contestants[0];
  const cB = session.contestants[1];
  if (!cA || !cB || !session.scores?.length) return null;
  const scoresA = session.scores.filter((s) => s.contestantId === cA.id).map((s) => s.score);
  const scoresB = session.scores.filter((s) => s.contestantId === cB.id).map((s) => s.score);
  if (scoresA.length === 0 || scoresB.length === 0) return null;
  const avgA = scoresA.reduce((a, b) => a + b, 0) / scoresA.length;
  const avgB = scoresB.reduce((a, b) => a + b, 0) / scoresB.length;
  if (Math.abs(avgA - avgB) < 0.25) return "tie";
  return avgA > avgB ? "A" : "B";
}

function collectAvailableModels(
  engines: EngineAccountStatus[],
  snapshot: AppBootstrapSnapshot,
): Array<{ engine: AiEngineId; model: string; label: string }> {
  const pool: Array<{ engine: AiEngineId; model: string; label: string }> = [];
  const seen = new Set<string>();

  const pushCandidate = (engine: AiEngineId, model: string, label?: string) => {
    const cleanModel = model.trim();
    if (!cleanModel) return;
    const key = `${engine}:${cleanModel}`;
    if (seen.has(key)) return;
    seen.add(key);
    pool.push({ engine, model: cleanModel, label: label?.trim() || cleanModel });
  };

  for (const eng of engines) {
    if (!eng.available && !eng.cliInstalled && !eng.apiKeyConfigured) continue;
    if (eng.defaultModel) {
      pushCandidate(eng.engine, eng.defaultModel, eng.defaultModelLabel || eng.defaultModel);
    }
    for (const m of eng.models ?? []) {
      pushCandidate(eng.engine, m.id, m.label);
    }
  }

  for (const bot of snapshot.bots) {
    if (bot.isRemoteFriendBot) continue;
    if (bot.engine && bot.model) {
      pushCandidate(bot.engine, bot.model, bot.model);
    }
  }

  return pool;
}

function pickTwoContestants(
  engines: EngineAccountStatus[],
  snapshot: AppBootstrapSnapshot,
): Array<{ engine: AiEngineId; model: string; label: string }> {
  const pool = collectAvailableModels(engines, snapshot);
  if (pool.length === 0) return [];
  if (pool.length === 1) return [pool[0]!, pool[0]!];

  const first = pool[0]!;
  const diffEngine = pool.find((p) => p.engine !== first.engine);
  return [first, diffEngine ?? pool[1]!];
}

export function MobileModelLabSheet({
  open,
  snapshot,
  api,
  onClose,
}: MobileModelLabSheetProps) {
  const [tab, setTab] = useState<LabTab>("leaderboard");
  const [arenaStep, setArenaStep] = useState<ArenaWizardStep>(1);
  const [domain, setDomain] = useState<LeaderboardDomain>("all");
  const [sessions, setSessions] = useState<ArenaV2Session[]>([]);
  const [runs, setRuns] = useState<MobileModelLabRun[]>([]);
  const [leaderboard, setLeaderboard] = useState<MobileModelLabLeaderboardEntry[]>([]);
  const [engines, setEngines] = useState<EngineAccountStatus[]>([]);
  const [loading, setLoading] = useState(false);

  // Arena 3-step wizard state
  const [selectedContestants, setSelectedContestants] = useState<
    Array<{ engine: AiEngineId; model: string; label: string }>
  >([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [activeSide, setActiveSide] = useState<"A" | "B">("A");
  const [promptDraft, setPromptDraft] = useState("");
  const [launching, setLaunching] = useState(false);
  const [voting, setVoting] = useState(false);
  const [arenaError, setArenaError] = useState<string | null>(null);
  const [localVerdicts, setLocalVerdicts] = useState<Record<string, VerdictChoice>>({});

  // Replay expand state
  const [expandedReplayId, setExpandedReplayId] = useState<string | null>(null);

  // Touch swipe tracking for A/B output toggle
  const swipeStartXRef = useRef<number | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [fetchedSessions, fetchedRuns, fetchedBoard, fetchedEngines] = await Promise.all([
        api.fetchArenaSessions(),
        api.fetchModelLabRuns(),
        api.fetchModelLabLeaderboard(),
        api.fetchEngines(),
      ]);
      const sortedSessions = [...fetchedSessions].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
      setSessions(sortedSessions);
      setRuns(fetchedRuns);
      setLeaderboard(fetchedBoard?.entries ?? fetchedBoard?.leaderboard ?? []);
      setEngines(fetchedEngines);
      setActiveSessionId((cur) => cur ?? sortedSessions[0]?.id ?? null);
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    if (open) {
      void loadData();
    }
  }, [open, loadData]);

  const activeSession = useMemo<ArenaV2Session | null>(() => {
    if (activeSessionId) {
      const found = sessions.find((s) => s.id === activeSessionId);
      if (found) return found;
    }
    return sessions[0] ?? null;
  }, [sessions, activeSessionId]);

  // Poll active arena session while contestants are running
  useEffect(() => {
    if (!open || !activeSession) return;
    if (activeSession.phase === "revealed") return;
    const contestantRuns = Object.values(activeSession.runs ?? {});
    const stillWorking =
      activeSession.phase === "running" ||
      contestantRuns.some((r) => r.status === "pending" || r.status === "running");
    if (!stillWorking) return;

    const timer = window.setInterval(() => {
      void api.fetchArenaSession(activeSession.id).then((fresh) => {
        if (!fresh) return;
        setSessions((prev) => prev.map((s) => (s.id === fresh.id ? fresh : s)));
      });
    }, 2400);
    return () => window.clearInterval(timer);
  }, [open, activeSession, api]);

  const availablePool = useMemo(() => collectAvailableModels(engines, snapshot), [engines, snapshot]);
  const availablePair = useMemo(() => pickTwoContestants(engines, snapshot), [engines, snapshot]);

  useEffect(() => {
    if (selectedContestants.length < 2 && availablePair.length >= 2) {
      setSelectedContestants([availablePair[0]!, availablePair[1]!]);
    }
  }, [availablePair, selectedContestants.length]);

  const effectivePair = selectedContestants.length >= 2 ? selectedContestants.slice(0, 2) : availablePair;

  const handleToggleContestantPick = (item: { engine: AiEngineId; model: string; label: string }) => {
    setSelectedContestants((prev) => {
      const key = `${item.engine}:${item.model}`;
      const existsIdx = prev.findIndex((p) => `${p.engine}:${p.model}` === key);
      if (existsIdx >= 0) {
        return prev.filter((_, i) => i !== existsIdx);
      }
      if (prev.length >= 2) {
        return [prev[1]!, item];
      }
      return [...prev, item];
    });
  };

  const handleLaunchBlindMatch = async () => {
    const cleanPrompt = promptDraft.trim();
    if (!cleanPrompt || launching) return;
    if (effectivePair.length < 2) {
      setArenaError("请先在第 1 步选择至少 2 位参赛模型选手。");
      return;
    }

    setLaunching(true);
    setArenaError(null);
    try {
      const shuffled =
        Math.random() < 0.5 ? [effectivePair[0]!, effectivePair[1]!] : [effectivePair[1]!, effectivePair[0]!];
      const contestants: ArenaContestantSpec[] = shuffled.map((pick, idx) => ({
        id: `contestant_${idx === 0 ? "a" : "b"}_${Date.now()}`,
        codename: MASKED_SLOTS[idx]!.codename,
        avatarColor: MASKED_SLOTS[idx]!.avatarColor,
        avatarShape: MASKED_SLOTS[idx]!.avatarShape,
        engine: pick.engine,
        model: pick.model,
        effortLevel: "medium",
        useSystemPrompt: false,
      }));
      const res = await api.createArenaSession({
        prompt: cleanPrompt,
        mediaKind: "auto",
        contestants,
        judges: [
          {
            id: "judge_human_mobile",
            codename: snapshot.me.name || "我",
            avatarColor: "black",
            avatarShape: "circle",
            kind: "human",
          },
        ],
      });
      if (!res.ok || !res.session) {
        setArenaError(res.error || "发起 1v1 盲评失败，请重试");
        return;
      }
      // Immediately persist started match into 历史记录 & enter Step 3 (比赛现场)
      setSessions((prev) => [res.session!, ...prev.filter((s) => s.id !== res.session!.id)]);
      setActiveSessionId(res.session.id);
      setActiveSide("A");
      setPromptDraft("");
      setArenaStep(3);
    } catch {
      setArenaError("网络连接失败，无法发起盲评");
    } finally {
      setLaunching(false);
    }
  };

  const handleVerdictVote = async (choice: VerdictChoice) => {
    if (!activeSession || voting) return;
    const cA = activeSession.contestants[0];
    const cB = activeSession.contestants[1];
    if (!cA || !cB) return;

    setVoting(true);
    setArenaError(null);
    setLocalVerdicts((prev) => ({ ...prev, [activeSession.id]: choice }));
    try {
      const scoreA = choice === "A" ? 9.5 : choice === "tie" ? 8.0 : 6.5;
      const scoreB = choice === "B" ? 9.5 : choice === "tie" ? 8.0 : 6.5;
      const comment =
        choice === "A" ? "移动端盲评裁决：A 胜" : choice === "B" ? "移动端盲评裁决：B 胜" : "移动端盲评裁决：平局";
      const scored = await api.submitArenaHumanScores(activeSession.id, [
        { contestantId: cA.id, score: scoreA, comment },
        { contestantId: cB.id, score: scoreB, comment },
      ]);
      if (scored.session) {
        setSessions((prev) => prev.map((s) => (s.id === scored.session!.id ? scored.session! : s)));
      }
      const revealed = await api.revealArenaSession(activeSession.id);
      if (revealed.session) {
        setSessions((prev) => prev.map((s) => (s.id === revealed.session!.id ? revealed.session! : s)));
      }
      void api.fetchModelLabLeaderboard().then((board) => {
        if (board) setLeaderboard(board.entries ?? board.leaderboard ?? []);
      });
    } catch {
      setArenaError("提交投票失败，请稍后重试");
    } finally {
      setVoting(false);
    }
  };

  const handleRevealOnly = async () => {
    if (!activeSession || voting) return;
    setVoting(true);
    setArenaError(null);
    try {
      const revealed = await api.revealArenaSession(activeSession.id);
      if (revealed.session) {
        setSessions((prev) => prev.map((s) => (s.id === revealed.session!.id ? revealed.session! : s)));
      }
    } finally {
      setVoting(false);
    }
  };

  // Compute domain-aware ELO rankings (combining server leaderboard, sessions, runs, and benchmark fallback)
  const rankedModels = useMemo<RankedModelRow[]>(() => {
    const map = new Map<
      string,
      {
        model: string;
        engine?: string;
        label: string;
        elo?: number;
        wins: number;
        losses: number;
        draws: number;
        totalRuns: number;
        latencySum: number;
        latencyCount: number;
        scoreSum: number;
        scoreCount: number;
        benchAll?: number;
        benchCoding?: number;
        benchSpeed?: number;
      }
    >();

    const upsert = (engine: string | undefined, model: string, label?: string) => {
      const key = `${(engine || "model").toLowerCase()}:${model.toLowerCase()}`;
      let rec = map.get(key);
      if (!rec) {
        rec = {
          model,
          engine,
          label: label || model,
          wins: 0,
          losses: 0,
          draws: 0,
          totalRuns: 0,
          latencySum: 0,
          latencyCount: 0,
          scoreSum: 0,
          scoreCount: 0,
        };
        map.set(key, rec);
      }
      return rec;
    };

    // 1. Server leaderboard entries
    for (const entry of leaderboard) {
      if (domain !== "all" && entry.domain && normalizeDomainBucket(entry.domain) !== domain) {
        continue;
      }
      const rec = upsert(entry.engine, entry.model, entry.label);
      if (typeof entry.elo === "number" && Number.isFinite(entry.elo)) rec.elo = entry.elo;
      if (typeof entry.wins === "number") rec.wins += entry.wins;
      if (typeof entry.losses === "number") rec.losses += entry.losses;
      if (typeof entry.draws === "number") rec.draws += entry.draws;
      if (typeof entry.totalRuns === "number") rec.totalRuns += entry.totalRuns;
      if (typeof entry.avgLatencyMs === "number" && entry.avgLatencyMs > 0) {
        rec.latencySum += entry.avgLatencyMs;
        rec.latencyCount += 1;
      }
      if (typeof entry.avgScore === "number") {
        rec.scoreSum += entry.avgScore;
        rec.scoreCount += 1;
      }
      if (typeof entry.intelligence === "number") rec.benchAll = entry.intelligence;
      if (typeof entry.coding === "number") rec.benchCoding = entry.coding;
      if (typeof entry.speed === "number") rec.benchSpeed = entry.speed;
    }

    // 2. Fold revealed ArenaV2 sessions if server leaderboard didn't already include them
    if (leaderboard.length === 0) {
      for (const s of sessions) {
        if (s.phase !== "revealed" || s.contestants.length < 2) continue;
        const winnerSide = resolveSessionWinnerSide(s);
        const cA = s.contestants[0]!;
        const cB = s.contestants[1]!;
        const rA = s.runs?.[cA.id];
        const rB = s.runs?.[cB.id];
        const recA = upsert(cA.engine, cA.model, cA.model);
        const recB = upsert(cB.engine, cB.model, cB.model);
        recA.totalRuns += 1;
        recB.totalRuns += 1;
        if (rA?.durationMs) {
          recA.latencySum += rA.durationMs;
          recA.latencyCount += 1;
        }
        if (rB?.durationMs) {
          recB.latencySum += rB.durationMs;
          recB.latencyCount += 1;
        }
        if (winnerSide === "A") {
          recA.wins += 1;
          recB.losses += 1;
        } else if (winnerSide === "B") {
          recB.wins += 1;
          recA.losses += 1;
        } else if (winnerSide === "tie") {
          recA.draws += 1;
          recB.draws += 1;
        }
      }

      // 3. Fold legacy runs
      for (const run of runs) {
        if (domain !== "all" && normalizeDomainBucket(run.domain) !== domain) continue;
        const winnerIds = new Set(
          (run.judgeResults ?? [])
            .map((j) => j.winnerId)
            .filter((x): x is string => Boolean(x)),
        );
        for (const r of run.results) {
          const rec = upsert(r.engine, r.model, r.label);
          rec.totalRuns += 1;
          if (winnerIds.has(r.id)) rec.wins += 1;
          else if (winnerIds.size > 0) rec.losses += 1;
          if (r.durationMs > 0) {
            rec.latencySum += r.durationMs;
            rec.latencyCount += 1;
          }
        }
      }
    }

    // 4. Fallback / enrich with snapshot.models benchmarks so podium is always rich
    if (map.size < 3 && (snapshot.models ?? []).length > 0) {
      for (const b of (snapshot.models ?? []).slice(0, 16)) {
        const rec = upsert(b.engine, b.model, b.displayName || b.model);
        if (typeof b.aaIntelligence === "number") rec.benchAll = b.aaIntelligence;
        if (typeof b.aaCoding === "number") rec.benchCoding = b.aaCoding;
        if (typeof b.aaSpeedTps === "number") rec.benchSpeed = b.aaSpeedTps;
      }
    }

    return Array.from(map.entries())
      .map(([key, rec]) => {
        const total = Math.max(rec.totalRuns, rec.wins + rec.losses + rec.draws);
        const winRate =
          total > 0
            ? (rec.wins + rec.draws * 0.5) / total
            : rec.benchAll
              ? Math.min(0.95, Math.max(0.35, rec.benchAll / 92))
              : 0.5;
        const avgLatencyMs = rec.latencyCount > 0 ? rec.latencySum / rec.latencyCount : undefined;
        const avgScore = rec.scoreCount > 0 ? rec.scoreSum / rec.scoreCount : undefined;

        // Domain-weighted ELO synthesis
        const domainFactor =
          domain === "coding"
            ? (rec.benchCoding ?? rec.benchAll ?? 62) * 5.2
            : domain === "design"
              ? ((rec.benchAll ?? 60) * 4.4 + (rec.benchSpeed ? Math.min(rec.benchSpeed, 140) * 0.4 : 20))
              : domain === "research"
                ? (rec.benchAll ?? 62) * 5.0
                : (rec.benchAll ?? 60) * 4.8;

        const computedElo =
          rec.elo ??
          Math.round(
            1200 +
              domainFactor +
              (rec.wins - rec.losses) * 28 +
              (avgScore !== undefined ? (avgScore - 7) * 24 : 0),
          );

        return {
          key,
          model: rec.model,
          engine: rec.engine,
          label: rec.label,
          elo: computedElo,
          wins: rec.wins,
          losses: rec.losses,
          draws: rec.draws,
          totalRuns: total,
          winRate,
          avgLatencyMs,
          avgScore,
        };
      })
      .sort((a, b) => b.elo - a.elo || b.winRate - a.winRate);
  }, [leaderboard, sessions, runs, snapshot.models, domain]);

  const podiumTop3 = rankedModels.slice(0, 3);
  const remainingRankings = rankedModels.slice(3);

  const replayItems = useMemo(() => {
    type ReplayEntry =
      | { kind: "arena"; id: string; createdAt: number; session: ArenaV2Session }
      | { kind: "legacy"; id: string; createdAt: number; run: MobileModelLabRun };
    const merged: ReplayEntry[] = [
      ...sessions.map((session) => ({
        kind: "arena" as const,
        id: `arena:${session.id}`,
        createdAt: session.createdAt,
        session,
      })),
      ...runs.map((run) => ({
        kind: "legacy" as const,
        id: `run:${run.id}`,
        createdAt: run.createdAt,
        run,
      })),
    ];
    return merged.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  }, [sessions, runs]);

  if (!open) return null;

  const activeDomainMeta = DOMAIN_PILLS.find((d) => d.id === domain) ?? DOMAIN_PILLS[0]!;

  // Active battle helpers
  const contestantA = activeSession?.contestants[0] ?? null;
  const contestantB = activeSession?.contestants[1] ?? null;
  const runA: ArenaContestantRunState | null =
    activeSession && contestantA ? (activeSession.runs?.[contestantA.id] ?? null) : null;
  const runB: ArenaContestantRunState | null =
    activeSession && contestantB ? (activeSession.runs?.[contestantB.id] ?? null) : null;
  const isRevealed = activeSession?.phase === "revealed";
  const resolvedWinner: VerdictChoice | null = activeSession
    ? (localVerdicts[activeSession.id] ?? resolveSessionWinnerSide(activeSession))
    : null;
  const activeContestant = activeSide === "A" ? contestantA : contestantB;
  const activeRun = activeSide === "A" ? runA : runB;

  const renderContestantBadge = (
    c: ArenaContestantSpec | null,
    r: ArenaContestantRunState | null,
    slotIndex: 0 | 1,
    isSelected: boolean,
  ) => {
    const slotLabel = slotIndex === 0 ? "选手 A" : "选手 B";
    const sideKey = slotIndex === 0 ? "A" : "B";
    const isWin = isRevealed && resolvedWinner === sideKey;
    const brand = c ? (engineToBrand(c.engine) ?? resolveModelBrand(c.model)) : null;
    const isBusy = r?.status === "pending" || r?.status === "running";
    return (
      <button
        type="button"
        onClick={() => setActiveSide(sideKey)}
        style={{
          flex: 1,
          minWidth: 0,
          padding: "10px 9px",
          borderRadius: 14,
          border: isWin
            ? "1.5px solid #D97706"
            : isSelected
              ? "1.5px solid var(--m-ink)"
              : "0.5px solid var(--m-border)",
          background: isSelected ? "var(--m-surface)" : "var(--m-canvas)",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 6,
          cursor: "pointer",
          textAlign: "center",
          position: "relative",
        }}
      >
        {isWin && (
          <span
            style={{
              position: "absolute",
              top: -8,
              right: 8,
              padding: "1px 6px",
              borderRadius: 999,
              background: "#D97706",
              color: "#FFFFFF",
              fontSize: 9.5,
              fontWeight: 700,
              display: "inline-flex",
              alignItems: "center",
              gap: 2,
            }}
          >
            <Crown size={9.5} />
            <span>胜</span>
          </span>
        )}

        <BotAvatar
          bot={{
            id: c?.id ?? `masked-${sideKey}`,
            name: slotLabel,
            avatarShape: c?.avatarShape ?? MASKED_SLOTS[slotIndex].avatarShape,
            avatarColor: c?.avatarColor ?? MASKED_SLOTS[slotIndex].avatarColor,
            avatarCrop: "mascot",
          }}
          size={40}
          state={isBusy ? "thinking" : isWin ? "celebrate" : "idle"}
        />

        <div style={{ width: "100%", minWidth: 0 }}>
          <div
            style={{
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 4,
              maxWidth: "100%",
              fontSize: 12.5,
              fontWeight: 650,
              color: "var(--m-ink)",
            }}
          >
            {isRevealed && brand && <BrandLogoIcon brand={brand} size={12} />}
            <span
              style={{
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {isRevealed && c ? c.model : c?.codename || slotLabel}
            </span>
          </div>
          <div
            className="tp-tabular"
            style={{
              fontSize: 10.5,
              color: isBusy ? "#D97706" : "var(--m-ink-3)",
              marginTop: 2,
            }}
          >
            {isBusy
              ? "作答中…"
              : r?.status === "failed"
                ? "执行失败"
                : `${formatDuration(r?.durationMs)} · ${formatTokens(r?.tokens)} tok`}
          </div>
        </div>
      </button>
    );
  };

  return (
    <div className="tp-sheet-backdrop" onClick={onClose} style={{ zIndex: 110 }}>
      <div
        className="tp-sheet"
        onClick={(e) => e.stopPropagation()}
        style={{ height: "90vh", maxHeight: "90vh", display: "flex", flexDirection: "column" }}
      >
        <div className="tp-sheet-handle" />

        {/* Header */}
        <div
          className="tp-hairline-b"
          style={{
            padding: "6px 16px 11px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <div
              style={{
                width: 30,
                height: 30,
                borderRadius: 10,
                background: "var(--m-capsule-bg)",
                color: "var(--m-capsule-ink)",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              }}
            >
              <FlaskConical size={15} />
            </div>
            <div>
              <div style={{ fontSize: 15.5, fontWeight: 700, letterSpacing: "-0.02em", color: "var(--m-ink)" }}>
                模型竞技场 · Model Lab
              </div>
              <div style={{ fontSize: 11, color: "var(--m-ink-3)" }}>
                2D 1v1 盲评对战 · ELO 排位 · 战绩回放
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

        {/* 4 Clean Tabs: 机构榜单 → 档次路由 → 竞技场 → 历史记录 */}
        <div className="tp-hairline-b" style={{ padding: "9px 12px" }}>
          <div
            className="tp-capsule-strip"
            style={{ width: "100%", display: "grid", gridTemplateColumns: "repeat(4, 1fr)" }}
          >
            {(
              [
                { id: "leaderboard" as const, label: "机构榜单", Icon: Trophy },
                { id: "routing" as const, label: "档次路由", Icon: Layers },
                { id: "arena" as const, label: "竞技场", Icon: Swords },
                { id: "replays" as const, label: "历史记录", Icon: History },
              ] as const
            ).map(({ id, label, Icon }) => {
              const active = tab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setTab(id)}
                  className={`tp-capsule-pill ${active ? "is-active" : ""}`}
                  style={{
                    justifyContent: "center",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    padding: "0 6px",
                    fontSize: 11.5,
                    fontWeight: active ? 600 : 500,
                  }}
                >
                  <Icon size={12} strokeWidth={2} />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Scrollable Body */}
        <div
          className="tp-scroll-y"
          style={{
            flex: 1,
            padding: "12px 16px calc(24px + env(safe-area-inset-bottom, 0px))",
            background: "var(--m-cool-canvas)",
            display: "flex",
            flexDirection: "column",
            gap: 12,
          }}
        >
          {/* TAB 2: 档次路由 (Tier Routing Overview) */}
          {tab === "routing" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {[
                {
                  tier: "旗舰推理档",
                  desc: "复杂架构设计、长链路编码与深度研究",
                  models: rankedModels.slice(0, 3),
                },
                {
                  tier: "日常均衡档",
                  desc: "高性价比通用对话、文档整理与代码修改",
                  models: rankedModels.slice(3, 6),
                },
                {
                  tier: "极速轻量档",
                  desc: "快速摘要、意图分类与轻量脚本执行",
                  models: rankedModels.slice(6, 9),
                },
              ].map((group) => (
                <div
                  key={group.tier}
                  style={{
                    borderRadius: 15,
                    border: "0.5px solid rgba(15, 23, 42, 0.08)",
                    background: "var(--m-surface)",
                    overflow: "hidden",
                  }}
                >
                  <div
                    className="tp-hairline-b"
                    style={{ padding: "10px 13px", background: "var(--m-surface)" }}
                  >
                    <div style={{ fontSize: 13.5, fontWeight: 650, color: "var(--m-ink)" }}>{group.tier}</div>
                    <div style={{ fontSize: 11.5, color: "var(--m-ink-3)", marginTop: 2 }}>{group.desc}</div>
                  </div>
                  {group.models.length === 0 ? (
                    <div style={{ padding: "12px 13px", fontSize: 12, color: "var(--m-ink-3)" }}>
                      暂未配置此档次模型
                    </div>
                  ) : (
                    group.models.map((m, idx) => {
                      const brand = (m.engine ? engineToBrand(m.engine) : null) ?? resolveModelBrand(m.model);
                      return (
                        <div
                          key={m.key}
                          className={idx < group.models.length - 1 ? "tp-hairline-b" : undefined}
                          style={{
                            padding: "9px 13px",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 8,
                          }}
                        >
                          <div style={{ display: "inline-flex", alignItems: "center", gap: 7, minWidth: 0 }}>
                            {brand && <BrandLogoIcon brand={brand} size={14} />}
                            <span
                              style={{
                                fontSize: 13,
                                fontWeight: 600,
                                color: "var(--m-ink)",
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                              }}
                            >
                              {m.label}
                            </span>
                          </div>
                          <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--m-ink-3)", flexShrink: 0 }}>
                            ELO {m.elo}
                          </span>
                        </div>
                      );
                    })
                  )}
                </div>
              ))}
            </div>
          )}

          {/* TAB 3: 竞技场 (3-Step Simple Arena Wizard: 1. 加选手 → 2. 选题目 → 3. 比赛现场) */}
          {tab === "arena" && (
            <>
              {/* 3-Step Wizard Stepper */}
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(3, 1fr)",
                  gap: 6,
                }}
              >
                {(
                  [
                    { step: 1 as const, label: "1. 加选手" },
                    { step: 2 as const, label: "2. 选题目" },
                    { step: 3 as const, label: "3. 比赛现场" },
                  ] as const
                ).map(({ step, label }) => {
                  const active = arenaStep === step;
                  const disabled = step === 3 && !activeSession;
                  return (
                    <button
                      key={step}
                      type="button"
                      disabled={disabled}
                      onClick={() => setArenaStep(step)}
                      style={{
                        height: 32,
                        borderRadius: 10,
                        border: active ? "1px solid var(--m-capsule-bg)" : "0.5px solid var(--m-border)",
                        background: active ? "var(--m-capsule-bg)" : "var(--m-surface)",
                        color: active ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                        fontSize: 12,
                        fontWeight: active ? 650 : 500,
                        opacity: disabled ? 0.45 : 1,
                        cursor: disabled ? "not-allowed" : "pointer",
                      }}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>

              {/* STEP 1: 加选手 */}
              {arenaStep === 1 && (
                <div
                  style={{
                    borderRadius: 16,
                    border: "0.5px solid rgba(15, 23, 42, 0.08)",
                    background: "var(--m-surface)",
                    padding: 13,
                    display: "flex",
                    flexDirection: "column",
                    gap: 11,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <div>
                      <div style={{ fontSize: 14, fontWeight: 650, color: "var(--m-ink)" }}>
                        选择 2 位参赛选手
                      </div>
                      <div style={{ fontSize: 11.5, color: "var(--m-ink-3)", marginTop: 2 }}>
                        已选 {effectivePair.length}/2 · 开赛后自动隐藏身份盲评
                      </div>
                    </div>
                    {availablePair.length >= 2 && (
                      <button
                        type="button"
                        onClick={() => setSelectedContestants([availablePair[0]!, availablePair[1]!])}
                        className="tp-tap"
                        style={{
                          height: 28,
                          minHeight: 28,
                          padding: "0 10px",
                          borderRadius: 999,
                          border: "0.5px solid var(--m-border)",
                          background: "var(--m-canvas)",
                          color: "var(--m-ink-2)",
                          fontSize: 11.5,
                          fontWeight: 550,
                        }}
                      >
                        随机盲配
                      </button>
                    )}
                  </div>

                  {availablePool.length === 0 ? (
                    <div style={{ padding: "20px 10px", textAlign: "center", fontSize: 12.5, color: "var(--m-ink-3)" }}>
                      未检测到可用模型，请先在桌面端连接至少一个引擎。
                    </div>
                  ) : (
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      {availablePool.slice(0, 12).map((item) => {
                        const key = `${item.engine}:${item.model}`;
                        const pickedIdx = effectivePair.findIndex(
                          (p) => `${p.engine}:${p.model}` === key,
                        );
                        const picked = pickedIdx >= 0;
                        const brand = engineToBrand(item.engine) ?? resolveModelBrand(item.model);
                        return (
                          <button
                            key={key}
                            type="button"
                            onClick={() => handleToggleContestantPick(item)}
                            style={{
                              width: "100%",
                              padding: "9px 11px",
                              borderRadius: 12,
                              border: picked ? "1.5px solid var(--m-ink)" : "0.5px solid var(--m-border)",
                              background: picked ? "var(--m-subtle)" : "var(--m-canvas)",
                              color: "var(--m-ink)",
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 8,
                              cursor: "pointer",
                              textAlign: "left",
                            }}
                          >
                            <div style={{ display: "inline-flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                              {brand && <BrandLogoIcon brand={brand} size={15} />}
                              <span
                                style={{
                                  fontSize: 13,
                                  fontWeight: picked ? 650 : 500,
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                  whiteSpace: "nowrap",
                                }}
                              >
                                {item.label}
                              </span>
                            </div>
                            <span
                              style={{
                                fontSize: 11,
                                fontWeight: 600,
                                padding: "2px 8px",
                                borderRadius: 999,
                                background: picked ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                                color: picked ? "var(--m-capsule-ink)" : "var(--m-ink-3)",
                                flexShrink: 0,
                              }}
                            >
                              {picked ? `已选 #${pickedIdx + 1}` : "加入"}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  <button
                    type="button"
                    disabled={effectivePair.length < 2}
                    onClick={() => setArenaStep(2)}
                    className="tp-tap"
                    style={{
                      height: 38,
                      minHeight: 38,
                      borderRadius: 12,
                      border: "none",
                      background: "var(--m-capsule-bg)",
                      color: "var(--m-capsule-ink)",
                      fontSize: 13,
                      fontWeight: 600,
                      gap: 5,
                      opacity: effectivePair.length < 2 ? 0.45 : 1,
                    }}
                  >
                    <span>下一步：选题目</span>
                    <ChevronRight size={14} />
                  </button>
                </div>
              )}

              {/* STEP 2: 选题目 */}
              {arenaStep === 2 && (
                <div
                  style={{
                    borderRadius: 16,
                    border: "0.5px solid var(--m-border)",
                    background: "var(--m-surface)",
                    padding: 13,
                    display: "flex",
                    flexDirection: "column",
                    gap: 10,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <span style={{ fontSize: 14, fontWeight: 650, color: "var(--m-ink)" }}>
                      输入或选择评测题目
                    </span>
                    <button
                      type="button"
                      onClick={() => setArenaStep(1)}
                      style={{
                        border: "none",
                        background: "transparent",
                        color: "var(--m-ink-3)",
                        fontSize: 11.5,
                        cursor: "pointer",
                      }}
                    >
                      修改选手 ({effectivePair.length})
                    </button>
                  </div>

                  <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    {DOMAIN_PILLS.map((d) => {
                      const active = domain === d.id;
                      return (
                        <button
                          key={d.id}
                          type="button"
                          onClick={() => setDomain(d.id)}
                          style={{
                            height: 26,
                            padding: "0 10px",
                            borderRadius: 999,
                            border: active ? "1px solid var(--m-ink)" : "0.5px solid var(--m-border)",
                            background: active ? "var(--m-capsule-bg)" : "transparent",
                            color: active ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                            fontSize: 11.5,
                            fontWeight: active ? 600 : 450,
                            cursor: "pointer",
                          }}
                        >
                          {d.label}
                        </button>
                      );
                    })}
                  </div>

                  <textarea
                    rows={3}
                    value={promptDraft}
                    onChange={(e) => setPromptDraft(e.target.value)}
                    placeholder={activeDomainMeta.placeholder}
                    style={{
                      width: "100%",
                      borderRadius: 11,
                      border: "1px solid var(--m-border)",
                      background: "var(--m-canvas)",
                      color: "var(--m-ink)",
                      padding: "9px 11px",
                      fontSize: 13,
                      lineHeight: 1.5,
                      resize: "none",
                      outline: "none",
                      boxSizing: "border-box",
                    }}
                  />

                  {arenaError && (
                    <div style={{ fontSize: 11.5, color: "#DC2626", fontWeight: 500 }}>
                      {arenaError}
                    </div>
                  )}

                  <button
                    type="button"
                    disabled={!promptDraft.trim() || launching || effectivePair.length < 2}
                    onClick={() => void handleLaunchBlindMatch()}
                    className="tp-tap"
                    style={{
                      height: 38,
                      minHeight: 38,
                      borderRadius: 12,
                      border: "none",
                      background: "var(--m-capsule-bg)",
                      color: "var(--m-capsule-ink)",
                      fontSize: 13,
                      fontWeight: 600,
                      gap: 6,
                      opacity: !promptDraft.trim() || launching || effectivePair.length < 2 ? 0.45 : 1,
                    }}
                  >
                    {launching ? <Loader2 size={13.5} className="animate-spin" /> : <Play size={13} />}
                    <span>{launching ? "正在开赛并存入历史记录…" : "开始比赛"}</span>
                  </button>
                </div>
              )}

              {/* STEP 3: 比赛现场 */}
              {arenaStep === 3 && activeSession && contestantA && contestantB ? (
                <div
                  style={{
                    borderRadius: 18,
                    border: "0.5px solid var(--m-border)",
                    background: "var(--m-surface)",
                    overflow: "hidden",
                    display: "flex",
                    flexDirection: "column",
                  }}
                >
                  <div
                    className="tp-hairline-b"
                    style={{
                      padding: "8px 13px",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      background: "var(--m-surface)",
                    }}
                  >
                    <span style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>
                      已实时保存至「历史记录」
                    </span>
                    <button
                      type="button"
                      onClick={() => setArenaStep(1)}
                      className="tp-tap"
                      style={{
                        height: 26,
                        minHeight: 26,
                        padding: "0 9px",
                        borderRadius: 999,
                        border: "0.5px solid var(--m-border)",
                        background: "var(--m-canvas)",
                        color: "var(--m-ink)",
                        fontSize: 11.5,
                        fontWeight: 600,
                        gap: 3,
                      }}
                    >
                      <Plus size={11.5} />
                      <span>新比赛</span>
                    </button>
                  </div>
                  {/* Prompt & Match Status Strip */}
                  <div
                    className="tp-hairline-b"
                    style={{
                      padding: "10px 13px",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      background: "var(--m-surface)",
                    }}
                  >
                    <div
                      style={{
                        fontSize: 12.5,
                        fontWeight: 600,
                        color: "var(--m-ink)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                        flex: 1,
                        minWidth: 0,
                      }}
                    >
                      {activeSession.prompt}
                    </div>
                    <span
                      style={{
                        fontSize: 10.5,
                        fontWeight: 600,
                        padding: "2px 8px",
                        borderRadius: 999,
                        background: isRevealed
                          ? "rgba(22, 163, 74, 0.12)"
                          : activeSession.phase === "running"
                            ? "rgba(217, 119, 6, 0.14)"
                            : "var(--m-subtle)",
                        color: isRevealed
                          ? "#16A34A"
                          : activeSession.phase === "running"
                            ? "#D97706"
                            : "var(--m-ink-2)",
                        flexShrink: 0,
                      }}
                    >
                      {isRevealed ? "已揭晓" : activeSession.phase === "running" ? "盲测对战中" : "等待裁决"}
                    </span>
                  </div>

                  {/* Compact A vs B Scoreboard with Masked Living Shape Avatars */}
                  <div
                    style={{
                      padding: "12px 12px 10px",
                      display: "flex",
                      alignItems: "center",
                      gap: 8,
                    }}
                  >
                    {renderContestantBadge(contestantA, runA, 0, activeSide === "A")}

                    <div
                      style={{
                        width: 30,
                        height: 30,
                        borderRadius: 999,
                        border: "1px solid var(--m-border)",
                        background: "var(--m-canvas)",
                        color: "var(--m-ink)",
                        fontSize: 11,
                        fontWeight: 800,
                        letterSpacing: "0.02em",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        flexShrink: 0,
                      }}
                    >
                      VS
                    </div>

                    {renderContestantBadge(contestantB, runB, 1, activeSide === "B")}
                  </div>

                  {/* Telemetry Pills for Selected Side (耗时 / 步数 / Token) */}
                  <div
                    style={{
                      padding: "0 12px 10px",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 6,
                      flexWrap: "wrap",
                    }}
                  >
                    <div style={{ display: "inline-flex", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
                      <span
                        className="tp-tabular"
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 4,
                          padding: "3px 8px",
                          borderRadius: 999,
                          background: "var(--m-subtle)",
                          color: "var(--m-ink-2)",
                          fontSize: 11,
                          fontWeight: 500,
                        }}
                      >
                        <Clock size={11} />
                        <span>耗时 {formatDuration(activeRun?.durationMs)}</span>
                      </span>
                      <span
                        className="tp-tabular"
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 4,
                          padding: "3px 8px",
                          borderRadius: 999,
                          background: "var(--m-subtle)",
                          color: "var(--m-ink-2)",
                          fontSize: 11,
                          fontWeight: 500,
                        }}
                      >
                        <Footprints size={11} />
                        <span>步数 {activeRun?.stepsLog?.length ?? 0}</span>
                      </span>
                      <span
                        className="tp-tabular"
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 4,
                          padding: "3px 8px",
                          borderRadius: 999,
                          background: "var(--m-subtle)",
                          color: "var(--m-ink-2)",
                          fontSize: 11,
                          fontWeight: 500,
                        }}
                      >
                        <Cpu size={11} />
                        <span>Token {formatTokens(activeRun?.tokens)}</span>
                      </span>
                    </div>

                    <span style={{ fontSize: 10.5, color: "var(--m-ink-3)" }}>
                      左右滑动切换 A / B
                    </span>
                  </div>

                  {/* Swipeable / Toggleable A/B Output Pane */}
                  <div
                    className="tp-hairline-t"
                    onTouchStart={(e) => {
                      swipeStartXRef.current = e.touches[0]?.clientX ?? null;
                    }}
                    onTouchEnd={(e) => {
                      const startX = swipeStartXRef.current;
                      const endX = e.changedTouches[0]?.clientX;
                      swipeStartXRef.current = null;
                      if (startX === null || endX === undefined) return;
                      const dx = endX - startX;
                      if (dx < -40) setActiveSide("B");
                      else if (dx > 40) setActiveSide("A");
                    }}
                    style={{
                      padding: "12px 13px",
                      background: "var(--m-canvas)",
                      minHeight: 150,
                      maxHeight: 260,
                      overflowY: "auto",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        marginBottom: 8,
                        gap: 8,
                      }}
                    >
                      <span style={{ fontSize: 11.5, fontWeight: 650, color: "var(--m-ink-2)" }}>
                        {isRevealed && activeContestant
                          ? `${activeSide === "A" ? "A" : "B"} · ${activeContestant.model}`
                          : activeSide === "A"
                            ? "选手 A 回复（身份已隐藏）"
                            : "选手 B 回复（身份已隐藏）"}
                      </span>
                      <div style={{ display: "inline-flex", gap: 4 }}>
                        {(["A", "B"] as const).map((side) => (
                          <button
                            key={side}
                            type="button"
                            onClick={() => setActiveSide(side)}
                            style={{
                              height: 22,
                              padding: "0 8px",
                              borderRadius: 999,
                              border: activeSide === side ? "1px solid var(--m-ink)" : "0.5px solid var(--m-border)",
                              background: activeSide === side ? "var(--m-capsule-bg)" : "var(--m-surface)",
                              color: activeSide === side ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                              fontSize: 10.5,
                              fontWeight: 600,
                              cursor: "pointer",
                            }}
                          >
                            {side}
                          </button>
                        ))}
                      </div>
                    </div>

                    {activeRun?.status === "pending" || activeRun?.status === "running" ? (
                      <div
                        style={{
                          padding: "28px 12px",
                          display: "flex",
                          flexDirection: "column",
                          alignItems: "center",
                          gap: 8,
                          color: "var(--m-ink-3)",
                          fontSize: 12.5,
                        }}
                      >
                        <Loader2 size={18} className="animate-spin" />
                        <span>
                          {activeRun.stepsLog?.[activeRun.stepsLog.length - 1]?.label || "选手正在生成作答…"}
                        </span>
                      </div>
                    ) : activeRun?.status === "failed" ? (
                      <div style={{ fontSize: 12.5, color: "#DC2626", lineHeight: 1.55 }}>
                        {activeRun.error || "该选手本轮执行失败"}
                      </div>
                    ) : (
                      <div
                        style={{
                          fontSize: 12.5,
                          color: "var(--m-ink)",
                          lineHeight: 1.6,
                          whiteSpace: "pre-wrap",
                          wordBreak: "break-word",
                        }}
                      >
                        {activeRun?.outputText?.trim() || "暂无输出内容"}
                      </div>
                    )}
                  </div>

                  {/* Bottom Verdict Voting Bar (A 胜 / 平局 / B 胜) with Reveal */}
                  <div
                    className="tp-hairline-t"
                    style={{
                      padding: "10px 12px",
                      background: "var(--m-surface)",
                      display: "flex",
                      flexDirection: "column",
                      gap: 8,
                    }}
                  >
                    {!isRevealed ? (
                      <>
                        <div style={{ display: "grid", gridTemplateColumns: "1fr 0.85fr 1fr", gap: 7 }}>
                          {(
                            [
                              { choice: "A" as const, label: "A 胜" },
                              { choice: "tie" as const, label: "平局" },
                              { choice: "B" as const, label: "B 胜" },
                            ] as const
                          ).map((btn) => (
                            <button
                              key={btn.choice}
                              type="button"
                              disabled={voting}
                              onClick={() => void handleVerdictVote(btn.choice)}
                              className="tp-tap"
                              style={{
                                height: 36,
                                minHeight: 36,
                                borderRadius: 999,
                                border: btn.choice === "tie" ? "1px solid var(--m-border)" : "none",
                                background:
                                  btn.choice === "tie" ? "var(--m-canvas)" : "var(--m-capsule-bg)",
                                color:
                                  btn.choice === "tie" ? "var(--m-ink)" : "var(--m-capsule-ink)",
                                fontSize: 12.5,
                                fontWeight: 650,
                                opacity: voting ? 0.55 : 1,
                              }}
                            >
                              {voting ? "提交中…" : btn.label}
                            </button>
                          ))}
                        </div>
                        <button
                          type="button"
                          disabled={voting}
                          onClick={() => void handleRevealOnly()}
                          style={{
                            border: "none",
                            background: "transparent",
                            color: "var(--m-ink-3)",
                            fontSize: 11.5,
                            fontWeight: 500,
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            gap: 4,
                            cursor: "pointer",
                            padding: "2px 0",
                          }}
                        >
                          <Eye size={12} />
                          <span>暂不投票，直接揭晓模型身份</span>
                        </button>
                      </>
                    ) : (
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          padding: "4px 2px",
                        }}
                      >
                        <div style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                          <Trophy size={14} style={{ color: "#D97706", flexShrink: 0 }} />
                          <span
                            style={{
                              fontSize: 12.5,
                              fontWeight: 650,
                              color: "var(--m-ink)",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {resolvedWinner === "A"
                              ? `A 胜 · ${contestantA.model}`
                              : resolvedWinner === "B"
                                ? `B 胜 · ${contestantB.model}`
                                : resolvedWinner === "tie"
                                  ? "平局 · 势均力敌"
                                  : `已揭晓：${contestantA.model} vs ${contestantB.model}`}
                          </span>
                        </div>
                        <span style={{ fontSize: 11, color: "var(--m-ink-3)", flexShrink: 0 }}>
                          ELO 已同步
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              ) : arenaStep === 3 ? (
                <div
                  style={{
                    padding: "36px 20px",
                    borderRadius: 16,
                    border: "0.5px dashed var(--m-border)",
                    textAlign: "center",
                    color: "var(--m-ink-3)",
                    fontSize: 13,
                    lineHeight: 1.6,
                  }}
                >
                  暂无进行中的比赛，请返回第 1 步选择选手并开赛，或在「历史记录」中继续未完成比赛。
                </div>
              ) : null}
            </>
          )}

          {/* TAB 2: 排位榜 (Domain Filters + Top-3 Minimalist Podium + Compact List) */}
          {tab === "leaderboard" && (
            <>
              {/* Domain Filter Pills (全能 / 编码 / 设计 / 调研) */}
              <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                {DOMAIN_PILLS.map((d) => {
                  const active = domain === d.id;
                  return (
                    <button
                      key={d.id}
                      type="button"
                      onClick={() => setDomain(d.id)}
                      className="tp-tap"
                      style={{
                        height: 30,
                        minHeight: 30,
                        padding: "0 12px",
                        borderRadius: 999,
                        border: active ? "1px solid var(--m-ink)" : "1px solid var(--m-border)",
                        background: active ? "var(--m-capsule-bg)" : "var(--m-surface)",
                        color: active ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                        fontSize: 12,
                        fontWeight: active ? 600 : 500,
                      }}
                    >
                      {d.label}
                    </button>
                  );
                })}
              </div>

              {rankedModels.length === 0 ? (
                <div style={{ padding: "44px 20px", textAlign: "center", color: "var(--m-ink-3)", fontSize: 13 }}>
                  暂无排位数据，发起一场 1v1 盲评后自动生成 ELO 榜单。
                </div>
              ) : (
                <>
                  {/* Top-3 Minimalist Podium Cards (Gold / Silver / Bronze hairline + ELO + win-rate bar + avg latency) */}
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 8 }}>
                    {podiumTop3.map((entry, idx) => {
                      const brand =
                        (entry.engine ? engineToBrand(entry.engine) : null) ?? resolveModelBrand(entry.model);
                      const medal =
                        idx === 0
                          ? { border: "#D97706", badgeBg: "rgba(217, 119, 6, 0.14)", badgeColor: "#B45309", rank: "#1" }
                          : idx === 1
                            ? { border: "#94A3B8", badgeBg: "rgba(148, 163, 184, 0.18)", badgeColor: "#475569", rank: "#2" }
                            : { border: "#B45309", badgeBg: "rgba(180, 83, 9, 0.14)", badgeColor: "#92400E", rank: "#3" };
                      const winPct = Math.round(Math.max(0, Math.min(100, entry.winRate * 100)));

                      return (
                        <div
                          key={entry.key}
                          style={{
                            borderRadius: 15,
                            border: `1px solid ${medal.border}`,
                            background: "var(--m-surface)",
                            padding: "10px 9px",
                            display: "flex",
                            flexDirection: "column",
                            gap: 6,
                            minWidth: 0,
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 4 }}>
                            <span
                              className="tp-tabular"
                              style={{
                                fontSize: 10.5,
                                fontWeight: 750,
                                padding: "1.5px 6px",
                                borderRadius: 999,
                                background: medal.badgeBg,
                                color: medal.badgeColor,
                              }}
                            >
                              {medal.rank}
                            </span>
                            {brand && <BrandLogoIcon brand={brand} size={13} />}
                          </div>

                          <div
                            style={{
                              fontSize: 12,
                              fontWeight: 650,
                              color: "var(--m-ink)",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                            title={entry.label}
                          >
                            {entry.label}
                          </div>

                          <div className="tp-tabular" style={{ display: "flex", alignItems: "baseline", gap: 3 }}>
                            <span style={{ fontSize: 17, fontWeight: 750, letterSpacing: "-0.02em", color: "var(--m-ink)" }}>
                              {entry.elo}
                            </span>
                            <span style={{ fontSize: 9.5, color: "var(--m-ink-3)", fontWeight: 600 }}>ELO</span>
                          </div>

                          {/* Win-rate bar */}
                          <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                            <div
                              style={{
                                width: "100%",
                                height: 4,
                                borderRadius: 999,
                                background: "var(--m-subtle)",
                                overflow: "hidden",
                              }}
                            >
                              <div
                                style={{
                                  width: `${winPct}%`,
                                  height: "100%",
                                  borderRadius: 999,
                                  background: medal.border,
                                }}
                              />
                            </div>
                            <div
                              className="tp-tabular"
                              style={{
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                fontSize: 10,
                                color: "var(--m-ink-3)",
                              }}
                            >
                              <span>胜 {formatPct(entry.winRate)}</span>
                              <span>{formatDuration(entry.avgLatencyMs)}</span>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Compact Rankings List (#4+) */}
                  {remainingRankings.length > 0 && (
                    <div
                      style={{
                        borderRadius: 16,
                        border: "0.5px solid rgba(15, 23, 42, 0.08)",
                        background: "var(--m-surface)",
                        overflow: "hidden",
                      }}
                    >
                      {remainingRankings.map((entry, idx) => {
                        const rank = idx + 4;
                        const brand =
                          (entry.engine ? engineToBrand(entry.engine) : null) ?? resolveModelBrand(entry.model);
                        const winPct = Math.round(Math.max(0, Math.min(100, entry.winRate * 100)));
                        return (
                          <div
                            key={entry.key}
                            className={idx > 0 ? "tp-hairline-t" : undefined}
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: 9,
                              padding: "10px 12px",
                            }}
                          >
                            <span
                              className="tp-tabular"
                              style={{
                                width: 22,
                                fontSize: 11.5,
                                fontWeight: 650,
                                color: "var(--m-ink-3)",
                                textAlign: "center",
                                flexShrink: 0,
                              }}
                            >
                              {rank}
                            </span>
                            {brand && <BrandLogoIcon brand={brand} size={15} />}
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div
                                style={{
                                  fontSize: 13,
                                  fontWeight: 600,
                                  color: "var(--m-ink)",
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                  whiteSpace: "nowrap",
                                }}
                              >
                                {entry.label}
                              </div>
                              <div
                                className="tp-tabular"
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  gap: 8,
                                  marginTop: 3,
                                  fontSize: 10.5,
                                  color: "var(--m-ink-3)",
                                }}
                              >
                                <span
                                  style={{
                                    width: 44,
                                    height: 3.5,
                                    borderRadius: 999,
                                    background: "var(--m-subtle)",
                                    overflow: "hidden",
                                    display: "inline-block",
                                  }}
                                >
                                  <span
                                    style={{
                                      display: "block",
                                      width: `${winPct}%`,
                                      height: "100%",
                                      background: "var(--m-ink)",
                                    }}
                                  />
                                </span>
                                <span>胜率 {formatPct(entry.winRate)}</span>
                                {entry.avgLatencyMs ? <span>· {formatDuration(entry.avgLatencyMs)}</span> : null}
                              </div>
                            </div>
                            <div className="tp-tabular" style={{ textAlign: "right", flexShrink: 0 }}>
                              <div style={{ fontSize: 13.5, fontWeight: 700, color: "var(--m-ink)" }}>
                                {entry.elo}
                              </div>
                              <div style={{ fontSize: 9.5, color: "var(--m-ink-3)" }}>ELO</div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </>
              )}
            </>
          )}

          {/* TAB 3: 战绩回放 (Arena Sessions + Legacy Runs) */}
          {tab === "replays" && (
            <>
              {replayItems.length === 0 ? (
                <div
                  style={{
                    padding: "44px 20px",
                    textAlign: "center",
                    color: "var(--m-ink-3)",
                    fontSize: 13,
                    lineHeight: 1.6,
                  }}
                >
                  暂无战绩回放记录。
                  <br />
                  在「对战台」发起盲评后，对战记录会实时归档于此。
                </div>
              ) : (
                replayItems.map((entry) => {
                  const expanded = expandedReplayId === entry.id;
                  if (entry.kind === "arena") {
                    const s = entry.session;
                    const cA = s.contestants[0];
                    const cB = s.contestants[1];
                    const winSide = resolveSessionWinnerSide(s);
                    const winLabel =
                      s.phase !== "revealed"
                        ? "盲测进行中 / 待揭晓"
                        : winSide === "A" && cA
                          ? `胜出：${cA.model}`
                          : winSide === "B" && cB
                            ? `胜出：${cB.model}`
                            : winSide === "tie"
                              ? "平局"
                              : "已揭晓";

                    return (
                      <div
                        key={entry.id}
                        style={{
                          borderRadius: 15,
                          border: "0.5px solid rgba(15, 23, 42, 0.08)",
                          background: "var(--m-surface)",
                          overflow: "hidden",
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => setExpandedReplayId(expanded ? null : entry.id)}
                          style={{
                            width: "100%",
                            border: "none",
                            background: "transparent",
                            padding: "11px 13px",
                            textAlign: "left",
                            cursor: "pointer",
                            display: "flex",
                            flexDirection: "column",
                            gap: 5,
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                            <span className="tp-tabular" style={{ fontSize: 11, color: "var(--m-ink-3)" }}>
                              1v1 盲评 · {formatShortTime(s.createdAt)}
                            </span>
                            {expanded ? (
                              <ChevronUp size={14} style={{ color: "var(--m-ink-3)" }} />
                            ) : (
                              <ChevronDown size={14} style={{ color: "var(--m-ink-3)" }} />
                            )}
                          </div>
                          <div
                            style={{
                              fontSize: 13,
                              fontWeight: 600,
                              color: "var(--m-ink)",
                              lineHeight: 1.4,
                              display: "-webkit-box",
                              WebkitLineClamp: expanded ? 8 : 2,
                              WebkitBoxOrient: "vertical",
                              overflow: "hidden",
                            }}
                          >
                            {s.prompt}
                          </div>
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                            <span
                              style={{
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 4,
                                fontSize: 11.5,
                                fontWeight: 600,
                                color: s.phase === "revealed" ? "#D97706" : "var(--m-ink-3)",
                              }}
                            >
                              <Trophy size={12} />
                              <span>{winLabel}</span>
                            </span>
                            <span
                              role="button"
                              tabIndex={0}
                              onClick={(e) => {
                                e.stopPropagation();
                                setActiveSessionId(s.id);
                                setActiveSide("A");
                                setArenaStep(3);
                                setTab("arena");
                              }}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  e.stopPropagation();
                                  setActiveSessionId(s.id);
                                  setArenaStep(3);
                                  setTab("arena");
                                }
                              }}
                              style={{
                                fontSize: 11,
                                fontWeight: 600,
                                padding: "3px 10px",
                                borderRadius: 999,
                                border: s.phase !== "revealed" ? "none" : "0.5px solid var(--m-border)",
                                background: s.phase !== "revealed" ? "var(--m-capsule-bg)" : "var(--m-canvas)",
                                color: s.phase !== "revealed" ? "var(--m-capsule-ink)" : "var(--m-ink)",
                              }}
                            >
                              {s.phase !== "revealed" ? "继续比赛" : "查看复盘"}
                            </span>
                          </div>
                        </button>

                        {expanded && (
                          <div
                            className="tp-hairline-t"
                            style={{
                              padding: "10px 13px",
                              background: "var(--m-canvas)",
                              display: "flex",
                              flexDirection: "column",
                              gap: 7,
                            }}
                          >
                            {s.contestants.map((c, cIdx) => {
                              const r = s.runs?.[c.id];
                              const brand = engineToBrand(c.engine) ?? resolveModelBrand(c.model);
                              return (
                                <div
                                  key={c.id}
                                  style={{
                                    padding: "9px 10px",
                                    borderRadius: 11,
                                    border: "0.5px solid var(--m-border)",
                                    background: "var(--m-surface)",
                                    display: "flex",
                                    flexDirection: "column",
                                    gap: 4,
                                  }}
                                >
                                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                                    <div style={{ display: "inline-flex", alignItems: "center", gap: 5, minWidth: 0 }}>
                                      {s.phase === "revealed" && brand && <BrandLogoIcon brand={brand} size={12} />}
                                      <span style={{ fontSize: 12, fontWeight: 600, color: "var(--m-ink)" }}>
                                        {s.phase === "revealed" ? c.model : c.codename || `选手 ${cIdx === 0 ? "A" : "B"}`}
                                      </span>
                                    </div>
                                    <span className="tp-tabular" style={{ fontSize: 10.5, color: "var(--m-ink-3)" }}>
                                      {formatDuration(r?.durationMs)} · {formatTokens(r?.tokens)} tok
                                    </span>
                                  </div>
                                  <div
                                    style={{
                                      fontSize: 11.5,
                                      color: "var(--m-ink-2)",
                                      lineHeight: 1.5,
                                      whiteSpace: "pre-wrap",
                                      maxHeight: 110,
                                      overflowY: "auto",
                                    }}
                                  >
                                    {r?.outputText?.slice(0, 480) || r?.error || "暂无输出"}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  }

                  // Legacy Model Lab Run replay
                  const run = entry.run;
                  const firstJudge = run.judgeResults?.[0];
                  const winnerItem = firstJudge?.winnerId
                    ? run.results.find((r) => r.id === firstJudge.winnerId)
                    : null;
                  return (
                    <div
                      key={entry.id}
                      style={{
                        borderRadius: 15,
                        border: "0.5px solid var(--m-border)",
                        background: "var(--m-surface)",
                        overflow: "hidden",
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => setExpandedReplayId(expanded ? null : entry.id)}
                        style={{
                          width: "100%",
                          border: "none",
                          background: "transparent",
                          padding: "11px 13px",
                          textAlign: "left",
                          cursor: "pointer",
                          display: "flex",
                          flexDirection: "column",
                          gap: 5,
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                          <span className="tp-tabular" style={{ fontSize: 11, color: "var(--m-ink-3)" }}>
                            {run.results.length} 路评测 · {formatShortTime(run.createdAt)}
                          </span>
                          {expanded ? (
                            <ChevronUp size={14} style={{ color: "var(--m-ink-3)" }} />
                          ) : (
                            <ChevronDown size={14} style={{ color: "var(--m-ink-3)" }} />
                          )}
                        </div>
                        <div
                          style={{
                            fontSize: 13,
                            fontWeight: 600,
                            color: "var(--m-ink)",
                            lineHeight: 1.4,
                            display: "-webkit-box",
                            WebkitLineClamp: expanded ? 8 : 2,
                            WebkitBoxOrient: "vertical",
                            overflow: "hidden",
                          }}
                        >
                          {run.prompt}
                        </div>
                        {(winnerItem || firstJudge?.winnerLabel) && (
                          <div style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 11.5, fontWeight: 600, color: "#D97706" }}>
                            <Trophy size={12} />
                            <span>胜出：{winnerItem?.label || winnerItem?.model || firstJudge?.winnerLabel}</span>
                          </div>
                        )}
                      </button>

                      {expanded && (
                        <div
                          className="tp-hairline-t"
                          style={{
                            padding: "10px 13px",
                            background: "var(--m-canvas)",
                            display: "flex",
                            flexDirection: "column",
                            gap: 7,
                          }}
                        >
                          {run.results.map((item) => {
                            const brand = engineToBrand(item.engine) ?? resolveModelBrand(item.model);
                            const isWin = firstJudge?.winnerId === item.id;
                            const scoreObj = firstJudge?.scores?.find((sc) => sc.candidateId === item.id);
                            return (
                              <div
                                key={item.id}
                                style={{
                                  padding: "9px 10px",
                                  borderRadius: 11,
                                  border: isWin ? "1px solid rgba(217, 119, 6, 0.45)" : "0.5px solid var(--m-border)",
                                  background: "var(--m-surface)",
                                  display: "flex",
                                  flexDirection: "column",
                                  gap: 4,
                                }}
                              >
                                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                                  <div style={{ display: "inline-flex", alignItems: "center", gap: 5, minWidth: 0 }}>
                                    {brand && <BrandLogoIcon brand={brand} size={12} />}
                                    <span style={{ fontSize: 12, fontWeight: 600, color: "var(--m-ink)" }}>
                                      {item.label || item.model}
                                    </span>
                                    {isWin && <Award size={12} style={{ color: "#D97706" }} />}
                                  </div>
                                  <span className="tp-tabular" style={{ fontSize: 10.5, color: "var(--m-ink-3)" }}>
                                    {scoreObj ? `${scoreObj.score}分 · ` : ""}
                                    {formatDuration(item.durationMs)}
                                  </span>
                                </div>
                                <div
                                  style={{
                                    fontSize: 11.5,
                                    color: item.ok ? "var(--m-ink-2)" : "#DC2626",
                                    lineHeight: 1.5,
                                    whiteSpace: "pre-wrap",
                                    maxHeight: 110,
                                    overflowY: "auto",
                                  }}
                                >
                                  {item.ok ? item.output.slice(0, 480) : item.error || "执行失败"}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
