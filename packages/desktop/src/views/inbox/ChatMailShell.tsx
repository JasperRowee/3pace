import { BrandLogo } from "../studio/BrandLogo.tsx";
import threePaceLogoUrl from "../../../assets/icon-1024.png";
import { BotAvatar, PersonAvatar } from "@3pace/ui";
import {
  ArrowUp,
  Bell,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Download,
  Filter,
  Loader2,
  Lock,
  Mail,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  desktopApi,
  type InboxEmailThreadMessage,
  type InboxItemClient,
} from "../../lib/api.ts";
import { Markdown } from "../../lib/markdown.tsx";
import { useAppState } from "../../state/AppStateContext.tsx";

const MAIL_API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

function mailApiUrl(p: string): string {
  return p.startsWith("http://") || p.startsWith("https://") ? p : `${MAIL_API_ORIGIN}${p}`;
}

/* -------------------------------------------------------------------------- */
/* Types                                                                      */
/* -------------------------------------------------------------------------- */

type ExtendedInboxItem = Omit<InboxItemClient, "kind" | "sourceChannel" | "status"> & {
  kind: string;
  status?: string;
  sourceChannel?: string;
  title?: string;
  body?: string;
  draftReply?: string;
  fromEmail?: string;
  emailSubject?: string;
  emailTo?: string;
  syncedSummary?: string;
  metadata?: Record<string, unknown>;
};

interface BoundImapAccount {
  id: string;
  provider: "gmail" | "icloud" | "qq" | "163" | "outlook" | "custom";
  label: string;
  email: string;
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
  createdAt: number;
  lastSyncAt?: number;
  lastError?: string;
}

interface ImapEmailMessage {
  id: string;
  accountId: string;
  accountEmail: string;
  uid: number;
  from: string;
  fromName: string;
  fromEmail: string;
  to: string;
  subject: string;
  date: string;
  timestampMs: number;
  plainBody: string;
  htmlBody: string;
  isSent: boolean;
}

interface CollabEntry {
  id: string;
  conversationKey: string;
  kind: "user_note" | "bot_reply" | "bot_draft";
  botId?: string;
  botName?: string;
  content: string;
  timestampMs: number;
  draft?: {
    fromAccount: string;
    to: string;
    subject: string;
    body: string;
    status: "draft" | "sent";
    sentAt?: number;
  };
}

interface SenderConversation {
  senderEmail: string;
  senderName: string;
  avatarUrl?: string;
  accountKey: string; // "gmail" or imap accountId
  accountLabel: string;
  items: ExtendedInboxItem[]; // newest first (3pace inbox items)
  imapMessages: ImapEmailMessage[];
  latestTimestampMs: number;
  latestSubject: string;
  latestBody: string;
  unreadCount: number;
  previewText: string;
}

type StreamEntry =
  | {
      kind: "email";
      id: string;
      inboxItemId?: string;
      isSent: boolean;
      fromEmail: string;
      fromName: string;
      accountLabel: string;
      subject: string;
      timestampMs: number;
      rawBody: string;
      rawHtml?: string;
    }
  | {
      kind: "collab";
      id: string;
      entry: CollabEntry;
      timestampMs: number;
    };

/* -------------------------------------------------------------------------- */
/* Constants & Presets                                                        */
/* -------------------------------------------------------------------------- */

const EMAIL_CHANNELS = new Set(["gmail", "email", "mail", "outlook", "imap"]);

const IMAP_PRESETS: Array<{
  provider: BoundImapAccount["provider"];
  name: string;
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
  hint: string;
}> = [
  {
    provider: "gmail",
    name: "Gmail",
    imapHost: "imap.gmail.com",
    imapPort: 993,
    smtpHost: "smtp.gmail.com",
    smtpPort: 465,
    hint: "使用 Google 账号「应用专用密码」(16位)，免 OAuth 审核",
  },
  {
    provider: "icloud",
    name: "iCloud",
    imapHost: "imap.mail.me.com",
    imapPort: 993,
    smtpHost: "smtp.mail.me.com",
    smtpPort: 587,
    hint: "使用 Apple ID 生成的「App 专用密码」",
  },
  {
    provider: "qq",
    name: "QQ 邮箱",
    imapHost: "imap.qq.com",
    imapPort: 993,
    smtpHost: "smtp.qq.com",
    smtpPort: 465,
    hint: "在 QQ 邮箱设置 → 账户中开启 IMAP 并获取 16 位授权码",
  },
  {
    provider: "163",
    name: "163 邮箱",
    imapHost: "imap.163.com",
    imapPort: 993,
    smtpHost: "smtp.163.com",
    smtpPort: 465,
    hint: "在 163 邮箱设置 → POP3/SMTP/IMAP 中获取授权密码",
  },
  {
    provider: "outlook",
    name: "Outlook",
    imapHost: "outlook.office365.com",
    imapPort: 993,
    smtpHost: "smtp.office365.com",
    smtpPort: 587,
    hint: "支持 Outlook / Office 365 个人与企业账号",
  },
  {
    provider: "custom",
    name: "自定义企业邮",
    imapHost: "",
    imapPort: 993,
    smtpHost: "",
    smtpPort: 465,
    hint: "支持任意标准 IMAP + SMTP 邮箱服务器",
  },
];

const AVATAR_TONES = [
  { bg: "#EFF6FF", fg: "#1D4ED8" },
  { bg: "#ECFDF5", fg: "#047857" },
  { bg: "#F5F3FF", fg: "#6D28D9" },
  { bg: "#FFF1F2", fg: "#BE123C" },
  { bg: "#FEF3C7", fg: "#B45309" },
  { bg: "#F4F4F5", fg: "#3F3F46" },
];

/* -------------------------------------------------------------------------- */
/* Pure Helpers                                                               */
/* -------------------------------------------------------------------------- */

function hashSeed(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

function parseSender(raw: string): { name: string; email: string } {
  const trimmed = (raw || "").trim();
  const angle = trimmed.match(/^"?([^"<]+?)"?\s*<([^>]+)>$/);
  if (angle) {
    const name = angle[1]!.trim();
    const email = angle[2]!.trim().toLowerCase();
    return { name: name || email, email };
  }
  if (trimmed.includes("@")) {
    return { name: trimmed.split("@")[0] || trimmed, email: trimmed.toLowerCase() };
  }
  return { name: trimmed || "未知发件人", email: trimmed.toLowerCase() };
}

function resolveBrandSlugFromEmail(email: string): string | null {
  const domain = (email.split("@")[1] || "").toLowerCase();
  if (!domain) return null;
  if (domain.includes("github")) return "github";
  if (domain.includes("stripe")) return "stripe";
  if (domain.includes("apple")) return "apple";
  if (domain.includes("linear")) return "linear";
  if (domain.includes("openai")) return "chatgpt";
  if (domain.includes("anthropic")) return "claude";
  if (domain.includes("notion")) return "notion";
  if (domain.includes("figma")) return "figma";
  if (domain.includes("vercel")) return "vercel";
  if (domain.includes("cloudflare")) return "cloudflare";
  if (domain.includes("slack")) return "slack";
  if (domain.includes("discord")) return "discord";
  if (domain.includes("supabase")) return "supabase";
  if (domain.includes("google") && !domain.includes("gmail")) return "google";
  return null;
}

function getInitials(text: string): string {
  const clean = text.replace(/["'<>]/g, "").trim();
  if (!clean) return "M";
  if (/[\u4e00-\u9fa5]/.test(clean)) return clean.slice(0, 1);
  const parts = clean.split(/[\s._-]+/).filter(Boolean);
  if (parts.length >= 2) return `${parts[0]![0]!}${parts[1]![0]!}`.toUpperCase();
  return clean.slice(0, 2).toUpperCase();
}

function isEmailItem(item: ExtendedInboxItem): boolean {
  const ch = String(item.sourceChannel ?? "").toLowerCase();
  return item.kind === "email" || EMAIL_CHANNELS.has(ch);
}

function extractEmailInfo(item: ExtendedInboxItem) {
  const meta = (item.metadata ?? {}) as Record<string, unknown>;
  const rawFrom =
    item.fromName ||
    item.fromEmail ||
    (typeof meta.from === "string" ? meta.from : "") ||
    (typeof meta.fromEmail === "string" ? meta.fromEmail : "") ||
    "未知发件人";
  const parsed = parseSender(rawFrom);
  const email = (
    item.fromEmail ||
    (typeof meta.fromEmail === "string" ? meta.fromEmail : "") ||
    parsed.email ||
    rawFrom
  ).trim();
  const subject =
    item.emailSubject ||
    (typeof meta.subject === "string" ? meta.subject : "") ||
    item.title ||
    "(无主题)";
  const rawBody = item.body || item.summary || item.syncedSummary || "";
  return {
    senderName: parsed.name,
    senderEmail: email,
    subject,
    rawBody,
  };
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Synthesize crisp authentic GitHub Actions HTML email UI when Composio stripped MIME text/html to 400-char plain text */
function synthesizeSenderHtmlIfStructured(
  fromEmail: string,
  subject: string,
  plainText: string,
): string | null {
  const lowerFrom = fromEmail.toLowerCase();
  if (lowerFrom.includes("github.com") && /workflow|run failed|run succeeded|release/i.test(`${subject} ${plainText}`)) {
    const repoMatch = plainText.match(/Repository:\s*([^\s]+)/i) || subject.match(/^\[([^\]]+)\]/);
    const wfMatch = plainText.match(/Workflow:\s*([^\n]+?)(?:\s+Duration:|$)/i);
    const durMatch = plainText.match(/Duration:\s*([^\n]+?)(?:\s+Finished:|$)/i);
    const finMatch = plainText.match(/Finished:\s*([0-9-]+\s+[0-9:]+\s*UTC)/i);
    const urlMatch = plainText.match(/https:\/\/github\.com\/[^\s)>\]]+/i);
    const isFailed = /failed|error/i.test(`${subject} ${plainText}`);
    const repo = repoMatch?.[1] || "JasperRowee/3pace";
    const workflow = wfMatch?.[1]?.trim() || "Release";
    const duration = durMatch?.[1]?.trim() || "20.0 seconds";
    const finished = finMatch?.[1]?.trim() || "";
    const runUrl = urlMatch?.[0] || `https://github.com/${repo}/actions`;
    const badgeBg = isFailed ? "#FEF2F2" : "#ECFDF5";
    const badgeFg = isFailed ? "#DC2626" : "#059669";
    const badgeBorder = isFailed ? "#FECACA" : "#A7F3D0";
    const badgeLabel = isFailed ? "✕ Run failed" : "✓ Run succeeded";
    const titleText = subject.replace(/^\[[^\]]+\]\s*/, "");

    return `<!doctype html>
<html>
<head><meta charset="utf-8" /></head>
<body style="margin:0;padding:10px;background:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;color:#1f2328;">
  <div style="border:1px solid #d0d7de;border-radius:10px;overflow:hidden;background:#ffffff;">
    <div style="display:flex;align-items:center;justify-content:space-between;padding:12px 16px;background:#f6f8fa;border-bottom:1px solid #d0d7de;">
      <div style="display:flex;align-items:center;gap:8px;min-width:0;">
        <svg height="18" width="18" viewBox="0 0 16 16" fill="#1f2328" style="flex-shrink:0;"><path d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z"></path></svg>
        <span style="font-size:13px;font-weight:600;color:#1f2328;">${escapeHtml(repo)}</span>
      </div>
      <span style="font-size:11px;font-weight:600;padding:2px 8px;border-radius:999px;background:${badgeBg};color:${badgeFg};border:1px solid ${badgeBorder};">${badgeLabel}</span>
    </div>
    <div style="padding:14px 16px;">
      <div style="font-size:14px;font-weight:600;color:#1f2328;margin-bottom:10px;">${escapeHtml(titleText)}</div>
      <table style="width:100%;border-collapse:collapse;font-size:12px;color:#57606a;margin-bottom:12px;">
        <tr>
          <td style="padding:4px 0;width:84px;color:#6e7781;">Workflow</td>
          <td style="padding:4px 0;color:#1f2328;font-weight:500;">${escapeHtml(workflow)}</td>
        </tr>
        <tr>
          <td style="padding:4px 0;color:#6e7781;">Duration</td>
          <td style="padding:4px 0;color:#1f2328;">${escapeHtml(duration)}</td>
        </tr>
        ${finished ? `<tr><td style="padding:4px 0;color:#6e7781;">Finished</td><td style="padding:4px 0;color:#1f2328;">${escapeHtml(finished)}</td></tr>` : ""}
      </table>
      <a href="${escapeHtml(runUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:6px 12px;font-size:12px;font-weight:600;color:#24292f;background:#f6f8fa;border:1px solid rgba(27,31,36,0.15);border-radius:6px;text-decoration:none;">View workflow results ↗</a>
    </div>
  </div>
</body>
</html>`;
  }
  return null;
}

