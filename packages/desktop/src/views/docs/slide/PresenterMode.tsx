/**
 * Full-screen presentation: inert SVG slides with CSS transitions (off under prefers-reduced-motion), keyboard
 * navigation (→ ↓ Space PageDown / ← ↑ PageUp / Home End / digits + Enter / Esc), a thumbnail strip and a
 * presenter view (current + next slide, speaker notes, start / pause / reset timer).
 */
import type { SlideDeck } from "@3pace/canvas-core";
import { ChevronLeft, ChevronRight, LayoutGrid, MonitorSpeaker, Pause, Play, RotateCcw, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { SlideSvg } from "./SlideParts.tsx";
import { formatElapsed, initialPresenter, presenterKey, timerElapsed, timerPause, timerReset, timerStart, transitionStyle, type PresenterTimer } from "./presenter.ts";

const KEYFRAMES = `
@keyframes tp-slide-fade { from { opacity: 0 } to { opacity: 1 } }
@keyframes tp-slide-push { from { opacity: 0; transform: translate3d(6%, 0, 0) } to { opacity: 1; transform: none } }
@media (prefers-reduced-motion: reduce) { [data-presenter] [data-present-slide] { animation: none !important } }
`;

function usePrefersReducedMotion(): boolean {
  const q = typeof window !== "undefined" && window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
  const [v, setV] = useState(q?.matches ?? false);
  useEffect(() => {
    if (!q) return;
    const on = () => setV(q.matches);
    q.addEventListener?.("change", on);
    return () => q.removeEventListener?.("change", on);
  }, [q]);
  return v;
}

export function PresenterMode({ deck, order, start, onExit }: { deck: SlideDeck; order: string[]; start: number; onExit: (index: number) => void }) {
  const [nav, setNav] = useState(() => initialPresenter(order.length, start));
  const [view, setView] = useState<"audience" | "presenter">("audience");
  const [strip, setStrip] = useState(false);
  const [timer, setTimer] = useState<PresenterTimer>(() => timerStart(timerReset(), Date.now()));
  const [now, setNow] = useState(() => Date.now());
  const rootRef = useRef<HTMLDivElement | null>(null);
  const reduced = usePrefersReducedMotion();
  const navRef = useRef(nav);
  navRef.current = nav;
  const exitRef = useRef(onExit);
  exitRef.current = onExit;

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(id);
  }, []);

  // real fullscreen when the platform allows it (Esc leaving fullscreen also leaves the presentation)
  useEffect(() => {
    const el = rootRef.current;
    el?.focus();
    let entered = false;
    try {
      const p = el?.requestFullscreen?.();
      if (p) p.then(() => (entered = true)).catch(() => {});
    } catch {
      /* not allowed here */
    }
    const onFs = () => {
      if (entered && !document.fullscreenElement) exitRef.current(navRef.current.index);
    };
    document.addEventListener("fullscreenchange", onFs);
    return () => {
      document.removeEventListener("fullscreenchange", onFs);
      if (document.fullscreenElement) void document.exitFullscreen?.().catch(() => {});
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const r = presenterKey(navRef.current, e);
      if (!r.handled) return;
      e.preventDefault();
      e.stopPropagation();
      if (r.state.exited) return exitRef.current(r.state.index);
      setNav(r.state);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const go = (i: number) => setNav((s) => ({ ...s, index: Math.max(0, Math.min(s.count - 1, i)), typed: "" }));
  const id = order[nav.index]!;
  const nextId = order[nav.index + 1] ?? null;
  const meta = deck.slides.get(id);
  const anim = transitionStyle(meta?.transition.kind ?? "none", meta?.transition.ms ?? 0, reduced);
  const aspect = deck.deck.aspect === "4:3" ? 4 / 3 : 16 / 9;
  const running = timer.since !== null;
  const elapsed = formatElapsed(timerElapsed(timer, now));

  const slide = (
    <div key={`${id}:${nav.index}`} data-present-slide={id} data-index={nav.index} className="h-full w-full" style={anim}>
      <SlideSvg deck={deck} pageId={id} label={`第 ${nav.index + 1} 页`} className="h-full w-full" />
    </div>
  );

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      data-presenter={view}
      role="dialog"
      aria-modal="true"
      aria-label="演示"
      className="fixed inset-0 z-[100] flex flex-col outline-none"
      style={{ background: view === "audience" ? "#0d0d0d" : "var(--bg-canvas)", color: view === "audience" ? "#f2f2f2" : "var(--ink-primary)" }}
    >
      <style>{KEYFRAMES}</style>
      {view === "audience" ? (
        <div className="flex min-h-0 flex-1 items-center justify-center" onClick={() => go(nav.index + 1)}>
          <div style={{ width: `min(100vw, calc((100vh - 48px) * ${aspect}))`, aspectRatio: String(aspect) }}>{slide}</div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 gap-4 overflow-y-auto p-4 max-[720px]:flex-col" data-presenter-view>
          <div className="flex min-w-0 flex-[3] flex-col gap-2 max-[720px]:flex-none">
            <Caption>
              当前 · <span className="tp-tabular">{nav.index + 1}</span>
            </Caption>
            <div className="w-full" style={{ aspectRatio: String(aspect), boxShadow: "0 0 0 0.5px var(--edge-strong)" }}>
              {slide}
            </div>
          </div>
          <div className="flex min-w-0 flex-[2] flex-col gap-3 max-[720px]:flex-none">
            <Caption>下一页</Caption>
            <div data-present-next={nextId ?? ""} style={{ aspectRatio: String(aspect), boxShadow: "0 0 0 0.5px var(--edge-strong)", background: "var(--bg-subtle)" }}>
              {nextId ? (
                <SlideSvg deck={deck} pageId={nextId} className="h-full w-full" />
              ) : (
                <div className="flex h-full items-center justify-center text-[12px]" style={{ color: "var(--ink-muted)" }}>
                  已是最后一页
                </div>
              )}
            </div>
            <div className="flex items-center gap-2" aria-label="计时器">
              <span data-presenter-timer className="tp-tabular text-[28px] font-medium leading-none" style={{ letterSpacing: "-0.02em" }}>
                {elapsed}
              </span>
              <IconBtn label={running ? "暂停计时" : "开始计时"} onClick={() => setTimer((t) => (running ? timerPause(t, Date.now()) : timerStart(t, Date.now())))}>
                {running ? <Pause size={14} /> : <Play size={14} />}
              </IconBtn>
              <IconBtn label="重置计时" onClick={() => setTimer(timerReset())}>
                <RotateCcw size={14} />
              </IconBtn>
            </div>
            <Caption>演讲者备注</Caption>
            <div data-presenter-notes className="min-h-[96px] flex-1 overflow-y-auto whitespace-pre-wrap text-[15px] leading-[1.6]" style={{ color: "var(--ink-secondary)" }}>
              {meta?.notes || <span style={{ color: "var(--ink-muted)" }}>这一页没有备注</span>}
            </div>
          </div>
        </div>
      )}
      {strip ? (
        <div role="listbox" aria-label="幻灯片缩略图" className="flex h-[84px] shrink-0 gap-2 overflow-x-auto px-3 py-2" style={{ background: "rgba(13,13,13,0.86)" }}>
          {order.map((sid, i) => (
            <button
              key={sid}
              type="button"
              role="option"
              aria-selected={i === nav.index}
              aria-label={`跳到第 ${i + 1} 页`}
              onClick={() => go(i)}
              className="h-full shrink-0 overflow-hidden rounded-[4px] border-0 p-0"
              style={{ aspectRatio: String(aspect), boxShadow: i === nav.index ? "0 0 0 1.5px #f2f2f2" : "0 0 0 0.5px rgba(242,242,242,0.25)" }}
            >
              <SlideSvg deck={deck} pageId={sid} className="pointer-events-none h-full w-full" />
            </button>
          ))}
        </div>
      ) : null}
      <footer className="flex h-12 shrink-0 items-center gap-1 px-3" style={{ background: view === "audience" ? "#0d0d0d" : "var(--bg-panel)", borderTop: view === "audience" ? "0" : "0.5px solid var(--edge-hairline)", color: view === "audience" ? "#c4c4c4" : "var(--ink-secondary)" }}>
        <IconBtn label="上一页" onClick={() => go(nav.index - 1)} disabled={nav.index === 0}>
          <ChevronLeft size={16} />
        </IconBtn>
        <span data-presenter-page className="tp-tabular px-1 text-[12px]">
          {nav.typed ? `→ ${nav.typed}` : `${nav.index + 1} / ${order.length}`}
        </span>
        <IconBtn label="下一页" onClick={() => go(nav.index + 1)} disabled={nav.index >= order.length - 1}>
          <ChevronRight size={16} />
        </IconBtn>
        <span className="tp-tabular ml-2 text-[12px]" aria-hidden>
          {view === "audience" ? elapsed : ""}
        </span>
        <div className="ml-auto flex items-center gap-1">
          <IconBtn label="缩略图" active={strip} onClick={() => setStrip((v) => !v)}>
            <LayoutGrid size={14} />
          </IconBtn>
          <IconBtn label="演讲者视图" active={view === "presenter"} onClick={() => setView((v) => (v === "audience" ? "presenter" : "audience"))}>
            <MonitorSpeaker size={14} />
          </IconBtn>
          <IconBtn label="退出演示" onClick={() => onExit(nav.index)}>
            <X size={14} />
          </IconBtn>
        </div>
      </footer>
    </div>
  );
}

function Caption({ children }: { children: ReactNode }) {
  return (
    <div className="shrink-0 text-[11px] font-medium" style={{ color: "var(--ink-tertiary)" }}>
      {children}
    </div>
  );
}

function IconBtn({ label, onClick, children, disabled, active }: { label: string; onClick: () => void; children: ReactNode; disabled?: boolean; active?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className="tp-press flex h-8 w-8 items-center justify-center rounded-[8px] border-0 disabled:opacity-35"
      style={{ background: active ? "rgba(127,127,127,0.22)" : "transparent", color: "inherit" }}
    >
      {children}
    </button>
  );
}
