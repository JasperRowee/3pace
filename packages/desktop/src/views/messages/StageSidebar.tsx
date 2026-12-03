import type { Bot } from "@3pace/shared";
import { BotAvatar, Button, cn } from "@3pace/ui";
import {
  Check,
  ExternalLink,
  FileText,
  LayoutGrid,
  Monitor,
  Plus,
  Terminal,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useAppState } from "../../state/AppStateContext.tsx";
import { DockFilesTab, DockTerminalTab, DockWebTab } from "./DockTaskAndLive.tsx";
import { formatModelLabel } from "./modelHelpers.ts";

export type StageTabKind = "terminal" | "screen" | "files" | "miniapp";

export const ALL_STAGE_TABS: StageTabKind[] = ["terminal", "screen", "files", "miniapp"];

export const STAGE_TAB_META: Record<
  StageTabKind,
  {
    label: string;
    icon: typeof Terminal;
    description: string;
  }
> = {
  terminal: {
    label: "终端",
    icon: Terminal,
    description: "实时进程日志与命令执行",
  },
  screen: {
    label: "屏幕",
    icon: Monitor,
    description: "Bot 屏幕与实时浏览器画面",
  },
  files: {
    label: "文件",
    icon: FileText,
    description: "会话产物、项目文档与变更审阅",
  },
  miniapp: {
    label: "小程序",
    icon: LayoutGrid,
    description: "嵌入式小程序运行视图",
  },
};

export interface StageSidebarProps {
  openTabs: StageTabKind[];
  activeTab: StageTabKind;
  onSelectTab: (tab: StageTabKind) => void;
  onAddTab: (tab: StageTabKind) => void;
  onCloseTab: (tab: StageTabKind) => void;
  onClose: () => void;
  focusedDocId?: string | null;
  focusedReviewId?: string | null;
  focusedBotId?: string | null;
  onSelectBotFocus?: (botId: string | null) => void;
  onSelectFileFocus?: (next: { docId?: string | null; reviewId?: string | null }) => void;
}

function StageMiniAppViewport() {
  const { snapshot, activeMiniAppId, openMiniApp } = useAppState();
  const [selectedId, setSelectedId] = useState<string>(activeMiniAppId || "");
  const isElectron = Boolean(typeof window !== "undefined" && window.threePace?.isElectron);

  useEffect(() => {
    if (activeMiniAppId) {
      setSelectedId(activeMiniAppId);
    }
  }, [activeMiniAppId]);

  const chosen =
    snapshot.miniApps.find((m) => m.id === selectedId) ??
    snapshot.miniApps.find((m) => m.id === activeMiniAppId) ??
    snapshot.miniApps[0];

  const openExternal = (target: string) => {
    if (window.threePace?.openExternal) {
      void window.threePace.openExternal(target);
    } else {
      window.open(target, "_blank", "noopener,noreferrer");
    }
  };

  if (snapshot.miniApps.length === 0) {
    return (
      <div
        className="flex h-full min-h-[180px] items-center justify-center rounded-[12px] px-4 text-center text-[12px]"
        style={{
          background: "var(--bg-subtle)",
          color: "var(--ink-tertiary)",
          border: "0.5px dashed var(--edge-hairline)",
        }}
      >
        暂无已挂载的小程序
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-2.5">
      <div className="flex shrink-0 items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          {snapshot.miniApps.map((app) => {
            const active = app.id === chosen?.id;
            return (
              <button
                key={app.id}
                type="button"
                onClick={() => setSelectedId(app.id)}
                className={`tp-chip${active ? " tp-is-active" : ""}`}
                style={{ height: 24, fontSize: 11.5, padding: "0 9px" }}
              >
                {app.name}
              </button>
            );
          })}
        </div>
        {chosen ? (
          <Button size="xs" variant="ghost" onClick={() => openMiniApp(chosen.id)}>
            全屏 <ExternalLink size={11} />
          </Button>
        ) : null}
      </div>

      <div
        className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[12px] p-2"
        style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
      >
        {chosen?.kind === "url" && chosen.url ? (
          isElectron ? (
            (() => {
              const partition =
                (chosen as typeof chosen & { partition?: string }).partition ||
                (chosen.permissions?.isolateSession
                  ? `persist:3pace-app-${chosen.id}`
                  : "persist:3pace-shared");
              return (
                <webview
                  key={`${chosen.id}:${partition}`}
                  src={chosen.url}
                  partition={partition}
                  allowpopups={true}
                  className="min-h-[240px] w-full flex-1 rounded-[8px] bg-white"
                  style={{ border: "0.5px solid var(--edge-hairline)" }}
                />
              );
            })()
          ) : (
            <div className="flex flex-col gap-2 p-2">
              <div style={{ fontSize: 13, fontWeight: 600, color: "var(--ink-primary)" }}>
                {chosen.name}
              </div>
              <div
                className="font-mono-code truncate"
                style={{ fontSize: 11, color: "var(--ink-tertiary)" }}
              >
                {chosen.url}
              </div>
              {chosen.description ? (
                <div style={{ fontSize: 12, color: "var(--ink-secondary)" }}>
                  {chosen.description}
                </div>
              ) : null}
              <div className="pt-1">
                <Button size="xs" variant="secondary" onClick={() => openExternal(chosen.url!)}>
                  <ExternalLink size={11} /> 外部打开
                </Button>
              </div>
            </div>
          )
        ) : chosen?.kind === "html" ? (
          <iframe
            title={chosen.name}
            sandbox="allow-scripts allow-forms"
            srcDoc={chosen.htmlContent ?? ""}
            className="min-h-[240px] w-full flex-1 rounded-[8px] bg-white"
            style={{ border: "0.5px solid var(--edge-hairline)" }}
          />
        ) : (
          <div className="p-2 text-[12px]" style={{ color: "var(--ink-tertiary)" }}>
            暂无可展示的小程序画面
          </div>
        )}
      </div>
    </div>
  );
}

