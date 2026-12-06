import React, { useEffect, useMemo, useRef, useState } from "react";
import type { AppBootstrapSnapshot, Bot, ChatAttachment, Friend } from "@3pace/shared";
import { BotAvatar, GroupAvatar, PersonAvatar } from "@3pace/ui";
import { Check, Clock, Link2, Loader2, Paperclip, Search, Send, Share2, X } from "lucide-react";
import type { MobileApiClient } from "../api.ts";
import { enqueuePendingOfflineShare, type PendingOfflineShare } from "../lib/offlineShareOutbox.ts";

export interface IncomingShareFile {
  name: string;
  mimeType?: string;
  dataBase64: string;
}

export interface IncomingSharePayload {
  title?: string;
  text?: string;
  url?: string;
  files?: IncomingShareFile[];
}

function estimateBase64ByteLength(b64: string): number {
  const raw = b64.includes(",") ? (b64.split(",").pop() ?? "") : b64;
  const cleaned = raw.replace(/\s+/g, "");
  const padding = cleaned.endsWith("==") ? 2 : cleaned.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((cleaned.length * 3) / 4) - padding);
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function base64ToFile(item: IncomingShareFile): File {
  const raw = item.dataBase64.includes(",") ? (item.dataBase64.split(",").pop() ?? "") : item.dataBase64;
  const binary = atob(raw);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new File([bytes], item.name || "file", {
    type: item.mimeType || "application/octet-stream",
  });
}

function fileToIncomingShareFile(file: File): Promise<IncomingShareFile> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const b64 = result.includes(",") ? (result.split(",").pop() ?? "") : result;
      resolve({
        name: file.name || "file",
        mimeType: file.type || "application/octet-stream",
        dataBase64: b64,
      });
    };
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read file"));
    reader.readAsDataURL(file);
  });
}

export interface MobileIncomingShareSheetProps {
  payload: IncomingSharePayload | null;
  snapshot: AppBootstrapSnapshot;
  api: MobileApiClient;
  defaultThreadId?: string | null;
  isOnline?: boolean;
  onSent: (threadId: string) => void;
  onQueuedOffline?: (item: PendingOfflineShare) => void;
  onClose: () => void;
}

export function buildComposedShareText(payload: IncomingSharePayload, note: string): string {
  const parts: string[] = [];
  const trimmedNote = note.trim();
  const title = payload.title?.trim() ?? "";
  const text = payload.text?.trim() ?? "";
  const url = payload.url?.trim() ?? "";

  if (trimmedNote) {
    parts.push(trimmedNote);
  }

  const bodyLines: string[] = [];
  if (title && title !== text) {
    bodyLines.push(title);
  }
  if (text) {
    bodyLines.push(text);
  }
  if (url && !text.includes(url)) {
    bodyLines.push(url);
  }

  if (bodyLines.length > 0) {
    parts.push(bodyLines.join("\n"));
  }

  return parts.join("\n\n").trim();
}

