import type { ChatAttachment, EditorSelectionCapsule } from "@3pace/shared";
import { cn } from "@3pace/ui";
import {
  Check,
  File,
  FileCode2,
  FileImage,
  FileText,
  Link2,
  Loader2,
  MessageSquareText,
  Search,
  Share2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { IncomingSharePayload } from "../env.d.ts";
import { desktopApi } from "../lib/api.ts";
import { useAppState } from "../state/AppStateContext.tsx";
import { ThreadFace } from "./ThreadFace.tsx";

export interface StagedComposerShareItem {
  threadId: string;
  text?: string;
  attachments?: ChatAttachment[];
  /** File-center capsules: structured references the composer sends as `contextCapsules` (never as text). */
  contextCapsules?: EditorSelectionCapsule[];
}

export const COMPOSER_SHARE_STAGE_EVENT = "3pace:stage-composer-share";

const pendingStagedByThread = new Map<string, StagedComposerShareItem[]>();

export function enqueueStagedComposerShare(item: StagedComposerShareItem): void {
  const list = pendingStagedByThread.get(item.threadId) ?? [];
  list.push(item);
  pendingStagedByThread.set(item.threadId, list);
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent(COMPOSER_SHARE_STAGE_EVENT, { detail: { threadId: item.threadId } }),
    );
  }
}

export function drainStagedComposerShares(threadId: string): StagedComposerShareItem[] {
  const list = pendingStagedByThread.get(threadId);
  if (!list || list.length === 0) return [];
  pendingStagedByThread.delete(threadId);
  return list;
}

function basenameOf(filePath: string): string {
  const parts = filePath.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? filePath;
}

function fileIconFor(filePath: string) {
  const lower = filePath.toLowerCase();
  if (/\.(png|jpe?g|gif|webp|svg|heic|bmp)$/.test(lower)) {
    return FileImage;
  }
  if (/\.(ts|tsx|js|jsx|py|rs|go|java|json|yaml|yml|css|html|sh|md)$/.test(lower)) {
    return FileCode2;
  }
  if (/\.(txt|pdf|doc|docx|rtf|csv)$/.test(lower)) {
    return FileText;
  }
  return File;
}

function extractIncomingFiles(payload: IncomingSharePayload | null | undefined): string[] {
  if (!payload) return [];
  const incomingFiles = payload.filePaths ?? payload.files ?? [];
  return Array.isArray(incomingFiles)
    ? incomingFiles.filter((fp): fp is string => typeof fp === "string" && fp.trim().length > 0)
    : [];
}

function hasShareContent(payload: IncomingSharePayload | null | undefined): boolean {
  if (!payload) return false;
  const incomingFiles = extractIncomingFiles(payload);
  const hasFiles = incomingFiles.length > 0;
  const hasUrl = Boolean(payload.url?.trim());
  const hasText = Boolean(payload.text?.trim());
  return hasFiles || hasUrl || hasText;
}

