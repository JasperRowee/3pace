import type { Bot, GroupSharedScreenState, SharedScreenKind } from "@3pace/shared";
import { SplitPane, cn } from "@3pace/ui";
import { MessageSquare, Minimize2, Minus } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { desktopApi } from "../lib/api.ts";
import { useAppState } from "../state/AppStateContext.tsx";
import {
  BROWSER_AI_NAVIGATE_EVENT,
  BrowserSplitPane,
} from "./messages/BrowserSplitPane.tsx";
import { ChatStream } from "./messages/ChatStream.tsx";
import type { FilesSubTab, OsSubTab } from "./messages/DockTaskAndLive.tsx";
import {
  DOCK_FOCUS_TASK_EVENT,
  RightFloatingDock,
  StandaloneFileSidebar,
  type DockSection,
  type InlineFileItem,
  type ScreenSubTab,
} from "./messages/RightFloatingDock.tsx";
import {
  StandaloneScreenSidebar,
  type ScreenDisplayMode,
} from "./messages/SharedScreenSurface.tsx";
import { nextFocusState, type FocusState } from "./messages/tasks/TasksDrawerModel.ts";
import type { ThreadInfoTab } from "./messages/ThreadInfoModal.tsx";
import {
  useRightMenuCounts,
  type UpperDockTab,
  type WorkspaceToolKind,
} from "./RightDock.tsx";

export interface FocusLiveSurfaceOpts {
  docId?: string | null;
  reviewId?: string | null;
  botId?: string | null;
  osSubTab?: OsSubTab;
  filesSubTab?: FilesSubTab;
}

export type RightSidebarMode = "none" | "stage";

const SIDEBAR_MIN_W = 360;
const SIDEBAR_DEFAULT_W = 480;
const CHAT_MIN_READABLE_W = 500;
const SIDEBAR_MAX_VW_RATIO = 0.5;

function computeSidebarMaxW(vw: number, leftChrome: number): number {
  return Math.max(
    SIDEBAR_MIN_W,
    Math.min(Math.floor(vw * SIDEBAR_MAX_VW_RATIO), vw - leftChrome - CHAT_MIN_READABLE_W),
  );
}

function clampSidebarW(w: number, max: number): number {
  return Math.round(Math.min(max, Math.max(SIDEBAR_MIN_W, w)));
}

const DESTRUCTIVE_SHELL_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: "rm -rf /", regex: /\brm\s+-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*\s+\/(?:\s|$|\*)/i },
  { label: "rm -rf /", regex: /\brm\s+-[a-zA-Z]*f[a-zA-Z]*r[a-zA-Z]*\s+\/(?:\s|$|\*)/i },
  { label: "git push --force", regex: /\bgit\s+push\b[^\n]*(?:--force\b|--force-with-lease\b|\s-f\b)/i },
  { label: "sudo rm", regex: /\bsudo\s+rm\b/i },
  { label: "/Applications/3pace.app", regex: /\/Applications\/3pace\.app\b/i },
];

function detectDestructiveShellCommand(command: string): string | null {
  for (const item of DESTRUCTIVE_SHELL_PATTERNS) {
    if (item.regex.test(command)) return item.label;
  }
  return null;
}

export interface MessagesViewProps {
  isActive?: boolean;
}

