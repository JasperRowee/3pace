import React, { useState } from "react";
import type {
  ActionCardPayload,
  Bot,
  FileContextCapsule,
  Message,
  SkillItem,
} from "@3pace/shared";
import { BotAvatar } from "@3pace/ui";
import { Check, Download, FileCode2, FileSpreadsheet, FileText } from "lucide-react";
import { formatShortTime } from "../format.ts";
import { isTtsSupported, speakMessage } from "../lib/tts.ts";
import { MobileActionCard } from "./MobileActionCard.tsx";

export interface ChatMessageItemProps {
  msg: Message;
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
        <div className="tp-msg-bubble-user">{msg.text}</div>
      </div>
    );
  }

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

        {/* Bubble-Free Clean Prose Directly on Pure #FFFFFF Canvas */}
        {msg.text && (
          <div className="tp-msg-prose-bot">
            {renderBotProse(msg.text)}
            {isStreaming && <span style={{ marginLeft: 3, color: "var(--m-ink-3)" }}>▍</span>}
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
