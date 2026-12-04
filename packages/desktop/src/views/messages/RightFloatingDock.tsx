import type {
  ArtifactItem,
  Bot,
  DocItem,
  GroupSharedScreenState,
  ReviewDiffItem,
  RoutineItem,
  SharedScreenKind,
  SubagentRun,
  TaskLineItem,
} from "@3pace/shared";
import { BotAvatar, GroupAvatar, cn } from "@3pace/ui";
import {
  AlertCircle,
  ArrowLeft,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Clock,
  Compass,
  FileCode2,
  FileSpreadsheet,
  FileText,
  ListChecks,
  Loader2,
  Lock,
  Maximize2,
  Monitor,
  PanelRight,
  PictureInPicture2,
  Play,
  RotateCcw,
  Settings,
  Square,
  Terminal,
  Users,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { ThreadFace } from "../../components/ThreadFace.tsx";
import { desktopApi } from "../../lib/api.ts";
import { Markdown } from "../../lib/markdown.tsx";
import { useAppState } from "../../state/AppStateContext.tsx";
import { DockMembersTab, DockSettingsTab } from "./DockTaskAndLive.tsx";
import { stripMarkdownFileLinks } from "./LiveTaskCard.tsx";
import { formatModelLabel } from "./modelHelpers.ts";
import {
  SHARED_SCREEN_OPTIONS,
  SharedScreenSurface,
  type ScreenDisplayMode,
} from "./SharedScreenSurface.tsx";

export type DockSection = "screen" | "files" | "members" | "settings" | "tasks" | "terminal";

export interface InlineFileItem {
  key: string;
  category: "norm" | "doc" | "artifact";
  title: string;
  subtitle: string;
  kind: "markdown" | "code" | "sheet" | "diff" | "artifact";
  content: string;
  doc?: DocItem;
  artifact?: ArtifactItem;
  diff?: ReviewDiffItem;
  isPrivate?: boolean;
  isDesign?: boolean;
}

const DOCK_BUTTONS: ReadonlyArray<{
  id: DockSection;
  label: string;
  Icon: typeof Monitor;
}> = [
  { id: "screen", label: "屏幕", Icon: Monitor },
  { id: "files", label: "文件", Icon: FileText },
  { id: "members", label: "成员", Icon: Users },
  { id: "settings", label: "设置", Icon: Settings },
  { id: "tasks", label: "任务", Icon: ListChecks },
  { id: "terminal", label: "终端", Icon: Terminal },
];

type TaskSubTab = "active" | "routines" | "done";
type FileFilter = "all" | "norm" | "doc" | "artifact";

type SubagentRunWithMeta = SubagentRun & {
  model?: string;
  engine?: string;
  workerSessionId?: string;
  isWorker?: boolean;
  output?: string;
};

function clampPct(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function formatRelativeTime(ts?: number | null): string {
  if (!ts || !Number.isFinite(ts)) return "";
  const diffMs = Math.max(0, Date.now() - ts);
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 1) return "刚刚";
  if (diffMin < 60) return `${diffMin}分钟前`;
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function TaskBotBadge({ bot, status }: { bot?: Bot; status: TaskLineItem["status"] }) {
  const dotColor =
    status === "running"
      ? "var(--status-online)"
      : status === "waiting_user"
        ? "var(--status-warning)"
        : status === "done"
          ? "var(--status-online)"
          : "var(--status-danger)";

  return (
    <span className="relative inline-flex h-[22px] w-[22px] shrink-0 items-center justify-center">
      <BotAvatar bot={bot} size={20} bleed={false} />
      <span
        className={cn(
          "absolute -right-[1px] -bottom-[1px] h-[6.5px] w-[6.5px] rounded-full ring-[1.5px] ring-[var(--bg-elevated)]",
          status === "running" && "animate-pulse",
        )}
        style={{ background: dotColor }}
      />
    </span>
  );
}

function CompactStepIcon({ status }: { status: TaskLineItem["steps"][number]["status"] }) {
  if (status === "done") {
    return (
      <CheckCircle2
        size={11}
        strokeWidth={1.9}
        className="shrink-0"
        style={{ color: "var(--status-online)" }}
      />
    );
  }
  if (status === "running") {
    return (
      <Loader2
        size={11}
        strokeWidth={2}
        className="shrink-0 animate-spin"
        style={{ color: "var(--ink-primary)" }}
      />
    );
  }
  if (status === "blocked") {
    return (
      <AlertCircle
        size={11}
        strokeWidth={1.9}
        className="shrink-0"
        style={{ color: "var(--status-warning)" }}
      />
    );
  }
  return (
    <Circle
      size={10.5}
      strokeWidth={1.7}
      className="shrink-0"
      style={{ color: "var(--ink-muted)" }}
    />
  );
}

function RoutineStatusDot({ status }: { status?: RoutineItem["lastStatus"] }) {
  const color =
    status === "ok"
      ? "var(--status-online)"
      : status === "blocked_auth"
        ? "var(--status-warning)"
        : status === "failed"
          ? "var(--status-danger)"
          : "var(--ink-muted)";
  return (
    <span
      className="h-1.5 w-1.5 shrink-0 rounded-full"
      style={{ background: color, opacity: status ? 1 : 0.45 }}
    />
  );
}

/* -------------------------------------------------------------------------- */
/* Inline File Preview Renderer (shared between inline dock & full sidebar)   */
/* -------------------------------------------------------------------------- */

function FileContentPreview({ item, compact }: { item: InlineFileItem; compact?: boolean }) {
  if (item.kind === "sheet" && item.doc?.sheets && item.doc.sheets.length > 0) {
    const sheet = item.doc.sheets[0]!;
    const rows = sheet.rows.slice(0, compact ? 14 : 60);
    const colCount = Math.max(3, ...rows.map((r) => r.length));
    return (
      <div className="h-full w-full overflow-auto">
        <table className="w-full border-collapse text-left text-[11px]">
          <tbody>
            {rows.map((row, rIdx) => (
              <tr key={rIdx}>
                {Array.from({ length: colCount }, (_, cIdx) => {
                  const cell = row[cIdx] ?? { raw: "" };
                  return (
                    <td
                      key={cIdx}
                      className="max-w-[140px] truncate px-2 py-1"
                      style={{
                        borderRight: "0.5px solid var(--edge-hairline)",
                        borderBottom: "0.5px solid var(--edge-hairline)",
                        background: rIdx === 0 ? "var(--bg-subtle)" : "transparent",
                        fontWeight: rIdx === 0 || cell.bold ? 500 : 400,
                        color: "var(--ink-primary)",
                      }}
                    >
                      {cell.raw}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  if (item.kind === "code" || item.kind === "diff") {
    return (
      <pre
        className="font-mono-code m-0 whitespace-pre-wrap break-words text-[11px] leading-[1.55] text-[var(--ink-primary)]"
      >
        {item.content || "// 空文件"}
      </pre>
    );
  }

  if (!item.content.trim()) {
    return (
      <div className="py-6 text-center text-[11.5px] text-[var(--ink-muted)]">
        暂无内容
      </div>
    );
  }

  return (
    <div className={cn("text-[var(--ink-primary)]", compact ? "text-[11.5px] leading-[1.55]" : "text-[12.5px] leading-[1.65]")}>
      <Markdown text={item.content} />
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Standalone File Preview Right Sidebar (NO tabs, NO extra chrome)           */
/* -------------------------------------------------------------------------- */

export function StandaloneFileSidebar({
  item,
  onClose,
}: {
  item: InlineFileItem;
  onClose: () => void;
}) {
  return (
    <div
      className="flex h-full w-full flex-col overflow-hidden"
      style={{ background: "var(--bg-canvas)", color: "var(--ink-primary)" }}
    >
      <div
        className="flex h-[42px] shrink-0 items-center justify-between gap-2 px-3.5"
        style={{
          background: "var(--bg-panel)",
          borderBottom: "0.5px solid var(--edge-hairline)",
        }}
      >
        <div className="flex min-w-0 items-center gap-2">
          <FileText size={13.5} strokeWidth={1.75} className="shrink-0 text-[var(--ink-secondary)]" />
          <span className="truncate text-[13px] font-medium text-[var(--ink-primary)]">
            {item.title}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          title="收起预览"
          aria-label="收起预览"
          className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-[var(--ink-tertiary)] outline-none transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
        >
          <X size={14} strokeWidth={1.8} />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3.5">
        <FileContentPreview item={item} compact={false} />
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Inline Terminal Panel (ONLY 重置 button — NO fullscreen/sidebar buttons)    */
/* -------------------------------------------------------------------------- */

function InlineTerminalPanel({ threadId }: { threadId: string }) {
  const { snapshot, refreshSnapshot } = useAppState();
  const [cmdInput, setCmdInput] = useState("");
  const [runningCmd, setRunningCmd] = useState(false);
  const [resetEpoch, setResetEpoch] = useState(0);
  const [localLines, setLocalLines] = useState<string[]>([]);
  const logViewportRef = useRef<HTMLPreElement | null>(null);

  const orderedProcesses = useMemo(() => {
    return [...snapshot.processes]
      .filter((p) => p.startedAt >= resetEpoch)
      .sort((a, b) => {
        const aMatch = a.threadId === threadId ? 1 : 0;
        const bMatch = b.threadId === threadId ? 1 : 0;
        if (aMatch !== bMatch) return bMatch - aMatch;
        const aRun = a.status === "running" ? 1 : 0;
        const bRun = b.status === "running" ? 1 : 0;
        if (aRun !== bRun) return bRun - aRun;
        return b.startedAt - a.startedAt;
      });
  }, [snapshot.processes, threadId, resetEpoch]);

  const activeProc = orderedProcesses[0];

  const outputText = useMemo(() => {
    const parts: string[] = [];
    if (activeProc) {
      parts.push(`$ ${activeProc.command}`);
      if (activeProc.logs.length > 0) {
        parts.push(...activeProc.logs.slice(-80));
      } else {
        parts.push("(等待输出…)");
      }
    }
    if (localLines.length > 0) {
      parts.push(...localLines);
    }
    return parts.join("\n");
  }, [activeProc, localLines]);

  useEffect(() => {
    const el = logViewportRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [outputText]);

  const handleExec = async () => {
    const cmd = cmdInput.trim();
    if (!cmd || runningCmd) return;
    setCmdInput("");
    setRunningCmd(true);
    try {
      await desktopApi.execProcess({ command: cmd, threadId, title: cmd });
      await refreshSnapshot();
    } catch {
      setLocalLines((prev) => [...prev, `$ ${cmd}`, "命令执行失败"]);
    } finally {
      setRunningCmd(false);
    }
  };

  const handleReset = () => {
    setResetEpoch(Date.now());
    setLocalLines([]);
    setCmdInput("");
  };

  return (
    <div className="flex flex-col gap-2 px-2.5 pb-2.5 pt-2">
      {/* Header with ONLY 重置 button */}
      <div className="flex items-center justify-between gap-2 px-0.5">
        <span className="flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--ink-secondary)]">
          <Terminal size={12.5} strokeWidth={1.75} className="text-[var(--ink-tertiary)]" />
          <span>终端</span>
          {activeProc?.status === "running" ? (
            <span
              className="h-1.5 w-1.5 rounded-full animate-pulse"
              style={{ background: "var(--status-online)" }}
            />
          ) : null}
        </span>
        <button
          type="button"
          onClick={handleReset}
          className="tp-press inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-[6px] px-2 text-[11px] font-normal text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
          style={{
            background: "var(--bg-subtle)",
            border: "0.5px solid var(--edge-hairline)",
          }}
        >
          <RotateCcw size={10.5} />
          <span>重置</span>
        </button>
      </div>

      {/* Console Log Viewport */}
      <pre
        ref={logViewportRef}
        className="font-mono-code m-0 h-[210px] w-full overflow-y-auto rounded-[10px] p-2.5 text-[10.5px] leading-[1.55] whitespace-pre-wrap break-words"
        style={{
          background: "#141416",
          color: "#dcdce0",
          border: "0.5px solid var(--edge-strong)",
        }}
      >
        {outputText || "$ 就绪 · 输入命令并回车运行"}
      </pre>

      {/* Command Input Bar */}
      <div
        className="flex items-center gap-1.5 rounded-[9px] px-2.5 py-1.5"
        style={{
          background: "var(--bg-canvas)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        <span className="font-mono-code shrink-0 text-[11.5px] text-[var(--ink-muted)]">$</span>
        <input
          type="text"
          value={cmdInput}
          onChange={(e) => setCmdInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void handleExec();
          }}
          placeholder="输入命令并回车…"
          className="font-mono-code min-w-0 flex-1 bg-transparent text-[11.5px] text-[var(--ink-primary)] outline-none"
        />
        <button
          type="button"
          disabled={!cmdInput.trim() || runningCmd}
          onClick={() => void handleExec()}
          className="tp-press inline-flex h-[22px] shrink-0 cursor-pointer items-center gap-1 rounded-[6px] border-0 px-2 text-[10.5px] font-medium transition-opacity disabled:opacity-40"
          style={{
            background: "var(--ink-primary)",
            color: "var(--bg-canvas)",
          }}
        >
          <Play size={9.5} />
          <span>运行</span>
        </button>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Inline Files Panel (List -> Inline Preview -> 全屏 Standalone Sidebar)     */
/* -------------------------------------------------------------------------- */

function InlineFilesPanel({
  threadId,
  groupId,
  projectId,
  focusedDocId,
  onExpandFileSidebar,
}: {
  threadId: string;
  groupId?: string;
  projectId?: string | null;
  focusedDocId?: string | null;
  onExpandFileSidebar: (item: InlineFileItem) => void;
}) {
  const { snapshot } = useAppState();
  const [filter, setFilter] = useState<FileFilter>("all");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);

  const thread = useMemo(
    () => snapshot.threads.find((t) => t.id === threadId),
    [snapshot.threads, threadId],
  );
  const group = useMemo(
    () => (groupId ? snapshot.groups.find((g) => g.id === groupId) : undefined),
    [groupId, snapshot.groups],
  );
  const project = useMemo(
    () => (projectId ? snapshot.projects.find((p) => p.id === projectId) : undefined),
    [projectId, snapshot.projects],
  );
  const dmBot = useMemo(
    () => (thread?.kind === "bot_dm" ? snapshot.bots.find((b) => b.id === thread.targetId) : undefined),
    [thread, snapshot.bots],
  );

  const allFiles = useMemo<InlineFileItem[]>(() => {
    const list: InlineFileItem[] = [];

    // 1. 项目记忆与规范
    if (project) {
      if (project.normDocs && project.normDocs.length > 0) {
        [...project.normDocs]
          .sort((a, b) => a.order - b.order)
          .forEach((nd, idx) => {
            const content =
              idx === 0 && !nd.content && project.sharedMarkdown
                ? project.sharedMarkdown
                : (nd.content ?? "");
            list.push({
              key: `norm:${nd.id}`,
              category: "norm",
              title: nd.title || nd.slot,
              subtitle: "项目记忆与规范",
              kind: "markdown",
              content,
              isDesign: (nd.slot || nd.title).includes("设计"),
            });
          });
      } else if (project.sharedMarkdown) {
        list.push({
          key: "norm:mem",
          category: "norm",
          title: "项目记忆",
          subtitle: project.name,
          kind: "markdown",
          content: project.sharedMarkdown,
        });
      }
    } else if (group?.normDocs && group.normDocs.length > 0) {
      [...group.normDocs]
        .sort((a, b) => a.order - b.order)
        .forEach((nd) => {
          list.push({
            key: `norm:${nd.id}`,
            category: "norm",
            title: nd.title || nd.slot,
            subtitle: "群规范",
            kind: "markdown",
            content: nd.content ?? "",
            isDesign: (nd.slot || nd.title).includes("设计"),
          });
        });
    } else if (dmBot && !dmBot.isRemoteFriendBot) {
      list.push(
        {
          key: "norm:bot_general",
          category: "norm",
          title: "通用记忆",
          subtitle: dmBot.name,
          kind: "markdown",
          content: dmBot.memoryGeneral ?? "",
        },
        {
          key: "norm:bot_private",
          category: "norm",
          title: "主人私密记忆",
          subtitle: dmBot.name,
          kind: "markdown",
          content: dmBot.memoryOwnerPrivate ?? "",
          isPrivate: true,
        },
      );
    }

    // 2. Doc 文档
    const docMap = new Map<string, DocItem>();
    const artDocIds = new Set(
      snapshot.artifacts
        .filter((a) => a.threadId === threadId && a.docId)
        .map((a) => a.docId as string),
    );
    for (const d of snapshot.docs) {
      if (
        (project && d.projectId === project.id) ||
        (group && d.groupId === group.id) ||
        (dmBot && d.createdByBotId === dmBot.id) ||
        artDocIds.has(d.id) ||
        (focusedDocId && d.id === focusedDocId)
      ) {
        docMap.set(d.id, d);
      }
    }
    const sortedDocs = [...docMap.values()].sort((a, b) => b.updatedAt - a.updatedAt);
    for (const d of sortedDocs) {
      list.push({
        key: `doc:${d.id}`,
        category: "doc",
        title: d.title,
        subtitle: `${d.kind === "sheet" ? "表格" : d.kind === "code" ? "代码" : "文档"} · ${formatRelativeTime(d.updatedAt)}`,
        kind: d.kind === "sheet" ? "sheet" : d.kind === "code" ? "code" : "markdown",
        content: d.content ?? "",
        doc: d,
      });
    }

    // 3. 文件与产物 (Artifacts & ReviewDiffs)
    const threadArtifacts = snapshot.artifacts.filter((a) => a.threadId === threadId);
    for (const art of threadArtifacts) {
      const linkedDoc = art.docId ? snapshot.docs.find((d) => d.id === art.docId) : undefined;
      list.push({
        key: `art:${art.id}`,
        category: "artifact",
        title: art.title,
        subtitle: `${art.createdByName} · ${art.kind.toUpperCase()}`,
        kind: art.kind === "sheet" ? "sheet" : art.kind === "code" ? "code" : "markdown",
        content: linkedDoc?.content ?? (art.localFilePath ? `本地路径：\`${art.localFilePath}\`` : ""),
        doc: linkedDoc,
        artifact: art,
      });
    }

    const threadDiffs = snapshot.reviewDiffs.filter(
      (d) => d.threadId === threadId || (d.docId && docMap.has(d.docId)),
    );
    for (const diff of threadDiffs) {
      list.push({
        key: `diff:${diff.id}`,
        category: "artifact",
        title: diff.targetTitle,
        subtitle: diff.status === "pending" ? "待审变更" : "已审变更",
        kind: "diff",
        content: diff.afterText ?? "",
        diff,
      });
    }

    return list;
  }, [project, group, dmBot, snapshot.docs, snapshot.artifacts, snapshot.reviewDiffs, threadId, focusedDocId]);

  useEffect(() => {
    if (focusedDocId) {
      const targetKey = `doc:${focusedDocId}`;
      if (allFiles.some((f) => f.key === targetKey)) {
        setSelectedKey(targetKey);
      }
    }
  }, [focusedDocId, allFiles]);

  useEffect(() => {
    setSelectedKey(null);
  }, [threadId]);

  const selectedItem = useMemo(
    () => (selectedKey ? allFiles.find((f) => f.key === selectedKey) ?? null : null),
    [allFiles, selectedKey],
  );

  const visibleFiles = useMemo(
    () => (filter === "all" ? allFiles : allFiles.filter((f) => f.category === filter)),
    [allFiles, filter],
  );

  if (selectedItem) {
    return (
      <div className="flex flex-col px-2.5 pb-2.5 pt-2">
        {/* Compact Preview Header: 返回列表 + filename + 全屏 */}
        <div
          className="mb-2 flex items-center justify-between gap-1.5 pb-2"
          style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
        >
          <button
            type="button"
            onClick={() => setSelectedKey(null)}
            className="inline-flex h-[24px] shrink-0 cursor-pointer items-center gap-1 rounded-[6px] border-0 bg-transparent px-1.5 text-[11px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
          >
            <ArrowLeft size={11.5} />
            <span>返回列表</span>
          </button>

          <span className="min-w-0 flex-1 truncate text-center text-[11.5px] font-medium text-[var(--ink-primary)]">
            {selectedItem.title}
          </span>

          <button
            type="button"
            onClick={() => onExpandFileSidebar(selectedItem)}
            className="tp-press inline-flex h-[24px] shrink-0 cursor-pointer items-center gap-1 rounded-[6px] px-2 text-[11px] font-medium text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
            style={{
              background: "var(--bg-subtle)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <Maximize2 size={10.5} />
            <span>全屏</span>
          </button>
        </div>

        {/* Inline Preview Body */}
        <div
          className="max-h-[42vh] overflow-y-auto rounded-[10px] p-2.5"
          style={{
            background: "var(--bg-canvas)",
            border: "0.5px solid var(--edge-hairline)",
          }}
        >
          <FileContentPreview item={selectedItem} compact />
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2 px-2.5 pb-2.5 pt-2">
      {/* Compact Filter Pills */}
      <div
        className="grid grid-cols-4 gap-0.5 rounded-full p-[3px]"
        style={{ background: "var(--bg-subtle)" }}
      >
        {(
          [
            { id: "all" as const, label: "全部" },
            { id: "norm" as const, label: "记忆规范" },
            { id: "doc" as const, label: "文档" },
            { id: "artifact" as const, label: "产物" },
          ]
        ).map((pill) => {
          const active = filter === pill.id;
          return (
            <button
              key={pill.id}
              type="button"
              onClick={() => setFilter(pill.id)}
              className={cn(
                "flex h-[22px] cursor-pointer items-center justify-center rounded-full border-0 px-1 text-[10.5px] outline-none transition-all",
                active
                  ? "bg-[var(--bg-elevated)] font-medium text-[var(--ink-primary)] shadow-[var(--shadow-xs)]"
                  : "bg-transparent font-normal text-[var(--ink-tertiary)] hover:text-[var(--ink-secondary)]",
              )}
            >
              {pill.label}
            </button>
          );
        })}
      </div>

      {/* File List */}
      <div className="flex max-h-[44vh] flex-col gap-1 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {visibleFiles.length === 0 ? (
          <div className="py-6 text-center text-[11.5px] text-[var(--ink-muted)]">
            暂无关联文件或文档
          </div>
        ) : (
          visibleFiles.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setSelectedKey(item.key)}
              className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[10px] border-0 bg-transparent px-2 py-2 text-left transition-colors hover:bg-[var(--bg-subtle)]"
            >
              <div className="flex min-w-0 items-center gap-2">
                {item.isPrivate ? (
                  <Lock size={13} className="shrink-0 text-[var(--ink-tertiary)]" />
                ) : item.isDesign ? (
                  <Compass size={13} className="shrink-0 text-[var(--ink-tertiary)]" />
                ) : item.category === "norm" ? (
                  <BookOpen size={13} className="shrink-0 text-[var(--ink-tertiary)]" />
                ) : item.kind === "sheet" ? (
                  <FileSpreadsheet size={13} className="shrink-0 text-[var(--ink-tertiary)]" />
                ) : item.kind === "code" || item.kind === "diff" ? (
                  <FileCode2 size={13} className="shrink-0 text-[var(--ink-tertiary)]" />
                ) : (
                  <FileText size={13} className="shrink-0 text-[var(--ink-tertiary)]" />
                )}
                <div className="min-w-0">
                  <div className="truncate text-[12px] font-medium text-[var(--ink-primary)]">
                    {item.title}
                  </div>
                  <div className="truncate text-[10.5px] text-[var(--ink-muted)]">
                    {item.subtitle}
                  </div>
                </div>
              </div>
              <ChevronRight size={12} className="shrink-0 text-[var(--ink-muted)]" />
            </button>
          ))
        )}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Inline Screen Panel (Viewport Box + 3 View-Mode Buttons + 5 Vertical Opts) */
/* -------------------------------------------------------------------------- */

function InlineScreenPanel({
  sharedScreen,
  memberBots,
  screenDisplayMode,
  onSelectScreenKind,
  onUpdateSharedScreen,
  onChangeDisplayMode,
}: {
  sharedScreen?: GroupSharedScreenState | null;
  memberBots: Bot[];
  screenDisplayMode: ScreenDisplayMode;
  onSelectScreenKind: (kind: SharedScreenKind | null) => void;
  onUpdateSharedScreen: (patch: {
    activeKind: SharedScreenKind | null;
    computerUseEnabled?: boolean;
    browserUrl?: string | null;
    miniAppId?: string | null;
  }) => void;
  onChangeDisplayMode: (mode: ScreenDisplayMode) => void;
}) {
  const activeKind = sharedScreen?.activeKind ?? null;
  const isPoppedOut = activeKind !== null && screenDisplayMode !== "dock";

  return (
    <div className="flex flex-col gap-2.5 px-2.5 pb-2.5 pt-2">
      {/* Top: Compact Screen Viewport Box (aspect-video / ~166px tall) */}
      <div
        className="relative aspect-video w-full overflow-hidden rounded-[11px]"
        style={{
          background: activeKind ? "var(--bg-canvas)" : "var(--bg-subtle)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        {!activeKind ? (
          <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 px-4 text-center select-none">
            <Monitor size={18} strokeWidth={1.5} className="text-[var(--ink-muted)] opacity-70" />
            <span className="text-[11px] font-normal text-[var(--ink-muted)]">
              未开启共享屏幕 · 请在下方选择
            </span>
          </div>
        ) : isPoppedOut ? (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center select-none">
            <span className="text-[11px] font-medium text-[var(--ink-secondary)]">
              {screenDisplayMode === "floating"
                ? "已在悬浮窗中打开"
                : screenDisplayMode === "sidebar"
                  ? "已在右侧栏中展开"
                  : "已在全屏中显示"}
            </span>
            <button
              type="button"
              onClick={() => onChangeDisplayMode("dock")}
              className="tp-press inline-flex h-[24px] cursor-pointer items-center gap-1 rounded-full px-2.5 text-[11px] font-medium text-[var(--ink-primary)]"
              style={{
                background: "var(--bg-elevated)",
                border: "0.5px solid var(--edge-strong)",
              }}
            >
              收回此处预览
            </button>
          </div>
        ) : (
          <SharedScreenSurface
            kind={activeKind}
            sharedScreen={sharedScreen}
            memberBots={memberBots}
            compact={true}
            onUpdateSharedScreen={onUpdateSharedScreen}
          />
        )}
      </div>

      {/* 3 Compact View-Mode Buttons + Subtle Close (when a screen is active) */}
      {activeKind ? (
        <div className="flex items-center justify-between gap-1">
          <div className="grid flex-1 grid-cols-3 gap-1">
            {(
              [
                { id: "floating" as const, label: "悬浮", Icon: PictureInPicture2 },
                { id: "sidebar" as const, label: "侧边栏", Icon: PanelRight },
                { id: "fullscreen" as const, label: "全屏", Icon: Maximize2 },
              ]
            ).map(({ id, label, Icon }) => {
              const active = screenDisplayMode === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => onChangeDisplayMode(active ? "dock" : id)}
                  className={cn(
                    "tp-press inline-flex h-[26px] cursor-pointer items-center justify-center gap-1 rounded-[7px] border-0 px-1.5 text-[11px] outline-none transition-colors",
                    active
                      ? "bg-[var(--ink-primary)] font-medium text-[var(--bg-canvas)]"
                      : "bg-[var(--bg-subtle)] font-normal text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]",
                  )}
                >
                  <Icon size={11} strokeWidth={1.75} />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
          <button
            type="button"
            onClick={() => onSelectScreenKind(null)}
            title="关闭共享屏幕"
            className="tp-press inline-flex h-[26px] shrink-0 cursor-pointer items-center justify-center rounded-[7px] border-0 px-2 text-[11px] font-normal text-[var(--ink-tertiary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
            style={{ background: "var(--bg-subtle)" }}
          >
            关闭
          </button>
        </div>
      ) : null}

      {/* Bottom: 5 Vertically Stacked Screen Options */}
      <div className="flex flex-col gap-1">
        {SHARED_SCREEN_OPTIONS.map((opt) => {
          const Icon = opt.Icon;
          const isActive = activeKind === opt.kind;
          return (
            <button
              key={opt.kind}
              type="button"
              onClick={() => onSelectScreenKind(isActive ? null : opt.kind)}
              className={cn(
                "tp-press flex h-[34px] w-full cursor-pointer items-center justify-between gap-2 rounded-[9px] border-0 px-2.5 text-left outline-none transition-colors",
                isActive
                  ? "bg-[var(--ink-primary)] text-[var(--bg-canvas)]"
                  : "bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]",
              )}
            >
              <span className="flex min-w-0 items-center gap-2">
                <Icon
                  size={13.5}
                  strokeWidth={1.75}
                  className={cn(
                    "shrink-0",
                    isActive ? "text-[var(--bg-canvas)]" : "text-[var(--ink-tertiary)]",
                  )}
                />
                <span className="truncate text-[12px] font-medium leading-none">{opt.label}</span>
              </span>
              {isActive ? (
                <span className="flex shrink-0 items-center gap-1 text-[10px] opacity-85">
                  <span
                    className="h-1.5 w-1.5 rounded-full animate-pulse"
                    style={{ background: "#34d399" }}
                  />
                  <span>共享中</span>
                </span>
              ) : (
                <span className="truncate text-[10px] text-[var(--ink-muted)]">
                  {opt.kind === "host_screen" ? "Computer Use" : ""}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Inline Tasks Panel (进行中 / 定时 / 已完成 + per-task 停止)                  */
/* -------------------------------------------------------------------------- */

function InlineTasksPanel({ focusedBotId }: { focusedBotId?: string | null }) {
  const {
    snapshot,
    activeThreadId,
    resolveActionCard,
    openThread,
    updateRoutine,
    refreshSnapshot,
  } = useAppState();

  const [activeTab, setActiveTab] = useState<TaskSubTab>("active");
  const [expandedTaskIds, setExpandedTaskIds] = useState<Record<string, boolean>>({});
  const [expandedSubagentIds, setExpandedSubagentIds] = useState<Record<string, boolean>>({});
  const [resolvingCardId, setResolvingCardId] = useState<string | null>(null);
  const [stoppingTaskIds, setStoppingTaskIds] = useState<Record<string, boolean>>({});
  const [togglingRoutineIds, setTogglingRoutineIds] = useState<Record<string, boolean>>({});
  const [runningRoutineIds, setRunningRoutineIds] = useState<Record<string, boolean>>({});

  const thread = snapshot.threads.find((t) => t.id === activeThreadId) ?? snapshot.threads[0];
  const botById = useMemo(() => new Map(snapshot.bots.map((b) => [b.id, b])), [snapshot.bots]);

  const { activeTasks, completedTasks } = useMemo(() => {
    const threadScoped = thread
      ? snapshot.taskLines.filter((t) => t.threadId === thread.id)
      : [];
    const pool = threadScoped.length > 0 ? threadScoped : snapshot.taskLines;

    const sortFocusedAndTime = (a: TaskLineItem, b: TaskLineItem) => {
      if (focusedBotId) {
        const af = a.leadBotId === focusedBotId ? 1 : 0;
        const bf = b.leadBotId === focusedBotId ? 1 : 0;
        if (af !== bf) return bf - af;
      }
      const at = a.completedAt ?? a.updatedAt ?? a.createdAt ?? 0;
      const bt = b.completedAt ?? b.updatedAt ?? b.createdAt ?? 0;
      return bt - at;
    };

    const active = pool
      .filter((t) => t.status === "running" || t.status === "waiting_user")
      .sort((a, b) => {
        if (a.status !== b.status) return a.status === "running" ? -1 : 1;
        return sortFocusedAndTime(a, b);
      });

    const completed = pool
      .filter((t) => t.status === "done" || t.status === "failed")
      .sort(sortFocusedAndTime)
      .slice(0, 20);

    return { activeTasks: active, completedTasks: completed };
  }, [snapshot.taskLines, thread, focusedBotId]);

  const pendingApprovals = useMemo(() => {
    const seen = new Set<string>();
    const list: Array<{
      key: string;
      threadId: string;
      actionCardId?: string;
      botId?: string;
      botName?: string;
      summary: string;
    }> = [];
    for (const n of snapshot.needsYou) {
      if (n.actionCardId) seen.add(n.actionCardId);
      list.push({
        key: n.id,
        threadId: n.threadId,
        actionCardId: n.actionCardId,
        botId: n.botId,
        botName: n.botName,
        summary: n.summary,
      });
    }
    if (thread) {
      const msgs = snapshot.messagesByThread[thread.id] ?? [];
      for (const m of msgs) {
        if (m.actionCard && m.actionCard.status === "pending" && !seen.has(m.actionCard.id)) {
          seen.add(m.actionCard.id);
          list.push({
            key: `card:${m.actionCard.id}`,
            threadId: thread.id,
            actionCardId: m.actionCard.id,
            botId: m.actionCard.botId || m.senderBotId,
            botName: m.actionCard.botName || m.senderName,
            summary: m.actionCard.actionSummary || m.actionCard.targetName || "需要你的确认",
          });
        }
      }
    }
    return list;
  }, [snapshot.needsYou, snapshot.messagesByThread, thread]);

  const scopedRoutines = useMemo(() => {
    const currentGroup =
      thread?.kind === "group"
        ? snapshot.groups.find((g) => g.id === thread.targetId || g.threadId === thread.id)
        : undefined;
    const currentProjectId = thread?.projectId ?? currentGroup?.projectId ?? null;

    return snapshot.routines
      .map((routine) => {
        let isScoped = false;
        if (thread) {
          if (currentGroup) {
            if (
              routine.targetGroupId === currentGroup.id ||
              (currentProjectId && routine.projectId === currentProjectId) ||
              currentGroup.memberBotIds.includes(routine.botId)
            ) {
              isScoped = true;
            }
          } else if (thread.kind === "bot_dm") {
            if (
              routine.botId === thread.targetId ||
              (currentProjectId && routine.projectId === currentProjectId)
            ) {
              isScoped = true;
            }
          } else if (currentProjectId && routine.projectId === currentProjectId) {
            isScoped = true;
          }
        }
        return { routine, isScoped };
      })
      .sort((a, b) => {
        if (a.isScoped !== b.isScoped) return a.isScoped ? -1 : 1;
        if (a.routine.enabled !== b.routine.enabled) return a.routine.enabled ? -1 : 1;
        return (b.routine.lastRunAt ?? 0) - (a.routine.lastRunAt ?? 0);
      });
  }, [snapshot.routines, snapshot.groups, thread]);

  const handleStopTaskLine = async (taskId: string) => {
    if (stoppingTaskIds[taskId]) return;
    setStoppingTaskIds((prev) => ({ ...prev, [taskId]: true }));
    try {
      await desktopApi.stopTaskLine(taskId);
      await refreshSnapshot();
    } finally {
      setStoppingTaskIds((prev) => ({ ...prev, [taskId]: false }));
    }
  };

  const handleResolveCard = async (
    actionCardId: string,
    decision: "approved_once" | "denied",
  ) => {
    if (resolvingCardId) return;
    setResolvingCardId(actionCardId);
    try {
      await resolveActionCard(actionCardId, decision);
    } finally {
      setResolvingCardId(null);
    }
  };

  const handleToggleRoutine = async (routine: RoutineItem) => {
    if (togglingRoutineIds[routine.id]) return;
    setTogglingRoutineIds((prev) => ({ ...prev, [routine.id]: true }));
    try {
      await updateRoutine(routine.id, { enabled: !routine.enabled });
    } finally {
      setTogglingRoutineIds((prev) => ({ ...prev, [routine.id]: false }));
    }
  };

  const handleRunRoutine = async (routine: RoutineItem) => {
    if (runningRoutineIds[routine.id]) return;
    setRunningRoutineIds((prev) => ({ ...prev, [routine.id]: true }));
    try {
      await desktopApi.runRoutine(routine.id);
      await refreshSnapshot();
    } finally {
      setRunningRoutineIds((prev) => ({ ...prev, [routine.id]: false }));
    }
  };

  const activeBadgeCount = activeTasks.length + pendingApprovals.length;

  const renderTaskCard = (task: TaskLineItem, variant: "active" | "done") => {
    const bot = botById.get(task.leadBotId);
    const subagents = (task.subagents ?? []) as SubagentRunWithMeta[];
    const isRedundantSingleStep =
      task.steps.length === 1 &&
      (task.steps[0]?.title ?? "").trim().toLowerCase() === task.title.trim().toLowerCase();
    const visibleSteps = isRedundantSingleStep ? [] : task.steps;
    const hasSteps = visibleSteps.length > 0;
    const hasSubagents = subagents.length > 0;
    const hasDetails = hasSteps || hasSubagents;
    const defaultOpen =
      variant === "active" && (task.status === "running" || task.status === "waiting_user");
    const isExpanded = expandedTaskIds[task.id] ?? defaultOpen;
    const totalSteps = task.steps.length;
    const doneSteps = task.steps.filter((s) => s.status === "done").length;
    const doneSubagents = subagents.filter((s) => s.status === "done").length;
    const pct =
      task.status === "done"
        ? 100
        : typeof task.progressPct === "number"
          ? clampPct(task.progressPct)
          : totalSteps > 0
            ? clampPct((doneSteps / totalSteps) * 100)
            : hasSubagents
              ? clampPct((doneSubagents / subagents.length) * 100)
              : task.status === "running"
                ? 30
                : 0;
    const ratioLabel =
      totalSteps > 0
        ? `${doneSteps}/${totalSteps}`
        : hasSubagents
          ? `${doneSubagents}/${subagents.length}`
          : task.status === "done"
            ? "完成"
            : task.status === "running"
              ? `${pct}%`
              : task.status === "waiting_user"
                ? "待拍板"
                : "中断";
    const isActiveTask = task.status === "running" || task.status === "waiting_user";
    const isStopping = Boolean(stoppingTaskIds[task.id]);

    return (
      <div key={task.id} className="flex flex-col">
        <div
          className={cn(
            "flex w-full items-start gap-1.5 rounded-[10px] px-2 py-2 transition-colors",
            hasDetails && "hover:bg-[var(--bg-subtle)]",
          )}
        >
          <button
            type="button"
            onClick={() => {
              if (!hasDetails) return;
              setExpandedTaskIds((prev) => ({ ...prev, [task.id]: !isExpanded }));
            }}
            className={cn(
              "flex min-w-0 flex-1 items-start gap-2 border-0 bg-transparent p-0 text-left outline-none",
              hasDetails ? "cursor-pointer" : "cursor-default",
            )}
          >
            <div className="mt-0.5 shrink-0">
              <TaskBotBadge bot={bot} status={task.status} />
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex items-start justify-between gap-1.5">
                <span
                  className={cn(
                    "min-w-0 flex-1 text-[12px] leading-[1.38] text-[var(--ink-primary)] line-clamp-2",
                    variant === "active" ? "font-medium" : "font-normal",
                  )}
                >
                  {task.title}
                </span>
                <span className="mt-[2px] flex shrink-0 items-center gap-0.5">
                  <span className="tp-tabular text-[10px] text-[var(--ink-muted)]">
                    {ratioLabel}
                  </span>
                  {hasDetails ? (
                    isExpanded ? (
                      <ChevronDown size={11} className="text-[var(--ink-muted)]" />
                    ) : (
                      <ChevronRight size={11} className="text-[var(--ink-muted)]" />
                    )
                  ) : null}
                </span>
              </div>

              {variant === "active" ? (
                <div
                  className="h-[2.5px] w-full overflow-hidden rounded-full"
                  style={{ background: "var(--bg-subtle)" }}
                >
                  <div
                    className={cn(
                      "h-full rounded-full transition-all duration-300",
                      task.status === "running" && "animate-pulse",
                    )}
                    style={{
                      width: `${Math.max(pct, task.status === "running" ? 14 : 0)}%`,
                      background:
                        task.status === "waiting_user"
                          ? "var(--status-warning)"
                          : "var(--ink-primary)",
                    }}
                  />
                </div>
              ) : (
                <div className="flex items-center gap-1 text-[10px] text-[var(--ink-muted)]">
                  {bot?.name ? <span className="truncate">{bot.name}</span> : null}
                  {bot?.name ? <span>·</span> : null}
                  <span className="tp-tabular shrink-0">
                    {formatRelativeTime(task.completedAt ?? task.updatedAt ?? task.createdAt)}
                  </span>
                </div>
              )}
            </div>
          </button>

          {variant === "active" && isActiveTask ? (
            <button
              type="button"
              disabled={isStopping}
              onClick={(e) => {
                e.stopPropagation();
                void handleStopTaskLine(task.id);
              }}
              title="停止此任务"
              className="tp-press mt-0.5 inline-flex h-[20px] shrink-0 cursor-pointer items-center gap-1 rounded-full px-1.5 text-[10px] font-medium transition-colors disabled:opacity-50"
              style={{
                background: "color-mix(in srgb, var(--status-danger) 10%, transparent)",
                border: "0.5px solid color-mix(in srgb, var(--status-danger) 28%, transparent)",
                color: "var(--status-danger)",
              }}
            >
              <Square size={7} fill="currentColor" className="shrink-0" />
              <span>{isStopping ? "停止中" : "停止"}</span>
            </button>
          ) : null}
        </div>

        {hasDetails && isExpanded ? (
          <div
            className="mx-1.5 mb-1.5 mt-0.5 flex flex-col gap-2 rounded-[9px] px-2.5 py-2"
            style={{ background: "color-mix(in srgb, var(--bg-subtle) 72%, transparent)" }}
          >
            {hasSteps ? (
              <div className="flex flex-col gap-1.5">
                {visibleSteps.map((st) => (
                  <div key={st.id} className="flex items-start gap-1.5 text-[11.5px]">
                    <span className="mt-[2px]">
                      <CompactStepIcon status={st.status} />
                    </span>
                    <span
                      className={cn(
                        "min-w-0 flex-1 break-words leading-[1.4]",
                        st.status === "done"
                          ? "text-[var(--ink-muted)]"
                          : st.status === "running"
                            ? "font-medium text-[var(--ink-primary)]"
                            : "text-[var(--ink-secondary)]",
                      )}
                    >
                      {st.title}
                    </span>
                  </div>
                ))}
              </div>
            ) : null}

            {hasSubagents ? (
              <div
                className={cn("flex flex-col gap-1", hasSteps && "pt-1.5")}
                style={hasSteps ? { borderTop: "0.5px solid var(--edge-hairline)" } : undefined}
              >
                {subagents.map((sub) => {
                  const subKey = `${task.id}:${sub.id}`;
                  const isSubExpanded = Boolean(expandedSubagentIds[subKey]);
                  const fullText = stripMarkdownFileLinks(sub.output) || stripMarkdownFileLinks(sub.summary);
                  return (
                    <div
                      key={sub.id}
                      className="flex flex-col gap-0.5 rounded-[7px] px-2 py-1"
                      style={{
                        background: "var(--bg-elevated)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          if (!fullText) return;
                          setExpandedSubagentIds((prev) => ({
                            ...prev,
                            [subKey]: !prev[subKey],
                          }));
                        }}
                        className="flex w-full cursor-pointer items-center justify-between gap-1.5 border-0 bg-transparent p-0 text-left text-[11px]"
                      >
                        <span className="truncate font-medium text-[var(--ink-primary)]">
                          {sub.role}
                        </span>
                        <span className="shrink-0 text-[9.5px] text-[var(--ink-muted)]">
                          {sub.status === "done" ? "已完成" : sub.status === "failed" ? "失败" : "执行中"}
                        </span>
                      </button>
                      {isSubExpanded && fullText ? (
                        <div className="max-h-[120px] overflow-y-auto pt-1 text-[10.5px] leading-[1.45] whitespace-pre-wrap text-[var(--ink-secondary)]">
                          {fullText}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <div className="flex flex-col pt-2">
      <div className="px-2.5 pb-2">
        <div
          role="tablist"
          aria-label="任务分类"
          className="grid grid-cols-3 gap-0.5 rounded-full p-[3px]"
          style={{ background: "var(--bg-subtle)" }}
        >
          {(
            [
              { id: "active" as const, label: "进行中", count: activeBadgeCount },
              { id: "routines" as const, label: "定时", count: scopedRoutines.length },
              { id: "done" as const, label: "已完成", count: completedTasks.length },
            ]
          ).map((tab) => {
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setActiveTab(tab.id)}
                className={cn(
                  "flex h-[24px] cursor-pointer items-center justify-center gap-1 rounded-full border-0 px-2 text-[11px] leading-none outline-none transition-all",
                  selected
                    ? "bg-[var(--bg-elevated)] font-medium text-[var(--ink-primary)] shadow-[var(--shadow-xs)]"
                    : "bg-transparent font-normal text-[var(--ink-tertiary)] hover:text-[var(--ink-secondary)]",
                )}
              >
                <span>{tab.label}</span>
                {tab.count > 0 ? (
                  <span className="tp-tabular text-[10px] opacity-75">{tab.count}</span>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>

      <div
        className="mb-1 h-[0.5px] w-full shrink-0"
        style={{ background: "var(--edge-hairline)" }}
      />

      <div className="flex max-h-[44vh] flex-col gap-1 overflow-y-auto px-1.5 pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {activeTab === "active" ? (
          <>
            {pendingApprovals.length > 0 ? (
              <div className="flex flex-col gap-1 pb-1">
                <div className="flex items-center justify-between px-2 pt-0.5 text-[10.5px] font-medium text-[var(--ink-muted)]">
                  <span>待我拍板</span>
                  <span className="tp-tabular">{pendingApprovals.length}</span>
                </div>
                {pendingApprovals.map((item) => {
                  const approvalBot = item.botId ? botById.get(item.botId) : undefined;
                  return (
                    <div
                      key={item.key}
                      className="flex flex-col gap-1.5 rounded-[10px] px-2 py-2 hover:bg-[var(--bg-subtle)]"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          if (item.threadId !== activeThreadId) openThread(item.threadId);
                        }}
                        className="flex w-full cursor-pointer items-start gap-2 border-0 bg-transparent p-0 text-left outline-none"
                      >
                        {approvalBot ? (
                          <div className="mt-0.5 shrink-0">
                            <TaskBotBadge bot={approvalBot} status="waiting_user" />
                          </div>
                        ) : (
                          <span
                            className="mt-[6px] h-2 w-2 shrink-0 rounded-full"
                            style={{ background: "var(--status-warning)" }}
                          />
                        )}
                        <span className="min-w-0 flex-1 text-[11.5px] leading-[1.4] text-[var(--ink-primary)] line-clamp-2">
                          {item.botName ? (
                            <span className="mr-1 font-medium text-[var(--ink-secondary)]">
                              {item.botName}
                            </span>
                          ) : null}
                          {item.summary}
                        </span>
                      </button>
                      {item.actionCardId ? (
                        <div className="flex items-center gap-1.5 pl-7">
                          <button
                            type="button"
                            disabled={resolvingCardId === item.actionCardId}
                            onClick={() =>
                              void handleResolveCard(item.actionCardId!, "approved_once")
                            }
                            className="inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-[6px] border-0 px-2 text-[10.5px] font-medium disabled:opacity-50"
                            style={{
                              background: "var(--ink-primary)",
                              color: "var(--bg-canvas)",
                            }}
                          >
                            <Check size={10} strokeWidth={2.2} />
                            <span>批准</span>
                          </button>
                          <button
                            type="button"
                            disabled={resolvingCardId === item.actionCardId}
                            onClick={() => void handleResolveCard(item.actionCardId!, "denied")}
                            className="inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-[6px] border-0 px-2 text-[10.5px] font-normal text-[var(--ink-secondary)] disabled:opacity-50"
                            style={{ background: "var(--bg-subtle)" }}
                          >
                            <X size={10} strokeWidth={2} />
                            <span>拒绝</span>
                          </button>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : null}

            {activeTasks.length > 0 ? (
              <div className="flex flex-col gap-0.5">
                {activeTasks.map((task) => renderTaskCard(task, "active"))}
              </div>
            ) : pendingApprovals.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-1 px-3 py-5 text-center">
                <span className="text-[11.5px] text-[var(--ink-muted)]">暂无进行中任务</span>
                {completedTasks.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => setActiveTab("done")}
                    className="cursor-pointer border-0 bg-transparent p-0 text-[11px] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:underline"
                  >
                    查看 {completedTasks.length} 条已完成记录
                  </button>
                ) : null}
              </div>
            ) : null}
          </>
        ) : activeTab === "routines" ? (
          scopedRoutines.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-1 px-3 py-5 text-center">
              <Clock size={14} strokeWidth={1.7} className="text-[var(--ink-muted)]" />
              <span className="text-[11.5px] text-[var(--ink-muted)]">暂无定时任务</span>
            </div>
          ) : (
            <div className="flex flex-col gap-1">
              {scopedRoutines.map(({ routine, isScoped }) => {
                const bot = botById.get(routine.botId);
                const isToggling = Boolean(togglingRoutineIds[routine.id]);
                const isRunning = Boolean(runningRoutineIds[routine.id]);
                return (
                  <div
                    key={routine.id}
                    className={cn(
                      "flex items-center gap-2 rounded-[10px] px-2 py-2 transition-colors hover:bg-[var(--bg-subtle)]",
                      !routine.enabled && "opacity-60",
                    )}
                  >
                    <BotAvatar bot={bot} size={20} bleed={false} />
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <div className="flex items-center gap-1">
                        <span className="truncate text-[11.5px] font-medium text-[var(--ink-primary)]">
                          {routine.name}
                        </span>
                        <span
                          className="shrink-0 rounded-full px-1.5 py-[1px] text-[9.5px]"
                          style={{
                            background: isScoped ? "var(--bg-active)" : "var(--bg-subtle)",
                            color: isScoped ? "var(--ink-primary)" : "var(--ink-muted)",
                          }}
                        >
                          {isScoped ? "当前" : "全局"}
                        </span>
                      </div>
                      <div className="flex items-center gap-1 text-[10px] text-[var(--ink-muted)]">
                        <RoutineStatusDot status={routine.lastStatus} />
                        <span className="truncate">{routine.scheduleLabel}</span>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        disabled={isRunning}
                        onClick={() => void handleRunRoutine(routine)}
                        className="inline-flex h-[20px] cursor-pointer items-center gap-0.5 rounded-[5px] border-0 px-1.5 text-[10px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-50"
                        style={{ background: "var(--bg-subtle)" }}
                      >
                        {isRunning ? (
                          <Loader2 size={9.5} className="animate-spin" />
                        ) : (
                          <Play size={9} strokeWidth={2.2} />
                        )}
                        <span>运行</span>
                      </button>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={routine.enabled}
                        disabled={isToggling}
                        onClick={() => void handleToggleRoutine(routine)}
                        className="relative inline-flex h-[15px] w-[26px] shrink-0 cursor-pointer items-center rounded-full border-0 p-0 outline-none transition-colors disabled:opacity-50"
                        style={{
                          background: routine.enabled ? "var(--ink-primary)" : "var(--bg-raised)",
                        }}
                      >
                        <span
                          className="block h-[11px] w-[11px] rounded-full transition-transform duration-150"
                          style={{
                            background: routine.enabled ? "var(--bg-canvas)" : "var(--bg-elevated)",
                            transform: routine.enabled ? "translateX(13px)" : "translateX(2px)",
                          }}
                        />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )
        ) : completedTasks.length === 0 ? (
          <div className="px-3 py-5 text-center text-[11.5px] text-[var(--ink-muted)]">
            暂无已完成任务
          </div>
        ) : (
          <div className="flex flex-col gap-0.5">
            {completedTasks.map((task) => renderTaskCard(task, "done"))}
          </div>
        )}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* RightFloatingDock: Top Card (Avatar + Name + 3×2 Grid) + Bottom Inline Card */
/* -------------------------------------------------------------------------- */

export interface RightFloatingDockProps {
  visible: boolean;
  activeSection: DockSection;
  onSelectSection: (section: DockSection) => void;
  sharedScreen?: GroupSharedScreenState | null;
  screenDisplayMode: ScreenDisplayMode;
  onSelectScreenKind: (kind: SharedScreenKind | null) => void;
  onUpdateSharedScreen: (patch: {
    activeKind: SharedScreenKind | null;
    computerUseEnabled?: boolean;
    browserUrl?: string | null;
    miniAppId?: string | null;
  }) => void;
  onChangeScreenDisplayMode: (mode: ScreenDisplayMode) => void;
  onExpandFileSidebar: (item: InlineFileItem) => void;
  onMentionBot?: (botName: string) => void;
  focusedBotId?: string | null;
  focusedDocId?: string | null;
}

export function RightFloatingDock({
  visible,
  activeSection,
  onSelectSection,
  sharedScreen,
  screenDisplayMode,
  onSelectScreenKind,
  onUpdateSharedScreen,
  onChangeScreenDisplayMode,
  onExpandFileSidebar,
  onMentionBot,
  focusedBotId,
  focusedDocId,
}: RightFloatingDockProps) {
  const { snapshot, activeThreadId } = useAppState();

  const thread = useMemo(
    () => snapshot.threads.find((t) => t.id === activeThreadId) ?? snapshot.threads[0],
    [snapshot.threads, activeThreadId],
  );
  const group = useMemo(
    () => (thread?.kind === "group" ? snapshot.groups.find((g) => g.id === thread.targetId) : undefined),
    [thread, snapshot.groups],
  );
  const dmBot = useMemo(
    () => (thread?.kind === "bot_dm" ? snapshot.bots.find((b) => b.id === thread.targetId) : undefined),
    [thread, snapshot.bots],
  );
  const dmFriend = useMemo(
    () => (thread?.kind === "friend_dm" ? snapshot.friends.find((f) => f.id === thread.targetId) : undefined),
    [thread, snapshot.friends],
  );
  const resolvedProjectId = group?.projectId ?? thread?.projectId ?? null;
  const project = useMemo(
    () => (resolvedProjectId ? snapshot.projects.find((p) => p.id === resolvedProjectId) : undefined),
    [resolvedProjectId, snapshot.projects],
  );

  const botById = useMemo(() => new Map(snapshot.bots.map((b) => [b.id, b])), [snapshot.bots]);

  const memberBots = useMemo(
    () =>
      group
        ? group.memberBotIds.map((id) => botById.get(id)).filter((b): b is Bot => Boolean(b))
        : dmBot
          ? [dmBot]
          : [],
    [group, dmBot, botById],
  );

  const totalMemberCount = group
    ? memberBots.length + group.memberFriendIds.length
    : dmBot || dmFriend
      ? 1
      : 0;

  const runningTaskCount = useMemo(() => {
    if (!thread) return 0;
    const scoped = snapshot.taskLines.filter((t) => t.threadId === thread.id);
    const pool = scoped.length > 0 ? scoped : snapshot.taskLines;
    return pool.filter((t) => t.status === "running" || t.status === "waiting_user").length;
  }, [snapshot.taskLines, thread]);

  const runningProcCount = useMemo(
    () => snapshot.processes.filter((p) => p.status === "running").length,
    [snapshot.processes],
  );

  const headerTitle = group
    ? group.name
    : dmBot
      ? dmBot.name
      : dmFriend
        ? dmFriend.name
        : thread?.title ?? "协作空间";

  const headerSubtitle = group
    ? project
      ? `${project.name} · ${totalMemberCount} 位成员`
      : `${totalMemberCount} 位成员`
    : dmBot
      ? `${dmBot.title || "AI 成员"} · ${formatModelLabel(dmBot.model)}`
      : dmFriend
        ? dmFriend.status === "online"
          ? "在线 · 好友直连"
          : "离线 · 好友直连"
        : thread?.subtitle ?? "";

  if (!thread) return null;

  return (
    <aside
      aria-label="右侧悬浮卡片"
      aria-hidden={!visible}
      className={cn(
        "app-no-drag absolute top-[62px] right-[20px] z-20 flex w-[296px] flex-col gap-2.5 transition-[opacity,transform] duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)]",
        visible
          ? "translate-x-0 opacity-100 pointer-events-auto"
          : "translate-x-[24px] opacity-0 pointer-events-none [&_*]:pointer-events-none",
      )}
    >
      {/* Top Floating Card: Group Avatar + Group Name + 6 Buttons (3 cols × 2 rows) */}
      <div
        className="pointer-events-auto flex w-full flex-col rounded-[16px] p-1.5"
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-hairline)",
          boxShadow: "var(--shadow-float)",
        }}
      >
        <div className="flex items-center gap-2.5 px-2 pt-1.5 pb-2">
          <div className="shrink-0">
            {group ? (
              <GroupAvatar members={memberBots} size={32} label={group.name} />
            ) : (
              <ThreadFace thread={thread} snapshot={snapshot} size={32} showOnline />
            )}
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="truncate text-[13px] font-medium leading-[1.3] tracking-[-0.01em] text-[var(--ink-primary)]">
              {headerTitle}
            </span>
            {headerSubtitle ? (
              <span className="truncate text-[10.5px] font-normal leading-[1.3] text-[var(--ink-tertiary)]">
                {headerSubtitle}
              </span>
            ) : null}
          </div>
        </div>

        <div
          className="mx-1.5 mb-1.5 h-[0.5px] shrink-0"
          style={{ background: "var(--edge-hairline)" }}
        />

        {/* 3 Columns × 2 Rows Grid: 屏幕 / 文件 / 成员 / 设置 / 任务 / 终端 */}
        <nav aria-label="工作区切换" className="grid grid-cols-3 gap-1">
          {DOCK_BUTTONS.map(({ id, label, Icon }) => {
            const isActive = activeSection === id;
            const showDot =
              (id === "screen" && Boolean(sharedScreen?.activeKind)) ||
              (id === "tasks" && runningTaskCount > 0) ||
              (id === "terminal" && runningProcCount > 0);

            return (
              <button
                key={id}
                type="button"
                aria-pressed={isActive}
                onClick={() => onSelectSection(id)}
                className={cn(
                  "tp-press relative flex h-[34px] w-full cursor-pointer items-center justify-center gap-1.5 rounded-[9px] border-0 px-1.5 outline-none transition-colors focus:outline-none",
                  isActive
                    ? "bg-[var(--ink-primary)] text-[var(--bg-canvas)]"
                    : "bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]",
                )}
              >
                <Icon
                  size={13}
                  strokeWidth={isActive ? 1.9 : 1.7}
                  className={cn(
                    "shrink-0",
                    isActive ? "text-[var(--bg-canvas)]" : "text-[var(--ink-tertiary)]",
                  )}
                />
                <span className="truncate text-[12px] font-medium leading-none">{label}</span>
                {showDot ? (
                  <span
                    className="absolute top-1.5 right-1.5 h-1.5 w-1.5 rounded-full animate-pulse"
                    style={{
                      background: isActive ? "#34d399" : "var(--status-online)",
                    }}
                  />
                ) : null}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Bottom Floating Card: Unified Inline Content Area */}
      <div
        className="pointer-events-auto flex w-full flex-col overflow-hidden rounded-[16px]"
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-hairline)",
          boxShadow: "var(--shadow-float)",
        }}
      >
        {activeSection === "tasks" ? <InlineTasksPanel focusedBotId={focusedBotId} /> : null}

        {activeSection === "screen" ? (
          <InlineScreenPanel
            sharedScreen={sharedScreen}
            memberBots={memberBots}
            screenDisplayMode={screenDisplayMode}
            onSelectScreenKind={onSelectScreenKind}
            onUpdateSharedScreen={onUpdateSharedScreen}
            onChangeDisplayMode={onChangeScreenDisplayMode}
          />
        ) : null}

        {activeSection === "files" ? (
          <InlineFilesPanel
            threadId={thread.id}
            groupId={group?.id}
            projectId={resolvedProjectId}
            focusedDocId={focusedDocId}
            onExpandFileSidebar={onExpandFileSidebar}
          />
        ) : null}

        {activeSection === "members" ? (
          <div className="max-h-[52vh] overflow-y-auto p-2.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            <DockMembersTab threadId={thread.id} onMentionBot={onMentionBot} />
          </div>
        ) : null}

        {activeSection === "settings" ? (
          <div className="max-h-[52vh] overflow-y-auto p-2.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            <DockSettingsTab
              threadId={thread.id}
              onClose={() => onSelectSection("tasks")}
            />
          </div>
        ) : null}

        {activeSection === "terminal" ? <InlineTerminalPanel threadId={thread.id} /> : null}
      </div>
    </aside>
  );
}
