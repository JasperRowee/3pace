import type {
  Bot,
  Friend,
  FriendRemoteControlPolicy,
  Group,
  Project,
  RemoteDebugPolicy,
  TeamPermissionDomain,
  TeamPermissionsConfig,
} from "@3pace/shared";
import {
  BotAvatar,
  Button,
  GroupAvatar,
  Modal,
  PersonAvatar,
  SelectMenu,
  Switch,
} from "@3pace/ui";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FolderKanban,
  FolderMinus,
  Hash,
  MessageSquare,
  Monitor,
  Plus,
  Radio,
  RefreshCw,
  Save,
  Settings2,
  Shield,
  Trash2,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ProjectLogo, ProjectLogoModal } from "../../components/ProjectLogo.tsx";
import {
  RemoteDebugPolicySelector,
  getRemoteDebugPolicyOption,
  resolveFriendRemoteDebugPolicy,
} from "../../components/RemoteDebugPolicySelector.tsx";
import { desktopApi, normalizeNodeId, type P2pSyncStatusClient } from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
import {
  RemoteScreenControlModal,
  type RemoteScreenControlTarget,
} from "../RemoteScreenControlModal.tsx";

const CORE_PERMISSION_DOMAINS: ReadonlyArray<{
  key: TeamPermissionDomain;
  label: string;
  desc: string;
}> = [
  { key: "edit_content", label: "文件与内容编辑", desc: "Bot 修改项目文档或代码文件" },
  { key: "code_system", label: "代码与系统执行", desc: "Bot 运行终端命令或脚本" },
  { key: "external_comms", label: "对外沟通与发布", desc: "对外发送消息、邮件或发布内容" },
  { key: "finance_trade", label: "资金与交易执行", desc: "涉及支付、下单或资产操作" },
  { key: "sensitive_admin", label: "敏感删除与配置", desc: "删除文件、变更权限或关键配置" },
];

function buildNormalizedPermissions(project: Project): TeamPermissionsConfig {
  const existing = project.permissions;
  return {
    memberRoles: { ...(existing?.memberRoles ?? {}) },
    memberGrants: { ...(existing?.memberGrants ?? {}) },
    multisigRules: { ...(existing?.multisigRules ?? {}) },
    customRules: [...(existing?.customRules ?? [])],
    updatedAt: existing?.updatedAt,
  };
}

export interface GroupManagementModalProps {
  open: boolean;
  groupId: string | null;
  onClose: () => void;
  onInspectBot?: (botId: string) => void;
}

