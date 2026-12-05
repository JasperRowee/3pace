import type { DocItem, DocKind, MountedFolder } from "@3pace/shared";
import { Button, Modal, cn } from "@3pace/ui";
import { FileCode2, FileText, FolderGit2, Globe, Lock, PenTool, Plus, Presentation, Search, Table2, Trash2, X } from "lucide-react";
import { useState } from "react";
import { EmptyState } from "../../components/Page.tsx";
import { ProjectLogo } from "../../components/ProjectLogo.tsx";
import { desktopApi } from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
import { isDocSharedWithMe, type DocsNavFilter } from "./DocsLeftTree.tsx";

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

const KIND_ICON: Record<DocKind, typeof FileText> = {
  doc: FileText,
  sheet: Table2,
  pdf_template: FileText,
  board: PenTool,
  slide: Presentation,
  design: PenTool,
  code: FileCode2,
  media: Presentation,
};

const KIND_LABEL: Record<DocKind, string> = {
  doc: "文档",
  sheet: "表格",
  pdf_template: "PDF 模板",
  board: "白板",
  slide: "幻灯片",
  design: "设计",
  code: "代码",
  media: "媒体",
};

function fmtTime(ts: number): string {
  const m = Math.round((Date.now() - ts) / 60000);
  if (m < 1) return "刚刚";
  if (m < 60) return `${m} 分钟前`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} 小时前` : `${Math.round(h / 24)} 天前`;
}

interface ParsedDocLine {
  text: string;
  isHeading: boolean;
  isBullet: boolean;
}

function parseDocPreviewLines(content: string, maxLines = 6): ParsedDocLine[] {
  if (!content) return [];
  const rawLines = content.split(/\r?\n/);
  const result: ParsedDocLine[] = [];
  for (const raw of rawLines) {
    const trimmed = raw.trim();
    if (!trimmed || /^```/.test(trimmed) || /^---+$/.test(trimmed)) continue;
    const headingMatch = trimmed.match(/^#{1,6}\s+(.*)$/);
    if (headingMatch) {
      const clean = headingMatch[1]!.replace(/\*\*(.*?)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1").trim();
      if (clean) result.push({ text: clean, isHeading: true, isBullet: false });
    } else {
      const bulletMatch = trimmed.match(/^[-*+]\s+(?:\[[ xX]\]\s+)?(.*)$/);
      const base = bulletMatch ? bulletMatch[1]! : trimmed.replace(/^>\s+/, "");
      const clean = base.replace(/\*\*(.*?)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1").trim();
      if (clean) result.push({ text: clean, isHeading: false, isBullet: Boolean(bulletMatch) });
    }
    if (result.length >= maxLines) break;
  }
  return result;
}

function parseCodePreviewLines(content: string, maxLines = 6): string[] {
  if (!content) return [];
  return content
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0)
    .slice(0, maxLines)
    .map((l) => l.replace(/\t/g, "  ").slice(0, 64));
}

