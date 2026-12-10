/**
 * Slide doc editor (Track 6). The deck (`@3pace/canvas-core` slide JSONL in `doc.content`) is the single source of
 * truth: thumbnail rail (inert SVG), the shared konva design workspace editing the current slide's artboard (drag /
 * scale / rotate / snap / guides, IME-safe text), speaker notes, slide inspector, Before / After AI review and a
 * presenter — inside the 44px Swiss EditorShell (tools portal into the single bar, history goes to the shell).
 * Legacy bodies are migrated in memory; only the first real edit writes the deck.
 */
import type { SlideLayout, SlideOp } from "@3pace/canvas-core";
import type { DesignTool } from "@3pace/canvas-core/render";
import type { DocItem } from "@3pace/shared";
import { ArrowUpRight, Circle, Eye, Maximize, Minus, MousePointer2, PanelLeft, PanelRight, Play, Plus, Square, Type } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useAppState } from "../../../state/AppStateContext.tsx";
import { FALLBACK_FONTS, loadSystemFonts } from "../design/designApi.ts";
import { Notice, ToolButton, ToolDivider } from "../design/DesignToolbarParts.tsx";
import { INSPECTOR_WIDTH } from "../design/Inspector.tsx";
import { useDesignAssets } from "../design/useDesignAssets.ts";
import { SyncConflictBar } from "../design/useDesignSync.tsx";
import { useDesignWorkspace } from "../design/useDesignWorkspace.tsx";
import { useReviewAutoOpen } from "../design/useReviewAutoOpen.ts";
import { useElementWidth } from "../design/panelFit.ts";
import { EditorShellToolbar, useEditorShellHistory } from "../shell/editorShellBridge.tsx";
import { useHeadVersionId } from "../shell/headVersion.ts";
import { NotesPanel } from "./NotesPanel.tsx";
import { PresenterMode } from "./PresenterMode.tsx";
import { SlideExportMenu, type SlideExportFormat } from "./SlideParts.tsx";
import { SlideInspector } from "./SlideInspector.tsx";
import { SlideReviewLayer } from "./SlideReviewLayer.tsx";
import { SlideThumbRail } from "./SlideThumbRail.tsx";
import { downloadPptx, downloadSlidePdf } from "./slideApi.ts";
import { addedSlideId, buildSlideCapsule, fitSlidePanels, neighbourAfterDelete, railSelect, reorderOp, type RailSelection } from "./slideModel.ts";
import { slideReviewModel } from "./slideReview.ts";
import { publishSlideSelection } from "./slideSelectionStore.ts";
import { SlideSession, openSlideContent } from "./slideSession.ts";
import { useSlideSync } from "./useSlideSync.tsx";

const EXPORT_EVENT = "tp-slide-export";

/** Shell「更多」menu → the open slide editor (it saves first, then exports and reports). */
export function requestSlideExport(docId: string, format: SlideExportFormat): void {
  window.dispatchEvent(new CustomEvent(EXPORT_EVENT, { detail: { docId, format } }));
}

const TOOLS: Array<{ tool: DesignTool; label: string; key: string; icon: React.ReactNode }> = [
  { tool: "select", label: "选择", key: "V", icon: <MousePointer2 size={14} /> },
  { tool: "text", label: "文字", key: "T", icon: <Type size={14} /> },
  { tool: "rect", label: "矩形", key: "R", icon: <Square size={14} /> },
  { tool: "ellipse", label: "椭圆", key: "O", icon: <Circle size={14} /> },
  { tool: "line", label: "直线", key: "L", icon: <Minus size={14} /> },
  { tool: "arrow", label: "箭头", key: "⇧L", icon: <ArrowUpRight size={14} /> },
];

