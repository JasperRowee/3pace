import React, { useEffect, useMemo, useRef, useState } from "react";
import type {
  ActionCardPayload,
  AppBootstrapSnapshot,
  InboxItem,
  NeedsYouItem,
} from "@3pace/shared";
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Inbox,
  Loader2,
  Mail,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  UserPlus,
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
  onOpenTeam?: (projectId?: string | null) => void;
  onClose: () => void;
  onRefresh?: () => Promise<void>;
}

type InboxBucket = "reminders" | "mailbox";
type UnifiedCategory = "all" | "program" | "invite" | "approval" | "email" | "proactive";

type InboxItemExt = InboxItem & {
  threadId?: string | null;
  groupName?: string | null;
  draftReply?: string | null;
  fromEmail?: string | null;
  subject?: string | null;
};

type ApiWithOptionalRefresh = MobileApiClient & {
  refresh?: () => Promise<void>;
};

const EMAIL_CHANNELS = new Set<string>(["gmail", "email", "mail", "imap", "outlook", "feishu", "lark"]);
const NON_INBOX_EXTERNAL_CHANNELS = new Set<string>([
  "wechat",
  "whatsapp",
  "telegram",
  "imessage",
  "slack",
  "discord",
]);

export function resolveUnifiedInboxCategory(
  item: InboxItemExt,
): Exclude<UnifiedCategory, "all"> | null {
  const kind = String(item.kind ?? "").toLowerCase();
  const ch = String(item.sourceChannel ?? "").toLowerCase();

  if (
    kind === "script_routine_alert" ||
    kind === "script_push" ||
    kind === "program_push" ||
    kind === "routine_alert" ||
    kind === "automation"
  ) {
    return "program";
  }
  if (kind === "friend_request" || kind === "group_invite" || kind === "project_invite") {
    return "invite";
  }
  if (kind === "approval" || kind === "action_card") {
    return "approval";
  }
  if (
    EMAIL_CHANNELS.has(ch) ||
    kind === "email" ||
    item.id.startsWith("hb_mail_") ||
    item.id.startsWith("mail_") ||
    item.id.startsWith("email_") ||
    item.bucket === "mailbox"
  ) {
    return "email";
  }
  if (
    NON_INBOX_EXTERNAL_CHANNELS.has(ch) ||
    item.id.startsWith("hb_grp_") ||
    item.id.startsWith("hb_imsg_") ||
    item.id.startsWith("hb_ext_")
  ) {
    return null;
  }
  return "proactive";
}

export function resolveMobileInboxBucket(item: InboxItemExt): InboxBucket | null {
  const cat = resolveUnifiedInboxCategory(item);
  if (!cat) return null;
  return cat === "email" ? "mailbox" : "reminders";
}

