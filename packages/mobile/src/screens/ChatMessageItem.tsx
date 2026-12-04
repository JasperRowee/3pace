import React, { useMemo, useState } from "react";
import type {
  ActionCardPayload,
  Bot,
  ChatAttachment,
  FileContextCapsule,
  Friend,
  Message,
  SkillItem,
  SkillSharePayload,
} from "@3pace/shared";
import { BotAvatar, PersonAvatar, botInk } from "@3pace/ui";
import { Check, ChevronDown, ChevronRight, Download, FileCode2, FileSpreadsheet, FileText, Loader2, Sparkles, Square, Wrench, X } from "lucide-react";
import { appendAuthTokenToUrl } from "../api.ts";
import { formatShortTime } from "../format.ts";
import { isTtsSupported, speakMessage } from "../lib/tts.ts";
import { MobileActionCard } from "./MobileActionCard.tsx";
import {
  isTaskCardConfirmed,
  MobileBlindResultCard,
  MobileLiveTaskCard,
  type TaskCardActionResult,
} from "./MobileLiveTaskCard.tsx";

const STOPPED_GENERATION_MARKER = "（已手动停止生成）";
const DIGEST_TOOLS_HEADER_RE = /^\s*\[digest\]\s*[·•|/-]?\s*tools?\s*[:：]\s*([^\n]+)(?:\r?\n+|$)/i;

interface RecordedToolCall {
  id: string;
  name: string;
  summary?: string;
  status: "running" | "done";
}

function parseBotMessagePresentation(msg: Message): {
  toolCalls: RecordedToolCall[];
  bodyText: string;
  isStopped: boolean;
} {
  const rawText = msg.text ?? "";
  const recorded = Array.isArray((msg as Message & { toolCalls?: RecordedToolCall[] }).toolCalls)
    ? ((msg as Message & { toolCalls?: RecordedToolCall[] }).toolCalls ?? []).filter(
        (item): item is RecordedToolCall => Boolean(item && typeof item.name === "string" && item.name.trim()),
      )
    : [];

  let strippedText = rawText;
  let digestToolCalls: RecordedToolCall[] = [];
  const digestMatch = rawText.match(DIGEST_TOOLS_HEADER_RE);
  if (digestMatch) {
    strippedText = rawText.slice(digestMatch[0].length);
    const names = (digestMatch[1] ?? "")
      .split(/[,，/·•|]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    digestToolCalls = names.map((name, idx) => ({
      id: `digest-${idx}-${name}`,
      name,
      summary: `已调用 ${name}`,
      status: "done",
    }));
  }

  const trimmed = strippedText.trim();
  let isStopped = false;
  let bodyText = strippedText;
  if (trimmed === STOPPED_GENERATION_MARKER) {
    isStopped = true;
    bodyText = "";
  } else if (trimmed.endsWith(STOPPED_GENERATION_MARKER)) {
    isStopped = true;
    bodyText = trimmed.slice(0, -STOPPED_GENERATION_MARKER.length).trimEnd();
  }

  return {
    toolCalls: recorded.length > 0 ? recorded : digestToolCalls,
    bodyText,
    isStopped,
  };
}

function CompactReplyQuote({ quotedMsg, align = "left" }: { quotedMsg: Message; align?: "left" | "right" }) {
  const sender =
    quotedMsg.senderName ??
    (quotedMsg.role === "user" ? "我" : quotedMsg.role === "bot" ? "AI" : "系统");
  const preview = (quotedMsg.text ?? "")
    .replace(DIGEST_TOOLS_HEADER_RE, "")
    .replace(/\s+/g, " ")
    .trim();
  const display = preview || (quotedMsg.attachments?.length ? `[附件] ${quotedMsg.attachments[0]?.name ?? ""}` : "引用消息");

  return (
    <div
      style={{
        maxWidth: 240,
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        padding: "2px 8px",
        borderLeft: "2px solid var(--m-border-strong)",
        borderRadius: 4,
        background: "transparent",
        color: "var(--m-ink-3)",
        fontSize: 11.5,
        lineHeight: 1.35,
        alignSelf: align === "right" ? "flex-end" : "flex-start",
        marginBottom: 2,
      }}
    >
      <span
        style={{
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        }}
      >
        <span style={{ fontWeight: 600, color: "var(--m-ink-2)" }}>{sender}</span>
        <span>：{display}</span>
      </span>
    </div>
  );
}

function MobileToolCallCapsule({ toolCalls }: { toolCalls: RecordedToolCall[] }) {
  const [expanded, setExpanded] = useState(false);
  if (toolCalls.length === 0) return null;

  const runningTool = [...toolCalls].reverse().find((t) => t.status === "running");
  const uniqueNames = Array.from(new Set(toolCalls.map((t) => t.name.trim()).filter(Boolean)));
  const previewNames =
    uniqueNames.length <= 3
      ? uniqueNames.join(" / ")
      : `${uniqueNames.slice(0, 3).join(" / ")} +${uniqueNames.length - 3}`;
  const label = runningTool
    ? runningTool.summary?.startsWith("正在")
      ? runningTool.summary
      : `正在调用工具: ${runningTool.name}…`
    : `已调用 ${toolCalls.length} 个工具${previewNames ? ` · ${previewNames}` : ""}`;

  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", maxWidth: "100%" }}>
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 6,
          maxWidth: "100%",
          padding: "5px 10px",
          borderRadius: 999,
          border: "1px solid var(--m-border)",
          background: "var(--m-subtle)",
          color: "var(--m-ink-2)",
          fontSize: 11.5,
          fontWeight: 550,
          cursor: "pointer",
        }}
      >
        {runningTool ? (
          <span style={{ width: 6, height: 6, borderRadius: 999, background: "#16A34A", flexShrink: 0 }} />
        ) : (
          <Wrench size={11} style={{ opacity: 0.72, flexShrink: 0 }} />
        )}
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{label}</span>
        {expanded ? <ChevronDown size={12} style={{ flexShrink: 0 }} /> : <ChevronRight size={12} style={{ flexShrink: 0 }} />}
      </button>

      {expanded && (
        <div
          style={{
            marginTop: 6,
            padding: "8px 11px",
            borderRadius: 12,
            border: "1px solid var(--m-border)",
            background: "var(--m-card-soft)",
            display: "flex",
            flexDirection: "column",
            gap: 5,
            width: "100%",
            maxWidth: 320,
          }}
        >
          {toolCalls.map((step) => (
            <div key={step.id} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11.5 }}>
              <span style={{ color: step.status === "running" ? "#D97706" : "#16A34A", fontWeight: 700 }}>
                {step.status === "running" ? "●" : "✓"}
              </span>
              <span style={{ fontFamily: "var(--font-mono)", fontWeight: 600, color: "var(--m-ink)" }}>{step.name}</span>
              {step.summary && (
                <span style={{ color: "var(--m-ink-3)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {step.summary}
                </span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function MobileAttachmentsStrip({
  attachments,
  apiBase = "",
  onPreview,
  onOpenAttachment,
}: {
  attachments: ChatAttachment[];
  apiBase?: string;
  onPreview: (url: string) => void;
  onOpenAttachment?: (att: ChatAttachment, resolvedUrl: string) => boolean;
}) {
  const resolveUrl = (u: string) => {
    if (u.startsWith("data:")) return u;
    const abs =
      u.startsWith("http://") || u.startsWith("https://")
        ? u
        : `${apiBase.replace(/\/+$/, "")}${u.startsWith("/") ? u : `/${u}`}`;
    return appendAuthTokenToUrl(abs);
  };

  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 6, maxWidth: "100%" }}>
      {attachments.map((att) => {
        const fullUrl = resolveUrl(att.url);
        if (att.kind === "image") {
          return (
            <button
              key={att.id}
              type="button"
              onClick={() => {
                if (onOpenAttachment?.(att, fullUrl)) return;
                onPreview(fullUrl);
              }}
              style={{ border: "none", padding: 0, background: "transparent", cursor: "pointer" }}
            >
              <img
                src={fullUrl}
                alt={att.name}
                style={{
                  maxWidth: 200,
                  maxHeight: 200,
                  borderRadius: 14,
                  objectFit: "cover",
                  border: "1px solid var(--m-border)",
                  display: "block",
                }}
              />
            </button>
          );
        }
        return (
          <a
            key={att.id}
            href={fullUrl}
            target="_blank"
            rel="noreferrer"
            onClick={(e) => {
              if (onOpenAttachment?.(att, fullUrl)) {
                e.preventDefault();
              }
            }}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              padding: "6px 10px",
              borderRadius: 11,
              border: "1px solid var(--m-border)",
              background: "var(--m-card-soft)",
              color: "var(--m-ink)",
              fontSize: 12,
              textDecoration: "none",
              maxWidth: 240,
            }}
          >
            <FileText size={13} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{att.name}</span>
          </a>
        );
      })}
    </div>
  );
}

function InlineBotPickerStrip({
  bots,
  align = "left",
  onSelect,
}: {
  bots: Bot[];
  align?: "left" | "right";
  onSelect: (bot: Bot) => void;
}) {
  return (
    <div
      className="tp-no-scrollbar"
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: align === "right" ? "flex-end" : "flex-start",
        flexWrap: "wrap",
        gap: 6,
        marginTop: 4,
        maxWidth: "100%",
      }}
    >
      {bots.map((b) => (
        <button
          key={b.id}
          type="button"
          onClick={() => onSelect(b)}
          className="tp-tap"
          style={{
            height: 28,
            minHeight: 28,
            padding: "0 9px 0 5px",
            borderRadius: 999,
            border: "1px solid var(--m-border)",
            background: "var(--m-surface)",
            color: "var(--m-ink)",
            fontSize: 11.5,
            fontWeight: 550,
            gap: 5,
          }}
        >
          <BotAvatar bot={b} size={18} />
          <span>{b.name}</span>
        </button>
      ))}
    </div>
  );
}

