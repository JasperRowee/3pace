import React, { useEffect, useMemo, useRef, useState } from "react";
import type {
  AppBootstrapSnapshot,
  DocItem,
  FileAccessGrant,
  LocalFileNode,
} from "@3pace/shared";
import { BotAvatar } from "@3pace/ui";
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronRight,
  Copy,
  FileCheck2,
  FileCode2,
  FileSpreadsheet,
  FileText,
  FileUp,
  Folder,
  FolderGit2,
  FolderPlus,
  Image as ImageIcon,
  Layers,
  ListChecks,
  Loader2,
  RotateCcw,
  Sparkles,
  Trash2,
  Plus,
  Search,
  Share2,
  X,
} from "lucide-react";
import { appendAuthTokenToUrl, getAuthHeaders, resolveAuthedMediaUrl, type MobileApiClient } from "../api.ts";
import { flattenLocalTree, formatShortTime } from "../format.ts";
import { useMobileI18n } from "../lib/i18n.tsx";
import { buildDocClipboardItem, copyMobileFilesToClipboard } from "../lib/mobileClipboard.ts";
import { MobileRootHeader, type CapsuleOption, type ConnectionState } from "../MobileHeader.tsx";
import { MobileShareSheet } from "../screens/MobileShareSheet.tsx";

export interface DocsTabProps {
  snapshot: AppBootstrapSnapshot;
  api: MobileApiClient;
  connectionState?: ConnectionState;
  onOpenDoc: (docId: string) => void;
  onOpenLocalFile: (filePath: string, title: string, folderId?: string) => void;
  onOpenMe?: () => void;
}

type DocFilter = "all" | "doc" | "sheet" | "code";

const TAB_SCROLL_PAD =
  "calc(var(--m-tabbar-h, 88px) + max(var(--tp-safe-bottom, 0px), env(safe-area-inset-bottom, 0px), 12px))";

/** Track 9 mobile: server FTS5 search (pairing token, 250ms debounce, aborts superseded requests). */
interface MobileSearchHit {
  docId: string;
  title: string;
  kind: string;
  snippet: string;
}

function useMobileDocSearch(baseUrl: string, query: string): { hits: MobileSearchHit[]; loading: boolean } {
  const [state, setState] = useState<{ hits: MobileSearchHit[]; loading: boolean }>({ hits: [], loading: false });
  const q = query.trim();
  useEffect(() => {
    if (q.length < 2) {
      setState({ hits: [], loading: false });
      return;
    }
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      setState((s) => ({ ...s, loading: true }));
      const qs = new URLSearchParams({ q, limit: "50" });
      void fetch(`${baseUrl}/api/docs/search?${qs.toString()}`, { headers: { ...getAuthHeaders() }, signal: ctrl.signal })
        .then(async (res) => {
          const data = (await res.json().catch(() => ({}))) as { ok?: boolean; hits?: MobileSearchHit[] };
          if (!ctrl.signal.aborted) setState({ hits: res.ok && Array.isArray(data.hits) ? data.hits : [], loading: false });
        })
        .catch(() => {
          if (!ctrl.signal.aborted) setState({ hits: [], loading: false });
        });
    }, 250);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [baseUrl, q]);
  return state;
}

function stripSnippet(snippet: string): string {
  return snippet.replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
}

interface MobileTrashItem {
  docId: string;
  rootDocId: string;
  title: string;
  childCount: number;
  deletedAt: number;
  purgeAt: number;
}

/** Track 9 mobile trash: 30-day vault groups, restore, two-step purge. */
function MobileTrashList({ baseUrl, onChanged }: { baseUrl: string; onChanged?: () => void }) {
  const [items, setItems] = useState<MobileTrashItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);

  const load = React.useCallback(async () => {
    try {
      const res = await fetch(`${baseUrl}/api/trash`, { headers: { ...getAuthHeaders() } });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; items?: MobileTrashItem[]; error?: string };
      if (!res.ok || data.ok === false) throw new Error(data.error ?? `读取回收站失败 (${res.status})`);
      const seen = new Set<string>();
      setItems((data.items ?? []).filter((i) => (seen.has(i.rootDocId) ? false : (seen.add(i.rootDocId), true))));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "读取回收站失败");
    }
  }, [baseUrl]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (id: string, kind: "restore" | "purge") => {
    setBusyId(id);
    try {
      const res = await fetch(`${baseUrl}/api/trash/${encodeURIComponent(id)}${kind === "restore" ? "/restore" : ""}`, {
        method: kind === "restore" ? "POST" : "DELETE",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: kind === "restore" ? "{}" : undefined,
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        setError(data.error ?? `操作失败 (${res.status})`);
      } else onChanged?.();
    } finally {
      setBusyId(null);
      setConfirmId(null);
      await load();
    }
  };

  if (error && !items) return <div style={{ padding: "24px 16px", fontSize: 13, color: "var(--status-danger)" }}>{error}</div>;
  if (!items) {
    return (
      <div style={{ padding: 24, display: "flex", justifyContent: "center", color: "var(--m-ink-3)" }}>
        <Loader2 size={16} className="animate-spin" />
      </div>
    );
  }
  if (items.length === 0) {
    return (
      <div style={{ padding: "48px 16px", display: "flex", flexDirection: "column", alignItems: "center", gap: 8, color: "var(--m-ink-3)", fontSize: 13 }}>
        <Trash2 size={22} strokeWidth={1.5} />
        回收站是空的
      </div>
    );
  }
  return (
    <div>
      <div style={{ padding: "0 16px 8px", fontSize: 12, color: "var(--m-ink-3)" }}>删除的文件保留 30 天，到期自动清除</div>
      {error ? <div style={{ padding: "0 16px 8px", fontSize: 12, color: "var(--status-danger)" }}>{error}</div> : null}
      {items.map((it) => {
        const days = Math.max(0, Math.ceil((it.purgeAt - Date.now()) / 86_400_000));
        return (
          <div
            key={it.rootDocId}
            data-trash-row={it.rootDocId}
            style={{ minHeight: 56, padding: "0 16px", display: "flex", alignItems: "center", gap: 10, borderBottom: "0.5px solid var(--m-hairline)" }}
          >
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 14, color: "var(--m-ink)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {it.title || "未命名"}
                {it.childCount > 0 ? <span style={{ color: "var(--m-ink-3)" }}> · 含 {it.childCount} 项</span> : null}
              </div>
              <div className="tp-tabular" style={{ fontSize: 11.5, color: "var(--m-ink-3)", marginTop: 2 }}>
                {days} 天后清除
              </div>
            </div>
            <button
              type="button"
              data-action="restore"
              disabled={busyId !== null}
              onClick={() => void act(it.rootDocId, "restore")}
              className="tp-tap"
              style={{ minHeight: 44, minWidth: 44, padding: "0 12px", borderRadius: 999, border: "0.5px solid var(--m-border)", background: "var(--m-surface)", color: "var(--m-ink)", fontSize: 12.5, gap: 4 }}
            >
              <RotateCcw size={13} /> 恢复
            </button>
            <button
              type="button"
              data-action="purge"
              disabled={busyId !== null}
              onClick={() => (confirmId === it.rootDocId ? void act(it.rootDocId, "purge") : setConfirmId(it.rootDocId))}
              className="tp-tap"
              style={{ minHeight: 44, padding: "0 8px", border: "none", background: "transparent", color: "var(--status-danger)", fontSize: 12.5 }}
            >
              {confirmId === it.rootDocId ? "确认删除" : "删除"}
            </button>
          </div>
        );
      })}
    </div>
  );
}

const MOBILE_UPLOAD_MAX_BYTES = 64 * 1024 * 1024;

/** Long doc lists are windowed; shorter ones render plainly. */
export const MOBILE_VIRTUAL_THRESHOLD = 60;
export const MOBILE_DOC_ROW_H = 64;

export function computeVirtualRange(p: {
  scrollTop: number;
  viewportHeight: number;
  /** Offset of the list's top inside the scroller's content. */
  listTop: number;
  count: number;
  rowHeight: number;
  overscan?: number;
}): { start: number; end: number } {
  const overscan = p.overscan ?? 6;
  const top = Math.max(0, p.scrollTop - p.listTop);
  const bottom = Math.max(0, p.scrollTop + p.viewportHeight - p.listTop);
  const start = Math.min(p.count, Math.max(0, Math.floor(top / p.rowHeight) - overscan));
  const end = Math.min(p.count, Math.ceil(bottom / p.rowHeight) + overscan);
  return { start, end: Math.max(start, end) };
}

function scrollParentOf(el: HTMLElement | null): HTMLElement | null {
  for (let cur = el?.parentElement ?? null; cur; cur = cur.parentElement) {
    const oy = getComputedStyle(cur).overflowY;
    if ((oy === "auto" || oy === "scroll") && cur.scrollHeight > cur.clientHeight) return cur;
  }
  return null;
}

/**
 * Windowed rows inside whatever scrolls the page (nearest scrollable ancestor, else the window). Fixed row height,
 * passive scroll listener, rAF-coalesced updates; small lists bypass the window entirely.
 */
