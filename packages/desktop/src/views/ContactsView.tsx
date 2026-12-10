import type { Bot, Friend, Group, Project } from "@3pace/shared";
import { BotAvatar, GroupAvatar, Modal, PersonAvatar } from "@3pace/ui";
import {
  Bot as BotIcon,
  FolderInput,
  FolderKanban,
  FolderMinus,
  Hash,
  MessageSquare,
  Plus,
  Search,
  Settings2,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { openProfileModal } from "../components/ProfileModal.tsx";
import { ProjectLogo } from "../components/ProjectLogo.tsx";
import { QuickCreateModal, type QuickCreateMode } from "../components/QuickCreateModal.tsx";
import { desktopApi } from "../lib/api.ts";
import { useAppState } from "../state/AppStateContext.tsx";
import { openBotProfile } from "./contacts/BotProfileModal.tsx";
import {
  FriendInspector,
  GroupManagementModal,
  ProjectInspector,
} from "./contacts/ProjectAndFriendInspector.tsx";

type ContactsTab = "bots" | "projects" | "friends";

function formatFriendLastSeen(ts?: number | null): string | null {
  if (!ts || !Number.isFinite(ts) || ts <= 0) return null;
  const now = new Date();
  const diffMs = Math.max(0, now.getTime() - ts);
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return "刚刚";
  if (mins < 60) return `${mins}分钟前`;
  const d = new Date(ts);
  const hhmm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) return hhmm;
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

export function ContactsView() {
  const { snapshot, openThread, refreshSnapshot } = useAppState();
  const [activeTab, setActiveTab] = useState<ContactsTab>("bots");
  const [query, setQuery] = useState("");
  const [createMode, setCreateMode] = useState<QuickCreateMode | null>(null);
  const [highlightedProjectId, setHighlightedProjectId] = useState<string | null>(null);
  const [inspectedProjectId, setInspectedProjectId] = useState<string | null>(null);
  const [inspectedFriendId, setInspectedFriendId] = useState<string | null>(null);
  const [managedGroupId, setManagedGroupId] = useState<string | null>(null);
  const [assignProjectGroupId, setAssignProjectGroupId] = useState<string | null>(null);
  const [groupActionBusyId, setGroupActionBusyId] = useState<string | null>(null);
  const assignPopoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!assignProjectGroupId) return;
    const onPointerDown = (e: MouseEvent) => {
      if (assignPopoverRef.current?.contains(e.target as Node | null)) return;
      setAssignProjectGroupId(null);
    };
    window.addEventListener("mousedown", onPointerDown);
    return () => window.removeEventListener("mousedown", onPointerDown);
  }, [assignProjectGroupId]);

  useEffect(() => {
    const consumeFocus = (projectId?: string | null) => {
      const target = projectId || window.sessionStorage.getItem("3pace.contacts.focusProjectId");
      if (!target) return;
      window.sessionStorage.removeItem("3pace.contacts.focusProjectId");
      setActiveTab("projects");
      setHighlightedProjectId(target);
      window.setTimeout(
        () => setHighlightedProjectId((cur) => (cur === target ? null : cur)),
        2400,
      );
    };
    consumeFocus();
    const onFocusProject = (e: Event) => {
      const detail = (e as CustomEvent<{ projectId?: string } | undefined>).detail;
      consumeFocus(detail?.projectId);
    };
    window.addEventListener("3pace:focus-project", onFocusProject);
    return () => window.removeEventListener("3pace:focus-project", onFocusProject);
  }, []);

  const q = query.trim().toLowerCase();

  const botsById = useMemo(
    () => new Map(snapshot.bots.map((b) => [b.id, b])),
    [snapshot.bots],
  );
  const friendsById = useMemo(
    () => new Map(snapshot.friends.map((f) => [f.id, f])),
    [snapshot.friends],
  );
  const projectsById = useMemo(
    () => new Map(snapshot.projects.map((p) => [p.id, p])),
    [snapshot.projects],
  );

  const ownBots = useMemo(() => {
    const list = snapshot.bots.filter((b) => !b.isRemoteFriendBot);
    // Put Personal Assistant first
    return [...list].sort((a, b) => {
      const aIsAssistant = a.id === snapshot.me.assistantBotId ? 1 : 0;
      const bIsAssistant = b.id === snapshot.me.assistantBotId ? 1 : 0;
      return bIsAssistant - aIsAssistant;
    });
  }, [snapshot.bots, snapshot.me.assistantBotId]);

  const filteredBots = useMemo(
    () =>
      ownBots.filter(
        (b) =>
          !q ||
          (b.name ?? "").toLowerCase().includes(q) ||
          (b.title ?? "").toLowerCase().includes(q) ||
          (b.model ?? "").toLowerCase().includes(q),
      ),
    [ownBots, q],
  );

  const filteredProjects = useMemo(
    () =>
      snapshot.projects.filter(
        (p) =>
          !q ||
          (p.name ?? "").toLowerCase().includes(q) ||
          (p.description ?? "").toLowerCase().includes(q),
      ),
    [snapshot.projects, q],
  );

  const filteredGroups = useMemo(
    () =>
      snapshot.groups.filter((g) => {
        if (!q) return true;
        const projectName = g.projectId ? (projectsById.get(g.projectId)?.name ?? "") : "";
        const memberNames = [
          ...(g.memberFriendIds ?? []).map((id) => friendsById.get(id)?.name ?? ""),
          ...(g.memberBotIds ?? []).map((id) => botsById.get(id)?.name ?? ""),
        ];
        return (
          (g.name ?? "").toLowerCase().includes(q) ||
          projectName.toLowerCase().includes(q) ||
          memberNames.some((n) => n.toLowerCase().includes(q))
        );
      }),
    [snapshot.groups, projectsById, friendsById, botsById, q],
  );

  const filteredFriends = useMemo(
    () =>
      snapshot.friends.filter(
        (f) =>
          !q ||
          (f.name ?? "").toLowerCase().includes(q) ||
          (f.note ?? "").toLowerCase().includes(q) ||
          (f.irohNodeId ?? "").toLowerCase().includes(q),
      ),
    [snapshot.friends, q],
  );

  const groupsByProjectId = useMemo(() => {
    const map = new Map<string, Group[]>();
    for (const g of filteredGroups) {
      if (!g.projectId) continue;
      const list = map.get(g.projectId) ?? [];
      list.push(g);
      map.set(g.projectId, list);
    }
    return map;
  }, [filteredGroups]);

  const standaloneGroups = useMemo(
    () => filteredGroups.filter((g) => !g.projectId || !projectsById.has(g.projectId)),
    [filteredGroups, projectsById],
  );

  const tabs: Array<{ id: ContactsTab; label: string; count: number; Icon: typeof BotIcon }> = [
    { id: "bots", label: "我的机器人", count: ownBots.length, Icon: BotIcon },
    {
      id: "projects",
      label: "项目与群组",
      count: snapshot.projects.length + snapshot.groups.length,
      Icon: FolderKanban,
    },
    { id: "friends", label: "好友", count: snapshot.friends.length, Icon: Users },
  ];

  const inspectedProject = useMemo(
    () => (inspectedProjectId ? snapshot.projects.find((p) => p.id === inspectedProjectId) ?? null : null),
    [inspectedProjectId, snapshot.projects],
  );

  const inspectedFriend = useMemo(
    () => (inspectedFriendId ? snapshot.friends.find((f) => f.id === inspectedFriendId) ?? null : null),
    [inspectedFriendId, snapshot.friends],
  );

  const handleGroupProjectChange = async (groupId: string, targetProjectId: string | null) => {
    if (groupActionBusyId) return;
    setGroupActionBusyId(groupId);
    try {
      await desktopApi.updateGroupProject(groupId, targetProjectId);
      await refreshSnapshot();
      setAssignProjectGroupId(null);
    } finally {
      setGroupActionBusyId(null);
    }
  };

  const renderGroupCard = (g: Group, compact = false) => {
    const members = (g.memberBotIds ?? [])
      .map((id) => botsById.get(id))
      .filter((b): b is Bot => Boolean(b));
    const totalMembers = 1 + (g.memberFriendIds?.length ?? 0) + (g.memberBotIds?.length ?? 0);
    const hasLinkedProject = Boolean(g.projectId && projectsById.has(g.projectId));
    const isBusy = groupActionBusyId === g.id;
    const pickerOpen = assignProjectGroupId === g.id;

    return (
      <div
        key={g.id}
        role="button"
        tabIndex={0}
        onClick={() => openThread(g.threadId)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            openThread(g.threadId);
          }
        }}
        className="tp-press group relative flex w-full cursor-pointer items-center gap-3 rounded-[14px] px-3.5 py-3 text-left transition-all hover:bg-[var(--bg-hover)]"
        style={{
          background: compact ? "var(--bg-elevated)" : "var(--bg-elevated)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        {members.length > 0 ? (
          <GroupAvatar members={members} size={compact ? 36 : 40} label={g.name} />
        ) : (
          <span
            className="flex shrink-0 items-center justify-center rounded-[12px]"
            style={{
              width: compact ? 36 : 40,
              height: compact ? 36 : 40,
              background: "var(--bg-subtle)",
              color: "var(--ink-secondary)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <Hash size={16} strokeWidth={1.75} />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <div className="truncate" style={{ fontSize: 13.5, fontWeight: 550, color: "var(--ink-primary)" }}>
            {g.name}
          </div>
          <div className="tp-tabular mt-0.5 truncate" style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
            {totalMembers} 位成员
          </div>
        </div>
        <div
          className="flex shrink-0 items-center gap-1"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            title="管理群聊"
            onClick={() => setManagedGroupId(g.id)}
            className="tp-press inline-flex cursor-pointer items-center gap-1 rounded-full px-2 py-1 text-[11px] font-medium opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100 hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
            style={{
              background: "var(--bg-elevated)",
              color: "var(--ink-secondary)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <Settings2 size={11.5} />
            <span>管理群聊</span>
          </button>
          {hasLinkedProject ? (
            <button
              type="button"
              disabled={isBusy}
              title="将此群聊移出当前项目"
              onClick={() => void handleGroupProjectChange(g.id, null)}
              className="tp-press inline-flex cursor-pointer items-center gap-1 rounded-full px-2 py-1 text-[11px] font-medium opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100 hover:text-[var(--status-danger)]"
              style={{
                background: "var(--bg-subtle)",
                color: "var(--ink-secondary)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              <FolderMinus size={11.5} />
              <span>{isBusy ? "处理中…" : "移出项目"}</span>
            </button>
          ) : snapshot.projects.length > 0 ? (
            <div className="relative" ref={pickerOpen ? assignPopoverRef : undefined}>
              <button
                type="button"
                disabled={isBusy}
                title="将此群聊加入项目"
                onClick={() => setAssignProjectGroupId((cur) => (cur === g.id ? null : g.id))}
                className="tp-press inline-flex cursor-pointer items-center gap-1 rounded-full px-2 py-1 text-[11px] font-medium opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100"
                style={{
                  background: "var(--bg-subtle)",
                  color: "var(--ink-secondary)",
                  border: "0.5px solid var(--edge-hairline)",
                  opacity: pickerOpen ? 1 : undefined,
                }}
              >
                <FolderInput size={11.5} />
                <span>{isBusy ? "处理中…" : "加入项目"}</span>
              </button>
              {pickerOpen ? (
                <div
                  className="absolute right-0 bottom-full z-30 mb-1.5 w-[200px] rounded-[12px] p-1.5"
                  style={{
                    background: "var(--bg-elevated)",
                    border: "0.5px solid var(--edge-strong)",
                    boxShadow: "var(--shadow-popover)",
                  }}
                >
                  <div
                    className="px-2 py-1"
                    style={{ fontSize: 11, fontWeight: 550, color: "var(--ink-tertiary)" }}
                  >
                    选择要加入的项目
                  </div>
                  <div className="flex max-h-[180px] flex-col gap-0.5 overflow-y-auto">
                    {snapshot.projects.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleGroupProjectChange(g.id, p.id)}
                        className="flex w-full cursor-pointer items-center gap-2 rounded-[8px] border-0 bg-transparent px-2 py-1.5 text-left text-[12px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                      >
                        <FolderKanban size={12} className="shrink-0 text-[var(--ink-tertiary)]" />
                        <span className="truncate">{p.name}</span>
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    );
  };

  const renderProjectBlock = (project: Project) => {
    const teamGroups = groupsByProjectId.get(project.id) ?? [];
    const isHighlighted = highlightedProjectId === project.id;

    const teamBotIds = new Set<string>([...(project.botIds ?? []), ...(project.memberBotIds ?? [])]);
    const projectBots = snapshot.bots.filter(
      (b) => teamBotIds.has(b.id) || b.exclusiveProjectId === project.id,
    );
    const projectFriends = snapshot.friends.filter((f) =>
      (project.memberFriendIds ?? []).includes(f.id),
    );
    const totalPeopleAndBots = 1 + projectFriends.length + projectBots.length;

    const previewFriends = projectFriends.slice(0, 3);
    const previewBots = projectBots.slice(0, Math.max(0, 5 - previewFriends.length));
    const shownCount = previewFriends.length + previewBots.length;
    const overflowCount = Math.max(0, projectFriends.length + projectBots.length - shownCount);

    return (
      <div
        key={project.id}
        className="flex flex-col gap-3 rounded-[16px] p-4"
        style={{
          background: "var(--bg-elevated)",
          border: isHighlighted
            ? "1.5px solid var(--ink-primary)"
            : "0.5px solid var(--edge-hairline)",
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setInspectedProjectId(project.id)}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 border-0 bg-transparent p-0 text-left outline-none"
          >
            <ProjectLogo project={project} size={38} />
            <div className="min-w-0 flex-1">
              <div className="truncate" style={{ fontSize: 14.5, fontWeight: 600, color: "var(--ink-primary)" }}>
                {project.name}
              </div>
              <div className="mt-0.5 truncate" style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
                {project.description
                  ? project.description
                  : `${totalPeopleAndBots} 位成员（${projectFriends.length + 1} 人 · ${projectBots.length} 机器人）`}
              </div>
            </div>
          </button>

          <div className="flex shrink-0 items-center gap-2.5">
            {/* Member avatar stack (friends + bots) */}
            {(previewFriends.length > 0 || previewBots.length > 0) ? (
              <button
                type="button"
                onClick={() => setInspectedProjectId(project.id)}
                title={`共 ${totalPeopleAndBots} 位成员，点击查看与管理`}
                className="flex cursor-pointer items-center border-0 bg-transparent p-0 outline-none"
              >
                <div className="flex items-center -space-x-1.5">
                  {previewFriends.map((fr) => (
                    <span
                      key={fr.id}
                      className="inline-flex rounded-full ring-2 ring-[var(--bg-elevated)]"
                      title={fr.name}
                    >
                      <PersonAvatar name={fr.name} avatarUrl={fr.avatarUrl} size={24} />
                    </span>
                  ))}
                  {previewBots.map((b) => (
                    <span
                      key={b.id}
                      className="inline-flex rounded-full ring-2 ring-[var(--bg-elevated)]"
                      title={b.name}
                    >
                      <BotAvatar bot={b} size={24} title={null} />
                    </span>
                  ))}
                  {overflowCount > 0 ? (
                    <span
                      className="tp-tabular inline-flex h-6 min-w-6 items-center justify-center rounded-full px-1 text-[10px] font-medium ring-2 ring-[var(--bg-elevated)]"
                      style={{
                        background: "var(--bg-subtle)",
                        color: "var(--ink-secondary)",
                      }}
                    >
                      +{overflowCount}
                    </span>
                  ) : null}
                </div>
              </button>
            ) : null}

            <span
              className="tp-tabular shrink-0 rounded-full px-2.5 py-0.5"
              style={{
                fontSize: 11.5,
                color: "var(--ink-secondary)",
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              {teamGroups.length} 个群聊
            </span>

            <button
              type="button"
              onClick={() => setInspectedProjectId(project.id)}
              className="tp-btn tp-btn-secondary tp-btn-xs inline-flex items-center gap-1"
            >
              <Settings2 size={12} />
              <span>管理项目</span>
            </button>
          </div>
        </div>

        {teamGroups.length > 0 ? (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {teamGroups.map((g) => renderGroupCard(g, true))}
          </div>
        ) : (
          <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>该项目下暂无关联群聊</div>
        )}
      </div>
    );
  };

  const renderFriendCard = (f: Friend) => {
    const isOnline = f.status === "online";
    const lastSeen = !isOnline ? formatFriendLastSeen(f.lastSeenAt) : null;
    const rawVersion = (f as { appVersion?: string | null }).appVersion?.trim() || null;
    const versionBadge = rawVersion ? (rawVersion.startsWith("v") ? rawVersion : `v${rawVersion}`) : null;
    const subLabel = isOnline
      ? "在线"
      : f.status === "pending_in"
        ? "待确认"
        : f.status === "pending_out"
          ? "等待验证"
          : lastSeen
            ? `离线 · ${lastSeen}`
            : "离线";

    return (
      <div
        key={f.id}
        role="button"
        tabIndex={0}
        onClick={() => openProfileModal({ mode: "friend", friendId: f.id })}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            openProfileModal({ mode: "friend", friendId: f.id });
          }
        }}
        className="tp-press group flex cursor-pointer items-center gap-3 rounded-[14px] px-3.5 py-3 transition-colors hover:bg-[var(--bg-hover)]"
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        <PersonAvatar name={f.name} avatarUrl={f.avatarUrl} size={40} online={isOnline} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate" style={{ fontSize: 14, fontWeight: 550, color: "var(--ink-primary)" }}>
              {f.name}
            </span>
            {versionBadge ? (
              <span
                className="tp-tabular shrink-0 rounded-full px-1.5 py-0.5"
                style={{
                  fontSize: 10,
                  fontWeight: 500,
                  lineHeight: 1.1,
                  background: "var(--bg-subtle)",
                  color: "var(--ink-tertiary)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
                title={`3pace 客户端版本 ${versionBadge}`}
              >
                {versionBadge}
              </span>
            ) : null}
          </div>
          <div className="tp-tabular mt-0.5 truncate" style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
            {subLabel}
            {f.note ? ` · ${f.note}` : ""}
          </div>
        </div>
        <div
          className="flex shrink-0 items-center gap-1.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100"
          onClick={(e) => e.stopPropagation()}
        >
          {f.dmThreadId ? (
            <button
              type="button"
              onClick={() => openThread(f.dmThreadId)}
              className="tp-btn tp-btn-secondary tp-btn-xs shrink-0"
              title={`给 ${f.name} 发消息`}
            >
              发消息
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => setInspectedFriendId(f.id)}
            className="tp-btn tp-btn-ghost tp-btn-xs shrink-0"
            title={`管理好友 ${f.name}`}
          >
            管理
          </button>
        </div>
      </div>
    );
  };

  return (
    <div
      className="flex h-full w-full flex-col overflow-hidden"
      style={{ background: "var(--bg-canvas)" }}
    >
      {/* Header with 3 top-level tabs, search, and quick-create */}
      <header
        className="app-drag-region shrink-0 px-8 pt-6 pb-4"
        style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="mx-auto flex w-full max-w-[1120px] flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1
                className="tp-title m-0"
                style={{ fontSize: 21, fontWeight: 600, letterSpacing: "-0.02em", color: "var(--ink-primary)" }}
              >
                通讯录
              </h1>
            </div>

            <div className="app-no-drag flex flex-wrap items-center gap-2">
              <div
                className="flex h-[32px] w-[210px] items-center gap-1.5 rounded-full px-3"
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <Search size={13.5} style={{ color: "var(--ink-muted)" }} className="shrink-0" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索机器人、群组或好友…"
                  className="min-w-0 flex-1 bg-transparent outline-none"
                  style={{ fontSize: 12.5, color: "var(--ink-primary)" }}
                />
                {query ? (
                  <button
                    type="button"
                    onClick={() => setQuery("")}
                    className="inline-flex cursor-pointer items-center justify-center border-0 bg-transparent p-0 text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                  >
                    <X size={12.5} />
                  </button>
                ) : null}
              </div>

              {activeTab === "bots" ? (
                <button
                  type="button"
                  onClick={() => setCreateMode("bot")}
                  className="tp-btn tp-btn-primary tp-btn-sm"
                >
                  <Plus size={14} />
                  <span>新建机器人</span>
                </button>
              ) : activeTab === "projects" ? (
                <>
                  <button
                    type="button"
                    onClick={() => setCreateMode("project")}
                    className="tp-btn tp-btn-secondary tp-btn-sm"
                  >
                    <Plus size={14} />
                    <span>新建项目</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setCreateMode("group")}
                    className="tp-btn tp-btn-primary tp-btn-sm"
                  >
                    <Plus size={14} />
                    <span>新建群聊</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setCreateMode("friend")}
                  className="tp-btn tp-btn-primary tp-btn-sm"
                >
                  <UserPlus size={14} />
                  <span>添加好友</span>
                </button>
              )}
            </div>
          </div>

          {/* 3 crisp top-level tabs */}
          <div className="app-no-drag flex flex-wrap items-center gap-1.5">
            {tabs.map((tab) => {
              const active = activeTab === tab.id;
              const TabIcon = tab.Icon;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className="tp-press inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3.5 py-1.5 transition-colors"
                  style={{
                    fontSize: 12.5,
                    fontWeight: active ? 550 : 450,
                    background: active ? "var(--ink-primary)" : "var(--bg-elevated)",
                    color: active ? "var(--bg-canvas)" : "var(--ink-secondary)",
                    border: active
                      ? "0.5px solid var(--ink-primary)"
                      : "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <TabIcon size={13.5} strokeWidth={1.7} />
                  <span>{tab.label}</span>
                  <span className="tp-tabular" style={{ fontSize: 11, opacity: active ? 0.85 : 0.65 }}>
                    {tab.count}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </header>

      {/* Main Content */}
      <div className="flex-1 overflow-y-auto px-8 py-6">
        <div className="mx-auto w-full max-w-[1120px]">
          {activeTab === "bots" ? (
            filteredBots.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-20 text-center">
                <BotIcon size={32} strokeWidth={1.5} style={{ color: "var(--ink-muted)" }} />
                <div className="mt-3" style={{ fontSize: 14.5, fontWeight: 550, color: "var(--ink-primary)" }}>
                  {q ? "没有匹配的机器人" : "还没有创建机器人"}
                </div>
                <div className="mt-1" style={{ fontSize: 12.5, color: "var(--ink-tertiary)" }}>
                  点击右上角「新建机器人」打造你的专属 AI 伙伴。
                </div>
              </div>
            ) : (
              /* Full-screen Living Shapes gallery */
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
                {filteredBots.map((bot) => {
                  const isAssistant = bot.id === snapshot.me.assistantBotId;
                  const subtitle = bot.model || bot.title || (isAssistant ? "个人助理" : "AI 成员");
                  return (
                    <div
                      key={bot.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => openBotProfile(bot.id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          openBotProfile(bot.id);
                        }
                      }}
                      className="tp-press group relative flex cursor-pointer flex-col items-center rounded-[20px] px-4 pt-7 pb-5 text-center transition-all duration-150 hover:-translate-y-0.5 hover:shadow-[var(--shadow-sm)]"
                      style={{
                        background: "var(--bg-elevated)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      {isAssistant ? (
                        <span
                          className="absolute top-3 left-3 rounded-full px-2 py-0.5"
                          style={{
                            fontSize: 10,
                            fontWeight: 550,
                            background: "var(--bg-subtle)",
                            color: "var(--ink-secondary)",
                            border: "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          助理
                        </span>
                      ) : null}

                      {bot.dmThreadId ? (
                        <button
                          type="button"
                          title={`给 ${bot.name} 发消息`}
                          onClick={(e) => {
                            e.stopPropagation();
                            openThread(bot.dmThreadId);
                          }}
                          className="tp-press absolute top-3 right-3 inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100"
                          style={{
                            background: "var(--bg-subtle)",
                            border: "0.5px solid var(--edge-hairline)",
                            color: "var(--ink-secondary)",
                          }}
                        >
                          <MessageSquare size={12.5} />
                        </button>
                      ) : null}

                      <div className="my-1 transition-transform duration-200 group-hover:scale-[1.04]">
                        <BotAvatar bot={bot} size={88} />
                      </div>

                      <div
                        className="mt-4 w-full truncate"
                        style={{
                          fontSize: 14.5,
                          fontWeight: 600,
                          letterSpacing: "-0.01em",
                          color: "var(--ink-primary)",
                        }}
                      >
                        {bot.name}
                      </div>
                      <div
                        className="mt-1 w-full truncate"
                        style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}
                        title={subtitle}
                      >
                        {subtitle}
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          ) : activeTab === "projects" ? (
            filteredProjects.length === 0 && standaloneGroups.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-20 text-center">
                <FolderKanban size={32} strokeWidth={1.5} style={{ color: "var(--ink-muted)" }} />
                <div className="mt-3" style={{ fontSize: 14.5, fontWeight: 550, color: "var(--ink-primary)" }}>
                  {q ? "没有匹配的项目或群组" : "还没有项目或群聊"}
                </div>
                <div className="mt-1" style={{ fontSize: 12.5, color: "var(--ink-tertiary)" }}>
                  新建项目或群聊，与好友和机器人协同工作。
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-6">
                {filteredProjects.length > 0 ? (
                  <section className="flex flex-col gap-3">
                    <div
                      className="flex items-center justify-between"
                      style={{ fontSize: 12, fontWeight: 550, color: "var(--ink-tertiary)" }}
                    >
                      <span>项目（{filteredProjects.length}）</span>
                    </div>
                    <div className="flex flex-col gap-3">
                      {filteredProjects.map(renderProjectBlock)}
                    </div>
                  </section>
                ) : null}

                {standaloneGroups.length > 0 ? (
                  <section className="flex flex-col gap-3">
                    <div
                      className="flex items-center justify-between"
                      style={{ fontSize: 12, fontWeight: 550, color: "var(--ink-tertiary)" }}
                    >
                      <span>独立群聊（{standaloneGroups.length}）</span>
                    </div>
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                      {standaloneGroups.map((g) => renderGroupCard(g, false))}
                    </div>
                  </section>
                ) : null}
              </div>
            )
          ) : filteredFriends.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-20 text-center">
              <Users size={32} strokeWidth={1.5} style={{ color: "var(--ink-muted)" }} />
              <div className="mt-3" style={{ fontSize: 14.5, fontWeight: 550, color: "var(--ink-primary)" }}>
                {q ? "没有匹配的好友" : "还没有添加好友"}
              </div>
              <div className="mt-1" style={{ fontSize: 12.5, color: "var(--ink-tertiary)" }}>
                点击右上角「添加好友」通过节点 ID 建立点对点连接。
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {filteredFriends.map(renderFriendCard)}
            </div>
          )}
        </div>
      </div>

      <QuickCreateModal mode={createMode} onClose={() => setCreateMode(null)} />

      <Modal
        open={Boolean(inspectedProject)}
        onClose={() => setInspectedProjectId(null)}
        title={inspectedProject ? `管理项目 · ${inspectedProject.name}` : "管理项目"}
        widthClass="max-w-[780px]"
      >
        {inspectedProject ? (
          <ProjectInspector
            project={inspectedProject}
            onInspectBot={(botId) => openBotProfile(botId)}
            onManageGroup={(groupId) => setManagedGroupId(groupId)}
            onDeleted={() => setInspectedProjectId(null)}
          />
        ) : null}
      </Modal>

      <GroupManagementModal
        open={Boolean(managedGroupId)}
        groupId={managedGroupId}
        onClose={() => setManagedGroupId(null)}
        onInspectBot={(botId) => openBotProfile(botId)}
      />

      <Modal
        open={Boolean(inspectedFriend)}
        onClose={() => setInspectedFriendId(null)}
        title={inspectedFriend ? `管理好友 · ${inspectedFriend.name}` : "管理好友"}
        widthClass="max-w-[640px]"
      >
        {inspectedFriend ? (
          <FriendInspector
            friend={inspectedFriend}
            onOpenAdd={() => {
              setInspectedFriendId(null);
              setCreateMode("friend");
            }}
            onDeleted={() => setInspectedFriendId(null)}
          />
        ) : null}
      </Modal>
    </div>
  );
}
