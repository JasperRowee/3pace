import type { Bot, Friend, Group, Project } from "@3pace/shared";
import { BotAvatar, GroupAvatar, PersonAvatar } from "@3pace/ui";
import {
  Bot as BotIcon,
  FolderKanban,
  Hash,
  MessageSquare,
  Plus,
  Search,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { openProfileModal } from "../components/ProfileModal.tsx";
import { ProjectLogo } from "../components/ProjectLogo.tsx";
import { QuickCreateModal, type QuickCreateMode } from "../components/QuickCreateModal.tsx";
import { useAppState } from "../state/AppStateContext.tsx";
import { openBotProfile } from "./contacts/BotProfileModal.tsx";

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
  const { snapshot, openThread } = useAppState();
  const [query, setQuery] = useState("");
  const [createMode, setCreateMode] = useState<QuickCreateMode | null>(null);
  const [highlightedProjectId, setHighlightedProjectId] = useState<string | null>(null);

  useEffect(() => {
    const consumeFocus = (projectId?: string | null) => {
      const target = projectId || window.sessionStorage.getItem("3pace.contacts.focusProjectId");
      if (!target) return;
      window.sessionStorage.removeItem("3pace.contacts.focusProjectId");
      setHighlightedProjectId(target);
      window.setTimeout(() => setHighlightedProjectId((cur) => (cur === target ? null : cur)), 2400);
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

  const ownBots = useMemo(
    () => snapshot.bots.filter((b) => !b.isRemoteFriendBot),
    [snapshot.bots],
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

  const renderGroupCard = (g: Group, compact = false) => {
    const members = (g.memberBotIds ?? [])
      .map((id) => botsById.get(id))
      .filter((b): b is Bot => Boolean(b));
    const totalMembers = 1 + (g.memberFriendIds?.length ?? 0) + (g.memberBotIds?.length ?? 0);

    return (
      <button
        key={g.id}
        type="button"
        onClick={() => openThread(g.threadId)}
        className="tp-press group flex w-full cursor-pointer items-center gap-3 rounded-[12px] px-3 py-2.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
        style={{
          background: compact ? "var(--bg-elevated)" : "var(--bg-panel)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        {members.length > 0 ? (
          <GroupAvatar members={members} size={compact ? 32 : 36} label={g.name} />
        ) : (
          <span
            className="flex shrink-0 items-center justify-center rounded-[10px]"
            style={{
              width: compact ? 32 : 36,
              height: compact ? 32 : 36,
              background: "var(--bg-subtle)",
              color: "var(--ink-secondary)",
            }}
          >
            <Hash size={15} strokeWidth={1.8} />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <div className="truncate" style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}>
            {g.name}
          </div>
          <div className="tp-tabular mt-0.5 truncate" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
            {totalMembers} 位成员
          </div>
        </div>
        <MessageSquare
          size={13.5}
          className="shrink-0 opacity-0 transition-opacity group-hover:opacity-100"
          style={{ color: "var(--ink-tertiary)" }}
        />
      </button>
    );
  };

  const renderTeamBlock = (project: Project) => {
    const teamGroups = groupsByProjectId.get(project.id) ?? [];
    const primaryGroup = teamGroups[0] ?? snapshot.groups.find((g) => g.projectId === project.id) ?? null;
    const isHighlighted = highlightedProjectId === project.id;

    return (
      <div
        key={project.id}
        className="flex flex-col gap-2 rounded-[14px] p-3"
        style={{
          background: "var(--bg-panel)",
          border: isHighlighted
            ? "1px solid var(--ink-primary)"
            : "0.5px solid var(--edge-hairline)",
        }}
      >
        <div className="flex items-center justify-between gap-2.5">
          <button
            type="button"
            onClick={() => {
              if (primaryGroup) openThread(primaryGroup.threadId);
            }}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 border-0 bg-transparent p-0 text-left outline-none"
          >
            <ProjectLogo project={project} size={34} />
            <div className="min-w-0 flex-1">
              <div className="truncate" style={{ fontSize: 13.5, fontWeight: 550, color: "var(--ink-primary)" }}>
                {project.name}
              </div>
              {project.description ? (
                <div className="mt-0.5 truncate" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                  {project.description}
                </div>
              ) : null}
            </div>
          </button>
          <span className="tp-tabular shrink-0" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
            {teamGroups.length} 个群聊
          </span>
        </div>

        {teamGroups.length > 0 ? (
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {teamGroups.map((g) => renderGroupCard(g, true))}
          </div>
        ) : null}
      </div>
    );
  };

  const renderFriendCard = (f: Friend) => {
    const isOnline = f.status === "online";
    const lastSeen = !isOnline ? formatFriendLastSeen(f.lastSeenAt) : null;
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
        className="tp-press group flex cursor-pointer items-center gap-3 rounded-[12px] px-3 py-2.5 transition-colors hover:bg-[var(--bg-hover)]"
        style={{
          background: "var(--bg-panel)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        <PersonAvatar name={f.name} avatarUrl={f.avatarUrl} size={36} online={isOnline} />
        <div className="min-w-0 flex-1">
          <div className="truncate" style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}>
            {f.name}
          </div>
          <div className="tp-tabular mt-0.5 truncate" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
            {subLabel}
            {f.note ? ` · ${f.note}` : ""}
          </div>
        </div>
        {f.dmThreadId ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              openThread(f.dmThreadId);
            }}
            className="tp-btn tp-btn-secondary tp-btn-xs shrink-0 opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100"
            title={`给 ${f.name} 发消息`}
          >
            发消息
          </button>
        ) : null}
      </div>
    );
  };

  const renderBotCard = (b: Bot) => {
    const roleLabel = b.id === snapshot.me.assistantBotId ? "我的助理" : b.title || "AI 成员";

    return (
      <div
        key={b.id}
        role="button"
        tabIndex={0}
        onClick={() => openBotProfile(b.id)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            openBotProfile(b.id);
          }
        }}
        className="tp-press group flex cursor-pointer items-center gap-3 rounded-[12px] px-3 py-2.5 transition-colors hover:bg-[var(--bg-hover)]"
        style={{
          background: "var(--bg-panel)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        <BotAvatar bot={b} size={38} />
        <div className="min-w-0 flex-1">
          <div className="truncate" style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}>
            {b.name}
          </div>
          <div className="mt-0.5 truncate" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
            {roleLabel}
            {b.model ? ` · ${b.model}` : ""}
          </div>
        </div>
        {b.dmThreadId ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              openThread(b.dmThreadId);
            }}
            className="tp-btn tp-btn-secondary tp-btn-xs shrink-0 opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100"
            title={`给 ${b.name} 发消息`}
          >
            发消息
          </button>
        ) : null}
      </div>
    );
  };

  const totalTeamsAndGroups = filteredProjects.length + standaloneGroups.length;
  const nothingFound =
    Boolean(q) &&
    totalTeamsAndGroups === 0 &&
    filteredFriends.length === 0 &&
    filteredBots.length === 0;

  return (
    <div className="flex h-full w-full flex-col overflow-hidden" style={{ background: "var(--bg-canvas)" }}>
      {/* Clean Single-Page Header + Search */}
      <header
        className="app-drag-region shrink-0 px-8 pt-6 pb-4"
        style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="mx-auto flex w-full max-w-[820px] flex-col gap-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h1
              className="tp-title m-0"
              style={{ fontSize: 20, fontWeight: 550, letterSpacing: "-0.015em", color: "var(--ink-primary)" }}
            >
              通讯录
            </h1>

            <div className="app-no-drag flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setCreateMode("group")}
                className="tp-btn tp-btn-secondary tp-btn-xs"
              >
                <Plus size={12} />
                新建群聊
              </button>
              <button
                type="button"
                onClick={() => setCreateMode("project")}
                className="tp-btn tp-btn-secondary tp-btn-xs"
              >
                <FolderKanban size={12} />
                新建团队
              </button>
              <button
                type="button"
                onClick={() => setCreateMode("friend")}
                className="tp-btn tp-btn-secondary tp-btn-xs"
              >
                <UserPlus size={12} />
                添加好友
              </button>
              <button
                type="button"
                onClick={() => setCreateMode("bot")}
                className="tp-btn tp-btn-secondary tp-btn-xs"
              >
                <BotIcon size={12} />
                新建 Bot
              </button>
            </div>
          </div>

          <div
            className="app-no-drag flex h-[34px] items-center gap-2 rounded-full px-3.5"
            style={{ background: "var(--bg-panel)", border: "0.5px solid var(--edge-hairline)" }}
          >
            <Search size={13.5} style={{ color: "var(--ink-tertiary)", flexShrink: 0 }} />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索团队、群聊、好友或 Bot…"
              className="min-w-0 flex-1 bg-transparent outline-none"
              style={{ fontSize: 13, color: "var(--ink-primary)" }}
            />
            {query ? (
              <button
                type="button"
                aria-label="清空搜索"
                onClick={() => setQuery("")}
                className="flex h-4 w-4 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent hover:bg-[var(--bg-hover)]"
                style={{ color: "var(--ink-muted)" }}
              >
                <X size={11} />
              </button>
            ) : null}
          </div>
        </div>
      </header>

      {/* Single Uncluttered Scrollable Directory */}
      <div className="flex-1 overflow-y-auto px-8 pt-6 pb-12">
        <div className="mx-auto flex w-full max-w-[820px] flex-col gap-7">
          {nothingFound ? (
            <div className="py-16 text-center" style={{ fontSize: 13, color: "var(--ink-muted)" }}>
              没有找到与「{query}」匹配的团队、群聊、好友或 Bot
            </div>
          ) : (
            <>
              {/* Section 1: 团队 / 群聊 */}
              <section className="flex flex-col gap-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <Users size={13.5} style={{ color: "var(--ink-tertiary)" }} />
                    <h2
                      className="m-0"
                      style={{ fontSize: 13, fontWeight: 550, color: "var(--ink-secondary)" }}
                    >
                      团队 / 群聊
                    </h2>
                    <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                      {filteredProjects.length + filteredGroups.length}
                    </span>
                  </div>
                </div>

                {filteredProjects.length === 0 && standaloneGroups.length === 0 ? (
                  <div
                    className="rounded-[12px] px-4 py-5 text-center"
                    style={{
                      background: "var(--bg-panel)",
                      border: "0.5px solid var(--edge-hairline)",
                      fontSize: 12.5,
                      color: "var(--ink-muted)",
                    }}
                  >
                    暂无团队或群聊
                  </div>
                ) : (
                  <div className="flex flex-col gap-2.5">
                    {filteredProjects.map(renderTeamBlock)}
                    {standaloneGroups.length > 0 ? (
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {standaloneGroups.map((g) => renderGroupCard(g, false))}
                      </div>
                    ) : null}
                  </div>
                )}
              </section>

              {/* Section 2: 好友 */}
              <section className="flex flex-col gap-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <UserPlus size={13.5} style={{ color: "var(--ink-tertiary)" }} />
                    <h2
                      className="m-0"
                      style={{ fontSize: 13, fontWeight: 550, color: "var(--ink-secondary)" }}
                    >
                      好友
                    </h2>
                    <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                      {filteredFriends.length}
                    </span>
                  </div>
                </div>

                {filteredFriends.length === 0 ? (
                  <div
                    className="rounded-[12px] px-4 py-5 text-center"
                    style={{
                      background: "var(--bg-panel)",
                      border: "0.5px solid var(--edge-hairline)",
                      fontSize: 12.5,
                      color: "var(--ink-muted)",
                    }}
                  >
                    {q ? "没有匹配的好友" : "暂无好友，点击上方「添加好友」通过节点名片直连"}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {filteredFriends.map(renderFriendCard)}
                  </div>
                )}
              </section>

              {/* Section 3: Bot */}
              <section className="flex flex-col gap-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <BotIcon size={13.5} style={{ color: "var(--ink-tertiary)" }} />
                    <h2
                      className="m-0"
                      style={{ fontSize: 13, fontWeight: 550, color: "var(--ink-secondary)" }}
                    >
                      Bot
                    </h2>
                    <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                      {filteredBots.length}
                    </span>
                  </div>
                </div>

                {filteredBots.length === 0 ? (
                  <div
                    className="rounded-[12px] px-4 py-5 text-center"
                    style={{
                      background: "var(--bg-panel)",
                      border: "0.5px solid var(--edge-hairline)",
                      fontSize: 12.5,
                      color: "var(--ink-muted)",
                    }}
                  >
                    {q ? "没有匹配的 Bot" : "暂无本地 Bot"}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {filteredBots.map(renderBotCard)}
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      </div>

      <QuickCreateModal
        mode={createMode}
        onClose={() => setCreateMode(null)}
      />
    </div>
  );
}
