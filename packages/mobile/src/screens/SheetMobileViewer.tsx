import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  applySheetOps,
  buildSheetSave,
  colToLetters,
  createSheetEngine,
  evaluateConditionalFormats,
  filterHiddenRows,
  formatA1Cell,
  migrateSheetColors,
  usedSize,
  type CellAlign,
  type CellDecoration,
  type DocItem,
  type Friend,
  type Project,
  type ProjectContentPolicy,
  type SheetCell,
  type SheetEngine,
  type SheetFill,
  type SheetInk,
  type SheetOp,
  type SheetTab,
} from "@3pace/shared";
import { IconButton } from "@3pace/ui";
import { AlignCenter, AlignLeft, AlignRight, ArrowLeft, Bold, Check, Copy, Download, FileDown, Loader2, Lock, Share2 } from "lucide-react";
import type { MobileApiClient } from "../api.ts";
import { SwipeBackScreen } from "../components/SwipeBackScreen.tsx";
import { isDocReadOnly } from "../lib/docPermissions.ts";
import { copyMobileFilesToClipboard, formatSheetTabsAsTsv, openDocExportPdf } from "../lib/mobileClipboard.ts";
import { MobileShareSheet } from "./MobileShareSheet.tsx";

export interface SheetMobileViewerProps {
  doc: DocItem;
  projectPolicy?: ProjectContentPolicy;
  currentUserId?: string;
  currentNodeId?: string;
  userProjectIds?: string[];
  friends?: Friend[];
  projects?: Project[];
  api: MobileApiClient;
  sheetOverrides?: SheetTab[];
  onSaveSheetsLocal: (docId: string, sheets: SheetTab[]) => void;
  onBack: () => void;
}

const FALLBACK_TAB: SheetTab = {
  id: "sheet-1",
  title: "Sheet 1",
  frozenRows: 1,
  frozenCols: 1,
  colWidths: {},
  rows: [
    [{ raw: "指标", bold: true }, { raw: "Q1", bold: true }, { raw: "Q2", bold: true }, { raw: "合计", bold: true }],
    [{ raw: "ARR ($k)" }, { raw: "120" }, { raw: "165" }, { raw: "=SUM(B2:C2)", bold: true }],
  ],
};

