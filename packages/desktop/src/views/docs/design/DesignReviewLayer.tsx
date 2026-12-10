/**
 * Before / After review of a pending AI change on a design doc (Track 0 hunks, one per entity): two read-only
 * stages side by side focused on the selected artboard, changed nodes outlined, per-hunk accept / reject
 * (`docVaultApi.decideHunk`) and an atomic per-artboard batch (`decideHunksBatch`: the artboard + its dependencies). The AI's change is a pending proposal: accepting writes just that
 * entity into the official scene, rejecting writes nothing. The batch exists only for pending proposals
 * (`review.pendingApply`); a legacy write-first review (already in the body) keeps its per-hunk decisions only.
 */
import { hunkNodeIds, pageOf, type DesignScene } from "@3pace/canvas-core";
import { mountDesignStage, type DesignStage } from "@3pace/canvas-core/render";
import { Check, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { docVaultApi } from "../../../lib/docVaultApi.ts";
import { designBatchScope, type DesignReviewModel } from "./designReview.ts";
import { decideHunksBatch } from "./designApi.ts";
import { readStageTheme } from "./designTheme.ts";

function ReadOnlyStage({ scene, focus, highlight, urlFor, assetsVersion, label }: { scene: DesignScene; focus: string | null; highlight: string[]; urlFor: (id: string) => string | null; assetsVersion: number; label: string }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const stage = useRef<DesignStage | null>(null);
  const urlRef = useRef(urlFor);
  urlRef.current = urlFor;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const s = mountDesignStage({ container: el, theme: readStageTheme(), readOnly: true, rulers: false, assetUrl: (a) => urlRef.current(a.attachmentId), onOps: () => {} });
    stage.current = s;
    const ro = new ResizeObserver(() => s.resize(el.clientWidth, el.clientHeight));
    ro.observe(el);
    return () => {
      ro.disconnect();
      s.destroy();
      stage.current = null;
    };
  }, []);
  useEffect(() => {
    const s = stage.current;
    if (!s) return;
    const page = (focus && pageOf(scene, focus)) || undefined;
    s.setScene(scene, page);
    s.setHighlight(highlight);
    s.fit(focus && scene.nodes.has(focus) ? focus : "page");
  }, [scene, focus, highlight, assetsVersion]);
  return (
    <figure className="m-0 flex min-h-0 min-w-0 flex-1 flex-col">
      <figcaption className="h-7 shrink-0 px-3 pt-1.5 text-[11px] font-medium" style={{ color: "var(--ink-tertiary)" }}>
        {label}
      </figcaption>
      <div ref={ref} className="min-h-0 flex-1" style={{ background: "var(--bg-subtle)" }} />
    </figure>
  );
}

