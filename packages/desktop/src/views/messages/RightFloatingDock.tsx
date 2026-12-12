import type {
  ArtifactItem,
  Bot,
  DocItem,
  Group,
  GroupSharedScreenState,
  Project,
  ReviewDiffItem,
  RoutineItem,
  SharedScreenKind,
  SubagentRun,
  TaskLineItem,
  TeamRole,
  TerminalActivityItem,
} from "@3pace/shared";
import {
  Badge,
  BotAvatar,
  Button,
  GroupAvatar,
  PersonAvatar,
  Switch,
  cn,
} from "@3pace/ui";
import {
  Activity,
  AlertCircle,
  AppWindow,
  ArrowLeft,
  ArrowUpRight,
  AtSign,
  Bell,
  BookOpen,
  Box,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Clock,
  Compass,
  EyeOff,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Globe,
  Laptop,
  ListChecks,
  Loader2,
  Lock,
  Maximize2,
  Minimize2,
  Minus,
  Monitor,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  UserMinus,
  UserPlus,
  Users,
  X,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { QuickCreateBotModal } from "../../components/QuickCreateBotModal.tsx";
import { ThreadFace } from "../../components/ThreadFace.tsx";
import { BotAppearanceModal } from "../contacts/BotAppearanceModal.tsx";
import { desktopApi, isFieldOmitted, normalizeNodeId } from "../../lib/api.ts";
import { Markdown } from "../../lib/markdown.tsx";
import { useAppState } from "../../state/AppStateContext.tsx";
import { AssistantProactiveSettingsCard } from "../../components/AssistantProactiveSettingsCard.tsx";
import { stripMarkdownFileLinks } from "./LiveTaskCard.tsx";
import { LiveBrowserPanel } from "./LiveBrowserPanel.tsx";
import { LivePtyTerminalPanel } from "./LivePtyTerminalPanel.tsx";
import { RoomSkillsPanel } from "./RoomSkillsPanel.tsx";
import { RoomWorkflowPanel } from "./RoomWorkflowPanel.tsx";
import { DockTasksTab } from "./DockTasksTab.tsx";
import {
  adaptSnapshotToDrawerTasks,
  buildDrawerModel,
  nextFocusState,
  type FocusState,
} from "./tasks/TasksDrawerModel.ts";
import { formatModelLabel } from "./modelHelpers.ts";
import {
  SharedScreenSurface,
  type ScreenDisplayMode,
} from "./SharedScreenSurface.tsx";
import {
  deriveThreadTaskLines,
  dispatchJumpToMessage,
  formatWakeupTriggerLabel,
  resolveTaskMessageId,
} from "../RightDock.tsx";
import {
  RemoteScreenControlModal,
  type RemoteScreenControlTarget,
} from "../RemoteScreenControlModal.tsx";

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:"
    ? "http://127.0.0.1:19300"
    : "";

export type DockSection =
  | "screen"
  | "files"
  | "skills"
  | "workflow"
  | "tasks"
  | "settings"
  | "remote";
export type ScreenSubTab = "browser" | "terminal" | "miniapp" | "control";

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
  { id: "skills", label: "技能", Icon: Sparkles },
  { id: "workflow", label: "工作流", Icon: SlidersHorizontal },
  { id: "tasks", label: "任务", Icon: ListChecks },
  { id: "settings", label: "设置", Icon: Settings },
];

const FRIEND_DM_DOCK_BUTTONS: ReadonlyArray<{
  id: DockSection;
  label: string;
  Icon: typeof Monitor;
}> = [
  { id: "files", label: "文件", Icon: FileText },
  { id: "remote", label: "远程控制", Icon: Monitor },
  { id: "settings", label: "设置", Icon: Settings },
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

function lookupRoleNormalized(
  roles: Record<string, TeamRole>,
  ...candidates: Array<string | null | undefined>
): TeamRole | undefined {
  for (const raw of candidates) {
    if (!raw) continue;
    const direct = roles[raw];
    if (direct === "owner" || direct === "admin" || direct === "member") return direct;
  }
  const normalizedCandidates = new Set(
    candidates.map((c) => normalizeNodeId(c)).filter(Boolean),
  );
  if (normalizedCandidates.size === 0) return undefined;
  for (const [key, role] of Object.entries(roles)) {
    if (role !== "owner" && role !== "admin" && role !== "member") continue;
    const normKey = normalizeNodeId(key);
    if (normKey && normalizedCandidates.has(normKey)) return role;
  }
  return undefined;
}

function resolveLocalTeamRole(
  project: Project | undefined,
  me: { id?: string | null; irohNodeId?: string | null } | undefined,
): TeamRole {
  if (!project) return "owner";
  const roles = project.permissions?.memberRoles ?? {};
  const explicit = lookupRoleNormalized(roles, "me", me?.id, me?.irohNodeId);
  if (explicit) return explicit;
  const normProjectOwner = normalizeNodeId(project.ownerNodeId);
  const normMeNode = normalizeNodeId(me?.irohNodeId);
  if (!normProjectOwner || (normMeNode && normProjectOwner === normMeNode)) {
    return "owner";
  }
  return "member";
}

function resolveTeamMemberRole(
  project: Project | undefined,
  memberId: string,
  nodeId?: string | null,
): TeamRole {
  if (!project) return "member";
  const roles = project.permissions?.memberRoles ?? {};
  const explicit = lookupRoleNormalized(roles, memberId, nodeId);
  if (explicit) return explicit;
  const normProjectOwner = normalizeNodeId(project.ownerNodeId);
  const normMemberNode = normalizeNodeId(nodeId);
  if (normProjectOwner && normMemberNode && normProjectOwner === normMemberNode) {
    return "owner";
  }
  return "member";
}

function resolveIsGroupOwner(
  group: Group | undefined,
  project: Project | undefined,
  me: { id?: string | null; irohNodeId?: string | null } | undefined,
): boolean {
  if (!group) return true;
  if (project) {
    return resolveLocalTeamRole(project, me) === "owner";
  }
  const normGroupOwner = normalizeNodeId(group.ownerNodeId);
  const normMeNode = normalizeNodeId(me?.irohNodeId);
  return !normGroupOwner || !normMeNode || normGroupOwner === normMeNode;
}

function teamRoleLabel(role: TeamRole): string {
  if (role === "owner") return "主人";
  if (role === "admin") return "管理员";
  return "成员";
}

async function renameInlineFileTarget(
  item: InlineFileItem,
  newName: string,
): Promise<boolean> {
  const trimmed = newName.trim();
  if (!trimmed || trimmed === item.title) return false;
  if (item.doc) {
    return desktopApi.patchDoc(item.doc.id, { title: trimmed });
  }
  if (item.artifact?.localFilePath) {
    const res = await fetch(`${API_ORIGIN}/api/files/rename`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: item.artifact.localFilePath, newName: trimmed }),
    });
    return res.ok;
  }
  return false;
}

