import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  BarChart3,
  Check,
  CheckSquare,
  ListChecks,
  Loader2,
  Search,
  Square,
  Table2,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { cn } from "./cn";

export type InteractiveUiBlockType = "table" | "chart" | "kpi" | "checklist";

export interface InteractiveUiTableColumn {
  key: string;
  label: string;
  align?: "left" | "right" | "center";
  numeric?: boolean;
}

export interface InteractiveUiTableSpec {
  type: "table";
  title?: string;
  subtitle?: string;
  columns: InteractiveUiTableColumn[];
  rows: Array<Record<string, unknown>>;
}

export interface InteractiveUiChartDatum {
  label: string;
  value: number;
  color?: string;
}

export interface InteractiveUiChartSpec {
  type: "chart";
  title?: string;
  subtitle?: string;
  chartType: "bar" | "line";
  unit?: string;
  data: InteractiveUiChartDatum[];
}

export interface InteractiveUiKpiItem {
  label: string;
  value: string | number;
  delta?: string;
  trend?: "up" | "down" | "neutral";
  sublabel?: string;
}

export interface InteractiveUiKpiSpec {
  type: "kpi";
  title?: string;
  subtitle?: string;
  items: InteractiveUiKpiItem[];
}

export interface InteractiveUiChecklistItem {
  id: string;
  label: string;
  checked: boolean;
  note?: string;
  actionLabel?: string;
  actionPayload?: unknown;
}

export interface InteractiveUiChecklistSpec {
  type: "checklist";
  title?: string;
  subtitle?: string;
  items: InteractiveUiChecklistItem[];
  actionLabel?: string;
}

export type InteractiveUiSpec =
  | InteractiveUiTableSpec
  | InteractiveUiChartSpec
  | InteractiveUiKpiSpec
  | InteractiveUiChecklistSpec;

export interface InteractiveUiActionEvent {
  cardTitle?: string;
  itemId?: string;
  label: string;
  actionPayload?: unknown;
  checkedIds: string[];
}

export interface InteractiveUiCardProps {
  /** Parsed spec object (optional if `rawJson` is provided). */
  spec?: InteractiveUiSpec | null;
  /** Raw JSON string from a `3pace-ui` / `openui` fenced block. */
  rawJson?: string;
  /** True while the enclosing markdown block is still streaming tokens. */
  isStreaming?: boolean;
  /** Optional 1-click callback for checklist item or card actions. */
  onAction?: (event: InteractiveUiActionEvent) => void;
  className?: string;
}

const CHART_PALETTE = [
  "#2563EB", // tp-allow-color: categorical chart series
  "#189A8D",
  "#7C5CFF",
  "#DF6D3B",
  "#1F9D55",
  "#D97706",
  "#DB2777",
  "#4338CA",
];

function parseNumericCell(val: unknown): number | null {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val !== "string") return null;
  const cleaned = val
    .trim()
    .replace(/^[¥$€£+\s]+/, "")
    .replace(/[,%\s]+$/g, "")
    .replace(/,/g, "");
  if (!cleaned || !/^-?\d+(\.\d+)?$/.test(cleaned)) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

function formatCellValue(val: unknown): string {
  if (val === null || val === undefined) return "—";
  if (typeof val === "boolean") return val ? "是" : "否";
  if (typeof val === "number") return Number.isFinite(val) ? val.toLocaleString() : "—";
  if (typeof val === "string") return val;
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
}

