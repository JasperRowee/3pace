/**
 * Per-item review of AI edits on a PDF (annotations) or pdf_template (fields), on top of Track 0's
 * `InlineDiffHunk` + Vault. Each row is one pending hunk described semantically; accept / reject go through
 * `docVaultApi.decideHunk` (the only writer — DIFF_STALE surfaces instead of a local overwrite).
 */
import { useState, type ReactNode } from "react";
import { Check, X } from "lucide-react";
import type { InlineDiffHunk, ReviewDiffItem } from "@3pace/shared";
import { docVaultApi } from "../../../lib/docVaultApi.ts";

export interface ReviewRow {
  reviewId: string;
  hunk: InlineDiffHunk;
  content: ReactNode;
  page?: number;
}

/** Pending hunks of reviews that target `docId`. */
export function pendingHunksFor(reviews: readonly ReviewDiffItem[] | undefined, docId: string): Array<{ reviewId: string; hunk: InlineDiffHunk }> {
  const out: Array<{ reviewId: string; hunk: InlineDiffHunk }> = [];
  for (const r of reviews ?? []) {
    if (r.docId !== docId || (r.status !== "pending" && r.status !== "partial")) continue;
    for (const h of r.hunks ?? []) if (h.status === "pending") out.push({ reviewId: r.id, hunk: h });
  }
  return out;
}

export function PdfReviewPanel({
  rows,
  dataAttr,
  onJump,
}: {
  rows: ReviewRow[];
  /** "pdf" → data-pdf-review / data-pdf-review-hunk; "tp" → data-tp-review / data-tp-review-hunk */
  dataAttr: "pdf" | "tp";
  onJump?: (page: number) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (rows.length === 0) return null;
  const decide = async (reviewId: string, hunkId: string, decision: "accept" | "reject") => {
    setBusy(hunkId);
    try {
      const res = await docVaultApi.decideHunk(reviewId, hunkId, decision);
      setError(
        res.ok ? null : res.code === "DIFF_STALE" ? "文档在 AI 修改后又被编辑过，无法逐项处理，请在版本历史中处理" : res.error || "操作失败",
      );
    } finally {
      setBusy(null);
    }
  };
  const panelAttr = { [`data-${dataAttr}-review`]: "" };
  const rowAttr = { [`data-${dataAttr}-review-hunk`]: "" };
  return (
    <section
      {...panelAttr}
      aria-label="AI 修改逐项审阅"
      className="shrink-0"
      style={{ background: "var(--bg-panel)", borderBottom: "0.5px solid var(--edge-hairline)" }}
    >
      <div className="flex h-8 items-center gap-1.5 px-3 text-[12px]" style={{ color: "var(--ink-secondary)" }}>
        <span>AI 修改待审</span>
        <span className="tp-tabular" style={{ color: "var(--ink-primary)", fontWeight: 600 }}>
          {rows.length}
        </span>
        {error ? (
          <span role="alert" className="ml-2 truncate" style={{ color: "var(--status-danger)" }}>
            {error}
          </span>
        ) : null}
      </div>
      <ul className="m-0 max-h-40 list-none overflow-auto p-0">
        {rows.map(({ reviewId, hunk, content, page }) => (
          <li
            key={hunk.id}
            {...rowAttr}
            className="flex min-h-8 items-center gap-2 px-3 py-1 text-[12px]"
            style={{ borderTop: "0.5px solid var(--edge-hairline)", color: "var(--ink-primary)" }}
          >
            <div className="min-w-0 flex-1 truncate">{content}</div>
            {page && onJump ? (
              <button
                type="button"
                data-pdf-review-jump=""
                className="tp-tabular h-6 shrink-0 cursor-pointer rounded-[6px] border-0 bg-transparent px-1.5 text-[12px] hover:bg-[var(--bg-subtle)]"
                style={{ color: "var(--ink-secondary)" }}
                onClick={() => onJump(page)}
              >
                跳到 P{page}
              </button>
            ) : null}
            <button
              type="button"
              data-decision="accept"
              aria-label="接受"
              disabled={busy === hunk.id}
              className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent hover:bg-[var(--bg-subtle)]"
              style={{ color: "var(--ink-primary)" }}
              onClick={() => void decide(reviewId, hunk.id, "accept")}
            >
              <Check size={13} />
            </button>
            <button
              type="button"
              data-decision="reject"
              aria-label="驳回"
              disabled={busy === hunk.id}
              className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent hover:bg-[var(--bg-subtle)]"
              style={{ color: "var(--ink-secondary)" }}
              onClick={() => void decide(reviewId, hunk.id, "reject")}
            >
              <X size={13} />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
