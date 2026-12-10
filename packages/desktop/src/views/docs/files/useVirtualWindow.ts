/** Track 9: fixed-row-height windowing shared by the list view and the streaming previews. */
import { useCallback, useEffect, useRef, useState } from "react";

export function useVirtualWindow(count: number, rowHeight: number, opts: { overscan?: number; fallbackHeight?: number } = {}) {
  const overscan = opts.overscan ?? 8;
  const fallback = opts.fallbackHeight ?? 640;
  const ref = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(fallback);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setHeight(el.clientHeight > 0 ? el.clientHeight : fallback);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [fallback]);

  const onScroll = useCallback(() => {
    const el = ref.current;
    if (el) setScrollTop(el.scrollTop);
  }, []);

  const start = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
  const end = Math.min(count, Math.ceil((scrollTop + height) / rowHeight) + overscan);

  const scrollToIndex = useCallback(
    (index: number) => {
      const el = ref.current;
      if (!el) return;
      const top = index * rowHeight;
      const viewH = el.clientHeight > 0 ? el.clientHeight : fallback;
      if (top < el.scrollTop) el.scrollTop = top;
      else if (top + rowHeight > el.scrollTop + viewH) el.scrollTop = top + rowHeight - viewH;
      setScrollTop(el.scrollTop);
    },
    [rowHeight, fallback],
  );

  return { ref, onScroll, start, end, totalHeight: count * rowHeight, scrollToIndex };
}
