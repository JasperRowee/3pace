import { useState } from "react";
import { Check, ChevronDown, ChevronRight, X } from "lucide-react";
import type { DocKind, InlineDiffHunk, ReviewDiffItem } from "@3pace/shared";
import { docVaultApi } from "../../../lib/docVaultApi";

/** Human label for where a hunk lives (line range / cell / nodes). */
export function hunkLocationLabel(h: InlineDiffHunk): string {
  switch (h.anchor.kind) {
    case "text":
      return h.newLines > 1 ? `L${h.newStart}-${h.newStart + h.newLines - 1}` : `L${h.newStart}`;
    case "cells":
      return h.anchor.range;
    case "nodes":
      return `${h.anchor.nodeIds.length} 个节点`;
    case "slides":
      return `${h.anchor.slideIds.length} 页`;
    case "file":
      return h.anchor.relativePath;
    case "media":
      return `${Math.round(h.anchor.startMs / 1000)}s`;
  }
}

function DiffLines({ text, tone }: { text: string; tone: "add" | "del" }) {
  if (!text) return null;
  return (
    <pre
      className="m-0 whitespace-pre-wrap break-words px-2.5 py-1"
      style={{
        fontFamily: "var(--font-mono)",
        fontSize: 11.5,
        lineHeight: 1.55,
        color: "var(--ink-primary)",
        background: tone === "add" ? "var(--diff-add-bg)" : "var(--diff-del-bg)",
        borderLeft: `2px solid ${tone === "add" ? "var(--diff-add-edge)" : "var(--diff-del-edge)"}`,
        textDecoration: tone === "del" ? "line-through" : undefined,
        textDecorationColor: "var(--diff-del-edge)",
      }}
    >
      {text}
    </pre>
  );
}

/**
 * Per-hunk accept / reject strip for AI edits on the active doc (shown under the EditorShell bar).
 * Stale hunks (doc changed since the AI write) surface the server's DIFF_STALE message instead of writing.
 */
/** Editors that render per-hunk accept / reject inside the editor itself; the shell strip would duplicate it. */
export const KINDS_WITH_IN_EDITOR_HUNK_REVIEW: ReadonlySet<DocKind> = new Set<DocKind>(["code"]);

export function InlineDiffGutter({ reviews, docKind }: { reviews: ReviewDiffItem[]; docKind?: DocKind }) {
  const [open, setOpen] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pending = reviews.flatMap((r) => (r.hunks ?? []).filter((h) => h.status === "pending").map((h) => ({ review: r, hunk: h })));
  if (pending.length === 0 || (docKind && KINDS_WITH_IN_EDITOR_HUNK_REVIEW.has(docKind))) return null;

  const decide = async (reviewId: string, hunkId: string, decision: "accept" | "reject") => {
    setBusy(hunkId);
    const res = await docVaultApi.decideHunk(reviewId, hunkId, decision);
    setBusy(null);
    setError(res.ok ? null : res.code === "DIFF_STALE" ? "文档在 AI 修改后又被编辑过，无法逐段驳回，请在版本历史中处理" : res.error);
  };

  return (
    <section
      aria-label="待审 AI 修改"
      className="shrink-0"
      style={{ background: "var(--bg-panel)", borderBottom: "0.5px solid var(--edge-hairline)" }}
    >
      <button
        type="button"
        className="flex h-8 w-full cursor-pointer items-center gap-1.5 border-0 bg-transparent px-3 text-left"
        style={{ fontSize: 12, color: "var(--ink-secondary)" }}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        <span>AI 修改待审</span>
        <span className="tp-tabular" style={{ color: "var(--ink-primary)", fontWeight: 600 }}>
          {pending.length}
        </span>
        {error ? (
          <span className="ml-2 truncate" style={{ color: "var(--status-danger)" }}>
            {error}
          </span>
        ) : null}
      </button>
      {open ? (
        <div className="max-h-[32vh] overflow-y-auto px-3 pb-2">
          {pending.map(({ review, hunk }) => (
            <div key={hunk.id} className="mb-1.5 overflow-hidden rounded-[8px]" style={{ border: "0.5px solid var(--edge-hairline)", background: "var(--bg-canvas)" }}>
              <div className="flex h-7 items-center gap-2 px-2.5" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                <span className="tp-tabular">{hunkLocationLabel(hunk)}</span>
                <span className="truncate">· {review.botName}</span>
                <span className="ml-auto flex items-center gap-1">
                  <button
                    type="button"
                    disabled={busy !== null}
                    aria-label="接受此处修改"
                    className="tp-press inline-flex cursor-pointer items-center gap-1 rounded-full border-0 px-2 py-0.5"
                    style={{ fontSize: 11.5, background: "var(--bg-elevated)", color: "var(--ink-secondary)", boxShadow: "inset 0 0 0 0.5px var(--edge-strong)" }}
                    onClick={() => void decide(review.id, hunk.id, "accept")}
                  >
                    <Check size={11} /> 接受
                  </button>
                  <button
                    type="button"
                    disabled={busy !== null}
                    aria-label="驳回此处修改"
                    className="tp-press inline-flex cursor-pointer items-center gap-1 rounded-full border-0 bg-transparent px-2 py-0.5"
                    style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}
                    onClick={() => void decide(review.id, hunk.id, "reject")}
                  >
                    <X size={11} /> 驳回
                  </button>
                </span>
              </div>
              <DiffLines text={hunk.before} tone="del" />
              <DiffLines text={hunk.after} tone="add" />
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}
