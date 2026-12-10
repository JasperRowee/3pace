/** Track 9 batch permission dialog: grant one friend/project viewer or maintainer access across a selection. */
import type { CanonicalFileAccessLevel, DocItem, Friend, Project } from "@3pace/shared";
import { Modal } from "@3pace/ui";
import { useMemo, useState } from "react";
import { applyBatchShare, type ShareFn, type ShareTarget } from "./batchShare";

const ACCESS: Array<{ id: CanonicalFileAccessLevel; label: string }> = [
  { id: "viewer", label: "仅查看" },
  { id: "maintainer", label: "可编辑" },
];

export function BatchShareDialog({
  open,
  docs,
  friends,
  projects,
  share,
  onClose,
  onDone,
}: {
  open: boolean;
  docs: readonly DocItem[];
  friends: readonly Friend[];
  projects: readonly Project[];
  share: ShareFn;
  onClose: () => void;
  onDone: (summary: string) => void;
}) {
  const targets = useMemo<ShareTarget[]>(
    () => [
      ...projects.map((p) => ({ kind: "project" as const, id: p.id, name: p.name })),
      ...friends.filter((f) => !(f as Friend & { removedByPeer?: boolean }).removedByPeer).map((f) => ({ kind: "friend" as const, id: f.id, name: f.name })),
    ],
    [friends, projects],
  );
  const [targetKey, setTargetKey] = useState<string | null>(null);
  const [access, setAccess] = useState<CanonicalFileAccessLevel>("viewer");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<Array<{ title: string; error: string }>>([]);
  const target = targets.find((t) => `${t.kind}:${t.id}` === targetKey) ?? null;

  const apply = async () => {
    if (!target) return;
    setBusy(true);
    const res = await applyBatchShare(docs, target, access, share);
    setBusy(false);
    setFailed(res.failed);
    onDone(`已向「${target.name}」共享 ${res.ok.length} 个文件${res.failed.length ? `，${res.failed.length} 个需审批或无权限` : ""}`);
    if (res.failed.length === 0) onClose();
  };

  return (
    <Modal open={open} onClose={onClose} title="批量共享" subtitle={`为所选 ${docs.length} 个文件添加访问权限；无权限或需审批的文件会单独列出`}>
      <div className="flex flex-col gap-3">
        <ul className="m-0 max-h-[36vh] list-none overflow-y-auto p-0" role="listbox" aria-label="共享对象">
          {targets.length === 0 ? <li style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>暂无好友或项目</li> : null}
          {targets.map((t) => {
            const key = `${t.kind}:${t.id}`;
            const active = key === targetKey;
            return (
              <li
                key={key}
                role="option"
                aria-selected={active}
                data-share-target={key}
                onClick={() => setTargetKey(key)}
                className="flex cursor-pointer items-center gap-2 rounded-[10px] px-2.5"
                style={{ minHeight: 36, fontSize: 13, background: active ? "var(--bg-raised)" : undefined, color: "var(--ink-primary)" }}
              >
                <span className="min-w-0 flex-1 truncate">{t.name}</span>
                <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>{t.kind === "project" ? "项目" : "好友"}</span>
              </li>
            );
          })}
        </ul>
        <div className="flex items-center gap-2">
          {ACCESS.map((a) => (
            <button
              key={a.id}
              type="button"
              aria-pressed={access === a.id}
              onClick={() => setAccess(a.id)}
              className="tp-press inline-flex h-7 cursor-pointer items-center rounded-full px-3"
              style={{
                fontSize: 12,
                background: access === a.id ? "var(--bg-raised)" : "var(--bg-elevated)",
                color: "var(--ink-primary)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              {a.label}
            </button>
          ))}
          <button
            type="button"
            data-action="apply-batch-share"
            disabled={!target || busy}
            onClick={() => void apply()}
            className="tp-press ml-auto inline-flex h-8 cursor-pointer items-center rounded-full border-0 px-3.5 disabled:opacity-45"
            style={{ fontSize: 12.5, fontWeight: 550, background: "var(--accent)", color: "var(--accent-ink)" }}
          >
            {busy ? "正在共享…" : "共享"}
          </button>
        </div>
        {failed.length > 0 ? (
          <ul className="m-0 list-none p-0" style={{ fontSize: 12, color: "var(--status-warning)" }}>
            {failed.map((f) => (
              <li key={f.title}>{f.title}：{f.error}</li>
            ))}
          </ul>
        ) : null}
      </div>
    </Modal>
  );
}
