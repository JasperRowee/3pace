import type { DocItem } from "@3pace/shared";
import { FileText, Loader2, Search, Upload, X } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from "react";
import { EmptyState } from "../../components/Page.tsx";
import { desktopApi } from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
import { useI18n } from "../../state/I18nContext.tsx";
import { FilePreviewModal, type FilePreviewTarget } from "../messages/FilePreviewModal.tsx";
import {
  countNonFolderDocs,
  filterAndSortDocs,
  LIGHT_FILE_CATEGORY_CHIPS,
  LIGHT_FILES_PAGE_SIZE,
  resolveDocFileMime,
  resolveDocFileName,
  resolveDocFileSize,
  resolveDocFileUrl,
  type LightFileFilter,
} from "./LightFilesModel.ts";
import { LightFilesRow } from "./LightFilesRow.tsx";

interface PlaceholderCopy {
  title: string;
  body: string;
}

const EN_PLACEHOLDER_COPY: PlaceholderCopy = {
  title: "No files yet",
  body: "Files delivered by Bots will appear here.",
};

function resolvePlaceholderCopy(locale?: string): PlaceholderCopy {
  const normalized = (locale ?? "").trim().toLowerCase();
  if (
    normalized === "zh-tw" ||
    normalized === "zh-hk" ||
    normalized === "zh-mo" ||
    normalized === "zh-hant" ||
    normalized.startsWith("zh-hant-")
  ) {
    return {
      title: "暫無文件",
      body: "Bot 交付的文件會出現在這裡。",
    };
  }
  if (
    normalized === "zh-cn" ||
    normalized === "zh-hans" ||
    normalized === "zh" ||
    normalized.startsWith("zh-")
  ) {
    return {
      title: "暂无文件",
      body: "Bot 交付的文件会出现在这里。",
    };
  }
  if (normalized === "ja-jp" || normalized === "ja" || normalized.startsWith("ja-")) {
    return {
      title: "ファイルはまだありません",
      body: "Bot が納品したファイルがここに表示されます。",
    };
  }
  if (normalized === "ko-kr" || normalized === "ko" || normalized.startsWith("ko-")) {
    return {
      title: "아직 파일이 없습니다",
      body: "Bot이 전달한 파일이 여기에 표시됩니다.",
    };
  }
  if (normalized === "es-es" || normalized === "es" || normalized.startsWith("es-")) {
    return {
      title: "Aún no hay archivos",
      body: "Los archivos entregados por los Bots aparecerán aquí.",
    };
  }
  return EN_PLACEHOLDER_COPY;
}

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:"
    ? "http://127.0.0.1:19300"
    : "";

type ExtendedThreePaceBridge = NonNullable<Window["threePace"]> & {
  startFileDrag?: (filePath: string) => void;
};

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const commaIdx = result.indexOf(",");
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(reader.error ?? new Error("读取文件失败"));
    reader.readAsDataURL(file);
  });
}

