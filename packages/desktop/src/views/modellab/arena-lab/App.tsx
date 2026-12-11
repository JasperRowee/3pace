import React, { useEffect, useMemo, useState } from "react";
import "./styles.css";
import { BotAvatar } from "@3pace/ui";
import type { ArenaV2Session, MausState } from "@3pace/shared";
import { ArrowRight, History, Swords, Trophy } from "lucide-react";
import {
  buildInitialArenaHubData,
  deleteArenaSession,
  fetchArenaSession,
  loadArenaHubData,
  setArenaSessionRankingExclusion,
} from "./data";
import { HistoryModal } from "./HistoryModal";
import { MatchBattleView } from "./MatchBattleView";
import { RankingsOverlay } from "./RankingsOverlay";
import type {
  ArenaHubData,
  ArenaInitialSnapshot,
  ArenaSession,
  ModelDomainPrefs,
  PromptBankItem,
  TierRoutingConfig,
} from "./types";

const REACTIONS: MausState[] = ["happy", "celebrate", "proud", "surprised"];

interface OrbitRingConfig {
  id: string;
  diameter: number;
  count: number;
  avatarSize: number;
  durationSec: number;
  direction: "cw" | "ccw";
  dashed?: boolean;
  offsetBotIdx: number;
}

const RINGS: OrbitRingConfig[] = [
  {
    id: "inner",
    diameter: 660,
    count: 10,
    avatarSize: 48,
    durationSec: 150,
    direction: "cw",
    dashed: true,
    offsetBotIdx: 0,
  },
  {
    id: "outer",
    diameter: 1020,
    count: 14,
    avatarSize: 60,
    durationSec: 210,
    direction: "ccw",
    offsetBotIdx: 10,
  },
];

export interface ArenaLabAppProps {
  initialSnapshot?: ArenaInitialSnapshot;
  isActive?: boolean;
}

