/**
 * Before / After review of a pending AI proposal on a slide doc: inert SVG of the selected slide side by side,
 * per-hunk accept / reject (`POST /api/reviews/:id/hunks/:hunkId`), per-slide batch (the slide + its dependencies)
 * and whole-review batch (`POST /api/reviews/:id/hunks-batch`). Batches exist only for pending proposals.
 */
import { Check, X } from "lucide-react";
import { useMemo, useState } from "react";
import { docVaultApi } from "../../../lib/docVaultApi.ts";
import { decideHunksBatch } from "../design/designApi.ts";
import { SlideSvg } from "./SlideParts.tsx";
import { slideBatchScope, type SlideReviewModel } from "./slideReview.ts";
import { slideOrder } from "@3pace/canvas-core";

export function SlideReviewLayer({ model, readOnly, onClose, onDecided, onFocusSlide }: { model: SlideReviewModel; readOnly: boolean; onClose: () => void; onDecided: (msg: string | null) => void; onFocusSlide?: (id: string) => void }) {
  const [groupIdx, setGroupIdx] = useState(0);
  const [busy, setBusy] = useState(false);
  const group = model.groups[Math.min(groupIdx, model.groups.length - 1)] ?? null;
  const hunks = useMemo(() => model.pending.filter((h) => !group || group.hunkIds.includes(h.id)), [model.pending, group]);
  const canBatch = model.review.pendingApply === true;
  const afterOrder = useMemo(() => slideOrder(model.after), [model.after]);
  const beforeOrder = useMemo(() => slideOrder(model.before), [model.before]);
  const pageLabel = (id: string | null) => {
    if (!id) return "演示文稿设置";
    const i = afterOrder.indexOf(id);
    if (i >= 0) return `第 ${i + 1} 页`;
    const j = beforeOrder.indexOf(id);
    return j >= 0 ? `原第 ${j + 1} 页（删除）` : id;
  };
  const settle = (r: { ok: true } | { ok: false; code?: string; error: string }) => {
    setBusy(false);
    onDecided(r.ok ? null : r.code === "DIFF_STALE" ? "演示文稿已变化，请刷新后再审阅" : r.error);
  };
  const decideOne = async (id: string, decision: "accept" | "reject") => {
    if (busy || readOnly) return;
    setBusy(true);
    settle(await docVaultApi.decideHunk(model.review.id, id, decision));
  };
  const decideMany = async (ids: string[], decision: "accept" | "reject") => {
    if (busy || readOnly || !canBatch || !ids.length) return;
    setBusy(true);
    settle(await decideHunksBatch(model.review.id, ids, decision));
  };
  const slideId = group?.slideId ?? null;
  const inBefore = slideId ? model.before.slides.has(slideId) : false;
  const inAfter = slideId ? model.after.slides.has(slideId) : false;
  const pill = "tp-press h-7 shrink-0 rounded-[999px] px-3 text-[12px] disabled:opacity-50";
  return (
    <section aria-label="AI 修改审阅" data-slide-review className="absolute inset-0 z-20 flex flex-col" style={{ background: "var(--bg-canvas)" }}>
      <header className="flex h-10 shrink-0 items-center gap-2 px-3" style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}>
        <span className="shrink-0 text-[12px] font-medium" style={{ color: "var(--ink-primary)" }}>
          {model.review.botName ?? "AI"} 的修改
        </span>
        <span className="tp-tabular shrink-0 text-[12px]" style={{ color: "var(--ink-tertiary)" }}>
          {model.pending.length} 处待审
        </span>
        <div className="ml-2 flex min-w-0 flex-1 gap-1 overflow-x-auto" role="tablist" aria-label="幻灯片">
          {model.groups.map((g, i) => (
            <button
              key={g.slideId ?? `deck-${i}`}
              type="button"
              role="tab"
              aria-selected={i === groupIdx}
              onClick={() => {
                setGroupIdx(i);
                if (g.slideId) onFocusSlide?.(g.slideId);
              }}
              className="h-7 shrink-0 rounded-[999px] border-0 px-2.5 text-[12px]"
              style={{ background: i === groupIdx ? "var(--bg-raised)" : "transparent", color: "var(--ink-primary)" }}
            >
              {pageLabel(g.slideId)} · <span className="tp-tabular">{g.hunkIds.length}</span>
            </button>
          ))}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {!readOnly && canBatch ? (
            <>
              <button type="button" disabled={busy} onClick={() => void decideMany(model.pending.map((h) => h.id), "reject")} className={pill} style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-strong)", color: "var(--ink-primary)" }}>
                全部拒绝
              </button>
              <button type="button" disabled={busy} onClick={() => void decideMany(model.pending.map((h) => h.id), "accept")} className={`${pill} border-0 font-medium`} style={{ background: "var(--accent)", color: "var(--accent-ink)" }}>
                全部接受
              </button>
            </>
          ) : null}
          <button type="button" aria-label="关闭审阅" onClick={onClose} className="flex h-7 w-7 items-center justify-center rounded-[7px] border-0 bg-transparent" style={{ color: "var(--ink-tertiary)" }}>
            <X size={14} />
          </button>
        </div>
      </header>
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <div className="flex min-h-0 min-w-0 flex-1" style={{ gap: 1, background: "var(--edge-hairline)" }}>
          <Pane label="Before" deck={model.before} pageId={slideId && inBefore ? slideId : null} empty={slideId ? "新增的一页" : "演示文稿设置"} />
          <Pane label="After" deck={model.after} pageId={slideId && inAfter ? slideId : null} empty={slideId ? "这一页将被删除" : "演示文稿设置"} />
        </div>
        <div className="flex max-h-[40%] w-full shrink-0 flex-col md:max-h-none md:w-[260px]" style={{ borderLeft: "0.5px solid var(--edge-hairline)", background: "var(--bg-panel)" }}>
          {!readOnly && canBatch && group ? (
            <div className="flex shrink-0 items-center gap-1.5 px-3 py-2" style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}>
              <span className="min-w-0 flex-1 truncate text-[11px]" style={{ color: "var(--ink-tertiary)" }}>
                本页
              </span>
              <button type="button" disabled={busy} onClick={() => void decideMany(slideBatchScope(model, group), "reject")} className={pill} style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-strong)", color: "var(--ink-primary)" }}>
                拒绝本页
              </button>
              <button type="button" disabled={busy} onClick={() => void decideMany(slideBatchScope(model, group), "accept")} className={pill} style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-strong)", color: "var(--ink-primary)" }}>
                接受本页
              </button>
            </div>
          ) : null}
          <ol className="m-0 min-h-0 flex-1 overflow-y-auto p-0">
            {hunks.map((h) => (
              <li key={h.id} data-hunk={h.id} className="flex list-none items-center gap-2 px-3 py-2" style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}>
                <span className="w-10 shrink-0 text-[11px]" style={{ color: "var(--ink-tertiary)" }}>
                  {h.op === "insert" ? "新增" : h.op === "delete" ? "删除" : "修改"}
                </span>
                <span className="min-w-0 flex-1 truncate text-[12px]" style={{ color: "var(--ink-primary)" }}>
                  {hunkLabel(h.after || h.before)}
                </span>
                {!readOnly ? (
                  <>
                    <button type="button" aria-label="拒绝此处" disabled={busy} onClick={() => void decideOne(h.id, "reject")} className="flex h-6 w-6 items-center justify-center rounded-[6px] border-0 bg-transparent" style={{ color: "var(--ink-tertiary)" }}>
                      <X size={12} />
                    </button>
                    <button type="button" aria-label="接受此处" disabled={busy} onClick={() => void decideOne(h.id, "accept")} className="flex h-6 w-6 items-center justify-center rounded-[6px] border-0 bg-transparent" style={{ color: "var(--ink-primary)" }}>
                      <Check size={12} />
                    </button>
                  </>
                ) : null}
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
}

function Pane({ label, deck, pageId, empty }: { label: string; deck: SlideReviewModel["before"]; pageId: string | null; empty: string }) {
  return (
    <figure className="m-0 flex min-h-0 min-w-0 flex-1 flex-col" style={{ background: "var(--bg-subtle)" }} data-review-pane={label}>
      <figcaption className="h-7 shrink-0 px-3 pt-1.5 text-[11px] font-medium" style={{ color: "var(--ink-tertiary)", background: "var(--bg-canvas)" }}>
        {label}
      </figcaption>
      <div className="flex min-h-0 flex-1 items-center justify-center p-4">
        {pageId ? (
          <SlideSvg deck={deck} pageId={pageId} label={label} className="h-full w-full" style={{ boxShadow: "0 0 0 0.5px var(--edge-strong)" }} />
        ) : (
          <span className="text-[12px]" style={{ color: "var(--ink-muted)" }}>
            {empty}
          </span>
        )}
      </div>
    </figure>
  );
}

/** a readable label for a hunk: the entity line's name / text / kind */
function hunkLabel(text: string): string {
  for (const line of text.split("\n")) {
    try {
      const o = JSON.parse(line) as Record<string, unknown>;
      if (o.t === "slide" || (o.kind === "3pace-slide")) return o.kind === "3pace-slide" ? "演示文稿设置" : "页面属性";
      if (typeof o.text === "string" && o.text) return o.text.slice(0, 60);
      if (typeof o.name === "string" && o.name) return o.name;
    } catch {
      /* not JSON */
    }
  }
  return "内容";
}