export interface InlineMentionMember {
  id: string;
  kind: "bot" | "human";
  name: string;
  bot?: Bot;
  avatarUrl?: string | null;
}

export interface ChatMessageItemProps {
  msg: Message;
  quotedMsg?: Message;
  apiBase?: string;
  botMap: Map<string, Bot>;
  friends?: Friend[];
  groupBots?: Bot[];
  fallbackBot?: Bot;
  conversationMembers?: InlineMentionMember[];
  skills: SkillItem[];
  cardStatusOverrides: Record<string, ActionCardPayload["status"]>;
  localActorIds?: Set<string>;
  installedSkillOverrides: Record<string, boolean>;
  isSpeaking?: boolean;
  isStreaming?: boolean;
  isPinned?: boolean;
  onReply?: (msg: Message) => void;
  onForward?: (msg: Message) => void;
  onPickBot?: (messageId: string, botId: string) => void | Promise<void>;
  onToggleSpeak?: (msg: Message) => void;
  onTogglePin?: (msgId: string) => void;
  onResolveCard: (cardId: string, decision: Exclude<ActionCardPayload["status"], "pending">) => void;
  blindTaskLineId?: string | null;
  onApproveTaskCard?: (taskLineId: string) => Promise<TaskCardActionResult> | TaskCardActionResult;
  onCancelTaskCard?: (taskLineId: string) => Promise<TaskCardActionResult> | TaskCardActionResult;
  onStopTaskCard?: (taskLineId: string) => Promise<TaskCardActionResult> | TaskCardActionResult;
  onAdoptBlind?: (taskLineId: string, workerId: string) => Promise<boolean> | boolean | void;
  onSaveBlindReference?: (taskLineId: string) => Promise<{ ok: boolean; error?: string } | boolean | void>;
  onInstallSkill: (skillId: string) => void;
  onImportSharedSkill?: (skillShare: SkillSharePayload, msg: Message) => Promise<boolean> | void;
  onOpenCapsule: (capsule: FileContextCapsule) => void;
  onOpenAttachment?: (att: ChatAttachment, resolvedUrl: string) => boolean;
  onOpenLocalFileLink?: (filePath: string, label: string) => void;
}

