import type { CellFormat, SheetCell } from "@3pace/shared";
import { cn } from "@3pace/ui";
import { EditorShellPopover, EditorShellToolbar } from "./shell/editorShellBridge.tsx";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDownZA,
  ArrowUpAZ,
  Bold,
  Check,
  ChevronDown,
  Columns3,
  Copy,
  Download,
  FileDown,
  Forward,
  Italic,
  Kanban,
  Loader2,
  PaintBucket,
  Plus,
  Rows3,
  Snowflake,
  Table2,
  Trash2,
  Upload,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

export type SheetDisplayFormat = "plain" | "currency_cny" | "currency_usd" | "percent" | "decimal" | "number";

export type RichSheetCell = SheetCell & {
  italic?: boolean;
  textColor?: string;
  bgColor?: string;
  displayFormat?: SheetDisplayFormat;
};

const TEXT_COLOR_SWATCHES: Array<{ label: string; value: string | undefined }> = [
  { label: "默认黑", value: undefined },
  { label: "深灰", value: "#4B5563" },
  { label: "红", value: "#D93025" },
  { label: "橙", value: "#E37400" },
  { label: "绿", value: "#1E8E3E" },
  { label: "青", value: "#007B83" },
  { label: "靛蓝", value: "#3F51B5" },
  { label: "紫", value: "#9334E6" },
  { label: "玫红", value: "#D01884" },
];

const FILL_COLOR_SWATCHES: Array<{ label: string; value: string | undefined }> = [
  { label: "无填充", value: undefined },
  { label: "浅灰", value: "#F1F3F4" },
  { label: "淡红", value: "#FCE8E6" },
  { label: "淡橙", value: "#FEF3E2" },
  { label: "淡黄", value: "#FEF7E0" },
  { label: "淡绿", value: "#E6F4EA" },
  { label: "淡青", value: "#E4F7FB" },
  { label: "淡紫", value: "#F3E8FD" },
  { label: "淡粉", value: "#FDE7F3" },
];

const NUMBER_FORMAT_OPTIONS: Array<{
  value: SheetDisplayFormat;
  label: string;
  shortLabel: string;
  example: string;
  baseFormat: CellFormat;
}> = [
  { value: "plain", label: "常规", shortLabel: "常规", example: "自动", baseFormat: "plain" },
  { value: "currency_cny", label: "¥ 货币", shortLabel: "¥ 货币", example: "¥1,234.56", baseFormat: "number" },
  { value: "percent", label: "% 百分比", shortLabel: "% 百分比", example: "25.0%", baseFormat: "percent" },
  { value: "decimal", label: "0.00 小数", shortLabel: "0.00", example: "1,234.56", baseFormat: "number" },
];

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
}

export function resolveCellDisplayFormat(cell: RichSheetCell): SheetDisplayFormat {
  if (cell.displayFormat) return cell.displayFormat;
  if (cell.format === "percent") return "percent";
  if (cell.format === "currency_usd") return "currency_usd";
  if (cell.format === "number") return "decimal";
  return "plain";
}

