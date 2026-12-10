/**
 * Track 2 sheet editor (desktop). Thin orchestrator over:
 *  - the shared engine / ops in @3pace/shared (formulas, cross-sheet refs, lookups; every edit is a SheetOp);
 *  - sheet/CanvasGrid (virtual canvas grid, frozen panes, merges, IME-safe input sink);
 *  - sheet/history (op-based undo: one entry per action, exact inverse);
 *  - the 44px formula bar, the on-demand FormatInspector and the bottom SheetTabsBar;
 *  - cell-level ghost diff over pending AI reviews (per cell / column / region decisions);
 *  - the EditorSelectionCapsule sent to the docs AI thread (server re-derives it and enforces ACL).
 */
import {
  colToLetters,
  createSheetEngine,
  evaluateConditionalFormats,
  filterHiddenRows,
  formatA1Cell,
  formatA1Range,
  isSheetFill,
  isSheetInk,
  migrateSheetColors,
  parseA1Range,
  quoteSheetName,
  toLegacyCapsule,
  usedSize,
  MAX_COLS,
  type DocItem,
  type SheetCell,
  type SheetChart,
  type SheetConditionalRule,
  type SheetFill,
  type SheetInk,
  type SheetOp,
  type SheetStyle,
  type SheetTab,
} from "@3pace/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAppState } from "../../state/AppStateContext.tsx";
import { copyItemsToSystemClipboard, desktopApi } from "../../lib/api.ts";
import { ForwardMessageModal, type ForwardMessageTarget } from "../messages/ForwardMessageModal.tsx";
import { useEditorShellHistory } from "./shell/editorShellBridge.tsx";
import { useHeadVersionId } from "./shell/headVersion.ts";
import { SheetToolbar, type RichSheetCell, type SheetViewMode } from "./SheetToolbar.tsx";
import { CanvasGrid, selectionRect, type GridSelection } from "./sheet/CanvasGrid.tsx";
import { ChartLayer } from "./sheet/ChartLayer.tsx";
import { FormatInspector } from "./sheet/FormatInspector.tsx";
import { GhostDiffCard, type GhostScope } from "./sheet/GhostDiffCard.tsx";
import { ghostBeforeDisplay, ghostCellsFor, hunkIdsForGroup, type GhostCell } from "./sheet/ghostDiff.ts";
import { SheetHistory } from "./sheet/history.ts";
import { SheetSaveSync } from "./sheet/sheetSaveSync.ts";
import { KanbanView } from "./sheet/KanbanView.tsx";
import { buildSheetCapsule } from "./sheet/sheetCapsule.ts";
import { publishSheetSelection } from "./sheet/sheetSelection.ts";
import { SheetTabsBar } from "./sheet/SheetTabsBar.tsx";
import { API_ORIGIN, downloadCsv, downloadPdf, downloadXlsx, importSpreadsheet, sheetPlainSummary } from "./sheet/sheetIo.ts";
import type { GridAction } from "./sheet/keymap.ts";

const EMPTY_TAB: SheetTab = { id: "sheet-1", title: "Sheet1", frozenRows: 0, frozenCols: 0, colWidths: {}, rows: [[{ raw: "" }]] };
const MAX_CLEAR_CELLS = 20_000;

/** Defaults + legacy hex colours → tokens; returns the input array untouched when nothing changes. */
function normalizeSheets(input: SheetTab[] | undefined): SheetTab[] {
  if (!input?.length) return [EMPTY_TAB];
  let changed = false;
  const base = input.map((t, i) => {
    if (t.id && t.title && Array.isArray(t.rows) && t.rows.length && t.colWidths && typeof t.frozenRows === "number" && typeof t.frozenCols === "number") return t;
    changed = true;
    return {
      ...t,
      id: t.id || `sheet-${i + 1}`,
      title: t.title || `Sheet${i + 1}`,
      frozenRows: t.frozenRows ?? 0,
      frozenCols: t.frozenCols ?? 0,
      colWidths: t.colWidths ?? {},
      rows: Array.isArray(t.rows) && t.rows.length ? t.rows : [[{ raw: "" }]],
    };
  });
  const migrated = migrateSheetColors(base);
  if (!changed && migrated.every((t, i) => t === input[i])) return input;
  return migrated;
}

