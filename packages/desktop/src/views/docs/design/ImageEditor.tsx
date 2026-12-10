/**
 * Image editing mode for raster file docs: crop / rotate / resize, annotations (brush, arrow, rect, text),
 * mosaic, brightness / contrast / saturation, brush selection mask for AI. Everything is an undoable op on an
 * image-mode scene that is autosaved as the doc's edit layers (`content`, against the editing base — AI layer
 * writes via design_apply_ops are merged in and reviewed per node); 保存 burns the layers into a lossless PNG
 * revision of the same doc (mandatory base version; the server fully decodes the PNG, checks ACL + project policy,
 * and the old version stays restorable in the vault).
 */
import type { DocItem } from "@3pace/shared";
import { serializeScene } from "@3pace/canvas-core";
import { ArrowUpRight, Brush, Crop, Eye, Grid3x3, Lasso, MousePointer2, PanelLeft, PanelRight, RotateCcw, RotateCw, Scaling, Square, Type } from "lucide-react";
import { useAppState } from "../../../state/AppStateContext.tsx";
import { designReviewModel } from "./designReview.ts";
import { DesignReviewLayer } from "./DesignReviewLayer.tsx";
import { useReviewAutoOpen } from "./useReviewAutoOpen.ts";
import { fitDesignPanels, useElementWidth, type DesignPanel } from "./panelFit.ts";
import { SyncConflictBar, useDesignSync } from "./useDesignSync.tsx";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DesignTool } from "@3pace/canvas-core/render";
import { EditorShellPopover, EditorShellToolbar, useEditorShellHistory } from "../shell/editorShellBridge.tsx";
import { useHeadVersionId } from "../shell/headVersion.ts";
import { AiAskPopover } from "./AiAskPopover.tsx";
import { attachmentUrl, loadSystemFonts, saveImageRevision, FALLBACK_FONTS } from "./designApi.ts";
import { buildDesignCapsule } from "./designCapsule.ts";
import { DesignSession } from "./designSession.ts";
import { ExportMenu, Notice, POPOVER_STYLE, ToolButton, ToolDivider, useOutsideClose } from "./DesignToolbarParts.tsx";
import { blobToBase64, downloadBlob, exportRaster, exportSvg, safeFileBase } from "./exportDesign.ts";
import { cropOps, editableImageOf, IMAGE_FRAME_ID, imageEditorScene, imageHasUnsavedEdits, imageLayersScene, imageLayersWritable, imageSaveMime, isLosslessWebp, resizeArtboardOps, rotateArtboardOps, type ImageSource } from "./imageModel.ts";
import { Inspector, INSPECTOR_WIDTH, type ExportFormat } from "./Inspector.tsx";
import { LayerTree } from "./LayerTree.tsx";
import { useDesignAssets } from "./useDesignAssets.ts";
import { useDesignWorkspace } from "./useDesignWorkspace.tsx";

const MAX_SIDE = 16384;

export function ImageEditor({ doc, readOnly }: { doc: DocItem; readOnly: boolean }) {
  const img = editableImageOf(doc);
  const [src, setSrc] = useState<ImageSource | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setSrc(null);
    setError(null);
    if (!img) return;
    let alive = true;
    void (async () => {
      try {
        const res = await fetch(attachmentUrl(img.attachmentId, img.name));
        if (!res.ok) throw new Error(res.status === 403 ? "没有读取这张图片的权限" : `图片加载失败 (${res.status})`);
        const bmp = await createImageBitmap(await res.blob());
        const { width: w, height: h } = bmp;
        bmp.close();
        if (w > MAX_SIDE || h > MAX_SIDE) throw new Error(`图片过大（${w}×${h}），单边最多 ${MAX_SIDE}px`);
        if (alive) setSrc({ attachmentId: img.attachmentId, name: img.name, mime: img.mime, w, h });
      } catch (err) {
        if (alive) setError(err instanceof Error ? err.message : "图片加载失败");
      }
    })();
    return () => {
      alive = false;
    };
  }, [img?.attachmentId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!img) return null;
  if (error || !src) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <EditorShellToolbar>
          <span className="text-[12px]" style={{ color: "var(--ink-tertiary)" }}>
            图片编辑
          </span>
        </EditorShellToolbar>
        <div role={error ? "alert" : "status"} className="flex flex-1 items-center justify-center text-[13px]" style={{ color: error ? "var(--status-danger)" : "var(--ink-tertiary)" }}>
          {error ?? "正在载入图片…"}
        </div>
      </div>
    );
  }
  return <ImageEditorReady key={`${doc.id}:${src.attachmentId}`} doc={doc} src={src} readOnly={readOnly} />;
}

