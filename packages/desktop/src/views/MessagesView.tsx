import { SplitPane } from "@3pace/ui";
import { useCallback, useEffect, useState } from "react";
import { ChatStream } from "./messages/ChatStream.tsx";
import {
  RoomDetailSidebar,
  type RoomDetailSection,
} from "./messages/RoomDetailSidebar.tsx";
import {
  RightDock,
  type UpperDockTab,
  type WorkspaceToolKind,
} from "./RightDock.tsx";

export interface FocusLiveSurfaceOpts {
  docId?: string | null;
  reviewId?: string | null;
  botId?: string | null;
}

const RAIL_MIN_W = 300;
const RAIL_MAX_W = 520;
const RAIL_DEFAULT_W = 348;

function mapSurfaceToTool(surface: UpperDockTab): WorkspaceToolKind {
  switch (surface) {
    case "terminal":
      return "terminal";
    case "web":
      return "browser";
    case "file":
      return "screen";
  }
}

export function MessagesView() {
  const [dockOpen, setDockOpen] = useState(() => {
    if (typeof window === "undefined") return true;
    return window.localStorage.getItem("3pace-dock-open") !== "false";
  });

  const [dockWidth, setDockWidth] = useState(() => {
    if (typeof window === "undefined") return RAIL_DEFAULT_W;
    const saved = Number(window.localStorage.getItem("3pace-dock-width"));
    return Number.isFinite(saved) && saved >= RAIL_MIN_W && saved <= RAIL_MAX_W
      ? saved
      : RAIL_DEFAULT_W;
  });

  const [activeTool, setActiveTool] = useState<WorkspaceToolKind | null>(null);
  const [roomDetailOpen, setRoomDetailOpen] = useState(false);
  const [detailSection, setDetailSection] = useState<RoomDetailSection>("overview");
  const [focusedDocId, setFocusedDocId] = useState<string | null>(null);
  const [focusedReviewId, setFocusedReviewId] = useState<string | null>(null);
  const [focusedBotId, setFocusedBotId] = useState<string | null>(null);

  const [pendingInsert, setPendingInsert] = useState<{
    id: number;
    text: string;
    mentionName?: string;
  } | null>(null);

  // Close overlay Room Detail drawer on Escape
  useEffect(() => {
    if (!roomDetailOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      setRoomDetailOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [roomDetailOpen]);

  const toggleDock = useCallback((next?: boolean) => {
    setDockOpen((prev) => {
      const val = typeof next === "boolean" ? next : !prev;
      try {
        window.localStorage.setItem("3pace-dock-open", String(val));
      } catch {
        // ignore
      }
      return val;
    });
  }, []);

  const handleWidthChange = useCallback((w: number) => {
    const clamped = Math.min(RAIL_MAX_W, Math.max(RAIL_MIN_W, w));
    setDockWidth(clamped);
    try {
      window.localStorage.setItem("3pace-dock-width", String(clamped));
    } catch {
      // ignore
    }
  }, []);

  const handleToggleTool = useCallback((tool: WorkspaceToolKind) => {
    setActiveTool((prev) => (prev === tool ? null : tool));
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
    setRoomDetailOpen(true);
  }, []);

  const handleFocusLiveSurface = useCallback(
    (surface: UpperDockTab, opts?: FocusLiveSurfaceOpts) => {
      setActiveTool(mapSurfaceToTool(surface));
      if (opts?.docId !== undefined) setFocusedDocId(opts.docId);
      if (opts?.reviewId !== undefined) setFocusedReviewId(opts.reviewId);
      if (opts?.botId !== undefined) setFocusedBotId(opts.botId);
      toggleDock(true);
    },
    [toggleDock],
  );

  const handleOpenThreadInfo = useCallback((tab: RoomDetailSection) => {
    setDetailSection(tab);
    setRoomDetailOpen(true);
  }, []);

  const handleSelectFileFocus = useCallback(
    (next: { docId?: string | null; reviewId?: string | null }) => {
      if (next.docId !== undefined) setFocusedDocId(next.docId);
      if (next.reviewId !== undefined) setFocusedReviewId(next.reviewId);
    },
    [],
  );

  const handlePreviewDocInWorkspace = useCallback(
    (docId: string) => {
      setFocusedDocId(docId);
      setFocusedReviewId(null);
      setActiveTool("screen");
      setRoomDetailOpen(false);
      toggleDock(true);
    },
    [toggleDock],
  );

  return (
    <div className="relative flex h-full w-full overflow-hidden">
      <ChatStream
        dockOpen={dockOpen}
        roomPanelOpen={roomDetailOpen}
        onToggleDock={() => toggleDock()}
        onOpenRoomPanel={handleOpenRoomPanel}
        onFocusLiveSurface={handleFocusLiveSurface}
        onOpenThreadInfo={handleOpenThreadInfo}
        pendingInsert={pendingInsert}
        onConsumeInsert={consumePendingInsert}
      />

      {dockOpen ? (
        <SplitPane
          side="right"
          width={dockWidth}
          minWidth={RAIL_MIN_W}
          maxWidth={RAIL_MAX_W}
          onWidthChange={handleWidthChange}
        >
          <RightDock
            activeTool={activeTool}
            onToggleTool={handleToggleTool}
            onSelectTool={setActiveTool}
            focusedDocId={focusedDocId}
            focusedReviewId={focusedReviewId}
            onSelectFileFocus={handleSelectFileFocus}
            focusedBotId={focusedBotId}
            onClose={() => toggleDock(false)}
            onInsertIntoComposer={handleInsertIntoComposer}
          />
        </SplitPane>
      ) : null}

      {/* Independent Overlay「群详情」Drawer covering the right dock */}
      {roomDetailOpen ? (
        <>
          <div
            aria-hidden="true"
            onClick={() => setRoomDetailOpen(false)}
            className="absolute inset-0 z-[29] bg-black/[0.04]"
          />
          <aside
            aria-label="群详情"
            className="border-l border-[#EAEAEA] bg-white shadow-[-8px_0_24px_rgba(0,0,0,0.08)]"
            style={{
              position: "absolute",
              top: 0,
              right: 0,
              bottom: 0,
              zIndex: 30,
              width: 392,
              maxWidth: "92vw",
            }}
          >
            <RoomDetailSidebar
              section={detailSection}
              onSectionChange={setDetailSection}
              onClose={() => setRoomDetailOpen(false)}
              onPreviewDocInWorkspace={handlePreviewDocInWorkspace}
              onMentionBot={handleMentionBot}
              onInsertIntoComposer={handleInsertIntoComposer}
            />
          </aside>
        </>
      ) : null}
    </div>
  );
}
