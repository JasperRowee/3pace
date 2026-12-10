/**
 * Right column (260px): properties of the selection. Every change is a `set_props` / `set_image_adjust` op through
 * the same command stack as canvas gestures; number fields commit on blur / Enter, sliders scrub as one undo step.
 */
import {
  childrenOf,
  isContainer,
  MASK_SHAPE_TYPES,
  topFrameOf,
  type DesignNode,
  type DesignOp,
  type DesignScene,
  type FramePreset,
  type ImageAdjust,
} from "@3pace/canvas-core";
import type { OpsMeta } from "@3pace/canvas-core/render";
import { AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignStartHorizontal, AlignStartVertical, Link2, Unlink2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { FontPicker } from "./FontPicker.tsx";
import { PANEL_INSPECTOR_WIDTH } from "./panelFit.ts";

export const INSPECTOR_WIDTH = PANEL_INSPECTOR_WIDTH;

export type ExportFormat = "png" | "webp" | "svg";

export interface InspectorProps {
  scene: DesignScene;
  selection: string[];
  onOps: (ops: DesignOp[], meta: OpsMeta) => void;
  readOnly: boolean;
  fonts: readonly string[];
  onExport: (format: ExportFormat, frameId: string | null) => void;
}

export const FRAME_PRESETS: Array<{ id: FramePreset; label: string; w?: number; h?: number }> = [
  { id: "free", label: "自由尺寸" },
  { id: "desktop-1440", label: "Desktop 1440", w: 1440, h: 900 },
  { id: "tablet-768", label: "Tablet 768", w: 768, h: 1024 },
  { id: "mobile-390", label: "Mobile 390", w: 390, h: 844 },
  { id: "slide-16x9", label: "Slide 16:9", w: 1920, h: 1080 },
  { id: "slide-4x3", label: "Slide 4:3", w: 1600, h: 1200 },
  { id: "a4", label: "A4", w: 794, h: 1123 },
];

const RADIUS_LABELS = ["左上", "右上", "右下", "左下"] as const;
const label = "text-[11px] font-medium";
const fieldStyle = { background: "var(--bg-subtle)", color: "var(--ink-primary)" } as const;

function Section({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="px-3 py-2.5" style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}>
      <div className="mb-2 flex items-center justify-between">
        <h3 className={`m-0 ${label}`} style={{ color: "var(--ink-tertiary)" }}>
          {title}
        </h3>
        {action}
      </div>
      {children}
    </section>
  );
}

/** Number field: commits on blur / Enter (one undo step), reverts on Escape; ignores IME composition. */
function Num({
  value,
  aria,
  prefix,
  min,
  max,
  step = 1,
  disabled,
  onCommit,
}: {
  value: number;
  aria: string;
  prefix?: string;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  onCommit: (v: number) => void;
}) {
  const shown = Math.round(value * 100) / 100;
  return (
    <label className="flex h-7 min-w-0 flex-1 items-center gap-1 rounded-[7px] px-2" style={fieldStyle}>
      {prefix ? (
        <span className="text-[11px] tp-tabular" style={{ color: "var(--ink-muted)" }}>
          {prefix}
        </span>
      ) : null}
      <input
        key={`${aria}:${shown}`}
        type="number"
        aria-label={aria}
        defaultValue={shown}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        onBlur={(e) => {
          const v = Number(e.currentTarget.value);
          if (Number.isFinite(v) && v !== shown) onCommit(min !== undefined || max !== undefined ? Math.min(max ?? Infinity, Math.max(min ?? -Infinity, v)) : v);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") {
            e.currentTarget.value = String(shown);
            e.currentTarget.blur();
          }
        }}
        className="tp-tabular h-full min-w-0 flex-1 border-0 bg-transparent p-0 text-[12px] outline-none"
        style={{ color: "var(--ink-primary)" }}
      />
    </label>
  );
}

