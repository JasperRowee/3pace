/**
 * Canvas preview of a scene's code-driven animation, sampled per frame from the same model the director render
 * compiles to libass (`sampleSceneAnimation`), so what you scrub here is what the rendered clip shows.
 */
import { normalizeSceneAnimation, sampleSceneAnimation, type MediaScene, type SampledLayer } from "@3pace/shared";
import { Pause, Play } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

export function drawSceneFrame(ctx: CanvasRenderingContext2D, layers: SampledLayer[], opts: { width: number; height: number; background?: string }): void {
  ctx.save();
  ctx.fillStyle = opts.background ?? "#000000";
  ctx.fillRect(0, 0, opts.width, opts.height);
  for (const l of layers) {
    if (l.opacity <= 0) continue;
    ctx.save();
    ctx.globalAlpha = l.opacity;
    ctx.translate(l.x, l.y);
    ctx.rotate((l.rotate * Math.PI) / 180);
    ctx.scale(l.scale, l.scale);
    ctx.fillStyle = l.fill;
    if (l.kind === "text") {
      ctx.font = `600 ${l.fontSize}px "PingFang SC", system-ui, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(l.text, 0, 0);
    } else if (l.kind === "rect") ctx.fillRect(-l.w / 2, -l.h / 2, l.w, l.h);
    else {
      ctx.beginPath();
      ctx.ellipse(0, 0, l.w / 2, l.h / 2, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
  ctx.restore();
}

export function SceneAnimationPreview({ scene, width, height }: { scene: MediaScene; width: number; height: number }) {
  const anim = useMemo(() => (scene.animation ? normalizeSceneAnimation(scene.animation) : null), [scene.animation]);
  const durationMs = anim?.durationMs ?? Math.max(500, Math.round((Number(scene.durationSec) || 3) * 1000));
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const canvas = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    setT(0);
    setPlaying(false);
  }, [scene.id]);

  useEffect(() => {
    const ctx = canvas.current?.getContext?.("2d");
    if (!ctx) return;
    drawSceneFrame(ctx, anim ? sampleSceneAnimation(anim, t) : [], { width, height, background: anim?.background ?? (typeof scene.themeColor === "string" && /^#[0-9a-f]{6}$/i.test(scene.themeColor) ? scene.themeColor : "#000000") });
  }, [anim, t, width, height, scene.themeColor]);

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last: number | null = null;
    const tick = (now: number) => {
      const dt = last === null ? 0 : now - last;
      last = now;
      let ended = false;
      setT((cur) => {
        const next = cur + dt;
        if (next >= durationMs) ended = true;
        return Math.min(durationMs, next);
      });
      if (ended) setPlaying(false);
      else raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, durationMs]);

  return (
    <div className="flex flex-col gap-1.5">
      <canvas ref={canvas} data-testid="scene-anim-preview" data-scene-id={scene.id} width={width} height={height} className="w-full rounded-[8px] bg-black" style={{ aspectRatio: `${width} / ${height}` }} />
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-label={playing ? "暂停动画" : "播放动画"}
          disabled={!anim}
          onClick={() => {
            if (t >= durationMs) setT(0);
            setPlaying((p) => !p);
          }}
          className="tp-press grid h-6 w-6 shrink-0 place-items-center rounded-full text-[var(--m-ink-1)] hover:bg-[var(--m-raise)] disabled:opacity-40"
        >
          {playing ? <Pause size={12} /> : <Play size={12} />}
        </button>
        <input data-testid="scene-anim-scrub" type="range" min={0} max={durationMs} step={10} value={Math.round(t)} onChange={(e) => setT(Number(e.target.value))} aria-label="动画时间" className="min-w-0 flex-1 accent-[var(--m-ink-1)]" />
        <span className="tp-tabular w-12 shrink-0 text-right text-[10.5px] text-[var(--m-ink-3)]">{(t / 1000).toFixed(2)}s</span>
      </div>
      <p data-testid="scene-anim-layers" className="m-0 text-[11px] text-[var(--m-ink-3)]">
        {anim ? `${anim.layers.length} 层 · ${(durationMs / 1000).toFixed(1)}s · 出片时由 libass 按同一模型烧录` : "这个分镜还没有动画：选中后让 AI 写一段（标题飞入、字幕条、形状转场）"}
      </p>
    </div>
  );
}
