import { ChevronUp, GripHorizontal, ListChecks } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import { useAppState } from "../state/AppStateContext.tsx";
import { DockApprovalsTab, DockTasksTab } from "./messages/DockTaskAndLive.tsx";

export type UpperDockTab = "file" | "terminal" | "web";
export type WorkspaceToolKind = "terminal" | "browser" | "miniapp" | "screen";
export type LowerDockTab = "tasks" | "approvals";

const ANCHOR_TOP = 58;
const ANCHOR_RIGHT = 16;
const EDGE_PAD = 12;

export interface FloatingTaskDockProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  focusedBotId?: string | null;
  onInsertIntoComposer?: (text: string) => void;
  containerRef?: RefObject<HTMLElement | null>;
}

export type RightDockProps = FloatingTaskDockProps;

export function FloatingTaskDock({
  open,
  onOpenChange,
  focusedBotId,
  onInsertIntoComposer,
  containerRef,
}: FloatingTaskDockProps) {
  const { snapshot, activeThreadId } = useAppState();
  const [lowerTab, setLowerTab] = useState<LowerDockTab>("tasks");
  const [offset, setOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);

  const cardRef = useRef<HTMLDivElement | null>(null);
  const offsetRef = useRef(offset);
  offsetRef.current = offset;
  const dragCleanupRef = useRef<(() => void) | null>(null);

  const thread = snapshot.threads.find((t) => t.id === activeThreadId) ?? snapshot.threads[0];

  const { runningTaskCount, totalTaskCount } = useMemo(() => {
    const threadScoped = thread
      ? snapshot.taskLines.filter((t) => t.threadId === thread.id)
      : [];
    const pool = threadScoped.length > 0 ? threadScoped : snapshot.taskLines;
    const running = pool.filter(
      (t) => t.status === "running" || t.status === "waiting_user",
    ).length;
    return {
      runningTaskCount: running,
      totalTaskCount: pool.length,
    };
  }, [snapshot.taskLines, thread]);

  const pendingApprovalCount = useMemo(() => {
    const seenCards = new Set<string>();
    let count = 0;
    for (const n of snapshot.needsYou) {
      if (n.actionCardId) seenCards.add(n.actionCardId);
      count++;
    }
    if (thread) {
      const msgs = snapshot.messagesByThread[thread.id] ?? [];
      for (const m of msgs) {
        if (m.actionCard && m.actionCard.status === "pending" && !seenCards.has(m.actionCard.id)) {
          seenCards.add(m.actionCard.id);
          count++;
        }
      }
    }
    return count;
  }, [snapshot.needsYou, snapshot.messagesByThread, thread]);

  const hasThreadApproval = useMemo(() => {
    if (!thread) return false;
    if (snapshot.needsYou.some((n) => n.threadId === thread.id)) return true;
    const msgs = snapshot.messagesByThread[thread.id] ?? [];
    return msgs.some((m) => m.actionCard?.status === "pending");
  }, [snapshot.needsYou, snapshot.messagesByThread, thread]);

  useEffect(() => {
    if (hasThreadApproval) {
      setLowerTab("approvals");
    }
  }, [hasThreadApproval]);

  const clampOffset = useCallback(
    (rawX: number, rawY: number) => {
      const card = cardRef.current;
      const container =
        containerRef?.current ?? (card?.offsetParent as HTMLElement | null) ?? null;
      if (!card || !container) {
        return { x: rawX, y: rawY };
      }

      const containerW = container.clientWidth;
      const containerH = container.clientHeight;
      const cardW = card.offsetWidth;
      const cardH = card.offsetHeight;

      const baseLeft = containerW - ANCHOR_RIGHT - cardW;
      const baseTop = ANCHOR_TOP;

      const minX = EDGE_PAD - baseLeft;
      const maxX = Math.max(EDGE_PAD, containerW - cardW - EDGE_PAD) - baseLeft;
      const minY = EDGE_PAD - baseTop;
      const maxY = Math.max(EDGE_PAD, containerH - cardH - EDGE_PAD) - baseTop;

      const clampedX = minX <= maxX ? Math.min(maxX, Math.max(minX, rawX)) : 0;
      const clampedY = minY <= maxY ? Math.min(maxY, Math.max(minY, rawY)) : 0;

      return { x: Math.round(clampedX), y: Math.round(clampedY) };
    },
    [containerRef],
  );

  // Re-clamp drag position whenever container or card dimensions change
  useEffect(() => {
    if (!open) {
      dragCleanupRef.current?.();
      return;
    }

    const card = cardRef.current;
    const container =
      containerRef?.current ?? (card?.offsetParent as HTMLElement | null) ?? null;
    if (!card || !container || typeof ResizeObserver === "undefined") return;

    const reclamp = () => {
      const curr = offsetRef.current;
      if (curr.x === 0 && curr.y === 0) return;
      const next = clampOffset(curr.x, curr.y);
      if (next.x !== curr.x || next.y !== curr.y) {
        setOffset(next);
      }
    };

    const observer = new ResizeObserver(reclamp);
    observer.observe(container);
    observer.observe(card);
    return () => observer.disconnect();
  }, [open, containerRef, clampOffset]);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
    };
  }, []);

  const handleHeaderPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, input, textarea, a, [role='button']")) return;

    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const origin = offsetRef.current;

    setDragging(true);
    const prevUserSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = "none";
    document.body.style.cursor = "grabbing";

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      setOffset(clampOffset(origin.x + dx, origin.y + dy));
    };

    const cleanup = () => {
      setDragging(false);
      document.body.style.userSelect = prevUserSelect;
      document.body.style.cursor = prevCursor;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", cleanup);
      window.removeEventListener("pointercancel", cleanup);
      dragCleanupRef.current = null;
    };

    dragCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", cleanup);
    window.addEventListener("pointercancel", cleanup);
  };

  if (!thread) return null;

  if (!open) {
    return (
      <div className="app-no-drag pointer-events-auto absolute top-[58px] right-4 z-20">
        <button
          type="button"
          onClick={() => {
            if (pendingApprovalCount > 0 && hasThreadApproval) {
              setLowerTab("approvals");
            }
            onOpenChange(true);
          }}
          aria-label="展开任务悬浮卡片"
          title="展开任务与拍板列表"
          className="tp-press inline-flex h-9 cursor-pointer items-center gap-2 rounded-full border border-[#EAEAEA] bg-white/95 px-3.5 text-[12.5px] font-medium text-[#111315] shadow-[0_4px_16px_rgba(0,0,0,0.06)] backdrop-blur-md outline-none transition-all hover:border-[#DCDCE0] hover:bg-white focus:outline-none"
        >
          {runningTaskCount > 0 ? (
            <span
              className="h-2 w-2 shrink-0 rounded-full bg-emerald-500 animate-pulse"
              aria-hidden="true"
            />
          ) : (
            <ListChecks size={13.5} strokeWidth={1.85} className="shrink-0 text-[#6B7280]" />
          )}

          <span className="leading-none">任务</span>

          <span
            className="tp-tabular inline-flex h-[18px] items-center rounded-full bg-[#F2F3F5] px-1.5 text-[11px] font-medium leading-none"
            style={{ color: runningTaskCount > 0 ? "#111315" : "#6B7280" }}
          >
            {runningTaskCount > 0 ? `${runningTaskCount}/${totalTaskCount}` : totalTaskCount}
          </span>

          {pendingApprovalCount > 0 ? (
            <span
              title={`${pendingApprovalCount} 项待我拍板`}
              className="tp-tabular inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[#111315] px-1.5 text-[10.5px] font-medium leading-none text-white"
            >
              {pendingApprovalCount}
            </span>
          ) : null}
        </button>
      </div>
    );
  }

  return (
    <aside
      ref={cardRef}
      aria-label="任务悬浮卡片"
      className="app-no-drag pointer-events-auto absolute top-[58px] right-4 z-25 flex max-h-[68vh] w-[340px] max-w-[calc(100%-24px)] flex-col overflow-hidden rounded-[16px] border border-[#EAEAEA] bg-white shadow-[0_12px_36px_rgba(0,0,0,0.10)]"
      style={{
        background: "#FFFFFF",
        transform: `translate3d(${offset.x}px, ${offset.y}px, 0)`,
      }}
    >
      {/* Draggable Header: Underline Tabs + Collapse Button */}
      <div
        onPointerDown={handleHeaderPointerDown}
        onDoubleClick={(e) => {
          const target = e.target as HTMLElement | null;
          if (target?.closest("button")) return;
          setOffset({ x: 0, y: 0 });
        }}
        title="按住拖动移动卡片，双击恢复默认位置"
        className={`flex h-[42px] shrink-0 select-none items-center justify-between border-b border-[#EFEFEF] bg-white px-3.5 ${
          dragging ? "cursor-grabbing" : "cursor-grab active:cursor-grabbing"
        }`}
      >
        <div className="flex min-w-0 items-center gap-3.5">
          <GripHorizontal
            size={13}
            strokeWidth={1.75}
            className="shrink-0 text-[#C9CDD4]"
            aria-hidden="true"
          />

          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => setLowerTab("tasks")}
              className={`tp-tab flex items-center gap-1.5${
                lowerTab === "tasks" ? " tp-is-active" : ""
              }`}
              style={{ height: 41, fontSize: 12.5 }}
            >
              <span>任务列表</span>
              {totalTaskCount > 0 ? (
                <span
                  className="tp-tabular inline-flex items-center gap-1 rounded-full bg-[#F2F3F5] px-1.5 py-0 text-[10.5px]"
                  style={{
                    color: runningTaskCount > 0 ? "#111315" : "#86909C",
                  }}
                >
                  {runningTaskCount > 0 ? (
                    <span
                      className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse"
                      aria-hidden="true"
                    />
                  ) : null}
                  <span>
                    {runningTaskCount > 0 ? `${runningTaskCount}/${totalTaskCount}` : totalTaskCount}
                  </span>
                </span>
              ) : null}
            </button>

            <button
              type="button"
              onClick={() => setLowerTab("approvals")}
              className={`tp-tab flex items-center gap-1.5${
                lowerTab === "approvals" ? " tp-is-active" : ""
              }`}
              style={{ height: 41, fontSize: 12.5 }}
            >
              <span>待我拍板</span>
              {pendingApprovalCount > 0 ? (
                <span className="tp-tabular rounded-full bg-[#111315] px-1.5 py-0 text-[10.5px] text-white">
                  {pendingApprovalCount}
                </span>
              ) : null}
            </button>
          </div>
        </div>

        <button
          type="button"
          aria-label="收起任务卡片"
          title="收起为悬浮胶囊"
          onClick={() => onOpenChange(false)}
          className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-[#6B7280] outline-none transition-colors hover:bg-[#F3F4F6] hover:text-[#111315] focus:outline-none"
        >
          <ChevronUp size={15} strokeWidth={1.85} />
        </button>
      </div>

      {/* Scrollable Body: Tasks / Approvals Only */}
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
        {lowerTab === "tasks" ? (
          <DockTasksTab threadId={thread.id} focusedBotId={focusedBotId} />
        ) : null}
        {lowerTab === "approvals" ? (
          <DockApprovalsTab threadId={thread.id} onInsertIntoComposer={onInsertIntoComposer} />
        ) : null}
      </div>
    </aside>
  );
}

export const RightDock = FloatingTaskDock;
