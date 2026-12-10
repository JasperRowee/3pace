import type { DocItem, SheetTab, UnifiedDocPage, UnifiedDocPageKind } from "@3pace/shared";
import { cn } from "@3pace/ui";
import {
  FileSpreadsheet,
  FileText,
  FileType2,
  Loader2,
  Plus,
  Upload,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { desktopApi } from "../../../lib/api.ts";
import { useAppState } from "../../../state/AppStateContext.tsx";
import { PdfFileViewer } from "../PdfFileViewer.tsx";
import { SheetEditor } from "../SheetEditor.tsx";
import { getDefaultDocCreatePayload } from "../docTemplates.ts";
import { CleanPdfTemplateView } from "./CleanPdfTemplateView.tsx";
import { RichDocEditor } from "./RichDocEditor.tsx";

export type UnifiedPageKind = UnifiedDocPageKind;

interface UnifiedPageEntry {
  id: string;
  kind: UnifiedPageKind;
  title: string;
  /** If backed by a real DocItem in snapshot.docs */
  sourceDocId?: string;
  /** If this tab represents a specific sheet tab inside a Sheet DocItem */
  sheetTabId?: string;
  /** For embedded independent pages in this multi-page doc */
  localDoc?: DocItem;
}

export function isUnifiedDocumentKind(doc: DocItem): boolean {
  if (doc.kind === "doc" || doc.kind === "sheet" || doc.kind === "pdf" || doc.kind === "pdf_template") {
    return true;
  }
  const ext = ((doc as { fileName?: string | null }).fileName || doc.title || "").toLowerCase();
  return ext.endsWith(".pdf");
}

function pageKindOfDoc(doc: DocItem): UnifiedPageKind {
  if (doc.kind === "sheet") return "sheet";
  if (doc.kind === "pdf_template") return "pdf_template";
  if (doc.kind === "pdf") return "pdf";
  const ext = ((doc as { fileName?: string | null }).fileName || doc.title || "").toLowerCase();
  if (ext.endsWith(".pdf")) return "pdf";
  return "doc";
}

function isBlobUrl(url: string | null | undefined): boolean {
  return typeof url === "string" && url.trim().toLowerCase().startsWith("blob:");
}

function storageKey(rootDocId: string) {
  return `3pace-unified-bottom-pages:${rootDocId}`;
}

function readFileBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const s = typeof reader.result === "string" ? reader.result : "";
      resolve(s.slice(s.indexOf(",") + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error("读取文件失败"));
    reader.readAsDataURL(file);
  });
}

function buildRootEntries(rootDoc: DocItem): UnifiedPageEntry[] {
  const rootKind = pageKindOfDoc(rootDoc);
  if (rootKind === "sheet" && Array.isArray(rootDoc.sheets) && rootDoc.sheets.length > 0) {
    return rootDoc.sheets.map((s) => ({
      id: `${rootDoc.id}::sheet::${s.id}`,
      kind: "sheet" as const,
      title: s.title || "工作表",
      sourceDocId: rootDoc.id,
      sheetTabId: s.id,
    }));
  }
  return [
    {
      id: rootDoc.id,
      kind: rootKind,
      title: rootDoc.title || (rootKind === "sheet" ? "数据表格" : rootKind === "pdf" ? "PDF 页面" : "正文"),
      sourceDocId: rootDoc.id,
    },
  ];
}