function formatCompactAxis(val: number): string {
  const abs = Math.abs(val);
  if (abs >= 1_000_000) return `${(val / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (abs >= 10_000) return `${(val / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  if (Number.isInteger(val)) return String(val);
  return val.toFixed(1);
}

export function parseInteractiveUiSpec(raw: string): InteractiveUiSpec | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  const rawType = String(obj.type ?? obj.kind ?? "").toLowerCase().trim();
  const title = typeof obj.title === "string" ? obj.title.trim() : undefined;
  const subtitle =
    typeof obj.subtitle === "string"
      ? obj.subtitle.trim()
      : typeof obj.description === "string"
        ? obj.description.trim()
        : undefined;

  if (rawType === "table") {
    const rawCols = Array.isArray(obj.columns) ? obj.columns : [];
    const rawRows = Array.isArray(obj.rows)
      ? obj.rows
      : Array.isArray(obj.data)
        ? obj.data
        : [];
    const columns: InteractiveUiTableColumn[] = [];
    for (let i = 0; i < rawCols.length; i++) {
      const c = rawCols[i];
      if (typeof c === "string") {
        columns.push({ key: c, label: c });
      } else if (c && typeof c === "object") {
        const co = c as Record<string, unknown>;
        const key = String(co.key ?? co.id ?? co.label ?? `col_${i}`);
        const label = String(co.label ?? co.title ?? co.key ?? key);
        const align =
          co.align === "right" || co.align === "center" || co.align === "left"
            ? co.align
            : undefined;
        columns.push({ key, label, align, numeric: Boolean(co.numeric) });
      }
    }
    const rows: Array<Record<string, unknown>> = [];
    for (const r of rawRows) {
      if (Array.isArray(r)) {
        const rec: Record<string, unknown> = {};
        for (let i = 0; i < r.length; i++) {
          const col = columns[i];
          const key = col ? col.key : `col_${i}`;
          if (!col) columns.push({ key, label: `列 ${i + 1}` });
          rec[key] = r[i];
        }
        rows.push(rec);
      } else if (r && typeof r === "object") {
        const rec = r as Record<string, unknown>;
        if (columns.length === 0) {
          for (const k of Object.keys(rec)) {
            columns.push({ key: k, label: k });
          }
        }
        rows.push(rec);
      }
    }
    if (columns.length === 0) return null;
    // Infer numeric columns if not explicitly specified
    for (const col of columns) {
      if (col.numeric === undefined && rows.length > 0) {
        let numCount = 0;
        let nonEmpty = 0;
        for (const r of rows) {
          const v = r[col.key];
          if (v === null || v === undefined || v === "") continue;
          nonEmpty++;
          if (parseNumericCell(v) !== null) numCount++;
        }
        if (nonEmpty > 0 && numCount / nonEmpty >= 0.75) {
          col.numeric = true;
          if (!col.align) col.align = "right";
        }
      }
    }
    return { type: "table", title, subtitle, columns, rows };
  }

  if (rawType === "chart" || rawType === "bar" || rawType === "line") {
    const chartType: "bar" | "line" =
      rawType === "line" ||
      String(obj.chartType ?? obj.variant ?? "bar").toLowerCase() === "line"
        ? "line"
        : "bar";
    const unit = typeof obj.unit === "string" ? obj.unit : undefined;
    const rawData = Array.isArray(obj.data)
      ? obj.data
      : Array.isArray(obj.points)
        ? obj.points
        : Array.isArray(obj.items)
          ? obj.items
          : [];
    const data: InteractiveUiChartDatum[] = [];
    if (rawData.length > 0) {
      for (let i = 0; i < rawData.length; i++) {
        const d = rawData[i];
        if (!d || typeof d !== "object") continue;
        const rec = d as Record<string, unknown>;
        const label = String(rec.label ?? rec.name ?? rec.x ?? `#${i + 1}`);
        const num = parseNumericCell(rec.value ?? rec.y ?? 0) ?? 0;
        const color = typeof rec.color === "string" ? rec.color : undefined;
        data.push({ label, value: num, color });
      }
    } else if (Array.isArray(obj.labels) && Array.isArray(obj.values)) {
      const len = Math.min(obj.labels.length, obj.values.length);
      for (let i = 0; i < len; i++) {
        data.push({
          label: String(obj.labels[i] ?? `#${i + 1}`),
          value: parseNumericCell(obj.values[i]) ?? 0,
        });
      }
    }
    if (data.length === 0) return null;
    return { type: "chart", title, subtitle, chartType, unit, data };
  }

  if (rawType === "kpi" || rawType === "metrics" || rawType === "stats") {
    const rawItems = Array.isArray(obj.items)
      ? obj.items
      : Array.isArray(obj.metrics)
        ? obj.metrics
        : Array.isArray(obj.cards)
          ? obj.cards
          : [];
    const items: InteractiveUiKpiItem[] = [];
    for (const it of rawItems) {
      if (!it || typeof it !== "object") continue;
      const rec = it as Record<string, unknown>;
      const label = String(rec.label ?? rec.title ?? rec.name ?? "").trim();
      const rawVal = rec.value;
      if (!label && rawVal === undefined) continue;
      const value =
        typeof rawVal === "number" || typeof rawVal === "string"
          ? rawVal
          : formatCellValue(rawVal);
      const delta = typeof rec.delta === "string" ? rec.delta.trim() : undefined;
      let trend: "up" | "down" | "neutral" | undefined;
      if (rec.trend === "up" || rec.trend === "positive") trend = "up";
      else if (rec.trend === "down" || rec.trend === "negative") trend = "down";
      else if (rec.trend === "neutral" || rec.trend === "flat") trend = "neutral";
      else if (delta) {
        if (delta.startsWith("+") || delta.startsWith("↑")) trend = "up";
        else if (delta.startsWith("-") || delta.startsWith("↓")) trend = "down";
        else trend = "neutral";
      }
      const sublabel =
        typeof rec.sublabel === "string"
          ? rec.sublabel.trim()
          : typeof rec.hint === "string"
            ? rec.hint.trim()
            : undefined;
      items.push({ label: label || "指标", value, delta, trend, sublabel });
    }
    if (items.length === 0) return null;
    return { type: "kpi", title, subtitle, items };
  }

  if (rawType === "checklist" || rawType === "todo" || rawType === "actions") {
    const rawItems = Array.isArray(obj.items)
      ? obj.items
      : Array.isArray(obj.tasks)
        ? obj.tasks
        : [];
    const items: InteractiveUiChecklistItem[] = [];
    for (let i = 0; i < rawItems.length; i++) {
      const it = rawItems[i];
      if (typeof it === "string") {
        items.push({ id: `item_${i}`, label: it, checked: false });
      } else if (it && typeof it === "object") {
        const rec = it as Record<string, unknown>;
        const label = String(rec.label ?? rec.title ?? rec.text ?? "").trim();
        if (!label) continue;
        items.push({
          id: String(rec.id ?? `item_${i}`),
          label,
          checked: Boolean(rec.checked ?? rec.done ?? false),
          note: typeof rec.note === "string" ? rec.note.trim() : undefined,
          actionLabel: typeof rec.actionLabel === "string" ? rec.actionLabel.trim() : undefined,
          actionPayload: rec.actionPayload,
        });
      }
    }
    if (items.length === 0) return null;
    const actionLabel =
      typeof obj.actionLabel === "string" ? obj.actionLabel.trim() : undefined;
    return { type: "checklist", title, subtitle, items, actionLabel };
  }

  return null;
}

function sniffPartialHint(rawJson?: string): { typeLabel: string; title?: string } {
  if (!rawJson) return { typeLabel: "交互卡片" };
  const typeMatch = rawJson.match(/"(?:type|kind)"\s*:\s*"([^"]+)"/i);
  const titleMatch = rawJson.match(/"title"\s*:\s*"([^"]+)"/i);
  const rawType = (typeMatch?.[1] ?? "").toLowerCase();
  const typeLabel =
    rawType === "table"
      ? "数据表格"
      : rawType === "chart" || rawType === "bar" || rawType === "line"
        ? "数据图表"
        : rawType === "kpi" || rawType === "metrics"
          ? "关键指标"
          : rawType === "checklist" || rawType === "todo"
            ? "行动清单"
            : "交互卡片";
  return { typeLabel, title: titleMatch?.[1] };
}