function getMetadataString(item: InboxItemExt, ...keys: string[]): string {
  const meta = (item.metadata ?? {}) as Record<string, unknown>;
  for (const k of keys) {
    const val = meta[k];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return "";
}

function extractEmailMeta(item: InboxItemExt): {
  fromAddress: string;
  fromDisplay: string;
  subject: string;
  draftReply: string;
  channelLabel: string;
} {
  const fromAddress =
    (typeof item.fromEmail === "string" && item.fromEmail.trim()) ||
    getMetadataString(item, "fromEmail", "replyTo", "fromAddress", "senderEmail", "email", "from");
  const fromDisplay = item.fromName?.trim() || fromAddress || "未知发件人";
  const subject =
    (typeof item.subject === "string" && item.subject.trim()) ||
    getMetadataString(item, "subject", "emailSubject") ||
    item.title ||
    "(无主题)";
  const draftReply =
    (typeof item.draftReply === "string" && item.draftReply.trim()) ||
    getMetadataString(item, "draftReply", "suggestedReply", "replyDraft");
  const ch = String(item.sourceChannel ?? "").toLowerCase();
  const channelLabel =
    ch === "gmail"
      ? "Gmail"
      : ch === "outlook"
        ? "Outlook"
        : ch === "feishu"
          ? "飞书邮件"
          : ch === "lark"
            ? "Lark 邮件"
            : "邮件";
  return { fromAddress, fromDisplay, subject, draftReply, channelLabel };
}

type UnifiedFeedEntry =
  | { kind: "approval_card"; id: string; createdAt: number; approval: NeedsYouItem }
  | { kind: "inbox_item"; id: string; createdAt: number; category: Exclude<UnifiedCategory, "all">; item: InboxItemExt };

const CATEGORY_PILLS: Array<{
  id: UnifiedCategory;
  label: string;
  Icon?: React.ComponentType<{ size?: number; strokeWidth?: number }>;
}> = [
  { id: "all", label: "全部" },
  { id: "program", label: "程序推送", Icon: Terminal },
  { id: "invite", label: "邀请", Icon: UserPlus },
  { id: "approval", label: "审批", Icon: ShieldCheck },
  { id: "email", label: "邮件", Icon: Mail },
  { id: "proactive", label: "主动推送", Icon: Sparkles },
];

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
  const { t } = useMobileI18n();
  const [activeCategory, setActiveCategory] = useState<UnifiedCategory>("all");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [clearingRead, setClearingRead] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [deletedIds, setDeletedIds] = useState<Record<string, boolean>>({});
  const [scanningHeartbeat, setScanningHeartbeat] = useState(false);
  const [scanBanner, setScanBanner] = useState<string | null>(null);
  const [localStatus, setLocalStatus] = useState<Record<string, InboxItem["status"]>>({});
  const [localRead, setLocalRead] = useState<Record<string, boolean>>({});
  const [localResolvedNeedsYou, setLocalResolvedNeedsYou] = useState<Record<string, boolean>>({});
  const [replyOpenId, setReplyOpenId] = useState<string | null>(null);
  const [replyBodies, setReplyBodies] = useState<Record<string, string>>({});
  const [replySubjects, setReplySubjects] = useState<Record<string, string>>({});
  const [replyTos, setReplyTos] = useState<Record<string, string>>({});
  const [replySubmittingId, setReplySubmittingId] = useState<string | null>(null);
  const [replySentIds, setReplySentIds] = useState<Record<string, boolean>>({});
  const [replyErrors, setReplyErrors] = useState<Record<string, string>>({});
  const autoReadFiredRef = useRef(false);

  const triggerRefresh = async () => {
    try {
      await onRefresh?.();
      await (api as ApiWithOptionalRefresh).refresh?.();
    } catch {
      // SSE will reconcile
    }
  };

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
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const getStatus = (item: InboxItemExt): InboxItem["status"] => localStatus[item.id] ?? item.status;
  const isRead = (item: InboxItemExt): boolean => localRead[item.id] === true || item.read;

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

  const inboxItems = useMemo<InboxItemExt[]>(() => {
    const raw = (snapshot.inbox ?? []) as InboxItemExt[];
    return raw.filter((item) => {
      if (deletedIds[item.id]) return false;
      if (resolveUnifiedInboxCategory(item) === null) return false;
      if (item.id.startsWith("hb_rem_card_")) {
        const cardId = item.id.slice("hb_rem_card_".length);
        if (activeApprovalCardIds.has(cardId)) return false;
      }
      return true;
    });
  }, [snapshot.inbox, deletedIds, activeApprovalCardIds]);

  const unifiedFeed = useMemo<UnifiedFeedEntry[]>(() => {
    const list: UnifiedFeedEntry[] = [];
    for (const approval of pendingApprovals) {
      list.push({
        kind: "approval_card",
        id: `ny_${approval.id}`,
        createdAt: approval.createdAt ?? Date.now(),
        approval,
      });
    }
    for (const item of inboxItems) {
      const cat = resolveUnifiedInboxCategory(item);
      if (!cat) continue;
      list.push({
        kind: "inbox_item",
        id: item.id,
        createdAt: item.createdAt ?? 0,
        category: cat,
        item,
      });
    }
    list.sort((a, b) => b.createdAt - a.createdAt);
    return list;
  }, [pendingApprovals, inboxItems]);

  const countsByCategory = useMemo(() => {
    const counts: Record<UnifiedCategory, number> = {
      all: unifiedFeed.length,
      program: 0,
      invite: 0,
      approval: 0,
      email: 0,
      proactive: 0,
    };
    for (const entry of unifiedFeed) {
      if (entry.kind === "approval_card") {
        counts.approval += 1;
      } else {
        counts[entry.category] += 1;
      }
    }
    return counts;
  }, [unifiedFeed]);

  const visibleFeed = useMemo(() => {
    if (activeCategory === "all") return unifiedFeed;
    return unifiedFeed.filter((entry) =>
      entry.kind === "approval_card" ? activeCategory === "approval" : entry.category === activeCategory,
    );
  }, [unifiedFeed, activeCategory]);

  const clearableReadCount = useMemo(
    () => inboxItems.filter((i) => isRead(i) && getStatus(i) !== "pending").length,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [inboxItems, localRead, localStatus],
  );

  const markSingleRead = async (item: InboxItemExt) => {
    if (isRead(item)) return;
    setLocalRead((prev) => ({ ...prev, [item.id]: true }));
    try {
      await api.markInboxReadBatch({ ids: [item.id] });
    } catch {
      // ignore
    }
  };

  const toggleExpandItem = (item: InboxItemExt) => {
    setExpandedIds((prev) => ({ ...prev, [item.id]: !prev[item.id] }));
    if (!isRead(item) && getStatus(item) !== "pending") {
      void markSingleRead(item);
    }
  };

  const handleDeleteItem = async (item: InboxItemExt) => {
    if (deletingId === item.id) return;
    setDeletingId(item.id);
    setDeletedIds((prev) => ({ ...prev, [item.id]: true }));
    try {
      await api.deleteInboxItem(item.id);
      await triggerRefresh();
    } finally {
      setDeletingId((cur) => (cur === item.id ? null : cur));
    }
  };

  const handleClearRead = async () => {
    if (clearingRead || clearableReadCount === 0) return;
    setClearingRead(true);
    const toRemove: Record<string, boolean> = {};
    for (const item of inboxItems) {
      if (isRead(item) && getStatus(item) !== "pending") {
        toRemove[item.id] = true;
      }
    }
    setDeletedIds((prev) => ({ ...prev, ...toRemove }));
    try {
      await api.clearReadInbox();
      await triggerRefresh();
    } finally {
      setClearingRead(false);
    }
  };

  const handleRunHeartbeatScan = async () => {
    if (scanningHeartbeat) return;
    setScanningHeartbeat(true);
    setScanBanner(null);
    try {
      const res = await api.runAssistantHeartbeat();
      if (res.summary) setScanBanner(res.summary);
      else if (res.ok) setScanBanner("巡检完成");
      await triggerRefresh();
    } finally {
      setScanningHeartbeat(false);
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
        if (item.actionCardId) onResolveCardLocal?.(item.actionCardId, decision);
        setLocalResolvedNeedsYou((prev) => ({ ...prev, [item.id]: true }));
        await triggerRefresh();
      }
    } finally {
      setBusyId(null);
    }
  };

  const openEmailReplyBox = (item: InboxItemExt) => {
    const meta = extractEmailMeta(item);
    setReplyOpenId((cur) => (cur === item.id ? null : item.id));
    setReplyBodies((prev) => (prev[item.id] !== undefined ? prev : { ...prev, [item.id]: meta.draftReply }));
    setReplySubjects((prev) =>
      prev[item.id] !== undefined
        ? prev
        : {
            ...prev,
            [item.id]: meta.subject.toLowerCase().startsWith("re:") ? meta.subject : `Re: ${meta.subject}`,
          },
    );
    setReplyTos((prev) => (prev[item.id] !== undefined ? prev : { ...prev, [item.id]: meta.fromAddress }));
  };

  const handleSendDirectEmailReply = async (item: InboxItemExt) => {
    const body = (replyBodies[item.id] ?? "").trim();
    const subject = (replySubjects[item.id] ?? "").trim();
    const to = (replyTos[item.id] ?? "").trim();
    if (!body || replySubmittingId === item.id) return;
    setReplySubmittingId(item.id);
    setReplyErrors((prev) => {
      const next = { ...prev };
      delete next[item.id];
      return next;
    });
    try {
      const res = await api.sendInboxEmailReply(item.id, {
        body,
        ...(subject ? { subject } : {}),
        ...(to ? { to } : {}),
      });
      if (res.ok) {
        setReplySentIds((prev) => ({ ...prev, [item.id]: true }));
        setReplyOpenId((cur) => (cur === item.id ? null : cur));
        if (!isRead(item)) void markSingleRead(item);
        await triggerRefresh();
      } else {
        setReplyErrors((prev) => ({ ...prev, [item.id]: res.error || "发送邮件失败" }));
      }
    } catch {
      setReplyErrors((prev) => ({ ...prev, [item.id]: "网络错误，请重试" }));
    } finally {
      setReplySubmittingId((cur) => (cur === item.id ? null : cur));
    }
  };

  const resolveGroupThreadId = (item: InboxItemExt): string | null => {
    if (item.threadId) return item.threadId;
    if (item.groupId) {
      const grp = snapshot.groups.find((g) => g.id === item.groupId);
      if (grp?.threadId) return grp.threadId;
      const thr = snapshot.threads.find((th) => th.kind === "group" && th.targetId === item.groupId);
      if (thr) return thr.id;
    }
    return null;
  };

  const renderCategoryBadge = (cat: Exclude<UnifiedCategory, "all">) => {
    const labelMap: Record<Exclude<UnifiedCategory, "all">, string> = {
      program: "程序推送",
      invite: "邀请",
      approval: "审批",
      email: "邮件",
      proactive: "主动推送",
    };
    const IconMap: Record<Exclude<UnifiedCategory, "all">, React.ComponentType<{ size?: number; strokeWidth?: number }>> = {
      program: Terminal,
      invite: UserPlus,
      approval: ShieldCheck,
      email: Mail,
      proactive: Sparkles,
    };
    const Icon = IconMap[cat];
    return (
      <span
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 4,
          fontSize: 10.5,
          fontWeight: 550,
          padding: "2px 7px",
          borderRadius: 999,
          border: "0.5px solid rgba(15, 23, 42, 0.08)",
          background: "var(--m-surface)",
          color: "var(--m-ink-2)",
          flexShrink: 0,
        }}
      >
        <Icon size={10.5} strokeWidth={1.8} />
        <span>{labelMap[cat]}</span>
      </span>
    );
  };

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 120,
        display: "flex",
        flexDirection: "column",
        background: "var(--m-cool-canvas, var(--m-canvas))",
      }}
    >
      {/* Header */}
      <div className="tp-safe-top tp-hairline-b" style={{ background: "var(--m-surface)" }}>
        <div
          style={{
            height: 52,
            padding: "0 12px 0 16px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            <Inbox size={18} strokeWidth={1.85} style={{ color: "var(--m-ink)" }} />
            <span style={{ fontSize: 16.5, fontWeight: 700, letterSpacing: "-0.015em", color: "var(--m-ink)" }}>
              {t("inbox.title", "收件箱")}
            </span>
            {unifiedFeed.length > 0 && (
              <span
                className="tp-tabular"
                style={{
                  fontSize: 11,
                  fontWeight: 600,
                  padding: "1px 7px",
                  borderRadius: 999,
                  background: "var(--m-subtle)",
                  color: "var(--m-ink-2)",
                }}
              >
                {unifiedFeed.length}
              </span>
            )}
          </div>

          <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <button
              type="button"
              disabled={scanningHeartbeat}
              onClick={() => void handleRunHeartbeatScan()}
              aria-label="刷新巡检"
              className="tp-tap"
              style={{
                width: 32,
                minWidth: 32,
                height: 32,
                minHeight: 32,
                borderRadius: 999,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                color: "var(--m-ink-2)",
              }}
            >
              <RefreshCw size={13.5} className={scanningHeartbeat ? "animate-spin" : undefined} />
            </button>

            {clearableReadCount > 0 && (
              <button
                type="button"
                disabled={clearingRead}
                onClick={() => void handleClearRead()}
                className="tp-tap"
                style={{
                  height: 30,
                  minHeight: 30,
                  padding: "0 10px",
                  borderRadius: 999,
                  border: "0.5px solid var(--m-border)",
                  background: "var(--m-surface)",
                  color: "var(--m-ink-2)",
                  fontSize: 11.5,
                  fontWeight: 550,
                  gap: 4,
                }}
              >
                {clearingRead ? <Loader2 size={11.5} className="animate-spin" /> : <Trash2 size={11.5} />}
                <span>清空已读</span>
              </button>
            )}

            <button
              type="button"
              onClick={onClose}
              aria-label="关闭收件箱"
              className="tp-tap"
              style={{
                width: 32,
                minWidth: 32,
                height: 32,
                minHeight: 32,
                borderRadius: 999,
                border: "none",
                background: "var(--m-subtle)",
                color: "var(--m-ink)",
              }}
            >
              <X size={16} strokeWidth={2} />
            </button>
          </div>
        </div>

        {/* Monochrome 5-Category Filter Pills */}
        <div
          className="tp-hide-scrollbar"
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            padding: "4px 16px 11px",
            overflowX: "auto",
            WebkitOverflowScrolling: "touch",
          }}
        >
          {CATEGORY_PILLS.map(({ id, label, Icon }) => {
            const active = activeCategory === id;
            const count = countsByCategory[id];
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveCategory(id)}
                className="tp-tap"
                style={{
                  height: 29,
                  minHeight: 29,
                  padding: "0 11px",
                  borderRadius: 999,
                  border: active ? "1px solid var(--m-capsule-bg)" : "0.5px solid var(--m-border)",
                  background: active ? "var(--m-capsule-bg)" : "var(--m-surface)",
                  color: active ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                  fontSize: 12,
                  fontWeight: active ? 600 : 500,
                  gap: 5,
                  flexShrink: 0,
                  whiteSpace: "nowrap",
                }}
              >
                {Icon && <Icon size={12} strokeWidth={1.85} />}
                <span>{label}</span>
                {count > 0 && (
                  <span
                    className="tp-tabular"
                    style={{
                      fontSize: 10.5,
                      opacity: active ? 0.85 : 0.65,
                    }}
                  >
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {scanBanner && (
        <div
          className="tp-hairline-b"
          style={{
            padding: "8px 16px",
            background: "var(--m-surface)",
            fontSize: 12,
            color: "var(--m-ink-2)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{scanBanner}</span>
          <button
            type="button"
            onClick={() => setScanBanner(null)}
            style={{ border: "none", background: "transparent", color: "var(--m-ink-3)", cursor: "pointer", padding: 2 }}
          >
            <X size={13} />
          </button>
        </div>
      )}

      {/* Unified Feed */}
      <div className="tp-scroll-y tp-safe-bottom" style={{ flex: 1, minHeight: 0, padding: "12px 14px 28px" }}>
        {visibleFeed.length === 0 ? (
          <div
            style={{
              padding: "64px 20px",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: 10,
              color: "var(--m-ink-3)",
              textAlign: "center",
            }}
          >
            <Inbox size={30} strokeWidth={1.4} />
            <div style={{ fontSize: 13.5 }}>暂无相关收件箱条目</div>
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {visibleFeed.map((entry) => {
              if (entry.kind === "approval_card") {
                const a = entry.approval;
                const isBusy = busyId === a.id;
                return (
                  <div
                    key={entry.id}
                    style={{
                      borderRadius: 15,
                      border: "0.5px solid rgba(15, 23, 42, 0.08)",
                      background: "var(--m-surface)",
                      padding: "12px 14px",
                      display: "flex",
                      flexDirection: "column",
                      gap: 8,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                      <div style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                        {renderCategoryBadge("approval")}
                        <span style={{ fontSize: 13.5, fontWeight: 650, color: "var(--m-ink)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {a.botName || a.threadTitle || "待审批"}
                        </span>
                      </div>
                      <span className="tp-tabular" style={{ fontSize: 11, color: "var(--m-ink-3)", flexShrink: 0 }}>
                        {formatShortTime(a.createdAt)}
                      </span>
                    </div>
                    <div style={{ fontSize: 13, color: "var(--m-ink-2)", lineHeight: 1.5, wordBreak: "break-word" }}>
                      {a.summary}
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap", marginTop: 2 }}>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleResolveApproval(a, "approved_once")}
                        className="tp-tap"
                        style={{
                          height: 30,
                          minHeight: 30,
                          padding: "0 12px",
                          borderRadius: 999,
                          border: "none",
                          background: "var(--m-capsule-bg)",
                          color: "var(--m-capsule-ink)",
                          fontSize: 12,
                          fontWeight: 600,
                          gap: 4,
                        }}
                      >
                        {isBusy ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}
                        <span>批准</span>
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleResolveApproval(a, "denied")}
                        className="tp-tap"
                        style={{
                          height: 30,
                          minHeight: 30,
                          padding: "0 12px",
                          borderRadius: 999,
                          border: "0.5px solid var(--m-border)",
                          background: "var(--m-surface)",
                          color: "var(--m-ink-2)",
                          fontSize: 12,
                          fontWeight: 550,
                        }}
                      >
                        拒绝
                      </button>
                      {a.threadId && (
                        <button
                          type="button"
                          onClick={() => {
                            onClose();
                            onOpenThread(a.threadId);
                          }}
                          className="tp-tap"
                          style={{
                            marginLeft: "auto",
                            height: 28,
                            minHeight: 28,
                            padding: "0 9px",
                            borderRadius: 999,
                            border: "none",
                            background: "transparent",
                            color: "var(--m-ink-3)",
                            fontSize: 11.5,
                            gap: 3,
                          }}
                        >
                          <span>进入会话</span>
                          <ArrowRight size={11.5} />
                        </button>
                      )}
                    </div>
                  </div>
                );
              }

              const { item, category } = entry;
              const status = getStatus(item);
              const expanded = Boolean(expandedIds[item.id]);
              const isBusy = busyId === item.id;
              const isDel = deletingId === item.id;
              const bodyText = (item.body || "").trim();
              const summaryText = (item.summary || item.syncedSummary || item.greeting || "").trim();
              const fullText = bodyText && bodyText !== summaryText ? bodyText : summaryText;
              const emailMeta = category === "email" ? extractEmailMeta(item) : null;
              const replyOpen = replyOpenId === item.id;
              const replySent = Boolean(replySentIds[item.id]);
              const isReplySubmitting = replySubmittingId === item.id;

              return (
                <div
                  key={entry.id}
                  onClick={() => toggleExpandItem(item)}
                  style={{
                    borderRadius: 15,
                    border: "0.5px solid rgba(15, 23, 42, 0.08)",
                    background: "var(--m-surface)",
                    padding: "12px 14px",
                    display: "flex",
                    flexDirection: "column",
                    gap: 6,
                    cursor: "pointer",
                  }}
                >
                  {/* Top Row: Category Badge + Title + Time + Delete */}
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, flex: 1 }}>
                      {renderCategoryBadge(category)}
                      {!isRead(item) && (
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
                        {emailMeta ? emailMeta.subject : item.title || item.fromName || "通知"}
                      </span>
                    </div>
                    <div style={{ display: "inline-flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
                      <span className="tp-tabular" style={{ fontSize: 11, color: "var(--m-ink-3)" }}>
                        {formatShortTime(item.createdAt)}
                      </span>
                      <button
                        type="button"
                        aria-label="删除"
                        disabled={isDel}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleDeleteItem(item);
                        }}
                        className="tp-tap"
                        style={{
                          width: 26,
                          minWidth: 26,
                          height: 26,
                          minHeight: 26,
                          borderRadius: 999,
                          border: "none",
                          background: "transparent",
                          color: "var(--m-ink-3)",
                        }}
                      >
                        {isDel ? <Loader2 size={12} className="animate-spin" /> : <Trash2 size={12.5} strokeWidth={1.8} />}
                      </button>
                    </div>
                  </div>

                  {/* Real Email Metadata */}
                  {emailMeta && (
                    <div
                      style={{
                        fontSize: 11.5,
                        color: "var(--m-ink-3)",
                        display: "flex",
                        alignItems: "center",
                        gap: 6,
                        flexWrap: "wrap",
                      }}
                    >
                      <span style={{ fontWeight: 550, color: "var(--m-ink-2)" }}>{emailMeta.fromDisplay}</span>
                      {emailMeta.fromAddress && emailMeta.fromAddress !== emailMeta.fromDisplay && (
                        <span style={{ fontFamily: "var(--font-mono)", fontSize: 11 }}>&lt;{emailMeta.fromAddress}&gt;</span>
                      )}
                      <span>· {emailMeta.channelLabel}</span>
                    </div>
                  )}

                  {/* Preview / Expandable Full Body (critical for 程序推送 & 主动推送 & 邮件) */}
                  {(summaryText || fullText) && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                      <div
                        style={{
                          fontSize: 13,
                          color: "var(--m-ink-2)",
                          lineHeight: 1.55,
                          whiteSpace: expanded ? "pre-wrap" : "normal",
                          wordBreak: "break-word",
                          ...(expanded
                            ? {}
                            : {
                                display: "-webkit-box",
                                WebkitLineClamp: 2,
                                WebkitBoxOrient: "vertical" as const,
                                overflow: "hidden",
                              }),
                        }}
                      >
                        {expanded ? fullText || summaryText : summaryText || fullText}
                      </div>
                      {expanded && bodyText && summaryText && bodyText !== summaryText && !bodyText.includes(summaryText) && (
                        <div
                          style={{
                            padding: "9px 11px",
                            borderRadius: 10,
                            background: "var(--m-surface)",
                            border: "0.5px solid rgba(15, 23, 42, 0.08)",
                            fontSize: 12.5,
                            color: "var(--m-ink-2)",
                            lineHeight: 1.55,
                            whiteSpace: "pre-wrap",
                            wordBreak: "break-word",
                          }}
                        >
                          {bodyText}
                        </div>
                      )}
                      {(fullText.length > 64 || Boolean(bodyText && bodyText !== summaryText)) && (
                        <div
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 3,
                            fontSize: 11,
                            color: "var(--m-ink-3)",
                            fontWeight: 500,
                          }}
                        >
                          {expanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                          <span>{expanded ? "收起全文" : "点击查看全文"}</span>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Invite Actions */}
                  {category === "invite" && (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      style={{ display: "flex", alignItems: "center", gap: 7, marginTop: 3 }}
                    >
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
                              padding: "0 12px",
                              borderRadius: 999,
                              border: "none",
                              background: "var(--m-capsule-bg)",
                              color: "var(--m-capsule-ink)",
                              fontSize: 12,
                              fontWeight: 600,
                              gap: 4,
                            }}
                          >
                            {isBusy ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}
                            <span>接受</span>
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void respondItem(item, "ignore")}
                            className="tp-tap"
                            style={{
                              height: 30,
                              minHeight: 30,
                              padding: "0 12px",
                              borderRadius: 999,
                              border: "0.5px solid var(--m-border)",
                              background: "var(--m-surface)",
                              color: "var(--m-ink-2)",
                              fontSize: 12,
                              fontWeight: 550,
                            }}
                          >
                            忽略
                          </button>
                        </>
                      ) : (
                        <span style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>
                          {status === "accepted" ? "已接受" : status === "ignored" ? "已忽略" : "已处理"}
                        </span>
                      )}
                      {status === "accepted" && (() => {
                        const grpThread = resolveGroupThreadId(item);
                        if (grpThread) {
                          return (
                            <button
                              type="button"
                              onClick={() => {
                                onClose();
                                onOpenThread(grpThread);
                              }}
                              className="tp-tap"
                              style={{
                                marginLeft: "auto",
                                height: 28,
                                minHeight: 28,
                                padding: "0 10px",
                                borderRadius: 999,
                                border: "0.5px solid var(--m-border)",
                                background: "var(--m-surface)",
                                color: "var(--m-ink)",
                                fontSize: 11.5,
                                gap: 3,
                              }}
                            >
                              <span>打开群聊</span>
                              <ArrowRight size={11.5} />
                            </button>
                          );
                        }
                        if (item.projectId && onOpenTeam) {
                          return (
                            <button
                              type="button"
                              onClick={() => {
                                onClose();
                                onOpenTeam(item.projectId);
                              }}
                              className="tp-tap"
                              style={{
                                marginLeft: "auto",
                                height: 28,
                                minHeight: 28,
                                padding: "0 10px",
                                borderRadius: 999,
                                border: "0.5px solid var(--m-border)",
                                background: "var(--m-surface)",
                                color: "var(--m-ink)",
                                fontSize: 11.5,
                                gap: 3,
                              }}
                            >
                              <span>查看项目</span>
                              <ArrowRight size={11.5} />
                            </button>
                          );
                        }
                        return null;
                      })()}
                    </div>
                  )}

                  {/* Direct Email Reply Box */}
                  {category === "email" && (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 4 }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <button
                          type="button"
                          onClick={() => openEmailReplyBox(item)}
                          className="tp-tap"
                          style={{
                            height: 29,
                            minHeight: 29,
                            padding: "0 11px",
                            borderRadius: 999,
                            border: "0.5px solid rgba(15, 23, 42, 0.08)",
                            background: replyOpen ? "var(--m-capsule-bg)" : "var(--m-surface)",
                            color: replyOpen ? "var(--m-capsule-ink)" : "var(--m-ink)",
                            fontSize: 12,
                            fontWeight: 550,
                            gap: 5,
                          }}
                        >
                          <Send size={11.5} />
                          <span>{replyOpen ? "收起回复" : emailMeta?.draftReply ? "编辑草稿并回复" : "直接回复邮件"}</span>
                        </button>
                        {replySent && (
                          <span style={{ fontSize: 11.5, color: "#059669", fontWeight: 550 }}>
                            已发送回复
                          </span>
                        )}
                      </div>

                      {replyOpen && (
                        <div
                          style={{
                            padding: 10,
                            borderRadius: 12,
                            border: "0.5px solid rgba(15, 23, 42, 0.08)",
                            background: "var(--m-surface)",
                            display: "flex",
                            flexDirection: "column",
                            gap: 7,
                          }}
                        >
                          <div style={{ display: "flex", gap: 6 }}>
                            <input
                              type="email"
                              value={replyTos[item.id] ?? ""}
                              onChange={(e) => setReplyTos((prev) => ({ ...prev, [item.id]: e.target.value }))}
                              placeholder="收件人邮箱 (to)"
                              style={{
                                flex: 1,
                                minWidth: 0,
                                height: 30,
                                padding: "0 9px",
                                borderRadius: 8,
                                border: "0.5px solid var(--m-border)",
                                background: "var(--m-surface)",
                                color: "var(--m-ink)",
                                fontSize: 12,
                                outline: "none",
                              }}
                            />
                            <input
                              type="text"
                              value={replySubjects[item.id] ?? ""}
                              onChange={(e) => setReplySubjects((prev) => ({ ...prev, [item.id]: e.target.value }))}
                              placeholder="主题 (subject)"
                              style={{
                                flex: 1,
                                minWidth: 0,
                                height: 30,
                                padding: "0 9px",
                                borderRadius: 8,
                                border: "0.5px solid var(--m-border)",
                                background: "var(--m-surface)",
                                color: "var(--m-ink)",
                                fontSize: 12,
                                outline: "none",
                              }}
                            />
                          </div>
                          <textarea
                            rows={4}
                            value={replyBodies[item.id] ?? ""}
                            disabled={isReplySubmitting}
                            onChange={(e) => setReplyBodies((prev) => ({ ...prev, [item.id]: e.target.value }))}
                            placeholder="输入邮件回复正文…"
                            style={{
                              width: "100%",
                              padding: "8px 10px",
                              borderRadius: 9,
                              border: "0.5px solid var(--m-border)",
                              background: "var(--m-surface)",
                              color: "var(--m-ink)",
                              fontSize: 12.5,
                              lineHeight: 1.5,
                              resize: "vertical",
                              outline: "none",
                              boxSizing: "border-box",
                            }}
                          />
                          {replyErrors[item.id] && (
                            <div style={{ fontSize: 11.5, color: "#DC2626" }}>{replyErrors[item.id]}</div>
                          )}
                          <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
                            <button
                              type="button"
                              onClick={() => setReplyOpenId(null)}
                              className="tp-tap"
                              style={{
                                height: 30,
                                minHeight: 30,
                                padding: "0 11px",
                                borderRadius: 999,
                                border: "0.5px solid var(--m-border)",
                                background: "var(--m-surface)",
                                color: "var(--m-ink-2)",
                                fontSize: 12,
                              }}
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              disabled={isReplySubmitting || !(replyBodies[item.id] ?? "").trim()}
                              onClick={() => void handleSendDirectEmailReply(item)}
                              className="tp-tap"
                              style={{
                                height: 30,
                                minHeight: 30,
                                padding: "0 13px",
                                borderRadius: 999,
                                border: "none",
                                background: "var(--m-capsule-bg)",
                                color: "var(--m-capsule-ink)",
                                fontSize: 12,
                                fontWeight: 600,
                                gap: 5,
                                opacity: isReplySubmitting || !(replyBodies[item.id] ?? "").trim() ? 0.5 : 1,
                              }}
                            >
                              {isReplySubmitting ? <Loader2 size={12} className="animate-spin" /> : <Send size={12} />}
                              <span>发送邮件</span>
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