export function SheetMobileViewer({
  doc,
  projectPolicy,
  currentUserId,
  currentNodeId,
  userProjectIds,
  friends = [],
  projects = [],
  api,
  sheetOverrides,
  onSaveSheetsLocal,
  onBack,
}: SheetMobileViewerProps) {
  const resolvedSourceTabs =
    sheetOverrides && sheetOverrides.length > 0
      ? sheetOverrides
      : doc.sheets && doc.sheets.length > 0
        ? doc.sheets
        : [FALLBACK_TAB];
  const [tabs, setTabs] = useState<SheetTab[]>(resolvedSourceTabs);
  const [activeTabId, setActiveTabId] = useState<string>(resolvedSourceTabs[0]?.id ?? "sheet-1");
  const [sel, setSel] = useState<{ r: number; c: number }>({ r: 0, c: 0 });
  const [cellDraft, setCellDraft] = useState("");
  const [saved, setSaved] = useState(false);
  const [shareSheetOpen, setShareSheetOpen] = useState(false);
  const [exportingXlsx, setExportingXlsx] = useState(false);
  const [exportLabel, setExportLabel] = useState<string | null>(null);
  const [copiedSheet, setCopiedSheet] = useState(false);
  const [loadingFullSheet, setLoadingFullSheet] = useState<boolean>(
    () => !(sheetOverrides && sheetOverrides.length > 0) && !(doc.sheets && doc.sheets.length > 0),
  );

  const lastDocIdRef = useRef<string>(doc.id);
  const fetchedSheetDocIdRef = useRef<string | null>(null);
  const isEditingCellRef = useRef<boolean>(false);
  const cellDraftRef = useRef<string>(cellDraft);
  cellDraftRef.current = cellDraft;

  const readOnly = isDocReadOnly({
    doc,
    projectPolicy,
    currentUserId,
    currentNodeId,
    userProjectIds,
  });
  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0] ?? FALLBACK_TAB;
  const activeCell: SheetCell = activeTab.rows[sel.r]?.[sel.c] ?? { raw: "" };
  const activeCellRawRef = useRef<string>(activeCell.raw);
  activeCellRawRef.current = activeCell.raw;

  // Sync tabs when switching documents or receiving external sheet updates while not actively editing a cell
  useEffect(() => {
    const hasRealSheets =
      (sheetOverrides && sheetOverrides.length > 0) || (doc.sheets && doc.sheets.length > 0);
    const incoming =
      sheetOverrides && sheetOverrides.length > 0
        ? sheetOverrides
        : doc.sheets && doc.sheets.length > 0
          ? doc.sheets
          : [FALLBACK_TAB];

    if (lastDocIdRef.current !== doc.id) {
      lastDocIdRef.current = doc.id;
      isEditingCellRef.current = false;
      setTabs(incoming);
      setActiveTabId(incoming[0]?.id ?? "sheet-1");
      setSel({ r: 0, c: 0 });
      return;
    }

    if (!hasRealSheets) {
      return;
    }

    if (isEditingCellRef.current || cellDraftRef.current !== activeCellRawRef.current) {
      return;
    }

    setTabs(incoming);
    setActiveTabId((cur) => (incoming.some((t) => t.id === cur) ? cur : (incoming[0]?.id ?? "sheet-1")));
  }, [doc.id, doc.sheets, sheetOverrides]);

  // On-demand full sheet fetch when opened from a slim bootstrap snapshot (doc.sheets stripped)
  useEffect(() => {
    let active = true;
    const hasExistingSheets =
      (sheetOverrides && sheetOverrides.length > 0) || (doc.sheets && doc.sheets.length > 0);
    if (hasExistingSheets) {
      setLoadingFullSheet(false);
      return;
    }
    if (fetchedSheetDocIdRef.current === doc.id) {
      return;
    }
    fetchedSheetDocIdRef.current = doc.id;
    setLoadingFullSheet(true);
    void api
      .fetchDoc(doc.id)
      .then((fullDoc) => {
        if (!active || !fullDoc) return;
        if (Array.isArray(fullDoc.sheets) && fullDoc.sheets.length > 0) {
          setTabs(fullDoc.sheets);
          setActiveTabId(fullDoc.sheets[0]?.id ?? "sheet-1");
          setSel({ r: 0, c: 0 });
          onSaveSheetsLocal(doc.id, fullDoc.sheets);
        }
      })
      .finally(() => {
        if (active) setLoadingFullSheet(false);
      });
    return () => {
      active = false;
    };
  }, [api, doc.id, doc.sheets, sheetOverrides, onSaveSheetsLocal]);

  /** a draft to keep across one server-driven cell change (conflict: the latest value is shown, the draft stays) */
  const keepDraftRef = useRef<string | null>(null);
  useEffect(() => {
    if (keepDraftRef.current !== null) {
      setCellDraft(keepDraftRef.current);
      keepDraftRef.current = null;
      return;
    }
    setCellDraft(activeCell.raw);
  }, [activeTab.id, sel.r, sel.c, activeCell.raw]);

  // shared engine (same formulas, cross-sheet refs and formats as desktop); legacy hex colours shown as tokens
  const viewTabs = useMemo(() => migrateSheetColors(tabs), [tabs]);
  const engine = useMemo(() => createSheetEngine(viewTabs), [viewTabs]);
  const viewTab = viewTabs.find((t) => t.id === activeTab.id) ?? viewTabs[0]!;
  const decorations = useMemo(() => evaluateConditionalFormats(viewTabs, viewTab.id, engine), [viewTabs, viewTab.id, engine]);
  const filteredRows = useMemo(() => filterHiddenRows(viewTabs, viewTab.id, engine), [viewTabs, viewTab.id, engine]);
  const [editError, setEditError] = useState<string | null>(null);

  /** One atomic edit through the shared ops (same validation as desktop / AI writes): all or nothing. */
  const applyOps = async (ops: SheetOp[]): Promise<boolean> => {
    if (readOnly) return false;
    const res = applySheetOps(tabs, ops);
    if (!res.ok) {
      setEditError(res.code === "BAD_OPS" && /formula|公式|parse/i.test(res.reason) ? "公式有误，请检查后再提交" : `无法保存：${res.reason}`);
      return false;
    }
    // saved only once the server confirms: until then the grid keeps the server state and the draft stays in the
    // input, so a refusal (approval card / policy / network) can be retried without losing what was typed. The save
    // is a per-cell patch naming the values it was made from: the desktop's edits to other cells are kept.
    let out: Awaited<ReturnType<MobileApiClient["saveSheet"]>> | null = null;
    try {
      out = await api.saveSheet(doc.id, buildSheetSave(tabs, res.sheets));
    } catch {
      out = null;
    }
    if (!out?.ok) {
      if (out?.conflict && out.sheets) {
        // the same cell(s) changed on another device: show the latest workbook, keep the draft for a retry
        keepDraftRef.current = cellDraftRef.current;
        setTabs(out.sheets);
        setEditError(`${out.conflicts?.length ? `${out.conflicts.join("、")} ` : ""}已被其他端修改，已显示最新内容；草稿已保留，可重试`);
      } else setEditError("保存失败，服务端未确认这次修改；草稿已保留，可重试");
      return false;
    }
    const merged = out.sheets ?? res.sheets;
    setEditError(null);
    setTabs(merged);
    onSaveSheetsLocal(doc.id, merged);
    return true;
  };

  const handleCommitDraft = async () => {
    if (readOnly || cellDraft === activeCell.raw) return;
    const ok = await applyOps([{ op: "set_cells", sheet: { id: activeTab.id }, range: formatA1Cell(sel.r, sel.c), values: [[cellDraft]] }]);
    if (!ok) return;
    setSaved(true);
    setTimeout(() => setSaved(false), 1400);
  };

  const handleSetAlign = async (align: CellAlign) => {
    await applyOps([{ op: "set_format", sheet: { id: activeTab.id }, range: formatA1Cell(sel.r, sel.c), style: { align } }]);
  };

  const handleToggleBold = async () => {
    await applyOps([{ op: "set_format", sheet: { id: activeTab.id }, range: formatA1Cell(sel.r, sel.c), style: { bold: !activeCell.bold } }]);
  };

  const handleCopySheet = async () => {
    const tsv = formatSheetTabsAsTsv(tabs);
    const res = await copyMobileFilesToClipboard(
      [
        {
          url: "",
          mimeType: "text/tab-separated-values",
          fileName: `${(doc.title || "sheet").trim()}.tsv`,
          fallbackText: tsv || doc.title,
        },
      ],
      { apiBase: api.baseUrl },
    );
    if (res.ok) {
      setCopiedSheet(true);
      window.setTimeout(() => setCopiedSheet(false), 2000);
    }
  };

  const handleExportPdf = () => {
    openDocExportPdf(doc.id, api.baseUrl);
  };

  const handleExportXlsx = async () => {
    if (exportingXlsx) return;
    setExportingXlsx(true);
    setExportLabel(null);
    try {
      const res = await api.exportSheetXlsx(doc.id, doc.title || "sheet");
      if (res.ok && res.blob) {
        const url = URL.createObjectURL(res.blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = res.filename || `${doc.title || "sheet"}.xlsx`;
        a.click();
        URL.revokeObjectURL(url);
        setExportLabel("已导出");
      } else if (res.ok && res.url) {
        const a = document.createElement("a");
        a.href = res.url;
        a.download = res.filename || `${doc.title || "sheet"}.xlsx`;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.click();
        setExportLabel("已导出");
      } else {
        setExportLabel("导出失败");
      }
      setTimeout(() => setExportLabel(null), 2200);
    } finally {
      setExportingXlsx(false);
    }
  };

  const coordLabel = formatA1Cell(sel.r, sel.c);

  return (
    <SwipeBackScreen onBack={onBack}>
      <div className="tp-safe-top tp-hairline-b" style={{ background: "var(--m-canvas)" }}>
        <div
          style={{
            height: 52,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "0 14px 0 8px",
            gap: 8,
          }}
        >
          <button
            type="button"
            onClick={onBack}
            className="tp-tap"
            style={{
              width: 34,
              minWidth: 34,
              height: 34,
              minHeight: 34,
              borderRadius: 10,
              border: "none",
              background: "transparent",
              color: "var(--m-ink)",
            }}
          >
            <ArrowLeft size={19} strokeWidth={2} />
          </button>

          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 15.5, fontWeight: 700, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {doc.title}
            </div>
            <div style={{ fontSize: 11, color: "var(--m-ink-3)" }}>首列冻结 · 横向触控表格</div>
          </div>

          <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
            <button
              type="button"
              onClick={() => void handleCopySheet()}
              aria-label="复制表格"
              className="tp-tap"
              style={{
                height: 30,
                minHeight: 30,
                padding: "0 9px",
                borderRadius: 999,
                border: "0.5px solid var(--m-border)",
                background: copiedSheet ? "rgba(16, 185, 129, 0.14)" : "var(--m-surface)",
                color: copiedSheet ? "#059669" : "var(--m-ink)",
                fontSize: 12,
                fontWeight: 600,
                gap: 4,
              }}
            >
              {copiedSheet ? <Check size={12.5} strokeWidth={2.3} /> : <Copy size={12.5} />}
              <span>{copiedSheet ? "已复制" : "复制"}</span>
            </button>
            <button
              type="button"
              onClick={handleExportPdf}
              aria-label="导出 PDF"
              className="tp-tap"
              style={{
                height: 30,
                minHeight: 30,
                padding: "0 9px",
                borderRadius: 999,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                color: "var(--m-ink)",
                fontSize: 12,
                fontWeight: 600,
                gap: 4,
              }}
            >
              <FileDown size={12.5} />
              <span>导出 PDF</span>
            </button>
            <button
              type="button"
              disabled={exportingXlsx}
              onClick={() => void handleExportXlsx()}
              className="tp-tap"
              style={{
                height: 30,
                minHeight: 30,
                padding: "0 10px",
                borderRadius: 999,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                color: "var(--m-ink)",
                fontSize: 12,
                fontWeight: 600,
                gap: 4,
                opacity: exportingXlsx ? 0.6 : 1,
              }}
            >
              {exportingXlsx ? <Loader2 size={12.5} className="animate-spin" /> : <Download size={12.5} />}
              <span>{exportLabel ?? (exportingXlsx ? "导出中" : ".xlsx")}</span>
            </button>
            {!doc.isRemoteShared && (
              <button
                type="button"
                onClick={() => setShareSheetOpen(true)}
                className="tp-tap"
                style={{
                  height: 30,
                  minHeight: 30,
                  padding: "0 10px",
                  borderRadius: 999,
                  border: "0.5px solid var(--m-border)",
                  background: "var(--m-surface)",
                  color: "var(--m-ink)",
                  fontSize: 12,
                  fontWeight: 600,
                  gap: 4,
                }}
              >
                <Share2 size={12.5} />
                <span>共享</span>
              </button>
            )}
            {readOnly ? (
              <span
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  fontSize: 11.5,
                  padding: "3px 9px",
                  borderRadius: 999,
                  background: "var(--m-subtle)",
                  color: "var(--m-ink-2)",
                }}
              >
                <Lock size={11} /> 只读
              </span>
            ) : (
              <button
                type="button"
                onClick={() => void handleCommitDraft()}
                className="tp-tap"
                style={{
                  height: 32,
                  minHeight: 32,
                  padding: "0 13px",
                  borderRadius: 999,
                  border: "none",
                  background: "var(--m-capsule-bg)",
                  color: "var(--m-capsule-ink)",
                  fontSize: 12.5,
                  fontWeight: 600,
                  gap: 4,
                }}
              >
                {saved ? <Check size={13} /> : null}
                <span>{saved ? "已保存" : "保存"}</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {loadingFullSheet ? (
        <div
          className="tp-safe-bottom"
          style={{
            flex: 1,
            minHeight: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 8,
            color: "var(--m-ink-3)",
            fontSize: 13,
            background: "var(--m-canvas)",
          }}
        >
          <Loader2 size={15} className="animate-spin" />
          <span>正在加载表格数据…</span>
        </div>
      ) : (
        <>
          <div className="tp-hairline-b" style={{ padding: "8px 14px", background: "var(--m-canvas)", display: "flex", flexDirection: "column", gap: 8 }}>
        {tabs.length > 1 && (
          <div className="tp-capsule-strip">
            {tabs.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveTabId(t.id)}
                className={`tp-capsule-pill ${activeTab.id === t.id ? "is-active" : ""}`}
              >
                {t.title}
              </button>
            ))}
          </div>
        )}
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <span
            style={{
              minWidth: 40,
              height: 30,
              borderRadius: 8,
              background: "var(--m-subtle)",
              fontFamily: "var(--font-mono)",
              fontSize: 12,
              fontWeight: 650,
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            {coordLabel}
          </span>
          <IconButton
            label="左对齐"
            active={(activeCell.align ?? "left") === "left"}
            disabled={readOnly}
            onClick={() => void handleSetAlign("left")}
          >
            <AlignLeft size={14} />
          </IconButton>
          <IconButton
            label="居中对齐"
            active={activeCell.align === "center"}
            disabled={readOnly}
            onClick={() => void handleSetAlign("center")}
          >
            <AlignCenter size={14} />
          </IconButton>
          <IconButton
            label="右对齐"
            active={activeCell.align === "right"}
            disabled={readOnly}
            onClick={() => void handleSetAlign("right")}
          >
            <AlignRight size={14} />
          </IconButton>
          <IconButton
            label="加粗"
            active={Boolean(activeCell.bold)}
            disabled={readOnly}
            onClick={() => void handleToggleBold()}
          >
            <Bold size={14} />
          </IconButton>
          <input
            value={cellDraft}
            disabled={readOnly}
            onFocus={() => {
              isEditingCellRef.current = true;
            }}
            onBlur={() => {
              isEditingCellRef.current = false;
            }}
            aria-label="编辑单元格"
            enterKeyHint="done"
            onChange={(e) => {
              setEditError(null);
              setCellDraft(e.target.value);
            }}
            onKeyDown={(e) => {
              // IME: Enter confirms the composition, it must not commit the cell
              if (e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) void handleCommitDraft();
            }}
            placeholder="输入数值或 =SUM(...) 公式"
            style={{
              flex: 1,
              minWidth: 0,
              height: 32,
              borderRadius: 9,
              padding: "0 10px",
              border: "1px solid var(--m-border)",
              background: "var(--m-card-soft)",
              color: "var(--m-ink)",
              fontFamily: "var(--font-mono)",
              fontSize: 12.5,
              outline: "none",
            }}
          />
        </div>
      </div>

      {editError ? (
        <div role="alert" style={{ padding: "6px 14px", fontSize: 12, color: "var(--m-ink)", background: "var(--m-subtle)" }}>
          {editError}
        </div>
      ) : null}
      <MobileSheetGrid
        tab={viewTab}
        engine={engine}
        decorations={decorations}
        hiddenRows={filteredRows}
        sel={sel}
        onSelect={(r, c) => setSel({ r, c })}
      />
        </>
      )}

      <MobileShareSheet
        open={shareSheetOpen}
        resourceKind="doc"
        resourceId={doc.id}
        resourceTitle={doc.title}
        initialVisibility={doc.visibility}
        initialGrants={doc.grants ?? []}
        friends={friends}
        projects={projects}
        api={api}
        onClose={() => setShareSheetOpen(false)}
      />
    </SwipeBackScreen>
  );
}