export function GroupManagementModal({
  open,
  groupId,
  onClose,
  onInspectBot,
}: GroupManagementModalProps) {
  const { snapshot, updateGroup, openThread, refreshSnapshot } = useAppState();

  const group = useMemo<Group | null>(() => {
    if (!groupId) return null;
    return snapshot.groups.find((g) => g.id === groupId) ?? null;
  }, [groupId, snapshot.groups]);

  const [draftName, setDraftName] = useState("");
  const [savingName, setSavingName] = useState(false);
  const [savingProject, setSavingProject] = useState(false);
  const [memberBusyId, setMemberBusyId] = useState<string | null>(null);
  const [addPickerOpen, setAddPickerOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (!open || !group) return;
    setDraftName(group.name ?? "");
    setSavingName(false);
    setSavingProject(false);
    setMemberBusyId(null);
    setAddPickerOpen(false);
    setConfirmDelete(false);
    setDeleting(false);
  }, [open, group?.id]);

  const memberFriends = useMemo(() => {
    if (!group) return [];
    const set = new Set(group.memberFriendIds ?? []);
    return snapshot.friends.filter((f) => set.has(f.id));
  }, [group, snapshot.friends]);

  const memberBots = useMemo(() => {
    if (!group) return [];
    const set = new Set(group.memberBotIds ?? []);
    return snapshot.bots.filter((b) => set.has(b.id));
  }, [group, snapshot.bots]);

  const addableFriends = useMemo(() => {
    if (!group) return [];
    const set = new Set(group.memberFriendIds ?? []);
    return snapshot.friends.filter((f) => !set.has(f.id));
  }, [group, snapshot.friends]);

  const addableBots = useMemo(() => {
    if (!group) return [];
    const set = new Set(group.memberBotIds ?? []);
    return snapshot.bots.filter((b) => !b.isRemoteFriendBot && !set.has(b.id));
  }, [group, snapshot.bots]);

  const nameDirty = Boolean(group && draftName.trim() && draftName.trim() !== group.name);

  const handleSaveName = async () => {
    if (!group || !nameDirty || savingName) return;
    setSavingName(true);
    try {
      await updateGroup(group.id, { name: draftName.trim() });
    } finally {
      setSavingName(false);
    }
  };

  const handleProjectChange = async (nextProjectId: string) => {
    if (!group || savingProject) return;
    setSavingProject(true);
    try {
      await desktopApi.updateGroupProject(group.id, nextProjectId || null);
      await refreshSnapshot();
    } finally {
      setSavingProject(false);
    }
  };

  const handleAddFriend = async (friendId: string) => {
    if (!group || memberBusyId) return;
    setMemberBusyId(`friend:${friendId}`);
    try {
      const next = Array.from(new Set([...(group.memberFriendIds ?? []), friendId]));
      await updateGroup(group.id, { memberFriendIds: next });
    } finally {
      setMemberBusyId(null);
    }
  };

  const handleRemoveFriend = async (friendId: string) => {
    if (!group || memberBusyId) return;
    setMemberBusyId(`friend:${friendId}`);
    try {
      const next = (group.memberFriendIds ?? []).filter((id) => id !== friendId);
      await updateGroup(group.id, { memberFriendIds: next });
    } finally {
      setMemberBusyId(null);
    }
  };

  const handleAddBot = async (botId: string) => {
    if (!group || memberBusyId) return;
    setMemberBusyId(`bot:${botId}`);
    try {
      const next = Array.from(new Set([...(group.memberBotIds ?? []), botId]));
      await updateGroup(group.id, { memberBotIds: next });
    } finally {
      setMemberBusyId(null);
    }
  };

  const handleRemoveBot = async (botId: string) => {
    if (!group || memberBusyId) return;
    setMemberBusyId(`bot:${botId}`);
    try {
      const next = (group.memberBotIds ?? []).filter((id) => id !== botId);
      await updateGroup(group.id, { memberBotIds: next });
    } finally {
      setMemberBusyId(null);
    }
  };

  const handleDeleteGroup = async () => {
    if (!group || deleting) return;
    setDeleting(true);
    try {
      await desktopApi.deleteGroup(group.id);
      await refreshSnapshot();
      onClose();
    } finally {
      setDeleting(false);
    }
  };

  const totalMembers = 1 + memberFriends.length + memberBots.length;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={group ? `管理群聊 · ${group.name}` : "管理群聊"}
      widthClass="max-w-[540px]"
      footer={
        group ? (
          <div className="flex w-full items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              {confirmDelete ? (
                <>
                  <span style={{ fontSize: 12, fontWeight: 550, color: "var(--status-danger)" }}>
                    确认删除群聊？
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={deleting}
                    onClick={() => setConfirmDelete(false)}
                  >
                    取消
                  </Button>
                  <Button
                    variant="danger"
                    size="sm"
                    disabled={deleting}
                    onClick={() => void handleDeleteGroup()}
                  >
                    {deleting ? "删除中…" : "确认删除"}
                  </Button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  className="tp-press inline-flex cursor-pointer items-center gap-1.5 rounded-[9px] px-2.5 py-1.5 text-[12px] font-medium transition-colors hover:bg-[color-mix(in_srgb,var(--status-danger)_8%,transparent)]"
                  style={{
                    background: "transparent",
                    color: "var(--status-danger)",
                    border: "0.5px solid color-mix(in srgb, var(--status-danger) 28%, transparent)",
                  }}
                >
                  <Trash2 size={12.5} />
                  <span>删除群聊</span>
                </button>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Button variant="ghost" onClick={onClose}>
                关闭
              </Button>
              <Button
                variant="primary"
                onClick={() => {
                  openThread(group.threadId);
                  onClose();
                }}
              >
                <MessageSquare size={13} />
                进群聊天
              </Button>
            </div>
          </div>
        ) : (
          <Button variant="ghost" onClick={onClose}>
            关闭
          </Button>
        )
      }
    >
      {!group ? (
        <div className="py-8 text-center" style={{ fontSize: 13, color: "var(--ink-tertiary)" }}>
          未找到该群聊
        </div>
      ) : (
        <div className="flex flex-col gap-3.5">
          {/* Group Name + Project */}
          <div
            className="flex flex-col gap-3 rounded-[14px] p-3.5"
            style={{
              background: "var(--bg-elevated)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <div className="flex items-center gap-3">
              {memberBots.length > 0 ? (
                <GroupAvatar members={memberBots} size={42} label={group.name} />
              ) : (
                <span
                  className="flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-[12px]"
                  style={{
                    background: "var(--bg-subtle)",
                    color: "var(--ink-secondary)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <Hash size={17} />
                </span>
              )}
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <input
                  type="text"
                  value={draftName}
                  onChange={(e) => setDraftName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && nameDirty) {
                      e.preventDefault();
                      void handleSaveName();
                    }
                  }}
                  placeholder="群聊名称"
                  className="tp-input h-9 min-w-0 flex-1 text-[13.5px] font-medium"
                />
                {nameDirty ? (
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={savingName}
                    onClick={() => void handleSaveName()}
                  >
                    <Save size={12.5} />
                    {savingName ? "保存中…" : "保存"}
                  </Button>
                ) : null}
              </div>
            </div>

            <div
              className="flex items-center justify-between gap-3 pt-2.5"
              style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
            >
              <span className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--ink-secondary)]">
                <FolderKanban size={13} className="text-[var(--ink-tertiary)]" />
                所属项目
              </span>
              <select
                value={group.projectId ?? ""}
                disabled={savingProject}
                onChange={(e) => void handleProjectChange(e.target.value)}
                className="tp-input h-8 max-w-[240px] flex-1 text-[12px]"
              >
                <option value="">独立群聊（不归属项目）</option>
                {snapshot.projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Group Members */}
          <div
            className="flex flex-col gap-2.5 rounded-[14px] p-3.5"
            style={{
              background: "var(--bg-elevated)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--ink-primary)]">
                <Users size={13.5} className="text-[var(--ink-tertiary)]" />
                群成员（{totalMembers}）
              </span>
              {(addableFriends.length > 0 || addableBots.length > 0) ? (
                <button
                  type="button"
                  onClick={() => setAddPickerOpen((v) => !v)}
                  className="tp-press inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-1 text-[11.5px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
                  style={{
                    background: "var(--bg-elevated)",
                    color: "var(--ink-primary)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  {addPickerOpen ? <X size={11.5} /> : <Plus size={11.5} />}
                  <span>{addPickerOpen ? "收起" : "添加成员"}</span>
                </button>
              ) : null}
            </div>

            {addPickerOpen && (addableFriends.length > 0 || addableBots.length > 0) ? (
              <div
                className="flex flex-col gap-2 rounded-[10px] p-2.5"
                style={{
                  background: "var(--bg-canvas)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                {addableFriends.length > 0 ? (
                  <div className="flex flex-col gap-1">
                    <span className="text-[11px] font-medium text-[var(--ink-muted)]">可添加好友</span>
                    <div className="flex flex-wrap gap-1.5">
                      {addableFriends.map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          disabled={Boolean(memberBusyId)}
                          onClick={() => void handleAddFriend(f.id)}
                          className="tp-press inline-flex cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-1 text-[11.5px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                          style={{
                            background: "var(--bg-elevated)",
                            border: "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          <PersonAvatar name={f.name} avatarUrl={f.avatarUrl} size={16} />
                          <span>{f.name}</span>
                          <Plus size={11} className="text-[var(--ink-muted)]" />
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}
                {addableBots.length > 0 ? (
                  <div className="flex flex-col gap-1">
                    <span className="text-[11px] font-medium text-[var(--ink-muted)]">可添加机器人</span>
                    <div className="flex flex-wrap gap-1.5">
                      {addableBots.map((b) => (
                        <button
                          key={b.id}
                          type="button"
                          disabled={Boolean(memberBusyId)}
                          onClick={() => void handleAddBot(b.id)}
                          className="tp-press inline-flex cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-1 text-[11.5px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                          style={{
                            background: "var(--bg-elevated)",
                            border: "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          <BotAvatar bot={b} size={16} title={null} />
                          <span>{b.name}</span>
                          <Plus size={11} className="text-[var(--ink-muted)]" />
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}

            <div className="flex max-h-[240px] flex-col divide-y divide-[var(--edge-hairline)] overflow-y-auto">
              {/* Self */}
              <div className="flex items-center justify-between gap-2 py-2">
                <div className="flex min-w-0 items-center gap-2.5">
                  <PersonAvatar
                    name={snapshot.me.name || "我"}
                    avatarUrl={snapshot.me.avatarUrl}
                    size={26}
                  />
                  <span className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                    {snapshot.me.name || "我"}
                  </span>
                  <span className="rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--ink-tertiary)]">
                    我
                  </span>
                </div>
              </div>

              {/* Friends */}
              {memberFriends.map((f) => {
                const busy = memberBusyId === `friend:${f.id}`;
                return (
                  <div key={f.id} className="flex items-center justify-between gap-2 py-2">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <PersonAvatar
                        name={f.name}
                        avatarUrl={f.avatarUrl}
                        size={26}
                        online={f.status === "online"}
                      />
                      <span className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                        {f.name}
                      </span>
                      <span className="rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--ink-tertiary)]">
                        好友
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleRemoveFriend(f.id)}
                      className="shrink-0 cursor-pointer rounded-full border-0 bg-transparent px-2 py-0.5 text-[11px] text-[var(--ink-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--status-danger)]"
                    >
                      {busy ? "移出中…" : "移出"}
                    </button>
                  </div>
                );
              })}

              {/* Bots */}
              {memberBots.map((b) => {
                const busy = memberBusyId === `bot:${b.id}`;
                return (
                  <div key={b.id} className="flex items-center justify-between gap-2 py-2">
                    <button
                      type="button"
                      onClick={() => onInspectBot?.(b.id)}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 border-0 bg-transparent p-0 text-left outline-none"
                    >
                      <BotAvatar bot={b} size={26} title={null} />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                          {b.name}
                        </div>
                        {b.model ? (
                          <div className="truncate text-[10.5px] text-[var(--ink-muted)]">
                            {b.model}
                          </div>
                        ) : null}
                      </div>
                    </button>
                    {!b.isRemoteFriendBot ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleRemoveBot(b.id)}
                        className="shrink-0 cursor-pointer rounded-full border-0 bg-transparent px-2 py-0.5 text-[11px] text-[var(--ink-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--status-danger)]"
                      >
                        {busy ? "移出中…" : "移出"}
                      </button>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
}

export function ProjectInspector({
  project,
  onInspectBot,
  onManageGroup,
  onDeleted,
}: {
  project: Project;
  onInspectBot?: (botId: string) => void;
  onManageGroup?: (groupId: string) => void;
  onDeleted?: () => void;
}) {
  const { snapshot, updateProject, updateGroup, updateBot, openThread, refreshSnapshot } =
    useAppState();

  // Header inline edit
  const [draftName, setDraftName] = useState(project.name ?? "");
  const [draftDesc, setDraftDesc] = useState(project.description ?? "");
  const [savingMeta, setSavingMeta] = useState(false);
  const [logoModalOpen, setLogoModalOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // Members inline picker
  const [addMemberOpen, setAddMemberOpen] = useState(false);
  const [memberBusyId, setMemberBusyId] = useState<string | null>(null);

  // Groups inline actions
  const [linkGroupOpen, setLinkGroupOpen] = useState(false);
  const [newGroupOpen, setNewGroupOpen] = useState(false);
  const [newGroupName, setNewGroupName] = useState("");
  const [groupBusyId, setGroupBusyId] = useState<string | null>(null);
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [localManagedGroupId, setLocalManagedGroupId] = useState<string | null>(null);
  const linkGroupRef = useRef<HTMLDivElement | null>(null);

  // Collapsible Rules & Permissions (inline at bottom, collapsed by default)
  const [rulesOpen, setRulesOpen] = useState(false);
  const [projMd, setProjMd] = useState(project.sharedMarkdown ?? "");
  const [mdSaving, setMdSaving] = useState(false);
  const [mdSaved, setMdSaved] = useState(false);
  const [optimisticPerms, setOptimisticPerms] = useState<TeamPermissionsConfig | null>(null);
  const [permBusyKey, setPermBusyKey] = useState<string | null>(null);

  useEffect(() => {
    setDraftName(project.name ?? "");
    setDraftDesc(project.description ?? "");
    setProjMd(project.sharedMarkdown ?? "");
    setMdSaved(false);
    setConfirmDelete(false);
    setDeleting(false);
    setAddMemberOpen(false);
    setLinkGroupOpen(false);
    setNewGroupOpen(false);
    setNewGroupName("");
    setRulesOpen(false);
    setOptimisticPerms(null);
  }, [project.id, project.name, project.description, project.sharedMarkdown]);

  useEffect(() => {
    if (!linkGroupOpen) return;
    const onDown = (e: MouseEvent) => {
      if (linkGroupRef.current?.contains(e.target as Node | null)) return;
      setLinkGroupOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [linkGroupOpen]);

  const projectGroups = useMemo(
    () => snapshot.groups.filter((g) => !g.removedByPeer && g.projectId === project.id),
    [snapshot.groups, project.id],
  );
  const linkableGroups = useMemo(
    () => snapshot.groups.filter((g) => !g.removedByPeer && g.projectId !== project.id),
    [snapshot.groups, project.id],
  );

  const teamBotIdSet = useMemo(
    () => new Set<string>([...(project.botIds ?? []), ...(project.memberBotIds ?? [])]),
    [project.botIds, project.memberBotIds],
  );
  const teamBots = useMemo(
    () =>
      snapshot.bots.filter(
        (b) => teamBotIdSet.has(b.id) || b.exclusiveProjectId === project.id,
      ),
    [snapshot.bots, teamBotIdSet, project.id],
  );
  const availableBots = useMemo(
    () =>
      snapshot.bots.filter(
        (b) => !b.isRemoteFriendBot && !teamBotIdSet.has(b.id) && b.exclusiveProjectId !== project.id,
      ),
    [snapshot.bots, teamBotIdSet, project.id],
  );
  const effectiveBotIds = useMemo(() => teamBots.map((b) => b.id), [teamBots]);

  const memberFriendIds = project.memberFriendIds ?? [];
  const projectFriends = useMemo(
    () => snapshot.friends.filter((f) => memberFriendIds.includes(f.id)),
    [snapshot.friends, memberFriendIds],
  );
  const availableFriends = useMemo(
    () => snapshot.friends.filter((f) => !memberFriendIds.includes(f.id)),
    [snapshot.friends, memberFriendIds],
  );

  const normalizedPerms = useMemo(
    () => optimisticPerms ?? buildNormalizedPermissions(project),
    [optimisticPerms, project],
  );

  const metaDirty =
    draftName.trim() !== (project.name ?? "").trim() ||
    draftDesc.trim() !== (project.description ?? "").trim();

  const handleSaveMeta = async () => {
    if (!metaDirty || !draftName.trim() || savingMeta) return;
    setSavingMeta(true);
    try {
      await updateProject(project.id, {
        name: draftName.trim(),
        description: draftDesc.trim(),
      });
    } finally {
      setSavingMeta(false);
    }
  };

  const handleDeleteProject = async () => {
    if (deleting) return;
    setDeleting(true);
    try {
      await desktopApi.deleteProject(project.id);
      await refreshSnapshot();
      onDeleted?.();
    } finally {
      setDeleting(false);
    }
  };

  const handleAddFriend = async (friendId: string) => {
    if (memberBusyId) return;
    setMemberBusyId(`friend:${friendId}`);
    try {
      const next = Array.from(new Set([...memberFriendIds, friendId]));
      await updateProject(project.id, { memberFriendIds: next });
    } finally {
      setMemberBusyId(null);
    }
  };

  const handleRemoveFriend = async (friendId: string) => {
    if (memberBusyId) return;
    setMemberBusyId(`friend:${friendId}`);
    try {
      const next = memberFriendIds.filter((id) => id !== friendId);
      await updateProject(project.id, { memberFriendIds: next });
      for (const grp of projectGroups) {
        if ((grp.memberFriendIds ?? []).includes(friendId)) {
          await updateGroup(grp.id, {
            memberFriendIds: (grp.memberFriendIds ?? []).filter((id) => id !== friendId),
          });
        }
      }
    } finally {
      setMemberBusyId(null);
    }
  };

  const handleAddBot = async (botId: string) => {
    if (memberBusyId) return;
    setMemberBusyId(`bot:${botId}`);
    try {
      const next = Array.from(new Set([...effectiveBotIds, botId]));
      await updateProject(project.id, { botIds: next, memberBotIds: next });
    } finally {
      setMemberBusyId(null);
    }
  };

  const handleRemoveBot = async (botId: string) => {
    if (memberBusyId) return;
    const target = snapshot.bots.find((b) => b.id === botId);
    if (!target || target.isRemoteFriendBot) return;
    setMemberBusyId(`bot:${botId}`);
    try {
      const next = effectiveBotIds.filter((id) => id !== botId);
      if (target.exclusiveProjectId === project.id) {
        await updateBot(botId, { exclusiveProjectId: null });
      }
      await updateProject(project.id, { botIds: next, memberBotIds: next });
    } finally {
      setMemberBusyId(null);
    }
  };

  const handleLinkGroup = async (groupId: string) => {
    if (groupBusyId) return;
    setGroupBusyId(groupId);
    try {
      await desktopApi.updateGroupProject(groupId, project.id);
      await refreshSnapshot();
      setLinkGroupOpen(false);
    } finally {
      setGroupBusyId(null);
    }
  };

  const handleUnlinkGroup = async (groupId: string) => {
    if (groupBusyId) return;
    setGroupBusyId(groupId);
    try {
      await desktopApi.updateGroupProject(groupId, null);
      await refreshSnapshot();
    } finally {
      setGroupBusyId(null);
    }
  };

  const handleCreateProjectGroup = async () => {
    const trimmed = newGroupName.trim();
    if (!trimmed || creatingGroup) return;
    setCreatingGroup(true);
    try {
      await desktopApi.createGroup({
        name: trimmed,
        projectId: project.id,
        memberFriendIds,
        memberBotIds: effectiveBotIds,
      });
      await refreshSnapshot();
      setNewGroupName("");
      setNewGroupOpen(false);
    } finally {
      setCreatingGroup(false);
    }
  };

  const handleToggleDomainApproval = async (domain: TeamPermissionDomain, requireApproval: boolean) => {
    if (permBusyKey) return;
    setPermBusyKey(domain);
    const nextMultisig = { ...(normalizedPerms.multisigRules ?? {}) };
    if (requireApproval) {
      nextMultisig[domain] = { requiredApprovals: 2 };
    } else {
      delete nextMultisig[domain];
    }
    const nextPerms: TeamPermissionsConfig = {
      ...normalizedPerms,
      multisigRules: nextMultisig,
      updatedAt: Date.now(),
    };
    setOptimisticPerms(nextPerms);
    try {
      await desktopApi.updateProjectPermissions(project.id, nextPerms);
      await refreshSnapshot();
    } finally {
      setPermBusyKey(null);
    }
  };

  const handleSaveMarkdown = async () => {
    if (mdSaving) return;
    setMdSaving(true);
    setMdSaved(false);
    try {
      await updateProject(project.id, { sharedMarkdown: projMd });
      setMdSaved(true);
      window.setTimeout(() => setMdSaved(false), 1800);
    } finally {
      setMdSaving(false);
    }
  };

  const totalMembers = 1 + projectFriends.length + teamBots.length;

  return (
    <div className="flex flex-col gap-3.5">
      {/* 1. Header: Project Logo + Inline Name & Description + Delete Project */}
      <div
        className="flex flex-col gap-3 rounded-[14px] p-4"
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        <div className="flex items-start gap-3">
          <button
            type="button"
            title="更换项目图标"
            onClick={() => setLogoModalOpen(true)}
            className="tp-press shrink-0 cursor-pointer border-0 bg-transparent p-0 outline-none"
          >
            <ProjectLogo project={project} size={46} />
          </button>

          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <input
              type="text"
              value={draftName}
              onChange={(e) => setDraftName(e.target.value)}
              placeholder="项目名称"
              className="tp-input h-9 w-full text-[14.5px] font-semibold"
            />
            <input
              type="text"
              value={draftDesc}
              onChange={(e) => setDraftDesc(e.target.value)}
              placeholder="添加项目简介（可选）…"
              className="tp-input h-8 w-full text-[12.5px]"
            />
          </div>
        </div>

        <div
          className="flex flex-wrap items-center justify-between gap-2 pt-2.5"
          style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
        >
          <div className="flex items-center gap-1.5">
            {confirmDelete ? (
              <>
                <span style={{ fontSize: 12, fontWeight: 550, color: "var(--status-danger)" }}>
                  确认删除项目「{project.name}」？
                </span>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={deleting}
                  onClick={() => setConfirmDelete(false)}
                >
                  取消
                </Button>
                <Button
                  size="xs"
                  variant="danger"
                  disabled={deleting}
                  onClick={() => void handleDeleteProject()}
                >
                  {deleting ? "删除中…" : "确认删除"}
                </Button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                className="tp-press inline-flex cursor-pointer items-center gap-1 rounded-[8px] px-2 py-1 text-[11.5px] font-medium transition-colors hover:bg-[color-mix(in_srgb,var(--status-danger)_8%,transparent)]"
                style={{
                  background: "transparent",
                  color: "var(--status-danger)",
                  border: "0.5px solid color-mix(in srgb, var(--status-danger) 24%, transparent)",
                }}
              >
                <Trash2 size={11.5} />
                <span>删除项目</span>
              </button>
            )}
          </div>

          {metaDirty ? (
            <Button
              size="sm"
              variant="primary"
              disabled={savingMeta || !draftName.trim()}
              onClick={() => void handleSaveMeta()}
            >
              <Save size={12.5} />
              {savingMeta ? "保存中…" : "保存修改"}
            </Button>
          ) : null}
        </div>
      </div>

      {/* 2. Project Members (People + Bots) */}
      <div
        className="flex flex-col gap-2.5 rounded-[14px] p-4"
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--ink-primary)]">
            <Users size={14} className="text-[var(--ink-tertiary)]" />
            项目成员（{totalMembers}）
          </span>
          {(availableFriends.length > 0 || availableBots.length > 0) ? (
            <button
              type="button"
              onClick={() => setAddMemberOpen((v) => !v)}
              className="tp-press inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-1 text-[11.5px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
              style={{
                background: "var(--bg-elevated)",
                color: "var(--ink-primary)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              {addMemberOpen ? <X size={11.5} /> : <Plus size={11.5} />}
              <span>{addMemberOpen ? "收起" : "添加成员"}</span>
            </button>
          ) : null}
        </div>

        {addMemberOpen && (availableFriends.length > 0 || availableBots.length > 0) ? (
          <div
            className="flex flex-col gap-2 rounded-[10px] p-2.5"
            style={{
              background: "var(--bg-canvas)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            {availableFriends.length > 0 ? (
              <div className="flex flex-col gap-1">
                <span className="text-[11px] font-medium text-[var(--ink-muted)]">添加好友</span>
                <div className="flex flex-wrap gap-1.5">
                  {availableFriends.map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      disabled={Boolean(memberBusyId)}
                      onClick={() => void handleAddFriend(f.id)}
                      className="tp-press inline-flex cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-1 text-[11.5px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                      style={{
                        background: "var(--bg-elevated)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      <PersonAvatar name={f.name} avatarUrl={f.avatarUrl} size={16} />
                      <span>{f.name}</span>
                      <Plus size={11} className="text-[var(--ink-muted)]" />
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {availableBots.length > 0 ? (
              <div className="flex flex-col gap-1">
                <span className="text-[11px] font-medium text-[var(--ink-muted)]">添加机器人</span>
                <div className="flex flex-wrap gap-1.5">
                  {availableBots.map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      disabled={Boolean(memberBusyId)}
                      onClick={() => void handleAddBot(b.id)}
                      className="tp-press inline-flex cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-1 text-[11.5px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                      style={{
                        background: "var(--bg-elevated)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      <BotAvatar bot={b} size={16} title={null} />
                      <span>{b.name}</span>
                      <Plus size={11} className="text-[var(--ink-muted)]" />
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="flex flex-col divide-y divide-[var(--edge-hairline)]">
          {/* Owner (me) */}
          <div className="flex items-center justify-between gap-2 py-2">
            <div className="flex min-w-0 items-center gap-2.5">
              <PersonAvatar
                name={snapshot.me.name || "我"}
                avatarUrl={snapshot.me.avatarUrl}
                size={26}
              />
              <span className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                {snapshot.me.name || "我"}
              </span>
              <span className="rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--ink-tertiary)]">
                主人
              </span>
            </div>
          </div>

          {/* Friends */}
          {projectFriends.map((f) => {
            const busy = memberBusyId === `friend:${f.id}`;
            return (
              <div key={f.id} className="flex items-center justify-between gap-2 py-2">
                <div className="flex min-w-0 items-center gap-2.5">
                  <PersonAvatar
                    name={f.name}
                    avatarUrl={f.avatarUrl}
                    size={26}
                    online={f.status === "online"}
                  />
                  <span className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                    {f.name}
                  </span>
                  <span className="rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--ink-tertiary)]">
                    好友
                  </span>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleRemoveFriend(f.id)}
                  className="shrink-0 cursor-pointer rounded-full border-0 bg-transparent px-2 py-0.5 text-[11px] text-[var(--ink-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--status-danger)]"
                >
                  {busy ? "移出中…" : "移出"}
                </button>
              </div>
            );
          })}

          {/* Bots */}
          {teamBots.map((b) => {
            const busy = memberBusyId === `bot:${b.id}`;
            return (
              <div key={b.id} className="flex items-center justify-between gap-2 py-2">
                <button
                  type="button"
                  onClick={() => onInspectBot?.(b.id)}
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 border-0 bg-transparent p-0 text-left outline-none"
                >
                  <BotAvatar bot={b} size={26} title={null} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                      {b.name}
                    </div>
                    {b.model ? (
                      <div className="truncate text-[10.5px] text-[var(--ink-muted)]">
                        {b.model}
                      </div>
                    ) : null}
                  </div>
                </button>
                {!b.isRemoteFriendBot ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleRemoveBot(b.id)}
                    className="shrink-0 cursor-pointer rounded-full border-0 bg-transparent px-2 py-0.5 text-[11px] text-[var(--ink-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--status-danger)]"
                  >
                    {busy ? "移出中…" : "移出"}
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>

      {/* 3. Linked Groups */}
      <div
        className="flex flex-col gap-2.5 rounded-[14px] p-4"
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--ink-primary)]">
            <Hash size={14} className="text-[var(--ink-tertiary)]" />
            关联群聊（{projectGroups.length}）
          </span>
          <div className="flex items-center gap-1.5">
            {linkableGroups.length > 0 ? (
              <div className="relative" ref={linkGroupRef}>
                <button
                  type="button"
                  onClick={() => setLinkGroupOpen((v) => !v)}
                  className="tp-press inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-1 text-[11.5px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
                  style={{
                    background: "var(--bg-elevated)",
                    color: "var(--ink-secondary)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <Plus size={11.5} />
                  <span>关联已有群聊</span>
                </button>
                {linkGroupOpen ? (
                  <div
                    className="absolute right-0 top-full z-30 mt-1.5 w-[220px] rounded-[12px] p-1.5"
                    style={{
                      background: "var(--bg-elevated)",
                      border: "0.5px solid var(--edge-strong)",
                      boxShadow: "var(--shadow-popover)",
                    }}
                  >
                    <div className="flex max-h-[180px] flex-col gap-0.5 overflow-y-auto">
                      {linkableGroups.map((g) => (
                        <button
                          key={g.id}
                          type="button"
                          disabled={Boolean(groupBusyId)}
                          onClick={() => void handleLinkGroup(g.id)}
                          className="flex w-full cursor-pointer items-center gap-2 rounded-[8px] border-0 bg-transparent px-2 py-1.5 text-left text-[12px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                        >
                          <Hash size={12} className="shrink-0 text-[var(--ink-tertiary)]" />
                          <span className="truncate">{g.name}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}

            <button
              type="button"
              onClick={() => setNewGroupOpen((v) => !v)}
              className="tp-press inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-1 text-[11.5px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
              style={{
                background: "var(--bg-elevated)",
                color: "var(--ink-primary)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              <Plus size={11.5} />
              <span>新建项目群</span>
            </button>
          </div>
        </div>

        {newGroupOpen ? (
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={newGroupName}
              onChange={(e) => setNewGroupName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void handleCreateProjectGroup();
                }
              }}
              placeholder="输入新群聊名称…"
              className="tp-input h-8 min-w-0 flex-1 text-[12.5px]"
              autoFocus
            />
            <Button
              size="sm"
              variant="primary"
              disabled={creatingGroup || !newGroupName.trim()}
              onClick={() => void handleCreateProjectGroup()}
            >
              {creatingGroup ? "创建中…" : "创建"}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setNewGroupOpen(false)}>
              取消
            </Button>
          </div>
        ) : null}

        {projectGroups.length === 0 ? (
          <div className="py-2 text-[12px] text-[var(--ink-muted)]">
            暂无关联群聊，可新建项目群或关联已有群聊。
          </div>
        ) : (
          <div className="flex flex-col divide-y divide-[var(--edge-hairline)]">
            {projectGroups.map((g) => {
              const gMembers = 1 + (g.memberFriendIds?.length ?? 0) + (g.memberBotIds?.length ?? 0);
              const busy = groupBusyId === g.id;
              return (
                <div key={g.id} className="flex items-center justify-between gap-2 py-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <Hash size={13.5} className="shrink-0 text-[var(--ink-tertiary)]" />
                    <div className="min-w-0">
                      <div className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                        {g.name}
                      </div>
                      <div className="tp-tabular text-[11px] text-[var(--ink-muted)]">
                        {gMembers} 位成员
                      </div>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => openThread(g.threadId)}
                      className="tp-press inline-flex cursor-pointer items-center gap-1 rounded-[7px] px-2 py-1 text-[11px] font-medium text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                      style={{
                        background: "var(--bg-elevated)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      进群
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (onManageGroup) onManageGroup(g.id);
                        else setLocalManagedGroupId(g.id);
                      }}
                      className="tp-press inline-flex cursor-pointer items-center gap-1 rounded-[7px] px-2 py-1 text-[11px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                      style={{
                        background: "var(--bg-elevated)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      <Settings2 size={11} />
                      <span>管理群聊</span>
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      title="移出当前项目"
                      onClick={() => void handleUnlinkGroup(g.id)}
                      className="tp-press inline-flex cursor-pointer items-center gap-1 rounded-[7px] border-0 bg-transparent px-1.5 py-1 text-[11px] text-[var(--ink-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--status-danger)]"
                    >
                      <FolderMinus size={11.5} />
                      <span>{busy ? "…" : "移出"}</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 4. Project Rules & Permissions (Inline Collapsible Section — NOT a separate page) */}
      <div
        className="flex flex-col rounded-[14px]"
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        <button
          type="button"
          onClick={() => setRulesOpen((v) => !v)}
          aria-expanded={rulesOpen}
          className="flex w-full cursor-pointer items-center justify-between gap-2 border-0 bg-transparent px-4 py-3 text-left outline-none"
        >
          <span className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--ink-primary)]">
            <Shield size={14} className="text-[var(--ink-tertiary)]" />
            项目规则与权限
          </span>
          <span className="flex items-center gap-1 text-[11.5px] text-[var(--ink-muted)]">
            <span>{rulesOpen ? "收起" : "展开配置"}</span>
            {rulesOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          </span>
        </button>

        {rulesOpen ? (
          <div
            className="flex flex-col gap-3.5 px-4 pb-4 pt-3"
            style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
          >
            <div className="flex flex-col gap-1.5">
              <div className="text-[11.5px] font-medium text-[var(--ink-secondary)]">
                高风险操作需人工审批
              </div>
              <div className="flex flex-col divide-y divide-[var(--edge-hairline)]">
                {CORE_PERMISSION_DOMAINS.map((dom) => {
                  const enabled = (normalizedPerms.multisigRules?.[dom.key]?.requiredApprovals ?? 0) >= 2;
                  return (
                    <div
                      key={dom.key}
                      className="flex items-center justify-between gap-3 py-2"
                    >
                      <div className="min-w-0">
                        <div className="text-[12.5px] font-medium text-[var(--ink-primary)]">
                          {dom.label}
                        </div>
                        <div className="text-[11px] text-[var(--ink-tertiary)]">{dom.desc}</div>
                      </div>
                      <Switch
                        checked={enabled}
                        disabled={permBusyKey === dom.key}
                        onChange={(next) => void handleToggleDomainApproval(dom.key, next)}
                      />
                    </div>
                  );
                })}
              </div>
            </div>

            <div
              className="flex flex-col gap-2 pt-3"
              style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11.5px] font-medium text-[var(--ink-secondary)]">
                  项目共享规范（3pace.md）
                </span>
                <div className="flex items-center gap-2">
                  {mdSaved ? (
                    <span className="text-[11px] text-[var(--status-online)]">已保存</span>
                  ) : null}
                  <Button
                    size="xs"
                    variant="secondary"
                    disabled={mdSaving || projMd === (project.sharedMarkdown ?? "")}
                    onClick={() => void handleSaveMarkdown()}
                  >
                    {mdSaving ? "保存中…" : "保存规则"}
                  </Button>
                </div>
              </div>
              <textarea
                rows={5}
                value={projMd}
                onChange={(e) => setProjMd(e.target.value)}
                placeholder="写下项目背景、协作规范或 Bot 行为边界…"
                className="tp-textarea font-mono-code w-full text-[12px] leading-relaxed"
                style={{
                  background: "var(--bg-elevated)",
                  borderRadius: 10,
                  padding: "8px 10px",
                }}
              />
            </div>
          </div>
        ) : null}
      </div>

      <ProjectLogoModal
        open={logoModalOpen}
        project={project}
        onClose={() => setLogoModalOpen(false)}
        onSave={async (patch) => {
          await updateProject(project.id, patch);
          setLogoModalOpen(false);
        }}
      />

      {!onManageGroup ? (
        <GroupManagementModal
          open={Boolean(localManagedGroupId)}
          groupId={localManagedGroupId}
          onClose={() => setLocalManagedGroupId(null)}
          onInspectBot={onInspectBot}
        />
      ) : null}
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
  const [savingRemoteDebug, setSavingRemoteDebug] = useState(false);
  const [optimisticRemoteDebugPolicy, setOptimisticRemoteDebugPolicy] =
    useState<RemoteDebugPolicy | null>(null);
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

  const serverRemoteDebugPolicy = resolveFriendRemoteDebugPolicy(snapshot.me, friend.id);
  const remoteDebugPolicy = optimisticRemoteDebugPolicy ?? serverRemoteDebugPolicy;

  useEffect(() => {
    setOptimisticRemoteDebugPolicy(null);
  }, [friend.id, serverRemoteDebugPolicy]);

  const handleChangeRemoteDebugPolicy = async (nextPolicy: RemoteDebugPolicy) => {
    if (savingRemoteDebug || nextPolicy === remoteDebugPolicy) return;
    setOptimisticRemoteDebugPolicy(nextPolicy);
    setSavingRemoteDebug(true);
    try {
      const res = await desktopApi.updateRemoteDebugGrants({
        friendId: friend.id,
        policy: nextPolicy,
      });
      if (res.ok) {
        await refreshSnapshot();
      } else {
        setOptimisticRemoteDebugPolicy(null);
      }
    } finally {
      setSavingRemoteDebug(false);
    }
  };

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
    const targetNode = normalizeNodeId(friend.irohNodeId);
    return (
      peers.find((p) => p.friendId === friend.id) ??
      (targetNode
        ? peers.find((p) => {
            const candidate = normalizeNodeId(p.peerNodeId);
            return Boolean(candidate) && candidate === targetNode;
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
    <div className="mx-auto flex w-full max-w-[840px] flex-col">
      {/* Friend Header — Flat De-Gray-Card */}
      <div className="flex flex-wrap items-center justify-between gap-4 pb-6">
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
                border: "2.5px solid var(--bg-elevated)",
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

      {/* 2-Column Calm Body: P2P Node Info & Quick Group Invite — Flat Hairline */}
      <div
        className="grid grid-cols-1 gap-6 py-6 md:grid-cols-2"
        style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
      >
        {/* P2P Connection Status & Node Ticket */}
        <div className="flex flex-col justify-between gap-4">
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
        <div className="flex flex-col justify-between gap-4">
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

      {/* Streamlined Friend Device Permissions (Screen View / Control Toggles) — Flat Hairline */}
      <div
        className="flex flex-col gap-3.5 py-6"
        style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Monitor size={15} style={{ color: "var(--ink-secondary)" }} />
            <div>
              <div style={{ fontSize: 14, fontWeight: 550, color: "var(--ink-primary)" }}>
                好友设备权限（屏幕查看与控制）
              </div>
              <div className="mt-0.5" style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
                精简设备授权：控制 {friend.name || "该好友"} 通过 P2P 端到端通道查看或操控你电脑的权限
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
            <span>请求查看/控制对方屏幕</span>
          </Button>
        </div>

        <div className="flex flex-col">
          <div
            className="flex items-center justify-between gap-3 py-3"
            style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
          >
            <div className="min-w-0">
              <div style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                允许查看与请求屏幕协助
              </div>
              <div className="mt-0.5" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                {rcPolicy === "off"
                  ? "已关闭：自动拒绝来自该好友的屏幕查看与控制请求"
                  : "已开启：允许该好友发起屏幕查看/协助请求（默认需你确认）"}
              </div>
            </div>
            <Switch
              checked={rcPolicy !== "off"}
              onChange={(checked) => void handleChangeRcPolicy(checked ? "ask" : "off")}
            />
          </div>

          <div
            className="flex items-center justify-between gap-3 py-3"
            style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
          >
            <div className="min-w-0">
              <div style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                信任直连免确认控制键鼠
              </div>
              <div className="mt-0.5" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                {rcPolicy === "direct"
                  ? "已开启：好友发起控制时直接接入，顶部始终保留一键断开安全栏"
                  : "已关闭：每次接入屏幕控制前都需要你点击确认"}
              </div>
            </div>
            <Switch
              checked={rcPolicy === "direct"}
              disabled={rcPolicy === "off"}
              onChange={(checked) => void handleChangeRcPolicy(checked ? "direct" : "ask")}
            />
          </div>

          {!isRemovedByPeer && effectiveStatus !== "pending_in" && effectiveStatus !== "pending_out" ? (
            <div
              className="flex flex-wrap items-center justify-between gap-3 py-3"
              style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
            >
              <div className="min-w-0 flex-1">
                <div style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                  允许远程调试本机 Bot
                </div>
                <div className="mt-0.5" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                  {getRemoteDebugPolicyOption(remoteDebugPolicy).description}
                </div>
              </div>
              <RemoteDebugPolicySelector
                value={remoteDebugPolicy}
                disabled={savingRemoteDebug}
                onChange={(policy) => void handleChangeRemoteDebugPolicy(policy)}
              />
            </div>
          ) : null}
        </div>
      </div>

      <RemoteScreenControlModal target={rcTarget} onClose={() => setRcTarget(null)} />
    </div>
  );
}
