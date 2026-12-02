import React, { useState } from "react";
import type {
  ActionCardPayload,
  Bot,
  ChatAttachment,
  FileContextCapsule,
  Message,
  SkillItem,
} from "@3pace/shared";
import { BotAvatar } from "@3pace/ui";
import { Check, ChevronDown, ChevronRight, Download, FileCode2, FileSpreadsheet, FileText, Square, Wrench, X } from "lucide-react";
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
}: {
  attachments: ChatAttachment[];
  apiBase?: string;
  onPreview: (url: string) => void;
}) {
  const resolveUrl = (u: string) =>
    u.startsWith("http://") || u.startsWith("https://") || u.startsWith("data:")
      ? u
      : `${apiBase.replace(/\/+$/, "")}${u.startsWith("/") ? u : `/${u}`}`;

  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 6, maxWidth: "100%" }}>
      {attachments.map((att) => {
        const fullUrl = resolveUrl(att.url);
        if (att.kind === "image") {
          return (
            <button
              key={att.id}
              type="button"
              onClick={() => onPreview(fullUrl)}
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

export interface ChatMessageItemProps {
  msg: Message;
  apiBase?: string;
  botMap: Map<string, Bot>;
  fallbackBot?: Bot;
  skills: SkillItem[];
  cardStatusOverrides: Record<string, ActionCardPayload["status"]>;
  installedSkillOverrides: Record<string, boolean>;
  isSpeaking?: boolean;
  isStreaming?: boolean;
  isPinned?: boolean;
  onToggleSpeak?: (msg: Message) => void;
  onTogglePin?: (msgId: string) => void;
  onResolveCard: (cardId: string, decision: Exclude<ActionCardPayload["status"], "pending">) => void;
  onInstallSkill: (skillId: string) => void;
  onOpenCapsule: (capsule: FileContextCapsule) => void;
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
  apiBase = "",
  botMap,
  fallbackBot,
  skills,
  cardStatusOverrides,
  installedSkillOverrides,
  isSpeaking = false,
  isStreaming = false,
  isPinned = false,
  onToggleSpeak,
  onTogglePin,
  onResolveCard,
  onInstallSkill,
  onOpenCapsule,
}: ChatMessageItemProps) {
  const [copied, setCopied] = useState(false);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);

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
            <MobileAttachmentsStrip attachments={msg.attachments} apiBase={apiBase} onPreview={setLightboxUrl} />
          </div>
        )}
        {msg.text && <div className="tp-msg-bubble-user">{msg.text}</div>}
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

  const senderBot = msg.senderBotId ? botMap.get(msg.senderBotId) : fallbackBot;
  const card: ActionCardPayload | null = msg.actionCard
    ? { ...msg.actionCard, status: cardStatusOverrides[msg.actionCard.id] ?? msg.actionCard.status }
    : null;
  const skill = msg.skillShare;
  const isSkillInstalled = skill
    ? (installedSkillOverrides[skill.skillId] ??
      skills.some((s) => (s.id === skill.skillId || s.slug === skill.slug) && s.installed))
    : false;
  const effectivePinned = isPinned || Boolean(msg.pinned);

  const handleCopy = async () => {
    if (!msg.text) return;
    try {
      await navigator.clipboard.writeText(msg.text);
    } catch {
      // Ignore in restricted frames
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  return (
    <div className="tp-msg-row-bot">
      <div style={{ paddingTop: 1, flexShrink: 0 }}>
        <BotAvatar bot={senderBot} size={28} showBusyDot={isStreaming} />
      </div>

      <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 6 }}>
        {/* Compact Bot Header Line */}
        <div style={{ display: "flex", alignItems: "center", gap: 7, minHeight: 22, flexWrap: "wrap" }}>
          <span style={{ fontSize: 14, fontWeight: 700, color: "var(--m-ink)", letterSpacing: "-0.01em" }}>
            {msg.senderName ?? senderBot?.name ?? "AI"}
          </span>
          {senderBot?.engine && (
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

        {/* v0.1.4 Tool-Call Capsule */}
        {presentation.toolCalls.length > 0 && <MobileToolCallCapsule toolCalls={presentation.toolCalls} />}

        {/* v0.1.4 / v0.1.5 Attachments */}
        {msg.attachments && msg.attachments.length > 0 && (
          <MobileAttachmentsStrip attachments={msg.attachments} apiBase={apiBase} onPreview={setLightboxUrl} />
        )}

        {/* Bubble-Free Clean Prose Directly on Pure #FFFFFF Canvas */}
        {presentation.bodyText && (
          <div className="tp-msg-prose-bot">
            {renderBotProse(presentation.bodyText)}
            {isStreaming && <span style={{ marginLeft: 3, color: "var(--m-ink-3)" }}>▍</span>}
          </div>
        )}

        {/* v0.1.4 Distinct Stopped Pill */}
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

        {/* Crisp #FAFAFA Action Card */}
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

        {/* Quiet Subtle Action Strip Underneath (朗读 · 复制 · 置顶) */}
        {!isStreaming && msg.text && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              marginTop: 1,
              fontSize: 11.5,
              color: "var(--m-ink-3)",
            }}
          >
            {isTtsSupported() && (
              <>
                <button
                  type="button"
                  onClick={() => (onToggleSpeak ? onToggleSpeak(msg) : speakMessage(msg.id, msg.text))}
                  style={{
                    border: "none",
                    background: "transparent",
                    padding: 0,
                    color: isSpeaking ? "var(--m-ink)" : "var(--m-ink-3)",
                    fontWeight: isSpeaking ? 600 : 450,
                    fontSize: 11.5,
                    cursor: "pointer",
                  }}
                >
                  {isSpeaking ? "停止朗读" : "朗读"}
                </button>
                <span>·</span>
              </>
            )}
            <button
              type="button"
              onClick={() => void handleCopy()}
              style={{
                border: "none",
                background: "transparent",
                padding: 0,
                color: copied ? "var(--m-ink)" : "var(--m-ink-3)",
                fontWeight: copied ? 600 : 450,
                fontSize: 11.5,
                cursor: "pointer",
              }}
            >
              {copied ? "已复制" : "复制"}
            </button>
            <span>·</span>
            <button
              type="button"
              onClick={() => onTogglePin?.(msg.id)}
              style={{
                border: "none",
                background: "transparent",
                padding: 0,
                color: effectivePinned ? "var(--m-ink)" : "var(--m-ink-3)",
                fontWeight: effectivePinned ? 600 : 450,
                fontSize: 11.5,
                cursor: "pointer",
              }}
            >
              {effectivePinned ? "取消置顶" : "置顶"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
