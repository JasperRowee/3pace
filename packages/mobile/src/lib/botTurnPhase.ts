import { BOT_TURN_PHASE_LABELS, isActiveBotTurnPhase, type Bot } from "@3pace/shared";

/** True when a local or remote P2P bot is in any active turn phase or marked busy. */
export function isBotTurnActive(bot?: Pick<Bot, "busy" | "turnPhase"> | null): boolean {
  if (!bot) return false;
  return Boolean(bot.busy || isActiveBotTurnPhase(bot.turnPhase));
}

/** Exact Chinese stage label from BOT_TURN_PHASE_LABELS for an active bot. */
export function getBotTurnPhaseLabel(bot?: Pick<Bot, "turnPhase"> | null, fallback = "思考中"): string {
  if (bot?.turnPhase && isActiveBotTurnPhase(bot.turnPhase)) {
    return BOT_TURN_PHASE_LABELS[bot.turnPhase];
  }
  return fallback;
}

/** Stage label combined with currentActivity (avoids duplicating the stage prefix). */
export function formatBotPhaseWithActivity(
  bot?: Pick<Bot, "turnPhase" | "currentActivity"> | null,
  fallback = "思考中",
): string {
  const phaseLabel = getBotTurnPhaseLabel(bot, fallback);
  const activity = bot?.currentActivity?.trim();
  if (!activity || activity === phaseLabel) return phaseLabel;
  if (activity.startsWith(phaseLabel)) return activity;
  return `${phaseLabel} · ${activity}`;
}

/** Accent color for the live status dot (amber for waiting_approval, green for active execution). */
export function getBotTurnPhaseDotColor(bot?: Pick<Bot, "turnPhase"> | null): string {
  return bot?.turnPhase === "waiting_approval" ? "#D97706" : "#16A34A";
}
