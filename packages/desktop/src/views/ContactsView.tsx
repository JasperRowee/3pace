import type { Bot, Group } from "@3pace/shared";
import { BotAvatar, Button, PersonAvatar, cn } from "@3pace/ui";
import {
  ArrowUpRight,
  Bot as BotIcon,
  FolderKanban,
  Hash,
  MessageSquare,
  Plus,
  Search,
  Trash2,
  UserMinus,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { EmptyState } from "../components/Page.tsx";
import { ProjectLogo } from "../components/ProjectLogo.tsx";
import { QuickCreateModal, type QuickCreateMode } from "../components/QuickCreateModal.tsx";
import { desktopApi, normalizeNodeId } from "../lib/api.ts";
import { useAppState } from "../state/AppStateContext.tsx";
import { BotInspector } from "./contacts/BotInspector.tsx";
import { isBotAllowedInProject, isExclusiveBot, resolveBotAffiliation } from "./contacts/botAffiliation.ts";
import { FriendInspector, ProjectInspector } from "./contacts/ProjectAndFriendInspector.tsx";

type DirectorySection = "projects" | "groups" | "bots" | "friends";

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
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const isYesterday =
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate();
  if (isYesterday) return `昨天 ${hhmm}`;
  return `${d.getMonth() + 1}月${d.getDate()}日 ${hhmm}`;
}

