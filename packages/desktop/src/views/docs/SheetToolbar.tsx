/**
 * Track 2 sheet tools: ONE non-wrapping row portaled into the 44px EditorShell bar (view switch, bold / italic,
 * number format, freeze, sort, rows & cols, filter, format inspector, export). Colours, conditional formats, charts
 * and structure live in the on-demand right inspector; the 44px formula bar sits with the grid.
 * Swiss monochrome only: tokens, no brand / Apple / Google blue.
 */
import type { SheetCell, SheetDisplayFormat as SharedDisplayFormat } from "@3pace/shared";
import { cn } from "@3pace/ui";
import { EditorShellPopover, EditorShellToolbar } from "./shell/editorShellBridge.tsx";
import {
  ArrowDownZA,
  ArrowUpAZ,
  Bold,
  ChevronDown,
  Download,
  FileDown,
  Filter,
  Forward,
  Italic,
  Kanban,
  Loader2,
  PanelRight,
  Rows3,
  Snowflake,
  Sparkles,
  Table2,
  Upload,
} from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";
import { FormulaBar } from "./sheet/FormulaBar.tsx";
import { DISPLAY_FORMATS } from "./sheet/FormatInspector.tsx";

export type SheetDisplayFormat = SharedDisplayFormat;
/** Cells carry token colours and display formats natively (shared `SheetCell`). */
export type RichSheetCell = SheetCell;
export type SheetViewMode = "table" | "kanban";

export interface SheetToolbarProps {
  isDark?: boolean;
  readOnly?: boolean;
  viewMode: SheetViewMode;
  onChangeViewMode: (mode: SheetViewMode) => void;
  coordLabel: string;
  primaryCell: RichSheetCell;
  formulaValue: string;
  frozenFirstRow: boolean;
  canDeleteRow: boolean;
  canDeleteCol: boolean;
  importing?: boolean;
  exporting?: boolean;
  exportingPdf?: boolean;
  copied?: boolean;
  onFormulaFocus: () => void;
  onFormulaChange: (raw: string) => void;
  onFormulaCommit: (moveDown?: boolean) => void;
  onFormulaCancel: () => void;
  onApplyStyle: (patch: Partial<RichSheetCell>, wholeSheet?: boolean) => void;
  onToggleFreezeRow: (freeze: boolean) => void;
  onSortCol: (direction: "asc" | "desc") => void;
  onInsertRow: () => void;
  onInsertCol: () => void;
  onDeleteSelectedRows: () => void;
  onDeleteSelectedCols: () => void;
  onImportFile: (file: File) => void;
  onCopySheet?: () => void;
  onForwardSheet?: () => void;
  onExportPdf?: () => void;
  onExportXlsx: () => void;
  onExportCsv: () => void;
  /* Track 2 */
  inspectorOpen?: boolean;
  onToggleInspector?: () => void;
  filterActive?: boolean;
  onToggleFilter?: () => void;
  onSendSelectionToAi?: () => void;
  onJumpTo?: (ref: string) => boolean;
  /** render the formula bar here (default) — the editor passes false and mounts it with the grid itself */
  showFormulaBar?: boolean;
  formulaBarRef?: RefObject<HTMLDivElement | null>;
}

export function resolveCellDisplayFormat(cell: RichSheetCell): SheetDisplayFormat {
  if (cell.displayFormat) return cell.displayFormat;
  if (cell.format === "percent") return "percent";
  if (cell.format === "currency_usd") return "currency_usd";
  if (cell.format === "number") return "decimal";
  return "plain";
}

type Menu = "format" | "rows" | "export";

