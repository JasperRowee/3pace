import React, { useEffect, useState } from "react";
import type {
  AgentWakeup,
  AppBootstrapSnapshot,
  ArtifactItem,
  Bot,
  Group,
  GroupRecipientRouting,
  Project,
  ReviewDiffItem,
  TaskLineItem,
  TeamCustomPermission,
  ThreadSummary,
} from "@3pace/shared";
import { Badge, BotAvatar, PersonAvatar, Switch } from "@3pace/ui";
import {
  Activity,
  AlertCircle,
  ArrowLeft,
  ArrowUpRight,
  Bell,
  BellOff,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  EyeOff,
  Layers,
  Loader2,
  Minimize2,
  Minus,
  Pin,
  Plus,
  Repeat,
  Shield,
  Square,
  Trash2,
  UserMinus,
  UserPlus,
  Users,
  Zap,
} from "lucide-react";
import type { MobileApiClient } from "../api.ts";
import { SwipeBackScreen } from "../components/SwipeBackScreen.tsx";
import { formatShortTime } from "../format.ts";
import { useMobileI18n } from "../lib/i18n.tsx";
import { InspectorTasksView } from "./InspectorTasksView.tsx";

export interface ChatInspectorSheetProps {
  thread: ThreadSummary;
  snapshot: AppBootstrapSnapshot;
  api: MobileApiClient;
  pinnedOverride?: boolean;
  mutedOverride?: boolean;
  diffStatusOverrides: Record<string, ReviewDiffItem["status"]>;
  onTogglePinnedLocal?: (threadId: string, pinned: boolean) => void;
  onToggleMutedLocal?: (threadId: string, muted: boolean) => void;
  onUpdateDiffLocal: (diffId: string, status: ReviewDiffItem["status"]) => void;
  onOpenThread?: (threadId: string) => void;
  onJumpToMessage?: (messageId: string) => void;
  onPreviewArtifact?: (artifact: ArtifactItem) => void;
  groupRouting?: GroupRecipientRouting;
  onChangeGroupRouting?: (next: GroupRecipientRouting) => void;
  discussionEnabled?: boolean;
  onToggleDiscussion?: (enabled: boolean) => void;
  onThreadCleared?: () => void;
  onThreadHidden?: () => void;
  onGroupDeleted?: () => void;
  onClose: () => void;
}

type BotWithRuntimeSettings = Bot & {
  autoPatrolEnabled?: boolean;
  maxConcurrency?: number;
};

function describeWakeupTrigger(w: AgentWakeup): string {
  switch (w.triggerKind) {
    case "on_bot_complete":
      return `等待 ${w.targetBotName || "成员"} 完成后唤醒`;
    case "on_process_exit":
      return `等待后台进程${w.targetProcessId ? ` (${w.targetProcessId.slice(0, 8)})` : ""} 结束后唤醒`;
    case "on_file_change":
      return `监听文件变更${w.targetFilePath ? `：${w.targetFilePath.split("/").pop() || w.targetFilePath}` : ""}`;
    case "after_delay":
      return `定时唤醒${w.triggerAt ? ` · ${formatShortTime(w.triggerAt)}` : ""}`;
    default:
      return "条件触发唤醒";
  }
}

function taskStatusLabel(status: TaskLineItem["status"], phase?: string): { label: string; tone: "online" | "warning" | "neutral" } {
  if (phase === "awaiting_approval") return { label: "待确认方案", tone: "warning" };
  if (phase === "cancelled") return { label: "已取消", tone: "neutral" };
  if (status === "running") return { label: "进行中", tone: "online" };
  if (status === "waiting_user") return { label: "待确认", tone: "warning" };
  if (status === "done") return { label: "已完成", tone: "neutral" };
  if (status === "failed") return { label: "已失败", tone: "warning" };
  return { label: status, tone: "neutral" };
}

