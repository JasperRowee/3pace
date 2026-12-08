import React, { useEffect, useMemo, useRef, useState } from "react";
import type {
  ActionCardPayload,
  AppBootstrapSnapshot,
  InboxItem,
  NeedsYouItem,
} from "@3pace/shared";
import { PersonAvatar } from "@3pace/ui";
import {
  AlertTriangle,
  ArrowRight,
  Bell,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  Inbox,
  Loader2,
  Mail,
  RefreshCw,
  Reply,
  ThumbsDown,
  ThumbsUp,
  Users,
  X,
} from "lucide-react";
import { resolveAuthedMediaUrl, type MobileApiClient } from "../api.ts";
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
  onOpenTeam?: (projectId?: string | null) => void;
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

const ACTIONABLE_REMINDER_KINDS = new Set<string>([
  "approval",
  "action_card",
  "friend_request",
  "group_invite",
  "project_invite",
  "script_routine_alert",
]);

const EMAIL_MAILBOX_CHANNELS = new Set<string>([
  "gmail",
  "email",
  "mail",
  "imap",
  "outlook",
]);

const NON_EMAIL_CHANNELS = new Set<string>([
  "internal",
  "wechat",
  "whatsapp",
  "telegram",
  "imessage",
  "slack",
  "discord",
]);

export function resolveMobileInboxBucket(item: InboxItemExt): InboxBucket | null {
  const kindStr = String(item.kind ?? "").toLowerCase();
  if (ACTIONABLE_REMINDER_KINDS.has(kindStr)) return "reminders";

  const ch = String(item.sourceChannel ?? "").toLowerCase();
  if (EMAIL_MAILBOX_CHANNELS.has(ch)) return "mailbox";
  if (NON_EMAIL_CHANNELS.has(ch)) return null;
  if (
    item.id.startsWith("hb_grp_") ||
    item.id.startsWith("hb_imsg_") ||
    item.id.startsWith("hb_ext_")
  ) {
    return null;
  }
  if (
    item.id.startsWith("hb_mail_") ||
    item.id.startsWith("mail_") ||
    item.id.startsWith("email_")
  ) {
    return "mailbox";
  }
  if (item.bucket === "mailbox") return "mailbox";
  return null;
}

function formatSourceChannelLabel(channel?: InboxItem["sourceChannel"]): string {
  switch (String(channel ?? "").toLowerCase()) {
    case "gmail":
      return "Gmail";
    case "outlook":
      return "Outlook";
    case "feishu":
      return "飞书邮件";
    case "lark":
      return "Lark 邮件";
    case "email":
    case "mail":
    case "imap":
      return "邮件";
    default:
      return "邮件摘要";
  }
}

