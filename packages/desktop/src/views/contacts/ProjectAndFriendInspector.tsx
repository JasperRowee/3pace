import type { Friend, FriendRemoteControlPolicy, Project } from "@3pace/shared";
import {
  Badge,
  BotAvatar,
  Button,
  Modal,
  PersonAvatar,
  SegmentedControl,
  SelectMenu,
  Switch,
} from "@3pace/ui";
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  FileText,
  Hash,
  Lock,
  MessageSquare,
  Monitor,
  Pencil,
  Plus,
  Radio,
  RefreshCw,
  Save,
  Search,
  ShieldAlert,
  Trash2,
  Unlock,
  UserMinus,
  UserPlus,
  Users,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ProjectLogo, ProjectLogoModal } from "../../components/ProjectLogo.tsx";
import { QuickCreateBotModal } from "../../components/QuickCreateBotModal.tsx";
import { desktopApi, type P2pSyncStatusClient } from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
import {
  RemoteScreenControlModal,
  type RemoteScreenControlTarget,
} from "../RemoteScreenControlModal.tsx";
import { applyBotExclusiveAffiliation } from "./botAffiliation.ts";

function SimpleMarkdownPreview({ markdown }: { markdown: string }) {
  const lines = (markdown ?? "").split(/\r?\n/);
  if (!markdown?.trim()) {
    return (
      <div className="py-6 text-center" style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
        暂无项目共享规则，展开后切换到「编辑」即可编写 3pace.md 规范。
      </div>
    );
  }

  return (
    <div className="tp-md flex flex-col gap-1.5" style={{ fontSize: 13, lineHeight: 1.62, color: "var(--ink-primary)" }}>
      {lines.map((raw, idx) => {
        const line = raw.trimEnd();
        if (!line.trim()) return <div key={idx} className="h-1" />;
        if (line.startsWith("# ")) {
          return (
            <h3 key={idx} style={{ fontSize: 15.5, fontWeight: 650, marginTop: idx === 0 ? 0 : 6 }}>
              {line.slice(2)}
            </h3>
          );
        }
        if (line.startsWith("## ")) {
          return (
            <h4 key={idx} style={{ fontSize: 14, fontWeight: 600, marginTop: 4 }}>
              {line.slice(3)}
            </h4>
          );
        }
        if (line.startsWith("### ")) {
          return (
            <h5 key={idx} style={{ fontSize: 13, fontWeight: 600, marginTop: 3 }}>
              {line.slice(4)}
            </h5>
          );
        }
        const bullet = line.match(/^\s*[-*+]\s+(.*)$/);
        if (bullet) {
          return (
            <div key={idx} className="flex items-start gap-2 pl-1" style={{ color: "var(--ink-secondary)" }}>
              <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: "var(--ink-tertiary)" }} />
              <span>{bullet[1]}</span>
            </div>
          );
        }
        if (line.startsWith("> ")) {
          return (
            <blockquote
              key={idx}
              className="pl-3"
              style={{ borderLeft: "2px solid var(--edge-hairline)", color: "var(--ink-tertiary)", fontSize: 12.5 }}
            >
              {line.slice(2)}
            </blockquote>
          );
        }
        return (
          <p key={idx} style={{ color: "var(--ink-secondary)", margin: 0 }}>
            {line}
          </p>
        );
      })}
    </div>
  );
}

