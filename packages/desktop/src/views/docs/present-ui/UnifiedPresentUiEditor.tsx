/**
 * Unified Presentation + UI Design Editor (`UnifiedPresentUiEditor`).
 *
 * Combines `SlideEditorRoot` (PPT · 16:9 slides, thumbnail rail, speaker notes, presenter mode, PPTX/PDF export)
 * and `UiDesignCanvas` (Figma · multi-artboard desktop/tablet/mobile/slide frames, layer tree, inspector, SVG/PNG export)
 * into ONE cohesive multi-artboard studio without double-portaling into `EditorShellToolbar`.
 *
 * Cross-mode switching projects the live scene non-destructively so `doc.slides` and `doc.content` are never overwritten.
 */
import { newId } from "@3pace/canvas-core";
import { docContentFingerprint, type DocItem } from "@3pace/shared";
import { LayoutGrid, Lock, Monitor, Plus, Presentation, Smartphone } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAppState } from "../../../state/AppStateContext.tsx";
import { saveDesignContent } from "../design/designApi.ts";
import { saveSlideContent } from "../slide/slideApi.ts";
import { SlideEditorRoot } from "../slide/SlideEditorRoot.tsx";
import { UiDesignCanvas } from "../UiDesignCanvas.tsx";
import {
  QUICK_ARTBOARD_META,
  appendArtboardToDesignContent,
  appendSlideToDeckContent,
  projectDesignDocToSlide,
  projectSlideDocToDesign,
  summarizePresentUiDoc,
  type CompanionArtboardSpec,
  type PresentUiMode,
  type QuickArtboardPreset,
} from "./presentUiBridge.ts";

function defaultModeFor(doc: DocItem): PresentUiMode {
  return doc.kind === "design" ? "design" : "slide";
}

