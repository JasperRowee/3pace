import { SplitPane } from "@3pace/ui";
import { useCallback, useState } from "react";
import { ChatStream } from "./messages/ChatStream.tsx";
import type { RoomDetailSection } from "./messages/RoomDetailSidebar.tsx";
import {
  RightDock,
  RightInspectorPanel,
  type InspectorPanelKind,
  type UpperDockTab,
} from "./RightDock.tsx";

export interface FocusLiveSurfaceOpts {
  docId?: string | null;
  reviewId?: string | null;
  botId?: string | null;
}

const RAIL_MIN_W = 300;
const RAIL_MAX_W = 520;
const RAIL_DEFAULT_W = 348;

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

  const [activePanel, setActivePanel] = useState<InspectorPanelKind | null>(null);
  const [detailSection, setDetailSection] = useState<RoomDetailSection>("overview");
  const [focusedDocId, setFocusedDocId] = useState<string | null>(null);
  const [focusedReviewId, setFocusedReviewId] = useState<string | null>(null);
  const [focusedBotId, setFocusedBotId] = useState<string | null>(null);

  const [pendingInsert, setPendingInsert] = useState<{
    id: number;
    text: string;
    mentionName?: string;
  } | null>(null);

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

  const handleTogglePanel = useCallback((kind: InspectorPanelKind) => {
    setActivePanel((prev) => (prev === kind ? null : kind));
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

  const handleOpenRoomPanel = useCallback(
    (sec?: RoomDetailSection) => {
      setDetailSection(sec ?? "overview");
      setActivePanel("details");
      toggleDock(true);
    },
    [toggleDock],
  );

  const handleFocusLiveSurface = useCallback(
    (surface: UpperDockTab, opts?: FocusLiveSurfaceOpts) => {
      setActivePanel(surface);
      if (opts?.docId !== undefined) setFocusedDocId(opts.docId);
      if (opts?.reviewId !== undefined) setFocusedReviewId(opts.reviewId);
      if (opts?.botId !== undefined) setFocusedBotId(opts.botId);
      toggleDock(true);
    },
    [toggleDock],
  );

  const handleOpenThreadInfo = useCallback(
    (tab: RoomDetailSection) => {
      setDetailSection(tab);
      setActivePanel("details");
      toggleDock(true);
    },
    [toggleDock],
  );

  const handleSelectFileFocus = useCallback(
    (next: { docId?: string | null; reviewId?: string | null }) => {
      if (next.docId !== undefined) setFocusedDocId(next.docId);
      if (next.reviewId !== undefined) setFocusedReviewId(next.reviewId);
    },
    [],
  );

  return (
    <div className="relative flex h-full w-full overflow-hidden">
      <ChatStream
        dockOpen={dockOpen}
        roomPanelOpen={activePanel === "details"}
        onToggleDock={() => toggleDock()}
        onOpenRoomPanel={handleOpenRoomPanel}
        onFocusLiveSurface={handleFocusLiveSurface}
        onOpenThreadInfo={handleOpenThreadInfo}
        pendingInsert={pendingInsert}
        onConsumeInsert={consumePendingInsert}
      />

      {activePanel ? (
        <RightInspectorPanel
          activePanel={activePanel}
          onSelectPanel={setActivePanel}
          onClose={() => setActivePanel(null)}
          detailSection={detailSection}
          onDetailSectionChange={setDetailSection}
          focusedDocId={focusedDocId}
          focusedReviewId={focusedReviewId}
          onSelectFileFocus={handleSelectFileFocus}
          onMentionBot={handleMentionBot}
          onInsertIntoComposer={handleInsertIntoComposer}
          railWidth={dockOpen ? dockWidth : 0}
        />
      ) : null}

      {dockOpen ? (
        <SplitPane
          side="right"
          width={dockWidth}
          minWidth={RAIL_MIN_W}
          maxWidth={RAIL_MAX_W}
          onWidthChange={handleWidthChange}
        >
          <RightDock
            activePanel={activePanel}
            onTogglePanel={handleTogglePanel}
            onSelectPanel={setActivePanel}
            focusedBotId={focusedBotId}
            onClose={() => toggleDock(false)}
            onInsertIntoComposer={handleInsertIntoComposer}
          />
        </SplitPane>
      ) : null}
    </div>
  );
}