export function App({ initialSnapshot, isActive = true }: ArenaLabAppProps = {}) {
  const [data, setData] = useState<ArenaHubData>(() => buildInitialArenaHubData(initialSnapshot));
  const [docHidden, setDocHidden] = useState(
    () => typeof document !== "undefined" && document.hidden,
  );
  const [awake, setAwake] = useState<Record<string, MausState>>({});
  const [view, setView] = useState<"lobby" | "battle">("lobby");
  const [resumedSession, setResumedSession] = useState<ArenaV2Session | null>(null);
  const [rankingsOpen, setRankingsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [selectedSession, setSelectedSession] = useState<ArenaSession | null>(null);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const onVisibilityChange = () => setDocHidden(document.hidden);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, []);

  const animationsActive = isActive && !docHidden;

  const handleDomainPrefsChange = (next: ModelDomainPrefs) => {
    setData((prev) => ({ ...prev, domainPrefs: next }));
  };

  const handleTierRoutingChange = (next: TierRoutingConfig) => {
    setData((prev) => ({ ...prev, tierRouting: next }));
  };

  const handlePromptBankAdded = (item: PromptBankItem) => {
    setData((prev) => ({ ...prev, promptBank: [item, ...prev.promptBank] }));
  };

  const handleSessionSynced = (session: ArenaSession) => {
    setData((prev) => {
      const exists = prev.sessions.some((s) => s.id === session.id);
      const nextSessions = exists
        ? prev.sessions.map((s) => (s.id === session.id ? session : s))
        : [session, ...prev.sessions];
      return { ...prev, sessions: nextSessions };
    });
  };

  const handleDeleteSession = async (sessionId: string): Promise<boolean> => {
    const res = await deleteArenaSession(sessionId);
    if (!res.ok) return false;
    setData((prev) => ({
      ...prev,
      sessions: prev.sessions.filter((s) => s.id !== sessionId),
    }));
    setSelectedSession((prev) => (prev?.id === sessionId ? null : prev));
    setResumedSession((prev) => (prev?.id === sessionId ? null : prev));
    return true;
  };

  const handleToggleRankingExclusion = async (
    sessionId: string,
    excludeFromRanking: boolean,
  ): Promise<ArenaSession | null> => {
    const res = await setArenaSessionRankingExclusion(sessionId, excludeFromRanking);
    if (!res.ok || !res.session) return null;
    const synced = res.session as unknown as ArenaSession;
    handleSessionSynced(synced);
    setSelectedSession((prev) => (prev?.id === sessionId ? synced : prev));
    return synced;
  };

  const handleSessionAbandoned = (sessionId: string) => {
    setData((prev) => ({
      ...prev,
      sessions: prev.sessions.filter((s) => s.id !== sessionId),
    }));
    setSelectedSession((prev) => (prev?.id === sessionId ? null : prev));
    setResumedSession(null);
    setView("lobby");
  };

  useEffect(() => {
    let cancelled = false;
    void loadArenaHubData(initialSnapshot).then((fresh) => {
      if (cancelled) return;
      setData((prev) => ({
        ...prev,
        connected: fresh.connected || prev.connected,
        bots: fresh.bots.length > 0 ? fresh.bots : prev.bots,
        models: fresh.models.length > 0 ? fresh.models : prev.models,
        skills: fresh.skills.length > 0 ? fresh.skills : prev.skills,
        domainPrefs:
          Object.keys(prev.domainPrefs.customOrder ?? {}).length > 0
            ? prev.domainPrefs
            : fresh.domainPrefs,
        tierRouting: fresh.tierRouting,
        sessions: fresh.sessions,
        promptBank: fresh.promptBank,
        solveChallenges: fresh.solveChallenges,
      }));
    });
    return () => {
      cancelled = true;
    };
  }, [initialSnapshot]);

  const bots = data.bots;
  const models = data.models;
  const sessions = data.sessions;

  // Background active match reminder (running or judging)
  const runningSessions = useMemo(() => sessions.filter((s) => s.phase === "running"), [sessions]);
  const judgingSessions = useMemo(() => sessions.filter((s) => s.phase === "judging"), [sessions]);

  useEffect(() => {
    if (!animationsActive || view !== "lobby" || (runningSessions.length === 0 && judgingSessions.length === 0)) return;
    const t = window.setInterval(async () => {
      for (const s of runningSessions) {
        const fresh = await fetchArenaSession(s.id);
        if (fresh) handleSessionSynced(fresh as unknown as ArenaSession);
      }
    }, 4000);
    return () => window.clearInterval(t);
  }, [animationsActive, view, runningSessions, judgingSessions]);

  const handleResumeFromAny = async (s: ArenaSession) => {
    const fresh = await fetchArenaSession(s.id);
    setResumedSession((fresh ?? (s as unknown as ArenaV2Session)));
    setHistoryOpen(false);
    setView("battle");
  };

  const ringItems = useMemo(() => {
    if (bots.length === 0) return [];
    return RINGS.map((ring) => {
      const radius = ring.diameter / 2;
      const nodes = Array.from({ length: ring.count }, (_, idx) => {
        const angleRad = (idx / ring.count) * Math.PI * 2;
        const x = radius + Math.cos(angleRad) * radius;
        const y = radius + Math.sin(angleRad) * radius;
        const bot = bots[(ring.offsetBotIdx + idx) % bots.length]!;
        return {
          key: `${ring.id}_${idx}_${bot.id}`,
          bot,
          x,
          y,
          idx,
        };
      });
      return { ring, nodes };
    });
  }, [bots]);

  const handleWake = (key: string, idx: number) => {
    const state = REACTIONS[idx % REACTIONS.length]!;
    setAwake((prev) => ({ ...prev, [key]: state }));
    window.setTimeout(() => {
      setAwake((prev) => {
        const copy = { ...prev };
        delete copy[key];
        return copy;
      });
    }, 1500);
  };

  const isBattle = view === "battle";
  const isSubSurface = isBattle || rankingsOpen || historyOpen;
  const orbitPlayState = animationsActive ? "running" : "paused";

  return (
    <div className="arena-lab-root pure-white-bg" style={{ display: "flex", flexDirection: "column" }}>
      {/* Architectural dot matrix + 3 orbit tracks unfold smoothly at 0ms (480ms) */}
      <div className="arena-stage-unfold">
        {/* Ultra-subtle fine white-on-white architectural dot matrix */}
        <div
          style={{
            position: "absolute",
            inset: 0,
            backgroundImage: "radial-gradient(circle at 1px 1px, rgba(15, 23, 42, 0.045) 1px, transparent 0)",
            backgroundSize: "28px 28px",
            pointerEvents: "none",
          }}
        />

        {/* Quiet inner stage ring */}
        <div
          className="bg-orbit-track"
          style={{
            width: 340,
            height: 340,
            transform: "translate(-50%, -50%)",
          }}
        />

        {/* Slow counter-rotating ambient AI avatar orbits */}
        {ringItems.map(({ ring, nodes }) => (
          <div
            key={ring.id}
            className="bg-orbit-track"
            style={{
              width: ring.diameter,
              height: ring.diameter,
              borderStyle: ring.dashed ? "dashed" : "solid",
              borderColor: ring.dashed ? "rgba(15, 23, 42, 0.05)" : "rgba(15, 23, 42, 0.04)",
              animation: `${ring.direction === "cw" ? "orbitCW" : "orbitCCW"} ${ring.durationSec}s linear infinite`,
              animationPlayState: orbitPlayState,
              zIndex: ring.id === "outer" ? 3 : 4,
            }}
          >
            {nodes.map(({ key, bot, x, y, idx }) => {
              const state = awake[key];
              const globalIdx = ring.offsetBotIdx + idx;
              const popDelayMs = Math.min(260, 70 + Math.round(globalIdx * 8.2));
              return (
                <div
                  key={key}
                  style={{
                    position: "absolute",
                    left: x,
                    top: y,
                    pointerEvents: "auto",
                    animation: `${ring.direction === "cw" ? "keepUprightCW" : "keepUprightCCW"} ${ring.durationSec}s linear infinite`,
                    animationPlayState: orbitPlayState,
                  }}
                >
                  <div className="arena-avatar-pop" style={{ animationDelay: `${popDelayMs}ms` }}>
                    <div
                      className={`bg-avatar-node ${isSubSurface ? "is-receded" : ""} ${state ? "is-awake" : ""}`}
                      onClick={() => handleWake(key, idx)}
                    >
                      <div
                        style={{
                          animation: `ambientBob ${4.2 + (idx % 4) * 0.5}s ease-in-out ${(idx * 0.35) % 2.4}s infinite`,
                          animationPlayState: orbitPlayState,
                        }}
                      >
                        <BotAvatar
                          bot={bot}
                          size={ring.avatarSize}
                          state={state ?? "idle"}
                          playing={animationsActive}
                        />
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ))}
      </div>

      {/* Soft radial veil in center (gentler in active match/rankings views so ambient orbits remain cohesive) */}
      <div className={`center-white-veil ${isSubSurface ? "is-battle" : ""}`} />

      {view === "battle" ? (
        <MatchBattleView
          key={resumedSession?.id ?? "new"}
          models={models}
          promptBank={data.promptBank}
          solveChallenges={data.solveChallenges}
          skills={data.skills}
          initialActiveSession={resumedSession}
          onPromptBankAdded={handlePromptBankAdded}
          onSessionSynced={handleSessionSynced as never}
          onSessionAbandoned={handleSessionAbandoned}
          onBack={() => {
            setResumedSession(null);
            setView("lobby");
          }}
        />
      ) : rankingsOpen || historyOpen ? null : (
        <>
          {/* Background Running / Pending-Judge Reminder Pill */}
          {(runningSessions.length > 0 || judgingSessions.length > 0) && (
            <div
              style={{
                position: "absolute",
                top: 22,
                left: "50%",
                transform: "translateX(-50%)",
                zIndex: 20,
              }}
            >
              <button
                type="button"
                className="arena-controls-enter"
                onClick={() => void handleResumeFromAny((runningSessions[0] ?? judgingSessions[0])!)}
                style={{
                  height: 36,
                  padding: "0 14px",
                  borderRadius: 999,
                  border: "1px solid rgba(15, 23, 42, 0.1)",
                  background: "rgba(255, 255, 255, 0.94)",
                  backdropFilter: "blur(14px)",
                  WebkitBackdropFilter: "blur(14px)",
                  boxShadow: "0 10px 28px rgba(15, 23, 42, 0.08)",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 8,
                  fontSize: 12.5,
                  fontWeight: 600,
                  color: "#18181b",
                  cursor: "pointer",
                }}
              >
                <span
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: 999,
                    background: runningSessions.length > 0 ? "#0ea5e9" : "#f59e0b",
                  }}
                />
                <span>
                  {runningSessions.length > 0
                    ? `${runningSessions.length} 场比赛正在后台进行中`
                    : `${judgingSessions.length} 场比赛已出结果，待你排名揭牌`}
                </span>
                <ArrowRight size={13} style={{ color: "#71717a" }} />
              </button>
            </div>
          )}
          {/* Center Hero: 模型实验室 + 开始比赛 */}
          <main
            style={{
              position: "relative",
              zIndex: 12,
              flex: 1,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: 28,
              pointerEvents: "none",
            }}
          >
            <div className="arena-hero-enter" style={{ textAlign: "center", pointerEvents: "auto" }}>
              <div
                style={{
                  fontSize: 12,
                  fontWeight: 700,
                  letterSpacing: "0.22em",
                  color: "#a1a1aa",
                  marginBottom: 10,
                }}
              >
                3PACE MODEL LAB
              </div>
              <h1
                style={{
                  fontSize: 54,
                  fontWeight: 850,
                  letterSpacing: "-0.04em",
                  lineHeight: 1.08,
                  color: "#18181b",
                }}
              >
                模型实验室
              </h1>
            </div>

            <div className="arena-hero-enter" style={{ pointerEvents: "auto", animationDelay: "160ms" }}>
              <button
                type="button"
                className="start-match-btn"
                onClick={() => setView("battle")}
              >
                <Swords size={18} strokeWidth={2.2} />
                <span>开始比赛</span>
              </button>
            </div>
          </main>

          {/* Right Side Floating Buttons: 排名 & 历史记录 */}
          <aside
            style={{
              position: "absolute",
              right: 28,
              top: "50%",
              transform: "translateY(-50%)",
              zIndex: 15,
            }}
          >
            <div
              className="arena-controls-enter"
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "flex-end",
                gap: 12,
              }}
            >
              <button
                type="button"
                className="side-entry-btn"
                onClick={() => {
                  setHistoryOpen(false);
                  setRankingsOpen(true);
                }}
              >
                <Trophy size={16} strokeWidth={2} />
                <span>模型排名</span>
              </button>

              <button
                type="button"
                className="side-entry-btn"
                onClick={() => {
                  setRankingsOpen(false);
                  setSelectedSession(sessions[0] ?? null);
                  setHistoryOpen(true);
                }}
              >
                <History size={16} strokeWidth={2} />
                <span>历史记录</span>
              </button>
            </div>
          </aside>
        </>
      )}

      {rankingsOpen && (
        <RankingsOverlay
          models={models}
          sessions={sessions}
          domainPrefs={data.domainPrefs}
          tierRouting={data.tierRouting}
          onDomainPrefsChange={handleDomainPrefsChange}
          onTierRoutingChange={handleTierRoutingChange}
          onClose={() => setRankingsOpen(false)}
        />
      )}

      {historyOpen && (
        <HistoryModal
          sessions={sessions}
          selectedSession={selectedSession}
          onSelectSession={setSelectedSession}
          onResumeSession={(s) => void handleResumeFromAny(s)}
          onDeleteSession={handleDeleteSession}
          onToggleRankingExclusion={handleToggleRankingExclusion}
          onClose={() => setHistoryOpen(false)}
        />
      )}
    </div>
  );
}