const LOCAL_FILE_HREF_RE = /^(?:file:\/\/|\/(?:Users|home|tmp|var|opt|etc|Volumes)\/|~\/)/i;
const CODE_FILE_EXT_RE = /\.(ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|swift|c|cpp|h|hpp|json|yaml|yml|toml|sh|zsh|bash|css|scss|html?|sql)$/i;
const SKIP_URL_OR_EMAIL_RE = /(https?:\/\/[^\s<>()]+|www\.[^\s<>()]+|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/gi;
const PLAIN_CODE_SPLIT_RE = /(```[\s\S]*?```|`[^`\n]+`)/g;
const GENERIC_STANDALONE_NAMES = new Set(["me", "you", "i", "ai", "我", "你"]);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isAsciiWordChar(ch: string): boolean {
  return ch.length > 0 && /^[A-Za-z0-9_]$/.test(ch);
}

interface CompiledMemberMatcher {
  re: RegExp;
  byLower: Map<string, InlineMentionMember>;
}

function compileMemberMatcher(members: InlineMentionMember[]): CompiledMemberMatcher | null {
  const byLower = new Map<string, InlineMentionMember>();
  const unique: InlineMentionMember[] = [];
  for (const raw of members) {
    const trimmed = raw.name.trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    if (byLower.has(lower)) continue;
    const normalized: InlineMentionMember = { ...raw, name: trimmed };
    byLower.set(lower, normalized);
    unique.push(normalized);
  }
  if (unique.length === 0) return null;
  unique.sort((a, b) => b.name.length - a.name.length);
  const pattern = unique.map((m) => escapeRegExp(m.name)).join("|");
  return {
    re: new RegExp(`(@?)(${pattern})`, "gi"),
    byLower,
  };
}

function InlineMemberChip({
  member,
}: {
  member: InlineMentionMember;
  inUserBubble?: boolean;
}) {
  const nameColor =
    member.kind === "bot"
      ? botInk(member.bot ?? { id: member.id, name: member.name })
      : "var(--m-ink)";
  return (
    <span
      style={{
        display: "inline-block",
        verticalAlign: "baseline",
        padding: 0,
        margin: "0 2px",
        color: nameColor,
        fontSize: "inherit",
        fontWeight: 500,
        lineHeight: "inherit",
        whiteSpace: "nowrap",
        maxWidth: "100%",
      }}
    >
      <span
        style={{
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          verticalAlign: "-0.32em",
          marginRight: 5,
          lineHeight: 0,
        }}
      >
        {member.kind === "bot" ? (
          <BotAvatar
            bot={member.bot ?? { id: member.id, name: member.name }}
            size={22}
            staticOnly
            bleed
          />
        ) : (
          <PersonAvatar name={member.name} avatarUrl={member.avatarUrl} size={18} />
        )}
      </span>
      <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{member.name}</span>
    </span>
  );
}

function renderTextSegmentWithMentions(
  segment: string,
  matcher: CompiledMemberMatcher | null,
  keyPrefix: string,
  inUserBubble = false,
): React.ReactNode {
  if (!matcher || !segment) return segment;
  const urlParts = segment.split(SKIP_URL_OR_EMAIL_RE);
  const out: React.ReactNode[] = [];
  let matchedAny = false;

  for (let pIdx = 0; pIdx < urlParts.length; pIdx++) {
    const part = urlParts[pIdx] ?? "";
    if (!part) continue;
    // Odd indices are matched URLs or email addresses — keep verbatim
    if (pIdx % 2 === 1) {
      out.push(part);
      continue;
    }

    const re = new RegExp(matcher.re.source, matcher.re.flags);
    let cursor = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(part)) !== null) {
      const fullMatch = m[0];
      const hasAt = m[1] === "@";
      const matchedName = m[2] ?? "";
      const member = matcher.byLower.get(matchedName.toLowerCase());
      if (!member) {
        re.lastIndex = m.index + 1;
        continue;
      }

      if (!hasAt) {
        if (
          member.name.length < 2 ||
          GENERIC_STANDALONE_NAMES.has(member.name.toLowerCase()) ||
          (/[A-Za-z]/.test(member.name) && matchedName !== member.name)
        ) {
          re.lastIndex = m.index + 1;
          continue;
        }
      }

      const charBefore = m.index > 0 ? part[m.index - 1] ?? "" : "";
      const charAfter = m.index + fullMatch.length < part.length ? part[m.index + fullMatch.length] ?? "" : "";
      const startsAscii = /^[A-Za-z0-9_]/.test(member.name);
      const endsAscii = /[A-Za-z0-9_]$/.test(member.name);

      if (hasAt) {
        if (isAsciiWordChar(charBefore)) {
          re.lastIndex = m.index + 1;
          continue;
        }
      } else if (startsAscii && isAsciiWordChar(charBefore)) {
        re.lastIndex = m.index + 1;
        continue;
      }

      if (endsAscii && isAsciiWordChar(charAfter)) {
        re.lastIndex = m.index + 1;
        continue;
      }

      if (m.index > cursor) {
        out.push(part.slice(cursor, m.index));
      }
      matchedAny = true;
      out.push(
        <InlineMemberChip
          key={`${keyPrefix}-${pIdx}-${m.index}`}
          member={member}
          inUserBubble={inUserBubble}
        />,
      );
      cursor = m.index + fullMatch.length;
    }

    if (cursor < part.length) {
      out.push(part.slice(cursor));
    }
  }

  return matchedAny ? out : segment;
}

function renderPlainTextWithMentions(
  text: string,
  matcher: CompiledMemberMatcher | null,
  inUserBubble = false,
): React.ReactNode {
  if (!matcher || !text) return text;
  const parts = text.split(PLAIN_CODE_SPLIT_RE);
  if (parts.length === 1) {
    return renderTextSegmentWithMentions(text, matcher, "plain", inUserBubble);
  }
  return parts.map((part, idx) => {
    if (!part) return null;
    if (
      (part.startsWith("```") && part.endsWith("```")) ||
      (part.startsWith("`") && part.endsWith("`") && part.length >= 2)
    ) {
      return <React.Fragment key={idx}>{part}</React.Fragment>;
    }
    return (
      <React.Fragment key={idx}>
        {renderTextSegmentWithMentions(part, matcher, `plain-${idx}`, inUserBubble)}
      </React.Fragment>
    );
  });
}

function normalizeLocalFilePath(rawHref: string): string {
  const cleaned = rawHref.trim().replace(/^file:\/\//i, "").replace(/#L\d+(?:-L?\d+)?$/i, "");
  try {
    return decodeURIComponent(cleaned);
  } catch {
    return cleaned;
  }
}

function renderInlineMarkdown(
  line: string,
  onOpenLocalFileLink?: (filePath: string, label: string) => void,
  matcher: CompiledMemberMatcher | null = null,
): React.ReactNode[] {
  const tokens = line.split(/(\[[^\]]+\]\([^)]+\)|`[^`]+`|\*\*[^*]+\*\*)/g);
  return tokens.map((tok, idx) => {
    const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(tok);
    if (linkMatch && linkMatch[1] && linkMatch[2]) {
      const label = linkMatch[1].trim();
      const href = linkMatch[2].trim();
      if (LOCAL_FILE_HREF_RE.test(href)) {
        const cleanPath = normalizeLocalFilePath(href);
        const displayName = label || cleanPath.split("/").pop() || cleanPath;
        const isCode = CODE_FILE_EXT_RE.test(cleanPath) || CODE_FILE_EXT_RE.test(displayName);
        const Icon = isCode ? FileCode2 : FileText;
        return (
          <button
            key={idx}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpenLocalFileLink?.(cleanPath, displayName);
            }}
            className="tp-tap"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4.5,
              verticalAlign: "middle",
              padding: "2px 8px",
              margin: "1px 2px",
              borderRadius: 8,
              border: "0.5px solid var(--m-border)",
              background: "var(--m-card-soft)",
              color: "var(--m-ink)",
              fontSize: 12.5,
              fontWeight: 500,
              lineHeight: 1.35,
              maxWidth: "100%",
              cursor: "pointer",
            }}
          >
            <Icon size={12.5} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {displayName}
            </span>
          </button>
        );
      }
      if (/^https?:\/\//i.test(href)) {
        return (
          <a
            key={idx}
            href={href}
            target="_blank"
            rel="noreferrer"
            style={{ color: "var(--m-ink)", textDecoration: "underline", textUnderlineOffset: 2 }}
          >
            {label}
          </a>
        );
      }
      return <React.Fragment key={idx}>{label}</React.Fragment>;
    }
    if (tok.startsWith("`") && tok.endsWith("`") && tok.length >= 2) {
      return <code key={idx}>{tok.slice(1, -1)}</code>;
    }
    if (tok.startsWith("**") && tok.endsWith("**") && tok.length >= 4) {
      return (
        <strong key={idx} style={{ fontWeight: 500 }}>
          {renderTextSegmentWithMentions(tok.slice(2, -2), matcher, `strong-${idx}`, false)}
        </strong>
      );
    }
    return (
      <React.Fragment key={idx}>
        {renderTextSegmentWithMentions(tok, matcher, `tok-${idx}`, false)}
      </React.Fragment>
    );
  });
}

