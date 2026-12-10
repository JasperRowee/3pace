/**
 * Track 9 batch rename / move review on the Track 0 review state. Rows come from pending `file_ops` reviews in the
 * live snapshot (AI proposals via `propose_file_ops`) or, when there are none, from the deterministic tidy plan.
 * "应用所选" decides every hunk on the server: checked → accept (applied with a stale check), unchecked → reject.
 */
import type { ReviewDiffItem } from "@3pace/shared";
import { ArrowRight, Sparkles } from "lucide-react";
import { useMemo, useState } from "react";
import { docVaultApi } from "../../../lib/docVaultApi";
import { useAppState } from "../../../state/AppStateContext.tsx";
import { proposeFileOps } from "./fileCenterApi";
import { buildTidyRenamePlan, decideFileOpItems, pendingFileOpItems, type FileOpReviewItem } from "./renamePlan";
import { useFileAiDelivery } from "./useFileAiDelivery";
import type { FileRow } from "./vfs";

const ghost = { fontSize: 12, color: "var(--ink-primary)", background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" } as const;

export function RenameReviewPanel({
  rows,
  onDone,
}: {
  rows: readonly FileRow[];
  onDone: (res: { applied: string[]; failed: string[]; skipped: string[] }) => void;
}) {
  const app = useAppState();
  const deliverToAi = useFileAiDelivery();
  const [datePrefix, setDatePrefix] = useState(false);
  const [unchecked, setUnchecked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reviews = (app.snapshot as { reviewDiffs?: ReviewDiffItem[] }).reviewDiffs;
  const aiItems = useMemo(() => pendingFileOpItems(reviews, rows), [reviews, rows]);
  const tidyPlan = useMemo(() => buildTidyRenamePlan(rows, { datePrefix }), [rows, datePrefix]);
  const fromAi = aiItems.length > 0;
  const items: Array<{ docId: string; before: string; after: string }> = fromAi ? aiItems : tidyPlan;
  const acceptedCount = items.filter((i) => !unchecked.has(i.docId)).length;

  const apply = async () => {
    setBusy(true);
    setError(null);
    const accepted = new Set(items.map((i) => i.docId).filter((id) => !unchecked.has(id)));
    let reviewItems: FileOpReviewItem[] = aiItems;
    let skippedUpfront: string[] = [];
    if (!fromAi) {
      // Tidy plan: only the checked items become a review; unchecked ones are never proposed.
      skippedUpfront = tidyPlan.filter((p) => !accepted.has(p.docId)).map((p) => p.docId);
      const ops = tidyPlan.filter((p) => accepted.has(p.docId)).map((p) => ({ docId: p.docId, newTitle: p.after }));
      const proposed = ops.length ? await proposeFileOps(ops, { summary: "整理命名" }) : null;
      if (proposed && !proposed.ok) {
        setBusy(false);
        setError(proposed.error);
        return;
      }
      reviewItems = proposed?.ok && proposed.review ? pendingFileOpItems([proposed.review], rows) : [];
    }
    const res = await decideFileOpItems(reviewItems, accepted, (r, h, d) => docVaultApi.decideHunk(r, h, d));
    setBusy(false);
    onDone({ ...res, skipped: [...skippedUpfront, ...res.skipped] });
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {fromAi ? (
          <span data-review-source="ai" style={{ fontSize: 12, color: "var(--ink-secondary)" }}>
            {aiItems[0]!.botName} 提出的方案 · 逐项确认后由服务端应用
          </span>
        ) : (
          <label className="inline-flex items-center gap-1.5" style={{ fontSize: 12, color: "var(--ink-secondary)" }}>
            <input type="checkbox" checked={datePrefix} onChange={(e) => setDatePrefix(e.target.checked)} />
            加日期前缀（YYYY-MM-DD）
          </label>
        )}
        <button type="button" data-action="ask-ai-rename" className="tp-press ml-auto inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full px-2.5" style={ghost} onClick={() => void deliverToAi(rows, "rename")}>
          <Sparkles size={12} /> 让 AI 出方案
        </button>
      </div>
      {error ? <div role="alert" style={{ fontSize: 12, color: "var(--status-danger)" }}>{error}</div> : null}
      {items.length === 0 ? (
        <div className="py-4 text-center" style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>所选文件命名已经很整洁</div>
      ) : (
        <ul className="m-0 max-h-[46vh] list-none overflow-y-auto p-0">
          {items.map((it) => (
            <li key={it.docId} data-rename-item={it.docId} className="flex items-center gap-2 py-1.5" style={{ borderTop: "0.5px solid var(--edge-hairline)", fontSize: 12.5 }}>
              <input
                type="checkbox"
                aria-label={`接受 ${it.before}`}
                checked={!unchecked.has(it.docId)}
                onChange={() =>
                  setUnchecked((prev) => {
                    const next = new Set(prev);
                    if (next.has(it.docId)) next.delete(it.docId);
                    else next.add(it.docId);
                    return next;
                  })
                }
              />
              <span className="min-w-0 flex-1 truncate" style={{ color: "var(--ink-tertiary)", textDecoration: "line-through" }}>{it.before}</span>
              <ArrowRight size={12} style={{ color: "var(--ink-muted)", flexShrink: 0 }} />
              <span className="min-w-0 flex-1 truncate" style={{ color: "var(--ink-primary)", fontWeight: 500 }}>{it.after}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="flex items-center justify-end gap-2">
        <span className="tp-tabular mr-auto" style={{ fontSize: 12, color: "var(--ink-muted)" }}>
          {acceptedCount} / {items.length} 项将被应用{fromAi && acceptedCount < items.length ? "，其余记为拒绝" : ""}
        </span>
        <button
          type="button"
          data-action="apply-rename"
          disabled={busy || (acceptedCount <= 0 && !fromAi)}
          className="tp-press inline-flex h-8 cursor-pointer items-center rounded-full border-0 px-3.5 disabled:opacity-45"
          style={{ fontSize: 12.5, fontWeight: 550, background: "var(--accent)", color: "var(--accent-ink)" }}
          onClick={() => void apply()}
        >
          {busy ? "正在应用…" : "应用所选"}
        </button>
      </div>
    </div>
  );
}
