import React, { useMemo, useState } from "react";
import type { Bot, BotCallPolicy, BotGuardrailRule, Project } from "@3pace/shared";
import { BotAvatar, Switch } from "@3pace/ui";
import { ChevronRight, Lock, MessageSquare, Plus, Shield, Trash2, X } from "lucide-react";
import type { MobileApiClient } from "../api.ts";
import { brandDisplayName, engineToBrand } from "../lib/brandModels.tsx";
import {
  getBotTurnPhaseDotColor,
  getBotTurnPhaseLabel,
  isBotTurnActive,
} from "../lib/botTurnPhase.ts";

export interface ContactsBotsSectionProps {
  bots: Bot[];
  projects?: Project[];
  api: MobileApiClient;
  botPolicyOverrides: Record<string, BotCallPolicy>;
  onUpdateBotPolicyLocal: (botId: string, policy: BotCallPolicy) => void;
  onOpenThread: (threadId: string) => void;
}

type BotPolicyBooleanKey = keyof Omit<BotCallPolicy, "allowedCallers" | "customGuardrails">;

const POLICY_TOGGLES: Array<{
  key: BotPolicyBooleanKey;
  label: string;
  hint?: string;
}> = [
  { key: "allowChatAndRead", label: "允许群成员对话与读取群上下文" },
  { key: "allowDocAndSheetWrite", label: "允许修改共享文档与表格" },
  { key: "allowMiniAppWrite", label: "允许操作小应用写入（配合确认卡）" },
  { key: "allowBrowserControl", label: "允许操控主人 Mac 浏览器会话" },
  { key: "allowShellExecution", label: "允许在主人 Mac 执行终端命令" },
  {
    key: "exposeOwnerPrivateMemoryInGroups",
    label: "允许外部群引用主人私密记忆",
    hint: "默认关闭：在多人协作群内自动隔离主人私聊与私密文档记忆",
  },
];