/** Splits mixed plain-text + HTML part, validates real visible HTML content, and separates quoted reply chains */
function parseEmailBody(
  raw: string,
  explicitHtml?: string,
  fromEmail = "",
  subject = "",
): {
  mainText: string;
  quotedText: string;
  htmlDoc: string | null;
  isNativeHtml: boolean;
} {
  const text = (raw || "").trim();
  let plain = text;
  let htmlDoc: string | null = null;
  let isNativeHtml = false;

  const validateHtml = (candidate: string): string | null => {
    const trimmed = candidate.trim();
    if (!trimmed) return null;
    if (typeof DOMParser !== "undefined") {
      try {
        const doc = new DOMParser().parseFromString(trimmed, "text/html");
        doc.querySelectorAll("style,script").forEach((el) => el.remove());
        const visibleBodyText = (doc.body?.textContent ?? "").replace(/\s+/g, " ").trim();
        if (visibleBodyText.length >= 16) return trimmed;
      } catch {
        return null;
      }
    }
    return trimmed;
  };

  if (explicitHtml && explicitHtml.trim().length > 20) {
    const valid = validateHtml(explicitHtml);
    if (valid) {
      htmlDoc = valid;
      isNativeHtml = true;
    }
  }

  const htmlStart = text.search(/<!doctype\s+html|<html[\s>]/i);
  if (htmlStart >= 0) {
    plain = text.slice(0, htmlStart).trim();
    if (!htmlDoc) {
      const candidateHtml = text.slice(htmlStart).trim();
      if (/<\/body>/i.test(candidateHtml)) {
        const valid = validateHtml(candidateHtml);
        if (valid) {
          htmlDoc = valid;
          isNativeHtml = true;
        }
      }
    }
  }

  const cleanedPlain = plain
    .replace(/\n--\s*\nYou are receiving this because[\s\S]*$/i, "")
    .replace(/https?:\/\/[^\s)>\]]+/gi, (url) => {
      if (url.length <= 54) return url;
      try {
        const u = new URL(url);
        const label = url.includes("/actions/runs/")
          ? "查看构建详情"
          : `打开 ${u.hostname.replace(/^www\./, "")}`;
        return `[${label} ↗](${url})`;
      } catch {
        return url;
      }
    })
    .trim();

  let mainText = cleanedPlain;
  let quotedText = "";
  const quoteMatch = cleanedPlain.match(/(?:\n|\s)([^\n]{2,90}(?:写道[:：]|wrote[:：])[\s\S]*)$/i);
  if (quoteMatch && quoteMatch.index !== undefined && quoteMatch.index > 8) {
    mainText = cleanedPlain.slice(0, quoteMatch.index).trim();
    quotedText = quoteMatch[1]!.trim();
  }

  if (!htmlDoc && fromEmail) {
    const synthesized = synthesizeSenderHtmlIfStructured(fromEmail, subject, plain);
    if (synthesized) {
      htmlDoc = synthesized;
      isNativeHtml = false;
    }
  }

  return { mainText, quotedText, htmlDoc, isNativeHtml };
}

function getPreviewOriginalText(raw: string): string {
  const { mainText, htmlDoc } = parseEmailBody(raw);
  const source = mainText || (htmlDoc ? htmlDoc.replace(/<style[\s\S]*?<\/style>/gi, "").replace(/<[^>]+>/g, " ") : "");
  return source.replace(/\s+/g, " ").trim();
}

function formatTimeShort(ts?: number): string {
  if (!ts) return "";
  const d = new Date(ts);
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) {
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

/* -------------------------------------------------------------------------- */
/* Visual Subcomponents (100% Pure 3pace #FFFFFF / #18181B Monochrome)        */
/* -------------------------------------------------------------------------- */

function MailSenderAvatar({
  email,
  name,
  avatarUrl,
  size = 38,
}: {
  email: string;
  name: string;
  avatarUrl?: string;
  size?: number;
}) {
  const brandSlug = resolveBrandSlugFromEmail(email);
  if (brandSlug) {
    return (
      <span
        style={{
          width: size,
          height: size,
          borderRadius: 999,
          background: "#FFFFFF",
          border: "1px solid rgba(15, 23, 42, 0.08)",
          boxShadow: "0 1px 2px rgba(15, 23, 42, 0.04)",
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          flexShrink: 0,
        }}
      >
        <BrandLogo slug={brandSlug} name={name || email} size={size} iconSize={Math.round(size * 0.54)} bare />
      </span>
    );
  }
  if (avatarUrl) {
    return <PersonAvatar name={name || email} avatarUrl={avatarUrl} size={size} />;
  }
  const tone = AVATAR_TONES[hashSeed(email || name || "mail") % AVATAR_TONES.length]!;
  return (
    <span
      style={{
        width: size,
        height: size,
        borderRadius: 999,
        background: tone.bg,
        color: tone.fg,
        fontSize: Math.max(11, Math.round(size * 0.35)),
        fontWeight: 650,
        letterSpacing: "-0.02em",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
      }}
    >
      {getInitials(name || email)}
    </span>
  );
}

function ThreePaceSystemMark({ size = 44 }: { size?: number }) {
  return (
    <img
      src={threePaceLogoUrl}
      alt="3pace"
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.28),
        objectFit: "cover",
        boxShadow: "0 2px 8px rgba(15, 23, 42, 0.12)",
        flexShrink: 0,
        display: "block",
      }}
    />
  );
}

/** Auto-resizing sandboxed HTML bubble frame */
function HtmlEmailBubbleFrame({ html, id }: { html: string; id: string }) {
  const [height, setHeight] = useState(190);

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      const d = e.data as { __mailFrameId?: string; height?: number } | null;
      if (d?.__mailFrameId === id && typeof d.height === "number" && d.height > 40) {
        setHeight(Math.min(720, Math.max(110, Math.ceil(d.height) + 8)));
      }
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, [id]);

  const wrappedDoc = useMemo(() => {
    const resizer = `<style>html,body{margin:0!important;padding:0!important;background:#ffffff!important;overflow-x:hidden!important;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC",sans-serif!important;}img{max-width:100%!important;height:auto!important;}table{max-width:100%!important;}</style><script>(function(){function send(){var h=Math.max(document.body?document.body.scrollHeight:0,document.documentElement?document.documentElement.scrollHeight:0);parent.postMessage({__mailFrameId:${JSON.stringify(id)},height:h},"*");}window.addEventListener("load",send);setTimeout(send,80);setTimeout(send,360);if(typeof ResizeObserver!=="undefined"){new ResizeObserver(send).observe(document.documentElement);}})();</script>`;
    if (/<\/head>/i.test(html)) {
      return html.replace(/<\/head>/i, `${resizer}</head>`);
    }
    return `${resizer}${html}`;
  }, [html, id]);

  return (
    <iframe
      title={`mail-html-${id}`}
      sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
      srcDoc={wrappedDoc}
      style={{
        width: "100%",
        height,
        border: "none",
        display: "block",
        background: "#ffffff",
        borderRadius: 10,
      }}
    />
  );
}

/* -------------------------------------------------------------------------- */
/* Main Hosted Mailbox Component                                              */
/* -------------------------------------------------------------------------- */

