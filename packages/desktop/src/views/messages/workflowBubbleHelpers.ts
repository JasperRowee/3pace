import type { ChatAttachment } from "@3pace/shared";
import { Check, Copy, Download, Eye, FileText } from "lucide-react";
import { createElement, useState } from "react";
import { copyItemsToSystemClipboard } from "../../lib/api.ts";
import { resolveAttachmentUrl } from "./ComposerAttachmentBar.tsx";

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|svg|avif|bmp|ico)$/i;

function isImageArtifactAttachment(att: ChatAttachment): boolean {
  if (att.kind === "image") return true;
  const mime = (att.mimeType ?? "").toLowerCase();
  if (mime.startsWith("image/")) return true;
  return IMAGE_EXT_RE.test(att.name ?? "");
}

function stripFileExt(name: string): string {
  return (name ?? "").trim().replace(/\.[^.]+$/, "").toLowerCase();
}

/**
 * Filter bot attachments for the unified bottom delivery bar:
 * - Drops companion preview images (PNG/JPG/WebP) when a same-stem document/PDF exists in the same message.
 * - Keeps Office/PDF/ZIP/files and standalone image deliveries.
 */
export function filterDeliverableBotAttachments(attachments: ChatAttachment[]): ChatAttachment[] {
  if (!attachments || attachments.length === 0) return [];
  const docStems = new Set<string>();
  for (const att of attachments) {
    if (!isImageArtifactAttachment(att)) {
      const stem = stripFileExt(att.name ?? "");
      if (stem) docStems.add(stem);
    }
  }
  return attachments.filter((att) => {
    if (isImageArtifactAttachment(att)) {
      const stem = stripFileExt(att.name ?? "");
      if (stem && docStems.has(stem)) return false;
    }
    return true;
  });
}

function formatAttachmentBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function getArtifactKindMeta(att: ChatAttachment): {
  label: string;
  badgeClass: string;
} {
  const lower = (att.name ?? "").toLowerCase();
  const mime = (att.mimeType ?? "").toLowerCase();
  if (lower.endsWith(".pdf") || mime === "application/pdf") {
    return { label: "PDF", badgeClass: "bg-rose-50 text-rose-600" };
  }
  if (
    lower.endsWith(".xlsx") ||
    lower.endsWith(".xls") ||
    mime.includes("spreadsheet") ||
    mime.includes("excel")
  ) {
    return { label: "XLSX", badgeClass: "bg-emerald-50 text-emerald-600" };
  }
  if (
    lower.endsWith(".pptx") ||
    lower.endsWith(".ppt") ||
    mime.includes("presentation") ||
    mime.includes("powerpoint")
  ) {
    return { label: "PPTX", badgeClass: "bg-amber-50 text-amber-600" };
  }
  return { label: "DOCX", badgeClass: "bg-sky-50 text-sky-600" };
}

