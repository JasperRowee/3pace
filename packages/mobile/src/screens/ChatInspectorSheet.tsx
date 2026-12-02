import React, { useEffect, useState } from "react";
import type {
  AppBootstrapSnapshot,
  DefaultResponderMode,
  Group,
  Project,
  ReviewDiffItem,
  ThreadSummary,
} from "@3pace/shared";
import { BotAvatar, SelectMenu } from "@3pace/ui";
import { UserPlus, X } from "lucide-react";
import type { MobileApiClient } from "../api.ts";
import { InspectorTasksView } from "./InspectorTasksView.tsx";

export interface ChatInspectorSheetProps {
  thread: ThreadSummary;
  snapshot: AppBootstrapSnapshot;
  api: MobileApiClient;
  diffStatusOverrides: Record<string, ReviewDiffItem["status"]>;
  onUpdateDiffLocal: (diffId: string, status: ReviewDiffItem["status"]) => void;
  onClose: () => void;
}

export function ChatInspectorSheet({
  thread,
  snapshot,
  api,
  diffStatusOverrides,
  onUpdateDiffLocal,
  onClose,
}: ChatInspectorSheetProps) {
  const group: Group | undefined =
    thread.kind === "group" ? snapshot.groups.find((g) => g.id === thread.targetId) : undefined;
  const project: Project | undefined = snapshot.projects.find(
    (p) => p.id === (group?.projectId ?? thread.projectId),
  );

  const [tab, setTab] = useState<"members" | "project" | "tasks">("members");
  const [friendIds, setFriendIds] = useState<string[]>(group?.memberFriendIds ?? []);
  const [botIds, setBotIds] = useState<string[]>(group?.memberBotIds ?? []);
  const [mdDraft, setMdDraft] = useState(project?.sharedMarkdown ?? "");
  const [mdSaved, setMdSaved] = useState(false);

  useEffect(() => {
    setFriendIds(group?.memberFriendIds ?? []);
    setBotIds(group?.memberBotIds ?? []);
  }, [group?.id, group?.memberFriendIds, group?.memberBotIds]);

  useEffect(() => {
    setMdDraft(project?.sharedMarkdown ?? "");
  }, [project?.id, project?.sharedMarkdown]);

  const threadTasks = snapshot.taskLines.filter((t) => t.threadId === thread.id);
  const threadDiffs = snapshot.reviewDiffs
    .filter((d) => d.threadId === thread.id)
    .map((d) => ({ ...d, status: diffStatusOverrides[d.id] ?? d.status }));

  const pullFriend = async (friendId: string) => {
    if (!group || friendIds.includes(friendId)) return;
    const next = [...friendIds, friendId];
    setFriendIds(next);
    await api.updateGroupMembers(group.id, { memberFriendIds: next });
  };

  const pullBot = async (botId: string) => {
    if (!group || botIds.includes(botId)) return;
    const next = [...botIds, botId];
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

  const saveProjectMd = async () => {
    if (!project) return;
    await api.updateProject(project.id, { sharedMarkdown: mdDraft });
    setMdSaved(true);
    setTimeout(() => setMdSaved(false), 1500);
  };

  const handleRevertDiff = async (diffId: string, decision: "reverted" | "accepted") => {
    onUpdateDiffLocal(diffId, decision);
    await api.revertReviewDiff(diffId, decision);
  };

  const responderValue =
    group?.defaultResponder.kind === "bot"
      ? group.defaultResponder.botId
      : (group?.defaultResponder.kind ?? "auto");

  return (
    <div className="tp-sheet-backdrop" onClick={onClose}>
      <div className="tp-sheet-panel tp-safe-bottom" onClick={(e) => e.stopPropagation()}>
        <div
          className="tp-hairline-b"
          style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 16px 12px" }}
        >
          <span style={{ fontSize: 16, fontWeight: 700, letterSpacing: "-0.015em" }}>
            {thread.title} · 会话详情
          </span>
          <button
            type="button"
            className="tp-tap"
            onClick={onClose}
            style={{ border: "none", background: "transparent", color: "var(--m-ink-3)", minWidth: 32, minHeight: 32 }}
          >
            <X size={18} />
          </button>
        </div>

        <div style={{ padding: "10px 16px" }} className="tp-hairline-b">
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
              项目规范 .md
            </button>
            <button
              type="button"
              onClick={() => setTab("tasks")}
              className={`tp-capsule-pill ${tab === "tasks" ? "is-active" : ""}`}
            >
              任务与变更 {threadTasks.length + threadDiffs.length > 0 ? `· ${threadTasks.length + threadDiffs.length}` : ""}
            </button>
          </div>
        </div>

        <div className="tp-scroll-y" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 14 }}>
          {tab === "members" && (
            <>
              {group ? (
                <>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <span style={{ fontSize: 13, color: "var(--m-ink-2)", fontWeight: 550 }}>默认主响应方</span>
                    <SelectMenu
                      value={responderValue}
                      onChange={handleResponderChange}
                      options={[
                        { value: "auto", label: "自动路由协调" },
                        { value: "mention_only", label: "仅 @提及响应" },
                        ...snapshot.bots
                          .filter((b) => botIds.includes(b.id))
                          .map((b) => ({ value: b.id, label: b.name })),
                      ]}
                    />
                  </div>

                  <div>
                    <div style={{ fontSize: 12, fontWeight: 650, color: "var(--m-ink-3)", marginBottom: 6 }}>
                      群内 AI 成员 ({botIds.length})
                    </div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      {snapshot.bots
                        .filter((b) => botIds.includes(b.id))
                        .map((b) => (
                          <div
                            key={b.id}
                            className="tp-light-card"
                            style={{ padding: "9px 12px", display: "flex", alignItems: "center", gap: 10 }}
                          >
                            <BotAvatar bot={b} size={28} showBusyDot />
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div style={{ fontSize: 13.5, fontWeight: 600 }}>{b.name}</div>
                              <div style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>运行于 {b.ownerDeviceName}</div>
                            </div>
                            <span
                              style={{
                                fontSize: 10.5,
                                padding: "2px 7px",
                                borderRadius: 999,
                                background: "var(--m-subtle)",
                                color: "var(--m-ink-2)",
                              }}
                            >
                              {b.engine}
                            </span>
                          </div>
                        ))}
                      {snapshot.bots
                        .filter((b) => !botIds.includes(b.id))
                        .map((b) => (
                          <div
                            key={b.id}
                            className="tp-action-card"
                            style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: "9px 12px" }}
                          >
                            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                              <BotAvatar bot={b} size={24} />
                              <span style={{ fontSize: 13.5, fontWeight: 550 }}>{b.name}</span>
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
                                fontWeight: 600,
                                gap: 4,
                              }}
                            >
                              <UserPlus size={11.5} /> 拉进群
                            </button>
                          </div>
                        ))}
                    </div>
                  </div>

                  <div>
                    <div style={{ fontSize: 12, fontWeight: 650, color: "var(--m-ink-3)", marginBottom: 6 }}>
                      群内成员 ({friendIds.length + 1})
                    </div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      <div className="tp-light-card" style={{ padding: "9px 12px", fontSize: 13.5, fontWeight: 550 }}>
                        {snapshot.me.name} (我 · {snapshot.me.deviceName})
                      </div>
                      {snapshot.friends
                        .filter((f) => friendIds.includes(f.id))
                        .map((f) => (
                          <div
                            key={f.id}
                            className="tp-light-card"
                            style={{ padding: "9px 12px", display: "flex", alignItems: "center", justifyContent: "space-between" }}
                          >
                            <span style={{ fontSize: 13.5, fontWeight: 550 }}>{f.name}</span>
                            <span style={{ fontSize: 11, color: "var(--m-ink-3)" }}>
                              {f.status === "online" ? "P2P 在线" : "离线"}
                            </span>
                          </div>
                        ))}
                      {snapshot.friends
                        .filter((f) => !friendIds.includes(f.id))
                        .map((f) => (
                          <div
                            key={f.id}
                            className="tp-action-card"
                            style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: "9px 12px" }}
                          >
                            <span style={{ fontSize: 13.5 }}>{f.name}</span>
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
                              }}
                            >
                              <UserPlus size={11.5} /> 邀请
                            </button>
                          </div>
                        ))}
                    </div>
                  </div>
                </>
              ) : (
                <div style={{ fontSize: 13.5, color: "var(--m-ink-2)", lineHeight: 1.6 }}>
                  当前为直连私聊会话（{thread.title}）。所有群组权限仅由被拉入群的好友与 AI 成员决定。
                </div>
              )}
            </>
          )}

          {tab === "project" && (
            <>
              {project ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <span style={{ fontSize: 14, fontWeight: 650 }}>{project.name} · 共享规范 (.md)</span>
                    <span
                      style={{
                        fontSize: 11,
                        padding: "2px 8px",
                        borderRadius: 999,
                        background: "var(--m-subtle)",
                        color: "var(--m-ink-2)",
                      }}
                    >
                      项目级强制规则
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
                      background: "var(--m-card-soft)",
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
                      {mdSaved ? "已保存" : "保存项目 .md"}
                    </button>
                  </div>
                </div>
              ) : (
                <div style={{ fontSize: 13.5, color: "var(--m-ink-3)" }}>该会话未关联项目共享 .md。</div>
              )}
            </>
          )}

          {tab === "tasks" && (
            <InspectorTasksView tasks={threadTasks} diffs={threadDiffs} onRevertDiff={handleRevertDiff} />
          )}
        </div>
      </div>
    </div>
  );
}
