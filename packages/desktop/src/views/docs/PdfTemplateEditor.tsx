import { toLegacyCapsule, type DocItem } from "@3pace/shared";
import { useEditorShellHistory, EditorShellToolbar } from "./shell/editorShellBridge.tsx";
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
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { useAppState } from "../../state/AppStateContext.tsx";
import { exportTemplatePdfViaServer } from "./pdf/templateExport.ts";
import { PdfReviewPanel, pendingHunksFor, type ReviewRow } from "./pdf/PdfReviewPanel.tsx";
import { describeFieldHunk } from "./pdf/pdfReview.ts";
import {
  PDF_PRESET_META,
  buildPdfTemplateHtml,
  computePdfTotals,
  createPdfTemplatePreset,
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
import { A4PagedPreview } from "./pdf/A4PagedPreview.tsx";
import { TemplateAiFillSection, TemplateBatchSection, TemplateExtractSection, TemplateLayoutSection, TemplateVariablesSection } from "./pdf/TemplateSidePanel.tsx";
import { aiTargetOptions, resolveAiTarget } from "./pdf/aiTarget.tsx";
import { buildTemplateFillCapsule, buildTemplateFillPrompt, fillBotCandidates, fillReplyFor, fillRequestForDoc, frozenFillRowsFor, newFillRequestId, resolveFillBot, type FillRequest, type FrozenFillBatch } from "./pdf/templateAiFill.ts";
import { getPdfjs } from "./pdf/pdfjsRuntime.ts";
import { PDF_LOAD_OPTIONS, PDF_MAX_BYTES_DESKTOP, isPdfHeader, readPageTextItems } from "./pdf/pdfDocumentLoader.ts";
import { groupIntoLines, lineText } from "./pdf/pdfTableExtract.ts";
import { hardenForPrint } from "./pdf/sandboxBridge.ts";
import { bindTemplate, bindTemplateForPreview, extractTemplateFields, parseBatchRows } from "./pdf/templateBinding.ts";
import { extractTemplateFromLines } from "./pdf/templateExtract.ts";
import { readTemplateLayout, withTemplateLayout, type PdfTemplateLayout } from "./pdf/templateLayout.ts";
import { measureTemplatePlan } from "./pdf/templateMeasure.ts";
import { paginateSections, type TemplateSection } from "./pdf/templatePagination.ts";
import { TEMPLATE_INPUT_DEBOUNCE_MS, useDebouncedCommit, useDebouncedValue } from "./pdf/useDebouncedCommit.ts";

const MEASURE_CONCURRENCY = 6;

/**
 * Printable export HTML for one or more template sections: every section is measured (cache hit when the preview
 * already measured the same HTML) and rendered with the SAME `paginateSections` the preview shows, then hardened.
 */
async function composePrintableTemplate(sources: readonly string[], layout: PdfTemplateLayout, landscape: boolean): Promise<string> {
  const vars = layout.variables ?? {};
  const bound = sources.map((html) => bindTemplate(html, vars, { missing: "keep" }));
  const sections: TemplateSection[] = bound.map((html) => ({ html, plan: null }));
  for (let i = 0; i < bound.length; i += MEASURE_CONCURRENCY) {
    const chunk = bound.slice(i, i + MEASURE_CONCURRENCY).map((html) => measureTemplatePlan(html, layout, landscape).promise);
    (await Promise.all(chunk)).forEach((plan, j) => {
      sections[i + j]!.plan = plan;
    });
  }
  return hardenForPrint(paginateSections(sections, layout, landscape));
}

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

/** Form-mode fields a batch row may override (CSV header / JSON keys). */
const BATCH_FORM_FIELDS = ["docTitle", "docSubtitle", "docNo", "issueDate", "dueDate", "issuerName", "issuerMeta", "recipientName", "recipientMeta", "summaryText", "notes"] as const;
const EXTRACT_MAX_PAGES = 10;

export function PdfTemplateEditor({ doc, readOnly = false }: { doc: DocItem; readOnly?: boolean }) {
  const { updateDocOptimistic, setDocsSelectionLabel, snapshot, sendMessage, docsAiThreadId, setDocsAiThreadId } = useAppState();

  const [exportingScope, setExportingScope] = useState<"current" | "all" | null>(null);
  const exporting = exportingScope !== null;
  const [exportNotice, setExportNotice] = useState<{ tone: "ok" | "err"; text: string; savedPath?: string } | null>(null);
  const [pendingPreset, setPendingPreset] = useState<PdfTemplatePresetId | null>(null);
  const [hasModifiedFields, setHasModifiedFields] = useState(false);
  const [inlineEditMode, setInlineEditMode] = useState(false);
  const [showSourceDrawer, setShowSourceDrawer] = useState(false);
  const [batchText, setBatchText] = useState("");
  const [extracting, setExtracting] = useState(false);
  const [renamingPageId, setRenamingPageId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");

  const docIdRef = useRef(doc.id);
  const lastCommittedRef = useRef(doc.content);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const layoutPersistRef = useRef<{ flush: () => void } | null>(null);
  const [layout, setLayout] = useState<PdfTemplateLayout>(() => readTemplateLayout(doc.content));
  const layoutRef = useRef(layout);
  layoutRef.current = layout;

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

      const serialized = JSON.stringify(withTemplateLayout(payload, layoutRef.current), null, 2);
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
    debounceMs: TEMPLATE_INPUT_DEBOUNCE_MS,
    readOnly,
    onCommit: handlePersist,
  });
  useEditorShellHistory({ canUndo: !readOnly && canUndo, canRedo: !readOnly && canRedo, onUndo: undo, onRedo: redo, saving: saveStatus === "saving" });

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

  useEffect(() => {
    if (renamingPageId && renameInputRef.current) {
      renameInputRef.current.focus();
      renameInputRef.current.select();
    }
  }, [renamingPageId]);

  useEffect(() => {
    setDocsSelectionLabel(isCustomHtmlMode ? "1:1 自定义 A4 HTML" : "A4 PDF 模板");
  }, [isCustomHtmlMode, setDocsSelectionLabel]);

  // Sync on doc switch or external update
  useEffect(() => {
    if (docIdRef.current !== doc.id) {
      flushHistory();
      layoutPersistRef.current?.flush(); // pending layout edits belong to the previous doc
      docIdRef.current = doc.id;
      lastCommittedRef.current = doc.content;
      const nextParsed = parsePdfTemplateData(doc.content, doc.title);
      resetHistory(nextParsed, "saved");
      setLayout(readTemplateLayout(doc.content));
      setBatchText("");
      setExportNotice(null);
      setPendingPreset(null);
      setHasModifiedFields(false);
      setInlineEditMode(false);
      setShowSourceDrawer(false);
      setRenamingPageId(null);
      // a pending fill request / frozen batch belongs to the previous template: drop it (it is also doc-scoped)
      setAiFillSent(null);
      setAiFillFrozen(null);
      setAiFillPreview(null);
      return;
    }
    if (doc.content !== lastCommittedRef.current && saveStatus !== "saving") {
      lastCommittedRef.current = doc.content;
      resetHistory(parsePdfTemplateData(doc.content, doc.title), "saved");
      setLayout(readTemplateLayout(doc.content));
      setHasModifiedFields(false);
    }
  }, [doc.id, doc.content, doc.title, flushHistory, resetHistory, saveStatus]);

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

  const handleSelectPage = useCallback(
    (pageId: string) => {
      if (pageId === activePageId) return;
      setRenamingPageId(null);
      setPendingPreset(null);
      setHasModifiedFields(false);
      setHistoryData((prev) => {
        const { pages: syncedPages } = getPdfTemplatePages(prev);
        const target = syncedPages.find((p) => p.id === pageId);
        if (!target) return prev;
        return {
          ...target.data,
          pages: syncedPages,
          activePageId: target.id,
        };
      });
    },
    [activePageId, setHistoryData],
  );

  const handleAddPage = useCallback(
    (duplicateCurrent = false) => {
      if (readOnly) return;
      setRenamingPageId(null);
      setPendingPreset(null);
      setHasModifiedFields(false);
      setHistoryData((prev) => {
        const { pages: syncedPages, activePageId: prevActiveId, activePage: curr } = getPdfTemplatePages(prev);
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
    [readOnly, setHistoryData],
  );

  const handleDeletePage = useCallback(
    (pageId: string) => {
      if (readOnly) return;
      setRenamingPageId((curr) => (curr === pageId ? null : curr));
      setPendingPreset(null);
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

  /* ---------------- layout (logo / seal / font / margins / header & footer / variables) ---------------- */
  const layoutPersist = useDebouncedCommit<PdfTemplateLayout>(() => {
    void handlePersist(dataRef.current);
  });
  layoutPersistRef.current = layoutPersist;
  const updateLayout = useCallback(
    (next: PdfTemplateLayout) => {
      if (readOnly) return;
      layoutRef.current = next;
      setLayout(next);
      layoutPersist.push(next);
    },
    [layoutPersist, readOnly],
  );

  const templateFields = useMemo(() => (isCustomHtmlMode ? extractTemplateFields(resolvedCustomHtml) : []), [isCustomHtmlMode, resolvedCustomHtml]);

  /** Inline edit from the sandbox bridge: a validated `{{field}}` key + plain text → template variable. */
  const handleInlineField = useCallback(
    (key: string, value: string) => {
      if (readOnly || !templateFields.includes(key)) return;
      const cur = layoutRef.current;
      if (cur.variables?.[key] === value) return;
      updateLayout({ ...cur, variables: { ...(cur.variables ?? {}), [key]: value } });
    },
    [readOnly, templateFields, updateLayout],
  );

  /* ---------------- chat fill-in (explicit conversation → AI JSON rows → preview → confirm → batch) ---------------- */
  const fillFields = useMemo<string[]>(() => (isCustomHtmlMode ? templateFields : [...BATCH_FORM_FIELDS]), [isCustomHtmlMode, templateFields]);
  const aiTargets = useMemo(() => aiTargetOptions(snapshot), [snapshot]);
  const [aiFillPick, setAiFillPick] = useState("");
  const aiFillTarget = resolveAiTarget(aiFillPick || docsAiThreadId, aiTargets);
  const [aiFillRequest, setAiFillRequest] = useState("");
  // The answering bot is fixed when the request is sent: the DM's bot, or the bot picked among a group's bots.
  const aiFillBots = useMemo(() => (aiFillTarget ? fillBotCandidates(snapshot, aiFillTarget) : []), [snapshot, aiFillTarget]);
  const [aiFillBotPick, setAiFillBotPick] = useState("");
  const aiFillBot = resolveFillBot(aiFillBots, aiFillBotPick);
  const [aiFillSending, setAiFillSending] = useState(false);
  // This request: the thread, its user-message id, the bot that must answer and the template (doc.id) it was made
  // for. Rows come only from that bot's reply to that message — never "the latest JSON in the thread" — and only
  // while that same template is shown (the editor instance is reused across templates).
  const [aiFillSentRaw, setAiFillSent] = useState<(FillRequest & { threadId: string }) | null>(null);
  const aiFillSent = fillRequestForDoc(aiFillSentRaw, doc.id);
  // Frozen once the user starts previewing / confirms: later replies or edits can no longer change the batch.
  const [aiFillFrozen, setAiFillFrozen] = useState<FrozenFillBatch | null>(null);
  const [aiFillPreview, setAiFillPreview] = useState<number | null>(null);
  const liveFillRows = useMemo(
    () => (aiFillSent ? (fillReplyFor(snapshot.messagesByThread?.[aiFillSent.threadId], aiFillSent, fillFields)?.rows ?? []) : []),
    [aiFillSent, snapshot.messagesByThread, fillFields],
  );
  const aiFillRows = frozenFillRowsFor(aiFillFrozen, aiFillSent, doc.id) ?? liveFillRows;
  const freezeAiFill = () => {
    if (!aiFillSent || aiFillRows.length === 0) return [];
    if (!frozenFillRowsFor(aiFillFrozen, aiFillSent, doc.id)) setAiFillFrozen({ requestId: aiFillSent.requestId, docId: aiFillSent.docId, rows: aiFillRows });
    return aiFillRows;
  };
  const previewAiFill = (index: number | null) => {
    if (index !== null) freezeAiFill();
    setAiFillPreview(index);
  };
  const confirmAiFill = () => {
    const rows = freezeAiFill();
    if (rows.length) void handleBatchExport(rows);
  };
  const previewRow = aiFillPreview !== null ? (aiFillRows[aiFillPreview] ?? null) : null;
  const pickAiFillTarget = (threadId: string) => {
    setAiFillPick(threadId);
    setDocsAiThreadId?.(threadId);
  };
  const sendAiFill = async () => {
    const threadId = aiFillTarget;
    const botId = aiFillBot;
    if (!threadId || !botId || fillFields.length === 0 || aiFillSending) return;
    setAiFillSending(true);
    const requestId = newFillRequestId();
    const docId = doc.id;
    try {
      const capsule = buildTemplateFillCapsule({ docId: doc.id, title: doc.title, fields: fillFields, baseVersionId: null });
      await sendMessage(threadId, buildTemplateFillPrompt(aiFillRequest, fillFields), {
        clientMsgId: requestId,
        targetBotId: botId,
        contextCapsule: toLegacyCapsule(capsule),
        contextCapsules: [capsule],
      });
      setAiFillSent({ threadId, requestId, botId, docId });
      setAiFillFrozen(null);
      setAiFillPreview(null);
    } catch {
      setExportNotice({ tone: "err", text: "发送失败，请重试" });
    } finally {
      setAiFillSending(false);
    }
  };

  // Preview source = exactly what the current-page export measures (bound html of buildPdfTemplateHtml), so the
  // export reuses the preview's pagination plan. Inline editing wraps placeholders in editable field spans.
  // While an AI-filled row is being previewed, it overrides the saved variables / form fields (nothing persisted).
  const rawPreviewHtml = useMemo(() => {
    const vars = { ...(layout.variables ?? {}), ...(previewRow ?? {}) };
    if (isCustomHtmlMode && inlineEditMode && !readOnly && !previewRow) return bindTemplateForPreview(sanitizeCustomPdfHtml(resolvedCustomHtml), vars);
    const patch: Partial<PdfTemplateData> = {};
    if (!isCustomHtmlMode && previewRow) for (const k of BATCH_FORM_FIELDS) if (typeof previewRow[k] === "string") patch[k] = previewRow[k];
    return bindTemplate(buildPdfTemplateHtml(isCustomHtmlMode ? pageData : { ...pageData, ...patch, mode: "form" }), vars, { missing: "keep" });
  }, [isCustomHtmlMode, inlineEditMode, readOnly, resolvedCustomHtml, pageData, layout.variables, previewRow]);
  // The debounced preview state is tagged with the doc it was computed for: after a template switch the settled
  // value of the PREVIOUS doc (e.g. its frozen AI fill) is never shown — the current doc's raw value is used
  // until its own debounce settles.
  const rawPreviewState = useMemo(() => ({ docId: doc.id, html: rawPreviewHtml, layout }), [doc.id, rawPreviewHtml, layout]);
  const settledPreview = useDebouncedValue(rawPreviewState, TEMPLATE_INPUT_DEBOUNCE_MS);
  const previewState = settledPreview.docId === doc.id ? settledPreview : rawPreviewState;
  const previewHtml = previewState.html;
  const previewLayout = previewState.layout;

  /* ---------------- batch output (rows pasted / filled by a bot in chat) ---------------- */
  const pastedBatchRows = useMemo(() => parseBatchRows(batchText), [batchText]);
  const handleBatchExport = async (rowsOverride?: Record<string, string>[]) => {
    const batchRows = rowsOverride ?? pastedBatchRows;
    if (exportingScope !== null || batchRows.length === 0) return;
    setExportingScope("all");
    setExportNotice(null);
    try {
      const current = getPdfTemplatePages(dataRef.current).activePage.data;
      const l = layoutRef.current;
      // One section per row, each paginated with its own measured plan (same renderer as the preview).
      let sources: string[];
      if (current.mode === "custom_html") {
        const tpl = sanitizeCustomPdfHtml(current.customHtml ?? "");
        sources = batchRows.map((r) => bindTemplate(tpl, { ...(l.variables ?? {}), ...r }));
      } else {
        sources = batchRows.map((r) => {
          const patch: Partial<PdfTemplateData> = {};
          for (const k of BATCH_FORM_FIELDS) if (typeof r[k] === "string") patch[k] = r[k];
          return buildPdfTemplateHtml({ ...current, ...patch, mode: "form" });
        });
      }
      const result = await exportTemplatePdfViaServer({
        docId: doc.id,
        html: await composePrintableTemplate(sources, { ...l, variables: undefined }, current.landscape),
        landscape: current.landscape,
        filename: `${(doc.title || current.docTitle || "3pace-template").trim()}-批量${batchRows.length}份.pdf`,
      });
      if (result.ok) setExportNotice({ tone: "ok", text: `已批量导出 ${batchRows.length} 份矢量 PDF`, savedPath: result.savedPath });
      else if (!result.canceled) setExportNotice({ tone: "err", text: result.error || "批量导出失败，请重试" });
    } finally {
      setExportingScope(null);
    }
  };

  /* ---------------- old PDF → reusable template ---------------- */
  const handleExtractFromPdf = async (file: File) => {
    if (readOnly || extracting) return;
    if (file.size > PDF_MAX_BYTES_DESKTOP) {
      setExportNotice({ tone: "err", text: "PDF 过大，无法提取字段" });
      return;
    }
    setExtracting(true);
    let destroy: (() => Promise<void>) | null = null;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (!isPdfHeader(bytes)) {
        setExportNotice({ tone: "err", text: "所选文件不是有效的 PDF" });
        return;
      }
      const pdfjs = await getPdfjs();
      const task = pdfjs.getDocument({ data: bytes, ...PDF_LOAD_OPTIONS });
      destroy = () => task.destroy();
      const pdf = await task.promise;
      const lines: string[] = [];
      for (let n = 1; n <= Math.min(pdf.numPages, EXTRACT_MAX_PAGES); n++) {
        for (const runs of groupIntoLines(await readPageTextItems(pdf, n))) {
          const t = lineText(runs);
          if (t) lines.push(t);
        }
      }
      if (lines.length === 0) {
        setExportNotice({ tone: "err", text: "未识别到文字（扫描件需先 OCR）" });
        return;
      }
      const extracted = extractTemplateFromLines(lines);
      const variables: Record<string, string> = { ...(layoutRef.current.variables ?? {}) };
      for (const f of extracted.fields) variables[f.key] = f.sample;
      setInlineEditMode(false);
      setShowSourceDrawer(false);
      updateLayout({ ...layoutRef.current, variables });
      commitData((prev) => ({ ...prev, mode: "custom_html", customHtml: extracted.html }));
      setExportNotice({ tone: "ok", text: `已从「${file.name}」提取 ${extracted.fields.length} 个字段` });
    } catch {
      setExportNotice({ tone: "err", text: "解析 PDF 失败" });
    } finally {
      void destroy?.().catch(() => {});
      setExtracting(false);
    }
  };

  const layoutError = useCallback((msg: string) => setExportNotice({ tone: "err", text: msg }), []);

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
      const { pages: currPages, activePage: currActive } = getPdfTemplatePages(dataRef.current);
      const currentPageData = currActive.data;
      const latestPages = currPages;
      const isMultiExport = scope === "all" && latestPages.length > 1;
      const html = await composePrintableTemplate(
        isMultiExport ? latestPages.map((p) => buildPdfTemplateHtml(p.data)) : [buildPdfTemplateHtml(currentPageData)],
        layoutRef.current,
        isMultiExport ? Boolean(latestPages[0]?.data.landscape) : currentPageData.landscape,
      );
      const baseName = isMultiExport
        ? `${(doc.title || currentPageData.docTitle || "3pace-template").trim()}-全部${latestPages.length}页`
        : currentPageData.mode === "custom_html"
          ? (latestPages.length > 1 ? currActive.name : doc.title || currentPageData.docNo || "3pace-custom-a4").trim()
          : (latestPages.length > 1 ? currActive.name : currentPageData.docNo || doc.title || "3pace-template").trim();
      const filename = `${baseName}.pdf`;
      const result = await exportTemplatePdfViaServer({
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

  const fieldLabelClass = "block mb-1 text-[11px] font-medium";
  const inputClass =
    "tp-input w-full text-[12.5px] h-[30px] px-2.5";

  const fieldReviewRows: ReviewRow[] = pendingHunksFor(snapshot?.reviewDiffs, doc.id).flatMap(({ reviewId, hunk }) => {
    const changes = describeFieldHunk(hunk);
    if (changes.length === 0) return [];
    return [
      {
        reviewId,
        hunk,
        content: (
          <span className="flex min-w-0 flex-wrap gap-x-3">
            {changes.map((c) => (
              <span key={c.key} className="min-w-0 truncate">
                <span style={{ color: "var(--ink-tertiary)" }}>{c.key}：</span>
                {c.before !== undefined ? <span style={{ textDecoration: "line-through", color: "var(--ink-tertiary)" }}>{c.before}</span> : null}
                {c.before !== undefined && c.after !== undefined ? " → " : null}
                {c.after !== undefined ? <span>{c.after}</span> : null}
              </span>
            ))}
          </span>
        ),
      },
    ];
  });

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

      {/* Top tools — portaled into the 44px EditorShell bar when hosted by the shell */}
      <EditorShellToolbar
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
          ) : null}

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
      </EditorShellToolbar>
      <PdfReviewPanel dataAttr="tp" rows={fieldReviewRows} />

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
            background: "color-mix(in srgb, var(--status-warning) 10%, var(--bg-canvas))",
            borderBottom: "0.5px solid color-mix(in srgb, var(--status-warning) 35%, transparent)",
            color: "var(--ink-primary)",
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
                background: "var(--bg-elevated)",
                color: "var(--ink-secondary)",
              }}
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => applyPresetSwitch(pendingPreset)}
              className="rounded-full px-2.5 py-0.5 text-[11.5px] font-medium cursor-pointer border-0"
              style={{ background: "var(--accent)", color: "var(--accent-ink)" }}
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
                  commitData((prev) => ({ ...prev, mode: "custom_html", customHtml: nextHtml }));
                }}
                placeholder="<!DOCTYPE html><html>...</html>"
                className="font-mono-code flex-1 w-full resize-none border-0 bg-transparent p-3.5 text-[11.5px] leading-[1.6] outline-none"
                style={{ color: "var(--ink-primary)" }}
              />
            </aside>
          ) : (
            <aside
              className="flex w-full max-h-[45vh] lg:max-h-none lg:w-[340px] xl:w-[380px] shrink-0 flex-col overflow-y-auto px-5 pb-8 pt-0"
              style={{
                background: "var(--bg-panel)",
                borderRight: "0.5px solid var(--edge-hairline)",
                borderBottom: "0.5px solid var(--edge-hairline)",
              }}
            >
              <div className="flex flex-col gap-5">
                <TemplateVariablesSection
                  fields={templateFields}
                  values={layout.variables ?? {}}
                  readOnly={readOnly}
                  onChange={(variables) => updateLayout({ ...layout, variables })}
                />
            <TemplateLayoutSection layout={layout} readOnly={readOnly} onChange={updateLayout} onError={layoutError} />
            <TemplateAiFillSection
              fields={fillFields}
              targets={aiTargets}
              target={aiFillTarget}
              onTarget={pickAiFillTarget}
              bots={aiFillBots}
              bot={aiFillBot}
              onBot={setAiFillBotPick}
              request={aiFillRequest}
              onRequest={setAiFillRequest}
              onSend={() => void sendAiFill()}
              sending={aiFillSending}
              waiting={aiFillSent !== null}
              rows={aiFillRows}
              previewIndex={aiFillPreview}
              onPreview={previewAiFill}
              onConfirm={confirmAiFill}
              exporting={exportingScope !== null}
              disabled={false}
            />
            <TemplateBatchSection
              text={batchText}
              rowsCount={pastedBatchRows.length}
              busy={exportingScope !== null}
              disabled={false}
              onText={setBatchText}
              onExport={() => void handleBatchExport()}
            />
            <TemplateExtractSection disabled={readOnly} busy={extracting} onFile={(f) => void handleExtractFromPdf(f)} />
              </div>
            </aside>
          )}

          <A4PagedPreview
            source={previewHtml}
            layout={previewLayout}
            landscape={data.landscape}
            editable={inlineEditMode && !readOnly}
            fields={templateFields}
            onField={handleInlineField}
            title="A4 自定义 HTML 1:1 预览"
          />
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
                    data-tp-field="docTitle"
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
            <TemplateLayoutSection layout={layout} readOnly={readOnly} onChange={updateLayout} onError={layoutError} />
            <TemplateAiFillSection
              fields={fillFields}
              targets={aiTargets}
              target={aiFillTarget}
              onTarget={pickAiFillTarget}
              bots={aiFillBots}
              bot={aiFillBot}
              onBot={setAiFillBotPick}
              request={aiFillRequest}
              onRequest={setAiFillRequest}
              onSend={() => void sendAiFill()}
              sending={aiFillSending}
              waiting={aiFillSent !== null}
              rows={aiFillRows}
              previewIndex={aiFillPreview}
              onPreview={previewAiFill}
              onConfirm={confirmAiFill}
              exporting={exportingScope !== null}
              disabled={false}
            />
            <TemplateBatchSection
              text={batchText}
              rowsCount={pastedBatchRows.length}
              busy={exportingScope !== null}
              disabled={false}
              onText={setBatchText}
              onExport={() => void handleBatchExport()}
            />
            <TemplateExtractSection disabled={readOnly} busy={extracting} onFile={(f) => void handleExtractFromPdf(f)} />
          </div>
        </aside>

        {/* Right Pane: the real export HTML, rendered in the opaque-origin A4 sandbox */}
        <A4PagedPreview source={previewHtml} layout={previewLayout} landscape={data.landscape} title="A4 模板实时预览" />
      </div>
      )}
    </div>
  );
}
