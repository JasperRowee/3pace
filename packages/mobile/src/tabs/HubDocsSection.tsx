import React, { useMemo, useState } from "react";
import {
  normalizeFileAccessLevel,
  type AppBootstrapSnapshot,
  type DocItem,
  type DocKind,
  type LocalFileNode,
} from "@3pace/shared";
import { Badge, SegmentedControl } from "@3pace/ui";
import {
  Check,
  ChevronRight,
  Clapperboard,
  Copy,
  FileCheck2,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Folder,
  FolderGit2,
  FolderPlus,
  Layers,
  ListChecks,
  Loader2,
  PenTool,
  Share2,
  X,
} from "lucide-react";
import type { MobileApiClient } from "../api.ts";
import { flattenLocalTree, formatShortTime } from "../format.ts";
import { buildDocClipboardItem, copyMobileFilesToClipboard } from "../lib/mobileClipboard.ts";
import { MobileShareSheet } from "../screens/MobileShareSheet.tsx";

const MOBILE_DOC_KIND_LABEL: Record<DocKind, string> = {
  doc: "文档",
  sheet: "表格 Sheet",
  pdf: "PDF",
  pdf_template: "PDF 模板",
  board: "UI 画布",
  slide: "幻灯片",
  design: "UI 画布",
  code: "代码",
  media: "媒体导演",
  file: "文件",
  folder: "文件夹",
};

function getDocPreviewSummary(doc: DocItem): string | null {
  if (doc.kind === "pdf") {
    const bytes = doc.pdfSizeBytes ?? 0;
    const sizeLabel =
      bytes >= 1024 * 1024
        ? `${(bytes / (1024 * 1024)).toFixed(2)} MB`
        : bytes >= 1024
          ? `${(bytes / 1024).toFixed(1)} KB`
          : bytes > 0
            ? `${bytes} B`
            : "";
    return [doc.pdfFileName, sizeLabel].filter(Boolean).join(" · ") || "PDF 文件";
  }
  if (!doc.content) return null;
  if (doc.kind === "pdf_template") {
    try {
      const parsed = JSON.parse(doc.content) as {
        docNo?: string;
        recipientName?: string;
        items?: Array<{ qty?: number; unitPrice?: number }>;
      };
      const parts: string[] = [];
      if (parsed.docNo) parts.push(parsed.docNo);
      if (parsed.recipientName) parts.push(parsed.recipientName);
      if (Array.isArray(parsed.items)) parts.push(`${parsed.items.length} 项明细`);
      return parts.length > 0 ? parts.join(" · ") : "A4 矢量模板";
    } catch {
      return "A4 矢量模板";
    }
  }
  if (doc.kind === "media") {
    try {
      const parsed = JSON.parse(doc.content) as {
        aspectRatio?: string;
        scenes?: Array<{ durationSec?: number }>;
      };
      const count = Array.isArray(parsed.scenes) ? parsed.scenes.length : 0;
      const totalSec = Array.isArray(parsed.scenes)
        ? parsed.scenes.reduce((s, sc) => s + (Number(sc?.durationSec) || 0), 0)
        : 0;
      const ratio = parsed.aspectRatio || "16:9";
      return count > 0 ? `${ratio} · ${count} 个分镜 · ${totalSec}s` : `${ratio} 分镜脚本`;
    } catch {
      return "分镜脚本";
    }
  }
  return null;
}

export interface HubDocsSectionProps {
  snapshot: AppBootstrapSnapshot;
  api: MobileApiClient;
  onOpenDoc: (docId: string) => void;
  onOpenLocalFile: (filePath: string, title: string, folderId?: string) => void;
}

