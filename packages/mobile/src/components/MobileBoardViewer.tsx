/**
 * Track 4 · mobile whiteboard: the board drawn as vector shapes (shared board model, same projection as desktop),
 * pinch zoom 0.25–4× / one-finger pan / double-tap fit, and light annotation — ink and short text — that is only
 * appended through the ACL-checked `/board/annotate` route (it can never edit or delete existing content).
 */
import {
  BOARD_CONTAINER_TYPES,
  BOARD_FONT_FAMILY,
  boardNodesToElements,
  renderableBoardElements,
  contentBounds,
  ghostMark,
  makeElement,
  measureText,
  type BoardElement,
  type BoardNode,
  type DocItem,
} from "@3pace/shared";
import { Maximize, PenLine, Type as TypeIcon } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { getAuthHeaders, type MobileApiClient } from "../api.ts";

/* ------------------------------------------------------------------ */
/* pure helpers                                                       */
/* ------------------------------------------------------------------ */

export const MIN_SCALE = 0.25;
export const MAX_SCALE = 4;
const clampScale = (s: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, s));

export interface Viewport {
  scale: number;
  tx: number;
  ty: number;
}
interface Pt {
  x: number;
  y: number;
}

export function fitViewport(b: { minX: number; minY: number; maxX: number; maxY: number } | null, screen: { width: number; height: number }, pad = 24): Viewport {
  if (!b || screen.width <= 0 || screen.height <= 0) return { scale: 1, tx: pad, ty: pad };
  const w = Math.max(1, b.maxX - b.minX);
  const h = Math.max(1, b.maxY - b.minY);
  const scale = clampScale(Math.min((screen.width - pad * 2) / w, (screen.height - pad * 2) / h, 1.5));
  return { scale, tx: screen.width / 2 - (b.minX + w / 2) * scale, ty: screen.height / 2 - (b.minY + h / 2) * scale };
}

/** Two-finger pinch: zoom by the finger distance ratio, keep the scene point under the start midpoint under the new midpoint. */
export function pinchViewport(start: Viewport, from: [Pt, Pt], to: [Pt, Pt]): Viewport {
  const dist = (p: [Pt, Pt]) => Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) || 1;
  const mid = (p: [Pt, Pt]) => ({ x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2 });
  const scale = clampScale(start.scale * (dist(to) / dist(from)));
  const m0 = mid(from);
  const m1 = mid(to);
  const sx = (m0.x - start.tx) / start.scale;
  const sy = (m0.y - start.ty) / start.scale;
  return { scale, tx: m1.x - sx * scale, ty: m1.y - sy * scale };
}

export type BoardSvgShape =
  | { kind: "rect" | "ellipse" | "diamond" | "frame"; id: string; x: number; y: number; w: number; h: number; fill: string; dashed: boolean; opacity: number; rounded: boolean }
  | { kind: "arrow" | "line"; id: string; points: Pt[]; dashed: boolean; opacity: number }
  | { kind: "path"; id: string; points: Pt[]; opacity: number }
  | { kind: "text"; id: string; x: number; y: number; w: number; text: string; size: number; align: "left" | "center" | "right"; opacity: number };

type BoxShape = Extract<BoardSvgShape, { w: number; h: number }>;

/** Canvas elements → SVG shape list (absolute scene coordinates, deleted elements skipped). */
export function boardSvgShapes(elements: readonly BoardElement[]): BoardSvgShape[] {
  const out: BoardSvgShape[] = [];
  for (const e of elements) {
    if (e.isDeleted) continue;
    const ghost = Boolean(ghostMark(e));
    const opacity = ghost ? 0.4 : Math.max(0.05, Math.min(1, (e.opacity ?? 100) / 100));
    const dashed = ghost || e.strokeStyle === "dashed" || e.strokeStyle === "dotted";
    if (BOARD_CONTAINER_TYPES.has(e.type)) {
      out.push({
        kind: e.type === "rectangle" ? "rect" : (e.type as "ellipse" | "diamond" | "frame"),
        id: e.id,
        x: e.x,
        y: e.y,
        w: e.width,
        h: e.height,
        fill: e.backgroundColor && e.backgroundColor !== "transparent" ? e.backgroundColor : "none",
        dashed,
        opacity,
        rounded: Boolean(e.roundness),
      });
    } else if (e.type === "arrow" || e.type === "line") {
      out.push({ kind: e.type, id: e.id, points: (e.points ?? []).map(([px, py]) => ({ x: e.x + px, y: e.y + py })), dashed, opacity });
    } else if (e.type === "freedraw") {
      out.push({ kind: "path", id: e.id, points: (e.points ?? []).map(([px, py]) => ({ x: e.x + px, y: e.y + py })), opacity });
    } else if (e.type === "text") {
      out.push({ kind: "text", id: e.id, x: e.x, y: e.y, w: e.width, text: e.text ?? "", size: e.fontSize ?? 16, align: e.textAlign ?? "left", opacity });
    }
  }
  return out;
}

