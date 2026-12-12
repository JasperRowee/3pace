import type {
  Bot,
  BotGuardrailRule,
  BotSlashCommand,
  EngineAccountStatus,
} from "@3pace/shared";
import { Badge, BotAvatar, Button, Checkbox, SelectMenu, Switch } from "@3pace/ui";
import {
  Box,
  FolderKanban,
  Hash,
  KeyRound,
  Laptop,
  MessageSquare,
  MonitorCog,
  Palette,
  Plus,
  Save,
  Shield,
  Terminal,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { desktopApi, isFieldOmitted } from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
import { BotAppearanceModal } from "./BotAppearanceModal.tsx";
import { resolveBotAffiliation } from "./botAffiliation.ts";

const DEFAULT_ACCOUNT_KEY = "__default__";
const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

export function BotInspector({ bot, onDeleted }: { bot: Bot; onDeleted?: () => void }) {
  const { snapshot, updateBot, openThread, refreshSnapshot } = useAppState();
  const [memGeneral, setMemGeneral] = useState(bot.memoryGeneral);
  const [memPrivate, setMemPrivate] = useState(bot.memoryOwnerPrivate);
  const [baselineGeneral, setBaselineGeneral] = useState(bot.memoryGeneral);
  const [baselinePrivate, setBaselinePrivate] = useState(bot.memoryOwnerPrivate);
  const [loadingMemory, setLoadingMemory] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [memHydrated, setMemHydrated] = useState(
    () =>
      Boolean(bot.isRemoteFriendBot) ||
      (!isFieldOmitted(bot, "memoryGeneral") && !isFieldOmitted(bot, "memoryOwnerPrivate")),
  );
  const [memRetryNonce, setMemRetryNonce] = useState(0);
  const [savedToast, setSavedToast] = useState(false);
  const [addingCmd, setAddingCmd] = useState(false);
  const [newCmd, setNewCmd] = useState("");
  const [newCmdDesc, setNewCmdDesc] = useState("");
  const [newCmdPrompt, setNewCmdPrompt] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [engines, setEngines] = useState<EngineAccountStatus[]>([]);
  const [appearanceModalOpen, setAppearanceModalOpen] = useState(false);
  const [addingGuardrail, setAddingGuardrail] = useState(false);
  const [newGuardrailName, setNewGuardrailName] = useState("");
  const [newGuardrailDesc, setNewGuardrailDesc] = useState("");
  const [newGuardrailKind, setNewGuardrailKind] = useState<"hard_block" | "soft_rule">("hard_block");
  const [newGuardrailPolicy, setNewGuardrailPolicy] = useState<BotGuardrailRule["policy"]>("confirm");
  const [busyGuardrailId, setBusyGuardrailId] = useState<string | null>(null);

  const slashCommands = bot.slashCommands ?? [];

  useEffect(() => {
    let active = true;
    void desktopApi.fetchEnginesStatus().then((res) => {
      if (active && res?.engines) {
        setEngines(res.engines);
      }
    });
    return () => {
      active = false;
    };
  }, [bot.engine]);

  useEffect(() => {
    let cancelled = false;
    setMemGeneral(bot.memoryGeneral);
    setMemPrivate(bot.memoryOwnerPrivate);
    setBaselineGeneral(bot.memoryGeneral);
    setBaselinePrivate(bot.memoryOwnerPrivate);
    setConfirmDelete(false);
    setDeleting(false);
    setAppearanceModalOpen(false);
    setLoadingMemory(false);
    setLoadError(null);
    const needsHydration =
      !bot.isRemoteFriendBot &&
      (isFieldOmitted(bot, "memoryGeneral") || isFieldOmitted(bot, "memoryOwnerPrivate"));
    if (needsHydration) {
      setMemHydrated(false);
      setLoadingMemory(true);
      void desktopApi
        .fetchBotById(bot.id)
        .then((full) => {
          if (cancelled) return;
          if (!full || isFieldOmitted(full, "memoryGeneral") || isFieldOmitted(full, "memoryOwnerPrivate")) {
            setLoadError("加载助手记忆失败，已禁用保存以防覆盖原有记忆。");
            return;
          }
          setMemGeneral(full.memoryGeneral ?? "");
          setMemPrivate(full.memoryOwnerPrivate ?? "");
          setBaselineGeneral(full.memoryGeneral ?? "");
          setBaselinePrivate(full.memoryOwnerPrivate ?? "");
          setMemHydrated(true);
          setLoadError(null);
        })
        .catch(() => {
          if (cancelled) return;
          setLoadError("加载助手记忆失败，已禁用保存以防覆盖原有记忆。");
        })
        .finally(() => {
          if (!cancelled) setLoadingMemory(false);
        });
    } else {
      setMemHydrated(true);
    }
    return () => {
      cancelled = true;
    };
  }, [bot.id, bot.memoryGeneral, bot.memoryOwnerPrivate, bot.isRemoteFriendBot, memRetryNonce]);

  const affiliation = useMemo(
    () => resolveBotAffiliation(bot, snapshot.projects, snapshot.groups),
    [bot, snapshot.projects, snapshot.groups],
  );

  const engineStatus = useMemo(
    () => engines.find((e) => e.engine === bot.engine),
    [engines, bot.engine],
  );

  const accountOptions = useMemo(() => {
    const rawAccounts = engineStatus?.accounts ?? [];
    const opts: Array<{ value: string; label: string; description?: string }> = [
      {
        value: DEFAULT_ACCOUNT_KEY,
        label: "默认本机账号",
        description: `跟随 ${engineStatus?.label ?? bot.engine} 当前默认活跃凭证`,
      },
    ];
    for (const acc of rawAccounts) {
      if (acc.isDefault) continue;
      opts.push({
        value: acc.id,
        label: acc.label,
        description: acc.authenticated ? "CLI / 凭证已就绪" : acc.profileDir,
      });
    }
    if (bot.accountProfileId && !opts.some((o) => o.value === bot.accountProfileId)) {
      const matchedDefault = rawAccounts.find((a) => a.id === bot.accountProfileId);
      if (matchedDefault && !matchedDefault.isDefault) {
        opts.push({ value: matchedDefault.id, label: matchedDefault.label });
      } else if (!matchedDefault) {
        opts.push({ value: bot.accountProfileId, label: `账号 (${bot.accountProfileId})` });
      }
    }
    return opts;
  }, [engineStatus, bot.engine, bot.accountProfileId]);

  const selectedAccountValue = useMemo(() => {
    if (!bot.accountProfileId) return DEFAULT_ACCOUNT_KEY;
    const rawDefault = (engineStatus?.accounts ?? []).find((a) => a.id === bot.accountProfileId && a.isDefault);
    if (rawDefault) return DEFAULT_ACCOUNT_KEY;
    return bot.accountProfileId;
  }, [bot.accountProfileId, engineStatus]);

  const handleAddSlashCommand = () => {
    const clean = newCmd.trim().replace(/^\/+/, "").replace(/\s+/g, "-");
    if (!clean) return;
    const item: BotSlashCommand = {
      id: `cmd_${Date.now().toString(36)}`,
      command: clean,
      description: newCmdDesc.trim() || `调用 /${clean}`,
      promptTemplate: newCmdPrompt.trim() || `请执行 /${clean}：`,
    };
    const next = [...slashCommands.filter((c) => c.command !== clean), item];
    void updateBot(bot.id, { slashCommands: next });
    setNewCmd("");
    setNewCmdDesc("");
    setNewCmdPrompt("");
    setAddingCmd(false);
  };

  const handleRemoveSlashCommand = (id: string) => {
    void updateBot(bot.id, { slashCommands: slashCommands.filter((c) => c.id !== id) });
  };

  const handleDeleteBot = async () => {
    if (deleting) return;
    setDeleting(true);
    try {
      const ok = await desktopApi.deleteBot(bot.id);
      if (ok) {
        onDeleted?.();
        await refreshSnapshot();
      }
    } finally {
      setDeleting(false);
      setConfirmDelete(false);
    }
  };

  const isRemote = Boolean(bot.isRemoteFriendBot);
  const isPersonalAssistant =
    bot.id === "bot_assistant" ||
    Boolean(snapshot.me.assistantBotId && bot.id === snapshot.me.assistantBotId) ||
    Boolean((bot as Bot & { isPersonalAssistant?: boolean }).isPersonalAssistant);
  const existingBotNames = useMemo(() => snapshot.bots.map((b) => b.name), [snapshot.bots]);

  const policy = bot.callPolicy;
  const allowAllInGroups = (policy.allowedCallers ?? []).includes("*");
  const memDirty =
    !isRemote &&
    memHydrated &&
    !loadingMemory &&
    !loadError &&
    (memGeneral !== baselineGeneral || memPrivate !== baselinePrivate);

  const patchPolicy = (partial: Partial<Bot["callPolicy"]>) => {
    if (isRemote) return;
    void updateBot(bot.id, { callPolicy: { ...policy, ...partial } });
  };

  const customGuardrails: BotGuardrailRule[] = policy.customGuardrails ?? [];
  const hardGuardrails = customGuardrails.filter((g) => g.kind !== "soft_rule");
  const softGuardrails = customGuardrails.filter((g) => g.kind === "soft_rule");

  const handleAddGuardrail = (presetName?: string) => {
    const cleanName = (presetName ?? newGuardrailName).trim();
    if (!cleanName || isRemote) return;
    if (customGuardrails.some((g) => g.name.trim() === cleanName)) return;
    const kind = presetName ? "hard_block" : newGuardrailKind;
    const rule: BotGuardrailRule = {
      id: `gr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      name: cleanName,
      description: presetName ? undefined : newGuardrailDesc.trim() || undefined,
      kind,
      scope: "bot",
      enabled: true,
      policy: presetName ? "confirm" : kind === "soft_rule" ? "confirm" : newGuardrailPolicy,
      createdAt: Date.now(),
    };
    patchPolicy({ customGuardrails: [...customGuardrails, rule] });
    if (!presetName) {
      setNewGuardrailName("");
      setNewGuardrailDesc("");
      setNewGuardrailKind("hard_block");
      setNewGuardrailPolicy("confirm");
      setAddingGuardrail(false);
    }
  };

  const handlePatchGuardrail = async (
    ruleId: string,
    patch: Partial<Pick<BotGuardrailRule, "enabled" | "policy" | "name" | "description">>,
  ) => {
    if (isRemote || busyGuardrailId === ruleId) return;
    setBusyGuardrailId(ruleId);
    try {
      const res = await fetch(
        `${API_ORIGIN}/api/bots/${encodeURIComponent(bot.id)}/guardrails/${encodeURIComponent(ruleId)}`,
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
      // Fallback to direct bot policy patch if server endpoint returns non-2xx
      patchPolicy({
        customGuardrails: customGuardrails.map((g) => (g.id === ruleId ? { ...g, ...patch } : g)),
      });
    } catch {
      patchPolicy({
        customGuardrails: customGuardrails.map((g) => (g.id === ruleId ? { ...g, ...patch } : g)),
      });
    } finally {
      setBusyGuardrailId(null);
    }
  };

  const handleDeleteGuardrail = async (ruleId: string) => {
    if (isRemote || busyGuardrailId === ruleId) return;
    setBusyGuardrailId(ruleId);
    try {
      const res = await fetch(
        `${API_ORIGIN}/api/bots/${encodeURIComponent(bot.id)}/guardrails/${encodeURIComponent(ruleId)}`,
        { method: "DELETE" },
      );
      if (res.ok) {
        await refreshSnapshot();
        return;
      }
      patchPolicy({
        customGuardrails: customGuardrails.filter((g) => g.id !== ruleId),
      });
    } catch {
      patchPolicy({
        customGuardrails: customGuardrails.filter((g) => g.id !== ruleId),
      });
    } finally {
      setBusyGuardrailId(null);
    }
  };

  const renderGuardrailSlimRow = (rule: BotGuardrailRule, idx: number) => {
    const isEnabled = rule.enabled !== false;
    const isSoft = rule.kind === "soft_rule";
    const hits = typeof rule.hitCount === "number" && rule.hitCount > 0 ? rule.hitCount : 0;
    const isBusy = busyGuardrailId === rule.id;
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
            disabled={isSoft || isBusy}
            title={isSoft ? "软铁律（自动注入系统提示）" : "点击切换拦截策略"}
            onClick={() => {
              if (!isSoft) void handlePatchGuardrail(rule.id, { policy: nextPolicy });
            }}
            className="rounded-full border-0 px-2 py-0.5 text-[10.5px] font-medium transition-opacity disabled:cursor-default"
            style={{
              ...policyStyle,
              cursor: isSoft ? "default" : "pointer",
            }}
          >
            {policyLabel}
          </button>

          <Switch
            checked={isEnabled}
            disabled={isBusy}
            onChange={(next) => void handlePatchGuardrail(rule.id, { enabled: next })}
          />

          <button
            type="button"
            title="删除护栏"
            disabled={isBusy}
            onClick={() => void handleDeleteGuardrail(rule.id)}
            className="tp-icon-btn hover:text-red-500 disabled:opacity-40"
            style={{ width: 24, height: 24 }}
          >
            <Trash2 size={12} />
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="mx-auto flex w-full max-w-[840px] flex-col">
      {/* Read-Only Banner for Remote Friend Bots */}
      {isRemote ? (
        <div
          className="mb-4 flex items-center justify-between gap-3 py-2.5"
          style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <Shield size={14.5} className="shrink-0 text-[var(--ink-secondary)]" />
            <span className="text-[12.5px] font-normal leading-[1.5] text-[var(--ink-secondary)]">
              这是好友的机器人，仅可查看与在群聊中协作，无法修改或删除
            </span>
          </div>
          <span
            className="shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium text-[var(--ink-secondary)]"
            style={{ background: "var(--bg-subtle)" }}
          >
            只读
          </span>
        </div>
      ) : null}

      {/* Header + Affiliation & Membership Summary + Clean Meta Selectors */}
      <div className="flex flex-col gap-4 pb-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 items-center gap-4">
            {isRemote ? (
              <div className="relative flex shrink-0 items-center justify-center rounded-[16px] p-1">
                <BotAvatar bot={bot} size={56} state={bot.mascotExpression ?? "idle"} />
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setAppearanceModalOpen(true)}
                title="点击自定义形象与名字"
                className="tp-press relative flex shrink-0 items-center justify-center rounded-[16px] p-1 transition-colors hover:bg-[var(--bg-subtle)]"
              >
                <BotAvatar bot={bot} size={56} state={bot.mascotExpression ?? "idle"} followPointer />
              </button>
            )}

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span style={{ fontSize: 18.5, fontWeight: 550, color: "var(--ink-primary)" }}>{bot.name}</span>
                <Badge tone={bot.busy ? "online" : "neutral"}>{bot.title || "AI 成员"}</Badge>

                {isRemote ? (
                  <span
                    className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5"
                    style={{
                      fontSize: 11,
                      fontWeight: 500,
                      background: "var(--bg-subtle)",
                      color: "var(--ink-secondary)",
                    }}
                  >
                    好友机器人 · 来自 {bot.ownerName || "好友"}
                  </span>
                ) : (
                  <>
                    {/* Crisp Affiliation Badge */}
                    <span
                      className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5"
                      style={{
                        fontSize: 11,
                        fontWeight: 500,
                        background: affiliation.isExclusive
                          ? "color-mix(in srgb, var(--status-online) 12%, transparent)"
                          : "var(--bg-subtle)",
                        color: affiliation.isExclusive ? "var(--status-online)" : "var(--ink-secondary)",
                      }}
                    >
                      {affiliation.badgeLabel}
                    </span>

                    <button
                      type="button"
                      onClick={() => setAppearanceModalOpen(true)}
                      className="tp-chip"
                      style={{ height: 25, fontSize: 11.5, color: "var(--ink-secondary)" }}
                    >
                      <Palette size={12} />
                      <span>自定义形象</span>
                    </button>
                  </>
                )}
              </div>

              <div
                className="mt-1.5 flex flex-wrap items-center gap-2"
                style={{ fontSize: 12, color: "var(--ink-tertiary)" }}
              >
                <Laptop size={12.5} />
                <span>
                  宿主：{bot.ownerName} · {bot.ownerDeviceName}
                </span>
                <span>·</span>
                <span className="font-mono-code">
                  {bot.engine} / {bot.model}
                </span>
              </div>

              {/* Associated Group Chats */}
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5" style={{ fontSize: 11.5 }}>
                <span style={{ color: "var(--ink-muted)" }}>关联群组：</span>
                {affiliation.joinedGroups.length > 0 ? (
                  affiliation.joinedGroups.map((grp) => (
                    <button
                      key={grp.id}
                      type="button"
                      onClick={() => openThread(grp.threadId)}
                      className="tp-press inline-flex items-center gap-1 rounded-full px-2 py-0.5 transition-colors hover:bg-[var(--bg-hover)]"
                      style={{
                        background: "var(--bg-subtle)",
                        color: "var(--ink-secondary)",
                        fontSize: 11,
                        fontWeight: 500,
                      }}
                      title={`打开群聊 #${grp.name}`}
                    >
                      <Hash size={10} style={{ color: "var(--ink-muted)" }} />
                      <span>{grp.name}</span>
                    </button>
                  ))
                ) : (
                  <span style={{ color: "var(--ink-muted)" }}>
                    {isRemote ? "暂未加入共同群聊" : "暂未加入群聊（仅私聊）"}
                  </span>
                )}
              </div>
            </div>
          </div>

          {!isRemote ? (
            <div className="flex shrink-0 items-center gap-2">
              {confirmDelete ? (
                <>
                  <Button size="sm" variant="ghost" disabled={deleting} onClick={() => setConfirmDelete(false)}>
                    取消
                  </Button>
                  <Button size="sm" variant="danger" disabled={deleting} onClick={() => void handleDeleteBot()}>
                    <Trash2 size={13} />
                    {deleting ? "删除中…" : "确认删除"}
                  </Button>
                </>
              ) : (
                <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(true)}>
                  <Trash2 size={13} />
                  删除机器人
                </Button>
              )}
              <Button size="sm" variant="primary" onClick={() => openThread(bot.dmThreadId)}>
                <MessageSquare size={13.5} />
                发私聊消息
              </Button>
            </div>
          ) : null}
        </div>

        {/* Engine Account & Runtime Selector Strip (hidden/read-only for Remote Friend Bot) */}
        {!isRemote ? (
          <div
            className="grid grid-cols-1 gap-4 pt-4 md:grid-cols-2"
            style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
          >
            <div>
              <div
                className="flex items-center gap-1.5"
                style={{ fontSize: 11.5, fontWeight: 500, color: "var(--ink-tertiary)", marginBottom: 6 }}
              >
                <KeyRound size={11.5} />
                <span>绑定引擎账号 ({bot.engine})</span>
              </div>
              <SelectMenu
                value={selectedAccountValue}
                onChange={(val) =>
                  void updateBot(bot.id, {
                    accountProfileId: val === DEFAULT_ACCOUNT_KEY ? null : val,
                  })
                }
                options={accountOptions}
                className="w-full"
              />
            </div>

            <div>
              <div
                className="flex items-center gap-1.5"
                style={{ fontSize: 11.5, fontWeight: 500, color: "var(--ink-tertiary)", marginBottom: 6 }}
              >
                <Box size={11.5} />
                <span>默认执行环境</span>
              </div>
              <SelectMenu
                value={bot.runtimeTarget ?? "local_mac"}
                onChange={(val) =>
                  void updateBot(bot.id, {
                    runtimeTarget: val as NonNullable<Bot["runtimeTarget"]>,
                  })
                }
                options={[
                  { value: "local_mac", label: "本机 macOS", description: "直接在当前 Mac 用户会话运行" },
                  { value: "linux_sandbox", label: "Linux 隔离沙盒", description: "在隔离容器内运行构建与命令" },
                  { value: "background_mac", label: "后台电脑会话", description: "独立后台目录与无焦点自动化" },
                ]}
                className="w-full"
              />
            </div>
          </div>
        ) : null}
      </div>

      {/* Dual-Layer Memory — Flat Hairline Section */}
      {!isRemote ? (
        <div
          className="flex flex-col gap-3.5 py-6"
          style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
        >
          <div className="flex items-center justify-between gap-2">
            <div>
              <div style={{ fontSize: 14, fontWeight: 550, color: "var(--ink-primary)" }}>双层记忆隔离架构</div>
              <div className="mt-0.5" style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
                通用方法论跨群复用，主人私密记忆在多人合作群默认自动隔离
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              {loadError ? (
                <Button
                  size="xs"
                  variant="secondary"
                  disabled={loadingMemory}
                  onClick={() => setMemRetryNonce((n) => n + 1)}
                >
                  重试加载
                </Button>
              ) : null}
              <Button
                size="xs"
                variant={memDirty ? "primary" : "secondary"}
                disabled={loadingMemory || !memHydrated || Boolean(loadError) || !memDirty}
                onClick={async () => {
                  if (loadingMemory || !memHydrated || loadError) return;
                  const patch: Partial<Bot> = {};
                  if (memGeneral !== baselineGeneral) patch.memoryGeneral = memGeneral;
                  if (memPrivate !== baselinePrivate) patch.memoryOwnerPrivate = memPrivate;
                  if (Object.keys(patch).length === 0) return;
                  await updateBot(bot.id, patch);
                  if (patch.memoryGeneral !== undefined) setBaselineGeneral(memGeneral);
                  if (patch.memoryOwnerPrivate !== undefined) setBaselinePrivate(memPrivate);
                  setSavedToast(true);
                  window.setTimeout(() => setSavedToast(false), 1400);
                }}
              >
                <Save size={12} />
                {loadingMemory ? "加载记忆中…" : loadError ? "加载失败" : savedToast ? "记忆已保存" : "保存记忆"}
              </Button>
            </div>
          </div>

          {loadError ? (
            <div
              className="flex items-center justify-between gap-2 rounded-[10px] px-3 py-2 text-[12px]"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
                color: "var(--status-danger)",
              }}
            >
              <span>{loadError}</span>
              <Button size="xs" variant="secondary" onClick={() => setMemRetryNonce((n) => n + 1)}>
                重试
              </Button>
            </div>
          ) : null}

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>通用技能与方法论记忆</span>
                <Badge>跨群可用</Badge>
              </div>
              <textarea
                rows={4}
                disabled={loadingMemory || !memHydrated || Boolean(loadError)}
                value={memGeneral}
                onChange={(e) => setMemGeneral(e.target.value)}
                placeholder={
                  loadingMemory
                    ? "正在加载通用记忆…"
                    : loadError
                      ? "记忆加载失败，请先点击重试"
                      : "工作习惯、代码规范、SOP，可在被拉入的合作群正常发挥…"
                }
                className="tp-textarea font-mono-code w-full rounded-[10px] p-3 disabled:cursor-not-allowed disabled:opacity-60"
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-hairline)",
                  fontSize: 12,
                }}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>主人私密记忆</span>
                <Badge tone="warning">外部群默认隔离</Badge>
              </div>
              <textarea
                rows={4}
                disabled={loadingMemory || !memHydrated || Boolean(loadError)}
                value={memPrivate}
                onChange={(e) => setMemPrivate(e.target.value)}
                placeholder={
                  loadingMemory
                    ? "正在加载私密记忆…"
                    : loadError
                      ? "记忆加载失败，请先点击重试"
                      : "与主人的私聊上下文、私人偏好与未共享文件，多人群聊自动屏蔽…"
                }
                className="tp-textarea font-mono-code w-full rounded-[10px] p-3 disabled:cursor-not-allowed disabled:opacity-60"
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-hairline)",
                  fontSize: 12,
                }}
              />
            </div>
          </div>
        </div>
      ) : null}

      {/* Calm Hairline Call Policy & Poteto Guardrails — Flat macOS Settings Rows */}
      {!isRemote ? (
        <div
          className="flex flex-col gap-5 py-6"
          style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Shield size={14.5} style={{ color: "var(--ink-secondary)" }} />
              <span style={{ fontSize: 14, fontWeight: 550, color: "var(--ink-primary)" }}>
                本机硬件调用权限护栏
              </span>
            </div>
            <Badge>{bot.ownerDeviceName}</Badge>
          </div>

          <div className="flex flex-col gap-2">
            <div style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-tertiary)" }}>允许谁调用该 Bot</div>
            <div className="flex flex-wrap items-center gap-3">
              <Checkbox
                checked={allowAllInGroups}
                label="所有我主动拉入同群的成员 (*)"
                onChange={(next) =>
                  patchPolicy({ allowedCallers: next ? ["*"] : snapshot.friends.slice(0, 1).map((f) => f.id) })
                }
              />
              {!allowAllInGroups
                ? snapshot.friends.map((fr) => (
                    <Checkbox
                      key={fr.id}
                      checked={(policy.allowedCallers ?? []).includes(fr.id)}
                      label={fr.name}
                      onChange={(next) => {
                        const curr = policy.allowedCallers ?? [];
                        const ids = next ? [...curr, fr.id] : curr.filter((id) => id !== fr.id);
                        patchPolicy({ allowedCallers: ids });
                      }}
                    />
                  ))
                : null}
            </div>
          </div>

          <div className="flex flex-col">
            <div
              className="flex items-center justify-between py-2.5"
              style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
            >
              <div>
                <div style={{ fontSize: 13, fontWeight: 500 }}>允许对话与只读查询</div>
                <div style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>响应聊天提问、检索已授权上下文</div>
              </div>
              <Switch checked={policy.allowChatAndRead} onChange={(v) => patchPolicy({ allowChatAndRead: v })} />
            </div>

            <div
              className="flex items-center justify-between py-2.5"
              style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
            >
              <div>
                <div style={{ fontSize: 13, fontWeight: 500 }}>允许改写文档与表格</div>
                <div style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>在共享文档和表格中直接生成修改差异</div>
              </div>
              <Switch checked={policy.allowDocAndSheetWrite} onChange={(v) => patchPolicy({ allowDocAndSheetWrite: v })} />
            </div>

            <div
              className="flex items-center justify-between py-2.5"
              style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
            >
              <div>
                <div style={{ fontSize: 13, fontWeight: 500 }}>允许执行本机 Shell 命令</div>
                <div style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>运行构建、测试与脚本命令</div>
              </div>
              <Switch checked={policy.allowShellExecution} onChange={(v) => patchPolicy({ allowShellExecution: v })} />
            </div>

            <div
              className="flex items-center justify-between py-2.5"
              style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
            >
              <div>
                <div style={{ fontSize: 13, fontWeight: 500 }}>允许操作小程序 & 浏览器</div>
                <div style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>驱动小程序 DOM 或浏览器自动化点击填表</div>
              </div>
              <Switch
                checked={policy.allowMiniAppWrite && policy.allowBrowserControl}
                onChange={(v) => patchPolicy({ allowMiniAppWrite: v, allowBrowserControl: v })}
              />
            </div>

            <div
              className="flex items-center justify-between py-2.5"
              style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
            >
              <div className="min-w-0 pr-3">
                <div className="flex items-center gap-1.5" style={{ fontSize: 13, fontWeight: 500 }}>
                  <MonitorCog size={13.5} style={{ color: "var(--ink-secondary)" }} />
                  <span>允许操控操作系统 (macOS Computer Use)</span>
                </div>
                <div style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                  通过辅助功能与 AppleScript 操控桌面应用，高风险操作仍需确认卡片
                </div>
              </div>
              <Switch checked={Boolean(policy.allowOsControl)} onChange={(v) => patchPolicy({ allowOsControl: v })} />
            </div>

            <div
              className="flex items-center justify-between py-2.5"
              style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
            >
              <div>
                <div style={{ fontSize: 13, fontWeight: 500 }}>允许外部群引用主人私密记忆</div>
                <div style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                  默认关闭，防止合作群成员套取你与 Bot 私聊中的私人信息
                </div>
              </div>
              <Switch
                checked={policy.exposeOwnerPrivateMemoryInGroups}
                onChange={(v) => patchPolicy({ exposeOwnerPrivateMemoryInGroups: v })}
              />
            </div>
          </div>

          {/* Poteto Guardrails Slim Row UI (硬拦截护栏 + 工程铁律) */}
          <div
            className="flex flex-col gap-3 pt-4"
            style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div style={{ fontSize: 13, fontWeight: 550, color: "var(--ink-primary)" }}>
                  自定义护栏与工程铁律 ({customGuardrails.length})
                </div>
                <div style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                  硬拦截护栏在服务端强校验拦截；工程铁律自动注入提醒，单 Bot 精简上限 15 条
                </div>
              </div>
              <Button size="xs" variant="secondary" onClick={() => setAddingGuardrail((v) => !v)}>
                <Plus size={12} /> 添加自定义护栏
              </Button>
            </div>

            {addingGuardrail ? (
              <div
                className="flex flex-col gap-2 py-2.5"
                style={{ borderTop: "0.5px solid var(--edge-hairline)", borderBottom: "0.5px solid var(--edge-hairline)" }}
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <span style={{ fontSize: 11, color: "var(--ink-muted)" }}>快速预设：</span>
                  {["删除文件", "资金与支付", "对外发消息", "生产环境变更"].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => handleAddGuardrail(preset)}
                      className="tp-press rounded-full px-2 py-0.5 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                      style={{
                        background: "var(--bg-subtle)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      + {preset}
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={newGuardrailKind}
                    onChange={(e) => setNewGuardrailKind(e.target.value as "hard_block" | "soft_rule")}
                    className="tp-input h-8 px-2 text-[12px]"
                  >
                    <option value="hard_block">硬拦截护栏</option>
                    <option value="soft_rule">工程铁律</option>
                  </select>
                  <input
                    autoFocus
                    type="text"
                    value={newGuardrailName}
                    onChange={(e) => setNewGuardrailName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleAddGuardrail();
                      } else if (e.key === "Escape") {
                        setAddingGuardrail(false);
                      }
                    }}
                    placeholder={
                      newGuardrailKind === "soft_rule"
                        ? "输入一句话工程铁律，如：修改 DB 前必须先写回滚脚本"
                        : "输入护栏名称，如：访问生产数据库"
                    }
                    className="tp-input h-8 min-w-[180px] flex-1 px-2.5 text-[12px]"
                  />
                  {newGuardrailKind === "hard_block" ? (
                    <select
                      value={newGuardrailPolicy}
                      onChange={(e) => setNewGuardrailPolicy(e.target.value as BotGuardrailRule["policy"])}
                      className="tp-input h-8 px-2 text-[12px]"
                    >
                      <option value="allow">允许</option>
                      <option value="confirm">需确认</option>
                      <option value="deny">禁止</option>
                    </select>
                  ) : null}
                  <Button size="xs" variant="ghost" onClick={() => setAddingGuardrail(false)}>
                    取消
                  </Button>
                  <Button
                    size="xs"
                    variant="primary"
                    disabled={!newGuardrailName.trim()}
                    onClick={() => handleAddGuardrail()}
                  >
                    添加
                  </Button>
                </div>
                <input
                  type="text"
                  value={newGuardrailDesc}
                  onChange={(e) => setNewGuardrailDesc(e.target.value)}
                  placeholder="补充说明（可选）"
                  className="tp-input h-7.5 w-full px-2.5 text-[11.5px]"
                />
              </div>
            ) : null}

            {customGuardrails.length === 0 ? (
              <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                尚未添加自定义护栏；可在任意 Bot 消息下点「立护栏」从失误一键沉淀，或点击上方添加。
              </div>
            ) : (
              <div className="flex flex-col gap-3">
                {hardGuardrails.length > 0 ? (
                  <div className="flex flex-col">
                    <div
                      className="pb-1 text-[11px] font-medium uppercase tracking-wide"
                      style={{ color: "var(--ink-muted)" }}
                    >
                      硬拦截护栏 · {hardGuardrails.length}
                    </div>
                    {hardGuardrails.map((rule, idx) => renderGuardrailSlimRow(rule, idx))}
                  </div>
                ) : null}

                {softGuardrails.length > 0 ? (
                  <div
                    className="flex flex-col pt-2"
                    style={hardGuardrails.length > 0 ? { borderTop: "0.5px solid var(--edge-hairline)" } : undefined}
                  >
                    <div
                      className="pb-1 text-[11px] font-medium uppercase tracking-wide"
                      style={{ color: "var(--ink-muted)" }}
                    >
                      工程铁律 · {softGuardrails.length}/15
                    </div>
                    {softGuardrails.map((rule, idx) => renderGuardrailSlimRow(rule, idx))}
                  </div>
                ) : null}
              </div>
            )}
          </div>
        </div>
      ) : null}

      {/* Bot-specific Slash Commands — Flat Hairline Section */}
      <div
        className="flex flex-col gap-3 py-6"
        style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <Terminal size={14.5} style={{ color: "var(--ink-secondary)", flexShrink: 0 }} />
            <span style={{ fontSize: 14, fontWeight: 550, color: "var(--ink-primary)" }}>专属斜杠命令</span>
            <span className="truncate" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
              {isRemote ? `群聊打 /@${bot.name} 触发` : `私聊打 / 或群聊打 /@${bot.name} 触发`}
            </span>
          </div>
          {!isRemote ? (
            <Button size="xs" variant="secondary" onClick={() => setAddingCmd((v) => !v)}>
              <Plus size={12} /> 添加命令
            </Button>
          ) : null}
        </div>

        {!isRemote && addingCmd ? (
          <div
            className="flex flex-col gap-2.5 py-2.5"
            style={{ borderTop: "0.5px solid var(--edge-hairline)", borderBottom: "0.5px solid var(--edge-hairline)" }}
          >
            <div className="grid grid-cols-2 gap-2">
              <input
                autoFocus
                value={newCmd}
                onChange={(e) => setNewCmd(e.target.value)}
                placeholder="命令名（不含 /）"
                className="tp-input font-mono-code"
                style={{ height: 34, fontSize: 12 }}
              />
              <input
                value={newCmdDesc}
                onChange={(e) => setNewCmdDesc(e.target.value)}
                placeholder="简短说明"
                className="tp-input"
                style={{ height: 34, fontSize: 12 }}
              />
            </div>
            <input
              value={newCmdPrompt}
              onChange={(e) => setNewCmdPrompt(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && handleAddSlashCommand()}
              placeholder="触发后自动展开的提示词模板"
              className="tp-input"
              style={{ height: 34, fontSize: 12 }}
            />
            <div className="flex justify-end gap-1.5">
              <Button size="xs" variant="ghost" onClick={() => setAddingCmd(false)}>
                取消
              </Button>
              <Button size="xs" variant="primary" disabled={!newCmd.trim()} onClick={handleAddSlashCommand}>
                保存命令
              </Button>
            </div>
          </div>
        ) : null}

        {slashCommands.length === 0 ? (
          <div style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
            {isRemote ? "该好友机器人暂未开放专属斜杠命令。" : "还没有专属命令，点击右上角添加。"}
          </div>
        ) : (
          <div className="flex flex-col">
            {slashCommands.map((cmd, idx) => (
              <div
                key={cmd.id}
                className="flex items-center justify-between gap-3 py-2.5"
                style={idx > 0 ? { borderTop: "0.5px solid var(--edge-hairline)" } : undefined}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="font-mono-code" style={{ fontSize: 12.5, fontWeight: 500 }}>
                      /{cmd.command}
                    </span>
                    <span className="truncate" style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
                      {cmd.description}
                    </span>
                  </div>
                </div>
                {!isRemote ? (
                  <Button size="xs" variant="ghost" onClick={() => handleRemoveSlashCommand(cmd.id)}>
                    <Trash2 size={12.5} />
                  </Button>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Draft-Isolated Avatar & Name Customizer Modal */}
      {!isRemote ? (
        <BotAppearanceModal
          open={appearanceModalOpen}
          bot={bot}
          existingBotNames={existingBotNames}
          onClose={() => setAppearanceModalOpen(false)}
          onSave={(patch) => updateBot(bot.id, patch)}
        />
      ) : null}
    </div>
  );
}