function MobileVirtualRows({ count, rowHeight, renderRow }: { count: number; rowHeight: number; renderRow: (index: number) => React.ReactNode }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const virtual = count > MOBILE_VIRTUAL_THRESHOLD;
  const [range, setRange] = useState(() => ({ start: 0, end: Math.min(count, 24) }));
  useEffect(() => {
    if (!virtual) return;
    const el = ref.current;
    const scroller = scrollParentOf(el);
    let raf = 0;
    const update = () => {
      raf = 0;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const viewTop = scroller ? scroller.getBoundingClientRect().top : 0;
      const viewportHeight = scroller ? scroller.clientHeight : window.innerHeight || 800;
      const scrollTop = scroller ? scroller.scrollTop : window.scrollY;
      const listTop = rect.top - viewTop + scrollTop;
      const next = computeVirtualRange({ scrollTop, viewportHeight, listTop, count, rowHeight });
      setRange((prev) => (prev.start === next.start && prev.end === next.end ? prev : next));
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    update();
    const target: HTMLElement | Window = scroller ?? window;
    target.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule, { passive: true });
    return () => {
      if (raf) cancelAnimationFrame(raf);
      target.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, [virtual, count, rowHeight]);
  if (!virtual) return <>{Array.from({ length: count }, (_, i) => renderRow(i))}</>;
  const items: React.ReactNode[] = [];
  for (let i = range.start; i < Math.min(range.end, count); i += 1) {
    items.push(
      <div key={i} style={{ position: "absolute", left: 0, right: 0, top: i * rowHeight, height: rowHeight, overflow: "hidden" }}>
        {renderRow(i)}
      </div>,
    );
  }
  return (
    <div ref={ref} data-mobile-virtual style={{ position: "relative", height: count * rowHeight }}>
      {items}
    </div>
  );
}

export function DocsTab({
  snapshot,
  api,
  connectionState,
  onOpenDoc,
  onOpenLocalFile,
  onOpenMe,
}: DocsTabProps) {
  const { t } = useMobileI18n();
  const [slimDocs, setSlimDocs] = useState<DocItem[] | null>(null);
  const [failedThumbs, setFailedThumbs] = useState<Record<string, boolean>>({});
  const [query, setQuery] = useState("");
  const [docFilter, setDocFilter] = useState<DocFilter>("all");
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(null);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderTitle, setNewFolderTitle] = useState("");
  const [savingFolder, setSavingFolder] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [localAddedCategories, setLocalAddedCategories] = useState<string[]>([]);
  const [addingCategory, setAddingCategory] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState("");
  const [savingCategory, setSavingCategory] = useState(false);
  const [projectFilter, setProjectFilter] = useState<string>("all");
  const [expandedFolderId, setExpandedFolderId] = useState<string | null>(null);
  const [treesByFolder, setTreesByFolder] = useState<Record<string, LocalFileNode[]>>({});
  const [uploadingPdf, setUploadingPdf] = useState(false);
  const [pdfUploadFeedback, setPdfUploadFeedback] = useState<string | null>(null);
  const [docSelectMode, setDocSelectMode] = useState(false);
  const [selectedDocIds, setSelectedDocIds] = useState<Record<string, boolean>>({});
  const [copiedDocId, setCopiedDocId] = useState<string | null>(null);
  const [batchCopyingDocs, setBatchCopyingDocs] = useState(false);
  const [docCopyToast, setDocCopyToast] = useState<string | null>(null);
  const pdfInputRef = useRef<HTMLInputElement | null>(null);
  const [segment, setSegment] = useState<"files" | "trash">("files");
  const ftsSearch = useMobileDocSearch(api.baseUrl, query);
  const [shareTarget, setShareTarget] = useState<{
    id: string;
    title: string;
    visibility: "private" | "shared";
    grants: FileAccessGrant[];
    ownerName?: string | null;
    sharedByName?: string | null;
    isOwner?: boolean;
  } | null>(null);

  const showDocCopyToast = (msg: string) => {
    setDocCopyToast(msg);
    window.setTimeout(() => setDocCopyToast((cur) => (cur === msg ? null : cur)), 2000);
  };

  useEffect(() => {
    let active = true;
    void api.fetchDocsSlim().then((docs) => {
      if (active && docs) {
        setSlimDocs(docs);
      }
    });
    return () => {
      active = false;
    };
  }, [api, snapshot.docs.length]);

  const effectiveDocs = slimDocs ?? snapshot.docs;

  const isImageDoc = (doc: DocItem): boolean => {
    const name = `${doc.pdfFileName ?? ""} ${doc.title ?? ""}`.toLowerCase();
    const mime = ((doc as DocItem & { mimeType?: string }).mimeType ?? "").toLowerCase();
    return mime.startsWith("image/") || /\.(jpe?g|png|webp|gif|bmp|avif)(\b|$)/i.test(name);
  };

  const getImageThumbUrl = (doc: DocItem): string | null => {
    if (!isImageDoc(doc)) return null;
    if (doc.pdfUrl) {
      return resolveAuthedMediaUrl(doc.pdfUrl, api.baseUrl);
    }
    return appendAuthTokenToUrl(`${api.baseUrl}/api/docs/${encodeURIComponent(doc.id)}/thumbnail`);
  };

  const docById = useMemo(
    () => new Map(effectiveDocs.map((d) => [d.id, d])),
    [effectiveDocs],
  );

  const projectMap = useMemo(
    () => new Map(snapshot.projects.map((p) => [p.id, p.name])),
    [snapshot.projects],
  );

  const capsuleOptions = useMemo<CapsuleOption[]>(
    () => [
      { value: "all", label: "全部项目" },
      ...snapshot.projects.map((p) => ({ value: p.id, label: p.name })),
    ],
    [snapshot.projects],
  );
  const activeProjectLabel =
    projectFilter === "all" ? "全部项目" : (projectMap.get(projectFilter) ?? "全部项目");

  const getDocCategory = (doc: DocItem): string | null => {
    const raw = (doc as DocItem & { category?: string | null }).category;
    return typeof raw === "string" && raw.trim() ? raw.trim() : null;
  };

  const docCategories = useMemo(() => {
    const snapshotCats =
      (snapshot as AppBootstrapSnapshot & { docCategories?: string[] }).docCategories ?? [];
    const merged: string[] = [];
    const seen = new Set<string>();
    for (const c of [...snapshotCats, ...localAddedCategories]) {
      const trimmed = String(c ?? "").trim();
      if (!trimmed || seen.has(trimmed)) continue;
      seen.add(trimmed);
      merged.push(trimmed);
    }
    return merged;
  }, [snapshot, localAddedCategories]);

  const effectiveFolderId = currentFolderId && docById.has(currentFolderId) ? currentFolderId : null;
  const currentFolder = effectiveFolderId ? (docById.get(effectiveFolderId) ?? null) : null;

  const goParentFolder = () => {
    if (!effectiveFolderId) return;
    setCurrentFolderId(currentFolder?.parentId ?? null);
  };

  const exitToRoot = () => {
    setCurrentFolderId(null);
  };

  const folderBreadcrumbs = useMemo(() => {
    const crumbs: DocItem[] = [];
    const seen = new Set<string>();
    let cur = effectiveFolderId ? docById.get(effectiveFolderId) : undefined;
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      crumbs.unshift(cur);
      cur = cur.parentId ? docById.get(cur.parentId) : undefined;
    }
    return crumbs;
  }, [effectiveFolderId, docById]);

  const hubActivity = useMemo(() => {
    const bots = snapshot.bots ?? [];
    const primaryBot =
      (snapshot.me?.assistantBotId
        ? bots.find((b) => b.id === snapshot.me?.assistantBotId)
        : null) ??
      bots.find((b) => !b.isRemoteFriendBot) ??
      bots[0] ??
      null;

    const nonFolders = effectiveDocs
      .filter((d) => d.kind !== "folder")
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    const botDoc =
      nonFolders.find((d) => d.createdBy === "bot" || Boolean(d.createdByBotId)) ??
      nonFolders[0] ??
      null;
    const docBot =
      (botDoc?.createdByBotId ? bots.find((b) => b.id === botDoc.createdByBotId) : null) ??
      primaryBot;

    const childrenCounts = new Map<string, number>();
    for (const d of effectiveDocs) {
      if (d.parentId) childrenCounts.set(d.parentId, (childrenCounts.get(d.parentId) ?? 0) + 1);
    }
    const rootFolders = effectiveDocs
      .filter((d) => d.kind === "folder" && !d.parentId)
      .sort((a, b) => (childrenCounts.get(b.id) ?? 0) - (childrenCounts.get(a.id) ?? 0));
    const reviewFolder = rootFolders[0] ?? null;
    const reviewFolderCount = reviewFolder ? (childrenCounts.get(reviewFolder.id) ?? 0) : 0;

    const now = Date.now();
    const recentCount = nonFolders.filter((d) => now - (d.updatedAt ?? 0) <= 7 * 86_400_000).length;
    const folderCount = effectiveDocs.filter((d) => d.kind === "folder").length;

    return {
      botDoc,
      docBot,
      reviewFolder,
      reviewFolderCount,
      recentCount: recentCount || nonFolders.length,
      totalFiles: nonFolders.length,
      folderCount,
    };
  }, [effectiveDocs, snapshot.bots, snapshot.me?.assistantBotId]);

  const trimmedQuery = query.trim().toLowerCase();

  const scopedDocs = useMemo(() => {
    return effectiveDocs.filter((d) => {
      if (projectFilter !== "all" && d.projectId !== projectFilter) return false;
      if (categoryFilter !== "all" && getDocCategory(d) !== categoryFilter) return false;
      if (trimmedQuery) {
        const cat = getDocCategory(d) ?? "";
        const proj = d.projectId ? (projectMap.get(d.projectId) ?? "") : "";
        const haystack = `${d.title} ${cat} ${proj} ${d.pdfFileName ?? ""}`.toLowerCase();
        if (!haystack.includes(trimmedQuery)) return false;
      }
      return true;
    });
  }, [effectiveDocs, projectFilter, categoryFilter, trimmedQuery, projectMap]);

  const categoryCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const d of effectiveDocs) {
      if (projectFilter !== "all" && d.projectId !== projectFilter) continue;
      const cat = getDocCategory(d);
      if (cat) map.set(cat, (map.get(cat) ?? 0) + 1);
    }
    return map;
  }, [effectiveDocs, projectFilter]);

  const nonEmptyCategories = useMemo(
    () => docCategories.filter((cat) => (categoryCounts.get(cat) ?? 0) > 0 || categoryFilter === cat),
    [docCategories, categoryCounts, categoryFilter],
  );

  const childCountByFolderId = useMemo(() => {
    const counts = new Map<string, number>();
    for (const d of scopedDocs) {
      if (d.parentId) {
        counts.set(d.parentId, (counts.get(d.parentId) ?? 0) + 1);
      }
    }
    return counts;
  }, [scopedDocs]);

  const dirDocs = useMemo(
    () => (trimmedQuery ? scopedDocs : scopedDocs.filter((d) => (d.parentId ?? null) === effectiveFolderId)),
    [scopedDocs, effectiveFolderId, trimmedQuery],
  );

  const ftsOnlyHits = useMemo(() => {
    if (!trimmedQuery) return [];
    const localIds = new Set(scopedDocs.map((d) => d.id));
    return ftsSearch.hits.filter((h) => !localIds.has(h.docId));
  }, [ftsSearch.hits, scopedDocs, trimmedQuery]);

  const scopedFolders = useMemo(() => {
    return snapshot.mountedFolders.filter((f) => {
      if (projectFilter !== "all" && f.projectId !== projectFilter) return false;
      if (trimmedQuery) {
        const hay = `${f.name} ${f.rootPath}`.toLowerCase();
        if (!hay.includes(trimmedQuery)) return false;
      }
      return true;
    });
  }, [snapshot.mountedFolders, projectFilter, trimmedQuery]);

  const skillNameSet = useMemo(
    () => new Set(snapshot.skills.map((s) => s.name.trim().toLowerCase())),
    [snapshot.skills],
  );

  const foldersList = dirDocs.filter((d) => d.kind === "folder");
  const docsList = dirDocs.filter((d) => {
    if (d.kind === "folder" || d.kind === "sheet" || d.kind === "code") return false;
    const titleLower = (d.title || "").trim().toLowerCase();
    if (
      titleLower === "skill.md" ||
      titleLower.endsWith("/skill.md") ||
      titleLower.startsWith("skill:") ||
      skillNameSet.has(titleLower)
    ) {
      return false;
    }
    return true;
  });
  const sheetsList = dirDocs.filter((d) => d.kind === "sheet");
  const codeDocsList = dirDocs.filter((d) => d.kind === "code");

  const repoQuickFiles = useMemo(() => {
    const all = [
      ...snapshot.reviewDiffs
        .filter((d) => Boolean(d.localFilePath))
        .map((d) => ({
          path: d.localFilePath!,
          title: d.targetTitle,
          badge: `+${d.additions}/-${d.deletions}`,
        })),
      ...snapshot.artifacts
        .filter((a) => Boolean(a.localFilePath))
        .map((a) => ({
          path: a.localFilePath!,
          title: a.title,
          badge: a.kind.toUpperCase(),
        })),
    ];
    if (!trimmedQuery) return all;
    return all.filter((rf) => `${rf.title} ${rf.path}`.toLowerCase().includes(trimmedQuery));
  }, [snapshot.reviewDiffs, snapshot.artifacts, trimmedQuery]);

  const resolveClipboardItemForDoc = async (doc: DocItem) => {
    let targetDoc = doc;
    if (
      doc.kind !== "pdf" &&
      doc.kind !== "file" &&
      doc.kind !== "folder" &&
      !(doc.content && doc.content.trim()) &&
      !(doc.sheets && doc.sheets.length > 0)
    ) {
      try {
        const fullDoc = await api.fetchDoc(doc.id);
        if (fullDoc) targetDoc = fullDoc;
      } catch {
        // Fall back to summary doc
      }
    }
    return buildDocClipboardItem(targetDoc, api.baseUrl);
  };

  const handleQuickCopyDoc = async (doc: DocItem) => {
    const item = await resolveClipboardItemForDoc(doc);
    const res = await copyMobileFilesToClipboard([item], { apiBase: api.baseUrl });
    if (res.ok) {
      setCopiedDocId(doc.id);
      showDocCopyToast(`已复制「${doc.title}」`);
      window.setTimeout(() => setCopiedDocId((cur) => (cur === doc.id ? null : cur)), 2000);
    } else if (res.error) {
      showDocCopyToast(res.error);
    }
  };

  const toggleSelectDocId = (docId: string) => {
    setSelectedDocIds((prev) => {
      const next = { ...prev };
      if (next[docId]) delete next[docId];
      else next[docId] = true;
      return next;
    });
  };

  const handleBatchCopySelectedDocs = async () => {
    const ids = Object.keys(selectedDocIds).filter((id) => selectedDocIds[id]);
    if (ids.length === 0 || batchCopyingDocs) return;
    setBatchCopyingDocs(true);
    try {
      const targets = ids.map((id) => docById.get(id)).filter((d): d is DocItem => Boolean(d && d.kind !== "folder"));
      if (targets.length === 0) return;
      const items = await Promise.all(targets.map((d) => resolveClipboardItemForDoc(d)));
      const res = await copyMobileFilesToClipboard(items, { apiBase: api.baseUrl });
      if (res.ok) {
        showDocCopyToast(`已复制 ${res.count || items.length} 项文件`);
        setDocSelectMode(false);
        setSelectedDocIds({});
      } else {
        showDocCopyToast(res.error || "批量复制失败");
      }
    } finally {
      setBatchCopyingDocs(false);
    }
  };

  const handleCreateFolder = async () => {
    const title = newFolderTitle.trim();
    if (!title || savingFolder) return;
    setSavingFolder(true);
    try {
      const res = await api.createDoc({
        title,
        kind: "folder",
        parentId: effectiveFolderId,
        ...(categoryFilter !== "all" ? { category: categoryFilter } : {}),
        ...(projectFilter !== "all" ? { projectId: projectFilter } : {}),
      });
      if (res.ok) {
        setNewFolderTitle("");
        setCreatingFolder(false);
      }
    } finally {
      setSavingFolder(false);
    }
  };

  const handleAddDocCategory = async () => {
    const trimmed = newCategoryName.trim();
    if (!trimmed || savingCategory) return;
    setSavingCategory(true);
    try {
      const res = await api.addDocCategory(trimmed);
      if (res.ok) {
        setLocalAddedCategories((prev) => (prev.includes(trimmed) ? prev : [...prev, trimmed]));
        setNewCategoryName("");
        setAddingCategory(false);
      }
    } finally {
      setSavingCategory(false);
    }
  };

  const handleUploadPdfFile = async (file: File) => {
    if (uploadingPdf) return;
    if (file.size > MOBILE_UPLOAD_MAX_BYTES) {
      setPdfUploadFeedback("超过 64 MB");
      window.setTimeout(() => setPdfUploadFeedback(null), 2200);
      return;
    }
    setUploadingPdf(true);
    setPdfUploadFeedback(null);
    try {
      const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
      const projectId = projectFilter !== "all" ? projectFilter : null;
      if (!isPdf) {
        // Any other format: store as an attachment-backed file doc in the current folder.
        const att = await api.uploadAttachment(file);
        if (!att) {
          setPdfUploadFeedback("上传失败");
          return;
        }
        const res = await api.createDoc({
          title: file.name.replace(/\.[^.]+$/, "") || file.name,
          kind: "file" as DocItem["kind"],
          projectId,
          parentId: effectiveFolderId,
          ...({ fileUrl: att.url, fileAttachmentId: att.id, fileName: file.name, fileSizeBytes: att.sizeBytes || file.size, fileMime: att.mimeType } as object),
        } as Parameters<MobileApiClient["createDoc"]>[0]);
        setPdfUploadFeedback(res.ok ? "已上传" : (res.error || "上传失败"));
        return;
      }
      const dataBase64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      }).catch(() => "");
      if (!dataBase64) {
        setPdfUploadFeedback("读取失败");
        return;
      }
      const cleanTitle = file.name.replace(/\.pdf$/i, "").trim() || "PDF 文档";
      const res = await api.savePdfToDocs({
        title: cleanTitle,
        projectId,
        dataBase64,
        fileName: file.name,
        pdfFileName: file.name,
        pdfSizeBytes: file.size,
      });
      setPdfUploadFeedback(res.ok ? "已上传" : (res.error || "上传失败"));
    } finally {
      setUploadingPdf(false);
      window.setTimeout(() => setPdfUploadFeedback(null), 2200);
    }
  };

  const toggleFolder = async (folderId: string) => {
    if (expandedFolderId === folderId) {
      setExpandedFolderId(null);
      return;
    }
    setExpandedFolderId(folderId);
    if (!treesByFolder[folderId]) {
      const tree = await api.fetchMountedTree(folderId);
      setTreesByFolder((prev) => ({ ...prev, [folderId]: tree }));
    }
  };

  const formatPdfSize = (bytes?: number | null): string => {
    if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return "";
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
    if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${bytes} B`;
  };

  const renderDocIcon = (doc: DocItem) => {
    if (doc.kind === "sheet") return <FileSpreadsheet size={16} strokeWidth={1.75} />;
    if (doc.kind === "code") return <FileCode2 size={16} strokeWidth={1.75} />;
    if (doc.kind === "pdf") return <FileText size={16} strokeWidth={1.9} />;
    if (doc.kind === "board" || doc.kind === "slide") return <Layers size={16} strokeWidth={1.75} />;
    return <FileText size={16} strokeWidth={1.75} />;
  };

  const filterPills: Array<{ id: DocFilter; label: string }> = [
    { id: "all", label: "全部" },
    { id: "doc", label: "文档" },
    { id: "sheet", label: "表格" },
    { id: "code", label: "代码" },
  ];

  const showDocs = docFilter === "all" || docFilter === "doc";
  const showSheets = docFilter === "all" || docFilter === "sheet";
  const showCode = docFilter === "all" || docFilter === "code";
  const showRepoFiles = showCode && categoryFilter === "all" && !effectiveFolderId;

  const visibleDocItemCount =
    foldersList.length +
    (showDocs ? docsList.length : 0) +
    (showSheets ? sheetsList.length : 0) +
    (showCode ? codeDocsList.length : 0) +
    (showRepoFiles ? scopedFolders.length + repoQuickFiles.length : 0);

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        flex: 1,
        minHeight: 0,
        background: "var(--m-cool-canvas, #F8F9FA)",
      }}
    >
      <MobileRootHeader
        title={t("nav.docs", "文件")}
        userName={snapshot.me.name}
        p2pOnline={snapshot.me.p2pOnline}
        connectionState={connectionState}
        capsuleLabel={snapshot.projects.length > 0 ? activeProjectLabel : undefined}
        capsuleOptions={snapshot.projects.length > 0 ? capsuleOptions : undefined}
        capsuleValue={projectFilter}
        onSelectCapsule={setProjectFilter}
        onPressAvatar={onOpenMe}
      />

      <div
        className="tp-scroll-y tp-tab-content-pad tp-duo-readable-scroll"
        style={{ paddingBottom: TAB_SCROLL_PAD }}
      >
        {/* Search Input */}
        <div style={{ padding: "4px 16px 10px" }}>
          <div
            style={{
              height: 36,
              borderRadius: 12,
              border: "0.5px solid var(--m-border)",
              background: "var(--m-surface)",
              padding: "0 11px",
              display: "flex",
              alignItems: "center",
              gap: 8,
            }}
          >
            <Search size={14} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索文档、表格、代码或文件夹…"
              style={{
                flex: 1,
                minWidth: 0,
                border: "none",
                outline: "none",
                background: "transparent",
                color: "var(--m-ink)",
                fontSize: 13.5,
              }}
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label="清空搜索"
                style={{
                  border: "none",
                  background: "transparent",
                  color: "var(--m-ink-3)",
                  padding: 2,
                  display: "inline-flex",
                  cursor: "pointer",
                }}
              >
                <X size={13} />
              </button>
            )}
          </div>
        </div>

        {/* Track 9: files / trash segment */}
        <div style={{ padding: "0 16px 10px" }}>
          <div
            role="tablist"
            aria-label="文件视图"
            style={{ display: "flex", padding: 2, borderRadius: 999, background: "var(--m-subtle)", border: "0.5px solid var(--m-border)" }}
          >
            {([
              ["files", "全部文件"],
              ["trash", "回收站"],
            ] as const).map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={segment === id}
                data-docs-segment={id}
                onClick={() => setSegment(id)}
                className="tp-tap"
                style={{
                  flex: 1,
                  minHeight: 32,
                  borderRadius: 999,
                  border: "none",
                  background: segment === id ? "var(--m-surface)" : "transparent",
                  color: segment === id ? "var(--m-ink)" : "var(--m-ink-3)",
                  fontSize: 12.5,
                  fontWeight: segment === id ? 600 : 500,
                  boxShadow: segment === id ? "0 1px 2px rgba(15, 23, 42, 0.06)" : undefined,
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {segment === "trash" ? (
          <MobileTrashList baseUrl={api.baseUrl} />
        ) : (
        <>
        {/* Top-Preserved Recent & Collaboration Activity Strip (stays anchored when entering folders) */}
        {!trimmedQuery && effectiveDocs.length > 0 && (
          <div
            data-docs-activity-strip
            className="tp-hide-scrollbar"
            style={{
              display: "flex",
              alignItems: "stretch",
              gap: 10,
              padding: "0 16px 12px",
              overflowX: "auto",
              WebkitOverflowScrolling: "touch",
            }}
          >
            {/* Card 1: Latest Output / Bot Activity */}
            <button
              type="button"
              onClick={() => {
                if (hubActivity.botDoc) onOpenDoc(hubActivity.botDoc.id);
              }}
              className="tp-tap"
              style={{
                minWidth: 206,
                maxWidth: 236,
                flexShrink: 0,
                padding: "10px 12px",
                borderRadius: 16,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                color: "var(--m-ink)",
                display: "flex",
                flexDirection: "column",
                justifyContent: "space-between",
                gap: 8,
                textAlign: "left",
                cursor: hubActivity.botDoc ? "pointer" : "default",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, width: "100%" }}>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11, fontWeight: 600, color: "#4F46E5" }}>
                  <span style={{ width: 6, height: 6, borderRadius: 999, background: "#4F46E5" }} />
                  <span>{hubActivity.docBot ? `${hubActivity.docBot.name} 协作动态` : "最近更新"}</span>
                </span>
                <ArrowUpRight size={13} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, width: "100%" }}>
                {hubActivity.docBot ? (
                  <div style={{ flexShrink: 0 }}>
                    <BotAvatar bot={hubActivity.docBot} size={26} state="idle" />
                  </div>
                ) : (
                  <span
                    style={{
                      width: 26,
                      height: 26,
                      borderRadius: 8,
                      background: "rgba(79, 70, 229, 0.1)",
                      color: "#4F46E5",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      flexShrink: 0,
                    }}
                  >
                    <FileText size={13.5} />
                  </span>
                )}
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: 12.5, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {hubActivity.botDoc?.title || "暂无最新产出"}
                  </div>
                  <div style={{ fontSize: 10.5, color: "var(--m-ink-3)", marginTop: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {hubActivity.botDoc ? `${formatShortTime(hubActivity.botDoc.updatedAt)} · 点击打开` : "最新文档会出现在这里"}
                  </div>
                </div>
              </div>
            </button>

            {/* Card 2: Folder Quick Inspection */}
            {hubActivity.reviewFolder && (
              <button
                type="button"
                onClick={() => setCurrentFolderId(hubActivity.reviewFolder!.id)}
                className="tp-tap"
                style={{
                  minWidth: 192,
                  maxWidth: 224,
                  flexShrink: 0,
                  padding: "10px 12px",
                  borderRadius: 16,
                  border: "0.5px solid var(--m-border)",
                  background: "var(--m-surface)",
                  color: "var(--m-ink)",
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "space-between",
                  gap: 8,
                  textAlign: "left",
                  cursor: "pointer",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, width: "100%" }}>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11, fontWeight: 600, color: "#D97706" }}>
                    <span style={{ width: 6, height: 6, borderRadius: 999, background: "#D97706" }} />
                    <span>活跃目录</span>
                  </span>
                  <ArrowUpRight size={13} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, width: "100%" }}>
                  <span
                    style={{
                      width: 26,
                      height: 26,
                      borderRadius: 8,
                      background: "rgba(217, 119, 6, 0.12)",
                      color: "#D97706",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      flexShrink: 0,
                    }}
                  >
                    <FileCheck2 size={14} strokeWidth={1.9} />
                  </span>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: 12.5, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {hubActivity.reviewFolder.title}
                    </div>
                    <div className="tp-tabular" style={{ fontSize: 10.5, color: "var(--m-ink-3)", marginTop: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      含 {hubActivity.reviewFolderCount} 项 · 点击进入
                    </div>
                  </div>
                </div>
              </button>
            )}

            {/* Card 3: Recent 7-Day Activity Pulse */}
            <button
              type="button"
              onClick={() => {
                setCurrentFolderId(null);
                setDocFilter("all");
              }}
              className="tp-tap"
              style={{
                minWidth: 186,
                maxWidth: 216,
                flexShrink: 0,
                padding: "10px 12px",
                borderRadius: 16,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                color: "var(--m-ink)",
                display: "flex",
                flexDirection: "column",
                justifyContent: "space-between",
                gap: 8,
                textAlign: "left",
                cursor: "pointer",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, width: "100%" }}>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11, fontWeight: 600, color: "#059669" }}>
                  <span style={{ width: 6, height: 6, borderRadius: 999, background: "#059669" }} />
                  <span>近期同步</span>
                </span>
                <ArrowUpRight size={13} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, width: "100%" }}>
                <span
                  style={{
                    width: 26,
                    height: 26,
                    borderRadius: 8,
                    background: "rgba(5, 150, 105, 0.12)",
                    color: "#059669",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    flexShrink: 0,
                  }}
                >
                  <Sparkles size={13.5} strokeWidth={1.9} />
                </span>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="tp-tabular" style={{ fontSize: 12.5, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    近 7 天活跃 {hubActivity.recentCount} 份
                  </div>
                  <div className="tp-tabular" style={{ fontSize: 10.5, color: "var(--m-ink-3)", marginTop: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {hubActivity.folderCount} 文件夹 · {hubActivity.totalFiles} 文件
                  </div>
                </div>
              </div>
            </button>
          </div>
        )}

        {/* Track 9: full-text (FTS5) hits that the local title filter misses */}
        {ftsOnlyHits.length > 0 ? (
          <div style={{ padding: "0 0 8px" }}>
            <div style={{ padding: "0 16px 6px", fontSize: 11.5, fontWeight: 600, color: "var(--m-ink-3)" }}>全文匹配</div>
            {ftsOnlyHits.map((h) => (
              <button
                key={h.docId}
                type="button"
                data-fts-hit={h.docId}
                onClick={() => onOpenDoc(h.docId)}
                className="tp-tap"
                style={{
                  width: "100%",
                  minHeight: 52,
                  padding: "6px 16px",
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "flex-start",
                  justifyContent: "center",
                  gap: 2,
                  border: "none",
                  borderBottom: "0.5px solid var(--m-hairline)",
                  background: "transparent",
                  textAlign: "left",
                }}
              >
                <span style={{ fontSize: 14, color: "var(--m-ink)", maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{h.title}</span>
                <span style={{ fontSize: 12, color: "var(--m-ink-3)", maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{stripSnippet(h.snippet)}</span>
              </button>
            ))}
          </div>
        ) : null}

        {/* Action Pills + Type Filter Pills */}
        <div
          style={{
            padding: "0 16px 10px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            flexWrap: "wrap",
          }}
        >
          <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
            <input
              ref={pdfInputRef}
              type="file"
              style={{ display: "none" }}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void handleUploadPdfFile(file);
              }}
            />
            <button
              type="button"
              disabled={uploadingPdf}
              onClick={() => pdfInputRef.current?.click()}
              className="tp-tap"
              style={{
                height: 26,
                minHeight: 26,
                padding: "0 9px",
                borderRadius: 999,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                color: "var(--m-ink-2)",
                fontSize: 11.5,
                fontWeight: 600,
                gap: 4,
                opacity: uploadingPdf ? 0.65 : 1,
              }}
            >
              {uploadingPdf ? <Loader2 size={11.5} className="animate-spin" /> : <FileUp size={11.5} />}
              <span>{pdfUploadFeedback ?? (uploadingPdf ? "上传中" : "上传文件")}</span>
            </button>
            <button
              type="button"
              onClick={() => setCreatingFolder((v) => !v)}
              className="tp-tap"
              style={{
                height: 26,
                minHeight: 26,
                padding: "0 9px",
                borderRadius: 999,
                border: "0.5px solid var(--m-border)",
                background: creatingFolder ? "var(--m-capsule-bg)" : "var(--m-surface)",
                color: creatingFolder ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                fontSize: 11.5,
                fontWeight: 600,
                gap: 4,
              }}
            >
              <FolderPlus size={11.5} />
              <span>+ 文件夹</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setDocSelectMode((v) => {
                  if (v) setSelectedDocIds({});
                  return !v;
                });
              }}
              className="tp-tap"
              style={{
                height: 26,
                minHeight: 26,
                padding: "0 9px",
                borderRadius: 999,
                border: "0.5px solid var(--m-border)",
                background: docSelectMode ? "var(--m-capsule-bg)" : "var(--m-surface)",
                color: docSelectMode ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                fontSize: 11.5,
                fontWeight: 600,
                gap: 4,
              }}
            >
              <ListChecks size={11.5} />
              <span>{docSelectMode ? "取消" : "批量复制"}</span>
            </button>
          </div>
          <div className="tp-capsule-strip">
            {filterPills.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setDocFilter(p.id)}
                className={`tp-capsule-pill ${docFilter === p.id ? "is-active" : ""}`}
                style={{ height: 26, padding: "0 10px", fontSize: 12 }}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        {/* Horizontal scrollable custom category filter pills — hidden inside a folder, zero-count categories hidden */}
        {!effectiveFolderId && (
        <div
          className="tp-hide-scrollbar"
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            padding: "0 16px 10px",
            overflowX: "auto",
            WebkitOverflowScrolling: "touch",
          }}
        >
          <button
            type="button"
            onClick={() => setCategoryFilter("all")}
            className={`tp-capsule-pill ${categoryFilter === "all" ? "is-active" : ""}`}
            style={{
              height: 25,
              padding: "0 10px",
              fontSize: 11.5,
              flexShrink: 0,
              whiteSpace: "nowrap",
            }}
          >
            全部
          </button>
          {nonEmptyCategories.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCategoryFilter((cur) => (cur === cat ? "all" : cat))}
              className={`tp-capsule-pill ${categoryFilter === cat ? "is-active" : ""}`}
              style={{
                height: 25,
                padding: "0 10px",
                fontSize: 11.5,
                flexShrink: 0,
                whiteSpace: "nowrap",
              }}
            >
              {cat}
            </button>
          ))}
          {addingCategory ? (
            <div style={{ display: "inline-flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
              <input
                type="text"
                autoFocus
                value={newCategoryName}
                disabled={savingCategory}
                placeholder="类别名称"
                onChange={(e) => setNewCategoryName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void handleAddDocCategory();
                  } else if (e.key === "Escape") {
                    setAddingCategory(false);
                    setNewCategoryName("");
                  }
                }}
                style={{
                  width: 96,
                  height: 25,
                  padding: "0 8px",
                  borderRadius: 999,
                  border: "1px solid var(--m-border)",
                  background: "var(--m-surface)",
                  color: "var(--m-ink)",
                  fontSize: 11.5,
                  outline: "none",
                }}
              />
              <button
                type="button"
                disabled={savingCategory || !newCategoryName.trim()}
                aria-label="确认新建类别"
                onClick={() => void handleAddDocCategory()}
                className="tp-tap"
                style={{
                  width: 25,
                  minWidth: 25,
                  height: 25,
                  minHeight: 25,
                  borderRadius: 999,
                  border: "none",
                  background: "var(--m-capsule-bg)",
                  color: "var(--m-capsule-ink)",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  opacity: savingCategory || !newCategoryName.trim() ? 0.5 : 1,
                }}
              >
                {savingCategory ? <Loader2 size={11} className="animate-spin" /> : <Check size={11.5} />}
              </button>
              <button
                type="button"
                aria-label="取消新建类别"
                onClick={() => {
                  setAddingCategory(false);
                  setNewCategoryName("");
                }}
                className="tp-tap"
                style={{
                  width: 25,
                  minWidth: 25,
                  height: 25,
                  minHeight: 25,
                  borderRadius: 999,
                  border: "0.5px solid var(--m-border)",
                  background: "var(--m-surface)",
                  color: "var(--m-ink-3)",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <X size={11.5} />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setAddingCategory(true)}
              className="tp-tap"
              style={{
                height: 25,
                minHeight: 25,
                padding: "0 9px",
                borderRadius: 999,
                border: "1px dashed var(--m-border)",
                background: "transparent",
                color: "var(--m-ink-2)",
                fontSize: 11.5,
                fontWeight: 500,
                display: "inline-flex",
                alignItems: "center",
                gap: 3,
                flexShrink: 0,
                whiteSpace: "nowrap",
              }}
            >
              <Plus size={11} strokeWidth={2} />
              <span>新建类别</span>
            </button>
          )}
        </div>
        )}

        {/* Crisp Folder Navigation Bar (`← 上一级`, `× 直接退出`, clickable breadcrumb path) & inline folder creation */}
        {(effectiveFolderId || creatingFolder) && (
          <div
            data-mobile-folder-bar
            style={{
              padding: "2px 16px 10px",
              display: "flex",
              flexDirection: "column",
              gap: 8,
            }}
          >
            {effectiveFolderId ? (
              <>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <div style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                    <button
                      type="button"
                      data-folder-action="up"
                      onClick={goParentFolder}
                      title="返回上一级文件夹"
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
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 4,
                        flexShrink: 0,
                      }}
                    >
                      <ArrowLeft size={13} strokeWidth={2.1} />
                      <span>上一级</span>
                    </button>
                    <button
                      type="button"
                      data-folder-action="exit"
                      onClick={exitToRoot}
                      title="直接退出到根目录"
                      className="tp-tap"
                      style={{
                        height: 30,
                        minHeight: 30,
                        padding: "0 9px",
                        borderRadius: 999,
                        border: "0.5px solid var(--m-border)",
                        background: "transparent",
                        color: "var(--m-ink-2)",
                        fontSize: 12,
                        fontWeight: 500,
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 3,
                        flexShrink: 0,
                      }}
                    >
                      <X size={12.5} strokeWidth={2} />
                      <span>直接退出</span>
                    </button>
                  </div>
                  <span
                    className="tp-tabular"
                    style={{ fontSize: 11.5, color: "var(--m-ink-3)", flexShrink: 0 }}
                  >
                    {visibleDocItemCount} 项
                  </span>
                </div>

                {/* Clickable multi-level breadcrumb path (`文件 › 父目录 › 子目录`) */}
                <nav
                  aria-label="文件夹路径"
                  data-folder-breadcrumbs
                  className="tp-hide-scrollbar"
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 4,
                    overflowX: "auto",
                    WebkitOverflowScrolling: "touch",
                    fontSize: 12.5,
                    whiteSpace: "nowrap",
                  }}
                >
                  <button
                    type="button"
                    onClick={exitToRoot}
                    style={{
                      border: "none",
                      background: "transparent",
                      padding: "2px 0",
                      color: "var(--m-ink-3)",
                      fontSize: 12.5,
                      fontWeight: 500,
                      cursor: "pointer",
                      flexShrink: 0,
                    }}
                  >
                    {t("nav.docs", "文件")}
                  </button>
                  {folderBreadcrumbs.map((crumb, idx) => {
                    const isLast = idx === folderBreadcrumbs.length - 1;
                    return (
                      <span
                        key={crumb.id}
                        style={{ display: "inline-flex", alignItems: "center", gap: 4, flexShrink: 0 }}
                      >
                        <ChevronRight size={12.5} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
                        <button
                          type="button"
                          onClick={() => setCurrentFolderId(crumb.id)}
                          style={{
                            border: "none",
                            background: "transparent",
                            padding: "2px 0",
                            maxWidth: 160,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                            color: isLast ? "var(--m-ink)" : "var(--m-ink-3)",
                            fontSize: 12.5,
                            fontWeight: isLast ? 650 : 500,
                            cursor: "pointer",
                          }}
                        >
                          {crumb.title}
                        </button>
                      </span>
                    );
                  })}
                </nav>
              </>
            ) : (
              <span style={{ fontSize: 12, color: "var(--m-ink-3)" }}>在根目录新建文件夹</span>
            )}

            {creatingFolder && (
              <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                <input
                  type="text"
                  autoFocus
                  value={newFolderTitle}
                  disabled={savingFolder}
                  placeholder="文件夹名称"
                  onChange={(e) => setNewFolderTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void handleCreateFolder();
                    } else if (e.key === "Escape") {
                      setCreatingFolder(false);
                      setNewFolderTitle("");
                    }
                  }}
                  style={{
                    width: 148,
                    height: 28,
                    padding: "0 10px",
                    borderRadius: 999,
                    border: "1px solid var(--m-border)",
                    background: "var(--m-surface)",
                    color: "var(--m-ink)",
                    fontSize: 12,
                    outline: "none",
                  }}
                />
                <button
                  type="button"
                  disabled={savingFolder || !newFolderTitle.trim()}
                  aria-label="确认新建文件夹"
                  onClick={() => void handleCreateFolder()}
                  className="tp-tap"
                  style={{
                    width: 28,
                    minWidth: 28,
                    height: 28,
                    minHeight: 28,
                    borderRadius: 999,
                    border: "none",
                    background: "var(--m-capsule-bg)",
                    color: "var(--m-capsule-ink)",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    opacity: savingFolder || !newFolderTitle.trim() ? 0.5 : 1,
                  }}
                >
                  {savingFolder ? <Loader2 size={11.5} className="animate-spin" /> : <Check size={12} />}
                </button>
                <button
                  type="button"
                  aria-label="取消新建文件夹"
                  onClick={() => {
                    setCreatingFolder(false);
                    setNewFolderTitle("");
                  }}
                  className="tp-tap"
                  style={{
                    width: 28,
                    minWidth: 28,
                    height: 28,
                    minHeight: 28,
                    borderRadius: 999,
                    border: "0.5px solid var(--m-border)",
                    background: "var(--m-surface)",
                    color: "var(--m-ink-3)",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <X size={12} />
                </button>
              </div>
            )}
          </div>
        )}

        <div className="tp-hairline-t">
          {visibleDocItemCount === 0 && (
            <div
              style={{
                padding: "40px 16px",
                textAlign: "center",
                fontSize: 13,
                color: "var(--m-ink-3)",
              }}
            >
              {trimmedQuery
                ? "没有匹配的文件或文件夹"
                : effectiveFolderId
                  ? "该文件夹暂无文档或文件"
                  : "当前分类暂无文档或代码文件"}
            </div>
          )}

          {/* Track 9: hosted folders as dense list rows (amber glyph, ≥52px touch target) */}
          {foldersList.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column" }}>
              {foldersList.map((folder) => {
                const childCount = childCountByFolderId.get(folder.id) ?? 0;
                const folderCategory = getDocCategory(folder);
                return (
                  <button
                    key={folder.id}
                    type="button"
                    data-mobile-folder-row={folder.id}
                    onClick={() => setCurrentFolderId(folder.id)}
                    className="tp-tap"
                    style={{
                      minHeight: 56,
                      padding: "0 16px",
                      display: "flex",
                      alignItems: "center",
                      gap: 12,
                      border: "none",
                      borderBottom: "0.5px solid var(--m-hairline)",
                      background: "transparent",
                      color: "var(--m-ink)",
                      textAlign: "left",
                      cursor: "pointer",
                    }}
                  >
                    <Folder size={20} strokeWidth={1.7} style={{ color: "#D97706", flexShrink: 0 }} />
                    <span style={{ flex: 1, minWidth: 0 }}>
                      <span style={{ display: "block", fontSize: 14, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {folder.title}
                      </span>
                      <span style={{ display: "block", fontSize: 11.5, color: "var(--m-ink-3)", marginTop: 2 }}>
                        {folderCategory ? `${folderCategory} · ` : ""}
                        {formatShortTime(folder.updatedAt)}
                      </span>
                    </span>
                    <span className="tp-tabular" style={{ fontSize: 12, color: "var(--m-ink-3)", flexShrink: 0 }}>
                      {childCount} 项
                    </span>
                    <ChevronRight size={15} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
                  </button>
                );
              })}
            </div>
          )}

          {/* Docs */}
          {showDocs && (
            <MobileVirtualRows
              count={docsList.length}
              rowHeight={MOBILE_DOC_ROW_H}
              renderRow={(index) => {
                const doc = docsList[index]!;
                const projName = doc.projectId ? projectMap.get(doc.projectId) : null;
                const docCategory = getDocCategory(doc);
                const isSelected = Boolean(selectedDocIds[doc.id]);
                const isCopied = copiedDocId === doc.id;
                return (
                  <button
                    data-mobile-doc-row={doc.id}
                    key={doc.id}
                    type="button"
                    onClick={() => {
                      if (docSelectMode) {
                        toggleSelectDocId(doc.id);
                      } else {
                        onOpenDoc(doc.id);
                      }
                    }}
                    className="tp-hairline-b"
                    style={{
                      width: "100%",
                      minHeight: 60,
                      padding: "11px 16px",
                      borderLeft: "none",
                      borderRight: "none",
                      borderTop: "none",
                      background: isSelected ? "var(--m-subtle)" : "var(--m-surface)",
                      color: "var(--m-ink)",
                      display: "flex",
                      alignItems: "center",
                      gap: 12,
                      textAlign: "left",
                      cursor: "pointer",
                      transition: "background 120ms ease",
                    }}
                  >
                    {docSelectMode && (
                      <span
                        aria-hidden="true"
                        style={{
                          width: 20,
                          height: 20,
                          borderRadius: 999,
                          border: isSelected ? "none" : "1.5px solid var(--m-border-strong, var(--m-border))",
                          background: isSelected ? "var(--m-capsule-bg)" : "transparent",
                          color: isSelected ? "var(--m-capsule-ink)" : "transparent",
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          flexShrink: 0,
                        }}
                      >
                        {isSelected ? <Check size={12} strokeWidth={2.6} /> : null}
                      </span>
                    )}
                    {(() => {
                      const imgDoc = isImageDoc(doc);
                      const thumbUrl = imgDoc && !failedThumbs[doc.id] ? getImageThumbUrl(doc) : null;
                      if (thumbUrl) {
                        return (
                          <img
                            src={thumbUrl}
                            alt={doc.title}
                            loading="lazy"
                            onError={() =>
                              setFailedThumbs((prev) => ({ ...prev, [doc.id]: true }))
                            }
                            style={{
                              width: 38,
                              height: 38,
                              borderRadius: 10,
                              objectFit: "cover",
                              border: "0.5px solid var(--m-border)",
                              background: "var(--m-subtle)",
                              flexShrink: 0,
                            }}
                          />
                        );
                      }
                      return (
                        <span
                          style={{
                            width: 38,
                            height: 38,
                            borderRadius: 11,
                            border: "0.5px solid var(--m-border)",
                            background: "var(--m-subtle)",
                            color: "var(--m-ink-2)",
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            flexShrink: 0,
                          }}
                        >
                          {imgDoc ? <ImageIcon size={17} strokeWidth={1.8} /> : renderDocIcon(doc)}
                        </span>
                      );
                    })()}
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <span
                          style={{
                            fontSize: 14.5,
                            fontWeight: 600,
                            letterSpacing: "-0.01em",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {doc.title}
                        </span>
                        {doc.kind === "pdf" && (
                          <span
                            style={{
                              fontSize: 10,
                              fontWeight: 700,
                              letterSpacing: "0.04em",
                              padding: "1px 6px",
                              borderRadius: 999,
                              background: "var(--m-subtle)",
                              color: "var(--m-ink-2)",
                              border: "0.5px solid var(--m-border)",
                              flexShrink: 0,
                            }}
                          >
                            PDF
                          </span>
                        )}
                        {docCategory && (
                          <span
                            style={{
                              fontSize: 10.5,
                              fontWeight: 500,
                              padding: "1px 6px",
                              borderRadius: 999,
                              background: "var(--m-subtle)",
                              color: "var(--m-ink-2)",
                              flexShrink: 0,
                            }}
                          >
                            {docCategory}
                          </span>
                        )}
                        {projName && (
                          <span
                            style={{
                              fontSize: 10.5,
                              padding: "1px 6px",
                              borderRadius: 999,
                              background: "var(--m-subtle)",
                              color: "var(--m-ink-3)",
                              flexShrink: 0,
                            }}
                          >
                            {projName}
                          </span>
                        )}
                      </div>
                      <div style={{ fontSize: 11.5, color: "var(--m-ink-3)", marginTop: 3 }}>
                        {[
                          doc.kind === "pdf" ? "PDF" : doc.kind.toUpperCase(),
                          doc.kind === "pdf" ? formatPdfSize(doc.pdfSizeBytes) : "",
                          doc.isRemoteShared
                            ? `来自 ${doc.sharedByName || doc.ownerName || "好友"}`
                            : doc.visibility === "shared"
                              ? `我的 · 已共享 ${doc.grants?.length ?? 0}`
                              : "我的",
                          formatShortTime(doc.updatedAt),
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </div>
                    </div>
                    {!docSelectMode && (
                      <span
                        role="button"
                        tabIndex={0}
                        aria-label={`复制 ${doc.title}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleQuickCopyDoc(doc);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            e.stopPropagation();
                            void handleQuickCopyDoc(doc);
                          }
                        }}
                        style={{
                          height: 26,
                          padding: "0 8px",
                          borderRadius: 999,
                          border: "0.5px solid var(--m-border)",
                          background: isCopied ? "rgba(16, 185, 129, 0.14)" : "var(--m-surface)",
                          color: isCopied ? "#059669" : "var(--m-ink-2)",
                          fontSize: 11,
                          fontWeight: 600,
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 3,
                          flexShrink: 0,
                          whiteSpace: "nowrap",
                        }}
                      >
                        {isCopied ? <Check size={11} strokeWidth={2.4} /> : <Copy size={11} />}
                        <span>{isCopied ? "已复制" : "复制"}</span>
                      </span>
                    )}
                    {!docSelectMode && !doc.isRemoteShared && (
                      <span
                        role="button"
                        tabIndex={0}
                        aria-label={`共享 ${doc.title}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setShareTarget({
                            id: doc.id,
                            title: doc.title,
                            visibility: doc.visibility,
                            grants: doc.grants ?? [],
                            ownerName: doc.ownerName || snapshot.me.name,
                            sharedByName: doc.sharedByName,
                            isOwner: !doc.isRemoteShared,
                          });
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            e.stopPropagation();
                            setShareTarget({
                              id: doc.id,
                              title: doc.title,
                              visibility: doc.visibility,
                              grants: doc.grants ?? [],
                              ownerName: doc.ownerName || snapshot.me.name,
                              sharedByName: doc.sharedByName,
                              isOwner: !doc.isRemoteShared,
                            });
                          }
                        }}
                        style={{
                          width: 28,
                          height: 28,
                          borderRadius: 999,
                          background: doc.visibility === "shared" ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                          color: doc.visibility === "shared" ? "var(--m-capsule-ink)" : "var(--m-ink-3)",
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          flexShrink: 0,
                        }}
                      >
                        <Share2 size={12.5} />
                      </span>
                    )}
                    {!docSelectMode && <ChevronRight size={15} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />}
                  </button>
                );
              }}
            />
          )}

          {/* Sheets */}
          {showSheets &&
            sheetsList.map((sheet) => {
              const projName = sheet.projectId ? projectMap.get(sheet.projectId) : null;
              const sheetCategory = getDocCategory(sheet);
              const isSelected = Boolean(selectedDocIds[sheet.id]);
              const isCopied = copiedDocId === sheet.id;
              return (
                <button
                  key={sheet.id}
                  type="button"
                  onClick={() => {
                    if (docSelectMode) {
                      toggleSelectDocId(sheet.id);
                    } else {
                      onOpenDoc(sheet.id);
                    }
                  }}
                  className="tp-hairline-b"
                  style={{
                    width: "100%",
                    minHeight: 60,
                    padding: "11px 16px",
                    borderLeft: "none",
                    borderRight: "none",
                    borderTop: "none",
                    background: isSelected ? "var(--m-subtle)" : "var(--m-surface)",
                    color: "var(--m-ink)",
                    display: "flex",
                    alignItems: "center",
                    gap: 12,
                    textAlign: "left",
                    cursor: "pointer",
                    transition: "background 120ms ease",
                  }}
                >
                  {docSelectMode && (
                    <span
                      aria-hidden="true"
                      style={{
                        width: 20,
                        height: 20,
                        borderRadius: 999,
                        border: isSelected ? "none" : "1.5px solid var(--m-border-strong, var(--m-border))",
                        background: isSelected ? "var(--m-capsule-bg)" : "transparent",
                        color: isSelected ? "var(--m-capsule-ink)" : "transparent",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        flexShrink: 0,
                      }}
                    >
                      {isSelected ? <Check size={12} strokeWidth={2.6} /> : null}
                    </span>
                  )}
                  <span
                    style={{
                      width: 38,
                      height: 38,
                      borderRadius: 11,
                      border: "0.5px solid var(--m-border)",
                      background: "var(--m-subtle)",
                      color: "var(--m-ink-2)",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      flexShrink: 0,
                    }}
                  >
                    <FileSpreadsheet size={17} strokeWidth={1.8} />
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <span
                        style={{
                          fontSize: 14.5,
                          fontWeight: 600,
                          letterSpacing: "-0.01em",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {sheet.title}
                      </span>
                      <span
                        style={{
                          fontSize: 10.5,
                          padding: "1px 6px",
                          borderRadius: 999,
                          background: "var(--m-subtle)",
                          color: "var(--m-ink-3)",
                          flexShrink: 0,
                        }}
                      >
                        表格
                      </span>
                      {sheetCategory && (
                        <span
                          style={{
                            fontSize: 10.5,
                            fontWeight: 500,
                            padding: "1px 6px",
                            borderRadius: 999,
                            background: "var(--m-subtle)",
                            color: "var(--m-ink-2)",
                            flexShrink: 0,
                          }}
                        >
                          {sheetCategory}
                        </span>
                      )}
                      {projName && (
                        <span
                          style={{
                            fontSize: 10.5,
                            padding: "1px 6px",
                            borderRadius: 999,
                            background: "var(--m-subtle)",
                            color: "var(--m-ink-3)",
                            flexShrink: 0,
                          }}
                        >
                          {projName}
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: 11.5, color: "var(--m-ink-3)", marginTop: 3 }}>
                      表格 ·{" "}
                      {sheet.isRemoteShared
                        ? `来自 ${sheet.sharedByName || sheet.ownerName || "好友"}`
                        : sheet.visibility === "shared"
                          ? `我的 · 已共享 ${sheet.grants?.length ?? 0}`
                          : "我的"}{" "}
                      · {formatShortTime(sheet.updatedAt)}
                    </div>
                  </div>
                  {!docSelectMode && (
                    <span
                      role="button"
                      tabIndex={0}
                      aria-label={`复制 ${sheet.title}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleQuickCopyDoc(sheet);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          e.stopPropagation();
                          void handleQuickCopyDoc(sheet);
                        }
                      }}
                      style={{
                        height: 26,
                        padding: "0 8px",
                        borderRadius: 999,
                        border: "0.5px solid var(--m-border)",
                        background: isCopied ? "rgba(16, 185, 129, 0.14)" : "var(--m-surface)",
                        color: isCopied ? "#059669" : "var(--m-ink-2)",
                        fontSize: 11,
                        fontWeight: 600,
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 3,
                        flexShrink: 0,
                        whiteSpace: "nowrap",
                      }}
                    >
                      {isCopied ? <Check size={11} strokeWidth={2.4} /> : <Copy size={11} />}
                      <span>{isCopied ? "已复制" : "复制"}</span>
                    </span>
                  )}
                  {!docSelectMode && !sheet.isRemoteShared && (
                    <span
                      role="button"
                      tabIndex={0}
                      aria-label={`共享 ${sheet.title}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setShareTarget({
                          id: sheet.id,
                          title: sheet.title,
                          visibility: sheet.visibility,
                          grants: sheet.grants ?? [],
                          ownerName: sheet.ownerName || snapshot.me.name,
                          sharedByName: sheet.sharedByName,
                          isOwner: !sheet.isRemoteShared,
                        });
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          e.stopPropagation();
                          setShareTarget({
                            id: sheet.id,
                            title: sheet.title,
                            visibility: sheet.visibility,
                            grants: sheet.grants ?? [],
                            ownerName: sheet.ownerName || snapshot.me.name,
                            sharedByName: sheet.sharedByName,
                            isOwner: !sheet.isRemoteShared,
                          });
                        }
                      }}
                      style={{
                        width: 28,
                        height: 28,
                        borderRadius: 999,
                        background: sheet.visibility === "shared" ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                        color: sheet.visibility === "shared" ? "var(--m-capsule-ink)" : "var(--m-ink-3)",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        flexShrink: 0,
                      }}
                    >
                      <Share2 size={12.5} />
                    </span>
                  )}
                  {!docSelectMode && <ChevronRight size={15} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />}
                </button>
              );
            })}

          {/* Code Docs, Mounted Local Folders & Repo Quick Files */}
          {showCode && (
            <>
              {codeDocsList.map((cd) => {
                const cdCategory = getDocCategory(cd);
                return (
                  <button
                    key={cd.id}
                    type="button"
                    onClick={() => onOpenDoc(cd.id)}
                    className="tp-hairline-b"
                    style={{
                      width: "100%",
                      minHeight: 54,
                      padding: "9px 16px",
                      borderLeft: "none",
                      borderRight: "none",
                      borderTop: "none",
                      background: "var(--m-canvas)",
                      color: "var(--m-ink)",
                      display: "flex",
                      alignItems: "center",
                      gap: 11,
                      textAlign: "left",
                      cursor: "pointer",
                    }}
                  >
                    <span
                      style={{
                        width: 34,
                        height: 34,
                        borderRadius: 10,
                        background: "var(--m-subtle)",
                        color: "var(--m-ink)",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        flexShrink: 0,
                      }}
                    >
                      <FileCode2 size={16} strokeWidth={1.75} />
                    </span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <span
                          style={{
                            fontSize: 14,
                            fontWeight: 600,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {cd.title}
                        </span>
                        {cdCategory && (
                          <span
                            style={{
                              fontSize: 10.5,
                              fontWeight: 500,
                              padding: "1px 6px",
                              borderRadius: 999,
                              background: "var(--m-subtle)",
                              color: "var(--m-ink-2)",
                              flexShrink: 0,
                            }}
                          >
                            {cdCategory}
                          </span>
                        )}
                      </div>
                      <div style={{ fontSize: 11.5, color: "var(--m-ink-3)", marginTop: 2 }}>
                        代码片段 · {formatShortTime(cd.updatedAt)}
                      </div>
                    </div>
                    <ChevronRight size={15} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
                  </button>
                );
              })}

              {showRepoFiles &&
                scopedFolders.map((folder) => {
                  const expanded = expandedFolderId === folder.id;
                  const flatNodes = flattenLocalTree(treesByFolder[folder.id] ?? []).slice(0, 28);
                  const fileNodes = flatNodes.filter((item) => item.node.kind === "file");
                  return (
                    <div key={folder.id} className="tp-hairline-b">
                      <button
                        type="button"
                        onClick={() => void toggleFolder(folder.id)}
                        style={{
                          width: "100%",
                          minHeight: 54,
                          padding: "9px 16px",
                          border: "none",
                          background: "var(--m-canvas)",
                          color: "var(--m-ink)",
                          display: "flex",
                          alignItems: "center",
                          gap: 11,
                          textAlign: "left",
                          cursor: "pointer",
                        }}
                      >
                        <span
                          style={{
                            width: 34,
                            height: 34,
                            borderRadius: 10,
                            background: "var(--m-subtle)",
                            color: "var(--m-ink)",
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            flexShrink: 0,
                          }}
                        >
                          <FolderGit2 size={16} strokeWidth={1.75} />
                        </span>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div
                            style={{
                              fontSize: 14,
                              fontWeight: 600,
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {folder.name}
                          </div>
                          <div
                            style={{
                              fontSize: 11.5,
                              fontFamily: "var(--font-mono)",
                              color: "var(--m-ink-3)",
                              marginTop: 2,
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {folder.rootPath}
                          </div>
                        </div>
                        <span
                          style={{
                            fontSize: 11.5,
                            fontWeight: 550,
                            padding: "2px 8px",
                            borderRadius: 999,
                            background: "var(--m-subtle)",
                            color: "var(--m-ink-2)",
                            flexShrink: 0,
                          }}
                        >
                          {expanded ? "收起" : "展开"}
                        </span>
                      </button>

                      {expanded && (
                        <div
                          className="tp-hairline-t"
                          style={{ background: "var(--m-canvas)", padding: "4px 12px 8px" }}
                        >
                          {fileNodes.length > 0 ? (
                            fileNodes.map(({ node, depth }) => (
                              <button
                                key={node.absolutePath}
                                type="button"
                                onClick={() => onOpenLocalFile(node.absolutePath, node.name, folder.id)}
                                style={{
                                  width: "100%",
                                  padding: `7px 8px 7px ${10 + depth * 12}px`,
                                  border: "none",
                                  background: "transparent",
                                  color: "var(--m-ink)",
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  gap: 8,
                                  fontSize: 12.5,
                                  fontFamily: "var(--font-mono)",
                                  cursor: "pointer",
                                }}
                              >
                                <span
                                  style={{
                                    overflow: "hidden",
                                    textOverflow: "ellipsis",
                                    whiteSpace: "nowrap",
                                  }}
                                >
                                  {node.relativePath}
                                </span>
                                {node.gitStatus && (
                                  <span style={{ fontSize: 10.5, color: "var(--m-ink-3)" }}>
                                    {node.gitStatus}
                                  </span>
                                )}
                              </button>
                            ))
                          ) : (
                            <div style={{ padding: "6px 8px", fontSize: 12, color: "var(--m-ink-3)" }}>
                              目录已挂载，暂无可展开文件。
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}

              {showRepoFiles &&
                repoQuickFiles.map((rf, idx) => (
                  <button
                    key={`${rf.path}-${idx}`}
                    type="button"
                    onClick={() => onOpenLocalFile(rf.path, rf.title)}
                    className="tp-hairline-b"
                    style={{
                      width: "100%",
                      minHeight: 54,
                      padding: "9px 16px",
                      borderLeft: "none",
                      borderRight: "none",
                      borderTop: "none",
                      background: "var(--m-canvas)",
                      color: "var(--m-ink)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 11,
                      textAlign: "left",
                      cursor: "pointer",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 11, minWidth: 0 }}>
                      <span
                        style={{
                          width: 34,
                          height: 34,
                          borderRadius: 10,
                          background: "var(--m-subtle)",
                          color: "var(--m-ink)",
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          flexShrink: 0,
                        }}
                      >
                        <FileCode2 size={16} strokeWidth={1.75} />
                      </span>
                      <div style={{ minWidth: 0 }}>
                        <div
                          style={{
                            fontSize: 14,
                            fontWeight: 600,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {rf.title}
                        </div>
                        <div
                          style={{
                            fontSize: 11.5,
                            fontFamily: "var(--font-mono)",
                            color: "var(--m-ink-3)",
                            marginTop: 2,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {rf.path}
                        </div>
                      </div>
                    </div>
                    <span
                      className="tp-tabular"
                      style={{
                        fontSize: 11,
                        fontFamily: "var(--font-mono)",
                        fontWeight: 600,
                        padding: "2px 7px",
                        borderRadius: 999,
                        background: "var(--m-subtle)",
                        color: "var(--m-ink-2)",
                        flexShrink: 0,
                      }}
                    >
                      {rf.badge}
                    </span>
                  </button>
                ))}
            </>
          )}
        </div>
        </>
        )}
      </div>

      {/* Floating Batch Copy Bar */}
      {docSelectMode && (() => {
        const selectableDocs = [
          ...(showDocs ? docsList : []),
          ...(showSheets ? sheetsList : []),
        ];
        const selectedCount = Object.keys(selectedDocIds).filter((id) => selectedDocIds[id]).length;
        const allSelected = selectableDocs.length > 0 && selectableDocs.every((d) => selectedDocIds[d.id]);
        return (
          <div
            style={{
              position: "fixed",
              left: 14,
              right: 14,
              bottom: "calc(var(--m-tabbar-h, 88px) + max(var(--tp-safe-bottom, 0px), env(safe-area-inset-bottom, 0px)) + 8px)",
              zIndex: 85,
              padding: "10px 12px",
              borderRadius: 16,
              border: "0.5px solid var(--m-border)",
              background: "var(--m-surface)",
              boxShadow: "0 10px 28px rgba(0,0,0,0.14)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
              <button
                type="button"
                onClick={() => {
                  if (allSelected) {
                    setSelectedDocIds({});
                  } else {
                    const next: Record<string, boolean> = {};
                    selectableDocs.forEach((d) => {
                      next[d.id] = true;
                    });
                    setSelectedDocIds(next);
                  }
                }}
                className="tp-tap"
                style={{
                  height: 30,
                  minHeight: 30,
                  padding: "0 10px",
                  borderRadius: 999,
                  border: "0.5px solid var(--m-border)",
                  background: "var(--m-canvas)",
                  color: "var(--m-ink)",
                  fontSize: 12,
                  fontWeight: 550,
                }}
              >
                {allSelected ? "取消全选" : "全选"}
              </button>
              <span className="tp-tabular" style={{ fontSize: 12.5, fontWeight: 550, color: "var(--m-ink-2)" }}>
                已选 {selectedCount} 项
              </span>
            </div>
            <button
              type="button"
              disabled={selectedCount === 0 || batchCopyingDocs}
              onClick={() => void handleBatchCopySelectedDocs()}
              className="tp-tap"
              style={{
                height: 34,
                minHeight: 34,
                padding: "0 14px",
                borderRadius: 999,
                border: "none",
                background: "var(--m-capsule-bg)",
                color: "var(--m-capsule-ink)",
                fontSize: 12.5,
                fontWeight: 600,
                gap: 5,
                opacity: selectedCount === 0 || batchCopyingDocs ? 0.5 : 1,
              }}
            >
              {batchCopyingDocs ? <Loader2 size={13} className="animate-spin" /> : <Copy size={13} />}
              <span>{batchCopyingDocs ? "复制中…" : `批量复制 (${selectedCount})`}</span>
            </button>
          </div>
        );
      })()}

      {docCopyToast && (
        <div
          role="status"
          style={{
            position: "fixed",
            left: "50%",
            bottom: "calc(var(--m-tabbar-h, 88px) + max(var(--tp-safe-bottom, 0px), env(safe-area-inset-bottom, 0px)) + 64px)",
            transform: "translateX(-50%)",
            zIndex: 95,
            padding: "8px 14px",
            borderRadius: 999,
            background: "var(--m-capsule-bg, #111315)",
            color: "var(--m-capsule-ink, #FFFFFF)",
            fontSize: 12.5,
            fontWeight: 550,
            boxShadow: "0 8px 22px rgba(0,0,0,0.18)",
            whiteSpace: "nowrap",
            pointerEvents: "none",
          }}
        >
          {docCopyToast}
        </div>
      )}

      {shareTarget && (
        <MobileShareSheet
          open={Boolean(shareTarget)}
          resourceKind="doc"
          resourceId={shareTarget.id}
          resourceTitle={shareTarget.title}
          initialVisibility={shareTarget.visibility}
          initialGrants={shareTarget.grants}
          ownerName={shareTarget.ownerName}
          sharedByName={shareTarget.sharedByName}
          isOwner={shareTarget.isOwner}
          friends={snapshot.friends}
          projects={snapshot.projects}
          api={api}
          onClose={() => setShareTarget(null)}
        />
      )}
    </div>
  );
}