export function ContactsBotsSection({
  bots,
  api,
  botPolicyOverrides,
  onUpdateBotPolicyLocal,
  onOpenThread,
}: ContactsBotsSectionProps) {
  const [selectedBotId, setSelectedBotId] = useState<string | null>(null);
  const [confirmDeleteBotId, setConfirmDeleteBotId] = useState<string | null>(null);
  const [deletingBot, setDeletingBot] = useState(false);
  const [deletedBotIds, setDeletedBotIds] = useState<Record<string, boolean>>({});
  const [addingGuardrailOpen, setAddingGuardrailOpen] = useState(false);
  const [newGuardrailName, setNewGuardrailName] = useState("");
  const [newGuardrailDesc, setNewGuardrailDesc] = useState("");
  const [newGuardrailKind, setNewGuardrailKind] = useState<"hard_block" | "soft_rule">("hard_block");
  const [newGuardrailPolicy, setNewGuardrailPolicy] = useState<"allow" | "confirm" | "deny">("confirm");
  const [busyGuardrailId, setBusyGuardrailId] = useState<string | null>(null);

  const visibleBots = useMemo(
    () => bots.filter((b) => !deletedBotIds[b.id]),
    [bots, deletedBotIds],
  );

  const selectedBot = useMemo(
    () => (selectedBotId ? visibleBots.find((b) => b.id === selectedBotId) ?? null : null),
    [visibleBots, selectedBotId],
  );

  const toggleField = async (
    bot: Bot,
    key: BotPolicyBooleanKey,
    nextVal: boolean,
  ) => {
    if (bot.isRemoteFriendBot === true) return;
    const current = botPolicyOverrides[bot.id] ?? bot.callPolicy;
    const updated: BotCallPolicy = { ...current, [key]: nextVal };
    onUpdateBotPolicyLocal(bot.id, updated);
    await api.updateBotPolicy(bot.id, updated);
  };

  const saveCustomGuardrails = async (bot: Bot, nextGuardrails: BotGuardrailRule[]) => {
    if (bot.isRemoteFriendBot === true) return;
    const current = botPolicyOverrides[bot.id] ?? bot.callPolicy;
    const updated: BotCallPolicy = { ...current, customGuardrails: nextGuardrails };
    onUpdateBotPolicyLocal(bot.id, updated);
    await api.updateBotPolicy(bot.id, updated);
  };

  const handleDeleteBot = async (bot: Bot) => {
    if (bot.isRemoteFriendBot === true || deletingBot) return;
    setDeletingBot(true);
    try {
      const ok = await api.deleteBot(bot.id);
      if (ok) {
        setDeletedBotIds((prev) => ({ ...prev, [bot.id]: true }));
        setConfirmDeleteBotId(null);
        setSelectedBotId(null);
      }
    } finally {
      setDeletingBot(false);
    }
  };

  const formatBotPlatform = (engine?: string | null): string => {
    const brand = engine ? engineToBrand(engine) : null;
    if (brand) return brandDisplayName(brand);
    return engine?.trim() || "未绑定模型";
  };

  const formatBotModelLabel = (bot: Bot): string => {
    const raw = bot.model?.trim() || "";
    if (!raw || /^gpt-6\.2/i.test(raw)) return "未绑定模型";
    return raw;
  };

  const renderBotRow = (bot: Bot) => {
    const pillText = formatBotModelLabel(bot);
    const isRemote = bot.isRemoteFriendBot === true;
    return (
      <button
        key={bot.id}
        type="button"
        onClick={() => {
          setConfirmDeleteBotId(null);
          setSelectedBotId(bot.id);
        }}
        className="tp-hairline-b"
        style={{
          width: "100%",
          minHeight: 52,
          padding: "8px 16px",
          borderLeft: "none",
          borderRight: "none",
          borderTop: "none",
          background: "var(--m-canvas)",
          color: "var(--m-ink)",
          display: "flex",
          alignItems: "center",
          gap: 11,
          textAlign: "left",
          cursor: "pointer",
        }}
      >
        <BotAvatar bot={bot} size={36} showBusyDot />

        <div
          style={{
            flex: 1,
            minWidth: 0,
            display: "flex",
            alignItems: "center",
            gap: 6,
          }}
        >
          <span
            style={{
              fontSize: 14.5,
              fontWeight: 500,
              letterSpacing: "-0.01em",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {bot.name}
          </span>
          {isRemote ? (
            <span
              style={{
                fontSize: 10.5,
                fontWeight: 500,
                padding: "1.5px 6px",
                borderRadius: 999,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-subtle)",
                color: "var(--m-ink-2)",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                maxWidth: 120,
                flexShrink: 1,
              }}
            >
              来自 {bot.ownerName || "好友"}
            </span>
          ) : (
            <span
              style={{
                fontSize: 10.5,
                fontWeight: 400,
                padding: "1.5px 6px",
                borderRadius: 6,
                background: "var(--m-subtle)",
                color: "var(--m-ink-3)",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                maxWidth: 116,
                flexShrink: 1,
              }}
            >
              {pillText}
            </span>
          )}
        </div>

        <span
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 5,
            fontSize: 11.5,
            fontWeight: 550,
            color: isBotTurnActive(bot) ? getBotTurnPhaseDotColor(bot) : "var(--m-ink-3)",
            flexShrink: 0,
          }}
        >
          <span
            style={{
              width: 6,
              height: 6,
              borderRadius: 999,
              background: isBotTurnActive(bot) ? getBotTurnPhaseDotColor(bot) : "var(--m-ink-muted)",
            }}
          />
          <span>{isBotTurnActive(bot) ? getBotTurnPhaseLabel(bot) : "待命"}</span>
        </span>

        <ChevronRight size={15} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
      </button>
    );
  };

  if (bots.length === 0) {
    return (
      <div
        style={{
          padding: "44px 20px",
          textAlign: "center",
          fontSize: 13.5,
          color: "var(--m-ink-3)",
        }}
      >
        暂无已配置的 AI 成员
      </div>
    );
  }

  const selectedPolicy = selectedBot
    ? (botPolicyOverrides[selectedBot.id] ?? selectedBot.callPolicy)
    : null;

  return (
    <div>
      {visibleBots.map(renderBotRow)}

      {/* Bot Detail & Permissions Sheet */}
      {selectedBot && selectedPolicy && (
        <div className="tp-sheet-backdrop" onClick={() => setSelectedBotId(null)}>
          <div className="tp-sheet-panel tp-safe-bottom" onClick={(e) => e.stopPropagation()}>
            <div
              className="tp-hairline-b"
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "14px 16px 12px",
              }}
            >
              <span style={{ fontSize: 16, fontWeight: 500, letterSpacing: "-0.015em" }}>
                {selectedBot.isRemoteFriendBot === true ? "Bot 详情（只读）" : "Bot 详情与权限"}
              </span>
              <button
                type="button"
                className="tp-tap"
                onClick={() => setSelectedBotId(null)}
                aria-label="关闭"
                style={{
                  border: "none",
                  background: "transparent",
                  color: "var(--m-ink-3)",
                  minWidth: 32,
                  minHeight: 32,
                }}
              >
                <X size={18} />
              </button>
            </div>

            <div className="tp-scroll-y" style={{ padding: "16px 16px 22px" }}>
              {/* Profile summary */}
              <div style={{ display: "flex", alignItems: "center", gap: 13 }}>
                <BotAvatar bot={selectedBot} size={52} showBusyDot />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
                    <span style={{ fontSize: 17, fontWeight: 500, letterSpacing: "-0.02em" }}>
                      {selectedBot.name}
                    </span>
                    {selectedBot.isRemoteFriendBot === true && (
                      <span
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          fontSize: 11,
                          fontWeight: 500,
                          padding: "2px 8px",
                          borderRadius: 999,
                          border: "0.5px solid var(--m-border)",
                          background: "var(--m-subtle)",
                          color: "var(--m-ink-2)",
                        }}
                      >
                        来自 {selectedBot.ownerName || "好友"}
                      </span>
                    )}
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 4,
                        fontSize: 11,
                        fontWeight: 600,
                        padding: "2px 8px",
                        borderRadius: 999,
                        background: "var(--m-subtle)",
                        color: isBotTurnActive(selectedBot)
                          ? getBotTurnPhaseDotColor(selectedBot)
                          : "var(--m-ink-2)",
                      }}
                    >
                      <span
                        style={{
                          width: 5.5,
                          height: 5.5,
                          borderRadius: 999,
                          background: isBotTurnActive(selectedBot)
                            ? getBotTurnPhaseDotColor(selectedBot)
                            : "var(--m-ink-muted)",
                        }}
                      />
                      {isBotTurnActive(selectedBot) ? getBotTurnPhaseLabel(selectedBot) : "待命"}
                    </span>
                  </div>
                  <div style={{ fontSize: 12.5, color: "var(--m-ink-2)", marginTop: 3 }}>
                    {selectedBot.title}
                  </div>
                </div>
              </div>

              {/* Primary CTA */}
              <button
                type="button"
                onClick={() => {
                  const tid = selectedBot.dmThreadId;
                  setSelectedBotId(null);
                  onOpenThread(tid);
                }}
                className="tp-tap"
                style={{
                  width: "100%",
                  height: 42,
                  marginTop: 14,
                  borderRadius: 12,
                  border: "none",
                  background: "var(--m-capsule-bg)",
                  color: "var(--m-capsule-ink)",
                  fontSize: 14,
                  fontWeight: 650,
                  gap: 6,
                }}
              >
                <MessageSquare size={15} />
                <span>发消息</span>
              </button>

              {/* Engine / Model / Host Metadata */}
              <div
                style={{
                  marginTop: 16,
                  borderRadius: 14,
                  border: "1px solid var(--m-border)",
                  background: "var(--m-surface)",
                  overflow: "hidden",
                }}
              >
                {[
                  { label: "执行平台", value: formatBotPlatform(selectedBot.engine) },
                  { label: "当前模型", value: formatBotModelLabel(selectedBot) },
                  { label: "宿主机", value: selectedBot.ownerDeviceName },
                  { label: "归属人", value: selectedBot.ownerName },
                  ...(selectedBot.currentActivity
                    ? [{ label: "当前任务", value: selectedBot.currentActivity }]
                    : []),
                ].map((row, idx) => (
                  <div
                    key={row.label}
                    className={idx > 0 ? "tp-hairline-t" : undefined}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 12,
                      padding: "10px 13px",
                      fontSize: 13,
                    }}
                  >
                    <span style={{ color: "var(--m-ink-3)", flexShrink: 0 }}>{row.label}</span>
                    <span
                      style={{
                        color: "var(--m-ink)",
                        fontWeight: 550,
                        textAlign: "right",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {row.value}
                    </span>
                  </div>
                ))}
              </div>

              {/* Call Policy & Privacy Isolation Switches (read-only for remote friend bots) */}
              {selectedBot.isRemoteFriendBot === true ? (
                <div
                  style={{
                    marginTop: 16,
                    padding: "12px 13px",
                    borderRadius: 14,
                    border: "0.5px solid var(--m-border)",
                    background: "var(--m-card-soft)",
                    display: "flex",
                    alignItems: "flex-start",
                    gap: 8,
                    fontSize: 12.5,
                    lineHeight: 1.5,
                    color: "var(--m-ink-2)",
                  }}
                >
                  <Lock size={14} style={{ color: "var(--m-ink-3)", flexShrink: 0, marginTop: 2 }} />
                  <span>
                    该机器人来自好友 {selectedBot.ownerName || ""}，仅支持查看信息与对话，无法编辑配置或删除。
                  </span>
                </div>
              ) : (
                <>
                  <div style={{ marginTop: 18 }}>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 6,
                        fontSize: 12,
                        fontWeight: 500,
                        color: "var(--m-ink-3)",
                        marginBottom: 8,
                      }}
                    >
                      <Shield size={13} />
                      <span>调用权限与隐私隔离（在 {selectedBot.ownerDeviceName} 生效）</span>
                    </div>

                    <div>
                      {POLICY_TOGGLES.map((item, idx) => {
                        const isPrivacy = item.key === "exposeOwnerPrivateMemoryInGroups";
                        return (
                          <div
                            key={item.key}
                            className={idx > 0 ? "tp-hairline-t" : undefined}
                            style={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 12,
                              padding: "10px 2px",
                            }}
                          >
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div
                                style={{
                                  fontSize: 13,
                                  fontWeight: isPrivacy ? 500 : 400,
                                  color: "var(--m-ink)",
                                }}
                              >
                                {item.label}
                              </div>
                              {item.hint && (
                                <div
                                  style={{
                                    fontSize: 11,
                                    color: "var(--m-ink-3)",
                                    marginTop: 2,
                                    lineHeight: 1.45,
                                  }}
                                >
                                  {item.hint}
                                </div>
                              )}
                            </div>
                            <Switch
                              checked={Boolean(selectedPolicy[item.key])}
                              onChange={(next) => void toggleField(selectedBot, item.key, next)}
                            />
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Bot Poteto Guardrails Slim Row UI */}
                  {(() => {
                    const guardrails = selectedPolicy.customGuardrails ?? [];
                    const hardGuardrails = guardrails.filter((g) => g.kind !== "soft_rule");
                    const softGuardrails = guardrails.filter((g) => g.kind === "soft_rule");
                    const policyOptions: ReadonlyArray<{
                      value: "allow" | "confirm" | "deny";
                      label: string;
                    }> = [
                      { value: "allow", label: "允许" },
                      { value: "confirm", label: "需确认" },
                      { value: "deny", label: "禁止" },
                    ];
                    const handleAddGuardrail = async () => {
                      const trimmed = newGuardrailName.trim();
                      if (!trimmed) return;
                      const rule: BotGuardrailRule = {
                        id: `gr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                        name: trimmed,
                        ...(newGuardrailDesc.trim() ? { description: newGuardrailDesc.trim() } : {}),
                        kind: newGuardrailKind,
                        scope: "bot",
                        enabled: true,
                        policy: newGuardrailKind === "soft_rule" ? "confirm" : newGuardrailPolicy,
                        createdAt: Date.now(),
                      };
                      await saveCustomGuardrails(selectedBot, [...guardrails, rule]);
                      setNewGuardrailName("");
                      setNewGuardrailDesc("");
                      setNewGuardrailKind("hard_block");
                      setNewGuardrailPolicy("confirm");
                      setAddingGuardrailOpen(false);
                    };

                    const handlePatchRule = async (
                      ruleId: string,
                      patch: Partial<Pick<BotGuardrailRule, "enabled" | "policy">>,
                    ) => {
                      if (busyGuardrailId === ruleId) return;
                      setBusyGuardrailId(ruleId);
                      const nextList = guardrails.map((r) => (r.id === ruleId ? { ...r, ...patch } : r));
                      onUpdateBotPolicyLocal(selectedBot.id, { ...selectedPolicy, customGuardrails: nextList });
                      try {
                        const res = await api.updateBotGuardrail(selectedBot.id, ruleId, patch);
                        if (!res.ok) {
                          await api.updateBotPolicy(selectedBot.id, { ...selectedPolicy, customGuardrails: nextList });
                        }
                      } finally {
                        setBusyGuardrailId(null);
                      }
                    };

                    const handleDeleteRule = async (ruleId: string) => {
                      if (busyGuardrailId === ruleId) return;
                      setBusyGuardrailId(ruleId);
                      const nextList = guardrails.filter((r) => r.id !== ruleId);
                      onUpdateBotPolicyLocal(selectedBot.id, { ...selectedPolicy, customGuardrails: nextList });
                      try {
                        const res = await api.deleteBotGuardrail(selectedBot.id, ruleId);
                        if (!res.ok) {
                          await api.updateBotPolicy(selectedBot.id, { ...selectedPolicy, customGuardrails: nextList });
                        }
                      } finally {
                        setBusyGuardrailId(null);
                      }
                    };

                    const renderSlimGuardrailRow = (rule: BotGuardrailRule, idx: number) => {
                      const isEnabled = rule.enabled !== false;
                      const isSoft = rule.kind === "soft_rule";
                      const hits = typeof rule.hitCount === "number" && rule.hitCount > 0 ? rule.hitCount : 0;
                      const isBusy = busyGuardrailId === rule.id;
                      const nextPolicy: BotGuardrailRule["policy"] =
                        rule.policy === "deny" ? "confirm" : rule.policy === "confirm" ? "allow" : "deny";
                      const pillLabel = isSoft
                        ? "软铁律"
                        : rule.policy === "deny"
                          ? "禁止"
                          : rule.policy === "confirm"
                            ? "需确认"
                            : "允许";
                      const pillBg = isSoft
                        ? "var(--m-subtle)"
                        : rule.policy === "deny"
                          ? "rgba(220,38,38,0.12)"
                          : rule.policy === "confirm"
                            ? "rgba(217,119,6,0.14)"
                            : "var(--m-subtle)";
                      const pillColor = isSoft
                        ? "var(--m-ink-2)"
                        : rule.policy === "deny"
                          ? "#DC2626"
                          : rule.policy === "confirm"
                            ? "#D97706"
                            : "var(--m-ink-2)";

                      return (
                        <div
                          key={rule.id}
                          className={idx > 0 ? "tp-hairline-t" : undefined}
                          style={{
                            padding: "9px 2px",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 8,
                            opacity: isEnabled ? 1 : 0.52,
                          }}
                        >
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                              <span
                                style={{
                                  fontSize: 12.5,
                                  fontWeight: 550,
                                  color: "var(--m-ink)",
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                  whiteSpace: "nowrap",
                                  maxWidth: "100%",
                                }}
                              >
                                {rule.name}
                              </span>
                              {hits > 0 && (
                                <span
                                  style={{
                                    fontSize: 10,
                                    fontWeight: 600,
                                    padding: "1px 6px",
                                    borderRadius: 999,
                                    background: "rgba(22,163,74,0.12)",
                                    color: "var(--status-online, #16a34a)",
                                    flexShrink: 0,
                                  }}
                                >
                                  已拦截 {hits} 次
                                </span>
                              )}
                            </div>
                            {rule.description && (
                              <div style={{ fontSize: 11, color: "var(--m-ink-3)", marginTop: 1 }}>
                                {rule.description}
                              </div>
                            )}
                          </div>
                          <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                            <button
                              type="button"
                              disabled={isSoft || isBusy}
                              onClick={() => {
                                if (!isSoft) void handlePatchRule(rule.id, { policy: nextPolicy });
                              }}
                              style={{
                                height: 22,
                                padding: "0 7px",
                                borderRadius: 999,
                                border: "none",
                                background: pillBg,
                                color: pillColor,
                                fontSize: 10.5,
                                fontWeight: 550,
                                cursor: isSoft ? "default" : "pointer",
                              }}
                            >
                              {pillLabel}
                            </button>
                            <Switch
                              checked={isEnabled}
                              onChange={(next) => void handlePatchRule(rule.id, { enabled: next })}
                            />
                            <button
                              type="button"
                              disabled={isBusy}
                              aria-label={`删除护栏 ${rule.name}`}
                              onClick={() => void handleDeleteRule(rule.id)}
                              className="tp-tap"
                              style={{
                                width: 24,
                                minWidth: 24,
                                height: 24,
                                minHeight: 24,
                                borderRadius: 999,
                                border: "none",
                                background: "transparent",
                                color: "var(--m-ink-3)",
                              }}
                            >
                              <Trash2 size={12.5} />
                            </button>
                          </div>
                        </div>
                      );
                    };

                    return (
                      <div className="tp-hairline-t" style={{ marginTop: 14, paddingTop: 14 }}>
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 8,
                            marginBottom: 8,
                          }}
                        >
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: 6,
                              fontSize: 12,
                              fontWeight: 550,
                              color: "var(--m-ink-3)",
                            }}
                          >
                            <Shield size={13} />
                            <span>自定义护栏与工程铁律（{guardrails.length}）</span>
                          </div>
                          {!addingGuardrailOpen && (
                            <button
                              type="button"
                              onClick={() => setAddingGuardrailOpen(true)}
                              className="tp-tap"
                              style={{
                                height: 26,
                                minHeight: 26,
                                padding: "0 10px",
                                borderRadius: 999,
                                border: "0.5px solid var(--m-border)",
                                background: "var(--m-surface)",
                                color: "var(--m-ink)",
                                fontSize: 11.5,
                                fontWeight: 600,
                                gap: 3,
                              }}
                            >
                              <Plus size={12} />
                              <span>添加自定义护栏</span>
                            </button>
                          )}
                        </div>

                        {addingGuardrailOpen && (
                          <div
                            className="tp-hairline-b"
                            style={{
                              marginBottom: 10,
                              paddingBottom: 10,
                              display: "flex",
                              flexDirection: "column",
                              gap: 7,
                            }}
                          >
                            <div style={{ display: "inline-flex", padding: 2, borderRadius: 999, background: "var(--m-subtle)", alignSelf: "flex-start" }}>
                              {(
                                [
                                  { id: "hard_block" as const, label: "硬拦截护栏" },
                                  { id: "soft_rule" as const, label: "工程铁律" },
                                ] as const
                              ).map((k) => {
                                const active = newGuardrailKind === k.id;
                                return (
                                  <button
                                    key={k.id}
                                    type="button"
                                    onClick={() => setNewGuardrailKind(k.id)}
                                    style={{
                                      height: 24,
                                      padding: "0 9px",
                                      borderRadius: 999,
                                      border: "none",
                                      background: active ? "var(--m-surface)" : "transparent",
                                      color: active ? "var(--m-ink)" : "var(--m-ink-3)",
                                      fontSize: 11,
                                      fontWeight: active ? 600 : 450,
                                      cursor: "pointer",
                                    }}
                                  >
                                    {k.label}
                                  </button>
                                );
                              })}
                            </div>
                            <input
                              type="text"
                              value={newGuardrailName}
                              onChange={(e) => setNewGuardrailName(e.target.value)}
                              placeholder={
                                newGuardrailKind === "soft_rule"
                                  ? "一句话工程铁律（如：改库前先写回滚脚本）"
                                  : "护栏名称（如：修改生产配置、删除数据库）"
                              }
                              style={{
                                width: "100%",
                                height: 34,
                                borderRadius: 9,
                                border: "0.5px solid var(--m-border)",
                                background: "var(--m-surface)",
                                color: "var(--m-ink)",
                                padding: "0 10px",
                                fontSize: 12.5,
                                outline: "none",
                                boxSizing: "border-box",
                              }}
                            />
                            <input
                              type="text"
                              value={newGuardrailDesc}
                              onChange={(e) => setNewGuardrailDesc(e.target.value)}
                              placeholder="规则说明（可选）"
                              style={{
                                width: "100%",
                                height: 32,
                                borderRadius: 9,
                                border: "0.5px solid var(--m-border)",
                                background: "var(--m-surface)",
                                color: "var(--m-ink)",
                                padding: "0 10px",
                                fontSize: 12,
                                outline: "none",
                                boxSizing: "border-box",
                              }}
                            />
                            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                              {newGuardrailKind === "hard_block" ? (
                                <div style={{ display: "inline-flex", padding: 2, borderRadius: 999, background: "var(--m-subtle)" }}>
                                  {policyOptions.map((opt) => {
                                    const active = newGuardrailPolicy === opt.value;
                                    return (
                                      <button
                                        key={opt.value}
                                        type="button"
                                        onClick={() => setNewGuardrailPolicy(opt.value)}
                                        style={{
                                          height: 24,
                                          padding: "0 9px",
                                          borderRadius: 999,
                                          border: "none",
                                          background: active ? "var(--m-surface)" : "transparent",
                                          color: active ? "var(--m-ink)" : "var(--m-ink-3)",
                                          fontSize: 11,
                                          fontWeight: active ? 600 : 450,
                                          cursor: "pointer",
                                        }}
                                      >
                                        {opt.label}
                                      </button>
                                    );
                                  })}
                                </div>
                              ) : (
                                <span style={{ fontSize: 11, color: "var(--m-ink-3)" }}>上限 15 条</span>
                              )}
                              <div style={{ display: "inline-flex", gap: 6 }}>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setAddingGuardrailOpen(false);
                                    setNewGuardrailName("");
                                    setNewGuardrailDesc("");
                                  }}
                                  className="tp-tap"
                                  style={{
                                    height: 28,
                                    minHeight: 28,
                                    padding: "0 10px",
                                    borderRadius: 999,
                                    border: "0.5px solid var(--m-border)",
                                    background: "var(--m-surface)",
                                    color: "var(--m-ink-2)",
                                    fontSize: 11.5,
                                  }}
                                >
                                  取消
                                </button>
                                <button
                                  type="button"
                                  disabled={!newGuardrailName.trim()}
                                  onClick={() => void handleAddGuardrail()}
                                  className="tp-tap"
                                  style={{
                                    height: 28,
                                    minHeight: 28,
                                    padding: "0 12px",
                                    borderRadius: 999,
                                    border: "none",
                                    background: newGuardrailName.trim() ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                                    color: newGuardrailName.trim() ? "var(--m-capsule-ink)" : "var(--m-ink-3)",
                                    fontSize: 11.5,
                                    fontWeight: 600,
                                  }}
                                >
                                  添加
                                </button>
                              </div>
                            </div>
                          </div>
                        )}

                        {guardrails.length === 0 ? (
                          <div style={{ fontSize: 12, color: "var(--m-ink-3)", padding: "4px 2px" }}>
                            暂无自定义护栏，可在聊天消息下点「立护栏」或点击右上角添加。
                          </div>
                        ) : (
                          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                            {hardGuardrails.length > 0 && (
                              <div>
                                <div style={{ fontSize: 10.5, fontWeight: 600, color: "var(--m-ink-3)", marginBottom: 2 }}>
                                  硬拦截护栏 · {hardGuardrails.length}
                                </div>
                                {hardGuardrails.map((rule, idx) => renderSlimGuardrailRow(rule, idx))}
                              </div>
                            )}
                            {softGuardrails.length > 0 && (
                              <div className={hardGuardrails.length > 0 ? "tp-hairline-t" : undefined} style={hardGuardrails.length > 0 ? { paddingTop: 8 } : undefined}>
                                <div style={{ fontSize: 10.5, fontWeight: 600, color: "var(--m-ink-3)", marginBottom: 2 }}>
                                  工程铁律 · {softGuardrails.length}/15
                                </div>
                                {softGuardrails.map((rule, idx) => renderSlimGuardrailRow(rule, idx))}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })()}

                  {/* Delete local bot (inline 2-step confirmation) */}
                  <div style={{ marginTop: 16 }}>
                    {confirmDeleteBotId === selectedBot.id ? (
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <button
                          type="button"
                          disabled={deletingBot}
                          onClick={() => setConfirmDeleteBotId(null)}
                          className="tp-tap"
                          style={{
                            flex: 1,
                            height: 38,
                            borderRadius: 11,
                            border: "0.5px solid var(--m-border)",
                            background: "var(--m-surface)",
                            color: "var(--m-ink-2)",
                            fontSize: 13,
                            fontWeight: 500,
                          }}
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          disabled={deletingBot}
                          onClick={() => void handleDeleteBot(selectedBot)}
                          className="tp-tap"
                          style={{
                            flex: 1,
                            height: 38,
                            borderRadius: 11,
                            border: "none",
                            background: "#DC2626",
                            color: "#FFFFFF",
                            fontSize: 13,
                            fontWeight: 500,
                            gap: 5,
                          }}
                        >
                          <Trash2 size={13} />
                          <span>{deletingBot ? "删除中…" : "确认删除"}</span>
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteBotId(selectedBot.id)}
                        className="tp-tap"
                        style={{
                          width: "100%",
                          height: 38,
                          borderRadius: 11,
                          border: "0.5px solid var(--m-border)",
                          background: "var(--m-surface)",
                          color: "#DC2626",
                          fontSize: 13,
                          fontWeight: 500,
                          gap: 5,
                        }}
                      >
                        <Trash2 size={13.5} />
                        <span>删除机器人</span>
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