export function IncomingShareModal() {
  const { snapshot, activeThreadId, openThread } = useAppState();
  const [queue, setQueue] = useState<IncomingSharePayload[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedThreadId, setSelectedThreadId] = useState<string>("");
  const [comment, setComment] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const currentShare = queue[0] ?? null;

  const enqueueShare = useCallback((incoming: IncomingSharePayload | IncomingSharePayload[]) => {
    const items = (Array.isArray(incoming) ? incoming : [incoming]).filter(hasShareContent);
    if (items.length === 0) return;
    setQueue((prev) => [...prev, ...items]);
  }, []);

  // Listen to Electron incoming share events + drain pending shares on mount
  useEffect(() => {
    const bridge = window.threePace;
    let unsub: (() => void) | undefined;

    if (typeof bridge?.onIncomingShare === "function") {
      unsub = bridge.onIncomingShare((payload) => {
        enqueueShare(payload);
      });
    }

    if (typeof bridge?.consumePendingShares === "function") {
      void bridge
        .consumePendingShares()
        .then((pending) => {
          if (Array.isArray(pending) && pending.length > 0) {
            enqueueShare(pending);
          }
        })
        .catch(() => {
          // ignore
        });
    }

    const onCustomShare = (e: Event) => {
      const detail = (e as CustomEvent<IncomingSharePayload | undefined>).detail;
      if (detail) enqueueShare(detail);
    };
    window.addEventListener("3pace:incoming-share", onCustomShare);

    return () => {
      unsub?.();
      window.removeEventListener("3pace:incoming-share", onCustomShare);
    };
  }, [enqueueShare]);

  // Pick default target thread: current activeThreadId, else Personal Assistant, else first thread
  const defaultThreadId = useMemo(() => {
    if (activeThreadId && snapshot.threads.some((t) => t.id === activeThreadId)) {
      return activeThreadId;
    }
    const assistant = snapshot.threads.find(
      (t) =>
        t.kind === "bot_dm" &&
        (t.id.includes("assistant") || /个人助手|Personal Assistant|助手/i.test(t.title)),
    );
    return assistant?.id ?? snapshot.threads[0]?.id ?? "";
  }, [activeThreadId, snapshot.threads]);

  useEffect(() => {
    if (!currentShare) return;
    setSelectedThreadId((prev) =>
      prev && snapshot.threads.some((t) => t.id === prev) ? prev : defaultThreadId,
    );
    setComment("");
    setError(null);
    setSearchQuery("");
  }, [currentShare, defaultThreadId, snapshot.threads]);

  const filteredThreads = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = snapshot.threads;
    if (!q) return list;
    return list.filter((t) => {
      const title = t.title.toLowerCase();
      const proj = (t.projectName ?? "").toLowerCase();
      return title.includes(q) || proj.includes(q);
    });
  }, [snapshot.threads, searchQuery]);

  const handleCloseCurrent = useCallback(() => {
    if (sending) return;
    setQueue((prev) => prev.slice(1));
    setError(null);
    setComment("");
  }, [sending]);

  useEffect(() => {
    if (!currentShare) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        handleCloseCurrent();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [currentShare, handleCloseCurrent]);

  const handleSend = async () => {
    if (!currentShare || !selectedThreadId || sending) return;
    setSending(true);
    setError(null);
    try {
      const incomingFiles = extractIncomingFiles(currentShare);
      const uploadedAttachments: ChatAttachment[] = [];
      for (const fp of incomingFiles) {
        const uploaded = await desktopApi.uploadAttachment({
          name: basenameOf(fp),
          mimeType: "",
          sourcePath: fp,
        });
        if (uploaded) {
          uploadedAttachments.push(uploaded);
        }
      }

      const textParts: string[] = [];
      if (comment.trim()) textParts.push(comment.trim());
      if (currentShare.text?.trim()) textParts.push(currentShare.text.trim());
      const sharedUrlStr = currentShare.url?.trim() ?? "";
      if (sharedUrlStr && !textParts.some((p) => p.includes(sharedUrlStr))) {
        textParts.push(sharedUrlStr);
      }
      const stagedText = textParts.join("\n\n");

      if (incomingFiles.length > 0 && uploadedAttachments.length === 0 && !stagedText) {
        setError("无法读取分享的文件，请检查文件权限后重试");
        return;
      }

      const targetId = selectedThreadId;
      enqueueStagedComposerShare({
        threadId: targetId,
        text: stagedText || undefined,
        attachments: uploadedAttachments.length > 0 ? uploadedAttachments : undefined,
        ...(currentShare.contextCapsules?.length ? { contextCapsules: currentShare.contextCapsules } : {}),
      });
      setQueue((prev) => prev.slice(1));
      setComment("");
      openThread(targetId);
    } finally {
      setSending(false);
    }
  };

  if (!currentShare) return null;

  const filePaths = extractIncomingFiles(currentShare);
  const sharedUrl = currentShare.url?.trim() ?? "";
  const sharedText = currentShare.text?.trim() ?? "";

  return (
    <div
      className="tp-modal-backdrop fixed inset-0 z-[9850] flex items-center justify-center p-4"
      style={{ background: "rgba(0, 0, 0, 0.36)", backdropFilter: "blur(6px)" }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) handleCloseCurrent();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="转发到 3pace 聊天"
        className="flex max-h-[82vh] w-full max-w-[460px] flex-col overflow-hidden rounded-[14px]"
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-strong)",
          boxShadow: "var(--shadow-popover)",
        }}
      >
        {/* Header */}
        <div
          className="flex shrink-0 items-center justify-between gap-2 px-4 py-3"
          style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <Share2 size={15} strokeWidth={1.85} className="shrink-0 text-[var(--ink-secondary)]" />
            <span className="truncate text-[13.5px] font-semibold text-[var(--ink-primary)]">
              分享到聊天
            </span>
            {queue.length > 1 ? (
              <span
                className="rounded-full px-1.5 py-0.5 text-[10.5px] text-[var(--ink-tertiary)]"
                style={{ border: "0.5px solid var(--edge-hairline)" }}
              >
                1 / {queue.length}
              </span>
            ) : null}
          </div>
          <button
            type="button"
            onClick={handleCloseCurrent}
            aria-label="关闭"
            className="tp-press inline-flex h-[26px] w-[26px] cursor-pointer items-center justify-center rounded-[7px] border-0 bg-transparent text-[var(--ink-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
          >
            <X size={14} />
          </button>
        </div>

        {/* Incoming items summary */}
        <div
          className="flex shrink-0 flex-col gap-1.5 px-4 py-3"
          style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
        >
          {filePaths.length > 0 ? (
            <div className="flex max-h-[112px] flex-col gap-1 overflow-y-auto">
              {filePaths.map((fp, idx) => {
                const Icon = fileIconFor(fp);
                return (
                  <div
                    key={`${fp}-${idx}`}
                    className="flex items-center gap-2 rounded-[8px] px-2.5 py-1.5 text-[12px] text-[var(--ink-primary)]"
                    style={{ border: "0.5px solid var(--edge-hairline)" }}
                  >
                    <Icon size={13.5} strokeWidth={1.75} className="shrink-0 text-[var(--ink-tertiary)]" />
                    <span className="min-w-0 flex-1 truncate font-medium">{basenameOf(fp)}</span>
                  </div>
                );
              })}
            </div>
          ) : null}

          {sharedUrl ? (
            <div
              className="flex items-center gap-2 rounded-[8px] px-2.5 py-1.5 text-[12px] text-[var(--ink-primary)]"
              style={{ border: "0.5px solid var(--edge-hairline)" }}
            >
              <Link2 size={13.5} strokeWidth={1.75} className="shrink-0 text-[var(--ink-tertiary)]" />
              <span className="font-mono-code min-w-0 flex-1 truncate text-[11.5px]">
                {sharedUrl}
              </span>
            </div>
          ) : null}

          {sharedText ? (
            <div
              className="flex items-start gap-2 rounded-[8px] px-2.5 py-1.5 text-[12px] text-[var(--ink-secondary)]"
              style={{ border: "0.5px solid var(--edge-hairline)" }}
            >
              <MessageSquareText
                size={13.5}
                strokeWidth={1.75}
                className="mt-0.5 shrink-0 text-[var(--ink-tertiary)]"
              />
              <span className="line-clamp-3 min-w-0 flex-1 leading-[1.45]">{sharedText}</span>
            </div>
          ) : null}
        </div>

        {/* Searchable room picker */}
        <div className="flex min-h-0 flex-1 flex-col px-4 pt-3 pb-2">
          <div
            className="mb-2 flex h-[32px] shrink-0 items-center gap-2 rounded-[8px] px-2.5"
            style={{ border: "0.5px solid var(--edge-hairline)" }}
          >
            <Search size={13} className="shrink-0 text-[var(--ink-muted)]" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索对话、群聊或助手…"
              className="h-full min-w-0 flex-1 border-0 bg-transparent text-[12.5px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
            />
          </div>

          <div className="flex max-h-[220px] min-h-[120px] flex-1 flex-col gap-0.5 overflow-y-auto">
            {filteredThreads.length === 0 ? (
              <div className="py-6 text-center text-[12px] text-[var(--ink-muted)]">
                未找到匹配的对话
              </div>
            ) : (
              filteredThreads.map((t) => {
                const selected = t.id === selectedThreadId;
                const kindLabel =
                  t.kind === "group" ? "群聊" : t.kind === "bot_dm" ? "AI 助手" : "好友";
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setSelectedThreadId(t.id)}
                    className={cn(
                      "tp-press flex w-full cursor-pointer items-center gap-2.5 rounded-[8px] border-0 px-2.5 py-2 text-left transition-colors",
                      selected
                        ? "bg-[var(--bg-active)] text-[var(--ink-primary)]"
                        : "bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]",
                    )}
                  >
                    <ThreadFace thread={t} snapshot={snapshot} size={24} />
                    <div className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                        {t.title}
                      </span>
                      <span className="truncate text-[11px] text-[var(--ink-muted)]">
                        {t.projectName ? `${kindLabel} · ${t.projectName}` : kindLabel}
                      </span>
                    </div>
                    {selected ? (
                      <Check size={14} strokeWidth={2.2} className="shrink-0 text-[var(--ink-primary)]" />
                    ) : null}
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Optional comment + footer */}
        <div
          className="flex shrink-0 flex-col gap-2.5 px-4 py-3"
          style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
        >
          <input
            type="text"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void handleSend();
              }
            }}
            placeholder="附言（可选）…"
            className="h-[32px] w-full rounded-[8px] bg-transparent px-2.5 text-[12.5px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
            style={{ border: "0.5px solid var(--edge-hairline)" }}
          />

          {error ? (
            <div className="text-[11.5px]" style={{ color: "var(--status-danger)" }}>
              {error}
            </div>
          ) : null}

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={sending}
              onClick={handleCloseCurrent}
              className="tp-press inline-flex h-[30px] cursor-pointer items-center rounded-[8px] bg-transparent px-3 text-[12px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-50"
              style={{ border: "0.5px solid var(--edge-hairline)" }}
            >
              取消
            </button>
            <button
              type="button"
              disabled={sending || !selectedThreadId}
              onClick={() => void handleSend()}
              className="tp-press inline-flex h-[30px] cursor-pointer items-center gap-1.5 rounded-[8px] border-0 bg-[var(--ink-primary)] px-3.5 text-[12px] font-medium text-[var(--bg-canvas)] transition-opacity hover:opacity-90 disabled:opacity-45"
            >
              {sending ? <Loader2 size={12.5} className="animate-spin" /> : <Share2 size={12} />}
              <span>{sending ? "准备中…" : "添加到输入框"}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
