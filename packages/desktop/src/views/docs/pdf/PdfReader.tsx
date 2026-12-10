import { toLegacyCapsule, type DocItem } from "@3pace/shared";
import { cn } from "@3pace/ui";
import {
  ChevronDown,
  ChevronUp,
  Download,
  Eraser,
  Highlighter,
  ListTree,
  Minus,
  Plus,
  Search,
  Signature,
  Sparkles,
  Stamp,
  Table2,
  Underline,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { desktopApi } from "../../../lib/api.ts";
import { useAppState } from "../../../state/AppStateContext.tsx";
import { EditorShellPopover, EditorShellToolbar, isInEditorShellPopover } from "../shell/editorShellBridge.tsx";
import type { AnnotationDraft, AnnotationTool } from "./PdfAnnotationLayer.tsx";
import { AiTargetPicker, aiTargetOptions, resolveAiTarget } from "./aiTarget.tsx";
import { PdfPageView, type PageHitMark } from "./PdfPageView.tsx";
import { PdfReviewPanel, pendingHunksFor, type ReviewRow } from "./PdfReviewPanel.tsx";
import { describeAnnotationHunk, latestCitedReply } from "./pdfReview.ts";
import { PDF_GOTO_PAGE_EVENT, askExcerptSource, buildPdfAskPrompt, buildPdfCapsule, formatPageLabel, parsePageRangeInput } from "./pdfAnchor.ts";
import {
  addAnnotation,
  isSafeStampSrc,
  newAnnotationId,
  parseAnnotationDoc,
  removeAnnotation,
  serializeAnnotationDoc,
  updateAnnotationRect,
  viewportBoxToRect,
  type PdfAnnotation,
  type PdfAnnotationDocV1,
  type PdfRect,
  type ViewportGeometry,
} from "./pdfAnnotations.ts";
import { readPageTextItems, type PdfDocumentLike } from "./pdfDocumentLoader.ts";
import {
  clampZoom,
  computePageOffsets,
  fitWidthScale,
  pageIndexAtOffset,
  scrollTopForPage,
  visiblePageRange,
  type PageSize,
} from "./pdfLayout.ts";
import { PdfSearchIndex, type SearchHit } from "./pdfSearch.ts";
import { extractTable, groupIntoLines, lineText, tableToSheetTab } from "./pdfTableExtract.ts";

/** Max simultaneously rendered page canvases (desktop). */
export const MAX_LIVE_PAGES = 8;
const ASK_MAX_PAGES = 30;
const ZOOM_STEPS = [0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];

interface OutlineEntry {
  title: string;
  dest: unknown;
  depth: number;
}

function ToolButton({
  label,
  active,
  disabled,
  title,
  onClick,
  children,
  wide,
}: {
  label: string;
  active?: boolean;
  disabled?: boolean;
  title?: string;
  onClick: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active}
      title={title ?? label}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "tp-press inline-flex h-7 shrink-0 items-center justify-center gap-1.5 rounded-[7px] border-0 transition-colors disabled:cursor-not-allowed disabled:opacity-40",
        wide ? "px-2.5" : "w-7",
        !active && "hover:bg-[var(--bg-subtle)]",
      )}
      style={{
        background: active ? "var(--bg-raised)" : "transparent",
        color: active ? "var(--ink-primary)" : "var(--ink-secondary)",
        fontSize: 12.5,
        fontWeight: 450,
      }}
    >
      {children}
    </button>
  );
}

const Divider = () => <span aria-hidden="true" className="mx-1 h-4 shrink-0" style={{ borderLeft: "0.5px solid var(--edge-hairline)" }} />;

function readImageAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => (typeof r.result === "string" ? resolve(r.result) : reject(new Error("read failed")));
    r.onerror = () => reject(r.error ?? new Error("read failed"));
    r.readAsDataURL(file);
  });
}

