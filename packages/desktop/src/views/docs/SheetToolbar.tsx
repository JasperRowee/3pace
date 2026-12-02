import type { CellFormat, SheetCell } from "@3pace/shared";
import { cn } from "@3pace/ui";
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
  Download,
  Italic,
  PaintBucket,
  Plus,
  Redo2,
  Rows3,
  Snowflake,
  Trash2,
  Undo2,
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
  { label: "蓝", value: "#1A73E8" },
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
  { label: "淡蓝", value: "#E8F0FE" },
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

export interface SheetToolbarProps {
  isDark?: boolean;
  coordLabel: string;
  primaryCell: RichSheetCell;
  formulaValue: string;
  frozenFirstRow: boolean;
  canUndo: boolean;
  canRedo: boolean;
  canDeleteRow: boolean;
  canDeleteCol: boolean;
  onUndo: () => void;
  onRedo: () => void;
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
  onImportCsvFile: (file: File) => void;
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
  coordLabel,
  primaryCell,
  formulaValue,
  frozenFirstRow,
  canUndo,
  canRedo,
  canDeleteRow,
  canDeleteCol,
  onUndo,
  onRedo,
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
  onImportCsvFile,
  onExportCsv,
}: SheetToolbarProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const formulaInputRef = useRef<HTMLInputElement | null>(null);
  const formulaHandledRef = useRef(false);
  const [openMenu, setOpenMenu] = useState<"format" | "textColor" | "bgColor" | null>(null);
  const popoverContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (e: PointerEvent) => {
      if (popoverContainerRef.current?.contains(e.target as Node | null)) return;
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
      "inline-flex h-7 w-7 items-center justify-center rounded-full transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed",
      active
        ? isDark
          ? "bg-[#1A73E8]/30 text-[#93C5FD]"
          : "bg-[#D3E3FD] text-[#041E49]"
        : isDark
          ? "text-[#D1D5DB] hover:bg-white/10 hover:text-white"
          : "text-[#444746] hover:bg-[#D3E3FD]/60 hover:text-[#1F1F1F]",
    );

  const actionChipClass = (active = false) =>
    cn(
      "inline-flex h-7 items-center gap-1 rounded-full px-2 text-[11.5px] font-medium transition-colors cursor-pointer whitespace-nowrap disabled:opacity-35 disabled:cursor-not-allowed",
      active
        ? isDark
          ? "bg-[#1A73E8]/30 text-[#93C5FD]"
          : "bg-[#D3E3FD] text-[#041E49]"
        : isDark
          ? "text-[#D1D5DB] hover:bg-white/10 hover:text-white"
          : "text-[#444746] hover:bg-[#D3E3FD]/60 hover:text-[#1F1F1F]",
    );

  const divider = (
    <span
      className="mx-1 h-4 w-[1px] shrink-0"
      style={{ background: isDark ? "rgba(255,255,255,0.12)" : "#D3D9E3" }}
    />
  );

  return (
    <div ref={popoverContainerRef} className="shrink-0">
      {/* Google Sheets Compact Pill Toolbar */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5"
        style={{
          background: isDark ? "var(--bg-panel)" : "#FFFFFF",
          borderBottom: isDark ? "1px solid var(--edge-hairline)" : "1px solid #E5E7EB",
        }}
      >
        <div
          className="flex flex-wrap items-center gap-0.5 rounded-full px-2 py-1"
          style={{
            background: isDark ? "var(--bg-subtle)" : "rgba(237, 242, 250, 0.72)",
            border: isDark ? "0.5px solid var(--edge-hairline)" : "0.5px solid rgba(211, 227, 253, 0.9)",
          }}
        >
          {/* Undo / Redo */}
          <button
            type="button"
            title="撤销 (⌘Z)"
            disabled={!canUndo}
            onClick={onUndo}
            className={iconBtnClass()}
          >
            <Undo2 size={14} />
          </button>
          <button
            type="button"
            title="重做 (⇧⌘Z)"
            disabled={!canRedo}
            onClick={onRedo}
            className={iconBtnClass()}
          >
            <Redo2 size={14} />
          </button>

          {divider}

          {/* Bold & Italic */}
          <button
            type="button"
            title="加粗 (⌘B)"
            onClick={() => onApplyStyle({ bold: !primaryCell.bold })}
            className={iconBtnClass(Boolean(primaryCell.bold))}
          >
            <Bold size={13.5} />
          </button>
          <button
            type="button"
            title="斜体 (⌘I)"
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
              <div className="tp-popover absolute left-0 top-full z-50 mt-1.5 w-[196px] p-2.5" style={{ borderRadius: 12 }}>
                <div className="mb-2 flex items-center justify-between text-[11px] font-medium" style={{ color: "var(--ink-tertiary)" }}>
                  <span>文字颜色</span>
                  <button
                    type="button"
                    onClick={() => {
                      onApplyStyle({ textColor: undefined });
                      setOpenMenu(null);
                    }}
                    className="text-[11px] hover:underline cursor-pointer"
                    style={{ color: "#1A73E8" }}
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
                          borderColor: active ? "#1A73E8" : "rgba(0,0,0,0.14)",
                          boxShadow: active ? "0 0 0 2px rgba(26,115,232,0.3)" : undefined,
                        }}
                      >
                        {active ? <Check size={12} color={sw.value ? "#FFFFFF" : isDark ? "#111111" : "#FFFFFF"} strokeWidth={2.5} /> : null}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </div>

          {/* Fill Color Popover */}
          <div className="relative">
            <button
              type="button"
              title="填充颜色"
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
              <div className="tp-popover absolute left-0 top-full z-50 mt-1.5 w-[196px] p-2.5" style={{ borderRadius: 12 }}>
                <div className="mb-2 flex items-center justify-between text-[11px] font-medium" style={{ color: "var(--ink-tertiary)" }}>
                  <span>单元格填充色</span>
                  <button
                    type="button"
                    onClick={() => {
                      onApplyStyle({ bgColor: undefined });
                      setOpenMenu(null);
                    }}
                    className="text-[11px] hover:underline cursor-pointer"
                    style={{ color: "#1A73E8" }}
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
                          borderColor: active ? "#1A73E8" : "rgba(0,0,0,0.16)",
                          boxShadow: active ? "0 0 0 2px rgba(26,115,232,0.3)" : undefined,
                        }}
                      >
                        {active ? (
                          <Check size={12} color="#1A73E8" strokeWidth={2.5} />
                        ) : !sw.value ? (
                          <span className="h-[1px] w-4 rotate-45 bg-[#D93025]/70" />
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </div>

          {divider}

          {/* Horizontal Align */}
          <button
            type="button"
            title="左对齐"
            onClick={() => onApplyStyle({ align: "left" })}
            className={iconBtnClass((primaryCell.align ?? "left") === "left")}
          >
            <AlignLeft size={13.5} />
          </button>
          <button
            type="button"
            title="居中对齐"
            onClick={() => onApplyStyle({ align: "center" })}
            className={iconBtnClass(primaryCell.align === "center")}
          >
            <AlignCenter size={13.5} />
          </button>
          <button
            type="button"
            title="右对齐"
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
              onClick={() => setOpenMenu((m) => (m === "format" ? null : "format"))}
              className={actionChipClass(openMenu === "format")}
            >
              <span>{currentFormatMeta.shortLabel}</span>
              <ChevronDown size={11.5} className="opacity-70" />
            </button>
            {openMenu === "format" ? (
              <div className="tp-popover absolute left-0 top-full z-50 mt-1.5 w-48 py-1" style={{ borderRadius: 10 }}>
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
                        background: active ? (isDark ? "rgba(255,255,255,0.08)" : "#EDF2FA") : undefined,
                      }}
                    >
                      <span className="text-[12.5px] font-medium">{opt.label}</span>
                      <span className="font-mono-code text-[11px]" style={{ color: "var(--ink-tertiary)" }}>
                        {opt.example}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>

          {divider}

          {/* Freeze Header Row */}
          <button
            type="button"
            title="冻结/取消冻结首行"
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
            onClick={() => onSortCol("asc")}
            className={iconBtnClass()}
          >
            <ArrowUpAZ size={14} />
          </button>
          <button
            type="button"
            title="按当前列降序排序 (Z→A)"
            onClick={() => onSortCol("desc")}
            className={iconBtnClass()}
          >
            <ArrowDownZA size={14} />
          </button>

          {divider}

          {/* Row / Col Insert & Delete */}
          <button type="button" title="在当前选区下方插入一行" onClick={onInsertRow} className={actionChipClass()}>
            <Plus size={11.5} />
            <Rows3 size={12} />
            <span>插入行</span>
          </button>
          <button type="button" title="在当前选区右侧插入一列" onClick={onInsertCol} className={actionChipClass()}>
            <Plus size={11.5} />
            <Columns3 size={12} />
            <span>插入列</span>
          </button>
          <button
            type="button"
            title="删除选中行"
            disabled={!canDeleteRow}
            onClick={onDeleteSelectedRows}
            className={actionChipClass()}
          >
            <Trash2 size={11.5} />
            <span>删行</span>
          </button>
          <button
            type="button"
            title="删除选中列"
            disabled={!canDeleteCol}
            onClick={onDeleteSelectedCols}
            className={actionChipClass()}
          >
            <Trash2 size={11.5} />
            <span>删列</span>
          </button>
        </div>

        {/* Right CSV Actions */}
        <div className="flex shrink-0 items-center gap-1.5">
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,text/csv"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) onImportCsvFile(file);
              e.target.value = "";
            }}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className={cn(
              "inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[11.5px] font-medium transition-colors cursor-pointer",
              isDark
                ? "border border-white/10 bg-white/5 text-[#E5E7EB] hover:bg-white/10"
                : "border border-[#DADCE0] bg-white text-[#3C4043] hover:bg-[#F8F9FA]",
            )}
          >
            <Upload size={11.5} />
            <span>导入 CSV</span>
          </button>
          <button
            type="button"
            onClick={onExportCsv}
            className={cn(
              "inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[11.5px] font-medium transition-colors cursor-pointer",
              isDark
                ? "border border-white/10 bg-white/5 text-[#E5E7EB] hover:bg-white/10"
                : "border border-[#DADCE0] bg-white text-[#3C4043] hover:bg-[#F8F9FA]",
            )}
          >
            <Download size={11.5} />
            <span>导出 CSV</span>
          </button>
        </div>
      </div>

      {/* Crisp Google Sheets fx Formula Bar */}
      <div
        className="flex h-8 items-center"
        style={{
          background: isDark ? "#18191C" : "#FFFFFF",
          borderBottom: isDark ? "1px solid var(--edge-hairline)" : "1px solid #DADCE0",
        }}
      >
        {/* Active Coordinate Name Box */}
        <div
          className="font-mono-code flex h-full w-[86px] shrink-0 items-center justify-center px-2 select-none"
          style={{
            borderRight: isDark ? "1px solid var(--edge-hairline)" : "1px solid #DADCE0",
            fontSize: 12,
            fontWeight: 600,
            color: isDark ? "#E5E7EB" : "#1F1F1F",
            background: isDark ? "rgba(255,255,255,0.02)" : "#FFFFFF",
          }}
        >
          {coordLabel}
        </div>

        {/* fx Emblem */}
        <div
          className="flex h-full w-9 shrink-0 items-center justify-center select-none"
          style={{
            borderRight: isDark ? "1px solid var(--edge-hairline)" : "1px solid #E8EAED",
            color: isDark ? "#9CA3AF" : "#5F6368",
            fontFamily: "Georgia, serif",
            fontStyle: "italic",
            fontWeight: 600,
            fontSize: 13.5,
          }}
        >
          fx
        </div>

        {/* Full-Width Synced Formula Input */}
        <input
          ref={formulaInputRef}
          type="text"
          value={formulaValue}
          onFocus={() => {
            formulaHandledRef.current = false;
            onFormulaFocus();
          }}
          onChange={(e) => onFormulaChange(e.target.value)}
          onBlur={() => {
            if (formulaHandledRef.current) {
              formulaHandledRef.current = false;
              return;
            }
            onFormulaCommit(false);
          }}
          onKeyDown={(e) => {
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
            color: isDark ? "#F3F4F6" : "#1F1F1F",
          }}
        />
      </div>
    </div>
  );
}