export function OfficeArtifactDeliveryCard({
  attachments,
  onOpenAttachment,
}: {
  attachments: ChatAttachment[];
  onOpenAttachment?: (att: ChatAttachment) => void;
}) {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  if (attachments.length === 0) return null;

  const handleCopyFile = async (att: ChatAttachment, resolvedUrl: string) => {
    try {
      let ok = false;
      const clipRes = await copyItemsToSystemClipboard({
        attachmentIds: [att.id],
        fileUrls: att.url ? [att.url] : undefined,
      });
      if (clipRes.ok) {
        ok = true;
      } else if (window.threePace?.copyAttachmentToClipboard) {
        ok = await window.threePace.copyAttachmentToClipboard({
          localPath: att.localPath,
          url: resolvedUrl,
          name: att.name,
        });
      } else if (att.localPath && window.threePace?.copyFileToClipboard) {
        ok = await window.threePace.copyFileToClipboard(att.localPath);
      } else if (resolvedUrl || att.name) {
        await navigator.clipboard.writeText(att.localPath || resolvedUrl || att.name);
        ok = true;
      }
      if (ok) {
        setCopiedId(att.id);
        window.setTimeout(() => {
          setCopiedId((cur) => (cur === att.id ? null : cur));
        }, 1600);
      }
    } catch {
      // ignore clipboard errors
    }
  };

  return createElement(
    "div",
    { className: "flex flex-col gap-1.5" },
    attachments.map((att) => {
      const meta = getArtifactKindMeta(att);
      const sizeLabel = formatAttachmentBytes(att.sizeBytes);
      const resolvedUrl = att.url ? resolveAttachmentUrl(att.url) : "";
      const isCopied = copiedId === att.id;

      return createElement(
        "div",
        {
          key: att.id,
          className: "overflow-hidden rounded-[10px] bg-[var(--bg-elevated)]",
          style: { border: "0.5px solid var(--edge-hairline)" },
        },
        createElement(
          "div",
          { className: "flex items-center justify-between gap-2.5 px-3 py-2" },
          createElement(
            "div",
            { className: "flex min-w-0 items-center gap-2.5" },
            createElement(
              "span",
              {
                className: `flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] ${meta.badgeClass}`,
              },
              createElement(FileText, { size: 16, strokeWidth: 1.8 }),
            ),
            createElement(
              "div",
              { className: "min-w-0" },
              createElement(
                "div",
                { className: "flex items-center gap-1.5" },
                createElement(
                  "span",
                  { className: "truncate text-[12px] font-semibold text-[var(--ink-primary)]" },
                  att.name,
                ),
                createElement(
                  "span",
                  {
                    className:
                      "shrink-0 rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[9.5px] font-medium text-[var(--ink-secondary)]",
                  },
                  meta.label,
                ),
              ),
              sizeLabel
                ? createElement(
                    "div",
                    { className: "mt-0.5 text-[10.5px] text-[var(--ink-muted)]" },
                    sizeLabel,
                  )
                : null,
            ),
          ),
          createElement(
            "div",
            { className: "flex shrink-0 items-center gap-1" },
            createElement(
              "button",
              {
                type: "button",
                onClick: () => {
                  if (onOpenAttachment) {
                    onOpenAttachment(att);
                  } else if (resolvedUrl) {
                    window.open(resolvedUrl, "_blank", "noopener,noreferrer");
                  }
                },
                className:
                  "tp-press inline-flex h-[26px] cursor-pointer items-center gap-1 rounded-[7px] border-0 bg-[var(--ink-primary)] px-2.5 text-[11px] font-medium text-[var(--bg-canvas)] hover:opacity-90",
              },
              createElement(Eye, { size: 11 }),
              createElement("span", null, "预览"),
            ),
            createElement(
              "button",
              {
                type: "button",
                onClick: () => void handleCopyFile(att, resolvedUrl),
                title: "复制文件到剪贴板",
                className:
                  "tp-press inline-flex h-[26px] cursor-pointer items-center gap-1 rounded-[7px] bg-[var(--bg-elevated)] px-2 text-[11px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]",
                style: { border: "0.5px solid var(--edge-hairline)" },
              },
              isCopied
                ? createElement(Check, { size: 11, className: "text-emerald-600" })
                : createElement(Copy, { size: 11 }),
              createElement("span", null, isCopied ? "已复制" : "复制"),
            ),
            resolvedUrl
              ? createElement(
                  "a",
                  {
                    href: resolvedUrl,
                    download: att.name,
                    title: "下载到本地",
                    className:
                      "tp-press inline-flex h-[26px] w-[26px] cursor-pointer items-center justify-center rounded-[7px] bg-[var(--bg-elevated)] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]",
                    style: { border: "0.5px solid var(--edge-hairline)" },
                  },
                  createElement(Download, { size: 11.5 }),
                )
              : null,
          ),
        ),
      );
    }),
  );
}
