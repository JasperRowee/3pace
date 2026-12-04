import { SplitPane, cn } from "@3pace/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChatStream } from "./messages/ChatStream.tsx";
import {
  UnifiedRightSidebar,
  type FilesSubTab,
  type OsSubTab,
  type RightPanelTab,
} from "./messages/DockTaskAndLive.tsx";
import type { ThreadInfoTab } from "./messages/ThreadInfoModal.tsx";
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
  osSubTab?: OsSubTab;
  filesSubTab?: FilesSubTab;
}

export type RightSidebarMode = "none" | "stage";

const DETAIL_MIN_W = 360;
const DETAIL_MAX_W = 740;
const DETAIL_DEFAULT_W = 440;

function mapSurfaceToRightTab(surface: UpperDockTab | WorkspaceToolKind): {
  tab: RightPanelTab;
  osSubTab?: OsSubTab;
  filesSubTab?: FilesSubTab;
} {
  switch (surface) {
    case "terminal":
      return { tab: "os", osSubTab: "terminal" };
    case "web":
    case "browser":
    case "screen":
      return { tab: "os", osSubTab: "background_mac" };
    case "miniapp":
      return { tab: "os", osSubTab: "miniapp" };
    case "file":
    case "files":
      return { tab: "files", filesSubTab: "files" };
  }
}

function mapLegacyRoomSection(sec?: ThreadInfoTab): {
  tab: RightPanelTab;
  filesSubTab?: FilesSubTab;
} {
  switch (sec) {
    case "members":
      return { tab: "members" };
    case "skills":
    case "settings":
      return { tab: "settings" };
    case "overview":
    default:
      return { tab: "files", filesSubTab: "knowledge" };
  }
}

