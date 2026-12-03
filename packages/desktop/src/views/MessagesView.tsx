import { SplitPane, cn } from "@3pace/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChatStream } from "./messages/ChatStream.tsx";
import {
  RoomDetailSidebar,
  type RoomDetailSection,
} from "./messages/RoomDetailSidebar.tsx";
import { StageSidebar, type StageTabKind } from "./messages/StageSidebar.tsx";
import {
  RightDock,
  useRightMenuCounts,
  type UpperDockTab,
  type WorkspaceToolKind,
} from "./RightDock.tsx";

export interface FocusLiveSurfaceOpts {
  docId?: string | null;
  reviewId?: string | null;
  botId?: string | null;
}

export type RightSidebarMode = "none" | "room" | "stage";

const DETAIL_MIN_W = 340;
const DETAIL_MAX_W = 720;
const DETAIL_DEFAULT_W = 420;

function mapSurfaceToStageTab(surface: UpperDockTab | WorkspaceToolKind): StageTabKind {
  switch (surface) {
    case "terminal":
      return "terminal";
    case "web":
    case "browser":
    case "screen":
      return "screen";
    case "miniapp":
      return "miniapp";
    case "file":
    case "files":
      return "files";
  }
}

export function MessagesView() {
  const chatWrapperRef = useRef<HTMLDivElement | null>(null);
  const menuTriggerRef = useRef<HTMLButtonElement | null>(null);

  const menuCounts = useRightMenuCounts();

  const [rightSidebarMode, setRightSidebarMode] = useState<RightSidebarMode>("none");
  const [lastSidebarPanel, setLastSidebarPanel] = useState<"room" | "stage">("room");
  const [hasOpenedRoom, setHasOpenedRoom] = useState(false);
  const [hasOpenedStage, setHasOpenedStage] = useState(false);
  const [isResizingSidebar, setIsResizingSidebar] = useState(false);
  const [detailSection, setDetailSection] = useState<RoomDetailSection>("overview");
  const [openStageTabs, setOpenStageTabs] = useState<StageTabKind[]>([]);
  const [activeStageTab, setActiveStageTab] = useState<StageTabKind>("terminal");

  const [floatingMenuVisible, setFloatingMenuVisible] = useState(true);
  const [menuPopoverOpen, setMenuPopoverOpen] = useState(false);
  const [tasksExpanded, setTasksExpanded] = useState(() => {
    if (typeof window === "undefined") return false;
    return window.localStorage.getItem("3pace-right-menu-tasks-open") === "true";
  });

  const [detailWidth, setDetailWidth] = useState(() => {
    if (typeof window === "undefined") return DETAIL_DEFAULT_W;
    const saved = Number(window.localStorage.getItem("3pace-detail-width"));
    return Number.isFinite(saved) && saved >= DETAIL_MIN_W && saved <= DETAIL_MAX_W
      ? saved
      : DETAIL_DEFAULT_W;
  });

  const [focusedDocId, setFocusedDocId] = useState<string | null>(null);
  const [focusedReviewId, setFocusedReviewId] = useState<string | null>(null);
  const [focusedBotId, setFocusedBotId] = useState<string | null>(null);

  const [pendingInsert, setPendingInsert] = useState<{
    id: number;
    text: string;
    mentionName?: string;
  } | null>(null);

  const sidebarOpen = rightSidebarMode !== "none";
  const activePanel: "room" | "stage" =
    rightSidebarMode === "none" ? lastSidebarPanel : rightSidebarMode;

  useEffect(() => {
    if (rightSidebarMode === "room") {
      setLastSidebarPanel("room");
      setHasOpenedRoom(true);
    } else if (rightSidebarMode === "stage") {
      setLastSidebarPanel("stage");
      setHasOpenedStage(true);
    }
  }, [rightSidebarMode]);

  // Close popover whenever sidebar closes
  useEffect(() => {
    if (!sidebarOpen && menuPopoverOpen) {
      setMenuPopoverOpen(false);
    }
  }, [sidebarOpen, menuPopoverOpen]);

  // Close active right sidebar on Escape (when no modal or popover is handling it)
  useEffect(() => {
    if (!sidebarOpen || menuPopoverOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (document.querySelector(".tp-modal-backdrop")) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      setRightSidebarMode("none");
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [sidebarOpen, menuPopoverOpen]);

  const handleTasksExpandedChange = useCallback((next: boolean) => {
    setTasksExpanded(next);
    try {
      window.localStorage.setItem("3pace-right-menu-tasks-open", String(next));
    } catch {
      // ignore
    }
  }, []);

  const handleToggleSidebar = useCallback(() => {
    setRightSidebarMode((prev) => {
      if (prev === "none") {
        setDetailSection("overview");
        return "room";
      }
      return "none";
    });
    setMenuPopoverOpen(false);
  }, []);

  const handleToggleMenu = useCallback(() => {
    if (sidebarOpen) {
      setMenuPopoverOpen((prev) => !prev);
    } else {
      setFloatingMenuVisible((prev) => !prev);
    }
  }, [sidebarOpen]);

  const handleDetailWidthChange = useCallback((w: number) => {
    const clamped = Math.min(DETAIL_MAX_W, Math.max(DETAIL_MIN_W, w));
    setDetailWidth(clamped);
    try {
      window.localStorage.setItem("3pace-detail-width", String(clamped));
    } catch {
      // ignore
    }
  }, []);

  const handleInsertIntoComposer = useCallback((text: string) => {
    setPendingInsert({ id: Date.now(), text });
  }, []);

  const handleMentionBot = useCallback((botName: string) => {
    const cleanName = botName.trim().replace(/^@+/, "");
    if (!cleanName) return;
    setPendingInsert({ id: Date.now(), text: `@${cleanName} `, mentionName: cleanName });
  }, []);

  const consumePendingInsert = useCallback(() => {
    setPendingInsert(null);
  }, []);

  const handleOpenRoomPanel = useCallback((sec?: RoomDetailSection) => {
    setDetailSection(sec ?? "overview");
    setRightSidebarMode("room");
    setMenuPopoverOpen(false);
  }, []);

  const handleOpenThreadInfo = useCallback((tab: RoomDetailSection) => {
    setDetailSection(tab);
    setRightSidebarMode("room");
    setMenuPopoverOpen(false);
  }, []);

  const openStageTab = useCallback((tab: StageTabKind, opts?: FocusLiveSurfaceOpts) => {
    setOpenStageTabs((prev) => (prev.includes(tab) ? prev : [...prev, tab]));
    setActiveStageTab(tab);
    if (opts?.docId !== undefined) setFocusedDocId(opts.docId);
    if (opts?.reviewId !== undefined) setFocusedReviewId(opts.reviewId);
    if (opts?.botId !== undefined) setFocusedBotId(opts.botId);
    setRightSidebarMode("stage");
    setMenuPopoverOpen(false);
  }, []);

  const closeStageTab = useCallback((tab: StageTabKind) => {
    setOpenStageTabs((prev) => {
      const idx = prev.indexOf(tab);
      const next = prev.filter((t) => t !== tab);
      if (next.length === 0) {
        setRightSidebarMode("none");
      } else {
        setActiveStageTab((curr) => {
          if (curr !== tab) return curr;
          const fallbackIdx = Math.max(0, Math.min(idx - 1, next.length - 1));
          return next[fallbackIdx]!;
        });
      }
      return next;
    });
  }, []);

  const handleFocusLiveSurface = useCallback(
    (surface: UpperDockTab | WorkspaceToolKind, opts?: FocusLiveSurfaceOpts) => {
      openStageTab(mapSurfaceToStageTab(surface), opts);
    },
    [openStageTab],
  );

  const handleSelectFileFocus = useCallback(
    (next: { docId?: string | null; reviewId?: string | null }) => {
      if (next.docId !== undefined) setFocusedDocId(next.docId);
      if (next.reviewId !== undefined) setFocusedReviewId(next.reviewId);
    },
    [],
  );

  const handlePreviewDocInWorkspace = useCallback(
    (docId: string) => {
      openStageTab("files", { docId, reviewId: null });
    },
    [openStageTab],
  );

  const hasActiveBadge =
    menuCounts.pendingApprovalCount > 0 || menuCounts.runningTaskCount > 0;

  const floatingRightInset = !sidebarOpen && floatingMenuVisible ? 316 : 0;

  return (
    <div className="relative flex h-full w-full overflow-hidden">
      <div
        ref={chatWrapperRef}
        className="relative flex h-full min-w-0 flex-1 flex-col overflow-hidden"
      >
        <ChatStream
          dockOpen={sidebarOpen}
          roomPanelOpen={rightSidebarMode === "room"}
          onToggleDock={handleToggleSidebar}
          menuOpen={sidebarOpen ? menuPopoverOpen : false}
          menuMuted={!sidebarOpen && !floatingMenuVisible}
          onToggleMenu={handleToggleMenu}
          menuTriggerRef={menuTriggerRef}
          menuPendingCount={menuCounts.pendingApprovalCount}
          menuHasActive={hasActiveBadge}
          rightFloatingInset={floatingRightInset}
          onOpenRoomPanel={handleOpenRoomPanel}
          onFocusLiveSurface={handleFocusLiveSurface}
          onOpenThreadInfo={handleOpenThreadInfo}
          pendingInsert={pendingInsert}
          onConsumeInsert={consumePendingInsert}
        />

        {/* Always-Present Right Menu (Mode 1: Frameless Floating Margin Menu · Mode 2: Popover) */}
        <RightDock
          sidebarOpen={sidebarOpen}
          floatingVisible={floatingMenuVisible}
          popoverOpen={menuPopoverOpen}
          onPopoverOpenChange={setMenuPopoverOpen}
          popoverAnchorRef={menuTriggerRef}
          tasksExpanded={tasksExpanded}
          onTasksExpandedChange={handleTasksExpandedChange}
          activeStageTab={rightSidebarMode === "stage" ? activeStageTab : null}
          onSelectStageTab={(tab) => openStageTab(tab)}
          focusedBotId={focusedBotId}
        />
      </div>

      {/* Smoothly-Animated Right Sidebar: keeps Room & Stage mounted once opened to eliminate flicker */}
      <div
        aria-hidden={!sidebarOpen}
        className={cn(
          "relative h-full shrink-0 overflow-hidden",
          !isResizingSidebar &&
            "transition-[width,opacity] duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)]",
          !sidebarOpen && "pointer-events-none",
        )}
        style={{
          width: sidebarOpen ? detailWidth : 0,
          opacity: sidebarOpen ? 1 : 0,
        }}
      >
        {hasOpenedRoom || hasOpenedStage || sidebarOpen ? (
          <SplitPane
            side="right"
            width={detailWidth}
            minWidth={DETAIL_MIN_W}
            maxWidth={DETAIL_MAX_W}
            onWidthChange={handleDetailWidthChange}
            onDraggingChange={setIsResizingSidebar}
          >
            <div
              aria-label={activePanel === "room" ? "群聊侧边栏" : "展示侧边栏"}
              className="relative h-full w-full overflow-hidden"
              style={{
                background: "var(--bg-canvas)",
                borderLeft: "0.5px solid var(--edge-hairline)",
              }}
            >
              {hasOpenedRoom || rightSidebarMode === "room" ? (
                <div
                  aria-hidden={activePanel !== "room"}
                  className={cn(
                    "absolute inset-0 h-full w-full transition-[opacity,visibility] duration-[180ms] ease-out",
                    activePanel === "room"
                      ? "visible z-10 opacity-100 pointer-events-auto"
                      : "invisible z-0 opacity-0 pointer-events-none",
                  )}
                >
                  <RoomDetailSidebar
                    section={detailSection}
                    onSectionChange={setDetailSection}
                    onClose={() => setRightSidebarMode("none")}
                    onPreviewDocInWorkspace={handlePreviewDocInWorkspace}
                    onMentionBot={handleMentionBot}
                    onInsertIntoComposer={handleInsertIntoComposer}
                  />
                </div>
              ) : null}

              {hasOpenedStage || rightSidebarMode === "stage" ? (
                <div
                  aria-hidden={activePanel !== "stage"}
                  className={cn(
                    "absolute inset-0 h-full w-full transition-[opacity,visibility] duration-[180ms] ease-out",
                    activePanel === "stage"
                      ? "visible z-10 opacity-100 pointer-events-auto"
                      : "invisible z-0 opacity-0 pointer-events-none",
                  )}
                >
                  <StageSidebar
                    openTabs={openStageTabs}
                    activeTab={activeStageTab}
                    onSelectTab={setActiveStageTab}
                    onAddTab={(tab) => openStageTab(tab)}
                    onCloseTab={closeStageTab}
                    onClose={() => setRightSidebarMode("none")}
                    focusedDocId={focusedDocId}
                    focusedReviewId={focusedReviewId}
                    focusedBotId={focusedBotId}
                    onSelectBotFocus={setFocusedBotId}
                    onSelectFileFocus={handleSelectFileFocus}
                  />
                </div>
              ) : null}
            </div>
          </SplitPane>
        ) : null}
      </div>
    </div>
  );
}
