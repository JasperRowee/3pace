import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ActionCardPayload,
  AppBootstrapSnapshot,
  InboxItem,
  NeedsYouItem,
} from "@3pace/shared";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Inbox,
  Loader2,
  Mail,
  MessageSquare,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  UserPlus,
  X,
} from "lucide-react";
import type { MobileApiClient, MobileInboxEmailThreadMessage } from "../api.ts";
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

const CATEGORY_META: Record<
  Exclude<UnifiedCategory, "all">,
  { label: string; Icon: React.ComponentType<{ size?: number; strokeWidth?: number }> }
> = {
  program: { label: "程序推送", Icon: Terminal },
  invite: { label: "邀请", Icon: UserPlus },
  approval: { label: "审批", Icon: ShieldCheck },
  email: { label: "邮件", Icon: Mail },
  proactive: { label: "主动推送", Icon: Sparkles },
};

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

const MOBILE_MONOGRAM_TONES: ReadonlyArray<{ bg: string; fg: string; border: string }> = [
  { bg: "rgba(37, 99, 235, 0.09)", fg: "#1D4ED8", border: "rgba(37, 99, 235, 0.16)" },
  { bg: "rgba(15, 23, 42, 0.07)", fg: "#1E293B", border: "rgba(15, 23, 42, 0.13)" },
  { bg: "rgba(13, 148, 136, 0.09)", fg: "#0F766E", border: "rgba(13, 148, 136, 0.16)" },
  { bg: "rgba(124, 58, 237, 0.09)", fg: "#6D28D9", border: "rgba(124, 58, 237, 0.16)" },
  { bg: "rgba(217, 119, 6, 0.09)", fg: "#B45309", border: "rgba(217, 119, 6, 0.16)" },
  { bg: "rgba(225, 29, 72, 0.08)", fg: "#BE123C", border: "rgba(225, 29, 72, 0.15)" },
];

