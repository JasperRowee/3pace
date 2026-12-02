import type { CellAlign, DocItem, SheetCell, SheetTab } from "@3pace/shared";
import { Button, IconButton } from "@3pace/ui";
import { Plus } from "lucide-react";
import { useEffect, useState } from "react";
import {
  colIndexToLetter,
  evaluateSheetCell,
  exportSheetTabCsv,
  formatCellDisplay,
  formatCoordLabel,
} from "../../lib/formulas.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
import { SheetToolbar } from "./SheetToolbar.tsx";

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

const DEFAULT_SHEET: SheetTab = {
  id: "sheet-1",
  title: "Sheet1",
  frozenRows: 1,
  frozenCols: 0,
  colWidths: {},
  rows: Array.from({ length: 10 }, (_, r) =>
    Array.from({ length: 7 }, (__, c) => ({
      raw: r === 0 ? `列 ${colIndexToLetter(c)}` : "",
      bold: r === 0,
      align: "left" as const,
    })),
  ),
};

export function SheetEditor({ doc }: { doc: DocItem }) {
  const { updateDocOptimistic, setDocsSelectionLabel } = useAppState();
  const sheets = doc.sheets && doc.sheets.length > 0 ? doc.sheets : [DEFAULT_SHEET];
  const [activeTabId, setActiveTabId] = useState<string>(sheets[0]!.id);
  const activeTab = sheets.find((s) => s.id === activeTabId) ?? sheets[0]!;

  const [selStart, setSelStart] = useState<{ r: number; c: number }>({ r: 0, c: 0 });
  const [selEnd, setSelEnd] = useState<{ r: number; c: number }>({ r: 0, c: 0 });
  const [editingCell, setEditingCell] = useState<{ r: number; c: number } | null>(null);

  useEffect(() => {
    if (!sheets.some((s) => s.id === activeTabId)) setActiveTabId(sheets[0]!.id);
  }, [doc.id, sheets, activeTabId]);

  const minR = Math.min(selStart.r, selEnd.r);
  const maxR = Math.max(selStart.r, selEnd.r);
  const minC = Math.min(selStart.c, selEnd.c);
  const maxC = Math.max(selStart.c, selEnd.c);
  const coordLabel = formatCoordLabel(minR, minC, maxR, maxC);

  useEffect(() => {
    setDocsSelectionLabel(coordLabel);
  }, [coordLabel, setDocsSelectionLabel]);

  const primaryCell: SheetCell = activeTab.rows[selStart.r]?.[selStart.c] ?? { raw: "" };
  const colCount = Math.max(6, ...activeTab.rows.map((r) => r.length));

  const commitTabPatch = (updater: (tab: SheetTab) => SheetTab) => {
    void updateDocOptimistic(doc.id, { sheets: sheets.map((t) => (t.id === activeTab.id ? updater(t) : t)) });
  };

  const updateCellRaw = (r: number, c: number, raw: string) => {
    commitTabPatch((tab) => ({
      ...tab,
      rows: tab.rows.map((row, ri) =>
        ri === r
          ? Array.from({ length: Math.max(row.length, c + 1) }, (_, ci) =>
              ci === c ? { ...(row[ci] ?? { raw: "" }), raw } : (row[ci] ?? { raw: "" }),
            )
          : row,
      ),
    }));
  };

  const applyCellsStyle = (patch: Partial<SheetCell>, wholeSheet = false) => {
    commitTabPatch((tab) => ({
      ...tab,
      rows: tab.rows.map((row, r) =>
        row.map((cell, c) => (wholeSheet || (r >= minR && r <= maxR && c >= minC && c <= maxC) ? { ...cell, ...patch } : cell)),
      ),
    }));
  };

  const handleExportCsv = () => {
    const csvWithBom = `\uFEFF${exportSheetTabCsv(activeTab)}`;
    const blob = new Blob([csvWithBom], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${doc.title}-${activeTab.title}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleAddRow = () => {
    commitTabPatch((t) => ({
      ...t,
      rows: [...t.rows, Array.from({ length: colCount }, () => ({ raw: "" }))],
    }));
  };

  const handleAddCol = () => {
    commitTabPatch((t) => ({
      ...t,
      rows: t.rows.map((row, rIdx) => {
        const padded = Array.from({ length: colCount }, (_, ci) => row[ci] ?? { raw: "" });
        return [
          ...padded,
          {
            raw: rIdx === 0 ? `列 ${colIndexToLetter(colCount)}` : "",
            bold: rIdx === 0,
            align: "left" as const,
          },
        ];
      }),
    }));
  };

  const handleAddSheet = () => {
    const nextId = `sheet-${Date.now()}`;
    void updateDocOptimistic(doc.id, {
      sheets: [...sheets, { ...DEFAULT_SHEET, id: nextId, title: `Sheet${sheets.length + 1}` }],
    });
    setActiveTabId(nextId);
  };

  const handleImportCsvFile = async (file: File) => {
    try {
      const text = await file.text();
      const parsed = parseCsvText(text);
      if (parsed.length === 0) return;
      const maxCols = Math.max(6, ...parsed.map((r) => r.length));
      const sheetRows: SheetCell[][] = parsed.map((row, rIdx) =>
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
      await updateDocOptimistic(doc.id, { sheets: [...sheets, newTab] });
      setActiveTabId(nextId);
      setSelStart({ r: 0, c: 0 });
      setSelEnd({ r: 0, c: 0 });
    } catch {
      // Ignore malformed file read errors
    }
  };

  return (
    <div className="flex flex-1 min-h-0 flex-col overflow-hidden" style={{ background: "var(--bg-canvas)" }}>
      <SheetToolbar
        coordLabel={coordLabel}
        primaryCell={primaryCell}
        frozenFirstRow={activeTab.frozenRows > 0}
        onRawChange={(raw) => updateCellRaw(selStart.r, selStart.c, raw)}
        onApplyStyle={applyCellsStyle}
        onToggleFreezeRow={(freeze) => commitTabPatch((t) => ({ ...t, frozenRows: freeze ? 1 : 0 }))}
        onAddRow={handleAddRow}
        onAddCol={handleAddCol}
        onAddSheet={handleAddSheet}
        onImportCsvFile={(file) => void handleImportCsvFile(file)}
        onExportCsv={handleExportCsv}
      />

      <div className="flex-1 overflow-auto" style={{ background: "var(--bg-canvas)" }}>
        <table className="border-collapse select-none" style={{ minWidth: "100%", tableLayout: "fixed" }}>
          <thead>
            <tr>
              <th
                onClick={() => { setSelStart({ r: 0, c: 0 }); setSelEnd({ r: Math.max(0, activeTab.rows.length - 1), c: Math.max(0, colCount - 1) }); }}
                title="点击全选工作表"
                style={{ position: "sticky", top: 0, left: 0, zIndex: 5, width: 42, height: 28, background: "var(--bg-subtle)", borderRight: "0.5px solid var(--edge-hairline)", borderBottom: "0.5px solid var(--edge-hairline)", fontSize: 10.5, color: "var(--ink-muted)", cursor: "pointer" }}
              >
                ◢
              </th>
              {Array.from({ length: colCount }, (_, c) => (
                <th
                  key={c}
                  onClick={() => {
                    setSelStart({ r: 0, c });
                    setSelEnd({ r: Math.max(0, activeTab.rows.length - 1), c });
                  }}
                  style={{
                    position: "sticky",
                    top: 0,
                    zIndex: 4,
                    width: activeTab.colWidths[c] ?? 124,
                    height: 28,
                    background: "var(--bg-subtle)",
                    borderRight: "0.5px solid var(--edge-hairline)",
                    borderBottom: "0.5px solid var(--edge-hairline)",
                    fontSize: 11,
                    fontWeight: 600,
                    color: "var(--ink-tertiary)",
                    cursor: "pointer",
                  }}
                >
                  {colIndexToLetter(c)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {activeTab.rows.map((row, r) => {
              const isFrozenRow = r < activeTab.frozenRows;
              return (
                <tr key={r}>
                  <td
                    onClick={() => {
                      setSelStart({ r, c: 0 });
                      setSelEnd({ r, c: colCount - 1 });
                    }}
                    className="tp-tabular text-center"
                    style={{
                      position: "sticky",
                      left: 0,
                      zIndex: isFrozenRow ? 4 : 2,
                      height: 32,
                      background: "var(--bg-subtle)",
                      borderRight: "0.5px solid var(--edge-hairline)",
                      borderBottom: "0.5px solid var(--edge-hairline)",
                      fontSize: 11,
                      color: "var(--ink-muted)",
                      cursor: "pointer",
                    }}
                  >
                    {r + 1}
                  </td>
                  {Array.from({ length: colCount }, (_, c) => {
                    const cell = row[c] ?? { raw: "" };
                    const inSel = r >= minR && r <= maxR && c >= minC && c <= maxC;
                    const isEditing = editingCell?.r === r && editingCell.c === c;
                    const display = formatCellDisplay(evaluateSheetCell(activeTab.rows, r, c), cell.format);
                    const align: CellAlign = cell.align ?? "left";

                    return (
                      <td
                        key={c}
                        onClick={(e) => {
                          if (e.shiftKey) setSelEnd({ r, c });
                          else {
                            setSelStart({ r, c });
                            setSelEnd({ r, c });
                          }
                          if (!isEditing) setEditingCell(null);
                        }}
                        onDoubleClick={() => setEditingCell({ r, c })}
                        style={{
                          position: isFrozenRow ? "sticky" : "relative",
                          top: isFrozenRow ? 28 : undefined,
                          zIndex: isFrozenRow ? 3 : 1,
                          height: 32,
                          padding: "0 8px",
                          background: inSel ? "var(--bg-subtle)" : isFrozenRow ? "var(--bg-panel)" : "var(--bg-canvas)",
                          borderRight: "0.5px solid var(--edge-hairline)",
                          borderBottom: isFrozenRow ? "1px solid var(--edge-strong)" : "0.5px solid var(--edge-hairline)",
                          outline: selStart.r === r && selStart.c === c ? "1.5px solid var(--ink-primary)" : undefined,
                          outlineOffset: -1.5,
                          textAlign: align,
                          fontWeight: cell.bold || isFrozenRow ? 600 : 400,
                          fontSize: 12.5,
                          color: "var(--ink-primary)",
                          whiteSpace: "nowrap",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                        }}
                      >
                        {isEditing ? (
                          <input
                            autoFocus
                            type="text"
                            value={cell.raw}
                            onChange={(e) => updateCellRaw(r, c, e.target.value)}
                            onBlur={() => setEditingCell(null)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === "Escape") setEditingCell(null);
                            }}
                            className="font-mono-code w-full border-0 bg-transparent outline-none"
                            style={{ fontSize: 12.5, textAlign: align }}
                          />
                        ) : (
                          <span className="tp-tabular">{display}</span>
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

      <div
        className="flex h-8 shrink-0 items-center justify-between px-3"
        style={{ background: "var(--bg-panel)", borderTop: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex items-center gap-1">
          {sheets.map((tab) => {
            const active = tab.id === activeTab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTabId(tab.id)}
                className="rounded px-2.5 py-1"
                style={{
                  fontSize: 11.5,
                  fontWeight: active ? 600 : 450,
                  background: active ? "var(--bg-elevated)" : "transparent",
                  border: active ? "0.5px solid var(--edge-hairline)" : "0.5px solid transparent",
                  color: active ? "var(--ink-primary)" : "var(--ink-tertiary)",
                }}
              >
                {tab.title}
              </button>
            );
          })}
          <IconButton
            label="新建工作表"
            size="sm"
            onClick={() => {
              const nextId = `sheet-${Date.now()}`;
              void updateDocOptimistic(doc.id, {
                sheets: [...sheets, { ...DEFAULT_SHEET, id: nextId, title: `Sheet${sheets.length + 1}` }],
              });
              setActiveTabId(nextId);
            }}
          >
            <Plus size={12.5} />
          </IconButton>
        </div>

        <Button
          size="xs"
          variant="ghost"
          onClick={() =>
            commitTabPatch((t) => ({ ...t, rows: [...t.rows, Array.from({ length: colCount }, () => ({ raw: "" }))] }))
          }
        >
          + 添加一行
        </Button>
      </div>
    </div>
  );
}