export function InboxSheet({
  snapshot,
  api,
  cardStatusOverrides = {},
  onResolveCardLocal,
  onOpenThread,
  onOpenTeam,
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
  const [showMutedMailbox, setShowMutedMailbox] = useState(false);
  const [replyOpenId, setReplyOpenId] = useState<string | null>(null);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [replySubmittingId, setReplySubmittingId] = useState<string | null>(null);
  const [replyErrors, setReplyErrors] = useState<Record<string, string>>({});
  const autoReadFiredRef = useRef(false);

  const triggerRefresh = async () => {
    try {
      await onRefresh?.();
      await (api as ApiWithOptionalRefresh).refresh?.();
    } catch {
      // Ignore refresh errors; SSE will sync
    }
  };

  // Auto-mark all read as soon as Inbox opens so the unread badge clears immediately
  // (pending approvals and pending invites stay visible)
  useEffect(() => {
    if (autoReadFiredRef.current) return;
    autoReadFiredRef.current = true;
    const raw = (snapshot.inbox ?? []) as InboxItemExt[];
    const unreadNonPendingIds: Record<string, boolean> = {};
    for (const item of raw) {
      if (!item.read && item.status !== "pending") {
        unreadNonPendingIds[item.id] = true;
      }
    }
    if (Object.keys(unreadNonPendingIds).length > 0) {
      setLocalRead((prev) => ({ ...prev, ...unreadNonPendingIds }));
    }
    void api
      .markInboxReadBatch({ bucket: "all" })
      .then(() => triggerRefresh())
      .catch(() => {
        // Ignore transient errors
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const allItems = useMemo<InboxItemExt[]>(() => {
    const raw = (snapshot.inbox ?? []) as InboxItemExt[];
    return [...raw].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  }, [snapshot.inbox]);

  const getStatus = (item: InboxItemExt): InboxItem["status"] => localStatus[item.id] ?? item.status;
  const isRead = (item: InboxItemExt): boolean => localRead[item.id] === true || item.read;
  const getFeedback = (item: InboxItemExt): "always" | "less" | null =>
    localFeedback[item.id] ?? item.feedback ?? null;

  const actionCardById = useMemo(() => {
    const map = new Map<string, ActionCardPayload>();
    for (const msgs of Object.values(snapshot.messagesByThread ?? {})) {
      for (const m of msgs) {
        if (m.actionCard?.id) {
          map.set(m.actionCard.id, m.actionCard);
        }
      }
    }
    return map;
  }, [snapshot.messagesByThread]);

  const pendingApprovals = useMemo<NeedsYouItem[]>(() => {
    return (snapshot.needsYou ?? []).filter((n) => {
      if (localResolvedNeedsYou[n.id]) return false;
      if (n.actionCardId && cardStatusOverrides[n.actionCardId]) return false;
      return (
        n.kind === "permission" ||
        n.kind === "approval" ||
        n.kind === "login" ||
        n.kind === "remote_control"
      );
    });
  }, [snapshot.needsYou, cardStatusOverrides, localResolvedNeedsYou]);

  const activeApprovalCardIds = useMemo(
    () => new Set(pendingApprovals.map((n) => n.actionCardId).filter((x): x is string => Boolean(x))),
    [pendingApprovals],
  );

  const reminderItems = useMemo(() => {
    return allItems.filter((item) => {
      if (resolveMobileInboxBucket(item) !== "reminders") return false;
      // Avoid duplicating action cards already rendered in the actionable approvals section
      if (item.id.startsWith("hb_rem_card_")) {
        const cardId = item.id.slice("hb_rem_card_".length);
        if (activeApprovalCardIds.has(cardId)) return false;
      }
      return true;
    });
  }, [allItems, activeApprovalCardIds]);

  const mailboxItems = useMemo(
    () => allItems.filter((item) => resolveMobileInboxBucket(item) === "mailbox"),
    [allItems],
  );

  const activeMailboxItems = useMemo(
    () => mailboxItems.filter((item) => getFeedback(item) !== "less"),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mailboxItems, localFeedback],
  );

  const mutedMailboxItems = useMemo(
    () => mailboxItems.filter((item) => getFeedback(item) === "less"),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mailboxItems, localFeedback],
  );

  const unreadRemindersCount = useMemo(() => {
    const inboxPendingOrUnread = reminderItems.filter((i) => !isRead(i) || getStatus(i) === "pending").length;
    return pendingApprovals.length + inboxPendingOrUnread;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reminderItems, pendingApprovals.length, localStatus, localRead]);

  const unreadMailboxCount = useMemo(
    () => activeMailboxItems.filter((i) => !isRead(i)).length,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeMailboxItems, localRead],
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
      let ok = false;
      if (item.kind === "remote_control" && item.remoteSessionId) {
        const res = await api.respondIncomingRemoteSession(
          item.remoteSessionId,
          decision === "denied" ? "deny" : "approve",
        );
        ok = res.ok;
      } else if (item.actionCardId) {
        ok = await api.resolveActionCard(item.actionCardId, decision);
      } else if (item.taskLineId) {
        const res =
          decision === "denied"
            ? await api.cancelTaskCard(item.taskLineId)
            : await api.approveTaskCard(item.taskLineId);
        ok = res.ok;
      } else if (item.routineId) {
        ok = await api.runRoutine(item.routineId);
      }
      if (ok) {
        if (item.actionCardId) {
          onResolveCardLocal?.(item.actionCardId, decision);
        }
        setLocalResolvedNeedsYou((prev) => ({ ...prev, [item.id]: true }));
        await triggerRefresh();
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleFeedback = async (item: InboxItemExt, feedback: "always" | "less") => {
    const key = `${item.id}:${feedback}`;
    if (feedbackBusyKey === key) return;
    setFeedbackBusyKey(key);

    const normalizeMatchKey = (value?: string | null): string =>
      String(value ?? "").trim().toLowerCase();

    if (feedback === "less") {
      const targetFrom = normalizeMatchKey(item.fromName);
      const targetTitle = normalizeMatchKey(item.title);
      const matchedIds = new Set<string>([item.id]);
      for (const candidate of mailboxItems) {
        const candidateFrom = normalizeMatchKey(candidate.fromName);
        const candidateTitle = normalizeMatchKey(candidate.title);
        if (
          (targetFrom && candidateFrom === targetFrom) ||
          (targetTitle && candidateTitle === targetTitle)
        ) {
          matchedIds.add(candidate.id);
        }
      }
      setLocalFeedback((prev) => {
        const next = { ...prev };
        for (const id of matchedIds) {
          next[id] = "less";
        }
        return next;
      });
      const unreadMatchedIds = Array.from(matchedIds).filter((id) => {
        const target = mailboxItems.find((m) => m.id === id) ?? (id === item.id ? item : undefined);
        return target ? !isRead(target) : false;
      });
      if (unreadMatchedIds.length > 0) {
        setLocalRead((prev) => {
          const next = { ...prev };
          for (const id of unreadMatchedIds) {
            next[id] = true;
          }
          return next;
        });
        void api.markInboxReadBatch({ ids: unreadMatchedIds });
      }
    } else {
      setLocalFeedback((prev) => ({ ...prev, [item.id]: feedback }));
      if (!isRead(item)) {
        setLocalRead((prev) => ({ ...prev, [item.id]: true }));
        void api.markInboxReadBatch({ ids: [item.id] });
      }
    }

    try {
      await api.submitInboxFeedback(item.id, feedback);
      await triggerRefresh();
    } catch {
      // Keep optimistic state; SSE/refresh will reconcile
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

  const handleSubmitEmailReply = async (item: InboxItemExt) => {
    const text = (replyDrafts[item.id] ?? "").trim();
    if (!text || replySubmittingId === item.id) return;
    setReplySubmittingId(item.id);
    setReplyErrors((prev) => {
      if (!prev[item.id]) return prev;
      const next = { ...prev };
      delete next[item.id];
      return next;
    });
    try {
      const res = await api.replyToInboxEmail(item.id, text);
      if (res.ok) {
        setReplyDrafts((prev) => ({ ...prev, [item.id]: "" }));
        setReplyOpenId((cur) => (cur === item.id ? null : cur));
        if (!isRead(item)) {
          void markSingleRead(item);
        }
        if (res.threadId) {
          onClose();
          onOpenThread(res.threadId);
        } else {
          await triggerRefresh();
        }
      } else {
        setReplyErrors((prev) => ({
          ...prev,
          [item.id]: res.error || (isZhCn ? "起草回复失败" : "Failed to draft reply"),
        }));
      }
    } catch {
      setReplyErrors((prev) => ({
        ...prev,
        [item.id]: isZhCn ? "网络错误，请重试" : "Network error",
      }));
    } finally {
      setReplySubmittingId((cur) => (cur === item.id ? null : cur));
    }
  };

  const renderEmailReplyComposer = (item: InboxItemExt) => {
    if (replyOpenId !== item.id) return null;
    const draft = replyDrafts[item.id] ?? "";
    const isSubmitting = replySubmittingId === item.id;
    const errMsg = replyErrors[item.id];
    return (
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          marginTop: 6,
          display: "flex",
          flexDirection: "column",
          gap: 6,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <input
            type="text"
            value={draft}
            disabled={isSubmitting}
            placeholder={isZhCn ? "输入回复要点…" : "Enter reply points…"}
            onChange={(e) => {
              const val = e.target.value;
              setReplyDrafts((prev) => ({ ...prev, [item.id]: val }));
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void handleSubmitEmailReply(item);
              }
            }}
            style={{
              flex: 1,
              minWidth: 0,
              height: 32,
              padding: "0 10px",
              borderRadius: 10,
              border: "1px solid var(--m-border)",
              background: "var(--m-card-soft)",
              color: "var(--m-ink)",
              fontSize: 12.5,
              outline: "none",
            }}
          />
          <button
            type="button"
            disabled={isSubmitting || !draft.trim()}
            onClick={() => void handleSubmitEmailReply(item)}
            className="tp-tap"
            style={{
              height: 32,
              minHeight: 32,
              padding: "0 11px",
              borderRadius: 10,
              border: "none",
              background: "var(--m-capsule-bg)",
              color: "var(--m-capsule-ink)",
              fontSize: 12,
              fontWeight: 500,
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              flexShrink: 0,
              opacity: isSubmitting || !draft.trim() ? 0.5 : 1,
            }}
          >
            {isSubmitting && <Loader2 size={11.5} className="animate-spin" />}
            <span>{isZhCn ? "发给 Celine 起草" : "Draft with Celine"}</span>
          </button>
        </div>
        {errMsg && (
          <div style={{ fontSize: 11.5, color: "#DC2626" }}>
            {errMsg}
          </div>
        )}
      </div>
    );
  };

  const remindersTabLabel = isZhCn ? "提醒" : t("inbox.reminders", "Reminders");
  const mailboxTabLabel = isZhCn ? "邮箱" : t("inbox.mailbox", "Mailbox");
  const feedbackAlwaysLabel = isZhCn ? "以后必推" : t("inbox.feedback_always", "Always Notify");
  const feedbackLessLabel = isZhCn ? "不再推送" : t("inbox.feedback_less", "Stop Pushing");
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
                    const linkedCard = item.actionCardId ? actionCardById.get(item.actionCardId) : undefined;
                    const requiredApprovals = linkedCard?.requiredApprovals ?? 1;
                    const approvedCount = linkedCard?.approvals?.length ?? 0;
                    const showMultisig = requiredApprovals > 1;
                    const localActorIds = new Set(
                      [snapshot.me.id, snapshot.me.irohNodeId].filter((v): v is string => Boolean(v)),
                    );
                    const isEligibleApprover =
                      !linkedCard?.eligibleApproverIds ||
                      linkedCard.eligibleApproverIds.length === 0 ||
                      linkedCard.eligibleApproverIds.some((id) => localActorIds.has(id));
                    const hasLocalApproved = Boolean(
                      linkedCard?.approvals?.some((a) => localActorIds.has(a.actorId)),
                    );
                    return (
                      <div
                        key={item.id}
                        style={{
                          padding: "11px 12px",
                          borderRadius: 13,
                          border: "0.5px solid var(--edge-hairline)",
                          background: "var(--bg-elevated)",
                          display: "flex",
                          flexDirection: "column",
                          gap: 8,
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                            <span style={{ fontSize: 11.5, fontWeight: 500, color: "var(--m-ink)" }}>
                              {item.kind === "permission"
                                ? "权限审批"
                                : item.kind === "approval"
                                  ? "团队审批"
                                  : item.kind === "remote_control"
                                    ? "远程控制审批"
                                    : "登录授权"}
                            </span>
                            {showMultisig && (
                              <span
                                className="tp-tabular"
                                style={{
                                  fontSize: 10.5,
                                  fontWeight: 500,
                                  padding: "1px 7px",
                                  borderRadius: 999,
                                  border: "1px solid var(--m-border)",
                                  background: "var(--m-surface)",
                                  color: "var(--m-ink-2)",
                                  flexShrink: 0,
                                }}
                              >
                                已同意 {approvedCount} / {requiredApprovals}
                              </span>
                            )}
                          </div>
                          <span style={{ fontSize: 11, fontWeight: 400, color: "var(--m-ink-3)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {item.threadTitle}
                          </span>
                        </div>

                        <div style={{ fontSize: 13, fontWeight: 400, color: "var(--m-ink)", lineHeight: 1.45 }}>
                          {item.botName ? <span style={{ fontWeight: 500 }}>{item.botName}：</span> : null}
                          {item.summary}
                        </div>

                        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                          {!isEligibleApprover ? (
                            <span style={{ fontSize: 12, fontWeight: 400, color: "var(--m-ink-3)" }}>
                              等待有权限成员审批
                            </span>
                          ) : showMultisig && hasLocalApproved ? (
                            <span className="tp-tabular" style={{ fontSize: 12, fontWeight: 400, color: "var(--m-ink-3)" }}>
                              你已同意（{approvedCount} / {requiredApprovals}），等待其他有权限成员审批
                            </span>
                          ) : (item.kind === "permission" || item.kind === "approval" || item.kind === "remote_control") && (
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
                                {item.kind === "approval" || item.kind === "remote_control" ? "同意" : "允许本次"}
                              </button>
                              {item.kind === "permission" && (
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
                              )}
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

                          {isEligibleApprover && !(showMultisig && hasLocalApproved) && item.kind === "login" && (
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
                        <PersonAvatar name={item.fromName} avatarUrl={resolveAuthedMediaUrl(item.fromAvatarUrl, api.baseUrl)} size={36} />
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

                  if (item.kind === "script_routine_alert") {
                    const alertThreadId =
                      item.threadId ||
                      (typeof item.metadata?.threadId === "string" && item.metadata.threadId.trim()
                        ? item.metadata.threadId.trim()
                        : null);
                    const detailText = item.summary || item.syncedSummary || item.body;
                    const isAlertLessBusy = feedbackBusyKey === `${item.id}:less`;
                    const isAlertMuted = getFeedback(item) === "less";
                    return (
                      <div
                        key={item.id}
                        className="tp-hairline-b"
                        onClick={() => {
                          if (!isRead(item)) void markSingleRead(item);
                        }}
                        style={{
                          padding: "14px 16px",
                          display: "flex",
                          alignItems: "flex-start",
                          gap: 11,
                          background: "var(--m-surface)",
                          cursor: !isRead(item) ? "pointer" : "default",
                        }}
                      >
                        <div
                          style={{
                            width: 36,
                            height: 36,
                            borderRadius: 999,
                            border: "1px solid var(--m-border)",
                            background: "var(--m-subtle)",
                            color: "var(--m-ink)",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            flexShrink: 0,
                          }}
                        >
                          <AlertTriangle size={16} strokeWidth={1.8} />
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
                                color: "var(--m-ink)",
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                              }}
                            >
                              {item.fromName || (isZhCn ? "脚本例程" : "Script Routine")}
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
                              {isZhCn ? "脚本告警" : "Routine Alert"}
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
                              fontWeight: 500,
                              color: "var(--m-ink)",
                              marginTop: 4,
                              lineHeight: 1.4,
                            }}
                          >
                            {item.title}
                          </div>

                          {detailText && (
                            <div
                              style={{
                                fontSize: 12.5,
                                fontWeight: 400,
                                color: "var(--m-ink-2)",
                                marginTop: 3,
                                lineHeight: 1.48,
                                whiteSpace: "pre-wrap",
                              }}
                            >
                              {detailText}
                            </div>
                          )}

                          <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8, marginTop: 10 }}>
                            {alertThreadId && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleEnterThread(item, alertThreadId);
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
                                  display: "inline-flex",
                                  alignItems: "center",
                                  gap: 5,
                                }}
                              >
                                <span>{isZhCn ? "查看会话" : "View Thread"}</span>
                                <ArrowRight size={12} />
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={isAlertLessBusy || isAlertMuted}
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleFeedback(item, "less");
                              }}
                              className="tp-tap"
                              style={{
                                height: 29,
                                minHeight: 29,
                                padding: "0 11px",
                                borderRadius: 999,
                                border: "1px solid var(--m-border)",
                                background: isAlertMuted ? "var(--m-subtle)" : "var(--m-surface)",
                                color: isAlertMuted ? "var(--m-ink-3)" : "var(--m-ink-2)",
                                fontSize: 12,
                                fontWeight: 400,
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 4,
                                opacity: isAlertLessBusy || isAlertMuted ? 0.6 : 1,
                              }}
                            >
                              <ThumbsDown size={11.5} strokeWidth={1.8} />
                              <span>{isAlertMuted ? (isZhCn ? "已设不再推送" : "Muted") : feedbackLessLabel}</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  }

                  // project_invite / group_invite / actionable approvals
                  const kindStr = String(item.kind ?? "").toLowerCase();
                  const isProjectInvite = kindStr === "project_invite";
                  const isGroupInvite = kindStr === "group_invite";
                  const matchedThreadId = isGroupInvite ? resolveGroupThreadId(item) : null;
                  const badgeLabel = isProjectInvite
                    ? "团队邀请"
                    : isGroupInvite
                      ? "群聊邀请"
                      : "待审批";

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
                      <PersonAvatar name={item.fromName} avatarUrl={resolveAuthedMediaUrl(item.fromAvatarUrl, api.baseUrl)} size={36} />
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

                        <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8, marginTop: 10 }}>
                          {status === "pending" ? (
                            <>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void respondItem(item, "accept");
                                }}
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
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void respondItem(item, "ignore");
                                }}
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
                          ) : status === "accepted" ? (
                            <>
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
                                <Check size={12} />
                                <span>已接受</span>
                              </span>
                              {isProjectInvite ? (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (!isRead(item)) void markSingleRead(item);
                                    onClose();
                                    onOpenTeam?.(item.projectId ?? null);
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
                                  <Users size={12} />
                                  <span>查看团队</span>
                                  <ArrowRight size={11.5} />
                                </button>
                              ) : matchedThreadId ? (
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
                                  <span>进入群聊</span>
                                  <ArrowRight size={12} />
                                </button>
                              ) : null}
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
                              <span>{status === "ignored" ? "已忽略" : "已处理"}</span>
                            </span>
                          )}
                        </div>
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
                    {t("inbox.mailbox_empty", "暂无邮件与摘要")}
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
                <>
                  {activeMailboxItems.length === 0 ? (
                    <div
                      className="tp-hairline-b"
                      style={{
                        padding: "32px 24px",
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "center",
                        gap: 8,
                        color: "var(--m-ink-3)",
                        textAlign: "center",
                      }}
                    >
                      <Mail size={20} strokeWidth={1.6} />
                      <div style={{ fontSize: 13, fontWeight: 400 }}>
                        {isZhCn ? "暂无待看邮件" : "No active emails"}
                      </div>
                    </div>
                  ) : (
                    activeMailboxItems.map((item) => {
                      const unread = !isRead(item);
                      const currentFeedback = getFeedback(item);
                      const matchedThreadId = resolveGroupThreadId(item);
                      const channelLabel = formatSourceChannelLabel(item.sourceChannel);
                      const isAlwaysBusy = feedbackBusyKey === `${item.id}:always`;
                      const isLessBusy = feedbackBusyKey === `${item.id}:less`;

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
                              disabled={isAlwaysBusy}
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
                                opacity: isAlwaysBusy ? 0.6 : 1,
                              }}
                            >
                              <ThumbsUp size={11} strokeWidth={1.8} />
                              <span>{feedbackAlwaysLabel}</span>
                            </button>

                            <button
                              type="button"
                              disabled={isLessBusy}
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
                                border: "1px solid var(--m-border)",
                                background: "var(--m-surface)",
                                color: "var(--m-ink-2)",
                                fontSize: 11.5,
                                fontWeight: 400,
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 4,
                                opacity: isLessBusy ? 0.6 : 1,
                              }}
                            >
                              <ThumbsDown size={11} strokeWidth={1.8} />
                              <span>{feedbackLessLabel}</span>
                            </button>

                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setReplyOpenId((cur) => (cur === item.id ? null : item.id));
                              }}
                              className="tp-tap"
                              style={{
                                height: 27,
                                minHeight: 27,
                                padding: "0 10px",
                                borderRadius: 999,
                                border:
                                  replyOpenId === item.id
                                    ? "1px solid var(--m-ink)"
                                    : "1px solid var(--m-border)",
                                background:
                                  replyOpenId === item.id ? "var(--m-capsule-bg)" : "var(--m-surface)",
                                color:
                                  replyOpenId === item.id ? "var(--m-capsule-ink)" : "var(--m-ink)",
                                fontSize: 11.5,
                                fontWeight: 500,
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 4,
                              }}
                            >
                              <Reply size={11} strokeWidth={1.8} />
                              <span>{isZhCn ? "回复" : "Reply"}</span>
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
                          {renderEmailReplyComposer(item)}
                        </div>
                      );
                    })
                  )}

                  {mutedMailboxItems.length > 0 && (
                    <div style={{ marginTop: 4 }}>
                      <button
                        type="button"
                        onClick={() => setShowMutedMailbox((prev) => !prev)}
                        className="tp-hairline-b"
                        style={{
                          width: "100%",
                          padding: "11px 16px",
                          borderTop: "none",
                          borderLeft: "none",
                          borderRight: "none",
                          background: "var(--m-card-soft)",
                          color: "var(--m-ink-3)",
                          fontSize: 12,
                          fontWeight: 500,
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          cursor: "pointer",
                          textAlign: "left",
                        }}
                      >
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                          {showMutedMailbox ? (
                            <ChevronDown size={14} strokeWidth={1.8} />
                          ) : (
                            <ChevronRight size={14} strokeWidth={1.8} />
                          )}
                          <span>
                            {isZhCn
                              ? `已设为不再推送（${mutedMailboxItems.length}）`
                              : `Muted (${mutedMailboxItems.length})`}
                          </span>
                        </span>
                      </button>

                      {showMutedMailbox &&
                        mutedMailboxItems.map((item) => {
                          const matchedThreadId = resolveGroupThreadId(item);
                          const channelLabel = formatSourceChannelLabel(item.sourceChannel);
                          const isAlwaysBusy = feedbackBusyKey === `${item.id}:always`;

                          return (
                            <div
                              key={item.id}
                              className="tp-hairline-b"
                              style={{
                                padding: "12px 16px",
                                display: "flex",
                                flexDirection: "column",
                                gap: 5,
                                background: "var(--m-card-soft)",
                                opacity: 0.85,
                              }}
                            >
                              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                <span
                                  style={{
                                    fontSize: 11,
                                    fontWeight: 500,
                                    color: "var(--m-ink-3)",
                                    border: "1px solid var(--m-border)",
                                    background: "var(--m-surface)",
                                    borderRadius: 999,
                                    padding: "1px 7px",
                                    flexShrink: 0,
                                  }}
                                >
                                  {channelLabel}
                                </span>
                                <span
                                  style={{
                                    fontSize: 12,
                                    fontWeight: 400,
                                    color: "var(--m-ink-3)",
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
                                  fontSize: 13,
                                  fontWeight: 400,
                                  color: "var(--m-ink-2)",
                                  lineHeight: 1.4,
                                }}
                              >
                                {item.title}
                              </div>

                              {(item.summary || item.body) && (
                                <div
                                  style={{
                                    fontSize: 12,
                                    fontWeight: 400,
                                    color: "var(--m-ink-3)",
                                    lineHeight: 1.45,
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
                                  disabled={isAlwaysBusy}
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
                                    border: "1px solid var(--m-border)",
                                    background: "var(--m-surface)",
                                    color: "var(--m-ink)",
                                    fontSize: 11.5,
                                    fontWeight: 500,
                                    display: "inline-flex",
                                    alignItems: "center",
                                    gap: 4,
                                    opacity: isAlwaysBusy ? 0.6 : 1,
                                  }}
                                >
                                  <ThumbsUp size={11} strokeWidth={1.8} />
                                  <span>{feedbackAlwaysLabel}</span>
                                </button>

                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setReplyOpenId((cur) => (cur === item.id ? null : item.id));
                                  }}
                                  className="tp-tap"
                                  style={{
                                    height: 27,
                                    minHeight: 27,
                                    padding: "0 10px",
                                    borderRadius: 999,
                                    border:
                                      replyOpenId === item.id
                                        ? "1px solid var(--m-ink)"
                                        : "1px solid var(--m-border)",
                                    background:
                                      replyOpenId === item.id ? "var(--m-capsule-bg)" : "var(--m-surface)",
                                    color:
                                      replyOpenId === item.id ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                                    fontSize: 11.5,
                                    fontWeight: 500,
                                    display: "inline-flex",
                                    alignItems: "center",
                                    gap: 4,
                                  }}
                                >
                                  <Reply size={11} strokeWidth={1.8} />
                                  <span>{isZhCn ? "回复" : "Reply"}</span>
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
                                      color: "var(--m-ink-2)",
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
                              {renderEmailReplyComposer(item)}
                            </div>
                          );
                        })}
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