function Slider({ value, aria, min, max, step, disabled, onScrub, onEnd }: { value: number; aria: string; min: number; max: number; step: number; disabled?: boolean; onScrub: (v: number) => void; onEnd: () => void }) {
  return (
    <div className="flex items-center gap-2">
      <span className="w-12 shrink-0 text-[11px]" style={{ color: "var(--ink-secondary)" }}>
        {aria}
      </span>
      <input
        type="range"
        aria-label={aria}
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(e) => onScrub(Number(e.currentTarget.value))}
        onPointerUp={onEnd}
        onKeyUp={onEnd}
        className="tp-range min-w-0 flex-1"
        style={{ accentColor: "var(--ink-primary)" }}
      />
      <span className="w-9 shrink-0 text-right text-[11px] tp-tabular" style={{ color: "var(--ink-tertiary)" }}>
        {Math.round(value * 100) / 100}
      </span>
    </div>
  );
}

function Color({ value, aria, disabled, onChange }: { value: string; aria: string; disabled?: boolean; onChange: (hex: string) => void }) {
  return (
    <label className="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-[7px] px-1.5" style={fieldStyle}>
      <input
        type="color"
        aria-label={aria}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.currentTarget.value.toLowerCase())}
        className="h-5 w-5 shrink-0 cursor-pointer rounded-[4px] border-0 bg-transparent p-0"
      />
      <span className="tp-tabular truncate text-[12px] uppercase" style={{ color: "var(--ink-secondary)" }}>
        {value.replace("#", "")}
      </span>
    </label>
  );
}

function IconBtn({ aria, onClick, disabled, children }: { aria: string; onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <button type="button" aria-label={aria} title={aria} disabled={disabled} onClick={onClick} className="tp-press flex h-7 w-7 items-center justify-center rounded-[7px] border-0 bg-transparent p-0" style={{ color: "var(--ink-secondary)" }}>
      {children}
    </button>
  );
}

const DEFAULT_ADJUST: ImageAdjust = { brightness: 0, contrast: 0, saturation: 0, blur: 0 };

