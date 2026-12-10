import type { DocItem } from "@3pace/shared";
import { cn } from "@3pace/ui";
import {
  Download,
  Loader2,
  Plus,
  RectangleHorizontal,
  RectangleVertical,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useAppState } from "../../../state/AppStateContext.tsx";
import {
  PDF_PRESET_META,
  buildPdfTemplateHtml,
  computePdfTotals,
  createPdfTemplatePreset,
  formatMoney,
  parsePdfTemplateData,
  type PdfCurrency,
  type PdfLineItem,
  type PdfTemplateData,
  type PdfTemplatePresetId,
} from "../docTemplates.ts";
import { A4PagedPreview } from "../pdf/A4PagedPreview.tsx";
import { hardenForPrint } from "../pdf/sandboxBridge.ts";
import { bindTemplate } from "../pdf/templateBinding.ts";
import { exportTemplatePdfViaServer } from "../pdf/templateExport.ts";
import { readTemplateLayout, type PdfTemplateLayout } from "../pdf/templateLayout.ts";
import { measureTemplatePlan } from "../pdf/templateMeasure.ts";
import { paginateSections, type TemplateSection } from "../pdf/templatePagination.ts";
import { EditorShellToolbar } from "../shell/editorShellBridge.tsx";

export interface CleanPdfTemplateViewProps {
  doc: DocItem;
  /** Optional root doc ID for server export endpoint when rendering an embedded sub-page */
  exportDocId?: string;
  readOnly?: boolean;
  onSaveContent?: (content: string) => Promise<void>;
}

async function composePrintableHtml(source: string, layout: PdfTemplateLayout, landscape: boolean): Promise<string> {
  const bound = bindTemplate(source, layout.variables ?? {}, { missing: "keep" });
  const plan = await measureTemplatePlan(bound, layout, landscape).promise;
  const sections: TemplateSection[] = [{ html: bound, plan }];
  return hardenForPrint(paginateSections(sections, layout, landscape));
}

/**
 * Clean 2-tone PDF Studio view:
 * - Default: pure white A4 paper centered on the exact same calm desk as Text pages (zero gray/white card clutter).
 * - On-demand: sleek, card-free flat right drawer separated only by thin hairlines when "编辑字段" is toggled.
 */
