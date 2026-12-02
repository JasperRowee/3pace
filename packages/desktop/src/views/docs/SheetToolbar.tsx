import type { CellFormat, SheetCell } from "@3pace/shared";
import { Button, IconButton, SelectMenu, Switch } from "@3pace/ui";
import { AlignCenter, AlignLeft, AlignRight, Bold, Columns3, Download, FilePlus2, Rows3, Upload } from "lucide-react";
import { useRef } from "react";

export interface SheetToolbarProps {
  coordLabel: string;
  primaryCell: SheetCell;
  frozenFirstRow: boolean;
  onRawChange: (raw: string) => void;
  onApplyStyle: (patch: Partial<SheetCell>, wholeSheet?: boolean) => void;
  onToggleFreezeRow: (freeze: boolean) => void;
  onAddRow: () => void;
  onAddCol: () => void;
  onAddSheet: () => void;
  onImportCsvFile: (file: File) => void;
  onExportCsv: () => void;
}

export function SheetToolbar({
  coordLabel,
  primaryCell,
  frozenFirstRow,
  onRawChange,
  onApplyStyle,
  onToggleFreezeRow,
  onAddRow,
  onAddCol,
  onAddSheet,
  onImportCsvFile,
  onExportCsv,
}: SheetToolbarProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  return (
    <>
      <div
        className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5"
        style={{ background: "var(--bg-panel)", borderBottom: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex flex-wrap items-center gap-1">
          <IconButton
            label="左对齐"
            size="sm"
            active={primaryCell.align === "left"}
            onClick={() => onApplyStyle({ align: "left" })}
          >
            <AlignLeft size={14} />
          </IconButton>
          <IconButton
            label="居中对齐选区"
            size="sm"
            active={primaryCell.align === "center"}
            onClick={() => onApplyStyle({ align: "center" })}
          >
            <AlignCenter size={14} />
          </IconButton>
          <IconButton
            label="右对齐"
            size="sm"
            active={primaryCell.align === "right"}
            onClick={() => onApplyStyle({ align: "right" })}
          >
            <AlignRight size={14} />
          </IconButton>

          <Button size="xs" variant="ghost" onClick={() => onApplyStyle({ align: "center" }, true)}>
            全表居中
          </Button>

          <div style={{ width: 1, height: 16, background: "var(--edge-hairline)", margin: "0 4px" }} />

          <IconButton
            label="加粗"
            size="sm"
            active={Boolean(primaryCell.bold)}
            onClick={() => onApplyStyle({ bold: !primaryCell.bold })}
          >
            <Bold size={13.5} />
          </IconButton>

          <SelectMenu<CellFormat>
            value={primaryCell.format ?? "plain"}
            onChange={(fmt) => onApplyStyle({ format: fmt })}
            options={[
              { value: "plain", label: "格式: 常规" },
              { value: "number", label: "格式: 数字 1,234" },
              { value: "currency_usd", label: "格式: $货币" },
              { value: "percent", label: "格式: %百分比" },
            ]}
          />

          <div className="ml-1">
            <Switch checked={frozenFirstRow} label="冻结首行" onChange={onToggleFreezeRow} />
          </div>

          <div style={{ width: 1, height: 16, background: "var(--edge-hairline)", margin: "0 4px" }} />

          <Button size="xs" variant="ghost" onClick={onAddRow}>
            <Rows3 size={12} />
            添加行
          </Button>
          <Button size="xs" variant="ghost" onClick={onAddCol}>
            <Columns3 size={12} />
            添加列
          </Button>
          <Button size="xs" variant="ghost" onClick={onAddSheet}>
            <FilePlus2 size={12} />
            新增 Sheet 页
          </Button>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,text/csv"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) {
                onImportCsvFile(file);
              }
              e.target.value = "";
            }}
          />
          <Button size="xs" variant="secondary" onClick={() => fileInputRef.current?.click()}>
            <Upload size={12} />
            导入 CSV
          </Button>
          <Button size="xs" variant="secondary" onClick={onExportCsv}>
            <Download size={12} />
            导出 CSV
          </Button>
        </div>
      </div>

      {/* Formula Bar (fx) */}
      <div
        className="flex items-center gap-2 px-3 py-1.5"
        style={{ background: "var(--bg-canvas)", borderBottom: "0.5px solid var(--edge-hairline)" }}
      >
        <span
          className="font-mono-code rounded px-2 py-0.5 text-center"
          style={{
            minWidth: 64,
            background: "var(--bg-subtle)",
            border: "0.5px solid var(--edge-hairline)",
            fontSize: 11.5,
            fontWeight: 600,
          }}
        >
          {coordLabel}
        </span>
        <span className="font-mono-code" style={{ fontSize: 12, fontStyle: "italic", color: "var(--ink-tertiary)" }}>
          fx
        </span>
        <input
          type="text"
          value={primaryCell.raw}
          onChange={(e) => onRawChange(e.target.value)}
          placeholder="输入数值或公式，例如 =SUM(D2:D5) 或 =D2-F2"
          className="font-mono-code flex-1 border-0 bg-transparent outline-none"
          style={{ fontSize: 12.5, color: "var(--ink-primary)" }}
        />
      </div>
    </>
  );
}
