import React, { useMemo, useState } from "react";
import type { Bot, BotCallPolicy, Project } from "@3pace/shared";
import { BotAvatar, Switch } from "@3pace/ui";
import { ChevronRight, Lock, MessageSquare, Shield, Trash2, X } from "lucide-react";
import type { MobileApiClient } from "../api.ts";
import { brandDisplayName, engineToBrand } from "../lib/brandModels.tsx";

export interface ContactsBotsSectionProps {
  bots: Bot[];
  projects?: Project[];
  api: MobileApiClient;
  botPolicyOverrides: Record<string, BotCallPolicy>;
  onUpdateBotPolicyLocal: (botId: string, policy: BotCallPolicy) => void;
  onOpenThread: (threadId: string) => void;
}

const POLICY_TOGGLES: Array<{
  key: keyof Omit<BotCallPolicy, "allowedCallers">;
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
  projects,
  api,
  botPolicyOverrides,
  onUpdateBotPolicyLocal,
  onOpenThread,
}: ContactsBotsSectionProps) {
  const [selectedBotId, setSelectedBotId] = useState<string | null>(null);
  const [confirmDeleteBotId, setConfirmDeleteBotId] = useState<string | null>(null);
  const [deletingBot, setDeletingBot] = useState(false);
  const [deletedBotIds, setDeletedBotIds] = useState<Record<string, boolean>>({});

  const projectNameById = useMemo(() => {
    return new Map((projects ?? []).map((p) => [p.id, p.name]));
  }, [projects]);

  const visibleBots = useMemo(
    () => bots.filter((b) => !deletedBotIds[b.id]),
    [bots, deletedBotIds],
  );

  const { globalBots, exclusiveBots } = useMemo(() => {
    const globalList: Bot[] = [];
    const exclusiveList: Bot[] = [];
    for (const bot of visibleBots) {
      if (!bot.exclusiveProjectId) {
        globalList.push(bot);
      } else {
        exclusiveList.push(bot);
      }
    }
    return { globalBots: globalList, exclusiveBots: exclusiveList };
  }, [visibleBots]);

  const selectedBot = useMemo(
    () => (selectedBotId ? visibleBots.find((b) => b.id === selectedBotId) ?? null : null),
    [visibleBots, selectedBotId],
  );

  const toggleField = async (
    bot: Bot,
    key: keyof Omit<BotCallPolicy, "allowedCallers">,
    nextVal: boolean,
  ) => {
    if (bot.isRemoteFriendBot === true) return;
    const current = botPolicyOverrides[bot.id] ?? bot.callPolicy;
    const updated: BotCallPolicy = { ...current, [key]: nextVal };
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
            color: bot.busy ? "var(--status-online)" : "var(--m-ink-3)",
            flexShrink: 0,
          }}
        >
          <span
            style={{
              width: 6,
              height: 6,
              borderRadius: 999,
              background: bot.busy ? "var(--status-online)" : "var(--m-ink-muted)",
            }}
          />
          <span>{bot.busy ? "执行中" : "待命"}</span>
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
  const selectedProjectName = selectedBot?.exclusiveProjectId
    ? (projectNameById.get(selectedBot.exclusiveProjectId) ?? selectedBot.exclusiveProjectId)
    : null;

  return (
    <div>
      {globalBots.length > 0 && (
        <div>
          <div
            className="tp-hairline-b"
            style={{
              padding: "10px 16px 6px",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              fontSize: 11.5,
              fontWeight: 650,
              color: "var(--m-ink-3)",
              letterSpacing: "0.02em",
              background: "var(--m-canvas)",
            }}
          >
            <span>全局常驻</span>
            <span className="tp-tabular">{globalBots.length}</span>
          </div>
          {globalBots.map(renderBotRow)}
        </div>
      )}

      {exclusiveBots.length > 0 && (
        <div>
          <div
            className="tp-hairline-b"
            style={{
              padding: globalBots.length > 0 ? "16px 16px 6px" : "10px 16px 6px",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              fontSize: 11.5,
              fontWeight: 650,
              color: "var(--m-ink-3)",
              letterSpacing: "0.02em",
              background: "var(--m-canvas)",
            }}
          >
            <span>项目专属</span>
            <span className="tp-tabular">{exclusiveBots.length}</span>
          </div>
          {exclusiveBots.map(renderBotRow)}
        </div>
      )}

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
                        color: selectedBot.busy ? "var(--status-online)" : "var(--m-ink-2)",
                      }}
                    >
                      <span
                        style={{
                          width: 5.5,
                          height: 5.5,
                          borderRadius: 999,
                          background: selectedBot.busy ? "var(--status-online)" : "var(--m-ink-muted)",
                        }}
                      />
                      {selectedBot.busy ? "执行中" : "待命"}
                    </span>
                  </div>
                  <div style={{ fontSize: 12.5, color: "var(--m-ink-2)", marginTop: 3 }}>
                    {selectedBot.title}
                  </div>
                  <div style={{ fontSize: 11.5, color: "var(--m-ink-3)", marginTop: 2 }}>
                    {selectedProjectName ? `项目专属 · ${selectedProjectName}` : "全局常驻"}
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

                    <div
                      style={{
                        borderRadius: 14,
                        border: "1px solid var(--m-border)",
                        background: "var(--m-surface)",
                        overflow: "hidden",
                      }}
                    >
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
                              padding: "11px 13px",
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
