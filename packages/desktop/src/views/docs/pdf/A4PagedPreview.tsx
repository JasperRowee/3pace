import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { PREVIEW_SANDBOX, buildSandboxSrcDoc, createBridgeNonce, validateBridgeMessage } from "./sandboxBridge.ts";
import type { PdfTemplateLayout } from "./templateLayout.ts";
import { measureTemplatePlan } from "./templateMeasure.ts";
import { pageBox, paginateDocument, type PagePlan } from "./templatePagination.ts";

export const A4_PORTRAIT = { width: 794, height: 1123 };
export const A4_LANDSCAPE = { width: 1123, height: 794 };
const PAGE_GAP = 14;
const MAX_SHEET_FRAMES = 30;
const BRIDGE_TIMEOUT_MS = 2000;
/** While the user types into a field, keep the live frame (caret) and apply the echoed source afterwards. */
const FIELD_ECHO_HOLD_MS = 1200;

/**
 * Real A4 paper preview of a template inside an opaque-origin sandbox (`allow-scripts` only).
 *
 * The template `source` is measured in a hidden sandbox frame (`measureTemplatePlan`) and rendered with
 * `paginateDocument` — the very same plan + renderer the export uses — so every sheet on screen is the page that
 * will be printed (cross-page tables, margins, header / footer). Inline editing only edits `{{field}}` spans and
 * reports `onField(key, value)`; the host never touches the frame DOM.
 */
