/**
 * Native sheet charts (bar / line / area / pie / scatter) as SVG over the grid. Data comes from the shared engine
 * (first row = series names, first column = categories); series use the monochrome ink ramp, never brand blue.
 */
import { parseA1Range, type SheetChart, type SheetEngine, type SheetTab } from "@3pace/shared";
import { X } from "lucide-react";
import type { Axis } from "./geometry.ts";

const SERIES = ["var(--ink-primary)", "var(--ink-secondary)", "var(--ink-tertiary)", "var(--ink-muted)"];

export interface ChartData {
  categories: string[];
  series: Array<{ name: string; values: number[] }>;
}

export function chartData(chart: SheetChart, sheets: SheetTab[], currentSheetId: string, engine: SheetEngine): ChartData | null {
  const p = parseA1Range(chart.source);
  if (!p) return null;
  const sheetId = p.sheet ? sheets.find((t) => t.title.toLowerCase() === p.sheet!.toLowerCase())?.id : currentSheetId;
  if (!sheetId) return null;
  const r2 = Math.min(p.r2, p.r1 + 500);
  const c2 = Math.min(p.c2, p.c1 + 12);
  const categories: string[] = [];
  for (let r = p.r1 + 1; r <= r2; r++) categories.push(engine.display(sheetId, r, p.c1));
  const series: ChartData["series"] = [];
  for (let c = p.c1 + 1; c <= c2; c++) {
    const values: number[] = [];
    for (let r = p.r1 + 1; r <= r2; r++) {
      const v = engine.getValue(sheetId, r, c);
      values.push(typeof v === "number" && Number.isFinite(v) ? v : 0);
    }
    series.push({ name: engine.display(sheetId, p.r1, c) || `系列${c - p.c1}`, values });
  }
  return series.length ? { categories, series } : null;
}

export function ChartSvg({ kind, data, width, height }: { kind: SheetChart["kind"]; data: ChartData; width: number; height: number }) {
  const pad = { l: 36, r: 10, t: 10, b: 22 };
  const w = Math.max(40, width - pad.l - pad.r);
  const h = Math.max(30, height - pad.t - pad.b);
  const all = data.series.flatMap((s) => s.values);
  const max = Math.max(0, ...all);
  const min = Math.min(0, ...all);
  const span = max - min || 1;
  const y = (v: number) => pad.t + h - ((v - min) / span) * h;
  const n = Math.max(1, data.categories.length);
  if (kind === "pie") {
    const vals = data.series[0]?.values.map((v) => Math.max(0, v)) ?? [];
    const total = vals.reduce((a, b) => a + b, 0) || 1;
    const cx = width / 2;
    const cy = height / 2;
    const rad = Math.max(10, Math.min(width, height) / 2 - 12);
    let a0 = -Math.PI / 2;
    return (
      <svg width={width} height={height} role="img" aria-label="饼图">
        {vals.map((v, i) => {
          const a1 = a0 + (v / total) * Math.PI * 2;
          const large = a1 - a0 > Math.PI ? 1 : 0;
          const d = `M${cx},${cy} L${cx + rad * Math.cos(a0)},${cy + rad * Math.sin(a0)} A${rad},${rad} 0 ${large} 1 ${cx + rad * Math.cos(a1)},${cy + rad * Math.sin(a1)} Z`;
          a0 = a1;
          return <path key={i} d={d} fill={SERIES[i % SERIES.length]} fillOpacity={1 - (i % 4) * 0.18} stroke="var(--bg-canvas)" strokeWidth={1} />;
        })}
      </svg>
    );
  }
  const step = w / n;
  return (
    <svg width={width} height={height} role="img" aria-label="图表">
      <line x1={pad.l} x2={pad.l + w} y1={y(0)} y2={y(0)} stroke="var(--edge-strong)" strokeWidth={0.5} />
      <text x={pad.l - 4} y={pad.t + 8} textAnchor="end" fontSize={10} fill="var(--ink-tertiary)" className="tp-tabular">
        {Number(max.toPrecision(3))}
      </text>
      {data.series.map((s, si) => {
        const color = SERIES[si % SERIES.length];
        if (kind === "bar") {
          const bw = Math.max(2, (step * 0.7) / data.series.length);
          return s.values.map((v, i) => (
            <rect key={`${si}-${i}`} x={pad.l + i * step + step * 0.15 + si * bw} y={Math.min(y(v), y(0))} width={bw - 1} height={Math.abs(y(v) - y(0))} fill={color} />
          ));
        }
        const pts = s.values.map((v, i) => [pad.l + i * step + step / 2, y(v)] as const);
        if (kind === "scatter") return pts.map(([px, py], i) => <circle key={`${si}-${i}`} cx={px} cy={py} r={2.5} fill={color} />);
        const line = pts.map(([px, py], i) => `${i ? "L" : "M"}${px},${py}`).join(" ");
        return (
          <g key={si}>
            {kind === "area" && pts.length ? <path d={`${line} L${pts[pts.length - 1]![0]},${y(0)} L${pts[0]![0]},${y(0)} Z`} fill={color} fillOpacity={0.14} /> : null}
            <path d={line} fill="none" stroke={color} strokeWidth={1.5} />
          </g>
        );
      })}
      {data.categories.length <= 24
        ? data.categories.map((c, i) => (
            <text key={i} x={pad.l + i * step + step / 2} y={height - 6} textAnchor="middle" fontSize={10} fill="var(--ink-tertiary)">
              {c.slice(0, 8)}
            </text>
          ))
        : null}
    </svg>
  );
}

export function ChartLayer(props: {
  tab: SheetTab;
  sheets: SheetTab[];
  engine: SheetEngine;
  cols: Axis;
  rows: Axis;
  headW: number;
  headH: number;
  readOnly: boolean;
  onRemove: (id: string) => void;
}) {
  const { tab, sheets, engine, cols, rows, headW, headH } = props;
  return (
    <>
      {(tab.charts ?? []).map((ch) => {
        const data = chartData(ch, sheets, tab.id, engine);
        const left = headW + cols.offset(ch.anchor.col);
        const top = headH + rows.offset(ch.anchor.row);
        const width = Math.max(160, ch.anchor.w);
        const height = Math.max(120, ch.anchor.h);
        return (
          <figure
            key={ch.id}
            data-sheet-chart={ch.kind}
            className="absolute m-0 rounded-[12px]"
            style={{ left, top, width, height, zIndex: 2, background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)", boxShadow: "var(--shadow-xs)" }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <figcaption className="flex h-7 items-center justify-between px-3 text-[11.5px] font-medium" style={{ color: "var(--ink-secondary)" }}>
              <span className="truncate">{ch.title || ch.source}</span>
              {!props.readOnly ? (
                <button type="button" aria-label="删除图表" title="删除图表" onClick={() => props.onRemove(ch.id)} className="tp-focus-ring inline-flex h-5 w-5 items-center justify-center rounded-[5px] hover:bg-[var(--bg-hover)]">
                  <X size={11} />
                </button>
              ) : null}
            </figcaption>
            {data ? <ChartSvg kind={ch.kind} data={data} width={width} height={height - 28} /> : <p className="px-3 text-[11px]" style={{ color: "var(--ink-tertiary)" }}>无法读取数据区域</p>}
          </figure>
        );
      })}
    </>
  );
}
