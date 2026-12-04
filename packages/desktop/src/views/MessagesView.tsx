import type { Bot, GroupSharedScreenState, SharedScreenKind } from "@3pace/shared";
import { SplitPane, cn } from "@3pace/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { desktopApi } from "../lib/api.ts";
import { useAppState } from "../state/AppStateContext.tsx";
import { ChatStream } from "./messages/ChatStream.tsx";
import type { FilesSubTab, OsSubTab } from "./messages/DockTaskAndLive.tsx";
import {
  RightFloatingDock,
  StandaloneFileSidebar,
  type DockSection,
  type InlineFileItem,
} from "./messages/RightFloatingDock.tsx";
import {
  FloatingScreenWindow,
  FullscreenScreenOverlay,
  StandaloneScreenSidebar,
  type ScreenDisplayMode,
} from "./messages/SharedScreenSurface.tsx";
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
const SIDEBAR_MAX_W = 820;
const SIDEBAR_DEFAULT_W = 480;

export function MessagesView() {
  const { snapshot, activeThreadId, refreshSnapshot } = useAppState();
  const chatWrapperRef = useRef<HTMLDivElement | null>(null);
  const menuTriggerRef = useRef<HTMLButtonElement | null>(null);

  const menuCounts = useRightMenuCounts();

  const [activeDockSection, setActiveDockSection] = useState<DockSection>("tasks");
  const [floatingDockVisible, setFloatingDockVisible] = useState(true);
  const [screenDisplayMode, setScreenDisplayMode] = useState<ScreenDisplayMode>("dock");
  const [expandedFile, setExpandedFile] = useState<InlineFileItem | null>(null);
  const [isResizingSidebar, setIsResizingSidebar] = useState(false);

  const [optimisticScreenByThread, setOptimisticScreenByThread] = useState<
    Record<string, GroupSharedScreenState | null>
  >({});

  const [sidebarWidth, setSidebarWidth] = useState(() => {
    if (typeof window === "undefined") return SIDEBAR_DEFAULT_W;
    const saved = Number(window.localStorage.getItem("3pace-detail-width"));
    return Number.isFinite(saved) && saved >= SIDEBAR_MIN_W && saved <= SIDEBAR_MAX_W
      ? saved
      : SIDEBAR_DEFAULT_W;
  });

  const [focusedDocId, setFocusedDocId] = useState<string | null>(null);
  const [focusedBotId, setFocusedBotId] = useState<string | null>(null);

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

  // Reset standalone expanded overlays when switching threads
  useEffect(() => {
    setExpandedFile(null);
    setScreenDisplayMode("dock");
  }, [activeThreadKey]);

  // If shared screen is closed externally, return display mode to dock
  useEffect(() => {
    if (!activeScreenKind && screenDisplayMode !== "dock") {
      setScreenDisplayMode("dock");
    }
  }, [activeScreenKind, screenDisplayMode]);

  const standaloneSidebarKind: "screen" | "file" | null =
    activeScreenKind && screenDisplayMode === "sidebar"
      ? "screen"
      : expandedFile
        ? "file"
        : null;

  const standaloneSidebarOpen = standaloneSidebarKind !== null;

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

  const handleToggleDock = useCallback(() => {
    if (standaloneSidebarOpen) {
      setExpandedFile(null);
      setScreenDisplayMode("dock");
    } else {
      setFloatingDockVisible((prev) => !prev);
    }
  }, [standaloneSidebarOpen]);

  const handleSendToTerminal = useCallback((command: string) => {
    const trimmed = command.trim();
    if (!trimmed) return;
    setExpandedFile(null);
    setScreenDisplayMode("dock");
    setFloatingDockVisible(true);
    setActiveDockSection("terminal");
    setPendingTerminalCommand({ id: Date.now(), command: trimmed });
  }, []);

  const consumePendingTerminalCommand = useCallback(() => {
    setPendingTerminalCommand(null);
  }, []);

  const handleSidebarWidthChange = useCallback((w: number) => {
    const clamped = Math.min(SIDEBAR_MAX_W, Math.max(SIDEBAR_MIN_W, w));
    setSidebarWidth(clamped);
    try {
      window.localStorage.setItem("3pace-detail-width", String(clamped));
    } catch {
      // ignore
    }
  }, []);

  const handleMentionBot = useCallback((botName: string) => {
    const cleanName = botName.trim().replace(/^@+/, "");
    if (!cleanName) return;
    setPendingInsert({ id: Date.now(), text: `@${cleanName} `, mentionName: cleanName });
  }, []);

  const consumePendingInsert = useCallback(() => {
    setPendingInsert(null);
  }, []);

  const handleOpenRoomPanel = useCallback((sec?: ThreadInfoTab) => {
    setFloatingDockVisible(true);
    if (sec === "members") {
      setActiveDockSection("members");
    } else if (sec === "skills" || sec === "settings") {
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
      if (opts?.docId !== undefined) setFocusedDocId(opts.docId);
      if (opts?.botId !== undefined) setFocusedBotId(opts.botId);

      if (surface === "terminal") {
        setActiveDockSection("terminal");
      } else if (surface === "file" || surface === "files") {
        setActiveDockSection("files");
      } else {
        setActiveDockSection("screen");
        if (surface === "browser" || surface === "web") {
          handleSelectScreenKind("browser");
        } else if (surface === "miniapp") {
          handleSelectScreenKind("miniapp");
        }
      }
    },
    [handleSelectScreenKind],
  );

  const hasActiveBadge =
    menuCounts.pendingApprovalCount > 0 || menuCounts.runningTaskCount > 0;

  const showFloatingDock = !standaloneSidebarOpen && floatingDockVisible;
  const floatingRightInset = showFloatingDock ? 316 : 0;

  return (
    <div className="relative flex h-full w-full overflow-hidden">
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
          onFocusLiveSurface={handleFocusLiveSurface}
          onSendToTerminal={handleSendToTerminal}
          onOpenThreadInfo={handleOpenThreadInfo}
          pendingInsert={pendingInsert}
          onConsumeInsert={consumePendingInsert}
        />

        {/* Redesigned Right Floating Dock: Top 3×2 Grid + Bottom Unified Inline Card */}
        <RightFloatingDock
          visible={showFloatingDock}
          activeSection={activeDockSection}
          onSelectSection={setActiveDockSection}
          sharedScreen={effectiveSharedScreen}
          screenDisplayMode={screenDisplayMode}
          onSelectScreenKind={handleSelectScreenKind}
          onUpdateSharedScreen={handleUpdateSharedScreen}
          onChangeScreenDisplayMode={handleChangeScreenDisplayMode}
          onExpandFileSidebar={handleExpandFileSidebar}
          onMentionBot={handleMentionBot}
          focusedBotId={focusedBotId}
          focusedDocId={focusedDocId}
          pendingTerminalCommand={pendingTerminalCommand}
          onConsumePendingTerminalCommand={consumePendingTerminalCommand}
        />
      </div>

      {/* Pure Tabless Standalone Right Sidebar (ONLY for expanded File Preview OR expanded Single Screen) */}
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
            maxWidth={SIDEBAR_MAX_W}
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
                  sharedScreen={effectiveSharedScreen}
                  memberBots={memberBots}
                  onUpdateSharedScreen={handleUpdateSharedScreen}
                  onReturnToDock={() => setScreenDisplayMode("dock")}
                  onCloseScreen={() => handleSelectScreenKind(null)}
                />
              ) : standaloneSidebarKind === "file" && expandedFile ? (
                <StandaloneFileSidebar
                  item={expandedFile}
                  onClose={() => setExpandedFile(null)}
                />
              ) : null}
            </div>
          </SplitPane>
        ) : null}
      </div>

      {/* Draggable Floating Screen Window (when screenDisplayMode === "floating") */}
      {activeScreenKind && screenDisplayMode === "floating" ? (
        <FloatingScreenWindow
          kind={activeScreenKind}
          sharedScreen={effectiveSharedScreen}
          memberBots={memberBots}
          onUpdateSharedScreen={handleUpdateSharedScreen}
          onSwitchMode={handleChangeScreenDisplayMode}
          onCloseScreen={() => handleSelectScreenKind(null)}
        />
      ) : null}

      {/* Pure Fullscreen Screen Overlay (when screenDisplayMode === "fullscreen") */}
      {activeScreenKind && screenDisplayMode === "fullscreen" ? (
        <FullscreenScreenOverlay
          kind={activeScreenKind}
          sharedScreen={effectiveSharedScreen}
          memberBots={memberBots}
          onUpdateSharedScreen={handleUpdateSharedScreen}
          onExitFullscreen={() => setScreenDisplayMode("dock")}
        />
      ) : null}
    </div>
  );
}