function StageScreenViewport({
  threadId,
  memberBots,
  focusedBotId,
  onSelectBotFocus,
  onJumpToTab,
}: {
  threadId: string;
  memberBots: Bot[];
  focusedBotId?: string | null;
  onSelectBotFocus?: (botId: string | null) => void;
  onJumpToTab: (tab: StageTabKind) => void;
}) {
  const { snapshot } = useAppState();
  const [selectedBotId, setSelectedBotId] = useState<string | null>(focusedBotId ?? null);

  useEffect(() => {
    if (focusedBotId) {
      setSelectedBotId(focusedBotId);
    }
  }, [focusedBotId]);

  const candidateBots = useMemo(
    () => (memberBots.length > 0 ? memberBots : snapshot.bots),
    [memberBots, snapshot.bots],
  );

  const activeBot = useMemo(() => {
    if (selectedBotId) {
      const match = candidateBots.find((b) => b.id === selectedBotId);
      if (match) return match;
    }
    const busy = candidateBots.find(
      (b) => b.busy || b.turnPhase === "thinking" || b.turnPhase === "starting",
    );
    return busy ?? candidateBots[0] ?? null;
  }, [candidateBots, selectedBotId]);

  const botRunningProcs = useMemo(() => {
    return snapshot.processes.filter(
      (p) => p.status === "running" && (!p.threadId || p.threadId === threadId),
    );
  }, [snapshot.processes, threadId]);

  const botPendingDiffs = useMemo(() => {
    if (!activeBot) return [];
    return snapshot.reviewDiffs.filter(
      (d) => d.status === "pending" && (d.botId === activeBot.id || d.threadId === threadId),
    );
  }, [snapshot.reviewDiffs, activeBot, threadId]);

  const isBotActive = Boolean(
    activeBot &&
      (activeBot.busy || activeBot.turnPhase === "thinking" || activeBot.turnPhase === "starting"),
  );

  return (
    <div className="flex h-full min-h-0 flex-col gap-2.5">
      {candidateBots.length > 0 ? (
        <div
          className="flex shrink-0 flex-col gap-2 rounded-[10px] px-2.5 py-2"
          style={{
            background: "var(--bg-subtle)",
            border: "0.5px solid var(--edge-hairline)",
          }}
        >
          <div className="flex items-center gap-1 overflow-x-auto">
            {candidateBots.map((bot) => {
              const selected = activeBot?.id === bot.id;
              const live =
                bot.busy || bot.turnPhase === "thinking" || bot.turnPhase === "starting";
              return (
                <button
                  key={bot.id}
                  type="button"
                  onClick={() => {
                    setSelectedBotId(bot.id);
                    onSelectBotFocus?.(bot.id);
                  }}
                  className={cn(
                    "inline-flex h-[26px] shrink-0 cursor-pointer items-center gap-1.5 rounded-[7px] border-0 px-2 text-[11.5px] outline-none transition-colors focus:outline-none",
                    selected
                      ? "bg-[var(--bg-elevated)] font-medium text-[var(--ink-primary)] shadow-[var(--shadow-xs)]"
                      : "bg-transparent text-[var(--ink-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]",
                  )}
                >
                  <BotAvatar bot={bot} size={15} staticOnly />
                  <span className="max-w-[96px] truncate">{bot.name}</span>
                  {live ? (
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full animate-pulse"
                      style={{ background: "var(--status-online)" }}
                    />
                  ) : null}
                </button>
              );
            })}
          </div>

          {activeBot ? (
            <div className="flex items-center justify-between gap-2 px-0.5 text-[11px]">
              <div className="flex min-w-0 items-center gap-1.5 text-[var(--ink-tertiary)]">
                <span
                  className={cn("h-1.5 w-1.5 shrink-0 rounded-full", isBotActive && "animate-pulse")}
                  style={{
                    background: isBotActive ? "var(--status-online)" : "var(--ink-muted)",
                  }}
                />
                <span className="truncate">
                  {isBotActive ? "实时执行中" : "待命"} · {formatModelLabel(activeBot.model)}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {botRunningProcs.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => onJumpToTab("terminal")}
                    className="inline-flex h-[20px] cursor-pointer items-center gap-1 rounded-[5px] border-0 bg-[var(--bg-elevated)] px-1.5 text-[10.5px] font-medium text-[var(--ink-secondary)] outline-none transition-colors hover:text-[var(--ink-primary)]"
                  >
                    <Terminal size={10.5} />
                    <span>{botRunningProcs.length} 进程</span>
                  </button>
                ) : null}
                {botPendingDiffs.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => onJumpToTab("files")}
                    className="inline-flex h-[20px] cursor-pointer items-center gap-1 rounded-[5px] border-0 bg-[var(--bg-elevated)] px-1.5 text-[10.5px] font-medium text-[var(--ink-secondary)] outline-none transition-colors hover:text-[var(--ink-primary)]"
                  >
                    <FileText size={10.5} />
                    <span>{botPendingDiffs.length} 变更</span>
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <DockWebTab />
      </div>
    </div>
  );
}

export function StageSidebar({
  openTabs,
  activeTab,
  onSelectTab,
  onAddTab,
  onCloseTab,
  onClose,
  focusedDocId,
  focusedReviewId,
  focusedBotId,
  onSelectBotFocus,
  onSelectFileFocus,
}: StageSidebarProps) {
  const { snapshot, activeThreadId } = useAppState();
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const addMenuRef = useRef<HTMLDivElement | null>(null);

  const thread = useMemo(
    () => snapshot.threads.find((t) => t.id === activeThreadId) ?? snapshot.threads[0],
    [snapshot.threads, activeThreadId],
  );

  const group = useMemo(
    () =>
      thread?.kind === "group"
        ? snapshot.groups.find((g) => g.id === thread.targetId)
        : undefined,
    [thread, snapshot.groups],
  );

  const dmBot = useMemo(
    () =>
      thread?.kind === "bot_dm"
        ? snapshot.bots.find((b) => b.id === thread.targetId)
        : undefined,
    [thread, snapshot.bots],
  );

  const resolvedProjectId = group?.projectId ?? thread?.projectId ?? null;

  const memberBots = useMemo(() => {
    const botMap = new Map(snapshot.bots.map((b) => [b.id, b]));
    if (group) {
      return group.memberBotIds
        .map((id) => botMap.get(id))
        .filter((b): b is Bot => Boolean(b));
    }
    return dmBot ? [dmBot] : [];
  }, [group, dmBot, snapshot.bots]);

  const runningProcCount = useMemo(
    () => snapshot.processes.filter((p) => p.status === "running").length,
    [snapshot.processes],
  );

  const pendingDiffCount = useMemo(() => {
    if (!thread) return 0;
    const direct = snapshot.reviewDiffs.filter(
      (d) => d.threadId === thread.id && d.status === "pending",
    );
    return direct.length > 0
      ? direct.length
      : snapshot.reviewDiffs.filter((d) => d.status === "pending").length;
  }, [snapshot.reviewDiffs, thread]);

  useEffect(() => {
    if (!addMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (addMenuRef.current?.contains(e.target as Node | null)) return;
      setAddMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setAddMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [addMenuOpen]);

  if (!thread) return null;

  const visibleTabs = openTabs.length > 0 ? openTabs : [activeTab];
  const resolvedActiveTab = visibleTabs.includes(activeTab) ? activeTab : visibleTabs[0]!;

  return (
    <div
      className="flex h-full w-full flex-col overflow-hidden"
      style={{ background: "var(--bg-canvas)", color: "var(--ink-primary)" }}
    >
      {/* AGY-Style Multi-Tab Header Bar */}
      <div
        className="flex h-[42px] shrink-0 items-center justify-between gap-1 px-2"
        style={{
          background: "var(--bg-panel)",
          borderBottom: "0.5px solid var(--edge-hairline)",
        }}
      >
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-1">
          {visibleTabs.map((tab) => {
            const meta = STAGE_TAB_META[tab];
            const Icon = meta.icon;
            const isActive = tab === resolvedActiveTab;
            const showDot =
              (tab === "terminal" && runningProcCount > 0) ||
              (tab === "files" && pendingDiffCount > 0);
            const dotColor =
              tab === "terminal" ? "var(--status-online)" : "var(--status-warning)";

            return (
              <div
                key={tab}
                role="tab"
                aria-selected={isActive}
                tabIndex={0}
                onClick={() => onSelectTab(tab)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelectTab(tab);
                  }
                }}
                className={cn(
                  "group relative flex h-[28px] shrink-0 cursor-pointer select-none items-center gap-1.5 rounded-[7px] pl-2.5 pr-1.5 text-[12px] outline-none transition-all",
                  isActive
                    ? "bg-[var(--bg-canvas)] font-medium text-[var(--ink-primary)] shadow-[var(--shadow-xs)]"
                    : "bg-transparent font-normal text-[var(--ink-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]",
                )}
                style={
                  isActive
                    ? { border: "0.5px solid var(--edge-hairline)" }
                    : { border: "0.5px solid transparent" }
                }
              >
                <Icon size={12.5} strokeWidth={1.8} className="shrink-0" />
                <span className="leading-none">{meta.label}</span>
                {showDot ? (
                  <span
                    className={cn(
                      "h-1.5 w-1.5 shrink-0 rounded-full",
                      tab === "terminal" && "animate-pulse",
                    )}
                    style={{ background: dotColor }}
                  />
                ) : null}
                <button
                  type="button"
                  aria-label={`关闭 ${meta.label} 标签页`}
                  title={`关闭 ${meta.label}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(tab);
                  }}
                  className={cn(
                    "ml-0.5 inline-flex h-[16px] w-[16px] shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-[var(--ink-muted)] outline-none transition-all hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] focus:outline-none",
                    isActive ? "opacity-75 hover:opacity-100" : "opacity-0 group-hover:opacity-80",
                  )}
                >
                  <X size={11} strokeWidth={1.9} />
                </button>
              </div>
            );
          })}

          {/* + Dropdown to open/switch tabs */}
          <div ref={addMenuRef} className="relative shrink-0">
            <button
              type="button"
              aria-label="打开工具标签页"
              title="打开工具标签页"
              onClick={() => setAddMenuOpen((v) => !v)}
              className={cn(
                "inline-flex h-[26px] w-[26px] cursor-pointer items-center justify-center rounded-[7px] border-0 bg-transparent text-[var(--ink-tertiary)] outline-none transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] focus:outline-none",
                addMenuOpen && "bg-[var(--bg-hover)] text-[var(--ink-primary)]",
              )}
            >
              <Plus size={14} strokeWidth={1.8} />
            </button>

            {addMenuOpen ? (
              <div
                className="absolute top-[32px] left-0 z-50 flex w-[184px] flex-col gap-0.5 rounded-[11px] p-1"
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-strong)",
                  boxShadow: "var(--shadow-popover)",
                }}
              >
                {ALL_STAGE_TABS.map((tab) => {
                  const meta = STAGE_TAB_META[tab];
                  const Icon = meta.icon;
                  const alreadyOpen = visibleTabs.includes(tab);
                  return (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => {
                        onAddTab(tab);
                        setAddMenuOpen(false);
                      }}
                      className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[7px] border-0 bg-transparent px-2.5 py-1.5 text-left text-[12px] text-[var(--ink-primary)] outline-none transition-colors hover:bg-[var(--bg-hover)] focus:outline-none"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <Icon
                          size={13.5}
                          strokeWidth={1.75}
                          className="shrink-0 text-[var(--ink-secondary)]"
                        />
                        <span className="truncate">{meta.label}</span>
                      </span>
                      {alreadyOpen ? (
                        <Check size={12} strokeWidth={2} className="shrink-0 text-[var(--ink-muted)]" />
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        </div>

        {/* Right-side Collapse Sidebar Button */}
        <button
          type="button"
          aria-label="收起展示侧边栏"
          title="收起展示侧边栏"
          onClick={onClose}
          className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-[var(--ink-tertiary)] outline-none transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] focus:outline-none"
        >
          <X size={14.5} strokeWidth={1.8} />
        </button>
      </div>

      {/* Tab Content Viewport */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3.5 py-3">
        {resolvedActiveTab === "terminal" ? <DockTerminalTab threadId={thread.id} /> : null}
        {resolvedActiveTab === "screen" ? (
          <StageScreenViewport
            threadId={thread.id}
            memberBots={memberBots}
            focusedBotId={focusedBotId}
            onSelectBotFocus={onSelectBotFocus}
            onJumpToTab={onAddTab}
          />
        ) : null}
        {resolvedActiveTab === "files" ? (
          <DockFilesTab
            threadId={thread.id}
            groupId={group?.id}
            projectId={resolvedProjectId}
            focusedDocId={focusedDocId}
            focusedReviewId={focusedReviewId}
            onSelectFocus={onSelectFileFocus}
          />
        ) : null}
        {resolvedActiveTab === "miniapp" ? <StageMiniAppViewport /> : null}
      </div>
    </div>
  );
}
