import type { ChatAttachment } from "@3pace/shared";
import { FileText, FolderOpen, ImagePlus, Loader2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { desktopApi } from "../../lib/api.ts";

export function resolveAttachmentUrl(url: string): string {
  if (!url) return "";
  if (
    url.startsWith("data:") ||
    url.startsWith("blob:") ||
    url.startsWith("http://") ||
    url.startsWith("https://")
  ) {
    return url;
  }
  if (typeof window !== "undefined" && window.location.protocol === "file:" && url.startsWith("/")) {
    return `http://127.0.0.1:19300${url}`;
  }
  return url;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function inferMimeType(fileName: string, fallbackType: string): string {
  if (fallbackType) return fallbackType;
  const lower = fileName.toLowerCase();
  if (/\.(png)$/.test(lower)) return "image/png";
  if (/\.(jpe?g)$/.test(lower)) return "image/jpeg";
  if (/\.(gif)$/.test(lower)) return "image/gif";
  if (/\.(webp)$/.test(lower)) return "image/webp";
  if (/\.(svg)$/.test(lower)) return "image/svg+xml";
  if (/\.(pdf)$/.test(lower)) return "application/pdf";
  if (/\.(md|markdown)$/.test(lower)) return "text/markdown";
  if (/\.(json)$/.test(lower)) return "application/json";
  if (/\.(ts|tsx|js|jsx|py|rs|go|css|html|txt|csv|yml|yaml)$/.test(lower)) return "text/plain";
  return "application/octet-stream";
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(new Error("读取文件失败"));
    reader.readAsDataURL(file);
  });
}

