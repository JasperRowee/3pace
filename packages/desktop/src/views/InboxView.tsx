import type { AppBootstrapSnapshot, NeedsYouItem } from "@3pace/shared";
import { Button, PersonAvatar, cn } from "@3pace/ui";
import {
  ArrowRight,
  Bell,
  BellOff,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronUp,
  Mail,
  Monitor,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { EmptyState, PageHeader } from "../components/Page.tsx";
import { desktopApi, type InboxItemClient } from "../lib/api.ts";
import { Markdown } from "../lib/markdown.tsx";
import { useAppState } from "../state/AppStateContext.tsx";
import { useI18n } from "../state/I18nContext.tsx";

export type InboxCategory =
  | "program_push"
  | "invite"
  | "approval"
  | "email"
  | "proactive_push";

type InboxFilterTab = "all" | InboxCategory;

type ExtendedInboxKind =
  | InboxItemClient["kind"]
  | "project_invite"
  | "email"
  | "script_routine_alert"
  | "approval";

type ExtendedInboxItem = Omit<InboxItemClient, "kind" | "sourceChannel" | "status"> & {
  kind: ExtendedInboxKind;
  status?: InboxItemClient["status"] | "info";
  sourceChannel?: InboxItemClient["sourceChannel"] | "email" | "mail" | "outlook" | "imap";
  projectId?: string;
  title?: string;
  body?: string;
  draftReply?: string;
  fromEmail?: string;
  emailSubject?: string;
  emailTo?: string;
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

type UnifiedFeedEntry =
  | {
      entryType: "needs_you";
      id: string;
      category: "approval";
      createdAt: number;
      unread: boolean;
      needsYou: ExtendedNeedsYouItem;
    }
  | {
      entryType: "inbox";
      id: string;
      category: InboxCategory;
      createdAt: number;
      unread: boolean;
      item: ExtendedInboxItem;
    };

const EMAIL_SOURCE_CHANNELS = new Set([
  "gmail",
  "email",
  "mail",
  "outlook",
  "imap",
  "feishu",
  "lark",
]);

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

const CATEGORY_META: Record<
  InboxCategory,
  { label: string; shortLabel: string }
> = {
  program_push: { label: "程序推送", shortLabel: "程序推送" },
  invite: { label: "邀请", shortLabel: "邀请" },
  approval: { label: "审批", shortLabel: "审批" },
  email: { label: "邮件", shortLabel: "邮件" },
  proactive_push: { label: "主动推送", shortLabel: "主动推送" },
};

const FILTER_TABS: Array<{ id: InboxFilterTab; label: string }> = [
  { id: "all", label: "全部" },
  { id: "program_push", label: "程序推送" },
  { id: "invite", label: "邀请" },
  { id: "approval", label: "审批" },
  { id: "email", label: "邮件" },
  { id: "proactive_push", label: "主动推送" },
];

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

function resolveInboxCategory(item: ExtendedInboxItem): InboxCategory {
  const raw = typeof item.category === "string" ? item.category.trim().toLowerCase() : "";
  if (raw === "program_push" || raw === "程序推送" || raw === "script" || raw === "routine") {
    return "program_push";
  }
  if (raw === "invite" || raw === "邀请") return "invite";
  if (raw === "approval" || raw === "审批") return "approval";
  if (raw === "email" || raw === "mail" || raw === "邮件") return "email";
  if (raw === "proactive_push" || raw === "主动推送" || raw === "proactive") {
    return "proactive_push";
  }

  // Fallback client-side mapping from kind / sourceChannel / bucket
  if (item.kind === "script_routine_alert") return "program_push";
  if (
    item.kind === "friend_request" ||
    item.kind === "group_invite" ||
    item.kind === "project_invite" ||
    isProjectInviteItem(item)
  ) {
    return "invite";
  }
  if (item.kind === "approval" || item.metadata?.isApproval === true) {
    return "approval";
  }
  const ch = item.sourceChannel?.toLowerCase() ?? "";
  if (item.kind === "email" || (ch && EMAIL_SOURCE_CHANNELS.has(ch))) {
    return "email";
  }
  return "proactive_push";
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

function getRepeatCount(item: ExtendedInboxItem): number {
  const raw = item.metadata?.repeatCount;
  const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : 0;
  return Number.isFinite(n) && n > 1 ? Math.floor(n) : 0;
}

function getFullItemBody(item: ExtendedInboxItem): string {
  const body = (item.body ?? "").trim();
  const metaBody = typeof item.metadata?.body === "string" ? item.metadata.body.trim() : "";
  const summary = (item.summary ?? "").trim();
  const message = (item.message ?? "").trim();
  const greeting = (item.greeting ?? "").trim();
  const syncedSummary = (item.syncedSummary ?? "").trim();
  return body || metaBody || summary || message || greeting || syncedSummary || "";
}

function getEmailMetadata(item: ExtendedInboxItem): {
  sender: string;
  senderEmail: string;
  subject: string;
  draftReply: string;
  channel: string;
} {
  const meta = item.metadata ?? {};
  const fromEmail =
    item.fromEmail ||
    (typeof meta.fromEmail === "string" ? meta.fromEmail : "") ||
    (typeof meta.senderEmail === "string" ? meta.senderEmail : "") ||
    (typeof meta.from === "string" ? meta.from : "");
  const sender = item.fromName || fromEmail || "未知发件人";
  const subject =
    item.emailSubject ||
    (typeof meta.subject === "string" ? meta.subject : "") ||
    item.title ||
    item.summary?.slice(0, 72) ||
    "无主题邮件";
  const draftReply =
    item.draftReply ||
    (typeof meta.draftReply === "string" ? meta.draftReply : "") ||
    "";
  return {
    sender,
    senderEmail: fromEmail || item.emailTo || "",
    subject,
    draftReply,
    channel: formatSourceChannel(item.sourceChannel),
  };
}

function CategoryGlyph({ category, size = 15 }: { category: InboxCategory; size?: number }) {
  switch (category) {
    case "program_push":
      return <Terminal size={size} strokeWidth={1.65} />;
    case "invite":
      return <UserPlus size={size} strokeWidth={1.65} />;
    case "approval":
      return <ShieldCheck size={size} strokeWidth={1.65} />;
    case "email":
      return <Mail size={size} strokeWidth={1.65} />;
    case "proactive_push":
      return <Sparkles size={size} strokeWidth={1.65} />;
  }
}

function MonochromeTag({ children }: { children: React.ReactNode }) {
  return (
    <span
      className="inline-flex shrink-0 items-center rounded-md px-1.5 py-0.5"
      style={{
        fontSize: 10.5,
        fontWeight: 500,
        background: "var(--bg-subtle)",
        color: "var(--ink-secondary)",
        border: "0.5px solid var(--edge-hairline)",
      }}
    >
      {children}
    </span>
  );
}

function RepeatCountPill({ count }: { count: number }) {
  if (count <= 1) return null;
  return (
    <span
      className="tp-tabular inline-flex shrink-0 items-center rounded-full px-1.5 py-0.5"
      title={`已合并 ${count} 次重复提醒`}
      style={{
        fontSize: 10.5,
        fontWeight: 600,
        background: "var(--bg-subtle)",
        border: "0.5px solid var(--edge-hairline)",
        color: "var(--ink-secondary)",
      }}
    >
      ×{count}
    </span>
  );
}

export function InboxView() {
  const { snapshot, refreshSnapshot, openThread, setActiveSection } = useAppState();
  const { locale, t } = useI18n();
  const isZh = locale === "zh-CN";

  const [activeFilter, setActiveFilter] = useState<InboxFilterTab>("all");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [markingAll, setMarkingAll] = useState(false);
  const [clearingRead, setClearingRead] = useState(false);
  const [deletingIds, setDeletingIds] = useState<Record<string, boolean>>({});
  const [optimisticDeletedIds, setOptimisticDeletedIds] = useState<Record<string, boolean>>({});
  const [scanning, setScanning] = useState(false);
  const [scanNotice, setScanNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [dismissedNeedsYouIds, setDismissedNeedsYouIds] = useState<Record<string, boolean>>({});
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [optimisticReadIds, setOptimisticReadIds] = useState<Record<string, boolean>>({});
  const [feedbackBusyId, setFeedbackBusyId] = useState<string | null>(null);
  const [optimisticFeedback, setOptimisticFeedback] = useState<Record<string, "always" | "less">>({});
  const [showMutedDrawer, setShowMutedDrawer] = useState(false);

  // Direct email reply state per item
  const [replyOpenIds, setReplyOpenIds] = useState<Record<string, boolean>>({});
  const [replyBodies, setReplyBodies] = useState<Record<string, string>>({});
  const [replySubjects, setReplySubjects] = useState<Record<string, string>>({});
  const [replyRecipients, setReplyRecipients] = useState<Record<string, string>>({});
  const [replyBusyId, setReplyBusyId] = useState<string | null>(null);
  const [replyFeedback, setReplyFeedback] = useState<
    Record<string, { ok: boolean; message: string }>
  >({});

  const didInitialAutoMarkRef = useRef(false);
  const autoMarkedIdsRef = useRef<Set<string>>(new Set());
  const autoMarkingRef = useRef(false);

  const rawInbox = useMemo<ExtendedInboxItem[]>(() => {
    const list = (snapshot as SnapshotWithInbox).inbox ?? [];
    return [...list]
      .filter((item) => !optimisticDeletedIds[item.id])
      .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  }, [snapshot, optimisticDeletedIds]);

  // Auto-mark unread non-pending items as read on entering Inbox
  useEffect(() => {
    const unreadNonPendingIds = rawInbox
      .filter(
        (item) =>
          !item.read &&
          item.status !== "pending" &&
          !autoMarkedIdsRef.current.has(item.id),
      )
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

  const allNeedsYou = useMemo<ExtendedNeedsYouItem[]>(() => {
    return ([...(snapshot.needsYou ?? [])] as ExtendedNeedsYouItem[])
      .filter((item) => !dismissedNeedsYouIds[item.id])
      .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  }, [snapshot.needsYou, dismissedNeedsYouIds]);

  const isItemUnread = (item: ExtendedInboxItem): boolean => {
    if (optimisticReadIds[item.id]) return false;
    return !item.read || item.status === "pending";
  };

  const activeInboxItems = useMemo(
    () =>
      rawInbox.filter((item) => {
        const fb = optimisticFeedback[item.id] ?? item.feedback ?? null;
        return fb !== "less";
      }),
    [rawInbox, optimisticFeedback],
  );

  const mutedInboxItems = useMemo(
    () =>
      rawInbox.filter((item) => {
        const fb = optimisticFeedback[item.id] ?? item.feedback ?? null;
        return fb === "less";
      }),
    [rawInbox, optimisticFeedback],
  );

  const unifiedEntries = useMemo<UnifiedFeedEntry[]>(() => {
    const entries: UnifiedFeedEntry[] = [];
    for (const ny of allNeedsYou) {
      entries.push({
        entryType: "needs_you",
        id: `ny:${ny.id}`,
        category: "approval",
        createdAt: ny.createdAt ?? 0,
        unread: true,
        needsYou: ny,
      });
    }
    for (const item of activeInboxItems) {
      entries.push({
        entryType: "inbox",
        id: `inbox:${item.id}`,
        category: resolveInboxCategory(item),
        createdAt: item.createdAt ?? 0,
        unread: isItemUnread(item),
        item,
      });
    }
    return entries.sort((a, b) => b.createdAt - a.createdAt);
  }, [allNeedsYou, activeInboxItems, optimisticReadIds]);

  const categoryCounts = useMemo(() => {
    const counts: Record<InboxFilterTab, number> = {
      all: unifiedEntries.length,
      program_push: 0,
      invite: 0,
      approval: 0,
      email: 0,
      proactive_push: 0,
    };
    for (const entry of unifiedEntries) {
      counts[entry.category] += 1;
    }
    return counts;
  }, [unifiedEntries]);

  const visibleEntries = useMemo(() => {
    if (activeFilter === "all") return unifiedEntries;
    return unifiedEntries.filter((entry) => entry.category === activeFilter);
  }, [unifiedEntries, activeFilter]);

  const markableUnreadCount = useMemo(
    () => activeInboxItems.filter((item) => !item.read && !optimisticReadIds[item.id]).length,
    [activeInboxItems, optimisticReadIds],
  );

  const clearableReadCount = useMemo(
    () =>
      rawInbox.filter(
        (item) => (item.read || optimisticReadIds[item.id]) && item.status !== "pending",
      ).length,
    [rawInbox, optimisticReadIds],
  );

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

  const handleMarkAllRead = async () => {
    if (markableUnreadCount === 0 || markingAll) return;
    setMarkingAll(true);
    try {
      const ids = activeInboxItems
        .filter((item) => !item.read && !optimisticReadIds[item.id])
        .map((item) => item.id);
      setOptimisticReadIds((prev) => {
        const next = { ...prev };
        for (const id of ids) next[id] = true;
        return next;
      });
      const ok = await desktopApi.markInboxRead({ bucket: "all" });
      if (ok) await refreshSnapshot();
    } finally {
      setMarkingAll(false);
    }
  };

  const handleDeleteInboxItem = async (itemId: string) => {
    if (deletingIds[itemId]) return;
    setDeletingIds((prev) => ({ ...prev, [itemId]: true }));
    setOptimisticDeletedIds((prev) => ({ ...prev, [itemId]: true }));
    setActionError(null);
    try {
      const ok = await desktopApi.deleteInboxItem(itemId);
      if (ok) {
        await refreshSnapshot();
      } else {
        setOptimisticDeletedIds((prev) => {
          const next = { ...prev };
          delete next[itemId];
          return next;
        });
        setActionError("删除消息失败，请稍后重试");
      }
    } catch {
      setOptimisticDeletedIds((prev) => {
        const next = { ...prev };
        delete next[itemId];
        return next;
      });
      setActionError("删除消息失败，请检查网络连接");
    } finally {
      setDeletingIds((prev) => {
        const next = { ...prev };
        delete next[itemId];
        return next;
      });
    }
  };

  const handleClearReadInbox = async () => {
    if (clearingRead || clearableReadCount === 0) return;
    setClearingRead(true);
    setActionError(null);
    try {
      const res = await desktopApi.clearReadInbox();
      if (res.ok) {
        await refreshSnapshot();
        setScanNotice(
          typeof res.deletedCount === "number"
            ? `已清空 ${res.deletedCount} 条已读消息`
            : "已清空所有已读消息",
        );
      } else {
        setActionError("清空已读失败，请稍后重试");
      }
    } catch {
      setActionError("清空已读失败，请检查网络连接");
    } finally {
      setClearingRead(false);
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
    const prevVal = optimisticFeedback[item.id];
    setOptimisticFeedback((prev) => ({ ...prev, [item.id]: feedback }));
    autoMarkItemRead(item);
    try {
      const res = await desktopApi.submitInboxFeedback(item.id, feedback);
      if (res.ok) {
        await refreshSnapshot();
      } else {
        setOptimisticFeedback((prev) => {
          const next = { ...prev };
          if (prevVal === undefined) delete next[item.id];
          else next[item.id] = prevVal;
          return next;
        });
        setActionError(
          feedback === "less"
            ? "设置「不再推送」失败，请稍后重试"
            : "设置「以后必推」失败，请稍后重试",
        );
      }
    } catch {
      setOptimisticFeedback((prev) => {
        const next = { ...prev };
        if (prevVal === undefined) delete next[item.id];
        else next[item.id] = prevVal;
        return next;
      });
      setActionError("更新推送偏好失败，请检查网络连接");
    } finally {
      setFeedbackBusyId(null);
    }
  };

  const openEmailReplyComposer = (item: ExtendedInboxItem) => {
    const meta = getEmailMetadata(item);
    setReplyOpenIds((prev) => ({ ...prev, [item.id]: true }));
    setExpandedIds((prev) => ({ ...prev, [item.id]: true }));
    setReplyBodies((prev) =>
      prev[item.id] !== undefined ? prev : { ...prev, [item.id]: meta.draftReply },
    );
    setReplySubjects((prev) =>
      prev[item.id] !== undefined
        ? prev
        : {
            ...prev,
            [item.id]: meta.subject.toLowerCase().startsWith("re:")
              ? meta.subject
              : `Re: ${meta.subject}`,
          },
    );
    setReplyRecipients((prev) =>
      prev[item.id] !== undefined ? prev : { ...prev, [item.id]: meta.senderEmail || meta.sender },
    );
    autoMarkItemRead(item);
  };

  const handleSendDirectEmailReply = async (item: ExtendedInboxItem) => {
    const meta = getEmailMetadata(item);
    const body = (replyBodies[item.id] ?? meta.draftReply ?? "").trim();
    const subject = (
      replySubjects[item.id] ??
      (meta.subject.toLowerCase().startsWith("re:") ? meta.subject : `Re: ${meta.subject}`)
    ).trim();
    const to = (replyRecipients[item.id] ?? meta.senderEmail ?? "").trim();

    if (!body) {
      setReplyFeedback((prev) => ({
        ...prev,
        [item.id]: { ok: false, message: "请输入回复正文后再发送" },
      }));
      return;
    }
    if (replyBusyId === item.id) return;

    setReplyBusyId(item.id);
    setReplyFeedback((prev) => {
      const next = { ...prev };
      delete next[item.id];
      return next;
    });
    autoMarkItemRead(item);

    try {
      const res = await desktopApi.sendInboxDirectEmailReply(item.id, {
        body,
        subject: subject || undefined,
        to: to || undefined,
      });
      if (res.ok) {
        setReplyFeedback((prev) => ({
          ...prev,
          [item.id]: { ok: true, message: "邮件已发送" },
        }));
        setReplyOpenIds((prev) => ({ ...prev, [item.id]: false }));
        await refreshSnapshot();
      } else {
        setReplyFeedback((prev) => ({
          ...prev,
          [item.id]: { ok: false, message: res.error || "发送邮件失败，请稍后重试" },
        }));
      }
    } catch (err) {
      setReplyFeedback((prev) => ({
        ...prev,
        [item.id]: {
          ok: false,
          message:
            err instanceof Error && err.message
              ? `发送邮件失败：${err.message}`
              : "发送邮件失败，请检查网络连接",
        },
      }));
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
        setActionError(res.error || (action === "approve" ? "同意远程控制失败" : "拒绝远程控制失败"));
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
        ok = await desktopApi.resolveActionCard(
          item.actionCardId,
          approve ? "approved_once" : "denied",
        );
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
        setActionError(errMsg || (approve ? "审批同意失败，可前往会话中处理" : "拒绝操作失败"));
        if (item.threadId) openThread(item.threadId);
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
      if (!ok) {
        setDismissedNeedsYouIds((prev) => ({ ...prev, [item.id]: true }));
      }
      await refreshSnapshot();
    } finally {
      setBusyId(null);
    }
  };

  const handleRespondInvite = async (
    item: ExtendedInboxItem,
    action: "accept" | "ignore" | "read",
  ) => {
    setBusyId(item.id);
    setActionError(null);
    try {
      const res = await desktopApi.respondInboxItem(item.id, action);
      if (res.ok) {
        await refreshSnapshot();
      } else {
        setActionError(res.error || (action === "accept" ? "同意请求失败" : "忽略请求失败"));
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleGoToGroup = (item: ExtendedInboxItem) => {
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

  const renderDeleteButton = (itemId: string) => {
    const isDeleting = Boolean(deletingIds[itemId]);
    return (
      <button
        type="button"
        disabled={isDeleting}
        aria-label="删除此条消息"
        title="删除"
        onClick={(e) => {
          e.stopPropagation();
          void handleDeleteInboxItem(itemId);
        }}
        className="tp-press inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-[var(--ink-muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--status-danger)] disabled:opacity-40"
      >
        <Trash2 size={13} strokeWidth={1.65} />
      </button>
    );
  };

  const renderNeedsYouCard = (ny: ExtendedNeedsYouItem) => {
    const isBusy = busyId === ny.id;
    const isRemote = Boolean(ny.remoteSessionId);
    const approvalsLabel =
      typeof ny.requiredApprovals === "number" && ny.requiredApprovals > 1
        ? `已批 ${ny.approvedCount ?? 0}/${ny.requiredApprovals}`
        : null;

    return (
      <div
        key={`ny:${ny.id}`}
        className="rounded-xl px-4 py-3.5 transition-colors"
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        <div className="flex items-start gap-3">
          <div
            className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
            style={{
              background: "var(--bg-subtle)",
              color: "var(--ink-secondary)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            {isRemote ? <Monitor size={15} strokeWidth={1.65} /> : <ShieldCheck size={15} strokeWidth={1.65} />}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: "var(--ink-primary)" }} />
                <span
                  className="truncate"
                  style={{ fontSize: 13.5, fontWeight: 550, color: "var(--ink-primary)" }}
                >
                  {ny.threadTitle || (isRemote ? "远程屏幕控制请求" : "待审批操作")}
                </span>
                <MonochromeTag>{isRemote ? "远程控制" : "审批"}</MonochromeTag>
                {approvalsLabel ? <MonochromeTag>{approvalsLabel}</MonochromeTag> : null}
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                  {formatRelativeTime(ny.createdAt)}
                </span>
                <button
                  type="button"
                  disabled={isBusy}
                  aria-label="关闭此审批"
                  title="忽略"
                  onClick={() => void handleDismissNeedsYou(ny)}
                  className="tp-press inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-[var(--ink-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                >
                  <X size={13} strokeWidth={1.65} />
                </button>
              </div>
            </div>

            {ny.summary ? (
              <p
                className="mt-1.5 whitespace-pre-wrap"
                style={{ fontSize: 13, lineHeight: 1.55, color: "var(--ink-secondary)" }}
              >
                {ny.summary}
              </p>
            ) : null}

            <div className="mt-3 flex flex-wrap items-center gap-2">
              {isRemote ? (
                <>
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={isBusy}
                    onClick={() => void handleRespondRemoteControl(ny, "approve")}
                  >
                    <Check size={13} />
                    <span>同意控制</span>
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={isBusy}
                    onClick={() => void handleRespondRemoteControl(ny, "deny")}
                  >
                    <X size={13} />
                    <span>拒绝</span>
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={isBusy}
                    onClick={() => void handleResolveApproval(ny, true)}
                  >
                    <Check size={13} />
                    <span>同意</span>
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={isBusy}
                    onClick={() => void handleResolveApproval(ny, false)}
                  >
                    <X size={13} />
                    <span>拒绝</span>
                  </Button>
                </>
              )}
              {ny.threadId ? (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => openThread(ny.threadId!)}
                >
                  <span>查看会话</span>
                  <ArrowRight size={12.5} />
                </Button>
              ) : null}
            </div>
          </div>
        </div>
      </div>
    );
  };

  const renderInboxItemCard = (item: ExtendedInboxItem, category: InboxCategory) => {
    const unread = isItemUnread(item);
    const expanded = Boolean(expandedIds[item.id]);
    const isBusy = busyId === item.id;
    const fullBody = getFullItemBody(item);
    const repeatCount = getRepeatCount(item);
    const currentFeedback = optimisticFeedback[item.id] ?? item.feedback ?? null;

    if (category === "email") {
      const emailMeta = getEmailMetadata(item);
      const replyOpen = Boolean(replyOpenIds[item.id]);
      const draftBody = replyBodies[item.id] ?? emailMeta.draftReply;
      const draftSubject =
        replySubjects[item.id] ??
        (emailMeta.subject.toLowerCase().startsWith("re:")
          ? emailMeta.subject
          : `Re: ${emailMeta.subject}`);
      const draftTo = replyRecipients[item.id] ?? emailMeta.senderEmail ?? "";
      const isSendingReply = replyBusyId === item.id;
      const feedbackState = replyFeedback[item.id];

      return (
        <div
          key={`inbox:${item.id}`}
          className="rounded-xl px-4 py-3.5 transition-colors"
          style={{
            background: "var(--bg-elevated)",
            border: "0.5px solid var(--edge-hairline)",
          }}
        >
          <div className="flex items-start gap-3">
            <div
              className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
              style={{
                background: "var(--bg-subtle)",
                color: "var(--ink-secondary)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              <Mail size={15} strokeWidth={1.65} />
            </div>

            <div className="min-w-0 flex-1">
              <div
                role="button"
                tabIndex={0}
                onClick={() => toggleExpandAndRead(item)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    toggleExpandAndRead(item);
                  }
                }}
                className="cursor-pointer"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    {unread ? (
                      <span
                        className="h-1.5 w-1.5 shrink-0 rounded-full"
                        style={{ background: "var(--ink-primary)" }}
                      />
                    ) : null}
                    <span
                      className="truncate"
                      style={{
                        fontSize: 13.5,
                        fontWeight: unread ? 600 : 500,
                        color: "var(--ink-primary)",
                      }}
                    >
                      {emailMeta.subject}
                    </span>
                    <MonochromeTag>{emailMeta.channel}</MonochromeTag>
                    {emailMeta.draftReply ? <MonochromeTag>已草拟回复</MonochromeTag> : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                      {formatRelativeTime(item.createdAt)}
                    </span>
                    {renderDeleteButton(item.id)}
                    <span className="text-[var(--ink-muted)]">
                      {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                    </span>
                  </div>
                </div>

                {/* Real email metadata line */}
                <div
                  className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5"
                  style={{ fontSize: 12, color: "var(--ink-tertiary)" }}
                >
                  <span>
                    发件人：<strong style={{ fontWeight: 500, color: "var(--ink-secondary)" }}>{emailMeta.sender}</strong>
                    {emailMeta.senderEmail && emailMeta.senderEmail !== emailMeta.sender
                      ? ` <${emailMeta.senderEmail}>`
                      : ""}
                  </span>
                  <span>主题：{emailMeta.subject}</span>
                </div>

                {!expanded && fullBody ? (
                  <p
                    className="mt-1.5 line-clamp-2"
                    style={{ fontSize: 12.5, lineHeight: 1.55, color: "var(--ink-secondary)" }}
                  >
                    {fullBody}
                  </p>
                ) : null}
              </div>

              {expanded ? (
                <div
                  className="mt-3 rounded-lg px-3.5 py-3"
                  style={{
                    background: "var(--bg-canvas)",
                    border: "0.5px solid var(--edge-hairline)",
                    fontSize: 13,
                    lineHeight: 1.65,
                    color: "var(--ink-primary)",
                  }}
                >
                  {fullBody ? (
                    <Markdown text={fullBody} />
                  ) : (
                    <span style={{ color: "var(--ink-muted)" }}>暂无邮件正文内容</span>
                  )}
                </div>
              ) : null}

              {/* Action row */}
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    variant={replyOpen ? "primary" : "secondary"}
                    size="sm"
                    onClick={() => {
                      if (replyOpen) {
                        setReplyOpenIds((prev) => ({ ...prev, [item.id]: false }));
                      } else {
                        openEmailReplyComposer(item);
                      }
                    }}
                  >
                    <Send size={12.5} />
                    <span>{replyOpen ? "收起回复" : emailMeta.draftReply ? "编辑并发送回复" : "回复邮件"}</span>
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => toggleExpandAndRead(item)}
                  >
                    <span>{expanded ? "收起正文" : "查看全文"}</span>
                  </Button>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={feedbackBusyId === item.id}
                    onClick={() => void handleSubmitFeedback(item, "less")}
                    className="tp-press inline-flex cursor-pointer items-center gap-1 rounded-md border-0 bg-transparent px-2 py-1 text-[var(--ink-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                    style={{ fontSize: 11.5 }}
                  >
                    <BellOff size={12} />
                    <span>不再推送</span>
                  </button>
                </div>
              </div>

              {feedbackState ? (
                <div
                  className="mt-2.5 flex items-center gap-1.5 rounded-lg px-3 py-1.5"
                  style={{
                    fontSize: 12,
                    background: feedbackState.ok
                      ? "var(--bg-subtle)"
                      : "color-mix(in srgb, var(--status-danger) 10%, transparent)",
                    color: feedbackState.ok ? "var(--ink-primary)" : "var(--status-danger)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  {feedbackState.ok ? <Check size={13} /> : <X size={13} />}
                  <span>{feedbackState.message}</span>
                </div>
              ) : null}

              {/* Real direct email reply composer */}
              {replyOpen ? (
                <div
                  className="mt-3 flex flex-col gap-2 rounded-xl p-3"
                  style={{
                    background: "var(--bg-canvas)",
                    border: "0.5px solid var(--edge-strong)",
                  }}
                >
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <label className="flex items-center gap-2 rounded-lg px-2.5 py-1.5" style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}>
                      <span className="shrink-0" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>收件人</span>
                      <input
                        type="text"
                        value={draftTo}
                        onChange={(e) =>
                          setReplyRecipients((prev) => ({ ...prev, [item.id]: e.target.value }))
                        }
                        placeholder="recipient@example.com"
                        className="min-w-0 flex-1 bg-transparent outline-none"
                        style={{ fontSize: 12.5, color: "var(--ink-primary)" }}
                      />
                    </label>
                    <label className="flex items-center gap-2 rounded-lg px-2.5 py-1.5" style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}>
                      <span className="shrink-0" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>主题</span>
                      <input
                        type="text"
                        value={draftSubject}
                        onChange={(e) =>
                          setReplySubjects((prev) => ({ ...prev, [item.id]: e.target.value }))
                        }
                        placeholder="邮件主题"
                        className="min-w-0 flex-1 bg-transparent outline-none"
                        style={{ fontSize: 12.5, color: "var(--ink-primary)" }}
                      />
                    </label>
                  </div>

                  <textarea
                    rows={5}
                    value={draftBody}
                    onChange={(e) =>
                      setReplyBodies((prev) => ({ ...prev, [item.id]: e.target.value }))
                    }
                    placeholder="输入要直接发送的邮件正文…"
                    className="w-full resize-y rounded-lg px-3 py-2 outline-none"
                    style={{
                      background: "var(--bg-elevated)",
                      border: "0.5px solid var(--edge-hairline)",
                      fontSize: 13,
                      lineHeight: 1.6,
                      color: "var(--ink-primary)",
                    }}
                  />

                  <div className="flex items-center justify-between gap-2">
                    <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                      {emailMeta.draftReply
                        ? "已预填 AI 草稿，可直接修改并发送真实邮件。"
                        : "将通过已连接的邮箱直接发送邮件。"}
                    </span>
                    <div className="flex items-center gap-2">
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={isSendingReply}
                        onClick={() => setReplyOpenIds((prev) => ({ ...prev, [item.id]: false }))}
                      >
                        取消
                      </Button>
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={isSendingReply || !draftBody.trim()}
                        onClick={() => void handleSendDirectEmailReply(item)}
                      >
                        <Send size={12.5} />
                        <span>{isSendingReply ? "发送中…" : "发送邮件"}</span>
                      </Button>
                    </div>
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        </div>
      );
    }

    if (category === "invite") {
      const isFriendReq = item.kind === "friend_request";
      const isProjectInvite = isProjectInviteItem(item);
      const isPending = item.status === "pending";
      const isAccepted = item.status === "accepted";
      const inviteTitle = isFriendReq
        ? `${item.fromName || "有人"} 请求添加你为好友`
        : isProjectInvite
          ? `${item.fromName || "团队成员"} 邀请你加入项目「${item.projectName || item.resourceTitle || "未命名项目"}」`
          : `${item.fromName || "有人"} 邀请你加入群聊「${item.groupName || "群聊"}」`;

      return (
        <div
          key={`inbox:${item.id}`}
          className="rounded-xl px-4 py-3.5 transition-colors"
          style={{
            background: "var(--bg-elevated)",
            border: "0.5px solid var(--edge-hairline)",
          }}
        >
          <div className="flex items-start gap-3">
            {item.fromName ? (
              <PersonAvatar name={item.fromName} avatarUrl={item.fromAvatarUrl} size={32} />
            ) : (
              <div
                className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
                style={{
                  background: "var(--bg-subtle)",
                  color: "var(--ink-secondary)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                {isFriendReq ? <UserPlus size={15} strokeWidth={1.65} /> : <Users size={15} strokeWidth={1.65} />}
              </div>
            )}

            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  {unread ? (
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{ background: "var(--ink-primary)" }}
                    />
                  ) : null}
                  <span
                    className="truncate"
                    style={{
                      fontSize: 13.5,
                      fontWeight: unread ? 600 : 500,
                      color: "var(--ink-primary)",
                    }}
                  >
                    {inviteTitle}
                  </span>
                  <MonochromeTag>
                    {isFriendReq ? "好友申请" : isProjectInvite ? "项目邀请" : "群聊邀请"}
                  </MonochromeTag>
                  {isAccepted ? <MonochromeTag>已同意</MonochromeTag> : null}
                  {item.status === "ignored" ? <MonochromeTag>已忽略</MonochromeTag> : null}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                    {formatRelativeTime(item.createdAt)}
                  </span>
                  {renderDeleteButton(item.id)}
                </div>
              </div>

              {fullBody ? (
                <p
                  className="mt-1.5 whitespace-pre-wrap"
                  style={{ fontSize: 13, lineHeight: 1.55, color: "var(--ink-secondary)" }}
                >
                  {fullBody}
                </p>
              ) : null}

              <div className="mt-3 flex flex-wrap items-center gap-2">
                {isPending ? (
                  <>
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={isBusy}
                      onClick={() => void handleRespondInvite(item, "accept")}
                    >
                      <Check size={13} />
                      <span>同意</span>
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={isBusy}
                      onClick={() => void handleRespondInvite(item, "ignore")}
                    >
                      <X size={13} />
                      <span>忽略</span>
                    </Button>
                  </>
                ) : isProjectInvite ? (
                  <Button variant="secondary" size="sm" onClick={() => handleGoToTeam(item)}>
                    <span>前往项目</span>
                    <ArrowRight size={12.5} />
                  </Button>
                ) : !isFriendReq ? (
                  <Button variant="secondary" size="sm" onClick={() => handleGoToGroup(item)}>
                    <span>进入群聊</span>
                    <ArrowRight size={12.5} />
                  </Button>
                ) : null}
              </div>
            </div>
          </div>
        </div>
      );
    }

    // program_push, proactive_push, or inbox-stored approval
    const title =
      item.title ||
      (category === "program_push"
        ? (typeof item.metadata?.routineName === "string" && item.metadata.routineName) ||
          item.fromName ||
          "程序定时推送"
        : item.fromName || item.resourceTitle || CATEGORY_META[category].label);

    return (
      <div
        key={`inbox:${item.id}`}
        className="rounded-xl px-4 py-3.5 transition-colors"
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        <div className="flex items-start gap-3">
          <div
            className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
            style={{
              background: "var(--bg-subtle)",
              color: "var(--ink-secondary)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <CategoryGlyph category={category} size={15} />
          </div>

          <div className="min-w-0 flex-1">
            <div
              role="button"
              tabIndex={0}
              onClick={() => toggleExpandAndRead(item)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  toggleExpandAndRead(item);
                }
              }}
              className="cursor-pointer"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  {unread ? (
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{ background: "var(--ink-primary)" }}
                    />
                  ) : null}
                  <span
                    className="truncate"
                    style={{
                      fontSize: 13.5,
                      fontWeight: unread ? 600 : 500,
                      color: "var(--ink-primary)",
                    }}
                  >
                    {title}
                  </span>
                  <MonochromeTag>{CATEGORY_META[category].shortLabel}</MonochromeTag>
                  <RepeatCountPill count={repeatCount} />
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                    {formatRelativeTime(item.createdAt)}
                  </span>
                  {renderDeleteButton(item.id)}
                  <span className="text-[var(--ink-muted)]">
                    {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                  </span>
                </div>
              </div>

              {!expanded && fullBody ? (
                <p
                  className="mt-1.5 line-clamp-2"
                  style={{ fontSize: 12.5, lineHeight: 1.55, color: "var(--ink-secondary)" }}
                >
                  {fullBody}
                </p>
              ) : null}
            </div>

            {expanded ? (
              <div
                className="mt-3 rounded-lg px-3.5 py-3"
                style={{
                  background: "var(--bg-canvas)",
                  border: "0.5px solid var(--edge-hairline)",
                  fontSize: 13,
                  lineHeight: 1.65,
                  color: "var(--ink-primary)",
                }}
              >
                {fullBody ? (
                  <Markdown text={fullBody} />
                ) : (
                  <span style={{ color: "var(--ink-muted)" }}>暂无详细正文</span>
                )}
              </div>
            ) : null}

            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                {fullBody ? (
                  <button
                    type="button"
                    onClick={() => toggleExpandAndRead(item)}
                    className="tp-press inline-flex cursor-pointer items-center gap-1 rounded-md border-0 bg-transparent px-1.5 py-1 text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                    style={{ fontSize: 12 }}
                  >
                    <span>{expanded ? "收起内容" : "展开全文"}</span>
                    {expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                  </button>
                ) : null}
                {item.threadId ? (
                  <button
                    type="button"
                    onClick={() => {
                      autoMarkItemRead(item);
                      openThread(item.threadId!);
                    }}
                    className="tp-press inline-flex cursor-pointer items-center gap-1 rounded-md border-0 bg-transparent px-1.5 py-1 text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                    style={{ fontSize: 12 }}
                  >
                    <span>前往会话</span>
                    <ArrowRight size={12} />
                  </button>
                ) : null}
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={feedbackBusyId === item.id}
                  onClick={() => void handleSubmitFeedback(item, "always")}
                  className={cn(
                    "tp-press inline-flex cursor-pointer items-center gap-1 rounded-md border-0 px-2 py-1 transition-colors",
                    currentFeedback === "always"
                      ? "bg-[var(--bg-subtle)] text-[var(--ink-primary)]"
                      : "bg-transparent text-[var(--ink-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]",
                  )}
                  style={{ fontSize: 11.5 }}
                >
                  <Bell size={11.5} />
                  <span>{currentFeedback === "always" ? "已设为必推" : "以后必推"}</span>
                </button>
                <button
                  type="button"
                  disabled={feedbackBusyId === item.id}
                  onClick={() => void handleSubmitFeedback(item, "less")}
                  className="tp-press inline-flex cursor-pointer items-center gap-1 rounded-md border-0 bg-transparent px-2 py-1 text-[var(--ink-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                  style={{ fontSize: 11.5 }}
                >
                  <BellOff size={11.5} />
                  <span>不再推送</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  };

  const heartbeatLastRun = snapshot.assistantHeartbeat?.lastRunAt ?? null;

  return (
    <div
      className="flex h-full w-full flex-col overflow-hidden"
      style={{ background: "var(--bg-canvas)" }}
    >
      <PageHeader
        title={t("inbox.title", "收件箱")}
        subtitle="统一汇总程序推送、邀请、待审批操作、外部邮件与助理主动推送。"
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
              disabled={markableUnreadCount === 0 || markingAll}
              onClick={() => void handleMarkAllRead()}
            >
              <CheckCheck size={14} />
              <span>{markingAll ? "处理中…" : isZh ? "全部已读" : t("inbox.mark_all_read", "Mark All Read")}</span>
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={clearableReadCount === 0 || clearingRead}
              onClick={() => void handleClearReadInbox()}
              title="清除所有已读且非待处理的消息"
            >
              <Trash2 size={13.5} />
              <span>{clearingRead ? "清空中…" : isZh ? "清空已读" : "Clear Read"}</span>
            </Button>
          </div>
        }
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Restrained monochrome filter pills */}
          <div className="flex flex-wrap items-center gap-1.5">
            {FILTER_TABS.map((tab) => {
              const active = activeFilter === tab.id;
              const count = categoryCounts[tab.id];
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveFilter(tab.id)}
                  className="tp-press inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-1.5 transition-colors"
                  style={{
                    fontSize: 12.5,
                    fontWeight: active ? 550 : 400,
                    background: active ? "var(--ink-primary)" : "var(--bg-panel)",
                    color: active ? "var(--bg-canvas)" : "var(--ink-secondary)",
                    border: active
                      ? "0.5px solid var(--ink-primary)"
                      : "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <span>{tab.label}</span>
                  {count > 0 ? (
                    <span
                      className="tp-tabular"
                      style={{ fontSize: 11, opacity: active ? 0.85 : 0.65 }}
                    >
                      {count}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>

          {heartbeatLastRun ? (
            <span
              className="tp-tabular"
              style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}
            >
              上次巡检：{formatRelativeTime(heartbeatLastRun)}
            </span>
          ) : null}
        </div>
      </PageHeader>

      <div className="flex-1 overflow-y-auto px-8 pb-12">
        <div className="mx-auto flex max-w-[820px] flex-col gap-3">
          {actionError ? (
            <div
              className="flex items-center justify-between gap-3 rounded-xl px-4 py-2.5"
              style={{
                background: "color-mix(in srgb, var(--status-danger) 8%, transparent)",
                border: "0.5px solid color-mix(in srgb, var(--status-danger) 28%, transparent)",
                color: "var(--status-danger)",
                fontSize: 12.5,
              }}
            >
              <span>{actionError}</span>
              <button
                type="button"
                onClick={() => setActionError(null)}
                className="cursor-pointer border-0 bg-transparent text-inherit"
              >
                <X size={14} />
              </button>
            </div>
          ) : null}

          {scanNotice ? (
            <div
              className="flex items-center justify-between gap-3 rounded-xl px-4 py-2.5"
              style={{
                background: "var(--bg-elevated)",
                border: "0.5px solid var(--edge-hairline)",
                color: "var(--ink-secondary)",
                fontSize: 12.5,
              }}
            >
              <span>{scanNotice}</span>
              <button
                type="button"
                onClick={() => setScanNotice(null)}
                className="cursor-pointer border-0 bg-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
              >
                <X size={14} />
              </button>
            </div>
          ) : null}

          {visibleEntries.length === 0 ? (
            <EmptyState
              title={
                activeFilter === "all"
                  ? "收件箱很干净"
                  : `暂无「${FILTER_TABS.find((f) => f.id === activeFilter)?.label ?? ""}」消息`
              }
              body="新的程序推送、邀请、审批、外部邮件和助理主动推送都会统一出现在这里。"
            />
          ) : (
            visibleEntries.map((entry) =>
              entry.entryType === "needs_you"
                ? renderNeedsYouCard(entry.needsYou)
                : renderInboxItemCard(entry.item, entry.category),
            )
          )}

          {mutedInboxItems.length > 0 ? (
            <div className="mt-4">
              <button
                type="button"
                onClick={() => setShowMutedDrawer((v) => !v)}
                className="tp-press inline-flex cursor-pointer items-center gap-1.5 rounded-lg border-0 bg-transparent px-2 py-1 text-[var(--ink-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-secondary)]"
                style={{ fontSize: 12 }}
              >
                <BellOff size={12.5} />
                <span>已折叠「不再推送」的消息（{mutedInboxItems.length}）</span>
                {showMutedDrawer ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
              </button>
              {showMutedDrawer ? (
                <div className="mt-2 flex flex-col gap-2 opacity-75">
                  {mutedInboxItems.map((item) => (
                    <div
                      key={`muted:${item.id}`}
                      className="flex items-center justify-between gap-3 rounded-xl px-3.5 py-2.5"
                      style={{
                        background: "var(--bg-elevated)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      <div className="min-w-0 flex-1">
                        <div
                          className="truncate"
                          style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-secondary)" }}
                        >
                          {item.title || item.fromName || item.summary || "已静音消息"}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => void handleSubmitFeedback(item, "always")}
                        >
                          恢复推送
                        </Button>
                        {renderDeleteButton(item.id)}
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