function DocThumbnail({ doc }: { doc: DocItem }) {
  if (doc.kind === "sheet") {
    const sheet = doc.sheets?.[0];
    const sourceRows = sheet?.rows ?? [];
    const hasAnyCell = sourceRows.some((r) => r.some((c) => (c?.raw ?? "").trim().length > 0));
    const fallbackHeaders = ["A", "B", "C", "D"];

    return (
      <div className="flex h-full w-full flex-col px-3 pt-3">
        <div
          className="flex h-full w-full flex-col overflow-hidden rounded-t-[10px]"
          style={{
            background: "var(--bg-elevated)",
            border: "0.5px solid var(--edge-hairline)",
            borderBottom: 0,
            boxShadow: "var(--shadow-xs)",
          }}
        >
          <div className="grid h-full grid-cols-4 grid-rows-4">
            {[0, 1, 2, 3].map((rIdx) =>
              [0, 1, 2, 3].map((cIdx) => {
                const cell = sourceRows[rIdx]?.[cIdx];
                const val = (cell?.raw ?? "").trim();
                const isHeader = rIdx === 0;
                const display = val || (!hasAnyCell && isHeader ? fallbackHeaders[cIdx]! : "");
                return (
                  <div
                    key={`${rIdx}-${cIdx}`}
                    className={cn(
                      "tp-tabular flex items-center truncate px-2",
                      cell?.align === "right" && "justify-end",
                      cell?.align === "center" && "justify-center",
                    )}
                    style={{
                      fontSize: 9.5,
                      fontWeight: isHeader || cell?.bold ? 600 : 450,
                      color: isHeader ? "var(--ink-primary)" : val ? "var(--ink-secondary)" : "var(--ink-muted)",
                      background: isHeader ? "var(--bg-subtle)" : "transparent",
                      borderRight: cIdx < 3 ? "0.5px solid var(--edge-hairline)" : undefined,
                      borderBottom: rIdx < 3 ? "0.5px solid var(--edge-hairline)" : undefined,
                    }}
                  >
                    <span className="truncate">{display}</span>
                  </div>
                );
              }),
            )}
          </div>
        </div>
      </div>
    );
  }

  if (doc.kind === "slide") {
    const firstSlide = doc.slides?.[0];
    const parsedLines = parseDocPreviewLines(doc.content, 4);
    const slideTitle = firstSlide?.title?.trim() || parsedLines[0]?.text || doc.title;
    const bullets =
      firstSlide?.bullets?.filter((b) => b.trim().length > 0).slice(0, 3) ??
      parsedLines.slice(1, 4).map((l) => l.text);
    const slideCount = doc.slides?.length ?? 0;

    return (
      <div className="flex h-full w-full items-center justify-center p-3">
        <div
          className="flex h-full w-full flex-col justify-between rounded-[10px] px-3.5 py-2.5"
          style={{
            background: "var(--bg-elevated)",
            border: "0.5px solid var(--edge-hairline)",
            boxShadow: "var(--shadow-xs)",
          }}
        >
          <div className="min-w-0">
            <div className="flex items-center justify-between gap-2">
              <div className="truncate" style={{ fontSize: 11, fontWeight: 600, color: "var(--ink-primary)" }}>
                {slideTitle}
              </div>
              {slideCount > 0 ? (
                <span className="tp-tabular shrink-0" style={{ fontSize: 9.5, color: "var(--ink-muted)" }}>
                  1/{slideCount}
                </span>
              ) : null}
            </div>
            {firstSlide?.subtitle ? (
              <div className="mt-0.5 truncate" style={{ fontSize: 9.5, color: "var(--ink-tertiary)" }}>
                {firstSlide.subtitle}
              </div>
            ) : null}
            <div className="mt-2 flex flex-col gap-1">
              {bullets.length > 0 ? (
                bullets.map((b, idx) => (
                  <div key={idx} className="flex items-center gap-1.5 truncate" style={{ fontSize: 10, color: "var(--ink-secondary)" }}>
                    <span className="h-1 w-1 shrink-0 rounded-full" style={{ background: "var(--ink-tertiary)" }} />
                    <span className="truncate">{b}</span>
                  </div>
                ))
              ) : (
                <div style={{ fontSize: 10, color: "var(--ink-muted)" }}>点击编辑演示文稿页面</div>
              )}
            </div>
          </div>
          <div className="h-[2px] w-8 rounded-full" style={{ background: "var(--edge-strong)" }} />
        </div>
      </div>
    );
  }

  if (doc.kind === "board" || doc.kind === "design") {
    const nodes = (doc.boardNodes ?? []).slice(0, 4);
    const parsedFallback = parseDocPreviewLines(doc.content, 3);
    const items =
      nodes.length > 0
        ? nodes.map((n) => ({ id: n.id, label: n.label, sub: n.sublabel, pill: n.kind === "pill" }))
        : parsedFallback.length > 0
          ? parsedFallback.map((l, idx) => ({ id: String(idx), label: l.text, sub: undefined, pill: idx === 0 }))
          : [
              { id: "n1", label: doc.title || "核心节点", sub: "流程起点", pill: true },
              { id: "n2", label: "协同模块", sub: undefined, pill: false },
              { id: "n3", label: "输出产物", sub: undefined, pill: false },
            ];

    return (
      <div
        className="relative flex h-full w-full flex-col justify-center gap-2 p-3.5"
        style={{
          backgroundImage: "radial-gradient(var(--edge-strong) 0.75px, transparent 0.75px)",
          backgroundSize: "10px 10px",
        }}
      >
        <div className="flex flex-wrap items-center gap-1.5">
          {items.map((node, idx) => (
            <div key={node.id} className="flex items-center gap-1.5 max-w-full">
              <div
                className={cn("max-w-[132px] truncate px-2.5 py-1.5", node.pill ? "rounded-full" : "rounded-[8px]")}
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-strong)",
                  boxShadow: "var(--shadow-xs)",
                }}
              >
                <div className="truncate" style={{ fontSize: 10, fontWeight: 550, color: "var(--ink-primary)" }}>
                  {node.label}
                </div>
                {node.sub ? (
                  <div className="truncate" style={{ fontSize: 9, color: "var(--ink-tertiary)" }}>
                    {node.sub}
                  </div>
                ) : null}
              </div>
              {idx < items.length - 1 ? (
                <span className="h-[1px] w-2.5 shrink-0" style={{ background: "var(--edge-strong)" }} />
              ) : null}
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (doc.kind === "code") {
    const codeLines = parseCodePreviewLines(doc.content, 6);
    return (
      <div className="flex h-full w-full flex-col px-3 pt-3">
        <div
          className="relative flex h-full w-full flex-col overflow-hidden rounded-t-[10px] px-3 pt-2.5 pb-2"
          style={{
            background: "var(--bg-elevated)",
            border: "0.5px solid var(--edge-hairline)",
            borderBottom: 0,
            boxShadow: "var(--shadow-xs)",
          }}
        >
          {codeLines.length > 0 ? (
            <div className="flex flex-col gap-[3px]">
              {codeLines.map((line, idx) => (
                <div key={idx} className="font-mono-code flex items-baseline gap-2 truncate" style={{ lineHeight: 1.35 }}>
                  <span className="tp-tabular w-3 shrink-0 text-right select-none" style={{ fontSize: 9, color: "var(--ink-muted)" }}>
                    {idx + 1}
                  </span>
                  <span
                    className="truncate"
                    style={{
                      fontSize: idx === 0 ? 11 : 10.5,
                      fontWeight: idx === 0 ? 550 : 400,
                      color: idx === 0 ? "var(--ink-primary)" : "var(--ink-secondary)",
                    }}
                  >
                    {line}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <div className="flex h-full flex-col justify-center gap-1.5">
              <div className="font-mono-code" style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>
                // 空白代码文件
              </div>
              <div className="h-1.5 w-2/3 rounded-full" style={{ background: "var(--bg-subtle)" }} />
              <div className="h-1.5 w-1/2 rounded-full" style={{ background: "var(--bg-subtle)" }} />
            </div>
          )}
          <div
            className="pointer-events-none absolute inset-x-0 bottom-0 h-7"
            style={{ background: "linear-gradient(to bottom, transparent, var(--bg-elevated))" }}
          />
        </div>
      </div>
    );
  }

  // Default: "doc"
  const lines = parseDocPreviewLines(doc.content, 6);
  return (
    <div className="flex h-full w-full flex-col px-3 pt-3">
      <div
        className="relative flex h-full w-full flex-col overflow-hidden rounded-t-[10px] px-3.5 pt-3 pb-2"
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-hairline)",
          borderBottom: 0,
          boxShadow: "var(--shadow-xs)",
        }}
      >
        {lines.length > 0 ? (
          <div className="flex flex-col gap-[3.5px]">
            {lines.map((line, idx) => (
              <div
                key={idx}
                className="flex items-center gap-1.5 truncate"
                style={{
                  fontSize: line.isHeading ? 11 : 10.5,
                  fontWeight: line.isHeading ? 600 : 430,
                  color: line.isHeading ? "var(--ink-primary)" : "var(--ink-secondary)",
                  lineHeight: 1.4,
                }}
              >
                {line.isBullet ? (
                  <span className="h-1 w-1 shrink-0 rounded-full" style={{ background: "var(--ink-tertiary)" }} />
                ) : null}
                <span className="truncate">{line.text}</span>
              </div>
            ))}
          </div>
        ) : (
          <div className="flex h-full flex-col justify-center gap-2">
            <div style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>空白文档 · 点击开始撰写</div>
            <div className="h-1.5 w-3/4 rounded-full" style={{ background: "var(--bg-subtle)" }} />
            <div className="h-1.5 w-1/2 rounded-full" style={{ background: "var(--bg-subtle)" }} />
          </div>
        )}
        <div
          className="pointer-events-none absolute inset-x-0 bottom-0 h-7"
          style={{ background: "linear-gradient(to bottom, transparent, var(--bg-elevated))" }}
        />
      </div>
    </div>
  );
}

function FolderThumbnail({ folder }: { folder: MountedFolder }) {
  const segments = folder.rootPath.split("/").filter(Boolean);
  const tail = segments.slice(-2).join("/");
  return (
    <div className="flex h-full w-full flex-col px-3 pt-3">
      <div
        className="flex h-full w-full flex-col justify-between overflow-hidden rounded-t-[10px] px-3.5 py-3"
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-hairline)",
          borderBottom: 0,
          boxShadow: "var(--shadow-xs)",
        }}
      >
        <div className="flex items-center gap-2">
          <FolderGit2 size={15} strokeWidth={1.6} style={{ color: "var(--ink-primary)" }} />
          <span className="font-mono-code truncate" style={{ fontSize: 11, fontWeight: 600, color: "var(--ink-primary)" }}>
            {folder.name}/
          </span>
        </div>
        <div className="flex flex-col gap-1 pl-1">
          <div className="font-mono-code truncate" style={{ fontSize: 10, color: "var(--ink-secondary)" }}>
            ├─ src/
          </div>
          <div className="font-mono-code truncate" style={{ fontSize: 10, color: "var(--ink-secondary)" }}>
            ├─ package.json
          </div>
          <div className="font-mono-code truncate" style={{ fontSize: 9.5, color: "var(--ink-tertiary)" }}>
            └─ ~/{tail}
          </div>
        </div>
      </div>
    </div>
  );
}

