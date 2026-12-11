import React, { useMemo, useState } from "react";
import type { Bot, BotCallPolicy, Group, Project } from "@3pace/shared";
import { BotAvatar } from "@3pace/ui";
import { Bot as BotIcon, MessageSquare } from "lucide-react";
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
  searchQuery?: string;
  api: MobileApiClient;
  botPolicyOverrides: Record<string, BotCallPolicy>;
  onUpdateBotPolicyLocal: (botId: string, policy: BotCallPolicy) => void;
  onOpenThread: (threadId: string) => void;
  onOpenProject?: (projectId: string) => void;
}

export function ContactsBotsSection({
  bots,
  assistantBotId = null,
  projects = [],
  groups = [],
  searchQuery = "",
  api,
  onOpenThread,
  onOpenProject,
}: ContactsBotsSectionProps) {
  const [selectedBotId, setSelectedBotId] = useState<string | null>(null);
  const [deletedBotIds, setDeletedBotIds] = useState<Record<string, boolean>>({});

  const visibleBots = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = bots.filter((b) => {
      if (deletedBotIds[b.id] || b.isRemoteFriendBot === true) return false;
      if (!q) return true;
      return (
        (b.name ?? "").toLowerCase().includes(q) ||
        (b.title ?? "").toLowerCase().includes(q) ||
        (b.model ?? "").toLowerCase().includes(q)
      );
    });
    // Put Personal Assistant first (matches Desktop ContactsView)
    return [...list].sort((a, b) => {
      const aIsAssistant = assistantBotId && a.id === assistantBotId ? 1 : 0;
      const bIsAssistant = assistantBotId && b.id === assistantBotId ? 1 : 0;
      return bIsAssistant - aIsAssistant;
    });
  }, [bots, deletedBotIds, searchQuery, assistantBotId]);

  const selectedBot = useMemo(
    () => (selectedBotId ? visibleBots.find((b) => b.id === selectedBotId) ?? null : null),
    [visibleBots, selectedBotId],
  );

  const formatBotSubtitle = (bot: Bot, isAssistant: boolean): string => {
    const rawModel = bot.model?.trim() || "";
    if (rawModel && !/^gpt-6\.2/i.test(rawModel)) return rawModel;
    if (bot.title?.trim()) return bot.title.trim();
    return isAssistant ? "个人助理" : "AI 成员";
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
          padding: "56px 24px",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          textAlign: "center",
        }}
      >
        <BotIcon size={30} strokeWidth={1.5} style={{ color: "var(--m-ink-3)" }} />
        <div style={{ marginTop: 10, fontSize: 14.5, fontWeight: 550, color: "var(--m-ink)" }}>
          {searchQuery.trim() ? "没有匹配的机器人" : "还没有创建机器人"}
        </div>
        <div style={{ marginTop: 4, fontSize: 12.5, color: "var(--m-ink-3)" }}>
          {searchQuery.trim() ? "试试换个关键词搜索" : "在桌面端或对话中打造你的专属 AI 伙伴。"}
        </div>
      </div>
    );
  }

  return (
    <div style={{ padding: "14px 16px 20px" }}>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fill, minmax(152px, 1fr))",
          gap: 12,
        }}
      >
        {visibleBots.map((bot) => {
          const isAssistant = Boolean(assistantBotId && bot.id === assistantBotId);
          const active = isBotTurnActive(bot);
          const subtitle = formatBotSubtitle(bot, isAssistant);
          return (
            <div
              key={bot.id}
              role="button"
              tabIndex={0}
              onClick={() => setSelectedBotId(bot.id)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setSelectedBotId(bot.id);
                }
              }}
              className="tp-tap"
              style={{
                position: "relative",
                padding: "24px 12px 16px",
                borderRadius: 20,
                border: "0.5px solid var(--m-hairline)",
                background: "var(--m-surface)",
                color: "var(--m-ink)",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                textAlign: "center",
                cursor: "pointer",
                WebkitTapHighlightColor: "transparent",
                userSelect: "none",
              }}
            >
              {isAssistant ? (
                <span
                  style={{
                    position: "absolute",
                    top: 10,
                    left: 10,
                    borderRadius: 999,
                    padding: "2px 7px",
                    fontSize: 10,
                    fontWeight: 550,
                    background: "var(--m-subtle)",
                    color: "var(--m-ink-2)",
                    border: "0.5px solid var(--m-hairline)",
                  }}
                >
                  助理
                </span>
              ) : null}

              {bot.dmThreadId ? (
                <button
                  type="button"
                  aria-label={`给 ${bot.name} 发消息`}
                  title={`给 ${bot.name} 发消息`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenThread(bot.dmThreadId);
                  }}
                  style={{
                    position: "absolute",
                    top: 10,
                    right: 10,
                    width: 28,
                    height: 28,
                    borderRadius: 999,
                    border: "0.5px solid var(--m-hairline)",
                    background: "var(--m-subtle)",
                    color: "var(--m-ink-2)",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    cursor: "pointer",
                    padding: 0,
                  }}
                >
                  <MessageSquare size={12.5} />
                </button>
              ) : null}

              <div style={{ margin: "2px 0", pointerEvents: "none" }}>
                <BotAvatar bot={bot} size={80} showBusyDot />
              </div>

              <div
                style={{
                  marginTop: 12,
                  width: "100%",
                  fontSize: 14.5,
                  fontWeight: 600,
                  letterSpacing: "-0.01em",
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
                  marginTop: 3,
                  width: "100%",
                  fontSize: 11.5,
                  color: "var(--m-ink-3)",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
                title={subtitle}
              >
                {subtitle}
              </div>

              {active ? (
                <span
                  style={{
                    marginTop: 6,
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    fontSize: 10.5,
                    fontWeight: 550,
                    padding: "2px 8px",
                    borderRadius: 999,
                    background: "var(--m-subtle)",
                    color: getBotTurnPhaseDotColor(bot),
                  }}
                >
                  <span
                    style={{
                      width: 5.5,
                      height: 5.5,
                      borderRadius: 999,
                      background: getBotTurnPhaseDotColor(bot),
                    }}
                  />
                  <span>{getBotTurnPhaseLabel(bot)}</span>
                </span>
              ) : null}
            </div>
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
          onOpenProject={onOpenProject}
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
