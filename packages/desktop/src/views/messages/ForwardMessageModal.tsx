import type { ChatAttachment, ThreadSummary } from "@3pace/shared";
import { cn } from "@3pace/ui";
import { Check, Copy, ExternalLink, FileText, FolderOpen, Forward, Loader2, Search, Share, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { ThreadFace } from "../../components/ThreadFace.tsx";
import { desktopApi } from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
import { BrandLogo } from "../studio/BrandLogo.tsx";

type ExternalBridge = NonNullable<Window["threePace"]> & {
  openWithApp?: (absPath: string, appName: string) => Promise<boolean>;
  openExternalPath?: (absPath: string) => Promise<boolean>;
  showNativeShareMenu?: (payload: {
    filePath?: string;
    filePaths?: string[];
    texts?: string[];
    urls?: string[];
    x?: number;
    y?: number;
  }) => Promise<{ ok: boolean; error?: string }>;
};

export interface ForwardMessageTarget {
  sourceThreadId?: string;
  messageId?: string;
  messageIds?: string[];
  mode?: "separate" | "merged";
  artifactId?: string;
  text?: string;
  attachments?: ChatAttachment[];
  title?: string;
  localPath?: string;
}

export interface ForwardMessageModalProps {
  target: ForwardMessageTarget | null;
  currentThreadId?: string;
  onClose: () => void;
  onForwarded?: (targetThreadTitle: string) => void;
}

function threadKindLabel(kind: ThreadSummary["kind"]): string {
  if (kind === "group") return "群聊";
  if (kind === "friend_dm") return "好友";
  return "AI 成员";
}

function threadSortRank(kind: ThreadSummary["kind"]): number {
  if (kind === "friend_dm") return 0;
  if (kind === "group") return 1;
  return 2;
}

export function ForwardMessageModal({
  target,
  currentThreadId,
  onClose,
  onForwarded,
}: ForwardMessageModalProps) {
  const { snapshot, refreshSnapshot } = useAppState();
  const [query, setQuery] = useState("");
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  const [toast, setToast] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!target) return;
    setQuery("");
    setSelectedThreadId(null);
    setNote("");
    setSending(false);
    setToast(null);
    window.requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
    return () => {
      if (closeTimerRef.current) {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
    };
  }, [target]);

  useEffect(() => {
    if (!target) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [target, onClose]);

  const effectiveSourceThreadId = target?.sourceThreadId ?? currentThreadId;

  const filteredThreads = useMemo(() => {
    const q = query.trim().toLowerCase();
    const visible = snapshot.threads.filter((t) => !t.hidden);
    const matching = q
      ? visible.filter(
          (t) =>
            t.title.toLowerCase().includes(q) ||
            (t.subtitle ?? "").toLowerCase().includes(q) ||
            threadKindLabel(t.kind).includes(q),
        )
      : visible;

    return [...matching].sort((a, b) => {
      const aCur = a.id === effectiveSourceThreadId ? 1 : 0;
      const bCur = b.id === effectiveSourceThreadId ? 1 : 0;
      if (aCur !== bCur) return aCur - bCur;
      const ra = threadSortRank(a.kind);
      const rb = threadSortRank(b.kind);
      if (ra !== rb) return ra - rb;
      return (b.lastMessageAt ?? 0) - (a.lastMessageAt ?? 0);
    });
  }, [snapshot.threads, query, effectiveSourceThreadId]);

  const selectedThread = useMemo(
    () => filteredThreads.find((t) => t.id === selectedThreadId) ?? null,
    [filteredThreads, selectedThreadId],
  );

  const resolvedLocalPath = useMemo(() => {
    if (!target) return "";
    if (target.localPath?.trim()) return target.localPath.trim();
    const attPath = target.attachments?.find((a) => a.localPath?.trim())?.localPath?.trim();
    if (attPath) return attPath;
    if (target.artifactId) {
      const matched = snapshot.artifacts?.find((a) => a.id === target.artifactId);
      if (matched?.localFilePath?.trim()) return matched.localFilePath.trim();
    }
    return "";
  }, [target, snapshot.artifacts]);

  const hasFilePayload = Boolean(
    resolvedLocalPath ||
      target?.artifactId ||
      (target?.attachments && target.attachments.length > 0),
  );

  if (!target || typeof document === "undefined") return null;

  const batchCount = target.messageIds?.length ?? 0;
  const isBatchForward = batchCount > 0;
  const batchModeLabel = target.mode === "merged" ? "合并转发" : "逐条转发";

  const summaryLabel = (() => {
    if (target.title?.trim()) return target.title.trim();
    if (isBatchForward) {
      return `${batchModeLabel} · 共 ${batchCount} 条消息`;
    }
    if (target.attachments && target.attachments.length > 0) {
      return target.attachments.length === 1
        ? target.attachments[0]!.name
        : `${target.attachments[0]!.name} 等 ${target.attachments.length} 个附件`;
    }
    if (target.text?.trim()) return target.text.trim().replace(/\s+/g, " ");
    if (target.artifactId) return "AI 产物文件";
    return "转发消息";
  })();

  const getExternalBridge = (): ExternalBridge | undefined =>
    typeof window !== "undefined" ? (window.threePace as ExternalBridge | undefined) : undefined;

  const canNativeShare = Boolean(
    getExternalBridge()?.showNativeShareMenu &&
      (resolvedLocalPath || target.text?.trim() || summaryLabel),
  );

  const handleNativeShare = async (e: MouseEvent<HTMLButtonElement>) => {
    const shareFn = getExternalBridge()?.showNativeShareMenu;
    if (!shareFn) {
      setToast({ kind: "error", text: "当前运行环境不支持 macOS 系统分享" });
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.round(rect.left + rect.width / 2);
    const y = Math.round(rect.bottom + 4);
    const shareText = target.text?.trim() || (!resolvedLocalPath ? summaryLabel : "");
    try {
      const res = await shareFn({
        ...(resolvedLocalPath ? { filePath: resolvedLocalPath } : {}),
        ...(shareText ? { texts: [shareText] } : {}),
        x,
        y,
      });
      if (res && !res.ok && res.error) {
        setToast({ kind: "error", text: res.error });
      }
    } catch {
      setToast({ kind: "error", text: "打开系统分享失败" });
    }
  };

  const handleCopyFileToClipboard = async (customFallbackPrefix?: string) => {
    if (!resolvedLocalPath) {
      setToast({ kind: "error", text: "未找到本地文件路径" });
      return;
    }
    const bridge = getExternalBridge();
    try {
      if (bridge?.copyFileToClipboard) {
        const ok = await bridge.copyFileToClipboard(resolvedLocalPath);
        if (ok) {
          setToast({
            kind: "ok",
            text: customFallbackPrefix
              ? `${customFallbackPrefix}，已复制文件，切到应用按 ⌘V 即可发送`
              : "已复制文件，切到 Telegram / WhatsApp / 微信 按 ⌘V 即可发送",
          });
          return;
        }
      }
      await navigator.clipboard.writeText(resolvedLocalPath);
      setToast({ kind: "ok", text: "已复制文件路径到剪贴板" });
    } catch {
      setToast({ kind: "error", text: "复制文件失败，请检查文件是否存在" });
    }
  };

  const handleOpenWithExternalApp = async (appName: string, displayLabel: string) => {
    if (!resolvedLocalPath) {
      setToast({ kind: "error", text: "未找到本地文件路径" });
      return;
    }
    const bridge = getExternalBridge();
    try {
      if (bridge?.openWithApp) {
        const ok = await bridge.openWithApp(resolvedLocalPath, appName);
        if (ok) {
          setToast({ kind: "ok", text: `已在 ${displayLabel} 中打开文件` });
          return;
        }
      }
    } catch {
      // Fall through to clipboard copy fallback
    }
    await handleCopyFileToClipboard(`未检测到 ${displayLabel}`);
  };

  const handleOpenDefaultExternalApp = async () => {
    if (!resolvedLocalPath) {
      setToast({ kind: "error", text: "未找到本地文件路径" });
      return;
    }
    const bridge = getExternalBridge();
    try {
      if (bridge?.openExternalPath) {
        const ok = await bridge.openExternalPath(resolvedLocalPath);
        if (ok) {
          setToast({ kind: "ok", text: "已使用默认应用打开" });
          return;
        }
      }
    } catch {
      // Fall through to clipboard copy fallback
    }
    await handleCopyFileToClipboard("无法调用默认应用");
  };

  const handleRevealInFinder = async () => {
    if (!resolvedLocalPath) return;
    const bridge = getExternalBridge();
    try {
      if (bridge?.revealInFinder) {
        const ok = await bridge.revealInFinder(resolvedLocalPath);
        if (ok) {
          setToast({ kind: "ok", text: "已在访达中定位该文件" });
          return;
        }
      }
      setToast({ kind: "error", text: "文件在磁盘上不存在或已被移动" });
    } catch {
      setToast({ kind: "error", text: "无法在访达中显示" });
    }
  };

  const handleConfirmForward = async (explicitThread?: ThreadSummary) => {
    const dest = explicitThread ?? selectedThread;
    if (!dest || sending) return;
    setSending(true);
    setToast(null);
    try {
      const trimmedNote = note.trim();
      const textPayload =
        isBatchForward || target.messageId || target.artifactId
          ? trimmedNote || undefined
          : trimmedNote
            ? target.text?.trim()
              ? `${trimmedNote}\n\n${target.text.trim()}`
              : trimmedNote
            : target.text?.trim() || undefined;

      const res = await desktopApi.forwardMessage({
        targetThreadId: dest.id,
        messageId: isBatchForward ? undefined : target.messageId,
        messageIds: isBatchForward ? target.messageIds : undefined,
        mode: isBatchForward ? target.mode : undefined,
        sourceThreadId: effectiveSourceThreadId,
        artifactId: target.artifactId,
        text: textPayload,
        attachments: target.attachments,
      });

      if (!res.ok) {
        setToast({ kind: "error", text: res.error || "转发失败，请稍后重试" });
        setSending(false);
        return;
      }

      void refreshSnapshot();
      setToast({ kind: "ok", text: `已转发至「${dest.title}」` });
      onForwarded?.(dest.title);
      closeTimerRef.current = window.setTimeout(() => {
        onClose();
      }, 680);
    } catch {
      setToast({ kind: "error", text: "网络异常，转发失败" });
      setSending(false);
    }
  };

  return createPortal(
    <div
      className="tp-modal-backdrop fixed inset-0 z-[90] flex items-center justify-center p-4"
      style={{ background: "rgba(0, 0, 0, 0.36)", backdropFilter: "blur(3px)" }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !sending) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="转发消息或文件"
        className="flex w-full max-w-[440px] flex-col overflow-hidden rounded-[16px]"
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-strong)",
          boxShadow: "var(--shadow-popover)",
          color: "var(--ink-primary)",
        }}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between gap-3 px-4 py-3"
          style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
        >
          <div className="flex min-w-0 items-center gap-2">
            <Forward size={14} strokeWidth={1.8} className="shrink-0 text-[var(--ink-secondary)]" />
            <span className="truncate text-[13.5px] font-medium text-[var(--ink-primary)]">
              {isBatchForward ? `${batchModeLabel}给好友或群聊` : "转发给好友或群聊"}
            </span>
          </div>
          <button
            type="button"
            aria-label="关闭转发窗口"
            onClick={onClose}
            className="tp-icon-btn"
            style={{ width: 26, height: 26 }}
          >
            <X size={14} />
          </button>
        </div>

        {/* Forwarded Content Preview Strip */}
        <div
          className="flex items-center gap-2 px-4 py-2.5 text-[12px]"
          style={{
            background: "var(--bg-subtle)",
            borderBottom: "0.5px solid var(--edge-hairline)",
          }}
        >
          {target.artifactId || (target.attachments && target.attachments.length > 0) ? (
            <FileText size={13.5} className="shrink-0 text-[var(--ink-tertiary)]" />
          ) : null}
          <span className="min-w-0 flex-1 truncate text-[var(--ink-secondary)]">{summaryLabel}</span>
        </div>

        {/* Search Input */}
        <div className="px-4 pt-3 pb-2">
          <div
            className="flex h-[34px] items-center gap-2 rounded-[10px] px-2.5"
            style={{
              background: "var(--bg-canvas)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <Search size={13} className="shrink-0 text-[var(--ink-muted)]" />
            <input
              ref={searchInputRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索好友、群聊或 AI 成员…"
              className="min-w-0 flex-1 border-0 bg-transparent text-[12.5px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
            />
            {query ? (
              <button
                type="button"
                aria-label="清除搜索"
                onClick={() => setQuery("")}
                className="border-0 bg-transparent p-0.5 text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
              >
                <X size={12} />
              </button>
            ) : null}
          </div>
        </div>

        {/* Thread List */}
        <div className="flex max-h-[268px] min-h-[160px] flex-col overflow-y-auto px-2 py-1">
          {filteredThreads.length === 0 ? (
            <div className="flex flex-1 items-center justify-center py-10 text-[12px] text-[var(--ink-muted)]">
              没有匹配的会话
            </div>
          ) : (
            filteredThreads.map((t) => {
              const isSelected = selectedThreadId === t.id;
              const isCurrent = t.id === effectiveSourceThreadId;
              return (
                <button
                  key={t.id}
                  type="button"
                  disabled={sending}
                  onClick={() => setSelectedThreadId(t.id)}
                  onDoubleClick={() => void handleConfirmForward(t)}
                  className={cn(
                    "flex w-full items-center justify-between gap-2.5 rounded-[10px] border-0 px-2.5 py-2 text-left transition-colors cursor-pointer",
                    isSelected
                      ? "bg-[var(--bg-active)]"
                      : "bg-transparent hover:bg-[var(--bg-hover)]",
                  )}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    <ThreadFace thread={t} snapshot={snapshot} size={26} />
                    <div className="flex min-w-0 flex-1 flex-col">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-[13px] font-medium text-[var(--ink-primary)]">
                          {t.title}
                        </span>
                        {isCurrent ? (
                          <span className="shrink-0 text-[10.5px] text-[var(--ink-muted)]">
                            当前会话
                          </span>
                        ) : null}
                      </div>
                      <span className="truncate text-[11px] text-[var(--ink-tertiary)]">
                        {threadKindLabel(t.kind)}
                        {t.subtitle ? ` · ${t.subtitle}` : ""}
                      </span>
                    </div>
                  </div>
                  <span
                    className="flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full transition-colors"
                    style={
                      isSelected
                        ? {
                            background: "var(--ink-primary)",
                            color: "var(--bg-canvas)",
                          }
                        : {
                            border: "0.5px solid var(--edge-strong)",
                            background: "transparent",
                          }
                    }
                  >
                    {isSelected ? <Check size={11} strokeWidth={2.4} /> : null}
                  </span>
                </button>
              );
            })
          )}
        </div>

        {/* External App Forwarding Section (macOS Native ShareMenu + External Apps) */}
        {(hasFilePayload && resolvedLocalPath) || canNativeShare ? (
          <div
            className="flex flex-col gap-2 px-4 py-2.5"
            style={{
              background: "var(--bg-subtle)",
              borderTop: "0.5px solid var(--edge-hairline)",
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-[var(--ink-secondary)]">
                转发到外部应用
              </span>
              <span className="truncate text-[10.5px] text-[var(--ink-muted)]">
                {canNativeShare ? "支持 macOS 隔空投送、信息与快捷分享" : "支持一键复制文件 ⌘V 粘贴发送"}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {canNativeShare ? (
                <button
                  type="button"
                  onClick={(e) => void handleNativeShare(e)}
                  title="打开 macOS 系统分享菜单（隔空投送 / 信息 / 备忘录等）"
                  className="tp-press inline-flex h-[26px] items-center gap-1.5 rounded-full px-2.5 text-[11.5px] font-medium transition-colors cursor-pointer"
                  style={{
                    background: "var(--ink-primary)",
                    color: "var(--bg-canvas)",
                    border: "0.5px solid var(--ink-primary)",
                  }}
                >
                  <Share size={11.5} />
                  <span>系统分享</span>
                </button>
              ) : null}

              {hasFilePayload && resolvedLocalPath ? (
                <>
                  <button
                    type="button"
                    onClick={() => void handleCopyFileToClipboard()}
                    className="tp-press inline-flex h-[26px] items-center gap-1.5 rounded-full px-2.5 text-[11.5px] font-medium text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
                    style={{
                      background: "var(--bg-elevated)",
                      border: "0.5px solid var(--edge-strong)",
                    }}
                  >
                    <Copy size={11.5} />
                    <span>复制文件到剪贴板</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleOpenWithExternalApp("Telegram", "Telegram")}
                    className="tp-press inline-flex h-[26px] items-center gap-1.5 rounded-full px-2.5 text-[11.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                    style={{
                      background: "var(--bg-elevated)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <BrandLogo slug="telegram" iconSize={12} bare />
                    <span>Telegram</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleOpenWithExternalApp("WhatsApp", "WhatsApp")}
                    className="tp-press inline-flex h-[26px] items-center gap-1.5 rounded-full px-2.5 text-[11.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                    style={{
                      background: "var(--bg-elevated)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <BrandLogo slug="whatsapp" iconSize={12} bare />
                    <span>WhatsApp</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleOpenWithExternalApp("WeChat", "微信")}
                    className="tp-press inline-flex h-[26px] items-center gap-1.5 rounded-full px-2.5 text-[11.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                    style={{
                      background: "var(--bg-elevated)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <BrandLogo slug="wechat" iconSize={12} bare />
                    <span>微信</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleOpenDefaultExternalApp()}
                    className="tp-press inline-flex h-[26px] items-center gap-1.5 rounded-full px-2.5 text-[11.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                    style={{
                      background: "var(--bg-elevated)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <ExternalLink size={11.5} />
                    <span>默认应用打开</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleRevealInFinder()}
                    className="tp-press inline-flex h-[26px] items-center gap-1.5 rounded-full px-2.5 text-[11.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                    style={{
                      background: "var(--bg-elevated)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <FolderOpen size={11.5} />
                    <span>在访达中显示</span>
                  </button>
                </>
              ) : null}
            </div>
          </div>
        ) : null}

        {/* Optional Note + Footer */}
        <div
          className="flex flex-col gap-2.5 px-4 py-3"
          style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
        >
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing && selectedThread) {
                e.preventDefault();
                void handleConfirmForward();
              }
            }}
            placeholder="添加一句附言（可选）…"
            className="h-[32px] w-full rounded-[9px] px-2.5 text-[12.5px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
            style={{
              background: "var(--bg-canvas)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          />

          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0 flex-1 text-[11.5px]">
              {toast ? (
                <span
                  style={{
                    color:
                      toast.kind === "error" ? "var(--status-danger)" : "var(--status-online)",
                  }}
                >
                  {toast.text}
                </span>
              ) : selectedThread ? (
                <span className="truncate text-[var(--ink-tertiary)]">
                  发送至「{selectedThread.title}」
                </span>
              ) : (
                <span className="text-[var(--ink-muted)]">请选择目标会话</span>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                disabled={sending}
                onClick={onClose}
                className="tp-press inline-flex h-[30px] items-center rounded-full border-0 bg-transparent px-3 text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer disabled:opacity-50"
              >
                取消
              </button>
              <button
                type="button"
                disabled={!selectedThread || sending}
                onClick={() => void handleConfirmForward()}
                className="tp-press inline-flex h-[30px] items-center gap-1.5 rounded-full border-0 px-3.5 text-[12px] font-medium cursor-pointer disabled:opacity-45"
                style={{
                  background: "var(--ink-primary)",
                  color: "var(--bg-canvas)",
                }}
              >
                {sending ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : (
                  <Forward size={12} />
                )}
                <span>{sending ? "发送中…" : "发送转发"}</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