/* ------------------------------------------------------------------------------------------------------------ */
/* Virtual grid: only the visible row window is in the DOM (100k+ rows), first column and header sticky.          */
/* ------------------------------------------------------------------------------------------------------------ */

/** ≥ 44 pt touch target per row (and so per cell). */
const M_ROW_H = 44;
const M_HEAD_H = 32;
const M_OVERSCAN = 8;
/** Wider sheets render a horizontal column window instead of every column. */
const M_COL_WINDOW_MIN = 40;
const M_COL_OVERSCAN = 3;

const M_INK: Record<SheetInk, string> = {
  "ink-primary": "var(--m-ink)",
  "ink-secondary": "var(--m-ink-2)",
  "ink-tertiary": "var(--m-ink-3)",
  "status-ok": "var(--status-online, #1f9d55)",
  "status-warn": "var(--status-warning, #c27a12)",
  "status-danger": "var(--status-danger, #d93a3a)",
};
const M_FILL: Record<Exclude<SheetFill, "none">, string> = {
  subtle: "var(--m-subtle)",
  card: "var(--m-card-soft)",
  raised: "var(--m-subtle-hover)",
  "ok-soft": "color-mix(in srgb, var(--status-online, #1f9d55) 16%, transparent)",
  "warn-soft": "color-mix(in srgb, var(--status-warning, #c27a12) 16%, transparent)",
  "danger-soft": "color-mix(in srgb, var(--status-danger, #d93a3a) 16%, transparent)",
};