/** Ready-state reader: virtual pages + text layer + annotations + search / TOC / AI tools in the 44px shell bar. */
export function PdfReader({
  doc,
  pdf,
  bytes,
  firstPage,
  readOnly,
  fileName,
  headVersionId,
}: {
  doc: DocItem;
  pdf: PdfDocumentLike;
  bytes: Uint8Array;
  firstPage: PageSize;
  readOnly: boolean;
  fileName: string;
  headVersionId: string | null;
}) {
  const {
    updateDocOptimistic,
    sendMessage,
    docsAiThreadId,
    setDocsAiThreadId,
    setDocsAiPanelOpen,
    setDocsSelectionLabel,
    setCapsuleDetached,
    openDocInWorkspace,
    snapshot,
  } = useAppState();
  const numPages = pdf.numPages;

  /* ---------------- geometry & virtualisation ---------------- */
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const [box, setBox] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const update = () => setBox({ width: el.clientWidth, height: el.clientHeight });
    update();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const viewW = box.width || 800;
  const viewH = box.height || (typeof window !== "undefined" ? window.innerHeight : 0) || 900;

  const [sizeOverrides, setSizeOverrides] = useState<Record<number, PageSize>>({});
  const geometriesRef = useRef(new Map<number, ViewportGeometry>());
  const sizes = useMemo(
    () => Array.from({ length: numPages }, (_, i) => sizeOverrides[i + 1] ?? firstPage),
    [numPages, sizeOverrides, firstPage],
  );
  const maxWidth = useMemo(() => Math.max(...sizes.map((s) => s.width)), [sizes]);
  const [zoom, setZoom] = useState<"fit" | number>("fit");
  const scale = zoom === "fit" ? fitWidthScale(maxWidth, viewW, 24) : clampZoom(zoom);
  const layout = useMemo(() => computePageOffsets(sizes, scale), [sizes, scale]);

  const [scrollTop, setScrollTop] = useState(0);
  const rafRef = useRef<number | null>(null);
  const onScroll = () => {
    if (rafRef.current !== null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      if (scrollerRef.current) setScrollTop(scrollerRef.current.scrollTop);
    });
  };
  useEffect(() => () => {
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
  }, []);

  const currentIndex = pageIndexAtOffset(layout, scrollTop + viewH * 0.35);
  const currentPage = Math.min(numPages, currentIndex + 1);
  const range = useMemo(() => {
    const r = visiblePageRange(layout, scrollTop, viewH, 2);
    if (r.last - r.first + 1 <= MAX_LIVE_PAGES) return r;
    const half = Math.floor(MAX_LIVE_PAGES / 2);
    const first = Math.max(r.first, Math.min(currentIndex - half, r.last - MAX_LIVE_PAGES + 1));
    return { first, last: first + MAX_LIVE_PAGES - 1 };
  }, [layout, scrollTop, viewH, currentIndex]);

  const scrollToTop = useCallback((top: number) => {
    const t = Math.max(0, top);
    if (scrollerRef.current) scrollerRef.current.scrollTop = t;
    setScrollTop(t);
  }, []);

  const goToPage = useCallback(
    (page: number, ratio = 0) => {
      const p = Math.max(1, Math.min(numPages, Math.round(page)));
      scrollToTop(scrollTopForPage(layout, p - 1, ratio) - 8);
    },
    [layout, numPages, scrollToTop],
  );

  // Other surfaces (chat answers, docs AI panel) jump this reader: `3pace:pdf-goto-page` {docId, page}.
  useEffect(() => {
    const onGoto = (e: Event) => {
      const d = (e as CustomEvent<{ docId?: string; page?: number }>).detail;
      if (!d || d.docId !== doc.id || typeof d.page !== "number" || !Number.isFinite(d.page)) return;
      goToPage(d.page);
    };
    window.addEventListener(PDF_GOTO_PAGE_EVENT, onGoto);
    return () => window.removeEventListener(PDF_GOTO_PAGE_EVENT, onGoto);
  }, [doc.id, goToPage]);

  // Keep the anchor page when zoom changes.
  const prevLayoutRef = useRef(layout);
  useLayoutEffect(() => {
    const prev = prevLayoutRef.current;
    prevLayoutRef.current = layout;
    if (prev === layout || prev.heights[0] === layout.heights[0]) return;
    const anchorY = scrollTop + 8;
    const idx = pageIndexAtOffset(prev, anchorY);
    const ratio = prev.heights[idx] ? (anchorY - prev.offsets[idx]!) / prev.heights[idx]! : 0;
    scrollToTop(scrollTopForPage(layout, idx, ratio) - 8);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout]);

  const onPageSize = useCallback((page: number, size: PageSize, geometry: ViewportGeometry) => {
    geometriesRef.current.set(page, geometry);
    setSizeOverrides((prev) => {
      const cur = prev[page];
      if (cur && Math.abs(cur.width - size.width) < 0.5 && Math.abs(cur.height - size.height) < 0.5) return prev;
      if (!cur && Math.abs(firstPage.width - size.width) < 0.5 && Math.abs(firstPage.height - size.height) < 0.5) return prev;
      return { ...prev, [page]: size };
    });
  }, [firstPage]);

  /* ---------------- notices ---------------- */
  const [notice, setNotice] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 4200);
    return () => clearTimeout(t);
  }, [notice]);

  /* ---------------- annotations (doc.content, Vault-versioned) ---------------- */
  const parsed = useMemo(() => parseAnnotationDoc(doc.content), [doc.content]);
  const [annDoc, setAnnDoc] = useState<PdfAnnotationDocV1>(parsed.doc);
  const lastSavedRef = useRef<string | null>(null);
  useEffect(() => {
    if (doc.content === lastSavedRef.current) return;
    setAnnDoc(parsed.doc); // external change (version restore, another device)
  }, [doc.content, parsed]);
  const annotationsWritable = parsed.writable && !readOnly;
  const [tool, setTool] = useState<AnnotationTool>("none");
  const [stampSrc, setStampSrc] = useState<string | null>(null);
  const stampInputRef = useRef<HTMLInputElement | null>(null);

  const commitAnnotations = useCallback(
    (next: PdfAnnotationDocV1) => {
      if (!annotationsWritable) return;
      setAnnDoc(next);
      const content = serializeAnnotationDoc(next);
      lastSavedRef.current = content;
      void updateDocOptimistic(doc.id, { content });
    },
    [annotationsWritable, doc.id, updateDocOptimistic],
  );

  const annDocRef = useRef(annDoc);
  annDocRef.current = annDoc;
  const addAnnotations = useCallback(
    (anns: PdfAnnotation[]) => {
      let next = annDocRef.current;
      for (const a of anns) {
        const r = addAnnotation(next, a);
        if (!r.ok) {
          setNotice({ tone: "err", text: r.reason === "too_many" ? "批注数量已达上限（5000）" : r.reason === "too_large" ? "批注体积超过 2MB 上限" : "批注无效" });
          return;
        }
        next = r.doc;
      }
      commitAnnotations(next);
    },
    [commitAnnotations],
  );

  const onCreate = useCallback(
    (draft: AnnotationDraft) => {
      const base = { id: newAnnotationId(), author: "我", createdAt: Date.now(), tone: "neutral" as const };
      addAnnotations([{ ...base, ...draft } as PdfAnnotation]);
    },
    [addAnnotations],
  );
  const onRemove = useCallback((id: string) => commitAnnotations(removeAnnotation(annDocRef.current, id)), [commitAnnotations]);
  /** Seal moved / resized on the page: saved as a PDF-space rect (zoom / rotation independent). */
  const onUpdate = useCallback(
    (id: string, rect: PdfRect) => {
      const next = updateAnnotationRect(annDocRef.current, id, rect);
      if (next) commitAnnotations(next);
    },
    [commitAnnotations],
  );

  // Highlight / underline: turn the current text-layer selection into per-page rects.
  useEffect(() => {
    if (tool !== "highlight" && tool !== "underline") return;
    const onUp = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
      const range = sel.getRangeAt(0);
      const scroller = scrollerRef.current;
      if (!scroller || !scroller.contains(range.commonAncestorContainer)) return;
      const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0.5 && r.height > 0.5);
      const pages = Array.from(scroller.querySelectorAll<HTMLElement>("[data-pdf-page]"));
      const byPage = new Map<number, PdfRect[]>();
      for (const r of rects) {
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        const el = pages.find((p) => {
          const b = p.getBoundingClientRect();
          return cx >= b.left && cx <= b.right && cy >= b.top && cy <= b.bottom;
        });
        if (!el) continue;
        const page = Number(el.dataset.pdfPage);
        const geom = geometriesRef.current.get(page);
        if (!geom) continue;
        const b = el.getBoundingClientRect();
        const rect = viewportBoxToRect({ left: r.left - b.left, top: r.top - b.top, width: r.width, height: r.height }, geom);
        byPage.set(page, [...(byPage.get(page) ?? []), rect.map((n) => Math.round(n * 100) / 100) as PdfRect]);
      }
      if (byPage.size === 0) return;
      const now = Date.now();
      addAnnotations(
        [...byPage.entries()].map(([page, pageRects]) => ({
          id: newAnnotationId(),
          page,
          type: tool,
          rects: pageRects,
          tone: "neutral",
          author: "我",
          createdAt: now,
        })),
      );
      sel.removeAllRanges();
    };
    document.addEventListener("mouseup", onUp);
    return () => document.removeEventListener("mouseup", onUp);
  }, [tool, addAnnotations]);

  const pickTool = (next: AnnotationTool) => {
    if (!annotationsWritable) return;
    if (next === "stamp" && !stampSrc) {
      stampInputRef.current?.click();
      return;
    }
    setTool((cur) => (cur === next ? "none" : next));
  };

  const onStampFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const url = await readImageAsDataUrl(file);
      if (!isSafeStampSrc(url)) {
        setNotice({ tone: "err", text: "公章 / 签名图片需为 PNG、JPEG 或 WebP，且不超过 512KB" });
        return;
      }
      setStampSrc(url);
      setTool("stamp");
      setNotice({ tone: "ok", text: "点击页面任意位置放置公章" });
    } catch {
      setNotice({ tone: "err", text: "读取图片失败" });
    }
  };

  const annotationsByPage = useMemo(() => {
    const m = new Map<number, PdfAnnotation[]>();
    for (const a of annDoc.items) m.set(a.page, [...(m.get(a.page) ?? []), a]);
    return m;
  }, [annDoc]);

  /* ---------------- search ---------------- */
  const searchIndex = useMemo(
    () => new PdfSearchIndex(async (n) => (await readPageTextItems(pdf, n)).map((i) => i.str), numPages),
    [pdf, numPages],
  );
  const searchRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState<{ query: string; hits: SearchHit[]; active: number; busy: boolean } | null>(null);
  const searchAbortRef = useRef<AbortController | null>(null);
  useEffect(() => () => searchAbortRef.current?.abort(), [searchIndex]);

  const runSearch = async (backwards = false) => {
    const q = query.trim();
    if (!q) {
      setSearch(null);
      return;
    }
    if (search && search.query === q && search.hits.length > 0) {
      const n = search.hits.length;
      const active = (search.active + (backwards ? n - 1 : 1)) % n;
      setSearch({ ...search, active });
      goToPage(search.hits[active]!.page, 0);
      return;
    }
    searchAbortRef.current?.abort();
    const ctrl = new AbortController();
    searchAbortRef.current = ctrl;
    setSearch({ query: q, hits: [], active: 0, busy: true });
    try {
      const hits = await searchIndex.search(q, { signal: ctrl.signal });
      if (ctrl.signal.aborted) return;
      setSearch({ query: q, hits, active: 0, busy: false });
      if (hits[0]) goToPage(hits[0].page, 0);
    } catch {
      // aborted by a newer search / unmount
    }
  };

  const hitsByPage = useMemo(() => {
    const m = new Map<number, PageHitMark[]>();
    search?.hits.forEach((h, i) => m.set(h.page, [...(m.get(h.page) ?? []), { itemStart: h.itemStart, itemEnd: h.itemEnd, active: i === search.active }]));
    return m;
  }, [search]);

  /* ---------------- outline (TOC) ---------------- */
  const [tocOpen, setTocOpen] = useState(false);
  const [outline, setOutline] = useState<OutlineEntry[] | null>(null);
  const tocRef = useRef<HTMLDivElement | null>(null);
  const openToc = async () => {
    setTocOpen((v) => !v);
    if (outline !== null) return;
    try {
      const nodes = (await pdf.getOutline?.()) ?? [];
      const flat: OutlineEntry[] = [];
      const walk = (items: typeof nodes, depth: number) => {
        for (const it of items) {
          if (flat.length >= 500) return;
          flat.push({ title: it.title, dest: it.dest, depth });
          if (it.items?.length) walk(it.items, depth + 1);
        }
      };
      walk(nodes, 0);
      setOutline(flat);
    } catch {
      setOutline([]);
    }
  };
  const goToOutline = async (entry: OutlineEntry) => {
    try {
      const dest = typeof entry.dest === "string" ? await pdf.getDestination?.(entry.dest) : entry.dest;
      const ref = Array.isArray(dest) ? dest[0] : null;
      const index = typeof ref === "number" ? ref : ref && pdf.getPageIndex ? await pdf.getPageIndex(ref) : null;
      if (typeof index === "number") goToPage(index + 1);
    } catch {
      setNotice({ tone: "err", text: "无法定位该目录项" });
    }
    setTocOpen(false);
  };

  /* ---------------- ask AI (page-cited) ---------------- */
  const [askOpen, setAskOpen] = useState(false);
  /** Thread + time of the last question, to find the AI answer and turn its [P页码] citations into links. */
  const [askSent, setAskSent] = useState<{ threadId: string; at: number } | null>(null);
  const [askRange, setAskRange] = useState("");
  const [askQuestion, setAskQuestion] = useState("");
  const [askSelection, setAskSelection] = useState<{ text: string; start: number; end: number } | null>(null);
  const [askBusy, setAskBusy] = useState(false);
  const askRef = useRef<HTMLDivElement | null>(null);
  /** Explicit conversation choice: the picker, else the AI panel's thread while it is still a group / bot. */
  const [askTargetPick, setAskTargetPick] = useState("");
  const aiTargets = useMemo(() => aiTargetOptions(snapshot), [snapshot]);
  const askTarget = resolveAiTarget(askTargetPick || docsAiThreadId, aiTargets);
  const pickAskTarget = (threadId: string) => {
    setAskTargetPick(threadId);
    setDocsAiThreadId?.(threadId);
  };

  const openAsk = () => {
    if (askOpen) {
      setAskOpen(false);
      return;
    }
    // Box-selected text inside the reader becomes the excerpt; its pages become the range.
    const sel = typeof window !== "undefined" ? window.getSelection() : null;
    const scroller = scrollerRef.current;
    let rangeText = String(currentPage);
    let selected: { text: string; start: number; end: number } | null = null;
    if (sel && !sel.isCollapsed && sel.rangeCount > 0 && scroller?.contains(sel.getRangeAt(0).commonAncestorContainer)) {
      const r = sel.getRangeAt(0);
      const pageOf = (n: Node) => Number((n.nodeType === 1 ? (n as Element) : n.parentElement)?.closest<HTMLElement>("[data-pdf-page]")?.dataset.pdfPage ?? 0);
      const a = pageOf(r.startContainer);
      const b = pageOf(r.endContainer);
      if (a && b) {
        rangeText = a === b ? String(a) : `${Math.min(a, b)}-${Math.max(a, b)}`;
        // remember which pages the selection came from: it is the excerpt only while the range stays the same
        selected = { text: sel.toString().trim(), start: Math.min(a, b), end: Math.max(a, b) };
      }
    }
    setAskSelection(selected);
    setAskRange(rangeText);
    setAskOpen(true);
  };

  const askParsedRange = askOpen ? parsePageRangeInput(askRange, numPages) : null;
  const askUsesSelection =
    !!askSelection &&
    !!askParsedRange &&
    askExcerptSource(askSelection, { start: askParsedRange.start, end: Math.min(askParsedRange.end, askParsedRange.start + ASK_MAX_PAGES - 1) }) === "selection";

  const pageText = async (page: number) => {
    const lines = groupIntoLines(await readPageTextItems(pdf, page)).map(lineText).filter(Boolean);
    return `[P${page}]\n${lines.join("\n")}`;
  };

  const sendAsk = async () => {
    const parsedRange = parsePageRangeInput(askRange, numPages);
    if (!parsedRange) {
      setNotice({ tone: "err", text: `页码范围无效（1–${numPages}），例如 3 或 3-5` });
      return;
    }
    // Only an explicitly chosen conversation — never a fallback to the first group / bot / thread.
    const threadId = askTarget;
    if (!threadId) {
      setNotice({ tone: "err", text: "请先选择要提问的群聊或 Bot" });
      return;
    }
    setAskBusy(true);
    const sentAt = Date.now();
    try {
      const end = Math.min(parsedRange.end, parsedRange.start + ASK_MAX_PAGES - 1);
      let text: string;
      if (askSelection && askExcerptSource(askSelection, { start: parsedRange.start, end }) === "selection") {
        text = askSelection.text;
      } else {
        const parts: string[] = [];
        for (let p = parsedRange.start; p <= end; p++) parts.push(await pageText(p));
        text = parts.join("\n\n");
      }
      const capsule = buildPdfCapsule({
        docId: doc.id,
        title: doc.title,
        fileName,
        baseVersionId: headVersionId,
        pageStart: parsedRange.start,
        pageEnd: end,
        text,
      });
      setDocsSelectionLabel(capsule.label);
      setCapsuleDetached(false);
      setDocsAiPanelOpen(true);
      await sendMessage(threadId, buildPdfAskPrompt({ label: capsule.label, question: askQuestion }), {
        // Legacy chip for older surfaces + the full Track 0 capsule (page anchor, baseVersionId, excerpt).
        contextCapsule: toLegacyCapsule(capsule),
        contextCapsules: [capsule],
      });
      setAskSent({ threadId, at: sentAt });
      setAskOpen(false);
      setAskQuestion("");
    } catch {
      setNotice({ tone: "err", text: "发送失败，请重试" });
    } finally {
      setAskBusy(false);
    }
  };

  /* ---------------- table → sheet ---------------- */
  const [tableBusy, setTableBusy] = useState(false);
  const extractTableToSheet = async () => {
    setTableBusy(true);
    try {
      const page = currentPage;
      const rows = extractTable(await readPageTextItems(pdf, page)).filter((r) => r.some((c) => c.trim()));
      if (rows.length === 0) {
        setNotice({ tone: "err", text: `P${page} 未识别到可抽取的表格文字（扫描件需先 OCR）` });
        return;
      }
      const label = formatPageLabel(page, page);
      const created = await desktopApi.createDoc({
        title: `${doc.title || "PDF"} · ${label} 表格`,
        kind: "sheet",
        sheets: [tableToSheetTab(rows, `${label} 表格`)],
      });
      if (!created) {
        setNotice({ tone: "err", text: "创建表格失败" });
        return;
      }
      setNotice({ tone: "ok", text: `已从 ${label} 抽取 ${rows.length} 行到新表格` });
      openDocInWorkspace(created.id);
    } catch {
      setNotice({ tone: "err", text: "表格抽取失败" });
    } finally {
      setTableBusy(false);
    }
  };

  /* ---------------- download ---------------- */
  const download = () => {
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "application/pdf" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName.toLowerCase().endsWith(".pdf") ? fileName : `${fileName}.pdf`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  // Outside click closes popovers (they live in the shell popover layer).
  useEffect(() => {
    if (!tocOpen && !askOpen) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node | null;
      if (isInEditorShellPopover(t) || tocRef.current?.contains(t) || askRef.current?.contains(t)) return;
      setTocOpen(false);
      setAskOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [tocOpen, askOpen]);

  const [pageDraft, setPageDraft] = useState<string | null>(null);
  const zoomBy = (dir: 1 | -1) => {
    const cur = scale;
    const next = dir > 0 ? ZOOM_STEPS.find((z) => z > cur + 0.001) : [...ZOOM_STEPS].reverse().find((z) => z < cur - 0.001);
    setZoom(clampZoom(next ?? cur));
  };

  const onRootKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
      e.preventDefault();
      searchRef.current?.focus();
      searchRef.current?.select();
    } else if (e.key === "Escape" && tool !== "none") {
      setTool("none");
    }
  };

  const annotationDisabledReason = readOnly
    ? "只读文档不可批注"
    : !parsed.writable
      ? "该文档内容不是批注数据，为避免覆盖已禁用批注"
      : undefined;

  const reviewRows: ReviewRow[] = pendingHunksFor(snapshot.reviewDiffs, doc.id).flatMap(({ reviewId, hunk }) => {
    const v = describeAnnotationHunk(hunk);
    return v ? [{ reviewId, hunk, page: v.page, content: v.label }] : [];
  });
  const citedReply = askSent
    ? latestCitedReply(snapshot.messagesByThread?.[askSent.threadId] ?? [], askSent.at, numPages)
    : null;

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden" onKeyDown={onRootKeyDown}>
      <input ref={stampInputRef} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => void onStampFile(e)} />
      <EditorShellToolbar
        className="flex shrink-0 items-center justify-between gap-2 px-3 py-1.5"
        style={{ background: "var(--bg-canvas)", borderBottom: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex min-w-0 items-center gap-1">
          <div ref={tocRef} className="relative">
            <ToolButton label="目录" active={tocOpen} onClick={() => void openToc()}>
              <ListTree size={14} strokeWidth={1.7} />
            </ToolButton>
            {tocOpen ? (
              <EditorShellPopover
                role="menu"
                className="max-h-[60vh] w-[280px] overflow-y-auto rounded-[12px] p-1.5"
                style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-strong)", boxShadow: "var(--shadow-md)", zIndex: 60 }}
              >
                {outline === null ? (
                  <div className="px-2.5 py-2 text-[12px]" style={{ color: "var(--ink-tertiary)" }}>正在读取目录…</div>
                ) : outline.length === 0 ? (
                  <div className="px-2.5 py-2 text-[12px]" style={{ color: "var(--ink-tertiary)" }}>该 PDF 没有目录</div>
                ) : (
                  outline.map((o, i) => (
                    <button
                      key={i}
                      type="button"
                      role="menuitem"
                      onClick={() => void goToOutline(o)}
                      className="block w-full truncate rounded-[8px] border-0 bg-transparent py-1.5 pr-2 text-left text-[12.5px] hover:bg-[var(--bg-subtle)]"
                      style={{ paddingLeft: 10 + o.depth * 12, color: o.depth ? "var(--ink-secondary)" : "var(--ink-primary)" }}
                    >
                      {o.title}
                    </button>
                  ))
                )}
              </EditorShellPopover>
            ) : null}
          </div>
          <label
            className="inline-flex h-7 w-[200px] items-center gap-1.5 rounded-[7px] px-2"
            style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}
          >
            <Search size={12.5} strokeWidth={1.8} style={{ color: "var(--ink-muted)" }} />
            <input
              ref={searchRef}
              data-pdf-search-input=""
              aria-label="全文检索"
              placeholder="检索全文（⌘F）"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void runSearch(e.shiftKey);
                } else if (e.key === "Escape") {
                  setQuery("");
                  setSearch(null);
                }
              }}
              className="min-w-0 flex-1 border-0 bg-transparent text-[12px] outline-none"
              style={{ color: "var(--ink-primary)" }}
            />
            {search ? (
              <span data-pdf-search-count="" className="tp-tabular shrink-0 text-[11px]" style={{ color: "var(--ink-tertiary)" }}>
                {search.busy ? "…" : search.hits.length ? `${search.active + 1} / ${search.hits.length}` : "无结果"}
              </span>
            ) : null}
          </label>
          {search && search.hits.length > 1 ? (
            <>
              <ToolButton label="上一个结果" onClick={() => void runSearch(true)}>
                <ChevronUp size={14} />
              </ToolButton>
              <ToolButton label="下一个结果" onClick={() => void runSearch(false)}>
                <ChevronDown size={14} />
              </ToolButton>
            </>
          ) : null}
        </div>

        <div className="flex items-center gap-0.5">
          <ToolButton label="高亮" active={tool === "highlight"} disabled={!annotationsWritable} title={annotationDisabledReason ?? "高亮：选中文字后松开"} onClick={() => pickTool("highlight")}>
            <Highlighter size={14} strokeWidth={1.7} />
          </ToolButton>
          <ToolButton label="下划线" active={tool === "underline"} disabled={!annotationsWritable} title={annotationDisabledReason ?? "下划线：选中文字后松开"} onClick={() => pickTool("underline")}>
            <Underline size={14} strokeWidth={1.7} />
          </ToolButton>
          <ToolButton label="手写签名" active={tool === "ink"} disabled={!annotationsWritable} title={annotationDisabledReason ?? "手写签名 / 自由笔迹"} onClick={() => pickTool("ink")}>
            <Signature size={14} strokeWidth={1.7} />
          </ToolButton>
          <ToolButton label="公章" active={tool === "stamp"} disabled={!annotationsWritable} title={annotationDisabledReason ?? "上传公章 / 签名图片后点击页面放置"} onClick={() => pickTool("stamp")}>
            <Stamp size={14} strokeWidth={1.7} />
          </ToolButton>
          <ToolButton label="删除批注" active={tool === "erase"} disabled={!annotationsWritable || annDoc.items.length === 0} title={annotationDisabledReason ?? "点击批注删除"} onClick={() => pickTool("erase")}>
            <Eraser size={14} strokeWidth={1.7} />
          </ToolButton>
          <Divider />
          <div ref={askRef} className="relative">
            <ToolButton label="问 AI" wide active={askOpen} onClick={openAsk} title="框选段落或输入页码范围，带页码引用提问">
              <Sparkles size={13.5} strokeWidth={1.7} />
              <span>问 AI</span>
            </ToolButton>
            {askOpen ? (
              <EditorShellPopover
                align="right"
                role="dialog"
                className="w-[300px] rounded-[14px] p-3"
                style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-strong)", boxShadow: "var(--shadow-md)", zIndex: 60 }}
              >
                <div className="mb-2 flex items-center justify-between text-[11.5px]" style={{ color: "var(--ink-tertiary)" }}>
                  <span>{askUsesSelection ? `已框选 ${askSelection!.text.length} 字` : "页码范围"}</span>
                  <span className="tp-tabular">共 {numPages} 页</span>
                </div>
                <input
                  data-pdf-ask-range=""
                  aria-label="页码范围"
                  value={askRange}
                  onChange={(e) => setAskRange(e.target.value)}
                  placeholder="如 3 或 3-5"
                  className="tp-input tp-tabular mb-2 h-[30px] w-full px-2.5 text-[12.5px]"
                />
                <textarea
                  data-pdf-ask-question=""
                  aria-label="问题"
                  value={askQuestion}
                  onChange={(e) => setAskQuestion(e.target.value)}
                  rows={3}
                  placeholder="想问什么？回答会用 [P页码] 标注出处"
                  className="tp-input mb-2.5 w-full resize-none px-2.5 py-2 text-[12.5px] leading-[1.5]"
                />
                <div className="mb-2.5">
                  <AiTargetPicker options={aiTargets} value={askTarget} onChange={pickAskTarget} disabled={askBusy} />
                </div>
                <div className="flex justify-end">
                  <ToolButton label="发送" wide disabled={askBusy || !askTarget} onClick={() => void sendAsk()}>
                    <span style={{ color: "var(--ink-primary)", fontWeight: 550 }}>{askBusy ? "发送中…" : "发送"}</span>
                  </ToolButton>
                </div>
              </EditorShellPopover>
            ) : null}
          </div>
          <ToolButton label="表格→Sheet" disabled={tableBusy} title="把当前页表格抽取为新表格文档" onClick={() => void extractTableToSheet()}>
            <Table2 size={14} strokeWidth={1.7} />
          </ToolButton>
          <ToolButton label="下载 PDF" onClick={download}>
            <Download size={14} strokeWidth={1.7} />
          </ToolButton>
        </div>
      </EditorShellToolbar>

      <PdfReviewPanel dataAttr="pdf" rows={reviewRows} onJump={goToPage} />
      {citedReply ? (
        <div
          data-pdf-cited-reply=""
          className="flex shrink-0 items-center gap-1.5 overflow-x-auto px-3 py-1 text-[12px]"
          style={{ background: "var(--bg-panel)", borderBottom: "0.5px solid var(--edge-hairline)", color: "var(--ink-secondary)" }}
        >
          <span className="shrink-0">AI 回答引用</span>
          {citedReply.citations.map((c, i) => (
            <button
              key={`${c.index}-${i}`}
              type="button"
              data-pdf-citation={c.page}
              title={`跳到 ${formatPageLabel(c.page, c.pageEnd)}`}
              className="tp-tabular h-6 shrink-0 cursor-pointer rounded-full border-0 px-2 text-[12px] hover:bg-[var(--bg-subtle)]"
              style={{ background: "var(--bg-card)", color: "var(--ink-primary)" }}
              onClick={() => goToPage(c.page)}
            >
              {formatPageLabel(c.page, c.pageEnd)}
            </button>
          ))}
        </div>
      ) : null}

      <div
        ref={scrollerRef}
        data-pdf-scroller=""
        onScroll={onScroll}
        tabIndex={0}
        className="relative min-h-0 flex-1 overflow-auto outline-none"
        style={{ background: "var(--bg-subtle)" }}
      >
        <div className="relative mx-auto" style={{ height: layout.total, width: Math.max(viewW, Math.max(...layout.widths) + 48) }}>
          {sizes.map((_, i) => {
            const n = i + 1;
            const live = i >= range.first && i <= range.last;
            return (
              <div
                key={n}
                data-pdf-page={n}
                className="absolute overflow-hidden"
                style={{
                  top: layout.offsets[i],
                  left: "50%",
                  width: layout.widths[i],
                  height: layout.heights[i],
                  transform: "translateX(-50%)",
                  background: "var(--bg-canvas)",
                  boxShadow: "0 0 0 0.5px var(--edge-strong)",
                }}
              >
                {live ? (
                  <PdfPageView
                    doc={pdf}
                    pageNumber={n}
                    scale={scale}
                    annotations={annotationsByPage.get(n) ?? []}
                    tool={annotationsWritable ? tool : "none"}
                    editable={annotationsWritable}
                    stampSrc={stampSrc}
                    hits={hitsByPage.get(n)}
                    onCreate={onCreate}
                    onRemove={onRemove}
                    onUpdate={onUpdate}
                    onSize={onPageSize}
                  />
                ) : (
                  <span className="tp-tabular absolute inset-0 flex items-center justify-center text-[11px]" style={{ color: "var(--ink-muted)" }}>
                    {n}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Floating page / zoom pill (macOS Preview style) */}
      <div
        className="pointer-events-auto absolute bottom-4 left-1/2 z-10 flex -translate-x-1/2 items-center gap-0.5 rounded-full px-1.5 py-1"
        style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-strong)", boxShadow: "var(--shadow-md)" }}
      >
        <input
          data-pdf-page-input=""
          aria-label="跳转到页"
          inputMode="numeric"
          value={pageDraft ?? String(currentPage)}
          onFocus={(e) => {
            setPageDraft(String(currentPage));
            e.currentTarget.select();
          }}
          onChange={(e) => setPageDraft(e.target.value.replace(/[^\d]/g, ""))}
          onBlur={() => setPageDraft(null)}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            const n = Number((e.currentTarget as HTMLInputElement).value);
            if (Number.isFinite(n) && n >= 1) goToPage(Math.min(numPages, n));
            setPageDraft(null);
          }}
          className="tp-tabular h-6 w-9 rounded-[6px] border-0 bg-transparent text-center text-[12px] outline-none focus:bg-[var(--bg-subtle)]"
          style={{ color: "var(--ink-primary)" }}
        />
        <span className="tp-tabular pr-1 text-[12px]" style={{ color: "var(--ink-tertiary)" }} aria-hidden="true">
          / {numPages}
        </span>
        <span data-pdf-page-indicator="" className="sr-only" aria-live="polite">
          {currentPage} / {numPages}
        </span>
        <Divider />
        <ToolButton label="缩小" onClick={() => zoomBy(-1)}>
          <Minus size={13} />
        </ToolButton>
        <button
          type="button"
          aria-label="适合宽度"
          title="适合宽度"
          onClick={() => setZoom("fit")}
          className="tp-tabular h-6 min-w-[46px] rounded-[6px] border-0 bg-transparent px-1 text-[12px] hover:bg-[var(--bg-subtle)]"
          style={{ color: zoom === "fit" ? "var(--ink-primary)" : "var(--ink-secondary)" }}
        >
          {Math.round(scale * 100)}%
        </button>
        <ToolButton label="放大" onClick={() => zoomBy(1)}>
          <Plus size={13} />
        </ToolButton>
      </div>

      {notice ? (
        <div
          role="status"
          className="absolute bottom-16 left-1/2 z-10 -translate-x-1/2 rounded-full px-3 py-1.5 text-[12px]"
          style={{
            background: "var(--bg-elevated)",
            border: "0.5px solid var(--edge-strong)",
            color: notice.tone === "err" ? "var(--status-danger)" : "var(--ink-secondary)",
            boxShadow: "var(--shadow-md)",
          }}
        >
          {notice.text}
        </div>
      ) : null}
    </div>
  );
}
