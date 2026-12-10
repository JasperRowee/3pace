/**
 * Track 6 · mobile slide viewer: each slide is the inert SVG of its canvas-core artboard (`slideToSvg` from the pure
 * `@3pace/canvas-core` entry — no konva on mobile), swipe left / right (±40 px) to change slides, page dots, and a
 * speaker-notes drawer. Safe-area aware, 44 pt touch targets, monochrome.
 */
import { parseDeck, slideOrder, slideToSvg, type SlideDeck } from "@3pace/canvas-core";
import type { DocItem } from "@3pace/shared";
import { ChevronLeft, ChevronRight, StickyNote } from "lucide-react";
import { useMemo, useRef, useState, type CSSProperties } from "react";

export const SWIPE_THRESHOLD = 40;

/** Horizontal swipe → slide step: left swipe = next (+1), right swipe = previous (−1), else 0. */
export function swipeStep(startX: number, endX: number, startY = 0, endY = 0): -1 | 0 | 1 {
  const dx = endX - startX;
  const dy = endY - startY;
  if (Math.abs(dx) < SWIPE_THRESHOLD || Math.abs(dy) > Math.abs(dx)) return 0;
  return dx < 0 ? 1 : -1;
}

export const clampSlide = (i: number, count: number) => Math.max(0, Math.min(Math.max(0, count - 1), i));

/** Same-origin attachment path only (anything else is dropped by `slideToSvg`). */
const assetHref = (a: { attachmentId: string; name: string }) => `/api/attachments/${encodeURIComponent(a.attachmentId)}/${encodeURIComponent(a.name.replace(/[^\w.\-一-龥]+/g, "_") || "image")}`;

export function MobileSlideViewer({ doc }: { doc: DocItem }) {
  const deck: SlideDeck = useMemo(() => parseDeck(doc.content ?? "").deck, [doc.content]);
  const order = useMemo(() => slideOrder(deck), [deck]);
  const [idx, setIdx] = useState(0);
  const [notesOpen, setNotesOpen] = useState(false);
  const start = useRef<{ x: number; y: number } | null>(null);
  const cur = clampSlide(idx, order.length);
  const pageId = order[cur];
  const svg = useMemo(() => (pageId ? slideToSvg(deck, pageId, { assetHref }) : ""), [deck, pageId]);
  const notes = pageId ? deck.slides.get(pageId)?.notes ?? "" : "";
  const go = (d: number) => setIdx((i) => clampSlide(clampSlide(i, order.length) + d, order.length));
  const btn: CSSProperties = { minWidth: 44, minHeight: 44, display: "flex", alignItems: "center", justifyContent: "center", border: "none", background: "transparent", color: "var(--m-ink)", borderRadius: 999 };
  return (
    <div data-slide-viewer style={{ display: "flex", flexDirection: "column", gap: 12, paddingBottom: "calc(var(--tp-safe-bottom, 0px) + 12px)" }}>
      <div
        data-slide-stage
        role="group"
        aria-roledescription="幻灯片"
        aria-label={`第 ${cur + 1} / ${order.length} 页`}
        onTouchStart={(e) => {
          const t = e.touches[0];
          start.current = t ? { x: t.clientX, y: t.clientY } : null;
        }}
        onTouchEnd={(e) => {
          const s = start.current;
          start.current = null;
          const t = e.changedTouches[0];
          if (!s || !t) return;
          const step = swipeStep(s.x, t.clientX, s.y, t.clientY);
          if (step) go(step);
        }}
        style={{ width: "100%", borderRadius: 12, overflow: "hidden", border: "0.5px solid var(--m-border-strong)", background: "var(--m-surface)", touchAction: "pan-y" }}
      >
        <div data-slide-svg style={{ width: "100%", lineHeight: 0 }} dangerouslySetInnerHTML={{ __html: svg.replace("<svg ", '<svg style="width:100%;height:auto;display:block" ') }} />
      </div>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <button type="button" aria-label="上一页" disabled={cur === 0} onClick={() => go(-1)} style={{ ...btn, opacity: cur === 0 ? 0.35 : 1 }}>
          <ChevronLeft size={20} />
        </button>
        <div role="tablist" aria-label="页码" style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", justifyContent: "center", maxWidth: "60%" }}>
          {order.length <= 20 ? (
            order.map((id, i) => (
              <span key={id} role="tab" aria-selected={i === cur} style={{ width: i === cur ? 14 : 6, height: 6, borderRadius: 999, background: i === cur ? "var(--m-ink)" : "var(--m-border-strong)" }} />
            ))
          ) : (
            <span className="tp-tabular" style={{ fontSize: 13, color: "var(--m-ink-muted)", fontVariantNumeric: "tabular-nums" }}>
              {cur + 1} / {order.length}
            </span>
          )}
        </div>
        <button type="button" aria-label="下一页" disabled={cur >= order.length - 1} onClick={() => go(1)} style={{ ...btn, opacity: cur >= order.length - 1 ? 0.35 : 1 }}>
          <ChevronRight size={20} />
        </button>
      </div>
      <button
        type="button"
        aria-expanded={notesOpen}
        aria-label="演讲者备注"
        onClick={() => setNotesOpen((v) => !v)}
        style={{ ...btn, justifyContent: "flex-start", gap: 8, padding: "0 14px", background: "var(--m-subtle)", borderRadius: 12, fontSize: 14 }}
      >
        <StickyNote size={16} />
        演讲者备注
        <span className="tp-tabular" style={{ marginLeft: "auto", fontSize: 12, color: "var(--m-ink-muted)", fontVariantNumeric: "tabular-nums" }}>
          {cur + 1} / {order.length}
        </span>
      </button>
      {notesOpen ? (
        <div data-slide-notes style={{ whiteSpace: "pre-wrap", fontSize: 14.5, lineHeight: 1.7, color: notes ? "var(--m-ink)" : "var(--m-ink-muted)", padding: "4px 14px", userSelect: "text" }}>
          {notes || "这一页没有备注"}
        </div>
      ) : null}
    </div>
  );
}
