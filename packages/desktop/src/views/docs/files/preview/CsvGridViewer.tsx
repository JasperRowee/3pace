/** Track 9: streams huge CSV/TSV into a virtual grid (incremental RFC 4180 parse, bounded row cap). */
import { Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { CsvStreamParser, detectDelimiter } from "../csv";
import { resolveApiUrl } from "../fileCenterApi";
import { useVirtualWindow } from "../useVirtualWindow";

const ROW_HEIGHT = 28;
const COL_WIDTH = 160;
export const CSV_MAX_ROWS = 50_000;

export function CsvGridViewer({
  url,
  delimiter,
  maxRows = CSV_MAX_ROWS,
  viewportHeightFallback,
  onImportAsSheet,
}: {
  url: string;
  delimiter?: string;
  maxRows?: number;
  viewportHeightFallback?: number;
  onImportAsSheet?: () => void;
}) {
  const [header, setHeader] = useState<string[]>([]);
  const [rows, setRows] = useState<string[][]>([]);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const win = useVirtualWindow(rows.length, ROW_HEIGHT, { fallbackHeight: viewportHeightFallback, overscan: 12 });

  useEffect(() => {
    const ctrl = new AbortController();
    setHeader([]);
    setRows([]);
    setTruncated(false);
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const res = await fetch(resolveApiUrl(url), { signal: ctrl.signal });
        if (!res.ok || !res.body) throw new Error(`读取失败 (${res.status})`);
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let parser: CsvStreamParser | null = null;
        let head: string[] | null = null;
        const acc: string[][] = [];
        let capped = false;
        const take = (batch: string[][]) => {
          for (const r of batch) {
            if (!head) head = r;
            else if (acc.length < maxRows) acc.push(r);
            else capped = true;
          }
        };
        for (;;) {
          const { done, value } = await reader.read();
          const text = done ? decoder.decode() : decoder.decode(value, { stream: true });
          if (!parser) parser = new CsvStreamParser(delimiter ?? detectDelimiter(text));
          take(parser.push(text));
          if (done) take(parser.flush());
          if (ctrl.signal.aborted) return;
          setHeader(head ?? []);
          setRows(acc.slice());
          if (capped) {
            await reader.cancel().catch(() => {});
            break;
          }
          if (done) break;
        }
        setTruncated(capped);
      } catch (err) {
        if (!ctrl.signal.aborted) setError(err instanceof Error ? err.message : "读取失败");
      } finally {
        if (!ctrl.signal.aborted) setLoading(false);
      }
    })();
    return () => ctrl.abort();
  }, [url, delimiter, maxRows]);

  if (error) {
    return <div data-preview-error className="p-4" style={{ fontSize: 12.5, color: "var(--status-danger)" }}>{error}</div>;
  }
  const cols = Math.max(header.length, 1);
  const width = 56 + cols * COL_WIDTH;
  const cell = { width: COL_WIDTH, padding: "0 10px", borderRight: "0.5px solid var(--edge-hairline)" } as const;
  const visible = [];
  for (let i = win.start; i < win.end; i += 1) {
    const r = rows[i]!;
    visible.push(
      <div key={i} data-csv-row={i} role="row" className="absolute left-0 flex items-center" style={{ top: i * ROW_HEIGHT, height: ROW_HEIGHT, width, borderBottom: "0.5px solid var(--edge-hairline)" }}>
        <span className="tp-tabular shrink-0 text-right" style={{ width: 56, paddingRight: 10, color: "var(--ink-muted)" }}>{i + 1}</span>
        {Array.from({ length: cols }, (_, c) => (
          <span key={c} role="gridcell" className="shrink-0 truncate" style={{ ...cell, color: "var(--ink-primary)" }}>
            {r[c] ?? ""}
          </span>
        ))}
      </div>,
    );
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 px-3" style={{ height: 28, borderBottom: "0.5px solid var(--edge-hairline)", fontSize: 11.5, color: "var(--ink-muted)" }}>
        {loading ? <Loader2 size={12} className="animate-spin" /> : null}
        <span className="tp-tabular">{rows.length.toLocaleString()} 行 · {header.length} 列</span>
        {truncated ? <span>· 仅显示前 {maxRows.toLocaleString()} 行</span> : null}
        {onImportAsSheet ? (
          <button type="button" onClick={onImportAsSheet} className="tp-press ml-auto cursor-pointer rounded-full border-0 px-2.5 py-0.5" style={{ fontSize: 11.5, background: "var(--bg-elevated)", color: "var(--ink-secondary)", boxShadow: "inset 0 0 0 0.5px var(--edge-strong)" }}>
            导入为可编辑表格
          </button>
        ) : null}
      </div>
      <div ref={win.ref} onScroll={win.onScroll} role="grid" className="relative min-h-0 flex-1 overflow-auto" style={{ fontSize: 12 }}>
        <div role="row" className="sticky top-0 z-10 flex items-center" style={{ height: ROW_HEIGHT, width, background: "var(--bg-panel)", borderBottom: "0.5px solid var(--edge-strong)", fontWeight: 550 }}>
          <span role="columnheader" className="shrink-0 text-right" style={{ width: 56, paddingRight: 10, color: "var(--ink-muted)" }}>#</span>
          {header.map((h, i) => (
            <span key={i} role="columnheader" className="shrink-0 truncate" style={{ ...cell, color: "var(--ink-secondary)" }}>{h}</span>
          ))}
        </div>
        <div style={{ position: "relative", height: win.totalHeight, width }}>{visible}</div>
      </div>
    </div>
  );
}
