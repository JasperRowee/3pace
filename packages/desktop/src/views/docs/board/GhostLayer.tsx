/**
 * AI ghost layer controls: pending board proposals (dashed, translucent on the canvas) listed by review; each hunk
 * can be landed (落图) or discarded, or the whole proposal at once. Decisions go to the server route (ACL-checked).
 */
import { useState } from "react";
import { Button } from "@3pace/ui";
import type { GhostGroup } from "./boardModel.ts";
import { decideBoardReview } from "./boardApi.ts";

const OP_LABEL: Record<string, string> = { insert: "新增", replace: "修改", delete: "删除" };

export function GhostLayer({ docId, groups, readOnly }: { docId: string; groups: GhostGroup[]; readOnly: boolean }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  if (!groups.length) return null;

  const decide = async (reviewId: string, decision: "accept" | "reject", hunkIds?: string[]) => {
    setBusy(`${reviewId}:${hunkIds?.join(",") ?? "*"}`);
    setNotice(null);
    const r = await decideBoardReview(docId, reviewId, decision, hunkIds);
    setBusy(null);
    if (!r.ok) setNotice(r.message);
    else if (r.stale.length) setNotice(`${r.stale.length} 处改动在提案后被你修改过，已保留你的版本`);
  };

  return (
    <aside
      data-board-ghost-layer
      aria-label="AI 白板提案"
      className="absolute bottom-3 right-3 z-10 flex w-[300px] max-w-[calc(100%-24px)] flex-col gap-2 p-3"
      style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-strong)", borderRadius: 12, boxShadow: "var(--shadow-popover)" }}
    >
      {groups.map((g) => (
        <section key={g.reviewId} className="flex flex-col gap-1.5">
          <header className="flex items-center justify-between gap-2">
            <span className="truncate" style={{ fontSize: 12.5, fontWeight: 600, color: "var(--ink-primary)" }} title={g.title}>
              {g.title}
            </span>
            <span className="tp-tabular shrink-0" style={{ fontSize: 11, color: "var(--ink-tertiary)" }}>
              {g.hunks.length} 处
            </span>
          </header>
          <ul className="m-0 flex max-h-[180px] list-none flex-col gap-1 overflow-auto p-0">
            {g.hunks.map((h) => (
              <li key={h.id} className="flex items-center gap-2" style={{ fontSize: 12, color: "var(--ink-secondary)" }}>
                <span className="shrink-0" style={{ color: "var(--ink-tertiary)" }}>
                  {OP_LABEL[h.op] ?? h.op}
                </span>
                <span className="min-w-0 flex-1 truncate" title={h.summary}>
                  {h.summary}
                </span>
                {!readOnly ? (
                  <>
                    <Button size="xs" variant="secondary" disabled={busy !== null} onClick={() => void decide(g.reviewId, "accept", [h.id])}>
                      落图
                    </Button>
                    <Button size="xs" variant="ghost" aria-label={`拒绝 ${h.summary}`} disabled={busy !== null} onClick={() => void decide(g.reviewId, "reject", [h.id])}>
                      拒绝
                    </Button>
                  </>
                ) : null}
              </li>
            ))}
          </ul>
          {!readOnly ? (
            <footer className="flex justify-end gap-1.5">
              <Button size="xs" variant="ghost" disabled={busy !== null} onClick={() => void decide(g.reviewId, "reject")}>
                全部拒绝
              </Button>
              <Button size="xs" variant="primary" disabled={busy !== null} onClick={() => void decide(g.reviewId, "accept")}>
                全部落图
              </Button>
            </footer>
          ) : null}
        </section>
      ))}
      {notice ? (
        <p role="status" className="m-0" style={{ fontSize: 11.5, color: "var(--status-warning)" }}>
          {notice}
        </p>
      ) : null}
    </aside>
  );
}
