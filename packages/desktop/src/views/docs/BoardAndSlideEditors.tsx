import type { DocItem, SlidePage } from "@3pace/shared";
import { Button, cn } from "@3pace/ui";
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Code2,
  Copy,
  FileDown,
  LayoutTemplate,
  Loader2,
  Play,
  Plus,
  Redo2,
  StickyNote,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAppState } from "../../state/AppStateContext.tsx";
import { buildSlidesPrintHtml, exportHtmlAsVectorPdf } from "./docTemplates.ts";

const FALLBACK_SLIDES: SlidePage[] = [
  {
    id: "s1",
    title: "未命名幻灯片",
    subtitle: "点击编辑副标题",
    bullets: ["核心要点一：清晰阐述关键结论", "核心要点二：以数据与案例支撑观点"],
    notes: "",
  },
];

type SlideEditorMode = "visual" | "source";
type SourceFormat = "json" | "html";

function escapeHtmlText(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function slidesToSemanticHtml(slides: SlidePage[]): string {
  return slides
    .map((sl, idx) => {
      const bulletsHtml = (sl.bullets ?? [])
        .map((b) => `    <li>${escapeHtmlText(b)}</li>`)
        .join("\n");
      const notesAttr = sl.notes ? ` data-notes="${escapeHtmlText(sl.notes)}"` : "";
      return `<section class="tp-slide" data-id="${escapeHtmlText(sl.id || `s-${idx + 1}`)}"${notesAttr}>
  <h1>${escapeHtmlText(sl.title || "")}</h1>
  <p class="subtitle">${escapeHtmlText(sl.subtitle ?? "")}</p>
  <ul>
${bulletsHtml}
  </ul>
</section>`;
    })
    .join("\n\n");
}

function parseSemanticHtmlToSlides(html: string): SlidePage[] | null {
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, "text/html");
    const sections = Array.from(doc.querySelectorAll("section"));
    if (sections.length === 0) return null;
    return sections.map((sec, idx) => {
      const h1 = sec.querySelector("h1, h2");
      const sub = sec.querySelector(".subtitle, p");
      const lis = Array.from(sec.querySelectorAll("li")).map((li) => li.textContent ?? "");
      return {
        id: sec.getAttribute("data-id") || `sl-${idx + 1}`,
        title: (h1?.textContent ?? "").trim() || `幻灯片 ${idx + 1}`,
        subtitle: (sub?.textContent ?? "").trim(),
        bullets: lis.length > 0 ? lis : [""],
        notes: sec.getAttribute("data-notes") ?? "",
      };
    });
  } catch {
    return null;
  }
}