const TOOLS: Array<{ tool: DesignTool; label: string; key: string; icon: React.ReactNode }> = [
  { tool: "select", label: "选择", key: "V", icon: <MousePointer2 size={14} /> },
  { tool: "crop", label: "裁剪", key: "C", icon: <Crop size={14} /> },
  { tool: "brush", label: "画笔标注", key: "B", icon: <Brush size={14} /> },
  { tool: "arrow", label: "箭头", key: "⇧L", icon: <ArrowUpRight size={14} /> },
  { tool: "rect", label: "矩形", key: "R", icon: <Square size={14} /> },
  { tool: "text", label: "文字", key: "T", icon: <Type size={14} /> },
  { tool: "mosaic", label: "马赛克", key: "M", icon: <Grid3x3 size={14} /> },
  { tool: "mask-brush", label: "画笔选区（给 AI）", key: "⇧B", icon: <Lasso size={14} /> },
];

function ImageEditorReady({ doc, src, readOnly }: { doc: DocItem; src: ImageSource; readOnly: boolean }) {
  const app = useAppState();
  // the doc's stored edit layers over THIS bitmap (else a fresh artboard); written back on the first edit
  const session = useMemo(() => new DesignSession(imageLayersScene(doc.content, src, doc.id)), [src]); // eslint-disable-line react-hooks/exhaustive-deps
  const pristine = useMemo(() => serializeScene(imageEditorScene(src, doc.id)), [src, doc.id]);
  const initialScene = useMemo(() => session.scene, [session]);
  const assets = useDesignAssets(initialScene);
  const head = useHeadVersionId(doc.id);
  const [sceneTick, setSceneTick] = useState(0);
  const [saving, setSaving] = useState(false);
  const burned = useRef(false);
  const wsRef = useRef<ReturnType<typeof useDesignWorkspace> | null>(null);
  const layers = useDesignSync({
    docId: doc.id,
    session,
    serverContent: doc.content,
    serverStamp: doc.docRev,
    readOnly,
    canWrite: () => !burned.current && imageLayersWritable(doc.content),
    flash: (text) => wsRef.current?.flash(text),
    onSceneReplaced: () => {
      setSceneTick((t) => t + 1);
      wsRef.current?.refresh();
    },
  });
  // edits not yet burned into the bitmap (layers differ from the untouched image and from the last 保存)
  const [burnedContent, setBurnedContent] = useState<string | null>(null);
  const hasEdits = useMemo(() => imageHasUnsavedEdits(session.content(), pristine, burnedContent), [session, pristine, burnedContent, sceneTick]); // eslint-disable-line react-hooks/exhaustive-deps
  const [layersWanted, setLayersWanted] = useState(false);
  const [inspectorWanted, setInspectorWanted] = useState(true);
  const [lastPanel, setLastPanel] = useState<DesignPanel>("inspector");
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const bodyWidth = useElementWidth(bodyRef);
  // narrow windows (e.g. 640 px) keep a usable canvas: a panel that would squeeze it below the minimum yields
  const { layers: layersOpen, inspector: inspectorOpen } = fitDesignPanels(bodyWidth, { layers: layersWanted, inspector: inspectorWanted }, lastPanel);
  const toggleLayers = () => {
    setLayersWanted(!layersOpen);
    setLastPanel("layers");
  };
  const toggleInspector = () => {
    setInspectorWanted(!inspectorOpen);
    setLastPanel("inspector");
  };
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [fonts, setFonts] = useState<readonly string[]>(FALLBACK_FONTS);
  const cropRef = useRef<(id: string, crop: { x: number; y: number; w: number; h: number }) => void>(() => {});

  const ws = useDesignWorkspace({
    session,
    readOnly,
    urlFor: assets.urlFor,
    assetsVersion: assets.version,
    onChanged: () => {
      setSceneTick((t) => t + 1);
      layers.schedule();
    },
    onCrop: (id, crop) => cropRef.current(id, crop),
    fitTo: IMAGE_FRAME_ID,
  });
  wsRef.current = ws;
  useEditorShellHistory({ ...ws.history, saving: saving || layers.saving });
  const review = useMemo(() => designReviewModel(app.snapshot.reviewDiffs, doc.id, doc.content ?? ""), [app.snapshot.reviewDiffs, doc.id, doc.content]);
  // a new AI proposal opens Before / After by default; closing sticks for that proposal
  const [reviewOpen, setReviewOpen] = useReviewAutoOpen(review?.review.id ?? null);
  useEffect(() => {
    ws.stageRef.current?.setHighlight(review?.changedNodeIds ?? []);
  }, [review, ws.stageRef, ws.version]);
  cropRef.current = (id, crop) => {
    if (ws.applyOps(cropOps(session.scene, id, crop), { label: "裁剪", select: [] })) {
      ws.setTool("select");
      requestAnimationFrame(() => ws.stageRef.current?.fit(IMAGE_FRAME_ID));
    }
  };

  useEffect(() => {
    void loadSystemFonts().then(setFonts);
  }, []);

  // leaving with edits that are not burned in yet: the layers are autosaved, the bitmap only changes on 保存
  useEffect(() => {
    if (!hasEdits) return;
    const onBefore = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", onBefore);
    return () => window.removeEventListener("beforeunload", onBefore);
  }, [hasEdits]);

  const rotate = (deg: 90 | -90) => {
    if (ws.applyOps(rotateArtboardOps(session.scene, deg), { label: deg > 0 ? "顺时针旋转" : "逆时针旋转" })) requestAnimationFrame(() => ws.stageRef.current?.fit(IMAGE_FRAME_ID));
  };

  const save = useCallback(async () => {
    const stage = ws.stageRef.current;
    if (!stage || saving || readOnly) return;
    setSaving(true);
    // the layers are about to be burned in: no further layer autosave from this session (unless the save fails)
    await layers.suspend();
    let ok = false;
    try {
      // a WebP source stays WebP only when the encoder produced lossless VP8L (quality 1); otherwise lossless PNG
      let mime = imageSaveMime(src.mime);
      let blob = await exportRaster(stage, IMAGE_FRAME_ID, mime, 1);
      if (mime === "image/webp" && !isLosslessWebp(new Uint8Array(await blob.arrayBuffer()))) {
        mime = "image/png";
        blob = await exportRaster(stage, IMAGE_FRAME_ID, "image/png", 1);
      }
      const res = await saveImageRevision(doc.id, { mime, dataBase64: await blobToBase64(blob), baseVersionId: head });
      if (!res.ok) {
        ws.flash(
          res.code === "DIFF_STALE"
            ? "图片或图层刚被更新，请稍候再保存"
            : res.code === "FORBIDDEN_NEEDS_APPROVAL" || res.code === "PROJECT_CONTENT_POLICY"
              ? "已发起写入审批，批准后再保存"
              : `保存失败：${res.error}`,
        );
        return;
      }
      ok = true;
      burned.current = true;
      setBurnedContent(session.content());
      ws.flash("已保存为新版本，可在版本记录中回滚");
    } catch (err) {
      ws.flash(`保存失败：${err instanceof Error ? err.message : "无法导出图片"}`);
    } finally {
      if (!ok) layers.resume();
      setSaving(false);
    }
  }, [doc.id, head, layers, readOnly, saving, session, src.mime, ws]);

  const onExport = useCallback(
    async (format: ExportFormat) => {
      const stage = ws.stageRef.current;
      if (!stage) return;
      const base = safeFileBase(src.name.replace(/\.[a-z0-9]+$/i, ""));
      try {
        if (format === "svg") downloadBlob(await exportSvg(session.scene, { frameId: IMAGE_FRAME_ID }, assets.urlFor), `${base}.svg`);
        else downloadBlob(await exportRaster(stage, IMAGE_FRAME_ID, format === "png" ? "image/png" : "image/webp", 1), `${base}.${format}`);
      } catch (err) {
        ws.flash(`导出失败：${err instanceof Error ? err.message : "未知错误"}`);
      }
    },
    [assets.urlFor, session, src.name, ws],
  );

  const frame = session.scene.nodes.get(IMAGE_FRAME_ID);
  return (
    <div ref={ws.rootRef} className="flex min-h-0 flex-1 flex-col" style={{ background: "var(--bg-canvas)" }}>
      <EditorShellToolbar>
        <div className="flex items-center gap-0.5" role="toolbar" aria-label="图片工具">
          <ToolButton label="图层" active={layersOpen} onClick={toggleLayers}>
            <PanelLeft size={14} />
          </ToolButton>
          <ToolDivider />
          {TOOLS.map((t) => (
            <ToolButton key={t.tool} label={t.label} shortcut={t.key} active={ws.tool === t.tool} disabled={readOnly && t.tool !== "select"} onClick={() => ws.setTool(t.tool)}>
              {t.icon}
            </ToolButton>
          ))}
          <ToolDivider />
          <ToolButton label="逆时针旋转 90°" disabled={readOnly} onClick={() => rotate(-90)}>
            <RotateCcw size={14} />
          </ToolButton>
          <ToolButton label="顺时针旋转 90°" disabled={readOnly} onClick={() => rotate(90)}>
            <RotateCw size={14} />
          </ToolButton>
          {frame ? <ResizeButton w={frame.w} h={frame.h} disabled={readOnly} onResize={(w, h) => ws.applyOps(resizeArtboardOps(session.scene, w, h), { label: "调整尺寸" }) && requestAnimationFrame(() => ws.stageRef.current?.fit(IMAGE_FRAME_ID))} /> : null}
        </div>
        <div className="flex items-center gap-1.5">
          {frame ? (
            <span className="tp-tabular text-[11px]" style={{ color: "var(--ink-tertiary)" }}>
              {Math.round(frame.w)} × {Math.round(frame.h)}
            </span>
          ) : null}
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
          <AiAskPopover
            flash={ws.flash}
            buildCapsule={() => buildDesignCapsule({ doc, scene: session.scene, pageId: ws.pageId, selection: ws.selection.length ? ws.selection : [IMAGE_FRAME_ID], headVersionId: head })}
          />
          <ExportMenu onExport={(f) => void onExport(f)} />
          <ToolButton label="检查器" active={inspectorOpen} onClick={toggleInspector}>
            <PanelRight size={14} />
          </ToolButton>
          {!readOnly ? (
            <button
              type="button"
              data-action="save-image"
              disabled={!hasEdits || saving || !!layers.conflict}
              onClick={() => void save()}
              className="tp-press h-7 rounded-[999px] border-0 px-3 text-[12px] font-medium disabled:opacity-40"
              style={{ background: "var(--accent)", color: "var(--accent-ink)" }}
            >
              {saving ? "保存中…" : "保存"}
            </button>
          ) : null}
        </div>
      </EditorShellToolbar>
      <div ref={bodyRef} className="relative flex min-h-0 flex-1">
        {layersOpen ? (
          <aside className="w-[240px] shrink-0" style={{ borderRight: "0.5px solid var(--edge-hairline)" }}>
            <LayerTree
              scene={session.scene}
              pageId={ws.pageId}
              selection={ws.selection}
              collapsed={collapsed}
              onSelect={ws.select}
              onToggleCollapse={(id) => setCollapsed((c) => toggle(c, id))}
              onOps={(ops, meta) => void ws.applyOps(ops, meta)}
              onPage={ws.setPageId}
              readOnly={readOnly}
            />
          </aside>
        ) : null}
        <div className="relative min-h-0 min-w-0 flex-1">
          <div ref={ws.containerRef} tabIndex={0} aria-label="图片画布" className="absolute inset-0 outline-none" style={{ background: "var(--bg-subtle)", cursor: ws.tool === "hand" ? "grab" : undefined }} />
          {ws.textOverlay}
          <Notice text={ws.notice} />
          <SyncConflictBar conflict={layers.conflict} onResolve={layers.resolve} />
        </div>
        {inspectorOpen ? (
          <aside className="shrink-0 overflow-y-auto" style={{ width: INSPECTOR_WIDTH, borderLeft: "0.5px solid var(--edge-hairline)", background: "var(--bg-panel)" }}>
            <Inspector
              scene={session.scene}
              selection={ws.selection.length ? ws.selection : session.scene.nodes.has("nd_bitmap") ? ["nd_bitmap"] : []}
              onOps={(ops, meta) => void ws.applyOps(ops, meta)}
              readOnly={readOnly}
              fonts={fonts}
              onExport={(f) => void onExport(f)}
            />
          </aside>
        ) : null}
        {review && reviewOpen ? (
          <DesignReviewLayer
            model={review}
            readOnly={readOnly}
            urlFor={assets.urlFor}
            assetsVersion={assets.version}
            onClose={() => setReviewOpen(false)}
            onDecided={(err) => {
              if (err) ws.flash(err);
              void app.refreshSnapshot();
            }}
          />
        ) : null}
      </div>
    </div>
  );
}

