/**
 * Right inspector for a slide doc: slide layout / transition / background, deck aspect / theme; when canvas
 * elements are selected the design Inspector (geometry, fills, text …) follows below. Toggles with the AI panel.
 */
import { SLIDE_ASPECTS, SLIDE_BGS, SLIDE_LAYOUTS, SLIDE_LIMITS, SLIDE_THEMES, SLIDE_TRANSITIONS, type DesignOp, type SlideBg, type SlideDeck, type SlideOp, type SlideTransitionKind } from "@3pace/canvas-core";
import type { OpsMeta } from "@3pace/canvas-core/render";
import type { ReactNode } from "react";
import { Inspector } from "../design/Inspector.tsx";
import { LAYOUT_LABEL } from "./SlideThumbRail.tsx";

/** a transition picked from "none" (ms 0) gets a visible default */
export const DEFAULT_TRANSITION_MS = 400;
const TRANSITION_LABEL: Record<SlideTransitionKind, string> = { none: "无", fade: "淡入", push: "推入", dissolve: "溶解" };
const BG_LABEL: Record<SlideBg, string> = { paper: "纸白", ink: "墨黑", subtle: "浅灰" };
const THEME_LABEL = { "mono-light": "单色浅", "mono-dark": "单色深" } as const;

export function SlideInspector({ deck, pageId, selection, readOnly, fonts, onSlideOps, onSceneOps }: { deck: SlideDeck; pageId: string; selection: string[]; readOnly: boolean; fonts: readonly string[]; onSlideOps: (ops: SlideOp[], label: string, mergeKey?: string) => void; onSceneOps: (ops: DesignOp[], meta: OpsMeta) => void }) {
  const meta = deck.slides.get(pageId);
  if (!meta) return null;
  const nodes = selection.filter((id) => deck.scene.nodes.get(id)?.type !== "frame" && deck.scene.nodes.has(id));
  return (
    <div className="flex flex-col" data-slide-inspector>
      <Section title="版式">
        <Segmented
          value={meta.layout}
          options={SLIDE_LAYOUTS.map((l) => [l, LAYOUT_LABEL[l]] as const)}
          disabled={readOnly}
          onChange={(layout) => onSlideOps([{ op: "apply_layout", id: pageId, layout }], "套用版式")}
          wrap
        />
      </Section>
      <Section title="切换动画">
        <Segmented value={meta.transition.kind} options={SLIDE_TRANSITIONS.map((t) => [t, TRANSITION_LABEL[t]] as const)} disabled={readOnly} onChange={(kind) => onSlideOps([{ op: "set_slide_meta", id: pageId, transition: { kind, ms: kind === "none" ? meta.transition.ms : meta.transition.ms || DEFAULT_TRANSITION_MS } }], "切换动画")} />
        {meta.transition.kind !== "none" ? (
          <label className="mt-2 flex items-center gap-2 text-[11px]" style={{ color: "var(--ink-tertiary)" }}>
            时长
            <input
              type="range"
              aria-label="切换时长"
              min={100}
              max={SLIDE_LIMITS.maxTransitionMs}
              step={50}
              value={meta.transition.ms}
              disabled={readOnly}
              onChange={(e) => onSlideOps([{ op: "set_slide_meta", id: pageId, transition: { kind: meta.transition.kind, ms: Number(e.target.value) } }], "切换时长", `ms:${pageId}`)}
              onPointerUp={() => onSlideOps([], "")}
              className="min-w-0 flex-1 accent-[var(--ink-primary)]"
            />
            <span className="tp-tabular w-12 text-right" style={{ color: "var(--ink-secondary)" }}>
              {meta.transition.ms}ms
            </span>
          </label>
        ) : null}
      </Section>
      <Section title="背景">
        <Segmented value={meta.bg} options={SLIDE_BGS.map((b) => [b, BG_LABEL[b]] as const)} disabled={readOnly} onChange={(bg) => onSlideOps([{ op: "set_slide_meta", id: pageId, bg }], "背景")} />
      </Section>
      <Section title="演示文稿">
        <div className="flex flex-col gap-2">
          <Segmented value={deck.deck.aspect} options={SLIDE_ASPECTS.map((a) => [a, a] as const)} disabled={readOnly} onChange={(aspect) => onSlideOps([{ op: "set_deck", aspect }], "画幅")} />
          <Segmented value={deck.deck.theme} options={SLIDE_THEMES.map((t) => [t, THEME_LABEL[t]] as const)} disabled={readOnly} onChange={(theme) => onSlideOps([{ op: "set_deck", theme }], "主题")} />
        </div>
      </Section>
      {nodes.length ? (
        <div style={{ borderTop: "0.5px solid var(--edge-hairline)" }}>
          <Inspector scene={deck.scene} selection={nodes} onOps={(ops, m) => onSceneOps(ops, m)} readOnly={readOnly} fonts={fonts} onExport={() => {}} />
        </div>
      ) : null}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="px-3 py-3" style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}>
      <h3 className="m-0 mb-2 text-[11px] font-medium" style={{ color: "var(--ink-tertiary)" }}>
        {title}
      </h3>
      {children}
    </section>
  );
}

function Segmented<T extends string>({ value, options, disabled, onChange, wrap }: { value: T; options: ReadonlyArray<readonly [T, string]>; disabled: boolean; onChange: (v: T) => void; wrap?: boolean }) {
  return (
    <div role="radiogroup" className={`flex gap-1 ${wrap ? "flex-wrap" : ""}`}>
      {options.map(([v, label]) => {
        const on = v === value;
        return (
          <button
            key={v}
            type="button"
            role="radio"
            aria-checked={on}
            disabled={disabled}
            onClick={() => !on && onChange(v)}
            className="tp-press h-7 rounded-[999px] px-2.5 text-[12px] disabled:opacity-50"
            style={{ background: on ? "var(--accent)" : "transparent", color: on ? "var(--accent-ink)" : "var(--ink-secondary)", border: on ? "0.5px solid var(--accent)" : "0.5px solid var(--edge-strong)" }}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}