export function SlideEditor({ doc, readOnly = false }: { doc: DocItem; readOnly?: boolean }) {
  const { theme, updateDocOptimistic, setDocsSelectionLabel } = useAppState();
  const isDark = theme === "dark";
  const initialSlides = doc.slides && doc.slides.length > 0 ? doc.slides : FALLBACK_SLIDES;
  const initialCustomHtml =
    typeof doc.content === "string" && /<section[\s>]/i.test(doc.content) ? doc.content : null;

  const [slides, setSlides] = useState<SlidePage[]>(initialSlides);
  const [customHtml, setCustomHtml] = useState<string | null>(initialCustomHtml);
  const [idx, setIdx] = useState(0);
  const [editorMode, setEditorMode] = useState<SlideEditorMode>("visual");
  const [sourceFormat, setSourceFormat] = useState<SourceFormat>("json");
  const [sourceDraft, setSourceDraft] = useState<string>(() => JSON.stringify(initialSlides, null, 2));
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [presenting, setPresenting] = useState(false);
  const [showPresentNotes, setShowPresentNotes] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [exportNotice, setExportNotice] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const [saveStatus, setSaveStatus] = useState<"saved" | "saving">("saved");
  const [historyState, setHistoryState] = useState<{ past: SlidePage[][]; future: SlidePage[][] }>({
    past: [],
    future: [],
  });

  const slidesRef = useRef<SlidePage[]>(slides);
  slidesRef.current = slides;
  const customHtmlRef = useRef<string | null>(customHtml);
  customHtmlRef.current = customHtml;
  const docIdRef = useRef(doc.id);
  const prevReadOnlyRef = useRef(readOnly);
  const saveTimerRef = useRef<number | null>(null);
  const dirtyRef = useRef(false);

  const flushSave = useCallback(
    (targetDocId: string, payload: SlidePage[], customContent?: string) => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      dirtyRef.current = false;
      void updateDocOptimistic(
        targetDocId,
        customContent !== undefined ? { slides: payload, content: customContent } : { slides: payload },
      );
      setSaveStatus("saved");
    },
    [updateDocOptimistic],
  );

  // Sync incoming slides cleanly on doc switch or external updates
  useEffect(() => {
    const incoming = doc.slides && doc.slides.length > 0 ? doc.slides : FALLBACK_SLIDES;
    if (docIdRef.current !== doc.id) {
      if (dirtyRef.current && !prevReadOnlyRef.current) {
        flushSave(docIdRef.current, slidesRef.current);
      } else if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
        dirtyRef.current = false;
      }
      docIdRef.current = doc.id;
      prevReadOnlyRef.current = readOnly;
      const nextCustomHtml =
        typeof doc.content === "string" && /<section[\s>]/i.test(doc.content) ? doc.content : null;
      setSlides(incoming);
      setCustomHtml(nextCustomHtml);
      setIdx(0);
      setPresenting(false);
      setExportNotice(null);
      setSourceError(null);
      setHistoryState({ past: [], future: [] });
      setSaveStatus("saved");
      setSourceDraft(
        sourceFormat === "json"
          ? JSON.stringify(incoming, null, 2)
          : nextCustomHtml ?? slidesToSemanticHtml(incoming),
      );
      return;
    }
    if (readOnly && !prevReadOnlyRef.current && dirtyRef.current) {
      flushSave(docIdRef.current, slidesRef.current);
    }
    prevReadOnlyRef.current = readOnly;
    if (!dirtyRef.current && saveTimerRef.current === null) {
      setSlides(incoming);
      setIdx((prev) => (prev >= incoming.length ? 0 : prev));
    }
  }, [doc.id, doc.slides, flushSave, readOnly, sourceFormat]);

  useEffect(() => {
    return () => {
      if (dirtyRef.current && !prevReadOnlyRef.current) {
        flushSave(docIdRef.current, slidesRef.current);
      } else if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
  }, [flushSave]);

  const safeIdx = Math.min(idx, Math.max(0, slides.length - 1));
  const current = slides[safeIdx] ?? slides[0]!;

  useEffect(() => {
    setDocsSelectionLabel(`第 ${safeIdx + 1} / ${slides.length} 页`);
  }, [safeIdx, slides.length, setDocsSelectionLabel]);

  // Keep sourceDraft refreshed when switching into source mode or changing format, preserving custom HTML
  useEffect(() => {
    if (editorMode === "source") {
      setSourceError(null);
      setSourceDraft(
        sourceFormat === "json"
          ? JSON.stringify(slidesRef.current, null, 2)
          : customHtmlRef.current ?? slidesToSemanticHtml(slidesRef.current),
      );
    }
  }, [editorMode, sourceFormat]);

  // Keyboard navigation during full-screen presentation
  useEffect(() => {
    if (!presenting) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setPresenting(false);
      } else if (e.key === "ArrowRight" || e.key === "ArrowDown" || e.key === " ") {
        e.preventDefault();
        setIdx((prev) => Math.min(slidesRef.current.length - 1, prev + 1));
      } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
        e.preventDefault();
        setIdx((prev) => Math.max(0, prev - 1));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [presenting]);

  const scheduleSaveSlides = useCallback(
    (nextSlides: SlidePage[], immediate = false, customContent?: string, recordHistory = true) => {
      if (readOnly) return;
      if (recordHistory) {
        const prevSnapshot = slidesRef.current;
        setHistoryState((h) => ({
          past: [...h.past.slice(-39), prevSnapshot],
          future: [],
        }));
      }
      if (customContent !== undefined) {
        setCustomHtml(customContent);
        customHtmlRef.current = customContent;
      }
      setSlides(nextSlides);
      slidesRef.current = nextSlides;
      if (immediate) {
        flushSave(doc.id, nextSlides, customContent);
        return;
      }
      dirtyRef.current = true;
      setSaveStatus("saving");
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
      const targetDocId = doc.id;
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        dirtyRef.current = false;
        void updateDocOptimistic(
          targetDocId,
          customContent !== undefined ? { slides: slidesRef.current, content: customContent } : { slides: slidesRef.current },
        );
        setSaveStatus("saved");
      }, 240);
    },
    [doc.id, flushSave, readOnly, updateDocOptimistic],
  );

  const handleUndo = useCallback(() => {
    if (readOnly) return;
    setHistoryState((h) => {
      if (h.past.length === 0) return h;
      const prev = h.past[h.past.length - 1]!;
      const cur = slidesRef.current;
      scheduleSaveSlides(prev, false, undefined, false);
      return { past: h.past.slice(0, -1), future: [cur, ...h.future.slice(0, 39)] };
    });
  }, [readOnly, scheduleSaveSlides]);

  const handleRedo = useCallback(() => {
    if (readOnly) return;
    setHistoryState((h) => {
      if (h.future.length === 0) return h;
      const next = h.future[0]!;
      const cur = slidesRef.current;
      scheduleSaveSlides(next, false, undefined, false);
      return { past: [...h.past.slice(-39), cur], future: h.future.slice(1) };
    });
  }, [readOnly, scheduleSaveSlides]);

  const patchSlide = (patch: Partial<SlidePage>) => {
    if (readOnly) return;
    const nextSlides = slidesRef.current.map((s, i) => (i === safeIdx ? { ...s, ...patch } : s));
    scheduleSaveSlides(nextSlides);
  };

  const handleAddSlide = () => {
    if (readOnly) return;
    const next: SlidePage = {
      id: `sl-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      title: `新幻灯片 ${slidesRef.current.length + 1}`,
      subtitle: "点击编辑副标题",
      bullets: ["核心结论一", "核心结论二"],
      notes: "",
    };
    const updated = [...slidesRef.current];
    updated.splice(safeIdx + 1, 0, next);
    scheduleSaveSlides(updated, true);
    setIdx(safeIdx + 1);
  };

  const handleDuplicateSlide = (targetIdx: number) => {
    if (readOnly) return;
    const target = slidesRef.current[targetIdx];
    if (!target) return;
    const copy: SlidePage = {
      ...target,
      id: `sl-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      title: `${target.title} (副本)`,
      bullets: [...target.bullets],
    };
    const updated = [...slidesRef.current];
    updated.splice(targetIdx + 1, 0, copy);
    scheduleSaveSlides(updated, true);
    setIdx(targetIdx + 1);
  };

  const handleMoveSlide = (targetIdx: number, delta: -1 | 1) => {
    if (readOnly) return;
    const dest = targetIdx + delta;
    if (dest < 0 || dest >= slidesRef.current.length) return;
    const updated = [...slidesRef.current];
    const [moved] = updated.splice(targetIdx, 1);
    if (!moved) return;
    updated.splice(dest, 0, moved);
    scheduleSaveSlides(updated, true);
    if (safeIdx === targetIdx) setIdx(dest);
    else if (safeIdx === dest) setIdx(targetIdx);
  };

  const handleDeleteSlide = (targetIdx: number) => {
    if (readOnly || slidesRef.current.length <= 1) return;
    const updated = slidesRef.current.filter((_, i) => i !== targetIdx);
    scheduleSaveSlides(updated, true);
    setIdx((prev) => Math.max(0, Math.min(prev, updated.length - 1)));
  };

  const handleSourceChange = (raw: string) => {
    setSourceDraft(raw);
    if (readOnly) return;
    if (sourceFormat === "json") {
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (!Array.isArray(parsed) || parsed.length === 0) {
          setSourceError("JSON 必须为非空幻灯片数组");
          return;
        }
        const normalized: SlidePage[] = parsed.map((item, i) => {
          const obj = (item && typeof item === "object" ? item : {}) as Partial<SlidePage>;
          return {
            id: typeof obj.id === "string" && obj.id ? obj.id : `sl-${i + 1}`,
            title: typeof obj.title === "string" ? obj.title : `幻灯片 ${i + 1}`,
            subtitle: typeof obj.subtitle === "string" ? obj.subtitle : "",
            bullets: Array.isArray(obj.bullets) ? obj.bullets.map((b) => String(b)) : [],
            notes: typeof obj.notes === "string" ? obj.notes : "",
          };
        });
        setSourceError(null);
        scheduleSaveSlides(normalized);
      } catch (err) {
        setSourceError(err instanceof Error ? err.message : "JSON 语法错误");
      }
    } else {
      const parsedSlides = parseSemanticHtmlToSlides(raw);
      if (!parsedSlides || parsedSlides.length === 0) {
        setSourceError("HTML 中需包含至少一个 <section> 幻灯片节点");
        return;
      }
      setSourceError(null);
      scheduleSaveSlides(parsedSlides, false, raw);
    }
  };

  const handleExportPdf = async () => {
    if (exportingPdf) return;
    setExportingPdf(true);
    setExportNotice(null);
    try {
      const html = buildSlidesPrintHtml(doc.title, slidesRef.current);
      const res = await exportHtmlAsVectorPdf({
        docId: doc.id,
        html,
        landscape: true,
        filename: doc.title || "slides",
      });
      if (res.ok) {
        setExportNotice({
          tone: "ok",
          text: res.savedPath ? `已导出 16:9 PDF (${res.engine ?? "PDF"})` : "16:9 矢量 PDF 已生成并开始下载",
        });
      } else if (!res.canceled) {
        setExportNotice({ tone: "err", text: res.error || "导出 16:9 PDF 失败" });
      }
      window.setTimeout(() => setExportNotice(null), 3200);
    } finally {
      setExportingPdf(false);
    }
  };

  const progressPct = useMemo(
    () => (slides.length <= 1 ? 100 : ((safeIdx + 1) / slides.length) * 100),
    [safeIdx, slides.length],
  );

  return (
    <div className="flex flex-1 min-h-0 flex-col overflow-hidden" style={{ background: "var(--bg-canvas)" }}>
      {/* Top Toolbar */}
      <div
        className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-4 py-2"
        style={{ background: "var(--bg-panel)", borderBottom: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex items-center gap-2">
          <span className="tp-tabular text-[12px] font-medium" style={{ color: "var(--ink-secondary)" }}>
            共 {slides.length} 页 · 16:9
          </span>
          {!readOnly ? (
            <div className="flex items-center gap-1">
              <button
                type="button"
                title="撤销"
                disabled={historyState.past.length === 0}
                onClick={handleUndo}
                className="inline-flex h-7 w-7 items-center justify-center rounded-[7px] border-0 bg-transparent cursor-pointer disabled:opacity-35 hover:bg-[var(--bg-subtle)]"
                style={{ color: "var(--ink-secondary)" }}
              >
                <Undo2 size={13} />
              </button>
              <button
                type="button"
                title="重做"
                disabled={historyState.future.length === 0}
                onClick={handleRedo}
                className="inline-flex h-7 w-7 items-center justify-center rounded-[7px] border-0 bg-transparent cursor-pointer disabled:opacity-35 hover:bg-[var(--bg-subtle)]"
                style={{ color: "var(--ink-secondary)" }}
              >
                <Redo2 size={13} />
              </button>
              <span
                className="rounded-full px-2 py-0.5 text-[10.5px] font-medium"
                style={{
                  background: saveStatus === "saving" ? "rgba(37,99,235,0.12)" : "var(--bg-subtle)",
                  color: saveStatus === "saving" ? "#2563EB" : "var(--ink-muted)",
                }}
              >
                {saveStatus === "saving" ? "保存中…" : "已保存"}
              </span>
            </div>
          ) : null}
          {exportNotice ? (
            <span
              className="rounded-full px-2.5 py-0.5 text-[11px] font-medium"
              style={{
                background: exportNotice.tone === "ok" ? "rgba(16,185,129,0.14)" : "rgba(239,68,68,0.14)",
                color: exportNotice.tone === "ok" ? "#059669" : "#DC2626",
              }}
            >
              {exportNotice.text}
            </span>
          ) : null}
        </div>

        {/* Center Dual-View Segmented Switcher */}
        <div className="flex items-center gap-2">
          <div
            className="inline-flex items-center rounded-[9px] p-0.5"
            style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}
          >
            <button
              type="button"
              onClick={() => setEditorMode("visual")}
              className="inline-flex h-7 items-center gap-1.5 rounded-[7px] px-2.5 text-[12px] cursor-pointer border-0"
              style={{
                background: editorMode === "visual" ? "var(--bg-elevated)" : "transparent",
                color: editorMode === "visual" ? "var(--ink-primary)" : "var(--ink-tertiary)",
                fontWeight: editorMode === "visual" ? 600 : 450,
                boxShadow: editorMode === "visual" ? "0 1px 2px rgba(0,0,0,0.08)" : "none",
              }}
            >
              <LayoutTemplate size={13} />
              <span>可视化编辑</span>
            </button>
            <button
              type="button"
              onClick={() => setEditorMode("source")}
              className="inline-flex h-7 items-center gap-1.5 rounded-[7px] px-2.5 text-[12px] cursor-pointer border-0"
              style={{
                background: editorMode === "source" ? "var(--bg-elevated)" : "transparent",
                color: editorMode === "source" ? "var(--ink-primary)" : "var(--ink-tertiary)",
                fontWeight: editorMode === "source" ? 600 : 450,
                boxShadow: editorMode === "source" ? "0 1px 2px rgba(0,0,0,0.08)" : "none",
              }}
            >
              <Code2 size={13} />
              <span>源码双视图 (JSON/HTML)</span>
            </button>
          </div>

          {editorMode === "source" ? (
            <div
              className="inline-flex items-center rounded-[8px] p-0.5"
              style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}
            >
              {(["json", "html"] as const).map((fmt) => (
                <button
                  key={fmt}
                  type="button"
                  onClick={() => setSourceFormat(fmt)}
                  className="h-6 rounded-[6px] px-2 text-[11px] uppercase cursor-pointer border-0"
                  style={{
                    background: sourceFormat === fmt ? "var(--bg-elevated)" : "transparent",
                    color: sourceFormat === fmt ? "var(--ink-primary)" : "var(--ink-tertiary)",
                    fontWeight: sourceFormat === fmt ? 600 : 450,
                  }}
                >
                  {fmt}
                </button>
              ))}
            </div>
          ) : null}
        </div>

        {/* Right Primary CTAs: Export PDF + Present */}
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            disabled={exportingPdf}
            onClick={() => void handleExportPdf()}
          >
            {exportingPdf ? <Loader2 size={13} className="animate-spin" /> : <FileDown size={13} />}
            <span>{exportingPdf ? "导出中…" : "导出 16:9 矢量 PDF"}</span>
          </Button>
          <Button size="sm" variant="primary" onClick={() => setPresenting(true)}>
            <Play size={12.5} />
            <span>全屏放映</span>
          </Button>
        </div>
      </div>

      {/* Main Content: Left Filmstrip + Center Stage / Dual View */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        {/* Left Slide Filmstrip */}
        <div
          className="flex w-[204px] shrink-0 flex-col overflow-hidden"
          style={{ background: "var(--bg-panel)", borderRight: "0.5px solid var(--edge-hairline)" }}
        >
          <div
            className="flex h-9 shrink-0 items-center justify-between px-3"
            style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
          >
            <span className="text-[11px] font-semibold" style={{ color: "var(--ink-tertiary)" }}>
              幻灯片胶片
            </span>
            {!readOnly ? (
              <button
                type="button"
                onClick={handleAddSlide}
                className="tp-press inline-flex h-6 items-center gap-1 rounded-[6px] px-2 text-[11px] font-medium cursor-pointer border-0"
                style={{ background: "var(--bg-subtle)", color: "var(--ink-primary)" }}
              >
                <Plus size={11.5} /> 新建页
              </button>
            ) : null}
          </div>

          <div className="flex flex-1 flex-col gap-2 overflow-y-auto p-2.5">
            {slides.map((sl, i) => {
              const active = i === safeIdx;
              return (
                <div
                  key={sl.id}
                  onClick={() => setIdx(i)}
                  className="group relative flex flex-col gap-1.5 rounded-[10px] p-2 transition-all cursor-pointer"
                  style={{
                    background: active ? "var(--bg-elevated)" : "var(--bg-subtle)",
                    border: active ? "1.5px solid var(--ink-primary)" : "0.5px solid var(--edge-hairline)",
                  }}
                >
                  {/* 16:9 miniature card */}
                  <div
                    className="flex flex-col justify-between rounded-[6px] p-2"
                    style={{
                      aspectRatio: "16 / 9",
                      background: "var(--bg-canvas)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <div className="min-w-0">
                      <div className="line-clamp-2 text-[10.5px] font-semibold leading-tight" style={{ color: "var(--ink-primary)" }}>
                        {sl.title || `幻灯片 ${i + 1}`}
                      </div>
                      {sl.bullets[0] ? (
                        <div className="mt-1 line-clamp-1 text-[8.5px]" style={{ color: "var(--ink-tertiary)" }}>
                          • {sl.bullets[0]}
                        </div>
                      ) : null}
                    </div>
                    <div className="tp-tabular flex items-center justify-between text-[8.5px]" style={{ color: "var(--ink-muted)" }}>
                      <span>{String(i + 1).padStart(2, "0")}</span>
                      <span>{sl.bullets.filter((b) => b.trim()).length} 要点</span>
                    </div>
                  </div>

                  {/* Quick slide actions */}
                  {!readOnly ? (
                    <div className="flex items-center justify-between gap-0.5 pt-0.5">
                      <span className="tp-tabular text-[10px]" style={{ color: "var(--ink-muted)" }}>
                        #{i + 1}
                      </span>
                      <div className="flex items-center gap-0.5">
                        <button
                          type="button"
                          title="上移"
                          disabled={i === 0}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleMoveSlide(i, -1);
                          }}
                          className="inline-flex h-5 w-5 items-center justify-center rounded border-0 bg-transparent cursor-pointer disabled:opacity-30 hover:bg-[var(--bg-hover)]"
                          style={{ color: "var(--ink-secondary)" }}
                        >
                          <ArrowUp size={11} />
                        </button>
                        <button
                          type="button"
                          title="下移"
                          disabled={i === slides.length - 1}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleMoveSlide(i, 1);
                          }}
                          className="inline-flex h-5 w-5 items-center justify-center rounded border-0 bg-transparent cursor-pointer disabled:opacity-30 hover:bg-[var(--bg-hover)]"
                          style={{ color: "var(--ink-secondary)" }}
                        >
                          <ArrowDown size={11} />
                        </button>
                        <button
                          type="button"
                          title="复制页"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDuplicateSlide(i);
                          }}
                          className="inline-flex h-5 w-5 items-center justify-center rounded border-0 bg-transparent cursor-pointer hover:bg-[var(--bg-hover)]"
                          style={{ color: "var(--ink-secondary)" }}
                        >
                          <Copy size={11} />
                        </button>
                        <button
                          type="button"
                          title="删除页"
                          disabled={slides.length <= 1}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeleteSlide(i);
                          }}
                          className="inline-flex h-5 w-5 items-center justify-center rounded border-0 bg-transparent cursor-pointer disabled:opacity-30 hover:bg-[var(--bg-hover)]"
                          style={{ color: "var(--ink-tertiary)" }}
                        >
                          <Trash2 size={11} />
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>

        {/* Center Stage: Visual OR Programmable Dual-View */}
        {editorMode === "visual" ? (
          <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-6" style={{ background: "var(--bg-subtle)" }}>
            <div
              className="mx-auto flex w-full max-w-[780px] flex-col justify-between overflow-hidden rounded-[16px] p-10"
              style={{
                aspectRatio: "16 / 9",
                background: "var(--bg-canvas)",
                border: "0.5px solid var(--edge-strong)",
                boxShadow: "var(--shadow-popover)",
              }}
            >
              <div className="flex min-h-0 flex-1 flex-col">
                <input
                  type="text"
                  value={current.title}
                  readOnly={readOnly}
                  onChange={(e) => patchSlide({ title: e.target.value })}
                  placeholder="输入幻灯片主标题…"
                  className="w-full shrink-0 border-0 bg-transparent outline-none"
                  style={{ fontSize: 28, fontWeight: 700, letterSpacing: "-0.025em", color: "var(--ink-primary)" }}
                />
                <input
                  type="text"
                  value={current.subtitle ?? ""}
                  readOnly={readOnly}
                  onChange={(e) => patchSlide({ subtitle: e.target.value })}
                  placeholder={readOnly ? "" : "添加副标题或核心摘要…"}
                  className="mt-2 w-full shrink-0 border-0 bg-transparent outline-none"
                  style={{ fontSize: 15, color: "var(--ink-tertiary)" }}
                />
                <textarea
                  value={current.bullets.join("\n")}
                  readOnly={readOnly}
                  onChange={(e) => patchSlide({ bullets: e.target.value.split("\n") })}
                  placeholder={readOnly ? "" : "每行一条要点…"}
                  className="mt-5 min-h-[80px] w-full flex-1 resize-none overflow-y-auto border-0 bg-transparent outline-none"
                  style={{ fontSize: 15.5, lineHeight: 1.85, color: "var(--ink-secondary)" }}
                />
              </div>
              <div
                className="flex items-center justify-between pt-3"
                style={{ borderTop: "0.5px solid var(--edge-hairline)", fontSize: 11, color: "var(--ink-muted)" }}
              >
                <span>{readOnly ? "3pace Programmable Deck · 只读" : `${doc.title || "3pace Deck"} · 16:9`}</span>
                <span className="tp-tabular">
                  {safeIdx + 1} / {slides.length}
                </span>
              </div>
            </div>

            <div
              className="mx-auto w-full max-w-[780px] rounded-[12px] p-3.5"
              style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
            >
              <div className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold" style={{ color: "var(--ink-tertiary)" }}>
                <StickyNote size={12} />
                <span>演讲者备注 (Speaker Notes)</span>
              </div>
              <textarea
                rows={2}
                value={current.notes ?? ""}
                readOnly={readOnly}
                onChange={(e) => patchSlide({ notes: e.target.value })}
                placeholder={readOnly ? "无备注" : "记录本页讲解节奏与提示词…"}
                className="w-full resize-none border-0 bg-transparent outline-none"
                style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}
              />
            </div>
          </div>
        ) : (
          <div className="flex flex-1 min-h-0 overflow-hidden">
            {/* Left Source Editor */}
            <div
              className="flex w-1/2 min-h-0 flex-col"
              style={{ borderRight: "0.5px solid var(--edge-hairline)", background: "var(--bg-canvas)" }}
            >
              <div
                className="flex h-8 shrink-0 items-center justify-between px-3 text-[11px]"
                style={{ background: "var(--bg-panel)", borderBottom: "0.5px solid var(--edge-hairline)", color: "var(--ink-muted)" }}
              >
                <span>
                  {sourceFormat === "json"
                    ? "SlidePage[] JSON 源码（人与 AI 皆可直接编辑）"
                    : "语义化 HTML 源码（每页对应一个 <section class=\"tp-slide\">）"}
                </span>
                {sourceError ? (
                  <span className="rounded px-1.5 py-0.5 text-[10.5px] font-medium" style={{ background: "rgba(239,68,68,0.14)", color: "#EF4444" }}>
                    {sourceError}
                  </span>
                ) : (
                  <span style={{ color: "#10B981" }}>● 已同步</span>
                )}
              </div>
              <textarea
                value={sourceDraft}
                readOnly={readOnly}
                spellCheck={false}
                onChange={(e) => handleSourceChange(e.target.value)}
                className="font-mono-code flex-1 w-full resize-none border-0 bg-transparent p-4 outline-none"
                style={{ fontSize: 12.5, lineHeight: 1.65, color: "var(--ink-primary)", tabSize: 2 }}
              />
            </div>

            {/* Right Live 16:9 Slide Preview */}
            <div className="flex w-1/2 flex-col items-center justify-center gap-4 overflow-y-auto p-6" style={{ background: "var(--bg-subtle)" }}>
              <div
                className="flex w-full max-w-[620px] flex-col justify-between rounded-[14px] p-8"
                style={{
                  aspectRatio: "16 / 9",
                  background: "var(--bg-canvas)",
                  border: "0.5px solid var(--edge-strong)",
                  boxShadow: "var(--shadow-popover)",
                }}
              >
                <div className="flex flex-1 flex-col justify-center">
                  <div style={{ fontSize: 22, fontWeight: 700, letterSpacing: "-0.02em", color: "var(--ink-primary)" }}>
                    {current.title}
                  </div>
                  {current.subtitle ? (
                    <div className="mt-1.5" style={{ fontSize: 13.5, color: "var(--ink-tertiary)" }}>
                      {current.subtitle}
                    </div>
                  ) : null}
                  <ul className="mt-4 flex flex-col gap-2 pl-4" style={{ fontSize: 13.5, color: "var(--ink-secondary)", lineHeight: 1.65 }}>
                    {current.bullets
                      .filter((b) => b.trim().length > 0)
                      .map((b, bi) => (
                        <li key={bi}>{b}</li>
                      ))}
                  </ul>
                </div>
                <div
                  className="flex items-center justify-between pt-2.5 text-[10.5px]"
                  style={{ borderTop: "0.5px solid var(--edge-hairline)", color: "var(--ink-muted)" }}
                >
                  <span>实时预览 · {sourceFormat.toUpperCase()}</span>
                  <span className="tp-tabular">
                    {safeIdx + 1} / {slides.length}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <Button size="xs" variant="secondary" disabled={safeIdx === 0} onClick={() => setIdx((p) => Math.max(0, p - 1))}>
                  <ChevronLeft size={12} /> 上一页
                </Button>
                <span className="tp-tabular text-[11.5px]" style={{ color: "var(--ink-tertiary)" }}>
                  第 {safeIdx + 1} / {slides.length} 页
                </span>
                <Button
                  size="xs"
                  variant="secondary"
                  disabled={safeIdx >= slides.length - 1}
                  onClick={() => setIdx((p) => Math.min(slides.length - 1, p + 1))}
                >
                  下一页 <ChevronRight size={12} />
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Fullscreen Presentation Overlay */}
      {presenting ? (
        <div
          className="fixed inset-0 z-50 flex flex-col justify-between p-6"
          style={{ background: "#090A0D", color: "#F8FAFC" }}
        >
          {/* Top Bar */}
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-2.5 text-[12.5px]" style={{ color: "rgba(255,255,255,0.68)" }}>
              <span className="font-semibold text-white">{doc.title}</span>
              <span>·</span>
              <span className="tp-tabular">
                {safeIdx + 1} / {slides.length}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowPresentNotes((v) => !v)}
                className={cn(
                  "inline-flex h-8 items-center gap-1.5 rounded-[8px] px-3 text-[12px] cursor-pointer border-0",
                )}
                style={{
                  background: showPresentNotes ? "rgba(255,255,255,0.2)" : "rgba(255,255,255,0.08)",
                  color: "#fff",
                }}
              >
                <StickyNote size={13} />
                <span>备注</span>
              </button>
              <button
                type="button"
                onClick={() => setPresenting(false)}
                className="inline-flex h-8 items-center gap-1.5 rounded-[8px] px-3 text-[12px] cursor-pointer border-0"
                style={{ background: "rgba(255,255,255,0.12)", color: "#fff" }}
              >
                <X size={14} />
                <span>退出 (Esc)</span>
              </button>
            </div>
          </div>

          {/* Center 16:9 Stage */}
          <div className="flex flex-1 min-h-0 flex-col items-center justify-center gap-4 py-4">
            <div
              className="flex w-full max-w-[1120px] flex-col justify-between overflow-hidden rounded-[20px] p-14"
              style={{
                aspectRatio: "16 / 9",
                maxHeight: "76vh",
                background: isDark
                  ? "linear-gradient(180deg, #161822 0%, #10121A 100%)"
                  : "linear-gradient(180deg, #FFFFFF 0%, #F8FAFC 100%)",
                color: isDark ? "#F8FAFC" : "#0F172A",
                border: isDark ? "1px solid rgba(255,255,255,0.10)" : "none",
                boxShadow: "0 30px 90px rgba(0,0,0,0.65)",
              }}
            >
              <div
                className="flex items-center justify-between text-[12px] uppercase tracking-widest"
                style={{ color: isDark ? "#94A3B8" : "#64748B" }}
              >
                <span>{doc.title}</span>
                <span className="tp-tabular font-semibold">
                  {String(safeIdx + 1).padStart(2, "0")} / {String(slides.length).padStart(2, "0")}
                </span>
              </div>

              <div className="my-auto min-h-0 overflow-y-auto py-4">
                <h1 className="m-0" style={{ fontSize: "clamp(28px, 3.6vw, 48px)", fontWeight: 700, letterSpacing: "-0.025em", lineHeight: 1.18 }}>
                  {current.title}
                </h1>
                {current.subtitle ? (
                  <p
                    className="mt-3 mb-0"
                    style={{ fontSize: "clamp(16px, 1.7vw, 22px)", color: isDark ? "#94A3B8" : "#475569", lineHeight: 1.5 }}
                  >
                    {current.subtitle}
                  </p>
                ) : null}
                {current.bullets.filter((b) => b.trim()).length > 0 ? (
                  <ul
                    className="mt-8 flex flex-col gap-3.5 pl-6"
                    style={{ fontSize: "clamp(16px, 1.6vw, 21px)", color: isDark ? "#E2E8F0" : "#1E293B", lineHeight: 1.6 }}
                  >
                    {current.bullets
                      .filter((b) => b.trim().length > 0)
                      .map((b, bi) => (
                        <li key={bi}>{b}</li>
                      ))}
                  </ul>
                ) : null}
              </div>

              <div
                className="flex items-center justify-between pt-3 text-[11.5px]"
                style={{
                  borderTop: isDark ? "1px solid rgba(255,255,255,0.12)" : "1px solid #E2E8F0",
                  color: isDark ? "#64748B" : "#94A3B8",
                }}
              >
                <span>3pace Keynote Mode</span>
                <span>← / → 切换页面 · Esc 退出</span>
              </div>
            </div>

            {showPresentNotes ? (
              <div
                className="w-full max-w-[1120px] rounded-[12px] px-4 py-2.5 text-[13px]"
                style={{ background: "rgba(255,255,255,0.08)", color: "rgba(255,255,255,0.88)" }}
              >
                <span className="mr-2 font-semibold text-white">演讲备注:</span>
                {current.notes?.trim() || "本页暂无演讲备注"}
              </div>
            ) : null}
          </div>

          {/* Bottom Controls + Progress Bar */}
          <div className="flex flex-col gap-2.5">
            <div className="flex items-center justify-center gap-3">
              <button
                type="button"
                disabled={safeIdx === 0}
                onClick={() => setIdx((p) => Math.max(0, p - 1))}
                className="inline-flex h-9 items-center gap-1 rounded-full px-4 text-[12.5px] cursor-pointer border-0 disabled:opacity-35"
                style={{ background: "rgba(255,255,255,0.12)", color: "#fff" }}
              >
                <ChevronLeft size={15} /> 上一页
              </button>
              <span className="tp-tabular text-[12.5px] font-medium" style={{ color: "rgba(255,255,255,0.75)" }}>
                {safeIdx + 1} / {slides.length}
              </span>
              <button
                type="button"
                disabled={safeIdx >= slides.length - 1}
                onClick={() => setIdx((p) => Math.min(slides.length - 1, p + 1))}
                className="inline-flex h-9 items-center gap-1 rounded-full px-4 text-[12.5px] cursor-pointer border-0 disabled:opacity-35"
                style={{ background: "rgba(255,255,255,0.12)", color: "#fff" }}
              >
                下一页 <ChevronRight size={15} />
              </button>
            </div>
            <div className="h-1 w-full overflow-hidden rounded-full" style={{ background: "rgba(255,255,255,0.14)" }}>
              <div
                className="h-full rounded-full transition-all duration-200"
                style={{ width: `${progressPct}%`, background: "#FFFFFF" }}
              />
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
