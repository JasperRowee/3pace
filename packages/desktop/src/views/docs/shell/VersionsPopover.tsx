import { useCallback, useEffect, useState } from "react";
import { Pin, X } from "lucide-react";
import type { DocVersionSnapshot } from "@3pace/shared";
import { IconButton } from "@3pace/ui";
import { docVaultApi } from "../../../lib/docVaultApi";

const ACTOR_LABEL: Record<string, string> = { person: "我", bot: "AI", system: "系统", p2p: "协作者" };
const REASON_LABEL: Record<string, string> = {
  doc_created: "创建",
  migration_baseline: "迁移基线",
  doc_version_restored: "恢复版本",
  pre_restore_checkpoint: "恢复前快照",
  pre_ai_checkpoint: "AI 修改前",
  review_hunk_reject: "驳回 AI 片段",
  review_revert: "撤回 AI 修改",
  review_accept: "接受 AI 修改",
  doc_restored: "从回收站恢复",
};

function formatTime(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function versionReasonLabel(reason: string): string {
  if (REASON_LABEL[reason]) return REASON_LABEL[reason]!;
  if (reason.startsWith("tool:")) return "AI 编辑";
  return "编辑";
}

/** Right-anchored panel listing immutable versions; restore always creates a NEW head version. */
export function VersionsPopover({
  docId,
  headVersionId = null,
  readOnly,
  onClose,
  onRestored,
}: {
  docId: string;
  /** Live head from doc SSE events; a change reloads the list so it never shows a stale "当前". */
  headVersionId?: string | null;
  readOnly: boolean;
  onClose: () => void;
  onRestored?: () => void;
}) {
  const [versions, setVersions] = useState<DocVersionSnapshot[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await docVaultApi.listVersions(docId, { limit: 100 });
    if (res.ok) {
      setVersions(res.versions);
      setError(null);
    } else {
      setError(res.error);
    }
  }, [docId]);

  useEffect(() => {
    setVersions(null);
    void load();
  }, [load]);

  useEffect(() => {
    if (headVersionId) void load();
  }, [headVersionId, load]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <aside
      aria-label="版本历史"
      className="absolute right-3 top-[50px] flex max-h-[70vh] w-[320px] flex-col overflow-hidden rounded-[12px]"
      style={{
        zIndex: "var(--z-popover)" as unknown as number,
        background: "var(--bg-elevated)",
        border: "0.5px solid var(--edge-hairline)",
        boxShadow: "var(--shadow-popover)",
      }}
    >
      <div className="flex h-10 shrink-0 items-center justify-between pl-3.5 pr-1.5" style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}>
        <span style={{ fontSize: 13, fontWeight: 600, color: "var(--ink-primary)" }}>版本历史</span>
        <IconButton label="关闭" size="sm" onClick={onClose}>
          <X size={13} />
        </IconButton>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-1">
        {error ? (
          <p className="px-3 py-4" style={{ fontSize: 12, color: "var(--status-danger)" }}>
            {error}
          </p>
        ) : versions === null ? (
          <p className="px-3 py-4" style={{ fontSize: 12, color: "var(--ink-muted)" }}>
            加载中…
          </p>
        ) : versions.length === 0 ? (
          <p className="px-3 py-4" style={{ fontSize: 12, color: "var(--ink-muted)" }}>
            暂无历史版本
          </p>
        ) : (
          versions.map((v, idx) => {
            const isHead = headVersionId ? v.id === headVersionId : idx === 0;
            return (
            <div key={v.id} className="group flex items-center gap-2 rounded-[8px] px-2.5 py-2 hover:bg-[var(--bg-hover)]">
              <span className="tp-tabular w-8 shrink-0" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                #{v.seq}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 truncate" style={{ fontSize: 12.5, color: "var(--ink-primary)" }}>
                  <span className="truncate">{v.label || versionReasonLabel(v.reason)}</span>
                  {v.pinned ? <Pin size={11} strokeWidth={1.8} style={{ color: "var(--ink-tertiary)" }} /> : null}
                  {isHead ? (
                    <span className="shrink-0 rounded-full px-1.5" style={{ fontSize: 10, background: "var(--bg-subtle)", color: "var(--ink-secondary)" }}>
                      当前
                    </span>
                  ) : null}
                </div>
                <div className="tp-tabular" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                  {formatTime(v.createdAt)} · {ACTOR_LABEL[v.actor.kind] ?? v.actor.kind}
                </div>
              </div>
              {!isHead && !readOnly ? (
                <button
                  type="button"
                  disabled={busyId !== null}
                  className="tp-press shrink-0 cursor-pointer rounded-full border-0 px-2.5 py-1 opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100"
                  style={{ fontSize: 11.5, background: "var(--bg-elevated)", color: "var(--ink-secondary)", boxShadow: "inset 0 0 0 0.5px var(--edge-strong)" }}
                  onClick={async () => {
                    setBusyId(v.id);
                    const res = await docVaultApi.restoreVersion(docId, v.id);
                    setBusyId(null);
                    if (!res.ok) {
                      setError(res.error);
                      return;
                    }
                    onRestored?.();
                    void load();
                  }}
                >
                  {busyId === v.id ? "恢复中…" : "恢复"}
                </button>
              ) : null}
            </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
