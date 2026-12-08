import type {
  Bot,
  BotGuardrailRule,
  Friend,
  FriendRemoteControlPolicy,
  Project,
  RemoteDebugPolicy,
  TeamCustomPermission,
  TeamCustomPermissionRule,
  TeamPermissionDomain,
  TeamPermissionsConfig,
  TeamRole,
} from "@3pace/shared";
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
  MessageSquare,
  Monitor,
  Pencil,
  Plus,
  Radio,
  RefreshCw,
  Save,
  Search,
  Shield,
  ShieldAlert,
  Trash2,
  UserMinus,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ProjectLogo, ProjectLogoModal } from "../../components/ProjectLogo.tsx";
import { QuickCreateBotModal } from "../../components/QuickCreateBotModal.tsx";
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

const TEAM_ROLE_LABEL: Record<TeamRole, string> = {
  owner: "主人",
  admin: "管理员",
  member: "成员",
};

const TEAM_PERMISSION_DOMAINS: ReadonlyArray<{
  key: TeamPermissionDomain;
  label: string;
  shortLabel: string;
  locked?: boolean;
}> = [
  { key: "read_chat", label: "对话与只读", shortLabel: "对话只读", locked: true },
  { key: "edit_content", label: "文件与内容编辑", shortLabel: "文件编辑" },
  { key: "code_system", label: "代码与系统执行", shortLabel: "代码系统" },
  { key: "external_comms", label: "对外沟通与发布", shortLabel: "对外发布" },
  { key: "finance_trade", label: "资金与交易执行", shortLabel: "资金交易" },
  { key: "sensitive_admin", label: "敏感删除与配置", shortLabel: "敏感配置" },
];

const ACTIONABLE_DOMAINS = TEAM_PERMISSION_DOMAINS.filter((d) => !d.locked);

