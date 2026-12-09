import type { CellAlign, DocItem, SheetTab } from "@3pace/shared";
import { useEditorShellHistory } from "./shell/editorShellBridge.tsx";
import { cn } from "@3pace/ui";
import { GripVertical, Plus, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  colIndexToLetter,
  createSheetEvalCache,
  shiftSheetReferences,
  evaluateSheetCell,
  formatCellDisplay,
  formatCoordLabel,
  letterToColIndex,
} from "../../lib/formulas.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
import { copyItemsToSystemClipboard, getDocExportUrl } from "../../lib/api.ts";
import { ForwardMessageModal, type ForwardMessageTarget } from "../messages/ForwardMessageModal.tsx";
import { exportHtmlAsVectorPdf } from "./docTemplates.ts";
import {
  SheetToolbar,
  resolveCellDisplayFormat,
  type RichSheetCell,
  type SheetViewMode,
} from "./SheetToolbar.tsx";

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

const ROW_HEIGHT = 30;
const VIRTUAL_OVERSCAN = 12;
const MACOS_SHEET_FONT = '"PingFang SC", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif';
const KANBAN_COL_RE = /状态|阶段|分类|进度|优先级|看板|status|stage|category|lane|phase|state/i;

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const commaIdx = result.indexOf(",");
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(reader.error ?? new Error("读取文件失败"));
    reader.readAsDataURL(file);
  });
}

function detectDefaultKanbanCol(rows: SheetTab["rows"], colCount: number): number {
  const headerRow = rows[0] ?? [];
  for (let c = 0; c < colCount; c += 1) {
    const label = (headerRow[c]?.raw ?? "").trim();
    if (label && KANBAN_COL_RE.test(label)) return c;
  }
  // Fallback: find a column with repeated categorical string values
  const startRow = rows.length > 1 ? 1 : 0;
  const sampleEnd = Math.min(rows.length, startRow + 80);
  let bestCol = colCount > 1 ? 1 : 0;
  let bestScore = -1;
  for (let c = 0; c < colCount; c += 1) {
    const unique = new Set<string>();
    let nonEmpty = 0;
    for (let r = startRow; r < sampleEnd; r += 1) {
      const v = (rows[r]?.[c]?.raw ?? "").trim();
      if (!v) continue;
      nonEmpty += 1;
      unique.add(v);
    }
    if (nonEmpty >= 2 && unique.size >= 1 && unique.size <= 12) {
      const score = nonEmpty - unique.size;
      if (score > bestScore) {
        bestScore = score;
        bestCol = c;
      }
    }
  }
  return bestCol;
}

function parseCsvText(csvText: string): string[][] {
  const cleaned = csvText.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && cleaned[i + 1] === "\n") i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((v) => v.trim() !== ""));
}

function formatRichCellDisplay(value: string | number, cell: RichSheetCell): string {
  if (value === "" || value === "#ERR" || value === "#REF!") return String(value);
  const fmt = resolveCellDisplayFormat(cell);
  const strVal = String(value).trim();
  const numeric =
    typeof value === "number" ? value : Number.parseFloat(strVal.replace(/[¥$,%\s,]/g, ""));
  const isStrictNumeric =
    Number.isFinite(numeric) &&
    (typeof value === "number" || /^[¥$]?-?\d[\d,]*(\.\d+)?%?$/.test(strVal));

  if (!isStrictNumeric || fmt === "plain") {
    return formatCellDisplay(value, "plain");
  }
  if (fmt === "currency_cny") {
    return `¥${numeric.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  if (fmt === "decimal") {
    return numeric.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  if (fmt === "currency_usd") {
    return formatCellDisplay(numeric, "currency_usd");
  }
  if (fmt === "percent") {
    return formatCellDisplay(value, "percent");
  }
  return formatCellDisplay(numeric, "number");
}

function tryExtractNumeric(value: string | number, raw: string): number | null {
  if (!raw.trim() || value === "" || value === "#ERR" || value === "#REF!") return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const trimmed = value.trim();
  if (!/^[¥$]?-?\d[\d,]*(\.\d+)?%?$/.test(trimmed)) return null;
  const parsed = Number.parseFloat(trimmed.replace(/[¥$,%\s,]/g, ""));
  return Number.isFinite(parsed) ? parsed : null;
}

function exportRichSheetCsv(tab: SheetTab): string {
  const cache = createSheetEvalCache(tab.rows);
  return tab.rows
    .map((row, rIdx) =>
      row
        .map((rawCell, cIdx) => {
          const cell = rawCell as RichSheetCell;
          const evaluated = cache.get(rIdx, cIdx);
          const text = formatRichCellDisplay(evaluated, cell);
          if (/[",\n]/.test(text)) {
            return `"${text.replace(/"/g, '""')}"`;
          }
          return text;
        })
        .join(","),
    )
    .join("\n");
}

function cloneSingleTab(t: SheetTab): SheetTab {
  return {
    ...t,
    frozenRows: t.frozenRows ?? 0,
    frozenCols: t.frozenCols ?? 0,
    colWidths: { ...(t.colWidths ?? {}) },
    rows: (Array.isArray(t.rows) ? t.rows : []).map((r) => (Array.isArray(r) ? r.map((c) => ({ ...c })) : [])),
  };
}

function cloneSheets(tabs: SheetTab[]): SheetTab[] {
  return tabs.map(cloneSingleTab);
}

type SheetUndoEntry =
  | { kind: "tab"; tabId: string; tab: SheetTab }
  | { kind: "workbook"; sheets: SheetTab[] };

function shiftFormulaRefs(formula: string, rowDelta: number, colDelta: number): string {
  if (!formula.trim().startsWith("=")) return formula;
  return formula.replace(/(\$?)([A-Za-z]{1,3})(\$?)(\d{1,6})/g, (match, colAbs: string, colLetters: string, rowAbs: string, rowNumStr: string) => {
    const colIdx = letterToColIndex(colLetters);
    const rowIdx = Number.parseInt(rowNumStr, 10) - 1;
    if (colIdx < 0 || rowIdx < 0 || !Number.isFinite(rowIdx)) return match;
    const nextCol = colAbs ? colIdx : Math.max(0, colIdx + colDelta);
    const nextRow = rowAbs ? rowIdx : Math.max(0, rowIdx + rowDelta);
    return `${colAbs}${colIndexToLetter(nextCol)}${rowAbs}${nextRow + 1}`;
  });
}

function computeAutofillValue(
  sourceRawValues: string[],
  stepIndex: number,
  rowDeltaFromLast: number,
  colDeltaFromLast: number,
): string {
  if (sourceRawValues.length === 0) return "";
  // Detect pure numeric sequence when >= 2 source cells
  if (sourceRawValues.length >= 2) {
    const parsedNums = sourceRawValues.map((s) => {
      const t = s.trim();
      return /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : null;
    });
    if (parsedNums.every((n): n is number => n !== null)) {
      const diffs: number[] = [];
      for (let i = 1; i < parsedNums.length; i += 1) {
        diffs.push(parsedNums[i]! - parsedNums[i - 1]!);
      }
      const step = diffs[diffs.length - 1]!;
      const isLinear = diffs.every((d) => Math.abs(d - step) < 1e-9);
      if (isLinear) {
        const nextVal = parsedNums[parsedNums.length - 1]! + step * (stepIndex + 1);
        const rounded = Math.round(nextVal * 1e9) / 1e9;
        return String(rounded);
      }
    }
  }

  const baseIdx = stepIndex % sourceRawValues.length;
  const baseRaw = sourceRawValues[baseIdx] ?? "";
  if (baseRaw.trim().startsWith("=")) {
    const srcOffsetFromEnd = sourceRawValues.length - 1 - baseIdx;
    const rShift = rowDeltaFromLast !== 0 ? rowDeltaFromLast + srcOffsetFromEnd : 0;
    const cShift = colDeltaFromLast !== 0 ? colDeltaFromLast + srcOffsetFromEnd : 0;
    return shiftFormulaRefs(baseRaw, rShift, cShift);
  }
  return baseRaw;
}

interface AutofillDragState {
  srcMinR: number;
  srcMaxR: number;
  srcMinC: number;
  srcMaxC: number;
  targetR: number;
  targetC: number;
}

const DEFAULT_SHEET: SheetTab = {
  id: "sheet-1",
  title: "Sheet1",
  frozenRows: 1,
  frozenCols: 0,
  colWidths: {},
  rows: Array.from({ length: 14 }, (_, r) =>
    Array.from({ length: 8 }, (__, c) => ({
      raw: r === 0 ? `列 ${colIndexToLetter(c)}` : "",
      bold: r === 0,
      align: "left" as const,
    })),
  ),
};

interface ActiveCellEdit {
  r: number;
  c: number;
  draft: string;
  originalRaw: string;
}