function renderBotProse(
  text: string,
  onOpenLocalFileLink?: (filePath: string, label: string) => void,
  matcher: CompiledMemberMatcher | null = null,
): React.ReactNode {
  const blocks = text.split(/(```[\s\S]*?```)/g);
  return blocks.map((block, bIdx) => {
    if (block.startsWith("```") && block.endsWith("```")) {
      const cleaned = block.replace(/^```[^\n]*\n?/, "").replace(/\n?```$/, "");
      return <pre key={bIdx}>{cleaned}</pre>;
    }
    const lines = block.split("\n");
    return (
      <div key={bIdx} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        {lines.map((ln, lIdx) => {
          const trimmed = ln.trim();
          if (!trimmed) return <div key={lIdx} style={{ height: 4 }} />;
          const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed);
          if (headingMatch && headingMatch[2]) {
            return (
              <div key={lIdx} style={{ fontWeight: 500, fontSize: 15, marginTop: 2 }}>
                {renderInlineMarkdown(headingMatch[2], onOpenLocalFileLink, matcher)}
              </div>
            );
          }
          const bulletMatch = /^[-*•]\s+(.+)$/.exec(trimmed);
          if (bulletMatch && bulletMatch[1]) {
            return (
              <div key={lIdx} style={{ display: "flex", alignItems: "flex-start", gap: 7 }}>
                <span style={{ color: "var(--m-ink-3)", userSelect: "none" }}>•</span>
                <span style={{ flex: 1 }}>{renderInlineMarkdown(bulletMatch[1], onOpenLocalFileLink, matcher)}</span>
              </div>
            );
          }
          return <div key={lIdx}>{renderInlineMarkdown(ln, onOpenLocalFileLink, matcher)}</div>;
        })}
      </div>
    );
  });
}

function capsulePrefix(kind: FileContextCapsule["targetKind"]) {
  if (kind === "sheet") return { label: "表格", Icon: FileSpreadsheet };
  if (kind === "local_file") return { label: "代码", Icon: FileCode2 };
  return { label: "文档", Icon: FileText };
}

