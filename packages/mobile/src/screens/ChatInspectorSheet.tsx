import React, { useEffect, useState } from "react";
import type {
  AgentWakeup,
  AppBootstrapSnapshot,
  ArtifactItem,
  AssistantHeartbeatConfig,
  DefaultResponderMode,
  Group,
  GroupRecipientRouting,
  Project,
  ReviewDiffItem,
  TaskLineItem,
  TeamCustomPermission,
  ThreadSummary,
} from "@3pace/shared";
import { Badge, BotAvatar, PersonAvatar, SelectMenu, Switch } from "@3pace/ui";
import {
  Activity,
  ArrowUpRight,
  Bell,
  BellOff,
  Check,
  Loader2,
  Minimize2,
  Pin,
  Plus,
  RefreshCw,
  Repeat,
  Shield,
  Square,
  Trash2,
  UserMinus,
  UserPlus,
  Users,
  X,
  Zap,
} from "lucide-react";
import type { MobileApiClient } from "../api.ts";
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
  onGroupDeleted?: () => void;
  onClose: () => void;
}

const DEFAULT_HEARTBEAT_FALLBACK: AssistantHeartbeatConfig = {
  enabled: false,
  intervalMinutes: 30,
  quietHoursStart: "23:00",
  quietHoursEnd: "08:00",
  includeRules: [],
  excludeRules: [],
  lastRunAt: null,
  lastSummary: null,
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
  if (status === "running") return { label: "运行中", tone: "online" };
  if (status === "waiting_user") return { label: "等待确认", tone: "warning" };
  if (status === "done") return { label: "已完成", tone: "neutral" };
  if (status === "failed") return { label: "已失败", tone: "warning" };
  return { label: status, tone: "neutral" };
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
  groupRouting,
  onChangeGroupRouting,
  discussionEnabled = false,
  onToggleDiscussion,
  onThreadCleared,
  onGroupDeleted,
  onClose,
}: ChatInspectorSheetProps) {
  const { locale, t } = useMobileI18n();
  const isZhCn = locale.toLowerCase() === "zh-cn";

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
  const assistantBotId = snapshot.me.assistantBotId ?? snapshot.bots[0]?.id;
  const isPersonalAssistantDm =
    thread.kind === "bot_dm" &&
    Boolean(assistantBotId) &&
    (thread.targetId === assistantBotId || targetDmBot?.id === assistantBotId);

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

  // Personal Assistant Heartbeat state
  const [heartbeat, setHeartbeat] = useState<AssistantHeartbeatConfig>(
    () => snapshot.assistantHeartbeat ?? DEFAULT_HEARTBEAT_FALLBACK,
  );
  const [heartbeatSaving, setHeartbeatSaving] = useState(false);
  const [heartbeatRunning, setHeartbeatRunning] = useState(false);
  const [heartbeatRunNotice, setHeartbeatRunNotice] = useState<string | null>(null);

  useEffect(() => {
    if (snapshot.assistantHeartbeat) {
      setHeartbeat(snapshot.assistantHeartbeat);
    }
  }, [snapshot.assistantHeartbeat]);

  useEffect(() => {
    if (!isPersonalAssistantDm || tab !== "settings") return;
    let active = true;
    void api.fetchAssistantHeartbeat().then((cfg) => {
      if (active && cfg) setHeartbeat(cfg);
    });
    return () => {
      active = false;
    };
  }, [isPersonalAssistantDm, tab, api]);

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

  const handleResponderChange = async (val: string) => {
    if (!group) return;
    const mode: DefaultResponderMode =
      val === "auto"
        ? { kind: "auto" }
        : val === "mention_only"
          ? { kind: "mention_only" }
          : { kind: "bot", botId: val };
    await api.updateGroupMembers(group.id, { defaultResponder: mode });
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

  const handleToggleHeartbeat = async () => {
    if (heartbeatSaving) return;
    const nextEnabled = !heartbeat.enabled;
    setHeartbeat((prev) => ({ ...prev, enabled: nextEnabled }));
    setHeartbeatSaving(true);
    try {
      const updated = await api.updateAssistantHeartbeat({ enabled: nextEnabled });
      if (updated) setHeartbeat(updated);
    } finally {
      setHeartbeatSaving(false);
    }
  };

  const handleHeartbeatInterval = async (intervalMinutes: number) => {
    if (heartbeatSaving || heartbeat.intervalMinutes === intervalMinutes) return;
    setHeartbeat((prev) => ({ ...prev, intervalMinutes }));
    setHeartbeatSaving(true);
    try {
      const updated = await api.updateAssistantHeartbeat({ intervalMinutes });
      if (updated) setHeartbeat(updated);
    } finally {
      setHeartbeatSaving(false);
    }
  };

  const handleHeartbeatQuietHours = async (patch: { quietHoursStart?: string; quietHoursEnd?: string }) => {
    if (heartbeatSaving) return;
    const nextStart = patch.quietHoursStart ?? heartbeat.quietHoursStart ?? "23:00";
    const nextEnd = patch.quietHoursEnd ?? heartbeat.quietHoursEnd ?? "08:00";
    setHeartbeat((prev) => ({ ...prev, quietHoursStart: nextStart, quietHoursEnd: nextEnd }));
    setHeartbeatSaving(true);
    try {
      const updated = await api.updateAssistantHeartbeat({
        quietHoursStart: nextStart,
        quietHoursEnd: nextEnd,
      });
      if (updated) setHeartbeat(updated);
    } finally {
      setHeartbeatSaving(false);
    }
  };

  const handleRunHeartbeatNow = async () => {
    if (heartbeatRunning) return;
    setHeartbeatRunning(true);
    setHeartbeatRunNotice(null);
    try {
      const res = await api.runAssistantHeartbeat();
      if (res.config) setHeartbeat(res.config);
      if (res.summary) {
        setHeartbeatRunNotice(res.summary);
      } else if (res.ok) {
        setHeartbeatRunNotice("巡检已完成");
      }
    } finally {
      setHeartbeatRunning(false);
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

  const responderValue =
    group?.defaultResponder.kind === "bot"
      ? group.defaultResponder.botId
      : (group?.defaultResponder.kind ?? "auto");

  const isGroupOwner = Boolean(
    group && (!group.ownerNodeId || !snapshot.me.irohNodeId || group.ownerNodeId === snapshot.me.irohNodeId),
  );

  const activeFriends = snapshot.friends.filter((f) => !f.removedByPeer);
  const dmCandidateFriends = activeFriends.filter((f) => f.id !== targetDmFriend?.id);
  const dmCandidateBots = snapshot.bots.filter((b) => b.id !== targetDmBot?.id);
  const totalDmPicked = dmPickedFriendIds.length + dmPickedBotIds.length;

  return (
    <div className="tp-sheet-backdrop" onClick={onClose}>
      <div className="tp-sheet-panel tp-safe-bottom" onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <div
          className="tp-hairline-b"
          style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 14px 12px 16px" }}
        >
          <span
            style={{
              fontSize: 16,
              fontWeight: 700,
              letterSpacing: "-0.015em",
              color: "var(--m-ink)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {group?.name ?? thread.title} · 会话详情
          </span>
          <div style={{ display: "inline-flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
            <button
              type="button"
              aria-label="关闭会话详情"
              className="tp-tap"
              onClick={onClose}
              style={{ border: "none", background: "transparent", color: "var(--m-ink-3)", minWidth: 32, minHeight: 32 }}
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* 4 Clean Tabs: 成员 · 规范 · 任务 · 设置 */}
        <div style={{ padding: "9px 16px" }} className="tp-hairline-b">
          <div className="tp-no-scrollbar" style={{ overflowX: "auto" }}>
            <div className="tp-capsule-strip">
              <button
                type="button"
                onClick={() => setTab("members")}
                className={`tp-capsule-pill ${tab === "members" ? "is-active" : ""}`}
              >
                {t("dock.members", "成员")}
              </button>
              {!isFriendDm && (
                <button
                  type="button"
                  onClick={() => setTab("project")}
                  className={`tp-capsule-pill ${tab === "project" ? "is-active" : ""}`}
                >
                  规范
                </button>
              )}
              {!isFriendDm && (
                <button
                  type="button"
                  onClick={() => setTab("tasks")}
                  className={`tp-capsule-pill ${tab === "tasks" ? "is-active" : ""}`}
                >
                  {t("dock.tasks", "任务")} {threadTasks.length + pendingWakeups.length + threadDiffs.length > 0 ? `· ${threadTasks.length + pendingWakeups.length + threadDiffs.length}` : ""}
                </button>
              )}
              <button
                type="button"
                onClick={() => setTab("settings")}
                className={`tp-capsule-pill ${tab === "settings" ? "is-active" : ""}`}
              >
                {t("dock.settings", "设置")}
              </button>
            </div>
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="tp-scroll-y" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 16 }}>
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
                            <div style={{ display: "flex", alignItems: "center", gap: 9, minWidth: 0 }}>
                              <PersonAvatar
                                name={f.name}
                                avatarUrl={f.avatarUrl}
                                size={26}
                                online={f.status === "online"}
                              />
                              <div style={{ minWidth: 0 }}>
                                <div style={{ fontSize: 13.5, fontWeight: 500, color: "var(--m-ink)" }}>{f.name}</div>
                                <div style={{ fontSize: 11, fontWeight: 400, color: "var(--m-ink-3)" }}>
                                  {f.status === "online"
                                    ? "P2P 在线"
                                    : f.lastSeenAt
                                      ? `离线 · 最后在线 ${formatShortTime(f.lastSeenAt)}`
                                      : "离线"}
                                </div>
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
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 13.5, fontWeight: 500, color: "var(--m-ink)" }}>
                            {targetDmFriend.name}
                          </div>
                          <div style={{ fontSize: 11, fontWeight: 400, color: "var(--m-ink-3)" }}>
                            {targetDmFriend.status === "online" ? "P2P 在线" : "离线"}
                          </div>
                        </div>
                      </div>
                    )}

                    {targetDmBot && (
                      <div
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
                        <BotAvatar bot={targetDmBot} size={28} showBusyDot />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                            <span style={{ fontSize: 13.5, fontWeight: 500, color: "var(--m-ink)" }}>
                              {targetDmBot.name}
                            </span>
                            {targetDmBot.isRemoteFriendBot === true && (
                              <span
                                style={{
                                  fontSize: 10,
                                  fontWeight: 400,
                                  padding: "1px 6px",
                                  borderRadius: 999,
                                  border: "0.5px solid var(--m-border)",
                                  background: "var(--m-subtle)",
                                  color: "var(--m-ink-2)",
                                }}
                              >
                                来自 {targetDmBot.ownerName || "好友"}
                              </span>
                            )}
                          </div>
                          <div style={{ fontSize: 11.5, fontWeight: 400, color: "var(--m-ink-3)", marginTop: 1 }}>
                            {targetDmBot.model || targetDmBot.engine} · {targetDmBot.ownerDeviceName}
                          </div>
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

          {/* TAB 3: TASKS (Pending Wakeups + Tasks with 前往气泡 + Artifacts + Diffs) */}
          {tab === "tasks" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              {/* Pending Agent Wakeups */}
              {pendingWakeups.length > 0 && (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, fontWeight: 600, color: "var(--m-ink-3)" }}>
                    <Bell size={12.5} />
                    <span>待触发唤醒 ({pendingWakeups.length})</span>
                  </div>
                  {pendingWakeups.map((w) => {
                    const busy = wakeupBusyId === w.id;
                    return (
                      <div
                        key={w.id}
                        className="tp-hairline-box"
                        style={{
                          borderRadius: 13,
                          padding: "10px 12px",
                          background: "var(--m-surface)",
                          display: "flex",
                          flexDirection: "column",
                          gap: 6,
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                          <span style={{ fontSize: 13, fontWeight: 600, color: "var(--m-ink)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {w.subscriberBotName}
                          </span>
                          <div style={{ display: "inline-flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
                            <Badge tone="warning">待唤醒</Badge>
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
                                  width: 28,
                                  height: 28,
                                  minWidth: 28,
                                  minHeight: 28,
                                  padding: 0,
                                  borderRadius: 7,
                                  border: "none",
                                  background: "transparent",
                                  color: "var(--m-ink-2)",
                                  display: "inline-flex",
                                  alignItems: "center",
                                  justifyContent: "center",
                                }}
                              >
                                <ArrowUpRight size={14} strokeWidth={1.9} />
                              </button>
                            )}
                          </div>
                        </div>
                        <div style={{ fontSize: 12, color: "var(--m-ink-2)", lineHeight: 1.4 }}>
                          {describeWakeupTrigger(w)}
                        </div>
                        {w.instruction && (
                          <div
                            style={{
                              fontSize: 12,
                              color: "var(--m-ink-3)",
                              lineHeight: 1.45,
                              background: "var(--m-card-soft)",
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
                              border: "1px solid var(--m-border)",
                              background: "var(--m-surface)",
                              color: "var(--m-ink-2)",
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
                              background: "var(--m-capsule-bg)",
                              color: "var(--m-capsule-ink)",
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

              {/* Active & Historical Tasks (Local & P2P) with One-Click 前往气泡 */}
              {threadTasks.length > 0 && (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <div style={{ fontSize: 12, fontWeight: 600, color: "var(--m-ink-3)" }}>
                    协作任务 ({threadTasks.length})
                  </div>
                  {threadTasks.map((tl) => {
                    const targetMessageId =
                      tl.cardMessageId ||
                      tl.liveTaskCard?.loopState?.cardMessageId ||
                      msgIdByTaskLineId.get(tl.id) ||
                      null;
                    const statusInfo = taskStatusLabel(tl.status, tl.liveTaskCard?.phase);
                    const loopState = tl.liveTaskCard?.loopState;
                    const isActiveTask = tl.status === "running" || tl.status === "waiting_user";
                    const isStopping = Boolean(stoppingTaskIds[tl.id]);
                    return (
                      <div
                        key={tl.id}
                        className="tp-hairline-box"
                        style={{
                          borderRadius: 13,
                          padding: "11px 12px",
                          background: "var(--m-surface)",
                          display: "flex",
                          flexDirection: "column",
                          gap: 8,
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                          <span
                            style={{
                              fontSize: 13.5,
                              fontWeight: 600,
                              color: "var(--m-ink)",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                              minWidth: 0,
                              flex: 1,
                            }}
                          >
                            {tl.title}
                          </span>
                          <div style={{ display: "inline-flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
                            <Badge tone={statusInfo.tone}>{statusInfo.label}</Badge>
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
                                  width: 28,
                                  height: 28,
                                  minWidth: 28,
                                  minHeight: 28,
                                  padding: 0,
                                  borderRadius: 7,
                                  border: "none",
                                  background: "transparent",
                                  color: "var(--m-ink-2)",
                                  display: "inline-flex",
                                  alignItems: "center",
                                  justifyContent: "center",
                                }}
                              >
                                <ArrowUpRight size={14} strokeWidth={1.9} />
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
                                  width: 28,
                                  height: 28,
                                  minWidth: 28,
                                  minHeight: 28,
                                  padding: 0,
                                  borderRadius: 7,
                                  border: "none",
                                  background: "transparent",
                                  color: "#DC2626",
                                  display: "inline-flex",
                                  alignItems: "center",
                                  justifyContent: "center",
                                  opacity: isStopping ? 0.45 : 1,
                                }}
                              >
                                {isStopping ? (
                                  <Loader2 size={12} className="animate-spin" />
                                ) : (
                                  <Square size={10} fill="currentColor" strokeWidth={1.6} />
                                )}
                              </button>
                            )}
                          </div>
                        </div>

                        {loopState && (
                          <div
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 5,
                              fontSize: 11.5,
                              color: "var(--m-ink-2)",
                            }}
                          >
                            <Repeat size={11.5} />
                            <span className="tp-tabular">
                              持续循环 · 第 {loopState.currentRound}
                              {loopState.maxRounds ? `/${loopState.maxRounds}` : ""} 轮
                            </span>
                          </div>
                        )}

                        {tl.steps.length > 0 && (
                          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                            {tl.steps.map((s) => (
                              <div
                                key={s.id}
                                style={{
                                  fontSize: 12.5,
                                  color: "var(--m-ink-2)",
                                  display: "flex",
                                  justifyContent: "space-between",
                                  gap: 8,
                                }}
                              >
                                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                  {s.status === "done" ? "✓" : s.status === "running" ? "●" : "○"} {s.title}
                                </span>
                                {s.assigneeName && (
                                  <span style={{ color: "var(--m-ink-3)", flexShrink: 0 }}>{s.assigneeName}</span>
                                )}
                              </div>
                            ))}
                          </div>
                        )}

                        {tl.subagents.length > 0 && (
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                            {tl.subagents.map((sub) => (
                              <Badge key={sub.id} tone={sub.status === "running" ? "online" : "neutral"}>
                                子代理 · {sub.role}
                              </Badge>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Artifacts & Review Diffs */}
              {(threadArtifacts.length > 0 || threadDiffs.length > 0) && (
                <InspectorTasksView
                  tasks={[]}
                  diffs={threadDiffs}
                  artifacts={threadArtifacts}
                  onRevertDiff={handleRevertDiff}
                  onPreviewArtifact={onPreviewArtifact}
                />
              )}

              {pendingWakeups.length === 0 &&
                threadTasks.length === 0 &&
                threadDiffs.length === 0 &&
                threadArtifacts.length === 0 && (
                  <div style={{ fontSize: 13, color: "var(--m-ink-3)" }}>
                    暂无运行中任务、待触发唤醒、产出文件或待审变更。
                  </div>
                )}
            </div>
          )}

          {/* TAB 4: SETTINGS (NEW) */}
          {tab === "settings" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              {/* Group Name Rename */}
              {group && (
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <label style={{ fontSize: 12, fontWeight: 650, color: "var(--m-ink-3)" }}>群聊名称</label>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <input
                      value={groupNameDraft}
                      onChange={(e) => setGroupNameDraft(e.target.value)}
                      placeholder="输入群聊名称"
                      style={{
                        flex: 1,
                        height: 38,
                        borderRadius: 11,
                        padding: "0 12px",
                        border: "1px solid var(--m-border)",
                        background: "var(--m-surface)",
                        color: "var(--m-ink)",
                        fontSize: 14,
                        outline: "none",
                      }}
                    />
                    <button
                      type="button"
                      disabled={!groupNameDraft.trim() || nameSaving}
                      onClick={() => void handleSaveGroupName()}
                      className="tp-tap"
                      style={{
                        height: 38,
                        minHeight: 38,
                        padding: "0 14px",
                        borderRadius: 11,
                        border: "none",
                        background: "var(--m-capsule-bg)",
                        color: "var(--m-capsule-ink)",
                        fontSize: 13,
                        fontWeight: 600,
                        gap: 4,
                        opacity: !groupNameDraft.trim() || nameSaving ? 0.45 : 1,
                      }}
                    >
                      {nameSaved && <Check size={13} />}
                      <span>{nameSaved ? "已保存" : nameSaving ? "保存中" : "保存"}</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Default Responder Selector */}
              {group && (
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                    padding: "10px 12px",
                    borderRadius: 13,
                    border: "1px solid var(--m-border)",
                    background: "var(--m-surface)",
                  }}
                >
                  <span style={{ fontSize: 13.5, fontWeight: 550, color: "var(--m-ink)" }}>默认主响应方</span>
                  <SelectMenu
                    value={responderValue}
                    onChange={handleResponderChange}
                    options={[
                      { value: "auto", label: "自动路由" },
                      { value: "mention_only", label: "仅 @提及" },
                      ...snapshot.bots
                        .filter((b) => botIds.includes(b.id))
                        .map((b) => ({ value: b.id, label: b.name })),
                    ]}
                  />
                </div>
              )}

              {/* Clean Grouped Collaboration Settings (mirrors Desktop) */}
              {!isFriendDm && (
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

                  {/* Routing Mode (Groups) */}
                  {group && onChangeGroupRouting && (
                    <div
                      className="tp-hairline-t"
                      style={{
                        padding: "11px 13px",
                        display: "flex",
                        flexDirection: "column",
                        gap: 8,
                      }}
                    >
                      <div style={{ fontSize: 13, fontWeight: 550, color: "var(--m-ink)" }}>响应路由</div>
                      <div style={{ display: "flex", gap: 6 }}>
                        {(
                          [
                            { value: "by_member", label: "按成员匹配" },
                            { value: "auto", label: "自动匹配" },
                            { value: "mention_only", label: "仅 @ 触发" },
                          ] as const
                        ).map((opt) => {
                          const active = (groupRouting ?? group.recipientRouting ?? "by_member") === opt.value;
                          return (
                            <button
                              key={opt.value}
                              type="button"
                              onClick={() => onChangeGroupRouting(opt.value)}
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

              {/* Pin Conversation Toggle */}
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

              {/* Personal Assistant Proactive Heartbeat (ONLY on Personal Assistant DM) */}
              {isPersonalAssistantDm && (
                <div
                  style={{
                    borderRadius: 13,
                    border: "1px solid var(--m-border)",
                    background: "var(--m-surface)",
                    padding: "12px",
                    display: "flex",
                    flexDirection: "column",
                    gap: 10,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                      <Activity size={15} strokeWidth={1.85} style={{ color: "var(--m-ink-2)", flexShrink: 0 }} />
                      <span style={{ fontSize: 13.5, fontWeight: 500, color: "var(--m-ink)" }}>
                        {isZhCn ? "主动心跳" : t("settings.heartbeat", "Assistant Heartbeat")}
                      </span>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={heartbeat.enabled}
                      disabled={heartbeatSaving}
                      onClick={() => void handleToggleHeartbeat()}
                      style={{
                        width: 44,
                        height: 26,
                        borderRadius: 999,
                        border: "none",
                        padding: 3,
                        background: heartbeat.enabled ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: heartbeat.enabled ? "flex-end" : "flex-start",
                        cursor: "pointer",
                        transition: "background-color 140ms ease",
                        opacity: heartbeatSaving ? 0.65 : 1,
                        flexShrink: 0,
                      }}
                    >
                      <span
                        style={{
                          width: 20,
                          height: 20,
                          borderRadius: 999,
                          background: heartbeat.enabled ? "var(--m-capsule-ink)" : "var(--m-surface)",
                          boxShadow: "0 1px 3px rgba(0, 0, 0, 0.2)",
                        }}
                      />
                    </button>
                  </div>

                  <div style={{ fontSize: 12, fontWeight: 400, color: "var(--m-ink-3)", lineHeight: 1.45 }}>
                    {t(
                      "settings.heartbeat_desc",
                      "按固定频率巡检收件箱与已连接渠道，仅汇总真正需要你处理的事项",
                    )}
                  </div>

                  {/* Interval selector */}
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                    <span style={{ fontSize: 12, fontWeight: 400, color: "var(--m-ink-2)" }}>
                      {t("settings.interval_minutes", "巡检间隔（分钟）")}
                    </span>
                    <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
                      {[15, 30, 60, 120].map((min) => {
                        const active = heartbeat.intervalMinutes === min;
                        return (
                          <button
                            key={min}
                            type="button"
                            disabled={heartbeatSaving}
                            onClick={() => void handleHeartbeatInterval(min)}
                            className="tp-tap tp-tabular"
                            style={{
                              height: 26,
                              minHeight: 26,
                              padding: "0 9px",
                              borderRadius: 999,
                              border: active ? "1px solid var(--m-ink)" : "1px solid var(--m-border)",
                              background: active ? "var(--m-capsule-bg)" : "var(--m-card-soft)",
                              color: active ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                              fontSize: 11.5,
                              fontWeight: active ? 500 : 400,
                            }}
                          >
                            {min}m
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, fontSize: 12, color: "var(--m-ink-2)" }}>
                    <span>{t("settings.quiet_hours", "免打扰时段")}</span>
                    <div style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                      <input
                        type="time"
                        aria-label="免打扰开始时间"
                        disabled={heartbeatSaving}
                        value={heartbeat.quietHoursStart || "23:00"}
                        onChange={(e) => void handleHeartbeatQuietHours({ quietHoursStart: e.target.value })}
                        className="tp-tabular"
                        style={{
                          height: 26,
                          padding: "0 7px",
                          borderRadius: 8,
                          border: "1px solid var(--m-border)",
                          background: "var(--m-card-soft)",
                          color: "var(--m-ink)",
                          fontSize: 11.5,
                          fontWeight: 400,
                          outline: "none",
                        }}
                      />
                      <span style={{ color: "var(--m-ink-3)" }}>–</span>
                      <input
                        type="time"
                        aria-label="免打扰结束时间"
                        disabled={heartbeatSaving}
                        value={heartbeat.quietHoursEnd || "08:00"}
                        onChange={(e) => void handleHeartbeatQuietHours({ quietHoursEnd: e.target.value })}
                        className="tp-tabular"
                        style={{
                          height: 26,
                          padding: "0 7px",
                          borderRadius: 8,
                          border: "1px solid var(--m-border)",
                          background: "var(--m-card-soft)",
                          color: "var(--m-ink)",
                          fontSize: 11.5,
                          fontWeight: 400,
                          outline: "none",
                        }}
                      />
                    </div>
                  </div>

                  {/* Run Heartbeat Now trigger */}
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, paddingTop: 2 }}>
                    <span className="tp-tabular" style={{ fontSize: 11.5, fontWeight: 400, color: "var(--m-ink-3)" }}>
                      {heartbeat.lastRunAt ? `上次巡检 ${formatShortTime(heartbeat.lastRunAt)}` : "尚未运行巡检"}
                    </span>
                    <button
                      type="button"
                      disabled={heartbeatRunning}
                      onClick={() => void handleRunHeartbeatNow()}
                      className="tp-tap"
                      style={{
                        height: 30,
                        minHeight: 30,
                        padding: "0 12px",
                        borderRadius: 999,
                        border: "none",
                        background: "var(--m-capsule-bg)",
                        color: "var(--m-capsule-ink)",
                        fontSize: 12,
                        fontWeight: 500,
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 5,
                        opacity: heartbeatRunning ? 0.6 : 1,
                      }}
                    >
                      {heartbeatRunning ? (
                        <Loader2 size={12} className="animate-spin" />
                      ) : (
                        <RefreshCw size={12} strokeWidth={1.8} />
                      )}
                      <span>{isZhCn ? "立即巡检" : t("inbox.run_scan", "Scan Now")}</span>
                    </button>
                  </div>

                  {(heartbeatRunNotice || heartbeat.lastSummary) && (
                    <div
                      style={{
                        padding: "8px 10px",
                        borderRadius: 10,
                        background: "var(--m-card-soft)",
                        border: "0.5px solid var(--m-hairline)",
                        fontSize: 12,
                        fontWeight: 400,
                        color: "var(--m-ink-2)",
                        lineHeight: 1.45,
                      }}
                    >
                      {heartbeatRunNotice || heartbeat.lastSummary}
                    </div>
                  )}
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
                    fontSize: 13.5,
                    fontWeight: 550,
                    cursor: "pointer",
                    opacity: compacting ? 0.6 : 1,
                  }}
                >
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                    <Minimize2 size={15} style={{ color: "var(--m-ink-2)" }} />
                    <span>压缩上下文</span>
                  </span>
                  <span style={{ fontSize: 12, color: compactedHint ? "#16A34A" : "var(--m-ink-3)" }}>
                    {compacting ? "压缩中…" : compactedHint ? "已压缩" : "整理长对话摘要"}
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
      </div>
    </div>
  );
}
