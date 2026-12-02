import { SplitPane } from "@3pace/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChatStream } from "./messages/ChatStream.tsx";
import {
  RoomDetailSidebar,
  type RoomDetailSection,
} from "./messages/RoomDetailSidebar.tsx";
import {
  FloatingTaskDock,
  type UpperDockTab,
  type WorkspaceToolKind,
} from "./RightDock.tsx";

export interface FocusLiveSurfaceOpts {
  docId?: string | null;
  reviewId?: string | null;
  botId?: string | null;
}

const DETAIL_MIN_W = 340;
const DETAIL_MAX_W = 720;
const DETAIL_DEFAULT_W = 420;

function mapSurfaceToTool(surface: UpperDockTab | WorkspaceToolKind): WorkspaceToolKind {
  switch (surface) {
    case "terminal":
      return "terminal";
    case "web":
    case "browser":
      return "browser";
    case "miniapp":
      return "miniapp";
    case "file":
    case "screen":
      return "screen";
  }
}

export function MessagesView() {
  const chatWrapperRef = useRef<HTMLDivElement | null>(null);

  const [dockOpen, setDockOpen] = useState(() => {
    if (typeof window === "undefined") return false;
    return window.localStorage.getItem("3pace-floating-task-open") === "true";
  });

  const [detailWidth, setDetailWidth] = useState(() => {
    if (typeof window === "undefined") return DETAIL_DEFAULT_W;
    const saved = Number(window.localStorage.getItem("3pace-detail-width"));
    return Number.isFinite(saved) && saved >= DETAIL_MIN_W && saved <= DETAIL_MAX_W
      ? saved
      : DETAIL_DEFAULT_W;
  });

  const [activeLiveTool, setActiveLiveTool] = useState<WorkspaceToolKind>("terminal");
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

  // Close Room Detail sidebar on Escape
  useEffect(() => {
    if (!roomDetailOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (document.querySelector(".tp-modal-backdrop")) return;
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
        window.localStorage.setItem("3pace-floating-task-open", String(val));
      } catch {
        // ignore
      }
      return val;
    });
  }, []);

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
    setRoomDetailOpen(true);
  }, []);

  const handleFocusLiveSurface = useCallback(
    (surface: UpperDockTab | WorkspaceToolKind, opts?: FocusLiveSurfaceOpts) => {
      setActiveLiveTool(mapSurfaceToTool(surface));
      if (opts?.docId !== undefined) setFocusedDocId(opts.docId);
      if (opts?.reviewId !== undefined) setFocusedReviewId(opts.reviewId);
      if (opts?.botId !== undefined) setFocusedBotId(opts.botId);
      setDetailSection("live");
      setRoomDetailOpen(true);
    },
    [],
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

  const handlePreviewDocInWorkspace = useCallback((docId: string) => {
    setFocusedDocId(docId);
    setFocusedReviewId(null);
    setActiveLiveTool("screen");
    setDetailSection("live");
    setRoomDetailOpen(true);
  }, []);

  return (
    <div className="relative flex h-full w-full overflow-hidden">
      <div
        ref={chatWrapperRef}
        className="relative flex h-full min-w-0 flex-1 flex-col overflow-hidden"
      >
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

        <FloatingTaskDock
          open={dockOpen}
          onOpenChange={toggleDock}
          focusedBotId={focusedBotId}
          onInsertIntoComposer={handleInsertIntoComposer}
          containerRef={chatWrapperRef}
        />
      </div>

      {roomDetailOpen ? (
        <SplitPane
          side="right"
          width={detailWidth}
          minWidth={DETAIL_MIN_W}
          maxWidth={DETAIL_MAX_W}
          onWidthChange={handleDetailWidthChange}
        >
          <div
            aria-label="侧边栏"
            className="h-full w-full bg-white"
            style={{ borderLeft: "0.5px solid #EAEAEA" }}
          >
            <RoomDetailSidebar
              section={detailSection}
              onSectionChange={setDetailSection}
              onClose={() => setRoomDetailOpen(false)}
              onPreviewDocInWorkspace={handlePreviewDocInWorkspace}
              onMentionBot={handleMentionBot}
              onInsertIntoComposer={handleInsertIntoComposer}
              activeLiveTool={activeLiveTool}
              onChangeLiveTool={setActiveLiveTool}
              focusedDocId={focusedDocId}
              focusedReviewId={focusedReviewId}
              onSelectFileFocus={handleSelectFileFocus}
            />
          </div>
        </SplitPane>
      ) : null}
    </div>
  );
}
