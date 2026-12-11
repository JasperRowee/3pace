import { BrandLogo } from "../studio/BrandLogo.tsx";
import { BrandWordmark } from "../../components/BrandWordmark.tsx";
import { BotAvatar, PersonAvatar } from "@3pace/ui";
import {
  ArrowDown,
  ArrowUp,
  Bell,
  Check,
  ChevronDown,
  ChevronUp,
  Code2,
  Download,
  Filter,
  ImagePlus,
  Loader2,
  Lock,
  Mail,
  Maximize2,
  MessageSquare,
  PanelLeft,
  PanelLeftOpen,
  PenLine,
  Plus,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  desktopApi,
  type InboxEmailThreadMessage,
  type InboxItemClient,
} from "../../lib/api.ts";
import { composioApi } from "../../lib/composio-api.ts";
import { Markdown } from "../../lib/markdown.tsx";
import { useAppState } from "../../state/AppStateContext.tsx";
import {
  PERSONAL_MAIL_DOMAINS,
  extractEmailAddressesFromText,
  extractRootDomain,
  isPlatformNotificationAddress,
  normalizePlatformSenderName,
  normalizeSubjectForGrouping,
  parseRecipientList,
  parseSender,
  resolveBrandSlugFromEmail,
  splitQuotedReplyPlainText,
} from "./mailHelpers.ts";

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
  read?: boolean;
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

interface MailSignatureRecord {
  accountKey: string;
  enabled: boolean;
  html: string;
  updatedAt: number;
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
  placeholder: string;
  hint: string;
  helpUrl?: string;
}> = [
  {
    provider: "gmail",
    name: "Gmail",
    imapHost: "imap.gmail.com",
    imapPort: 993,
    smtpHost: "smtp.gmail.com",
    smtpPort: 465,
    placeholder: "name@gmail.com",
    hint: "使用 Google 账号「应用专用密码」(16位)，免 OAuth 审核",
    helpUrl: "https://myaccount.google.com/apppasswords",
  },
  {
    provider: "outlook",
    name: "Outlook",
    imapHost: "outlook.office365.com",
    imapPort: 993,
    smtpHost: "smtp.office365.com",
    smtpPort: 587,
    placeholder: "name@outlook.com",
    hint: "支持 Outlook / Office 365 个人与企业账号",
    helpUrl: "https://account.live.com/proofs/manage/additional",
  },
  {
    provider: "icloud",
    name: "iCloud",
    imapHost: "imap.mail.me.com",
    imapPort: 993,
    smtpHost: "smtp.mail.me.com",
    smtpPort: 587,
    placeholder: "name@icloud.com",
    hint: "使用 Apple ID 生成的「App 专用密码」",
    helpUrl: "https://account.apple.com/account/manage",
  },
  {
    provider: "qq",
    name: "QQ 邮箱",
    imapHost: "imap.qq.com",
    imapPort: 993,
    smtpHost: "smtp.qq.com",
    smtpPort: 465,
    placeholder: "123456@qq.com",
    hint: "在 QQ 邮箱设置 → 账户中开启 IMAP 并获取 16 位授权码",
    helpUrl: "https://service.mail.qq.com/detail/0/75",
  },
  {
    provider: "163",
    name: "163 邮箱",
    imapHost: "imap.163.com",
    imapPort: 993,
    smtpHost: "smtp.163.com",
    smtpPort: 465,
    placeholder: "name@163.com",
    hint: "在 163 邮箱设置 → POP3/SMTP/IMAP 中获取授权密码",
    helpUrl: "https://help.mail.163.com/faqDetail.do?code=d7a5dc8471cd0c0e8b4b8f4f8e49998b374173cfe9171305fa1ce630d7f67ac2a5feb28b66796d3b",
  },
  {
    provider: "custom",
    name: "自定义",
    imapHost: "",
    imapPort: 993,
    smtpHost: "",
    smtpPort: 465,
    placeholder: "name@company.com",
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
  const senderName = normalizePlatformSenderName(email, parsed.name);
  const toRaw =
    item.emailTo ||
    (typeof meta.to === "string" ? meta.to : "") ||
    (typeof meta.emailTo === "string" ? meta.emailTo : "") ||
    "";
  const labelIds = Array.isArray(meta.labelIds)
    ? meta.labelIds.map((l) => String(l).toUpperCase())
    : [];
  const metaIsSent =
    Boolean(meta.isSent) ||
    labelIds.includes("SENT") ||
    String(meta.folder ?? "").toUpperCase() === "SENT";
  const subject =
    item.emailSubject ||
    (typeof meta.subject === "string" ? meta.subject : "") ||
    item.title ||
    "(无主题)";
  const rawBody = item.body || item.summary || item.syncedSummary || "";
  return {
    senderName,
    senderEmail: email,
    toRaw,
    metaIsSent,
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

function readImageFileAsDataUrl(file: File, maxWidth = 600): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.onload = () => {
      const rawDataUrl = String(reader.result || "");
      if (!rawDataUrl) {
        reject(new Error("图片内容为空"));
        return;
      }
      // Keep GIFs untouched to preserve animation
      if (file.type === "image/gif" || typeof Image === "undefined") {
        resolve(rawDataUrl);
        return;
      }
      const img = new Image();
      img.onload = () => {
        if (img.naturalWidth <= maxWidth) {
          resolve(rawDataUrl);
          return;
        }
        try {
          const scale = maxWidth / img.naturalWidth;
          const canvas = document.createElement("canvas");
          canvas.width = Math.round(img.naturalWidth * scale);
          canvas.height = Math.round(img.naturalHeight * scale);
          const ctx = canvas.getContext("2d");
          if (!ctx) {
            resolve(rawDataUrl);
            return;
          }
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          const outMime = file.type === "image/png" || file.type === "image/webp" ? file.type : "image/jpeg";
          resolve(canvas.toDataURL(outMime, 0.9));
        } catch {
          resolve(rawDataUrl);
        }
      };
      img.onerror = () => resolve(rawDataUrl);
      img.src = rawDataUrl;
    };
    reader.readAsDataURL(file);
  });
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

  const { mainText, quotedText } = splitQuotedReplyPlainText(cleanedPlain);

  if (!htmlDoc && fromEmail) {
    const synthesized = synthesizeSenderHtmlIfStructured(fromEmail, subject, plain);
    if (synthesized) {
      htmlDoc = synthesized;
      isNativeHtml = false;
    }
  }

  return { mainText, quotedText, htmlDoc, isNativeHtml };
}

const STREAM_PAGE_SIZE = 20;

/**
 * Fast O(1) preview snippet extractor for the left sidebar conversation list.
 * NEVER runs parseEmailBody or DOMParser on 200KB HTML strings.
 */