export function SlideEditorRoot({ doc, readOnly: readOnlyProp = false }: { doc: DocItem; readOnly?: boolean }) {
  const app = useAppState();
  const session = useMemo(
    () => new SlideSession(openSlideContent(doc.content, doc.slides), doc.content ?? ""),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [doc.id],
  );
  /** a legacy doc the deck cannot hold losslessly stays a read-only preview: nothing is ever written over it */
  const lossy = session.losses;
  const readOnly = readOnlyProp || lossy.length > 0;
  const head = useHeadVersionId(doc.id);
  const [, setTick] = useState(0);
  const [railWanted, setRailWanted] = useState(true);
  const [inspectorWanted, setInspectorWanted] = useState(true);
  const [lastPanel, setLastPanel] = useState<"rail" | "inspector">("rail");
  const [notesOpen, setNotesOpen] = useState(true);
  const [presenting, setPresenting] = useState<number | null>(null);
  const [fonts, setFonts] = useState<readonly string[]>(FALLBACK_FONTS);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const bodyWidth = useElementWidth(bodyRef);
  const wsRef = useRef<ReturnType<typeof useDesignWorkspace> | null>(null);

  const sync = useSlideSync({
    docId: doc.id,
    session,
    serverContent: doc.content,
    serverStamp: doc.docRev,
    readOnly,
    flash: (t) => wsRef.current?.flash(t),
    onDeckReplaced: () => {
      setTick((t) => t + 1);
      wsRef.current?.refresh();
    },
  });
  const scene = session.scene;
  const assets = useDesignAssets(useMemo(() => scene, [scene]));
  const ws = useDesignWorkspace({
    session,
    readOnly,
    urlFor: assets.urlFor,
    assetsVersion: assets.version,
    rulers: false,
    onChanged: () => {
      setTick((t) => t + 1);
      sync.schedule();
    },
  });
  wsRef.current = ws;
  useEditorShellHistory({ ...ws.history, saving: sync.saving });

  useEffect(() => {
    void loadSystemFonts().then(setFonts);
  }, []);

  const deck = session.deck;
  const order = useMemo(() => session.order(), [deck]); // eslint-disable-line react-hooks/exhaustive-deps
  const current = ws.pageId && deck.slides.has(ws.pageId) ? ws.pageId : order[0]!;
  // rail multi-selection (⌘ / Ctrl toggle, Shift range); the open slide is always part of it
  const [railSel, setRailSel] = useState<RailSelection>({ selected: [current], anchor: current });
  const selectedSlides = useMemo(() => {
    const live = order.filter((id) => railSel.selected.includes(id));
    return live.includes(current) ? live : [current];
  }, [order, railSel, current]);
  useEffect(() => {
    if (!railSel.selected.includes(current)) setRailSel({ selected: [current], anchor: current });
  }, [current, railSel.selected]);
  const index = Math.max(0, order.indexOf(current));
  const aspect = deck.deck.aspect === "4:3" ? 4 / 3 : 16 / 9;

  // a different slide, or the canvas box resized (panels, window) → fit the slide artboard
  useEffect(() => {
    const id = requestAnimationFrame(() => ws.stageRef.current?.fit("page"));
    return () => cancelAnimationFrame(id);
  }, [current, ws.stageRef]);
  useEffect(() => {
    const el = ws.containerRef.current;
    if (!el) return;
    let raf = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => ws.stageRef.current?.fit("page"));
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [ws.containerRef, ws.stageRef]);

  const selectSlide = useCallback(
    (id: string) => {
      if (id === wsRef.current?.pageId) return;
      wsRef.current?.setPageId(id);
      wsRef.current?.setSelection([]);
    },
    [],
  );

  /** deck-level ops (rail, notes, inspector): one undo step each (or merged by key) */
  const applySlide = useCallback(
    (ops: SlideOp[], label: string, mergeKey?: string): boolean => {
      if (readOnly) return false;
      const r = session.applySlide(ops, { label, ...(mergeKey ? { mergeKey } : {}) });
      if (!r.ok) {
        wsRef.current?.flash(r.code === "STRUCTURE" ? "至少保留一页幻灯片" : `无法应用：${r.reason}`);
        return false;
      }
      if (!ops.length) return true;
      setTick((t) => t + 1);
      wsRef.current?.refresh();
      sync.schedule();
      return true;
    },
    [readOnly, session, sync],
  );

  const addSlide = (afterId: string | null, layout?: SlideLayout) => {
    const before = session.order();
    if (applySlide([{ op: "add_slide", afterId, ...(layout ? { layout } : {}) }], "新建幻灯片")) {
      const id = addedSlideId(before, session.order());
      if (id) selectSlide(id);
    }
  };
  const duplicateSlide = (id: string) => {
    const before = session.order();
    if (applySlide([{ op: "duplicate_slide", id, afterId: id }], "复制幻灯片")) {
      const nid = addedSlideId(before, session.order());
      if (nid) selectSlide(nid);
    }
  };
  /** Delete on a slide of a multi-selection removes the whole selection (one undo step); at least one slide stays. */
  const deleteSlide = (id: string) => {
    const all = session.order();
    const ids = selectedSlides.includes(id) ? selectedSlides : [id];
    if (all.length - ids.length < 1) return ws.flash("至少保留一页幻灯片");
    const remaining = all.filter((x) => !ids.includes(x));
    const firstIdx = all.indexOf(ids[0]!);
    const next = ids.length === 1 ? neighbourAfterDelete(all, id) : (remaining.find((x) => all.indexOf(x) > firstIdx) ?? remaining[remaining.length - 1]);
    if (applySlide(ids.map((x) => ({ op: "delete_slide" as const, id: x })), ids.length > 1 ? `删除 ${ids.length} 页幻灯片` : "删除幻灯片") && next) {
      setRailSel({ selected: [next], anchor: next });
      selectSlide(next);
    }
  };

  // panels: the rail narrows on small windows; the inspector toggles with the docs AI panel
  const fit = fitSlidePanels(bodyWidth, { rail: railWanted, inspector: inspectorWanted && !app.docsAiPanelOpen }, lastPanel, INSPECTOR_WIDTH);
  const toggleInspector = () => {
    const open = !fit.inspector;
    setInspectorWanted(open);
    setLastPanel("inspector");
    if (open && app.docsAiPanelOpen) app.setDocsAiPanelOpen(false);
  };

  // selection → AI capsule (current slide + selected elements)
  useEffect(() => {
    // every slide selected in the rail; canvas element ids only belong to a single-slide selection
    const nodeIds = selectedSlides.length === 1 ? ws.selection : [];
    publishSlideSelection(doc.id, buildSlideCapsule({ doc, deck, slideIds: selectedSlides, nodeIds, headVersionId: head }));
  }, [doc, deck, selectedSlides, ws.selection, head]);
  useEffect(() => () => publishSlideSelection(doc.id, null), [doc.id]);

  const review = useMemo(() => slideReviewModel(app.snapshot.reviewDiffs, doc.id, doc.content ?? ""), [app.snapshot.reviewDiffs, doc.id, doc.content]);
  const [reviewOpen, setReviewOpen] = useReviewAutoOpen(review?.review.id ?? null);
  const changed = useMemo(() => new Set(review?.groups.flatMap((g) => (g.slideId ? [g.slideId] : [])) ?? []), [review]);

  const onExport = async (f: SlideExportFormat) => {
    await sync.persist();
    const r = f === "pptx" ? await downloadPptx(doc.id, doc.title) : await downloadSlidePdf(doc.id, doc.title);
    ws.flash(r.notice);
  };

  const exportRef = useRef(onExport);
  exportRef.current = onExport;
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ docId: string; format: SlideExportFormat }>).detail;
      if (d?.docId === doc.id && (d.format === "pptx" || d.format === "pdf")) void exportRef.current(d.format);
    };
    window.addEventListener(EXPORT_EVENT, on);
    return () => window.removeEventListener(EXPORT_EVENT, on);
  }, [doc.id]);

  const meta = deck.slides.get(current);
  /** narrow windows keep the essential tools in the single 44px bar (no clipped buttons) */
  const compact = bodyWidth > 0 && bodyWidth < 760;
  const tools = compact ? TOOLS.filter((t) => t.tool === "select" || t.tool === "text" || t.tool === "rect") : TOOLS;
  return (
    <div ref={ws.rootRef} data-slide-editor className="flex min-h-0 min-w-0 flex-1 flex-col" style={{ background: "var(--bg-canvas)" }}>
      <EditorShellToolbar>
        <div className="flex min-w-0 items-center gap-0.5" role="toolbar" aria-label="幻灯片工具">
          <ToolButton label="大纲" active={fit.rail} onClick={() => (setRailWanted(!fit.rail), setLastPanel("rail"))}>
            <PanelLeft size={14} />
          </ToolButton>
          {!compact ? (
            <ToolButton label="新建幻灯片" disabled={readOnly} onClick={() => addSlide(current)}>
              <Plus size={14} />
            </ToolButton>
          ) : null}
          <ToolDivider />
          {tools.map((t) => (
            <ToolButton key={t.tool} label={t.label} shortcut={t.key} active={ws.tool === t.tool} disabled={readOnly && t.tool !== "select"} onClick={() => ws.setTool(t.tool)}>
              {t.icon}
            </ToolButton>
          ))}
          {!compact ? (
            <>
              <ToolDivider />
              <ToolButton label="适应画布" shortcut="⇧1" onClick={() => ws.stageRef.current?.fit("page")}>
                <Maximize size={14} />
              </ToolButton>
            </>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <span className={compact ? "sr-only" : "tp-tabular text-[11px]"} style={{ color: "var(--ink-tertiary)" }} data-slide-page>
            {index + 1} / {order.length}
          </span>
          {review ? (
            <button
              type="button"
              onClick={() => setReviewOpen((v) => !v)}
              aria-pressed={reviewOpen}
              className="tp-press flex h-7 items-center gap-1.5 rounded-[999px] px-2.5 text-[12px]"
              style={{ background: reviewOpen ? "var(--bg-raised)" : "var(--bg-elevated)", border: "0.5px solid var(--edge-strong)", color: "var(--ink-primary)" }}
            >
              <Eye size={13} />
              审阅 <span className="tp-tabular">{review.pending.length}</span>
            </button>
          ) : null}
          <ToolButton label="演示" onClick={() => setPresenting(index)}>
            <Play size={14} />
          </ToolButton>
          <SlideExportMenu onExport={(f) => void onExport(f)} />
          <ToolButton label="检查器" active={fit.inspector} onClick={toggleInspector}>
            <PanelRight size={14} />
          </ToolButton>
        </div>
      </EditorShellToolbar>
      {lossy.length ? (
        <div role="status" data-slide-lossy className="shrink-0 px-4 py-2 text-[12px] leading-5" style={{ background: "var(--bg-subtle)", borderBottom: "0.5px solid var(--edge-hairline)", color: "var(--ink-secondary)" }}>
          <span style={{ color: "var(--ink-primary)", fontWeight: 600 }}>只读预览</span> · 这份旧版幻灯片无法无损升级为新格式（{lossy.join("；")}）。为保护原稿，编辑与保存已停用，原内容未做任何改动。
        </div>
      ) : null}
      <div ref={bodyRef} className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
        {fit.rail ? (
          <div className="shrink-0" style={{ width: fit.railWidth, borderRight: "0.5px solid var(--edge-hairline)" }}>
            <SlideThumbRail
              deck={deck}
              order={order}
              current={current}
              selected={selectedSlides}
              readOnly={readOnly}
              changed={changed}
              aspect={aspect}
              onSelect={(id) => {
                setRailSel({ selected: [id], anchor: id });
                selectSlide(id);
              }}
              onPick={(id, mods) => {
                const next = railSelect({ ...railSel, selected: selectedSlides, current }, order, id, mods);
                setRailSel(next);
                selectSlide(next.current);
              }}
              onMove={(from, to) => {
                const op = reorderOp(order, from, to);
                if (op) applySlide([op], "调整顺序");
              }}
              onAdd={addSlide}
              onDuplicate={duplicateSlide}
              onDelete={deleteSlide}
              onLayout={(id, layout) => applySlide([{ op: "apply_layout", id, layout }], "套用版式")}
            />
          </div>
        ) : null}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="relative min-h-0 min-w-0 flex-1">
            <div ref={ws.containerRef} tabIndex={0} aria-label="幻灯片画布" data-slide-canvas className="absolute inset-0 outline-none" style={{ background: "var(--bg-subtle)" }} />
            {ws.textOverlay}
            <Notice text={ws.notice} />
            <SyncConflictBar conflict={sync.conflict} onResolve={sync.resolve} />
          </div>
          <NotesPanel
            pageId={current}
            notes={meta?.notes ?? ""}
            open={notesOpen}
            readOnly={readOnly}
            onToggle={() => setNotesOpen((v) => !v)}
            onCommit={(id, value) => {
              if (session.deck.slides.get(id)?.notes !== value) applySlide([{ op: "set_slide_meta", id, notes: value }], "编辑备注", `notes:${id}`);
            }}
          />
        </div>
        {fit.inspector ? (
          <aside aria-label="检查器" className="shrink-0 overflow-y-auto" style={{ width: INSPECTOR_WIDTH, borderLeft: "0.5px solid var(--edge-hairline)", background: "var(--bg-panel)" }}>
            <SlideInspector
              deck={deck}
              pageId={current}
              selection={ws.selection}
              readOnly={readOnly}
              fonts={fonts}
              onSlideOps={(ops, label, mergeKey) => void applySlide(ops, label, mergeKey)}
              onSceneOps={(ops, m) => void ws.applyOps(ops, m)}
            />
          </aside>
        ) : null}
        {review && reviewOpen ? (
          <SlideReviewLayer
            model={review}
            readOnly={readOnly}
            onClose={() => setReviewOpen(false)}
            onFocusSlide={(id) => deck.slides.has(id) && selectSlide(id)}
            onDecided={(err) => {
              if (err) ws.flash(err);
              void app.refreshSnapshot();
            }}
          />
        ) : null}
      </div>
      {presenting !== null
        ? createPortal(
            <PresenterMode
              deck={deck}
              order={order}
              start={presenting}
              onExit={(i) => {
                setPresenting(null);
                const id = order[i];
                if (id) selectSlide(id);
              }}
            />,
            document.body,
          )
        : null}
    </div>
  );
}