export function SheetToolbar({
  isDark = false,
  readOnly = false,
  viewMode,
  onChangeViewMode,
  coordLabel,
  primaryCell,
  formulaValue,
  frozenFirstRow,
  canDeleteRow,
  canDeleteCol,
  importing = false,
  exporting = false,
  exportingPdf = false,
  copied = false,
  onFormulaFocus,
  onFormulaChange,
  onFormulaCommit,
  onFormulaCancel,
  onApplyStyle,
  onToggleFreezeRow,
  onSortCol,
  onInsertRow,
  onInsertCol,
  onDeleteSelectedRows,
  onDeleteSelectedCols,
  onImportFile,
  onCopySheet,
  onForwardSheet,
  onExportPdf,
  onExportXlsx,
  onExportCsv,
}: SheetToolbarProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const formulaInputRef = useRef<HTMLInputElement | null>(null);
  const formulaHandledRef = useRef(false);
  const [openMenu, setOpenMenu] = useState<"format" | "textColor" | "bgColor" | "export" | null>(null);
  const popoverContainerRef = useRef<HTMLDivElement | null>(null);
  // The open menu renders in the shell popover layer (outside the scrolling toolbar); one menu at a time.
  const menuPopoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target as Node | null;
      if (popoverContainerRef.current?.contains(t) || menuPopoverRef.current?.contains(t)) return;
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

  const currentFormat = resolveCellDisplayFormat(primaryCell);
  const currentFormatMeta =
    NUMBER_FORMAT_OPTIONS.find((o) => o.value === currentFormat) ??
    (currentFormat === "currency_usd"
      ? { value: "currency_usd" as const, label: "$ 货币", shortLabel: "$ 货币", example: "$1,234.56", baseFormat: "currency_usd" as const }
      : NUMBER_FORMAT_OPTIONS[0]!);

  const iconBtnClass = (active = false) =>
    cn(
      "inline-flex h-7 w-7 items-center justify-center rounded-[7px] transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed",
      active
        ? "bg-[var(--bg-raised)] text-[var(--ink-primary)]"
        : "text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]",
    );

  const actionChipClass = (active = false) =>
    cn(
      "inline-flex h-7 items-center gap-1 rounded-[7px] px-2 text-[12px] transition-colors cursor-pointer whitespace-nowrap disabled:opacity-35 disabled:cursor-not-allowed",
      active
        ? "bg-[var(--bg-raised)] text-[var(--ink-primary)] font-medium"
        : "text-[var(--ink-secondary)] font-normal hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]",
    );

  const divider = (
    <span
      className="mx-1.5 h-3.5 w-[0.5px] shrink-0"
      style={{ background: "var(--edge-hairline)" }}
    />
  );

  return (
    <div className="shrink-0">
      {/* Tools — portaled into the 44px EditorShell bar when hosted by the shell (single row, no wrap) */}
      <EditorShellToolbar
        containerRef={popoverContainerRef}
        className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5"
        style={{
          background: "var(--bg-canvas)",
          borderBottom: "0.5px solid var(--edge-hairline)",
        }}
      >
        <div className="flex flex-wrap items-center gap-0.5">
          {/* Table <-> Kanban Multi-View Segmented Toggle */}
          <div
            role="tablist"
            aria-label="表格视图切换"
            className="mr-1.5 inline-flex items-center rounded-full p-0.5"
            style={{
              background: "var(--bg-subtle)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === "table"}
              onClick={() => onChangeViewMode("table")}
              className="inline-flex h-6 items-center gap-1 rounded-full px-2.5 text-[11.5px] transition-all cursor-pointer"
              style={{
                background: viewMode === "table" ? "var(--bg-elevated)" : "transparent",
                color: viewMode === "table" ? "var(--ink-primary)" : "var(--ink-secondary)",
                fontWeight: viewMode === "table" ? 600 : 450,
                boxShadow: viewMode === "table" ? "var(--shadow-xs)" : "none",
              }}
            >
              <Table2 size={12} />
              <span>表格视图</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === "kanban"}
              onClick={() => onChangeViewMode("kanban")}
              className="inline-flex h-6 items-center gap-1 rounded-full px-2.5 text-[11.5px] transition-all cursor-pointer"
              style={{
                background: viewMode === "kanban" ? "var(--bg-elevated)" : "transparent",
                color: viewMode === "kanban" ? "var(--ink-primary)" : "var(--ink-secondary)",
                fontWeight: viewMode === "kanban" ? 600 : 450,
                boxShadow: viewMode === "kanban" ? "var(--shadow-xs)" : "none",
              }}
            >
              <Kanban size={12} />
              <span>看板视图</span>
            </button>
          </div>


          {divider}

          {/* Bold & Italic */}
          <button
            type="button"
            title="加粗 (⌘B)"
            disabled={readOnly}
            onClick={() => onApplyStyle({ bold: !primaryCell.bold })}
            className={iconBtnClass(Boolean(primaryCell.bold))}
          >
            <Bold size={13.5} />
          </button>
          <button
            type="button"
            title="斜体 (⌘I)"
            disabled={readOnly}
            onClick={() => onApplyStyle({ italic: !primaryCell.italic })}
            className={iconBtnClass(Boolean(primaryCell.italic))}
          >
            <Italic size={13.5} />
          </button>

          {/* Text Color Popover */}
          <div className="relative">
            <button
              type="button"
              title="文字颜色"
              disabled={readOnly}
              onClick={() => setOpenMenu((m) => (m === "textColor" ? null : "textColor"))}
              className={cn(iconBtnClass(openMenu === "textColor"), "flex-col gap-0")}
            >
              <span className="text-[12.5px] font-semibold leading-none">A</span>
              <span
                className="mt-0.5 h-[2.5px] w-3.5 rounded-full"
                style={{ background: primaryCell.textColor ?? (isDark ? "#F3F4F6" : "#1F1F1F") }}
              />
            </button>
            {openMenu === "textColor" ? (
              <EditorShellPopover align="left" popoverRef={menuPopoverRef} className="tp-popover w-[196px] p-2.5" style={{ borderRadius: 12 }}>
                <div className="mb-2 flex items-center justify-between text-[11px] font-medium" style={{ color: "var(--ink-tertiary)" }}>
                  <span>文字颜色</span>
                  <button
                    type="button"
                    onClick={() => {
                      onApplyStyle({ textColor: undefined });
                      setOpenMenu(null);
                    }}
                    className="text-[11px] hover:underline cursor-pointer"
                    style={{ color: "var(--ink-primary)" }}
                  >
                    重置
                  </button>
                </div>
                <div className="grid grid-cols-5 gap-1.5">
                  {TEXT_COLOR_SWATCHES.map((sw) => {
                    const active = primaryCell.textColor === sw.value;
                    return (
                      <button
                        key={sw.label}
                        type="button"
                        title={sw.label}
                        onClick={() => {
                          onApplyStyle({ textColor: sw.value });
                          setOpenMenu(null);
                        }}
                        className="flex h-7 w-7 items-center justify-center rounded-full border transition-transform hover:scale-110 cursor-pointer"
                        style={{
                          background: sw.value ?? (isDark ? "#F3F4F6" : "#1F1F1F"),
                          borderColor: active ? "var(--ink-primary)" : "rgba(0,0,0,0.14)",
                          boxShadow: active ? "0 0 0 2px color-mix(in srgb, var(--ink-primary) 30%, transparent)" : undefined,
                        }}
                      >
                        {active ? <Check size={12} color={sw.value ? "#FFFFFF" : isDark ? "#111111" : "#FFFFFF"} strokeWidth={2.5} /> : null}
                      </button>
                    );
                  })}
                </div>
              </EditorShellPopover>
            ) : null}
          </div>

          {/* Fill Color Popover */}
          <div className="relative">
            <button
              type="button"
              title="填充颜色"
              disabled={readOnly}
              onClick={() => setOpenMenu((m) => (m === "bgColor" ? null : "bgColor"))}
              className={cn(iconBtnClass(openMenu === "bgColor"), "flex-col gap-0")}
            >
              <PaintBucket size={12.5} />
              <span
                className="mt-0.5 h-[2.5px] w-3.5 rounded-full"
                style={{
                  background: primaryCell.bgColor ?? (isDark ? "rgba(255,255,255,0.22)" : "#DADCE0"),
                }}
              />
            </button>
            {openMenu === "bgColor" ? (
              <EditorShellPopover align="left" popoverRef={menuPopoverRef} className="tp-popover w-[196px] p-2.5" style={{ borderRadius: 12 }}>
                <div className="mb-2 flex items-center justify-between text-[11px] font-medium" style={{ color: "var(--ink-tertiary)" }}>
                  <span>单元格填充色</span>
                  <button
                    type="button"
                    onClick={() => {
                      onApplyStyle({ bgColor: undefined });
                      setOpenMenu(null);
                    }}
                    className="text-[11px] hover:underline cursor-pointer"
                    style={{ color: "var(--ink-primary)" }}
                  >
                    无填充
                  </button>
                </div>
                <div className="grid grid-cols-5 gap-1.5">
                  {FILL_COLOR_SWATCHES.map((sw) => {
                    const active = primaryCell.bgColor === sw.value;
                    return (
                      <button
                        key={sw.label}
                        type="button"
                        title={sw.label}
                        onClick={() => {
                          onApplyStyle({ bgColor: sw.value });
                          setOpenMenu(null);
                        }}
                        className="flex h-7 w-7 items-center justify-center rounded-full border transition-transform hover:scale-110 cursor-pointer"
                        style={{
                          background: sw.value ?? "#FFFFFF",
                          borderColor: active ? "var(--ink-primary)" : "rgba(0,0,0,0.16)",
                          boxShadow: active ? "0 0 0 2px color-mix(in srgb, var(--ink-primary) 30%, transparent)" : undefined,
                        }}
                      >
                        {active ? (
                          <Check size={12} color="var(--ink-primary)" strokeWidth={2.5} />
                        ) : !sw.value ? (
                          <span className="h-[1px] w-4 rotate-45 bg-[#D93025]/70" />
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </EditorShellPopover>
            ) : null}
          </div>

          {divider}

          {/* Horizontal Align */}
          <button
            type="button"
            title="左对齐"
            disabled={readOnly}
            onClick={() => onApplyStyle({ align: "left" })}
            className={iconBtnClass((primaryCell.align ?? "left") === "left")}
          >
            <AlignLeft size={13.5} />
          </button>
          <button
            type="button"
            title="居中对齐"
            disabled={readOnly}
            onClick={() => onApplyStyle({ align: "center" })}
            className={iconBtnClass(primaryCell.align === "center")}
          >
            <AlignCenter size={13.5} />
          </button>
          <button
            type="button"
            title="右对齐"
            disabled={readOnly}
            onClick={() => onApplyStyle({ align: "right" })}
            className={iconBtnClass(primaryCell.align === "right")}
          >
            <AlignRight size={13.5} />
          </button>

          {divider}

          {/* Number Format Selector */}
          <div className="relative">
            <button
              type="button"
              title="数字格式"
              disabled={readOnly}
              onClick={() => setOpenMenu((m) => (m === "format" ? null : "format"))}
              className={actionChipClass(openMenu === "format")}
            >
              <span>{currentFormatMeta.shortLabel}</span>
              <ChevronDown size={11.5} className="opacity-70" />
            </button>
            {openMenu === "format" ? (
              <EditorShellPopover align="left" popoverRef={menuPopoverRef} className="tp-popover w-48 py-1" style={{ borderRadius: 10 }}>
                {NUMBER_FORMAT_OPTIONS.map((opt) => {
                  const active = currentFormat === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => {
                        onApplyStyle({ format: opt.baseFormat, displayFormat: opt.value });
                        setOpenMenu(null);
                      }}
                      className="tp-menu-item"
                      style={{
                        background: active ? (isDark ? "rgba(255,255,255,0.08)" : "var(--bg-raised)") : undefined,
                      }}
                    >
                      <span className="text-[12.5px] font-medium">{opt.label}</span>
                      <span className="font-mono-code text-[11px]" style={{ color: "var(--ink-tertiary)" }}>
                        {opt.example}
                      </span>
                    </button>
                  );
                })}
              </EditorShellPopover>
            ) : null}
          </div>

          {divider}

          {/* Freeze Header Row */}
          <button
            type="button"
            title="冻结/取消冻结首行"
            disabled={readOnly}
            onClick={() => onToggleFreezeRow(!frozenFirstRow)}
            className={actionChipClass(frozenFirstRow)}
          >
            <Snowflake size={12.5} />
            <span>冻结首行</span>
          </button>

          {/* Sort Column A->Z / Z->A */}
          <button
            type="button"
            title="按当前列升序排序 (A→Z)"
            disabled={readOnly}
            onClick={() => onSortCol("asc")}
            className={iconBtnClass()}
          >
            <ArrowUpAZ size={14} />
          </button>
          <button
            type="button"
            title="按当前列降序排序 (Z→A)"
            disabled={readOnly}
            onClick={() => onSortCol("desc")}
            className={iconBtnClass()}
          >
            <ArrowDownZA size={14} />
          </button>

          {divider}

          {/* Row / Col Insert & Delete */}
          <button type="button" disabled={readOnly} title="在当前选区下方插入一行" onClick={onInsertRow} className={actionChipClass()}>
            <Plus size={11.5} />
            <Rows3 size={12} />
            <span>插入行</span>
          </button>
          <button type="button" disabled={readOnly} title="在当前选区右侧插入一列" onClick={onInsertCol} className={actionChipClass()}>
            <Plus size={11.5} />
            <Columns3 size={12} />
            <span>插入列</span>
          </button>
          <button
            type="button"
            title="删除选中行"
            disabled={readOnly || !canDeleteRow}
            onClick={onDeleteSelectedRows}
            className={actionChipClass()}
          >
            <Trash2 size={11.5} />
            <span>删行</span>
          </button>
          <button
            type="button"
            title="删除选中列"
            disabled={readOnly || !canDeleteCol}
            onClick={onDeleteSelectedCols}
            className={actionChipClass()}
          >
            <Trash2 size={11.5} />
            <span>删列</span>
          </button>
        </div>

        {/* Right Export / More Dropdown (no duplicate Copy or solid-black pill) */}
        <div className="relative flex shrink-0 items-center gap-1">
          <input
            ref={fileInputRef}
            type="file"
            accept=".xlsx,.xls,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) onImportFile(file);
              e.target.value = "";
            }}
          />
          <button
            type="button"
            title="导出、导入与转发"
            onClick={() => setOpenMenu((m) => (m === "export" ? null : "export"))}
            className={cn(
              "inline-flex h-7 items-center gap-1.5 rounded-[7px] px-2.5 text-[12px] font-medium transition-colors cursor-pointer whitespace-nowrap",
              openMenu === "export"
                ? "bg-[var(--bg-raised)] text-[var(--ink-primary)]"
                : "text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]",
            )}
            style={{
              border: "0.5px solid var(--edge-hairline)",
              background: openMenu === "export" ? "var(--bg-raised)" : "var(--bg-elevated)",
            }}
          >
            {exportingPdf || exporting || importing ? (
              <Loader2 size={12.5} className="animate-spin" />
            ) : (
              <Download size={12.5} strokeWidth={1.7} />
            )}
            <span>
              {exportingPdf || exporting ? "导出中…" : importing ? "导入中…" : "导出 / 更多"}
            </span>
            <ChevronDown size={11.5} className="opacity-70" />
          </button>

          {openMenu === "export" ? (
            <EditorShellPopover
              align="right"
              popoverRef={menuPopoverRef}
              role="menu"
              className="tp-popover w-48 rounded-[11px] p-1"
              style={{
                background: "var(--bg-elevated)",
                border: isDark ? "0.5px solid rgba(255,255,255,0.10)" : "0.5px solid var(--edge-hairline)",
                boxShadow: "var(--shadow-popover)",
              }}
            >
              {onExportPdf ? (
                <button
                  type="button"
                  role="menuitem"
                  disabled={exportingPdf}
                  onClick={() => {
                    setOpenMenu(null);
                    onExportPdf();
                  }}
                  className="flex w-full items-center gap-2 rounded-[8px] border-0 bg-transparent px-2.5 py-1.5 text-left text-[12px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-45"
                >
                  <FileDown size={13} className="opacity-75" />
                  <span>导出 PDF (.pdf)</span>
                </button>
              ) : null}
              <button
                type="button"
                role="menuitem"
                disabled={exporting}
                onClick={() => {
                  setOpenMenu(null);
                  onExportXlsx();
                }}
                className="flex w-full items-center gap-2 rounded-[8px] border-0 bg-transparent px-2.5 py-1.5 text-left text-[12px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-45"
              >
                <Download size={13} className="opacity-75" />
                <span>导出 Excel (.xlsx)</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpenMenu(null);
                  onExportCsv();
                }}
                className="flex w-full items-center gap-2 rounded-[8px] border-0 bg-transparent px-2.5 py-1.5 text-left text-[12px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <Download size={13} className="opacity-75" />
                <span>导出 CSV (.csv)</span>
              </button>
              <div className="my-1" style={{ borderTop: "0.5px solid var(--edge-hairline)" }} />
              <button
                type="button"
                role="menuitem"
                disabled={readOnly || importing}
                onClick={() => {
                  setOpenMenu(null);
                  fileInputRef.current?.click();
                }}
                className="flex w-full items-center gap-2 rounded-[8px] border-0 bg-transparent px-2.5 py-1.5 text-left text-[12px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-45"
              >
                <Upload size={13} className="opacity-75" />
                <span>导入 .xlsx / .csv</span>
              </button>
              {onForwardSheet ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpenMenu(null);
                    onForwardSheet();
                  }}
                  className="flex w-full items-center gap-2 rounded-[8px] border-0 bg-transparent px-2.5 py-1.5 text-left text-[12px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <Forward size={13} className="opacity-75" />
                  <span>转发到聊天</span>
                </button>
              ) : null}
            </EditorShellPopover>
          ) : null}
        </div>
      </EditorShellToolbar>

      {/* fx formula bar: the cell input of the grid (editing surface, not a toolbar) */}
      {viewMode === "table" ? (
      <div
        className="flex h-8 items-center"
        style={{
          background: "var(--bg-canvas)",
          borderBottom: "0.5px solid var(--edge-hairline)",
        }}
      >
        {/* Active Coordinate Name Box */}
        <div
          className="font-mono-code flex h-full w-[82px] shrink-0 items-center justify-center px-2 select-none"
          style={{
            borderRight: "0.5px solid var(--edge-hairline)",
            fontSize: 12,
            fontWeight: 500,
            color: "var(--ink-primary)",
          }}
        >
          {coordLabel}
        </div>

        {/* fx Emblem */}
        <div
          className="flex h-full w-9 shrink-0 items-center justify-center select-none"
          style={{
            borderRight: "0.5px solid var(--edge-hairline)",
            color: "var(--ink-tertiary)",
            fontFamily: "Georgia, serif",
            fontStyle: "italic",
            fontWeight: 500,
            fontSize: 13.5,
          }}
        >
          fx
        </div>

        {/* Full-Width Synced Formula Input */}
        <input
          ref={formulaInputRef}
          type="text"
          readOnly={readOnly}
          value={formulaValue}
          onFocus={() => {
            if (readOnly) return;
            formulaHandledRef.current = false;
            onFormulaFocus();
          }}
          onChange={(e) => {
            if (readOnly) return;
            onFormulaChange(e.target.value);
          }}
          onBlur={() => {
            if (readOnly) return;
            if (formulaHandledRef.current) {
              formulaHandledRef.current = false;
              return;
            }
            onFormulaCommit(false);
          }}
          onKeyDown={(e) => {
            if (readOnly) return;
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              formulaHandledRef.current = true;
              onFormulaCommit(true);
              formulaInputRef.current?.blur();
            } else if (e.key === "Escape") {
              e.preventDefault();
              formulaHandledRef.current = true;
              onFormulaCancel();
              formulaInputRef.current?.blur();
            }
          }}
          placeholder="输入数值、文本或公式，例如 =SUM(B2:B8)、=AVERAGE(C2:C8)、=B2*C2"
          className="font-mono-code h-full flex-1 border-0 bg-transparent px-3 outline-none"
          style={{
            fontSize: 12.5,
            color: "var(--ink-primary)",
          }}
        />
      </div>
      ) : null}
    </div>
  );
}
