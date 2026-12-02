import React, { useMemo, useState } from "react";
import type { AppBootstrapSnapshot, InboxItem } from "@3pace/shared";
import { PersonAvatar } from "@3pace/ui";
import { ArrowRight, Check, CheckCheck, Inbox, Info, UserMinus, X } from "lucide-react";
import type { MobileApiClient } from "../api.ts";
import { formatShortTime } from "../format.ts";

export interface InboxSheetProps {
  snapshot: AppBootstrapSnapshot;
  api: MobileApiClient;
  onOpenThread: (threadId: string) => void;
  onClose: () => void;
  onRefresh?: () => Promise<void>;
}

type InboxItemExt = InboxItem & {
  threadId?: string | null;
  groupName?: string | null;
};

type ApiWithOptionalRefresh = MobileApiClient & {
  refresh?: () => Promise<void>;
};

export function InboxSheet({ snapshot, api, onOpenThread, onClose, onRefresh }: InboxSheetProps) {
  const [filter, setFilter] = useState<"all" | "pending">("all");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [markingAll, setMarkingAll] = useState(false);
  const [localStatus, setLocalStatus] = useState<Record<string, InboxItem["status"]>>({});
  const [localRead, setLocalRead] = useState<Record<string, boolean>>({});
  const [allReadLocal, setAllReadLocal] = useState(false);

  const base = api.baseUrl.replace(/\/+$/, "");

  const triggerRefresh = async () => {
    try {
      await onRefresh?.();
      await (api as ApiWithOptionalRefresh).refresh?.();
    } catch {
      // Ignore refresh errors; SSE will sync
    }
  };

  const items = useMemo<InboxItemExt[]>(() => {
    const raw = (snapshot.inbox ?? []) as InboxItemExt[];
    return [...raw].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  }, [snapshot.inbox]);

  const getStatus = (item: InboxItemExt): InboxItem["status"] => localStatus[item.id] ?? item.status;
  const isRead = (item: InboxItemExt): boolean => allReadLocal || localRead[item.id] === true || item.read;

  const unreadCount = useMemo(
    () => items.filter((i) => !isRead(i) || getStatus(i) === "pending").length,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [items, localStatus, localRead, allReadLocal],
  );

  const visibleItems = useMemo(() => {
    if (filter === "all") return items;
    return items.filter((i) => !isRead(i) || getStatus(i) === "pending");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, filter, localStatus, localRead, allReadLocal]);

  const resolveGroupThreadId = (item: InboxItemExt): string | null => {
    if (item.threadId) return item.threadId;
    if (item.groupId) {
      const grp = snapshot.groups.find((g) => g.id === item.groupId);
      if (grp?.threadId) return grp.threadId;
      const thr = snapshot.threads.find((t) => t.kind === "group" && t.targetId === item.groupId);
      if (thr) return thr.id;
    }
    if (item.groupName) {
      const thr = snapshot.threads.find((t) => t.kind === "group" && t.title === item.groupName);
      if (thr) return thr.id;
    }
    return null;
  };

  const respondItem = async (item: InboxItemExt, action: "accept" | "ignore" | "read") => {
    setBusyId(item.id);
    try {
      const ok =
        action === "read"
          ? await api.markInboxRead(item.id)
          : await api.respondInboxItem(item.id, action);
      if (ok) {
        setLocalRead((prev) => ({ ...prev, [item.id]: true }));
        if (action === "accept") {
          setLocalStatus((prev) => ({ ...prev, [item.id]: "accepted" }));
        } else if (action === "ignore") {
          setLocalStatus((prev) => ({ ...prev, [item.id]: "ignored" }));
        } else if (getStatus(item) === "pending") {
          setLocalStatus((prev) => ({ ...prev, [item.id]: "info" }));
        }
        await triggerRefresh();
      }
    } catch {
      // Ignore network errors
    } finally {
      setBusyId(null);
    }
  };

  const handleMarkAllRead = async () => {
    if (markingAll || unreadCount === 0) return;
    setMarkingAll(true);
    try {
      const res = await fetch(`${base}/api/inbox/mark-all-read`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (res.ok) {
        setAllReadLocal(true);
        await triggerRefresh();
      }
    } catch {
      // Ignore network errors
    } finally {
      setMarkingAll(false);
    }
  };

  const handleEnterGroup = (item: InboxItemExt, threadId: string) => {
    if (!isRead(item) || getStatus(item) === "pending") {
      void respondItem(item, "read");
    }
    onClose();
    onOpenThread(threadId);
  };

  return (
    <div className="tp-sheet-backdrop" onClick={onClose}>
      <div className="tp-sheet-panel tp-safe-bottom" onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <div
          className="tp-hairline-b"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "14px 14px 12px 16px",
            gap: 8,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span style={{ fontSize: 16, fontWeight: 700, letterSpacing: "-0.015em", color: "var(--m-ink)" }}>
              收件箱
            </span>
            {unreadCount > 0 && (
              <span
                className="tp-tabular"
                style={{
                  minWidth: 19,
                  height: 19,
                  padding: "0 6px",
                  borderRadius: 999,
                  background: "var(--m-capsule-bg)",
                  color: "var(--m-capsule-ink)",
                  fontSize: 11,
                  fontWeight: 700,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                {unreadCount}
              </span>
            )}
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <button
              type="button"
              disabled={unreadCount === 0 || markingAll}
              onClick={() => void handleMarkAllRead()}
              className="tp-tap"
              style={{
                height: 30,
                minHeight: 30,
                padding: "0 10px",
                borderRadius: 999,
                border: "1px solid var(--m-border)",
                background: "var(--m-surface)",
                color: unreadCount > 0 ? "var(--m-ink)" : "var(--m-ink-3)",
                fontSize: 12,
                fontWeight: 550,
                gap: 4,
                opacity: unreadCount === 0 || markingAll ? 0.5 : 1,
              }}
            >
              <CheckCheck size={13} />
              <span>{markingAll ? "处理中" : "全部已读"}</span>
            </button>

            <button
              type="button"
              aria-label="关闭收件箱"
              onClick={onClose}
              className="tp-tap"
              style={{
                width: 32,
                minWidth: 32,
                height: 32,
                minHeight: 32,
                border: "none",
                background: "transparent",
                color: "var(--m-ink-3)",
              }}
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Filter Strip */}
        <div className="tp-hairline-b" style={{ padding: "9px 16px" }}>
          <div className="tp-capsule-strip">
            <button
              type="button"
              onClick={() => setFilter("all")}
              className={`tp-capsule-pill ${filter === "all" ? "is-active" : ""}`}
            >
              全部 {items.length > 0 ? `· ${items.length}` : ""}
            </button>
            <button
              type="button"
              onClick={() => setFilter("pending")}
              className={`tp-capsule-pill ${filter === "pending" ? "is-active" : ""}`}
            >
              未读与待处理 {unreadCount > 0 ? `· ${unreadCount}` : ""}
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="tp-scroll-y" style={{ padding: "4px 0 12px" }}>
          {visibleItems.length === 0 ? (
            <div
              style={{
                padding: "48px 24px",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 10,
                color: "var(--m-ink-3)",
                textAlign: "center",
              }}
            >
              <Inbox size={26} strokeWidth={1.6} />
              <div style={{ fontSize: 13.5, fontWeight: 500 }}>
                {filter === "pending" ? "暂无待处理的通知" : "收件箱暂无消息"}
              </div>
            </div>
          ) : (
            visibleItems.map((item) => {
              const status = getStatus(item);
              const unread = !isRead(item) || status === "pending";
              const isBusy = busyId === item.id;

              if (item.kind === "friend_removed" || item.kind === "group_removed") {
                const defaultTitle =
                  item.kind === "friend_removed"
                    ? `${item.fromName} 已解除好友关系`
                    : `你已被移出群聊`;
                return (
                  <div
                    key={item.id}
                    className="tp-hairline-b"
                    onClick={() => {
                      if (unread && !isBusy) void respondItem(item, "read");
                    }}
                    style={{
                      padding: "13px 16px",
                      display: "flex",
                      alignItems: "flex-start",
                      gap: 11,
                      background: "var(--m-surface)",
                      cursor: unread ? "pointer" : "default",
                    }}
                  >
                    <div
                      style={{
                        width: 34,
                        height: 34,
                        borderRadius: 11,
                        border: "1px solid var(--m-border)",
                        background: "var(--m-surface)",
                        color: "var(--m-ink-3)",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        flexShrink: 0,
                      }}
                    >
                      {item.kind === "friend_removed" ? <UserMinus size={15} /> : <Info size={15} />}
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        {unread && (
                          <span
                            style={{
                              width: 6,
                              height: 6,
                              borderRadius: 999,
                              background: "var(--m-ink)",
                              flexShrink: 0,
                            }}
                          />
                        )}
                        <span
                          style={{
                            fontSize: 13.5,
                            fontWeight: 600,
                            color: "var(--m-ink-2)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {item.title || defaultTitle}
                        </span>
                        <span
                          className="tp-tabular"
                          style={{ marginLeft: "auto", fontSize: 11, color: "var(--m-ink-3)", flexShrink: 0 }}
                        >
                          {formatShortTime(item.createdAt)}
                        </span>
                      </div>
                      {item.body && (
                        <div style={{ fontSize: 12.5, color: "var(--m-ink-3)", marginTop: 3, lineHeight: 1.45 }}>
                          {item.body}
                        </div>
                      )}
                    </div>
                  </div>
                );
              }

              if (item.kind === "friend_request") {
                return (
                  <div
                    key={item.id}
                    className="tp-hairline-b"
                    style={{
                      padding: "14px 16px",
                      display: "flex",
                      alignItems: "flex-start",
                      gap: 11,
                      background: "var(--m-surface)",
                    }}
                  >
                    <PersonAvatar name={item.fromName} avatarUrl={item.fromAvatarUrl} size={36} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        {unread && (
                          <span
                            style={{
                              width: 6,
                              height: 6,
                              borderRadius: 999,
                              background: "var(--m-ink)",
                              flexShrink: 0,
                            }}
                          />
                        )}
                        <span
                          style={{
                            fontSize: 14,
                            fontWeight: 650,
                            color: "var(--m-ink)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {item.fromName}
                        </span>
                        <span
                          style={{
                            fontSize: 11,
                            color: "var(--m-ink-3)",
                            border: "1px solid var(--m-border)",
                            borderRadius: 999,
                            padding: "1px 7px",
                            flexShrink: 0,
                          }}
                        >
                          好友申请
                        </span>
                        <span
                          className="tp-tabular"
                          style={{ marginLeft: "auto", fontSize: 11, color: "var(--m-ink-3)", flexShrink: 0 }}
                        >
                          {formatShortTime(item.createdAt)}
                        </span>
                      </div>

                      <div style={{ fontSize: 13, color: "var(--m-ink-2)", marginTop: 4, lineHeight: 1.45 }}>
                        {item.greeting || item.body || "请求添加你为 P2P 好友"}
                      </div>

                      <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10 }}>
                        {status === "pending" ? (
                          <>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void respondItem(item, "accept")}
                              className="tp-tap"
                              style={{
                                height: 30,
                                minHeight: 30,
                                padding: "0 14px",
                                borderRadius: 999,
                                border: "none",
                                background: "var(--m-capsule-bg)",
                                color: "var(--m-capsule-ink)",
                                fontSize: 12,
                                fontWeight: 650,
                                opacity: isBusy ? 0.6 : 1,
                              }}
                            >
                              {isBusy ? "处理中…" : "接受"}
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void respondItem(item, "ignore")}
                              className="tp-tap"
                              style={{
                                height: 30,
                                minHeight: 30,
                                padding: "0 14px",
                                borderRadius: 999,
                                border: "1px solid var(--m-border)",
                                background: "var(--m-surface)",
                                color: "var(--m-ink-2)",
                                fontSize: 12,
                                fontWeight: 550,
                                opacity: isBusy ? 0.6 : 1,
                              }}
                            >
                              忽略
                            </button>
                          </>
                        ) : (
                          <span
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 4,
                              fontSize: 12,
                              fontWeight: 550,
                              color: "var(--m-ink-3)",
                            }}
                          >
                            {status === "accepted" && <Check size={12} />}
                            <span>{status === "accepted" ? "已接受" : status === "ignored" ? "已忽略" : "已处理"}</span>
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              }

              // group_invite / resource_shared
              const matchedThreadId = resolveGroupThreadId(item);
              const badgeLabel = item.kind === "group_invite" ? "群聊邀请" : "资源共享";

              return (
                <div
                  key={item.id}
                  className="tp-hairline-b"
                  onClick={() => {
                    if (!matchedThreadId && unread && !isBusy) {
                      void respondItem(item, "read");
                    }
                  }}
                  style={{
                    padding: "14px 16px",
                    display: "flex",
                    alignItems: "flex-start",
                    gap: 11,
                    background: "var(--m-surface)",
                  }}
                >
                  <PersonAvatar name={item.fromName} avatarUrl={item.fromAvatarUrl} size={36} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      {unread && (
                        <span
                          style={{
                            width: 6,
                            height: 6,
                            borderRadius: 999,
                            background: "var(--m-ink)",
                            flexShrink: 0,
                          }}
                        />
                      )}
                      <span
                        style={{
                          fontSize: 14,
                          fontWeight: 650,
                          color: "var(--m-ink)",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {item.fromName}
                      </span>
                      <span
                        style={{
                          fontSize: 11,
                          color: "var(--m-ink-3)",
                          border: "1px solid var(--m-border)",
                          borderRadius: 999,
                          padding: "1px 7px",
                          flexShrink: 0,
                        }}
                      >
                        {badgeLabel}
                      </span>
                      <span
                        className="tp-tabular"
                        style={{ marginLeft: "auto", fontSize: 11, color: "var(--m-ink-3)", flexShrink: 0 }}
                      >
                        {formatShortTime(item.createdAt)}
                      </span>
                    </div>

                    <div style={{ fontSize: 13.5, fontWeight: 550, color: "var(--m-ink)", marginTop: 4 }}>
                      {item.title}
                    </div>
                    {(item.syncedSummary || item.body) && (
                      <div style={{ fontSize: 12.5, color: "var(--m-ink-2)", marginTop: 2, lineHeight: 1.45 }}>
                        {item.syncedSummary || item.body}
                      </div>
                    )}

                    {matchedThreadId && (
                      <div style={{ marginTop: 9 }}>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleEnterGroup(item, matchedThreadId);
                          }}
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
                            fontWeight: 600,
                            gap: 5,
                          }}
                        >
                          <span>进入会话</span>
                          <ArrowRight size={12} />
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