export function ChatMailShell() {
  const { snapshot, refreshSnapshot } = useAppState();

  // "3pace-system" or senderEmail string
  const [selectedKey, setSelectedKey] = useState<string>("3pace-system");
  const [accountFilter, setAccountFilter] = useState<string>("all"); // "all" | "gmail" | imap accountId
  const [streamFilter, setStreamFilter] = useState<"all" | "mail_only">("all");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [scanning, setScanning] = useState(false);
  const [importingHistory, setImportingHistory] = useState(false);
  const [importNotice, setImportNotice] = useState<string | null>(null);
  const [lastSyncAt, setLastSyncAt] = useState<number>(() => Date.now());
  const [optimisticRead, setOptimisticRead] = useState<Record<string, boolean>>({});
  const [optimisticDeleted, setOptimisticDeleted] = useState<Record<string, boolean>>({});

  // Multi-account IMAP/SMTP state + Collab state from mail-hub backend
  const [boundAccounts, setBoundAccounts] = useState<BoundImapAccount[]>([]);
  const [imapMessages, setImapMessages] = useState<ImapEmailMessage[]>([]);
  const [collabEntries, setCollabEntries] = useState<CollabEntry[]>([]);

  // Bind Mailbox Modal state
  const [bindModalOpen, setBindModalOpen] = useState(false);
  const [bindPreset, setBindPreset] = useState<BoundImapAccount["provider"]>("gmail");
  const [bindEmail, setBindEmail] = useState("");
  const [bindPassword, setBindPassword] = useState("");
  const [bindImapHost, setBindImapHost] = useState("imap.gmail.com");
  const [bindImapPort, setBindImapPort] = useState("993");
  const [bindSmtpHost, setBindSmtpHost] = useState("smtp.gmail.com");
  const [bindSmtpPort, setBindSmtpPort] = useState("465");
  const [bindLoading, setBindLoading] = useState(false);
  const [bindError, setBindError] = useState<string | null>(null);

  // Fetched Gmail threads per inboxItemId
  const [threadsByItem, setThreadsByItem] = useState<
    Record<string, { loading: boolean; messages: InboxEmailThreadMessage[] }>
  >({});
  const fetchedItemIdsRef = useRef<Set<string>>(new Set());

  // Per-bubble UI state
  const [forcePlainByBubble, setForcePlainByBubble] = useState<Record<string, boolean>>({});
  const [expandedQuotes, setExpandedQuotes] = useState<Record<string, boolean>>({});

  // Editable draft bubble local overrides + sending state
  const [draftEdits, setDraftEdits] = useState<
    Record<string, { subject: string; body: string; fromAccount: string }>
  >({});
  const [sendingDraftId, setSendingDraftId] = useState<string | null>(null);

  // Composer state: DEFAULT = internal @Bot collab (Anti-Mis-Send!)
  const [composerMode, setComposerMode] = useState<"collab" | "direct_mail">("collab");
  const [composerText, setComposerText] = useState("");
  const [selectedBotId, setSelectedBotId] = useState<string>("");
  const [mentionOpen, setMentionOpen] = useState(false);
  const [customSubject, setCustomSubject] = useState("");
  const [selectedSendAccount, setSelectedSendAccount] = useState<string>("gmail");
  const [showSubjectRow, setShowSubjectRow] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendFeedback, setSendFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const streamEndRef = useRef<HTMLDivElement | null>(null);

  // Real 3pace bots for @mention
  const availableBots = useMemo(() => snapshot.bots ?? [], [snapshot.bots]);
  const defaultBot = useMemo(
    () =>
      availableBots.find((b) => b.name.toLowerCase() === "celine") ??
      availableBots.find((b) => b.name.toLowerCase() === "luna") ??
      availableBots[0] ??
      null,
    [availableBots],
  );
  const activeBot = useMemo(
    () => availableBots.find((b) => b.id === selectedBotId) ?? defaultBot,
    [availableBots, selectedBotId, defaultBot],
  );

  // Load mail-hub backend state (accounts, imap messages, collab entries)
  const loadHubState = useCallback(async () => {
    try {
      const [accRes, msgRes, colRes] = await Promise.all([
        fetch(mailApiUrl("/api/mail-hub/accounts")).then((r) => r.json()),
        fetch(mailApiUrl("/api/mail-hub/messages")).then((r) => r.json()),
        fetch(mailApiUrl("/api/mail-hub/collab")).then((r) => r.json()),
      ]);
      if (accRes?.ok) setBoundAccounts(accRes.accounts ?? []);
      if (msgRes?.ok) setImapMessages(msgRes.messages ?? []);
      if (colRes?.ok) setCollabEntries(colRes.entries ?? []);
    } catch {
      // ignore transient network errors
    }
  }, []);

  useEffect(() => {
    void loadHubState();
  }, [loadHubState]);

  // 30-second Hosted Mailbox auto-sync!
  useEffect(() => {
    const timer = setInterval(() => {
      void Promise.all([
        refreshSnapshot(),
        fetch(mailApiUrl("/api/mail-hub/sync"), { method: "POST" }).catch(() => null),
      ]).then(() => {
        setLastSyncAt(Date.now());
        void loadHubState();
      });
    }, 30_000);
    return () => clearInterval(timer);
  }, [refreshSnapshot, loadHubState]);

  // Non-email 3pace system notifications (pinned top "3pace" card)
  const systemNotifications = useMemo(() => {
    return ((snapshot.inbox ?? []) as ExtendedInboxItem[])
      .filter((item) => !isEmailItem(item) && !optimisticDeleted[item.id])
      .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
  }, [snapshot.inbox, optimisticDeleted]);

  const systemUnreadCount = useMemo(
    () => systemNotifications.filter((i) => !i.read && !optimisticRead[i.id]).length,
    [systemNotifications, optimisticRead],
  );

  // All hosted email conversations (merging 3pace Gmail + bound IMAP accounts) grouped by sender email
  const conversations = useMemo<SenderConversation[]>(() => {
    const map = new Map<string, SenderConversation>();

    // 1. 3pace Gmail inbox items
    const rawInbox = ((snapshot.inbox ?? []) as ExtendedInboxItem[]).filter(
      (item) => isEmailItem(item) && !optimisticDeleted[item.id],
    );
    for (const item of rawInbox) {
      const info = extractEmailInfo(item);
      const key = info.senderEmail.toLowerCase();
      const isUnread = !item.read && !optimisticRead[item.id];
      const existing = map.get(key);
      if (existing) {
        existing.items.push(item);
        if (isUnread) existing.unreadCount += 1;
      } else {
        map.set(key, {
          senderEmail: info.senderEmail,
          senderName: info.senderName,
          avatarUrl: item.fromAvatarUrl ?? undefined,
          accountKey: "gmail",
          accountLabel: "Gmail",
          items: [item],
          imapMessages: [],
          latestTimestampMs: item.createdAt ?? 0,
          latestSubject: info.subject,
          latestBody: info.rawBody,
          unreadCount: isUnread ? 1 : 0,
          previewText: "",
        });
      }
    }

    // 2. Direct IMAP synced messages
    for (const msg of imapMessages) {
      const peerEmail = msg.isSent ? parseSender(msg.to).email : msg.fromEmail;
      const peerName = msg.isSent ? parseSender(msg.to).name : msg.fromName;
      const key = (peerEmail || msg.fromEmail || "unknown").toLowerCase();
      const existing = map.get(key);
      if (existing) {
        existing.imapMessages.push(msg);
      } else {
        map.set(key, {
          senderEmail: peerEmail || msg.fromEmail,
          senderName: peerName || msg.fromName,
          accountKey: msg.accountId,
          accountLabel: msg.accountEmail,
          items: [],
          imapMessages: [msg],
          latestTimestampMs: msg.timestampMs,
          latestSubject: msg.subject,
          latestBody: msg.plainBody || msg.htmlBody,
          unreadCount: 0,
          previewText: "",
        });
      }
    }

    const list = Array.from(map.values()).map((conv) => {
      conv.items.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
      conv.imapMessages.sort((a, b) => b.timestampMs - a.timestampMs);
      const latestInbox = conv.items[0];
      const latestImap = conv.imapMessages[0];
      const inboxTs = latestInbox?.createdAt ?? 0;
      const imapTs = latestImap?.timestampMs ?? 0;
      if (imapTs >= inboxTs && latestImap) {
        conv.latestTimestampMs = imapTs;
        conv.latestSubject = latestImap.subject;
        conv.latestBody = latestImap.plainBody || latestImap.htmlBody;
        conv.previewText = getPreviewOriginalText(latestImap.plainBody || latestImap.htmlBody) || latestImap.subject;
      } else if (latestInbox) {
        const info = extractEmailInfo(latestInbox);
        conv.latestTimestampMs = inboxTs;
        conv.latestSubject = info.subject;
        conv.latestBody = info.rawBody;
        conv.previewText = getPreviewOriginalText(info.rawBody) || info.subject;
      }
      return conv;
    });

    list.sort((a, b) => b.latestTimestampMs - a.latestTimestampMs);
    return list;
  }, [snapshot.inbox, imapMessages, optimisticRead, optimisticDeleted]);

  const filteredConversations = useMemo(() => {
    const q = search.trim().toLowerCase();
    return conversations.filter((c) => {
      if (accountFilter !== "all" && c.accountKey !== accountFilter) return false;
      if (!q) return true;
      return (
        c.senderEmail.toLowerCase().includes(q) ||
        c.senderName.toLowerCase().includes(q) ||
        c.previewText.toLowerCase().includes(q)
      );
    });
  }, [conversations, accountFilter, search]);

  const activeConversation = useMemo(
    () =>
      selectedKey === "3pace-system"
        ? null
        : conversations.find((c) => c.senderEmail.toLowerCase() === selectedKey) ?? null,
    [selectedKey, conversations],
  );

  // Fetch full Gmail threads for the latest 3 items
  const loadThreadsForConv = useCallback(async (conv: SenderConversation, force = false) => {
    const targets = conv.items.slice(0, 3);
    for (const item of targets) {
      if (!force && fetchedItemIdsRef.current.has(item.id)) continue;
      fetchedItemIdsRef.current.add(item.id);
      setThreadsByItem((p) => ({
        ...p,
        [item.id]: { loading: true, messages: p[item.id]?.messages ?? [] },
      }));
      const res = await desktopApi.fetchInboxEmailThread(item.id);
      setThreadsByItem((p) => ({
        ...p,
        [item.id]: { loading: false, messages: res.messages ?? [] },
      }));
    }
  }, []);

  const activeConvRef = useRef<SenderConversation | null>(null);
  activeConvRef.current = activeConversation;

  useEffect(() => {
    setSendFeedback(null);
    setComposerMode("collab"); // Always default back to safe internal @Bot mode when switching conversations!
    const conv = activeConvRef.current;
    if (!conv || selectedKey === "3pace-system") return;
    setSelectedSendAccount(conv.accountKey);
    setCustomSubject(
      conv.latestSubject.toLowerCase().startsWith("re:")
        ? conv.latestSubject
        : `Re: ${conv.latestSubject}`,
    );
    void loadThreadsForConv(conv);

    const unreadIds = conv.items
      .filter((i) => !i.read && !optimisticRead[i.id])
      .map((i) => i.id);
    if (unreadIds.length > 0) {
      setOptimisticRead((p) => {
        const next = { ...p };
        unreadIds.forEach((id) => {
          next[id] = true;
        });
        return next;
      });
      void desktopApi.markInboxRead({ ids: unreadIds }).then((ok) => {
        if (ok) void refreshSnapshot();
      });
    }
  }, [selectedKey, loadThreadsForConv]);

  // Build unified chronological stream (Emails + Internal @Bot Collab / AI Drafts)
  const unifiedStream = useMemo<StreamEntry[]>(() => {
    if (!activeConversation) return [];
    const seen = new Set<string>();
    const list: StreamEntry[] = [];

    // 1. 3pace Gmail items
    const orderedItems = [...activeConversation.items].reverse();
    for (const item of orderedItems) {
      const info = extractEmailInfo(item);
      const threadMsgs = threadsByItem[item.id]?.messages ?? [];
      if (threadMsgs.length > 0) {
        for (const msg of threadMsgs) {
          const dedupeKey = msg.id || `${item.id}_${msg.timestampMs}_${(msg.body || "").slice(0, 40)}`;
          if (seen.has(dedupeKey)) continue;
          seen.add(dedupeKey);
          const parsedFrom = parseSender(msg.from || info.senderEmail);
          const msgBody = msg.body || "";
          const bestBody =
            /<html|<!doctype/i.test(msgBody)
              ? msgBody
              : /<html|<!doctype/i.test(info.rawBody)
                ? info.rawBody
                : msgBody || info.rawBody;
          list.push({
            kind: "email",
            id: dedupeKey,
            inboxItemId: item.id,
            isSent: Boolean(msg.isSent),
            fromEmail: parsedFrom.email || info.senderEmail,
            fromName: parsedFrom.name || info.senderName,
            accountLabel: "Gmail",
            subject: msg.subject || info.subject,
            timestampMs: msg.timestampMs ?? (msg.date ? Date.parse(msg.date) : item.createdAt ?? Date.now()),
            rawBody: bestBody,
          });
        }
      } else {
        const key = `item_${item.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        list.push({
          kind: "email",
          id: key,
          inboxItemId: item.id,
          isSent: false,
          fromEmail: info.senderEmail,
          fromName: info.senderName,
          accountLabel: "Gmail",
          subject: info.subject,
          timestampMs: item.createdAt ?? Date.now(),
          rawBody: info.rawBody,
        });
      }
    }

    // 2. Direct IMAP messages (with full untruncated htmlBody!)
    for (const msg of activeConversation.imapMessages) {
      if (seen.has(msg.id)) continue;
      seen.add(msg.id);
      list.push({
        kind: "email",
        id: msg.id,
        isSent: msg.isSent,
        fromEmail: msg.fromEmail,
        fromName: msg.fromName,
        accountLabel: msg.accountEmail,
        subject: msg.subject,
        timestampMs: msg.timestampMs,
        rawBody: msg.plainBody,
        rawHtml: msg.htmlBody,
      });
    }

    // 3. Internal @Bot collaboration & AI Draft bubbles (unless filtered to mail_only!)
    const convKey = activeConversation.senderEmail.toLowerCase();
    for (const entry of collabEntries) {
      if (entry.conversationKey !== convKey) continue;
      // If a draft was sent, it renders as a real sent email bubble EVEN in mail_only mode!
      if (entry.kind === "bot_draft" && entry.draft?.status === "sent") {
        list.push({
          kind: "email",
          id: `sent_draft_${entry.id}`,
          isSent: true,
          fromEmail: entry.draft.fromAccount,
          fromName: "我",
          accountLabel: entry.draft.fromAccount,
          subject: entry.draft.subject,
          timestampMs: entry.draft.sentAt ?? entry.timestampMs,
          rawBody: entry.draft.body,
        });
        continue;
      }
      if (streamFilter === "mail_only") continue;
      list.push({
        kind: "collab",
        id: entry.id,
        entry,
        timestampMs: entry.timestampMs,
      });
    }

    list.sort((a, b) => a.timestampMs - b.timestampMs);
    return list;
  }, [activeConversation, threadsByItem, collabEntries, streamFilter]);

  const systemCollabEntries = useMemo(
    () =>
      collabEntries
        .filter((e) => e.conversationKey === "3pace-system")
        .sort((a, b) => a.timestampMs - b.timestampMs),
    [collabEntries],
  );

  useEffect(() => {
    streamEndRef.current?.scrollIntoView({ behavior: "auto" });
  }, [selectedKey, unifiedStream.length, systemCollabEntries.length]);

  /* ------------------------------------------------------------------------ */
  /* Actions                                                                  */
  /* ------------------------------------------------------------------------ */

  const handleManualSync = async () => {
    if (scanning) return;
    setScanning(true);
    try {
      await Promise.all([
        desktopApi.runAssistantHeartbeatNow().catch(() => null),
        fetch(mailApiUrl("/api/mail-hub/sync"), { method: "POST" }).catch(() => null),
      ]);
      await Promise.all([refreshSnapshot(), loadHubState()]);
      setLastSyncAt(Date.now());
    } finally {
      setScanning(false);
    }
  };

  const handleBindAccount = async () => {
    if (bindLoading) return;
    setBindError(null);
    setBindLoading(true);
    try {
      const res = await fetch(mailApiUrl("/api/mail-hub/accounts"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: bindPreset,
          email: bindEmail.trim(),
          password: bindPassword.trim(),
          imapHost: bindImapHost.trim(),
          imapPort: Number(bindImapPort) || 993,
          smtpHost: bindSmtpHost.trim(),
          smtpPort: Number(bindSmtpPort) || 465,
          label: bindEmail.trim(),
        }),
      }).then((r) => r.json());
      if (!res.ok) {
        setBindError(res.error || "连接失败，请检查授权码与服务器地址");
        return;
      }
      setBindEmail("");
      setBindPassword("");
      setBindModalOpen(false);
      await loadHubState();
    } catch (err) {
      setBindError(err instanceof Error ? err.message : "网络错误");
    } finally {
      setBindLoading(false);
    }
  };

  const handleRemoveAccount = async (id: string) => {
    await fetch(mailApiUrl(`/api/mail-hub/accounts/${encodeURIComponent(id)}`), { method: "DELETE" });
    if (accountFilter === id) setAccountFilter("all");
    await loadHubState();
  };

  const sendEmailPayload = async (params: {
    accountKey: string;
    to: string;
    subject: string;
    body: string;
    inboxItemId?: string;
  }): Promise<{ ok: boolean; error?: string }> => {
    // 1. Check if IMAP/SMTP bound account
    const smtpRes = await fetch(mailApiUrl("/api/mail-hub/send"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        accountId: params.accountKey,
        to: params.to,
        subject: params.subject,
        body: params.body,
      }),
    }).then((r) => r.json());

    if (smtpRes.ok && !smtpRes.delegateTo3pace) {
      await loadHubState();
      return { ok: true };
    }

    // 2. Delegate to 3pace Gmail API if we have an inboxItemId
    if (params.inboxItemId) {
      const res = await desktopApi.sendInboxDirectEmailReply(params.inboxItemId, {
        to: params.to,
        subject: params.subject,
        body: params.body,
      });
      if (res.ok) {
        await refreshSnapshot();
        return { ok: true };
      }
      return { ok: false, error: res.error || "发送失败" };
    }
    return { ok: false, error: "未找到可用发件通道" };
  };

  const handleSendComposer = async (forceDraft = false) => {
    const text = composerText.trim();
    if (sending || (!text && !forceDraft)) return;
    setSending(true);
    setSendFeedback(null);

    try {
      // A. Internal @Bot Collaboration (safe, never emails external sender!)
      if (selectedKey === "3pace-system" || composerMode === "collab" || forceDraft) {
        // Parse explicit @BotName if user typed one
        const mentionMatch = text.match(/@([\w\u4e00-\u9fa5-]+)/);
        const mentionedBot = mentionMatch
          ? availableBots.find((b) => b.name.toLowerCase() === mentionMatch[1]!.toLowerCase())
          : null;
        const targetBot = mentionedBot ?? activeBot;
        const accountLabel =
          selectedSendAccount === "gmail"
            ? "Gmail"
            : boundAccounts.find((a) => a.id === selectedSendAccount)?.email ?? "Gmail";

        const res = await fetch(mailApiUrl("/api/mail-hub/collab/message"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            conversationKey: selectedKey,
            text,
            forceDraft,
            botId: targetBot?.id ?? "bot_celine",
            botName: targetBot?.name ?? "Celine",
            senderEmail: activeConversation?.senderEmail ?? "3pace",
            senderName: activeConversation?.senderName ?? "3pace",
            latestSubject: activeConversation?.latestSubject ?? "",
            latestBody: activeConversation?.latestBody ?? "",
            fromAccount: accountLabel,
          }),
        }).then((r) => r.json());

        if (res.ok) {
          setComposerText("");
          setMentionOpen(false);
          if (streamFilter === "mail_only") setStreamFilter("all");
          await loadHubState();
        }
        return;
      }

      // B. Direct External Mail Send
      if (!activeConversation) return;
      const result = await sendEmailPayload({
        accountKey: selectedSendAccount,
        to: activeConversation.senderEmail,
        subject: customSubject.trim() || `Re: ${activeConversation.latestSubject}`,
        body: text,
        inboxItemId: activeConversation.items[0]?.id,
      });
      if (result.ok) {
        setComposerText("");
        setSendFeedback({ ok: true, text: "已对外发送邮件" });
        if (activeConversation.items.length > 0) {
          await loadThreadsForConv(activeConversation, true);
        }
      } else {
        setSendFeedback({ ok: false, text: result.error || "发送失败" });
      }
    } finally {
      setSending(false);
    }
  };

  const handleSendDraftBubble = async (entry: CollabEntry) => {
    if (!entry.draft || !activeConversation || sendingDraftId) return;
    const edited = draftEdits[entry.id] ?? {
      subject: entry.draft.subject,
      body: entry.draft.body,
      fromAccount: entry.draft.fromAccount,
    };
    setSendingDraftId(entry.id);
    setSendFeedback(null);
    try {
      const accountKey =
        boundAccounts.find((a) => a.email === edited.fromAccount)?.id ?? activeConversation.accountKey;
      const res = await sendEmailPayload({
        accountKey,
        to: entry.draft.to,
        subject: edited.subject,
        body: edited.body,
        inboxItemId: activeConversation.items[0]?.id,
      });

      // Even if remote Composio is offline/rate-limited in local prototype, mark draft sent if ok; if failed, surface error
      if (res.ok) {
        await fetch(mailApiUrl(`/api/mail-hub/collab/draft/${encodeURIComponent(entry.id)}`), {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            subject: edited.subject,
            body: edited.body,
            fromAccount: edited.fromAccount,
            status: "sent",
          }),
        });
        setSendFeedback({ ok: true, text: `已通过 ${edited.fromAccount} 发出邮件` });
        await loadHubState();
      } else {
        setSendFeedback({ ok: false, text: res.error || "邮件发送失败" });
      }
    } finally {
      setSendingDraftId(null);
    }
  };

  const handleDeleteConversation = async () => {
    if (!activeConversation) return;
    const ids = activeConversation.items.map((i) => i.id);
    setOptimisticDeleted((p) => {
      const next = { ...p };
      ids.forEach((id) => {
        next[id] = true;
      });
      return next;
    });
    setSelectedKey("3pace-system");
    await Promise.all(ids.map((id) => desktopApi.deleteInboxItem(id)));
    await refreshSnapshot();
  };

  const allAccountOptions = useMemo(() => {
    const opts: Array<{ key: string; label: string }> = [{ key: "gmail", label: "Gmail (3pace)" }];
    for (const acc of boundAccounts) {
      opts.push({ key: acc.id, label: acc.email });
    }
    return opts;
  }, [boundAccounts]);

  /* ------------------------------------------------------------------------ */
  /* Render                                                                   */
  /* ------------------------------------------------------------------------ */

  const handleImportHistory = useCallback(async () => {
    if (importingHistory) return;
    setImportingHistory(true);
    setImportNotice(null);
    try {
      const res = await fetch(mailApiUrl("/api/inbox/import-history"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ days: 30, limit: 60 }),
      });
      const data = (await res.json()) as { ok?: boolean; importedCount?: number; skippedCount?: number; fetchedCount?: number; error?: string };
      if (data.ok) {
        await refreshSnapshot();
        const msg =
          (data.importedCount ?? 0) > 0
            ? `已导入 ${data.importedCount} 封近 30 天历史邮件`
            : (data.fetchedCount ?? 0) > 0
              ? `历史邮件已是最新（${data.fetchedCount} 封已存在）`
              : "未拉取到新的历史邮件，请确认 Gmail 已连接";
        setImportNotice(msg);
      } else {
        setImportNotice(data.error || "导入历史邮件失败");
      }
    } catch {
      setImportNotice("导入历史邮件失败，请检查网络连接");
    } finally {
      setImportingHistory(false);
    }
  }, [importingHistory, refreshSnapshot]);

  return (
    <div
      className="relative flex h-full w-full min-h-0 flex-1 overflow-hidden"
      style={{ background: "#FFFFFF", color: "#18181B" }}
    >
      {/* Left Navigation — Pure 3pace Chat Sidebar (264px) */}
      {sidebarOpen && (
        <aside
          className="flex h-full w-[264px] shrink-0 flex-col select-none"
          style={{
            background: "var(--bg-sidebar, #fafafa)",
            borderRight: "0.5px solid var(--edge-hairline)",
          }}
        >
          {/* Top Action Row */}
          <div className="flex h-[48px] shrink-0 items-center justify-between px-3">
            <div className="flex items-center gap-1.5 pl-1">
              <span className="text-[12px] font-semibold tracking-tight text-[var(--ink-primary)]">
                托管邮箱
              </span>
              <span
                className="inline-flex h-1.5 w-1.5 rounded-full"
                style={{ background: "#10B981" }}
                title={`每 30 秒自动同步 · 上次同步 ${formatTimeShort(lastSyncAt)}`}
              />
            </div>

            <div className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={() => setSearchOpen((v) => !v)}
                title="搜索邮件"
                className="tp-press inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
              >
                <Search size={14} strokeWidth={1.8} />
              </button>
              <button
                type="button"
                onClick={() => void handleImportHistory()}
                disabled={importingHistory}
                title="通过 Composio 导入近 30 天历史邮件"
                className="tp-press inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-50"
              >
                {importingHistory ? (
                  <Loader2 size={13.5} strokeWidth={1.8} className="animate-spin" />
                ) : (
                  <Download size={13.5} strokeWidth={1.8} />
                )}
              </button>
              <button
                type="button"
                onClick={() => void handleManualSync()}
                disabled={scanning}
                title="立即同步全部邮箱"
                className="tp-press inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
              >
                <RefreshCw size={13.5} strokeWidth={1.8} className={scanning ? "animate-spin" : ""} />
              </button>
              <button
                type="button"
                onClick={() => setSidebarOpen(false)}
                title="收起侧栏"
                className="tp-press inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
              >
                <PanelLeftClose size={14} strokeWidth={1.8} />
              </button>
            </div>
          </div>

          {searchOpen && (
            <div className="px-3 pb-2">
              <div
                className="flex h-8 items-center gap-1.5 rounded-lg bg-white px-2.5"
                style={{ border: "0.5px solid var(--edge-hairline)" }}
              >
                <Search size={12} className="text-[var(--ink-muted)]" />
                <input
                  autoFocus
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="搜索发件邮箱或内容…"
                  className="min-w-0 flex-1 border-0 bg-transparent text-[12px] text-[var(--ink-primary)] outline-none"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch("")}
                    className="cursor-pointer border-0 bg-transparent text-[var(--ink-muted)]"
                  >
                    <X size={12} />
                  </button>
                )}
              </div>
            </div>
          )}

          {importNotice && (
            <div className="mx-3 mb-2 flex items-center justify-between gap-2 rounded-lg bg-[#f4f4f5] px-2.5 py-1.5 text-[11px] text-[#3f3f46]">
              <span className="min-w-0 truncate">{importNotice}</span>
              <button
                type="button"
                onClick={() => setImportNotice(null)}
                className="shrink-0 cursor-pointer border-0 bg-transparent p-0 text-[#71717a]"
              >
                <X size={11} />
              </button>
            </div>
          )}

          {/* Pinned Top Card: 3pace System Notifications (Replaces Celine!) */}
          <div className="flex justify-center px-3 pt-1 pb-2.5">
            <button
              type="button"
              onClick={() => setSelectedKey("3pace-system")}
              className="tp-press relative flex w-[132px] cursor-pointer flex-col items-center gap-2 rounded-[14px] py-3 transition-colors"
              style={{
                background: selectedKey === "3pace-system" ? "#ececef" : "transparent",
                border: "none",
              }}
            >
              <div className="relative">
                <ThreePaceSystemMark size={44} />
                {systemUnreadCount > 0 && (
                  <span
                    className="absolute -top-1 -right-1 flex h-4 min-w-[16px] items-center justify-center rounded-full px-1 text-[10px] font-semibold text-white"
                    style={{ background: "#EF4444" }}
                  >
                    {systemUnreadCount}
                  </span>
                )}
              </div>
              <div className="flex flex-col items-center">
                <span className="text-[12.5px] font-semibold text-[var(--ink-primary)]">3pace</span>
                <span className="text-[10.5px] text-[var(--ink-muted)]">
                  系统通知 · {systemNotifications.length}
                </span>
              </div>
            </button>
          </div>

          {/* Multi-Account Filter Capsule Row + Bind IMAP Button */}
          <div
            className="flex items-center gap-1 overflow-x-auto px-2.5 py-2"
            style={{
              borderTop: "0.5px solid var(--edge-hairline)",
              borderBottom: "0.5px solid var(--edge-hairline)",
            }}
          >
            <button
              type="button"
              onClick={() => setAccountFilter("all")}
              className="shrink-0 cursor-pointer rounded-full border-0 px-2.5 py-1 text-[11px] font-medium transition-colors"
              style={{
                background: accountFilter === "all" ? "#18181B" : "#F4F4F5",
                color: accountFilter === "all" ? "#FFFFFF" : "#52525B",
              }}
            >
              全部
            </button>
            <button
              type="button"
              onClick={() => setAccountFilter("gmail")}
              className="shrink-0 cursor-pointer rounded-full border-0 px-2.5 py-1 text-[11px] font-medium transition-colors"
              style={{
                background: accountFilter === "gmail" ? "#18181B" : "#F4F4F5",
                color: accountFilter === "gmail" ? "#FFFFFF" : "#52525B",
              }}
            >
              Gmail
            </button>
            {boundAccounts.map((acc) => (
              <button
                key={acc.id}
                type="button"
                onClick={() => setAccountFilter(acc.id)}
                title={acc.email}
                className="max-w-[96px] shrink-0 cursor-pointer truncate rounded-full border-0 px-2.5 py-1 text-[11px] font-medium transition-colors"
                style={{
                  background: accountFilter === acc.id ? "#18181B" : "#F4F4F5",
                  color: accountFilter === acc.id ? "#FFFFFF" : "#52525B",
                }}
              >
                {acc.email.split("@")[0]}
              </button>
            ))}
            <button
              type="button"
              onClick={() => {
                setBindError(null);
                setBindModalOpen(true);
              }}
              title="绑定新邮箱 (IMAP / SMTP)"
              className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-[#F4F4F5] text-[#52525B] hover:bg-[#E4E4E7] hover:text-[#18181B]"
            >
              <Plus size={12} strokeWidth={2.2} />
            </button>
          </div>

          {/* Grouped Mail Conversations List */}
          <div className="flex-1 overflow-y-auto px-2 py-2">
            {filteredConversations.length === 0 ? (
              <div className="px-4 py-10 text-center text-[12px] text-[var(--ink-muted)]">
                {search ? "无匹配邮件" : "该邮箱暂无会话"}
              </div>
            ) : (
              <div className="flex flex-col gap-0.5">
                {filteredConversations.map((conv) => {
                  const key = conv.senderEmail.toLowerCase();
                  const selected = selectedKey === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setSelectedKey(key)}
                      className="flex w-full cursor-pointer items-center gap-2.5 rounded-[10px] border-0 px-2.5 py-2 text-left transition-colors"
                      style={{
                        background: selected ? "#ececef" : "transparent",
                      }}
                    >
                      <div className="relative shrink-0">
                        <MailSenderAvatar
                          email={conv.senderEmail}
                          name={conv.senderName}
                          avatarUrl={conv.avatarUrl}
                          size={38}
                        />
                        {conv.unreadCount > 0 && (
                          <span
                            className="absolute -top-0.5 -right-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-full px-1 text-[10px] font-semibold text-white"
                            style={{ background: "#18181b" }}
                          >
                            {conv.unreadCount}
                          </span>
                        )}
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-baseline justify-between gap-1.5">
                          <span className="truncate text-[13px] font-semibold text-[var(--ink-primary)]">
                            {conv.senderEmail}
                          </span>
                          <span className="tp-tabular shrink-0 text-[10.5px] text-[var(--ink-muted)]">
                            {formatTimeShort(conv.latestTimestampMs)}
                          </span>
                        </div>
                        <div className="mt-0.5 truncate text-[12px] text-[var(--ink-muted)]">
                          {conv.previewText}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </aside>
      )}

      {/* Main Content Area — ZERO Right Floating Dock! */}
      <main className="relative flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-white">
        {!sidebarOpen && (
          <button
            type="button"
            onClick={() => setSidebarOpen(true)}
            title="展开侧栏"
            className="tp-press absolute top-3 left-3 z-30 inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-white/90 text-[var(--ink-secondary)] shadow-xs"
            style={{ border: "0.5px solid var(--edge-hairline)" }}
          >
            <PanelLeftOpen size={14} />
          </button>
        )}

        {/* ================================================================ */}
        {/* VIEW 1: 3pace System Notifications (Chat-Only, NO Mail Reply!)   */}
        {/* ================================================================ */}
        {selectedKey === "3pace-system" ? (
          <div className="relative flex h-full min-w-0 flex-1 flex-col overflow-hidden">
            {/* Floating Header */}
            <div className="pointer-events-none absolute top-3 right-4 left-4 z-20 flex items-center justify-center">
              <div
                className="pointer-events-auto inline-flex items-center gap-2 rounded-full bg-white/92 py-1 pr-3.5 pl-1.5 shadow-sm backdrop-blur-md"
                style={{ border: "0.5px solid var(--edge-hairline)" }}
              >
                <ThreePaceSystemMark size={24} />
                <span className="text-[13px] font-semibold text-[var(--ink-primary)]">
                  3pace 系统通知
                </span>
                <span className="text-[11px] text-[var(--ink-muted)]">
                  仅内部协作 · 不对外发邮件
                </span>
              </div>
            </div>

            {/* System Notification Stream + Internal @Bot Discussion */}
            <div className="flex-1 overflow-y-auto px-6 pt-16 pb-6">
              <div className="mx-auto flex max-w-[760px] flex-col gap-4">
                {systemNotifications.length === 0 ? (
                  <div className="py-12 text-center text-[13px] text-[var(--ink-muted)]">
                    暂无系统通知
                  </div>
                ) : (
                  systemNotifications.map((item) => {
                    const isAlert = /异常|失败|error|timeout/i.test(
                      `${item.title ?? ""} ${item.summary ?? ""}`,
                    );
                    return (
                      <div key={item.id} className="flex items-start gap-2.5">
                        <div className="mt-0.5 shrink-0">
                          <ThreePaceSystemMark size={28} />
                        </div>
                        <div className="min-w-0 flex-1 max-w-[640px]">
                          <div className="mb-1 flex items-center gap-2 px-1">
                            <span className="text-[11.5px] font-semibold text-[var(--ink-primary)]">
                              3pace 系统
                            </span>
                            <span
                              className="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium"
                              style={{
                                background: isAlert ? "#FEF2F2" : "#F4F4F5",
                                color: isAlert ? "#DC2626" : "#52525B",
                              }}
                            >
                              <Bell size={9.5} />
                              {item.kind === "script_routine_alert" ? "脚本巡检" : "系统通知"}
                            </span>
                            <span className="tp-tabular text-[10.5px] text-[var(--ink-muted)]">
                              {formatTimeShort(item.createdAt)}
                            </span>
                          </div>
                          <div
                            className="rounded-[16px] rounded-tl-[5px] bg-white px-4 py-3 text-[13px] leading-[1.65]"
                            style={{
                              border: "0.5px solid var(--edge-hairline)",
                              boxShadow: "0 2px 10px rgba(15, 23, 42, 0.03)",
                            }}
                          >
                            <div className="mb-1.5 font-semibold text-[var(--ink-primary)]">
                              {item.title || "系统通知"}
                            </div>
                            <div className="text-[12.5px] text-[var(--ink-secondary)]">
                              <Markdown text={item.body || item.summary || ""} />
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}

                {/* Internal @Bot Discussion inside 3pace System channel */}
                {systemCollabEntries.map((entry) => {
                  const botObj =
                    availableBots.find((b) => b.id === entry.botId || b.name === entry.botName) ??
                    defaultBot;
                  if (entry.kind === "user_note") {
                    return (
                      <div key={entry.id} className="flex flex-col items-end gap-1">
                        <div
                          className="max-w-[74%] rounded-[16px] rounded-br-[5px] px-3.5 py-2.5 text-[13px] leading-[1.65]"
                          style={{
                            background: "#F4F4F5",
                            border: "1px dashed rgba(15, 23, 42, 0.16)",
                            color: "#18181B",
                          }}
                        >
                          <div className="whitespace-pre-wrap break-words">{entry.content}</div>
                          <div className="mt-1 flex items-center justify-end gap-1.5 text-[10px] text-[#71717A]">
                            <Lock size={9.5} />
                            <span>内部协作</span>
                            <span>·</span>
                            <span>{formatTimeShort(entry.timestampMs)}</span>
                          </div>
                        </div>
                      </div>
                    );
                  }
                  return (
                    <div key={entry.id} className="flex items-start gap-2.5">
                      <div className="mt-0.5 shrink-0">
                        {botObj ? <BotAvatar bot={botObj} size={28} state="idle" /> : <ThreePaceSystemMark size={28} />}
                      </div>
                      <div className="min-w-0 max-w-[640px] flex-1">
                        <div className="mb-1 flex items-center gap-1.5 px-1">
                          <span className="text-[11.5px] font-semibold text-[var(--ink-primary)]">
                            {entry.botName || botObj?.name || "Celine"}
                          </span>
                          <span className="rounded-full bg-[#F4F4F5] px-1.5 py-0.5 text-[10px] text-[#71717A]">
                            内部协作 · 不对外发送
                          </span>
                        </div>
                        <div
                          className="rounded-[16px] rounded-tl-[5px] px-4 py-3 text-[13px] leading-[1.65]"
                          style={{
                            background: "#F4F4F5",
                            border: "1px dashed rgba(15, 23, 42, 0.16)",
                          }}
                        >
                          <Markdown text={entry.content} />
                        </div>
                      </div>
                    </div>
                  );
                })}
                <div ref={streamEndRef} />
              </div>
            </div>

            {/* Bottom Chat-Only Composer for 3pace System (NO Mail Reply!) */}
            <div className="shrink-0 px-6 pt-1 pb-5">
              <div className="mx-auto max-w-[760px]">
                <div
                  className="relative rounded-[20px] bg-white px-3.5 pt-2.5 pb-2.5"
                  style={{
                    border: "0.5px solid var(--edge-strong, rgba(15, 23, 42, 0.14))",
                    boxShadow: "0 4px 20px rgba(15, 23, 42, 0.04)",
                  }}
                >
                  {mentionOpen && availableBots.length > 0 && (
                    <div
                      className="absolute bottom-full left-3 mb-2 max-h-[200px] w-[220px] overflow-y-auto rounded-xl bg-white p-1.5 shadow-lg"
                      style={{ border: "0.5px solid var(--edge-hairline)" }}
                    >
                      <div className="px-2 py-1 text-[10.5px] font-medium text-[var(--ink-muted)]">
                        选择要 @ 的 Bot
                      </div>
                      {availableBots.slice(0, 12).map((b) => (
                        <button
                          key={b.id}
                          type="button"
                          onClick={() => {
                            setSelectedBotId(b.id);
                            setComposerText((prev) =>
                              prev.endsWith("@") ? `${prev}${b.name} ` : `${prev}@${b.name} `,
                            );
                            setMentionOpen(false);
                          }}
                          className="flex w-full cursor-pointer items-center gap-2 rounded-lg border-0 bg-transparent px-2 py-1.5 text-left text-[12px] hover:bg-[#F4F4F5]"
                        >
                          <BotAvatar bot={b} size={20} state="idle" />
                          <span className="truncate font-medium text-[#18181B]">{b.name}</span>
                        </button>
                      ))}
                    </div>
                  )}

                  <textarea
                    rows={2}
                    value={composerText}
                    onChange={(e) => {
                      const val = e.target.value;
                      setComposerText(val);
                      if (val.endsWith("@")) setMentionOpen(true);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        void handleSendComposer(false);
                      }
                    }}
                    placeholder={`在系统通知流里 @${activeBot?.name ?? "Celine"} 讨论或安排处理…（仅内部聊天，无外部回复）`}
                    className="w-full resize-none border-0 bg-transparent text-[13.5px] leading-[1.6] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
                  />

                  <div className="mt-1 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setMentionOpen((v) => !v)}
                        className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full bg-[#F4F4F5] px-2.5 text-[11.5px] font-medium text-[#3F3F46] hover:bg-[#E4E4E7]"
                        style={{ border: "none" }}
                      >
                        <span>@ {activeBot?.name ?? "Celine"}</span>
                      </button>
                      <span className="text-[11px] text-[var(--ink-muted)]">
                        系统通知区仅限内部协作
                      </span>
                    </div>

                    <button
                      type="button"
                      disabled={sending || !composerText.trim()}
                      onClick={() => void handleSendComposer(false)}
                      title="发送内部消息"
                      className="tp-press inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border-0 transition-colors"
                      style={{
                        background: sending || !composerText.trim() ? "#e4e4e7" : "#18181b",
                        color: sending || !composerText.trim() ? "#a1a1aa" : "#ffffff",
                      }}
                    >
                      {sending ? <Loader2 size={14} className="animate-spin" /> : <ArrowUp size={15} strokeWidth={2.2} />}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        ) : activeConversation ? (
          /* ================================================================ */
          /* VIEW 2: Hosted Mail Conversation (HTML Bubbles + @Bot Drafts!)   */
          /* ================================================================ */
          <div className="relative flex h-full min-w-0 flex-1 flex-col overflow-hidden">
            {/* Floating Top Bar: Sender Pill + One-Click "全部 | 仅邮件往来" Filter */}
            <div className="pointer-events-none absolute top-3 right-4 left-4 z-20 flex items-center justify-between gap-2">
              <div className="w-[140px]" />

              <div
                className="pointer-events-auto inline-flex max-w-[52%] items-center gap-2 rounded-full bg-white/92 py-1 pr-3.5 pl-1.5 shadow-sm backdrop-blur-md"
                style={{ border: "0.5px solid var(--edge-hairline)" }}
              >
                <MailSenderAvatar
                  email={activeConversation.senderEmail}
                  name={activeConversation.senderName}
                  avatarUrl={activeConversation.avatarUrl}
                  size={24}
                />
                <span className="truncate text-[13px] font-semibold text-[var(--ink-primary)]">
                  {activeConversation.senderEmail}
                </span>
                <span className="shrink-0 rounded-full bg-[#F4F4F5] px-1.5 py-0.5 text-[10px] font-medium text-[#52525B]">
                  {activeConversation.accountLabel}
                </span>
              </div>

              <div className="pointer-events-auto flex items-center gap-1.5">
                {/* One-click filter toggle: 全部 | 仅邮件往来 */}
                <div
                  className="inline-flex items-center rounded-full bg-white/92 p-0.5 shadow-xs backdrop-blur-md"
                  style={{ border: "0.5px solid var(--edge-hairline)" }}
                >
                  <button
                    type="button"
                    onClick={() => setStreamFilter("all")}
                    className="cursor-pointer rounded-full border-0 px-2.5 py-1 text-[11px] font-medium transition-colors"
                    style={{
                      background: streamFilter === "all" ? "#18181B" : "transparent",
                      color: streamFilter === "all" ? "#FFFFFF" : "#71717A",
                    }}
                  >
                    全部
                  </button>
                  <button
                    type="button"
                    onClick={() => setStreamFilter("mail_only")}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-full border-0 px-2.5 py-1 text-[11px] font-medium transition-colors"
                    style={{
                      background: streamFilter === "mail_only" ? "#18181B" : "transparent",
                      color: streamFilter === "mail_only" ? "#FFFFFF" : "#71717A",
                    }}
                  >
                    <Filter size={10} />
                    仅邮件往来
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => void handleDeleteConversation()}
                  title="删除此发件人邮件"
                  className="tp-press inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-white/90 text-[var(--ink-muted)] hover:text-red-600"
                  style={{ border: "0.5px solid var(--edge-hairline)" }}
                >
                  <Trash2 size={13.5} />
                </button>
              </div>
            </div>

            {/* Unified Chronological Stream (External HTML Emails + Internal @Bot Collab + Editable AI Drafts) */}
            <div className="flex-1 overflow-y-auto px-6 pt-16 pb-6">
              <div className="mx-auto flex max-w-[780px] flex-col gap-5">
                {unifiedStream.map((node, idx) => {
                  /* -------- 1. EXTERNAL EMAIL BUBBLES -------- */
                  if (node.kind === "email") {
                    const parsed = parseEmailBody(
                      node.rawBody,
                      node.rawHtml,
                      node.fromEmail,
                      node.subject,
                    );
                    const hasHtml = Boolean(parsed.htmlDoc);
                    const showHtml = hasHtml && !forcePlainByBubble[node.id];
                    const prevNode = idx > 0 ? unifiedStream[idx - 1] : null;
                    const prevSubject = prevNode?.kind === "email" ? prevNode.subject : null;
                    const showSubjectChip = node.subject && node.subject !== prevSubject;
                    const quoteOpen = Boolean(expandedQuotes[node.id]);

                    if (node.isSent) {
                      return (
                        <div key={node.id} className="flex flex-col items-end gap-1">
                          <div
                            className="max-w-[76%] rounded-[16px] rounded-br-[5px] px-3.5 py-2.5 text-[13.5px] leading-[1.65]"
                            style={{
                              background: "#dcfce7",
                              color: "#111315",
                            }}
                          >
                            {node.subject && (
                              <div className="mb-1 text-[11px] font-semibold text-emerald-900/70">
                                {node.subject}
                              </div>
                            )}
                            <div className="whitespace-pre-wrap break-words">
                              {parsed.mainText || node.rawBody}
                            </div>
                            <div className="mt-1.5 flex items-center justify-end gap-1.5 text-[10.5px] text-emerald-900/60">
                              <Check size={10.5} />
                              <span>已发送邮件</span>
                              <span>·</span>
                              <span>{node.accountLabel}</span>
                              <span>·</span>
                              <span>{formatTimeShort(node.timestampMs)}</span>
                            </div>
                          </div>
                        </div>
                      );
                    }

                    return (
                      <div key={node.id} className="flex items-end gap-2.5">
                        <div className="mb-0.5 shrink-0">
                          <MailSenderAvatar
                            email={node.fromEmail}
                            name={node.fromName}
                            avatarUrl={activeConversation.avatarUrl}
                            size={28}
                          />
                        </div>

                        <div
                          className="min-w-0 flex-1"
                          style={{ maxWidth: showHtml ? "min(660px, 92%)" : "min(620px, 86%)" }}
                        >
                          <div className="mb-1 flex items-center justify-between gap-2 px-1">
                            <div className="flex min-w-0 items-center gap-2">
                              <span className="truncate text-[11.5px] font-medium text-[var(--ink-muted)]">
                                {node.fromName}
                              </span>
                              {showSubjectChip && (
                                <span className="truncate text-[11px] text-[var(--ink-muted)] opacity-80">
                                  · {node.subject}
                                </span>
                              )}
                            </div>
                            {hasHtml && (
                              <button
                                type="button"
                                onClick={() =>
                                  setForcePlainByBubble((p) => ({ ...p, [node.id]: !p[node.id] }))
                                }
                                className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full border-0 bg-transparent px-1.5 py-0.5 text-[10.5px] text-[var(--ink-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                              >
                                <Code2 size={10.5} />
                                <span>{showHtml ? "纯文本" : "HTML"}</span>
                              </button>
                            )}
                          </div>

                          <div
                            className="overflow-hidden rounded-[16px] rounded-bl-[5px] bg-white"
                            style={{
                              border: "0.5px solid var(--edge-hairline)",
                              boxShadow: "0 2px 10px rgba(15, 23, 42, 0.03)",
                            }}
                          >
                            {showHtml && parsed.htmlDoc ? (
                              <div className="p-2">
                                <HtmlEmailBubbleFrame html={parsed.htmlDoc} id={node.id} />
                              </div>
                            ) : (
                              <div className="px-4 py-3 text-[13.5px] leading-[1.7] text-[var(--ink-primary)]">
                                {parsed.mainText ? (
                                  <Markdown text={parsed.mainText} />
                                ) : (
                                  <span className="text-[var(--ink-muted)]">（无正文内容）</span>
                                )}

                                {parsed.quotedText && (
                                  <div className="mt-2.5">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setExpandedQuotes((p) => ({ ...p, [node.id]: !quoteOpen }))
                                      }
                                      className="inline-flex cursor-pointer items-center gap-1 rounded-md border-0 bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] text-[var(--ink-muted)]"
                                    >
                                      {quoteOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                                      <span>{quoteOpen ? "收起历史引用" : "展开历史引用"}</span>
                                    </button>
                                    {quoteOpen && (
                                      <div
                                        className="mt-2 border-l-2 pl-3 text-[12px] leading-[1.6] text-[var(--ink-muted)] whitespace-pre-wrap"
                                        style={{ borderColor: "var(--edge-hairline)" }}
                                      >
                                        {parsed.quotedText}
                                      </div>
                                    )}
                                  </div>
                                )}
                              </div>
                            )}

                            <div
                              className="flex items-center justify-between px-3.5 py-1.5 text-[10.5px] text-[var(--ink-muted)]"
                              style={{ borderTop: "0.5px solid rgba(15, 23, 42, 0.04)" }}
                            >
                              <span className="truncate">{node.subject}</span>
                              <span className="tp-tabular shrink-0">
                                {formatTimeShort(node.timestampMs)}
                              </span>
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  }

                  /* -------- 2. INTERNAL @BOT COLLABORATION & AI DRAFT BUBBLES -------- */
                  const entry = node.entry;
                  const botObj =
                    availableBots.find((b) => b.id === entry.botId || b.name === entry.botName) ??
                    defaultBot;

                  // 2A. User's internal note (cool-gray dashed bubble, clearly NOT sent externally)
                  if (entry.kind === "user_note") {
                    return (
                      <div key={entry.id} className="flex flex-col items-end gap-1">
                        <div
                          className="max-w-[74%] rounded-[16px] rounded-br-[5px] px-3.5 py-2.5 text-[13px] leading-[1.65]"
                          style={{
                            background: "#F4F4F5",
                            border: "1px dashed rgba(15, 23, 42, 0.16)",
                            color: "#18181B",
                          }}
                        >
                          <div className="whitespace-pre-wrap break-words">{entry.content}</div>
                          <div className="mt-1 flex items-center justify-end gap-1.5 text-[10px] text-[#71717A]">
                            <Lock size={9.5} />
                            <span>内部讨论 · 未发给对方</span>
                            <span>·</span>
                            <span>{formatTimeShort(entry.timestampMs)}</span>
                          </div>
                        </div>
                      </div>
                    );
                  }

                  // 2B. Editable AI Draft Bubble (Bot-attributed, inline editable + 1-click Send!)
                  if (entry.kind === "bot_draft" && entry.draft) {
                    const edited = draftEdits[entry.id] ?? {
                      subject: entry.draft.subject,
                      body: entry.draft.body,
                      fromAccount: entry.draft.fromAccount,
                    };
                    const isSendingThis = sendingDraftId === entry.id;

                    return (
                      <div key={entry.id} className="flex items-start gap-2.5">
                        <div className="mt-0.5 shrink-0">
                          {botObj ? (
                            <BotAvatar bot={botObj} size={28} state="idle" />
                          ) : (
                            <ThreePaceSystemMark size={28} />
                          )}
                        </div>
                        <div className="min-w-0 max-w-[650px] flex-1">
                          <div className="mb-1 flex items-center gap-1.5 px-1">
                            <span className="text-[11.5px] font-semibold text-[#18181B]">
                              {entry.botName || botObj?.name || "Celine"}
                            </span>
                            <span className="inline-flex items-center gap-1 rounded-full bg-[#F4F4F5] px-2 py-0.5 text-[10px] font-medium text-[#52525B]">
                              <Sparkles size={9.5} />
                              邮件草稿 · 可直接修改后发送
                            </span>
                          </div>

                          <div
                            className="overflow-hidden rounded-[16px] rounded-tl-[5px] bg-white"
                            style={{
                              border: "1px dashed rgba(24, 24, 27, 0.24)",
                              boxShadow: "0 4px 16px rgba(15, 23, 42, 0.04)",
                            }}
                          >
                            {/* Draft Meta Header */}
                            <div
                              className="flex flex-col gap-1.5 bg-[#FAFAFA] px-3.5 py-2.5 text-[12px]"
                              style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-2 text-[#71717A]">
                                  <span>发件箱</span>
                                  <select
                                    value={edited.fromAccount}
                                    onChange={(e) =>
                                      setDraftEdits((p) => ({
                                        ...p,
                                        [entry.id]: { ...edited, fromAccount: e.target.value },
                                      }))
                                    }
                                    className="rounded-md border border-[#E4E4E7] bg-white px-2 py-0.5 text-[11.5px] font-medium text-[#18181B] outline-none"
                                  >
                                    {allAccountOptions.map((opt) => (
                                      <option key={opt.key} value={opt.label}>
                                        {opt.label}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                                <span className="truncate text-[11px] text-[#71717A]">
                                  收件人：{entry.draft.to}
                                </span>
                              </div>
                              <div className="flex items-center gap-2">
                                <span className="shrink-0 text-[#71717A]">主题</span>
                                <input
                                  value={edited.subject}
                                  onChange={(e) =>
                                    setDraftEdits((p) => ({
                                      ...p,
                                      [entry.id]: { ...edited, subject: e.target.value },
                                    }))
                                  }
                                  className="min-w-0 flex-1 border-0 bg-transparent text-[12.5px] font-medium text-[#18181B] outline-none"
                                />
                              </div>
                            </div>

                            {/* Inline Editable Draft Body */}
                            <div className="px-3.5 py-2.5">
                              <textarea
                                rows={6}
                                value={edited.body}
                                onChange={(e) =>
                                  setDraftEdits((p) => ({
                                    ...p,
                                    [entry.id]: { ...edited, body: e.target.value },
                                  }))
                                }
                                className="w-full resize-y border-0 bg-transparent text-[13px] leading-[1.65] text-[#18181B] outline-none"
                              />
                            </div>

                            {/* Draft Footer: 1-Click Send */}
                            <div
                              className="flex items-center justify-between bg-[#FAFAFA] px-3.5 py-2"
                              style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                            >
                              <span className="text-[11px] text-[#71717A]">
                                发出后将转为右侧绿色「已发送邮件」气泡
                              </span>
                              <button
                                type="button"
                                disabled={isSendingThis || !edited.body.trim()}
                                onClick={() => void handleSendDraftBubble(entry)}
                                className="tp-press inline-flex cursor-pointer items-center gap-1.5 rounded-full border-0 px-3.5 py-1.5 text-[12px] font-medium text-white transition-colors"
                                style={{
                                  background: isSendingThis ? "#71717A" : "#18181B",
                                }}
                              >
                                {isSendingThis ? (
                                  <Loader2 size={12} className="animate-spin" />
                                ) : (
                                  <Send size={11.5} />
                                )}
                                <span>{isSendingThis ? "发送中…" : "一键发送邮件"}</span>
                              </button>
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  }

                  // 2C. Bot Normal Internal Discussion Reply
                  return (
                    <div key={entry.id} className="flex items-start gap-2.5">
                      <div className="mt-0.5 shrink-0">
                        {botObj ? (
                          <BotAvatar bot={botObj} size={28} state="idle" />
                        ) : (
                          <ThreePaceSystemMark size={28} />
                        )}
                      </div>
                      <div className="min-w-0 max-w-[640px] flex-1">
                        <div className="mb-1 flex items-center gap-1.5 px-1">
                          <span className="text-[11.5px] font-semibold text-[#18181B]">
                            {entry.botName || botObj?.name || "Celine"}
                          </span>
                          <span className="rounded-full bg-[#F4F4F5] px-1.5 py-0.5 text-[10px] text-[#71717A]">
                            内部协作 · 不对外发送
                          </span>
                          <span className="tp-tabular text-[10.5px] text-[var(--ink-muted)]">
                            {formatTimeShort(entry.timestampMs)}
                          </span>
                        </div>
                        <div
                          className="rounded-[16px] rounded-tl-[5px] px-4 py-3 text-[13px] leading-[1.65]"
                          style={{
                            background: "#F4F4F5",
                            border: "1px dashed rgba(15, 23, 42, 0.16)",
                          }}
                        >
                          <Markdown text={entry.content} />
                        </div>
                      </div>
                    </div>
                  );
                })}
                <div ref={streamEndRef} />
              </div>
            </div>

            {/* Bottom 3pace Chat Composer — Default = Safe Internal @Bot Collab! */}
            <div className="shrink-0 px-6 pt-1 pb-5">
              <div className="mx-auto max-w-[780px]">
                {sendFeedback && (
                  <div
                    className="mb-2 inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11.5px]"
                    style={{
                      background: sendFeedback.ok ? "#ecfdf5" : "#fef2f2",
                      color: sendFeedback.ok ? "#047857" : "#b91c1c",
                    }}
                  >
                    {sendFeedback.ok && <Check size={12} />}
                    <span>{sendFeedback.text}</span>
                  </div>
                )}

                <div
                  className="relative rounded-[20px] bg-white px-3.5 pt-2.5 pb-2.5"
                  style={{
                    border:
                      composerMode === "direct_mail"
                        ? "1px solid #18181B"
                        : "0.5px solid var(--edge-strong, rgba(15, 23, 42, 0.14))",
                    boxShadow: "0 4px 20px rgba(15, 23, 42, 0.04)",
                  }}
                >
                  {/* @Bot Mention Picker Popover */}
                  {mentionOpen && availableBots.length > 0 && (
                    <div
                      className="absolute bottom-full left-3 mb-2 max-h-[210px] w-[220px] overflow-y-auto rounded-xl bg-white p-1.5 shadow-lg"
                      style={{ border: "0.5px solid var(--edge-hairline)" }}
                    >
                      <div className="px-2 py-1 text-[10.5px] font-medium text-[var(--ink-muted)]">
                        选择要 @ 的 Bot（内部协作）
                      </div>
                      {availableBots.slice(0, 12).map((b) => (
                        <button
                          key={b.id}
                          type="button"
                          onClick={() => {
                            setSelectedBotId(b.id);
                            setComposerMode("collab");
                            setComposerText((prev) =>
                              prev.endsWith("@") ? `${prev}${b.name} ` : `${prev}@${b.name} `,
                            );
                            setMentionOpen(false);
                          }}
                          className="flex w-full cursor-pointer items-center gap-2 rounded-lg border-0 bg-transparent px-2 py-1.5 text-left text-[12px] hover:bg-[#F4F4F5]"
                        >
                          <BotAvatar bot={b} size={20} state="idle" />
                          <span className="truncate font-medium text-[#18181B]">{b.name}</span>
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Direct Mail Header (Account Selector + Subject) */}
                  {composerMode === "direct_mail" && (
                    <div
                      className="mb-2 flex flex-wrap items-center gap-2 pb-2 text-[12px]"
                      style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
                    >
                      <span className="shrink-0 text-[var(--ink-muted)]">发件箱</span>
                      <select
                        value={selectedSendAccount}
                        onChange={(e) => setSelectedSendAccount(e.target.value)}
                        className="rounded-md border border-[#E4E4E7] bg-[#FAFAFA] px-2 py-0.5 text-[11.5px] font-medium text-[#18181B] outline-none"
                      >
                        {allAccountOptions.map((opt) => (
                          <option key={opt.key} value={opt.key}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                      <span className="text-[#D4D4D8]">|</span>
                      <button
                        type="button"
                        onClick={() => setShowSubjectRow((v) => !v)}
                        className="cursor-pointer border-0 bg-transparent p-0 text-[11.5px] text-[var(--ink-muted)] hover:text-[#18181B]"
                      >
                        主题：{customSubject || "(编辑主题)"}
                      </button>
                      {showSubjectRow && (
                        <input
                          value={customSubject}
                          onChange={(e) => setCustomSubject(e.target.value)}
                          className="w-full rounded-md border border-[#E4E4E7] bg-[#FAFAFA] px-2 py-1 text-[12px] text-[#18181B] outline-none"
                        />
                      )}
                    </div>
                  )}

                  <textarea
                    rows={2}
                    value={composerText}
                    onChange={(e) => {
                      const val = e.target.value;
                      setComposerText(val);
                      if (val.endsWith("@") && composerMode === "collab") setMentionOpen(true);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        void handleSendComposer(false);
                      }
                    }}
                    placeholder={
                      composerMode === "collab"
                        ? `@${activeBot?.name ?? "Celine"} 讨论这封邮件，或让他帮你拟回复草稿…（仅内部协作，不会发给 ${activeConversation.senderEmail}）`
                        : `直接回复邮件给 ${activeConversation.senderEmail}…`
                    }
                    className="w-full resize-none border-0 bg-transparent text-[13.5px] leading-[1.6] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
                  />

                  <div className="mt-1.5 flex items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {/* Safe Mode Switcher: 内部协作 (@Bot) | 直接回邮件 */}
                      <div
                        className="inline-flex items-center rounded-full bg-[#F4F4F5] p-0.5"
                        style={{ border: "0.5px solid var(--edge-hairline)" }}
                      >
                        <button
                          type="button"
                          onClick={() => setComposerMode("collab")}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-full border-0 px-2.5 py-1 text-[11px] font-medium transition-colors"
                          style={{
                            background: composerMode === "collab" ? "#FFFFFF" : "transparent",
                            color: composerMode === "collab" ? "#18181B" : "#71717A",
                            boxShadow:
                              composerMode === "collab"
                                ? "0 1px 2px rgba(15, 23, 42, 0.08)"
                                : "none",
                          }}
                        >
                          <MessageSquare size={10.5} />
                          内部协作 (@Bot)
                        </button>
                        <button
                          type="button"
                          onClick={() => setComposerMode("direct_mail")}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-full border-0 px-2.5 py-1 text-[11px] font-medium transition-colors"
                          style={{
                            background: composerMode === "direct_mail" ? "#18181B" : "transparent",
                            color: composerMode === "direct_mail" ? "#FFFFFF" : "#71717A",
                          }}
                        >
                          <Mail size={10.5} />
                          直接回邮件
                        </button>
                      </div>

                      {composerMode === "collab" && (
                        <>
                          <button
                            type="button"
                            onClick={() => setMentionOpen((v) => !v)}
                            className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full border-0 bg-[#F4F4F5] px-2.5 text-[11px] font-medium text-[#3F3F46] hover:bg-[#E4E4E7]"
                          >
                            @ {activeBot?.name ?? "Celine"}
                          </button>
                          <button
                            type="button"
                            disabled={sending}
                            onClick={() => void handleSendComposer(true)}
                            className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full border-0 bg-[#F4F4F5] px-2.5 text-[11px] font-medium text-[#18181B] hover:bg-[#E4E4E7]"
                          >
                            <Sparkles size={11} />
                            让 AI 拟草稿
                          </button>
                        </>
                      )}
                    </div>

                    <button
                      type="button"
                      disabled={sending || !composerText.trim()}
                      onClick={() => void handleSendComposer(false)}
                      title={composerMode === "direct_mail" ? "对外发送邮件" : "发送内部协作消息"}
                      className="tp-press inline-flex h-8 cursor-pointer items-center justify-center gap-1 rounded-full border-0 px-3 text-[12px] font-medium transition-colors"
                      style={{
                        background: sending || !composerText.trim() ? "#e4e4e7" : "#18181b",
                        color: sending || !composerText.trim() ? "#a1a1aa" : "#ffffff",
                      }}
                    >
                      {sending ? (
                        <Loader2 size={13} className="animate-spin" />
                      ) : composerMode === "direct_mail" ? (
                        <>
                          <Send size={11.5} />
                          <span>发邮件</span>
                        </>
                      ) : (
                        <ArrowUp size={15} strokeWidth={2.2} />
                      )}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="flex flex-1 items-center justify-center text-[13px] text-[var(--ink-muted)]">
            从左侧选择系统通知或邮件会话
          </div>
        )}
      </main>

      {/* ================================================================== */}
      {/* Bind New Mailbox Modal (Direct IMAP IDLE + SMTP, Zero Composio!)   */}
      {/* ================================================================== */}
      {bindModalOpen && (
        <div
          className="absolute inset-0 z-50 flex items-center justify-center bg-black/30 p-4 backdrop-blur-[2px]"
          onClick={() => setBindModalOpen(false)}
        >
          <div
            className="w-full max-w-[460px] rounded-[18px] bg-white p-5 shadow-xl"
            style={{ border: "0.5px solid var(--edge-hairline)" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between">
              <div>
                <h3 className="m-0 text-[15px] font-semibold text-[#18181B]">
                  绑定托管邮箱（IMAP / SMTP 直连）
                </h3>
                <p className="mt-0.5 mb-0 text-[11.5px] text-[#71717A]">
                  不经过第三方中转，本地直连，支持完整原版 HTML 与无限多账号
                </p>
              </div>
              <button
                type="button"
                onClick={() => setBindModalOpen(false)}
                className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border-0 bg-[#F4F4F5] text-[#52525B]"
              >
                <X size={14} />
              </button>
            </div>

            {/* Provider Presets */}
            <div className="mb-3 flex flex-wrap gap-1.5">
              {IMAP_PRESETS.map((p) => (
                <button
                  key={p.provider}
                  type="button"
                  onClick={() => {
                    setBindPreset(p.provider);
                    setBindImapHost(p.imapHost);
                    setBindImapPort(String(p.imapPort));
                    setBindSmtpHost(p.smtpHost);
                    setBindSmtpPort(String(p.smtpPort));
                  }}
                  className="cursor-pointer rounded-full border-0 px-3 py-1 text-[11.5px] font-medium transition-colors"
                  style={{
                    background: bindPreset === p.provider ? "#18181B" : "#F4F4F5",
                    color: bindPreset === p.provider ? "#FFFFFF" : "#3F3F46",
                  }}
                >
                  {p.name}
                </button>
              ))}
            </div>

            <div className="mb-3 rounded-lg bg-[#FAFAFA] px-3 py-2 text-[11.5px] text-[#52525B]">
              {IMAP_PRESETS.find((p) => p.provider === bindPreset)?.hint}
            </div>

            <div className="flex flex-col gap-2.5">
              <div>
                <label className="mb-1 block text-[11.5px] font-medium text-[#3F3F46]">
                  邮箱地址
                </label>
                <input
                  value={bindEmail}
                  onChange={(e) => setBindEmail(e.target.value)}
                  placeholder="name@example.com"
                  className="w-full rounded-lg border border-[#E4E4E7] bg-white px-3 py-2 text-[12.5px] text-[#18181B] outline-none focus:border-[#18181B]"
                />
              </div>

              <div>
                <label className="mb-1 block text-[11.5px] font-medium text-[#3F3F46]">
                  应用专用密码 / 授权码
                </label>
                <input
                  type="password"
                  value={bindPassword}
                  onChange={(e) => setBindPassword(e.target.value)}
                  placeholder="16 位应用密码或邮箱授权码"
                  className="w-full rounded-lg border border-[#E4E4E7] bg-white px-3 py-2 text-[12.5px] text-[#18181B] outline-none focus:border-[#18181B]"
                />
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div className="col-span-2">
                  <label className="mb-1 block text-[11px] text-[#71717A]">IMAP 服务器</label>
                  <input
                    value={bindImapHost}
                    onChange={(e) => setBindImapHost(e.target.value)}
                    placeholder="imap.example.com"
                    className="w-full rounded-lg border border-[#E4E4E7] bg-[#FAFAFA] px-2.5 py-1.5 text-[12px] text-[#18181B] outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-[#71717A]">端口 (TLS)</label>
                  <input
                    value={bindImapPort}
                    onChange={(e) => setBindImapPort(e.target.value)}
                    className="w-full rounded-lg border border-[#E4E4E7] bg-[#FAFAFA] px-2.5 py-1.5 text-[12px] text-[#18181B] outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div className="col-span-2">
                  <label className="mb-1 block text-[11px] text-[#71717A]">SMTP 服务器</label>
                  <input
                    value={bindSmtpHost}
                    onChange={(e) => setBindSmtpHost(e.target.value)}
                    placeholder="smtp.example.com"
                    className="w-full rounded-lg border border-[#E4E4E7] bg-[#FAFAFA] px-2.5 py-1.5 text-[12px] text-[#18181B] outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-[#71717A]">端口 (SSL)</label>
                  <input
                    value={bindSmtpPort}
                    onChange={(e) => setBindSmtpPort(e.target.value)}
                    className="w-full rounded-lg border border-[#E4E4E7] bg-[#FAFAFA] px-2.5 py-1.5 text-[12px] text-[#18181B] outline-none"
                  />
                </div>
              </div>
            </div>

            {bindError && (
              <div className="mt-3 rounded-lg bg-[#FEF2F2] px-3 py-2 text-[11.5px] text-[#B91C1C]">
                {bindError}
              </div>
            )}

            {/* Existing bound IMAP accounts */}
            {boundAccounts.length > 0 && (
              <div className="mt-4 border-t border-[#F4F4F5] pt-3">
                <div className="mb-1.5 text-[11px] font-medium text-[#71717A]">
                  已直连的 IMAP 邮箱
                </div>
                <div className="flex flex-col gap-1.5">
                  {boundAccounts.map((acc) => (
                    <div
                      key={acc.id}
                      className="flex items-center justify-between rounded-lg bg-[#FAFAFA] px-2.5 py-1.5 text-[12px]"
                    >
                      <span className="truncate font-medium text-[#18181B]">{acc.email}</span>
                      <button
                        type="button"
                        onClick={() => void handleRemoveAccount(acc.id)}
                        className="cursor-pointer border-0 bg-transparent text-[11px] text-[#EF4444]"
                      >
                        解绑
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setBindModalOpen(false)}
                className="cursor-pointer rounded-full border-0 bg-[#F4F4F5] px-4 py-1.5 text-[12px] font-medium text-[#3F3F46]"
              >
                取消
              </button>
              <button
                type="button"
                disabled={bindLoading || !bindEmail.trim() || !bindPassword.trim()}
                onClick={() => void handleBindAccount()}
                className="tp-press inline-flex cursor-pointer items-center gap-1.5 rounded-full border-0 bg-[#18181B] px-4 py-1.5 text-[12px] font-medium text-white disabled:opacity-40"
              >
                {bindLoading && <Loader2 size={12} className="animate-spin" />}
                <span>{bindLoading ? "验证连接中…" : "验证并绑定"}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
