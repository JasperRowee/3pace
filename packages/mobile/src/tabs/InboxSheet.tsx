import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ActionCardPayload,
  AppBootstrapSnapshot,
  InboxItem,
} from "@3pace/shared";
import { BotAvatar } from "@3pace/ui";
import {
  ArrowLeft,
  ArrowUp,
  AtSign,
  Bell,
  Check,
  Code2,
  Loader2,
  Lock,
  Mail,
  MessageSquare,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  X,
} from "lucide-react";
import type { MobileApiClient, MobileInboxEmailThreadMessage } from "../api.ts";
import { SwipeBackScreen } from "../components/SwipeBackScreen.tsx";
import { formatShortTime } from "../format.ts";
import { MobileRootHeader, type ConnectionState } from "../MobileHeader.tsx";

export interface InboxSheetProps {
  snapshot: AppBootstrapSnapshot;
  api: MobileApiClient;
  embeddedTab?: boolean;
  connectionState?: ConnectionState;
  cardStatusOverrides?: Record<string, ActionCardPayload["status"]>;
  onResolveCardLocal?: (
    cardId: string,
    status: Exclude<ActionCardPayload["status"], "pending">,
  ) => void;
  onOpenThread: (threadId: string) => void;
  onOpenTeam?: (projectId?: string | null) => void;
  onOpenMe?: () => void;
  onClose: () => void;
  onRefresh?: () => Promise<void>;
}

type InboxItemExt = InboxItem & {
  threadId?: string | null;
  groupName?: string | null;
  draftReply?: string | null;
  fromEmail?: string | null;
  subject?: string | null;
  emailSubject?: string | null;
  body?: string | null;
  syncedSummary?: string | null;
  metadata?: Record<string, unknown>;
};

interface MobileCollabEntry {
  id: string;
  conversationKey: string;
  kind: "user_note" | "bot_reply" | "bot_draft";
  botId?: string;
  botName?: string;
  content: string;
  timestampMs: number;
  draft?: {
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
  items: InboxItemExt[];
  latestItem: InboxItemExt;
  unreadCount: number;
  previewText: string;
  latestSubject: string;
  latestBody: string;
}

const EMAIL_CHANNELS = new Set<string>(["gmail", "email", "mail", "imap", "outlook"]);
const COLLAB_STORAGE_KEY = "3pace_mobile_hosted_mail_collab_v1";

const AVATAR_TONES = [
  { bg: "#EFF6FF", fg: "#1D4ED8" },
  { bg: "#ECFDF5", fg: "#047857" },
  { bg: "#F5F3FF", fg: "#6D28D9" },
  { bg: "#FFF1F2", fg: "#BE123C" },
  { bg: "#FEF3C7", fg: "#B45309" },
  { bg: "#F4F4F5", fg: "#3F3F46" },
];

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
    return { name: angle[1]!.trim() || angle[2]!.trim(), email: angle[2]!.trim().toLowerCase() };
  }
  if (trimmed.includes("@")) {
    return { name: trimmed.split("@")[0] || trimmed, email: trimmed.toLowerCase() };
  }
  return { name: trimmed || "未知发件人", email: trimmed.toLowerCase() };
}

