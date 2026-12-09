import { useCallback, useEffect, useState } from "react";
import type { TrashMetadata } from "@3pace/shared";
import { Modal } from "@3pace/ui";
import { docVaultApi } from "../../../lib/docVaultApi";

export function daysUntilPurge(purgeAt: number, now = Date.now()): number {
  return Math.max(0, Math.ceil((purgeAt - now) / (24 * 60 * 60 * 1000)));
}

/** 30-day doc trash: restore a whole group, or purge it permanently (two-step confirm). */
export function TrashPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [items, setItems] = useState<TrashMetadata[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await docVaultApi.listTrash();
    if (res.ok) {
      setItems(res.items);
      setError(null);
    } else {
      setError(res.error);
    }
  }, []);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  const act = async (id: string, kind: "restore" | "purge") => {
    setBusyId(id);
    const res = kind === "restore" ? await docVaultApi.restoreTrash(id) : await docVaultApi.purgeTrash(id);
    setBusyId(null);
    setConfirmId(null);
    if (!res.ok) setError(res.error);
    void load();
  };

  return (
    <Modal open={open} onClose={onClose} title="回收站" subtitle="删除的文档保留 30 天，到期自动清除">
      {error ? (
        <p style={{ fontSize: 12, color: "var(--status-danger)" }}>{error}</p>
      ) : items === null ? (
        <p style={{ fontSize: 12, color: "var(--ink-muted)" }}>加载中…</p>
      ) : items.length === 0 ? (
        <p className="py-6 text-center" style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
          回收站是空的
        </p>
      ) : (
        <ul className="m-0 flex max-h-[56vh] list-none flex-col overflow-y-auto p-0">
          {items.map((it) => (
            <li
              key={it.rootDocId}
              className="flex items-center gap-2 py-2"
              style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
            >
              <div className="min-w-0 flex-1">
                <div className="truncate" style={{ fontSize: 13, color: "var(--ink-primary)" }}>
                  {it.title}
                  {it.childCount > 0 ? <span style={{ color: "var(--ink-muted)" }}> · 含 {it.childCount} 项</span> : null}
                </div>
                <div className="tp-tabular" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                  {daysUntilPurge(it.purgeAt)} 天后清除
                </div>
              </div>
              <button
                type="button"
                disabled={busyId !== null}
                className="tp-press cursor-pointer rounded-full border-0 px-2.5 py-1"
                style={{ fontSize: 12, background: "var(--bg-elevated)", color: "var(--ink-secondary)", boxShadow: "inset 0 0 0 0.5px var(--edge-strong)" }}
                onClick={() => void act(it.rootDocId, "restore")}
              >
                恢复
              </button>
              <button
                type="button"
                disabled={busyId !== null}
                className="tp-press cursor-pointer rounded-full border-0 bg-transparent px-2.5 py-1"
                style={{ fontSize: 12, color: "var(--status-danger)" }}
                onClick={() => (confirmId === it.rootDocId ? void act(it.rootDocId, "purge") : setConfirmId(it.rootDocId))}
              >
                {confirmId === it.rootDocId ? "确认彻底删除" : "彻底删除"}
              </button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