export function ProjectInspector({
  project,
  onInspectBot,
  onDeleted,
}: {
  project: Project;
  onInspectBot?: (botId: string) => void;
  onDeleted?: () => void;
}) {
  const { snapshot, updateProject, updateBot, updateGroup, openThread, refreshSnapshot } = useAppState();
  const [projMd, setProjMd] = useState(project.sharedMarkdown ?? "");
  const [mdExpanded, setMdExpanded] = useState(false);
  const [mdMode, setMdMode] = useState<"preview" | "edit">("preview");
  const [mdSaved, setMdSaved] = useState(false);
  const [memberQuery, setMemberQuery] = useState("");
  const [affiliationBusyId, setAffiliationBusyId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // New project group modal state
  const [createGroupOpen, setCreateGroupOpen] = useState(false);
  const [newGroupName, setNewGroupName] = useState("");
  const [creatingGroup, setCreatingGroup] = useState(false);

  // Project Logo modal state
  const [logoModalOpen, setLogoModalOpen] = useState(false);
  const [quickCreateBotOpen, setQuickCreateBotOpen] = useState(false);

  // Formal Friend invite / remove confirmation modal state
  const [inviteFriendsOpen, setInviteFriendsOpen] = useState(false);
  const [selectedInviteIds, setSelectedInviteIds] = useState<string[]>([]);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [removeFriendTarget, setRemoveFriendTarget] = useState<Friend | null>(null);
  const [removeFriendBusy, setRemoveFriendBusy] = useState(false);

  useEffect(() => {
    setProjMd(project.sharedMarkdown ?? "");
    setMdSaved(false);
    setMdExpanded(false);
    setMdMode("preview");
    setConfirmDelete(false);
    setDeleting(false);
    setLogoModalOpen(false);
    setInviteFriendsOpen(false);
    setSelectedInviteIds([]);
    setRemoveFriendTarget(null);
  }, [project.id, project.sharedMarkdown]);

  const projectGroups = useMemo(
    () => snapshot.groups.filter((g) => g.projectId === project.id),
    [snapshot.groups, project.id],
  );

  // Strictly hide any Bot that is exclusive to ANOTHER project!
  const eligibleBots = useMemo(
    () => snapshot.bots.filter((b) => !b.exclusiveProjectId || b.exclusiveProjectId === project.id),
    [snapshot.bots, project.id],
  );

  const selectedResidentBotIds = useMemo(() => {
    const rawSet = new Set<string>([...(project.botIds ?? []), ...(project.memberBotIds ?? [])]);
    return eligibleBots.filter((b) => !b.exclusiveProjectId && rawSet.has(b.id)).map((b) => b.id);
  }, [project.botIds, project.memberBotIds, eligibleBots]);

  const effectiveProjectBotIds = useMemo(() => {
    const exclusiveIds = eligibleBots.filter((b) => b.exclusiveProjectId === project.id).map((b) => b.id);
    return Array.from(new Set<string>([...exclusiveIds, ...selectedResidentBotIds]));
  }, [eligibleBots, project.id, selectedResidentBotIds]);

  const memberFriendIds = project.memberFriendIds ?? [];

  const mq = memberQuery.trim().toLowerCase();
  const matchesQuery = (text?: string | null) => Boolean(text && text.toLowerCase().includes(mq));

  const visibleExclusiveBots = useMemo(
    () =>
      eligibleBots.filter(
        (b) =>
          b.exclusiveProjectId === project.id &&
          (!mq || matchesQuery(b.name) || matchesQuery(b.title) || matchesQuery(b.model)),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [eligibleBots, project.id, mq],
  );

  const visibleResidentBots = useMemo(
    () =>
      eligibleBots.filter(
        (b) =>
          !b.exclusiveProjectId &&
          (!mq || matchesQuery(b.name) || matchesQuery(b.title) || matchesQuery(b.model)),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [eligibleBots, mq],
  );

  const projectFriends = useMemo(
    () => snapshot.friends.filter((f) => memberFriendIds.includes(f.id)),
    [snapshot.friends, memberFriendIds],
  );

  const visibleProjectFriends = useMemo(
    () =>
      projectFriends.filter(
        (f) => !mq || (f.name ?? "").toLowerCase().includes(mq) || (f.note ?? "").toLowerCase().includes(mq),
      ),
    [projectFriends, mq],
  );

  const nonMemberFriends = useMemo(
    () => snapshot.friends.filter((f) => !memberFriendIds.includes(f.id)),
    [snapshot.friends, memberFriendIds],
  );

  const toggleProjectBot = (botId: string) => {
    const targetBot = snapshot.bots.find((b) => b.id === botId);
    if (!targetBot || targetBot.exclusiveProjectId) return;
    const exists = selectedResidentBotIds.includes(botId);
    const nextResidentIds = exists
      ? selectedResidentBotIds.filter((id) => id !== botId)
      : [...selectedResidentBotIds, botId];
    const exclusiveIds = eligibleBots.filter((b) => b.exclusiveProjectId === project.id).map((b) => b.id);
    const nextAllIds = Array.from(new Set<string>([...exclusiveIds, ...nextResidentIds]));
    void updateProject(project.id, { botIds: nextAllIds, memberBotIds: nextAllIds });
  };

  const handleSetExclusive = async (botId: string, exclusiveProjectId: string | null) => {
    setAffiliationBusyId(botId);
    try {
      await applyBotExclusiveAffiliation({
        botId,
        exclusiveProjectId,
        projects: snapshot.projects,
        groups: snapshot.groups,
        updateBot,
        updateProject,
        updateGroup,
      });
    } finally {
      setAffiliationBusyId(null);
    }
  };

  const handleConfirmInviteFriends = async () => {
    if (selectedInviteIds.length === 0 || inviteBusy) return;
    setInviteBusy(true);
    try {
      const nextIds = Array.from(new Set<string>([...memberFriendIds, ...selectedInviteIds]));
      await updateProject(project.id, { memberFriendIds: nextIds });
      setSelectedInviteIds([]);
      setInviteFriendsOpen(false);
    } finally {
      setInviteBusy(false);
    }
  };

  const handleConfirmRemoveFriend = async () => {
    if (!removeFriendTarget || removeFriendBusy) return;
    setRemoveFriendBusy(true);
    try {
      const nextIds = memberFriendIds.filter((id) => id !== removeFriendTarget.id);
      await updateProject(project.id, { memberFriendIds: nextIds });
      setRemoveFriendTarget(null);
    } finally {
      setRemoveFriendBusy(false);
    }
  };

  const handleCreateProjectGroup = async () => {
    const cleanName = newGroupName.trim();
    if (!cleanName || creatingGroup) return;
    setCreatingGroup(true);
    try {
      const res = await desktopApi.createGroup({
        name: cleanName,
        projectId: project.id,
        memberFriendIds,
        memberBotIds:
          effectiveProjectBotIds.length > 0
            ? effectiveProjectBotIds
            : eligibleBots.slice(0, 1).map((b) => b.id),
      });
      await refreshSnapshot();
      setNewGroupName("");
      setCreateGroupOpen(false);
      if (res.ok && res.threadId) {
        openThread(res.threadId);
      }
    } finally {
      setCreatingGroup(false);
    }
  };

  const handleDeleteProject = async () => {
    if (deleting) return;
    setDeleting(true);
    try {
      const ok = await desktopApi.deleteProject(project.id);
      if (ok) {
        onDeleted?.();
        await refreshSnapshot();
      }
    } finally {
      setDeleting(false);
      setConfirmDelete(false);
    }
  };

  const mdDirty = projMd !== (project.sharedMarkdown ?? "");

  return (
    <div className="mx-auto flex w-full max-w-[880px] flex-col gap-5">
      {/* Top Header with Project Meta & Associated Group Pills */}
      <div
        className="flex flex-col gap-4 rounded-[16px] p-5"
        style={{ background: "var(--bg-card)", border: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 items-start gap-3.5">
            <button
              type="button"
              onClick={() => setLogoModalOpen(true)}
              title="点击编辑项目标识"
              className="tp-press group relative shrink-0 rounded-[12px] focus:outline-none"
            >
              <ProjectLogo project={project} size={44} />
              <span
                className="pointer-events-none absolute -right-1 -bottom-1 flex h-[18px] w-[18px] items-center justify-center rounded-full opacity-0 transition-opacity group-hover:opacity-100 group-focus:opacity-100"
                style={{
                  background: "var(--bg-card)",
                  border: "0.5px solid var(--edge-strong)",
                  boxShadow: "var(--shadow-xs)",
                  color: "var(--ink-secondary)",
                }}
              >
                <Pencil size={9.5} strokeWidth={2} />
              </span>
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-2.5">
                <h2 style={{ fontSize: 19, fontWeight: 650, letterSpacing: "-0.015em", margin: 0 }}>{project.name}</h2>
                <Badge>项目空间</Badge>
              </div>
              <p className="mt-1" style={{ fontSize: 13, color: "var(--ink-tertiary)", margin: 0 }}>
                {project.description || "项目内所有关联群聊与常驻 AI 成员自动共享同一份 3pace.md 上下文与权限护栏。"}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {confirmDelete ? (
              <>
                <Button size="sm" variant="ghost" disabled={deleting} onClick={() => setConfirmDelete(false)}>
                  取消
                </Button>
                <Button size="sm" variant="danger" disabled={deleting} onClick={() => void handleDeleteProject()}>
                  <Trash2 size={13} />
                  {deleting ? "删除中…" : "确认删除"}
                </Button>
              </>
            ) : (
              <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(true)}>
                <Trash2 size={13} /> 删除项目
              </Button>
            )}
            <Button
              size="sm"
              variant="primary"
              onClick={() => {
                setNewGroupName(`${project.name} 协同群`);
                setCreateGroupOpen(true);
              }}
            >
              <Plus size={13.5} /> 新建项目群聊
            </Button>
          </div>
        </div>

        {confirmDelete ? (
          <div
            className="flex items-center justify-between gap-3 rounded-[10px] px-3.5 py-2"
            style={{
              background: "color-mix(in srgb, var(--status-danger, #ef4444) 8%, transparent)",
              border: "0.5px solid color-mix(in srgb, var(--status-danger, #ef4444) 24%, transparent)",
              fontSize: 12,
              color: "var(--ink-secondary)",
            }}
          >
            <span>
              删除项目「{project.name}」后，项目专属机器人会自动转为全局常驻，关联群聊的聊天记录会保留。
            </span>
          </div>
        ) : null}

        {/* Associated Groups Pills */}
        <div
          className="flex flex-wrap items-center gap-2 pt-3"
          style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
        >
          <span style={{ fontSize: 12, fontWeight: 550, color: "var(--ink-tertiary)" }}>关联群聊：</span>
          {projectGroups.length > 0 ? (
            projectGroups.map((g) => (
              <button
                key={g.id}
                type="button"
                onClick={() => openThread(g.threadId)}
                className="tp-press inline-flex items-center gap-1.5 rounded-full px-3 py-1 transition-colors hover:bg-[var(--bg-hover)]"
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-hairline)",
                  fontSize: 12,
                  fontWeight: 500,
                  color: "var(--ink-primary)",
                }}
                title={`进入群聊「${g.name}」`}
              >
                <Hash size={11.5} style={{ color: "var(--ink-tertiary)" }} />
                <span>{g.name}</span>
                <span className="tp-tabular" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                  {(g.memberBotIds ?? []).length} Bot
                </span>
              </button>
            ))
          ) : (
            <span style={{ fontSize: 12, color: "var(--ink-muted)" }}>
              暂未关联群聊，点击右上角「+ 新建项目群聊」即刻开启协同
            </span>
          )}
        </div>
      </div>

      {/* Borderless / Subtle-Fill Member Selection Card (Zero heavy black borders!) */}
      <div
        className="flex flex-col gap-4 rounded-[16px] p-5"
        style={{ background: "var(--bg-card)", border: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div style={{ fontSize: 14, fontWeight: 600 }}>项目成员与协作好友</div>
            <div className="mt-0.5" style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
              管理参与本项目的协作好友、可调配的全局常驻 Bot，以及仅归属此项目的专属成员
            </div>
          </div>

          <div
            className="flex h-[30px] w-[184px] items-center gap-1.5 rounded-full px-3"
            style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
          >
            <Search size={12.5} style={{ color: "var(--ink-tertiary)" }} />
            <input
              type="text"
              value={memberQuery}
              onChange={(e) => setMemberQuery(e.target.value)}
              placeholder="筛选成员…"
              className="min-w-0 flex-1 bg-transparent outline-none"
              style={{ fontSize: 12, color: "var(--ink-primary)" }}
            />
          </div>
        </div>

        {/* Section 1 (TOP): 项目协作好友 */}
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5" style={{ fontSize: 11.5, fontWeight: 600, color: "var(--ink-secondary)" }}>
              <Users size={11.5} />
              <span>项目协作好友 ({projectFriends.length})</span>
            </span>
            <Button
              size="xs"
              variant="secondary"
              onClick={() => {
                setSelectedInviteIds([]);
                setInviteFriendsOpen(true);
              }}
            >
              <UserPlus size={11.5} />
              <span>+ 邀请好友</span>
            </Button>
          </div>

          {projectFriends.length === 0 ? (
            <div
              className="rounded-[12px] px-3.5 py-2.5"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px dashed var(--edge-hairline)",
                fontSize: 12,
                color: "var(--ink-muted)",
              }}
            >
              {snapshot.friends.length === 0
                ? "暂未添加好友，可在「通讯录 → 好友」通过节点名片添加后再邀请加入本项目。"
                : "暂无协作好友，点击右上角「+ 邀请好友」将好友加入此项目。"}
            </div>
          ) : visibleProjectFriends.length === 0 ? (
            <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>没有匹配的项目协作好友</div>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {visibleProjectFriends.map((fr) => {
                const status = fr.status ?? "offline";
                const isOnline = status === "online";
                const isOffline = status === "offline";
                const lastSeen = isOffline ? formatFriendLastSeen(fr.lastSeenAt) : null;
                const statusText = isOnline
                  ? "在线"
                  : isOffline
                    ? lastSeen
                      ? `离线 · 最后在线 ${lastSeen}`
                      : "离线"
                    : "等待验证";
                const dotColor = isOnline
                  ? "var(--status-online)"
                  : isOffline
                    ? "var(--ink-muted)"
                    : "var(--status-warning)";
                return (
                  <div
                    key={fr.id}
                    className="flex items-center justify-between gap-2.5 rounded-[12px] px-3.5 py-2.5"
                    style={{
                      background: "var(--bg-elevated)",
                      border: "0.5px solid var(--edge-hairline)",
                      boxShadow: "var(--shadow-xs)",
                    }}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className="relative inline-flex shrink-0">
                        <PersonAvatar name={fr.name} avatarUrl={fr.avatarUrl} size={28} online={false} />
                        <span
                          style={{
                            position: "absolute",
                            right: -1,
                            bottom: -1,
                            width: 8,
                            height: 8,
                            borderRadius: "50%",
                            background: dotColor,
                            border: "1.5px solid var(--bg-elevated)",
                          }}
                        />
                      </span>
                      <div className="min-w-0">
                        <div
                          className="truncate"
                          style={{
                            fontSize: 13,
                            fontWeight: 500,
                            color: "var(--ink-primary)",
                          }}
                        >
                          {fr.name}
                        </div>
                        <div className="tp-tabular truncate" style={{ fontSize: 11, color: "var(--ink-tertiary)" }}>
                          {statusText}
                          {fr.note ? ` · ${fr.note}` : ""}
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => setRemoveFriendTarget(fr)}
                      className="tp-press inline-flex h-[24px] shrink-0 items-center gap-1 rounded-full px-2.5 transition-colors hover:bg-[var(--bg-hover)]"
                      style={{
                        background: "var(--bg-card)",
                        border: "0.5px solid var(--edge-hairline)",
                        fontSize: 11,
                        fontWeight: 500,
                        color: "var(--ink-secondary)",
                      }}
                    >
                      <UserMinus size={10.5} />
                      <span>移出</span>
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Section 2 (MIDDLE): 全局常驻成员 */}
        <div className="pt-3" style={{ borderTop: "0.5px solid var(--edge-hairline)" }}>
          <div className="mb-2 flex items-center justify-between gap-2">
            <span style={{ fontSize: 11.5, fontWeight: 600, color: "var(--ink-secondary)" }}>
              全局常驻成员 ({selectedResidentBotIds.length}/{eligibleBots.filter((b) => !b.exclusiveProjectId).length})
            </span>
            <div className="flex items-center gap-2">
              <span className="hidden sm:inline" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                轻点勾选加入本项目，或设为本项目专属
              </span>
              <Button size="xs" variant="secondary" onClick={() => setQuickCreateBotOpen(true)}>
                <Plus size={11.5} />
                <span>+ 快捷新建机器人</span>
              </Button>
            </div>
          </div>

          {visibleResidentBots.length === 0 ? (
            <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>
              {mq ? "没有匹配的全局常驻成员" : "当前没有可调配的全局常驻成员"}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {visibleResidentBots.map((bot) => {
                const selected = selectedResidentBotIds.includes(bot.id);
                const isBusy = affiliationBusyId === bot.id;
                return (
                  <div
                    key={bot.id}
                    role="button"
                    tabIndex={0}
                    aria-pressed={selected}
                    onClick={() => toggleProjectBot(bot.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        toggleProjectBot(bot.id);
                      }
                    }}
                    className="tp-press group flex items-center justify-between gap-2.5 rounded-[12px] px-3.5 py-2.5 text-left transition-colors"
                    style={{
                      background: selected ? "var(--bg-elevated)" : "var(--bg-subtle)",
                      border: selected ? "0.5px solid var(--edge-hairline)" : "0.5px solid transparent",
                      boxShadow: selected ? "var(--shadow-xs)" : "none",
                      opacity: selected ? 1 : 0.86,
                      cursor: "pointer",
                    }}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <BotAvatar bot={bot} size={28} />
                      <div className="min-w-0">
                        <div
                          className="truncate"
                          style={{
                            fontSize: 13,
                            fontWeight: selected ? 600 : 500,
                            color: "var(--ink-primary)",
                          }}
                        >
                          {bot.name}
                        </div>
                        <div className="truncate" style={{ fontSize: 11, color: "var(--ink-tertiary)" }}>
                          {bot.title || bot.model}
                        </div>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleSetExclusive(bot.id, project.id);
                        }}
                        onKeyDown={(e) => e.stopPropagation()}
                        title="设为仅属于本项目的专属成员，并自动从其他项目中移出"
                        className="tp-press inline-flex h-[23px] items-center gap-1 rounded-full px-2 opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100"
                        style={{
                          background: "var(--bg-card)",
                          border: "0.5px solid var(--edge-hairline)",
                          fontSize: 10.5,
                          fontWeight: 520,
                          color: "var(--ink-secondary)",
                        }}
                      >
                        <Lock size={10} />
                        <span>设为本项目专属</span>
                      </button>

                      <span
                        className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full"
                        style={{
                          background: selected ? "var(--status-online)" : "transparent",
                          border: selected ? "none" : "1px solid var(--edge-strong)",
                          color: selected ? "#ffffff" : "transparent",
                        }}
                      >
                        {selected ? <Check size={10} strokeWidth={2.8} /> : null}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Section 3 (BOTTOM): 本项目专属成员 */}
        <div className="flex flex-col gap-2 pt-3" style={{ borderTop: "0.5px solid var(--edge-hairline)" }}>
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5" style={{ fontSize: 11.5, fontWeight: 600, color: "var(--ink-secondary)" }}>
              <Lock size={11.5} />
              <span>本项目专属成员 ({visibleExclusiveBots.length})</span>
            </span>
            <span style={{ fontSize: 11, color: "var(--ink-muted)" }}>
              仅归属「{project.name}」，不出现在其他项目
            </span>
          </div>

          {visibleExclusiveBots.length === 0 ? (
            <div
              className="rounded-[12px] px-3.5 py-2.5"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px dashed var(--edge-hairline)",
                fontSize: 12,
                color: "var(--ink-muted)",
              }}
            >
              暂无专属成员。可在上方任意全局常驻成员右侧点击「设为本项目专属」将其唯一绑定到此项目。
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {visibleExclusiveBots.map((bot) => {
                const isBusy = affiliationBusyId === bot.id;
                const boundGroup = projectGroups.find((g) => (g.memberBotIds ?? []).includes(bot.id));

                return (
                  <div
                    key={bot.id}
                    className="flex items-center justify-between gap-3 rounded-[12px] px-3.5 py-2.5"
                    style={{
                      background: "var(--bg-elevated)",
                      border: "0.5px solid var(--edge-hairline)",
                      boxShadow: "var(--shadow-xs)",
                    }}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <BotAvatar bot={bot} size={28} />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span
                            className="truncate"
                            style={{ fontSize: 13, fontWeight: 600, color: "var(--ink-primary)" }}
                          >
                            {bot.name}
                          </span>
                          <span
                            className="shrink-0 rounded-full px-1.5 py-0.5"
                            style={{
                              fontSize: 10,
                              fontWeight: 600,
                              background: "color-mix(in srgb, var(--status-online) 12%, transparent)",
                              color: "var(--status-online)",
                            }}
                          >
                            项目专属
                          </span>
                        </div>
                        <div className="mt-0.5 flex items-center gap-1.5 truncate" style={{ fontSize: 11, color: "var(--ink-tertiary)" }}>
                          <span className="truncate">{bot.title || bot.model}</span>
                          {boundGroup ? (
                            <>
                              <span>·</span>
                              <button
                                type="button"
                                onClick={() => openThread(boundGroup.threadId)}
                                className="truncate hover:underline"
                                style={{ color: "var(--ink-secondary)" }}
                                title={`进入群聊 #${boundGroup.name}`}
                              >
                                #{boundGroup.name}
                              </button>
                            </>
                          ) : null}
                        </div>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleSetExclusive(bot.id, null)}
                        title="解除项目唯一绑定，释放为可跨项目调配的全局常驻成员"
                        className="tp-press inline-flex h-[24px] items-center gap-1 rounded-full px-2 transition-colors hover:bg-[var(--bg-hover)]"
                        style={{
                          fontSize: 11,
                          color: "var(--ink-muted)",
                          border: "0.5px solid var(--edge-hairline)",
                        }}
                      >
                        <Unlock size={10.5} />
                        <span>释放为全局常驻</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          if (onInspectBot) {
                            onInspectBot(bot.id);
                          } else if (boundGroup) {
                            openThread(boundGroup.threadId);
                          } else {
                            openThread(bot.dmThreadId);
                          }
                        }}
                        className="tp-press inline-flex h-[24px] items-center gap-0.5 rounded-full px-2.5 transition-colors hover:bg-[var(--bg-hover)]"
                        style={{
                          background: "var(--bg-card)",
                          border: "0.5px solid var(--edge-hairline)",
                          fontSize: 11,
                          fontWeight: 550,
                          color: "var(--ink-primary)",
                        }}
                      >
                        <span>前往设置</span>
                        <ArrowUpRight size={11} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Clean Collapsible / Previewable 3pace.md Card */}
      <div
        className="flex flex-col gap-3 rounded-[16px] p-5"
        style={{ background: "var(--bg-card)", border: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <div
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px]"
              style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
            >
              <FileText size={14.5} style={{ color: "var(--ink-secondary)" }} />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-mono-code" style={{ fontSize: 13.5, fontWeight: 600, color: "var(--ink-primary)" }}>
                  3pace.md
                </span>
                <span style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>项目共享规范</span>
              </div>
              <div className="truncate" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                该项目内所有群聊与 Bot 自动挂载的共享规则上下文
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {mdExpanded ? (
              <>
                <SegmentedControl
                  size="sm"
                  value={mdMode}
                  onChange={setMdMode}
                  options={[
                    { value: "preview", label: "预览" },
                    { value: "edit", label: "编辑" },
                  ]}
                />
                {mdMode === "edit" || mdDirty ? (
                  <Button
                    size="xs"
                    variant={mdDirty ? "primary" : "secondary"}
                    onClick={async () => {
                      await updateProject(project.id, { sharedMarkdown: projMd });
                      setMdSaved(true);
                      window.setTimeout(() => setMdSaved(false), 1500);
                    }}
                  >
                    <Save size={12} />
                    {mdSaved ? "已同步" : "保存"}
                  </Button>
                ) : null}
              </>
            ) : null}

            <Button
              size="xs"
              variant="secondary"
              onClick={() => {
                if (!mdExpanded) {
                  setMdExpanded(true);
                  setMdMode("edit");
                } else {
                  setMdExpanded(false);
                }
              }}
            >
              {mdExpanded ? (
                <>
                  <ChevronUp size={12.5} /> 收起
                </>
              ) : (
                <>
                  <ChevronDown size={12.5} /> 展开编辑
                </>
              )}
            </Button>
          </div>
        </div>

        {!mdExpanded ? (
          <div
            onClick={() => {
              setMdExpanded(true);
              setMdMode("preview");
            }}
            className="max-h-[112px] overflow-hidden rounded-[12px] px-4 py-3 transition-colors hover:bg-[var(--bg-hover)]"
            style={{
              background: "var(--bg-elevated)",
              border: "0.5px solid var(--edge-hairline)",
              cursor: "pointer",
              maskImage: "linear-gradient(to bottom, #000 65%, transparent 100%)",
              WebkitMaskImage: "linear-gradient(to bottom, #000 65%, transparent 100%)",
            }}
            title="点击展开查看完整 3pace.md"
          >
            <SimpleMarkdownPreview markdown={projMd} />
          </div>
        ) : mdMode === "edit" ? (
          <textarea
            value={projMd}
            onChange={(e) => setProjMd(e.target.value)}
            rows={10}
            placeholder={`# ${project.name}\n\n- 项目的核心目标与术语约定\n- 代码仓库规范或沟通禁忌`}
            className="tp-textarea font-mono-code w-full rounded-[12px] p-3.5"
            style={{
              background: "var(--bg-elevated)",
              border: "0.5px solid var(--edge-hairline)",
              fontSize: 12.5,
              lineHeight: 1.6,
            }}
          />
        ) : (
          <div
            className="max-h-[320px] overflow-y-auto rounded-[12px] p-4"
            style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
          >
            <SimpleMarkdownPreview markdown={projMd} />
          </div>
        )}
      </div>

      {/* Calm Hairline Content Policy Switches */}
      <div
        className="flex flex-col gap-3 rounded-[16px] p-5"
        style={{ background: "var(--bg-card)", border: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <ShieldAlert size={14.5} style={{ color: "var(--ink-secondary)" }} />
              <span style={{ fontSize: 14, fontWeight: 600 }}>项目共享内容权限</span>
            </div>
            <div className="mt-0.5" style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
              对全体项目成员生效，成员调用各自电脑上的 Bot 时同样受服务端强校验约束。
            </div>
          </div>
          <Badge tone="neutral">服务端强校验</Badge>
        </div>

        <div
          className="flex flex-col divide-y overflow-hidden rounded-[12px]"
          style={{
            background: "var(--bg-elevated)",
            border: "0.5px solid var(--edge-hairline)",
            borderColor: "var(--edge-hairline)",
          }}
        >
          {(
            [
              ["allowMemberDocEdit", "允许成员改写文档"],
              ["allowMemberSheetWrite", "允许成员写入表格"],
              ["allowMemberMiniAppWrite", "允许成员操作小程序"],
              ["allowMemberExport", "允许导出数据与 CSV"],
              ["allowExternalShare", "允许向项目外分享内容"],
            ] as const
          ).map(([key, label]) => (
            <div
              key={key}
              className="flex items-center justify-between gap-3 px-4 py-2.5"
              style={{ borderColor: "var(--edge-hairline)" }}
            >
              <span style={{ fontSize: 13, color: "var(--ink-primary)" }}>{label}</span>
              <Switch
                checked={Boolean(project.contentPolicy?.[key])}
                onChange={(next) =>
                  void updateProject(project.id, {
                    contentPolicy: { ...project.contentPolicy, [key]: next },
                  })
                }
              />
            </div>
          ))}
        </div>
      </div>

      {/* Create Project Group Modal */}
      <Modal
        open={createGroupOpen}
        onClose={() => setCreateGroupOpen(false)}
        title="新建项目群聊"
        subtitle={`该群聊将自动归属到「${project.name}」，并拉入 ${effectiveProjectBotIds.length} 个项目 Bot 与 ${memberFriendIds.length} 位项目好友。`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setCreateGroupOpen(false)} disabled={creatingGroup}>
              取消
            </Button>
            <Button
              variant="primary"
              disabled={!newGroupName.trim() || creatingGroup}
              onClick={() => void handleCreateProjectGroup()}
            >
              {creatingGroup ? "创建中…" : "创建并进入群聊"}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1.5">
            <span style={{ fontSize: 12.5, color: "var(--ink-tertiary)" }}>群聊名称</span>
            <input
              autoFocus
              type="text"
              value={newGroupName}
              onChange={(e) => setNewGroupName(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && void handleCreateProjectGroup()}
              placeholder="例如：架构评审群 / 发布值班群"
              className="tp-input w-full"
            />
          </label>
        </div>
      </Modal>

      {/* Project Logo Editor Modal */}
      <ProjectLogoModal
        open={logoModalOpen}
        project={project}
        onClose={() => setLogoModalOpen(false)}
        onSave={async (patch) => {
          await updateProject(project.id, patch);
        }}
      />

      {/* Quick Create Bot Modal (auto-adds newly created bot into this project) */}
      <QuickCreateBotModal
        open={quickCreateBotOpen}
        onClose={() => setQuickCreateBotOpen(false)}
        subtitle={`创建后将自动加入「${project.name}」项目成员。`}
        onCreated={async (newBot) => {
          const nextAllIds = Array.from(new Set<string>([...effectiveProjectBotIds, newBot.id]));
          await updateProject(project.id, { botIds: nextAllIds, memberBotIds: nextAllIds });
        }}
      />

      {/* Invite Friends Modal */}
      <Modal
        open={inviteFriendsOpen}
        onClose={() => {
          if (!inviteBusy) setInviteFriendsOpen(false);
        }}
        title={`邀请好友加入「${project.name}」`}
        subtitle="受邀好友将获得本项目的共享文档、群聊与 3pace.md 协同上下文权限。"
        footer={
          <>
            <Button variant="ghost" disabled={inviteBusy} onClick={() => setInviteFriendsOpen(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              disabled={selectedInviteIds.length === 0 || inviteBusy}
              onClick={() => void handleConfirmInviteFriends()}
            >
              {inviteBusy
                ? "邀请中…"
                : selectedInviteIds.length > 0
                  ? `确认邀请 (${selectedInviteIds.length})`
                  : "确认邀请"}
            </Button>
          </>
        }
      >
        {nonMemberFriends.length === 0 ? (
          <div
            className="rounded-[12px] px-4 py-6 text-center"
            style={{
              background: "var(--bg-subtle)",
              border: "0.5px dashed var(--edge-hairline)",
              fontSize: 12.5,
              color: "var(--ink-muted)",
            }}
          >
            {snapshot.friends.length === 0
              ? "通讯录里还没有好友，请先在「通讯录 → 好友」中添加好友。"
              : "所有好友均已加入此项目。"}
          </div>
        ) : (
          <div className="flex max-h-[300px] flex-col gap-1.5 overflow-y-auto">
            {nonMemberFriends.map((fr) => {
              const checked = selectedInviteIds.includes(fr.id);
              const status = fr.status ?? "offline";
              const isOnline = status === "online";
              const isOffline = status === "offline";
              const lastSeen = isOffline ? formatFriendLastSeen(fr.lastSeenAt) : null;
              const statusText = isOnline
                ? "在线"
                : isOffline
                  ? lastSeen
                    ? `离线 · 最后在线 ${lastSeen}`
                    : "离线"
                  : "等待验证";
              const dotColor = isOnline
                ? "var(--status-online)"
                : isOffline
                  ? "var(--ink-muted)"
                  : "var(--status-warning)";
              return (
                <button
                  key={fr.id}
                  type="button"
                  onClick={() =>
                    setSelectedInviteIds((prev) =>
                      prev.includes(fr.id) ? prev.filter((id) => id !== fr.id) : [...prev, fr.id],
                    )
                  }
                  className="tp-press flex items-center justify-between gap-3 rounded-[11px] px-3 py-2.5 text-left transition-colors"
                  style={{
                    background: checked ? "var(--bg-elevated)" : "var(--bg-subtle)",
                    border: checked ? "0.5px solid var(--edge-strong)" : "0.5px solid transparent",
                  }}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="relative inline-flex shrink-0">
                      <PersonAvatar name={fr.name} avatarUrl={fr.avatarUrl} size={28} online={false} />
                      <span
                        style={{
                          position: "absolute",
                          right: -1,
                          bottom: -1,
                          width: 8,
                          height: 8,
                          borderRadius: "50%",
                          background: dotColor,
                          border: "1.5px solid var(--bg-elevated)",
                        }}
                      />
                    </span>
                    <div className="min-w-0">
                      <div className="truncate" style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}>
                        {fr.name}
                      </div>
                      <div className="tp-tabular truncate" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                        {statusText}
                        {fr.note ? ` · ${fr.note}` : ""}
                      </div>
                    </div>
                  </div>
                  <span
                    className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full"
                    style={{
                      background: checked ? "var(--status-online)" : "transparent",
                      border: checked ? "none" : "1px solid var(--edge-strong)",
                      color: checked ? "#ffffff" : "transparent",
                    }}
                  >
                    {checked ? <Check size={10} strokeWidth={2.8} /> : null}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </Modal>

      {/* Remove Friend Confirmation Modal */}
      <Modal
        open={Boolean(removeFriendTarget)}
        onClose={() => {
          if (!removeFriendBusy) setRemoveFriendTarget(null);
        }}
        title="移出项目协作好友"
        footer={
          <>
            <Button variant="ghost" disabled={removeFriendBusy} onClick={() => setRemoveFriendTarget(null)}>
              取消
            </Button>
            <Button
              variant="danger"
              disabled={removeFriendBusy}
              onClick={() => void handleConfirmRemoveFriend()}
            >
              {removeFriendBusy ? "移出中…" : "确认移出"}
            </Button>
          </>
        }
      >
        <p style={{ fontSize: 13.5, lineHeight: 1.6, color: "var(--ink-primary)", margin: 0 }}>
          确认将「{removeFriendTarget?.name ?? ""}」移出项目「{project.name}」？
        </p>
        <p className="mt-2" style={{ fontSize: 12, color: "var(--ink-tertiary)", marginBottom: 0 }}>
          移出后，该好友将不再作为本项目协作好友，可随时再次通过「+ 邀请好友」重新邀请。
        </p>
      </Modal>
    </div>
  );
}

interface P2pPeerSyncInfo {
  peerNodeId?: string;
  friendId?: string | null;
  status?: Friend["status"];
  online?: boolean;
  lastSeenAt?: number | null;
  lastSyncAt?: number | null;
  lastPullAt?: number | null;
  lastProbeAt?: number | null;
  consecutiveFailures?: number;
  outboxCount?: number;
}

type P2pSyncStatusExtended = P2pSyncStatusClient & {
  peers?: P2pPeerSyncInfo[];
  outboxCount?: number;
};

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

export function FriendInspector({
  friend,
  onOpenAdd,
  onDeleted,
}: {
  friend: Friend;
  onOpenAdd: () => void;
  onDeleted?: () => void;
}) {
  const { snapshot, openThread, updateGroup, refreshSnapshot } = useAppState();
  const [targetGroupId, setTargetGroupId] = useState<string>("");
  const [pullFeedback, setPullFeedback] = useState<string | null>(null);
  const [copiedIroh, setCopiedIroh] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [syncStatus, setSyncStatus] = useState<P2pSyncStatusExtended | null>(null);
  const [probingSync, setProbingSync] = useState(false);
  const [rcPolicy, setRcPolicy] = useState<FriendRemoteControlPolicy>(
    friend.remoteControlPolicy ?? "ask",
  );
  const [savingRcPolicy, setSavingRcPolicy] = useState(false);
  const [rcTarget, setRcTarget] = useState<RemoteScreenControlTarget | null>(null);

  const joinedGroups = useMemo(
    () => snapshot.groups.filter((g) => (g.memberFriendIds ?? []).includes(friend.id)),
    [snapshot.groups, friend.id],
  );
  const availableGroups = useMemo(
    () => snapshot.groups.filter((g) => !(g.memberFriendIds ?? []).includes(friend.id)),
    [snapshot.groups, friend.id],
  );

  const loadSyncStatus = useCallback(async () => {
    setProbingSync(true);
    try {
      const res = await desktopApi.fetchP2pSyncStatus();
      if (res) setSyncStatus(res as P2pSyncStatusExtended);
    } finally {
      setProbingSync(false);
    }
  }, []);

  useEffect(() => {
    setTargetGroupId(availableGroups[0]?.id ?? "");
    setPullFeedback(null);
    setConfirmDelete(false);
    setDeleting(false);
    setRcPolicy(friend.remoteControlPolicy ?? "ask");
  }, [friend.id, friend.remoteControlPolicy, availableGroups.length]);

  const handleChangeRcPolicy = async (next: FriendRemoteControlPolicy) => {
    if (savingRcPolicy || next === rcPolicy) return;
    setRcPolicy(next);
    setSavingRcPolicy(true);
    try {
      const res = await desktopApi.setFriendRemoteControlPolicy(friend.id, next);
      if (res.ok) {
        await refreshSnapshot();
      } else {
        setRcPolicy(friend.remoteControlPolicy ?? "ask");
      }
    } finally {
      setSavingRcPolicy(false);
    }
  };

  useEffect(() => {
    void loadSyncStatus();
  }, [friend.id, loadSyncStatus]);

  const handleRefreshPresence = async () => {
    await Promise.all([loadSyncStatus(), refreshSnapshot()]);
  };

  const handlePullIntoGroup = async () => {
    const group = availableGroups.find((g) => g.id === targetGroupId) ?? availableGroups[0];
    if (!group) return;
    await updateGroup(group.id, {
      memberFriendIds: [...(group.memberFriendIds ?? []), friend.id],
    });
    setPullFeedback(`已将 ${friend.name} 拉入「${group.name}」`);
    window.setTimeout(() => setPullFeedback(null), 2000);
  };

  const handleCopyNodeId = async () => {
    try {
      await navigator.clipboard.writeText(friend.irohNodeId ?? "");
      setCopiedIroh(true);
      window.setTimeout(() => setCopiedIroh(false), 1500);
    } catch {
      // ignore
    }
  };

  const handleDeleteFriend = async () => {
    if (deleting) return;
    setDeleting(true);
    try {
      const ok = await desktopApi.deleteFriend(friend.id);
      if (ok) {
        onDeleted?.();
        await refreshSnapshot();
      }
    } finally {
      setDeleting(false);
      setConfirmDelete(false);
    }
  };

  const peerSync = useMemo(() => {
    const peers = syncStatus?.peers;
    if (!Array.isArray(peers) || peers.length === 0) return null;
    const targetNode = (friend.irohNodeId ?? "").trim();
    return (
      peers.find((p) => p.friendId === friend.id) ??
      (targetNode
        ? peers.find((p) => {
            const candidate = (p.peerNodeId ?? "").trim();
            return Boolean(candidate) && (candidate === targetNode || targetNode.includes(candidate) || candidate.includes(targetNode));
          })
        : null) ??
      null
    );
  }, [syncStatus, friend.id, friend.irohNodeId]);

  const friendExt = friend as Friend & { bio?: string | null; removedByPeer?: boolean };
  const isRemovedByPeer = Boolean(friendExt.removedByPeer);
  const friendBio = friendExt.bio?.trim() || "";
  const effectiveStatus: Friend["status"] = friend.status ?? peerSync?.status ?? "offline";
  const isOnline = !isRemovedByPeer && effectiveStatus === "online";
  const isOffline = !isRemovedByPeer && effectiveStatus === "offline";

  const effectiveLastSeenAt = friend.lastSeenAt ?? peerSync?.lastSeenAt ?? null;
  const lastSeenText = formatFriendLastSeen(effectiveLastSeenAt);
  const effectiveLastSyncAt =
    (peerSync?.lastSyncAt && peerSync.lastSyncAt > 0 ? peerSync.lastSyncAt : null) ??
    (peerSync?.lastPullAt && peerSync.lastPullAt > 0 ? peerSync.lastPullAt : null) ??
    (syncStatus?.lastPullAt && syncStatus.lastPullAt > 0 ? syncStatus.lastPullAt : null);
  const lastSyncText = formatFriendLastSeen(effectiveLastSyncAt);

  const presenceDotColor = isRemovedByPeer
    ? "var(--status-danger)"
    : isOnline
      ? "var(--status-online)"
      : isOffline
        ? "var(--ink-muted)"
        : "var(--status-warning)";

  const presenceLabel = isRemovedByPeer
    ? "已解除好友"
    : isOnline
      ? "在线"
      : isOffline
        ? lastSeenText
          ? `离线 · 最后在线 ${lastSeenText}`
          : "离线"
        : effectiveStatus === "pending_in"
          ? "待你确认好友请求"
          : "等待对方通过验证";

  return (
    <div className="mx-auto flex w-full max-w-[880px] flex-col gap-5">
      {/* Friend Header Card */}
      <div
        className="flex flex-wrap items-center justify-between gap-4 rounded-[16px] p-5"
        style={{ background: "var(--bg-card)", border: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex items-center gap-4">
          <span className="relative inline-flex shrink-0">
            <PersonAvatar name={friend.name || "好友"} avatarUrl={friend.avatarUrl} size={52} online={false} />
            <span
              title={presenceLabel}
              style={{
                position: "absolute",
                right: -1,
                bottom: -1,
                width: 12,
                height: 12,
                borderRadius: "50%",
                background: presenceDotColor,
                border: "2.5px solid var(--bg-card)",
              }}
            />
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <span style={{ fontSize: 18.5, fontWeight: 500, letterSpacing: "-0.015em" }}>
                {friend.name || "未命名好友"}
              </span>
              <span
                className="tp-tabular inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5"
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-hairline)",
                  fontSize: 11.5,
                  fontWeight: 400,
                  color: isRemovedByPeer
                    ? "var(--status-danger)"
                    : isOnline
                      ? "var(--ink-primary)"
                      : "var(--ink-secondary)",
                }}
              >
                <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: presenceDotColor }} />
                <span>{presenceLabel}</span>
              </span>
            </div>
            {friendBio ? (
              <div className="mt-1" style={{ fontSize: 13, fontWeight: 400, color: "var(--ink-secondary)" }}>
                {friendBio}
              </div>
            ) : null}
            <div className={friendBio ? "mt-0.5" : "mt-1"} style={{ fontSize: 12.5, fontWeight: 400, color: "var(--ink-tertiary)" }}>
              {friend.note || "端到端加密直连联系人 · 无中心服务器留存记录"}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {confirmDelete ? (
            <>
              <Button size="sm" variant="ghost" disabled={deleting} onClick={() => setConfirmDelete(false)}>
                取消
              </Button>
              <Button size="sm" variant="danger" disabled={deleting} onClick={() => void handleDeleteFriend()}>
                <Trash2 size={13} />
                {deleting ? "删除中…" : "确认删除"}
              </Button>
            </>
          ) : (
            <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(true)}>
              <Trash2 size={13} /> 删除好友
            </Button>
          )}
          <Button size="sm" variant="secondary" onClick={onOpenAdd}>
            <UserPlus size={13} /> 添加新好友
          </Button>
          <Button size="sm" variant="primary" onClick={() => openThread(friend.dmThreadId)}>
            <MessageSquare size={13.5} /> 发私聊消息
          </Button>
        </div>
      </div>

      {/* 2-Column Calm Body: P2P Node Info & Quick Group Invite */}
      <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
        {/* P2P Connection Status & Node Ticket */}
        <div
          className="flex flex-col justify-between gap-4 rounded-[16px] p-5"
          style={{ background: "var(--bg-card)", border: "0.5px solid var(--edge-hairline)" }}
        >
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Radio size={14.5} style={{ color: isOnline ? "var(--status-online)" : "var(--ink-muted)" }} />
                <span style={{ fontSize: 14, fontWeight: 500 }}>Iroh P2P 端到端节点</span>
              </div>
              <div className="flex items-center gap-1.5">
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={probingSync}
                  onClick={() => void handleRefreshPresence()}
                  title="刷新在线状态与 P2P 同步状态"
                >
                  <RefreshCw size={11.5} className={probingSync ? "animate-spin" : ""} />
                  检测在线
                </Button>
                <Button size="xs" variant="secondary" onClick={() => void handleCopyNodeId()}>
                  {copiedIroh ? <Check size={12} /> : <Copy size={12} />}
                  {copiedIroh ? "已复制名片" : "复制名片"}
                </Button>
              </div>
            </div>

            {/* Crisp P2P Presence & Sync Status Strip */}
            <div
              className="grid grid-cols-3 overflow-hidden rounded-[12px]"
              style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
            >
              <div
                className="flex flex-col gap-0.5 px-3 py-2.5"
                style={{ borderRight: "0.5px solid var(--edge-hairline)" }}
              >
                <span style={{ fontSize: 10.5, fontWeight: 400, color: "var(--ink-muted)" }}>在线检测</span>
                <span
                  className="inline-flex items-center gap-1.5 truncate"
                  style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-primary)" }}
                >
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{ background: presenceDotColor }}
                  />
                  <span>{isOnline ? "在线" : isOffline ? "离线" : "待验证"}</span>
                </span>
              </div>

              <div
                className="flex flex-col gap-0.5 px-3 py-2.5"
                style={{ borderRight: "0.5px solid var(--edge-hairline)" }}
              >
                <span style={{ fontSize: 10.5, fontWeight: 400, color: "var(--ink-muted)" }}>最后在线</span>
                <span
                  className="tp-tabular truncate"
                  style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-secondary)" }}
                >
                  {isOnline ? "当前活跃" : lastSeenText ?? "尚未连线"}
                </span>
              </div>

              <div className="flex flex-col gap-0.5 px-3 py-2.5">
                <span style={{ fontSize: 10.5, fontWeight: 400, color: "var(--ink-muted)" }}>最后同步</span>
                <span
                  className="tp-tabular truncate"
                  style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-secondary)" }}
                >
                  {lastSyncText ?? (syncStatus?.backgroundPullRunning ? "后台监听中" : "等待同步")}
                </span>
              </div>
            </div>

            {peerSync && ((peerSync.outboxCount ?? 0) > 0 || (peerSync.consecutiveFailures ?? 0) > 0) ? (
              <div className="tp-tabular flex flex-wrap items-center gap-2" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                {(peerSync.outboxCount ?? 0) > 0 ? (
                  <span>待对方上线投递 {peerSync.outboxCount} 条消息</span>
                ) : null}
                {(peerSync.outboxCount ?? 0) > 0 && (peerSync.consecutiveFailures ?? 0) > 0 ? <span>·</span> : null}
                {(peerSync.consecutiveFailures ?? 0) > 0 ? (
                  <span>最近探测未响应 {peerSync.consecutiveFailures} 次</span>
                ) : null}
              </div>
            ) : null}

            <p style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-tertiary)", lineHeight: 1.55, margin: 0 }}>
              点对点 QUIC 通道直连。当你将自己的 Bot 拉入与 {friend.name} 的共同群聊时，Bot 仍运行在你的 Mac 上并受权限护栏保护。
            </p>
          </div>

          <div
            className="rounded-[12px] p-3.5"
            style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
          >
            <div style={{ fontSize: 11, color: "var(--ink-muted)", marginBottom: 4 }}>节点公钥标识 (Node ID)</div>
            <div className="font-mono-code break-all" style={{ fontSize: 12, color: "var(--ink-primary)" }}>
              {friend.irohNodeId || "未分配节点公钥"}
            </div>
          </div>
        </div>

        {/* Pull Into Group Quick Selector & Shared Groups */}
        <div
          className="flex flex-col justify-between gap-4 rounded-[16px] p-5"
          style={{ background: "var(--bg-card)", border: "0.5px solid var(--edge-hairline)" }}
        >
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-2">
              <Users size={14.5} style={{ color: "var(--ink-secondary)" }} />
              <span style={{ fontSize: 14, fontWeight: 600 }}>拉入群聊与共同协作</span>
            </div>

            {availableGroups.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2">
                <SelectMenu
                  value={targetGroupId || availableGroups[0]!.id}
                  onChange={setTargetGroupId}
                  options={availableGroups.map((g) => ({
                    value: g.id,
                    label: g.name,
                    description: `${(g.memberBotIds ?? []).length} 个 Bot · ${(g.memberFriendIds ?? []).length} 位好友`,
                  }))}
                  className="min-w-[180px] flex-1"
                />
                <Button size="sm" variant="primary" onClick={() => void handlePullIntoGroup()}>
                  <Plus size={13} /> 拉入群聊
                </Button>
              </div>
            ) : (
              <div
                className="rounded-[12px] px-3.5 py-2.5"
                style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)", fontSize: 12, color: "var(--ink-tertiary)" }}
              >
                {snapshot.groups.length === 0 ? "当前还没有群聊，可先新建一个群聊。" : `${friend.name} 已加入你当前的全部群聊。`}
              </div>
            )}

            {pullFeedback ? (
              <div style={{ fontSize: 12, color: "var(--status-online)" }}>{pullFeedback}</div>
            ) : null}
          </div>

          <div className="pt-3" style={{ borderTop: "0.5px solid var(--edge-hairline)" }}>
            <div style={{ fontSize: 11.5, fontWeight: 600, color: "var(--ink-tertiary)", marginBottom: 8 }}>
              共同所在的群聊 ({joinedGroups.length})
            </div>
            {joinedGroups.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {joinedGroups.map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    onClick={() => openThread(g.threadId)}
                    className="tp-press inline-flex items-center gap-1.5 rounded-full px-3 py-1 transition-colors hover:bg-[var(--bg-hover)]"
                    style={{
                      background: "var(--bg-elevated)",
                      border: "0.5px solid var(--edge-hairline)",
                      fontSize: 12,
                      color: "var(--ink-primary)",
                    }}
                  >
                    <Hash size={11.5} style={{ color: "var(--ink-tertiary)" }} />
                    <span>{g.name}</span>
                  </button>
                ))}
              </div>
            ) : (
              <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>暂未共同加入任何群聊</div>
            )}
          </div>
        </div>
      </div>

      {/* Remote Screen Control Section */}
      <div
        className="flex flex-col gap-4 rounded-[16px] p-5"
        style={{ background: "var(--bg-card)", border: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Monitor size={15} style={{ color: "var(--ink-secondary)" }} />
            <div>
              <div style={{ fontSize: 14, fontWeight: 500, color: "var(--ink-primary)" }}>
                远程屏幕控制
              </div>
              <div className="mt-0.5" style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
                通过 P2P 端到端加密通道远程协助或控制彼此的电脑屏幕
              </div>
            </div>
          </div>

          <Button
            size="sm"
            variant="primary"
            disabled={!isOnline}
            title={isOnline ? `向 ${friend.name} 发起远程屏幕控制` : "对方离线时无法发起远程控制"}
            onClick={() =>
              setRcTarget({
                mode: "peer",
                friendId: friend.id,
                friendName: friend.name || "好友",
              })
            }
          >
            <Monitor size={13.5} />
            <span>请求控制对方电脑</span>
          </Button>
        </div>

        <div
          className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] px-4 py-3"
          style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
        >
          <div className="min-w-0">
            <div style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
              允许 {friend.name || "该好友"} 控制我的电脑
            </div>
            <div className="mt-0.5" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
              {rcPolicy === "off"
                ? "已关闭：自动拒绝对方的远程控制请求。"
                : rcPolicy === "direct"
                  ? "信任直连：对方发起请求时直接接入，顶部始终保留一键断开安全栏。"
                  : "每次询问：对方请求时弹出审批提示，经你同意后方可接入。"}
            </div>
          </div>

          <div className="shrink-0">
            <SegmentedControl<FriendRemoteControlPolicy>
              value={rcPolicy}
              onChange={(val) => void handleChangeRcPolicy(val)}
              options={[
                { value: "off", label: "关闭" },
                { value: "ask", label: "每次询问" },
                { value: "direct", label: "信任直连" },
              ]}
            />
          </div>
        </div>
      </div>

      <RemoteScreenControlModal target={rcTarget} onClose={() => setRcTarget(null)} />
    </div>
  );
}