export function HubDocsSection({
  snapshot,
  api,
  onOpenDoc,
  onOpenLocalFile,
}: HubDocsSectionProps) {
  const [scope, setScope] = useState<"all" | "private" | "shared" | "project" | "repo">("all");
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(null);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderTitle, setNewFolderTitle] = useState("");
  const [savingFolder, setSavingFolder] = useState(false);
  const [expandedFolderId, setExpandedFolderId] = useState<string | null>(null);
  const [treesByFolder, setTreesByFolder] = useState<Record<string, LocalFileNode[]>>({});
  const [shareDocTarget, setShareDocTarget] = useState<DocItem | null>(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});
  const [copiedDocId, setCopiedDocId] = useState<string | null>(null);
  const [batchCopying, setBatchCopying] = useState(false);
  const [copyToast, setCopyToast] = useState<string | null>(null);

  const projectMap = new Map(snapshot.projects.map((p) => [p.id, p.name]));
  const docById = useMemo(() => new Map(snapshot.docs.map((d) => [d.id, d])), [snapshot.docs]);

  const effectiveFolderId = currentFolderId && docById.has(currentFolderId) ? currentFolderId : null;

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

  const scopeMatchedDocs = useMemo(
    () =>
      snapshot.docs.filter((doc) => {
        if (scope === "repo") return false;
        if (scope === "private") return doc.visibility === "private" && !doc.projectId;
        if (scope === "shared") return doc.visibility === "shared";
        if (scope === "project") return Boolean(doc.projectId);
        return true;
      }),
    [snapshot.docs, scope],
  );

  const childCountByFolderId = useMemo(() => {
    const counts = new Map<string, number>();
    for (const doc of scopeMatchedDocs) {
      if (doc.parentId) {
        counts.set(doc.parentId, (counts.get(doc.parentId) ?? 0) + 1);
      }
    }
    return counts;
  }, [scopeMatchedDocs]);

  const filteredDocs = useMemo(() => {
    const inDir = scopeMatchedDocs.filter((doc) => (doc.parentId ?? null) === effectiveFolderId);
    return [...inDir].sort((a, b) => {
      const aIsFolder = a.kind === "folder" ? 0 : 1;
      const bIsFolder = b.kind === "folder" ? 0 : 1;
      if (aIsFolder !== bIsFolder) return aIsFolder - bIsFolder;
      return b.updatedAt - a.updatedAt;
    });
  }, [scopeMatchedDocs, effectiveFolderId]);

  const showCopyToast = (msg: string) => {
    setCopyToast(msg);
    window.setTimeout(() => setCopyToast((cur) => (cur === msg ? null : cur)), 2000);
  };

  const resolveItemForDoc = async (doc: DocItem) => {
    let targetDoc = doc;
    if (
      doc.kind !== "pdf" &&
      doc.kind !== "file" &&
      doc.kind !== "folder" &&
      !(doc.content && doc.content.trim()) &&
      !(doc.sheets && doc.sheets.length > 0)
    ) {
      try {
        const full = await api.fetchDoc(doc.id);
        if (full) targetDoc = full;
      } catch {
        // Use summary doc
      }
    }
    return buildDocClipboardItem(targetDoc, api.baseUrl);
  };

  const handleQuickCopyDoc = async (doc: DocItem) => {
    const item = await resolveItemForDoc(doc);
    const res = await copyMobileFilesToClipboard([item], { apiBase: api.baseUrl });
    if (res.ok) {
      setCopiedDocId(doc.id);
      showCopyToast(`已复制「${doc.title}」`);
      window.setTimeout(() => setCopiedDocId((cur) => (cur === doc.id ? null : cur)), 2000);
    } else if (res.error) {
      showCopyToast(res.error);
    }
  };

  const toggleSelectDoc = (docId: string) => {
    setSelectedIds((prev) => {
      const next = { ...prev };
      if (next[docId]) delete next[docId];
      else next[docId] = true;
      return next;
    });
  };

  const handleBatchCopy = async () => {
    const ids = Object.keys(selectedIds).filter((id) => selectedIds[id]);
    if (ids.length === 0 || batchCopying) return;
    setBatchCopying(true);
    try {
      const targets = ids.map((id) => docById.get(id)).filter((d): d is DocItem => Boolean(d && d.kind !== "folder"));
      if (targets.length === 0) return;
      const items = await Promise.all(targets.map((d) => resolveItemForDoc(d)));
      const res = await copyMobileFilesToClipboard(items, { apiBase: api.baseUrl });
      if (res.ok) {
        showCopyToast(`已复制 ${res.count || items.length} 项文件`);
        setSelectMode(false);
        setSelectedIds({});
      } else {
        showCopyToast(res.error || "批量复制失败");
      }
    } finally {
      setBatchCopying(false);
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
      });
      if (res.ok) {
        setNewFolderTitle("");
        setCreatingFolder(false);
      }
    } finally {
      setSavingFolder(false);
    }
  };

  const repoQuickFiles = [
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

  const renderDocIcon = (doc: DocItem) => {
    if (doc.kind === "folder") return <Folder size={18} strokeWidth={1.85} style={{ color: "#D97706" }} />;
    if (doc.kind === "sheet") return <FileSpreadsheet size={18} strokeWidth={1.75} />;
    if (doc.kind === "pdf") return <FileText size={18} strokeWidth={1.9} style={{ color: "#DC2626" }} />;
    if (doc.kind === "pdf_template") return <FileCheck2 size={18} strokeWidth={1.75} />;
    if (doc.kind === "media") return <Clapperboard size={18} strokeWidth={1.75} />;
    if (doc.kind === "design" || doc.kind === "board") return <PenTool size={18} strokeWidth={1.75} />;
    if (doc.kind === "code") return <FileCode2 size={18} strokeWidth={1.75} />;
    if (doc.kind === "slide") return <Layers size={18} strokeWidth={1.75} />;
    return <FileText size={18} strokeWidth={1.75} />;
  };

  const renderDocOwnerMeta = (doc: DocItem): { text: string; roleLabel?: string } => {
    if (!doc.isRemoteShared) {
      const grantCount = doc.visibility === "shared" ? (doc.grants?.length ?? 0) : 0;
      return {
        text: grantCount > 0 ? `我的 · 已共享 ${grantCount}` : "我的",
      };
    }
    const sharer = doc.sharedByName || doc.ownerName || "好友";
    const myKeys = new Set(
      [snapshot.me.id, snapshot.me.irohNodeId, snapshot.me.name]
        .filter((v): v is string => Boolean(v && v.trim()))
        .map((v) => v.trim().toLowerCase()),
    );
    const matched = (doc.grants ?? []).find((g) => {
      if (g.targetKind === "project" && doc.projectId && g.targetId === doc.projectId) return true;
      const tid = (g.targetId ?? "").trim().toLowerCase();
      const tname = (g.targetName ?? "").trim().toLowerCase();
      return tid === "me" || myKeys.has(tid) || myKeys.has(tname);
    });
    const norm = normalizeFileAccessLevel(matched?.access);
    const roleLabel = norm === "admin" ? "管理员" : norm === "maintainer" ? "维护者" : "仅查看";
    return { text: `来自 ${sharer}`, roleLabel };
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ overflowX: "auto" }}>
        <SegmentedControl
          value={scope}
          onChange={(v) => setScope(v)}
          options={[
            { value: "all", label: "全部" },
            { value: "private", label: "私密" },
            { value: "shared", label: "共享" },
            { value: "project", label: "项目" },
            { value: "repo", label: "代码库" },
          ]}
        />
      </div>

      {scope !== "repo" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              flexWrap: "wrap",
            }}
          >
            {effectiveFolderId ? (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 4,
                  flexWrap: "wrap",
                  fontSize: 12,
                  color: "var(--ink-secondary)",
                  minWidth: 0,
                }}
              >
                <button
                  type="button"
                  onClick={() => setCurrentFolderId(null)}
                  style={{
                    border: "none",
                    background: "transparent",
                    padding: "2px 4px",
                    color: "var(--ink-secondary)",
                    fontSize: 12,
                    fontWeight: 550,
                    cursor: "pointer",
                  }}
                >
                  全部文件
                </button>
                {folderBreadcrumbs.map((crumb, idx) => {
                  const isLast = idx === folderBreadcrumbs.length - 1;
                  return (
                    <React.Fragment key={crumb.id}>
                      <span style={{ color: "var(--ink-tertiary)" }}>/</span>
                      <button
                        type="button"
                        disabled={isLast}
                        onClick={() => setCurrentFolderId(crumb.id)}
                        style={{
                          border: "none",
                          background: "transparent",
                          padding: "2px 4px",
                          color: isLast ? "var(--ink-primary)" : "var(--ink-secondary)",
                          fontSize: 12,
                          fontWeight: isLast ? 650 : 550,
                          cursor: isLast ? "default" : "pointer",
                          maxWidth: 160,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {crumb.title}
                      </button>
                    </React.Fragment>
                  );
                })}
              </div>
            ) : (
              <span style={{ fontSize: 12, fontWeight: 600, color: "var(--ink-tertiary)" }}>
                全部文件
              </span>
            )}

            {creatingFolder ? (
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
                    width: 112,
                    height: 26,
                    padding: "0 8px",
                    borderRadius: 999,
                    border: "1px solid var(--m-border, var(--border-subtle))",
                    background: "var(--m-surface, var(--bg-panel))",
                    color: "var(--ink-primary)",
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
                    width: 26,
                    minWidth: 26,
                    height: 26,
                    minHeight: 26,
                    borderRadius: 999,
                    border: "none",
                    background: "var(--m-capsule-bg, var(--ink-primary))",
                    color: "var(--m-capsule-ink, var(--bg-canvas))",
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
                    width: 26,
                    minWidth: 26,
                    height: 26,
                    minHeight: 26,
                    borderRadius: 999,
                    border: "0.5px solid var(--m-border, var(--border-subtle))",
                    background: "transparent",
                    color: "var(--ink-tertiary)",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <X size={12} />
                </button>
              </div>
            ) : (
              <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <button
                  type="button"
                  onClick={() => {
                    setSelectMode((v) => {
                      if (v) setSelectedIds({});
                      return !v;
                    });
                  }}
                  className="tp-tap"
                  style={{
                    height: 26,
                    minHeight: 26,
                    padding: "0 9px",
                    borderRadius: 999,
                    border: "0.5px solid var(--m-border, var(--border-subtle))",
                    background: selectMode ? "var(--m-capsule-bg, var(--ink-primary))" : "var(--m-surface, var(--bg-panel))",
                    color: selectMode ? "var(--m-capsule-ink, var(--bg-canvas))" : "var(--ink-secondary)",
                    fontSize: 11.5,
                    fontWeight: 600,
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    cursor: "pointer",
                  }}
                >
                  <ListChecks size={12} />
                  <span>{selectMode ? "取消" : "批量复制"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setCreatingFolder(true)}
                  className="tp-tap"
                  style={{
                    height: 26,
                    minHeight: 26,
                    padding: "0 9px",
                    borderRadius: 999,
                    border: "0.5px solid var(--m-border, var(--border-subtle))",
                    background: "var(--m-surface, var(--bg-panel))",
                    color: "var(--ink-secondary)",
                    fontSize: 11.5,
                    fontWeight: 600,
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    cursor: "pointer",
                  }}
                >
                  <FolderPlus size={12} />
                  <span>+ 文件夹</span>
                </button>
              </div>
            )}
          </div>

          <div style={{ display: "flex", flexDirection: "column" }}>
            {filteredDocs.length === 0 && (
              <div style={{ padding: "24px 8px", textAlign: "center", fontSize: 12.5, color: "var(--ink-tertiary)" }}>
                {effectiveFolderId ? "该文件夹暂无文件" : "暂无文件"}
              </div>
            )}
            {filteredDocs.map((doc, idx) => {
              const isFolder = doc.kind === "folder";
              const childCount = isFolder ? (childCountByFolderId.get(doc.id) ?? 0) : 0;
              const projName = doc.projectId ? projectMap.get(doc.projectId) : null;
              const ownerMeta = renderDocOwnerMeta(doc);
              const isSelected = Boolean(selectedIds[doc.id]);
              const isCopied = copiedDocId === doc.id;
              return (
                <button
                  key={doc.id}
                  type="button"
                  onClick={() => {
                    if (isFolder) {
                      setCurrentFolderId(doc.id);
                    } else if (selectMode) {
                      toggleSelectDoc(doc.id);
                    } else {
                      onOpenDoc(doc.id);
                    }
                  }}
                  className={idx > 0 ? "tp-hairline-t" : undefined}
                  style={{
                    width: "100%",
                    border: "none",
                    padding: "12px 4px",
                    borderRadius: isSelected ? 10 : 0,
                    background: isSelected ? "var(--bg-subtle)" : "transparent",
                    color: "var(--ink-primary)",
                    display: "flex",
                    alignItems: "center",
                    gap: 11,
                    textAlign: "left",
                    cursor: "pointer",
                  }}
                >
                  {selectMode && !isFolder && (
                    <span
                      aria-hidden="true"
                      style={{
                        width: 20,
                        height: 20,
                        borderRadius: 999,
                        border: isSelected ? "none" : "1.5px solid var(--m-border, var(--border-subtle))",
                        background: isSelected ? "var(--m-capsule-bg, var(--ink-primary))" : "transparent",
                        color: isSelected ? "var(--m-capsule-ink, var(--bg-canvas))" : "transparent",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        flexShrink: 0,
                      }}
                    >
                      {isSelected ? <Check size={12} strokeWidth={2.6} /> : null}
                    </span>
                  )}
                  <div
                    style={{
                      width: 36,
                      height: 36,
                      borderRadius: 11,
                      border: "0.5px solid var(--m-border, var(--border-subtle))",
                      background: isFolder ? "rgba(217, 119, 6, 0.12)" : "var(--m-surface, var(--bg-subtle))",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      flexShrink: 0,
                      color: isFolder ? "#D97706" : "var(--ink-secondary)",
                    }}
                  >
                    {renderDocIcon(doc)}
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      <span style={{ fontSize: 14.5, fontWeight: 600, letterSpacing: "-0.01em", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {doc.title}
                      </span>
                      <Badge>
                        {isFolder ? `${childCount} 项` : (MOBILE_DOC_KIND_LABEL[doc.kind] ?? doc.kind.toUpperCase())}
                      </Badge>
                      {projName && <Badge>{projName}</Badge>}
                    </div>
                    {!isFolder && (() => {
                      const summary = getDocPreviewSummary(doc);
                      return summary ? (
                        <div style={{ fontSize: 11.5, color: "var(--ink-secondary)", marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {summary}
                        </div>
                      ) : null;
                    })()}
                    <div style={{ fontSize: 11.5, color: "var(--ink-tertiary)", marginTop: 3, display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
                      <span>{ownerMeta.text}</span>
                      {ownerMeta.roleLabel && (
                        <span
                          style={{
                            fontSize: 10,
                            fontWeight: 550,
                            padding: "1px 6px",
                            borderRadius: 999,
                            background: "var(--bg-subtle)",
                            color: "var(--ink-secondary)",
                          }}
                        >
                          {ownerMeta.roleLabel}
                        </span>
                      )}
                      <span>·</span>
                      <span>{formatShortTime(doc.updatedAt)}</span>
                    </div>
                  </div>
                  {!selectMode && !isFolder && (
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
                        border: "0.5px solid var(--m-border, var(--border-subtle))",
                        background: isCopied ? "rgba(16, 185, 129, 0.14)" : "var(--m-surface, var(--bg-panel))",
                        color: isCopied ? "#059669" : "var(--ink-secondary)",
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
                  {!selectMode && !doc.isRemoteShared && !isFolder && (
                    <span
                      role="button"
                      tabIndex={0}
                      aria-label={`共享 ${doc.title}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setShareDocTarget(doc);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          e.stopPropagation();
                          setShareDocTarget(doc);
                        }
                      }}
                      style={{
                        width: 28,
                        height: 28,
                        borderRadius: 999,
                        background: doc.visibility === "shared" ? "var(--m-capsule-bg)" : "var(--bg-subtle)",
                        color: doc.visibility === "shared" ? "var(--m-capsule-ink)" : "var(--ink-tertiary)",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        flexShrink: 0,
                      }}
                    >
                      <Share2 size={13} />
                    </span>
                  )}
                  {!selectMode && <ChevronRight size={15} color="var(--ink-tertiary)" />}
                </button>
              );
            })}
          </div>
          {selectMode && (() => {
            const selectable = filteredDocs.filter((d) => d.kind !== "folder");
            const selectedCount = Object.keys(selectedIds).filter((id) => selectedIds[id]).length;
            const allSelected = selectable.length > 0 && selectable.every((d) => selectedIds[d.id]);
            return (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  padding: "10px 12px",
                  borderRadius: 12,
                  border: "0.5px solid var(--m-border, var(--border-subtle))",
                  background: "var(--m-surface, var(--bg-panel))",
                }}
              >
                <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  <button
                    type="button"
                    onClick={() => {
                      if (allSelected) {
                        setSelectedIds({});
                      } else {
                        const next: Record<string, boolean> = {};
                        selectable.forEach((d) => {
                          next[d.id] = true;
                        });
                        setSelectedIds(next);
                      }
                    }}
                    className="tp-tap"
                    style={{
                      height: 28,
                      minHeight: 28,
                      padding: "0 10px",
                      borderRadius: 999,
                      border: "0.5px solid var(--m-border, var(--border-subtle))",
                      background: "transparent",
                      color: "var(--ink-primary)",
                      fontSize: 12,
                      fontWeight: 550,
                    }}
                  >
                    {allSelected ? "取消全选" : "全选"}
                  </button>
                  <span style={{ fontSize: 12, color: "var(--ink-secondary)" }}>已选 {selectedCount} 项</span>
                </div>
                <button
                  type="button"
                  disabled={selectedCount === 0 || batchCopying}
                  onClick={() => void handleBatchCopy()}
                  className="tp-tap"
                  style={{
                    height: 30,
                    minHeight: 30,
                    padding: "0 12px",
                    borderRadius: 999,
                    border: "none",
                    background: "var(--m-capsule-bg, var(--ink-primary))",
                    color: "var(--m-capsule-ink, var(--bg-canvas))",
                    fontSize: 12,
                    fontWeight: 600,
                    gap: 4,
                    opacity: selectedCount === 0 || batchCopying ? 0.5 : 1,
                  }}
                >
                  {batchCopying ? <Loader2 size={12} className="animate-spin" /> : <Copy size={12} />}
                  <span>{batchCopying ? "复制中…" : `批量复制 (${selectedCount})`}</span>
                </button>
              </div>
            );
          })()}
          {copyToast && (
            <div style={{ fontSize: 12, color: "#059669", fontWeight: 550, textAlign: "center", padding: "2px 0" }}>
              {copyToast}
            </div>
          )}
        </div>
      )}

      {(scope === "all" || scope === "repo") && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: scope === "all" ? 6 : 0 }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: "var(--ink-tertiary)" }}>
            本地挂载代码库 ({snapshot.mountedFolders.length})
          </div>

          {snapshot.mountedFolders.map((folder) => {
            const expanded = expandedFolderId === folder.id;
            const flatNodes = flattenLocalTree(treesByFolder[folder.id] ?? []).slice(0, 30);
            return (
              <div key={folder.id} className="tp-hairline-box" style={{ borderRadius: 12, background: "var(--bg-panel)", overflow: "hidden" }}>
                <button
                  type="button"
                  onClick={() => void toggleFolder(folder.id)}
                  style={{
                    width: "100%",
                    padding: "12px 13px",
                    border: "none",
                    background: "transparent",
                    color: "var(--ink-primary)",
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    textAlign: "left",
                    cursor: "pointer",
                  }}
                >
                  <FolderGit2 size={18} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 14, fontWeight: 600 }}>{folder.name}</div>
                    <div style={{ fontSize: 11, fontFamily: "var(--font-mono)", color: "var(--ink-tertiary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {folder.rootPath}
                    </div>
                  </div>
                  <Badge>{expanded ? "收起" : "浏览文件"}</Badge>
                </button>

                {expanded && (
                  <div className="tp-hairline-t" style={{ background: "var(--bg-canvas)", padding: "6px 8px" }}>
                    {flatNodes.length > 0 ? (
                      flatNodes
                        .filter((item) => item.node.kind === "file")
                        .map(({ node, depth }) => (
                          <button
                            key={node.absolutePath}
                            type="button"
                            onClick={() => onOpenLocalFile(node.absolutePath, node.name, folder.id)}
                            style={{
                              width: "100%",
                              padding: `7px 8px 7px ${8 + depth * 12}px`,
                              border: "none",
                              background: "transparent",
                              color: "var(--ink-primary)",
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              fontSize: 12.5,
                              fontFamily: "var(--font-mono)",
                              cursor: "pointer",
                            }}
                          >
                            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {node.relativePath}
                            </span>
                            {node.gitStatus && <Badge>{node.gitStatus}</Badge>}
                          </button>
                        ))
                    ) : (
                      <div style={{ padding: 8, fontSize: 12, color: "var(--ink-tertiary)" }}>
                        点击下方活跃代码变更可直接审阅 Diff：
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}

          {repoQuickFiles.map((rf, idx) => (
            <button
              key={`${rf.path}-${idx}`}
              type="button"
              onClick={() => onOpenLocalFile(rf.path, rf.title)}
              className="tp-hairline-box"
              style={{
                width: "100%",
                borderRadius: 12,
                padding: "10px 13px",
                background: "var(--bg-panel)",
                color: "var(--ink-primary)",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
                textAlign: "left",
                cursor: "pointer",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 9, minWidth: 0 }}>
                <FileCode2 size={16} />
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 13.5, fontWeight: 550 }}>{rf.title}</div>
                  <div style={{ fontSize: 11, fontFamily: "var(--font-mono)", color: "var(--ink-tertiary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {rf.path}
                  </div>
                </div>
              </div>
              <Badge>{rf.badge}</Badge>
            </button>
          ))}
        </div>
      )}

      {shareDocTarget && (
        <MobileShareSheet
          open={Boolean(shareDocTarget)}
          resourceKind="doc"
          resourceId={shareDocTarget.id}
          resourceTitle={shareDocTarget.title}
          initialVisibility={shareDocTarget.visibility}
          initialGrants={shareDocTarget.grants ?? []}
          ownerName={shareDocTarget.ownerName || snapshot.me.name}
          sharedByName={shareDocTarget.sharedByName}
          isOwner={!shareDocTarget.isRemoteShared}
          friends={snapshot.friends}
          projects={snapshot.projects}
          api={api}
          onClose={() => setShareDocTarget(null)}
        />
      )}
    </div>
  );
}
