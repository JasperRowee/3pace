/** Track 9 upload progress: per-file status with retry, bottom-right, dismissible. */
import { AlertCircle, Check, Loader2, RotateCcw, X } from "lucide-react";
import type { UploadItem } from "./uploadQueue";
import { formatBytes } from "./vfs";

export function UploadPanel({ items, onRetry, onDismiss }: { items: readonly UploadItem[]; onRetry: (id: string) => void; onDismiss: () => void }) {
  if (items.length === 0) return null;
  const done = items.filter((i) => i.status === "done").length;
  return (
    <div
      data-upload-panel
      className="absolute bottom-5 right-5 z-40 flex w-[300px] flex-col overflow-hidden rounded-[14px]"
      style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-strong)", boxShadow: "var(--shadow-float)" }}
    >
      <div className="flex items-center gap-2 px-3" style={{ height: 34, borderBottom: "0.5px solid var(--edge-hairline)" }}>
        <span className="tp-tabular flex-1" style={{ fontSize: 12, fontWeight: 550, color: "var(--ink-primary)" }}>
          上传 {done}/{items.length}
        </span>
        <button type="button" aria-label="关闭上传面板" onClick={onDismiss} className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent" style={{ color: "var(--ink-tertiary)" }}>
          <X size={12} />
        </button>
      </div>
      <ul className="m-0 max-h-[220px] list-none overflow-y-auto p-0">
        {items.map((i) => (
          <li key={i.id} data-upload-item={i.status} className="flex items-center gap-2 px-3 py-1.5" style={{ fontSize: 12, borderBottom: "0.5px solid var(--edge-hairline)" }}>
            {i.status === "done" ? (
              <Check size={12} style={{ color: "var(--status-online)" }} />
            ) : i.status === "error" || i.status === "rejected" ? (
              <AlertCircle size={12} style={{ color: "var(--status-danger)" }} />
            ) : (
              <Loader2 size={12} className={i.status === "uploading" ? "animate-spin" : ""} style={{ color: "var(--ink-tertiary)" }} />
            )}
            <div className="min-w-0 flex-1">
              <div className="truncate" style={{ color: "var(--ink-primary)" }}>{i.name}</div>
              <div className="truncate" style={{ fontSize: 11, color: i.error ? "var(--status-danger)" : "var(--ink-muted)" }}>
                {i.error ?? formatBytes(i.size)}
              </div>
            </div>
            {i.status === "error" ? (
              <button type="button" aria-label={`重试 ${i.name}`} onClick={() => onRetry(i.id)} className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent" style={{ color: "var(--ink-secondary)" }}>
                <RotateCcw size={12} />
              </button>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