export function UnifiedPresentUiEditor({ doc, readOnly = false }: { doc: DocItem; readOnly?: boolean }) {
  const app = useAppState();
  const [mode, setMode] = useState<PresentUiMode>(() => defaultModeFor(doc));
  const [companionArtboards, setCompanionArtboards] = useState<CompanionArtboardSpec[]>([]);
  const [busyPreset, setBusyPreset] = useState<QuickArtboardPreset | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimer = useRef<number | null>(null);

  // Reset active mode & companion artboards cleanly when switching documents
  useEffect(() => {
    setMode(defaultModeFor(doc));
    setCompanionArtboards([]);
    setNotice(null);
  }, [doc.id, doc.kind]);

  useEffect(() => {
    return () => {
      if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
    };
  }, []);

  const flashNotice = useCallback((text: string) => {
    setNotice(text);
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(null), 2600);
  }, []);

  const nativeMode: PresentUiMode = defaultModeFor(doc);
  const isCrossMode = mode !== nativeMode;

  // Live non-destructive cross-mode projection (computed only when viewing the companion mode)
  const projectedToDesign = useMemo(() => {
    if (doc.kind !== "slide" || mode !== "design") return null;
    return projectSlideDocToDesign(doc, companionArtboards);
  }, [doc, mode, companionArtboards]);

  const projectedToSlide = useMemo(() => {
    if (doc.kind !== "design" || mode !== "slide") return null;
    return projectDesignDocToSlide(doc);
  }, [doc, mode]);

  const counts = useMemo(
    () => summarizePresentUiDoc(doc, companionArtboards.length),
    [doc, companionArtboards.length],
  );

  const handleQuickAdd = useCallback(
    async (preset: QuickArtboardPreset) => {
      if (busyPreset) return;
      const spec = QUICK_ARTBOARD_META[preset];

      // Case 1: Native `design` doc — insert a real frame (16:9 slide / Desktop / iPhone) into the vector scene
      if (doc.kind === "design") {
        if (readOnly) {
          flashNotice("当前为只读模式");
          return;
        }
        setBusyPreset(preset);
        try {
          const next = appendArtboardToDesignContent(doc.content, preset);
          if (!next.ok) {
            flashNotice(next.error);
            return;
          }
          const fp = docContentFingerprint(doc.content ?? "");
          const saved = await saveDesignContent(doc.id, next.content, fp);
          if (saved.kind === "error") {
            flashNotice(saved.error);
            return;
          }
          await app.refreshSnapshot();
          if (preset !== "slide-16x9" && mode !== "design") {
            setMode("design");
          }
          flashNotice(`已添加 ${spec.label} 画板`);
        } finally {
          setBusyPreset(null);
        }
        return;
      }

      // Case 2: Native `slide` doc + 16:9 slide — append a real slide to the deck
      if (preset === "slide-16x9") {
        if (readOnly) {
          flashNotice("当前为只读模式");
          return;
        }
        setBusyPreset(preset);
        try {
          const next = appendSlideToDeckContent(doc);
          if (!next.ok) {
            flashNotice(next.error);
            return;
          }
          const fp = docContentFingerprint(doc.content ?? "");
          const saved = await saveSlideContent(doc.id, next.content, fp);
          if (saved.kind === "error") {
            flashNotice(saved.error);
            return;
          }
          await app.refreshSnapshot();
          if (mode !== "slide") setMode("slide");
          flashNotice(`已添加第 ${next.totalSlides} 页 16:9 演示页`);
        } finally {
          setBusyPreset(null);
        }
        return;
      }

      // Case 3: Native `slide` doc + UI artboard (Desktop / iPhone) — add to companion UI canvas without touching `doc.slides`
      const nextIndex = companionArtboards.length + 1;
      const item: CompanionArtboardSpec = {
        id: newId("nd"),
        preset,
        name: `${spec.defaultName} #${nextIndex}`,
      };
      setCompanionArtboards((prev) => [...prev, item]);
      if (mode !== "design") setMode("design");
      flashNotice(`已在 UI 画布添加 ${spec.label} 伴生画板`);
    },
    [app, busyPreset, companionArtboards.length, doc, flashNotice, mode, readOnly],
  );

  // Stable key for native mode; revision-keyed for companion projection so newly added artboards appear immediately
  const companionDesignKey = `pui-design:${doc.id}:${doc.docRev ?? 0}:${companionArtboards.length}`;
  const companionSlideKey = `pui-slide:${doc.id}:${doc.docRev ?? 0}`;

  return (
    <div
      data-unified-present-ui
      data-present-ui-mode={mode}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      style={{ background: "var(--bg-canvas)" }}
    >
      {/* Active workspace: mounts ONLY ONE child editor at a time so EditorShellToolbar has zero portal collisions */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {mode === "slide" ? (
          doc.kind === "slide" ? (
            <SlideEditorRoot key={`native-slide:${doc.id}`} doc={doc} readOnly={readOnly} />
          ) : (
            <SlideEditorRoot
              key={companionSlideKey}
              doc={projectedToSlide?.doc ?? doc}
              readOnly
            />
          )
        ) : doc.kind === "design" ? (
          <UiDesignCanvas key={`native-design:${doc.id}`} doc={doc} readOnly={readOnly} />
        ) : (
          <UiDesignCanvas
            key={companionDesignKey}
            doc={projectedToDesign?.doc ?? doc}
            readOnly
          />
        )}
      </div>

      {/* Minimal 36px bottom studio bar: mode switcher + unified multi-artboard quick-add */}
      <footer
        data-unified-present-ui-bar
        className="flex h-9 shrink-0 items-center justify-between gap-2 px-3 select-none"
        style={{
          background: "var(--bg-panel)",
          borderTop: "0.5px solid var(--edge-hairline)",
          color: "var(--ink-secondary)",
        }}
      >
        {/* Left: Mode switcher + companion protection indicator */}
        <div className="flex min-w-0 items-center gap-2">
          <div
            role="tablist"
            aria-label="工作区模式"
            className="inline-flex items-center rounded-[999px] p-0.5"
            style={{
              background: "var(--bg-subtle)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === "slide"}
              onClick={() => setMode("slide")}
              className="tp-press inline-flex h-[24px] items-center gap-1.5 rounded-[999px] px-2.5 text-[11.5px] font-medium transition-colors"
              style={
                mode === "slide"
                  ? {
                      background: "var(--bg-elevated)",
                      color: "var(--ink-primary)",
                      border: "0.5px solid var(--edge-strong)",
                      boxShadow: "var(--shadow-xs)",
                    }
                  : {
                      background: "transparent",
                      color: "var(--ink-tertiary)",
                      border: "0.5px solid transparent",
                    }
              }
            >
              <Presentation size={12} />
              <span>演示文稿 (PPT)</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "design"}
              onClick={() => setMode("design")}
              className="tp-press inline-flex h-[24px] items-center gap-1.5 rounded-[999px] px-2.5 text-[11.5px] font-medium transition-colors"
              style={
                mode === "design"
                  ? {
                      background: "var(--bg-elevated)",
                      color: "var(--ink-primary)",
                      border: "0.5px solid var(--edge-strong)",
                      boxShadow: "var(--shadow-xs)",
                    }
                  : {
                      background: "transparent",
                      color: "var(--ink-tertiary)",
                      border: "0.5px solid transparent",
                    }
              }
            >
              <LayoutGrid size={12} />
              <span>UI 画布 (Figma)</span>
            </button>
          </div>

          {isCrossMode ? (
            <span
              className="hidden items-center gap-1 rounded-[999px] px-2 py-0.5 text-[11px] sm:inline-flex"
              style={{
                background: "var(--bg-subtle)",
                color: "var(--ink-tertiary)",
                border: "0.5px solid var(--edge-hairline)",
              }}
              title="跨模式实时投影视图：原稿数据受保护，切回原模式可继续完整编辑"
            >
              <Lock size={10} />
              <span>实时投影 · 原稿受保护</span>
            </span>
          ) : null}

          {notice ? (
            <span
              role="status"
              className="truncate text-[11px] font-medium"
              style={{ color: "var(--ink-primary)" }}
            >
              {notice}
            </span>
          ) : null}
        </div>

        {/* Right: Quick-add unified artboard pills + tabular status count */}
        <div className="flex shrink-0 items-center gap-1.5">
          <div className="hidden items-center gap-1 md:flex" role="group" aria-label="快速新建画板">
            <button
              type="button"
              disabled={busyPreset !== null || (readOnly && doc.kind === "slide")}
              onClick={() => void handleQuickAdd("slide-16x9")}
              className="tp-press inline-flex h-[24px] items-center gap-1 rounded-[7px] px-2 text-[11px] font-medium transition-colors disabled:opacity-45"
              style={{
                background: "var(--bg-elevated)",
                color: "var(--ink-secondary)",
                border: "0.5px solid var(--edge-hairline)",
              }}
              title="新建 16:9 演示页 (1920×1080)"
            >
              <Plus size={11} />
              <span>16:9 演示页</span>
            </button>
            <button
              type="button"
              disabled={busyPreset !== null || (readOnly && doc.kind === "design")}
              onClick={() => void handleQuickAdd("desktop-1440")}
              className="tp-press inline-flex h-[24px] items-center gap-1 rounded-[7px] px-2 text-[11px] font-medium transition-colors disabled:opacity-45"
              style={{
                background: "var(--bg-elevated)",
                color: "var(--ink-secondary)",
                border: "0.5px solid var(--edge-hairline)",
              }}
              title="新建 Desktop UI 画板 (1440×900)"
            >
              <Monitor size={11} />
              <span>Desktop UI</span>
            </button>
            <button
              type="button"
              disabled={busyPreset !== null || (readOnly && doc.kind === "design")}
              onClick={() => void handleQuickAdd("mobile-390")}
              className="tp-press inline-flex h-[24px] items-center gap-1 rounded-[7px] px-2 text-[11px] font-medium transition-colors disabled:opacity-45"
              style={{
                background: "var(--bg-elevated)",
                color: "var(--ink-secondary)",
                border: "0.5px solid var(--edge-hairline)",
              }}
              title="新建 iPhone UI 画板 (390×844)"
            >
              <Smartphone size={11} />
              <span>iPhone UI</span>
            </button>
          </div>

          <span
            className="tp-tabular text-[11px]"
            style={{ color: "var(--ink-tertiary)" }}
            data-present-ui-count
          >
            {mode === "slide"
              ? `${counts.slideCount} 页`
              : `${counts.artboardCount} 画板`}
          </span>
        </div>
      </footer>
    </div>
  );
}
