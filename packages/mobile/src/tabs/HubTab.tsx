import React, { useMemo, useRef, useState } from "react";
import type {
  ActionCardPayload,
  AppBootstrapSnapshot,
  Bot,
  DocItem,
  FileAccessGrant,
  LocalFileNode,
  MiniAppItem,
  NeedsYouItem,
} from "@3pace/shared";
import { BotAvatar, Switch } from "@3pace/ui";
import {
  BarChart2,
  Blocks,
  Bot as BotIcon,
  Check,
  ChevronRight,
  Clock,
  Code2,
  Copy,
  FileCode2,
  FileSpreadsheet,
  FileText,
  FileUp,
  Folder,
  FolderGit2,
  FolderPlus,
  GitBranch,
  Globe,
  Layers,
  ListChecks,
  Loader2,
  Play,
  Pin,
  Plug,
  Plus,
  Share2,
  Shield,
  Store,
  Terminal,
  X,
  Zap,
} from "lucide-react";
import { getAuthHeaders, type MobileApiClient } from "../api.ts";
import { flattenLocalTree, formatShortTime } from "../format.ts";
import { useMobileI18n } from "../lib/i18n.tsx";
import { buildDocClipboardItem, copyMobileFilesToClipboard } from "../lib/mobileClipboard.ts";
import { MobileRootHeader, type CapsuleOption, type ConnectionState } from "../MobileHeader.tsx";
import { MobileMiniAppStoreSheet } from "../screens/MobileMiniAppStoreSheet.tsx";
import { MobileShareSheet } from "../screens/MobileShareSheet.tsx";
import { NeedsYouSheet } from "../screens/NeedsYouSheet.tsx";

export interface HubTabProps {
  snapshot: AppBootstrapSnapshot;
  api: MobileApiClient;
  connectionState?: ConnectionState;
  routineEnabledOverrides: Record<string, boolean>;
  routineLastRunOverrides: Record<string, number>;
  miniAppSignedInOverrides: Record<string, boolean>;
  cardStatusOverrides: Record<string, ActionCardPayload["status"]>;
  onToggleRoutineLocal: (routineId: string, enabled: boolean) => void;
  onMarkRoutineRanLocal: (routineId: string) => void;
  onToggleMiniAppSignedInLocal: (appId: string, signedIn: boolean) => void;
  onResolveCardLocal: (
    cardId: string,
    status: Exclude<ActionCardPayload["status"], "pending">,
  ) => void;
  onOpenDoc: (docId: string) => void;
  onOpenLocalFile: (filePath: string, title: string, folderId?: string) => void;
  onOpenMiniApp: (appId: string) => void;
  onOpenThread?: (threadId: string) => void;
  onOpenMe?: () => void;
}

type DocFilter = "all" | "doc" | "sheet" | "code";

const TAB_SCROLL_PAD =
  "calc(var(--m-tabbar-h, 88px) + max(var(--tp-safe-bottom, 0px), env(safe-area-inset-bottom, 0px), 12px))";

function renderMiniAppIcon(app: MiniAppItem) {
  if (app.cachedIconDataUrl) {
    return (
      <img
        src={app.cachedIconDataUrl}
        alt={app.name}
        style={{
          width: 30,
          height: 30,
          borderRadius: 8,
          objectFit: "cover",
          flexShrink: 0,
        }}
      />
    );
  }
  const preset = app.iconPreset;
  const iconNode =
    preset === "globe" ? (
      <Globe size={15} strokeWidth={1.75} />
    ) : preset === "terminal" ? (
      <Terminal size={15} strokeWidth={1.75} />
    ) : preset === "code" ? (
      <Code2 size={15} strokeWidth={1.75} />
    ) : preset === "bot" ? (
      <BotIcon size={15} strokeWidth={1.75} />
    ) : preset === "chart" ? (
      <BarChart2 size={15} strokeWidth={1.75} />
    ) : preset === "shield" ? (
      <Shield size={15} strokeWidth={1.75} />
    ) : preset === "zap" ? (
      <Zap size={15} strokeWidth={1.75} />
    ) : preset === "layers" ? (
      <Layers size={15} strokeWidth={1.75} />
    ) : null;

  const initial = app.name.trim().slice(0, 1).toUpperCase() || "A";

  return (
    <span
      style={{
        width: 30,
        height: 30,
        borderRadius: 8,
        border: "1px solid var(--m-border)",
        background: "var(--m-canvas)",
        color: "var(--m-ink)",
        fontSize: 12.5,
        fontWeight: 700,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
      }}
    >
      {iconNode ?? initial}
    </span>
  );
}

