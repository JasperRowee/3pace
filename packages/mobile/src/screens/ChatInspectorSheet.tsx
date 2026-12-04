import React, { useEffect, useState } from "react";
import type {
  AppBootstrapSnapshot,
  ArtifactItem,
  DefaultResponderMode,
  Group,
  Project,
  ReviewDiffItem,
  ThreadSummary,
} from "@3pace/shared";
import { BotAvatar, PersonAvatar, SelectMenu } from "@3pace/ui";
import { Check, Minimize2, Pin, Trash2, UserMinus, UserPlus, X } from "lucide-react";
import type { MobileApiClient } from "../api.ts";
import { formatShortTime } from "../format.ts";
import { InspectorTasksView } from "./InspectorTasksView.tsx";

export interface ChatInspectorSheetProps {
  thread: ThreadSummary;
  snapshot: AppBootstrapSnapshot;
  api: MobileApiClient;
  diffStatusOverrides: Record<string, ReviewDiffItem["status"]>;
  onUpdateDiffLocal: (diffId: string, status: ReviewDiffItem["status"]) => void;
  onPreviewArtifact?: (artifact: ArtifactItem) => void;
  onThreadCleared?: () => void;
  onGroupDeleted?: () => void;
  onClose: () => void;
}

export function ChatInspectorSheet({
  thread,
  snapshot,
  api,
  diffStatusOverrides,
  onUpdateDiffLocal,
  onPreviewArtifact,
  onThreadCleared,
  onGroupDeleted,
  onClose,
}: ChatInspectorSheetProps) {
  const group: Group | undefined =
    thread.kind === "group"
      ? snapshot.groups.find((g) => g.id === thread.targetId || g.threadId === thread.id)
      : undefined;
  const project: Project | undefined = snapshot.projects.find(
    (p) => p.id === (group?.projectId ?? thread.projectId),
  );

  const [tab, setTab] = useState<"members" | "project" | "tasks" | "settings">("members");
  const [friendIds, setFriendIds] = useState<string[]>(group?.memberFriendIds ?? []);
  const [botIds, setBotIds] = useState<string[]>(group?.memberBotIds ?? []);
  const [mdDraft, setMdDraft] = useState(project?.sharedMarkdown ?? "");
  const [mdSaved, setMdSaved] = useState(false);

  // Settings tab state
  const [groupNameDraft, setGroupNameDraft] = useState(group?.name ?? thread.title);
  const [nameSaving, setNameSaving] = useState(false);
  const [nameSaved, setNameSaved] = useState(false);
  const [pinnedLocal, setPinnedLocal] = useState(thread.pinned);
  const [compacting, setCompacting] = useState(false);
  const [compactedHint, setCompactedHint] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clearedHint, setClearedHint] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    setFriendIds(group?.memberFriendIds ?? []);
    setBotIds(group?.memberBotIds ?? []);
  }, [group?.id, group?.memberFriendIds, group?.memberBotIds]);

  useEffect(() => {
    setGroupNameDraft(group?.name ?? thread.title);
  }, [group?.id, group?.name, thread.title]);

  useEffect(() => {
    setPinnedLocal(thread.pinned);
  }, [thread.id, thread.pinned]);

  useEffect(() => {
    setMdDraft(project?.sharedMarkdown ?? "");
  }, [project?.id, project?.sharedMarkdown]);

  const threadTasks = snapshot.taskLines.filter((t) => t.threadId === thread.id);
  const threadArtifacts = snapshot.artifacts.filter((a) => a.threadId === thread.id);
  const threadDiffs = snapshot.reviewDiffs
    .filter((d) => d.threadId === thread.id)
    .map((d) => ({ ...d, status: diffStatusOverrides[d.id] ?? d.status }));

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
    await api.updateThreadFlags(thread.id, { pinned: next });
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

  const targetDmBot =
    thread.kind === "bot_dm"
      ? snapshot.bots.find((b) => b.id === thread.targetId || b.dmThreadId === thread.id)
      : undefined;

  const activeFriends = snapshot.friends.filter((f) => !f.removedByPeer);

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

        {/* 4 Clean Tabs: 成员 · 规范 · 任务 · 设置 */}
        <div style={{ padding: "9px 16px" }} className="tp-hairline-b">
          <div className="tp-no-scrollbar" style={{ overflowX: "auto" }}>
            <div className="tp-capsule-strip">
              <button
                type="button"
                onClick={() => setTab("members")}
                className={`tp-capsule-pill ${tab === "members" ? "is-active" : ""}`}
              >
                成员
              </button>
              <button
                type="button"
                onClick={() => setTab("project")}
                className={`tp-capsule-pill ${tab === "project" ? "is-active" : ""}`}
              >
                规范
              </button>
              <button
                type="button"
                onClick={() => setTab("tasks")}
                className={`tp-capsule-pill ${tab === "tasks" ? "is-active" : ""}`}
              >
                任务 {threadTasks.length + threadDiffs.length > 0 ? `· ${threadTasks.length + threadDiffs.length}` : ""}
              </button>
              <button
                type="button"
                onClick={() => setTab("settings")}
                className={`tp-capsule-pill ${tab === "settings" ? "is-active" : ""}`}
              >
                设置
              </button>
            </div>
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="tp-scroll-y" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 16 }}>
          {/* TAB 1: MEMBERS */}
          {tab === "members" && (
            <>
              {group ? (
                <>
                  {/* AI Bots in Group + Add/Remove */}
                  <div>
                    <div style={{ fontSize: 12, fontWeight: 650, color: "var(--m-ink-3)", marginBottom: 8 }}>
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
                                        fontWeight: 500,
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
                                    fontWeight: 500,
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
                                          fontWeight: 500,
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
                                  <div style={{ fontSize: 11, color: "var(--m-ink-3)" }}>{b.model || b.engine}</div>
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

                  {/* Human Members & P2P Friends + Invite/Remove */}
                  <div>
                    <div style={{ fontSize: 12, fontWeight: 650, color: "var(--m-ink-3)", marginBottom: 8 }}>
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
                        <span style={{ fontSize: 13.5, fontWeight: 600, color: "var(--m-ink)" }}>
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
                                <div style={{ fontSize: 13.5, fontWeight: 600, color: "var(--m-ink)" }}>{f.name}</div>
                                <div style={{ fontSize: 11, color: "var(--m-ink-3)" }}>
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
                                fontWeight: 550,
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
                              <span style={{ fontSize: 13.5, color: "var(--m-ink)" }}>{f.name}</span>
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
                                border: "1px solid var(--m-border)",
                                background: "var(--m-surface)",
                                color: "var(--m-ink)",
                                fontSize: 11.5,
                                fontWeight: 600,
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
                </>
              ) : targetDmBot ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  <div
                    style={{
                      padding: "11px 12px",
                      borderRadius: 13,
                      border: "1px solid var(--m-border)",
                      background: "var(--m-surface)",
                      display: "flex",
                      alignItems: "center",
                      gap: 10,
                    }}
                  >
                    <BotAvatar bot={targetDmBot} size={32} showBusyDot />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <span style={{ fontSize: 14, fontWeight: 500, color: "var(--m-ink)" }}>
                          {targetDmBot.name}
                        </span>
                        {targetDmBot.isRemoteFriendBot === true && (
                          <span
                            style={{
                              fontSize: 10.5,
                              fontWeight: 500,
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
                      <div style={{ fontSize: 11.5, color: "var(--m-ink-3)", marginTop: 2 }}>
                        {targetDmBot.model || targetDmBot.engine} · {targetDmBot.ownerDeviceName}
                      </div>
                    </div>
                  </div>
                  <div style={{ fontSize: 12.5, color: "var(--m-ink-3)", lineHeight: 1.55 }}>
                    {targetDmBot.isRemoteFriendBot === true
                      ? `该机器人来自好友 ${targetDmBot.ownerName || ""}，仅支持查看与对话，无法编辑或删除。`
                      : `当前为与 ${targetDmBot.name} 的直连私聊会话。如需多人或多 AI 协同，可新建群聊并拉入成员。`}
                  </div>
                </div>
              ) : (
                <div style={{ fontSize: 13.5, color: "var(--m-ink-2)", lineHeight: 1.6 }}>
                  当前为直连私聊会话（{thread.title}）。如需多人或多 AI 协同，可新建群聊并拉入成员。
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
                </div>
              ) : (
                <div style={{ fontSize: 13.5, color: "var(--m-ink-3)", lineHeight: 1.55 }}>
                  该会话暂未关联项目共享规范 (.md)。
                </div>
              )}
            </>
          )}

          {/* TAB 3: TASKS */}
          {tab === "tasks" && (
            <InspectorTasksView
              tasks={threadTasks}
              diffs={threadDiffs}
              artifacts={threadArtifacts}
              onRevertDiff={handleRevertDiff}
              onPreviewArtifact={onPreviewArtifact}
            />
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
                  <span style={{ fontSize: 13.5, fontWeight: 550, color: "var(--m-ink)" }}>置顶该会话</span>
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

              {/* Compact Context */}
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

              {/* Dissolve / Leave Group (Inline 2-step confirmation) */}
              {group && (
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
                        fontWeight: 650,
                        textAlign: "center",
                        cursor: "pointer",
                      }}
                    >
                      解散 / 退出群聊
                    </button>
                  ) : (
                    <div style={{ padding: "11px 12px", display: "flex", flexDirection: "column", gap: 9 }}>
                      <div style={{ fontSize: 12.5, fontWeight: 600, color: "#DC2626" }}>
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
                            fontWeight: 550,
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
                            fontWeight: 650,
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