function hydratePersistedPage(p: UnifiedDocPage, ownerName: string): UnifiedPageEntry | null {
  if (!p || typeof p.id !== "string" || !p.id) return null;
  const kind: UnifiedPageKind =
    p.kind === "sheet" || p.kind === "pdf" || p.kind === "pdf_template" ? p.kind : "doc";
  if (p.sourceDocId) {
    return {
      id: p.id,
      kind,
      title: p.title || "PDF 页面",
      sourceDocId: p.sourceDocId,
    };
  }
  if (kind === "pdf" && isBlobUrl(p.pdfUrl)) {
    // Never hydrate stale blob: URLs from storage
    return null;
  }
  const now = p.updatedAt ?? Date.now();
  const defaults = getDefaultDocCreatePayload(kind === "pdf" ? "pdf_template" : kind);
  const localDoc = {
    id: p.id,
    title: p.title || "未命名页面",
    kind,
    content: kind === "doc" ? (p.content ?? "") : kind === "pdf_template" ? (p.content ?? defaults.content ?? "") : "",
    sheets: kind === "sheet" ? (Array.isArray(p.sheets) && p.sheets.length > 0 ? p.sheets : defaults.sheets) : undefined,
    pdfUrl: kind === "pdf" ? (p.pdfUrl ?? null) : undefined,
    pdfFileName: kind === "pdf" ? (p.pdfFileName ?? null) : undefined,
    pdfSizeBytes: kind === "pdf" ? (p.pdfSizeBytes ?? null) : undefined,
    fileUrl: kind === "pdf" ? (p.pdfUrl ?? undefined) : undefined,
    fileName: kind === "pdf" ? (p.pdfFileName ?? undefined) : undefined,
    fileSizeBytes: kind === "pdf" ? (p.pdfSizeBytes ?? undefined) : undefined,
    visibility: "private",
    grants: [],
    ownerId: "me",
    ownerName,
    createdBy: "person",
    createdAt: now,
    updatedAt: now,
  } as DocItem;
  return {
    id: p.id,
    kind,
    title: p.title || "未命名页面",
    localDoc,
  };
}

function serializeExtraPages(entries: UnifiedPageEntry[]): UnifiedDocPage[] {
  const out: UnifiedDocPage[] = [];
  for (const e of entries) {
    if (e.sourceDocId) {
      out.push({
        id: e.id,
        kind: e.kind,
        title: e.title,
        sourceDocId: e.sourceDocId,
      });
      continue;
    }
    const local = e.localDoc;
    if (!local) continue;
    if (e.kind === "pdf") {
      const pdfUrl = local.pdfUrl ?? local.fileUrl ?? undefined;
      // Never persist transient blob: URLs
      if (!pdfUrl || isBlobUrl(pdfUrl)) continue;
      out.push({
        id: e.id,
        kind: "pdf",
        title: e.title,
        pdfUrl,
        pdfFileName: local.pdfFileName ?? local.fileName ?? undefined,
        pdfSizeBytes: local.pdfSizeBytes ?? local.fileSizeBytes ?? undefined,
        updatedAt: local.updatedAt,
      });
      continue;
    }
    if (e.kind === "sheet") {
      out.push({
        id: e.id,
        kind: "sheet",
        title: e.title,
        sheets: local.sheets,
        updatedAt: local.updatedAt,
      });
      continue;
    }
    out.push({
      id: e.id,
      kind: e.kind,
      title: e.title,
      content: local.content ?? "",
      updatedAt: local.updatedAt,
    });
  }
  return out;
}

