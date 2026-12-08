import React, { useState } from "react";
import {
  normalizeFileAccessLevel,
  type AppBootstrapSnapshot,
  type DocItem,
  type DocKind,
  type LocalFileNode,
} from "@3pace/shared";
import { Badge, SegmentedControl } from "@3pace/ui";
import {
  ChevronRight,
  Clapperboard,
  FileCheck2,
  FileCode2,
  FileSpreadsheet,
  FileText,
  FolderGit2,
  Layers,
  PenTool,
  Share2,
} from "lucide-react";
import type { MobileApiClient } from "../api.ts";
import { flattenLocalTree, formatShortTime } from "../format.ts";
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
  const [expandedFolderId, setExpandedFolderId] = useState<string | null>(null);
  const [treesByFolder, setTreesByFolder] = useState<Record<string, LocalFileNode[]>>({});
  const [shareDocTarget, setShareDocTarget] = useState<DocItem | null>(null);

  const projectMap = new Map(snapshot.projects.map((p) => [p.id, p.name]));

  const filteredDocs = snapshot.docs.filter((doc) => {
    if (scope === "repo") return false;
    if (scope === "private") return doc.visibility === "private" && !doc.projectId;
    if (scope === "shared") return doc.visibility === "shared";
    if (scope === "project") return Boolean(doc.projectId);
    return true;
  });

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
        <div style={{ display: "flex", flexDirection: "column" }}>
          {filteredDocs.map((doc, idx) => {
            const projName = doc.projectId ? projectMap.get(doc.projectId) : null;
            const ownerMeta = renderDocOwnerMeta(doc);
            return (
              <button
                key={doc.id}
                type="button"
                onClick={() => onOpenDoc(doc.id)}
                className={idx > 0 ? "tp-hairline-t" : undefined}
                style={{
                  width: "100%",
                  border: "none",
                  padding: "11px 2px",
                  background: "transparent",
                  color: "var(--ink-primary)",
                  display: "flex",
                  alignItems: "center",
                  gap: 11,
                  textAlign: "left",
                  cursor: "pointer",
                }}
              >
                <div
                  style={{
                    width: 36,
                    height: 36,
                    borderRadius: 10,
                    background: "var(--bg-subtle)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    flexShrink: 0,
                    color: "var(--ink-secondary)",
                  }}
                >
                  {renderDocIcon(doc)}
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    <span style={{ fontSize: 14, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {doc.title}
                    </span>
                    <Badge>{MOBILE_DOC_KIND_LABEL[doc.kind] ?? doc.kind.toUpperCase()}</Badge>
                    {projName && <Badge>{projName}</Badge>}
                  </div>
                  {(() => {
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
                {!doc.isRemoteShared && (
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
                <ChevronRight size={15} color="var(--ink-tertiary)" />
              </button>
            );
          })}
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
