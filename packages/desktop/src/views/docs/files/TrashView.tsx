/**
 * Track 9 full-page trash: 30-day vault trash groups, restore, two-step purge. Updates live from the Track 0
 * `3pace:doc-event` window stream (doc_trashed / doc_restored) — no polling.
 */
import type { TrashMetadata } from "@3pace/shared";
import { RotateCcw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { DOC_EVENT_WINDOW_EVENT } from "../../../lib/docEventSeq";
import { docVaultApi } from "../../../lib/docVaultApi";
import { daysUntilPurge } from "../shell/TrashPanel";
import { formatListTime } from "./FileListView";

export type TrashApi = Pick<typeof docVaultApi, "listTrash" | "restoreTrash" | "purgeTrash">;

const LIVE_EVENTS = new Set(["doc_trashed", "doc_restored"]);

export function TrashView({ api = docVaultApi, onRestored }: { api?: TrashApi; onRestored?: (ids: string[]) => void }) {
  const [items, setItems] = useState<TrashMetadata[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await api.listTrash();
    if (res.ok) {
      const seen = new Set<string>();
      setItems(res.items.filter((i) => (seen.has(i.rootDocId) ? false : (seen.add(i.rootDocId), true))));
      setError(null);
    } else setError(res.error);
  }, [api]);

  useEffect(() => {
    void load();
    const onDocEvent = (e: Event) => {
      const type = (e as CustomEvent<{ type?: string }>).detail?.type;
      if (type && LIVE_EVENTS.has(type)) void load();
    };
    window.addEventListener(DOC_EVENT_WINDOW_EVENT, onDocEvent);
    return () => window.removeEventListener(DOC_EVENT_WINDOW_EVENT, onDocEvent);
  }, [load]);

  const act = async (id: string, kind: "restore" | "purge") => {
    setBusyId(id);
    const res = kind === "restore" ? await api.restoreTrash(id) : await api.purgeTrash(id);
    setBusyId(null);
    setConfirmId(null);
    if (!res.ok) setError(res.error);
    else if (kind === "restore" && "restoredIds" in res) onRestored?.(res.restoredIds);
    await load();
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-baseline gap-2 px-3 py-2" style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}>
        <span style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>删除的文件保留 30 天，到期自动清除</span>
        {items ? <span className="tp-tabular" style={{ fontSize: 12, color: "var(--ink-muted)" }}>{items.length} 组</span> : null}
      </div>
      {error ? (
        <p data-preview-error className="m-0 px-3 py-3" style={{ fontSize: 12.5, color: "var(--status-danger)" }}>{error}</p>
      ) : null}
      {items === null ? (
        error ? null : <p className="m-0 px-3 py-6" style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>加载中…</p>
      ) : items.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 py-16" style={{ color: "var(--ink-muted)" }}>
          <Trash2 size={22} strokeWidth={1.5} />
          <span style={{ fontSize: 12.5 }}>回收站是空的</span>
        </div>
      ) : (
        <ul className="m-0 min-h-0 flex-1 list-none overflow-y-auto p-0">
          {items.map((it) => (
            <li
              key={it.rootDocId}
              data-trash-row={it.rootDocId}
              className="flex items-center gap-3 px-3"
              style={{ minHeight: 44, borderBottom: "0.5px solid var(--edge-hairline)" }}
            >
              <div className="min-w-0 flex-1">
                <div className="truncate" style={{ fontSize: 13, color: "var(--ink-primary)" }}>
                  {it.title || "未命名"}
                  {it.childCount > 0 ? <span style={{ color: "var(--ink-muted)" }}> · 含 {it.childCount} 项</span> : null}
                </div>
              </div>
              <span className="tp-tabular shrink-0" style={{ fontSize: 12, color: "var(--ink-tertiary)", width: 96 }}>
                {formatListTime(it.deletedAt)}
              </span>
              <span className="tp-tabular shrink-0" style={{ fontSize: 12, color: "var(--ink-muted)", width: 84 }}>
                {daysUntilPurge(it.purgeAt)} 天后清除
              </span>
              <button
                type="button"
                data-action="restore"
                disabled={busyId !== null}
                onClick={() => void act(it.rootDocId, "restore")}
                className="tp-press inline-flex h-7 cursor-pointer items-center gap-1 rounded-full border-0 px-2.5"
                style={{ fontSize: 12, background: "var(--bg-elevated)", color: "var(--ink-secondary)", boxShadow: "inset 0 0 0 0.5px var(--edge-strong)" }}
              >
                <RotateCcw size={12} /> 恢复
              </button>
              <button
                type="button"
                data-action="purge"
                disabled={busyId !== null}
                onClick={() => (confirmId === it.rootDocId ? void act(it.rootDocId, "purge") : setConfirmId(it.rootDocId))}
                onBlur={() => setConfirmId((c) => (c === it.rootDocId ? null : c))}
                className="tp-press inline-flex h-7 cursor-pointer items-center rounded-full border-0 bg-transparent px-2.5"
                style={{ fontSize: 12, color: "var(--status-danger)" }}
              >
                {confirmId === it.rootDocId ? "确认彻底删除" : "彻底删除"}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
