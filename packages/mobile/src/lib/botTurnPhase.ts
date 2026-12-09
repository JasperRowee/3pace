import { BOT_TURN_PHASE_LABELS, isActiveBotTurnPhase, type Bot } from "@3pace/shared";

/** True when a local or remote P2P bot is in any active turn phase or marked busy.
 *  `waiting_approval` with `busy === false` is NOT treated as busy/occupied. */
export function isBotTurnActive(bot?: Pick<Bot, "busy" | "turnPhase"> | null): boolean {
  if (!bot) return false;
  if (bot.turnPhase === "waiting_approval" && !bot.busy) return false;
  return Boolean(bot.busy || isActiveBotTurnPhase(bot.turnPhase));
}

/** Exact Chinese stage label from BOT_TURN_PHASE_LABELS for an active bot. */
export function getBotTurnPhaseLabel(bot?: Pick<Bot, "turnPhase"> | null, fallback = "思考中"): string {
  if (bot?.turnPhase && isActiveBotTurnPhase(bot.turnPhase)) {
    return BOT_TURN_PHASE_LABELS[bot.turnPhase];
  }
  return fallback;
}

function normalizeStageText(text: string): string {
  return text
    .trim()
    .replace(/^正在/, "")
    .replace(/[….\s]+$/g, "")
    .toLowerCase();
}

/** Stage label combined with currentActivity (avoids duplicating the stage prefix or redundant restatements). */
export function formatBotPhaseWithActivity(
  bot?: Pick<Bot, "turnPhase" | "currentActivity"> | null,
  fallback = "思考中",
): string {
  const phaseLabel = getBotTurnPhaseLabel(bot, fallback);
  const activity = bot?.currentActivity?.trim();
  if (!activity) return phaseLabel;
  const normPhase = normalizeStageText(phaseLabel);
  const normActivity = normalizeStageText(activity);
  if (
    !normActivity ||
    normActivity === normPhase ||
    normPhase.includes(normActivity) ||
    activity === phaseLabel
  ) {
    return phaseLabel;
  }
  if (activity.startsWith(phaseLabel)) {
    const rest = activity.slice(phaseLabel.length).replace(/^[\s·•:：\-—…]+/, "").trim();
    return rest ? `${phaseLabel} · ${rest}` : phaseLabel;
  }
  return `${phaseLabel} · ${activity}`;
}

/** Accent color for the live status dot (amber for waiting_approval, green for active execution). */
export function getBotTurnPhaseDotColor(bot?: Pick<Bot, "turnPhase"> | null): string {
  return bot?.turnPhase === "waiting_approval" ? "#D97706" : "#16A34A";
}
