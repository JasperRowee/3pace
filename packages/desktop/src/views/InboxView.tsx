import type { AppBootstrapSnapshot, NeedsYouItem } from "@3pace/shared";
import { Button, PersonAvatar, cn } from "@3pace/ui";
import {
  ArrowUpRight,
  Bell,
  BellOff,
  Check,
  ChevronDown,
  ChevronUp,
  Inbox,
  Loader2,
  Mail,
  MessageSquare,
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
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  desktopApi,
  type InboxEmailThreadMessage,
  type InboxItemClient,
} from "../lib/api.ts";
import { Markdown } from "../lib/markdown.tsx";
import { useAppState } from "../state/AppStateContext.tsx";
import { useI18n } from "../state/I18nContext.tsx";

export type InboxCategory =
  | "approval"
  | "invite"
  | "email"
  | "program_push"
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
  status?: InboxItemClient["status"] | "info" | "replied";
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

type SectionKey = "pending" | "today" | "earlier";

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

const CATEGORY_META: Record<InboxCategory, { label: string; shortLabel: string }> = {
  approval: { label: "审批", shortLabel: "审批" },
  invite: { label: "邀请", shortLabel: "邀请" },
  email: { label: "邮件", shortLabel: "邮件" },
  program_push: { label: "程序推送", shortLabel: "程序推送" },
  proactive_push: { label: "主动推送", shortLabel: "主动推送" },
};

const FILTER_TABS: Array<{ id: InboxFilterTab; label: string }> = [
  { id: "all", label: "全部" },
  { id: "approval", label: "审批" },
  { id: "invite", label: "邀请" },
  { id: "email", label: "邮件" },
  { id: "program_push", label: "程序推送" },
  { id: "proactive_push", label: "主动推送" },
];

