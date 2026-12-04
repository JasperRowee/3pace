import type { CellAlign, DocItem, SheetTab } from "@3pace/shared";
import { cn } from "@3pace/ui";
import { Plus, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  colIndexToLetter,
  evaluateSheetCell,
  formatCellDisplay,
  formatCoordLabel,
} from "../../lib/formulas.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
import {
  SheetToolbar,
  resolveCellDisplayFormat,
  type RichSheetCell,
} from "./SheetToolbar.tsx";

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
  return tab.rows
    .map((row, rIdx) =>
      row
        .map((rawCell, cIdx) => {
          const cell = rawCell as RichSheetCell;
          const evaluated = evaluateSheetCell(tab.rows, rIdx, cIdx);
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

function cloneSheets(tabs: SheetTab[]): SheetTab[] {
  return tabs.map((t) => ({
    ...t,
    frozenRows: t.frozenRows ?? 0,
    frozenCols: t.frozenCols ?? 0,
    colWidths: { ...(t.colWidths ?? {}) },
    rows: (Array.isArray(t.rows) ? t.rows : []).map((r) => (Array.isArray(r) ? r.map((c) => ({ ...c })) : [])),
  }));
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
  const { snapshot, theme, updateDocOptimistic, setDocsSelectionLabel, resolveReview } = useAppState();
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

  const [selStart, setSelStart] = useState<{ r: number; c: number }>({ r: 0, c: 0 });
  const [selEnd, setSelEnd] = useState<{ r: number; c: number }>({ r: 0, c: 0 });
  const [editingCell, setEditingCell] = useState<ActiveCellEdit | null>(null);
  const [formulaEdit, setFormulaEdit] = useState<ActiveCellEdit | null>(null);
  const [undoStack, setUndoStack] = useState<SheetTab[][]>([]);
  const [redoStack, setRedoStack] = useState<SheetTab[][]>([]);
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
      setActiveTabId(sheets[0]!.id);
    } else if (!sheets.some((s) => s.id === activeTabId)) {
      setActiveTabId(sheets[0]!.id);
    }
  }, [doc.id, sheets, activeTabId]);

  const rowCount = Math.max(1, activeTab.rows.length);
  const colCount = Math.max(6, ...activeTab.rows.map((r) => r.length));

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

  const commitSheets = useCallback(
    (nextSheets: SheetTab[], recordUndo = true) => {
      if (readOnly) return;
      if (recordUndo) {
        setUndoStack((prev) => [...prev.slice(-49), cloneSheets(sheets)]);
        setRedoStack([]);
      }
      void updateDocOptimistic(doc.id, { sheets: nextSheets });
    },
    [doc.id, readOnly, sheets, updateDocOptimistic],
  );

  const commitTabPatch = useCallback(
    (updater: (tab: SheetTab) => SheetTab, recordUndo = true) => {
      const next = sheets.map((t) => (t.id === activeTab.id ? updater(t) : t));
      commitSheets(next, recordUndo);
    },
    [activeTab.id, commitSheets, sheets],
  );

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
    const prev = undoStackRef.current;
    if (prev.length === 0) return;
    const last = prev[prev.length - 1]!;
    const nextUndo = prev.slice(0, -1);
    const nextRedo = [cloneSheets(sheets), ...redoStackRef.current.slice(0, 49)];
    undoStackRef.current = nextUndo;
    redoStackRef.current = nextRedo;
    setUndoStack(nextUndo);
    setRedoStack(nextRedo);
    setEditingCell(null);
    formulaEditRef.current = null;
    setFormulaEdit(null);
    void updateDocOptimistic(doc.id, { sheets: last });
  }, [doc.id, sheets, updateDocOptimistic]);

  const handleRedo = useCallback(() => {
    const prev = redoStackRef.current;
    if (prev.length === 0) return;
    const next = prev[0]!;
    const nextUndo = [...undoStackRef.current.slice(-49), cloneSheets(sheets)];
    const nextRedo = prev.slice(1);
    undoStackRef.current = nextUndo;
    redoStackRef.current = nextRedo;
    setUndoStack(nextUndo);
    setRedoStack(nextRedo);
    setEditingCell(null);
    formulaEditRef.current = null;
    setFormulaEdit(null);
    void updateDocOptimistic(doc.id, { sheets: next });
  }, [doc.id, sheets, updateDocOptimistic]);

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
      return { ...t, rows: nextRows };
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
      return { ...t, colWidths: nextWidths, rows: nextRows };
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

  const handleImportCsvFile = async (file: File) => {
    try {
      const text = await file.text();
      const parsed = parseCsvText(text);
      if (parsed.length === 0) return;
      const maxCols = Math.max(6, ...parsed.map((r) => r.length));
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
    } catch {
      // Ignore malformed file read errors
    }
  };

  const startCellEditing = useCallback(
    (r: number, c: number, initialDraft?: string) => {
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
    [activeTab.rows],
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
      e.preventDefault();
      if (e.shiftKey) handleRedo();
      else handleUndo();
      return;
    }
    if (mod && key.toLowerCase() === "y") {
      e.preventDefault();
      handleRedo();
      return;
    }
    if (mod && key.toLowerCase() === "b") {
      e.preventDefault();
      applyCellsStyle({ bold: !primaryCell.bold });
      return;
    }
    if (mod && key.toLowerCase() === "i") {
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
      e.preventDefault();
      startCellEditing(safeStartR, safeStartC);
      return;
    }

    if (key === "Backspace" || key === "Delete") {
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
      e.preventDefault();
      startCellEditing(safeStartR, safeStartC, key);
    }
  };

  // Live selection summary stats (SUM / AVG / COUNT)
  const selectionStats = useMemo(() => {
    let count = 0;
    const nums: number[] = [];
    for (let r = minR; r <= maxR; r += 1) {
      for (let c = minC; c <= maxC; c += 1) {
        const cell = activeTab.rows[r]?.[c];
        const raw = cell?.raw ?? "";
        if (raw.trim() !== "") {
          count += 1;
          const evaluated = evaluateSheetCell(activeTab.rows, r, c);
          const n = tryExtractNumeric(evaluated, raw);
          if (n !== null) nums.push(n);
        }
      }
    }
    const sum = nums.reduce((acc, v) => acc + v, 0);
    const avg = nums.length > 0 ? sum / nums.length : 0;
    return {
      count,
      numericCount: nums.length,
      sum,
      avg,
      min: nums.length > 0 ? Math.min(...nums) : 0,
      max: nums.length > 0 ? Math.max(...nums) : 0,
    };
  }, [activeTab.rows, minR, maxR, minC, maxC]);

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

  const gridLineColor = isDark ? "rgba(255,255,255,0.08)" : "#E2E4E9";
  const headerBg = isDark ? "#1C1D21" : "#F8F9FA";
  const headerActiveBg = isDark ? "rgba(26,115,232,0.25)" : "#D3E3FD";
  const headerActiveInk = isDark ? "#93C5FD" : "#1A73E8";

  return (
    <div
      className="flex flex-1 min-h-0 flex-col overflow-hidden"
      style={{ background: isDark ? "#141517" : "#FFFFFF" }}
    >
      <SheetToolbar
        isDark={isDark}
        coordLabel={coordLabel}
        primaryCell={primaryCell}
        formulaValue={formulaBarValue}
        frozenFirstRow={activeTab.frozenRows > 0}
        canUndo={undoStack.length > 0}
        canRedo={redoStack.length > 0}
        canDeleteRow={activeTab.rows.length - (maxR - minR + 1) >= 1}
        canDeleteCol={colCount - (maxC - minC + 1) >= 1}
        onUndo={handleUndo}
        onRedo={handleRedo}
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
        onImportCsvFile={(file) => void handleImportCsvFile(file)}
        onExportCsv={handleExportCsv}
      />

      {/* Pending AI ReviewDiff Banner */}
      {pendingReview ? (
        <div
          className="flex shrink-0 items-center justify-between gap-3 px-4 py-1.5"
          style={{
            background: isDark ? "rgba(26,115,232,0.14)" : "#EDF2FA",
            borderBottom: isDark ? "1px solid rgba(96,165,250,0.25)" : "1px solid #D3E3FD",
            fontSize: 12,
          }}
        >
          <div className="flex min-w-0 items-center gap-2">
            <span className="font-semibold" style={{ color: isDark ? "#93C5FD" : "#1A73E8" }}>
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
              className="rounded-full px-2.5 py-0.5 text-[11.5px] font-medium text-white cursor-pointer"
              style={{ background: "#1A73E8" }}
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

      {/* Focusable Google Sheets Grid */}
      <div
        ref={gridRef}
        tabIndex={0}
        onKeyDown={handleGridKeyDown}
        className="flex-1 overflow-auto outline-none"
        style={{ background: isDark ? "#141517" : "#FFFFFF" }}
      >
        <table
          className="border-collapse select-none"
          style={{ minWidth: "100%", tableLayout: "fixed" }}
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
                  width: 44,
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
                        className="absolute right-0 top-0 bottom-0 w-[6px] cursor-col-resize hover:bg-[#1A73E8]/50"
                        style={{
                          background: resizingCol?.col === c ? "#1A73E8" : undefined,
                        }}
                      />
                    </div>
                  </th>
                );
              })}
            </tr>
          </thead>

          <tbody>
            {activeTab.rows.map((row, r) => {
              const isFrozenRow = r < activeTab.frozenRows;
              const isLastFrozenRow = activeTab.frozenRows > 0 && r === activeTab.frozenRows - 1;
              const rowSelected = r >= minR && r <= maxR;
              return (
                <tr key={r}>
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
                      top: isFrozenRow ? 26 + r * 30 : undefined,
                      zIndex: isFrozenRow ? 5 : 2,
                      height: 30,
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
                    const evaluated = evaluateSheetCell(activeTab.rows, r, c);
                    const display = isFormulaLive
                      ? formulaEdit.draft
                      : formatRichCellDisplay(evaluated, cell);
                    const align: CellAlign = cell.align ?? "left";

                    const isTopEdge = inSel && r === minR;
                    const isBottomEdge = inSel && r === maxR;
                    const isLeftEdge = inSel && c === minC;
                    const isRightEdge = inSel && c === maxC;
                    const isBottomRightCorner = inSel && r === maxR && c === maxC;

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
                          if (isDraggingSelRef.current) {
                            setSelEnd({ r, c });
                          }
                        }}
                        onDoubleClick={() => {
                          setSelStart({ r, c });
                          setSelEnd({ r, c });
                          startCellEditing(r, c);
                        }}
                        style={{
                          position: isFrozenRow ? "sticky" : "relative",
                          top: isFrozenRow ? 26 + r * 30 : undefined,
                          zIndex: isEditing ? 4 : isFrozenRow ? 3 : 1,
                          height: 30,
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
                          color: baseInk,
                          whiteSpace: "nowrap",
                          overflow: isBottomRightCorner && !isEditing ? "visible" : "hidden",
                          textOverflow: "ellipsis",
                          cursor: isEditing ? "text" : "cell",
                        }}
                      >
                        {/* Google Sheets Selection Fill & Crisp #1A73E8 Perimeter Overlay */}
                        {inSel && !isEditing ? (
                          <div
                            className="pointer-events-none absolute inset-0"
                            style={{
                              background:
                                minR !== maxR || minC !== maxC
                                  ? "rgba(26, 115, 232, 0.08)"
                                  : isPrimary
                                    ? "rgba(26, 115, 232, 0.04)"
                                    : "rgba(26, 115, 232, 0.08)",
                              borderTop: isTopEdge ? "1.5px solid #1A73E8" : undefined,
                              borderBottom: isBottomEdge ? "1.5px solid #1A73E8" : undefined,
                              borderLeft: isLeftEdge ? "1.5px solid #1A73E8" : undefined,
                              borderRight: isRightEdge ? "1.5px solid #1A73E8" : undefined,
                              boxShadow:
                                isPrimary && (minR !== maxR || minC !== maxC)
                                  ? "inset 0 0 0 1.5px #1A73E8"
                                  : undefined,
                            }}
                          >
                            {isBottomRightCorner ? (
                              <span
                                className="absolute -right-[3.5px] -bottom-[3.5px] h-[7px] w-[7px] rounded-[1px]"
                                style={{
                                  background: "#1A73E8",
                                  border: "1px solid #FFFFFF",
                                  zIndex: 6,
                                }}
                              />
                            ) : null}
                          </div>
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
                              boxShadow: "inset 0 0 0 2px #1A73E8",
                              fontWeight: cell.bold ? 600 : 400,
                              fontStyle: cell.italic ? "italic" : "normal",
                            }}
                          />
                        ) : (
                          <span className="tp-tabular relative z-[1] block truncate">{display}</span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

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
                  color: active ? (isDark ? "#93C5FD" : "#1A73E8") : isDark ? "#9CA3AF" : "#5F6368",
                  border: active
                    ? isDark
                      ? "1px solid rgba(255,255,255,0.1)"
                      : "1px solid #DADCE0"
                    : "1px solid transparent",
                  borderBottom: active ? "2px solid #1A73E8" : undefined,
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
    </div>
  );
}