const styleFromPatch = (patch: Partial<RichSheetCell>): SheetStyle => {
  const s: SheetStyle = {};
  if (patch.bold !== undefined) s.bold = patch.bold;
  if (patch.italic !== undefined) s.italic = patch.italic;
  if (patch.align !== undefined) s.align = patch.align;
  if (patch.wrap !== undefined) s.wrap = patch.wrap;
  if (patch.displayFormat !== undefined) s.displayFormat = patch.displayFormat;
  if ("textColor" in patch) s.textColor = patch.textColor && isSheetInk(patch.textColor) ? patch.textColor : null;
  if ("bgColor" in patch) s.bgColor = patch.bgColor && isSheetFill(patch.bgColor) ? patch.bgColor : null;
  return s;
};

export function SheetEditor({
  doc,
  readOnly = false,
  onSaveSheets,
}: {
  doc: DocItem;
  readOnly?: boolean;
  onSaveSheets?: (sheets: SheetTab[]) => Promise<void> | void;
}) {
  const app = useAppState();
  const { snapshot, theme, setDocsSelectionLabel, refreshSnapshot, openDocInWorkspace, sendMessage, setDocsAiPanelOpen, setCapsuleDetached, docsAiThreadId } = app;
  const onSaveSheetsRef = useRef(onSaveSheets);
  onSaveSheetsRef.current = onSaveSheets;
  const headVersionId = useHeadVersionId(onSaveSheets ? null : doc.id);

  /* ---------------------------------------------------------------- workbook state (single source: doc.sheets) */
  const [sheets, setSheets] = useState<SheetTab[]>(() => normalizeSheets(doc.sheets));
  const sheetsRef = useRef(sheets);
  const committedRef = useRef<SheetTab[] | undefined>(doc.sheets);
  const historyRef = useRef(new SheetHistory(200));
  const [historyTick, setHistoryTick] = useState(0);

  const [notice, setNotice] = useState<string | null>(null);
  const flash = useCallback((msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice((cur) => (cur === msg ? null : cur)), 3200);
  }, []);

  // saves carry their base (per-cell patch against the last server-confirmed workbook): another device's edits to
  // other cells are merged in, never overwritten; server state that differs from ours (AI write, remote peer,
  // restore, a merge) replaces the local workbook with pending edits rebased on top and resets local history
  const adoptRef = useRef<(merged: SheetTab[]) => void>(() => {});
  adoptRef.current = (merged) => {
    const next = normalizeSheets(merged);
    sheetsRef.current = next;
    setSheets(next);
    historyRef.current.clear();
    setHistoryTick((t) => t + 1);
  };
  const flashRef = useRef(flash);
  flashRef.current = flash;
  const sync = useMemo(
    () =>
      new SheetSaveSync({
        base: doc.sheets ?? [],
        send: (save) => desktopApi.patchSheet(doc.id, save as unknown as Record<string, unknown>),
        onLocal: (merged) => adoptRef.current(merged),
        onNotice: (msg) => flashRef.current(msg),
      }),
    // one sync per open document; later server states arrive through receive()
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [doc.id],
  );

  useEffect(() => {
    if (doc.sheets === committedRef.current) return;
    committedRef.current = doc.sheets;
    if (onSaveSheetsRef.current) {
      if (doc.sheets && doc.sheets === sheetsRef.current) return;
      const normalized = normalizeSheets(doc.sheets);
      sheetsRef.current = normalized;
      setSheets(normalized);
    } else {
      sync.receive(doc.sheets ?? []);
    }
  }, [doc.sheets, sync]);

  const persist = useCallback(
    (next: SheetTab[]) => {
      sheetsRef.current = next;
      setSheets(next);
      setHistoryTick((t) => t + 1);
      if (onSaveSheetsRef.current) {
        void onSaveSheetsRef.current(next);
      } else {
        sync.setLocal(next);
      }
    },
    [sync],
  );

  const commit = useCallback(
    (ops: SheetOp[], label: string): boolean => {
      if (readOnly || !ops.length) return false;
      const next = historyRef.current.apply(sheetsRef.current, ops, label);
      if (!next) {
        flash("无法应用该操作（公式有误或超出限制）");
        return false;
      }
      persist(next);
      return true;
    },
    [flash, persist, readOnly],
  );

  const undo = useCallback(() => {
    const next = historyRef.current.undo(sheetsRef.current);
    if (next) persist(next);
    else setHistoryTick((t) => t + 1);
  }, [persist]);
  const redo = useCallback(() => {
    const next = historyRef.current.redo(sheetsRef.current);
    if (next) persist(next);
    else setHistoryTick((t) => t + 1);
  }, [persist]);
  void historyTick;
  useEditorShellHistory({ canUndo: !readOnly && historyRef.current.canUndo, canRedo: !readOnly && historyRef.current.canRedo, onUndo: undo, onRedo: redo });

  /* ---------------------------------------------------------------- active sheet, engine, derived views */
  const [activeId, setActiveId] = useState(sheets[0]!.id);
  const tab = sheets.find((t) => t.id === activeId) ?? sheets[0]!;
  const sheetRef = { id: tab.id };
  const engine = useMemo(() => createSheetEngine(sheets), [sheets]);
  const decorations = useMemo(() => evaluateConditionalFormats(sheets, tab.id, engine), [sheets, tab.id, engine]);
  const filteredRows = useMemo(() => filterHiddenRows(sheets, tab.id, engine), [sheets, tab.id, engine]);
  const used = usedSize(tab);
  const rowCount = Math.max(used.rows + 60, 200);
  const colCount = Math.min(MAX_COLS, Math.max(used.cols + 8, 26));

  const [sel, setSel] = useState<GridSelection>({ anchor: { r: 0, c: 0 }, focus: { r: 0, c: 0 } });
  const rect = selectionRect(sel);
  const selA1 = formatA1Range({ sheet: null, ...rect });
  const focusA1 = formatA1Cell(sel.focus.r, sel.focus.c);
  const primary: SheetCell = tab.rows[sel.focus.r]?.[sel.focus.c] ?? { raw: "" };
  const selectionLabel = `${quoteSheetName(tab.title)}!${selA1}`;

  useEffect(() => {
    setDocsSelectionLabel?.(selectionLabel);
  }, [selectionLabel, setDocsSelectionLabel]);
  // the structured selection (sheet id + A1 range + base version) is the single source for every AI sender; its
  // excerpt stays empty: the server recomputes it from its own copy after authorising the read
  useEffect(() => {
    publishSheetSelection(doc.id, {
      v: 1,
      editorKind: "sheet",
      source: "doc",
      targetId: doc.id,
      title: doc.title,
      baseVersionId: headVersionId,
      anchor: { kind: "cells", sheetId: tab.id, range: selA1 },
      excerpt: "",
      label: selectionLabel,
    });
  }, [doc.id, doc.title, tab.id, selA1, selectionLabel, headVersionId]);
  useEffect(() => () => publishSheetSelection(doc.id, null), [doc.id]);

  /* ---------------------------------------------------------------- editing (in-cell sink + formula bar share one draft) */
  const sinkRef = useRef<HTMLTextAreaElement | null>(null);
  const [editing, setEditing] = useState<{ r: number; c: number } | null>(null);
  const [draft, setDraftState] = useState("");
  const draftRef = useRef("");
  const pickRef = useRef<{ from: number } | null>(null);
  const setDraft = (v: string) => {
    draftRef.current = v;
    setDraftState(v);
  };

  const endEdit = () => {
    setEditing(null);
    setDraft("");
    pickRef.current = null;
    if (sinkRef.current) sinkRef.current.value = "";
  };

  const beginEdit = (seed: string) => {
    if (readOnly) return;
    setEditing({ r: sel.focus.r, c: sel.focus.c });
    pickRef.current = null;
    setDraft(seed);
  };

  const editExisting = () => {
    if (readOnly) return;
    const raw = primary.raw ?? "";
    setEditing({ r: sel.focus.r, c: sel.focus.c });
    setDraft(raw);
    const s = sinkRef.current;
    if (s) {
      s.value = raw;
      s.focus({ preventScroll: true });
      s.setSelectionRange(raw.length, raw.length);
    }
  };

  const moveFocus = (dr: number, dc: number) => {
    const r = Math.max(0, Math.min(rowCount - 1, sel.focus.r + dr));
    const c = Math.max(0, Math.min(colCount - 1, sel.focus.c + dc));
    setSel({ anchor: { r, c }, focus: { r, c } });
  };

  const commitEdit = (dr: number, dc: number) => {
    if (!editing) return;
    const value = draftRef.current;
    const before = tab.rows[editing.r]?.[editing.c]?.raw ?? "";
    if (value !== before) {
      const ok = commit([{ op: "set_cells", sheet: sheetRef, range: formatA1Cell(editing.r, editing.c), values: [[value]] }], `编辑 ${formatA1Cell(editing.r, editing.c)}`);
      if (!ok) return; // keep the editor open so the formula can be fixed
    }
    endEdit();
    if (dr || dc) moveFocus(dr, dc);
    sinkRef.current?.focus({ preventScroll: true });
  };

  const pickReference = (s: GridSelection): boolean => {
    const d = draftRef.current;
    if (!editing || !d.startsWith("=")) return false;
    const r = selectionRect(s);
    const a1 = formatA1Range({ sheet: null, ...r });
    let next: string;
    if (pickRef.current) next = d.slice(0, pickRef.current.from) + a1;
    else if (/[=(,+\-*/^&<>:;]$/.test(d)) {
      pickRef.current = { from: d.length };
      next = d + a1;
    } else return false;
    setDraft(next);
    if (sinkRef.current) sinkRef.current.value = next;
    return true;
  };

  /* ---------------------------------------------------------------- actions */
  const styleSelection = (style: SheetStyle, label = "格式") => commit([{ op: "set_format", sheet: sheetRef, range: selA1, style }], label);

  const onAction = (a: GridAction) => {
    switch (a.type) {
      case "move": {
        const from = sel.focus;
        let r = from.r + a.dr;
        let c = from.c + a.dc;
        if (a.jump) {
          r = a.dr > 0 ? Math.max(0, used.rows - 1) : a.dr < 0 ? 0 : from.r;
          c = a.dc > 0 ? Math.max(0, used.cols - 1) : a.dc < 0 ? 0 : from.c;
        }
        r = Math.max(0, Math.min(rowCount - 1, r));
        c = Math.max(0, Math.min(colCount - 1, c));
        setSel(a.extend ? { anchor: sel.anchor, focus: { r, c } } : { anchor: { r, c }, focus: { r, c } });
        return;
      }
      case "clear": {
        const r2 = Math.min(rect.r2, used.rows - 1);
        const c2 = Math.min(rect.c2, used.cols - 1);
        if (r2 < rect.r1 || c2 < rect.c1) return;
        if ((r2 - rect.r1 + 1) * (c2 - rect.c1 + 1) > MAX_CLEAR_CELLS) return flash("选区过大，请分批清除");
        const values = Array.from({ length: r2 - rect.r1 + 1 }, () => Array.from({ length: c2 - rect.c1 + 1 }, () => ""));
        commit([{ op: "set_cells", sheet: sheetRef, range: formatA1Range({ sheet: null, r1: rect.r1, c1: rect.c1, r2, c2 }), values }], "清除");
        return;
      }
      case "undo":
        return undo();
      case "redo":
        return redo();
      case "style":
        styleSelection(a.patch === "bold" ? { bold: !primary.bold } : { italic: !primary.italic });
        return;
      case "selectAll":
        setSel({ anchor: { r: 0, c: 0 }, focus: { r: Math.max(0, used.rows - 1), c: Math.max(0, used.cols - 1) } });
        return;
      default:
        return;
    }
  };

  const copyText = (cut: boolean): string => {
    const lines: string[] = [];
    const r2 = Math.min(rect.r2, used.rows - 1, rect.r1 + 5000);
    const c2 = Math.min(rect.c2, used.cols - 1);
    for (let r = rect.r1; r <= r2; r++) {
      const vals: string[] = [];
      for (let c = rect.c1; c <= c2; c++) {
        const cell = tab.rows[r]?.[c];
        vals.push(cell && cell.raw !== "" ? engine.display(tab.id, r, c, cell.displayFormat ?? cell.format) : "");
      }
      lines.push(vals.join("\t"));
    }
    if (cut) onAction({ type: "clear" });
    return lines.join("\n");
  };

  const pasteText = (text: string) => {
    const rowsIn = text.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n").map((l) => l.split("\t"));
    if (!rowsIn.length) return;
    const width = Math.max(...rowsIn.map((r) => r.length));
    const values = rowsIn.map((r) => Array.from({ length: width }, (_, i) => r[i] ?? ""));
    commit(
      [{ op: "set_cells", sheet: sheetRef, range: formatA1Range({ sheet: null, r1: sel.focus.r, c1: sel.focus.c, r2: sel.focus.r + values.length - 1, c2: sel.focus.c + width - 1 }), values }],
      "粘贴",
    );
  };

  const [liveWidths, setLiveWidths] = useState<Record<number, number>>({});
  const widthTimer = useRef<number | null>(null);
  const onColResize = (c: number, px: number) => {
    setLiveWidths((w) => ({ ...w, [c]: px }));
    if (widthTimer.current) window.clearTimeout(widthTimer.current);
    widthTimer.current = window.setTimeout(() => {
      setLiveWidths({});
      commit([{ op: "set_col_width", sheet: sheetRef, col: c, width: Math.round(px) }], `列宽 ${colToLetters(c)}`);
    }, 260);
  };
  const gridTab = Object.keys(liveWidths).length ? { ...tab, colWidths: { ...tab.colWidths, ...liveWidths } } : tab;

  const tabIndex = sheets.findIndex((t) => t.id === tab.id);
  const replaceTab = (patch: Partial<SheetTab>, label: string) => commit([{ op: "restore_tab", index: tabIndex, tab: { ...tab, ...patch } }], label);

  const usedRange = formatA1Range({ sheet: null, r1: 0, c1: 0, r2: Math.max(0, used.rows - 1), c2: Math.max(0, used.cols - 1) });
  const toggleFilter = () =>
    commit([{ op: "set_filter", sheet: sheetRef, filter: tab.filter ? null : { range: rect.r1 === rect.r2 && rect.c1 === rect.c2 ? usedRange : selA1, criteria: {} } }], tab.filter ? "关闭筛选" : "开启筛选");
  const filterColumn = (text: string) => {
    const f = tab.filter;
    const fr = f ? parseA1Range(f.range) : null;
    if (!f || !fr) return;
    const offset = sel.focus.c - fr.c1;
    if (offset < 0 || sel.focus.c > fr.c2) return flash("请先选中筛选区域内的列");
    const criteria = { ...f.criteria };
    if (text.trim()) criteria[offset] = { op: "contains", arg: text.trim() };
    else delete criteria[offset];
    commit([{ op: "set_filter", sheet: sheetRef, filter: { ...f, criteria } }], "筛选");
  };

  const sortCol = (dir: "asc" | "desc") => {
    const header = (tab.frozenRows ?? 0) > 0 ? 1 : 0;
    if (used.rows - header < 2) return;
    commit(
      [{ op: "sort_range", sheet: sheetRef, range: formatA1Range({ sheet: null, r1: header, c1: 0, r2: used.rows - 1, c2: Math.max(0, used.cols - 1) }), byCol: sel.focus.c, desc: dir === "desc" }],
      "排序",
    );
  };

  /* ---------------------------------------------------------------- tabs */
  const addSheet = () => {
    const titles = new Set(sheets.map((t) => t.title.toLowerCase()));
    let n = sheets.length + 1;
    while (titles.has(`sheet${n}`)) n++;
    if (commit([{ op: "add_sheet", title: `Sheet${n}`, afterSheet: { id: tab.id } }], "新建工作表")) {
      const created = sheetsRef.current.find((t) => !sheets.some((s) => s.id === t.id));
      if (created) switchSheet(created.id);
    }
  };
  const switchSheet = (id: string) => {
    if (editing) commitEdit(0, 0);
    setActiveId(id);
    setSel({ anchor: { r: 0, c: 0 }, focus: { r: 0, c: 0 } });
  };

  /* ---------------------------------------------------------------- ghost diff */
  const ghosts = useMemo(() => ghostCellsFor(snapshot?.reviewDiffs, doc.id, tab.id), [snapshot?.reviewDiffs, doc.id, tab.id]);
  const [hover, setHover] = useState<{ g: GhostCell; x: number; y: number } | null>(null);
  const hoverTimer = useRef<number | null>(null);
  const [deciding, setDeciding] = useState(false);
  const holdHover = () => {
    if (hoverTimer.current) window.clearTimeout(hoverTimer.current);
  };
  const releaseHover = () => {
    holdHover();
    hoverTimer.current = window.setTimeout(() => setHover(null), 220);
  };
  const decide = async (g: GhostCell, scope: GhostScope, decision: "accept" | "reject") => {
    setDeciding(true);
    try {
      const ids = scope === "cell" ? [g.hunkId] : hunkIdsForGroup(ghosts, g, scope);
      const url =
        scope === "cell"
          ? `${API_ORIGIN}/api/reviews/${encodeURIComponent(g.reviewId)}/hunks/${encodeURIComponent(g.hunkId)}`
          : `${API_ORIGIN}/api/reviews/${encodeURIComponent(g.reviewId)}/hunks-batch`;
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(scope === "cell" ? { decision } : { hunkIds: ids, decision }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; code?: string; status?: string; message?: string };
      if (data.status === "confirmation_required") flash("需要授权，已发送确认请求");
      else if (res.status === 409 || data.code === "DIFF_STALE") flash("表格已被修改，这些 AI 改动已过期");
      else if (!res.ok || data.ok === false) flash(data.message || "操作失败");
      else flash(decision === "accept" ? `已接受 ${ids.length} 处改动` : `已还原 ${ids.length} 处改动`);
      setHover(null);
      void refreshSnapshot?.();
    } finally {
      setDeciding(false);
    }
  };
  // old value = the old raw substituted back into its own cell, evaluated in an isolated engine
  const ghostBefore = (g: GhostCell) => ghostBeforeDisplay(sheets, g);

  /* ---------------------------------------------------------------- AI capsule */
  const sendSelectionToAi = async () => {
    // the excerpt is server-rendered for authorised readers only, so the client never ships cell values
    const capsule = { ...buildSheetCapsule({ docId: doc.id, docTitle: doc.title, sheets, sheetId: tab.id, range: rect, headVersionId }), excerpt: "" };
    const legacy = toLegacyCapsule(capsule);
    setDocsSelectionLabel?.(legacy.selectionLabel ?? capsule.label);
    setCapsuleDetached?.(false);
    setDocsAiPanelOpen?.(true);
    const threadId = docsAiThreadId || snapshot?.groups?.[0]?.threadId || snapshot?.bots?.[0]?.dmThreadId || snapshot?.threads?.[0]?.id || "";
    if (!threadId) return flash("未找到活跃 AI 对话，请先打开侧边 AI 面板");
    // cell content never travels in the chat text: the capsule carries the range, the server renders the excerpt
    // for readers it authorised
    const prompt = `请基于表格《${doc.title}》的所选区域 ${capsule.label} 协助分析。需要修改时，请先用 read_doc（range: "${capsule.label}"）读取，再用 sheet_apply_ops 带上 baseVersionId 原子写入。`;
    await sendMessage(threadId, prompt, { contextCapsule: legacy, contextCapsules: [capsule] });
  };

  /* ---------------------------------------------------------------- import / export */
  const [busy, setBusy] = useState<"import" | "xlsx" | "pdf" | null>(null);
  const [forwardTarget, setForwardTarget] = useState<ForwardMessageTarget | null>(null);
  const [copied, setCopied] = useState(false);
  const [viewMode, setViewMode] = useState<SheetViewMode>("table");
  const [inspectorOpen, setInspectorOpen] = useState(false);

  const exportXlsx = async () => {
    setBusy("xlsx");
    const out = await downloadXlsx(doc, Math.max(0, tabIndex));
    setBusy(null);
    if (!out.ok) downloadCsv(doc, tab, engine);
    flash(out.ok ? out.notice : `${out.notice}，已改为导出当前表 CSV`);
  };
  const exportPdf = async () => {
    setBusy("pdf");
    const msg = await downloadPdf(doc, tab, engine);
    setBusy(null);
    if (msg) flash(msg);
  };
  const importFile = async (file: File) => {
    setBusy("import");
    const out = await importSpreadsheet(file, doc.projectId ?? null);
    setBusy(null);
    if (!out.ok) return flash(out.message);
    await refreshSnapshot?.();
    openDocInWorkspace?.(out.doc.id);
    flash(out.warnings.length ? `已导入「${out.doc.title}」：${out.warnings[0]}` : `已导入并打开「${out.doc.title}」`);
  };
  const copySheet = async () => {
    const res = await copyItemsToSystemClipboard({ docIds: [doc.id], fallbackText: sheetPlainSummary(tab, engine) || doc.title || "表格" });
    if (res.ok) {
      setCopied(true);
      flash("已复制，可直接 ⌘V 粘贴");
      window.setTimeout(() => setCopied(false), 1800);
    }
  };

  /* ---------------------------------------------------------------- render */
  const formulaValue = editing ? draft : primary.raw ?? "";
  const activeFilterText = (() => {
    const fr = tab.filter ? parseA1Range(tab.filter.range) : null;
    return fr && tab.filter ? tab.filter.criteria[sel.focus.c - fr.c1]?.arg ?? "" : "";
  })();

  return (
    <div
      className="flex h-full min-h-0 flex-col"
      style={{ background: "var(--bg-canvas)" }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !editing && inspectorOpen) setInspectorOpen(false);
      }}
    >
      <SheetToolbar
        isDark={theme === "dark"}
        readOnly={readOnly}
        viewMode={viewMode}
        onChangeViewMode={setViewMode}
        coordLabel={focusA1}
        primaryCell={primary}
        formulaValue={formulaValue}
        frozenFirstRow={(tab.frozenRows ?? 0) > 0}
        canDeleteRow={used.rows > 1}
        canDeleteCol={used.cols > 1}
        importing={busy === "import"}
        exporting={busy === "xlsx"}
        exportingPdf={busy === "pdf"}
        copied={copied}
        onFormulaFocus={() => {
          if (!editing) {
            setEditing({ r: sel.focus.r, c: sel.focus.c });
            setDraft(primary.raw ?? "");
          }
        }}
        onFormulaChange={(v) => {
          pickRef.current = null;
          setDraft(v);
          if (sinkRef.current) sinkRef.current.value = v;
        }}
        onFormulaCommit={(down) => commitEdit(down ? 1 : 0, 0)}
        onFormulaCancel={() => {
          endEdit();
          sinkRef.current?.focus({ preventScroll: true });
        }}
        onApplyStyle={(patch) => styleSelection(styleFromPatch(patch))}
        onToggleFreezeRow={(freeze) => commit([{ op: "set_freeze", sheet: sheetRef, rows: freeze ? 1 : 0, cols: tab.frozenCols ?? 0 }], "冻结")}
        onSortCol={sortCol}
        onInsertRow={() => commit([{ op: "insert_rows", sheet: sheetRef, at: rect.r2 + 1, count: 1 }], "插入行")}
        onInsertCol={() => commit([{ op: "insert_cols", sheet: sheetRef, at: rect.c2 + 1, count: 1 }], "插入列")}
        onDeleteSelectedRows={() => commit([{ op: "delete_rows", sheet: sheetRef, at: rect.r1, count: Math.max(1, Math.min(rect.r2, used.rows - 1) - rect.r1 + 1) }], "删除行")}
        onDeleteSelectedCols={() => commit([{ op: "delete_cols", sheet: sheetRef, at: rect.c1, count: Math.max(1, Math.min(rect.c2, used.cols - 1) - rect.c1 + 1) }], "删除列")}
        onImportFile={(f) => void importFile(f)}
        onCopySheet={() => void copySheet()}
        onForwardSheet={() => {
          const summary = sheetPlainSummary(tab, engine);
          setForwardTarget({ title: doc.title || tab.title, text: summary ? `【表格】${doc.title || tab.title}\n\n${summary.slice(0, 2200)}` : doc.title || "表格" });
        }}
        onExportPdf={() => void exportPdf()}
        onExportXlsx={() => void exportXlsx()}
        onExportCsv={() => downloadCsv(doc, tab, engine)}
        inspectorOpen={inspectorOpen}
        onToggleInspector={() => setInspectorOpen((o) => !o)}
        filterActive={!!tab.filter}
        onToggleFilter={toggleFilter}
        onSendSelectionToAi={() => void sendSelectionToAi()}
        onJumpTo={(ref) => {
          const p = parseA1Range(ref);
          if (!p) return false;
          const target = p.sheet ? sheets.find((t) => t.title.toLowerCase() === p.sheet!.toLowerCase()) : tab;
          if (!target) return false;
          endEdit();
          if (target.id !== tab.id) setActiveId(target.id);
          setSel({ anchor: { r: p.r1, c: p.c1 }, focus: { r: p.r2, c: p.c2 } });
          sinkRef.current?.focus({ preventScroll: true });
          window.requestAnimationFrame(() => sinkRef.current?.focus({ preventScroll: true }));
          return true;
        }}
      />

      <div className="flex min-h-0 flex-1">
        {viewMode === "kanban" ? (
          <KanbanView tab={tab} engine={engine} readOnly={readOnly} onMove={(r, c, value) => commit([{ op: "set_cells", sheet: sheetRef, range: formatA1Cell(r, c), values: [[value]] }], "移动卡片")} />
        ) : (
          <CanvasGrid
            tab={gridTab}
            engine={engine}
            rowCount={rowCount}
            colCount={colCount}
            hiddenRows={filteredRows}
            decorations={decorations}
            ghosts={ghosts}
            selection={sel}
            editing={editing}
            readOnly={readOnly}
            sinkRef={sinkRef}
            themeKey={theme}
            onSelect={setSel}
            onBeginEdit={beginEdit}
            onEditExisting={editExisting}
            onDraft={(t) => {
              pickRef.current = null;
              setDraft(t);
            }}
            onCommit={commitEdit}
            onCancel={endEdit}
            onAction={onAction}
            onColResize={onColResize}
            onPickReference={pickReference}
            onGhostHover={(g, r) => {
              if (g && r) {
                holdHover();
                setHover({ g, x: Math.min(r.right + 6, (typeof window !== "undefined" ? window.innerWidth : 1200) - 310), y: r.top });
              } else if (hover) releaseHover();
            }}
            onCopyText={copyText}
            onPasteText={pasteText}
          >
            {(geo) => (
              <ChartLayer
                tab={tab}
                sheets={sheets}
                engine={engine}
                cols={geo.cols}
                rows={geo.rows}
                headW={geo.headW}
                headH={geo.headH}
                readOnly={readOnly}
                onRemove={(id) => replaceTab({ charts: (tab.charts ?? []).filter((c) => c.id !== id) }, "删除图表")}
              />
            )}
          </CanvasGrid>
        )}
        {inspectorOpen ? (
          <FormatInspector
            cell={primary}
            tab={tab}
            selectionA1={selA1}
            readOnly={readOnly}
            activeFilterText={activeFilterText}
            onClose={() => setInspectorOpen(false)}
            onStyle={(s) => styleSelection(s)}
            onInsertRows={() => commit([{ op: "insert_rows", sheet: sheetRef, at: rect.r2 + 1, count: 1 }], "插入行")}
            onInsertCols={() => commit([{ op: "insert_cols", sheet: sheetRef, at: rect.c2 + 1, count: 1 }], "插入列")}
            onDeleteRows={() => commit([{ op: "delete_rows", sheet: sheetRef, at: rect.r1, count: Math.max(1, Math.min(rect.r2, used.rows - 1) - rect.r1 + 1) }], "删除行")}
            onDeleteCols={() => commit([{ op: "delete_cols", sheet: sheetRef, at: rect.c1, count: Math.max(1, Math.min(rect.c2, used.cols - 1) - rect.c1 + 1) }], "删除列")}
            onMerge={() => (rect.r1 === rect.r2 && rect.c1 === rect.c2 ? flash("请先选中多个单元格") : commit([{ op: "merge_cells", sheet: sheetRef, range: selA1 }], "合并"))}
            onUnmerge={() => commit([{ op: "unmerge_cells", sheet: sheetRef, range: selA1 }], "取消合并")}
            onFreeze={(rows, cols) => commit([{ op: "set_freeze", sheet: sheetRef, rows, cols }], "冻结")}
            onToggleFilter={toggleFilter}
            onFilterColumn={filterColumn}
            onAddConditional={(rule: SheetConditionalRule, style: { ink?: SheetInk; fill?: SheetFill; bold?: boolean }) =>
              commit([{ op: "add_conditional_format", sheet: sheetRef, rule: { range: selA1, rule, style } }], "条件格式")
            }
            onRemoveConditional={(id) => replaceTab({ conditionalFormats: (tab.conditionalFormats ?? []).filter((c) => c.id !== id) }, "删除条件格式")}
            onAddChart={(kind: SheetChart["kind"]) =>
              commit(
                [{ op: "add_chart", sheet: sheetRef, chart: { kind, source: rect.r1 === rect.r2 && rect.c1 === rect.c2 ? usedRange : selA1, anchor: { row: rect.r1, col: Math.min(colCount - 1, rect.c2 + 2), w: 420, h: 260 } } }],
                "插入图表",
              )
            }
            onSendToAi={() => void sendSelectionToAi()}
          />
        ) : null}
      </div>

      <SheetTabsBar
        tabs={sheets.map((t) => ({ id: t.id, title: t.title }))}
        activeId={tab.id}
        readOnly={readOnly}
        onSelect={switchSheet}
        onAdd={addSheet}
        onRename={(id, title) => commit([{ op: "rename_sheet", sheet: { id }, title }], "重命名工作表")}
        onDelete={(id) => {
          if (commit([{ op: "delete_sheet", sheet: { id } }], "删除工作表") && id === tab.id) switchSheet(sheetsRef.current[0]!.id);
        }}
      />

      {hover ? (
        <GhostDiffCard
          ghost={hover.g}
          x={hover.x}
          y={hover.y}
          beforeDisplay={ghostBefore(hover.g)}
          afterDisplay={engine.display(tab.id, hover.g.r, hover.g.c)}
          busy={deciding}
          readOnly={readOnly}
          onDecide={(scope, decision) => void decide(hover.g, scope, decision)}
          onPointerEnter={holdHover}
          onPointerLeave={releaseHover}
        />
      ) : null}

      {notice ? (
        <div role="status" aria-live="polite" className="pointer-events-none fixed bottom-14 left-1/2 z-50 -translate-x-1/2 rounded-full px-4 py-2 text-[12px]" style={{ background: "var(--accent)", color: "var(--accent-ink)", boxShadow: "var(--shadow-float)" }}>
          {notice}
        </div>
      ) : null}

      {forwardTarget ? <ForwardMessageModal target={forwardTarget} onClose={() => setForwardTarget(null)} /> : null}
    </div>
  );
}
