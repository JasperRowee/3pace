import React, { useMemo, useState } from "react";
import type {
  ActionCardPayload,
  AppBootstrapSnapshot,
  InboxItem,
  NeedsYouItem,
} from "@3pace/shared";
import { PersonAvatar } from "@3pace/ui";
import {
  ArrowRight,
  Bell,
  Check,
  CheckCheck,
  Inbox,
  Info,
  Loader2,
  Mail,
  RefreshCw,
  ThumbsDown,
  ThumbsUp,
  UserMinus,
  X,
} from "lucide-react";
import type { MobileApiClient } from "../api.ts";
import { formatShortTime } from "../format.ts";
import { useMobileI18n } from "../lib/i18n.tsx";

export interface InboxSheetProps {
  snapshot: AppBootstrapSnapshot;
  api: MobileApiClient;
  cardStatusOverrides?: Record<string, ActionCardPayload["status"]>;
  onResolveCardLocal?: (
    cardId: string,
    status: Exclude<ActionCardPayload["status"], "pending">,
  ) => void;
  onOpenThread: (threadId: string) => void;
  onClose: () => void;
  onRefresh?: () => Promise<void>;
}

type InboxBucket = "reminders" | "mailbox";

type InboxItemExt = InboxItem & {
  threadId?: string | null;
  groupName?: string | null;
};

type ApiWithOptionalRefresh = MobileApiClient & {
  refresh?: () => Promise<void>;
};

const REMINDER_KINDS = new Set<string>([
  "approval",
  "action_card",
  "friend_request",
  "group_invite",
  "project_invite",
  "friend_removed",
  "group_removed",
  "quota_alert",
  "system_alert",
  "routine_error",
]);

const EXTERNAL_MAILBOX_CHANNELS = new Set<string>([
  "gmail",
  "feishu",
  "lark",
  "wechat",
  "whatsapp",
  "telegram",
  "imessage",
  "slack",
  "discord",
]);

function resolveInboxBucket(item: InboxItemExt): InboxBucket {
  const kindStr = String(item.kind ?? "").toLowerCase();
  if (REMINDER_KINDS.has(kindStr)) return "reminders";
  if (item.bucket === "reminders" || item.bucket === "mailbox") return item.bucket;
  const ch = String(item.sourceChannel ?? "").toLowerCase();
  if (EXTERNAL_MAILBOX_CHANNELS.has(ch)) return "mailbox";
  if (
    item.id.startsWith("hb_imsg_") ||
    item.id.startsWith("hb_ext_") ||
    item.id.startsWith("hb_grp_") ||
    item.id.startsWith("hb_mail_")
  ) {
    return "mailbox";
  }
  return "reminders";
}

function formatSourceChannelLabel(channel?: InboxItem["sourceChannel"]): string {
  switch (channel) {
    case "gmail":
      return "Gmail";
    case "feishu":
      return "飞书";
    case "lark":
      return "Lark";
    case "wechat":
      return "微信";
    case "whatsapp":
      return "WhatsApp";
    case "telegram":
      return "Telegram";
    case "imessage":
      return "iMessage";
    case "slack":
      return "Slack";
    case "discord":
      return "Discord";
    default:
      return "群聊精选";
  }
}

