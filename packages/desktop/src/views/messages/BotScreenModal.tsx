import {
  detectModelFamily,
  type AppBootstrapSnapshot,
  type Bot,
  type DocItem,
  type EngineAccountStatus,
  type Project,
  type ReviewDiffItem,
  type RuntimeEnvironmentStatus,
} from "@3pace/shared";
import { Badge, BotAvatar, Button, cn } from "@3pace/ui";
import {
  AtSign,
  Check,
  ChevronDown,
  ExternalLink,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Globe,
  Maximize2,
  PanelRightOpen,
  Play,
  RotateCcw,
  Square,
  Terminal,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ElectronWebviewElement } from "../../env.d.ts";
import { desktopApi } from "../../lib/api.ts";
import { Markdown } from "../../lib/markdown.tsx";
import { SimpleModelMenu, ModelFamilyIcon } from "./ComposerControls.tsx";
import { RemoteBotDebugModal } from "./RemoteBotDebugModal.tsx";
import { formatEffortLabel, formatModelLabel, type QuickModelOption } from "./modelHelpers.ts";
import { deriveBotTurnPhase } from "./TopRoomPill.tsx";

export type BotScreenSurfaceTab = "terminal" | "file" | "web";

export interface BotScreenModalProps {
  open: boolean;
  bot: Bot | undefined;
  threadId: string;
  isGroupChat: boolean;
  project: Project | undefined;
  snapshot: AppBootstrapSnapshot;
  queuedBotIds: ReadonlySet<string>;
  modelOptions: QuickModelOption[];
  liveEngines: EngineAccountStatus[];
  onClose: () => void;
  onSpeakToBot: (bot: Bot) => void;
  onPinToRightDock: (surface: BotScreenSurfaceTab, botId: string) => void;
  onUpdateBot: (botId: string, patch: Partial<Bot>) => Promise<void>;
  onResolveReview: (reviewId: string, decision: "accepted" | "reverted") => Promise<void>;
  onOpenDocInWorkspace: (docId: string) => void;
  onOpenMiniAppWorkspace: (appId: string) => void;
  onRefreshSnapshot: () => Promise<void>;
}

interface ModalDiffLine {
  kind: "context" | "remove" | "add";
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

function buildLineDiff(beforeText: string, afterText: string): ModalDiffLine[] {
  const oldLines = beforeText ? beforeText.replace(/\r\n/g, "\n").split("\n") : [];
  const newLines = afterText ? afterText.replace(/\r\n/g, "\n").split("\n") : [];

  if (oldLines.length * newLines.length > 64_000) {
    return [
      ...oldLines.map((text, idx) => ({ kind: "remove" as const, oldLine: idx + 1, newLine: null, text })),
      ...newLines.map((text, idx) => ({ kind: "add" as const, oldLine: null, newLine: idx + 1, text })),
    ];
  }

  const m = oldLines.length;
  const n = newLines.length;
  const dp: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));

  for (let i = m - 1; i >= 0; i--) {
    const row = dp[i]!;
    const next = dp[i + 1]!;
    for (let j = n - 1; j >= 0; j--) {
      if (oldLines[i] === newLines[j]) {
        row[j] = (next[j + 1] ?? 0) + 1;
      } else {
        const down = next[j] ?? 0;
        const right = row[j + 1] ?? 0;
        row[j] = down >= right ? down : right;
      }
    }
  }

  const out: ModalDiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (oldLines[i] === newLines[j]) {
      out.push({ kind: "context", oldLine: i + 1, newLine: j + 1, text: oldLines[i]! });
      i++;
      j++;
    } else if ((dp[i + 1]?.[j] ?? 0) >= (dp[i]?.[j + 1] ?? 0)) {
      out.push({ kind: "remove", oldLine: i + 1, newLine: null, text: oldLines[i]! });
      i++;
    } else {
      out.push({ kind: "add", oldLine: null, newLine: j + 1, text: newLines[j]! });
      j++;
    }
  }
  while (i < m) {
    out.push({ kind: "remove", oldLine: i + 1, newLine: null, text: oldLines[i]! });
    i++;
  }
  while (j < n) {
    out.push({ kind: "add", oldLine: null, newLine: j + 1, text: newLines[j]! });
    j++;
  }
  return out;
}

function sheetColLetters(colIndex: number): string {
  let n = colIndex + 1;
  let label = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    label = String.fromCharCode(65 + rem) + label;
    n = Math.floor((n - 1) / 26);
  }
  return label;
}

type SelectedBotFileItem =
  | { kind: "diff"; id: string }
  | { kind: "doc"; id: string };

const RUNTIME_TARGET_OPTIONS: ReadonlyArray<{
  id: NonNullable<Bot["runtimeTarget"]>;
  pillLabel: string;
  menuLabel: string;
  fallbackDetail: string;
}> = [
  {
    id: "local_mac",
    pillLabel: "本机",
    menuLabel: "本机 macOS",
    fallbackDetail: "直接运行在当前 macOS 会话与挂载目录",
  },
  {
    id: "linux_sandbox",
    pillLabel: "Linux 沙盒",
    menuLabel: "Linux 沙盒",
    fallbackDetail: "在隔离 Linux 容器沙盒中执行命令与改动",
  },
  {
    id: "background_mac",
    pillLabel: "后台电脑",
    menuLabel: "后台电脑",
    fallbackDetail: "在独立后台 macOS 环境执行，不抢占前台窗口",
  },
];

