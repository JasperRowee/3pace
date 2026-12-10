/** Real waveform of a clip's source range, drawn from server-computed peaks (max-abs per bucket). */
import { useEffect, useRef } from "react";

export function MediaWaveform({
  peaks,
  inMs,
  outMs,
  width,
  height,
  color = "rgba(242,242,242,0.55)",
}: {
  peaks: { peaksPerSecond: number; values: ArrayLike<number> } | null;
  inMs: number;
  outMs: number;
  width: number;
  height: number;
  color?: string;
}) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !peaks || width <= 0) return;
    const ctx = canvas.getContext?.("2d");
    if (!ctx) return;
    const dpr = typeof window !== "undefined" ? Math.min(2, window.devicePixelRatio || 1) : 1;
    const w = Math.min(16_000, Math.max(1, Math.round(width)));
    canvas.width = w * dpr;
    canvas.height = height * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, height);
    ctx.fillStyle = color;
    const pps = peaks.peaksPerSecond;
    const first = (inMs / 1000) * pps;
    const perPx = (((outMs - inMs) / 1000) * pps) / w;
    const mid = height / 2;
    for (let x = 0; x < w; x++) {
      const a = Math.floor(first + x * perPx);
      const b = Math.max(a + 1, Math.floor(first + (x + 1) * perPx));
      let v = 0;
      for (let i = a; i < b && i < peaks.values.length; i++) v = Math.max(v, peaks.values[i] ?? 0);
      const h = Math.max(0.5, v * (height - 2));
      ctx.fillRect(x, mid - h / 2, 1, h);
    }
  }, [peaks, inMs, outMs, width, height, color]);
  return <canvas ref={ref} aria-hidden className="pointer-events-none absolute inset-0 h-full w-full" style={{ width, height }} />;
}
