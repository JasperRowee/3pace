import React, { useMemo, useState } from "react";
import type {
  ActionCardPayload,
  Bot,
  ChatAttachment,
  FileContextCapsule,
  Friend,
  Message,
  SkillItem,
} from "@3pace/shared";
import { BotAvatar, PersonAvatar } from "@3pace/ui";
import { Check, ChevronDown, ChevronRight, Download, FileCode2, FileSpreadsheet, FileText, Square, Wrench, X } from "lucide-react";
import { appendAuthTokenToUrl } from "../api.ts";
import { formatShortTime } from "../format.ts";
import { isTtsSupported, speakMessage } from "../lib/tts.ts";
import { MobileActionCard } from "./MobileActionCard.tsx";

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

export interface ChatMessageItemProps {
  msg: Message;
  quotedMsg?: Message;
  apiBase?: string;
  botMap: Map<string, Bot>;
  friends?: Friend[];
  groupBots?: Bot[];
  fallbackBot?: Bot;
  skills: SkillItem[];
  cardStatusOverrides: Record<string, ActionCardPayload["status"]>;
  installedSkillOverrides: Record<string, boolean>;
  isSpeaking?: boolean;
  isStreaming?: boolean;
  isPinned?: boolean;
  onReply?: (msg: Message) => void;
  onPickBot?: (messageId: string, botId: string) => void | Promise<void>;
  onToggleSpeak?: (msg: Message) => void;
  onTogglePin?: (msgId: string) => void;
  onResolveCard: (cardId: string, decision: Exclude<ActionCardPayload["status"], "pending">) => void;
  onInstallSkill: (skillId: string) => void;
  onOpenCapsule: (capsule: FileContextCapsule) => void;
  onOpenAttachment?: (att: ChatAttachment, resolvedUrl: string) => boolean;
}

function renderInlineMarkdown(line: string): React.ReactNode[] {
  const tokens = line.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return tokens.map((tok, idx) => {
    if (tok.startsWith("`") && tok.endsWith("`") && tok.length >= 2) {
      return <code key={idx}>{tok.slice(1, -1)}</code>;
    }
    if (tok.startsWith("**") && tok.endsWith("**") && tok.length >= 4) {
      return (
        <strong key={idx} style={{ fontWeight: 650 }}>
          {tok.slice(2, -2)}
        </strong>
      );
    }
    return <React.Fragment key={idx}>{tok}</React.Fragment>;
  });
}

function renderBotProse(text: string): React.ReactNode {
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
              <div key={lIdx} style={{ fontWeight: 700, fontSize: 15, marginTop: 2 }}>
                {renderInlineMarkdown(headingMatch[2])}
              </div>
            );
          }
          const bulletMatch = /^[-*•]\s+(.+)$/.exec(trimmed);
          if (bulletMatch && bulletMatch[1]) {
            return (
              <div key={lIdx} style={{ display: "flex", alignItems: "flex-start", gap: 7 }}>
                <span style={{ color: "var(--m-ink-3)", userSelect: "none" }}>•</span>
                <span style={{ flex: 1 }}>{renderInlineMarkdown(bulletMatch[1])}</span>
              </div>
            );
          }
          return <div key={lIdx}>{renderInlineMarkdown(ln)}</div>;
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
  skills,
  cardStatusOverrides,
  installedSkillOverrides,
  isSpeaking = false,
  isStreaming = false,
  isPinned = false,
  onReply,
  onPickBot,
  onToggleSpeak,
  onTogglePin,
  onResolveCard,
  onInstallSkill,
  onOpenCapsule,
  onOpenAttachment,
}: ChatMessageItemProps) {
  const [copied, setCopied] = useState(false);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [pickOpen, setPickOpen] = useState(false);
  const [pickedHint, setPickedHint] = useState<string | null>(null);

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
        {msg.text && <div className="tp-msg-bubble-user">{msg.text}</div>}

        {(onReply || canPickBot || msg.text) && (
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
            {canPickBot && (
              <>
                {onReply && <span>·</span>}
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
                {(onReply || canPickBot) && <span>·</span>}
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
  const senderBot = !isRemoteHuman ? (msg.senderBotId ? botMap.get(msg.senderBotId) : fallbackBot) : undefined;
  const senderDisplayName = isRemoteHuman
    ? (matchedFriend?.name ?? msg.senderName ?? "好友")
    : (msg.senderName ?? senderBot?.name ?? "AI");
  const remoteAvatarUrl = msg.senderAvatarUrl ?? matchedFriend?.avatarUrl ?? null;

  const card: ActionCardPayload | null = msg.actionCard
    ? { ...msg.actionCard, status: cardStatusOverrides[msg.actionCard.id] ?? msg.actionCard.status }
    : null;
  const skill = msg.skillShare;
  const isSkillInstalled = skill
    ? (installedSkillOverrides[skill.skillId] ??
      skills.some((s) => (s.id === skill.skillId || s.slug === skill.slug) && s.installed))
    : false;
  const effectivePinned = isPinned || Boolean(msg.pinned);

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
          {!isRemoteHuman && senderBot?.engine && (
            <span
              style={{
                fontSize: 10.5,
                fontWeight: 550,
                color: "var(--m-ink-3)",
                background: "var(--m-subtle)",
                padding: "1.5px 7px",
                borderRadius: 999,
              }}
            >
              {isStreaming ? "实时输出中" : senderBot.engine}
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
            {isRemoteHuman ? presentation.bodyText : renderBotProse(presentation.bodyText)}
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

        {/* Action Card */}
        {card && <MobileActionCard card={card} onResolve={(decision) => onResolveCard(card.id, decision)} />}

        {/* Skill Share Card */}
        {skill && (
          <div className="tp-action-card">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <span style={{ fontSize: 13.5, fontWeight: 650, color: "var(--m-ink)" }}>{skill.name}</span>
              <span
                style={{
                  fontSize: 11,
                  fontWeight: 600,
                  padding: "1px 7px",
                  borderRadius: 999,
                  background: "var(--m-subtle)",
                  color: "var(--m-ink-2)",
                }}
              >
                v{skill.version}
              </span>
            </div>
            <div style={{ fontSize: 12.5, color: "var(--m-ink-2)", lineHeight: 1.5 }}>{skill.description}</div>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 2 }}>
              <span style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>
                @{skill.author} · {skill.slug}
              </span>
              <button
                type="button"
                disabled={isSkillInstalled}
                onClick={() => onInstallSkill(skill.skillId)}
                className="tp-tap"
                style={{
                  height: 30,
                  minHeight: 30,
                  padding: "0 12px",
                  borderRadius: 9,
                  border: isSkillInstalled ? "1px solid var(--m-border)" : "none",
                  background: isSkillInstalled ? "var(--m-surface)" : "var(--m-capsule-bg)",
                  color: isSkillInstalled ? "var(--m-ink-2)" : "var(--m-capsule-ink)",
                  fontSize: 12,
                  fontWeight: 600,
                  gap: 4,
                }}
              >
                {isSkillInstalled ? <Check size={12} /> : <Download size={12} />}
                <span>{isSkillInstalled ? "已安装" : "一键安装"}</span>
              </button>
            </div>
          </div>
        )}

        {/* Clean Action Strip: 回复 · 选 AI · 复制 · 置顶 · 朗读 */}
        {!isStreaming && (msg.text || onReply || canPickBot) && (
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
                    onClick={() => (onToggleSpeak ? onToggleSpeak(msg) : speakMessage(msg.id, msg.text))}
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