export function SheetToolbar(p: SheetToolbarProps) {
  const { readOnly = false, viewMode } = p;
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [openMenu, setOpenMenu] = useState<Menu | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target as Node | null;
      if (containerRef.current?.contains(t) || menuRef.current?.contains(t)) return;
      setOpenMenu(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenMenu(null);
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [openMenu]);

  const fmt = resolveCellDisplayFormat(p.primaryCell);
  const fmtLabel = DISPLAY_FORMATS.find((f) => f.value === fmt)?.label ?? "常规";
  const busy = p.exporting || p.exportingPdf || p.importing;

  const icon = (active = false) =>
    cn(
      "tp-focus-ring inline-flex h-7 w-7 items-center justify-center rounded-[7px] transition-colors disabled:cursor-not-allowed disabled:opacity-35",
      active ? "bg-[var(--bg-raised)] text-[var(--ink-primary)]" : "text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]",
    );
  const chip = (active = false) =>
    cn(
      "tp-focus-ring inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-[7px] px-2 text-[12px] transition-colors disabled:cursor-not-allowed disabled:opacity-35",
      active ? "bg-[var(--bg-raised)] font-medium text-[var(--ink-primary)]" : "text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]",
    );
  const item =
    "tp-focus-ring flex w-full items-center gap-2 rounded-[8px] border-0 bg-transparent px-2.5 py-1.5 text-left text-[12px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-45";
  const divider = <span aria-hidden className="mx-1 h-3.5 w-[0.5px] shrink-0" style={{ background: "var(--edge-hairline)" }} />;
  const popoverStyle = { background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)", boxShadow: "var(--shadow-popover)" };
  const toggle = (m: Menu) => setOpenMenu((cur) => (cur === m ? null : m));

  const viewTab = (mode: SheetViewMode, label: string, Icon: typeof Table2) => (
    <button
      type="button"
      role="tab"
      aria-selected={viewMode === mode}
      onClick={() => p.onChangeViewMode(mode)}
      className="tp-focus-ring inline-flex h-6 items-center gap-1 rounded-full px-2.5 text-[11.5px] transition-colors"
      style={{
        background: viewMode === mode ? "var(--bg-elevated)" : "transparent",
        color: viewMode === mode ? "var(--ink-primary)" : "var(--ink-secondary)",
        fontWeight: viewMode === mode ? 600 : 450,
        boxShadow: viewMode === mode ? "var(--shadow-xs)" : "none",
      }}
    >
      <Icon size={12} />
      <span>{label}</span>
    </button>
  );

  return (
    <div className="shrink-0">
      <EditorShellToolbar
        containerRef={containerRef}
        className="flex h-11 flex-nowrap items-center justify-between gap-2 overflow-x-auto px-3"
        style={{ background: "var(--bg-canvas)", borderBottom: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex flex-nowrap items-center gap-0.5">
          <div role="tablist" aria-label="表格视图切换" className="mr-1 inline-flex items-center rounded-full p-0.5" style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}>
            {viewTab("table", "表格视图", Table2)}
            {viewTab("kanban", "看板视图", Kanban)}
          </div>
          {divider}
          <button type="button" disabled={readOnly} aria-pressed={!!p.primaryCell.bold} title="加粗 (⌘B)" onClick={() => p.onApplyStyle({ bold: !p.primaryCell.bold })} className={icon(!!p.primaryCell.bold)}>
            <Bold size={13.5} strokeWidth={2.2} />
          </button>
          <button type="button" disabled={readOnly} aria-pressed={!!p.primaryCell.italic} title="斜体 (⌘I)" onClick={() => p.onApplyStyle({ italic: !p.primaryCell.italic })} className={icon(!!p.primaryCell.italic)}>
            <Italic size={13.5} />
          </button>
          <div className="relative">
            <button type="button" disabled={readOnly} title="数字格式" aria-haspopup="menu" aria-expanded={openMenu === "format"} onClick={() => toggle("format")} className={chip(openMenu === "format")}>
              <span className="tp-tabular">{fmtLabel}</span>
              <ChevronDown size={11} className="opacity-70" />
            </button>
            {openMenu === "format" ? (
              <EditorShellPopover popoverRef={menuRef} role="menu" className="tp-popover w-52 rounded-[11px] p-1" style={popoverStyle}>
                {DISPLAY_FORMATS.map((f) => (
                  <button
                    key={f.value}
                    type="button"
                    role="menuitemradio"
                    aria-checked={fmt === f.value}
                    onClick={() => {
                      setOpenMenu(null);
                      p.onApplyStyle({ displayFormat: f.value });
                    }}
                    className={cn(item, "justify-between")}
                  >
                    <span>{f.label}</span>
                    <span className="tp-tabular text-[11px]" style={{ color: "var(--ink-tertiary)" }}>{f.example}</span>
                  </button>
                ))}
              </EditorShellPopover>
            ) : null}
          </div>
          {divider}
          <button type="button" disabled={readOnly} aria-pressed={p.frozenFirstRow} title={p.frozenFirstRow ? "取消冻结首行" : "冻结首行"} onClick={() => p.onToggleFreezeRow(!p.frozenFirstRow)} className={icon(p.frozenFirstRow)}>
            <Snowflake size={13.5} />
          </button>
          <button type="button" disabled={readOnly} title="按当前列升序 (A→Z)" onClick={() => p.onSortCol("asc")} className={icon()}>
            <ArrowUpAZ size={13.5} />
          </button>
          <button type="button" disabled={readOnly} title="按当前列降序 (Z→A)" onClick={() => p.onSortCol("desc")} className={icon()}>
            <ArrowDownZA size={13.5} />
          </button>
          <div className="relative">
            <button type="button" disabled={readOnly} title="行与列" aria-haspopup="menu" aria-expanded={openMenu === "rows"} onClick={() => toggle("rows")} className={icon(openMenu === "rows")}>
              <Rows3 size={13.5} />
            </button>
            {openMenu === "rows" ? (
              <EditorShellPopover popoverRef={menuRef} role="menu" className="tp-popover w-44 rounded-[11px] p-1" style={popoverStyle}>
                {[
                  ["下方插入行", p.onInsertRow, true],
                  ["右侧插入列", p.onInsertCol, true],
                  ["删除所选行", p.onDeleteSelectedRows, p.canDeleteRow],
                  ["删除所选列", p.onDeleteSelectedCols, p.canDeleteCol],
                ].map(([label, fn, enabled]) => (
                  <button
                    key={label as string}
                    type="button"
                    role="menuitem"
                    disabled={!enabled}
                    onClick={() => {
                      setOpenMenu(null);
                      (fn as () => void)();
                    }}
                    className={item}
                  >
                    {label as string}
                  </button>
                ))}
              </EditorShellPopover>
            ) : null}
          </div>
          {p.onToggleFilter ? (
            <button type="button" disabled={readOnly} aria-pressed={!!p.filterActive} title={p.filterActive ? "关闭筛选" : "筛选所选区域"} onClick={p.onToggleFilter} className={icon(!!p.filterActive)}>
              <Filter size={13.5} />
            </button>
          ) : null}
          {divider}
          <button type="button" aria-pressed={!!p.inspectorOpen} title="格式面板（颜色、条件格式、图表、结构）" onClick={() => p.onToggleInspector?.()} className={chip(!!p.inspectorOpen)}>
            <PanelRight size={13} />
            <span>格式</span>
          </button>
          {p.onSendSelectionToAi ? (
            <button type="button" title="把所选区域发给 AI" onClick={p.onSendSelectionToAi} className={icon()}>
              <Sparkles size={13.5} />
            </button>
          ) : null}
        </div>

        <div className="relative flex shrink-0 items-center gap-1">
          <input
            ref={fileInputRef}
            type="file"
            accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) p.onImportFile(file);
              e.target.value = "";
            }}
          />
          <button
            type="button"
            title="导出、导入与转发"
            aria-haspopup="menu"
            aria-expanded={openMenu === "export"}
            onClick={() => toggle("export")}
            className={chip(openMenu === "export")}
            style={{ border: "0.5px solid var(--edge-hairline)", background: openMenu === "export" ? "var(--bg-raised)" : "var(--bg-elevated)" }}
          >
            {busy ? <Loader2 size={12.5} className="animate-spin" /> : <Download size={12.5} strokeWidth={1.7} />}
            <span>{p.exporting || p.exportingPdf ? "导出中…" : p.importing ? "导入中…" : "导出"}</span>
            <ChevronDown size={11.5} className="opacity-70" />
          </button>
          {openMenu === "export" ? (
            <EditorShellPopover align="right" popoverRef={menuRef} role="menu" className="tp-popover w-48 rounded-[11px] p-1" style={popoverStyle}>
              <button type="button" role="menuitem" disabled={p.exporting} onClick={() => { setOpenMenu(null); p.onExportXlsx(); }} className={item}>
                <Download size={13} className="opacity-75" />
                <span>导出 Excel (.xlsx)</span>
              </button>
              <button type="button" role="menuitem" onClick={() => { setOpenMenu(null); p.onExportCsv(); }} className={item}>
                <Download size={13} className="opacity-75" />
                <span>导出 CSV (.csv)</span>
              </button>
              {p.onExportPdf ? (
                <button type="button" role="menuitem" disabled={p.exportingPdf} onClick={() => { setOpenMenu(null); p.onExportPdf?.(); }} className={item}>
                  <FileDown size={13} className="opacity-75" />
                  <span>导出 PDF (.pdf)</span>
                </button>
              ) : null}
              <div className="my-1" style={{ borderTop: "0.5px solid var(--edge-hairline)" }} />
              <button type="button" role="menuitem" disabled={readOnly || p.importing} onClick={() => { setOpenMenu(null); fileInputRef.current?.click(); }} className={item}>
                <Upload size={13} className="opacity-75" />
                <span>导入 .xlsx / .csv</span>
              </button>
              {p.onForwardSheet ? (
                <button type="button" role="menuitem" onClick={() => { setOpenMenu(null); p.onForwardSheet?.(); }} className={item}>
                  <Forward size={13} className="opacity-75" />
                  <span>转发到聊天</span>
                </button>
              ) : null}
            </EditorShellPopover>
          ) : null}
        </div>
      </EditorShellToolbar>

      {viewMode === "table" && p.showFormulaBar !== false ? (
        <FormulaBar
          nameLabel={p.coordLabel}
          value={p.formulaValue}
          readOnly={readOnly}
          onFocus={p.onFormulaFocus}
          onChange={p.onFormulaChange}
          onCommit={(down) => p.onFormulaCommit(down)}
          onCancel={p.onFormulaCancel}
          onJump={p.onJumpTo}
        />
      ) : null}
    </div>
  );
}