export function A4PagedPreview({
  source,
  layout,
  landscape,
  editable = false,
  fields,
  onField,
  onPlan,
  title = "A4 预览",
}: {
  source: string;
  layout: PdfTemplateLayout;
  landscape: boolean;
  editable?: boolean;
  fields?: readonly string[];
  onField?: (key: string, value: string) => void;
  onPlan?: (plan: PagePlan | null) => void;
  title?: string;
}) {
  const nonce = useMemo(() => createBridgeNonce(), []);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const base = landscape ? A4_LANDSCAPE : A4_PORTRAIT;
  const box = pageBox(layout, landscape);
  const [metrics, setMetrics] = useState({ height: base.height, pages: 1 });
  const [wrapWidth, setWrapWidth] = useState(0);

  // Field edits echo back as a new source; hold it briefly so the caret is not lost mid-typing.
  const lastFieldAtRef = useRef(0);
  const [frameSource, setFrameSource] = useState(source);
  useEffect(() => {
    const wait = lastFieldAtRef.current + FIELD_ECHO_HOLD_MS - Date.now();
    if (wait <= 0) {
      setFrameSource(source);
      return;
    }
    const t = setTimeout(() => setFrameSource(source), wait);
    return () => clearTimeout(t);
  }, [source]);

  // One pagination plan per (source, layout box): measured in a hidden sandbox frame, shared with the export.
  const [plan, setPlan] = useState<PagePlan | null>(null);
  const onPlanRef = useRef(onPlan);
  onPlanRef.current = onPlan;
  const layoutKey = `${box.contentWidth}|${box.contentHeight}|${layout.fontFamily ?? ""}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: layoutKey captures every layout input of the measurement
  useEffect(() => {
    const handle = measureTemplatePlan(frameSource, layout, landscape);
    let alive = true;
    void handle.promise.then((p) => {
      if (!alive) return;
      setPlan(p);
      onPlanRef.current?.(p);
    });
    return () => {
      alive = false;
      handle.cancel();
    };
  }, [frameSource, layoutKey, landscape]);

  const paged = useMemo(() => paginateDocument(frameSource, plan, layout, landscape), [frameSource, plan, layout, landscape]);
  const srcDoc = useMemo(() => buildSandboxSrcDoc(paged, { nonce, editable, landscape }), [paged, nonce, editable, landscape]);

  // If the bootstrap never reports (e.g. a host CSP blocks it), fall back to one internally scrolling frame so
  // content past page 1 is never clipped.
  const bridgeSeenRef = useRef(false);
  const [bridgeDown, setBridgeDown] = useState(false);
  useEffect(() => {
    if (bridgeSeenRef.current) return;
    const t = setTimeout(() => {
      if (!bridgeSeenRef.current) setBridgeDown(true);
    }, BRIDGE_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [srcDoc]);

  const onFieldRef = useRef(onField);
  onFieldRef.current = onField;
  const fieldsKey = (fields ?? []).join("\u0000");
  // biome-ignore lint/correctness/useExhaustiveDependencies: fieldsKey stands for `fields`
  useEffect(() => {
    const allowed = fieldsKey ? fieldsKey.split("\u0000") : [];
    const onMessage = (e: MessageEvent) => {
      const msg = validateBridgeMessage(
        { source: e.source, origin: e.origin, data: e.data },
        { expectedSource: frameRef.current?.contentWindow ?? undefined, nonce, fields: editable ? allowed : [] },
      );
      if (!msg) return;
      bridgeSeenRef.current = true;
      setBridgeDown(false);
      if (msg.t === "field") {
        lastFieldAtRef.current = Date.now();
        onFieldRef.current?.(msg.key, msg.value);
        return;
      }
      if (msg.t === "ready" || msg.t === "metrics") setMetrics({ height: Math.max(base.height, msg.height), pages: Math.max(1, msg.pages) });
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [nonce, editable, base.height, fieldsKey]);

  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const update = () => setWrapWidth(el.clientWidth);
    update();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const usable = Math.max(320, (wrapWidth || 860) - 64);
  const scale = Math.max(0.35, Math.min(1, usable / base.width));
  // Paginated: the plan IS the page count (each page is exactly one A4 box). Flow fallback: derived from height.
  const stride = plan ? box.height : base.height;
  const pages = plan ? Math.max(1, plan.pages.length) : Math.max(1, Math.ceil((metrics.height - 4) / base.height));
  const frameHeight = pages * stride;
  const sheets = !editable && !bridgeDown && pages <= MAX_SHEET_FRAMES;
  const stackHeight = sheets ? pages * base.height + (pages - 1) * PAGE_GAP : bridgeDown ? base.height * 1.4 : frameHeight;

  const frame = (i: number) => (
    <iframe
      key={`frame-${i}`}
      ref={i === 0 ? frameRef : undefined}
      title={i === 0 ? title : `${title} · 第 ${i + 1} 页`}
      sandbox={PREVIEW_SANDBOX}
      srcDoc={srcDoc}
      tabIndex={i === 0 ? 0 : -1}
      className="absolute left-0 block border-0"
      style={{ top: sheets ? -i * stride : 0, width: base.width, height: bridgeDown ? stackHeight : frameHeight, background: "transparent" }}
    />
  );

  return (
    <div
      ref={wrapRef}
      data-tp-a4-preview=""
      data-tp-a4-pages={pages}
      data-tp-a4-paginated={plan ? "1" : "0"}
      className="flex min-w-0 flex-1 flex-col items-center overflow-auto px-6 py-7"
      style={{ background: "var(--bg-subtle)" }}
    >
      <div className="mb-3 flex flex-wrap items-center justify-center gap-2 text-[11px]" style={{ color: "var(--ink-tertiary)" }}>
        <span className="tp-tabular">{landscape ? "A4 横向 · 297 × 210mm" : "A4 纵向 · 210 × 297mm"}</span>
        <span>·</span>
        <span className="tp-tabular">共 {pages} 页</span>
        <span>·</span>
        <span className="tp-tabular">缩放 {Math.round(scale * 100)}%</span>
        <span>·</span>
        <span>{editable ? "点选虚线字段直接改值" : "安全沙箱实时预览"}</span>
      </div>
      <div className="relative shrink-0" style={{ width: Math.round(base.width * scale), height: Math.round(stackHeight * scale) }}>
        <div className="relative" style={{ width: base.width, height: stackHeight, transform: `scale(${scale})`, transformOrigin: "top left" }}>
          {sheets ? (
            Array.from({ length: pages }, (_, i) => (
              <div
                key={`sheet-${i}`}
                data-tp-a4-sheet={i + 1}
                className="absolute left-0 overflow-hidden"
                style={{
                  top: i * (base.height + PAGE_GAP),
                  width: base.width,
                  height: base.height,
                  background: "#ffffff", // tp-paper: printed paper stays white in dark mode
                  boxShadow: "var(--shadow-md), 0 0 0 0.5px var(--edge-strong)",
                }}
              >
                {frame(i)}
                {plan ? null : (
                  <span className="tp-tabular pointer-events-none absolute bottom-1.5 right-2.5 text-[10px]" style={{ color: "var(--ink-muted)" }}>
                    {i + 1} / {pages}
                  </span>
                )}
              </div>
            ))
          ) : (
            <div
              className="absolute inset-0 overflow-hidden"
              style={{ background: "#ffffff", boxShadow: "var(--shadow-md), 0 0 0 0.5px var(--edge-strong)" }}
            >
              {frame(0)}
              {Array.from({ length: pages - 1 }, (_, i) => (
                <div
                  key={`guide-${i}`}
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 z-10 flex justify-end pr-2"
                  style={{ top: (i + 1) * stride, borderTop: "1px dashed var(--edge-strong)" }}
                >
                  <span className="tp-tabular -translate-y-full text-[10px]" style={{ color: "var(--ink-muted)" }}>
                    {i + 1} / {pages}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