function formatTaskElapsed(task: TaskLineItem): string {
  const isActive = task.status === "running" || task.status === "waiting_user";
  const now = Date.now();
  if (isActive) {
    const startTs = task.liveTaskCard?.startedAt ?? task.createdAt ?? task.updatedAt;
    if (!startTs || !Number.isFinite(startTs)) return "刚刚";
    const diffSec = Math.max(0, Math.floor((now - startTs) / 1000));
    if (diffSec < 60) return `${diffSec}s`;
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m`;
    const diffHr = Math.floor(diffMin / 60);
    return `${diffHr}h ${diffMin % 60}m`;
  }
  const refTs = task.completedAt ?? task.updatedAt ?? task.createdAt;
  if (!refTs || !Number.isFinite(refTs)) return "刚刚";
  const diffMin = Math.max(0, Math.floor((now - refTs) / 60_000));
  if (diffMin < 1) return "刚刚";
  if (diffMin < 60) return `${diffMin}分钟前`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}小时前`;
  const d = new Date(refTs);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

export function ChatInspectorSheet({
  thread,
  snapshot,
  api,
  pinnedOverride,
  mutedOverride,
  diffStatusOverrides,
  onTogglePinnedLocal,
  onToggleMutedLocal,
  onUpdateDiffLocal,
  onOpenThread,
  onJumpToMessage,
  onPreviewArtifact,
  discussionEnabled = false,
  onToggleDiscussion,
  onThreadCleared,
  onThreadHidden,
  onGroupDeleted,
  onClose,
}: ChatInspectorSheetProps) {
  const { t } = useMobileI18n();

  const group: Group | undefined =
    thread.kind === "group"
      ? snapshot.groups.find((g) => g.id === thread.targetId || g.threadId === thread.id)
      : undefined;
  const project: Project | undefined = snapshot.projects.find(
    (p) => p.id === (group?.projectId ?? thread.projectId),
  );
  const targetDmBot =
    thread.kind === "bot_dm"
      ? snapshot.bots.find((b) => b.id === thread.targetId || b.dmThreadId === thread.id)
      : undefined;
  const isFriendDm = thread.kind === "friend_dm";
  const targetDmFriend =
    isFriendDm
      ? snapshot.friends.find((f) => f.id === thread.targetId || f.dmThreadId === thread.id)
      : undefined;
  const assistantBotId = snapshot.me.assistantBotId ?? null;
  const isPersonalAssistantDm =
    thread.kind === "bot_dm" &&
    Boolean(assistantBotId) &&
    (thread.targetId === assistantBotId || targetDmBot?.id === assistantBotId);
  const targetDmBotExt = targetDmBot as BotWithRuntimeSettings | undefined;

  const [tab, setTab] = useState<"members" | "project" | "tasks" | "settings">("members");
  const [friendIds, setFriendIds] = useState<string[]>(group?.memberFriendIds ?? []);
  const [botIds, setBotIds] = useState<string[]>(group?.memberBotIds ?? []);
  const [mdDraft, setMdDraft] = useState(project?.sharedMarkdown ?? "");
  const [mdSaved, setMdSaved] = useState(false);
  const [customPermsDraft, setCustomPermsDraft] = useState<TeamCustomPermission[]>(
    project?.customPermissions ?? [],
  );
  const [addingPermOpen, setAddingPermOpen] = useState(false);
  const [newPermName, setNewPermName] = useState("");
  const [newPermPolicy, setNewPermPolicy] = useState<"allow" | "confirm" | "deny">("confirm");

  useEffect(() => {
    setCustomPermsDraft(project?.customPermissions ?? []);
  }, [project?.id, project?.customPermissions]);

  // DM -> auto-create group member picker state
  const [dmGroupNameDraft, setDmGroupNameDraft] = useState("");
  const [dmPickedFriendIds, setDmPickedFriendIds] = useState<string[]>([]);
  const [dmPickedBotIds, setDmPickedBotIds] = useState<string[]>([]);
  const [creatingDmGroup, setCreatingDmGroup] = useState(false);
  const [dmGroupError, setDmGroupError] = useState<string | null>(null);

  // Settings tab state
  const [groupNameDraft, setGroupNameDraft] = useState(group?.name ?? thread.title);
  const [nameSaving, setNameSaving] = useState(false);
  const [nameSaved, setNameSaved] = useState(false);
  const [pinnedLocal, setPinnedLocal] = useState(pinnedOverride ?? thread.pinned);
  const resolveServerMuted = () => {
    const tExt = thread as ThreadSummary & { muted?: boolean; notifyMode?: string };
    const gExt = group as (Group & { muted?: boolean; notifyMode?: string }) | undefined;
    if (mutedOverride !== undefined) return mutedOverride;
    if (typeof gExt?.muted === "boolean") return gExt.muted;
    if (gExt?.notifyMode === "muted") return true;
    if (typeof tExt.muted === "boolean") return tExt.muted;
    if (tExt.notifyMode === "muted") return true;
    return false;
  };
  const [mutedLocal, setMutedLocal] = useState<boolean>(resolveServerMuted);
  const [compacting, setCompacting] = useState(false);
  const [compactedHint, setCompactedHint] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clearedHint, setClearedHint] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDeleteBot, setConfirmDeleteBot] = useState(false);
  const [deletingBot, setDeletingBot] = useState(false);

  // Ultra-simple workflow toggles (几条线 / 先设计吗 / 要确认吗 / 要验收吗)
  const [wfParallel, setWfParallel] = useState<boolean>(() => group?.workflowMode === "parallel");
  const [wfDesignFirst, setWfDesignFirst] = useState<boolean>(() => Boolean(group?.specEnabled));
  const [wfRequireConfirm, setWfRequireConfirm] = useState<boolean>(() => Boolean(group?.requirePlanApproval));
  const [wfRequireVerify, setWfRequireVerify] = useState<boolean>(() => group?.approvalPolicy === "strict");

  useEffect(() => {
    setWfParallel(group?.workflowMode === "parallel");
    setWfDesignFirst(Boolean(group?.specEnabled));
    setWfRequireConfirm(Boolean(group?.requirePlanApproval));
    setWfRequireVerify(group?.approvalPolicy === "strict");
  }, [group?.id, group?.workflowMode, group?.specEnabled, group?.requirePlanApproval, group?.approvalPolicy]);

  // Friend 1v1 incoming remote-control permission state
  const [allowIncomingControl, setAllowIncomingControl] = useState<boolean>(
    () => (targetDmFriend?.remoteControlPolicy ?? "off") !== "off",
  );
  const [remoteControlSaving, setRemoteControlSaving] = useState(false);

  useEffect(() => {
    setAllowIncomingControl((targetDmFriend?.remoteControlPolicy ?? "off") !== "off");
  }, [targetDmFriend?.id, targetDmFriend?.remoteControlPolicy]);

  useEffect(() => {
    if (!isFriendDm || !targetDmFriend || tab !== "settings") return;
    let active = true;
    void api.getFriendRemoteControlPermission(targetDmFriend.id).then((res) => {
      if (active && res.ok) {
        setAllowIncomingControl(res.allowIncomingControl);
      }
    });
    return () => {
      active = false;
    };
  }, [isFriendDm, targetDmFriend?.id, tab, api]);

  useEffect(() => {
    if (isFriendDm && (tab === "project" || tab === "tasks")) {
      setTab("members");
    }
  }, [isFriendDm, tab]);

  // Wakeup & task action state
  const [wakeupBusyId, setWakeupBusyId] = useState<string | null>(null);
  const [dismissedWakeupIds, setDismissedWakeupIds] = useState<Record<string, boolean>>({});
  const [stoppingTaskIds, setStoppingTaskIds] = useState<Record<string, boolean>>({});
  const [expandedTaskIds, setExpandedTaskIds] = useState<Record<string, boolean>>({});

  // Normal Bot DM: Auto-Patrol & Thread Concurrency Cap (default 1)
  const [autoPatrolLocal, setAutoPatrolLocal] = useState<boolean>(
    () => Boolean(targetDmBotExt?.autoPatrolEnabled),
  );
  const [autoPatrolSaving, setAutoPatrolSaving] = useState(false);
  const [maxConcurrencyLocal, setMaxConcurrencyLocal] = useState<number>(() => {
    const raw = Number(targetDmBotExt?.maxConcurrency);
    return Number.isFinite(raw) && raw >= 1 ? Math.min(8, Math.round(raw)) : 1;
  });
  const [maxConcurrencySaving, setMaxConcurrencySaving] = useState(false);
  const [hidingThread, setHidingThread] = useState(false);

  useEffect(() => {
    setAutoPatrolLocal(Boolean(targetDmBotExt?.autoPatrolEnabled));
    const raw = Number(targetDmBotExt?.maxConcurrency);
    setMaxConcurrencyLocal(Number.isFinite(raw) && raw >= 1 ? Math.min(8, Math.round(raw)) : 1);
  }, [targetDmBotExt?.id, targetDmBotExt?.autoPatrolEnabled, targetDmBotExt?.maxConcurrency]);

  useEffect(() => {
    setFriendIds(group?.memberFriendIds ?? []);
    setBotIds(group?.memberBotIds ?? []);
  }, [group?.id, group?.memberFriendIds, group?.memberBotIds]);

  useEffect(() => {
    setGroupNameDraft(group?.name ?? thread.title);
  }, [group?.id, group?.name, thread.title]);

  useEffect(() => {
    setPinnedLocal(pinnedOverride ?? thread.pinned);
  }, [thread.id, thread.pinned, pinnedOverride]);

  useEffect(() => {
    setMutedLocal(resolveServerMuted());
  }, [thread.id, mutedOverride, group]);

  useEffect(() => {
    setMdDraft(project?.sharedMarkdown ?? "");
  }, [project?.id, project?.sharedMarkdown]);

  useEffect(() => {
    setDmGroupNameDraft("");
    setDmPickedFriendIds([]);
    setDmPickedBotIds([]);
    setDmGroupError(null);
  }, [thread.id]);

  const threadMessages = snapshot.messagesByThread[thread.id] ?? [];
  const msgIdByTaskLineId = new Map<string, string>();
  for (const m of threadMessages) {
    if (m.liveTaskCard?.taskLineId) {
      msgIdByTaskLineId.set(m.liveTaskCard.taskLineId, m.id);
    }
  }
  const baseThreadTasks = snapshot.taskLines.filter((t) => t.threadId === thread.id);
  const seenTaskIds = new Set(baseThreadTasks.map((t) => t.id));
  const p2pMessageTasks: TaskLineItem[] = [];
  for (const m of threadMessages) {
    const card = m.liveTaskCard;
    if (!card || seenTaskIds.has(card.taskLineId)) continue;
    seenTaskIds.add(card.taskLineId);
    const derivedStatus: TaskLineItem["status"] =
      card.phase === "completed"
        ? "done"
        : card.phase === "cancelled"
          ? "failed"
          : card.phase === "awaiting_approval"
            ? "waiting_user"
            : "running";
    p2pMessageTasks.push({
      id: card.taskLineId,
      threadId: thread.id,
      title: card.title || "协作任务",
      status: derivedStatus,
      leadBotId: card.leadBotId,
      steps: (card.steps ?? []).map((s) => ({
        id: s.id,
        title: s.title,
        status: s.status === "failed" ? "blocked" : s.status,
      })),
      subagents: [],
      liveTaskCard: card,
      cardMessageId: m.id,
      updatedAt: card.updatedAt,
    });
  }
  const threadTasks = [...baseThreadTasks, ...p2pMessageTasks].sort((a, b) => b.updatedAt - a.updatedAt);
  const pendingWakeups = (snapshot.wakeups ?? []).filter(
    (w) => w.threadId === thread.id && w.status === "pending" && !dismissedWakeupIds[w.id],
  );
  const threadArtifacts = snapshot.artifacts.filter((a) => a.threadId === thread.id);
  const threadDiffs = snapshot.reviewDiffs
    .filter((d) => d.threadId === thread.id)
    .map((d) => ({ ...d, status: diffStatusOverrides[d.id] ?? d.status }));

  const handleFireWakeup = async (wakeupId: string) => {
    if (wakeupBusyId) return;
    setWakeupBusyId(wakeupId);
    try {
      const ok = await api.fireWakeup(wakeupId);
      if (ok) {
        setDismissedWakeupIds((prev) => ({ ...prev, [wakeupId]: true }));
      }
    } finally {
      setWakeupBusyId(null);
    }
  };

  const handleStopTaskLine = async (taskLineId: string) => {
    if (stoppingTaskIds[taskLineId]) return;
    setStoppingTaskIds((prev) => ({ ...prev, [taskLineId]: true }));
    try {
      await api.stopTaskCard(taskLineId);
    } finally {
      setStoppingTaskIds((prev) => {
        const next = { ...prev };
        delete next[taskLineId];
        return next;
      });
    }
  };

  const handleCancelWakeup = async (wakeupId: string) => {
    if (wakeupBusyId) return;
    setWakeupBusyId(wakeupId);
    try {
      const ok = await api.cancelWakeup(wakeupId);
      if (ok) {
        setDismissedWakeupIds((prev) => ({ ...prev, [wakeupId]: true }));
      }
    } finally {
      setWakeupBusyId(null);
    }
  };

  const pullFriend = async (friendId: string) => {
    if (!group || friendIds.includes(friendId)) return;
    const next = [...friendIds, friendId];
    setFriendIds(next);
    await api.updateGroupMembers(group.id, { memberFriendIds: next });
  };

  const removeFriend = async (friendId: string) => {
    if (!group || !friendIds.includes(friendId)) return;
    const next = friendIds.filter((id) => id !== friendId);
    setFriendIds(next);
    await api.updateGroupMembers(group.id, { memberFriendIds: next });
  };

  const pullBot = async (botId: string) => {
    if (!group || botIds.includes(botId)) return;
    const next = [...botIds, botId];
    setBotIds(next);
    await api.updateGroupMembers(group.id, { memberBotIds: next });
  };

  const removeBot = async (botId: string) => {
    if (!group || !botIds.includes(botId)) return;
    const next = botIds.filter((id) => id !== botId);
    setBotIds(next);
    await api.updateGroupMembers(group.id, { memberBotIds: next });
  };

  const handleSaveGroupName = async () => {
    if (!group || nameSaving) return;
    const trimmed = groupNameDraft.trim();
    if (!trimmed) return;
    setNameSaving(true);
    try {
      const ok = await api.updateGroupMembers(group.id, { name: trimmed });
      if (ok) {
        setNameSaved(true);
        window.setTimeout(() => setNameSaved(false), 1500);
      }
    } finally {
      setNameSaving(false);
    }
  };

  const handleTogglePin = async () => {
    const next = !pinnedLocal;
    setPinnedLocal(next);
    onTogglePinnedLocal?.(thread.id, next);
    await api.updateThreadFlags(thread.id, { pinned: next });
  };

  const handleToggleMute = async () => {
    const next = !mutedLocal;
    setMutedLocal(next);
    onToggleMutedLocal?.(thread.id, next);
    await api.updateThreadFlags(thread.id, { muted: next });
    if (group) {
      await api.updateGroupMembers(group.id, {
        muted: next,
        notifyMode: next ? "muted" : "all",
      });
    }
  };

  const handleToggleFriendRemoteControl = async () => {
    if (!targetDmFriend || remoteControlSaving) return;
    const next = !allowIncomingControl;
    setAllowIncomingControl(next);
    setRemoteControlSaving(true);
    try {
      const res = await api.setFriendRemoteControlPermission(targetDmFriend.id, next);
      if (res.ok) {
        setAllowIncomingControl(res.allowIncomingControl);
      } else {
        setAllowIncomingControl(!next);
      }
    } finally {
      setRemoteControlSaving(false);
    }
  };

  const handleToggleAutoPatrol = async () => {
    if (!targetDmBot || targetDmBot.isRemoteFriendBot || autoPatrolSaving) return;
    const next = !autoPatrolLocal;
    setAutoPatrolLocal(next);
    setAutoPatrolSaving(true);
    try {
      const ok = await api.updateBot(targetDmBot.id, { autoPatrolEnabled: next });
      if (!ok) setAutoPatrolLocal(!next);
    } finally {
      setAutoPatrolSaving(false);
    }
  };

  const handleStepMaxConcurrency = async (delta: number) => {
    if (!targetDmBot || targetDmBot.isRemoteFriendBot || maxConcurrencySaving) return;
    const next = Math.max(1, Math.min(8, maxConcurrencyLocal + delta));
    if (next === maxConcurrencyLocal) return;
    const prev = maxConcurrencyLocal;
    setMaxConcurrencyLocal(next);
    setMaxConcurrencySaving(true);
    try {
      const ok = await api.updateBot(targetDmBot.id, { maxConcurrency: next });
      if (!ok) setMaxConcurrencyLocal(prev);
    } finally {
      setMaxConcurrencySaving(false);
    }
  };

  const handleHideThread = async () => {
    if (hidingThread || isPersonalAssistantDm) return;
    setHidingThread(true);
    try {
      const ok = await api.updateThreadFlags(thread.id, { hidden: true });
      if (ok) {
        if (onThreadHidden) {
          onThreadHidden();
        } else if (onGroupDeleted) {
          onGroupDeleted();
        } else {
          onClose();
        }
      }
    } finally {
      setHidingThread(false);
    }
  };

  const toggleDmFriend = (id: string) => {
    setDmPickedFriendIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
    setDmGroupError(null);
  };

  const toggleDmBot = (id: string) => {
    setDmPickedBotIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
    setDmGroupError(null);
  };

  const handleCreateGroupFromDm = async () => {
    if (creatingDmGroup) return;
    if (dmPickedFriendIds.length === 0 && dmPickedBotIds.length === 0) return;

    const memberFriendIds = Array.from(
      new Set([
        ...(targetDmFriend ? [targetDmFriend.id] : []),
        ...dmPickedFriendIds,
      ]),
    );
    const memberBotIds = Array.from(
      new Set([
        ...(targetDmBot ? [targetDmBot.id] : []),
        ...dmPickedBotIds,
      ]),
    );

    const friendNameMap = new Map(snapshot.friends.map((f) => [f.id, f.name]));
    const botNameMap = new Map(snapshot.bots.map((b) => [b.id, b.name]));
    const autoParticipants = [
      ...memberFriendIds.map((id) => friendNameMap.get(id)).filter((x): x is string => Boolean(x)),
      ...memberBotIds.map((id) => botNameMap.get(id)).filter((x): x is string => Boolean(x)),
    ];
    const resolvedName =
      dmGroupNameDraft.trim() ||
      (autoParticipants.length > 0 ? `${autoParticipants.slice(0, 3).join("、")} 群聊` : `${thread.title} 群聊`);

    setCreatingDmGroup(true);
    setDmGroupError(null);
    try {
      const res = await api.createGroup({
        name: resolvedName,
        memberFriendIds,
        memberBotIds,
      });
      if (!res.ok) {
        setDmGroupError("创建群聊失败，请重试");
        return;
      }
      onClose();
      if (res.threadId) {
        onOpenThread?.(res.threadId);
      }
    } catch {
      setDmGroupError("网络连接失败，请稍后重试");
    } finally {
      setCreatingDmGroup(false);
    }
  };

  const handleCompactThread = async () => {
    if (compacting) return;
    setCompacting(true);
    try {
      const ok = await api.compactThread(thread.id);
      if (ok) {
        setCompactedHint(true);
        window.setTimeout(() => setCompactedHint(false), 1800);
      }
    } finally {
      setCompacting(false);
    }
  };

  const handleClearThread = async () => {
    if (clearing) return;
    setClearing(true);
    try {
      const ok = await api.clearThread(thread.id);
      if (ok) {
        setConfirmClear(false);
        setClearedHint(true);
        onThreadCleared?.();
        window.setTimeout(() => setClearedHint(false), 1800);
      }
    } finally {
      setClearing(false);
    }
  };

  const handleDeleteGroup = async () => {
    if (!group || deleting) return;
    setDeleting(true);
    try {
      const ok = await api.deleteGroup(group.id);
      if (ok) {
        setConfirmDelete(false);
        if (onGroupDeleted) {
          onGroupDeleted();
        } else {
          onClose();
        }
      }
    } finally {
      setDeleting(false);
    }
  };

  const canDeleteDmBot = Boolean(
    !group &&
      targetDmBot &&
      !isPersonalAssistantDm &&
      targetDmBot.isRemoteFriendBot !== true,
  );

  const handleDeleteDmBot = async () => {
    if (!targetDmBot || !canDeleteDmBot || deletingBot) return;
    setDeletingBot(true);
    try {
      const ok = await api.deleteBot(targetDmBot.id);
      if (ok) {
        setConfirmDeleteBot(false);
        if (onGroupDeleted) {
          onGroupDeleted();
        } else if (onThreadHidden) {
          onThreadHidden();
        } else {
          onClose();
        }
      }
    } finally {
      setDeletingBot(false);
    }
  };

  const saveProjectMd = async () => {
    if (!project) return;
    await api.updateProject(project.id, { sharedMarkdown: mdDraft });
    setMdSaved(true);
    window.setTimeout(() => setMdSaved(false), 1500);
  };

  const handleRevertDiff = async (diffId: string, decision: "reverted" | "accepted") => {
    onUpdateDiffLocal(diffId, decision);
    await api.revertReviewDiff(diffId, decision);
  };

  const isGroupOwner = Boolean(
    group && (!group.ownerNodeId || !snapshot.me.irohNodeId || group.ownerNodeId === snapshot.me.irohNodeId),
  );

  const activeFriends = snapshot.friends.filter((f) => !f.removedByPeer);
  const dmCandidateFriends = activeFriends.filter((f) => f.id !== targetDmFriend?.id);
  const dmCandidateBots = snapshot.bots.filter((b) => b.id !== targetDmBot?.id);
  const totalDmPicked = dmPickedFriendIds.length + dmPickedBotIds.length;

  const inspectorTabs: Array<{ key: "tasks" | "settings" | "project" | "members"; label: string }> = isFriendDm
    ? [
        { key: "members", label: t("dock.members", "成员") },
        { key: "settings", label: t("dock.settings", "设置") },
      ]
    : [
        {
          key: "tasks",
          label:
            threadTasks.length + pendingWakeups.length + threadDiffs.length > 0
              ? `${t("dock.tasks", "任务")} ${threadTasks.length + pendingWakeups.length + threadDiffs.length}`
              : t("dock.tasks", "任务"),
        },
        { key: "settings", label: t("dock.settings", "设置") },
        { key: "project", label: "规范" },
        { key: "members", label: t("dock.members", "成员") },
      ];

  return (
    <SwipeBackScreen
      onBack={onClose}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 110,
        background: "#FAFAFA",
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
      }}
    >
      {/* Safe-Area Top Header + Desktop-Aligned Monochrome Segmented Tab Bar */}
      <div
        className="tp-safe-top"
        style={{
          background: "#FFFFFF",
          borderBottom: "0.5px solid #E4E4E7",
          flexShrink: 0,
        }}
      >
        <div
          style={{
            height: 52,
            padding: "0 12px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <button
            type="button"
            aria-label="返回会话"
            className="tp-tap"
            onClick={onClose}
            style={{
              width: 36,
              minWidth: 36,
              height: 36,
              minHeight: 36,
              borderRadius: 10,
              border: "none",
              background: "transparent",
              color: "#18181B",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            <ArrowLeft size={19.5} strokeWidth={2.1} />
          </button>

          <div
            style={{
              flex: 1,
              minWidth: 0,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              textAlign: "center",
            }}
          >
            <span
              style={{
                fontSize: 15.5,
                fontWeight: 650,
                letterSpacing: "-0.015em",
                color: "#18181B",
                lineHeight: 1.2,
                maxWidth: "100%",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {group?.name ?? thread.title}
            </span>
            <span
              style={{
                fontSize: 11,
                fontWeight: 500,
                color: "#71717A",
                lineHeight: 1.2,
                marginTop: 1.5,
              }}
            >
              {group
                ? `${botIds.length + friendIds.length + 1} 位成员 · 群聊详情`
                : "会话详情"}
            </span>
          </div>

          <div style={{ width: 36, height: 36, flexShrink: 0 }} />
        </div>

        {/* Desktop-aligned Monochrome Segmented Tab Bar: 任务 | 设置 | 规范 | 成员 */}
        <div style={{ padding: "2px 16px 11px" }}>
          <div
            role="tablist"
            style={{
              display: "grid",
              gridTemplateColumns: `repeat(${inspectorTabs.length}, minmax(0, 1fr))`,
              gap: 3,
              padding: 3,
              borderRadius: 11,
              background: "#F4F4F5",
            }}
          >
            {inspectorTabs.map((item) => {
              const active = tab === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setTab(item.key)}
                  style={{
                    height: 31,
                    borderRadius: 8.5,
                    border: "none",
                    background: active ? "#FFFFFF" : "transparent",
                    color: active ? "#18181B" : "#71717A",
                    fontSize: 12.5,
                    fontWeight: active ? 600 : 500,
                    letterSpacing: "-0.01em",
                    cursor: "pointer",
                    boxShadow: active
                      ? "0 1px 2px rgba(24, 24, 27, 0.08), 0 0 0 0.5px rgba(24, 24, 27, 0.06)"
                      : "none",
                    transition: "background 140ms ease, color 140ms ease",
                    whiteSpace: "nowrap",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    padding: "0 6px",
                  }}
                >
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Scrollable Body on #FAFAFA */}
      <div
        className="tp-scroll-y tp-safe-bottom"
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: "auto",
          background: "#FAFAFA",
          padding: "14px 16px 32px",
          display: "flex",
          flexDirection: "column",
          gap: 14,
        }}
      >
        {/* Single Clean Bot Header Card for Bot DM */}
        {!group && targetDmBot && (
          <div
            style={{
              padding: "12px 14px",
              borderRadius: 14,
              border: "0.5px solid #E4E4E7",
              background: "#FFFFFF",
              display: "flex",
              alignItems: "center",
              gap: 11,
            }}
          >
            <BotAvatar bot={targetDmBot} size={38} showBusyDot />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                <span style={{ fontSize: 14.5, fontWeight: 650, color: "#18181B" }}>
                  {targetDmBot.name}
                </span>
                {isPersonalAssistantDm && (
                  <span
                    style={{
                      fontSize: 10.5,
                      fontWeight: 550,
                      padding: "1.5px 7px",
                      borderRadius: 999,
                      background: "#F4F4F5",
                      color: "#71717A",
                      border: "0.5px solid #E4E4E7",
                    }}
                  >
                    个人助理
                  </span>
                )}
                {targetDmBot.isRemoteFriendBot === true && (
                  <span
                    style={{
                      fontSize: 10.5,
                      fontWeight: 500,
                      padding: "1.5px 7px",
                      borderRadius: 999,
                      border: "0.5px solid #E4E4E7",
                      background: "#F4F4F5",
                      color: "#71717A",
                    }}
                  >
                    来自 {targetDmBot.ownerName || "好友"}
                  </span>
                )}
              </div>
              <div
                style={{
                  fontSize: 11.5,
                  color: "#71717A",
                  marginTop: 2,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {targetDmBot.title ? `${targetDmBot.title} · ` : ""}
                {targetDmBot.model || targetDmBot.engine}
              </div>
            </div>
          </div>
        )}
          {/* TAB 1: MEMBERS (Humans Always First!) */}
          {tab === "members" && (
            <>
              {group ? (
                <>
                  {/* 1. Human Members & P2P Friends FIRST */}
                  <div>
                    <div style={{ fontSize: 12, fontWeight: 500, color: "var(--m-ink-3)", marginBottom: 8 }}>
                      群内人类成员（{friendIds.length + 1}）
                    </div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      <div
                        style={{
                          padding: "9px 11px",
                          borderRadius: 13,
                          border: "1px solid var(--m-border)",
                          background: "var(--m-surface)",
                          display: "flex",
                          alignItems: "center",
                          gap: 9,
                        }}
                      >
                        <PersonAvatar name={snapshot.me.name} avatarUrl={snapshot.me.avatarUrl} size={26} online />
                        <span style={{ fontSize: 13.5, fontWeight: 500, color: "var(--m-ink)" }}>
                          {snapshot.me.name}（我 · {snapshot.me.deviceName}）
                        </span>
                      </div>

                      {snapshot.friends
                        .filter((f) => friendIds.includes(f.id))
                        .map((f) => (
                          <div
                            key={f.id}
                            style={{
                              padding: "9px 11px",
                              borderRadius: 13,
                              border: "1px solid var(--m-border)",
                              background: "var(--m-surface)",
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 10,
                            }}
                          >
                            <div style={{ display: "flex", alignItems: "center", gap: 9, minWidth: 0, flex: 1 }}>
                              <PersonAvatar
                                name={f.name}
                                avatarUrl={f.avatarUrl}
                                size={26}
                                online={f.status === "online"}
                              />
                              <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, flex: 1 }}>
                                <span
                                  style={{
                                    fontSize: 13.5,
                                    fontWeight: 500,
                                    color: "#18181B",
                                    overflow: "hidden",
                                    textOverflow: "ellipsis",
                                    whiteSpace: "nowrap",
                                  }}
                                >
                                  {f.name}
                                </span>
                                {f.status === "online" ? (
                                  <span
                                    style={{
                                      display: "inline-flex",
                                      alignItems: "center",
                                      gap: 4,
                                      padding: "1.5px 6.5px",
                                      borderRadius: 999,
                                      background: "#F4F4F5",
                                      color: "#18181B",
                                      fontSize: 10.5,
                                      fontWeight: 500,
                                      flexShrink: 0,
                                    }}
                                  >
                                    <span
                                      style={{
                                        width: 6,
                                        height: 6,
                                        borderRadius: 999,
                                        background: "#16A34A",
                                        flexShrink: 0,
                                      }}
                                    />
                                    在线
                                  </span>
                                ) : (
                                  <span
                                    style={{
                                      fontSize: 11,
                                      fontWeight: 400,
                                      color: "#A1A1AA",
                                      flexShrink: 0,
                                    }}
                                  >
                                    离线
                                  </span>
                                )}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => void removeFriend(f.id)}
                              className="tp-tap"
                              style={{
                                height: 28,
                                minHeight: 28,
                                padding: "0 10px",
                                borderRadius: 999,
                                border: "1px solid var(--m-border)",
                                background: "var(--m-surface)",
                                color: "var(--m-ink-2)",
                                fontSize: 11.5,
                                fontWeight: 400,
                                gap: 4,
                                flexShrink: 0,
                              }}
                            >
                              <UserMinus size={11.5} />
                              <span>移出</span>
                            </button>
                          </div>
                        ))}

                      {activeFriends
                        .filter((f) => !friendIds.includes(f.id) && (!project || project.memberFriendIds.includes(f.id)))
                        .map((f) => (
                          <div
                            key={f.id}
                            style={{
                              padding: "9px 11px",
                              borderRadius: 13,
                              border: "1px dashed var(--m-border)",
                              background: "var(--m-surface)",
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 10,
                            }}
                          >
                            <div style={{ display: "flex", alignItems: "center", gap: 9, minWidth: 0 }}>
                              <PersonAvatar
                                name={f.name}
                                avatarUrl={f.avatarUrl}
                                size={24}
                                online={f.status === "online"}
                              />
                              <span style={{ fontSize: 13.5, fontWeight: 400, color: "var(--m-ink)" }}>{f.name}</span>
                            </div>
                            <button
                              type="button"
                              onClick={() => void pullFriend(f.id)}
                              className="tp-tap"
                              style={{
                                height: 28,
                                minHeight: 28,
                                padding: "0 10px",
                                borderRadius: 999,
                                border: "none",
                                background: "var(--m-capsule-bg)",
                                color: "var(--m-capsule-ink)",
                                fontSize: 11.5,
                                fontWeight: 500,
                                gap: 4,
                                flexShrink: 0,
                              }}
                            >
                              <UserPlus size={11.5} />
                              <span>邀请</span>
                            </button>
                          </div>
                        ))}
                    </div>
                  </div>

                  {/* 2. AI Bots in Group SECOND */}
                  <div>
                    <div style={{ fontSize: 12, fontWeight: 500, color: "var(--m-ink-3)", marginBottom: 8 }}>
                      群内 AI 成员（{botIds.length}）
                    </div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      {snapshot.bots
                        .filter((b) => botIds.includes(b.id))
                        .map((b) => {
                          const isRemote = b.isRemoteFriendBot === true;
                          return (
                            <div
                              key={b.id}
                              style={{
                                padding: "9px 11px",
                                borderRadius: 13,
                                border: "1px solid var(--m-border)",
                                background: "var(--m-surface)",
                                display: "flex",
                                alignItems: "center",
                                gap: 10,
                              }}
                            >
                              <BotAvatar bot={b} size={28} showBusyDot />
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                                  <span
                                    style={{
                                      fontSize: 13.5,
                                      fontWeight: 500,
                                      color: "var(--m-ink)",
                                      overflow: "hidden",
                                      textOverflow: "ellipsis",
                                      whiteSpace: "nowrap",
                                    }}
                                  >
                                    {b.name}
                                  </span>
                                  {isRemote && (
                                    <span
                                      style={{
                                        fontSize: 10,
                                        fontWeight: 400,
                                        padding: "1px 6px",
                                        borderRadius: 999,
                                        border: "0.5px solid var(--m-border)",
                                        background: "var(--m-subtle)",
                                        color: "var(--m-ink-2)",
                                        flexShrink: 0,
                                      }}
                                    >
                                      来自 {b.ownerName || "好友"}
                                    </span>
                                  )}
                                </div>
                                <div
                                  style={{
                                    fontSize: 11.5,
                                    fontWeight: 400,
                                    color: "var(--m-ink-3)",
                                    overflow: "hidden",
                                    textOverflow: "ellipsis",
                                    whiteSpace: "nowrap",
                                  }}
                                >
                                  {b.model || b.engine} · {b.ownerDeviceName}
                                </div>
                              </div>
                              {!isRemote && (
                                <button
                                  type="button"
                                  onClick={() => void removeBot(b.id)}
                                  className="tp-tap"
                                  style={{
                                    height: 28,
                                    minHeight: 28,
                                    padding: "0 10px",
                                    borderRadius: 999,
                                    border: "1px solid var(--m-border)",
                                    background: "var(--m-surface)",
                                    color: "var(--m-ink-2)",
                                    fontSize: 11.5,
                                    fontWeight: 400,
                                    gap: 4,
                                    flexShrink: 0,
                                  }}
                                >
                                  <UserMinus size={11.5} />
                                  <span>移除</span>
                                </button>
                              )}
                            </div>
                          );
                        })}

                      {snapshot.bots
                        .filter((b) => !botIds.includes(b.id) && (!project || project.botIds.includes(b.id)))
                        .map((b) => {
                          const isRemote = b.isRemoteFriendBot === true;
                          return (
                            <div
                              key={b.id}
                              style={{
                                padding: "9px 11px",
                                borderRadius: 13,
                                border: "1px dashed var(--m-border)",
                                background: "var(--m-surface)",
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: 10,
                              }}
                            >
                              <div style={{ display: "flex", alignItems: "center", gap: 9, minWidth: 0 }}>
                                <BotAvatar bot={b} size={24} />
                                <div style={{ minWidth: 0 }}>
                                  <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                                    <span style={{ fontSize: 13.5, fontWeight: 500, color: "var(--m-ink)" }}>{b.name}</span>
                                    {isRemote && (
                                      <span
                                        style={{
                                          fontSize: 10,
                                          fontWeight: 400,
                                          padding: "1px 6px",
                                          borderRadius: 999,
                                          border: "0.5px solid var(--m-border)",
                                          background: "var(--m-subtle)",
                                          color: "var(--m-ink-2)",
                                          flexShrink: 0,
                                        }}
                                      >
                                        来自 {b.ownerName || "好友"}
                                      </span>
                                    )}
                                  </div>
                                  <div style={{ fontSize: 11, fontWeight: 400, color: "var(--m-ink-3)" }}>{b.model || b.engine}</div>
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => void pullBot(b.id)}
                                className="tp-tap"
                                style={{
                                  height: 28,
                                  minHeight: 28,
                                  padding: "0 10px",
                                  borderRadius: 999,
                                  border: "none",
                                  background: "var(--m-capsule-bg)",
                                  color: "var(--m-capsule-ink)",
                                  fontSize: 11.5,
                                  fontWeight: 500,
                                  gap: 4,
                                  flexShrink: 0,
                                }}
                              >
                                <UserPlus size={11.5} />
                                <span>拉进群</span>
                              </button>
                            </div>
                          );
                        })}
                    </div>
                  </div>
                </>
              ) : (
                /* DM View: Current Participant + Add Members to Auto-Create Group (Humans First) */
                <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <div style={{ fontSize: 12, fontWeight: 500, color: "var(--m-ink-3)" }}>当前会话成员</div>
                    <div
                      style={{
                        padding: "9px 11px",
                        borderRadius: 13,
                        border: "1px solid var(--m-border)",
                        background: "var(--m-surface)",
                        display: "flex",
                        alignItems: "center",
                        gap: 9,
                      }}
                    >
                      <PersonAvatar name={snapshot.me.name} avatarUrl={snapshot.me.avatarUrl} size={26} online />
                      <span style={{ fontSize: 13.5, fontWeight: 500, color: "var(--m-ink)" }}>
                        {snapshot.me.name}（我）
                      </span>
                    </div>

                    {targetDmFriend && (
                      <div
                        style={{
                          padding: "9px 11px",
                          borderRadius: 13,
                          border: "1px solid var(--m-border)",
                          background: "var(--m-surface)",
                          display: "flex",
                          alignItems: "center",
                          gap: 9,
                        }}
                      >
                        <PersonAvatar
                          name={targetDmFriend.name}
                          avatarUrl={targetDmFriend.avatarUrl}
                          size={28}
                          online={targetDmFriend.status === "online"}
                        />
                        <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, flex: 1 }}>
                          <span
                            style={{
                              fontSize: 13.5,
                              fontWeight: 500,
                              color: "#18181B",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {targetDmFriend.name}
                          </span>
                          {targetDmFriend.status === "online" ? (
                            <span
                              style={{
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 4,
                                padding: "1.5px 6.5px",
                                borderRadius: 999,
                                background: "#F4F4F5",
                                color: "#18181B",
                                fontSize: 10.5,
                                fontWeight: 500,
                                flexShrink: 0,
                              }}
                            >
                              <span
                                style={{
                                  width: 6,
                                  height: 6,
                                  borderRadius: 999,
                                  background: "#16A34A",
                                  flexShrink: 0,
                                }}
                              />
                              在线
                            </span>
                          ) : (
                            <span
                              style={{
                                fontSize: 11,
                                fontWeight: 400,
                                color: "#A1A1AA",
                                flexShrink: 0,
                              }}
                            >
                              离线
                            </span>
                          )}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Add Members from DM -> Auto-Create Group */}
                  {(dmCandidateFriends.length > 0 || dmCandidateBots.length > 0) && (
                    <div
                      style={{
                        padding: 12,
                        borderRadius: 14,
                        border: "1px solid var(--m-border)",
                        background: "var(--m-card-soft)",
                        display: "flex",
                        flexDirection: "column",
                        gap: 11,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                        <span
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 6,
                            fontSize: 12.5,
                            fontWeight: 500,
                            color: "var(--m-ink)",
                          }}
                        >
                          <Users size={13.5} strokeWidth={1.8} />
                          <span>拉人建群</span>
                        </span>
                        <span style={{ fontSize: 11.5, fontWeight: 400, color: "var(--m-ink-3)" }}>
                          选择成员自动创建群聊
                        </span>
                      </div>

                      {/* Real Human Friends FIRST */}
                      {dmCandidateFriends.length > 0 && (
                        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                          <div style={{ fontSize: 11.5, fontWeight: 500, color: "var(--m-ink-3)" }}>
                            真实好友（已选 {dmPickedFriendIds.length}）
                          </div>
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                            {dmCandidateFriends.map((f) => {
                              const picked = dmPickedFriendIds.includes(f.id);
                              return (
                                <button
                                  key={f.id}
                                  type="button"
                                  onClick={() => toggleDmFriend(f.id)}
                                  className="tp-tap"
                                  style={{
                                    height: 32,
                                    minHeight: 32,
                                    padding: "0 10px 0 5px",
                                    borderRadius: 999,
                                    border: picked ? "1px solid var(--m-ink)" : "1px solid var(--m-border)",
                                    background: picked ? "var(--m-capsule-bg)" : "var(--m-surface)",
                                    color: picked ? "var(--m-capsule-ink)" : "var(--m-ink)",
                                    fontSize: 12,
                                    fontWeight: picked ? 500 : 400,
                                    gap: 6,
                                  }}
                                >
                                  <PersonAvatar
                                    name={f.name}
                                    avatarUrl={f.avatarUrl}
                                    size={20}
                                    online={f.status === "online"}
                                  />
                                  <span>{f.name}</span>
                                  {picked && <Check size={11.5} strokeWidth={2.2} />}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {/* AI Bots SECOND */}
                      {dmCandidateBots.length > 0 && (
                        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                          <div style={{ fontSize: 11.5, fontWeight: 500, color: "var(--m-ink-3)" }}>
                            AI 成员（已选 {dmPickedBotIds.length}）
                          </div>
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                            {dmCandidateBots.map((b) => {
                              const picked = dmPickedBotIds.includes(b.id);
                              return (
                                <button
                                  key={b.id}
                                  type="button"
                                  onClick={() => toggleDmBot(b.id)}
                                  className="tp-tap"
                                  style={{
                                    height: 32,
                                    minHeight: 32,
                                    padding: "0 10px 0 5px",
                                    borderRadius: 999,
                                    border: picked ? "1px solid var(--m-ink)" : "1px solid var(--m-border)",
                                    background: picked ? "var(--m-capsule-bg)" : "var(--m-surface)",
                                    color: picked ? "var(--m-capsule-ink)" : "var(--m-ink)",
                                    fontSize: 12,
                                    fontWeight: picked ? 500 : 400,
                                    gap: 6,
                                  }}
                                >
                                  <BotAvatar bot={b} size={20} />
                                  <span>{b.name}</span>
                                  {picked && <Check size={11.5} strokeWidth={2.2} />}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {totalDmPicked > 0 && (
                        <input
                          value={dmGroupNameDraft}
                          onChange={(e) => setDmGroupNameDraft(e.target.value)}
                          placeholder="群聊名称（选填，留空自动命名）"
                          style={{
                            width: "100%",
                            height: 36,
                            borderRadius: 10,
                            padding: "0 11px",
                            border: "1px solid var(--m-border)",
                            background: "var(--m-surface)",
                            color: "var(--m-ink)",
                            fontSize: 13,
                            outline: "none",
                          }}
                        />
                      )}

                      {dmGroupError && (
                        <div style={{ fontSize: 12, color: "#DC2626", fontWeight: 400 }}>{dmGroupError}</div>
                      )}

                      <button
                        type="button"
                        disabled={totalDmPicked === 0 || creatingDmGroup}
                        onClick={() => void handleCreateGroupFromDm()}
                        className="tp-tap"
                        style={{
                          height: 36,
                          minHeight: 36,
                          borderRadius: 999,
                          border: "none",
                          background: "var(--m-capsule-bg)",
                          color: "var(--m-capsule-ink)",
                          fontSize: 13,
                          fontWeight: 500,
                          gap: 6,
                          opacity: totalDmPicked > 0 && !creatingDmGroup ? 1 : 0.4,
                        }}
                      >
                        {creatingDmGroup ? (
                          <Loader2 size={13} className="animate-spin" />
                        ) : (
                          <UserPlus size={13} strokeWidth={1.9} />
                        )}
                        <span>
                          {creatingDmGroup
                            ? "正在创建群聊…"
                            : totalDmPicked > 0
                              ? `创建群聊（+${totalDmPicked}）`
                              : "选择成员后自动建群"}
                        </span>
                      </button>
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          {/* TAB 2: PROJECT NORMS */}
          {tab === "project" && (
            <>
              {project ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <span style={{ fontSize: 14, fontWeight: 650, color: "var(--m-ink)" }}>
                      {project.name} · 共享规范 (.md)
                    </span>
                    <span
                      style={{
                        fontSize: 11,
                        padding: "2px 8px",
                        borderRadius: 999,
                        border: "1px solid var(--m-border)",
                        color: "var(--m-ink-2)",
                      }}
                    >
                      项目级规则
                    </span>
                  </div>
                  <textarea
                    value={mdDraft}
                    onChange={(e) => setMdDraft(e.target.value)}
                    rows={8}
                    style={{
                      width: "100%",
                      borderRadius: 12,
                      padding: 11,
                      border: "1px solid var(--m-border)",
                      background: "var(--m-surface)",
                      color: "var(--m-ink)",
                      fontFamily: "var(--font-mono)",
                      fontSize: 12.5,
                      lineHeight: 1.55,
                      outline: "none",
                    }}
                  />
                  <div style={{ display: "flex", justifyContent: "flex-end" }}>
                    <button
                      type="button"
                      onClick={() => void saveProjectMd()}
                      className="tp-tap"
                      style={{
                        height: 32,
                        minHeight: 32,
                        padding: "0 14px",
                        borderRadius: 999,
                        border: "none",
                        background: "var(--m-capsule-bg)",
                        color: "var(--m-capsule-ink)",
                        fontSize: 12.5,
                        fontWeight: 600,
                      }}
                    >
                      {mdSaved ? "已保存" : "保存规范 .md"}
                    </button>
                  </div>

                  {/* Team Custom Permissions (+ 添加自定义权限) */}
                  <div className="tp-hairline-t" style={{ paddingTop: 12, marginTop: 4, display: "flex", flexDirection: "column", gap: 8 }}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5, fontWeight: 650, color: "var(--m-ink)" }}>
                        <Shield size={13} />
                        <span>团队自定义权限（{customPermsDraft.length}）</span>
                      </div>
                      {!addingPermOpen && (
                        <button
                          type="button"
                          onClick={() => setAddingPermOpen(true)}
                          className="tp-tap"
                          style={{
                            height: 26,
                            minHeight: 26,
                            padding: "0 10px",
                            borderRadius: 999,
                            border: "0.5px solid var(--m-border)",
                            background: "var(--m-surface)",
                            color: "var(--m-ink)",
                            fontSize: 11.5,
                            fontWeight: 600,
                            gap: 3,
                          }}
                        >
                          <Plus size={12} />
                          <span>添加自定义权限</span>
                        </button>
                      )}
                    </div>

                    {addingPermOpen && (
                      <div
                        style={{
                          padding: 9,
                          borderRadius: 11,
                          border: "0.5px solid var(--m-border)",
                          background: "var(--m-card-soft)",
                          display: "flex",
                          flexDirection: "column",
                          gap: 7,
                        }}
                      >
                        <input
                          type="text"
                          value={newPermName}
                          onChange={(e) => setNewPermName(e.target.value)}
                          placeholder="权限名称（如：资金交易、对外发布）"
                          style={{
                            width: "100%",
                            height: 32,
                            borderRadius: 8,
                            border: "0.5px solid var(--m-border)",
                            background: "var(--m-surface)",
                            color: "var(--m-ink)",
                            padding: "0 9px",
                            fontSize: 12.5,
                            outline: "none",
                            boxSizing: "border-box",
                          }}
                        />
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                          <div style={{ display: "inline-flex", padding: 2, borderRadius: 999, background: "var(--m-subtle)" }}>
                            {(
                              [
                                { value: "allow" as const, label: "允许" },
                                { value: "confirm" as const, label: "需确认" },
                                { value: "deny" as const, label: "禁止" },
                              ] as const
                            ).map((opt) => (
                              <button
                                key={opt.value}
                                type="button"
                                onClick={() => setNewPermPolicy(opt.value)}
                                style={{
                                  height: 23,
                                  padding: "0 8px",
                                  borderRadius: 999,
                                  border: "none",
                                  background: newPermPolicy === opt.value ? "var(--m-surface)" : "transparent",
                                  color: newPermPolicy === opt.value ? "var(--m-ink)" : "var(--m-ink-3)",
                                  fontSize: 11,
                                  fontWeight: newPermPolicy === opt.value ? 600 : 450,
                                  cursor: "pointer",
                                }}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                          <div style={{ display: "inline-flex", gap: 5 }}>
                            <button
                              type="button"
                              onClick={() => {
                                setAddingPermOpen(false);
                                setNewPermName("");
                              }}
                              className="tp-tap"
                              style={{
                                height: 26,
                                minHeight: 26,
                                padding: "0 9px",
                                borderRadius: 999,
                                border: "0.5px solid var(--m-border)",
                                background: "var(--m-surface)",
                                color: "var(--m-ink-2)",
                                fontSize: 11,
                              }}
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              disabled={!newPermName.trim()}
                              onClick={async () => {
                                const trimmed = newPermName.trim();
                                if (!trimmed) return;
                                const next: TeamCustomPermission[] = [
                                  ...customPermsDraft,
                                  {
                                    id: `perm_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                                    name: trimmed,
                                    defaultPolicy: newPermPolicy,
                                    createdAt: Date.now(),
                                  },
                                ];
                                setCustomPermsDraft(next);
                                setNewPermName("");
                                setAddingPermOpen(false);
                                await api.updateProject(project.id, { customPermissions: next });
                              }}
                              className="tp-tap"
                              style={{
                                height: 26,
                                minHeight: 26,
                                padding: "0 11px",
                                borderRadius: 999,
                                border: "none",
                                background: newPermName.trim() ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                                color: newPermName.trim() ? "var(--m-capsule-ink)" : "var(--m-ink-3)",
                                fontSize: 11,
                                fontWeight: 600,
                              }}
                            >
                              添加
                            </button>
                          </div>
                        </div>
                      </div>
                    )}

                    {customPermsDraft.length > 0 && (
                      <div
                        style={{
                          borderRadius: 12,
                          border: "0.5px solid var(--m-border)",
                          background: "var(--m-surface)",
                          overflow: "hidden",
                        }}
                      >
                        {customPermsDraft.map((perm, idx) => (
                          <div
                            key={perm.id}
                            className={idx > 0 ? "tp-hairline-t" : undefined}
                            style={{
                              padding: "8px 10px",
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 8,
                            }}
                          >
                            <span style={{ fontSize: 12.5, fontWeight: 550, color: "var(--m-ink)", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {perm.name}
                            </span>
                            <div style={{ display: "inline-flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
                              <div style={{ display: "inline-flex", padding: 2, borderRadius: 999, background: "var(--m-subtle)" }}>
                                {(
                                  [
                                    { value: "allow" as const, label: "允许" },
                                    { value: "confirm" as const, label: "需确认" },
                                    { value: "deny" as const, label: "禁止" },
                                  ] as const
                                ).map((opt) => (
                                  <button
                                    key={opt.value}
                                    type="button"
                                    onClick={async () => {
                                      const next = customPermsDraft.map((p) =>
                                        p.id === perm.id ? { ...p, defaultPolicy: opt.value } : p,
                                      );
                                      setCustomPermsDraft(next);
                                      await api.updateProject(project.id, { customPermissions: next });
                                    }}
                                    style={{
                                      height: 22,
                                      padding: "0 7px",
                                      borderRadius: 999,
                                      border: "none",
                                      background: perm.defaultPolicy === opt.value ? "var(--m-surface)" : "transparent",
                                      color: perm.defaultPolicy === opt.value ? "var(--m-ink)" : "var(--m-ink-3)",
                                      fontSize: 10.5,
                                      fontWeight: perm.defaultPolicy === opt.value ? 600 : 450,
                                      cursor: "pointer",
                                    }}
                                  >
                                    {opt.label}
                                  </button>
                                ))}
                              </div>
                              <button
                                type="button"
                                aria-label={`删除 ${perm.name}`}
                                onClick={async () => {
                                  const next = customPermsDraft.filter((p) => p.id !== perm.id);
                                  setCustomPermsDraft(next);
                                  await api.updateProject(project.id, { customPermissions: next });
                                }}
                                className="tp-tap"
                                style={{
                                  width: 22,
                                  minWidth: 22,
                                  height: 22,
                                  minHeight: 22,
                                  borderRadius: 999,
                                  border: "none",
                                  background: "transparent",
                                  color: "var(--m-ink-3)",
                                }}
                              >
                                <Trash2 size={12} />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <div style={{ fontSize: 13.5, color: "var(--m-ink-3)", lineHeight: 1.55 }}>
                  该会话暂未关联项目共享规范 (.md)。
                </div>
              )}
            </>
          )}

          {/* TAB 3: TASKS (Aligned with desktop DockTasksTab: 进行中 / 待触发唤醒 / 产出与变更 / 已完成) */}
          {tab === "tasks" && (() => {
            const activeThreadTasks = threadTasks.filter(
              (tl) => tl.status === "running" || tl.status === "waiting_user",
            );
            const completedThreadTasks = threadTasks.filter(
              (tl) => tl.status !== "running" && tl.status !== "waiting_user",
            );
            const botById = new Map(snapshot.bots.map((b) => [b.id, b]));

            const renderTaskCard = (tl: TaskLineItem) => {
              const targetMessageId =
                tl.cardMessageId ||
                tl.liveTaskCard?.loopState?.cardMessageId ||
                msgIdByTaskLineId.get(tl.id) ||
                null;
              const statusInfo = taskStatusLabel(tl.status, tl.liveTaskCard?.phase);
              const loopState = tl.liveTaskCard?.loopState;
              const isActiveTask = tl.status === "running" || tl.status === "waiting_user";
              const isStopping = Boolean(stoppingTaskIds[tl.id]);
              const hasDetails = tl.steps.length > 0 || tl.subagents.length > 0;
              const isExpanded = expandedTaskIds[tl.id] ?? isActiveTask;
              const totalSteps = tl.steps.length;
              const doneSteps = tl.steps.filter((s) => s.status === "done").length;
              const pct =
                tl.status === "done"
                  ? 100
                  : typeof tl.progressPct === "number"
                    ? Math.max(0, Math.min(100, Math.round(tl.progressPct)))
                    : totalSteps > 0
                      ? Math.max(0, Math.min(100, Math.round((doneSteps / totalSteps) * 100)))
                      : tl.status === "running"
                        ? 30
                        : 0;
              const showProgressBar =
                totalSteps > 0 || isActiveTask || typeof tl.progressPct === "number";
              const leadBot = botById.get(tl.leadBotId);
              const elapsedText = formatTaskElapsed(tl);

              return (
                <div
                  key={tl.id}
                  style={{
                    borderRadius: 12,
                    border: "0.5px solid #E4E4E7",
                    background: "#FFFFFF",
                    overflow: "hidden",
                    display: "flex",
                    flexDirection: "column",
                  }}
                >
                  {/* Summary Header */}
                  <div
                    onClick={() => {
                      if (!hasDetails) return;
                      setExpandedTaskIds((prev) => ({ ...prev, [tl.id]: !isExpanded }));
                    }}
                    style={{
                      padding: "10px 12px",
                      display: "flex",
                      flexDirection: "column",
                      gap: 7,
                      cursor: hasDetails ? "pointer" : "default",
                    }}
                  >
                    {/* Line 1: Status Dot + Title + Ratio + Actions */}
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0, flex: 1 }}>
                        {tl.status === "running" ? (
                          <span
                            style={{
                              width: 7,
                              height: 7,
                              borderRadius: 999,
                              background: "#16A34A",
                              flexShrink: 0,
                            }}
                          />
                        ) : tl.status === "done" ? (
                          <CheckCircle2 size={13.5} strokeWidth={1.9} style={{ color: "#18181B", flexShrink: 0 }} />
                        ) : tl.status === "waiting_user" ? (
                          <span
                            style={{
                              width: 7,
                              height: 7,
                              borderRadius: 999,
                              background: "#71717A",
                              flexShrink: 0,
                            }}
                          />
                        ) : (
                          <AlertCircle size={13.5} strokeWidth={1.9} style={{ color: "#DC2626", flexShrink: 0 }} />
                        )}
                        <span
                          style={{
                            fontSize: 13,
                            fontWeight: 600,
                            color: "#18181B",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                            minWidth: 0,
                          }}
                        >
                          {tl.title}
                        </span>
                      </div>

                      <div style={{ display: "inline-flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
                        <span
                          className="tp-tabular"
                          style={{
                            fontSize: 11,
                            fontWeight: isActiveTask ? 600 : 450,
                            color: isActiveTask ? "#18181B" : "#71717A",
                          }}
                        >
                          {totalSteps > 0 ? `${doneSteps}/${totalSteps}` : statusInfo.label}
                        </span>
                        {onJumpToMessage && targetMessageId && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onJumpToMessage(targetMessageId);
                            }}
                            title="前往气泡"
                            aria-label="前往气泡"
                            className="tp-tap"
                            style={{
                              width: 26,
                              height: 26,
                              minWidth: 26,
                              minHeight: 26,
                              padding: 0,
                              borderRadius: 7,
                              border: "none",
                              background: "transparent",
                              color: "#71717A",
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                            }}
                          >
                            <ArrowUpRight size={13.5} strokeWidth={1.9} />
                          </button>
                        )}
                        {isActiveTask && (
                          <button
                            type="button"
                            disabled={isStopping}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleStopTaskLine(tl.id);
                            }}
                            title="停止任务"
                            aria-label="停止任务"
                            className="tp-tap"
                            style={{
                              height: 24,
                              minHeight: 24,
                              padding: "0 8px",
                              borderRadius: 999,
                              border: "0.5px solid #E4E4E7",
                              background: "#FAFAFA",
                              color: "#18181B",
                              fontSize: 11,
                              fontWeight: 550,
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                              gap: 4,
                              opacity: isStopping ? 0.45 : 1,
                            }}
                          >
                            {isStopping ? (
                              <Loader2 size={10.5} className="animate-spin" />
                            ) : (
                              <Square size={8.5} fill="currentColor" strokeWidth={1.6} />
                            )}
                            <span>停止</span>
                          </button>
                        )}
                        {hasDetails && (
                          isExpanded ? (
                            <ChevronDown size={13} style={{ color: "#A1A1AA" }} />
                          ) : (
                            <ChevronRight size={13} style={{ color: "#A1A1AA" }} />
                          )
                        )}
                      </div>
                    </div>

                    {/* Line 2: Step Progress Bar */}
                    {showProgressBar && (
                      <div
                        style={{
                          width: "100%",
                          height: isActiveTask ? 3 : 2,
                          borderRadius: 999,
                          background: "#F4F4F5",
                          overflow: "hidden",
                        }}
                      >
                        <div
                          style={{
                            width: `${Math.max(pct, tl.status === "running" ? 12 : 0)}%`,
                            height: "100%",
                            borderRadius: 999,
                            background: tl.status === "failed" ? "#DC2626" : "#18181B",
                            opacity: tl.status === "done" ? 0.35 : 1,
                            transition: "width 240ms ease",
                          }}
                        />
                      </div>
                    )}

                    {/* Line 3: Lead Bot + Loop Info + Elapsed Badge */}
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        fontSize: 11,
                        color: "#71717A",
                      }}
                    >
                      <div style={{ display: "inline-flex", alignItems: "center", gap: 5, minWidth: 0 }}>
                        {leadBot && <BotAvatar bot={leadBot} size={14} staticOnly />}
                        <span
                          style={{
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {leadBot?.name ?? "AI 助手"}
                        </span>
                        {loopState && (
                          <span
                            className="tp-tabular"
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 3,
                              padding: "0.5px 6px",
                              borderRadius: 999,
                              background: "#F4F4F5",
                              color: "#52525B",
                              fontSize: 10.5,
                              flexShrink: 0,
                            }}
                          >
                            <Repeat size={10} />
                            第 {loopState.currentRound}
                            {loopState.maxRounds ? `/${loopState.maxRounds}` : ""} 轮
                          </span>
                        )}
                      </div>

                      <span
                        className="tp-tabular"
                        style={{
                          padding: "1px 6px",
                          borderRadius: 999,
                          background: "#F4F4F5",
                          color: "#71717A",
                          fontSize: 10.5,
                          fontWeight: 500,
                          flexShrink: 0,
                        }}
                      >
                        {elapsedText}
                      </span>
                    </div>
                  </div>

                  {/* Expandable Steps & Subagents */}
                  {hasDetails && isExpanded && (
                    <div
                      style={{
                        borderTop: "0.5px solid #F4F4F5",
                        background: "#FAFAFA",
                        padding: "8px 12px 10px",
                        display: "flex",
                        flexDirection: "column",
                        gap: 6,
                      }}
                    >
                      {tl.steps.length > 0 && (
                        <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                          {tl.steps.map((s) => (
                            <div
                              key={s.id}
                              style={{
                                fontSize: 12,
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: 8,
                              }}
                            >
                              <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, flex: 1 }}>
                                {s.status === "done" ? (
                                  <CheckCircle2 size={12.5} strokeWidth={1.9} style={{ color: "#18181B", flexShrink: 0 }} />
                                ) : s.status === "running" ? (
                                  <Loader2 size={12.5} strokeWidth={2} className="animate-spin" style={{ color: "#18181B", flexShrink: 0 }} />
                                ) : s.status === "blocked" ? (
                                  <AlertCircle size={12.5} strokeWidth={1.9} style={{ color: "#71717A", flexShrink: 0 }} />
                                ) : (
                                  <Circle size={11.5} strokeWidth={1.7} style={{ color: "#A1A1AA", flexShrink: 0 }} />
                                )}
                                <span
                                  style={{
                                    overflow: "hidden",
                                    textOverflow: "ellipsis",
                                    whiteSpace: "nowrap",
                                    color:
                                      s.status === "done"
                                        ? "#71717A"
                                        : s.status === "running"
                                          ? "#18181B"
                                          : "#52525B",
                                    fontWeight: s.status === "running" ? 550 : 400,
                                  }}
                                >
                                  {s.title}
                                </span>
                              </div>
                              {s.assigneeName && (
                                <span style={{ fontSize: 11, color: "#A1A1AA", flexShrink: 0 }}>
                                  {s.assigneeName}
                                </span>
                              )}
                            </div>
                          ))}
                        </div>
                      )}

                      {tl.subagents.length > 0 && (
                        <div
                          style={{
                            display: "flex",
                            flexWrap: "wrap",
                            gap: 5,
                            paddingTop: tl.steps.length > 0 ? 5 : 0,
                            borderTop: tl.steps.length > 0 ? "0.5px solid #E4E4E7" : "none",
                          }}
                        >
                          {tl.subagents.map((sub) => (
                            <span
                              key={sub.id}
                              style={{
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 4,
                                padding: "2px 7px",
                                borderRadius: 999,
                                border: "0.5px solid #E4E4E7",
                                background: "#FFFFFF",
                                color: sub.status === "running" ? "#18181B" : "#71717A",
                                fontSize: 11,
                                fontWeight: 500,
                              }}
                            >
                              {sub.status === "running" && (
                                <span style={{ width: 5, height: 5, borderRadius: 999, background: "#16A34A" }} />
                              )}
                              <span>子代理 · {sub.role}</span>
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            };

            return (
              <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                {/* Section 1: 进行中 */}
                {activeThreadTasks.length > 0 && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        fontSize: 11.5,
                        fontWeight: 600,
                        color: "#71717A",
                        padding: "0 2px",
                      }}
                    >
                      <span>进行中</span>
                      <span className="tp-tabular" style={{ color: "#A1A1AA" }}>{activeThreadTasks.length}</span>
                    </div>
                    {activeThreadTasks.map(renderTaskCard)}
                  </div>
                )}

                {/* Section 2: 待触发唤醒 */}
                {pendingWakeups.length > 0 && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        fontSize: 11.5,
                        fontWeight: 600,
                        color: "#71717A",
                        padding: "0 2px",
                      }}
                    >
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                        <Bell size={12} />
                        <span>待触发唤醒</span>
                      </span>
                      <span className="tp-tabular" style={{ color: "#A1A1AA" }}>{pendingWakeups.length}</span>
                    </div>
                    {pendingWakeups.map((w) => {
                      const busy = wakeupBusyId === w.id;
                      return (
                        <div
                          key={w.id}
                          style={{
                            borderRadius: 12,
                            border: "0.5px solid #E4E4E7",
                            padding: "10px 12px",
                            background: "#FFFFFF",
                            display: "flex",
                            flexDirection: "column",
                            gap: 6,
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                            <span style={{ fontSize: 13, fontWeight: 600, color: "#18181B", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {w.subscriberBotName}
                            </span>
                            <div style={{ display: "inline-flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
                              <Badge tone="neutral">待唤醒</Badge>
                              {w.cardMessageId && onJumpToMessage && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onJumpToMessage(w.cardMessageId!);
                                  }}
                                  title="前往气泡"
                                  aria-label="前往气泡"
                                  className="tp-tap"
                                  style={{
                                    width: 26,
                                    height: 26,
                                    minWidth: 26,
                                    minHeight: 26,
                                    padding: 0,
                                    borderRadius: 7,
                                    border: "none",
                                    background: "transparent",
                                    color: "#71717A",
                                    display: "inline-flex",
                                    alignItems: "center",
                                    justifyContent: "center",
                                  }}
                                >
                                  <ArrowUpRight size={13.5} strokeWidth={1.9} />
                                </button>
                              )}
                            </div>
                          </div>
                          <div style={{ fontSize: 12, color: "#52525B", lineHeight: 1.4 }}>
                            {describeWakeupTrigger(w)}
                          </div>
                          {w.instruction && (
                            <div
                              style={{
                                fontSize: 12,
                                color: "#71717A",
                                lineHeight: 1.45,
                                background: "#FAFAFA",
                                borderRadius: 8,
                                padding: "6px 8px",
                              }}
                            >
                              {w.instruction}
                            </div>
                          )}
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 6, marginTop: 2, flexWrap: "wrap" }}>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleCancelWakeup(w.id)}
                              className="tp-tap"
                              style={{
                                height: 28,
                                minHeight: 28,
                                minWidth: 0,
                                padding: "0 10px",
                                borderRadius: 999,
                                border: "0.5px solid #E4E4E7",
                                background: "#FFFFFF",
                                color: "#52525B",
                                fontSize: 11.5,
                                fontWeight: 500,
                                opacity: busy ? 0.6 : 1,
                              }}
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleFireWakeup(w.id)}
                              className="tp-tap"
                              style={{
                                height: 28,
                                minHeight: 28,
                                minWidth: 0,
                                padding: "0 11px",
                                borderRadius: 999,
                                border: "none",
                                background: "#18181B",
                                color: "#FFFFFF",
                                fontSize: 11.5,
                                fontWeight: 550,
                                gap: 4,
                                opacity: busy ? 0.6 : 1,
                              }}
                            >
                              {busy ? <Loader2 size={11} className="animate-spin" /> : <Zap size={11.5} />}
                              <span>立即唤醒</span>
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Section 3: 产出与变更 */}
                {(threadArtifacts.length > 0 || threadDiffs.length > 0) && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        fontSize: 11.5,
                        fontWeight: 600,
                        color: "#71717A",
                        padding: "0 2px",
                      }}
                    >
                      <span>产出与变更</span>
                      <span className="tp-tabular" style={{ color: "#A1A1AA" }}>
                        {threadArtifacts.length + threadDiffs.length}
                      </span>
                    </div>
                    <InspectorTasksView
                      tasks={[]}
                      diffs={threadDiffs}
                      artifacts={threadArtifacts}
                      onRevertDiff={handleRevertDiff}
                      onPreviewArtifact={onPreviewArtifact}
                    />
                  </div>
                )}

                {/* Section 4: 已完成 */}
                {completedThreadTasks.length > 0 && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        fontSize: 11.5,
                        fontWeight: 600,
                        color: "#71717A",
                        padding: "0 2px",
                      }}
                    >
                      <span>已完成</span>
                      <span className="tp-tabular" style={{ color: "#A1A1AA" }}>{completedThreadTasks.length}</span>
                    </div>
                    {completedThreadTasks.map(renderTaskCard)}
                  </div>
                )}

                {pendingWakeups.length === 0 &&
                  threadTasks.length === 0 &&
                  threadDiffs.length === 0 &&
                  threadArtifacts.length === 0 && (
                    <div
                      style={{
                        padding: "28px 16px",
                        borderRadius: 12,
                        border: "0.5px dashed #E4E4E7",
                        background: "#FAFAFA",
                        textAlign: "center",
                        fontSize: 12.5,
                        color: "#71717A",
                        lineHeight: 1.55,
                      }}
                    >
                      暂无运行中任务、待触发唤醒、产出文件或待审变更。
                    </div>
                  )}
              </div>
            );
          })()}

          {/* TAB 4: SETTINGS */}
          {tab === "settings" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              {/* Group Name Editor Card */}
              {group && (
                <div
                  style={{
                    padding: "12px 14px",
                    borderRadius: 14,
                    border: "0.5px solid #E4E4E7",
                    background: "#FFFFFF",
                    display: "flex",
                    flexDirection: "column",
                    gap: 8,
                  }}
                >
                  <label style={{ fontSize: 11.5, fontWeight: 600, color: "#71717A" }}>群聊名称</label>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <input
                      value={groupNameDraft}
                      onChange={(e) => setGroupNameDraft(e.target.value)}
                      placeholder="输入群聊名称"
                      style={{
                        flex: 1,
                        minWidth: 0,
                        height: 36,
                        borderRadius: 10,
                        padding: "0 11px",
                        border: "0.5px solid #E4E4E7",
                        background: "#FAFAFA",
                        color: "#18181B",
                        fontSize: 13.5,
                        outline: "none",
                      }}
                    />
                    <button
                      type="button"
                      disabled={!groupNameDraft.trim() || nameSaving || groupNameDraft.trim() === group.name}
                      onClick={() => void handleSaveGroupName()}
                      className="tp-tap"
                      style={{
                        height: 36,
                        minHeight: 36,
                        padding: "0 13px",
                        borderRadius: 10,
                        border: "none",
                        background: "#18181B",
                        color: "#FFFFFF",
                        fontSize: 12.5,
                        fontWeight: 600,
                        gap: 4,
                        flexShrink: 0,
                        opacity:
                          !groupNameDraft.trim() || nameSaving || groupNameDraft.trim() === group.name
                            ? 0.4
                            : 1,
                      }}
                    >
                      {nameSaved && <Check size={12.5} />}
                      <span>{nameSaved ? "已保存" : nameSaving ? "保存中" : "保存"}</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Clean Grouped Collaboration Settings (mirrors Desktop; Routing Rules removed) */}
              {!isFriendDm && (onToggleDiscussion || group) && (
                <div
                  style={{
                    borderRadius: 16,
                    border: "1px solid var(--m-border)",
                    background: "var(--m-surface)",
                    overflow: "hidden",
                    display: "flex",
                    flexDirection: "column",
                  }}
                >
                  <div
                    style={{
                      padding: "10px 13px 6px",
                      fontSize: 11.5,
                      fontWeight: 650,
                      color: "var(--m-ink-3)",
                      letterSpacing: "0.02em",
                    }}
                  >
                    协作与工作流
                  </div>

                  {/* Discuss / Execute Mode */}
                  {onToggleDiscussion && (
                    <div
                      className="tp-hairline-t"
                      style={{
                        padding: "11px 13px",
                        display: "flex",
                        flexDirection: "column",
                        gap: 8,
                      }}
                    >
                      <div style={{ fontSize: 13, fontWeight: 550, color: "var(--m-ink)" }}>对话模式</div>
                      <div style={{ display: "flex", gap: 6 }}>
                        {(
                          [
                            { value: false, label: "直接执行" },
                            { value: true, label: "先讨论再动手" },
                          ] as const
                        ).map((opt) => {
                          const active = discussionEnabled === opt.value;
                          return (
                            <button
                              key={String(opt.value)}
                              type="button"
                              onClick={() => onToggleDiscussion(opt.value)}
                              style={{
                                flex: 1,
                                height: 32,
                                borderRadius: 10,
                                border: active ? "1px solid var(--m-ink)" : "1px solid var(--m-border)",
                                background: active ? "var(--m-capsule-bg)" : "var(--m-canvas)",
                                color: active ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                                fontSize: 12,
                                fontWeight: active ? 600 : 450,
                                cursor: "pointer",
                              }}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Ultra-simple 4-question workflow toggles */}
                  {group && (
                    <>
                      <div
                        className="tp-hairline-t"
                        style={{
                          padding: "11px 13px",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 10,
                        }}
                      >
                        <div>
                          <div style={{ fontSize: 13, fontWeight: 550, color: "var(--m-ink)" }}>几条线</div>
                          <div style={{ fontSize: 11, color: "var(--m-ink-3)" }}>
                            {wfParallel ? "多线并行推进" : "单线依次推进"}
                          </div>
                        </div>
                        <div style={{ display: "inline-flex", gap: 4 }}>
                          {(
                            [
                              { parallel: false, label: "单线" },
                              { parallel: true, label: "多线并行" },
                            ] as const
                          ).map((opt) => (
                            <button
                              key={opt.label}
                              type="button"
                              onClick={() => {
                                setWfParallel(opt.parallel);
                                void api.updateGroupMembers(group.id, {
                                  workflowMode: opt.parallel ? "parallel" : "chat",
                                });
                              }}
                              style={{
                                height: 28,
                                padding: "0 10px",
                                borderRadius: 999,
                                border:
                                  wfParallel === opt.parallel
                                    ? "1px solid var(--m-ink)"
                                    : "1px solid var(--m-border)",
                                background:
                                  wfParallel === opt.parallel ? "var(--m-capsule-bg)" : "var(--m-canvas)",
                                color:
                                  wfParallel === opt.parallel ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                                fontSize: 11.5,
                                fontWeight: 550,
                                cursor: "pointer",
                              }}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div
                        className="tp-hairline-t"
                        style={{
                          padding: "10px 13px",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 10,
                        }}
                      >
                        <div>
                          <div style={{ fontSize: 13, fontWeight: 550, color: "var(--m-ink)" }}>先设计吗</div>
                          <div style={{ fontSize: 11, color: "var(--m-ink-3)" }}>先出方案再动手</div>
                        </div>
                        <Switch
                          checked={wfDesignFirst}
                          onChange={(next) => {
                            setWfDesignFirst(next);
                            void api.updateGroupMembers(group.id, { specEnabled: next });
                          }}
                        />
                      </div>

                      <div
                        className="tp-hairline-t"
                        style={{
                          padding: "10px 13px",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 10,
                        }}
                      >
                        <div>
                          <div style={{ fontSize: 13, fontWeight: 550, color: "var(--m-ink)" }}>要确认吗</div>
                          <div style={{ fontSize: 11, color: "var(--m-ink-3)" }}>关键步骤前暂停等你点头</div>
                        </div>
                        <Switch
                          checked={wfRequireConfirm}
                          onChange={(next) => {
                            setWfRequireConfirm(next);
                            void api.updateGroupMembers(group.id, { requirePlanApproval: next });
                          }}
                        />
                      </div>

                      <div
                        className="tp-hairline-t"
                        style={{
                          padding: "10px 13px",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 10,
                        }}
                      >
                        <div>
                          <div style={{ fontSize: 13, fontWeight: 550, color: "var(--m-ink)" }}>要验收吗</div>
                          <div style={{ fontSize: 11, color: "var(--m-ink-3)" }}>完成后自动严格检查交付</div>
                        </div>
                        <Switch
                          checked={wfRequireVerify}
                          onChange={(next) => {
                            setWfRequireVerify(next);
                            void api.updateGroupMembers(group.id, {
                              approvalPolicy: next ? "strict" : "auto_internal",
                            });
                          }}
                        />
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* Normal Bot DM: Auto-Patrol & Thread Cap (hidden for Personal Assistant) */}
              {thread.kind === "bot_dm" && targetDmBot && !isPersonalAssistantDm && !targetDmBot.isRemoteFriendBot && (
                <div
                  style={{
                    borderRadius: 16,
                    border: "1px solid var(--m-border)",
                    background: "var(--m-surface)",
                    overflow: "hidden",
                    display: "flex",
                    flexDirection: "column",
                  }}
                >
                  <div
                    style={{
                      padding: "10px 13px 6px",
                      fontSize: 11.5,
                      fontWeight: 650,
                      color: "var(--m-ink-3)",
                      letterSpacing: "0.02em",
                    }}
                  >
                    运行与巡检
                  </div>

                  {/* Auto-Patrol Toggle */}
                  <div
                    className="tp-hairline-t"
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 12,
                      padding: "11px 13px",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                      <Activity size={15} strokeWidth={1.85} style={{ color: "var(--m-ink-2)", flexShrink: 0 }} />
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 13.5, fontWeight: 550, color: "var(--m-ink)" }}>
                          自动巡检
                        </div>
                        <div style={{ fontSize: 11, color: "var(--m-ink-3)", marginTop: 1 }}>
                          定时检查负责的任务与项目状态并主动汇报
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={autoPatrolLocal}
                      disabled={autoPatrolSaving}
                      onClick={() => void handleToggleAutoPatrol()}
                      style={{
                        width: 44,
                        height: 26,
                        borderRadius: 999,
                        border: "none",
                        padding: 3,
                        background: autoPatrolLocal ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: autoPatrolLocal ? "flex-end" : "flex-start",
                        cursor: autoPatrolSaving ? "wait" : "pointer",
                        transition: "background-color 140ms ease",
                        opacity: autoPatrolSaving ? 0.6 : 1,
                        flexShrink: 0,
                      }}
                    >
                      <span
                        style={{
                          width: 20,
                          height: 20,
                          borderRadius: 999,
                          background: autoPatrolLocal ? "var(--m-capsule-ink)" : "var(--m-surface)",
                          boxShadow: "0 1px 3px rgba(0, 0, 0, 0.2)",
                        }}
                      />
                    </button>
                  </div>

                  {/* Thread Concurrency Cap Stepper (default 1) */}
                  <div
                    className="tp-hairline-t"
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 12,
                      padding: "11px 13px",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                      <Layers size={15} strokeWidth={1.85} style={{ color: "var(--m-ink-2)", flexShrink: 0 }} />
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 13.5, fontWeight: 550, color: "var(--m-ink)" }}>
                          线程上限
                        </div>
                        <div style={{ fontSize: 11, color: "var(--m-ink-3)", marginTop: 1 }}>
                          同时处理的并发任务数（默认 1）
                        </div>
                      </div>
                    </div>
                    <div
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 6,
                        padding: 3,
                        borderRadius: 999,
                        border: "1px solid var(--m-border)",
                        background: "var(--m-canvas)",
                        flexShrink: 0,
                      }}
                    >
                      <button
                        type="button"
                        aria-label="减少线程上限"
                        disabled={maxConcurrencySaving || maxConcurrencyLocal <= 1}
                        onClick={() => void handleStepMaxConcurrency(-1)}
                        className="tp-tap"
                        style={{
                          width: 26,
                          minWidth: 26,
                          height: 26,
                          minHeight: 26,
                          borderRadius: 999,
                          border: "none",
                          background: "var(--m-subtle)",
                          color: "var(--m-ink)",
                          opacity: maxConcurrencySaving || maxConcurrencyLocal <= 1 ? 0.35 : 1,
                        }}
                      >
                        <Minus size={12.5} />
                      </button>
                      <span
                        className="tp-tabular"
                        style={{
                          minWidth: 22,
                          textAlign: "center",
                          fontSize: 13,
                          fontWeight: 650,
                          color: "var(--m-ink)",
                        }}
                      >
                        {maxConcurrencyLocal}
                      </span>
                      <button
                        type="button"
                        aria-label="增加线程上限"
                        disabled={maxConcurrencySaving || maxConcurrencyLocal >= 8}
                        onClick={() => void handleStepMaxConcurrency(1)}
                        className="tp-tap"
                        style={{
                          width: 26,
                          minWidth: 26,
                          height: 26,
                          minHeight: 26,
                          borderRadius: 999,
                          border: "none",
                          background: "var(--m-subtle)",
                          color: "var(--m-ink)",
                          opacity: maxConcurrencySaving || maxConcurrencyLocal >= 8 ? 0.35 : 1,
                        }}
                      >
                        <Plus size={12.5} />
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* Pin Conversation Toggle (hidden on Personal Assistant DM — built-in default) */}
              {!isPersonalAssistantDm && (
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                    padding: "11px 12px",
                    borderRadius: 13,
                    border: "1px solid var(--m-border)",
                    background: "var(--m-surface)",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <Pin size={15} style={{ color: "var(--m-ink-2)" }} />
                    <span style={{ fontSize: 13.5, fontWeight: 500, color: "var(--m-ink)" }}>
                      {t("settings.pin_chat", "置顶聊天")}
                    </span>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={pinnedLocal}
                    onClick={() => void handleTogglePin()}
                    style={{
                      width: 44,
                      height: 26,
                      borderRadius: 999,
                      border: "none",
                      padding: 3,
                      background: pinnedLocal ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: pinnedLocal ? "flex-end" : "flex-start",
                      cursor: "pointer",
                      transition: "background-color 140ms ease",
                    }}
                  >
                    <span
                      style={{
                        width: 20,
                        height: 20,
                        borderRadius: 999,
                        background: pinnedLocal ? "var(--m-capsule-ink)" : "var(--m-surface)",
                        boxShadow: "0 1px 3px rgba(0, 0, 0, 0.2)",
                      }}
                    />
                  </button>
                </div>
              )}

              {/* Hide Conversation (不显示该聊天 — hidden on Personal Assistant DM) */}
              {!isPersonalAssistantDm && (
                <button
                  type="button"
                  disabled={hidingThread}
                  onClick={() => void handleHideThread()}
                  style={{
                    width: "100%",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                    padding: "11px 12px",
                    borderRadius: 13,
                    border: "1px solid var(--m-border)",
                    background: "var(--m-surface)",
                    color: "var(--m-ink)",
                    cursor: hidingThread ? "wait" : "pointer",
                    opacity: hidingThread ? 0.55 : 1,
                    textAlign: "left",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                    <EyeOff size={15} style={{ color: "var(--m-ink-2)", flexShrink: 0 }} />
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 13.5, fontWeight: 500, color: "var(--m-ink)" }}>
                        不显示该聊天
                      </div>
                      <div style={{ fontSize: 11, color: "var(--m-ink-3)", marginTop: 1 }}>
                        从消息列表暂时隐藏，不删除历史记录
                      </div>
                    </div>
                  </div>
                  <span style={{ fontSize: 12, color: "var(--m-ink-3)", flexShrink: 0 }}>
                    {hidingThread ? "处理中…" : "隐藏"}
                  </span>
                </button>
              )}

              {/* Group Mute (群免打扰) Toggle */}
              {thread.kind === "group" && (
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                    padding: "11px 12px",
                    borderRadius: 13,
                    border: "1px solid var(--m-border)",
                    background: "var(--m-surface)",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                    <BellOff size={15} style={{ color: "var(--m-ink-2)", flexShrink: 0 }} />
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 13.5, fontWeight: 500, color: "var(--m-ink)" }}>
                        群免打扰
                      </div>
                      <div style={{ fontSize: 11, color: "var(--m-ink-3)", marginTop: 1 }}>
                        开启后新消息静默接收，不弹出提醒
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={mutedLocal}
                    onClick={() => void handleToggleMute()}
                    style={{
                      width: 44,
                      height: 26,
                      borderRadius: 999,
                      border: "none",
                      padding: 3,
                      background: mutedLocal ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: mutedLocal ? "flex-end" : "flex-start",
                      cursor: "pointer",
                      transition: "background-color 140ms ease",
                      flexShrink: 0,
                    }}
                  >
                    <span
                      style={{
                        width: 20,
                        height: 20,
                        borderRadius: 999,
                        background: mutedLocal ? "var(--m-capsule-ink)" : "var(--m-surface)",
                        boxShadow: "0 1px 3px rgba(0, 0, 0, 0.2)",
                      }}
                    />
                  </button>
                </div>
              )}

              {/* Friend 1v1 Remote Control Permission */}
              {isFriendDm && targetDmFriend && (
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                    padding: "11px 12px",
                    borderRadius: 13,
                    border: "1px solid var(--m-border)",
                    background: "var(--m-surface)",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                    <Shield size={15} style={{ color: "var(--m-ink-2)", flexShrink: 0 }} />
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 13.5, fontWeight: 500, color: "var(--m-ink)" }}>
                        允许远程协助
                      </div>
                      <div style={{ fontSize: 11.5, color: "var(--m-ink-3)", marginTop: 1 }}>
                        允许 {targetDmFriend.name} 请求控制我的电脑（每次需确认）
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={allowIncomingControl}
                    disabled={remoteControlSaving}
                    onClick={() => void handleToggleFriendRemoteControl()}
                    style={{
                      width: 44,
                      height: 26,
                      borderRadius: 999,
                      border: "none",
                      padding: 3,
                      background: allowIncomingControl ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: allowIncomingControl ? "flex-end" : "flex-start",
                      cursor: remoteControlSaving ? "default" : "pointer",
                      transition: "background-color 140ms ease",
                      opacity: remoteControlSaving ? 0.65 : 1,
                      flexShrink: 0,
                    }}
                  >
                    <span
                      style={{
                        width: 20,
                        height: 20,
                        borderRadius: 999,
                        background: allowIncomingControl ? "var(--m-capsule-ink)" : "var(--m-surface)",
                        boxShadow: "0 1px 3px rgba(0, 0, 0, 0.2)",
                      }}
                    />
                  </button>
                </div>
              )}

              {/* Compact Context (AI rooms only) */}
              {!isFriendDm && (
                <button
                  type="button"
                  disabled={compacting}
                  onClick={() => void handleCompactThread()}
                  style={{
                    width: "100%",
                    padding: "11px 12px",
                    borderRadius: 13,
                    border: "1px solid var(--m-border)",
                    background: "var(--m-surface)",
                    color: "var(--m-ink)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                    cursor: "pointer",
                    textAlign: "left",
                    opacity: compacting ? 0.6 : 1,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                    <Minimize2 size={15} style={{ color: "var(--m-ink-2)", flexShrink: 0 }} />
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 13.5, fontWeight: 550, color: "var(--m-ink)" }}>
                        压缩上下文
                      </div>
                      <div style={{ fontSize: 11, color: "var(--m-ink-3)", marginTop: 1, lineHeight: 1.35 }}>
                        对话达到上下文窗口 75% 时自动压缩摘要，不会删除聊天记录
                      </div>
                    </div>
                  </div>
                  <span style={{ fontSize: 12, fontWeight: 500, color: compactedHint ? "#16A34A" : "var(--m-ink-3)", flexShrink: 0 }}>
                    {compacting ? "压缩中…" : compactedHint ? "已压缩" : "立即压缩"}
                  </span>
                </button>
              )}

              {/* Clear Chat History (Inline 2-step confirmation) */}
              <div
                style={{
                  borderRadius: 13,
                  border: "1px solid var(--m-border)",
                  background: "var(--m-surface)",
                  overflow: "hidden",
                }}
              >
                {!confirmClear ? (
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmDelete(false);
                      setConfirmClear(true);
                    }}
                    style={{
                      width: "100%",
                      padding: "11px 12px",
                      border: "none",
                      background: "transparent",
                      color: "var(--m-ink)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      fontSize: 13.5,
                      fontWeight: 550,
                      cursor: "pointer",
                    }}
                  >
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                      <Trash2 size={15} style={{ color: "var(--m-ink-2)" }} />
                      <span>清空聊天记录</span>
                    </span>
                    {clearedHint && <span style={{ fontSize: 12, color: "#16A34A" }}>已清空</span>}
                  </button>
                ) : (
                  <div style={{ padding: "11px 12px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <span style={{ fontSize: 12.5, fontWeight: 550, color: "var(--m-ink)" }}>确认清空本会话全部消息？</span>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                      <button
                        type="button"
                        onClick={() => setConfirmClear(false)}
                        className="tp-tap"
                        style={{
                          height: 28,
                          minHeight: 28,
                          padding: "0 10px",
                          borderRadius: 999,
                          border: "1px solid var(--m-border)",
                          background: "var(--m-surface)",
                          color: "var(--m-ink-2)",
                          fontSize: 12,
                          fontWeight: 550,
                        }}
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        disabled={clearing}
                        onClick={() => void handleClearThread()}
                        className="tp-tap"
                        style={{
                          height: 28,
                          minHeight: 28,
                          padding: "0 11px",
                          borderRadius: 999,
                          border: "1px solid #FECACA",
                          background: "#FEF2F2",
                          color: "#DC2626",
                          fontSize: 12,
                          fontWeight: 650,
                          opacity: clearing ? 0.6 : 1,
                        }}
                      >
                        {clearing ? "清空中…" : "确认清空"}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Delete Bot (Bot DM only, protects Personal Assistant & remote friend bots, 2-step inline confirmation) */}
              {canDeleteDmBot && targetDmBot && (
                <div
                  style={{
                    borderRadius: 13,
                    border: "1px solid #FECACA",
                    background: "#FEF2F2",
                    overflow: "hidden",
                  }}
                >
                  {!confirmDeleteBot ? (
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmClear(false);
                        setConfirmDelete(false);
                        setConfirmDeleteBot(true);
                      }}
                      style={{
                        width: "100%",
                        padding: "11px 12px",
                        border: "none",
                        background: "transparent",
                        color: "#DC2626",
                        fontSize: 13.5,
                        fontWeight: 550,
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        gap: 6,
                        cursor: "pointer",
                      }}
                    >
                      <Trash2 size={14.5} />
                      <span>删除机器人</span>
                    </button>
                  ) : (
                    <div style={{ padding: "11px 12px", display: "flex", flexDirection: "column", gap: 9 }}>
                      <div style={{ fontSize: 12.5, fontWeight: 500, color: "#DC2626", lineHeight: 1.45 }}>
                        确认删除机器人「{targetDmBot.name}」？此操作不可撤销。
                      </div>
                      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteBot(false)}
                          className="tp-tap"
                          style={{
                            height: 30,
                            minHeight: 30,
                            padding: "0 12px",
                            borderRadius: 999,
                            border: "1px solid #FECACA",
                            background: "#FFFFFF",
                            color: "#4A4F57",
                            fontSize: 12,
                            fontWeight: 500,
                          }}
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          disabled={deletingBot}
                          onClick={() => void handleDeleteDmBot()}
                          className="tp-tap"
                          style={{
                            height: 30,
                            minHeight: 30,
                            padding: "0 12px",
                            borderRadius: 999,
                            border: "none",
                            background: "#DC2626",
                            color: "#FFFFFF",
                            fontSize: 12,
                            fontWeight: 550,
                            opacity: deletingBot ? 0.6 : 1,
                          }}
                        >
                          {deletingBot ? "删除中…" : "确认删除"}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Dissolve Group (Owner only, Inline 2-step confirmation) */}
              {group && isGroupOwner && (
                <div
                  style={{
                    borderRadius: 13,
                    border: "1px solid #FECACA",
                    background: "#FEF2F2",
                    overflow: "hidden",
                  }}
                >
                  {!confirmDelete ? (
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmClear(false);
                        setConfirmDelete(true);
                      }}
                      style={{
                        width: "100%",
                        padding: "11px 12px",
                        border: "none",
                        background: "transparent",
                        color: "#DC2626",
                        fontSize: 13.5,
                        fontWeight: 500,
                        textAlign: "center",
                        cursor: "pointer",
                      }}
                    >
                      解散群聊
                    </button>
                  ) : (
                    <div style={{ padding: "11px 12px", display: "flex", flexDirection: "column", gap: 9 }}>
                      <div style={{ fontSize: 12.5, fontWeight: 500, color: "#DC2626" }}>
                        确认解散并删除「{group.name}」？此操作不可撤销。
                      </div>
                      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                        <button
                          type="button"
                          onClick={() => setConfirmDelete(false)}
                          className="tp-tap"
                          style={{
                            height: 30,
                            minHeight: 30,
                            padding: "0 12px",
                            borderRadius: 999,
                            border: "1px solid #FECACA",
                            background: "#FFFFFF",
                            color: "#4A4F57",
                            fontSize: 12,
                            fontWeight: 500,
                          }}
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          disabled={deleting}
                          onClick={() => void handleDeleteGroup()}
                          className="tp-tap"
                          style={{
                            height: 30,
                            minHeight: 30,
                            padding: "0 12px",
                            borderRadius: 999,
                            border: "none",
                            background: "#DC2626",
                            color: "#FFFFFF",
                            fontSize: 12,
                            fontWeight: 500,
                            opacity: deleting ? 0.6 : 1,
                          }}
                        >
                          {deleting ? "处理中…" : "确认解散"}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </SwipeBackScreen>
  );
}
