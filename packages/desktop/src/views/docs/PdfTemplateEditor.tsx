import type { DocItem } from "@3pace/shared";
import { Button, cn } from "@3pace/ui";
import {
  Check,
  Code2,
  Copy,
  Download,
  FileText,
  Files,
  FolderOpen,
  Loader2,
  PenLine,
  Plus,
  RectangleHorizontal,
  RectangleVertical,
  Redo2,
  Trash2,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { useAppState } from "../../state/AppStateContext.tsx";
import {
  PDF_PRESET_META,
  buildMultiPagePdfTemplateHtml,
  buildPdfTemplateHtml,
  computePdfTotals,
  createPdfTemplatePreset,
  exportHtmlAsVectorPdf,
  formatMoney,
  getPdfTemplatePages,
  parsePdfTemplateData,
  sanitizeCustomPdfHtml,
  type PdfCurrency,
  type PdfLineItem,
  type PdfTemplateData,
  type PdfTemplateMode,
  type PdfTemplatePage,
  type PdfTemplatePresetId,
} from "./docTemplates.ts";
import { useDocEditorHistory } from "./useDocEditorHistory.ts";

function NumericDraftInput({
  value,
  min,
  max,
  disabled,
  className,
  onCommit,
}: {
  value: number;
  min?: number;
  max?: number;
  disabled?: boolean;
  className?: string;
  onCommit: (next: number) => void;
}) {
  const [focused, setFocused] = useState(false);
  const [draft, setDraft] = useState(() => String(value));

  useEffect(() => {
    if (!focused) {
      setDraft(String(value));
    }
  }, [value, focused]);

  const clamp = (n: number) => {
    let out = n;
    if (min !== undefined && out < min) out = min;
    if (max !== undefined && out > max) out = max;
    return out;
  };

  return (
    <input
      type="text"
      inputMode="decimal"
      disabled={disabled}
      value={focused ? draft : String(value)}
      onFocus={() => {
        setFocused(true);
        setDraft(String(value));
      }}
      onChange={(e) => {
        const raw = e.target.value;
        // Allow empty, minus (if min allows), digits, and single decimal point
        if (!/^-?\d*\.?\d*$/.test(raw)) return;
        setDraft(raw);
        if (raw === "" || raw === "-" || raw === "." || raw === "-.") return;
        const parsed = Number.parseFloat(raw);
        if (Number.isFinite(parsed)) {
          onCommit(clamp(parsed));
        }
      }}
      onBlur={() => {
        setFocused(false);
        const parsed = Number.parseFloat(draft);
        const finalVal = Number.isFinite(parsed) ? clamp(parsed) : clamp(0);
        setDraft(String(finalVal));
        if (finalVal !== value) {
          onCommit(finalVal);
        }
      }}
      className={className}
    />
  );
}

const A4_PORTRAIT_W = 794;
const A4_PORTRAIT_H = 1123;
const A4_LANDSCAPE_W = 1123;
const A4_LANDSCAPE_H = 794;
const INLINE_EDIT_STYLE_ID = "__tp-a4-edit-style";
const INLINE_EDIT_CSS = `
body[data-tp-inline-edit="1"] {
  cursor: text;
}
body[data-tp-inline-edit="1"] *:hover {
  outline: 1px dashed rgba(37, 99, 235, 0.35);
  outline-offset: 1px;
}
body[data-tp-inline-edit="1"]:focus,
body[data-tp-inline-edit="1"] *:focus {
  outline: 1.5px solid rgba(37, 99, 235, 0.65);
  outline-offset: 1px;
}
`;

function serializeIframeDocumentClean(doc: Document): string {
  const root = doc.documentElement;
  if (!root) return "";
  const clone = root.cloneNode(true) as HTMLElement;
  clone.querySelectorAll(`#${INLINE_EDIT_STYLE_ID}`).forEach((el) => el.remove());
  clone.removeAttribute("contenteditable");
  clone.removeAttribute("data-tp-inline-edit");
  clone.querySelectorAll("[contenteditable], [data-tp-inline-edit]").forEach((el) => {
    el.removeAttribute("contenteditable");
    el.removeAttribute("data-tp-inline-edit");
  });
  return sanitizeCustomPdfHtml(`<!DOCTYPE html>\n${clone.outerHTML}`);
}

export function PdfTemplateEditor({ doc, readOnly = false }: { doc: DocItem; readOnly?: boolean }) {
  const { theme, updateDocOptimistic, setDocsSelectionLabel } = useAppState();
  const isDark = theme === "dark";

  const [exportingScope, setExportingScope] = useState<"current" | "all" | null>(null);
  const exporting = exportingScope !== null;
  const [exportNotice, setExportNotice] = useState<{ tone: "ok" | "err"; text: string; savedPath?: string } | null>(null);
  const [pendingPreset, setPendingPreset] = useState<PdfTemplatePresetId | null>(null);
  const [hasModifiedFields, setHasModifiedFields] = useState(false);
  const [sheetSize, setSheetSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 });
  const [inlineEditMode, setInlineEditMode] = useState(false);
  const [showSourceDrawer, setShowSourceDrawer] = useState(false);
  const [customPreviewWidth, setCustomPreviewWidth] = useState(860);
  const [customIframeHeight, setCustomIframeHeight] = useState(A4_PORTRAIT_H);
  const [renamingPageId, setRenamingPageId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");

  const docIdRef = useRef(doc.id);
  const lastCommittedRef = useRef(doc.content);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const customPreviewWrapRef = useRef<HTMLDivElement | null>(null);
  const customIframeRef = useRef<HTMLIFrameElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const lastInlineSyncedHtmlRef = useRef<string | null>(null);
  const inlineSyncTimerRef = useRef<number | null>(null);

  const handlePersist = useCallback(
    (nextData: PdfTemplateData) => {
      const sanitizeSingle = (d: Omit<PdfTemplateData, "pages" | "activePageId">) =>
        d.mode === "custom_html"
          ? {
              ...d,
              mode: "custom_html" as const,
              customHtml: sanitizeCustomPdfHtml(d.customHtml ?? ""),
            }
          : d;

      let payload: PdfTemplateData;
      if (Array.isArray(nextData.pages) && nextData.pages.length > 0) {
        const sanitizedPages: PdfTemplatePage[] = nextData.pages.map((p) => ({
          ...p,
          data: sanitizeSingle(p.data),
        }));
        const active =
          (nextData.activePageId ? sanitizedPages.find((p) => p.id === nextData.activePageId) : undefined) ??
          sanitizedPages[0]!;
        payload = {
          ...active.data,
          pages: sanitizedPages,
          activePageId: active.id,
        };
      } else {
        payload = sanitizeSingle(nextData);
      }

      const serialized = JSON.stringify(payload, null, 2);
      lastCommittedRef.current = serialized;
      return updateDocOptimistic(docIdRef.current, { content: serialized });
    },
    [updateDocOptimistic],
  );

  const initialParsed = useMemo(() => parsePdfTemplateData(doc.content, doc.title), []);
  const {
    value: data,
    setValue: setHistoryData,
    undo,
    redo,
    canUndo,
    canRedo,
    saveStatus,
    reset: resetHistory,
    flush: flushHistory,
    handleKeyDown: handleHistoryKeyDown,
  } = useDocEditorHistory<PdfTemplateData>(initialParsed, {
    maxSteps: 50,
    debounceMs: 220,
    readOnly,
    onCommit: handlePersist,
  });

  const dataRef = useRef(data);
  dataRef.current = data;

  const { pages, activePageId, activePage } = useMemo(() => getPdfTemplatePages(data), [data]);
  const pageData = activePage.data;

  const isCustomHtmlMode = pageData.mode === "custom_html";
  const resolvedCustomHtml = useMemo(
    () =>
      typeof pageData.customHtml === "string" && pageData.customHtml.trim()
        ? pageData.customHtml
        : buildPdfTemplateHtml({ ...pageData, mode: "form" }),
    [pageData],
  );
  const [iframeSrcDoc, setIframeSrcDoc] = useState<string>(() => sanitizeCustomPdfHtml(resolvedCustomHtml));

  useEffect(() => {
    if (renamingPageId && renameInputRef.current) {
      renameInputRef.current.focus();
      renameInputRef.current.select();
    }
  }, [renamingPageId]);

  // Sync iframeSrcDoc when customHtml changes from outside the iframe (import, source editor, undo/redo, doc switch)
  useEffect(() => {
    if (!isCustomHtmlMode) return;
    const cleaned = sanitizeCustomPdfHtml(resolvedCustomHtml);
    if (lastInlineSyncedHtmlRef.current === cleaned) {
      return;
    }
    lastInlineSyncedHtmlRef.current = null;
    setIframeSrcDoc(cleaned);
  }, [isCustomHtmlMode, resolvedCustomHtml]);

  useEffect(() => {
    setDocsSelectionLabel(isCustomHtmlMode ? "1:1 自定义 A4 HTML" : "A4 PDF 模板");
  }, [isCustomHtmlMode, setDocsSelectionLabel]);

  // Sync on doc switch or external update
  useEffect(() => {
    if (docIdRef.current !== doc.id) {
      flushHistory();
      docIdRef.current = doc.id;
      lastCommittedRef.current = doc.content;
      lastInlineSyncedHtmlRef.current = null;
      const nextParsed = parsePdfTemplateData(doc.content, doc.title);
      resetHistory(nextParsed, "saved");
      setExportNotice(null);
      setPendingPreset(null);
      setHasModifiedFields(false);
      setInlineEditMode(false);
      setShowSourceDrawer(false);
      setRenamingPageId(null);
      return;
    }
    if (doc.content !== lastCommittedRef.current && saveStatus !== "saving") {
      lastCommittedRef.current = doc.content;
      lastInlineSyncedHtmlRef.current = null;
      resetHistory(parsePdfTemplateData(doc.content, doc.title), "saved");
      setHasModifiedFields(false);
    }
  }, [doc.id, doc.content, doc.title, flushHistory, resetHistory, saveStatus]);

  // Measure A4 preview sheet for dashed page-break guides (standard form mode)
  useEffect(() => {
    if (isCustomHtmlMode) return;
    const el = sheetRef.current;
    if (!el) return;
    const updateSize = () => {
      setSheetSize({ width: el.clientWidth, height: el.scrollHeight });
    };
    updateSize();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, [isCustomHtmlMode, data.landscape, data.items.length, data.summaryText, data.notes]);

  // Measure custom HTML preview container width for crisp A4 scaling
  useEffect(() => {
    if (!isCustomHtmlMode) return;
    const el = customPreviewWrapRef.current;
    if (!el) return;
    const update = () => {
      if (el.clientWidth > 0) setCustomPreviewWidth(el.clientWidth);
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [isCustomHtmlMode, showSourceDrawer]);

  const commitData = useCallback(
    (
      updater: (
        prev: Omit<PdfTemplateData, "pages" | "activePageId">,
      ) => Omit<PdfTemplateData, "pages" | "activePageId">,
    ) => {
      if (readOnly) return;
      setHasModifiedFields(true);
      setHistoryData((prev) => {
        const { pages: prevPages, activePageId: prevActiveId, activePage: prevActive } = getPdfTemplatePages(prev);
        const nextPageData = updater(prevActive.data);
        if (nextPageData === prevActive.data) return prev;
        if (Array.isArray(prev.pages) && prev.pages.length > 0) {
          const nextPages = prevPages.map((p) =>
            p.id === prevActiveId ? { ...p, data: nextPageData } : p,
          );
          return {
            ...nextPageData,
            pages: nextPages,
            activePageId: prevActiveId,
          };
        }
        return nextPageData;
      });
    },
    [readOnly, setHistoryData],
  );

  const captureLiveInlineHtml = useCallback((): string | null => {
    if (
      dataRef.current.mode === "custom_html" &&
      inlineEditMode &&
      customIframeRef.current?.contentDocument
    ) {
      const latestClean = serializeIframeDocumentClean(customIframeRef.current.contentDocument);
      if (latestClean) return latestClean;
    }
    return null;
  }, [inlineEditMode]);

  const handleSelectPage = useCallback(
    (pageId: string) => {
      if (pageId === activePageId) return;
      const latestClean = captureLiveInlineHtml();
      setRenamingPageId(null);
      setPendingPreset(null);
      setHasModifiedFields(false);
      lastInlineSyncedHtmlRef.current = null;
      setHistoryData((prev) => {
        const { pages: prevPages, activePageId: prevActiveId } = getPdfTemplatePages(prev);
        const syncedPages =
          latestClean && prevActiveId
            ? prevPages.map((p) =>
                p.id === prevActiveId ? { ...p, data: { ...p.data, mode: "custom_html" as const, customHtml: latestClean } } : p,
              )
            : prevPages;
        const target = syncedPages.find((p) => p.id === pageId);
        if (!target) return prev;
        return {
          ...target.data,
          pages: syncedPages,
          activePageId: target.id,
        };
      });
    },
    [activePageId, captureLiveInlineHtml, setHistoryData],
  );

  const handleAddPage = useCallback(
    (duplicateCurrent = false) => {
      if (readOnly) return;
      const latestClean = captureLiveInlineHtml();
      setRenamingPageId(null);
      setPendingPreset(null);
      setHasModifiedFields(false);
      lastInlineSyncedHtmlRef.current = null;
      setHistoryData((prev) => {
        const { pages: prevPages, activePageId: prevActiveId, activePage: curr } = getPdfTemplatePages(prev);
        const syncedPages =
          latestClean
            ? prevPages.map((p) =>
                p.id === prevActiveId ? { ...p, data: { ...p.data, mode: "custom_html" as const, customHtml: latestClean } } : p,
              )
            : prevPages;
        const syncedCurr = syncedPages.find((p) => p.id === prevActiveId) ?? curr;
        const nextIndex = syncedPages.length + 1;
        const newId = `page-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const newName = duplicateCurrent ? `${syncedCurr.name} 副本` : `第 ${nextIndex} 页`;
        const newPageData: Omit<PdfTemplateData, "pages" | "activePageId"> = duplicateCurrent
          ? {
              ...syncedCurr.data,
              items: syncedCurr.data.items.map((it, idx) => ({
                ...it,
                id: `it-${Date.now()}-${idx + 1}`,
              })),
            }
          : {
              ...createPdfTemplatePreset(syncedCurr.data.preset),
              landscape: syncedCurr.data.landscape,
              docTitle: newName,
            };
        const nextPages: PdfTemplatePage[] = [
          ...syncedPages,
          { id: newId, name: newName, data: newPageData },
        ];
        return {
          ...newPageData,
          pages: nextPages,
          activePageId: newId,
        };
      });
    },
    [readOnly, captureLiveInlineHtml, setHistoryData],
  );

  const handleDeletePage = useCallback(
    (pageId: string) => {
      if (readOnly) return;
      setRenamingPageId((curr) => (curr === pageId ? null : curr));
      setPendingPreset(null);
      lastInlineSyncedHtmlRef.current = null;
      setHistoryData((prev) => {
        const { pages: prevPages, activePageId: currActiveId } = getPdfTemplatePages(prev);
        if (prevPages.length <= 1) return prev;
        const idx = prevPages.findIndex((p) => p.id === pageId);
        if (idx < 0) return prev;
        const nextPages = prevPages.filter((p) => p.id !== pageId);
        const nextActive =
          currActiveId === pageId
            ? (nextPages[Math.min(idx, nextPages.length - 1)] ?? nextPages[0]!)
            : (nextPages.find((p) => p.id === currActiveId) ?? nextPages[0]!);
        return {
          ...nextActive.data,
          pages: nextPages,
          activePageId: nextActive.id,
        };
      });
    },
    [readOnly, setHistoryData],
  );

  const handleStartRenamePage = useCallback(
    (page: PdfTemplatePage) => {
      if (readOnly) return;
      setRenamingPageId(page.id);
      setRenameDraft(page.name);
    },
    [readOnly],
  );

  const handleCommitRenamePage = useCallback(() => {
    if (!renamingPageId) return;
    const targetId = renamingPageId;
    const trimmed = renameDraft.trim();
    setRenamingPageId(null);
    if (!trimmed) return;
    setHistoryData((prev) => {
      const { pages: prevPages, activePageId: currActiveId, activePage: curr } = getPdfTemplatePages(prev);
      const existing = prevPages.find((p) => p.id === targetId);
      if (!existing || existing.name === trimmed) return prev;
      const nextPages = prevPages.map((p) => (p.id === targetId ? { ...p, name: trimmed } : p));
      return {
        ...curr.data,
        pages: nextPages,
        activePageId: currActiveId,
      };
    });
  }, [renamingPageId, renameDraft, setHistoryData]);

  // Wire up iframe height measurement & toggleable contentEditable direct editing
  const syncIframeHeight = useCallback(() => {
    const iframe = customIframeRef.current;
    if (!iframe) return;
    const minH = dataRef.current.landscape ? A4_LANDSCAPE_H : A4_PORTRAIT_H;
    try {
      const idoc = iframe.contentDocument;
      if (!idoc) return;
      const measured = Math.max(
        minH,
        idoc.documentElement?.scrollHeight ?? 0,
        idoc.body?.scrollHeight ?? 0,
      );
      setCustomIframeHeight(measured);
    } catch {
      setCustomIframeHeight(minH);
    }
  }, []);

  useEffect(() => {
    if (!isCustomHtmlMode) return;
    const iframe = customIframeRef.current;
    if (!iframe) return;

    let detachDoc: (() => void) | null = null;

    const pushInlineChanges = (idoc: Document) => {
      const cleaned = serializeIframeDocumentClean(idoc);
      if (!cleaned) return;
      lastInlineSyncedHtmlRef.current = cleaned;
      syncIframeHeight();
      commitData((prev) => {
        if (prev.mode === "custom_html" && prev.customHtml === cleaned) return prev;
        return { ...prev, mode: "custom_html", customHtml: cleaned };
      });
    };

    const bindIframeDoc = () => {
      detachDoc?.();
      detachDoc = null;
      syncIframeHeight();
      try {
        const idoc = iframe.contentDocument;
        if (!idoc || !idoc.body) return;

        const existingStyle = idoc.getElementById(INLINE_EDIT_STYLE_ID);
        if (inlineEditMode && !readOnly) {
          idoc.body.setAttribute("contenteditable", "true");
          idoc.body.setAttribute("data-tp-inline-edit", "1");
          if (!existingStyle) {
            const st = idoc.createElement("style");
            st.id = INLINE_EDIT_STYLE_ID;
            st.textContent = INLINE_EDIT_CSS;
            (idoc.head || idoc.documentElement).appendChild(st);
          }

          const onInput = () => {
            if (inlineSyncTimerRef.current !== null) {
              window.clearTimeout(inlineSyncTimerRef.current);
            }
            inlineSyncTimerRef.current = window.setTimeout(() => {
              inlineSyncTimerRef.current = null;
              pushInlineChanges(idoc);
            }, 220);
          };

          const onFocusOut = () => {
            if (inlineSyncTimerRef.current !== null) {
              window.clearTimeout(inlineSyncTimerRef.current);
              inlineSyncTimerRef.current = null;
            }
            pushInlineChanges(idoc);
          };

          idoc.addEventListener("input", onInput, true);
          idoc.addEventListener("focusout", onFocusOut, true);
          detachDoc = () => {
            try {
              idoc.removeEventListener("input", onInput, true);
              idoc.removeEventListener("focusout", onFocusOut, true);
            } catch {
              // ignore detached doc
            }
          };
        } else {
          idoc.body.removeAttribute("contenteditable");
          idoc.body.removeAttribute("data-tp-inline-edit");
          existingStyle?.remove();
        }
      } catch {
        // ignore iframe access errors
      }
    };

    bindIframeDoc();
    iframe.addEventListener("load", bindIframeDoc);
    return () => {
      iframe.removeEventListener("load", bindIframeDoc);
      detachDoc?.();
      if (inlineSyncTimerRef.current !== null) {
        window.clearTimeout(inlineSyncTimerRef.current);
        inlineSyncTimerRef.current = null;
      }
    };
  }, [isCustomHtmlMode, inlineEditMode, readOnly, iframeSrcDoc, commitData, syncIframeHeight]);

  const handleModeSwitch = (nextMode: PdfTemplateMode) => {
    if (readOnly || (nextMode === "custom_html") === isCustomHtmlMode) return;
    if (nextMode === "custom_html") {
      commitData((prev) => ({
        ...prev,
        mode: "custom_html",
        customHtml:
          typeof prev.customHtml === "string" && prev.customHtml.trim()
            ? sanitizeCustomPdfHtml(prev.customHtml)
            : buildPdfTemplateHtml({ ...prev, mode: "form" }),
      }));
    } else {
      setInlineEditMode(false);
      setShowSourceDrawer(false);
      commitData((prev) => ({ ...prev, mode: "form" }));
    }
  };

  const handleImportHtmlFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || readOnly) return;
    const reader = new FileReader();
    reader.onload = () => {
      const raw = typeof reader.result === "string" ? reader.result : "";
      if (!raw.trim()) {
        setExportNotice({ tone: "err", text: "导入失败：HTML 文件内容为空" });
        return;
      }
      const cleaned = sanitizeCustomPdfHtml(raw);
      lastInlineSyncedHtmlRef.current = null;
      setExportNotice({ tone: "ok", text: `已导入模版：${file.name}` });
      commitData((prev) => ({
        ...prev,
        mode: "custom_html",
        customHtml: cleaned,
      }));
    };
    reader.onerror = () => {
      setExportNotice({ tone: "err", text: "读取 HTML 文件失败，请重试" });
    };
    reader.readAsText(file, "utf-8");
  };

  const applyPresetSwitch = (preset: PdfTemplatePresetId) => {
    const fresh = createPdfTemplatePreset(preset);
    setPendingPreset(null);
    setHasModifiedFields(false);
    commitData((prev) => ({
      ...fresh,
      landscape: prev.landscape,
    }));
  };

  const handleSwitchPreset = (preset: PdfTemplatePresetId) => {
    if (readOnly || preset === pageData.preset) return;
    if (hasModifiedFields) {
      setPendingPreset(preset);
      return;
    }
    applyPresetSwitch(preset);
  };

  const handleAddItem = () => {
    const nextItem: PdfLineItem = {
      id: `it-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: data.preset === "weekly_report" ? "新交付模块" : "新项目 / 服务项",
      spec: "",
      qty: data.preset === "weekly_report" ? 100 : 1,
      unitPrice: data.preset === "weekly_report" ? 1 : 0,
    };
    commitData((prev) => ({ ...prev, items: [...prev.items, nextItem] }));
  };

  const handleUpdateItem = (itemId: string, patch: Partial<PdfLineItem>) => {
    commitData((prev) => ({
      ...prev,
      items: prev.items.map((it) => (it.id === itemId ? { ...it, ...patch } : it)),
    }));
  };

  const handleRemoveItem = (itemId: string) => {
    commitData((prev) => ({
      ...prev,
      items: prev.items.length > 1 ? prev.items.filter((it) => it.id !== itemId) : prev.items,
    }));
  };

  const handleExportPdf = async (scope: "current" | "all" = "current") => {
    if (exportingScope !== null) return;
    setExportingScope(scope);
    setExportNotice(null);
    try {
      const { pages: currPages, activePageId: currActiveId, activePage: currActive } = getPdfTemplatePages(dataRef.current);
      let currentPageData = currActive.data;
      let latestPages = currPages;

      const latestClean = captureLiveInlineHtml();
      if (latestClean) {
        currentPageData = { ...currentPageData, mode: "custom_html", customHtml: latestClean };
        latestPages = currPages.map((p) =>
          p.id === currActiveId ? { ...p, data: currentPageData } : p,
        );
        if (latestClean !== currActive.data.customHtml) {
          lastInlineSyncedHtmlRef.current = latestClean;
          commitData((prev) => ({ ...prev, mode: "custom_html", customHtml: latestClean }));
        }
      }

      const isMultiExport = scope === "all" && latestPages.length > 1;
      const html = isMultiExport
        ? buildMultiPagePdfTemplateHtml(latestPages)
        : buildPdfTemplateHtml(currentPageData);
      const baseName = isMultiExport
        ? `${(doc.title || currentPageData.docTitle || "3pace-template").trim()}-全部${latestPages.length}页`
        : currentPageData.mode === "custom_html"
          ? (latestPages.length > 1 ? currActive.name : doc.title || currentPageData.docNo || "3pace-custom-a4").trim()
          : (latestPages.length > 1 ? currActive.name : currentPageData.docNo || doc.title || "3pace-template").trim();
      const filename = `${baseName}.pdf`;
      const result = await exportHtmlAsVectorPdf({
        docId: doc.id,
        html,
        landscape: isMultiExport
          ? Boolean(latestPages[0]?.data.landscape)
          : currentPageData.landscape,
        filename,
      });
      if (result.ok) {
        setExportNotice({
          tone: "ok",
          text: result.savedPath
            ? isMultiExport
              ? `已导出全部 ${latestPages.length} 页矢量 PDF`
              : "已导出当前页矢量 PDF"
            : isMultiExport
              ? `全部 ${latestPages.length} 页 PDF 已生成并开始下载`
              : "矢量 PDF 已生成并开始下载",
          savedPath: result.savedPath,
        });
      } else if (!result.canceled) {
        setExportNotice({
          tone: "err",
          text: result.error || "导出矢量 PDF 失败，请重试",
        });
      }
    } finally {
      setExportingScope(null);
    }
  };

  const totals = useMemo(() => computePdfTotals(data), [data]);
  const isWeekly = data.preset === "weekly_report";

  const singlePageHeightPx =
    sheetSize.width > 0 ? sheetSize.width * (data.landscape ? 210 / 297 : 297 / 210) : 0;
  const pageBreakOffsets = useMemo(() => {
    if (singlePageHeightPx <= 0 || sheetSize.height <= singlePageHeightPx + 6) return [];
    const offsets: number[] = [];
    for (let y = singlePageHeightPx; y < sheetSize.height - 6; y += singlePageHeightPx) {
      offsets.push(Math.round(y));
    }
    return offsets;
  }, [singlePageHeightPx, sheetSize.height]);

  const customBaseWidth = data.landscape ? A4_LANDSCAPE_W : A4_PORTRAIT_W;
  const customBaseHeight = data.landscape ? A4_LANDSCAPE_H : A4_PORTRAIT_H;
  const customScale = useMemo(() => {
    const usable = Math.max(320, customPreviewWidth - 64);
    return Math.max(0.35, Math.min(1, usable / customBaseWidth));
  }, [customPreviewWidth, customBaseWidth]);
  const customPageBreakOffsets = useMemo(() => {
    if (customIframeHeight <= customBaseHeight + 8) return [];
    const offsets: number[] = [];
    for (let y = customBaseHeight; y < customIframeHeight - 8; y += customBaseHeight) {
      offsets.push(Math.round(y));
    }
    return offsets;
  }, [customIframeHeight, customBaseHeight]);

  const fieldLabelClass = "block mb-1 text-[11px] font-medium";
  const inputClass =
    "tp-input w-full text-[12.5px] h-[30px] px-2.5";

  return (
    <div
      className="flex flex-1 min-h-0 flex-col overflow-hidden"
      style={{ background: "var(--bg-canvas)" }}
      onKeyDown={(e) => {
        handleHistoryKeyDown(e);
      }}
    >
      {/* Hidden file input for 1-click HTML template import */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".html,.htm,text/html"
        className="hidden"
        onChange={handleImportHtmlFile}
      />

      {/* Top Studio Bar: Mode Switcher + Template/HTML Tools + Orientation + Export Vector PDF */}
      <div
        className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-3.5 py-2"
        style={{
          background: "var(--bg-canvas)",
          borderBottom: "0.5px solid var(--edge-hairline)",
        }}
      >
        <div className="flex flex-wrap items-center gap-1.5">
          {/* Mode Segmented Toggle: 标准表单 | 1:1 自定义 HTML */}
          <div
            role="tablist"
            aria-label="编辑模式切换"
            className="inline-flex items-center rounded-full p-0.5"
            style={{
              background: "var(--bg-subtle)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <button
              type="button"
              role="tab"
              aria-selected={!isCustomHtmlMode}
              disabled={readOnly}
              onClick={() => handleModeSwitch("form")}
              className="rounded-full px-2.5 py-1 text-[12px] transition-all cursor-pointer disabled:cursor-default"
              style={{
                background: !isCustomHtmlMode ? "var(--bg-elevated)" : "transparent",
                color: !isCustomHtmlMode ? "var(--ink-primary)" : "var(--ink-secondary)",
                fontWeight: !isCustomHtmlMode ? 600 : 450,
                boxShadow: !isCustomHtmlMode ? "var(--shadow-xs)" : "none",
              }}
            >
              标准表单
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={isCustomHtmlMode}
              disabled={readOnly}
              onClick={() => handleModeSwitch("custom_html")}
              className="rounded-full px-2.5 py-1 text-[12px] transition-all cursor-pointer disabled:cursor-default"
              style={{
                background: isCustomHtmlMode ? "var(--bg-elevated)" : "transparent",
                color: isCustomHtmlMode ? "var(--ink-primary)" : "var(--ink-secondary)",
                fontWeight: isCustomHtmlMode ? 600 : 450,
                boxShadow: isCustomHtmlMode ? "var(--shadow-xs)" : "none",
              }}
            >
              1:1 自定义 HTML
            </button>
          </div>

          {!isCustomHtmlMode ? (
            /* 4 Built-in Templates */
            <div
              role="tablist"
              aria-label="PDF 模板切换"
              className="inline-flex items-center rounded-full p-0.5"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              {PDF_PRESET_META.map((preset) => {
                const active = data.preset === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    disabled={readOnly}
                    onClick={() => handleSwitchPreset(preset.id)}
                    className="rounded-full px-2.5 py-1 text-[12px] transition-all cursor-pointer disabled:cursor-default"
                    style={{
                      background: active ? "var(--bg-elevated)" : "transparent",
                      color: active ? "var(--ink-primary)" : "var(--ink-secondary)",
                      fontWeight: active ? 600 : 450,
                      boxShadow: active ? "var(--shadow-xs)" : "none",
                    }}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          ) : (
            /* 1:1 Custom HTML Quick Actions */
            <div className="flex flex-wrap items-center gap-1.5">
              {!readOnly ? (
                <>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="tp-chip"
                    title="从本地导入 .html / .htm 模版文件"
                  >
                    <Upload size={12.5} strokeWidth={1.8} />
                    <span>导入 HTML 模版</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setInlineEditMode((v) => !v)}
                    className={cn("tp-chip", inlineEditMode && "tp-is-active")}
                    title="开启后可直接点击 A4 预览画布中的任意文字或数字进行原地修改"
                  >
                    <PenLine size={12.5} strokeWidth={1.8} />
                    <span>直接点选改字</span>
                  </button>
                </>
              ) : null}
              <button
                type="button"
                onClick={() => setShowSourceDrawer((v) => !v)}
                className={cn("tp-chip", showSourceDrawer && "tp-is-active")}
                title="展开或收起原始 HTML / CSS 源码编辑器"
              >
                <Code2 size={12.5} strokeWidth={1.8} />
                <span>编辑源码</span>
              </button>
            </div>
          )}

          {/* Portrait / Landscape Switch */}
          <div
            className="inline-flex items-center rounded-full p-0.5"
            style={{
              background: "var(--bg-subtle)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <button
              type="button"
              title="纵向 A4 (210 × 297mm)"
              disabled={readOnly}
              onClick={() => commitData((p) => ({ ...p, landscape: false }))}
              className="inline-flex h-6 items-center gap-1 rounded-full px-2 text-[11.5px] transition-all cursor-pointer"
              style={{
                background: !data.landscape ? "var(--bg-elevated)" : "transparent",
                color: !data.landscape ? "var(--ink-primary)" : "var(--ink-tertiary)",
                fontWeight: !data.landscape ? 550 : 450,
              }}
            >
              <RectangleVertical size={12} />
              <span>纵向 A4</span>
            </button>
            <button
              type="button"
              title="横向 A4 (297 × 210mm)"
              disabled={readOnly}
              onClick={() => commitData((p) => ({ ...p, landscape: true }))}
              className="inline-flex h-6 items-center gap-1 rounded-full px-2 text-[11.5px] transition-all cursor-pointer"
              style={{
                background: data.landscape ? "var(--bg-elevated)" : "transparent",
                color: data.landscape ? "var(--ink-primary)" : "var(--ink-tertiary)",
                fontWeight: data.landscape ? 550 : 450,
              }}
            >
              <RectangleHorizontal size={12} />
              <span>横向 A4</span>
            </button>
          </div>
          {/* Undo / Redo */}
          {!readOnly ? (
            <div className="ml-1 inline-flex items-center gap-0.5">
              <button
                type="button"
                title="撤销 (⌘Z)"
                disabled={!canUndo}
                onClick={undo}
                className="inline-flex h-7 w-7 items-center justify-center rounded-[7px] transition-colors hover:bg-[var(--bg-subtle)] cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                style={{ color: "var(--ink-secondary)" }}
              >
                <Undo2 size={13.5} />
              </button>
              <button
                type="button"
                title="重做 (⇧⌘Z)"
                disabled={!canRedo}
                onClick={redo}
                className="inline-flex h-7 w-7 items-center justify-center rounded-[7px] transition-colors hover:bg-[var(--bg-subtle)] cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                style={{ color: "var(--ink-secondary)" }}
              >
                <Redo2 size={13.5} />
              </button>
            </div>
          ) : null}
        </div>

        {/* Right: Save state + Export Vector PDF */}
        <div className="flex shrink-0 items-center gap-2">
          {exportNotice ? (
            <span
              className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11.5px]"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
                color: exportNotice.tone === "err" ? "var(--status-danger)" : "var(--ink-secondary)",
              }}
            >
              {exportNotice.tone === "ok" ? <Check size={12} style={{ color: "var(--status-online)" }} /> : null}
              <span>{exportNotice.text}</span>
              {exportNotice.savedPath && window.threePace?.revealInFinder ? (
                <button
                  type="button"
                  onClick={() => void window.threePace?.revealInFinder(exportNotice.savedPath!)}
                  className="ml-1 inline-flex items-center gap-0.5 font-medium underline cursor-pointer border-0 bg-transparent p-0"
                  style={{ color: "var(--ink-primary)", fontSize: 11 }}
                >
                  <FolderOpen size={11} /> 显示文件
                </button>
              ) : null}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-[11.5px]" style={{ color: "var(--ink-muted)" }}>
              <span
                className={cn("inline-block h-1.5 w-1.5 rounded-full", saveStatus === "saving" && "animate-pulse")}
                style={{ background: saveStatus === "saving" ? "#1A73E8" : "var(--status-online)" }}
              />
              {saveStatus === "saving" ? "保存中…" : "已保存"}
            </span>
          )}

          <Button
            size="sm"
            variant={pages.length > 1 ? "secondary" : "primary"}
            disabled={exporting}
            onClick={() => void handleExportPdf("current")}
          >
            {exportingScope === "current" ? <Loader2 size={13.5} className="animate-spin" /> : <Download size={13.5} />}
            <span>{exportingScope === "current" ? "导出中…" : "导出当前页 PDF"}</span>
          </Button>
          {pages.length > 1 ? (
            <Button
              size="sm"
              variant="primary"
              disabled={exporting}
              onClick={() => void handleExportPdf("all")}
            >
              {exportingScope === "all" ? <Loader2 size={13.5} className="animate-spin" /> : <Files size={13.5} />}
              <span>{exportingScope === "all" ? "导出中…" : "导出全部页 PDF"}</span>
            </Button>
          ) : null}
        </div>
      </div>

      {/* Multi-Page Sheet-Style Tab Bar */}
      <div
        className="flex shrink-0 items-center justify-between gap-2 px-3.5 py-1.5"
        style={{
          background: "var(--bg-panel)",
          borderBottom: "0.5px solid var(--edge-hairline)",
        }}
      >
        <div
          role="tablist"
          aria-label="PDF 页面标签"
          className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
        >
          {pages.map((page, idx) => {
            const isActive = page.id === activePageId;
            const isRenaming = renamingPageId === page.id;
            return (
              <div
                key={page.id}
                role="tab"
                aria-selected={isActive}
                onClick={() => {
                  if (!isRenaming) handleSelectPage(page.id);
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  handleStartRenamePage(page);
                }}
                title={readOnly ? page.name : "单击切换页面，双击重命名"}
                className={cn(
                  "group inline-flex h-[28px] shrink-0 items-center gap-1.5 rounded-[8px] px-2.5 text-[12px] transition-all select-none",
                  !isRenaming && "cursor-pointer",
                )}
                style={{
                  background: isActive ? "var(--bg-elevated)" : "transparent",
                  color: isActive ? "var(--ink-primary)" : "var(--ink-secondary)",
                  fontWeight: isActive ? 550 : 450,
                  border: isActive
                    ? "0.5px solid var(--edge-strong)"
                    : "0.5px solid transparent",
                  boxShadow: isActive ? "var(--shadow-xs)" : "none",
                }}
              >
                <span
                  className="tp-tabular inline-flex h-4 min-w-4 items-center justify-center rounded px-1 text-[10px]"
                  style={{
                    background: isActive ? "var(--bg-subtle)" : "transparent",
                    color: "var(--ink-muted)",
                  }}
                >
                  {idx + 1}
                </span>

                {isRenaming ? (
                  <input
                    ref={renameInputRef}
                    type="text"
                    value={renameDraft}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => setRenameDraft(e.target.value)}
                    onBlur={handleCommitRenamePage}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.key === "Enter") {
                        handleCommitRenamePage();
                      } else if (e.key === "Escape") {
                        setRenamingPageId(null);
                      }
                    }}
                    className="w-[104px] rounded px-1 py-0 text-[12px] outline-none"
                    style={{
                      background: "var(--bg-canvas)",
                      border: "1px solid var(--ink-primary)",
                      color: "var(--ink-primary)",
                    }}
                  />
                ) : (
                  <span className="max-w-[140px] truncate">{page.name}</span>
                )}

                {!readOnly && pages.length > 1 && !isRenaming ? (
                  <button
                    type="button"
                    aria-label={`删除页面 ${page.name}`}
                    title="删除此页"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDeletePage(page.id);
                    }}
                    className="ml-0.5 inline-flex h-4 w-4 items-center justify-center rounded-full border-0 bg-transparent p-0 opacity-60 transition-opacity hover:bg-[var(--bg-subtle)] hover:opacity-100 cursor-pointer"
                    style={{ color: "var(--ink-muted)" }}
                  >
                    <X size={11} />
                  </button>
                ) : null}
              </div>
            );
          })}

          {!readOnly ? (
            <div className="ml-1 flex shrink-0 items-center gap-1">
              <button
                type="button"
                title="新增空白页"
                onClick={() => handleAddPage(false)}
                className="tp-press inline-flex h-[26px] items-center gap-1 rounded-[7px] px-2 text-[11.5px] font-medium cursor-pointer transition-colors hover:bg-[var(--bg-subtle)]"
                style={{
                  background: "transparent",
                  border: "0.5px solid var(--edge-hairline)",
                  color: "var(--ink-secondary)",
                }}
              >
                <Plus size={12} />
                <span>新增页</span>
              </button>
              <button
                type="button"
                title="复制当前页"
                onClick={() => handleAddPage(true)}
                className="tp-press inline-flex h-[26px] w-[26px] items-center justify-center rounded-[7px] cursor-pointer transition-colors hover:bg-[var(--bg-subtle)]"
                style={{
                  background: "transparent",
                  border: "0.5px solid var(--edge-hairline)",
                  color: "var(--ink-secondary)",
                }}
              >
                <Copy size={11.5} />
              </button>
            </div>
          ) : null}
        </div>

        <span className="tp-tabular shrink-0 text-[11px]" style={{ color: "var(--ink-muted)" }}>
          共 {pages.length} 页{!readOnly ? " · 双击标签可重命名" : ""}
        </span>
      </div>

      {/* Inline Preset Switch Confirmation Bar */}
      {!isCustomHtmlMode && pendingPreset ? (
        <div
          className="flex shrink-0 items-center justify-between gap-3 px-4 py-2 text-[12px]"
          style={{
            background: isDark ? "rgba(234, 179, 8, 0.14)" : "#FEFCE8",
            borderBottom: isDark ? "1px solid rgba(234, 179, 8, 0.28)" : "1px solid #FDE68A",
            color: isDark ? "#FDE047" : "#854D0E",
          }}
        >
          <span>
            当前表单已有修改，切换到「{PDF_PRESET_META.find((p) => p.id === pendingPreset)?.label ?? pendingPreset}」模板将替换现有字段（可随时 ⌘Z 撤销）。
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => setPendingPreset(null)}
              className="rounded-full px-2.5 py-0.5 text-[11.5px] font-medium cursor-pointer border-0"
              style={{
                background: isDark ? "rgba(255,255,255,0.08)" : "#FFFFFF",
                color: "var(--ink-secondary)",
              }}
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => applyPresetSwitch(pendingPreset)}
              className="rounded-full px-2.5 py-0.5 text-[11.5px] font-medium text-white cursor-pointer border-0"
              style={{ background: "#D97706" }}
            >
              确认切换
            </button>
          </div>
        </div>
      ) : null}

      {isCustomHtmlMode ? (
        /* 1:1 Custom A4 HTML Studio: Optional Source Split + Live Scaled A4 Iframe Preview */
        <div className="flex flex-1 min-h-0 flex-col lg:flex-row overflow-hidden">
          {showSourceDrawer ? (
            <aside
              className="flex w-full max-h-[42vh] lg:max-h-none lg:w-[440px] xl:w-[500px] shrink-0 flex-col overflow-hidden"
              style={{
                background: "var(--bg-panel)",
                borderRight: "0.5px solid var(--edge-hairline)",
                borderBottom: "0.5px solid var(--edge-hairline)",
              }}
            >
              <div
                className="flex shrink-0 items-center justify-between gap-2 px-3.5 py-2"
                style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <Code2 size={13} style={{ color: "var(--ink-secondary)" }} />
                  <span className="text-[12px] font-semibold truncate" style={{ color: "var(--ink-primary)" }}>
                    HTML / CSS 源码
                  </span>
                  <span className="tp-tabular text-[11px]" style={{ color: "var(--ink-muted)" }}>
                    {resolvedCustomHtml.length.toLocaleString()} 字符
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  {!readOnly ? (
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="rounded px-2 py-0.5 text-[11px] font-medium cursor-pointer border-0 bg-transparent hover:bg-[var(--bg-subtle)]"
                      style={{ color: "var(--ink-secondary)" }}
                    >
                      导入文件
                    </button>
                  ) : null}
                  <button
                    type="button"
                    title="收起源码面板"
                    onClick={() => setShowSourceDrawer(false)}
                    className="inline-flex h-6 w-6 items-center justify-center rounded hover:bg-[var(--bg-subtle)] cursor-pointer border-0 bg-transparent"
                    style={{ color: "var(--ink-tertiary)" }}
                  >
                    <X size={13} />
                  </button>
                </div>
              </div>
              <textarea
                value={resolvedCustomHtml}
                disabled={readOnly}
                spellCheck={false}
                onChange={(e) => {
                  const nextHtml = e.target.value;
                  lastInlineSyncedHtmlRef.current = null;
                  commitData((prev) => ({ ...prev, mode: "custom_html", customHtml: nextHtml }));
                }}
                placeholder="<!DOCTYPE html><html>...</html>"
                className="font-mono-code flex-1 w-full resize-none border-0 bg-transparent p-3.5 text-[11.5px] leading-[1.6] outline-none"
                style={{ color: "var(--ink-primary)" }}
              />
            </aside>
          ) : null}

          <div
            ref={customPreviewWrapRef}
            className="flex flex-1 min-w-0 flex-col items-center overflow-auto px-6 py-7"
            style={{ background: isDark ? "#0E0F12" : "#ECEEF2" }}
          >
            <div className="mb-3 flex flex-wrap items-center justify-center gap-2 text-[11px]" style={{ color: "var(--ink-tertiary)" }}>
              <span className="tp-tabular">
                {data.landscape ? "A4 横向 · 297mm × 210mm" : "A4 纵向 · 210mm × 297mm"}
              </span>
              <span>·</span>
              <span className="tp-tabular">缩放 {Math.round(customScale * 100)}%</span>
              <span>·</span>
              <span>1:1 自定义 HTML 实时预览</span>
              {inlineEditMode && !readOnly ? (
                <span
                  className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-medium"
                  style={{
                    background: isDark ? "rgba(37,99,235,0.22)" : "#EFF6FF",
                    color: isDark ? "#93C5FD" : "#1D4ED8",
                    border: "0.5px solid rgba(37,99,235,0.3)",
                  }}
                >
                  <PenLine size={10.5} /> 直接点选改字已开启 · 点击画布文字即可编辑
                </span>
              ) : null}
            </div>

            <div
              className="relative shrink-0"
              style={{
                width: Math.round(customBaseWidth * customScale),
                height: Math.round(Math.max(customBaseHeight, customIframeHeight) * customScale),
              }}
            >
              <div
                className="relative overflow-hidden rounded-[3px] bg-white"
                style={{
                  width: customBaseWidth,
                  height: Math.max(customBaseHeight, customIframeHeight),
                  transform: `scale(${customScale})`,
                  transformOrigin: "top left",
                  boxShadow: isDark
                    ? "0 18px 48px rgba(0,0,0,0.55), 0 0 0 0.5px rgba(255,255,255,0.08)"
                    : "0 14px 36px rgba(15,23,42,0.12), 0 0 0 0.5px rgba(15,23,42,0.08)",
                }}
              >
                {customPageBreakOffsets.map((topPx, idx) => (
                  <div
                    key={`cpb-${idx}`}
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-0 z-20 flex items-center justify-center"
                    style={{
                      top: topPx,
                      borderTop: "1.5px dashed rgba(26, 115, 232, 0.55)",
                    }}
                  >
                    <span
                      className="-translate-y-1/2 rounded-full px-2.5 py-0.5 text-[10px] font-medium"
                      style={{
                        background: "#EFF6FF",
                        color: "#1D4ED8",
                        border: "0.5px solid rgba(29, 78, 216, 0.25)",
                      }}
                    >
                      A4 分页参考线 · 第 {idx + 1} / {idx + 2} 页
                    </span>
                  </div>
                ))}
                <iframe
                  ref={customIframeRef}
                  title="A4 自定义 HTML 1:1 预览"
                  sandbox="allow-scripts allow-same-origin allow-forms allow-modals"
                  srcDoc={iframeSrcDoc}
                  className="block border-0 bg-white"
                  style={{
                    width: customBaseWidth,
                    height: Math.max(customBaseHeight, customIframeHeight),
                  }}
                />
              </div>
            </div>
          </div>
        </div>
      ) : (
      /* Split-Pane Studio: Left Structured Form | Right A4 Vector Live Preview */
      <div className="flex flex-1 min-h-0 flex-col lg:flex-row overflow-hidden">
        {/* Left Pane: Responsive Structured Form */}
        <aside
          className="flex w-full max-h-[45vh] lg:max-h-none lg:w-[380px] xl:w-[420px] shrink-0 flex-col overflow-y-auto px-5 py-4"
          style={{
            background: "var(--bg-panel)",
            borderRight: "0.5px solid var(--edge-hairline)",
            borderBottom: "0.5px solid var(--edge-hairline)",
          }}
        >
          <div className="flex flex-col gap-5 pb-8">
            {/* Document Meta */}
            <section className="flex flex-col gap-2.5">
              <div className="flex items-center gap-1.5 text-[11.5px] font-semibold" style={{ color: "var(--ink-secondary)" }}>
                <FileText size={13} />
                <span>基础信息</span>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <label className="col-span-2">
                  <span className={fieldLabelClass} style={{ color: "var(--ink-tertiary)" }}>文档标题</span>
                  <input
                    type="text"
                    disabled={readOnly}
                    value={data.docTitle}
                    onChange={(e) => commitData((p) => ({ ...p, docTitle: e.target.value }))}
                    className={inputClass}
                  />
                </label>
                <label>
                  <span className={fieldLabelClass} style={{ color: "var(--ink-tertiary)" }}>英文副标</span>
                  <input
                    type="text"
                    disabled={readOnly}
                    value={data.docSubtitle}
                    onChange={(e) => commitData((p) => ({ ...p, docSubtitle: e.target.value }))}
                    className={inputClass}
                  />
                </label>
                <label>
                  <span className={fieldLabelClass} style={{ color: "var(--ink-tertiary)" }}>单据编号</span>
                  <input
                    type="text"
                    disabled={readOnly}
                    value={data.docNo}
                    onChange={(e) => commitData((p) => ({ ...p, docNo: e.target.value }))}
                    className={cn(inputClass, "font-mono-code")}
                  />
                </label>
                <label>
                  <span className={fieldLabelClass} style={{ color: "var(--ink-tertiary)" }}>签发日期</span>
                  <input
                    type="date"
                    disabled={readOnly}
                    value={data.issueDate}
                    onChange={(e) => commitData((p) => ({ ...p, issueDate: e.target.value }))}
                    className={cn(inputClass, "tp-tabular")}
                  />
                </label>
                <label>
                  <span className={fieldLabelClass} style={{ color: "var(--ink-tertiary)" }}>
                    {isWeekly ? "下周节点" : "截止 / 有效期"}
                  </span>
                  <input
                    type="date"
                    disabled={readOnly}
                    value={data.dueDate}
                    onChange={(e) => commitData((p) => ({ ...p, dueDate: e.target.value }))}
                    className={cn(inputClass, "tp-tabular")}
                  />
                </label>
                {!isWeekly ? (
                  <>
                    <label>
                      <span className={fieldLabelClass} style={{ color: "var(--ink-tertiary)" }}>结算币种</span>
                      <select
                        disabled={readOnly}
                        value={data.currency}
                        onChange={(e) => commitData((p) => ({ ...p, currency: e.target.value as PdfCurrency }))}
                        className={inputClass}
                      >
                        <option value="CNY">¥ 人民币 (CNY)</option>
                        <option value="USD">$ 美元 (USD)</option>
                        <option value="EUR">€ 欧元 (EUR)</option>
                      </select>
                    </label>
                    <label>
                      <span className={fieldLabelClass} style={{ color: "var(--ink-tertiary)" }}>税率 (%)</span>
                      <NumericDraftInput
                        min={0}
                        max={100}
                        disabled={readOnly}
                        value={data.taxRate}
                        onCommit={(val) => commitData((p) => ({ ...p, taxRate: val }))}
                        className={cn(inputClass, "tp-tabular")}
                      />
                    </label>
                  </>
                ) : null}
              </div>
            </section>

            {/* Parties */}
            <section
              className="flex flex-col gap-2.5 pt-4"
              style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
            >
              <div className="text-[11.5px] font-semibold" style={{ color: "var(--ink-secondary)" }}>
                {isWeekly ? "汇报与抄送方" : "双方信息"}
              </div>
              <div className="flex flex-col gap-2">
                <label>
                  <span className={fieldLabelClass} style={{ color: "var(--ink-tertiary)" }}>
                    {isWeekly ? "汇报团队 / 发起方" : "开票 / 甲方名称"}
                  </span>
                  <input
                    type="text"
                    disabled={readOnly}
                    value={data.issuerName}
                    onChange={(e) => commitData((p) => ({ ...p, issuerName: e.target.value }))}
                    className={inputClass}
                  />
                </label>
                <label>
                  <span className={fieldLabelClass} style={{ color: "var(--ink-tertiary)" }}>地址 / 联系方式</span>
                  <textarea
                    rows={2}
                    disabled={readOnly}
                    value={data.issuerMeta}
                    onChange={(e) => commitData((p) => ({ ...p, issuerMeta: e.target.value }))}
                    className="tp-input w-full resize-none px-2.5 py-1.5 text-[12px]"
                  />
                </label>
                <label>
                  <span className={fieldLabelClass} style={{ color: "var(--ink-tertiary)" }}>
                    {isWeekly ? "抄送 / 审阅方" : "客户 / 乙方名称"}
                  </span>
                  <input
                    type="text"
                    disabled={readOnly}
                    value={data.recipientName}
                    onChange={(e) => commitData((p) => ({ ...p, recipientName: e.target.value }))}
                    className={inputClass}
                  />
                </label>
                <label>
                  <span className={fieldLabelClass} style={{ color: "var(--ink-tertiary)" }}>接收方信息</span>
                  <textarea
                    rows={2}
                    disabled={readOnly}
                    value={data.recipientMeta}
                    onChange={(e) => commitData((p) => ({ ...p, recipientMeta: e.target.value }))}
                    className="tp-input w-full resize-none px-2.5 py-1.5 text-[12px]"
                  />
                </label>
              </div>
            </section>

            {/* Optional Summary / Contract Clauses */}
            <section
              className="flex flex-col gap-2 pt-4"
              style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
            >
              <label>
                <span className={fieldLabelClass} style={{ color: "var(--ink-secondary)" }}>
                  {data.preset === "contract" ? "核心条款摘要" : data.preset === "weekly_report" ? "本周亮点与下周计划" : "补充摘要（选填）"}
                </span>
                <textarea
                  rows={3}
                  disabled={readOnly}
                  value={data.summaryText}
                  onChange={(e) => commitData((p) => ({ ...p, summaryText: e.target.value }))}
                  placeholder="可选：在明细表上方展示一段高亮说明或核心条款…"
                  className="tp-input w-full resize-y px-2.5 py-1.5 text-[12px] leading-relaxed"
                />
              </label>
            </section>

            {/* Dynamic Line Items Table */}
            <section
              className="flex flex-col gap-2.5 pt-4"
              style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
            >
              <div className="flex items-center justify-between">
                <span className="text-[11.5px] font-semibold" style={{ color: "var(--ink-secondary)" }}>
                  {isWeekly ? "交付进度明细" : "费用 / 交付明细"} ({data.items.length})
                </span>
                {!readOnly ? (
                  <button
                    type="button"
                    onClick={handleAddItem}
                    className="tp-press inline-flex items-center gap-1 rounded-[7px] px-2 py-1 text-[11.5px] font-medium cursor-pointer"
                    style={{
                      background: "var(--bg-elevated)",
                      border: "0.5px solid var(--edge-hairline)",
                      color: "var(--ink-primary)",
                    }}
                  >
                    <Plus size={12} /> 添加一项
                  </button>
                ) : null}
              </div>

              <div className="flex flex-col gap-2">
                {data.items.map((item, idx) => (
                  <div
                    key={item.id}
                    className="flex flex-col gap-2 rounded-[10px] p-2.5"
                    style={{
                      background: "var(--bg-elevated)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="tp-tabular text-[11px] font-medium" style={{ color: "var(--ink-muted)" }}>
                        #{idx + 1}
                      </span>
                      {!readOnly && data.items.length > 1 ? (
                        <button
                          type="button"
                          title="移除此项"
                          onClick={() => handleRemoveItem(item.id)}
                          className="inline-flex h-5 w-5 items-center justify-center rounded hover:bg-black/10 cursor-pointer border-0 bg-transparent p-0"
                          style={{ color: "var(--ink-tertiary)" }}
                        >
                          <Trash2 size={11.5} />
                        </button>
                      ) : null}
                    </div>
                    <input
                      type="text"
                      disabled={readOnly}
                      value={item.name}
                      onChange={(e) => handleUpdateItem(item.id, { name: e.target.value })}
                      placeholder="项目名称"
                      className={inputClass}
                    />
                    <input
                      type="text"
                      disabled={readOnly}
                      value={item.spec}
                      onChange={(e) => handleUpdateItem(item.id, { spec: e.target.value })}
                      placeholder="规格 / 交付说明"
                      className={inputClass}
                    />
                    {isWeekly ? (
                      <div className="flex items-center gap-2">
                        <span className="text-[11px]" style={{ color: "var(--ink-tertiary)" }}>完成进度 (%)</span>
                        <NumericDraftInput
                          min={0}
                          max={100}
                          disabled={readOnly}
                          value={item.qty}
                          onCommit={(val) => handleUpdateItem(item.id, { qty: val })}
                          className="tp-input tp-tabular h-7 w-20 px-2 text-right text-[12px]"
                        />
                      </div>
                    ) : (
                      <div className="grid grid-cols-3 gap-2 items-end">
                        <label>
                          <span className="block mb-0.5 text-[10.5px]" style={{ color: "var(--ink-muted)" }}>数量</span>
                          <NumericDraftInput
                            min={0}
                            disabled={readOnly}
                            value={item.qty}
                            onCommit={(val) => handleUpdateItem(item.id, { qty: val })}
                            className="tp-input tp-tabular h-7 w-full px-2 text-right text-[12px]"
                          />
                        </label>
                        <label>
                          <span className="block mb-0.5 text-[10.5px]" style={{ color: "var(--ink-muted)" }}>单价</span>
                          <NumericDraftInput
                            min={0}
                            disabled={readOnly}
                            value={item.unitPrice}
                            onCommit={(val) => handleUpdateItem(item.id, { unitPrice: val })}
                            className="tp-input tp-tabular h-7 w-full px-2 text-right text-[12px]"
                          />
                        </label>
                        <div className="pb-1 text-right">
                          <div className="text-[10px]" style={{ color: "var(--ink-muted)" }}>小计</div>
                          <div className="tp-tabular text-[12px] font-semibold" style={{ color: "var(--ink-primary)" }}>
                            {formatMoney((Number(item.qty) || 0) * (Number(item.unitPrice) || 0), data.currency)}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                ))}
              </div>

              {!isWeekly ? (
                <div
                  className="flex flex-col gap-1 rounded-[10px] px-3 py-2.5 text-[12px]"
                  style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}
                >
                  <div className="flex justify-between" style={{ color: "var(--ink-secondary)" }}>
                    <span>小计</span>
                    <span className="tp-tabular">{formatMoney(totals.subtotal, data.currency)}</span>
                  </div>
                  {data.taxRate > 0 ? (
                    <div className="flex justify-between" style={{ color: "var(--ink-secondary)" }}>
                      <span>税费 ({data.taxRate}%)</span>
                      <span className="tp-tabular">{formatMoney(totals.taxAmount, data.currency)}</span>
                    </div>
                  ) : null}
                  <div
                    className="mt-1 flex justify-between pt-1.5 text-[13px] font-semibold"
                    style={{ borderTop: "0.5px solid var(--edge-hairline)", color: "var(--ink-primary)" }}
                  >
                    <span>合计总额</span>
                    <span className="tp-tabular">{formatMoney(totals.grandTotal, data.currency)}</span>
                  </div>
                </div>
              ) : null}
            </section>

            {/* Notes & Signatures */}
            <section
              className="flex flex-col gap-2.5 pt-4"
              style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
            >
              <label>
                <span className={fieldLabelClass} style={{ color: "var(--ink-tertiary)" }}>备注 / 付款说明</span>
                <textarea
                  rows={3}
                  disabled={readOnly}
                  value={data.notes}
                  onChange={(e) => commitData((p) => ({ ...p, notes: e.target.value }))}
                  className="tp-input w-full resize-y px-2.5 py-1.5 text-[12px] leading-relaxed"
                />
              </label>
              <div className="grid grid-cols-2 gap-2.5">
                <label>
                  <span className={fieldLabelClass} style={{ color: "var(--ink-tertiary)" }}>左侧签章栏</span>
                  <input
                    type="text"
                    disabled={readOnly}
                    value={data.signatureLeftLabel}
                    onChange={(e) => commitData((p) => ({ ...p, signatureLeftLabel: e.target.value }))}
                    className={inputClass}
                  />
                </label>
                <label>
                  <span className={fieldLabelClass} style={{ color: "var(--ink-tertiary)" }}>右侧签章栏</span>
                  <input
                    type="text"
                    disabled={readOnly}
                    value={data.signatureRightLabel}
                    onChange={(e) => commitData((p) => ({ ...p, signatureRightLabel: e.target.value }))}
                    className={inputClass}
                  />
                </label>
              </div>
            </section>
          </div>
        </aside>

        {/* Right Pane: Crisp Fixed-Layout A4 Vector Preview */}
        <div
          className="flex flex-1 min-w-0 flex-col items-center overflow-auto px-8 py-8"
          style={{
            background: isDark ? "#0E0F12" : "#ECEEF2",
          }}
        >
          <div className="mb-3 flex items-center gap-2 text-[11px]" style={{ color: "var(--ink-tertiary)" }}>
            <span className="tp-tabular">
              {data.landscape ? "A4 横向 · 297mm × 210mm" : "A4 纵向 · 210mm × 297mm"}
            </span>
            <span>·</span>
            <span>矢量实时预览（所见即所得）</span>
          </div>

          {/* True A4 Aspect-Ratio Vector Sheet with Dashed Page-Break Guides */}
          <div
            ref={sheetRef}
            className="relative flex shrink-0 flex-col justify-between rounded-[3px] bg-white text-[#111827]"
            style={{
              width: data.landscape ? "min(100%, 840px)" : "min(100%, 640px)",
              minHeight: singlePageHeightPx > 0 ? singlePageHeightPx : data.landscape ? 594 : 905,
              padding: "44px 46px 36px",
              boxShadow: isDark
                ? "0 18px 48px rgba(0,0,0,0.55), 0 0 0 0.5px rgba(255,255,255,0.08)"
                : "0 14px 36px rgba(15,23,42,0.12), 0 0 0 0.5px rgba(15,23,42,0.08)",
              fontFamily: '"PingFang SC", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif',
            }}
          >
            {pageBreakOffsets.map((topPx, idx) => (
              <div
                key={`pb-${idx}`}
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 z-20 flex items-center justify-center"
                style={{
                  top: topPx,
                  borderTop: "1.5px dashed rgba(26, 115, 232, 0.55)",
                }}
              >
                <span
                  className="-translate-y-1/2 rounded-full px-2.5 py-0.5 text-[10px] font-medium"
                  style={{
                    background: "#EFF6FF",
                    color: "#1D4ED8",
                    border: "0.5px solid rgba(29, 78, 216, 0.25)",
                  }}
                >
                  A4 分页参考线 · 第 {idx + 1} / {idx + 2} 页
                </span>
              </div>
            ))}
            <div>
              {/* Sheet Header */}
              <div
                className="flex items-start justify-between gap-4 pb-3.5"
                style={{ borderBottom: "1.5px solid #111827" }}
              >
                <div className="min-w-0">
                  <div
                    className="uppercase tracking-[0.14em]"
                    style={{ fontSize: 9.5, fontWeight: 600, color: "#6B7280" }}
                  >
                    {data.docSubtitle || "DOCUMENT"}
                  </div>
                  <h2
                    className="mt-1 m-0"
                    style={{ fontSize: 22, fontWeight: 700, letterSpacing: "-0.02em", color: "#111827" }}
                  >
                    {data.docTitle || "未命名模板"}
                  </h2>
                </div>
                <div className="tp-tabular shrink-0 text-right" style={{ fontSize: 10.5, lineHeight: 1.65, color: "#374151" }}>
                  <div style={{ fontSize: 12.5, fontWeight: 650, color: "#111827" }}>{data.docNo}</div>
                  <div>签发日期：{data.issueDate}</div>
                  {data.dueDate ? (
                    <div>
                      {isWeekly ? "下周节点" : "截止 / 有效期"}：{data.dueDate}
                    </div>
                  ) : null}
                </div>
              </div>

              {/* Parties Card */}
              <div
                className="mt-4 grid grid-cols-2 gap-5 rounded-[7px] px-3.5 py-2.5"
                style={{ background: "#F9FAFB", border: "0.5px solid #E5E7EB" }}
              >
                <div className="min-w-0">
                  <div style={{ fontSize: 9.5, fontWeight: 600, color: "#6B7280", letterSpacing: "0.04em" }}>
                    {isWeekly ? "汇报团队 / 发起方" : "开票 / 发起方 FROM"}
                  </div>
                  <div className="mt-1" style={{ fontSize: 12, fontWeight: 600, color: "#111827" }}>
                    {data.issuerName || "—"}
                  </div>
                  <div className="mt-0.5 whitespace-pre-wrap" style={{ fontSize: 10, color: "#4B5563", lineHeight: 1.5 }}>
                    {data.issuerMeta}
                  </div>
                </div>
                <div className="min-w-0">
                  <div style={{ fontSize: 9.5, fontWeight: 600, color: "#6B7280", letterSpacing: "0.04em" }}>
                    {isWeekly ? "抄送 / 审阅方" : "客户 / 接收方 TO"}
                  </div>
                  <div className="mt-1" style={{ fontSize: 12, fontWeight: 600, color: "#111827" }}>
                    {data.recipientName || "—"}
                  </div>
                  <div className="mt-0.5 whitespace-pre-wrap" style={{ fontSize: 10, color: "#4B5563", lineHeight: 1.5 }}>
                    {data.recipientMeta}
                  </div>
                </div>
              </div>

              {/* Optional Summary / Contract Clauses */}
              {data.summaryText.trim() ? (
                <div
                  className="mt-3.5 whitespace-pre-wrap px-3.5 py-2.5"
                  style={{
                    borderLeft: "2.5px solid #111827",
                    background: "#FAFAFA",
                    fontSize: 10.5,
                    lineHeight: 1.65,
                    color: "#374151",
                  }}
                >
                  {data.summaryText.trim()}
                </div>
              ) : null}

              {/* Items Table */}
              <table className="mt-4 w-full border-collapse" style={{ fontSize: 10.5 }}>
                <thead>
                  <tr
                    style={{
                      background: "#F3F4F6",
                      borderTop: "0.75px solid #D1D5DB",
                      borderBottom: "0.75px solid #D1D5DB",
                    }}
                  >
                    <th className="w-7 px-2 py-1.5 text-left font-semibold text-[#374151]">#</th>
                    <th className="px-2 py-1.5 text-left font-semibold text-[#374151]">
                      {isWeekly ? "重点事项 / 交付模块" : "项目名称与规格描述"}
                    </th>
                    {isWeekly ? (
                      <th className="w-24 px-2 py-1.5 text-right font-semibold text-[#374151]">完成进度</th>
                    ) : (
                      <>
                        <th className="w-14 px-2 py-1.5 text-right font-semibold text-[#374151]">数量</th>
                        <th className="w-24 px-2 py-1.5 text-right font-semibold text-[#374151]">单价</th>
                        <th className="w-24 px-2 py-1.5 text-right font-semibold text-[#374151]">小计</th>
                      </>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((item, idx) => {
                    const lineTotal = (Number(item.qty) || 0) * (Number(item.unitPrice) || 0);
                    return (
                      <tr key={item.id} style={{ borderBottom: "0.5px solid #E5E7EB" }}>
                        <td className="tp-tabular px-2 py-2 align-top text-[#9CA3AF]">{idx + 1}</td>
                        <td className="px-2 py-2 align-top">
                          <div style={{ fontWeight: 550, color: "#111827" }}>{item.name || "—"}</div>
                          {item.spec ? (
                            <div className="mt-0.5" style={{ fontSize: 9.5, color: "#6B7280", lineHeight: 1.4 }}>
                              {item.spec}
                            </div>
                          ) : null}
                        </td>
                        {isWeekly ? (
                          <td className="tp-tabular px-2 py-2 text-right align-top font-semibold text-[#111827]">
                            {Math.max(0, Math.min(100, Math.round(Number(item.qty) || 0)))}%
                          </td>
                        ) : (
                          <>
                            <td className="tp-tabular px-2 py-2 text-right align-top text-[#374151]">{item.qty}</td>
                            <td className="tp-tabular px-2 py-2 text-right align-top text-[#374151]">
                              {formatMoney(item.unitPrice, data.currency)}
                            </td>
                            <td className="tp-tabular px-2 py-2 text-right align-top font-semibold text-[#111827]">
                              {formatMoney(lineTotal, data.currency)}
                            </td>
                          </>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>

              {/* Totals Block */}
              {!isWeekly ? (
                <div className="mt-3 flex justify-end">
                  <div className="w-[210px]" style={{ fontSize: 10.5 }}>
                    <div className="flex justify-between py-1 text-[#4B5563]">
                      <span>小计 Subtotal</span>
                      <span className="tp-tabular">{formatMoney(totals.subtotal, data.currency)}</span>
                    </div>
                    {data.taxRate > 0 ? (
                      <div className="flex justify-between py-1 text-[#4B5563]">
                        <span>税费 Tax ({data.taxRate}%)</span>
                        <span className="tp-tabular">{formatMoney(totals.taxAmount, data.currency)}</span>
                      </div>
                    ) : null}
                    <div
                      className="mt-1 flex justify-between pt-1.5 font-bold text-[#111827]"
                      style={{ borderTop: "1.25px solid #111827", fontSize: 13 }}
                    >
                      <span>总计 Total</span>
                      <span className="tp-tabular">{formatMoney(totals.grandTotal, data.currency)}</span>
                    </div>
                  </div>
                </div>
              ) : null}

              {/* Notes */}
              {data.notes.trim() ? (
                <div className="mt-5 pt-2.5" style={{ borderTop: "0.5px solid #E5E7EB", fontSize: 9.5, color: "#6B7280", lineHeight: 1.6 }}>
                  <div className="mb-0.5 font-semibold text-[#374151]">备注说明</div>
                  <div className="whitespace-pre-wrap">{data.notes.trim()}</div>
                </div>
              ) : null}
            </div>

            {/* Bottom Signatures & Footer */}
            <div>
              <div className="mt-6 grid grid-cols-2 gap-10">
                <div
                  className="flex justify-between pb-1 pt-7"
                  style={{ borderBottom: "0.75px solid #9CA3AF", fontSize: 9.5, color: "#6B7280" }}
                >
                  <span>{data.signatureLeftLabel || "甲方签章"}</span>
                  <span>日期：____ / __ / __</span>
                </div>
                <div
                  className="flex justify-between pb-1 pt-7"
                  style={{ borderBottom: "0.75px solid #9CA3AF", fontSize: 9.5, color: "#6B7280" }}
                >
                  <span>{data.signatureRightLabel || "乙方签章"}</span>
                  <span>日期：____ / __ / __</span>
                </div>
              </div>
              <div
                className="mt-4 flex justify-between pt-2"
                style={{ borderTop: "0.5px solid #F3F4F6", fontSize: 8.5, color: "#9CA3AF" }}
              >
                <span>Generated by 3pace Vector PDF Studio</span>
                <span className="tp-tabular">{data.docNo}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
      )}
    </div>
  );
}