function getFastPreviewText(rawBody: string, summary?: string, subject?: string): string {
  const cleanSnippet = (input: string): string => {
    const slice = input.slice(0, 320);
    // If it starts with HTML/CSS boilerplate, bail so we fall back to subject
    if (/^\s*(?:<!doctype|<html|<head|<style|<meta|<table|body\s*\{)/i.test(slice)) {
      return "";
    }
    // If mixed plain+HTML starts within the slice, keep only the plain prefix
    const htmlIdx = slice.search(/<!doctype\s+html|<html[\s>]/i);
    const base = htmlIdx >= 0 ? slice.slice(0, htmlIdx) : slice;
    const stripped = base
      .replace(/<[^>]{1,120}>/g, " ")
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/\s+/g, " ")
      .trim();
    if (!stripped || stripped.length < 2) return "";
    return stripped.length > 120 ? `${stripped.slice(0, 120)}…` : stripped;
  };

  if (summary) {
    const s = cleanSnippet(summary);
    if (s) return s;
  }
  if (rawBody) {
    const b = cleanSnippet(rawBody);
    if (b) return b;
  }
  return (subject || "(无主题)").trim();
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
  rounded,
}: {
  email: string;
  name: string;
  avatarUrl?: string;
  size?: number;
  rounded?: number;
}) {
  const [faviconFailed, setFaviconFailed] = useState(false);
  const borderRadius = rounded ?? 999;
  const brandSlug = resolveBrandSlugFromEmail(email);
  if (brandSlug) {
    return (
      <span
        style={{
          width: size,
          height: size,
          borderRadius,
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
  const rootDomain = extractRootDomain(email);
  if (rootDomain && !PERSONAL_MAIL_DOMAINS.has(rootDomain) && !faviconFailed) {
    return (
      <span
        style={{
          width: size,
          height: size,
          borderRadius,
          background: "#FFFFFF",
          border: "1px solid rgba(15, 23, 42, 0.08)",
          boxShadow: "0 1px 2px rgba(15, 23, 42, 0.04)",
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          overflow: "hidden",
          flexShrink: 0,
        }}
      >
        <img
          src={`https://www.google.com/s2/favicons?domain=${encodeURIComponent(rootDomain)}&sz=64`}
          alt={name || rootDomain}
          width={Math.round(size * 0.58)}
          height={Math.round(size * 0.58)}
          style={{ objectFit: "contain", borderRadius: 4, display: "block" }}
          onError={() => setFaviconFailed(true)}
        />
      </span>
    );
  }
  const tone = AVATAR_TONES[hashSeed(email || name || "mail") % AVATAR_TONES.length]!;
  return (
    <span
      style={{
        width: size,
        height: size,
        borderRadius,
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
    <span
      aria-label="3pace"
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.26),
        background: "#0D0D0F",
        boxShadow: "0 2px 8px rgba(15, 23, 42, 0.16)",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
      }}
    >
      <BrandWordmark height={Math.max(8, Math.round(size * 0.2))} style={{ color: "#FFFFFF" }} />
    </span>
  );
}

type BotItem = NonNullable<ReturnType<typeof useAppState>["snapshot"]["bots"]>[number];

const COLLAPSED_HTML_HEIGHT = 400;
const COLLAPSE_THRESHOLD_HEIGHT = 440;

/** Auto-resizing sandboxed HTML bubble frame with proportional zoom, collapse/expand, and lazy-mounting */
const HtmlEmailBubbleFrame = memo(function HtmlEmailBubbleFrame({
  html,
  id,
  eager = false,
  collapsible = true,
  onHeightChange,
}: {
  html: string;
  id: string;
  eager?: boolean;
  collapsible?: boolean;
  onHeightChange?: () => void;
}) {
  const [height, setHeight] = useState(220);
  const [mounted, setMounted] = useState(eager);
  const [expanded, setExpanded] = useState(false);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const onHeightChangeRef = useRef(onHeightChange);
  onHeightChangeRef.current = onHeightChange;

  useEffect(() => {
    setExpanded(false);
  }, [id]);

  useEffect(() => {
    if (eager) {
      setMounted(true);
      return;
    }
    if (mounted) return;
    const el = hostRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setMounted(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setMounted(true);
          observer.disconnect();
        }
      },
      { rootMargin: "400px 0px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [eager, mounted]);

  useEffect(() => {
    if (!mounted) return;
    const onMsg = (e: MessageEvent) => {
      const d = e.data as { __mailFrameId?: string; height?: number } | null;
      if (d?.__mailFrameId === id && typeof d.height === "number" && d.height > 40) {
        const nextH = Math.min(6000, Math.max(110, Math.ceil(d.height) + 16));
        setHeight((prev) => (prev === nextH ? prev : nextH));
      }
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, [id, mounted]);

  useEffect(() => {
    if (!mounted) return;
    const raf = requestAnimationFrame(() => {
      onHeightChangeRef.current?.();
    });
    return () => cancelAnimationFrame(raf);
  }, [height, expanded, mounted]);

  const wrappedDoc = useMemo(() => {
    if (!mounted) return "";
    const resizer = `<style>html,body{margin:0!important;padding:12px 14px!important;background:#ffffff!important;box-sizing:border-box!important;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC",sans-serif!important;}img{max-width:100%!important;height:auto!important;}.tp-quote-toggle{display:inline-flex;align-items:center;gap:4px;margin:8px 0 4px;padding:2px 10px;border:none;border-radius:999px;background:#f4f4f5;color:#71717a;font-size:11px;font-weight:500;cursor:pointer;font-family:inherit;}.tp-quote-toggle:hover{background:#e4e4e7;color:#18181b;}</style><script>(function(){var lastSentH=0;var lastVw=0;var isMeasuring=false;var timerId=0;function collapseQuotes(){if(!document.body)return;var selectors=".gmail_quote,#divRplyFwdMsg,.OutlookMessageHeader,blockquote[type='cite']";var nodes=document.body.querySelectorAll(selectors);for(var i=0;i<nodes.length;i++){var q=nodes[i];if(q.getAttribute("data-tp-q"))continue;if(q.parentElement&&q.parentElement.closest&&q.parentElement.closest(selectors))continue;var txt=(q.textContent||"").trim();if(txt.length<20)continue;q.setAttribute("data-tp-q","1");q.style.display="none";var btn=document.createElement("button");btn.type="button";btn.className="tp-quote-toggle";btn.textContent="\u00b7\u00b7\u00b7 \u663e\u793a\u5f15\u7528\u5386\u53f2";(function(target,button){var open=false;button.addEventListener("click",function(){open=!open;target.style.display=open?"":"none";button.textContent=open?"\u6536\u8d77\u5f15\u7528\u5386\u53f2":"\u00b7\u00b7\u00b7 \u663e\u793a\u5f15\u7528\u5386\u53f2";measureAndSend(true);});})(q,btn);if(q.parentNode)q.parentNode.insertBefore(btn,q);}}function measureAndSend(force){var docEl=document.documentElement;var body=document.body;if(!body||!docEl)return;var vw=docEl.clientWidth||window.innerWidth||0;if(vw<=0)return;isMeasuring=true;body.style.zoom="1";var sw=Math.max(body.scrollWidth||0,docEl.scrollWidth||0);var zoom=sw>vw+2?Math.max(0.68,Math.min(1,vw/sw)):1;zoom=Math.round(zoom*1000)/1000;body.style.zoom=zoom<1?String(zoom):"";var fits=sw*zoom<=vw+2;docEl.style.overflowX=fits?"hidden":"auto";body.style.overflowX=fits?"hidden":"auto";var rawH=Math.max(body.scrollHeight||0,docEl.scrollHeight||0);var rectH=body.getBoundingClientRect?Math.ceil(body.getBoundingClientRect().height):0;var h=zoom<1?Math.max(rectH,Math.ceil(rawH*zoom)):Math.max(rawH,rectH);if(force||Math.abs(h-lastSentH)>2||Math.abs(vw-lastVw)>2){lastSentH=h;lastVw=vw;parent.postMessage({__mailFrameId:${JSON.stringify(id)},height:h},"*");}requestAnimationFrame(function(){isMeasuring=false;});}function schedule(force){if(isMeasuring)return;if(timerId)clearTimeout(timerId);timerId=setTimeout(function(){timerId=0;measureAndSend(Boolean(force));},40);}window.addEventListener("load",function(){collapseQuotes();measureAndSend(true);});window.addEventListener("resize",function(){schedule(false);});setTimeout(function(){collapseQuotes();measureAndSend(true);},80);setTimeout(function(){measureAndSend(false);},360);setTimeout(function(){measureAndSend(false);},1000);if(typeof ResizeObserver!=="undefined"){new ResizeObserver(function(){schedule(false);}).observe(document.documentElement);}})();</script>`;
    if (/<\/head>/i.test(html)) {
      return html.replace(/<\/head>/i, `${resizer}</head>`);
    }
    return `${resizer}${html}`;
  }, [html, id, mounted]);

  const isOverflowing = collapsible && height > COLLAPSE_THRESHOLD_HEIGHT;
  const effectiveHeight = isOverflowing && !expanded ? COLLAPSED_HTML_HEIGHT : height;

  return (
    <div ref={hostRef} style={{ width: "100%", minHeight: mounted ? undefined : 180 }}>
      {mounted ? (
        <>
          <div
            className="relative overflow-hidden"
            style={{
              height: effectiveHeight,
              transition: "height 160ms ease",
            }}
          >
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
              }}
            />
            {isOverflowing && !expanded && (
              <div
                className="pointer-events-none absolute inset-x-0 bottom-0 h-16"
                style={{
                  background:
                    "linear-gradient(to bottom, rgba(255, 255, 255, 0) 0%, rgba(255, 255, 255, 0.88) 65%, #ffffff 100%)",
                }}
              />
            )}
          </div>
          {isOverflowing && (
            <button
              type="button"
              onClick={() => {
                setExpanded((v) => !v);
                requestAnimationFrame(() => {
                  onHeightChangeRef.current?.();
                });
              }}
              className="flex w-full cursor-pointer items-center justify-center gap-1 border-0 bg-[#FAFAFA] py-1.5 text-[11.5px] font-medium text-[#52525B] transition-colors hover:bg-[#F4F4F5] hover:text-[#18181B]"
              style={{ borderTop: "0.5px solid rgba(15, 23, 42, 0.06)" }}
            >
              {expanded ? (
                <>
                  <ChevronUp size={13} />
                  <span>收起</span>
                </>
              ) : (
                <>
                  <ChevronDown size={13} />
                  <span>展开全文</span>
                </>
              )}
            </button>
          )}
        </>
      ) : (
        <div className="flex h-[180px] items-center justify-center bg-[#FAFAFA] text-[12px] text-[var(--ink-muted)]">
          正在加载 HTML 邮件原文…
        </div>
      )}
    </div>
  );
});

/** Memoized sidebar conversation row — 1:1 aligned with AppSidebar.tsx */
const MailConversationRow = memo(function MailConversationRow({
  conv,
  selected,
  unreadCount,
  onSelect,
}: {
  conv: SenderConversation;
  selected: boolean;
  unreadCount: number;
  onSelect: (key: string) => void;
}) {
  const key = conv.senderEmail.toLowerCase();
  const unread = unreadCount > 0;
  return (
    <button
      type="button"
      onClick={() => onSelect(key)}
      aria-current={selected ? "page" : undefined}
      className={`tp-row tp-press flex w-full items-center gap-3 px-2.5 py-2 text-left${selected ? " tp-is-active" : ""}`}
    >
      <MailSenderAvatar
        email={conv.senderEmail}
        name={conv.senderName}
        avatarUrl={conv.avatarUrl}
        size={40}
        rounded={12}
      />

      <span className="min-w-0 flex-1">
        <span
          className="block truncate"
          style={{
            fontSize: 14,
            fontWeight: unread ? 600 : 500,
            letterSpacing: "-0.01em",
            color: "var(--ink-primary)",
          }}
        >
          {conv.senderName || conv.senderEmail}
        </span>
        <span
          className="mt-0.5 block truncate"
          style={{ fontSize: 12.5, color: "var(--ink-tertiary)" }}
        >
          {conv.previewText}
        </span>
      </span>

      {unread ? (
        <span
          className="tp-tabular flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full px-1"
          style={{
            background: "var(--accent)",
            color: "var(--accent-ink)",
            fontSize: 10.5,
            fontWeight: 600,
          }}
        >
          {unreadCount > 99 ? "99+" : unreadCount}
        </span>
      ) : null}
    </button>
  );
});

/** Memoized Email Bubble — parses HTML/plain body once via useMemo */
const EmailBubbleItem = memo(function EmailBubbleItem({
  node,
  prevSubject,
  senderAvatarUrl,
  forcePlain,
  eagerHtml,
  onToggleForcePlain,
  onOpenReader,
  onHtmlHeightChange,
}: {
  node: Extract<StreamEntry, { kind: "email" }>;
  prevSubject: string | null;
  senderAvatarUrl?: string;
  forcePlain: boolean;
  eagerHtml: boolean;
  onToggleForcePlain: (id: string) => void;
  onOpenReader: (
    node: Extract<StreamEntry, { kind: "email" }>,
    htmlDoc: string | null,
    plainText: string,
  ) => void;
  onHtmlHeightChange: () => void;
}) {
  const [showQuoted, setShowQuoted] = useState(false);

  useEffect(() => {
    setShowQuoted(false);
  }, [node.id]);

  const parsed = useMemo(
    () => parseEmailBody(node.rawBody, node.rawHtml, node.fromEmail, node.subject),
    [node.rawBody, node.rawHtml, node.fromEmail, node.subject],
  );
  const hasHtml = Boolean(parsed.htmlDoc);
  const showHtml = hasHtml && !forcePlain;
  const fullPlainText = useMemo(
    () => [parsed.mainText, parsed.quotedText].filter(Boolean).join("\n\n"),
    [parsed.mainText, parsed.quotedText],
  );
  const showSubjectChip = Boolean(node.subject && node.subject !== prevSubject);

  if (node.isSent) {
    return (
      <div className="flex flex-col items-end gap-1">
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
          <div className="whitespace-pre-wrap break-words">{parsed.mainText || node.rawBody}</div>
          {parsed.quotedText && (
            <div className="mt-2">
              <button
                type="button"
                onClick={() => setShowQuoted((v) => !v)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-full border-0 bg-emerald-900/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-900/75 transition-colors hover:bg-emerald-900/15"
              >
                {showQuoted ? "收起引用历史" : "··· 显示引用历史"}
              </button>
              {showQuoted && (
                <div className="mt-2 border-l-2 border-emerald-900/20 pl-3 text-[12px] leading-[1.6] text-emerald-950/70 whitespace-pre-wrap break-words">
                  {parsed.quotedText}
                </div>
              )}
            </div>
          )}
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
    <div className="flex items-end gap-2.5">
      <div className="mb-0.5 shrink-0">
        <MailSenderAvatar
          email={node.fromEmail}
          name={node.fromName}
          avatarUrl={senderAvatarUrl}
          size={28}
        />
      </div>

      <div
        className="min-w-0 flex-1"
        style={{ maxWidth: showHtml ? "min(580px, 86%)" : "min(540px, 84%)" }}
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
          <div className="flex shrink-0 items-center gap-0.5">
            {hasHtml && (
              <button
                type="button"
                onClick={() => onToggleForcePlain(node.id)}
                className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full border-0 bg-transparent px-1.5 py-0.5 text-[10.5px] text-[var(--ink-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
              >
                <Code2 size={10.5} />
                <span>{showHtml ? "切纯文字" : "看原文"}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => onOpenReader(node, showHtml ? parsed.htmlDoc : null, fullPlainText || node.rawBody)}
              title="放大阅读邮件全文"
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full border-0 bg-transparent px-1.5 py-0.5 text-[10.5px] text-[var(--ink-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
            >
              <Maximize2 size={10.5} />
              <span>放大看</span>
            </button>
          </div>
        </div>

        <div
          className="overflow-hidden rounded-[16px] rounded-bl-[5px] bg-white"
          style={{
            border: "0.5px solid var(--edge-hairline)",
            boxShadow: "0 2px 10px rgba(15, 23, 42, 0.03)",
          }}
        >
          {showHtml && parsed.htmlDoc ? (
            <HtmlEmailBubbleFrame
              html={parsed.htmlDoc}
              id={node.id}
              eager={eagerHtml}
              onHeightChange={onHtmlHeightChange}
            />
          ) : (
            <div className="px-4 py-3 text-[13.5px] leading-[1.7] text-[var(--ink-primary)]">
              {parsed.mainText ? (
                <Markdown text={parsed.mainText} />
              ) : parsed.quotedText ? null : (
                <span className="text-[var(--ink-muted)]">（无正文内容）</span>
              )}
              {parsed.quotedText && (
                <div className={parsed.mainText ? "mt-2.5" : ""}>
                  <button
                    type="button"
                    onClick={() => setShowQuoted((v) => !v)}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-full border-0 bg-[#F4F4F5] px-2.5 py-0.5 text-[11px] font-medium text-[#71717A] transition-colors hover:bg-[#E4E4E7] hover:text-[#18181B]"
                  >
                    {showQuoted ? "收起引用历史" : "··· 显示引用历史"}
                  </button>
                  {showQuoted && (
                    <div className="mt-2 border-l-2 border-[#E4E4E7] pl-3 text-[12px] leading-[1.6] text-[var(--ink-muted)] whitespace-pre-wrap break-words">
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
            <span className="tp-tabular shrink-0">{formatTimeShort(node.timestampMs)}</span>
          </div>
        </div>
      </div>
    </div>
  );
});

/** Memoized Internal @Bot Collaboration / AI Draft Bubble */
const CollabBubbleItem = memo(function CollabBubbleItem({
  entry,
  botObj,
  draftEdit,
  isSendingDraft,
  allAccountOptions,
  onUpdateDraftEdit,
  onSendDraft,
}: {
  entry: CollabEntry;
  botObj: BotItem | null;
  draftEdit?: { subject: string; body: string; fromAccount: string };
  isSendingDraft: boolean;
  allAccountOptions: Array<{ key: string; label: string }>;
  onUpdateDraftEdit: (
    entryId: string,
    next: { subject: string; body: string; fromAccount: string },
  ) => void;
  onSendDraft: (entry: CollabEntry) => void;
}) {
  if (entry.kind === "user_note") {
    return (
      <div className="flex flex-col items-end gap-1">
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

  if (entry.kind === "bot_draft" && entry.draft) {
    const edited = draftEdit ?? {
      subject: entry.draft.subject,
      body: entry.draft.body,
      fromAccount: entry.draft.fromAccount,
    };

    return (
      <div className="flex items-start gap-2.5">
        <div className="mt-0.5 shrink-0">
          {botObj ? <BotAvatar bot={botObj} size={28} state="idle" /> : <ThreePaceSystemMark size={28} />}
        </div>
        <div className="min-w-0 max-w-[650px] flex-1">
          <div className="mb-1 flex items-center gap-1.5 px-1">
            <span className="text-[11.5px] font-semibold text-[#18181B]">
              {entry.botName || botObj?.name || "个人助理"}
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
                      onUpdateDraftEdit(entry.id, { ...edited, fromAccount: e.target.value })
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
                    onUpdateDraftEdit(entry.id, { ...edited, subject: e.target.value })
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
                  onUpdateDraftEdit(entry.id, { ...edited, body: e.target.value })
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
                disabled={isSendingDraft || !edited.body.trim()}
                onClick={() => onSendDraft(entry)}
                className="tp-press inline-flex cursor-pointer items-center gap-1.5 rounded-full border-0 px-3.5 py-1.5 text-[12px] font-medium text-white transition-colors"
                style={{
                  background: isSendingDraft ? "#71717A" : "#18181B",
                }}
              >
                {isSendingDraft ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : (
                  <Send size={11.5} />
                )}
                <span>{isSendingDraft ? "发送中…" : "一键发送邮件"}</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex items-start gap-2.5">
      <div className="mt-0.5 shrink-0">
        {botObj ? <BotAvatar bot={botObj} size={28} state="idle" /> : <ThreePaceSystemMark size={28} />}
      </div>
      <div className="min-w-0 max-w-[640px] flex-1">
        <div className="mb-1 flex items-center gap-1.5 px-1">
          <span className="text-[11.5px] font-semibold text-[#18181B]">
            {entry.botName || botObj?.name || "个人助理"}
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
});

/** Isolated Composer so keystrokes NEVER re-render the sidebar or message stream */
const MailComposer = memo(function MailComposer({
  selectedKey,
  isSystemChannel,
  senderEmail,
  defaultSubject,
  defaultAccountKey,
  allAccountOptions,
  availableBots,
  defaultBot,
  sending,
  sendFeedback,
  onSubmit,
}: {
  selectedKey: string;
  isSystemChannel: boolean;
  senderEmail?: string;
  defaultSubject: string;
  defaultAccountKey: string;
  allAccountOptions: Array<{ key: string; label: string }>;
  availableBots: BotItem[];
  defaultBot: BotItem | null;
  sending: boolean;
  sendFeedback: { ok: boolean; text: string } | null;
  onSubmit: (payload: {
    text: string;
    mode: "collab" | "direct_mail";
    forceDraft: boolean;
    botId: string;
    sendAccount: string;
    subject: string;
  }) => Promise<boolean>;
}) {
  const [composerMode, setComposerMode] = useState<"collab" | "direct_mail">("collab");
  const [composerText, setComposerText] = useState("");
  const [selectedBotId, setSelectedBotId] = useState("");
  const [mentionOpen, setMentionOpen] = useState(false);
  const [customSubject, setCustomSubject] = useState(defaultSubject);
  const [selectedSendAccount, setSelectedSendAccount] = useState(defaultAccountKey);
  const [showSubjectRow, setShowSubjectRow] = useState(false);

  const activeBot = useMemo(
    () => availableBots.find((b) => b.id === selectedBotId) ?? defaultBot,
    [availableBots, selectedBotId, defaultBot],
  );

  // Reset safe mode + defaults whenever switching conversation
  useEffect(() => {
    setComposerMode("collab");
    setMentionOpen(false);
    setShowSubjectRow(false);
    setCustomSubject(defaultSubject);
    setSelectedSendAccount(defaultAccountKey);
  }, [selectedKey, defaultSubject, defaultAccountKey]);

  const triggerSend = useCallback(
    async (forceDraft = false) => {
      const text = composerText.trim();
      if (sending || (!text && !forceDraft)) return;
      const ok = await onSubmit({
        text,
        mode: isSystemChannel ? "collab" : composerMode,
        forceDraft,
        botId: activeBot?.id ?? "",
        sendAccount: selectedSendAccount,
        subject: customSubject,
      });
      if (ok) {
        setComposerText("");
        setMentionOpen(false);
      }
    },
    [
      composerText,
      sending,
      onSubmit,
      isSystemChannel,
      composerMode,
      activeBot,
      selectedSendAccount,
      customSubject,
    ],
  );

  if (isSystemChannel) {
    return (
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
                  void triggerSend(false);
                }
              }}
              placeholder={`在系统通知流里 @${activeBot?.name ?? "个人助理"} 讨论或安排处理…（仅内部聊天，无外部回复）`}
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
                  <span>@ {activeBot?.name ?? "个人助理"}</span>
                </button>
                <span className="text-[11px] text-[var(--ink-muted)]">
                  系统通知区仅限内部协作
                </span>
              </div>

              <button
                type="button"
                disabled={sending || !composerText.trim()}
                onClick={() => void triggerSend(false)}
                title="发送内部消息"
                className="tp-press inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border-0 transition-colors"
                style={{
                  background: sending || !composerText.trim() ? "#e4e4e7" : "#18181b",
                  color: sending || !composerText.trim() ? "#a1a1aa" : "#ffffff",
                }}
              >
                {sending ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <ArrowUp size={15} strokeWidth={2.2} />
                )}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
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
                void triggerSend(false);
              }
            }}
            placeholder={
              composerMode === "collab"
                ? `@${activeBot?.name ?? "个人助理"} 讨论这封邮件，或让他帮你拟回复草稿…（仅内部协作，不会发给 ${senderEmail ?? ""}）`
                : `直接回复邮件给 ${senderEmail ?? ""}…`
            }
            className="w-full resize-none border-0 bg-transparent text-[13.5px] leading-[1.6] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
          />

          <div className="mt-1.5 flex items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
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
                      composerMode === "collab" ? "0 1px 2px rgba(15, 23, 42, 0.08)" : "none",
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
                    @ {activeBot?.name ?? "个人助理"}
                  </button>
                  <button
                    type="button"
                    disabled={sending}
                    onClick={() => void triggerSend(true)}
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
              onClick={() => void triggerSend(false)}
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
  );
});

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
  const [composioEmails, setComposioEmails] = useState<string[]>([]);
  const [imapMessages, setImapMessages] = useState<ImapEmailMessage[]>([]);
  const [collabEntries, setCollabEntries] = useState<CollabEntry[]>([]);
  const [signatures, setSignatures] = useState<MailSignatureRecord[]>([]);

  // Floating Top Pill hover-expansion & account dropdown state
  const [pillHovered, setPillHovered] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const pillCloseTimerRef = useRef<number | null>(null);
  const pillRef = useRef<HTMLDivElement | null>(null);
  const accountMenuRef = useRef<HTMLDivElement | null>(null);

  const pillExpanded = pillHovered || accountMenuOpen;

  const handlePillMouseEnter = useCallback(() => {
    if (pillCloseTimerRef.current !== null) {
      window.clearTimeout(pillCloseTimerRef.current);
      pillCloseTimerRef.current = null;
    }
    setPillHovered(true);
  }, []);

  const handlePillMouseLeave = useCallback(() => {
    if (pillCloseTimerRef.current !== null) {
      window.clearTimeout(pillCloseTimerRef.current);
    }
    pillCloseTimerRef.current = window.setTimeout(() => {
      pillCloseTimerRef.current = null;
      setPillHovered(false);
    }, 180);
  }, []);

  useEffect(() => {
    return () => {
      if (pillCloseTimerRef.current !== null) {
        window.clearTimeout(pillCloseTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!accountMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (accountMenuRef.current?.contains(target) || pillRef.current?.contains(target)) {
        return;
      }
      setAccountMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setAccountMenuOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [accountMenuOpen]);

  // Email Signature Editor Modal state
  const [sigModalOpen, setSigModalOpen] = useState(false);
  const [sigAccountKey, setSigAccountKey] = useState<string>("default");
  const [sigEnabled, setSigEnabled] = useState<boolean>(true);
  const [sigHtml, setSigHtml] = useState<string>("");
  const [sigSaving, setSigSaving] = useState<boolean>(false);
  const [sigSavedNotice, setSigSavedNotice] = useState<string | null>(null);
  const [sigError, setSigError] = useState<string | null>(null);
  const sigEditorRef = useRef<HTMLDivElement | null>(null);
  const sigFileInputRef = useRef<HTMLInputElement | null>(null);

  // Bind Mailbox Modal state
  const [bindModalOpen, setBindModalOpen] = useState(false);
  const [bindPreset, setBindPreset] = useState<BoundImapAccount["provider"]>("gmail");
  const [bindEmail, setBindEmail] = useState("");
  const [bindPassword, setBindPassword] = useState("");
  const [bindLabel, setBindLabel] = useState("");
  const [bindImapHost, setBindImapHost] = useState("imap.gmail.com");
  const [bindImapPort, setBindImapPort] = useState("993");
  const [bindSmtpHost, setBindSmtpHost] = useState("smtp.gmail.com");
  const [bindSmtpPort, setBindSmtpPort] = useState("465");
  const [bindAdvancedOpen, setBindAdvancedOpen] = useState(false);
  const [bindLoading, setBindLoading] = useState(false);
  const [bindError, setBindError] = useState<string | null>(null);

  // Fetched Gmail threads per inboxItemId
  const [threadsByItem, setThreadsByItem] = useState<
    Record<string, { loading: boolean; messages: InboxEmailThreadMessage[] }>
  >({});
  const fetchedItemIdsRef = useRef<Set<string>>(new Set());

  // Per-bubble UI state
  const [forcePlainByBubble, setForcePlainByBubble] = useState<Record<string, boolean>>({});
  const [readerModal, setReaderModal] = useState<{
    id: string;
    subject: string;
    fromName: string;
    fromEmail: string;
    accountLabel: string;
    timestampMs: number;
    htmlDoc: string | null;
    plainText: string;
    avatarUrl?: string;
  } | null>(null);
  const markingReadIdsRef = useRef<Set<string>>(new Set());

  // Editable draft bubble local overrides + sending state
  const [draftEdits, setDraftEdits] = useState<
    Record<string, { subject: string; body: string; fromAccount: string }>
  >({});
  const [sendingDraftId, setSendingDraftId] = useState<string | null>(null);

  // Stream pagination / windowing (resets to 20 on conversation switch)
  const [visibleCount, setVisibleCount] = useState<number>(STREAM_PAGE_SIZE);

  // Composer send status (typing state is isolated in MailComposer!)
  const [sending, setSending] = useState(false);
  const [sendFeedback, setSendFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  // Rock-solid scroll pinning refs (prevents HTML iframe expansion from stranding viewport)
  const rootRef = useRef<HTMLDivElement | null>(null);
  const streamScrollRef = useRef<HTMLDivElement | null>(null);
  const streamContentRef = useRef<HTMLDivElement | null>(null);
  const pinnedToBottomRef = useRef<boolean>(true);
  const isProgrammaticScrollRef = useRef<boolean>(false);
  const smoothScrollTimerRef = useRef<number | null>(null);
  const pendingPrependScrollRef = useRef<{ prevScrollHeight: number; prevScrollTop: number } | null>(null);
  const [showJumpToBottom, setShowJumpToBottom] = useState(false);

  const scrollToBottomImmediate = useCallback(() => {
    const el = streamScrollRef.current;
    if (!el) return;
    isProgrammaticScrollRef.current = true;
    el.scrollTop = el.scrollHeight;
    setShowJumpToBottom(false);
    requestAnimationFrame(() => {
      isProgrammaticScrollRef.current = false;
    });
  }, []);

  const handleJumpToBottom = useCallback(() => {
    const el = streamScrollRef.current;
    if (!el) return;
    pinnedToBottomRef.current = true;
    setShowJumpToBottom(false);
    isProgrammaticScrollRef.current = true;
    if (smoothScrollTimerRef.current !== null) {
      window.clearTimeout(smoothScrollTimerRef.current);
    }
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    smoothScrollTimerRef.current = window.setTimeout(() => {
      isProgrammaticScrollRef.current = false;
      smoothScrollTimerRef.current = null;
    }, 450);
  }, []);

  useEffect(() => {
    return () => {
      if (smoothScrollTimerRef.current !== null) {
        window.clearTimeout(smoothScrollTimerRef.current);
      }
    };
  }, []);

  const handleStreamScroll = useCallback(() => {
    if (isProgrammaticScrollRef.current) return;
    const el = streamScrollRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    pinnedToBottomRef.current = distFromBottom < 80;
    setShowJumpToBottom(distFromBottom > 220);
  }, []);

  const handleHtmlHeightChange = useCallback(() => {
    if (pinnedToBottomRef.current) {
      scrollToBottomImmediate();
    }
  }, [scrollToBottomImmediate]);

  const handleToggleForcePlain = useCallback((id: string) => {
    setForcePlainByBubble((p) => ({ ...p, [id]: !p[id] }));
  }, []);

  const handleOpenReader = useCallback(
    (
      node: Extract<StreamEntry, { kind: "email" }>,
      htmlDoc: string | null,
      plainText: string,
    ) => {
      setReaderModal({
        id: node.id,
        subject: node.subject,
        fromName: node.fromName,
        fromEmail: node.fromEmail,
        accountLabel: node.accountLabel,
        timestampMs: node.timestampMs,
        htmlDoc,
        plainText,
        avatarUrl: activeConvRef.current?.avatarUrl,
      });
    },
    [],
  );

  useEffect(() => {
    if (!readerModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setReaderModal(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [readerModal]);

  const handleUpdateDraftEdit = useCallback(
    (entryId: string, next: { subject: string; body: string; fromAccount: string }) => {
      setDraftEdits((p) => ({ ...p, [entryId]: next }));
    },
    [],
  );

  // Real 3pace bots for @mention
  const availableBots = useMemo(() => snapshot.bots ?? [], [snapshot.bots]);
  const defaultBot = useMemo(
    () =>
      (snapshot.me.assistantBotId
        ? availableBots.find((b) => b.id === snapshot.me.assistantBotId)
        : null) ??
      availableBots.find((b) => !b.isRemoteFriendBot) ??
      availableBots[0] ??
      null,
    [availableBots, snapshot.me.assistantBotId],
  );

  // Load mail-hub backend state (accounts, imap messages, collab entries, signatures)
  const loadHubState = useCallback(async () => {
    try {
      const [accRes, msgRes, colRes, sigRes, compRes] = await Promise.all([
        fetch(mailApiUrl("/api/mail-hub/accounts")).then((r) => r.json()),
        fetch(mailApiUrl("/api/mail-hub/messages")).then((r) => r.json()),
        fetch(mailApiUrl("/api/mail-hub/collab")).then((r) => r.json()),
        fetch(mailApiUrl("/api/mail-hub/signatures")).then((r) => r.json()).catch(() => null),
        composioApi.fetchStatus().catch(() => null),
      ]);
      if (accRes?.ok) setBoundAccounts(accRes.accounts ?? []);
      if (msgRes?.ok) setImapMessages(msgRes.messages ?? []);
      if (colRes?.ok) setCollabEntries(colRes.entries ?? []);
      if (sigRes?.ok && Array.isArray(sigRes.signatures)) setSignatures(sigRes.signatures);
      if (compRes?.ok && Array.isArray(compRes.apps)) {
        const found = new Set<string>();
        for (const app of compRes.apps) {
          for (const acc of app.accounts ?? []) {
            const rec = acc as unknown as Record<string, unknown>;
            for (const candidate of [acc.alias, acc.id, rec.email, rec.label, rec.accountEmail]) {
              for (const em of extractEmailAddressesFromText(candidate)) {
                found.add(em);
              }
            }
          }
        }
        setComposioEmails(Array.from(found));
      }
    } catch {
      // ignore transient network errors
    }
  }, []);

  useEffect(() => {
    void loadHubState();
  }, [loadHubState]);

  // 30-second Hosted Mailbox auto-sync (paused when document or keep-alive tab is hidden)
  useEffect(() => {
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      if (rootRef.current && rootRef.current.offsetParent === null) return;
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

  // Collect all of the user's own email addresses (native mail accounts, Composio/Gmail, me profile, sent headers)
  const selfEmailSet = useMemo<Set<string>>(() => {
    const set = new Set<string>();
    const addEmail = (raw: unknown) => {
      for (const em of extractEmailAddressesFromText(raw)) {
        set.add(em);
      }
    };

    // 1. Bound IMAP/SMTP accounts
    for (const acc of boundAccounts) {
      addEmail(acc.email);
      addEmail(acc.label);
    }

    // 2. Connected Composio/Gmail accounts
    for (const em of composioEmails) {
      addEmail(em);
    }

    // 3. Any email on snapshot.me
    const meRec = snapshot.me as unknown as Record<string, unknown>;
    addEmail(meRec?.email);
    addEmail(meRec?.name);
    if (Array.isArray(meRec?.emails)) {
      for (const e of meRec.emails) addEmail(e);
    }

    // 4. IMAP messages accountEmail & explicitly sent messages
    for (const msg of imapMessages) {
      addEmail(msg.accountEmail);
      if (msg.isSent) addEmail(msg.fromEmail);
    }

    // 5. Fetched Gmail thread messages marked as sent
    for (const entry of Object.values(threadsByItem)) {
      for (const msg of entry.messages) {
        if (msg.isSent) addEmail(parseSender(msg.from).email);
      }
    }

    // 6. Sent collab drafts
    for (const entry of collabEntries) {
      if (entry.draft?.fromAccount) addEmail(entry.draft.fromAccount);
    }

    // 7. Inbox metadata account/owner emails + sent items + multi-sender recipient heuristic
    const rawInbox = ((snapshot.inbox ?? []) as ExtendedInboxItem[]).filter(
      (item) => isEmailItem(item) && !optimisticDeleted[item.id],
    );
    const sendersByRecipient = new Map<string, Set<string>>();
    for (const item of rawInbox) {
      const meta = (item.metadata ?? {}) as Record<string, unknown>;
      addEmail(meta.accountEmail);
      addEmail(meta.ownerEmail);
      addEmail(meta.userEmail);
      addEmail(meta.meEmail);
      const info = extractEmailInfo(item);
      if (info.metaIsSent) {
        addEmail(info.senderEmail);
      } else if (info.toRaw && info.senderEmail.includes("@")) {
        const fromLower = info.senderEmail.toLowerCase();
        for (const rec of parseRecipientList(info.toRaw)) {
          const toLower = rec.email.toLowerCase();
          if (toLower !== fromLower && !isPlatformNotificationAddress(toLower)) {
            let senders = sendersByRecipient.get(toLower);
            if (!senders) {
              senders = new Set<string>();
              sendersByRecipient.set(toLower, senders);
            }
            senders.add(fromLower);
          }
        }
      }
    }
    for (const [recipient, senders] of sendersByRecipient.entries()) {
      if (senders.size >= 2) {
        set.add(recipient);
      }
    }

    return set;
  }, [boundAccounts, composioEmails, snapshot.me, snapshot.inbox, imapMessages, threadsByItem, collabEntries, optimisticDeleted]);

  // All hosted email conversations (merging 3pace Gmail + bound IMAP accounts) grouped by counterpart
  const conversations = useMemo<SenderConversation[]>(() => {
    const map = new Map<string, SenderConversation>();
    const subjectToConvKey = new Map<string, { key: string; ts: number }>();

    const recordSubjectKey = (subject: string, key: string, ts: number) => {
      const norm = normalizeSubjectForGrouping(subject);
      if (!norm) return;
      const prev = subjectToConvKey.get(norm);
      if (!prev || ts >= prev.ts) {
        subjectToConvKey.set(norm, { key, ts });
      }
    };

    const rawInbox = ((snapshot.inbox ?? []) as ExtendedInboxItem[]).filter(
      (item) => isEmailItem(item) && !optimisticDeleted[item.id],
    );

    const selfSentInbox: Array<{ item: ExtendedInboxItem; info: ReturnType<typeof extractEmailInfo> }> = [];
    const selfSentImap: ImapEmailMessage[] = [];

    // Pass 1A: Received (non-self) 3pace Gmail inbox items
    for (const item of rawInbox) {
      const info = extractEmailInfo(item);
      const fromLower = info.senderEmail.toLowerCase();
      const isSelfSent = info.metaIsSent || selfEmailSet.has(fromLower);
      if (isSelfSent) {
        selfSentInbox.push({ item, info });
        continue;
      }
      const key = fromLower;
      const isUnread = !item.read;
      const ts = item.createdAt ?? 0;
      const existing = map.get(key);
      if (existing) {
        existing.items.push(item);
        if (isUnread) existing.unreadCount += 1;
        if (!existing.avatarUrl && item.fromAvatarUrl) {
          existing.avatarUrl = item.fromAvatarUrl;
        }
      } else {
        map.set(key, {
          senderEmail: info.senderEmail,
          senderName: info.senderName,
          avatarUrl: item.fromAvatarUrl ?? undefined,
          accountKey: "gmail",
          accountLabel: "Gmail",
          items: [item],
          imapMessages: [],
          latestTimestampMs: ts,
          latestSubject: info.subject,
          latestBody: info.rawBody,
          unreadCount: isUnread ? 1 : 0,
          previewText: "",
        });
      }
      recordSubjectKey(info.subject, key, ts);
    }

    // Pass 1B: Received (non-self) Direct IMAP synced messages
    for (const msg of imapMessages) {
      const fromLower = (msg.fromEmail || "").trim().toLowerCase();
      const isSelfSent = msg.isSent || selfEmailSet.has(fromLower);
      if (isSelfSent) {
        selfSentImap.push(msg);
        continue;
      }
      const key = fromLower || "unknown";
      const displayName = normalizePlatformSenderName(msg.fromEmail, msg.fromName);
      const isImapUnread = !msg.read;
      const existing = map.get(key);
      if (existing) {
        existing.imapMessages.push(msg);
        if (isImapUnread) existing.unreadCount += 1;
      } else {
        map.set(key, {
          senderEmail: msg.fromEmail,
          senderName: displayName,
          accountKey: msg.accountId,
          accountLabel: msg.accountEmail,
          items: [],
          imapMessages: [msg],
          latestTimestampMs: msg.timestampMs,
          latestSubject: msg.subject,
          latestBody: msg.plainBody || msg.htmlBody,
          unreadCount: isImapUnread ? 1 : 0,
          previewText: "",
        });
      }
      recordSubjectKey(msg.subject, key, msg.timestampMs);
    }

    const resolveCounterpartForSent = (
      subject: string,
      toRaw: string,
    ): { key: string; email: string; name: string } | null => {
      const norm = normalizeSubjectForGrouping(subject);
      if (norm) {
        const matched = subjectToConvKey.get(norm);
        if (matched && map.has(matched.key)) {
          const conv = map.get(matched.key)!;
          return { key: matched.key, email: conv.senderEmail, name: conv.senderName };
        }
      }
      const recipients = parseRecipientList(toRaw);
      const externalRecipient = recipients.find((r) => !selfEmailSet.has(r.email.toLowerCase()));
      if (externalRecipient) {
        const key = externalRecipient.email.toLowerCase();
        return {
          key,
          email: externalRecipient.email,
          name: normalizePlatformSenderName(externalRecipient.email, externalRecipient.name),
        };
      }
      return null;
    };

    // Pass 2A: Self-sent 3pace Gmail items (NEVER create a self-conversation)
    for (const { item, info } of selfSentInbox) {
      const target = resolveCounterpartForSent(info.subject, info.toRaw);
      if (!target || selfEmailSet.has(target.key)) continue;
      const existing = map.get(target.key);
      if (existing) {
        existing.items.push(item);
      } else {
        map.set(target.key, {
          senderEmail: target.email,
          senderName: target.name,
          accountKey: "gmail",
          accountLabel: "Gmail",
          items: [item],
          imapMessages: [],
          latestTimestampMs: item.createdAt ?? 0,
          latestSubject: info.subject,
          latestBody: info.rawBody,
          unreadCount: 0,
          previewText: "",
        });
        recordSubjectKey(info.subject, target.key, item.createdAt ?? 0);
      }
    }

    // Pass 2B: Self-sent IMAP messages (NEVER create a self-conversation)
    for (const msg of selfSentImap) {
      const target = resolveCounterpartForSent(msg.subject, msg.to);
      if (!target || selfEmailSet.has(target.key)) continue;
      const existing = map.get(target.key);
      if (existing) {
        existing.imapMessages.push(msg);
      } else {
        map.set(target.key, {
          senderEmail: target.email,
          senderName: target.name,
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
        recordSubjectKey(msg.subject, target.key, msg.timestampMs);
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
        conv.previewText = getFastPreviewText(
          latestImap.plainBody || latestImap.htmlBody,
          undefined,
          latestImap.subject,
        );
      } else if (latestInbox) {
        const info = extractEmailInfo(latestInbox);
        conv.latestTimestampMs = inboxTs;
        conv.latestSubject = info.subject;
        conv.latestBody = info.rawBody;
        conv.previewText = getFastPreviewText(
          info.rawBody,
          latestInbox.summary || latestInbox.syncedSummary,
          info.subject,
        );
      }
      return conv;
    });

    list.sort((a, b) => b.latestTimestampMs - a.latestTimestampMs);
    return list;
  }, [snapshot.inbox, imapMessages, optimisticDeleted, selfEmailSet]);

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

  const [fullBodiesById, setFullBodiesById] = useState<Record<string, string>>({});
  const fullBodyFetchedRef = useRef<Set<string>>(new Set());

  const activeConvRef = useRef<SenderConversation | null>(null);
  activeConvRef.current = activeConversation;

  useEffect(() => {
    setSendFeedback(null);
    setVisibleCount(STREAM_PAGE_SIZE);
  }, [selectedKey]);

  useEffect(() => {
    if (!activeConversation || selectedKey === "3pace-system") return;
    void loadThreadsForConv(activeConversation);
  }, [selectedKey, activeConversation, loadThreadsForConv]);

  // Lazily fetch full untruncated email bodies for items in the active conversation
  useEffect(() => {
    if (!activeConversation) return;
    const missingIds = activeConversation.items
      .map((item) => item.id)
      .filter((id) => !(id in fullBodiesById) && !fullBodyFetchedRef.current.has(id));
    if (missingIds.length === 0) return;

    const batch = missingIds.slice(0, 60);
    batch.forEach((id) => fullBodyFetchedRef.current.add(id));
    void fetch(`${MAIL_API_ORIGIN}/api/inbox/bodies`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: batch }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { ok?: boolean; bodies?: Record<string, string> } | null) => {
        if (!data?.bodies) return;
        const incoming = data.bodies;
        if (Object.keys(incoming).length === 0) return;
        setFullBodiesById((prev) => ({ ...prev, ...incoming }));
      })
      .catch(() => {
        batch.forEach((id) => fullBodyFetchedRef.current.delete(id));
      });
  }, [activeConversation, fullBodiesById]);

  // Mark unread items as read immediately when viewing a conversation OR 3pace-system
  useEffect(() => {
    const inFlight = markingReadIdsRef.current;

    if (selectedKey === "3pace-system") {
      const unreadSystemIds = systemNotifications
        .filter((i) => !i.read && !optimisticRead[i.id] && !inFlight.has(i.id))
        .map((i) => i.id);
      if (unreadSystemIds.length === 0) return;

      unreadSystemIds.forEach((id) => inFlight.add(id));
      setOptimisticRead((p) => {
        const next = { ...p };
        unreadSystemIds.forEach((id) => {
          next[id] = true;
        });
        return next;
      });
      void desktopApi
        .markInboxRead({ ids: unreadSystemIds })
        .then((ok) => {
          if (ok) void refreshSnapshot();
        })
        .finally(() => {
          unreadSystemIds.forEach((id) => inFlight.delete(id));
        });
      return;
    }

    if (!activeConversation) return;

    const unreadInboxIds = activeConversation.items
      .filter((i) => !i.read && !optimisticRead[i.id] && !inFlight.has(i.id))
      .map((i) => i.id);
    if (unreadInboxIds.length > 0) {
      unreadInboxIds.forEach((id) => inFlight.add(id));
      setOptimisticRead((p) => {
        const next = { ...p };
        unreadInboxIds.forEach((id) => {
          next[id] = true;
        });
        return next;
      });
      void desktopApi
        .markInboxRead({ ids: unreadInboxIds })
        .then((ok) => {
          if (ok) void refreshSnapshot();
        })
        .finally(() => {
          unreadInboxIds.forEach((id) => inFlight.delete(id));
        });
    }

    const unreadImapIds = activeConversation.imapMessages
      .filter((m) => !m.isSent && !m.read && !optimisticRead[m.id] && !inFlight.has(m.id))
      .map((m) => m.id);
    if (unreadImapIds.length > 0) {
      const imapIdSet = new Set(unreadImapIds);
      unreadImapIds.forEach((id) => inFlight.add(id));
      setOptimisticRead((p) => {
        const next = { ...p };
        unreadImapIds.forEach((id) => {
          next[id] = true;
        });
        return next;
      });
      setImapMessages((prev) =>
        prev.map((m) => (imapIdSet.has(m.id) ? { ...m, read: true } : m)),
      );
      void fetch(mailApiUrl("/api/mail-hub/messages/mark-read"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: unreadImapIds }),
      })
        .catch(() => null)
        .finally(() => {
          unreadImapIds.forEach((id) => inFlight.delete(id));
        });
    }
  }, [selectedKey, activeConversation, systemNotifications, optimisticRead, refreshSnapshot]);

  // Build unified chronological stream (Emails + Internal @Bot Collab / AI Drafts)
  const unifiedStream = useMemo<StreamEntry[]>(() => {
    if (!activeConversation) return [];
    const seen = new Set<string>();
    const list: StreamEntry[] = [];

    // 1. 3pace Gmail items
    const orderedItems = [...activeConversation.items].reverse();
    for (const item of orderedItems) {
      const fullBody = fullBodiesById[item.id];
      const info = extractEmailInfo(fullBody !== undefined ? { ...item, body: fullBody } : item);
      const threadMsgs = threadsByItem[item.id]?.messages ?? [];
      if (threadMsgs.length > 0) {
        for (const msg of threadMsgs) {
          const dedupeKey = msg.id || `${item.id}_${msg.timestampMs}_${(msg.body || "").slice(0, 40)}`;
          if (seen.has(dedupeKey)) continue;
          seen.add(dedupeKey);
          const parsedFrom = parseSender(msg.from || info.senderEmail);
          const resolvedEmail = (parsedFrom.email || info.senderEmail).trim();
          const resolvedName = normalizePlatformSenderName(
            resolvedEmail,
            parsedFrom.name || info.senderName,
          );
          const effectiveIsSent =
            Boolean(msg.isSent) || selfEmailSet.has(resolvedEmail.toLowerCase());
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
            isSent: effectiveIsSent,
            fromEmail: resolvedEmail,
            fromName: resolvedName,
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
        const effectiveIsSent =
          info.metaIsSent || selfEmailSet.has(info.senderEmail.toLowerCase());
        list.push({
          kind: "email",
          id: key,
          inboxItemId: item.id,
          isSent: effectiveIsSent,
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
      const effectiveIsSent =
        Boolean(msg.isSent) || selfEmailSet.has((msg.fromEmail || "").trim().toLowerCase());
      list.push({
        kind: "email",
        id: msg.id,
        isSent: effectiveIsSent,
        fromEmail: msg.fromEmail,
        fromName: normalizePlatformSenderName(msg.fromEmail, msg.fromName),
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
  }, [activeConversation, fullBodiesById, threadsByItem, collabEntries, streamFilter, selfEmailSet]);

  const visibleStream = useMemo(
    () =>
      unifiedStream.length > visibleCount
        ? unifiedStream.slice(unifiedStream.length - visibleCount)
        : unifiedStream,
    [unifiedStream, visibleCount],
  );
  const hiddenEarlierCount = Math.max(0, unifiedStream.length - visibleStream.length);

  const handleLoadEarlierMessages = useCallback(() => {
    const el = streamScrollRef.current;
    pinnedToBottomRef.current = false;
    if (el) {
      pendingPrependScrollRef.current = {
        prevScrollHeight: el.scrollHeight,
        prevScrollTop: el.scrollTop,
      };
    }
    setVisibleCount((prev) => prev + STREAM_PAGE_SIZE);
  }, []);

  const systemCollabEntries = useMemo(
    () =>
      collabEntries
        .filter((e) => e.conversationKey === "3pace-system")
        .sort((a, b) => a.timestampMs - b.timestampMs),
    [collabEntries],
  );

  // Preserve scroll position when prepending earlier paginated messages
  useLayoutEffect(() => {
    const pending = pendingPrependScrollRef.current;
    if (!pending) return;
    pendingPrependScrollRef.current = null;
    const el = streamScrollRef.current;
    if (!el) return;
    isProgrammaticScrollRef.current = true;
    el.scrollTop = pending.prevScrollTop + (el.scrollHeight - pending.prevScrollHeight);
    requestAnimationFrame(() => {
      isProgrammaticScrollRef.current = false;
    });
  }, [visibleCount]);

  // Pin to bottom immediately on conversation switch
  useLayoutEffect(() => {
    pinnedToBottomRef.current = true;
    setShowJumpToBottom(false);
    scrollToBottomImmediate();
    const raf = requestAnimationFrame(() => {
      if (pinnedToBottomRef.current) {
        scrollToBottomImmediate();
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [selectedKey, scrollToBottomImmediate]);

  // Keep pinned to bottom when new messages arrive if user hasn't scrolled up
  useEffect(() => {
    if (pinnedToBottomRef.current) {
      scrollToBottomImmediate();
    }
  }, [visibleStream.length, systemCollabEntries.length, scrollToBottomImmediate]);

  // ResizeObserver on inner content wrapper: keeps viewport anchored at bottom as HTML iframes expand
  useEffect(() => {
    const contentEl = streamContentRef.current;
    if (!contentEl || typeof ResizeObserver === "undefined") return;
    let lastHeight = contentEl.offsetHeight;
    const observer = new ResizeObserver(() => {
      const nextHeight = contentEl.offsetHeight;
      if (nextHeight !== lastHeight) {
        lastHeight = nextHeight;
        if (pinnedToBottomRef.current) {
          scrollToBottomImmediate();
        }
      }
    });
    observer.observe(contentEl);
    return () => observer.disconnect();
  }, [selectedKey, Boolean(activeConversation), scrollToBottomImmediate]);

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
          label: bindLabel.trim() || bindEmail.trim(),
        }),
      }).then((r) => r.json());
      if (!res.ok) {
        setBindError(res.error || "连接失败，请检查授权码与服务器地址");
        return;
      }
      setBindEmail("");
      setBindPassword("");
      setBindLabel("");
      setBindAdvancedOpen(false);
      setBindModalOpen(false);
      await loadHubState();
    } catch (err) {
      setBindError(err instanceof Error ? err.message : "网络错误");
    } finally {
      setBindLoading(false);
    }
  };

  const hasActiveSignature = useMemo(
    () => signatures.some((s) => s.enabled && s.html.trim().length > 0),
    [signatures],
  );

  const loadSignatureIntoEditor = useCallback(
    (accountKey: string, list: MailSignatureRecord[]) => {
      const found = list.find((s) => s.accountKey === accountKey);
      const nextHtml = found?.html ?? "";
      setSigEnabled(found ? found.enabled : true);
      setSigHtml(nextHtml);
      setSigError(null);
      setSigSavedNotice(null);
      requestAnimationFrame(() => {
        if (sigEditorRef.current) {
          sigEditorRef.current.innerHTML = nextHtml;
        }
      });
    },
    [],
  );

  const openSignatureModal = useCallback(() => {
    const initialKey =
      accountFilter !== "all" ? accountFilter : "default";
    setSigAccountKey(initialKey);
    setSigModalOpen(true);
    loadSignatureIntoEditor(initialKey, signatures);
  }, [accountFilter, loadSignatureIntoEditor, signatures]);

  const handleSelectSignatureAccount = useCallback(
    (nextKey: string) => {
      setSigAccountKey(nextKey);
      loadSignatureIntoEditor(nextKey, signatures);
    },
    [loadSignatureIntoEditor, signatures],
  );

  const insertSignatureImageFile = useCallback(async (file: File) => {
    try {
      setSigError(null);
      const dataUrl = await readImageFileAsDataUrl(file);
      const editor = sigEditorRef.current;
      if (!editor) return;
      editor.focus();
      const img = document.createElement("img");
      img.src = dataUrl;
      img.alt = file.name || "signature-image";
      img.style.maxWidth = "240px";
      img.style.height = "auto";
      img.style.verticalAlign = "middle";
      img.style.display = "inline-block";

      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0 && editor.contains(sel.anchorNode)) {
        const range = sel.getRangeAt(0);
        range.deleteContents();
        range.insertNode(img);
        range.setStartAfter(img);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
      } else {
        editor.appendChild(img);
      }
      setSigHtml(editor.innerHTML);
    } catch (err) {
      setSigError(err instanceof Error ? err.message : "图片插入失败");
    }
  }, []);

  const handleSignaturePaste = useCallback(
    (e: React.ClipboardEvent<HTMLDivElement>) => {
      const clipboard = e.clipboardData;
      if (!clipboard) return;
      const htmlData = clipboard.getData("text/html") || "";
      const imageItems = Array.from(clipboard.items || []).filter((item) =>
        item.type.startsWith("image/"),
      );

      // If pasting a screenshot / image file (no rich HTML or only a local file:// stub), embed as data:image/...
      const hasUsableRichHtml =
        htmlData.trim().length > 0 && !/src=["']file:\/\//i.test(htmlData);
      if (imageItems.length > 0 && !hasUsableRichHtml) {
        e.preventDefault();
        for (const item of imageItems) {
          const file = item.getAsFile();
          if (file) void insertSignatureImageFile(file);
        }
        return;
      }

      // Otherwise let the browser paste native Gmail rich HTML intact, then sync state
      requestAnimationFrame(() => {
        if (sigEditorRef.current) {
          setSigHtml(sigEditorRef.current.innerHTML);
        }
      });
    },
    [insertSignatureImageFile],
  );

  const handleSaveSignature = useCallback(async () => {
    setSigSaving(true);
    setSigError(null);
    setSigSavedNotice(null);
    try {
      const currentHtml = sigEditorRef.current ? sigEditorRef.current.innerHTML : sigHtml;
      const res = await fetch(mailApiUrl("/api/mail-hub/signatures"), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accountKey: sigAccountKey,
          enabled: sigEnabled,
          html: currentHtml,
        }),
      }).then((r) => r.json());
      if (!res?.ok) {
        setSigError(res?.error || "保存签名失败");
      } else {
        if (Array.isArray(res.signatures)) setSignatures(res.signatures);
        setSigHtml(currentHtml);
        setSigSavedNotice("签名已保存，发信与回复时将自动生效");
      }
    } catch (err) {
      setSigError(err instanceof Error ? err.message : "保存签名失败");
    } finally {
      setSigSaving(false);
    }
  }, [sigAccountKey, sigEnabled, sigHtml]);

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

  const handleSubmitComposer = useCallback(
    async (payload: {
      text: string;
      mode: "collab" | "direct_mail";
      forceDraft: boolean;
      botId: string;
      sendAccount: string;
      subject: string;
    }): Promise<boolean> => {
      const { text, mode, forceDraft, botId, sendAccount, subject } = payload;
      if (sending || (!text && !forceDraft)) return false;
      setSending(true);
      setSendFeedback(null);
      pinnedToBottomRef.current = true;

      try {
        // A. Internal @Bot Collaboration (safe, never emails external sender!)
        if (selectedKey === "3pace-system" || mode === "collab" || forceDraft) {
          const mentionMatch = text.match(/@([\w\u4e00-\u9fa5-]+)/);
          const mentionedBot = mentionMatch
            ? availableBots.find((b) => b.name.toLowerCase() === mentionMatch[1]!.toLowerCase())
            : null;
          const selectedBot = availableBots.find((b) => b.id === botId) ?? defaultBot;
          const targetBot = mentionedBot ?? selectedBot;
          const accountLabel =
            sendAccount === "gmail"
              ? "Gmail"
              : boundAccounts.find((a) => a.id === sendAccount)?.email ?? "Gmail";
          const conv = activeConvRef.current;

          const res = await fetch(mailApiUrl("/api/mail-hub/collab/message"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              conversationKey: selectedKey,
              text,
              forceDraft,
              botId: targetBot?.id ?? snapshot.me.assistantBotId ?? "",
              botName: targetBot?.name ?? "个人助理",
              senderEmail: conv?.senderEmail ?? "3pace",
              senderName: conv?.senderName ?? "3pace",
              latestSubject: conv?.latestSubject ?? "",
              latestBody: conv?.latestBody ?? "",
              fromAccount: accountLabel,
            }),
          }).then((r) => r.json());

          if (res.ok) {
            if (streamFilter === "mail_only") setStreamFilter("all");
            await loadHubState();
            scrollToBottomImmediate();
            return true;
          }
          return false;
        }

        // B. Direct External Mail Send
        const conv = activeConvRef.current;
        if (!conv) return false;
        const result = await sendEmailPayload({
          accountKey: sendAccount,
          to: conv.senderEmail,
          subject: subject.trim() || `Re: ${conv.latestSubject}`,
          body: text,
          inboxItemId: conv.items[0]?.id,
        });
        if (result.ok) {
          setSendFeedback({ ok: true, text: "已对外发送邮件" });
          if (conv.items.length > 0) {
            await loadThreadsForConv(conv, true);
          }
          scrollToBottomImmediate();
          return true;
        }
        setSendFeedback({ ok: false, text: result.error || "发送失败" });
        return false;
      } finally {
        setSending(false);
      }
    },
    [
      sending,
      selectedKey,
      availableBots,
      defaultBot,
      snapshot.me.assistantBotId,
      boundAccounts,
      streamFilter,
      loadHubState,
      scrollToBottomImmediate,
      loadThreadsForConv,
    ],
  );

  const handleSendDraftBubble = useCallback(
    async (entry: CollabEntry) => {
      const conv = activeConvRef.current;
      if (!entry.draft || !conv || sendingDraftId) return;
      const edited = draftEdits[entry.id] ?? {
        subject: entry.draft.subject,
        body: entry.draft.body,
        fromAccount: entry.draft.fromAccount,
      };
      setSendingDraftId(entry.id);
      setSendFeedback(null);
      pinnedToBottomRef.current = true;
      try {
        const accountKey =
          boundAccounts.find((a) => a.email === edited.fromAccount)?.id ?? conv.accountKey;
        const res = await sendEmailPayload({
          accountKey,
          to: entry.draft.to,
          subject: edited.subject,
          body: edited.body,
          inboxItemId: conv.items[0]?.id,
        });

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
          scrollToBottomImmediate();
        } else {
          setSendFeedback({ ok: false, text: res.error || "邮件发送失败" });
        }
      } finally {
        setSendingDraftId(null);
      }
    },
    [sendingDraftId, draftEdits, boundAccounts, loadHubState, scrollToBottomImmediate],
  );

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
        body: JSON.stringify({ all: true, maxTotal: 2000 }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        pagesFetched?: number;
        importedCount?: number;
        skippedCount?: number;
        fetchedCount?: number;
        error?: string;
      };
      if (data.ok) {
        await refreshSnapshot();
        const msg =
          (data.importedCount ?? 0) > 0
            ? `已导入 ${data.importedCount} 封历史邮件（共拉取 ${data.fetchedCount ?? data.importedCount} 封）`
            : (data.fetchedCount ?? 0) > 0
              ? `全部历史邮件已是最新（${data.fetchedCount} 封已存在）`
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

  const defaultComposerSubject = useMemo(() => {
    if (!activeConversation) return "";
    return activeConversation.latestSubject.toLowerCase().startsWith("re:")
      ? activeConversation.latestSubject
      : `Re: ${activeConversation.latestSubject}`;
  }, [activeConversation]);

  return (
    <div
      ref={rootRef}
      className="relative flex h-full w-full min-h-0 flex-1 overflow-hidden"
      style={{ background: "#FFFFFF", color: "#18181B" }}
    >
      {/* Left Navigation — 1:1 Aligned with Messages Sidebar (264px) */}
      {sidebarOpen && (
        <aside
          aria-label="邮件"
          className="flex h-full w-[264px] shrink-0 flex-col select-none"
          style={{
            background: "var(--bg-panel)",
            borderRight: "0.5px solid var(--edge-hairline)",
          }}
        >
          {/* Title bar: three quiet tools on the right (matches AppSidebar.tsx) */}
          <div className="app-drag-region flex h-[48px] shrink-0 items-center justify-end gap-0.5 pr-3">
            <button
              type="button"
              aria-label="搜索邮件"
              title="搜索邮件"
              onClick={() => setSearchOpen((v) => !v)}
              className="tp-icon-btn app-no-drag"
              style={{ width: 30, height: 30, borderRadius: 9 }}
            >
              <Search size={16} strokeWidth={1.65} />
            </button>
            <button
              type="button"
              aria-label="同步邮箱"
              title={`立即同步全部邮箱 · 上次同步 ${formatTimeShort(lastSyncAt)}`}
              onClick={() => void handleManualSync()}
              disabled={scanning}
              className="tp-icon-btn app-no-drag"
              style={{ width: 30, height: 30, borderRadius: 9 }}
            >
              <RefreshCw size={15.5} strokeWidth={1.65} className={scanning ? "animate-spin" : ""} />
            </button>
            <button
              type="button"
              aria-label="收起侧栏"
              title="收起侧栏"
              onClick={() => setSidebarOpen(false)}
              className="tp-icon-btn app-no-drag"
              style={{ width: 30, height: 30, borderRadius: 9 }}
            >
              <PanelLeft size={16} strokeWidth={1.65} />
            </button>
          </div>

          {searchOpen ? (
            <div className="px-3 pb-2 pt-0.5">
              <div
                className="flex h-[34px] items-center gap-2 rounded-full pl-3 pr-1.5"
                style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-strong)" }}
              >
                <Search size={14} style={{ color: "var(--ink-tertiary)" }} className="shrink-0" />
                <input
                  autoFocus
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      setSearch("");
                      setSearchOpen(false);
                    }
                  }}
                  placeholder="搜索发件人或内容…"
                  className="min-w-0 flex-1 bg-transparent outline-none"
                  style={{ fontSize: 13, color: "var(--ink-primary)" }}
                />
                <button
                  type="button"
                  aria-label="关闭搜索"
                  onClick={() => {
                    setSearch("");
                    setSearchOpen(false);
                  }}
                  className="tp-icon-btn"
                  style={{ width: 24, height: 24, borderRadius: 999 }}
                >
                  <X size={13} />
                </button>
              </div>
            </div>
          ) : null}

          <div className="flex-1 overflow-y-auto px-3 pb-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {/* Pinned Centered Card: 3pace (Matches AppSidebar Assistant Hero Card) */}
            <div className="flex justify-center pt-1 pb-4">
              <button
                type="button"
                onClick={() => setSelectedKey("3pace-system")}
                aria-current={selectedKey === "3pace-system" ? "page" : undefined}
                className={`tp-row tp-press flex w-[104px] flex-col items-center gap-2 rounded-2xl px-2 pt-4 pb-3 text-left${
                  selectedKey === "3pace-system" ? " tp-is-active" : ""
                }`}
              >
                <span className="relative">
                  <ThreePaceSystemMark size={44} />
                  {systemUnreadCount > 0 ? (
                    <span
                      className="tp-tabular pointer-events-none absolute -top-1 -right-2 flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1"
                      style={{
                        background: "var(--status-danger)",
                        color: "#fff",
                        fontSize: 10.5,
                        fontWeight: 600,
                        border: "2px solid var(--bg-panel)",
                      }}
                    >
                      {systemUnreadCount > 99 ? "99+" : systemUnreadCount}
                    </span>
                  ) : null}
                </span>
                <span
                  style={{
                    fontSize: 13,
                    fontWeight: 600,
                    letterSpacing: "-0.01em",
                    color: "var(--ink-primary)",
                  }}
                >
                  3pace
                </span>
              </button>
            </div>

            {/* Grouped Mail Conversations List */}
            {filteredConversations.length === 0 ? (
              <div className="px-4 py-10 text-center text-[12px] text-[var(--ink-muted)]">
                {search ? "无匹配邮件" : "该邮箱暂无会话"}
              </div>
            ) : (
              <div className="flex flex-col gap-px">
                {filteredConversations.map((conv) => {
                  const key = conv.senderEmail.toLowerCase();
                  const unreadCount =
                    conv.items.reduce((acc, item) => {
                      if (item.read || optimisticRead[item.id]) return acc;
                      const info = extractEmailInfo(item);
                      if (info.metaIsSent || selfEmailSet.has(info.senderEmail.toLowerCase())) {
                        return acc;
                      }
                      return acc + 1;
                    }, 0) +
                    conv.imapMessages.reduce(
                      (acc, msg) =>
                        acc +
                        (!msg.isSent &&
                        !selfEmailSet.has((msg.fromEmail || "").trim().toLowerCase()) &&
                        !msg.read &&
                        !optimisticRead[msg.id]
                          ? 1
                          : 0),
                      0,
                    );
                  return (
                    <MailConversationRow
                      key={key}
                      conv={conv}
                      selected={selectedKey === key}
                      unreadCount={unreadCount}
                      onSelect={setSelectedKey}
                    />
                  );
                })}
              </div>
            )}
          </div>
        </aside>
      )}

      {/* Main Content Area — Floating Pill Top Header + Clean Stream */}
      <main className="relative flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-white">
        {/* Floating Pill Top Header (styled like TopRoomPill, expands smoothly rightward on hover) */}
        <header
          className="app-drag-region pointer-events-none absolute inset-x-0 top-0 z-40 flex h-[64px] items-start justify-center px-4 pt-3"
          style={{
            background: "linear-gradient(var(--bg-canvas, #FFFFFF) 48%, transparent)",
          }}
        >
          {!sidebarOpen && (
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              title="展开侧栏"
              className="app-no-drag tp-press pointer-events-auto absolute top-3 left-3 inline-flex h-[38px] w-[38px] cursor-pointer items-center justify-center rounded-full border-[0.5px] border-[var(--edge-hairline)] bg-[var(--bg-elevated)] text-[var(--ink-secondary)] shadow-[var(--shadow-float)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
            >
              <PanelLeftOpen size={15} strokeWidth={1.8} />
            </button>
          )}

          <div
            ref={pillRef}
            onMouseEnter={handlePillMouseEnter}
            onMouseLeave={handlePillMouseLeave}
            className="app-no-drag pointer-events-auto relative flex min-h-[42px] max-w-[calc(100%-32px)] items-center rounded-full border-[0.5px] border-[var(--edge-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 shadow-[var(--shadow-float)] transition-all duration-[240ms] ease-[cubic-bezier(0.22,1,0.36,1)]"
          >
            {/* Default Compact Identity: Avatar + Name ONLY */}
            {selectedKey === "3pace-system" ? (
              <div className="flex shrink-0 items-center gap-2 pr-1">
                <ThreePaceSystemMark size={26} />
                <span className="max-w-[200px] truncate text-[13px] font-semibold tracking-[-0.01em] text-[var(--ink-primary)]">
                  3pace 系统通知
                </span>
              </div>
            ) : activeConversation ? (
              <div
                className="flex shrink-0 items-center gap-2 pr-1"
                title={activeConversation.senderEmail}
              >
                <MailSenderAvatar
                  email={activeConversation.senderEmail}
                  name={activeConversation.senderName}
                  avatarUrl={activeConversation.avatarUrl}
                  size={26}
                />
                <span className="max-w-[200px] truncate text-[13px] font-semibold tracking-[-0.01em] text-[var(--ink-primary)]">
                  {activeConversation.senderName || activeConversation.senderEmail}
                </span>
              </div>
            ) : (
              <span className="shrink-0 px-2 text-[13px] font-semibold text-[var(--ink-primary)]">
                收件箱
              </span>
            )}

            {/* Hover-Expanded Action Controls (smoothly reveals rightward) */}
            <div
              className={`flex items-center gap-1 transition-[max-width,opacity,margin] duration-[240ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
                pillExpanded
                  ? accountMenuOpen
                    ? "ml-2 max-w-[720px] overflow-visible opacity-100"
                    : "ml-2 max-w-[720px] overflow-hidden opacity-100"
                  : "pointer-events-none ml-0 max-w-0 overflow-hidden opacity-0"
              }`}
            >
              <span
                className="mr-1 h-3.5 w-px shrink-0 bg-[var(--edge-hairline)]"
                aria-hidden="true"
              />

              {/* Custom Account Filter Dropdown (keeps pill expanded while open) */}
              <div ref={accountMenuRef} className="relative shrink-0">
                <button
                  type="button"
                  onClick={() => setAccountMenuOpen((v) => !v)}
                  title="按邮箱账号筛选"
                  className="tp-press inline-flex h-[26px] max-w-[132px] cursor-pointer items-center gap-1 rounded-full border-0 bg-transparent px-2.5 text-[11.5px] font-medium whitespace-nowrap text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                >
                  <span className="truncate">
                    {accountFilter === "all"
                      ? "全部账号"
                      : accountFilter === "gmail"
                        ? "Gmail"
                        : boundAccounts.find((a) => a.id === accountFilter)?.email ?? "全部账号"}
                  </span>
                  <ChevronDown size={11.5} className="shrink-0 text-[var(--ink-tertiary)]" />
                </button>

                {accountMenuOpen && (
                  <div
                    onMouseEnter={handlePillMouseEnter}
                    onMouseLeave={handlePillMouseLeave}
                    className="absolute top-full left-0 z-50 mt-2 min-w-[172px] rounded-xl border-[0.5px] border-[var(--edge-hairline)] bg-[var(--bg-elevated)] p-1 shadow-[var(--shadow-popover)]"
                  >
                    {[
                      { key: "all", label: "全部账号" },
                      { key: "gmail", label: "Gmail" },
                      ...boundAccounts.map((acc) => ({ key: acc.id, label: acc.email })),
                    ].map((opt) => {
                      const active = accountFilter === opt.key;
                      return (
                        <button
                          key={opt.key}
                          type="button"
                          onClick={() => {
                            setAccountFilter(opt.key);
                            setAccountMenuOpen(false);
                          }}
                          className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border-0 px-2.5 py-1.5 text-left text-[12px] transition-colors ${
                            active
                              ? "bg-[var(--bg-hover)] font-medium text-[var(--ink-primary)]"
                              : "bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                          }`}
                        >
                          <span className="truncate">{opt.label}</span>
                          {active && <Check size={12} className="shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Content Filter Segmented Control (when in email conversation) */}
              {activeConversation && (
                <div
                  className="inline-flex h-[26px] shrink-0 items-center rounded-full bg-[#F4F4F5] p-0.5"
                  style={{ border: "0.5px solid var(--edge-hairline)" }}
                >
                  <button
                    type="button"
                    onClick={() => setStreamFilter("all")}
                    className="h-[22px] cursor-pointer rounded-full border-0 px-2 text-[11px] font-medium whitespace-nowrap transition-colors"
                    style={{
                      background: streamFilter === "all" ? "#FFFFFF" : "transparent",
                      color: streamFilter === "all" ? "#18181B" : "#71717A",
                      boxShadow:
                        streamFilter === "all" ? "0 1px 2px rgba(15, 23, 42, 0.06)" : "none",
                    }}
                  >
                    全部
                  </button>
                  <button
                    type="button"
                    onClick={() => setStreamFilter("mail_only")}
                    className="inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-full border-0 px-2 text-[11px] font-medium whitespace-nowrap transition-colors"
                    style={{
                      background: streamFilter === "mail_only" ? "#FFFFFF" : "transparent",
                      color: streamFilter === "mail_only" ? "#18181B" : "#71717A",
                      boxShadow:
                        streamFilter === "mail_only" ? "0 1px 2px rgba(15, 23, 42, 0.06)" : "none",
                    }}
                  >
                    <Filter size={10} />
                    仅邮件
                  </button>
                </div>
              )}

              {/* Import All History Emails via Composio */}
              <button
                type="button"
                onClick={() => void handleImportHistory()}
                disabled={importingHistory}
                title="通过 Composio 导入全部历史邮件"
                className="tp-press inline-flex h-[26px] shrink-0 cursor-pointer items-center gap-1 rounded-full border-0 bg-transparent px-2 text-[11.5px] font-medium whitespace-nowrap text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-50"
              >
                {importingHistory ? (
                  <Loader2 size={12.5} strokeWidth={1.8} className="animate-spin" />
                ) : (
                  <Download size={12.5} strokeWidth={1.8} />
                )}
                <span>导入历史</span>
              </button>

              {/* Manual Sync */}
              <button
                type="button"
                onClick={() => void handleManualSync()}
                disabled={scanning}
                title="立即同步全部邮箱"
                className="tp-press inline-flex h-[26px] w-[26px] shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
              >
                <RefreshCw size={13} strokeWidth={1.8} className={scanning ? "animate-spin" : ""} />
              </button>

              {/* Bind New Mailbox (+ 邮箱) */}
              <button
                type="button"
                onClick={() => {
                  setBindError(null);
                  setBindAdvancedOpen(false);
                  setBindModalOpen(true);
                }}
                title="连接新邮箱"
                className="tp-press inline-flex h-[26px] shrink-0 cursor-pointer items-center gap-1 rounded-full bg-[#F4F4F5] px-2.5 text-[11.5px] font-medium whitespace-nowrap text-[#18181B] transition-colors hover:bg-[#E4E4E7]"
                style={{ border: "0.5px solid var(--edge-hairline)" }}
              >
                <Plus size={11.5} strokeWidth={2.2} />
                <span>邮箱</span>
              </button>

              {/* Email Signature Settings (签名) */}
              <button
                type="button"
                onClick={openSignatureModal}
                title="邮件签名设置（支持富文本与图片 Logo）"
                className="tp-press relative inline-flex h-[26px] shrink-0 cursor-pointer items-center gap-1 rounded-full bg-[#F4F4F5] px-2.5 text-[11.5px] font-medium whitespace-nowrap text-[#18181B] transition-colors hover:bg-[#E4E4E7]"
                style={{ border: "0.5px solid var(--edge-hairline)" }}
              >
                <PenLine size={11.5} strokeWidth={2} />
                <span>签名</span>
                {hasActiveSignature && (
                  <span
                    className="h-1.5 w-1.5 rounded-full bg-emerald-500"
                    title="已启用邮件签名"
                  />
                )}
              </button>

              {/* Delete Conversation */}
              {activeConversation && (
                <button
                  type="button"
                  onClick={() => void handleDeleteConversation()}
                  title="删除此发件人会话"
                  className="tp-press inline-flex h-[26px] w-[26px] shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-[var(--ink-muted)] transition-colors hover:bg-red-50 hover:text-red-600"
                >
                  <Trash2 size={13} strokeWidth={1.8} />
                </button>
              )}
            </div>
          </div>
        </header>

        {/* Dismissible Floating Import Notice Toast */}
        {importNotice && (
          <div className="pointer-events-auto absolute top-[62px] left-1/2 z-30 flex max-w-[80%] -translate-x-1/2 items-center gap-2 rounded-full border-[0.5px] border-[var(--edge-hairline)] bg-[var(--bg-elevated)] px-3.5 py-1 text-[11.5px] text-[var(--ink-secondary)] shadow-[var(--shadow-float)]">
            <span className="min-w-0 truncate">{importNotice}</span>
            <button
              type="button"
              onClick={() => setImportNotice(null)}
              className="shrink-0 cursor-pointer border-0 bg-transparent p-0 text-[#71717A] hover:text-[#18181B]"
            >
              <X size={12} />
            </button>
          </div>
        )}

        {/* ================================================================ */}
        {/* VIEW 1: 3pace System Notifications (Chat-Only, NO Mail Reply!)   */}
        {/* ================================================================ */}
        {selectedKey === "3pace-system" ? (
          <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
            <div className="relative flex min-h-0 flex-1 flex-col">
              <div
                ref={streamScrollRef}
                onScroll={handleStreamScroll}
                className="flex-1 overflow-y-auto px-6 pt-[72px] pb-6"
              >
                <div ref={streamContentRef} className="mx-auto flex max-w-[760px] flex-col gap-4">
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
                          <div className="min-w-0 max-w-[640px] flex-1">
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

                  {systemCollabEntries.map((entry) => {
                    const botObj =
                      availableBots.find((b) => b.id === entry.botId || b.name === entry.botName) ??
                      defaultBot;
                    return (
                      <CollabBubbleItem
                        key={entry.id}
                        entry={entry}
                        botObj={botObj}
                        draftEdit={draftEdits[entry.id]}
                        isSendingDraft={sendingDraftId === entry.id}
                        allAccountOptions={allAccountOptions}
                        onUpdateDraftEdit={handleUpdateDraftEdit}
                        onSendDraft={handleSendDraftBubble}
                      />
                    );
                  })}
                </div>
              </div>

              {showJumpToBottom && (
                <button
                  type="button"
                  onClick={handleJumpToBottom}
                  className="tp-press absolute right-5 bottom-4 z-30 inline-flex cursor-pointer items-center gap-1 rounded-full border-[0.5px] border-[var(--edge-hairline)] bg-[var(--bg-elevated)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-primary)] shadow-[var(--shadow-float)] transition-colors hover:bg-[var(--bg-hover)]"
                >
                  <span>回到最新</span>
                  <ArrowDown size={13} strokeWidth={2} />
                </button>
              )}
            </div>

            <MailComposer
              selectedKey={selectedKey}
              isSystemChannel
              defaultSubject=""
              defaultAccountKey="gmail"
              allAccountOptions={allAccountOptions}
              availableBots={availableBots}
              defaultBot={defaultBot}
              sending={sending}
              sendFeedback={null}
              onSubmit={handleSubmitComposer}
            />
          </div>
        ) : activeConversation ? (
          /* ================================================================ */
          /* VIEW 2: Hosted Mail Conversation (HTML Bubbles + @Bot Drafts!)   */
          /* ================================================================ */
          <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
            <div className="relative flex min-h-0 flex-1 flex-col">
              <div
                ref={streamScrollRef}
                onScroll={handleStreamScroll}
                className="flex-1 overflow-y-auto px-6 pt-[72px] pb-6"
              >
                <div ref={streamContentRef} className="mx-auto flex max-w-[820px] flex-col gap-5">
                  {hiddenEarlierCount > 0 && (
                    <div className="flex justify-center pb-1">
                      <button
                        type="button"
                        onClick={handleLoadEarlierMessages}
                        className="tp-press inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-[#F4F4F5] px-4 py-1.5 text-[12px] font-medium text-[#3F3F46] hover:bg-[#E4E4E7] hover:text-[#18181B]"
                        style={{ border: "0.5px solid var(--edge-hairline)" }}
                      >
                        加载更早的 {hiddenEarlierCount} 条消息
                      </button>
                    </div>
                  )}

                  {visibleStream.map((node, idx) => {
                    if (node.kind === "email") {
                      const prevNode = idx > 0 ? visibleStream[idx - 1] : null;
                      const prevSubject = prevNode?.kind === "email" ? prevNode.subject : null;
                      const eagerHtml = idx >= visibleStream.length - 3;
                      return (
                        <EmailBubbleItem
                          key={node.id}
                          node={node}
                          prevSubject={prevSubject}
                          senderAvatarUrl={activeConversation.avatarUrl}
                          forcePlain={Boolean(forcePlainByBubble[node.id])}
                          eagerHtml={eagerHtml}
                          onToggleForcePlain={handleToggleForcePlain}
                          onOpenReader={handleOpenReader}
                          onHtmlHeightChange={handleHtmlHeightChange}
                        />
                      );
                    }

                    const entry = node.entry;
                    const botObj =
                      availableBots.find((b) => b.id === entry.botId || b.name === entry.botName) ??
                      defaultBot;
                    return (
                      <CollabBubbleItem
                        key={entry.id}
                        entry={entry}
                        botObj={botObj}
                        draftEdit={draftEdits[entry.id]}
                        isSendingDraft={sendingDraftId === entry.id}
                        allAccountOptions={allAccountOptions}
                        onUpdateDraftEdit={handleUpdateDraftEdit}
                        onSendDraft={handleSendDraftBubble}
                      />
                    );
                  })}
                </div>
              </div>

              {showJumpToBottom && (
                <button
                  type="button"
                  onClick={handleJumpToBottom}
                  className="tp-press absolute right-5 bottom-4 z-30 inline-flex cursor-pointer items-center gap-1 rounded-full border-[0.5px] border-[var(--edge-hairline)] bg-[var(--bg-elevated)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-primary)] shadow-[var(--shadow-float)] transition-colors hover:bg-[var(--bg-hover)]"
                >
                  <span>回到最新</span>
                  <ArrowDown size={13} strokeWidth={2} />
                </button>
              )}
            </div>

            <MailComposer
              selectedKey={selectedKey}
              isSystemChannel={false}
              senderEmail={activeConversation.senderEmail}
              defaultSubject={defaultComposerSubject}
              defaultAccountKey={activeConversation.accountKey}
              allAccountOptions={allAccountOptions}
              availableBots={availableBots}
              defaultBot={defaultBot}
              sending={sending}
              sendFeedback={sendFeedback}
              onSubmit={handleSubmitComposer}
            />
          </div>
        ) : (
          <div className="flex flex-1 items-center justify-center text-[13px] text-[var(--ink-muted)]">
            从左侧选择系统通知或邮件会话
          </div>
        )}
      </main>

      {/* ================================================================== */}
      {/* Email Signature Settings Modal (Rich HTML + Native Gmail Paste)    */}
      {/* ================================================================== */}
      {sigModalOpen && (
        <div
          className="absolute inset-0 z-50 flex items-center justify-center bg-black/30 p-4 backdrop-blur-[2px]"
          onClick={() => setSigModalOpen(false)}
        >
          <div
            className="flex max-h-[88vh] w-full max-w-[580px] flex-col overflow-hidden rounded-[18px] bg-white shadow-xl"
            style={{ border: "0.5px solid var(--edge-hairline)" }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex shrink-0 items-center justify-between px-5 pt-5 pb-3">
              <div>
                <h3 className="m-0 text-[15px] font-semibold text-[#18181B]">
                  邮件签名设置
                </h3>
                <p className="mt-0.5 mb-0 text-[11.5px] text-[#71717A]">
                  支持富文本排版、Logo 与图片，自动应用于 Gmail 与直连 SMTP 发信
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSigModalOpen(false)}
                className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border-0 bg-[#F4F4F5] text-[#52525B]"
              >
                <X size={14} />
              </button>
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto px-5 pb-4">
              {/* Account Selector + Auto-Attach Toggle */}
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2.5 rounded-xl bg-[#FAFAFA] px-3.5 py-2.5" style={{ border: "0.5px solid var(--edge-hairline)" }}>
                <div className="flex items-center gap-2">
                  <span className="text-[11.5px] font-medium text-[#52525B]">生效账号</span>
                  <select
                    value={sigAccountKey}
                    onChange={(e) => handleSelectSignatureAccount(e.target.value)}
                    className="h-7 max-w-[230px] cursor-pointer rounded-lg border border-[#E4E4E7] bg-white px-2 text-[12px] font-medium text-[#18181B] outline-none"
                  >
                    <option value="default">全部默认</option>
                    <option value="gmail">Gmail (3pace)</option>
                    {boundAccounts.map((acc) => (
                      <option key={acc.id} value={acc.id}>
                        {acc.email}
                      </option>
                    ))}
                  </select>
                </div>

                <label className="inline-flex cursor-pointer items-center gap-2 select-none">
                  <span className="text-[11.5px] font-medium text-[#3F3F46]">
                    发信与回复时自动附带签名
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={sigEnabled}
                    onClick={() => {
                      setSigEnabled((v) => !v);
                      setSigSavedNotice(null);
                    }}
                    className="relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border-0 p-0.5 transition-colors"
                    style={{ background: sigEnabled ? "#18181B" : "#D4D4D8" }}
                  >
                    <span
                      className="inline-block h-4 w-4 rounded-full bg-white shadow-sm transition-transform"
                      style={{ transform: sigEnabled ? "translateX(16px)" : "translateX(0px)" }}
                    />
                  </button>
                </label>
              </div>

              {/* Editor Toolbar */}
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <input
                    ref={sigFileInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void insertSignatureImageFile(file);
                      e.target.value = "";
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => sigFileInputRef.current?.click()}
                    className="tp-press inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg bg-[#F4F4F5] px-2.5 text-[11.5px] font-medium text-[#18181B] hover:bg-[#E4E4E7]"
                    style={{ border: "0.5px solid var(--edge-hairline)" }}
                  >
                    <ImagePlus size={12.5} strokeWidth={1.9} />
                    <span>插入图片 / Logo</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSigHtml("");
                      setSigSavedNotice(null);
                      if (sigEditorRef.current) sigEditorRef.current.innerHTML = "";
                    }}
                    className="inline-flex h-7 cursor-pointer items-center rounded-lg border-0 bg-transparent px-2 text-[11.5px] font-medium text-[#71717A] hover:bg-[#F4F4F5] hover:text-[#18181B]"
                  >
                    清空
                  </button>
                </div>
                <span className="text-[11px] text-[#71717A]">
                  可直接从 Gmail 网页版复制你的原生签名粘贴到此处，图片与排版将原样保留
                </span>
              </div>

              {/* Rich contentEditable Signature Editor */}
              <div className="relative">
                {!sigHtml.replace(/<br\s*\/?>/gi, "").trim() && (
                  <div className="pointer-events-none absolute top-3 left-3.5 text-[12.5px] text-[#A1A1AA]">
                    在此输入或粘贴你的邮件签名（支持直接 Ctrl/Cmd+V 粘贴 Gmail 原生签名或截图 Logo）…
                  </div>
                )}
                <div
                  ref={sigEditorRef}
                  contentEditable
                  suppressContentEditableWarning
                  onInput={() => {
                    setSigHtml(sigEditorRef.current?.innerHTML ?? "");
                    setSigSavedNotice(null);
                  }}
                  onPaste={handleSignaturePaste}
                  className="max-h-[220px] min-h-[132px] overflow-y-auto rounded-xl border border-[#E4E4E7] bg-white px-3.5 py-3 text-[13px] leading-[1.6] text-[#18181B] outline-none focus:border-[#18181B]"
                  style={{ wordBreak: "break-word" }}
                />
              </div>

              {/* Live Preview */}
              <div className="mt-3.5">
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="text-[11.5px] font-medium text-[#52525B]">
                    发信效果实时预览
                  </span>
                  <span className="text-[11px] text-[#A1A1AA]">
                    {sigEnabled ? "已开启自动附带" : "当前已关闭（仅保存草稿）"}
                  </span>
                </div>
                <div
                  className="max-h-[190px] overflow-y-auto rounded-xl bg-[#FAFAFA] px-4 py-3 text-[13px] leading-[1.65] text-[#18181B]"
                  style={{ border: "0.5px solid var(--edge-hairline)" }}
                >
                  <div className="text-[#52525B]">
                    Hi，收到，最新进展和资料已同步，请查收。
                  </div>
                  {sigHtml.trim() ? (
                    <div
                      className="mt-3 border-t border-dashed border-[#E4E4E7] pt-3"
                      style={{ opacity: sigEnabled ? 1 : 0.45 }}
                      // biome-ignore lint/security/noDangerouslySetInnerHtml: user-authored rich HTML email signature preview
                      dangerouslySetInnerHTML={{ __html: sigHtml }}
                    />
                  ) : (
                    <div className="mt-3 border-t border-dashed border-[#E4E4E7] pt-2.5 text-[11.5px] text-[#A1A1AA]">
                      （尚未填写签名内容）
                    </div>
                  )}
                </div>
              </div>

              {sigError && (
                <div className="mt-3 rounded-lg bg-[#FEF2F2] px-3 py-2 text-[11.5px] text-[#B91C1C]">
                  {sigError}
                </div>
              )}

              {sigSavedNotice && (
                <div className="mt-3 flex items-center gap-1.5 rounded-lg bg-[#ECFDF5] px-3 py-2 text-[11.5px] text-[#047857]">
                  <Check size={13} strokeWidth={2.2} />
                  <span>{sigSavedNotice}</span>
                </div>
              )}
            </div>

            {/* Footer */}
            <div
              className="flex shrink-0 items-center justify-end gap-2 bg-[#FAFAFA] px-5 py-3"
              style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
            >
              <button
                type="button"
                onClick={() => setSigModalOpen(false)}
                className="cursor-pointer rounded-full border-0 bg-[#E4E4E7]/70 px-4 py-1.5 text-[12px] font-medium text-[#3F3F46] hover:bg-[#E4E4E7]"
              >
                关闭
              </button>
              <button
                type="button"
                disabled={sigSaving}
                onClick={() => void handleSaveSignature()}
                className="tp-press inline-flex cursor-pointer items-center gap-1.5 rounded-full border-0 bg-[#18181B] px-4 py-1.5 text-[12px] font-medium text-white disabled:opacity-40"
              >
                {sigSaving && <Loader2 size={12} className="animate-spin" />}
                <span>{sigSaving ? "保存中…" : "保存签名"}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================== */}
      {/* Bind New Mailbox Modal (Direct IMAP IDLE + SMTP, Zero Composio!)   */}
      {/* ================================================================== */}
      {bindModalOpen && (() => {
        const activePreset = IMAP_PRESETS.find((p) => p.provider === bindPreset) ?? IMAP_PRESETS[0]!;
        const isCustom = bindPreset === "custom";
        const serverFields = (
          <>
            <div className="grid grid-cols-3 gap-2">
              <div className="col-span-2">
                <label className="mb-1 block text-[11px] text-[#71717A]">IMAP 服务器</label>
                <input
                  value={bindImapHost}
                  onChange={(e) => setBindImapHost(e.target.value)}
                  placeholder="imap.example.com"
                  className="w-full rounded-lg border border-[#E4E4E7] bg-white px-2.5 py-1.5 text-[12px] text-[#18181B] outline-none focus:border-[#18181B]"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-[#71717A]">IMAP 端口</label>
                <input
                  value={bindImapPort}
                  onChange={(e) => setBindImapPort(e.target.value)}
                  className="w-full rounded-lg border border-[#E4E4E7] bg-white px-2.5 py-1.5 text-[12px] text-[#18181B] outline-none focus:border-[#18181B]"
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
                  className="w-full rounded-lg border border-[#E4E4E7] bg-white px-2.5 py-1.5 text-[12px] text-[#18181B] outline-none focus:border-[#18181B]"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-[#71717A]">SMTP 端口</label>
                <input
                  value={bindSmtpPort}
                  onChange={(e) => setBindSmtpPort(e.target.value)}
                  className="w-full rounded-lg border border-[#E4E4E7] bg-white px-2.5 py-1.5 text-[12px] text-[#18181B] outline-none focus:border-[#18181B]"
                />
              </div>
            </div>
          </>
        );

        return (
          <div
            className="absolute inset-0 z-50 flex items-center justify-center bg-black/30 p-4 backdrop-blur-[2px]"
            onClick={() => setBindModalOpen(false)}
          >
            <div
              className="w-full max-w-[460px] rounded-[18px] bg-white p-5 shadow-xl"
              style={{ border: "0.5px solid var(--edge-hairline)" }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="mb-3.5 flex items-center justify-between">
                <div>
                  <h3 className="m-0 text-[15px] font-semibold text-[#18181B]">
                    连接邮箱
                  </h3>
                  <p className="mt-0.5 mb-0 text-[11.5px] text-[#71717A]">
                    凭证仅保存在本机，无需任何云端中转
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
              <div className="mb-3.5 flex flex-wrap gap-1.5">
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
                      setBindAdvancedOpen(false);
                      setBindError(null);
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

              <div className="flex flex-col gap-3">
                <div>
                  <label className="mb-1 block text-[11.5px] font-medium text-[#3F3F46]">
                    邮箱地址
                  </label>
                  <input
                    autoFocus
                    type="email"
                    value={bindEmail}
                    onChange={(e) => setBindEmail(e.target.value)}
                    placeholder={activePreset.placeholder}
                    className="w-full rounded-lg border border-[#E4E4E7] bg-white px-3 py-2 text-[12.5px] text-[#18181B] outline-none focus:border-[#18181B]"
                  />
                </div>

                <div>
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <label htmlFor="inbox-bind-password" className="block text-[11.5px] font-medium text-[#3F3F46]">
                      应用专用密码 / 授权码
                    </label>
                    {activePreset.helpUrl ? (
                      <a
                        href={activePreset.helpUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => {
                          e.preventDefault();
                          window.open(activePreset.helpUrl!, "_blank", "noopener,noreferrer");
                        }}
                        className="text-[11.5px] font-medium text-[#52525B] no-underline transition-opacity hover:opacity-75"
                      >
                        如何获取 ↗
                      </a>
                    ) : null}
                  </div>
                  <input
                    id="inbox-bind-password"
                    type="password"
                    value={bindPassword}
                    onChange={(e) => setBindPassword(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void handleBindAccount();
                      }
                    }}
                    placeholder="粘贴应用专用密码或授权码"
                    className="w-full rounded-lg border border-[#E4E4E7] bg-white px-3 py-2 text-[12.5px] text-[#18181B] outline-none focus:border-[#18181B]"
                  />
                </div>

                {isCustom ? (
                  <>
                    {serverFields}
                    <div>
                      <label className="mb-1 block text-[11px] text-[#71717A]">备注名称（可选）</label>
                      <input
                        value={bindLabel}
                        onChange={(e) => setBindLabel(e.target.value)}
                        placeholder="例如：工作邮箱 / 个人主号"
                        className="w-full rounded-lg border border-[#E4E4E7] bg-white px-2.5 py-1.5 text-[12px] text-[#18181B] outline-none focus:border-[#18181B]"
                      />
                    </div>
                  </>
                ) : (
                  <div className="flex flex-col gap-2 pt-0.5">
                    <button
                      type="button"
                      onClick={() => setBindAdvancedOpen((v) => !v)}
                      className="inline-flex w-fit cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-[11.5px] text-[#71717A] transition-colors hover:text-[#18181B]"
                    >
                      <span>高级设置 {bindAdvancedOpen ? "▴" : "▾"}</span>
                    </button>
                    {bindAdvancedOpen ? (
                      <div className="flex flex-col gap-2.5 rounded-xl border border-[#F4F4F5] bg-[#FAFAFA] p-3">
                        <div>
                          <label className="mb-1 block text-[11px] text-[#71717A]">备注名称（可选）</label>
                          <input
                            value={bindLabel}
                            onChange={(e) => setBindLabel(e.target.value)}
                            placeholder="例如：工作邮箱 / 个人主号"
                            className="w-full rounded-lg border border-[#E4E4E7] bg-white px-2.5 py-1.5 text-[12px] text-[#18181B] outline-none focus:border-[#18181B]"
                          />
                        </div>
                        {serverFields}
                      </div>
                    ) : null}
                  </div>
                )}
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
                    已连接邮箱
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
                  disabled={bindLoading || !bindEmail.trim() || !bindPassword.trim() || (isCustom && !bindImapHost.trim())}
                  onClick={() => void handleBindAccount()}
                  className="tp-press inline-flex cursor-pointer items-center gap-1.5 rounded-full border-0 bg-[#18181B] px-4 py-1.5 text-[12px] font-medium text-white disabled:opacity-40"
                >
                  {bindLoading && <Loader2 size={12} className="animate-spin" />}
                  <span>{bindLoading ? "验证连接中…" : "验证并绑定"}</span>
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ================================================================== */}
      {/* Full-Size Email Reader Modal (Comfortable Newsletter/Receipt View) */}
      {/* ================================================================== */}
      {readerModal && (
        <div
          className="absolute inset-0 z-50 flex items-center justify-center bg-black/35 p-5 backdrop-blur-[2px]"
          onClick={() => setReaderModal(null)}
        >
          <div
            className="flex max-h-[88vh] w-full max-w-[780px] flex-col overflow-hidden rounded-[18px] bg-white shadow-2xl"
            style={{ border: "0.5px solid var(--edge-hairline)" }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Reader Header */}
            <div
              className="flex shrink-0 items-start justify-between gap-3 bg-[#FAFAFA] px-5 py-3.5"
              style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
            >
              <div className="flex min-w-0 items-start gap-2.5">
                <div className="mt-0.5 shrink-0">
                  <MailSenderAvatar
                    email={readerModal.fromEmail}
                    name={readerModal.fromName}
                    avatarUrl={readerModal.avatarUrl}
                    size={32}
                  />
                </div>
                <div className="min-w-0">
                  <h3 className="m-0 truncate text-[14.5px] font-semibold text-[#18181B]">
                    {readerModal.subject || "(无主题)"}
                  </h3>
                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11.5px] text-[#71717A]">
                    <span className="font-medium text-[#3F3F46]">{readerModal.fromName}</span>
                    <span className="truncate">&lt;{readerModal.fromEmail}&gt;</span>
                    <span>·</span>
                    <span>{readerModal.accountLabel}</span>
                    <span>·</span>
                    <span className="tp-tabular">{formatTimeShort(readerModal.timestampMs)}</span>
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setReaderModal(null)}
                title="关闭全文阅读"
                className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-[#E4E4E7]/70 text-[#52525B] hover:bg-[#E4E4E7] hover:text-[#18181B]"
              >
                <X size={14} />
              </button>
            </div>

            {/* Reader Scrollable Body */}
            <div className="flex-1 overflow-y-auto bg-white">
              {readerModal.htmlDoc ? (
                <HtmlEmailBubbleFrame
                  html={readerModal.htmlDoc}
                  id={`reader_${readerModal.id}`}
                  eager
                  collapsible={false}
                />
              ) : (
                <div className="px-6 py-5 text-[14px] leading-[1.75] text-[var(--ink-primary)]">
                  {readerModal.plainText ? (
                    <Markdown text={readerModal.plainText} />
                  ) : (
                    <span className="text-[var(--ink-muted)]">（无正文内容）</span>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
