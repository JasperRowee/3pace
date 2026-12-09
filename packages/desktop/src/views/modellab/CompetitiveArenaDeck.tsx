import type {
  AiEngineId,
  AppBootstrapSnapshot,
  ArenaContestantRunState,
  ArenaContestantSpec,
  ArenaV2Session,
} from "@3pace/shared";
import { BotAvatar, Button } from "@3pace/ui";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Clock,
  Eye,
  FilePlus2,
  Flame,
  History,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Shuffle,
  Square,
  Swords,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { desktopApi } from "../../lib/api.ts";
import { StreamingMarkdown } from "../messages/StreamingMarkdown.tsx";

type ModelEntry = AppBootstrapSnapshot["models"][number];

export interface CompetitiveArenaDeckProps {
  mode: "arena" | "history";
  models: ModelEntry[];
  onSwitchMode?: (mode: "arena" | "history") => void;
  onToast?: (msg: string) => void;
}

type DomainKey = "overall" | "coding" | "design" | "research";
type WizardStep = 1 | 2 | 3;

const DOMAIN_TABS: Array<{ id: DomainKey; label: string }> = [
  { id: "overall", label: "全能" },
  { id: "coding", label: "编码" },
  { id: "design", label: "设计" },
  { id: "research", label: "调研" },
];

const DUEL_PRESETS: Array<{ label: string; domain: DomainKey; prompt: string }> = [
  {
    label: "架构与算法",
    domain: "coding",
    prompt: "设计一个支持多端离线同步 + 乐观更新的本地优先任务队列数据结构（给出 TypeScript 核心类型与冲突解决策略）。",
  },
  {
    label: "商业分析",
    domain: "research",
    prompt: "对比 Stripe Issuing、Marqeta、Lithic 三家虚拟卡发卡 SaaS 的定价逻辑、目标客群与亚太区落地难点，给出一份简洁决策表。",
  },
  {
    label: "产品设计",
    domain: "design",
    prompt: "为一个多 AI 协作客户端设计「讨论模式 → 确认方案 → 热气泡执行」的完整交互状态机与异常兜底原则。",
  },
  {
    label: "故障排查",
    domain: "coding",
    prompt: "一个 Node.js 服务偶发主线程卡死 30 秒且 CPU 飙到 90%，列出 5 个最常见根因、对应定位命令与根治方案。",
  },
];

const VERDICT_REASONS = ["逻辑更稳", "速度更快", "细节更全", "审美更好"] as const;

const MASKED_LOOKS = [
  { shape: "squircle:diagonal:shades", color: "blue", codename: "选手 A" },
  { shape: "hex:stripes:shades", color: "orange", codename: "选手 B" },
  { shape: "scallop:rings:shades", color: "violet", codename: "选手 C" },
  { shape: "arch:prism:shades", color: "cyan", codename: "选手 D" },
];

const WIZARD_STEPS: ReadonlyArray<{ step: WizardStep; title: string }> = [
  { step: 1, title: "加选手" },
  { step: 2, title: "选题目" },
  { step: 3, title: "比赛现场" },
];