export function MobileIncomingShareSheet({
  payload,
  snapshot,
  api,
  defaultThreadId,
  isOnline = true,
  onSent,
  onQueuedOffline,
  onClose,
}: MobileIncomingShareSheetProps) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | "bot_dm" | "group" | "friend_dm">("all");
  const [note, setNote] = useState("");
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [pendingIncomingFiles, setPendingIncomingFiles] = useState<IncomingShareFile[]>(() => payload?.files ?? []);
  const [uploading, setUploading] = useState(false);
  const [sending, setSending] = useState(false);
  const [detectedOffline, setDetectedOffline] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const effectivelyOffline = !isOnline || detectedOffline;

  const botMap = useMemo(() => new Map<string, Bot>(snapshot.bots.map((b) => [b.id, b])), [snapshot.bots]);
  const friendMap = useMemo(() => new Map<string, Friend>(snapshot.friends.map((f) => [f.id, f])), [snapshot.friends]);
  const groupMap = useMemo(() => new Map(snapshot.groups.map((g) => [g.id, g])), [snapshot.groups]);

  const personalAssistantThreadId = useMemo(() => {
    const assistantBotId = snapshot.me.assistantBotId ?? snapshot.bots[0]?.id;
    if (assistantBotId) {
      const matched = snapshot.threads.find(
        (t) => t.kind === "bot_dm" && (t.targetId === assistantBotId || t.id === `thread-bot-${assistantBotId}`),
      );
      if (matched) return matched.id;
    }
    return snapshot.threads.find((t) => t.kind === "bot_dm")?.id ?? snapshot.threads[0]?.id ?? null;
  }, [snapshot.me.assistantBotId, snapshot.bots, snapshot.threads]);

  const resolvedDefaultThreadId = useMemo(() => {
    if (defaultThreadId && snapshot.threads.some((t) => t.id === defaultThreadId && !t.hidden)) {
      return defaultThreadId;
    }
    return personalAssistantThreadId;
  }, [defaultThreadId, snapshot.threads, personalAssistantThreadId]);

  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(resolvedDefaultThreadId);

  useEffect(() => {
    if (!payload) return;
    setSelectedThreadId(resolvedDefaultThreadId);
    setQuery("");
    setFilter("all");
    setNote("");
    setAttachments([]);
    setPendingIncomingFiles(payload.files ? [...payload.files] : []);
    setDetectedOffline(false);
    setErrorMsg(null);
  }, [payload, resolvedDefaultThreadId]);

  useEffect(() => {
    if (isOnline) {
      setDetectedOffline(false);
    }
  }, [isOnline]);

  const candidates = useMemo(() => {
    const q = query.trim().toLowerCase();
    return snapshot.threads
      .filter((t) => {
        if (t.hidden) return false;
        if (filter !== "all" && t.kind !== filter) return false;
        if (q && !t.title.toLowerCase().includes(q)) return false;
        return true;
      })
      .sort((a, b) => {
        if (a.id === resolvedDefaultThreadId) return -1;
        if (b.id === resolvedDefaultThreadId) return 1;
        if (a.id === personalAssistantThreadId) return -1;
        if (b.id === personalAssistantThreadId) return 1;
        return b.lastMessageAt - a.lastMessageAt;
      });
  }, [snapshot.threads, filter, query, resolvedDefaultThreadId, personalAssistantThreadId]);

  const selectedThread = useMemo(
    () => (selectedThreadId ? snapshot.threads.find((t) => t.id === selectedThreadId) ?? null : null),
    [selectedThreadId, snapshot.threads],
  );

  if (!payload) return null;

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (files.length === 0) return;
    setUploading(true);
    setErrorMsg(null);
    try {
      for (const file of files) {
        if (effectivelyOffline) {
          try {
            const staged = await fileToIncomingShareFile(file);
            setPendingIncomingFiles((prev) => [...prev, staged]);
          } catch {
            setErrorMsg(`读取「${file.name}」失败`);
          }
          continue;
        }
        const uploaded = await api.uploadAttachment(file);
        if (uploaded) {
          setAttachments((prev) => [...prev, uploaded]);
        } else {
          // Host likely unreachable: stage locally for offline outbox
          try {
            const staged = await fileToIncomingShareFile(file);
            setPendingIncomingFiles((prev) => [...prev, staged]);
            setDetectedOffline(true);
          } catch {
            setErrorMsg(`上传「${file.name}」失败`);
          }
        }
      }
    } finally {
      setUploading(false);
    }
  };

  const handleQueueOffline = async () => {
    if (!selectedThreadId || sending || uploading) return;
    const composedText = buildComposedShareText(payload, note);
    if (!composedText && attachments.length === 0 && pendingIncomingFiles.length === 0) {
      setErrorMsg("暂无可暂存的分享内容");
      return;
    }
    setSending(true);
    setErrorMsg(null);
    try {
      const stagedPayload: IncomingSharePayload = {
        ...(payload.title?.trim() ? { title: payload.title.trim() } : {}),
        ...(payload.text?.trim() ? { text: payload.text.trim() } : {}),
        ...(payload.url?.trim() ? { url: payload.url.trim() } : {}),
        ...(pendingIncomingFiles.length > 0 ? { files: pendingIncomingFiles } : {}),
      };
      const saved = await enqueuePendingOfflineShare({
        threadId: selectedThreadId,
        threadTitle: selectedThread?.title ?? "指定聊天",
        payload: stagedPayload,
        note: note.trim(),
      });
      if (onQueuedOffline) {
        onQueuedOffline(saved);
      } else {
        onClose();
      }
    } catch {
      setErrorMsg("本地离线暂存失败，请稍后重试");
    } finally {
      setSending(false);
    }
  };

  const handleSend = async () => {
    if (!selectedThreadId || sending || uploading) return;
    if (effectivelyOffline) {
      await handleQueueOffline();
      return;
    }
    const composedText = buildComposedShareText(payload, note);
    if (!composedText && attachments.length === 0 && pendingIncomingFiles.length === 0) {
      setErrorMsg("暂无可发送的分享内容");
      return;
    }
    setSending(true);
    setErrorMsg(null);
    try {
      const finalAttachments: ChatAttachment[] = [...attachments];
      if (pendingIncomingFiles.length > 0) {
        const remaining: IncomingShareFile[] = [];
        for (let i = 0; i < pendingIncomingFiles.length; i += 1) {
          const incoming = pendingIncomingFiles[i];
          if (!incoming) continue;
          try {
            const file = base64ToFile(incoming);
            const uploaded = await api.uploadAttachment(file);
            if (uploaded) {
              finalAttachments.push(uploaded);
              setAttachments((prev) => [...prev, uploaded]);
            } else {
              remaining.push(...pendingIncomingFiles.slice(i));
              setPendingIncomingFiles(remaining);
              setDetectedOffline(true);
              setErrorMsg(null);
              return;
            }
          } catch {
            remaining.push(...pendingIncomingFiles.slice(i));
            setPendingIncomingFiles(remaining);
            setDetectedOffline(true);
            setErrorMsg(null);
            return;
          }
        }
        setPendingIncomingFiles([]);
      }

      const ok = await api.sendMessage(
        selectedThreadId,
        composedText,
        null,
        finalAttachments.length > 0 ? finalAttachments : undefined,
      );
      if (ok) {
        onSent(selectedThreadId);
      } else {
        setDetectedOffline(true);
        setErrorMsg(null);
      }
    } catch {
      setDetectedOffline(true);
      setErrorMsg(null);
    } finally {
      setSending(false);
    }
  };

  const hasPreviewContent = Boolean(payload.title?.trim() || payload.url?.trim() || payload.text?.trim());

  return (
    <div className="tp-sheet-backdrop" onClick={onClose} style={{ zIndex: 120 }}>
      <div
        className="tp-sheet-panel tp-safe-bottom"
        onClick={(e) => e.stopPropagation()}
        style={{ maxHeight: "86vh", display: "flex", flexDirection: "column" }}
      >
        {/* Header */}
        <div
          className="tp-hairline-b"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "14px 14px 12px 16px",
            gap: 10,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            <span
              style={{
                width: 26,
                height: 26,
                borderRadius: 8,
                background: "var(--m-subtle)",
                color: "var(--m-ink)",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              }}
            >
              <Share2 size={13.5} strokeWidth={2} />
            </span>
            <span style={{ fontSize: 16, fontWeight: 650, letterSpacing: "-0.015em", color: "var(--m-ink)" }}>
              转发到指定聊天
            </span>
          </div>
          <button
            type="button"
            aria-label="关闭外部分享"
            onClick={onClose}
            className="tp-tap"
            style={{
              width: 32,
              minWidth: 32,
              height: 32,
              minHeight: 32,
              borderRadius: 999,
              border: "none",
              background: "transparent",
              color: "var(--m-ink-3)",
            }}
          >
            <X size={18} />
          </button>
        </div>

        {/* Shared Content Preview + Optional File Picker + Note + Search */}
        <div style={{ padding: "12px 16px 8px", display: "flex", flexDirection: "column", gap: 10 }}>
          {hasPreviewContent && (
            <div
              style={{
                padding: "10px 12px",
                borderRadius: 13,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-card-soft)",
                display: "flex",
                flexDirection: "column",
                gap: 5,
              }}
            >
              {payload.title?.trim() && (
                <div
                  style={{
                    fontSize: 13.5,
                    fontWeight: 600,
                    color: "var(--m-ink)",
                    lineHeight: 1.4,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {payload.title.trim()}
                </div>
              )}
              {payload.url?.trim() && (
                <div
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 5,
                    fontSize: 12,
                    color: "var(--m-ink-2)",
                    minWidth: 0,
                  }}
                >
                  <Link2 size={12.5} style={{ flexShrink: 0, color: "var(--m-ink-3)" }} />
                  <span
                    style={{
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {payload.url.trim()}
                  </span>
                </div>
              )}
              {payload.text?.trim() && (
                <div
                  style={{
                    fontSize: 12.5,
                    color: "var(--m-ink-2)",
                    lineHeight: 1.45,
                    maxHeight: 74,
                    overflowY: "auto",
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-word",
                  }}
                >
                  {payload.text.trim()}
                </div>
              )}
            </div>
          )}

          {/* Optional File Attachment Picker */}
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="image/*,.pdf,.txt,.md,.json,.csv,.zip,.ts,.tsx,.js,.py"
              style={{ display: "none" }}
              onChange={(e) => void handleFileChange(e)}
            />
            <button
              type="button"
              disabled={uploading || sending}
              onClick={() => fileInputRef.current?.click()}
              className="tp-tap"
              style={{
                height: 30,
                minHeight: 30,
                padding: "0 11px",
                borderRadius: 999,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                color: "var(--m-ink-2)",
                fontSize: 12,
                fontWeight: 500,
                gap: 5,
                opacity: uploading ? 0.65 : 1,
              }}
            >
              {uploading ? <Loader2 size={12.5} className="animate-spin" /> : <Paperclip size={12.5} />}
              <span>{uploading ? "上传中…" : "附带文件（可选）"}</span>
            </button>

            {pendingIncomingFiles.map((file, idx) => (
              <span
                key={`incoming-${file.name}-${idx}`}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  height: 28,
                  padding: "0 8px 0 10px",
                  borderRadius: 999,
                  background: "var(--m-subtle)",
                  color: "var(--m-ink)",
                  fontSize: 12,
                  fontWeight: 500,
                  maxWidth: 220,
                }}
              >
                <Paperclip size={11.5} style={{ flexShrink: 0, color: "var(--m-ink-3)" }} />
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {file.name}
                </span>
                <span style={{ fontSize: 10.5, color: "var(--m-ink-3)", flexShrink: 0 }}>
                  {formatByteSize(estimateBase64ByteLength(file.dataBase64))}
                </span>
                <button
                  type="button"
                  disabled={sending}
                  aria-label={`移除 ${file.name}`}
                  onClick={() => setPendingIncomingFiles((prev) => prev.filter((_, i) => i !== idx))}
                  style={{
                    border: "none",
                    background: "transparent",
                    color: "var(--m-ink-3)",
                    padding: 0,
                    display: "inline-flex",
                    cursor: "pointer",
                  }}
                >
                  <X size={12} />
                </button>
              </span>
            ))}

            {attachments.map((att) => (
              <span
                key={att.id}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  height: 28,
                  padding: "0 8px 0 10px",
                  borderRadius: 999,
                  background: "var(--m-subtle)",
                  color: "var(--m-ink)",
                  fontSize: 12,
                  fontWeight: 500,
                  maxWidth: 180,
                }}
              >
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {att.name}
                </span>
                <button
                  type="button"
                  aria-label={`移除 ${att.name}`}
                  onClick={() => setAttachments((prev) => prev.filter((x) => x.id !== att.id))}
                  style={{
                    border: "none",
                    background: "transparent",
                    color: "var(--m-ink-3)",
                    padding: 0,
                    display: "inline-flex",
                    cursor: "pointer",
                  }}
                >
                  <X size={12} />
                </button>
              </span>
            ))}
          </div>

          {/* Optional Note */}
          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="附言（可选）…"
            style={{
              width: "100%",
              height: 36,
              padding: "0 11px",
              borderRadius: 10,
              border: "0.5px solid var(--m-border)",
              background: "var(--m-surface)",
              color: "var(--m-ink)",
              fontSize: 13,
              outline: "none",
              boxSizing: "border-box",
            }}
          />

          {/* Search & Filter */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              height: 36,
              padding: "0 11px",
              borderRadius: 11,
              background: "var(--m-subtle)",
            }}
          >
            <Search size={14} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索聊天室、好友或 AI 助理…"
              style={{
                flex: 1,
                minWidth: 0,
                border: "none",
                background: "transparent",
                color: "var(--m-ink)",
                fontSize: 13.5,
                outline: "none",
              }}
            />
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            {(
              [
                { id: "all", label: "全部" },
                { id: "bot_dm", label: "AI 助理" },
                { id: "group", label: "群聊" },
                { id: "friend_dm", label: "好友" },
              ] as const
            ).map((seg) => {
              const active = filter === seg.id;
              return (
                <button
                  key={seg.id}
                  type="button"
                  onClick={() => setFilter(seg.id)}
                  style={{
                    height: 28,
                    padding: "0 11px",
                    borderRadius: 999,
                    border: "none",
                    background: active ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                    color: active ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                    fontSize: 12,
                    fontWeight: 500,
                    cursor: "pointer",
                  }}
                >
                  {seg.label}
                </button>
              );
            })}
          </div>

          {effectivelyOffline && (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 6,
                padding: "7px 10px",
                borderRadius: 10,
                background: "var(--m-subtle)",
                color: "var(--m-ink-2)",
                fontSize: 12,
                lineHeight: 1.4,
              }}
            >
              <Clock size={12.5} style={{ flexShrink: 0, color: "var(--m-ink-3)" }} />
              <span>当前暂未连上电脑 · 可先选好聊天离线暂存，电脑上线后自动发送</span>
            </div>
          )}

          {errorMsg && (
            <div style={{ fontSize: 12, color: "var(--status-danger, #DC2626)" }}>{errorMsg}</div>
          )}
        </div>

        {/* Selectable Room List */}
        <div
          className="tp-scroll-y"
          style={{
            flex: 1,
            minHeight: 140,
            padding: "2px 16px 10px",
            display: "flex",
            flexDirection: "column",
          }}
        >
          {candidates.length === 0 ? (
            <div style={{ padding: "28px 0", textAlign: "center", fontSize: 13, color: "var(--m-ink-3)" }}>
              没有找到匹配的聊天室
            </div>
          ) : (
            candidates.map((t, idx) => {
              const friend = t.kind === "friend_dm" ? friendMap.get(t.targetId) : undefined;
              const bot = t.kind === "bot_dm" ? botMap.get(t.targetId) : undefined;
              const group = t.kind === "group" ? groupMap.get(t.targetId) : undefined;
              const groupBots = group
                ? group.memberBotIds.map((id) => botMap.get(id)).filter((b): b is Bot => Boolean(b))
                : [];
              const isSelected = selectedThreadId === t.id;
              const isDefaultAssistant = t.id === personalAssistantThreadId;

              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setSelectedThreadId(t.id)}
                  className={idx > 0 ? "tp-hairline-t" : undefined}
                  style={{
                    width: "100%",
                    padding: "10px 6px",
                    border: "none",
                    background: isSelected ? "var(--m-card-soft)" : "transparent",
                    borderRadius: isSelected ? 12 : 0,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                    textAlign: "left",
                    cursor: "pointer",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0, flex: 1 }}>
                    {t.kind === "bot_dm" ? (
                      <BotAvatar bot={bot} size={34} />
                    ) : t.kind === "group" ? (
                      <GroupAvatar members={groupBots} size={34} label={t.title} />
                    ) : (
                      <PersonAvatar
                        name={friend?.name ?? t.title}
                        avatarUrl={friend?.avatarUrl}
                        size={34}
                        online={friend?.status === "online"}
                      />
                    )}
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                        <span
                          style={{
                            fontSize: 14,
                            fontWeight: isSelected ? 600 : 500,
                            color: "var(--m-ink)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {t.title}
                        </span>
                        {isDefaultAssistant && (
                          <span
                            style={{
                              fontSize: 10,
                              padding: "1px 6px",
                              borderRadius: 999,
                              background: "var(--m-subtle)",
                              color: "var(--m-ink-2)",
                              flexShrink: 0,
                            }}
                          >
                            个人助理
                          </span>
                        )}
                      </div>
                      <div style={{ fontSize: 11.5, color: "var(--m-ink-3)", marginTop: 1 }}>
                        {t.kind === "friend_dm"
                          ? friend?.status === "online"
                            ? "好友 · 在线"
                            : "好友 · 离线"
                          : t.kind === "group"
                            ? `群聊 · ${(group?.memberBotIds.length ?? 0) + (group?.memberFriendIds.length ?? 0) + 1} 成员`
                            : "AI 助理"}
                      </div>
                    </div>
                  </div>

                  <span
                    style={{
                      width: 22,
                      height: 22,
                      borderRadius: 999,
                      border: isSelected ? "none" : "1.5px solid var(--m-border)",
                      background: isSelected ? "var(--m-capsule-bg)" : "transparent",
                      color: "var(--m-capsule-ink)",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      flexShrink: 0,
                    }}
                  >
                    {isSelected && <Check size={13} strokeWidth={2.4} />}
                  </span>
                </button>
              );
            })
          )}
        </div>

        {/* Sticky Footer with 发送 Button */}
        <div
          className="tp-hairline-t"
          style={{
            padding: "10px 16px 14px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            background: "var(--m-surface)",
          }}
        >
          <div
            style={{
              minWidth: 0,
              flex: 1,
              fontSize: 12.5,
              color: "var(--m-ink-2)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {selectedThread ? `发送至：${selectedThread.title}` : "请选择一个聊天室"}
          </div>
          <button
            type="button"
            disabled={!selectedThreadId || sending || uploading}
            onClick={() => void handleSend()}
            className="tp-tap"
            style={{
              height: 38,
              minHeight: 38,
              padding: "0 18px",
              borderRadius: 999,
              border: "none",
              background: selectedThreadId ? "var(--m-capsule-bg)" : "var(--m-subtle)",
              color: selectedThreadId ? "var(--m-capsule-ink)" : "var(--m-ink-3)",
              fontSize: 13.5,
              fontWeight: 600,
              gap: 6,
              flexShrink: 0,
              opacity: !selectedThreadId || sending || uploading ? 0.55 : 1,
            }}
          >
            {sending ? (
              <Loader2 size={14} className="animate-spin" />
            ) : effectivelyOffline ? (
              <Clock size={13.5} />
            ) : (
              <Send size={13.5} />
            )}
            <span>
              {sending
                ? effectivelyOffline
                  ? "暂存中…"
                  : "发送中…"
                : effectivelyOffline
                  ? "离线暂存 · 上线自动发"
                  : "发送"}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
