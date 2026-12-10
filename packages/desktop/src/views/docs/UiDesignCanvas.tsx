/**
 * Design doc editor (Track 5). Vector scenes are canonical JSONL in `doc.content` (@3pace/canvas-core): a
 * Figma-style three-column workspace — collapsible page / layer tree, infinite konva canvas with rulers + smart
 * guides, 260px inspector — inside the 44px Swiss EditorShell (tools portal into the single bar, history goes to
 * the shell). AI works on structured JSON via design_apply_ops and is reviewed Before / After per artboard.
 * Legacy HTML designs are never parsed or rewritten: they open read-only in a script-less sandbox.
 */
import { isLegacyHtmlDesign, isUntouchedStarterHtml, childrenOf, newId, topFrameOf, type DesignScene } from "@3pace/canvas-core";
import type { DesignTool } from "@3pace/canvas-core/render";
import type { DocItem } from "@3pace/shared";
import {
  ArrowUpRight,
  Brush,
  Circle,
  Eye,
  Frame,
  Hand,
  ImagePlus,
  Lasso,
  Maximize,
  Minus,
  MousePointer2,
  PanelLeft,
  PanelRight,
  PenTool,
  Square,
  Type,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { desktopApi } from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
import { AiAskPopover } from "./design/AiAskPopover.tsx";
import { loadSystemFonts, FALLBACK_FONTS } from "./design/designApi.ts";
import { buildDesignCapsule } from "./design/designCapsule.ts";
import { designReviewModel } from "./design/designReview.ts";
import { DesignReviewLayer } from "./design/DesignReviewLayer.tsx";
import { useReviewAutoOpen } from "./design/useReviewAutoOpen.ts";
import { fitDesignPanels, useElementWidth, type DesignPanel } from "./design/panelFit.ts";
import { DesignSession, openDesignContent } from "./design/designSession.ts";
import { ExportMenu, Notice, ToolButton, ToolDivider } from "./design/DesignToolbarParts.tsx";
import { SyncConflictBar, useDesignSync } from "./design/useDesignSync.tsx";
import { blobToBase64, downloadBlob, exportRaster, exportSvg, safeFileBase } from "./design/exportDesign.ts";
import { isLosslessWebp } from "./design/imageModel.ts";
import { Inspector, INSPECTOR_WIDTH, type ExportFormat } from "./design/Inspector.tsx";
import { LayerTree } from "./design/LayerTree.tsx";
import { LegacyHtmlDesignView } from "./design/LegacyHtmlDesignView.tsx";
import { useDesignAssets } from "./design/useDesignAssets.ts";
import { useDesignWorkspace } from "./design/useDesignWorkspace.tsx";
import { EditorShellToolbar, useEditorShellHistory, useInEditorShell } from "./shell/editorShellBridge.tsx";
import { useHeadVersionId } from "./shell/headVersion.ts";

const IMAGE_MAX_BYTES = 16 * 1024 * 1024;

export function UiDesignCanvas({ doc, readOnly = false }: { doc: DocItem; readOnly?: boolean }) {
  const legacy = isLegacyHtmlDesign(doc.content) && !isUntouchedStarterHtml(doc.content);
  if (legacy) return <LegacyHtmlDesignView doc={doc} html={doc.content ?? ""} readOnly={readOnly} />;
  return <DesignEditor key={doc.id} doc={doc} readOnly={readOnly} />;
}

const TOOLS: Array<{ tool: DesignTool; label: string; key: string; icon: React.ReactNode }> = [
  { tool: "select", label: "选择", key: "V", icon: <MousePointer2 size={14} /> },
  { tool: "hand", label: "抓手", key: "H", icon: <Hand size={14} /> },
  { tool: "frame", label: "画板", key: "F", icon: <Frame size={14} /> },
  { tool: "rect", label: "矩形", key: "R", icon: <Square size={14} /> },
  { tool: "ellipse", label: "椭圆", key: "O", icon: <Circle size={14} /> },
  { tool: "line", label: "直线", key: "L", icon: <Minus size={14} /> },
  { tool: "arrow", label: "箭头", key: "⇧L", icon: <ArrowUpRight size={14} /> },
  { tool: "pen", label: "钢笔", key: "P", icon: <PenTool size={14} /> },
  { tool: "text", label: "文字", key: "T", icon: <Type size={14} /> },
  { tool: "brush", label: "画笔", key: "B", icon: <Brush size={14} /> },
  { tool: "mask-brush", label: "画笔选区（给 AI）", key: "⇧B", icon: <Lasso size={14} /> },
];

function DesignEditor({ doc, readOnly }: { doc: DocItem; readOnly: boolean }) {
  const app = useAppState();
  const inShell = useInEditorShell();
  const session = useMemo(() => {
    const opened = openDesignContent(doc.content);
    // a converted (empty / untouched starter) body is only written on the first real edit
    return new DesignSession(opened.kind === "scene" ? opened.scene : openDesignContentFallback(), doc.content ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.id]);
  const head = useHeadVersionId(doc.id);
  const [layersWanted, setLayersWanted] = useState(true);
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
  const fileInput = useRef<HTMLInputElement | null>(null);

  const [sceneTick, setSceneTick] = useState(0);
  const wsRef = useRef<ReturnType<typeof useDesignWorkspace> | null>(null);
  // autosave against the editing base; AI / remote bodies are merged into the draft (conflicts keep the draft)
  const sync = useDesignSync({
    docId: doc.id,
    session,
    serverContent: doc.content,
    serverStamp: doc.docRev,
    readOnly,
    flash: (text) => wsRef.current?.flash(text),
    onSceneReplaced: () => {
      setSceneTick((t) => t + 1);
      wsRef.current?.refresh();
    },
  });
  const assets = useDesignAssets(useMemo(() => session.scene, [session, sceneTick])); // eslint-disable-line react-hooks/exhaustive-deps
  const ws = useDesignWorkspace({
    session,
    readOnly,
    urlFor: assets.urlFor,
    assetsVersion: assets.version,
    onChanged: () => {
      setSceneTick((t) => t + 1);
      sync.schedule();
    },
  });
  wsRef.current = ws;
  useEditorShellHistory({ ...ws.history, saving: sync.saving });

  useEffect(() => {
    void loadSystemFonts().then(setFonts);
  }, []);

  const review = useMemo(() => designReviewModel(app.snapshot.reviewDiffs, doc.id, doc.content ?? ""), [app.snapshot.reviewDiffs, doc.id, doc.content]);
  // a new AI proposal opens Before / After by default; closing sticks for that proposal
  const [reviewOpen, setReviewOpen] = useReviewAutoOpen(review?.review.id ?? null);
  useEffect(() => {
    ws.stageRef.current?.setHighlight(review?.changedNodeIds ?? []);
  }, [review, ws.stageRef, ws.version]);

  const onExport = useCallback(
    async (format: ExportFormat, frameId: string | null) => {
      const stage = ws.stageRef.current;
      const scene = session.scene;
      const target = frameId ?? (ws.selection[0] ? topFrameOf(scene, ws.selection[0]) : null);
      const base = safeFileBase(target ? `${doc.title}-${scene.nodes.get(target)?.name ?? ""}` : doc.title);
      try {
        if (format === "svg") {
          downloadBlob(await exportSvg(scene, target ? { frameId: target } : { pageId: ws.pageId ?? undefined }, assets.urlFor), `${base}.svg`);
          return;
        }
        const frame = target ?? (ws.pageId ? sortedFramesOf(scene, ws.pageId)[0] : null);
        if (!stage || !frame) {
          ws.flash("先选中一个画板再导出位图");
          return;
        }
        if (format === "webp") {
          // 「WebP · 无损」 is a promise: ship it only when the encoder really produced lossless VP8L, else lossless PNG
          const webp = await exportRaster(stage, frame, "image/webp", 2);
          if (isLosslessWebp(new Uint8Array(await webp.arrayBuffer()))) return downloadBlob(webp, `${base}.webp`);
          ws.flash("此环境无法生成无损 WebP，已改为导出无损 PNG");
          return downloadBlob(await exportRaster(stage, frame, "image/png", 2), `${base}.png`);
        }
        downloadBlob(await exportRaster(stage, frame, "image/png", 2), `${base}.png`);
      } catch (err) {
        ws.flash(`导出失败：${err instanceof Error ? err.message : "未知错误"}`);
      }
    },
    [assets.urlFor, doc.title, session, ws],
  );

  const insertImage = useCallback(
    async (file: File) => {
      if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) return ws.flash("仅支持 PNG / JPEG / WebP / GIF");
      if (file.size > IMAGE_MAX_BYTES) return ws.flash("图片超过 16MB");
      let w = 0;
      let h = 0;
      try {
        const bmp = await createImageBitmap(file);
        w = bmp.width;
        h = bmp.height;
        bmp.close();
      } catch {
        return ws.flash("无法读取这张图片");
      }
      // uploaded FOR this doc → the server records provenance (asset ACL for bots + design_apply_ops)
      const att = await desktopApi.uploadAttachment({ name: file.name.slice(0, 200) || "image", mimeType: file.type, sizeBytes: file.size, dataBase64: await blobToBase64(file), docId: doc.id });
      if (!att?.id) return ws.flash("图片上传失败");
      const assetId = newId("as");
      const scale = Math.min(1, 800 / Math.max(w, h));
      ws.applyOps([{ op: "add_asset", asset: { id: assetId, attachmentId: att.id, name: file.name.slice(0, 200) || "image", mime: file.type, w, h } }], { label: "插入图片" });
      ws.insertNode({ type: "image", name: file.name.slice(0, 200) || "图片", assetId, w: Math.round(w * scale), h: Math.round(h * scale), fills: [] }, "插入图片");
      setSceneTick((t) => t + 1);
    },
    [doc.id, ws],
  );

  const pageName = ws.pageId ? session.scene.pages.get(ws.pageId)?.name : null;
  return (
    <div ref={ws.rootRef} className="flex min-h-0 flex-1 flex-col" style={{ background: "var(--bg-canvas)" }}>
      <EditorShellToolbar>
        <div className="flex items-center gap-0.5" role="toolbar" aria-label="设计工具">
          <ToolButton label="图层" active={layersOpen} onClick={toggleLayers}>
            <PanelLeft size={14} />
          </ToolButton>
          <ToolDivider />
          {TOOLS.map((t) => (
            <ToolButton key={t.tool} label={t.label} shortcut={t.key} active={ws.tool === t.tool} disabled={readOnly && t.tool !== "select" && t.tool !== "hand"} onClick={() => ws.setTool(t.tool)}>
              {t.icon}
            </ToolButton>
          ))}
          <ToolButton label="插入图片" disabled={readOnly} onClick={() => fileInput.current?.click()}>
            <ImagePlus size={14} />
          </ToolButton>
          <input
            ref={fileInput}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void insertImage(f);
            }}
          />
          <ToolDivider />
          <ToolButton label="适应画布" shortcut="⇧1" onClick={() => ws.stageRef.current?.fit("page")}>
            <Maximize size={14} />
          </ToolButton>
        </div>
        <div className="flex items-center gap-1.5">
          {pageName ? (
            <span className="max-w-[140px] truncate text-[11px]" style={{ color: "var(--ink-tertiary)" }}>
              {pageName}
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
          {!inShell ? (
            <AiAskPopover
              flash={ws.flash}
              disabled={readOnly}
              buildCapsule={() => buildDesignCapsule({ doc, scene: session.scene, pageId: ws.pageId, selection: ws.selection, headVersionId: head })}
            />
          ) : null}
          <ExportMenu onExport={(f) => void onExport(f, null)} />
          <ToolButton label="检查器" active={inspectorOpen} onClick={toggleInspector}>
            <PanelRight size={14} />
          </ToolButton>
        </div>
      </EditorShellToolbar>
      <div ref={bodyRef} className="relative flex min-h-0 flex-1">
        {layersOpen ? (
          <aside aria-label="页面与图层" className="w-[240px] shrink-0" style={{ borderRight: "0.5px solid var(--edge-hairline)" }}>
            <LayerTree
              scene={session.scene}
              pageId={ws.pageId}
              selection={ws.selection}
              collapsed={collapsed}
              onSelect={ws.select}
              onToggleCollapse={(id) => setCollapsed((c) => toggle(c, id))}
              onOps={(ops, meta) => void ws.applyOps(ops, meta)}
              onPage={(id) => {
                ws.setPageId(id);
                ws.setSelection([]);
              }}
              readOnly={readOnly}
            />
          </aside>
        ) : null}
        <div className="relative min-h-0 min-w-0 flex-1">
          <div ref={ws.containerRef} tabIndex={0} aria-label="设计画布" className="absolute inset-0 outline-none" style={{ background: "var(--bg-subtle)" }} />
          {ws.textOverlay}
          <Notice text={ws.notice} />
          <SyncConflictBar conflict={sync.conflict} onResolve={sync.resolve} />
        </div>
        {inspectorOpen ? (
          <aside aria-label="检查器" className="shrink-0 overflow-y-auto" style={{ width: INSPECTOR_WIDTH, borderLeft: "0.5px solid var(--edge-hairline)", background: "var(--bg-panel)" }}>
            <Inspector scene={session.scene} selection={ws.selection} onOps={(ops, meta) => void ws.applyOps(ops, meta)} readOnly={readOnly} fonts={fonts} onExport={(f, frameId) => void onExport(f, frameId)} />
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

function openDesignContentFallback() {
  const opened = openDesignContent("");
  if (opened.kind !== "scene") throw new Error("empty design must open as a scene");
  return opened.scene;
}

/** Top-level artboards of a page, bottom-most first. */
function sortedFramesOf(scene: DesignScene, pageId: string): string[] {
  return childrenOf(scene, pageId)
    .filter((n) => n.type === "frame")
    .map((n) => n.id);
}

function toggle(set: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(set);
  if (!next.delete(id)) next.add(id);
  return next;
}