export function DocsCardWall({
  navFilter = { kind: "all" },
  onOpenDoc,
  onOpenFolder,
}: {
  navFilter?: DocsNavFilter;
  onOpenDoc: (doc: DocItem) => void;
  onOpenFolder: (folder: MountedFolder) => void;
}) {
  const { snapshot, refreshSnapshot } = useAppState();
  const [query, setQuery] = useState("");
  const [mountModal, setMountModal] = useState(false);
  const [mountName, setMountName] = useState("");
  const [mountPath, setMountPath] = useState("");
  const [mountError, setMountError] = useState<string | null>(null);
  const [mounting, setMounting] = useState(false);
  const [wallError, setWallError] = useState<string | null>(null);
  const localNodeId =
    snapshot.me.irohNodeId ?? (snapshot.me as typeof snapshot.me & { nodeId?: string | null }).nodeId ?? null;

  const activeProject =
    navFilter.kind === "project"
      ? snapshot.projects.find((p) => p.id === navFilter.projectId) ?? null
      : null;

  const q = query.trim().toLowerCase();
  const docs = snapshot.docs
    .filter((d) => {
      if (navFilter.kind === "private" && d.visibility !== "private") return false;
      if (navFilter.kind === "shared" && d.visibility !== "shared") return false;
      if (navFilter.kind === "project" && d.projectId !== navFilter.projectId) return false;
      return !q || d.title.toLowerCase().includes(q) || d.content.toLowerCase().includes(q);
    })
    .sort((a, b) => b.updatedAt - a.updatedAt);

  const folders =
    navFilter.kind === "all"
      ? snapshot.mountedFolders.filter((f) => !q || f.name.toLowerCase().includes(q) || f.rootPath.toLowerCase().includes(q))
      : navFilter.kind === "project"
        ? snapshot.mountedFolders.filter(
            (f) => f.projectId === navFilter.projectId && (!q || f.name.toLowerCase().includes(q) || f.rootPath.toLowerCase().includes(q)),
          )
        : [];

  const handleMountFolder = async () => {
    setWallError(null);
    setMountError(null);
    const picker = window.threePace?.pickFolder;
    if (typeof picker === "function") {
      try {
        const picked = await picker();
        if (!picked) return;
        const normalized = picked.trim().replace(/\/+$/, "");
        if (!normalized) return;
        const name = normalized.split("/").filter(Boolean).pop() || normalized;
        const ok = await desktopApi.mountFolder({
          rootPath: normalized,
          name,
          projectId: navFilter.kind === "project" ? navFilter.projectId : null,
        });
        if (!ok) {
          setWallError(`挂载文件夹「${name}」失败，请检查路径权限或服务连接`);
          return;
        }
        await refreshSnapshot();
        return;
      } catch {
        // Fallback to manual path input modal
      }
    }
    setMountModal(true);
  };

  const handleDeleteDocCard = async (doc: DocItem) => {
    if (!window.confirm(`确定删除文档「${doc.title}」吗？此操作无法撤销。`)) return;
    setWallError(null);
    try {
      const res = await fetch(`${API_ORIGIN}/api/docs/${encodeURIComponent(doc.id)}`, { method: "DELETE" });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        setWallError(data?.error ?? `删除文档失败 (HTTP ${res.status})`);
        return;
      }
      await refreshSnapshot();
    } catch {
      setWallError("删除文档失败，无法连接本机服务");
    }
  };

  const handleUnmountFolderCard = async (folder: MountedFolder) => {
    if (!window.confirm(`确定取消挂载「${folder.name}」吗？（不会删除磁盘上的本地文件）`)) return;
    setWallError(null);
    const res = await desktopApi.unmountFolder(folder.id);
    if (!res.ok) {
      setWallError(res.error ?? "取消挂载失败，请稍后重试");
      return;
    }
    await refreshSnapshot();
  };

  const handleQuickCreate = async (kind: DocKind) => {
    const label = KIND_LABEL[kind];
    const created = await desktopApi.createDoc({
      title: `未命名${label}`,
      kind,
      projectId: navFilter.kind === "project" ? navFilter.projectId : null,
      visibility: "private",
    });
    await refreshSnapshot();
    if (created) {
      onOpenDoc(created);
    }
  };

  const headerTitle =
    navFilter.kind === "private"
      ? "我的文档"
      : navFilter.kind === "shared"
        ? "共享给我"
        : navFilter.kind === "project"
          ? activeProject?.name ?? "项目文档"
          : "全部文档";

  const headerSubtitle =
    navFilter.kind === "private"
      ? "仅自己可见的私有文档、表格、白板与幻灯片。"
      : navFilter.kind === "shared"
        ? "已与项目或好友共享的协作文档。"
        : navFilter.kind === "project"
          ? activeProject?.description || "该项目下的共享文档、表格与挂载代码目录。"
          : "所有文档、表格、白板、幻灯片和挂载的本地代码目录都在这里，点开即可编辑或召唤 AI 协同。";

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col overflow-hidden" style={{ background: "var(--bg-canvas)" }}>
      <header className="app-drag-region shrink-0 px-8 pt-6 pb-4" style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}>
        <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex min-w-0 items-center gap-3">
              {activeProject ? <ProjectLogo project={activeProject} size={36} /> : null}
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h1 className="tp-title truncate" style={{ fontSize: 21, fontWeight: 600, lineHeight: 1.2 }}>
                    {headerTitle}
                  </h1>
                  <span className="tp-tabular" style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                    {docs.length + folders.length}
                  </span>
                </div>
                <p className="mt-1 truncate" style={{ fontSize: 12.5, color: "var(--ink-tertiary)", margin: 0 }}>
                  {headerSubtitle}
                </p>
              </div>
            </div>

            <div className="app-no-drag flex shrink-0 items-center gap-2">
              <div
                className="flex h-[30px] w-[204px] items-center gap-2 rounded-full px-3"
                style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}
              >
                <Search size={13} style={{ color: "var(--ink-tertiary)" }} />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索文档…"
                  className="min-w-0 flex-1 bg-transparent outline-none"
                  style={{ fontSize: 12.5, color: "var(--ink-primary)" }}
                />
              </div>
              <Button size="sm" variant="secondary" onClick={() => void handleQuickCreate("sheet")}>
                <Table2 size={14} /> 新建表格
              </Button>
              <Button size="sm" variant="secondary" onClick={() => void handleMountFolder()}>
                <FolderGit2 size={14} /> 挂载代码
              </Button>
              <Button size="sm" variant="primary" onClick={() => void handleQuickCreate("doc")}>
                <Plus size={14} /> 新建文档
              </Button>
            </div>
          </div>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto px-8 pt-3 pb-12">
        <div className="mx-auto w-full max-w-[1040px]">
          {wallError ? (
            <div
              className="mb-3 flex items-center justify-between gap-2 rounded-[10px] px-3 py-2"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
                fontSize: 12,
                color: "var(--status-danger)",
              }}
            >
              <span>{wallError}</span>
              <button type="button" onClick={() => setWallError(null)} className="border-0 bg-transparent p-0 cursor-pointer">
                <X size={13} />
              </button>
            </div>
          ) : null}
          {docs.length === 0 && folders.length === 0 ? (
            <EmptyState
              icon={<FileText size={24} strokeWidth={1.6} />}
              title="还没有文档或代码目录"
              body="新建一份文档或表格，或者把本地代码目录挂进来，随时在右侧召唤群聊或 Bot 一起改。"
              action={
                <Button size="sm" variant="primary" onClick={() => void handleQuickCreate("doc")}>
                  <Plus size={14} /> 新建第一份文档
                </Button>
              }
            />
          ) : (
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
            {docs.map((doc) => {
              const Icon = KIND_ICON[doc.kind] ?? FileText;
              const proj = snapshot.projects.find((p) => p.id === doc.projectId);
              const isRemoteDoc = isDocSharedWithMe(doc, localNodeId);
              return (
                <div
                  key={doc.id}
                  onClick={() => onOpenDoc(doc)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onOpenDoc(doc);
                    }
                  }}
                  className="group tp-press relative flex flex-col overflow-hidden rounded-[18px] text-left transition-shadow hover:shadow-[var(--shadow-float)] cursor-pointer"
                  style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
                >
                  {!isRemoteDoc ? (
                    <button
                      type="button"
                      aria-label={`删除文档 ${doc.title}`}
                      title="删除文档"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDeleteDocCard(doc);
                      }}
                      className="absolute top-2.5 right-2.5 z-10 hidden h-6 w-6 items-center justify-center rounded-full border-0 transition-opacity group-hover:inline-flex cursor-pointer"
                      style={{
                        background: "var(--bg-elevated)",
                        border: "0.5px solid var(--edge-hairline)",
                        color: "var(--ink-secondary)",
                        boxShadow: "var(--shadow-xs)",
                      }}
                    >
                      <Trash2 size={11.5} />
                    </button>
                  ) : null}
                  <div
                    className="relative flex h-[144px] w-full overflow-hidden"
                    style={{ background: "var(--bg-subtle)", borderBottom: "0.5px solid var(--edge-hairline)" }}
                  >
                    <DocThumbnail doc={doc} />
                    <span
                      className="pointer-events-none absolute right-2.5 bottom-2 inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                      style={{
                        background: "var(--bg-elevated)",
                        border: "0.5px solid var(--edge-hairline)",
                        boxShadow: "var(--shadow-xs)",
                        fontSize: 10.5,
                        fontWeight: 500,
                        color: "var(--ink-secondary)",
                      }}
                    >
                      <Icon size={10.5} strokeWidth={1.7} />
                      {KIND_LABEL[doc.kind]}
                    </span>
                  </div>
                  <div className="flex flex-col gap-1.5 px-4 py-3">
                    <div className="truncate" style={{ fontSize: 13.5, fontWeight: 600, color: "var(--ink-primary)" }}>
                      {doc.title}
                    </div>
                    <div className="flex items-center gap-1.5" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                      <span className="inline-flex items-center gap-1 truncate">
                        {doc.visibility === "shared" ? <Globe size={11} /> : <Lock size={11} />}
                        {proj ? proj.name : doc.visibility === "shared" ? "已共享" : "私有"}
                      </span>
                      <span>·</span>
                      <span className="tp-tabular shrink-0">{fmtTime(doc.updatedAt)}</span>
                    </div>
                  </div>
                </div>
              );
            })}

            {folders.map((folder) => (
              <div
                key={folder.id}
                onClick={() => onOpenFolder(folder)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onOpenFolder(folder);
                  }
                }}
                className="group tp-press relative flex flex-col overflow-hidden rounded-[18px] text-left transition-shadow hover:shadow-[var(--shadow-float)] cursor-pointer"
                style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
              >
                <button
                  type="button"
                  aria-label={`取消挂载 ${folder.name}`}
                  title="取消挂载"
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleUnmountFolderCard(folder);
                  }}
                  className="absolute top-2.5 right-2.5 z-10 hidden h-6 w-6 items-center justify-center rounded-full border-0 transition-opacity group-hover:inline-flex cursor-pointer"
                  style={{
                    background: "var(--bg-elevated)",
                    border: "0.5px solid var(--edge-hairline)",
                    color: "var(--ink-secondary)",
                    boxShadow: "var(--shadow-xs)",
                  }}
                >
                  <X size={11.5} />
                </button>
                <div
                  className="relative flex h-[144px] w-full overflow-hidden"
                  style={{ background: "var(--bg-subtle)", borderBottom: "0.5px solid var(--edge-hairline)" }}
                >
                  <FolderThumbnail folder={folder} />
                  <span
                    className="pointer-events-none absolute right-2.5 bottom-2 inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                    style={{
                      background: "var(--bg-elevated)",
                      border: "0.5px solid var(--edge-hairline)",
                      boxShadow: "var(--shadow-xs)",
                      fontSize: 10.5,
                      fontWeight: 500,
                      color: "var(--ink-secondary)",
                    }}
                  >
                    <FolderGit2 size={10.5} strokeWidth={1.7} />
                    本地代码
                  </span>
                </div>
                <div className="flex flex-col gap-1.5 px-4 py-3">
                  <div className="truncate" style={{ fontSize: 13.5, fontWeight: 600, color: "var(--ink-primary)" }}>
                    {folder.name}
                  </div>
                  <div className="font-mono-code truncate" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                    {folder.rootPath}
                  </div>
                </div>
              </div>
            ))}
          </div>
          )}
        </div>
      </div>

      <Modal
        open={mountModal}
        onClose={() => {
          setMountModal(false);
          setMountError(null);
        }}
        title="挂载本地文件夹"
        subtitle="当前环境不支持系统目录选择器，请手动填写本地绝对路径。"
        footer={
          <>
            <Button
              variant="ghost"
              disabled={mounting}
              onClick={() => {
                setMountModal(false);
                setMountError(null);
              }}
            >
              取消
            </Button>
            <Button
              variant="primary"
              disabled={mounting || !mountPath.trim()}
              onClick={async () => {
                const trimmedPath = mountPath.trim().replace(/\/+$/, "");
                if (!trimmedPath || mounting) return;
                setMounting(true);
                setMountError(null);
                try {
                  const ok = await desktopApi.mountFolder({
                    name: mountName.trim() || trimmedPath.split("/").filter(Boolean).pop() || "repo",
                    rootPath: trimmedPath,
                    projectId: navFilter.kind === "project" ? navFilter.projectId : null,
                  });
                  if (!ok) {
                    setMountError("挂载失败，请确认路径存在且本机服务正常运行");
                    return;
                  }
                  await refreshSnapshot();
                  setMountName("");
                  setMountPath("");
                  setMountModal(false);
                } finally {
                  setMounting(false);
                }
              }}
            >
              {mounting ? "挂载中…" : "挂载"}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <input
            type="text"
            value={mountName}
            onChange={(e) => setMountName(e.target.value)}
            placeholder="显示名称（选填）"
            className="tp-input w-full"
          />
          <input
            type="text"
            value={mountPath}
            onChange={(e) => setMountPath(e.target.value)}
            placeholder="/Users/yourname/project"
            className="tp-input font-mono-code w-full"
          />
          {mountError ? (
            <div style={{ fontSize: 12, color: "var(--status-danger)" }}>{mountError}</div>
          ) : null}
        </div>
      </Modal>
    </div>
  );
}