export function Inspector({ scene, selection, onOps, readOnly, fonts, onExport }: InspectorProps) {
  const nodes = selection.map((id) => scene.nodes.get(id)).filter((n): n is DesignNode => !!n);
  const [linkRadius, setLinkRadius] = useState(false);
  const set = (n: DesignNode, props: Record<string, unknown>, lbl: string, mergeKey?: string) =>
    onOps([{ op: "set_props", id: n.id, props }], { label: lbl, ...(mergeKey ? { mergeKey } : {}) });
  const ro = readOnly;
  const exportFrame = nodes[0] ? topFrameOf(scene, nodes[0].id) : null;

  const exportSection = (
    <Section title="导出">
      <div className="flex gap-1.5">
        {(["png", "webp", "svg"] as const).map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => onExport(f, exportFrame)}
            className="tp-press h-7 flex-1 rounded-[999px] text-[11px] font-medium uppercase"
            style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-strong)", color: "var(--ink-primary)" }}
          >
            {f}
          </button>
        ))}
      </div>
      <p className="m-0 mt-1.5 text-[11px]" style={{ color: "var(--ink-muted)" }}>
        {exportFrame ? "导出所选画板（无损）" : "导出当前页面"}
      </p>
    </Section>
  );

  let body: ReactNode;
  if (nodes.length === 0) {
    body = (
      <>
        <p className="m-0 px-3 py-4 text-[12px]" style={{ color: "var(--ink-muted)" }}>
          选择图层以编辑属性
        </p>
        {exportSection}
      </>
    );
  } else if (nodes.length > 1) {
    const align = (mode: "l" | "c" | "r" | "t" | "m" | "b") => {
      const xs = nodes.map((n) => [n.x, n.x + n.w] as const);
      const ys = nodes.map((n) => [n.y, n.y + n.h] as const);
      const x0 = Math.min(...xs.map((v) => v[0]));
      const x1 = Math.max(...xs.map((v) => v[1]));
      const y0 = Math.min(...ys.map((v) => v[0]));
      const y1 = Math.max(...ys.map((v) => v[1]));
      const ops: DesignOp[] = nodes
        .filter((n) => !n.locked)
        .map((n) => {
          const p: Record<string, number> =
            mode === "l" ? { x: x0 } : mode === "r" ? { x: x1 - n.w } : mode === "c" ? { x: (x0 + x1) / 2 - n.w / 2 } : mode === "t" ? { y: y0 } : mode === "b" ? { y: y1 - n.h } : { y: (y0 + y1) / 2 - n.h / 2 };
          return { op: "set_props", id: n.id, props: p };
        });
      onOps(ops, { label: "对齐", select: selection });
    };
    body = (
      <>
        <Section title={`已选 ${nodes.length} 个图层`}>
          <div className="flex justify-between">
            <IconBtn aria="左对齐" disabled={ro} onClick={() => align("l")}><AlignStartVertical size={14} /></IconBtn>
            <IconBtn aria="水平居中" disabled={ro} onClick={() => align("c")}><AlignCenterVertical size={14} /></IconBtn>
            <IconBtn aria="右对齐" disabled={ro} onClick={() => align("r")}><AlignEndVertical size={14} /></IconBtn>
            <IconBtn aria="顶对齐" disabled={ro} onClick={() => align("t")}><AlignStartHorizontal size={14} /></IconBtn>
            <IconBtn aria="垂直居中" disabled={ro} onClick={() => align("m")}><AlignCenterHorizontal size={14} /></IconBtn>
            <IconBtn aria="底对齐" disabled={ro} onClick={() => align("b")}><AlignEndHorizontal size={14} /></IconBtn>
          </div>
        </Section>
        {exportSection}
      </>
    );
  } else {
    const n = nodes[0]!;
    const locked = ro || n.locked;
    const fill = n.fills[n.fills.length - 1];
    const maskCandidates = isContainer(n) ? childrenOf(scene, n.id).filter((c) => MASK_SHAPE_TYPES.has(c.type)) : [];
    body = (
      <>
        <Section title={n.type === "frame" ? "画板" : "图层"}>
          <input
            key={`name:${n.id}:${n.name}`}
            aria-label="图层名称"
            defaultValue={n.name}
            maxLength={200}
            disabled={ro}
            onBlur={(e) => {
              const v = e.currentTarget.value.trim();
              if (v && v !== n.name) set(n, { name: v }, "重命名");
            }}
            onKeyDown={(e) => {
              if (!e.nativeEvent.isComposing && e.key === "Enter") e.currentTarget.blur();
            }}
            className="h-7 w-full rounded-[7px] border-0 px-2 text-[12px] outline-none"
            style={fieldStyle}
          />
          {n.type === "frame" ? (
            <div className="mt-1.5 flex items-center gap-1.5">
              <select
                aria-label="画板预设"
                value={n.preset}
                disabled={locked}
                onChange={(e) => {
                  const p = FRAME_PRESETS.find((x) => x.id === e.currentTarget.value);
                  if (p) set(n, { preset: p.id, ...(p.w && p.h ? { w: p.w, h: p.h } : {}) }, "画板预设");
                }}
                className="h-7 min-w-0 flex-1 rounded-[7px] border-0 px-1.5 text-[12px] outline-none"
                style={fieldStyle}
              >
                {FRAME_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
              <label className="flex items-center gap-1 text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                <input type="checkbox" checked={n.clip} disabled={locked} onChange={(e) => set(n, { clip: e.currentTarget.checked }, "裁剪内容")} style={{ accentColor: "var(--ink-primary)" }} />
                裁剪
              </label>
            </div>
          ) : null}
        </Section>

        <Section title="位置与尺寸">
          <div className="grid grid-cols-2 gap-1.5">
            <Num aria="X" prefix="X" value={n.x} disabled={locked} onCommit={(v) => set(n, { x: v }, "位置")} />
            <Num aria="Y" prefix="Y" value={n.y} disabled={locked} onCommit={(v) => set(n, { y: v }, "位置")} />
            <Num aria="宽" prefix="W" value={n.w} min={1} disabled={locked} onCommit={(v) => set(n, { w: v }, "尺寸")} />
            <Num aria="高" prefix="H" value={n.h} min={1} disabled={locked} onCommit={(v) => set(n, { h: v }, "尺寸")} />
            <Num aria="旋转" prefix="°" value={n.rotation} min={-360} max={360} disabled={locked} onCommit={(v) => set(n, { rotation: v }, "旋转")} />
            <Num aria="不透明度" prefix="%" value={n.opacity * 100} min={0} max={100} disabled={locked} onCommit={(v) => set(n, { opacity: v / 100 }, "不透明度")} />
          </div>
        </Section>

        {n.type === "rect" || n.type === "frame" ? (
          <Section
            title="圆角"
            action={
              <button type="button" aria-label={linkRadius ? "分别设置四角" : "统一四角"} onClick={() => setLinkRadius((v) => !v)} className="flex h-5 w-5 items-center justify-center border-0 bg-transparent p-0" style={{ color: "var(--ink-tertiary)" }}>
                {linkRadius ? <Link2 size={12} /> : <Unlink2 size={12} />}
              </button>
            }
          >
            <div className="grid grid-cols-2 gap-1.5">
              {RADIUS_LABELS.map((k, i) => (
                <Num
                  key={k}
                  aria={`圆角 ${k}`}
                  prefix={["↖", "↗", "↘", "↙"][i]}
                  value={n.radius[i]!}
                  min={0}
                  disabled={locked}
                  onCommit={(v) => {
                    const next = linkRadius ? [v, v, v, v] : n.radius.map((r, j) => (j === i ? v : r));
                    set(n, { radius: next }, "圆角");
                  }}
                />
              ))}
            </div>
          </Section>
        ) : null}

        {n.type === "text" ? (
          <Section title="文字">
            <div className="flex flex-col gap-1.5">
              <FontPicker value={n.fontFamily} fonts={fonts.length ? fonts : [n.fontFamily]} disabled={locked} onChange={(f) => set(n, { fontFamily: f }, "字体")} />
              <div className="grid grid-cols-2 gap-1.5">
                <Num aria="字号" prefix="Aa" value={n.fontSize} min={1} max={2000} disabled={locked} onCommit={(v) => set(n, { fontSize: v }, "字号")} />
                <select aria-label="字重" value={n.fontWeight} disabled={locked} onChange={(e) => set(n, { fontWeight: Number(e.currentTarget.value) }, "字重")} className="h-7 rounded-[7px] border-0 px-1.5 text-[12px] outline-none" style={fieldStyle}>
                  {[100, 200, 300, 400, 500, 600, 700, 800, 900].map((w) => (
                    <option key={w} value={w}>
                      {w}
                    </option>
                  ))}
                </select>
                <Num aria="行高" prefix="↕" value={n.lineHeight} step={0.05} min={0.5} max={4} disabled={locked} onCommit={(v) => set(n, { lineHeight: v }, "行高")} />
                <Num aria="字距" prefix="↔" value={n.letterSpacing} step={0.1} disabled={locked} onCommit={(v) => set(n, { letterSpacing: v }, "字距")} />
              </div>
              <div className="flex gap-1" role="radiogroup" aria-label="对齐">
                {(["left", "center", "right"] as const).map((a) => (
                  <button
                    key={a}
                    type="button"
                    role="radio"
                    aria-checked={n.align === a}
                    disabled={locked}
                    onClick={() => set(n, { align: a }, "对齐")}
                    className="h-7 flex-1 rounded-[7px] border-0 text-[11px]"
                    style={{ background: n.align === a ? "var(--bg-raised)" : "var(--bg-subtle)", color: "var(--ink-primary)" }}
                  >
                    {a === "left" ? "左" : a === "center" ? "中" : "右"}
                  </button>
                ))}
                <button type="button" aria-pressed={n.italic} disabled={locked} onClick={() => set(n, { italic: !n.italic }, "斜体")} className="h-7 w-9 rounded-[7px] border-0 text-[12px] italic" style={{ background: n.italic ? "var(--bg-raised)" : "var(--bg-subtle)", color: "var(--ink-primary)" }}>
                  I
                </button>
              </div>
            </div>
          </Section>
        ) : null}

        {n.type === "image" ? (
          <Section
            title="调色"
            action={
              <button type="button" disabled={locked} onClick={() => onOps([{ op: "set_image_adjust", id: n.id, adjust: null }], { label: "重置调色" })} className="border-0 bg-transparent p-0 text-[11px]" style={{ color: "var(--ink-tertiary)" }}>
                重置
              </button>
            }
          >
            <div className="flex flex-col gap-1.5">
              {(
                [
                  ["brightness", "亮度", -1, 1, 0.01],
                  ["contrast", "对比度", -100, 100, 1],
                  ["saturation", "饱和度", -1, 1, 0.01],
                  ["blur", "模糊", 0, 40, 0.5],
                ] as const
              ).map(([k, name, min, max, step]) => {
                const adj = n.adjust ?? DEFAULT_ADJUST;
                return (
                  <Slider
                    key={k}
                    aria={name}
                    min={min}
                    max={max}
                    step={step}
                    value={adj[k]}
                    disabled={locked}
                    onScrub={(v) => onOps([{ op: "set_image_adjust", id: n.id, adjust: { ...adj, [k]: v } }], { label: name, mergeKey: `adjust:${n.id}:${k}` })}
                    onEnd={() => onOps([], { label: name, mergeKey: "__seal__" })}
                  />
                );
              })}
            </div>
          </Section>
        ) : null}

        {n.type === "mosaic" ? (
          <Section title="马赛克">
            <Num aria="像素块" prefix="▦" value={n.cell} min={2} max={128} disabled={locked} onCommit={(v) => set(n, { cell: Math.round(v) }, "像素块")} />
          </Section>
        ) : null}

        {n.type === "brush" ? (
          <Section title={n.role === "selection-mask" ? "画笔选区" : "画笔"}>
            <Num aria="笔刷粗细" prefix="⌀" value={n.width} min={1} max={200} disabled={locked} onCommit={(v) => set(n, { width: v }, "笔刷粗细")} />
            {n.role === "selection-mask" ? (
              <p className="m-0 mt-1.5 text-[11px]" style={{ color: "var(--ink-muted)" }}>
                选区不会被导出；发送给 AI 时作为区域描述。
              </p>
            ) : null}
          </Section>
        ) : null}

        {n.type !== "group" && n.type !== "image" && n.type !== "mosaic" && n.type !== "brush" ? (
          <Section
            title="填充"
            action={
              <button
                type="button"
                disabled={locked}
                onClick={() => set(n, { fills: fill ? [] : [{ type: "solid", color: "#d9d9d9", alpha: 1 }] }, fill ? "移除填充" : "添加填充")}
                className="border-0 bg-transparent p-0 text-[11px]"
                style={{ color: "var(--ink-tertiary)" }}
              >
                {fill ? "移除" : "添加"}
              </button>
            }
          >
            {fill ? (
              <div className="flex gap-1.5">
                <Color value={fill.color} aria="填充颜色" disabled={locked} onChange={(c) => set(n, { fills: [...n.fills.slice(0, -1), { ...fill, color: c }] }, "填充", `fill:${n.id}`)} />
                <div className="w-[72px]">
                  <Num aria="填充透明度" prefix="%" value={fill.alpha * 100} min={0} max={100} disabled={locked} onCommit={(v) => set(n, { fills: [...n.fills.slice(0, -1), { ...fill, alpha: v / 100 }] }, "填充")} />
                </div>
              </div>
            ) : null}
          </Section>
        ) : null}

        {n.type !== "group" && n.type !== "mosaic" ? (
          <Section
            title="描边"
            action={
              <button type="button" disabled={locked} onClick={() => set(n, { stroke: n.stroke ? null : { color: "#0d0d0d", width: 1, alpha: 1 } }, n.stroke ? "移除描边" : "添加描边")} className="border-0 bg-transparent p-0 text-[11px]" style={{ color: "var(--ink-tertiary)" }}>
                {n.stroke ? "移除" : "添加"}
              </button>
            }
          >
            {n.stroke ? (
              <div className="flex flex-col gap-1.5">
                <div className="flex gap-1.5">
                  <Color value={n.stroke.color} aria="描边颜色" disabled={locked} onChange={(c) => set(n, { stroke: { ...n.stroke!, color: c } }, "描边", `stroke:${n.id}`)} />
                  <div className="w-[72px]">
                    <Num aria="描边粗细" prefix="px" value={n.stroke.width} min={0} max={200} disabled={locked} onCommit={(v) => set(n, { stroke: { ...n.stroke!, width: v } }, "描边")} />
                  </div>
                </div>
                <label className="flex items-center gap-1.5 text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                  <input type="checkbox" checked={Boolean(n.stroke.dash?.length)} disabled={locked} onChange={(e) => set(n, { stroke: e.currentTarget.checked ? { ...n.stroke!, dash: [4, 4] } : { color: n.stroke!.color, width: n.stroke!.width, alpha: n.stroke!.alpha } }, "虚线")} style={{ accentColor: "var(--ink-primary)" }} />
                  虚线
                </label>
              </div>
            ) : null}
          </Section>
        ) : null}

        {n.type !== "mosaic" && n.type !== "brush" ? (
          <Section
            title="阴影"
            action={
              <button type="button" disabled={locked} onClick={() => set(n, { shadow: n.shadow ? null : { color: "#000000", alpha: 0.16, x: 0, y: 4, blur: 16 } }, n.shadow ? "移除阴影" : "添加阴影")} className="border-0 bg-transparent p-0 text-[11px]" style={{ color: "var(--ink-tertiary)" }}>
                {n.shadow ? "移除" : "添加"}
              </button>
            }
          >
            {n.shadow ? (
              <div className="grid grid-cols-2 gap-1.5">
                <Color value={n.shadow.color} aria="阴影颜色" disabled={locked} onChange={(c) => set(n, { shadow: { ...n.shadow!, color: c } }, "阴影", `shadow:${n.id}`)} />
                <Num aria="阴影透明度" prefix="%" value={n.shadow.alpha * 100} min={0} max={100} disabled={locked} onCommit={(v) => set(n, { shadow: { ...n.shadow!, alpha: v / 100 } }, "阴影")} />
                <Num aria="阴影 X" prefix="X" value={n.shadow.x} disabled={locked} onCommit={(v) => set(n, { shadow: { ...n.shadow!, x: v } }, "阴影")} />
                <Num aria="阴影 Y" prefix="Y" value={n.shadow.y} disabled={locked} onCommit={(v) => set(n, { shadow: { ...n.shadow!, y: v } }, "阴影")} />
                <Num aria="阴影模糊" prefix="B" value={n.shadow.blur} min={0} max={200} disabled={locked} onCommit={(v) => set(n, { shadow: { ...n.shadow!, blur: v } }, "阴影")} />
              </div>
            ) : null}
          </Section>
        ) : null}

        {isContainer(n) ? (
          <Section title="蒙版">
            <select
              aria-label="蒙版形状"
              value={n.maskId ?? ""}
              disabled={locked}
              onChange={(e) => set(n, { maskId: e.currentTarget.value || null }, e.currentTarget.value ? "设为蒙版" : "取消蒙版")}
              className="h-7 w-full rounded-[7px] border-0 px-1.5 text-[12px] outline-none"
              style={fieldStyle}
            >
              <option value="">无蒙版</option>
              {maskCandidates.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name || c.type}
                </option>
              ))}
            </select>
            {maskCandidates.length === 0 ? (
              <p className="m-0 mt-1.5 text-[11px]" style={{ color: "var(--ink-muted)" }}>
                在容器内放一个矩形 / 椭圆 / 路径作为蒙版形状。
              </p>
            ) : null}
          </Section>
        ) : null}

        {exportSection}
      </>
    );
  }

  return (
    <aside aria-label="属性" className="flex h-full min-h-0 shrink-0 flex-col overflow-y-auto" style={{ width: INSPECTOR_WIDTH, background: "var(--bg-panel)", borderLeft: "0.5px solid var(--edge-hairline)" }}>
      {body}
    </aside>
  );
}