function loadFallbackExtraPages(rootDocId: string, ownerName: string): UnifiedPageEntry[] {
  try {
    const raw = localStorage.getItem(storageKey(rootDocId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Array<UnifiedDocPage & { localDoc?: DocItem }>;
    if (!Array.isArray(parsed)) return [];
    const entries: UnifiedPageEntry[] = [];
    for (const item of parsed) {
      if (item && item.localDoc) {
        // Migrate legacy localStorage shape cleanly
        const pdfUrl = item.localDoc.pdfUrl ?? item.localDoc.fileUrl;
        if (item.kind === "pdf" && isBlobUrl(pdfUrl)) continue;
        entries.push({
          id: item.id,
          kind: item.kind,
          title: item.title,
          localDoc: item.localDoc,
        });
      } else {
        const hydrated = hydratePersistedPage(item, ownerName);
        if (hydrated) entries.push(hydrated);
      }
    }
    return entries;
  } catch {
    return [];
  }
}

function saveFallbackExtraPages(rootDocId: string, persisted: UnifiedDocPage[]) {
  try {
    localStorage.setItem(storageKey(rootDocId), JSON.stringify(persisted));
  } catch {
    // ignore quota errors
  }
}

function resolveInitialExtraPages(rootDoc: DocItem, ownerName: string): UnifiedPageEntry[] {
  const serverPages = rootDoc.unifiedPages;
  if (Array.isArray(serverPages)) {
    return serverPages
      .map((p) => hydratePersistedPage(p, ownerName))
      .filter((x): x is UnifiedPageEntry => x !== null);
  }
  return loadFallbackExtraPages(rootDoc.id, ownerName);
}

function createSyntheticDoc(kind: UnifiedPageKind, title: string, ownerName: string): DocItem {
  const now = Date.now();
  const defaults = getDefaultDocCreatePayload(kind === "pdf" ? "pdf_template" : kind);
  return {
    id: `local_page_${kind}_${now}_${Math.random().toString(36).slice(2, 6)}`,
    title,
    kind: kind === "pdf" ? "pdf_template" : kind,
    content: kind === "doc" ? "" : (defaults.content ?? ""),
    sheets: kind === "sheet" ? defaults.sheets : undefined,
    visibility: "private",
    grants: [],
    ownerId: "me",
    ownerName,
    createdBy: "person",
    createdAt: now,
    updatedAt: now,
  } as DocItem;
}

function PageTypeIcon({ kind }: { kind: UnifiedPageKind }) {
  if (kind === "sheet") return <FileSpreadsheet size={13} className="shrink-0 text-emerald-600" />;
  if (kind === "pdf" || kind === "pdf_template") return <FileType2 size={13} className="shrink-0 text-rose-500" />;
  return <FileText size={13} className="shrink-0 text-zinc-500" />;
}

export interface UnifiedDocumentWorkspaceProps {
  rootDoc: DocItem;
  readOnly?: boolean;
  onRootTitleChange?: (nextTitle: string) => void;
}

/**
 * Single-Bar Unified Multi-Page Document Workspace:
 * - Zero heavy left sidebar.
 * - Reuses Sheet's familiar bottom sub-page tab bar as the ONE unified page strip for
 *   Sheet sub-tabs, Text pages, and PDF pages side-by-side.
 * - Each page runs its own independent engine cleanly and persists extra pages into `rootDoc.unifiedPages`.
 */
export function UnifiedDocumentWorkspace({
  rootDoc,
  readOnly = false,
  onRootTitleChange,
}: UnifiedDocumentWorkspaceProps) {
  const { snapshot, updateDocOptimistic } = useAppState();
  const ownerName = snapshot.me.name || "我";
  const rootEntries = useMemo(() => buildRootEntries(rootDoc), [rootDoc]);
  const [extraPages, setExtraPages] = useState<UnifiedPageEntry[]>(() =>
    resolveInitialExtraPages(rootDoc, ownerName),
  );
  const [activePageId, setActivePageId] = useState<string>(() => rootEntries[0]?.id ?? rootDoc.id);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [pdfPickerOpen, setPdfPickerOpen] = useState(false);
  const [uploadingPdf, setUploadingPdf] = useState(false);
  const [editingPageId, setEditingPageId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const [textStatus, setTextStatus] = useState<{
    words: number;
    readMins: number;
    surface: "paper" | "canvas";
    toggleSurface: () => void;
  } | null>(null);

  const addMenuRef = useRef<HTMLDivElement | null>(null);
  const pdfFileInputRef = useRef<HTMLInputElement | null>(null);
  const blobUrlsRef = useRef<Set<string>>(new Set());
  const persistTimerRef = useRef<number | null>(null);
  const pendingPersistRef = useRef<{ docId: string; pages: UnifiedDocPage[] } | null>(null);

  const flushPersist = useCallback(() => {
    if (persistTimerRef.current !== null) {
      window.clearTimeout(persistTimerRef.current);
      persistTimerRef.current = null;
    }
    const pending = pendingPersistRef.current;
    pendingPersistRef.current = null;
    if (pending) {
      saveFallbackExtraPages(pending.docId, pending.pages);
      void updateDocOptimistic(pending.docId, { unifiedPages: pending.pages } as Partial<DocItem>);
    }
  }, [updateDocOptimistic]);

  // Revoke any in-memory blob URLs and flush pending saves on unmount
  useEffect(() => {
    return () => {
      flushPersist();
      for (const url of blobUrlsRef.current) {
        URL.revokeObjectURL(url);
      }
      blobUrlsRef.current.clear();
    };
  }, [flushPersist]);

  // Reload extras when switching root document
  useEffect(() => {
    flushPersist();
    const freshRoot = buildRootEntries(rootDoc);
    setExtraPages(resolveInitialExtraPages(rootDoc, ownerName));
    setActivePageId(freshRoot[0]?.id ?? rootDoc.id);
    setAddMenuOpen(false);
    setPdfPickerOpen(false);
    setTextStatus(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rootDoc.id]);

  const pages = useMemo(() => [...rootEntries, ...extraPages], [rootEntries, extraPages]);

  const commitExtras = useCallback(
    (updater: (prev: UnifiedPageEntry[]) => UnifiedPageEntry[], opts?: { immediate?: boolean }) => {
      setExtraPages((prev) => {
        const next = updater(prev);
        const persisted = serializeExtraPages(next);
        saveFallbackExtraPages(rootDoc.id, persisted);
        if (opts?.immediate) {
          if (persistTimerRef.current !== null) {
            window.clearTimeout(persistTimerRef.current);
            persistTimerRef.current = null;
          }
          pendingPersistRef.current = null;
          void updateDocOptimistic(rootDoc.id, { unifiedPages: persisted } as Partial<DocItem>);
        } else {
          pendingPersistRef.current = { docId: rootDoc.id, pages: persisted };
          if (persistTimerRef.current !== null) {
            window.clearTimeout(persistTimerRef.current);
          }
          persistTimerRef.current = window.setTimeout(() => {
            persistTimerRef.current = null;
            const pending = pendingPersistRef.current;
            pendingPersistRef.current = null;
            if (pending) {
              void updateDocOptimistic(pending.docId, { unifiedPages: pending.pages } as Partial<DocItem>);
            }
          }, 350);
        }
        return next;
      });
    },
    [rootDoc.id, updateDocOptimistic],
  );

  // Close popovers on outside click
  useEffect(() => {
    if (!addMenuOpen && !pdfPickerOpen) return;
    const onDown = (e: PointerEvent) => {
      if (addMenuRef.current?.contains(e.target as Node)) return;
      setAddMenuOpen(false);
      setPdfPickerOpen(false);
    };
    window.addEventListener("pointerdown", onDown, true);
    return () => window.removeEventListener("pointerdown", onDown, true);
  }, [addMenuOpen, pdfPickerOpen]);

  const workspacePdfs = useMemo(() => {
    return snapshot.docs.filter((d) => {
      if (d.kind === "pdf" || d.kind === "pdf_template") return true;
      const fn = ((d as { fileName?: string | null }).fileName || d.title || "").toLowerCase();
      return fn.endsWith(".pdf");
    });
  }, [snapshot.docs]);

  const activeEntry = useMemo(
    () => pages.find((p) => p.id === activePageId) ?? pages[0]!,
    [pages, activePageId],
  );

  const activePageDoc = useMemo<DocItem>(() => {
    if (!activeEntry) return rootDoc;
    let base: DocItem = rootDoc;
    if (activeEntry.sourceDocId) {
      base = snapshot.docs.find((d) => d.id === activeEntry.sourceDocId) ?? rootDoc;
    } else if (activeEntry.localDoc) {
      base = activeEntry.localDoc;
    }
    // If this tab targets a specific sub-sheet of a multi-sheet doc, place that sheet first so SheetEditor opens directly on it
    // while keeping all sibling sheets present so cross-sheet formulas keep resolving.
    if (activeEntry.sheetTabId && Array.isArray(base.sheets) && base.sheets.length > 1) {
      const idx = base.sheets.findIndex((s) => s.id === activeEntry.sheetTabId);
      if (idx > 0) {
        const reordered = [base.sheets[idx]!, ...base.sheets.slice(0, idx), ...base.sheets.slice(idx + 1)];
        return { ...base, sheets: reordered };
      }
    }
    return base;
  }, [activeEntry, snapshot.docs, rootDoc]);

  const handleAddPage = useCallback(
    (kind: "doc" | "sheet" | "pdf") => {
      setAddMenuOpen(false);
      if (kind === "pdf") {
        setPdfPickerOpen(true);
        return;
      }
      const sameCount = pages.filter((p) => p.kind === kind).length;
      const title = kind === "doc" ? `文字页 ${sameCount + 1}` : `表格页 ${sameCount + 1}`;
      const synth = createSyntheticDoc(kind, title, ownerName);
      const entry: UnifiedPageEntry = {
        id: synth.id,
        kind,
        title,
        localDoc: synth,
      };
      commitExtras((prev) => [...prev, entry], { immediate: true });
      setActivePageId(entry.id);
    },
    [pages, ownerName, commitExtras],
  );

  const handleAttachExistingPdf = useCallback(
    (pdfDoc: DocItem) => {
      setPdfPickerOpen(false);
      const existing = pages.find((p) => p.sourceDocId === pdfDoc.id);
      if (existing) {
        setActivePageId(existing.id);
        return;
      }
      const entry: UnifiedPageEntry = {
        id: `ref_${pdfDoc.id}_${Date.now()}`,
        kind: pdfDoc.kind === "pdf_template" ? "pdf_template" : "pdf",
        title: pdfDoc.title || "PDF 页面",
        sourceDocId: pdfDoc.id,
      };
      commitExtras((prev) => [...prev, entry], { immediate: true });
      setActivePageId(entry.id);
    },
    [pages, commitExtras],
  );

  const handleCreatePdfTemplatePage = useCallback(() => {
    setPdfPickerOpen(false);
    const sameCount = pages.filter((p) => p.kind === "pdf" || p.kind === "pdf_template").length;
    const title = `PDF 排版页 ${sameCount + 1}`;
    const synth = createSyntheticDoc("pdf_template", title, ownerName);
    const entry: UnifiedPageEntry = {
      id: synth.id,
      kind: "pdf_template",
      title,
      localDoc: synth,
    };
    commitExtras((prev) => [...prev, entry], { immediate: true });
    setActivePageId(entry.id);
  }, [pages, ownerName, commitExtras]);

  const handleUploadLocalPdf = useCallback(
    async (file: File) => {
      setPdfPickerOpen(false);
      setUploadingPdf(true);
      const now = Date.now();
      const title = file.name.replace(/\.pdf$/i, "") || "上传的 PDF";
      let pdfUrl = "";
      let pdfAttachmentId: string | null = null;
      try {
        const dataBase64 = await readFileBase64(file);
        const uploaded = await desktopApi.uploadAttachment({
          name: file.name || `${title}.pdf`,
          mimeType: file.type || "application/pdf",
          sizeBytes: file.size,
          dataBase64,
          docId: rootDoc.id,
        });
        if (uploaded?.url) {
          pdfUrl = uploaded.url;
          pdfAttachmentId = uploaded.id ?? null;
        } else if (uploaded?.id) {
          pdfUrl = `/api/attachments/${encodeURIComponent(uploaded.id)}/${encodeURIComponent(uploaded.name || file.name)}`;
          pdfAttachmentId = uploaded.id;
        }
      } catch {
        // Fall back to in-memory blob URL (excluded from persistence)
      } finally {
        setUploadingPdf(false);
      }

      if (!pdfUrl) {
        pdfUrl = URL.createObjectURL(file);
        blobUrlsRef.current.add(pdfUrl);
      }

      const synth = {
        id: `local_page_pdf_${now}`,
        title,
        kind: "pdf",
        content: "",
        pdfUrl,
        pdfAttachmentId,
        fileUrl: pdfUrl,
        fileName: file.name,
        pdfFileName: file.name,
        fileSizeBytes: file.size,
        pdfSizeBytes: file.size,
        visibility: "private",
        grants: [],
        ownerId: "me",
        ownerName,
        createdBy: "person",
        createdAt: now,
        updatedAt: now,
      } as DocItem;
      const entry: UnifiedPageEntry = {
        id: synth.id,
        kind: "pdf",
        title,
        localDoc: synth,
      };
      commitExtras((prev) => [...prev, entry], { immediate: true });
      setActivePageId(entry.id);
    },
    [rootDoc.id, ownerName, commitExtras],
  );

  const handleRenamePage = useCallback(
    (pageId: string, nextTitle: string) => {
      const clean = nextTitle.trim() || "未命名页面";
      const isExtra = extraPages.some((p) => p.id === pageId);
      if (isExtra) {
        commitExtras(
          (prev) =>
            prev.map((p) =>
              p.id === pageId
                ? { ...p, title: clean, localDoc: p.localDoc ? { ...p.localDoc, title: clean, updatedAt: Date.now() } : undefined }
                : p,
            ),
          { immediate: true },
        );
      } else if (pageId === rootDoc.id) {
        onRootTitleChange?.(clean);
      }
    },
    [extraPages, commitExtras, rootDoc.id, onRootTitleChange],
  );

  const handleDeleteExtraPage = useCallback(
    (pageId: string) => {
      const target = extraPages.find((p) => p.id === pageId);
      const blobUrl = target?.localDoc?.pdfUrl ?? target?.localDoc?.fileUrl;
      if (blobUrl && isBlobUrl(blobUrl) && blobUrlsRef.current.has(blobUrl)) {
        URL.revokeObjectURL(blobUrl);
        blobUrlsRef.current.delete(blobUrl);
      }
      commitExtras((prev) => prev.filter((p) => p.id !== pageId), { immediate: true });
      if (activePageId === pageId) {
        setActivePageId(rootEntries[0]?.id ?? rootDoc.id);
      }
    },
    [extraPages, commitExtras, activePageId, rootEntries, rootDoc.id],
  );

  const handleSaveContent = useCallback(
    async (pageId: string, content: string) => {
      const entry = pages.find((p) => p.id === pageId);
      if (entry?.sourceDocId) {
        await updateDocOptimistic(entry.sourceDocId, { content });
        return;
      }
      commitExtras((prev) =>
        prev.map((p) =>
          p.id === pageId && p.localDoc
            ? { ...p, localDoc: { ...p.localDoc, content, updatedAt: Date.now() } }
            : p,
        ),
      );
    },
    [pages, updateDocOptimistic, commitExtras],
  );

  const handleSaveExtraSheets = useCallback(
    (pageId: string, nextSheets: SheetTab[]) => {
      commitExtras((prev) =>
        prev.map((p) =>
          p.id === pageId && p.localDoc
            ? { ...p, localDoc: { ...p.localDoc, sheets: nextSheets, updatedAt: Date.now() } }
            : p,
        ),
      );
    },
    [commitExtras],
  );

  const isExtraId = useCallback((id: string) => extraPages.some((p) => p.id === id), [extraPages]);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Independent Per-Page Editor Canvas (Full Width, Zero Heavy Left Sidebar) */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {activeEntry?.kind === "sheet" ? (
          <div className="tp-unified-sheet-host flex min-h-0 flex-1 flex-col overflow-hidden">
            <SheetEditor
              key={activeEntry.id}
              doc={activePageDoc}
              readOnly={readOnly}
              onSaveSheets={
                activeEntry.sourceDocId
                  ? undefined
                  : (nextSheets) => handleSaveExtraSheets(activeEntry.id, nextSheets)
              }
            />
          </div>
        ) : activeEntry?.kind === "pdf" ? (
          <div className="tp-pdf-clean-desk">
            <PdfFileViewer key={activeEntry.id} doc={activePageDoc} readOnly={readOnly} />
          </div>
        ) : activeEntry?.kind === "pdf_template" ? (
          <CleanPdfTemplateView
            key={activeEntry.id}
            doc={activePageDoc}
            exportDocId={activeEntry.sourceDocId ?? rootDoc.id}
            readOnly={readOnly}
            onSaveContent={(content) => handleSaveContent(activeEntry.id, content)}
          />
        ) : (
          <RichDocEditor
            key={activeEntry.id}
            doc={activePageDoc}
            readOnly={readOnly}
            pageTitle={activeEntry.title}
            onPageTitleChange={(next) => handleRenamePage(activeEntry.id, next)}
            onSaveContent={(content) => handleSaveContent(activeEntry.id, content)}
            onAddSiblingPage={handleAddPage}
            onStatusSummaryChange={setTextStatus}
          />
        )}
      </div>

      {/* Single Unified Bottom Page Tab Bar (Reuses Sheet Sub-Pages + Adds Text & PDF Peer Tabs) */}
      <div className="tp-unified-bottom-bar" role="tablist" aria-label="文档页面">
        <div className="flex min-w-0 flex-1 items-center gap-1">
          <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
            {pages.map((page) => {
              const active = page.id === activeEntry?.id;
              const isEditing = editingPageId === page.id;
              const canDelete = !readOnly && isExtraId(page.id);
              return (
                <div key={page.id} className="group relative flex shrink-0 items-center">
                  {isEditing ? (
                    <input
                      autoFocus
                      value={editingTitle}
                      onChange={(e) => setEditingTitle(e.target.value)}
                      onBlur={() => {
                        handleRenamePage(page.id, editingTitle);
                        setEditingPageId(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          handleRenamePage(page.id, editingTitle);
                          setEditingPageId(null);
                        } else if (e.key === "Escape") {
                          setEditingPageId(null);
                        }
                      }}
                      className="h-7 w-32 rounded-[7px] bg-[var(--bg-elevated)] px-2 text-[12px] text-[var(--ink-primary)] outline-none ring-1 ring-[var(--edge-strong)]"
                    />
                  ) : (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setActivePageId(page.id)}
                      onDoubleClick={() => {
                        if (!readOnly && (isExtraId(page.id) || page.id === rootDoc.id)) {
                          setEditingPageId(page.id);
                          setEditingTitle(page.title);
                        }
                      }}
                      title={page.title}
                      className={cn("tp-unified-tab", active && "is-active", canDelete && "pr-7")}
                    >
                      <PageTypeIcon kind={page.kind} />
                      <span className="truncate">{page.title}</span>
                    </button>
                  )}
                  {canDelete && !isEditing ? (
                    <button
                      type="button"
                      aria-label={`移除 ${page.title}`}
                      title="移除此页"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDeleteExtraPage(page.id);
                      }}
                      className="absolute right-1.5 flex h-4 w-4 items-center justify-center rounded border-0 bg-transparent text-[var(--ink-muted)] opacity-0 transition-opacity hover:bg-[var(--bg-subtle)] hover:text-rose-500 group-hover:opacity-100 cursor-pointer"
                    >
                      <X size={10.5} />
                    </button>
                  ) : null}
                </div>
              );
            })}
          </div>

          {/* + Add Page Button (Outside overflow-x-auto so upward popover never clips) */}
          {!readOnly ? (
            <div className="relative ml-0.5 shrink-0" ref={addMenuRef}>
              <button
                type="button"
                aria-label="添加页面"
                title="添加文字页 / 表格页 / PDF 页"
                disabled={uploadingPdf}
                onClick={() => {
                  setPdfPickerOpen(false);
                  setAddMenuOpen((v) => !v);
                }}
                className="flex h-7 w-7 items-center justify-center rounded-[7px] border-0 bg-transparent text-[var(--ink-tertiary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-50 cursor-pointer"
              >
                {uploadingPdf ? <Loader2 size={13.5} className="animate-spin" /> : <Plus size={14} />}
              </button>

              {addMenuOpen ? (
                <div className="tp-popover absolute bottom-9 left-0 z-[9500] w-52 p-1.5">
                  <div className="px-2 py-1 text-[10.5px] font-medium text-[var(--ink-muted)]">新建或添加页面</div>
                  <button
                    type="button"
                    className="tp-menu-item flex items-center gap-2.5"
                    onClick={() => handleAddPage("doc")}
                  >
                    <FileText size={14} className="text-zinc-600" />
                    <div className="flex flex-col text-left">
                      <span className="text-[12.5px] font-medium">文字页</span>
                      <span className="text-[10.5px] text-[var(--ink-muted)]">纸张排版 · 块编辑 · 悬浮大纲</span>
                    </div>
                  </button>
                  <button
                    type="button"
                    className="tp-menu-item flex items-center gap-2.5"
                    onClick={() => handleAddPage("sheet")}
                  >
                    <FileSpreadsheet size={14} className="text-emerald-600" />
                    <div className="flex flex-col text-left">
                      <span className="text-[12.5px] font-medium">表格页</span>
                      <span className="text-[10.5px] text-[var(--ink-muted)]">独立电子表格 · 公式 · 看板</span>
                    </div>
                  </button>
                  <button
                    type="button"
                    className="tp-menu-item flex items-center gap-2.5"
                    onClick={() => handleAddPage("pdf")}
                  >
                    <FileType2 size={14} className="text-rose-500" />
                    <div className="flex flex-col text-left">
                      <span className="text-[12.5px] font-medium">PDF 页</span>
                      <span className="text-[10.5px] text-[var(--ink-muted)]">纯白 A4 纸张 · 关联或新建</span>
                    </div>
                  </button>
                </div>
              ) : null}

              {pdfPickerOpen ? (
                <div className="tp-popover absolute bottom-9 left-0 z-[9500] w-64 p-2">
                  <div className="mb-1.5 px-1 text-[11px] font-semibold text-[var(--ink-secondary)]">添加 PDF 页面</div>
                  <div className="flex flex-col gap-1">
                    <button
                      type="button"
                      onClick={() => pdfFileInputRef.current?.click()}
                      className="tp-menu-item flex items-center gap-2"
                    >
                      <Upload size={13} className="text-rose-500" />
                      <span>上传本地 PDF 文件</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleCreatePdfTemplatePage}
                      className="tp-menu-item flex items-center gap-2"
                    >
                      <FileType2 size={13} className="text-rose-500" />
                      <span>新建 PDF 排版页</span>
                    </button>
                  </div>
                  {workspacePdfs.length > 0 ? (
                    <>
                      <div className="my-1.5 border-t border-[var(--edge-hairline)]" />
                      <div className="mb-1 px-1 text-[10.5px] text-[var(--ink-muted)]">
                        从文件库关联 ({workspacePdfs.length})
                      </div>
                      <div className="max-h-48 overflow-y-auto">
                        {workspacePdfs.slice(0, 14).map((pdf) => (
                          <button
                            key={pdf.id}
                            type="button"
                            onClick={() => handleAttachExistingPdf(pdf)}
                            className="tp-menu-item flex items-center gap-2"
                          >
                            <FileType2 size={12.5} className="shrink-0 text-rose-500" />
                            <span className="truncate">{pdf.title}</span>
                          </button>
                        ))}
                      </div>
                    </>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        {/* Quiet Right Status Area (Integrated cleanly into the bottom bar) */}
        <div className="flex shrink-0 items-center gap-2.5 text-[11.5px] text-[var(--ink-muted)] tp-tabular">
          {activeEntry?.kind === "doc" && textStatus ? (
            <>
              <span>{textStatus.words} 字</span>
              {textStatus.readMins > 0 ? <span>· 约 {textStatus.readMins} 分钟</span> : null}
              <button
                type="button"
                onClick={textStatus.toggleSurface}
                className="rounded-md border-0 bg-transparent px-1.5 py-0.5 text-[11.5px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
              >
                {textStatus.surface === "paper" ? "纸张" : "无界"}
              </button>
            </>
          ) : activeEntry?.kind === "pdf" || activeEntry?.kind === "pdf_template" ? (
            <span>A4 纸张预览</span>
          ) : (
            <span>{pages.length} 页</span>
          )}
        </div>
      </div>

      <input
        ref={pdfFileInputRef}
        type="file"
        accept="application/pdf,.pdf"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void handleUploadLocalPdf(f);
        }}
      />
    </div>
  );
}