export function MessagesView() {
  const chatWrapperRef = useRef<HTMLDivElement | null>(null);
  const menuTriggerRef = useRef<HTMLButtonElement | null>(null);

  const menuCounts = useRightMenuCounts();

  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [hasOpenedSidebar, setHasOpenedSidebar] = useState(false);
  const [isResizingSidebar, setIsResizingSidebar] = useState(false);
  const [openTabs, setOpenTabs] = useState<RightPanelTab[]>([]);
  const [activeTab, setActiveTab] = useState<RightPanelTab>("os");
  const [osSubTab, setOsSubTab] = useState<OsSubTab>("background_mac");
  const [filesSubTab, setFilesSubTab] = useState<FilesSubTab>("knowledge");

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

  useEffect(() => {
    if (sidebarOpen) {
      setHasOpenedSidebar(true);
    }
  }, [sidebarOpen]);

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
      setSidebarOpen(false);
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

  const openRightTab = useCallback((tab: RightPanelTab, opts?: FocusLiveSurfaceOpts) => {
    setOpenTabs((prev) => (prev.includes(tab) ? prev : [...prev, tab]));
    setActiveTab(tab);
    if (opts?.osSubTab) setOsSubTab(opts.osSubTab);
    if (opts?.filesSubTab) setFilesSubTab(opts.filesSubTab);
    if (opts?.docId !== undefined) setFocusedDocId(opts.docId);
    if (opts?.reviewId !== undefined) setFocusedReviewId(opts.reviewId);
    if (opts?.botId !== undefined) setFocusedBotId(opts.botId);
    setSidebarOpen(true);
    setMenuPopoverOpen(false);
  }, []);

  const closeRightTab = useCallback((tab: RightPanelTab) => {
    setOpenTabs((prev) => {
      const idx = prev.indexOf(tab);
      const next = prev.filter((t) => t !== tab);
      if (next.length === 0) {
        setSidebarOpen(false);
      } else {
        setActiveTab((curr) => {
          if (curr !== tab) return curr;
          const fallbackIdx = Math.max(0, Math.min(idx - 1, next.length - 1));
          return next[fallbackIdx]!;
        });
      }
      return next;
    });
  }, []);

  const handleToggleSidebar = useCallback(() => {
    setSidebarOpen((prev) => {
      if (!prev) {
        setOpenTabs((curr) => (curr.length > 0 ? curr : ["os"]));
        return true;
      }
      return false;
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

  const handleMentionBot = useCallback((botName: string) => {
    const cleanName = botName.trim().replace(/^@+/, "");
    if (!cleanName) return;
    setPendingInsert({ id: Date.now(), text: `@${cleanName} `, mentionName: cleanName });
  }, []);

  const consumePendingInsert = useCallback(() => {
    setPendingInsert(null);
  }, []);

  const handleOpenRoomPanel = useCallback(
    (sec?: ThreadInfoTab) => {
      const mapped = mapLegacyRoomSection(sec);
      openRightTab(mapped.tab, { filesSubTab: mapped.filesSubTab });
    },
    [openRightTab],
  );

  const handleOpenThreadInfo = useCallback(
    (tab: ThreadInfoTab) => {
      const mapped = mapLegacyRoomSection(tab);
      openRightTab(mapped.tab, { filesSubTab: mapped.filesSubTab });
    },
    [openRightTab],
  );

  const handleFocusLiveSurface = useCallback(
    (surface: UpperDockTab | WorkspaceToolKind, opts?: FocusLiveSurfaceOpts) => {
      const mapped = mapSurfaceToRightTab(surface);
      openRightTab(mapped.tab, {
        ...opts,
        osSubTab: opts?.osSubTab ?? mapped.osSubTab,
        filesSubTab: opts?.filesSubTab ?? mapped.filesSubTab,
      });
    },
    [openRightTab],
  );

  const handleSelectFileFocus = useCallback(
    (next: { docId?: string | null; reviewId?: string | null }) => {
      if (next.docId !== undefined) setFocusedDocId(next.docId);
      if (next.reviewId !== undefined) setFocusedReviewId(next.reviewId);
    },
    [],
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
          roomPanelOpen={false}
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

        {/* Always-Present Right Dock (Group Avatar+Name + 操作系统/文件/成员/设置 + 任务) */}
        <RightDock
          sidebarOpen={sidebarOpen}
          floatingVisible={floatingMenuVisible}
          popoverOpen={menuPopoverOpen}
          onPopoverOpenChange={setMenuPopoverOpen}
          popoverAnchorRef={menuTriggerRef}
          tasksExpanded={tasksExpanded}
          onTasksExpandedChange={handleTasksExpandedChange}
          activeStageTab={sidebarOpen ? activeTab : null}
          onSelectStageTab={(tab) => openRightTab(tab)}
          focusedBotId={focusedBotId}
        />
      </div>

      {/* Unified Tabbed Right Panel (replaces legacy RoomDetailSidebar drawer) */}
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
        {hasOpenedSidebar || sidebarOpen ? (
          <SplitPane
            side="right"
            width={detailWidth}
            minWidth={DETAIL_MIN_W}
            maxWidth={DETAIL_MAX_W}
            onWidthChange={handleDetailWidthChange}
            onDraggingChange={setIsResizingSidebar}
          >
            <div
              aria-label="右侧工作区面板"
              className="relative h-full w-full overflow-hidden"
              style={{
                background: "var(--bg-canvas)",
                borderLeft: "0.5px solid var(--edge-hairline)",
              }}
            >
              <UnifiedRightSidebar
                openTabs={openTabs}
                activeTab={activeTab}
                osSubTab={osSubTab}
                filesSubTab={filesSubTab}
                onSelectTab={setActiveTab}
                onAddTab={(tab) => openRightTab(tab)}
                onCloseTab={closeRightTab}
                onOsSubTabChange={setOsSubTab}
                onFilesSubTabChange={setFilesSubTab}
                onClose={() => setSidebarOpen(false)}
                focusedDocId={focusedDocId}
                focusedReviewId={focusedReviewId}
                focusedBotId={focusedBotId}
                onSelectBotFocus={setFocusedBotId}
                onSelectFileFocus={handleSelectFileFocus}
                onMentionBot={handleMentionBot}
              />
            </div>
          </SplitPane>
        ) : null}
      </div>
    </div>
  );
}