function toggle(set: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(set);
  if (!next.delete(id)) next.add(id);
  return next;
}

function ResizeButton({ w, h, disabled, onResize }: { w: number; h: number; disabled?: boolean; onResize: (w: number, h: number) => void }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState({ w: String(Math.round(w)), h: String(Math.round(h)), lock: true });
  const { anchorRef, popRef } = useOutsideClose(open, setOpen);
  useEffect(() => {
    if (open) setDraft((d) => ({ ...d, w: String(Math.round(w)), h: String(Math.round(h)) }));
  }, [open, w, h]);
  const ratio = w / Math.max(1, h);
  const nw = Math.round(Number(draft.w));
  const nh = Math.round(Number(draft.h));
  const valid = Number.isFinite(nw) && Number.isFinite(nh) && nw >= 1 && nh >= 1 && nw <= MAX_SIDE && nh <= MAX_SIDE;
  const field = (k: "w" | "h", label: string) => (
    <label className="flex flex-1 items-center gap-1.5 rounded-[9px] px-2" style={{ background: "var(--bg-subtle)" }}>
      <span className="text-[11px]" style={{ color: "var(--ink-tertiary)" }}>
        {label}
      </span>
      <input
        aria-label={label === "W" ? "宽度" : "高度"}
        inputMode="numeric"
        value={draft[k]}
        onChange={(e) => {
          const v = e.target.value.replace(/[^\d]/g, "").slice(0, 5);
          setDraft((d) => {
            if (!d.lock || !v) return { ...d, [k]: v };
            const n = Number(v);
            return k === "w" ? { ...d, w: v, h: String(Math.max(1, Math.round(n / ratio))) } : { ...d, h: v, w: String(Math.max(1, Math.round(n * ratio))) };
          });
        }}
        className="tp-tabular h-7 w-full min-w-0 border-0 bg-transparent text-[12px] outline-none"
        style={{ color: "var(--ink-primary)" }}
      />
    </label>
  );
  return (
    <div ref={anchorRef} className="relative shrink-0">
      <ToolButton label="调整尺寸" disabled={disabled} active={open} onClick={() => setOpen((v) => !v)}>
        <Scaling size={14} />
      </ToolButton>
      {open ? (
        <EditorShellPopover role="dialog" popoverRef={popRef} className="w-[240px] rounded-[12px] p-2.5" style={POPOVER_STYLE}>
          <div className="flex gap-1.5">
            {field("w", "W")}
            {field("h", "H")}
          </div>
          <label className="mt-2 flex items-center gap-1.5 text-[12px]" style={{ color: "var(--ink-secondary)" }}>
            <input type="checkbox" checked={draft.lock} onChange={(e) => setDraft((d) => ({ ...d, lock: e.target.checked }))} />
            保持比例
          </label>
          <button
            type="button"
            disabled={!valid}
            onClick={() => {
              setOpen(false);
              onResize(nw, nh);
            }}
            className="tp-press mt-2 h-7 w-full rounded-[999px] border-0 text-[12px] font-medium disabled:opacity-40"
            style={{ background: "var(--accent)", color: "var(--accent-ink)" }}
          >
            应用
          </button>
        </EditorShellPopover>
      ) : null}
    </div>
  );
}
