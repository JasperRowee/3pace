import React, { useEffect, useMemo, useState } from "react";
import { BrandLogo } from "../../studio/BrandLogo.tsx";
import type { AiEngineId, ArenaContestantSpec, ArenaJudgeSpec, ArenaV2Session } from "@3pace/shared";
import { BotAvatar } from "@3pace/ui";
import {
  ArrowLeft,
  ArrowUp,
  BookmarkPlus,
  BookOpen,
  Check,
  FolderGit2,
  Gavel,
  Loader2,
  Plus,
  Search,
  Shuffle,
  SlidersHorizontal,
  Terminal,
  Trash2,
  User,
  X,
  Zap,
} from "lucide-react";
import { ArenaLiveStage } from "./ArenaLiveStage";
import {
  cleanModelDisplayName,
  createArenaSession,
  defaultWorkflowConfig,
  EXECUTION_STYLE_OPTIONS,
  formatEffortShortLabel,
  getModelEffortOptions,
  MASKED_CONTESTANTS,
  resolveBrandSlug,
  resolveDefaultModelEffort,
  savePromptToBank,
  SOLVE_CHALLENGE_BANK,
  VERIFICATION_MODE_OPTIONS,
  WORK_MODE_OPTIONS,
  WORKFLOW_EFFORT_OPTIONS,
} from "./data";
import type {
  ArenaMode,
  ArenaWorkflowConfig,
  EffortLevel,
  ModelBenchmarkEntry,
  PromptBankItem,
  SkillSummary,
  SolveChallengeItem,
} from "./types";
import { VendorOrbitPicker } from "./VendorOrbitPicker";

interface StagedContestant {
  id: string;
  codename: string;
  maskIdx: number;
  model: ModelBenchmarkEntry;
  isBlindRandom: boolean;
  effort?: EffortLevel;
  useSystemPrompt: boolean;
  workflow: ArenaWorkflowConfig;
}

interface StagedJudge {
  id: string;
  kind: "human" | "ai";
  label: string;
  model?: ModelBenchmarkEntry;
  effort?: EffortLevel;
}

const CODENAMES = ["选手 A", "选手 B", "选手 C", "选手 D", "选手 E", "选手 F"];

const DIFFICULTY_LABELS: Record<string, { label: string; color: string; bg: string }> = {
  beginner: { label: "初级", color: "#047857", bg: "#ecfdf5" },
  intermediate: { label: "中级", color: "#0369a1", bg: "#f0f9ff" },
  advanced: { label: "专家", color: "#7c3aed", bg: "#f5f3ff" },
};

type ActiveSurface =
  | { kind: "none" }
  | { kind: "add-contestant" }
  | { kind: "add-judge" }
  | { kind: "judge-effort"; judgeId: string }
  | { kind: "prompt-bank" }
  | { kind: "mount-repo" }
  | { kind: "inline-effort"; contestantId: string }
  | { kind: "focus-contestant"; contestantId: string; subPanel: "none" | "model" | "effort" | "workflow" };