function formatDuration(ms?: number | null): string {
  if (!ms || ms <= 0) return "0.0s";
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatTokens(n?: number | null): string {
  if (!n || n <= 0) return "0";
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function resolveSessionStatusBadge(session: ArenaV2Session): {
  label: string;
  color: string;
  bg: string;
  unfinalized: boolean;
} {
  if (session.phase === "running") {
    return {
      label: "进行中",
      color: "#EF4444",
      bg: "color-mix(in srgb, #EF4444 12%, transparent)",
      unfinalized: true,
    };
  }
  if (session.phase === "revealed") {
    return {
      label: "已定型",
      color: "var(--status-online)",
      bg: "color-mix(in srgb, var(--status-online) 12%, transparent)",
      unfinalized: false,
    };
  }
  return {
    label: "待定型",
    color: "#D97706",
    bg: "color-mix(in srgb, #D97706 12%, transparent)",
    unfinalized: true,
  };
}

export function CompetitiveArenaDeck({
  mode,
  models,
  onSwitchMode,
  onToast,
}: CompetitiveArenaDeckProps) {
  const [sessions, setSessions] = useState<ArenaV2Session[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [loadingSessions, setLoadingSessions] = useState(true);

  const [wizardStep, setWizardStep] = useState<WizardStep>(1);
  const [leftModelId, setLeftModelId] = useState<string | null>(null);
  const [rightModelId, setRightModelId] = useState<string | null>(null);
  const [prompt, setPrompt] = useState("");
  const [domain, setDomain] = useState<DomainKey>("overall");
  const [launching, setLaunching] = useState(false);

  const [selectedReasons, setSelectedReasons] = useState<string[]>([]);
  const [voting, setVoting] = useState(false);
  const [adoptingId, setAdoptingId] = useState<string | null>(null);
  const [liveTick, setLiveTick] = useState(0);

  const availableModels = useMemo(() => {
    const seen = new Set<string>();
    const out: ModelEntry[] = [];
    for (const m of models) {
      if (!m.id || seen.has(m.id)) continue;
      seen.add(m.id);
      out.push(m);
    }
    return out;
  }, [models]);

  const leftModel = useMemo(
    () => availableModels.find((m) => m.id === leftModelId) ?? null,
    [availableModels, leftModelId],
  );
  const rightModel = useMemo(
    () => availableModels.find((m) => m.id === rightModelId) ?? null,
    [availableModels, rightModelId],
  );

  const loadSessions = useCallback(async () => {
    setLoadingSessions(true);
    try {
      const list = await desktopApi.fetchArenaV2Sessions();
      const sorted = [...list].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
      setSessions(sorted);
      setActiveSessionId((prev) => prev ?? sorted[0]?.id ?? null);
    } finally {
      setLoadingSessions(false);
    }
  }, []);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  useEffect(() => {
    if (mode === "history") {
      void loadSessions();
    }
  }, [mode, loadSessions]);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? null,
    [sessions, activeSessionId],
  );

  const isRunning = activeSession?.phase === "running";

  useEffect(() => {
    if (!isRunning || !activeSession?.id) return;
    const poll = window.setInterval(async () => {
      setLiveTick((v) => v + 1);
      const updated = await desktopApi.fetchArenaV2Session(activeSession.id);
      if (updated) {
        setSessions((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      }
    }, 1500);
    return () => window.clearInterval(poll);
  }, [isRunning, activeSession?.id]);

  const handleRandomPair = () => {
    if (availableModels.length < 2) {
      onToast?.("至少需要 2 个已就绪模型");
      return;
    }
    const shuffled = [...availableModels].sort(() => Math.random() - 0.5);
    setLeftModelId(shuffled[0]!.id);
    setRightModelId(shuffled[1]!.id);
  };

  const handleLaunchMatch = async () => {
    const cleanPrompt = prompt.trim();
    if (!cleanPrompt || launching) return;
    setLaunching(true);
    try {
      let pickedModels: ModelEntry[] = [];
      if (leftModel && rightModel) {
        pickedModels = [leftModel, rightModel];
      } else {
        const pool = [...availableModels].sort(() => Math.random() - 0.5);
        pickedModels = pool.slice(0, Math.min(2, pool.length));
      }
      if (pickedModels.length < 2) {
        onToast?.("至少需要 2 个已就绪模型才能开始比赛");
        return;
      }

      const contestants: ArenaContestantSpec[] = pickedModels.map((m, idx) => {
        const look = MASKED_LOOKS[idx % MASKED_LOOKS.length]!;
        return {
          id: `c_${Date.now()}_${idx}`,
          codename: look.codename,
          avatarShape: look.shape,
          avatarColor: look.color,
          engine: (m.engine || "codex") as AiEngineId,
          model: m.model || m.id,
          effortLevel: "medium",
          useSystemPrompt: true,
          workflow: { workMode: "solo", verificationMode: "basic" },
        };
      });

      const res = await desktopApi.createArenaV2Session({
        prompt: cleanPrompt,
        mediaKind: domain === "coding" ? "code" : "text",
        contestants,
        judges: [
          {
            id: "judge_human",
            codename: "主人裁判",
            avatarColor: "black",
            avatarShape: "circle:wave",
            kind: "human",
          },
        ],
      });
      if (res.ok && res.session) {
        // Immediately record in 历史记录 (sessions list) and jump to Step 3 (比赛现场)
        setSessions((prev) => [res.session!, ...prev.filter((s) => s.id !== res.session!.id)]);
        setActiveSessionId(res.session.id);
        setPrompt("");
        setSelectedReasons([]);
        setWizardStep(3);
        onToast?.("比赛已开始，已同步记录到历史记录");
      } else {
        onToast?.(res.error || "发起比赛失败");
      }
    } finally {
      setLaunching(false);
    }
  };

  const handleVerdict = async (verdict: "a" | "b" | "tie") => {
    if (!activeSession || voting || activeSession.contestants.length < 2) return;
    setVoting(true);
    try {
      const cA = activeSession.contestants[0]!;
      const cB = activeSession.contestants[1]!;
      const comment = selectedReasons.length > 0 ? selectedReasons.join(" · ") : "盲评投票";
      const scores = [
        { contestantId: cA.id, score: verdict === "a" ? 9.5 : verdict === "tie" ? 8.0 : 6.5, comment },
        { contestantId: cB.id, score: verdict === "b" ? 9.5 : verdict === "tie" ? 8.0 : 6.5, comment },
      ];
      await desktopApi.submitArenaV2HumanScores(activeSession.id, scores);
      const rev = await desktopApi.revealArenaV2Session(activeSession.id);
      if (rev.ok && rev.session) {
        setSessions((prev) => prev.map((s) => (s.id === rev.session!.id ? rev.session! : s)));
        onToast?.("已定型并揭晓真身");
      }
    } finally {
      setVoting(false);
    }
  };

  const handleAdoptWinner = async (contestant: ArenaContestantSpec, run?: ArenaContestantRunState) => {
    if (!activeSession || adoptingId) return;
    setAdoptingId(contestant.id);
    try {
      const res = await desktopApi.adoptModelLabRun(activeSession.id, {
        winnerContestantId: contestant.id,
        winnerModel: contestant.model,
        winnerEngine: contestant.engine,
        winnerOutput: run?.outputText || "",
        domain,
      });
      if (res.ok) {
        onToast?.(res.docId ? "已采纳为新文档，可前往「文档与代码」查看" : "已采纳胜者产出");
      } else {
        onToast?.(res.error || "采纳失败");
      }
    } finally {
      setAdoptingId(null);
    }
  };

  const handleStartNewMatch = () => {
    setWizardStep(1);
    setPrompt("");
    setSelectedReasons([]);
  };

  if (mode === "history") {
    return (
      <section className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <div style={{ fontSize: 12.5, color: "var(--ink-tertiary)" }}>
            点击「进行中」或「待定型」的比赛可直接回到比赛现场继续观战或裁决。
          </div>
          <Button size="xs" variant="ghost" onClick={() => void loadSessions()}>
            <RefreshCw size={12} className={loadingSessions ? "animate-spin" : ""} />
            <span>刷新</span>
          </Button>
        </div>

        {sessions.length === 0 ? (
          <div
            className="flex flex-col items-center justify-center gap-3 rounded-[16px] py-16 text-center"
            style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
          >
            <History size={24} style={{ color: "var(--ink-muted)" }} />
            <div style={{ fontSize: 13.5, color: "var(--ink-secondary)" }}>暂无比赛记录</div>
            {onSwitchMode ? (
              <Button
                size="sm"
                variant="primary"
                onClick={() => {
                  setWizardStep(1);
                  onSwitchMode("arena");
                }}
              >
                <Swords size={13} />
                <span>去竞技场开赛</span>
              </Button>
            ) : null}
          </div>
        ) : (
          sessions.map((s) => {
            const status = resolveSessionStatusBadge(s);
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => {
                  setActiveSessionId(s.id);
                  setWizardStep(3);
                  onSwitchMode?.("arena");
                }}
                className="flex w-full cursor-pointer items-center justify-between gap-4 rounded-[14px] px-4 py-3.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                style={{
                  background: "var(--bg-elevated)",
                  border: status.unfinalized
                    ? "0.5px solid var(--edge-strong)"
                    : "0.5px solid var(--edge-hairline)",
                }}
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13.5px] font-medium" style={{ color: "var(--ink-primary)" }}>
                    {s.prompt}
                  </div>
                  <div
                    className="mt-1 flex flex-wrap items-center gap-2 text-[11.5px]"
                    style={{ color: "var(--ink-tertiary)" }}
                  >
                    <span>
                      {s.contestants
                        .map((c) => (s.phase === "revealed" ? c.model : c.codename))
                        .join(" vs ")}
                    </span>
                    <span>·</span>
                    <span>
                      {new Date(s.createdAt).toLocaleString("zh-CN", {
                        month: "2-digit",
                        day: "2-digit",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </span>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span
                    className="rounded-full px-2.5 py-0.5 text-[11px] font-medium"
                    style={{ background: status.bg, color: status.color }}
                  >
                    {status.label}
                  </span>
                  {status.unfinalized ? (
                    <span className="text-[11px] font-medium" style={{ color: "var(--ink-secondary)" }}>
                      进入现场 →
                    </span>
                  ) : null}
                </div>
              </button>
            );
          })
        )}
      </section>
    );
  }

  // MODE === "arena": Clean 3-Step Wizard
  const contestants = activeSession?.contestants ?? [];
  const revealed = activeSession?.phase === "revealed";
  const allFinished =
    Boolean(activeSession) &&
    contestants.length >= 2 &&
    contestants.every((c) => {
      const r = activeSession?.runs[c.id];
      return r && (r.status === "done" || r.status === "failed");
    });

  const canProceedToStep2 = Boolean(leftModel && rightModel);

  return (
    <section className="flex flex-col gap-4">
      {/* 3-Step Wizard Bar */}
      <div
        className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] px-4 py-2.5"
        style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex items-center gap-2">
          {WIZARD_STEPS.map((item, idx) => {
            const isCurrent = wizardStep === item.step;
            const isDone = wizardStep > item.step;
            const clickable =
              item.step === 1 ||
              (item.step === 2 && canProceedToStep2) ||
              (item.step === 3 && Boolean(activeSession));
            return (
              <div key={item.step} className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={!clickable}
                  onClick={() => clickable && setWizardStep(item.step)}
                  className="inline-flex items-center gap-1.5 rounded-full border-0 px-2.5 py-1 transition-colors disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
                  style={{
                    background: isCurrent
                      ? "var(--ink-primary)"
                      : isDone
                        ? "var(--bg-subtle)"
                        : "transparent",
                    color: isCurrent
                      ? "var(--bg-canvas)"
                      : isDone
                        ? "var(--ink-primary)"
                        : "var(--ink-tertiary)",
                    fontSize: 12,
                    fontWeight: isCurrent ? 550 : 450,
                  }}
                >
                  <span className="tp-tabular">{item.step}</span>
                  <span>{item.title}</span>
                </button>
                {idx < WIZARD_STEPS.length - 1 ? (
                  <span style={{ fontSize: 11, color: "var(--ink-muted)" }}>→</span>
                ) : null}
              </div>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          {wizardStep === 3 ? (
            <Button size="xs" variant="secondary" onClick={handleStartNewMatch}>
              <Plus size={12} />
              <span>发起新比赛</span>
            </Button>
          ) : activeSession ? (
            <Button size="xs" variant="ghost" onClick={() => setWizardStep(3)}>
              <Flame size={12} />
              <span>回到当前比赛</span>
            </Button>
          ) : null}
        </div>
      </div>

      {/* STEP 1: 加选手 */}
      {wizardStep === 1 ? (
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {/* Left Side Model Picker */}
            <div
              className="flex flex-col gap-3 rounded-[16px] p-4"
              style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <BotAvatar
                    bot={{
                      id: "slot-left",
                      name: "选手 A",
                      avatarShape: MASKED_LOOKS[0]!.shape,
                      avatarColor: MASKED_LOOKS[0]!.color,
                    }}
                    size={28}
                    staticOnly
                  />
                  <div>
                    <div style={{ fontSize: 13.5, fontWeight: 550, color: "var(--ink-primary)" }}>
                      左方选手（选手 A）
                    </div>
                    <div style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                      {leftModel ? leftModel.displayName || leftModel.model : "尚未选择模型"}
                    </div>
                  </div>
                </div>
                {leftModel ? (
                  <button
                    type="button"
                    onClick={() => setLeftModelId(null)}
                    className="rounded-full border-0 bg-transparent px-2 py-0.5 text-[11px] cursor-pointer hover:bg-[var(--bg-hover)]"
                    style={{ color: "var(--ink-muted)" }}
                  >
                    清空
                  </button>
                ) : null}
              </div>

              <div className="flex max-h-[260px] flex-col gap-1 overflow-y-auto pr-1">
                {availableModels.map((m) => {
                  const selected = leftModelId === m.id;
                  return (
                    <button
                      key={`left-${m.id}`}
                      type="button"
                      onClick={() => setLeftModelId(m.id)}
                      className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[10px] border-0 px-3 py-2 text-left transition-colors"
                      style={{
                        background: selected ? "var(--ink-primary)" : "var(--bg-subtle)",
                        color: selected ? "var(--bg-canvas)" : "var(--ink-primary)",
                      }}
                    >
                      <div className="min-w-0">
                        <div className="truncate text-[12.5px] font-medium">
                          {m.displayName || m.model}
                        </div>
                        <div
                          className="truncate text-[11px]"
                          style={{ opacity: selected ? 0.78 : 0.6 }}
                        >
                          {m.engine}
                        </div>
                      </div>
                      {selected ? <Check size={14} className="shrink-0" /> : null}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Right Side Model Picker */}
            <div
              className="flex flex-col gap-3 rounded-[16px] p-4"
              style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <BotAvatar
                    bot={{
                      id: "slot-right",
                      name: "选手 B",
                      avatarShape: MASKED_LOOKS[1]!.shape,
                      avatarColor: MASKED_LOOKS[1]!.color,
                    }}
                    size={28}
                    staticOnly
                  />
                  <div>
                    <div style={{ fontSize: 13.5, fontWeight: 550, color: "var(--ink-primary)" }}>
                      右方选手（选手 B）
                    </div>
                    <div style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                      {rightModel ? rightModel.displayName || rightModel.model : "尚未选择模型"}
                    </div>
                  </div>
                </div>
                {rightModel ? (
                  <button
                    type="button"
                    onClick={() => setRightModelId(null)}
                    className="rounded-full border-0 bg-transparent px-2 py-0.5 text-[11px] cursor-pointer hover:bg-[var(--bg-hover)]"
                    style={{ color: "var(--ink-muted)" }}
                  >
                    清空
                  </button>
                ) : null}
              </div>

              <div className="flex max-h-[260px] flex-col gap-1 overflow-y-auto pr-1">
                {availableModels.map((m) => {
                  const selected = rightModelId === m.id;
                  return (
                    <button
                      key={`right-${m.id}`}
                      type="button"
                      onClick={() => setRightModelId(m.id)}
                      className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[10px] border-0 px-3 py-2 text-left transition-colors"
                      style={{
                        background: selected ? "var(--ink-primary)" : "var(--bg-subtle)",
                        color: selected ? "var(--bg-canvas)" : "var(--ink-primary)",
                      }}
                    >
                      <div className="min-w-0">
                        <div className="truncate text-[12.5px] font-medium">
                          {m.displayName || m.model}
                        </div>
                        <div
                          className="truncate text-[11px]"
                          style={{ opacity: selected ? 0.78 : 0.6 }}
                        >
                          {m.engine}
                        </div>
                      </div>
                      {selected ? <Check size={14} className="shrink-0" /> : null}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between gap-3">
            <Button size="sm" variant="secondary" onClick={handleRandomPair}>
              <Shuffle size={13} />
              <span>随机盲抽两位选手</span>
            </Button>
            <Button
              size="md"
              variant="primary"
              disabled={!canProceedToStep2}
              onClick={() => setWizardStep(2)}
            >
              <span>继续</span>
              <ArrowRight size={14} />
            </Button>
          </div>
        </div>
      ) : wizardStep === 2 ? (
        /* STEP 2: 选题目 */
        <div
          className="flex flex-col gap-4 rounded-[16px] p-5"
          style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
        >
          <div
            className="flex flex-wrap items-center justify-between gap-2 pb-3"
            style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
          >
            <div className="flex items-center gap-2 text-[12.5px]" style={{ color: "var(--ink-secondary)" }}>
              <Swords size={14} />
              <span>
                {leftModel?.displayName || leftModel?.model || "选手 A"} vs{" "}
                {rightModel?.displayName || rightModel?.model || "选手 B"}
              </span>
            </div>
            <Button size="xs" variant="ghost" onClick={() => setWizardStep(1)}>
              <ArrowLeft size={12} />
              <span>返回换选手</span>
            </Button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {DOMAIN_TABS.map((d) => (
              <button
                key={d.id}
                type="button"
                onClick={() => setDomain(d.id)}
                className={`tp-chip${domain === d.id ? " tp-is-active" : ""}`}
                style={{ height: 26, fontSize: 12, padding: "0 11px" }}
              >
                {d.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {DUEL_PRESETS.map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={() => {
                  setDomain(p.domain);
                  setPrompt(p.prompt);
                }}
                className="flex cursor-pointer flex-col gap-1 rounded-[12px] p-3 text-left transition-colors hover:bg-[var(--bg-hover)]"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <span style={{ fontSize: 12.5, fontWeight: 550, color: "var(--ink-primary)" }}>
                  {p.label}
                </span>
                <span className="line-clamp-2" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                  {p.prompt}
                </span>
              </button>
            ))}
          </div>

          <textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            rows={4}
            placeholder="输入你的真实测试题目，或点击上方预设题目快速填入…"
            className="w-full resize-none rounded-[12px] px-3.5 py-2.5 text-[13.5px] outline-none"
            style={{
              background: "var(--bg-canvas)",
              border: "0.5px solid var(--edge-strong)",
              color: "var(--ink-primary)",
            }}
          />

          <div className="flex items-center justify-end gap-2">
            <Button
              size="md"
              variant="primary"
              disabled={!prompt.trim() || launching}
              onClick={() => void handleLaunchMatch()}
            >
              {launching ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}
              <span>开始比赛</span>
            </Button>
          </div>
        </div>
      ) : loadingSessions && !activeSession ? (
        <div className="flex items-center justify-center py-12" style={{ color: "var(--ink-muted)" }}>
          <Loader2 size={18} className="animate-spin" />
        </div>
      ) : activeSession ? (
        /* STEP 3: 比赛现场 */
        <div className="flex flex-col gap-3.5" data-tick={liveTick}>
          {/* Scoreboard Header */}
          <div
            className="flex flex-col gap-3 rounded-[16px] p-4"
            style={{
              background: "var(--bg-elevated)",
              border: "0.5px solid var(--edge-strong)",
              boxShadow: "var(--shadow-xs)",
            }}
          >
            <div className="flex items-center justify-between gap-3">
              <div
                className="flex min-w-0 items-center gap-2 text-[12.5px] font-medium"
                style={{ color: "var(--ink-secondary)" }}
              >
                <Flame size={14} className="shrink-0" style={{ color: isRunning ? "#EF4444" : "var(--status-online)" }} />
                <span className="truncate">{activeSession.prompt}</span>
              </div>
              {(() => {
                const status = resolveSessionStatusBadge(activeSession);
                return (
                  <span
                    className="shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
                    style={{ background: status.bg, color: status.color }}
                  >
                    {status.label}
                  </span>
                );
              })()}
            </div>

            {/* Contestants Scoreboard Strip */}
            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
              {contestants.map((c, idx) => {
                const run = activeSession.runs[c.id];
                const running = run?.status === "running" || run?.status === "pending";
                const elapsedMs =
                  run?.durationMs ||
                  (run?.startedAt ? Math.max(0, Date.now() - run.startedAt) : 0);
                const stepsDone = (run?.stepsLog ?? []).filter((st) => st.status === "done").length;
                const stepsTotal = (run?.stepsLog ?? []).length;
                const scoreObj = activeSession.scores.find((sc) => sc.contestantId === c.id);
                const maskedShape = revealed
                  ? c.avatarShape.replace(/:shades$/, "")
                  : c.avatarShape.includes(":")
                    ? c.avatarShape
                    : `${MASKED_LOOKS[idx % MASKED_LOOKS.length]!.shape}`;

                return (
                  <div
                    key={c.id}
                    className="flex items-center justify-between gap-3 rounded-[12px] px-3.5 py-2.5"
                    style={{ background: "var(--bg-canvas)", border: "0.5px solid var(--edge-hairline)" }}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <BotAvatar
                        bot={{
                          id: c.id,
                          name: revealed ? c.model : c.codename,
                          avatarShape: maskedShape,
                          avatarColor: c.avatarColor,
                        }}
                        size={38}
                        state={running ? "working" : revealed && scoreObj && scoreObj.score >= 9 ? "celebrate" : "idle"}
                      />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-[13.5px] font-semibold" style={{ color: "var(--ink-primary)" }}>
                            {revealed ? c.model : c.codename}
                          </span>
                          {revealed ? (
                            <span
                              className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px]"
                              style={{ color: "var(--ink-tertiary)" }}
                            >
                              {c.engine}
                            </span>
                          ) : null}
                        </div>
                        <div
                          className="tp-tabular mt-0.5 flex items-center gap-2.5 text-[11px]"
                          style={{ color: "var(--ink-tertiary)" }}
                        >
                          <span className="inline-flex items-center gap-1">
                            <Clock size={10} />
                            {formatDuration(elapsedMs)}
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <Zap size={10} />
                            {formatTokens(run?.tokens)} tok
                          </span>
                          {stepsTotal > 0 ? <span>{stepsDone}/{stepsTotal} 步</span> : null}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5">
                      {running ? (
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() => void desktopApi.stopArenaV2Contestant(activeSession.id, c.id)}
                          title="停止该选手"
                        >
                          <Square size={11} />
                        </Button>
                      ) : revealed ? (
                        <Button
                          size="xs"
                          variant="secondary"
                          disabled={adoptingId === c.id}
                          onClick={() => void handleAdoptWinner(c, run)}
                        >
                          {adoptingId === c.id ? <Loader2 size={11} className="animate-spin" /> : <FilePlus2 size={11} />}
                          <span>采纳</span>
                        </Button>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Split-Screen Live Race Tracks */}
          <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-2">
            {contestants.map((c) => {
              const run = activeSession.runs[c.id];
              const running = run?.status === "running" || run?.status === "pending";
              return (
                <div
                  key={`track-${c.id}`}
                  className="flex min-h-[260px] max-h-[520px] flex-col overflow-hidden rounded-[14px]"
                  style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
                >
                  <div
                    className="flex items-center justify-between px-3.5 py-2 text-[12px] font-medium"
                    style={{ borderBottom: "0.5px solid var(--edge-hairline)", color: "var(--ink-secondary)" }}
                  >
                    <span>{revealed ? `${c.codename} · ${c.model}` : c.codename}</span>
                    <span style={{ fontSize: 11, color: running ? "#EF4444" : "var(--ink-muted)" }}>
                      {running ? "输出中…" : run?.status === "failed" ? "失败" : "已完赛"}
                    </span>
                  </div>
                  <div className="flex-1 overflow-y-auto px-4 py-3 text-[13px]">
                    {run?.outputText ? (
                      <StreamingMarkdown text={run.outputText} isStreaming={running} />
                    ) : run?.error ? (
                      <div className="text-[12.5px]" style={{ color: "var(--status-danger)" }}>
                        {run.error}
                      </div>
                    ) : (
                      <div className="flex items-center gap-2 py-8 text-[12.5px]" style={{ color: "var(--ink-muted)" }}>
                        <Loader2 size={13} className="animate-spin" />
                        <span>等待选手首字输出…</span>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Verdict / Reveal Dock */}
          {allFinished && !revealed && contestants.length >= 2 ? (
            <div
              className="flex flex-wrap items-center justify-between gap-3 rounded-[16px] px-4 py-3"
              style={{
                background: "var(--bg-elevated)",
                border: "1px solid var(--edge-strong)",
                boxShadow: "var(--shadow-float)",
              }}
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[12px] font-medium" style={{ color: "var(--ink-secondary)" }}>
                  胜因标签：
                </span>
                {VERDICT_REASONS.map((reason) => {
                  const active = selectedReasons.includes(reason);
                  return (
                    <button
                      key={reason}
                      type="button"
                      onClick={() =>
                        setSelectedReasons((prev) =>
                          prev.includes(reason) ? prev.filter((x) => x !== reason) : [...prev, reason],
                        )
                      }
                      className="cursor-pointer rounded-full border-0 px-2.5 py-0.5 text-[11px] transition-colors"
                      style={{
                        background: active ? "var(--ink-primary)" : "var(--bg-subtle)",
                        color: active ? "var(--bg-canvas)" : "var(--ink-secondary)",
                      }}
                    >
                      {reason}
                    </button>
                  );
                })}
              </div>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="primary" disabled={voting} onClick={() => void handleVerdict("a")}>
                  <Check size={13} />
                  <span>← {contestants[0]!.codename} 胜</span>
                </Button>
                <Button size="sm" variant="secondary" disabled={voting} onClick={() => void handleVerdict("tie")}>
                  <span>平局</span>
                </Button>
                <Button size="sm" variant="primary" disabled={voting} onClick={() => void handleVerdict("b")}>
                  <span>{contestants[1]!.codename} 胜 →</span>
                </Button>
              </div>
            </div>
          ) : !revealed && activeSession && contestants.length >= 2 ? (
            <div className="flex justify-end">
              <Button
                size="xs"
                variant="ghost"
                onClick={async () => {
                  const rev = await desktopApi.revealArenaV2Session(activeSession.id);
                  if (rev.ok && rev.session) {
                    setSessions((prev) => prev.map((s) => (s.id === rev.session!.id ? rev.session! : s)));
                    onToast?.("已定型并揭晓真身");
                  }
                }}
              >
                <Eye size={12} />
                <span>直接揭晓真身</span>
              </Button>
            </div>
          ) : null}
        </div>
      ) : (
        <div
          className="flex flex-col items-center justify-center gap-3 rounded-[16px] py-14 text-center"
          style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
        >
          <Swords size={26} style={{ color: "var(--ink-muted)" }} />
          <div style={{ fontSize: 14, fontWeight: 500, color: "var(--ink-primary)" }}>
            还没有进行中的比赛
          </div>
          <Button size="sm" variant="primary" onClick={() => setWizardStep(1)}>
            <Plus size={13} />
            <span>第一步：加选手</span>
          </Button>
        </div>
      )}
    </section>
  );
}
