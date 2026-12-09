import React, { useEffect, useMemo, useState } from "react";
import type {
  AppBootstrapSnapshot,
  BotCallPolicy,
  BotGuardrailRule,
  Friend,
  Project,
  ProjectContentPolicy,
  TeamCustomPermission,
} from "@3pace/shared";
import {
  BotAvatar,
  GroupAvatar,
  PersonAvatar,
  Switch,
} from "@3pace/ui";
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  FolderKanban,
  Lock,
  MessageSquare,
  Plus,
  Shield,
  Trash2,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { getAuthHeaders, resolveAuthedMediaUrl, type MobileApiClient } from "../api.ts";
import { formatShortTime } from "../format.ts";
import { useMobileI18n } from "../lib/i18n.tsx";
import { MobileRootHeader, type ConnectionState } from "../MobileHeader.tsx";
import { MobileFriendProfileSheet } from "../components/MobileBotProfileSheet.tsx";
import { AddFriendSheet, type LookedUpPeerProfile } from "./AddFriendSheet.tsx";
import { ContactsBotsSection } from "./ContactsBotsSection.tsx";

export interface ContactsTabProps {
  snapshot: AppBootstrapSnapshot;
  api: MobileApiClient;
  connectionState?: ConnectionState;
  initialSection?: "friends" | "bots" | "groups" | "projects";
  initialProjectId?: string | null;
  initialTargetNonce?: number;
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
  onBack?: () => void;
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
  return resolveAuthedMediaUrl(url, baseUrl);
}

function truncateNodeId(raw: string): string {
  const normalized = raw.startsWith("iroh://") ? raw : `iroh://${raw}`;
  if (normalized.length <= 32) return normalized;
  return `${normalized.slice(0, 18)}…${normalized.slice(-10)}`;
}

function getFriendStatusMeta(friend: Friend): {
  label: string;
  lastSeenLabel?: string;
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
    lastSeenLabel: friend.lastSeenAt ? `最后在线 ${formatShortTime(friend.lastSeenAt)}` : undefined,
    dotColor: "var(--m-ink-muted)",
    textColor: "var(--m-ink-3)",
    isOnline: false,
  };
}

