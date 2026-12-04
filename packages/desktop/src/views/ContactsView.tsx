import type { Bot } from "@3pace/shared";
import { BotAvatar, Button, PersonAvatar, cn } from "@3pace/ui";
import { Bot as BotIcon, FolderKanban, MessageSquare, Plus, Search, Users, X } from "lucide-react";
import { useEffect, useState } from "react";
import { EmptyState } from "../components/Page.tsx";
import { ProjectLogo } from "../components/ProjectLogo.tsx";
import { QuickCreateModal, type QuickCreateMode } from "../components/QuickCreateModal.tsx";
import { useAppState } from "../state/AppStateContext.tsx";
import { BotInspector } from "./contacts/BotInspector.tsx";
import { isExclusiveBot, resolveBotAffiliation } from "./contacts/botAffiliation.ts";
import { FriendInspector, ProjectInspector } from "./contacts/ProjectAndFriendInspector.tsx";

type DirectorySection = "projects" | "bots" | "friends";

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
  const { snapshot, openThread } = useAppState();
  const [section, setSection] = useState<DirectorySection>("projects");
  const [selectedId, setSelectedId] = useState<string>("");
  const [query, setQuery] = useState("");
  const [createMode, setCreateMode] = useState<QuickCreateMode | null>(null);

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

  const filteredProjects = snapshot.projects.filter(
    (p) => !q || (p.name ?? "").toLowerCase().includes(q) || (p.description ?? "").toLowerCase().includes(q),
  );
  const filteredBots = snapshot.bots.filter((b) => {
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
  const localBots = filteredBots.filter((b) => !b.isRemoteFriendBot);
  const remoteFriendBots = filteredBots.filter((b) => Boolean(b.isRemoteFriendBot));
  const residentBots = localBots.filter((b) => !isExclusiveBot(b));
  const exclusiveBots = localBots.filter((b) => isExclusiveBot(b));
  const orderedBots = [...residentBots, ...exclusiveBots, ...remoteFriendBots];

  const filteredFriends = snapshot.friends.filter(
    (f) =>
      !q ||
      (f.name ?? "").toLowerCase().includes(q) ||
      (f.note ?? "").toLowerCase().includes(q) ||
      (f.irohNodeId ?? "").toLowerCase().includes(q),
  );

  const activeProject =
    snapshot.projects.find((p) => p.id === selectedId) ?? filteredProjects[0] ?? snapshot.projects[0];
  const activeBot = snapshot.bots.find((b) => b.id === selectedId) ?? orderedBots[0] ?? snapshot.bots[0];
  const activeFriend =
    snapshot.friends.find((f) => f.id === selectedId) ?? filteredFriends[0] ?? snapshot.friends[0];

  const renderBotRow = (b: Bot) => {
    const isRemote = Boolean(b.isRemoteFriendBot);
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
            {isRemote ? (
              <span
                className="shrink-0 truncate rounded-full px-1.5 py-0.5"
                style={{
                  maxWidth: 120,
                  fontSize: 10,
                  fontWeight: 500,
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                  color: "var(--ink-secondary)",
                }}
              >
                好友机器人 · 来自 {b.ownerName || "好友"}
              </span>
            ) : aff.isExclusive ? (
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
          <span className="mt-0.5 block truncate" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
            {isRemote
              ? `${roleLabel} · ${b.model}`
              : aff.isExclusive
                ? `${roleLabel} · ${b.model}`
                : `${aff.compactLabel} · ${roleLabel}`}
          </span>
        </span>
        {!isRemote ? (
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
        ) : null}
      </div>
    );
  };

  const createMeta: Record<DirectorySection, { label: string; mode: QuickCreateMode }> = {
    projects: { label: "新建项目", mode: "project" },
    bots: { label: "新建机器人", mode: "bot" },
    friends: { label: "添加好友", mode: "friend" },
  };

  const currentCreate = createMeta[section];
  const hasAny =
    section === "projects"
      ? snapshot.projects.length > 0
      : section === "bots"
        ? snapshot.bots.length > 0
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
            <h1 className="tp-title" style={{ fontSize: 20, fontWeight: 550 }}>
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
              placeholder="搜索项目、Bot 或好友…"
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
                ["projects", `项目 (${snapshot.projects.length})`],
                ["bots", `Bot (${snapshot.bots.length})`],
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
                style={{ fontSize: 12.5 }}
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
                const fallbackMeta = summaryParts.length > 0 ? summaryParts.join(" · ") : "暂无成员 Bot";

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
                      <span className="mt-0.5 block truncate" style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
                        {p.description || fallbackMeta}
                      </span>
                    </span>
                  </button>
                );
              })
            ) : (
              <div className="px-3 py-8 text-center" style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                {q ? "没有匹配的项目" : "暂无项目"}
              </div>
            )
          ) : null}

          {section === "bots" ? (
            orderedBots.length > 0 ? (
              (residentBots.length > 0 && exclusiveBots.length > 0) || remoteFriendBots.length > 0 ? (
                <>
                  {residentBots.length > 0 ? (
                    <>
                      <div
                        className="tp-tabular px-2.5 pt-1.5 pb-1"
                        style={{ fontSize: 11, fontWeight: 500, color: "var(--ink-tertiary)" }}
                      >
                        全局常驻 ({residentBots.length})
                      </div>
                      {residentBots.map(renderBotRow)}
                    </>
                  ) : null}
                  {exclusiveBots.length > 0 ? (
                    <>
                      <div
                        className="tp-tabular mt-2 px-2.5 pt-2 pb-1"
                        style={{
                          fontSize: 11,
                          fontWeight: 500,
                          color: "var(--ink-tertiary)",
                          borderTop: residentBots.length > 0 ? "0.5px solid var(--edge-hairline)" : undefined,
                        }}
                      >
                        项目专属 ({exclusiveBots.length})
                      </div>
                      {exclusiveBots.map(renderBotRow)}
                    </>
                  ) : null}
                  {remoteFriendBots.length > 0 ? (
                    <>
                      <div
                        className="tp-tabular mt-2 px-2.5 pt-2 pb-1"
                        style={{
                          fontSize: 11,
                          fontWeight: 500,
                          color: "var(--ink-tertiary)",
                          borderTop:
                            residentBots.length > 0 || exclusiveBots.length > 0
                              ? "0.5px solid var(--edge-hairline)"
                              : undefined,
                        }}
                      >
                        好友机器人 ({remoteFriendBots.length})
                      </div>
                      {remoteFriendBots.map(renderBotRow)}
                    </>
                  ) : null}
                </>
              ) : (
                orderedBots.map(renderBotRow)
              )
            ) : (
              <div className="px-3 py-8 text-center" style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                {q ? "没有匹配的 Bot" : "暂无 Bot"}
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
              ) : section === "bots" ? (
                <BotIcon size={24} strokeWidth={1.6} />
              ) : (
                <Users size={24} strokeWidth={1.6} />
              )
            }
            title={section === "projects" ? "还没有项目" : section === "bots" ? "还没有机器人" : "还没有好友"}
            body={
              section === "projects"
                ? "项目把相关的群聊、常驻 Bot 和一份共享 3pace.md 规范放在一起，项目内的每个群都会自动继承这套上下文。"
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
              setSection("bots");
              setSelectedId(botId);
            }}
          />
        ) : null}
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