export default function FilesPlaceholderView() {
  const { locale, t } = useI18n();
  const { snapshot, refreshSnapshot } = useAppState();
  const placeholder = resolvePlaceholderCopy(locale);

  const docs = snapshot.docs;
  const totalFiles = useMemo(() => countNonFolderDocs(docs), [docs]);

  const [category, setCategory] = useState<LightFileFilter>("all");
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [visibleLimit, setVisibleLimit] = useState(LIGHT_FILES_PAGE_SIZE);

  const [previewTarget, setPreviewTarget] = useState<FilePreviewTarget | null>(null);
  const [copiedDocId, setCopiedDocId] = useState<string | null>(null);
  const [deletingDocId, setDeletingDocId] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [notice, setNotice] = useState<{ tone: "info" | "error"; text: string } | null>(null);
  const [resolvedPaths, setResolvedPaths] = useState<Record<string, string>>({});

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const copiedTimerRef = useRef<number | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const materializedPathRef = useRef<Map<string, string>>(new Map());
  const inflightMaterializeRef = useRef<Map<string, Promise<string | null>>>(new Map());

  const hasRevealBridge =
    typeof window !== "undefined" && typeof window.threePace?.revealInFinder === "function";

  // 120ms debounced search
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput);
    }, 120);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  // Reset pagination cap when filter/search changes
  useEffect(() => {
    setVisibleLimit(LIGHT_FILES_PAGE_SIZE);
  }, [category, debouncedQuery]);

  // Cleanup timers
  useEffect(() => {
    return () => {
      if (copiedTimerRef.current) window.clearTimeout(copiedTimerRef.current);
      if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
    };
  }, []);

  const showNotice = useCallback((tone: "info" | "error", text: string) => {
    setNotice({ tone, text });
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setNotice(null), 3200);
  }, []);

  const filteredDocs = useMemo(
    () => filterAndSortDocs(docs, category, debouncedQuery),
    [docs, category, debouncedQuery],
  );

  const visibleDocs = useMemo(
    () => filteredDocs.slice(0, visibleLimit),
    [filteredDocs, visibleLimit],
  );

  const remainingCount = Math.max(0, filteredDocs.length - visibleDocs.length);
  const nowRef = useMemo(() => Date.now(), [filteredDocs]);

  const prewarmDocPath = useCallback(async (docId: string): Promise<string | null> => {
    if (typeof window === "undefined" || !window.threePace) return null;
    const cached = materializedPathRef.current.get(docId);
    if (cached) return cached;
    const inflight = inflightMaterializeRef.current.get(docId);
    if (inflight) return inflight;

    const req = (async () => {
      try {
        const res = await fetch(
          `${API_ORIGIN}/api/docs/${encodeURIComponent(docId)}/materialize-path`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: "{}",
          },
        );
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          filePath?: string;
        } | null;
        if (res.ok && data?.ok && data.filePath) {
          materializedPathRef.current.set(docId, data.filePath);
          setResolvedPaths((prev) =>
            prev[docId] === data.filePath ? prev : { ...prev, [docId]: data.filePath! },
          );
          return data.filePath;
        }
        return null;
      } catch {
        return null;
      } finally {
        inflightMaterializeRef.current.delete(docId);
      }
    })();

    inflightMaterializeRef.current.set(docId, req);
    return req;
  }, []);

  const handleHoverRow = useCallback(
    (docId: string) => {
      if (!hasRevealBridge) return;
      void prewarmDocPath(docId);
    },
    [hasRevealBridge, prewarmDocPath],
  );

  const handleOpenDoc = useCallback((doc: DocItem) => {
    const knownPath = materializedPathRef.current.get(doc.id) ?? undefined;
    const fileUrl = resolveDocFileUrl(doc);
    setPreviewTarget({
      name: resolveDocFileName(doc),
      mimeType: resolveDocFileMime(doc),
      sizeBytes: resolveDocFileSize(doc) ?? undefined,
      url: fileUrl || undefined,
      artifactId: doc.fileAttachmentId || doc.pdfAttachmentId || undefined,
      localPath: knownPath,
    });
  }, []);

  const handleDragOut = useCallback((doc: DocItem, event: DragEvent<HTMLDivElement>) => {
    const bridge = (typeof window !== "undefined"
      ? window.threePace
      : undefined) as ExtendedThreePaceBridge | undefined;
    if (typeof bridge?.startFileDrag !== "function") return;
    const path = materializedPathRef.current.get(doc.id) ?? null;
    if (!path) return;
    event.preventDefault();
    bridge.startFileDrag(path);
  }, []);

  const handleRevealInFinder = useCallback((_doc: DocItem, path: string) => {
    if (typeof window === "undefined" || typeof window.threePace?.revealInFinder !== "function") {
      return;
    }
    void window.threePace.revealInFinder(path);
  }, []);

  const handleCopyPath = useCallback(
    (doc: DocItem, text: string) => {
      if (!text || typeof navigator === "undefined" || !navigator.clipboard?.writeText) return;
      void navigator.clipboard
        .writeText(text)
        .then(() => {
          setCopiedDocId(doc.id);
          if (copiedTimerRef.current) window.clearTimeout(copiedTimerRef.current);
          copiedTimerRef.current = window.setTimeout(() => {
            setCopiedDocId((curr) => (curr === doc.id ? null : curr));
          }, 1800);
        })
        .catch(() => {
          showNotice("error", "复制路径失败");
        });
    },
    [showNotice],
  );

  const handleDeleteDoc = useCallback(
    async (doc: DocItem) => {
      const label = (doc.title || resolveDocFileName(doc)).trim();
      const confirmed = window.confirm(`确定要删除「${label}」吗？此操作无法撤销。`);
      if (!confirmed) return;

      setDeletingDocId(doc.id);
      try {
        const ok = await desktopApi.deleteDoc(doc.id);
        if (!ok) {
          showNotice("error", `删除「${label}」失败`);
          return;
        }
        materializedPathRef.current.delete(doc.id);
        await refreshSnapshot();
      } catch {
        showNotice("error", `删除「${label}」失败`);
      } finally {
        setDeletingDocId((curr) => (curr === doc.id ? null : curr));
      }
    },
    [refreshSnapshot, showNotice],
  );

  const handleTriggerImport = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handleFilesSelected = useCallback(
    async (e: ChangeEvent<HTMLInputElement>) => {
      const fileList = e.target.files;
      if (!fileList || fileList.length === 0) return;
      const files = Array.from(fileList);
      e.target.value = "";

      setImporting(true);
      let importedCount = 0;
      let firstError: string | null = null;

      for (const file of files) {
        try {
          const electronPath =
            (typeof window !== "undefined" ? window.threePace?.getPathForFile?.(file) : "") ||
            (file as File & { path?: string }).path ||
            "";

          if (electronPath) {
            const res = await fetch(`${API_ORIGIN}/api/docs/upload-local`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ filePath: electronPath, title: file.name }),
            });
            const data = (await res.json().catch(() => null)) as {
              ok?: boolean;
              error?: string;
              message?: string;
            } | null;
            if (res.ok && data?.ok !== false) {
              importedCount += 1;
            } else if (!firstError) {
              firstError = data?.message || data?.error || `导入 ${file.name} 失败`;
            }
          } else {
            const dataBase64 = await readFileAsBase64(file);
            const isPdf =
              file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
            const created = await desktopApi.createDoc({
              title: file.name,
              kind: isPdf ? "pdf" : "file",
              fileName: file.name,
              fileMime: file.type || "application/octet-stream",
              fileSizeBytes: file.size,
              dataBase64,
            });
            if (created) {
              importedCount += 1;
            } else if (!firstError) {
              firstError = `导入 ${file.name} 失败`;
            }
          }
        } catch (err) {
          if (!firstError) {
            firstError = err instanceof Error ? err.message : `导入 ${file.name} 失败`;
          }
        }
      }

      setImporting(false);

      if (importedCount > 0) {
        await refreshSnapshot();
        showNotice("info", `已导入 ${importedCount} 个文件`);
      }
      if (firstError) {
        showNotice("error", firstError);
      }
    },
    [refreshSnapshot, showNotice],
  );

  const handleResetFilters = useCallback(() => {
    setCategory("all");
    setSearchInput("");
    setDebouncedQuery("");
  }, []);

  return (
    <div
      className="flex h-full w-full flex-col overflow-hidden"
      style={{ background: "var(--bg-canvas)", color: "var(--ink-primary)" }}
    >
      {/* Hidden multi-file input for local import */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={handleFilesSelected}
      />

      {/* Header: Title, Import CTA, Search, Single-row Category Chips */}
      <header
        className="app-drag-region shrink-0 px-8 pt-7 pb-3 select-none"
        style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex items-center justify-between gap-4">
          <div className="flex min-w-0 items-baseline gap-2.5">
            <h1
              className="tp-title m-0 text-[24px] leading-[1.15] font-semibold"
              style={{ color: "var(--ink-primary)" }}
            >
              {t("nav.docs", "文件")}
            </h1>
            {totalFiles > 0 ? (
              <span
                className="tp-tabular text-[12.5px]"
                style={{ color: "var(--ink-muted)" }}
              >
                {filteredDocs.length === totalFiles
                  ? `${totalFiles}`
                  : `${filteredDocs.length} / ${totalFiles}`}
              </span>
            ) : null}
          </div>

          <div className="app-no-drag flex shrink-0 items-center gap-2">
            {notice ? (
              <span
                className="text-[12px]"
                style={{
                  color:
                    notice.tone === "error" ? "var(--status-danger)" : "var(--ink-tertiary)",
                }}
              >
                {notice.text}
              </span>
            ) : null}
            <button
              type="button"
              className="tp-btn tp-btn-sm tp-btn-ghost"
              disabled={importing}
              style={{ borderColor: "var(--edge-strong)", color: "var(--ink-primary)" }}
              onClick={handleTriggerImport}
            >
              {importing ? (
                <Loader2 size={14} className="animate-spin" aria-hidden />
              ) : (
                <Upload size={14} strokeWidth={1.75} aria-hidden />
              )}
              <span>{importing ? "导入中…" : "导入本地文件"}</span>
            </button>
          </div>
        </div>

        {/* Search + Category Chips */}
        <div className="app-no-drag mt-4 flex flex-wrap items-center justify-between gap-3">
          {/* Single-row category chips */}
          <div
            role="tablist"
            aria-label="文件分类"
            className="flex flex-nowrap items-center gap-1 overflow-x-auto"
          >
            {LIGHT_FILE_CATEGORY_CHIPS.map((chip) => {
              const active = category === chip.id;
              return (
                <button
                  key={chip.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={active ? "tp-chip tp-is-active" : "tp-chip"}
                  onClick={() => setCategory(chip.id)}
                >
                  {chip.label}
                </button>
              );
            })}
          </div>

          {/* Search input */}
          <div className="relative w-full max-w-[260px] min-w-[180px]">
            <Search
              size={14}
              strokeWidth={1.75}
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2"
              style={{ color: "var(--ink-muted)" }}
            />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="搜索标题、文件名、作者…"
              aria-label="搜索文件"
              className="tp-input"
              style={{ height: 32, paddingLeft: 32, paddingRight: searchInput ? 28 : 12, fontSize: 12.5 }}
            />
            {searchInput ? (
              <button
                type="button"
                aria-label="清空搜索"
                className="tp-icon-btn absolute top-1/2 right-1.5 h-5 w-5 -translate-y-1/2"
                onClick={() => setSearchInput("")}
              >
                <X size={12} strokeWidth={2} aria-hidden />
              </button>
            ) : null}
          </div>
        </div>
      </header>

      {/* Body: Empty state, Zero-result state, or Flat list */}
      {totalFiles === 0 ? (
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto">
          <EmptyState
            className="py-12"
            icon={<FileText size={24} strokeWidth={1.6} aria-hidden />}
            title={t("docs.placeholder.title", placeholder.title)}
            body={t("docs.placeholder.body", placeholder.body)}
          />
        </div>
      ) : filteredDocs.length === 0 ? (
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto">
          <EmptyState
            className="py-12"
            icon={<Search size={22} strokeWidth={1.6} aria-hidden />}
            title="没有匹配的文件"
            body="试试切换分类或更换搜索关键词。"
            action={
              <button
                type="button"
                className="tp-btn tp-btn-sm tp-btn-ghost"
                style={{ borderColor: "var(--edge-strong)" }}
                onClick={handleResetFilters}
              >
                清除筛选
              </button>
            }
          />
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {/* Column headers */}
          <div
            className="flex h-[32px] shrink-0 items-center gap-3 px-11 text-[11.5px] font-medium select-none"
            style={{
              background: "var(--bg-panel)",
              color: "var(--ink-muted)",
              borderBottom: "0.5px solid var(--edge-hairline)",
            }}
          >
            <div className="min-w-0 flex-1">名称</div>
            <div className="hidden w-[64px] shrink-0 sm:block">分类</div>
            <div className="hidden w-[76px] shrink-0 text-right md:block">大小</div>
            <div className="hidden w-[92px] shrink-0 text-right sm:block">更新时间</div>
            <div className="hidden w-[112px] shrink-0 text-right lg:block">作者</div>
            <div className="w-[88px] shrink-0 text-right">操作</div>
          </div>

          {/* Flat list capped at 300 rows + 显示更多 */}
          <div className="min-h-0 flex-1 overflow-y-auto px-8 pb-8">
            <div className="flex flex-col">
              {visibleDocs.map((doc) => {
                const knownPath = resolvedPaths[doc.id] ?? null;
                return (
                  <LightFilesRow
                    key={doc.id}
                    doc={doc}
                    now={nowRef}
                    localPath={knownPath}
                    hasRevealBridge={hasRevealBridge}
                    copied={copiedDocId === doc.id}
                    deleting={deletingDocId === doc.id}
                    onOpen={handleOpenDoc}
                    onHover={handleHoverRow}
                    onDragOut={handleDragOut}
                    onRevealInFinder={handleRevealInFinder}
                    onCopyPath={handleCopyPath}
                    onDelete={handleDeleteDoc}
                  />
                );
              })}
            </div>

            {remainingCount > 0 ? (
              <div className="flex justify-center pt-5 pb-2">
                <button
                  type="button"
                  className="tp-btn tp-btn-sm tp-btn-ghost tp-tabular"
                  style={{ borderColor: "var(--edge-strong)" }}
                  onClick={() => setVisibleLimit((prev) => prev + LIGHT_FILES_PAGE_SIZE)}
                >
                  显示更多（还有 {remainingCount} 项）
                </button>
              </div>
            ) : null}
          </div>
        </div>
      )}

      {/* Lightweight file preview modal */}
      <FilePreviewModal
        target={previewTarget}
        onClose={() => setPreviewTarget(null)}
        onRefresh={refreshSnapshot}
      />
    </div>
  );
}
