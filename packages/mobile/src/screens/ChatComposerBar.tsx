import React, { useEffect, useMemo, useRef, useState } from "react";
import type { ChatAttachment, DocItem, FileContextCapsule, Message } from "@3pace/shared";
import { ArrowUp, Check, FileCode2, FileSpreadsheet, FileText, ImagePlus, Loader2, Mic, Paperclip, Plus, ShieldCheck, Square, X } from "lucide-react";

export interface MentionCandidate {
  id: string;
  name: string;
  subtitle: string;
}

export type MobileComposerWorkMode = "chat" | "dispatch";

export interface ExternalMentionInsert {
  id: number;
  name: string;
  rawText?: string;
  replaceDraft?: boolean;
}

export interface ChatComposerBarProps {
  threadTitle: string;
  contextHint?: string;
  docs: DocItem[];
  mentionCandidates?: MentionCandidate[];
  isBotBusy?: boolean;
  stopping?: boolean;
  disabled?: boolean;
  disabledHint?: string;
  pickerOpenExternal?: boolean;
  onPickerOpenChange?: (open: boolean) => void;
  externalMentionInsert?: ExternalMentionInsert | null;
  onConsumeExternalMention?: () => void;
  replyingTo?: Message | null;
  onCancelReply?: () => void;
  workMode?: MobileComposerWorkMode;
  onWorkModeChange?: (mode: MobileComposerWorkMode) => void;
  /** Simplified binary mode: false = 自由, true = 获准再动手 */
  approvalGatedMode?: boolean;
  onToggleApprovalGatedMode?: (enabled: boolean) => void;
  /** Whether a one-shot write unlock is active while 获准再动手 is enabled */
  oneShotWriteUnlocked?: boolean;
  /** 1-tap greenlight handler for 获准再动手 mode */
  onGreenlight?: () => void | Promise<void>;
  greenlighting?: boolean;
  loopEnabled?: boolean;
  loopMaxRounds?: number | null;
  onUploadAttachment?: (file: File) => Promise<ChatAttachment | null>;
  onStop?: () => void;
  /** Integrated upward-growing drawer rendered inside the composer rounded card */
  topDrawer?: React.ReactNode;
  /** Fires with the slash query when draft starts with `/` (e.g. "" for `/`, "com" for `/com`), or null otherwise */
  onSlashQueryChange?: (query: string | null) => void;
  /** Increment to clear the current draft (e.g. after executing a slash command) */
  clearDraftSignal?: number;
  onSend: (
    text: string,
    capsule: FileContextCapsule | null,
    attachments?: ChatAttachment[],
    opts?: {
      replyToId?: string | null;
      workMode?: MobileComposerWorkMode;
      loopEnabled?: boolean;
      loopMaxRounds?: number | null;
    },
  ) => void;
}

function kindMeta(kind: DocItem["kind"] | FileContextCapsule["targetKind"]) {
  if (kind === "sheet") return { label: "表格", Icon: FileSpreadsheet };
  if (kind === "code" || kind === "local_file") return { label: "代码", Icon: FileCode2 };
  return { label: "文档", Icon: FileText };
}