export function ChatMessageItem({
  msg,
  quotedMsg,
  apiBase = "",
  botMap,
  friends = [],
  groupBots = [],
  fallbackBot,
  conversationMembers,
  skills,
  cardStatusOverrides,
  localActorIds,
  installedSkillOverrides,
  isSpeaking = false,
  isStreaming = false,
  isPinned = false,
  onReply,
  onForward,
  onPickBot,
  onToggleSpeak,
  onTogglePin,
  onResolveCard,
  blindTaskLineId,
  onApproveTaskCard,
  onCancelTaskCard,
  onStopTaskCard,
  onAdoptBlind,
  onSaveBlindReference,
  onInstallSkill,
  onImportSharedSkill,
  onOpenCapsule,
  onOpenAttachment,
  onOpenLocalFileLink,
}: ChatMessageItemProps) {
  const [copied, setCopied] = useState(false);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [pickOpen, setPickOpen] = useState(false);
  const [pickedHint, setPickedHint] = useState<string | null>(null);
  const [installingSkill, setInstallingSkill] = useState(false);
  const [skillInstallError, setSkillInstallError] = useState<string | null>(null);

  const memberMatcher = useMemo(() => {
    if (conversationMembers) {
      return compileMemberMatcher(conversationMembers);
    }
    const fallbackMembers: InlineMentionMember[] = [];
    for (const b of groupBots) {
      fallbackMembers.push({ id: `bot-${b.id}`, kind: "bot", name: b.name, bot: b });
    }
    if (fallbackBot && !groupBots.some((b) => b.id === fallbackBot.id)) {
      fallbackMembers.push({ id: `bot-${fallbackBot.id}`, kind: "bot", name: fallbackBot.name, bot: fallbackBot });
    }
    for (const f of friends) {
      fallbackMembers.push({ id: `friend-${f.id}`, kind: "human", name: f.name, avatarUrl: f.avatarUrl });
    }
    return compileMemberMatcher(fallbackMembers);
  }, [conversationMembers, groupBots, fallbackBot, friends]);

  const isRemoteHuman = Boolean(
    msg.isRemoteFriend ||
      msg.senderFriendId ||
      (!msg.senderBotId && msg.role !== "user" && msg.role !== "system"),
  );

  const matchedFriend = useMemo(() => {
    if (!isRemoteHuman || friends.length === 0) return undefined;
    if (msg.senderFriendId) {
      const byId = friends.find((f) => f.id === msg.senderFriendId);
      if (byId) return byId;
    }
    if (msg.senderName) {
      const needle = msg.senderName.trim().toLowerCase();
      return friends.find((f) => f.name.trim().toLowerCase() === needle);
    }
    return undefined;
  }, [isRemoteHuman, friends, msg.senderFriendId, msg.senderName]);

  const canPickBot = Boolean(onPickBot && groupBots.length > 0 && !msg.id.startsWith("local-"));

  const handleCopy = async () => {
    if (!msg.text) return;
    try {
      await navigator.clipboard.writeText(msg.text);
    } catch {
      // Ignore in restricted frames
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  };

  const handleSelectPickBot = (bot: Bot) => {
    setPickOpen(false);
    setPickedHint(`已唤醒 ${bot.name}`);
    window.setTimeout(() => setPickedHint(null), 1600);
    void onPickBot?.(msg.id, bot.id);
  };

  const actionBtnStyle = (active = false): React.CSSProperties => ({
    border: "none",
    background: "transparent",
    padding: 0,
    color: active ? "var(--m-ink)" : "var(--m-ink-3)",
    fontWeight: active ? 600 : 450,
    fontSize: 11.5,
    cursor: "pointer",
  });

  const skill = msg.skillShare;
  const isSkillInstalled = skill
    ? (installedSkillOverrides[skill.skillId] ??
      skills.some((s) => (s.id === skill.skillId || s.slug === skill.slug) && s.installed))
    : false;

  const handleInstallSharedSkillClick = async () => {
    if (!skill || isSkillInstalled || installingSkill) return;
    setInstallingSkill(true);
    setSkillInstallError(null);
    try {
      if (onImportSharedSkill) {
        const res = await onImportSharedSkill(skill, msg);
        if (res === false) {
          setSkillInstallError("安装失败，请重试");
        }
      } else {
        onInstallSkill(skill.skillId);
      }
    } finally {
      setInstallingSkill(false);
    }
  };

  const renderSkillShareCard = () => {
    if (!skill) return null;
    return (
      <div
        className="tp-action-card"
        style={{
          width: "100%",
          maxWidth: 320,
          border: "0.5px solid var(--m-border)",
          borderRadius: 14,
          padding: "11px 12px",
          background: "var(--m-surface)",
          display: "flex",
          flexDirection: "column",
          gap: 7,
          textAlign: "left",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
            <Sparkles size={13} strokeWidth={1.8} style={{ color: "var(--m-ink-2)", flexShrink: 0 }} />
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
              {skill.name}
            </span>
          </div>
          <span
            className="tp-tabular"
            style={{
              fontSize: 10.5,
              fontWeight: 500,
              padding: "1.5px 7px",
              borderRadius: 999,
              background: "var(--m-subtle)",
              color: "var(--m-ink-2)",
              flexShrink: 0,
            }}
          >
            v{skill.version || "1.0.0"}
          </span>
        </div>
        {skill.description && (
          <div style={{ fontSize: 12.5, color: "var(--m-ink-2)", lineHeight: 1.5 }}>{skill.description}</div>
        )}
        {skillInstallError && (
          <div style={{ fontSize: 11.5, color: "var(--status-danger, #DC2626)" }}>{skillInstallError}</div>
        )}
        <div
          className="tp-hairline-t"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            paddingTop: 7,
            gap: 8,
          }}
        >
          <span
            style={{
              fontSize: 11.5,
              color: "var(--m-ink-3)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            @{skill.author || "P2P"} · {skill.slug}
          </span>
          <button
            type="button"
            disabled={isSkillInstalled || installingSkill}
            onClick={() => void handleInstallSharedSkillClick()}
            className="tp-tap"
            style={{
              height: 30,
              minHeight: 30,
              padding: "0 12px",
              borderRadius: 9,
              border: isSkillInstalled ? "0.5px solid var(--m-border)" : "none",
              background: isSkillInstalled ? "var(--m-surface)" : "var(--m-capsule-bg)",
              color: isSkillInstalled ? "var(--m-ink-3)" : "var(--m-capsule-ink)",
              fontSize: 12,
              fontWeight: 500,
              gap: 4,
              flexShrink: 0,
            }}
          >
            {installingSkill ? (
              <Loader2 size={12} className="animate-spin" />
            ) : isSkillInstalled ? (
              <Check size={12} />
            ) : (
              <Download size={12} />
            )}
            <span>{installingSkill ? "安装中…" : isSkillInstalled ? "已安装" : "一键安装"}</span>
          </button>
        </div>
      </div>
    );
  };

  if (msg.role === "system") {
    return (
      <div style={{ textAlign: "center", fontSize: 11.5, color: "var(--m-ink-3)", padding: "2px 12px" }}>
        {msg.text}
      </div>
    );
  }

  if (msg.role === "user") {
    const capMeta = msg.contextCapsule ? capsulePrefix(msg.contextCapsule.targetKind) : null;
    const CapIcon = capMeta?.Icon ?? FileText;
    return (
      <div className="tp-msg-row-user">
        {quotedMsg && <CompactReplyQuote quotedMsg={quotedMsg} align="right" />}

        {msg.contextCapsule && (
          <button
            type="button"
            onClick={() => msg.contextCapsule && onOpenCapsule(msg.contextCapsule)}
            style={{
              marginBottom: 5,
              padding: "4px 10px",
              borderRadius: 999,
              border: "none",
              background: "var(--m-subtle)",
              color: "var(--m-ink-2)",
              fontSize: 11.5,
              fontWeight: 550,
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              cursor: "pointer",
            }}
          >
            <CapIcon size={12} />
            <span>
              关于 {capMeta?.label} · {msg.contextCapsule.title}
              {msg.contextCapsule.selectionLabel ? ` · ${msg.contextCapsule.selectionLabel}` : ""}
            </span>
          </button>
        )}
        {msg.attachments && msg.attachments.length > 0 && (
          <div style={{ marginBottom: msg.text ? 6 : 0 }}>
            <MobileAttachmentsStrip
              attachments={msg.attachments}
              apiBase={apiBase}
              onPreview={setLightboxUrl}
              onOpenAttachment={onOpenAttachment}
            />
          </div>
        )}
        {msg.kind === "skill_share" && skill ? (
          renderSkillShareCard()
        ) : (
          msg.text && (
            <div className="tp-msg-bubble-user">
              {renderPlainTextWithMentions(msg.text, memberMatcher, true)}
            </div>
          )
        )}

        {(onReply || onForward || canPickBot || msg.text) && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "flex-end",
              gap: 6,
              marginTop: 4,
              fontSize: 11.5,
              color: "var(--m-ink-3)",
            }}
          >
            {onReply && (
              <button type="button" onClick={() => onReply(msg)} style={actionBtnStyle()}>
                回复
              </button>
            )}
            {onForward && (
              <>
                {onReply && <span>·</span>}
                <button type="button" onClick={() => onForward(msg)} style={actionBtnStyle()}>
                  转发
                </button>
              </>
            )}
            {canPickBot && (
              <>
                {(onReply || onForward) && <span>·</span>}
                <button
                  type="button"
                  onClick={() => setPickOpen((v) => !v)}
                  style={actionBtnStyle(pickOpen || Boolean(pickedHint))}
                >
                  {pickedHint ?? "选 AI"}
                </button>
              </>
            )}
            {msg.text && (
              <>
                {(onReply || onForward || canPickBot) && <span>·</span>}
                <button type="button" onClick={() => void handleCopy()} style={actionBtnStyle(copied)}>
                  {copied ? "已复制" : "复制"}
                </button>
              </>
            )}
          </div>
        )}

        {pickOpen && canPickBot && (
          <InlineBotPickerStrip bots={groupBots} align="right" onSelect={handleSelectPickBot} />
        )}

        {lightboxUrl && (
          <div
            onClick={() => setLightboxUrl(null)}
            style={{
              position: "fixed",
              inset: 0,
              zIndex: 999,
              background: "rgba(0,0,0,0.88)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: 16,
            }}
          >
            <button
              type="button"
              onClick={() => setLightboxUrl(null)}
              style={{
                position: "fixed",
                top: "calc(var(--tp-safe-top, 44px) + 12px)",
                right: 16,
                width: 36,
                height: 36,
                borderRadius: 999,
                border: "none",
                background: "rgba(255,255,255,0.18)",
                color: "#fff",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
              }}
            >
              <X size={18} />
            </button>
            <img src={lightboxUrl} alt="" style={{ maxWidth: "100%", maxHeight: "88vh", borderRadius: 10 }} />
          </div>
        )}
      </div>
    );
  }

  const presentation = parseBotMessagePresentation(msg);
  const rawSenderBot = useMemo<Bot | undefined>(() => {
    if (isRemoteHuman) return undefined;
    if (msg.senderBotId) {
      const exact = botMap.get(msg.senderBotId);
      if (exact) return exact;
      // Match remote bot IDs where local copy may carry a remote prefix/suffix
      for (const candidate of botMap.values()) {
        if (candidate.id.endsWith(`:${msg.senderBotId}`) || msg.senderBotId.endsWith(`:${candidate.id}`)) {
          return candidate;
        }
      }
    }
    if (msg.senderName) {
      const normalizedName = msg.senderName.trim().toLowerCase();
      const fromGroup = groupBots.find((b) => b.name.trim().toLowerCase() === normalizedName);
      if (fromGroup) return fromGroup;
      for (const candidate of botMap.values()) {
        if (candidate.name.trim().toLowerCase() === normalizedName) return candidate;
      }
    }
    return fallbackBot;
  }, [isRemoteHuman, msg.senderBotId, msg.senderName, botMap, groupBots, fallbackBot]);

  const msgMeta = msg as Message & {
    senderAvatarShape?: string | null;
    senderAvatarColor?: string | null;
    avatarShape?: string | null;
    avatarColor?: string | null;
  };
  const senderBot = useMemo(() => {
    if (isRemoteHuman) return undefined;
    const syncedShape =
      rawSenderBot?.avatarShape?.trim() ||
      msgMeta.senderAvatarShape?.trim() ||
      msgMeta.avatarShape?.trim() ||
      undefined;
    const syncedColor =
      rawSenderBot?.avatarColor?.trim() ||
      msgMeta.senderAvatarColor?.trim() ||
      msgMeta.avatarColor?.trim() ||
      undefined;
    if (rawSenderBot) {
      return {
        ...rawSenderBot,
        avatarShape: syncedShape,
        avatarColor: syncedColor,
      };
    }
    if (syncedShape || syncedColor || msg.senderBotId || msg.senderName) {
      return {
        id: msg.senderBotId || msg.senderName || "remote-bot",
        name: msg.senderName || "AI",
        avatarShape: syncedShape,
        avatarColor: syncedColor,
      };
    }
    return undefined;
  }, [isRemoteHuman, rawSenderBot, msgMeta.senderAvatarShape, msgMeta.avatarShape, msgMeta.senderAvatarColor, msgMeta.avatarColor, msg.senderBotId, msg.senderName]);

  const senderDisplayName = isRemoteHuman
    ? (matchedFriend?.name ?? msg.senderName ?? "好友")
    : (msg.senderName ?? rawSenderBot?.name ?? "AI");
  const remoteAvatarUrl = msg.senderAvatarUrl ?? matchedFriend?.avatarUrl ?? null;

  const card: ActionCardPayload | null = msg.actionCard
    ? { ...msg.actionCard, status: cardStatusOverrides[msg.actionCard.id] ?? msg.actionCard.status }
    : null;
  const effectivePinned = isPinned || Boolean(msg.pinned);

  // Confirm-Before-Render: don't prematurely render an empty planning card or avatar before backend confirms steps/workers/text
  const taskPhase = String(msg.liveTaskCard?.phase ?? "");
  const isTerminalTaskCard =
    taskPhase === "cancelled" ||
    taskPhase === "stopped" ||
    taskPhase === "completed" ||
    taskPhase === "done" ||
    taskPhase === "failed";
  const isUnconfirmedTaskCard =
    msg.kind === "task_card" &&
    !isTerminalTaskCard &&
    !isTaskCardConfirmed(msg.liveTaskCard, presentation.bodyText);
  const isUnconfirmedEmptyStream =
    !isRemoteHuman &&
    isStreaming &&
    !presentation.bodyText.trim() &&
    presentation.toolCalls.length === 0 &&
    !card &&
    !msg.liveTaskCard &&
    !skill &&
    !(msg.attachments && msg.attachments.length > 0);

  if (isUnconfirmedTaskCard || isUnconfirmedEmptyStream) {
    return (
      <div style={{ display: "flex", alignItems: "center", gap: 7, padding: "2px 2px" }}>
        <Loader2 size={12.5} strokeWidth={2} className="animate-spin" style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
        <span style={{ fontSize: 12.5, fontWeight: 400, color: "var(--m-ink-3)" }}>
          正在规划与确认方案…
        </span>
      </div>
    );
  }

  return (
    <div className="tp-msg-row-bot">
      <div style={{ paddingTop: 1, flexShrink: 0 }}>
        {isRemoteHuman ? (
          <PersonAvatar
            name={senderDisplayName}
            avatarUrl={remoteAvatarUrl}
            size={28}
            online={matchedFriend?.status === "online"}
          />
        ) : (
          <BotAvatar bot={senderBot} size={28} showBusyDot={isStreaming} />
        )}
      </div>

      <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 6 }}>
        {/* Compact Header Line */}
        <div style={{ display: "flex", alignItems: "center", gap: 7, minHeight: 22, flexWrap: "wrap" }}>
          <span style={{ fontSize: 14, fontWeight: 700, color: "var(--m-ink)", letterSpacing: "-0.01em" }}>
            {senderDisplayName}
          </span>
          {!isRemoteHuman && rawSenderBot?.engine && (
            <span
              style={{
                fontSize: 10.5,
                fontWeight: 500,
                color: "var(--m-ink-3)",
                background: "var(--m-subtle)",
                padding: "1.5px 7px",
                borderRadius: 999,
              }}
            >
              {isStreaming ? "实时输出中" : rawSenderBot.engine}
            </span>
          )}
          <span style={{ fontSize: 11, color: "var(--m-ink-3)" }}>{formatShortTime(msg.createdAt)}</span>
          {effectivePinned && (
            <span
              style={{
                fontSize: 10.5,
                fontWeight: 600,
                color: "var(--m-capsule-ink)",
                background: "var(--m-capsule-bg)",
                padding: "1px 6px",
                borderRadius: 999,
              }}
            >
              已置顶
            </span>
          )}
        </div>

        {/* Sleek Single-Line Reply Quote */}
        {quotedMsg && <CompactReplyQuote quotedMsg={quotedMsg} align="left" />}

        {/* Collapsible Tool-Call Capsule */}
        {!isRemoteHuman && presentation.toolCalls.length > 0 && (
          <MobileToolCallCapsule toolCalls={presentation.toolCalls} />
        )}

        {/* Attachments */}
        {msg.attachments && msg.attachments.length > 0 && (
          <MobileAttachmentsStrip
            attachments={msg.attachments}
            apiBase={apiBase}
            onPreview={setLightboxUrl}
            onOpenAttachment={onOpenAttachment}
          />
        )}

        {/* Bubble-Free Clean Prose */}
        {presentation.bodyText && (
          <div className="tp-msg-prose-bot">
            {isRemoteHuman
              ? renderPlainTextWithMentions(presentation.bodyText, memberMatcher, false)
              : renderBotProse(presentation.bodyText, onOpenLocalFileLink, memberMatcher)}
            {isStreaming && <span style={{ marginLeft: 3, color: "var(--m-ink-3)" }}>▍</span>}
          </div>
        )}

        {/* Distinct Stopped Pill */}
        {presentation.isStopped && (
          <div
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              padding: "4px 10px",
              borderRadius: 999,
              background: "var(--m-subtle)",
              color: "var(--m-ink-3)",
              fontSize: 11.5,
              fontWeight: 550,
            }}
          >
            <Square size={10} fill="currentColor" />
            <span>已手动停止生成</span>
          </div>
        )}

        {lightboxUrl && (
          <div
            onClick={() => setLightboxUrl(null)}
            style={{
              position: "fixed",
              inset: 0,
              zIndex: 999,
              background: "rgba(0,0,0,0.88)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: 16,
            }}
          >
            <button
              type="button"
              onClick={() => setLightboxUrl(null)}
              style={{
                position: "fixed",
                top: "calc(var(--tp-safe-top, 44px) + 12px)",
                right: 16,
                width: 36,
                height: 36,
                borderRadius: 999,
                border: "none",
                background: "rgba(255,255,255,0.18)",
                color: "#fff",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
              }}
            >
              <X size={18} />
            </button>
            <img src={lightboxUrl} alt="" style={{ maxWidth: "100%", maxHeight: "88vh", borderRadius: 10 }} />
          </div>
        )}

        {/* Workflow Orchestration Steps */}
        {msg.workflowSteps && msg.workflowSteps.length > 0 && (
          <div className="tp-action-card" style={{ gap: 5 }}>
            <div style={{ fontSize: 11.5, fontWeight: 700, color: "var(--m-ink-3)" }}>协作执行编排</div>
            {msg.workflowSteps.map((ws) => (
              <div
                key={ws.id}
                style={{ fontSize: 13, padding: "2px 0", display: "flex", justifyContent: "space-between", gap: 8 }}
              >
                <span style={{ color: "var(--m-ink)" }}>
                  {ws.status === "done" ? "✓" : ws.status === "running" ? "●" : "○"} {ws.title}
                </span>
                <span style={{ color: "var(--m-ink-3)", fontSize: 12 }}>{ws.botName}</span>
              </div>
            ))}
          </div>
        )}

        {/* Live Task Card (confirmed steps / workers / approval) */}
        {msg.liveTaskCard && (
          <MobileLiveTaskCard
            card={msg.liveTaskCard}
            onApprove={onApproveTaskCard}
            onCancel={onCancelTaskCard}
            onStop={onStopTaskCard}
            onAdoptBlind={onAdoptBlind}
            onSaveBlindReference={onSaveBlindReference}
          />
        )}

        {/* Standalone BlindResult summary & Adopt card (persists after liveTaskCard clears) */}
        {msg.blindResult && !msg.liveTaskCard?.blindResult && (
          <MobileBlindResultCard
            blindResult={msg.blindResult}
            taskLineId={msg.liveTaskCard?.taskLineId ?? blindTaskLineId ?? null}
            onAdoptBlind={onAdoptBlind}
            onSaveBlindReference={onSaveBlindReference}
          />
        )}

        {/* Action Card */}
        {card && (
          <MobileActionCard
            card={card}
            localActorIds={localActorIds}
            onResolve={(decision) => onResolveCard(card.id, decision)}
          />
        )}

        {/* Skill Share Card */}
        {skill && renderSkillShareCard()}

        {/* Clean Action Strip: 回复 · 转发 · 选 AI · 复制 · 置顶 · 朗读 */}
        {!isStreaming && (msg.text || onReply || onForward || canPickBot) && (
          <>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                flexWrap: "wrap",
                gap: 6,
                marginTop: 1,
                fontSize: 11.5,
                color: "var(--m-ink-3)",
              }}
            >
              {onReply && (
                <>
                  <button type="button" onClick={() => onReply(msg)} style={actionBtnStyle()}>
                    回复
                  </button>
                  <span>·</span>
                </>
              )}

              {onForward && (
                <>
                  <button type="button" onClick={() => onForward(msg)} style={actionBtnStyle()}>
                    转发
                  </button>
                  <span>·</span>
                </>
              )}

              {canPickBot && (
                <>
                  <button
                    type="button"
                    onClick={() => setPickOpen((v) => !v)}
                    style={actionBtnStyle(pickOpen || Boolean(pickedHint))}
                  >
                    {pickedHint ?? "选 AI"}
                  </button>
                  <span>·</span>
                </>
              )}

              <button type="button" onClick={() => void handleCopy()} style={actionBtnStyle(copied)}>
                {copied ? "已复制" : "复制"}
              </button>

              <span>·</span>

              <button
                type="button"
                onClick={() => onTogglePin?.(msg.id)}
                style={actionBtnStyle(effectivePinned)}
              >
                {effectivePinned ? "取消置顶" : "置顶"}
              </button>

              {isTtsSupported() && msg.text && (
                <>
                  <span>·</span>
                  <button
                    type="button"
                    onClick={() =>
                      onToggleSpeak ? onToggleSpeak(msg) : speakMessage(msg.id, msg.text, { apiBase })
                    }
                    style={actionBtnStyle(isSpeaking)}
                  >
                    {isSpeaking ? "停止朗读" : "朗读"}
                  </button>
                </>
              )}
            </div>

            {pickOpen && canPickBot && (
              <InlineBotPickerStrip bots={groupBots} align="left" onSelect={handleSelectPickBot} />
            )}
          </>
        )}
      </div>
    </div>
  );
}