export async function uploadFilesToAttachments(files: FileList | File[]): Promise<ChatAttachment[]> {
  const list = Array.from(files);
  const uploaded: ChatAttachment[] = [];

  for (const file of list) {
    const safeName =
      file.name?.trim() ||
      (file.type.startsWith("image/") ? `screenshot-${Date.now()}.png` : `file-${Date.now()}`);
    const mimeType = inferMimeType(safeName, file.type);
    const electronPath =
      typeof window !== "undefined" ? window.threePace?.getPathForFile?.(file) : undefined;

    let item: ChatAttachment | null = null;

    if (electronPath) {
      item = await desktopApi.uploadAttachment({
        name: safeName,
        mimeType,
        sizeBytes: file.size,
        sourcePath: electronPath,
      });
    }

    if (!item) {
      try {
        const dataUrl = await readFileAsDataUrl(file);
        const base64 = dataUrl.includes(",") ? dataUrl.slice(dataUrl.indexOf(",") + 1) : dataUrl;
        item = await desktopApi.uploadAttachment({
          name: safeName,
          mimeType,
          sizeBytes: file.size,
          dataBase64: base64,
        });
        if (!item && dataUrl) {
          item = {
            id: `local-att-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            name: safeName,
            mimeType,
            sizeBytes: file.size,
            kind: mimeType.startsWith("image/") ? "image" : "file",
            url: dataUrl,
            localPath: electronPath,
          };
        }
      } catch {
        // Ignore unreadable file
      }
    }

    if (item) {
      uploaded.push(item);
    }
  }

  return uploaded;
}

export function AttachmentLightbox({
  attachment,
  onClose,
}: {
  attachment: ChatAttachment | null;
  onClose: () => void;
}) {
  useEffect(() => {
    if (!attachment) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [attachment, onClose]);

  if (!attachment || typeof document === "undefined") return null;

  const canReveal = Boolean(attachment.localPath && window.threePace?.revealInFinder);

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={attachment.name}
      onClick={onClose}
      className="fixed inset-0 flex flex-col items-center justify-center p-6"
      style={{
        zIndex: 9850,
        background: "rgba(12, 14, 16, 0.84)",
        backdropFilter: "blur(8px)",
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="mb-3 flex w-full max-w-[88vw] items-center justify-between gap-3 text-[#f5f5f5]"
      >
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[13.5px] font-medium">{attachment.name}</span>
          {attachment.sizeBytes > 0 ? (
            <span className="tp-tabular shrink-0 text-[12px] text-white/60">
              {formatFileSize(attachment.sizeBytes)}
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {canReveal ? (
            <button
              type="button"
              onClick={() => {
                if (attachment.localPath) {
                  void window.threePace?.revealInFinder(attachment.localPath);
                }
              }}
              className="tp-press inline-flex h-8 items-center gap-1.5 rounded-full border-0 bg-white/12 px-3 text-[12px] text-white hover:bg-white/20 cursor-pointer"
            >
              <FolderOpen size={13} />
              在访达中显示
            </button>
          ) : null}
          <button
            type="button"
            aria-label="关闭大图预览"
            onClick={onClose}
            className="tp-press flex h-8 w-8 items-center justify-center rounded-full border-0 bg-white/12 text-white hover:bg-white/22 cursor-pointer"
          >
            <X size={15} />
          </button>
        </div>
      </div>

      <img
        src={resolveAttachmentUrl(attachment.url)}
        alt={attachment.name}
        onClick={(e) => e.stopPropagation()}
        className="max-h-[82vh] max-w-[90vw] rounded-[12px] object-contain shadow-2xl"
      />
    </div>,
    document.body,
  );
}

export function ComposerDropOverlay({ visible }: { visible: boolean }) {
  if (!visible) return null;
  return (
    <div
      className="pointer-events-none absolute inset-3 z-50 flex items-center justify-center rounded-[22px]"
      style={{
        background: "color-mix(in srgb, var(--bg-canvas) 76%, transparent)",
        backdropFilter: "blur(6px)",
        border: "1.5px dashed var(--edge-strong)",
      }}
    >
      <div
        className="flex flex-col items-center gap-2 rounded-[18px] px-6 py-4 text-center"
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-strong)",
          boxShadow: "var(--shadow-popover)",
        }}
      >
        <div
          className="flex h-10 w-10 items-center justify-center rounded-full"
          style={{ background: "var(--bg-subtle)", color: "var(--ink-primary)" }}
        >
          <ImagePlus size={19} strokeWidth={1.8} />
        </div>
        <div className="text-[14px] font-semibold text-[var(--ink-primary)]">
          松手发送图片或文件
        </div>
        <div className="text-[12px] text-[var(--ink-tertiary)]">
          支持截图、照片、代码文件与文档附件
        </div>
      </div>
    </div>
  );
}

export interface ComposerAttachmentBarProps {
  attachments: ChatAttachment[];
  uploadingCount: number;
  onRemove: (attachmentId: string) => void;
}

export function ComposerAttachmentBar({
  attachments,
  uploadingCount,
  onRemove,
}: ComposerAttachmentBarProps) {
  const [lightboxItem, setLightboxItem] = useState<ChatAttachment | null>(null);

  if (attachments.length === 0 && uploadingCount <= 0) return null;

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 px-1 pt-0.5">
        {attachments.map((att) =>
          att.kind === "image" ? (
            <div key={att.id} className="group/att relative inline-flex shrink-0">
              <button
                type="button"
                title={`${att.name} · 点击放大预览`}
                onClick={() => setLightboxItem(att)}
                className="tp-press block h-14 w-14 overflow-hidden rounded-[10px] border-0 bg-[var(--bg-subtle)] p-0 cursor-zoom-in"
                style={{ boxShadow: "inset 0 0 0 0.5px var(--edge-strong)" }}
              >
                <img
                  src={resolveAttachmentUrl(att.url)}
                  alt={att.name}
                  className="h-full w-full object-cover"
                />
              </button>
              <button
                type="button"
                aria-label={`移除 ${att.name}`}
                onClick={() => onRemove(att.id)}
                className="tp-press absolute -top-1.5 -right-1.5 flex h-4.5 w-4.5 items-center justify-center rounded-full border-0 opacity-90 hover:opacity-100 cursor-pointer"
                style={{
                  background: "var(--ink-primary)",
                  color: "var(--bg-canvas)",
                  boxShadow: "var(--shadow-xs)",
                }}
              >
                <X size={10.5} strokeWidth={2.4} />
              </button>
            </div>
          ) : (
            <div
              key={att.id}
              className="inline-flex max-w-[240px] items-center gap-2 rounded-[10px] py-1.5 pr-1.5 pl-2.5"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              <FileText size={14} className="shrink-0 text-[var(--ink-secondary)]" />
              <div className="flex min-w-0 flex-col">
                <span className="truncate text-[12px] font-medium text-[var(--ink-primary)]">
                  {att.name}
                </span>
                <span className="tp-tabular text-[10.5px] text-[var(--ink-tertiary)]">
                  {formatFileSize(att.sizeBytes)}
                </span>
              </div>
              <button
                type="button"
                aria-label={`移除 ${att.name}`}
                onClick={() => onRemove(att.id)}
                className="tp-icon-btn ml-0.5"
                style={{ width: 20, height: 20 }}
              >
                <X size={11.5} />
              </button>
            </div>
          ),
        )}

        {uploadingCount > 0 ? (
          <div
            className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[12px]"
            style={{
              background: "var(--bg-subtle)",
              color: "var(--ink-tertiary)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <Loader2 size={12.5} className="animate-spin" />
            <span>正在读取 {uploadingCount} 个附件…</span>
          </div>
        ) : null}
      </div>

      <AttachmentLightbox attachment={lightboxItem} onClose={() => setLightboxItem(null)} />
    </>
  );
}
