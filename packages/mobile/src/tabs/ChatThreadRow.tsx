import React, { useEffect, useRef, useState } from "react";
import type { Bot, Friend, ThreadSummary } from "@3pace/shared";
import { BotAvatar, GroupAvatar, PersonAvatar } from "@3pace/ui";
import { BellOff, EyeOff, Pin, PinOff } from "lucide-react";
import { resolveAuthedMediaUrl } from "../api.ts";
import { formatShortTime } from "../format.ts";
import { formatBotPhaseWithActivity, isBotTurnActive } from "../lib/botTurnPhase.ts";

export interface ChatThreadRowProps {
  thread: ThreadSummary;
  apiBase?: string;
  bot?: Bot;
  groupBots?: Bot[];
  friend?: Friend;
  muted?: boolean;
  isSelected?: boolean;
  isActionsOpen: boolean;
  onToggleActions: () => void;
  onOpen: () => void;
  onPin: (nextPinned: boolean) => void;
  onHide: () => void;
}

const ACTION_TRAY_WIDTH = 136; // 68px Pin + 68px Hide

function formatCleanPreview(raw: string): string {
  let text = (raw ?? "").trim();
  if (!text) return "点击开始对话";
  if (/^\[digest\]/i.test(text)) {
    const nl = text.indexOf("\n");
    if (nl >= 0) {
      text = text.slice(nl + 1).trim();
      if (!text) return "已完成工具调用";
    } else {
      const m = /tools?\s*[:：]\s*([^,，/·•|\n]+)/i.exec(text);
      return m?.[1] ? `调用了 ${m[1].trim()}` : "已完成工具调用";
    }
  }
  return text
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^>\s+/gm, "")
    .replace(/^[-*•]\s+/gm, "")
    .replace(/\*\*/g, "")
    .replace(/`/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function ChatThreadRow({
  thread,
  apiBase,
  bot,
  groupBots = [],
  friend,
  muted,
  isSelected = false,
  isActionsOpen,
  onToggleActions,
  onOpen,
  onPin,
  onHide,
}: ChatThreadRowProps) {
  const [dragOffset, setDragOffset] = useState(0);
  const [isDragging, setIsDragging] = useState(false);

  const startXRef = useRef<number | null>(null);
  const startYRef = useRef<number | null>(null);
  const startBaseRef = useRef<number>(0);
  const axisLockRef = useRef<"x" | "y" | null>(null);
  const movedRef = useRef(false);

  // Sync resting offset with parent's single-open-row state
  useEffect(() => {
    if (!isDragging) {
      setDragOffset(isActionsOpen ? ACTION_TRAY_WIDTH : 0);
    }
  }, [isActionsOpen, isDragging]);

  const handleTouchStart = (e: React.TouchEvent) => {
    const t = e.touches[0];
    if (!t) return;
    startXRef.current = t.clientX;
    startYRef.current = t.clientY;
    startBaseRef.current = isActionsOpen ? ACTION_TRAY_WIDTH : 0;
    axisLockRef.current = null;
    movedRef.current = false;
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    const t = e.touches[0];
    if (!t || startXRef.current === null || startYRef.current === null) return;
    const dx = t.clientX - startXRef.current;
    const dy = t.clientY - startYRef.current;

    if (axisLockRef.current === null) {
      if (Math.abs(dy) > 8 && Math.abs(dy) > Math.abs(dx)) {
        axisLockRef.current = "y";
        return;
      }
      if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy)) {
        axisLockRef.current = "x";
        setIsDragging(true);
      } else {
        return;
      }
    }

    if (axisLockRef.current !== "x") return;
    movedRef.current = true;
    // Left swipe increases offset (0 .. ACTION_TRAY_WIDTH + slight rubber band)
    const raw = startBaseRef.current - dx;
    const clamped = raw < 0 ? 0 : raw > ACTION_TRAY_WIDTH ? ACTION_TRAY_WIDTH + (raw - ACTION_TRAY_WIDTH) * 0.22 : raw;
    setDragOffset(clamped);
  };

  const handleTouchEnd = () => {
    if (axisLockRef.current === "x") {
      const shouldOpen = dragOffset > ACTION_TRAY_WIDTH * 0.42;
      setIsDragging(false);
      setDragOffset(shouldOpen ? ACTION_TRAY_WIDTH : 0);
      if (shouldOpen !== isActionsOpen) {
        onToggleActions();
      }
    } else {
      setIsDragging(false);
    }
    startXRef.current = null;
    startYRef.current = null;
    axisLockRef.current = null;
  };

  const handleRowClick = () => {
    if (movedRef.current) {
      movedRef.current = false;
      return;
    }
    if (isActionsOpen) {
      onToggleActions();
      return;
    }
    onOpen();
  };

  const renderAvatar = () => {
    if (thread.kind === "bot_dm") {
      return <BotAvatar bot={bot} size={44} showBusyDot />;
    }
    if (thread.kind === "group") {
      return <GroupAvatar members={groupBots} size={44} label={thread.title} />;
    }
    return (
      <PersonAvatar
        name={friend?.name ?? thread.title}
        avatarUrl={resolveAuthedMediaUrl(friend?.avatarUrl, apiBase)}
        size={44}
        online={friend?.status === "online"}
      />
    );
  };

  return (
    <div
      className="tp-hairline-b"
      style={{
        position: "relative",
        overflow: "hidden",
        background: "var(--m-canvas)",
      }}
    >
      {/* WeChat-style Underlying Right Action Tray (hidden when resting at 0 so zero bleed during vertical scroll) */}
      {(isActionsOpen || dragOffset > 1) && (
        <div
          aria-hidden={!isActionsOpen && dragOffset < 8}
          style={{
            position: "absolute",
            top: 0,
            right: 0,
            bottom: 0,
            width: ACTION_TRAY_WIDTH,
            display: "flex",
            alignItems: "stretch",
          }}
        >
          <button
            type="button"
            onClick={() => onPin(!thread.pinned)}
            style={{
              flex: 1,
              border: "none",
              background: "#52525B",
              color: "#FFFFFF",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: 4,
              cursor: "pointer",
              padding: 0,
            }}
          >
            {thread.pinned ? <PinOff size={17} strokeWidth={2} /> : <Pin size={17} strokeWidth={2} />}
            <span style={{ fontSize: 11, fontWeight: 600 }}>{thread.pinned ? "取消置顶" : "置顶"}</span>
          </button>

          <button
            type="button"
            onClick={onHide}
            style={{
              flex: 1,
              border: "none",
              background: "#DC2626",
              color: "#FFFFFF",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: 4,
              cursor: "pointer",
              padding: 0,
            }}
          >
            <EyeOff size={17} strokeWidth={2} />
            <span style={{ fontSize: 11, fontWeight: 600 }}>不显示</span>
          </button>
        </div>
      )}

      {/* Sliding Foreground Row */}
      <div
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchEnd}
        onClick={handleRowClick}
        style={{
          position: "relative",
          zIndex: 1,
          display: "flex",
          alignItems: "center",
          padding: "11px 16px",
          gap: 12,
          background: isSelected ? "var(--m-subtle)" : "var(--m-canvas)",
          cursor: "pointer",
          transform: `translate3d(${-dragOffset}px, 0, 0)`,
          transition: isDragging ? "none" : "transform 220ms cubic-bezier(0.22, 1, 0.36, 1)",
          willChange: "transform",
        }}
      >
        <div style={{ flexShrink: 0, display: "inline-flex", pointerEvents: "none" }}>{renderAvatar()}</div>

        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <span
              style={{
                fontSize: 15,
                fontWeight: thread.unreadCount > 0 ? 680 : 600,
                letterSpacing: "-0.012em",
                color: "var(--m-ink)",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {thread.title}
            </span>
            {thread.projectName && (
              <span
                style={{
                  fontSize: 10.5,
                  fontWeight: 550,
                  padding: "1.5px 7px",
                  borderRadius: 999,
                  background: "var(--m-subtle)",
                  color: "var(--m-ink-2)",
                  whiteSpace: "nowrap",
                  flexShrink: 0,
                }}
              >
                {thread.projectName}
              </span>
            )}
            {thread.pinned && <Pin size={11} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />}
            {(muted ??
              Boolean(
                (thread as ThreadSummary & { muted?: boolean; notifyMode?: string }).muted ||
                  (thread as ThreadSummary & { notifyMode?: string }).notifyMode === "muted",
              )) && (
              <BellOff
                size={11.5}
                aria-label="已免打扰"
                style={{ color: "var(--m-ink-3)", opacity: 0.78, flexShrink: 0 }}
              />
            )}
            <span
              className="tp-tabular"
              style={{ marginLeft: "auto", fontSize: 11.5, color: "var(--m-ink-3)", flexShrink: 0 }}
            >
              {formatShortTime(thread.lastMessageAt)}
            </span>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 3 }}>
            {(() => {
              const activeGroupBot =
                !bot && groupBots ? groupBots.find((gb) => isBotTurnActive(gb)) : undefined;
              const liveBot = isBotTurnActive(bot) ? bot : activeGroupBot;
              return (
                <span
                  style={{
                    flex: 1,
                    fontSize: 13,
                    color: liveBot ? "var(--m-ink)" : "var(--m-ink-3)",
                    fontWeight: liveBot ? 500 : 400,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {liveBot
                    ? activeGroupBot
                      ? `${liveBot.name} · ${formatBotPhaseWithActivity(liveBot)}`
                      : formatBotPhaseWithActivity(liveBot)
                    : formatCleanPreview(thread.lastMessagePreview)}
                </span>
              );
            })()}
            {thread.unreadCount > 0 && (() => {
              const isMuted =
                muted ??
                Boolean(
                  (thread as ThreadSummary & { muted?: boolean; notifyMode?: string }).muted ||
                    (thread as ThreadSummary & { notifyMode?: string }).notifyMode === "muted",
                );
              return (
                <span
                  className="tp-tabular"
                  style={{
                    minWidth: 19,
                    height: 19,
                    padding: "0 5.5px",
                    borderRadius: 999,
                    background: isMuted ? "var(--m-subtle)" : "var(--m-capsule-bg)",
                    color: isMuted ? "var(--m-ink-3)" : "var(--m-capsule-ink)",
                    fontSize: 11,
                    fontWeight: isMuted ? 600 : 700,
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    flexShrink: 0,
                  }}
                >
                  {thread.unreadCount}
                </span>
              );
            })()}
          </div>
        </div>
      </div>
    </div>
  );
}