function getInitials(text: string): string {
  const clean = text.replace(/["'<>]/g, "").trim();
  if (!clean) return "M";
  if (/[\u4e00-\u9fa5]/.test(clean)) return clean.slice(0, 1);
  const parts = clean.split(/[\s._-]+/).filter(Boolean);
  if (parts.length >= 2) return `${parts[0]![0]!}${parts[1]![0]!}`.toUpperCase();
  return clean.slice(0, 2).toUpperCase();
}

function isEmailItem(item: InboxItemExt): boolean {
  const ch = String(item.sourceChannel ?? "").toLowerCase();
  return String(item.kind) === "email" || EMAIL_CHANNELS.has(ch);
}

/** Exported helper used by ChatsTab unread badge calculation */
export function resolveMobileInboxBucket(item: InboxItem): "reminders" | "mailbox" {
  return isEmailItem(item as InboxItemExt) ? "mailbox" : "reminders";
}

function extractEmailInfo(item: InboxItemExt) {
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
    item.subject ||
    (typeof meta.subject === "string" ? meta.subject : "") ||
    item.title ||
    "(无主题)";
  const rawBody = item.body || item.summary || item.syncedSummary || "";
  return { senderName: parsed.name, senderEmail: email, subject, rawBody };
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function synthesizeGithubHtmlIfMatched(fromEmail: string, subject: string, plainText: string): string | null {
  if (!fromEmail.toLowerCase().includes("github.com")) return null;
  if (!/workflow|run failed|run succeeded|release/i.test(`${subject} ${plainText}`)) return null;
  const repoMatch = plainText.match(/Repository:\s*([^\s]+)/i) || subject.match(/^\[([^\]]+)\]/);
  const wfMatch = plainText.match(/Workflow:\s*([^\n]+?)(?:\s+Duration:|$)/i);
  const durMatch = plainText.match(/Duration:\s*([^\n]+?)(?:\s+Finished:|$)/i);
  const isFailed = /failed|error/i.test(`${subject} ${plainText}`);
  const repo = repoMatch?.[1] || "owner/repo";
  const workflow = wfMatch?.[1]?.trim() || "Release";
  const duration = durMatch?.[1]?.trim() || "20.0 seconds";
  const titleText = subject.replace(/^\[[^\]]+\]\s*/, "");
  const badgeBg = isFailed ? "#FEF2F2" : "#ECFDF5";
  const badgeFg = isFailed ? "#DC2626" : "#059669";
  return `<!doctype html><html><body style="margin:0;padding:8px;background:#fff;font-family:-apple-system,sans-serif;color:#1f2328;"><div style="border:1px solid #d0d7de;border-radius:10px;overflow:hidden;"><div style="display:flex;align-items:center;justify-content:space-between;padding:9px 12px;background:#f6f8fa;border-bottom:1px solid #d0d7de;"><span style="font-size:12px;font-weight:600;">${escapeHtml(repo)}</span><span style="font-size:10px;font-weight:600;padding:2px 7px;border-radius:999px;background:${badgeBg};color:${badgeFg};">${isFailed ? "✕ Run failed" : "✓ Succeeded"}</span></div><div style="padding:10px 12px;"><div style="font-size:12.5px;font-weight:600;margin-bottom:6px;">${escapeHtml(titleText)}</div><div style="font-size:11.5px;color:#57606a;">Workflow: <strong style="color:#1f2328;">${escapeHtml(workflow)}</strong> · ${escapeHtml(duration)}</div></div></div></body></html>`;
}

function extractSenderDomain(email: string): string | null {
  const m = (email || "").trim().toLowerCase().match(/@([a-z0-9.-]+\.[a-z]{2,})$/i);
  if (!m) return null;
  const host = m[1]!;
  // Strip common mail subdomains like mail., notifications., noreply., mg., em.
  const parts = host.split(".");
  if (parts.length >= 3 && /^(mail|email|notify|notifications|noreply|news|updates|bounce|mg|em|e|m|id|accounts?)$/.test(parts[0]!)) {
    return parts.slice(1).join(".");
  }
  return host;
}

function SenderAvatar({ email, name, size = 40 }: { email: string; name: string; size?: number }) {
  const [imgFailed, setImgFailed] = useState(false);
  const lower = (email || "").toLowerCase();
  const isGithub = lower.includes("github");
  const domain = extractSenderDomain(email);

  if (isGithub) {
    return (
      <span
        style={{
          width: size,
          height: size,
          borderRadius: 999,
          background: "#FFFFFF",
          border: "0.5px solid rgba(15,23,42,0.1)",
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          flexShrink: 0,
        }}
      >
        <svg width={Math.round(size * 0.52)} height={Math.round(size * 0.52)} viewBox="0 0 16 16" fill="#18181B">
          <path d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z" />
        </svg>
      </span>
    );
  }

  const isGenericWebmail = domain ? /^(gmail\.com|icloud\.com|qq\.com|163\.com|126\.com|outlook\.com|hotmail\.com|yahoo\.com|privaterelay\.appleid\.com)$/.test(domain) : true;

  if (domain && !isGenericWebmail && !imgFailed) {
    const iconUrl = `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=128`;
    return (
      <span
        style={{
          width: size,
          height: size,
          borderRadius: 999,
          background: "#FFFFFF",
          border: "0.5px solid rgba(15,23,42,0.1)",
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          overflow: "hidden",
          flexShrink: 0,
        }}
      >
        <img
          src={iconUrl}
          alt={name || domain}
          onError={() => setImgFailed(true)}
          style={{
            width: Math.round(size * 0.62),
            height: Math.round(size * 0.62),
            objectFit: "contain",
            display: "block",
          }}
        />
      </span>
    );
  }

  const tone = AVATAR_TONES[hashSeed(email || name) % AVATAR_TONES.length]!;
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

function ThreePaceMark({ size = 44 }: { size?: number }) {
  return (
    <span
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.3),
        background: "#18181B",
        color: "#FFFFFF",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        padding: Math.max(4, Math.round(size * 0.14)),
        boxSizing: "border-box",
      }}
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="192.5 169 95 22"
        width={Math.round(size * 0.78)}
        height={Math.round(size * 0.22)}
        fill="currentColor"
        aria-label="3pace"
        style={{ display: "block" }}
      >
        <path d="M252.05937,180.11035c-0.05801,-4.13102 2.65199,-6.93422 6.18051,-6.93422c2.72017,0 6.48314,0 8.60318,0c0.97007,0 1.62171,0.21105 1.60382,1.62158c-0.0107,0.84439 -0.68019,1.4755 -1.6038,1.47635c-2.40809,0.00223 -6.82256,0.00651 -7.93873,0.00894c-2.13625,0.00466 -3.69045,1.35639 -3.66248,3.49246c0.02813,2.1479 1.47963,3.62114 3.62764,3.60348c2.06826,-0.01701 7.47609,-0.0364 8.32753,-0.04341c0.82493,-0.00678 1.37357,0.61901 1.35338,1.44372c-0.0371,1.51547 -0.66258,1.66236 -1.66142,1.66236c-1.7267,0 -7.3933,0 -8.87524,0c-2.54889,0 -5.89002,-1.74737 -5.95439,-6.33126z" />
        <path d="M224.94856,186.42909c-1.48193,0 -4.09725,0 -5.82396,0c-0.99884,0 -1.69254,-0.66399 -1.66142,-1.66236c0.02571,-1.32704 0.52844,-1.4505 1.35338,-1.44372c0.85144,0.007 3.20799,0.0264 5.27625,0.04341c2.14802,0.01767 3.5995,-1.45557 3.62763,-3.60348c0.02798,-2.13607 -1.52623,-3.4878 -3.66248,-3.49246c-1.55643,-0.00339 -3.33292,-0.00727 -4.76197,-0.01038c-1.83549,-0.004 -2.87459,1.35838 -2.88818,3.19383c-0.01303,1.76008 -0.02906,8.20631 -0.04162,9.90084c-0.0058,0.7828 -0.50145,1.35682 -1.28427,1.35682c-0.61669,0 -2.11752,0 -2.11752,0c0,0 0,-9.022 0,-11.2921c0,-3.64723 2.38254,-6.25588 6.02976,-6.25588c2.15241,0 4.37678,0 5.72828,0c3.52852,0 6.23852,2.80321 6.18051,6.93422c-0.06437,4.58389 -3.4055,6.33125 -5.95439,6.33125z" />
        <path d="M269.31593,179.98125c-0.05801,-4.13102 2.65199,-6.93422 6.18051,-6.93422c0.75654,0 4.33979,0 7.34801,0c2.56783,0 4.39406,1.66032 4.42235,4.228c0.02557,2.32135 -1.83342,3.75072 -4.15489,3.76291c-2.66419,0.01399 -10.23876,0.05376 -10.23876,0.05376c0,0 0.01784,2.24596 2.6366,2.33147c3.1555,0.10303 8.21102,-0.11802 9.8513,-0.11347c0.81309,0.00226 1.28974,0.53935 1.29307,1.35244c0.06678,1.59834 -0.4348,1.81096 -1.40505,1.81096c-2.80349,0 -8.89877,0 -10.03228,0c-2.54889,0 -5.83649,-1.90795 -5.90086,-6.49184zM283.21918,178.20351c0.67943,0 1.07805,-0.30493 1.03636,-1.03637c-0.04182,-0.73373 -0.464,-1.19696 -1.03636,-1.19696c-0.20663,0 -4.36438,0.01698 -7.43853,-0.01278c-2.81141,-0.02722 -3.07287,2.44096 -3.07287,2.44096c0,0 9.93903,-0.19485 10.5114,-0.19485z" />
        <path d="M231.94221,180.17415c-0.05767,-4.10572 2.63584,-6.89891 6.14288,-6.90808c1.34327,-0.00351 3.55409,-0.00929 5.6934,-0.01489c3.62503,-0.00948 5.69791,2.57661 6.34253,6.14387c0.40772,2.25627 1.80562,7.08341 1.80562,7.08341c0,0 -2.17643,-0.03332 -2.78424,-0.04262c-0.49143,-0.00753 -0.74032,-0.34118 -0.8542,-0.8193c-0.29001,-1.21767 -0.83884,-3.55815 -1.1819,-5.24638c-0.48142,-2.36907 -1.80347,-4.0493 -3.62779,-4.04055c-1.42035,0.00681 -3.18603,0.01528 -4.73298,0.0227c-2.12324,0.01018 -3.66798,1.35772 -3.64018,3.48072c0.02796,2.13475 1.47062,3.59526 3.60556,3.57211c2.05567,-0.02228 4.57261,-0.04768 5.41887,-0.05685c0.81991,-0.00888 1.72731,0.02947 1.63637,1.4314c0.03094,0.9922 -0.94978,1.65396 -1.94254,1.65656c-1.71619,0.00449 -4.49032,0.01129 -5.96323,0.01514c-2.53337,0.00663 -5.85416,-1.7214 -5.91814,-6.27723z" />
        <path d="M192.86019,184.99025c0.24604,-0.82552 0.53802,-1.64183 1.51439,-1.6559c1.55617,-0.02244 8.39001,-0.10252 11.51554,-0.14758c1.28877,-0.01858 2.1954,-0.80245 2.22794,-2.09094c0.0346,-1.37003 -1.10708,-2.17713 -2.47755,-2.17926c-1.43069,-0.00223 -6.3797,-0.00804 -8.44463,-0.01126c-1.65479,-0.00128 -1.56975,-0.51732 -1.4093,-1.32728c0.23821,-1.20248 0.66684,-1.88092 1.72385,-1.87749c1.14154,0.00369 5.62532,0.01426 7.8797,0.02156c1.2363,0.004 2.29009,-0.61193 2.28028,-1.84819c-0.00628,-0.79104 -0.42237,-1.44504 -1.21344,-1.44503c-1.49624,0.00001 -8.09216,0.00004 -10.98197,0.00005c-0.88854,0.00001 -1.05521,-0.2546 -1.50744,-1.44462c-0.40885,-1.07586 0.30626,-1.69587 1.45719,-1.69587c2.83467,0 8.83794,0 10.96941,0c2.48221,0 4.41836,1.91468 4.44727,4.21032c0.02555,2.02869 -1.43239,3.5153 -1.43239,3.5153c0,0 1.88429,1.15225 1.9471,3.89423c0.07247,3.16365 -1.92313,5.52728 -5.08761,5.52728c-2.37838,0 -9.19052,0 -11.95553,0c-1.67465,0 -1.73173,-0.50953 -1.45282,-1.44532z" />
      </svg>
    </span>
  );
}

type CleanMailBlock =
  | { kind: "heading"; text: string }
  | { kind: "bullet"; text: string }
  | { kind: "para"; text: string };

/**
 * Strips all HTML, CSS, scripts, tracking links, and code noise from an email body
 * and returns comfortable, structured reader blocks (headings, bullets, paragraphs).
 */