const SECTION_LABELS: Record<SectionKey, string> = {
  pending: "待处理",
  today: "今日",
  earlier: "更早",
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

function resolveInboxCategory(item: ExtendedInboxItem): InboxCategory {
  const raw = typeof item.category === "string" ? item.category.trim().toLowerCase() : "";
  if (raw === "approval" || raw === "审批") return "approval";
  if (raw === "invite" || raw === "邀请") return "invite";
  if (raw === "email" || raw === "mail" || raw === "邮件") return "email";
  if (raw === "program_push" || raw === "程序推送" || raw === "script" || raw === "routine") {
    return "program_push";
  }
  if (raw === "proactive_push" || raw === "主动推送" || raw === "proactive") {
    return "proactive_push";
  }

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

function formatCompactTime(ts: number): string {
  if (!ts) return "";
  const now = new Date();
  const d = new Date(ts);
  const diffSec = Math.max(0, Math.floor((now.getTime() - ts) / 1000));
  if (diffSec < 60) return "刚刚";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
  const isSameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (isSameDay) {
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }
  return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function formatExactTimestamp(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
}

function getStartOfTodayMs(): number {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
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

function stripPreviewMarkdown(text: string): string {
  return text
    .replace(/[#>*`_~\[\]()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function getEmailMetadata(item: ExtendedInboxItem): {
  sender: string;
  senderEmail: string;
  subject: string;
  draftReply: string;
  channel: string;
  replied: boolean;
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
  const replied =
    item.status === "replied" ||
    meta.replied === true ||
    typeof meta.repliedAt === "number";
  return {
    sender,
    senderEmail: fromEmail || item.emailTo || "",
    subject,
    draftReply,
    channel: formatSourceChannel(item.sourceChannel),
    replied,
  };
}

function getEntryTitle(entry: UnifiedFeedEntry): string {
  if (entry.entryType === "needs_you") {
    const ny = entry.needsYou;
    return ny.threadTitle || (ny.remoteSessionId ? "远程屏幕控制请求" : "待审批操作");
  }
  const item = entry.item;
  if (entry.category === "email") {
    return getEmailMetadata(item).subject;
  }
  if (entry.category === "invite") {
    if (item.kind === "friend_request") {
      return `${item.fromName || "有人"} 请求添加你为好友`;
    }
    if (isProjectInviteItem(item)) {
      return `${item.fromName || "团队成员"} 邀请加入「${item.projectName || item.resourceTitle || "未命名项目"}」`;
    }
    return `${item.fromName || "有人"} 邀请加入「${item.groupName || "群聊"}」`;
  }
  return (
    item.title ||
    (entry.category === "program_push"
      ? (typeof item.metadata?.routineName === "string" && item.metadata.routineName) ||
        item.fromName ||
        "程序定时推送"
      : item.fromName || item.resourceTitle || CATEGORY_META[entry.category].label)
  );
}

function getEntryPreview(entry: UnifiedFeedEntry): string {
  if (entry.entryType === "needs_you") {
    return stripPreviewMarkdown(entry.needsYou.summary || "等待你的审批确认");
  }
  const item = entry.item;
  const full = stripPreviewMarkdown(getFullItemBody(item));
  if (entry.category === "email") {
    const meta = getEmailMetadata(item);
    return full ? `${meta.sender} · ${full}` : meta.sender;
  }
  return full || item.fromName || CATEGORY_META[entry.category].label;
}

function getEntrySourceLabel(entry: UnifiedFeedEntry): string {
  if (entry.entryType === "needs_you") {
    return entry.needsYou.remoteSessionId ? "远程控制请求" : entry.needsYou.threadTitle || "会话审批";
  }
  const item = entry.item;
  if (entry.category === "email") {
    const meta = getEmailMetadata(item);
    return `${meta.sender} · ${meta.channel}`;
  }
  if (entry.category === "program_push") {
    const routineName = typeof item.metadata?.routineName === "string" ? item.metadata.routineName : "";
    return routineName || item.fromName || "自动化程序";
  }
  return item.fromName || item.groupName || item.projectName || "3pace 助理";
}

function CategoryGlyph({
  category,
  size = 14,
  isRemote = false,
  isGroupInvite = false,
}: {
  category: InboxCategory;
  size?: number;
  isRemote?: boolean;
  isGroupInvite?: boolean;
}) {
  if (category === "approval" && isRemote) {
    return <Monitor size={size} strokeWidth={1.65} />;
  }
  switch (category) {
    case "program_push":
      return <Terminal size={size} strokeWidth={1.65} />;
    case "invite":
      return isGroupInvite ? (
        <Users size={size} strokeWidth={1.65} />
      ) : (
        <UserPlus size={size} strokeWidth={1.65} />
      );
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
        fontSize: 11,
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

const MONOGRAM_TONES: ReadonlyArray<{ bg: string; fg: string; border: string }> = [
  { bg: "var(--bg-subtle)", fg: "var(--ink-secondary)", border: "var(--edge-hairline)" },
  { bg: "rgba(15, 23, 42, 0.07)", fg: "#1E293B", border: "rgba(15, 23, 42, 0.13)" },
  { bg: "rgba(13, 148, 136, 0.09)", fg: "#0F766E", border: "rgba(13, 148, 136, 0.16)" },
  { bg: "rgba(124, 58, 237, 0.09)", fg: "#6D28D9", border: "rgba(124, 58, 237, 0.16)" },
  { bg: "rgba(217, 119, 6, 0.09)", fg: "#B45309", border: "rgba(217, 119, 6, 0.16)" },
  { bg: "rgba(225, 29, 72, 0.08)", fg: "#BE123C", border: "rgba(225, 29, 72, 0.15)" },
];

function parseSenderDisplay(raw: string): { name: string; email: string } {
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

function getMonogramInitials(rawName: string): string {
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

function hashSeed(input: string): number {
  let h = 0;
  for (let i = 0; i < input.length; i += 1) {
    h = (h * 31 + input.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

function SenderMonogram({
  name,
  size = 30,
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
        className="inline-flex shrink-0 items-center justify-center rounded-full font-semibold select-none"
        style={{
          width: size,
          height: size,
          fontSize: Math.max(10, Math.round(size * 0.4)),
          background: "var(--ink-primary)",
          color: "var(--bg-canvas)",
        }}
      >
        我
      </span>
    );
  }
  const initials = getMonogramInitials(name);
  const tone = MONOGRAM_TONES[hashSeed(name || "mail") % MONOGRAM_TONES.length]!;
  return (
    <span
      aria-hidden="true"
      className="inline-flex shrink-0 items-center justify-center rounded-full font-semibold tracking-[-0.02em] select-none"
      style={{
        width: size,
        height: size,
        fontSize: initials.length > 1 ? Math.max(10, Math.round(size * 0.36)) : Math.max(11, Math.round(size * 0.42)),
        background: tone.bg,
        color: tone.fg,
        border: `0.5px solid ${tone.border}`,
      }}
    >
      {initials}
    </span>
  );
}

function formatThreadMessageTime(msg: InboxEmailThreadMessage): string {
  const ts = msg.timestampMs ?? (msg.date ? Date.parse(msg.date) : NaN);
  if (Number.isFinite(ts) && ts > 0) {
    return formatExactTimestamp(ts);
  }
  return msg.date || "";
}

function formatThreadMessageCompactTime(msg: InboxEmailThreadMessage): string {
  const ts = msg.timestampMs ?? (msg.date ? Date.parse(msg.date) : NaN);
  if (Number.isFinite(ts) && ts > 0) {
    return formatCompactTime(ts);
  }
  return msg.date || "";
}

export function InboxView() {
  const { snapshot, refreshSnapshot, openThread, setActiveSection } = useAppState();
  const { locale, t } = useI18n();
  const isZh = locale === "zh-CN";

  const [activeFilter, setActiveFilter] = useState<InboxFilterTab>("all");
  const [selectedEntryId, setSelectedEntryId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [clearingRead, setClearingRead] = useState(false);
  const [deletingIds, setDeletingIds] = useState<Record<string, boolean>>({});
  const [optimisticDeletedIds, setOptimisticDeletedIds] = useState<Record<string, boolean>>({});
  const [scanning, setScanning] = useState(false);
  const [noticeBanner, setNoticeBanner] = useState<{ kind: "info" | "error"; text: string } | null>(
    null,
  );
  const [dismissedNeedsYouIds, setDismissedNeedsYouIds] = useState<Record<string, boolean>>({});
  const [optimisticReadIds, setOptimisticReadIds] = useState<Record<string, boolean>>({});
  const [feedbackBusyId, setFeedbackBusyId] = useState<string | null>(null);
  const [optimisticFeedback, setOptimisticFeedback] = useState<Record<string, "always" | "less">>({});
  const [showMutedDrawer, setShowMutedDrawer] = useState(false);

  // Direct email reply state per item
  const [replyBodies, setReplyBodies] = useState<Record<string, string>>({});
  const [replySubjects, setReplySubjects] = useState<Record<string, string>>({});
  const [replyRecipients, setReplyRecipients] = useState<Record<string, string>>({});
  const [replyBusyId, setReplyBusyId] = useState<string | null>(null);
  const [sentEmailIds, setSentEmailIds] = useState<Record<string, boolean>>({});
  const [replyFeedback, setReplyFeedback] = useState<
    Record<string, { ok: boolean; message: string }>
  >({});

  // Email context thread state per inbox item
  const [emailThreads, setEmailThreads] = useState<
    Record<
      string,
      {
        loading: boolean;
        loaded: boolean;
        messages: InboxEmailThreadMessage[];
        error?: string;
      }
    >
  >({});
  const [expandedThreadMsgs, setExpandedThreadMsgs] = useState<Record<string, boolean>>({});
  const fetchedThreadIdsRef = useRef<Set<string>>(new Set());

  const loadEmailThread = useCallback(async (itemId: string, force = false) => {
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
    const res = await desktopApi.fetchInboxEmailThread(itemId);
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
        error: res.ok ? undefined : res.error,
      },
    }));
  }, []);

  const didInitialSyncRef = useRef(false);

  const rawInbox = useMemo<ExtendedInboxItem[]>(() => {
    const list = (snapshot as SnapshotWithInbox).inbox ?? [];
    return [...list]
      .filter((item) => !optimisticDeletedIds[item.id])
      .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  }, [snapshot, optimisticDeletedIds]);

  useEffect(() => {
    if (didInitialSyncRef.current) return;
    didInitialSyncRef.current = true;
    void refreshSnapshot();
  }, [refreshSnapshot]);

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
      approval: 0,
      invite: 0,
      email: 0,
      program_push: 0,
      proactive_push: 0,
    };
    for (const entry of unifiedEntries) {
      counts[entry.category] += 1;
    }
    return counts;
  }, [unifiedEntries]);

  const unreadTotalCount = useMemo(
    () => unifiedEntries.filter((e) => e.unread).length,
    [unifiedEntries],
  );

  const visibleEntries = useMemo(() => {
    if (activeFilter === "all") return unifiedEntries;
    return unifiedEntries.filter((entry) => entry.category === activeFilter);
  }, [unifiedEntries, activeFilter]);

  const isEntryPending = (entry: UnifiedFeedEntry): boolean => {
    if (entry.entryType === "needs_you") return true;
    const { item, category } = entry;
    if (category === "approval") return item.status === "pending" || !item.status;
    if (category === "invite") return item.status === "pending";
    if (category === "email") {
      if (sentEmailIds[item.id]) return false;
      return !getEmailMetadata(item).replied;
    }
    return false;
  };

  const sectionedEntries = useMemo(() => {
    const startOfToday = getStartOfTodayMs();
    const groups: Record<SectionKey, UnifiedFeedEntry[]> = {
      pending: [],
      today: [],
      earlier: [],
    };
    for (const entry of visibleEntries) {
      if (isEntryPending(entry)) {
        groups.pending.push(entry);
      } else if (entry.createdAt >= startOfToday) {
        groups.today.push(entry);
      } else {
        groups.earlier.push(entry);
      }
    }
    return (["pending", "today", "earlier"] as SectionKey[])
      .map((key) => ({ key, label: SECTION_LABELS[key], items: groups[key] }))
      .filter((sec) => sec.items.length > 0);
  }, [visibleEntries, sentEmailIds]);

  const orderedVisibleEntries = useMemo(
    () => sectionedEntries.flatMap((s) => s.items),
    [sectionedEntries],
  );

  // Auto-select first unread or first visible entry cleanly
  useEffect(() => {
    if (orderedVisibleEntries.length === 0) {
      if (selectedEntryId !== null) setSelectedEntryId(null);
      return;
    }
    const stillExists =
      selectedEntryId !== null && orderedVisibleEntries.some((e) => e.id === selectedEntryId);
    if (!stillExists) {
      const firstUnread = orderedVisibleEntries.find((e) => e.unread);
      setSelectedEntryId((firstUnread ?? orderedVisibleEntries[0]!).id);
    }
  }, [orderedVisibleEntries, selectedEntryId]);

  const selectedEntry = useMemo(
    () => orderedVisibleEntries.find((e) => e.id === selectedEntryId) ?? null,
    [orderedVisibleEntries, selectedEntryId],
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

  const handleSelectEntry = (entry: UnifiedFeedEntry) => {
    setSelectedEntryId(entry.id);
    if (entry.entryType === "inbox") {
      autoMarkItemRead(entry.item);
    }
  };

  // Prefill email composer fields & fetch email context thread when an email entry is selected
  useEffect(() => {
    if (!selectedEntry || selectedEntry.entryType !== "inbox" || selectedEntry.category !== "email") {
      return;
    }
    const item = selectedEntry.item;
    const meta = getEmailMetadata(item);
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
    void loadEmailThread(item.id);
  }, [selectedEntry, loadEmailThread]);

  const handleDeleteInboxItem = async (itemId: string) => {
    if (deletingIds[itemId]) return;
    setDeletingIds((prev) => ({ ...prev, [itemId]: true }));
    setOptimisticDeletedIds((prev) => ({ ...prev, [itemId]: true }));
    setNoticeBanner(null);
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
        setNoticeBanner({ kind: "error", text: "删除消息失败，请稍后重试" });
      }
    } catch {
      setOptimisticDeletedIds((prev) => {
        const next = { ...prev };
        delete next[itemId];
        return next;
      });
      setNoticeBanner({ kind: "error", text: "删除消息失败，请检查网络连接" });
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
    setNoticeBanner(null);
    try {
      const res = await desktopApi.clearReadInbox();
      if (res.ok) {
        await refreshSnapshot();
        setNoticeBanner({
          kind: "info",
          text:
            typeof res.deletedCount === "number"
              ? `已清空 ${res.deletedCount} 条已读消息`
              : "已清空所有已读消息",
        });
      } else {
        setNoticeBanner({ kind: "error", text: "清空已读失败，请稍后重试" });
      }
    } catch {
      setNoticeBanner({ kind: "error", text: "清空已读失败，请检查网络连接" });
    } finally {
      setClearingRead(false);
    }
  };

  const handleRunHeartbeatScan = async () => {
    if (scanning) return;
    setScanning(true);
    setNoticeBanner(null);
    try {
      const res = await desktopApi.runAssistantHeartbeatNow();
      await refreshSnapshot();
      if (res.ok) {
        const text =
          res.summary ||
          (typeof res.createdCount === "number" && res.createdCount > 0
            ? `巡检完成，新增 ${res.createdCount} 条高价值摘要`
            : "巡检完成，当前暂无新的高价值消息");
        setNoticeBanner({ kind: "info", text });
      } else {
        setNoticeBanner({ kind: "error", text: "巡检未能完成，请检查已连接的邮箱或消息渠道" });
      }
    } finally {
      setScanning(false);
    }
  };

  const handleSubmitFeedback = async (item: ExtendedInboxItem, feedback: "always" | "less") => {
    if (feedbackBusyId === item.id) return;
    setFeedbackBusyId(item.id);
    setNoticeBanner(null);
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
        setNoticeBanner({
          kind: "error",
          text: feedback === "less" ? "设置「不再推送」失败" : "设置「以后必推」失败",
        });
      }
    } catch {
      setOptimisticFeedback((prev) => {
        const next = { ...prev };
        if (prevVal === undefined) delete next[item.id];
        else next[item.id] = prevVal;
        return next;
      });
      setNoticeBanner({ kind: "error", text: "更新推送偏好失败，请检查网络连接" });
    } finally {
      setFeedbackBusyId(null);
    }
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
        setSentEmailIds((prev) => ({ ...prev, [item.id]: true }));
        setReplyBodies((prev) => ({ ...prev, [item.id]: "" }));
        setReplyFeedback((prev) => ({
          ...prev,
          [item.id]: {
            ok: true,
            message: res.messageId ? `邮件已发送（ID: ${res.messageId.slice(0, 12)}）` : "邮件已发送",
          },
        }));
        await Promise.all([refreshSnapshot(), loadEmailThread(item.id, true)]);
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
    setNoticeBanner(null);
    try {
      const res = await desktopApi.respondIncomingRemoteSession(item.remoteSessionId, action);
      if (res.ok) {
        await refreshSnapshot();
      } else {
        setNoticeBanner({
          kind: "error",
          text: res.error || (action === "approve" ? "批准远程控制失败" : "拒绝远程控制失败"),
        });
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleResolveApproval = async (item: NeedsYouItem, approve: boolean) => {
    setBusyId(item.id);
    setNoticeBanner(null);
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
        setNoticeBanner({
          kind: "error",
          text: errMsg || (approve ? "批准操作失败，可前往原会话处理" : "拒绝操作失败"),
        });
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleDismissNeedsYou = async (item: NeedsYouItem) => {
    setBusyId(item.id);
    setNoticeBanner(null);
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
    setNoticeBanner(null);
    try {
      const res = await desktopApi.respondInboxItem(item.id, action);
      if (res.ok) {
        await refreshSnapshot();
      } else {
        setNoticeBanner({
          kind: "error",
          text: res.error || (action === "accept" ? "接受邀请失败" : "拒绝邀请失败"),
        });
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

  /* ------------------------------------------------------------------------ */
  /* Right Pane Detail Renderer                                               */
  /* ------------------------------------------------------------------------ */

  const renderDetailPane = () => {
    if (!selectedEntry) {
      return (
        <div className="flex h-full flex-col items-center justify-center px-8 text-center">
          <div
            className="mb-3 flex h-11 w-11 items-center justify-center rounded-full"
            style={{
              background: "var(--bg-subtle)",
              border: "0.5px solid var(--edge-hairline)",
              color: "var(--ink-muted)",
            }}
          >
            <Inbox size={18} strokeWidth={1.6} />
          </div>
          <p className="text-[14px] font-medium text-[var(--ink-primary)]">
            {orderedVisibleEntries.length === 0 ? "收件箱很干净" : "选择一条消息查看详情"}
          </p>
          <p className="mt-1 max-w-[300px] text-[12.5px] leading-[1.6] text-[var(--ink-muted)]">
            审批请求、团队邀请、外部邮件、程序推送与主动推送都会分区汇总在这里。
          </p>
        </div>
      );
    }

    const isNeedsYou = selectedEntry.entryType === "needs_you";
    const title = getEntryTitle(selectedEntry);
    const sourceLabel = getEntrySourceLabel(selectedEntry);
    const threadId = isNeedsYou ? selectedEntry.needsYou.threadId : selectedEntry.item.threadId;
    const timestampText = formatExactTimestamp(selectedEntry.createdAt);

    if (isNeedsYou) {
      const ny = selectedEntry.needsYou;
      const isBusy = busyId === ny.id;
      const isRemote = Boolean(ny.remoteSessionId);
      const approvalsLabel =
        typeof ny.requiredApprovals === "number" && ny.requiredApprovals > 1
          ? `已批 ${ny.approvedCount ?? 0}/${ny.requiredApprovals}`
          : null;

      return (
        <div className="flex h-full flex-col overflow-hidden bg-white [.dark_&]:bg-[var(--bg-canvas)]">
          {/* Header */}
          <div
            className="flex shrink-0 items-center justify-between gap-4 px-8 py-4"
            style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
          >
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <MonochromeTag>{isRemote ? "远程控制" : "审批"}</MonochromeTag>
              {approvalsLabel ? <MonochromeTag>{approvalsLabel}</MonochromeTag> : null}
              <span className="truncate text-[12.5px] text-[var(--ink-secondary)]">
                {sourceLabel}
              </span>
              {timestampText ? (
                <span className="tp-tabular text-[12px] text-[var(--ink-muted)]">
                  · {timestampText}
                </span>
              ) : null}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {threadId ? (
                <button
                  type="button"
                  title="跳转原会话"
                  onClick={() => openThread(threadId)}
                  className="tp-press inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border-0 bg-transparent px-2 text-[12px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                >
                  <span>原会话</span>
                  <ArrowUpRight size={13} strokeWidth={1.75} />
                </button>
              ) : null}
              <button
                type="button"
                disabled={isBusy}
                title="拒绝并关闭"
                aria-label="拒绝并关闭"
                onClick={() => void handleDismissNeedsYou(ny)}
                className="tp-press inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-[var(--ink-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--status-danger)] disabled:opacity-40"
              >
                <Trash2 size={14} strokeWidth={1.65} />
              </button>
            </div>
          </div>

          {/* Reading canvas */}
          <div className="flex-1 overflow-y-auto px-8 py-7">
            <div className="mx-auto max-w-[740px]">
              <h1 className="text-[20px] font-semibold leading-[1.35] tracking-[-0.015em] text-[var(--ink-primary)]">
                {title}
              </h1>

              <div
                className="mt-5 text-[14px] leading-[1.7] text-[var(--ink-primary)]"
              >
                {ny.summary ? (
                  <Markdown text={ny.summary} />
                ) : (
                  <p className="text-[var(--ink-muted)]">该操作正在等待你的审批确认。</p>
                )}
              </div>

              {/* Inline Approval Action Bar */}
              <div
                className="mt-8 flex flex-wrap items-center gap-2.5 pt-5"
                style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
              >
                {isRemote ? (
                  <>
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={isBusy}
                      onClick={() => void handleRespondRemoteControl(ny, "approve")}
                    >
                      <Check size={13.5} />
                      <span>批准控制</span>
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={isBusy}
                      onClick={() => void handleRespondRemoteControl(ny, "deny")}
                    >
                      <X size={13.5} />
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
                      <Check size={13.5} />
                      <span>批准</span>
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={isBusy}
                      onClick={() => void handleResolveApproval(ny, false)}
                    >
                      <X size={13.5} />
                      <span>拒绝</span>
                    </Button>
                  </>
                )}
                {threadId ? (
                  <Button variant="ghost" size="sm" onClick={() => openThread(threadId)}>
                    <span>跳转原会话</span>
                    <ArrowUpRight size={13} />
                  </Button>
                ) : null}
              </div>
            </div>
          </div>
        </div>
      );
    }

    const item = selectedEntry.item;
    const category = selectedEntry.category;
    const fullBody = getFullItemBody(item);
    const repeatCount = getRepeatCount(item);
    const isBusy = busyId === item.id;
    const isDeleting = Boolean(deletingIds[item.id]);
    const currentFeedback = optimisticFeedback[item.id] ?? item.feedback ?? null;
    const isEmail = category === "email";
    const isInvite = category === "invite";
    const isFriendReq = item.kind === "friend_request";
    const isProjectInvite = isProjectInviteItem(item);
    const emailMeta = isEmail ? getEmailMetadata(item) : null;
    const isEmailReplied = Boolean(isEmail && (sentEmailIds[item.id] || emailMeta?.replied));
    const draftBody = isEmail ? (replyBodies[item.id] ?? emailMeta?.draftReply ?? "") : "";
    const draftSubject = isEmail
      ? (replySubjects[item.id] ??
        (emailMeta!.subject.toLowerCase().startsWith("re:")
          ? emailMeta!.subject
          : `Re: ${emailMeta!.subject}`))
      : "";
    const draftTo = isEmail ? (replyRecipients[item.id] ?? emailMeta?.senderEmail ?? "") : "";
    const isSendingReply = replyBusyId === item.id;
    const emailFeedback = replyFeedback[item.id];

    return (
      <div className="flex h-full flex-col overflow-hidden bg-white [.dark_&]:bg-[var(--bg-canvas)]">
        {/* Right Pane Header */}
        <div
          className="flex shrink-0 items-center justify-between gap-4 px-8 py-4"
          style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
        >
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <MonochromeTag>
              {isEmail
                ? emailMeta!.channel
                : isInvite
                  ? isFriendReq
                    ? "好友申请"
                    : isProjectInvite
                      ? "项目邀请"
                      : "群聊邀请"
                  : CATEGORY_META[category].shortLabel}
            </MonochromeTag>
            {repeatCount > 1 ? <MonochromeTag>×{repeatCount}</MonochromeTag> : null}
            {isInvite && item.status === "accepted" ? <MonochromeTag>已接受</MonochromeTag> : null}
            {isInvite && item.status === "ignored" ? <MonochromeTag>已拒绝</MonochromeTag> : null}
            {isEmailReplied ? <MonochromeTag>已回复</MonochromeTag> : null}
            <span className="truncate text-[12.5px] text-[var(--ink-secondary)]">
              {sourceLabel}
            </span>
            {timestampText ? (
              <span className="tp-tabular text-[12px] text-[var(--ink-muted)]">
                · {timestampText}
              </span>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {threadId ? (
              <button
                type="button"
                title="跳转原会话"
                onClick={() => {
                  autoMarkItemRead(item);
                  openThread(threadId);
                }}
                className="tp-press inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border-0 bg-transparent px-2 text-[12px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
              >
                <span>跳转原会话</span>
                <ArrowUpRight size={13} strokeWidth={1.75} />
              </button>
            ) : null}
            <button
              type="button"
              disabled={isDeleting}
              title="删除"
              aria-label="删除此条消息"
              onClick={() => void handleDeleteInboxItem(item.id)}
              className="tp-press inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-[var(--ink-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--status-danger)] disabled:opacity-40"
            >
              <Trash2 size={14} strokeWidth={1.65} />
            </button>
          </div>
        </div>

        {/* Reading & Action Body */}
        <div className="flex-1 overflow-y-auto px-8 py-7">
          <div className="mx-auto max-w-[740px]">
            {/* Crisp Subject Header */}
            <div className="flex items-start gap-3">
              {isInvite && item.fromName ? (
                item.fromAvatarUrl ? (
                  <PersonAvatar name={item.fromName} avatarUrl={item.fromAvatarUrl} size={36} />
                ) : (
                  <SenderMonogram name={item.fromName} size={36} />
                )
              ) : null}
              <div className="min-w-0 flex-1">
                <h1 className="text-[20px] font-semibold leading-[1.35] tracking-[-0.015em] text-[var(--ink-primary)]">
                  {title}
                </h1>
              </div>
            </div>

            {/* Sender Metadata Card for Emails */}
            {isEmail && emailMeta ? (
              <div
                className="mt-4 flex items-center justify-between gap-3 rounded-[12px] bg-white px-4 py-3 [.dark_&]:bg-[var(--bg-elevated)]"
                style={{
                  border: "0.5px solid var(--edge-hairline)",
                  boxShadow: "var(--shadow-xs)",
                }}
              >
                <div className="flex min-w-0 items-center gap-3">
                  <SenderMonogram name={emailMeta.sender} size={36} />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                      <span className="text-[13.5px] font-semibold text-[var(--ink-primary)]">
                        {emailMeta.sender}
                      </span>
                      {emailMeta.senderEmail && emailMeta.senderEmail !== emailMeta.sender ? (
                        <span className="font-mono-code truncate text-[11.5px] text-[var(--ink-tertiary)]">
                          &lt;{emailMeta.senderEmail}&gt;
                        </span>
                      ) : null}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11.5px] text-[var(--ink-muted)]">
                      {item.emailTo ? <span className="truncate">收件人：{item.emailTo}</span> : null}
                      <span>经由 {emailMeta.channel}</span>
                    </div>
                  </div>
                </div>
                {timestampText ? (
                  <span className="tp-tabular shrink-0 text-[11.5px] text-[var(--ink-muted)]">
                    {timestampText}
                  </span>
                ) : null}
              </div>
            ) : null}

            {/* Email Thread Context Timeline OR Standard Body */}
            {isEmail ? (
              (() => {
                const threadState = emailThreads[item.id];
                const threadMessages = threadState?.messages ?? [];
                const isLoadingThread = Boolean(threadState?.loading);
                const hasThread = threadMessages.length > 0;
                const earlierCount = Math.max(0, threadMessages.length - 1);
                const allEarlierExpanded =
                  earlierCount > 0 &&
                  threadMessages
                    .slice(0, -1)
                    .every((m, idx) => Boolean(expandedThreadMsgs[`${item.id}:${m.id || idx}`]));

                const toggleAllEarlier = () => {
                  const nextVal = !allEarlierExpanded;
                  setExpandedThreadMsgs((prev) => {
                    const next = { ...prev };
                    threadMessages.slice(0, -1).forEach((m, idx) => {
                      next[`${item.id}:${m.id || idx}`] = nextVal;
                    });
                    return next;
                  });
                };

                return (
                  <div className="mt-5">
                    {isLoadingThread && !hasThread ? (
                      <div className="mb-3 flex items-center gap-2 text-[12px] text-[var(--ink-muted)]">
                        <Loader2 size={13} className="animate-spin" />
                        <span>正在加载邮件往来上下文…</span>
                      </div>
                    ) : null}

                    {hasThread ? (
                      <div className="flex flex-col gap-2.5">
                        {/* Timeline Header */}
                        <div className="flex items-center justify-between gap-2 px-0.5">
                          <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--ink-tertiary)]">
                            <MessageSquare size={12.5} strokeWidth={1.8} />
                            <span className="tp-tabular">邮件往来 · {threadMessages.length} 封</span>
                            {isLoadingThread ? (
                              <Loader2 size={11.5} className="animate-spin text-[var(--ink-muted)]" />
                            ) : null}
                          </span>
                          {earlierCount > 0 ? (
                            <button
                              type="button"
                              onClick={toggleAllEarlier}
                              className="tp-press cursor-pointer border-0 bg-transparent px-1.5 py-0.5 text-[11.5px] font-medium text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)]"
                            >
                              {allEarlierExpanded ? "折叠历史邮件" : `展开全部历史 (${earlierCount})`}
                            </button>
                          ) : null}
                        </div>

                        {/* Chronological Messages */}
                        <div className="relative flex flex-col gap-2">
                          {threadMessages.map((msg, idx) => {
                            const msgKey = `${item.id}:${msg.id || idx}`;
                            const isLatest = idx === threadMessages.length - 1;
                            const isExpanded = isLatest
                              ? expandedThreadMsgs[msgKey] !== false
                              : Boolean(expandedThreadMsgs[msgKey]);
                            const parsedFrom = parseSenderDisplay(msg.from);
                            const displayName = msg.isSent ? "我" : parsedFrom.name;
                            const snippet = stripPreviewMarkdown(msg.body || "");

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
                                  className="tp-press group flex w-full cursor-pointer items-center gap-2.5 rounded-[11px] bg-white px-3.5 py-2.5 text-left outline-none transition-colors hover:bg-[var(--bg-hover)] [.dark_&]:bg-[var(--bg-elevated)]"
                                  style={{ border: "0.5px solid var(--edge-hairline)" }}
                                >
                                  <SenderMonogram
                                    name={parsedFrom.name}
                                    size={26}
                                    isSent={Boolean(msg.isSent)}
                                  />
                                  <div className="flex min-w-0 flex-1 items-center gap-2">
                                    <span className="shrink-0 text-[12.5px] font-medium text-[var(--ink-primary)]">
                                      {displayName}
                                    </span>
                                    {msg.isSent ? (
                                      <span
                                        className="inline-flex shrink-0 items-center rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-none"
                                        style={{
                                          background: "var(--ink-primary)",
                                          color: "var(--bg-canvas)",
                                        }}
                                      >
                                        我
                                      </span>
                                    ) : null}
                                    <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--ink-tertiary)]">
                                      {snippet || "（无正文内容）"}
                                    </span>
                                  </div>
                                  <span className="tp-tabular shrink-0 text-[11px] text-[var(--ink-muted)]">
                                    {formatThreadMessageCompactTime(msg)}
                                  </span>
                                  <ChevronDown
                                    size={13}
                                    className="shrink-0 text-[var(--ink-muted)] transition-colors group-hover:text-[var(--ink-primary)]"
                                  />
                                </button>
                              );
                            }

                            return (
                              <div
                                key={msgKey}
                                className="overflow-hidden rounded-[12px] bg-white [.dark_&]:bg-[var(--bg-elevated)]"
                                style={{
                                  border: isLatest
                                    ? "0.5px solid var(--edge-strong)"
                                    : "0.5px solid var(--edge-hairline)",
                                  boxShadow: isLatest ? "var(--shadow-xs)" : undefined,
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
                                  className={cn(
                                    "flex w-full items-center justify-between gap-3 border-0 bg-transparent px-4 py-3 text-left outline-none",
                                    !isLatest
                                      ? "cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                                      : "cursor-default",
                                  )}
                                  style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
                                >
                                  <div className="flex min-w-0 items-center gap-2.5">
                                    <SenderMonogram
                                      name={parsedFrom.name}
                                      size={28}
                                      isSent={Boolean(msg.isSent)}
                                    />
                                    <div className="min-w-0">
                                      <div className="flex flex-wrap items-center gap-1.5">
                                        <span className="text-[13px] font-semibold text-[var(--ink-primary)]">
                                          {displayName}
                                        </span>
                                        {msg.isSent ? (
                                          <span
                                            className="inline-flex items-center rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-none"
                                            style={{
                                              background: "var(--ink-primary)",
                                              color: "var(--bg-canvas)",
                                            }}
                                          >
                                            我
                                          </span>
                                        ) : null}
                                        {!msg.isSent &&
                                        parsedFrom.email &&
                                        parsedFrom.email !== parsedFrom.name ? (
                                          <span className="font-mono-code truncate text-[11px] text-[var(--ink-muted)]">
                                            &lt;{parsedFrom.email}&gt;
                                          </span>
                                        ) : null}
                                      </div>
                                      {msg.to ? (
                                        <div className="truncate text-[11px] text-[var(--ink-muted)]">
                                          致 {msg.to}
                                        </div>
                                      ) : null}
                                    </div>
                                  </div>

                                  <div className="flex shrink-0 items-center gap-1.5">
                                    <span className="tp-tabular text-[11px] text-[var(--ink-muted)]">
                                      {formatThreadMessageTime(msg)}
                                    </span>
                                    {!isLatest ? (
                                      <ChevronUp size={13} className="text-[var(--ink-muted)]" />
                                    ) : null}
                                  </div>
                                </button>

                                <div className="px-4 py-3.5 text-[14px] leading-[1.72] text-[var(--ink-primary)]">
                                  {msg.body?.trim() ? (
                                    <Markdown text={msg.body} />
                                  ) : (
                                    <p className="text-[var(--ink-muted)]">暂无正文内容。</p>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ) : (
                      <div className="text-[14px] leading-[1.72] text-[var(--ink-primary)]">
                        {fullBody ? (
                          <Markdown text={fullBody} />
                        ) : (
                          <p className="text-[var(--ink-muted)]">暂无更多正文内容。</p>
                        )}
                      </div>
                    )}
                  </div>
                );
              })()
            ) : (
              /* Full body content for non-email items */
              <div className="mt-6 text-[14px] leading-[1.7] text-[var(--ink-primary)]">
                {fullBody ? (
                  <Markdown text={fullBody} />
                ) : (
                  <p className="text-[var(--ink-muted)]">暂无更多正文内容。</p>
                )}
              </div>
            )}

            {/* Inline Invite Action Bar */}
            {isInvite ? (
              <div
                className="mt-8 flex flex-wrap items-center gap-2.5 pt-5"
                style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
              >
                {item.status === "pending" ? (
                  <>
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={isBusy}
                      onClick={() => void handleRespondInvite(item, "accept")}
                    >
                      <Check size={13.5} />
                      <span>接受</span>
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={isBusy}
                      onClick={() => void handleRespondInvite(item, "ignore")}
                    >
                      <X size={13.5} />
                      <span>拒绝</span>
                    </Button>
                  </>
                ) : isProjectInvite ? (
                  <Button variant="secondary" size="sm" onClick={() => handleGoToTeam(item)}>
                    <span>前往项目</span>
                    <ArrowUpRight size={13} />
                  </Button>
                ) : !isFriendReq ? (
                  <Button variant="secondary" size="sm" onClick={() => handleGoToGroup(item)}>
                    <span>进入群聊</span>
                    <ArrowUpRight size={13} />
                  </Button>
                ) : null}
              </div>
            ) : null}

            {/* Inline Inbox-stored Approval Action Bar */}
            {category === "approval" && item.status === "pending" ? (
              <div
                className="mt-8 flex flex-wrap items-center gap-2.5 pt-5"
                style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
              >
                <Button
                  variant="primary"
                  size="sm"
                  disabled={isBusy}
                  onClick={() => void handleRespondInvite(item, "accept")}
                >
                  <Check size={13.5} />
                  <span>批准</span>
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={isBusy}
                  onClick={() => void handleRespondInvite(item, "ignore")}
                >
                  <X size={13.5} />
                  <span>拒绝</span>
                </Button>
              </div>
            ) : null}

            {/* Clean Real Email Reply Composer */}
            {isEmail ? (
              <div
                className="mt-8 pt-6"
                style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
              >
                <div className="mb-3 flex items-center justify-between gap-2">
                  <span className="text-[12.5px] font-medium text-[var(--ink-primary)]">
                    回复邮件
                  </span>
                  {emailMeta?.draftReply ? (
                    <span className="text-[11.5px] text-[var(--ink-muted)]">
                      已预填草稿，可直接编辑发送
                    </span>
                  ) : null}
                </div>

                {emailFeedback ? (
                  <div
                    className="mb-3 flex items-center gap-2 rounded-lg px-3 py-2 text-[12.5px]"
                    style={{
                      background: emailFeedback.ok
                        ? "var(--bg-subtle)"
                        : "color-mix(in srgb, var(--status-danger) 8%, transparent)",
                      color: emailFeedback.ok ? "var(--ink-primary)" : "var(--status-danger)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    {emailFeedback.ok ? <Check size={13.5} /> : <X size={13.5} />}
                    <span>{emailFeedback.message}</span>
                  </div>
                ) : null}

                <div
                  className="overflow-hidden rounded-[14px] bg-white [.dark_&]:bg-[var(--bg-elevated)]"
                  style={{
                    border: "0.5px solid var(--edge-strong)",
                    boxShadow: "var(--shadow-float)",
                  }}
                >
                  <div
                    className="grid grid-cols-1 sm:grid-cols-2"
                    style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
                  >
                    <label className="flex items-center gap-2 px-3.5 py-2.5">
                      <span className="shrink-0 text-[11.5px] font-medium text-[var(--ink-muted)]">
                        收件人
                      </span>
                      <input
                        type="text"
                        value={draftTo}
                        onChange={(e) =>
                          setReplyRecipients((prev) => ({ ...prev, [item.id]: e.target.value }))
                        }
                        placeholder="recipient@example.com"
                        className="min-w-0 flex-1 border-0 bg-transparent text-[12.5px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
                      />
                    </label>
                    <label
                      className="flex items-center gap-2 px-3.5 py-2.5"
                      style={{ borderLeft: "0.5px solid var(--edge-hairline)" }}
                    >
                      <span className="shrink-0 text-[11.5px] font-medium text-[var(--ink-muted)]">
                        主题
                      </span>
                      <input
                        type="text"
                        value={draftSubject}
                        onChange={(e) =>
                          setReplySubjects((prev) => ({ ...prev, [item.id]: e.target.value }))
                        }
                        placeholder="邮件主题"
                        className="min-w-0 flex-1 border-0 bg-transparent text-[12.5px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
                      />
                    </label>
                  </div>

                  <textarea
                    rows={5}
                    value={draftBody}
                    onChange={(e) =>
                      setReplyBodies((prev) => ({ ...prev, [item.id]: e.target.value }))
                    }
                    placeholder="输入回复正文…"
                    className="block w-full resize-y border-0 bg-transparent px-4 py-3.5 text-[13.5px] leading-[1.68] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
                  />

                  <div
                    className="flex items-center justify-between gap-2 px-4 py-3"
                    style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                  >
                    <span className="text-[11.5px] text-[var(--ink-muted)]">
                      {isEmailReplied ? "已通过已连接邮箱发送回复" : "将通过已连接的邮箱直接发送"}
                    </span>
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={isSendingReply || !draftBody.trim()}
                      onClick={() => void handleSendDirectEmailReply(item)}
                    >
                      <Send size={12.5} />
                      <span>{isSendingReply ? "发送中…" : isEmailReplied ? "再次发送" : "发送邮件"}</span>
                    </Button>
                  </div>
                </div>
              </div>
            ) : null}

            {/* Quiet preference controls for push & email items */}
            {!isInvite && category !== "approval" ? (
              <div
                className="mt-8 flex items-center justify-between gap-2 pt-4"
                style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
              >
                <span className="text-[11.5px] text-[var(--ink-muted)]">推送偏好</span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={feedbackBusyId === item.id}
                    onClick={() => void handleSubmitFeedback(item, "always")}
                    className={cn(
                      "tp-press inline-flex cursor-pointer items-center gap-1 rounded-md border-0 px-2 py-1 text-[11.5px] transition-colors",
                      currentFeedback === "always"
                        ? "bg-[var(--bg-subtle)] text-[var(--ink-primary)]"
                        : "bg-transparent text-[var(--ink-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]",
                    )}
                  >
                    <Bell size={11.5} />
                    <span>{currentFeedback === "always" ? "已设为必推" : "以后必推"}</span>
                  </button>
                  <button
                    type="button"
                    disabled={feedbackBusyId === item.id}
                    onClick={() => void handleSubmitFeedback(item, "less")}
                    className="tp-press inline-flex cursor-pointer items-center gap-1 rounded-md border-0 bg-transparent px-2 py-1 text-[11.5px] text-[var(--ink-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                  >
                    <BellOff size={11.5} />
                    <span>不再推送</span>
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    );
  };

  /* ------------------------------------------------------------------------ */
  /* Main 2-Pane Layout                                                       */
  /* ------------------------------------------------------------------------ */

  return (
    <div className="flex h-full w-full overflow-hidden bg-white [.dark_&]:bg-[var(--bg-canvas)]">
      {/* Left Pane: Sectioned Message List */}
      <aside
        className="flex h-full w-[340px] shrink-0 flex-col overflow-hidden bg-white [.dark_&]:bg-[var(--bg-canvas)]"
        style={{ borderRight: "0.5px solid var(--edge-hairline)" }}
      >
        {/* Clean Header */}
        <div className="flex shrink-0 items-center justify-between gap-2 px-4 pt-4 pb-2.5">
          <div className="flex items-baseline gap-2">
            <h1 className="text-[16px] font-semibold tracking-[-0.01em] text-[var(--ink-primary)]">
              {t("inbox.title", "收件箱")}
            </h1>
            {unreadTotalCount > 0 ? (
              <span className="tp-tabular text-[12px] text-[var(--ink-muted)]">
                {unreadTotalCount} 未读
              </span>
            ) : null}
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={scanning}
              title={isZh ? "立即巡检新消息" : t("inbox.run_scan", "Scan Now")}
              aria-label="立即巡检"
              onClick={() => void handleRunHeartbeatScan()}
              className="tp-press inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-[var(--ink-tertiary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-40"
            >
              <RefreshCw size={13} strokeWidth={1.75} className={scanning ? "animate-spin" : ""} />
            </button>
            <button
              type="button"
              disabled={clearableReadCount === 0 || clearingRead}
              title="清空所有已读且非待处理的消息"
              onClick={() => void handleClearReadInbox()}
              className="tp-press inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border-0 bg-transparent px-2 text-[11.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:cursor-default disabled:opacity-40"
            >
              <span>{clearingRead ? "清空中…" : isZh ? "清空已读" : "Clear Read"}</span>
            </button>
          </div>
        </div>

        {/* Monochrome Filter Tabs */}
        <div
          className="flex shrink-0 items-center gap-1 overflow-x-auto px-3 pb-2.5"
          style={{
            borderBottom: "0.5px solid var(--edge-hairline)",
            scrollbarWidth: "none",
          }}
        >
          {FILTER_TABS.map((tab) => {
            const active = activeFilter === tab.id;
            const count = categoryCounts[tab.id];
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveFilter(tab.id)}
                className={cn(
                  "tp-press inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full px-2.5 py-1 text-[11.5px] transition-colors outline-none",
                  active
                    ? "bg-[#111111] font-medium text-white [.dark_&]:bg-[var(--ink-primary)] [.dark_&]:text-[var(--bg-canvas)]"
                    : "bg-transparent font-normal text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]",
                )}
                style={{
                  border: active
                    ? "0.5px solid transparent"
                    : "0.5px solid var(--edge-hairline)",
                }}
              >
                <span>{tab.label}</span>
                {count > 0 ? (
                  <span className="tp-tabular text-[10.5px] opacity-75">{count}</span>
                ) : null}
              </button>
            );
          })}
        </div>

        {/* Inline Notice / Error Banner */}
        {noticeBanner ? (
          <div
            className="flex shrink-0 items-center justify-between gap-2 px-4 py-2 text-[11.5px]"
            style={{
              borderBottom: "0.5px solid var(--edge-hairline)",
              background:
                noticeBanner.kind === "error"
                  ? "color-mix(in srgb, var(--status-danger) 7%, transparent)"
                  : "var(--bg-subtle)",
              color:
                noticeBanner.kind === "error"
                  ? "var(--status-danger)"
                  : "var(--ink-secondary)",
            }}
          >
            <span className="truncate">{noticeBanner.text}</span>
            <button
              type="button"
              onClick={() => setNoticeBanner(null)}
              className="shrink-0 cursor-pointer border-0 bg-transparent text-inherit opacity-70 hover:opacity-100"
            >
              <X size={12.5} />
            </button>
          </div>
        ) : null}

        {/* Sectioned Scroll List */}
        <div className="flex-1 overflow-y-auto">
          {sectionedEntries.length === 0 ? (
            <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
              <p className="text-[13px] font-medium text-[var(--ink-secondary)]">
                {activeFilter === "all"
                  ? "暂无消息"
                  : `暂无「${FILTER_TABS.find((f) => f.id === activeFilter)?.label ?? ""}」消息`}
              </p>
              <p className="mt-1 text-[11.5px] text-[var(--ink-muted)]">
                新的审批、邀请、邮件和推送会出现在这里
              </p>
            </div>
          ) : (
            sectionedEntries.map((section) => (
              <div key={section.key}>
                {/* Section Header */}
                <div
                  className="sticky top-0 z-10 flex items-center justify-between bg-white/95 px-4 py-1.5 backdrop-blur-xs [.dark_&]:bg-[var(--bg-canvas)]/95"
                  style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
                >
                  <span className="text-[11px] font-medium tracking-wide text-[var(--ink-muted)]">
                    {section.label}
                  </span>
                  <span className="tp-tabular text-[10.5px] text-[var(--ink-muted)]">
                    {section.items.length}
                  </span>
                </div>

                {/* Section Rows */}
                <div className="flex flex-col gap-0.5 px-2 py-1.5">
                  {section.items.map((entry) => {
                    const selected = entry.id === selectedEntryId;
                    const title = getEntryTitle(entry);
                    const preview = getEntryPreview(entry);
                    const isRemote =
                      entry.entryType === "needs_you" && Boolean(entry.needsYou.remoteSessionId);
                    const isGroupInvite =
                      entry.entryType === "inbox" &&
                      entry.category === "invite" &&
                      entry.item.kind !== "friend_request";
                    const isEmailRow = entry.entryType === "inbox" && entry.category === "email";
                    const rowEmailMeta = isEmailRow ? getEmailMetadata(entry.item) : null;
                    const rowEmailBodyPreview = isEmailRow
                      ? stripPreviewMarkdown(getFullItemBody(entry.item))
                      : "";
                    const isInviteRow = entry.entryType === "inbox" && entry.category === "invite";
                    const avatarUrl =
                      entry.entryType === "inbox" ? entry.item.fromAvatarUrl : undefined;
                    const senderNameForMonogram = isEmailRow
                      ? rowEmailMeta!.sender
                      : isInviteRow && entry.item.fromName
                        ? entry.item.fromName
                        : null;

                    return (
                      <button
                        key={entry.id}
                        type="button"
                        onClick={() => handleSelectEntry(entry)}
                        className={cn(
                          "relative flex w-full cursor-pointer items-start gap-2.5 rounded-[10px] px-2.5 py-2.5 text-left outline-none transition-all duration-150",
                          selected
                            ? "bg-white [.dark_&]:bg-[var(--bg-raised)]"
                            : "bg-transparent hover:bg-[var(--bg-hover)]",
                        )}
                        style={{
                          border: selected
                            ? "0.5px solid var(--edge-strong)"
                            : "0.5px solid transparent",
                          boxShadow: selected ? "var(--shadow-xs)" : undefined,
                        }}
                      >
                        {/* Clean 30px circular sender monogram avatar or system icon */}
                        <span className="mt-0.5 shrink-0">
                          {senderNameForMonogram ? (
                            avatarUrl ? (
                              <PersonAvatar
                                name={senderNameForMonogram}
                                avatarUrl={avatarUrl}
                                size={30}
                              />
                            ) : (
                              <SenderMonogram name={senderNameForMonogram} size={30} />
                            )
                          ) : (
                            <span
                              className="inline-flex h-[30px] w-[30px] items-center justify-center rounded-full"
                              style={{
                                background: selected ? "var(--bg-subtle)" : "var(--bg-panel)",
                                border: "0.5px solid var(--edge-hairline)",
                                color: "var(--ink-secondary)",
                              }}
                            >
                              <CategoryGlyph
                                category={entry.category}
                                size={13.5}
                                isRemote={isRemote}
                                isGroupInvite={isGroupInvite}
                              />
                            </span>
                          )}
                        </span>

                        {/* Crisp Apple Mail / Superhuman scannable hierarchy */}
                        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span className="flex items-center justify-between gap-2">
                            <span
                              className={cn(
                                "truncate text-[13px] leading-[1.35]",
                                entry.unread
                                  ? "font-semibold text-[var(--ink-primary)]"
                                  : "font-medium text-[var(--ink-primary)]",
                              )}
                            >
                              {isEmailRow ? rowEmailMeta!.sender : title}
                            </span>
                            <span className="flex shrink-0 items-center gap-1.5">
                              <span className="tp-tabular text-[11px] text-[var(--ink-muted)]">
                                {formatCompactTime(entry.createdAt)}
                              </span>
                              {entry.unread ? (
                                <span
                                  aria-label="未读"
                                  className="h-[6.5px] w-[6.5px] shrink-0 rounded-full bg-[var(--ink-primary)]"
                                />
                              ) : null}
                            </span>
                          </span>

                          {isEmailRow ? (
                            <>
                              <span
                                className={cn(
                                  "truncate text-[12px] leading-[1.35]",
                                  entry.unread
                                    ? "font-medium text-[var(--ink-primary)]"
                                    : "font-normal text-[var(--ink-secondary)]",
                                )}
                              >
                                {rowEmailMeta!.subject}
                              </span>
                              {rowEmailBodyPreview ? (
                                <span className="truncate text-[11.5px] leading-[1.4] text-[var(--ink-tertiary)]">
                                  {rowEmailBodyPreview}
                                </span>
                              ) : null}
                            </>
                          ) : (
                            <span className="truncate text-[12px] leading-[1.45] text-[var(--ink-tertiary)]">
                              {preview}
                            </span>
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))
          )}

          {/* Muted items footer drawer */}
          {mutedInboxItems.length > 0 ? (
            <div className="px-3 py-2.5">
              <button
                type="button"
                onClick={() => setShowMutedDrawer((v) => !v)}
                className="tp-press flex w-full cursor-pointer items-center justify-between rounded-md border-0 bg-transparent px-2 py-1.5 text-[11.5px] text-[var(--ink-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-secondary)]"
              >
                <span className="inline-flex items-center gap-1.5">
                  <BellOff size={12} />
                  <span>已静音（{mutedInboxItems.length}）</span>
                </span>
                {showMutedDrawer ? <ChevronUp size={12.5} /> : <ChevronDown size={12.5} />}
              </button>
              {showMutedDrawer ? (
                <div className="mt-1 flex flex-col gap-1">
                  {mutedInboxItems.map((item) => (
                    <div
                      key={`muted:${item.id}`}
                      className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5"
                      style={{ border: "0.5px solid var(--edge-hairline)" }}
                    >
                      <span className="truncate text-[12px] text-[var(--ink-secondary)]">
                        {item.title || item.fromName || item.summary || "已静音消息"}
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleSubmitFeedback(item, "always")}
                        className="shrink-0 cursor-pointer border-0 bg-transparent text-[11px] font-medium text-[var(--ink-primary)] hover:underline"
                      >
                        恢复
                      </button>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </aside>

      {/* Right Pane: Pure White Reading & Action Canvas */}
      <main className="min-w-0 flex-1 overflow-hidden bg-white [.dark_&]:bg-[var(--bg-canvas)]">
        {renderDetailPane()}
      </main>
    </div>
  );
}