export function SheetEditor({ doc, readOnly = false }: { doc: DocItem; readOnly?: boolean }) {
  const {
    snapshot,
    theme,
    updateDocOptimistic,
    setDocsSelectionLabel,
    resolveReview,
    refreshSnapshot,
    openDocInWorkspace,
  } = useAppState();
  const isDark = theme === "dark";

  const sheets = useMemo(
    () =>
      doc.sheets && doc.sheets.length > 0
        ? doc.sheets.map((t, idx) => ({
            ...t,
            id: t.id || `sheet-${idx + 1}`,
            title: t.title || `Sheet${idx + 1}`,
            frozenRows: t.frozenRows ?? 0,
            frozenCols: t.frozenCols ?? 0,
            colWidths: t.colWidths ?? {},
            rows: Array.isArray(t.rows) && t.rows.length > 0 ? t.rows : [[{ raw: "" }]],
          }))
        : [DEFAULT_SHEET],
    [doc.sheets],
  );
  const [activeTabId, setActiveTabId] = useState<string>(sheets[0]!.id);
  const activeTab = sheets.find((s) => s.id === activeTabId) ?? sheets[0]!;

  const [viewMode, setViewMode] = useState<SheetViewMode>("table");
  const [kanbanGroupCol, setKanbanGroupCol] = useState<number | null>(null);
  const [draggingRowIdx, setDraggingRowIdx] = useState<number | null>(null);
  const [dragOverLane, setDragOverLane] = useState<string | null>(null);
  const [importingXlsx, setImportingXlsx] = useState(false);
  const [exportingXlsx, setExportingXlsx] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [copiedSheet, setCopiedSheet] = useState(false);
  const [forwardTarget, setForwardTarget] = useState<ForwardMessageTarget | null>(null);
  const [ioNotice, setIoNotice] = useState<string | null>(null);

  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(640);

  const [selStart, setSelStart] = useState<{ r: number; c: number }>({ r: 0, c: 0 });
  const [selEnd, setSelEnd] = useState<{ r: number; c: number }>({ r: 0, c: 0 });
  const [editingCell, setEditingCell] = useState<ActiveCellEdit | null>(null);
  const [formulaEdit, setFormulaEdit] = useState<ActiveCellEdit | null>(null);
  const [undoStack, setUndoStack] = useState<SheetUndoEntry[]>([]);
  const [redoStack, setRedoStack] = useState<SheetUndoEntry[]>([]);
  const [autofillDrag, setAutofillDrag] = useState<AutofillDragState | null>(null);
  const [renamingTabId, setRenamingTabId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [resizingCol, setResizingCol] = useState<{
    col: number;
    startX: number;
    startWidth: number;
    width: number;
  } | null>(null);

  const gridRef = useRef<HTMLDivElement | null>(null);
  const cellInputRef = useRef<HTMLInputElement | null>(null);
  const isDraggingSelRef = useRef(false);
  const editHandledRef = useRef(false);
  const docIdRef = useRef(doc.id);
  const undoStackRef = useRef(undoStack);
  undoStackRef.current = undoStack;
  const redoStackRef = useRef(redoStack);
  redoStackRef.current = redoStack;
  const autofillDragRef = useRef(autofillDrag);
  autofillDragRef.current = autofillDrag;
  const resizingColRef = useRef(resizingCol);
  resizingColRef.current = resizingCol;
  const formulaEditRef = useRef(formulaEdit);
  formulaEditRef.current = formulaEdit;

  // Reset per-doc transient state on doc switch
  useEffect(() => {
    if (docIdRef.current !== doc.id) {
      docIdRef.current = doc.id;
      setUndoStack([]);
      setRedoStack([]);
      setEditingCell(null);
      setFormulaEdit(null);
      setSelStart({ r: 0, c: 0 });
      setSelEnd({ r: 0, c: 0 });
      setKanbanGroupCol(null);
      setIoNotice(null);
      setScrollTop(0);
      if (gridRef.current) gridRef.current.scrollTop = 0;
      setActiveTabId(sheets[0]!.id);
    } else if (!sheets.some((s) => s.id === activeTabId)) {
      setActiveTabId(sheets[0]!.id);
    }
  }, [doc.id, sheets, activeTabId]);

  // Reset vertical scroll when switching sheet tabs
  useEffect(() => {
    setScrollTop(0);
    if (gridRef.current) {
      gridRef.current.scrollTop = 0;
    }
  }, [activeTabId]);

  // Measure scroll viewport height for virtualized row rendering
  useEffect(() => {
    const el = gridRef.current;
    if (!el || viewMode !== "table") return;
    const updateHeight = () => {
      const h = el.clientHeight;
      if (h > 0) setViewportHeight(h);
    };
    updateHeight();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(updateHeight);
    ro.observe(el);
    return () => ro.disconnect();
  }, [viewMode]);

  const rowCount = Math.max(1, activeTab.rows.length);
  const colCount = useMemo(() => {
    let maxCols = 6;
    for (let i = 0; i < activeTab.rows.length; i += 1) {
      const len = activeTab.rows[i]?.length ?? 0;
      if (len > maxCols) maxCols = len;
    }
    return maxCols;
  }, [activeTab.rows]);

  // Memoized per-render-pass formula evaluation cache (O(1) on chained formulas across 10k+ rows)
  const evalCache = useMemo(() => createSheetEvalCache(activeTab.rows), [activeTab.rows]);

  // Keep active cell visible when navigating with keyboard in virtualized grid
  useEffect(() => {
    if (viewMode !== "table") return;
    const el = gridRef.current;
    if (!el) return;
    const frozenCount = Math.max(0, Math.min(activeTab.frozenRows, rowCount));
    if (selStart.r < frozenCount) return;
    const dataRowIdx = selStart.r - frozenCount;
    const rowTop = dataRowIdx * ROW_HEIGHT;
    const rowBottom = rowTop + ROW_HEIGHT;
    const stickyOffset = 26 + frozenCount * ROW_HEIGHT;
    const visibleH = Math.max(ROW_HEIGHT, el.clientHeight - stickyOffset);
    if (rowTop < el.scrollTop) {
      el.scrollTop = rowTop;
    } else if (rowBottom > el.scrollTop + visibleH) {
      el.scrollTop = Math.max(0, rowBottom - visibleH);
    }
  }, [selStart.r, activeTab.frozenRows, rowCount, viewMode]);

  // Clamp selection when rows/cols shrink
  const safeStartR = Math.min(selStart.r, rowCount - 1);
  const safeStartC = Math.min(selStart.c, colCount - 1);
  const safeEndR = Math.min(selEnd.r, rowCount - 1);
  const safeEndC = Math.min(selEnd.c, colCount - 1);

  const minR = Math.min(safeStartR, safeEndR);
  const maxR = Math.max(safeStartR, safeEndR);
  const minC = Math.min(safeStartC, safeEndC);
  const maxC = Math.max(safeStartC, safeEndC);
  const coordLabel = formatCoordLabel(minR, minC, maxR, maxC);

  useEffect(() => {
    setDocsSelectionLabel(coordLabel);
  }, [coordLabel, setDocsSelectionLabel]);

  // Global mouseup to end drag-selection
  useEffect(() => {
    const onMouseUp = () => {
      isDraggingSelRef.current = false;
    };
    window.addEventListener("mouseup", onMouseUp);
    return () => window.removeEventListener("mouseup", onMouseUp);
  }, []);

  const primaryCell: RichSheetCell = (activeTab.rows[safeStartR]?.[safeStartC] as RichSheetCell | undefined) ?? {
    raw: "",
  };

  const maxUndoEntries = activeTab.rows.length > 2000 ? 20 : 45;

  const commitSheets = useCallback(
    (nextSheets: SheetTab[], recordUndo = true) => {
      if (readOnly) return;
      if (recordUndo) {
        setUndoStack((prev) => [...prev.slice(-(maxUndoEntries - 1)), { kind: "workbook", sheets: cloneSheets(sheets) }]);
        setRedoStack([]);
      }
      void updateDocOptimistic(doc.id, { sheets: nextSheets });
    },
    [doc.id, maxUndoEntries, readOnly, sheets, updateDocOptimistic],
  );

  const commitTabPatch = useCallback(
    (updater: (tab: SheetTab) => SheetTab, recordUndo = true) => {
      if (readOnly) return;
      if (recordUndo) {
        const snapshotEntry: SheetUndoEntry = {
          kind: "tab",
          tabId: activeTab.id,
          tab: cloneSingleTab(activeTab),
        };
        setUndoStack((prev) => [...prev.slice(-(maxUndoEntries - 1)), snapshotEntry]);
        setRedoStack([]);
      }
      const next = sheets.map((t) => (t.id === activeTab.id ? updater(t) : t));
      void updateDocOptimistic(doc.id, { sheets: next });
    },
    [activeTab, doc.id, maxUndoEntries, readOnly, sheets, updateDocOptimistic],
  );

  // Autofill handle drag completion (mouseup)
  useEffect(() => {
    if (!autofillDrag) return;
    const onMouseUp = () => {
      const drag = autofillDragRef.current;
      autofillDragRef.current = null;
      setAutofillDrag(null);
      if (!drag || readOnly) return;

      const { srcMinR, srcMaxR, srcMinC, srcMaxC, targetR, targetC } = drag;
      const downDelta = Math.max(0, targetR - srcMaxR);
      const rightDelta = Math.max(0, targetC - srcMaxC);
      if (downDelta === 0 && rightDelta === 0) return;

      if (downDelta >= rightDelta) {
        // Fill down
        const fillEndR = targetR;
        commitTabPatch((tab) => {
          const nextRows = tab.rows.map((r) => [...r]);
          for (let r = srcMaxR + 1; r <= fillEndR; r += 1) {
            const row = nextRows[r] ? [...nextRows[r]!] : [];
            const neededCols = Math.max(row.length, colCount, srcMaxC + 1);
            while (row.length < neededCols) row.push({ raw: "" });
            const stepIdx = r - (srcMaxR + 1);
            for (let c = srcMinC; c <= srcMaxC; c += 1) {
              const srcRaws: string[] = [];
              for (let sr = srcMinR; sr <= srcMaxR; sr += 1) {
                srcRaws.push(tab.rows[sr]?.[c]?.raw ?? "");
              }
              const templateCell = (tab.rows[srcMinR + (stepIdx % (srcMaxR - srcMinR + 1))]?.[c] ?? { raw: "" }) as RichSheetCell;
              const nextRaw = computeAutofillValue(srcRaws, stepIdx, stepIdx + 1, 0);
              row[c] = { ...templateCell, raw: nextRaw };
            }
            nextRows[r] = row;
          }
          return { ...tab, rows: nextRows };
        });
        setSelStart({ r: srcMinR, c: srcMinC });
        setSelEnd({ r: fillEndR, c: srcMaxC });
      } else {
        // Fill right
        const fillEndC = targetC;
        commitTabPatch((tab) => {
          const nextRows = tab.rows.map((r, ri) => {
            if (ri < srcMinR || ri > srcMaxR) return r;
            const row = [...r];
            const neededCols = Math.max(row.length, colCount, fillEndC + 1);
            while (row.length < neededCols) row.push({ raw: "" });
            const srcRaws: string[] = [];
            for (let sc = srcMinC; sc <= srcMaxC; sc += 1) {
              srcRaws.push(tab.rows[ri]?.[sc]?.raw ?? "");
            }
            for (let c = srcMaxC + 1; c <= fillEndC; c += 1) {
              const stepIdx = c - (srcMaxC + 1);
              const templateCell = (tab.rows[ri]?.[srcMinC + (stepIdx % (srcMaxC - srcMinC + 1))] ?? { raw: "" }) as RichSheetCell;
              const nextRaw = computeAutofillValue(srcRaws, stepIdx, 0, stepIdx + 1);
              row[c] = { ...templateCell, raw: nextRaw };
            }
            return row;
          });
          return { ...tab, rows: nextRows };
        });
        setSelStart({ r: srcMinR, c: srcMinC });
        setSelEnd({ r: srcMaxR, c: fillEndC });
      }
    };
    window.addEventListener("mouseup", onMouseUp);
    return () => window.removeEventListener("mouseup", onMouseUp);
  }, [autofillDrag !== null, colCount, commitTabPatch, readOnly]);

  // Column width resize drag handlers
  useEffect(() => {
    if (!resizingCol) return;
    const onMove = (e: MouseEvent) => {
      const curr = resizingColRef.current;
      if (!curr) return;
      const nextWidth = Math.max(56, Math.min(480, Math.round(curr.startWidth + (e.clientX - curr.startX))));
      const next = { ...curr, width: nextWidth };
      resizingColRef.current = next;
      setResizingCol(next);
    };
    const onUp = () => {
      const curr = resizingColRef.current;
      resizingColRef.current = null;
      setResizingCol(null);
      if (curr && curr.width !== curr.startWidth) {
        commitTabPatch((tab) => ({
          ...tab,
          colWidths: { ...tab.colWidths, [curr.col]: curr.width },
        }));
      }
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [resizingCol?.col, resizingCol?.startX, resizingCol?.startWidth, commitTabPatch]);

  const handleUndo = useCallback(() => {
    if (readOnly) return;
    const prev = undoStackRef.current;
    if (prev.length === 0) return;
    const last = prev[prev.length - 1]!;
    const nextUndo = prev.slice(0, -1);

    let nextSheets: SheetTab[];
    let redoEntry: SheetUndoEntry;
    if (last.kind === "tab") {
      const currentTab = sheets.find((s) => s.id === last.tabId);
      redoEntry = currentTab
        ? { kind: "tab", tabId: last.tabId, tab: cloneSingleTab(currentTab) }
        : { kind: "workbook", sheets: cloneSheets(sheets) };
      nextSheets = sheets.map((s) => (s.id === last.tabId ? last.tab : s));
    } else {
      redoEntry = { kind: "workbook", sheets: cloneSheets(sheets) };
      nextSheets = last.sheets;
    }

    const nextRedo = [redoEntry, ...redoStackRef.current.slice(0, maxUndoEntries - 1)];
    undoStackRef.current = nextUndo;
    redoStackRef.current = nextRedo;
    setUndoStack(nextUndo);
    setRedoStack(nextRedo);
    setEditingCell(null);
    formulaEditRef.current = null;
    setFormulaEdit(null);
    void updateDocOptimistic(doc.id, { sheets: nextSheets });
  }, [doc.id, maxUndoEntries, readOnly, sheets, updateDocOptimistic]);

  const handleRedo = useCallback(() => {
    if (readOnly) return;
    const prev = redoStackRef.current;
    if (prev.length === 0) return;
    const next = prev[0]!;
    const nextRedo = prev.slice(1);

    let nextSheets: SheetTab[];
    let undoEntry: SheetUndoEntry;
    if (next.kind === "tab") {
      const currentTab = sheets.find((s) => s.id === next.tabId);
      undoEntry = currentTab
        ? { kind: "tab", tabId: next.tabId, tab: cloneSingleTab(currentTab) }
        : { kind: "workbook", sheets: cloneSheets(sheets) };
      nextSheets = sheets.map((s) => (s.id === next.tabId ? next.tab : s));
    } else {
      undoEntry = { kind: "workbook", sheets: cloneSheets(sheets) };
      nextSheets = next.sheets;
    }

    const nextUndo = [...undoStackRef.current.slice(-(maxUndoEntries - 1)), undoEntry];
    undoStackRef.current = nextUndo;
    redoStackRef.current = nextRedo;
    setUndoStack(nextUndo);
    setRedoStack(nextRedo);
    setEditingCell(null);
    formulaEditRef.current = null;
    setFormulaEdit(null);
    void updateDocOptimistic(doc.id, { sheets: nextSheets });
  }, [doc.id, maxUndoEntries, readOnly, sheets, updateDocOptimistic]);
  useEditorShellHistory({
    canUndo: !readOnly && undoStack.length > 0,
    canRedo: !readOnly && redoStack.length > 0,
    onUndo: handleUndo,
    onRedo: handleRedo,
  });

  const commitActiveEdit = useCallback(
    (edit: ActiveCellEdit | null, move?: "down" | "right" | "left") => {
      if (!edit || readOnly) {
        setEditingCell(null);
        formulaEditRef.current = null;
        setFormulaEdit(null);
        return;
      }
      const changed = edit.draft !== edit.originalRaw;
      const appendRow = move === "down" && edit.r + 1 >= activeTab.rows.length;

      if (changed || appendRow) {
        commitTabPatch((tab) => {
          const neededRows = Math.max(tab.rows.length, edit.r + 1 + (appendRow ? 1 : 0));
          const nextRows = Array.from({ length: neededRows }, (_, ri) => {
            const row = tab.rows[ri] ?? [];
            if (ri === edit.r && changed) {
              const neededCols = Math.max(row.length, colCount, edit.c + 1);
              return Array.from({ length: neededCols }, (__, ci) =>
                ci === edit.c ? { ...(row[ci] ?? { raw: "" }), raw: edit.draft } : (row[ci] ?? { raw: "" }),
              );
            }
            return row.length > 0 ? row : Array.from({ length: colCount }, () => ({ raw: "" }));
          });
          return { ...tab, rows: nextRows };
        }, changed);
      }

      setEditingCell(null);
      formulaEditRef.current = null;
      setFormulaEdit(null);

      if (move === "down") {
        const nextR = edit.r + 1;
        setSelStart({ r: nextR, c: edit.c });
        setSelEnd({ r: nextR, c: edit.c });
      } else if (move === "right") {
        const nextC = Math.min(colCount - 1, edit.c + 1);
        setSelStart({ r: edit.r, c: nextC });
        setSelEnd({ r: edit.r, c: nextC });
      } else if (move === "left") {
        const nextC = Math.max(0, edit.c - 1);
        setSelStart({ r: edit.r, c: nextC });
        setSelEnd({ r: edit.r, c: nextC });
      }

      window.requestAnimationFrame(() => {
        gridRef.current?.focus({ preventScroll: true });
      });
    },
    [activeTab.rows.length, colCount, commitTabPatch],
  );

  const applyCellsStyle = useCallback(
    (patch: Partial<RichSheetCell>, wholeSheet = false) => {
      commitTabPatch((tab) => ({
        ...tab,
        rows: tab.rows.map((row, r) => {
          const padded = Array.from({ length: Math.max(row.length, colCount) }, (_, ci) => (row[ci] ?? { raw: "" }) as RichSheetCell);
          return padded.map((cell, c) =>
            wholeSheet || (r >= minR && r <= maxR && c >= minC && c <= maxC)
              ? ({ ...cell, ...patch } as RichSheetCell)
              : cell,
          );
        }),
      }));
    },
    [colCount, commitTabPatch, maxC, maxR, minC, minR],
  );

  const clearSelectedCells = useCallback(() => {
    commitTabPatch((tab) => ({
      ...tab,
      rows: tab.rows.map((row, r) => {
        if (r < minR || r > maxR) return row;
        return Array.from({ length: Math.max(row.length, colCount) }, (_, c) => {
          const cell = row[c] ?? { raw: "" };
          return c >= minC && c <= maxC ? { ...cell, raw: "" } : cell;
        });
      }),
    }));
  }, [colCount, commitTabPatch, maxC, maxR, minC, minR]);

  const handleSortColumn = useCallback(
    (direction: "asc" | "desc") => {
      const sortCol = safeStartC;
      commitTabPatch((tab) => {
        const headerCount = Math.min(tab.frozenRows, tab.rows.length);
        const fixedRows = tab.rows.slice(0, headerCount);
        const dataRows = tab.rows.slice(headerCount).map((row, offset) => {
          const origRowIdx = headerCount + offset;
          const raw = row[sortCol]?.raw ?? "";
          const evaluated = evaluateSheetCell(tab.rows, origRowIdx, sortCol);
          const isEmptyRow = row.every((cell) => !cell.raw.trim());
          return { row, raw, evaluated, isEmptyRow };
        });

        dataRows.sort((a, b) => {
          if (a.isEmptyRow && !b.isEmptyRow) return 1;
          if (!a.isEmptyRow && b.isEmptyRow) return -1;
          const aNum = tryExtractNumeric(a.evaluated, a.raw);
          const bNum = tryExtractNumeric(b.evaluated, b.raw);
          let cmp = 0;
          if (aNum !== null && bNum !== null) {
            cmp = aNum - bNum;
          } else {
            cmp = String(a.evaluated || a.raw).localeCompare(String(b.evaluated || b.raw), "zh-CN", { numeric: true });
          }
          return direction === "asc" ? cmp : -cmp;
        });

        return {
          ...tab,
          rows: [...fixedRows, ...dataRows.map((d) => d.row)],
        };
      });
    },
    [commitTabPatch, safeStartC],
  );

  const handleInsertRow = useCallback(() => {
    const insertAt = Math.min(activeTab.rows.length, maxR + 1);
    commitTabPatch((t) => {
      const blank = Array.from({ length: colCount }, () => ({ raw: "" }));
      const nextRows = [...t.rows.slice(0, insertAt), blank, ...t.rows.slice(insertAt)];
      return { ...t, rows: shiftSheetReferences(nextRows, "row", insertAt) };
    });
    setSelStart({ r: insertAt, c: safeStartC });
    setSelEnd({ r: insertAt, c: safeStartC });
  }, [activeTab.rows.length, colCount, commitTabPatch, maxR, safeStartC]);

  const handleAppendRow = useCallback(() => {
    const nextIdx = activeTab.rows.length;
    commitTabPatch((t) => ({
      ...t,
      rows: [...t.rows, Array.from({ length: colCount }, () => ({ raw: "" }))],
    }));
    setSelStart({ r: nextIdx, c: 0 });
    setSelEnd({ r: nextIdx, c: 0 });
  }, [activeTab.rows.length, colCount, commitTabPatch]);

  const handleInsertCol = useCallback(() => {
    const insertAt = Math.min(colCount, maxC + 1);
    commitTabPatch((t) => {
      const nextWidths: Record<number, number> = {};
      for (const [k, w] of Object.entries(t.colWidths ?? {})) {
        const idx = Number.parseInt(k, 10);
        if (Number.isFinite(idx)) {
          nextWidths[idx >= insertAt ? idx + 1 : idx] = w;
        }
      }
      const nextRows = t.rows.map((row, rIdx) => {
        const padded = Array.from({ length: colCount }, (_, ci) => row[ci] ?? { raw: "" });
        const inserted = {
          raw: rIdx === 0 ? `列 ${colIndexToLetter(insertAt)}` : "",
          bold: rIdx === 0,
          align: "left" as const,
        };
        return [...padded.slice(0, insertAt), inserted, ...padded.slice(insertAt)];
      });
      return { ...t, colWidths: nextWidths, rows: shiftSheetReferences(nextRows, "column", insertAt) };
    });
    setSelStart({ r: safeStartR, c: insertAt });
    setSelEnd({ r: safeStartR, c: insertAt });
  }, [colCount, commitTabPatch, maxC, safeStartR]);

  const handleDeleteSelectedRows = useCallback(() => {
    const selectedCount = maxR - minR + 1;
    if (activeTab.rows.length - selectedCount < 1) return;
    commitTabPatch((t) => ({
      ...t,
      rows: t.rows.filter((_, idx) => idx < minR || idx > maxR),
    }));
    const nextR = Math.max(0, Math.min(minR, activeTab.rows.length - selectedCount - 1));
    setSelStart({ r: nextR, c: minC });
    setSelEnd({ r: nextR, c: minC });
  }, [activeTab.rows.length, commitTabPatch, maxR, minC, minR]);

  const handleDeleteSelectedCols = useCallback(() => {
    const selectedCount = maxC - minC + 1;
    if (colCount - selectedCount < 1) return;
    commitTabPatch((t) => {
      const nextWidths: Record<number, number> = {};
      for (const [k, w] of Object.entries(t.colWidths ?? {})) {
        const idx = Number.parseInt(k, 10);
        if (!Number.isFinite(idx)) continue;
        if (idx < minC) nextWidths[idx] = w;
        else if (idx > maxC) nextWidths[idx - selectedCount] = w;
      }
      const nextRows = t.rows.map((row) => {
        const padded = Array.from({ length: colCount }, (_, ci) => row[ci] ?? { raw: "" });
        return padded.filter((_, idx) => idx < minC || idx > maxC);
      });
      return { ...t, colWidths: nextWidths, rows: nextRows };
    });
    const nextC = Math.max(0, Math.min(minC, colCount - selectedCount - 1));
    setSelStart({ r: minR, c: nextC });
    setSelEnd({ r: minR, c: nextC });
  }, [colCount, commitTabPatch, maxC, minC, minR]);

  const handleAddSheet = useCallback(() => {
    const nextId = `sheet-${Date.now()}`;
    commitSheets([...sheets, { ...DEFAULT_SHEET, id: nextId, title: `Sheet${sheets.length + 1}` }]);
    setActiveTabId(nextId);
    setSelStart({ r: 0, c: 0 });
    setSelEnd({ r: 0, c: 0 });
  }, [commitSheets, sheets]);

  const handleDeleteSheet = useCallback(
    (tabId: string) => {
      if (sheets.length <= 1) return;
      const next = sheets.filter((s) => s.id !== tabId);
      commitSheets(next);
      if (activeTabId === tabId) setActiveTabId(next[0]!.id);
    },
    [activeTabId, commitSheets, sheets],
  );

  const handleRenameSheet = useCallback(
    (tabId: string, nextTitle: string) => {
      const trimmed = nextTitle.trim();
      setRenamingTabId(null);
      if (!trimmed) return;
      commitSheets(sheets.map((s) => (s.id === tabId ? { ...s, title: trimmed } : s)));
    },
    [commitSheets, sheets],
  );

  const showTransientNotice = useCallback((msg: string) => {
    setIoNotice(msg);
    window.setTimeout(() => {
      setIoNotice((curr) => (curr === msg ? null : curr));
    }, 3200);
  }, []);

  const handleExportCsv = () => {
    const csvWithBom = `\uFEFF${exportRichSheetCsv(activeTab)}`;
    const blob = new Blob([csvWithBom], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${doc.title}-${activeTab.title}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportXlsx = async () => {
    if (exportingXlsx) return;
    setExportingXlsx(true);
    try {
      const sheetIndex = Math.max(
        0,
        sheets.findIndex((s) => s.id === activeTab.id),
      );
      const res = await fetch(
        `${API_ORIGIN}/api/docs/${encodeURIComponent(doc.id)}/export-xlsx?download=1`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sheetIndex }),
        },
      );
      if (res.ok) {
        const contentType = res.headers.get("content-type") ?? "";
        if (contentType.includes("application/json")) {
          const data = (await res.json()) as { ok?: boolean; filename?: string; url?: string };
          if (data?.ok && data.url) {
            const downloadUrl = data.url.startsWith("http") ? data.url : `${API_ORIGIN}${data.url}`;
            const a = document.createElement("a");
            a.href = downloadUrl;
            a.download = data.filename || `${doc.title || "sheet"}.xlsx`;
            a.click();
            showTransientNotice("已导出 Excel (.xlsx)");
            return;
          }
        } else {
          const blob = await res.blob();
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = `${doc.title || "sheet"}.xlsx`;
          a.click();
          URL.revokeObjectURL(url);
          showTransientNotice("已导出 Excel (.xlsx)");
          return;
        }
      }
      // Graceful fallback to CSV
      handleExportCsv();
      showTransientNotice("服务端 .xlsx 不可用，已自动回退导出 CSV");
    } catch {
      handleExportCsv();
      showTransientNotice("服务端 .xlsx 不可用，已自动回退导出 CSV");
    } finally {
      setExportingXlsx(false);
    }
  };

  const buildSheetPlainSummary = () => {
    const lines: string[] = [];
    const maxRows = Math.min(activeTab.rows.length, 60);
    for (let r = 0; r < maxRows; r += 1) {
      const row = activeTab.rows[r] ?? [];
      const vals = row.map((cell, c) => {
        const raw = (cell?.raw ?? "").trim();
        if (!raw) return "";
        const ev = evaluateSheetCell(activeTab.rows, r, c);
        return formatCellDisplay(ev, cell?.format);
      });
      if (vals.some(Boolean)) lines.push(vals.join("\t"));
    }
    return lines.join("\n");
  };

  const handleCopySheet = async () => {
    const res = await copyItemsToSystemClipboard({
      docIds: [doc.id],
      fallbackText: buildSheetPlainSummary() || doc.title || "表格",
    });
    if (res.ok) {
      setCopiedSheet(true);
      showTransientNotice("已复制，可直接 ⌘V 粘贴");
      window.setTimeout(() => setCopiedSheet(false), 1800);
    }
  };

  const handleForwardSheet = () => {
    const summary = buildSheetPlainSummary();
    setForwardTarget({
      title: doc.title || activeTab.title || "表格",
      text: summary ? `【表格】${doc.title || activeTab.title}\n\n${summary.slice(0, 2200)}` : doc.title || "表格",
    });
  };

  const handleExportPdf = async () => {
    if (exportingPdf) return;
    setExportingPdf(true);
    try {
      const esc = (s: string) =>
        s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
      let lastNonEmptyRow = 0;
      let lastNonEmptyCol = 0;
      for (let r = 0; r < activeTab.rows.length; r += 1) {
        const row = activeTab.rows[r] ?? [];
        for (let c = 0; c < row.length; c += 1) {
          if ((row[c]?.raw ?? "").trim()) {
            if (r > lastNonEmptyRow) lastNonEmptyRow = r;
            if (c > lastNonEmptyCol) lastNonEmptyCol = c;
          }
        }
      }
      const rowsHtml = Array.from({ length: lastNonEmptyRow + 1 }, (_, r) => {
        const row = activeTab.rows[r] ?? [];
        const cells = Array.from({ length: lastNonEmptyCol + 1 }, (__, c) => {
          const cell = row[c];
          const ev = evaluateSheetCell(activeTab.rows, r, c);
          const display = formatCellDisplay(ev, cell?.format);
          const tag = r === 0 ? "th" : "td";
          return `<${tag}>${esc(display)}</${tag}>`;
        }).join("");
        return `<tr>${cells}</tr>`;
      }).join("");
      const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(doc.title || "表格")}</title><style>body{font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;padding:24px;color:#111827}h1{font-size:18px;margin:0 0 14px}table{width:100%;border-collapse:collapse;font-size:12px}th,td{border:1px solid #e5e7eb;padding:6px 8px;text-align:left}th{background:#f9fafb;font-weight:600}</style></head><body><h1>${esc(doc.title || activeTab.title || "表格")}</h1><table>${rowsHtml}</table></body></html>`;
      const res = await exportHtmlAsVectorPdf({
        docId: doc.id,
        html,
        landscape: true,
        filename: `${(doc.title || activeTab.title || "sheet").trim()}.pdf`,
      });
      if (res.ok) {
        showTransientNotice(res.savedPath ? "已导出 PDF" : "PDF 已开始下载");
      } else if (!res.canceled) {
        window.open(getDocExportUrl(doc.id, "pdf"), "_blank", "noopener,noreferrer");
      }
    } finally {
      setExportingPdf(false);
    }
  };

  const handleImportCsvLocally = async (file: File) => {
    const text = await file.text();
    const parsed = parseCsvText(text);
    if (parsed.length === 0) return;
    let maxCols = 6;
    for (let i = 0; i < parsed.length; i += 1) {
      if (parsed[i]!.length > maxCols) maxCols = parsed[i]!.length;
    }
    const sheetRows: RichSheetCell[][] = parsed.map((row, rIdx) =>
      Array.from({ length: maxCols }, (_, cIdx) => ({
        raw: row[cIdx] ?? "",
        bold: rIdx === 0,
        align: "left" as const,
      })),
    );
    const baseTitle = file.name.replace(/\.csv$/i, "").trim() || `导入表${sheets.length + 1}`;
    const nextId = `sheet-${Date.now()}`;
    const newTab: SheetTab = {
      id: nextId,
      title: baseTitle,
      frozenRows: 1,
      frozenCols: 0,
      colWidths: {},
      rows: sheetRows,
    };
    commitSheets([...sheets, newTab]);
    setActiveTabId(nextId);
    setSelStart({ r: 0, c: 0 });
    setSelEnd({ r: 0, c: 0 });
    showTransientNotice(`已导入 CSV 工作表「${baseTitle}」`);
  };

  const handleImportSpreadsheetFile = async (file: File) => {
    if (importingXlsx) return;
    setImportingXlsx(true);
    try {
      const base64 = await readFileAsBase64(file);
      const baseTitle = file.name.replace(/\.(xlsx|xls|csv)$/i, "").trim() || "导入表格";
      const res = await fetch(`${API_ORIGIN}/api/docs/import-xlsx`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: baseTitle,
          projectId: doc.projectId ?? null,
          base64,
          filename: file.name,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { ok?: boolean; doc?: DocItem };
        if (data?.ok && data.doc?.id) {
          await refreshSnapshot();
          openDocInWorkspace(data.doc.id);
          showTransientNotice(`已导入并打开「${data.doc.title}」`);
          return;
        }
      }
      if (/\.csv$/i.test(file.name)) {
        await handleImportCsvLocally(file);
        return;
      }
      showTransientNotice("导入 .xlsx 失败，请检查文件格式或服务端状态");
    } catch {
      if (/\.csv$/i.test(file.name)) {
        try {
          await handleImportCsvLocally(file);
          return;
        } catch {
          // ignore
        }
      }
      showTransientNotice("导入失败，无法连接本机服务");
    } finally {
      setImportingXlsx(false);
    }
  };

  const startCellEditing = useCallback(
    (r: number, c: number, initialDraft?: string) => {
      if (readOnly) return;
      const originalRaw = activeTab.rows[r]?.[c]?.raw ?? "";
      editHandledRef.current = false;
      setFormulaEdit(null);
      setEditingCell({
        r,
        c,
        draft: initialDraft !== undefined ? initialDraft : originalRaw,
        originalRaw,
      });
    },
    [activeTab.rows, readOnly],
  );

  // Focus cell input with caret at end when starting edit
  useEffect(() => {
    if (!editingCell) return;
    window.requestAnimationFrame(() => {
      const input = cellInputRef.current;
      if (!input) return;
      input.focus();
      const len = input.value.length;
      input.setSelectionRange(len, len);
    });
  }, [editingCell?.r, editingCell?.c]);

  const handleGridKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (editingCell || formulaEdit || renamingTabId) return;

    const mod = e.metaKey || e.ctrlKey;
    const key = e.key;

    if (mod && key.toLowerCase() === "z") {
      if (readOnly) return;
      e.preventDefault();
      if (e.shiftKey) handleRedo();
      else handleUndo();
      return;
    }
    if (mod && key.toLowerCase() === "y") {
      if (readOnly) return;
      e.preventDefault();
      handleRedo();
      return;
    }
    if (mod && key.toLowerCase() === "b") {
      if (readOnly) return;
      e.preventDefault();
      applyCellsStyle({ bold: !primaryCell.bold });
      return;
    }
    if (mod && key.toLowerCase() === "i") {
      if (readOnly) return;
      e.preventDefault();
      applyCellsStyle({ italic: !primaryCell.italic });
      return;
    }
    if (mod && key.toLowerCase() === "c") {
      e.preventDefault();
      const lines: string[] = [];
      for (let r = minR; r <= maxR; r += 1) {
        const cols: string[] = [];
        for (let c = minC; c <= maxC; c += 1) {
          cols.push(activeTab.rows[r]?.[c]?.raw ?? "");
        }
        lines.push(cols.join("\t"));
      }
      void navigator.clipboard.writeText(lines.join("\n"));
      return;
    }
    if (mod && key.toLowerCase() === "v") {
      if (readOnly) return;
      e.preventDefault();
      void navigator.clipboard.readText().then((clip) => {
        if (!clip) return;
        const matrix = clip.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n").map((l) => l.split("\t"));
        if (matrix.length === 0) return;
        commitTabPatch((tab) => {
          const neededRows = Math.max(tab.rows.length, safeStartR + matrix.length);
          const maxPasteCols = Math.max(...matrix.map((m) => m.length));
          const neededCols = Math.max(colCount, safeStartC + maxPasteCols);
          const nextRows = Array.from({ length: neededRows }, (_, ri) => {
            const origRow = tab.rows[ri] ?? [];
            return Array.from({ length: neededCols }, (__, ci) => {
              const cell = origRow[ci] ?? { raw: "" };
              const pr = ri - safeStartR;
              const pc = ci - safeStartC;
              if (pr >= 0 && pr < matrix.length && pc >= 0 && pc < (matrix[pr]?.length ?? 0)) {
                return { ...cell, raw: matrix[pr]![pc] ?? "" };
              }
              return cell;
            });
          });
          return { ...tab, rows: nextRows };
        });
      });
      return;
    }

    if (key === "ArrowUp" || key === "ArrowDown" || key === "ArrowLeft" || key === "ArrowRight") {
      e.preventDefault();
      const base = e.shiftKey ? { r: safeEndR, c: safeEndC } : { r: safeStartR, c: safeStartC };
      const nextR = Math.max(0, Math.min(rowCount - 1, base.r + (key === "ArrowDown" ? 1 : key === "ArrowUp" ? -1 : 0)));
      const nextC = Math.max(0, Math.min(colCount - 1, base.c + (key === "ArrowRight" ? 1 : key === "ArrowLeft" ? -1 : 0)));
      if (e.shiftKey) {
        setSelEnd({ r: nextR, c: nextC });
      } else {
        setSelStart({ r: nextR, c: nextC });
        setSelEnd({ r: nextR, c: nextC });
      }
      return;
    }

    if (key === "Tab") {
      e.preventDefault();
      const nextC = Math.max(0, Math.min(colCount - 1, safeStartC + (e.shiftKey ? -1 : 1)));
      setSelStart({ r: safeStartR, c: nextC });
      setSelEnd({ r: safeStartR, c: nextC });
      return;
    }

    if (key === "Enter" || key === "F2") {
      if (readOnly) return;
      e.preventDefault();
      startCellEditing(safeStartR, safeStartC);
      return;
    }

    if (key === "Backspace" || key === "Delete") {
      if (readOnly) return;
      e.preventDefault();
      clearSelectedCells();
      return;
    }

    if (key === "Escape") {
      e.preventDefault();
      setSelEnd({ r: safeStartR, c: safeStartC });
      return;
    }

    // Direct typing starts editing immediately!
    if (key.length === 1 && !mod && !e.altKey && !e.nativeEvent.isComposing) {
      if (readOnly) return;
      e.preventDefault();
      startCellEditing(safeStartR, safeStartC, key);
    }
  };

  // Live selection summary stats (SUM / AVG / COUNT) — safe for 10,000+ rows without stack overflow
  const selectionStats = useMemo(() => {
    let count = 0;
    let numericCount = 0;
    let sum = 0;
    let minVal = Number.POSITIVE_INFINITY;
    let maxVal = Number.NEGATIVE_INFINITY;
    const MAX_SCAN_CELLS = 25000;
    let scanned = 0;
    outer: for (let r = minR; r <= maxR; r += 1) {
      const row = activeTab.rows[r];
      if (!row) continue;
      for (let c = minC; c <= maxC; c += 1) {
        scanned += 1;
        if (scanned > MAX_SCAN_CELLS) break outer;
        const cell = row[c];
        const raw = cell?.raw ?? "";
        if (raw.trim() !== "") {
          count += 1;
          const evaluated = evalCache.get(r, c);
          const n = tryExtractNumeric(evaluated, raw);
          if (n !== null) {
            numericCount += 1;
            sum += n;
            if (n < minVal) minVal = n;
            if (n > maxVal) maxVal = n;
          }
        }
      }
    }
    const avg = numericCount > 0 ? sum / numericCount : 0;
    return {
      count,
      numericCount,
      sum,
      avg,
      min: numericCount > 0 ? minVal : 0,
      max: numericCount > 0 ? maxVal : 0,
    };
  }, [activeTab.rows, evalCache, minR, maxR, minC, maxC]);

  // Kanban grouping column & lane derivation
  const resolvedKanbanCol = useMemo(() => {
    if (kanbanGroupCol !== null && kanbanGroupCol >= 0 && kanbanGroupCol < colCount) {
      return kanbanGroupCol;
    }
    return detectDefaultKanbanCol(activeTab.rows, colCount);
  }, [kanbanGroupCol, activeTab.rows, colCount]);

  const columnHeaders = useMemo(() => {
    const headerRow = activeTab.rows[0] ?? [];
    return Array.from({ length: colCount }, (_, c) => {
      const label = (headerRow[c]?.raw ?? "").trim();
      return label || `列 ${colIndexToLetter(c)}`;
    });
  }, [activeTab.rows, colCount]);

  const kanbanData = useMemo(() => {
    if (viewMode !== "kanban") return { lanes: [], allLaneNames: [] };
    const headerRowsCount = Math.max(1, activeTab.frozenRows);
    const laneOrder: string[] = [];
    const laneMap = new Map<string, Array<{ rowIdx: number; title: string; fields: Array<{ label: string; value: string }> }>>();

    for (let r = headerRowsCount; r < activeTab.rows.length; r += 1) {
      const row = activeTab.rows[r] ?? [];
      const hasAnyValue = row.some((cell) => (cell?.raw ?? "").trim() !== "");
      if (!hasAnyValue) continue;
      const groupValRaw = evalCache.get(r, resolvedKanbanCol);
      const laneName = String(groupValRaw ?? "").trim() || "未分类";
      if (!laneMap.has(laneName)) {
        laneMap.set(laneName, []);
        laneOrder.push(laneName);
      }
      const titleCol = resolvedKanbanCol === 0 ? (colCount > 1 ? 1 : 0) : 0;
      const titleEval = evalCache.get(r, titleCol);
      const titleText = String(titleEval ?? "").trim() || `第 ${r + 1} 行`;
      const fields: Array<{ label: string; value: string }> = [];
      for (let c = 0; c < colCount; c += 1) {
        if (c === resolvedKanbanCol || c === titleCol) continue;
        const cell = (row[c] as RichSheetCell | undefined) ?? { raw: "" };
        if (!cell.raw.trim()) continue;
        const val = formatRichCellDisplay(evalCache.get(r, c), cell);
        if (val.trim()) {
          fields.push({ label: columnHeaders[c] ?? colIndexToLetter(c), value: val });
        }
      }
      laneMap.get(laneName)!.push({ rowIdx: r, title: titleText, fields });
    }

    if (laneOrder.length === 0) {
      laneOrder.push("待处理", "进行中", "已完成");
      for (const name of laneOrder) laneMap.set(name, []);
    }

    return {
      lanes: laneOrder.map((name) => ({ name, cards: laneMap.get(name) ?? [] })),
      allLaneNames: laneOrder,
    };
  }, [viewMode, activeTab.rows, activeTab.frozenRows, evalCache, resolvedKanbanCol, colCount, columnHeaders]);

  const handleMoveKanbanCard = useCallback(
    (rowIdx: number, targetLane: string) => {
      if (readOnly) return;
      const nextVal = targetLane === "未分类" ? "" : targetLane;
      commitTabPatch((tab) => {
        const nextRows = tab.rows.map((row, ri) => {
          if (ri !== rowIdx) return row;
          const neededCols = Math.max(row.length, colCount, resolvedKanbanCol + 1);
          return Array.from({ length: neededCols }, (_, ci) =>
            ci === resolvedKanbanCol ? { ...(row[ci] ?? { raw: "" }), raw: nextVal } : (row[ci] ?? { raw: "" }),
          );
        });
        return { ...tab, rows: nextRows };
      });
    },
    [colCount, commitTabPatch, readOnly, resolvedKanbanCol],
  );

  const handleAddKanbanCard = useCallback(
    (laneName: string) => {
      if (readOnly) return;
      const titleCol = resolvedKanbanCol === 0 ? (colCount > 1 ? 1 : 0) : 0;
      commitTabPatch((tab) => {
        const newRow = Array.from({ length: colCount }, (_, ci) => {
          if (ci === resolvedKanbanCol) return { raw: laneName === "未分类" ? "" : laneName };
          if (ci === titleCol) return { raw: "新事项" };
          return { raw: "" };
        });
        return { ...tab, rows: [...tab.rows, newRow] };
      });
    },
    [colCount, commitTabPatch, readOnly, resolvedKanbanCol],
  );

  // Virtualized window math for scrollable data rows
  const frozenRowCount = Math.max(0, Math.min(activeTab.frozenRows, activeTab.rows.length));
  const dataRowCount = Math.max(0, activeTab.rows.length - frozenRowCount);
  const stickyHeaderHeight = 26 + frozenRowCount * ROW_HEIGHT;
  const maxScrollTop = Math.max(
    0,
    dataRowCount * ROW_HEIGHT - Math.max(ROW_HEIGHT, viewportHeight - stickyHeaderHeight),
  );

  // Clamp scroll position smoothly if dataRowCount shrinks
  useEffect(() => {
    if (scrollTop > maxScrollTop) {
      setScrollTop(maxScrollTop);
      if (gridRef.current && gridRef.current.scrollTop > maxScrollTop) {
        gridRef.current.scrollTop = maxScrollTop;
      }
    }
  }, [scrollTop, maxScrollTop]);

  const virtualWindow = useMemo(() => {
    const effectiveScrollTop = Math.min(scrollTop, maxScrollTop);
    const start = Math.max(0, Math.floor(effectiveScrollTop / ROW_HEIGHT) - VIRTUAL_OVERSCAN);
    const end = Math.min(
      dataRowCount - 1,
      Math.ceil((effectiveScrollTop + Math.max(viewportHeight, 300)) / ROW_HEIGHT) + VIRTUAL_OVERSCAN,
    );
    const topSpacer = start * ROW_HEIGHT;
    const bottomSpacer = dataRowCount > 0 && end >= start ? Math.max(0, (dataRowCount - 1 - end) * ROW_HEIGHT) : 0;
    return { start, end, topSpacer, bottomSpacer };
  }, [scrollTop, maxScrollTop, viewportHeight, dataRowCount]);

  const formulaBarValue = formulaEdit
    ? formulaEdit.draft
    : editingCell
      ? editingCell.draft
      : primaryCell.raw;

  const pendingReview = useMemo(
    () => snapshot.reviewDiffs.find((d) => d.docId === doc.id && d.status === "pending"),
    [snapshot.reviewDiffs, doc.id],
  );

  const fmtStatNum = (n: number) =>
    Number.isInteger(n)
      ? n.toLocaleString("en-US")
      : n.toLocaleString("en-US", { maximumFractionDigits: 2 });

  const gridLineColor = isDark ? "rgba(255,255,255,0.07)" : "rgba(0,0,0,0.06)";
  const headerBg = isDark ? "#1A1B1E" : "#FAFAFA";
  const headerActiveBg = isDark ? "color-mix(in srgb, var(--ink-primary) 22%, transparent)" : "var(--bg-raised)";
  const headerActiveInk = "var(--ink-primary)";

  return (
    <div
      className="flex flex-1 min-h-0 flex-col overflow-hidden"
      style={{ background: isDark ? "#141517" : "#FFFFFF", fontFamily: MACOS_SHEET_FONT }}
    >
      <SheetToolbar
        isDark={isDark}
        readOnly={readOnly}
        viewMode={viewMode}
        onChangeViewMode={(nextMode) => {
          if (editingCell) commitActiveEdit(editingCell);
          else if (formulaEditRef.current) commitActiveEdit(formulaEditRef.current);
          setViewMode(nextMode);
        }}
        coordLabel={coordLabel}
        primaryCell={primaryCell}
        formulaValue={formulaBarValue}
        frozenFirstRow={activeTab.frozenRows > 0}
        canDeleteRow={activeTab.rows.length - (maxR - minR + 1) >= 1}
        canDeleteCol={colCount - (maxC - minC + 1) >= 1}
        importing={importingXlsx}
        exporting={exportingXlsx}
        exportingPdf={exportingPdf}
        copied={copiedSheet}
        onCopySheet={() => void handleCopySheet()}
        onForwardSheet={handleForwardSheet}
        onExportPdf={() => void handleExportPdf()}
        onFormulaFocus={() => {
          if (editingCell) {
            formulaEditRef.current = editingCell;
            setFormulaEdit(editingCell);
            setEditingCell(null);
          } else {
            const nextEdit: ActiveCellEdit = {
              r: safeStartR,
              c: safeStartC,
              draft: primaryCell.raw,
              originalRaw: primaryCell.raw,
            };
            formulaEditRef.current = nextEdit;
            setFormulaEdit(nextEdit);
          }
        }}
        onFormulaChange={(raw) => {
          const prev = formulaEditRef.current;
          const nextEdit: ActiveCellEdit = prev
            ? { ...prev, draft: raw }
            : { r: safeStartR, c: safeStartC, draft: raw, originalRaw: primaryCell.raw };
          formulaEditRef.current = nextEdit;
          setFormulaEdit(nextEdit);
        }}
        onFormulaCommit={(moveDown) => {
          if (formulaEditRef.current) {
            commitActiveEdit(formulaEditRef.current, moveDown ? "down" : undefined);
          }
        }}
        onFormulaCancel={() => {
          formulaEditRef.current = null;
          setFormulaEdit(null);
          window.requestAnimationFrame(() => gridRef.current?.focus({ preventScroll: true }));
        }}
        onApplyStyle={applyCellsStyle}
        onToggleFreezeRow={(freeze) => commitTabPatch((t) => ({ ...t, frozenRows: freeze ? 1 : 0 }))}
        onSortCol={handleSortColumn}
        onInsertRow={handleInsertRow}
        onInsertCol={handleInsertCol}
        onDeleteSelectedRows={handleDeleteSelectedRows}
        onDeleteSelectedCols={handleDeleteSelectedCols}
        onImportFile={(file) => void handleImportSpreadsheetFile(file)}
        onExportXlsx={() => void handleExportXlsx()}
        onExportCsv={handleExportCsv}
      />

      {ioNotice ? (
        <div
          className="flex shrink-0 items-center justify-between px-4 py-1.5 text-[12px]"
          style={{
            background: "var(--bg-subtle)",
            borderBottom: "0.5px solid var(--edge-hairline)",
            color: "var(--ink-secondary)",
          }}
        >
          <span>{ioNotice}</span>
          <button
            type="button"
            onClick={() => setIoNotice(null)}
            className="border-0 bg-transparent p-0 cursor-pointer"
            style={{ color: "var(--ink-muted)" }}
          >
            <X size={12} />
          </button>
        </div>
      ) : null}

      {/* Pending AI ReviewDiff Banner */}
      {pendingReview ? (
        <div
          className="flex shrink-0 items-center justify-between gap-3 px-4 py-1.5"
          style={{
            background: isDark ? "color-mix(in srgb, var(--ink-primary) 14%, transparent)" : "var(--bg-raised)",
            borderBottom: "0.5px solid var(--edge-strong)",
            fontSize: 12,
          }}
        >
          <div className="flex min-w-0 items-center gap-2">
            <span className="font-semibold" style={{ color: "var(--ink-primary)" }}>
              AI 待确认表格改动
            </span>
            <span className="truncate" style={{ color: "var(--ink-secondary)" }}>
              {pendingReview.botName}：{pendingReview.summary}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => void resolveReview(pendingReview.id, "accepted")}
              className="rounded-full px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--accent-ink)] cursor-pointer"
              style={{ background: "var(--accent)" }}
            >
              接受
            </button>
            <button
              type="button"
              onClick={() => void resolveReview(pendingReview.id, "reverted")}
              className="rounded-full px-2.5 py-0.5 text-[11.5px] font-medium cursor-pointer"
              style={{
                background: isDark ? "rgba(255,255,255,0.08)" : "#FFFFFF",
                border: isDark ? "0.5px solid rgba(255,255,255,0.15)" : "0.5px solid #DADCE0",
                color: "var(--ink-secondary)",
              }}
            >
              撤销
            </button>
          </div>
        </div>
      ) : null}

      {/* Main View: Virtualized Table Grid OR Interactive Kanban Board */}
      {viewMode === "kanban" ? (
        <div
          className="flex flex-1 min-h-0 flex-col overflow-hidden"
          style={{ background: "var(--bg-canvas)" }}
        >
          {/* Kanban Grouping Bar */}
          <div
            className="flex shrink-0 flex-wrap items-center justify-between gap-3 px-4 py-2"
            style={{
              background: "var(--bg-panel)",
              borderBottom: "0.5px solid var(--edge-hairline)",
            }}
          >
            <div className="flex items-center gap-2 text-[12px]">
              <span style={{ color: "var(--ink-tertiary)", fontWeight: 500 }}>按列分组：</span>
              <select
                value={resolvedKanbanCol}
                onChange={(e) => setKanbanGroupCol(Number(e.target.value))}
                className="tp-input h-7 px-2.5 text-[12px]"
                style={{ minWidth: 140 }}
              >
                {columnHeaders.map((label, cIdx) => (
                  <option key={cIdx} value={cIdx}>
                    {colIndexToLetter(cIdx)} · {label}
                  </option>
                ))}
              </select>
            </div>
            <div className="tp-tabular text-[11.5px]" style={{ color: "var(--ink-muted)" }}>
              {kanbanData.lanes.length} 个泳道 · 拖拽卡片或下拉切换分组，自动同步回电子表格
            </div>
          </div>

          {/* Horizontal Kanban Lanes */}
          <div className="flex flex-1 min-h-0 gap-3.5 overflow-x-auto overflow-y-hidden p-4">
            {kanbanData.lanes.map((lane) => {
              const isDropTarget = dragOverLane === lane.name;
              return (
                <div
                  key={lane.name}
                  onDragOver={(e) => {
                    if (readOnly) return;
                    e.preventDefault();
                    setDragOverLane(lane.name);
                  }}
                  onDragLeave={() => {
                    setDragOverLane((curr) => (curr === lane.name ? null : curr));
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragOverLane(null);
                    const rawRow = e.dataTransfer.getData("text/plain");
                    const rowIdx = draggingRowIdx ?? Number.parseInt(rawRow, 10);
                    setDraggingRowIdx(null);
                    if (Number.isInteger(rowIdx) && rowIdx >= 0) {
                      handleMoveKanbanCard(rowIdx, lane.name);
                    }
                  }}
                  className="flex h-full w-[284px] shrink-0 flex-col rounded-[14px] transition-colors"
                  style={{
                    background: isDropTarget ? "var(--bg-hover)" : "var(--bg-panel)",
                    border: isDropTarget ? "1.5px solid var(--ink-primary)" : "0.5px solid var(--edge-hairline)",
                  }}
                >
                  {/* Lane Header */}
                  <div
                    className="flex shrink-0 items-center justify-between gap-2 px-3.5 py-2.5"
                    style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
                  >
                    <span className="truncate text-[13px] font-semibold" style={{ color: "var(--ink-primary)" }}>
                      {lane.name}
                    </span>
                    <span
                      className="tp-tabular rounded-full px-2 py-0.5 text-[11px] font-medium"
                      style={{ background: "var(--bg-subtle)", color: "var(--ink-secondary)" }}
                    >
                      {lane.cards.length}
                    </span>
                  </div>

                  {/* Lane Cards */}
                  <div className="flex flex-1 flex-col gap-2 overflow-y-auto p-2.5">
                    {lane.cards.map((card) => (
                      <div
                        key={card.rowIdx}
                        draggable={!readOnly}
                        onDragStart={(e) => {
                          setDraggingRowIdx(card.rowIdx);
                          e.dataTransfer.setData("text/plain", String(card.rowIdx));
                          e.dataTransfer.effectAllowed = "move";
                        }}
                        onDragEnd={() => {
                          setDraggingRowIdx(null);
                          setDragOverLane(null);
                        }}
                        className="group flex flex-col gap-2 rounded-[11px] p-3 transition-shadow hover:shadow-[var(--shadow-xs)]"
                        style={{
                          background: "var(--bg-elevated)",
                          border: "0.5px solid var(--edge-hairline)",
                          cursor: readOnly ? "default" : "grab",
                        }}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1 text-[13px] font-medium leading-snug" style={{ color: "var(--ink-primary)" }}>
                            {card.title}
                          </div>
                          {!readOnly ? (
                            <GripVertical size={13} className="mt-0.5 shrink-0 opacity-40 group-hover:opacity-80" />
                          ) : null}
                        </div>

                        {card.fields.length > 0 ? (
                          <div className="flex flex-col gap-1">
                            {card.fields.slice(0, 4).map((f, fIdx) => (
                              <div key={fIdx} className="flex items-baseline justify-between gap-2 text-[11.5px]">
                                <span className="shrink-0 truncate" style={{ color: "var(--ink-muted)", maxWidth: 86 }}>
                                  {f.label}
                                </span>
                                <span
                                  className="tp-tabular min-w-0 truncate text-right"
                                  style={{ color: "var(--ink-secondary)" }}
                                >
                                  {f.value}
                                </span>
                              </div>
                            ))}
                          </div>
                        ) : null}

                        <div
                          className="flex items-center justify-between gap-2 pt-2"
                          style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setSelStart({ r: card.rowIdx, c: 0 });
                              setSelEnd({ r: card.rowIdx, c: colCount - 1 });
                              setViewMode("table");
                            }}
                            className="tp-tabular border-0 bg-transparent p-0 text-[10.5px] hover:underline cursor-pointer"
                            style={{ color: "var(--ink-muted)" }}
                          >
                            第 {card.rowIdx + 1} 行
                          </button>

                          {!readOnly && kanbanData.allLaneNames.length > 1 ? (
                            <select
                              aria-label="移动到泳道"
                              value={lane.name}
                              onChange={(e) => handleMoveKanbanCard(card.rowIdx, e.target.value)}
                              className="rounded-[6px] px-1.5 py-0.5 text-[11px] outline-none cursor-pointer"
                              style={{
                                background: "var(--bg-subtle)",
                                border: "0.5px solid var(--edge-hairline)",
                                color: "var(--ink-secondary)",
                              }}
                            >
                              {kanbanData.allLaneNames.map((opt) => (
                                <option key={opt} value={opt}>
                                  → {opt}
                                </option>
                              ))}
                            </select>
                          ) : null}
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Quick Add Card */}
                  {!readOnly ? (
                    <div className="shrink-0 p-2" style={{ borderTop: "0.5px solid var(--edge-hairline)" }}>
                      <button
                        type="button"
                        onClick={() => handleAddKanbanCard(lane.name)}
                        className="flex w-full items-center justify-center gap-1 rounded-[8px] py-1.5 text-[12px] font-medium transition-colors hover:bg-[var(--bg-subtle)] cursor-pointer border-0 bg-transparent"
                        style={{ color: "var(--ink-secondary)" }}
                      >
                        <Plus size={12.5} />
                        <span>新建卡片</span>
                      </button>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      ) : (
      /* Focusable Virtualized Google Sheets Grid (supports 10,000+ rows at 60fps) */
      <div
        ref={gridRef}
        tabIndex={0}
        onKeyDown={handleGridKeyDown}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        className="flex-1 overflow-auto outline-none"
        style={{ background: isDark ? "#141517" : "#FFFFFF" }}
      >
        <table
          className="border-collapse select-none"
          style={{ minWidth: "100%", tableLayout: "fixed", fontFamily: MACOS_SHEET_FONT }}
        >
          <thead>
            <tr>
              {/* Top-left Select All Corner */}
              <th
                onClick={() => {
                  if (editingCell) commitActiveEdit(editingCell);
                  setSelStart({ r: 0, c: 0 });
                  setSelEnd({ r: rowCount - 1, c: colCount - 1 });
                  gridRef.current?.focus({ preventScroll: true });
                }}
                title="全选工作表"
                style={{
                  position: "sticky",
                  top: 0,
                  left: 0,
                  zIndex: 6,
                  width: 48,
                  height: 26,
                  background: headerBg,
                  borderRight: `1px solid ${gridLineColor}`,
                  borderBottom: `1px solid ${gridLineColor}`,
                  fontSize: 10,
                  color: "var(--ink-muted)",
                  cursor: "pointer",
                }}
              >
                ◢
              </th>

              {Array.from({ length: colCount }, (_, c) => {
                const colSelected = c >= minC && c <= maxC;
                const colWidth =
                  resizingCol?.col === c ? resizingCol.width : (activeTab.colWidths?.[c] ?? 126);
                return (
                  <th
                    key={c}
                    onClick={(e) => {
                      if (editingCell) commitActiveEdit(editingCell);
                      if (e.shiftKey) {
                        setSelEnd({ r: rowCount - 1, c });
                      } else {
                        setSelStart({ r: 0, c });
                        setSelEnd({ r: rowCount - 1, c });
                      }
                      gridRef.current?.focus({ preventScroll: true });
                    }}
                    style={{
                      position: "sticky",
                      top: 0,
                      zIndex: 5,
                      width: colWidth,
                      height: 26,
                      background: colSelected ? headerActiveBg : headerBg,
                      borderRight: `1px solid ${gridLineColor}`,
                      borderBottom: `1px solid ${gridLineColor}`,
                      fontSize: 11.5,
                      fontWeight: colSelected ? 650 : 500,
                      color: colSelected ? headerActiveInk : isDark ? "#9CA3AF" : "#5F6368",
                      cursor: "pointer",
                      padding: 0,
                    }}
                  >
                    <div className="relative flex h-full w-full items-center justify-center">
                      <span>{colIndexToLetter(c)}</span>
                      {/* Column Resize Handle */}
                      <div
                        role="separator"
                        aria-orientation="vertical"
                        title="拖动调整列宽"
                        onMouseDown={(e) => {
                          if (readOnly) return;
                          e.stopPropagation();
                          e.preventDefault();
                          setResizingCol({
                            col: c,
                            startX: e.clientX,
                            startWidth: colWidth,
                            width: colWidth,
                          });
                        }}
                        onClick={(e) => e.stopPropagation()}
                        className="absolute right-0 top-0 bottom-0 w-[6px] cursor-col-resize hover:bg-[var(--ink-tertiary)]"
                        style={{
                          background: resizingCol?.col === c ? "var(--accent)" : undefined,
                        }}
                      />
                    </div>
                  </th>
                );
              })}
            </tr>
          </thead>

          <tbody>
            {(() => {
              const renderSheetRow = (r: number) => {
                const row = activeTab.rows[r] ?? [];
                const isFrozenRow = r < frozenRowCount;
                const isLastFrozenRow = frozenRowCount > 0 && r === frozenRowCount - 1;
                const rowSelected = r >= minR && r <= maxR;
                return (
                  <tr key={r} style={{ height: ROW_HEIGHT }}>
                    {/* Row Number Header */}
                    <td
                      onClick={(e) => {
                        if (editingCell) commitActiveEdit(editingCell);
                        if (e.shiftKey) {
                          setSelEnd({ r, c: colCount - 1 });
                        } else {
                          setSelStart({ r, c: 0 });
                          setSelEnd({ r, c: colCount - 1 });
                        }
                        gridRef.current?.focus({ preventScroll: true });
                      }}
                      className="tp-tabular text-center"
                      style={{
                        position: "sticky",
                        left: 0,
                        top: isFrozenRow ? 26 + r * ROW_HEIGHT : undefined,
                        zIndex: isFrozenRow ? 5 : 2,
                        height: ROW_HEIGHT,
                        background: rowSelected ? headerActiveBg : headerBg,
                        borderRight: `1px solid ${gridLineColor}`,
                        borderBottom: isLastFrozenRow
                          ? isDark
                            ? "2px solid rgba(255,255,255,0.22)"
                            : "2px solid #BCC0C5"
                          : `1px solid ${gridLineColor}`,
                        fontSize: 11,
                        fontWeight: rowSelected ? 650 : 450,
                        color: rowSelected ? headerActiveInk : isDark ? "#9CA3AF" : "#5F6368",
                        cursor: "pointer",
                        fontVariantNumeric: "tabular-nums",
                      }}
                    >
                      {r + 1}
                    </td>

                    {Array.from({ length: colCount }, (_, c) => {
                      const cell = (row[c] as RichSheetCell | undefined) ?? { raw: "" };
                      const inSel = r >= minR && r <= maxR && c >= minC && c <= maxC;
                      const isPrimary = safeStartR === r && safeStartC === c;
                      const isEditing = editingCell?.r === r && editingCell.c === c;
                      const isFormulaLive = formulaEdit?.r === r && formulaEdit.c === c;
                      const evaluated = evalCache.get(r, c);
                      const display = isFormulaLive
                        ? formulaEdit.draft
                        : formatRichCellDisplay(evaluated, cell);
                      const isNumericCell = tryExtractNumeric(evaluated, cell.raw) !== null;
                      const align: CellAlign = cell.align ?? (isNumericCell && !isFrozenRow ? "right" : "left");

                      const isTopEdge = inSel && r === minR;
                      const isBottomEdge = inSel && r === maxR;
                      const isLeftEdge = inSel && c === minC;
                      const isRightEdge = inSel && c === maxC;
                      const isBottomRightCorner = inSel && r === maxR && c === maxC;

                      let inAutofillPreview = false;
                      if (autofillDrag) {
                        const downDelta = Math.max(0, autofillDrag.targetR - autofillDrag.srcMaxR);
                        const rightDelta = Math.max(0, autofillDrag.targetC - autofillDrag.srcMaxC);
                        if (downDelta > 0 && downDelta >= rightDelta) {
                          inAutofillPreview =
                            r > autofillDrag.srcMaxR &&
                            r <= autofillDrag.targetR &&
                            c >= autofillDrag.srcMinC &&
                            c <= autofillDrag.srcMaxC;
                        } else if (rightDelta > 0) {
                          inAutofillPreview =
                            c > autofillDrag.srcMaxC &&
                            c <= autofillDrag.targetC &&
                            r >= autofillDrag.srcMinR &&
                            r <= autofillDrag.srcMaxR;
                        }
                      }

                      const baseBg =
                        cell.bgColor ??
                        (isFrozenRow
                          ? isDark
                            ? "#1E2025"
                            : "#F8F9FA"
                          : isDark
                            ? "#141517"
                            : "#FFFFFF");

                      const baseInk =
                        cell.textColor ??
                        (evaluated === "#ERR" || evaluated === "#REF!"
                          ? "#D93025"
                          : cell.bgColor && isDark
                            ? "#111827"
                            : isDark
                              ? "#F3F4F6"
                              : "#1F1F1F");

                      return (
                        <td
                          key={c}
                          onMouseDown={(e) => {
                            if (e.button !== 0) return;
                            if (isEditing) return;
                            if (editingCell) {
                              commitActiveEdit(editingCell);
                            }
                            if (formulaEdit) {
                              commitActiveEdit(formulaEdit);
                            }
                            if (e.shiftKey) {
                              setSelEnd({ r, c });
                            } else {
                              setSelStart({ r, c });
                              setSelEnd({ r, c });
                              isDraggingSelRef.current = true;
                            }
                            gridRef.current?.focus({ preventScroll: true });
                          }}
                          onMouseEnter={() => {
                            if (autofillDragRef.current) {
                              const next = { ...autofillDragRef.current, targetR: r, targetC: c };
                              autofillDragRef.current = next;
                              setAutofillDrag(next);
                            } else if (isDraggingSelRef.current) {
                              setSelEnd({ r, c });
                            }
                          }}
                          onDoubleClick={() => {
                            if (readOnly) return;
                            setSelStart({ r, c });
                            setSelEnd({ r, c });
                            startCellEditing(r, c);
                          }}
                          style={{
                            position: isFrozenRow ? "sticky" : "relative",
                            top: isFrozenRow ? 26 + r * ROW_HEIGHT : undefined,
                            zIndex: isEditing ? 4 : isFrozenRow ? 3 : 1,
                            height: ROW_HEIGHT,
                            padding: "0 8px",
                            background: baseBg,
                            borderRight: `1px solid ${gridLineColor}`,
                            borderBottom: isLastFrozenRow
                              ? isDark
                                ? "2px solid rgba(255,255,255,0.22)"
                                : "2px solid #BCC0C5"
                              : `1px solid ${gridLineColor}`,
                            textAlign: align,
                            fontWeight: cell.bold || isFrozenRow ? 600 : 400,
                            fontStyle: cell.italic ? "italic" : "normal",
                            fontSize: 12.5,
                            fontVariantNumeric: isNumericCell ? "tabular-nums" : undefined,
                            color: baseInk,
                            whiteSpace: "nowrap",
                            overflow: isBottomRightCorner && !isEditing ? "visible" : "hidden",
                            textOverflow: "ellipsis",
                            cursor: isEditing ? "text" : "cell",
                          }}
                        >
                          {/* Selection Fill & Crisp var(--ink-primary) Perimeter Overlay */}
                          {inSel && !isEditing ? (
                            <div
                              className="pointer-events-none absolute inset-0"
                              style={{
                                background:
                                  minR !== maxR || minC !== maxC
                                    ? "var(--selection-bg)"
                                    : isPrimary
                                      ? "var(--selection-bg)"
                                      : "var(--selection-bg)",
                                borderTop: isTopEdge ? "1.5px solid var(--ink-primary)" : undefined,
                                borderBottom: isBottomEdge ? "1.5px solid var(--ink-primary)" : undefined,
                                borderLeft: isLeftEdge ? "1.5px solid var(--ink-primary)" : undefined,
                                borderRight: isRightEdge ? "1.5px solid var(--ink-primary)" : undefined,
                                boxShadow:
                                  isPrimary && (minR !== maxR || minC !== maxC)
                                    ? "inset 0 0 0 1.5px var(--ink-primary)"
                                    : undefined,
                              }}
                            >
                              {isBottomRightCorner && !readOnly ? (
                                <span
                                  title="拖动以自动填充序列或公式"
                                  onMouseDown={(e) => {
                                    e.stopPropagation();
                                    e.preventDefault();
                                    const drag: AutofillDragState = {
                                      srcMinR: minR,
                                      srcMaxR: maxR,
                                      srcMinC: minC,
                                      srcMaxC: maxC,
                                      targetR: maxR,
                                      targetC: maxC,
                                    };
                                    autofillDragRef.current = drag;
                                    setAutofillDrag(drag);
                                  }}
                                  className="pointer-events-auto absolute -right-[4px] -bottom-[4px] h-[8px] w-[8px] rounded-[1px] cursor-crosshair"
                                  style={{
                                    background: "var(--accent)",
                                    border: "1px solid #FFFFFF",
                                    zIndex: 6,
                                  }}
                                />
                              ) : null}
                            </div>
                          ) : null}

                          {inAutofillPreview ? (
                            <div
                              className="pointer-events-none absolute inset-0"
                              style={{
                                background: "var(--selection-bg)",
                                border: "1px dashed var(--ink-primary)",
                                zIndex: 3,
                              }}
                            />
                          ) : null}

                          {isEditing ? (
                            <input
                              ref={cellInputRef}
                              type="text"
                              value={editingCell.draft}
                              onChange={(e) =>
                                setEditingCell((prev) => (prev ? { ...prev, draft: e.target.value } : null))
                              }
                              onBlur={() => {
                                if (editHandledRef.current) {
                                  editHandledRef.current = false;
                                  return;
                                }
                                commitActiveEdit(editingCell);
                              }}
                              onKeyDown={(e) => {
                                e.stopPropagation();
                                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                                  e.preventDefault();
                                  editHandledRef.current = true;
                                  commitActiveEdit(editingCell, "down");
                                } else if (e.key === "Tab") {
                                  e.preventDefault();
                                  editHandledRef.current = true;
                                  commitActiveEdit(editingCell, e.shiftKey ? "left" : "right");
                                } else if (e.key === "Escape") {
                                  e.preventDefault();
                                  editHandledRef.current = true;
                                  setEditingCell(null);
                                  window.requestAnimationFrame(() => gridRef.current?.focus({ preventScroll: true }));
                                }
                              }}
                              className="font-mono-code absolute inset-0 h-full w-full px-2 outline-none"
                              style={{
                                fontSize: 12.5,
                                textAlign: align,
                                background: isDark ? "#1E2025" : "#FFFFFF",
                                color: isDark ? "#F9FAFB" : "#1F1F1F",
                                boxShadow: "inset 0 0 0 2px var(--ink-primary)",
                                fontWeight: cell.bold ? 600 : 400,
                                fontStyle: cell.italic ? "italic" : "normal",
                              }}
                            />
                          ) : (
                            <span
                              className={cn("relative z-[1] block truncate", isNumericCell && "tp-tabular")}
                            >
                              {display}
                            </span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                );
              };

              const renderedRows = [];
              // 1. Always render frozen header rows at top
              for (let r = 0; r < frozenRowCount; r += 1) {
                renderedRows.push(renderSheetRow(r));
              }
              // 2. Top virtualization spacer
              if (virtualWindow.topSpacer > 0) {
                renderedRows.push(
                  <tr key="virt-top" aria-hidden="true" style={{ height: virtualWindow.topSpacer }}>
                    <td colSpan={colCount + 1} style={{ padding: 0, border: 0, height: virtualWindow.topSpacer }} />
                  </tr>,
                );
              }
              // 3. Visible data rows + overscan
              if (dataRowCount > 0 && virtualWindow.end >= virtualWindow.start) {
                for (let offset = virtualWindow.start; offset <= virtualWindow.end; offset += 1) {
                  renderedRows.push(renderSheetRow(frozenRowCount + offset));
                }
              }
              // 4. Bottom virtualization spacer
              if (virtualWindow.bottomSpacer > 0) {
                renderedRows.push(
                  <tr key="virt-bottom" aria-hidden="true" style={{ height: virtualWindow.bottomSpacer }}>
                    <td colSpan={colCount + 1} style={{ padding: 0, border: 0, height: virtualWindow.bottomSpacer }} />
                  </tr>,
                );
              }
              return renderedRows;
            })()}
          </tbody>
        </table>
      </div>
      )}

      {/* Bottom Sheet Tabs + Live Selection Summary Status Bar (SUM / AVG / COUNT) */}
      <div
        className="flex h-9 shrink-0 items-center justify-between gap-2 px-2.5"
        style={{
          background: isDark ? "var(--bg-panel)" : "#F8F9FA",
          borderTop: isDark ? "1px solid var(--edge-hairline)" : "1px solid #DADCE0",
        }}
      >
        {/* Left: Sheet Tabs */}
        <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
          {!readOnly ? (
            <button
              type="button"
              title="新建工作表"
              onClick={() => {
                if (editingCell) commitActiveEdit(editingCell);
                else if (formulaEditRef.current) commitActiveEdit(formulaEditRef.current);
                handleAddSheet();
              }}
              className={cn(
                "inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full transition-colors cursor-pointer",
                isDark ? "text-[#9CA3AF] hover:bg-white/10 hover:text-white" : "text-[#444746] hover:bg-black/5",
              )}
            >
              <Plus size={14} />
            </button>
          ) : null}

          {sheets.map((tab) => {
            const active = tab.id === activeTab.id;
            const isRenaming = renamingTabId === tab.id;
            return (
              <div
                key={tab.id}
                onClick={() => {
                  if (!isRenaming && tab.id !== activeTab.id) {
                    if (editingCell) commitActiveEdit(editingCell);
                    else if (formulaEditRef.current) commitActiveEdit(formulaEditRef.current);
                    setActiveTabId(tab.id);
                  }
                }}
                onDoubleClick={() => {
                  if (readOnly) return;
                  setRenamingTabId(tab.id);
                  setRenameDraft(tab.title);
                }}
                className="group flex h-7 shrink-0 items-center gap-1 rounded-t-md px-2.5 transition-colors cursor-pointer"
                style={{
                  fontSize: 12,
                  fontWeight: active ? 600 : 450,
                  background: active ? (isDark ? "#1C1D21" : "#FFFFFF") : "transparent",
                  color: active ? ("var(--ink-primary)") : isDark ? "#9CA3AF" : "#5F6368",
                  border: active
                    ? isDark
                      ? "1px solid rgba(255,255,255,0.1)"
                      : "1px solid #DADCE0"
                    : "1px solid transparent",
                  borderBottom: active ? "2px solid var(--ink-primary)" : undefined,
                }}
              >
                {isRenaming ? (
                  <input
                    autoFocus
                    type="text"
                    value={renameDraft}
                    onChange={(e) => setRenameDraft(e.target.value)}
                    onBlur={() => handleRenameSheet(tab.id, renameDraft)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") handleRenameSheet(tab.id, renameDraft);
                      else if (e.key === "Escape") setRenamingTabId(null);
                    }}
                    className="w-20 border-0 bg-transparent text-[12px] outline-none"
                    style={{ color: "var(--ink-primary)" }}
                  />
                ) : (
                  <span>{tab.title}</span>
                )}
                {!readOnly && sheets.length > 1 && !isRenaming ? (
                  <button
                    type="button"
                    title="删除工作表"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDeleteSheet(tab.id);
                    }}
                    className="ml-0.5 hidden h-4 w-4 items-center justify-center rounded-full hover:bg-black/10 group-hover:inline-flex cursor-pointer"
                  >
                    <X size={10} />
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>

        {/* Right: Live Numeric Summary Pills + Quick Append Row */}
        <div className="flex shrink-0 items-center gap-2">
          <div
            className="tp-tabular flex items-center gap-2 rounded-full px-2.5 py-0.5 text-[11.5px]"
            style={{
              background: isDark ? "rgba(255,255,255,0.05)" : "#FFFFFF",
              border: isDark ? "0.5px solid rgba(255,255,255,0.09)" : "0.5px solid #DADCE0",
              color: isDark ? "#D1D5DB" : "#3C4043",
            }}
          >
            {selectionStats.numericCount > 0 ? (
              <>
                <span>
                  <span style={{ color: "var(--ink-tertiary)" }}>SUM </span>
                  <strong>{fmtStatNum(selectionStats.sum)}</strong>
                </span>
                <span style={{ color: "var(--edge-strong)" }}>·</span>
                <span>
                  <span style={{ color: "var(--ink-tertiary)" }}>AVG </span>
                  <strong>{fmtStatNum(selectionStats.avg)}</strong>
                </span>
                <span style={{ color: "var(--edge-strong)" }}>·</span>
              </>
            ) : null}
            <span>
              <span style={{ color: "var(--ink-tertiary)" }}>COUNT </span>
              <strong>{selectionStats.count}</strong>
            </span>
          </div>


          {!readOnly ? (
            <button
              type="button"
              onClick={handleAppendRow}
              className={cn(
                "inline-flex h-6 items-center gap-1 rounded-full px-2 text-[11.5px] font-medium transition-colors cursor-pointer",
                isDark ? "text-[#9CA3AF] hover:bg-white/10 hover:text-white" : "text-[#444746] hover:bg-black/5",
              )}
            >
              + 添加一行
            </button>
          ) : (
            <span className="px-2 text-[11px]" style={{ color: "var(--ink-muted)" }}>
              只读模式
            </span>
          )}
        </div>
      </div>

      <ForwardMessageModal
        target={forwardTarget}
        onClose={() => setForwardTarget(null)}
      />
    </div>
  );
}