export function HubTab({
  snapshot,
  api,
  connectionState,
  routineEnabledOverrides,
  routineLastRunOverrides,
  miniAppSignedInOverrides,
  cardStatusOverrides,
  onToggleRoutineLocal,
  onMarkRoutineRanLocal,
  onResolveCardLocal,
  onOpenDoc,
  onOpenLocalFile,
  onOpenMiniApp,
  onOpenThread,
  onOpenMe,
}: HubTabProps) {
  const { t } = useMobileI18n();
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
  const [runningRoutineId, setRunningRoutineId] = useState<string | null>(null);
  const [needsYouOpen, setNeedsYouOpen] = useState(false);
  const [routinesSheetOpen, setRoutinesSheetOpen] = useState(false);
  const [pluginsSheetOpen, setPluginsSheetOpen] = useState(false);
  const [storeSheetOpen, setStoreSheetOpen] = useState(false);
  const [pluginsTab, setPluginsTab] = useState<"skills" | "presets" | "mcp">("skills");
  const [selectedSkillId, setSelectedSkillId] = useState<string | null>(null);
  const [sharingSkillId, setSharingSkillId] = useState<string | null>(null);
  const [deletedSkillIds, setDeletedSkillIds] = useState<Record<string, boolean>>({});
  const [activePresetOverride, setActivePresetOverride] = useState<string | null>(null);
  const [installedSkillOverrides, setInstalledSkillOverrides] = useState<Record<string, boolean>>({});
  const [installingSkillId, setInstallingSkillId] = useState<string | null>(null);
  const [mcpEnabledOverrides, setMcpEnabledOverrides] = useState<Record<string, boolean>>({});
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
  const [shareTarget, setShareTarget] = useState<{
    kind: "doc" | "mini_app";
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

  const botMap = useMemo(
    () => new Map<string, Bot>(snapshot.bots.map((b) => [b.id, b])),
    [snapshot.bots],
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

  const activeNeedsYou = useMemo(
    () =>
      snapshot.needsYou.filter(
        (item) =>
          !item.actionCardId || (cardStatusOverrides[item.actionCardId] ?? "pending") === "pending",
      ),
    [snapshot.needsYou, cardStatusOverrides],
  );

  const scopedMiniApps = useMemo(() => {
    if (projectFilter === "all") return snapshot.miniApps;
    return snapshot.miniApps.filter((a) => !a.projectId || a.projectId === projectFilter);
  }, [snapshot.miniApps, projectFilter]);

  const pinnedMiniApps = useMemo(
    () => scopedMiniApps.filter((a) => Boolean(a.pinnedToNav)),
    [scopedMiniApps],
  );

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

  const docById = useMemo(
    () => new Map(snapshot.docs.map((d) => [d.id, d])),
    [snapshot.docs],
  );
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

  const scopedDocs = useMemo(() => {
    return snapshot.docs.filter((d) => {
      if (projectFilter !== "all" && d.projectId !== projectFilter) return false;
      if (categoryFilter !== "all" && getDocCategory(d) !== categoryFilter) return false;
      return true;
    });
  }, [snapshot.docs, projectFilter, categoryFilter]);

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
    () => scopedDocs.filter((d) => (d.parentId ?? null) === effectiveFolderId),
    [scopedDocs, effectiveFolderId],
  );

  const scopedFolders = useMemo(() => {
    return snapshot.mountedFolders.filter((f) =>
      projectFilter === "all" ? true : f.projectId === projectFilter,
    );
  }, [snapshot.mountedFolders, projectFilter]);

  const scopedRoutines = useMemo(() => {
    return snapshot.routines.filter((r) =>
      projectFilter === "all" ? true : r.projectId === projectFilter,
    );
  }, [snapshot.routines, projectFilter]);

  const enabledRoutinesCount = useMemo(
    () => scopedRoutines.filter((r) => routineEnabledOverrides[r.id] ?? r.enabled).length,
    [scopedRoutines, routineEnabledOverrides],
  );

  const visibleSkills = useMemo(
    () => snapshot.skills.filter((s) => !deletedSkillIds[s.id]),
    [snapshot.skills, deletedSkillIds],
  );

  const installedSkillsCount = useMemo(
    () => visibleSkills.filter((s) => installedSkillOverrides[s.id] ?? s.installed).length,
    [visibleSkills, installedSkillOverrides],
  );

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

  const repoQuickFiles = useMemo(
    () => [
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
    ],
    [snapshot.reviewDiffs, snapshot.artifacts],
  );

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

  const handleRunRoutine = async (routineId: string) => {
    setRunningRoutineId(routineId);
    onMarkRoutineRanLocal(routineId);
    await api.runRoutine(routineId);
    window.setTimeout(() => {
      setRunningRoutineId((cur) => (cur === routineId ? null : cur));
    }, 900);
  };

  const handleToggleRoutine = async (routineId: string, next: boolean) => {
    onToggleRoutineLocal(routineId, next);
    await api.toggleRoutine(routineId, next);
  };

  const handleInstallSkill = async (skillId: string) => {
    setInstallingSkillId(skillId);
    setInstalledSkillOverrides((prev) => ({ ...prev, [skillId]: true }));
    try {
      await api.installSkill(skillId);
    } finally {
      setInstallingSkillId((cur) => (cur === skillId ? null : cur));
    }
  };

  const handleToggleMcp = async (serverId: string, next: boolean) => {
    const prevOverride = mcpEnabledOverrides[serverId];
    const revert = () => {
      setMcpEnabledOverrides((prev) => {
        const copy = { ...prev };
        if (prevOverride === undefined) {
          delete copy[serverId];
        } else {
          copy[serverId] = prevOverride;
        }
        return copy;
      });
    };
    setMcpEnabledOverrides((prev) => ({ ...prev, [serverId]: next }));
    try {
      const res = await fetch(`${api.baseUrl.replace(/\/+$/, "")}/api/mcp-servers/${encodeURIComponent(serverId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify({ enabled: next }),
      });
      if (!res.ok) {
        revert();
      }
    } catch {
      revert();
    }
  };

  const handleQuickResolveNeedsYou = async (
    item: NeedsYouItem,
    decision: Exclude<ActionCardPayload["status"], "pending">,
  ) => {
    if (item.actionCardId) {
      onResolveCardLocal(item.actionCardId, decision);
      await api.resolveActionCard(item.actionCardId, decision);
    } else if (item.routineId) {
      await api.runRoutine(item.routineId);
    }
  };

  const handleAddDocCategory = async () => {
    const trimmed = newCategoryName.trim();
    if (!trimmed || savingCategory) return;
    setSavingCategory(true);
    try {
      const res = await api.addDocCategory(trimmed);
      if (res.ok) {
        setLocalAddedCategories((prev) =>
          prev.includes(trimmed) ? prev : [...prev, trimmed],
        );
        setNewCategoryName("");
        setAddingCategory(false);
      }
    } finally {
      setSavingCategory(false);
    }
  };

  const handleUploadPdfFile = async (file: File) => {
    if (uploadingPdf) return;
    setUploadingPdf(true);
    setPdfUploadFeedback(null);
    try {
      const dataBase64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      }).catch(() => "");
      if (!dataBase64) {
        setPdfUploadFeedback("读取失败");
        window.setTimeout(() => setPdfUploadFeedback(null), 2000);
        return;
      }
      const cleanTitle = file.name.replace(/\.pdf$/i, "").trim() || "PDF 文档";
      const res = await api.savePdfToDocs({
        title: cleanTitle,
        projectId: projectFilter !== "all" ? projectFilter : null,
        dataBase64,
        fileName: file.name,
        pdfFileName: file.name,
        pdfSizeBytes: file.size,
      });
      setPdfUploadFeedback(res.ok ? "已上传" : (res.error || "上传失败"));
      window.setTimeout(() => setPdfUploadFeedback(null), 2200);
    } finally {
      setUploadingPdf(false);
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
        background: "var(--m-canvas)",
      }}
    >
      <MobileRootHeader
        title={t("nav.studio", "插件")}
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
        {/* Slim, quiet 待拍板 pill banner ONLY when pending items exist */}
        {activeNeedsYou.length > 0 && (
          <div style={{ padding: "4px 16px 8px" }}>
            <button
              type="button"
              onClick={() => setNeedsYouOpen(true)}
              className="tp-tap"
              style={{
                width: "100%",
                minHeight: 40,
                padding: "8px 12px",
                borderRadius: 999,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                boxShadow: "var(--m-card-shadow)",
                color: "var(--m-ink)",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
                textAlign: "left",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, flex: 1 }}>
                <span
                  style={{
                    width: 6.5,
                    height: 6.5,
                    borderRadius: 999,
                    background: "var(--status-warning)",
                    flexShrink: 0,
                  }}
                />
                <span style={{ fontSize: 12.5, fontWeight: 650, flexShrink: 0 }}>
                  待拍板 · {activeNeedsYou.length}
                </span>
                <span
                  style={{
                    fontSize: 12,
                    color: "var(--m-ink-3)",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {activeNeedsYou[0]?.summary}
                </span>
              </div>
              <ChevronRight size={14} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
            </button>
          </div>
        )}

        {/* Top 2-Column Compact Quick-Entry Row: 工作流 · 插件与技能 */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "1fr 1fr",
            gap: 10,
            padding: "6px 16px 14px",
          }}
        >
          <button
            type="button"
            onClick={() => setRoutinesSheetOpen(true)}
            className="tp-tap"
            style={{
              padding: "12px 13px",
              borderRadius: 14,
              border: "0.5px solid var(--m-border)",
              background: "var(--m-surface)",
              boxShadow: "var(--m-card-shadow)",
              color: "var(--m-ink)",
              display: "flex",
              flexDirection: "column",
              alignItems: "flex-start",
              justifyContent: "space-between",
              gap: 8,
              textAlign: "left",
            }}
          >
            <div
              style={{
                width: "100%",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <GitBranch size={16} strokeWidth={1.8} style={{ color: "var(--m-ink)" }} />
              <ChevronRight size={14} style={{ color: "var(--m-ink-3)" }} />
            </div>
            <div style={{ width: "100%", minWidth: 0 }}>
              <div style={{ fontSize: 14, fontWeight: 650, letterSpacing: "-0.01em" }}>
                工作流
              </div>
              <div
                className="tp-tabular"
                style={{
                  fontSize: 11.5,
                  color: "var(--m-ink-3)",
                  marginTop: 2,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {(snapshot.coreWorkflows ?? []).length} 个工作流 · {(snapshot.thinkingPresets ?? []).length} 个方案
              </div>
            </div>
          </button>

          <button
            type="button"
            onClick={() => setPluginsSheetOpen(true)}
            className="tp-tap"
            style={{
              padding: "12px 13px",
              borderRadius: 14,
              border: "0.5px solid var(--m-border)",
              background: "var(--m-surface)",
              boxShadow: "var(--m-card-shadow)",
              color: "var(--m-ink)",
              display: "flex",
              flexDirection: "column",
              alignItems: "flex-start",
              justifyContent: "space-between",
              gap: 8,
              textAlign: "left",
            }}
          >
            <div
              style={{
                width: "100%",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <Blocks size={16} strokeWidth={1.8} style={{ color: "var(--m-ink)" }} />
              <ChevronRight size={14} style={{ color: "var(--m-ink-3)" }} />
            </div>
            <div style={{ width: "100%", minWidth: 0 }}>
              <div style={{ fontSize: 14, fontWeight: 650, letterSpacing: "-0.01em" }}>
                插件与技能
              </div>
              <div
                className="tp-tabular"
                style={{
                  fontSize: 11.5,
                  color: "var(--m-ink-3)",
                  marginTop: 2,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {installedSkillsCount} 个技能 · {snapshot.mcpServers.length} 个 MCP
              </div>
            </div>
          </button>
        </div>

        {/* Body Section 1 — 小程序 (2-Column Grid) */}
        <div style={{ padding: "4px 16px 16px" }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              marginBottom: 10,
              gap: 8,
            }}
          >
            <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <span style={{ fontSize: 13, fontWeight: 650, color: "var(--m-ink)" }}>小程序</span>
              <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>
                {scopedMiniApps.length}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setStoreSheetOpen(true)}
              className="tp-tap"
              style={{
                height: 28,
                padding: "0 10px",
                borderRadius: 999,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                color: "var(--m-ink)",
                fontSize: 11.5,
                fontWeight: 600,
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                boxShadow: "var(--m-card-shadow)",
              }}
            >
              <Store size={12.5} strokeWidth={2} />
              <span>小程序商城</span>
            </button>
          </div>

          {pinnedMiniApps.length > 0 && (
            <div
              className="tp-scroll-x"
              style={{
                display: "flex",
                alignItems: "center",
                gap: 7,
                marginBottom: 10,
                paddingBottom: 2,
              }}
            >
              <span
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 3,
                  fontSize: 11,
                  fontWeight: 600,
                  color: "var(--m-ink-3)",
                  flexShrink: 0,
                }}
              >
                <Pin size={11} />
                <span>置顶</span>
              </span>
              {pinnedMiniApps.map((app) => (
                <button
                  key={`pinned-${app.id}`}
                  type="button"
                  onClick={() => onOpenMiniApp(app.id)}
                  className="tp-tap"
                  style={{
                    height: 30,
                    padding: "0 10px",
                    borderRadius: 999,
                    border: "0.5px solid var(--m-border)",
                    background: "var(--m-capsule-bg)",
                    color: "var(--m-capsule-ink)",
                    fontSize: 12,
                    fontWeight: 600,
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 5,
                    whiteSpace: "nowrap",
                    flexShrink: 0,
                  }}
                >
                  <span>{app.name}</span>
                </button>
              ))}
            </div>
          )}

          {scopedMiniApps.length === 0 ? (
            <div
              style={{
                padding: "18px 14px",
                borderRadius: 14,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                textAlign: "center",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 10,
              }}
            >
              <span style={{ fontSize: 12.5, color: "var(--m-ink-3)" }}>暂无已接入的小程序</span>
              <button
                type="button"
                onClick={() => setStoreSheetOpen(true)}
                className="tp-tap"
                style={{
                  height: 32,
                  padding: "0 14px",
                  borderRadius: 999,
                  border: "none",
                  background: "var(--m-capsule-bg)",
                  color: "var(--m-capsule-ink)",
                  fontSize: 12,
                  fontWeight: 600,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                }}
              >
                <Store size={13} />
                <span>逛逛小程序商城</span>
              </button>
            </div>
          ) : (
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
                gap: 10,
              }}
            >
              {scopedMiniApps.map((app) => {
                const signedIn = miniAppSignedInOverrides[app.id] ?? app.sessionSignedIn;
                return (
                  <button
                    key={app.id}
                    type="button"
                    onClick={() => onOpenMiniApp(app.id)}
                    className="tp-tap"
                    style={{
                      padding: "12px",
                      borderRadius: 14,
                      border: "0.5px solid var(--m-border)",
                      background: "var(--m-surface)",
                      boxShadow: "var(--m-card-shadow)",
                      color: "var(--m-ink)",
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "flex-start",
                      gap: 8,
                      textAlign: "left",
                      minWidth: 0,
                    }}
                  >
                    <div
                      style={{
                        width: "100%",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 6,
                      }}
                    >
                      {renderMiniAppIcon(app)}
                      <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                        <span
                          role="button"
                          tabIndex={0}
                          aria-label={`共享 ${app.name}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            setShareTarget({
                              kind: "mini_app",
                              id: app.id,
                              title: app.name,
                              visibility: app.visibility ?? "private",
                              grants: app.accessGrants ?? [],
                              ownerName: app.ownerName || snapshot.me.name,
                              sharedByName: app.sharedByName,
                              isOwner: !app.sharedByName && !app.sharedByFriendId,
                            });
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              e.stopPropagation();
                              setShareTarget({
                                kind: "mini_app",
                                id: app.id,
                                title: app.name,
                                visibility: app.visibility ?? "private",
                                grants: app.accessGrants ?? [],
                                ownerName: app.ownerName || snapshot.me.name,
                                sharedByName: app.sharedByName,
                                isOwner: !app.sharedByName && !app.sharedByFriendId,
                              });
                            }
                          }}
                          style={{
                            width: 24,
                            height: 24,
                            borderRadius: 999,
                            background: app.visibility === "shared" ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                            color: app.visibility === "shared" ? "var(--m-capsule-ink)" : "var(--m-ink-3)",
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            cursor: "pointer",
                          }}
                        >
                          <Share2 size={11.5} />
                        </span>
                        <span
                          title={signedIn ? "会话就绪" : "待验证"}
                          style={{
                            width: 7,
                            height: 7,
                            borderRadius: 999,
                            background: signedIn ? "var(--status-online)" : "var(--status-warning)",
                            flexShrink: 0,
                          }}
                        />
                      </div>
                    </div>
                    <div style={{ width: "100%", minWidth: 0 }}>
                      <div
                        style={{
                          fontSize: 13.5,
                          fontWeight: 650,
                          letterSpacing: "-0.01em",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {app.name}
                      </div>
                      <div
                        style={{
                          fontSize: 11.5,
                          color: "var(--m-ink-3)",
                          marginTop: 2,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {app.description || (app.kind === "html" ? "本地 HTML 小程序" : "Web 小程序")}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Body Section 2 — 文档 (Section Header + Filter Pills + Compact 54px Hairline Rows) */}
        <div>
          <div
            style={{
              padding: "4px 16px 10px",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <div style={{ display: "inline-flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
              <span style={{ fontSize: 13, fontWeight: 650, color: "var(--m-ink)" }}>
                文档
              </span>
              <input
                ref={pdfInputRef}
                type="file"
                accept="application/pdf,.pdf"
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
                  height: 24,
                  minHeight: 24,
                  padding: "0 8px",
                  borderRadius: 999,
                  border: "0.5px solid var(--m-border)",
                  background: "var(--m-surface)",
                  color: "var(--m-ink-2)",
                  fontSize: 11,
                  fontWeight: 600,
                  gap: 4,
                  opacity: uploadingPdf ? 0.65 : 1,
                }}
              >
                {uploadingPdf ? <Loader2 size={11} className="animate-spin" /> : <FileUp size={11} />}
                <span>{pdfUploadFeedback ?? (uploadingPdf ? "上传中" : "上传 PDF")}</span>
              </button>
              <button
                type="button"
                onClick={() => setCreatingFolder((v) => !v)}
                className="tp-tap"
                style={{
                  height: 24,
                  minHeight: 24,
                  padding: "0 8px",
                  borderRadius: 999,
                  border: "0.5px solid var(--m-border)",
                  background: creatingFolder ? "var(--m-capsule-bg)" : "var(--m-surface)",
                  color: creatingFolder ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                  fontSize: 11,
                  fontWeight: 600,
                  gap: 4,
                }}
              >
                <FolderPlus size={11} />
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
                  height: 24,
                  minHeight: 24,
                  padding: "0 8px",
                  borderRadius: 999,
                  border: "0.5px solid var(--m-border)",
                  background: docSelectMode ? "var(--m-capsule-bg)" : "var(--m-surface)",
                  color: docSelectMode ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                  fontSize: 11,
                  fontWeight: 600,
                  gap: 4,
                }}
              >
                <ListChecks size={11} />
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

          {/* Horizontal scrollable custom category filter pills */}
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
            {docCategories.map((cat) => (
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
              <div
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  flexShrink: 0,
                }}
              >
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

          {/* Folder breadcrumb bar & inline folder creation */}
          {(effectiveFolderId || creatingFolder) && (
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
              {effectiveFolderId ? (
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 4,
                    flexWrap: "wrap",
                    fontSize: 12,
                    color: "var(--m-ink-2)",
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
                      color: "var(--m-ink-2)",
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
                        <span style={{ color: "var(--m-ink-3)" }}>/</span>
                        <button
                          type="button"
                          disabled={isLast}
                          onClick={() => setCurrentFolderId(crumb.id)}
                          style={{
                            border: "none",
                            background: "transparent",
                            padding: "2px 4px",
                            color: isLast ? "var(--m-ink)" : "var(--m-ink-2)",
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
                      width: 120,
                      height: 26,
                      padding: "0 9px",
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
                      width: 26,
                      minWidth: 26,
                      height: 26,
                      minHeight: 26,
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
                      width: 26,
                      minWidth: 26,
                      height: 26,
                      minHeight: 26,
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
                  padding: "32px 16px",
                  textAlign: "center",
                  fontSize: 13,
                  color: "var(--m-ink-3)",
                }}
              >
                {effectiveFolderId ? "该文件夹暂无文档或文件" : "当前分类暂无文档或代码文件"}
              </div>
            )}

            {/* Native Folders (shown first) */}
            {foldersList.map((folder) => {
              const childCount = childCountByFolderId.get(folder.id) ?? 0;
              const projName = folder.projectId ? projectMap.get(folder.projectId) : null;
              const folderCategory = getDocCategory(folder);
              return (
                <button
                  key={folder.id}
                  type="button"
                  onClick={() => setCurrentFolderId(folder.id)}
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
                      background: "rgba(217, 119, 6, 0.12)",
                      color: "#D97706",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      flexShrink: 0,
                    }}
                  >
                    <Folder size={17} strokeWidth={1.85} />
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
                        {folder.title}
                      </span>
                      <span
                        className="tp-tabular"
                        style={{
                          fontSize: 10.5,
                          padding: "1px 6px",
                          borderRadius: 999,
                          background: "var(--m-subtle)",
                          color: "var(--m-ink-3)",
                          flexShrink: 0,
                        }}
                      >
                        {childCount} 项
                      </span>
                      {folderCategory && (
                        <span
                          style={{
                            fontSize: 10.5,
                            fontWeight: 500,
                            padding: "1px 6px",
                            borderRadius: 999,
                            background: "rgba(37, 99, 235, 0.10)",
                            color: "#2563EB",
                            flexShrink: 0,
                          }}
                        >
                          {folderCategory}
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
                    <div style={{ fontSize: 11.5, color: "var(--m-ink-3)", marginTop: 2 }}>
                      文件夹 · {childCount} 项 · {formatShortTime(folder.updatedAt)}
                    </div>
                  </div>
                  <ChevronRight size={15} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
                </button>
              );
            })}

            {/* Docs */}
            {showDocs &&
              docsList.map((doc) => {
                const projName = doc.projectId ? projectMap.get(doc.projectId) : null;
                const docCategory = getDocCategory(doc);
                const isSelected = Boolean(selectedDocIds[doc.id]);
                const isCopied = copiedDocId === doc.id;
                return (
                  <button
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
                      background: isSelected ? "var(--m-subtle)" : "var(--m-canvas)",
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
                        width: 36,
                        height: 36,
                        borderRadius: 11,
                        border: "0.5px solid var(--m-border)",
                        background: doc.kind === "pdf" ? "rgba(239, 68, 68, 0.10)" : "var(--m-surface)",
                        color: doc.kind === "pdf" ? "#DC2626" : "var(--m-ink)",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        flexShrink: 0,
                      }}
                    >
                      {renderDocIcon(doc)}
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
                              background: "rgba(239, 68, 68, 0.12)",
                              color: "#DC2626",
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
                              background: "rgba(37, 99, 235, 0.10)",
                              color: "#2563EB",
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
                            kind: "doc",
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
                              kind: "doc",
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
              })}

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
                      background: isSelected ? "var(--m-subtle)" : "var(--m-canvas)",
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
                        width: 36,
                        height: 36,
                        borderRadius: 11,
                        border: "0.5px solid var(--m-border)",
                        background: "var(--m-surface)",
                        color: "var(--m-ink)",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        flexShrink: 0,
                      }}
                    >
                      <FileSpreadsheet size={16} strokeWidth={1.75} />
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
                              background: "rgba(37, 99, 235, 0.10)",
                              color: "#2563EB",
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
                            kind: "doc",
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
                              kind: "doc",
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
                              background: "rgba(37, 99, 235, 0.10)",
                              color: "#2563EB",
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

                {showRepoFiles && scopedFolders.map((folder) => {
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
                                onClick={() =>
                                  onOpenLocalFile(node.absolutePath, node.name, folder.id)
                                }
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
                            <div
                              style={{
                                padding: "6px 8px",
                                fontSize: 12,
                                color: "var(--m-ink-3)",
                              }}
                            >
                              目录已挂载，暂无可展开文件。
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}

                {showRepoFiles && repoQuickFiles.map((rf, idx) => (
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
        </div>
      </div>

      {/* Needs You Sheet */}
      {needsYouOpen && (
        <NeedsYouSheet
          items={activeNeedsYou}
          snapshot={snapshot}
          onClose={() => setNeedsYouOpen(false)}
          onResolve={(item, dec) => void handleQuickResolveNeedsYou(item, dec)}
          onOpenThread={(tid) => {
            setNeedsYouOpen(false);
            onOpenThread?.(tid);
          }}
        />
      )}

      {/* RoutinesSheet — 定时任务 */}
      {routinesSheetOpen && (
        <div className="tp-sheet-backdrop" onClick={() => setRoutinesSheetOpen(false)}>
          <div className="tp-sheet-panel tp-safe-bottom" onClick={(e) => e.stopPropagation()}>
            <div
              className="tp-hairline-b"
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "14px 16px 12px",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ fontSize: 16, fontWeight: 700, letterSpacing: "-0.015em" }}>
                  工作流与方案
                </span>
                <span className="tp-tabular" style={{ fontSize: 12, color: "var(--m-ink-3)" }}>
                  {(snapshot.coreWorkflows ?? []).length} 个工作流
                </span>
              </div>
              <button
                type="button"
                className="tp-tap"
                onClick={() => setRoutinesSheetOpen(false)}
                aria-label="关闭"
                style={{
                  border: "none",
                  background: "transparent",
                  color: "var(--m-ink-3)",
                  minWidth: 32,
                  minHeight: 32,
                }}
              >
                <X size={18} />
              </button>
            </div>

            <div className="tp-scroll-y" style={{ paddingBottom: 16 }}>
              {(snapshot.coreWorkflows ?? []).length === 0 ? (
                <div
                  style={{
                    padding: "32px 20px",
                    textAlign: "center",
                    fontSize: 13.5,
                    color: "var(--m-ink-3)",
                  }}
                >
                  暂无已配置的工作流
                </div>
              ) : (
                (snapshot.coreWorkflows ?? []).map((wf) => (
                  <div
                    key={wf.id}
                    className="tp-hairline-b"
                    style={{
                      padding: "13px 16px",
                      background: "var(--m-canvas)",
                      display: "flex",
                      flexDirection: "column",
                      gap: 4,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                        <GitBranch size={14} style={{ color: "var(--m-ink-2)", flexShrink: 0 }} />
                        <span
                          style={{
                            fontSize: 14,
                            fontWeight: 650,
                            color: "var(--m-ink)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {wf.name}
                        </span>
                      </div>
                    </div>
                    {wf.description && (
                      <div style={{ fontSize: 12, color: "var(--m-ink-3)", lineHeight: 1.45, paddingLeft: 22 }}>
                        {wf.description}
                      </div>
                    )}
                  </div>
                ))
              )}

              {(snapshot.thinkingPresets ?? []).length > 0 && (
                <>
                  <div
                    style={{
                      padding: "12px 16px 6px",
                      fontSize: 12,
                      fontWeight: 650,
                      color: "var(--m-ink-3)",
                    }}
                  >
                    思考方案
                  </div>
                  {(snapshot.thinkingPresets ?? []).map((preset) => {
                    const activeId =
                      activePresetOverride ??
                      (snapshot as unknown as { activeThinkingPresetId?: string }).activeThinkingPresetId ??
                      snapshot.thinkingPresets?.[0]?.id ??
                      null;
                    const isActive = preset.id === activeId;
                    return (
                      <div
                        key={preset.id}
                        className="tp-hairline-b"
                        style={{
                          padding: "12px 16px",
                          background: "var(--m-canvas)",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 10,
                        }}
                      >
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ fontSize: 14, fontWeight: 620, color: "var(--m-ink)" }}>{preset.name}</div>
                          {preset.description && (
                            <div style={{ fontSize: 12, color: "var(--m-ink-3)", marginTop: 2 }}>
                              {preset.description}
                            </div>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={async () => {
                            setActivePresetOverride(preset.id);
                            try {
                              await fetch(`${api.baseUrl.replace(/\/+$/, "")}/api/thinking-presets`, {
                                method: "POST",
                                headers: { "Content-Type": "application/json", ...getAuthHeaders() },
                                body: JSON.stringify({ activeThinkingPresetId: preset.id }),
                              });
                            } catch {
                              // ignore
                            }
                          }}
                          className="tp-tap"
                          style={{
                            height: 28,
                            minHeight: 28,
                            padding: "0 11px",
                            borderRadius: 999,
                            border: isActive ? "1px solid var(--m-border)" : "none",
                            background: isActive ? "var(--m-surface)" : "var(--m-capsule-bg)",
                            color: isActive ? "var(--status-online)" : "var(--m-capsule-ink)",
                            fontSize: 11.5,
                            fontWeight: 620,
                            flexShrink: 0,
                          }}
                        >
                          {isActive ? "使用中" : "启用"}
                        </button>
                      </div>
                    );
                  })}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* PluginsSheet — 插件与技能 (技能 · MCP 与插件) */}
      {pluginsSheetOpen && (
        <div className="tp-sheet-backdrop" onClick={() => setPluginsSheetOpen(false)}>
          <div className="tp-sheet-panel tp-safe-bottom" onClick={(e) => e.stopPropagation()}>
            <div
              className="tp-hairline-b"
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "14px 16px 12px",
              }}
            >
              <span style={{ fontSize: 16, fontWeight: 700, letterSpacing: "-0.015em" }}>
                插件与技能
              </span>
              <button
                type="button"
                className="tp-tap"
                onClick={() => setPluginsSheetOpen(false)}
                aria-label="关闭"
                style={{
                  border: "none",
                  background: "transparent",
                  color: "var(--m-ink-3)",
                  minWidth: 32,
                  minHeight: 32,
                }}
              >
                <X size={18} />
              </button>
            </div>

            <div className="tp-hairline-b" style={{ padding: "10px 16px" }}>
              <div
                className="tp-capsule-strip"
                style={{ width: "100%", display: "grid", gridTemplateColumns: "1fr 1fr 1fr" }}
              >
                <button
                  type="button"
                  onClick={() => setPluginsTab("skills")}
                  className={`tp-capsule-pill ${pluginsTab === "skills" ? "is-active" : ""}`}
                  style={{ justifyContent: "center" }}
                >
                  <span>技能</span>
                  <span className="tp-tabular" style={{ fontSize: 11, opacity: 0.7 }}>
                    {visibleSkills.length}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setPluginsTab("presets")}
                  className={`tp-capsule-pill ${pluginsTab === "presets" ? "is-active" : ""}`}
                  style={{ justifyContent: "center" }}
                >
                  <span>方案</span>
                  <span className="tp-tabular" style={{ fontSize: 11, opacity: 0.7 }}>
                    {(snapshot.thinkingPresets ?? []).length}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setPluginsTab("mcp")}
                  className={`tp-capsule-pill ${pluginsTab === "mcp" ? "is-active" : ""}`}
                  style={{ justifyContent: "center" }}
                >
                  <span>MCP</span>
                  <span className="tp-tabular" style={{ fontSize: 11, opacity: 0.7 }}>
                    {snapshot.mcpServers.length}
                  </span>
                </button>
              </div>
            </div>

            <div className="tp-scroll-y">
              {pluginsTab === "skills" && (
                <div>
                  {visibleSkills.length === 0 ? (
                    <div
                      style={{
                        padding: "40px 20px",
                        textAlign: "center",
                        fontSize: 13.5,
                        color: "var(--m-ink-3)",
                      }}
                    >
                      暂无可用技能
                    </div>
                  ) : (
                    visibleSkills.map((skill) => {
                      const installed = installedSkillOverrides[skill.id] ?? skill.installed;
                      const installing = installingSkillId === skill.id;
                      return (
                        <div
                          key={skill.id}
                          onClick={() => setSelectedSkillId(skill.id)}
                          className="tp-hairline-b"
                          style={{
                            padding: "12px 16px",
                            background: "var(--m-canvas)",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 12,
                            cursor: "pointer",
                          }}
                        >
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                              <span
                                style={{
                                  fontSize: 14,
                                  fontWeight: 600,
                                  color: "var(--m-ink)",
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                  whiteSpace: "nowrap",
                                }}
                              >
                                {skill.name}
                              </span>
                              <span
                                className="tp-tabular"
                                style={{
                                  fontSize: 10.5,
                                  color: "var(--m-ink-3)",
                                  flexShrink: 0,
                                }}
                              >
                                v{skill.version}
                              </span>
                            </div>
                            <div
                              style={{
                                fontSize: 12,
                                color: "var(--m-ink-3)",
                                marginTop: 2,
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                              }}
                            >
                              {skill.description || skill.author}
                            </div>
                          </div>

                          <button
                            type="button"
                            disabled={installed || installing}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleInstallSkill(skill.id);
                            }}
                            className="tp-tap"
                            style={{
                              height: 30,
                              minHeight: 30,
                              padding: "0 12px",
                              borderRadius: 999,
                              border: installed ? "1px solid var(--m-border)" : "none",
                              background: installed
                                ? "var(--m-surface)"
                                : "var(--m-capsule-bg)",
                              color: installed ? "var(--m-ink-3)" : "var(--m-capsule-ink)",
                              fontSize: 12,
                              fontWeight: 600,
                              gap: 4,
                              flexShrink: 0,
                            }}
                          >
                            {installed && <Check size={12} />}
                            <span>{installing ? "安装中" : installed ? "查看" : "安装"}</span>
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>
              )}

              {pluginsTab === "presets" && (() => {
                const presets = snapshot.thinkingPresets ?? [];
                const activePresetId = activePresetOverride ?? snapshot.activeThinkingPresetId ?? null;
                if (presets.length === 0) {
                  return (
                    <div style={{ padding: "40px 20px", textAlign: "center", fontSize: 13.5, color: "var(--m-ink-3)" }}>
                      暂无思维方案
                    </div>
                  );
                }
                return (
                  <div>
                    {presets.map((preset) => {
                      const isActive = preset.id === activePresetId;
                      return (
                        <div
                          key={preset.id}
                          className="tp-hairline-b"
                          style={{
                            padding: "13px 16px",
                            background: "var(--m-canvas)",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 12,
                          }}
                        >
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ fontSize: 14, fontWeight: 620, color: "var(--m-ink)" }}>
                              {preset.name}
                            </div>
                            {preset.description && (
                              <div style={{ fontSize: 12, color: "var(--m-ink-3)", marginTop: 2, lineHeight: 1.45 }}>
                                {preset.description}
                              </div>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={async () => {
                              setActivePresetOverride(preset.id);
                              try {
                                await fetch(`${api.baseUrl.replace(/\/+$/, "")}/api/thinking-presets`, {
                                  method: "POST",
                                  headers: { "Content-Type": "application/json", ...getAuthHeaders() },
                                  body: JSON.stringify({ activeThinkingPresetId: preset.id }),
                                });
                              } catch {
                                // ignore
                              }
                            }}
                            className="tp-tap"
                            style={{
                              height: 30,
                              minHeight: 30,
                              padding: "0 12px",
                              borderRadius: 999,
                              border: isActive ? "1px solid var(--m-border)" : "none",
                              background: isActive ? "var(--m-surface)" : "var(--m-capsule-bg)",
                              color: isActive ? "var(--status-online)" : "var(--m-capsule-ink)",
                              fontSize: 12,
                              fontWeight: 600,
                              flexShrink: 0,
                            }}
                          >
                            {isActive ? "使用中" : "启用"}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                );
              })()}

              {pluginsTab === "mcp" && (
                <div>
                  {snapshot.mcpServers.length === 0 ? (
                    <div
                      style={{
                        padding: "40px 20px",
                        textAlign: "center",
                        fontSize: 13.5,
                        color: "var(--m-ink-3)",
                      }}
                    >
                      暂无已配置的 MCP 服务
                    </div>
                  ) : (
                    snapshot.mcpServers.map((srv) => {
                      const enabled = mcpEnabledOverrides[srv.id] ?? srv.enabled;
                      return (
                        <div
                          key={srv.id}
                          className="tp-hairline-b"
                          style={{
                            padding: "12px 16px",
                            background: "var(--m-canvas)",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 12,
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0, flex: 1 }}>
                            <span
                              style={{
                                width: 32,
                                height: 32,
                                borderRadius: 9,
                                background: "var(--m-subtle)",
                                color: "var(--m-ink)",
                                display: "inline-flex",
                                alignItems: "center",
                                justifyContent: "center",
                                flexShrink: 0,
                              }}
                            >
                              <Plug size={15} strokeWidth={1.75} />
                            </span>
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                <span
                                  style={{
                                    fontSize: 14,
                                    fontWeight: 600,
                                    color: "var(--m-ink)",
                                    overflow: "hidden",
                                    textOverflow: "ellipsis",
                                    whiteSpace: "nowrap",
                                  }}
                                >
                                  {srv.name}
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
                                  {srv.transport.toUpperCase()}
                                </span>
                              </div>
                              <div
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  gap: 6,
                                  fontSize: 11.5,
                                  color: "var(--m-ink-3)",
                                  marginTop: 2,
                                }}
                              >
                                <span
                                  style={{
                                    display: "inline-flex",
                                    alignItems: "center",
                                    gap: 4,
                                    color: enabled ? "var(--status-online)" : "var(--m-ink-3)",
                                    fontWeight: 550,
                                    flexShrink: 0,
                                  }}
                                >
                                  <span
                                    style={{
                                      width: 5.5,
                                      height: 5.5,
                                      borderRadius: 999,
                                      background: enabled
                                        ? "var(--status-online)"
                                        : "var(--m-ink-muted)",
                                    }}
                                  />
                                  {enabled ? "已连接" : "已停用"}
                                </span>
                                <span>·</span>
                                <span className="tp-tabular">{srv.toolCount} 个工具</span>
                              </div>
                            </div>
                          </div>

                          <Switch
                            checked={enabled}
                            onChange={(next) => void handleToggleMcp(srv.id, next)}
                            label={srv.name}
                          />
                        </div>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Skill Detail Sheet: View contentMd, Share to Thread, Delete */}
      {selectedSkillId && (() => {
        const skill = visibleSkills.find((s) => s.id === selectedSkillId);
        if (!skill) return null;
        const shareThreads = snapshot.threads.filter((t) => !t.hidden).slice(0, 8);
        return (
          <div className="tp-sheet-backdrop" style={{ zIndex: 70 }} onClick={() => { setSelectedSkillId(null); setSharingSkillId(null); }}>
            <div className="tp-sheet-panel tp-safe-bottom" style={{ maxHeight: "82vh" }} onClick={(e) => e.stopPropagation()}>
              <div
                className="tp-hairline-b"
                style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 16px 12px" }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 16, fontWeight: 700, color: "var(--m-ink)" }}>{skill.name}</div>
                  <div style={{ fontSize: 11.5, color: "var(--m-ink-3)", marginTop: 2 }}>
                    v{skill.version} · {skill.author || "本地技能"}
                  </div>
                </div>
                <button
                  type="button"
                  className="tp-tap"
                  onClick={() => { setSelectedSkillId(null); setSharingSkillId(null); }}
                  style={{ border: "none", background: "transparent", color: "var(--m-ink-3)", minWidth: 32, minHeight: 32 }}
                >
                  <X size={18} />
                </button>
              </div>

              <div className="tp-scroll-y" style={{ padding: "14px 16px", display: "flex", flexDirection: "column", gap: 12 }}>
                {skill.description && (
                  <div style={{ fontSize: 13.5, color: "var(--m-ink-2)", lineHeight: 1.55 }}>
                    {skill.description}
                  </div>
                )}

                <pre
                  style={{
                    margin: 0,
                    padding: 12,
                    borderRadius: 14,
                    background: "var(--m-card-soft)",
                    border: "0.5px solid var(--m-border)",
                    fontSize: 12,
                    lineHeight: 1.55,
                    color: "var(--m-ink)",
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-word",
                    maxHeight: "38vh",
                    overflowY: "auto",
                    fontFamily: "var(--font-mono)",
                  }}
                >
                  {skill.contentMd || "（该技能暂无详细内容）"}
                </pre>

                {sharingSkillId === skill.id ? (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <div style={{ fontSize: 12, fontWeight: 650, color: "var(--m-ink-2)" }}>选择要分享到的会话：</div>
                    {shareThreads.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={async () => {
                          try {
                            await fetch(`${api.baseUrl.replace(/\/+$/, "")}/api/skills/${encodeURIComponent(skill.id)}/share`, {
                              method: "POST",
                              headers: { "Content-Type": "application/json", ...getAuthHeaders() },
                              body: JSON.stringify({ threadId: t.id }),
                            });
                          } catch {
                            // ignore
                          }
                          setSharingSkillId(null);
                          setSelectedSkillId(null);
                          setPluginsSheetOpen(false);
                          onOpenThread?.(t.id);
                        }}
                        className="tp-tap"
                        style={{
                          width: "100%",
                          padding: "9px 12px",
                          borderRadius: 12,
                          border: "0.5px solid var(--m-border)",
                          background: "var(--m-surface)",
                          color: "var(--m-ink)",
                          fontSize: 13.5,
                          fontWeight: 550,
                          justifyContent: "flex-start",
                        }}
                      >
                        {t.title}
                      </button>
                    ))}
                  </div>
                ) : (
                  <div style={{ display: "flex", gap: 8, paddingTop: 4 }}>
                    <button
                      type="button"
                      onClick={() => setSharingSkillId(skill.id)}
                      className="tp-tap"
                      style={{
                        flex: 1,
                        height: 40,
                        borderRadius: 12,
                        border: "1px solid var(--m-border)",
                        background: "var(--m-surface)",
                        color: "var(--m-ink)",
                        fontSize: 13.5,
                        fontWeight: 600,
                      }}
                    >
                      分享到会话
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        setDeletedSkillIds((p) => ({ ...p, [skill.id]: true }));
                        setSelectedSkillId(null);
                        try {
                          await fetch(`${api.baseUrl.replace(/\/+$/, "")}/api/skills/${encodeURIComponent(skill.id)}`, {
                            method: "DELETE",
                            headers: { ...getAuthHeaders() },
                          });
                        } catch {
                          // ignore
                        }
                      }}
                      className="tp-tap"
                      style={{
                        height: 40,
                        padding: "0 18px",
                        borderRadius: 12,
                        border: "none",
                        background: "rgba(220, 38, 38, 0.1)",
                        color: "#DC2626",
                        fontSize: 13.5,
                        fontWeight: 620,
                      }}
                    >
                      删除
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })()}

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

      <MobileMiniAppStoreSheet
        open={storeSheetOpen}
        api={api}
        installedApps={snapshot.miniApps}
        onOpenMiniApp={onOpenMiniApp}
        onClose={() => setStoreSheetOpen(false)}
      />

      {shareTarget && (
        <MobileShareSheet
          open={Boolean(shareTarget)}
          resourceKind={shareTarget.kind}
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