function parseCleanEmailBlocks(raw: string, subject: string): CleanMailBlock[] {
  if (!raw || !raw.trim()) return [];
  const text = raw
    .replace(/<style[\s\S]*?<\/style>/gi, "\n")
    .replace(/<script[\s\S]*?<\/script>/gi, "\n")
    .replace(/<head[\s\S]*?<\/head>/gi, "\n")
    .replace(/<!--[\s\S]*?-->/g, "\n")
    .replace(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/gi, "\n## $1\n")
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, "\n• $1\n")
    .replace(/<(?:br|\/p|\/div|\/tr|\/section|\/article|\/table)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n) || 32))
    .replace(/[a-z0-9.#@_-]+\s*\{[^{}]{10,400}\}/gi, " ")
    .replace(/https?:\/\/\S{45,}/gi, "")
    .replace(/\r/g, "");

  const subjectNorm = (subject || "").trim().toLowerCase();
  const rawLines = text
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter((l) => {
      if (!l || l.length < 2) return false;
      if (/^[-_=*~·•]{3,}$/.test(l)) return false;
      if (/^(unsubscribe|view in browser|view this email|manage preferences|privacy policy|copyright\s*©|©\s*20\d\d)/i.test(l)) return false;
      if (subjectNorm && l.toLowerCase() === subjectNorm) return false;
      return true;
    });

  const blocks: CleanMailBlock[] = [];
  const seen = new Set<string>();
  for (const line of rawLines) {
    const key = line.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    if (line.startsWith("## ")) {
      const h = line.slice(3).trim();
      if (h) blocks.push({ kind: "heading", text: h });
    } else if (/^[•\-*]\s+/.test(line) || /^\d+\.\s+/.test(line)) {
      blocks.push({ kind: "bullet", text: line.replace(/^[•\-*]\s+/, "") });
    } else if (line.length <= 36 && /[:：]$/.test(line)) {
      blocks.push({ kind: "heading", text: line.replace(/[:：]$/, "") });
    } else {
      blocks.push({ kind: "para", text: line });
    }
    if (blocks.length >= 24) break;
  }
  return blocks;
}

/** Auto-height & auto-scale sandboxed HTML email frame (lazy-mounted + zero clipping on 600px tables!) */
function HtmlMailFrame({
  html,
  id,
  onHeightChange,
}: {
  html: string;
  id: string;
  onHeightChange?: () => void;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [mounted, setMounted] = useState(false);
  const [height, setHeight] = useState(140);
  const onChangeRef = useRef(onHeightChange);
  onChangeRef.current = onHeightChange;

  useEffect(() => {
    if (mounted) return;
    const el = hostRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setMounted(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setMounted(true);
          io.disconnect();
        }
      },
      { rootMargin: "220px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [mounted]);

  useEffect(() => {
    if (!mounted) return;
    const onMsg = (e: MessageEvent) => {
      const d = e.data as { __mMailFrame?: string; h?: number } | null;
      if (d?.__mMailFrame === id && typeof d.h === "number" && d.h > 20) {
        const nextH = Math.min(3200, Math.max(80, Math.ceil(d.h) + 8));
        setHeight((prev) => {
          if (Math.abs(prev - nextH) > 2) {
            requestAnimationFrame(() => onChangeRef.current?.());
            return nextH;
          }
          return prev;
        });
      }
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, [id, mounted]);

  const wrapped = useMemo(() => {
    const inject = `<style>html,body{margin:0!important;padding:0!important;background:#fff!important;overflow:hidden!important;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC",sans-serif!important;}img{max-width:100%!important;height:auto!important;}</style><script>(function(){function fit(){var b=document.body;if(!b)return;b.style.transform="";b.style.transformOrigin="top left";b.style.width="";var vw=window.innerWidth||300;var sw=Math.max(b.scrollWidth,document.documentElement.scrollWidth);var scale=sw>vw+2?(vw/sw):1;if(scale<0.99){b.style.width=sw+"px";b.style.transform="scale("+scale+")";}var sh=Math.max(b.scrollHeight,b.offsetHeight);parent.postMessage({__mMailFrame:${JSON.stringify(id)},h:Math.ceil(sh*scale)},"*");}window.addEventListener("load",fit);setTimeout(fit,80);setTimeout(fit,300);setTimeout(fit,800);if(typeof ResizeObserver!=="undefined"&&document.body){new ResizeObserver(fit).observe(document.body);}})();</script>`;
    return /<\/head>/i.test(html) ? html.replace(/<\/head>/i, `${inject}</head>`) : `${inject}${html}`;
  }, [html, id]);

  return (
    <div ref={hostRef} style={{ width: "100%", minHeight: 80 }}>
      {mounted ? (
        <iframe
          title={`m-html-${id}`}
          sandbox="allow-scripts"
          srcDoc={wrapped}
          scrolling="no"
          style={{ width: "100%", height, border: "none", display: "block", background: "#ffffff", overflow: "hidden" }}
        />
      ) : (
        <div style={{ height: 96, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11.5, color: "#A1A1AA" }}>
          加载邮件样式中…
        </div>
      )}
    </div>
  );
}

function extractRenderableHtml(rawBody: string, fromEmail: string, subject: string): string | null {
  const text = (rawBody || "").trim();
  const htmlStart = text.search(/<!doctype\s+html|<html[\s>]/i);
  if (htmlStart >= 0) {
    const candidate = text.slice(htmlStart).trim();
    if (/<\/body>|<\/html>/i.test(candidate)) return candidate;
  }
  if (/<(table|div|p|section|article)\b/i.test(text) && /<\/(table|div|p|section|article)>/i.test(text)) {
    return `<!doctype html><html><body style="margin:0;padding:10px;font-size:13px;line-height:1.6;color:#18181b;">${text}</body></html>`;
  }
  return synthesizeGithubHtmlIfMatched(fromEmail, subject, text);
}

function loadCollabStore(): MobileCollabEntry[] {
  try {
    const raw = localStorage.getItem(COLLAB_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as MobileCollabEntry[]) : [];
  } catch {
    return [];
  }
}

function saveCollabStore(entries: MobileCollabEntry[]): void {
  try {
    localStorage.setItem(COLLAB_STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // ignore
  }
}

export function InboxSheet({
  snapshot,
  api,
  embeddedTab = false,
  connectionState,
  onOpenMe,
  onClose,
  onRefresh,
}: InboxSheetProps) {
  // null = root list, "3pace-system" = system notifications, or senderEmail
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [accountFilter, setAccountFilter] = useState<"all" | "gmail">("all");
  const [search, setSearch] = useState("");
  const [scanning, setScanning] = useState(false);

  const [threadsByItem, setThreadsByItem] = useState<Record<string, MobileInboxEmailThreadMessage[]>>({});
  const fetchedRef = useRef<Set<string>>(new Set());
  const [mailRenderMode, setMailRenderMode] = useState<"reader" | "html">("reader");
  const [expandedMailIds, setExpandedMailIds] = useState<Record<string, boolean>>({});
  const [forcePlain, setForcePlain] = useState<Record<string, boolean>>({});

  // Internal @Bot collab & AI drafts (persisted locally)
  const [collabEntries, setCollabEntries] = useState<MobileCollabEntry[]>(() => loadCollabStore());
  const [draftEdits, setDraftEdits] = useState<Record<string, { subject: string; body: string }>>({});
  const [composerMode, setComposerMode] = useState<"collab" | "direct_mail">("collab");
  const [composerText, setComposerText] = useState("");
  const [mentionPopoverOpen, setMentionPopoverOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const composerTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const streamScrollRef = useRef<HTMLDivElement | null>(null);
  const streamInnerRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);

  const pinToBottom = useCallback(() => {
    if (!stickToBottomRef.current) return;
    const el = streamScrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, []);

  // Always lock to bottom on entering a conversation & whenever inner HTML bubbles resize!
  useEffect(() => {
    if (!activeKey) return;
    stickToBottomRef.current = true;
    pinToBottom();
    const t1 = window.setTimeout(pinToBottom, 50);
    const t2 = window.setTimeout(pinToBottom, 220);
    const t3 = window.setTimeout(pinToBottom, 550);

    const inner = streamInnerRef.current;
    let ro: ResizeObserver | null = null;
    if (inner && typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(() => {
        pinToBottom();
      });
      ro.observe(inner);
    }
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.clearTimeout(t3);
      ro?.disconnect();
    };
  }, [activeKey, collabEntries.length, Object.keys(threadsByItem).length, pinToBottom]);

  const primaryBot = useMemo(
    () =>
      (snapshot.me?.assistantBotId
        ? snapshot.bots.find((b) => b.id === snapshot.me?.assistantBotId)
        : null) ??
      snapshot.bots.find((b) => !b.isRemoteFriendBot) ??
      snapshot.bots[0] ??
      null,
    [snapshot.bots, snapshot.me?.assistantBotId],
  );

  const systemItems = useMemo(() => {
    return ((snapshot.inbox ?? []) as InboxItemExt[])
      .filter((i) => !isEmailItem(i))
      .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
  }, [snapshot.inbox]);

  const conversations = useMemo<SenderConversation[]>(() => {
    const raw = ((snapshot.inbox ?? []) as InboxItemExt[]).filter(isEmailItem);
    const map = new Map<string, SenderConversation>();
    for (const item of raw) {
      const info = extractEmailInfo(item);
      const key = info.senderEmail.toLowerCase();
      const existing = map.get(key);
      if (existing) {
        existing.items.push(item);
        if (!item.read) existing.unreadCount += 1;
      } else {
        map.set(key, {
          senderEmail: info.senderEmail,
          senderName: info.senderName,
          items: [item],
          latestItem: item,
          unreadCount: item.read ? 0 : 1,
          previewText: "",
          latestSubject: info.subject,
          latestBody: info.rawBody,
        });
      }
    }
    const list = Array.from(map.values()).map((conv) => {
      conv.items.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
      conv.latestItem = conv.items[0]!;
      const latest = extractEmailInfo(conv.latestItem);
      conv.latestSubject = latest.subject;
      conv.latestBody = latest.rawBody;
      const strippedPreview = latest.rawBody
        .replace(/<!--[\s\S]*?-->/g, " ")
        .replace(/<!doctype[\s\S]*?>/gi, "")
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/&(?:nbsp|zwnj|zwj|amp|lt|gt|quot);/gi, " ")
        .replace(/-->/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      conv.previewText = strippedPreview || latest.subject;
      return conv;
    });
    list.sort((a, b) => (b.latestItem.createdAt ?? 0) - (a.latestItem.createdAt ?? 0));
    return list;
  }, [snapshot.inbox]);

  const filteredConversations = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return conversations;
    return conversations.filter(
      (c) =>
        c.senderEmail.toLowerCase().includes(q) ||
        c.senderName.toLowerCase().includes(q) ||
        c.previewText.toLowerCase().includes(q),
    );
  }, [conversations, search]);

  const activeConversation = useMemo(
    () =>
      activeKey && activeKey !== "3pace-system"
        ? conversations.find((c) => c.senderEmail.toLowerCase() === activeKey) ?? null
        : null,
    [activeKey, conversations],
  );

  // Auto-grow composer textarea height
  useEffect(() => {
    const el = composerTextareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(120, Math.max(22, el.scrollHeight))}px`;
  }, [composerText, activeKey]);

  const insertBotMention = (botName: string) => {
    const token = `@${botName} `;
    setComposerMode("collab");
    setComposerText((prev) => {
      const el = composerTextareaRef.current;
      if (el && typeof el.selectionStart === "number" && typeof el.selectionEnd === "number") {
        const before = prev.slice(0, el.selectionStart);
        const after = prev.slice(el.selectionEnd);
        const spacer = before && !/\s$/.test(before) ? " " : "";
        return `${before}${spacer}${token}${after}`;
      }
      return prev ? `${prev}${/\s$/.test(prev) ? "" : " "}${token}` : token;
    });
    setMentionPopoverOpen(false);
    requestAnimationFrame(() => {
      composerTextareaRef.current?.focus();
    });
  };

  // Fetch full thread when opening a sender conversation
  useEffect(() => {
    setComposerMode("collab");
    setMentionPopoverOpen(false);
    setFeedback(null);
    if (!activeConversation) return;
    const latest = activeConversation.latestItem;
    if (fetchedRef.current.has(latest.id)) return;
    fetchedRef.current.add(latest.id);
    if (typeof api.fetchInboxEmailThread === "function") {
      void api.fetchInboxEmailThread(latest.id).then((res) => {
        if (res?.messages) {
          setThreadsByItem((p) => ({ ...p, [latest.id]: res.messages ?? [] }));
        }
      }).catch(() => {});
    }
  }, [activeConversation, api]);

  const handleSync = useCallback(async () => {
    if (scanning) return;
    setScanning(true);
    try {
      await onRefresh?.();
    } finally {
      setScanning(false);
    }
  }, [scanning, onRefresh]);

  const pushCollab = (newEntries: MobileCollabEntry[]) => {
    setCollabEntries((prev) => {
      const next = [...prev, ...newEntries];
      saveCollabStore(next);
      return next;
    });
  };

  const handleSendComposer = async (forceDraft = false) => {
    const text = composerText.trim();
    if (sending || (!text && !forceDraft) || !activeKey) return;
    setSending(true);
    setFeedback(null);

    try {
      if (activeKey === "3pace-system" || composerMode === "collab" || forceDraft) {
        const now = Date.now();
        const botName = primaryBot?.name || "AI 助手";
        const created: MobileCollabEntry[] = [];
        if (text) {
          created.push({
            id: `u_${now}`,
            conversationKey: activeKey,
            kind: "user_note",
            content: text,
            timestampMs: now,
          });
        }
        const wantsDraft =
          activeKey !== "3pace-system" &&
          (forceDraft || /草稿|拟|起草|帮我回|回复|draft|reply/i.test(text));

        if (wantsDraft && activeConversation) {
          const cleanSubject = activeConversation.latestSubject.toLowerCase().startsWith("re:")
            ? activeConversation.latestSubject
            : `Re: ${activeConversation.latestSubject}`;
          created.push({
            id: `b_${now + 1}`,
            conversationKey: activeKey,
            kind: "bot_draft",
            botId: primaryBot?.id,
            botName,
            content: `${botName} 已拟好邮件草稿，确认修改后可一键发送。`,
            timestampMs: now + 1,
            draft: {
              to: activeConversation.senderEmail,
              subject: cleanSubject,
              body: `Hi ${activeConversation.senderName},\n\n感谢来信（关于「${activeConversation.latestSubject}」）。我们已收到并正在跟进处理，稍后会同步具体进展。\n\nBest regards,\n${snapshot.me?.name || "Me"}`,
              status: "draft",
            },
          });
        } else {
          created.push({
            id: `b_${now + 1}`,
            conversationKey: activeKey,
            kind: "bot_reply",
            botId: primaryBot?.id,
            botName,
            content:
              activeKey === "3pace-system"
                ? `收到，我已查看 3pace 系统通知流。如需我帮你排查巡检异常或重新运行任务，直接告诉我即可（此会话仅内部协作，不会对外发邮件）。`
                : `已帮你结合与 ${activeConversation?.senderEmail} 的邮件上下文分析（内部协作气泡，不会发送给对方）。如需正式对外回复，点下方「✨ 拟草稿」即可生成可编辑草稿。`,
            timestampMs: now + 1,
          });
        }
        pushCollab(created);
        setComposerText("");
        return;
      }

      // Direct mail send
      if (!activeConversation) return;
      const target = activeConversation.latestItem;
      const res = await api.sendInboxEmailReply(target.id, {
        to: activeConversation.senderEmail,
        subject: activeConversation.latestSubject.toLowerCase().startsWith("re:")
          ? activeConversation.latestSubject
          : `Re: ${activeConversation.latestSubject}`,
        body: text,
      });
      if (res.ok) {
        setComposerText("");
        setFeedback({ ok: true, text: "已对外发送邮件" });
        await onRefresh?.();
      } else {
        setFeedback({ ok: false, text: res.error || "发送失败" });
      }
    } finally {
      setSending(false);
    }
  };

  const handleSendDraft = async (entry: MobileCollabEntry) => {
    if (!entry.draft || !activeConversation || sending) return;
    const edited = draftEdits[entry.id] ?? { subject: entry.draft.subject, body: entry.draft.body };
    setSending(true);
    setFeedback(null);
    try {
      const res = await api.sendInboxEmailReply(activeConversation.latestItem.id, {
        to: entry.draft.to,
        subject: edited.subject,
        body: edited.body,
      });
      if (res.ok) {
        setCollabEntries((prev) => {
          const next = prev.map((e) =>
            e.id === entry.id && e.draft
              ? { ...e, draft: { ...e.draft, subject: edited.subject, body: edited.body, status: "sent" as const, sentAt: Date.now() } }
              : e,
          );
          saveCollabStore(next);
          return next;
        });
        setFeedback({ ok: true, text: "草稿已正式发出" });
      } else {
        setFeedback({ ok: false, text: res.error || "发送失败" });
      }
    } finally {
      setSending(false);
    }
  };

  /* ------------------------------------------------------------------------ */
  /* Detail View (3pace System OR Sender Conversation)                        */
  /* ------------------------------------------------------------------------ */

  if (activeKey) {
    const isSystem = activeKey === "3pace-system";
    const convCollab = collabEntries.filter((e) => e.conversationKey === activeKey);

    return (
      <SwipeBackScreen onBack={() => setActiveKey(null)}>
        <div
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 70,
            background: "var(--m-bg, #ffffff)",
            color: "var(--m-ink, #18181b)",
            display: "flex",
            flexDirection: "column",
          }}
        >
          {/* Floating Frosted Glass Capsule Header (1:1 with ChatDetailScreen) */}
          <div
            className="tp-safe-top"
            style={{
              position: "sticky",
              top: 0,
              zIndex: 25,
              flexShrink: 0,
              background: "transparent",
              pointerEvents: "none",
            }}
          >
            <div style={{ padding: "6px 12px 4px", pointerEvents: "auto" }}>
              <div
                style={{
                  width: "100%",
                  height: 54,
                  borderRadius: 20,
                  background: "rgba(255,255,255,0.86)",
                  backdropFilter: "blur(26px) saturate(180%)",
                  WebkitBackdropFilter: "blur(26px) saturate(180%)",
                  border: "0.5px solid rgba(15,23,42,0.08)",
                  boxShadow: "0 8px 24px rgba(0,0,0,0.08)",
                  padding: "0 8px",
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  boxSizing: "border-box",
                }}
              >
                <button
                  type="button"
                  onClick={() => setActiveKey(null)}
                  aria-label="返回收件箱"
                  className="tp-tap"
                  style={{
                    width: 36,
                    minWidth: 36,
                    height: 36,
                    minHeight: 36,
                    borderRadius: 12,
                    border: "none",
                    background: "transparent",
                    color: "var(--m-ink, #18181b)",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    flexShrink: 0,
                    cursor: "pointer",
                  }}
                >
                  <ArrowLeft size={19.5} strokeWidth={2.1} />
                </button>

                <div
                  style={{
                    flex: 1,
                    minWidth: 0,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 6,
                  }}
                >
                  {isSystem ? (
                    <ThreePaceMark size={24} />
                  ) : (
                    <SenderAvatar
                      email={activeConversation?.senderEmail || activeKey}
                      name={activeConversation?.senderName || activeKey}
                      size={24}
                    />
                  )}
                  <span
                    style={{
                      fontSize: 14.5,
                      fontWeight: 650,
                      letterSpacing: "-0.015em",
                      color: "#18181B",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                      minWidth: 0,
                    }}
                  >
                    {isSystem
                      ? "3pace 系统通知"
                      : activeConversation?.senderName || activeConversation?.senderEmail || activeKey}
                  </span>
                </div>

                {!isSystem ? (
                  <div
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      padding: 2,
                      borderRadius: 999,
                      background: "var(--m-subtle, #f4f4f5)",
                      flexShrink: 0,
                    }}
                  >
                    {(
                      [
                        { id: "reader" as const, label: "正文" },
                        { id: "html" as const, label: "HTML" },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => {
                          setMailRenderMode(m.id);
                          setForcePlain({});
                        }}
                        style={{
                          height: 26,
                          padding: "0 9px",
                          borderRadius: 999,
                          border: "none",
                          background: mailRenderMode === m.id ? "#FFFFFF" : "transparent",
                          color: mailRenderMode === m.id ? "#18181B" : "#71717A",
                          fontSize: 11.5,
                          fontWeight: mailRenderMode === m.id ? 650 : 500,
                          boxShadow: mailRenderMode === m.id ? "0 1px 2px rgba(15,23,42,0.08)" : "none",
                          cursor: "pointer",
                        }}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                ) : (
                  <div style={{ width: 36, flexShrink: 0 }} />
                )}
              </div>
            </div>
          </div>

          {/* Stream Body (Pinned to bottom through ALL iframe resizes; only unpins when user manually touches/wheels up!) */}
          <div
            ref={streamScrollRef}
            onWheel={(e) => {
              if (e.deltaY < -4) stickToBottomRef.current = false;
              else {
                const el = streamScrollRef.current;
                if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 80) {
                  stickToBottomRef.current = true;
                }
              }
            }}
            onTouchMove={() => {
              const el = streamScrollRef.current;
              if (!el) return;
              stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
            }}
            style={{ flex: 1, overflowY: "auto", padding: "14px 12px 20px" }}
          >
            <div ref={streamInnerRef} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            {isSystem ? (
              systemItems.map((item) => (
                <div key={item.id} style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
                  <ThreePaceMark size={28} />
                  <div
                    style={{
                      flex: 1,
                      minWidth: 0,
                      padding: "11px 13px",
                      borderRadius: "16px 16px 16px 5px",
                      background: "var(--bg-elevated, #ffffff)",
                      border: "0.5px solid var(--edge-hairline, rgba(15,23,42,0.08))",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 4 }}>
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 11, fontWeight: 600, color: "var(--m-ink-2)" }}>
                        <Bell size={11} /> 3pace 系统
                      </span>
                      <span style={{ fontSize: 10.5, color: "var(--m-ink-3)" }}>
                        {formatShortTime(item.createdAt)}
                      </span>
                    </div>
                    <div style={{ fontSize: 13.5, fontWeight: 600, color: "var(--m-ink)", marginBottom: 4 }}>
                      {item.title || "系统通知"}
                    </div>
                    <div style={{ fontSize: 12.5, lineHeight: 1.6, color: "var(--m-ink-2)", whiteSpace: "pre-wrap" }}>
                      {(item.body || item.summary || "").slice(0, 420)}
                    </div>
                  </div>
                </div>
              ))
            ) : (
              activeConversation &&
              [...activeConversation.items].slice(0, 15).reverse().map((item) => {
                const info = extractEmailInfo(item);
                const threadMsgs = threadsByItem[item.id];
                const bodyText = threadMsgs?.[0]?.body || info.rawBody;
                const htmlDoc = extractRenderableHtml(bodyText, info.senderEmail, info.subject);
                const toggledOverride = forcePlain[item.id];
                const showHtml = Boolean(htmlDoc) && (toggledOverride !== undefined ? toggledOverride : mailRenderMode === "html");
                const cleanBlocks = !showHtml ? parseCleanEmailBlocks(bodyText, info.subject) : [];
                const isExpanded = Boolean(expandedMailIds[item.id]);
                const visibleBlocks = isExpanded ? cleanBlocks : cleanBlocks.slice(0, 5);
                const hasMoreBlocks = cleanBlocks.length > 5;
                return (
                  <div key={item.id} style={{ display: "flex", alignItems: "flex-end", gap: 8 }}>
                    <SenderAvatar email={info.senderEmail} name={info.senderName} size={28} />
                    <div style={{ flex: 1, minWidth: 0, maxWidth: "88%", display: "flex", flexDirection: "column", gap: 4 }}>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 4px" }}>
                        <span style={{ fontSize: 11, color: "var(--m-ink-3)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {info.senderName} · {formatShortTime(item.createdAt)}
                        </span>
                        {htmlDoc && (
                          <button
                            type="button"
                            onClick={() => setForcePlain((p) => ({ ...p, [item.id]: !showHtml }))}
                            style={{
                              border: "none",
                              background: "transparent",
                              color: "var(--m-ink-3)",
                              fontSize: 10.5,
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 3,
                              cursor: "pointer",
                              flexShrink: 0,
                            }}
                          >
                            <Code2 size={10.5} />
                            {showHtml ? "切回正文" : "原 HTML"}
                          </button>
                        )}
                      </div>
                      <div
                        style={{
                          borderRadius: "16px 16px 16px 5px",
                          background: "var(--bg-elevated, #ffffff)",
                          border: "0.5px solid var(--edge-hairline, rgba(15,23,42,0.08))",
                          boxShadow: "0 1px 4px rgba(15,23,42,0.03)",
                          overflow: "hidden",
                        }}
                      >
                        {showHtml && htmlDoc ? (
                          <div style={{ padding: 4 }}>
                            <HtmlMailFrame html={htmlDoc} id={item.id} onHeightChange={pinToBottom} />
                          </div>
                        ) : (
                          <div style={{ padding: "12px 14px", display: "flex", flexDirection: "column", gap: 7 }}>
                            <div style={{ fontSize: 14, fontWeight: 650, color: "#18181B", lineHeight: 1.4, letterSpacing: "-0.01em" }}>
                              {info.subject}
                            </div>

                            {visibleBlocks.length > 0 ? (
                              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                                {visibleBlocks.map((blk, bIdx) => {
                                  if (blk.kind === "heading") {
                                    return (
                                      <div key={bIdx} style={{ fontSize: 12.5, fontWeight: 650, color: "#18181B", marginTop: bIdx > 0 ? 4 : 0 }}>
                                        {blk.text}
                                      </div>
                                    );
                                  }
                                  if (blk.kind === "bullet") {
                                    return (
                                      <div key={bIdx} style={{ display: "flex", alignItems: "flex-start", gap: 6, fontSize: 13, lineHeight: 1.6, color: "#3F3F46" }}>
                                        <span style={{ color: "#A1A1AA", marginTop: 1 }}>•</span>
                                        <span style={{ flex: 1, wordBreak: "break-word" }}>{blk.text}</span>
                                      </div>
                                    );
                                  }
                                  return (
                                    <div key={bIdx} style={{ fontSize: 13, lineHeight: 1.62, color: "#3F3F46", wordBreak: "break-word" }}>
                                      {blk.text}
                                    </div>
                                  );
                                })}
                              </div>
                            ) : (
                              <div style={{ fontSize: 12.5, color: "#A1A1AA" }}>（此邮件无纯文本正文，可点右上角「原 HTML」查看）</div>
                            )}

                            {hasMoreBlocks && (
                              <button
                                type="button"
                                onClick={() => setExpandedMailIds((prev) => ({ ...prev, [item.id]: !prev[item.id] }))}
                                style={{
                                  alignSelf: "flex-start",
                                  marginTop: 2,
                                  padding: "2px 0",
                                  border: "none",
                                  background: "transparent",
                                  color: "#71717A",
                                  fontSize: 11.5,
                                  fontWeight: 600,
                                  cursor: "pointer",
                                }}
                              >
                                {isExpanded ? "收起内容" : `展开全文（共 ${cleanBlocks.length} 段）`}
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })
            )}

            {/* Internal @Bot Collab & Editable AI Draft Bubbles */}
            {convCollab.map((entry) => {
              if (entry.kind === "bot_draft" && entry.draft?.status === "sent") {
                return (
                  <div key={entry.id} style={{ display: "flex", justifyContent: "flex-end" }}>
                    <div style={{ maxWidth: "85%", padding: "10px 13px", borderRadius: 16, background: "#dcfce7", color: "#111315", fontSize: 12.5, lineHeight: 1.6 }}>
                      <div style={{ fontSize: 11, fontWeight: 600, opacity: 0.7, marginBottom: 3 }}>{entry.draft.subject}</div>
                      <div style={{ whiteSpace: "pre-wrap" }}>{entry.draft.body}</div>
                      <div style={{ marginTop: 4, fontSize: 10, opacity: 0.6, textAlign: "right" }}>✓ 已发送邮件</div>
                    </div>
                  </div>
                );
              }

              if (entry.kind === "user_note") {
                return (
                  <div key={entry.id} style={{ display: "flex", justifyContent: "flex-end" }}>
                    <div
                      style={{
                        maxWidth: "82%",
                        padding: "9px 12px",
                        borderRadius: 15,
                        background: "var(--m-subtle, #f4f4f5)",
                        border: "1px dashed rgba(15,23,42,0.18)",
                        fontSize: 12.5,
                        lineHeight: 1.55,
                      }}
                    >
                      <div>{entry.content}</div>
                      <div style={{ marginTop: 4, fontSize: 10, color: "var(--m-ink-3)", display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 3 }}>
                        <Lock size={9} /> 内部讨论 · 未对外发送
                      </div>
                    </div>
                  </div>
                );
              }

              if (entry.kind === "bot_draft" && entry.draft) {
                const edited = draftEdits[entry.id] ?? { subject: entry.draft.subject, body: entry.draft.body };
                return (
                  <div
                    key={entry.id}
                    style={{
                      borderRadius: 16,
                      border: "1px dashed rgba(24,24,27,0.28)",
                      background: "var(--bg-elevated, #ffffff)",
                      overflow: "hidden",
                    }}
                  >
                    <div style={{ padding: "8px 12px", background: "var(--m-subtle, #f4f4f5)", display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 11 }}>
                      <span style={{ fontWeight: 600, display: "inline-flex", alignItems: "center", gap: 4 }}>
                        <Sparkles size={11} /> {entry.botName || "AI 助手"} 拟好的草稿
                      </span>
                      <span style={{ color: "var(--m-ink-3)" }}>可修改后发送</span>
                    </div>
                    <div style={{ padding: "10px 12px", display: "flex", flexDirection: "column", gap: 8 }}>
                      <input
                        value={edited.subject}
                        onChange={(e) => setDraftEdits((p) => ({ ...p, [entry.id]: { ...edited, subject: e.target.value } }))}
                        style={{
                          width: "100%",
                          border: "none",
                          borderBottom: "0.5px solid var(--edge-hairline)",
                          paddingBottom: 6,
                          fontSize: 12.5,
                          fontWeight: 600,
                          background: "transparent",
                          color: "var(--m-ink)",
                          outline: "none",
                        }}
                      />
                      <textarea
                        rows={4}
                        value={edited.body}
                        onChange={(e) => setDraftEdits((p) => ({ ...p, [entry.id]: { ...edited, body: e.target.value } }))}
                        style={{
                          width: "100%",
                          border: "none",
                          fontSize: 12.5,
                          lineHeight: 1.55,
                          background: "transparent",
                          color: "var(--m-ink)",
                          outline: "none",
                          resize: "none",
                        }}
                      />
                      <div style={{ display: "flex", justifyContent: "flex-end" }}>
                        <button
                          type="button"
                          disabled={sending}
                          onClick={() => void handleSendDraft(entry)}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 5,
                            height: 32,
                            padding: "0 14px",
                            borderRadius: 999,
                            border: "none",
                            background: "#18181b",
                            color: "#ffffff",
                            fontSize: 12,
                            fontWeight: 600,
                            cursor: "pointer",
                          }}
                        >
                          <Send size={11.5} />
                          <span>一键发送邮件</span>
                        </button>
                      </div>
                    </div>
                  </div>
                );
              }

              return (
                <div key={entry.id} style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
                  {primaryBot && <BotAvatar bot={primaryBot} size={24} state="idle" />}
                  <div
                    style={{
                      flex: 1,
                      padding: "10px 12px",
                      borderRadius: 15,
                      background: "var(--m-subtle, #f4f4f5)",
                      border: "1px dashed rgba(15,23,42,0.16)",
                      fontSize: 12.5,
                      lineHeight: 1.55,
                    }}
                  >
                    <div style={{ fontSize: 10.5, fontWeight: 600, color: "var(--m-ink-3)", marginBottom: 3 }}>
                      {entry.botName || "AI 助手"} · 内部协作
                    </div>
                    <div>{entry.content}</div>
                  </div>
                </div>
              );
            })}
            </div>
          </div>

          {/* Bottom Safe Composer */}
          <div
            style={{
              position: "relative",
              padding: "8px 12px max(12px, var(--tp-safe-bottom, 0px), env(safe-area-inset-bottom, 0px))",
              borderTop: "0.5px solid var(--edge-hairline, rgba(15,23,42,0.08))",
              background: "var(--m-bg, #ffffff)",
            }}
          >
            {feedback && (
              <div
                style={{
                  marginBottom: 8,
                  fontSize: 11.5,
                  color: feedback.ok ? "#047857" : "#b91c1c",
                  display: "flex",
                  alignItems: "center",
                  gap: 4,
                }}
              >
                {feedback.ok && <Check size={12} />}
                <span>{feedback.text}</span>
              </div>
            )}

            {!isSystem && (
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
                <div style={{ display: "inline-flex", padding: 2, borderRadius: 999, background: "var(--m-subtle, #f4f4f5)" }}>
                  <button
                    type="button"
                    onClick={() => setComposerMode("collab")}
                    style={{
                      height: 24,
                      padding: "0 10px",
                      borderRadius: 999,
                      border: "none",
                      background: composerMode === "collab" ? "#ffffff" : "transparent",
                      color: composerMode === "collab" ? "#18181b" : "#71717a",
                      fontSize: 11,
                      fontWeight: 600,
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 4,
                      cursor: "pointer",
                    }}
                  >
                    <MessageSquare size={10} /> 内部 @Bot
                  </button>
                  <button
                    type="button"
                    onClick={() => setComposerMode("direct_mail")}
                    style={{
                      height: 24,
                      padding: "0 10px",
                      borderRadius: 999,
                      border: "none",
                      background: composerMode === "direct_mail" ? "#18181b" : "transparent",
                      color: composerMode === "direct_mail" ? "#ffffff" : "#71717a",
                      fontSize: 11,
                      fontWeight: 600,
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 4,
                      cursor: "pointer",
                    }}
                  >
                    <Mail size={10} /> 直接回邮件
                  </button>
                </div>

                {composerMode === "collab" && (
                  <button
                    type="button"
                    onClick={() => void handleSendComposer(true)}
                    style={{
                      height: 26,
                      padding: "0 10px",
                      borderRadius: 999,
                      border: "none",
                      background: "var(--m-subtle, #f4f4f5)",
                      color: "var(--m-ink)",
                      fontSize: 11,
                      fontWeight: 600,
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 4,
                      cursor: "pointer",
                    }}
                  >
                    <Sparkles size={10.5} /> 拟草稿
                  </button>
                )}
              </div>
            )}

            <div style={{ position: "relative" }}>
              {/* Compact @Bot Quick-Mention Popover */}
              {mentionPopoverOpen && (
                <div
                  style={{
                    position: "absolute",
                    bottom: "calc(100% + 8px)",
                    left: 0,
                    minWidth: 204,
                    maxWidth: 280,
                    maxHeight: 220,
                    overflowY: "auto",
                    padding: 6,
                    borderRadius: 16,
                    background: "#FFFFFF",
                    border: "0.5px solid rgba(15,23,42,0.12)",
                    boxShadow: "0 10px 28px rgba(15,23,42,0.12)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 2,
                    zIndex: 25,
                  }}
                >
                  <div
                    style={{
                      padding: "4px 8px 5px",
                      fontSize: 10.5,
                      fontWeight: 600,
                      color: "#71717A",
                    }}
                  >
                    选择要 @ 的助理
                  </div>
                  {(snapshot.bots ?? []).length > 0 ? (
                    snapshot.bots.map((bot) => (
                      <button
                        key={bot.id}
                        type="button"
                        onClick={() => insertBotMention(bot.name)}
                        className="tp-tap"
                        style={{
                          width: "100%",
                          display: "flex",
                          alignItems: "center",
                          gap: 8,
                          padding: "7px 8px",
                          borderRadius: 11,
                          border: "none",
                          background: "transparent",
                          color: "#18181B",
                          textAlign: "left",
                          cursor: "pointer",
                        }}
                      >
                        <BotAvatar bot={bot} size={22} state="idle" />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div
                            style={{
                              fontSize: 12.5,
                              fontWeight: 600,
                              color: "#18181B",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {bot.name}
                          </div>
                          {(bot.title || bot.model) && (
                            <div
                              style={{
                                fontSize: 10.5,
                                color: "#71717A",
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                              }}
                            >
                              {bot.title || bot.model}
                            </div>
                          )}
                        </div>
                      </button>
                    ))
                  ) : (
                    <button
                      type="button"
                      onClick={() => insertBotMention(primaryBot?.name || "AI 助手")}
                      className="tp-tap"
                      style={{
                        width: "100%",
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        padding: "7px 8px",
                        borderRadius: 11,
                        border: "none",
                        background: "transparent",
                        color: "#18181B",
                        fontSize: 12.5,
                        fontWeight: 600,
                        textAlign: "left",
                        cursor: "pointer",
                      }}
                    >
                      <span>@{primaryBot?.name || "AI 助手"}</span>
                    </button>
                  )}
                </div>
              )}

              {/* Rounded Capsule Composer Container */}
              <div
                style={{
                  borderRadius: 22,
                  background: "#FFFFFF",
                  border: "0.5px solid rgba(15,23,42,0.12)",
                  boxShadow: "0 2px 10px rgba(15,23,42,0.05)",
                  padding: "10px 10px 8px 14px",
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                }}
              >
                <textarea
                  ref={composerTextareaRef}
                  rows={1}
                  value={composerText}
                  onChange={(e) => setComposerText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void handleSendComposer(false);
                    }
                  }}
                  placeholder={
                    isSystem || composerMode === "collab"
                      ? "@助理拟草稿，或直接输入…"
                      : `直接回复邮件给 ${activeConversation?.senderEmail}…`
                  }
                  style={{
                    width: "100%",
                    border: "none",
                    background: "transparent",
                    fontSize: 14,
                    lineHeight: 1.45,
                    color: "#18181B",
                    outline: "none",
                    resize: "none",
                    maxHeight: 120,
                    overflowY: "auto",
                    padding: 0,
                    fontFamily: "inherit",
                  }}
                />
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <button
                    type="button"
                    aria-label="@ 提及助理"
                    onClick={() => setMentionPopoverOpen((v) => !v)}
                    className="tp-tap"
                    style={{
                      width: 30,
                      height: 30,
                      minWidth: 30,
                      minHeight: 30,
                      borderRadius: 999,
                      border: "none",
                      background: mentionPopoverOpen ? "#18181B" : "#F4F4F5",
                      color: mentionPopoverOpen ? "#FFFFFF" : "#52525B",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      cursor: "pointer",
                      flexShrink: 0,
                    }}
                  >
                    <AtSign size={14} strokeWidth={2.1} />
                  </button>
                  <button
                    type="button"
                    aria-label="发送"
                    disabled={sending || !composerText.trim()}
                    onClick={() => void handleSendComposer(false)}
                    className="tp-tap"
                    style={{
                      width: 32,
                      height: 32,
                      minWidth: 32,
                      minHeight: 32,
                      borderRadius: 999,
                      border: "none",
                      background: composerText.trim() ? "#18181B" : "#E4E4E7",
                      color: composerText.trim() ? "#FFFFFF" : "#A1A1AA",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      cursor: composerText.trim() && !sending ? "pointer" : "default",
                      flexShrink: 0,
                    }}
                  >
                    {sending ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : (
                      <ArrowUp size={15} strokeWidth={2.3} />
                    )}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </SwipeBackScreen>
    );
  }

  /* ------------------------------------------------------------------------ */
  /* Root Hosted Mailbox List View (Matches ChatsTab 1:1 when embeddedTab!)   */
  /* ------------------------------------------------------------------------ */

  const rootBody = (
    <div
      style={
        embeddedTab
          ? {
              display: "flex",
              flexDirection: "column",
              height: "100%",
              background: "var(--m-bg, #ffffff)",
              color: "var(--m-ink, #18181b)",
            }
          : {
              position: "fixed",
              inset: 0,
              zIndex: 60,
              background: "var(--m-bg, #ffffff)",
              color: "var(--m-ink, #18181b)",
              display: "flex",
              flexDirection: "column",
            }
      }
    >
      {embeddedTab ? (
        <MobileRootHeader
          title="邮件"
          userName={snapshot.me.name}
          connectionState={connectionState}
          onPressAvatar={onOpenMe}
          rightAction={
            <button
              type="button"
              onClick={() => void handleSync()}
              aria-label="同步邮件"
              className="tp-tap"
              style={{
                width: 32,
                height: 32,
                borderRadius: 999,
                border: "none",
                background: "transparent",
                color: "var(--m-ink-2)",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <RefreshCw size={15} className={scanning ? "animate-spin" : ""} />
            </button>
          }
        />
      ) : (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "12px 16px",
            borderBottom: "0.5px solid var(--edge-hairline, rgba(15,23,42,0.08))",
          }}
        >
          <button
            type="button"
            onClick={onClose}
            className="tp-tap"
            style={{
              width: 34,
              height: 34,
              borderRadius: 999,
              border: "none",
              background: "var(--m-subtle, #f4f4f5)",
              color: "var(--m-ink)",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <ArrowLeft size={16} />
          </button>
          <div style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 15, fontWeight: 600 }}>
            <span>托管邮箱</span>
            <span style={{ width: 6, height: 6, borderRadius: 999, background: "#10B981" }} />
          </div>
          <button
            type="button"
            onClick={() => void handleSync()}
            className="tp-tap"
            style={{
              width: 34,
              height: 34,
              borderRadius: 999,
              border: "none",
              background: "var(--m-subtle, #f4f4f5)",
              color: "var(--m-ink)",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <RefreshCw size={14} className={scanning ? "animate-spin" : ""} />
          </button>
        </div>
      )}

      {/* Scrollable Mail Stream matching ChatsTab & ChatThreadRow pixel-for-pixel */}
      <div
        style={{
          flex: 1,
          overflowY: "auto",
          paddingBottom: embeddedTab
            ? "calc(var(--m-tabbar-h, 88px) + 18px)"
            : "24px",
          display: "flex",
          flexDirection: "column",
        }}
      >
        {/* Pinned Top Hero Card: 3pace System Notifications (Matches Assistant Card in ChatsTab 1:1) */}
        <div className="tp-hairline-b" style={{ padding: "10px 16px 14px", background: "var(--m-canvas)" }}>
          <button
            type="button"
            onClick={() => setActiveKey("3pace-system")}
            className="tp-tap"
            style={{
              width: "100%",
              border: "0.5px solid var(--edge-hairline)",
              borderRadius: 22,
              background: "var(--bg-elevated)",
              boxShadow: "0 2px 10px rgba(0, 0, 0, 0.04)",
              padding: "16px 18px 14px",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: 6,
              textAlign: "center",
            }}
          >
            <ThreePaceMark size={52} />
            <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 2 }}>
              <span
                style={{
                  fontSize: 15.5,
                  fontWeight: 500,
                  letterSpacing: "-0.015em",
                  color: "var(--m-ink)",
                }}
              >
                3pace
              </span>
              <span
                style={{
                  fontSize: 10.5,
                  fontWeight: 500,
                  padding: "1.5px 7px",
                  borderRadius: 999,
                  background: "var(--m-surface)",
                  color: "var(--m-ink-3)",
                  border: "0.5px solid var(--m-hairline)",
                }}
              >
                系统通知 · {systemItems.length}
              </span>
            </div>
            <div
              style={{
                maxWidth: "90%",
                fontSize: 12.5,
                color: "var(--m-ink-3)",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                lineHeight: 1.35,
              }}
            >
              {systemItems[systemItems.length - 1]?.title || "暂无新系统通知"}
            </div>
          </button>
        </div>

        {/* Account Filter Pills + Search */}
        <div
          className="tp-hairline-b"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            padding: "9px 16px",
            background: "var(--m-canvas)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            {(
              [
                { id: "all" as const, label: "全部" },
                { id: "gmail" as const, label: "Gmail" },
              ] as const
            ).map((acc) => (
              <button
                key={acc.id}
                type="button"
                onClick={() => setAccountFilter(acc.id)}
                style={{
                  height: 28,
                  padding: "0 11px",
                  borderRadius: 999,
                  border: "none",
                  background: accountFilter === acc.id ? "#18181b" : "var(--m-subtle, #f4f4f5)",
                  color: accountFilter === acc.id ? "#ffffff" : "var(--m-ink-2)",
                  fontSize: 12,
                  fontWeight: 550,
                  cursor: "pointer",
                }}
              >
                {acc.label}
              </button>
            ))}
          </div>

          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              height: 28,
              width: 150,
              padding: "0 10px",
              borderRadius: 999,
              background: "var(--m-subtle, #f4f4f5)",
            }}
          >
            <Search size={11.5} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索邮箱…"
              style={{
                flex: 1,
                minWidth: 0,
                border: "none",
                background: "transparent",
                fontSize: 12,
                color: "var(--m-ink)",
                outline: "none",
              }}
            />
            {search && (
              <button type="button" onClick={() => setSearch("")} style={{ border: "none", background: "transparent", color: "var(--m-ink-3)", padding: 0 }}>
                <X size={11.5} />
              </button>
            )}
          </div>
        </div>

        {/* Grouped Sender Mail Conversations (Matches ChatThreadRow 1:1) */}
        <div style={{ display: "flex", flexDirection: "column" }}>
          {filteredConversations.map((conv) => (
            <button
              key={conv.senderEmail}
              type="button"
              onClick={() => setActiveKey(conv.senderEmail.toLowerCase())}
              className="tp-tap tp-hairline-b"
              style={{
                width: "100%",
                padding: "11px 16px",
                border: "none",
                background: "transparent",
                display: "flex",
                alignItems: "center",
                gap: 12,
                textAlign: "left",
              }}
            >
              <SenderAvatar email={conv.senderEmail} name={conv.senderName} size={44} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <span
                    style={{
                      fontSize: 15,
                      fontWeight: 500,
                      color: "var(--m-ink)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {conv.senderEmail}
                  </span>
                  <span
                    className="tp-tabular"
                    style={{ marginLeft: "auto", fontSize: 11.5, color: "var(--m-ink-3)", flexShrink: 0 }}
                  >
                    {formatShortTime(conv.latestItem.createdAt)}
                  </span>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 3 }}>
                  <span
                    style={{
                      flex: 1,
                      minWidth: 0,
                      fontSize: 13,
                      color: "var(--m-ink-3)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {conv.previewText}
                  </span>
                  {conv.unreadCount > 0 && (
                    <span
                      className="tp-tabular"
                      style={{
                        minWidth: 18,
                        height: 18,
                        padding: "0 5.5px",
                        borderRadius: 999,
                        background: "var(--m-capsule-bg, #18181b)",
                        color: "var(--m-capsule-ink, #ffffff)",
                        fontSize: 11,
                        fontWeight: 600,
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        flexShrink: 0,
                      }}
                    >
                      {conv.unreadCount}
                    </span>
                  )}
                </div>
              </div>
            </button>
          ))}
        </div>
      </div>
    </div>
  );

  if (embeddedTab) return rootBody;
  return <SwipeBackScreen onBack={onClose}>{rootBody}</SwipeBackScreen>;
}
