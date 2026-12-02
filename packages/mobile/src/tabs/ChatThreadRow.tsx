import React, { useState } from "react";
import type { Bot, Friend, ThreadSummary } from "@3pace/shared";
import { BotAvatar, GroupAvatar, PersonAvatar } from "@3pace/ui";
import { MoreHorizontal, Pin } from "lucide-react";
import { formatShortTime } from "../format.ts";

export interface ChatThreadRowProps {
  thread: ThreadSummary;
  bot?: Bot;
  groupBots?: Bot[];
  friend?: Friend;
  isActionsOpen: boolean;
  onToggleActions: () => void;
  onOpen: () => void;
  onPin: (nextPinned: boolean) => void;
  onHide: () => void;
}

function formatCleanPreview(raw: string): string {
  let text = (raw ?? "").trim();
  if (!text) return "点击开始对话";
  if (/^\[digest\]/i.test(text)) {
    const nl = text.indexOf("\n");
    if (nl >= 0) {
      text = text.slice(nl + 1).trim();
      if (!text) return "使用了工具";
    } else {
      return "使用了工具";
    }
  }
  return text.replace(/\*\*/g, "").replace(/`/g, "");
}

export function ChatThreadRow({
  thread,
  bot,
  groupBots = [],
  friend,
  isActionsOpen,
  onToggleActions,
  onOpen,
  onPin,
  onHide,
}: ChatThreadRowProps) {
  const [touchStartX, setTouchStartX] = useState<number | null>(null);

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
        avatarUrl={friend?.avatarUrl}
        size={44}
        online={friend?.status === "online"}
      />
    );
  };

  return (
    <div
      className="tp-hairline-b"
      onTouchStart={(e) => {
        const x = e.touches[0]?.clientX;
        if (x !== undefined) setTouchStartX(x);
      }}
      onTouchEnd={(e) => {
        const endX = e.changedTouches[0]?.clientX;
        if (touchStartX !== null && endX !== undefined) {
          if (touchStartX - endX > 48 && !isActionsOpen) onToggleActions();
          if (endX - touchStartX > 48 && isActionsOpen) onToggleActions();
        }
      }}
      style={{ background: "var(--m-canvas)" }}
    >
      <div style={{ display: "flex", alignItems: "center", padding: "11px 10px 11px 16px", gap: 12 }}>
        <div
          onClick={onOpen}
          style={{ display: "flex", alignItems: "center", gap: 12, flex: 1, minWidth: 0, cursor: "pointer" }}
        >
          <div style={{ flexShrink: 0, display: "inline-flex" }}>{renderAvatar()}</div>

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
              <span
                className="tp-tabular"
                style={{ marginLeft: "auto", fontSize: 11.5, color: "var(--m-ink-3)", flexShrink: 0 }}
              >
                {formatShortTime(thread.lastMessageAt)}
              </span>
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 3 }}>
              <span
                style={{
                  flex: 1,
                  fontSize: 13,
                  color: bot?.busy ? "var(--m-ink)" : "var(--m-ink-3)",
                  fontWeight: bot?.busy ? 500 : 400,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {bot?.busy && bot.currentActivity
                  ? `执行中 · ${bot.currentActivity}`
                  : formatCleanPreview(thread.lastMessagePreview)}
              </span>
              {thread.unreadCount > 0 && (
                <span
                  className="tp-tabular"
                  style={{
                    minWidth: 19,
                    height: 19,
                    padding: "0 5.5px",
                    borderRadius: 999,
                    background: "var(--m-capsule-bg)",
                    color: "var(--m-capsule-ink)",
                    fontSize: 11,
                    fontWeight: 700,
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    flexShrink: 0,
                  }}
                >
                  {thread.unreadCount}
                </span>
              )}
            </div>
          </div>
        </div>

        <button
          type="button"
          aria-label="聊天操作"
          className="tp-tap"
          onClick={onToggleActions}
          style={{
            background: "transparent",
            border: "none",
            color: "var(--m-ink-3)",
            width: 34,
            minWidth: 34,
            height: 34,
            minHeight: 34,
          }}
        >
          <MoreHorizontal size={16} />
        </button>
      </div>

      {isActionsOpen && (
        <div
          style={{
            display: "flex",
            justifyContent: "flex-end",
            gap: 8,
            padding: "8px 16px 10px",
            background: "var(--m-card-soft)",
            borderTop: "0.5px solid var(--m-hairline)",
          }}
        >
          <button
            type="button"
            onClick={() => onPin(!thread.pinned)}
            className="tp-tap"
            style={{
              height: 30,
              minHeight: 30,
              padding: "0 12px",
              borderRadius: 999,
              border: "1px solid var(--m-border)",
              background: "var(--m-surface)",
              color: "var(--m-ink)",
              fontSize: 12,
              fontWeight: 550,
            }}
          >
            {thread.pinned ? "取消置顶" : "置顶对话"}
          </button>
          <button
            type="button"
            onClick={onHide}
            className="tp-tap"
            style={{
              height: 30,
              minHeight: 30,
              padding: "0 12px",
              borderRadius: 999,
              border: "1px solid var(--m-border)",
              background: "var(--m-surface)",
              color: "var(--m-ink-2)",
              fontSize: 12,
              fontWeight: 500,
            }}
          >
            隐藏该对话
          </button>
        </div>
      )}
    </div>
  );
}
