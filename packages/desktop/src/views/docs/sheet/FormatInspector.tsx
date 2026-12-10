/**
 * On-demand right inspector: everything that used to wrap across 20+ toolbar buttons. Text style, alignment, token
 * colours (Swiss monochrome + three status tones), number formats, structure (rows / cols / merge / freeze), filter,
 * conditional formats, charts and "send selection to AI". Every action becomes one sheet op (one undo entry).
 */
import {
  SHEET_CF_TEXT_MAX,
  SHEET_FILLS,
  SHEET_INKS,
  type SheetCell,
  type SheetChart,
  type SheetConditionalRule,
  type SheetDisplayFormat,
  type SheetFill,
  type SheetInk,
  type SheetStyle,
  type SheetTab,
} from "@3pace/shared";
import { cn } from "@3pace/ui";
import { AlignCenter, AlignLeft, AlignRight, Bold, Italic, Sparkles, Trash2, WrapText, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { FILL_CSS, INK_VAR } from "./palette.ts";

export const DISPLAY_FORMATS: Array<{ value: SheetDisplayFormat; label: string; example: string }> = [
  { value: "plain", label: "常规", example: "1234.5" },
  { value: "number", label: "千分位", example: "1,235" },
  { value: "decimal", label: "两位小数", example: "1,234.50" },
  { value: "percent", label: "百分比", example: "12.5%" },
  { value: "currency_cny", label: "人民币", example: "¥1,234.50" },
  { value: "currency_usd", label: "美元", example: "$1,234.50" },
  { value: "date", label: "日期", example: "2026-12-10" },
  { value: "datetime", label: "日期时间", example: "2026-12-10 09:30" },
];

const INK_LABEL: Record<SheetInk, string> = {
  "ink-primary": "主墨",
  "ink-secondary": "次墨",
  "ink-tertiary": "弱墨",
  "status-ok": "正向",
  "status-warn": "提醒",
  "status-danger": "风险",
};
const FILL_LABEL: Record<SheetFill, string> = {
  none: "无填充",
  subtle: "浅灰",
  card: "卡片灰",
  raised: "中灰",
  "ok-soft": "正向底",
  "warn-soft": "提醒底",
  "danger-soft": "风险底",
};

export interface FormatInspectorProps {
  cell: SheetCell;
  tab: SheetTab;
  selectionA1: string;
  readOnly: boolean;
  onClose: () => void;
  onStyle: (style: SheetStyle) => void;
  onInsertRows: () => void;
  onInsertCols: () => void;
  onDeleteRows: () => void;
  onDeleteCols: () => void;
  onMerge: () => void;
  onUnmerge: () => void;
  onFreeze: (rows: number, cols: number) => void;
  onToggleFilter: () => void;
  onFilterColumn: (text: string) => void;
  onAddConditional: (rule: SheetConditionalRule, style: { ink?: SheetInk; fill?: SheetFill; bold?: boolean }) => void;
  onRemoveConditional: (id: string) => void;
  onAddChart: (kind: SheetChart["kind"]) => void;
  onSendToAi?: () => void;
  activeFilterText: string;
}

const section = (title: string, body: ReactNode) => (
  <section className="flex flex-col gap-2 px-4 py-3" style={{ borderTop: "0.5px solid var(--edge-hairline)" }}>
    <h3 className="m-0 text-[11px] font-medium uppercase tracking-[0.08em]" style={{ color: "var(--ink-tertiary)" }}>
      {title}
    </h3>
    {body}
  </section>
);

const chip = (active = false) =>
  cn(
    "tp-focus-ring inline-flex h-7 items-center justify-center gap-1 rounded-[7px] px-2 text-[12px] transition-colors disabled:opacity-35",
    active ? "bg-[var(--bg-raised)] font-medium text-[var(--ink-primary)]" : "text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]",
  );

export type ConditionalPanelKind = "gt" | "lt" | "eq" | "text" | "dup" | "top" | "bar" | "scale";

/**
 * The rule the format panel saves for a kind + typed value. Pure and exported so tests can prove that everything the
 * panel can produce passes the ops write check AND the stored-workbook check (`sheetWorkbookProblem`). A text operand
 * longer than `SHEET_CF_TEXT_MAX` (the cap PATCH and `add_conditional_format` enforce too) produces no rule.
 */
export function buildConditionalRule(kind: ConditionalPanelKind, value: string): SheetConditionalRule | null {
  const text = value.trim();
  const usable = text.length > 0 && text.length <= SHEET_CF_TEXT_MAX;
  switch (kind) {
    case "gt":
    case "lt":
    case "eq":
      return usable ? { kind: "cell", op: kind, a: text } : null;
    case "text":
      return usable ? { kind: "text_contains", text } : null;
    case "dup":
      return { kind: "duplicate" };
    case "top":
      return { kind: "top_n", n: Math.max(1, Math.min(1000, Number(value) || 10)) };
    case "bar":
      return { kind: "data_bar" };
    case "scale":
      return { kind: "scale" };
  }
}

export function FormatInspector(p: FormatInspectorProps) {
  const ro = p.readOnly;
  const [cfKind, setCfKind] = useState<ConditionalPanelKind>("gt");
  const [cfValue, setCfValue] = useState("");
  const [cfFill, setCfFill] = useState<SheetFill>("warn-soft");
  const [freezeRows, setFreezeRows] = useState(String(p.tab.frozenRows ?? 0));
  const [freezeCols, setFreezeCols] = useState(String(p.tab.frozenCols ?? 0));
  const [filterText, setFilterText] = useState(p.activeFilterText);
  const fmt = p.cell.displayFormat ?? (p.cell.format && p.cell.format !== "plain" ? p.cell.format : "plain");

  const buildRule = (): SheetConditionalRule | null => buildConditionalRule(cfKind, cfValue);

  return (
    <aside
      aria-label="格式面板"
      data-sheet-inspector=""
      className="flex w-[288px] shrink-0 flex-col overflow-y-auto"
      style={{ background: "var(--bg-panel)", borderLeft: "0.5px solid var(--edge-hairline)" }}
    >
      <header className="flex h-11 shrink-0 items-center justify-between px-4">
        <span className="text-[13px] font-semibold" style={{ color: "var(--ink-primary)" }}>
          格式 <span className="tp-tabular ml-1 font-normal" style={{ color: "var(--ink-tertiary)", fontFamily: "var(--font-mono)" }}>{p.selectionA1}</span>
        </span>
        <button type="button" aria-label="关闭格式面板" title="关闭 (Esc)" onClick={p.onClose} className={chip()}>
          <X size={13} />
        </button>
      </header>

      {section(
        "文本",
        <div className="flex flex-wrap gap-1">
          <button type="button" disabled={ro} aria-pressed={!!p.cell.bold} title="加粗 (⌘B)" onClick={() => p.onStyle({ bold: !p.cell.bold })} className={chip(!!p.cell.bold)}>
            <Bold size={13} />
          </button>
          <button type="button" disabled={ro} aria-pressed={!!p.cell.italic} title="斜体 (⌘I)" onClick={() => p.onStyle({ italic: !p.cell.italic })} className={chip(!!p.cell.italic)}>
            <Italic size={13} />
          </button>
          <button type="button" disabled={ro} aria-pressed={!!p.cell.wrap} title="自动换行" onClick={() => p.onStyle({ wrap: !p.cell.wrap })} className={chip(!!p.cell.wrap)}>
            <WrapText size={13} />
          </button>
          <span className="mx-1 w-[0.5px] self-stretch" style={{ background: "var(--edge-hairline)" }} />
          {(["left", "center", "right"] as const).map((a) => (
            <button key={a} type="button" disabled={ro} aria-pressed={p.cell.align === a} title={a === "left" ? "左对齐" : a === "center" ? "居中" : "右对齐"} onClick={() => p.onStyle({ align: a })} className={chip(p.cell.align === a)}>
              {a === "left" ? <AlignLeft size={13} /> : a === "center" ? <AlignCenter size={13} /> : <AlignRight size={13} />}
            </button>
          ))}
        </div>,
      )}

      {section(
        "文字颜色",
        <div className="grid grid-cols-3 gap-1">
          {SHEET_INKS.map((ink) => (
            <button key={ink} type="button" disabled={ro} aria-pressed={(p.cell.textColor ?? "ink-primary") === ink} onClick={() => p.onStyle({ textColor: ink === "ink-primary" ? null : ink })} className={chip((p.cell.textColor ?? "ink-primary") === ink)}>
              <span className="h-2.5 w-2.5 rounded-full" style={{ background: `var(${INK_VAR[ink]})` }} />
              {INK_LABEL[ink]}
            </button>
          ))}
        </div>,
      )}

      {section(
        "填充",
        <div className="grid grid-cols-3 gap-1">
          {SHEET_FILLS.map((fill) => (
            <button key={fill} type="button" disabled={ro} aria-pressed={(p.cell.bgColor ?? "none") === fill} onClick={() => p.onStyle({ bgColor: fill === "none" ? null : fill })} className={chip((p.cell.bgColor ?? "none") === fill)}>
              <span className="h-2.5 w-2.5 rounded-[3px]" style={{ background: fill === "none" ? "transparent" : FILL_CSS[fill], border: "0.5px solid var(--edge-strong)" }} />
              {FILL_LABEL[fill]}
            </button>
          ))}
        </div>,
      )}

      {section(
        "数字格式",
        <div className="grid grid-cols-2 gap-1">
          {DISPLAY_FORMATS.map((f) => (
            <button key={f.value} type="button" disabled={ro} aria-pressed={fmt === f.value} title={f.example} onClick={() => p.onStyle({ displayFormat: f.value })} className={cn(chip(fmt === f.value), "justify-between")}>
              <span>{f.label}</span>
              <span className="tp-tabular text-[10.5px]" style={{ color: "var(--ink-muted)" }}>{f.example}</span>
            </button>
          ))}
        </div>,
      )}

      {section(
        "行列与结构",
        <div className="flex flex-col gap-1.5">
          <div className="grid grid-cols-2 gap-1">
            <button type="button" disabled={ro} onClick={p.onInsertRows} className={chip()}>下方插入行</button>
            <button type="button" disabled={ro} onClick={p.onInsertCols} className={chip()}>右侧插入列</button>
            <button type="button" disabled={ro} onClick={p.onDeleteRows} className={chip()}>删除所选行</button>
            <button type="button" disabled={ro} onClick={p.onDeleteCols} className={chip()}>删除所选列</button>
            <button type="button" disabled={ro} onClick={p.onMerge} className={chip()}>合并单元格</button>
            <button type="button" disabled={ro} onClick={p.onUnmerge} className={chip()}>取消合并</button>
          </div>
          <div className="flex items-center gap-1.5 text-[12px]" style={{ color: "var(--ink-secondary)" }}>
            冻结
            <input aria-label="冻结行数" inputMode="numeric" value={freezeRows} disabled={ro} onChange={(e) => setFreezeRows(e.target.value.replace(/\D/g, "").slice(0, 3))} className="tp-tabular h-7 w-11 rounded-[7px] px-2 text-center outline-none" style={{ background: "var(--bg-subtle)", color: "var(--ink-primary)" }} />
            行
            <input aria-label="冻结列数" inputMode="numeric" value={freezeCols} disabled={ro} onChange={(e) => setFreezeCols(e.target.value.replace(/\D/g, "").slice(0, 2))} className="tp-tabular h-7 w-11 rounded-[7px] px-2 text-center outline-none" style={{ background: "var(--bg-subtle)", color: "var(--ink-primary)" }} />
            列
            <button type="button" disabled={ro} onClick={() => p.onFreeze(Number(freezeRows) || 0, Number(freezeCols) || 0)} className={chip()}>应用</button>
          </div>
        </div>,
      )}

      {section(
        "筛选",
        <div className="flex flex-col gap-1.5">
          <button type="button" disabled={ro} aria-pressed={!!p.tab.filter} onClick={p.onToggleFilter} className={chip(!!p.tab.filter)}>
            {p.tab.filter ? `关闭筛选（${p.tab.filter.range}）` : "以所选区域开启筛选"}
          </button>
          {p.tab.filter ? (
            <div className="flex gap-1">
              <input aria-label="当前列包含" placeholder="当前列包含…" value={filterText} disabled={ro} onChange={(e) => setFilterText(e.target.value)} onKeyDown={(e) => !e.nativeEvent.isComposing && e.key === "Enter" && p.onFilterColumn(filterText)} className="h-7 min-w-0 flex-1 rounded-[7px] px-2 text-[12px] outline-none" style={{ background: "var(--bg-subtle)", color: "var(--ink-primary)" }} />
              <button type="button" disabled={ro} onClick={() => p.onFilterColumn(filterText)} className={chip()}>筛选</button>
            </div>
          ) : null}
        </div>,
      )}

      {section(
        "条件格式",
        <div className="flex flex-col gap-1.5">
          <div className="grid grid-cols-4 gap-1">
            {([
              ["gt", "大于"],
              ["lt", "小于"],
              ["eq", "等于"],
              ["text", "包含"],
              ["dup", "重复"],
              ["top", "前 N"],
              ["bar", "数据条"],
              ["scale", "色阶"],
            ] as const).map(([k, label]) => (
              <button key={k} type="button" disabled={ro} aria-pressed={cfKind === k} onClick={() => setCfKind(k)} className={chip(cfKind === k)}>
                {label}
              </button>
            ))}
          </div>
          {cfKind === "gt" || cfKind === "lt" || cfKind === "eq" || cfKind === "text" || cfKind === "top" ? (
            <input aria-label="条件值" placeholder={cfKind === "top" ? "N（默认 10）" : "值"} value={cfValue} disabled={ro} onChange={(e) => setCfValue(e.target.value)} className="h-7 rounded-[7px] px-2 text-[12px] outline-none" style={{ background: "var(--bg-subtle)", color: "var(--ink-primary)" }} />
          ) : null}
          {cfKind !== "bar" && cfKind !== "scale" ? (
            <div className="flex flex-wrap gap-1">
              {(["warn-soft", "danger-soft", "ok-soft", "raised"] as const).map((f) => (
                <button key={f} type="button" disabled={ro} aria-pressed={cfFill === f} onClick={() => setCfFill(f)} className={chip(cfFill === f)}>
                  <span className="h-2.5 w-2.5 rounded-[3px]" style={{ background: FILL_CSS[f] }} />
                  {FILL_LABEL[f]}
                </button>
              ))}
            </div>
          ) : null}
          <button
            type="button"
            disabled={ro}
            onClick={() => {
              const rule = buildRule();
              if (rule) p.onAddConditional(rule, rule.kind === "data_bar" || rule.kind === "scale" ? {} : { fill: cfFill });
            }}
            className={chip()}
          >
            添加到 {p.selectionA1}
          </button>
          {(p.tab.conditionalFormats ?? []).map((cf) => (
            <div key={cf.id} className="flex items-center justify-between text-[11.5px]" style={{ color: "var(--ink-secondary)" }}>
              <span className="truncate">
                <span className="tp-tabular" style={{ fontFamily: "var(--font-mono)" }}>{cf.range}</span> · {cf.rule.kind}
              </span>
              <button type="button" disabled={ro} aria-label="删除条件格式" onClick={() => p.onRemoveConditional(cf.id)} className={chip()}>
                <Trash2 size={12} />
              </button>
            </div>
          ))}
        </div>,
      )}

      {section(
        "图表",
        <div className="grid grid-cols-3 gap-1">
          {([
            ["bar", "柱状"],
            ["line", "折线"],
            ["area", "面积"],
            ["pie", "饼图"],
            ["scatter", "散点"],
          ] as const).map(([k, label]) => (
            <button key={k} type="button" disabled={ro} onClick={() => p.onAddChart(k)} className={chip()}>
              {label}
            </button>
          ))}
        </div>,
      )}

      {p.onSendToAi
        ? section(
            "AI",
            <button type="button" onClick={p.onSendToAi} className={cn(chip(), "justify-start")}>
              <Sparkles size={13} />
              把 {p.selectionA1} 发给 AI（表头 / 类型 / 公式依赖）
            </button>,
          )
        : null}
    </aside>
  );
}
