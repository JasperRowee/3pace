import type {
  Bot,
  ChatAttachment,
  DefaultResponderMode,
  DocItem,
  ProjectNormDoc,
  SkillItem,
} from "@3pace/shared";
import {
  Badge,
  BotAvatar,
  Button,
  Checkbox,
  PersonAvatar,
  SelectMenu,
  Switch,
} from "@3pace/ui";
import {
  AtSign,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Compass,
  ExternalLink,
  EyeOff,
  File,
  FileSpreadsheet,
  FileText,
  Folder,
  Globe,
  LayoutGrid,
  Lock,
  Minimize2,
  Monitor,
  Pencil,
  Plus,
  Save,
  Terminal,
  Trash2,
  UserMinus,
  UserPlus,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ThreadFace } from "../../components/ThreadFace.tsx";
import { desktopApi } from "../../lib/api.ts";
import { Markdown } from "../../lib/markdown.tsx";
import { useAppState } from "../../state/AppStateContext.tsx";
import { isBotAllowedInProject, isExclusiveBot } from "../contacts/botAffiliation.ts";
import type { WorkspaceToolKind } from "../RightDock.tsx";
import { DockFilesTab, DockTerminalTab, DockWebTab } from "./DockTaskAndLive.tsx";
import { formatModelLabel } from "./modelHelpers.ts";
import type { ThreadInfoTab } from "./ThreadInfoModal.tsx";

export type RoomDetailSection = ThreadInfoTab | "live";

export interface RoomDetailSidebarProps {
  section: RoomDetailSection;
  onSectionChange: (next: RoomDetailSection) => void;
  onClose: () => void;
  onPreviewDocInWorkspace: (docId: string) => void;
  onMentionBot?: (botName: string) => void;
  onInsertIntoComposer?: (text: string) => void;
  activeLiveTool?: WorkspaceToolKind;
  onChangeLiveTool?: (next: WorkspaceToolKind) => void;
  focusedDocId?: string | null;
  focusedReviewId?: string | null;
  onSelectFileFocus?: (next: { docId?: string | null; reviewId?: string | null }) => void;
}

interface OverviewNormRow {
  id: string;
  slot: string;
  title: string;
  content: string;
  order: number;
  updatedAt: number;
  removable: boolean;
}