export function ContactsTab({
  snapshot,
  api,
  connectionState,
  initialSection,
  initialProjectId,
  initialTargetNonce,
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
  onBack,
}: ContactsTabProps) {
  const { t } = useMobileI18n();
  const normalizeContactsSection = (
    raw?: "friends" | "bots" | "groups" | "projects",
  ): "bots" | "groups" | "friends" => {
    if (raw === "friends") return "friends";
    if (raw === "groups" || raw === "projects") return "groups";
    return "bots";
  };

  const [section, setSection] = useState<"bots" | "groups" | "friends">(() =>
    normalizeContactsSection(initialSection),
  );
  const [addFriendOpen, setAddFriendOpen] = useState(false);

  // Friend Profile Sheet state
  const [selectedFriendId, setSelectedFriendId] = useState<string | null>(null);
  const [copiedNodeId, setCopiedNodeId] = useState(false);
  const [confirmRemoveFriendId, setConfirmRemoveFriendId] = useState<string | null>(null);
  const [removingFriend, setRemovingFriend] = useState(false);
  const [deletedFriendIds, setDeletedFriendIds] = useState<Record<string, boolean>>({});

  // Project Detail Sheet state
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(initialProjectId ?? null);

  useEffect(() => {
    if (initialSection) {
      setSection(normalizeContactsSection(initialSection));
    }
    if (initialProjectId) {
      setSelectedProjectId(initialProjectId);
    }
  }, [initialSection, initialProjectId, initialTargetNonce]);

  const assistantBotId = snapshot.me.assistantBotId ?? null;
  const [savedProjectId, setSavedProjectId] = useState<string | null>(null);
  const [projectMembersOverrides, setProjectMembersOverrides] = useState<
    Record<string, { memberFriendIds: string[]; botIds: string[] }>
  >({});
  const [syncingProjectMembersId, setSyncingProjectMembersId] = useState<string | null>(null);
  const [syncedProjectMembersId, setSyncedProjectMembersId] = useState<string | null>(null);
  const [groupProjectOverrides, setGroupProjectOverrides] = useState<Record<string, string | null>>({});
  const [linkGroupPickerOpen, setLinkGroupPickerOpen] = useState(false);
  const [pendingKickConfirm, setPendingKickConfirm] = useState<{
    project: Project;
    friendId: string;
    friendName: string;
    groupCount: number;
  } | null>(null);
  const [projectCustomPermsOverrides, setProjectCustomPermsOverrides] = useState<
    Record<string, TeamCustomPermission[]>
  >({});
  const [projectGuardrailsOverrides, setProjectGuardrailsOverrides] = useState<
    Record<string, BotGuardrailRule[]>
  >({});
  const [busyProjGrId, setBusyProjGrId] = useState<string | null>(null);
  const [addingProjGrOpen, setAddingProjGrOpen] = useState(false);
  const [newProjGrName, setNewProjGrName] = useState("");
  const [newProjGrKind, setNewProjGrKind] = useState<"hard_block" | "soft_rule">("soft_rule");
  const [addingTeamPermOpen, setAddingTeamPermOpen] = useState(false);
  const [newTeamPermName, setNewTeamPermName] = useState("");
  const [newTeamPermDesc, setNewTeamPermDesc] = useState("");
  const [newTeamPermPolicy, setNewTeamPermPolicy] = useState<"allow" | "confirm" | "deny">("confirm");
  const [projectPermsExpanded, setProjectPermsExpanded] = useState(false);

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

  const getEffectiveGroupProjectId = (groupId: string, fallback: string | null | undefined) =>
    groupId in groupProjectOverrides ? groupProjectOverrides[groupId] : (fallback ?? null);

  const handleLinkGroupToProject = async (groupId: string, projectId: string | null) => {
    setGroupProjectOverrides((prev) => ({ ...prev, [groupId]: projectId }));
    await api.updateGroupProject(groupId, projectId);
  };

  const handleToggleProjectFriend = (project: Project, friendId: string) => {
    const current = getEffectiveProjectMembers(project);
    const exists = current.memberFriendIds.includes(friendId);
    if (exists) {
      const affectedGroups = snapshot.groups.filter(
        (g) =>
          getEffectiveGroupProjectId(g.id, g.projectId) === project.id &&
          g.memberFriendIds.includes(friendId),
      );
      if (affectedGroups.length > 0) {
        const friend = allFriends.find((f) => f.id === friendId);
        setPendingKickConfirm({
          project,
          friendId,
          friendName: friend?.name ?? "该成员",
          groupCount: affectedGroups.length,
        });
        return;
      }
    }
    const nextFriendIds = exists
      ? current.memberFriendIds.filter((id) => id !== friendId)
      : [...current.memberFriendIds, friendId];
    void persistProjectMembers(project, nextFriendIds, current.botIds);
  };

  const confirmCascadeKickFriend = () => {
    if (!pendingKickConfirm) return;
    const { project, friendId } = pendingKickConfirm;
    setPendingKickConfirm(null);
    const current = getEffectiveProjectMembers(project);
    const nextFriendIds = current.memberFriendIds.filter((id) => id !== friendId);
    void persistProjectMembers(project, nextFriendIds, current.botIds);
  };

  const handleToggleProjectBot = (project: Project, botId: string) => {
    if (assistantBotId && botId === assistantBotId) return;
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
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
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
      status: "offline",
      dmThreadId: snapshot.threads.find((t) => t.kind === "friend_dm")?.id ?? "thread-new",
      addedAt: Date.now(),
    };
    onAddLocalFriend(optimistic);
    try {
      await fetch(`${api.baseUrl}/api/friends`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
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

  const ownBots = useMemo(
    () => snapshot.bots.filter((b) => !b.isRemoteFriendBot),
    [snapshot.bots],
  );

  const visibleGroups = useMemo(
    () => (snapshot.groups ?? []).filter((g) => !g.removedByPeer),
    [snapshot.groups],
  );

  const botById = useMemo(
    () => new Map(snapshot.bots.map((b) => [b.id, b])),
    [snapshot.bots],
  );

  const projectNameById = useMemo(
    () => new Map(snapshot.projects.map((p) => [p.id, p.name])),
    [snapshot.projects],
  );

  const groupedByProject = useMemo(() => {
    const projectIds = new Set(snapshot.projects.map((p) => p.id));
    const groupsByProjectId = new Map<string, typeof visibleGroups>();
    const standaloneGroups: typeof visibleGroups = [];
    for (const g of visibleGroups) {
      const effectiveProjId = getEffectiveGroupProjectId(g.id, g.projectId);
      if (effectiveProjId && projectIds.has(effectiveProjId)) {
        const list = groupsByProjectId.get(effectiveProjId) ?? [];
        list.push(g);
        groupsByProjectId.set(effectiveProjId, list);
      } else {
        standaloneGroups.push(g);
      }
    }
    return { groupsByProjectId, standaloneGroups };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot.projects, visibleGroups, groupProjectOverrides]);

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        flex: 1,
        minHeight: 0,
        background: "var(--m-cool-canvas, var(--m-canvas))",
      }}
    >
      {onBack ? (
        <div className="tp-safe-top" style={{ background: "var(--m-canvas)", position: "relative", zIndex: 20 }}>
          <div
            className="tp-mobile-topbar"
            style={{
              height: 52,
              minHeight: 52,
              padding: "0 14px 0 8px",
            }}
          >
            <div style={{ display: "inline-flex", alignItems: "center", gap: 4, minWidth: 0 }}>
              <button
                type="button"
                onClick={onBack}
                aria-label="返回消息"
                className="tp-tap"
                style={{
                  width: 36,
                  minWidth: 36,
                  height: 36,
                  minHeight: 36,
                  borderRadius: 11,
                  border: "none",
                  background: "transparent",
                  color: "var(--m-ink)",
                }}
              >
                <ChevronLeft size={21} strokeWidth={2} />
              </button>
              <span
                style={{
                  fontSize: 17,
                  fontWeight: 650,
                  letterSpacing: "-0.015em",
                  color: "var(--m-ink)",
                }}
              >
                {t("nav.contacts", "通讯录")}
              </span>
            </div>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
              <button
                type="button"
                onClick={() => setAddFriendOpen(true)}
                className="tp-tap"
                style={{
                  height: 30,
                  minHeight: 30,
                  padding: "0 10px",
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
            </div>
          </div>
        </div>
      ) : (
        <MobileRootHeader
          title={t("nav.contacts", "通讯录")}
          userName={snapshot.me.name}
          p2pOnline={snapshot.me.p2pOnline}
          connectionState={connectionState}
          onPressAvatar={onOpenMe}
          rightAction={
            <button
              type="button"
              onClick={() => setAddFriendOpen(true)}
              className="tp-tap"
              style={{
                height: 30,
                minHeight: 30,
                padding: "0 10px",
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
      )}

      {/* 3 Crisp Top Tabs: 我的机器人 · 项目与群组 · 好友 */}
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
              { id: "bots" as const, label: "我的机器人", count: ownBots.length },
              { id: "groups" as const, label: "项目与群组", count: snapshot.projects.length + visibleGroups.length },
              { id: "friends" as const, label: "好友", count: allFriends.length },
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
        {/* 1. 我的机器人 — Full-Screen Living Shapes Gallery */}
        {section === "bots" && (
          <ContactsBotsSection
            bots={ownBots}
            assistantBotId={assistantBotId}
            projects={snapshot.projects}
            groups={snapshot.groups}
            api={api}
            botPolicyOverrides={botPolicyOverrides}
            onUpdateBotPolicyLocal={onUpdateBotPolicyLocal}
            onOpenThread={onOpenThread}
          />
        )}

        {/* 2. 项目与群组 — Projects grouped with chats + Standalone groups */}
        {section === "groups" && (
          <div
            style={{
              padding: "12px 16px 20px",
              display: "flex",
              flexDirection: "column",
              gap: 12,
              minHeight: "100%",
              background: "var(--m-cool-canvas)",
            }}
          >
            {snapshot.projects.length === 0 && groupedByProject.standaloneGroups.length === 0 ? (
              <div
                style={{
                  padding: "48px 24px",
                  textAlign: "center",
                  fontSize: 13.5,
                  color: "var(--m-ink-3)",
                }}
              >
                暂无项目或群组
              </div>
            ) : (
              <>
                {snapshot.projects.map((proj) => {
                  const members = getEffectiveProjectMembers(proj);
                  const projGroups = groupedByProject.groupsByProjectId.get(proj.id) ?? [];
                  return (
                    <div
                      key={proj.id}
                      style={{
                        borderRadius: 16,
                        border: "0.5px solid rgba(15, 23, 42, 0.08)",
                        background: "var(--m-surface)",
                        overflow: "hidden",
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setProjectPermsExpanded(false);
                          setSelectedProjectId(proj.id);
                        }}
                        className={projGroups.length > 0 ? "tp-hairline-b" : undefined}
                        style={{
                          width: "100%",
                          minHeight: 56,
                          padding: "11px 14px",
                          borderLeft: "none",
                          borderRight: "none",
                          borderTop: "none",
                          borderBottom: projGroups.length > 0 ? undefined : "none",
                          background: "transparent",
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
                            background: "var(--m-cool-canvas)",
                            border: "0.5px solid rgba(15, 23, 42, 0.08)",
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
                              fontWeight: 650,
                              letterSpacing: "-0.01em",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {proj.name}
                          </div>
                          <div className="tp-tabular" style={{ fontSize: 11.5, color: "var(--m-ink-3)", marginTop: 2 }}>
                            {members.memberFriendIds.length + 1} 人 · {members.botIds.length} AI · {projGroups.length} 个群聊
                          </div>
                        </div>
                        <ChevronRight size={15} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
                      </button>

                      {projGroups.map((group, idx) => {
                        const groupBots = group.memberBotIds
                          .map((id) => botById.get(id))
                          .filter((b): b is NonNullable<typeof b> => Boolean(b));
                        return (
                          <button
                            key={group.id}
                            type="button"
                            onClick={() => onOpenThread(group.threadId)}
                            className={idx < projGroups.length - 1 ? "tp-hairline-b" : undefined}
                            style={{
                              width: "100%",
                              minHeight: 50,
                              padding: "8px 14px 8px 24px",
                              border: "none",
                              background: "var(--m-surface)",
                              color: "var(--m-ink)",
                              display: "flex",
                              alignItems: "center",
                              gap: 10,
                              textAlign: "left",
                              cursor: "pointer",
                            }}
                          >
                            <GroupAvatar members={groupBots} size={32} label={group.name} />
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div
                                style={{
                                  fontSize: 13.5,
                                  fontWeight: 550,
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                  whiteSpace: "nowrap",
                                }}
                              >
                                {group.name}
                              </div>
                              <div className="tp-tabular" style={{ fontSize: 11, color: "var(--m-ink-3)", marginTop: 1 }}>
                                {group.memberFriendIds.length + 1} 人 · {group.memberBotIds.length} AI
                              </div>
                            </div>
                            <ChevronRight size={14} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
                          </button>
                        );
                      })}
                    </div>
                  );
                })}

                {groupedByProject.standaloneGroups.length > 0 && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <div style={{ padding: "4px 2px 2px", fontSize: 12, fontWeight: 600, color: "var(--m-ink-3)" }}>
                      独立群组 ({groupedByProject.standaloneGroups.length})
                    </div>
                    <div
                      style={{
                        borderRadius: 16,
                        border: "0.5px solid rgba(15, 23, 42, 0.08)",
                        background: "var(--m-surface)",
                        overflow: "hidden",
                      }}
                    >
                      {groupedByProject.standaloneGroups.map((group, idx) => {
                        const groupBots = group.memberBotIds
                          .map((id) => botById.get(id))
                          .filter((b): b is NonNullable<typeof b> => Boolean(b));
                        return (
                          <button
                            key={group.id}
                            type="button"
                            onClick={() => onOpenThread(group.threadId)}
                            className={idx < groupedByProject.standaloneGroups.length - 1 ? "tp-hairline-b" : undefined}
                            style={{
                              width: "100%",
                              minHeight: 54,
                              padding: "9px 14px",
                              border: "none",
                              background: "transparent",
                              color: "var(--m-ink)",
                              display: "flex",
                              alignItems: "center",
                              gap: 11,
                              textAlign: "left",
                              cursor: "pointer",
                            }}
                          >
                            <GroupAvatar members={groupBots} size={36} label={group.name} />
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div
                                style={{
                                  fontSize: 14.5,
                                  fontWeight: 550,
                                  letterSpacing: "-0.01em",
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                  whiteSpace: "nowrap",
                                }}
                              >
                                {group.name}
                              </div>
                              <div className="tp-tabular" style={{ fontSize: 11.5, color: "var(--m-ink-3)", marginTop: 2 }}>
                                {group.memberFriendIds.length + 1} 人 · {group.memberBotIds.length} AI
                              </div>
                            </div>
                            <ChevronRight size={15} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* 3. 好友 — Clean Friend List → Friend Profile */}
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
                      minHeight: 54,
                      padding: "9px 16px",
                      borderLeft: "none",
                      borderRight: "none",
                      borderTop: "none",
                      background: "var(--m-surface)",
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
                      size={38}
                      online={statusMeta.isOnline}
                    />
                    <div
                      style={{
                        flex: 1,
                        minWidth: 0,
                        display: "flex",
                        flexDirection: "column",
                        gap: 2,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "baseline", gap: 6, minWidth: 0 }}>
                        <span
                          style={{
                            fontSize: 14.5,
                            fontWeight: 550,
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
                      {statusMeta.lastSeenLabel && (
                        <span
                          className="tp-tabular"
                          style={{
                            fontSize: 11,
                            color: "var(--m-ink-3)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {statusMeta.lastSeenLabel}
                        </span>
                      )}
                    </div>
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 5,
                        fontSize: 11.5,
                        fontWeight: 500,
                        color: statusMeta.textColor,
                        flexShrink: 0,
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
                      <span>{statusMeta.label}</span>
                    </span>
                    <ChevronRight size={15} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
                  </button>
                );
              })
            )}
          </div>
        )}
      </div>

      {/* Minimal Friend Profile Sheet */}
      {selectedFriend && (
        <MobileFriendProfileSheet
          friend={selectedFriend}
          api={api}
          groups={snapshot.groups}
          onOpenThread={(tid) => {
            setSelectedFriendId(null);
            onOpenThread(tid);
          }}
          onClose={() => setSelectedFriendId(null)}
        />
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
                    padding: "14px 16px 24px",
                    background: "var(--m-cool-canvas)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 12,
                  }}
                >
                  {/* 1. 项目成员与 AI */}
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: 10,
                      padding: 14,
                      borderRadius: 16,
                      background: "var(--m-surface)",
                      border: "0.5px solid rgba(15, 23, 42, 0.08)",
                    }}
                  >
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

                      {pendingKickConfirm && pendingKickConfirm.project.id === selectedProject.id && (
                        <div
                          style={{
                            marginTop: 6,
                            padding: "10px 12px",
                            borderRadius: 12,
                            border: "0.5px solid rgba(220, 38, 38, 0.3)",
                            background: "rgba(220, 38, 38, 0.06)",
                            display: "flex",
                            flexDirection: "column",
                            gap: 8,
                          }}
                        >
                          <div style={{ fontSize: 12.5, color: "var(--m-ink)", lineHeight: 1.45 }}>
                            移出「{pendingKickConfirm.friendName}」将同时移出本项目的{" "}
                            {pendingKickConfirm.groupCount} 个关联群聊，确认移出？
                          </div>
                          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                            <button
                              type="button"
                              onClick={() => setPendingKickConfirm(null)}
                              className="tp-tap"
                              style={{
                                flex: 1,
                                height: 32,
                                minHeight: 32,
                                borderRadius: 9,
                                border: "0.5px solid var(--m-border)",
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
                              onClick={confirmCascadeKickFriend}
                              className="tp-tap"
                              style={{
                                flex: 1,
                                height: 32,
                                minHeight: 32,
                                borderRadius: 9,
                                border: "none",
                                background: "#DC2626",
                                color: "#FFFFFF",
                                fontSize: 12,
                                fontWeight: 600,
                              }}
                            >
                              确认移出
                            </button>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* AI Bots belonging to this project */}
                    {(() => {
                      const teamBots = snapshot.bots.filter(
                        (bot) =>
                          (!assistantBotId || bot.id !== assistantBotId) &&
                          members.botIds.includes(bot.id),
                      );
                      const teamLocalBots = teamBots.filter((bot) => !bot.isRemoteFriendBot);
                      const teamRemoteBots = teamBots.filter((bot) => bot.isRemoteFriendBot === true);
                      const addableOwnBots = ownBots.filter(
                        (bot) =>
                          (!assistantBotId || bot.id !== assistantBotId) &&
                          !members.botIds.includes(bot.id),
                      );

                      return (
                        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                            <div style={{ fontSize: 11.5, color: "var(--m-ink-3)", fontWeight: 500 }}>
                              项目 AI 成员（{teamBots.length}）
                            </div>
                            {teamBots.length === 0 ? (
                              <div style={{ fontSize: 12, fontWeight: 400, color: "var(--m-ink-3)" }}>
                                当前项目暂无 AI 成员
                              </div>
                            ) : (
                              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                                {teamLocalBots.length > 0 && (
                                  <div style={{ display: "flex", flexWrap: "wrap", gap: 7 }}>
                                    {teamLocalBots.map((bot) => (
                                      <button
                                        key={bot.id}
                                        type="button"
                                        onClick={() => handleToggleProjectBot(selectedProject, bot.id)}
                                        className="tp-tap"
                                        style={{
                                          height: 34,
                                          minHeight: 34,
                                          padding: "0 10px 0 6px",
                                          borderRadius: 999,
                                          border: "1px solid var(--m-capsule-bg)",
                                          background: "var(--m-capsule-bg)",
                                          color: "var(--m-capsule-ink)",
                                          fontSize: 12.5,
                                          fontWeight: 500,
                                          gap: 6,
                                        }}
                                      >
                                        <BotAvatar bot={bot} size={22} staticOnly />
                                        <span>{bot.name}</span>
                                        <Check size={12} strokeWidth={2.2} />
                                      </button>
                                    ))}
                                  </div>
                                )}

                                {teamRemoteBots.length > 0 && (
                                  <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                                    {teamRemoteBots.map((bot) => (
                                      <div
                                        key={bot.id}
                                        style={{
                                          display: "flex",
                                          alignItems: "center",
                                          gap: 8,
                                          padding: "7px 10px",
                                          borderRadius: 12,
                                          border: "0.5px solid rgba(15, 23, 42, 0.08)",
                                          background: "var(--m-surface)",
                                        }}
                                      >
                                        <BotAvatar bot={bot} size={24} staticOnly />
                                        <div style={{ flex: 1, minWidth: 0 }}>
                                          <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                                            <span
                                              style={{
                                                fontSize: 12.5,
                                                fontWeight: 500,
                                                color: "var(--m-ink)",
                                                overflow: "hidden",
                                                textOverflow: "ellipsis",
                                                whiteSpace: "nowrap",
                                              }}
                                            >
                                              {bot.name}
                                            </span>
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
                                              来自 {bot.ownerName || "好友"}
                                            </span>
                                          </div>
                                          {bot.title && (
                                            <div
                                              style={{
                                                fontSize: 11,
                                                fontWeight: 400,
                                                color: "var(--m-ink-3)",
                                                overflow: "hidden",
                                                textOverflow: "ellipsis",
                                                whiteSpace: "nowrap",
                                              }}
                                            >
                                              {bot.title}
                                            </div>
                                          )}
                                        </div>
                                        <span
                                          style={{
                                            fontSize: 10.5,
                                            fontWeight: 400,
                                            color: "var(--m-ink-3)",
                                            flexShrink: 0,
                                          }}
                                        >
                                          只读
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>
                            )}
                          </div>

                          {addableOwnBots.length > 0 && (
                            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                              <div style={{ fontSize: 11, color: "var(--m-ink-3)", fontWeight: 400 }}>
                                添加我的机器人
                              </div>
                              <div style={{ display: "flex", flexWrap: "wrap", gap: 7 }}>
                                {addableOwnBots.map((bot) => (
                                  <button
                                    key={bot.id}
                                    type="button"
                                    onClick={() => handleToggleProjectBot(selectedProject, bot.id)}
                                    className="tp-tap"
                                    style={{
                                      height: 32,
                                      minHeight: 32,
                                      padding: "0 10px 0 6px",
                                      borderRadius: 999,
                                      border: "1px solid var(--m-border)",
                                      background: "var(--m-surface)",
                                      color: "var(--m-ink)",
                                      fontSize: 12,
                                      fontWeight: 400,
                                      gap: 6,
                                    }}
                                  >
                                    <BotAvatar bot={bot} size={20} staticOnly />
                                    <span>{bot.name}</span>
                                  </button>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })()}
                  </div>

                  {/* 1.5 关联群聊 */}
                  {(() => {
                    const linkedGroups = snapshot.groups.filter(
                      (g) => getEffectiveGroupProjectId(g.id, g.projectId) === selectedProject.id,
                    );
                    const linkableGroups = snapshot.groups.filter(
                      (g) => getEffectiveGroupProjectId(g.id, g.projectId) !== selectedProject.id,
                    );
                    return (
                      <div
                        style={{
                          padding: 14,
                          borderRadius: 16,
                          background: "var(--m-surface)",
                          border: "0.5px solid rgba(15, 23, 42, 0.08)",
                          display: "flex",
                          flexDirection: "column",
                          gap: 8,
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                          <span style={{ fontSize: 12.5, fontWeight: 650 }}>
                            关联群聊（{linkedGroups.length}）
                          </span>
                          {linkableGroups.length > 0 && (
                            <button
                              type="button"
                              onClick={() => setLinkGroupPickerOpen((v) => !v)}
                              className="tp-tap"
                              style={{
                                height: 27,
                                minHeight: 27,
                                padding: "0 10px",
                                borderRadius: 999,
                                border: "0.5px solid var(--m-border)",
                                background: linkGroupPickerOpen ? "var(--m-capsule-bg)" : "var(--m-surface)",
                                color: linkGroupPickerOpen ? "var(--m-capsule-ink)" : "var(--m-ink)",
                                fontSize: 11.5,
                                fontWeight: 600,
                                gap: 3,
                              }}
                            >
                              <Plus size={12} />
                              <span>关联已有群聊</span>
                            </button>
                          )}
                        </div>

                        {linkedGroups.length === 0 ? (
                          <div style={{ fontSize: 12, color: "var(--m-ink-3)" }}>
                            暂无关联群聊，可点击右上角关联已有群聊
                          </div>
                        ) : (
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 7 }}>
                            {linkedGroups.map((g) => (
                              <div
                                key={g.id}
                                style={{
                                  display: "inline-flex",
                                  alignItems: "center",
                                  gap: 5,
                                  height: 32,
                                  padding: "0 6px 0 11px",
                                  borderRadius: 999,
                                  border: "0.5px solid var(--m-border)",
                                  background: "var(--m-surface)",
                                  color: "var(--m-ink)",
                                  fontSize: 12.5,
                                  fontWeight: 550,
                                }}
                              >
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSelectedProjectId(null);
                                    onOpenThread(g.threadId);
                                  }}
                                  style={{
                                    border: "none",
                                    background: "transparent",
                                    color: "inherit",
                                    fontSize: "inherit",
                                    fontWeight: "inherit",
                                    padding: 0,
                                    cursor: "pointer",
                                  }}
                                >
                                  {g.name}
                                </button>
                                <button
                                  type="button"
                                  aria-label={`取消关联 ${g.name}`}
                                  onClick={() => void handleLinkGroupToProject(g.id, null)}
                                  className="tp-tap"
                                  style={{
                                    width: 22,
                                    minWidth: 22,
                                    height: 22,
                                    minHeight: 22,
                                    borderRadius: 999,
                                    border: "none",
                                    background: "var(--m-subtle)",
                                    color: "var(--m-ink-3)",
                                  }}
                                >
                                  <X size={11.5} />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}

                        {linkGroupPickerOpen && linkableGroups.length > 0 && (
                          <div
                            style={{
                              borderRadius: 12,
                              border: "0.5px solid rgba(15, 23, 42, 0.08)",
                              background: "var(--m-surface)",
                              padding: 6,
                              display: "flex",
                              flexDirection: "column",
                              gap: 4,
                            }}
                          >
                            {linkableGroups.map((g) => (
                              <button
                                key={g.id}
                                type="button"
                                onClick={() => {
                                  void handleLinkGroupToProject(g.id, selectedProject.id);
                                }}
                                className="tp-tap"
                                style={{
                                  width: "100%",
                                  padding: "7px 10px",
                                  borderRadius: 9,
                                  border: "none",
                                  background: "var(--m-surface)",
                                  color: "var(--m-ink)",
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  gap: 8,
                                  textAlign: "left",
                                  fontSize: 12.5,
                                  fontWeight: 550,
                                }}
                              >
                                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                  {g.name}
                                </span>
                                <span style={{ fontSize: 11, color: "var(--m-ink-3)", flexShrink: 0 }}>
                                  + 关联
                                </span>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })()}

                  {/* 2. 项目共享 .md 规范 */}
                  <div
                    style={{
                      padding: 14,
                      borderRadius: 16,
                      background: "var(--m-surface)",
                      border: "0.5px solid rgba(15, 23, 42, 0.08)",
                    }}
                  >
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

                  {/* 3. 权限与护栏（紧凑内联折叠区，无独立权限 Tab） */}
                  {(() => {
                    const rules =
                      projectGuardrailsOverrides[selectedProject.id] ??
                      selectedProject.guardrailRules ??
                      [];
                    const customPerms =
                      projectCustomPermsOverrides[selectedProject.id] ??
                      selectedProject.customPermissions ??
                      [];
                    const activePolicyCount = PROJECT_POLICY_ITEMS.filter((it) => policy[it.key]).length;
                    const enabledGuardrailCount = rules.filter((r) => r.enabled !== false).length;

                    return (
                      <div
                        style={{
                          borderRadius: 16,
                          background: "var(--m-surface)",
                          border: "0.5px solid rgba(15, 23, 42, 0.08)",
                          overflow: "hidden",
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => setProjectPermsExpanded((v) => !v)}
                          style={{
                            width: "100%",
                            padding: "12px 14px",
                            border: "none",
                            background: "transparent",
                            color: "var(--m-ink)",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 8,
                            cursor: "pointer",
                            textAlign: "left",
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0 }}>
                            <Shield size={14} style={{ color: "var(--m-ink-2)", flexShrink: 0 }} />
                            <span style={{ fontSize: 13, fontWeight: 650 }}>权限与护栏</span>
                            <span
                              className="tp-tabular"
                              style={{
                                fontSize: 11,
                                color: "var(--m-ink-3)",
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                              }}
                            >
                              {activePolicyCount}/{PROJECT_POLICY_ITEMS.length} 项协作 · {enabledGuardrailCount} 条护栏
                              {customPerms.length > 0 ? ` · ${customPerms.length} 自定义` : ""}
                            </span>
                          </div>
                          {projectPermsExpanded ? (
                            <ChevronDown size={14} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
                          ) : (
                            <ChevronRight size={14} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
                          )}
                        </button>

                        {projectPermsExpanded && (
                          <div
                            className="tp-hairline-t"
                            style={{
                              padding: "12px 14px 14px",
                              display: "flex",
                              flexDirection: "column",
                              gap: 14,
                            }}
                          >
                            {/* 3.1 项目共享内容限制 */}
                            <div>
                              <div
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  gap: 6,
                                  fontSize: 12,
                                  fontWeight: 650,
                                  color: "var(--m-ink-2)",
                                  marginBottom: 6,
                                }}
                              >
                                <Lock size={12.5} />
                                <span>项目共享内容限制（对成员自有 Bot 强制生效）</span>
                              </div>
                              <div>
                                {PROJECT_POLICY_ITEMS.map((item, idx) => (
                                  <div
                                    key={item.key}
                                    className={idx > 0 ? "tp-hairline-t" : undefined}
                                    style={{
                                      display: "flex",
                                      alignItems: "center",
                                      justifyContent: "space-between",
                                      gap: 10,
                                      padding: "8px 2px",
                                    }}
                                  >
                                    <span style={{ fontSize: 12.5, color: "var(--m-ink-2)" }}>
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

                  {/* 3.5 项目护栏与工程铁律 (Poteto Guardrails Slim Row UI) */}
                  {(() => {
                    const rules =
                      projectGuardrailsOverrides[selectedProject.id] ??
                      selectedProject.guardrailRules ??
                      [];
                    const hardRules = rules.filter((r) => r.kind !== "soft_rule");
                    const softRules = rules.filter((r) => r.kind === "soft_rule");

                    const handleAddProjGuardrail = async () => {
                      const trimmed = newProjGrName.trim();
                      if (!trimmed) return;
                      const rule: BotGuardrailRule = {
                        id: `pgr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                        name: trimmed,
                        kind: newProjGrKind,
                        scope: "project",
                        enabled: true,
                        policy: "confirm",
                        createdAt: Date.now(),
                      };
                      const next = [...rules, rule];
                      setProjectGuardrailsOverrides((prev) => ({ ...prev, [selectedProject.id]: next }));
                      await api.updateProject(selectedProject.id, { guardrailRules: next });
                      setNewProjGrName("");
                      setAddingProjGrOpen(false);
                    };

                    const handleToggleProjGuardrail = async (ruleId: string, enabled: boolean) => {
                      if (busyProjGrId === ruleId) return;
                      setBusyProjGrId(ruleId);
                      const next = rules.map((r) => (r.id === ruleId ? { ...r, enabled } : r));
                      setProjectGuardrailsOverrides((prev) => ({ ...prev, [selectedProject.id]: next }));
                      try {
                        const res = await api.updateProjectGuardrail(selectedProject.id, ruleId, { enabled });
                        if (!res.ok) {
                          await api.updateProject(selectedProject.id, { guardrailRules: next });
                        }
                      } finally {
                        setBusyProjGrId(null);
                      }
                    };

                    const handleDeleteProjGuardrail = async (ruleId: string) => {
                      if (busyProjGrId === ruleId) return;
                      setBusyProjGrId(ruleId);
                      const next = rules.filter((r) => r.id !== ruleId);
                      setProjectGuardrailsOverrides((prev) => ({ ...prev, [selectedProject.id]: next }));
                      try {
                        const res = await api.deleteProjectGuardrail(selectedProject.id, ruleId);
                        if (!res.ok) {
                          await api.updateProject(selectedProject.id, { guardrailRules: next });
                        }
                      } finally {
                        setBusyProjGrId(null);
                      }
                    };

                    const renderProjRuleRow = (rule: BotGuardrailRule, idx: number) => {
                      const isEnabled = rule.enabled !== false;
                      const isSoft = rule.kind === "soft_rule";
                      const hits = typeof rule.hitCount === "number" && rule.hitCount > 0 ? rule.hitCount : 0;
                      const pillLabel = isSoft
                        ? "软铁律"
                        : rule.policy === "deny"
                          ? "禁止"
                          : rule.policy === "confirm"
                            ? "需确认"
                            : "允许";
                      return (
                        <div
                          key={rule.id}
                          className={idx > 0 ? "tp-hairline-t" : undefined}
                          style={{
                            padding: "9px 2px",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 8,
                            opacity: isEnabled ? 1 : 0.52,
                          }}
                        >
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                              <span style={{ fontSize: 12.5, fontWeight: 550, color: "var(--m-ink)" }}>
                                {rule.name}
                              </span>
                              {hits > 0 && (
                                <span
                                  style={{
                                    fontSize: 10,
                                    fontWeight: 600,
                                    padding: "1px 6px",
                                    borderRadius: 999,
                                    background: "rgba(22,163,74,0.12)",
                                    color: "var(--status-online, #16a34a)",
                                  }}
                                >
                                  已拦截 {hits} 次
                                </span>
                              )}
                            </div>
                          </div>
                          <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                            <span
                              style={{
                                fontSize: 10.5,
                                fontWeight: 550,
                                padding: "2px 7px",
                                borderRadius: 999,
                                background: "var(--m-subtle)",
                                color: "var(--m-ink-2)",
                              }}
                            >
                              {pillLabel}
                            </span>
                            <Switch
                              checked={isEnabled}
                              onChange={(next) => void handleToggleProjGuardrail(rule.id, next)}
                            />
                            <button
                              type="button"
                              aria-label={`删除护栏 ${rule.name}`}
                              onClick={() => void handleDeleteProjGuardrail(rule.id)}
                              className="tp-tap"
                              style={{
                                width: 24,
                                minWidth: 24,
                                height: 24,
                                minHeight: 24,
                                borderRadius: 999,
                                border: "none",
                                background: "transparent",
                                color: "var(--m-ink-3)",
                              }}
                            >
                              <Trash2 size={12.5} />
                            </button>
                          </div>
                        </div>
                      );
                    };

                    return (
                      <div className="tp-hairline-t" style={{ paddingTop: 14 }}>
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 8,
                            marginBottom: 8,
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5, fontWeight: 650 }}>
                            <Shield size={13} />
                            <span>项目护栏与工程铁律（{rules.length}）</span>
                          </div>
                          {!addingProjGrOpen && (
                            <button
                              type="button"
                              onClick={() => setAddingProjGrOpen(true)}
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
                              <span>添加护栏</span>
                            </button>
                          )}
                        </div>

                        {addingProjGrOpen && (
                          <div
                            className="tp-hairline-b"
                            style={{ marginBottom: 8, paddingBottom: 10, display: "flex", flexDirection: "column", gap: 7 }}
                          >
                            <div style={{ display: "inline-flex", padding: 2, borderRadius: 999, background: "var(--m-subtle)", alignSelf: "flex-start" }}>
                              {(
                                [
                                  { id: "soft_rule" as const, label: "工程铁律" },
                                  { id: "hard_block" as const, label: "硬拦截护栏" },
                                ] as const
                              ).map((k) => {
                                const active = newProjGrKind === k.id;
                                return (
                                  <button
                                    key={k.id}
                                    type="button"
                                    onClick={() => setNewProjGrKind(k.id)}
                                    style={{
                                      height: 24,
                                      padding: "0 9px",
                                      borderRadius: 999,
                                      border: "none",
                                      background: active ? "var(--m-surface)" : "transparent",
                                      color: active ? "var(--m-ink)" : "var(--m-ink-3)",
                                      fontSize: 11,
                                      fontWeight: active ? 600 : 450,
                                      cursor: "pointer",
                                    }}
                                  >
                                    {k.label}
                                  </button>
                                );
                              })}
                            </div>
                            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                              <input
                                type="text"
                                value={newProjGrName}
                                onChange={(e) => setNewProjGrName(e.target.value)}
                                placeholder="输入项目护栏或工程铁律…"
                                style={{
                                  flex: 1,
                                  height: 34,
                                  borderRadius: 9,
                                  border: "0.5px solid var(--m-border)",
                                  background: "var(--m-surface)",
                                  color: "var(--m-ink)",
                                  padding: "0 10px",
                                  fontSize: 12.5,
                                  outline: "none",
                                }}
                              />
                              <button
                                type="button"
                                onClick={() => setAddingProjGrOpen(false)}
                                className="tp-tap"
                                style={{
                                  height: 32,
                                  padding: "0 10px",
                                  borderRadius: 999,
                                  border: "0.5px solid var(--m-border)",
                                  background: "transparent",
                                  color: "var(--m-ink-2)",
                                  fontSize: 11.5,
                                }}
                              >
                                取消
                              </button>
                              <button
                                type="button"
                                disabled={!newProjGrName.trim()}
                                onClick={() => void handleAddProjGuardrail()}
                                className="tp-tap"
                                style={{
                                  height: 32,
                                  padding: "0 12px",
                                  borderRadius: 999,
                                  border: "none",
                                  background: newProjGrName.trim() ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                                  color: newProjGrName.trim() ? "var(--m-capsule-ink)" : "var(--m-ink-3)",
                                  fontSize: 11.5,
                                  fontWeight: 600,
                                }}
                              >
                                添加
                              </button>
                            </div>
                          </div>
                        )}

                        {rules.length === 0 ? (
                          <div style={{ fontSize: 12, color: "var(--m-ink-3)", padding: "4px 2px" }}>
                            暂无项目级护栏，可在群聊消息下点「立护栏」或点击右上角添加。
                          </div>
                        ) : (
                          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                            {hardRules.length > 0 && (
                              <div>
                                <div style={{ fontSize: 10.5, fontWeight: 600, color: "var(--m-ink-3)", marginBottom: 2 }}>
                                  硬拦截护栏 · {hardRules.length}
                                </div>
                                {hardRules.map((rule, idx) => renderProjRuleRow(rule, idx))}
                              </div>
                            )}
                            {softRules.length > 0 && (
                              <div className={hardRules.length > 0 ? "tp-hairline-t" : undefined} style={hardRules.length > 0 ? { paddingTop: 8 } : undefined}>
                                <div style={{ fontSize: 10.5, fontWeight: 600, color: "var(--m-ink-3)", marginBottom: 2 }}>
                                  工程铁律 · {softRules.length}/15
                                </div>
                                {softRules.map((rule, idx) => renderProjRuleRow(rule, idx))}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })()}

                  {/* 4. 团队自定义权限 (+ 添加自定义权限) */}
                  {(() => {
                    const customPerms =
                      projectCustomPermsOverrides[selectedProject.id] ??
                      selectedProject.customPermissions ??
                      [];
                    const saveCustomPerms = async (next: TeamCustomPermission[]) => {
                      setProjectCustomPermsOverrides((prev) => ({
                        ...prev,
                        [selectedProject.id]: next,
                      }));
                      await api.updateProject(selectedProject.id, { customPermissions: next });
                    };
                    const handleAddTeamPerm = async () => {
                      const trimmed = newTeamPermName.trim();
                      if (!trimmed) return;
                      const item: TeamCustomPermission = {
                        id: `perm_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                        name: trimmed,
                        ...(newTeamPermDesc.trim() ? { description: newTeamPermDesc.trim() } : {}),
                        defaultPolicy: newTeamPermPolicy,
                        createdAt: Date.now(),
                      };
                      await saveCustomPerms([...customPerms, item]);
                      setNewTeamPermName("");
                      setNewTeamPermDesc("");
                      setNewTeamPermPolicy("confirm");
                      setAddingTeamPermOpen(false);
                    };
                    const policyOptions: ReadonlyArray<{
                      value: "allow" | "confirm" | "deny";
                      label: string;
                    }> = [
                      { value: "allow", label: "允许" },
                      { value: "confirm", label: "需确认" },
                      { value: "deny", label: "禁止" },
                    ];
                    return (
                      <div className="tp-hairline-t" style={{ paddingTop: 14 }}>
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 8,
                            marginBottom: 8,
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5, fontWeight: 650 }}>
                            <Lock size={13} />
                            <span>自定义团队权限（{customPerms.length}）</span>
                          </div>
                          {!addingTeamPermOpen && (
                            <button
                              type="button"
                              onClick={() => setAddingTeamPermOpen(true)}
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

                        {addingTeamPermOpen && (
                          <div
                            style={{
                              marginBottom: 8,
                              padding: 10,
                              borderRadius: 12,
                              border: "0.5px solid rgba(15, 23, 42, 0.08)",
                              background: "var(--m-surface)",
                              display: "flex",
                              flexDirection: "column",
                              gap: 7,
                            }}
                          >
                            <input
                              type="text"
                              value={newTeamPermName}
                              onChange={(e) => setNewTeamPermName(e.target.value)}
                              placeholder="权限名称（如：资金交易、对外发送邮件）"
                              style={{
                                width: "100%",
                                height: 34,
                                borderRadius: 9,
                                border: "0.5px solid var(--m-border)",
                                background: "var(--m-surface)",
                                color: "var(--m-ink)",
                                padding: "0 10px",
                                fontSize: 12.5,
                                outline: "none",
                                boxSizing: "border-box",
                              }}
                            />
                            <input
                              type="text"
                              value={newTeamPermDesc}
                              onChange={(e) => setNewTeamPermDesc(e.target.value)}
                              placeholder="说明或触发边界（可选）"
                              style={{
                                width: "100%",
                                height: 32,
                                borderRadius: 9,
                                border: "0.5px solid var(--m-border)",
                                background: "var(--m-surface)",
                                color: "var(--m-ink)",
                                padding: "0 10px",
                                fontSize: 12,
                                outline: "none",
                                boxSizing: "border-box",
                              }}
                            />
                            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                              <div style={{ display: "inline-flex", padding: 2, borderRadius: 999, background: "var(--m-subtle)" }}>
                                {policyOptions.map((opt) => {
                                  const active = newTeamPermPolicy === opt.value;
                                  return (
                                    <button
                                      key={opt.value}
                                      type="button"
                                      onClick={() => setNewTeamPermPolicy(opt.value)}
                                      style={{
                                        height: 24,
                                        padding: "0 9px",
                                        borderRadius: 999,
                                        border: "none",
                                        background: active ? "var(--m-surface)" : "transparent",
                                        color: active ? "var(--m-ink)" : "var(--m-ink-3)",
                                        fontSize: 11,
                                        fontWeight: active ? 600 : 450,
                                        cursor: "pointer",
                                      }}
                                    >
                                      {opt.label}
                                    </button>
                                  );
                                })}
                              </div>
                              <div style={{ display: "inline-flex", gap: 6 }}>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setAddingTeamPermOpen(false);
                                    setNewTeamPermName("");
                                    setNewTeamPermDesc("");
                                  }}
                                  className="tp-tap"
                                  style={{
                                    height: 28,
                                    minHeight: 28,
                                    padding: "0 10px",
                                    borderRadius: 999,
                                    border: "0.5px solid var(--m-border)",
                                    background: "var(--m-surface)",
                                    color: "var(--m-ink-2)",
                                    fontSize: 11.5,
                                  }}
                                >
                                  取消
                                </button>
                                <button
                                  type="button"
                                  disabled={!newTeamPermName.trim()}
                                  onClick={() => void handleAddTeamPerm()}
                                  className="tp-tap"
                                  style={{
                                    height: 28,
                                    minHeight: 28,
                                    padding: "0 12px",
                                    borderRadius: 999,
                                    border: "none",
                                    background: newTeamPermName.trim() ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                                    color: newTeamPermName.trim() ? "var(--m-capsule-ink)" : "var(--m-ink-3)",
                                    fontSize: 11.5,
                                    fontWeight: 600,
                                  }}
                                >
                                  添加
                                </button>
                              </div>
                            </div>
                          </div>
                        )}

                        {customPerms.length === 0 ? (
                          <div style={{ fontSize: 12, color: "var(--m-ink-3)", padding: "4px 2px" }}>
                            暂无自定义团队权限，可按需添加（如资金交易、发版部署等）
                          </div>
                        ) : (
                          <div>
                            {customPerms.map((perm, idx) => (
                              <div
                                key={perm.id}
                                className={idx > 0 ? "tp-hairline-t" : undefined}
                                style={{
                                  padding: "10px 2px",
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  gap: 8,
                                }}
                              >
                                <div style={{ minWidth: 0, flex: 1 }}>
                                  <div style={{ fontSize: 13, fontWeight: 550, color: "var(--m-ink)" }}>
                                    {perm.name}
                                  </div>
                                  {perm.description && (
                                    <div style={{ fontSize: 11, color: "var(--m-ink-3)", marginTop: 1 }}>
                                      {perm.description}
                                    </div>
                                  )}
                                </div>
                                <div style={{ display: "inline-flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
                                  <div style={{ display: "inline-flex", padding: 2, borderRadius: 999, background: "var(--m-subtle)" }}>
                                    {policyOptions.map((opt) => {
                                      const active = perm.defaultPolicy === opt.value;
                                      return (
                                        <button
                                          key={opt.value}
                                          type="button"
                                          onClick={() =>
                                            void saveCustomPerms(
                                              customPerms.map((p) =>
                                                p.id === perm.id ? { ...p, defaultPolicy: opt.value } : p,
                                              ),
                                            )
                                          }
                                          style={{
                                            height: 23,
                                            padding: "0 7px",
                                            borderRadius: 999,
                                            border: "none",
                                            background: active ? "var(--m-surface)" : "transparent",
                                            color: active ? "var(--m-ink)" : "var(--m-ink-3)",
                                            fontSize: 10.5,
                                            fontWeight: active ? 600 : 450,
                                            cursor: "pointer",
                                          }}
                                        >
                                          {opt.label}
                                        </button>
                                      );
                                    })}
                                  </div>
                                  <button
                                    type="button"
                                    aria-label={`删除 ${perm.name}`}
                                    onClick={() =>
                                      void saveCustomPerms(customPerms.filter((p) => p.id !== perm.id))
                                    }
                                    className="tp-tap"
                                    style={{
                                      width: 24,
                                      minWidth: 24,
                                      height: 24,
                                      minHeight: 24,
                                      borderRadius: 999,
                                      border: "none",
                                      background: "transparent",
                                      color: "var(--m-ink-3)",
                                    }}
                                  >
                                    <Trash2 size={12.5} />
                                  </button>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })()}
                          </div>
                        )}
                      </div>
                    );
                  })()}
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