export function ContactsView() {
  const { snapshot, openThread, updateGroup, updateProject, refreshSnapshot } = useAppState();
  const [section, setSection] = useState<DirectorySection>("projects");
  const [selectedId, setSelectedId] = useState<string>("");
  const [query, setQuery] = useState("");
  const [createMode, setCreateMode] = useState<QuickCreateMode | null>(null);
  const [groupInviteFriendsOpen, setGroupInviteFriendsOpen] = useState(false);
  const [groupAddBotsOpen, setGroupAddBotsOpen] = useState(false);
  const [confirmGroupDanger, setConfirmGroupDanger] = useState(false);
  const [groupDangerBusy, setGroupDangerBusy] = useState(false);
  const [groupActionError, setGroupActionError] = useState<string | null>(null);

  useEffect(() => {
    setGroupInviteFriendsOpen(false);
    setGroupAddBotsOpen(false);
    setConfirmGroupDanger(false);
    setGroupDangerBusy(false);
    setGroupActionError(null);
  }, [selectedId, section]);

  useEffect(() => {
    const consumeFocus = (projectId?: string | null) => {
      const target = projectId || window.sessionStorage.getItem("3pace.contacts.focusProjectId");
      if (!target) return;
      window.sessionStorage.removeItem("3pace.contacts.focusProjectId");
      setSection("projects");
      setSelectedId(target);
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

  const projectsById = useMemo(
    () => new Map(snapshot.projects.map((p) => [p.id, p])),
    [snapshot.projects],
  );
  const friendsById = useMemo(
    () => new Map(snapshot.friends.map((f) => [f.id, f])),
    [snapshot.friends],
  );
  const botsById = useMemo(
    () => new Map(snapshot.bots.map((b) => [b.id, b])),
    [snapshot.bots],
  );

  // Strictly locally owned bots ONLY — remote friends' bots never clutter personal Contacts -> Bots
  const ownBots = useMemo(
    () => snapshot.bots.filter((b) => !b.isRemoteFriendBot),
    [snapshot.bots],
  );

  const filteredProjects = snapshot.projects.filter(
    (p) => !q || (p.name ?? "").toLowerCase().includes(q) || (p.description ?? "").toLowerCase().includes(q),
  );

  const filteredGroups = snapshot.groups.filter((g) => {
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
  });

  const filteredBots = ownBots.filter((b) => {
    if (!q) return true;
    const aff = resolveBotAffiliation(b, snapshot.projects, snapshot.groups);
    return (
      (b.name ?? "").toLowerCase().includes(q) ||
      (b.title ?? "").toLowerCase().includes(q) ||
      (b.model ?? "").toLowerCase().includes(q) ||
      (b.engine ?? "").toLowerCase().includes(q) ||
      aff.badgeLabel.toLowerCase().includes(q) ||
      aff.joinedGroups.some((g) => (g.name ?? "").toLowerCase().includes(q))
    );
  });
  const residentBots = filteredBots.filter((b) => !isExclusiveBot(b));
  const exclusiveBots = filteredBots.filter((b) => isExclusiveBot(b));
  const orderedBots = [...residentBots, ...exclusiveBots];

  const filteredFriends = snapshot.friends.filter(
    (f) =>
      !q ||
      (f.name ?? "").toLowerCase().includes(q) ||
      (f.note ?? "").toLowerCase().includes(q) ||
      (f.irohNodeId ?? "").toLowerCase().includes(q),
  );

  const activeProject =
    snapshot.projects.find((p) => p.id === selectedId) ?? filteredProjects[0] ?? snapshot.projects[0];
  const activeGroup =
    snapshot.groups.find((g) => g.id === selectedId) ?? filteredGroups[0] ?? snapshot.groups[0];
  const activeBot = ownBots.find((b) => b.id === selectedId) ?? orderedBots[0] ?? ownBots[0];
  const activeFriend =
    snapshot.friends.find((f) => f.id === selectedId) ?? filteredFriends[0] ?? snapshot.friends[0];

  const renderBotRow = (b: Bot) => {
    const roleLabel = b.id === snapshot.me.assistantBotId ? "我的助理" : b.title || "AI 成员";
    const aff = resolveBotAffiliation(b, snapshot.projects, snapshot.groups);
    return (
      <div
        key={b.id}
        role="button"
        tabIndex={0}
        onClick={() => setSelectedId(b.id)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setSelectedId(b.id);
          }
        }}
        className={cn("tp-list-item group", b.id === activeBot?.id && "tp-is-active")}
      >
        <BotAvatar bot={b} size={36} />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="truncate" style={{ fontSize: 13.5, fontWeight: 500 }}>
              {b.name}
            </span>
            {aff.isExclusive ? (
              <span
                className="shrink-0 truncate rounded-full px-1.5 py-0.5"
                style={{
                  maxWidth: 96,
                  fontSize: 10,
                  fontWeight: 500,
                  background: "color-mix(in srgb, var(--status-online) 12%, transparent)",
                  color: "var(--status-online)",
                }}
              >
                {aff.compactLabel}
              </span>
            ) : null}
          </span>
          <span className="mt-0.5 block truncate" style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-tertiary)" }}>
            {aff.isExclusive ? `${roleLabel} · ${b.model}` : `${aff.compactLabel} · ${roleLabel}`}
          </span>
        </span>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            openThread(b.dmThreadId);
          }}
          className="tp-press shrink-0 rounded-full px-2.5 py-1 opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100"
          style={{
            background: "var(--bg-elevated)",
            border: "0.5px solid var(--edge-hairline)",
            fontSize: 11,
            fontWeight: 500,
            color: "var(--ink-primary)",
          }}
          title={`给 ${b.name} 发私聊消息`}
        >
          发消息
        </button>
      </div>
    );
  };

  const renderGroupRow = (g: Group) => {
    const team = g.projectId ? projectsById.get(g.projectId) ?? null : null;
    const humanCount = 1 + (g.memberFriendIds?.length ?? 0);
    const botCount = (g.memberBotIds ?? []).length;
    const totalMembers = humanCount + botCount;

    return (
      <div
        key={g.id}
        role="button"
        tabIndex={0}
        onClick={() => setSelectedId(g.id)}
        onDoubleClick={() => openThread(g.threadId)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setSelectedId(g.id);
          }
        }}
        className={cn("tp-list-item group", g.id === activeGroup?.id && "tp-is-active")}
      >
        <span
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px]"
          style={{
            background: "var(--bg-elevated)",
            border: "0.5px solid var(--edge-hairline)",
            color: "var(--ink-secondary)",
          }}
        >
          <Hash size={15} strokeWidth={1.8} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="truncate" style={{ fontSize: 13.5, fontWeight: 500 }}>
              {g.name}
            </span>
            {team ? (
              <span
                className="shrink-0 truncate rounded-full px-1.5 py-0.5"
                style={{
                  maxWidth: 88,
                  fontSize: 10,
                  fontWeight: 400,
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                  color: "var(--ink-secondary)",
                }}
              >
                {team.name}
              </span>
            ) : null}
          </span>
          <span className="tp-tabular mt-0.5 block truncate" style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-tertiary)" }}>
            {totalMembers} 位成员 · {humanCount} 人 · {botCount} 机器人
          </span>
        </span>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            openThread(g.threadId);
          }}
          className="tp-press shrink-0 rounded-full px-2.5 py-1 opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100"
          style={{
            background: "var(--bg-elevated)",
            border: "0.5px solid var(--edge-hairline)",
            fontSize: 11,
            fontWeight: 500,
            color: "var(--ink-primary)",
          }}
          title={`进入群聊「${g.name}」`}
        >
          进入
        </button>
      </div>
    );
  };

  const createMeta: Record<DirectorySection, { label: string; mode: QuickCreateMode }> = {
    projects: { label: "新建团队", mode: "project" },
    groups: { label: "新建群聊", mode: "group" },
    bots: { label: "新建机器人", mode: "bot" },
    friends: { label: "添加好友", mode: "friend" },
  };

  const currentCreate = createMeta[section];
  const hasAny =
    section === "projects"
      ? snapshot.projects.length > 0
      : section === "groups"
        ? snapshot.groups.length > 0
        : section === "bots"
          ? ownBots.length > 0
          : snapshot.friends.length > 0;

  return (
    <div className="flex h-full w-full overflow-hidden" style={{ background: "var(--bg-canvas)" }}>
      {/* Left 272px Directory Pane */}
      <aside
        className="flex h-full w-[272px] shrink-0 flex-col select-none"
        style={{ background: "var(--bg-panel)", borderRight: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="app-drag-region shrink-0 px-4 pt-6 pb-2.5">
          <div className="flex items-center justify-between gap-2">
            <h1 className="tp-title" style={{ fontSize: 20, fontWeight: 500 }}>
              通讯录
            </h1>
            <div className="app-no-drag flex items-center gap-1">
              <Button
                size="xs"
                variant="secondary"
                onClick={() => setCreateMode(currentCreate.mode)}
                title={currentCreate.label}
              >
                <Plus size={13} strokeWidth={1.8} />
                {currentCreate.label}
              </Button>
            </div>
          </div>

          {/* Instant Search Input */}
          <div
            className="app-no-drag mt-3.5 flex h-[32px] items-center gap-2 rounded-full px-3"
            style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
          >
            <Search size={13} style={{ color: "var(--ink-tertiary)", flexShrink: 0 }} />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索团队、群聊、机器人或好友…"
              className="min-w-0 flex-1 bg-transparent outline-none"
              style={{ fontSize: 12.5, color: "var(--ink-primary)" }}
            />
            {query ? (
              <button
                type="button"
                aria-label="清空搜索"
                onClick={() => setQuery("")}
                className="flex h-4 w-4 items-center justify-center rounded-full hover:bg-[var(--bg-hover)]"
                style={{ color: "var(--ink-muted)" }}
              >
                <X size={11} />
              </button>
            ) : null}
          </div>

          {/* Clean Underline Tabs */}
          <div
            className="app-no-drag mt-3 flex items-center justify-between px-0.5"
            style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
          >
            {(
              [
                ["projects", `团队 (${snapshot.projects.length})`],
                ["groups", `群聊 (${snapshot.groups.length})`],
                ["bots", `机器人 (${ownBots.length})`],
                ["friends", `好友 (${snapshot.friends.length})`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => {
                  setSection(key);
                  setSelectedId("");
                }}
                className={cn("tp-tab tp-tabular", section === key && "tp-is-active")}
                style={{ fontSize: 12, fontWeight: section === key ? 500 : 400 }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Directory Rows */}
        <div className="flex flex-1 flex-col gap-0.5 overflow-y-auto px-2.5 pb-3">
          {section === "projects" ? (
            filteredProjects.length > 0 ? (
              filteredProjects.map((p) => {
                const exclusiveCount = snapshot.bots.filter((b) => b.exclusiveProjectId === p.id).length;
                const residentSet = new Set<string>([...(p.botIds ?? []), ...(p.memberBotIds ?? [])]);
                const residentCount = snapshot.bots.filter(
                  (b) => !b.exclusiveProjectId && residentSet.has(b.id),
                ).length;
                const summaryParts: string[] = [];
                if (exclusiveCount > 0) summaryParts.push(`${exclusiveCount} 专属`);
                if (residentCount > 0) summaryParts.push(`${residentCount} 常驻`);
                const fallbackMeta = summaryParts.length > 0 ? summaryParts.join(" · ") : "暂无成员机器人";

                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setSelectedId(p.id)}
                    className={cn("tp-list-item", p.id === activeProject?.id && "tp-is-active")}
                  >
                    <ProjectLogo project={p} size={36} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate" style={{ fontSize: 13.5, fontWeight: 500 }}>
                        {p.name}
                      </span>
                      <span className="mt-0.5 block truncate" style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                        {p.description || fallbackMeta}
                      </span>
                    </span>
                  </button>
                );
              })
            ) : (
              <div className="px-3 py-8 text-center" style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                {q ? "没有匹配的团队" : "暂无团队"}
              </div>
            )
          ) : null}

          {section === "groups" ? (
            filteredGroups.length > 0 ? (
              filteredGroups.map(renderGroupRow)
            ) : (
              <div className="px-3 py-8 text-center" style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                {q ? "没有匹配的群聊" : "暂无群聊"}
              </div>
            )
          ) : null}

          {section === "bots" ? (
            orderedBots.length > 0 ? (
              residentBots.length > 0 && exclusiveBots.length > 0 ? (
                <>
                  <div
                    className="tp-tabular px-2.5 pt-1.5 pb-1"
                    style={{ fontSize: 11, fontWeight: 500, color: "var(--ink-tertiary)" }}
                  >
                    全局常驻 ({residentBots.length})
                  </div>
                  {residentBots.map(renderBotRow)}
                  <div
                    className="tp-tabular mt-2 px-2.5 pt-2 pb-1"
                    style={{
                      fontSize: 11,
                      fontWeight: 500,
                      color: "var(--ink-tertiary)",
                      borderTop: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    团队专属 ({exclusiveBots.length})
                  </div>
                  {exclusiveBots.map(renderBotRow)}
                </>
              ) : (
                orderedBots.map(renderBotRow)
              )
            ) : (
              <div className="px-3 py-8 text-center" style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                {q ? "没有匹配的机器人" : "暂无本地机器人"}
              </div>
            )
          ) : null}

          {section === "friends" ? (
            filteredFriends.length > 0 ? (
              filteredFriends.map((f) => {
                const status = f.status ?? "offline";
                const isOnline = status === "online";
                const isOffline = status === "offline";
                const lastSeen = isOffline ? formatFriendLastSeen(f.lastSeenAt) : null;
                const statusLabel = isOnline
                  ? "在线"
                  : isOffline
                    ? lastSeen
                      ? `离线 · 最后在线 ${lastSeen}`
                      : "离线"
                    : status === "pending_in"
                      ? "待确认"
                      : "等待验证";
                const dotColor = isOnline
                  ? "var(--status-online)"
                  : isOffline
                    ? "var(--ink-muted)"
                    : "var(--status-warning)";

                return (
                  <div
                    key={f.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => setSelectedId(f.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setSelectedId(f.id);
                      }
                    }}
                    className={cn("tp-list-item group", f.id === activeFriend?.id && "tp-is-active")}
                  >
                    <span className="relative inline-flex shrink-0">
                      <PersonAvatar name={f.name} avatarUrl={f.avatarUrl} size={36} online={false} />
                      <span
                        title={statusLabel}
                        style={{
                          position: "absolute",
                          right: -1,
                          bottom: -1,
                          width: 9,
                          height: 9,
                          borderRadius: "50%",
                          background: dotColor,
                          border: "2px solid var(--bg-panel)",
                        }}
                      />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate" style={{ fontSize: 13.5, fontWeight: 500 }}>
                        {f.name}
                      </span>
                      <span
                        className="mt-0.5 flex items-center gap-1.5 truncate"
                        style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-tertiary)" }}
                      >
                        <span
                          className="h-1.5 w-1.5 shrink-0 rounded-full"
                          style={{ background: dotColor }}
                        />
                        <span className="tp-tabular truncate">
                          {statusLabel}
                          {f.note ? ` · ${f.note}` : ""}
                        </span>
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        openThread(f.dmThreadId);
                      }}
                      className="tp-press shrink-0 rounded-full px-2.5 py-1 opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100"
                      style={{
                        background: "var(--bg-elevated)",
                        border: "0.5px solid var(--edge-hairline)",
                        fontSize: 11,
                        fontWeight: 500,
                        color: "var(--ink-primary)",
                      }}
                      title={`给 ${f.name} 发消息`}
                    >
                      <MessageSquare size={11} className="mr-1 inline" />
                      发消息
                    </button>
                  </div>
                );
              })
            ) : (
              <div className="px-3 py-8 text-center" style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                {q ? "没有匹配的好友" : "暂无好友"}
              </div>
            )
          ) : null}
        </div>
      </aside>

      {/* Calm Centered Detail Inspector */}
      <section className="flex-1 overflow-y-auto px-8 pt-7 pb-12" style={{ background: "var(--bg-canvas)" }}>
        {!hasAny ? (
          <EmptyState
            icon={
              section === "projects" ? (
                <FolderKanban size={24} strokeWidth={1.6} />
              ) : section === "groups" ? (
                <Hash size={24} strokeWidth={1.6} />
              ) : section === "bots" ? (
                <BotIcon size={24} strokeWidth={1.6} />
              ) : (
                <Users size={24} strokeWidth={1.6} />
              )
            }
            title={
              section === "projects"
                ? "还没有团队"
                : section === "groups"
                  ? "还没有群聊"
                  : section === "bots"
                    ? "还没有本地机器人"
                    : "还没有好友"
            }
            body={
              section === "projects"
                ? "团队把相关的群聊、常驻机器人和一份共享 3pace.md 规范放在一起，团队内的每个群都会自动继承这套上下文。"
                : section === "groups"
                  ? "新建一个群聊，拉入好友与 AI 成员，在同一会话中协作推进任务。"
                  : section === "bots"
                    ? "创建一个专属你的 AI 成员，配置模型、本机权限护栏与双层记忆。"
                    : "好友之间通过 Iroh 点对点直连，不经过中心化服务器。拿到对方的节点名片即可添加。"
            }
            action={
              <Button variant="primary" onClick={() => setCreateMode(currentCreate.mode)}>
                <Plus size={14} /> {currentCreate.label}
              </Button>
            }
          />
        ) : null}

        {section === "projects" && activeProject ? (
          <ProjectInspector
            project={activeProject}
            onInspectBot={(botId) => {
              if (!ownBots.some((b) => b.id === botId)) return;
              setSection("bots");
              setSelectedId(botId);
            }}
          />
        ) : null}

        {section === "groups" && activeGroup ? (() => {
          const linkedTeam = activeGroup.projectId ? projectsById.get(activeGroup.projectId) ?? null : null;
          const groupFriends = (activeGroup.memberFriendIds ?? [])
            .map((id) => friendsById.get(id))
            .filter((f): f is NonNullable<typeof f> => Boolean(f));
          const groupBots = (activeGroup.memberBotIds ?? [])
            .map((id) => botsById.get(id))
            .filter((b): b is Bot => Boolean(b));
          const totalMembers = 1 + groupFriends.length + groupBots.length;

          const normMeNode = normalizeNodeId(snapshot.me.irohNodeId);
          const teamRoles = linkedTeam?.permissions?.memberRoles ?? {};
          const resolvedTeamRole = linkedTeam
            ? (() => {
                for (const key of ["me", snapshot.me.id, snapshot.me.irohNodeId]) {
                  if (key && teamRoles[key]) return teamRoles[key];
                }
                if (normMeNode) {
                  for (const [k, role] of Object.entries(teamRoles)) {
                    if (normalizeNodeId(k) === normMeNode) return role;
                  }
                }
                const normTeamOwner = normalizeNodeId(linkedTeam.ownerNodeId);
                return !normTeamOwner || (normMeNode && normTeamOwner === normMeNode) ? "owner" : "member";
              })()
            : null;
          const normGroupOwner = normalizeNodeId(activeGroup.ownerNodeId);
          const isGroupOwner = linkedTeam
            ? resolvedTeamRole === "owner"
            : !normGroupOwner || !normMeNode || normGroupOwner === normMeNode;
          const canInviteFriends =
            !linkedTeam || resolvedTeamRole === "owner" || resolvedTeamRole === "admin";

          const invitableFriends = snapshot.friends.filter(
            (f) =>
              f.status !== "pending_in" &&
              f.status !== "pending_out" &&
              !(activeGroup.memberFriendIds ?? []).includes(f.id),
          );
          const addableBots = ownBots.filter(
            (b) =>
              !(activeGroup.memberBotIds ?? []).includes(b.id) &&
              isBotAllowedInProject(b, activeGroup.projectId ?? null),
          );

          const handleInviteGroupFriend = async (friendId: string) => {
            setGroupActionError(null);
            if (
              linkedTeam &&
              canInviteFriends &&
              !(linkedTeam.memberFriendIds ?? []).includes(friendId)
            ) {
              await updateProject(linkedTeam.id, {
                memberFriendIds: Array.from(new Set([...(linkedTeam.memberFriendIds ?? []), friendId])),
              });
            }
            await updateGroup(activeGroup.id, {
              memberFriendIds: Array.from(new Set([...(activeGroup.memberFriendIds ?? []), friendId])),
            });
          };

          const handleAddGroupBot = async (botId: string) => {
            setGroupActionError(null);
            await updateGroup(activeGroup.id, {
              memberBotIds: Array.from(new Set([...(activeGroup.memberBotIds ?? []), botId])),
            });
          };

          const handleGroupDangerAction = async () => {
            if (groupDangerBusy) return;
            setGroupDangerBusy(true);
            setGroupActionError(null);
            try {
              if (isGroupOwner) {
                const ok = await desktopApi.deleteGroup(activeGroup.id);
                if (!ok) {
                  setGroupActionError("解散群聊失败，请确认权限或稍后重试");
                  return;
                }
              } else {
                const res = await desktopApi.leaveGroup(activeGroup.id);
                if (!res.ok) {
                  setGroupActionError(res.error || "退出群聊失败，请稍后重试");
                  return;
                }
              }
              setConfirmGroupDanger(false);
              setSelectedId("");
              await refreshSnapshot();
            } catch {
              setGroupActionError(isGroupOwner ? "解散群聊失败，请检查网络连接" : "退出群聊失败，请检查网络连接");
            } finally {
              setGroupDangerBusy(false);
            }
          };

          return (
            <div className="mx-auto flex w-full max-w-[760px] flex-col gap-5">
              <div
                className="flex flex-col gap-4 rounded-[16px] p-5"
                style={{ background: "var(--bg-card)", border: "0.5px solid var(--edge-hairline)" }}
              >
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="flex min-w-0 items-center gap-3.5">
                    <span
                      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[12px]"
                      style={{
                        background: "var(--bg-elevated)",
                        border: "0.5px solid var(--edge-hairline)",
                        color: "var(--ink-secondary)",
                      }}
                    >
                      <Hash size={18} strokeWidth={1.8} />
                    </span>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2
                          className="truncate"
                          style={{ fontSize: 18, fontWeight: 500, letterSpacing: "-0.015em", margin: 0 }}
                        >
                          {activeGroup.name}
                        </h2>
                        {linkedTeam ? (
                          <button
                            type="button"
                            onClick={() => {
                              setSection("projects");
                              setSelectedId(linkedTeam.id);
                            }}
                            className="tp-press inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 transition-colors hover:bg-[var(--bg-hover)]"
                            style={{
                              background: "var(--bg-subtle)",
                              border: "0.5px solid var(--edge-hairline)",
                              fontSize: 11,
                              fontWeight: 400,
                              color: "var(--ink-secondary)",
                            }}
                          >
                            <span>{linkedTeam.name}</span>
                            <ArrowUpRight size={10.5} />
                          </button>
                        ) : null}
                      </div>
                      <p
                        className="tp-tabular mt-1"
                        style={{ fontSize: 12.5, fontWeight: 400, color: "var(--ink-tertiary)", margin: 0 }}
                      >
                        共 {totalMembers} 位成员 · {1 + groupFriends.length} 位人类成员 · {groupBots.length} 个机器人
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {confirmGroupDanger ? (
                      <>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={groupDangerBusy}
                          onClick={() => {
                            setConfirmGroupDanger(false);
                            setGroupActionError(null);
                          }}
                        >
                          取消
                        </Button>
                        <Button
                          size="sm"
                          variant="danger"
                          disabled={groupDangerBusy}
                          onClick={() => void handleGroupDangerAction()}
                        >
                          <Trash2 size={13} />
                          <span>
                            {groupDangerBusy
                              ? isGroupOwner
                                ? "解散中…"
                                : "退出中…"
                              : isGroupOwner
                                ? "确认解散"
                                : "确认退出"}
                          </span>
                        </Button>
                      </>
                    ) : (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setGroupActionError(null);
                          setConfirmGroupDanger(true);
                        }}
                      >
                        <Trash2 size={13} />
                        <span>{isGroupOwner ? "解散群聊" : "退出群聊"}</span>
                      </Button>
                    )}
                    <Button size="sm" variant="primary" onClick={() => openThread(activeGroup.threadId)}>
                      <MessageSquare size={13} />
                      <span>进入群聊</span>
                    </Button>
                  </div>
                </div>

                {groupActionError ? (
                  <div
                    className="rounded-[10px] px-3 py-2 text-[12px]"
                    style={{
                      background: "color-mix(in srgb, var(--status-danger, #ef4444) 8%, transparent)",
                      border: "0.5px solid color-mix(in srgb, var(--status-danger, #ef4444) 24%, transparent)",
                      color: "var(--status-danger, #ef4444)",
                    }}
                  >
                    {groupActionError}
                  </div>
                ) : null}
              </div>

              <div
                className="flex flex-col gap-4 rounded-[16px] p-5"
                style={{ background: "var(--bg-card)", border: "0.5px solid var(--edge-hairline)" }}
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <div style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                      群成员 ({1 + groupFriends.length})
                    </div>
                    {canInviteFriends ? (
                      <Button
                        size="xs"
                        variant="secondary"
                        onClick={() => setGroupInviteFriendsOpen((v) => !v)}
                      >
                        <UserPlus size={11.5} />
                        <span>{groupInviteFriendsOpen ? "收起邀请" : "+ 邀请好友"}</span>
                      </Button>
                    ) : null}
                  </div>

                  {groupInviteFriendsOpen && canInviteFriends ? (
                    <div
                      className="mt-2.5 flex flex-col gap-2 rounded-[12px] p-3"
                      style={{
                        background: "var(--bg-elevated)",
                        border: "0.5px dashed var(--edge-strong)",
                      }}
                    >
                      {invitableFriends.length === 0 ? (
                        <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                          暂无可邀请的其他好友
                        </div>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {invitableFriends.map((fr) => (
                            <button
                              key={fr.id}
                              type="button"
                              onClick={() => void handleInviteGroupFriend(fr.id)}
                              className="tp-press inline-flex cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] transition-colors hover:bg-[var(--bg-hover)]"
                              style={{
                                background: "var(--bg-card)",
                                border: "0.5px solid var(--edge-hairline)",
                                color: "var(--ink-primary)",
                              }}
                            >
                              <PersonAvatar name={fr.name} avatarUrl={fr.avatarUrl} size={18} />
                              <span>{fr.name}</span>
                              <Plus size={11} style={{ color: "var(--ink-tertiary)" }} />
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  ) : null}

                  <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <div
                      className="flex items-center gap-2.5 rounded-[12px] px-3 py-2"
                      style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
                    >
                      <PersonAvatar name={snapshot.me.name || "我"} avatarUrl={snapshot.me.avatarUrl} size={28} />
                      <div className="min-w-0">
                        <div className="truncate" style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}>
                          {snapshot.me.name || "我"}
                        </div>
                        <div style={{ fontSize: 11, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                          {isGroupOwner ? "我 · 群主" : "我"}
                        </div>
                      </div>
                    </div>
                    {groupFriends.map((fr) => (
                      <div
                        key={fr.id}
                        className="flex items-center justify-between gap-2.5 rounded-[12px] px-3 py-2"
                        style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <PersonAvatar name={fr.name} avatarUrl={fr.avatarUrl} size={28} />
                          <div className="min-w-0">
                            <div className="truncate" style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}>
                              {fr.name}
                            </div>
                            <div className="truncate" style={{ fontSize: 11, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                              {fr.note || "协作好友"}
                            </div>
                          </div>
                        </div>
                        {isGroupOwner ? (
                          <button
                            type="button"
                            aria-label={`移出 ${fr.name}`}
                            title="移出群聊"
                            onClick={() =>
                              void updateGroup(activeGroup.id, {
                                memberFriendIds: (activeGroup.memberFriendIds ?? []).filter((id) => id !== fr.id),
                              })
                            }
                            className="tp-icon-btn tp-icon-btn-sm shrink-0"
                          >
                            <UserMinus size={12.5} />
                          </button>
                        ) : null}
                      </div>
                    ))}
                  </div>
                </div>

                <div className="pt-3" style={{ borderTop: "0.5px solid var(--edge-hairline)" }}>
                  <div className="flex items-center justify-between gap-2">
                    <div style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                      群内机器人 ({groupBots.length})
                    </div>
                    <Button
                      size="xs"
                      variant="secondary"
                      onClick={() => setGroupAddBotsOpen((v) => !v)}
                    >
                      <Plus size={11.5} />
                      <span>{groupAddBotsOpen ? "收起添加" : "+ 添加机器人"}</span>
                    </Button>
                  </div>

                  {groupAddBotsOpen ? (
                    <div
                      className="mt-2.5 flex flex-col gap-2 rounded-[12px] p-3"
                      style={{
                        background: "var(--bg-elevated)",
                        border: "0.5px dashed var(--edge-strong)",
                      }}
                    >
                      {addableBots.length === 0 ? (
                        <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                          所有可用的本机机器人均已在该群聊中
                        </div>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {addableBots.map((b) => (
                            <button
                              key={b.id}
                              type="button"
                              onClick={() => void handleAddGroupBot(b.id)}
                              className="tp-press inline-flex cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] transition-colors hover:bg-[var(--bg-hover)]"
                              style={{
                                background: "var(--bg-card)",
                                border: "0.5px solid var(--edge-hairline)",
                                color: "var(--ink-primary)",
                              }}
                            >
                              <BotAvatar bot={b} size={18} staticOnly />
                              <span>{b.name}</span>
                              <Plus size={11} style={{ color: "var(--ink-tertiary)" }} />
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  ) : null}

                  {groupBots.length === 0 ? (
                    <div className="mt-2" style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-muted)" }}>
                      暂无机器人成员
                    </div>
                  ) : (
                    <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {groupBots.map((bot) => {
                        const isRemote = Boolean(bot.isRemoteFriendBot);
                        const canRemoveBot = !isRemote || isGroupOwner;
                        return (
                          <div
                            key={bot.id}
                            className="flex items-center justify-between gap-2.5 rounded-[12px] px-3 py-2"
                            style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              <BotAvatar bot={bot} size={28} />
                              <div className="min-w-0">
                                <div className="truncate" style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}>
                                  {bot.name}
                                </div>
                                <div className="truncate" style={{ fontSize: 11, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                                  {bot.title || bot.model}
                                </div>
                              </div>
                            </div>
                            <div className="flex shrink-0 items-center gap-1">
                              {isRemote ? (
                                <span
                                  className="shrink-0 rounded-full px-2 py-0.5"
                                  style={{
                                    fontSize: 10.5,
                                    fontWeight: 400,
                                    background: "var(--bg-subtle)",
                                    border: "0.5px solid var(--edge-hairline)",
                                    color: "var(--ink-tertiary)",
                                  }}
                                >
                                  来自 {bot.ownerName || "好友"} · 只读
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSection("bots");
                                    setSelectedId(bot.id);
                                  }}
                                  className="tp-press shrink-0 rounded-full px-2.5 py-0.5 transition-colors hover:bg-[var(--bg-hover)]"
                                  style={{
                                    fontSize: 11,
                                    fontWeight: 400,
                                    color: "var(--ink-secondary)",
                                    border: "0.5px solid var(--edge-hairline)",
                                  }}
                                >
                                  查看
                                </button>
                              )}
                              {canRemoveBot ? (
                                <button
                                  type="button"
                                  aria-label={`移出 ${bot.name}`}
                                  title="移出群聊"
                                  onClick={() =>
                                    void updateGroup(activeGroup.id, {
                                      memberBotIds: (activeGroup.memberBotIds ?? []).filter((id) => id !== bot.id),
                                    })
                                  }
                                  className="tp-icon-btn tp-icon-btn-sm shrink-0"
                                >
                                  <UserMinus size={12.5} />
                                </button>
                              ) : null}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })() : null}

        {section === "bots" && activeBot ? <BotInspector bot={activeBot} onDeleted={() => setSelectedId("")} /> : null}
        {section === "friends" && activeFriend ? (
          <FriendInspector
            friend={activeFriend}
            onOpenAdd={() => setCreateMode("friend")}
            onDeleted={() => setSelectedId("")}
          />
        ) : null}
      </section>

      <QuickCreateModal mode={createMode} onClose={() => setCreateMode(null)} />
    </div>
  );
}