function summarizeOneLine(md: string): string {
  const cleaned = md
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[`*_>~[\]]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned;
}

function formatRelativeTimeShort(ts: number): string {
  if (!ts) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "刚刚";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}小时前`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay === 1) return "昨天";
  if (diffDay < 7) return `${diffDay}天前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function formatByteSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function revealInFinderOrOpen(localPath?: string | null, url?: string | null): void {
  if (typeof window === "undefined") return;
  const winAny = window as Window & {
    threePaceDesktop?: {
      revealInFinder?: (p: string) => Promise<boolean>;
      openExternal?: (u: string) => Promise<boolean>;
    };
  };
  const revealFn = winAny.threePaceDesktop?.revealInFinder ?? window.threePace?.revealInFinder;
  if (localPath && revealFn) {
    void revealFn(localPath);
    return;
  }
  const openFn = winAny.threePaceDesktop?.openExternal ?? window.threePace?.openExternal;
  if (url) {
    if (openFn && /^https?:\/\//i.test(url)) {
      void openFn(url);
    } else {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Live Surface Indicators & Inline MiniApp Preview (现场 Tab)                */
/* -------------------------------------------------------------------------- */

function useLiveIndicators(
  activeTool: WorkspaceToolKind | null,
  onAutoSwitchTool?: (next: WorkspaceToolKind) => void,
) {
  const { snapshot, activeThreadId, activeMiniAppId } = useAppState();
  const [browserPulse, setBrowserPulse] = useState(false);
  const [miniAppPulse, setMiniAppPulse] = useState(false);

  const prevRunningProcIdsRef = useRef<Set<string> | null>(null);
  const prevPendingDiffIdsRef = useRef<Set<string> | null>(null);
  const prevLastMsgIdRef = useRef<string | null>(null);
  const prevMiniAppIdRef = useRef<string>(activeMiniAppId);

  const thread = snapshot.threads.find((t) => t.id === activeThreadId) ?? snapshot.threads[0];

  const runningProcs = useMemo(
    () => snapshot.processes.filter((p) => p.status === "running"),
    [snapshot.processes],
  );

  const threadRunningProcs = useMemo(
    () =>
      thread
        ? runningProcs.filter((p) => !p.threadId || p.threadId === thread.id)
        : runningProcs,
    [runningProcs, thread],
  );

  const pendingDiffsForThread = useMemo(() => {
    if (!thread) return [];
    const direct = snapshot.reviewDiffs.filter(
      (d) => d.threadId === thread.id && d.status === "pending",
    );
    return direct.length > 0
      ? direct
      : snapshot.reviewDiffs.filter((d) => d.status === "pending");
  }, [snapshot.reviewDiffs, thread]);

  const pendingDiffCount = pendingDiffsForThread.length;

  useEffect(() => {
    if (activeTool === "browser" && browserPulse) {
      setBrowserPulse(false);
    }
  }, [activeTool, browserPulse]);

  useEffect(() => {
    if (activeTool === "miniapp" && miniAppPulse) {
      setMiniAppPulse(false);
    }
  }, [activeTool, miniAppPulse]);

  useEffect(() => {
    const currIds = new Set(threadRunningProcs.map((p) => p.id));
    if (prevRunningProcIdsRef.current !== null) {
      let hasNewRunning = false;
      for (const id of currIds) {
        if (!prevRunningProcIdsRef.current.has(id)) {
          hasNewRunning = true;
          break;
        }
      }
      if (hasNewRunning && activeTool) {
        onAutoSwitchTool?.("terminal");
      }
    }
    prevRunningProcIdsRef.current = currIds;
  }, [threadRunningProcs, activeTool, onAutoSwitchTool]);

  useEffect(() => {
    const currDiffIds = new Set(pendingDiffsForThread.map((d) => d.id));
    if (prevPendingDiffIdsRef.current !== null) {
      let hasNewDiff = false;
      for (const id of currDiffIds) {
        if (!prevPendingDiffIdsRef.current.has(id)) {
          hasNewDiff = true;
          break;
        }
      }
      if (hasNewDiff && activeTool) {
        onAutoSwitchTool?.("screen");
      }
    }
    prevPendingDiffIdsRef.current = currDiffIds;
  }, [pendingDiffsForThread, activeTool, onAutoSwitchTool]);

  useEffect(() => {
    if (activeMiniAppId && activeMiniAppId !== prevMiniAppIdRef.current) {
      prevMiniAppIdRef.current = activeMiniAppId;
      if (activeTool) {
        onAutoSwitchTool?.("miniapp");
      } else {
        setMiniAppPulse(true);
        const timer = window.setTimeout(() => setMiniAppPulse(false), 4000);
        return () => window.clearTimeout(timer);
      }
    }
    prevMiniAppIdRef.current = activeMiniAppId;
    return undefined;
  }, [activeMiniAppId, activeTool, onAutoSwitchTool]);

  const threadMessages = thread ? snapshot.messagesByThread[thread.id] ?? [] : [];
  const lastMsg = threadMessages[threadMessages.length - 1];

  useEffect(() => {
    if (!lastMsg) return;
    if (prevLastMsgIdRef.current && prevLastMsgIdRef.current !== lastMsg.id) {
      const surface = lastMsg.actionCard?.surface;
      if (surface === "browser") {
        if (activeTool) {
          onAutoSwitchTool?.("browser");
        } else {
          setBrowserPulse(true);
        }
      } else if (surface === "mini_app") {
        if (activeTool) {
          onAutoSwitchTool?.("miniapp");
        } else {
          setMiniAppPulse(true);
        }
      } else if (surface === "shell") {
        if (activeTool) {
          onAutoSwitchTool?.("terminal");
        }
      }
    }
    prevLastMsgIdRef.current = lastMsg.id;
  }, [lastMsg, activeTool, onAutoSwitchTool]);

  return {
    runningProcs,
    pendingDiffCount,
    browserPulse,
    miniAppPulse,
    clearBrowserPulse: () => setBrowserPulse(false),
    clearMiniAppPulse: () => setMiniAppPulse(false),
  };
}

function InlineMiniAppPreview() {
  const { snapshot, activeMiniAppId, openMiniApp } = useAppState();
  const [selectedId, setSelectedId] = useState<string>(activeMiniAppId || "");
  const isElectron = Boolean(typeof window !== "undefined" && window.threePace?.isElectron);

  useEffect(() => {
    if (activeMiniAppId) {
      setSelectedId(activeMiniAppId);
    }
  }, [activeMiniAppId]);

  const chosen =
    snapshot.miniApps.find((m) => m.id === selectedId) ??
    snapshot.miniApps.find((m) => m.id === activeMiniAppId) ??
    snapshot.miniApps[0];

  const openExternal = (target: string) => {
    if (window.threePace?.openExternal) {
      void window.threePace.openExternal(target);
    } else {
      window.open(target, "_blank", "noopener,noreferrer");
    }
  };

  if (snapshot.miniApps.length === 0) {
    return (
      <div
        className="flex h-full min-h-[160px] items-center justify-center rounded-[12px] px-3 text-center text-[12px]"
        style={{ background: "var(--bg-elevated)", color: "var(--ink-tertiary)" }}
      >
        暂无已挂载的小程序
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      <div className="flex shrink-0 items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          {snapshot.miniApps.map((app) => {
            const active = app.id === chosen?.id;
            return (
              <button
                key={app.id}
                type="button"
                onClick={() => setSelectedId(app.id)}
                className={`tp-chip${active ? " tp-is-active" : ""}`}
                style={{ height: 22, fontSize: 11, padding: "0 8px" }}
              >
                {app.name}
              </button>
            );
          })}
        </div>
        {chosen ? (
          <Button size="xs" variant="ghost" onClick={() => openMiniApp(chosen.id)}>
            全屏 <ExternalLink size={11} />
          </Button>
        ) : null}
      </div>

      <div
        className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[12px] p-2"
        style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
      >
        {chosen?.kind === "url" && chosen.url ? (
          isElectron ? (
            <webview
              key={chosen.id}
              src={chosen.url}
              partition={`persist:3pace-app-${chosen.id}`}
              allowpopups={true}
              className="min-h-[200px] w-full flex-1 rounded-[8px] bg-white"
              style={{ border: "0.5px solid var(--edge-hairline)" }}
            />
          ) : (
            <div className="flex flex-col gap-1.5 p-1.5">
              <div style={{ fontSize: 12.5, fontWeight: 600 }}>{chosen.name}</div>
              <div className="font-mono-code truncate" style={{ fontSize: 11, color: "var(--ink-tertiary)" }}>
                {chosen.url}
              </div>
              {chosen.description ? (
                <div style={{ fontSize: 11.5, color: "var(--ink-secondary)" }}>{chosen.description}</div>
              ) : null}
              <div className="pt-1">
                <Button size="xs" variant="secondary" onClick={() => openExternal(chosen.url!)}>
                  <ExternalLink size={11} /> 外部打开
                </Button>
              </div>
            </div>
          )
        ) : chosen?.kind === "html" ? (
          <iframe
            title={chosen.name}
            sandbox="allow-scripts allow-forms"
            srcDoc={chosen.htmlContent ?? ""}
            className="min-h-[200px] w-full flex-1 rounded-[8px] bg-white"
            style={{ border: "0.5px solid var(--edge-hairline)" }}
          />
        ) : (
          <div className="p-2 text-[12px]" style={{ color: "var(--ink-tertiary)" }}>
            暂无可展示的小程序画面
          </div>
        )}
      </div>
    </div>
  );
}

export function RoomDetailSidebar({
  section,
  onSectionChange,
  onClose,
  onPreviewDocInWorkspace,
  onMentionBot,
  onInsertIntoComposer,
  activeLiveTool,
  onChangeLiveTool,
  focusedDocId,
  focusedReviewId,
  onSelectFileFocus,
}: RoomDetailSidebarProps) {
  const {
    snapshot,
    activeThreadId,
    updateGroup,
    updateProject,
    updateBot,
    updateThreadFlags,
    openThread,
    refreshSnapshot,
  } = useAppState();

  const [internalLiveTool, setInternalLiveTool] = useState<WorkspaceToolKind>("terminal");
  const liveTool = activeLiveTool ?? internalLiveTool;
  const handleSelectLiveTool = useCallback(
    (next: WorkspaceToolKind) => {
      setInternalLiveTool(next);
      onChangeLiveTool?.(next);
    },
    [onChangeLiveTool],
  );

  const {
    runningProcs,
    pendingDiffCount,
    browserPulse,
    miniAppPulse,
    clearBrowserPulse,
    clearMiniAppPulse,
  } = useLiveIndicators(section === "live" ? liveTool : null, handleSelectLiveTool);

  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [savingTitle, setSavingTitle] = useState(false);

  // Overview Tier 1: Ordered Norm / Memory Rows
  const [expandedNormId, setExpandedNormId] = useState<string | null>(null);
  const [normEditMode, setNormEditMode] = useState(false);
  const [normDraft, setNormDraft] = useState("");
  const [addingNorm, setAddingNorm] = useState(false);
  const [newNormSlotName, setNewNormSlotName] = useState("");

  // Overview Tier 2: Doc creation menu & inline input
  const [newDocMenuOpen, setNewDocMenuOpen] = useState(false);
  const [creatingKind, setCreatingKind] = useState<"doc" | "sheet" | null>(null);
  const [newDocTitle, setNewDocTitle] = useState("");
  const [creatingDoc, setCreatingDoc] = useState(false);
  const newDocMenuRef = useRef<HTMLDivElement | null>(null);

  // Members & Skills & Settings state
  const [showAddBots, setShowAddBots] = useState(false);
  const [expandingSkillBotId, setExpandingSkillBotId] = useState<string | null>(null);

  const [compacting, setCompacting] = useState(false);
  const [compactDone, setCompactDone] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [confirmDeleteGroup, setConfirmDeleteGroup] = useState(false);
  const [deletingGroup, setDeletingGroup] = useState(false);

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

  const botMap = useMemo(
    () => new Map<string, Bot>(snapshot.bots.map((b) => [b.id, b])),
    [snapshot.bots],
  );

  const memberBots = useMemo(
    () =>
      group
        ? group.memberBotIds.map((id) => botMap.get(id)).filter((b): b is Bot => Boolean(b))
        : dmBot
          ? [dmBot]
          : [],
    [group, dmBot, botMap],
  );

  const availableBotsToPull = useMemo(() => {
    if (!group) return [];
    const allowed = snapshot.bots.filter(
      (b) => !group.memberBotIds.includes(b.id) && isBotAllowedInProject(b, resolvedProjectId),
    );
    const resident = allowed.filter((b) => !isExclusiveBot(b));
    const exclusive = allowed.filter((b) => isExclusiveBot(b));
    return [...resident, ...exclusive];
  }, [group, snapshot.bots, resolvedProjectId]);

  const overviewNormRows = useMemo<OverviewNormRow[]>(() => {
    if (project) {
      if (project.normDocs && project.normDocs.length > 0) {
        return [...project.normDocs]
          .sort((a, b) => a.order - b.order)
          .map((nd, idx) => ({
            id: nd.id,
            slot: nd.slot || nd.title,
            title: nd.title || nd.slot,
            content:
              idx === 0 && !nd.content && project.sharedMarkdown
                ? project.sharedMarkdown
                : (nd.content ?? ""),
            order: nd.order,
            updatedAt: nd.updatedAt,
            removable: idx >= 2,
          }));
      }
      return [
        {
          id: "mem",
          slot: "项目记忆",
          title: "项目记忆",
          content: project.sharedMarkdown ?? "",
          order: 0,
          updatedAt: project.updatedAt,
          removable: false,
        },
        {
          id: "design",
          slot: "设计规范",
          title: "设计规范",
          content: "",
          order: 1,
          updatedAt: project.updatedAt,
          removable: false,
        },
      ];
    }

    if (group) {
      if (group.normDocs && group.normDocs.length > 0) {
        return [...group.normDocs]
          .sort((a, b) => a.order - b.order)
          .map((nd, idx) => ({
            id: nd.id,
            slot: nd.slot || nd.title,
            title: nd.title || nd.slot,
            content: nd.content ?? "",
            order: nd.order,
            updatedAt: nd.updatedAt,
            removable: idx >= 2,
          }));
      }
      return [
        {
          id: "mem",
          slot: "项目记忆",
          title: "项目记忆",
          content: "",
          order: 0,
          updatedAt: group.createdAt,
          removable: false,
        },
        {
          id: "design",
          slot: "设计规范",
          title: "设计规范",
          content: "",
          order: 1,
          updatedAt: group.createdAt,
          removable: false,
        },
      ];
    }

    if (dmBot) {
      return [
        {
          id: "bot_mem_general",
          slot: "通用记忆",
          title: "通用记忆",
          content: dmBot.memoryGeneral ?? "",
          order: 0,
          updatedAt: dmBot.createdAt,
          removable: false,
        },
        {
          id: "bot_mem_private",
          slot: "主人私密记忆",
          title: "主人私密记忆",
          content: dmBot.memoryOwnerPrivate ?? "",
          order: 1,
          updatedAt: dmBot.createdAt,
          removable: false,
        },
      ];
    }

    return [];
  }, [project, group, dmBot]);

  const projectDocs = useMemo(
    () =>
      project
        ? snapshot.docs
            .filter((d) => d.projectId === project.id)
            .sort((a, b) => b.updatedAt - a.updatedAt)
        : [],
    [project, snapshot.docs],
  );

  const projectFolders = useMemo(
    () => (project ? snapshot.mountedFolders.filter((f) => f.projectId === project.id) : []),
    [project, snapshot.mountedFolders],
  );

  const threadArtifacts = useMemo(
    () => (thread ? snapshot.artifacts.filter((a) => a.threadId === thread.id) : []),
    [thread, snapshot.artifacts],
  );

  const localThreadDocs = useMemo(() => {
    if (!thread || project) return [];
    const artDocIds = new Set(
      threadArtifacts.map((a) => a.docId).filter((id): id is string => Boolean(id)),
    );
    return snapshot.docs
      .filter(
        (d) =>
          (group && d.groupId === group.id) ||
          (dmBot && d.createdByBotId === dmBot.id) ||
          artDocIds.has(d.id),
      )
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }, [thread, project, group, dmBot, snapshot.docs, threadArtifacts]);

  const docsForOverview = project ? projectDocs : localThreadDocs;

  // Tier 3: Chat attachments + non-doc artifacts + mounted folders
  const chatAttachments = useMemo<ChatAttachment[]>(() => {
    if (!thread) return [];
    const msgs = snapshot.messagesByThread[thread.id] ?? [];
    const seen = new Set<string>();
    const collected: ChatAttachment[] = [];
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i]!;
      if (!m.attachments?.length) continue;
      for (const att of m.attachments) {
        const key = att.id || `${att.url}:${att.name}`;
        if (seen.has(key)) continue;
        seen.add(key);
        collected.push(att);
      }
    }
    return collected;
  }, [thread, snapshot.messagesByThread]);

  const nonDocArtifacts = useMemo(
    () => threadArtifacts.filter((a) => !a.docId),
    [threadArtifacts],
  );

  const installedSkills = useMemo<SkillItem[]>(() => {
    const inst = snapshot.skills.filter((s) => s.installed);
    return inst.length > 0 ? inst : snapshot.skills;
  }, [snapshot.skills]);

  const skillMap = useMemo(
    () => new Map<string, SkillItem>(snapshot.skills.map((s) => [s.id, s])),
    [snapshot.skills],
  );

  const thinkingPresets = snapshot.thinkingPresets ?? [];

  // Close + 新建 menu on outside click
  useEffect(() => {
    if (!newDocMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (newDocMenuRef.current?.contains(e.target as Node | null)) return;
      setNewDocMenuOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    return () => window.removeEventListener("mousedown", onPointerDown);
  }, [newDocMenuOpen]);

  // Reset transient states when switching active thread
  useEffect(() => {
    setEditingTitle(false);
    setExpandedNormId(null);
    setNormEditMode(false);
    setNormDraft("");
    setAddingNorm(false);
    setNewNormSlotName("");
    setNewDocMenuOpen(false);
    setCreatingKind(null);
    setNewDocTitle("");
    setShowAddBots(false);
    setConfirmClear(false);
    setConfirmDeleteGroup(false);
  }, [thread?.id]);

  if (!thread) return null;

  const canRenameTitle = Boolean(group || dmBot);
  const displayTitle = group ? group.name : dmBot ? dmBot.name : thread.title;

  const heroSubtitle = project
    ? `所属项目 · ${project.name}${group ? ` · ${memberBots.length} 位 Bot` : ""}`
    : group
      ? `${memberBots.length} 位 AI 成员${group.memberFriendIds.length > 0 ? ` · ${group.memberFriendIds.length} 位协作好友` : ""}`
      : dmBot
        ? `${dmBot.title} · ${formatModelLabel(dmBot.model)}`
        : dmFriend
          ? `${dmFriend.status === "online" ? "P2P 在线" : "离线"} · 好友直连`
          : thread.subtitle || "协作对话空间";

  const commitTitleRename = async () => {
    const trimmed = titleDraft.trim();
    if (!trimmed || trimmed === displayTitle) {
      setEditingTitle(false);
      return;
    }
    setSavingTitle(true);
    try {
      if (group) {
        await updateGroup(group.id, { name: trimmed });
      } else if (dmBot) {
        await updateBot(dmBot.id, { name: trimmed });
      }
      setEditingTitle(false);
    } finally {
      setSavingTitle(false);
    }
  };

  const persistNormRows = async (rows: OverviewNormRow[]) => {
    const now = Date.now();
    const normDocsPayload: ProjectNormDoc[] = rows.map((r, idx) => ({
      id: r.id,
      slot: r.slot,
      title: r.title,
      content: r.content,
      order: idx,
      updatedAt: r.updatedAt || now,
    }));

    if (project) {
      const memRow = normDocsPayload.find((r) => r.slot === "项目记忆" || r.id === "mem") ?? normDocsPayload[0];
      await updateProject(project.id, {
        normDocs: normDocsPayload,
        sharedMarkdown: memRow ? memRow.content : project.sharedMarkdown,
      });
    } else if (group) {
      await updateGroup(group.id, { normDocs: normDocsPayload });
    }
  };

  const handleSaveNormRow = async (row: OverviewNormRow) => {
    if (dmBot && !project && !group) {
      if (row.id === "bot_mem_private") {
        await updateBot(dmBot.id, { memoryOwnerPrivate: normDraft });
      } else {
        await updateBot(dmBot.id, { memoryGeneral: normDraft });
      }
      setNormEditMode(false);
      return;
    }

    const now = Date.now();
    const nextRows = overviewNormRows.map((r) =>
      r.id === row.id ? { ...r, content: normDraft, updatedAt: now } : r,
    );
    await persistNormRows(nextRows);
    setNormEditMode(false);
  };

  const handleDeleteNormRow = async (row: OverviewNormRow) => {
    if (!row.removable) return;
    const nextRows = overviewNormRows.filter((r) => r.id !== row.id);
    await persistNormRows(nextRows);
    if (expandedNormId === row.id) {
      setExpandedNormId(null);
      setNormEditMode(false);
    }
  };

  const handleAddNormSlot = async () => {
    const slotName = newNormSlotName.trim();
    if (!slotName) {
      setAddingNorm(false);
      return;
    }
    const now = Date.now();
    const newId = `norm_${now}`;
    const nextRows: OverviewNormRow[] = [
      ...overviewNormRows,
      {
        id: newId,
        slot: slotName,
        title: slotName,
        content: "",
        order: overviewNormRows.length,
        updatedAt: now,
        removable: true,
      },
    ];
    setAddingNorm(false);
    setNewNormSlotName("");
    await persistNormRows(nextRows);
    setExpandedNormId(newId);
    setNormDraft("");
    setNormEditMode(true);
  };

  const handleCreateDocSubmit = async () => {
    if (!creatingKind || creatingDoc) return;
    const fallbackTitle = creatingKind === "sheet" ? "未命名表格" : "未命名文档";
    const title = newDocTitle.trim() || fallbackTitle;
    setCreatingDoc(true);
    try {
      const created = await desktopApi.createDoc({
        title,
        kind: creatingKind,
        projectId: project ? project.id : null,
        groupId: group ? group.id : null,
        visibility: project ? "shared" : "private",
      });
      await refreshSnapshot();
      setCreatingKind(null);
      setNewDocTitle("");
      if (created?.id) {
        onPreviewDocInWorkspace(created.id);
      }
    } finally {
      setCreatingDoc(false);
    }
  };

  /* Responder Options for Group */
  const responderValue = group
    ? group.defaultResponder.kind === "bot"
      ? `bot:${group.defaultResponder.botId}`
      : group.defaultResponder.kind
    : "auto";

  const responderOptions = [
    { value: "auto", label: "按模型匹配（智能分配响应）" },
    { value: "mention_only", label: "仅 @ 响应（点名时发言）" },
    ...(memberBots.length > 0
      ? memberBots
      : snapshot.bots.filter((b) => isBotAllowedInProject(b, resolvedProjectId))
    ).map((b) => ({
      value: `bot:${b.id}`,
      label: `指定主理 Bot · ${b.name}`,
      description: formatModelLabel(b.model),
    })),
  ];

  const handleResponderChange = (val: string) => {
    if (!group) return;
    let next: DefaultResponderMode;
    if (val.startsWith("bot:")) {
      next = { kind: "bot", botId: val.slice(4) };
    } else if (val === "mention_only") {
      next = { kind: "mention_only" };
    } else {
      next = { kind: "auto" };
    }
    void updateGroup(group.id, { defaultResponder: next });
  };

  /* Thinking Module Preset Resolution */
  const superpowerPreset =
    thinkingPresets.find((p) => p.id.includes("superpower") || p.name.includes("Superpowers")) ??
    thinkingPresets[0];
  const lightweightPreset =
    thinkingPresets.find((p) => p.id.includes("light") || p.name.includes("轻量")) ??
    thinkingPresets[1];
  const extraPresets = thinkingPresets.filter(
    (p) => p.id !== superpowerPreset?.id && p.id !== lightweightPreset?.id,
  );

  const globalPresetName = snapshot.activeThinkingPresetId
    ? thinkingPresets.find((p) => p.id === snapshot.activeThinkingPresetId)?.name ?? "默认"
    : "无";

  const currentPresetSelection = (() => {
    if (!group) {
      return snapshot.activeThinkingPresetId ?? "none";
    }
    if (group.thinkingPresetId === "none") return "none";
    if (!group.thinkingPresetId) return "follow_global";
    return group.thinkingPresetId;
  })();

  const handleSelectGroupThinking = async (choice: string) => {
    if (group) {
      if (choice === "follow_global") {
        await updateGroup(group.id, {
          thinkingPresetId: snapshot.activeThinkingPresetId ?? null,
        });
      } else if (choice === "none") {
        await updateGroup(group.id, { thinkingPresetId: "none" });
      } else {
        await updateGroup(group.id, { thinkingPresetId: choice });
      }
    } else {
      const nextGlobal = choice === "none" || choice === "follow_global" ? null : choice;
      await desktopApi.saveThinkingPresets({
        presets: snapshot.thinkingPresets,
        activeThinkingPresetId: nextGlobal,
      });
      await refreshSnapshot();
    }
  };

  const hasAnyOtherFiles =
    chatAttachments.length > 0 || nonDocArtifacts.length > 0 || projectFolders.length > 0;

  const liveTools: Array<{
    id: WorkspaceToolKind;
    label: string;
    icon: typeof Terminal;
    dot?: boolean;
    dotTone?: "warning" | "online" | "ink";
    title: string;
  }> = [
    {
      id: "terminal",
      label: "终端",
      icon: Terminal,
      dot: runningProcs.length > 0,
      dotTone: "online",
      title: "终端实时输出",
    },
    {
      id: "browser",
      label: "浏览器",
      icon: Globe,
      dot: browserPulse,
      dotTone: "ink",
      title: "浏览器实时页面",
    },
    {
      id: "miniapp",
      label: "小程序",
      icon: LayoutGrid,
      dot: miniAppPulse,
      dotTone: "ink",
      title: "小程序实时视图",
    },
    {
      id: "screen",
      label: "屏幕",
      icon: Monitor,
      dot: pendingDiffCount > 0,
      dotTone: "warning",
      title: "屏幕与工作区文件预览",
    },
  ];

  const hasAnyLiveActivity =
    runningProcs.length > 0 || pendingDiffCount > 0 || browserPulse || miniAppPulse;

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-white">
      {/* Minimal Top Bar: Close button */}
      <div className="flex shrink-0 items-center justify-end px-3.5 pt-2.5 pb-0.5">
        <button
          type="button"
          aria-label="关闭侧边栏"
          title="关闭"
          onClick={onClose}
          className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-[#6B7280] outline-none transition-colors hover:bg-[#F3F4F6] hover:text-[#111315] focus:outline-none"
        >
          <X size={15} strokeWidth={1.8} />
        </button>
      </div>

      {/* Centered Identity Header: Group/Bot Avatar + Name + Subtitle */}
      <div className="flex shrink-0 flex-col items-center gap-2 px-5 pb-3.5 text-center">
        <ThreadFace thread={thread} snapshot={snapshot} size={58} showOnline />

        <div className="flex min-w-0 max-w-full flex-col items-center gap-0.5">
          {editingTitle ? (
            <div
              className="flex items-center gap-1 rounded-[8px] px-2.5 py-0.5"
              style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-strong)" }}
            >
              <input
                autoFocus
                value={titleDraft}
                onChange={(e) => setTitleDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void commitTitleRename();
                  if (e.key === "Escape") {
                    e.stopPropagation();
                    setEditingTitle(false);
                  }
                }}
                disabled={savingTitle}
                className="min-w-0 flex-1 bg-transparent text-center outline-none"
                style={{ fontSize: 15.5, fontWeight: 600, color: "var(--ink-primary)" }}
              />
              <button
                type="button"
                aria-label="保存名称"
                onClick={() => void commitTitleRename()}
                className="tp-icon-btn tp-icon-btn-sm"
              >
                <Check size={13} />
              </button>
            </div>
          ) : (
            <div className="flex min-w-0 max-w-full items-center justify-center gap-1">
              <h2
                className="m-0 truncate"
                style={{
                  fontSize: 16.5,
                  fontWeight: 600,
                  letterSpacing: "-0.015em",
                  color: "var(--ink-primary)",
                }}
              >
                {displayTitle}
              </h2>
              {canRenameTitle ? (
                <button
                  type="button"
                  aria-label="重命名"
                  title="点击修改名称"
                  onClick={() => {
                    setTitleDraft(displayTitle);
                    setEditingTitle(true);
                  }}
                  className="tp-icon-btn tp-icon-btn-sm shrink-0"
                  style={{ width: 22, height: 22 }}
                >
                  <Pencil size={12} />
                </button>
              ) : null}
            </div>
          )}

          <div
            className="max-w-full truncate"
            style={{ fontSize: 12, color: "var(--ink-tertiary)", lineHeight: 1.4 }}
          >
            {heroSubtitle}
          </div>
        </div>
      </div>

      {/* Centered Clean Underline Navigation Tabs: 概览 · 现场 · 成员 · 技能 · 设置 */}
      <div
        className="flex shrink-0 items-center justify-center gap-5 px-4"
        style={{ borderBottom: "1px solid #EFEFEF" }}
      >
        {(
          [
            { id: "overview" as const, label: "概览" },
            { id: "live" as const, label: "现场" },
            { id: "members" as const, label: "成员" },
            { id: "skills" as const, label: "技能" },
            { id: "settings" as const, label: "设置" },
          ]
        ).map((nav) => (
          <button
            key={nav.id}
            type="button"
            onClick={() => onSectionChange(nav.id)}
            className={`tp-tab flex items-center gap-1${section === nav.id ? " tp-is-active" : ""}`}
            style={{ height: 34, fontSize: 13 }}
          >
            <span>{nav.label}</span>
            {nav.id === "live" && hasAnyLiveActivity ? (
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{
                  background:
                    runningProcs.length > 0
                      ? "var(--status-online)"
                      : pendingDiffCount > 0
                        ? "var(--status-warning)"
                        : "#111315",
                }}
              />
            ) : null}
          </button>
        ))}
      </div>

      {/* Body: Full-height Live Workspace vs Scrollable Detail Sections */}
      {section === "live" ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {/* Compact 4-Segment Pill Switcher: 终端 · 浏览器 · 小程序 · 屏幕 */}
          <div className="shrink-0 px-3.5 pt-3 pb-2.5">
            <div className="grid grid-cols-4 gap-1 rounded-[10px] bg-[#F5F6F8] p-1">
              {liveTools.map((item) => {
                const Icon = item.icon;
                const isActive = liveTool === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    title={item.title}
                    onClick={() => {
                      if (item.id === "browser") clearBrowserPulse();
                      if (item.id === "miniapp") clearMiniAppPulse();
                      handleSelectLiveTool(item.id);
                    }}
                    className={`tp-press relative flex h-[28px] min-w-0 cursor-pointer items-center justify-center gap-1 rounded-[7px] border-0 px-1.5 text-[12px] font-medium outline-none transition-all focus:outline-none ${
                      isActive
                        ? "bg-white text-[#111315] shadow-[0_1px_3px_rgba(0,0,0,0.08)]"
                        : "bg-transparent text-[#6B7280] hover:text-[#111315]"
                    }`}
                  >
                    <Icon size={12.5} strokeWidth={1.8} className="shrink-0" />
                    <span className="truncate leading-none">{item.label}</span>
                    {item.dot ? (
                      <span
                        className="absolute top-1 right-1.5 h-1.5 w-1.5 rounded-full"
                        style={{
                          background:
                            item.dotTone === "online"
                              ? "var(--status-online)"
                              : item.dotTone === "warning"
                                ? "var(--status-warning)"
                                : "#111315",
                        }}
                      />
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Spacious Live Tool Viewport */}
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3.5 pb-3.5">
            {liveTool === "terminal" ? <DockTerminalTab threadId={thread.id} /> : null}
            {liveTool === "browser" ? <DockWebTab /> : null}
            {liveTool === "miniapp" ? <InlineMiniAppPreview /> : null}
            {liveTool === "screen" ? (
              <DockFilesTab
                threadId={thread.id}
                groupId={group?.id}
                projectId={resolvedProjectId}
                focusedDocId={focusedDocId}
                focusedReviewId={focusedReviewId}
                onSelectFocus={onSelectFileFocus}
              />
            ) : null}
          </div>
        </div>
      ) : (
      <div className="min-h-0 flex-1 overflow-y-auto">
        {/* Tab Panel Content */}
        <div className="flex flex-col gap-4 px-3.5 py-3.5">
          {/* ================================================================ */}
          {/* SECTION 1: 概览 — Quiet 3-Tier Vertical Architecture              */}
          {/* Tier 1: Ordered Norm/Memory Rows · Tier 2: Doc · Tier 3: 其他文件 */}
          {/* ================================================================ */}
          {section === "overview" ? (
            <div className="flex flex-col gap-5">
              {/* ------------------------------------------------------------ */}
              {/* TIER 1: Ordered Specification & Memory Rows                  */}
              {/* ------------------------------------------------------------ */}
              {overviewNormRows.length > 0 ? (
                <div className="flex flex-col">
                  <div
                    className="flex flex-col"
                    style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
                  >
                    {overviewNormRows.map((row, idx) => {
                      const isExpanded = expandedNormId === row.id;
                      const previewLine = summarizeOneLine(row.content);
                      const isPrivateRow = row.id === "bot_mem_private";
                      const isDesignRow = row.slot.includes("设计");

                      return (
                        <div
                          key={row.id}
                          style={{
                            borderTop: idx > 0 ? "0.5px solid var(--edge-hairline)" : undefined,
                          }}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              if (isExpanded) {
                                setExpandedNormId(null);
                                setNormEditMode(false);
                              } else {
                                setExpandedNormId(row.id);
                                setNormDraft(row.content);
                                setNormEditMode(!row.content.trim());
                              }
                            }}
                            className="flex w-full items-center justify-between gap-2.5 border-0 bg-transparent px-1.5 py-2.5 text-left cursor-pointer transition-colors hover:bg-[var(--bg-hover)] rounded-[7px]"
                          >
                            <span className="flex shrink-0 items-center gap-2">
                              {isPrivateRow ? (
                                <Lock size={13.5} className="shrink-0 text-[var(--ink-tertiary)]" />
                              ) : isDesignRow ? (
                                <Compass size={13.5} className="shrink-0 text-[var(--ink-tertiary)]" />
                              ) : (
                                <BookOpen size={13.5} className="shrink-0 text-[var(--ink-tertiary)]" />
                              )}
                              <span className="text-[13px] font-medium text-[var(--ink-primary)]">
                                {row.slot}
                              </span>
                            </span>

                            <span className="flex min-w-0 flex-1 items-center justify-end gap-1.5">
                              <span
                                className="max-w-[172px] truncate text-[12px]"
                                style={{
                                  color: previewLine ? "var(--ink-tertiary)" : "var(--ink-muted)",
                                }}
                              >
                                {previewLine || "点击编写"}
                              </span>
                              {isExpanded ? (
                                <ChevronDown size={13} className="shrink-0 text-[var(--ink-muted)]" />
                              ) : (
                                <ChevronRight size={13} className="shrink-0 text-[var(--ink-muted)]" />
                              )}
                            </span>
                          </button>

                          {isExpanded ? (
                            <div className="pb-3 pt-1 px-1.5">
                              {normEditMode ? (
                                <div className="flex flex-col gap-2">
                                  <textarea
                                    rows={6}
                                    autoFocus
                                    value={normDraft}
                                    onChange={(e) => setNormDraft(e.target.value)}
                                    onKeyDown={(e) => {
                                      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
                                        e.preventDefault();
                                        void handleSaveNormRow(row);
                                      } else if (e.key === "Escape") {
                                        e.preventDefault();
                                        if (!row.content.trim()) {
                                          setExpandedNormId(null);
                                        }
                                        setNormEditMode(false);
                                      }
                                    }}
                                    placeholder={`编写「${row.slot}」内容（支持 Markdown，⌘S 保存）…`}
                                    className="font-mono-code w-full resize-y rounded-[10px] p-2.5 outline-none"
                                    style={{
                                      background: "var(--bg-elevated)",
                                      border: "0.5px solid var(--edge-strong)",
                                      color: "var(--ink-primary)",
                                      fontSize: 12,
                                      lineHeight: 1.6,
                                    }}
                                  />
                                  <div className="flex items-center justify-between gap-1.5">
                                    <div>
                                      {row.removable ? (
                                        <button
                                          type="button"
                                          onClick={() => void handleDeleteNormRow(row)}
                                          className="tp-press inline-flex items-center gap-1 border-0 bg-transparent px-1.5 py-0.5 text-[11.5px] text-[var(--status-danger)] cursor-pointer opacity-80 hover:opacity-100"
                                        >
                                          <Trash2 size={11} /> 删除此项
                                        </button>
                                      ) : null}
                                    </div>
                                    <div className="flex items-center gap-1">
                                      <Button
                                        size="xs"
                                        variant="ghost"
                                        onClick={() => {
                                          setNormDraft(row.content);
                                          if (!row.content.trim()) {
                                            setExpandedNormId(null);
                                          }
                                          setNormEditMode(false);
                                        }}
                                      >
                                        取消
                                      </Button>
                                      <Button
                                        size="xs"
                                        variant="primary"
                                        onClick={() => void handleSaveNormRow(row)}
                                      >
                                        <Save size={11} /> 保存
                                      </Button>
                                    </div>
                                  </div>
                                </div>
                              ) : (
                                <div
                                  className="flex flex-col gap-2 rounded-[10px] px-3 py-2.5"
                                  style={{
                                    background: "var(--bg-elevated)",
                                    border: "0.5px solid var(--edge-hairline)",
                                  }}
                                >
                                  <div
                                    className="max-h-[210px] overflow-y-auto text-[12.5px] leading-[1.6]"
                                    style={{ color: "var(--ink-primary)" }}
                                  >
                                    {row.content.trim() ? (
                                      <Markdown text={row.content} />
                                    ) : (
                                      <span className="text-[12px] text-[var(--ink-muted)]">尚未填写内容</span>
                                    )}
                                  </div>
                                  <div className="flex items-center justify-end gap-1 pt-0.5">
                                    {row.removable ? (
                                      <button
                                        type="button"
                                        onClick={() => void handleDeleteNormRow(row)}
                                        className="tp-press inline-flex items-center gap-1 border-0 bg-transparent px-2 py-0.5 text-[11.5px] text-[var(--ink-muted)] hover:text-[var(--status-danger)] cursor-pointer"
                                      >
                                        删除
                                      </button>
                                    ) : null}
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setNormDraft(row.content);
                                        setNormEditMode(true);
                                      }}
                                      className="tp-press inline-flex items-center gap-1 rounded-md border-0 bg-transparent px-2 py-0.5 text-[11.5px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                                    >
                                      <Pencil size={11} /> 编辑
                                    </button>
                                  </div>
                                </div>
                              )}
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>

                  {/* Whisper-quiet + 添加规范 */}
                  {project || group ? (
                    addingNorm ? (
                      <div className="mt-2 flex items-center gap-1.5 px-1">
                        <input
                          autoFocus
                          value={newNormSlotName}
                          onChange={(e) => setNewNormSlotName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              void handleAddNormSlot();
                            } else if (e.key === "Escape") {
                              setAddingNorm(false);
                              setNewNormSlotName("");
                            }
                          }}
                          placeholder="输入规范名称（如 接口规范 / 部署规范）…"
                          className="min-w-0 flex-1 rounded-[8px] px-2.5 py-1 text-[12px] text-[var(--ink-primary)] outline-none"
                          style={{
                            background: "var(--bg-elevated)",
                            border: "0.5px solid var(--edge-strong)",
                          }}
                        />
                        <Button size="xs" variant="primary" onClick={() => void handleAddNormSlot()}>
                          添加
                        </Button>
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() => {
                            setAddingNorm(false);
                            setNewNormSlotName("");
                          }}
                        >
                          取消
                        </Button>
                      </div>
                    ) : (
                      <div className="mt-1.5 px-1">
                        <button
                          type="button"
                          onClick={() => {
                            setNewNormSlotName("");
                            setAddingNorm(true);
                          }}
                          className="tp-press inline-flex items-center gap-1 border-0 bg-transparent px-0.5 py-0.5 text-[12px] text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)] cursor-pointer transition-colors"
                        >
                          <Plus size={12} />
                          <span>添加规范</span>
                        </button>
                      </div>
                    )
                  ) : null}
                </div>
              ) : null}

              {/* ------------------------------------------------------------ */}
              {/* TIER 2: Doc (Project / Group Documents & Sheets)             */}
              {/* ------------------------------------------------------------ */}
              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between px-1.5">
                  <span className="text-[11.5px] font-medium text-[var(--ink-tertiary)]">Doc</span>

                  <div ref={newDocMenuRef} className="relative">
                    <button
                      type="button"
                      onClick={() => setNewDocMenuOpen((v) => !v)}
                      className="tp-press inline-flex items-center gap-0.5 rounded-md border-0 bg-transparent px-1.5 py-0.5 text-[12px] text-[var(--ink-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer transition-colors"
                    >
                      <Plus size={12} />
                      <span>新建</span>
                    </button>

                    {newDocMenuOpen ? (
                      <div
                        className="tp-popover absolute right-0 top-full z-30 mt-1 w-[124px]"
                        style={{ border: "0.5px solid var(--edge-strong)" }}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setNewDocMenuOpen(false);
                            setCreatingKind("doc");
                            setNewDocTitle("");
                          }}
                          className="tp-menu-item text-[12px]"
                        >
                          <span className="inline-flex items-center gap-1.5">
                            <FileText size={12.5} className="text-[var(--ink-secondary)]" />
                            <span>文档</span>
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setNewDocMenuOpen(false);
                            setCreatingKind("sheet");
                            setNewDocTitle("");
                          }}
                          className="tp-menu-item text-[12px]"
                        >
                          <span className="inline-flex items-center gap-1.5">
                            <FileSpreadsheet size={12.5} className="text-[var(--ink-secondary)]" />
                            <span>表格</span>
                          </span>
                        </button>
                      </div>
                    ) : null}
                  </div>
                </div>

                {creatingKind ? (
                  <div className="flex items-center gap-1.5 px-1 py-1">
                    {creatingKind === "sheet" ? (
                      <FileSpreadsheet size={13.5} className="shrink-0 text-[var(--ink-tertiary)]" />
                    ) : (
                      <FileText size={13.5} className="shrink-0 text-[var(--ink-tertiary)]" />
                    )}
                    <input
                      autoFocus
                      value={newDocTitle}
                      onChange={(e) => setNewDocTitle(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void handleCreateDocSubmit();
                        } else if (e.key === "Escape") {
                          setCreatingKind(null);
                          setNewDocTitle("");
                        }
                      }}
                      placeholder={creatingKind === "sheet" ? "输入表格标题，回车创建…" : "输入文档标题，回车创建…"}
                      className="min-w-0 flex-1 rounded-[8px] px-2 py-1 text-[12px] text-[var(--ink-primary)] outline-none"
                      style={{
                        background: "var(--bg-elevated)",
                        border: "0.5px solid var(--edge-strong)",
                      }}
                    />
                    <Button
                      size="xs"
                      variant="primary"
                      disabled={creatingDoc}
                      onClick={() => void handleCreateDocSubmit()}
                    >
                      创建
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => {
                        setCreatingKind(null);
                        setNewDocTitle("");
                      }}
                    >
                      取消
                    </Button>
                  </div>
                ) : null}

                {docsForOverview.length === 0 && !creatingKind ? (
                  <div className="px-1.5 py-2 text-[12px] text-[var(--ink-muted)]">
                    暂无协作文档，点击右上角「+ 新建」创建
                  </div>
                ) : (
                  <div className="flex flex-col">
                    {docsForOverview.map((doc: DocItem, idx) => (
                      <button
                        key={doc.id}
                        type="button"
                        onClick={() => onPreviewDocInWorkspace(doc.id)}
                        className="flex w-full items-center justify-between gap-2.5 border-0 bg-transparent px-1.5 py-2 text-left cursor-pointer transition-colors hover:bg-[var(--bg-hover)] rounded-[7px]"
                        style={{
                          borderTop: idx > 0 ? "0.5px solid var(--edge-hairline)" : undefined,
                        }}
                      >
                        <span className="flex min-w-0 flex-1 items-center gap-2">
                          {doc.kind === "sheet" ? (
                            <FileSpreadsheet size={13.5} className="shrink-0 text-[var(--ink-tertiary)]" />
                          ) : (
                            <FileText size={13.5} className="shrink-0 text-[var(--ink-tertiary)]" />
                          )}
                          <span className="truncate text-[13px] text-[var(--ink-primary)]">
                            {doc.title}
                          </span>
                        </span>
                        <span className="tp-tabular shrink-0 text-[11.5px] text-[var(--ink-muted)]">
                          {formatRelativeTimeShort(doc.updatedAt)}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* ------------------------------------------------------------ */}
              {/* TIER 3: 其他文件 (Chat Attachments, Non-Doc Artifacts, Code)  */}
              {/* ------------------------------------------------------------ */}
              <div className="flex flex-col gap-1">
                <div className="px-1.5">
                  <span className="text-[11.5px] font-medium text-[var(--ink-tertiary)]">其他文件</span>
                </div>

                {!hasAnyOtherFiles ? (
                  <div className="px-1.5 py-2 text-[12px] text-[var(--ink-muted)]">
                    聊天中收发的文件与图片会自动归档到这里
                  </div>
                ) : (
                  <div className="flex flex-col">
                    {chatAttachments.map((att, idx) => (
                      <button
                        key={`att-${att.id}-${idx}`}
                        type="button"
                        onClick={() => revealInFinderOrOpen(att.localPath, att.url)}
                        className="flex w-full items-center justify-between gap-2.5 border-0 bg-transparent px-1.5 py-2 text-left cursor-pointer transition-colors hover:bg-[var(--bg-hover)] rounded-[7px]"
                        style={{
                          borderTop: idx > 0 ? "0.5px solid var(--edge-hairline)" : undefined,
                        }}
                      >
                        <span className="flex min-w-0 flex-1 items-center gap-2">
                          {att.kind === "image" && att.url ? (
                            <img
                              src={att.url}
                              alt=""
                              className="h-5 w-5 shrink-0 rounded-[4px] object-cover"
                              style={{ border: "0.5px solid var(--edge-hairline)" }}
                            />
                          ) : (
                            <File size={13.5} className="shrink-0 text-[var(--ink-tertiary)]" />
                          )}
                          <span className="truncate text-[12.5px] text-[var(--ink-primary)]">
                            {att.name}
                          </span>
                        </span>
                        <span className="tp-tabular shrink-0 text-[11px] text-[var(--ink-muted)]">
                          {formatByteSize(att.sizeBytes)}
                        </span>
                      </button>
                    ))}

                    {nonDocArtifacts.map((art, idx) => (
                      <button
                        key={`art-${art.id}`}
                        type="button"
                        onClick={() => revealInFinderOrOpen(art.localFilePath, null)}
                        className="flex w-full items-center justify-between gap-2.5 border-0 bg-transparent px-1.5 py-2 text-left cursor-pointer transition-colors hover:bg-[var(--bg-hover)] rounded-[7px]"
                        style={{
                          borderTop:
                            idx > 0 || chatAttachments.length > 0
                              ? "0.5px solid var(--edge-hairline)"
                              : undefined,
                        }}
                      >
                        <span className="flex min-w-0 flex-1 items-center gap-2">
                          <File size={13.5} className="shrink-0 text-[var(--ink-tertiary)]" />
                          <span className="truncate text-[12.5px] text-[var(--ink-primary)]">
                            {art.title}
                          </span>
                        </span>
                        <span className="max-w-[110px] truncate text-[11px] text-[var(--ink-muted)]">
                          {art.localFilePath ?? art.createdByName}
                        </span>
                      </button>
                    ))}

                    {projectFolders.map((folder, idx) => (
                      <button
                        key={`fld-${folder.id}`}
                        type="button"
                        onClick={() => revealInFinderOrOpen(folder.rootPath, null)}
                        className="flex w-full items-center justify-between gap-2.5 border-0 bg-transparent px-1.5 py-2 text-left cursor-pointer transition-colors hover:bg-[var(--bg-hover)] rounded-[7px]"
                        style={{
                          borderTop:
                            idx > 0 || chatAttachments.length > 0 || nonDocArtifacts.length > 0
                              ? "0.5px solid var(--edge-hairline)"
                              : undefined,
                        }}
                      >
                        <span className="flex min-w-0 flex-1 items-center gap-2">
                          <Folder size={13.5} className="shrink-0 text-[var(--ink-tertiary)]" />
                          <span className="truncate text-[12.5px] text-[var(--ink-primary)]">
                            {folder.name}
                          </span>
                        </span>
                        <span className="font-mono-code max-w-[132px] truncate text-[10.5px] text-[var(--ink-muted)]">
                          {folder.rootPath}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ) : null}

          {/* ================================================================ */}
          {/* SECTION 2: 成员 (Responder Mode + AI Bots + Friends)              */}
          {/* ================================================================ */}
          {section === "members" ? (
            <div className="flex flex-col gap-4">
              {group ? (
                <>
                  {/* Default Responder Selector */}
                  <div className="flex flex-col gap-1.5">
                    <span style={{ fontSize: 11.5, fontWeight: 600, color: "var(--ink-secondary)" }}>
                      默认响应机制
                    </span>
                    {group.memberFriendIds.length > 0 ? (
                      <div
                        className="rounded-[10px] px-3 py-2"
                        style={{
                          background: "var(--bg-elevated)",
                          border: "0.5px solid var(--edge-hairline)",
                          fontSize: 12,
                          lineHeight: 1.5,
                          color: "var(--ink-tertiary)",
                        }}
                      >
                        多人共享群已关闭默认回复人 · 需要 AI 协助时请 @指定成员 或点击消息「唤醒成员」
                      </div>
                    ) : (
                      <SelectMenu
                        value={responderValue}
                        onChange={handleResponderChange}
                        options={responderOptions}
                        className="w-full"
                      />
                    )}
                  </div>

                  {/* AI Bot Members */}
                  <div className="flex flex-col gap-2">
                    <div className="flex items-center justify-between">
                      <span style={{ fontSize: 11.5, fontWeight: 600, color: "var(--ink-secondary)" }}>
                        AI 成员 ({memberBots.length})
                      </span>
                      {availableBotsToPull.length > 0 ? (
                        <Button
                          size="xs"
                          variant="secondary"
                          onClick={() => setShowAddBots((v) => !v)}
                        >
                          <UserPlus size={11.5} /> {showAddBots ? "收起" : "+ 拉入 Bot"}
                        </Button>
                      ) : null}
                    </div>

                    {showAddBots && availableBotsToPull.length > 0 ? (
                      <div
                        className="flex flex-col gap-1.5 rounded-[12px] p-2.5"
                        style={{ background: "var(--bg-elevated)", border: "0.5px dashed var(--edge-strong)" }}
                      >
                        {availableBotsToPull.map((b) => {
                          const isOwnExclusive = Boolean(resolvedProjectId && isExclusiveBot(b));
                          return (
                            <div key={b.id} className="flex items-center justify-between gap-2 py-1">
                              <div className="flex min-w-0 items-center gap-2">
                                <BotAvatar bot={b} size={24} />
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5">
                                    <span className="truncate" style={{ fontSize: 12.5, fontWeight: 550 }}>
                                      {b.name}
                                    </span>
                                    {resolvedProjectId ? (
                                      <span
                                        className="shrink-0 rounded-full px-1.5 py-0.5"
                                        style={{
                                          fontSize: 9.5,
                                          fontWeight: 550,
                                          background: isOwnExclusive
                                            ? "color-mix(in srgb, var(--status-online) 12%, transparent)"
                                            : "var(--bg-subtle)",
                                          color: isOwnExclusive
                                            ? "var(--status-online)"
                                            : "var(--ink-tertiary)",
                                        }}
                                      >
                                        {isOwnExclusive ? "本项目专属" : "常驻"}
                                      </span>
                                    ) : null}
                                  </div>
                                  <div className="truncate" style={{ fontSize: 11, color: "var(--ink-tertiary)" }}>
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
                          );
                        })}
                      </div>
                    ) : null}

                    <div
                      className="flex flex-col divide-y overflow-hidden rounded-[13px]"
                      style={{
                        background: "var(--bg-elevated)",
                        border: "0.5px solid var(--edge-hairline)",
                        borderColor: "var(--edge-hairline)",
                      }}
                    >
                      {memberBots.length === 0 ? (
                        <div className="px-3 py-5 text-center" style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
                          尚未拉入 AI 成员
                        </div>
                      ) : (
                        memberBots.map((bot) => (
                          <div
                            key={bot.id}
                            className="flex items-center justify-between gap-2 px-3 py-2.5"
                            style={{ borderColor: "var(--edge-hairline)" }}
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              <BotAvatar bot={bot} size={28} />
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span className="truncate" style={{ fontSize: 13, fontWeight: 600 }}>
                                    {bot.name}
                                  </span>
                                  {bot.busy ? <Badge tone="online">思考中</Badge> : null}
                                </div>
                                <div className="truncate" style={{ fontSize: 11, color: "var(--ink-tertiary)" }}>
                                  {formatModelLabel(bot.model)} · {bot.ownerName}
                                </div>
                              </div>
                            </div>

                            <div className="flex shrink-0 items-center gap-1">
                              {onMentionBot ? (
                                <Button
                                  size="xs"
                                  variant="ghost"
                                  onClick={() => onMentionBot(bot.name)}
                                >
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

                  {/* Friend Members Toggles */}
                  <div className="flex flex-col gap-2">
                    <span style={{ fontSize: 11.5, fontWeight: 600, color: "var(--ink-secondary)" }}>
                      协作好友 ({group.memberFriendIds.length})
                    </span>

                    {snapshot.friends.length === 0 ? (
                      <div style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>通讯录暂无好友</div>
                    ) : (
                      <div
                        className="flex flex-col divide-y overflow-hidden rounded-[13px]"
                        style={{
                          background: "var(--bg-elevated)",
                          border: "0.5px solid var(--edge-hairline)",
                          borderColor: "var(--edge-hairline)",
                        }}
                      >
                        {snapshot.friends.map((fr) => {
                          const checked = group.memberFriendIds.includes(fr.id);
                          return (
                            <div
                              key={fr.id}
                              className="flex items-center justify-between gap-2 px-3 py-2"
                              style={{ borderColor: "var(--edge-hairline)" }}
                            >
                              <div className="flex min-w-0 items-center gap-2.5">
                                <Checkbox
                                  checked={checked}
                                  onChange={(next) => {
                                    const ids = next
                                      ? [...group.memberFriendIds, fr.id]
                                      : group.memberFriendIds.filter((id) => id !== fr.id);
                                    void updateGroup(group.id, { memberFriendIds: ids });
                                  }}
                                />
                                <PersonAvatar
                                  name={fr.name}
                                  avatarUrl={fr.avatarUrl}
                                  size={24}
                                  online={fr.status === "online"}
                                />
                                <span className="truncate" style={{ fontSize: 12.5, fontWeight: 500 }}>
                                  {fr.name}
                                </span>
                              </div>
                              <Badge tone={fr.status === "online" ? "online" : "neutral"}>
                                {fr.status === "online" ? "在线" : "离线"}
                              </Badge>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </>
              ) : dmBot ? (
                <div
                  className="flex flex-col gap-3 rounded-[13px] p-3.5"
                  style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <BotAvatar bot={dmBot} size={38} />
                      <div className="min-w-0">
                        <div style={{ fontSize: 14, fontWeight: 600 }}>{dmBot.name}</div>
                        <div style={{ fontSize: 11.5, color: "var(--ink-secondary)" }}>
                          {dmBot.title} · {formatModelLabel(dmBot.model)}
                        </div>
                      </div>
                    </div>
                    <Badge tone={dmBot.busy ? "online" : "neutral"}>
                      {dmBot.busy ? "思考中" : "在线"}
                    </Badge>
                  </div>
                  <div style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                    宿主设备：{dmBot.ownerDeviceName} ({dmBot.ownerName})
                  </div>
                  {dmBot.systemPrompt ? (
                    <div
                      className="pt-2.5"
                      style={{
                        borderTop: "0.5px solid var(--edge-hairline)",
                        fontSize: 12,
                        color: "var(--ink-secondary)",
                        lineHeight: 1.55,
                      }}
                    >
                      {dmBot.systemPrompt}
                    </div>
                  ) : null}
                </div>
              ) : dmFriend ? (
                <div
                  className="flex items-center justify-between gap-3 rounded-[13px] p-3.5"
                  style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <PersonAvatar
                      name={dmFriend.name}
                      avatarUrl={dmFriend.avatarUrl}
                      size={38}
                      online={dmFriend.status === "online"}
                    />
                    <div className="min-w-0">
                      <div style={{ fontSize: 14, fontWeight: 600 }}>{dmFriend.name}</div>
                      <div className="font-mono-code truncate" style={{ fontSize: 11, color: "var(--ink-tertiary)" }}>
                        {dmFriend.irohNodeId}
                      </div>
                    </div>
                  </div>
                  <Badge tone={dmFriend.status === "online" ? "online" : "neutral"}>
                    {dmFriend.status === "online" ? "在线" : "离线"}
                  </Badge>
                </div>
              ) : null}
            </div>
          ) : null}

          {/* ================================================================ */}
          {/* SECTION 3: 技能 (Thinking Module Preset + Equipped Bot Skills)     */}
          {/* ================================================================ */}
          {section === "skills" ? (
            <div className="flex flex-col gap-4">
              {/* Thinking Module Preset Selector */}
              <div className="flex flex-col gap-2">
                <div>
                  <div style={{ fontSize: 11.5, fontWeight: 600, color: "var(--ink-secondary)" }}>
                    {group ? "本群思维模块预设 (Thinking Module)" : "全局思维模块预设"}
                  </div>
                  <div style={{ fontSize: 11, color: "var(--ink-tertiary)" }}>
                    控制需求澄清、方案规划、测试与代码审查等方法论护栏
                  </div>
                </div>

                <div
                  className="flex flex-col divide-y overflow-hidden rounded-[13px]"
                  style={{
                    background: "var(--bg-elevated)",
                    border: "0.5px solid var(--edge-hairline)",
                    borderColor: "var(--edge-hairline)",
                  }}
                >
                  {[
                    ...(group
                      ? [
                          {
                            id: "follow_global",
                            title: "跟随全局",
                            desc: `继承全局默认设定（当前：${globalPresetName}）`,
                          },
                        ]
                      : []),
                    {
                      id: "none",
                      title: "无",
                      desc: "不自动注入思维模块，仅在手动输入 /skill 时触发",
                    },
                    ...(superpowerPreset
                      ? [
                          {
                            id: superpowerPreset.id,
                            title: "Superpowers 严谨工程",
                            desc:
                              superpowerPreset.description ||
                              "完整启用澄清、规划、TDD、排错与审查六大工程护栏",
                          },
                        ]
                      : []),
                    ...(lightweightPreset
                      ? [
                          {
                            id: lightweightPreset.id,
                            title: "轻量快反",
                            desc:
                              lightweightPreset.description ||
                              "保留核心排错与实证验收护栏，兼顾日常快速响应",
                          },
                        ]
                      : []),
                    ...extraPresets.map((ep) => ({
                      id: ep.id,
                      title: ep.name,
                      desc: ep.description || "自定义思维模块组合",
                    })),
                  ].map((opt) => {
                    const active = currentPresetSelection === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => void handleSelectGroupThinking(opt.id)}
                        className="flex w-full items-start justify-between gap-2.5 px-3 py-2.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                        style={{ borderColor: "var(--edge-hairline)" }}
                      >
                        <div className="min-w-0">
                          <div
                            style={{
                              fontSize: 12.5,
                              fontWeight: active ? 600 : 500,
                              color: "var(--ink-primary)",
                            }}
                          >
                            {opt.title}
                          </div>
                          <div style={{ fontSize: 11, color: "var(--ink-tertiary)", lineHeight: 1.45 }}>
                            {opt.desc}
                          </div>
                        </div>
                        {active ? (
                          <Check
                            size={14}
                            className="mt-0.5 shrink-0"
                            style={{ color: "var(--ink-primary)" }}
                          />
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Equipped Skills on Member Bots */}
              <div className="flex flex-col gap-2">
                <span style={{ fontSize: 11.5, fontWeight: 600, color: "var(--ink-secondary)" }}>
                  成员已装备技能 ({memberBots.length})
                </span>

                {memberBots.length === 0 ? (
                  <div
                    className="rounded-[12px] px-3 py-5 text-center"
                    style={{
                      border: "0.5px dashed var(--edge-hairline)",
                      fontSize: 12,
                      color: "var(--ink-tertiary)",
                    }}
                  >
                    当前会话无 AI 成员
                  </div>
                ) : (
                  <div className="flex flex-col gap-2">
                    {memberBots.map((bot) => {
                      const equipped = bot.skillIds
                        .map((sid) => skillMap.get(sid))
                        .filter((sk): sk is SkillItem => Boolean(sk));
                      const managing = expandingSkillBotId === bot.id;

                      return (
                        <div
                          key={bot.id}
                          className="flex flex-col gap-2 rounded-[13px] p-3"
                          style={{
                            background: "var(--bg-elevated)",
                            border: "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-2">
                              <BotAvatar bot={bot} size={22} />
                              <span className="truncate" style={{ fontSize: 12.5, fontWeight: 600 }}>
                                {bot.name}
                              </span>
                              <Badge>{equipped.length} 项</Badge>
                            </div>
                            <Button
                              size="xs"
                              variant="ghost"
                              onClick={() => setExpandingSkillBotId(managing ? null : bot.id)}
                            >
                              {managing ? "完成" : "配置技能"}
                            </Button>
                          </div>

                          {equipped.length === 0 ? (
                            <div style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                              暂未单独挂载专属技能
                            </div>
                          ) : (
                            <div className="flex flex-wrap gap-1">
                              {equipped.map((sk) => (
                                <button
                                  key={sk.id}
                                  type="button"
                                  title={`${sk.description} — 点击填入 /skill:${sk.slug}`}
                                  onClick={() => onInsertIntoComposer?.(`/skill:${sk.slug} `)}
                                  className="tp-chip"
                                  style={{
                                    height: 23,
                                    fontSize: 11,
                                    padding: "0 8px",
                                    background: "var(--bg-panel)",
                                    border: "0.5px solid var(--edge-hairline)",
                                  }}
                                >
                                  <span>{sk.name}</span>
                                </button>
                              ))}
                            </div>
                          )}

                          {managing ? (
                            <div
                              className="mt-1 flex max-h-[180px] flex-col gap-1.5 overflow-y-auto pt-2"
                              style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                            >
                              {installedSkills.map((sk) => {
                                const hasSkill = bot.skillIds.includes(sk.id);
                                return (
                                  <div
                                    key={sk.id}
                                    className="flex items-center justify-between gap-2 py-0.5"
                                  >
                                    <div className="flex min-w-0 items-center gap-2">
                                      <Checkbox
                                        checked={hasSkill}
                                        onChange={(next) => {
                                          const nextIds = next
                                            ? [...bot.skillIds, sk.id]
                                            : bot.skillIds.filter((id) => id !== sk.id);
                                          void updateBot(bot.id, { skillIds: nextIds });
                                        }}
                                      />
                                      <span className="truncate" style={{ fontSize: 12 }}>
                                        {sk.name}
                                      </span>
                                    </div>
                                    <span className="font-mono-code shrink-0" style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>
                                      /{sk.slug}
                                    </span>
                                  </div>
                                );
                              })}
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          ) : null}

          {/* ================================================================ */}
          {/* SECTION 4: 设置 (Compact, Clear, Pin/Hide, Delete Group)          */}
          {/* ================================================================ */}
          {section === "settings" ? (
            <div className="flex flex-col gap-3.5">
              {/* Pin & Visibility */}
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
                    <div style={{ fontSize: 12.5, fontWeight: 550 }}>置顶聊天</div>
                    <div style={{ fontSize: 11, color: "var(--ink-tertiary)" }}>
                      固定在左侧消息列表顶部
                    </div>
                  </div>
                  <Switch
                    checked={thread.pinned}
                    onChange={(next) => void updateThreadFlags(thread.id, { pinned: next })}
                  />
                </div>

                <div
                  className="flex items-center justify-between gap-2 px-3 py-2.5"
                  style={{ borderColor: "var(--edge-hairline)" }}
                >
                  <div>
                    <div style={{ fontSize: 12.5, fontWeight: 550 }}>不显示该聊天</div>
                    <div style={{ fontSize: 11, color: "var(--ink-tertiary)" }}>
                      暂时折叠隐藏，收到新消息或搜索时自动恢复
                    </div>
                  </div>
                  <Button
                    size="xs"
                    variant="secondary"
                    onClick={async () => {
                      await updateThreadFlags(thread.id, { hidden: true });
                      const fallback = snapshot.threads.find(
                        (t) => t.id !== thread.id && !t.hidden,
                      );
                      if (fallback) openThread(fallback.id);
                    }}
                  >
                    <EyeOff size={11} /> 隐藏
                  </Button>
                </div>
              </div>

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
                    <div style={{ fontSize: 12.5, fontWeight: 550 }}>压缩对话上下文</div>
                    <div style={{ fontSize: 11, color: "var(--ink-tertiary)" }}>
                      提炼历史摘要以释放上下文窗口并降低推理耗时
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
                    <div style={{ fontSize: 12.5, fontWeight: 550 }}>清空聊天记录</div>
                    <div style={{ fontSize: 11, color: "var(--ink-tertiary)" }}>
                      清除当前会话中的消息流（保留文档与成员）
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

              {/* Danger Zone: Delete Group */}
              {group ? (
                <div
                  className="flex items-center justify-between gap-2 rounded-[13px] px-3 py-2.5"
                  style={{
                    background: "var(--bg-elevated)",
                    border: "0.5px solid color-mix(in srgb, var(--status-danger) 28%, var(--edge-hairline))",
                  }}
                >
                  <div>
                    <div style={{ fontSize: 12.5, fontWeight: 550, color: "var(--status-danger)" }}>
                      删除并解散群聊
                    </div>
                    <div style={{ fontSize: 11, color: "var(--ink-tertiary)" }}>
                      永久移除该群聊会话（项目共享文档不受影响）
                    </div>
                  </div>
                  {confirmDeleteGroup ? (
                    <div className="flex shrink-0 items-center gap-1">
                      <Button size="xs" variant="ghost" onClick={() => setConfirmDeleteGroup(false)}>
                        取消
                      </Button>
                      <Button
                        size="xs"
                        variant="danger"
                        disabled={deletingGroup}
                        onClick={async () => {
                          setDeletingGroup(true);
                          try {
                            await desktopApi.deleteGroup(group.id);
                            await refreshSnapshot();
                            onClose();
                          } finally {
                            setDeletingGroup(false);
                          }
                        }}
                      >
                        确认删除
                      </Button>
                    </div>
                  ) : (
                    <Button size="xs" variant="danger" onClick={() => setConfirmDeleteGroup(true)}>
                      删除群聊
                    </Button>
                  )}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
      )}
    </div>
  );
}
