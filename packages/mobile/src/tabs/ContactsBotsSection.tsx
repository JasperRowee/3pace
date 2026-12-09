import React, { useMemo, useState } from "react";
import type { Bot, BotCallPolicy, Project } from "@3pace/shared";
import { BotAvatar } from "@3pace/ui";
import { ChevronRight } from "lucide-react";
import type { MobileApiClient } from "../api.ts";
import { MobileBotProfileSheet } from "../components/MobileBotProfileSheet.tsx";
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

export function ContactsBotsSection({
  bots,
  api,
  onOpenThread,
}: ContactsBotsSectionProps) {
  const [selectedBotId, setSelectedBotId] = useState<string | null>(null);
  const [deletedBotIds, setDeletedBotIds] = useState<Record<string, boolean>>({});

  const visibleBots = useMemo(
    () => bots.filter((b) => !deletedBotIds[b.id]),
    [bots, deletedBotIds],
  );

  const selectedBot = useMemo(
    () => (selectedBotId ? visibleBots.find((b) => b.id === selectedBotId) ?? null : null),
    [visibleBots, selectedBotId],
  );

  const myBots = useMemo(
    () => visibleBots.filter((b) => b.isRemoteFriendBot !== true),
    [visibleBots],
  );
  const friendBots = useMemo(
    () => visibleBots.filter((b) => b.isRemoteFriendBot === true),
    [visibleBots],
  );

  const formatBotModelLabel = (bot: Bot): string => {
    const raw = bot.model?.trim() || "";
    if (!raw || /^gpt-6\.2/i.test(raw)) return "AI";
    return raw;
  };

  const handleDeleteBot = async (botId: string) => {
    const ok = await api.deleteBot(botId);
    if (ok) {
      setDeletedBotIds((prev) => ({ ...prev, [botId]: true }));
      setSelectedBotId(null);
    }
  };

  const renderBotRow = (bot: Bot) => {
    const pillText = formatBotModelLabel(bot);
    const isRemote = bot.isRemoteFriendBot === true;
    return (
      <button
        key={bot.id}
        type="button"
        onClick={() => setSelectedBotId(bot.id)}
        className="tp-hairline-b"
        style={{
          width: "100%",
          minHeight: 54,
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
              fontWeight: 550,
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
                fontWeight: 450,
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

  if (visibleBots.length === 0) {
    return (
      <div
        style={{
          padding: "28px 16px",
          textAlign: "center",
          fontSize: 13,
          color: "var(--m-ink-3)",
        }}
      >
        暂无 AI 成员
      </div>
    );
  }

  return (
    <div>
      {myBots.length > 0 && (
        <div>
          <div
            style={{
              padding: "8px 16px 6px",
              fontSize: 11.5,
              fontWeight: 600,
              color: "var(--m-ink-3)",
            }}
          >
            我的 AI ({myBots.length})
          </div>
          {myBots.map(renderBotRow)}
        </div>
      )}

      {friendBots.length > 0 && (
        <div style={{ marginTop: myBots.length > 0 ? 8 : 0 }}>
          <div
            style={{
              padding: "8px 16px 6px",
              fontSize: 11.5,
              fontWeight: 600,
              color: "var(--m-ink-3)",
            }}
          >
            好友的 AI ({friendBots.length})
          </div>
          {friendBots.map(renderBotRow)}
        </div>
      )}

      {selectedBot && (
        <MobileBotProfileSheet
          bot={selectedBot}
          api={api}
          onOpenThread={onOpenThread}
          onDeleteBot={selectedBot.isRemoteFriendBot ? undefined : handleDeleteBot}
          onClose={() => setSelectedBotId(null)}
        />
      )}
    </div>
  );
}
