/**
 * Track 9: virtual streaming viewer for huge text / log / JSONL files. Reads through HTTP Range in 256 KB chunks,
 * indexes lines lazily as the user scrolls and keeps at most 8 chunks (2 MB) in memory.
 */
import { Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { fetchByteRange, fetchContentLength } from "../fileCenterApi";
import { RangeTextReader } from "../rangeReader";
import { useVirtualWindow } from "../useVirtualWindow";

const LINE_HEIGHT = 20;

export function LargeTextViewer({ url, sizeBytes, viewportHeightFallback }: { url: string; sizeBytes?: number | null; viewportHeightFallback?: number }) {
  const readerRef = useRef<RangeTextReader | null>(null);
  const [lineCount, setLineCount] = useState(0);
  const [fully, setFully] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [lines, setLines] = useState<{ start: number; text: string[] }>({ start: 0, text: [] });
  const win = useVirtualWindow(lineCount, LINE_HEIGHT, { fallbackHeight: viewportHeightFallback, overscan: 20 });

  useEffect(() => {
    const ctrl = new AbortController();
    readerRef.current = null;
    setReady(false);
    setError(null);
    setLineCount(0);
    setLines({ start: 0, text: [] });
    void (async () => {
      try {
        const total = typeof sizeBytes === "number" && sizeBytes >= 0 ? sizeBytes : await fetchContentLength(url, ctrl.signal);
        if (total === null) throw new Error("无法读取文件（服务端未返回文件大小）");
        const reader = new RangeTextReader({ fetchRange: (s, e) => fetchByteRange(url, s, e, ctrl.signal), totalBytes: total });
        await reader.indexUntil(200);
        if (ctrl.signal.aborted) return;
        readerRef.current = reader;
        setLineCount(reader.lineCount);
        setFully(reader.fullyIndexed);
        setReady(true);
      } catch (err) {
        if (!ctrl.signal.aborted) setError(err instanceof Error ? err.message : "读取失败");
      }
    })();
    return () => ctrl.abort();
  }, [url, sizeBytes]);

  const { start, end } = win;
  useEffect(() => {
    const reader = readerRef.current;
    if (!reader || !ready) return;
    let cancelled = false;
    void (async () => {
      try {
        if (!reader.fullyIndexed && end + 200 > reader.lineCount) await reader.indexUntil(end + 400);
        const text = await reader.getLines(start, end - start);
        if (cancelled) return;
        setLines({ start, text });
        setLineCount(reader.lineCount);
        setFully(reader.fullyIndexed);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "读取失败");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [start, end, ready]);

  if (error) {
    return (
      <div data-preview-error className="p-4" style={{ fontSize: 12.5, color: "var(--status-danger)" }}>
        {error}
      </div>
    );
  }
  const gutter = Math.max(3, String(lineCount).length) * 8 + 16;
  const rendered = [];
  for (let i = 0; i < lines.text.length; i += 1) {
    const n = lines.start + i;
    rendered.push(
      <div key={n} data-text-line={n} className="absolute left-0 flex whitespace-pre" style={{ top: n * LINE_HEIGHT, height: LINE_HEIGHT, lineHeight: `${LINE_HEIGHT}px` }}>
        <span className="tp-tabular shrink-0 select-none pr-3 text-right" style={{ width: gutter, color: "var(--ink-muted)" }}>
          {n + 1}
        </span>
        <span style={{ color: "var(--ink-primary)" }}>{lines.text[i]}</span>
      </div>,
    );
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 px-3" style={{ height: 28, borderBottom: "0.5px solid var(--edge-hairline)", fontSize: 11.5, color: "var(--ink-muted)" }}>
        {!ready ? <Loader2 size={12} className="animate-spin" /> : null}
        <span className="tp-tabular">{ready ? `${fully ? "" : "已索引 "}${lineCount.toLocaleString()} 行${fully ? "" : "…"}` : "正在读取…"}</span>
        <span>· 分段流式读取</span>
      </div>
      <div ref={win.ref} onScroll={win.onScroll} className="relative min-h-0 flex-1 overflow-auto font-mono-code" style={{ fontSize: 12 }}>
        <div style={{ position: "relative", height: win.totalHeight, minWidth: "100%" }}>{rendered}</div>
      </div>
    </div>
  );
}