export function ChatComposerBar({
  threadTitle,
  contextHint = "本地端到端加密",
  docs,
  mentionCandidates = [],
  isBotBusy = false,
  stopping = false,
  disabled = false,
  disabledHint,
  pickerOpenExternal,
  onPickerOpenChange,
  externalMentionInsert,
  onConsumeExternalMention,
  replyingTo = null,
  onCancelReply,
  workMode: controlledWorkMode,
  onWorkModeChange,
  approvalGatedMode = false,
  onToggleApprovalGatedMode,
  oneShotWriteUnlocked = false,
  onGreenlight,
  greenlighting = false,
  loopEnabled = false,
  loopMaxRounds = 10,
  onUploadAttachment,
  onStop,
  topDrawer,
  onSlashQueryChange,
  clearDraftSignal,
  onSend,
}: ChatComposerBarProps) {
  const [draft, setDraft] = useState("");
  const [internalPickerOpen, setInternalPickerOpen] = useState(false);
  const [internalWorkMode, setInternalWorkMode] = useState<MobileComposerWorkMode>("chat");
  const [attachedCapsule, setAttachedCapsule] = useState<FileContextCapsule | null>(null);
  const [pendingAttachments, setPendingAttachments] = useState<ChatAttachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [voiceActive, setVoiceActive] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastConsumedMentionIdRef = useRef<number | null>(null);
  const lastSubmitAtRef = useRef(0);

  const pickerOpen = pickerOpenExternal ?? internalPickerOpen;
  const setPickerOpen = (next: boolean) => {
    setInternalPickerOpen(next);
    onPickerOpenChange?.(next);
  };

  const workMode = controlledWorkMode ?? internalWorkMode;
  const setWorkMode = (next: MobileComposerWorkMode) => {
    setInternalWorkMode(next);
    onWorkModeChange?.(next);
  };

  // Controlled external @mention or /skill insertion (prevents duplicate @@)
  useEffect(() => {
    if (!externalMentionInsert || disabled) return;
    if (lastConsumedMentionIdRef.current === externalMentionInsert.id) return;
    lastConsumedMentionIdRef.current = externalMentionInsert.id;
    if (externalMentionInsert.rawText !== undefined) {
      const snippet = externalMentionInsert.rawText;
      setDraft((prev) => {
        if (externalMentionInsert.replaceDraft) return snippet;
        const trimmedEnd = prev.trimEnd();
        if (!trimmedEnd) return snippet;
        const sep = /\s$/.test(prev) ? "" : " ";
        return `${prev}${sep}${snippet}`;
      });
      window.setTimeout(() => textareaRef.current?.focus(), 20);
    } else {
      const cleanName = externalMentionInsert.name.replace(/^@+/, "").trim();
      if (cleanName) {
        setDraft((prev) => {
          if (/(^|\s)@+$/.test(prev)) {
            return prev.replace(/(^|\s)@+$/, `$1@${cleanName} `);
          }
          const trimmedEnd = prev.trimEnd();
          if (!trimmedEnd) return `@${cleanName} `;
          const sep = /\s$/.test(prev) ? "" : " ";
          return `${prev}${sep}@${cleanName} `;
        });
        window.setTimeout(() => textareaRef.current?.focus(), 20);
      }
    }
    onConsumeExternalMention?.();
  }, [externalMentionInsert, disabled, onConsumeExternalMention]);

  useEffect(() => {
    if (replyingTo && !disabled) {
      textareaRef.current?.focus();
    }
  }, [replyingTo, disabled]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(108, Math.max(24, el.scrollHeight))}px`;
  }, [draft]);

  const lastClearSignalRef = useRef<number | undefined>(clearDraftSignal);
  useEffect(() => {
    if (clearDraftSignal !== undefined && clearDraftSignal !== lastClearSignalRef.current) {
      lastClearSignalRef.current = clearDraftSignal;
      setDraft("");
    }
  }, [clearDraftSignal]);

  useEffect(() => {
    if (!onSlashQueryChange) return;
    if (disabled) {
      onSlashQueryChange(null);
      return;
    }
    const m = /^\/([^\s]*)$/.exec(draft);
    onSlashQueryChange(m ? (m[1] ?? "") : null);
  }, [draft, disabled, onSlashQueryChange]);

  const mentionMatch = useMemo(() => {
    if (disabled || mentionCandidates.length === 0) return null;
    const m = /(?:^|\s)@+([^\s@]*)$/.exec(draft);
    if (!m) return null;
    const query = (m[1] ?? "").toLowerCase();
    const list = mentionCandidates.filter((c) => !query || c.name.toLowerCase().includes(query));
    return list.length > 0 ? { query, list } : null;
  }, [draft, mentionCandidates, disabled]);

  const insertCanonicalMention = (name: string) => {
    const cleanName = name.replace(/^@+/, "").trim();
    setDraft((prev) => prev.replace(/(^|\s)@+([^\s@]*)$/, `$1@${cleanName} `));
    textareaRef.current?.focus();
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (!onUploadAttachment || files.length === 0 || disabled) return;
    setUploading(true);
    try {
      for (const f of files) {
        const uploaded = await onUploadAttachment(f);
        if (uploaded) {
          setPendingAttachments((prev) => [...prev, uploaded]);
        }
      }
    } finally {
      setUploading(false);
    }
  };

  const hasText = !disabled && (draft.trim().length > 0 || pendingAttachments.length > 0);

  const submit = () => {
    if (disabled) return;
    const now = Date.now();
    if (now - lastSubmitAtRef.current < 600) return;
    const text = draft.trim().replace(/@{2,}/g, "@");
    if (!text && pendingAttachments.length === 0) return;
    lastSubmitAtRef.current = now;
    onSend(text, attachedCapsule, pendingAttachments.length > 0 ? pendingAttachments : undefined, {
      replyToId: replyingTo?.id ?? null,
      workMode,
      loopEnabled,
      loopMaxRounds,
    });
    setDraft("");
    setAttachedCapsule(null);
    setPendingAttachments([]);
    onCancelReply?.();
  };

  const toggleVoiceHint = () => {
    if (disabled) return;
    if (voiceActive) {
      setVoiceActive(false);
      return;
    }
    setVoiceActive(true);
    window.setTimeout(() => setVoiceActive(false), 1800);
  };

  const attachedMeta = attachedCapsule ? kindMeta(attachedCapsule.targetKind) : null;

  const replyPreviewText = useMemo(() => {
    if (!replyingTo) return "";
    const sender =
      replyingTo.senderName ??
      (replyingTo.role === "user" ? "我" : replyingTo.role === "bot" ? "AI" : "系统");
    const snippet = (replyingTo.text ?? "").replace(/\s+/g, " ").trim() || "[附件]";
    return `回复 ${sender}：${snippet}`;
  }, [replyingTo]);

  return (
    <div
      className="tp-composer-safe-bottom"
      style={{
        background: "var(--m-canvas)",
        position: "relative",
        zIndex: topDrawer ? 50 : undefined,
      }}
    >
      {/* Context Doc/Sheet Picker Popover */}
      {pickerOpen && !disabled && (
        <div
          style={{
            margin: "0 12px 6px",
            borderRadius: 18,
            padding: 6,
            background: "var(--m-surface)",
            border: "1px solid var(--m-border)",
            boxShadow: "0 8px 24px rgba(0, 0, 0, 0.08)",
            maxHeight: 176,
            overflowY: "auto",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "4px 8px 6px",
              fontSize: 11.5,
              fontWeight: 600,
              color: "var(--m-ink-3)",
            }}
          >
            <span>附加文档或表格上下文</span>
            <button
              type="button"
              onClick={() => setPickerOpen(false)}
              style={{ border: "none", background: "transparent", color: "var(--m-ink-3)", cursor: "pointer" }}
            >
              <X size={13} />
            </button>
          </div>
          {docs.length === 0 ? (
            <div style={{ padding: "8px 10px", fontSize: 12.5, color: "var(--m-ink-3)" }}>暂无可引用文档</div>
          ) : (
            docs.slice(0, 8).map((d) => {
              const meta = kindMeta(d.kind);
              const Icon = meta.Icon;
              return (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => {
                    setAttachedCapsule({
                      targetKind: d.kind === "sheet" ? "sheet" : d.kind === "code" ? "local_file" : "doc",
                      targetId: d.id,
                      title: d.title,
                      selectionLabel: d.kind === "sheet" ? "A1:E8" : undefined,
                    });
                    setPickerOpen(false);
                  }}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    width: "100%",
                    padding: "8px 9px",
                    borderRadius: 11,
                    border: "none",
                    background: "transparent",
                    color: "var(--m-ink)",
                    fontSize: 13,
                    textAlign: "left",
                    cursor: "pointer",
                  }}
                >
                  <Icon size={14} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
                  <span style={{ fontSize: 11.5, color: "var(--m-ink-3)", flexShrink: 0 }}>{meta.label}</span>
                  <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: 500 }}>
                    {d.title}
                  </span>
                </button>
              );
            })
          )}
        </div>
      )}

      {/* Canonical @Mention Picker */}
      {mentionMatch && (
        <div
          className="tp-no-scrollbar"
          style={{
            margin: "0 12px 6px",
            display: "flex",
            gap: 6,
            overflowX: "auto",
            padding: "2px 2px 4px",
          }}
        >
          {mentionMatch.list.slice(0, 8).map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => insertCanonicalMention(c.name)}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                height: 30,
                padding: "0 11px",
                borderRadius: 999,
                border: "1px solid var(--m-border)",
                background: "var(--m-surface)",
                color: "var(--m-ink)",
                fontSize: 12.5,
                fontWeight: 600,
                whiteSpace: "nowrap",
                flexShrink: 0,
                cursor: "pointer",
              }}
            >
              <span>@{c.name}</span>
              <span style={{ fontSize: 10.5, color: "var(--m-ink-3)", fontWeight: 500 }}>{c.subtitle}</span>
            </button>
          ))}
        </div>
      )}

      {/* Floating Rounded Composer Card (with optional integrated upward-growing drawer) */}
      <div
        className="tp-composer-card"
        style={{
          opacity: disabled ? 0.65 : 1,
          overflow: "hidden",
        }}
      >
        {topDrawer && (
          <div className="tp-hairline-b" style={{ margin: "-2px -2px 4px", paddingBottom: 2 }}>
            {topDrawer}
          </div>
        )}

        {/* Compact 获准再动手 Status + 1-Tap 确认开工 Strip */}
        {!disabled && onToggleApprovalGatedMode && approvalGatedMode && (
          <div
            className="tp-hairline-b"
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              padding: "1px 0 7px",
              marginBottom: 1,
            }}
          >
            <div style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}>
              <span
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: 999,
                  background: oneShotWriteUnlocked ? "#16A34A" : "#D97706",
                  flexShrink: 0,
                }}
              />
              <span
                style={{
                  fontSize: 11.5,
                  fontWeight: 550,
                  color: oneShotWriteUnlocked ? "#15803D" : "var(--m-ink-2)",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {oneShotWriteUnlocked ? "本次已获准开工 · 完成后自动重锁" : "获准再动手 · 讨论不改文件"}
              </span>
            </div>

            {onGreenlight && (
              oneShotWriteUnlocked ? (
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 3.5,
                    height: 24,
                    padding: "0 9px",
                    borderRadius: 999,
                    background: "rgba(22, 163, 74, 0.1)",
                    border: "0.5px solid rgba(22, 163, 74, 0.25)",
                    color: "#15803D",
                    fontSize: 11,
                    fontWeight: 600,
                    whiteSpace: "nowrap",
                    flexShrink: 0,
                  }}
                >
                  <Check size={11.5} strokeWidth={2.4} />
                  <span>已放行</span>
                </span>
              ) : (
                <button
                  type="button"
                  disabled={greenlighting}
                  onClick={() => void onGreenlight()}
                  className="tp-tap"
                  style={{
                    height: 25,
                    minHeight: 25,
                    minWidth: 0,
                    padding: "0 10px",
                    borderRadius: 999,
                    border: "none",
                    background: "var(--m-capsule-bg)",
                    color: "var(--m-capsule-ink)",
                    fontSize: 11.5,
                    fontWeight: 600,
                    gap: 4,
                    whiteSpace: "nowrap",
                    flexShrink: 0,
                    opacity: greenlighting ? 0.65 : 1,
                  }}
                >
                  {greenlighting ? (
                    <Loader2 size={11.5} className="tp-spin" />
                  ) : (
                    <ShieldCheck size={12} strokeWidth={2.1} />
                  )}
                  <span>{greenlighting ? "放行中…" : "确认开工"}</span>
                </button>
              )
            )}
          </div>
        )}
        <input
          ref={fileInputRef}
          type="file"
          multiple
          disabled={disabled}
          accept="image/*,.pdf,.txt,.md,.json,.csv,.zip,.ts,.tsx,.js,.py"
          style={{ display: "none" }}
          onChange={(e) => void handleFileChange(e)}
        />

        {/* Compact Reply-To Strip */}
        {replyingTo && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              padding: "3px 8px",
              borderLeft: "2px solid var(--m-ink)",
              color: "var(--m-ink-2)",
              fontSize: 12,
            }}
          >
            <span
              style={{
                flex: 1,
                minWidth: 0,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {replyPreviewText}
            </span>
            <button
              type="button"
              aria-label="取消回复"
              onClick={() => onCancelReply?.()}
              style={{
                border: "none",
                background: "transparent",
                color: "var(--m-ink-3)",
                padding: 0,
                display: "inline-flex",
                cursor: "pointer",
                flexShrink: 0,
              }}
            >
              <X size={13} />
            </button>
          </div>
        )}

        {/* Pending Uploaded Attachments Strip */}
        {(pendingAttachments.length > 0 || uploading) && (
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            {uploading && (
              <span style={{ fontSize: 11.5, color: "var(--m-ink-3)", padding: "2px 6px" }}>正在上传附件…</span>
            )}
            {pendingAttachments.map((att) => (
              <span
                key={att.id}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  height: 26,
                  padding: "0 8px 0 10px",
                  borderRadius: 999,
                  background: "var(--m-subtle)",
                  color: "var(--m-ink)",
                  fontSize: 12,
                  fontWeight: 550,
                  maxWidth: 180,
                }}
              >
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{att.name}</span>
                <button
                  type="button"
                  onClick={() => setPendingAttachments((prev) => prev.filter((x) => x.id !== att.id))}
                  style={{ border: "none", background: "transparent", color: "var(--m-ink-3)", padding: 0, display: "inline-flex", cursor: "pointer" }}
                >
                  <X size={12} />
                </button>
              </span>
            ))}
          </div>
        )}

        {/* Detachable Context Pill */}
        {attachedCapsule && attachedMeta && (
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                height: 26,
                padding: "0 9px 0 10px",
                borderRadius: 999,
                background: "var(--m-subtle)",
                color: "var(--m-ink)",
                fontSize: 12,
                fontWeight: 550,
                maxWidth: "100%",
              }}
            >
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                关于 {attachedMeta.label} · {attachedCapsule.title}
                {attachedCapsule.selectionLabel ? ` · ${attachedCapsule.selectionLabel}` : ""}
              </span>
              <button
                type="button"
                aria-label="移除上下文"
                onClick={() => setAttachedCapsule(null)}
                style={{
                  border: "none",
                  background: "transparent",
                  color: "var(--m-ink-3)",
                  padding: 0,
                  display: "inline-flex",
                  alignItems: "center",
                  cursor: "pointer",
                }}
              >
                <X size={13} />
              </button>
            </span>

            <button
              type="button"
              aria-label="切换引用文档"
              onClick={() => setPickerOpen(!pickerOpen)}
              style={{
                width: 24,
                height: 24,
                borderRadius: 999,
                border: "none",
                background: "var(--m-subtle)",
                color: "var(--m-ink-2)",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
              }}
            >
              <Plus size={13} />
            </button>
          </div>
        )}

        {/* Auto-Growing Textarea */}
        <textarea
          ref={textareaRef}
          rows={1}
          disabled={disabled}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
          placeholder={disabled ? (disabledHint ?? "当前会话仅可查看历史记录") : `给 ${threadTitle} 发消息…`}
          style={{
            width: "100%",
            border: "none",
            outline: "none",
            resize: "none",
            background: "transparent",
            color: "var(--m-ink)",
            fontSize: 15,
            lineHeight: 1.5,
            padding: "2px 0",
            fontFamily: "inherit",
            maxHeight: 108,
          }}
        />

        {/* Bottom Row: Attach / Image / Mic / 讨论·派单 Toggle / Soft-Red Stop / Circular Send */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 4, minWidth: 0, flex: 1 }}>
            <button
              type="button"
              disabled={disabled}
              aria-label="添加文档上下文"
              onClick={() => setPickerOpen(!pickerOpen)}
              style={{
                width: 26,
                height: 26,
                borderRadius: 999,
                border: "none",
                background: pickerOpen ? "var(--m-subtle)" : "transparent",
                color: pickerOpen ? "var(--m-ink)" : "var(--m-ink-3)",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                padding: 0,
                cursor: disabled ? "default" : "pointer",
                flexShrink: 0,
              }}
            >
              <Paperclip size={15} strokeWidth={1.8} />
            </button>

            {onUploadAttachment && (
              <button
                type="button"
                disabled={disabled}
                aria-label="发送图片或文件"
                onClick={() => fileInputRef.current?.click()}
                style={{
                  width: 26,
                  height: 26,
                  borderRadius: 999,
                  border: "none",
                  background: "transparent",
                  color: "var(--m-ink-3)",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  padding: 0,
                  cursor: disabled ? "default" : "pointer",
                  flexShrink: 0,
                }}
              >
                <ImagePlus size={15} strokeWidth={1.8} />
              </button>
            )}

            <button
              type="button"
              disabled={disabled}
              aria-label="语音输入"
              onClick={toggleVoiceHint}
              style={{
                width: 26,
                height: 26,
                borderRadius: 999,
                border: "none",
                background: voiceActive ? "var(--m-subtle)" : "transparent",
                color: voiceActive ? "var(--m-ink)" : "var(--m-ink-3)",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                padding: 0,
                cursor: disabled ? "default" : "pointer",
                flexShrink: 0,
              }}
            >
              <Mic size={15} strokeWidth={1.8} />
            </button>

            {voiceActive && (
              <span
                style={{
                  fontSize: 11,
                  color: "var(--m-ink-3)",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                点击键盘麦克风口述…
              </span>
            )}
            {!voiceActive && !disabled && onToggleApprovalGatedMode && (
              <div
                role="group"
                aria-label="执行权限模式"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  padding: 2,
                  borderRadius: 999,
                  background: "var(--m-subtle)",
                  border: "0.5px solid var(--m-border)",
                  flexShrink: 0,
                  marginLeft: 2,
                }}
              >
                <button
                  type="button"
                  aria-pressed={!approvalGatedMode}
                  onClick={() => onToggleApprovalGatedMode(false)}
                  style={{
                    height: 22,
                    padding: "0 8px",
                    borderRadius: 999,
                    border: "none",
                    background: !approvalGatedMode ? "var(--m-surface)" : "transparent",
                    boxShadow: !approvalGatedMode ? "0 1px 2px rgba(0, 0, 0, 0.08)" : "none",
                    color: !approvalGatedMode ? "var(--m-ink)" : "var(--m-ink-3)",
                    fontSize: 11,
                    fontWeight: !approvalGatedMode ? 650 : 500,
                    whiteSpace: "nowrap",
                    cursor: "pointer",
                  }}
                >
                  自由
                </button>
                <button
                  type="button"
                  aria-pressed={approvalGatedMode}
                  onClick={() => onToggleApprovalGatedMode(true)}
                  style={{
                    height: 22,
                    padding: "0 8px",
                    borderRadius: 999,
                    border: "none",
                    background: approvalGatedMode ? "var(--m-capsule-bg)" : "transparent",
                    color: approvalGatedMode ? "var(--m-capsule-ink)" : "var(--m-ink-3)",
                    fontSize: 11,
                    fontWeight: approvalGatedMode ? 650 : 500,
                    whiteSpace: "nowrap",
                    cursor: "pointer",
                  }}
                >
                  获准再动手
                </button>
              </div>
            )}
            {!voiceActive && !onToggleApprovalGatedMode && contextHint && (
              <span
                style={{
                  fontSize: 11,
                  color: "var(--m-ink-3)",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  marginLeft: 2,
                }}
              >
                {contextHint}
              </span>
            )}
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
            {isBotBusy && onStop && !disabled && (
              <button
                type="button"
                aria-label="停止生成"
                onClick={onStop}
                disabled={stopping}
                className="tp-tap"
                style={{
                  height: 34,
                  minHeight: 34,
                  padding: "0 11px",
                  borderRadius: 999,
                  border: "0.5px solid rgba(220, 38, 38, 0.28)",
                  background: "rgba(220, 38, 38, 0.1)",
                  color: "#DC2626",
                  fontSize: 12,
                  fontWeight: 600,
                  gap: 5,
                  flexShrink: 0,
                  opacity: stopping ? 0.65 : 1,
                }}
              >
                {stopping ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : (
                  <Square size={10} fill="currentColor" />
                )}
                <span>{stopping ? "停止中" : "停止"}</span>
              </button>
            )}
            <button
              type="button"
              aria-label="发送消息"
              onClick={submit}
              disabled={!hasText}
              className="tp-tap"
              style={{
                width: 34,
                minWidth: 34,
                height: 34,
                minHeight: 34,
                borderRadius: 999,
                border: "none",
                background: hasText ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                color: hasText ? "var(--m-capsule-ink)" : "var(--m-ink-muted)",
                flexShrink: 0,
              }}
            >
              <ArrowUp size={16} strokeWidth={2.3} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
