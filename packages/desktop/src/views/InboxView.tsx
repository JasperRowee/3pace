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
  FileText,
  Info,
  KeyRound,
  LayoutGrid,
  Mail,
  Monitor,
  RefreshCw,
  ShieldCheck,
  Trophy,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";
import { EmptyState, PageHeader } from "../components/Page.tsx";
import { desktopApi, type InboxItemClient } from "../lib/api.ts";
import { useAppState } from "../state/AppStateContext.tsx";
import { useI18n } from "../state/I18nContext.tsx";

type InboxBucketTab = "reminders" | "mailbox";

type ExtendedInboxItem = InboxItemClient & {
  title?: string;
  body?: string;
  syncedSummary?: string;
};

type SnapshotWithInbox = AppBootstrapSnapshot & {
  inbox?: ExtendedInboxItem[];
};

const SOURCE_CHANNEL_LABELS: Record<string, string> = {
  gmail: "Gmail",
  feishu: "飞书",
  lark: "Lark",
  imessage: "iMessage",
  wechat: "微信",
  whatsapp: "WhatsApp",
  telegram: "Telegram",
  slack: "Slack",
  discord: "Discord",
  internal: "站内",
};

function resolveItemBucket(item: ExtendedInboxItem): InboxBucketTab {
  if (item.bucket === "mailbox" || item.bucket === "reminders") {
    return item.bucket;
  }
  if (item.sourceChannel && item.sourceChannel !== "internal") {
    return "mailbox";
  }
  return "reminders";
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
    openDocInWorkspace,
    openMiniApp,
    setActiveSection,
  } = useAppState();
  const { locale, t } = useI18n();
  const isZh = locale === "zh-CN";

  const [activeTab, setActiveTab] = useState<InboxBucketTab>("reminders");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [markingAll, setMarkingAll] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanNotice, setScanNotice] = useState<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [optimisticReadIds, setOptimisticReadIds] = useState<Record<string, boolean>>({});
  const [feedbackBusyId, setFeedbackBusyId] = useState<string | null>(null);
  const [optimisticFeedback, setOptimisticFeedback] = useState<Record<string, "always" | "less">>({});

  const rawInbox = useMemo<ExtendedInboxItem[]>(() => {
    const list = (snapshot as SnapshotWithInbox).inbox ?? [];
    return [...list].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  }, [snapshot]);

  const reminderItems = useMemo(
    () => rawInbox.filter((item) => resolveItemBucket(item) === "reminders"),
    [rawInbox],
  );

  const mailboxItems = useMemo(
    () => rawInbox.filter((item) => resolveItemBucket(item) === "mailbox"),
    [rawInbox],
  );

  const allNeedsYou = useMemo<NeedsYouItem[]>(() => {
    return [...(snapshot.needsYou ?? [])].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  }, [snapshot.needsYou]);

  const isItemUnread = (item: ExtendedInboxItem): boolean => {
    if (optimisticReadIds[item.id]) return false;
    return !item.read || item.status === "pending";
  };

  const pendingApprovalsCount = useMemo(
    () =>
      allNeedsYou.filter(
        (item) =>
          item.kind === "approval" ||
          item.kind === "permission" ||
          item.kind === "remote_control" ||
          item.kind === "blind_pick",
      ).length,
    [allNeedsYou],
  );

  const pendingInvitesCount = useMemo(
    () =>
      reminderItems.filter(
        (item) =>
          (item.kind === "friend_request" || item.kind === "group_invite") &&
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
    () => mailboxItems.filter((item) => isItemUnread(item)).length,
    [mailboxItems, optimisticReadIds],
  );

  const activeTabUnreadCount = activeTab === "reminders" ? reminderBadgeCount : mailboxUnreadCount;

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
    setOptimisticFeedback((prev) => ({ ...prev, [item.id]: feedback }));
    autoMarkItemRead(item);
    try {
      const res = await desktopApi.submitInboxFeedback(item.id, feedback);
      if (res.ok) {
        await refreshSnapshot();
      }
    } finally {
      setFeedbackBusyId(null);
    }
  };

  const handleRespondRemoteControl = async (item: NeedsYouItem, action: "approve" | "deny") => {
    if (!item.remoteSessionId) return;
    setBusyId(item.id);
    try {
      const res = await desktopApi.respondIncomingRemoteSession(item.remoteSessionId, action);
      if (res.ok) {
        await refreshSnapshot();
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleResolveApproval = async (item: NeedsYouItem, approve: boolean) => {
    setBusyId(item.id);
    try {
      let ok = false;
      if (item.actionCardId) {
        ok = await desktopApi.resolveActionCard(item.actionCardId, approve ? "approved_once" : "denied");
      } else if (item.taskLineId) {
        const res = approve
          ? await desktopApi.approveTaskCard(item.taskLineId)
          : await desktopApi.cancelTaskCard(item.taskLineId);
        ok = res.ok;
      }
      if (ok) {
        await refreshSnapshot();
      } else if (item.threadId) {
        openThread(item.threadId);
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleRespond = async (item: ExtendedInboxItem, action: "accept" | "ignore" | "read") => {
    setBusyId(item.id);
    try {
      const res = await desktopApi.respondInboxItem(item.id, action);
      if (res.ok) {
        await refreshSnapshot();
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

  const handleViewResource = async (item: ExtendedInboxItem) => {
    autoMarkItemRead(item);
    const docId = item.docId || (item.resourceKind === "doc" ? item.resourceId : undefined);
    const miniAppId = item.miniAppId || (item.resourceKind === "mini_app" ? item.resourceId : undefined);
    if (docId) {
      openDocInWorkspace(docId);
      return;
    }
    if (miniAppId) {
      openMiniApp(miniAppId);
      return;
    }
    if (item.resourceKind === "mini_app" || item.miniAppName) {
      setActiveSection("apps");
    } else {
      setActiveSection("docs");
    }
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
            ? "集中处理待审批任务、好友申请、群聊邀请与系统提醒。"
            : "个人助理定时巡检精选的跨平台重要邮件与高价值消息摘要。"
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
              disabled={activeTabUnreadCount === 0 || markingAll}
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
              {/* Top Summary Strip: 待处理审批统计 */}
              <div
                className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] px-4 py-2.5"
                style={{
                  background: "var(--bg-panel)",
                  border: "0.5px solid var(--edge-hairline)",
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
                  点击卡片查看详情即自动标为已读
                </span>
              </div>

              {allNeedsYou.length === 0 && reminderItems.length === 0 ? (
                <EmptyState
                  icon={<Bell size={24} strokeWidth={1.6} />}
                  title={isZh ? "提醒列表很安静" : t("inbox.empty", "All caught up")}
                  body="待处理审批、好友申请、群聊邀请、任务与额度预警都会在这里汇总。"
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
                    const badgeMeta =
                      item.kind === "blind_pick"
                        ? { label: "待选盲选方案", Icon: Trophy, warn: true }
                        : item.kind === "permission"
                          ? { label: "权限审批", Icon: ShieldCheck, warn: true }
                          : item.kind === "approval"
                            ? { label: "待审批", Icon: ClipboardCheck, warn: true }
                            : item.kind === "login"
                              ? { label: "登录与额度提醒", Icon: KeyRound, warn: false }
                              : { label: "任务异常提醒", Icon: AlertTriangle, warn: false };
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
                                  {isBusy ? "处理中…" : "批准"}
                                </button>
                              </>
                            ) : null}
                            {item.threadId ? (
                              <button
                                type="button"
                                onClick={() => openThread(item.threadId)}
                                className={canDirectApprove ? "tp-btn tp-btn-secondary tp-btn-xs" : "tp-btn tp-btn-primary tp-btn-xs"}
                              >
                                <span>
                                  {item.kind === "blind_pick"
                                    ? "去选方案"
                                    : canDirectApprove
                                      ? "会话"
                                      : "去处理"}
                                </span>
                                <ArrowRight size={12} />
                              </button>
                            ) : null}
                          </div>
                        </div>
                      </div>
                    );
                  })}

                  {/* Reminder Bucket Inbox Items (Friend Requests, Group Invites, Shared Resources, Notices) */}
                  {reminderItems.map((item) => {
                    const unread = isItemUnread(item);
                    const isBusy = busyId === item.id;
                    const isExpanded = Boolean(expandedIds[item.id]);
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
                                      background: "var(--bg-subtle)",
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
                                    className="mt-2 rounded-[9px] px-3 py-2"
                                    style={{
                                      fontSize: 12.5,
                                      lineHeight: 1.5,
                                      color: "var(--ink-secondary)",
                                      background: "var(--bg-panel)",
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

                    if (item.kind === "group_invite") {
                      const syncParts: string[] = [];
                      if (item.projectName) syncParts.push(`项目：${item.projectName}`);
                      if (item.syncedDocCount) syncParts.push(`${item.syncedDocCount} 篇文档`);
                      if (item.syncedMiniAppCount) syncParts.push(`${item.syncedMiniAppCount} 个小程序`);
                      const syncSummary =
                        item.summary ||
                        item.syncedSummary ||
                        (syncParts.length > 0 ? `已同步 ${syncParts.join(" · ")}` : "群聊上下文与成员已就绪");

                      return (
                        <div
                          key={item.id}
                          onClick={() => toggleExpandAndRead(item)}
                          className="flex cursor-pointer items-start justify-between gap-4 rounded-[14px] px-4 py-3.5 transition-colors hover:bg-[var(--bg-hover)]"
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
                                  {item.title || `${senderName} 邀请你加入群聊「${item.groupName || "协作群"}」`}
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
                                  群聊邀请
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
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleGoToGroup(item);
                              }}
                              className="tp-btn tp-btn-secondary tp-btn-xs"
                            >
                              前往群聊
                              <ArrowRight size={12} />
                            </button>
                          </div>
                        </div>
                      );
                    }

                    if (item.kind === "resource_shared") {
                      const isMiniApp = item.resourceKind === "mini_app" || Boolean(item.miniAppId || item.miniAppName);
                      const resTitle =
                        item.docTitle || item.miniAppName || item.resourceTitle || (isMiniApp ? "小程序" : "文档");
                      const typeLabel = isMiniApp ? "共享小程序" : "共享文档";

                      return (
                        <div
                          key={item.id}
                          onClick={() => toggleExpandAndRead(item)}
                          className="flex cursor-pointer items-start justify-between gap-4 rounded-[14px] px-4 py-3.5 transition-colors hover:bg-[var(--bg-hover)]"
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
                                  {item.title || `${senderName} 向你共享了「${resTitle}」`}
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
                                  {isMiniApp ? <LayoutGrid size={11} /> : <FileText size={11} />}
                                  {typeLabel}
                                </span>
                                {unread ? (
                                  <span
                                    className="h-1.5 w-1.5 rounded-full"
                                    style={{ background: "var(--ink-primary)" }}
                                  />
                                ) : null}
                              </div>
                              {item.summary || item.body ? (
                                <div className="mt-1" style={{ fontSize: 12.5, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                                  {item.summary || item.body}
                                </div>
                              ) : null}
                            </div>
                          </div>

                          <div className="flex shrink-0 flex-col items-end gap-2">
                            <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                              {formatRelativeTime(item.createdAt)}
                            </span>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleViewResource(item);
                              }}
                              className="tp-btn tp-btn-secondary tp-btn-xs"
                            >
                              去查看
                              <ArrowRight size={12} />
                            </button>
                          </div>
                        </div>
                      );
                    }

                    // Calm neutral notification / alert card — click expands & automatically marks read
                    const noticeTitle =
                      item.title ||
                      (item.kind === "friend_removed"
                        ? `${senderName} 已解除与你的好友关系`
                        : item.kind === "group_removed"
                          ? `你已被移出群聊「${item.groupName || "协作群"}」`
                          : "系统提醒");
                    const noticeBody =
                      item.body ||
                      item.message ||
                      item.summary ||
                      (item.kind === "friend_removed"
                        ? "历史对话记录已保留在本地，可随时查看或清理。"
                        : "该群聊的本地历史记录仍保存在你的设备中。");

                    return (
                      <div
                        key={item.id}
                        onClick={() => toggleExpandAndRead(item)}
                        className="flex cursor-pointer items-start justify-between gap-4 rounded-[14px] px-4 py-3 transition-colors hover:bg-[var(--bg-hover)]"
                        style={{
                          background: "var(--bg-panel)",
                          border: unread
                            ? "0.5px solid var(--edge-strong)"
                            : "0.5px solid var(--edge-hairline)",
                        }}
                      >
                        <div className="flex min-w-0 items-start gap-3">
                          <div
                            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full"
                            style={{ background: "var(--bg-subtle)", color: "var(--ink-tertiary)" }}
                          >
                            <Info size={15} />
                          </div>
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span
                                style={{
                                  fontSize: 13.5,
                                  fontWeight: unread ? 500 : 400,
                                  color: unread ? "var(--ink-primary)" : "var(--ink-secondary)",
                                }}
                              >
                                {noticeTitle}
                              </span>
                              {unread ? (
                                <span
                                  className="h-1.5 w-1.5 rounded-full"
                                  style={{ background: "var(--ink-primary)" }}
                                />
                              ) : null}
                            </div>
                            <div
                              className={cn("mt-0.5", !isExpanded && "line-clamp-2")}
                              style={{ fontSize: 12.5, fontWeight: 400, color: "var(--ink-muted)" }}
                            >
                              {noticeBody}
                            </div>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                            {formatRelativeTime(item.createdAt)}
                          </span>
                          {isExpanded ? (
                            <ChevronUp size={13} style={{ color: "var(--ink-muted)" }} />
                          ) : (
                            <ChevronDown size={13} style={{ color: "var(--ink-muted)" }} />
                          )}
                        </div>
                      </div>
                    );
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
                  title="邮箱摘要为空"
                  body="点击右上角「立即巡检」，个人助理将按你的关注规则汇总 Gmail、飞书、Lark、iMessage、微信、WhatsApp 与 Telegram 中的高价值消息。"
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
                mailboxItems.map((item) => {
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
                                background: "var(--bg-subtle)",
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
                              className="mt-2 whitespace-pre-wrap rounded-[10px] px-3 py-2.5"
                              style={{
                                background: "var(--bg-panel)",
                                border: "0.5px solid var(--edge-hairline)",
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

                      {/* Assistant Feedback Pills: 以后必推 / 少推此类 */}
                      <div
                        className="flex flex-wrap items-center justify-between gap-2 pt-2"
                        style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={isFeedbackBusy}
                            onClick={() => void handleSubmitFeedback(item, "always")}
                            className="tp-press inline-flex h-[26px] items-center gap-1.5 rounded-full px-2.5 transition-colors cursor-pointer disabled:opacity-50"
                            style={{
                              fontSize: 11.5,
                              fontWeight: activeFeedback === "always" ? 500 : 400,
                              background:
                                activeFeedback === "always" ? "var(--ink-primary)" : "var(--bg-panel)",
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
                            onClick={() => void handleSubmitFeedback(item, "less")}
                            className="tp-press inline-flex h-[26px] items-center gap-1.5 rounded-full px-2.5 transition-colors cursor-pointer disabled:opacity-50"
                            style={{
                              fontSize: 11.5,
                              fontWeight: activeFeedback === "less" ? 500 : 400,
                              background:
                                activeFeedback === "less" ? "var(--ink-primary)" : "var(--bg-panel)",
                              color:
                                activeFeedback === "less" ? "var(--bg-canvas)" : "var(--ink-secondary)",
                              border:
                                activeFeedback === "less"
                                  ? "0.5px solid var(--ink-primary)"
                                  : "0.5px solid var(--edge-hairline)",
                            }}
                          >
                            <BellOff size={11.5} />
                            <span>{isZh ? "少推此类" : t("inbox.feedback_less", "Show Less")}</span>
                          </button>
                        </div>

                        {activeFeedback ? (
                          <span style={{ fontSize: 11, fontWeight: 400, color: "var(--ink-muted)" }}>
                            {activeFeedback === "always"
                              ? "已记入个人助理优先关注规则"
                              : "已记入降噪过滤规则"}
                          </span>
                        ) : item.threadId ? (
                          <button
                            type="button"
                            onClick={() => openThread(item.threadId!)}
                            className="tp-btn tp-btn-ghost tp-btn-xs"
                          >
                            <span>查看会话</span>
                            <ArrowRight size={11.5} />
                          </button>
                        ) : null}
                      </div>
                    </article>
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