export function MessagesView({ isActive = true }: MessagesViewProps) {
  const { snapshot, activeThreadId, refreshSnapshot } = useAppState();
  const chatWrapperRef = useRef<HTMLDivElement | null>(null);
  const menuTriggerRef = useRef<HTMLButtonElement | null>(null);

  const menuCounts = useRightMenuCounts();

  const [activeDockSection, setActiveDockSection] = useState<DockSection | null>("tasks");
  const [activeScreenSubTab, setActiveScreenSubTab] = useState<ScreenSubTab>("browser");
  const [floatingDockVisible, setFloatingDockVisible] = useState(true);
  const [screenDisplayMode, setScreenDisplayMode] = useState<ScreenDisplayMode>("dock");
  const [expandedFile, setExpandedFile] = useState<InlineFileItem | null>(null);
  const [browserSplitOpen, setBrowserSplitOpen] = useState(false);
  const [browserFullscreen, setBrowserFullscreen] = useState(false);
  const [floatingChatOpen, setFloatingChatOpen] = useState(false);
  const [floatingChatOffset, setFloatingChatOffset] = useState<{ x: number; y: number }>({
    x: 0,
    y: 0,
  });
  const [isDraggingFloatingChat, setIsDraggingFloatingChat] = useState(false);
  const floatingChatRef = useRef<HTMLDivElement | null>(null);
  const [aiBrowserNavUrl, setAiBrowserNavUrl] = useState<string | null>(null);
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const [isResizingSidebar, setIsResizingSidebar] = useState(false);
  const [pendingDangerCommand, setPendingDangerCommand] = useState<{
    command: string;
    reason: string;
  } | null>(null);

  const [optimisticScreenByThread, setOptimisticScreenByThread] = useState<
    Record<string, GroupSharedScreenState | null>
  >({});

  const readSidebarMaxW = useCallback(() => {
    if (typeof window === "undefined") return SIDEBAR_MIN_W;
    const left = splitContainerRef.current?.getBoundingClientRect().left ?? 0;
    return computeSidebarMaxW(window.innerWidth, Math.max(0, left));
  }, []);

  const [sidebarMaxW, setSidebarMaxW] = useState(() =>
    typeof window === "undefined" ? SIDEBAR_MIN_W : computeSidebarMaxW(window.innerWidth, 0),
  );

  const [sidebarWidth, setSidebarWidth] = useState(() => {
    if (typeof window === "undefined") return SIDEBAR_DEFAULT_W;
    const saved = Number(window.localStorage.getItem("3pace-detail-width"));
    const base = Number.isFinite(saved) && saved >= SIDEBAR_MIN_W ? saved : SIDEBAR_DEFAULT_W;
    return clampSidebarW(base, sidebarMaxW);
  });

  const [focusedDocId, setFocusedDocId] = useState<string | null>(null);
  const [focusedDocNonce, setFocusedDocNonce] = useState(0);
  const [focusedBotId, setFocusedBotId] = useState<string | null>(null);
  const [focusedTask, setFocusedTask] = useState<FocusState | null>(null);

  const [pendingInsert, setPendingInsert] = useState<{
    id: number;
    text: string;
    mentionName?: string;
  } | null>(null);

  const [pendingTerminalCommand, setPendingTerminalCommand] = useState<{
    id: number;
    command: string;
  } | null>(null);

  const thread = useMemo(
    () => snapshot.threads.find((t) => t.id === activeThreadId) ?? snapshot.threads[0],
    [snapshot.threads, activeThreadId],
  );
  const group = useMemo(
    () => (thread?.kind === "group" ? snapshot.groups.find((g) => g.id === thread.targetId) : undefined),
    [thread, snapshot.groups],
  );
  const dmBot = useMemo(
    () => (thread?.kind === "bot_dm" ? snapshot.bots.find((b) => b.id === thread.targetId) : undefined),
    [thread, snapshot.bots],
  );

  const memberBots = useMemo(() => {
    const map = new Map(snapshot.bots.map((b) => [b.id, b]));
    if (group) {
      return group.memberBotIds.map((id) => map.get(id)).filter((b): b is Bot => Boolean(b));
    }
    return dmBot ? [dmBot] : [];
  }, [group, dmBot, snapshot.bots]);

  const activeThreadKey = thread?.id ?? "";
  const effectiveSharedScreen: GroupSharedScreenState | null = useMemo(() => {
    if (activeThreadKey && activeThreadKey in optimisticScreenByThread) {
      return optimisticScreenByThread[activeThreadKey] ?? null;
    }
    return group?.sharedScreen ?? null;
  }, [activeThreadKey, optimisticScreenByThread, group?.sharedScreen]);

  const activeScreenKind = effectiveSharedScreen?.activeKind ?? null;

  // Safety net: detach any legacy native split WebContentsView whenever Messages tab is hidden
  useEffect(() => {
    if (!isActive) {
      void window.threePace?.browserDetachSplit?.({ roomId: activeThreadKey || undefined });
    }
  }, [isActive, activeThreadKey]);

  // Auto-open the right floating dock and close any conflicting expanded panels on 3pace:focus-dock-task
  useEffect(() => {
    const onFocusDockTask = (ev: Event) => {
      const target = (ev as CustomEvent<{ target?: string }>).detail?.target?.trim();
      if (target) {
        setFocusedTask((prev) => nextFocusState(prev, target, Date.now()));
      }
      setExpandedFile(null);
      setScreenDisplayMode("dock");
      setBrowserSplitOpen(false);
      setBrowserFullscreen(false);
      setFloatingChatOpen(false);
      setFloatingChatOffset({ x: 0, y: 0 });
      if (activeThreadKey) {
        void window.threePace?.browserDetachSplit?.({ roomId: activeThreadKey });
      }
      setActiveDockSection("tasks");
      setFloatingDockVisible(true);
    };
    window.addEventListener(DOCK_FOCUS_TASK_EVENT, onFocusDockTask);
    return () => window.removeEventListener(DOCK_FOCUS_TASK_EVENT, onFocusDockTask);
  }, [activeThreadKey]);

  // Reset standalone expanded overlays & detach native split browser when switching threads;
  // also avoid keeping "screen" forced open when switching to a thread with no active screen session.
  useEffect(() => {
    setExpandedFile(null);
    setScreenDisplayMode("dock");
    setBrowserSplitOpen(false);
    setBrowserFullscreen(false);
    setFloatingChatOpen(false);
    setFloatingChatOffset({ x: 0, y: 0 });
    setAiBrowserNavUrl(null);
    setFocusedTask(null);
    setActiveDockSection((prev) => (prev === "screen" ? "tasks" : prev));
    return () => {
      if (activeThreadKey) {
        void window.threePace?.browserDetachSplit?.({ roomId: activeThreadKey });
      }
    };
  }, [activeThreadKey]);

  // Never auto-open the full right split sidebar (BrowserSplitPane) when AI navigates.
  // Keep the compact dock Screen -> Browser as an always-on live preview; the right split sidebar
  // opens ONLY when the user explicitly clicks to open it.
  useEffect(() => {
    const onAiNavigate = (e: Event) => {
      const detail = (e as CustomEvent<{ roomId?: string; url?: string; reveal?: boolean }>).detail;
      if (!detail?.url) return;
      const targetRoom = (detail.roomId || "").trim();
      if (targetRoom && targetRoom !== "default" && activeThreadKey && targetRoom !== activeThreadKey) {
        return;
      }
      setAiBrowserNavUrl(detail.url);
      setExpandedFile(null);
      setFloatingDockVisible(true);
      setActiveDockSection("screen");
      setActiveScreenSubTab("browser");
    };
    window.addEventListener(BROWSER_AI_NAVIGATE_EVENT, onAiNavigate);
    return () => window.removeEventListener(BROWSER_AI_NAVIGATE_EVENT, onAiNavigate);
  }, [activeThreadKey]);

  // If shared screen is closed externally, return display mode to dock
  useEffect(() => {
    if (!activeScreenKind && screenDisplayMode !== "dock") {
      setScreenDisplayMode("dock");
    }
  }, [activeScreenKind, screenDisplayMode]);

  // Auto-open right dock (屏幕 → browser/miniapp) when AI updates sharedScreen to browser or miniapp
  const prevThreadKeyForScreenRef = useRef<string>(activeThreadKey);
  const lastSeenScreenEventRef = useRef<string | null>(
    group?.sharedScreen
      ? `${activeThreadKey}:${group.sharedScreen.activeKind ?? ""}:${group.sharedScreen.updatedAt ?? 0}`
      : null,
  );
  const lastSeenAiBrowserActionAtRef = useRef<number>(0);

  const hasActiveBotTurnInThread = useMemo(() => {
    if (!activeThreadKey) return false;
    return snapshot.bots.some((b) => {
      if (b.activeThreadId !== activeThreadKey) return false;
      if (b.turnPhase === "waiting_approval" && !b.busy) return false;
      return Boolean(b.busy || (b.turnPhase && b.turnPhase !== "idle"));
    });
  }, [snapshot.bots, activeThreadKey]);

  const autoOpenBrowserDock = useCallback(() => {
    setExpandedFile(null);
    setFloatingDockVisible(true);
    setActiveDockSection("screen");
    setActiveScreenSubTab("browser");
  }, []);

  useEffect(() => {
    const shared = group?.sharedScreen;
    const key = shared
      ? `${activeThreadKey}:${shared.activeKind ?? ""}:${shared.updatedAt ?? 0}`
      : null;

    if (prevThreadKeyForScreenRef.current !== activeThreadKey) {
      prevThreadKeyForScreenRef.current = activeThreadKey;
      lastSeenScreenEventRef.current = key;
      lastSeenAiBrowserActionAtRef.current = 0;
      return;
    }

    if (!shared || key === lastSeenScreenEventRef.current) return;
    lastSeenScreenEventRef.current = key;

    // Only auto-open the Screen tab for a genuinely fresh live update (never stale persisted state)
    const isFreshUpdate =
      typeof shared.updatedAt === "number" && Date.now() - shared.updatedAt < 15_000;
    const isBrowserSurface =
      shared.activeKind === "browser" ||
      (shared as { surface?: string }).surface === "browser";
    if (isFreshUpdate && (isBrowserSurface || shared.activeKind === "miniapp")) {
      setExpandedFile(null);
      setFloatingDockVisible(true);
      setActiveDockSection("screen");
      setActiveScreenSubTab(shared.activeKind === "miniapp" ? "miniapp" : "browser");
    }
  }, [
    activeThreadKey,
    group?.sharedScreen?.activeKind,
    group?.sharedScreen?.updatedAt,
  ]);

  // Keep the compact dock Screen → Browser preview visible when a bot performs a fresh browser action
  // (never auto-opening the full right split sidebar — user opens that manually).
  useEffect(() => {
    if (!activeThreadKey || !hasActiveBotTurnInThread) return;
    let cancelled = false;
    const checkFreshAiBrowserAction = async () => {
      if (cancelled) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      try {
        const status = await desktopApi.browserStatus(activeThreadKey);
        if (cancelled) return;
        const lastAiAction = status.lastAiAction as ({ at?: number; reveal?: boolean } | null | undefined);
        const actionAt = lastAiAction?.at;
        if (
          typeof actionAt === "number" &&
          actionAt > lastSeenAiBrowserActionAtRef.current &&
          Date.now() - actionAt < 8_000
        ) {
          lastSeenAiBrowserActionAtRef.current = actionAt;
          autoOpenBrowserDock();
        }
      } catch {
        // ignore transient poll errors
      }
    };
    void checkFreshAiBrowserAction();
    const timer = window.setInterval(() => {
      void checkFreshAiBrowserAction();
    }, 2000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [activeThreadKey, hasActiveBotTurnInThread, autoOpenBrowserDock]);

  const standaloneSidebarKind: "screen" | "file" | null =
    activeScreenKind && screenDisplayMode === "sidebar"
      ? "screen"
      : expandedFile
        ? "file"
        : null;

  const standaloneSidebarOpen = standaloneSidebarKind !== null;

  useLayoutEffect(() => {
    const sync = () => {
      const max = readSidebarMaxW();
      setSidebarMaxW(max);
      setSidebarWidth((w) => (w > max ? max : w));
    };
    sync();
    window.addEventListener("resize", sync);
    const container = splitContainerRef.current;
    const observer =
      typeof ResizeObserver !== "undefined" && container ? new ResizeObserver(sync) : null;
    if (observer && container) {
      observer.observe(container);
    }
    return () => {
      window.removeEventListener("resize", sync);
      observer?.disconnect();
    };
  }, [readSidebarMaxW, standaloneSidebarOpen]);

  // Close standalone sidebar on Escape
  useEffect(() => {
    if (!standaloneSidebarOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (document.querySelector(".tp-modal-backdrop")) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      if (standaloneSidebarKind === "screen") {
        setScreenDisplayMode("dock");
      } else {
        setExpandedFile(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [standaloneSidebarOpen, standaloneSidebarKind]);

  const handleUpdateSharedScreen = useCallback(
    (patch: {
      activeKind: SharedScreenKind | null;
      computerUseEnabled?: boolean;
      browserUrl?: string | null;
      miniAppId?: string | null;
    }) => {
      if (!activeThreadKey) return;
      const openedBy = snapshot.me?.name ?? "Me";
      const nextState: GroupSharedScreenState | null = patch.activeKind
        ? {
            activeKind: patch.activeKind,
            computerUseEnabled:
              patch.computerUseEnabled ??
              (patch.activeKind === "host_screen"
                ? (effectiveSharedScreen?.computerUseEnabled ?? true)
                : undefined),
            browserUrl:
              patch.browserUrl !== undefined
                ? patch.browserUrl
                : effectiveSharedScreen?.browserUrl ?? null,
            miniAppId:
              patch.miniAppId !== undefined
                ? patch.miniAppId
                : effectiveSharedScreen?.miniAppId ?? null,
            openedBy,
            updatedAt: Date.now(),
          }
        : null;

      setOptimisticScreenByThread((prev) => ({ ...prev, [activeThreadKey]: nextState }));

      if (!patch.activeKind) {
        setScreenDisplayMode("dock");
      }

      if (group) {
        void desktopApi
          .patchGroupSharedScreen(group.id, {
            activeKind: patch.activeKind,
            computerUseEnabled:
              patch.activeKind === "host_screen"
                ? (patch.computerUseEnabled ?? true)
                : patch.computerUseEnabled,
            browserUrl: patch.browserUrl,
            miniAppId: patch.miniAppId,
            openedBy,
          })
          .then(() => refreshSnapshot())
          .finally(() => {
            setOptimisticScreenByThread((prev) => {
              const next = { ...prev };
              delete next[activeThreadKey];
              return next;
            });
          });
      }
    },
    [activeThreadKey, effectiveSharedScreen, group, snapshot.me?.name, refreshSnapshot],
  );

  const handleSelectScreenKind = useCallback(
    (kind: SharedScreenKind | null) => {
      handleUpdateSharedScreen({
        activeKind: kind,
        computerUseEnabled: kind === "host_screen" ? true : undefined,
        ...(kind === "miniapp"
          ? {
              miniAppId:
                effectiveSharedScreen?.activeKind === "miniapp"
                  ? (effectiveSharedScreen.miniAppId ?? null)
                  : null,
            }
          : {}),
      });
    },
    [handleUpdateSharedScreen, effectiveSharedScreen?.activeKind, effectiveSharedScreen?.miniAppId],
  );

  const handleChangeScreenDisplayMode = useCallback((mode: ScreenDisplayMode) => {
    if (mode === "sidebar") {
      setExpandedFile(null);
    }
    setScreenDisplayMode(mode);
  }, []);

  const handleExpandFileSidebar = useCallback((item: InlineFileItem) => {
    setScreenDisplayMode((prev) => (prev === "sidebar" ? "dock" : prev));
    setExpandedFile(item);
  }, []);

  const handleExpandSplitBrowser = useCallback(() => {
    setExpandedFile(null);
    setScreenDisplayMode("dock");
    setBrowserSplitOpen(true);
  }, []);

  const handleCloseSplitBrowser = useCallback(() => {
    setBrowserSplitOpen(false);
    setBrowserFullscreen(false);
    setFloatingChatOpen(false);
    setFloatingChatOffset({ x: 0, y: 0 });
    if (activeThreadKey) {
      void window.threePace?.browserDetachSplit?.({ roomId: activeThreadKey });
    }
  }, [activeThreadKey]);

  const handleToggleBrowserFullscreen = useCallback(() => {
    setBrowserFullscreen((prev) => {
      const next = !prev;
      if (!next) {
        setFloatingChatOpen(false);
        setFloatingChatOffset({ x: 0, y: 0 });
      }
      return next;
    });
  }, []);

  const handleExitBrowserFullscreen = useCallback(() => {
    setBrowserFullscreen(false);
    setFloatingChatOpen(false);
    setFloatingChatOffset({ x: 0, y: 0 });
  }, []);

  const handleFloatingChatDragStart = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const startX = e.clientX;
      const startY = e.clientY;
      const originX = floatingChatOffset.x;
      const originY = floatingChatOffset.y;
      const containerRect = splitContainerRef.current?.getBoundingClientRect();
      const popoverRect = floatingChatRef.current?.getBoundingClientRect();
      const maxLeftMove = containerRect && popoverRect ? -(containerRect.width - popoverRect.width - 32) : -600;
      const maxUpMove = containerRect && popoverRect ? -(containerRect.height - popoverRect.height - 32) : -400;

      let latestX = originX;
      let latestY = originY;
      let rafId: number | null = null;
      setIsDraggingFloatingChat(true);

      const applyFrame = () => {
        rafId = null;
        if (floatingChatRef.current) {
          floatingChatRef.current.style.transform = `translate3d(${latestX}px, ${latestY}px, 0)`;
        }
      };

      const onMove = (moveEvt: PointerEvent) => {
        latestX = Math.max(Math.min(0, maxLeftMove), Math.min(0, originX + (moveEvt.clientX - startX)));
        latestY = Math.max(Math.min(0, maxUpMove), Math.min(0, originY + (moveEvt.clientY - startY)));
        if (rafId === null) {
          rafId = window.requestAnimationFrame(applyFrame);
        }
      };

      const onUp = () => {
        if (rafId !== null) {
          window.cancelAnimationFrame(rafId);
          rafId = null;
        }
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        setIsDraggingFloatingChat(false);
        setFloatingChatOffset({ x: latestX, y: latestY });
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    },
    [floatingChatOffset.x, floatingChatOffset.y],
  );

  const handleToggleDock = useCallback(() => {
    if (browserSplitOpen) {
      handleCloseSplitBrowser();
    } else if (standaloneSidebarOpen) {
      setExpandedFile(null);
      setScreenDisplayMode("dock");
    } else {
      setFloatingDockVisible((prev) => !prev);
    }
  }, [browserSplitOpen, handleCloseSplitBrowser, standaloneSidebarOpen]);

  const runCommandInPty = useCallback((command: string) => {
    const trimmed = command.trim();
    if (!trimmed) return;
    setExpandedFile(null);
    setScreenDisplayMode("dock");
    setFloatingDockVisible(true);
    setActiveDockSection("screen");
    setActiveScreenSubTab("terminal");
    setPendingTerminalCommand({ id: Date.now(), command: trimmed });
  }, []);

  const handleSendToTerminal = useCallback(
    (command: string) => {
      const trimmed = command.trim();
      if (!trimmed) return;
      const dangerReason = detectDestructiveShellCommand(trimmed);
      if (dangerReason) {
        setPendingDangerCommand({ command: trimmed, reason: dangerReason });
        return;
      }
      runCommandInPty(trimmed);
    },
    [runCommandInPty],
  );

  const consumePendingTerminalCommand = useCallback(() => {
    setPendingTerminalCommand(null);
  }, []);

  const handleSidebarWidthChange = useCallback(
    (w: number) => {
      const clamped = clampSidebarW(w, readSidebarMaxW());
      setSidebarWidth(clamped);
      try {
        window.localStorage.setItem("3pace-detail-width", String(clamped));
      } catch {
        // ignore
      }
    },
    [readSidebarMaxW],
  );

  const handleMentionBot = useCallback((botName: string) => {
    const cleanName = botName.trim().replace(/^@+/, "");
    if (!cleanName) return;
    setPendingInsert({ id: Date.now(), text: `@${cleanName} `, mentionName: cleanName });
  }, []);

  const handleInsertText = useCallback((text: string) => {
    if (!text) return;
    setPendingInsert({ id: Date.now(), text });
  }, []);

  const handleOpenWorkflowPanel = useCallback(() => {
    setExpandedFile(null);
    setScreenDisplayMode("dock");
    setFloatingDockVisible(true);
    setActiveDockSection("workflow");
  }, []);

  const consumePendingInsert = useCallback(() => {
    setPendingInsert(null);
  }, []);

  const handleOpenRoomPanel = useCallback((sec?: ThreadInfoTab) => {
    setFloatingDockVisible(true);
    if (sec === "skills") {
      setActiveDockSection("skills");
    } else if (sec === "members" || sec === "settings") {
      setActiveDockSection("settings");
    } else {
      setActiveDockSection("files");
    }
  }, []);

  const handleOpenThreadInfo = useCallback(
    (tab: ThreadInfoTab) => {
      handleOpenRoomPanel(tab);
    },
    [handleOpenRoomPanel],
  );

  const handleFocusLiveSurface = useCallback(
    (surface: UpperDockTab | WorkspaceToolKind, opts?: FocusLiveSurfaceOpts) => {
      setFloatingDockVisible(true);
      if (opts?.docId !== undefined) {
        setFocusedDocId(opts.docId);
        if (opts.docId) setFocusedDocNonce((n) => n + 1);
      }
      if (opts?.botId !== undefined) setFocusedBotId(opts.botId);

      if (surface === "terminal") {
        setActiveDockSection("screen");
        setActiveScreenSubTab("terminal");
      } else if (surface === "file" || surface === "files") {
        setExpandedFile(null);
        setScreenDisplayMode("dock");
        if (browserSplitOpen) handleCloseSplitBrowser();
        setActiveDockSection("files");
      } else if (surface === "browser" || surface === "web") {
        setActiveDockSection("screen");
        setActiveScreenSubTab("browser");
      } else if (surface === "miniapp") {
        setActiveDockSection("screen");
        setActiveScreenSubTab("miniapp");
      } else {
        setActiveDockSection("screen");
        setActiveScreenSubTab("control");
      }
    },
    [browserSplitOpen, handleCloseSplitBrowser],
  );

  const hasActiveBadge =
    menuCounts.pendingApprovalCount > 0 || menuCounts.runningTaskCount > 0;

  const isBrowserFullscreenActive = browserSplitOpen && browserFullscreen;
  const floatingChatTitle = group?.name || dmBot?.name || thread?.title || "群聊";
  const floatingChatUnreadCount = thread?.unreadCount ?? 0;

  const showFloatingDock =
    !standaloneSidebarOpen && !browserSplitOpen && !isBrowserFullscreenActive && floatingDockVisible;
  const floatingRightInset = showFloatingDock ? 316 : 0;

  return (
    <div ref={splitContainerRef} className="relative flex h-full w-full overflow-hidden">
      {!isBrowserFullscreenActive ? (
        <div
          ref={chatWrapperRef}
          className="relative flex h-full min-w-0 flex-1 flex-col overflow-hidden"
        >
          <ChatStream
            dockOpen={standaloneSidebarOpen}
            roomPanelOpen={false}
            onToggleDock={handleToggleDock}
            menuOpen={false}
            menuMuted={!standaloneSidebarOpen && !floatingDockVisible}
            menuTriggerRef={menuTriggerRef}
            menuPendingCount={menuCounts.pendingApprovalCount}
            menuHasActive={hasActiveBadge}
            rightFloatingInset={floatingRightInset}
            onOpenRoomPanel={handleOpenRoomPanel}
            onOpenWorkflowPanel={handleOpenWorkflowPanel}
            onFocusLiveSurface={handleFocusLiveSurface}
            onSendToTerminal={handleSendToTerminal}
            onOpenThreadInfo={handleOpenThreadInfo}
            pendingInsert={pendingInsert}
            onConsumeInsert={consumePendingInsert}
          />

          {/* Non-blocking inline confirmation banner for destructive 1-click shell commands */}
          {pendingDangerCommand ? (
            <div
              role="alert"
              className="app-no-drag pointer-events-auto absolute top-[62px] left-1/2 z-30 flex max-w-[520px] -translate-x-1/2 items-center gap-3 rounded-[12px] px-3.5 py-2.5"
              style={{
                background: "var(--bg-elevated)",
                border: "0.5px solid color-mix(in srgb, var(--status-warning) 55%, var(--edge-strong))",
                boxShadow: "var(--shadow-popover)",
              }}
            >
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-[12px] font-medium text-[var(--ink-primary)]">
                  检测到高危命令（{pendingDangerCommand.reason}），确认在终端运行？
                </span>
                <code className="font-mono-code truncate text-[11px] text-[var(--ink-tertiary)]">
                  {pendingDangerCommand.command}
                </code>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setPendingDangerCommand(null)}
                  className="tp-press inline-flex h-[26px] cursor-pointer items-center rounded-[7px] border-0 bg-transparent px-2.5 text-[11.5px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const cmd = pendingDangerCommand.command;
                    setPendingDangerCommand(null);
                    runCommandInPty(cmd);
                  }}
                  className="tp-press inline-flex h-[26px] cursor-pointer items-center rounded-[7px] border-0 px-2.5 text-[11.5px] font-medium text-white transition-opacity hover:opacity-90"
                  style={{ background: "var(--status-danger)" }}
                >
                  确认运行
                </button>
              </div>
            </div>
          ) : null}

          {/* Redesigned Right Floating Dock: Top 3×2 Grid + Bottom Unified Inline Card */}
          <RightFloatingDock
            visible={showFloatingDock}
            activeSection={activeDockSection}
            onSelectSection={setActiveDockSection}
            activeScreenSubTab={activeScreenSubTab}
            onSelectScreenSubTab={setActiveScreenSubTab}
            sharedScreen={
              aiBrowserNavUrl
                ? {
                    ...(effectiveSharedScreen ?? { activeKind: "browser" as const, updatedAt: Date.now() }),
                    browserUrl: aiBrowserNavUrl,
                  }
                : effectiveSharedScreen
            }
            screenDisplayMode={screenDisplayMode}
            onSelectScreenKind={handleSelectScreenKind}
            onUpdateSharedScreen={handleUpdateSharedScreen}
            onChangeScreenDisplayMode={handleChangeScreenDisplayMode}
            onExpandSplitBrowser={handleExpandSplitBrowser}
            onCloseSplitBrowser={handleCloseSplitBrowser}
            splitBrowserOpen={browserSplitOpen}
            onExpandFileSidebar={handleExpandFileSidebar}
            onMentionBot={handleMentionBot}
            onInsertText={handleInsertText}
            focusedBotId={focusedBotId}
            focusedTaskId={focusedTask?.target ?? null}
            focusedTaskNonce={focusedTask?.nonce ?? 0}
            focusedDocId={focusedDocId}
            focusedDocNonce={focusedDocNonce}
            pendingTerminalCommand={pendingTerminalCommand}
            onConsumePendingTerminalCommand={consumePendingTerminalCommand}
          />
        </div>
      ) : null}

      {/* Same-Window Right Split-Pane Browser (or Fullscreen Browser) */}
      {browserSplitOpen ? (
        <BrowserSplitPane
          roomId={activeThreadKey || undefined}
          initialUrl={aiBrowserNavUrl || effectiveSharedScreen?.browserUrl}
          onClose={handleCloseSplitBrowser}
          fullscreen={isBrowserFullscreenActive}
          onToggleFullscreen={handleToggleBrowserFullscreen}
          onExitFullscreen={handleExitBrowserFullscreen}
          onPickElement={(_el, formattedRef) => {
            handleInsertText(formattedRef);
            if (isBrowserFullscreenActive) {
              setFloatingChatOpen(true);
            }
          }}
        />
      ) : null}

      {/* Fullscreen Mode: Floating Group Chat Popover (Bottom-Right) */}
      {isBrowserFullscreenActive ? (
        <>
          {isDraggingFloatingChat ? (
            <div className="pointer-events-auto fixed inset-0 z-40 cursor-grabbing bg-transparent" />
          ) : null}
          {floatingChatOpen ? (
            <div
              ref={floatingChatRef}
              role="dialog"
              aria-label={`${floatingChatTitle} 对话浮窗`}
              className="app-no-drag absolute right-4 bottom-4 z-50 flex flex-col overflow-hidden rounded-2xl"
              style={{
                width: "min(400px, calc(100% - 32px))",
                height: "min(580px, 76vh)",
                transform: `translate3d(${floatingChatOffset.x}px, ${floatingChatOffset.y}px, 0)`,
                background: "var(--bg-canvas)",
                border: "0.5px solid var(--edge-strong)",
                boxShadow: "var(--shadow-popover)",
              }}
            >
              {/* Draggable Header Bar */}
              <div
                onPointerDown={handleFloatingChatDragStart}
                className="flex h-[38px] shrink-0 cursor-grab items-center justify-between gap-2 px-3 select-none active:cursor-grabbing"
                style={{
                  background: "var(--bg-elevated)",
                  borderBottom: "0.5px solid var(--edge-hairline)",
                }}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <MessageSquare
                    size={13}
                    strokeWidth={1.9}
                    className="shrink-0 text-[var(--ink-secondary)]"
                  />
                  <span className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                    {floatingChatTitle}
                  </span>
                  {hasActiveBotTurnInThread ? (
                    <span
                      title="AI 正在处理中"
                      className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full"
                      style={{ background: "var(--status-online)" }}
                    />
                  ) : null}
                </div>
                <div
                  className="flex shrink-0 items-center gap-1"
                  onPointerDown={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    onClick={handleExitBrowserFullscreen}
                    title="退出全屏 (Esc)"
                    aria-label="退出全屏"
                    className="tp-press inline-flex h-[24px] w-[24px] cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent text-[var(--ink-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                  >
                    <Minimize2 size={12.5} strokeWidth={1.85} />
                  </button>
                  <button
                    type="button"
                    onClick={() => setFloatingChatOpen(false)}
                    title="收起对话浮窗"
                    aria-label="收起对话浮窗"
                    className="tp-press inline-flex h-[24px] w-[24px] cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent text-[var(--ink-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                  >
                    <Minus size={13} strokeWidth={1.9} />
                  </button>
                </div>
              </div>

              {/* Live ChatStream */}
              <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
                <ChatStream
                  dockOpen={false}
                  roomPanelOpen={false}
                  onToggleDock={() => setFloatingChatOpen(false)}
                  menuOpen={false}
                  menuMuted={true}
                  rightFloatingInset={0}
                  onOpenRoomPanel={(sec) => {
                    handleExitBrowserFullscreen();
                    handleOpenRoomPanel(sec);
                  }}
                  onOpenWorkflowPanel={() => {
                    handleExitBrowserFullscreen();
                    handleOpenWorkflowPanel();
                  }}
                  onFocusLiveSurface={(surface, opts) => {
                    handleExitBrowserFullscreen();
                    handleFocusLiveSurface(surface, opts);
                  }}
                  onSendToTerminal={(cmd) => {
                    handleExitBrowserFullscreen();
                    handleSendToTerminal(cmd);
                  }}
                  onOpenThreadInfo={(tab) => {
                    handleExitBrowserFullscreen();
                    handleOpenThreadInfo(tab);
                  }}
                  pendingInsert={pendingInsert}
                  onConsumeInsert={consumePendingInsert}
                />
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setFloatingChatOpen(true)}
              title={`打开「${floatingChatTitle}」对话浮窗`}
              aria-label={`打开 ${floatingChatTitle} 对话浮窗`}
              className="tp-press app-no-drag absolute right-4 bottom-4 z-50 inline-flex h-[40px] max-w-[260px] cursor-pointer items-center gap-2 rounded-full px-3.5 text-[12.5px] font-medium text-[var(--ink-primary)] transition-transform hover:scale-[1.02]"
              style={{
                background: "color-mix(in srgb, var(--bg-elevated) 92%, transparent)",
                border: "0.5px solid var(--edge-strong)",
                boxShadow: "var(--shadow-popover)",
                backdropFilter: "blur(14px)",
              }}
            >
              <MessageSquare
                size={14}
                strokeWidth={1.9}
                className="shrink-0 text-[var(--ink-secondary)]"
              />
              <span className="truncate">{floatingChatTitle}</span>
              {hasActiveBotTurnInThread ? (
                <span
                  title="AI 正在处理中"
                  className="h-2 w-2 shrink-0 animate-pulse rounded-full"
                  style={{ background: "var(--status-online)" }}
                />
              ) : null}
              {floatingChatUnreadCount > 0 ? (
                <span
                  className="inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full px-1 text-[10.5px] font-semibold text-white"
                  style={{ background: "var(--status-danger)" }}
                >
                  {floatingChatUnreadCount > 99 ? "99+" : floatingChatUnreadCount}
                </span>
              ) : null}
            </button>
          )}
        </>
      ) : null}

      {/* Pure Tabless Standalone Right Sidebar (ONLY for expanded File Preview OR expanded Single Screen) */}
      {!isBrowserFullscreenActive ? (
        <div
          aria-hidden={!standaloneSidebarOpen}
          className={cn(
            "relative h-full shrink-0 overflow-hidden",
            !isResizingSidebar &&
              "transition-[width,opacity] duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)]",
            !standaloneSidebarOpen && "pointer-events-none",
          )}
          style={{
            width: standaloneSidebarOpen ? sidebarWidth : 0,
            opacity: standaloneSidebarOpen ? 1 : 0,
          }}
        >
          {standaloneSidebarOpen ? (
            <SplitPane
              side="right"
              width={sidebarWidth}
              minWidth={SIDEBAR_MIN_W}
              maxWidth={sidebarMaxW}
              onWidthChange={handleSidebarWidthChange}
              onDraggingChange={setIsResizingSidebar}
            >
              <div
                aria-label={standaloneSidebarKind === "screen" ? "共享屏幕侧边栏" : "文件预览侧边栏"}
                className="relative h-full w-full overflow-hidden"
                style={{
                  background: "var(--bg-canvas)",
                  borderLeft: "0.5px solid var(--edge-hairline)",
                }}
              >
                {standaloneSidebarKind === "screen" && activeScreenKind ? (
                  <StandaloneScreenSidebar
                    kind={activeScreenKind}
                    sharedScreen={
              aiBrowserNavUrl
                ? {
                    ...(effectiveSharedScreen ?? { activeKind: "browser" as const, updatedAt: Date.now() }),
                    browserUrl: aiBrowserNavUrl,
                  }
                : effectiveSharedScreen
            }
                    memberBots={memberBots}
                    onUpdateSharedScreen={handleUpdateSharedScreen}
                    onReturnToDock={() => setScreenDisplayMode("dock")}
                    onCloseScreen={() => handleSelectScreenKind(null)}
                  />
                ) : standaloneSidebarKind === "file" && expandedFile ? (
                  <StandaloneFileSidebar
                    item={expandedFile}
                    onItemUpdated={(next) => setExpandedFile(next)}
                    onClose={() => setExpandedFile(null)}
                  />
                ) : null}
              </div>
            </SplitPane>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
