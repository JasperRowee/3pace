import React, { useState } from "react";
import type { Bot, BotCallPolicy } from "@3pace/shared";
import { BotAvatar, Switch } from "@3pace/ui";
import { MessageSquare, Shield, Sliders } from "lucide-react";
import type { MobileApiClient } from "../api.ts";

export interface ContactsBotsSectionProps {
  bots: Bot[];
  api: MobileApiClient;
  botPolicyOverrides: Record<string, BotCallPolicy>;
  onUpdateBotPolicyLocal: (botId: string, policy: BotCallPolicy) => void;
  onOpenThread: (threadId: string) => void;
}

const POLICY_TOGGLES: Array<{ key: keyof Omit<BotCallPolicy, "allowedCallers">; label: string; hint?: string }> = [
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
  const [expandedBotId, setExpandedBotId] = useState<string | null>(null);

  const toggleField = async (
    bot: Bot,
    key: keyof Omit<BotCallPolicy, "allowedCallers">,
    nextVal: boolean,
  ) => {
    const current = botPolicyOverrides[bot.id] ?? bot.callPolicy;
    const updated: BotCallPolicy = { ...current, [key]: nextVal };
    onUpdateBotPolicyLocal(bot.id, updated);
    await api.updateBotPolicy(bot.id, updated);
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {bots.map((bot) => {
        const policy = botPolicyOverrides[bot.id] ?? bot.callPolicy;
        const expanded = expandedBotId === bot.id;
        return (
          <div key={bot.id} className="tp-light-card" style={{ overflow: "hidden" }}>
            <div style={{ padding: "14px 15px 12px", display: "flex", alignItems: "flex-start", gap: 12 }}>
              <BotAvatar bot={bot} size={46} showBusyDot />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  <span style={{ fontSize: 15.5, fontWeight: 700, letterSpacing: "-0.015em" }}>{bot.name}</span>
                  <span
                    style={{
                      fontSize: 10.5,
                      fontWeight: 600,
                      padding: "1.5px 7px",
                      borderRadius: 999,
                      background: "var(--m-subtle)",
                      color: "var(--m-ink-2)",
                    }}
                  >
                    {bot.engine}
                  </span>
                  <span
                    style={{
                      fontSize: 10.5,
                      fontWeight: 600,
                      padding: "1.5px 7px",
                      borderRadius: 999,
                      background: bot.busy ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                      color: bot.busy ? "var(--m-capsule-ink)" : "var(--m-ink-3)",
                    }}
                  >
                    {bot.busy ? "执行中" : "待命"}
                  </span>
                </div>
                <div style={{ fontSize: 12.5, color: "var(--m-ink-2)", marginTop: 3 }}>{bot.title}</div>
                <div style={{ fontSize: 11.5, color: "var(--m-ink-3)", marginTop: 3 }}>
                  运行于 {bot.ownerDeviceName} · 主人 {bot.ownerName}
                </div>
              </div>
            </div>

            <div
              className="tp-hairline-t"
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "9px 15px",
                background: "var(--m-canvas)",
              }}
            >
              <button
                type="button"
                onClick={() => setExpandedBotId(expanded ? null : bot.id)}
                className="tp-tap"
                style={{
                  height: 30,
                  minHeight: 30,
                  padding: "0 11px",
                  borderRadius: 999,
                  border: "none",
                  background: expanded ? "var(--m-subtle)" : "transparent",
                  color: "var(--m-ink-2)",
                  fontSize: 12,
                  fontWeight: 550,
                  gap: 5,
                }}
              >
                <Sliders size={12.5} />
                <span>权限与记忆隔离</span>
              </button>

              <button
                type="button"
                onClick={() => onOpenThread(bot.dmThreadId)}
                className="tp-tap"
                style={{
                  height: 30,
                  minHeight: 30,
                  padding: "0 13px",
                  borderRadius: 999,
                  border: "none",
                  background: "var(--m-capsule-bg)",
                  color: "var(--m-capsule-ink)",
                  fontSize: 12,
                  fontWeight: 600,
                  gap: 5,
                }}
              >
                <MessageSquare size={12} />
                <span>发消息</span>
              </button>
            </div>

            {expanded && (
              <div
                className="tp-hairline-t"
                style={{
                  padding: "12px 15px 14px",
                  display: "flex",
                  flexDirection: "column",
                  gap: 10,
                  background: "var(--m-card-soft)",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11.5, color: "var(--m-ink-3)" }}>
                  <Shield size={13} />
                  <span>群聊调用此 Bot 时允许在 {bot.ownerDeviceName} 执行的能力</span>
                </div>

                {POLICY_TOGGLES.map((item) => {
                  const isPrivacy = item.key === "exposeOwnerPrivateMemoryInGroups";
                  return (
                    <div
                      key={item.key}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 12,
                        padding: isPrivacy ? "10px 11px" : "2px 0",
                        borderRadius: isPrivacy ? 12 : 0,
                        border: isPrivacy ? "1px solid var(--m-border)" : "none",
                        background: isPrivacy ? "var(--m-surface)" : "transparent",
                      }}
                    >
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontSize: 13, fontWeight: isPrivacy ? 650 : 450, color: "var(--m-ink)" }}>
                          {item.label}
                        </div>
                        {item.hint && (
                          <div style={{ fontSize: 11, color: "var(--m-ink-3)", marginTop: 2 }}>{item.hint}</div>
                        )}
                      </div>
                      <Switch
                        checked={Boolean(policy[item.key])}
                        onChange={(next) => void toggleField(bot, item.key, next)}
                      />
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