function lookupMemberRole(
  rolesMap: Record<string, TeamRole>,
  ...candidates: Array<string | null | undefined>
): TeamRole | undefined {
  for (const raw of candidates) {
    if (!raw) continue;
    const direct = rolesMap[raw];
    if (direct === "owner" || direct === "admin" || direct === "member") return direct;
  }
  const normalizedCandidates = new Set(
    candidates.map((c) => normalizeNodeId(c)).filter(Boolean),
  );
  if (normalizedCandidates.size === 0) return undefined;
  for (const [key, role] of Object.entries(rolesMap)) {
    if (role !== "owner" && role !== "admin" && role !== "member") continue;
    const normKey = normalizeNodeId(key);
    if (normKey && normalizedCandidates.has(normKey)) return role;
  }
  return undefined;
}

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
  const { snapshot, updateProject, updateBot, openThread, refreshSnapshot } = useAppState();
  const [projectTab, setProjectTab] = useState<"overview" | "permissions">("overview");
  const [projMd, setProjMd] = useState(project.sharedMarkdown ?? "");
  const [mdExpanded, setMdExpanded] = useState(false);
  const [mdMode, setMdMode] = useState<"preview" | "edit">("preview");
  const [mdSaved, setMdSaved] = useState(false);
  const [memberQuery, setMemberQuery] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [linkGroupPopoverOpen, setLinkGroupPopoverOpen] = useState(false);
  const [linkingGroupId, setLinkingGroupId] = useState<string | null>(null);
  const linkGroupPopoverRef = useRef<HTMLDivElement | null>(null);

  // Team permissions state (with immediate local optimistic state)
  const [optimisticPerms, setOptimisticPerms] = useState<TeamPermissionsConfig | null>(null);
  const [permSaving, setPermSaving] = useState(false);
  const [roleBusyKey, setRoleBusyKey] = useState<string | null>(null);
  const [permError, setPermError] = useState<string | null>(null);
  const [addingCustomRule, setAddingCustomRule] = useState(false);
  const [customRuleText, setCustomRuleText] = useState("");
  const [customRuleApprovals, setCustomRuleApprovals] = useState<number>(2);
  const [addingCustomPerm, setAddingCustomPerm] = useState(false);
  const [newCustomPermName, setNewCustomPermName] = useState("");
  const [newCustomPermPolicy, setNewCustomPermPolicy] = useState<TeamCustomPermission["defaultPolicy"]>("confirm");
  const [expandedCustomPermId, setExpandedCustomPermId] = useState<string | null>(null);
  const [showLegacyMatrix, setShowLegacyMatrix] = useState(false);

  // New project group modal state
  const [createGroupOpen, setCreateGroupOpen] = useState(false);
  const [newGroupName, setNewGroupName] = useState("");
  const [creatingGroup, setCreatingGroup] = useState(false);

  // Project Logo & Bot modal state
  const [logoModalOpen, setLogoModalOpen] = useState(false);
  const [quickCreateBotOpen, setQuickCreateBotOpen] = useState(false);
  const [addBotsOpen, setAddBotsOpen] = useState(false);
  const [selectedAddBotIds, setSelectedAddBotIds] = useState<string[]>([]);
  const [addBotsBusy, setAddBotsBusy] = useState(false);

  // Formal Friend invite / remove confirmation modal state
  const [inviteFriendsOpen, setInviteFriendsOpen] = useState(false);
  const [selectedInviteIds, setSelectedInviteIds] = useState<string[]>([]);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [removeFriendTarget, setRemoveFriendTarget] = useState<Friend | null>(null);
  const [removeFriendBusy, setRemoveFriendBusy] = useState(false);

  useEffect(() => {
    setProjectTab("overview");
    setProjMd(project.sharedMarkdown ?? "");
    setMdSaved(false);
    setMdExpanded(false);
    setMdMode("preview");
    setConfirmDelete(false);
    setDeleting(false);
    setLinkGroupPopoverOpen(false);
    setLinkingGroupId(null);
    setLogoModalOpen(false);
    setAddBotsOpen(false);
    setSelectedAddBotIds([]);
    setInviteFriendsOpen(false);
    setSelectedInviteIds([]);
    setRemoveFriendTarget(null);
    setOptimisticPerms(null);
    setPermError(null);
    setAddingCustomRule(false);
    setCustomRuleText("");
    setCustomRuleApprovals(2);
  }, [project.id, project.sharedMarkdown]);

  useEffect(() => {
    if (!linkGroupPopoverOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (linkGroupPopoverRef.current?.contains(e.target as Node | null)) return;
      setLinkGroupPopoverOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    return () => window.removeEventListener("mousedown", onPointerDown);
  }, [linkGroupPopoverOpen]);

  const projectGroups = useMemo(
    () => snapshot.groups.filter((g) => !g.removedByPeer && g.projectId === project.id),
    [snapshot.groups, project.id],
  );

  const linkableGroups = useMemo(
    () => snapshot.groups.filter((g) => !g.removedByPeer && g.projectId !== project.id),
    [snapshot.groups, project.id],
  );

  const projectNameById = useMemo(
    () => new Map<string, string>(snapshot.projects.map((p) => [p.id, p.name])),
    [snapshot.projects],
  );

  const handleLinkGroupToProject = async (groupId: string) => {
    if (linkingGroupId) return;
    setLinkingGroupId(groupId);
    try {
      await desktopApi.updateGroupProject(groupId, project.id);
      await refreshSnapshot();
      setLinkGroupPopoverOpen(false);
    } finally {
      setLinkingGroupId(null);
    }
  };

  const handleUnlinkGroupFromProject = async (groupId: string) => {
    if (linkingGroupId) return;
    setLinkingGroupId(groupId);
    try {
      await desktopApi.updateGroupProject(groupId, null);
      await refreshSnapshot();
    } finally {
      setLinkingGroupId(null);
    }
  };

  // Unified project bots: teamBotIdSet plus any legacy exclusiveProjectId === project.id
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

  // Any locally owned bot not yet in this project can be added
  const availableLocalBots = useMemo(
    () =>
      snapshot.bots.filter(
        (b) => !b.isRemoteFriendBot && !teamBotIdSet.has(b.id) && b.exclusiveProjectId !== project.id,
      ),
    [snapshot.bots, teamBotIdSet, project.id],
  );

  const effectiveProjectBotIds = useMemo(
    () => teamBots.map((b) => b.id),
    [teamBots],
  );

  const memberFriendIds = project.memberFriendIds ?? [];

  const mq = memberQuery.trim().toLowerCase();
  const matchesQuery = (text?: string | null) => Boolean(text && text.toLowerCase().includes(mq));

  const visibleTeamBots = useMemo(
    () =>
      teamBots.filter(
        (b) => !mq || matchesQuery(b.name) || matchesQuery(b.title) || matchesQuery(b.model),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [teamBots, mq],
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

  const removeFriendAffectedGroups = useMemo(() => {
    if (!removeFriendTarget) return [];
    return projectGroups.filter((g) => (g.memberFriendIds ?? []).includes(removeFriendTarget.id));
  }, [projectGroups, removeFriendTarget]);

  const removeProjectBot = async (botId: string) => {
    const targetBot = snapshot.bots.find((b) => b.id === botId);
    if (!targetBot || targetBot.isRemoteFriendBot) return;
    const nextAllIds = effectiveProjectBotIds.filter((id) => id !== botId);
    if (targetBot.exclusiveProjectId === project.id) {
      await updateBot(botId, { exclusiveProjectId: null });
    }
    await updateProject(project.id, { botIds: nextAllIds, memberBotIds: nextAllIds });
  };

  const handleConfirmAddBots = async () => {
    if (selectedAddBotIds.length === 0 || addBotsBusy) return;
    setAddBotsBusy(true);
    try {
      const nextAllIds = Array.from(new Set<string>([...effectiveProjectBotIds, ...selectedAddBotIds]));
      await updateProject(project.id, { botIds: nextAllIds, memberBotIds: nextAllIds });
      setSelectedAddBotIds([]);
      setAddBotsOpen(false);
    } finally {
      setAddBotsBusy(false);
    }
  };

  // Team members & permissions calculations (uses immediate optimistic state to prevent snap-back)
  const normalizedPerms = useMemo(
    () => optimisticPerms ?? buildNormalizedPermissions(project),
    [optimisticPerms, project],
  );

  const cloneCurrentPermissions = useCallback((): TeamPermissionsConfig => {
    const base = optimisticPerms ?? buildNormalizedPermissions(project);
    return {
      memberRoles: { ...base.memberRoles },
      memberGrants: Object.fromEntries(
        Object.entries(base.memberGrants).map(([k, v]) => [k, [...v]]),
      ),
      multisigRules: Object.fromEntries(
        Object.entries(base.multisigRules).map(([k, v]) => [k, { ...v }]),
      ),
      customRules: [...(base.customRules ?? [])],
      updatedAt: base.updatedAt,
    };
  }, [optimisticPerms, project]);

  const teamMembers = useMemo(() => {
    const list: Array<{
      key: string;
      name: string;
      avatarUrl?: string | null;
      isMe: boolean;
      role: TeamRole;
    }> = [];
    const rolesMap = normalizedPerms.memberRoles;
    const normProjectOwner = normalizeNodeId(project.ownerNodeId);
    const normMeNode = normalizeNodeId(snapshot.me.irohNodeId);
    const isLocalOwnerDefault =
      !normProjectOwner || (Boolean(normMeNode) && normProjectOwner === normMeNode);
    const myRole: TeamRole =
      lookupMemberRole(rolesMap, "me", snapshot.me.id, snapshot.me.irohNodeId) ??
      (isLocalOwnerDefault ? "owner" : "member");

    list.push({
      key: "me",
      name: snapshot.me.name || "我",
      avatarUrl: snapshot.me.avatarUrl,
      isMe: true,
      role: myRole,
    });

    for (const fr of projectFriends) {
      const normFriendNode = normalizeNodeId(fr.irohNodeId);
      const friendRole: TeamRole =
        lookupMemberRole(rolesMap, fr.id, fr.irohNodeId) ??
        (normProjectOwner && normFriendNode && normProjectOwner === normFriendNode
          ? "owner"
          : "member");
      list.push({
        key: fr.id,
        name: fr.name,
        avatarUrl: fr.avatarUrl,
        isMe: false,
        role: friendRole,
      });
    }
    return list;
  }, [normalizedPerms.memberRoles, project.ownerNodeId, projectFriends, snapshot.me]);

  const localRole: TeamRole = teamMembers[0]?.role ?? "owner";
  const isOwner = localRole === "owner";
  const canEditPermissions = localRole === "owner" || localRole === "admin";

  const projectCustomPermissions: TeamCustomPermission[] = project.customPermissions ?? [];
  const projectGuardrails: BotGuardrailRule[] = project.guardrailRules ?? [];
  const projectHardGuardrails = projectGuardrails.filter((g) => g.kind !== "soft_rule");
  const projectSoftGuardrails = projectGuardrails.filter((g) => g.kind === "soft_rule");

  const [addingProjectGuardrail, setAddingProjectGuardrail] = useState(false);
  const [newProjGrName, setNewProjGrName] = useState("");
  const [newProjGrKind, setNewProjGrKind] = useState<"hard_block" | "soft_rule">("soft_rule");
  const [newProjGrPolicy, setNewProjGrPolicy] = useState<BotGuardrailRule["policy"]>("confirm");
  const [busyProjGrId, setBusyProjGrId] = useState<string | null>(null);

  const apiOrigin =
    typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

  const handleAddProjectGuardrail = async () => {
    const cleanName = newProjGrName.trim();
    if (!cleanName || !canEditPermissions) return;
    if (projectGuardrails.some((g) => g.name.trim() === cleanName)) return;
    const rule: BotGuardrailRule = {
      id: `pgr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      name: cleanName,
      kind: newProjGrKind,
      scope: "project",
      enabled: true,
      policy: newProjGrKind === "soft_rule" ? "confirm" : newProjGrPolicy,
      createdAt: Date.now(),
    };
    setPermSaving(true);
    setPermError(null);
    try {
      await updateProject(project.id, { guardrailRules: [...projectGuardrails, rule] });
      setNewProjGrName("");
      setAddingProjectGuardrail(false);
    } catch {
      setPermError("保存项目护栏失败");
    } finally {
      setPermSaving(false);
    }
  };

  const handlePatchProjectGuardrail = async (
    ruleId: string,
    patch: Partial<Pick<BotGuardrailRule, "enabled" | "policy">>,
  ) => {
    if (!canEditPermissions || busyProjGrId === ruleId) return;
    setBusyProjGrId(ruleId);
    setPermError(null);
    try {
      const res = await fetch(
        `${apiOrigin}/api/projects/${encodeURIComponent(project.id)}/guardrails/${encodeURIComponent(ruleId)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        },
      );
      if (res.ok) {
        await refreshSnapshot();
        return;
      }
      await updateProject(project.id, {
        guardrailRules: projectGuardrails.map((g) => (g.id === ruleId ? { ...g, ...patch } : g)),
      });
    } catch {
      await updateProject(project.id, {
        guardrailRules: projectGuardrails.map((g) => (g.id === ruleId ? { ...g, ...patch } : g)),
      });
    } finally {
      setBusyProjGrId(null);
    }
  };

  const handleDeleteProjectGuardrail = async (ruleId: string) => {
    if (!canEditPermissions || busyProjGrId === ruleId) return;
    setBusyProjGrId(ruleId);
    setPermError(null);
    try {
      const res = await fetch(
        `${apiOrigin}/api/projects/${encodeURIComponent(project.id)}/guardrails/${encodeURIComponent(ruleId)}`,
        { method: "DELETE" },
      );
      if (res.ok) {
        await refreshSnapshot();
        return;
      }
      await updateProject(project.id, {
        guardrailRules: projectGuardrails.filter((g) => g.id !== ruleId),
      });
    } catch {
      await updateProject(project.id, {
        guardrailRules: projectGuardrails.filter((g) => g.id !== ruleId),
      });
    } finally {
      setBusyProjGrId(null);
    }
  };

  const handleSaveCustomPermissions = async (nextList: TeamCustomPermission[]) => {
    if (!canEditPermissions) return;
    setPermSaving(true);
    setPermError(null);
    try {
      await updateProject(project.id, { customPermissions: nextList });
    } catch {
      setPermError("保存自定义权限失败");
    } finally {
      setPermSaving(false);
    }
  };

  const handleAddCustomPermission = (presetName?: string) => {
    const cleanName = (presetName ?? newCustomPermName).trim();
    if (!cleanName || !canEditPermissions) return;
    if (projectCustomPermissions.some((p) => p.name.trim() === cleanName)) return;
    const item: TeamCustomPermission = {
      id: `tcp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      name: cleanName,
      defaultPolicy: presetName ? "confirm" : newCustomPermPolicy,
      memberOverrides: {},
      createdAt: Date.now(),
    };
    void handleSaveCustomPermissions([...projectCustomPermissions, item]);
    if (!presetName) {
      setNewCustomPermName("");
      setNewCustomPermPolicy("confirm");
      setAddingCustomPerm(false);
    }
  };

  const handleChangeCustomPermDefaultPolicy = (
    permId: string,
    defaultPolicy: TeamCustomPermission["defaultPolicy"],
  ) => {
    void handleSaveCustomPermissions(
      projectCustomPermissions.map((p) => (p.id === permId ? { ...p, defaultPolicy } : p)),
    );
  };

  const handleSetCustomPermMemberOverride = (
    permId: string,
    memberKey: string,
    override: "default" | "allow" | "confirm" | "deny",
  ) => {
    void handleSaveCustomPermissions(
      projectCustomPermissions.map((p) => {
        if (p.id !== permId) return p;
        const nextOverrides = { ...(p.memberOverrides ?? {}) };
        if (override === "default") {
          delete nextOverrides[memberKey];
        } else {
          nextOverrides[memberKey] = override;
        }
        return { ...p, memberOverrides: nextOverrides };
      }),
    );
  };

  const handleDeleteCustomPermission = (permId: string) => {
    void handleSaveCustomPermissions(projectCustomPermissions.filter((p) => p.id !== permId));
  };

  const handleUpdateMemberRole = async (memberKey: string, nextRole: TeamRole) => {
    if (!isOwner || roleBusyKey) return;
    setRoleBusyKey(memberKey);
    setPermError(null);
    try {
      const res = await desktopApi.updateProjectMemberRole(project.id, memberKey, nextRole);
      if (!res.ok) {
        setPermError(res.error || "更新成员角色失败");
      } else {
        await refreshSnapshot();
      }
    } finally {
      setRoleBusyKey(null);
    }
  };

  const savePermissionsConfig = async (nextConfig: TeamPermissionsConfig) => {
    if (!canEditPermissions || permSaving) return;
    const stamped: TeamPermissionsConfig = {
      ...nextConfig,
      updatedAt: Date.now(),
    };
    setOptimisticPerms(stamped);
    setPermSaving(true);
    setPermError(null);
    try {
      const res = await desktopApi.updateProjectPermissions(project.id, stamped);
      if (!res.ok) {
        setOptimisticPerms(null);
        setPermError(res.error || "保存团队权限失败");
      } else {
        await refreshSnapshot();
        setOptimisticPerms(null);
      }
    } catch {
      setOptimisticPerms(null);
      setPermError("保存团队权限失败");
    } finally {
      setPermSaving(false);
    }
  };

  const handleToggleMemberGrant = (memberKey: string, domain: TeamPermissionDomain) => {
    if (!canEditPermissions || domain === "read_chat") return;
    const next = cloneCurrentPermissions();
    const current = new Set<TeamPermissionDomain>(next.memberGrants[memberKey] ?? []);
    if (current.has(domain)) {
      current.delete(domain);
    } else {
      current.add(domain);
    }
    current.add("read_chat");
    next.memberGrants[memberKey] = Array.from(current);
    void savePermissionsConfig(next);
  };

  const handleChangeMultisig = (domain: TeamPermissionDomain, requiredApprovals: number) => {
    if (!canEditPermissions) return;
    const next = cloneCurrentPermissions();
    if (requiredApprovals <= 1) {
      delete next.multisigRules[domain];
    } else {
      next.multisigRules[domain] = {
        ...(next.multisigRules[domain] ?? {}),
        requiredApprovals,
      };
    }
    void savePermissionsConfig(next);
  };

  const handleAddCustomRule = () => {
    const cleanText = customRuleText.trim();
    if (!canEditPermissions || !cleanText) return;
    const next = cloneCurrentPermissions();
    const newRule: TeamCustomPermissionRule = {
      id: `rule_${Date.now().toString(36)}`,
      text: cleanText,
      requiredApprovals: Math.max(2, customRuleApprovals),
    };
    next.customRules = [...(next.customRules ?? []), newRule];
    setCustomRuleText("");
    setCustomRuleApprovals(2);
    setAddingCustomRule(false);
    void savePermissionsConfig(next);
  };

  const handleDeleteCustomRule = (ruleId: string) => {
    if (!canEditPermissions) return;
    const next = cloneCurrentPermissions();
    next.customRules = (next.customRules ?? []).filter((r) => r.id !== ruleId);
    void savePermissionsConfig(next);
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
            : availableLocalBots.slice(0, 1).map((b) => b.id),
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

  const renderProjectGuardrailRow = (rule: BotGuardrailRule, idx: number) => {
    const isEnabled = rule.enabled !== false;
    const isSoft = rule.kind === "soft_rule";
    const hits = typeof rule.hitCount === "number" && rule.hitCount > 0 ? rule.hitCount : 0;
    const isBusy = busyProjGrId === rule.id;
    const nextPolicy: BotGuardrailRule["policy"] =
      rule.policy === "deny" ? "confirm" : rule.policy === "confirm" ? "allow" : "deny";
    const policyLabel = isSoft
      ? "软铁律"
      : rule.policy === "deny"
        ? "禁止"
        : rule.policy === "confirm"
          ? "需确认"
          : "允许";
    const policyStyle = isSoft
      ? { background: "var(--bg-subtle)", color: "var(--ink-secondary)" }
      : rule.policy === "deny"
        ? {
            background: "color-mix(in srgb, var(--status-danger) 12%, transparent)",
            color: "var(--status-danger)",
          }
        : rule.policy === "confirm"
          ? {
              background: "color-mix(in srgb, var(--status-warning) 14%, transparent)",
              color: "var(--status-warning)",
            }
          : { background: "var(--bg-subtle)", color: "var(--ink-secondary)" };

    return (
      <div
        key={rule.id}
        className="flex items-center justify-between gap-3 py-2.5 transition-opacity"
        style={{
          borderTop: idx > 0 ? "0.5px solid var(--edge-hairline)" : undefined,
          opacity: isEnabled ? 1 : 0.55,
        }}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span
            className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]"
            title={rule.description ? `${rule.name} — ${rule.description}` : rule.name}
          >
            {rule.name}
          </span>
          {rule.pattern ? (
            <span
              className="font-mono-code hidden shrink-0 truncate rounded px-1.5 py-[1px] text-[10.5px] sm:inline-block"
              style={{ background: "var(--bg-subtle)", color: "var(--ink-tertiary)", maxWidth: 140 }}
              title={rule.pattern}
            >
              {rule.pattern}
            </span>
          ) : null}
          {rule.description ? (
            <span className="hidden truncate text-[11.5px] text-[var(--ink-muted)] md:inline">
              {rule.description}
            </span>
          ) : null}
          {hits > 0 ? (
            <span
              className="tp-tabular shrink-0 rounded-full px-1.5 py-[1px] text-[10px] font-medium"
              style={{
                background: "color-mix(in srgb, var(--status-online) 12%, transparent)",
                color: "var(--status-online)",
              }}
            >
              已拦截 {hits} 次
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            disabled={!canEditPermissions || isSoft || isBusy}
            title={isSoft ? "项目软铁律（自动注入群聊 Bot 系统提示）" : "点击切换拦截策略"}
            onClick={() => {
              if (!isSoft && canEditPermissions) void handlePatchProjectGuardrail(rule.id, { policy: nextPolicy });
            }}
            className="rounded-full border-0 px-2 py-0.5 text-[10.5px] font-medium transition-opacity disabled:cursor-default"
            style={{
              ...policyStyle,
              cursor: isSoft || !canEditPermissions ? "default" : "pointer",
            }}
          >
            {policyLabel}
          </button>

          <Switch
            checked={isEnabled}
            disabled={!canEditPermissions || isBusy}
            onChange={(next) => void handlePatchProjectGuardrail(rule.id, { enabled: next })}
          />

          {canEditPermissions ? (
            <button
              type="button"
              title="删除护栏"
              disabled={isBusy}
              onClick={() => void handleDeleteProjectGuardrail(rule.id)}
              className="tp-icon-btn hover:text-red-500 disabled:opacity-40"
              style={{ width: 24, height: 24 }}
            >
              <Trash2 size={12} />
            </button>
          ) : null}
        </div>
      </div>
    );
  };

  return (
    <div className="mx-auto flex w-full max-w-[840px] flex-col">
      {/* Top Header with Project Meta & Associated Group Pills — Flat De-Gray-Card */}
      <div className="flex flex-col gap-4 pb-6">
        <div className="flex items-start justify-between gap-4">
          <div className="flex min-w-0 flex-1 items-start gap-3.5">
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
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2.5">
                <h2 className="truncate" style={{ fontSize: 19, fontWeight: 650, letterSpacing: "-0.015em", margin: 0 }}>
                  {project.name}
                </h2>
                <Badge>项目空间</Badge>
              </div>
              <p className="mt-1 line-clamp-2" style={{ fontSize: 13, color: "var(--ink-tertiary)", margin: 0 }}>
                {project.description || "项目内所有关联群聊与 AI 成员自动共享同一份 3pace.md 上下文与权限护栏。"}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <SegmentedControl
              size="sm"
              value={projectTab}
              onChange={setProjectTab}
              options={[
                { value: "overview", label: "概览" },
                { value: "permissions", label: "权限" },
              ]}
            />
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

        {/* Associated Groups Pills */}
        <div
          className="flex flex-wrap items-center gap-2 pt-3"
          style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
        >
          <span style={{ fontSize: 12, fontWeight: 550, color: "var(--ink-tertiary)" }}>关联群聊：</span>
          {projectGroups.length > 0 ? (
            projectGroups.map((g) => (
              <div
                key={g.id}
                className="group/pill inline-flex items-center gap-1 rounded-full py-1 pr-2 pl-3 transition-colors hover:bg-[var(--bg-hover)]"
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-hairline)",
                  fontSize: 12,
                  fontWeight: 500,
                  color: "var(--ink-primary)",
                }}
              >
                <button
                  type="button"
                  onClick={() => openThread(g.threadId)}
                  className="inline-flex items-center gap-1.5 border-0 bg-transparent p-0 text-inherit cursor-pointer"
                  title={`进入群聊「${g.name}」`}
                >
                  <Hash size={11.5} style={{ color: "var(--ink-tertiary)" }} />
                  <span>{g.name}</span>
                  <span className="tp-tabular" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                    {(g.memberBotIds ?? []).length} Bot
                  </span>
                </button>
                <button
                  type="button"
                  disabled={linkingGroupId === g.id}
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleUnlinkGroupFromProject(g.id);
                  }}
                  title={`取消关联群聊「${g.name}」（不删除群聊）`}
                  aria-label={`取消关联 ${g.name}`}
                  className="ml-0.5 inline-flex h-4 w-4 items-center justify-center rounded-full border-0 bg-transparent p-0 opacity-0 transition-opacity group-hover/pill:opacity-100 focus:opacity-100 hover:bg-[var(--bg-subtle)] cursor-pointer disabled:opacity-40"
                  style={{ color: "var(--ink-tertiary)" }}
                >
                  <X size={10.5} />
                </button>
              </div>
            ))
          ) : (
            <span style={{ fontSize: 12, color: "var(--ink-muted)" }}>
              暂未关联群聊
            </span>
          )}

          {/* + 关联已有群聊 popover */}
          <div ref={linkGroupPopoverRef} className="relative">
            <button
              type="button"
              onClick={() => setLinkGroupPopoverOpen((v) => !v)}
              className="tp-press inline-flex items-center gap-1 rounded-full px-2.5 py-1 transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px dashed var(--edge-strong)",
                fontSize: 11.5,
                fontWeight: 500,
                color: "var(--ink-secondary)",
              }}
            >
              <Plus size={11.5} />
              <span>关联已有群聊</span>
            </button>

            {linkGroupPopoverOpen ? (
              <div
                className="absolute left-0 z-30 mt-1.5 flex w-[264px] flex-col gap-1 rounded-[12px] p-1.5"
                style={{
                  background: "var(--bg-card)",
                  border: "0.5px solid var(--edge-strong)",
                  boxShadow: "var(--shadow-md, 0 8px 24px rgba(0,0,0,0.14))",
                }}
              >
                <div
                  className="px-2 py-1"
                  style={{ fontSize: 11, fontWeight: 550, color: "var(--ink-tertiary)" }}
                >
                  选择已有群聊归入「{project.name}」
                </div>
                {linkableGroups.length === 0 ? (
                  <div
                    className="px-2 py-3 text-center"
                    style={{ fontSize: 12, color: "var(--ink-muted)" }}
                  >
                    暂无可关联的其他群聊
                  </div>
                ) : (
                  <div className="flex max-h-[220px] flex-col gap-0.5 overflow-y-auto">
                    {linkableGroups.map((g) => {
                      const currentProjName = g.projectId ? projectNameById.get(g.projectId) : null;
                      const busy = linkingGroupId === g.id;
                      return (
                        <button
                          key={g.id}
                          type="button"
                          disabled={Boolean(linkingGroupId)}
                          onClick={() => void handleLinkGroupToProject(g.id)}
                          className="flex w-full items-center justify-between gap-2 rounded-[8px] border-0 bg-transparent px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-50"
                        >
                          <span className="flex min-w-0 flex-1 flex-col">
                            <span
                              className="flex items-center gap-1.5 truncate"
                              style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}
                            >
                              <Hash size={11} className="shrink-0" style={{ color: "var(--ink-tertiary)" }} />
                              <span className="truncate">{g.name}</span>
                            </span>
                            <span
                              className="truncate pl-4"
                              style={{ fontSize: 11, color: "var(--ink-muted)" }}
                            >
                              {currentProjName ? `当前归属：${currentProjName}` : "未归属项目"}
                            </span>
                          </span>
                          <span
                            className="shrink-0"
                            style={{ fontSize: 11, color: "var(--ink-secondary)" }}
                          >
                            {busy ? "关联中…" : "关联"}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {projectTab === "overview" ? (
        <>
      {/* Flat Hairline Member Section (De-Gray-Card) */}
      <div
        className="flex flex-col gap-5 py-6"
        style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div style={{ fontSize: 14, fontWeight: 600 }}>项目成员与协作好友</div>
            <div className="mt-0.5" style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
              管理参与本项目的协作好友与项目机器人成员
            </div>
          </div>

          <div
            className="flex h-[30px] w-[184px] items-center gap-1.5 rounded-full px-3"
            style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}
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
                        background: "var(--bg-subtle)",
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

        {/* Section 2: 项目机器人成员 (Unified) */}
        <div className="pt-3" style={{ borderTop: "0.5px solid var(--edge-hairline)" }}>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <span style={{ fontSize: 11.5, fontWeight: 500, color: "var(--ink-secondary)" }}>
              项目机器人成员 ({teamBots.length})
            </span>
            <div className="flex items-center gap-1.5">
              {availableLocalBots.length > 0 ? (
                <Button
                  size="xs"
                  variant="secondary"
                  onClick={() => {
                    setSelectedAddBotIds([]);
                    setAddBotsOpen(true);
                  }}
                >
                  <Plus size={11.5} />
                  <span>添加已有机器人</span>
                </Button>
              ) : null}
              <Button size="xs" variant="secondary" onClick={() => setQuickCreateBotOpen(true)}>
                <Plus size={11.5} />
                <span>快捷新建机器人</span>
              </Button>
            </div>
          </div>

          {teamBots.length === 0 ? (
            <div
              className="rounded-[12px] px-3.5 py-2.5"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px dashed var(--edge-hairline)",
                fontSize: 12,
                fontWeight: 400,
                color: "var(--ink-muted)",
              }}
            >
              本项目暂无机器人成员，可点击右上角添加已有机器人或快捷新建。
            </div>
          ) : visibleTeamBots.length === 0 ? (
            <div style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-muted)" }}>
              没有匹配的项目机器人成员
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {visibleTeamBots.map((bot) => {
                const isRemote = Boolean(bot.isRemoteFriendBot);

                if (isRemote) {
                  return (
                    <div
                      key={bot.id}
                      className="flex items-center justify-between gap-2.5 rounded-[12px] px-3.5 py-2.5"
                      style={{
                        background: "var(--bg-elevated)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <BotAvatar bot={bot} size={28} />
                        <div className="min-w-0">
                          <div
                            className="truncate"
                            style={{
                              fontSize: 13,
                              fontWeight: 500,
                              color: "var(--ink-primary)",
                            }}
                          >
                            {bot.name}
                          </div>
                          <div className="truncate" style={{ fontSize: 11, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                            {bot.title || bot.model}
                          </div>
                        </div>
                      </div>

                      <span
                        className="shrink-0 rounded-full px-2 py-0.5"
                        style={{
                          fontSize: 10.5,
                          fontWeight: 400,
                          background: "var(--bg-card)",
                          border: "0.5px solid var(--edge-hairline)",
                          color: "var(--ink-tertiary)",
                        }}
                      >
                        来自 {bot.ownerName || "好友"} · 只读
                      </span>
                    </div>
                  );
                }

                return (
                  <div
                    key={bot.id}
                    className="group flex items-center justify-between gap-2.5 rounded-[12px] px-3.5 py-2.5 text-left transition-colors"
                    style={{
                      background: "var(--bg-elevated)",
                      border: "0.5px solid var(--edge-hairline)",
                      boxShadow: "var(--shadow-xs)",
                    }}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <BotAvatar bot={bot} size={28} />
                      <div className="min-w-0">
                        <div
                          className="truncate"
                          style={{
                            fontSize: 13,
                            fontWeight: 500,
                            color: "var(--ink-primary)",
                          }}
                        >
                          {bot.name}
                        </div>
                        <div className="truncate" style={{ fontSize: 11, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                          {bot.title || bot.model}
                        </div>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      {onInspectBot ? (
                        <button
                          type="button"
                          onClick={() => onInspectBot(bot.id)}
                          title="前往机器人设置"
                          className="tp-press inline-flex h-[23px] items-center gap-0.5 rounded-full px-2 opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100 hover:bg-[var(--bg-hover)]"
                          style={{
                            background: "var(--bg-card)",
                            border: "0.5px solid var(--edge-hairline)",
                            fontSize: 10.5,
                            fontWeight: 400,
                            color: "var(--ink-secondary)",
                          }}
                        >
                          <span>设置</span>
                          <ArrowUpRight size={10} />
                        </button>
                      ) : null}

                      <button
                        type="button"
                        onClick={() => void removeProjectBot(bot.id)}
                        title="从本项目移出该机器人"
                        className="tp-press inline-flex h-[23px] items-center rounded-full px-2 transition-colors hover:bg-[var(--bg-hover)]"
                        style={{
                          background: "var(--bg-card)",
                          border: "0.5px solid var(--edge-hairline)",
                          fontSize: 10.5,
                          fontWeight: 400,
                          color: "var(--ink-secondary)",
                        }}
                      >
                        移出
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Clean Collapsible / Previewable 3pace.md Section — Flat Hairline */}
      <div
        className="flex flex-col gap-3 py-6"
        style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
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

        </>
      ) : (
        /* Unified 「权限」 Panel — Flat macOS Settings Sections */
        <div className="flex flex-col">
          {permError ? (
            <div
              className="mb-4 flex items-center justify-between gap-2 rounded-[10px] px-3.5 py-2"
              style={{
                background: "color-mix(in srgb, var(--status-danger) 8%, transparent)",
                border: "0.5px solid color-mix(in srgb, var(--status-danger) 24%, transparent)",
                fontSize: 12,
                color: "var(--status-danger)",
              }}
            >
              <span>{permError}</span>
              <button
                type="button"
                onClick={() => setPermError(null)}
                className="border-0 bg-transparent p-0 text-current cursor-pointer"
              >
                <X size={13} />
              </button>
            </div>
          ) : null}

          {/* 1. 成员角色 */}
          <div
            className="flex flex-col gap-3.5 py-6"
            style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <Shield size={14.5} style={{ color: "var(--ink-secondary)" }} />
                  <span style={{ fontSize: 14, fontWeight: 550, color: "var(--ink-primary)" }}>成员角色</span>
                </div>
                <div className="mt-1" style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                  主人可解散/管管理员；管理员可拉人/踢成员/配权限；所有人仅管自己名下机器人
                </div>
              </div>
              <span
                className="rounded-full px-2.5 py-0.5"
                style={{
                  fontSize: 11,
                  fontWeight: 500,
                  background: "var(--bg-subtle)",
                  color: "var(--ink-secondary)",
                }}
              >
                我的角色：{TEAM_ROLE_LABEL[localRole]}
              </span>
            </div>

            <div className="flex flex-col">
              {teamMembers.map((member, idx) => {
                const isMemberOwner = member.role === "owner";
                const canChangeRole = isOwner && !member.isMe && !isMemberOwner;
                const isBusy = roleBusyKey === member.key;

                return (
                  <div
                    key={member.key}
                    className="flex items-center justify-between gap-3 py-2.5"
                    style={idx > 0 ? { borderTop: "0.5px solid var(--edge-hairline)" } : undefined}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <PersonAvatar name={member.name} avatarUrl={member.avatarUrl} size={28} />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span
                            className="truncate"
                            style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}
                          >
                            {member.name}
                          </span>
                          {member.isMe ? (
                            <span style={{ fontSize: 11, fontWeight: 400, color: "var(--ink-muted)" }}>（我）</span>
                          ) : null}
                        </div>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      {canChangeRole ? (
                        <div
                          className="inline-flex items-center rounded-full p-0.5"
                          style={{
                            background: "var(--bg-subtle)",
                            border: "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          {(["admin", "member"] as const).map((roleOpt) => {
                            const active = member.role === roleOpt;
                            return (
                              <button
                                key={roleOpt}
                                type="button"
                                disabled={isBusy}
                                onClick={() => {
                                  if (!active) void handleUpdateMemberRole(member.key, roleOpt);
                                }}
                                className="rounded-full border-0 px-2.5 py-0.5 cursor-pointer transition-colors disabled:opacity-50"
                                style={{
                                  fontSize: 11,
                                  fontWeight: active ? 500 : 400,
                                  background: active ? "var(--ink-primary)" : "transparent",
                                  color: active ? "var(--bg-canvas)" : "var(--ink-secondary)",
                                }}
                              >
                                {TEAM_ROLE_LABEL[roleOpt]}
                              </button>
                            );
                          })}
                        </div>
                      ) : (
                        <span
                          className="rounded-full px-2.5 py-0.5"
                          style={{
                            fontSize: 11,
                            fontWeight: 500,
                            background: isMemberOwner ? "var(--ink-primary)" : "var(--bg-subtle)",
                            color: isMemberOwner ? "var(--bg-canvas)" : "var(--ink-secondary)",
                          }}
                        >
                          {TEAM_ROLE_LABEL[member.role]}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* 1.5 项目护栏与工程铁律 (Poteto Guardrails Slim Row UI) */}
          <div
            className="flex flex-col gap-3.5 py-6"
            style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <Shield size={14.5} style={{ color: "var(--ink-secondary)" }} />
                  <span style={{ fontSize: 14, fontWeight: 550, color: "var(--ink-primary)" }}>
                    项目护栏与工程铁律 ({projectGuardrails.length})
                  </span>
                </div>
                <div className="mt-1" style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                  对本项目内所有群聊与 Bot 生效；支持从消息一键「立护栏」沉淀并在此单行启停
                </div>
              </div>
              {canEditPermissions ? (
                <Button size="xs" variant="secondary" onClick={() => setAddingProjectGuardrail((v) => !v)}>
                  <Plus size={12} /> 添加自定义护栏
                </Button>
              ) : null}
            </div>

            {addingProjectGuardrail && canEditPermissions ? (
              <div
                className="flex flex-wrap items-center gap-2 py-2.5"
                style={{ borderTop: "0.5px solid var(--edge-hairline)", borderBottom: "0.5px solid var(--edge-hairline)" }}
              >
                <select
                  value={newProjGrKind}
                  onChange={(e) => setNewProjGrKind(e.target.value as "hard_block" | "soft_rule")}
                  className="tp-input h-8 px-2 text-[12px]"
                >
                  <option value="soft_rule">工程铁律</option>
                  <option value="hard_block">硬拦截护栏</option>
                </select>
                <input
                  autoFocus
                  type="text"
                  value={newProjGrName}
                  onChange={(e) => setNewProjGrName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void handleAddProjectGuardrail();
                    } else if (e.key === "Escape") {
                      setAddingProjectGuardrail(false);
                    }
                  }}
                  placeholder={
                    newProjGrKind === "soft_rule"
                      ? "例如：禁止在未确认时修改数据库迁移脚本"
                      : "输入硬拦截护栏名称…"
                  }
                  className="tp-input h-8 min-w-[200px] flex-1 px-2.5 text-[12px]"
                />
                {newProjGrKind === "hard_block" ? (
                  <select
                    value={newProjGrPolicy}
                    onChange={(e) => setNewProjGrPolicy(e.target.value as BotGuardrailRule["policy"])}
                    className="tp-input h-8 px-2 text-[12px]"
                  >
                    <option value="confirm">需确认</option>
                    <option value="deny">禁止</option>
                    <option value="allow">允许</option>
                  </select>
                ) : null}
                <Button size="xs" variant="ghost" onClick={() => setAddingProjectGuardrail(false)}>
                  取消
                </Button>
                <Button
                  size="xs"
                  variant="primary"
                  disabled={permSaving || !newProjGrName.trim()}
                  onClick={() => void handleAddProjectGuardrail()}
                >
                  添加
                </Button>
              </div>
            ) : null}

            {projectGuardrails.length === 0 ? (
              <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                暂无项目级护栏；可在项目群聊中任意 Bot 回复下点「立护栏」，或点击右上角添加。
              </div>
            ) : (
              <div className="flex flex-col gap-3">
                {projectHardGuardrails.length > 0 ? (
                  <div className="flex flex-col">
                    <div
                      className="pb-1 text-[11px] font-medium uppercase tracking-wide"
                      style={{ color: "var(--ink-muted)" }}
                    >
                      硬拦截护栏 · {projectHardGuardrails.length}
                    </div>
                    {projectHardGuardrails.map((rule, idx) => renderProjectGuardrailRow(rule, idx))}
                  </div>
                ) : null}
                {projectSoftGuardrails.length > 0 ? (
                  <div
                    className="flex flex-col pt-2"
                    style={projectHardGuardrails.length > 0 ? { borderTop: "0.5px solid var(--edge-hairline)" } : undefined}
                  >
                    <div
                      className="pb-1 text-[11px] font-medium uppercase tracking-wide"
                      style={{ color: "var(--ink-muted)" }}
                    >
                      工程铁律 · {projectSoftGuardrails.length}/15
                    </div>
                    {projectSoftGuardrails.map((rule, idx) => renderProjectGuardrailRow(rule, idx))}
                  </div>
                ) : null}
              </div>
            )}
          </div>

          {/* 2. 简化团队权限 + 自定义权限 (customPermissions) */}
          <div
            className="flex flex-col gap-3.5 py-6"
            style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <ShieldAlert size={14.5} style={{ color: "var(--ink-secondary)" }} />
                  <span style={{ fontSize: 14, fontWeight: 500, color: "var(--ink-primary)" }}>
                    团队自定义敏感权限
                  </span>
                </div>
                <div className="mt-1" style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                  常规协作权限默认开启（群聊对话、共享文档与常规开发协作），仅需对高敏感操作按需追加自定义权限与成员覆盖。
                </div>
              </div>
              {canEditPermissions ? (
                <Button size="xs" variant="primary" onClick={() => setAddingCustomPerm((v) => !v)}>
                  <Plus size={12} /> 添加自定义权限
                </Button>
              ) : (
                <Badge tone="neutral">仅只读</Badge>
              )}
            </div>

            {addingCustomPerm && canEditPermissions ? (
              <div
                className="flex flex-col gap-2.5 rounded-[12px] p-3"
                style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <span style={{ fontSize: 11, color: "var(--ink-muted)" }}>常用高敏感权限预设：</span>
                  {["资金交易", "生产发布", "删除数据", "对外群发通知"].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      disabled={permSaving}
                      onClick={() => handleAddCustomPermission(preset)}
                      className="tp-press rounded-full px-2.5 py-0.5 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                      style={{
                        background: "var(--bg-elevated)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      + {preset}
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    autoFocus
                    type="text"
                    value={newCustomPermName}
                    onChange={(e) => setNewCustomPermName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleAddCustomPermission();
                      } else if (e.key === "Escape") {
                        setAddingCustomPerm(false);
                      }
                    }}
                    placeholder="输入自定义权限名称，如：修改计费配置"
                    className="tp-input h-8 min-w-[200px] flex-1 px-2.5"
                    style={{ fontSize: 12 }}
                  />
                  <select
                    value={newCustomPermPolicy}
                    onChange={(e) =>
                      setNewCustomPermPolicy(e.target.value as TeamCustomPermission["defaultPolicy"])
                    }
                    className="tp-input h-8 px-2"
                    style={{ fontSize: 12 }}
                  >
                    <option value="allow">默认允许</option>
                    <option value="confirm">默认需审批</option>
                    <option value="deny">默认禁止</option>
                  </select>
                  <Button size="xs" variant="ghost" onClick={() => setAddingCustomPerm(false)}>
                    取消
                  </Button>
                  <Button
                    size="xs"
                    variant="primary"
                    disabled={permSaving || !newCustomPermName.trim()}
                    onClick={() => handleAddCustomPermission()}
                  >
                    添加
                  </Button>
                </div>
              </div>
            ) : null}

            {projectCustomPermissions.length === 0 ? (
              <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                常规协作权限默认开启；点击右上角「+ 添加自定义权限」即可为「资金交易」「生产发布」「删除数据」等关键动作设置团队审批策略。
              </div>
            ) : (
              <div className="flex flex-col">
                {projectCustomPermissions.map((perm, idx) => {
                  const isExpanded = expandedCustomPermId === perm.id;
                  const overrideCount = Object.keys(perm.memberOverrides ?? {}).length;
                  return (
                    <div
                      key={perm.id}
                      className="flex flex-col"
                      style={idx > 0 ? { borderTop: "0.5px solid var(--edge-hairline)" } : undefined}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="truncate text-[13px] font-medium text-[var(--ink-primary)]">
                            {perm.name}
                          </span>
                          <button
                            type="button"
                            onClick={() => setExpandedCustomPermId(isExpanded ? null : perm.id)}
                            className="tp-press inline-flex items-center gap-1 rounded-full border-0 bg-[var(--bg-elevated)] px-2 py-0.5 text-[10.5px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
                            style={{ border: "0.5px solid var(--edge-hairline)" }}
                          >
                            <span>成员覆盖{overrideCount > 0 ? ` (${overrideCount})` : ""}</span>
                            {isExpanded ? <ChevronUp size={10.5} /> : <ChevronDown size={10.5} />}
                          </button>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          <div
                            className="inline-flex items-center rounded-full p-0.5"
                            style={{
                              background: "var(--bg-elevated)",
                              border: "0.5px solid var(--edge-hairline)",
                            }}
                          >
                            {(
                              [
                                { val: "allow", label: "允许" },
                                { val: "confirm", label: "需审批" },
                                { val: "deny", label: "禁止" },
                              ] as const
                            ).map((opt) => {
                              const active = perm.defaultPolicy === opt.val;
                              return (
                                <button
                                  key={opt.val}
                                  type="button"
                                  disabled={!canEditPermissions || permSaving}
                                  onClick={() => handleChangeCustomPermDefaultPolicy(perm.id, opt.val)}
                                  className="rounded-full border-0 px-2.5 py-0.5 text-[11px] cursor-pointer transition-colors disabled:opacity-50"
                                  style={{
                                    fontWeight: active ? 500 : 400,
                                    background: active
                                      ? opt.val === "deny"
                                        ? "var(--status-danger)"
                                        : opt.val === "confirm"
                                          ? "#d97706"
                                          : "var(--ink-primary)"
                                      : "transparent",
                                    color: active ? "#ffffff" : "var(--ink-secondary)",
                                  }}
                                >
                                  {opt.label}
                                </button>
                              );
                            })}
                          </div>
                          {canEditPermissions ? (
                            <button
                              type="button"
                              title="删除权限项"
                              disabled={permSaving}
                              onClick={() => handleDeleteCustomPermission(perm.id)}
                              className="tp-icon-btn hover:text-red-500"
                              style={{ width: 24, height: 24 }}
                            >
                              <Trash2 size={12} />
                            </button>
                          ) : null}
                        </div>
                      </div>

                      {isExpanded ? (
                        <div
                          className="flex flex-col divide-y px-3.5 py-1.5"
                          style={{
                            background: "var(--bg-elevated)",
                            borderTop: "0.5px solid var(--edge-hairline)",
                            borderColor: "var(--edge-hairline)",
                          }}
                        >
                          {teamMembers.map((member) => {
                            const memberOverride = perm.memberOverrides?.[member.key] ?? "default";
                            return (
                              <div
                                key={`${perm.id}-${member.key}`}
                                className="flex flex-wrap items-center justify-between gap-2 py-2"
                                style={{ borderColor: "var(--edge-hairline)" }}
                              >
                                <div className="flex items-center gap-2">
                                  <PersonAvatar name={member.name} avatarUrl={member.avatarUrl} size={20} />
                                  <span className="text-[12px] font-medium text-[var(--ink-primary)]">
                                    {member.name}
                                  </span>
                                  <span className="text-[10.5px] text-[var(--ink-muted)]">
                                    {TEAM_ROLE_LABEL[member.role]}
                                  </span>
                                </div>

                                <div
                                  className="inline-flex items-center rounded-full p-0.5"
                                  style={{
                                    background: "var(--bg-subtle)",
                                    border: "0.5px solid var(--edge-hairline)",
                                  }}
                                >
                                  {(
                                    [
                                      { val: "default", label: "跟随默认" },
                                      { val: "allow", label: "允许" },
                                      { val: "confirm", label: "需审批" },
                                      { val: "deny", label: "禁止" },
                                    ] as const
                                  ).map((opt) => {
                                    const active = memberOverride === opt.val;
                                    return (
                                      <button
                                        key={opt.val}
                                        type="button"
                                        disabled={!canEditPermissions || permSaving}
                                        onClick={() =>
                                          handleSetCustomPermMemberOverride(perm.id, member.key, opt.val)
                                        }
                                        className="rounded-full border-0 px-2 py-0.5 text-[10.5px] cursor-pointer transition-colors disabled:opacity-50"
                                        style={{
                                          fontWeight: active ? 500 : 400,
                                          background: active ? "var(--ink-primary)" : "transparent",
                                          color: active ? "var(--bg-canvas)" : "var(--ink-secondary)",
                                        }}
                                      >
                                        {opt.label}
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}

            <button
              type="button"
              onClick={() => setShowLegacyMatrix((v) => !v)}
              className="inline-flex items-center gap-1 self-start border-0 bg-transparent p-0 text-[11.5px] text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)] cursor-pointer"
            >
              {showLegacyMatrix ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
              <span>{showLegacyMatrix ? "收起高级细粒度权限矩阵与多签" : "展开高级细粒度权限矩阵与多签"}</span>
            </button>
          </div>

          {showLegacyMatrix ? (
          <>
          {/* Legacy 6 大业务直通权限矩阵 */}
          <div
            className="flex flex-col gap-3.5 py-6"
            style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <ShieldAlert size={14.5} style={{ color: "var(--ink-secondary)" }} />
                  <span style={{ fontSize: 14, fontWeight: 500, color: "var(--ink-primary)" }}>
                    6 大业务直通权限矩阵
                  </span>
                </div>
                <div className="mt-1" style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                  勾选 = 免审批直通（主人也需勾选）；未勾选 = Bot 自动发确认卡给有该权限的人，1 人同意即执行
                </div>
              </div>
              <Badge tone="neutral">{canEditPermissions ? (permSaving ? "保存中…" : "可编辑") : "仅只读"}</Badge>
            </div>

            <div
              className="overflow-x-auto rounded-[12px]"
              style={{
                background: "var(--bg-elevated)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}>
                    <th
                      className="px-3.5 py-2.5"
                      style={{ fontSize: 11.5, fontWeight: 500, color: "var(--ink-tertiary)", minWidth: 128 }}
                    >
                      成员
                    </th>
                    {TEAM_PERMISSION_DOMAINS.map((domain) => (
                      <th
                        key={domain.key}
                        title={domain.label}
                        className="px-2 py-2.5 text-center"
                        style={{ fontSize: 11, fontWeight: 500, color: "var(--ink-secondary)", minWidth: 82 }}
                      >
                        <div>{domain.shortLabel}</div>
                        {domain.locked ? (
                          <div style={{ fontSize: 10, fontWeight: 400, color: "var(--ink-muted)" }}>默认直通</div>
                        ) : null}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {teamMembers.map((member, rowIdx) => {
                    const grants = new Set<TeamPermissionDomain>(normalizedPerms.memberGrants[member.key] ?? []);
                    return (
                      <tr
                        key={member.key}
                        style={{
                          borderTop: rowIdx > 0 ? "0.5px solid var(--edge-hairline)" : undefined,
                        }}
                      >
                        <td className="px-3.5 py-2.5">
                          <div className="flex items-center gap-2">
                            <PersonAvatar name={member.name} avatarUrl={member.avatarUrl} size={22} />
                            <div className="min-w-0">
                              <div
                                className="truncate"
                                style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)", maxWidth: 110 }}
                              >
                                {member.name}
                              </div>
                              <div style={{ fontSize: 10.5, fontWeight: 400, color: "var(--ink-muted)" }}>
                                {TEAM_ROLE_LABEL[member.role]}
                              </div>
                            </div>
                          </div>
                        </td>
                        {TEAM_PERMISSION_DOMAINS.map((domain) => {
                          const checked = domain.locked ? true : grants.has(domain.key);
                          const disabled = Boolean(domain.locked) || !canEditPermissions || permSaving;
                          return (
                            <td key={domain.key} className="px-2 py-2.5 text-center">
                              <button
                                type="button"
                                role="checkbox"
                                aria-checked={checked}
                                aria-label={`${member.name} - ${domain.label}`}
                                disabled={disabled}
                                onClick={() => handleToggleMemberGrant(member.key, domain.key)}
                                className="inline-flex h-[18px] w-[18px] items-center justify-center rounded-[5px] transition-colors disabled:cursor-not-allowed"
                                style={{
                                  background: checked ? "var(--ink-primary)" : "var(--bg-card)",
                                  border: checked
                                    ? "0.5px solid var(--ink-primary)"
                                    : "0.5px solid var(--edge-strong)",
                                  color: checked ? "var(--bg-canvas)" : "transparent",
                                  opacity: domain.locked ? 0.5 : !canEditPermissions ? 0.65 : 1,
                                  cursor: disabled ? "not-allowed" : "pointer",
                                }}
                              >
                                {checked ? <Check size={11} strokeWidth={2.4} /> : null}
                              </button>
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* 3. 多人审批（多签）规则 + 自定义规则 */}
          <div
            className="flex flex-col gap-4 py-6"
            style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <div style={{ fontSize: 14, fontWeight: 500, color: "var(--ink-primary)" }}>
                  多人审批（多签）规则
                </div>
                <div className="mt-1" style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                  设为 2 人及以上时，所有人（含主人）均不可绕过，需达到对应人数同意方可执行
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
              {ACTIONABLE_DOMAINS.map((domain) => {
                const reqCount = normalizedPerms.multisigRules[domain.key]?.requiredApprovals ?? 1;
                return (
                  <div
                    key={domain.key}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5"
                    style={{ borderColor: "var(--edge-hairline)" }}
                  >
                    <span style={{ fontSize: 13, fontWeight: 400, color: "var(--ink-primary)" }}>
                      {domain.label}
                    </span>

                    <div
                      className="inline-flex items-center rounded-full p-0.5"
                      style={{
                        background: "var(--bg-subtle)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      {(
                        [
                          { val: 1, label: "单签 (默认)" },
                          { val: 2, label: "需 2 人" },
                          { val: 3, label: "需 3 人" },
                        ] as const
                      ).map((opt) => {
                        const active = reqCount === opt.val;
                        return (
                          <button
                            key={opt.val}
                            type="button"
                            disabled={!canEditPermissions || permSaving}
                            onClick={() => {
                              if (!active) handleChangeMultisig(domain.key, opt.val);
                            }}
                            className="rounded-full border-0 px-2.5 py-0.5 transition-colors disabled:cursor-not-allowed disabled:opacity-60"
                            style={{
                              fontSize: 11,
                              fontWeight: active ? 500 : 400,
                              background: active ? "var(--ink-primary)" : "transparent",
                              color: active ? "var(--bg-canvas)" : "var(--ink-secondary)",
                              cursor: !canEditPermissions ? "not-allowed" : "pointer",
                            }}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Compact Custom Rules List */}
            <div className="flex flex-col gap-2.5 pt-2" style={{ borderTop: "0.5px solid var(--edge-hairline)" }}>
              <div className="flex items-center justify-between gap-2">
                <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-secondary)" }}>
                  自定义规则 ({(normalizedPerms.customRules ?? []).length})
                </span>
                {canEditPermissions ? (
                  <Button
                    size="xs"
                    variant="secondary"
                    onClick={() => setAddingCustomRule((v) => !v)}
                  >
                    <Plus size={11.5} />
                    <span>添加规则</span>
                  </Button>
                ) : null}
              </div>

              {addingCustomRule && canEditPermissions ? (
                <div
                  className="flex flex-wrap items-center gap-2 rounded-[10px] p-2.5"
                  style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
                >
                  <input
                    autoFocus
                    type="text"
                    value={customRuleText}
                    onChange={(e) => setCustomRuleText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleAddCustomRule();
                      } else if (e.key === "Escape") {
                        setAddingCustomRule(false);
                      }
                    }}
                    placeholder="例如：单笔超过 $10,000 需 2 人审批"
                    className="tp-input h-8 min-w-[200px] flex-1 px-2.5"
                    style={{ fontSize: 12 }}
                  />
                  <select
                    value={customRuleApprovals}
                    onChange={(e) => setCustomRuleApprovals(Number(e.target.value))}
                    className="tp-input h-8 px-2"
                    style={{ fontSize: 12 }}
                  >
                    <option value={2}>需 2 人审批</option>
                    <option value={3}>需 3 人审批</option>
                  </select>
                  <Button size="xs" variant="ghost" onClick={() => setAddingCustomRule(false)}>
                    取消
                  </Button>
                  <Button
                    size="xs"
                    variant="primary"
                    disabled={!customRuleText.trim() || permSaving}
                    onClick={handleAddCustomRule}
                  >
                    保存
                  </Button>
                </div>
              ) : null}

              {(normalizedPerms.customRules ?? []).length === 0 ? (
                <div
                  className="rounded-[10px] px-3.5 py-2.5"
                  style={{
                    background: "var(--bg-subtle)",
                    border: "0.5px dashed var(--edge-hairline)",
                    fontSize: 12,
                    fontWeight: 400,
                    color: "var(--ink-muted)",
                  }}
                >
                  暂无自定义规则，例如「单笔超过 $10,000 需 2 人审批」或「向生产环境发版需 2 人确认」。
                </div>
              ) : (
                <div
                  className="flex flex-col divide-y overflow-hidden rounded-[10px]"
                  style={{
                    background: "var(--bg-elevated)",
                    border: "0.5px solid var(--edge-hairline)",
                    borderColor: "var(--edge-hairline)",
                  }}
                >
                  {(normalizedPerms.customRules ?? []).map((rule) => (
                    <div
                      key={rule.id}
                      className="flex items-center justify-between gap-3 px-3.5 py-2"
                      style={{ borderColor: "var(--edge-hairline)" }}
                    >
                      <span style={{ fontSize: 12.5, fontWeight: 400, color: "var(--ink-primary)" }}>
                        {rule.text}
                      </span>
                      <div className="flex shrink-0 items-center gap-2">
                        <span
                          className="tp-tabular rounded-full px-2 py-0.5"
                          style={{
                            fontSize: 11,
                            fontWeight: 500,
                            background: "var(--bg-subtle)",
                            border: "0.5px solid var(--edge-hairline)",
                            color: "var(--ink-secondary)",
                          }}
                        >
                          需 {rule.requiredApprovals} 人
                        </span>
                        {canEditPermissions ? (
                          <button
                            type="button"
                            aria-label="删除规则"
                            onClick={() => handleDeleteCustomRule(rule.id)}
                            className="inline-flex h-6 w-6 items-center justify-center rounded-full border-0 bg-transparent text-[var(--ink-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                          >
                            <Trash2 size={12} />
                          </button>
                        ) : null}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
          </>
          ) : null}

          {/* 4. Danger Zone: 解散团队 (Owner Only) */}
          {isOwner ? (
            <div
              className="flex flex-col gap-3 py-6"
              style={{
                borderTop: "0.5px solid color-mix(in srgb, var(--status-danger, #ef4444) 24%, var(--edge-hairline))",
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div style={{ fontSize: 14, fontWeight: 550, color: "var(--status-danger, #ef4444)" }}>
                    危险操作 · 解散团队
                  </div>
                  <div className="mt-0.5" style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
                    解散后本项目空间将被永久移除，关联群聊的聊天记录会保留并转为独立群聊。
                  </div>
                </div>

                {confirmDelete ? (
                  <div className="flex shrink-0 items-center gap-2">
                    <Button size="sm" variant="ghost" disabled={deleting} onClick={() => setConfirmDelete(false)}>
                      取消
                    </Button>
                    <Button size="sm" variant="danger" disabled={deleting} onClick={() => void handleDeleteProject()}>
                      <Trash2 size={13} />
                      {deleting ? "解散中…" : "确认解散"}
                    </Button>
                  </div>
                ) : (
                  <Button size="sm" variant="danger" onClick={() => setConfirmDelete(true)}>
                    <Trash2 size={13} /> 解散团队
                  </Button>
                )}
              </div>

              {confirmDelete ? (
                <div
                  className="rounded-[10px] px-3.5 py-2"
                  style={{
                    background: "color-mix(in srgb, var(--status-danger, #ef4444) 8%, transparent)",
                    border: "0.5px solid color-mix(in srgb, var(--status-danger, #ef4444) 24%, transparent)",
                    fontSize: 12,
                    color: "var(--ink-secondary)",
                  }}
                >
                  确认要解散项目「{project.name}」吗？此操作不可撤销，关联群聊的聊天记录会保留。
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      )}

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
        subtitle={`创建后将自动加入「${project.name}」团队成员。`}
        onCreated={async (newBot) => {
          const nextAllIds = Array.from(new Set<string>([...effectiveProjectBotIds, newBot.id]));
          await updateProject(project.id, { botIds: nextAllIds, memberBotIds: nextAllIds });
        }}
      />

      {/* Add Existing Local Bots Modal */}
      <Modal
        open={addBotsOpen}
        onClose={() => {
          if (!addBotsBusy) setAddBotsOpen(false);
        }}
        title={`添加机器人到「${project.name}」`}
        subtitle="选择你名下的本地机器人加入本项目协作。"
        footer={
          <>
            <Button variant="ghost" disabled={addBotsBusy} onClick={() => setAddBotsOpen(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              disabled={selectedAddBotIds.length === 0 || addBotsBusy}
              onClick={() => void handleConfirmAddBots()}
            >
              {addBotsBusy
                ? "添加中…"
                : selectedAddBotIds.length > 0
                  ? `确认添加 (${selectedAddBotIds.length})`
                  : "确认添加"}
            </Button>
          </>
        }
      >
        {availableLocalBots.length === 0 ? (
          <div
            className="rounded-[12px] px-4 py-6 text-center"
            style={{
              background: "var(--bg-subtle)",
              border: "0.5px dashed var(--edge-hairline)",
              fontSize: 12.5,
              color: "var(--ink-muted)",
            }}
          >
            所有本地机器人均已加入此项目。
          </div>
        ) : (
          <div className="flex max-h-[300px] flex-col gap-1.5 overflow-y-auto">
            {availableLocalBots.map((bot) => {
              const checked = selectedAddBotIds.includes(bot.id);
              return (
                <button
                  key={bot.id}
                  type="button"
                  onClick={() =>
                    setSelectedAddBotIds((prev) =>
                      prev.includes(bot.id) ? prev.filter((id) => id !== bot.id) : [...prev, bot.id],
                    )
                  }
                  className="flex w-full items-center justify-between gap-3 rounded-[10px] px-3 py-2 text-left transition-colors hover:bg-[var(--bg-hover)]"
                  style={{
                    background: checked ? "var(--bg-subtle)" : "var(--bg-elevated)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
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
                  <span
                    className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full"
                    style={{
                      background: checked ? "var(--ink-primary)" : "transparent",
                      border: checked ? "none" : "1px solid var(--edge-strong)",
                      color: checked ? "var(--bg-canvas)" : "transparent",
                    }}
                  >
                    {checked ? <Check size={10} strokeWidth={2.5} /> : null}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </Modal>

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
          {removeFriendAffectedGroups.length > 0
            ? `移出「${removeFriendTarget?.name ?? ""}」将同时把 TA 移出本项目的 ${removeFriendAffectedGroups.length} 个关联群聊，确认移出？`
            : `确认将「${removeFriendTarget?.name ?? ""}」移出项目「${project.name}」？`}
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
