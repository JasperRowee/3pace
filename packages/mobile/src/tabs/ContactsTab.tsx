import React, { useMemo, useState } from "react";
import type {
  AppBootstrapSnapshot,
  BotCallPolicy,
  Friend,
  Project,
  ProjectContentPolicy,
} from "@3pace/shared";
import { BotAvatar, PersonAvatar, Switch } from "@3pace/ui";
import {
  Check,
  ChevronRight,
  Copy,
  FolderKanban,
  Lock,
  MessageSquare,
  Trash2,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import type { MobileApiClient } from "../api.ts";
import { MobileRootHeader } from "../MobileHeader.tsx";
import { AddFriendSheet, type LookedUpPeerProfile } from "./AddFriendSheet.tsx";
import { ContactsBotsSection } from "./ContactsBotsSection.tsx";

export interface ContactsTabProps {
  snapshot: AppBootstrapSnapshot;
  api: MobileApiClient;
  projectPolicyOverrides: Record<string, ProjectContentPolicy>;
  projectMdOverrides: Record<string, string>;
  botPolicyOverrides: Record<string, BotCallPolicy>;
  localFriends: Friend[];
  onUpdateProjectPolicyLocal: (projectId: string, policy: ProjectContentPolicy) => void;
  onUpdateProjectMdLocal: (projectId: string, md: string) => void;
  onUpdateBotPolicyLocal: (botId: string, policy: BotCallPolicy) => void;
  onAddLocalFriend: (friend: Friend) => void;
  onOpenThread: (threadId: string) => void;
  onOpenMe?: () => void;
}

const TAB_SCROLL_PAD =
  "calc(var(--m-tabbar-h, 88px) + max(var(--tp-safe-bottom, 0px), env(safe-area-inset-bottom, 0px), 12px))";

const PROJECT_POLICY_ITEMS: Array<{ key: keyof ProjectContentPolicy; label: string }> = [
  { key: "allowMemberDocEdit", label: "允许成员编辑项目共享文档" },
  { key: "allowMemberSheetWrite", label: "允许成员写入项目共享表格" },
  { key: "allowMemberMiniAppWrite", label: "允许成员写入项目关联小应用" },
  { key: "allowMemberExport", label: "允许成员导出项目内容" },
  { key: "allowExternalShare", label: "允许对外分享项目文件" },
];

function resolveMediaUrl(url: string | null | undefined, baseUrl: string): string | null {
  if (!url) return null;
  if (url.startsWith("data:") || /^https?:\/\//i.test(url)) return url;
  if (url.startsWith("/")) return `${baseUrl.replace(/\/+$/, "")}${url}`;
  return url;
}

function truncateNodeId(raw: string): string {
  const normalized = raw.startsWith("iroh://") ? raw : `iroh://${raw}`;
  if (normalized.length <= 32) return normalized;
  return `${normalized.slice(0, 18)}…${normalized.slice(-10)}`;
}

function getFriendStatusMeta(friend: Friend): {
  label: string;
  dotColor: string;
  textColor: string;
  isOnline: boolean;
} {
  if (friend.removedByPeer) {
    return {
      label: "已移除",
      dotColor: "var(--m-ink-muted)",
      textColor: "var(--m-ink-3)",
      isOnline: false,
    };
  }
  if (friend.status === "online") {
    return {
      label: "在线",
      dotColor: "var(--status-online)",
      textColor: "var(--status-online)",
      isOnline: true,
    };
  }
  if (friend.status === "pending_in" || friend.status === "pending_out") {
    return {
      label: "待验证",
      dotColor: "var(--status-warning)",
      textColor: "var(--m-ink-3)",
      isOnline: false,
    };
  }
  return {
    label: "离线",
    dotColor: "var(--m-ink-muted)",
    textColor: "var(--m-ink-3)",
    isOnline: false,
  };
}

export function ContactsTab({
  snapshot,
  api,
  projectPolicyOverrides,
  projectMdOverrides,
  botPolicyOverrides,
  localFriends,
  onUpdateProjectPolicyLocal,
  onUpdateProjectMdLocal,
  onUpdateBotPolicyLocal,
  onAddLocalFriend,
  onOpenThread,
  onOpenMe,
}: ContactsTabProps) {
  const [section, setSection] = useState<"friends" | "bots" | "projects">("friends");
  const [addFriendOpen, setAddFriendOpen] = useState(false);

  // Friend Profile Sheet state
  const [selectedFriendId, setSelectedFriendId] = useState<string | null>(null);
  const [copiedNodeId, setCopiedNodeId] = useState(false);
  const [confirmRemoveFriendId, setConfirmRemoveFriendId] = useState<string | null>(null);
  const [removingFriend, setRemovingFriend] = useState(false);
  const [deletedFriendIds, setDeletedFriendIds] = useState<Record<string, boolean>>({});

  // Project Detail Sheet state
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [savedProjectId, setSavedProjectId] = useState<string | null>(null);
  const [projectMembersOverrides, setProjectMembersOverrides] = useState<
    Record<string, { memberFriendIds: string[]; botIds: string[] }>
  >({});
  const [syncingProjectMembersId, setSyncingProjectMembersId] = useState<string | null>(null);
  const [syncedProjectMembersId, setSyncedProjectMembersId] = useState<string | null>(null);

  const allFriends = useMemo(() => {
    const merged = [
      ...snapshot.friends,
      ...localFriends.filter((lf) => !snapshot.friends.some((sf) => sf.id === lf.id)),
    ];
    return merged.filter((f) => !deletedFriendIds[f.id]);
  }, [snapshot.friends, localFriends, deletedFriendIds]);

  const selectedFriend = useMemo(
    () => (selectedFriendId ? allFriends.find((f) => f.id === selectedFriendId) ?? null : null),
    [allFriends, selectedFriendId],
  );

  const selectedProject = useMemo(
    () =>
      selectedProjectId
        ? snapshot.projects.find((p) => p.id === selectedProjectId) ?? null
        : null,
    [snapshot.projects, selectedProjectId],
  );

  const getEffectiveProjectMembers = (proj: Project) => {
    const ov = projectMembersOverrides[proj.id];
    if (ov) return ov;
    return {
      memberFriendIds: proj.memberFriendIds,
      botIds: proj.botIds,
    };
  };

  const handleToggleProjectPolicy = async (
    project: Project,
    key: keyof ProjectContentPolicy,
    nextVal: boolean,
  ) => {
    const current = projectPolicyOverrides[project.id] ?? project.contentPolicy;
    const updated: ProjectContentPolicy = { ...current, [key]: nextVal };
    onUpdateProjectPolicyLocal(project.id, updated);
    await api.updateProject(project.id, { contentPolicy: updated });
  };

  const handleSaveProjectMd = async (project: Project) => {
    const md = projectMdOverrides[project.id] ?? project.sharedMarkdown;
    await api.updateProject(project.id, { sharedMarkdown: md });
    setSavedProjectId(project.id);
    window.setTimeout(() => {
      setSavedProjectId((cur) => (cur === project.id ? null : cur));
    }, 1500);
  };

  const persistProjectMembers = async (
    project: Project,
    nextFriendIds: string[],
    nextBotIds: string[],
  ) => {
    setProjectMembersOverrides((prev) => ({
      ...prev,
      [project.id]: { memberFriendIds: nextFriendIds, botIds: nextBotIds },
    }));
    setSyncingProjectMembersId(project.id);
    setSyncedProjectMembersId(null);
    try {
      const ok = await api.updateProject(project.id, {
        memberFriendIds: nextFriendIds,
        botIds: nextBotIds,
      });
      if (ok) {
        setSyncedProjectMembersId(project.id);
        window.setTimeout(() => {
          setSyncedProjectMembersId((cur) => (cur === project.id ? null : cur));
        }, 1600);
      }
    } catch {
      // Optimistic state kept until next sync
    } finally {
      setSyncingProjectMembersId((cur) => (cur === project.id ? null : cur));
    }
  };

  const handleToggleProjectFriend = (project: Project, friendId: string) => {
    const current = getEffectiveProjectMembers(project);
    const exists = current.memberFriendIds.includes(friendId);
    const nextFriendIds = exists
      ? current.memberFriendIds.filter((id) => id !== friendId)
      : [...current.memberFriendIds, friendId];
    void persistProjectMembers(project, nextFriendIds, current.botIds);
  };

  const handleToggleProjectBot = (project: Project, botId: string) => {
    const current = getEffectiveProjectMembers(project);
    const exists = current.botIds.includes(botId);
    const nextBotIds = exists
      ? current.botIds.filter((id) => id !== botId)
      : [...current.botIds, botId];
    void persistProjectMembers(project, current.memberFriendIds, nextBotIds);
  };

  const handleLookupProfile = async (nodeId: string): Promise<LookedUpPeerProfile | null> => {
    try {
      const res = await fetch(`${api.baseUrl}/api/p2p/profile/lookup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nodeCard: nodeId, nodeId, irohNodeId: nodeId }),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as {
        ok?: boolean;
        name?: string;
        bio?: string;
        avatarUrl?: string | null;
        presence?: "online" | "focus" | "busy";
        profile?: { name?: string; bio?: string; avatarUrl?: string | null };
        online?: boolean;
        fallbackName?: string | null;
        error?: string;
      };
      const profileName = data.profile?.name ?? data.name;
      if (!profileName && !data.ok) {
        return null;
      }
      const rawAvatar = data.profile?.avatarUrl ?? data.avatarUrl ?? null;
      return {
        name: profileName || data.fallbackName || undefined,
        bio: data.profile?.bio ?? data.bio,
        avatarUrl: resolveMediaUrl(rawAvatar, api.baseUrl),
        online: typeof data.online === "boolean" ? data.online : Boolean(data.ok),
        presence: data.presence,
      };
    } catch {
      return api.lookupP2pProfile(nodeId);
    }
  };

  const handleCreateFriend = async (
    name: string,
    irohNodeId: string,
    greeting?: string,
    meta?: { avatarUrl?: string | null; bio?: string },
  ) => {
    const optimistic: Friend = {
      id: `friend-${Date.now()}`,
      name,
      irohNodeId,
      avatarUrl: meta?.avatarUrl ?? null,
      bio: meta?.bio,
      status: "online",
      dmThreadId: snapshot.threads.find((t) => t.kind === "friend_dm")?.id ?? "thread-new",
      addedAt: Date.now(),
    };
    onAddLocalFriend(optimistic);
    try {
      await fetch(`${api.baseUrl}/api/friends`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          irohNodeId,
          ...(greeting ? { greeting } : {}),
          ...(meta?.avatarUrl ? { avatarUrl: meta.avatarUrl } : {}),
          ...(meta?.bio ? { bio: meta.bio } : {}),
        }),
      });
    } catch {
      await api.addFriend({ name, irohNodeId });
    }
  };

  const handleDeleteFriend = async (friend: Friend) => {
    setRemovingFriend(true);
    try {
      const ok = await api.deleteFriend(friend.id);
      if (ok) {
        setDeletedFriendIds((prev) => ({ ...prev, [friend.id]: true }));
        setConfirmRemoveFriendId(null);
        setSelectedFriendId(null);
      }
    } finally {
      setRemovingFriend(false);
    }
  };

  const handleCopyFriendNode = async (rawNodeId: string) => {
    const normalized = rawNodeId.startsWith("iroh://") ? rawNodeId : `iroh://${rawNodeId}`;
    try {
      await navigator.clipboard.writeText(normalized);
    } catch {
      // Ignore in restricted frames
    }
    setCopiedNodeId(true);
    window.setTimeout(() => setCopiedNodeId(false), 1500);
  };

  const activeFriendsForProjects = useMemo(
    () => allFriends.filter((f) => !f.removedByPeer),
    [allFriends],
  );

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
        title="通讯录"
        userName={snapshot.me.name}
        p2pOnline={snapshot.me.p2pOnline}
        onPressAvatar={onOpenMe}
        rightAction={
          <button
            type="button"
            onClick={() => setAddFriendOpen(true)}
            className="tp-tap"
            style={{
              height: 30,
              minHeight: 30,
              padding: "0 11px",
              borderRadius: 999,
              border: "none",
              background: "var(--m-capsule-bg)",
              color: "var(--m-capsule-ink)",
              fontSize: 12,
              fontWeight: 600,
              gap: 4,
              flexShrink: 0,
            }}
          >
            <UserPlus size={12.5} />
            <span>加好友</span>
          </button>
        }
      />

      {/* Exact 3 Segments: 好友 · Bot · 项目 */}
      <div
        className="tp-hairline-b"
        style={{
          padding: "2px 16px 10px",
          display: "flex",
          alignItems: "center",
          background: "var(--m-canvas)",
        }}
      >
        <div
          className="tp-capsule-strip"
          style={{ width: "100%", display: "grid", gridTemplateColumns: "repeat(3, 1fr)" }}
        >
          {(
            [
              { id: "friends", label: "好友", count: allFriends.length },
              { id: "bots", label: "Bot", count: snapshot.bots.length },
              { id: "projects", label: "项目", count: snapshot.projects.length },
            ] as const
          ).map((seg) => (
            <button
              key={seg.id}
              type="button"
              onClick={() => setSection(seg.id)}
              className={`tp-capsule-pill ${section === seg.id ? "is-active" : ""}`}
              style={{ justifyContent: "center" }}
            >
              <span>{seg.label}</span>
              <span
                className="tp-tabular"
                style={{ fontSize: 11, opacity: section === seg.id ? 0.65 : 0.7 }}
              >
                {seg.count}
              </span>
            </button>
          ))}
        </div>
      </div>

      <div
        className="tp-scroll-y tp-tab-content-pad tp-duo-readable-scroll"
        style={{ paddingBottom: TAB_SCROLL_PAD }}
      >
        {/* 1. 好友 — Compact 52px hairline rows */}
        {section === "friends" && (
          <div>
            {allFriends.length === 0 ? (
              <div
                style={{
                  padding: "48px 24px",
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  gap: 12,
                  textAlign: "center",
                }}
              >
                <span style={{ fontSize: 13.5, color: "var(--m-ink-3)" }}>
                  还没有添加 P2P 好友
                </span>
                <button
                  type="button"
                  onClick={() => setAddFriendOpen(true)}
                  className="tp-tap"
                  style={{
                    height: 34,
                    minHeight: 34,
                    padding: "0 14px",
                    borderRadius: 999,
                    border: "1px solid var(--m-border)",
                    background: "var(--m-surface)",
                    color: "var(--m-ink)",
                    fontSize: 12.5,
                    fontWeight: 600,
                    gap: 5,
                  }}
                >
                  <UserPlus size={13} />
                  <span>添加 P2P 好友</span>
                </button>
              </div>
            ) : (
              allFriends.map((f) => {
                const statusMeta = getFriendStatusMeta(f);
                const shortNote = f.note?.trim() || "";
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => {
                      setConfirmRemoveFriendId(null);
                      setCopiedNodeId(false);
                      setSelectedFriendId(f.id);
                    }}
                    className="tp-hairline-b"
                    style={{
                      width: "100%",
                      minHeight: 52,
                      padding: "8px 16px",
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
                    <PersonAvatar
                      name={f.name}
                      avatarUrl={resolveMediaUrl(f.avatarUrl, api.baseUrl)}
                      size={36}
                      online={statusMeta.isOnline}
                    />
                    <div
                      style={{
                        flex: 1,
                        minWidth: 0,
                        display: "flex",
                        alignItems: "baseline",
                        gap: 6,
                      }}
                    >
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
                        {f.name}
                      </span>
                      {shortNote && (
                        <span
                          style={{
                            fontSize: 12,
                            color: "var(--m-ink-3)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                            flexShrink: 1,
                          }}
                        >
                          {shortNote}
                        </span>
                      )}
                    </div>
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 5,
                        fontSize: 11.5,
                        fontWeight: 550,
                        color: statusMeta.textColor,
                        flexShrink: 0,
                      }}
                    >
                      <span
                        style={{
                          width: 5.5,
                          height: 5.5,
                          borderRadius: 999,
                          background: statusMeta.dotColor,
                        }}
                      />
                      <span>{statusMeta.label}</span>
                    </span>
                    <ChevronRight size={15} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
                  </button>
                );
              })
            )}
          </div>
        )}

        {/* 2. Bot — Persistent Global First, Project-Exclusive Second */}
        {section === "bots" && (
          <ContactsBotsSection
            bots={snapshot.bots}
            projects={snapshot.projects}
            api={api}
            botPolicyOverrides={botPolicyOverrides}
            onUpdateBotPolicyLocal={onUpdateBotPolicyLocal}
            onOpenThread={onOpenThread}
          />
        )}

        {/* 3. 项目 — Compact 56px hairline rows */}
        {section === "projects" && (
          <div>
            {snapshot.projects.length === 0 ? (
              <div
                style={{
                  padding: "48px 24px",
                  textAlign: "center",
                  fontSize: 13.5,
                  color: "var(--m-ink-3)",
                }}
              >
                暂无协作项目
              </div>
            ) : (
              snapshot.projects.map((proj) => {
                const members = getEffectiveProjectMembers(proj);
                return (
                  <button
                    key={proj.id}
                    type="button"
                    onClick={() => setSelectedProjectId(proj.id)}
                    className="tp-hairline-b"
                    style={{
                      width: "100%",
                      minHeight: 56,
                      padding: "10px 16px",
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
                        width: 36,
                        height: 36,
                        borderRadius: 10,
                        background: "var(--m-subtle)",
                        color: "var(--m-ink)",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        flexShrink: 0,
                      }}
                    >
                      <FolderKanban size={17} strokeWidth={1.75} />
                    </span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div
                        style={{
                          fontSize: 14.5,
                          fontWeight: 600,
                          letterSpacing: "-0.01em",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {proj.name}
                      </div>
                      <div
                        className="tp-tabular"
                        style={{
                          fontSize: 12,
                          color: "var(--m-ink-3)",
                          marginTop: 2,
                        }}
                      >
                        {members.memberFriendIds.length + 1} 人 · {members.botIds.length} AI
                      </div>
                    </div>
                    <ChevronRight size={15} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
                  </button>
                );
              })
            )}
          </div>
        )}
      </div>

      {/* Friend Profile Sheet */}
      {selectedFriend && (
        <div className="tp-sheet-backdrop" onClick={() => setSelectedFriendId(null)}>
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
                好友名片
              </span>
              <button
                type="button"
                className="tp-tap"
                onClick={() => setSelectedFriendId(null)}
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

            {(() => {
              const statusMeta = getFriendStatusMeta(selectedFriend);
              const isConfirming = confirmRemoveFriendId === selectedFriend.id;
              return (
                <div
                  className="tp-scroll-y"
                  style={{ padding: "18px 16px 22px", display: "flex", flexDirection: "column", gap: 14 }}
                >
                  {/* Avatar + Identity */}
                  <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
                    <PersonAvatar
                      name={selectedFriend.name}
                      avatarUrl={resolveMediaUrl(selectedFriend.avatarUrl, api.baseUrl)}
                      size={56}
                      online={statusMeta.isOnline}
                    />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <span
                          style={{
                            fontSize: 18,
                            fontWeight: 700,
                            letterSpacing: "-0.02em",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {selectedFriend.name}
                        </span>
                        <span
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 5,
                            fontSize: 11.5,
                            fontWeight: 600,
                            padding: "2px 8px",
                            borderRadius: 999,
                            background: "var(--m-subtle)",
                            color: statusMeta.textColor,
                          }}
                        >
                          <span
                            style={{
                              width: 6,
                              height: 6,
                              borderRadius: 999,
                              background: statusMeta.dotColor,
                            }}
                          />
                          {statusMeta.label}
                        </span>
                      </div>
                      <div
                        style={{
                          fontSize: 13,
                          color:
                            selectedFriend.bio || selectedFriend.note
                              ? "var(--m-ink-2)"
                              : "var(--m-ink-3)",
                          marginTop: 4,
                          lineHeight: 1.45,
                        }}
                      >
                        {selectedFriend.bio || selectedFriend.note || "对方暂未填写个人简介"}
                      </div>
                    </div>
                  </div>

                  {/* Truncated Iroh Node ID with Copy button */}
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                      padding: "10px 12px",
                      borderRadius: 12,
                      border: "1px solid var(--m-border)",
                      background: "var(--m-surface)",
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: 11, fontWeight: 600, color: "var(--m-ink-3)" }}>
                        Iroh P2P 节点 ID
                      </div>
                      <div
                        style={{
                          fontSize: 12,
                          fontFamily: "var(--font-mono)",
                          color: "var(--m-ink)",
                          marginTop: 2,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {truncateNodeId(selectedFriend.irohNodeId)}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleCopyFriendNode(selectedFriend.irohNodeId)}
                      className="tp-tap"
                      style={{
                        height: 30,
                        minHeight: 30,
                        padding: "0 11px",
                        borderRadius: 999,
                        border: "1px solid var(--m-border)",
                        background: "var(--m-canvas)",
                        color: "var(--m-ink)",
                        fontSize: 12,
                        fontWeight: 600,
                        gap: 4,
                        flexShrink: 0,
                      }}
                    >
                      {copiedNodeId ? <Check size={12} /> : <Copy size={12} />}
                      <span>{copiedNodeId ? "已复制" : "复制"}</span>
                    </button>
                  </div>

                  {/* Primary CTA: 发消息 */}
                  <button
                    type="button"
                    onClick={() => {
                      const tid = selectedFriend.dmThreadId;
                      setSelectedFriendId(null);
                      onOpenThread(tid);
                    }}
                    className="tp-tap"
                    style={{
                      width: "100%",
                      height: 44,
                      borderRadius: 12,
                      border: "none",
                      background: "var(--m-capsule-bg)",
                      color: "var(--m-capsule-ink)",
                      fontSize: 14.5,
                      fontWeight: 650,
                      gap: 6,
                    }}
                  >
                    <MessageSquare size={15} />
                    <span>发消息</span>
                  </button>

                  {/* Secondary CTA: 删除好友 with inline confirmation */}
                  {!isConfirming ? (
                    <button
                      type="button"
                      onClick={() => setConfirmRemoveFriendId(selectedFriend.id)}
                      className="tp-tap"
                      style={{
                        width: "100%",
                        height: 40,
                        borderRadius: 12,
                        border: "1px solid var(--m-border)",
                        background: "transparent",
                        color: "var(--status-danger)",
                        fontSize: 13.5,
                        fontWeight: 600,
                        gap: 6,
                      }}
                    >
                      <Trash2 size={14} />
                      <span>删除好友</span>
                    </button>
                  ) : (
                    <div
                      style={{
                        padding: "11px 12px",
                        borderRadius: 12,
                        border: "1px solid color-mix(in srgb, var(--status-danger) 35%, transparent)",
                        background: "var(--m-surface)",
                        display: "flex",
                        flexDirection: "column",
                        gap: 10,
                      }}
                    >
                      <div style={{ fontSize: 12.5, color: "var(--m-ink)", lineHeight: 1.45 }}>
                        确认删除好友「{selectedFriend.name}」？删除后将解除 P2P 好友关系并清理本地私聊会话。
                      </div>
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <button
                          type="button"
                          disabled={removingFriend}
                          onClick={() => setConfirmRemoveFriendId(null)}
                          className="tp-tap"
                          style={{
                            flex: 1,
                            height: 36,
                            minHeight: 36,
                            borderRadius: 10,
                            border: "1px solid var(--m-border)",
                            background: "var(--m-canvas)",
                            color: "var(--m-ink-2)",
                            fontSize: 13,
                            fontWeight: 600,
                          }}
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          disabled={removingFriend}
                          onClick={() => void handleDeleteFriend(selectedFriend)}
                          className="tp-tap"
                          style={{
                            flex: 1,
                            height: 36,
                            minHeight: 36,
                            borderRadius: 10,
                            border: "none",
                            background: "var(--status-danger)",
                            color: "#FFFFFF",
                            fontSize: 13,
                            fontWeight: 650,
                            opacity: removingFriend ? 0.6 : 1,
                          }}
                        >
                          {removingFriend ? "删除中…" : "确认删除"}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* Project Detail Sheet */}
      {selectedProject && (
        <div className="tp-sheet-backdrop" onClick={() => setSelectedProjectId(null)}>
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
              <div style={{ minWidth: 0, flex: 1 }}>
                <div
                  style={{
                    fontSize: 16,
                    fontWeight: 700,
                    letterSpacing: "-0.015em",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {selectedProject.name}
                </div>
                {selectedProject.description && (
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
                    {selectedProject.description}
                  </div>
                )}
              </div>
              <button
                type="button"
                className="tp-tap"
                onClick={() => setSelectedProjectId(null)}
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

            {(() => {
              const policy =
                projectPolicyOverrides[selectedProject.id] ?? selectedProject.contentPolicy;
              const md = projectMdOverrides[selectedProject.id] ?? selectedProject.sharedMarkdown;
              const members = getEffectiveProjectMembers(selectedProject);
              const isSyncing = syncingProjectMembersId === selectedProject.id;
              const isSynced = syncedProjectMembersId === selectedProject.id;

              return (
                <div
                  className="tp-scroll-y"
                  style={{
                    padding: "16px 16px 24px",
                    display: "flex",
                    flexDirection: "column",
                    gap: 18,
                  }}
                >
                  {/* 1. 项目成员与 AI */}
                  <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 6,
                          fontSize: 12.5,
                          fontWeight: 650,
                          color: "var(--m-ink)",
                        }}
                      >
                        <Users size={13.5} />
                        <span>项目成员与 AI</span>
                      </div>
                      <span
                        className="tp-tabular"
                        style={{
                          fontSize: 11.5,
                          color: isSynced ? "var(--status-online)" : "var(--m-ink-3)",
                          fontWeight: isSynced ? 600 : 500,
                        }}
                      >
                        {isSyncing
                          ? "同步 P2P 成员中…"
                          : isSynced
                            ? "已实时同步"
                            : `${members.memberFriendIds.length + 1} 人 · ${members.botIds.length} AI`}
                      </span>
                    </div>

                    {/* P2P Friends selector */}
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      <div style={{ fontSize: 11.5, color: "var(--m-ink-3)", fontWeight: 550 }}>
                        协作好友（开启后自动发送 P2P 项目邀请）
                      </div>
                      {activeFriendsForProjects.length === 0 ? (
                        <div style={{ fontSize: 12, color: "var(--m-ink-3)" }}>
                          暂无可邀请的 P2P 好友
                        </div>
                      ) : (
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 7 }}>
                          {activeFriendsForProjects.map((fr) => {
                            const selected = members.memberFriendIds.includes(fr.id);
                            return (
                              <button
                                key={fr.id}
                                type="button"
                                onClick={() => handleToggleProjectFriend(selectedProject, fr.id)}
                                className="tp-tap"
                                style={{
                                  height: 34,
                                  minHeight: 34,
                                  padding: "0 10px 0 6px",
                                  borderRadius: 999,
                                  border: selected
                                    ? "1px solid var(--m-capsule-bg)"
                                    : "1px solid var(--m-border)",
                                  background: selected
                                    ? "var(--m-capsule-bg)"
                                    : "var(--m-surface)",
                                  color: selected ? "var(--m-capsule-ink)" : "var(--m-ink)",
                                  fontSize: 12.5,
                                  fontWeight: selected ? 600 : 500,
                                  gap: 6,
                                }}
                              >
                                <PersonAvatar
                                  name={fr.name}
                                  avatarUrl={resolveMediaUrl(fr.avatarUrl, api.baseUrl)}
                                  size={22}
                                />
                                <span>{fr.name}</span>
                                {selected && <Check size={12} strokeWidth={2.4} />}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {/* AI Bots selector */}
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      <div style={{ fontSize: 11.5, color: "var(--m-ink-3)", fontWeight: 550 }}>
                        项目 AI 成员
                      </div>
                      {snapshot.bots.length === 0 ? (
                        <div style={{ fontSize: 12, color: "var(--m-ink-3)" }}>暂无可用 Bot</div>
                      ) : (
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 7 }}>
                          {snapshot.bots.map((bot) => {
                            const exclusiveOther =
                              Boolean(bot.exclusiveProjectId) &&
                              bot.exclusiveProjectId !== selectedProject.id;
                            const exclusiveThis = bot.exclusiveProjectId === selectedProject.id;
                            const selected = exclusiveThis || members.botIds.includes(bot.id);
                            return (
                              <button
                                key={bot.id}
                                type="button"
                                disabled={exclusiveOther || exclusiveThis}
                                onClick={() => handleToggleProjectBot(selectedProject, bot.id)}
                                className="tp-tap"
                                style={{
                                  height: 34,
                                  minHeight: 34,
                                  padding: "0 10px 0 6px",
                                  borderRadius: 999,
                                  border: selected
                                    ? "1px solid var(--m-capsule-bg)"
                                    : "1px solid var(--m-border)",
                                  background: selected
                                    ? "var(--m-capsule-bg)"
                                    : "var(--m-surface)",
                                  color: selected ? "var(--m-capsule-ink)" : "var(--m-ink)",
                                  fontSize: 12.5,
                                  fontWeight: selected ? 600 : 500,
                                  gap: 6,
                                  opacity: exclusiveOther ? 0.42 : 1,
                                }}
                              >
                                <BotAvatar bot={bot} size={22} staticOnly />
                                <span>{bot.name}</span>
                                {exclusiveThis && (
                                  <span style={{ fontSize: 10, opacity: 0.75 }}>专属</span>
                                )}
                                {selected && !exclusiveThis && <Check size={12} strokeWidth={2.4} />}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* 2. 项目共享 .md 规范 */}
                  <div className="tp-hairline-t" style={{ paddingTop: 14 }}>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        marginBottom: 8,
                      }}
                    >
                      <span style={{ fontSize: 12.5, fontWeight: 650 }}>项目共享 .md 规范</span>
                      <button
                        type="button"
                        onClick={() => void handleSaveProjectMd(selectedProject)}
                        className="tp-tap"
                        style={{
                          height: 28,
                          minHeight: 28,
                          padding: "0 12px",
                          borderRadius: 999,
                          border: "none",
                          background: "var(--m-capsule-bg)",
                          color: "var(--m-capsule-ink)",
                          fontSize: 11.5,
                          fontWeight: 600,
                        }}
                      >
                        {savedProjectId === selectedProject.id ? "已保存" : "保存规范"}
                      </button>
                    </div>
                    <textarea
                      value={md}
                      onChange={(e) => onUpdateProjectMdLocal(selectedProject.id, e.target.value)}
                      rows={5}
                      placeholder="# 项目共享规范"
                      style={{
                        width: "100%",
                        borderRadius: 12,
                        padding: 11,
                        border: "1px solid var(--m-border)",
                        background: "var(--m-canvas)",
                        color: "var(--m-ink)",
                        fontFamily: "var(--font-mono)",
                        fontSize: 12,
                        lineHeight: 1.5,
                        outline: "none",
                      }}
                    />
                  </div>

                  {/* 3. 项目共享内容限制 */}
                  <div className="tp-hairline-t" style={{ paddingTop: 14 }}>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 6,
                        fontSize: 12.5,
                        fontWeight: 650,
                        marginBottom: 8,
                      }}
                    >
                      <Lock size={13} />
                      <span>项目共享内容限制（对成员自有 Bot 强制生效）</span>
                    </div>
                    <div
                      style={{
                        borderRadius: 14,
                        border: "1px solid var(--m-border)",
                        background: "var(--m-surface)",
                        overflow: "hidden",
                      }}
                    >
                      {PROJECT_POLICY_ITEMS.map((item, idx) => (
                        <div
                          key={item.key}
                          className={idx > 0 ? "tp-hairline-t" : undefined}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 10,
                            padding: "10px 13px",
                          }}
                        >
                          <span style={{ fontSize: 13, color: "var(--m-ink-2)" }}>
                            {item.label}
                          </span>
                          <Switch
                            checked={policy[item.key]}
                            onChange={(next) =>
                              void handleToggleProjectPolicy(selectedProject, item.key, next)
                            }
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {addFriendOpen && (
        <AddFriendSheet
          myIrohNodeId={snapshot.me.irohNodeId}
          myName={snapshot.me.name}
          onLookupProfile={handleLookupProfile}
          onAdd={(name, nodeId, greeting, meta) =>
            void handleCreateFriend(name, nodeId, greeting, meta)
          }
          onClose={() => setAddFriendOpen(false)}
        />
      )}
    </div>
  );
}
