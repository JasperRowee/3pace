import type { AppBootstrapSnapshot, NeedsYouItem } from "@3pace/shared";
import { Button, PersonAvatar, cn } from "@3pace/ui";
import {
  AlertTriangle,
  ArrowRight,
  Bell,
  BellOff,
  BellRing,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  Mail,
  Monitor,
  RefreshCw,
  Reply,
  ShieldCheck,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { EmptyState, PageHeader } from "../components/Page.tsx";
import { desktopApi, type InboxItemClient } from "../lib/api.ts";
import { useAppState } from "../state/AppStateContext.tsx";
import { useI18n } from "../state/I18nContext.tsx";

type InboxBucketTab = "reminders" | "mailbox";

type ExtendedInboxKind =
  | InboxItemClient["kind"]
  | "project_invite"
  | "email"
  | "script_routine_alert";

type ExtendedInboxItem = Omit<InboxItemClient, "kind" | "sourceChannel" | "status"> & {
  kind: ExtendedInboxKind;
  status?: InboxItemClient["status"] | "info";
  sourceChannel?: InboxItemClient["sourceChannel"] | "email" | "mail" | "outlook" | "imap";
  projectId?: string;
  title?: string;
  body?: string;
  syncedSummary?: string;
  metadata?: Record<string, unknown>;
};

type ExtendedNeedsYouItem = NeedsYouItem & {
  requiredApprovals?: number;
  approvedCount?: number;
  approvedBy?: string[];
};

type SnapshotWithInbox = AppBootstrapSnapshot & {
  inbox?: ExtendedInboxItem[];
};

const EMAIL_SOURCE_CHANNELS = new Set(["gmail", "email", "mail", "outlook", "imap", "feishu", "lark"]);

const SOURCE_CHANNEL_LABELS: Record<string, string> = {
  gmail: "Gmail",
  email: "邮箱",
  mail: "邮箱",
  outlook: "Outlook",
  imap: "邮箱",
  feishu: "飞书邮箱",
  lark: "Lark 邮箱",
  imessage: "iMessage",
  wechat: "微信",
  whatsapp: "WhatsApp",
  telegram: "Telegram",
  slack: "Slack",
  discord: "Discord",
  internal: "站内",
};

function isProjectInviteItem(item: ExtendedInboxItem): boolean {
  if (item.kind === "project_invite") return true;
  if (
    item.kind === "group_invite" &&
    !item.groupId &&
    Boolean(item.projectId || item.projectName || item.resourceKind === "project")
  ) {
    return true;
  }
  return false;
}

function isReminderCoreItem(item: ExtendedInboxItem): boolean {
  if (
    item.kind === "friend_request" ||
    item.kind === "group_invite" ||
    item.kind === "project_invite" ||
    item.kind === "script_routine_alert"
  ) {
    return true;
  }
  if (item.kind === "resource_shared") {
    const ch = item.sourceChannel?.toLowerCase();
    const isMailChannel = Boolean(ch && EMAIL_SOURCE_CHANNELS.has(ch));
    return !isMailChannel && item.bucket !== "mailbox";
  }
  return false;
}

function isEmailMailboxItem(item: ExtendedInboxItem): boolean {
  if (isReminderCoreItem(item)) return false;
  if (item.kind === "email") return true;
  const ch = item.sourceChannel?.toLowerCase();
  if (ch) {
    return EMAIL_SOURCE_CHANNELS.has(ch);
  }
  return item.bucket === "mailbox";
}

function formatSourceChannel(channel?: string): string {
  if (!channel) return "邮箱";
  return SOURCE_CHANNEL_LABELS[channel.toLowerCase()] ?? channel;
}

function formatRelativeTime(ts: number): string {
  if (!ts) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "刚刚";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${mm}-${dd}`;
}

export function InboxView() {
  const {
    snapshot,
    refreshSnapshot,
    openThread,
    setActiveSection,
  } = useAppState();
  const { locale, t } = useI18n();
  const isZh = locale === "zh-CN";

  const [activeTab, setActiveTab] = useState<InboxBucketTab>("reminders");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [markingAll, setMarkingAll] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanNotice, setScanNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [dismissedNeedsYouIds, setDismissedNeedsYouIds] = useState<Record<string, boolean>>({});
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [optimisticReadIds, setOptimisticReadIds] = useState<Record<string, boolean>>({});
  const [feedbackBusyId, setFeedbackBusyId] = useState<string | null>(null);
  const [optimisticFeedback, setOptimisticFeedback] = useState<Record<string, "always" | "less">>({});
  const [showMutedDrawer, setShowMutedDrawer] = useState(false);
  const [replyOpenId, setReplyOpenId] = useState<string | null>(null);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [replyBusyId, setReplyBusyId] = useState<string | null>(null);
  const [replyResultNotice, setReplyResultNotice] = useState<{ itemId: string; threadId?: string } | null>(null);
  const didInitialAutoMarkRef = useRef(false);
  const autoMarkedIdsRef = useRef<Set<string>>(new Set());
  const autoMarkingRef = useRef(false);

  const rawInbox = useMemo<ExtendedInboxItem[]>(() => {
    const list = (snapshot as SnapshotWithInbox).inbox ?? [];
    return [...list].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  }, [snapshot]);

  // Auto-mark all inbox items read on entering Inbox, and whenever new unread non-pending items arrive
  useEffect(() => {
    const unreadNonPendingIds = rawInbox
      .filter((item) => !item.read && item.status !== "pending" && !autoMarkedIdsRef.current.has(item.id))
      .map((item) => item.id);

    const shouldInitialMark = !didInitialAutoMarkRef.current;
    if (!shouldInitialMark && unreadNonPendingIds.length === 0) return;
    if (autoMarkingRef.current) return;

    didInitialAutoMarkRef.current = true;
    autoMarkingRef.current = true;
    for (const id of unreadNonPendingIds) {
      autoMarkedIdsRef.current.add(id);
    }

    if (unreadNonPendingIds.length > 0) {
      setOptimisticReadIds((prev) => {
        const next = { ...prev };
        for (const id of unreadNonPendingIds) next[id] = true;
        return next;
      });
    }

    void desktopApi
      .markInboxRead({ bucket: "all" })
      .then((ok) => {
        if (ok) void refreshSnapshot();
      })
      .finally(() => {
        autoMarkingRef.current = false;
      });
  }, [rawInbox, refreshSnapshot]);

  const reminderItems = useMemo(
    () => rawInbox.filter((item) => isReminderCoreItem(item)),
    [rawInbox],
  );

  const mailboxItems = useMemo(
    () => rawInbox.filter((item) => isEmailMailboxItem(item)),
    [rawInbox],
  );

  const activeMailboxItems = useMemo(
    () =>
      mailboxItems.filter((item) => {
        const fb = optimisticFeedback[item.id] ?? item.feedback ?? null;
        return fb !== "less";
      }),
    [mailboxItems, optimisticFeedback],
  );

  const mutedMailboxItems = useMemo(
    () =>
      mailboxItems.filter((item) => {
        const fb = optimisticFeedback[item.id] ?? item.feedback ?? null;
        return fb === "less";
      }),
    [mailboxItems, optimisticFeedback],
  );

  const allNeedsYou = useMemo<ExtendedNeedsYouItem[]>(() => {
    return ([...(snapshot.needsYou ?? [])] as ExtendedNeedsYouItem[])
      .filter((item) => !dismissedNeedsYouIds[item.id])
      .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  }, [snapshot.needsYou, dismissedNeedsYouIds]);

  const isItemUnread = (item: ExtendedInboxItem): boolean => {
    if (optimisticReadIds[item.id]) return false;
    return !item.read || item.status === "pending";
  };

  const pendingApprovalsCount = allNeedsYou.length;

  const pendingInvitesCount = useMemo(
    () =>
      reminderItems.filter(
        (item) =>
          (item.kind === "friend_request" ||
            item.kind === "group_invite" ||
            item.kind === "project_invite") &&
          item.status === "pending",
      ).length,
    [reminderItems],
  );

  const reminderBadgeCount = useMemo(
    () =>
      allNeedsYou.length +
      reminderItems.filter((item) => isItemUnread(item)).length,
    [allNeedsYou.length, reminderItems, optimisticReadIds],
  );

  const mailboxUnreadCount = useMemo(
    () => activeMailboxItems.filter((item) => isItemUnread(item)).length,
    [activeMailboxItems, optimisticReadIds],
  );

  const reminderMarkableUnreadCount = useMemo(
    () => reminderItems.filter((item) => !item.read && !optimisticReadIds[item.id]).length,
    [reminderItems, optimisticReadIds],
  );

  const mailboxMarkableUnreadCount = useMemo(
    () => activeMailboxItems.filter((item) => !item.read && !optimisticReadIds[item.id]).length,
    [activeMailboxItems, optimisticReadIds],
  );

  const activeTabMarkableUnreadCount =
    activeTab === "reminders" ? reminderMarkableUnreadCount : mailboxMarkableUnreadCount;

  const autoMarkItemRead = (item: ExtendedInboxItem) => {
    if (item.read || optimisticReadIds[item.id]) return;
    if (item.kind === "friend_request" && item.status === "pending") return;
    setOptimisticReadIds((prev) => ({ ...prev, [item.id]: true }));
    void desktopApi.markInboxRead({ ids: [item.id] }).then((ok) => {
      if (ok) void refreshSnapshot();
    });
  };

  const toggleExpandAndRead = (item: ExtendedInboxItem) => {
    setExpandedIds((prev) => ({ ...prev, [item.id]: !prev[item.id] }));
    autoMarkItemRead(item);
  };

  const handleMarkBucketRead = async () => {
    const targetItems = activeTab === "reminders" ? reminderItems : mailboxItems;
    const unreadIds = targetItems
      .filter((item) => !item.read && !optimisticReadIds[item.id])
      .map((item) => item.id);
    if (unreadIds.length === 0) return;

    setMarkingAll(true);
    try {
      setOptimisticReadIds((prev) => {
        const next = { ...prev };
        for (const id of unreadIds) next[id] = true;
        return next;
      });
      const ok = await desktopApi.markInboxRead({ bucket: activeTab });
      if (ok) {
        await refreshSnapshot();
      }
    } finally {
      setMarkingAll(false);
    }
  };

  const handleRunHeartbeatScan = async () => {
    if (scanning) return;
    setScanning(true);
    setScanNotice(null);
    try {
      const res = await desktopApi.runAssistantHeartbeatNow();
      await refreshSnapshot();
      if (res.ok) {
        if (res.summary) {
          setScanNotice(res.summary);
        } else if (typeof res.createdCount === "number" && res.createdCount > 0) {
          setScanNotice(`巡检完成，新增 ${res.createdCount} 条高价值摘要`);
        } else {
          setScanNotice("巡检完成，当前暂无新的高价值消息");
        }
      } else {
        setScanNotice("巡检未能完成，请检查已连接的邮箱或消息渠道");
      }
    } finally {
      setScanning(false);
    }
  };

  const handleSubmitFeedback = async (item: ExtendedInboxItem, feedback: "always" | "less") => {
    if (feedbackBusyId === item.id) return;
    setFeedbackBusyId(item.id);
    setActionError(null);

    const affectedIds: string[] = [item.id];
    if (feedback === "less") {
      if (item.kind === "script_routine_alert") {
        const meta = item.metadata ?? {};
        const routineId = typeof meta.routineId === "string" ? meta.routineId.trim() : "";
        const routineName = typeof meta.routineName === "string" ? meta.routineName.trim().toLowerCase() : "";
        for (const other of reminderItems) {
          if (other.id === item.id || other.kind !== "script_routine_alert") continue;
          const oMeta = other.metadata ?? {};
          const oId = typeof oMeta.routineId === "string" ? oMeta.routineId.trim() : "";
          const oName = typeof oMeta.routineName === "string" ? oMeta.routineName.trim().toLowerCase() : "";
          if ((routineId && oId === routineId) || (routineName && oName === routineName)) {
            affectedIds.push(other.id);
          }
        }
      } else {
        const normFrom = (item.fromName ?? "").trim().toLowerCase();
        const normTitle = (item.title ?? "").trim().toLowerCase();
        for (const other of mailboxItems) {
          if (other.id === item.id) continue;
          const otherFrom = (other.fromName ?? "").trim().toLowerCase();
          const otherTitle = (other.title ?? "").trim().toLowerCase();
          if ((normFrom && otherFrom === normFrom) || (normTitle && otherTitle === normTitle)) {
            affectedIds.push(other.id);
          }
        }
      }
    }

    const prevSnapshot: Record<string, "always" | "less" | undefined> = {};
    setOptimisticFeedback((prev) => {
      const next = { ...prev };
      for (const id of affectedIds) {
        prevSnapshot[id] = prev[id];
        next[id] = feedback;
      }
      return next;
    });
    autoMarkItemRead(item);

    const rollbackOptimistic = () => {
      setOptimisticFeedback((prev) => {
        const next = { ...prev };
        for (const id of affectedIds) {
          const prior = prevSnapshot[id];
          if (prior === undefined) {
            delete next[id];
          } else {
            next[id] = prior;
          }
        }
        return next;
      });
    };

    try {
      const res = await desktopApi.submitInboxFeedback(item.id, feedback);
      if (res.ok) {
        await refreshSnapshot();
      } else {
        rollbackOptimistic();
        setActionError(
          feedback === "less"
            ? "设置「不再推送」失败，请稍后重试"
            : "设置「以后必推」失败，请稍后重试",
        );
      }
    } catch (err) {
      rollbackOptimistic();
      setActionError(
        err instanceof Error && err.message
          ? `更新推送偏好失败：${err.message}`
          : "更新推送偏好失败，请检查网络连接",
      );
    } finally {
      setFeedbackBusyId(null);
    }
  };

  const handleSubmitEmailReply = async (item: ExtendedInboxItem) => {
    const instruction = (replyDrafts[item.id] ?? "").trim();
    if (!instruction || replyBusyId === item.id) return;
    setReplyBusyId(item.id);
    setActionError(null);
    autoMarkItemRead(item);
    try {
      const res = await desktopApi.replyToInboxEmail(item.id, instruction);
      if (res.ok) {
        setReplyDrafts((prev) => {
          const next = { ...prev };
          delete next[item.id];
          return next;
        });
        setReplyOpenId(null);
        setReplyResultNotice({ itemId: item.id, threadId: res.threadId });
        setScanNotice("已让 Celine 开始起草回复，请在会话中查看并确认发送。");
        await refreshSnapshot();
        if (res.threadId) {
          openThread(res.threadId);
        }
      } else {
        setActionError(res.error || "发起起草回复失败，请稍后重试");
      }
    } catch (err) {
      setActionError(
        err instanceof Error && err.message
          ? `发起起草回复失败：${err.message}`
          : "发起起草回复失败，请检查网络连接",
      );
    } finally {
      setReplyBusyId(null);
    }
  };

  const handleRespondRemoteControl = async (item: NeedsYouItem, action: "approve" | "deny") => {
    if (!item.remoteSessionId) return;
    setBusyId(item.id);
    setActionError(null);
    try {
      const res = await desktopApi.respondIncomingRemoteSession(item.remoteSessionId, action);
      if (res.ok) {
        await refreshSnapshot();
      } else {
        setActionError(res.error || (action === "approve" ? "同意远程控制失败，请稍后重试" : "拒绝远程控制失败，请稍后重试"));
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleResolveApproval = async (item: NeedsYouItem, approve: boolean) => {
    setBusyId(item.id);
    setActionError(null);
    try {
      let ok = false;
      let errMsg: string | undefined;
      if (item.actionCardId) {
        ok = await desktopApi.resolveActionCard(item.actionCardId, approve ? "approved_once" : "denied");
      } else if (item.taskLineId) {
        const res = approve
          ? await desktopApi.approveTaskCard(item.taskLineId)
          : await desktopApi.cancelTaskCard(item.taskLineId);
        ok = res.ok;
        errMsg = res.error;
      }
      if (ok) {
        await refreshSnapshot();
      } else {
        setActionError(errMsg || (approve ? "审批同意失败，可前往会话中处理" : "拒绝操作失败，可前往会话中处理"));
        if (item.threadId) {
          openThread(item.threadId);
        }
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleDismissNeedsYou = async (item: NeedsYouItem) => {
    setBusyId(item.id);
    setActionError(null);
    try {
      let ok = false;
      if (item.remoteSessionId) {
        const res = await desktopApi.respondIncomingRemoteSession(item.remoteSessionId, "deny");
        ok = res.ok;
      } else if (item.actionCardId) {
        ok = await desktopApi.resolveActionCard(item.actionCardId, "denied");
      } else if (item.taskLineId) {
        const res = await desktopApi.cancelTaskCard(item.taskLineId);
        ok = res.ok;
      } else {
        ok = await desktopApi.resolveActionCard(item.id, "denied");
      }
      if (ok) {
        await refreshSnapshot();
      } else {
        // Fallback cleanup for orphaned items without backing actionCard/taskLine
        setDismissedNeedsYouIds((prev) => ({ ...prev, [item.id]: true }));
        await refreshSnapshot();
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleRespond = async (item: ExtendedInboxItem, action: "accept" | "ignore" | "read") => {
    setBusyId(item.id);
    setActionError(null);
    try {
      const res = await desktopApi.respondInboxItem(item.id, action);
      if (res.ok) {
        await refreshSnapshot();
      } else {
        setActionError(res.error || (action === "accept" ? "同意请求失败，请检查网络连接" : "忽略请求失败，请稍后重试"));
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleGoToGroup = async (item: ExtendedInboxItem) => {
    autoMarkItemRead(item);
    const targetThreadId =
      item.threadId ||
      snapshot.groups.find((g) => g.id === item.groupId)?.threadId ||
      snapshot.threads.find((th) => th.kind === "group" && th.title === item.groupName)?.id;
    if (targetThreadId) {
      openThread(targetThreadId);
    } else {
      setActiveSection("messages");
    }
  };

  const handleGoToTeam = (item: ExtendedInboxItem) => {
    autoMarkItemRead(item);
    const targetProjectId =
      item.projectId ||
      (item.resourceKind === "project" ? item.resourceId : undefined) ||
      snapshot.projects.find((p) => p.name === item.projectName)?.id ||
      "";
    if (targetProjectId) {
      window.sessionStorage.setItem("3pace.contacts.focusProjectId", targetProjectId);
      window.dispatchEvent(
        new CustomEvent("3pace:focus-project", { detail: { projectId: targetProjectId } }),
      );
    }
    setActiveSection("contacts");
  };

  const primaryTabs: Array<{ id: InboxBucketTab; label: string; count: number }> = [
    {
      id: "reminders",
      label: isZh ? "提醒" : t("inbox.reminders", "Reminders"),
      count: reminderBadgeCount,
    },
    {
      id: "mailbox",
      label: isZh ? "邮箱" : t("inbox.mailbox", "Mailbox"),
      count: mailboxUnreadCount,
    },
  ];

  const heartbeatLastRun = snapshot.assistantHeartbeat?.lastRunAt ?? null;

  return (
    <div className="flex h-full w-full flex-col overflow-hidden" style={{ background: "var(--bg-canvas)" }}>
      <PageHeader
        title={t("inbox.title", "收件箱")}
        subtitle={
          activeTab === "reminders"
            ? "集中处理待审批操作、好友申请与团队/群聊邀请。"
            : "仅汇总外部邮件与个人助理主动巡检精选的邮件摘要。"
        }
        actions={
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={scanning}
              onClick={() => void handleRunHeartbeatScan()}
            >
              <RefreshCw size={13.5} className={scanning ? "animate-spin" : ""} />
              <span>{scanning ? "巡检中…" : isZh ? "立即巡检" : t("inbox.run_scan", "Scan Now")}</span>
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={activeTabMarkableUnreadCount === 0 || markingAll}
              onClick={() => void handleMarkBucketRead()}
            >
              <CheckCheck size={14} />
              <span>{markingAll ? "处理中…" : isZh ? "全部已读" : t("inbox.mark_all_read", "Mark All Read")}</span>
            </Button>
          </div>
        }
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1.5">
            {primaryTabs.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={cn(
                    "tp-press inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 cursor-pointer transition-colors",
                  )}
                  style={{
                    fontSize: 12.5,
                    fontWeight: active ? 500 : 400,
                    background: active ? "var(--ink-primary)" : "var(--bg-panel)",
                    color: active ? "var(--bg-canvas)" : "var(--ink-secondary)",
                    border: active ? "0.5px solid var(--ink-primary)" : "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <span>{tab.label}</span>
                  {tab.count > 0 ? (
                    <span
                      className="tp-tabular"
                      style={{
                        fontSize: 11,
                        opacity: active ? 0.85 : 0.7,
                      }}
                    >
                      {tab.count}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>

          {heartbeatLastRun ? (
            <span className="tp-tabular" style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}>
              上次巡检：{formatRelativeTime(heartbeatLastRun)}
            </span>
          ) : null}
        </div>
      </PageHeader>

      <div className="flex-1 overflow-y-auto px-8 pb-12">
        <div className="mx-auto flex max-w-[780px] flex-col gap-3">
          {actionError ? (
            <div
              className="flex items-center justify-between gap-3 rounded-[12px] px-3.5 py-2.5"
              style={{
                background: "var(--bg-card)",
                border: "0.5px solid var(--edge-hairline)",
                fontSize: 12.5,
                fontWeight: 400,
                color: "var(--status-danger)",
              }}
            >
              <span className="min-w-0 flex-1">{actionError}</span>
              <button
                type="button"
                aria-label="关闭错误提示"
                onClick={() => setActionError(null)}
                className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-0 bg-transparent text-[var(--ink-muted)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <X size={12} />
              </button>
            </div>
          ) : null}

          {scanNotice ? (
            <div
              className="flex items-center justify-between gap-3 rounded-[12px] px-3.5 py-2.5"
              style={{
                background: "var(--bg-card)",
                border: "0.5px solid var(--edge-hairline)",
                fontSize: 12.5,
                fontWeight: 400,
                color: "var(--ink-secondary)",
              }}
            >
              <span className="min-w-0 flex-1">{scanNotice}</span>
              <button
                type="button"
                aria-label="关闭提示"
                onClick={() => setScanNotice(null)}
                className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-0 bg-transparent text-[var(--ink-muted)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <X size={12} />
              </button>
            </div>
          ) : null}

          {activeTab === "reminders" ? (
            <>
              {/* Top Summary Strip: 待处理审批统计 (clean flat hairline bar) */}
              <div
                className="flex flex-wrap items-center justify-between gap-3 pb-3"
                style={{
                  borderBottom: "0.5px solid var(--edge-hairline)",
                }}
              >
                <div className="flex flex-wrap items-center gap-4">
                  <div className="flex items-center gap-2">
                    <ClipboardCheck size={14} style={{ color: "var(--ink-secondary)" }} />
                    <span className="tp-tabular" style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                      待审批 {pendingApprovalsCount} 项
                    </span>
                  </div>
                  <span
                    className="h-3.5 w-[0.5px]"
                    style={{ background: "var(--edge-hairline)" }}
                  />
                  <div className="flex items-center gap-2">
                    <UserPlus size={14} style={{ color: "var(--ink-secondary)" }} />
                    <span className="tp-tabular" style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                      待处理邀请 {pendingInvitesCount} 项
                    </span>
                  </div>
                </div>
                <span style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}>
                  进入收件箱后已自动标为已读，待审批与邀请保留操作
                </span>
              </div>

              {allNeedsYou.length === 0 && reminderItems.length === 0 ? (
                <EmptyState
                  icon={<Bell size={24} strokeWidth={1.6} />}
                  title={isZh ? "提醒列表很安静" : t("inbox.empty", "All caught up")}
                  body="待审批操作、好友申请与团队/群聊邀请都会在这里汇总。"
                />
              ) : (
                <>
                  {/* Pending Approvals, Permissions, Remote Control, Blind Pick & Task/Quota Alerts */}
                  {allNeedsYou.map((item) => {
                    const isBusy = busyId === item.id;

                    if (item.kind === "remote_control") {
                      const requester = item.botName || item.threadTitle || "好友";
                      const titleText = item.summary?.includes("请求控制")
                        ? item.summary
                        : `${requester} 请求控制你的电脑屏幕`;

                      return (
                        <div
                          key={item.id}
                          className="flex items-start justify-between gap-4 rounded-[14px] px-4 py-3.5"
                          style={{
                            background: "var(--bg-elevated)",
                            border: "0.5px solid var(--edge-strong)",
                          }}
                        >
                          <div className="flex min-w-0 items-start gap-3">
                            <div
                              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
                              style={{
                                background: "var(--bg-subtle)",
                                border: "0.5px solid var(--edge-hairline)",
                                color: "var(--ink-primary)",
                              }}
                            >
                              <Monitor size={16} strokeWidth={1.7} />
                            </div>
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                                  {titleText}
                                </span>
                                <span
                                  className="inline-flex items-center rounded-full px-2 py-0.5"
                                  style={{
                                    fontSize: 11,
                                    fontWeight: 500,
                                    background: "color-mix(in srgb, var(--status-warning) 14%, transparent)",
                                    color: "var(--status-warning)",
                                  }}
                                >
                                  远程控制
                                </span>
                              </div>
                              <div className="mt-1" style={{ fontSize: 12.5, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                                同意后对方可实时查看并操作你的 Mac 屏幕，可随时在顶部安全栏一键断开。
                              </div>
                            </div>
                          </div>

                          <div className="flex shrink-0 flex-col items-end gap-2">
                            <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                              {formatRelativeTime(item.createdAt)}
                            </span>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={isBusy || !item.remoteSessionId}
                                onClick={() => void handleRespondRemoteControl(item, "deny")}
                                className="tp-btn tp-btn-ghost tp-btn-xs"
                                style={{ color: "var(--ink-tertiary)" }}
                              >
                                拒绝
                              </button>
                              <button
                                type="button"
                                disabled={isBusy || !item.remoteSessionId}
                                onClick={() => void handleRespondRemoteControl(item, "approve")}
                                className="tp-btn tp-btn-primary tp-btn-xs"
                              >
                                <Check size={12} />
                                {isBusy ? "处理中…" : "同意控制"}
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    }

                    const canDirectApprove = Boolean(
                      (item.kind === "approval" || item.kind === "permission") &&
                        (item.actionCardId || item.taskLineId),
                    );
                    const requiredApprovals = item.requiredApprovals ?? 1;
                    const approvedCount =
                      typeof item.approvedCount === "number"
                        ? item.approvedCount
                        : (item.approvedBy?.length ?? 0);
                    const hasMultisig = requiredApprovals >= 2;
                    const badgeMeta =
                      item.kind === "permission"
                        ? { label: "权限审批", Icon: ShieldCheck, warn: true }
                        : item.kind === "blind_pick"
                          ? { label: "盲选裁决", Icon: ClipboardCheck, warn: false }
                          : item.kind === "login"
                            ? { label: "需登录授权", Icon: ShieldCheck, warn: true }
                            : item.kind === "routine_error"
                              ? { label: "定时任务异常", Icon: BellRing, warn: true }
                              : (item.kind as string) === "review"
                                ? { label: "代码待审", Icon: ClipboardCheck, warn: false }
                                : { label: "待审批", Icon: ClipboardCheck, warn: true };
                    const BadgeIcon = badgeMeta.Icon;

                    return (
                      <div
                        key={item.id}
                        className="flex items-start justify-between gap-4 rounded-[14px] px-4 py-3.5"
                        style={{
                          background: "var(--bg-elevated)",
                          border: "0.5px solid var(--edge-strong)",
                        }}
                      >
                        <div className="flex min-w-0 items-start gap-3">
                          <div
                            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
                            style={{
                              background: "var(--bg-subtle)",
                              border: "0.5px solid var(--edge-hairline)",
                              color: "var(--ink-primary)",
                            }}
                          >
                            <BadgeIcon size={16} strokeWidth={1.7} />
                          </div>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                                {item.summary}
                              </span>
                              <span
                                className="inline-flex items-center rounded-full px-2 py-0.5"
                                style={{
                                  fontSize: 11,
                                  fontWeight: 500,
                                  background: badgeMeta.warn
                                    ? "color-mix(in srgb, var(--status-warning) 14%, transparent)"
                                    : "var(--bg-subtle)",
                                  color: badgeMeta.warn ? "var(--status-warning)" : "var(--ink-secondary)",
                                }}
                              >
                                {badgeMeta.label}
                              </span>
                              {hasMultisig ? (
                                <span
                                  className="tp-tabular inline-flex items-center rounded-full px-2 py-0.5"
                                  style={{
                                    fontSize: 11,
                                    fontWeight: 500,
                                    background: "var(--bg-subtle)",
                                    border: "0.5px solid var(--edge-hairline)",
                                    color: "var(--ink-primary)",
                                  }}
                                >
                                  多签进度 {approvedCount}/{requiredApprovals}
                                </span>
                              ) : null}
                            </div>
                            <div className="mt-1" style={{ fontSize: 12.5, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                              {item.botName ? `${item.botName} · ` : ""}
                              {item.threadTitle || "协作会话"}
                            </div>
                          </div>
                        </div>

                        <div className="flex shrink-0 flex-col items-end gap-2">
                          <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                            {formatRelativeTime(item.createdAt)}
                          </span>
                          <div className="flex items-center gap-1.5">
                            {canDirectApprove ? (
                              <>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleResolveApproval(item, false)}
                                  className="tp-btn tp-btn-ghost tp-btn-xs"
                                  style={{ color: "var(--ink-tertiary)" }}
                                >
                                  拒绝
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleResolveApproval(item, true)}
                                  className="tp-btn tp-btn-primary tp-btn-xs"
                                >
                                  <Check size={12} />
                                  {isBusy ? "处理中…" : "同意"}
                                </button>
                              </>
                            ) : null}
                            {item.threadId ? (
                              <button
                                type="button"
                                onClick={() => openThread(item.threadId)}
                                className={canDirectApprove ? "tp-btn tp-btn-secondary tp-btn-xs" : "tp-btn tp-btn-primary tp-btn-xs"}
                              >
                                <span>{canDirectApprove ? "会话" : "去处理"}</span>
                                <ArrowRight size={12} />
                              </button>
                            ) : null}
                            <button
                              type="button"
                              disabled={isBusy}
                              title="忽略并清理此待办提醒"
                              onClick={() => void handleDismissNeedsYou(item)}
                              className="tp-btn tp-btn-ghost tp-btn-xs"
                              style={{ color: "var(--ink-muted)" }}
                            >
                              忽略/清理
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}

                  {/* Reminder Bucket Inbox Items (Friend Requests, Group/Team Invites) */}
                  {reminderItems.map((item) => {
                    const unread = isItemUnread(item);
                    const isBusy = busyId === item.id;
                    const senderName = item.fromName || "好友";

                    if (item.kind === "friend_request") {
                      const isPending = item.status === "pending" || !item.status;
                      const isAccepted = item.status === "accepted";
                      const isIgnored = item.status === "ignored";

                      return (
                        <div
                          key={item.id}
                          onClick={() => {
                            if (!isPending) toggleExpandAndRead(item);
                          }}
                          className={cn(
                            "flex flex-col gap-3 rounded-[14px] px-4 py-3.5 transition-colors",
                            !isPending && "cursor-pointer hover:bg-[var(--bg-hover)]",
                          )}
                          style={{
                            background: "var(--bg-elevated)",
                            border: unread
                              ? "0.5px solid var(--edge-strong)"
                              : "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="flex min-w-0 items-start gap-3">
                              <PersonAvatar name={senderName} avatarUrl={item.fromAvatarUrl} size={38} />
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                                    {senderName}
                                  </span>
                                  <span
                                    className="inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                                    style={{
                                      fontSize: 11,
                                      fontWeight: 500,
                                      border: "0.5px solid var(--edge-hairline)",
                                      color: "var(--ink-secondary)",
                                    }}
                                  >
                                    <UserPlus size={11} />
                                    好友申请
                                  </span>
                                  {unread ? (
                                    <span
                                      className="h-1.5 w-1.5 rounded-full"
                                      style={{ background: "var(--ink-primary)" }}
                                    />
                                  ) : null}
                                </div>
                                {item.greeting ? (
                                  <blockquote
                                    className="mt-2 pl-3 py-0.5"
                                    style={{
                                      fontSize: 12.5,
                                      lineHeight: 1.5,
                                      color: "var(--ink-secondary)",
                                      borderLeft: "2px solid var(--edge-strong)",
                                    }}
                                  >
                                    “{item.greeting}”
                                  </blockquote>
                                ) : (
                                  <div className="mt-1" style={{ fontSize: 12.5, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                                    请求添加你为好友并建立 P2P 直连协作
                                  </div>
                                )}
                              </div>
                            </div>

                            <div className="flex shrink-0 flex-col items-end gap-2">
                              <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                                {formatRelativeTime(item.createdAt)}
                              </span>

                              {isPending ? (
                                <div className="flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void handleRespond(item, "ignore");
                                    }}
                                    className="tp-btn tp-btn-ghost tp-btn-xs"
                                    style={{ color: "var(--ink-tertiary)" }}
                                  >
                                    忽略
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void handleRespond(item, "accept");
                                    }}
                                    className="tp-btn tp-btn-primary tp-btn-xs"
                                  >
                                    <Check size={12} />
                                    {isBusy ? "处理中…" : "同意"}
                                  </button>
                                </div>
                              ) : (
                                <span
                                  className="inline-flex items-center rounded-full px-2.5 py-0.5"
                                  style={{
                                    fontSize: 11,
                                    fontWeight: 500,
                                    background: isAccepted
                                      ? "color-mix(in srgb, var(--status-online) 12%, transparent)"
                                      : "var(--bg-subtle)",
                                    color: isAccepted ? "var(--status-online)" : "var(--ink-muted)",
                                  }}
                                >
                                  {isAccepted ? "已通过" : isIgnored ? "已忽略" : "已读"}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    }

                    if (item.kind === "group_invite" || item.kind === "project_invite") {
                      const isTeamInvite = isProjectInviteItem(item);
                      const isPending = item.status === "pending";
                      const isIgnored = item.status === "ignored";
                      const syncParts: string[] = [];
                      if (item.projectName) syncParts.push(`团队：${item.projectName}`);
                      if (item.syncedDocCount) syncParts.push(`${item.syncedDocCount} 篇文档`);
                      if (item.syncedMiniAppCount) syncParts.push(`${item.syncedMiniAppCount} 个小程序`);
                      const syncSummary =
                        item.summary ||
                        item.syncedSummary ||
                        (syncParts.length > 0
                          ? `已同步 ${syncParts.join(" · ")}`
                          : isTeamInvite
                            ? "团队成员与共享上下文已就绪"
                            : "群聊上下文与成员已就绪");

                      const inviteHeadline =
                        item.title ||
                        (isTeamInvite
                          ? `${senderName} 邀请你加入团队「${item.projectName || item.resourceTitle || "协作团队"}」`
                          : `${senderName} 邀请你加入群聊「${item.groupName || "协作群"}」`);

                      return (
                        <div
                          key={item.id}
                          onClick={() => {
                            if (!isPending) toggleExpandAndRead(item);
                          }}
                          className={cn(
                            "flex items-start justify-between gap-4 rounded-[14px] px-4 py-3.5 transition-colors",
                            !isPending && "cursor-pointer hover:bg-[var(--bg-hover)]",
                          )}
                          style={{
                            background: "var(--bg-elevated)",
                            border: unread
                              ? "0.5px solid var(--edge-strong)"
                              : "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          <div className="flex min-w-0 items-start gap-3">
                            <PersonAvatar name={senderName} avatarUrl={item.fromAvatarUrl} size={38} />
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                                  {inviteHeadline}
                                </span>
                                <span
                                  className="inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                                  style={{
                                    fontSize: 11,
                                    fontWeight: 500,
                                    background: "var(--bg-subtle)",
                                    color: "var(--ink-secondary)",
                                  }}
                                >
                                  <Users size={11} />
                                  {isTeamInvite ? "团队邀请" : "群聊邀请"}
                                </span>
                                {unread ? (
                                  <span
                                    className="h-1.5 w-1.5 rounded-full"
                                    style={{ background: "var(--ink-primary)" }}
                                  />
                                ) : null}
                              </div>
                              <div className="mt-1" style={{ fontSize: 12.5, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                                {syncSummary}
                              </div>
                            </div>
                          </div>

                          <div className="flex shrink-0 flex-col items-end gap-2">
                            <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                              {formatRelativeTime(item.createdAt)}
                            </span>
                            {isPending ? (
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handleRespond(item, "ignore");
                                  }}
                                  className="tp-btn tp-btn-ghost tp-btn-xs"
                                  style={{ color: "var(--ink-tertiary)" }}
                                >
                                  忽略
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handleRespond(item, "accept");
                                  }}
                                  className="tp-btn tp-btn-primary tp-btn-xs"
                                >
                                  <Check size={12} />
                                  {isBusy ? "处理中…" : "同意"}
                                </button>
                              </div>
                            ) : isIgnored ? (
                              <span
                                className="inline-flex items-center rounded-full px-2.5 py-0.5"
                                style={{
                                  fontSize: 11,
                                  fontWeight: 500,
                                  background: "var(--bg-subtle)",
                                  color: "var(--ink-muted)",
                                }}
                              >
                                已忽略
                              </span>
                            ) : isTeamInvite ? (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleGoToTeam(item);
                                }}
                                className="tp-btn tp-btn-secondary tp-btn-xs"
                              >
                                查看团队
                                <ArrowRight size={12} />
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleGoToGroup(item);
                                }}
                                className="tp-btn tp-btn-secondary tp-btn-xs"
                              >
                                进入群聊
                                <ArrowRight size={12} />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    }

                    if (item.kind === "resource_shared") {
                      const headline =
                        item.title ||
                        item.resourceTitle ||
                        item.docTitle ||
                        item.miniAppName ||
                        (item.fromName ? `${item.fromName} 分享了资源` : "助理提醒");
                      const detailText =
                        item.summary ||
                        item.body ||
                        item.message ||
                        (item.resourceKind === "doc"
                          ? "共享文档已同步至文档台"
                          : item.resourceKind === "mini_app"
                            ? "共享小程序已同步"
                            : "点击查看详情");
                      const isHeartbeatReminder = item.sourceChannel === "internal" || Boolean(item.bucket === "reminders");
                      const activeFeedback = optimisticFeedback[item.id] ?? item.feedback ?? null;
                      const isFeedbackBusy = feedbackBusyId === item.id;

                      return (
                        <div
                          key={item.id}
                          onClick={() => toggleExpandAndRead(item)}
                          className="flex items-start justify-between gap-4 rounded-[14px] px-4 py-3.5 transition-colors cursor-pointer hover:bg-[var(--bg-hover)]"
                          style={{
                            background: "var(--bg-elevated)",
                            border: unread
                              ? "0.5px solid var(--edge-strong)"
                              : "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          <div className="flex min-w-0 items-start gap-3">
                            <div
                              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
                              style={{
                                background: "var(--bg-subtle)",
                                border: "0.5px solid var(--edge-hairline)",
                                color: "var(--ink-primary)",
                              }}
                            >
                              <Bell size={15} strokeWidth={1.7} />
                            </div>
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                                  {headline}
                                </span>
                                <span
                                  className="inline-flex items-center rounded-full px-2 py-0.5"
                                  style={{
                                    fontSize: 11,
                                    fontWeight: 500,
                                    background: "var(--bg-subtle)",
                                    color: "var(--ink-secondary)",
                                  }}
                                >
                                  {item.resourceKind === "doc"
                                    ? "文档共享"
                                    : item.resourceKind === "mini_app"
                                      ? "小程序共享"
                                      : isHeartbeatReminder
                                        ? "助理提醒"
                                        : "资源共享"}
                                </span>
                                {unread ? (
                                  <span
                                    className="h-1.5 w-1.5 rounded-full"
                                    style={{ background: "var(--ink-primary)" }}
                                  />
                                ) : null}
                              </div>
                              <div
                                className="mt-1 whitespace-pre-wrap break-words"
                                style={{ fontSize: 12.5, fontWeight: 400, color: "var(--ink-tertiary)", lineHeight: 1.5 }}
                              >
                                {detailText}
                              </div>
                              {isHeartbeatReminder ? (
                                <div className="mt-2 flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                                  <button
                                    type="button"
                                    disabled={isFeedbackBusy}
                                    onClick={() => void handleSubmitFeedback(item, "always")}
                                    className="tp-chip"
                                    style={{
                                      height: 22,
                                      fontSize: 11,
                                      background: activeFeedback === "always" ? "var(--ink-primary)" : undefined,
                                      color: activeFeedback === "always" ? "var(--bg-canvas)" : undefined,
                                    }}
                                  >
                                    <BellRing size={10.5} /> 总是提醒
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isFeedbackBusy}
                                    onClick={() => void handleSubmitFeedback(item, "less")}
                                    className="tp-chip"
                                    style={{
                                      height: 22,
                                      fontSize: 11,
                                      background: activeFeedback === "less" ? "var(--ink-primary)" : undefined,
                                      color: activeFeedback === "less" ? "var(--bg-canvas)" : undefined,
                                    }}
                                  >
                                    <BellOff size={10.5} /> 少提醒此类
                                  </button>
                                </div>
                              ) : null}
                            </div>
                          </div>

                          <div className="flex shrink-0 flex-col items-end gap-2">
                            <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                              {formatRelativeTime(item.createdAt)}
                            </span>
                            {item.docId || item.resourceKind === "doc" ? (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  autoMarkItemRead(item);
                                  setActiveSection("docs");
                                }}
                                className="tp-btn tp-btn-secondary tp-btn-xs"
                              >
                                查看文档
                                <ArrowRight size={12} />
                              </button>
                            ) : item.miniAppId || item.resourceKind === "mini_app" ? (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  autoMarkItemRead(item);
                                  setActiveSection("apps");
                                }}
                                className="tp-btn tp-btn-secondary tp-btn-xs"
                              >
                                打开小程序
                                <ArrowRight size={12} />
                              </button>
                            ) : item.threadId ? (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  autoMarkItemRead(item);
                                  openThread(item.threadId!);
                                }}
                                className="tp-btn tp-btn-secondary tp-btn-xs"
                              >
                                查看会话
                                <ArrowRight size={12} />
                              </button>
                            ) : null}
                          </div>
                        </div>
                      );
                    }

                    if (item.kind === "script_routine_alert") {
                      const isExpanded = Boolean(expandedIds[item.id]);
                      const activeFeedback = optimisticFeedback[item.id] ?? item.feedback ?? null;
                      const isMuted = activeFeedback === "less";
                      const isFeedbackBusy = feedbackBusyId === item.id;
                      const meta = item.metadata ?? {};
                      const routineName =
                        typeof meta.routineName === "string" && meta.routineName.trim()
                          ? meta.routineName.trim()
                          : null;
                      const exitCode = typeof meta.exitCode === "number" ? meta.exitCode : null;
                      const command =
                        typeof meta.command === "string" && meta.command.trim() ? meta.command.trim() : null;
                      const outputSnippet =
                        typeof meta.outputSnippet === "string" && meta.outputSnippet.trim()
                          ? meta.outputSnippet.trim()
                          : null;
                      const metaThreadId =
                        typeof meta.onFailureThreadId === "string" && meta.onFailureThreadId.trim()
                          ? meta.onFailureThreadId.trim()
                          : undefined;
                      const metaGroupId =
                        typeof meta.groupId === "string" && meta.groupId.trim()
                          ? meta.groupId.trim()
                          : undefined;
                      const resolvedGroupId = item.groupId || metaGroupId;
                      const targetThreadId =
                        item.threadId ||
                        metaThreadId ||
                        (resolvedGroupId
                          ? snapshot.groups.find((g) => g.id === resolvedGroupId)?.threadId
                          : undefined);

                      const headline =
                        item.title ||
                        (routineName
                          ? `脚本巡检异常：${routineName}${exitCode !== null ? `（exit ${exitCode}）` : ""}`
                          : "脚本巡检异常");
                      const summaryText =
                        item.summary || item.message || (exitCode !== null ? `脚本退出码 ${exitCode}` : "脚本巡检检测到异常");
                      const detailOutput = outputSnippet || item.body || "";
                      const hasExpandableDetail = Boolean(command || detailOutput);

                      if (isMuted) {
                        return (
                          <div
                            key={item.id}
                            className="flex items-center justify-between gap-3 rounded-[12px] px-3.5 py-2.5"
                            style={{
                              background: "var(--bg-panel)",
                              border: "0.5px solid var(--edge-hairline)",
                              opacity: 0.62,
                            }}
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <BellOff size={13} className="shrink-0" style={{ color: "var(--ink-muted)" }} />
                              <span
                                className="truncate"
                                style={{ fontSize: 12.5, fontWeight: 450, color: "var(--ink-secondary)" }}
                              >
                                {headline}
                              </span>
                              <span
                                className="shrink-0 rounded-full px-2 py-0.5"
                                style={{
                                  fontSize: 10.5,
                                  background: "var(--bg-subtle)",
                                  color: "var(--ink-muted)",
                                }}
                              >
                                已不再推送
                              </span>
                            </div>
                            <span className="tp-tabular shrink-0" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                              {formatRelativeTime(item.createdAt)}
                            </span>
                          </div>
                        );
                      }

                      return (
                        <div
                          key={item.id}
                          onClick={() => toggleExpandAndRead(item)}
                          className="flex cursor-pointer flex-col gap-2.5 rounded-[14px] px-4 py-3.5 transition-colors hover:bg-[var(--bg-hover)]"
                          style={{
                            background: "var(--bg-elevated)",
                            border: unread
                              ? "0.5px solid var(--status-warning)"
                              : "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          <div className="flex items-start justify-between gap-4">
                            <div className="flex min-w-0 items-start gap-3">
                              <div
                                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
                                style={{
                                  background: "color-mix(in srgb, var(--status-warning) 14%, transparent)",
                                  border: "0.5px solid color-mix(in srgb, var(--status-warning) 35%, transparent)",
                                  color: "var(--status-warning)",
                                }}
                              >
                                <AlertTriangle size={16} strokeWidth={1.8} />
                              </div>
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                                    {headline}
                                  </span>
                                  <span
                                    className="inline-flex items-center rounded-full px-2 py-0.5"
                                    style={{
                                      fontSize: 11,
                                      fontWeight: 500,
                                      background: "color-mix(in srgb, var(--status-warning) 14%, transparent)",
                                      color: "var(--status-warning)",
                                    }}
                                  >
                                    脚本巡检异常
                                  </span>
                                  {exitCode !== null ? (
                                    <span
                                      className="tp-tabular inline-flex items-center rounded-full px-2 py-0.5"
                                      style={{
                                        fontSize: 11,
                                        fontWeight: 500,
                                        background: "var(--bg-subtle)",
                                        border: "0.5px solid var(--edge-hairline)",
                                        color: "var(--ink-secondary)",
                                      }}
                                    >
                                      exit {exitCode}
                                    </span>
                                  ) : null}
                                  {unread ? (
                                    <span
                                      className="h-1.5 w-1.5 rounded-full"
                                      style={{ background: "var(--status-warning)" }}
                                    />
                                  ) : null}
                                </div>
                                <div
                                  className={cn("mt-1 whitespace-pre-wrap break-words", !isExpanded && "line-clamp-2")}
                                  style={{ fontSize: 12.5, fontWeight: 400, color: "var(--ink-tertiary)", lineHeight: 1.5 }}
                                >
                                  {summaryText}
                                </div>
                              </div>
                            </div>

                            <div className="flex shrink-0 flex-col items-end gap-2">
                              <div className="flex items-center gap-1.5">
                                <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                                  {formatRelativeTime(item.createdAt)}
                                </span>
                                {hasExpandableDetail ? (
                                  <span style={{ color: "var(--ink-muted)" }}>
                                    {isExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                                  </span>
                                ) : null}
                              </div>
                              <div className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                                <button
                                  type="button"
                                  disabled={isFeedbackBusy}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handleSubmitFeedback(item, "less");
                                  }}
                                  className="tp-press inline-flex h-[26px] items-center gap-1 rounded-full px-2.5 transition-colors hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-50"
                                  style={{
                                    fontSize: 11.5,
                                    fontWeight: 400,
                                    background: "transparent",
                                    color: "var(--ink-secondary)",
                                    border: "0.5px solid var(--edge-hairline)",
                                  }}
                                >
                                  <BellOff size={11} />
                                  <span>{isZh ? "不再推送" : t("inbox.feedback_less", "Mute")}</span>
                                </button>
                                {targetThreadId ? (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      autoMarkItemRead(item);
                                      openThread(targetThreadId);
                                    }}
                                    className="tp-btn tp-btn-secondary tp-btn-xs"
                                  >
                                    <span>{resolvedGroupId ? "进入群聊" : "查看会话"}</span>
                                    <ArrowRight size={12} />
                                  </button>
                                ) : null}
                              </div>
                            </div>
                          </div>

                          {isExpanded && hasExpandableDetail ? (
                            <div
                              className="flex flex-col gap-2 pt-2.5"
                              style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                              onClick={(e) => e.stopPropagation()}
                            >
                              {command ? (
                                <div
                                  className="font-mono-code rounded-[8px] px-2.5 py-1.5 text-[11.5px] break-all"
                                  style={{
                                    background: "var(--bg-subtle)",
                                    border: "0.5px solid var(--edge-hairline)",
                                    color: "var(--ink-secondary)",
                                  }}
                                >
                                  $ {command}
                                </div>
                              ) : null}
                              {detailOutput ? (
                                <pre
                                  className="font-mono-code m-0 max-h-[220px] overflow-auto whitespace-pre-wrap break-words rounded-[8px] p-2.5 text-[11.5px] leading-[1.55]"
                                  style={{
                                    background: "var(--bg-subtle)",
                                    border: "0.5px solid var(--edge-hairline)",
                                    color: "var(--ink-primary)",
                                  }}
                                >
                                  {detailOutput}
                                </pre>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      );
                    }

                    return null;
                  })}
                </>
              )}
            </>
          ) : (
            /* Mailbox Tab: Curated High-Value Emails & Cross-Platform Messages */
            <>
              {mailboxItems.length === 0 ? (
                <EmptyState
                  icon={<Mail size={24} strokeWidth={1.6} />}
                  title="暂无新邮件"
                  body="暂无新邮件 · 开启个人助理主动心跳或接入 Gmail / 飞书 / Lark 邮箱后将自动汇总"
                  action={
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={scanning}
                      onClick={() => void handleRunHeartbeatScan()}
                    >
                      <RefreshCw size={13.5} className={scanning ? "animate-spin" : ""} />
                      <span>{scanning ? "巡检中…" : "立即巡检"}</span>
                    </Button>
                  }
                />
              ) : (
                <>
                  {activeMailboxItems.length === 0 ? (
                    <div
                      className="flex flex-col items-center justify-center gap-1.5 rounded-[14px] px-5 py-8 text-center"
                      style={{
                        background: "var(--bg-elevated)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      <Mail size={20} strokeWidth={1.6} style={{ color: "var(--ink-muted)" }} />
                      <div style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                        当前暂无活跃邮件摘要
                      </div>
                      <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                        已设为不再推送的邮件已收纳至下方折叠抽屉，可随时展开恢复
                      </div>
                    </div>
                  ) : (
                    activeMailboxItems.map((item) => {
                      const unread = isItemUnread(item);
                      const isExpanded = Boolean(expandedIds[item.id]);
                      const activeFeedback = optimisticFeedback[item.id] ?? item.feedback ?? null;
                      const isFeedbackBusy = feedbackBusyId === item.id;
                      const channelLabel = formatSourceChannel(item.sourceChannel);
                      const headline = item.title || item.fromName || `${channelLabel} 摘要`;
                      const summaryText = item.summary || item.body || item.message || "点击展开查看完整内容";
                      const fullBody = item.body || item.message || item.summary || "";
                      const hasExtraBody = Boolean(fullBody && fullBody !== summaryText);

                      return (
                        <article
                          key={item.id}
                          onClick={() => toggleExpandAndRead(item)}
                          className="flex cursor-pointer flex-col gap-2.5 rounded-[14px] px-4 py-3.5 transition-colors hover:bg-[var(--bg-hover)]"
                          style={{
                            background: "var(--bg-elevated)",
                            border: unread
                              ? "0.5px solid var(--edge-strong)"
                              : "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span
                                  className="inline-flex items-center rounded-full px-2 py-0.5"
                                  style={{
                                    fontSize: 11,
                                    fontWeight: 500,
                                    border: "0.5px solid var(--edge-hairline)",
                                    color: "var(--ink-secondary)",
                                  }}
                                >
                                  {channelLabel}
                                </span>
                                {item.fromName && item.title && item.fromName !== item.title ? (
                                  <span style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                                    {item.fromName}
                                  </span>
                                ) : null}
                                {unread ? (
                                  <span
                                    className="h-1.5 w-1.5 rounded-full"
                                    style={{ background: "var(--ink-primary)" }}
                                  />
                                ) : null}
                              </div>

                              <div
                                className="mt-1.5"
                                style={{
                                  fontSize: 14,
                                  fontWeight: unread ? 500 : 400,
                                  color: "var(--ink-primary)",
                                  lineHeight: 1.4,
                                }}
                              >
                                {headline}
                              </div>

                              <div
                                className={cn("mt-1", !isExpanded && "line-clamp-2")}
                                style={{
                                  fontSize: 12.5,
                                  fontWeight: 400,
                                  lineHeight: 1.55,
                                  color: "var(--ink-secondary)",
                                }}
                              >
                                {summaryText}
                              </div>

                              {isExpanded && hasExtraBody ? (
                                <div
                                  className="mt-2.5 whitespace-pre-wrap pt-2.5"
                                  style={{
                                    borderTop: "0.5px solid var(--edge-hairline)",
                                    fontSize: 12.5,
                                    fontWeight: 400,
                                    lineHeight: 1.55,
                                    color: "var(--ink-secondary)",
                                  }}
                                >
                                  {fullBody}
                                </div>
                              ) : null}
                            </div>

                            <div className="flex shrink-0 flex-col items-end gap-1.5">
                              <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                                {formatRelativeTime(item.createdAt)}
                              </span>
                              <span
                                className="inline-flex items-center gap-0.5"
                                style={{ fontSize: 11, color: "var(--ink-muted)" }}
                              >
                                {isExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                              </span>
                            </div>
                          </div>

                          {/* Assistant Feedback Pills & Quick Reply: 以后必推 / 不再推送 / 回复 */}
                          <div
                            className="flex flex-wrap items-center justify-between gap-2 pt-2"
                            style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div className="flex flex-wrap items-center gap-1.5">
                              <button
                                type="button"
                                disabled={isFeedbackBusy}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleSubmitFeedback(item, "always");
                                }}
                                className="tp-press inline-flex h-[26px] items-center gap-1.5 rounded-full px-2.5 transition-colors cursor-pointer disabled:opacity-50"
                                style={{
                                  fontSize: 11.5,
                                  fontWeight: activeFeedback === "always" ? 500 : 400,
                                  background:
                                    activeFeedback === "always" ? "var(--ink-primary)" : "transparent",
                                  color:
                                    activeFeedback === "always" ? "var(--bg-canvas)" : "var(--ink-secondary)",
                                  border:
                                    activeFeedback === "always"
                                      ? "0.5px solid var(--ink-primary)"
                                      : "0.5px solid var(--edge-hairline)",
                                }}
                              >
                                <BellRing size={11.5} />
                                <span>{isZh ? "以后必推" : t("inbox.feedback_always", "Always Notify")}</span>
                              </button>

                              <button
                                type="button"
                                disabled={isFeedbackBusy}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleSubmitFeedback(item, "less");
                                }}
                                className="tp-press inline-flex h-[26px] items-center gap-1.5 rounded-full px-2.5 transition-colors cursor-pointer disabled:opacity-50"
                                style={{
                                  fontSize: 11.5,
                                  fontWeight: 400,
                                  background: "transparent",
                                  color: "var(--ink-secondary)",
                                  border: "0.5px solid var(--edge-hairline)",
                                }}
                              >
                                <BellOff size={11.5} />
                                <span>{isZh ? "不再推送" : t("inbox.feedback_less", "Mute")}</span>
                              </button>

                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setReplyOpenId((prev) => (prev === item.id ? null : item.id));
                                }}
                                className="tp-press inline-flex h-[26px] items-center gap-1.5 rounded-full px-2.5 transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
                                style={{
                                  fontSize: 11.5,
                                  fontWeight: replyOpenId === item.id ? 500 : 400,
                                  background: replyOpenId === item.id ? "var(--bg-subtle)" : "transparent",
                                  color: replyOpenId === item.id ? "var(--ink-primary)" : "var(--ink-secondary)",
                                  border:
                                    replyOpenId === item.id
                                      ? "0.5px solid var(--edge-strong)"
                                      : "0.5px solid var(--edge-hairline)",
                                }}
                              >
                                <Reply size={11.5} />
                                <span>{isZh ? "回复" : "Reply"}</span>
                              </button>
                            </div>

                            {activeFeedback === "always" ? (
                              <span style={{ fontSize: 11, fontWeight: 400, color: "var(--ink-muted)" }}>
                                已记入个人助理优先关注规则
                              </span>
                            ) : item.threadId ? (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openThread(item.threadId!);
                                }}
                                className="tp-btn tp-btn-ghost tp-btn-xs"
                              >
                                <span>查看会话</span>
                                <ArrowRight size={11.5} />
                              </button>
                            ) : null}
                          </div>

                          {/* Inline Email Reply Bar */}
                          {replyOpenId === item.id ? (
                            <div
                              className="flex flex-wrap items-center gap-2 rounded-[10px] px-3 py-2"
                              style={{
                                background: "var(--bg-subtle)",
                                border: "0.5px solid var(--edge-hairline)",
                              }}
                              onClick={(e) => e.stopPropagation()}
                            >
                              <input
                                autoFocus
                                value={replyDrafts[item.id] ?? ""}
                                onChange={(e) =>
                                  setReplyDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))
                                }
                                onKeyDown={(e) => {
                                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                                    e.preventDefault();
                                    void handleSubmitEmailReply(item);
                                  } else if (e.key === "Escape") {
                                    setReplyOpenId(null);
                                  }
                                }}
                                disabled={replyBusyId === item.id}
                                placeholder="输入回复要求，例如：用英语问他卡号后四位…"
                                className="min-w-[180px] flex-1 border-0 bg-transparent outline-none"
                                style={{ fontSize: 12.5, color: "var(--ink-primary)" }}
                              />
                              <div className="flex shrink-0 items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={
                                    replyBusyId === item.id || !(replyDrafts[item.id] ?? "").trim()
                                  }
                                  onClick={() => void handleSubmitEmailReply(item)}
                                  className="tp-btn tp-btn-primary tp-btn-xs"
                                >
                                  {replyBusyId === item.id ? "起草中…" : "让 Celine 起草回复"}
                                </button>
                                <button
                                  type="button"
                                  aria-label="取消回复"
                                  onClick={() => setReplyOpenId(null)}
                                  className="inline-flex h-6 w-6 items-center justify-center rounded-full border-0 bg-transparent text-[var(--ink-muted)] hover:bg-[var(--bg-hover)] cursor-pointer"
                                >
                                  <X size={12} />
                                </button>
                              </div>
                            </div>
                          ) : null}

                          {replyResultNotice?.itemId === item.id ? (
                            <div
                              className="flex items-center justify-between gap-2 rounded-[10px] px-3 py-1.5"
                              style={{
                                background: "var(--bg-subtle)",
                                border: "0.5px solid var(--edge-hairline)",
                                fontSize: 12,
                                color: "var(--ink-secondary)",
                              }}
                              onClick={(e) => e.stopPropagation()}
                            >
                              <span>已交给 Celine 起草回复</span>
                              {replyResultNotice.threadId ? (
                                <button
                                  type="button"
                                  onClick={() => openThread(replyResultNotice.threadId!)}
                                  className="tp-btn tp-btn-secondary tp-btn-xs"
                                >
                                  <span>前往会话确认</span>
                                  <ArrowRight size={11.5} />
                                </button>
                              ) : null}
                            </div>
                          ) : null}
                        </article>
                      );
                    })
                  )}

                  {mutedMailboxItems.length > 0 ? (
                    <section
                      className="mt-2 flex flex-col rounded-[14px] overflow-hidden"
                      style={{
                        background: "var(--bg-panel)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => setShowMutedDrawer((v) => !v)}
                        className="flex w-full items-center justify-between gap-2 px-4 py-2.5 text-left transition-colors hover:bg-[var(--bg-hover)] cursor-pointer border-0 bg-transparent"
                        style={{ color: "var(--ink-secondary)", fontSize: 12.5, fontWeight: 500 }}
                      >
                        <span className="inline-flex items-center gap-2">
                          <BellOff size={13} style={{ color: "var(--ink-muted)" }} />
                          <span className="tp-tabular">
                            已设为不再推送（{mutedMailboxItems.length}）
                          </span>
                        </span>
                        <span className="inline-flex items-center gap-1 text-[11.5px]" style={{ color: "var(--ink-muted)" }}>
                          <span>{showMutedDrawer ? "收起" : "展开"}</span>
                          {showMutedDrawer ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                        </span>
                      </button>

                      {showMutedDrawer ? (
                        <div
                          className="flex flex-col gap-2.5 p-3"
                          style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                        >
                          {mutedMailboxItems.map((item) => {
                            const isExpanded = Boolean(expandedIds[item.id]);
                            const isFeedbackBusy = feedbackBusyId === item.id;
                            const channelLabel = formatSourceChannel(item.sourceChannel);
                            const headline = item.title || item.fromName || `${channelLabel} 摘要`;
                            const summaryText = item.summary || item.body || item.message || "点击展开查看完整内容";
                            const fullBody = item.body || item.message || item.summary || "";
                            const hasExtraBody = Boolean(fullBody && fullBody !== summaryText);

                            return (
                              <article
                                key={item.id}
                                onClick={() => toggleExpandAndRead(item)}
                                className="flex cursor-pointer flex-col gap-2 rounded-[12px] px-3.5 py-3 transition-colors hover:bg-[var(--bg-hover)]"
                                style={{
                                  background: "var(--bg-elevated)",
                                  border: "0.5px solid var(--edge-hairline)",
                                  opacity: 0.82,
                                }}
                              >
                                <div className="flex items-start justify-between gap-3">
                                  <div className="min-w-0 flex-1">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <span
                                        className="inline-flex items-center rounded-full px-2 py-0.5"
                                        style={{
                                          fontSize: 10.5,
                                          fontWeight: 500,
                                          border: "0.5px solid var(--edge-hairline)",
                                          color: "var(--ink-muted)",
                                        }}
                                      >
                                        {channelLabel}
                                      </span>
                                      {item.fromName && item.title && item.fromName !== item.title ? (
                                        <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                                          {item.fromName}
                                        </span>
                                      ) : null}
                                    </div>
                                    <div
                                      className="mt-1"
                                      style={{
                                        fontSize: 13,
                                        fontWeight: 450,
                                        color: "var(--ink-secondary)",
                                        lineHeight: 1.4,
                                      }}
                                    >
                                      {headline}
                                    </div>
                                    <div
                                      className={cn("mt-1", !isExpanded && "line-clamp-1")}
                                      style={{
                                        fontSize: 12,
                                        lineHeight: 1.5,
                                        color: "var(--ink-muted)",
                                      }}
                                    >
                                      {summaryText}
                                    </div>
                                    {isExpanded && hasExtraBody ? (
                                      <div
                                        className="mt-2 whitespace-pre-wrap pt-2"
                                        style={{
                                          borderTop: "0.5px solid var(--edge-hairline)",
                                          fontSize: 12,
                                          lineHeight: 1.55,
                                          color: "var(--ink-secondary)",
                                        }}
                                      >
                                        {fullBody}
                                      </div>
                                    ) : null}
                                  </div>
                                  <span className="tp-tabular shrink-0" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                                    {formatRelativeTime(item.createdAt)}
                                  </span>
                                </div>

                                <div
                                  className="flex flex-wrap items-center justify-between gap-2 pt-2"
                                  style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <button
                                    type="button"
                                    disabled={isFeedbackBusy}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void handleSubmitFeedback(item, "always");
                                    }}
                                    className="tp-press inline-flex h-[24px] items-center gap-1.5 rounded-full px-2.5 transition-colors cursor-pointer disabled:opacity-50"
                                    style={{
                                      fontSize: 11,
                                      fontWeight: 500,
                                      background: "var(--bg-subtle)",
                                      color: "var(--ink-primary)",
                                      border: "0.5px solid var(--edge-hairline)",
                                    }}
                                  >
                                    <BellRing size={11} />
                                    <span>{isZh ? "以后必推" : t("inbox.feedback_always", "Always Notify")}</span>
                                  </button>
                                  <span style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                                    已不再推送 · 点击「以后必推」恢复
                                  </span>
                                </div>
                              </article>
                            );
                          })}
                        </div>
                      ) : null}
                    </section>
                  ) : null}
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
