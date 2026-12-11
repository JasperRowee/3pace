import {
  encodeLivingAvatarSpec,
  parseLivingAvatarSpec,
  type Bot,
  type MausState,
} from "@3pace/shared";
import { BotAvatar, Button, LivingAvatarEditor, Modal } from "@3pace/ui";
import {
  Check,
  FileText,
  FolderKanban,
  Hash,
  MessageSquare,
  Palette,
  Plus,
  Sparkles,
  Trash2,
  User,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { AssistantProactiveSettingsCard } from "../../components/AssistantProactiveSettingsCard.tsx";
import { ThreePaceActivitySection } from "../../components/ThreePaceActivitySection.tsx";
import { desktopApi } from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
import { resolveBotAffiliation } from "./botAffiliation.ts";

export interface OpenBotProfileEventDetail {
  botId: string;
}

export function openBotProfile(botId: string): void {
  if (typeof window === "undefined" || !botId) return;
  window.dispatchEvent(
    new CustomEvent<OpenBotProfileEventDetail>("3pace:open-bot-profile", {
      detail: { botId },
    }),
  );
}

type BotProfileTab = "card" | "appearance" | "agents";

const POKE_EXPRESSIONS: readonly MausState[] = ["happy", "celebrate", "surprised", "proud"];

export interface BotProfileModalProps {
  open: boolean;
  botId: string | null;
  onClose: () => void;
}

export function BotProfileModal({ open, botId, onClose }: BotProfileModalProps) {
  const { snapshot, updateBot, updateGroup, openThread, refreshSnapshot } = useAppState();

  const bot = useMemo<Bot | null>(() => {
    if (!botId) return null;
    return snapshot.bots.find((b) => b.id === botId) ?? null;
  }, [botId, snapshot.bots]);

  const isLocalOwner = Boolean(bot && !bot.isRemoteFriendBot);
  const isPersonalAssistant = Boolean(bot && bot.id === snapshot.me.assistantBotId);
  const ownerDisplayName = useMemo(() => {
    if (!bot) return "";
    if (!bot.isRemoteFriendBot) return snapshot.me.name || bot.ownerName || "我";
    return bot.ownerName || "好友";
  }, [bot, snapshot.me.name]);

  const affiliation = useMemo(() => {
    if (!bot) return null;
    return resolveBotAffiliation(bot, snapshot.projects, snapshot.groups);
  }, [bot, snapshot.projects, snapshot.groups]);

  const activeGroups = useMemo(
    () => snapshot.groups.filter((g) => !g.removedByPeer),
    [snapshot.groups],
  );
  const joinedGroups = useMemo(
    () => (bot ? activeGroups.filter((g) => (g.memberBotIds ?? []).includes(bot.id)) : []),
    [activeGroups, bot],
  );
  const availableGroups = useMemo(
    () => (bot ? activeGroups.filter((g) => !(g.memberBotIds ?? []).includes(bot.id)) : []),
    [activeGroups, bot],
  );
  const projectNameById = useMemo(
    () => new Map(snapshot.projects.map((p) => [p.id, p.name])),
    [snapshot.projects],
  );

  const [tab, setTab] = useState<BotProfileTab>("card");
  const [groupBusyId, setGroupBusyId] = useState<string | null>(null);
  const [joinGroupPickerOpen, setJoinGroupPickerOpen] = useState(false);
  const [selectedJoinGroupId, setSelectedJoinGroupId] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // Poke interaction on the Living Avatar Hero
  const [pokeState, setPokeState] = useState<MausState>("idle");
  const [pokeBump, setPokeBump] = useState(false);
  const pokeCountRef = useRef(0);
  const pokeTimerRef = useRef<number | null>(null);

  // Appearance editor draft
  const [draftName, setDraftName] = useState("");
  const [draftTitle, setDraftTitle] = useState("");
  const [draftShape, setDraftShape] = useState("");
  const [draftColor, setDraftColor] = useState("");
  const [savingAppearance, setSavingAppearance] = useState(false);

  // AGENTS.md / systemPrompt draft
  const [draftPrompt, setDraftPrompt] = useState("");
  const [savingPrompt, setSavingPrompt] = useState(false);
  const [savingDispatchScope, setSavingDispatchScope] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !bot) return;
    setTab("card");
    setPokeState("idle");
    setPokeBump(false);
    setSavedNotice(null);
    setGroupBusyId(null);
    setJoinGroupPickerOpen(false);
    setSelectedJoinGroupId("");
    setConfirmDelete(false);
    setDeleting(false);

    const spec = parseLivingAvatarSpec(bot.avatarShape, bot.avatarColor, bot.id);
    setDraftName(bot.name || "");
    setDraftTitle(bot.title || "");
    setDraftShape(
      encodeLivingAvatarSpec({
        shape: spec.shape,
        pattern: spec.pattern,
        glasses: spec.glasses,
        accessory: spec.accessory,
      }),
    );
    setDraftColor(spec.paletteId);
    setDraftPrompt(bot.systemPrompt || "");
  }, [open, bot?.id]);

  useEffect(() => {
    return () => {
      if (pokeTimerRef.current !== null) {
        window.clearTimeout(pokeTimerRef.current);
      }
    };
  }, []);

  const handlePokeHero = () => {
    const nextIdx = pokeCountRef.current % POKE_EXPRESSIONS.length;
    pokeCountRef.current += 1;
    setPokeState(POKE_EXPRESSIONS[nextIdx] ?? "happy");
    setPokeBump(true);
    window.setTimeout(() => setPokeBump(false), 220);
    if (pokeTimerRef.current !== null) {
      window.clearTimeout(pokeTimerRef.current);
    }
    pokeTimerRef.current = window.setTimeout(() => {
      setPokeState("idle");
      pokeTimerRef.current = null;
    }, 1600);
  };

  const handleSaveAppearance = async () => {
    if (!bot || !isLocalOwner || savingAppearance) return;
    setSavingAppearance(true);
    setSavedNotice(null);
    try {
      await updateBot(bot.id, {
        name: draftName.trim() || bot.name,
        title: draftTitle.trim() || bot.title,
        avatarShape: draftShape,
        avatarColor: draftColor,
        avatarUrl: null,
        avatarCrop: "mascot",
      });
      setSavedNotice("形象已更新");
      setTab("card");
    } finally {
      setSavingAppearance(false);
    }
  };

  const handleChangeDispatchScope = async (nextScope: "all" | "real_members_only") => {
    if (!bot || !isLocalOwner || !isPersonalAssistant || savingDispatchScope) return;
    const currentScope = bot.dispatchScope ?? "all";
    if (currentScope === nextScope) return;
    setSavingDispatchScope(true);
    setSavedNotice(null);
    try {
      await updateBot(bot.id, { dispatchScope: nextScope });
      setSavedNotice(nextScope === "real_members_only" ? "已切换为仅派发真实成员" : "已切换为全部可用");
      window.setTimeout(() => setSavedNotice(null), 2000);
    } finally {
      setSavingDispatchScope(false);
    }
  };

  const handleSavePrompt = async () => {
    if (!bot || !isLocalOwner || savingPrompt) return;
    setSavingPrompt(true);
    setSavedNotice(null);
    try {
      await updateBot(bot.id, {
        systemPrompt: draftPrompt,
      });
      setSavedNotice("AGENTS.md 已保存");
      window.setTimeout(() => setSavedNotice(null), 2000);
    } finally {
      setSavingPrompt(false);
    }
  };

  const handleRemoveFromGroup = async (groupId: string) => {
    if (!bot || !isLocalOwner || groupBusyId) return;
    const grp = snapshot.groups.find((g) => g.id === groupId);
    if (!grp) return;
    setGroupBusyId(groupId);
    try {
      const nextBotIds = (grp.memberBotIds ?? []).filter((id) => id !== bot.id);
      await updateGroup(groupId, { memberBotIds: nextBotIds });
    } finally {
      setGroupBusyId(null);
    }
  };

  const handleJoinGroup = async (groupId: string) => {
    if (!bot || !isLocalOwner || !groupId || groupBusyId) return;
    const grp = snapshot.groups.find((g) => g.id === groupId);
    if (!grp) return;
    setGroupBusyId(groupId);
    try {
      const nextBotIds = Array.from(new Set([...(grp.memberBotIds ?? []), bot.id]));
      await updateGroup(groupId, { memberBotIds: nextBotIds });
      setJoinGroupPickerOpen(false);
      setSelectedJoinGroupId("");
    } finally {
      setGroupBusyId(null);
    }
  };

  const handleDeleteBot = async () => {
    if (!bot || !isLocalOwner || isPersonalAssistant || deleting) return;
    setDeleting(true);
    try {
      const ok = await desktopApi.deleteBot(bot.id);
      if (ok) {
        await refreshSnapshot();
        onClose();
      }
    } finally {
      setDeleting(false);
    }
  };

  const promptDirty = Boolean(bot && draftPrompt !== (bot.systemPrompt || ""));

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={bot ? bot.name : "Bot 名片"}
      widthClass={tab === "appearance" ? "max-w-[600px]" : "max-w-[500px]"}
      footer={
        !bot ? (
          <Button variant="ghost" onClick={onClose}>
            关闭
          </Button>
        ) : tab === "appearance" && isLocalOwner ? (
          <>
            <Button variant="ghost" onClick={() => setTab("card")} disabled={savingAppearance}>
              返回名片
            </Button>
            <Button
              variant="primary"
              disabled={savingAppearance || !draftName.trim()}
              onClick={() => void handleSaveAppearance()}
            >
              {savingAppearance ? "保存中…" : "保存形象"}
            </Button>
          </>
        ) : tab === "agents" && isLocalOwner ? (
          <div className="flex w-full items-center justify-between gap-2">
            <span style={{ fontSize: 12, color: "var(--status-online)" }}>
              {savedNotice ?? ""}
            </span>
            <div className="flex items-center gap-2">
              <Button variant="ghost" onClick={() => setTab("card")} disabled={savingPrompt}>
                返回名片
              </Button>
              <Button
                variant="primary"
                disabled={savingPrompt || !promptDirty}
                onClick={() => void handleSavePrompt()}
              >
                <Check size={13} />
                {savingPrompt ? "保存中…" : "保存人设与指令"}
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex w-full items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              {isLocalOwner && !isPersonalAssistant ? (
                confirmDelete ? (
                  <div className="flex items-center gap-1.5">
                    <span
                      className="truncate"
                      style={{ fontSize: 12, fontWeight: 550, color: "var(--status-danger)" }}
                    >
                      确认删除 {bot.name}？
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
                      onClick={() => void handleDeleteBot()}
                    >
                      {deleting ? "删除中…" : "确认删除"}
                    </Button>
                  </div>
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
                    <span>删除机器人</span>
                  </button>
                )
              ) : savedNotice ? (
                <span style={{ fontSize: 12, color: "var(--status-online)" }}>
                  {savedNotice}
                </span>
              ) : null}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Button variant="ghost" onClick={onClose}>
                关闭
              </Button>
              {bot.dmThreadId ? (
                <Button
                  variant="primary"
                  onClick={() => {
                    openThread(bot.dmThreadId);
                    onClose();
                  }}
                >
                  <MessageSquare size={13.5} />
                  发消息
                </Button>
              ) : null}
            </div>
          </div>
        )
      }
    >
      {!bot ? (
        <div className="py-8 text-center" style={{ fontSize: 13.5, color: "var(--ink-tertiary)" }}>
          未找到该 Bot
        </div>
      ) : (
        <div className="flex flex-col gap-3.5">
          {/* Owner-only Minimal Tab Bar */}
          {isLocalOwner ? (
            <div
              role="tablist"
              aria-label="Bot 名片视图"
              className="grid grid-cols-3 gap-1 rounded-[10px] p-1"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              {(
                [
                  { id: "card", label: "名片", icon: Sparkles },
                  { id: "appearance", label: "形象编辑", icon: Palette },
                  { id: "agents", label: "AGENTS.md", icon: FileText },
                ] as const
              ).map((item) => {
                const Icon = item.icon;
                const active = tab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => {
                      setSavedNotice(null);
                      setTab(item.id);
                    }}
                    className="tp-press inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-[7px] border-0 py-1.5 text-[12px] transition-all"
                    style={{
                      background: active ? "var(--bg-elevated)" : "transparent",
                      color: active ? "var(--ink-primary)" : "var(--ink-tertiary)",
                      fontWeight: active ? 600 : 450,
                      boxShadow: active ? "var(--shadow-xs)" : "none",
                    }}
                  >
                    <Icon size={12.5} />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>
          ) : null}

          {tab === "card" ? (
            <>
              {/* 1. Living Avatar Hero (clickable to poke!) + Name/Role + Owner Badge */}
              <div
                className="flex flex-col items-center gap-3 rounded-[16px] px-5 py-5 text-center"
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <button
                  type="button"
                  onClick={handlePokeHero}
                  title="戳一下打个招呼"
                  aria-label={`戳一下 ${bot.name}`}
                  className="cursor-pointer border-0 bg-transparent p-0 outline-none transition-transform"
                  style={{
                    transform: pokeBump ? "scale(0.92)" : "scale(1)",
                    transition: "transform 180ms cubic-bezier(0.34, 1.4, 0.64, 1)",
                  }}
                >
                  <BotAvatar bot={bot} size={92} state={pokeState} title={null} />
                </button>

                <div className="flex flex-col items-center gap-1">
                  <div
                    style={{
                      fontSize: 18,
                      fontWeight: 600,
                      color: "var(--ink-primary)",
                      letterSpacing: "-0.015em",
                    }}
                  >
                    {bot.name}
                  </div>
                  <div style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}>
                    {bot.id === snapshot.me.assistantBotId ? "我的助理" : bot.title || "AI 成员"}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center justify-center gap-1.5">
                    <span
                      className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5"
                      style={{
                        fontSize: 11,
                        fontWeight: 500,
                        background: "var(--bg-elevated)",
                        border: "0.5px solid var(--edge-hairline)",
                        color: "var(--ink-secondary)",
                      }}
                    >
                      <User size={10.5} style={{ color: "var(--ink-tertiary)" }} />
                      主人: {ownerDisplayName}
                    </span>
                    {bot.model ? (
                      <span
                        className="font-mono-code inline-flex items-center rounded-full px-2.5 py-0.5"
                        style={{
                          fontSize: 10.5,
                          background: "var(--bg-subtle)",
                          color: "var(--ink-tertiary)",
                        }}
                      >
                        {bot.model}
                      </span>
                    ) : null}
                  </div>
                </div>
              </div>

              {/* 2. Personal Assistant Dispatch Scope */}
              {isPersonalAssistant && isLocalOwner ? (
                <div
                  className="flex flex-col gap-2 rounded-[14px] p-3.5"
                  style={{
                    background: "var(--bg-elevated)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <User size={13.5} style={{ color: "var(--ink-tertiary)" }} />
                      <span style={{ fontSize: 12.5, fontWeight: 600, color: "var(--ink-primary)" }}>
                        助理派发范围
                      </span>
                    </div>
                    <span style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                      控制助理能否调度 AI 成员
                    </span>
                  </div>
                  <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                    {(
                      [
                        {
                          value: "all" as const,
                          title: "全部可用",
                          desc: "AI 协作 + 真人成员",
                        },
                        {
                          value: "real_members_only" as const,
                          title: "仅派发真实成员",
                          desc: "只负责协调/转交真人，不派 AI 干活",
                        },
                      ] as const
                    ).map((opt) => {
                      const active = (bot.dispatchScope ?? "all") === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          disabled={savingDispatchScope}
                          onClick={() => void handleChangeDispatchScope(opt.value)}
                          className="tp-press flex cursor-pointer flex-col items-start gap-0.5 rounded-[10px] px-3 py-2 text-left transition-colors disabled:opacity-60"
                          style={{
                            background: active
                              ? "color-mix(in srgb, var(--accent-primary, #111827) 8%, var(--bg-canvas))"
                              : "var(--bg-canvas)",
                            border: active
                              ? "1px solid var(--ink-primary)"
                              : "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          <div className="flex w-full items-center justify-between gap-1.5">
                            <span
                              style={{
                                fontSize: 12.5,
                                fontWeight: active ? 600 : 500,
                                color: "var(--ink-primary)",
                              }}
                            >
                              {opt.title}
                            </span>
                            {active ? (
                              <Check size={12} style={{ color: "var(--ink-primary)" }} className="shrink-0" />
                            ) : null}
                          </div>
                          <span style={{ fontSize: 11, color: "var(--ink-muted)", lineHeight: 1.35 }}>
                            {opt.desc}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              {/* 2b. Personal Assistant Proactive Mode & Briefing Preferences */}
              {isPersonalAssistant && isLocalOwner ? (
                <AssistantProactiveSettingsCard />
              ) : null}

              {/* 2. Bot-scoped 3pace Token Squares & Model Usage Share */}
              <ThreePaceActivitySection
                botId={bot.id}
                activityTitle="3pace Token 活跃度"
                modelsTitle="模型用量占比"
              />

              {/* 3. Projects & Groups Affiliation */}
              <div
                className="flex flex-col gap-2.5 rounded-[14px] p-3.5"
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <FolderKanban size={13.5} style={{ color: "var(--ink-tertiary)" }} />
                    <span style={{ fontSize: 12.5, fontWeight: 600, color: "var(--ink-primary)" }}>
                      所在项目与群聊
                    </span>
                  </div>
                  {isLocalOwner && availableGroups.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => {
                        setJoinGroupPickerOpen((v) => !v);
                        if (!selectedJoinGroupId && availableGroups[0]) {
                          setSelectedJoinGroupId(availableGroups[0].id);
                        }
                      }}
                      className="tp-press inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors"
                      style={{
                        background: "var(--bg-elevated)",
                        color: "var(--ink-secondary)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      <Plus size={11.5} />
                      <span>加入群聊</span>
                    </button>
                  ) : null}
                </div>

                {joinGroupPickerOpen && isLocalOwner && availableGroups.length > 0 ? (
                  <div className="flex items-center gap-2">
                    <select
                      value={selectedJoinGroupId || availableGroups[0]?.id || ""}
                      onChange={(e) => setSelectedJoinGroupId(e.target.value)}
                      className="tp-input h-8 min-w-0 flex-1 text-[12px]"
                    >
                      {availableGroups.map((g) => {
                        const projName = g.projectId ? projectNameById.get(g.projectId) : null;
                        return (
                          <option key={g.id} value={g.id}>
                            {g.name}
                            {projName ? ` (${projName})` : ""}
                          </option>
                        );
                      })}
                    </select>
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={Boolean(groupBusyId)}
                      onClick={() =>
                        void handleJoinGroup(selectedJoinGroupId || availableGroups[0]?.id || "")
                      }
                    >
                      加入
                    </Button>
                    <button
                      type="button"
                      onClick={() => setJoinGroupPickerOpen(false)}
                      className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                      aria-label="取消"
                    >
                      <X size={13} />
                    </button>
                  </div>
                ) : null}

                {affiliation && affiliation.joinedProjects.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {affiliation.joinedProjects.map((proj) => (
                      <span
                        key={proj.id}
                        className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5"
                        style={{
                          fontSize: 11,
                          fontWeight: 500,
                          background: "var(--bg-elevated)",
                          color: "var(--ink-secondary)",
                          border: "0.5px solid var(--edge-hairline)",
                        }}
                      >
                        <FolderKanban size={10.5} style={{ color: "var(--ink-tertiary)" }} />
                        <span>{proj.name}</span>
                      </span>
                    ))}
                  </div>
                ) : null}

                {joinedGroups.length > 0 ? (
                  <div className="flex flex-col gap-1.5">
                    {joinedGroups.map((g) => {
                      const projName = g.projectId ? projectNameById.get(g.projectId) : null;
                      const busy = groupBusyId === g.id;
                      return (
                        <div
                          key={g.id}
                          className="group flex items-center gap-2 rounded-[10px] px-2.5 py-2 transition-colors hover:bg-[var(--bg-hover)]"
                          style={{
                            background: "var(--bg-elevated)",
                            border: "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              openThread(g.threadId);
                              onClose();
                            }}
                            className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 border-0 bg-transparent p-0 text-left outline-none"
                          >
                            <Hash size={13} className="shrink-0" style={{ color: "var(--ink-tertiary)" }} />
                            <div className="min-w-0 flex-1">
                              <div
                                className="truncate"
                                style={{ fontSize: 12.5, fontWeight: 550, color: "var(--ink-primary)" }}
                              >
                                {g.name}
                              </div>
                              {projName ? (
                                <div className="truncate" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                                  项目 · {projName}
                                </div>
                              ) : null}
                            </div>
                          </button>
                          {isLocalOwner ? (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleRemoveFromGroup(g.id)}
                              className="shrink-0 cursor-pointer rounded-full border-0 bg-transparent px-2 py-0.5 text-[11px] text-[var(--ink-muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--status-danger)]"
                            >
                              {busy ? "移出中…" : "移出该群"}
                            </button>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                    暂未加入任何群聊
                  </div>
                )}
              </div>
            </>
          ) : null}

          {tab === "appearance" && isLocalOwner ? (
            <div className="flex flex-col gap-3.5">
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <label className="flex flex-col gap-1">
                  <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
                    名称
                  </span>
                  <input
                    type="text"
                    value={draftName}
                    onChange={(e) => setDraftName(e.target.value)}
                    className="tp-input"
                    placeholder="Bot 名字"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
                    角色定位
                  </span>
                  <input
                    type="text"
                    value={draftTitle}
                    onChange={(e) => setDraftTitle(e.target.value)}
                    className="tp-input"
                    placeholder="例如：架构师 / 设计助理"
                  />
                </label>
              </div>
              <LivingAvatarEditor
                seed={bot.id}
                name={draftName.trim() || bot.name}
                shape={draftShape}
                color={draftColor}
                onChangeShape={setDraftShape}
                onChangeColor={setDraftColor}
              />
            </div>
          ) : null}

          {tab === "agents" && isLocalOwner ? (
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span style={{ fontSize: 12.5, fontWeight: 550, color: "var(--ink-primary)" }}>
                  AGENTS.md / 人设与指令
                </span>
                <span style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                  直接作用于该 Bot 的系统提示词
                </span>
              </div>
              <textarea
                rows={12}
                value={draftPrompt}
                onChange={(e) => setDraftPrompt(e.target.value)}
                placeholder="在此编写该 Bot 的角色定位、工作原则、回复风格与边界约定…"
                className="tp-textarea font-mono-code w-full"
                style={{
                  fontSize: 12.5,
                  lineHeight: 1.6,
                  minHeight: 240,
                  padding: "10px 12px",
                  borderRadius: 12,
                  background: "var(--bg-elevated)",
                }}
              />
            </div>
          ) : null}
        </div>
      )}
    </Modal>
  );
}