export function BotScreenModal({
  open,
  bot,
  threadId,
  isGroupChat,
  project,
  snapshot,
  queuedBotIds,
  modelOptions,
  liveEngines,
  onClose,
  onSpeakToBot,
  onPinToRightDock,
  onUpdateBot,
  onResolveReview,
  onOpenDocInWorkspace,
  onOpenMiniAppWorkspace,
  onRefreshSnapshot,
}: BotScreenModalProps) {
  const [activeTab, setActiveTab] = useState<BotScreenSurfaceTab>("terminal");
  const [remoteDebugOpen, setRemoteDebugOpen] = useState(false);
  const [modelAnchor, setModelAnchor] = useState<{ x: number; y: number } | null>(null);
  const [envAnchor, setEnvAnchor] = useState<{ x: number; y: number } | null>(null);
  const [runtimeEnvs, setRuntimeEnvs] = useState<RuntimeEnvironmentStatus[]>([]);
  const envBtnRef = useRef<HTMLButtonElement | null>(null);
  const envMenuRef = useRef<HTMLDivElement | null>(null);

  // Terminal tab states
  const [cmdInput, setCmdInput] = useState("");
  const [runningCmd, setRunningCmd] = useState(false);
  const [selectedProcId, setSelectedProcId] = useState<string>("");
  const logRef = useRef<HTMLPreElement | null>(null);

  // Files tab states
  const [selectedFile, setSelectedFile] = useState<SelectedBotFileItem | null>(null);
  const [activeSheetIdx, setActiveSheetIdx] = useState(0);

  // Web tab states
  const [selectedAppId, setSelectedAppId] = useState<string>("");
  const webviewRef = useRef<ElectronWebviewElement | null>(null);

  const liveBot = useMemo(
    () => (bot ? (snapshot.bots.find((b) => b.id === bot.id) ?? bot) : undefined),
    [bot, snapshot.bots],
  );

  const botDiffs = useMemo<ReviewDiffItem[]>(() => {
    if (!liveBot) return [];
    return snapshot.reviewDiffs
      .filter((r) => r.botId === liveBot.id)
      .sort((a, b) => {
        const aPend = a.status === "pending" ? 1 : 0;
        const bPend = b.status === "pending" ? 1 : 0;
        if (aPend !== bPend) return bPend - aPend;
        return b.createdAt - a.createdAt;
      });
  }, [liveBot, snapshot.reviewDiffs]);

  const botDocs = useMemo<DocItem[]>(() => {
    if (!liveBot) return [];
    const seen = new Set<string>();
    const list: DocItem[] = [];
    for (const d of snapshot.docs) {
      if (d.createdByBotId === liveBot.id || (project && d.projectId === project.id)) {
        if (!seen.has(d.id)) {
          seen.add(d.id);
          list.push(d);
        }
      }
    }
    return list.sort((a, b) => b.updatedAt - a.updatedAt);
  }, [liveBot, project, snapshot.docs]);

  const botTaskEntries = useMemo(() => {
    if (!liveBot) return [];
    const nameLower = liveBot.name.toLowerCase();
    return snapshot.taskLines
      .filter((tl) => {
        if (tl.leadBotId === liveBot.id) return true;
        if (tl.subagents.some((s) => s.botId === liveBot.id)) return true;
        return tl.steps.some((st) => (st.assigneeName ?? "").toLowerCase() === nameLower);
      })
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }, [liveBot, snapshot.taskLines]);

  const orderedProcesses = useMemo(() => {
    return [...snapshot.processes].sort((a, b) => {
      const aThread = a.threadId === threadId ? 1 : 0;
      const bThread = b.threadId === threadId ? 1 : 0;
      if (aThread !== bThread) return bThread - aThread;
      const aRun = a.status === "running" ? 1 : 0;
      const bRun = b.status === "running" ? 1 : 0;
      if (aRun !== bRun) return bRun - aRun;
      return b.startedAt - a.startedAt;
    });
  }, [snapshot.processes, threadId]);

  const defaultWorkCwd = useMemo(() => {
    if (project) {
      const mounted = snapshot.mountedFolders.find((f) => f.projectId === project.id);
      if (mounted?.rootPath) return mounted.rootPath;
    }
    const anyMounted = snapshot.mountedFolders[0];
    if (anyMounted?.rootPath) return anyMounted.rootPath;
    return orderedProcesses[0]?.cwd;
  }, [project, snapshot.mountedFolders, orderedProcesses]);

  const streamingMessageText = useMemo(() => {
    if (!liveBot) return "";
    const candidateThreads = [threadId, liveBot.dmThreadId].filter(Boolean);
    for (const tid of candidateThreads) {
      const msgs = snapshot.messagesByThread[tid] ?? [];
      for (let i = msgs.length - 1; i >= 0; i--) {
        const m = msgs[i]!;
        if (m.role === "bot" && m.senderBotId === liveBot.id && m.text.trim()) {
          return m.text;
        }
      }
    }
    return "";
  }, [liveBot, threadId, snapshot.messagesByThread]);

  // Set default tab and initial selections when opening for a bot
  useEffect(() => {
    if (!open || !liveBot) return;
    setModelAnchor(null);
    setEnvAnchor(null);
    setRemoteDebugOpen(false);
    if (liveBot.activeSurface === "terminal" || liveBot.activeSurface === "file" || liveBot.activeSurface === "web") {
      setActiveTab(liveBot.activeSurface);
    } else if (
      liveBot.busy ||
      liveBot.currentActivity ||
      orderedProcesses.length > 0 ||
      botTaskEntries.length > 0
    ) {
      setActiveTab("terminal");
    } else if (botDiffs.length > 0) {
      setActiveTab("file");
    } else {
      setActiveTab("terminal");
    }
  }, [open, liveBot?.id]);

  // Keep process selection synced
  useEffect(() => {
    if (!open) return;
    if (selectedProcId && orderedProcesses.some((p) => p.id === selectedProcId)) return;
    setSelectedProcId(orderedProcesses[0]?.id ?? "");
  }, [open, orderedProcesses, selectedProcId]);

  // Keep file selection synced
  useEffect(() => {
    if (!open) return;
    const valid =
      selectedFile !== null &&
      (selectedFile.kind === "diff"
        ? botDiffs.some((d) => d.id === selectedFile.id)
        : botDocs.some((d) => d.id === selectedFile.id));
    if (valid) return;

    if (botDiffs.length > 0) {
      setSelectedFile({ kind: "diff", id: botDiffs[0]!.id });
    } else if (botDocs.length > 0) {
      setSelectedFile({ kind: "doc", id: botDocs[0]!.id });
    } else {
      setSelectedFile(null);
    }
    setActiveSheetIdx(0);
  }, [open, botDiffs, botDocs, selectedFile]);

  // Keep miniApp selection synced
  useEffect(() => {
    if (!open) return;
    if (selectedAppId && snapshot.miniApps.some((a) => a.id === selectedAppId)) return;
    setSelectedAppId(snapshot.miniApps[0]?.id ?? "");
  }, [open, snapshot.miniApps, selectedAppId]);

  const activeProc = useMemo(
    () => orderedProcesses.find((p) => p.id === selectedProcId) ?? orderedProcesses[0],
    [orderedProcesses, selectedProcId],
  );

  // Auto-scroll console viewport when logs grow
  useEffect(() => {
    const el = logRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [activeProc?.id, activeProc?.logs.length, streamingMessageText.length]);

  // Load live runtime environment availability when modal opens
  useEffect(() => {
    if (!open) {
      setEnvAnchor(null);
      return;
    }
    let cancelled = false;
    void desktopApi.fetchSystemPermissions().then((res) => {
      if (!cancelled && res.environments) {
        setRuntimeEnvs(res.environments);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [open]);

  // Close runtime environment popover on outside click
  useEffect(() => {
    if (!envAnchor) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (envMenuRef.current?.contains(target) || envBtnRef.current?.contains(target)) return;
      setEnvAnchor(null);
    };
    const onResize = () => setEnvAnchor(null);
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("resize", onResize);
    };
  }, [envAnchor]);

  // Close on Escape (only if quick model or environment menu is not open)
  useEffect(() => {
    if (!open) return;
    const onWindowKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (envAnchor) {
          setEnvAnchor(null);
          return;
        }
        if (modelAnchor) {
          setModelAnchor(null);
          return;
        }
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onWindowKeyDown);
    return () => window.removeEventListener("keydown", onWindowKeyDown);
  }, [open, envAnchor, modelAnchor, onClose]);

  const activeDiff = useMemo(
    () => (selectedFile?.kind === "diff" ? botDiffs.find((d) => d.id === selectedFile.id) : undefined),
    [selectedFile, botDiffs],
  );

  const activeDoc = useMemo(
    () => (selectedFile?.kind === "doc" ? botDocs.find((d) => d.id === selectedFile.id) : undefined),
    [selectedFile, botDocs],
  );

  const computedDiffLines = useMemo(
    () => (activeDiff ? buildLineDiff(activeDiff.beforeText, activeDiff.afterText) : []),
    [activeDiff],
  );

  const chosenApp = useMemo(
    () => snapshot.miniApps.find((a) => a.id === selectedAppId) ?? snapshot.miniApps[0],
    [snapshot.miniApps, selectedAppId],
  );

  if (!open || !liveBot || typeof document === "undefined") return null;

  const phase = deriveBotTurnPhase(liveBot, queuedBotIds.has(liveBot.id));
  const family = detectModelFamily(liveBot.model, liveBot.engine);
  const modelLabel =
    modelOptions.find((o) => o.model.toLowerCase() === liveBot.model.toLowerCase())?.label ??
    formatModelLabel(liveBot.model);
  const effortLabel = formatEffortLabel(liveBot.effortLevel);
  const isElectron = Boolean(typeof window !== "undefined" && window.threePace?.isElectron);

  const currentRuntimeTarget: NonNullable<Bot["runtimeTarget"]> =
    liveBot.runtimeTarget ?? "local_mac";
  const currentRuntimeOpt =
    RUNTIME_TARGET_OPTIONS.find((opt) => opt.id === currentRuntimeTarget) ??
    RUNTIME_TARGET_OPTIONS[0]!;
  const currentRuntimeStatus = runtimeEnvs.find((env) => env.id === currentRuntimeTarget);
  const currentRuntimeReady = currentRuntimeStatus
    ? currentRuntimeStatus.available
    : currentRuntimeTarget === "local_mac";

  const statusBadgeText =
    phase === "thinking"
      ? "思考中 · 正在输出"
      : phase === "starting"
        ? "准备中 · 正在唤醒"
        : phase === "queued"
          ? "排队中 · 等待接单"
          : `待命 · ${currentRuntimeOpt.pillLabel}就绪`;

  const handleExecCommand = async () => {
    const trimmed = cmdInput.trim();
    if (!trimmed || runningCmd) return;
    setCmdInput("");
    setRunningCmd(true);
    try {
      await desktopApi.execProcess({
        command: trimmed,
        cwd: defaultWorkCwd,
        threadId,
        title: `[${liveBot.name}] ${trimmed}`,
      });
      await onRefreshSnapshot();
    } finally {
      setRunningCmd(false);
    }
  };

  const openExternalUrl = (url: string) => {
    if (window.threePace?.openExternal) {
      void window.threePace.openExternal(url);
    } else {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  };

  const pendingDiffCount = botDiffs.filter((d) => d.status === "pending").length;
  const runningProcCount = orderedProcesses.filter((p) => p.status === "running").length;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`${liveBot.name} 实时屏幕`}
      onKeyDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="tp-modal-backdrop"
    >
      <div
        className="flex flex-col overflow-hidden"
        style={{
          width: "min(92vw, 940px)",
          height: "min(78vh, 660px)",
          background: "var(--bg-elevated)",
          color: "var(--ink-primary)",
          border: "0.5px solid var(--edge-strong)",
          borderRadius: 20,
          boxShadow: "var(--shadow-modal)",
        }}
      >
        {/* ================================================================ */}
        {/* HEADER                                                           */}
        {/* ================================================================ */}
        <div
          className="flex shrink-0 flex-wrap items-center justify-between gap-3 px-4 py-3"
          style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
        >
          {/* Left: Bot Avatar + Name + Role + Live Status + Inline Model Trigger */}
          <div className="flex min-w-0 items-center gap-2.5">
            <BotAvatar bot={liveBot} size={32} />
            <div className="flex min-w-0 flex-col gap-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="truncate text-[14px] font-semibold tracking-[-0.01em] text-[var(--ink-primary)]">
                  {liveBot.name}
                </span>
                {liveBot.title ? (
                  <span className="max-w-[140px] truncate text-[12px] text-[var(--ink-tertiary)]">
                    {liveBot.title}
                  </span>
                ) : null}
                <span
                  className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px]"
                  style={{
                    background: "var(--bg-subtle)",
                    color:
                      phase === "thinking" || phase === "starting"
                        ? "var(--ink-primary)"
                        : "var(--ink-secondary)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <span
                    className={cn(
                      "h-1.5 w-1.5 rounded-full",
                      (phase === "thinking" || phase === "starting") && "animate-pulse",
                    )}
                    style={{
                      background:
                        phase === "thinking" || phase === "starting"
                          ? "var(--status-online)"
                          : phase === "queued"
                            ? "var(--status-warning)"
                            : "var(--ink-muted)",
                    }}
                  />
                  {statusBadgeText}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={(e) => {
                    setEnvAnchor(null);
                    const r = e.currentTarget.getBoundingClientRect();
                    setModelAnchor((curr) => (curr ? null : { x: r.left, y: r.bottom }));
                  }}
                  className="tp-press inline-flex h-5 items-center gap-1 rounded-md border-0 bg-transparent px-1 -ml-1 text-[11.5px] text-[var(--ink-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer outline-none focus:outline-none transition-colors"
                  title="切换模型与思考强度"
                >
                  <ModelFamilyIcon family={family} size={11} />
                  <span>
                    {modelLabel} · {effortLabel}
                  </span>
                  <ChevronDown size={10.5} className="opacity-65" />
                </button>

                <span className="text-[11px] text-[var(--ink-muted)]" aria-hidden="true">
                  ·
                </span>

                <button
                  ref={envBtnRef}
                  type="button"
                  onClick={(e) => {
                    setModelAnchor(null);
                    const r = e.currentTarget.getBoundingClientRect();
                    const clampedX = Math.min(
                      Math.max(12, r.left),
                      Math.max(12, window.innerWidth - 284),
                    );
                    setEnvAnchor((curr) => (curr ? null : { x: clampedX, y: r.bottom + 6 }));
                  }}
                  className="tp-press inline-flex h-5 items-center gap-1 rounded-full border-0 px-2 text-[11px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer outline-none focus:outline-none transition-colors"
                  style={{
                    background: "var(--bg-subtle)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                  title={currentRuntimeStatus?.detail || currentRuntimeOpt.fallbackDetail}
                >
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{
                      background: currentRuntimeReady
                        ? "var(--status-online)"
                        : "var(--status-warning)",
                    }}
                  />
                  <span>{currentRuntimeOpt.pillLabel}</span>
                  <ChevronDown size={10} className="opacity-65" />
                </button>
              </div>
            </div>
          </div>

          {/* Center: Segmented Switcher */}
          <div
            className="inline-flex items-center gap-0.5 rounded-[10px] p-0.5"
            style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}
          >
            {(
              [
                {
                  id: "terminal" as const,
                  label: "终端",
                  badge: runningProcCount > 0 ? runningProcCount : 0,
                  icon: Terminal,
                },
                {
                  id: "file" as const,
                  label: "文件与改动",
                  badge: pendingDiffCount,
                  icon: FileText,
                },
                {
                  id: "web" as const,
                  label: "网页画面",
                  badge: 0,
                  icon: Globe,
                },
              ]
            ).map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={cn(
                    "tp-press inline-flex h-7 items-center gap-1.5 rounded-[8px] border-0 px-3 text-[12px] cursor-pointer transition-colors",
                    active
                      ? "bg-[var(--bg-elevated)] font-medium text-[var(--ink-primary)] shadow-[var(--shadow-xs)]"
                      : "bg-transparent text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
                  )}
                >
                  <Icon size={12.5} />
                  <span>{tab.label}</span>
                  {tab.badge > 0 ? (
                    <span
                      className="tp-tabular rounded-full px-1.5 text-[10px]"
                      style={{
                        background: tab.id === "file" ? "color-mix(in srgb, var(--status-warning) 18%, transparent)" : "var(--bg-subtle)",
                        color: tab.id === "file" ? "var(--status-warning)" : "var(--ink-secondary)",
                      }}
                    >
                      {tab.badge}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>

          {/* Right: 远程终端 (for remote bot) + @Ta 说话 + 固定到右侧栏 + Close */}
          <div className="flex items-center gap-1.5">
            {liveBot.isRemoteFriendBot ? (
              <Button
                size="xs"
                variant="secondary"
                onClick={() => setRemoteDebugOpen(true)}
                title={`查看 ${liveBot.name} 的远程终端日志或远程停止任务`}
              >
                <Terminal size={11.5} />
                <span>远程终端</span>
              </Button>
            ) : null}

            <Button
              size="xs"
              variant="secondary"
              onClick={() => {
                onClose();
                onSpeakToBot(liveBot);
              }}
            >
              <AtSign size={11.5} />
              <span>{isGroupChat ? `@${liveBot.name} 说话` : "去对话输入"}</span>
            </Button>

            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                onPinToRightDock(activeTab, liveBot.id);
                onClose();
              }}
              title="将当前画面固定在聊天右侧分屏栏"
            >
              <PanelRightOpen size={12} />
              <span>固定到右侧栏</span>
            </Button>

            <button
              type="button"
              aria-label="关闭屏幕窗口"
              title="关闭 (Esc)"
              onClick={onClose}
              className="tp-icon-btn tp-icon-btn-sm"
            >
              <X size={15} />
            </button>
          </div>
        </div>

        {/* ================================================================ */}
        {/* BODY                                                             */}
        {/* ================================================================ */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* -------------------------------------------------------------- */}
          {/* TAB 1: TERMINAL                                                */}
          {/* -------------------------------------------------------------- */}
          {activeTab === "terminal" ? (
            <div className="flex min-h-0 flex-1 overflow-hidden">
              {/* Left Execution & Process Column (236px) */}
              <div
                className="flex w-[236px] shrink-0 flex-col gap-3 overflow-y-auto p-3"
                style={{
                  background: "var(--bg-panel)",
                  borderRight: "0.5px solid var(--edge-hairline)",
                }}
              >
                {/* Live Activity Card */}
                <div className="flex flex-col gap-1">
                  <span className="text-[11px] font-medium text-[var(--ink-tertiary)]">当前活动</span>
                  <div
                    className="rounded-[10px] px-2.5 py-2 text-[12px]"
                    style={{
                      background: "var(--bg-elevated)",
                      border: "0.5px solid var(--edge-hairline)",
                      color: "var(--ink-secondary)",
                    }}
                  >
                    {liveBot.currentActivity ? (
                      <div className="leading-[1.45] text-[var(--ink-primary)]">{liveBot.currentActivity}</div>
                    ) : phase === "thinking" || phase === "starting" ? (
                      <div className="leading-[1.45] text-[var(--ink-primary)]">正在流式推理与生成输出…</div>
                    ) : (
                      <div className="text-[11.5px] text-[var(--ink-tertiary)]">
                        本机空闲待命 · 宿主 {liveBot.ownerDeviceName}
                      </div>
                    )}
                  </div>
                </div>

                {/* Processes List */}
                <div className="flex flex-col gap-1">
                  <span className="text-[11px] font-medium text-[var(--ink-tertiary)]">
                    终端进程 ({orderedProcesses.length})
                  </span>
                  {orderedProcesses.length === 0 ? (
                    <div className="px-1 py-1 text-[11.5px] text-[var(--ink-muted)]">
                      尚无运行过的命令，可在右下方直接输入执行
                    </div>
                  ) : (
                    <div className="flex flex-col gap-1">
                      {orderedProcesses.map((proc) => {
                        const selected = proc.id === activeProc?.id;
                        return (
                          <button
                            key={proc.id}
                            type="button"
                            onClick={() => setSelectedProcId(proc.id)}
                            className={cn(
                              "flex w-full flex-col gap-0.5 rounded-[9px] border-0 px-2.5 py-1.5 text-left cursor-pointer transition-colors",
                              selected ? "bg-[var(--bg-raised)]" : "bg-transparent hover:bg-[var(--bg-hover)]",
                            )}
                          >
                            <div className="flex items-center justify-between gap-1.5">
                              <span className="flex min-w-0 items-center gap-1.5">
                                <span
                                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                                  style={{
                                    background:
                                      proc.status === "running"
                                        ? "var(--status-online)"
                                        : proc.status === "failed"
                                          ? "var(--status-danger)"
                                          : "var(--ink-muted)",
                                  }}
                                />
                                <span className="truncate text-[12px] font-medium text-[var(--ink-primary)]">
                                  {proc.title}
                                </span>
                              </span>
                              {proc.port ? (
                                <span className="font-mono-code shrink-0 text-[10.5px] text-[var(--ink-tertiary)]">
                                  :{proc.port}
                                </span>
                              ) : null}
                            </div>
                            <span className="font-mono-code truncate text-[10.5px] text-[var(--ink-tertiary)]">
                              $ {proc.command}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Task Execution Timeline */}
                <div className="flex flex-col gap-1.5">
                  <span className="text-[11px] font-medium text-[var(--ink-tertiary)]">
                    任务轨迹 ({botTaskEntries.length})
                  </span>
                  {botTaskEntries.length === 0 ? (
                    <div className="px-1 py-1 text-[11.5px] text-[var(--ink-muted)]">暂无分派给该成员的步骤</div>
                  ) : (
                    <div className="flex flex-col gap-2">
                      {botTaskEntries.slice(0, 5).map((tl) => (
                        <div
                          key={tl.id}
                          className="flex flex-col gap-1.5 rounded-[10px] p-2.5"
                          style={{
                            background: "var(--bg-elevated)",
                            border: "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          <div className="truncate text-[12px] font-medium text-[var(--ink-primary)]">
                            {tl.title}
                          </div>
                          <div className="flex flex-col gap-1">
                            {tl.steps.map((step) => (
                              <div key={step.id} className="flex items-start gap-1.5 text-[11px]">
                                <span
                                  className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full"
                                  style={{
                                    background:
                                      step.status === "done"
                                        ? "var(--status-online)"
                                        : step.status === "running"
                                          ? "var(--ink-primary)"
                                          : step.status === "blocked"
                                            ? "var(--status-warning)"
                                            : "var(--ink-muted)",
                                  }}
                                />
                                <span
                                  className="leading-[1.4]"
                                  style={{
                                    color:
                                      step.status === "done"
                                        ? "var(--ink-tertiary)"
                                        : "var(--ink-secondary)",
                                  }}
                                >
                                  {step.title}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Right Interactive Console Surface */}
              <div className="flex min-w-0 flex-1 flex-col justify-between p-3 gap-2.5">
                {/* Live Streaming Output Banner when Bot is actively thinking */}
                {(phase === "thinking" || phase === "starting") && streamingMessageText ? (
                  <div
                    className="flex max-h-[148px] shrink-0 flex-col gap-1 overflow-y-auto rounded-[11px] px-3 py-2"
                    style={{
                      background: "var(--bg-panel)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <div className="flex items-center justify-between text-[11px] text-[var(--ink-tertiary)]">
                      <span>实时流式输出 · {liveBot.name}</span>
                      <span className="animate-pulse text-[var(--status-online)]">● 输出中</span>
                    </div>
                    <div className="whitespace-pre-wrap break-words text-[12px] leading-[1.55] text-[var(--ink-primary)]">
                      {streamingMessageText.slice(-600)}
                    </div>
                  </div>
                ) : null}

                {/* Dark Terminal Viewport */}
                <div
                  className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[13px]"
                  style={{
                    background: "#141416",
                    border: "0.5px solid var(--edge-strong)",
                    color: "#e8e8ea",
                  }}
                >
                  <div
                    className="flex shrink-0 items-center justify-between gap-2 px-3 py-2"
                    style={{ borderBottom: "0.5px solid rgba(255,255,255,0.08)" }}
                  >
                    <div className="font-mono-code min-w-0 truncate text-[11.5px] text-[#a6a6ad]">
                      {activeProc
                        ? `$ ${activeProc.command}${activeProc.cwd ? `  (${activeProc.cwd})` : ""}`
                        : `${liveBot.name.toLowerCase()}@macbook-pro ${defaultWorkCwd ?? "~"} %`}
                    </div>

                    {activeProc ? (
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          disabled={activeProc.status === "stopped"}
                          onClick={async () => {
                            await desktopApi.controlProcess(activeProc.id, "stop");
                            await onRefreshSnapshot();
                          }}
                          className="tp-press inline-flex items-center gap-1 rounded-full border-0 px-2.5 py-0.5 text-[11px] cursor-pointer disabled:opacity-40"
                          style={{ background: "rgba(255,255,255,0.08)", color: "#f2f2f4" }}
                        >
                          <Square size={9.5} /> 停止
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            await desktopApi.controlProcess(activeProc.id, "restart");
                            await onRefreshSnapshot();
                          }}
                          className="tp-press inline-flex items-center gap-1 rounded-full border-0 px-2.5 py-0.5 text-[11px] cursor-pointer"
                          style={{ background: "rgba(255,255,255,0.13)", color: "#ffffff" }}
                        >
                          <RotateCcw size={9.5} /> 重启
                        </button>
                      </div>
                    ) : null}
                  </div>

                  <pre
                    ref={logRef}
                    className="font-mono-code m-0 min-h-0 flex-1 overflow-y-auto p-3.5 whitespace-pre-wrap break-words"
                    style={{ fontSize: 11.5, lineHeight: 1.6, color: "#dcdce0" }}
                  >
                    {activeProc
                      ? activeProc.logs.length > 0
                        ? activeProc.logs.slice(-160).join("\n")
                        : "(等待进程标准输出 stdout / stderr…)"
                      : `# ${liveBot.name} 专属本机终端已就绪\n# 模型: ${modelLabel} (${effortLabel})\n${
                          liveBot.currentActivity ? `# 最近状态: ${liveBot.currentActivity}\n` : ""
                        }# 在下方输入任意 Shell 命令即可在当前工作目录立即运行并捕获实时日志`}
                  </pre>
                </div>

                {/* Interactive Command Runner Bar */}
                <div
                  className="flex shrink-0 items-center gap-2 rounded-[12px] px-3 py-1.5"
                  style={{
                    background: "var(--bg-panel)",
                    border: "0.5px solid var(--edge-strong)",
                  }}
                >
                  <span className="font-mono-code shrink-0 text-[12.5px] text-[var(--ink-tertiary)]">$</span>
                  <input
                    type="text"
                    value={cmdInput}
                    onChange={(e) => setCmdInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void handleExecCommand();
                      }
                    }}
                    placeholder={`在此以 ${liveBot.name} 工作目录运行命令…`}
                    className="font-mono-code min-w-0 flex-1 border-0 bg-transparent text-[12.5px] text-[var(--ink-primary)] outline-none"
                  />
                  <Button
                    size="xs"
                    variant="primary"
                    disabled={!cmdInput.trim() || runningCmd}
                    onClick={() => void handleExecCommand()}
                  >
                    <Play size={10.5} />
                    <span>{runningCmd ? "运行中" : "运行"}</span>
                  </Button>
                </div>
              </div>
            </div>
          ) : null}

          {/* -------------------------------------------------------------- */}
          {/* TAB 2: FILES & DIFFS                                           */}
          {/* -------------------------------------------------------------- */}
          {activeTab === "file" ? (
            <div className="flex min-h-0 flex-1 overflow-hidden">
              {/* Left Narrow Column (220px) */}
              <div
                className="flex w-[220px] shrink-0 flex-col gap-3 overflow-y-auto p-3"
                style={{
                  background: "var(--bg-panel)",
                  borderRight: "0.5px solid var(--edge-hairline)",
                }}
              >
                {botDiffs.length > 0 ? (
                  <div className="flex flex-col gap-1">
                    <span className="px-1 text-[11px] font-medium text-[var(--ink-tertiary)]">
                      代码与文档改动 ({botDiffs.length})
                    </span>
                    {botDiffs.map((diff) => {
                      const active = selectedFile?.kind === "diff" && selectedFile.id === diff.id;
                      return (
                        <button
                          key={diff.id}
                          type="button"
                          onClick={() => setSelectedFile({ kind: "diff", id: diff.id })}
                          className={cn(
                            "flex w-full flex-col gap-0.5 rounded-[9px] border-0 px-2.5 py-1.5 text-left cursor-pointer transition-colors",
                            active ? "bg-[var(--bg-raised)]" : "bg-transparent hover:bg-[var(--bg-hover)]",
                          )}
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="flex min-w-0 items-center gap-1.5">
                              <FileCode2 size={12.5} className="shrink-0 text-[var(--ink-secondary)]" />
                              <span className="truncate text-[12px] font-medium text-[var(--ink-primary)]">
                                {diff.targetTitle}
                              </span>
                            </span>
                            {diff.status === "pending" ? (
                              <span
                                className="h-1.5 w-1.5 shrink-0 rounded-full"
                                style={{ background: "var(--status-warning)" }}
                              />
                            ) : null}
                          </div>
                          <div className="font-mono-code flex items-center gap-1.5 pl-4 text-[10.5px]">
                            <span style={{ color: "var(--status-online)" }}>+{diff.additions}</span>
                            <span style={{ color: "var(--status-danger)" }}>-{diff.deletions}</span>
                            <span className="text-[var(--ink-muted)]">
                              {diff.status === "pending"
                                ? "待审阅"
                                : diff.status === "accepted"
                                  ? "已采纳"
                                  : "已退回"}
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                ) : null}

                <div className="flex flex-col gap-1">
                  <span className="px-1 text-[11px] font-medium text-[var(--ink-tertiary)]">
                    关联文档与表格 ({botDocs.length})
                  </span>
                  {botDocs.length === 0 && botDiffs.length === 0 ? (
                    <div className="px-1 py-2 text-[11.5px] text-[var(--ink-muted)]">
                      {liveBot.name} 暂未产生文件改动或关联文档
                    </div>
                  ) : (
                    botDocs.map((doc) => {
                      const active = selectedFile?.kind === "doc" && selectedFile.id === doc.id;
                      return (
                        <button
                          key={doc.id}
                          type="button"
                          onClick={() => {
                            setSelectedFile({ kind: "doc", id: doc.id });
                            setActiveSheetIdx(0);
                          }}
                          className={cn(
                            "flex w-full items-center gap-2 rounded-[9px] border-0 px-2.5 py-1.5 text-left cursor-pointer transition-colors",
                            active ? "bg-[var(--bg-raised)]" : "bg-transparent hover:bg-[var(--bg-hover)]",
                          )}
                        >
                          {doc.kind === "sheet" ? (
                            <FileSpreadsheet size={13} className="shrink-0 text-[var(--ink-secondary)]" />
                          ) : (
                            <FileText size={13} className="shrink-0 text-[var(--ink-secondary)]" />
                          )}
                          <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--ink-primary)]">
                            {doc.title}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Right Diff / Document Preview Pane */}
              <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
                {activeDiff ? (
                  <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                    <div
                      className="flex shrink-0 items-center justify-between gap-2 px-4 py-2.5"
                      style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-[13px] font-semibold text-[var(--ink-primary)]">
                            {activeDiff.targetTitle}
                          </span>
                          <Badge
                            tone={
                              activeDiff.status === "accepted"
                                ? "online"
                                : activeDiff.status === "reverted"
                                  ? "danger"
                                  : "warning"
                            }
                          >
                            {activeDiff.status === "accepted"
                              ? "已采纳"
                              : activeDiff.status === "reverted"
                                ? "已退回"
                                : "待审阅"}
                          </Badge>
                        </div>
                        {activeDiff.summary ? (
                          <div className="mt-0.5 truncate text-[11.5px] text-[var(--ink-tertiary)]">
                            {activeDiff.summary}
                          </div>
                        ) : null}
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {activeDiff.status === "pending" ? (
                          <>
                            <Button
                              size="xs"
                              variant="primary"
                              onClick={() => void onResolveReview(activeDiff.id, "accepted")}
                            >
                              <Check size={11} /> 采纳修改
                            </Button>
                            <Button
                              size="xs"
                              variant="secondary"
                              onClick={() => void onResolveReview(activeDiff.id, "reverted")}
                            >
                              <RotateCcw size={11} /> 退回
                            </Button>
                          </>
                        ) : null}
                        {activeDiff.docId ? (
                          <Button
                            size="xs"
                            variant="ghost"
                            onClick={() => {
                              onOpenDocInWorkspace(activeDiff.docId!);
                              onClose();
                            }}
                          >
                            <Maximize2 size={11} /> 全屏打开
                          </Button>
                        ) : null}
                      </div>
                    </div>

                    <div
                      className="font-mono-code min-h-0 flex-1 overflow-auto py-2"
                      style={{ background: "var(--bg-canvas)", fontSize: 11.5, lineHeight: 1.6 }}
                    >
                      {computedDiffLines.map((ln, idx) => (
                        <div
                          key={idx}
                          className="flex items-stretch px-3"
                          style={{
                            background:
                              ln.kind === "add"
                                ? "color-mix(in srgb, var(--status-online) 12%, transparent)"
                                : ln.kind === "remove"
                                  ? "color-mix(in srgb, var(--status-danger) 12%, transparent)"
                                  : "transparent",
                            borderLeft:
                              ln.kind === "add"
                                ? "2px solid var(--status-online)"
                                : ln.kind === "remove"
                                  ? "2px solid var(--status-danger)"
                                  : "2px solid transparent",
                          }}
                        >
                          <span className="w-[28px] shrink-0 select-none pr-2 text-right text-[10.5px] text-[var(--ink-muted)]">
                            {ln.oldLine ?? ""}
                          </span>
                          <span className="w-[28px] shrink-0 select-none pr-2 text-right text-[10.5px] text-[var(--ink-muted)]">
                            {ln.newLine ?? ""}
                          </span>
                          <span
                            className="w-[16px] shrink-0 select-none"
                            style={{
                              color:
                                ln.kind === "add"
                                  ? "var(--status-online)"
                                  : ln.kind === "remove"
                                    ? "var(--status-danger)"
                                    : "var(--ink-muted)",
                              fontWeight: ln.kind === "context" ? 400 : 600,
                            }}
                          >
                            {ln.kind === "add" ? "+" : ln.kind === "remove" ? "-" : " "}
                          </span>
                          <span
                            className="min-w-0 flex-1 whitespace-pre-wrap break-words"
                            style={{
                              color: ln.kind === "context" ? "var(--ink-secondary)" : "var(--ink-primary)",
                            }}
                          >
                            {ln.text || " "}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : activeDoc ? (
                  <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                    <div
                      className="flex shrink-0 items-center justify-between gap-2 px-4 py-2.5"
                      style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="truncate text-[13px] font-semibold text-[var(--ink-primary)]">
                          {activeDoc.title}
                        </span>
                        <Badge>{activeDoc.kind.toUpperCase()}</Badge>
                      </div>
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => {
                          onOpenDocInWorkspace(activeDoc.id);
                          onClose();
                        }}
                      >
                        <Maximize2 size={11} /> 在文档工作台打开
                      </Button>
                    </div>

                    {activeDoc.kind === "sheet" ? (
                      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                        {(activeDoc.sheets ?? []).length > 1 ? (
                          <div
                            className="flex shrink-0 items-center gap-1 overflow-x-auto px-3 py-1.5"
                            style={{
                              background: "var(--bg-panel)",
                              borderBottom: "0.5px solid var(--edge-hairline)",
                            }}
                          >
                            {(activeDoc.sheets ?? []).map((sh, idx) => (
                              <button
                                key={sh.id}
                                type="button"
                                onClick={() => setActiveSheetIdx(idx)}
                                className={cn("tp-chip", idx === activeSheetIdx && "tp-is-active")}
                                style={{ height: 23, fontSize: 11.5, padding: "0 9px" }}
                              >
                                {sh.title}
                              </button>
                            ))}
                          </div>
                        ) : null}

                        {(() => {
                          const sheet = (activeDoc.sheets ?? [])[activeSheetIdx] ?? activeDoc.sheets?.[0];
                          if (!sheet) {
                            return (
                              <div className="flex flex-1 items-center justify-center text-[12.5px] text-[var(--ink-tertiary)]">
                                表格暂无数据
                              </div>
                            );
                          }
                          const colCount = Math.max(4, ...sheet.rows.map((r) => r.length));
                          return (
                            <div className="min-h-0 flex-1 overflow-auto" style={{ background: "var(--bg-canvas)" }}>
                              <table className="w-full border-collapse text-left text-[12px]">
                                <thead>
                                  <tr>
                                    <th
                                      className="sticky top-0 left-0 z-10 w-[32px] px-1.5 py-1 text-center text-[10.5px]"
                                      style={{
                                        background: "var(--bg-subtle)",
                                        borderRight: "0.5px solid var(--edge-hairline)",
                                        borderBottom: "0.5px solid var(--edge-hairline)",
                                        color: "var(--ink-muted)",
                                      }}
                                    >
                                      #
                                    </th>
                                    {Array.from({ length: colCount }, (_, cIdx) => (
                                      <th
                                        key={cIdx}
                                        className="sticky top-0 z-[5] min-w-[92px] px-2.5 py-1 text-[11px] font-semibold"
                                        style={{
                                          background: "var(--bg-subtle)",
                                          borderRight: "0.5px solid var(--edge-hairline)",
                                          borderBottom: "0.5px solid var(--edge-hairline)",
                                          color: "var(--ink-tertiary)",
                                        }}
                                      >
                                        {sheetColLetters(cIdx)}
                                      </th>
                                    ))}
                                  </tr>
                                </thead>
                                <tbody>
                                  {sheet.rows.slice(0, 60).map((row, rIdx) => {
                                    const headerRow = rIdx < (sheet.frozenRows || 0);
                                    return (
                                      <tr key={rIdx}>
                                        <td
                                          className="tp-tabular sticky left-0 z-[4] px-1.5 py-1 text-center text-[10.5px]"
                                          style={{
                                            background: "var(--bg-subtle)",
                                            borderRight: "0.5px solid var(--edge-hairline)",
                                            borderBottom: "0.5px solid var(--edge-hairline)",
                                            color: "var(--ink-muted)",
                                          }}
                                        >
                                          {rIdx + 1}
                                        </td>
                                        {Array.from({ length: colCount }, (_, cIdx) => {
                                          const cell = row[cIdx] ?? { raw: "" };
                                          return (
                                            <td
                                              key={cIdx}
                                              className="max-w-[200px] truncate px-2.5 py-1"
                                              style={{
                                                background: headerRow ? "var(--bg-panel)" : "var(--bg-canvas)",
                                                borderRight: "0.5px solid var(--edge-hairline)",
                                                borderBottom: "0.5px solid var(--edge-hairline)",
                                                fontWeight: cell.bold || headerRow ? 600 : 400,
                                                textAlign: cell.align ?? "left",
                                                color: "var(--ink-primary)",
                                              }}
                                            >
                                              {cell.raw}
                                            </td>
                                          );
                                        })}
                                      </tr>
                                    );
                                  })}
                                </tbody>
                              </table>
                            </div>
                          );
                        })()}
                      </div>
                    ) : (
                      <div
                        className="min-h-0 flex-1 overflow-y-auto px-5 py-4"
                        style={{ background: "var(--bg-canvas)", fontSize: 13, lineHeight: 1.65 }}
                      >
                        {activeDoc.kind === "code" ? (
                          <pre className="font-mono-code m-0 whitespace-pre-wrap break-words text-[12px] leading-[1.6] text-[var(--ink-primary)]">
                            {activeDoc.content || "// 空代码文件"}
                          </pre>
                        ) : activeDoc.content?.trim() ? (
                          <Markdown text={activeDoc.content} />
                        ) : (
                          <div className="text-[12.5px] text-[var(--ink-tertiary)]">该文档暂无正文内容</div>
                        )}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="flex flex-1 flex-col items-center justify-center gap-1.5 text-center text-[12.5px] text-[var(--ink-tertiary)]">
                    <FileText size={20} strokeWidth={1.6} className="text-[var(--ink-muted)]" />
                    <span>暂无可预览的文件或改动记录</span>
                  </div>
                )}
              </div>
            </div>
          ) : null}

          {/* -------------------------------------------------------------- */}
          {/* TAB 3: WEB / MINIAPPS                                          */}
          {/* -------------------------------------------------------------- */}
          {activeTab === "web" ? (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-3 gap-2.5">
              {/* MiniApps Selector Bar */}
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {snapshot.miniApps.map((app) => {
                    const active = app.id === chosenApp?.id;
                    return (
                      <button
                        key={app.id}
                        type="button"
                        onClick={() => setSelectedAppId(app.id)}
                        className={cn("tp-chip", active && "tp-is-active")}
                        style={{
                          height: 27,
                          fontSize: 12,
                          padding: "0 11px",
                          border: "0.5px solid var(--edge-hairline)",
                        }}
                      >
                        <Globe size={11.5} />
                        <span>{app.name}</span>
                      </button>
                    );
                  })}
                </div>

                {chosenApp ? (
                  <div className="flex items-center gap-1.5">
                    {chosenApp.kind === "url" && chosenApp.url ? (
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => openExternalUrl(chosenApp.url!)}
                      >
                        <ExternalLink size={11} /> 浏览器打开
                      </Button>
                    ) : null}
                    <Button
                      size="xs"
                      variant="secondary"
                      onClick={() => {
                        onOpenMiniAppWorkspace(chosenApp.id);
                        onClose();
                      }}
                    >
                      <Maximize2 size={11} /> 进入小程序工作台
                    </Button>
                  </div>
                ) : null}
              </div>

              {/* Live Preview Frame */}
              <div
                className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[13px]"
                style={{
                  background: "var(--bg-canvas)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                {chosenApp?.kind === "html" ? (
                  <iframe
                    title={chosenApp.name}
                    sandbox="allow-scripts allow-forms"
                    srcDoc={chosenApp.htmlContent ?? ""}
                    className="h-full w-full flex-1 border-0 bg-white"
                  />
                ) : chosenApp?.kind === "url" && chosenApp.url ? (
                  isElectron ? (
                    <webview
                      ref={webviewRef}
                      key={chosenApp.id}
                      src={chosenApp.url}
                      partition={`persist:3pace-app-${chosenApp.id}`}
                      allowpopups={true}
                      className="h-full w-full flex-1 bg-white"
                    />
                  ) : (
                    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
                      <Globe size={24} strokeWidth={1.6} className="text-[var(--ink-muted)]" />
                      <div className="flex flex-col gap-1">
                        <div className="text-[14px] font-semibold text-[var(--ink-primary)]">
                          {chosenApp.name}
                        </div>
                        <div className="font-mono-code text-[11.5px] text-[var(--ink-tertiary)]">
                          {chosenApp.url}
                        </div>
                        {chosenApp.description ? (
                          <div className="mt-1 max-w-[380px] text-[12px] text-[var(--ink-secondary)]">
                            {chosenApp.description}
                          </div>
                        ) : null}
                      </div>
                      <div className="flex items-center gap-2 pt-1">
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={() => {
                            onOpenMiniAppWorkspace(chosenApp.id);
                            onClose();
                          }}
                        >
                          <Maximize2 size={12} /> 在小程序工作台打开
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => openExternalUrl(chosenApp.url!)}
                        >
                          <ExternalLink size={12} /> 在外部浏览器打开
                        </Button>
                      </div>
                    </div>
                  )
                ) : (
                  <div className="flex flex-1 items-center justify-center text-[12.5px] text-[var(--ink-tertiary)]">
                    暂无已配置的小程序或网页画面
                  </div>
                )}
              </div>
            </div>
          ) : null}
        </div>

        {/* Inline Quick Model & Effort Menu */}
        <SimpleModelMenu
          open={Boolean(modelAnchor)}
          anchor={modelAnchor}
          preferAbove={false}
          bot={liveBot}
          modelOptions={modelOptions}
          liveEngines={liveEngines}
          onUpdateBot={onUpdateBot}
          onClose={() => setModelAnchor(null)}
        />

        {/* Inline Runtime Environment Switcher Popover */}
        {envAnchor ? (
          <div
            ref={envMenuRef}
            role="dialog"
            aria-label={`${liveBot.name} 运行环境`}
            className="flex w-[276px] flex-col gap-1 rounded-[14px] p-2 select-none"
            style={{
              position: "fixed",
              left: envAnchor.x,
              top: envAnchor.y,
              zIndex: 9650,
              background: "var(--bg-elevated)",
              border: "0.5px solid var(--edge-strong)",
              boxShadow: "var(--shadow-popover)",
            }}
          >
            <div className="px-2 pt-0.5 pb-1 text-[11px] font-semibold text-[var(--ink-tertiary)]">
              运行环境切换
            </div>

            {RUNTIME_TARGET_OPTIONS.map((opt) => {
              const selected = currentRuntimeTarget === opt.id;
              const envStatus = runtimeEnvs.find((e) => e.id === opt.id);
              const available = envStatus ? envStatus.available : opt.id === "local_mac";
              const detailText = envStatus?.detail || opt.fallbackDetail;

              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    void onUpdateBot(liveBot.id, { runtimeTarget: opt.id });
                    setEnvAnchor(null);
                  }}
                  className={cn(
                    "flex w-full items-start justify-between gap-2 rounded-[9px] border-0 px-2.5 py-2 text-left cursor-pointer outline-none focus:outline-none transition-colors",
                    selected
                      ? "bg-[var(--bg-raised)]"
                      : "bg-transparent hover:bg-[var(--bg-hover)]",
                  )}
                >
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div className="flex items-center gap-1.5">
                      <span
                        className="h-1.5 w-1.5 shrink-0 rounded-full"
                        style={{
                          background: available
                            ? "var(--status-online)"
                            : "var(--edge-strong)",
                        }}
                      />
                      <span
                        className={cn(
                          "text-[12.5px] text-[var(--ink-primary)]",
                          selected && "font-medium",
                        )}
                      >
                        {opt.menuLabel}
                      </span>
                      {envStatus?.runtimeName ? (
                        <span className="truncate text-[10.5px] text-[var(--ink-muted)]">
                          {envStatus.runtimeName}
                        </span>
                      ) : !available ? (
                        <span className="text-[10.5px] text-[var(--ink-muted)]">未检测到</span>
                      ) : null}
                    </div>
                    <span className="text-[11px] leading-[1.4] text-[var(--ink-tertiary)]">
                      {detailText}
                    </span>
                  </div>

                  <span className="mt-0.5 inline-flex w-3.5 shrink-0 items-center justify-center">
                    {selected ? <Check size={13} strokeWidth={2.25} /> : null}
                  </span>
                </button>
              );
            })}
          </div>
        ) : null}
      </div>
      <RemoteBotDebugModal
        bot={liveBot}
        open={remoteDebugOpen}
        onClose={() => setRemoteDebugOpen(false)}
      />
    </div>,
    document.body,
  );
}