async function deleteInlineFileTarget(item: InlineFileItem): Promise<boolean> {
  if (!item.doc) return false;
  const res = await fetch(`${API_ORIGIN}/api/docs/${encodeURIComponent(item.doc.id)}`, {
    method: "DELETE",
  });
  return res.ok;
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
  onItemUpdated,
  onClose,
}: {
  item: InlineFileItem;
  onItemUpdated?: (next: InlineFileItem) => void;
  onClose: () => void;
}) {
  const { snapshot, refreshSnapshot } = useAppState();
  const [editing, setEditing] = useState(false);
  const [contentDraft, setContentDraft] = useState(item.content);
  const [savingContent, setSavingContent] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState(item.title);
  const [savingRename, setSavingRename] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const liveDoc = useMemo(
    () => (item.doc ? snapshot.docs.find((d) => d.id === item.doc!.id) ?? item.doc : undefined),
    [item.doc, snapshot.docs],
  );
  const liveItem = useMemo<InlineFileItem>(
    () =>
      liveDoc
        ? {
            ...item,
            title: liveDoc.title,
            content: liveDoc.content ?? "",
            doc: liveDoc,
          }
        : item,
    [item, liveDoc],
  );

  useEffect(() => {
    setEditing(false);
    setRenaming(false);
    setConfirmDelete(false);
    setContentDraft(liveItem.content);
    setRenameDraft(liveItem.title);
  }, [item.key]);

  const canEdit = Boolean(liveItem.doc && liveItem.kind !== "sheet");
  const canRename = Boolean(liveItem.doc || liveItem.artifact?.localFilePath);
  const canDelete = Boolean(liveItem.doc);

  const handleSaveContent = async () => {
    if (!liveItem.doc || savingContent) return;
    setSavingContent(true);
    try {
      const ok = await desktopApi.patchDoc(liveItem.doc.id, { content: contentDraft });
      if (ok) {
        await refreshSnapshot();
        onItemUpdated?.({
          ...liveItem,
          content: contentDraft,
          doc: { ...liveItem.doc, content: contentDraft },
        });
        setEditing(false);
      }
    } finally {
      setSavingContent(false);
    }
  };

  const handleCommitRename = async () => {
    const trimmed = renameDraft.trim();
    if (!trimmed || trimmed === liveItem.title) {
      setRenaming(false);
      return;
    }
    setSavingRename(true);
    try {
      const ok = await renameInlineFileTarget(liveItem, trimmed);
      if (ok) {
        await refreshSnapshot();
        onItemUpdated?.({
          ...liveItem,
          title: trimmed,
          doc: liveItem.doc ? { ...liveItem.doc, title: trimmed } : undefined,
        });
        setRenaming(false);
      }
    } finally {
      setSavingRename(false);
    }
  };

  const handleDelete = async () => {
    if (!canDelete || deleting) return;
    setDeleting(true);
    try {
      const ok = await deleteInlineFileTarget(liveItem);
      if (ok) {
        await refreshSnapshot();
        onClose();
      }
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div
      className="flex h-full w-full flex-col overflow-hidden"
      style={{ background: "var(--bg-canvas)", color: "var(--ink-primary)" }}
    >
      <div
        className="flex h-[44px] shrink-0 items-center justify-between gap-2 px-3.5"
        style={{
          background: "var(--bg-panel)",
          borderBottom: "0.5px solid var(--edge-hairline)",
        }}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <FileText size={13.5} strokeWidth={1.75} className="shrink-0 text-[var(--ink-secondary)]" />
          {renaming ? (
            <div
              className="flex min-w-0 flex-1 items-center gap-1 rounded-[7px] px-2 py-0.5"
              style={{
                background: "var(--bg-canvas)",
                border: "0.5px solid var(--edge-strong)",
              }}
            >
              <input
                autoFocus
                value={renameDraft}
                onChange={(e) => setRenameDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleCommitRename();
                  if (e.key === "Escape") setRenaming(false);
                }}
                disabled={savingRename}
                className="min-w-0 flex-1 bg-transparent text-[12.5px] font-medium text-[var(--ink-primary)] outline-none"
              />
              <button
                type="button"
                aria-label="保存重命名"
                onClick={() => void handleCommitRename()}
                className="tp-icon-btn tp-icon-btn-sm"
              >
                <Check size={12} />
              </button>
              <button
                type="button"
                aria-label="取消重命名"
                onClick={() => setRenaming(false)}
                className="tp-icon-btn tp-icon-btn-sm"
              >
                <X size={12} />
              </button>
            </div>
          ) : (
            <span className="truncate text-[13px] font-medium text-[var(--ink-primary)]">
              {liveItem.title}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {editing ? (
            <>
              <Button
                size="xs"
                variant="ghost"
                disabled={savingContent}
                onClick={() => {
                  setContentDraft(liveItem.content);
                  setEditing(false);
                }}
              >
                取消
              </Button>
              <Button
                size="xs"
                variant="primary"
                disabled={savingContent}
                onClick={() => void handleSaveContent()}
              >
                {savingContent ? "保存中…" : "保存"}
              </Button>
            </>
          ) : confirmDelete ? (
            <>
              <Button size="xs" variant="ghost" onClick={() => setConfirmDelete(false)}>
                取消
              </Button>
              <Button
                size="xs"
                variant="danger"
                disabled={deleting}
                onClick={() => void handleDelete()}
              >
                {deleting ? "删除中…" : "确认删除"}
              </Button>
            </>
          ) : (
            <>
              {canEdit ? (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    setContentDraft(liveItem.content);
                    setEditing(true);
                  }}
                >
                  编辑
                </Button>
              ) : null}
              {canRename && !renaming ? (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    setRenameDraft(liveItem.title);
                    setRenaming(true);
                  }}
                >
                  重命名
                </Button>
              ) : null}
              {canDelete ? (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => setConfirmDelete(true)}
                >
                  删除
                </Button>
              ) : null}
            </>
          )}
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
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3.5">
        {editing ? (
          <textarea
            autoFocus
            value={contentDraft}
            onChange={(e) => setContentDraft(e.target.value)}
            className="font-mono-code h-full min-h-[320px] w-full resize-none rounded-[10px] p-3 text-[12.5px] leading-[1.6] text-[var(--ink-primary)] outline-none"
            style={{
              background: "var(--bg-elevated)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          />
        ) : (
          <FileContentPreview item={liveItem} compact={false} />
        )}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Inline Terminal Panel (Light Surface · Multi-line · Agent Takeover Stream) */
/* -------------------------------------------------------------------------- */

function InlineTerminalPanel({
  threadId,
  pendingCommand,
  onConsumePendingCommand,
}: {
  threadId: string;
  pendingCommand?: { id: number; command: string } | null;
  onConsumePendingCommand?: () => void;
}) {
  const { snapshot, refreshSnapshot } = useAppState();
  const [cmdInput, setCmdInput] = useState("");
  const [runningCmd, setRunningCmd] = useState(false);
  const [resetEpoch, setResetEpoch] = useState(0);
  const [activities, setActivities] = useState<TerminalActivityItem[]>([]);
  const logViewportRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const activeThreadIdRef = useRef(threadId);
  activeThreadIdRef.current = threadId;

  const upsertActivity = useCallback((incoming: TerminalActivityItem) => {
    setActivities((prev) => {
      const idx = prev.findIndex((item) => item.id === incoming.id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = incoming;
        return next;
      }
      return [...prev, incoming].slice(-80);
    });
  }, []);

  // Load thread terminal activities on mount & thread switch
  useEffect(() => {
    let cancelled = false;
    setResetEpoch(0);
    setRunningCmd(false);
    void desktopApi.fetchThreadTerminalActivity(threadId).then((items) => {
      if (!cancelled && activeThreadIdRef.current === threadId) {
        setActivities(items);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [threadId]);

  // Live SSE subscription for Agent/User terminal_activity events
  useEffect(() => {
    const unsubscribe = desktopApi.subscribeEvents((ev) => {
      if (ev.type === "terminal_activity" && ev.activity.threadId === threadId) {
        upsertActivity(ev.activity);
      }
    });
    return () => unsubscribe();
  }, [threadId, upsertActivity]);

  // Consume one-click "发送到终端" command from chat code blocks
  useEffect(() => {
    if (!pendingCommand) return;
    setCmdInput(pendingCommand.command);
    onConsumePendingCommand?.();
    window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    });
  }, [pendingCommand, onConsumePendingCommand]);

  // Auto-size multi-line textarea
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.max(22, Math.min(116, el.scrollHeight))}px`;
  }, [cmdInput]);

  const visibleActivities = useMemo(
    () =>
      activities
        .filter((item) => item.at >= resetEpoch)
        .sort((a, b) => a.at - b.at),
    [activities, resetEpoch],
  );

  const fallbackProcesses = useMemo(() => {
    if (visibleActivities.length > 0) return [];
    return [...snapshot.processes]
      .filter((p) => p.threadId === threadId && p.startedAt >= resetEpoch)
      .sort((a, b) => a.startedAt - b.startedAt)
      .slice(-6);
  }, [visibleActivities.length, snapshot.processes, threadId, resetEpoch]);

  const agentRunning = useMemo(
    () => visibleActivities.some((a) => a.actor === "agent" && a.status === "running"),
    [visibleActivities],
  );
  const hasAgentHistory = useMemo(
    () => visibleActivities.some((a) => a.actor === "agent"),
    [visibleActivities],
  );

  // Gentle fallback sync while an agent command is actively running
  useEffect(() => {
    if (!agentRunning) return;
    let cancelled = false;
    const pollThreadId = threadId;
    const timer = window.setInterval(() => {
      void desktopApi.fetchThreadTerminalActivity(pollThreadId).then((items) => {
        if (!cancelled && activeThreadIdRef.current === pollThreadId && items.length > 0) {
          setActivities(items);
        }
      });
    }, 3000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [agentRunning, threadId]);

  useEffect(() => {
    const el = logViewportRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [visibleActivities, fallbackProcesses]);

  const handleExec = async () => {
    const raw = cmdInput.trim();
    if (!raw || runningCmd) return;
    const execThreadId = threadId;
    setCmdInput("");
    setRunningCmd(true);

    const firstNonComment =
      raw
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l.length > 0 && !l.startsWith("#")) ?? raw.split(/\r?\n/)[0] ?? raw;
    const tempId = `local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const actorName = snapshot.me?.name?.trim() || "用户";

    upsertActivity({
      id: tempId,
      threadId: execThreadId,
      actor: "user",
      actorName,
      command: raw,
      output: "",
      exitCode: null,
      status: "running",
      at: Date.now(),
    });

    try {
      const res = await fetch(`${API_ORIGIN}/api/processes/exec`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          command: raw,
          threadId: execThreadId,
          title: firstNonComment.slice(0, 80),
          actor: "user",
          actorName,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        output?: string;
        exitCode?: number | null;
        error?: string;
        activity?: TerminalActivityItem;
      } | null;

      if (activeThreadIdRef.current === execThreadId) {
        if (data?.activity) {
          setActivities((prev) => {
            const withoutTemp = prev.filter((item) => item.id !== tempId);
            const existingIdx = withoutTemp.findIndex((item) => item.id === data.activity!.id);
            if (existingIdx >= 0) {
              const copy = [...withoutTemp];
              copy[existingIdx] = data.activity!;
              return copy;
            }
            return [...withoutTemp, data.activity!].slice(-80);
          });
        } else {
          upsertActivity({
            id: tempId,
            threadId: execThreadId,
            actor: "user",
            actorName,
            command: raw,
            output: data?.output || data?.error || (res.ok ? "" : "命令执行失败"),
            exitCode: typeof data?.exitCode === "number" ? data.exitCode : res.ok ? 0 : 1,
            status: res.ok && data?.ok !== false ? "done" : "error",
            at: Date.now(),
          });
        }
      }
      await refreshSnapshot();
    } catch {
      if (activeThreadIdRef.current === execThreadId) {
        upsertActivity({
          id: tempId,
          threadId: execThreadId,
          actor: "user",
          actorName,
          command: raw,
          output: "命令执行失败，请检查本地服务连接",
          exitCode: 1,
          status: "error",
          at: Date.now(),
        });
      }
    } finally {
      if (activeThreadIdRef.current === execThreadId) {
        setRunningCmd(false);
      }
    }
  };

  const handleReset = () => {
    setResetEpoch(Date.now());
    setCmdInput("");
  };

  const isMultiLine = cmdInput.includes("\n");

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 px-2.5 pb-2.5 pt-2">
      {/* Header with ONLY 重置 button + live Agent takeover indicator */}
      <div className="flex items-center justify-between gap-2 px-0.5">
        <span className="flex min-w-0 items-center gap-1.5 text-[11.5px] font-medium text-[var(--ink-secondary)]">
          <Terminal size={12.5} strokeWidth={1.75} className="shrink-0 text-[var(--ink-tertiary)]" />
          <span className="shrink-0">终端</span>
          {agentRunning ? (
            <span
              className="inline-flex min-w-0 items-center gap-1 rounded-full px-1.5 py-[1px] text-[10px] font-normal text-[var(--ink-primary)]"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              <span
                className="h-1.5 w-1.5 shrink-0 rounded-full animate-pulse"
                style={{ background: "var(--status-online)" }}
              />
              <span className="truncate">Agent 正在操作终端</span>
            </span>
          ) : hasAgentHistory ? (
            <span
              className="inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-[1px] text-[10px] font-normal text-[var(--ink-tertiary)]"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              Agent 执行记录
            </span>
          ) : null}
        </span>

        <button
          type="button"
          onClick={handleReset}
          className="tp-press inline-flex h-[22px] shrink-0 cursor-pointer items-center gap-1 rounded-[6px] px-2 text-[11px] font-normal text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
          style={{
            background: "var(--bg-subtle)",
            border: "0.5px solid var(--edge-hairline)",
          }}
        >
          <RotateCcw size={10.5} />
          <span>重置</span>
        </button>
      </div>

      {/* Crisp Light/White Monochrome Terminal Log Surface */}
      <div
        ref={logViewportRef}
        className="font-mono-code flex min-h-[160px] flex-1 w-full flex-col gap-2 overflow-y-auto rounded-[10px] p-2.5 text-[11px] leading-[1.55]"
        style={{
          background: "var(--bg-canvas)",
          color: "var(--ink-primary)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        {visibleActivities.length === 0 && fallbackProcesses.length === 0 ? (
          <div className="flex h-full flex-col items-start justify-start gap-1 text-[11px] text-[var(--ink-muted)] select-none">
            <span>$ 就绪 · 支持粘贴多行命令与 # 注释</span>
            <span className="text-[10px]">Agent 在当前会话执行命令时也会实时同步显示</span>
          </div>
        ) : visibleActivities.length > 0 ? (
          visibleActivities.map((item) => {
            const isAgent = item.actor === "agent";
            return (
              <div
                key={item.id}
                className="flex flex-col gap-1 pb-2 last:pb-0"
                style={{
                  borderBottom: "0.5px solid var(--edge-hairline)",
                }}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="flex min-w-0 items-center gap-1.5">
                    {isAgent ? (
                      <span
                        className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-[1px] font-sans text-[9.5px] font-medium text-[var(--ink-primary)]"
                        style={{
                          background: "var(--bg-subtle)",
                          border: "0.5px solid var(--edge-hairline)",
                        }}
                      >
                        <Activity size={9} />
                        <span>Agent · {item.actorName}</span>
                      </span>
                    ) : (
                      <span className="text-[10px] font-medium text-[var(--ink-tertiary)]">$</span>
                    )}
                    <span className="tp-tabular text-[9.5px] text-[var(--ink-muted)]">
                      {formatRelativeTime(item.at)}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1 text-[9.5px]">
                    {item.status === "running" ? (
                      <span className="inline-flex items-center gap-1 text-[var(--ink-secondary)]">
                        <Loader2 size={9.5} className="animate-spin" />
                        <span>执行中</span>
                      </span>
                    ) : item.status === "error" || (item.exitCode !== null && item.exitCode !== 0) ? (
                      <span style={{ color: "var(--status-danger)" }}>
                        exit {item.exitCode ?? 1}
                      </span>
                    ) : (
                      <span className="text-[var(--ink-muted)]">完成</span>
                    )}
                  </span>
                </div>

                <pre className="m-0 whitespace-pre-wrap break-all text-[11px] font-medium text-[var(--ink-primary)]">
                  {isAgent ? `$ ${item.command}` : item.command}
                </pre>

                {item.output ? (
                  <pre className="m-0 whitespace-pre-wrap break-words text-[10.5px] leading-[1.5] text-[var(--ink-secondary)]">
                    {item.output}
                  </pre>
                ) : item.status === "running" ? (
                  <span className="text-[10px] text-[var(--ink-muted)]">(等待输出…)</span>
                ) : null}
              </div>
            );
          })
        ) : (
          fallbackProcesses.map((proc) => (
            <div
              key={proc.id}
              className="flex flex-col gap-1 pb-2 last:pb-0"
              style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
            >
              <pre className="m-0 whitespace-pre-wrap break-all text-[11px] font-medium text-[var(--ink-primary)]">
                $ {proc.command}
              </pre>
              <pre className="m-0 whitespace-pre-wrap break-words text-[10.5px] leading-[1.5] text-[var(--ink-secondary)]">
                {proc.logs.length > 0 ? proc.logs.slice(-60).join("\n") : "(等待输出…)"}
              </pre>
            </div>
          ))
        )}
      </div>

      {/* Multi-Line Command Input Surface */}
      <div
        className="flex flex-col gap-1.5 rounded-[10px] px-2.5 py-2"
        style={{
          background: "var(--bg-canvas)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        <div className="flex items-start gap-1.5">
          <span className="font-mono-code mt-[2px] shrink-0 text-[11.5px] text-[var(--ink-muted)]">
            $
          </span>
          <textarea
            ref={textareaRef}
            rows={1}
            value={cmdInput}
            onChange={(e) => setCmdInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Enter") {
                if (e.metaKey || e.ctrlKey) {
                  e.preventDefault();
                  void handleExec();
                } else if (!e.shiftKey && !isMultiLine) {
                  e.preventDefault();
                  void handleExec();
                }
              }
            }}
            placeholder="输入或粘贴多行命令（支持 # 注释）…"
            className="font-mono-code min-w-0 flex-1 resize-none bg-transparent text-[11.5px] leading-[1.5] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] outline-none"
          />
        </div>

        <div className="flex items-center justify-between gap-2 pt-0.5">
          <span className="text-[10px] text-[var(--ink-muted)] select-none">
            {isMultiLine ? "⌘/Ctrl+Enter 运行多行脚本" : "Enter 运行 · Shift+Enter 换行"}
          </span>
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
            {runningCmd ? <Loader2 size={9.5} className="animate-spin" /> : <Play size={9.5} />}
            <span>{runningCmd ? "运行中" : "运行"}</span>
          </button>
        </div>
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
  focusedDocNonce,
  onExpandFileSidebar,
}: {
  threadId: string;
  groupId?: string;
  projectId?: string | null;
  focusedDocId?: string | null;
  focusedDocNonce?: number;
  onExpandFileSidebar: (item: InlineFileItem) => void;
}) {
  const { snapshot, refreshSnapshot } = useAppState();
  const [filter, setFilter] = useState<FileFilter>("all");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [editingContent, setEditingContent] = useState(false);
  const [contentDraft, setContentDraft] = useState("");
  const [savingContent, setSavingContent] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");
  const [savingRename, setSavingRename] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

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
  const [hydratedDmBotMem, setHydratedDmBotMem] = useState<{ botId: string; general: string; priv: string } | null>(null);

  useEffect(() => {
    if (!dmBot || dmBot.isRemoteFriendBot) return;
    if (!isFieldOmitted(dmBot, "memoryGeneral") && !isFieldOmitted(dmBot, "memoryOwnerPrivate")) return;
    let cancelled = false;
    void desktopApi.fetchBotById(dmBot.id).then((full) => {
      if (cancelled || !full) return;
      setHydratedDmBotMem({
        botId: dmBot.id,
        general: full.memoryGeneral ?? "",
        priv: full.memoryOwnerPrivate ?? "",
      });
    });
    return () => {
      cancelled = true;
    };
  }, [dmBot?.id, dmBot?.isRemoteFriendBot, dmBot?.memoryGeneral, dmBot?.memoryOwnerPrivate]);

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
      const hydrated = hydratedDmBotMem?.botId === dmBot.id ? hydratedDmBotMem : null;
      list.push(
        {
          key: "norm:bot_general",
          category: "norm",
          title: "通用记忆",
          subtitle: dmBot.name,
          kind: "markdown",
          content: hydrated ? hydrated.general : dmBot.memoryGeneral ?? "",
        },
        {
          key: "norm:bot_private",
          category: "norm",
          title: "主人私密记忆",
          subtitle: dmBot.name,
          kind: "markdown",
          content: hydrated ? hydrated.priv : dmBot.memoryOwnerPrivate ?? "",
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
      const kindText =
        d.kind === "sheet"
          ? "表格"
          : d.kind === "code"
            ? "代码"
            : d.kind === "folder"
              ? "文件夹"
              : d.kind === "file"
                ? "文件"
                : d.kind === "pdf"
                  ? "PDF"
                  : "文档";
      list.push({
        key: `doc:${d.id}`,
        category: "doc",
        title: d.title,
        subtitle: `${kindText} · ${formatRelativeTime(d.updatedAt)}`,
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
  }, [project, group, dmBot, hydratedDmBotMem, snapshot.docs, snapshot.artifacts, snapshot.reviewDiffs, threadId, focusedDocId]);

  useEffect(() => {
    if (focusedDocId) {
      const targetKey = `doc:${focusedDocId}`;
      if (allFiles.some((f) => f.key === targetKey)) {
        setFilter("all");
        setSelectedKey(targetKey);
      }
    }
  }, [focusedDocId, focusedDocNonce, allFiles]);

  useEffect(() => {
    setSelectedKey(null);
    setEditingContent(false);
    setRenaming(false);
    setConfirmDelete(false);
  }, [threadId]);

  useEffect(() => {
    setEditingContent(false);
    setRenaming(false);
    setConfirmDelete(false);
  }, [selectedKey]);

  const selectedItem = useMemo(
    () => (selectedKey ? allFiles.find((f) => f.key === selectedKey) ?? null : null),
    [allFiles, selectedKey],
  );

  const visibleFiles = useMemo(
    () => (filter === "all" ? allFiles : allFiles.filter((f) => f.category === filter)),
    [allFiles, filter],
  );

  if (selectedItem) {
    const canEdit = Boolean(selectedItem.doc && selectedItem.kind !== "sheet");
    const canRename = Boolean(selectedItem.doc || selectedItem.artifact?.localFilePath);
    const canDelete = Boolean(selectedItem.doc);

    const handleSaveInlineContent = async () => {
      if (!selectedItem.doc || savingContent) return;
      setSavingContent(true);
      try {
        const ok = await desktopApi.patchDoc(selectedItem.doc.id, { content: contentDraft });
        if (ok) {
          await refreshSnapshot();
          setEditingContent(false);
        }
      } finally {
        setSavingContent(false);
      }
    };

    const handleCommitInlineRename = async () => {
      const trimmed = renameDraft.trim();
      if (!trimmed || trimmed === selectedItem.title) {
        setRenaming(false);
        return;
      }
      setSavingRename(true);
      try {
        const ok = await renameInlineFileTarget(selectedItem, trimmed);
        if (ok) {
          await refreshSnapshot();
          setRenaming(false);
        }
      } finally {
        setSavingRename(false);
      }
    };

    const handleDeleteInline = async () => {
      if (!canDelete || deleting) return;
      setDeleting(true);
      try {
        const ok = await deleteInlineFileTarget(selectedItem);
        if (ok) {
          await refreshSnapshot();
          setSelectedKey(null);
          setConfirmDelete(false);
        }
      } finally {
        setDeleting(false);
      }
    };

    return (
      <div className="flex min-h-0 flex-1 flex-col px-2.5 pb-2.5 pt-2">
        {/* Compact Preview Header: 返回 + filename + 展开 */}
        <div
          className="mb-2 flex shrink-0 items-center justify-between gap-1.5 pb-2"
          style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
        >
          <button
            type="button"
            onClick={() => setSelectedKey(null)}
            className="inline-flex h-[24px] shrink-0 cursor-pointer items-center gap-1 rounded-[6px] border-0 bg-transparent px-1.5 text-[11px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
          >
            <ArrowLeft size={11.5} />
            <span>返回</span>
          </button>

          {renaming ? (
            <div
              className="flex min-w-0 flex-1 items-center gap-1 rounded-[6px] px-1.5 py-0.5"
              style={{
                background: "var(--bg-canvas)",
                border: "0.5px solid var(--edge-strong)",
              }}
            >
              <input
                autoFocus
                value={renameDraft}
                onChange={(e) => setRenameDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleCommitInlineRename();
                  if (e.key === "Escape") setRenaming(false);
                }}
                disabled={savingRename}
                className="min-w-0 flex-1 bg-transparent text-[11px] font-medium text-[var(--ink-primary)] outline-none"
              />
              <button
                type="button"
                aria-label="保存名称"
                onClick={() => void handleCommitInlineRename()}
                className="tp-icon-btn tp-icon-btn-sm"
              >
                <Check size={11} />
              </button>
            </div>
          ) : (
            <span className="min-w-0 flex-1 truncate text-center text-[11.5px] font-medium text-[var(--ink-primary)]">
              {selectedItem.title}
            </span>
          )}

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
            <span>展开</span>
          </button>
        </div>

        {/* File Actions Bar: 编辑 / 重命名 / 删除 */}
        {canEdit || canRename || canDelete ? (
          <div className="mb-2 flex shrink-0 items-center justify-end gap-1">
            {editingContent ? (
              <>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={savingContent}
                  onClick={() => {
                    setContentDraft(selectedItem.content);
                    setEditingContent(false);
                  }}
                >
                  取消
                </Button>
                <Button
                  size="xs"
                  variant="primary"
                  disabled={savingContent}
                  onClick={() => void handleSaveInlineContent()}
                >
                  {savingContent ? "保存中…" : "保存"}
                </Button>
              </>
            ) : confirmDelete ? (
              <>
                <Button size="xs" variant="ghost" onClick={() => setConfirmDelete(false)}>
                  取消
                </Button>
                <Button
                  size="xs"
                  variant="danger"
                  disabled={deleting}
                  onClick={() => void handleDeleteInline()}
                >
                  {deleting ? "删除中…" : "确认删除"}
                </Button>
              </>
            ) : (
              <>
                {canEdit ? (
                  <button
                    type="button"
                    onClick={() => {
                      setContentDraft(selectedItem.content);
                      setEditingContent(true);
                    }}
                    className="tp-press inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-[6px] border-0 bg-transparent px-1.5 text-[10.5px] font-normal text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                  >
                    <Pencil size={10} />
                    <span>编辑</span>
                  </button>
                ) : null}
                {canRename && !renaming ? (
                  <button
                    type="button"
                    onClick={() => {
                      setRenameDraft(selectedItem.title);
                      setRenaming(true);
                    }}
                    className="tp-press inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-[6px] border-0 bg-transparent px-1.5 text-[10.5px] font-normal text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                  >
                    <span>重命名</span>
                  </button>
                ) : null}
                {canDelete ? (
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(true)}
                    className="tp-press inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-[6px] border-0 bg-transparent px-1.5 text-[10.5px] font-normal text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--status-danger)]"
                  >
                    <Trash2 size={10} />
                    <span>删除</span>
                  </button>
                ) : null}
              </>
            )}
          </div>
        ) : null}

        {/* Inline Preview / Editor Body */}
        <div
          className="min-h-0 flex-1 overflow-y-auto rounded-[10px] p-2.5"
          style={{
            background: "var(--bg-canvas)",
            border: "0.5px solid var(--edge-hairline)",
          }}
        >
          {editingContent ? (
            <textarea
              autoFocus
              rows={10}
              value={contentDraft}
              onChange={(e) => setContentDraft(e.target.value)}
              className="font-mono-code min-h-[200px] w-full resize-none border-0 bg-transparent text-[11.5px] leading-[1.55] text-[var(--ink-primary)] outline-none"
            />
          ) : (
            <FileContentPreview item={selectedItem} compact />
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 px-2.5 pb-2.5 pt-2">
      {/* Compact Filter Pills */}
      <div
        className="grid shrink-0 grid-cols-4 gap-0.5 rounded-full p-[3px]"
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
      <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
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
/* Unified Live Runtime Surface: 浏览器 · 终端 · 小程序 (+ ⋯ 控屏/沙箱)         */
/* -------------------------------------------------------------------------- */

const SCREEN_SUB_TABS: ReadonlyArray<{
  id: "browser" | "terminal" | "miniapp";
  label: string;
  Icon: typeof Globe;
}> = [
  { id: "browser", label: "浏览器", Icon: Globe },
  { id: "terminal", label: "终端", Icon: Terminal },
  { id: "miniapp", label: "小程序", Icon: AppWindow },
];

const OVERFLOW_SCREEN_ITEMS: ReadonlyArray<{
  kind: "host_screen" | "sandbox";
  label: string;
  subtitle: string;
  Icon: typeof Laptop;
}> = [
  { kind: "host_screen", label: "本机屏幕 (Computer Use)", subtitle: "本机实时控屏", Icon: Laptop },
  { kind: "sandbox", label: "隔离沙箱", subtitle: "容器与 Worktree", Icon: Box },
];

function InlineScreenPanel({
  threadId,
  activeSubTab,
  onSelectSubTab,
  panelVisible,
  sharedScreen,
  memberBots,
  screenDisplayMode,
  onSelectScreenKind,
  onUpdateSharedScreen,
  onChangeDisplayMode,
  onExpandSplitBrowser,
  onCloseSplitBrowser,
  splitBrowserOpen,
  pendingTerminalCommand,
  onConsumePendingTerminalCommand,
}: {
  threadId: string;
  activeSubTab: ScreenSubTab;
  onSelectSubTab: (sub: ScreenSubTab) => void;
  panelVisible: boolean;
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
  onExpandSplitBrowser?: () => void;
  onCloseSplitBrowser?: () => void;
  splitBrowserOpen?: boolean;
  pendingTerminalCommand?: { id: number; command: string } | null;
  onConsumePendingTerminalCommand?: () => void;
}) {
  const { snapshot, refreshSnapshot } = useAppState();
  const activeKind = sharedScreen?.activeKind ?? null;
  const isPoppedOut = activeKind !== null && screenDisplayMode !== "dock";
  const [controllingProcId, setControllingProcId] = useState<string | null>(null);
  const [processesExpanded, setProcessesExpanded] = useState(false);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [overflowKind, setOverflowKind] = useState<"host_screen" | "sandbox">("host_screen");
  const overflowRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!overflowOpen) return;
    const onDown = (e: MouseEvent) => {
      if (overflowRef.current && !overflowRef.current.contains(e.target as Node)) {
        setOverflowOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOverflowOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [overflowOpen]);

  const threadProcesses = useMemo(() => {
    const all = snapshot.processes ?? [];
    const scoped = all.filter((p) => !p.threadId || p.threadId === threadId);
    return scoped
      .sort((a, b) => {
        if (a.status === "running" && b.status !== "running") return -1;
        if (b.status === "running" && a.status !== "running") return 1;
        return (b.startedAt ?? 0) - (a.startedAt ?? 0);
      })
      .slice(0, 8);
  }, [snapshot.processes, threadId]);

  const runningProcCount = useMemo(
    () => threadProcesses.filter((p) => p.status === "running").length,
    [threadProcesses],
  );

  const handleControlProcess = async (procId: string, action: "stop" | "restart") => {
    if (controllingProcId) return;
    setControllingProcId(procId);
    try {
      await desktopApi.controlProcess(procId, action);
      await refreshSnapshot();
    } finally {
      setControllingProcId(null);
    }
  };

  const resolvedControlKind: SharedScreenKind =
    activeKind === "host_screen" || activeKind === "sandbox" || activeKind === "cloud_computer"
      ? activeKind
      : overflowKind;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Top (flex-1): Clean, Unobstructed Active Screen Canvas */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {/* Sub-tab 1: 浏览器 (Per-room background browser / Real Chrome CDP) */}
        {activeSubTab === "browser" ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <LiveBrowserPanel
              roomId={threadId}
              active={panelVisible && activeSubTab === "browser"}
              initialUrl={sharedScreen?.browserUrl}
              compact={true}
              onExpandSplitBrowser={onExpandSplitBrowser}
              onCloseSplitBrowser={onCloseSplitBrowser}
              splitBrowserOpen={splitBrowserOpen}
            />
          </div>
        ) : null}

        {/* Sub-tab 2: 终端 (Real Stateful PTY Terminal + 1-line running-processes toggle at bottom) */}
        {activeSubTab === "terminal" ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <LivePtyTerminalPanel
                threadId={threadId}
                active={panelVisible && activeSubTab === "terminal"}
                pendingCommand={pendingTerminalCommand}
                onConsumePendingCommand={onConsumePendingTerminalCommand}
              />
            </div>

            {threadProcesses.length > 0 ? (
              <div
                className="shrink-0"
                style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
              >
                {processesExpanded ? (
                  <div
                    className="max-h-[140px] overflow-y-auto px-2.5 pt-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                    style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
                  >
                    {threadProcesses.map((proc, idx) => {
                      const isRunning = proc.status === "running";
                      const busy = controllingProcId === proc.id;
                      return (
                        <div
                          key={proc.id}
                          className="flex items-center justify-between gap-2 py-1"
                          style={{
                            borderTop: idx > 0 ? "0.5px solid var(--edge-hairline)" : undefined,
                          }}
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-1.5">
                            <span
                              className={cn(
                                "h-1.5 w-1.5 shrink-0 rounded-full",
                                isRunning && "animate-pulse",
                              )}
                              style={{
                                background: isRunning ? "var(--status-online)" : "var(--ink-muted)",
                              }}
                            />
                            <span
                              className="font-mono-code truncate text-[10.5px] text-[var(--ink-primary)]"
                              title={proc.command || proc.title}
                            >
                              {proc.title || proc.command}
                            </span>
                          </div>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void handleControlProcess(proc.id, isRunning ? "stop" : "restart")
                            }
                            className="tp-press inline-flex h-[19px] shrink-0 cursor-pointer items-center rounded-[5px] border-0 bg-transparent px-1.5 text-[10px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)] disabled:opacity-40"
                          >
                            {isRunning ? "停止" : "重启"}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                ) : null}

                <button
                  type="button"
                  onClick={() => setProcessesExpanded((v) => !v)}
                  className="tp-press flex h-[28px] w-full cursor-pointer items-center justify-between gap-2 border-0 bg-transparent px-2.5 text-left text-[11px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span
                      className={cn(
                        "h-1.5 w-1.5 shrink-0 rounded-full",
                        runningProcCount > 0 && "animate-pulse",
                      )}
                      style={{
                        background:
                          runningProcCount > 0 ? "var(--status-online)" : "var(--ink-muted)",
                      }}
                    />
                    <span className="truncate font-medium text-[var(--ink-primary)]">
                      {runningProcCount > 0
                        ? `${runningProcCount} 个后台进程运行中`
                        : `${threadProcesses.length} 个后台进程`}
                    </span>
                  </span>
                  <ChevronDown
                    size={11.5}
                    className={cn(
                      "shrink-0 text-[var(--ink-muted)] transition-transform duration-150",
                      processesExpanded && "rotate-180",
                    )}
                  />
                </button>
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Sub-tab 3: 小程序 (Direct MiniApp Surface & Switcher) */}
        {activeSubTab === "miniapp" ? (
          <div className="group/miniapp relative flex min-h-0 flex-1 flex-col overflow-hidden">
            {activeKind === "miniapp" && screenDisplayMode !== "dock" ? (
              <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center select-none">
                <span className="text-[11px] font-medium text-[var(--ink-secondary)]">
                  小程序已在右侧栏中展开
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
                kind="miniapp"
                sharedScreen={sharedScreen}
                memberBots={memberBots}
                compact={true}
                onUpdateSharedScreen={onUpdateSharedScreen}
              />
            )}

            {!(activeKind === "miniapp" && screenDisplayMode !== "dock") ? (
              <div
                className="pointer-events-none absolute top-1.5 right-1.5 z-30 flex items-center gap-0.5 rounded-full p-0.5 opacity-0 backdrop-blur-md transition-opacity duration-150 group-hover/miniapp:pointer-events-auto group-hover/miniapp:opacity-100"
                style={{
                  background: "rgba(18, 18, 20, 0.78)",
                  border: "0.5px solid rgba(255, 255, 255, 0.16)",
                }}
              >
                <button
                  type="button"
                  title="在右侧分屏展开小程序"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (activeKind !== "miniapp") {
                      onSelectScreenKind("miniapp");
                    }
                    onChangeDisplayMode(screenDisplayMode === "sidebar" ? "dock" : "sidebar");
                  }}
                  className="tp-press inline-flex h-[22px] cursor-pointer items-center gap-0.5 rounded-full border-0 bg-transparent px-2 text-[10px] font-normal text-white/85 outline-none transition-colors hover:bg-white/15 hover:text-white"
                >
                  <Maximize2 size={10} strokeWidth={1.85} />
                  <span>展开</span>
                </button>
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Overflow / Backward-Compat View: 本机屏幕 (Computer Use) or 隔离沙箱 */}
        {activeSubTab === "control" ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              {isPoppedOut ? (
                <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center select-none">
                  <span className="text-[11px] font-medium text-[var(--ink-secondary)]">
                    已在右侧栏中展开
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
                  kind={resolvedControlKind}
                  sharedScreen={sharedScreen}
                  memberBots={memberBots}
                  compact={true}
                  onUpdateSharedScreen={onUpdateSharedScreen}
                />
              )}
            </div>

            <div
              className="flex shrink-0 items-center justify-between gap-2 px-2.5 py-1.5"
              style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
            >
              <span className="truncate text-[11px] font-medium text-[var(--ink-primary)]">
                {resolvedControlKind === "sandbox"
                  ? "隔离沙箱"
                  : resolvedControlKind === "cloud_computer"
                    ? "后台电脑"
                    : "本机屏幕 (Computer Use)"}
              </span>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    if (activeKind !== resolvedControlKind) {
                      onSelectScreenKind(resolvedControlKind);
                    }
                    onChangeDisplayMode(screenDisplayMode === "sidebar" ? "dock" : "sidebar");
                  }}
                  className="tp-press inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-[6px] border-0 bg-transparent px-1.5 text-[10.5px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                >
                  <Maximize2 size={10} />
                  <span>{screenDisplayMode === "sidebar" ? "收回" : "展开"}</span>
                </button>
                <button
                  type="button"
                  title="关闭并返回浏览器"
                  onClick={() => {
                    onSelectScreenKind(null);
                    onSelectSubTab("browser");
                  }}
                  className="tp-press inline-flex h-[22px] w-[22px] cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent text-[var(--ink-tertiary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                >
                  <X size={11.5} />
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </div>

      {/* Bottom (pinned compact dock bar): Screen Type Selector (浏览器 | 终端 | 小程序 | ⋯) */}
      <div
        role="tablist"
        aria-label="屏幕子视图"
        className="flex shrink-0 items-center gap-0.5 bg-[var(--bg-elevated)] px-2 py-1.5"
        style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="grid min-w-0 flex-1 grid-cols-3 gap-0.5">
          {SCREEN_SUB_TABS.map(({ id, label, Icon }) => {
            const active = activeSubTab === id;
            const showDot = id === "terminal" && runningProcCount > 0;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setOverflowOpen(false);
                  onSelectSubTab(id);
                }}
                className={cn(
                  "tp-press relative flex h-[26px] cursor-pointer items-center justify-center gap-1 rounded-[7px] border-0 px-1.5 text-[11px] outline-none transition-colors",
                  active
                    ? "bg-[var(--bg-active)] font-medium text-[var(--ink-primary)]"
                    : "bg-transparent font-normal text-[var(--ink-tertiary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]",
                )}
              >
                <Icon size={11.5} strokeWidth={1.8} className="shrink-0" />
                <span className="truncate">{label}</span>
                {showDot ? (
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full animate-pulse"
                    style={{ background: "var(--status-online)" }}
                  />
                ) : null}
              </button>
            );
          })}
        </div>

        {/* Overflow ⋯ menu (opens upward from bottom bar) for 本机屏幕 & 隔离沙箱 */}
        <div ref={overflowRef} className="relative shrink-0">
          <button
            type="button"
            title="更多屏幕（本机控屏 / 隔离沙箱）"
            aria-label="更多屏幕选项"
            aria-haspopup="menu"
            aria-expanded={overflowOpen}
            onClick={() => setOverflowOpen((v) => !v)}
            className={cn(
              "tp-press inline-flex h-[26px] w-[24px] cursor-pointer items-center justify-center rounded-[7px] border-0 outline-none transition-colors",
              activeSubTab === "control" || overflowOpen
                ? "bg-[var(--bg-active)] text-[var(--ink-primary)]"
                : "bg-transparent text-[var(--ink-tertiary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]",
            )}
          >
            <MoreHorizontal size={13} strokeWidth={1.9} />
          </button>

          {overflowOpen ? (
            <div
              role="menu"
              aria-label="扩展屏幕"
              className="tp-popover absolute right-0 bottom-full z-40 mb-1.5 w-[192px] rounded-[10px] p-1"
              style={{
                background: "var(--bg-elevated)",
                border: "0.5px solid var(--edge-hairline)",
                boxShadow: "var(--shadow-popover)",
              }}
            >
              {OVERFLOW_SCREEN_ITEMS.map(({ kind, label, subtitle, Icon }) => {
                const isSelected = activeSubTab === "control" && resolvedControlKind === kind;
                return (
                  <button
                    key={kind}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setOverflowKind(kind);
                      setOverflowOpen(false);
                      onSelectScreenKind(kind);
                      onSelectSubTab("control");
                    }}
                    className={cn(
                      "tp-press flex w-full cursor-pointer items-center gap-2 rounded-[7px] border-0 px-2 py-1.5 text-left transition-colors",
                      isSelected
                        ? "bg-[var(--bg-active)] text-[var(--ink-primary)]"
                        : "bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]",
                    )}
                  >
                    <Icon size={12.5} strokeWidth={1.8} className="shrink-0" />
                    <div className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-[11.5px] font-medium leading-tight">
                        {label}
                      </span>
                      <span className="truncate text-[10px] text-[var(--ink-muted)]">
                        {subtitle}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Inline Tasks Panel (进行中 / 定时 / 已完成 + per-task 停止)                  */
/* -------------------------------------------------------------------------- */

export const DOCK_FOCUS_TASK_EVENT = "3pace:focus-dock-task";

export function focusTask(runIdOrMsgId: string): void {
  if (typeof window === "undefined") return;
  const target = runIdOrMsgId.trim();
  if (!target) return;
  window.dispatchEvent(new CustomEvent(DOCK_FOCUS_TASK_EVENT, { detail: { target } }));
}

function InlineTasksPanel({
  focusedBotId,
  focusedTaskTarget,
  focusedTaskNonce,
}: {
  focusedBotId?: string | null;
  focusedTaskTarget?: string | null;
  focusedTaskNonce?: number;
}) {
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
  const [firingWakeupIds, setFiringWakeupIds] = useState<Record<string, boolean>>({});
  const [cancellingWakeupIds, setCancellingWakeupIds] = useState<Record<string, boolean>>({});

  const thread = snapshot.threads.find((t) => t.id === activeThreadId) ?? snapshot.threads[0];
  const botById = useMemo(() => new Map(snapshot.bots.map((b) => [b.id, b])), [snapshot.bots]);

  const { activeTasks, completedTasks } = useMemo(() => {
    const nowMs = Date.now();
    const rawPool = deriveThreadTaskLines(thread?.id, snapshot.taskLines, snapshot.messagesByThread);
    const pool = rawPool.map((t) => {
      if (t.status === "running" && nowMs - (t.updatedAt ?? t.createdAt ?? 0) > 30 * 60_000) {
        return { ...t, status: "done" as const, completedAt: t.completedAt ?? t.updatedAt ?? nowMs };
      }
      return t;
    });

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
  }, [snapshot.taskLines, snapshot.messagesByThread, thread, focusedBotId]);

  useEffect(() => {
    const target = focusedTaskTarget?.trim();
    if (!target) return;
    const matchesTarget = (t: TaskLineItem) =>
      t.id === target ||
      t.cardMessageId === target ||
      t.liveTaskCard?.taskLineId === target;
    const activeMatch = activeTasks.find(matchesTarget);
    if (activeMatch) {
      setActiveTab("active");
      setExpandedTaskIds((prev) => ({ ...prev, [activeMatch.id]: true }));
      return;
    }
    const doneMatch = completedTasks.find(matchesTarget);
    if (doneMatch) {
      setActiveTab("done");
      setExpandedTaskIds((prev) => ({ ...prev, [doneMatch.id]: true }));
    }
  }, [focusedTaskTarget, focusedTaskNonce, activeTasks, completedTasks]);

  const pendingApprovals = useMemo(() => {
    if (!thread) return [];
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
      if (n.threadId !== thread.id) continue;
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

  const pendingWakeups = useMemo(
    () =>
      thread
        ? (snapshot.wakeups ?? []).filter(
            (w) => w.threadId === thread.id && w.status === "pending",
          )
        : [],
    [snapshot.wakeups, thread],
  );

  const threadMessages = useMemo(
    () => (thread ? (snapshot.messagesByThread[thread.id] ?? []) : []),
    [snapshot.messagesByThread, thread],
  );

  const handleFireWakeup = async (wakeupId: string) => {
    if (firingWakeupIds[wakeupId]) return;
    setFiringWakeupIds((prev) => ({ ...prev, [wakeupId]: true }));
    try {
      await desktopApi.fireWakeup(wakeupId);
      await refreshSnapshot();
    } finally {
      setFiringWakeupIds((prev) => ({ ...prev, [wakeupId]: false }));
    }
  };

  const handleCancelWakeup = async (wakeupId: string) => {
    if (cancellingWakeupIds[wakeupId]) return;
    setCancellingWakeupIds((prev) => ({ ...prev, [wakeupId]: true }));
    try {
      await desktopApi.cancelWakeup(wakeupId);
      await refreshSnapshot();
    } finally {
      setCancellingWakeupIds((prev) => ({ ...prev, [wakeupId]: false }));
    }
  };

  const activeBadgeCount = activeTasks.length + pendingApprovals.length + pendingWakeups.length;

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
    const jumpMessageId = thread ? resolveTaskMessageId(task, threadMessages) : null;

    const toggleExpanded = () => {
      if (!hasDetails) return;
      setExpandedTaskIds((prev) => ({ ...prev, [task.id]: !isExpanded }));
    };

    return (
      <div key={task.id} className="flex flex-col">
        <div
          role={hasDetails ? "button" : undefined}
          tabIndex={hasDetails ? 0 : undefined}
          onClick={toggleExpanded}
          onKeyDown={
            hasDetails
              ? (e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    toggleExpanded();
                  }
                }
              : undefined
          }
          className={cn(
            "flex w-full min-w-0 items-start gap-2 rounded-[10px] px-2 py-2 text-left transition-colors outline-none",
            hasDetails ? "cursor-pointer hover:bg-[var(--bg-subtle)]" : "cursor-default",
          )}
        >
          <div className="mt-0.5 shrink-0">
            <TaskBotBadge bot={bot} status={task.status} />
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="flex items-start justify-between gap-1.5">
              <span
                className={cn(
                  "min-w-0 flex-1 break-words text-[12px] leading-[1.4] text-[var(--ink-primary)] line-clamp-2",
                  variant === "active" ? "font-medium" : "font-normal",
                )}
              >
                {task.title}
              </span>
              <span className="-mt-[3px] flex shrink-0 items-center gap-1">
                <span className="tp-tabular text-[10px] text-[var(--ink-muted)]">
                  {ratioLabel}
                </span>
                {thread && jumpMessageId ? (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      dispatchJumpToMessage(thread.id, jumpMessageId);
                    }}
                    title="前往气泡"
                    aria-label="前往气泡"
                    className="tp-press inline-flex h-[26px] w-[26px] shrink-0 cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent p-0 text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                  >
                    <ArrowUpRight size={14} strokeWidth={1.9} />
                  </button>
                ) : null}
                {variant === "active" && isActiveTask ? (
                  <button
                    type="button"
                    disabled={isStopping}
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleStopTaskLine(task.id);
                    }}
                    title="停止任务"
                    aria-label="停止任务"
                    className="tp-press inline-flex h-[26px] w-[26px] shrink-0 cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent p-0 transition-colors hover:bg-[color-mix(in_srgb,var(--status-danger)_12%,transparent)] disabled:opacity-45"
                    style={{ color: "var(--status-danger)" }}
                  >
                    {isStopping ? (
                      <Loader2 size={12} className="animate-spin" />
                    ) : (
                      <Square size={10} fill="currentColor" strokeWidth={1.6} />
                    )}
                  </button>
                ) : null}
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
    <div className="flex min-h-0 flex-1 flex-col pt-2">
      <div className="shrink-0 px-2.5 pb-2">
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

      <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-1.5 pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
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
                  const approvalMsgId = item.actionCardId
                    ? threadMessages.find((m) => m.actionCard?.id === item.actionCardId)?.id ?? null
                    : null;
                  return (
                    <div
                      key={item.key}
                      className="flex flex-col gap-1.5 rounded-[10px] px-2 py-2 hover:bg-[var(--bg-subtle)]"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          if (approvalMsgId) {
                            dispatchJumpToMessage(item.threadId, approvalMsgId);
                          } else if (item.threadId !== activeThreadId) {
                            openThread(item.threadId);
                          }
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

            {pendingWakeups.length > 0 ? (
              <div className="flex flex-col gap-1 pb-1">
                <div className="flex items-center justify-between px-2 pt-0.5 text-[10.5px] font-medium text-[var(--ink-muted)]">
                  <span className="inline-flex items-center gap-1">
                    <Bell size={10.5} strokeWidth={2} />
                    <span>待唤醒</span>
                  </span>
                  <span className="tp-tabular">{pendingWakeups.length}</span>
                </div>
                {pendingWakeups.map((w) => {
                  const subBot = botById.get(w.subscriberBotId);
                  const isFiring = Boolean(firingWakeupIds[w.id]);
                  const isCancelling = Boolean(cancellingWakeupIds[w.id]);
                  return (
                    <div
                      key={w.id}
                      className="flex flex-col gap-1.5 rounded-[10px] px-2 py-2 hover:bg-[var(--bg-subtle)]"
                    >
                      <div className="flex items-start gap-2">
                        <div className="mt-0.5 shrink-0">
                          <BotAvatar bot={subBot} size={20} bleed={false} />
                        </div>
                        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="truncate text-[11.5px] font-medium text-[var(--ink-primary)]">
                              {subBot?.name || w.subscriberBotName}
                            </span>
                            <span className="flex shrink-0 items-center gap-1">
                              <span
                                className="shrink-0 rounded-full px-1.5 py-[1px] text-[9.5px] text-[var(--ink-secondary)]"
                                style={{
                                  background: "var(--bg-subtle)",
                                  border: "0.5px solid var(--edge-hairline)",
                                }}
                              >
                                {formatWakeupTriggerLabel(w)}
                              </span>
                              {thread && w.cardMessageId ? (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    dispatchJumpToMessage(thread.id, w.cardMessageId!);
                                  }}
                                  title="前往气泡"
                                  aria-label="前往气泡"
                                  className="tp-press inline-flex h-[26px] w-[26px] shrink-0 cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent p-0 text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                                >
                                  <ArrowUpRight size={14} strokeWidth={1.9} />
                                </button>
                              ) : null}
                            </span>
                          </div>
                          {w.instruction ? (
                            <p className="m-0 line-clamp-2 text-[10.5px] leading-[1.4] text-[var(--ink-tertiary)]">
                              {w.instruction}
                            </p>
                          ) : null}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 pl-7">
                        <button
                          type="button"
                          disabled={isFiring || isCancelling}
                          onClick={() => void handleFireWakeup(w.id)}
                          className="tp-press inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-[6px] border-0 px-2 text-[10.5px] font-medium disabled:opacity-50"
                          style={{
                            background: "var(--ink-primary)",
                            color: "var(--bg-canvas)",
                          }}
                        >
                          <Zap size={9.5} strokeWidth={2.2} />
                          <span>{isFiring ? "唤醒中" : "立即唤醒"}</span>
                        </button>
                        <button
                          type="button"
                          disabled={isFiring || isCancelling}
                          onClick={() => void handleCancelWakeup(w.id)}
                          className="tp-press inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-[6px] border-0 px-2 text-[10.5px] font-normal text-[var(--ink-secondary)] disabled:opacity-50"
                          style={{ background: "var(--bg-subtle)" }}
                        >
                          <X size={9.5} strokeWidth={2} />
                          <span>{isCancelling ? "取消中" : "取消"}</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : null}

            {activeTasks.length > 0 ? (
              <div className="flex flex-col gap-0.5">
                {activeTasks.map((task) => renderTaskCard(task, "active"))}
              </div>
            ) : pendingApprovals.length === 0 && pendingWakeups.length === 0 ? (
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
/* DockMembersTab (Humans ALWAYS First + DM Add Member -> Auto-Create Group)  */
/* -------------------------------------------------------------------------- */

function DockMembersTab({
  threadId,
  onMentionBot,
}: {
  threadId: string;
  onMentionBot?: (botName: string) => void;
}) {
  const { snapshot, updateGroup, updateProject, updateBot, refreshSnapshot, openThread } = useAppState();
  const [showAddExisting, setShowAddExisting] = useState(false);
  const [quickCreateBotOpen, setQuickCreateBotOpen] = useState(false);

  // Inline Identity Rename & Bot Appearance Modal
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [savingTitle, setSavingTitle] = useState(false);
  const [appearanceModalOpen, setAppearanceModalOpen] = useState(false);

  // DM -> Auto-Create Group picker state
  const [dmPickerOpen, setDmPickerOpen] = useState(false);
  const [dmSelectedFriendIds, setDmSelectedFriendIds] = useState<string[]>([]);
  const [dmSelectedBotIds, setDmSelectedBotIds] = useState<string[]>([]);
  const [dmGroupNameDraft, setDmGroupNameDraft] = useState("");
  const [creatingGroup, setCreatingGroup] = useState(false);

  useEffect(() => {
    setShowAddExisting(false);
    setDmPickerOpen(false);
    setDmSelectedFriendIds([]);
    setDmSelectedBotIds([]);
    setDmGroupNameDraft("");
    setEditingTitle(false);
    setAppearanceModalOpen(false);
  }, [threadId]);

  const thread = useMemo(
    () => snapshot.threads.find((t) => t.id === threadId),
    [snapshot.threads, threadId],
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
  const isTeamGroup = Boolean(group?.projectId && project);
  const localTeamRole = useMemo(
    () => resolveLocalTeamRole(project, snapshot.me),
    [project, snapshot.me],
  );
  const isGroupOwner = useMemo(
    () => resolveIsGroupOwner(group, project, snapshot.me),
    [group, project, snapshot.me],
  );
  const canInviteHumans = !isTeamGroup || localTeamRole === "owner" || localTeamRole === "admin";
  const canKickHuman = useCallback(
    (friendId: string, friendNodeId?: string | null) => {
      if (!isTeamGroup) return true;
      if (localTeamRole === "member") return false;
      const targetRole = resolveTeamMemberRole(project, friendId, friendNodeId);
      if (localTeamRole === "admin") return targetRole === "member";
      return targetRole !== "owner";
    },
    [isTeamGroup, localTeamRole, project],
  );
  const botMap = useMemo(() => new Map(snapshot.bots.map((b) => [b.id, b])), [snapshot.bots]);

  const memberBots = useMemo(
    () =>
      group
        ? group.memberBotIds.map((id) => botMap.get(id)).filter((b): b is Bot => Boolean(b))
        : dmBot
          ? [dmBot]
          : [],
    [group, dmBot, botMap],
  );

  const ownMemberBots = useMemo(
    () => memberBots.filter((b) => !b.isRemoteFriendBot),
    [memberBots],
  );
  const remoteMemberBots = useMemo(
    () => memberBots.filter((b) => Boolean(b.isRemoteFriendBot)),
    [memberBots],
  );

  const acceptedFriends = useMemo(
    () =>
      snapshot.friends.filter(
        (f) => f.status !== "pending_in" && f.status !== "pending_out",
      ),
    [snapshot.friends],
  );

  const scopedHumanCandidates = useMemo(() => {
    if (!group) return [];
    const inGroupSet = new Set(group.memberFriendIds);
    if (isTeamGroup && project) {
      if (canInviteHumans) {
        // Owner/admin can pull any accepted friend (and auto-add them to the team if not already a member)
        return snapshot.friends.filter(
          (f) => inGroupSet.has(f.id) || (f.status !== "pending_in" && f.status !== "pending_out"),
        );
      }
      const allowedSet = new Set(project.memberFriendIds);
      return snapshot.friends.filter((f) => inGroupSet.has(f.id) || allowedSet.has(f.id));
    }
    return snapshot.friends.filter(
      (f) => inGroupSet.has(f.id) || (f.status !== "pending_in" && f.status !== "pending_out"),
    );
  }, [group, isTeamGroup, project, canInviteHumans, snapshot.friends]);

  const groupFriends = useMemo(
    () => (group ? snapshot.friends.filter((f) => group.memberFriendIds.includes(f.id)) : []),
    [group, snapshot.friends],
  );

  const availableFriendsToPull = useMemo(() => {
    if (!group || !canInviteHumans) return [];
    return acceptedFriends.filter((f) => !group.memberFriendIds.includes(f.id));
  }, [group, canInviteHumans, acceptedFriends]);

  const handleInviteFriendToGroup = useCallback(
    async (friendId: string) => {
      if (!group) return;
      if (
        isTeamGroup &&
        project &&
        canInviteHumans &&
        !(project.memberFriendIds ?? []).includes(friendId)
      ) {
        await updateProject(project.id, {
          memberFriendIds: Array.from(new Set([...(project.memberFriendIds ?? []), friendId])),
        });
      }
      await updateGroup(group.id, {
        memberFriendIds: Array.from(new Set([...group.memberFriendIds, friendId])),
      });
    },
    [group, isTeamGroup, project, canInviteHumans, updateProject, updateGroup],
  );

  const availableBotsToPull = useMemo(() => {
    if (!group) return [];
    return snapshot.bots.filter(
      (b) => !b.isRemoteFriendBot && !group.memberBotIds.includes(b.id),
    );
  }, [group, snapshot.bots]);

  // DM candidate pools (Humans FIRST, excluding current DM target)
  const dmCandidateFriends = useMemo(
    () => snapshot.friends.filter((f) => f.id !== dmFriend?.id),
    [snapshot.friends, dmFriend?.id],
  );
  const dmCandidateBots = useMemo(
    () => snapshot.bots.filter((b) => !b.isRemoteFriendBot && b.id !== dmBot?.id),
    [snapshot.bots, dmBot?.id],
  );

  const handleCreateGroupFromDm = async () => {
    if (creatingGroup) return;
    const totalAdded = dmSelectedFriendIds.length + dmSelectedBotIds.length;
    if (totalAdded === 0) return;

    const memberFriendIds = Array.from(
      new Set([...(dmFriend ? [dmFriend.id] : []), ...dmSelectedFriendIds]),
    );
    const memberBotIds = Array.from(
      new Set([...(dmBot ? [dmBot.id] : []), ...dmSelectedBotIds]),
    );

    const participantNames: string[] = [];
    if (dmFriend) participantNames.push(dmFriend.name);
    for (const fid of dmSelectedFriendIds) {
      const f = snapshot.friends.find((x) => x.id === fid);
      if (f) participantNames.push(f.name);
    }
    if (dmBot) participantNames.push(dmBot.name);
    for (const bid of dmSelectedBotIds) {
      const b = botMap.get(bid);
      if (b) participantNames.push(b.name);
    }

    const defaultName =
      participantNames.length <= 3
        ? participantNames.join("、")
        : `${participantNames.slice(0, 3).join("、")} 等`;
    const finalName = dmGroupNameDraft.trim() || defaultName || "协作群聊";

    setCreatingGroup(true);
    try {
      const res = await desktopApi.createGroup({
        name: finalName,
        projectId: null,
        memberFriendIds,
        memberBotIds,
      });
      await refreshSnapshot();
      setDmPickerOpen(false);
      setDmSelectedFriendIds([]);
      setDmSelectedBotIds([]);
      setDmGroupNameDraft("");
      if (res.threadId) {
        openThread(res.threadId);
      }
    } finally {
      setCreatingGroup(false);
    }
  };

  const canRename = Boolean(group || (dmBot && !dmBot.isRemoteFriendBot));
  const displayTitle = group ? group.name : dmBot ? dmBot.name : thread?.title ?? "";

  const commitRename = async () => {
    const trimmed = titleDraft.trim();
    if (!trimmed || trimmed === displayTitle) {
      setEditingTitle(false);
      return;
    }
    setSavingTitle(true);
    try {
      if (group) {
        await updateGroup(group.id, { name: trimmed });
      } else if (dmBot && !dmBot.isRemoteFriendBot) {
        await updateBot(dmBot.id, { name: trimmed });
      }
      setEditingTitle(false);
    } finally {
      setSavingTitle(false);
    }
  };

  if (!group) {
    const dmTotalPicked = dmSelectedFriendIds.length + dmSelectedBotIds.length;

    return (
      <div className="flex flex-col gap-3">
        {dmBot ? (
          <div
            className="flex flex-col gap-2.5 rounded-[13px] p-3"
            style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                {!dmBot.isRemoteFriendBot ? (
                  <button
                    type="button"
                    title="点击更换机器人形象"
                    aria-label={`更换 ${dmBot.name} 形象`}
                    onClick={() => setAppearanceModalOpen(true)}
                    className="tp-press shrink-0 cursor-pointer rounded-full border-0 bg-transparent p-0 transition-transform hover:scale-105"
                  >
                    <BotAvatar bot={dmBot} size={40} />
                  </button>
                ) : (
                  <BotAvatar bot={dmBot} size={40} />
                )}
                <div className="min-w-0 flex-1">
                  {editingTitle ? (
                    <div
                      className="flex items-center gap-1 rounded-[8px] px-2 py-0.5"
                      style={{
                        background: "var(--bg-canvas)",
                        border: "0.5px solid var(--edge-strong)",
                      }}
                    >
                      <input
                        autoFocus
                        value={titleDraft}
                        onChange={(e) => setTitleDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") void commitRename();
                          if (e.key === "Escape") setEditingTitle(false);
                        }}
                        disabled={savingTitle}
                        className="min-w-0 flex-1 bg-transparent text-[13px] font-medium text-[var(--ink-primary)] outline-none"
                      />
                      <button
                        type="button"
                        aria-label="保存名称"
                        onClick={() => void commitRename()}
                        className="tp-icon-btn tp-icon-btn-sm"
                      >
                        <Check size={12.5} />
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-[13.5px] font-medium text-[var(--ink-primary)]">
                        {dmBot.name}
                      </span>
                      {canRename ? (
                        <button
                          type="button"
                          aria-label="修改名称"
                          title="修改名称"
                          onClick={() => {
                            setTitleDraft(displayTitle);
                            setEditingTitle(true);
                          }}
                          className="tp-icon-btn tp-icon-btn-sm shrink-0"
                        >
                          <Pencil size={11.5} />
                        </button>
                      ) : null}
                      {dmBot.isRemoteFriendBot ? (
                        <span
                          className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-normal text-[var(--ink-secondary)]"
                          style={{
                            background: "var(--bg-subtle)",
                            border: "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          来自 {dmBot.ownerName || "好友"}
                        </span>
                      ) : null}
                    </div>
                  )}
                  <div className="truncate text-[11px] text-[var(--ink-tertiary)]">
                    {dmBot.title || "AI 成员"} · {formatModelLabel(dmBot.model)}
                  </div>
                </div>
              </div>
              <Badge tone={dmBot.busy ? "online" : "neutral"}>
                {dmBot.busy ? "思考中" : "在线"}
              </Badge>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              {!dmBot.isRemoteFriendBot ? (
                <Button
                  size="xs"
                  variant="secondary"
                  onClick={() => setAppearanceModalOpen(true)}
                >
                  <Sparkles size={11} />
                  <span>更换形象</span>
                </Button>
              ) : null}
              <Button
                size="xs"
                variant={dmPickerOpen ? "primary" : "secondary"}
                onClick={() => setDmPickerOpen((v) => !v)}
                className="flex-1"
              >
                <UserPlus size={11.5} />
                <span>{dmPickerOpen ? "收起添加成员" : "+ 添加成员发起群聊"}</span>
              </Button>
            </div>

            {!dmBot.isRemoteFriendBot ? (
              <BotAppearanceModal
                open={appearanceModalOpen}
                bot={dmBot}
                onClose={() => setAppearanceModalOpen(false)}
                onSave={async (patch) => {
                  await updateBot(dmBot.id, patch);
                }}
              />
            ) : null}
          </div>
        ) : dmFriend ? (
          <div
            className="flex flex-col gap-2.5 rounded-[13px] p-3"
            style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-2.5">
                <PersonAvatar
                  name={dmFriend.name}
                  avatarUrl={dmFriend.avatarUrl}
                  size={36}
                  online={dmFriend.status === "online"}
                />
                <div className="min-w-0">
                  <div className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                    {dmFriend.name}
                  </div>
                  <div className="font-mono-code truncate text-[10.5px] text-[var(--ink-tertiary)]">
                    {dmFriend.irohNodeId}
                  </div>
                </div>
              </div>
              <Badge tone={dmFriend.status === "online" ? "online" : "neutral"}>
                {dmFriend.status === "online" ? "在线" : "离线"}
              </Badge>
            </div>
            <Button
              size="xs"
              variant={dmPickerOpen ? "primary" : "secondary"}
              onClick={() => setDmPickerOpen((v) => !v)}
              className="w-full"
            >
              <UserPlus size={11.5} />
              <span>{dmPickerOpen ? "收起添加成员" : "+ 添加成员发起群聊"}</span>
            </Button>
          </div>
        ) : null}

        {/* DM Add Member -> Auto-Create Group Picker */}
        {(dmBot || dmFriend) && dmPickerOpen ? (
          <div className="flex flex-col gap-2">
            <div
              className="flex flex-col gap-3 rounded-[12px] p-2.5"
              style={{
                background: "var(--bg-canvas)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
                <div className="text-[11px] leading-[1.45] text-[var(--ink-tertiary)]">
                  选择好友或机器人后将自动包含「{dmFriend?.name ?? dmBot?.name}」创建新群聊
                </div>

                {/* Section 1: 好友 (Humans ALWAYS First) */}
                <div className="flex flex-col gap-1">
                  <span className="px-0.5 text-[11px] font-medium text-[var(--ink-secondary)]">
                    好友 ({dmCandidateFriends.length})
                  </span>
                  {dmCandidateFriends.length === 0 ? (
                    <span className="px-0.5 text-[11px] text-[var(--ink-muted)]">
                      暂无可添加的好友
                    </span>
                  ) : (
                    <div className="flex flex-col gap-0.5">
                      {dmCandidateFriends.map((fr) => {
                        const checked = dmSelectedFriendIds.includes(fr.id);
                        return (
                          <button
                            key={fr.id}
                            type="button"
                            role="checkbox"
                            aria-checked={checked}
                            onClick={() =>
                              setDmSelectedFriendIds((prev) =>
                                checked ? prev.filter((id) => id !== fr.id) : [...prev, fr.id],
                              )
                            }
                            className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[8px] border-0 bg-transparent px-1.5 py-1.5 text-left transition-colors hover:bg-[var(--bg-subtle)]"
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              <span
                                aria-hidden="true"
                                className="inline-flex h-[15px] w-[15px] shrink-0 items-center justify-center rounded-[4px] transition-colors"
                                style={{
                                  background: checked ? "var(--ink-primary)" : "transparent",
                                  border: checked
                                    ? "1px solid var(--ink-primary)"
                                    : "1px solid var(--edge-strong)",
                                  color: "var(--bg-canvas)",
                                }}
                              >
                                {checked ? <Check size={10} strokeWidth={2.5} /> : null}
                              </span>
                              <PersonAvatar
                                name={fr.name}
                                avatarUrl={fr.avatarUrl}
                                size={22}
                                online={fr.status === "online"}
                              />
                              <span className="truncate text-[12px] font-medium text-[var(--ink-primary)]">
                                {fr.name}
                              </span>
                            </span>
                            <span className="shrink-0 text-[10px] text-[var(--ink-muted)]">
                              {fr.status === "online" ? "在线" : "离线"}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Section 2: 机器人 */}
                <div
                  className="flex flex-col gap-1 pt-2"
                  style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                >
                  <span className="px-0.5 text-[11px] font-medium text-[var(--ink-secondary)]">
                    机器人 ({dmCandidateBots.length})
                  </span>
                  {dmCandidateBots.length === 0 ? (
                    <span className="px-0.5 text-[11px] text-[var(--ink-muted)]">
                      暂无可添加的机器人
                    </span>
                  ) : (
                    <div className="flex flex-col gap-0.5">
                      {dmCandidateBots.map((b) => {
                        const checked = dmSelectedBotIds.includes(b.id);
                        return (
                          <button
                            key={b.id}
                            type="button"
                            role="checkbox"
                            aria-checked={checked}
                            onClick={() =>
                              setDmSelectedBotIds((prev) =>
                                checked ? prev.filter((id) => id !== b.id) : [...prev, b.id],
                              )
                            }
                            className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[8px] border-0 bg-transparent px-1.5 py-1.5 text-left transition-colors hover:bg-[var(--bg-subtle)]"
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              <span
                                aria-hidden="true"
                                className="inline-flex h-[15px] w-[15px] shrink-0 items-center justify-center rounded-[4px] transition-colors"
                                style={{
                                  background: checked ? "var(--ink-primary)" : "transparent",
                                  border: checked
                                    ? "1px solid var(--ink-primary)"
                                    : "1px solid var(--edge-strong)",
                                  color: "var(--bg-canvas)",
                                }}
                              >
                                {checked ? <Check size={10} strokeWidth={2.5} /> : null}
                              </span>
                              <BotAvatar bot={b} size={22} staticOnly />
                              <span className="min-w-0">
                                <span className="block truncate text-[12px] font-medium text-[var(--ink-primary)]">
                                  {b.name}
                                </span>
                                <span className="block truncate text-[10px] text-[var(--ink-tertiary)]">
                                  {formatModelLabel(b.model)}
                                </span>
                              </span>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {dmTotalPicked > 0 ? (
                  <div
                    className="flex flex-col gap-1.5 pt-2"
                    style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                  >
                    <input
                      type="text"
                      value={dmGroupNameDraft}
                      onChange={(e) => setDmGroupNameDraft(e.target.value)}
                      placeholder="群名称（留空自动生成）"
                      className="h-[28px] w-full rounded-[7px] px-2 text-[11.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] outline-none"
                      style={{
                        background: "var(--bg-elevated)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    />
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={creatingGroup}
                      onClick={() => void handleCreateGroupFromDm()}
                      className="w-full"
                    >
                      {creatingGroup ? (
                        <Loader2 size={12} className="animate-spin" />
                      ) : (
                        <Plus size={12} />
                      )}
                      <span>
                        {creatingGroup ? "创建中…" : `创建群聊（已选 ${dmTotalPicked + 1} 位）`}
                      </span>
                    </Button>
                  </div>
                ) : null}
              </div>
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {/* Group Name Card at the VERY TOP of Group Settings */}
      <div
        className="flex items-center gap-3 rounded-[13px] p-3"
        style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
      >
        <GroupAvatar members={memberBots} size={40} label={group.name} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          {editingTitle ? (
            <div
              className="flex items-center gap-1 rounded-[8px] px-2 py-0.5"
              style={{
                background: "var(--bg-canvas)",
                border: "0.5px solid var(--edge-strong)",
              }}
            >
              <input
                autoFocus
                value={titleDraft}
                onChange={(e) => setTitleDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void commitRename();
                  if (e.key === "Escape") setEditingTitle(false);
                }}
                disabled={savingTitle}
                className="min-w-0 flex-1 bg-transparent text-[13px] font-medium text-[var(--ink-primary)] outline-none"
              />
              <button
                type="button"
                aria-label="保存群名称"
                onClick={() => void commitRename()}
                className="tp-icon-btn tp-icon-btn-sm"
              >
                <Check size={12.5} />
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-1.5">
              <span className="truncate text-[13.5px] font-medium text-[var(--ink-primary)]">
                {group.name}
              </span>
              <button
                type="button"
                aria-label="修改群名称"
                title="修改群名称"
                onClick={() => {
                  setTitleDraft(group.name);
                  setEditingTitle(true);
                }}
                className="tp-icon-btn tp-icon-btn-sm shrink-0"
              >
                <Pencil size={11.5} />
              </button>
            </div>
          )}
          <span className="truncate text-[11px] text-[var(--ink-tertiary)]">
            {group.memberFriendIds.length > 0 ? `${group.memberFriendIds.length} 位好友 · ` : ""}
            {memberBots.length} 位机器人
          </span>
        </div>
      </div>

      {/* Primary Action Strip: + 添加已有成员 & + 快捷新建机器人 */}
      <div className="grid grid-cols-2 gap-1.5">
        <Button
          size="sm"
          variant={showAddExisting ? "primary" : "secondary"}
          onClick={() => setShowAddExisting((v) => !v)}
        >
          <UserPlus size={12.5} />
          <span>{showAddExisting ? "收起添加" : "+ 添加已有成员"}</span>
        </Button>
        <Button size="sm" variant="secondary" onClick={() => setQuickCreateBotOpen(true)}>
          <Plus size={12.5} />
          <span>+ 快捷新建机器人</span>
        </Button>
      </div>

      {/* Collapsible Picker for Existing Members (Humans FIRST, then Bots) */}
      {showAddExisting ? (
        <div
          className="flex flex-col gap-3 rounded-[12px] p-3"
          style={{
            background: "var(--bg-elevated)",
            border: "0.5px dashed var(--edge-strong)",
          }}
        >
          {/* Section 1: 团队成员 / 好友 (only shown when user has permission to invite humans) */}
          {canInviteHumans ? (
            <div className="flex flex-col gap-1.5">
              <span className="text-[11px] font-medium text-[var(--ink-tertiary)]">
                {isTeamGroup ? "团队成员" : "好友"} ({availableFriendsToPull.length})
              </span>
              {availableFriendsToPull.length === 0 ? (
                <span className="text-[11.5px] text-[var(--ink-muted)]">
                  {isTeamGroup ? "所有团队成员均已在本群" : "暂无可邀请的其他好友"}
                </span>
              ) : (
                availableFriendsToPull.map((fr) => (
                  <div key={fr.id} className="flex items-center justify-between gap-2 py-1">
                    <div className="flex min-w-0 items-center gap-2">
                      <PersonAvatar
                        name={fr.name}
                        avatarUrl={fr.avatarUrl}
                        size={24}
                        online={fr.status === "online"}
                      />
                      <span className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                        {fr.name}
                      </span>
                    </div>
                    <Button
                      size="xs"
                      variant="secondary"
                      onClick={() => void handleInviteFriendToGroup(fr.id)}
                    >
                      <Plus size={11} /> 邀请
                    </Button>
                  </div>
                ))
              )}
            </div>
          ) : null}

          {/* Section 2: 机器人 */}
          <div
            className={cn("flex flex-col gap-1.5", canInviteHumans && "pt-2.5")}
            style={canInviteHumans ? { borderTop: "0.5px solid var(--edge-hairline)" } : undefined}
          >
            <span className="text-[11px] font-medium text-[var(--ink-tertiary)]">
              机器人 ({availableBotsToPull.length})
            </span>
            {availableBotsToPull.length === 0 ? (
              <span className="text-[11.5px] text-[var(--ink-muted)]">
                所有可用机器人均已在本群，可点击「+ 快捷新建机器人」创建。
              </span>
            ) : (
              availableBotsToPull.map((b) => (
                <div key={b.id} className="flex items-center justify-between gap-2 py-1">
                  <div className="flex min-w-0 items-center gap-2">
                    <BotAvatar bot={b} size={24} staticOnly />
                    <div className="min-w-0">
                      <div className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                        {b.name}
                      </div>
                      <div className="truncate text-[11px] text-[var(--ink-tertiary)]">
                        {formatModelLabel(b.model)}
                      </div>
                    </div>
                  </div>
                    <Button
                      size="xs"
                      variant="primary"
                      onClick={() =>
                        void updateGroup(group.id, {
                          memberBotIds: [...group.memberBotIds, b.id],
                        })
                      }
                    >
                      <Plus size={11} /> 拉入
                    </Button>
                  </div>
              ))
            )}
          </div>
        </div>
      ) : null}

      {/* Section 1: 团队成员 / 好友 (Humans ALWAYS First) */}
      <div className="flex flex-col gap-1.5">
        <span className="px-0.5 text-[11.5px] font-medium text-[var(--ink-secondary)]">
          {isTeamGroup ? "团队成员" : "好友"} ({groupFriends.length})
        </span>
        {scopedHumanCandidates.length === 0 ? (
          <div className="px-1 text-[12px] text-[var(--ink-tertiary)]">
            {isTeamGroup ? "团队暂无其他成员" : "通讯录暂无好友"}
          </div>
        ) : (
          <div
            className="flex flex-col divide-y overflow-hidden rounded-[12px]"
            style={{
              background: "var(--bg-elevated)",
              border: "0.5px solid var(--edge-hairline)",
              borderColor: "var(--edge-hairline)",
            }}
          >
            {scopedHumanCandidates.map((fr) => {
              const inGroup = group.memberFriendIds.includes(fr.id);
              const memberRole = isTeamGroup
                ? resolveTeamMemberRole(project, fr.id, fr.irohNodeId)
                : null;
              const allowKick = inGroup && canKickHuman(fr.id, fr.irohNodeId);
              const allowInvite = !inGroup && canInviteHumans;

              return (
                <div
                  key={fr.id}
                  className="flex items-center justify-between gap-2 px-3 py-2"
                  style={{ borderColor: "var(--edge-hairline)" }}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <PersonAvatar
                      name={fr.name}
                      avatarUrl={fr.avatarUrl}
                      size={24}
                      online={fr.status === "online"}
                    />
                    <div className="flex min-w-0 flex-col">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                          {fr.name}
                        </span>
                        {memberRole ? (
                          <span
                            className="shrink-0 rounded-full px-1.5 py-[1px] text-[9.5px] font-normal text-[var(--ink-tertiary)]"
                            style={{
                              background: "var(--bg-subtle)",
                              border: "0.5px solid var(--edge-hairline)",
                            }}
                          >
                            {teamRoleLabel(memberRole)}
                          </span>
                        ) : null}
                      </div>
                      <span className="text-[10px] text-[var(--ink-muted)]">
                        {inGroup ? (fr.status === "online" ? "在线 · 已在群内" : "离线 · 已在群内") : "未在群内"}
                      </span>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {inGroup && onMentionBot ? (
                      <Button size="xs" variant="ghost" onClick={() => onMentionBot(fr.name)}>
                        <AtSign size={11} />
                      </Button>
                    ) : null}
                    {allowInvite ? (
                      <Button
                        size="xs"
                        variant="secondary"
                        onClick={() => void handleInviteFriendToGroup(fr.id)}
                      >
                        邀请
                      </Button>
                    ) : null}
                    {allowKick ? (
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() =>
                          void updateGroup(group.id, {
                            memberFriendIds: group.memberFriendIds.filter((id) => id !== fr.id),
                          })
                        }
                      >
                        踢出
                      </Button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Section 2: 机器人 (AI Bots SECOND) */}
      <div className="flex flex-col gap-1.5">
        <span className="px-0.5 text-[11.5px] font-medium text-[var(--ink-secondary)]">
          机器人 ({ownMemberBots.length})
        </span>
        <div
          className="flex flex-col divide-y overflow-hidden rounded-[12px]"
          style={{
            background: "var(--bg-elevated)",
            border: "0.5px solid var(--edge-hairline)",
            borderColor: "var(--edge-hairline)",
          }}
        >
          {ownMemberBots.length === 0 ? (
            <div className="px-3 py-4 text-center text-[12px] text-[var(--ink-tertiary)]">
              尚未拉入本机机器人
            </div>
          ) : (
            ownMemberBots.map((bot) => (
              <div
                key={bot.id}
                className="flex items-center justify-between gap-2 px-3 py-2.5"
                style={{ borderColor: "var(--edge-hairline)" }}
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <BotAvatar bot={bot} size={28} />
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-[13px] font-medium text-[var(--ink-primary)]">
                        {bot.name}
                      </span>
                      {bot.busy ? <Badge tone="online">思考中</Badge> : null}
                    </div>
                    <div className="truncate text-[11px] text-[var(--ink-tertiary)]">
                      {formatModelLabel(bot.model)}
                    </div>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  {onMentionBot ? (
                    <Button size="xs" variant="ghost" onClick={() => onMentionBot(bot.name)}>
                      <AtSign size={11} /> TA
                    </Button>
                  ) : null}
                  <button
                    type="button"
                    aria-label={`移出 ${bot.name}`}
                    title="移出群聊"
                    onClick={() =>
                      void updateGroup(group.id, {
                        memberBotIds: group.memberBotIds.filter((id) => id !== bot.id),
                      })
                    }
                    className="tp-icon-btn tp-icon-btn-sm"
                  >
                    <UserMinus size={13} />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Read-Only Remote Friend Bots */}
      {remoteMemberBots.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between px-0.5">
            <span className="text-[11.5px] font-medium text-[var(--ink-secondary)]">
              好友的机器人 ({remoteMemberBots.length})
            </span>
            <span className="text-[10.5px] text-[var(--ink-muted)]">只读协作</span>
          </div>
          <div
            className="flex flex-col divide-y overflow-hidden rounded-[12px]"
            style={{
              background: "var(--bg-elevated)",
              border: "0.5px solid var(--edge-hairline)",
              borderColor: "var(--edge-hairline)",
            }}
          >
            {remoteMemberBots.map((bot) => (
              <div
                key={bot.id}
                className="flex items-center justify-between gap-2 px-3 py-2.5"
                style={{ borderColor: "var(--edge-hairline)" }}
              >
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                  <BotAvatar bot={bot} size={28} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-[13px] font-medium text-[var(--ink-primary)]">
                        {bot.name}
                      </span>
                      <span
                        className="max-w-full shrink-0 truncate rounded-full px-1.5 py-0.5 text-[10px] font-normal text-[var(--ink-secondary)]"
                        style={{
                          background: "var(--bg-subtle)",
                          border: "0.5px solid var(--edge-hairline)",
                        }}
                      >
                        来自 {bot.ownerName || "好友"}
                      </span>
                    </div>
                    <div className="truncate text-[11px] text-[var(--ink-tertiary)]">
                      {formatModelLabel(bot.model)} · 只读
                    </div>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  {onMentionBot ? (
                    <Button size="xs" variant="ghost" onClick={() => onMentionBot(bot.name)}>
                      <AtSign size={11} /> TA
                    </Button>
                  ) : null}
                  {isGroupOwner ? (
                    <button
                      type="button"
                      aria-label={`移出 ${bot.name}`}
                      title="移出群聊"
                      onClick={() =>
                        void updateGroup(group.id, {
                          memberBotIds: group.memberBotIds.filter((id) => id !== bot.id),
                        })
                      }
                      className="tp-icon-btn tp-icon-btn-sm"
                    >
                      <UserMinus size={13} />
                    </button>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      <QuickCreateBotModal
        open={quickCreateBotOpen}
        onClose={() => setQuickCreateBotOpen(false)}
        subtitle={`创建完成后将自动加入「${group.name}」。`}
        onCreated={async (newBot) => {
          if (!group.memberBotIds.includes(newBot.id)) {
            await updateGroup(group.id, {
              memberBotIds: [...group.memberBotIds, newBot.id],
            });
          }
        }}
      />
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* DockSettingsTab (Clean DM & Group Settings)                                */
/* -------------------------------------------------------------------------- */

type BotWithPatrolFields = Bot & {
  autoPatrolEnabled?: boolean;
  maxConcurrency?: number;
};

function DockSettingsTab({
  threadId,
  onClose,
}: {
  threadId: string;
  onClose: () => void;
}) {
  const {
    snapshot,
    updateGroup,
    updateBot,
    updateThreadFlags,
    openThread,
    refreshSnapshot,
  } = useAppState();

  const [compacting, setCompacting] = useState(false);
  const [compactDone, setCompactDone] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [confirmDeleteGroup, setConfirmDeleteGroup] = useState(false);
  const [deletingGroup, setDeletingGroup] = useState(false);
  const [groupActionError, setGroupActionError] = useState<string | null>(null);

  useEffect(() => {
    setConfirmClear(false);
    setConfirmDeleteGroup(false);
    setGroupActionError(null);
  }, [threadId]);

  const thread = useMemo(
    () => snapshot.threads.find((t) => t.id === threadId),
    [snapshot.threads, threadId],
  );
  const group = useMemo(
    () => (thread?.kind === "group" ? snapshot.groups.find((g) => g.id === thread.targetId) : undefined),
    [thread, snapshot.groups],
  );
  const dmBot = useMemo(
    () => (thread?.kind === "bot_dm" ? snapshot.bots.find((b) => b.id === thread.targetId) : undefined),
    [thread, snapshot.bots],
  );

  const isPersonalAssistantDm = Boolean(
    dmBot && !dmBot.isRemoteFriendBot && dmBot.id === snapshot.me.assistantBotId,
  );
  const isRegularBotDm = Boolean(
    dmBot && !dmBot.isRemoteFriendBot && dmBot.id !== snapshot.me.assistantBotId,
  );

  if (!thread) return null;

  const resolvedProjectId = group?.projectId ?? thread.projectId ?? null;
  const project = resolvedProjectId
    ? snapshot.projects.find((p) => p.id === resolvedProjectId)
    : undefined;
  const isGroupOwner = resolveIsGroupOwner(group, project, snapshot.me);

  const dmBotExt = dmBot as BotWithPatrolFields | undefined;
  const botAutoPatrolEnabled = Boolean(dmBotExt?.autoPatrolEnabled);
  const botMaxConcurrency = Math.max(1, Math.min(6, Number(dmBotExt?.maxConcurrency) || 1));

  return (
    <div className="flex flex-col gap-3">
      {/* Personal Assistant DM: Proactive Mode, Briefings, Tone & Filter Rules */}
      {isPersonalAssistantDm ? <AssistantProactiveSettingsCard compact /> : null}

      {/* Pin Chat & Visibility (Hidden for Personal Assistant DM; shown for Regular Bot DM, Friend DM, and Groups) */}
      {!isPersonalAssistantDm ? (
        <div
          className="flex flex-col divide-y overflow-hidden rounded-[13px]"
          style={{
            background: "var(--bg-elevated)",
            border: "0.5px solid var(--edge-hairline)",
            borderColor: "var(--edge-hairline)",
          }}
        >
          <div className="flex items-center justify-between gap-2 px-3 py-2.5">
            <div>
              <div className="text-[12.5px] font-medium text-[var(--ink-primary)]">置顶聊天</div>
              <div className="text-[11px] text-[var(--ink-tertiary)]">固定在左侧消息列表顶部</div>
            </div>
            <Switch
              checked={Boolean(thread.pinned)}
              onChange={(next) => void updateThreadFlags(thread.id, { pinned: next })}
            />
          </div>

          {group ? (
            <div
              className="flex items-center justify-between gap-2 px-3 py-2.5"
              style={{ borderColor: "var(--edge-hairline)" }}
            >
              <div>
                <div className="text-[12.5px] font-medium text-[var(--ink-primary)]">群免打扰</div>
                <div className="text-[11px] text-[var(--ink-tertiary)]">
                  开启后不再弹出新消息提醒，左侧显示静音图标
                </div>
              </div>
              <Switch
                checked={Boolean((group as Group & { muted?: boolean }).muted)}
                onChange={(next) => void updateGroup(group.id, { muted: next } as Partial<Group>)}
              />
            </div>
          ) : null}

          <div
            className="flex items-center justify-between gap-2 px-3 py-2.5"
            style={{ borderColor: "var(--edge-hairline)" }}
          >
            <div>
              <div className="text-[12.5px] font-medium text-[var(--ink-primary)]">不显示该聊天</div>
              <div className="text-[11px] text-[var(--ink-tertiary)]">
                暂时折叠隐藏，收到新消息或搜索时恢复
              </div>
            </div>
            <Button
              size="xs"
              variant="secondary"
              onClick={async () => {
                await updateThreadFlags(thread.id, { hidden: true });
                const fallback = snapshot.threads.find((t) => t.id !== thread.id && !t.hidden);
                if (fallback) openThread(fallback.id);
              }}
            >
              <EyeOff size={11} /> 隐藏
            </Button>
          </div>
        </div>
      ) : null}

      {/* Regular Bot DM: 自动巡检 & 线程上限 (1..6) */}
      {isRegularBotDm && dmBot ? (
        <div
          className="flex flex-col divide-y overflow-hidden rounded-[13px]"
          style={{
            background: "var(--bg-elevated)",
            border: "0.5px solid var(--edge-hairline)",
            borderColor: "var(--edge-hairline)",
          }}
        >
          <div className="flex items-center justify-between gap-2 px-3 py-2.5">
            <div>
              <div className="text-[12.5px] font-medium text-[var(--ink-primary)]">自动巡检</div>
              <div className="text-[11px] text-[var(--ink-tertiary)]">
                允许该机器人按定时计划后台巡检并主动汇报
              </div>
            </div>
            <Switch
              checked={botAutoPatrolEnabled}
              onChange={(next) =>
                void updateBot(
                  dmBot.id,
                  { autoPatrolEnabled: next } as Partial<BotWithPatrolFields> as Partial<Bot>,
                )
              }
            />
          </div>

          <div
            className="flex items-center justify-between gap-2 px-3 py-2.5"
            style={{ borderColor: "var(--edge-hairline)" }}
          >
            <div>
              <div className="text-[12.5px] font-medium text-[var(--ink-primary)]">线程上限</div>
              <div className="text-[11px] text-[var(--ink-tertiary)]">
                同时并行处理的最大任务线程数（1–6）
              </div>
            </div>
            <div
              className="inline-flex shrink-0 items-center gap-1 rounded-[8px] p-0.5"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              <button
                type="button"
                aria-label="减少线程上限"
                disabled={botMaxConcurrency <= 1}
                onClick={() =>
                  void updateBot(
                    dmBot.id,
                    {
                      maxConcurrency: Math.max(1, botMaxConcurrency - 1),
                    } as Partial<BotWithPatrolFields> as Partial<Bot>,
                  )
                }
                className="tp-press inline-flex h-[22px] w-[22px] cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-elevated)] disabled:cursor-not-allowed disabled:opacity-35"
              >
                <Minus size={11} />
              </button>
              <span className="tp-tabular min-w-[20px] text-center text-[12px] font-medium text-[var(--ink-primary)]">
                {botMaxConcurrency}
              </span>
              <button
                type="button"
                aria-label="增加线程上限"
                disabled={botMaxConcurrency >= 6}
                onClick={() =>
                  void updateBot(
                    dmBot.id,
                    {
                      maxConcurrency: Math.min(6, botMaxConcurrency + 1),
                    } as Partial<BotWithPatrolFields> as Partial<Bot>,
                  )
                }
                className="tp-press inline-flex h-[22px] w-[22px] cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-elevated)] disabled:cursor-not-allowed disabled:opacity-35"
              >
                <Plus size={11} />
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Context Maintenance */}
      <div
        className="flex flex-col divide-y overflow-hidden rounded-[13px]"
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-hairline)",
          borderColor: "var(--edge-hairline)",
        }}
      >
        <div className="flex items-center justify-between gap-2 px-3 py-2.5">
          <div>
            <div className="text-[12.5px] font-medium text-[var(--ink-primary)]">压缩对话上下文</div>
            <div className="text-[11px] leading-[1.45] text-[var(--ink-tertiary)]">
              超过 75% 上下文窗口时自动静默压缩；手动压缩仅提炼 AI 摘要，不会删除聊天历史
            </div>
          </div>
          <Button
            size="xs"
            variant="secondary"
            disabled={compacting}
            onClick={async () => {
              setCompacting(true);
              try {
                await desktopApi.clearOrCompactThread(thread.id, "compact");
                await refreshSnapshot();
                setCompactDone(true);
                window.setTimeout(() => setCompactDone(false), 1600);
              } finally {
                setCompacting(false);
              }
            }}
          >
            <Minimize2 size={11} />
            {compacting ? "压缩中…" : compactDone ? "已压缩" : "压缩"}
          </Button>
        </div>

        <div
          className="flex items-center justify-between gap-2 px-3 py-2.5"
          style={{ borderColor: "var(--edge-hairline)" }}
        >
          <div>
            <div className="text-[12.5px] font-medium text-[var(--ink-primary)]">清空聊天记录</div>
            <div className="text-[11px] text-[var(--ink-tertiary)]">
              清除当前消息流（保留文档与成员）
            </div>
          </div>
          {confirmClear ? (
            <div className="flex shrink-0 items-center gap-1">
              <Button size="xs" variant="ghost" onClick={() => setConfirmClear(false)}>
                取消
              </Button>
              <Button
                size="xs"
                variant="danger"
                disabled={clearing}
                onClick={async () => {
                  setClearing(true);
                  try {
                    await desktopApi.clearOrCompactThread(thread.id, "clear");
                    await refreshSnapshot();
                    setConfirmClear(false);
                  } finally {
                    setClearing(false);
                  }
                }}
              >
                确认清空
              </Button>
            </div>
          ) : (
            <Button size="xs" variant="secondary" onClick={() => setConfirmClear(true)}>
              <Trash2 size={11} /> 清空
            </Button>
          )}
        </div>
      </div>

      {/* Danger Zone: Owner sees 解散群聊; Non-owner sees 退出群聊 */}
      {group ? (
        <div
          className="flex flex-col gap-2 rounded-[13px] px-3 py-2.5"
          style={{
            background: "var(--bg-elevated)",
            border: "0.5px solid color-mix(in srgb, var(--status-danger) 28%, var(--edge-hairline))",
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-[12.5px] font-medium" style={{ color: "var(--status-danger)" }}>
                {isGroupOwner ? "解散群聊" : "退出群聊"}
              </div>
              <div className="text-[11px] text-[var(--ink-tertiary)]">
                {isGroupOwner
                  ? "永久移除该群聊会话（项目文档不受影响）"
                  : "退出当前群聊会话（不影响其他成员）"}
              </div>
            </div>
            {confirmDeleteGroup ? (
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    setConfirmDeleteGroup(false);
                    setGroupActionError(null);
                  }}
                >
                  取消
                </Button>
                <Button
                  size="xs"
                  variant="danger"
                  disabled={deletingGroup}
                  onClick={async () => {
                    setDeletingGroup(true);
                    setGroupActionError(null);
                    try {
                      if (isGroupOwner) {
                        const ok = await desktopApi.deleteGroup(group.id);
                        if (!ok) {
                          setGroupActionError("解散群聊失败，请确认权限或稍后重试");
                          return;
                        }
                      } else {
                        const res = await desktopApi.leaveGroup(group.id);
                        if (!res.ok) {
                          setGroupActionError(res.error || "退出群聊失败，请稍后重试");
                          return;
                        }
                      }
                      await refreshSnapshot();
                      onClose();
                    } catch {
                      setGroupActionError(isGroupOwner ? "解散群聊失败，请检查网络连接" : "退出群聊失败，请检查网络连接");
                    } finally {
                      setDeletingGroup(false);
                    }
                  }}
                >
                  {isGroupOwner ? "确认解散" : "确认退出"}
                </Button>
              </div>
            ) : (
              <Button
                size="xs"
                variant="danger"
                onClick={() => {
                  setGroupActionError(null);
                  setConfirmDeleteGroup(true);
                }}
              >
                {isGroupOwner ? "解散群聊" : "退出群聊"}
              </Button>
            )}
          </div>
          {groupActionError ? (
            <div className="text-[11.5px]" style={{ color: "var(--status-danger)" }}>
              {groupActionError}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* RightFloatingDock: Top Card (Avatar + Name + 3×2 Grid) + Bottom Inline Card */
/* -------------------------------------------------------------------------- */

function FriendRemoteControlPanel({
  friend,
}: {
  friend?: { id: string; name: string; status?: string };
}) {
  const [allowIncoming, setAllowIncoming] = useState(false);
  const [peerAllowsOutgoing, setPeerAllowsOutgoing] = useState<boolean | undefined>(undefined);
  const [peerOnline, setPeerOnline] = useState<boolean>(friend?.status === "online");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [remoteTarget, setRemoteTarget] = useState<RemoteScreenControlTarget | null>(null);

  const friendId = friend?.id ?? "";
  const friendName = friend?.name ?? "好友";

  useEffect(() => {
    setPeerOnline(friend?.status === "online");
  }, [friend?.status]);

  useEffect(() => {
    if (!friendId) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    void desktopApi
      .getFriendRemoteControlPermission(friendId)
      .then((res) => {
        if (cancelled) return;
        setAllowIncoming(Boolean(res.allowIncomingControl));
        if (res.peerAllowsOutgoingControl !== undefined) {
          setPeerAllowsOutgoing(Boolean(res.peerAllowsOutgoingControl));
        }
        if (res.peerOnline !== undefined) {
          setPeerOnline(Boolean(res.peerOnline));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [friendId]);

  const handleToggleAllowIncoming = async (next: boolean) => {
    if (!friendId || saving) return;
    setSaving(true);
    setAllowIncoming(next);
    setError(null);
    try {
      const res = await desktopApi.setFriendRemoteControlPermission(friendId, next);
      if (!res.ok) {
        setAllowIncoming(!next);
        setError(res.error ?? "更新权限失败");
      } else {
        setAllowIncoming(Boolean(res.allowIncomingControl));
      }
    } finally {
      setSaving(false);
    }
  };

  if (!friend) {
    return (
      <div className="px-3 py-6 text-center text-[11.5px] text-[var(--ink-muted)]">
        未找到好友信息
      </div>
    );
  }

  return (
    <div className="flex flex-col px-3 py-2.5">
      {/* Section 1: 允许对方控制我的电脑 */}
      <section className="flex flex-col gap-1.5 pb-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="text-[12px] font-medium text-[var(--ink-primary)]">
              允许对方控制我的电脑
            </span>
            <span className="text-[10.5px] leading-[1.4] text-[var(--ink-muted)]">
              开启后，{friendName} 可向你发起远程屏幕控制请求
            </span>
          </div>
          <Switch
            checked={allowIncoming}
            disabled={loading || saving}
            onChange={(next) => void handleToggleAllowIncoming(next)}
            ariaLabel="允许对方控制我的电脑"
          />
        </div>
        {error ? (
          <span className="text-[10.5px]" style={{ color: "var(--status-danger)" }}>
            {error}
          </span>
        ) : null}
      </section>

      {/* Section 2: 控制对方的电脑 */}
      <section
        className="flex flex-col gap-2.5 pt-3"
        style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-[12px] font-medium text-[var(--ink-primary)]">
            控制对方的电脑
          </span>
          <span className="inline-flex items-center gap-1 text-[10.5px] text-[var(--ink-secondary)]">
            <span
              className="h-1.5 w-1.5 rounded-full"
              style={{
                background: peerOnline ? "var(--status-online)" : "var(--ink-muted)",
              }}
            />
            <span>{peerOnline ? "对方已在线" : "对方离线"}</span>
          </span>
        </div>

        <div className="flex items-center justify-between text-[11px] text-[var(--ink-tertiary)]">
          <span>对方授权状态</span>
          <span className="font-medium text-[var(--ink-secondary)]">
            {peerAllowsOutgoing === true
              ? "已授权控制"
              : peerAllowsOutgoing === false
                ? "暂未授权"
                : "发起时向对方确认"}
          </span>
        </div>

        <button
          type="button"
          onClick={() =>
            setRemoteTarget({
              mode: "peer",
              friendId: friend.id,
              friendName: friend.name,
            })
          }
          className="tp-press flex h-[32px] w-full cursor-pointer items-center justify-center gap-1.5 rounded-[8px] border-0 bg-[var(--ink-primary)] px-3 text-[12px] font-medium text-[var(--bg-canvas)] transition-opacity hover:opacity-90"
        >
          <Monitor size={13} strokeWidth={1.85} />
          <span>发起远程控制</span>
        </button>
      </section>

      <RemoteScreenControlModal
        target={remoteTarget}
        onClose={() => setRemoteTarget(null)}
      />
    </div>
  );
}

export interface RightFloatingDockProps {
  visible: boolean;
  activeSection: DockSection | null;
  onSelectSection: (section: DockSection | null) => void;
  activeScreenSubTab?: ScreenSubTab;
  onSelectScreenSubTab?: (sub: ScreenSubTab) => void;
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
  onExpandSplitBrowser?: () => void;
  onCloseSplitBrowser?: () => void;
  splitBrowserOpen?: boolean;
  onExpandFileSidebar: (item: InlineFileItem) => void;
  onMentionBot?: (botName: string) => void;
  onInsertText?: (text: string) => void;
  focusedBotId?: string | null;
  focusedTaskId?: string | null;
  focusedTaskNonce?: number;
  focusedDocId?: string | null;
  focusedDocNonce?: number;
  pendingTerminalCommand?: { id: number; command: string } | null;
  onConsumePendingTerminalCommand?: () => void;
}

export function RightFloatingDock({
  visible,
  activeSection,
  onSelectSection,
  activeScreenSubTab = "browser",
  onSelectScreenSubTab,
  sharedScreen,
  screenDisplayMode,
  onSelectScreenKind,
  onUpdateSharedScreen,
  onChangeScreenDisplayMode,
  onExpandSplitBrowser,
  onCloseSplitBrowser,
  splitBrowserOpen,
  onExpandFileSidebar,
  onMentionBot,
  onInsertText,
  focusedBotId,
  focusedTaskId,
  focusedTaskNonce,
  focusedDocId,
  focusedDocNonce,
  pendingTerminalCommand,
  onConsumePendingTerminalCommand,
}: RightFloatingDockProps) {
  const { snapshot, activeThreadId } = useAppState();
  const [internalScreenSubTab, setInternalScreenSubTab] = useState<ScreenSubTab>("browser");
  const [internalFocusedTask, setInternalFocusedTask] = useState<FocusState | null>(null);
  const resolvedScreenSubTab = onSelectScreenSubTab ? activeScreenSubTab : internalScreenSubTab;
  const handleSelectScreenSubTab = onSelectScreenSubTab ?? setInternalScreenSubTab;
  const onSelectSectionRef = useRef(onSelectSection);
  onSelectSectionRef.current = onSelectSection;

  useEffect(() => {
    const onFocusTask = (ev: Event) => {
      const target = (ev as CustomEvent<{ target?: string }>).detail?.target?.trim();
      if (!target) return;
      setInternalFocusedTask((prev) => nextFocusState(prev, target, Date.now()));
      onSelectSectionRef.current("tasks");
    };
    window.addEventListener(DOCK_FOCUS_TASK_EVENT, onFocusTask);
    return () => window.removeEventListener(DOCK_FOCUS_TASK_EVENT, onFocusTask);
  }, []);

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

  const tasksDrawerSummary = useMemo(() => {
    const adapted = adaptSnapshotToDrawerTasks({
      taskLines: snapshot.taskLines,
      messagesByThread: snapshot.messagesByThread,
      needsYou: snapshot.needsYou,
      artifacts: snapshot.artifacts,
    });
    return buildDrawerModel({
      tasks: adapted,
      scope: thread?.id ? "thread" : "all",
      threadId: thread?.id ?? null,
    });
  }, [snapshot.taskLines, snapshot.messagesByThread, snapshot.needsYou, snapshot.artifacts, thread?.id]);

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

  const isFriendDm = thread?.kind === "friend_dm";
  const dockButtons = isFriendDm ? FRIEND_DM_DOCK_BUTTONS : DOCK_BUTTONS;

  useEffect(() => {
    if (!thread || activeSection === null) return;
    if (isFriendDm) {
      if (activeSection !== "files" && activeSection !== "remote" && activeSection !== "settings") {
        onSelectSection("remote");
      }
    } else if (activeSection === "remote") {
      onSelectSection("tasks");
    }
  }, [thread, isFriendDm, activeSection, onSelectSection]);

  const effectiveFocusedTaskId =
    focusedTaskNonce !== undefined
      ? (focusedTaskId ?? null)
      : (internalFocusedTask?.target ?? focusedTaskId ?? null);
  const effectiveFocusedTaskNonce =
    focusedTaskNonce !== undefined ? focusedTaskNonce : (internalFocusedTask?.nonce ?? 0);

  if (!thread) return null;

  return (
    <aside
      aria-label="右侧悬浮卡片"
      aria-hidden={!visible}
      className={cn(
        "app-no-drag pointer-events-none absolute top-[62px] right-[20px] bottom-[20px] z-20 flex w-[296px] flex-col gap-2.5 transition-[opacity,transform] duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)]",
        visible
          ? "translate-x-0 opacity-100"
          : "translate-x-[24px] opacity-0 [&_*]:pointer-events-none",
      )}
    >
      {/* Top Floating Card: Centered 56px Avatar + Name + Subtitle + 2×3 Button Grid */}
      <div
        className={cn(
          "flex w-full shrink-0 flex-col rounded-[16px] p-2",
          visible ? "pointer-events-auto" : "pointer-events-none",
        )}
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-hairline)",
          boxShadow: "var(--shadow-float)",
        }}
      >
        <div className="flex flex-col items-center gap-1.5 px-2 pt-2.5 pb-2.5 text-center">
          <div className="shrink-0">
            {group ? (
              <GroupAvatar members={memberBots} size={56} label={group.name} />
            ) : (
              <ThreadFace thread={thread} snapshot={snapshot} size={56} showOnline />
            )}
          </div>
          <div className="flex w-full min-w-0 flex-col items-center gap-0.5">
            <span className="max-w-full truncate text-[14px] font-medium leading-[1.3] tracking-[-0.01em] text-[var(--ink-primary)]">
              {headerTitle}
            </span>
            {headerSubtitle ? (
              <span className="max-w-full truncate text-[11px] font-normal leading-[1.35] text-[var(--ink-tertiary)]">
                {headerSubtitle}
              </span>
            ) : null}
          </div>
        </div>

        <div
          className="mx-1.5 mb-2 h-[0.5px] shrink-0"
          style={{ background: "var(--edge-hairline)" }}
        />

        {/* Friend DM: 3 clean tabs (文件 / 远程控制 / 设置); Group & Bot DM: 2×3 Grid */}
        <nav
          aria-label="工作区切换"
          className={cn("grid gap-1.5", isFriendDm ? "grid-cols-3" : "grid-cols-2")}
        >
          {dockButtons.map(({ id, label, Icon }) => {
            const isActive = activeSection === id;
            const isTasksBtn = id === "tasks";
            const taskSignal = isTasksBtn ? tasksDrawerSummary.headerSignal : "idle";
            const showScreenDot =
              id === "screen" && (Boolean(sharedScreen?.activeKind) || runningProcCount > 0);
            const displayLabel =
              isTasksBtn && taskSignal === "running"
                ? `${label} ${tasksDrawerSummary.counts.running}`
                : label;

            return (
              <button
                key={id}
                type="button"
                aria-pressed={isActive}
                onClick={() => onSelectSection(isActive ? null : id)}
                className={cn(
                  "tp-press relative flex h-[34px] w-full cursor-pointer items-center justify-center gap-1.5 rounded-[9px] border-0 px-2.5 outline-none transition-colors focus:outline-none",
                  isActive
                    ? "bg-[var(--ink-primary)] text-[var(--bg-canvas)]"
                    : "bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]",
                )}
              >
                {isTasksBtn && taskSignal === "running" ? (
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full animate-pulse"
                    style={{
                      background: isActive ? "var(--bg-canvas)" : "var(--accent)",
                    }}
                  />
                ) : (
                  <Icon
                    size={13.5}
                    strokeWidth={isActive ? 1.9 : 1.7}
                    className={cn(
                      "shrink-0",
                      isActive ? "text-[var(--bg-canvas)]" : "text-[var(--ink-tertiary)]",
                    )}
                  />
                )}
                <span className="tp-tabular truncate text-[12px] font-medium leading-none">
                  {displayLabel}
                </span>
                {isTasksBtn && taskSignal === "needs_you" ? (
                  <span
                    className="tp-tabular inline-flex h-[16px] min-w-[16px] shrink-0 items-center justify-center rounded-full px-1 text-[10px] font-medium leading-none"
                    style={{
                      background: "var(--status-warning)",
                      color: "var(--bg-canvas)",
                    }}
                  >
                    {tasksDrawerSummary.counts.needsYou}
                  </span>
                ) : null}
                {showScreenDot ? (
                  <span
                    className="absolute top-1.5 right-2 h-1.5 w-1.5 rounded-full animate-pulse"
                    style={{
                      background: "var(--status-online)",
                    }}
                  />
                ) : null}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Bottom Floating Card: Unified Inline Content Area (hidden when collapsed/idle) */}
      {activeSection !== null ? (
        <div
          className={cn(
            "flex min-h-0 max-h-[calc(100vh-280px)] w-full flex-col overflow-hidden rounded-[16px]",
            visible ? "pointer-events-auto" : "pointer-events-none",
          )}
          style={{
            background: "var(--bg-elevated)",
            border: "0.5px solid var(--edge-hairline)",
            boxShadow: "var(--shadow-float)",
          }}
        >
          {activeSection === "remote" && isFriendDm ? (
            <FriendRemoteControlPanel friend={dmFriend} />
          ) : null}

          {activeSection === "tasks" && !isFriendDm ? (
            <DockTasksTab
              threadId={thread.id}
              focusedBotId={focusedBotId}
              focusedTaskId={effectiveFocusedTaskId}
              focusedTaskNonce={effectiveFocusedTaskNonce}
              onInsertText={onInsertText}
            />
          ) : null}

          {activeSection === "screen" && !isFriendDm ? (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <InlineScreenPanel
                threadId={thread.id}
                activeSubTab={resolvedScreenSubTab}
                onSelectSubTab={handleSelectScreenSubTab}
                panelVisible={visible && activeSection === "screen"}
                sharedScreen={sharedScreen}
                memberBots={memberBots}
                screenDisplayMode={screenDisplayMode}
                onSelectScreenKind={onSelectScreenKind}
                onUpdateSharedScreen={onUpdateSharedScreen}
                onChangeDisplayMode={onChangeScreenDisplayMode}
                onExpandSplitBrowser={onExpandSplitBrowser}
                onCloseSplitBrowser={onCloseSplitBrowser}
                splitBrowserOpen={splitBrowserOpen}
                pendingTerminalCommand={pendingTerminalCommand}
                onConsumePendingTerminalCommand={onConsumePendingTerminalCommand}
              />
            </div>
          ) : null}

          {activeSection === "files" ? (
            <InlineFilesPanel
              threadId={thread.id}
              groupId={group?.id}
              projectId={resolvedProjectId}
              focusedDocId={focusedDocId}
              focusedDocNonce={focusedDocNonce}
              onExpandFileSidebar={onExpandFileSidebar}
            />
          ) : null}

          {activeSection === "skills" && !isFriendDm ? (
            <RoomSkillsPanel
              threadId={thread.id}
              group={group}
              memberBots={memberBots}
              onInsertText={onInsertText}
            />
          ) : null}

          {activeSection === "workflow" && !isFriendDm ? (
            <RoomWorkflowPanel
              threadId={thread.id}
              group={group}
              project={project}
              memberBots={memberBots}
            />
          ) : null}

          {activeSection === "settings" ? (
            <div className="min-h-0 flex-1 overflow-y-auto p-2.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {/* Absorbed 群成员管理（好友与 Bot 增删列表） at top of Settings */}
              <div className="pb-3">
                <DockMembersTab threadId={thread.id} onMentionBot={onMentionBot} />
              </div>
              <div
                className="pt-3"
                style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
              >
                <DockSettingsTab
                  threadId={thread.id}
                  onClose={() => onSelectSection("tasks")}
                />
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </aside>
  );
}