export function CleanPdfTemplateView({
  doc,
  exportDocId,
  readOnly = false,
  onSaveContent,
}: CleanPdfTemplateViewProps) {
  const { updateDocOptimistic } = useAppState();
  const [data, setData] = useState<PdfTemplateData>(() => parsePdfTemplateData(doc.content));
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    setData(parsePdfTemplateData(doc.content));
  }, [doc.id, doc.content]);

  const commitData = useCallback(
    (updater: (prev: PdfTemplateData) => PdfTemplateData) => {
      setData((prev) => {
        const next = updater(prev);
        const serialized = JSON.stringify(next, null, 2);
        if (onSaveContent) {
          void onSaveContent(serialized);
        } else {
          void updateDocOptimistic(doc.id, { content: serialized });
        }
        return next;
      });
    },
    [doc.id, onSaveContent, updateDocOptimistic],
  );

  const layout = useMemo(() => readTemplateLayout(JSON.stringify(data)), [data]);
  const previewHtml = useMemo(() => buildPdfTemplateHtml(data), [data]);
  const totals = useMemo(() => computePdfTotals(data), [data]);
  const presetInfo = PDF_PRESET_META.find((m) => m.id === data.preset) ?? PDF_PRESET_META[0];

  const handleExportPdf = useCallback(async () => {
    setExporting(true);
    try {
      const printableHtml = await composePrintableHtml(previewHtml, layout, Boolean(data.landscape));
      const baseName = (data.docTitle || doc.title || "document").trim();
      const res = await exportTemplatePdfViaServer({
        docId: exportDocId || doc.id,
        html: printableHtml,
        landscape: Boolean(data.landscape),
        filename: `${baseName}.pdf`,
      });
      if (res.ok) {
        setNotice("已导出高清 PDF");
        window.setTimeout(() => setNotice(null), 2500);
      } else if (res.error) {
        setNotice(res.error);
        window.setTimeout(() => setNotice(null), 3000);
      }
    } finally {
      setExporting(false);
    }
  }, [previewHtml, layout, data.docTitle, data.landscape, doc.title, doc.id, exportDocId]);

  const items = Array.isArray(data.items) ? data.items : [];

  const updateLineItem = (idx: number, patch: Partial<PdfLineItem>) => {
    commitData((prev) => ({
      ...prev,
      items: (prev.items ?? []).map((item, i) => (i === idx ? { ...item, ...patch } : item)),
    }));
  };

  return (
    <div className="tp-pdf-clean-desk">
      {/* Clean Toolbar portaled into EditorShell row 2 */}
      <EditorShellToolbar>
        <div className="flex items-center gap-1.5">
          <span className="inline-flex h-6 items-center rounded-md bg-[var(--bg-subtle)] px-2 text-[11.5px] font-medium text-[var(--ink-secondary)]">
            {presetInfo?.label || "A4 排版"}
          </span>
          <span className="tp-doc-tool-sep" />
          <button
            type="button"
            disabled={readOnly}
            onClick={() => commitData((p) => ({ ...p, landscape: false }))}
            className={cn("tp-doc-tool", !data.landscape && "is-active")}
            title="A4 纵向"
          >
            <RectangleVertical size={13.5} />
            <span>纵向</span>
          </button>
          <button
            type="button"
            disabled={readOnly}
            onClick={() => commitData((p) => ({ ...p, landscape: true }))}
            className={cn("tp-doc-tool", data.landscape && "is-active")}
            title="A4 横向"
          >
            <RectangleHorizontal size={13.5} />
            <span>横向</span>
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          {notice ? (
            <span className="mr-2 text-[11.5px] text-[var(--ink-secondary)]">{notice}</span>
          ) : null}
          {!readOnly ? (
            <button
              type="button"
              onClick={() => setDrawerOpen((v) => !v)}
              className={cn("tp-doc-tool px-2.5", drawerOpen && "is-active")}
            >
              <SlidersHorizontal size={13.5} />
              <span>{drawerOpen ? "收起字段" : "编辑字段"}</span>
            </button>
          ) : null}
          <button
            type="button"
            disabled={exporting}
            onClick={() => void handleExportPdf()}
            className="inline-flex h-7 items-center gap-1.5 rounded-full border border-[var(--edge-hairline)] bg-[var(--bg-elevated)] px-3 text-[12px] font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)] disabled:opacity-50 cursor-pointer"
          >
            {exporting ? <Loader2 size={12.5} className="animate-spin" /> : <Download size={12.5} />}
            <span>导出 PDF</span>
          </button>
        </div>
      </EditorShellToolbar>

      {/* Main Stage: Pure White A4 Paper Centered on Calm Desk */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <A4PagedPreview
          source={previewHtml}
          layout={layout}
          landscape={Boolean(data.landscape)}
          title="A4 PDF 预览"
        />
      </div>

      {/* On-Demand Card-Free Flat Right Drawer (hairlines only, zero nested gray/white cards) */}
      {drawerOpen && !readOnly ? (
        <aside className="tp-pdf-clean-drawer">
          <div className="flex h-11 items-center justify-between border-b border-[var(--edge-hairline)] px-4">
            <span className="text-[12.5px] font-semibold text-[var(--ink-primary)]">页面字段与排版</span>
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              className="flex h-6 w-6 items-center justify-center rounded-md border-0 bg-transparent text-[var(--ink-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
            >
              <X size={13.5} />
            </button>
          </div>

          {/* Preset switcher */}
          <div className="tp-pdf-drawer-section">
            <span className="tp-pdf-drawer-label">版式模板</span>
            <div className="flex flex-wrap gap-1.5">
              {PDF_PRESET_META.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => commitData(() => createPdfTemplatePreset(m.id as PdfTemplatePresetId))}
                  className={cn(
                    "h-7 rounded-full border px-2.5 text-[11.5px] transition-colors cursor-pointer",
                    data.preset === m.id
                      ? "border-[var(--ink-primary)] bg-[var(--ink-primary)] text-[var(--bg-canvas)] font-medium"
                      : "border-[var(--edge-hairline)] bg-transparent text-[var(--ink-secondary)] hover:border-[var(--edge-strong)]",
                  )}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          {/* Document header fields */}
          <div className="tp-pdf-drawer-section flex flex-col gap-3">
            <div>
              <label className="tp-pdf-drawer-label">标题</label>
              <input
                type="text"
                value={data.docTitle ?? ""}
                onChange={(e) => commitData((p) => ({ ...p, docTitle: e.target.value }))}
                className="tp-pdf-drawer-input"
              />
            </div>
            <div>
              <label className="tp-pdf-drawer-label">副标题</label>
              <input
                type="text"
                value={data.docSubtitle ?? ""}
                onChange={(e) => commitData((p) => ({ ...p, docSubtitle: e.target.value }))}
                className="tp-pdf-drawer-input"
              />
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="tp-pdf-drawer-label">编号</label>
                <input
                  type="text"
                  value={data.docNo ?? ""}
                  onChange={(e) => commitData((p) => ({ ...p, docNo: e.target.value }))}
                  className="tp-pdf-drawer-input"
                />
              </div>
              <div>
                <label className="tp-pdf-drawer-label">币种</label>
                <select
                  value={data.currency}
                  onChange={(e) => commitData((p) => ({ ...p, currency: e.target.value as PdfCurrency }))}
                  className="tp-pdf-drawer-input"
                >
                  <option value="USD">USD ($)</option>
                  <option value="CNY">CNY (¥)</option>
                  <option value="EUR">EUR (€)</option>
                </select>
              </div>
            </div>
          </div>

          {/* Issuer & Recipient */}
          <div className="tp-pdf-drawer-section flex flex-col gap-3">
            <div>
              <label className="tp-pdf-drawer-label">签发方 / 公司</label>
              <input
                type="text"
                value={data.issuerName}
                onChange={(e) => commitData((p) => ({ ...p, issuerName: e.target.value }))}
                className="tp-pdf-drawer-input"
              />
            </div>
            <div>
              <label className="tp-pdf-drawer-label">接收方 / 客户</label>
              <input
                type="text"
                value={data.recipientName}
                onChange={(e) => commitData((p) => ({ ...p, recipientName: e.target.value }))}
                className="tp-pdf-drawer-input"
              />
            </div>
          </div>

          {/* Line items (flat rows, zero nested cards) */}
          <div className="tp-pdf-drawer-section">
            <div className="mb-2 flex items-center justify-between">
              <span className="tp-pdf-drawer-label mb-0">明细项目 ({items.length})</span>
              <button
                type="button"
                onClick={() =>
                  commitData((p) => ({
                    ...p,
                    items: [
                      ...(p.items ?? []),
                      { id: `item_${Date.now()}`, name: "新项目", spec: "项", qty: 1, unitPrice: 0 },
                    ],
                  }))
                }
                className="inline-flex items-center gap-1 border-0 bg-transparent text-[11.5px] font-medium text-[var(--ink-primary)] hover:underline cursor-pointer"
              >
                <Plus size={12} /> 添加行
              </button>
            </div>
            <div className="flex flex-col divide-y divide-[var(--edge-hairline)]">
              {items.map((item, idx) => (
                <div key={item.id} className="flex flex-col gap-1.5 py-2.5 first:pt-0">
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={item.name}
                      onChange={(e) => updateLineItem(idx, { name: e.target.value })}
                      className="tp-pdf-drawer-input flex-1"
                      placeholder="项目名称"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        commitData((p) => ({ ...p, items: (p.items ?? []).filter((_, i) => i !== idx) }))
                      }
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border-0 bg-transparent text-[var(--ink-muted)] hover:text-rose-500 cursor-pointer"
                    >
                      <Trash2 size={12.5} />
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <input
                      type="number"
                      value={item.qty}
                      onChange={(e) => updateLineItem(idx, { qty: Number(e.target.value) || 0 })}
                      className="tp-pdf-drawer-input tp-tabular"
                      placeholder="数量"
                    />
                    <input
                      type="number"
                      value={item.unitPrice}
                      onChange={(e) => updateLineItem(idx, { unitPrice: Number(e.target.value) || 0 })}
                      className="tp-pdf-drawer-input tp-tabular"
                      placeholder="单价"
                    />
                  </div>
                </div>
              ))}
            </div>
            {items.length > 0 ? (
              <div className="mt-3 flex items-center justify-between border-t border-[var(--edge-hairline)] pt-2.5 text-[12.5px] font-semibold text-[var(--ink-primary)] tp-tabular">
                <span>合计</span>
                <span>{formatMoney(totals.grandTotal, data.currency)}</span>
              </div>
            ) : null}
          </div>

          {/* Notes */}
          <div className="tp-pdf-drawer-section border-b-0">
            <label className="tp-pdf-drawer-label">备注 / 付款说明</label>
            <textarea
              rows={3}
              value={data.notes}
              onChange={(e) => commitData((p) => ({ ...p, notes: e.target.value }))}
              className="w-full resize-y rounded-lg border border-[var(--edge-hairline)] bg-transparent p-2.5 text-[12px] leading-relaxed text-[var(--ink-primary)] outline-none focus:border-[var(--edge-strong)]"
            />
          </div>
        </aside>
      ) : null}
    </div>
  );
}