/* ── 1. Interactive Table ────────────────────────────────────────────────── */

function InteractiveTableView({ spec }: { spec: InteractiveUiTableSpec }) {
  const [query, setQuery] = useState("");
  const [sortCol, setSortCol] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");

  const handleSort = (colKey: string) => {
    if (sortCol !== colKey) {
      setSortCol(colKey);
      setSortDir("asc");
    } else if (sortDir === "asc") {
      setSortDir("desc");
    } else {
      setSortCol(null);
    }
  };

  const filteredAndSorted = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = spec.rows;
    if (q) {
      list = list.filter((row) =>
        spec.columns.some((col) => formatCellValue(row[col.key]).toLowerCase().includes(q)),
      );
    }
    if (!sortCol) return list;
    const copy = [...list];
    const mult = sortDir === "asc" ? 1 : -1;
    copy.sort((a, b) => {
      const av = a[sortCol];
      const bv = b[sortCol];
      const an = parseNumericCell(av);
      const bn = parseNumericCell(bv);
      if (an !== null && bn !== null) {
        return (an - bn) * mult;
      }
      return formatCellValue(av).localeCompare(formatCellValue(bv), "zh-Hans-CN", {
        numeric: true,
        sensitivity: "base",
      }) * mult;
    });
    return copy;
  }, [spec.rows, spec.columns, query, sortCol, sortDir]);

  const totalCount = spec.rows.length;
  const shownCount = filteredAndSorted.length;

  return (
    <div>
      <div
        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5"
        style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex min-w-0 items-center gap-2">
          <Table2 size={14} className="shrink-0 text-[var(--ink-tertiary)]" />
          <div className="min-w-0">
            <div className="truncate text-[13px] font-medium text-[var(--ink-primary)]">
              {spec.title || "数据表格"}
            </div>
            {spec.subtitle ? (
              <div className="truncate text-[11.5px] text-[var(--ink-tertiary)]">
                {spec.subtitle}
              </div>
            ) : null}
          </div>
          <span
            className="tp-tabular shrink-0 rounded-full px-2 py-0.5 text-[11px]"
            style={{
              background: "var(--bg-subtle)",
              color: "var(--ink-secondary)",
            }}
          >
            {query.trim() ? `${shownCount} / ${totalCount} 行` : `${totalCount} 行`}
          </span>
        </div>

        <div
          className="flex h-[28px] items-center gap-1.5 rounded-[8px] px-2"
          style={{
            background: "var(--bg-subtle)",
            border: "0.5px solid var(--edge-hairline)",
            minWidth: 150,
            maxWidth: 220,
          }}
        >
          <Search size={12} className="shrink-0 text-[var(--ink-muted)]" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="筛选..."
            aria-label="筛选表格"
            className="w-full border-0 bg-transparent text-[12px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
          />
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left" style={{ fontSize: 12.5 }}>
          <thead>
            <tr
              style={{
                background: "var(--bg-panel)",
                borderBottom: "0.5px solid var(--edge-hairline)",
              }}
            >
              {spec.columns.map((col) => {
                const isSorted = sortCol === col.key;
                const alignClass =
                  col.align === "right"
                    ? "text-right"
                    : col.align === "center"
                      ? "text-center"
                      : "text-left";
                return (
                  <th
                    key={col.key}
                    className={cn("px-3 py-2 font-medium whitespace-nowrap", alignClass)}
                    style={{ color: "var(--ink-primary)" }}
                  >
                    <button
                      type="button"
                      onClick={() => handleSort(col.key)}
                      className={cn(
                        "inline-flex cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-inherit hover:opacity-80",
                        col.align === "right" && "flex-row-reverse",
                      )}
                    >
                      <span>{col.label}</span>
                      {isSorted ? (
                        sortDir === "asc" ? (
                          <ArrowUp size={11} className="shrink-0" />
                        ) : (
                          <ArrowDown size={11} className="shrink-0" />
                        )
                      ) : (
                        <ArrowUpDown size={11} className="shrink-0 opacity-40" />
                      )}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {filteredAndSorted.length === 0 ? (
              <tr>
                <td
                  colSpan={spec.columns.length}
                  className="px-3 py-5 text-center text-[12px] text-[var(--ink-tertiary)]"
                >
                  没有匹配的记录
                </td>
              </tr>
            ) : (
              filteredAndSorted.map((row, ri) => (
                <tr
                  key={ri}
                  className="transition-colors hover:bg-[var(--bg-hover)]"
                  style={{
                    borderTop: ri > 0 ? "0.5px solid var(--edge-hairline)" : undefined,
                  }}
                >
                  {spec.columns.map((col) => {
                    const alignClass =
                      col.align === "right"
                        ? "text-right"
                        : col.align === "center"
                          ? "text-center"
                          : "text-left";
                    return (
                      <td
                        key={col.key}
                        className={cn(
                          "px-3 py-2",
                          alignClass,
                          col.numeric && "tp-tabular font-medium",
                        )}
                        style={{
                          color: col.numeric ? "var(--ink-primary)" : "var(--ink-secondary)",
                        }}
                      >
                        {formatCellValue(row[col.key])}
                      </td>
                    );
                  })}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ── 2. Interactive SVG Chart ────────────────────────────────────────────── */

function InteractiveChartView({ spec }: { spec: InteractiveUiChartSpec }) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const width = 560;
  const height = 216;
  const padLeft = 48;
  const padRight = 18;
  const padTop = 20;
  const padBottom = 34;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const values = spec.data.map((d) => d.value);
  const rawMax = Math.max(...values, 0);
  const rawMin = Math.min(...values, 0);
  const maxVal = rawMax === rawMin ? (rawMax === 0 ? 10 : rawMax * 1.2) : rawMax * 1.1;
  const minVal = rawMin < 0 ? rawMin * 1.1 : 0;
  const range = Math.max(1e-6, maxVal - minVal);

  const yFor = (v: number) => padTop + plotH - ((v - minVal) / range) * plotH;
  const zeroY = yFor(0);

  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => minVal + range * t);
  const count = spec.data.length;
  const slotW = plotW / Math.max(1, count);
  const barW = Math.min(44, Math.max(10, slotW * 0.56));

  const points = spec.data.map((d, i) => ({
    x: padLeft + slotW * i + slotW / 2,
    y: yFor(d.value),
    datum: d,
    color: d.color || CHART_PALETTE[i % CHART_PALETTE.length]!,
  }));

  const linePath = points
    .map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(" ");

  const hovered = hoverIdx !== null ? points[hoverIdx] : null;
  const unitSuffix = spec.unit ? ` ${spec.unit}` : "";

  return (
    <div>
      <div
        className="flex items-center justify-between gap-2 px-3 py-2.5"
        style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex min-w-0 items-center gap-2">
          <BarChart3 size={14} className="shrink-0 text-[var(--ink-tertiary)]" />
          <div className="min-w-0">
            <div className="truncate text-[13px] font-medium text-[var(--ink-primary)]">
              {spec.title || (spec.chartType === "line" ? "趋势图" : "柱状图")}
            </div>
            {spec.subtitle ? (
              <div className="truncate text-[11.5px] text-[var(--ink-tertiary)]">
                {spec.subtitle}
              </div>
            ) : null}
          </div>
        </div>
        {hovered ? (
          <div
            className="tp-tabular shrink-0 rounded-full px-2.5 py-0.5 text-[11.5px] font-medium"
            style={{
              background: "var(--bg-subtle)",
              color: "var(--ink-primary)",
            }}
          >
            {hovered.datum.label}: {hovered.datum.value.toLocaleString()}
            {unitSuffix}
          </div>
        ) : null}
      </div>

      <div className="px-2 py-2">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="block h-auto w-full select-none"
          role="img"
          aria-label={spec.title || "数据图表"}
        >
          {/* Horizontal gridlines & Y-axis labels */}
          {ticks.map((tv, ti) => {
            const y = yFor(tv);
            return (
              <g key={ti}>
                <line
                  x1={padLeft}
                  y1={y}
                  x2={width - padRight}
                  y2={y}
                  stroke="var(--edge-hairline)"
                  strokeWidth="1"
                />
                <text
                  x={padLeft - 8}
                  y={y + 3.5}
                  textAnchor="end"
                  fill="var(--ink-tertiary)"
                  fontSize="10.5"
                  style={{ fontVariantNumeric: "tabular-nums" }}
                >
                  {formatCompactAxis(tv)}
                </text>
              </g>
            );
          })}

          {spec.chartType === "line" ? (
            <>
              {/* Subtle line stroke */}
              <path
                d={linePath}
                fill="none"
                stroke={CHART_PALETTE[0]}
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              {points.map((p, i) => {
                const isHover = hoverIdx === i;
                return (
                  <g
                    key={i}
                    onMouseEnter={() => setHoverIdx(i)}
                    onMouseLeave={() => setHoverIdx(null)}
                    style={{ cursor: "pointer" }}
                  >
                    {/* Invisible wider hover column */}
                    <rect
                      x={padLeft + slotW * i}
                      y={padTop}
                      width={slotW}
                      height={plotH}
                      fill="transparent"
                    />
                    {isHover ? (
                      <line
                        x1={p.x}
                        y1={padTop}
                        x2={p.x}
                        y2={padTop + plotH}
                        stroke="var(--edge-strong)"
                        strokeDasharray="3 3"
                        strokeWidth="1"
                      />
                    ) : null}
                    <circle
                      cx={p.x}
                      cy={p.y}
                      r={isHover ? 5.2 : 3.5}
                      fill={CHART_PALETTE[0]}
                      stroke="var(--bg-elevated)"
                      strokeWidth="1.8"
                    />
                  </g>
                );
              })}
            </>
          ) : (
            points.map((p, i) => {
              const isHover = hoverIdx === i;
              const topY = Math.min(p.y, zeroY);
              const rectH = Math.max(2, Math.abs(zeroY - p.y));
              return (
                <g
                  key={i}
                  onMouseEnter={() => setHoverIdx(i)}
                  onMouseLeave={() => setHoverIdx(null)}
                  style={{ cursor: "pointer" }}
                >
                  <rect
                    x={p.x - barW / 2}
                    y={topY}
                    width={barW}
                    height={rectH}
                    rx={4}
                    fill={p.color}
                    opacity={hoverIdx === null || isHover ? 0.92 : 0.45}
                  />
                </g>
              );
            })
          )}

          {/* X-axis labels */}
          {points.map((p, i) => {
            const maxChars = count > 8 ? 5 : count > 5 ? 8 : 12;
            const rawLabel = p.datum.label;
            const displayLabel =
              rawLabel.length > maxChars ? `${rawLabel.slice(0, maxChars - 1)}…` : rawLabel;
            return (
              <text
                key={i}
                x={p.x}
                y={height - 10}
                textAnchor="middle"
                fill={hoverIdx === i ? "var(--ink-primary)" : "var(--ink-tertiary)"}
                fontWeight={hoverIdx === i ? 600 : 400}
                fontSize="10.5"
              >
                {displayLabel}
              </text>
            );
          })}

          {/* Hover value callout pill inside SVG */}
          {hovered ? (
            <g pointerEvents="none">
              {(() => {
                const text = `${hovered.datum.value.toLocaleString()}${unitSuffix}`;
                const boxW = Math.max(46, text.length * 7.2 + 14);
                const boxX = Math.min(
                  Math.max(padLeft, hovered.x - boxW / 2),
                  width - padRight - boxW,
                );
                const boxY = Math.max(4, hovered.y - 26);
                return (
                  <>
                    <rect
                      x={boxX}
                      y={boxY}
                      width={boxW}
                      height={20}
                      rx={6}
                      fill="var(--ink-primary)"
                    />
                    <text
                      x={boxX + boxW / 2}
                      y={boxY + 13.5}
                      textAnchor="middle"
                      fill="var(--bg-canvas)"
                      fontSize="10.5"
                      fontWeight={600}
                      style={{ fontVariantNumeric: "tabular-nums" }}
                    >
                      {text}
                    </text>
                  </>
                );
              })()}
            </g>
          ) : null}
        </svg>
      </div>
    </div>
  );
}

/* ── 3. Interactive KPI Grid ─────────────────────────────────────────────── */

function InteractiveKpiView({ spec }: { spec: InteractiveUiKpiSpec }) {
  const colsClass =
    spec.items.length === 1
      ? "grid-cols-1"
      : spec.items.length === 2
        ? "grid-cols-2"
        : spec.items.length === 3
          ? "grid-cols-2 sm:grid-cols-3"
          : "grid-cols-2 sm:grid-cols-4";

  return (
    <div className="p-3">
      {spec.title || spec.subtitle ? (
        <div className="mb-2.5">
          {spec.title ? (
            <div className="text-[13px] font-medium text-[var(--ink-primary)]">{spec.title}</div>
          ) : null}
          {spec.subtitle ? (
            <div className="text-[11.5px] text-[var(--ink-tertiary)]">{spec.subtitle}</div>
          ) : null}
        </div>
      ) : null}

      <div className={cn("grid gap-2.5", colsClass)}>
        {spec.items.map((item, idx) => {
          const deltaColor =
            item.trend === "up"
              ? "var(--status-online)"
              : item.trend === "down"
                ? "var(--status-danger)"
                : "var(--ink-tertiary)";
          const deltaBg =
            item.trend === "up"
              ? "color-mix(in srgb, var(--status-online) 12%, transparent)"
              : item.trend === "down"
                ? "color-mix(in srgb, var(--status-danger) 12%, transparent)"
                : "var(--bg-subtle)";
          return (
            <div
              key={idx}
              className="rounded-[12px] px-3 py-2.5"
              style={{
                background: "var(--bg-panel)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              <div className="truncate text-[11.5px] text-[var(--ink-tertiary)]">{item.label}</div>
              <div className="mt-1 flex items-baseline justify-between gap-2">
                <div className="tp-tabular truncate text-[20px] font-semibold tracking-tight text-[var(--ink-primary)]">
                  {typeof item.value === "number" ? item.value.toLocaleString() : item.value}
                </div>
                {item.delta ? (
                  <span
                    className="tp-tabular inline-flex shrink-0 items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[11px] font-medium"
                    style={{ color: deltaColor, background: deltaBg }}
                  >
                    {item.trend === "up" ? (
                      <TrendingUp size={10} />
                    ) : item.trend === "down" ? (
                      <TrendingDown size={10} />
                    ) : null}
                    {item.delta}
                  </span>
                ) : null}
              </div>
              {item.sublabel ? (
                <div className="mt-1 truncate text-[11px] text-[var(--ink-muted)]">
                  {item.sublabel}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ── 4. Interactive Checklist ────────────────────────────────────────────── */

function InteractiveChecklistView({
  spec,
  onAction,
}: {
  spec: InteractiveUiChecklistSpec;
  onAction?: (event: InteractiveUiActionEvent) => void;
}) {
  const [checkedMap, setCheckedMap] = useState<Record<string, boolean>>(() => {
    const initial: Record<string, boolean> = {};
    for (const it of spec.items) initial[it.id] = it.checked;
    return initial;
  });

  useEffect(() => {
    setCheckedMap((prev) => {
      const next: Record<string, boolean> = {};
      for (const it of spec.items) {
        next[it.id] = it.id in prev ? prev[it.id]! : it.checked;
      }
      return next;
    });
  }, [spec.items]);

  const checkedIds = useMemo(
    () => spec.items.filter((it) => checkedMap[it.id]).map((it) => it.id),
    [spec.items, checkedMap],
  );
  const doneCount = checkedIds.length;
  const totalCount = spec.items.length;
  const pct = totalCount > 0 ? Math.round((doneCount / totalCount) * 100) : 0;

  const toggleItem = (id: string) => {
    setCheckedMap((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <div>
      <div
        className="flex items-center justify-between gap-2 px-3 py-2.5"
        style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex min-w-0 items-center gap-2">
          <ListChecks size={14} className="shrink-0 text-[var(--ink-tertiary)]" />
          <div className="min-w-0">
            <div className="truncate text-[13px] font-medium text-[var(--ink-primary)]">
              {spec.title || "行动清单"}
            </div>
            {spec.subtitle ? (
              <div className="truncate text-[11.5px] text-[var(--ink-tertiary)]">
                {spec.subtitle}
              </div>
            ) : null}
          </div>
        </div>
        <span
          className="tp-tabular shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium"
          style={{
            background:
              doneCount === totalCount && totalCount > 0
                ? "color-mix(in srgb, var(--status-online) 14%, transparent)"
                : "var(--bg-subtle)",
            color:
              doneCount === totalCount && totalCount > 0
                ? "var(--status-online)"
                : "var(--ink-secondary)",
          }}
        >
          {doneCount} / {totalCount}
        </span>
      </div>

      {/* Slim progress bar */}
      <div className="h-[2px] w-full" style={{ background: "var(--bg-subtle)" }}>
        <div
          className="h-full transition-all duration-200"
          style={{
            width: `${pct}%`,
            background: doneCount === totalCount ? "var(--status-online)" : "var(--ink-primary)",
          }}
        />
      </div>

      <div className="divide-y" style={{ borderColor: "var(--edge-hairline)" }}>
        {spec.items.map((item) => {
          const isChecked = Boolean(checkedMap[item.id]);
          return (
            <div
              key={item.id}
              className="flex items-start justify-between gap-2 px-3 py-2 transition-colors hover:bg-[var(--bg-hover)]"
            >
              <button
                type="button"
                onClick={() => toggleItem(item.id)}
                className="flex min-w-0 flex-1 cursor-pointer items-start gap-2 border-0 bg-transparent p-0 text-left"
              >
                <span className="mt-0.5 shrink-0">
                  {isChecked ? (
                    <CheckSquare size={15} style={{ color: "var(--status-online)" }} />
                  ) : (
                    <Square size={15} className="text-[var(--ink-muted)]" />
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span
                    className={cn(
                      "block text-[13px] leading-snug",
                      isChecked
                        ? "line-through text-[var(--ink-tertiary)]"
                        : "text-[var(--ink-primary)]",
                    )}
                  >
                    {item.label}
                  </span>
                  {item.note ? (
                    <span className="mt-0.5 block text-[11.5px] text-[var(--ink-tertiary)]">
                      {item.note}
                    </span>
                  ) : null}
                </span>
              </button>

              {item.actionLabel && onAction ? (
                <button
                  type="button"
                  onClick={() =>
                    onAction({
                      cardTitle: spec.title,
                      itemId: item.id,
                      label: item.actionLabel!,
                      actionPayload: item.actionPayload,
                      checkedIds,
                    })
                  }
                  className="tp-btn tp-btn-xs tp-btn-secondary shrink-0"
                >
                  {item.actionLabel}
                </button>
              ) : null}
            </div>
          );
        })}
      </div>

      {spec.actionLabel && onAction ? (
        <div
          className="flex justify-end px-3 py-2"
          style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
        >
          <button
            type="button"
            onClick={() =>
              onAction({
                cardTitle: spec.title,
                label: spec.actionLabel!,
                checkedIds,
              })
            }
            className="tp-btn tp-btn-sm tp-btn-primary"
          >
            <Check size={12} />
            <span>{spec.actionLabel}</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}

/* ── Root InteractiveUiCard ──────────────────────────────────────────────── */

export function InteractiveUiCard({
  spec: propSpec,
  rawJson,
  isStreaming = false,
  onAction,
  className,
}: InteractiveUiCardProps) {
  const resolvedSpec = useMemo(() => {
    if (propSpec) return propSpec;
    if (rawJson) return parseInteractiveUiSpec(rawJson);
    return null;
  }, [propSpec, rawJson]);

  if (!resolvedSpec) {
    const hint = sniffPartialHint(rawJson);
    return (
      <div
        className={cn("my-2.5 overflow-hidden rounded-[14px] px-3.5 py-3", className)}
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        <div className="flex items-center gap-2 text-[12.5px] text-[var(--ink-secondary)]">
          {isStreaming ? (
            <Loader2 size={13} className="shrink-0 animate-spin text-[var(--ink-tertiary)]" />
          ) : (
            <Table2 size={13} className="shrink-0 text-[var(--ink-tertiary)]" />
          )}
          <span className="font-medium text-[var(--ink-primary)]">
            {hint.title || hint.typeLabel}
          </span>
          <span className="text-[11.5px] text-[var(--ink-tertiary)]">
            {isStreaming ? `正在生成${hint.typeLabel}…` : "结构化视图摘要"}
          </span>
        </div>
        {!isStreaming && rawJson?.trim() ? (
          <pre
            className="mt-2 overflow-x-auto rounded-[8px] px-2.5 py-2 text-[11.5px] leading-relaxed"
            style={{
              background: "var(--bg-panel)",
              color: "var(--ink-secondary)",
              fontFamily: "var(--font-mono)",
              marginBottom: 0,
            }}
          >
            {rawJson.trim().slice(0, 480)}
          </pre>
        ) : null}
      </div>
    );
  }

  return (
    <div
      className={cn("my-2.5 overflow-hidden rounded-[14px]", className)}
      style={{
        background: "var(--bg-elevated)",
        border: "0.5px solid var(--edge-strong)",
        boxShadow: "var(--shadow-xs)",
      }}
    >
      {resolvedSpec.type === "table" ? (
        <InteractiveTableView spec={resolvedSpec} />
      ) : resolvedSpec.type === "chart" ? (
        <InteractiveChartView spec={resolvedSpec} />
      ) : resolvedSpec.type === "kpi" ? (
        <InteractiveKpiView spec={resolvedSpec} />
      ) : (
        <InteractiveChecklistView spec={resolvedSpec} onAction={onAction} />
      )}
    </div>
  );
}