export function DesignReviewLayer({ model, readOnly, urlFor, assetsVersion, onClose, onDecided }: { model: DesignReviewModel; readOnly: boolean; urlFor: (id: string) => string | null; assetsVersion: number; onClose: () => void; onDecided: (msg: string | null) => void }) {
  const [groupIdx, setGroupIdx] = useState(0);
  const [busy, setBusy] = useState(false);
  const group = model.groups[Math.min(groupIdx, model.groups.length - 1)] ?? null;
  const nameOf = (id: string) => model.after.nodes.get(id)?.name ?? model.before.nodes.get(id)?.name ?? id;
  const hunks = useMemo(() => model.pending.filter((h) => !group || group.hunkIds.includes(h.id)), [model.pending, group]);
  /** the atomic batch route only settles pending proposals; a legacy write-first review is decided hunk by hunk */
  const canBatch = model.review.pendingApply === true;
  const settle = (r: { ok: true } | { ok: false; code?: string; error: string }) => {
    setBusy(false);
    onDecided(r.ok ? null : r.code === "DIFF_STALE" ? "设计稿已变化，请刷新后再审阅" : r.error);
  };
  /** one hunk (per-row buttons) */
  const decideOne = async (id: string, decision: "accept" | "reject") => {
    if (busy || readOnly) return;
    setBusy(true);
    settle(await docVaultApi.decideHunk(model.review.id, id, decision));
  };
  /** the current artboard + the pending hunks it depends on: ONE atomic batch (all or nothing) */
  const decideGroup = async (decision: "accept" | "reject") => {
    if (busy || readOnly || !group || !canBatch) return;
    setBusy(true);
    settle(await decideHunksBatch(model.review.id, designBatchScope(model, group), decision));
  };
  return (
    <section aria-label="AI 修改审阅" className="absolute inset-0 z-20 flex flex-col" style={{ background: "var(--bg-canvas)" }}>
      <header className="flex h-10 shrink-0 items-center gap-2 px-3" style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}>
        <span className="text-[12px] font-medium" style={{ color: "var(--ink-primary)" }}>
          {model.review.botName ?? "AI"} 的修改
        </span>
        <span className="tp-tabular text-[12px]" style={{ color: "var(--ink-tertiary)" }}>
          {model.pending.length} 处待审
        </span>
        <div className="ml-2 flex min-w-0 gap-1 overflow-x-auto" role="tablist" aria-label="画板">
          {model.groups.map((g, i) => (
            <button
              key={g.frameId ?? `loose-${i}`}
              type="button"
              role="tab"
              aria-selected={i === groupIdx}
              onClick={() => setGroupIdx(i)}
              className="h-7 shrink-0 rounded-[999px] border-0 px-2.5 text-[12px]"
              style={{ background: i === groupIdx ? "var(--bg-raised)" : "transparent", color: "var(--ink-primary)" }}
            >
              {g.frameId ? nameOf(g.frameId) : "页面 / 资源"} · <span className="tp-tabular">{g.hunkIds.length}</span>
            </button>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-1.5">
          {!readOnly && canBatch ? (
            <>
              <button type="button" disabled={busy} onClick={() => void decideGroup("reject")} className="tp-press h-7 rounded-[999px] px-3 text-[12px]" style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-strong)", color: "var(--ink-primary)" }}>
                全部拒绝
              </button>
              <button type="button" disabled={busy} onClick={() => void decideGroup("accept")} className="tp-press h-7 rounded-[999px] border-0 px-3 text-[12px] font-medium" style={{ background: "var(--accent)", color: "var(--accent-ink)" }}>
                全部接受
              </button>
            </>
          ) : null}
          <button type="button" aria-label="关闭审阅" onClick={onClose} className="flex h-7 w-7 items-center justify-center rounded-[7px] border-0 bg-transparent" style={{ color: "var(--ink-tertiary)" }}>
            <X size={14} />
          </button>
        </div>
      </header>
      <div className="flex min-h-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1" style={{ gap: 1, background: "var(--edge-hairline)" }}>
          <ReadOnlyStage label="Before" scene={model.before} focus={group?.frameId ?? null} highlight={group?.nodeIds ?? []} urlFor={urlFor} assetsVersion={assetsVersion} />
          <ReadOnlyStage label="After" scene={model.after} focus={group?.frameId ?? null} highlight={group?.nodeIds ?? []} urlFor={urlFor} assetsVersion={assetsVersion} />
        </div>
        <ol className="m-0 w-[260px] shrink-0 overflow-y-auto p-0" style={{ borderLeft: "0.5px solid var(--edge-hairline)", background: "var(--bg-panel)" }}>
          {hunks.map((h) => {
            const ids = hunkNodeIds(h);
            return (
              <li key={h.id} className="flex list-none items-center gap-2 px-3 py-2" style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}>
                <span className="w-10 shrink-0 text-[11px]" style={{ color: "var(--ink-tertiary)" }}>
                  {h.op === "insert" ? "新增" : h.op === "delete" ? "删除" : "修改"}
                </span>
                <span className="min-w-0 flex-1 truncate text-[12px]" style={{ color: "var(--ink-primary)" }}>
                  {ids.length ? ids.map(nameOf).join("、") : "页面 / 资源"}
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
            );
          })}
        </ol>
      </div>
    </section>
  );
}