export function InboxSheet({
  snapshot,
  api,
  cardStatusOverrides = {},
  onResolveCardLocal,
  onOpenThread,
  onClose,
  onRefresh,
}: InboxSheetProps) {
  const { locale, t } = useMobileI18n();
  const isZhCn = locale.toLowerCase() === "zh-cn";

  const [activeBucket, setActiveBucket] = useState<InboxBucket>("reminders");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedbackBusyKey, setFeedbackBusyKey] = useState<string | null>(null);
  const [markingAll, setMarkingAll] = useState(false);
  const [scanningHeartbeat, setScanningHeartbeat] = useState(false);
  const [scanBanner, setScanBanner] = useState<string | null>(null);
  const [localStatus, setLocalStatus] = useState<Record<string, InboxItem["status"]>>({});
  const [localRead, setLocalRead] = useState<Record<string, boolean>>({});
  const [localFeedback, setLocalFeedback] = useState<Record<string, "always" | "less">>({});
  const [localResolvedNeedsYou, setLocalResolvedNeedsYou] = useState<Record<string, boolean>>({});

  const triggerRefresh = async () => {
    try {
      await onRefresh?.();
      await (api as ApiWithOptionalRefresh).refresh?.();
    } catch {
      // Ignore refresh errors; SSE will sync
    }
  };

  const allItems = useMemo<InboxItemExt[]>(() => {
    const raw = (snapshot.inbox ?? []) as InboxItemExt[];
    return [...raw].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  }, [snapshot.inbox]);

  const getStatus = (item: InboxItemExt): InboxItem["status"] => localStatus[item.id] ?? item.status;
  const isRead = (item: InboxItemExt): boolean => localRead[item.id] === true || item.read;
  const getFeedback = (item: InboxItemExt): "always" | "less" | null =>
    localFeedback[item.id] ?? item.feedback ?? null;

  const pendingApprovals = useMemo<NeedsYouItem[]>(() => {
    return (snapshot.needsYou ?? []).filter((n) => {
      if (localResolvedNeedsYou[n.id]) return false;
      if (n.actionCardId && cardStatusOverrides[n.actionCardId]) return false;
      return true;
    });
  }, [snapshot.needsYou, cardStatusOverrides, localResolvedNeedsYou]);

  const activeApprovalCardIds = useMemo(
    () => new Set(pendingApprovals.map((n) => n.actionCardId).filter((x): x is string => Boolean(x))),
    [pendingApprovals],
  );

  const reminderItems = useMemo(() => {
    return allItems.filter((item) => {
      if (resolveInboxBucket(item) !== "reminders") return false;
      // Avoid duplicating action cards already rendered in the actionable approvals section
      if (item.id.startsWith("hb_rem_card_")) {
        const cardId = item.id.slice("hb_rem_card_".length);
        if (activeApprovalCardIds.has(cardId)) return false;
      }
      return true;
    });
  }, [allItems, activeApprovalCardIds]);

  const mailboxItems = useMemo(
    () => allItems.filter((item) => resolveInboxBucket(item) === "mailbox"),
    [allItems],
  );

  const unreadRemindersCount = useMemo(() => {
    const inboxPendingOrUnread = reminderItems.filter((i) => !isRead(i) || getStatus(i) === "pending").length;
    return pendingApprovals.length + inboxPendingOrUnread;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reminderItems, pendingApprovals.length, localStatus, localRead]);

  const unreadMailboxCount = useMemo(
    () => mailboxItems.filter((i) => !isRead(i)).length,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mailboxItems, localRead],
  );

  const totalBadgeCount = unreadRemindersCount + unreadMailboxCount;

  const markableUnreadInBucket = useMemo(() => {
    if (activeBucket === "reminders") {
      return reminderItems.filter((i) => !isRead(i) && getStatus(i) !== "pending").length;
    }
    return unreadMailboxCount;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeBucket, reminderItems, unreadMailboxCount, localRead, localStatus]);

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

  const markSingleRead = async (item: InboxItemExt) => {
    if (isRead(item)) return;
    setLocalRead((prev) => ({ ...prev, [item.id]: true }));
    try {
      await api.markInboxReadBatch({ ids: [item.id] });
    } catch {
      // SSE/refresh will reconcile
    }
  };

  const respondItem = async (item: InboxItemExt, action: "accept" | "ignore") => {
    setBusyId(item.id);
    try {
      const ok = await api.respondInboxItem(item.id, action);
      if (ok) {
        setLocalRead((prev) => ({ ...prev, [item.id]: true }));
        setLocalStatus((prev) => ({
          ...prev,
          [item.id]: action === "accept" ? "accepted" : "ignored",
        }));
        await triggerRefresh();
      }
    } catch {
      // Ignore network errors
    } finally {
      setBusyId(null);
    }
  };

  const handleResolveApproval = async (
    item: NeedsYouItem,
    decision: Exclude<ActionCardPayload["status"], "pending">,
  ) => {
    setBusyId(item.id);
    try {
      setLocalResolvedNeedsYou((prev) => ({ ...prev, [item.id]: true }));
      if (item.actionCardId) {
        onResolveCardLocal?.(item.actionCardId, decision);
        await api.resolveActionCard(item.actionCardId, decision);
      } else if (item.routineId) {
        await api.runRoutine(item.routineId);
      }
      await triggerRefresh();
    } finally {
      setBusyId(null);
    }
  };

  const handleFeedback = async (item: InboxItemExt, feedback: "always" | "less") => {
    const key = `${item.id}:${feedback}`;
    if (feedbackBusyKey === key) return;
    setFeedbackBusyKey(key);
    setLocalFeedback((prev) => ({ ...prev, [item.id]: feedback }));
    if (!isRead(item)) {
      setLocalRead((prev) => ({ ...prev, [item.id]: true }));
      void api.markInboxReadBatch({ ids: [item.id] });
    }
    try {
      await api.submitInboxFeedback(item.id, feedback);
      await triggerRefresh();
    } finally {
      setFeedbackBusyKey(null);
    }
  };

  const handleRunHeartbeatScan = async () => {
    if (scanningHeartbeat) return;
    setScanningHeartbeat(true);
    setScanBanner(null);
    try {
      const res = await api.runAssistantHeartbeat();
      if (res.summary) {
        setScanBanner(res.summary);
      } else if (res.ok) {
        setScanBanner("巡检完成");
      }
      await triggerRefresh();
    } finally {
      setScanningHeartbeat(false);
    }
  };

  const handleMarkBucketRead = async () => {
    if (markingAll || markableUnreadInBucket === 0) return;
    setMarkingAll(true);
    try {
      const targetItems = activeBucket === "reminders" ? reminderItems : mailboxItems;
      const nextRead: Record<string, boolean> = {};
      for (const item of targetItems) {
        if (getStatus(item) !== "pending") {
          nextRead[item.id] = true;
        }
      }
      setLocalRead((prev) => ({ ...prev, ...nextRead }));
      const ok = await api.markInboxReadBatch({ bucket: activeBucket });
      if (ok) {
        await triggerRefresh();
      }
    } finally {
      setMarkingAll(false);
    }
  };

  const handleEnterThread = (item: InboxItemExt, threadId: string) => {
    if (!isRead(item) && getStatus(item) !== "pending") {
      void markSingleRead(item);
    }
    onClose();
    onOpenThread(threadId);
  };

  const remindersTabLabel = isZhCn ? "提醒" : t("inbox.reminders", "Reminders");
  const mailboxTabLabel = isZhCn ? "邮箱" : t("inbox.mailbox", "Mailbox");
  const feedbackAlwaysLabel = isZhCn ? "以后必推" : t("inbox.feedback_always", "Always Notify");
  const feedbackLessLabel = isZhCn ? "少推此类" : t("inbox.feedback_less", "Show Less");
  const runScanLabel = isZhCn ? "立即巡检" : t("inbox.run_scan", "Scan Now");
  const heartbeatSummary = scanBanner ?? snapshot.assistantHeartbeat?.lastSummary ?? null;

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
            <span style={{ fontSize: 16, fontWeight: 500, letterSpacing: "-0.015em", color: "var(--m-ink)" }}>
              {t("inbox.title", "收件箱")}
            </span>
            {totalBadgeCount > 0 && (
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
                  fontWeight: 500,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                {totalBadgeCount}
              </span>
            )}
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <button
              type="button"
              disabled={markableUnreadInBucket === 0 || markingAll}
              onClick={() => void handleMarkBucketRead()}
              className="tp-tap"
              style={{
                height: 30,
                minHeight: 30,
                padding: "0 10px",
                borderRadius: 999,
                border: "1px solid var(--m-border)",
                background: "var(--m-surface)",
                color: markableUnreadInBucket > 0 ? "var(--m-ink)" : "var(--m-ink-3)",
                fontSize: 12,
                fontWeight: 500,
                gap: 4,
                opacity: markableUnreadInBucket === 0 || markingAll ? 0.45 : 1,
              }}
            >
              <CheckCheck size={13} />
              <span>{markingAll ? t("common.loading", "处理中") : t("inbox.mark_all_read", "全部已读")}</span>
            </button>

            <button
              type="button"
              aria-label={t("screen.close", "关闭")}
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

        {/* Split Segment Bar: 提醒 & 邮箱 */}
        <div
          className="tp-hairline-b"
          style={{
            padding: "9px 16px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <div className="tp-capsule-strip" style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <button
              type="button"
              onClick={() => setActiveBucket("reminders")}
              className={`tp-capsule-pill ${activeBucket === "reminders" ? "is-active" : ""}`}
              style={{ display: "inline-flex", alignItems: "center", gap: 5, fontWeight: activeBucket === "reminders" ? 500 : 400 }}
            >
              <Bell size={12.5} strokeWidth={1.8} />
              <span>{remindersTabLabel}</span>
              {unreadRemindersCount > 0 && (
                <span className="tp-tabular" style={{ opacity: 0.8 }}>
                  · {unreadRemindersCount}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setActiveBucket("mailbox")}
              className={`tp-capsule-pill ${activeBucket === "mailbox" ? "is-active" : ""}`}
              style={{ display: "inline-flex", alignItems: "center", gap: 5, fontWeight: activeBucket === "mailbox" ? 500 : 400 }}
            >
              <Mail size={12.5} strokeWidth={1.8} />
              <span>{mailboxTabLabel}</span>
              {unreadMailboxCount > 0 && (
                <span className="tp-tabular" style={{ opacity: 0.8 }}>
                  · {unreadMailboxCount}
                </span>
              )}
            </button>
          </div>

          {activeBucket === "mailbox" && (
            <button
              type="button"
              disabled={scanningHeartbeat}
              onClick={() => void handleRunHeartbeatScan()}
              className="tp-tap"
              style={{
                height: 29,
                minHeight: 29,
                padding: "0 11px",
                borderRadius: 999,
                border: "1px solid var(--m-border)",
                background: "var(--m-surface)",
                color: "var(--m-ink)",
                fontSize: 12,
                fontWeight: 500,
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                flexShrink: 0,
                opacity: scanningHeartbeat ? 0.6 : 1,
              }}
            >
              {scanningHeartbeat ? (
                <Loader2 size={12} className="animate-spin" />
              ) : (
                <RefreshCw size={12} strokeWidth={1.8} />
              )}
              <span>{runScanLabel}</span>
            </button>
          )}
        </div>

        {/* Body */}
        <div className="tp-scroll-y" style={{ padding: "4px 0 14px" }}>
          {/* TAB 1: REMINDERS (Approvals + Invites & Alerts) */}
          {activeBucket === "reminders" && (
            <>
              {/* Pending Approvals Summary & Actionable Cards */}
              {pendingApprovals.length > 0 && (
                <div className="tp-hairline-b" style={{ padding: "12px 16px 14px", display: "flex", flexDirection: "column", gap: 10 }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <span style={{ fontSize: 12, fontWeight: 500, color: "var(--m-ink-2)" }}>
                      {t("inbox.approvals_count", "待处理审批")}
                    </span>
                    <span
                      className="tp-tabular"
                      style={{
                        fontSize: 11,
                        fontWeight: 500,
                        padding: "1px 8px",
                        borderRadius: 999,
                        background: "var(--m-capsule-bg)",
                        color: "var(--m-capsule-ink)",
                      }}
                    >
                      {pendingApprovals.length}
                    </span>
                  </div>

                  {pendingApprovals.map((item) => {
                    const isBusy = busyId === item.id;
                    return (
                      <div
                        key={item.id}
                        style={{
                          padding: "11px 12px",
                          borderRadius: 13,
                          border: "1px solid var(--m-border)",
                          background: "var(--m-card-soft)",
                          display: "flex",
                          flexDirection: "column",
                          gap: 8,
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                          <span style={{ fontSize: 11.5, fontWeight: 500, color: "var(--m-ink)" }}>
                            {item.kind === "permission"
                              ? "权限审批"
                              : item.kind === "login"
                                ? "登录授权"
                                : "定时任务异常"}
                          </span>
                          <span style={{ fontSize: 11, fontWeight: 400, color: "var(--m-ink-3)" }}>
                            {item.threadTitle}
                          </span>
                        </div>

                        <div style={{ fontSize: 13, fontWeight: 400, color: "var(--m-ink)", lineHeight: 1.45 }}>
                          {item.botName ? <span style={{ fontWeight: 500 }}>{item.botName}：</span> : null}
                          {item.summary}
                        </div>

                        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                          {item.kind === "permission" && (
                            <>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleResolveApproval(item, "approved_once")}
                                className="tp-tap"
                                style={{
                                  height: 29,
                                  minHeight: 29,
                                  padding: "0 12px",
                                  borderRadius: 999,
                                  border: "none",
                                  background: "var(--m-capsule-bg)",
                                  color: "var(--m-capsule-ink)",
                                  fontSize: 12,
                                  fontWeight: 500,
                                  opacity: isBusy ? 0.55 : 1,
                                }}
                              >
                                允许本次
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleResolveApproval(item, "approved_always")}
                                className="tp-tap"
                                style={{
                                  height: 29,
                                  minHeight: 29,
                                  padding: "0 11px",
                                  borderRadius: 999,
                                  border: "1px solid var(--m-border)",
                                  background: "var(--m-surface)",
                                  color: "var(--m-ink-2)",
                                  fontSize: 12,
                                  fontWeight: 400,
                                  opacity: isBusy ? 0.55 : 1,
                                }}
                              >
                                始终允许
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleResolveApproval(item, "denied")}
                                className="tp-tap"
                                style={{
                                  height: 29,
                                  minHeight: 29,
                                  padding: "0 10px",
                                  borderRadius: 999,
                                  border: "none",
                                  background: "transparent",
                                  color: "var(--m-ink-3)",
                                  fontSize: 12,
                                  fontWeight: 400,
                                  opacity: isBusy ? 0.55 : 1,
                                }}
                              >
                                拒绝
                              </button>
                            </>
                          )}

                          {item.kind === "login" && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleResolveApproval(item, "signed_in")}
                              className="tp-tap"
                              style={{
                                height: 29,
                                minHeight: 29,
                                padding: "0 12px",
                                borderRadius: 999,
                                border: "none",
                                background: "var(--m-capsule-bg)",
                                color: "var(--m-capsule-ink)",
                                fontSize: 12,
                                fontWeight: 500,
                              }}
                            >
                              已登录，继续
                            </button>
                          )}

                          {item.kind === "routine_error" && item.routineId && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleResolveApproval(item, "approved_once")}
                              className="tp-tap"
                              style={{
                                height: 29,
                                minHeight: 29,
                                padding: "0 12px",
                                borderRadius: 999,
                                border: "none",
                                background: "var(--m-capsule-bg)",
                                color: "var(--m-capsule-ink)",
                                fontSize: 12,
                                fontWeight: 500,
                              }}
                            >
                              立即重试
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => {
                              onClose();
                              onOpenThread(item.threadId);
                            }}
                            className="tp-tap"
                            style={{
                              marginLeft: "auto",
                              height: 29,
                              minHeight: 29,
                              padding: "0 10px",
                              borderRadius: 999,
                              border: "1px solid var(--m-border)",
                              background: "var(--m-surface)",
                              color: "var(--m-ink)",
                              fontSize: 11.5,
                              fontWeight: 500,
                              gap: 4,
                            }}
                          >
                            <span>会话</span>
                            <ArrowRight size={11} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {pendingApprovals.length === 0 && reminderItems.length === 0 ? (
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
                  <Inbox size={24} strokeWidth={1.6} />
                  <div style={{ fontSize: 13.5, fontWeight: 400 }}>{t("inbox.empty", "暂无待处理消息")}</div>
                </div>
              ) : (
                reminderItems.map((item) => {
                  const status = getStatus(item);
                  const unread = !isRead(item) || status === "pending";
                  const isBusy = busyId === item.id;

                  if (item.kind === "friend_removed" || item.kind === "group_removed") {
                    const defaultTitle =
                      item.kind === "friend_removed"
                        ? `${item.fromName} 已解除好友关系`
                        : "你已被移出群聊";
                    return (
                      <div
                        key={item.id}
                        className="tp-hairline-b"
                        onClick={() => {
                          if (!isRead(item)) void markSingleRead(item);
                        }}
                        style={{
                          padding: "13px 16px",
                          display: "flex",
                          alignItems: "flex-start",
                          gap: 11,
                          background: "var(--m-surface)",
                          cursor: !isRead(item) ? "pointer" : "default",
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
                                fontWeight: 500,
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
                            <div style={{ fontSize: 12.5, fontWeight: 400, color: "var(--m-ink-3)", marginTop: 3, lineHeight: 1.45 }}>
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
                                fontWeight: 500,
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
                                fontWeight: 400,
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

                          <div style={{ fontSize: 13, fontWeight: 400, color: "var(--m-ink-2)", marginTop: 4, lineHeight: 1.45 }}>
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
                                    fontWeight: 500,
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
                                    fontWeight: 400,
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
                                  fontWeight: 400,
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

                  // group_invite / resource_shared / system reminders
                  const matchedThreadId = resolveGroupThreadId(item);
                  const badgeLabel =
                    item.kind === "group_invite"
                      ? "群聊邀请"
                      : item.id.startsWith("hb_rem_")
                        ? "助理提醒"
                        : "提醒";

                  return (
                    <div
                      key={item.id}
                      className="tp-hairline-b"
                      onClick={() => {
                        if (!isRead(item) && status !== "pending") {
                          void markSingleRead(item);
                        }
                      }}
                      style={{
                        padding: "14px 16px",
                        display: "flex",
                        alignItems: "flex-start",
                        gap: 11,
                        background: "var(--m-surface)",
                        cursor: !isRead(item) && status !== "pending" ? "pointer" : "default",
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
                              fontSize: 13.5,
                              fontWeight: 500,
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
                              fontWeight: 400,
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

                        <div style={{ fontSize: 13.5, fontWeight: 500, color: "var(--m-ink)", marginTop: 4 }}>
                          {item.title}
                        </div>
                        {(item.summary || item.syncedSummary || item.body) && (
                          <div style={{ fontSize: 12.5, fontWeight: 400, color: "var(--m-ink-2)", marginTop: 2, lineHeight: 1.45 }}>
                            {item.summary || item.syncedSummary || item.body}
                          </div>
                        )}

                        {matchedThreadId && (
                          <div style={{ marginTop: 9 }}>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleEnterThread(item, matchedThreadId);
                              }}
                              className="tp-tap"
                              style={{
                                height: 29,
                                minHeight: 29,
                                padding: "0 12px",
                                borderRadius: 999,
                                border: "1px solid var(--m-border)",
                                background: "var(--m-surface)",
                                color: "var(--m-ink)",
                                fontSize: 12,
                                fontWeight: 500,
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
            </>
          )}

          {/* TAB 2: MAILBOX (Assistant-curated Emails & Cross-Channel Digests) */}
          {activeBucket === "mailbox" && (
            <>
              {heartbeatSummary && (
                <div
                  className="tp-hairline-b"
                  style={{
                    padding: "10px 16px",
                    background: "var(--m-card-soft)",
                    fontSize: 12,
                    fontWeight: 400,
                    color: "var(--m-ink-2)",
                    lineHeight: 1.45,
                  }}
                >
                  {heartbeatSummary}
                </div>
              )}

              {mailboxItems.length === 0 ? (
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
                  <Mail size={24} strokeWidth={1.6} />
                  <div style={{ fontSize: 13.5, fontWeight: 400 }}>
                    {t("inbox.empty", "暂无精选邮件与跨渠道摘要")}
                  </div>
                  <button
                    type="button"
                    disabled={scanningHeartbeat}
                    onClick={() => void handleRunHeartbeatScan()}
                    className="tp-tap"
                    style={{
                      marginTop: 4,
                      height: 32,
                      minHeight: 32,
                      padding: "0 14px",
                      borderRadius: 999,
                      border: "1px solid var(--m-border)",
                      background: "var(--m-surface)",
                      color: "var(--m-ink)",
                      fontSize: 12.5,
                      fontWeight: 500,
                      gap: 6,
                    }}
                  >
                    {scanningHeartbeat ? (
                      <Loader2 size={12.5} className="animate-spin" />
                    ) : (
                      <RefreshCw size={12.5} strokeWidth={1.8} />
                    )}
                    <span>{runScanLabel}</span>
                  </button>
                </div>
              ) : (
                mailboxItems.map((item) => {
                  const unread = !isRead(item);
                  const currentFeedback = getFeedback(item);
                  const matchedThreadId = resolveGroupThreadId(item);
                  const channelLabel = formatSourceChannelLabel(item.sourceChannel);

                  return (
                    <div
                      key={item.id}
                      className="tp-hairline-b"
                      onClick={() => {
                        if (unread) void markSingleRead(item);
                      }}
                      style={{
                        padding: "14px 16px",
                        display: "flex",
                        flexDirection: "column",
                        gap: 6,
                        background: "var(--m-surface)",
                        cursor: unread ? "pointer" : "default",
                      }}
                    >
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
                            fontSize: 11,
                            fontWeight: 500,
                            color: "var(--m-ink-2)",
                            border: "1px solid var(--m-border)",
                            background: "var(--m-subtle)",
                            borderRadius: 999,
                            padding: "1px 7px",
                            flexShrink: 0,
                          }}
                        >
                          {channelLabel}
                        </span>
                        <span
                          style={{
                            fontSize: 12.5,
                            fontWeight: 400,
                            color: "var(--m-ink-2)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {item.fromName}
                        </span>
                        <span
                          className="tp-tabular"
                          style={{ marginLeft: "auto", fontSize: 11, color: "var(--m-ink-3)", flexShrink: 0 }}
                        >
                          {formatShortTime(item.createdAt)}
                        </span>
                      </div>

                      <div
                        style={{
                          fontSize: 13.5,
                          fontWeight: unread ? 500 : 400,
                          color: "var(--m-ink)",
                          lineHeight: 1.4,
                        }}
                      >
                        {item.title}
                      </div>

                      {(item.summary || item.body) && (
                        <div
                          style={{
                            fontSize: 12.5,
                            fontWeight: 400,
                            color: "var(--m-ink-2)",
                            lineHeight: 1.48,
                          }}
                        >
                          {item.summary || item.body}
                        </div>
                      )}

                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          flexWrap: "wrap",
                          gap: 6,
                          marginTop: 4,
                        }}
                      >
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleFeedback(item, "always");
                          }}
                          className="tp-tap"
                          style={{
                            height: 27,
                            minHeight: 27,
                            padding: "0 10px",
                            borderRadius: 999,
                            border:
                              currentFeedback === "always"
                                ? "1px solid var(--m-ink)"
                                : "1px solid var(--m-border)",
                            background:
                              currentFeedback === "always" ? "var(--m-capsule-bg)" : "var(--m-surface)",
                            color:
                              currentFeedback === "always" ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                            fontSize: 11.5,
                            fontWeight: currentFeedback === "always" ? 500 : 400,
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 4,
                          }}
                        >
                          <ThumbsUp size={11} strokeWidth={1.8} />
                          <span>{feedbackAlwaysLabel}</span>
                        </button>

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleFeedback(item, "less");
                          }}
                          className="tp-tap"
                          style={{
                            height: 27,
                            minHeight: 27,
                            padding: "0 10px",
                            borderRadius: 999,
                            border:
                              currentFeedback === "less"
                                ? "1px solid var(--m-ink)"
                                : "1px solid var(--m-border)",
                            background:
                              currentFeedback === "less" ? "var(--m-capsule-bg)" : "var(--m-surface)",
                            color:
                              currentFeedback === "less" ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                            fontSize: 11.5,
                            fontWeight: currentFeedback === "less" ? 500 : 400,
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 4,
                          }}
                        >
                          <ThumbsDown size={11} strokeWidth={1.8} />
                          <span>{feedbackLessLabel}</span>
                        </button>

                        {matchedThreadId && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleEnterThread(item, matchedThreadId);
                            }}
                            className="tp-tap"
                            style={{
                              marginLeft: "auto",
                              height: 27,
                              minHeight: 27,
                              padding: "0 10px",
                              borderRadius: 999,
                              border: "1px solid var(--m-border)",
                              background: "var(--m-surface)",
                              color: "var(--m-ink)",
                              fontSize: 11.5,
                              fontWeight: 500,
                              gap: 4,
                            }}
                          >
                            <span>会话</span>
                            <ArrowRight size={11} />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