function MiniSwitch({ checked, onChange }: { checked: boolean; onChange: (next: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={(e) => {
        e.stopPropagation();
        onChange(!checked);
      }}
      style={{
        width: 34,
        height: 20,
        borderRadius: 999,
        border: "none",
        padding: 2,
        background: checked ? "#18181b" : "#e4e4e7",
        cursor: "pointer",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: checked ? "flex-end" : "flex-start",
        transition: "background 0.16s ease",
        flexShrink: 0,
      }}
    >
      <span
        style={{
          width: 16,
          height: 16,
          borderRadius: 999,
          background: "#ffffff",
          boxShadow: "0 1px 2px rgba(15, 23, 42, 0.18)",
        }}
      />
    </button>
  );
}

function SegmentedRow<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  onChange: (next: T) => void;
}) {
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
      <span style={{ fontSize: 11.5, fontWeight: 500, color: "#71717a", flexShrink: 0 }}>{label}</span>
      <div
        style={{
          display: "inline-flex",
          padding: 2,
          borderRadius: 9,
          background: "#f4f4f5",
          gap: 2,
          flexWrap: "wrap",
          justifyContent: "flex-end",
        }}
      >
        {options.map((opt) => {
          const active = value === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              onClick={() => onChange(opt.value)}
              style={{
                height: 22,
                padding: "0 8px",
                borderRadius: 7,
                border: "none",
                background: active ? "#ffffff" : "transparent",
                color: active ? "#18181b" : "#71717a",
                boxShadow: active ? "0 1px 2px rgba(15, 23, 42, 0.08)" : "none",
                fontSize: 11,
                fontWeight: active ? 650 : 500,
                cursor: "pointer",
              }}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function MatchBattleView({
  models,
  promptBank,
  solveChallenges,
  skills,
  initialActiveSession,
  onPromptBankAdded,
  onSessionSynced,
  onSessionAbandoned,
  onBack,
}: {
  models: ModelBenchmarkEntry[];
  promptBank: PromptBankItem[];
  solveChallenges: SolveChallengeItem[];
  skills: SkillSummary[];
  initialActiveSession?: ArenaV2Session | null;
  onPromptBankAdded: (item: PromptBankItem) => void;
  onSessionSynced?: (session: ArenaV2Session) => void;
  onSessionAbandoned?: (sessionId: string) => void;
  onBack: () => void;
}) {
  const [arenaMode, setArenaMode] = useState<ArenaMode>(() =>
    initialActiveSession?.judges?.length === 0 ? "solve" : "comprehensive",
  );
  const [activeSession, setActiveSession] = useState<ArenaV2Session | null>(initialActiveSession ?? null);
  const [solveMaxRounds, setSolveMaxRounds] = useState<3 | 5 | 10>(5);
  const [launching, setLaunching] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [contestants, setContestants] = useState<StagedContestant[]>([]);
  const [judges, setJudges] = useState<StagedJudge[]>([
    { id: "judge_human_me", kind: "human", label: "我 · 主评委" },
  ]);
  const [surface, setSurface] = useState<ActiveSurface>({ kind: "none" });
  const [prompt, setPrompt] = useState("");
  const [bankQuery, setBankQuery] = useState("");
  const [bankCategory, setBankCategory] = useState<string>("全部");
  const [bankDifficulty, setBankDifficulty] = useState<string>("all");
  const [solveQuery, setSolveQuery] = useState("");
  const [solveCategory, setSolveCategory] = useState<string>("全部");
  const [solveDifficulty, setSolveDifficulty] = useState<string>("all");
  const [selectedSolveItem, setSelectedSolveItem] = useState<SolveChallengeItem | null>(null);
  const [mountedRepoPath, setMountedRepoPath] = useState("");
  const [customVerifyCmd, setCustomVerifyCmd] = useState("");
  const [skillQuery, setSkillQuery] = useState("");
  const [savingPrompt, setSavingPrompt] = useState(false);
  const [savedToast, setSavedToast] = useState(false);

  // Esc closes any active floating surface
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSurface({ kind: "none" });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const connectedModels = useMemo(() => {
    const conn = models.filter((m) => m.connected !== false);
    return conn.length > 0 ? conn : models;
  }, [models]);

  const bankCategories = useMemo(() => {
    const set = new Set<string>();
    promptBank.forEach((p) => {
      if (p.category) set.add(p.category);
    });
    return ["全部", ...Array.from(set)];
  }, [promptBank]);

  const filteredBank = useMemo(() => {
    const q = bankQuery.trim().toLowerCase();
    return promptBank.filter((item) => {
      if (bankCategory !== "全部" && item.category !== bankCategory) return false;
      if (bankDifficulty !== "all" && item.difficulty !== bankDifficulty) return false;
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        item.prompt.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q)
      );
    });
  }, [promptBank, bankCategory, bankDifficulty, bankQuery]);

  const solveCategories = useMemo(() => {
    const set = new Set<string>();
    solveChallenges.forEach((c) => {
      if (c.category) set.add(c.category);
    });
    return ["全部", ...Array.from(set)];
  }, [solveChallenges]);

  const filteredSolveBank = useMemo(() => {
    const q = solveQuery.trim().toLowerCase();
    return solveChallenges.filter((item) => {
      if (solveCategory !== "全部" && item.category !== solveCategory) return false;
      if (solveDifficulty !== "all" && item.difficulty !== solveDifficulty) return false;
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        item.prompt.toLowerCase().includes(q) ||
        item.codebaseMeta.toLowerCase().includes(q) ||
        (item.source ?? "").toLowerCase().includes(q)
      );
    });
  }, [solveChallenges, solveCategory, solveDifficulty, solveQuery]);

  const filteredSkills = useMemo(() => {
    const q = skillQuery.trim().toLowerCase();
    if (!q) return skills.slice(0, 18);
    return skills.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        (s.description ?? "").toLowerCase().includes(q) ||
        s.id.toLowerCase().includes(q),
    );
  }, [skills, skillQuery]);

  const reindex = (list: StagedContestant[]): StagedContestant[] =>
    list.map((item, idx) => ({
      ...item,
      codename: CODENAMES[idx] ?? `选手 ${idx + 1}`,
    }));

  const addContestant = (model: ModelBenchmarkEntry, effort?: EffortLevel, isBlindRandom = false) => {
    if (contestants.length >= 6) return;
    const usedMasks = new Set(contestants.map((c) => c.maskIdx));
    let nextMask = contestants.length % MASKED_CONTESTANTS.length;
    for (let i = 0; i < MASKED_CONTESTANTS.length; i++) {
      if (!usedMasks.has(i)) {
        nextMask = i;
        break;
      }
    }
    const resolvedEffort = effort ?? resolveDefaultModelEffort(model, "medium");
    const next: StagedContestant = {
      id: `stage_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      codename: CODENAMES[contestants.length] ?? `选手 ${contestants.length + 1}`,
      maskIdx: nextMask,
      model,
      isBlindRandom,
      effort: resolvedEffort,
      useSystemPrompt: false,
      workflow: defaultWorkflowConfig(),
    };
    setContestants((prev) => reindex([...prev, next]));
    setSurface({ kind: "none" });
  };

  const addBlindRandom = () => {
    if (contestants.length >= 6 || connectedModels.length === 0) return;
    const usedIds = new Set(contestants.map((c) => c.model.model));
    const available = connectedModels.filter((m) => !usedIds.has(m.model));
    const pool = available.length > 0 ? available : connectedModels;
    const picked = pool[Math.floor(Math.random() * pool.length)]!;
    addContestant(picked, resolveDefaultModelEffort(picked, "medium"), true);
  };

  const removeContestant = (id: string) => {
    setContestants((prev) => reindex(prev.filter((c) => c.id !== id)));
    setSurface((cur) =>
      (cur.kind === "focus-contestant" || cur.kind === "inline-effort") && cur.contestantId === id
        ? { kind: "none" }
        : cur,
    );
  };

  const updateContestant = (id: string, patch: Partial<StagedContestant>) => {
    setContestants((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  };

  const updateContestantWorkflow = (id: string, patch: Partial<ArenaWorkflowConfig>) => {
    setContestants((prev) =>
      prev.map((c) => (c.id === id ? { ...c, workflow: { ...c.workflow, ...patch } } : c)),
    );
  };

  const toggleContestantSkill = (id: string, skillId: string) => {
    setContestants((prev) =>
      prev.map((c) => {
        if (c.id !== id) return c;
        const curr = c.workflow.skillIds;
        const next = curr.includes(skillId) ? curr.filter((x) => x !== skillId) : [...curr, skillId];
        return { ...c, workflow: { ...c.workflow, skillIds: next } };
      }),
    );
  };

  const hasHumanJudge = judges.some((j) => j.kind === "human");
  const judgeModelIds = useMemo(
    () => new Set(judges.filter((j) => j.kind === "ai" && j.model).map((j) => j.model!.model)),
    [judges],
  );

  const toggleHumanJudge = () => {
    if (hasHumanJudge) {
      setJudges((prev) => prev.filter((j) => j.kind !== "human"));
    } else {
      setJudges((prev) => [{ id: "judge_human_me", kind: "human", label: "我 · 主评委" }, ...prev]);
    }
  };

  const addAiJudge = (model: ModelBenchmarkEntry, effort?: EffortLevel) => {
    if (judgeModelIds.has(model.model)) return;
    const resolvedEffort = effort ?? resolveDefaultModelEffort(model, "high");
    setJudges((prev) => [
      ...prev,
      {
        id: `judge_ai_${Date.now()}_${model.model}`,
        kind: "ai",
        label: cleanModelDisplayName(model.displayName),
        model,
        effort: resolvedEffort,
      },
    ]);
    setSurface({ kind: "none" });
  };

  const updateJudgeEffort = (id: string, effort: EffortLevel) => {
    setJudges((prev) => prev.map((j) => (j.id === id ? { ...j, effort } : j)));
  };

  const removeJudge = (id: string) => {
    setJudges((prev) => prev.filter((j) => j.id !== id));
    setSurface((cur) => (cur.kind === "judge-effort" && cur.judgeId === id ? { kind: "none" } : cur));
  };

  const handleSaveCustomPrompt = async () => {
    const trimmed = prompt.trim();
    if (!trimmed || savingPrompt) return;
    setSavingPrompt(true);
    const title = trimmed.split("\n")[0]!.slice(0, 22) + (trimmed.length > 22 ? "…" : "");
    const created = await savePromptToBank({
      title,
      category: "自定义",
      difficulty: "intermediate",
      prompt: trimmed,
    });
    setSavingPrompt(false);
    if (created) {
      onPromptBankAdded(created);
      setSavedToast(true);
      window.setTimeout(() => setSavedToast(false), 1800);
    }
  };

  const focusedContestant =
    surface.kind === "focus-contestant"
      ? contestants.find((c) => c.id === surface.contestantId) ?? null
      : null;

  const canStart = contestants.length >= 1 && prompt.trim().length > 0 && !launching;

  const handleLaunchMatch = async () => {
    if (!canStart) return;
    setLaunchError(null);
    setLaunching(true);
    setSurface({ kind: "none" });

    const finalPrompt =
      arenaMode === "solve" && (selectedSolveItem || mountedRepoPath.trim() || customVerifyCmd.trim())
        ? [
            prompt.trim(),
            selectedSolveItem?.starterCode
              ? `\n\n当前有问题的起始代码 (${selectedSolveItem.targetFile || "solution.mjs"}):\n\`\`\`js\n${selectedSolveItem.starterCode.trim()}\n\`\`\``
              : "",
            mountedRepoPath.trim() ? `\n[工作目录] ${mountedRepoPath.trim()}` : "",
            customVerifyCmd.trim()
              ? `\n[验收命令] ${customVerifyCmd.trim()}`
              : selectedSolveItem?.verifyCommand
                ? `\n[验收命令] ${selectedSolveItem.verifyCommand}`
                : "",
          ]
            .filter(Boolean)
            .join("")
        : prompt.trim();

    // True Blind Test: Fisher-Yates shuffle contestant order & assign fresh neutral #1..#N codenames
    const shuffled = [...contestants];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
    }

    const contestantSpecs: ArenaContestantSpec[] = shuffled.map((c, idx) => {
      const mask = MASKED_CONTESTANTS[idx % MASKED_CONTESTANTS.length]!;
      return {
        id: c.id,
        codename: `匿名 #${idx + 1}`,
        avatarColor: mask.color,
        avatarShape: mask.shape,
        engine: c.model.engine as AiEngineId,
        model: c.model.model,
        effortLevel: c.effort ?? "medium",
        useSystemPrompt: c.useSystemPrompt,
        workflow: c.useSystemPrompt ? c.workflow : null,
      };
    });

    // Solve mode has NO judges — objective pass/fail only!
    const judgeSpecs: ArenaJudgeSpec[] =
      arenaMode === "solve"
        ? []
        : judges.map((j, idx) => ({
            id: j.id,
            codename: j.label,
            avatarColor: idx % 2 === 0 ? "teal" : "violet",
            avatarShape: "pebble",
            kind: j.kind,
            ...(j.kind === "ai" && j.model
              ? {
                  engine: j.model.engine as AiEngineId,
                  model: j.model.model,
                  effortLevel: j.effort ?? "high",
                }
              : {}),
          }));

    const res = await createArenaSession({
      prompt: finalPrompt,
      mediaKind: arenaMode === "solve" ? "code" : "auto",
      contestants: contestantSpecs,
      judges: judgeSpecs,
    });

    setLaunching(false);
    if (res.ok && res.session) {
      setActiveSession(res.session);
      onSessionSynced?.(res.session);
    } else {
      setLaunchError(res.error || "发起比赛失败，请检查 3pace 本机服务状态");
    }
  };

  const handleAbandonSetup = () => {
    setContestants([]);
    setPrompt("");
    setSelectedSolveItem(null);
    setMountedRepoPath("");
    setCustomVerifyCmd("");
    setLaunchError(null);
    setSurface({ kind: "none" });
    onBack();
  };

  if (activeSession) {
    return (
      <ArenaLiveStage
        initialSession={activeSession}
        arenaMode={arenaMode}
        solveChallenge={arenaMode === "solve" ? selectedSolveItem : null}
        solveMaxRounds={solveMaxRounds}
        mountedRepoPath={mountedRepoPath}
        customVerifyCmd={customVerifyCmd}
        onSessionUpdated={onSessionSynced}
        onSessionAbandoned={(sessionId) => {
          setActiveSession(null);
          if (onSessionAbandoned) {
            onSessionAbandoned(sessionId);
          } else {
            onBack();
          }
        }}
        onBackToSetup={() => {
          setActiveSession(null);
        }}
        onExitToLobby={() => {
          setActiveSession(null);
          onBack();
        }}
      />
    );
  }

  return (
    <div
      onClick={() => {
        if (surface.kind !== "none") setSurface({ kind: "none" });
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
      {/* Floating Minimal Top Bar with 3-Column Alignment */}
      <header
        style={{
          position: "absolute",
          top: 20,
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
              onBack();
            }}
            className="stage-pill-btn"
          >
            <ArrowLeft size={14} />
            <span>返回大厅</span>
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              handleAbandonSetup();
            }}
            className="stage-pill-btn is-danger"
            title="清空当前配置并返回大厅"
          >
            <X size={13.5} />
            <span>放弃比赛</span>
          </button>
        </div>

        {/* True-centered Apple-style Mode Switcher: 综合竞技 | 攻坚解题 */}
        <div
          onClick={(e) => e.stopPropagation()}
          style={{
            justifySelf: "center",
            pointerEvents: "auto",
            display: "inline-flex",
            alignItems: "center",
            padding: 3,
            borderRadius: 999,
            background: "rgba(244, 244, 245, 0.88)",
            backdropFilter: "blur(14px)",
            WebkitBackdropFilter: "blur(14px)",
            border: "1px solid rgba(15, 23, 42, 0.06)",
            boxShadow: "0 4px 16px rgba(15, 23, 42, 0.04)",
          }}
        >
          {(
            [
              { id: "comprehensive" as const, label: "综合竞技" },
              { id: "solve" as const, label: "攻坚解题" },
            ] as const
          ).map((tab) => {
            const active = arenaMode === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setArenaMode(tab.id);
                  setSurface({ kind: "none" });
                  setLaunchError(null);
                }}
                style={{
                  height: 30,
                  padding: "0 15px",
                  borderRadius: 999,
                  border: "none",
                  background: active ? "#ffffff" : "transparent",
                  color: active ? "#18181b" : "#71717a",
                  boxShadow: active ? "0 1px 4px rgba(15, 23, 42, 0.09)" : "none",
                  fontSize: 12.5,
                  fontWeight: active ? 650 : 500,
                  cursor: "pointer",
                  transition: "all 0.16s ease",
                }}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, justifySelf: "end", pointerEvents: "auto" }}>
          <span
            style={{
              height: 36,
              padding: "0 13px",
              borderRadius: 999,
              background: "rgba(255, 255, 255, 0.88)",
              backdropFilter: "blur(12px)",
              WebkitBackdropFilter: "blur(12px)",
              border: "1px solid rgba(15, 23, 42, 0.08)",
              fontSize: 12,
              fontWeight: 550,
              color: "#71717a",
              display: "inline-flex",
              alignItems: "center",
            }}
          >
            {contestants.length === 0 ? "尚未入席" : `${contestants.length} 位选手`} ·{" "}
            {arenaMode === "comprehensive" ? `${judges.length} 位评委` : `最多 ${solveMaxRounds} 轮`}
          </span>

          {contestants.length < 6 && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                addBlindRandom();
              }}
              className="stage-pill-btn"
            >
              <Shuffle size={13} />
              <span>随机盲抽 +1</span>
            </button>
          )}
        </div>
      </header>

      {/* Upper Row: Comprehensive Mode -> Judges Row | Solve Mode -> Clean Airy Stage */}
      {arenaMode === "comprehensive" ? (
      <section
        style={{
          position: "relative",
          zIndex: 24,
          paddingTop: 72,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 10,
        }}
      >
        <div
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            fontSize: 11,
            fontWeight: 600,
            letterSpacing: "0.08em",
            color: "#a1a1aa",
          }}
        >
          <Gavel size={11.5} />
          <span>评委席</span>
        </div>

        <div
          onClick={(e) => e.stopPropagation()}
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            flexWrap: "wrap",
            gap: 8,
            maxWidth: 760,
            padding: "0 24px",
          }}
        >
          {judges.map((j) => {
            const slug = j.model ? resolveBrandSlug(j.model.model, j.model.engine, j.model.vendor) : null;
            const judgeNativeOpts = j.model ? getModelEffortOptions(j.model) : [];
            const judgeEffort = j.effort;
            const judgeEffortLabel = formatEffortShortLabel(judgeEffort, j.model);
            const isEditingJudgeEffort = surface.kind === "judge-effort" && surface.judgeId === j.id;
            return (
              <div
                key={j.id}
                style={{
                  position: "relative",
                  height: 32,
                  padding: "0 6px 0 8px",
                  borderRadius: 999,
                  background: "rgba(255, 255, 255, 0.94)",
                  backdropFilter: "blur(10px)",
                  WebkitBackdropFilter: "blur(10px)",
                  border: "1px solid rgba(15, 23, 42, 0.08)",
                  boxShadow: "0 2px 8px rgba(15, 23, 42, 0.03)",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  fontSize: 12,
                  fontWeight: 600,
                  color: "#18181b",
                }}
              >
                {j.kind === "human" ? (
                  <span
                    style={{
                      width: 19,
                      height: 19,
                      borderRadius: 999,
                      background: "#18181b",
                      color: "#ffffff",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <User size={11} />
                  </span>
                ) : (
                  <span
                    style={{
                      width: 19,
                      height: 19,
                      borderRadius: 999,
                      background: "#fafafa",
                      border: "1px solid rgba(15, 23, 42, 0.07)",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <BrandLogo slug={slug!} name={j.label} size={18} iconSize={12} bare />
                  </span>
                )}
                <span>{j.label}</span>

                {j.kind === "ai" && judgeNativeOpts.length > 0 && (
                  isEditingJudgeEffort ? (
                    <div
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 2,
                        padding: 2,
                        borderRadius: 999,
                        background: "#f4f4f5",
                      }}
                    >
                      {judgeNativeOpts.map((opt) => {
                        const active = judgeEffort === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() => {
                              updateJudgeEffort(j.id, opt.value as EffortLevel);
                              setSurface({ kind: "none" });
                            }}
                            style={{
                              height: 20,
                              padding: "0 6px",
                              borderRadius: 999,
                              border: "none",
                              background: active ? "#18181b" : "transparent",
                              color: active ? "#ffffff" : "#71717a",
                              fontSize: 10,
                              fontWeight: 650,
                              cursor: "pointer",
                            }}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setSurface({ kind: "judge-effort", judgeId: j.id })}
                      title="点击调整 AI 评委思考强度"
                      style={{
                        height: 20,
                        padding: "0 7px",
                        borderRadius: 999,
                        border: "none",
                        background: "#f4f4f5",
                        color: "#52525b",
                        fontSize: 10,
                        fontWeight: 650,
                        cursor: "pointer",
                      }}
                    >
                      {judgeEffortLabel}
                    </button>
                  )
                )}

                <button
                  type="button"
                  onClick={() => removeJudge(j.id)}
                  title="移出评委席"
                  style={{
                    width: 18,
                    height: 18,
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
                  <X size={11} />
                </button>
              </div>
            );
          })}

          {!hasHumanJudge && (
            <button
              type="button"
              onClick={toggleHumanJudge}
              style={{
                height: 32,
                padding: "0 12px",
                borderRadius: 999,
                border: "1px dashed rgba(15, 23, 42, 0.16)",
                background: "rgba(255, 255, 255, 0.72)",
                color: "#71717a",
                fontSize: 11.5,
                fontWeight: 550,
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                cursor: "pointer",
              }}
            >
              <User size={11.5} />
              <span>+ 我</span>
            </button>
          )}

          <button
            type="button"
            onClick={() =>
              setSurface((cur) => (cur.kind === "add-judge" ? { kind: "none" } : { kind: "add-judge" }))
            }
            style={{
              height: 32,
              padding: "0 12px",
              borderRadius: 999,
              border: surface.kind === "add-judge" ? "1px solid #18181b" : "1px dashed rgba(15, 23, 42, 0.16)",
              background: surface.kind === "add-judge" ? "#18181b" : "rgba(255, 255, 255, 0.8)",
              color: surface.kind === "add-judge" ? "#ffffff" : "#52525b",
              fontSize: 11.5,
              fontWeight: 600,
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              cursor: "pointer",
              transition: "all 0.16s ease",
            }}
          >
            <Plus size={12} />
            <span>添加 AI 评委</span>
          </button>
        </div>

        {/* Radial Vendor Logo Orbital Picker for AI Judges (zero modal, with custom effort!) */}
        {surface.kind === "add-judge" && (
          <div style={{ marginTop: 4, zIndex: 35 }}>
            <VendorOrbitPicker
              models={models}
              excludeModelIds={judgeModelIds}
              defaultPreferredEffort="high"
              compact
              onSelect={(m, effort) => addAiJudge(m, effort)}
            />
          </div>
        )}
      </section>
      ) : (
        mountedRepoPath.trim() ? (
          <section
            style={{
              position: "relative",
              zIndex: 24,
              paddingTop: 74,
              display: "flex",
              justifyContent: "center",
            }}
          >
            <span
              onClick={(e) => e.stopPropagation()}
              style={{
                height: 30,
                padding: "0 12px",
                borderRadius: 999,
                background: "rgba(255, 255, 255, 0.92)",
                border: "1px solid rgba(15, 23, 42, 0.08)",
                fontSize: 11.5,
                fontWeight: 550,
                color: "#52525b",
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
              }}
            >
              <FolderGit2 size={12} />
              <span>{mountedRepoPath.trim()}</span>
              {customVerifyCmd.trim() && (
                <span style={{ color: "#a1a1aa" }}>· {customVerifyCmd.trim()}</span>
              )}
            </span>
          </section>
        ) : (
          <div style={{ height: 56 }} />
        )
      )}

      {/* Center Spatial Stage — Pure White Orbital Floor */}
      <main
        style={{
          flex: 1,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          padding: "24px 24px 128px",
          gap: 24,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "flex-start",
            justifyContent: "center",
            flexWrap: "wrap",
            gap: 54,
            maxWidth: 1040,
            padding: "18px 28px 0",
          }}
        >
          {contestants.map((c) => {
            const mask = MASKED_CONTESTANTS[c.maskIdx % MASKED_CONTESTANTS.length]!;
            const isFocused = surface.kind === "focus-contestant" && surface.contestantId === c.id;
            const isReceded = surface.kind === "focus-contestant" && surface.contestantId !== c.id;
            const isInlineEffort = surface.kind === "inline-effort" && surface.contestantId === c.id;
            const brandSlug = resolveBrandSlug(c.model.model, c.model.engine, c.model.vendor);
            const cleanName = cleanModelDisplayName(c.model.displayName);
            const nativeEffortOpts = getModelEffortOptions(c.model);
            const effortLabel = formatEffortShortLabel(c.effort, c.model);
            const focusSubPanel = isFocused ? surface.subPanel : "none";

            return (
              <div
                key={c.id}
                onClick={(e) => {
                  e.stopPropagation();
                  setSurface((cur) => {
                    if (cur.kind === "focus-contestant" && cur.contestantId === c.id) {
                      return { kind: "none" };
                    }
                    return { kind: "focus-contestant", contestantId: c.id, subPanel: "none" };
                  });
                }}
                className={`stage-contestant ${isFocused ? "is-focused" : ""} ${isReceded ? "is-receded" : ""}`}
                style={{
                  position: "relative",
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  gap: 10,
                  width: 148,
                  cursor: "pointer",
                  zIndex: isFocused ? 20 : 2,
                  transition: "opacity 0.2s ease, transform 0.24s cubic-bezier(0.2, 0.8, 0.2, 1)",
                }}
              >
                {/* Spatial Focus Orbit — 4 Satellite Controls around the Avatar */}
                {isFocused && (
                  <>
                    {/* Top-Left: Swap Model / Blind */}
                    <button
                      type="button"
                      className={`orbit-sat-btn ${focusSubPanel === "model" ? "is-active" : ""}`}
                      style={{ top: -18, left: -34, animationDelay: "0ms" }}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSurface({
                          kind: "focus-contestant",
                          contestantId: c.id,
                          subPanel: focusSubPanel === "model" ? "none" : "model",
                        });
                      }}
                    >
                      {c.isBlindRandom ? (
                        <Shuffle size={12} />
                      ) : (
                        <BrandLogo slug={brandSlug} name={cleanName} size={14} iconSize={12} bare />
                      )}
                      <span>{c.isBlindRandom ? "盲抽" : "换模型"}</span>
                    </button>

                    {/* Top-Right: Native Effort Level (only if model supports effort) */}
                    {nativeEffortOpts.length > 0 && (
                      <button
                        type="button"
                        className={`orbit-sat-btn ${focusSubPanel === "effort" ? "is-active" : ""}`}
                        style={{ top: -18, right: -38, animationDelay: "40ms" }}
                        onClick={(e) => {
                          e.stopPropagation();
                          setSurface({
                            kind: "focus-contestant",
                            contestantId: c.id,
                            subPanel: focusSubPanel === "effort" ? "none" : "effort",
                          });
                        }}
                      >
                        <Zap size={11.5} />
                        <span>强度 · {effortLabel}</span>
                      </button>
                    )}

                    {/* Bottom-Left: Native ⇄ 3pace Workflow */}
                    <button
                      type="button"
                      className={`orbit-sat-btn ${focusSubPanel === "workflow" || c.useSystemPrompt ? "is-active" : ""}`}
                      style={{ top: 56, left: -46, animationDelay: "70ms" }}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSurface({
                          kind: "focus-contestant",
                          contestantId: c.id,
                          subPanel: focusSubPanel === "workflow" ? "none" : "workflow",
                        });
                      }}
                    >
                      <SlidersHorizontal size={11.5} />
                      <span>
                        {c.useSystemPrompt
                          ? `工作流${c.workflow.skillIds.length > 0 ? ` · ${c.workflow.skillIds.length}` : ""}`
                          : "原生模式"}
                      </span>
                    </button>

                    {/* Bottom-Right: Remove */}
                    <button
                      type="button"
                      className="orbit-sat-btn is-danger"
                      style={{ top: 56, right: -28, animationDelay: "100ms" }}
                      onClick={(e) => {
                        e.stopPropagation();
                        removeContestant(c.id);
                      }}
                    >
                      <Trash2 size={11.5} />
                      <span>移除</span>
                    </button>
                  </>
                )}

                {/* Hover quick-remove × when not focused */}
                {!isFocused && (
                  <button
                    type="button"
                    className="stage-remove-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      removeContestant(c.id);
                    }}
                    title="移除该选手"
                  >
                    <X size={11} />
                  </button>
                )}

                {/* Clean floating Avatar (NO ugly circular ring!) */}
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    gap: 8,
                    transition: "transform 0.22s cubic-bezier(0.22, 1, 0.36, 1)",
                    transform: isFocused ? "translateY(-4px) scale(1.07)" : "scale(1)",
                  }}
                >
                  <BotAvatar
                    bot={{
                      id: c.id,
                      name: c.codename,
                      avatarShape: mask.shape,
                      avatarColor: mask.color,
                    }}
                    size={84}
                    state={isFocused ? "happy" : "idle"}
                  />
                  <div
                    style={{
                      width: isFocused ? 60 : 50,
                      height: 7,
                      borderRadius: 999,
                      background: isFocused
                        ? "radial-gradient(closest-side, rgba(15, 23, 42, 0.16), transparent)"
                        : "radial-gradient(closest-side, rgba(15, 23, 42, 0.1), transparent)",
                      transition: "width 0.22s ease, background 0.22s ease",
                    }}
                  />
                </div>

                {/* Codename + Model Label */}
                <div style={{ textAlign: "center", display: "flex", flexDirection: "column", alignItems: "center", gap: 4 }}>
                  <div style={{ fontSize: 13.5, fontWeight: 700, color: "#18181b" }}>{c.codename}</div>
                  <div
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 4,
                      fontSize: 11,
                      color: "#71717a",
                      maxWidth: 148,
                    }}
                  >
                    {!c.isBlindRandom && (
                      <BrandLogo slug={brandSlug} name={cleanName} size={13} iconSize={11} bare />
                    )}
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {c.isBlindRandom ? "盲抽 · 隐藏" : cleanName}
                    </span>
                  </div>

                  {/* Inline Native Effort Pill (shows ONLY this model's supported effort tiers!) */}
                  <div style={{ display: "flex", alignItems: "center", gap: 4, flexWrap: "wrap", justifyContent: "center", marginTop: 1 }}>
                    {nativeEffortOpts.length > 0 && (
                      isInlineEffort ? (
                        <div
                          onClick={(e) => e.stopPropagation()}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 2,
                            padding: 2,
                            borderRadius: 999,
                            background: "#ffffff",
                            border: "1px solid rgba(15, 23, 42, 0.12)",
                            boxShadow: "0 6px 16px rgba(15, 23, 42, 0.08)",
                          }}
                        >
                          {nativeEffortOpts.map((opt) => {
                            const active = c.effort === opt.value;
                            return (
                              <button
                                key={opt.value}
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  updateContestant(c.id, { effort: opt.value as EffortLevel });
                                  setSurface({ kind: "none" });
                                }}
                                style={{
                                  height: 20,
                                  padding: "0 7px",
                                  borderRadius: 999,
                                  border: "none",
                                  background: active ? "#18181b" : "transparent",
                                  color: active ? "#ffffff" : "#71717a",
                                  fontSize: 10,
                                  fontWeight: 650,
                                  cursor: "pointer",
                                }}
                              >
                                {opt.label}
                              </button>
                            );
                          })}
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSurface({ kind: "inline-effort", contestantId: c.id });
                          }}
                          title="点击原地切换该模型的思考强度"
                          style={{
                            border: "none",
                            fontSize: 10,
                            fontWeight: 600,
                            padding: "2px 8px",
                            borderRadius: 999,
                            background: "#f4f4f5",
                            color: "#52525b",
                            cursor: "pointer",
                          }}
                        >
                          思考 · {effortLabel}
                        </button>
                      )
                    )}

                    {c.useSystemPrompt && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSurface({ kind: "focus-contestant", contestantId: c.id, subPanel: "workflow" });
                        }}
                        style={{
                          border: "none",
                          fontSize: 9.5,
                          fontWeight: 600,
                          padding: "2px 7px",
                          borderRadius: 999,
                          background: "#18181b",
                          color: "#ffffff",
                          cursor: "pointer",
                        }}
                      >
                        工作流
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}

          {/* Circular Spatial "+" Summoning Ring */}
          {contestants.length < 6 && surface.kind !== "focus-contestant" && (
            <div
              onClick={(e) => e.stopPropagation()}
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 10,
                width: contestants.length === 0 ? 220 : 120,
              }}
            >
              <button
                type="button"
                className={`stage-add-ring ${surface.kind === "add-contestant" ? "is-open" : ""}`}
                onClick={() =>
                  setSurface((cur) =>
                    cur.kind === "add-contestant" ? { kind: "none" } : { kind: "add-contestant" },
                  )
                }
                style={{
                  width: contestants.length === 0 ? 88 : 78,
                  height: contestants.length === 0 ? 88 : 78,
                }}
              >
                <Plus size={contestants.length === 0 ? 26 : 22} strokeWidth={1.8} />
              </button>
              <div style={{ textAlign: "center" }}>
                <div style={{ fontSize: 13.5, fontWeight: 650, color: "#18181b" }}>
                  {contestants.length === 0 ? "添加参赛选手" : "继续加人"}
                </div>
                {contestants.length === 0 && (
                  <div style={{ fontSize: 11.5, color: "#a1a1aa", marginTop: 3 }}>
                    点击展开已登录厂商 Logo 轨道
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Radial Vendor Logo Orbital Picker for Adding a Contestant (zero modal!) */}
        {surface.kind === "add-contestant" && (
          <div style={{ marginTop: -4, zIndex: 30 }}>
            <VendorOrbitPicker
              models={models}
              onSelect={(m, effort) => addContestant(m, effort, false)}
              onRandom={addBlindRandom}
              randomLabel="随机盲抽一位上场"
              satellitePlacement="around"
            />
          </div>
        )}

        {/* Focused Contestant Inline Sub-Panels (Model / Effort / Real 3pace Workflow) */}
        {focusedContestant && surface.kind === "focus-contestant" && surface.subPanel === "model" && (
          <div style={{ zIndex: 30 }}>
            <VendorOrbitPicker
              models={models}
              defaultPreferredEffort={focusedContestant.effort ?? "medium"}
              onSelect={(m, effort) => {
                updateContestant(focusedContestant.id, { model: m, effort, isBlindRandom: false });
                setSurface({ kind: "focus-contestant", contestantId: focusedContestant.id, subPanel: "none" });
              }}
              onRandom={() => {
                const picked = connectedModels[Math.floor(Math.random() * connectedModels.length)];
                if (picked) {
                  updateContestant(focusedContestant.id, {
                    model: picked,
                    effort: resolveDefaultModelEffort(picked, "medium"),
                    isBlindRandom: true,
                  });
                }
                setSurface({ kind: "focus-contestant", contestantId: focusedContestant.id, subPanel: "none" });
              }}
              randomLabel="切换为随机盲抽（隐藏身份）"
              satellitePlacement="around"
            />
          </div>
        )}

        {focusedContestant && surface.kind === "focus-contestant" && surface.subPanel === "effort" && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="focus-sub-card"
            style={{
              padding: "9px 14px",
              borderRadius: 999,
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
            }}
          >
            <span style={{ fontSize: 11.5, fontWeight: 600, color: "#71717a", marginRight: 4 }}>
              {cleanModelDisplayName(focusedContestant.model.displayName)} · 思考强度
            </span>
            {getModelEffortOptions(focusedContestant.model).map((opt) => {
              const active = focusedContestant.effort === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => {
                    updateContestant(focusedContestant.id, { effort: opt.value as EffortLevel });
                    setSurface({ kind: "focus-contestant", contestantId: focusedContestant.id, subPanel: "none" });
                  }}
                  style={{
                    height: 28,
                    padding: "0 12px",
                    borderRadius: 999,
                    border: "none",
                    background: active ? "#18181b" : "#f4f4f5",
                    color: active ? "#ffffff" : "#52525b",
                    fontSize: 12,
                    fontWeight: 650,
                    cursor: "pointer",
                  }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        )}

        {/* Real 3pace Workflow Config Glass Card (matches ArenaV2Workspace.tsx 1:1) */}
        {focusedContestant && surface.kind === "focus-contestant" && surface.subPanel === "workflow" && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="focus-sub-card"
            style={{
              width: "min(520px, calc(100vw - 48px))",
              borderRadius: 18,
              padding: "14px 16px",
              display: "flex",
              flexDirection: "column",
              gap: 12,
            }}
          >
            {/* System Prompt Master Toggle */}
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
              <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                <span style={{ fontSize: 13, fontWeight: 650, color: "#18181b" }}>系统提示词</span>
                <span style={{ fontSize: 11, color: "#a1a1aa" }}>
                  {focusedContestant.useSystemPrompt
                    ? "工作流模式 · 按下方 3pace 工作流与技能配置执行"
                    : "原生模式 · 仅发送题目本身，无额外系统提示"}
                </span>
              </div>
              <MiniSwitch
                checked={focusedContestant.useSystemPrompt}
                onChange={(next) => updateContestant(focusedContestant.id, { useSystemPrompt: next })}
              />
            </div>

            {focusedContestant.useSystemPrompt && (
              <div
                style={{
                  borderTop: "1px solid rgba(15, 23, 42, 0.06)",
                  paddingTop: 12,
                  display: "flex",
                  flexDirection: "column",
                  gap: 10,
                }}
              >
                <SegmentedRow
                  label="工作方式"
                  options={WORK_MODE_OPTIONS}
                  value={focusedContestant.workflow.workMode}
                  onChange={(workMode) => updateContestantWorkflow(focusedContestant.id, { workMode })}
                />

                {/* 规格拆分 + 执行审批 */}
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      padding: "7px 10px",
                      borderRadius: 10,
                      background: "#fafafa",
                      border: "1px solid rgba(15, 23, 42, 0.06)",
                    }}
                  >
                    <div>
                      <div style={{ fontSize: 11.5, fontWeight: 600, color: "#18181b" }}>规格拆分</div>
                      <div style={{ fontSize: 10, color: "#a1a1aa" }}>先拆规格再实现</div>
                    </div>
                    <MiniSwitch
                      checked={focusedContestant.workflow.specEnabled}
                      onChange={(specEnabled) => updateContestantWorkflow(focusedContestant.id, { specEnabled })}
                    />
                  </div>

                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      padding: "7px 10px",
                      borderRadius: 10,
                      background: "#fafafa",
                      border: "1px solid rgba(15, 23, 42, 0.06)",
                    }}
                  >
                    <div>
                      <div style={{ fontSize: 11.5, fontWeight: 600, color: "#18181b" }}>执行审批</div>
                      <div style={{ fontSize: 10, color: "#a1a1aa" }}>执行前暂停确认</div>
                    </div>
                    <MiniSwitch
                      checked={focusedContestant.workflow.approvalRequired}
                      onChange={(approvalRequired) =>
                        updateContestantWorkflow(focusedContestant.id, { approvalRequired })
                      }
                    />
                  </div>
                </div>

                <SegmentedRow
                  label="执行方式"
                  options={EXECUTION_STYLE_OPTIONS}
                  value={focusedContestant.workflow.executionStyle}
                  onChange={(executionStyle) =>
                    updateContestantWorkflow(focusedContestant.id, { executionStyle })
                  }
                />

                <SegmentedRow
                  label="验收方式"
                  options={VERIFICATION_MODE_OPTIONS}
                  value={focusedContestant.workflow.verificationMode}
                  onChange={(verificationMode) =>
                    updateContestantWorkflow(focusedContestant.id, { verificationMode })
                  }
                />

                <SegmentedRow
                  label="派单思考强度"
                  options={WORKFLOW_EFFORT_OPTIONS}
                  value={focusedContestant.workflow.dispatchEffort}
                  onChange={(dispatchEffort) =>
                    updateContestantWorkflow(focusedContestant.id, { dispatchEffort })
                  }
                />

                {/* Real Local 3pace Skills Picker */}
                <div style={{ borderTop: "1px solid rgba(15, 23, 42, 0.06)", paddingTop: 10, display: "flex", flexDirection: "column", gap: 8 }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <span style={{ fontSize: 11.5, fontWeight: 600, color: "#71717a" }}>
                      技能选择{" "}
                      <span style={{ fontWeight: 400, color: "#a1a1aa" }}>
                        已选 {focusedContestant.workflow.skillIds.length} / {skills.length}
                      </span>
                    </span>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      {focusedContestant.workflow.skillIds.length > 0 && (
                        <button
                          type="button"
                          onClick={() => updateContestantWorkflow(focusedContestant.id, { skillIds: [] })}
                          style={{
                            border: "none",
                            background: "transparent",
                            color: "#a1a1aa",
                            fontSize: 11,
                            cursor: "pointer",
                          }}
                        >
                          清空
                        </button>
                      )}
                      <div
                        style={{
                          height: 24,
                          width: 140,
                          borderRadius: 999,
                          border: "1px solid rgba(15, 23, 42, 0.08)",
                          background: "#fafafa",
                          padding: "0 8px",
                          display: "flex",
                          alignItems: "center",
                          gap: 4,
                        }}
                      >
                        <Search size={11} style={{ color: "#a1a1aa" }} />
                        <input
                          value={skillQuery}
                          onChange={(e) => setSkillQuery(e.target.value)}
                          placeholder="搜索技能…"
                          style={{ flex: 1, minWidth: 0, border: "none", background: "transparent", fontSize: 11, outline: "none", color: "#18181b" }}
                        />
                      </div>
                    </div>
                  </div>

                  <div
                    className="scroll-thin"
                    style={{
                      maxHeight: 108,
                      overflowY: "auto",
                      display: "flex",
                      flexWrap: "wrap",
                      gap: 5,
                    }}
                  >
                    {filteredSkills.map((sk) => {
                      const active = focusedContestant.workflow.skillIds.includes(sk.id);
                      return (
                        <button
                          key={sk.id}
                          type="button"
                          onClick={() => toggleContestantSkill(focusedContestant.id, sk.id)}
                          title={sk.description ?? undefined}
                          style={{
                            height: 24,
                            padding: "0 9px",
                            borderRadius: 999,
                            border: active ? "1px solid #18181b" : "1px solid rgba(15, 23, 42, 0.08)",
                            background: active ? "#18181b" : "#ffffff",
                            color: active ? "#ffffff" : "#52525b",
                            fontSize: 11,
                            fontWeight: active ? 600 : 500,
                            cursor: "pointer",
                          }}
                        >
                          {sk.name}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {contestants.length > 0 && surface.kind === "none" && (
          <div style={{ fontSize: 11.5, color: "#a1a1aa" }}>
            点击选手头像展开环绕操控圈 · 或直接点下方强度标签原地切换
          </div>
        )}

        {launchError && (
          <div
            style={{
              padding: "8px 14px",
              borderRadius: 999,
              background: "#fef2f2",
              border: "1px solid rgba(220, 38, 38, 0.2)",
              fontSize: 12,
              color: "#b91c1c",
            }}
          >
            {launchError}
          </div>
        )}
      </main>

      {/* Prompt Bank / Solve Challenge Bank Floating Drawer (click outside or Esc automatically collapses!) */}
      {surface.kind === "prompt-bank" && (
        <div
          onClick={(e) => e.stopPropagation()}
          style={{
            position: "absolute",
            left: "50%",
            bottom: 84,
            transform: "translateX(-50%)",
            width: "min(700px, calc(100% - 40px))",
            maxHeight: "54vh",
            zIndex: 35,
            borderRadius: 20,
            background: "rgba(255, 255, 255, 0.96)",
            backdropFilter: "blur(18px)",
            WebkitBackdropFilter: "blur(18px)",
            border: "1px solid rgba(15, 23, 42, 0.08)",
            boxShadow: "0 20px 56px rgba(15, 23, 42, 0.12), 0 2px 8px rgba(15, 23, 42, 0.04)",
            display: "flex",
            flexDirection: "column",
            overflow: "hidden",
          }}
        >
          {arenaMode === "comprehensive" ? (
            <>
              <div
                style={{
                  padding: "12px 16px",
                  borderBottom: "1px solid rgba(15, 23, 42, 0.06)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <BookOpen size={14} style={{ color: "#18181b" }} />
                  <span style={{ fontSize: 13, fontWeight: 700, color: "#18181b" }}>综合竞技题库</span>
                  <span style={{ fontSize: 11.5, color: "#a1a1aa" }}>{promptBank.length} 题 · 开源 + 本机</span>
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <div
                    style={{
                      height: 28,
                      width: 170,
                      borderRadius: 999,
                      border: "1px solid rgba(15, 23, 42, 0.08)",
                      background: "#fafafa",
                      padding: "0 10px",
                      display: "flex",
                      alignItems: "center",
                      gap: 5,
                    }}
                  >
                    <Search size={12} style={{ color: "#a1a1aa" }} />
                    <input
                      value={bankQuery}
                      onChange={(e) => setBankQuery(e.target.value)}
                      placeholder="搜索赛题…"
                      style={{ flex: 1, minWidth: 0, border: "none", background: "transparent", fontSize: 11.5, outline: "none", color: "#18181b" }}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => setSurface({ kind: "none" })}
                    style={{
                      width: 26,
                      height: 26,
                      borderRadius: 999,
                      border: "none",
                      background: "#f4f4f5",
                      color: "#71717a",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      cursor: "pointer",
                    }}
                  >
                    <X size={13} />
                  </button>
                </div>
              </div>

              <div
                style={{
                  padding: "8px 16px",
                  borderBottom: "1px solid rgba(15, 23, 42, 0.05)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  flexWrap: "wrap",
                }}
              >
                <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                  {bankCategories.map((cat) => {
                    const active = bankCategory === cat;
                    return (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => setBankCategory(cat)}
                        style={{
                          height: 24,
                          padding: "0 9px",
                          borderRadius: 999,
                          border: "none",
                          background: active ? "#18181b" : "transparent",
                          color: active ? "#ffffff" : "#71717a",
                          fontSize: 11,
                          fontWeight: active ? 600 : 500,
                          cursor: "pointer",
                        }}
                      >
                        {cat}
                      </button>
                    );
                  })}
                </div>

                <div style={{ display: "flex", gap: 4 }}>
                  {(["all", "beginner", "intermediate", "advanced"] as const).map((diff) => {
                    const active = bankDifficulty === diff;
                    const label = diff === "all" ? "全部难度" : DIFFICULTY_LABELS[diff]!.label;
                    return (
                      <button
                        key={diff}
                        type="button"
                        onClick={() => setBankDifficulty(diff)}
                        style={{
                          height: 22,
                          padding: "0 8px",
                          borderRadius: 999,
                          border: "none",
                          background: active ? "#f4f4f5" : "transparent",
                          color: active ? "#18181b" : "#a1a1aa",
                          fontSize: 10.5,
                          fontWeight: active ? 650 : 500,
                          cursor: "pointer",
                        }}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div
                className="scroll-thin"
                style={{
                  flex: 1,
                  overflowY: "auto",
                  padding: 12,
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))",
                  gap: 8,
                }}
              >
                {filteredBank.map((item) => {
                  const diff = DIFFICULTY_LABELS[item.difficulty] ?? { label: item.difficulty, color: "#71717a", bg: "#f4f4f5" };
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setPrompt(item.prompt);
                        setSurface({ kind: "none" });
                        setLaunchError(null);
                      }}
                      style={{
                        textAlign: "left",
                        padding: "10px 12px",
                        borderRadius: 12,
                        border: "1px solid rgba(15, 23, 42, 0.07)",
                        background: "#ffffff",
                        cursor: "pointer",
                        display: "flex",
                        flexDirection: "column",
                        gap: 5,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                        <span style={{ fontSize: 12.5, fontWeight: 650, color: "#18181b", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {item.title}
                        </span>
                        <span style={{ fontSize: 10, fontWeight: 600, padding: "1px 6px", borderRadius: 5, color: diff.color, background: diff.bg, flexShrink: 0 }}>
                          {diff.label}
                        </span>
                      </div>
                      <div
                        style={{
                          fontSize: 11,
                          color: "#71717a",
                          lineHeight: 1.45,
                          display: "-webkit-box",
                          WebkitLineClamp: 2,
                          WebkitBoxOrient: "vertical",
                          overflow: "hidden",
                        }}
                      >
                        {item.prompt}
                      </div>
                      <div style={{ fontSize: 10, color: "#a1a1aa" }}>{item.category}</div>
                    </button>
                  );
                })}
              </div>
            </>
          ) : (
            <>
              <div
                style={{
                  padding: "12px 16px",
                  borderBottom: "1px solid rgba(15, 23, 42, 0.06)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <Terminal size={14} style={{ color: "#18181b" }} />
                  <span style={{ fontSize: 13, fontWeight: 700, color: "#18181b" }}>攻坚解题题库</span>
                  <span style={{ fontSize: 11.5, color: "#a1a1aa" }}>{solveChallenges.length} 题 · 真单测多轮闯关</span>
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <div
                    style={{
                      height: 28,
                      width: 170,
                      borderRadius: 999,
                      border: "1px solid rgba(15, 23, 42, 0.08)",
                      background: "#fafafa",
                      padding: "0 10px",
                      display: "flex",
                      alignItems: "center",
                      gap: 5,
                    }}
                  >
                    <Search size={12} style={{ color: "#a1a1aa" }} />
                    <input
                      value={solveQuery}
                      onChange={(e) => setSolveQuery(e.target.value)}
                      placeholder="搜索屎山 / 竞态 / 排错…"
                      style={{ flex: 1, minWidth: 0, border: "none", background: "transparent", fontSize: 11.5, outline: "none", color: "#18181b" }}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => setSurface({ kind: "none" })}
                    style={{
                      width: 26,
                      height: 26,
                      borderRadius: 999,
                      border: "none",
                      background: "#f4f4f5",
                      color: "#71717a",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      cursor: "pointer",
                    }}
                  >
                    <X size={13} />
                  </button>
                </div>
              </div>

              <div
                style={{
                  padding: "8px 16px",
                  borderBottom: "1px solid rgba(15, 23, 42, 0.05)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  flexWrap: "wrap",
                }}
              >
                <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                  {solveCategories.map((cat) => {
                    const active = solveCategory === cat;
                    return (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => setSolveCategory(cat)}
                        style={{
                          height: 24,
                          padding: "0 9px",
                          borderRadius: 999,
                          border: "none",
                          background: active ? "#18181b" : "transparent",
                          color: active ? "#ffffff" : "#71717a",
                          fontSize: 11,
                          fontWeight: active ? 600 : 500,
                          cursor: "pointer",
                        }}
                      >
                        {cat}
                      </button>
                    );
                  })}
                </div>

                <div style={{ display: "flex", gap: 4 }}>
                  {(["all", "beginner", "intermediate", "advanced"] as const).map((diff) => {
                    const active = solveDifficulty === diff;
                    const label = diff === "all" ? "全部难度" : DIFFICULTY_LABELS[diff]!.label;
                    return (
                      <button
                        key={diff}
                        type="button"
                        onClick={() => setSolveDifficulty(diff)}
                        style={{
                          height: 22,
                          padding: "0 8px",
                          borderRadius: 999,
                          border: "none",
                          background: active ? "#f4f4f5" : "transparent",
                          color: active ? "#18181b" : "#a1a1aa",
                          fontSize: 10.5,
                          fontWeight: active ? 650 : 500,
                          cursor: "pointer",
                        }}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div
                className="scroll-thin"
                style={{
                  flex: 1,
                  overflowY: "auto",
                  padding: 12,
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fill, minmax(300px, 1fr))",
                  gap: 8,
                }}
              >
                {filteredSolveBank.map((item) => {
                  const diff = DIFFICULTY_LABELS[item.difficulty] ?? { label: item.difficulty, color: "#71717a", bg: "#f4f4f5" };
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setSelectedSolveItem(item);
                        setPrompt(item.prompt);
                        setSurface({ kind: "none" });
                        setLaunchError(null);
                      }}
                      style={{
                        textAlign: "left",
                        padding: "11px 12px",
                        borderRadius: 12,
                        border: selectedSolveItem?.id === item.id ? "1.5px solid #18181b" : "1px solid rgba(15, 23, 42, 0.07)",
                        background: "#ffffff",
                        cursor: "pointer",
                        display: "flex",
                        flexDirection: "column",
                        gap: 6,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                        <span style={{ fontSize: 12.5, fontWeight: 650, color: "#18181b", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {item.title}
                        </span>
                        <span style={{ fontSize: 10, fontWeight: 600, padding: "1px 6px", borderRadius: 5, color: diff.color, background: diff.bg, flexShrink: 0 }}>
                          {diff.label}
                        </span>
                      </div>
                      <div style={{ fontSize: 10.5, color: "#71717a" }}>{item.codebaseMeta}</div>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, marginTop: 2 }}>
                        <span
                          style={{
                            fontSize: 10.5,
                            fontWeight: 600,
                            color: "#047857",
                            background: "#ecfdf5",
                            padding: "2px 7px",
                            borderRadius: 6,
                          }}
                        >
                          {item.source || item.verifyCommand}
                        </span>
                        <span style={{ fontSize: 10, color: "#a1a1aa" }}>{item.category}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>
      )}

      {/* Mount Local Repo Floating Card (Solve Mode only, click outside collapses!) */}
      {arenaMode === "solve" && surface.kind === "mount-repo" && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="focus-sub-card"
          style={{
            position: "absolute",
            left: "50%",
            bottom: 84,
            transform: "translateX(-50%)",
            width: "min(520px, calc(100% - 40px))",
            zIndex: 35,
            borderRadius: 18,
            padding: "14px 16px",
            display: "flex",
            flexDirection: "column",
            gap: 10,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <span style={{ fontSize: 12.5, fontWeight: 650, color: "#18181b", display: "inline-flex", alignItems: "center", gap: 6 }}>
              <FolderGit2 size={13.5} />
              挂载本地项目目录（自动开隔离 Worktree）
            </span>
            <button
              type="button"
              onClick={() => setSurface({ kind: "none" })}
              style={{ width: 24, height: 24, borderRadius: 999, border: "none", background: "#f4f4f5", color: "#71717a", display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer" }}
            >
              <X size={12} />
            </button>
          </div>
          <input
            value={mountedRepoPath}
            onChange={(e) => setMountedRepoPath(e.target.value)}
            placeholder="例如：/Users/sen/Code/3pace"
            style={{
              height: 34,
              padding: "0 12px",
              borderRadius: 10,
              border: "1px solid rgba(15, 23, 42, 0.1)",
              background: "#fafafa",
              fontSize: 12,
              color: "#18181b",
              outline: "none",
            }}
          />
          <input
            value={customVerifyCmd}
            onChange={(e) => setCustomVerifyCmd(e.target.value)}
            placeholder="客观验收命令（例如：pnpm test 或 pytest）"
            style={{
              height: 34,
              padding: "0 12px",
              borderRadius: 10,
              border: "1px solid rgba(15, 23, 42, 0.1)",
              background: "#fafafa",
              fontSize: 12,
              color: "#18181b",
              outline: "none",
            }}
          />
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <button
              type="button"
              onClick={() => {
                setMountedRepoPath("/Users/sen/Code/3pace");
                setCustomVerifyCmd("pnpm test");
              }}
              style={{
                height: 26,
                padding: "0 10px",
                borderRadius: 999,
                border: "1px solid rgba(15, 23, 42, 0.08)",
                background: "#ffffff",
                color: "#52525b",
                fontSize: 11,
                cursor: "pointer",
              }}
            >
              快捷填入 3pace 仓库
            </button>
            <button
              type="button"
              onClick={() => setSurface({ kind: "none" })}
              style={{
                height: 28,
                padding: "0 14px",
                borderRadius: 999,
                border: "none",
                background: "#18181b",
                color: "#ffffff",
                fontSize: 11.5,
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              确认挂载
            </button>
          </div>
        </div>
      )}

      {/* Bottom Floating Spotlight Prompt Capsule */}
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          position: "absolute",
          left: "50%",
          bottom: 24,
          transform: "translateX(-50%)",
          width: "min(680px, calc(100% - 40px))",
          zIndex: 25,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "7px 8px 7px 10px",
            borderRadius: 999,
            background: "rgba(255, 255, 255, 0.94)",
            backdropFilter: "blur(16px)",
            WebkitBackdropFilter: "blur(16px)",
            border: "1px solid rgba(15, 23, 42, 0.09)",
            boxShadow: "0 12px 36px rgba(15, 23, 42, 0.08), 0 2px 6px rgba(15, 23, 42, 0.03)",
          }}
        >
          <button
            type="button"
            onClick={() =>
              setSurface((cur) => (cur.kind === "prompt-bank" ? { kind: "none" } : { kind: "prompt-bank" }))
            }
            style={{
              height: 34,
              padding: "0 12px",
              borderRadius: 999,
              border: surface.kind === "prompt-bank" ? "1px solid #18181b" : "1px solid rgba(15, 23, 42, 0.08)",
              background: surface.kind === "prompt-bank" ? "#18181b" : "#fafafa",
              color: surface.kind === "prompt-bank" ? "#ffffff" : "#52525b",
              fontSize: 12,
              fontWeight: 600,
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              cursor: "pointer",
              flexShrink: 0,
            }}
          >
            {arenaMode === "comprehensive" ? <BookOpen size={13} /> : <Terminal size={13} />}
            <span>{arenaMode === "comprehensive" ? "题库" : "解题库"}</span>
            <span style={{ fontSize: 10.5, opacity: 0.7 }}>
              {arenaMode === "comprehensive" ? promptBank.length : solveChallenges.length}
            </span>
          </button>

          {arenaMode === "solve" && (
            <>
              <button
                type="button"
                onClick={() =>
                  setSolveMaxRounds((cur) => (cur === 3 ? 5 : cur === 5 ? 10 : 3))
                }
                title="点击切换多轮闯关上限（未通过自动喂回报错继续修复）"
                style={{
                  height: 34,
                  padding: "0 10px",
                  borderRadius: 999,
                  border: "1px solid rgba(15, 23, 42, 0.08)",
                  background: "#fafafa",
                  color: "#52525b",
                  fontSize: 11.5,
                  fontWeight: 600,
                  cursor: "pointer",
                  flexShrink: 0,
                }}
              >
                ≤{solveMaxRounds}轮
              </button>
              <button
                type="button"
                onClick={() =>
                  setSurface((cur) => (cur.kind === "mount-repo" ? { kind: "none" } : { kind: "mount-repo" }))
                }
                title="挂载本地项目目录并在隔离沙盒中跑真实测试"
                style={{
                  height: 34,
                  padding: "0 11px",
                  borderRadius: 999,
                  border:
                    surface.kind === "mount-repo" || mountedRepoPath.trim()
                      ? "1px solid #18181b"
                      : "1px solid rgba(15, 23, 42, 0.08)",
                  background: surface.kind === "mount-repo" ? "#18181b" : "#fafafa",
                  color: surface.kind === "mount-repo" ? "#ffffff" : "#52525b",
                  fontSize: 11.5,
                  fontWeight: 600,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  cursor: "pointer",
                  flexShrink: 0,
                }}
              >
                <FolderGit2 size={13} />
                <span>{mountedRepoPath.trim() ? "已挂载" : "本地目录"}</span>
              </button>
            </>
          )}

          <input
            value={prompt}
            onChange={(e) => {
              setPrompt(e.target.value);
              if (launchError) setLaunchError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && canStart) {
                e.preventDefault();
                void handleLaunchMatch();
              }
            }}
            placeholder={
              arenaMode === "solve"
                ? contestants.length === 0
                  ? "选择开源/屎山解题库，或挂载本地目录测试几轮通关…"
                  : contestants.length === 1
                    ? "单人隔离攻坚 · 没过自动重试，看几轮通过…"
                    : "描述要解决的工程问题，各选手真跑单测看几轮通关…"
                : contestants.length === 0
                  ? "文案 / 前端审美 / 后端架构 / 推理… 点左侧选题或自己出题"
                  : contestants.length === 1
                    ? "单人隔离测试 · 输入任意题目或从左侧题库选择…"
                    : "输入综合竞技题目，开赛后自动洗牌真盲测…"
            }
            style={{
              flex: 1,
              minWidth: 0,
              border: "none",
              background: "transparent",
              color: "#18181b",
              fontSize: 13.5,
              outline: "none",
              padding: "0 4px",
            }}
          />

          {arenaMode === "comprehensive" && prompt.trim().length > 0 && (
            <button
              type="button"
              onClick={() => void handleSaveCustomPrompt()}
              disabled={savingPrompt}
              title="将当前自定义题目存入题库"
              style={{
                height: 30,
                padding: "0 10px",
                borderRadius: 999,
                border: "1px solid rgba(15, 23, 42, 0.08)",
                background: savedToast ? "#ecfdf5" : "#fafafa",
                color: savedToast ? "#047857" : "#71717a",
                fontSize: 11,
                fontWeight: 600,
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                cursor: "pointer",
                flexShrink: 0,
              }}
            >
              {savedToast ? <Check size={12} /> : <BookmarkPlus size={12} />}
              <span>{savedToast ? "已存题库" : "存题库"}</span>
            </button>
          )}

          <button
            type="button"
            disabled={!canStart}
            onClick={() => void handleLaunchMatch()}
            title={canStart ? (contestants.length === 1 ? "开始单人隔离测试" : "开赛") : "请先添加至少 1 位选手并输入题目"}
            style={{
              width: 36,
              height: 36,
              borderRadius: 999,
              border: "none",
              background: canStart ? "#18181b" : "#e4e4e7",
              color: canStart ? "#ffffff" : "#a1a1aa",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: canStart ? "pointer" : "not-allowed",
              transition: "background 0.16s ease",
              flexShrink: 0,
            }}
          >
            {launching ? <Loader2 size={15} className="spin" /> : <ArrowUp size={16} strokeWidth={2.4} />}
          </button>
        </div>
      </div>
    </div>
  );
}
