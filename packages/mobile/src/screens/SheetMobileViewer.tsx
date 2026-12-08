import React, { useEffect, useRef, useState } from "react";
import type { CellAlign, DocItem, Friend, Project, ProjectContentPolicy, SheetCell, SheetTab } from "@3pace/shared";
import { IconButton } from "@3pace/ui";
import { AlignCenter, AlignLeft, AlignRight, ArrowLeft, Bold, Check, Copy, Download, FileDown, Loader2, Lock, Share2 } from "lucide-react";
import type { MobileApiClient } from "../api.ts";
import { SwipeBackScreen } from "../components/SwipeBackScreen.tsx";
import { colIndexToLetter, evaluateSheetCell } from "../format.ts";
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

  useEffect(() => {
    setCellDraft(activeCell.raw);
  }, [activeTab.id, sel.r, sel.c, activeCell.raw]);

  const colCount = Math.max(4, ...activeTab.rows.map((r) => r.length));

  const mutateCell = (patch: Partial<SheetCell>): SheetTab[] | null => {
    if (readOnly) return null;
    const nextTabs = tabs.map((tab) => {
      if (tab.id !== activeTab.id) return tab;
      const nextRows = tab.rows.map((row) => [...row]);
      while (nextRows.length <= sel.r) nextRows.push([]);
      const targetRow = nextRows[sel.r]!;
      while (targetRow.length <= sel.c) targetRow.push({ raw: "" });
      targetRow[sel.c] = { ...targetRow[sel.c]!, ...patch };
      return { ...tab, rows: nextRows };
    });
    setTabs(nextTabs);
    onSaveSheetsLocal(doc.id, nextTabs);
    return nextTabs;
  };

  const handleCommitDraft = async () => {
    if (readOnly) return;
    const nextTabs = mutateCell({ raw: cellDraft });
    if (!nextTabs) return;
    await api.updateDoc(doc.id, { sheets: nextTabs });
    setSaved(true);
    setTimeout(() => setSaved(false), 1400);
  };

  const handleSetAlign = async (align: CellAlign) => {
    if (readOnly) return;
    const nextTabs = mutateCell({ align });
    if (!nextTabs) return;
    await api.updateDoc(doc.id, { sheets: nextTabs });
  };

  const handleToggleBold = async () => {
    if (readOnly) return;
    const nextTabs = mutateCell({ bold: !activeCell.bold });
    if (!nextTabs) return;
    await api.updateDoc(doc.id, { sheets: nextTabs });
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

  const coordLabel = `${colIndexToLetter(sel.c)}${sel.r + 1}`;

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
            onChange={(e) => setCellDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void handleCommitDraft();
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

      <div className="tp-sheet-scroll tp-safe-bottom">
        <table className="tp-sheet-table">
          <thead>
            <tr>
              {Array.from({ length: colCount }).map((_, cIdx) => (
                <th
                  key={cIdx}
                  className={cIdx === 0 ? "tp-sheet-frozen-col" : undefined}
                  style={{ minWidth: activeTab.colWidths[cIdx] ?? (cIdx === 0 ? 132 : 108) }}
                >
                  {colIndexToLetter(cIdx)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {activeTab.rows.map((row, rIdx) => (
              <tr key={rIdx}>
                {Array.from({ length: colCount }).map((_, cIdx) => {
                  const cell = row[cIdx];
                  const isSelected = sel.r === rIdx && sel.c === cIdx;
                  const display = evaluateSheetCell(cell, activeTab.rows);
                  return (
                    <td
                      key={cIdx}
                      onClick={() => setSel({ r: rIdx, c: cIdx })}
                      className={cIdx === 0 ? "tp-sheet-frozen-col" : undefined}
                      style={{
                        textAlign: cell?.align ?? "left",
                        fontWeight: cell?.bold || rIdx === 0 ? 600 : 400,
                        outline: isSelected ? "1.5px solid var(--m-ink)" : "none",
                        outlineOffset: "-1.5px",
                        cursor: "pointer",
                      }}
                    >
                      {display}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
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