function parseMobileSenderDisplay(raw: string): { name: string; email: string } {
  const trimmed = (raw || "").trim();
  const angle = trimmed.match(/^(.+?)\s*<([^>]+)>$/);
  if (angle) {
    const name = angle[1]!.replace(/^["']|["']$/g, "").trim();
    const email = angle[2]!.trim();
    return { name: name || email, email };
  }
  if (trimmed.includes("@")) {
    const local = trimmed.split("@")[0] ?? trimmed;
    return { name: local, email: trimmed };
  }
  return { name: trimmed || "未知发件人", email: "" };
}

function getMobileMonogramInitials(rawName: string): string {
  const cleaned = rawName
    .replace(/<[^>]*>/g, "")
    .replace(/["'()]/g, "")
    .trim();
  if (!cleaned) return "M";
  const firstChar = Array.from(cleaned)[0] ?? "M";
  if (/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(firstChar)) {
    return firstChar;
  }
  const parts = cleaned.split(/[\s._-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]![0] ?? ""}${parts[parts.length - 1]![0] ?? ""}`.toUpperCase();
  }
  return cleaned.slice(0, 2).toUpperCase();
}

function hashMobileSeed(input: string): number {
  let h = 0;
  for (let i = 0; i < input.length; i += 1) {
    h = (h * 31 + input.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

function MobileSenderMonogram({
  name,
  size = 36,
  isSent = false,
}: {
  name: string;
  size?: number;
  isSent?: boolean;
}) {
  if (isSent) {
    return (
      <span
        aria-hidden="true"
        style={{
          width: size,
          height: size,
          borderRadius: 999,
          background: "#0F172A",
          color: "#FFFFFF",
          fontSize: Math.max(10, Math.round(size * 0.39)),
          fontWeight: 650,
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          flexShrink: 0,
        }}
      >
        我
      </span>
    );
  }
  const initials = getMobileMonogramInitials(name);
  const tone = MOBILE_MONOGRAM_TONES[hashMobileSeed(name || "mail") % MOBILE_MONOGRAM_TONES.length]!;
  return (
    <span
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        borderRadius: 999,
        background: tone.bg,
        color: tone.fg,
        border: `0.5px solid ${tone.border}`,
        fontSize:
          initials.length > 1
            ? Math.max(10, Math.round(size * 0.34))
            : Math.max(12, Math.round(size * 0.4)),
        fontWeight: 650,
        letterSpacing: "-0.02em",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
      }}
    >
      {initials}
    </span>
  );
}

function formatMobileThreadTime(msg: MobileInboxEmailThreadMessage): string {
  const ts = msg.timestampMs ?? (msg.date ? Date.parse(msg.date) : NaN);
  if (Number.isFinite(ts) && ts > 0) {
    return formatShortTime(ts);
  }
  return msg.date || "";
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
  const { t } = useMobileI18n();
  const [activeCategory, setActiveCategory] = useState<UnifiedCategory>("all");
  const [selectedEntryId, setSelectedEntryId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [clearingRead, setClearingRead] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deletedIds, setDeletedIds] = useState<Record<string, boolean>>({});
  const [scanningHeartbeat, setScanningHeartbeat] = useState(false);
  const [scanBanner, setScanBanner] = useState<string | null>(null);
  const [localStatus, setLocalStatus] = useState<Record<string, InboxItem["status"]>>({});
  const [localRead, setLocalRead] = useState<Record<string, boolean>>({});
  const [localResolvedNeedsYou, setLocalResolvedNeedsYou] = useState<Record<string, boolean>>({});
  const [replyBodies, setReplyBodies] = useState<Record<string, string>>({});
  const [replySubjects, setReplySubjects] = useState<Record<string, string>>({});
  const [replyTos, setReplyTos] = useState<Record<string, string>>({});
  const [replySubmittingId, setReplySubmittingId] = useState<string | null>(null);
  const [replySentIds, setReplySentIds] = useState<Record<string, boolean>>({});
  const [replyErrors, setReplyErrors] = useState<Record<string, string>>({});
  const [emailThreads, setEmailThreads] = useState<
    Record<
      string,
      {
        loading: boolean;
        loaded: boolean;
        messages: MobileInboxEmailThreadMessage[];
      }
    >
  >({});
  const [expandedThreadMsgs, setExpandedThreadMsgs] = useState<Record<string, boolean>>({});
  const fetchedThreadIdsRef = useRef<Set<string>>(new Set());
  const autoReadFiredRef = useRef(false);

  const loadEmailThread = useCallback(
    async (itemId: string, force = false) => {
      if (!force && fetchedThreadIdsRef.current.has(itemId)) return;
      fetchedThreadIdsRef.current.add(itemId);
      setEmailThreads((prev) => ({
        ...prev,
        [itemId]: {
          loading: true,
          loaded: prev[itemId]?.loaded ?? false,
          messages: prev[itemId]?.messages ?? [],
        },
      }));
      try {
        const res = await api.fetchInboxEmailThread(itemId);
        const sorted = [...res.messages].sort((a, b) => {
          const ta = a.timestampMs ?? (a.date ? Date.parse(a.date) : 0);
          const tb = b.timestampMs ?? (b.date ? Date.parse(b.date) : 0);
          return (Number.isFinite(ta) ? ta : 0) - (Number.isFinite(tb) ? tb : 0);
        });
        setEmailThreads((prev) => ({
          ...prev,
          [itemId]: {
            loading: false,
            loaded: true,
            messages: sorted,
          },
        }));
      } catch {
        setEmailThreads((prev) => ({
          ...prev,
          [itemId]: {
            loading: false,
            loaded: true,
            messages: prev[itemId]?.messages ?? [],
          },
        }));
      }
    },
    [api],
  );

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

  const isEmailReplied = (item: InboxItemExt): boolean => {
    if (replySentIds[item.id]) return true;
    const status = String(getStatus(item) ?? "").toLowerCase();
    if (status === "accepted" || status === "ignored" || status === "replied" || status === "done" || status === "archived") {
      return true;
    }
    const meta = (item.metadata ?? {}) as Record<string, unknown>;
    return meta.replied === true || typeof meta.repliedAt === "number";
  };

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

  const startOfTodayMs = useMemo(() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }, []);

  const isPendingEntry = (entry: UnifiedFeedEntry): boolean => {
    if (entry.kind === "approval_card") return true;
    const status = getStatus(entry.item);
    if (entry.category === "invite" && status === "pending") return true;
    if (entry.category === "approval" && status === "pending") return true;
    if (entry.category === "email" && !isEmailReplied(entry.item)) return true;
    return false;
  };

  const sections = useMemo(() => {
    const pending: UnifiedFeedEntry[] = [];
    const today: UnifiedFeedEntry[] = [];
    const earlier: UnifiedFeedEntry[] = [];
    for (const entry of visibleFeed) {
      if (isPendingEntry(entry)) {
        pending.push(entry);
      } else if (entry.createdAt >= startOfTodayMs) {
        today.push(entry);
      } else {
        earlier.push(entry);
      }
    }
    return [
      { key: "pending", title: "待处理", entries: pending },
      { key: "today", title: "今日", entries: today },
      { key: "earlier", title: "更早", entries: earlier },
    ].filter((s) => s.entries.length > 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleFeed, startOfTodayMs, localStatus, replySentIds]);

  const selectedEntry = useMemo(
    () => (selectedEntryId ? unifiedFeed.find((e) => e.id === selectedEntryId) ?? null : null),
    [selectedEntryId, unifiedFeed],
  );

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

  const initEmailDraftIfNeeded = (item: InboxItemExt) => {
    const meta = extractEmailMeta(item);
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

  const handleOpenEntry = (entry: UnifiedFeedEntry) => {
    setSelectedEntryId(entry.id);
    if (entry.kind === "inbox_item") {
      if (entry.category === "email") {
        initEmailDraftIfNeeded(entry.item);
        void loadEmailThread(entry.item.id);
      }
      if (!isRead(entry.item) && getStatus(entry.item) !== "pending") {
        void markSingleRead(entry.item);
      }
    }
  };

  const handleDeleteItem = async (item: InboxItemExt) => {
    if (deletingId === item.id) return;
    setDeletingId(item.id);
    setDeletedIds((prev) => ({ ...prev, [item.id]: true }));
    if (selectedEntryId === item.id) {
      setSelectedEntryId(null);
    }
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
        setSelectedEntryId((cur) => (cur === `ny_${item.id}` ? null : cur));
        await triggerRefresh();
      }
    } finally {
      setBusyId(null);
    }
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
        setReplyBodies((prev) => ({ ...prev, [item.id]: "" }));
        if (!isRead(item)) void markSingleRead(item);
        await Promise.all([triggerRefresh(), loadEmailThread(item.id, true)]);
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
    const { label, Icon } = CATEGORY_META[cat];
    return (
      <span
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 4,
          fontSize: 11,
          fontWeight: 600,
          padding: "2px 8px",
          borderRadius: 999,
          border: "0.5px solid rgba(15, 23, 42, 0.1)",
          background: "#F8FAFC",
          color: "#334155",
          flexShrink: 0,
        }}
      >
        <Icon size={11} strokeWidth={1.85} />
        <span>{label}</span>
      </span>
    );
  };

  const getEntryRowDisplay = (entry: UnifiedFeedEntry) => {
    if (entry.kind === "approval_card") {
      const a = entry.approval;
      return {
        category: "approval" as const,
        title: a.botName || a.threadTitle || "待审批",
        preview: a.summary || "需要你的审批确认",
        unread: true,
        statusHint: "待审批",
      };
    }
    const { item, category } = entry;
    const status = getStatus(item);
    const emailMeta = category === "email" ? extractEmailMeta(item) : null;
    const title = emailMeta ? emailMeta.subject : item.title || item.fromName || "通知";
    const summaryText = (item.summary || item.syncedSummary || item.greeting || "").trim();
    const bodyText = (item.body || "").trim();
    const rawPreview = (summaryText || bodyText).replace(/\s+/g, " ").trim();
    const preview = emailMeta
      ? `${emailMeta.fromDisplay}${rawPreview ? ` · ${rawPreview}` : ""}`
      : rawPreview || CATEGORY_META[category].label;
    const unread = !isRead(item) || isPendingEntry(entry);
    const statusHint =
      category === "invite" && status === "accepted"
        ? "已接受"
        : category === "invite" && status === "ignored"
          ? "已忽略"
          : category === "email" && isEmailReplied(item)
            ? "已回复"
            : null;
    return { category, title, preview, unread, statusHint };
  };

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 120,
        display: "flex",
        flexDirection: "column",
        background: "#FFFFFF",
      }}
    >
      {/* Pure-White Header */}
      <div
        className="tp-safe-top"
        style={{
          background: "#FFFFFF",
          borderBottom: "0.5px solid rgba(15, 23, 42, 0.08)",
        }}
      >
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
            <Inbox size={18} strokeWidth={1.85} style={{ color: "#0F172A" }} />
            <span style={{ fontSize: 16.5, fontWeight: 700, letterSpacing: "-0.015em", color: "#0F172A" }}>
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
                  background: "#F1F5F9",
                  color: "#475569",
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
                border: "0.5px solid rgba(15, 23, 42, 0.1)",
                background: "#FFFFFF",
                color: "#475569",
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
                  border: "0.5px solid rgba(15, 23, 42, 0.1)",
                  background: "#FFFFFF",
                  color: "#475569",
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
                background: "#F1F5F9",
                color: "#0F172A",
              }}
            >
              <X size={16} strokeWidth={2} />
            </button>
          </div>
        </div>

        {/* Monochrome Category Filter Pills */}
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
                  border: active ? "1px solid #0F172A" : "0.5px solid rgba(15, 23, 42, 0.1)",
                  background: active ? "#0F172A" : "#FFFFFF",
                  color: active ? "#FFFFFF" : "#475569",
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
          style={{
            padding: "8px 16px",
            background: "#F8FAFC",
            borderBottom: "0.5px solid rgba(15, 23, 42, 0.08)",
            fontSize: 12,
            color: "#475569",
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
            style={{ border: "none", background: "transparent", color: "#94A3B8", cursor: "pointer", padding: 2 }}
          >
            <X size={13} />
          </button>
        </div>
      )}

      {/* Sectioned Pure-White List */}
      <div
        className="tp-scroll-y tp-safe-bottom"
        style={{ flex: 1, minHeight: 0, background: "#FFFFFF", paddingBottom: 28 }}
      >
        {sections.length === 0 ? (
          <div
            style={{
              padding: "72px 20px",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: 10,
              color: "#94A3B8",
              textAlign: "center",
            }}
          >
            <Inbox size={30} strokeWidth={1.4} />
            <div style={{ fontSize: 13.5 }}>暂无相关收件箱条目</div>
          </div>
        ) : (
          sections.map((section, sectionIdx) => (
            <div key={section.key} style={{ marginTop: sectionIdx > 0 ? 8 : 0 }}>
              {/* Section Header */}
              <div
                style={{
                  position: "sticky",
                  top: 0,
                  zIndex: 2,
                  padding: "12px 16px 6px",
                  background: "#FFFFFF",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                }}
              >
                <span
                  style={{
                    fontSize: 12,
                    fontWeight: 650,
                    color: section.key === "pending" ? "#0F172A" : "#64748B",
                    letterSpacing: "0.01em",
                  }}
                >
                  {section.title}
                </span>
                <span
                  className="tp-tabular"
                  style={{
                    fontSize: 11,
                    fontWeight: 600,
                    color: "#94A3B8",
                  }}
                >
                  {section.entries.length}
                </span>
              </div>

              {/* Section Rows */}
              <div
                style={{
                  borderTop: "0.5px solid rgba(15, 23, 42, 0.08)",
                  borderBottom: "0.5px solid rgba(15, 23, 42, 0.08)",
                  background: "#FFFFFF",
                }}
              >
                {section.entries.map((entry, rowIdx) => {
                  const row = getEntryRowDisplay(entry);
                  const Icon = CATEGORY_META[row.category].Icon;
                  const monogramName =
                    entry.kind === "inbox_item" && entry.category === "email"
                      ? extractEmailMeta(entry.item).fromDisplay
                      : entry.kind === "inbox_item" &&
                          entry.category === "invite" &&
                          entry.item.fromName
                        ? entry.item.fromName
                        : null;
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      onClick={() => handleOpenEntry(entry)}
                      className="tp-tap"
                      style={{
                        width: "100%",
                        display: "flex",
                        alignItems: "center",
                        gap: 12,
                        padding: "12px 16px",
                        border: "none",
                        borderTop: rowIdx > 0 ? "0.5px solid rgba(15, 23, 42, 0.08)" : "none",
                        background: "#FFFFFF",
                        textAlign: "left",
                        cursor: "pointer",
                      }}
                    >
                      {/* Circular Sender Monogram Badge or System Icon */}
                      <div style={{ position: "relative", flexShrink: 0, display: "inline-flex" }}>
                        {monogramName ? (
                          <MobileSenderMonogram name={monogramName} size={36} />
                        ) : (
                          <div
                            style={{
                              width: 36,
                              height: 36,
                              borderRadius: 999,
                              background: "#F8FAFC",
                              border: "0.5px solid rgba(15, 23, 42, 0.08)",
                              color: "#0F172A",
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                            }}
                          >
                            <Icon size={15.5} strokeWidth={1.8} />
                          </div>
                        )}
                        {row.unread && (
                          <span
                            style={{
                              position: "absolute",
                              top: -1,
                              right: -1,
                              width: 8,
                              height: 8,
                              borderRadius: 999,
                              background: "#0F172A",
                              border: "1.5px solid #FFFFFF",
                            }}
                          />
                        )}
                      </div>

                      {/* 1-Line Title + 1-Line Muted Preview */}
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                          <span
                            style={{
                              fontSize: 14.5,
                              fontWeight: row.unread ? 650 : 520,
                              color: "#0F172A",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                              lineHeight: 1.3,
                            }}
                          >
                            {row.title}
                          </span>
                        </div>
                        <div
                          style={{
                            fontSize: 12.5,
                            color: "#64748B",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                            lineHeight: 1.35,
                            marginTop: 2,
                          }}
                        >
                          {row.preview}
                        </div>
                      </div>

                      {/* Time + Status/Chevron */}
                      <div
                        style={{
                          display: "flex",
                          flexDirection: "column",
                          alignItems: "flex-end",
                          gap: 3,
                          flexShrink: 0,
                        }}
                      >
                        <span className="tp-tabular" style={{ fontSize: 11, color: "#94A3B8" }}>
                          {formatShortTime(entry.createdAt)}
                        </span>
                        {row.statusHint ? (
                          <span style={{ fontSize: 10.5, fontWeight: 550, color: "#64748B" }}>
                            {row.statusHint}
                          </span>
                        ) : (
                          <ChevronRight size={14} strokeWidth={1.8} style={{ color: "#CBD5E1" }} />
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          ))
        )}
      </div>

      {/* Full-Height Pure-White Detail Sheet */}
      {selectedEntry && (() => {
        const isApprovalCard = selectedEntry.kind === "approval_card";
        const detailCategory: Exclude<UnifiedCategory, "all"> = isApprovalCard
          ? "approval"
          : selectedEntry.category;
        const inboxItem = isApprovalCard ? null : selectedEntry.item;
        const approvalItem = isApprovalCard ? selectedEntry.approval : null;
        const emailMeta = inboxItem && detailCategory === "email" ? extractEmailMeta(inboxItem) : null;
        const itemStatus = inboxItem ? getStatus(inboxItem) : null;
        const isBusy = isApprovalCard
          ? busyId === approvalItem?.id
          : Boolean(inboxItem && busyId === inboxItem.id);
        const isDel = Boolean(inboxItem && deletingId === inboxItem.id);
        const bodyText = inboxItem ? (inboxItem.body || "").trim() : "";
        const summaryText = inboxItem
          ? (inboxItem.summary || inboxItem.syncedSummary || inboxItem.greeting || "").trim()
          : (approvalItem?.summary || "").trim();
        const detailTitle = approvalItem
          ? approvalItem.botName || approvalItem.threadTitle || "待审批"
          : emailMeta
            ? emailMeta.subject
            : inboxItem?.title || inboxItem?.fromName || "通知";
        const targetThreadId = approvalItem
          ? approvalItem.threadId || null
          : inboxItem
            ? resolveGroupThreadId(inboxItem)
            : null;
        const replySent = Boolean(inboxItem && replySentIds[inboxItem.id]);
        const isReplySubmitting = Boolean(inboxItem && replySubmittingId === inboxItem.id);

        return (
          <div
            style={{
              position: "fixed",
              inset: 0,
              zIndex: 130,
              display: "flex",
              flexDirection: "column",
              background: "#FFFFFF",
            }}
          >
            {/* Detail Header */}
            <div
              className="tp-safe-top"
              style={{
                background: "#FFFFFF",
                borderBottom: "0.5px solid rgba(15, 23, 42, 0.08)",
              }}
            >
              <div
                style={{
                  height: 52,
                  padding: "0 12px",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                }}
              >
                <button
                  type="button"
                  onClick={() => setSelectedEntryId(null)}
                  className="tp-tap"
                  style={{
                    height: 32,
                    minHeight: 32,
                    padding: "0 10px 0 6px",
                    borderRadius: 999,
                    border: "none",
                    background: "transparent",
                    color: "#0F172A",
                    fontSize: 13.5,
                    fontWeight: 600,
                    gap: 4,
                  }}
                >
                  <ArrowLeft size={16} strokeWidth={2} />
                  <span>返回</span>
                </button>

                {renderCategoryBadge(detailCategory)}

                {inboxItem ? (
                  <button
                    type="button"
                    aria-label="删除此条目"
                    disabled={isDel}
                    onClick={() => void handleDeleteItem(inboxItem)}
                    className="tp-tap"
                    style={{
                      width: 32,
                      minWidth: 32,
                      height: 32,
                      minHeight: 32,
                      borderRadius: 999,
                      border: "0.5px solid rgba(15, 23, 42, 0.1)",
                      background: "#FFFFFF",
                      color: "#64748B",
                    }}
                  >
                    {isDel ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} strokeWidth={1.85} />}
                  </button>
                ) : (
                  <div style={{ width: 32 }} />
                )}
              </div>
            </div>

            {/* Detail Scrollable Body */}
            <div
              className="tp-scroll-y tp-safe-bottom"
              style={{
                flex: 1,
                minHeight: 0,
                padding: "20px 18px 36px",
                background: "#FFFFFF",
                display: "flex",
                flexDirection: "column",
                gap: 16,
              }}
            >
              {/* Title + Metadata */}
              <div>
                <h2
                  style={{
                    margin: 0,
                    fontSize: 18,
                    fontWeight: 700,
                    color: "#0F172A",
                    lineHeight: 1.38,
                    letterSpacing: "-0.015em",
                    wordBreak: "break-word",
                  }}
                >
                  {detailTitle}
                </h2>
                {emailMeta ? (
                  <div
                    style={{
                      marginTop: 12,
                      padding: "10px 12px",
                      borderRadius: 12,
                      border: "0.5px solid rgba(15, 23, 42, 0.09)",
                      background: "#FFFFFF",
                      display: "flex",
                      alignItems: "center",
                      gap: 10,
                    }}
                  >
                    <MobileSenderMonogram name={emailMeta.fromDisplay} size={34} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "baseline", gap: 6, flexWrap: "wrap" }}>
                        <span style={{ fontSize: 13.5, fontWeight: 650, color: "#0F172A" }}>
                          {emailMeta.fromDisplay}
                        </span>
                        {emailMeta.fromAddress && emailMeta.fromAddress !== emailMeta.fromDisplay && (
                          <span
                            style={{
                              fontFamily: "var(--font-mono)",
                              fontSize: 11,
                              color: "#64748B",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                            }}
                          >
                            &lt;{emailMeta.fromAddress}&gt;
                          </span>
                        )}
                      </div>
                      <div style={{ marginTop: 2, fontSize: 11.5, color: "#94A3B8" }}>
                        {emailMeta.channelLabel} · {formatShortTime(selectedEntry.createdAt)}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div
                    style={{
                      marginTop: 8,
                      display: "flex",
                      alignItems: "center",
                      gap: 8,
                      flexWrap: "wrap",
                      fontSize: 12.5,
                      color: "#64748B",
                    }}
                  >
                    {approvalItem?.threadTitle ? (
                      <span>会话：{approvalItem.threadTitle}</span>
                    ) : inboxItem?.fromName ? (
                      <span>来自：{inboxItem.fromName}</span>
                    ) : null}
                    <span className="tp-tabular" style={{ color: "#94A3B8" }}>
                      {formatShortTime(selectedEntry.createdAt)}
                    </span>
                  </div>
                )}
              </div>

              <div style={{ height: 0.5, background: "rgba(15, 23, 42, 0.08)" }} />

              {/* Chronological Email Context Timeline OR Full Readable Content */}
              {inboxItem && detailCategory === "email" ? (
                (() => {
                  const threadState = emailThreads[inboxItem.id];
                  const threadMessages = threadState?.messages ?? [];
                  const isLoadingThread = Boolean(threadState?.loading);
                  const hasThread = threadMessages.length > 0;

                  return (
                    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                      {isLoadingThread && !hasThread && (
                        <div
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 6,
                            fontSize: 12,
                            color: "#94A3B8",
                          }}
                        >
                          <Loader2 size={12.5} className="animate-spin" />
                          <span>正在加载邮件往来上下文…</span>
                        </div>
                      )}

                      {hasThread ? (
                        <>
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              fontSize: 12,
                              color: "#64748B",
                            }}
                          >
                            <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontWeight: 550 }}>
                              <MessageSquare size={12.5} strokeWidth={1.85} />
                              <span className="tp-tabular">邮件往来 · {threadMessages.length} 封</span>
                            </span>
                            {isLoadingThread && <Loader2 size={12} className="animate-spin" />}
                          </div>

                          {threadMessages.map((msg, idx) => {
                            const msgKey = `${inboxItem.id}:${msg.id || idx}`;
                            const isLatest = idx === threadMessages.length - 1;
                            const isExpanded = isLatest
                              ? expandedThreadMsgs[msgKey] !== false
                              : Boolean(expandedThreadMsgs[msgKey]);
                            const parsedFrom = parseMobileSenderDisplay(msg.from);
                            const displayName = msg.isSent ? "我" : parsedFrom.name;
                            const snippet = (msg.body || "").replace(/\s+/g, " ").trim();

                            if (!isExpanded) {
                              return (
                                <button
                                  key={msgKey}
                                  type="button"
                                  onClick={() =>
                                    setExpandedThreadMsgs((prev) => ({
                                      ...prev,
                                      [msgKey]: true,
                                    }))
                                  }
                                  className="tp-tap"
                                  style={{
                                    width: "100%",
                                    padding: "10px 12px",
                                    borderRadius: 12,
                                    border: "0.5px solid rgba(15, 23, 42, 0.09)",
                                    background: "#FFFFFF",
                                    display: "flex",
                                    alignItems: "center",
                                    gap: 10,
                                    textAlign: "left",
                                    cursor: "pointer",
                                  }}
                                >
                                  <MobileSenderMonogram
                                    name={parsedFrom.name}
                                    size={28}
                                    isSent={Boolean(msg.isSent)}
                                  />
                                  <div style={{ flex: 1, minWidth: 0 }}>
                                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                      <span style={{ fontSize: 13, fontWeight: 600, color: "#0F172A" }}>
                                        {displayName}
                                      </span>
                                      {msg.isSent && (
                                        <span
                                          style={{
                                            fontSize: 10,
                                            fontWeight: 650,
                                            padding: "1px 6px",
                                            borderRadius: 999,
                                            background: "#0F172A",
                                            color: "#FFFFFF",
                                          }}
                                        >
                                          我
                                        </span>
                                      )}
                                      <span
                                        className="tp-tabular"
                                        style={{ marginLeft: "auto", fontSize: 11, color: "#94A3B8" }}
                                      >
                                        {formatMobileThreadTime(msg)}
                                      </span>
                                    </div>
                                    <div
                                      style={{
                                        marginTop: 2,
                                        fontSize: 12,
                                        color: "#64748B",
                                        overflow: "hidden",
                                        textOverflow: "ellipsis",
                                        whiteSpace: "nowrap",
                                      }}
                                    >
                                      {snippet || "（无正文内容）"}
                                    </div>
                                  </div>
                                  <ChevronDown size={14} style={{ color: "#94A3B8", flexShrink: 0 }} />
                                </button>
                              );
                            }

                            return (
                              <div
                                key={msgKey}
                                style={{
                                  borderRadius: 12,
                                  border: isLatest
                                    ? "0.5px solid rgba(15, 23, 42, 0.14)"
                                    : "0.5px solid rgba(15, 23, 42, 0.09)",
                                  background: "#FFFFFF",
                                  overflow: "hidden",
                                }}
                              >
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (!isLatest) {
                                      setExpandedThreadMsgs((prev) => ({
                                        ...prev,
                                        [msgKey]: false,
                                      }));
                                    }
                                  }}
                                  style={{
                                    width: "100%",
                                    padding: "10px 12px",
                                    border: "none",
                                    borderBottom: "0.5px solid rgba(15, 23, 42, 0.08)",
                                    background: "transparent",
                                    display: "flex",
                                    alignItems: "center",
                                    justifyContent: "space-between",
                                    gap: 8,
                                    textAlign: "left",
                                    cursor: isLatest ? "default" : "pointer",
                                  }}
                                >
                                  <div style={{ display: "flex", alignItems: "center", gap: 9, minWidth: 0 }}>
                                    <MobileSenderMonogram
                                      name={parsedFrom.name}
                                      size={28}
                                      isSent={Boolean(msg.isSent)}
                                    />
                                    <div style={{ minWidth: 0 }}>
                                      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                                        <span style={{ fontSize: 13, fontWeight: 650, color: "#0F172A" }}>
                                          {displayName}
                                        </span>
                                        {msg.isSent && (
                                          <span
                                            style={{
                                              fontSize: 10,
                                              fontWeight: 650,
                                              padding: "1px 6px",
                                              borderRadius: 999,
                                              background: "#0F172A",
                                              color: "#FFFFFF",
                                            }}
                                          >
                                            我
                                          </span>
                                        )}
                                      </div>
                                      {msg.to && (
                                        <div
                                          style={{
                                            fontSize: 11,
                                            color: "#94A3B8",
                                            overflow: "hidden",
                                            textOverflow: "ellipsis",
                                            whiteSpace: "nowrap",
                                          }}
                                        >
                                          致 {msg.to}
                                        </div>
                                      )}
                                    </div>
                                  </div>
                                  <div style={{ display: "inline-flex", alignItems: "center", gap: 5, flexShrink: 0 }}>
                                    <span className="tp-tabular" style={{ fontSize: 11, color: "#94A3B8" }}>
                                      {formatMobileThreadTime(msg)}
                                    </span>
                                    {!isLatest && <ChevronUp size={14} style={{ color: "#94A3B8" }} />}
                                  </div>
                                </button>
                                <div
                                  style={{
                                    padding: "12px 13px",
                                    fontSize: 14,
                                    color: "#1E293B",
                                    lineHeight: 1.68,
                                    whiteSpace: "pre-wrap",
                                    wordBreak: "break-word",
                                  }}
                                >
                                  {msg.body?.trim() || "暂无正文内容。"}
                                </div>
                              </div>
                            );
                          })}
                        </>
                      ) : (
                        <>
                          {summaryText &&
                            bodyText &&
                            bodyText !== summaryText &&
                            !bodyText.includes(summaryText) && (
                              <div
                                style={{
                                  padding: "11px 13px",
                                  borderRadius: 12,
                                  background: "#F8FAFC",
                                  border: "0.5px solid rgba(15, 23, 42, 0.08)",
                                  fontSize: 13.5,
                                  color: "#334155",
                                  lineHeight: 1.6,
                                  whiteSpace: "pre-wrap",
                                  wordBreak: "break-word",
                                }}
                              >
                                {summaryText}
                              </div>
                            )}
                          {(bodyText || summaryText) && (
                            <div
                              style={{
                                fontSize: 14.5,
                                color: "#1E293B",
                                lineHeight: 1.7,
                                whiteSpace: "pre-wrap",
                                wordBreak: "break-word",
                              }}
                            >
                              {bodyText || summaryText}
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  );
                })()
              ) : (
                <>
                  {summaryText && bodyText && bodyText !== summaryText && !bodyText.includes(summaryText) && (
                    <div
                      style={{
                        padding: "11px 13px",
                        borderRadius: 12,
                        background: "#F8FAFC",
                        border: "0.5px solid rgba(15, 23, 42, 0.08)",
                        fontSize: 13.5,
                        color: "#334155",
                        lineHeight: 1.6,
                        whiteSpace: "pre-wrap",
                        wordBreak: "break-word",
                      }}
                    >
                      {summaryText}
                    </div>
                  )}

                  {(bodyText || summaryText) && (
                    <div
                      style={{
                        fontSize: 14.5,
                        color: "#1E293B",
                        lineHeight: 1.7,
                        whiteSpace: "pre-wrap",
                        wordBreak: "break-word",
                      }}
                    >
                      {bodyText || summaryText}
                    </div>
                  )}
                </>
              )}

              {/* Approval Actions */}
              {approvalItem && (
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    flexWrap: "wrap",
                    paddingTop: 8,
                    borderTop: "0.5px solid rgba(15, 23, 42, 0.08)",
                  }}
                >
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void handleResolveApproval(approvalItem, "approved_once")}
                    className="tp-tap"
                    style={{
                      height: 38,
                      minHeight: 38,
                      padding: "0 18px",
                      borderRadius: 999,
                      border: "none",
                      background: "#0F172A",
                      color: "#FFFFFF",
                      fontSize: 13.5,
                      fontWeight: 600,
                      gap: 6,
                    }}
                  >
                    {isBusy ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
                    <span>批准</span>
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void handleResolveApproval(approvalItem, "denied")}
                    className="tp-tap"
                    style={{
                      height: 38,
                      minHeight: 38,
                      padding: "0 18px",
                      borderRadius: 999,
                      border: "0.5px solid rgba(15, 23, 42, 0.14)",
                      background: "#FFFFFF",
                      color: "#334155",
                      fontSize: 13.5,
                      fontWeight: 550,
                    }}
                  >
                    拒绝
                  </button>
                </div>
              )}

              {/* Invite Actions */}
              {inboxItem && detailCategory === "invite" && (
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    flexWrap: "wrap",
                    paddingTop: 8,
                    borderTop: "0.5px solid rgba(15, 23, 42, 0.08)",
                  }}
                >
                  {itemStatus === "pending" ? (
                    <>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void respondItem(inboxItem, "accept")}
                        className="tp-tap"
                        style={{
                          height: 38,
                          minHeight: 38,
                          padding: "0 18px",
                          borderRadius: 999,
                          border: "none",
                          background: "#0F172A",
                          color: "#FFFFFF",
                          fontSize: 13.5,
                          fontWeight: 600,
                          gap: 6,
                        }}
                      >
                        {isBusy ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
                        <span>接受</span>
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void respondItem(inboxItem, "ignore")}
                        className="tp-tap"
                        style={{
                          height: 38,
                          minHeight: 38,
                          padding: "0 18px",
                          borderRadius: 999,
                          border: "0.5px solid rgba(15, 23, 42, 0.14)",
                          background: "#FFFFFF",
                          color: "#334155",
                          fontSize: 13.5,
                          fontWeight: 550,
                        }}
                      >
                        忽略
                      </button>
                    </>
                  ) : (
                    <span
                      style={{
                        fontSize: 12.5,
                        fontWeight: 600,
                        color: "#475569",
                        padding: "5px 12px",
                        borderRadius: 999,
                        background: "#F1F5F9",
                      }}
                    >
                      {itemStatus === "accepted" ? "已接受" : itemStatus === "ignored" ? "已忽略" : "已处理"}
                    </span>
                  )}

                  {itemStatus === "accepted" && inboxItem.projectId && onOpenTeam && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenTeam(inboxItem.projectId);
                      }}
                      className="tp-tap"
                      style={{
                        height: 36,
                        minHeight: 36,
                        padding: "0 14px",
                        borderRadius: 999,
                        border: "0.5px solid rgba(15, 23, 42, 0.14)",
                        background: "#FFFFFF",
                        color: "#0F172A",
                        fontSize: 13,
                        fontWeight: 600,
                        gap: 5,
                      }}
                    >
                      <span>查看项目</span>
                      <ArrowRight size={13} />
                    </button>
                  )}
                </div>
              )}

              {/* Real Editable Email Reply Composer */}
              {inboxItem && detailCategory === "email" && (
                <div
                  style={{
                    marginTop: 4,
                    padding: 14,
                    borderRadius: 14,
                    border: "0.5px solid rgba(15, 23, 42, 0.1)",
                    background: "#FAFAFA",
                    display: "flex",
                    flexDirection: "column",
                    gap: 9,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <span style={{ fontSize: 13, fontWeight: 650, color: "#0F172A" }}>回复邮件</span>
                    {replySent && (
                      <span style={{ fontSize: 12, fontWeight: 600, color: "#059669" }}>已发送回复</span>
                    )}
                  </div>
                  <input
                    type="email"
                    value={replyTos[inboxItem.id] ?? emailMeta?.fromAddress ?? ""}
                    onChange={(e) => setReplyTos((prev) => ({ ...prev, [inboxItem.id]: e.target.value }))}
                    placeholder="收件人邮箱 (to)"
                    style={{
                      width: "100%",
                      height: 36,
                      padding: "0 11px",
                      borderRadius: 9,
                      border: "0.5px solid rgba(15, 23, 42, 0.12)",
                      background: "#FFFFFF",
                      color: "#0F172A",
                      fontSize: 13,
                      outline: "none",
                      boxSizing: "border-box",
                    }}
                  />
                  <input
                    type="text"
                    value={
                      replySubjects[inboxItem.id] ??
                      (emailMeta
                        ? emailMeta.subject.toLowerCase().startsWith("re:")
                          ? emailMeta.subject
                          : `Re: ${emailMeta.subject}`
                        : "")
                    }
                    onChange={(e) => setReplySubjects((prev) => ({ ...prev, [inboxItem.id]: e.target.value }))}
                    placeholder="主题 (subject)"
                    style={{
                      width: "100%",
                      height: 36,
                      padding: "0 11px",
                      borderRadius: 9,
                      border: "0.5px solid rgba(15, 23, 42, 0.12)",
                      background: "#FFFFFF",
                      color: "#0F172A",
                      fontSize: 13,
                      outline: "none",
                      boxSizing: "border-box",
                    }}
                  />
                  <textarea
                    rows={5}
                    value={replyBodies[inboxItem.id] ?? emailMeta?.draftReply ?? ""}
                    disabled={isReplySubmitting}
                    onChange={(e) => setReplyBodies((prev) => ({ ...prev, [inboxItem.id]: e.target.value }))}
                    placeholder="输入邮件回复正文…"
                    style={{
                      width: "100%",
                      padding: "10px 11px",
                      borderRadius: 10,
                      border: "0.5px solid rgba(15, 23, 42, 0.12)",
                      background: "#FFFFFF",
                      color: "#0F172A",
                      fontSize: 13.5,
                      lineHeight: 1.55,
                      resize: "vertical",
                      outline: "none",
                      boxSizing: "border-box",
                      fontFamily: "inherit",
                    }}
                  />
                  {replyErrors[inboxItem.id] && (
                    <div style={{ fontSize: 12, color: "#DC2626" }}>{replyErrors[inboxItem.id]}</div>
                  )}
                  <div style={{ display: "flex", justifyContent: "flex-end" }}>
                    <button
                      type="button"
                      disabled={isReplySubmitting || !(replyBodies[inboxItem.id] ?? emailMeta?.draftReply ?? "").trim()}
                      onClick={() => void handleSendDirectEmailReply(inboxItem)}
                      className="tp-tap"
                      style={{
                        height: 36,
                        minHeight: 36,
                        padding: "0 16px",
                        borderRadius: 999,
                        border: "none",
                        background: "#0F172A",
                        color: "#FFFFFF",
                        fontSize: 13,
                        fontWeight: 600,
                        gap: 6,
                        opacity:
                          isReplySubmitting || !(replyBodies[inboxItem.id] ?? emailMeta?.draftReply ?? "").trim()
                            ? 0.45
                            : 1,
                      }}
                    >
                      {isReplySubmitting ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />}
                      <span>发送邮件</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Jump to Thread */}
              {targetThreadId && (
                <div style={{ paddingTop: 4 }}>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenThread(targetThreadId);
                    }}
                    className="tp-tap"
                    style={{
                      width: "100%",
                      height: 40,
                      minHeight: 40,
                      borderRadius: 12,
                      border: "0.5px solid rgba(15, 23, 42, 0.12)",
                      background: "#FFFFFF",
                      color: "#0F172A",
                      fontSize: 13.5,
                      fontWeight: 600,
                      gap: 6,
                    }}
                  >
                    <span>进入会话</span>
                    <ArrowRight size={14} />
                  </button>
                </div>
              )}
            </div>
          </div>
        );
      })()}
    </div>
  );
}