const pathOf = (pts: Pt[]) => pts.map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" ");

function arrowHead(pts: Pt[]): string | null {
  if (pts.length < 2) return null;
  const a = pts[pts.length - 2]!;
  const b = pts[pts.length - 1]!;
  const ang = Math.atan2(b.y - a.y, b.x - a.x);
  const l = 10;
  const p1 = { x: b.x - l * Math.cos(ang - 0.45), y: b.y - l * Math.sin(ang - 0.45) };
  const p2 = { x: b.x - l * Math.cos(ang + 0.45), y: b.y - l * Math.sin(ang + 0.45) };
  return `M${p1.x.toFixed(1)} ${p1.y.toFixed(1)} L${b.x.toFixed(1)} ${b.y.toFixed(1)} L${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
}

const newId = (prefix: string) => `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

/** Thin a stroke to at most `max` points (keeps first and last). */
function thin(points: Pt[], max = 800): Pt[] {
  if (points.length <= max) return points;
  const step = (points.length - 1) / (max - 1);
  return Array.from({ length: max }, (_, i) => points[Math.round(i * step)]!);
}

export function inkElement(points: Pt[]): BoardElement {
  const pts = thin(points);
  const minX = Math.min(...pts.map((p) => p.x));
  const minY = Math.min(...pts.map((p) => p.y));
  const maxX = Math.max(...pts.map((p) => p.x));
  const maxY = Math.max(...pts.map((p) => p.y));
  return makeElement("freedraw", newId("ink"), {
    x: minX,
    y: minY,
    width: maxX - minX,
    height: maxY - minY,
    strokeWidth: 2,
    points: pts.map((p) => [p.x - minX, p.y - minY] as [number, number]),
    pressures: [],
    simulatePressure: true,
  });
}

export function textElement(at: Pt, text: string): BoardElement {
  const size = 20;
  const m = measureText(text, size);
  return makeElement("text", newId("note"), {
    x: at.x,
    y: at.y,
    width: m.width,
    height: m.height,
    text,
    originalText: text,
    fontSize: size,
    fontFamily: BOARD_FONT_FAMILY,
    textAlign: "left",
    verticalAlign: "top",
    containerId: null,
    lineHeight: 1.15,
    autoResize: true,
  });
}

/* ------------------------------------------------------------------ */
/* component                                                          */
/* ------------------------------------------------------------------ */

type Mode = "view" | "ink" | "text";

const toolStyle = (active: boolean): CSSProperties => ({
  minWidth: 44,
  minHeight: 44,
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  borderRadius: 999,
  border: "0.5px solid var(--m-border, var(--m-hairline))",
  background: active ? "var(--m-ink)" : "var(--m-surface)",
  color: active ? "var(--m-surface)" : "var(--m-ink)",
});

export function MobileBoardViewer({ doc, api, readOnly }: { doc: DocItem; api: MobileApiClient; readOnly: boolean }) {
  const [nodes, setNodes] = useState<BoardNode[] | null>(Array.isArray(doc.boardNodes) ? doc.boardNodes : null);
  const [added, setAdded] = useState<BoardElement[]>([]);
  const [mode, setMode] = useState<Mode>("view");
  const [vp, setVp] = useState<Viewport>({ scale: 1, tx: 24, ty: 24 });
  const [draft, setDraft] = useState<Pt[] | null>(null);
  const [textAt, setTextAt] = useState<Pt | null>(null);
  const [textValue, setTextValue] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const pointers = useRef(new Map<number, Pt>());
  const gesture = useRef<{ vp: Viewport; from: Pt[] } | null>(null);
  const lastTap = useRef(0);
  const fitted = useRef(false);
  /** the stroke being drawn (source of truth; `draft` state only renders it) */
  const stroke = useRef<Pt[] | null>(null);

  useEffect(() => {
    if (Array.isArray(doc.boardNodes)) {
      setNodes(doc.boardNodes);
      return;
    }
    let live = true;
    void api.fetchDoc(doc.id).then((full) => {
      if (live && full && Array.isArray(full.boardNodes)) setNodes(full.boardNodes);
    });
    return () => {
      live = false;
    };
  }, [api, doc.id, doc.boardNodes]);

  const elements = useMemo(() => {
    const base = boardNodesToElements(nodes ?? []);
    const ids = new Set(base.map((e) => e.id));
    return [...base, ...added.filter((e) => !ids.has(e.id))];
  }, [nodes, added]);
  // the synced state may hold a connector whose endpoint has not arrived yet: hidden, never drawn dangling
  const shapes = useMemo(() => boardSvgShapes(renderableBoardElements(elements)), [elements]);

  const fit = useCallback(() => {
    const el = surfaceRef.current;
    const rect = el?.getBoundingClientRect();
    const screen = { width: rect?.width || el?.clientWidth || 360, height: rect?.height || el?.clientHeight || 560 };
    setVp(fitViewport(contentBounds(elements.filter((e) => !e.isDeleted)), screen));
  }, [elements]);

  useLayoutEffect(() => {
    if (fitted.current || !nodes) return;
    fitted.current = true;
    fit();
  }, [fit, nodes]);

  const toScene = (p: Pt): Pt => ({ x: (p.x - vp.tx) / vp.scale, y: (p.y - vp.ty) / vp.scale });
  const local = (e: { clientX: number; clientY: number }): Pt => {
    const r = surfaceRef.current?.getBoundingClientRect();
    return { x: e.clientX - (r?.left ?? 0), y: e.clientY - (r?.top ?? 0) };
  };

  const annotate = async (el: BoardElement) => {
    setAdded((cur) => [...cur, el]);
    try {
      const res = await fetch(`${api.baseUrl}/api/docs/${encodeURIComponent(doc.id)}/board/annotate`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify({ elements: [el] }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; code?: string; message?: string };
      if (!res.ok || !data.ok) {
        setAdded((cur) => cur.filter((e) => e.id !== el.id));
        setNotice(data.code === "FORBIDDEN_NEEDS_APPROVAL" ? "需要所有者审批，已发送审批卡" : (data.message ?? "批注未保存"));
      }
    } catch {
      setAdded((cur) => cur.filter((e) => e.id !== el.id));
      setNotice("连不上电脑，批注未保存");
    }
  };

  const onPointerDown = (e: React.PointerEvent | PointerEvent) => {
    const p = local(e);
    pointers.current.set(e.pointerId, p);
    (e.target as Element | null)?.setPointerCapture?.(e.pointerId);
    if (pointers.current.size === 2) {
      stroke.current = null;
      setDraft(null);
      gesture.current = { vp, from: [...pointers.current.values()] };
      return;
    }
    if (mode === "ink") {
      stroke.current = [toScene(p)];
      setDraft(stroke.current);
      return;
    }
    if (mode === "text") {
      setTextAt(toScene(p));
      return;
    }
    const now = Date.now();
    if (now - lastTap.current < 300) {
      lastTap.current = 0;
      fit();
      return;
    }
    lastTap.current = now;
    gesture.current = { vp, from: [p] };
  };

  const onPointerMove = (e: React.PointerEvent | PointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return;
    const p = local(e);
    pointers.current.set(e.pointerId, p);
    const g = gesture.current;
    if (pointers.current.size >= 2 && g && g.from.length === 2) {
      const now = [...pointers.current.values()].slice(0, 2) as [Pt, Pt];
      setVp(pinchViewport(g.vp, g.from as [Pt, Pt], now));
      return;
    }
    if (mode === "ink") {
      if (stroke.current) {
        stroke.current = [...stroke.current, toScene(p)];
        setDraft(stroke.current);
      }
      return;
    }
    if (g && g.from.length === 1) setVp({ ...g.vp, tx: g.vp.tx + p.x - g.from[0]!.x, ty: g.vp.ty + p.y - g.from[0]!.y });
  };

  const onPointerUp = (e: React.PointerEvent | PointerEvent) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size === 0) gesture.current = null;
    const done = stroke.current;
    stroke.current = null;
    if (mode === "ink" && done && done.length >= 2) void annotate(inkElement(done));
    if (mode === "ink") setDraft(null);
  };

  // native listeners: React's synthetic pointer events are not dispatched for some WebView touch paths
  const handlers = useRef({ onPointerDown, onPointerMove, onPointerUp });
  handlers.current = { onPointerDown, onPointerMove, onPointerUp };
  useEffect(() => {
    const el = surfaceRef.current;
    if (!el) return;
    const down = (e: PointerEvent) => handlers.current.onPointerDown(e);
    const move = (e: PointerEvent) => handlers.current.onPointerMove(e);
    const up = (e: PointerEvent) => handlers.current.onPointerUp(e);
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    return () => {
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
  }, []);

  const submitText = () => {
    const t = textValue.trim().slice(0, 500);
    if (t && textAt) void annotate(textElement(textAt, t));
    setTextAt(null);
    setTextValue("");
    setMode("view");
  };

  return (
    <div style={{ position: "relative", height: "calc(var(--tp-viewport-height, 100vh) - 180px)", minHeight: 320 }}>
      <div
        ref={surfaceRef}
        data-board-surface
        style={{ position: "absolute", inset: 0, overflow: "hidden", touchAction: "none", background: "var(--m-canvas)", borderRadius: 12 }}
      >
        <svg data-board-svg width="100%" height="100%" style={{ display: "block" }} aria-label={`白板：${doc.title || ""}`}>
          <g transform={`translate(${vp.tx} ${vp.ty}) scale(${vp.scale})`} fill="none" stroke="var(--m-ink)" strokeWidth={1.2} strokeLinecap="round" strokeLinejoin="round">
            {shapes.map((s) => {
              if (s.kind === "text") {
                const anchor = s.align === "center" ? "middle" : s.align === "right" ? "end" : "start";
                const x = s.align === "center" ? s.x + s.w / 2 : s.align === "right" ? s.x + s.w : s.x;
                return (
                  <text key={s.id} x={x} y={s.y} fontSize={s.size} textAnchor={anchor} dominantBaseline="hanging" fill="var(--m-ink)" stroke="none" opacity={s.opacity}>
                    {s.text.split("\n").map((line, i) => (
                      <tspan key={i} x={x} dy={i ? s.size * 1.15 : 0}>
                        {line}
                      </tspan>
                    ))}
                  </text>
                );
              }
              if (s.kind === "path") return <path key={s.id} d={pathOf(s.points)} strokeWidth={2} opacity={s.opacity} />;
              if (s.kind === "arrow" || s.kind === "line") {
                const head = s.kind === "arrow" ? arrowHead(s.points) : null;
                return (
                  <g key={s.id} data-shape-kind={s.kind} opacity={s.opacity} strokeDasharray={s.dashed ? "6 5" : undefined}>
                    <path d={pathOf(s.points)} />
                    {head ? <path d={head} strokeDasharray="none" /> : null}
                  </g>
                );
              }
              const b = s as BoxShape;
              const common = { opacity: b.opacity, strokeDasharray: b.dashed ? "6 5" : undefined, fill: b.fill };
              if (b.kind === "ellipse") return <ellipse key={b.id} cx={b.x + b.w / 2} cy={b.y + b.h / 2} rx={b.w / 2} ry={b.h / 2} {...common} />;
              if (b.kind === "diamond")
                return <path key={b.id} d={`M${b.x + b.w / 2} ${b.y} L${b.x + b.w} ${b.y + b.h / 2} L${b.x + b.w / 2} ${b.y + b.h} L${b.x} ${b.y + b.h / 2} Z`} {...common} />;
              return <rect key={b.id} x={b.x} y={b.y} width={b.w} height={b.h} rx={b.rounded ? 12 : 0} {...common} />;
            })}
            {draft && draft.length > 1 ? <path d={pathOf(draft)} strokeWidth={2} /> : null}
          </g>
        </svg>
        {nodes && !shapes.length ? (
          <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--m-ink-muted, var(--m-ink))", fontSize: 14 }}>白板还是空的</div>
        ) : null}
      </div>

      <div style={{ position: "absolute", right: 10, bottom: 10, display: "flex", gap: 8 }}>
        <button type="button" aria-label="适应屏幕" onClick={fit} style={toolStyle(false)}>
          <Maximize size={18} />
        </button>
        {!readOnly ? (
          <>
            <button type="button" aria-label="批注" aria-pressed={mode === "ink"} onClick={() => setMode(mode === "ink" ? "view" : "ink")} style={toolStyle(mode === "ink")}>
              <PenLine size={18} />
            </button>
            <button type="button" aria-label="文字批注" aria-pressed={mode === "text"} onClick={() => setMode(mode === "text" ? "view" : "text")} style={toolStyle(mode === "text")}>
              <TypeIcon size={18} />
            </button>
          </>
        ) : null}
      </div>

      {textAt ? (
        <div style={{ position: "absolute", left: 10, right: 10, bottom: 64, display: "flex", gap: 8 }}>
          <input
            autoFocus
            aria-label="批注文字"
            value={textValue}
            onChange={(e) => setTextValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") submitText();
            }}
            placeholder="写一句批注"
            style={{ flex: 1, minHeight: 44, borderRadius: 12, padding: "0 12px", fontSize: 16, border: "0.5px solid var(--m-hairline)", background: "var(--m-surface)", color: "var(--m-ink)" }}
          />
          <button type="button" onClick={submitText} style={{ ...toolStyle(true), padding: "0 14px" }}>
            添加
          </button>
        </div>
      ) : null}

      {notice ? (
        <div role="status" style={{ position: "absolute", left: 10, top: 10, right: 10, fontSize: 13, color: "var(--m-ink)", background: "var(--m-surface)", borderRadius: 12, padding: "8px 12px", border: "0.5px solid var(--m-hairline)" }} onClick={() => setNotice(null)}>
          {notice}
        </div>
      ) : null}
    </div>
  );
}
