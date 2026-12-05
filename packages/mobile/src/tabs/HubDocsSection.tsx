import React, { useState } from "react";
import type { AppBootstrapSnapshot, DocItem, LocalFileNode } from "@3pace/shared";
import { Badge, SegmentedControl } from "@3pace/ui";
import { ChevronRight, FileCode2, FileSpreadsheet, FileText, FolderGit2, Layers, Share2 } from "lucide-react";
import type { MobileApiClient } from "../api.ts";
import { flattenLocalTree, formatShortTime } from "../format.ts";
import { MobileShareSheet } from "../screens/MobileShareSheet.tsx";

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
    if (doc.kind === "code") return <FileCode2 size={18} strokeWidth={1.75} />;
    if (doc.kind === "board" || doc.kind === "slide") return <Layers size={18} strokeWidth={1.75} />;
    return <FileText size={18} strokeWidth={1.75} />;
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
          {filteredDocs.map((doc) => {
            const projName = doc.projectId ? projectMap.get(doc.projectId) : null;
            return (
              <button
                key={doc.id}
                type="button"
                onClick={() => onOpenDoc(doc.id)}
                className="tp-hairline-box"
                style={{
                  width: "100%",
                  borderRadius: 12,
                  padding: "12px 13px",
                  background: "var(--bg-panel)",
                  color: "var(--ink-primary)",
                  display: "flex",
                  alignItems: "center",
                  gap: 11,
                  textAlign: "left",
                  cursor: "pointer",
                }}
              >
                <div
                  className="tp-hairline-box"
                  style={{
                    width: 38,
                    height: 38,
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
                    <Badge>{doc.kind === "sheet" ? "表格 Sheet" : doc.kind.toUpperCase()}</Badge>
                    {projName && <Badge>{projName}</Badge>}
                  </div>
                  <div style={{ fontSize: 11.5, color: "var(--ink-tertiary)", marginTop: 3 }}>
                    {doc.visibility === "shared" ? "已授权共享" : "默认私密"} · {formatShortTime(doc.updatedAt)}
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
          friends={snapshot.friends}
          projects={snapshot.projects}
          api={api}
          onClose={() => setShareDocTarget(null)}
        />
      )}
    </div>
  );
}
