import type { Bot, Friend, Project } from "@3pace/shared";
import { BotAvatar, Button, PersonAvatar, SelectMenu, cn } from "@3pace/ui";
import { AlertCircle, Check, ChevronDown, ChevronRight, FolderPlus, Plus, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { desktopApi } from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
import { isBotAllowedInProject, isExclusiveBot } from "../../views/contacts/botAffiliation.ts";
import { QuickCreateBotModal } from "../QuickCreateBotModal.tsx";
import type { CreateFormProps } from "./CreateBotForm.tsx";

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

async function postCreateProject(payload: {
  name: string;
  description: string;
  memberFriendIds: string[];
  memberBotIds: string[];
  botIds: string[];
}): Promise<Project | null> {
  try {
    const res = await fetch(`${API_ORIGIN}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { ok?: boolean; project?: Project };
    return data.project ?? null;
  } catch {
    return null;
  }
}

type PendingExternal =
  | { kind: "friend"; id: string; name: string }
  | { kind: "bot"; id: string; name: string };

const CRISP_INPUT_CLS =
  "w-full rounded-[10px] border border-[#E5E7EB] bg-white px-3 text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] outline-none transition-colors focus:border-[#111315] [.dark_&]:border-[var(--edge-strong)] [.dark_&]:bg-[var(--bg-canvas)] [.dark_&]:focus:border-[var(--ink-primary)]";

export function CreateGroupForm({ formId, onClose, onValidityChange, onSubmittingChange }: CreateFormProps) {
  const { snapshot, refreshSnapshot, openThread } = useAppState();

  const [groupName, setGroupName] = useState("");
  const [projectId, setProjectId] = useState<string>("none");
  const [pickedFriends, setPickedFriends] = useState<string[]>([]);
  const [pickedBots, setPickedBots] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);

  // Inline create project state
  const [showInlineProject, setShowInlineProject] = useState(false);
  const [newProjName, setNewProjName] = useState("");
  const [newProjDesc, setNewProjDesc] = useState("");
  const [creatingProj, setCreatingProj] = useState(false);
  const [quickCreateBotOpen, setQuickCreateBotOpen] = useState(false);

  // External members collapsible & confirmation state
  const [externalExpanded, setExternalExpanded] = useState(false);
  const [pendingExternal, setPendingExternal] = useState<PendingExternal | null>(null);

  const selectedProject = useMemo(
    () => (projectId === "none" ? null : snapshot.projects.find((p) => p.id === projectId) ?? null),
    [projectId, snapshot.projects],
  );

  const projectFriendSet = useMemo(
    () => new Set(selectedProject?.memberFriendIds ?? []),
    [selectedProject],
  );

  const { inProjectFriends, externalFriends, inProjectBots, externalBots } = useMemo(() => {
    const localBots = snapshot.bots.filter((b) => !b.isRemoteFriendBot);
    const residentBots = localBots.filter((b) => !isExclusiveBot(b));
    if (!selectedProject) {
      return {
        inProjectFriends: snapshot.friends,
        externalFriends: [] as Friend[],
        inProjectBots: residentBots,
        externalBots: [] as Bot[],
      };
    }
    const projectExclusiveBots = localBots.filter(
      (b) => b.exclusiveProjectId?.trim() === selectedProject.id,
    );
    return {
      inProjectFriends: snapshot.friends.filter((f) => projectFriendSet.has(f.id)),
      externalFriends: snapshot.friends.filter((f) => !projectFriendSet.has(f.id)),
      inProjectBots: [...residentBots, ...projectExclusiveBots],
      externalBots: [] as Bot[],
    };
  }, [selectedProject, snapshot.friends, snapshot.bots, projectFriendSet]);

  const hasExternalMembers = externalFriends.length > 0 || externalBots.length > 0;

  const canSubmit = groupName.trim().length > 0 && !submitting;

  useEffect(() => {
    onValidityChange(canSubmit);
  }, [canSubmit, onValidityChange]);

  useEffect(() => {
    onSubmittingChange(submitting);
  }, [submitting, onSubmittingChange]);

  const handleProjectChange = (nextProjectId: string) => {
    setProjectId(nextProjectId);
    setPendingExternal(null);
    setExternalExpanded(false);
    const targetProjectId = nextProjectId === "none" ? null : nextProjectId;
    setPickedBots((prev) =>
      prev.filter((id) => {
        const bot = snapshot.bots.find((b) => b.id === id);
        return bot ? isBotAllowedInProject(bot, targetProjectId) : false;
      }),
    );
    if (targetProjectId) {
      const proj = snapshot.projects.find((p) => p.id === targetProjectId);
      if (proj) {
        const projFriends = new Set(proj.memberFriendIds ?? []);
        setPickedFriends((prev) => prev.filter((id) => projFriends.has(id)));
      }
    }
  };

  const handleInlineCreateProject = async () => {
    const trimmedName = newProjName.trim();
    if (!trimmedName || creatingProj) return;
    setCreatingProj(true);
    try {
      const created = await postCreateProject({
        name: trimmedName,
        description: newProjDesc.trim(),
        memberFriendIds: pickedFriends,
        memberBotIds: pickedBots,
        botIds: pickedBots,
      });
      if (created) {
        await refreshSnapshot();
        setProjectId(created.id);
        setShowInlineProject(false);
        setNewProjName("");
        setNewProjDesc("");
        setPendingExternal(null);
      }
    } finally {
      setCreatingProj(false);
    }
  };

  const toggleFriend = (friend: Friend, isExternal: boolean) => {
    const selected = pickedFriends.includes(friend.id);
    if (selected) {
      setPickedFriends((prev) => prev.filter((id) => id !== friend.id));
      if (pendingExternal?.kind === "friend" && pendingExternal.id === friend.id) {
        setPendingExternal(null);
      }
      return;
    }
    if (isExternal) {
      setPendingExternal({ kind: "friend", id: friend.id, name: friend.name });
      return;
    }
    setPickedFriends((prev) => [...prev, friend.id]);
  };

  const toggleBot = (bot: Bot, isExternal: boolean) => {
    const selected = pickedBots.includes(bot.id);
    if (selected) {
      setPickedBots((prev) => prev.filter((id) => id !== bot.id));
      if (pendingExternal?.kind === "bot" && pendingExternal.id === bot.id) {
        setPendingExternal(null);
      }
      return;
    }
    if (isExternal) {
      setPendingExternal({ kind: "bot", id: bot.id, name: bot.name });
      return;
    }
    setPickedBots((prev) => [...prev, bot.id]);
  };

  const confirmPendingExternal = () => {
    if (!pendingExternal) return;
    if (pendingExternal.kind === "friend") {
      setPickedFriends((prev) => (prev.includes(pendingExternal.id) ? prev : [...prev, pendingExternal.id]));
    } else {
      setPickedBots((prev) => (prev.includes(pendingExternal.id) ? prev : [...prev, pendingExternal.id]));
    }
    setPendingExternal(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    try {
      const res = await desktopApi.createGroup({
        name: groupName.trim(),
        projectId: projectId === "none" ? null : projectId,
        memberFriendIds: pickedFriends,
        memberBotIds: pickedBots,
      });
      await refreshSnapshot();
      if (res.threadId) openThread(res.threadId);
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  const selectedFriendObjs = snapshot.friends.filter((f) => pickedFriends.includes(f.id));
  const selectedBotObjs = snapshot.bots.filter((b) => pickedBots.includes(b.id));
  const totalSelected = selectedFriendObjs.length + selectedBotObjs.length;

  return (
    <form id={formId} onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-4">
      {/* Selected members strip (Humans ALWAYS First) */}
      {totalSelected > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5 rounded-[12px] border border-[#EBECEF] bg-white p-2.5 [.dark_&]:border-[var(--edge-hairline)] [.dark_&]:bg-[var(--bg-elevated)]">
          <span className="mr-1" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
            已选 {totalSelected}
          </span>
          {selectedFriendObjs.map((f) => {
            const isExt = Boolean(selectedProject && !projectFriendSet.has(f.id));
            return (
              <span
                key={f.id}
                className="inline-flex items-center gap-1.5 rounded-full border border-[#E5E7EB] bg-white py-0.5 pr-1.5 pl-1 text-[12px] text-[var(--ink-primary)] [.dark_&]:border-[var(--edge-strong)] [.dark_&]:bg-[var(--bg-canvas)]"
              >
                <PersonAvatar name={f.name} avatarUrl={f.avatarUrl} size={18} />
                <span>{f.name}</span>
                {isExt ? (
                  <span className="rounded border border-[#EBECEF] bg-white px-1 text-[10px] text-[var(--ink-tertiary)] [.dark_&]:border-[var(--edge-hairline)] [.dark_&]:bg-transparent">
                    外部
                  </span>
                ) : null}
                <button
                  type="button"
                  aria-label={`移除 ${f.name}`}
                  onClick={() => setPickedFriends((prev) => prev.filter((id) => id !== f.id))}
                  className="ml-0.5 rounded-full p-0.5 hover:bg-[var(--bg-hover)]"
                  style={{ color: "var(--ink-tertiary)" }}
                >
                  <X size={11} />
                </button>
              </span>
            );
          })}
          {selectedBotObjs.map((b) => {
            const isOwnExclusive = Boolean(selectedProject && isExclusiveBot(b));
            return (
              <span
                key={b.id}
                className="inline-flex items-center gap-1.5 rounded-full border border-[#E5E7EB] bg-white py-0.5 pr-1.5 pl-1 text-[12px] text-[var(--ink-primary)] [.dark_&]:border-[var(--edge-strong)] [.dark_&]:bg-[var(--bg-canvas)]"
              >
                <BotAvatar bot={b} size={18} staticOnly />
                <span>{b.name}</span>
                {isOwnExclusive ? (
                  <span
                    className="rounded px-1"
                    style={{
                      background: "color-mix(in srgb, var(--status-online) 12%, transparent)",
                      fontSize: 10,
                      color: "var(--status-online)",
                    }}
                  >
                    专属
                  </span>
                ) : null}
                <button
                  type="button"
                  aria-label={`移除 ${b.name}`}
                  onClick={() => setPickedBots((prev) => prev.filter((id) => id !== b.id))}
                  className="ml-0.5 rounded-full p-0.5 hover:bg-[var(--bg-hover)]"
                  style={{ color: "var(--ink-tertiary)" }}
                >
                  <X size={11} />
                </button>
              </span>
            );
          })}
        </div>
      ) : null}

      {/* Group name */}
      <div>
        <label className="mb-1.5 block" style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
          群名称
        </label>
        <input
          type="text"
          autoFocus
          value={groupName}
          onChange={(e) => setGroupName(e.target.value)}
          placeholder="例如：Q2 产品发布协同"
          className={cn(CRISP_INPUT_CLS, "h-10 text-[13.5px]")}
        />
      </div>

      {/* Project selector + inline create */}
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <label style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>所属项目</label>
          <button
            type="button"
            onClick={() => setShowInlineProject((v) => !v)}
            className="tp-btn tp-btn-ghost tp-btn-xs"
            style={{ color: "var(--ink-primary)" }}
          >
            <FolderPlus size={12} />
            {showInlineProject ? "收起新建" : "+ 就地新建项目"}
          </button>
        </div>

        <SelectMenu
          value={projectId}
          onChange={handleProjectChange}
          options={[
            { value: "none", label: "不归属项目" },
            ...snapshot.projects.map((p) => ({ value: p.id, label: p.name })),
          ]}
          className="w-full h-10! rounded-[10px]! border! border-[#E5E7EB]! bg-white! px-3! shadow-none! hover:border-[#C5C8CE]! hover:bg-white! [.dark_&]:border-[var(--edge-strong)]! [.dark_&]:bg-[var(--bg-canvas)]!"
        />

        {showInlineProject ? (
          <div className="flex flex-col gap-2.5 rounded-[12px] border border-[#EBECEF] bg-white p-3.5 [.dark_&]:border-[var(--edge-hairline)] [.dark_&]:bg-[var(--bg-elevated)]">
            <div style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
              就地新建项目（将自动带入当前已选的好友与机器人）
            </div>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                value={newProjName}
                onChange={(e) => setNewProjName(e.target.value)}
                placeholder="新项目名称"
                className={cn(CRISP_INPUT_CLS, "h-8.5 px-2.5 text-[12.5px]")}
              />
              <input
                type="text"
                value={newProjDesc}
                onChange={(e) => setNewProjDesc(e.target.value)}
                placeholder="项目简介（选填）"
                className={cn(CRISP_INPUT_CLS, "h-8.5 px-2.5 text-[12.5px]")}
              />
            </div>
            <div className="flex items-center justify-end gap-1.5">
              <Button size="xs" variant="ghost" onClick={() => setShowInlineProject(false)}>
                取消
              </Button>
              <Button
                size="xs"
                variant="primary"
                disabled={!newProjName.trim() || creatingProj}
                onClick={() => void handleInlineCreateProject()}
              >
                {creatingProj ? "创建中…" : "确认创建并选中"}
              </Button>
            </div>
          </div>
        ) : null}
      </div>

      {/* Section 1: 好友 (Humans ALWAYS First) */}
      <div className="flex flex-col gap-2 border-t border-[#EBECEF] pt-3.5 [.dark_&]:border-[var(--edge-hairline)]">
        <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
          好友{selectedProject ? `（项目内 ${inProjectFriends.length}）` : ""}
        </span>
        {inProjectFriends.length === 0 ? (
          <div style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
            {selectedProject ? "该项目暂未添加好友成员，可在下方添加项目外成员" : "暂无好友"}
          </div>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {inProjectFriends.map((f) => {
              const selected = pickedFriends.includes(f.id);
              return (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => toggleFriend(f, false)}
                  className={cn(
                    "tp-press inline-flex items-center gap-1.5 rounded-full border py-1 pr-2.5 pl-1.5 text-[12.5px] transition-colors cursor-pointer",
                    selected
                      ? "border-[#111315] bg-[#111315] font-medium text-white [.dark_&]:border-[var(--accent)] [.dark_&]:bg-[var(--accent)] [.dark_&]:text-[var(--accent-ink)]"
                      : "border-[#E5E7EB] bg-white text-[var(--ink-primary)] hover:border-[#C5C8CE] hover:bg-[#FAFAFB] [.dark_&]:border-[var(--edge-strong)] [.dark_&]:bg-transparent [.dark_&]:hover:bg-[var(--bg-hover)]",
                  )}
                >
                  <PersonAvatar name={f.name} avatarUrl={f.avatarUrl} size={20} />
                  <span>{f.name}</span>
                  {selected ? <Check size={12} strokeWidth={2.4} /> : null}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Section 2: 机器人 (AI Bots SECOND) */}
      <div className="flex flex-col gap-2 border-t border-[#EBECEF] pt-3.5 [.dark_&]:border-[var(--edge-hairline)]">
        <div className="flex items-center justify-between gap-2">
          <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
            机器人{selectedProject ? `（可用 ${inProjectBots.length}）` : ""}
          </span>
          <button
            type="button"
            onClick={() => setQuickCreateBotOpen(true)}
            className="tp-btn tp-btn-ghost tp-btn-xs"
            style={{ color: "var(--ink-primary)" }}
          >
            <Plus size={12} />
            <span>+ 快捷新建机器人</span>
          </button>
        </div>
        {inProjectBots.length === 0 ? (
          <div style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
            {selectedProject ? "暂无可用的常驻或本项目专属机器人" : "暂无全局常驻机器人"}
          </div>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {inProjectBots.map((b) => {
              const selected = pickedBots.includes(b.id);
              const isOwnExclusive = Boolean(selectedProject && isExclusiveBot(b));
              return (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => toggleBot(b, false)}
                  className={cn(
                    "tp-press inline-flex items-center gap-1.5 rounded-full border py-1 pr-2.5 pl-1.5 text-[12.5px] transition-colors cursor-pointer",
                    selected
                      ? "border-[#111315] bg-[#111315] font-medium text-white [.dark_&]:border-[var(--accent)] [.dark_&]:bg-[var(--accent)] [.dark_&]:text-[var(--accent-ink)]"
                      : "border-[#E5E7EB] bg-white text-[var(--ink-primary)] hover:border-[#C5C8CE] hover:bg-[#FAFAFB] [.dark_&]:border-[var(--edge-strong)] [.dark_&]:bg-transparent [.dark_&]:hover:bg-[var(--bg-hover)]",
                  )}
                >
                  <BotAvatar bot={b} size={20} staticOnly />
                  <span>{b.name}</span>
                  {selectedProject ? (
                    <span
                      className={cn(
                        "rounded-full px-1.5 py-0.5 text-[10px] font-medium",
                        selected
                          ? "bg-white/20 text-white [.dark_&]:bg-black/15 [.dark_&]:text-[var(--accent-ink)]"
                          : isOwnExclusive
                            ? ""
                            : "border border-[#EBECEF] bg-white text-[var(--ink-tertiary)] [.dark_&]:border-[var(--edge-hairline)] [.dark_&]:bg-transparent",
                      )}
                      style={
                        !selected && isOwnExclusive
                          ? {
                              background: "color-mix(in srgb, var(--status-online) 12%, transparent)",
                              color: "var(--status-online)",
                            }
                          : undefined
                      }
                    >
                      {isOwnExclusive ? "本项目专属" : "常驻"}
                    </span>
                  ) : null}
                  {selected ? <Check size={12} strokeWidth={2.4} /> : null}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* External members section when a Project is selected */}
      {selectedProject && hasExternalMembers ? (
        <div className="rounded-[12px] border border-[#EBECEF] bg-white p-3 [.dark_&]:border-[var(--edge-hairline)] [.dark_&]:bg-[var(--bg-elevated)]">
          <button
            type="button"
            onClick={() => setExternalExpanded((v) => !v)}
            className="flex w-full items-center justify-between text-left"
            style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-secondary)" }}
          >
            <span className="inline-flex items-center gap-1.5">
              {externalExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              添加项目外成员
            </span>
            <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
              {externalBots.length + externalFriends.length} 位可邀请
            </span>
          </button>

          {externalExpanded ? (
            <div className="mt-3 flex flex-col gap-3 border-t border-[#EBECEF] pt-3 [.dark_&]:border-[var(--edge-hairline)]">
              {pendingExternal ? (
                <div className="flex flex-col gap-2 rounded-[10px] border border-[#E5E7EB] bg-white p-3 [.dark_&]:border-[var(--edge-strong)] [.dark_&]:bg-[var(--bg-canvas)]">
                  <div className="flex items-start gap-2" style={{ fontSize: 12.5, lineHeight: 1.5, color: "var(--ink-primary)" }}>
                    <AlertCircle size={15} className="mt-0.5 shrink-0" style={{ color: "var(--ink-secondary)" }} />
                    <span>
                      将项目外成员「<strong>{pendingExternal.name}</strong>」拉入项目群，对方将可查看本群消息并受项目内容规则约束
                    </span>
                  </div>
                  <div className="flex items-center justify-end gap-1.5">
                    <Button size="xs" variant="ghost" onClick={() => setPendingExternal(null)}>
                      取消
                    </Button>
                    <Button size="xs" variant="primary" onClick={confirmPendingExternal}>
                      确认拉入
                    </Button>
                  </div>
                </div>
              ) : null}

              {externalFriends.length > 0 ? (
                <div className="flex flex-col gap-1.5">
                  <span style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>项目外好友</span>
                  <div className="flex flex-wrap gap-1.5">
                    {externalFriends.map((f) => {
                      const selected = pickedFriends.includes(f.id);
                      return (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => toggleFriend(f, true)}
                          className={cn(
                            "tp-press inline-flex items-center gap-1.5 rounded-full py-1 pr-2.5 pl-1.5 text-[12px] text-[var(--ink-primary)] transition-colors cursor-pointer",
                            selected
                              ? "border border-[#111315] bg-white font-medium [.dark_&]:border-[var(--ink-primary)] [.dark_&]:bg-[var(--bg-canvas)]"
                              : "border border-dashed border-[#D1D5DB] bg-white hover:border-[#9CA3AF] [.dark_&]:border-[var(--edge-strong)] [.dark_&]:bg-transparent",
                          )}
                        >
                          <PersonAvatar name={f.name} avatarUrl={f.avatarUrl} size={18} />
                          <span>{f.name}</span>
                          {selected ? (
                            <span className="rounded border border-[#EBECEF] px-1 text-[10px] text-[var(--ink-secondary)] [.dark_&]:border-[var(--edge-hairline)]">
                              外部
                            </span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              {externalBots.length > 0 ? (
                <div className="flex flex-col gap-1.5">
                  <span style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>项目外机器人</span>
                  <div className="flex flex-wrap gap-1.5">
                    {externalBots.map((b) => {
                      const selected = pickedBots.includes(b.id);
                      return (
                        <button
                          key={b.id}
                          type="button"
                          onClick={() => toggleBot(b, true)}
                          className={cn(
                            "tp-press inline-flex items-center gap-1.5 rounded-full py-1 pr-2.5 pl-1.5 text-[12px] text-[var(--ink-primary)] transition-colors cursor-pointer",
                            selected
                              ? "border border-[#111315] bg-white font-medium [.dark_&]:border-[var(--ink-primary)] [.dark_&]:bg-[var(--bg-canvas)]"
                              : "border border-dashed border-[#D1D5DB] bg-white hover:border-[#9CA3AF] [.dark_&]:border-[var(--edge-strong)] [.dark_&]:bg-transparent",
                          )}
                        >
                          <BotAvatar bot={b} size={18} staticOnly />
                          <span>{b.name}</span>
                          {selected ? (
                            <span className="rounded border border-[#EBECEF] px-1 text-[10px] text-[var(--ink-secondary)] [.dark_&]:border-[var(--edge-hairline)]">
                              外部
                            </span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      <QuickCreateBotModal
        open={quickCreateBotOpen}
        onClose={() => setQuickCreateBotOpen(false)}
        exclusiveProjectId={selectedProject ? selectedProject.id : null}
        subtitle="创建完成后将自动勾选加入当前新建群聊。"
        onCreated={(newBot) => {
          setPickedBots((prev) => (prev.includes(newBot.id) ? prev : [...prev, newBot.id]));
        }}
      />
    </form>
  );
}
