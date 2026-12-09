import React, { useMemo, useState } from "react";
import type { Bot, BotCallPolicy, Group, Project } from "@3pace/shared";
import { BotAvatar } from "@3pace/ui";
import type { MobileApiClient } from "../api.ts";
import { MobileBotProfileSheet } from "../components/MobileBotProfileSheet.tsx";
import {
  getBotTurnPhaseDotColor,
  getBotTurnPhaseLabel,
  isBotTurnActive,
} from "../lib/botTurnPhase.ts";

export interface ContactsBotsSectionProps {
  bots: Bot[];
  assistantBotId?: string | null;
  projects?: Project[];
  groups?: Group[];
  api: MobileApiClient;
  botPolicyOverrides: Record<string, BotCallPolicy>;
  onUpdateBotPolicyLocal: (botId: string, policy: BotCallPolicy) => void;
  onOpenThread: (threadId: string) => void;
}

export function ContactsBotsSection({
  bots,
  assistantBotId = null,
  projects = [],
  groups = [],
  api,
  onOpenThread,
}: ContactsBotsSectionProps) {
  const [selectedBotId, setSelectedBotId] = useState<string | null>(null);
  const [deletedBotIds, setDeletedBotIds] = useState<Record<string, boolean>>({});

  const visibleBots = useMemo(
    () => bots.filter((b) => !deletedBotIds[b.id] && b.isRemoteFriendBot !== true),
    [bots, deletedBotIds],
  );

  const selectedBot = useMemo(
    () => (selectedBotId ? visibleBots.find((b) => b.id === selectedBotId) ?? null : null),
    [visibleBots, selectedBotId],
  );

  const formatBotSubtitle = (bot: Bot): string => {
    if (bot.title?.trim()) return bot.title.trim();
    const raw = bot.model?.trim() || "";
    if (!raw || /^gpt-6\.2/i.test(raw)) return "AI 成员";
    return raw;
  };

  const handleDeleteBot = async (botId: string) => {
    const ok = await api.deleteBot(botId);
    if (ok) {
      setDeletedBotIds((prev) => ({ ...prev, [botId]: true }));
      setSelectedBotId(null);
    }
  };

  if (visibleBots.length === 0) {
    return (
      <div
        style={{
          padding: "56px 20px",
          textAlign: "center",
          fontSize: 13.5,
          color: "var(--m-ink-3)",
        }}
      >
        暂无机器人
      </div>
    );
  }

  return (
    <div style={{ padding: "14px 16px 20px" }}>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fill, minmax(148px, 1fr))",
          gap: 12,
        }}
      >
        {visibleBots.map((bot) => {
          const active = isBotTurnActive(bot);
          const subtitle = formatBotSubtitle(bot);
          return (
            <button
              key={bot.id}
              type="button"
              onClick={() => setSelectedBotId(bot.id)}
              className="tp-tap"
              style={{
                padding: "18px 12px 14px",
                borderRadius: 18,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                boxShadow: "0 2px 8px rgba(15, 23, 42, 0.035)",
                color: "var(--m-ink)",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                gap: 8,
                textAlign: "center",
                cursor: "pointer",
              }}
            >
              <div style={{ position: "relative", display: "inline-flex" }}>
                <BotAvatar bot={bot} size={74} showBusyDot />
              </div>
              <div style={{ width: "100%", minWidth: 0 }}>
                <div
                  style={{
                    fontSize: 14.5,
                    fontWeight: 650,
                    letterSpacing: "-0.012em",
                    color: "var(--m-ink)",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {bot.name}
                </div>
                <div
                  style={{
                    fontSize: 11.5,
                    color: "var(--m-ink-3)",
                    marginTop: 2,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {subtitle}
                </div>
              </div>
              <span
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  fontSize: 10.5,
                  fontWeight: 550,
                  padding: "2px 8px",
                  borderRadius: 999,
                  background: "var(--m-subtle)",
                  color: active ? getBotTurnPhaseDotColor(bot) : "var(--m-ink-3)",
                }}
              >
                <span
                  style={{
                    width: 5.5,
                    height: 5.5,
                    borderRadius: 999,
                    background: active ? getBotTurnPhaseDotColor(bot) : "var(--m-ink-muted)",
                  }}
                />
                <span>{active ? getBotTurnPhaseLabel(bot) : "待命"}</span>
              </span>
            </button>
          );
        })}
      </div>

      {selectedBot && (
        <MobileBotProfileSheet
          bot={selectedBot}
          api={api}
          isPersonalAssistant={Boolean(assistantBotId && selectedBot.id === assistantBotId)}
          projects={projects}
          groups={groups}
          onOpenThread={onOpenThread}
          onDeleteBot={
            selectedBot.isRemoteFriendBot || (assistantBotId && selectedBot.id === assistantBotId)
              ? undefined
              : handleDeleteBot
          }
          onClose={() => setSelectedBotId(null)}
        />
      )}
    </div>
  );
}