function MobileSheetGrid({
  tab,
  engine,
  decorations,
  hiddenRows,
  sel,
  onSelect,
}: {
  tab: SheetTab;
  engine: SheetEngine;
  decorations: ReadonlyMap<string, CellDecoration>;
  hiddenRows: ReadonlySet<number>;
  sel: { r: number; c: number };
  onSelect: (r: number, c: number) => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewH, setViewH] = useState(720);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [viewW, setViewW] = useState(390);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => {
      if (el.clientHeight) setViewH(el.clientHeight);
      if (el.clientWidth) setViewW(el.clientWidth);
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const used = usedSize(tab);
  const colCount = Math.max(4, used.cols);
  const frozenCount = Math.max(0, Math.min(tab.frozenRows ?? 0, used.rows));
  const { frozen, rows } = useMemo(() => {
    const extraHidden = new Set(tab.hiddenRows ?? []);
    const visible = (r: number) => !hiddenRows.has(r) && !extraHidden.has(r);
    const fz: number[] = [];
    const out: number[] = [];
    for (let r = 0; r < used.rows; r++) if (visible(r)) (r < frozenCount ? fz : out).push(r);
    return { frozen: fz, rows: out };
  }, [used.rows, hiddenRows, tab.hiddenRows, frozenCount]);
  const widths = useMemo(() => Array.from({ length: colCount }, (_, c) => tab.colWidths?.[c] ?? (c === 0 ? 132 : 108)), [colCount, tab.colWidths]);
  // prefix offsets: lefts[c] = x of column c
  const lefts = useMemo(() => {
    const out = new Array<number>(colCount + 1);
    out[0] = 0;
    for (let c = 0; c < colCount; c++) out[c + 1] = out[c]! + widths[c]!;
    return out;
  }, [colCount, widths]);
  const totalW = lefts[colCount]!;
  const frozenH = frozen.length * M_ROW_H;
  const first = Math.max(0, Math.floor(scrollTop / M_ROW_H) - M_OVERSCAN);
  const last = Math.min(rows.length - 1, Math.ceil((scrollTop + viewH) / M_ROW_H) + M_OVERSCAN);

  // horizontal window: wide sheets only keep the visible columns (+ overscan) in the DOM; column A stays pinned
  const windowed = colCount > M_COL_WINDOW_MIN;
  const colRange = useMemo(() => {
    if (!windowed) return { from: 1, to: colCount - 1 };
    const x0 = scrollLeft + widths[0]!;
    const x1 = scrollLeft + viewW;
    let from = 1;
    while (from < colCount - 1 && lefts[from + 1]! <= x0) from++;
    let to = from;
    while (to < colCount - 1 && lefts[to]! < x1) to++;
    return { from: Math.max(1, from - M_COL_OVERSCAN), to: Math.min(colCount - 1, to + M_COL_OVERSCAN) };
  }, [windowed, scrollLeft, viewW, colCount, widths, lefts]);
  const cols = useMemo(() => {
    const out = [0];
    for (let c = colRange.from; c <= colRange.to; c++) out.push(c);
    return out;
  }, [colRange]);
  const leadGap = lefts[colRange.from]! - widths[0]!; // width of the skipped columns between A and the window

  const cellStyle = (w: number, c: number): React.CSSProperties => ({
    width: w,
    minWidth: w,
    height: "100%",
    padding: "0 10px",
    display: "flex",
    alignItems: "center",
    overflow: "hidden",
    whiteSpace: "nowrap",
    borderRight: "0.5px solid var(--m-hairline)",
    // first column stays pinned while panning horizontally (mobile reading position)
    ...(c === 0 ? { position: "sticky", left: 0, zIndex: 1, background: "var(--m-card-soft)", boxShadow: "1px 0 0 0 var(--m-hairline)" } : {}),
  });
  const gap = (key: string) => (leadGap > 0 ? <div key={key} aria-hidden style={{ width: leadGap, minWidth: leadGap, flexShrink: 0 }} /> : null);

  const renderRow = (r: number, style: React.CSSProperties) => (
    <div key={r} data-row={r + 1} role="row" style={{ height: M_ROW_H, width: totalW, display: "flex", borderBottom: "0.5px solid var(--m-hairline)", fontSize: 13, ...style }}>
      {cols.map((c, i) => {
        const w = widths[c]!;
        const cell = tab.rows[r]?.[c];
        const deco = decorations.get(`${r}:${c}`);
        const text = cell && cell.raw !== "" ? engine.display(tab.id, r, c, cell.displayFormat ?? cell.format) : "";
        const numeric = cell && cell.raw !== "" ? typeof engine.getValue(tab.id, r, c) === "number" : false;
        const fill = deco?.fill ?? cell?.bgColor;
        const selected = sel.r === r && sel.c === c;
        const align = cell?.align ?? (numeric ? "right" : "left");
        const node = (
          <div
            key={c}
            data-cell={formatA1Cell(r, c)}
            role="gridcell"
            aria-selected={selected}
            onClick={() => onSelect(r, c)}
            style={{
              ...cellStyle(w, c),
              justifyContent: align === "right" ? "flex-end" : align === "center" ? "center" : "flex-start",
              fontWeight: cell?.bold || deco?.bold || r < frozenCount ? 600 : 400,
              fontStyle: cell?.italic ? "italic" : undefined,
              fontVariantNumeric: "tabular-nums",
              color: deco?.ink ? M_INK[deco.ink] : cell?.textColor ? M_INK[cell.textColor] : "var(--m-ink)",
              ...(fill && fill !== "none" && c !== 0 ? { background: M_FILL[fill] } : {}),
              ...(r < frozenCount && c !== 0 ? { background: "var(--m-canvas)" } : {}),
              outline: selected ? "1.5px solid var(--m-ink)" : "none",
              outlineOffset: "-1.5px",
              cursor: "pointer",
            }}
          >
            {text}
          </div>
        );
        return i === 0 ? [node, gap(`gap_${r}`)] : node;
      })}
    </div>
  );

  return (
    <div
      ref={ref}
      data-sheet-scroll=""
      className="tp-sheet-scroll tp-safe-bottom"
      onScroll={(e) => {
        setScrollTop(e.currentTarget.scrollTop);
        setScrollLeft(e.currentTarget.scrollLeft);
      }}
      style={{ position: "relative", overscrollBehavior: "contain" }}
    >
      <div style={{ position: "relative", width: totalW, height: M_HEAD_H + frozenH + rows.length * M_ROW_H }}>
        {/* column letters + frozen data rows stay pinned at the top while the body scrolls */}
        <div data-frozen-rows="" style={{ position: "sticky", top: 0, zIndex: 3, width: totalW, background: "var(--m-card-soft)" }}>
          <div style={{ display: "flex", height: M_HEAD_H, borderBottom: "0.5px solid var(--m-hairline)", fontSize: 11, fontWeight: 600, color: "var(--m-ink-3)" }}>
            {cols.map((c, i) => {
              const head = (
                <div key={c} data-col-head={colToLetters(c)} style={{ ...cellStyle(widths[c]!, c), justifyContent: "center", ...(c === 0 ? { zIndex: 4, background: "var(--m-subtle)" } : {}) }}>
                  {colToLetters(c)}
                </div>
              );
              return i === 0 ? [head, gap("gap_head")] : head;
            })}
          </div>
          {frozen.map((r) => renderRow(r, { position: "relative", boxShadow: r === frozen[frozen.length - 1] ? "0 0.5px 0 0 var(--m-hairline)" : undefined }))}
        </div>
        {rows.slice(first, last + 1).map((r, i) => renderRow(r, { position: "absolute", top: M_HEAD_H + frozenH + (first + i) * M_ROW_H, left: 0 }))}
      </div>
    </div>
  );
}
