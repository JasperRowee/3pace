import crypto from "node:crypto";
import { decideSheetReviewWhole, isWholeSheetReview, legacySheetWholeBaseline, trustedReviewSheets } from "./tool-doc-ops.ts";
import fs from "node:fs";
import path from "node:path";
import {
  type ActionCardPayload,
  type AppBootstrapSnapshot,
  type Bot,
  type BotSlashCommand,
  type BotTurnPhase,
  type CoreWorkflowRhythm,
  type DiscussionChannelState,
  type FileContextCapsule,
  type Friend,
  type Group,
  type GroupRecipientRouting,
  type LiveTaskCardPayload,
  type Message,
  type ReviewDiffItem,
  type RhythmDesignFirst,
  type SkillItem,
  type TaskLineItem,
  type ThinkingModulePreset,
  type WorkflowExecutionMode,
  type WorkflowNetEdge,
  type WorkflowNetNode,
  type WorkflowTopMode,
  applyHunkDecisions,
  canFileAccessManage,
  canFileAccessWrite,
  compileSkillForModel,
  diffLines,
  normalizeDesignFirstMode,
  sanitizeEditorCapsules,
} from "@3pace/shared";
import { attachEditorCapsule } from "./runtime/pdf-ai-context.ts";
import { stampCapsuleReaders } from "./runtime/capsule-authz.ts";
import { stripCapsuleReferencesFromText } from "./file-center-guards.ts";
import {
  detectPromptScoreboardDomain,
  normalizeModelStem,
  pickBotByDomainPrefs,
  pickBotByModuleRouting,
} from "./ai/aa-sync.ts";
import {
  type TurnCompleteInfo,
  type TurnPermissionMode,
  type TurnWorkflowSnapshot,
  clearBotCliSessionsForThread,
  getActiveAiRunCount,
  getActiveWorkerSnapshot,
  isThreadAiRunActive,
  isWorkflowOrchestratedTurn,
  reconcileGhostBusyBots,
  recordSkillUsage,
  resolveEffectiveWorkflowTopMode,
  resolveThreadExecutionWorkspace,
  resolveTurnWorkflowSnapshot,
  startThreadAiRun,
  stopThreadAiRun,
} from "./ai/runner.ts";
import type { ThreePaceStore } from "./db.ts";
import { isProtectedAppBundlePath } from "./fs-ops.ts";
import {
  checkBotCallPermission,
  checkFileAccess,
  checkProjectContentPolicy,
  createActionCardAndNeedsYou,
  getUserProjectIds,
  makeId,
} from "./permissions.ts";
import {
  buildActiveLiveTaskCardSummary,
  findActiveLiveTaskCardForThread,
  notifyAssignmentOutcome,
  recordMidFlightSteeringNote,
  registerAssignmentTurnScheduler,
} from "./runtime/assignments.ts";
import {
  onLoopBotTurnFinished,
  registerLoopRoundDispatcher,
  startThreadLoop,
} from "./runtime/loop-engine.ts";
import {
  classifyMessagePushKind,
  formatTaskCardPushNotification,
  notifyPairedMobiles,
  shouldSkipMutedGroupNotification,
} from "./runtime/push-notify.ts";
import { loadUserSettings } from "./runtime/settings-store.ts";
import { listWorkflowNetRuns, startEphemeralWorkflowNetRun } from "./runtime/workflow-net.ts";
import { startProposedWorkflow } from "./runtime/workflow-compiler.ts";
import {
  LOCAL_USER_ID,
  requiresPlanApproval as kernelRequiresPlanApproval,
  resolveTurnPolicy as resolveKernelTurnPolicy,
  type TurnPolicy as KernelTurnPolicy,
  type TurnRun as KernelTurnRun,
} from "@3pace/kernel";
import { KERNEL_TURNS_KV_KEY, getActiveKernelBridge } from "./kernel-bridge.ts";
import {
  type TurnPolicy,
  buildTurnPolicyDirective,
  detectActionableBuildIntent,
  isApprovalTierPermissionMode,
  isBotGreenlightUnlocked as isPolicyBotGreenlightUnlocked,
  isNaturalWorkflowGreenlight,
  isNonDiscussPermissionMode,
  resolveTurnPolicy,
} from "./chat/turn-policy.ts";

const TERMINAL_TASK_CARD_PHASES = new Set(["completed", "failed", "cancelled"]);

function mergeLiveTaskCardPayloads(
  existing: LiveTaskCardPayload | null | undefined,
  incoming: LiveTaskCardPayload,
): LiveTaskCardPayload {
  if (!existing) return structuredClone(incoming);
  const existingTerminal = TERMINAL_TASK_CARD_PHASES.has(String(existing.phase));
  const incomingTerminal = TERMINAL_TASK_CARD_PHASES.has(String(incoming.phase));
  const keepExistingTerminal = existingTerminal && !incomingTerminal;
  const mergedPhase = keepExistingTerminal ? existing.phase : incoming.phase;
  const existingUpdated = existing.updatedAt || 0;
  const incomingUpdated = incoming.updatedAt || 0;
  return {
    ...existing,
    ...incoming,
    phase: mergedPhase,
    startedAt: existing.startedAt || incoming.startedAt,
    updatedAt: Math.max(existingUpdated, incomingUpdated),
    steps:
      keepExistingTerminal && existing.steps && existing.steps.length > 0
        ? existing.steps
        : incoming.steps && incoming.steps.length > 0
          ? incoming.steps
          : existing.steps,
    workers:
      keepExistingTerminal && existing.workers && existing.workers.length > 0
        ? existing.workers
        : incoming.workers && incoming.workers.length > 0
          ? incoming.workers
          : existing.workers,
  };
}
import { buildRealWorkflowAgentExecutorForStore } from "./routes-ext.ts";
import {
  notifyBotCompletedForWakeups,
  registerWakeupDispatcher,
} from "./runtime/wakeups.ts";
import {
  applySheetCenterAndOps,
  isPathInsideAnyRoot,
  normalizeIncomingContextCapsule,
  resolveCanonicalPathForBoundary,
  stampPeerCapsule,
} from "./tool-doc-ops.ts";

interface ParsedSlashInvocation {
  bot: Bot | null;
  matchedCommand: BotSlashCommand | null;
  expandedPrompt: string;
}

function findBotByName(snap: AppBootstrapSnapshot, threadId: string, rawName: string): Bot | null {
  const target = rawName.trim().toLowerCase();
  if (!target) return null;
  const thread = snap.threads.find((t) => t.id === threadId);
  if (thread?.kind === "group") {
    const group = snap.groups.find((g) => g.id === thread.targetId);
    if (group) {
      const groupBot = snap.bots.find(
        (b) => group.memberBotIds.includes(b.id) && b.name.trim().toLowerCase() === target,
      );
      if (groupBot) return groupBot;
    }
  }
  return snap.bots.find((b) => b.name.trim().toLowerCase() === target) ?? null;
}

function matchBotSlashCommand(bot: Bot, rawCmd: string): BotSlashCommand | null {
  const normalized = rawCmd.trim().replace(/^\/+/, "").toLowerCase();
  if (!normalized || !bot.slashCommands?.length) return null;
  return bot.slashCommands.find((c) => c.command.trim().replace(/^\/+/, "").toLowerCase() === normalized) ?? null;
}

function expandSlashPrompt(cmd: BotSlashCommand, rest: string, fallbackText: string): string {
  const tpl = cmd.promptTemplate.trim();
  const tail = rest.trim();
  if (tpl && tail) return `${tpl}\n\n${tail}`;
  if (tpl) return tpl;
  return tail || fallbackText;
}

function normalizeRepeatedMentions(text: string): string {
  return text.replace(/@{2,}/g, "@");
}

function parseSlashCommandInvocation(
  snap: AppBootstrapSnapshot,
  threadId: string,
  text: string,
): ParsedSlashInvocation | null {
  const trimmed = normalizeRepeatedMentions(text.trim());
  if (!trimmed) return null;

  // Case 1: /@BotName cmd [rest] (group or DM)
  const slashAtMatch = trimmed.match(/^\/@([^\s/]+)(?:\s+\/?([^\s]+)(?:\s+([\s\S]*))?)?$/);
  if (slashAtMatch) {
    const bot = findBotByName(snap, threadId, slashAtMatch[1] ?? "");
    if (bot) {
      const cmdToken = slashAtMatch[2] ?? "";
      const rest = slashAtMatch[3] ?? "";
      const matched = cmdToken ? matchBotSlashCommand(bot, cmdToken) : null;
      return {
        bot,
        matchedCommand: matched,
        expandedPrompt: matched ? expandSlashPrompt(matched, rest, text) : text,
      };
    }
  }

  // Case 2: @BotName /cmd [rest] (group or DM)
  const atSlashMatch = trimmed.match(/^@([^\s/]+)\s+\/([^\s]+)(?:\s+([\s\S]*))?$/);
  if (atSlashMatch) {
    const bot = findBotByName(snap, threadId, atSlashMatch[1] ?? "");
    if (bot) {
      const cmdToken = atSlashMatch[2] ?? "";
      const rest = atSlashMatch[3] ?? "";
      const matched = matchBotSlashCommand(bot, cmdToken);
      return {
        bot,
        matchedCommand: matched,
        expandedPrompt: matched ? expandSlashPrompt(matched, rest, text) : text,
      };
    }
  }

  // Case 3: /cmd [rest] in a bot_dm thread
  const thread = snap.threads.find((t) => t.id === threadId);
  if (thread?.kind === "bot_dm") {
    const dmSlashMatch = trimmed.match(/^\/([^\s/@][^\s]*)(?:\s+([\s\S]*))?$/);
    if (dmSlashMatch) {
      const dmBot = snap.bots.find((b) => b.id === thread.targetId) ?? null;
      if (dmBot) {
        const matched = matchBotSlashCommand(dmBot, dmSlashMatch[1] ?? "");
        if (matched) {
          return {
            bot: dmBot,
            matchedCommand: matched,
            expandedPrompt: expandSlashPrompt(matched, dmSlashMatch[2] ?? "", text),
          };
        }
      }
    }
  }

  return null;
}

function findExplicitMentionedBot(snap: AppBootstrapSnapshot, threadId: string, text: string): Bot | null {
  const lower = normalizeRepeatedMentions(text).toLowerCase();
  const thread = snap.threads.find((t) => t.id === threadId);
  if (thread?.kind === "group") {
    const group = snap.groups.find((g) => g.id === thread.targetId || g.threadId === threadId);
    if (group) {
      const groupBots = snap.bots
        .filter((b) => group.memberBotIds.includes(b.id))
        .sort((a, b) => b.name.length - a.name.length);
      const inGroup = groupBots.find((b) => lower.includes(`@${b.name.toLowerCase()}`));
      if (inGroup) return inGroup;
    }
  }
  const sortedAll = [...snap.bots].sort((a, b) => b.name.length - a.name.length);
  return sortedAll.find((b) => lower.includes(`@${b.name.toLowerCase()}`)) ?? null;
}

function findMentionedHumanFriend(
  snap: AppBootstrapSnapshot,
  group: Group | null,
  text: string,
): Friend | null {
  const lower = normalizeRepeatedMentions(text).toLowerCase();
  if (!lower.includes("@")) return null;
  if (group && group.memberFriendIds.length > 0) {
    const groupFriends = snap.friends
      .filter((f) => group.memberFriendIds.includes(f.id) && f.name.trim().length > 0)
      .sort((a, b) => b.name.length - a.name.length);
    const inGroup = groupFriends.find((f) => lower.includes(`@${f.name.trim().toLowerCase()}`));
    if (inGroup) return inGroup;
  }
  const sortedAll = [...snap.friends]
    .filter((f) => f.name.trim().length > 0)
    .sort((a, b) => b.name.length - a.name.length);
  return sortedAll.find((f) => lower.includes(`@${f.name.trim().toLowerCase()}`)) ?? null;
}

export const MAX_BOT_HANDOFF_HOPS = 4;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isAsciiWordChar(ch: string | undefined): boolean {
  return Boolean(ch && /[A-Za-z0-9_]/.test(ch));
}

const BUILTIN_SLASH_COMMANDS = new Set([
  "stop",
  "clear",
  "reset",
  "plan",
  "goal",
  "loop",
  "model",
  "help",
  "compact",
  "status",
  "new",
]);

export function extractInvokedSkills(
  snap: AppBootstrapSnapshot,
  text: string,
): { skills: SkillItem[]; cleanedText: string } {
  const raw = (text ?? "").trim();
  if (!raw || !raw.includes("/")) return { skills: [], cleanedText: text };

  const installed = (snap.skills ?? [])
    .filter((s) => s.installed && typeof s.slug === "string" && s.slug.trim().length > 0)
    .sort((a, b) => b.slug.trim().length - a.slug.trim().length);
  if (installed.length === 0) return { skills: [], cleanedText: text };

  const claimedRanges: Array<{ start: number; end: number }> = [];
  const hits: Array<{ skill: SkillItem; index: number; start: number; end: number }> = [];

  const isClaimed = (start: number, end: number) =>
    claimedRanges.some((r) => start < r.end && end > r.start);

  for (const skill of installed) {
    const slug = skill.slug.trim();
    const slugPattern = escapeRegExp(slug);
    const isBuiltinCollision = BUILTIN_SLASH_COMMANDS.has(slug.toLowerCase());
    const prefixPattern = isBuiltinCollision ? "\\/skill:" : "\\/(?:skill:)?";
    const re = new RegExp(
      `(?:^|\\s)(${prefixPattern}${slugPattern})(?=$|[\\s,.;:!?，。；：！？)）\\]】])`,
      "gi",
    );
    let match: RegExpExecArray | null;
    while ((match = re.exec(raw)) !== null) {
      const token = match[1] ?? "";
      const tokenStart = match.index + match[0].indexOf(token);
      const tokenEnd = tokenStart + token.length;
      if (isClaimed(tokenStart, tokenEnd)) continue;
      claimedRanges.push({ start: tokenStart, end: tokenEnd });
      hits.push({ skill, index: tokenStart, start: tokenStart, end: tokenEnd });
      break;
    }

    // Also match `/@BotName <slug>` syntax when `<slug>` is an installed skill (skip bare builtin collisions)
    if (!isBuiltinCollision) {
      const slashBotSkillRe = new RegExp(
        `^\\/@[^\\s/]+\\s+(\\/?${slugPattern})(?=$|[\\s,.;:!?，。；：！？)）\\]】])`,
        "i",
      );
      const botSkillMatch = slashBotSkillRe.exec(raw);
      if (botSkillMatch && botSkillMatch[1]) {
        const token = botSkillMatch[1];
        const tokenStart = botSkillMatch[0].length - token.length;
        const tokenEnd = tokenStart + token.length;
        if (!isClaimed(tokenStart, tokenEnd)) {
          claimedRanges.push({ start: tokenStart, end: tokenEnd });
          hits.push({ skill, index: tokenStart, start: tokenStart, end: tokenEnd });
        }
      }
    }
  }

  if (hits.length === 0) return { skills: [], cleanedText: text };

  hits.sort((a, b) => a.index - b.index);
  const seenIds = new Set<string>();
  const skills: SkillItem[] = [];
  for (const h of hits) {
    if (!seenIds.has(h.skill.id)) {
      seenIds.add(h.skill.id);
      skills.push(h.skill);
    }
  }

  // Build cleanedText by stripping matched skill tokens cleanly
  const sortedDesc = [...hits].sort((a, b) => b.start - a.start);
  let cleaned = raw;
  for (const h of sortedDesc) {
    cleaned = `${cleaned.slice(0, h.start)} ${cleaned.slice(h.end)}`;
  }
  cleaned = cleaned.replace(/\s+/g, " ").trim();
  return { skills, cleanedText: cleaned || raw };
}

export function buildInvokedSkillsPromptPrefix(skills: SkillItem[], bot: Bot): string {
  if (!skills.length) return "";
  const blocks: string[] = [];
  for (const skill of skills) {
    const compiled =
      compileSkillForModel(skill, bot.model, bot.engine).trim() ||
      (typeof skill.contentMd === "string" ? skill.contentMd.trim() : "") ||
      (typeof skill.description === "string" ? skill.description.trim() : "");
    if (!compiled) continue;
    blocks.push(`### ${skill.name} (/${skill.slug})\n${compiled}`);
  }
  if (blocks.length === 0) return "";
  return `[Manually Invoked Skills — Follow these instructions strictly]\n${blocks.join("\n\n")}`;
}

function findBotMentionSpans(
  candidates: Bot[],
  normalizedText: string,
): Array<{ bot: Bot; start: number; end: number }> {
  const lower = normalizedText.toLowerCase();
  const sorted = [...candidates]
    .filter((b) => b.name.trim().length > 0)
    .sort((a, b) => b.name.trim().length - a.name.trim().length);

  const claimed: Array<{ start: number; end: number }> = [];
  const firstByBot = new Map<string, { bot: Bot; start: number; end: number }>();

  for (const bot of sorted) {
    const nameLower = bot.name.trim().toLowerCase();
    const needle = `@${nameLower}`;
    const endsWithAscii = isAsciiWordChar(nameLower[nameLower.length - 1]);
    let searchFrom = 0;
    while (searchFrom < lower.length) {
      const idx = lower.indexOf(needle, searchFrom);
      if (idx < 0) break;
      const end = idx + needle.length;
      const prevChar = idx > 0 ? normalizedText[idx - 1] : undefined;
      const nextChar = end < normalizedText.length ? normalizedText[end] : undefined;
      const validBefore = !isAsciiWordChar(prevChar);
      const validAfter = !endsWithAscii || !isAsciiWordChar(nextChar);
      const overlaps = claimed.some((r) => idx < r.end && end > r.start);
      if (validBefore && validAfter && !overlaps) {
        claimed.push({ start: idx, end });
        if (!firstByBot.has(bot.id)) {
          firstByBot.set(bot.id, { bot, start: idx, end });
        }
        break;
      }
      searchFrom = idx + 1;
    }
  }

  return Array.from(firstByBot.values()).sort((a, b) => a.start - b.start);
}

const GROUP_BROADCAST_MENTION_TOKENS = new Set([
  "all",
  "everyone",
  "here",
  "channel",
  "所有人",
  "全体成员",
]);

function escapeRegExpLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Validate `@Name` tokens in a bot message targeting a group chat against the group's actual
 * `memberBotIds` + `memberFriendIds` (+ `snap.me.name`). Strips the `@` prefix from any
 * non-member mention so phantom out-of-group `@mentions` never appear in a group thread,
 * while preserving code blocks, emails, scoped packages (`@scope/pkg`), and valid members.
 */
export function sanitizeGroupNonMemberMentions(
  snap: AppBootstrapSnapshot,
  group: Group | null | undefined,
  text: string,
): string {
  if (!group || !text || !text.includes("@")) return text;

  const memberBotIdSet = new Set(group.memberBotIds ?? []);
  const memberFriendIdSet = new Set(group.memberFriendIds ?? []);

  const allowedNames = new Set<string>(GROUP_BROADCAST_MENTION_TOKENS);
  for (const bot of snap.bots) {
    if (memberBotIdSet.has(bot.id)) {
      const name = bot.name.trim().toLowerCase();
      if (name) allowedNames.add(name);
      allowedNames.add(bot.id.toLowerCase());
    }
  }
  for (const friend of snap.friends ?? []) {
    if (memberFriendIdSet.has(friend.id)) {
      const name = friend.name.trim().toLowerCase();
      if (name) allowedNames.add(name);
    }
  }
  const meName = snap.me?.name?.trim().toLowerCase();
  if (meName) allowedNames.add(meName);

  const knownNonMemberNames: string[] = [];
  const seenNonMember = new Set<string>();
  for (const bot of snap.bots) {
    if (memberBotIdSet.has(bot.id)) continue;
    const raw = bot.name.trim();
    const lower = raw.toLowerCase();
    if (raw && !allowedNames.has(lower) && !seenNonMember.has(lower)) {
      seenNonMember.add(lower);
      knownNonMemberNames.push(raw);
    }
  }
  for (const friend of snap.friends ?? []) {
    if (memberFriendIdSet.has(friend.id)) continue;
    const raw = friend.name.trim();
    const lower = raw.toLowerCase();
    if (raw && !allowedNames.has(lower) && !seenNonMember.has(lower)) {
      seenNonMember.add(lower);
      knownNonMemberNames.push(raw);
    }
  }
  knownNonMemberNames.sort((a, b) => b.length - a.length);

  const sanitizeProse = (segment: string): string => {
    let out = segment;
    for (const nonMemberName of knownNonMemberNames) {
      const endsWithAscii = /[A-Za-z0-9_]$/.test(nonMemberName);
      const pattern = new RegExp(
        `(^|[^A-Za-z0-9._%+-])@(${escapeRegExpLiteral(nonMemberName)})${endsWithAscii ? "(?![A-Za-z0-9_/-])" : "(?![/])"}`,
        "gi",
      );
      out = out.replace(pattern, "$1$2");
    }
    // Strip any remaining unknown `@Token` mentions not belonging to group members (preserving emails, @scope/pkg, @Decorator(), @a.b)
    out = out.replace(
      /(^|[^A-Za-z0-9._%+-])@([\p{L}\p{N}_-]{2,32})(?![/(.])/gu,
      (full, prefix: string, token: string) => {
        if (allowedNames.has(token.toLowerCase())) {
          return full;
        }
        return `${prefix}${token}`;
      },
    );
    return out;
  };

  const parts = text.split(/(```[\s\S]*?```|`[^`\n]+`)/g);
  return parts
    .map((part, idx) => (idx % 2 === 1 ? part : sanitizeProse(part)))
    .join("");
}

export function extractBotHandoffTargets(
  snap: AppBootstrapSnapshot,
  group: Group | null | undefined,
  speakerBotId: string,
  replyText: string,
): Bot[] {
  if (!group || !replyText || !replyText.includes("@")) return [];
  const normalized = normalizeRepeatedMentions(replyText);
  const candidates = snap.bots.filter(
    (b) => group.memberBotIds.includes(b.id) && b.id !== speakerBotId && b.name.trim().length > 0,
  );
  if (candidates.length === 0) return [];
  return findBotMentionSpans(candidates, normalized).map((span) => span.bot);
}

export function extractPerBotTaskInstructions(
  replyText: string,
  targets: Bot[],
): Map<string, string> {
  const out = new Map<string, string>();
  if (targets.length === 0) return out;
  const normalized = normalizeRepeatedMentions(replyText);
  const spans = findBotMentionSpans(targets, normalized);
  for (let i = 0; i < spans.length; i += 1) {
    const cur = spans[i]!;
    const nextStart = i + 1 < spans.length ? spans[i + 1]!.start : normalized.length;
    const rawSlice = normalized
      .slice(cur.end, nextStart)
      .replace(/^[\s:：\-—，,、]+/, "")
      .replace(/(?:\r?\n)+\s*(?:\d+[.、)）]|[-*•])\s*$/, "")
      .trim();
    out.set(cur.bot.id, rawSlice || replyText.trim());
  }
  for (const t of targets) {
    if (!out.has(t.id)) {
      out.set(t.id, replyText.trim());
    }
  }
  return out;
}

export function isBotOccupiedForAutoRoute(
  snap: AppBootstrapSnapshot,
  threadId: string,
  bot: Bot,
): boolean {
  if (bot.busy === true) return true;
  const taskLines = snap.taskLines ?? [];
  for (const tl of taskLines) {
    if (tl.threadId !== threadId || tl.leadBotId !== bot.id) continue;
    if (tl.status === "running" || tl.status === "waiting_user") return true;
    const phase = tl.liveTaskCard?.phase;
    if (
      phase === "awaiting_approval" ||
      phase === "dispatching" ||
      phase === "running" ||
      phase === "summarizing"
    ) {
      return true;
    }
    if (
      tl.status !== "failed" &&
      tl.liveTaskCard?.mode === "blind" &&
      tl.liveTaskCard.blindResult &&
      !tl.liveTaskCard.blindResult.winnerWorkerId
    ) {
      return true;
    }
  }
  return false;
}

export interface PickRespondingBotOptions {
  explicitBotId?: string;
  replyToId?: string | null;
  recipientRouting?: GroupRecipientRouting;
  workflowFirstBotId?: string | null;
}

function inferEngineForModelSlug(rawSlug: string, fallbackEngine: Bot["engine"]): Bot["engine"] {
  const s = rawSlug.trim().toLowerCase();
  if (!s) return fallbackEngine;
  if (/(claude|fable|opus|sonnet|haiku)/.test(s)) return "claude";
  if (/(gemini)/.test(s)) {
    return fallbackEngine === "gemini" || fallbackEngine === "antigravity" || fallbackEngine === "antigravity-acp"
      ? fallbackEngine
      : "gemini";
  }
  if (/(gpt|codex|o3|o4)/.test(s)) return fallbackEngine === "openai" ? "openai" : "codex";
  if (/(grok)/.test(s)) return "grok";
  if (/(deepseek)/.test(s)) return "deepseek";
  if (/(kimi)/.test(s)) return "kimi";
  if (/(qwen)/.test(s)) return "qwen";
  if (/(glm)/.test(s)) return "glm";
  if (/(minimax|hailuo)/.test(s)) return "minimax";
  if (/(muse)/.test(s)) return "muse";
  if (/(step)/.test(s)) return "step";
  if (/(hunyuan|hy4)/.test(s)) return "hunyuan";
  if (/(doubao|seed)/.test(s)) return "doubao";
  return fallbackEngine;
}

function isRealMembersOnlyAssistantBot(
  snap: Pick<AppBootstrapSnapshot, "me">,
  bot?: Bot | null,
): boolean {
  return Boolean(
    bot &&
      snap.me.assistantBotId &&
      bot.id === snap.me.assistantBotId &&
      bot.dispatchScope === "real_members_only",
  );
}

export function pickRespondingBot(
  snap: AppBootstrapSnapshot,
  threadId: string,
  text: string,
  opts?: PickRespondingBotOptions,
): Bot | null {
  const thread = snap.threads.find((t) => t.id === threadId);
  if (!thread) return null;

  const explicitBot = opts?.explicitBotId
    ? snap.bots.find((b) => b.id === opts.explicitBotId) ?? null
    : null;
  const slashInv = parseSlashCommandInvocation(snap, threadId, text);
  const mentionedBot = findExplicitMentionedBot(snap, threadId, text);

  // Priority 0 (friend_dm boundary): pure human-to-human P2P chat unless explicitly inviting a Bot
  if (thread.kind === "friend_dm") {
    return explicitBot ?? slashInv?.bot ?? mentionedBot ?? null;
  }

  // Priority 1 (bot_dm): allow explicit @mention / slash / explicitBotId to override the DM's default Bot
  if (thread.kind === "bot_dm") {
    return (
      explicitBot ??
      slashInv?.bot ??
      mentionedBot ??
      snap.bots.find((b) => b.id === thread.targetId) ??
      snap.bots[0] ??
      null
    );
  }

  // Priority 2 (Explicit @mention, /@Bot slash command, or explicitBotId): unconditional
  if (explicitBot) return explicitBot;
  if (slashInv?.bot) return slashInv.bot;
  if (mentionedBot) return mentionedBot;

  const group =
    thread.kind === "group"
      ? snap.groups.find((g) => g.id === thread.targetId || g.threadId === threadId) ?? null
      : null;
  const groupBots = group ? snap.bots.filter((b) => group.memberBotIds.includes(b.id)) : [];

  // Rule A (Human @mention): if a human friend is @mentioned and no Bot was explicitly targeted, 0 Bots reply
  if (findMentionedHumanFriend(snap, group, text)) {
    return null;
  }

  // Priority 3 (Reply-to target replyToId): unconditional for Bot messages; Rule B blocks reply-to-human hijacking
  if (opts?.replyToId) {
    const replied = (snap.messagesByThread[threadId] ?? []).find((m) => m.id === opts.replyToId);
    if (replied) {
      if (replied.role === "bot" && replied.senderBotId) {
        const repliedBot =
          groupBots.find((b) => b.id === replied.senderBotId) ??
          snap.bots.find((b) => b.id === replied.senderBotId);
        if (repliedBot) return repliedBot;
      }
      // Rule B: replying to a human message (local user or remote friend without senderBotId) with no Bot @mention -> 0 Bots reply
      if (!replied.senderBotId && replied.role !== "system") {
        return null;
      }
    }
  }

  if (thread.kind !== "group" || !group) {
    return null;
  }

  // In group chat automatic responder selection (no explicit @mention), deprioritize/skip
  // personal assistants with dispatchScope === "real_members_only" when other local specialist bots exist.
  const localSpecialistGroupBots = groupBots.filter(
    (b) => !isRealMembersOnlyAssistantBot(snap, b) && b.isRemoteFriendBot !== true,
  );
  const autoGroupBots =
    localSpecialistGroupBots.length > 0
      ? groupBots.filter((b) => !isRealMembersOnlyAssistantBot(snap, b))
      : groupBots;
  const idleGroupBots = autoGroupBots.filter((b) => !isBotOccupiedForAutoRoute(snap, threadId, b));
  const effectiveRouting: GroupRecipientRouting =
    opts?.recipientRouting ??
    group.recipientRouting ??
    (group.defaultResponder.kind === "auto"
      ? "auto"
      : group.defaultResponder.kind === "mention_only"
        ? "mention_only"
        : "by_member");

  if (effectiveRouting === "mention_only") {
    return null;
  }

  // Priority 4 (Explicit group routing): orchestrated workflow lead, model:<slug>, or by_member defaultResponder
  if (opts?.workflowFirstBotId && !effectiveRouting.startsWith("model:")) {
    const wfBot = snap.bots.find((b) => b.id === opts.workflowFirstBotId);
    if (wfBot && !(localSpecialistGroupBots.length > 0 && isRealMembersOnlyAssistantBot(snap, wfBot))) {
      return wfBot;
    }
  }

  if (effectiveRouting.startsWith("model:")) {
    // Multi-human shared group anti-hijack: persisted group.recipientRouting = "model:..." should NOT
    // hijack unmentioned human chat (only an explicit per-message opts.recipientRouting may).
    if (group.memberFriendIds.length > 0 && !opts?.recipientRouting?.startsWith("model:")) {
      return null;
    }
    const rawSlug = effectiveRouting.slice("model:".length).trim();
    const targetStem = normalizeModelStem(rawSlug);
    const matchesSlug = (bot: Bot) => {
      const botStem = normalizeModelStem(bot.model);
      if (!targetStem) return false;
      return (
        botStem === targetStem ||
        bot.model.trim().toLowerCase() === rawSlug.toLowerCase() ||
        botStem.includes(targetStem) ||
        targetStem.includes(botStem)
      );
    };
    const exactIdle = idleGroupBots.find(matchesSlug);
    if (exactIdle) return exactIdle;
    const exactAny = autoGroupBots.find(matchesSlug) ?? groupBots.find(matchesSlug);
    if (exactAny) return exactAny;

    // Fallback to compatible engine family inside group if exact model slug isn't bound yet
    const slugLower = rawSlug.toLowerCase();
    const compatMatch = (bot: Bot) => {
      if (/(claude|fable|opus|sonnet|haiku)/.test(slugLower)) return bot.engine === "claude";
      if (/(gemini)/.test(slugLower)) {
        return bot.engine === "gemini" || bot.engine === "antigravity" || bot.engine === "antigravity-acp";
      }
      if (/(gpt|codex|o3|o4)/.test(slugLower)) return bot.engine === "codex" || bot.engine === "openai";
      if (/(grok)/.test(slugLower)) return bot.engine === "grok";
      if (/(deepseek)/.test(slugLower)) return bot.engine === "deepseek";
      if (/(kimi)/.test(slugLower)) return bot.engine === "kimi";
      if (/(qwen)/.test(slugLower)) return bot.engine === "qwen";
      if (/(glm)/.test(slugLower)) return bot.engine === "glm";
      if (/(minimax|hailuo)/.test(slugLower)) return bot.engine === "minimax";
      return false;
    };
    const compatBot =
      idleGroupBots.find(compatMatch) ?? autoGroupBots.find(compatMatch) ?? groupBots.find(compatMatch);
    if (compatBot) {
      return rawSlug ? { ...compatBot, model: rawSlug } : compatBot;
    }
    // No group bot matches that model/engine: do NOT silently run an unrelated model.
    // Pick the first available local/group bot and override its model & inferred engine cleanly.
    const fallbackBot = idleGroupBots[0] ?? autoGroupBots[0] ?? groupBots[0] ?? null;
    if (!fallbackBot) return null;
    if (!rawSlug) return fallbackBot;
    return {
      ...fallbackBot,
      engine: inferEngineForModelSlug(rawSlug, fallbackBot.engine),
      model: rawSlug,
    };
  }

  if (effectiveRouting === "by_member") {
    // Multi-human group anti-hijack: if there is more than 1 human in the group and NO explicit @mention,
    // ALWAYS return null (do NOT fall into responder.kind === "bot").
    if (group.memberFriendIds.length > 0) {
      return null;
    }
    const responder = group.defaultResponder;
    if (responder.kind === "bot") {
      const configuredBot = snap.bots.find((b) => b.id === responder.botId) ?? null;
      if (
        configuredBot &&
        !(localSpecialistGroupBots.length > 0 && isRealMembersOnlyAssistantBot(snap, configuredBot))
      ) {
        return configuredBot;
      }
      return idleGroupBots[0] ?? autoGroupBots[0] ?? groupBots[0] ?? null;
    }
    if (responder.kind === "mention_only") {
      return null;
    }
    return idleGroupBots[0] ?? autoGroupBots[0] ?? groupBots[0] ?? null;
  }

  // Rule C (Multi-human shared group anti-hijack): in auto mode with human friends present,
  // humans can talk naturally without Bots jumping in uninvited.
  if (group.memberFriendIds.length > 0) {
    return null;
  }

  // Priority 5 (Smart domain/module auto routing): prefer truly idle group bots (single-human AI groups only)
  const candidateGroup: Group =
    idleGroupBots.length > 0
      ? { ...group, memberBotIds: idleGroupBots.map((b) => b.id) }
      : { ...group, memberBotIds: autoGroupBots.map((b) => b.id) };
  const domainPreferred = pickBotByDomainPrefs(snap, candidateGroup, text);
  if (domainPreferred) return domainPreferred;
  const routed = pickBotByModuleRouting(snap, candidateGroup, text);
  if (routed) return routed;
  return idleGroupBots[0] ?? autoGroupBots[0] ?? groupBots[0] ?? snap.bots[0] ?? null;
}

// Per-Bot FIFO Turn Queue (respects per-bot maxConcurrency; primary assistant is unlimited)
interface QueuedFollowupCoalesceState {
  threadId: string;
  botId: string;
  prompts: string[];
  hasExplicitPrompt: boolean;
  latestUserMsg: Message;
  runFactory: (mergedPrompt: string | undefined, latestUserMsg: Message) => Promise<void>;
}
const botTurnQueues = new Map<string, Array<() => Promise<void>>>();
const activeBotTurnCounts = new Map<string, number>();
const queuedTurnThreadMap = new WeakMap<() => Promise<void>, string>();
const queuedCoalesceMap = new WeakMap<() => Promise<void>, QueuedFollowupCoalesceState>();
const externalBusyWatchers = new Map<string, () => void>();
const QUEUE_ACTIVITY_SUFFIX_RE = /\s*（排队\s*\+\d+）$/;

function getActiveBotTurnCount(key: string): number {
  return activeBotTurnCounts.get(key) ?? 0;
}

export function getBotMaxConcurrency(store: ThreePaceStore, botId: string): number {
  if (isPrimaryAssistantBot(store, botId)) return Number.POSITIVE_INFINITY;
  const bot = store.getSnapshotReadOnly().bots.find((b) => b.id === botId);
  const raw = bot?.maxConcurrency;
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return Math.max(1, Math.min(10, Math.round(raw)));
  }
  return 3;
}

function isBotAtConcurrencyCapacity(
  store: ThreePaceStore,
  botId: string,
  options?: { bypassStoreBusyCheck?: boolean; queueKey?: string },
): boolean {
  const effectiveQueueKey = options?.queueKey ?? botId;
  const maxConc = effectiveQueueKey === botId ? getBotMaxConcurrency(store, botId) : 1;
  if (!Number.isFinite(maxConc)) return false;
  const localActive = getActiveBotTurnCount(effectiveQueueKey);
  if (maxConc <= 1) {
    const isRunnerActive = effectiveQueueKey === botId ? isThreadAiRunActive(undefined, botId) : false;
    let isStoreBusy = false;
    if (!options?.bypassStoreBusyCheck && effectiveQueueKey === botId) {
      const botSnap = store.getSnapshotReadOnly().bots.find((b) => b.id === botId);
      isStoreBusy = Boolean(botSnap?.busy);
      if (
        isStoreBusy &&
        !isRunnerActive &&
        localActive === 0 &&
        botSnap &&
        !botSnap.isRemoteFriendBot &&
        botSnap.turnPhase === "accepted"
      ) {
        const healed = reconcileGhostBusyBots(store, {
          botId,
          acceptedGraceMs: 0,
          isBotActiveExternally: (id) => getActiveBotTurnCount(id) > 0,
        });
        if (healed.includes(botId)) {
          isStoreBusy = false;
        }
      }
    }
    return localActive >= 1 || isRunnerActive || isStoreBusy;
  }
  const activeRunnerCount = effectiveQueueKey === botId ? getActiveAiRunCount(botId) : 0;
  return Math.max(localActive, activeRunnerCount) >= maxConc;
}

function formatActivityWithQueue(current: string | null | undefined, queueLen: number): string | null {
  const base = (current ?? "").replace(QUEUE_ACTIVITY_SUFFIX_RE, "").trim();
  if (queueLen <= 0) return base || null;
  return base ? `${base}（排队 +${queueLen}）` : `排队等待执行（排队 +${queueLen}）`;
}

function updateBotQueueActivity(store: ThreePaceStore, botId: string): void {
  const queueLen = botTurnQueues.get(botId)?.length ?? 0;
  store.mutate("bot_queue_updated", (snap) => {
    const bot = snap.bots.find((b) => b.id === botId);
    if (!bot) return;
    bot.currentActivity = formatActivityWithQueue(bot.currentActivity, queueLen);
    if (queueLen > 0 && (!bot.turnPhase || bot.turnPhase === "idle")) {
      bot.turnPhase = "queued";
    } else if (queueLen === 0 && !bot.busy && bot.turnPhase === "queued") {
      bot.turnPhase = "idle";
    }
  });
}

function clearExternalBusyWatcher(botId: string): void {
  const unsub = externalBusyWatchers.get(botId);
  if (unsub) {
    unsub();
    externalBusyWatchers.delete(botId);
  }
}

function ensureExternalBusyWatcher(store: ThreePaceStore, botId: string): void {
  if (externalBusyWatchers.has(botId)) return;
  const unsub = store.subscribe((evt) => {
    const shouldCheck =
      (evt.type === "stream_done" && evt.botId === botId) ||
      evt.type === "snapshot_updated";
    if (!shouldCheck) return;
    if (isBotAtConcurrencyCapacity(store, botId)) return;
    clearExternalBusyWatcher(botId);
    void drainBotTurnQueue(store, botId);
  });
  externalBusyWatchers.set(botId, unsub);
}

async function drainBotTurnQueue(store: ThreePaceStore, queueKey: string, botIdForLimit?: string): Promise<void> {
  const limitBotId = botIdForLimit ?? queueKey;
  const maxConc = limitBotId === queueKey ? getBotMaxConcurrency(store, limitBotId) : 1;
  const queue = botTurnQueues.get(queueKey);
  if (!queue || queue.length === 0) {
    botTurnQueues.delete(queueKey);
    clearExternalBusyWatcher(queueKey);
    return;
  }

  while (getActiveBotTurnCount(queueKey) < maxConc && queue.length > 0) {
    const nextTask = queue.shift()!;
    if (queue.length === 0) {
      botTurnQueues.delete(queueKey);
    }
    const nextCount = getActiveBotTurnCount(queueKey) + 1;
    activeBotTurnCounts.set(queueKey, nextCount);

    void (async () => {
      try {
        await nextTask();
      } catch {
        // Individual task failures must not stall subsequent FIFO turns
      } finally {
        const after = Math.max(0, getActiveBotTurnCount(queueKey) - 1);
        if (after === 0) {
          activeBotTurnCounts.delete(queueKey);
        } else {
          activeBotTurnCounts.set(queueKey, after);
        }
        const remaining = botTurnQueues.get(queueKey);
        if (remaining && remaining.length > 0) {
          if (limitBotId === queueKey) {
            updateBotQueueActivity(store, queueKey);
          }
          void drainBotTurnQueue(store, queueKey, limitBotId);
        } else {
          botTurnQueues.delete(queueKey);
          clearExternalBusyWatcher(queueKey);
        }
      }
    })();
  }
}

function isPrimaryAssistantBot(store: ThreePaceStore, botId: string): boolean {
  const assistantId = store.getSnapshotReadOnly().me.assistantBotId;
  return Boolean(assistantId && botId === assistantId);
}

export function enqueueBotTurn(
  store: ThreePaceStore,
  botId: string,
  threadId: string,
  task: () => Promise<void>,
  options?: {
    bypassStoreBusyCheck?: boolean;
    queueKey?: string;
    coalesceFollowup?: {
      promptText?: string;
      userMsg: Message;
      run: (mergedPrompt: string | undefined, latestUserMsg: Message) => Promise<void>;
    };
  },
): { queued: boolean; queueLength: number } {
  // Personal Assistant runs with unlimited concurrency across all threads and follow-ups
  if (!options?.queueKey && isPrimaryAssistantBot(store, botId)) {
    void Promise.resolve()
      .then(() => task())
      .catch(() => {
        // Isolate concurrent assistant turn failures
      });
    return { queued: false, queueLength: 0 };
  }

  const effectiveQueueKey = options?.queueKey ?? botId;
  const isLocallyActive = getActiveBotTurnCount(effectiveQueueKey) > 0;
  const isBusy = isBotAtConcurrencyCapacity(store, botId, options);

  let queue = botTurnQueues.get(effectiveQueueKey);
  if (!queue) {
    queue = [];
    botTurnQueues.set(effectiveQueueKey, queue);
  }

  if (isBusy && options?.coalesceFollowup) {
    const cf = options.coalesceFollowup;
    const rawPrompt = (cf.promptText ?? cf.userMsg.text ?? "").trim();
    // Coalesce multiple queued follow-up messages for the same (threadId, botId) into 1 single merged turn
    for (const existingTask of queue) {
      const state = queuedCoalesceMap.get(existingTask);
      if (state && state.threadId === threadId && state.botId === botId) {
        if (rawPrompt && state.prompts[state.prompts.length - 1] !== rawPrompt) {
          state.prompts.push(rawPrompt);
        }
        state.latestUserMsg = cf.userMsg;
        state.runFactory = cf.run;
        if (cf.promptText !== undefined) {
          state.hasExplicitPrompt = true;
        }
        if (effectiveQueueKey === botId) {
          updateBotQueueActivity(store, botId);
          if (!isLocallyActive) {
            ensureExternalBusyWatcher(store, botId);
          }
        }
        return { queued: true, queueLength: queue.length };
      }
    }

    const state: QueuedFollowupCoalesceState = {
      threadId,
      botId,
      prompts: rawPrompt ? [rawPrompt] : [],
      hasExplicitPrompt: cf.promptText !== undefined,
      latestUserMsg: cf.userMsg,
      runFactory: cf.run,
    };
    const coalescedTask = async () => {
      const mergedPrompt =
        state.prompts.length > 1
          ? `[合并多条连续追问 · 共 ${state.prompts.length} 条]\n${state.prompts
              .map((p, idx) => `(${idx + 1}) ${p}`)
              .join("\n\n")}`
          : state.hasExplicitPrompt
            ? state.prompts[0]
            : undefined;
      await state.runFactory(mergedPrompt, state.latestUserMsg);
    };
    queuedCoalesceMap.set(coalescedTask, state);
    queuedTurnThreadMap.set(coalescedTask, threadId);
    queue.push(coalescedTask);

    if (effectiveQueueKey === botId) {
      updateBotQueueActivity(store, botId);
      if (!isLocallyActive) {
        ensureExternalBusyWatcher(store, botId);
      }
    }
    return { queued: true, queueLength: queue.length };
  }

  queuedTurnThreadMap.set(task, threadId);
  queue.push(task);

  if (isBusy) {
    if (effectiveQueueKey === botId) {
      updateBotQueueActivity(store, botId);
      if (!isLocallyActive) {
        ensureExternalBusyWatcher(store, botId);
      }
    }
    return { queued: true, queueLength: queue.length };
  }

  void drainBotTurnQueue(store, effectiveQueueKey, botId);
  return { queued: false, queueLength: botTurnQueues.get(effectiveQueueKey)?.length ?? 0 };
}

export function getBotTurnQueueLength(botId: string): number {
  return botTurnQueues.get(botId)?.length ?? 0;
}

export function clearBotTurnQueue(
  store: ThreePaceStore,
  opts?: { botId?: string; threadId?: string },
): number {
  let cleared = 0;
  const affectedBotIds: string[] = [];

  for (const [botId, queue] of Array.from(botTurnQueues.entries())) {
    if (opts?.botId && botId !== opts.botId) continue;
    if (opts?.threadId) {
      const kept = queue.filter((fn) => queuedTurnThreadMap.get(fn) !== opts.threadId);
      const removed = queue.length - kept.length;
      if (removed > 0) {
        cleared += removed;
        affectedBotIds.push(botId);
        if (kept.length > 0) {
          botTurnQueues.set(botId, kept);
        } else {
          botTurnQueues.delete(botId);
          clearExternalBusyWatcher(botId);
        }
      }
    } else {
      cleared += queue.length;
      affectedBotIds.push(botId);
      botTurnQueues.delete(botId);
      clearExternalBusyWatcher(botId);
    }
  }

  for (const botId of affectedBotIds) {
    updateBotQueueActivity(store, botId);
  }
  return cleared;
}

export function stopThreadAndClearQueues(
  store: ThreePaceStore,
  threadId: string,
  botId?: string,
): { ok: boolean; stopped: boolean; clearedQueued: number } {
  const clearedQueued = clearBotTurnQueue(store, { threadId, botId });
  const stoppedRes = stopThreadAiRun(store, threadId, botId);
  return {
    ok: stoppedRes.ok,
    stopped: stoppedRes.stopped || clearedQueued > 0,
    clearedQueued,
  };
}

const KERNEL_TRACKED_TURN_STATES = new Set<string>([
  "queued",
  "running",
  "waiting_approval",
  "interrupted",
]);

/**
 * Reconcile zombie busy/thinking bots and interrupted in-flight runs left over
 * from a previous server restart. Recent interrupted turns (within 15 minutes)
 * are automatically re-woken after a short boot settle delay; older ones are
 * cleanly finalized so no bot ever remains permanently stuck in "thinking".
 */
export function recoverInterruptedRunsOnStartup(store: ThreePaceStore): {
  resetBots: number;
  requeued: Array<{ threadId: string; botId: string; messageId: string }>;
} {
  const now = Date.now();
  const RECENT_WINDOW_MS = 15 * 60 * 1000;
  let resetBots = 0;
  const toRewake: Array<{ threadId: string; botId: string; messageId: string }> = [];
  const seenKeys = new Set<string>();
  const managedWorkflows = store.peekInterruptedWorkflowsToResume();
  const managedMessageIds = new Set(
    managedWorkflows.map((it) => it.messageId).filter((id): id is string => Boolean(id)),
  );
  const managedThreadBotKeys = new Set(
    managedWorkflows.map((it) => `${it.threadId}::${it.botId}`),
  );
  const kernelBridge = getActiveKernelBridge(store);
  const persistedKernelTurnsByThread = new Map<string, KernelTurnRun[]>();
  if (kernelBridge && !kernelBridge.kernel.turnStore.ready) {
    const rawTurns = store.getKv<unknown>(KERNEL_TURNS_KV_KEY);
    if (Array.isArray(rawTurns)) {
      for (const item of rawTurns) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Partial<KernelTurnRun>;
        if (typeof rec.id !== "string" || typeof rec.threadId !== "string" || typeof rec.state !== "string") {
          continue;
        }
        const list = persistedKernelTurnsByThread.get(rec.threadId) ?? [];
        list.push(item as KernelTurnRun);
        persistedKernelTurnsByThread.set(rec.threadId, list);
      }
    }
  }
  const getKernelTurnsForThread = (threadId: string): readonly KernelTurnRun[] => {
    if (!kernelBridge) return [];
    if (kernelBridge.kernel.turnStore.ready) {
      return kernelBridge.kernel.turnStore.listByThread(threadId);
    }
    return persistedKernelTurnsByThread.get(threadId) ?? [];
  };
  const isKernelTrackedTaskLine = (tl: TaskLineItem): boolean => {
    if (!kernelBridge) return false;
    if (kernelBridge.isBotLiveInThread(tl.leadBotId, tl.threadId)) return true;
    const turns = getKernelTurnsForThread(tl.threadId);
    for (const turn of turns) {
      if (turn.id === tl.id || turn.rootTurnId === tl.id) return true;
      if (tl.cardMessageId && (turn.replyMessageId === tl.cardMessageId || turn.id === tl.cardMessageId)) {
        return true;
      }
      if (
        KERNEL_TRACKED_TURN_STATES.has(turn.state) &&
        (turn.botId === tl.leadBotId || turn.initiatorBotId === tl.leadBotId)
      ) {
        return true;
      }
    }
    return false;
  };
  const isKernelTrackedMessage = (threadId: string, messageId: string): boolean => {
    if (!kernelBridge || !messageId) return false;
    const turns = getKernelTurnsForThread(threadId);
    for (const turn of turns) {
      if (turn.replyMessageId === messageId || turn.id === messageId) return true;
    }
    return false;
  };
  const isKernelTrackedTrigger = (threadId: string, botId: string, triggerMessageId: string): boolean => {
    if (!kernelBridge || !triggerMessageId) return false;
    const turns = getKernelTurnsForThread(threadId);
    for (const turn of turns) {
      if (
        turn.triggerMessageId === triggerMessageId &&
        (turn.botId === botId || turn.initiatorBotId === botId)
      ) {
        return true;
      }
    }
    return false;
  };

  store.mutate("startup_reconcile_runs", (snap) => {
    for (const bot of snap.bots) {
      if (
        kernelBridge &&
        (kernelBridge.kernel.liveTurns.isBotBusy(bot.id) ||
          (bot.activeThreadId && kernelBridge.isBotLiveInThread(bot.id, bot.activeThreadId)))
      ) {
        continue;
      }
      if (bot.busy || (bot.turnPhase && bot.turnPhase !== "idle")) {
        bot.busy = false;
        bot.turnPhase = "idle";
        bot.activeThreadId = null;
        bot.activeSurface = null;
        bot.currentActivity = null;
        resetBots += 1;
      }
    }

    for (const tl of snap.taskLines) {
      if (tl.status !== "running") continue;
      // Interrupted workflows queued for bootResumeTimer MUST NOT be marked failed or have their card message spliced!
      if (
        (tl.cardMessageId && managedMessageIds.has(tl.cardMessageId)) ||
        managedThreadBotKeys.has(`${tl.threadId}::${tl.leadBotId}`)
      ) {
        continue;
      }
      // Workflow-net task lines are resumed cleanly by workflow-net runtime; never flash them to failed/blocked on restart
      if (tl.id.startsWith("tl_wf_")) {
        continue;
      }
      // Loops with persisted state are resumed cleanly by resumeInterruptedLoopsOnStartup()
      if (
        tl.liveTaskCard?.loopState &&
        (tl.liveTaskCard.loopState.status === "running" ||
          tl.liveTaskCard.loopState.interruptedByRestart === true)
      ) {
        continue;
      }
      // Kernel-tracked or kernel-reconciled turns are owned by @3pace/kernel; never mark failed, splice bubbles, or replay.
      if (isKernelTrackedTaskLine(tl)) {
        continue;
      }
      const msgs = snap.messagesByThread[tl.threadId] ?? [];
      const trailingEmptyIdx = (() => {
        const exactIdx = tl.cardMessageId
          ? msgs.findIndex((m) => m && m.id === tl.cardMessageId)
          : msgs.findIndex((m) => m && (m as Message & { taskLineId?: string }).taskLineId === tl.id);
        if (exactIdx < 0) return -1;
        const target = msgs[exactIdx];
        if (!target || !isEmptyGhostBotMessage(target)) return -1;
        if (isKernelTrackedMessage(tl.threadId, target.id)) return -1;
        return exactIdx;
      })();

      const isRecent = now - (tl.updatedAt || tl.createdAt || 0) <= RECENT_WINDOW_MS;
      let triggeringUserMsg: Message | undefined;
      if (isRecent) {
        const searchFrom = trailingEmptyIdx >= 0 ? trailingEmptyIdx - 1 : msgs.length - 1;
        for (let i = searchFrom; i >= Math.max(0, searchFrom - 6); i -= 1) {
          const cand = msgs[i];
          if (cand && cand.role === "user" && cand.text.trim()) {
            triggeringUserMsg = cand;
            break;
          }
        }
      }

      tl.status = "failed";
      tl.completedAt = now;
      tl.updatedAt = now;
      for (const st of tl.steps) {
        if (st.status === "running") st.status = "blocked";
      }

      if (
        triggeringUserMsg &&
        trailingEmptyIdx >= 0 &&
        !isKernelTrackedTrigger(tl.threadId, tl.leadBotId, triggeringUserMsg.id)
      ) {
        // Remove the empty orphaned placeholder so re-wake creates a clean fresh reply
        msgs.splice(trailingEmptyIdx, 1);
        const dedupKey = `${tl.threadId}::${tl.leadBotId}::${triggeringUserMsg.id}`;
        if (!seenKeys.has(dedupKey)) {
          seenKeys.add(dedupKey);
          toRewake.push({
            threadId: tl.threadId,
            botId: tl.leadBotId,
            messageId: triggeringUserMsg.id,
          });
        }
      } else if (trailingEmptyIdx >= 0) {
        msgs[trailingEmptyIdx]!.text = "（服务重启导致本次生成中断）";
      }
    }
  });

  if (toRewake.length > 0 && !process.env.VITEST && process.env.NODE_ENV !== "test") {
    const timer = setTimeout(() => {
      for (const item of toRewake) {
        try {
          pickMessageForBot(store, item.threadId, item.messageId, item.botId);
        } catch {
          // ignore recovery failures
        }
      }
    }, 1500);
    timer.unref?.();
  }

  return { resetBots, requeued: toRewake };
}

function isEmptyGhostBotMessage(msg: Message): boolean {
  return (
    msg.role === "bot" &&
    !(msg.text || "").trim() &&
    !msg.liveTaskCard &&
    !(msg.attachments && msg.attachments.length > 0) &&
    !msg.actionCard &&
    !msg.blindResult &&
    !msg.skillShare &&
    !msg.interviewSession
  );
}

function isPlainTextBotMessage(msg: Message): boolean {
  return (
    msg.role === "bot" &&
    Boolean((msg.text || "").trim()) &&
    !msg.liveTaskCard &&
    !(msg.attachments && msg.attachments.length > 0) &&
    !msg.actionCard &&
    !msg.blindResult &&
    !msg.skillShare &&
    !msg.interviewSession
  );
}

function isDuplicateOfPrecedingBotMessage(msgs: readonly Message[], idx: number): boolean {
  if (idx <= 0) return false;
  const cur = msgs[idx];
  if (!cur || !cur.senderBotId || !isPlainTextBotMessage(cur)) return false;
  const normText = (cur.text || "").trim();
  const curAt = cur.createdAt ?? Date.now();
  // Find immediately preceding visible message (skip internal bot comms / hidden dispatches)
  for (let i = idx - 1; i >= 0; i -= 1) {
    const prev = msgs[i];
    if (!prev) continue;
    const flags = prev as Message & { hiddenDispatch?: boolean; internalBotComm?: boolean };
    if (prev.visibility === "internal" || flags.hiddenDispatch === true || flags.internalBotComm === true) continue;
    if (prev.role !== "bot" || prev.senderBotId !== cur.senderBotId) return false;
    const prevAt = prev.createdAt ?? 0;
    if (Math.abs(curAt - prevAt) > 15_000) return false;
    return (prev.text || "").trim() === normText;
  }
  return false;
}

function finalizeCompletedBotTurn(
  store: ThreePaceStore,
  opts: {
    threadId: string;
    botId: string;
    botMessageId?: string | null;
    checkDuplicate?: boolean;
  },
): { removed: boolean } {
  const snapNow = store.getSnapshotReadOnly();
  const msgs = snapNow.messagesByThread[opts.threadId] ?? [];
  const msgIdx = opts.botMessageId ? msgs.findIndex((m) => m.id === opts.botMessageId) : -1;
  const targetMsg = msgIdx >= 0 ? msgs[msgIdx] : undefined;

  const shouldRemoveGhost = Boolean(targetMsg && isEmptyGhostBotMessage(targetMsg));
  const shouldRemoveDup = Boolean(
    !shouldRemoveGhost &&
      opts.checkDuplicate !== false &&
      targetMsg &&
      isDuplicateOfPrecedingBotMessage(msgs, msgIdx),
  );

  const groupForSanitize = snapNow.groups.find((g) => g.threadId === opts.threadId);
  const sanitizedGroupText =
    !shouldRemoveGhost &&
    !shouldRemoveDup &&
    targetMsg &&
    targetMsg.role === "bot" &&
    groupForSanitize &&
    targetMsg.text.includes("@")
      ? sanitizeGroupNonMemberMentions(snapNow, groupForSanitize, targetMsg.text)
      : null;
  const shouldSanitizeMentions = Boolean(
    sanitizedGroupText !== null && targetMsg && sanitizedGroupText !== targetMsg.text,
  );

  const botNow = snapNow.bots.find((b) => b.id === opts.botId);
  const hasQueued = (botTurnQueues.get(opts.botId)?.length ?? 0) > 0;
  const hasOtherActiveRun = isThreadAiRunActive(undefined, opts.botId);
  const shouldResetBot = Boolean(
    !hasOtherActiveRun &&
      !hasQueued &&
      botNow &&
      (botNow.busy || (botNow.turnPhase && botNow.turnPhase !== "idle")),
  );

  if (!shouldRemoveGhost && !shouldRemoveDup && !shouldResetBot && !shouldSanitizeMentions) {
    return { removed: false };
  }

  let removedMessageId: string | null = null;
  store.mutate("bot_turn_post_cleanup", (draft, helpers) => {
    if ((shouldRemoveGhost || shouldRemoveDup) && opts.botMessageId) {
      const list = draft.messagesByThread[opts.threadId];
      if (list) {
        const idx = list.findIndex((m) => m.id === opts.botMessageId);
        const msg = idx >= 0 ? list[idx] : undefined;
        if (
          msg &&
          (isEmptyGhostBotMessage(msg) ||
            (opts.checkDuplicate !== false && isDuplicateOfPrecedingBotMessage(list, idx)))
        ) {
          list.splice(idx, 1);
          removedMessageId = opts.botMessageId;
        }
      }
    } else if (shouldSanitizeMentions && opts.botMessageId && sanitizedGroupText !== null) {
      const list = draft.messagesByThread[opts.threadId];
      const msg = list?.find((m) => m.id === opts.botMessageId);
      if (msg && msg.text !== sanitizedGroupText) {
        msg.text = sanitizedGroupText;
        helpers.emitMessage(msg);
        const th = draft.threads.find((t) => t.id === opts.threadId);
        if (th && list && list[list.length - 1]?.id === msg.id) {
          th.lastMessagePreview = sanitizedGroupText.slice(0, 120);
        }
      }
    }
    if (shouldResetBot && !isThreadAiRunActive(undefined, opts.botId)) {
      const bot = draft.bots.find((b) => b.id === opts.botId);
      if (bot) {
        bot.busy = false;
        bot.turnPhase = "idle";
        bot.activeThreadId = null;
        bot.activeSurface = null;
        bot.currentActivity = null;
      }
    }
  });

  if (removedMessageId) {
    store.broadcast({
      type: "message_deleted",
      threadId: opts.threadId,
      messageId: removedMessageId,
      at: Date.now(),
    });
  }
  return { removed: Boolean(removedMessageId) };
}

function runQueuedBotAiTurn(
  store: ThreePaceStore,
  params: Parameters<typeof startThreadAiRun>[1],
  onStarted?: (placeholder: Message) => void,
): Promise<void> {
  return new Promise<void>((resolve) => {
    let settled = false;
    let turnCompleteCalled = false;
    let placeholderId: string | null = null;
    let unsubscribe: (() => void) | null = null;
    let streamDoneFallbackTimer: ReturnType<typeof setTimeout> | null = null;

    const finish = () => {
      if (settled) return;
      settled = true;
      if (streamDoneFallbackTimer) {
        clearTimeout(streamDoneFallbackTimer);
        streamDoneFallbackTimer = null;
      }
      unsubscribe?.();
      unsubscribe = null;
      try {
        finalizeCompletedBotTurn(store, {
          threadId: params.threadId,
          botId: params.bot.id,
          botMessageId: placeholderId,
          checkDuplicate: true,
        });
      } catch {
        // non-fatal post-turn cleanup
      }
      resolve();
    };

    unsubscribe = store.subscribe((evt) => {
      if (evt.type === "stream_done" && placeholderId && evt.messageId === placeholderId) {
        // Defer settlement slightly so onTurnComplete (and any handoffs it schedules) runs first;
        // acts only as a safety fallback if stream_done was emitted without onTurnComplete.
        if (!turnCompleteCalled && !settled && !streamDoneFallbackTimer) {
          streamDoneFallbackTimer = setTimeout(() => {
            streamDoneFallbackTimer = null;
            if (!turnCompleteCalled) finish();
          }, 25);
          streamDoneFallbackTimer.unref?.();
        }
      }
    });

    try {
      const origOnTurnComplete = params.onTurnComplete;
      const placeholder = startThreadAiRun(store, {
        ...params,
        onTurnComplete: (info) => {
          turnCompleteCalled = true;
          if (streamDoneFallbackTimer) {
            clearTimeout(streamDoneFallbackTimer);
            streamDoneFallbackTimer = null;
          }
          try {
            const cleanup = finalizeCompletedBotTurn(store, {
              threadId: info.threadId,
              botId: info.bot.id,
              botMessageId: info.botMessageId ?? placeholderId,
              checkDuplicate: true,
            });
            if (!cleanup.removed) {
              pushCompletedBotMessageToP2p(store, info);
            }
            origOnTurnComplete?.(info);
          } finally {
            finish();
          }
        },
      });
      placeholderId = placeholder.id;
      onStarted?.(placeholder);
      if ((botTurnQueues.get(params.bot.id)?.length ?? 0) > 0) {
        updateBotQueueActivity(store, params.bot.id);
      }
    } catch {
      finish();
    }
  });
}

registerAssignmentTurnScheduler((store, params) => {
  if (params.sessionRole === "front") {
    // Front-Desk consultation: bypass worker queue so it never blocks or waits behind busy worker
    startThreadAiRun(store, {
      threadId: params.threadId,
      bot: params.bot,
      userMsg: params.userMsg,
      promptText: params.promptText,
      isGroup: params.isGroup,
      allowConcurrentInThread: true,
      sessionRole: "front",
      deliveryKind: "ack",
      readOnly: params.readOnly ?? true,
      taskLineId: params.taskLineId,
      omitReplyTo: params.omitReplyTo,
      isWorkflowDeliveryTurn: params.isWorkflowDeliveryTurn,
      blindResult: params.blindResult,
      customRunner: params.customRunner,
      onTurnComplete: params.onTurnComplete
        ? (info) =>
            params.onTurnComplete?.({
              threadId: info.threadId,
              bot: info.bot,
              finalText: info.finalText,
              botMessageId: info.botMessageId,
              aborted: info.aborted,
            })
        : undefined,
    });
    return;
  }
  enqueueBotTurn(
    store,
    params.bot.id,
    params.threadId,
    () =>
      runQueuedBotAiTurn(store, {
        threadId: params.threadId,
        bot: params.bot,
        userMsg: params.userMsg,
        promptText: params.promptText,
        isGroup: params.isGroup,
        allowConcurrentInThread: params.allowConcurrentInThread ?? true,
        sessionRole: params.sessionRole ?? "worker",
        readOnly: params.readOnly,
        taskLineId: params.taskLineId,
        omitReplyTo: params.omitReplyTo,
        isWorkflowDeliveryTurn: params.isWorkflowDeliveryTurn,
        blindResult: params.blindResult,
        customRunner: params.customRunner,
        onTurnComplete: params.onTurnComplete
          ? (info) =>
              params.onTurnComplete?.({
                threadId: info.threadId,
                bot: info.bot,
                finalText: info.finalText,
                botMessageId: info.botMessageId,
                aborted: info.aborted,
              })
          : undefined,
      }),
    params.isWorkflowDeliveryTurn ? { bypassStoreBusyCheck: true } : undefined,
  );
});

registerWakeupDispatcher((store, wakeup, triggerSummary) => {
  const snap = store.getSnapshot();
  const bot = snap.bots.find((b) => b.id === wakeup.subscriberBotId);
  const thread = snap.threads.find((t) => t.id === wakeup.threadId);
  if (!bot || !thread || bot.isRemoteFriendBot === true) return;
  const prompt = [
    `[事件驱动唤醒触发 · ${wakeup.triggerKind}]`,
    `触发摘要：${triggerSummary}`,
    "",
    "[预设指令]",
    wakeup.instruction,
  ].join("\n");

  if (process.env.THREE_PACE_TEST_MODE === "1") {
    store.mutate("wakeup_bot_dispatched_test", (draft, helpers) => {
      const targetThread = draft.threads.find((t) => t.id === wakeup.threadId);
      const replyMsg: Message = {
        id: makeId("msg"),
        threadId: wakeup.threadId,
        role: "bot",
        senderBotId: bot.id,
        senderName: bot.name,
        kind: "text",
        text: `${bot.name} 已被唤醒（${wakeup.triggerKind}）：${wakeup.instruction}`,
        createdAt: Date.now(),
      };
      (draft.messagesByThread[wakeup.threadId] ??= []).push(replyMsg);
      if (targetThread) {
        targetThread.lastMessagePreview = replyMsg.text.slice(0, 120);
        targetThread.lastMessageAt = replyMsg.createdAt;
      }
      helpers.emitMessage(replyMsg);
    });
    return;
  }

  const isGroup = thread.kind === "group";
  // Never interrupt or steer an already-busy bot with a scheduled/event wakeup;
  // skipping when the bot is actively running prevents timer-wakeup self-interrupt loops.
  if (bot.busy || isThreadAiRunActive(wakeup.threadId, bot.id)) {
    return;
  }
  const syntheticTriggerMsg: Message = {
    id: makeId("msg"),
    threadId: wakeup.threadId,
    role: "system",
    senderName: "事件唤醒引擎",
    kind: "text",
    text: prompt,
    createdAt: Date.now(),
  };
  // Type-2 in-task wakeup reuse: inherit parent workflow's cardMessageId & taskLineId so zero extra bubbles are spawned
  const wakeupCardMessageId =
    typeof wakeup.cardMessageId === "string" && wakeup.cardMessageId.trim()
      ? wakeup.cardMessageId.trim()
      : null;
  const wakeupParentCardMsg = wakeupCardMessageId
    ? (snap.messagesByThread[wakeup.threadId] ?? []).find((m) => m.id === wakeupCardMessageId)
    : undefined;
  const wakeupParentTaskLineId =
    wakeupParentCardMsg?.liveTaskCard?.taskLineId ??
    (wakeupCardMessageId
      ? (snap.taskLines ?? []).find((t) => t.cardMessageId === wakeupCardMessageId)?.id ?? null
      : null);

  enqueueBotTurn(store, bot.id, wakeup.threadId, () =>
    runQueuedBotAiTurn(store, {
      threadId: wakeup.threadId,
      bot,
      userMsg: syntheticTriggerMsg,
      promptText: prompt,
      isGroup,
      allowConcurrentInThread: isGroup,
      omitReplyTo: true,
      ...(wakeupCardMessageId ? { reuseCardMessageId: wakeupCardMessageId } : {}),
      ...(wakeupParentTaskLineId ? { taskLineId: wakeupParentTaskLineId } : {}),
      onTurnComplete: (info: TurnCompleteInfo) => {
        handleBotTurnCompleteHandoff(store, info, {
          handoffDepth: 0,
          visitedBotIds: new Set([bot.id]),
          senderUserId: snap.me.id,
          isDispatchMode: false,
          dispatchStrategy: "auto",
          leadBotId: bot.id,
          ...(wakeupParentTaskLineId ? { parentTaskLineId: wakeupParentTaskLineId } : {}),
        });
      },
    }),
  );
});

registerLoopRoundDispatcher((store, input) => {
  const snap = store.getSnapshot();
  const bot = snap.bots.find((b) => b.id === input.botId);
  const thread = snap.threads.find((t) => t.id === input.threadId);
  if (!bot || !thread || bot.isRemoteFriendBot === true) return;
  if (process.env.THREE_PACE_TEST_MODE === "1") return;
  const isGroup = thread.kind === "group";
  const syntheticUserMsg: Message = {
    id: makeId("msg"),
    threadId: input.threadId,
    role: "system",
    senderName: "持续循环引擎",
    kind: "text",
    text: input.promptText,
    createdAt: Date.now(),
  };
  const loopCardMessageId = input.taskLineId
    ? (snap.taskLines ?? []).find((t) => t.id === input.taskLineId)?.cardMessageId ?? null
    : null;
  enqueueBotTurn(store, bot.id, input.threadId, () =>
    runQueuedBotAiTurn(store, {
      threadId: input.threadId,
      bot,
      userMsg: syntheticUserMsg,
      promptText: input.promptText,
      isGroup,
      allowConcurrentInThread: isGroup,
      taskLineId: input.taskLineId,
      ...(loopCardMessageId ? { reuseCardMessageId: loopCardMessageId } : {}),
      omitReplyTo: true,
      onTurnComplete: (info: TurnCompleteInfo) => {
        handleBotTurnCompleteHandoff(store, info, {
          handoffDepth: 0,
          visitedBotIds: new Set([bot.id]),
          senderUserId: snap.me.id,
          isDispatchMode: false,
          dispatchStrategy: "auto",
          leadBotId: bot.id,
          parentTaskLineId: input.taskLineId,
        });
      },
    }),
  );
});

const GREENLIGHT_CAVEAT_ZH_RE =
  /(?:但是|不过|但|还有|另外|顺便|顺带|再加|再改|再看|再查|还要|需要改|需要看|先讨论|讨论一下|聊一下|先别|别动手|别改|先不|暂缓|等等|稍等|如果|除非|怎么处理|好不好|行不行|能不能|可以吗|吗$|呢$)/u;

const GREENLIGHT_CAVEAT_EN_RE =
  /\b(?:but|however|also|except|wait|hold\s+on|don'?t|do\s+not|not\s+yet|unless|before|what\s+about|how\s+about|maybe|question|discuss)\b/i;

const GREENLIGHT_EXACT_RE = new RegExp(
  "^(?:(?:好的|好|行|嗯|ok|okay|yes|yep|yeah|sure|lgtm|没问题|方案没问题|方案不错|同意|确认)[,，、\\s]+)?" +
    "(?:" +
    "开工(?:吧|了|啦)?|" +
    "开始干(?:吧|活|活吧)?|" +
    "去改(?:吧)?|" +
    "动手(?:吧)?|" +
    "按这个(?:做|改|来|执行|实现|办)(?:吧)?|" +
    "照这个(?:做|改|来|执行|实现|办)(?:吧)?|" +
    "按(?:已确认的)?方案(?:开工|执行|开工执行|做|改|来|实现)(?:吧)?|" +
    "直接(?:改|做|写|执行|实现|开工|动手)(?:吧)?|" +
    "确认(?:开工|执行|动手|开始)(?:吧)?|" +
    "批准(?:执行|开工|改动|修改)(?:吧)?|" +
    "可以(?:开始|开工|动手|改|做|执行)(?:了|吧)?|" +
    "开始(?:实现|编码|写代码|改动|修改|执行)(?:吧)?|" +
    "go\\s+ahead(?:\\s+and\\s+(?:do\\s+it|implement(?:\\s+it)?|build(?:\\s+it)?|code(?:\\s+it)?|make\\s+the\\s+changes?))?|" +
    "start\\s+(?:coding|implementing|building|working)|" +
    "proceed(?:\\s+with\\s+(?:the\\s+)?(?:plan|implementation|changes?))?|" +
    "let'?s\\s+(?:build|code|implement|do|ship)\\s+it|" +
    "ship\\s+it|" +
    "approved?,?\\s+(?:go\\s+ahead|proceed|start\\s+coding)|" +
    "make\\s+the\\s+changes?|" +
    "implement\\s+(?:it|this|the\\s+plan)" +
    ")$",
  "iu",
);

/**
 * Pure predicate for 「获准再动手」 mode: returns true ONLY when the user's message is a
 * clear, unambiguous execution go-ahead without unresolved follow-up modifications,
 * conditions, caveats, or questions.
 */
export function isExplicitExecutionGreenlight(text: string): boolean {
  const raw = String(text ?? "").trim();
  if (!raw) return false;
  if (/[?？]/.test(raw)) return false;
  // Strip optional leading @BotName mentions (one or more)
  const withoutMentions = raw.replace(/^(?:@[\w\u4e00-\u9fa5.-]+\s+)+/u, "").trim();
  if (!withoutMentions || withoutMentions.length > 64) return false;
  // Strip minor trailing non-question punctuation
  const normalized = withoutMentions.replace(/[!！。.~～…\s]+$/u, "").trim();
  if (!normalized) return false;
  if (GREENLIGHT_CAVEAT_ZH_RE.test(normalized) || GREENLIGHT_CAVEAT_EN_RE.test(normalized)) {
    return false;
  }
  return GREENLIGHT_EXACT_RE.test(normalized);
}

const THREAD_DISCUSSION_KV_KEY = "thread_discussion_states";

function getThreadKvDiscussionState(store: ThreePaceStore, threadId: string): DiscussionChannelState | null {
  const map = store.getKv<Record<string, DiscussionChannelState>>(THREAD_DISCUSSION_KV_KEY);
  if (!map || typeof map !== "object") return null;
  const entry = map[threadId];
  return entry && typeof entry === "object" ? entry : null;
}

function setThreadKvDiscussionState(
  store: ThreePaceStore,
  threadId: string,
  state: DiscussionChannelState | null,
): void {
  const existing = store.getKv<Record<string, DiscussionChannelState>>(THREAD_DISCUSSION_KV_KEY);
  const next: Record<string, DiscussionChannelState> =
    existing && typeof existing === "object" ? { ...existing } : {};
  if (state) {
    next[threadId] = state;
  } else {
    delete next[threadId];
  }
  store.setKv(THREAD_DISCUSSION_KV_KEY, next);
}

export type ScopedDiscussionChannelState = DiscussionChannelState & {
  unlockedBotIds?: string[];
};

export function isBotGreenlightUnlocked(
  discussion: ScopedDiscussionChannelState | null | undefined,
  botId?: string,
): boolean {
  return isPolicyBotGreenlightUnlocked(discussion, botId);
}

export function unlockThreadOneShotGreenlight(
  store: ThreePaceStore,
  threadId: string,
  botId?: string,
): { ok: true; discussionState: ScopedDiscussionChannelState } | { ok: false; error: string } {
  const preSnap = store.getSnapshot();
  const thread = preSnap.threads.find((t) => t.id === threadId);
  if (!thread) {
    return { ok: false, error: `Thread not found: ${threadId}` };
  }
  const now = Date.now();
  const scopedBotId = typeof botId === "string" && botId.trim() ? botId.trim() : null;
  const existingGroup =
    thread.kind === "group"
      ? preSnap.groups.find((g) => g.id === thread.targetId || g.threadId === threadId)
      : undefined;

  if (existingGroup) {
    const nextState = store.mutate("thread_greenlight_unlocked", (snap) => {
      const grp = snap.groups.find((g) => g.id === existingGroup.id);
      const base = grp?.discussionState as ScopedDiscussionChannelState | null | undefined;
      const prevBotIds = Array.isArray(base?.unlockedBotIds) ? base.unlockedBotIds : [];
      const nextBotIds = scopedBotId
        ? Array.from(new Set([...prevBotIds, scopedBotId]))
        : prevBotIds;
      const updated: ScopedDiscussionChannelState = {
        ...(base ?? { style: "auto" }),
        enabled: true,
        style: base?.style ?? "auto",
        oneShotWriteUnlocked: true,
        unlockedAt: now,
        ...(nextBotIds.length > 0 ? { unlockedBotIds: nextBotIds } : {}),
      };
      if (grp) {
        grp.discussionState = updated;
        grp.updatedAt = now;
      }
      return updated;
    });
    return { ok: true, discussionState: nextState };
  }

  const baseKv = getThreadKvDiscussionState(store, threadId) as ScopedDiscussionChannelState | null;
  const prevKvBotIds = Array.isArray(baseKv?.unlockedBotIds) ? baseKv.unlockedBotIds : [];
  const nextKvBotIds = scopedBotId
    ? Array.from(new Set([...prevKvBotIds, scopedBotId]))
    : prevKvBotIds;
  const updatedKv: ScopedDiscussionChannelState = {
    ...(baseKv ?? { style: "auto" }),
    enabled: true,
    style: baseKv?.style ?? "auto",
    oneShotWriteUnlocked: true,
    unlockedAt: now,
    ...(nextKvBotIds.length > 0 ? { unlockedBotIds: nextKvBotIds } : {}),
  };
  setThreadKvDiscussionState(store, threadId, updatedKv);
  store.broadcast({ type: "snapshot_updated", reason: "thread_greenlight_unlocked", at: now });
  return { ok: true, discussionState: updatedKv };
}

export function relockThreadOneShotGreenlight(
  store: ThreePaceStore,
  threadId: string,
  botId?: string,
): ScopedDiscussionChannelState | null {
  const preSnap = store.getSnapshot();
  const thread = preSnap.threads.find((t) => t.id === threadId);
  const scopedBotId = typeof botId === "string" && botId.trim() ? botId.trim() : null;
  const existingGroup =
    thread?.kind === "group"
      ? preSnap.groups.find((g) => g.id === thread.targetId || g.threadId === threadId)
      : preSnap.groups.find((g) => g.threadId === threadId);

  if (existingGroup?.discussionState?.enabled) {
    const now = Date.now();
    return store.mutate("thread_greenlight_relocked", (snap) => {
      const grp = snap.groups.find((g) => g.id === existingGroup.id);
      if (!grp?.discussionState) return null;
      const prev = grp.discussionState as ScopedDiscussionChannelState;
      const prevBotIds = Array.isArray(prev.unlockedBotIds) ? prev.unlockedBotIds : [];
      const remainingBotIds = scopedBotId ? prevBotIds.filter((id) => id !== scopedBotId) : [];
      const stillUnlocked = remainingBotIds.length > 0;
      const next: ScopedDiscussionChannelState = {
        ...prev,
        enabled: true,
        oneShotWriteUnlocked: stillUnlocked,
        unlockedAt: stillUnlocked ? (prev.unlockedAt ?? now) : null,
        unlockedBotIds: remainingBotIds,
      };
      grp.discussionState = next;
      grp.updatedAt = now;
      return next;
    });
  }

  const kvState = getThreadKvDiscussionState(store, threadId) as ScopedDiscussionChannelState | null;
  if (kvState?.enabled) {
    const prevBotIds = Array.isArray(kvState.unlockedBotIds) ? kvState.unlockedBotIds : [];
    const remainingBotIds = scopedBotId ? prevBotIds.filter((id) => id !== scopedBotId) : [];
    const stillUnlocked = remainingBotIds.length > 0;
    const updatedKv: ScopedDiscussionChannelState = {
      ...kvState,
      enabled: true,
      oneShotWriteUnlocked: stillUnlocked,
      unlockedAt: stillUnlocked ? (kvState.unlockedAt ?? Date.now()) : null,
      unlockedBotIds: remainingBotIds,
    };
    setThreadKvDiscussionState(store, threadId, updatedKv);
    store.broadcast({ type: "snapshot_updated", reason: "thread_greenlight_relocked", at: Date.now() });
    return updatedKv;
  }
  return null;
}

export function detectWriteIntentInDiscussMode(text: string): boolean {
  return detectActionableBuildIntent(text);
}

export function buildDiscussionDirective(
  discussion: DiscussionChannelState,
  userText?: string,
): string {
  return buildTurnPolicyDirective(
    resolveTurnPolicy({
      permissionMode: "discuss",
      discussion,
      userText,
    }),
  );
}

function buildCoreRhythmDirective(
  rhythm: CoreWorkflowRhythm,
  designFirstOverride?: RhythmDesignFirst,
  kernelPolicy?: KernelTurnPolicy,
): string {
  const directives: string[] = [];
  if (rhythm.workMode === "solo") directives.push("工作模式：独立闭环完成当前任务（自己做）。");
  else if (rhythm.workMode === "dispatch") directives.push("工作模式：主责统筹拆解并组织任务派发协同（派单）。");
  else if (rhythm.workMode === "parallel") directives.push("工作模式：并行拆单委派，使用 `spawn_workers({ mode: 'parallel', ... })` 同时推进多个子任务。");
  else if (rhythm.workMode === "self_claim") directives.push("工作模式：自领任务池，先拆分 Tickets 再调用 `spawn_workers({ mode: 'self_claim', ... })`。");
  else if (rhythm.workMode === "blind") directives.push("工作模式：模型竞争盲评，调用 `spawn_workers({ mode: 'blind', ... })` 让多候选独立解题。");

  const effectiveSpecSplit = rhythm.workMode === "self_claim" ? "on" : rhythm.specSplit;
  const designFirst = normalizeDesignFirstMode({
    designFirst: designFirstOverride ?? rhythm.designFirst,
    specSplit: effectiveSpecSplit,
  });
  if (designFirst === "self_design") {
    directives.push(
      "先行设计（自主设计）：第 1 轮严格为只读设计轮，先对数据结构、归属权限、同步/边界条件、UI 清晰度与验证计划做自我推演并输出架构规格，严禁直接改代码；结束时调用 `commit_design_spec({ title, specMarkdown, autoWakeExecution: true })` 落盘规格书并自动唤醒第 2 轮进入编码实施。",
    );
  } else if (designFirst === "align_first") {
    directives.push(
      "先行设计（先对齐再做）：明确部分自主设计，最多通过 `start_interview_card` 抛出 ≤5 个关键决策题（附推荐默认值）与用户对齐，确认后再调用 `commit_design_spec` 落盘规格书并实施。",
    );
  } else if (designFirst === "auto") {
    directives.push(
      "先行设计（智能判断）：简单明确的小任务直接执行零开销；涉及多模块、架构调整、权限变更或大型 UI 改造的任务主动走先行设计流程。",
    );
  } else {
    directives.push("先行设计：已关闭，跳过前置设计直接推进。");
  }
  if (effectiveSpecSplit === "on") directives.push("拆单规范：先拆分为结构化 Tickets（明确范围与验收标准）再实施。");

  const allowPlanApproval = kernelPolicy ? kernelRequiresPlanApproval(kernelPolicy) : true;
  if (allowPlanApproval && (rhythm.approvalMode === "on" || rhythm.requirePlanApproval)) {
    directives.push("确认门禁：动手修改或派发前需暂停在 `awaiting_approval` 等待用户确认。");
  } else if (
    rhythm.approvalMode === "off" ||
    (!allowPlanApproval &&
      (rhythm.approvalMode === "on" ||
        rhythm.requirePlanApproval ||
        kernelPolicy?.autonomy === "full_auto"))
  ) {
    directives.push("确认门禁：免人工方案确认，直接执行。");
  }

  if (rhythm.execution === "direct") directives.push("执行策略：直接高效交付结果，避免冗余铺垫（直出）。");
  else if (rhythm.execution === "confirm_first") {
    if (allowPlanApproval) {
      directives.push("执行策略：动手修改前先列出简明变更方案等待用户确认。");
    } else {
      directives.push("执行策略：直接高效交付结果，避免冗余铺垫（直出）。");
    }
  }
  else if (rhythm.execution === "verify_on_edit") directives.push("执行策略：每次修改后立即验证局部编译与行为正确性。");
  else if (rhythm.execution === "tdd") directives.push("执行策略：严格执行测试先行，先写失败断言再最小实现转绿。");
  else if (rhythm.execution === "sdd") directives.push("执行策略：规格先行，先对齐接口契约与规范文档再实施编码。");

  const eff = rhythm.effortLevel ?? rhythm.defaultEffort;
  if (eff && eff !== "auto") directives.push(`思考投入度：${eff}。`);
  if (rhythm.dispatchStrategy === "parallel") directives.push("派单策略：拆分为互不阻塞的独立子任务并行推进。");
  else if (rhythm.dispatchStrategy === "pool") directives.push("派单策略：汇总进入任务池按成员专长自领推进。");
  else if (rhythm.dispatchStrategy === "arena") directives.push("派单策略：多候选独立作答供用户盲选对比。");

  if (rhythm.modelTier !== "auto") directives.push(`模型档位偏好：${rhythm.modelTier}。`);
  if (rhythm.verification === "none" || rhythm.verification === "off") directives.push("验收要求：快速交付，免额外独立审查环节。");
  else if (rhythm.verification === "basic_check" || rhythm.verification === "auto_check") directives.push("验收要求：交付前必须自动运行类型检查与相关测试自检闭环。");
  else if (rhythm.verification === "full_test") directives.push("验收要求：交付前必须运行完整测试套件与回归验收。");
  else if (rhythm.verification === "independent_review") directives.push("验收要求：交付前进行独立规格与代码边界审查。");

  if (rhythm.verifierModel && rhythm.verifierModel !== "auto" && rhythm.verifierModel !== "self" && rhythm.verifierModel !== "same_model") {
    directives.push(`独立验收模型：${rhythm.verifierModel}。`);
  }

  if (directives.length === 0) {
    directives.push("按任务复杂度全自动匹配最合适的执行与验证策略。");
  }
  return `[Core Workflow Rhythm · 工作流节奏：${rhythm.name}]\n${directives.map((d) => `- ${d}`).join("\n")}`;
}

/**
 * Formats active Thinking Modules strictly as thinking discipline / style buffs
 * (e.g., inspect before editing, align before coding, verify before claiming done).
 * Thinking Modules NEVER filter out or hide installed skills — all enabled workspace skills remain open.
 */
function buildThinkingDisciplineDirective(
  snap: AppBootstrapSnapshot,
  threadId: string,
  workflowSnapshot?: TurnWorkflowSnapshot,
): string {
  const thread = snap.threads.find((t) => t.id === threadId);
  const group = snap.groups.find(
    (g) => g.threadId === threadId || (thread?.kind === "group" && g.id === thread.targetId),
  );
  const rawPresetId =
    workflowSnapshot?.thinkingPresetId !== undefined
      ? workflowSnapshot.thinkingPresetId
      : group && group.thinkingPresetId !== undefined
        ? group.thinkingPresetId
        : snap.activeThinkingPresetId;
  const explicitDisabled =
    typeof rawPresetId === "string" &&
    (rawPresetId.trim() === "none" || rawPresetId.trim() === "preset_none");
  if (explicitDisabled) return "";

  const effectivePresetId =
    typeof rawPresetId === "string" && rawPresetId.trim()
      ? rawPresetId.trim()
      : (snap.thinkingPresets ?? []).some((p) => p.id === "preset_all_in")
        ? "preset_all_in"
        : null;
  const preset =
    workflowSnapshot?.thinkingPreset !== undefined
      ? workflowSnapshot.thinkingPreset
      : effectivePresetId
        ? (snap.thinkingPresets ?? []).find((p) => p.id === effectivePresetId)
        : undefined;
  if (!preset?.slotSkillMap) return "";

  const activeSlots = Object.entries(preset.slotSkillMap).filter(([, sid]) => Boolean(sid));
  if (activeSlots.length === 0) return "";

  const buffs: string[] = [];
  const slotText = activeSlots.map(([slot, sid]) => `${slot} ${sid ?? ""}`).join(" ").toLowerCase();
  if (/规划|架构|plan|design|brainstorm|构思|需求/.test(slotText)) {
    buffs.push("先对齐再动手：复杂改动先理清目标、边界与方案再落代码");
  }
  if (/排查|调试|debug/.test(slotText)) {
    buffs.push("先查证再修改：定位根因与证据后再动手修复，不盲猜补丁");
  }
  if (/测试|tdd|验证|验收|verif/.test(slotText)) {
    buffs.push("先验证再宣称完成：交付前用真实类型检查/测试/运行结果核验");
  }
  if (/审查|review|安全|audit/.test(slotText)) {
    buffs.push("交付前自审边界、回归风险与代码整洁度");
  }
  if (buffs.length === 0) {
    buffs.push("先查证再修改、先对齐再动手、先验证再宣称完成");
  }
  return [
    `[Thinking Discipline Buffs · 思考模块：${preset.name}]`,
    ...buffs.map((b) => `- ${b}`),
    "- 开放技能箱原则：思考模块仅强化思考深度与行事纪律，绝不限制或屏蔽任何已启用技能；工作区内所有已启用技能均对你开放按需调用。",
  ].join("\n");
}

function makeFallbackCardBot(snap: AppBootstrapSnapshot, card: ActionCardPayload): Bot {
  return {
    id: card.botId || "bot_system",
    name: card.botName || "系统助手",
    title: "工作区助手",
    ownerId: snap.me.id,
    ownerName: snap.me.name || "Owner",
    ownerDeviceName: snap.me.deviceName || "Mac",
    engine: "claude",
    model: "claude-opus-4-6",
    memoryGeneral: "",
    memoryOwnerPrivate: "",
    systemPrompt: "",
    callPolicy: {
      allowedCallers: ["*"],
      allowChatAndRead: true,
      allowDocAndSheetWrite: true,
      allowShellExecution: true,
      allowMiniAppWrite: true,
      allowBrowserControl: true,
      allowOsControl: true,
      exposeOwnerPrivateMemoryInGroups: false,
    },
    skillIds: [],
    busy: false,
    currentActivity: null,
    dmThreadId: `thr_${card.botId || "bot_system"}`,
    createdAt: Date.now(),
  };
}

export interface PostThreadExecOptions {
  /**
   * Server-derived principals that must all be allowed to read the message's context capsule (HTTP route: the
   * authenticated request identity + the claimed sender). Absent = internal caller: an existing server stamp on the
   * capsule is kept, else the sender / local owner.
   */
  capsuleReaders?: string[];
  customRunner?: (ctx: {
    bot: Bot;
    threadId: string;
    signal: AbortSignal;
    onDelta: (delta: string) => void;
    userPrompt: string;
    systemContext: string;
    dynamicContext?: string;
    readOnly?: boolean;
    autoApprove?: boolean;
    permissionMode?: TurnPermissionMode;
    sessionRole?: "worker" | "front";
    onSpawnPid?: (pid: number | null) => void;
  }) => Promise<string>;
}

interface HandoffChainContext {
  handoffDepth: number;
  visitedBotIds: Set<string>;
  senderUserId: string;
  contextCapsule?: FileContextCapsule | null;
  isDispatchMode: boolean;
  isWorkflowOrchestrated?: boolean;
  legacyWorkflowId?: string | null;
  legacyWorkflowStepIndex?: number;
  dispatchStrategy: CoreWorkflowRhythm["dispatchStrategy"];
  leadBotId: string;
  parentTaskLineId?: string | null;
  customRunner?: PostThreadExecOptions["customRunner"];
}

export interface P2pBotTurnStatusStep {
  id: string;
  title: string;
  status: "pending" | "running" | "done" | "blocked";
  assigneeName?: string;
}

export interface P2pBotTurnStatusToolCall {
  id: string;
  name: string;
  summary?: string;
  status: "running" | "done" | "error";
}

export interface P2pBotTurnStatusPayload {
  threadId: string;
  groupId?: string | null;
  botId: string;
  botName: string;
  turnPhase: BotTurnPhase;
  currentActivity?: string | null;
  busy: boolean;
  messageId?: string | null;
  partialText?: string | null;
  errorText?: string | null;
  steps?: P2pBotTurnStatusStep[];
  toolCalls?: P2pBotTurnStatusToolCall[];
  startedAt?: number;
  at: number;
}

export interface P2pRemoteWakeupPayload {
  threadId: string;
  groupId?: string | null;
  messageId: string;
  botId: string;
  botName: string;
  requestedBy: string;
  requestedByName?: string;
  greenlight?: boolean;
  targetOwnerNodeId?: string | null;
}

type P2pWakeupPusher = (payload: P2pRemoteWakeupPayload) => Promise<unknown>;
const p2pWakeupPushers = new WeakMap<ThreePaceStore, P2pWakeupPusher>();

export function registerP2pWakeupPusher(store: ThreePaceStore, pusher: P2pWakeupPusher): void {
  p2pWakeupPushers.set(store, pusher);
}

export function pushWakeupToP2pIfRegistered(
  store: ThreePaceStore,
  payload: P2pRemoteWakeupPayload,
): void {
  const pusher = p2pWakeupPushers.get(store);
  if (!pusher) return;
  void pusher(payload).catch(() => {});
}

type P2pBotStatusPusher = (payload: P2pBotTurnStatusPayload) => Promise<unknown>;
const p2pBotStatusPushers = new WeakMap<ThreePaceStore, P2pBotStatusPusher>();

export function registerP2pBotStatusPusher(store: ThreePaceStore, pusher: P2pBotStatusPusher): void {
  p2pBotStatusPushers.set(store, pusher);
}

export function pushBotTurnStatusToP2pIfRegistered(
  store: ThreePaceStore,
  payload: P2pBotTurnStatusPayload,
): void {
  const pusher = p2pBotStatusPushers.get(store);
  if (!pusher) return;
  const snap = store.getSnapshotReadOnly();
  const thread = snap.threads.find((t) => t.id === payload.threadId);
  if (!thread) return;
  let groupId = payload.groupId ?? null;
  if (thread.kind === "group") {
    const group = snap.groups.find((g) => g.id === thread.targetId || g.threadId === thread.id);
    if (!group || group.memberFriendIds.length === 0) return;
    groupId = group.id;
  } else if (thread.kind !== "friend_dm") {
    return;
  }
  const bot = snap.bots.find((b) => b.id === payload.botId);
  if (bot?.isRemoteFriendBot) return;
  void pusher({ ...payload, groupId }).catch(() => {});
}

type P2pMessagePusher = (threadId: string, message: Message) => Promise<unknown>;
const p2pMessagePushers = new WeakMap<ThreePaceStore, P2pMessagePusher>();

export function registerP2pMessagePusher(store: ThreePaceStore, pusher: P2pMessagePusher): void {
  p2pMessagePushers.set(store, pusher);
}

export function pushMessageToP2pIfRegistered(
  store: ThreePaceStore,
  threadId: string,
  message: Message | null | undefined,
): void {
  if (!message || message.isRemoteFriend) return;
  const pusher = p2pMessagePushers.get(store);
  if (!pusher) return;
  const snap = store.getSnapshotReadOnly();
  const thread = snap.threads.find((t) => t.id === threadId);
  if (!thread) return;
  if (thread.kind === "group") {
    const group = snap.groups.find((g) => g.id === thread.targetId || g.threadId === thread.id);
    if (!group || group.memberFriendIds.length === 0) return;
  } else if (thread.kind !== "friend_dm") {
    return;
  }
  const hasContent = Boolean(
    message.text?.trim() ||
      message.attachments?.length ||
      message.liveTaskCard ||
      message.actionCard ||
      message.blindResult ||
      message.skillShare,
  );
  if (!hasContent) return;
  void pusher(threadId, structuredClone(message)).catch(() => {});
}

function pushCompletedBotMessageToP2p(store: ThreePaceStore, info: TurnCompleteInfo): void {
  const snap = store.getSnapshot();
  const botMsg = (snap.messagesByThread[info.threadId] ?? []).find((m) => m.id === info.botMessageId);
  if (!botMsg || botMsg.role !== "bot" || !botMsg.senderBotId || botMsg.isRemoteFriend) return;
  pushMessageToP2pIfRegistered(store, info.threadId, botMsg);
}

const KNOWN_PEER_AI_ENGINES = new Set<string>([
  "codex",
  "claude",
  "antigravity",
  "antigravity-acp",
  "gemini",
  "openai",
  "grok",
  "deepseek",
  "kimi",
  "qwen",
  "glm",
  "minimax",
  "muse",
  "step",
  "hunyuan",
  "doubao",
]);

function capPeerText(val: unknown, maxLen: number): string {
  if (typeof val !== "string") return "";
  return val.trim().slice(0, maxLen);
}

function sanitizePeerRunContext(raw?: P2pPeerRunContext | null): P2pPeerRunContext | null {
  if (!raw || typeof raw !== "object") return null;
  const clean: P2pPeerRunContext = {};

  if (
    raw.workflowMode === "chat" ||
    raw.workflowMode === "orchestrated" ||
    raw.workflowMode === "solo" ||
    raw.workflowMode === "parallel" ||
    raw.workflowMode === "self_claim" ||
    raw.workflowMode === "blind"
  ) {
    clean.workflowMode = raw.workflowMode;
  }

  if (typeof raw.specEnabled === "boolean") clean.specEnabled = raw.specEnabled;
  if (typeof raw.requirePlanApproval === "boolean") clean.requirePlanApproval = raw.requirePlanApproval;
  if (typeof raw.thinkingPresetId === "string") {
    clean.thinkingPresetId = raw.thinkingPresetId.trim().slice(0, 80) || null;
  } else if (raw.thinkingPresetId === null) {
    clean.thinkingPresetId = null;
  }

  if (Array.isArray(raw.activeSkillIds)) {
    clean.activeSkillIds = raw.activeSkillIds
      .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
      .slice(0, 20)
      .map((id) => id.trim().slice(0, 80));
  }

  if (raw.botModelOverrides && typeof raw.botModelOverrides === "object") {
    const overrides: Record<string, P2pPeerBotModelOverride> = {};
    for (const [botId, ov] of Object.entries(raw.botModelOverrides).slice(0, 32)) {
      if (!ov || typeof ov !== "object") continue;
      const entry: P2pPeerBotModelOverride = {};
      if (typeof ov.engine === "string" && KNOWN_PEER_AI_ENGINES.has(ov.engine.trim())) {
        entry.engine = ov.engine.trim() as Bot["engine"];
      }
      if (typeof ov.model === "string" && ov.model.trim()) {
        entry.model = ov.model.trim().slice(0, 120);
      }
      if (
        ov.effortLevel === "low" ||
        ov.effortLevel === "medium" ||
        ov.effortLevel === "high" ||
        ov.effortLevel === "max" ||
        ov.effortLevel === "xhigh" ||
        ov.effortLevel === null
      ) {
        entry.effortLevel = ov.effortLevel;
      }
      if (entry.engine || entry.model || entry.effortLevel !== undefined) {
        overrides[botId.slice(0, 80)] = entry;
      }
    }
    if (Object.keys(overrides).length > 0) {
      clean.botModelOverrides = overrides;
    }
  }

  if (raw.rhythm && typeof raw.rhythm === "object") {
    clean.rhythm = {
      ...raw.rhythm,
      id: capPeerText(raw.rhythm.id, 80),
      name: capPeerText(raw.rhythm.name, 80) || "工作流",
      description: capPeerText(raw.rhythm.description, 240),
      ...(raw.rhythm.verifierModel ? { verifierModel: capPeerText(raw.rhythm.verifierModel, 80) } : {}),
    };
  } else if (raw.rhythm === null) {
    clean.rhythm = null;
  }

  if (raw.thinkingPreset && typeof raw.thinkingPreset === "object") {
    const cleanSlotMap: Record<string, string | null> = {};
    if (raw.thinkingPreset.slotSkillMap && typeof raw.thinkingPreset.slotSkillMap === "object") {
      for (const [k, v] of Object.entries(raw.thinkingPreset.slotSkillMap).slice(0, 20)) {
        const cleanKey = capPeerText(k, 80);
        if (!cleanKey) continue;
        cleanSlotMap[cleanKey] = typeof v === "string" && v.trim() ? capPeerText(v, 80) : null;
      }
    }
    clean.thinkingPreset = {
      ...raw.thinkingPreset,
      id: capPeerText(raw.thinkingPreset.id, 80),
      name: capPeerText(raw.thinkingPreset.name, 80) || "思维方案",
      description: capPeerText(raw.thinkingPreset.description, 240),
      slotSkillMap: cleanSlotMap,
    };
  } else if (raw.thinkingPreset === null) {
    clean.thinkingPreset = null;
  }

  if (raw.discussionState !== undefined) {
    clean.discussionState = raw.discussionState;
  }

  return clean;
}

export interface DispatchIncomingPeerBotsResult {
  dispatchedBotIds: string[];
  dispatchedBotNames: string[];
  botMessages: Message[];
}

export interface P2pPeerBotModelOverride {
  engine?: Bot["engine"];
  model?: string;
  effortLevel?: Bot["effortLevel"];
}

export interface P2pPeerRunContext {
  /** Caller's chosen model/engine/effort overrides for remote friend bots in this group. */
  botModelOverrides?: Record<string, P2pPeerBotModelOverride>;
  /** Caller's active workflow & thinking-module configuration for this group. */
  workflowMode?: "chat" | "orchestrated" | WorkflowExecutionMode;
  rhythm?: CoreWorkflowRhythm | null;
  specEnabled?: boolean;
  requirePlanApproval?: boolean;
  thinkingPresetId?: string | null;
  thinkingPreset?: ThinkingModulePreset | null;
  activeSkillIds?: string[];
  discussionState?: DiscussionChannelState | null;
}

export function dispatchIncomingPeerMessageToLocalBots(
  store: ThreePaceStore,
  threadId: string,
  incomingMsg: Message,
  execOpts?: PostThreadExecOptions,
  peerRunContext?: P2pPeerRunContext | null,
): DispatchIncomingPeerBotsResult {
  // a peer's capsule is read on behalf of the verified peer only (its own stamp is discarded)
  if (incomingMsg.contextCapsule) {
    incomingMsg.contextCapsule = stampPeerCapsule(
      incomingMsg.contextCapsule,
      incomingMsg.senderFriendId || incomingMsg.senderUserId || "",
    );
  }
  // Never trigger on bot-authored or system messages to prevent P2P bot loops.
  const isHumanAuthor =
    !incomingMsg.senderBotId &&
    incomingMsg.role !== "system" &&
    (incomingMsg.isRemoteFriend === true || incomingMsg.role === "user");
  if (!isHumanAuthor) {
    return { dispatchedBotIds: [], dispatchedBotNames: [], botMessages: [] };
  }

  const snap = store.getSnapshot();
  const thread = snap.threads.find((t) => t.id === threadId);
  if (!thread || thread.kind !== "group") {
    return { dispatchedBotIds: [], dispatchedBotNames: [], botMessages: [] };
  }
  const group = snap.groups.find((g) => g.id === thread.targetId || g.threadId === threadId);
  if (!group || group.removedByPeer) {
    return { dispatchedBotIds: [], dispatchedBotNames: [], botMessages: [] };
  }

  const allGroupBots = snap.bots.filter((b) => group.memberBotIds.includes(b.id));
  const localGroupBots = allGroupBots.filter((b) => b.isRemoteFriendBot !== true);
  if (localGroupBots.length === 0) {
    return { dispatchedBotIds: [], dispatchedBotNames: [], botMessages: [] };
  }

  const matchedBots: Bot[] = [];
  const matchedIds = new Set<string>();
  const addMatched = (bot: Bot | undefined | null) => {
    if (!bot || bot.isRemoteFriendBot === true || matchedIds.has(bot.id)) return;
    matchedIds.add(bot.id);
    matchedBots.push(bot);
  };

  const rawText = incomingMsg.text ?? "";
  const normalizedText = normalizeRepeatedMentions(rawText);
  if (normalizedText.includes("@")) {
    // Match against all group bots first so longer remote bot names claim their spans
    // and cannot falsely match shorter local bot names.
    const spans = findBotMentionSpans(allGroupBots, normalizedText);
    for (const span of spans) {
      if (span.bot.isRemoteFriendBot !== true) {
        addMatched(span.bot);
      }
    }
  }

  if (incomingMsg.replyToId) {
    const repliedMsg = (snap.messagesByThread[threadId] ?? []).find((m) => m.id === incomingMsg.replyToId);
    if (repliedMsg && repliedMsg.role === "bot" && repliedMsg.senderBotId) {
      const repliedBot = localGroupBots.find((b) => b.id === repliedMsg.senderBotId);
      addMatched(repliedBot);
    }
  }

  if (matchedBots.length === 0) {
    return { dispatchedBotIds: [], dispatchedBotNames: [], botMessages: [] };
  }

  const settings = loadUserSettings(store);
  const callerUserId = incomingMsg.senderFriendId || incomingMsg.senderUserId || "remote_friend";

  const allowedBots = matchedBots.filter((bot) => {
    const perm = checkBotCallPermission({
      bot,
      callerUserId,
      projectId: thread.projectId,
      surface: "chat",
      isMultiPersonGroup: true,
      shieldPrivateMem: settings.security.shieldPrivateMem,
    });
    return perm.allowed;
  });

  if (allowedBots.length === 0) {
    return { dispatchedBotIds: [], dispatchedBotNames: [], botMessages: [] };
  }

  const assistantBotId = snap.me.assistantBotId;
  const busyElsewhereBots = allowedBots.filter(
    (b) => b.id !== assistantBotId && Boolean(b.busy && b.activeThreadId && b.activeThreadId !== threadId),
  );
  const availableBots = allowedBots.filter(
    (b) => b.id === assistantBotId || !(b.busy && b.activeThreadId && b.activeThreadId !== threadId),
  );
  if (busyElsewhereBots.length > 0) {
    store.mutate("bot_busy_elsewhere_notice", (s, helpers) => {
      const list = (s.messagesByThread[threadId] ??= []);
      const noticeAt = Date.now();
      for (const busyBot of busyElsewhereBots) {
        const noticeMsg: Message = {
          id: makeId("msg"),
          threadId,
          role: "system",
          kind: "text",
          text: `「${busyBot.name}」当前正在其他会话忙碌中，请稍后再试`,
          createdAt: noticeAt,
        };
        list.push(noticeMsg);
        helpers.emitMessage(noticeMsg);
      }
    });
  }
  if (availableBots.length === 0) {
    return { dispatchedBotIds: [], dispatchedBotNames: [], botMessages: [] };
  }

  const safePeerRunContext = sanitizePeerRunContext(peerRunContext);
  const slashInv = parseSlashCommandInvocation(snap, threadId, rawText);
  const invokedSkills = extractInvokedSkills(snap, rawText);
  const effectiveDiscussion =
    safePeerRunContext?.discussionState !== undefined
      ? safePeerRunContext.discussionState
      : (group.discussionState ?? null);
  const isGreenlightedByPeer = Boolean(effectiveDiscussion?.enabled && effectiveDiscussion.oneShotWriteUnlocked === true);
  const peerTurnPolicy = resolveTurnPolicy({
    userText: rawText,
    discussion: effectiveDiscussion,
    oneShotGreenlightGranted: isGreenlightedByPeer,
  });
  const isReadOnlyDiscussion = peerTurnPolicy.collaborationMode === "discuss";
  const turnReadOnly = peerTurnPolicy.readOnly;
  const discussionDirective = isReadOnlyDiscussion ? buildTurnPolicyDirective(peerTurnPolicy) : "";
  const peerKernelTurnPolicy: KernelTurnPolicy | undefined = safePeerRunContext?.rhythm
    ? resolveKernelTurnPolicy({
        mode:
          safePeerRunContext.requirePlanApproval === false
            ? "full_auto"
            : isReadOnlyDiscussion
              ? "read_only"
              : safePeerRunContext.requirePlanApproval === true ||
                  safePeerRunContext.rhythm.approvalMode === "on" ||
                  safePeerRunContext.rhythm.requirePlanApproval ||
                  safePeerRunContext.rhythm.execution === "confirm_first"
                ? "confirm_plan"
                : null,
        kind: "chat",
        initiatorId: callerUserId === snap.me.id ? LOCAL_USER_ID : callerUserId,
        initiatorIsBot: false,
        parentTurnId: null,
        limits: null,
      })
    : undefined;
  const rhythmDirective = safePeerRunContext?.rhythm
    ? buildCoreRhythmDirective(safePeerRunContext.rhythm, undefined, peerKernelTurnPolicy)
    : "";
  const turnWorkflowSnapshot: TurnWorkflowSnapshot | undefined = safePeerRunContext
    ? resolveTurnWorkflowSnapshot(snap, threadId, {
        workflowTopMode: isReadOnlyDiscussion ? "discuss" : "execute",
        discussion: effectiveDiscussion,
        workflowMode: safePeerRunContext.workflowMode,
        rhythm: safePeerRunContext.rhythm,
        specEnabled: safePeerRunContext.specEnabled,
        requirePlanApproval: safePeerRunContext.requirePlanApproval,
        thinkingPresetId: safePeerRunContext.thinkingPresetId,
        thinkingPreset: safePeerRunContext.thinkingPreset,
        activeSkillIds: safePeerRunContext.activeSkillIds,
      })
    : undefined;
  const thinkingDisciplineDirective = buildThinkingDisciplineDirective(snap, threadId, turnWorkflowSnapshot);
  if (invokedSkills.skills.length > 0) {
    recordSkillUsage(store, invokedSkills.skills.map((s) => s.id));
  }
  const useRealAsyncRun = Boolean(execOpts?.customRunner) || process.env.THREE_PACE_TEST_MODE !== "1";

  const dispatchedBotIds = availableBots.map((b) => b.id);
  const dispatchedBotNames = availableBots.map((b) => b.name);
  const botMessages: Message[] = [];

  // Immediately push lightweight "accepted" (已接单) feedback back to remote peer(s)
  const acceptedAt = Date.now();
  for (const bot of availableBots) {
    const isQueued = isBotAtConcurrencyCapacity(store, bot.id, { bypassStoreBusyCheck: true });
    pushBotTurnStatusToP2pIfRegistered(store, {
      threadId,
      groupId: group.id,
      botId: bot.id,
      botName: bot.name,
      turnPhase: isQueued ? "queued" : "accepted",
      currentActivity: isQueued ? "排队中" : "已接单",
      busy: true,
      at: acceptedAt,
    });
  }

  if (useRealAsyncRun) {
    const initialVisited = new Set(dispatchedBotIds);
    const leadBotId = availableBots[0]!.id;
    for (const bot of availableBots) {
      const matchedSlash = slashInv && slashInv.bot?.id === bot.id ? slashInv.matchedCommand : null;
      let effectivePrompt = matchedSlash && slashInv ? slashInv.expandedPrompt : rawText;
      const skillPrefix = invokedSkills.skills.length > 0 ? buildInvokedSkillsPromptPrefix(invokedSkills.skills, bot) : "";
      const prefixParts = [discussionDirective, rhythmDirective, thinkingDisciplineDirective, skillPrefix].filter(Boolean);
      if (prefixParts.length > 0) {
        effectivePrompt = `${prefixParts.join("\n\n")}\n\n${effectivePrompt}`;
      }
      const effectiveBot = structuredClone(bot);
      const modelOverride = safePeerRunContext?.botModelOverrides?.[bot.id];
      if (modelOverride) {
        if (modelOverride.engine && KNOWN_PEER_AI_ENGINES.has(modelOverride.engine)) {
          effectiveBot.engine = modelOverride.engine;
        }
        if (typeof modelOverride.model === "string" && modelOverride.model.trim()) {
          effectiveBot.model = modelOverride.model.trim().slice(0, 120);
        }
        if (modelOverride.effortLevel !== undefined) {
          effectiveBot.effortLevel = modelOverride.effortLevel;
        }
      }
      const placeholder = scheduleBotTurnWithHandoff(
        store,
        threadId,
        effectiveBot,
        structuredClone(incomingMsg),
        {
          isGroup: true,
          allowConcurrentInThread: true,
          promptText: effectivePrompt,
          workflowSnapshot: turnWorkflowSnapshot,
          readOnly: turnReadOnly,
          ...(isReadOnlyDiscussion ? { needsStartApproval: true, triggeredByUserId: callerUserId } : {}),
        },
        {
          handoffDepth: 0,
          visitedBotIds: new Set(initialVisited),
          senderUserId: callerUserId,
          // peer-supplied stamp is discarded: readable only on behalf of the transport-verified peer
          contextCapsule: stampCapsuleReaders(incomingMsg.contextCapsule ?? null, [callerUserId]),
          isDispatchMode: false,
          dispatchStrategy: "auto",
          leadBotId,
          parentTaskLineId: null,
          customRunner: execOpts?.customRunner,
        },
      );
      if (placeholder) {
        botMessages.push(placeholder);
      }
    }
    return { dispatchedBotIds, dispatchedBotNames, botMessages };
  }

  // Test mode (THREE_PACE_TEST_MODE === "1" without customRunner): generate deterministic replies and push via P2P.
  const createdReplies = store.mutate("p2p_peer_mention_bot_reply", (draft, helpers) => {
    const targetThread = draft.threads.find((t) => t.id === threadId);
    if (!targetThread) return [] as Message[];
    const replies: Message[] = [];
    for (const bot of availableBots) {
      const replyText = `${bot.name} 收到来自 ${incomingMsg.senderName || "好友"} 的消息（${rawText.slice(0, 60)}），已完成回复。`;
      const replyMsg: Message = {
        id: makeId("msg"),
        threadId,
        role: "bot",
        senderBotId: bot.id,
        senderName: bot.name,
        kind: "text",
        text: replyText,
        replyToId: incomingMsg.id,
        contextCapsule: incomingMsg.contextCapsule ?? null,
        ...(isReadOnlyDiscussion ? { needsStartApproval: true, triggeredByUserId: callerUserId } : {}),
        createdAt: Date.now(),
      };
      (draft.messagesByThread[threadId] ??= []).push(replyMsg);
      targetThread.hidden = false;
      targetThread.lastMessagePreview = replyText.slice(0, 120);
      targetThread.lastMessageAt = replyMsg.createdAt;
      helpers.emitMessage(replyMsg);
      replies.push(replyMsg);
    }
    return replies;
  });

  for (const replyMsg of createdReplies) {
    pushMessageToP2pIfRegistered(store, threadId, replyMsg);
  }

  return { dispatchedBotIds, dispatchedBotNames, botMessages: createdReplies };
}

export interface CrossGroupDirective {
  kind: "dispatch" | "post_group";
  target: string;
  text: string;
}

export function extractCrossGroupDirectives(replyText: string): CrossGroupDirective[] {
  if (!replyText || !replyText.includes("[[")) return [];
  const results: CrossGroupDirective[] = [];
  const re = /^\s*\[\[\s*(dispatch|post_group)\s*[:：]\s*([^|\]]+?)\s*\|\s*([^\]]+?)\s*\]\]\s*$/gim;
  let match: RegExpExecArray | null;
  while ((match = re.exec(replyText)) !== null) {
    const kind = match[1]!.toLowerCase() === "dispatch" ? "dispatch" : "post_group";
    const target = match[2]!.trim();
    const text = match[3]!.trim();
    if (target && text) {
      results.push({ kind, target, text });
    }
  }
  return results;
}

export interface DispatchBotToThreadOptions {
  fromBotId: string;
  senderUserId?: string;
  targetThreadId?: string;
  targetGroupId?: string;
  targetGroupName?: string;
  text: string;
  workMode?: "chat" | "dispatch";
  dispatchStrategy?: string;
  handoffWorkflowMode?: "discuss" | "execute";
  /** Agent-to-agent routing target: "front" (fast read-only front-desk consult, never blocks worker) vs "worker" (background worker execution respecting single-thread queue) */
  target?: "front" | "worker";
  reportBackThreadId?: string;
  hopDepth?: number;
  customRunner?: PostThreadExecOptions["customRunner"];
}

export interface DispatchBotToThreadResult {
  ok: boolean;
  error?: string;
  threadId?: string;
  groupId?: string;
  groupName?: string;
  handoffWorkflowMode?: "discuss" | "execute";
  target?: "front" | "worker";
  message?: Message;
  wokenBotIds?: string[];
  wokenBotNames?: string[];
}

export function dispatchBotToThread(
  store: ThreePaceStore,
  opts: DispatchBotToThreadOptions,
): DispatchBotToThreadResult {
  const hopDepth = opts.hopDepth ?? 0;
  if (hopDepth >= MAX_BOT_HANDOFF_HOPS) {
    return { ok: false, error: `已达到跨群派单最大跳数上限 (${MAX_BOT_HANDOFF_HOPS})，已停止以防循环` };
  }

  const cleanText = (opts.text ?? "").trim();
  if (!cleanText) {
    return { ok: false, error: "派单消息内容不能为空" };
  }

  const settings = loadUserSettings(store);
  const workMode = opts.workMode ?? "dispatch";
  const handoffWorkflowMode: "discuss" | "execute" | undefined =
    opts.handoffWorkflowMode === "discuss" || opts.handoffWorkflowMode === "execute"
      ? opts.handoffWorkflowMode
      : undefined;
  const target: "front" | "worker" | undefined =
    opts.target === "front" || opts.target === "worker" ? opts.target : undefined;
  const rawStrategy = opts.dispatchStrategy;
  const dispatchStrategy: CoreWorkflowRhythm["dispatchStrategy"] =
    rawStrategy === "parallel" || rawStrategy === "pool" || rawStrategy === "arena" || rawStrategy === "auto"
      ? rawStrategy
      : "parallel";

  const tx = store.mutate("bot_dispatched_to_thread", (snap, helpers) => {
    const fromBot = snap.bots.find((b) => b.id === opts.fromBotId);
    if (!fromBot) {
      return {
        result: { ok: false, error: `Bot not found: ${opts.fromBotId}` } as DispatchBotToThreadResult,
        deferred: null,
        pushP2p: false,
      };
    }

    let targetGroup: Group | undefined;
    if (opts.targetGroupId?.trim()) {
      targetGroup = snap.groups.find((g) => g.id === opts.targetGroupId!.trim());
    }
    if (!targetGroup && opts.targetThreadId?.trim()) {
      const tid = opts.targetThreadId.trim();
      const t = snap.threads.find((th) => th.id === tid);
      if (t?.kind === "group") {
        targetGroup = snap.groups.find((g) => g.id === t.targetId || g.threadId === t.id);
      }
    }
    if (!targetGroup && opts.targetGroupName?.trim()) {
      const needle = opts.targetGroupName.trim().toLowerCase();
      targetGroup =
        snap.groups.find((g) => g.id.toLowerCase() === needle) ??
        snap.groups.find((g) => g.threadId.toLowerCase() === needle) ??
        snap.groups.find((g) => g.name.trim().toLowerCase() === needle);
    }

    const targetThread = targetGroup
      ? snap.threads.find((t) => t.id === targetGroup!.threadId || (t.kind === "group" && t.targetId === targetGroup!.id))
      : opts.targetThreadId?.trim()
        ? snap.threads.find((t) => t.id === opts.targetThreadId!.trim())
        : undefined;

    if (!targetThread) {
      return {
        result: { ok: false, error: "未找到目标群聊或会话" } as DispatchBotToThreadResult,
        deferred: null,
        pushP2p: false,
      };
    }

    if (targetGroup?.removedByPeer) {
      return {
        result: { ok: false, error: "已被移出该群聊，无法发送消息" } as DispatchBotToThreadResult,
        deferred: null,
        pushP2p: false,
      };
    }

    const isPrimaryAssistant = Boolean(snap.me.assistantBotId && fromBot.id === snap.me.assistantBotId);
    if (!isPrimaryAssistant && targetGroup && !targetGroup.memberBotIds.includes(fromBot.id)) {
      return {
        result: { ok: false, error: `${fromBot.name} 不是该群成员，无权跨群发消息` } as DispatchBotToThreadResult,
        deferred: null,
        pushP2p: false,
      };
    }

    const sanitizedText = targetGroup
      ? sanitizeGroupNonMemberMentions(snap, targetGroup, cleanText)
      : cleanText;
    const now = Date.now();
    const dispatchedMsg: Message = {
      id: makeId("msg"),
      threadId: targetThread.id,
      role: "bot",
      senderBotId: fromBot.id,
      senderName: fromBot.name,
      kind: "text",
      text: sanitizedText,
      createdAt: now,
    };
    if (workMode === "dispatch") {
      dispatchedMsg.visibility = "internal";
      (dispatchedMsg as Message & { hiddenDispatch?: boolean; internalBotComm?: boolean }).internalBotComm = true;
      (dispatchedMsg as Message & { hiddenDispatch?: boolean; internalBotComm?: boolean }).hiddenDispatch = true;
    }
    (snap.messagesByThread[targetThread.id] ??= []).push(dispatchedMsg);
    targetThread.hidden = false;
    targetThread.lastMessagePreview = sanitizedText.slice(0, 120);
    targetThread.lastMessageAt = now;
    helpers.emitMessage(dispatchedMsg);

    // Resolve target bots to wake up, ALWAYS excluding fromBot.id
    const isGroup = targetThread.kind === "group" && Boolean(targetGroup);
    let candidateBots: Bot[] = [];
    if (isGroup && targetGroup) {
      const mentionedTargets = extractBotHandoffTargets(snap, targetGroup, fromBot.id, sanitizedText);
      if (mentionedTargets.length > 0) {
        candidateBots = workMode === "dispatch" ? mentionedTargets : [mentionedTargets[0]!];
      } else {
        const picked = pickRespondingBot(snap, targetThread.id, cleanText);
        const groupPeers = snap.bots.filter(
          (b) => targetGroup!.memberBotIds.includes(b.id) && b.id !== fromBot.id,
        );
        const idlePeers = groupPeers.filter((b) => !b.busy);
        if (picked && picked.id !== fromBot.id && targetGroup.memberBotIds.includes(picked.id)) {
          candidateBots = [picked];
        } else if (
          targetGroup.defaultResponder.kind === "bot" &&
          targetGroup.defaultResponder.botId !== fromBot.id
        ) {
          const defaultBotId = targetGroup.defaultResponder.botId;
          const defBot = groupPeers.find((b) => b.id === defaultBotId);
          if (defBot) candidateBots = [defBot];
        }
        if (candidateBots.length === 0 && (idlePeers[0] || groupPeers[0])) {
          candidateBots = [(idlePeers[0] ?? groupPeers[0])!];
        }
        if (workMode === "dispatch" && dispatchStrategy === "arena" && groupPeers.length >= 2) {
          const ordered = [...idlePeers, ...groupPeers.filter((b) => b.busy)];
          candidateBots = ordered.slice(0, 3);
        }
      }
    } else if (targetThread.kind === "bot_dm") {
      const dmBot = snap.bots.find((b) => b.id === targetThread.targetId && b.id !== fromBot.id);
      if (dmBot) candidateBots = [dmBot];
    }

    const effectiveSenderUserId = opts.senderUserId?.trim() || snap.me.id;
    const wokenBots: Bot[] = [];
    for (const candidate of candidateBots) {
      if (candidate.id === fromBot.id || candidate.isRemoteFriendBot === true) continue;
      const perm = checkBotCallPermission({
        bot: candidate,
        callerUserId: effectiveSenderUserId,
        projectId: targetThread.projectId,
        surface: "chat",
        isMultiPersonGroup: isGroup,
        shieldPrivateMem: settings.security.shieldPrivateMem,
      });
      if (perm.allowed) {
        wokenBots.push(candidate);
      }
    }

    const useRealAsyncRun = process.env.THREE_PACE_TEST_MODE !== "1" || Boolean(opts.customRunner);
    const wokenBotIds = wokenBots.map((b) => b.id);
    const wokenBotNames = wokenBots.map((b) => b.name);

    if (!useRealAsyncRun && wokenBots.length > 0) {
      for (let i = 0; i < wokenBots.length; i += 1) {
        const wb = wokenBots[i]!;
        const replyText = `${wb.name} 已收到来自 ${fromBot.name} 的跨群指令：${cleanText.slice(0, 80)}`;
        const replyMsg: Message = {
          id: makeId("msg"),
          threadId: targetThread.id,
          role: "bot",
          senderBotId: wb.id,
          senderName: wb.name,
          kind: "text",
          text: replyText,
          replyToId: dispatchedMsg.id,
          createdAt: now + i + 1,
        };
        (snap.messagesByThread[targetThread.id] ??= []).push(replyMsg);
        targetThread.lastMessagePreview = replyText.slice(0, 120);
        targetThread.lastMessageAt = replyMsg.createdAt;
        helpers.emitMessage(replyMsg);
      }
    }

    const taskMap =
      wokenBots.length >= 2 ? extractPerBotTaskInstructions(cleanText, wokenBots) : null;
    const isDispatchMode = workMode === "dispatch";
    const peerBotsInGroup =
      isGroup && targetGroup
        ? snap.bots.filter((b) => targetGroup!.memberBotIds.includes(b.id))
        : [];

    const handoffWorkflowSnapshot = handoffWorkflowMode
      ? resolveTurnWorkflowSnapshot(snap, targetThread.id, {
          workflowTopMode: handoffWorkflowMode,
          ...(handoffWorkflowMode === "discuss"
            ? { discussion: { enabled: true, style: "research_first" } }
            : {}),
        })
      : undefined;

    const deferred =
      useRealAsyncRun && wokenBots.length > 0
        ? wokenBots.map((wb, idx) => {
            const subTask = taskMap?.get(wb.id) ?? cleanText;
            const otherPeers = peerBotsInGroup.filter((p) => p.id !== wb.id && p.id !== fromBot.id);
            const dispatchHint =
              isDispatchMode && dispatchStrategy !== "arena" && idx === 0 && wokenBots.length === 1 && otherPeers.length > 0
                ? `\n\n[可派单群成员与并行委派指令]\n当前群内可协作的成员：${otherPeers.map((p) => `@${p.name}（${p.title}）`).join("、")}\n如任务可拆分，请在回复中按「@成员名 任务说明」逐行指派，系统会自动并行唤醒执行。`
                : "";
            const modePrefix =
              handoffWorkflowMode === "discuss"
                ? `${buildDiscussionDirective({ enabled: true, style: "research_first" })}\n\n`
                : handoffWorkflowMode === "execute"
                  ? "[AI-to-AI Handoff Mode: execute · 可写执行模式]\n上游成员已将此子任务标记为可执行模式，可直接落地实施与验证。\n\n"
                  : "";
            const promptText = `${modePrefix}[来自 ${fromBot.name} 的跨群${isDispatchMode ? "派单" : "消息"}]${dispatchHint}\n\n[用户消息]\n${subTask}`;
            return {
              bot: structuredClone(wb),
              userMsg: dispatchedMsg,
              promptText,
              isGroup,
              leadBotId: wokenBots[0]!.id,
              senderUserId: effectiveSenderUserId,
              isDispatchMode,
              dispatchStrategy,
              initialVisitedIds: [fromBot.id, ...wokenBotIds],
              workflowSnapshot: handoffWorkflowSnapshot,
            };
          })
        : null;

    const pushP2p = Boolean(
      (targetGroup && targetGroup.memberFriendIds.length > 0) || targetThread.kind === "friend_dm",
    );

    return {
      result: {
        ok: true,
        threadId: targetThread.id,
        groupId: targetGroup?.id,
        groupName: targetGroup?.name ?? targetThread.title,
        ...(handoffWorkflowMode ? { handoffWorkflowMode } : {}),
        ...(target ? { target } : {}),
        message: dispatchedMsg,
        wokenBotIds,
        wokenBotNames,
      } as DispatchBotToThreadResult,
      deferred,
      pushP2p,
    };
  });

  if (tx.result.ok && tx.result.threadId && tx.result.message && tx.pushP2p) {
    pushMessageToP2pIfRegistered(store, tx.result.threadId, tx.result.message);
  }

  if (tx.deferred && tx.result.threadId) {
    for (const item of tx.deferred) {
      if (target === "front") {
        // Route directly to target bot's front session: fast read-only reply, never blocks or waits behind busy worker
        const boundCustomRunner = opts.customRunner
          ? (ctx: {
              signal: AbortSignal;
              onDelta: (delta: string) => void;
              userPrompt: string;
              systemContext: string;
              dynamicContext?: string;
              readOnly?: boolean;
              sessionRole?: "worker" | "front";
            }) => opts.customRunner!({ ...ctx, bot: item.bot, threadId: tx.result.threadId! })
          : undefined;
        startThreadAiRun(store, {
          threadId: tx.result.threadId,
          bot: item.bot,
          userMsg: item.userMsg,
          promptText: item.promptText,
          isGroup: item.isGroup,
          allowConcurrentInThread: true,
          sessionRole: "front",
          deliveryKind: "ack",
          readOnly: true,
          ...(item.workflowSnapshot ? { workflowSnapshot: item.workflowSnapshot } : {}),
          customRunner: boundCustomRunner,
        });
        continue;
      }
      scheduleBotTurnWithHandoff(
        store,
        tx.result.threadId,
        item.bot,
        item.userMsg,
        {
          isGroup: item.isGroup,
          allowConcurrentInThread: true,
          sessionRole: target ?? "worker",
          promptText: item.promptText,
          ...(item.workflowSnapshot ? { workflowSnapshot: item.workflowSnapshot } : {}),
        },
        {
          handoffDepth: hopDepth + 1,
          visitedBotIds: new Set(item.initialVisitedIds),
          senderUserId: item.senderUserId,
          contextCapsule: null,
          isDispatchMode: item.isDispatchMode,
          dispatchStrategy: item.dispatchStrategy,
          leadBotId: item.leadBotId,
          parentTaskLineId: null,
          customRunner: opts.customRunner,
        },
      );
    }
  }

  return tx.result;
}

function scheduleBotTurnWithHandoff(
  store: ThreePaceStore,
  threadId: string,
  bot: Bot,
  userMsg: Message,
  runOpts: {
    isGroup: boolean;
    allowConcurrentInThread: boolean;
    taskLineId?: string | null;
    taskStepId?: string | null;
    trackTaskLine?: boolean;
    promptText?: string;
    workflowSnapshot?: TurnWorkflowSnapshot;
    readOnly?: boolean;
    permissionMode?: TurnPermissionMode;
    autoApprove?: boolean;
    sessionRole?: "worker" | "front";
    needsStartApproval?: boolean;
    triggeredByUserId?: string;
    relockGreenlightAfterTurn?: boolean;
    reuseMessageId?: string | null;
    resumeMode?: "foreground" | "background";
  },
  chain: HandoffChainContext,
): Message | null {
  if (bot.isRemoteFriendBot === true) {
    return null;
  }
  let immediatePlaceholder: Message | null = null;
  const boundCustomRunner = chain.customRunner
    ? (ctx: {
        signal: AbortSignal;
        onDelta: (delta: string) => void;
        userPrompt: string;
        systemContext: string;
        dynamicContext?: string;
        readOnly?: boolean;
        autoApprove?: boolean;
        permissionMode?: TurnPermissionMode;
        sessionRole?: "worker" | "front";
        onSpawnPid?: (pid: number | null) => void;
      }) => chain.customRunner!({ ...ctx, bot, threadId })
    : undefined;
  const allowConcurrent =
    runOpts.allowConcurrentInThread ||
    isPrimaryAssistantBot(store, bot.id) ||
    getBotMaxConcurrency(store, bot.id) > 1;

  const executeTurn = async (effectivePrompt: string | undefined, effectiveUserMsg: Message) => {
    try {
      await runQueuedBotAiTurn(
        store,
        {
          threadId,
          bot,
          userMsg: effectiveUserMsg,
          promptText: effectivePrompt,
          isGroup: runOpts.isGroup,
          contextCapsule: chain.contextCapsule ?? null,
          allowConcurrentInThread: allowConcurrent,
          taskLineId: runOpts.taskLineId ?? null,
          taskStepId: runOpts.taskStepId ?? null,
          ...(runOpts.trackTaskLine !== undefined ? { trackTaskLine: runOpts.trackTaskLine } : {}),
          workflowSnapshot: runOpts.workflowSnapshot,
          readOnly: runOpts.readOnly,
          permissionMode: runOpts.permissionMode,
          autoApprove: runOpts.autoApprove,
          sessionRole: runOpts.sessionRole,
          needsStartApproval: runOpts.needsStartApproval,
          triggeredByUserId: runOpts.triggeredByUserId,
          ...(runOpts.reuseMessageId ? { reuseMessageId: runOpts.reuseMessageId } : {}),
          ...(runOpts.resumeMode ? { resumeMode: runOpts.resumeMode } : {}),
          customRunner: boundCustomRunner,
          onTurnComplete: (info: TurnCompleteInfo) => {
            handleBotTurnCompleteHandoff(store, info, chain);
          },
        },
        (placeholder) => {
          immediatePlaceholder = placeholder;
        },
      );
    } finally {
      if (runOpts.relockGreenlightAfterTurn) {
        relockThreadOneShotGreenlight(store, threadId);
      }
    }
  };

  enqueueBotTurn(
    store,
    bot.id,
    threadId,
    () => executeTurn(runOpts.promptText, userMsg),
    {
      coalesceFollowup: {
        promptText: runOpts.promptText,
        userMsg,
        run: executeTurn,
      },
    },
  );
  return immediatePlaceholder;
}

function handleBotTurnCompleteHandoff(
  store: ThreePaceStore,
  info: TurnCompleteInfo,
  chain: HandoffChainContext,
): void {
  notifyAssignmentOutcome(store, {
    targetThreadId: info.threadId,
    botId: info.bot.id,
    status: info.aborted ? "cancelled" : "done",
    summary: info.finalText.trim().slice(0, 1000),
  });

  if (!info.aborted) {
    notifyBotCompletedForWakeups(store, info.threadId, info.bot.id, info.finalText);
  }

  const loopResult = onLoopBotTurnFinished(store, {
    threadId: info.threadId,
    botId: info.bot.id,
    taskLineId: info.taskLineId ?? chain.parentTaskLineId ?? null,
    finalText: info.finalText,
    aborted: info.aborted,
  });
  if (loopResult?.ok) return;

  if (info.aborted) return;
  if (chain.handoffDepth >= MAX_BOT_HANDOFF_HOPS) return;

  // Legacy multi-step orchestrated workflow handoff: advance tl.steps cleanly step-by-step
  if (chain.legacyWorkflowId) {
    const wfSnap = store.getSnapshot();
    const wf = (wfSnap.workflows ?? []).find((w) => w.id === chain.legacyWorkflowId);
    const nextIdx = (chain.legacyWorkflowStepIndex ?? 0) + 1;
    const parentTlId = chain.parentTaskLineId ?? info.taskLineId ?? null;
    if (wf && nextIdx < wf.steps.length) {
      const nextStep = wf.steps[nextIdx]!;
      const nextBot = wfSnap.bots.find((b) => b.id === nextStep.botId);
      if (nextBot && nextBot.isRemoteFriendBot !== true) {
        const now = Date.now();
        let nextStepId: string | null = nextStep.id || null;
        let approvalCardMsg: Message | null = null;
        store.mutate("orchestrated_workflow_step_advanced", (draft, helpers) => {
          const tl = parentTlId ? (draft.taskLines ?? []).find((t) => t.id === parentTlId) : undefined;
          if (tl) {
            const prevIdx = chain.legacyWorkflowStepIndex ?? 0;
            if (tl.steps[prevIdx] && tl.steps[prevIdx]!.status !== "done") {
              tl.steps[prevIdx]!.status = "done";
            }
            const tlStep = tl.steps[nextIdx];
            if (tlStep) {
              nextStepId = tlStep.id;
              tlStep.status = nextStep.requireApproval ? "blocked" : "running";
            }
            if (!nextStep.requireApproval) {
              tl.subagents.push({
                id: makeId("sub"),
                role: nextStep.title,
                botId: nextBot.id,
                status: "running",
                summary: (nextStep.instruction || info.finalText).replace(/\s+/g, " ").slice(0, 80),
                startedAt: now,
              });
            }
            const doneCount = tl.steps.filter((s) => s.status === "done").length;
            tl.status = nextStep.requireApproval ? "waiting_user" : "running";
            tl.completedAt = null;
            tl.progressPct = tl.steps.length > 0 ? Math.round((doneCount / tl.steps.length) * 100) : 0;
            tl.updatedAt = now;
          }
          if (nextStep.requireApproval) {
            const cardRes = createActionCardAndNeedsYou(draft, helpers, {
              threadId: info.threadId,
              bot: nextBot,
              kind: "execution_plan",
              surface: "file_share",
              targetName: `${wf.name} · 第 ${nextIdx + 1} 步「${nextStep.title}」`,
              actionSummary: nextStep.instruction || `请确认后由 ${nextBot.name} 执行「${nextStep.title}」`,
              approvalScope: "business",
              requesterUserId: chain.senderUserId,
              pendingOp: {
                kind: "execution_plan_resume",
                botId: nextBot.id,
                legacyWorkflowId: wf.id,
                legacyWorkflowStepIndex: nextIdx,
                parentTaskLineId: parentTlId,
                taskStepId: nextStepId,
                handoffDepth: chain.handoffDepth + 1,
                senderUserId: chain.senderUserId,
                summary: nextStep.instruction || `继续工作流「${wf.name}」第 ${nextIdx + 1} 步`,
              },
            });
            cardRes.card.planSteps = wf.steps.slice(nextIdx).map((st) => st.title);
            approvalCardMsg = cardRes.message;
          }
        });
        if (approvalCardMsg) {
          pushMessageToP2pIfRegistered(store, info.threadId, approvalCardMsg);
          return;
        }
        const remainingStep = wf.steps[nextIdx + 1];
        const remainingBotName = remainingStep
          ? (wfSnap.bots.find((b) => b.id === remainingStep.botId)?.name ?? remainingStep.botId)
          : null;
        const handoffNote = remainingStep
          ? `请在完成第 ${nextIdx + 1} 步（${nextStep.title}）后输出结构化交接结论给 @${remainingBotName} 执行第 ${nextIdx + 2} 步（${remainingStep.title}）。`
          : "你是该工作流的最终执行步骤，请输出完整结论。";
        const handoffMsg: Message = {
          id: info.botMessageId,
          threadId: info.threadId,
          role: "user",
          senderUserId: chain.senderUserId,
          senderName: info.bot.name,
          kind: "text",
          text: `[Orchestrated Workflow: ${wf.name} · 第 ${nextIdx + 1} 步：${nextStep.title}]\n当前步骤指令：${nextStep.instruction}\n${handoffNote}\n\n[上一步 @${info.bot.name} 交接结果]\n${info.finalText}`,
          replyToId: info.botMessageId,
          contextCapsule: chain.contextCapsule ?? null,
          createdAt: now,
        };
        scheduleBotTurnWithHandoff(
          store,
          info.threadId,
          structuredClone(nextBot),
          handoffMsg,
          {
            isGroup: true,
            allowConcurrentInThread: true,
            taskLineId: parentTlId,
            taskStepId: nextStepId,
          },
          {
            ...chain,
            handoffDepth: chain.handoffDepth + 1,
            visitedBotIds: new Set([...chain.visitedBotIds, info.bot.id, nextBot.id]),
            legacyWorkflowId: wf.id,
            legacyWorkflowStepIndex: nextIdx,
            parentTaskLineId: parentTlId,
          },
        );
        return;
      }
    }
    return;
  }

  // Server-controlled workflow turns NEVER trigger legacy Bot-to-Bot @Teammate text handoffs!
  // All workflow tasks run exclusively via ephemeral workers orchestrated by the server.
  if (chain.isWorkflowOrchestrated) return;

  // 1. Parse and execute cross-group [[dispatch: ... | ...]] / [[post_group: ... | ...]] directives (works in DM & group!)
  const crossGroupDirectives = extractCrossGroupDirectives(info.finalText);
  if (crossGroupDirectives.length > 0) {
    for (const dir of crossGroupDirectives) {
      const dispatchRes = dispatchBotToThread(store, {
        fromBotId: info.bot.id,
        senderUserId: chain.senderUserId,
        targetGroupName: dir.target,
        text: dir.text,
        workMode: dir.kind === "dispatch" ? "dispatch" : "chat",
        reportBackThreadId: info.threadId,
        hopDepth: chain.handoffDepth + 1,
        customRunner: chain.customRunner,
      });
      const noteText = dispatchRes.ok
        ? dispatchRes.wokenBotNames && dispatchRes.wokenBotNames.length > 0
          ? `已由 ${info.bot.name} ${dir.kind === "dispatch" ? "派单" : "发消息"}至「${dispatchRes.groupName || dir.target}」并唤醒 ${dispatchRes.wokenBotNames.join("、")}`
          : `已由 ${info.bot.name} ${dir.kind === "dispatch" ? "派单" : "发消息"}至「${dispatchRes.groupName || dir.target}」`
        : `跨群${dir.kind === "dispatch" ? "派单" : "发消息"}失败（${dir.target}）：${dispatchRes.error || "未知错误"}`;
      store.mutate("cross_group_dispatch_note", (draft, helpers) => {
        const sysMsg: Message = {
          id: makeId("msg"),
          threadId: info.threadId,
          role: "system",
          kind: "text",
          text: noteText,
          createdAt: Date.now(),
        };
        if (dir.kind === "dispatch") {
          sysMsg.visibility = "internal";
          (sysMsg as Message & { hiddenDispatch?: boolean; internalBotComm?: boolean }).internalBotComm = true;
          (sysMsg as Message & { hiddenDispatch?: boolean; internalBotComm?: boolean }).hiddenDispatch = true;
        }
        (draft.messagesByThread[info.threadId] ??= []).push(sysMsg);
        const srcThread = draft.threads.find((t) => t.id === info.threadId);
        if (srcThread) {
          srcThread.lastMessagePreview = noteText.slice(0, 120);
          srcThread.lastMessageAt = sysMsg.createdAt;
        }
        helpers.emitMessage(sysMsg);
      });
    }
  }

  if (chain.isDispatchMode && chain.dispatchStrategy === "arena") return;

  const snap = store.getSnapshot();
  const thread = snap.threads.find((t) => t.id === info.threadId);
  if (!thread || thread.kind !== "group") return;
  const group = snap.groups.find((g) => g.id === thread.targetId || g.threadId === info.threadId);
  if (!group) return;

  const rawTargets = extractBotHandoffTargets(snap, group, info.bot.id, info.finalText);
  if (rawTargets.length === 0) return;

  const settings = loadUserSettings(store);
  const eligibleTargets: Bot[] = [];
  for (const target of rawTargets) {
    if (chain.visitedBotIds.has(target.id) || target.isRemoteFriendBot === true) continue;
    const perm = checkBotCallPermission({
      bot: target,
      callerUserId: chain.senderUserId,
      projectId: thread.projectId,
      surface: "chat",
      isMultiPersonGroup: true,
      shieldPrivateMem: settings.security.shieldPrivateMem,
    });
    if (perm.allowed) {
      eligibleTargets.push(target);
    }
  }
  if (eligibleTargets.length === 0) return;

  const parentTlId = chain.parentTaskLineId ?? info.taskLineId ?? null;
  const isParallelOrPoolLeadDispatch =
    chain.isDispatchMode &&
    chain.dispatchStrategy !== "arena" &&
    info.bot.id === chain.leadBotId &&
    eligibleTargets.length >= 2;

  if (isParallelOrPoolLeadDispatch) {
    const taskMap = extractPerBotTaskInstructions(info.finalText, eligibleTargets);
    const stepByBotId = new Map<string, string>();
    const now = Date.now();
    let effectiveParentTlId = parentTlId;

    const dispatchedCardMsg = store.mutate("dispatch_subtasks_assigned", (draft, helpers) => {
      draft.taskLines ??= [];
      let tl = effectiveParentTlId
        ? draft.taskLines.find((t) => t.id === effectiveParentTlId)
        : undefined;
      if (!tl) {
        effectiveParentTlId = makeId("tl");
        tl = {
          id: effectiveParentTlId,
          threadId: info.threadId,
          title: `${info.bot.name} 派单协同`,
          status: "running",
          leadBotId: info.bot.id,
          steps: [
            {
              id: makeId("st"),
              title: `${info.bot.name} 拆解并派发子任务`,
              status: "done",
              assigneeName: info.bot.name,
            },
          ],
          subagents: [],
          progressPct: 0,
          createdAt: now,
          completedAt: null,
          source: "live",
          updatedAt: now,
        };
        draft.taskLines.unshift(tl);
      }

      for (const target of eligibleTargets) {
        const subInstruction = taskMap.get(target.id) || info.finalText;
        const stepId = makeId("st");
        stepByBotId.set(target.id, stepId);
        tl.steps.push({
          id: stepId,
          title: `${target.name}: ${subInstruction.replace(/\s+/g, " ").slice(0, 44)}`,
          status: "pending",
          assigneeName: target.name,
        });
        tl.subagents.push({
          id: makeId("sub"),
          role: target.title || target.name,
          botId: target.id,
          status: "running",
          summary: subInstruction.replace(/\s+/g, " ").slice(0, 80),
          startedAt: now,
        });
      }

      const doneSteps = tl.steps.filter((s) => s.status === "done").length;
      const totalSteps = tl.steps.length;
      tl.status = "running";
      tl.completedAt = null;
      tl.progressPct = totalSteps > 0 ? Math.round((doneSteps / totalSteps) * 100) : 0;
      tl.updatedAt = now;

      const existingWorkers = Array.isArray(tl.liveTaskCard?.workers)
        ? tl.liveTaskCard.workers.map((w) => ({ ...w }))
        : [];
      const workerIdxById = new Map<string, number>(existingWorkers.map((w, idx) => [w.id, idx]));
      for (const sub of tl.subagents) {
        const subBot = draft.bots.find((b) => b.id === sub.botId);
        const mappedStatus = sub.status === "done" ? "done" : sub.status === "failed" ? "failed" : "running";
        const idx = workerIdxById.get(sub.id);
        if (idx !== undefined) {
          existingWorkers[idx] = {
            ...existingWorkers[idx]!,
            role: sub.role,
            task: sub.summary,
            status: mappedStatus,
            summary: sub.summary,
          };
        } else {
          workerIdxById.set(sub.id, existingWorkers.length);
          existingWorkers.push({
            id: sub.id,
            role: sub.role,
            engine: subBot?.engine ?? info.bot.engine,
            model: subBot?.model ?? "subagent",
            task: sub.summary,
            status: mappedStatus,
            summary: sub.summary,
            startedAt: sub.startedAt,
          });
        }
      }

      tl.liveTaskCard = {
        taskLineId: tl.id,
        mode: tl.liveTaskCard?.mode ?? "parallel",
        specEnabled: tl.liveTaskCard?.specEnabled ?? false,
        approvalRequired: tl.liveTaskCard?.approvalRequired ?? false,
        phase: "running",
        leadBotId: tl.leadBotId,
        title: tl.title,
        startedAt: tl.liveTaskCard?.startedAt ?? tl.createdAt ?? now,
        updatedAt: now,
        steps: tl.steps.map((s) => ({
          id: s.id,
          title: s.title,
          status: s.status,
        })),
        workers: existingWorkers,
      };

      const threadMsgs = (draft.messagesByThread[info.threadId] ??= []);
      const existingCard =
        (tl.cardMessageId ? threadMsgs.find((m) => m.id === tl.cardMessageId) : undefined) ??
        threadMsgs.find((m) => m.liveTaskCard?.taskLineId === tl.id) ??
        (info.botMessageId ? threadMsgs.find((m) => m.id === info.botMessageId) : undefined);
      if (existingCard) {
        const mergedCard = mergeLiveTaskCardPayloads(existingCard.liveTaskCard, tl.liveTaskCard);
        tl.liveTaskCard = structuredClone(mergedCard);
        existingCard.kind = "task_card";
        if (!existingCard.text?.trim() || existingCard.text.trim() === (existingCard.liveTaskCard?.title ?? "").trim()) {
          existingCard.text = mergedCard.title;
        }
        existingCard.liveTaskCard = structuredClone(mergedCard);
        tl.cardMessageId = existingCard.id;
        helpers.emitMessage(existingCard);
        return structuredClone(existingCard);
      }
      const cardMsg: Message = {
        id: makeId("msg"),
        threadId: info.threadId,
        role: "bot",
        senderBotId: info.bot.id,
        senderName: info.bot.name,
        kind: "task_card",
        text: tl.liveTaskCard.title,
        liveTaskCard: structuredClone(tl.liveTaskCard),
        createdAt: now,
      };
      threadMsgs.push(cardMsg);
      tl.cardMessageId = cardMsg.id;
      helpers.emitMessage(cardMsg);
      return structuredClone(cardMsg);
    });
    if (dispatchedCardMsg) {
      pushMessageToP2pIfRegistered(store, info.threadId, dispatchedCardMsg);
    }

    const nextVisited = new Set<string>([
      ...chain.visitedBotIds,
      info.bot.id,
      ...eligibleTargets.map((b) => b.id),
    ]);

    for (const target of eligibleTargets) {
      const subInstruction = taskMap.get(target.id) || info.finalText;
      const stepId = stepByBotId.get(target.id) ?? null;
      const dispatchMsg: Message = {
        id: info.botMessageId,
        threadId: info.threadId,
        role: "user",
        senderUserId: chain.senderUserId,
        senderName: info.bot.name,
        kind: "text",
        text: `[来自 @${info.bot.name} 的派单任务]\n你的子任务：${subInstruction}\n\n[主责完整交接]\n${info.finalText.slice(0, 2000)}`,
        replyToId: info.botMessageId,
        contextCapsule: chain.contextCapsule ?? null,
        createdAt: Date.now(),
      };
      scheduleBotTurnWithHandoff(
        store,
        info.threadId,
        structuredClone(target),
        dispatchMsg,
        {
          isGroup: true,
          allowConcurrentInThread: true,
          taskLineId: effectiveParentTlId,
          taskStepId: stepId,
        },
        {
          ...chain,
          handoffDepth: chain.handoffDepth + 1,
          visitedBotIds: new Set(nextVisited),
          parentTaskLineId: effectiveParentTlId,
        },
      );
    }
    return;
  }

  // Standard Bot-to-Bot @Handoff relay to the first unvisited eligible target
  const nextBot = eligibleTargets[0]!;
  const now = Date.now();
  let handoffStepId: string | null = null;
  if (parentTlId) {
    store.mutate("bot_handoff_step_added", (draft) => {
      const tl = (draft.taskLines ?? []).find((t) => t.id === parentTlId);
      if (!tl) return;
      const stepId = makeId("st");
      handoffStepId = stepId;
      tl.steps.push({
        id: stepId,
        title: `交接给 ${nextBot.name}`,
        status: "pending",
        assigneeName: nextBot.name,
      });
      tl.subagents.push({
        id: makeId("sub"),
        role: `交接响应 · ${nextBot.title || nextBot.name}`,
        botId: nextBot.id,
        status: "running",
        summary: info.finalText.replace(/\s+/g, " ").slice(0, 80),
        startedAt: now,
      });
      const doneSteps = tl.steps.filter((s) => s.status === "done").length;
      const totalSteps = tl.steps.length;
      tl.status = "running";
      tl.completedAt = null;
      tl.progressPct = totalSteps > 0 ? Math.round((doneSteps / totalSteps) * 100) : 0;
      tl.updatedAt = now;
    });
  }

  const nextVisited = new Set<string>([...chain.visitedBotIds, info.bot.id, nextBot.id]);
  const handoffMsg: Message = {
    id: info.botMessageId,
    threadId: info.threadId,
    role: "user",
    senderUserId: chain.senderUserId,
    senderName: info.bot.name,
    kind: "text",
    text: `[来自 @${info.bot.name} 的交接]\n${info.finalText}`,
    replyToId: info.botMessageId,
    contextCapsule: chain.contextCapsule ?? null,
    createdAt: now,
  };

  scheduleBotTurnWithHandoff(
    store,
    info.threadId,
    structuredClone(nextBot),
    handoffMsg,
    {
      isGroup: true,
      allowConcurrentInThread: true,
      taskLineId: parentTlId,
      taskStepId: handoffStepId,
    },
    {
      ...chain,
      handoffDepth: chain.handoffDepth + 1,
      visitedBotIds: nextVisited,
      parentTaskLineId: parentTlId,
    },
  );
}

export interface ExplicitWorkflowDirectiveSpec {
  name: string;
  description: string;
  nodes: WorkflowNetNode[];
  edges: WorkflowNetEdge[];
}

export function detectExplicitWorkflowDirective(rawText: string): ExplicitWorkflowDirectiveSpec | null {
  const text = rawText.trim();
  if (!text || text.length < 4) return null;
  // Skip pure questions asking *about* a workflow rather than commanding one
  if (/(?:好不好|行不行|是不是|是否|什么意思|怎么用|吗[？?]?|么[？?]?)$/.test(text)) {
    return null;
  }

  // 1) Explicit Blind Multi-Model Arena ("按照两路盲选..." / "三路盲选..." / "多模型盲选...")
  const blindMatch =
    text.match(/(?:按照?|用|走|启动|执行)[^，。！？\n]{0,12}(两路盲选|三路盲选|多模型盲选)/) ??
    text.match(/^(两路盲选|三路盲选|多模型盲选)(?:[：:，,\s]|来|做|实现|设计|输出|对比|直出)/);
  if (blindMatch) {
    const labelToken = blindMatch[1]!;
    const branchCount = /三路盲选/.test(labelToken) ? 3 : 2;
    const branchDesignFirst = /先设计|设计直出/.test(text);
    const branchExecuteMode: "direct" | "tdd" | "readonly" = /tdd/i.test(text)
      ? "tdd"
      : /只读|分析|调研/.test(text)
        ? "readonly"
        : "direct";
    const requireApproval = /审批|拍板|确认/.test(text);
    const branchLetters = ["A", "B", "C"];
    const branches = Array.from({ length: branchCount }, (_, idx) => ({
      id: `b_blind_${idx + 1}`,
      label: `候选方案 ${branchLetters[idx] ?? idx + 1}`,
      access: (branchExecuteMode === "readonly" ? "read" : "write") as "read" | "write",
      instruction: branchDesignFirst
        ? `独立先完成简要设计，再按${branchExecuteMode === "tdd" ? " TDD " : "直出"}模式给出完整方案（候选 ${branchLetters[idx] ?? idx + 1}）`
        : `独立完成问题分析与完整方案作答，不参考其他候选输出（候选 ${branchLetters[idx] ?? idx + 1}）`,
    }));
    const name = branchDesignFirst ? `${labelToken}设计直出` : labelToken;
    return {
      name,
      description: text.slice(0, 160),
      nodes: [
        { id: "n_trigger", type: "trigger", label: "手动启动", x: 60, y: 140, config: { triggerKind: "manual" } },
        {
          id: "n_dispatch",
          type: "parallel",
          label: name,
          x: 320,
          y: 140,
          config: {
            blockKind: "dispatch",
            dispatchCategory: "blind",
            blindMode: true,
            branchDesignFirst,
            branchExecuteMode,
            branches,
          },
        },
        {
          id: "n_converge",
          type: "agent",
          label: requireApproval ? "对比呈现 → 拍板" : "盲审对比与裁决",
          x: 600,
          y: 140,
          config: {
            blockKind: "converge",
            convergeMode: requireApproval ? "present_all" : "blind_judge",
            requireApproval,
            ...(requireApproval ? { approverKind: "requester" as const } : {}),
            access: "read",
            instruction:
              "客观对比以下盲选候选输出，总结优劣取舍并给出推荐方案：\n{{n_dispatch.output}}",
          },
        },
      ],
      edges: [
        { id: "e_1", from: "n_trigger", to: "n_dispatch" },
        { id: "e_2", from: "n_dispatch", to: "n_converge" },
      ],
    };
  }

  // 2) Explicit "先设计再/后(直出|并行|TDD)"
  const designMatch = text.match(
    /(?:按照?|用|走|启动|执行)?[^，。！？\n]{0,8}先设计[^，。！？\n]{0,10}(?:再|后|然后|->|→)[^，。！？\n]{0,8}(直出|直接实现|直接落地|并行|TDD|tdd)/i,
  );
  if (designMatch) {
    const isTdd = /tdd/i.test(text);
    const isParallel = /并行/.test(text);
    const requireApproval = /审批|拍板|确认/.test(text);
    const designNode: WorkflowNetNode = {
      id: "n_design",
      type: "agent",
      label: "只读架构与方案设计",
      x: 300,
      y: 140,
      config: {
        blockKind: "design",
        access: "read",
        effort: "medium",
        instruction: "先只读梳理上下文与模块边界，输出清晰的设计方案与实现拆解",
      },
    };
    if (isParallel) {
      const modeLabel = isTdd ? "先设计 → TDD 并行执行" : "先设计 → 并行执行";
      return {
        name: modeLabel,
        description: text.slice(0, 160),
        nodes: [
          { id: "n_trigger", type: "trigger", label: "手动启动", x: 60, y: 140, config: { triggerKind: "manual" } },
          designNode,
          {
            id: "n_dispatch",
            type: "parallel",
            label: isTdd ? "TDD 并行派单" : "并行派单执行",
            x: 540,
            y: 140,
            config: {
              blockKind: "dispatch",
              dispatchCategory: "parallel",
              branchExecuteMode: isTdd ? "tdd" : "direct",
              ...(isTdd ? { tddMode: true } : {}),
              branches: [
                {
                  id: "b_impl_1",
                  label: isTdd ? "分支 A · 核心逻辑 (TDD)" : "分支 A · 核心实现",
                  access: "write",
                  instruction: "按设计方案落地核心模块实现：\n{{n_design.output}}",
                },
                {
                  id: "b_impl_2",
                  label: isTdd ? "分支 B · 集成与测试 (TDD)" : "分支 B · 集成与验证",
                  access: "write",
                  instruction: "按设计方案完成集成与测试验收：\n{{n_design.output}}",
                },
              ],
            },
          },
          {
            id: "n_converge",
            type: "agent",
            label: "汇聚收口验收",
            x: 780,
            y: 140,
            config: {
              blockKind: "converge",
              convergeMode: "merge",
              requireApproval,
              ...(requireApproval ? { approverKind: "requester" as const } : {}),
              access: "read",
              instruction: "汇总所有并行分支产出并输出最终验收结论：\n{{n_dispatch.output}}",
            },
          },
        ],
        edges: [
          { id: "e_1", from: "n_trigger", to: "n_design" },
          { id: "e_2", from: "n_design", to: "n_dispatch" },
          { id: "e_3", from: "n_dispatch", to: "n_converge" },
        ],
      };
    }

    const modeLabel = isTdd ? "先设计 → TDD 实现" : "先设计 → 直接落地";
    return {
      name: modeLabel,
      description: text.slice(0, 160),
      nodes: [
        { id: "n_trigger", type: "trigger", label: "手动启动", x: 60, y: 140, config: { triggerKind: "manual" } },
        designNode,
        {
          id: "n_execute",
          type: "agent",
          label: isTdd ? "TDD 实现与验证" : "直接落地实现",
          x: 540,
          y: 140,
          config: {
            blockKind: "execute",
            executeMode: isTdd ? "tdd" : "direct",
            ...(isTdd ? { tddMode: true } : {}),
            requireApproval,
            ...(requireApproval ? { approverKind: "requester" as const } : {}),
            access: "write",
            instruction: "严格按照设计方案完成实现与验证：\n{{n_design.output}}",
          },
        },
      ],
      edges: [
        { id: "e_1", from: "n_trigger", to: "n_design" },
        { id: "e_2", from: "n_design", to: "n_execute" },
      ],
    };
  }

  // 3) Explicit "先采访再/后执行"
  const interviewMatch = text.match(
    /(?:按照?|用|走|启动|执行)?[^，。！？\n]{0,8}先采访[^，。！？\n]{0,10}(?:再|后|然后|->|→)[^，。！？\n]{0,8}(?:执行|实现|落地|开发)/,
  );
  if (interviewMatch) {
    return {
      name: "先采访对齐 → 直接执行",
      description: text.slice(0, 160),
      nodes: [
        { id: "n_trigger", type: "trigger", label: "手动启动", x: 60, y: 140, config: { triggerKind: "manual" } },
        {
          id: "n_interview",
          type: "agent",
          label: "需求采访对齐",
          x: 300,
          y: 140,
          config: {
            blockKind: "interview",
            requireApproval: true,
            approverKind: "requester",
            interviewFirst: true,
            access: "read",
            instruction: "先只读梳理需求盲点，提出关键决策问题并附推荐默认值，收敛清晰需求清单",
          },
        },
        {
          id: "n_execute",
          type: "agent",
          label: "按确认方案落地",
          x: 540,
          y: 140,
          config: {
            blockKind: "execute",
            executeMode: "direct",
            access: "write",
            instruction: "严格按照已确认的需求清单完成实现与验证：\n{{n_interview.output}}",
          },
        },
      ],
      edges: [
        { id: "e_1", from: "n_trigger", to: "n_interview" },
        { id: "e_2", from: "n_interview", to: "n_execute" },
      ],
    };
  }

  // 4) Concise explicit parallel directive ("安排并行" / "并行做" / "并行执行" / "并行推进" / "并行开发")
  const parallelMatch = text.match(
    /(?:安排并行|并行做|并行执行|并行推进|并行开发|并行派单|拆开并行|分组并行)/,
  );
  if (parallelMatch) {
    const isTdd = /tdd/i.test(text);
    const requireApproval = /审批|拍板|确认/.test(text);
    return {
      name: isTdd ? "TDD 并行执行" : "并行派单执行",
      description: text.slice(0, 160),
      nodes: [
        { id: "n_trigger", type: "trigger", label: "手动启动", x: 60, y: 140, config: { triggerKind: "manual" } },
        {
          id: "n_dispatch",
          type: "parallel",
          label: isTdd ? "TDD 并行派单" : "并行派单执行",
          x: 320,
          y: 140,
          config: {
            blockKind: "dispatch",
            dispatchCategory: "parallel",
            branchExecuteMode: isTdd ? "tdd" : "direct",
            ...(isTdd ? { tddMode: true } : {}),
            branches: [
              {
                id: "b_impl_1",
                label: isTdd ? "分支 A · 核心逻辑 (TDD)" : "分支 A · 核心实现",
                access: "write",
                instruction: "按用户需求并行落地核心模块实现",
              },
              {
                id: "b_impl_2",
                label: isTdd ? "分支 B · 集成与测试 (TDD)" : "分支 B · 集成与验证",
                access: "write",
                instruction: "按用户需求并行完成集成与测试验收",
              },
            ],
          },
        },
        {
          id: "n_converge",
          type: "agent",
          label: "汇聚收口验收",
          x: 600,
          y: 140,
          config: {
            blockKind: "converge",
            convergeMode: "merge",
            requireApproval,
            ...(requireApproval ? { approverKind: "requester" as const } : {}),
            access: "read",
            instruction: "汇总所有并行分支产出并输出最终验收结论：\n{{n_dispatch.output}}",
          },
        },
      ],
      edges: [
        { id: "e_1", from: "n_trigger", to: "n_dispatch" },
        { id: "e_2", from: "n_dispatch", to: "n_converge" },
      ],
    };
  }

  return null;
}

let testRunnerOverride: PostThreadExecOptions["customRunner"] | null = null;
/** Test-only: default `customRunner` for messages posted without one (ignored outside THREE_PACE_TEST_MODE). */
export function setBotRunnerOverrideForTests(runner: PostThreadExecOptions["customRunner"] | null): void {
  testRunnerOverride = runner ?? null;
}

export function postThreadMessage(
  store: ThreePaceStore,
  threadId: string,
  body: {
    clientMsgId?: string;
    text: string;
    replyToId?: string | null;
    attachments?: Message["attachments"];
    contextCapsule?: FileContextCapsule | null;
    /** Untrusted request data: validated with `sanitizeEditorCapsules` before it is stored. */
    contextCapsules?: unknown;
    kind?: "text" | "skill_share";
    skillShare?: Message["skillShare"];
    senderUserId?: string;
    senderName?: string;
    targetBotId?: string;
    workflowTopMode?: WorkflowTopMode;
    workflowMode?: "chat" | "orchestrated" | WorkflowExecutionMode;
    designFirst?: RhythmDesignFirst;
    recipientRouting?: GroupRecipientRouting;
    discussion?: DiscussionChannelState | null;
    permissionMode?: TurnPermissionMode;
    rhythmId?: string | null;
    loopEnabled?: boolean;
    loopMaxRounds?: number | null;
    steerTaskLineId?: string | null;
    reuseMessageId?: string;
    resumeMode?: "foreground" | "background";
  },
  execOpts?: PostThreadExecOptions,
) {
  // Test seam (THREE_PACE_TEST_MODE only): lets HTTP-level tests observe the real prompt of a routed message.
  if (!execOpts?.customRunner && testRunnerOverride && process.env.THREE_PACE_TEST_MODE === "1") {
    execOpts = { ...execOpts, customRunner: testRunnerOverride };
  }
  // Context capsule intake (all server-owned): Track 7 binds the sanitised structured capsule sent in
  // `contextCapsules` for the chip's target; Track 1 then sanitises it, stamps who may read it and the doc head.
  if (body.contextCapsule) {
    const meId = store.getSnapshotReadOnly().me.id;
    const readers =
      execOpts?.capsuleReaders ??
      (Array.isArray(body.contextCapsule.authorizedReaders) && body.contextCapsule.authorizedReaders.length > 0
        ? body.contextCapsule.authorizedReaders // internal re-post of a stored, already stamped capsule
        : [body.senderUserId || meId]);
    const headOf = (id: string) => store.vault?.getHead(id)?.versionId ?? null;
    const getDoc = (id: string) => store.getSnapshotReadOnly().docs.find((d) => d.id === id);
    // no head / selection contract is stamped for a doc the readers cannot read
    const canRead = (id: string, who: readonly string[]) => {
      const snap = store.getSnapshotReadOnly();
      const doc = snap.docs.find((d) => d.id === id);
      return (
        Boolean(doc) &&
        who.length > 0 &&
        who.every((u) => checkFileAccess({ doc: doc!, userId: u, userProjectIds: getUserProjectIds(snap, u), requiredAccess: "read" }).allowed)
      );
    };
    const bound = attachEditorCapsule(body.contextCapsule, sanitizeEditorCapsules(body.contextCapsules), headOf);
    let capsule = normalizeIncomingContextCapsule(bound, readers, { getDoc, headOf, canRead });
    // Track 7: a PDF page / pdf_template selection carries the server head too (stale check), only when every
    // reader may read the target
    const pdfDoc = capsule?.editor ? getDoc(capsule.editor.targetId) : undefined;
    if (capsule?.editor && pdfDoc && (pdfDoc.kind === "pdf" || pdfDoc.kind === "pdf_template") && capsule.editor.source === "doc") {
      if (canRead(pdfDoc.id, capsule.authorizedReaders ?? [])) capsule = { ...capsule, serverHeadVersionId: headOf(pdfDoc.id) };
      else {
        const { editor: _hidden, ...rest } = capsule;
        void _hidden;
        capsule = rest;
      }
    }
    body = { ...body, contextCapsule: capsule };
  }
  // Track 9 · file references travel only as structured capsules (authorized per executing bot below); names, ids,
  // paths or capsule JSON pasted into the text by an old client are removed before storage and prompting.
  if (typeof body.text === "string" && (body.contextCapsules || body.contextCapsule)) {
    const cleaned = stripCapsuleReferencesFromText(body.text, body.contextCapsules, body.contextCapsule);
    if (cleaned !== body.text) body = { ...body, text: cleaned };
  }
  const settings = loadUserSettings(store);
  const normalizedClientMsgId =
    typeof body.clientMsgId === "string" && body.clientMsgId.trim() ? body.clientMsgId.trim() : undefined;

  // Idempotency guard: prevent duplicate user messages & double AI dispatch on retries/reconnects
  const preSnap = store.getSnapshot();
  const preThread = preSnap.threads.find((t) => t.id === threadId);
  if (preThread) {
    const preMsgs = preSnap.messagesByThread[threadId] ?? [];
    if (normalizedClientMsgId) {
      for (let i = preMsgs.length - 1; i >= 0; i--) {
        const m = preMsgs[i]!;
        if ((m as Message & { clientMsgId?: string }).clientMsgId === normalizedClientMsgId || m.id === normalizedClientMsgId) {
          return {
            ok: true,
            deduplicated: true as const,
            message: m,
            userMessage: m,
            botMessages: [] as Message[],
            dispatchedBotIds: [] as string[],
            thread: preThread,
            reviewDiff: null,
          };
        }
      }
    }

    const isFromLocalMe = !body.senderUserId || body.senderUserId === preSnap.me.id;
    if (isFromLocalMe) {
      const trimmedText = (body.text ?? "").trim();
      const incomingAttachmentIds = (Array.isArray(body.attachments) ? body.attachments : []).map((a) => a.id);
      const nowCheck = Date.now();
      for (let i = preMsgs.length - 1; i >= 0; i--) {
        const m = preMsgs[i]!;
        if (m.role === "user" && !m.isRemoteFriend && !m.senderFriendId && (!m.senderUserId || m.senderUserId === preSnap.me.id)) {
          const existingAttachmentIds = (Array.isArray(m.attachments) ? m.attachments : []).map((a) => a.id);
          const attachmentsMatch =
            incomingAttachmentIds.length === existingAttachmentIds.length &&
            incomingAttachmentIds.every((id, idx) => id === existingAttachmentIds[idx]);
          if (nowCheck - m.createdAt < 3000 && (m.text ?? "").trim() === trimmedText && attachmentsMatch) {
            return {
              ok: true,
              deduplicated: true as const,
              message: m,
              userMessage: m,
              botMessages: [] as Message[],
              dispatchedBotIds: [] as string[],
              thread: preThread,
              reviewDiff: null,
            };
          }
          break;
        }
      }
    }
  }

  const tx = store.mutate("message_posted", (snap, helpers) => {
    const thread = snap.threads.find((t) => t.id === threadId);
    if (!thread) throw new Error(`Thread not found: ${threadId}`);

    const now = Date.now();
    const senderUserId = body.senderUserId || snap.me.id;
    const senderName =
      body.senderName || (senderUserId === snap.me.id ? snap.me.name : snap.friends.find((f) => f.id === senderUserId)?.name || senderUserId);

    const group =
      thread.kind === "group"
        ? snap.groups.find((g) => g.id === thread.targetId || g.threadId === threadId)
        : undefined;

    const explicitPermissionMode: TurnPermissionMode | undefined =
      body.permissionMode === "discuss" ||
      body.permissionMode === "review_each" ||
      body.permissionMode === "default" ||
      body.permissionMode === "approval" ||
      body.permissionMode === "full_auto"
        ? body.permissionMode
        : undefined;
    const isExplicitNonDiscuss = isNonDiscussPermissionMode(explicitPermissionMode);
    const isExplicitApprovalTier = isApprovalTierPermissionMode(explicitPermissionMode);

    if (group) {
      const prevDisc = group.discussionState as ScopedDiscussionChannelState | null | undefined;
      const prevOneShotUnlocked = Boolean(prevDisc?.oneShotWriteUnlocked);
      const prevUnlockedAt = prevDisc?.unlockedAt ?? null;
      const prevUnlockedBotIds = Array.isArray(prevDisc?.unlockedBotIds) ? prevDisc.unlockedBotIds : [];
      if (body.recipientRouting) group.recipientRouting = body.recipientRouting;
      const resolvedGroupDiscussion: DiscussionChannelState | null | undefined =
        explicitPermissionMode === "discuss"
          ? {
              ...(body.discussion ?? { style: prevDisc?.style ?? "free" }),
              enabled: true,
            }
          : isExplicitNonDiscuss
            ? body.discussion
              ? { ...body.discussion, enabled: false }
              : prevDisc
                ? { ...prevDisc, enabled: false }
                : null
            : body.discussion;
      if (resolvedGroupDiscussion !== undefined) {
        if (resolvedGroupDiscussion) {
          const nextDisc: ScopedDiscussionChannelState = {
            ...resolvedGroupDiscussion,
            // Never trust client-supplied oneShotWriteUnlocked / unlockedBotIds; only preserve server-persisted unlock
            oneShotWriteUnlocked: resolvedGroupDiscussion.enabled ? prevOneShotUnlocked : false,
            unlockedAt: resolvedGroupDiscussion.enabled && prevOneShotUnlocked ? prevUnlockedAt : null,
            ...(resolvedGroupDiscussion.enabled && prevUnlockedBotIds.length > 0
              ? { unlockedBotIds: prevUnlockedBotIds }
              : { unlockedBotIds: [] }),
          };
          group.discussionState = nextDisc;
        } else {
          group.discussionState = null;
        }
      }
      if (isExplicitNonDiscuss && group.workflowTopMode === "discuss") {
        group.workflowTopMode = "execute";
      }
      if (body.rhythmId !== undefined) group.activeRhythmId = body.rhythmId;
      if (typeof body.loopEnabled === "boolean") group.loopEnabled = body.loopEnabled;
      if (body.loopMaxRounds !== undefined) {
        group.loopMaxRounds =
          body.loopMaxRounds === null
            ? null
            : typeof body.loopMaxRounds === "number" && Number.isFinite(body.loopMaxRounds)
              ? Math.max(1, Math.min(100, Math.round(body.loopMaxRounds)))
              : group.loopMaxRounds;
      }
    }
    if (typeof body.loopEnabled === "boolean") thread.loopEnabled = body.loopEnabled;
    if (body.loopMaxRounds !== undefined) {
      thread.loopMaxRounds =
        body.loopMaxRounds === null
          ? null
          : typeof body.loopMaxRounds === "number" && Number.isFinite(body.loopMaxRounds)
            ? Math.max(1, Math.min(100, Math.round(body.loopMaxRounds)))
            : thread.loopMaxRounds;
    }

    const kvDiscussion = !group ? (getThreadKvDiscussionState(store, threadId) as ScopedDiscussionChannelState | null) : null;
    const dmBaseDiscussion = !group
      ? explicitPermissionMode === "discuss"
        ? {
            ...(body.discussion ?? { style: kvDiscussion?.style ?? "free" }),
            enabled: true,
          }
        : isExplicitNonDiscuss
          ? body.discussion
            ? { ...body.discussion, enabled: false }
            : kvDiscussion
              ? { ...kvDiscussion, enabled: false }
              : null
          : body.discussion !== undefined
            ? body.discussion
            : kvDiscussion
      : null;
    const dmEffectiveDiscussion: ScopedDiscussionChannelState | null = dmBaseDiscussion
      ? {
          ...dmBaseDiscussion,
          // Never trust client-supplied oneShotWriteUnlocked on DM threads; only trust server-persisted kvDiscussion
          oneShotWriteUnlocked: Boolean(dmBaseDiscussion.enabled && kvDiscussion?.oneShotWriteUnlocked),
          unlockedAt:
            dmBaseDiscussion.enabled && kvDiscussion?.oneShotWriteUnlocked
              ? (kvDiscussion.unlockedAt ?? null)
              : null,
          ...(dmBaseDiscussion.enabled && Array.isArray(kvDiscussion?.unlockedBotIds) && kvDiscussion.unlockedBotIds.length > 0
            ? { unlockedBotIds: kvDiscussion.unlockedBotIds }
            : {}),
        }
      : null;
    if (!group && isExplicitNonDiscuss && kvDiscussion?.enabled) {
      setThreadKvDiscussionState(store, threadId, dmEffectiveDiscussion);
    }
    const effectiveDiscussion: ScopedDiscussionChannelState | null =
      group ? ((group.discussionState as ScopedDiscussionChannelState | null) ?? null) : dmEffectiveDiscussion;
    const effectiveRhythmId =
      body.rhythmId !== undefined ? body.rhythmId : (group?.activeRhythmId ?? null);
    const activeRhythm = effectiveRhythmId
      ? (snap.coreWorkflows ?? []).find((r) => r.id === effectiveRhythmId)
      : undefined;

    const explicitDesignFirst: RhythmDesignFirst | undefined =
      body.designFirst === "auto" ||
      body.designFirst === "off" ||
      body.designFirst === "self_design" ||
      body.designFirst === "align_first"
        ? body.designFirst
        : undefined;

    const isDiscussionApprovalMode = Boolean(effectiveDiscussion?.enabled);
    const explicitGreenlightPhrase = isExplicitExecutionGreenlight(body.text);
    const serverPersistedOneShotUnlocked = isBotGreenlightUnlocked(effectiveDiscussion);
    const oneShotGreenlightGranted =
      explicitPermissionMode !== "discuss" &&
      isDiscussionApprovalMode &&
      (serverPersistedOneShotUnlocked || explicitGreenlightPhrase);

    const consumeOneShotGreenlight = (consumedBotIds?: string[]) => {
      if (!oneShotGreenlightGranted) return;
      const consumeSet =
        Array.isArray(consumedBotIds) && consumedBotIds.length > 0 ? new Set(consumedBotIds) : null;
      if (group?.discussionState) {
        const prev = group.discussionState as ScopedDiscussionChannelState;
        const prevBotIds = Array.isArray(prev.unlockedBotIds) ? prev.unlockedBotIds : [];
        const remaining =
          consumeSet && prevBotIds.length > 0 ? prevBotIds.filter((id) => !consumeSet.has(id)) : [];
        const stillUnlocked = remaining.length > 0;
        const next: ScopedDiscussionChannelState = {
          ...prev,
          enabled: true,
          oneShotWriteUnlocked: stillUnlocked,
          unlockedAt: stillUnlocked ? (prev.unlockedAt ?? now) : null,
          unlockedBotIds: remaining,
        };
        group.discussionState = next;
        group.updatedAt = now;
      } else if (kvDiscussion?.enabled) {
        const prevBotIds = Array.isArray(kvDiscussion.unlockedBotIds) ? kvDiscussion.unlockedBotIds : [];
        const remaining =
          consumeSet && prevBotIds.length > 0 ? prevBotIds.filter((id) => !consumeSet.has(id)) : [];
        const stillUnlocked = remaining.length > 0;
        const nextKv: ScopedDiscussionChannelState = {
          ...kvDiscussion,
          enabled: true,
          oneShotWriteUnlocked: stillUnlocked,
          unlockedAt: stillUnlocked ? (kvDiscussion.unlockedAt ?? now) : null,
          unlockedBotIds: remaining,
        };
        setThreadKvDiscussionState(store, threadId, nextKv);
      }
    };

    const turnPolicy: TurnPolicy = resolveTurnPolicy({
      userText: body.text,
      permissionMode: explicitPermissionMode,
      workflowTopMode:
        isExplicitNonDiscuss && body.workflowTopMode === "discuss" ? undefined : body.workflowTopMode,
      groupWorkflowTopMode: group?.workflowTopMode ?? null,
      discussion: effectiveDiscussion,
      groupDiscussion: (group?.discussionState as ScopedDiscussionChannelState | null) ?? null,
      groupApprovalPolicy: group?.approvalPolicy ?? null,
      ephemeral: Boolean(thread.ephemeral),
      threadReadOnly: Boolean(thread.readOnly),
      oneShotGreenlightGranted,
    });
    const effectiveTopMode: WorkflowTopMode = oneShotGreenlightGranted
      ? "execute"
      : resolveEffectiveWorkflowTopMode(group, {
          workflowTopMode:
            isExplicitNonDiscuss && body.workflowTopMode === "discuss" ? undefined : body.workflowTopMode,
          discussion: effectiveDiscussion,
          workflowMode: body.workflowMode,
          designFirst: explicitDesignFirst,
          rhythm: body.rhythmId !== undefined ? (activeRhythm ?? null) : undefined,
          permissionMode: explicitPermissionMode,
        });
    const isReadOnlyDiscussion = turnPolicy.collaborationMode === "discuss";
    const turnReadOnly: boolean = turnPolicy.readOnly;
    const turnAutoApprove: boolean | undefined = turnPolicy.autoApproveOverride;
    const isWorkflowNone = effectiveTopMode === "none";
    const suggestedSingleTurnUpgrade: "execute" | undefined =
      isReadOnlyDiscussion && turnPolicy.actionableBuildIntent ? "execute" : undefined;

    const effectiveLoopEnabled =
      !isReadOnlyDiscussion &&
      Boolean(body.loopEnabled !== undefined ? body.loopEnabled : (group?.loopEnabled ?? thread.loopEnabled));
    const effectiveLoopMaxRounds =
      body.loopMaxRounds !== undefined
        ? body.loopMaxRounds
        : (group?.loopMaxRounds !== undefined ? group.loopMaxRounds : thread.loopMaxRounds);

    const slashInv = parseSlashCommandInvocation(snap, threadId, body.text);
    const explicitMentionedBot = slashInv?.bot ?? findExplicitMentionedBot(snap, threadId, body.text);
    const repliedMsg = body.replyToId
      ? (snap.messagesByThread[threadId] ?? []).find((m) => m.id === body.replyToId)
      : undefined;
    const repliedToBot = Boolean(repliedMsg?.role === "bot" && repliedMsg.senderBotId);

    const effectiveRouting: GroupRecipientRouting | undefined =
      body.recipientRouting ?? group?.recipientRouting;
    const isModelPinned = Boolean(effectiveRouting && effectiveRouting.startsWith("model:"));
    const isMentionOnly = effectiveRouting === "mention_only";

    const effectiveWorkflowMode = body.workflowMode ?? group?.workflowMode ?? "chat";
    const activeWorkflow =
      !isReadOnlyDiscussion &&
      !isMentionOnly &&
      thread.kind === "group" &&
      group &&
      effectiveWorkflowMode === "orchestrated" &&
      group.activeWorkflowId &&
      !isModelPinned
        ? (snap.workflows ?? []).find((w) => w.id === group.activeWorkflowId && w.steps.length > 0)
        : undefined;
    const workflowFirstBot = activeWorkflow
      ? snap.bots.find((b) => b.id === activeWorkflow.steps[0]!.botId) ?? null
      : null;

    const kernelInitiatorId = senderUserId === snap.me.id ? LOCAL_USER_ID : senderUserId;
    const kernelPolicyMode: string | null =
      explicitPermissionMode === "full_auto"
        ? "full_auto"
        : explicitPermissionMode === "discuss"
          ? "read_only"
          : explicitPermissionMode === "approval" ||
              explicitPermissionMode === "review_each" ||
              explicitPermissionMode === "default"
            ? "confirm_plan"
            : isReadOnlyDiscussion
              ? "read_only"
              : activeRhythm?.approvalMode === "on" ||
                  activeRhythm?.requirePlanApproval ||
                  activeRhythm?.execution === "confirm_first" ||
                  activeWorkflow?.requirePlanApproval ||
                  activeWorkflow?.steps[0]?.requireApproval ||
                  group?.requirePlanApproval === true ||
                  group?.approvalPolicy === "strict"
                ? "confirm_plan"
                : null;
    const kernelTurnPolicy: KernelTurnPolicy = resolveKernelTurnPolicy({
      mode: kernelPolicyMode,
      kind: "chat",
      initiatorId: kernelInitiatorId,
      initiatorIsBot: false,
      parentTurnId: null,
      limits: null,
    });
    const kernelAllowsPlanApproval = kernelRequiresPlanApproval(kernelTurnPolicy);
    const effectiveRhythm: CoreWorkflowRhythm | undefined =
      activeRhythm && !kernelAllowsPlanApproval
        ? {
            ...activeRhythm,
            ...(activeRhythm.approvalMode === "on" || activeRhythm.requirePlanApproval
              ? { approvalMode: "off", requirePlanApproval: false }
              : { requirePlanApproval: false }),
            ...(activeRhythm.execution === "confirm_first" ? { execution: "direct" } : {}),
          }
        : activeRhythm;

    // Check for active mid-flight Live Task Card in this thread
    const activeLiveTaskLine = findActiveLiveTaskCardForThread(snap, threadId);
    const activeTaskCardBotId =
      activeLiveTaskLine?.liveTaskCard?.leadBotId || activeLiveTaskLine?.leadBotId || null;
    const isReplyingToActiveTaskLine = Boolean(
      activeLiveTaskLine &&
        body.replyToId &&
        (body.replyToId === activeLiveTaskLine.cardMessageId ||
          repliedMsg?.liveTaskCard?.taskLineId === activeLiveTaskLine.id ||
          (repliedMsg as (Message & { taskLineId?: string }) | undefined)?.taskLineId === activeLiveTaskLine.id),
    );
    const isExplicitlyMentioningTaskBot = Boolean(
      activeLiveTaskLine &&
        activeTaskCardBotId &&
        explicitMentionedBot?.id === activeTaskCardBotId,
    );
    const isExplicitSteerFlag = Boolean(
      activeLiveTaskLine &&
        typeof body.steerTaskLineId === "string" &&
        body.steerTaskLineId.trim() === activeLiveTaskLine.id,
    );
    const shouldSteerActiveLiveTaskLine = Boolean(
      activeLiveTaskLine &&
        body.text.trim() &&
        (isReplyingToActiveTaskLine || isExplicitlyMentioningTaskBot || isExplicitSteerFlag),
    );
    let midFlightSteeringPrefix = "";
    if (shouldSteerActiveLiveTaskLine && activeLiveTaskLine) {
      recordMidFlightSteeringNote(snap, activeLiveTaskLine.id, body.text);
      midFlightSteeringPrefix = [
        buildActiveLiveTaskCardSummary(activeLiveTaskLine),
        "[用户中途补充指令 / Mid-flight Steering]",
        "当前已有正在执行的任务卡，用户中途发送了新指示。请结合活跃任务卡状态响应用户：如需新增或调整子任务可直接调用 `spawn_workers`，或简短确认方向调整。",
      ].join("\n");
    }

    // Resolve responding bot via unified priority state machine BEFORE pushing userMsg
    // so replyToId lookup sees clean prior history
    const contextualCapsuleBotId =
      !isModelPinned &&
      !isMentionOnly &&
      !body.targetBotId &&
      !explicitMentionedBot &&
      !repliedToBot &&
      body.contextCapsule &&
      group?.defaultResponder?.kind === "bot"
        ? group.defaultResponder.botId
        : undefined;
    const bot = pickRespondingBot(snap, threadId, body.text, {
      explicitBotId:
        body.targetBotId ??
        (thread.kind !== "friend_dm" &&
        !isModelPinned &&
        !isMentionOnly &&
        !explicitMentionedBot &&
        !repliedToBot &&
        shouldSteerActiveLiveTaskLine &&
        activeLiveTaskLine?.liveTaskCard?.leadBotId
          ? activeLiveTaskLine.liveTaskCard.leadBotId
          : contextualCapsuleBotId),
      replyToId: body.replyToId,
      recipientRouting: effectiveRouting,
      workflowFirstBotId: workflowFirstBot?.id ?? null,
    });

    const safeAttachments = Array.isArray(body.attachments) ? body.attachments : undefined;
    thread.hidden = false;
    thread.lastMessagePreview = body.text || (safeAttachments?.length ? `[附件] ${safeAttachments[0]!.name}` : "");
    thread.lastMessageAt = now;

    const existingMsgs = snap.messagesByThread[threadId] ?? [];
    const safeClientMsgId =
      normalizedClientMsgId &&
      /^msg_[a-zA-Z0-9_-]{6,32}$/.test(normalizedClientMsgId) &&
      !existingMsgs.some((m) => m.id === normalizedClientMsgId)
        ? normalizedClientMsgId
        : null;
    const contextCapsules = sanitizeEditorCapsules(body.contextCapsules);
    const userMsg: Message & { clientMsgId?: string } = {
      id: safeClientMsgId ?? makeId("msg"), threadId, role: "user", senderUserId, senderName,
      kind: body.kind === "skill_share" && body.skillShare ? "skill_share" : "text",
      text: body.text, replyToId: body.replyToId ?? null,
      ...(normalizedClientMsgId ? { clientMsgId: normalizedClientMsgId } : {}),
      ...(safeAttachments?.length ? { attachments: safeAttachments } : {}),
      contextCapsule: body.contextCapsule ?? null,
      ...(contextCapsules ? { contextCapsules } : {}),
      skillShare: body.skillShare ?? null,
      createdAt: now,
    };
    (snap.messagesByThread[threadId] ??= []).push(userMsg);
    helpers.emitMessage(userMsg);

    // Natural-language greenlight for pending proposed workflow cards (e.g. "开工" / "做吧" / "批准执行" / "按这个做")
    if (isNaturalWorkflowGreenlight(body.text)) {
      const pendingProposedTl = (snap.taskLines ?? []).find(
        (tl) => tl.threadId === threadId && tl.liveTaskCard?.phase === "proposed",
      );
      if (pendingProposedTl) {
        return {
          response: { ok: true, message: userMsg, botMessages: [] as Message[], thread, reviewDiff: null },
          deferredAiList: [],
          deferredProposedStartTaskLineId: pendingProposedTl.id,
        };
      }
    }

    const matchedSlash = slashInv && bot && slashInv.bot?.id === bot.id ? slashInv.matchedCommand : null;
    let effectivePrompt = matchedSlash && slashInv ? slashInv.expandedPrompt : body.text;
    if (midFlightSteeringPrefix) {
      effectivePrompt = `${midFlightSteeringPrefix}\n\n[用户新消息]\n${effectivePrompt}`;
    }
    // Track 9 · capsules are authorized per executing bot inside startThreadAiRun (authorizeCapsulesForRun).
    const botMessages: Message[] = [];
    let createdReview: ReviewDiffItem | null = null;
    if (!bot) return { response: { ok: true, message: userMsg, botMessages, thread, reviewDiff: null }, deferredAiList: [] };

    // Never execute remote friend bots locally — let the P2P push deliver the @mention
    // to the bot's owner Mac, which executes the bot and syncs the reply back.
    if (bot.isRemoteFriendBot === true) {
      return { response: { ok: true, message: userMsg, botMessages, thread, reviewDiff: null }, deferredAiList: [] };
    }

    const isPrimaryAssistant = Boolean(snap.me.assistantBotId && bot.id === snap.me.assistantBotId);
    const isRealMembersOnlyTarget = isRealMembersOnlyAssistantBot(snap, bot);
    const busyElsewhere = !isPrimaryAssistant && Boolean(bot.busy && bot.activeThreadId && bot.activeThreadId !== threadId);
    const isGroup = thread.kind === "group";
    const project = thread.projectId ? snap.projects.find((p) => p.id === thread.projectId) : undefined;
    const botPerm = checkBotCallPermission({
      bot,
      callerUserId: senderUserId,
      projectId: thread.projectId,
      surface: "chat",
      isMultiPersonGroup: isGroup,
      shieldPrivateMem: settings.security.shieldPrivateMem,
    });

    if (!botPerm.allowed) {
      const cardRes = createActionCardAndNeedsYou(snap, helpers, {
        threadId,
        bot,
        kind: "permission_confirm",
        surface: botPerm.surface,
        targetName: bot.name,
        actionSummary: botPerm.reason,
        pendingOp: {
          kind: "bot_call_override",
          botId: bot.id,
          callerUserId: senderUserId,
          projectId: thread.projectId ?? null,
          blockedCode: "BOT_CALL_POLICY",
          blockedSurface: "chat",
          summary: botPerm.reason,
        },
      });
      botMessages.push(cardRes.message);
      return { response: { ok: true, message: userMsg, botMessages, thread, reviewDiff: null, actionCard: cardRes.card }, deferredAiList: [] };
    }

    if (busyElsewhere) {
      const canRunFrontDesk = process.env.THREE_PACE_TEST_MODE !== "1" || Boolean(execOpts?.customRunner);
      if (canRunFrontDesk) {
        const frontWorkflowSnapshot = resolveTurnWorkflowSnapshot(snap, threadId, {
          workflowTopMode: effectiveTopMode,
          discussion: effectiveDiscussion,
          workflowMode: body.workflowMode,
          designFirst: explicitDesignFirst,
          rhythm: isWorkflowNone ? null : effectiveRhythm,
          workflow: isWorkflowNone ? undefined : activeWorkflow,
          domain: detectPromptScoreboardDomain(body.text),
          permissionMode: explicitPermissionMode,
        });
        return {
          response: { ok: true, message: userMsg, botMessages, thread, reviewDiff: null },
          deferredAiList: [],
          deferredFrontReply: {
            bot: structuredClone(bot),
            userMsg,
            effectivePrompt,
            isGroup,
            workflowSnapshot: frontWorkflowSnapshot,
            steeringQueuedForWorker: false,
          },
        };
      }
      const noticeMsg: Message = {
        id: makeId("msg"),
        threadId,
        role: "system",
        kind: "text",
        text: `「${bot.name}」当前正在其他会话忙碌中，请稍后再试`,
        createdAt: Date.now(),
      };
      (snap.messagesByThread[threadId] ??= []).push(noticeMsg);
      helpers.emitMessage(noticeMsg);
      return {
        response: { ok: true, message: userMsg, botMessages, thread, reviewDiff: null },
        deferredAiList: [],
      };
    }

    const capsuleDoc = body.contextCapsule ? snap.docs.find((d) => d.id === body.contextCapsule?.targetId) : undefined;

    if (!isReadOnlyDiscussion && (body.text.includes("居中") || body.text.toLowerCase().includes("center")) && capsuleDoc?.kind === "sheet") {
      const docProj = capsuleDoc.projectId ? snap.projects.find((p) => p.id === capsuleDoc.projectId) : project;
      if (docProj) {
        const pp = checkProjectContentPolicy({ project: docProj, actorUserId: senderUserId, bot, action: "sheet_write" });
        if (!pp.allowed) {
          const cardRes = createActionCardAndNeedsYou(snap, helpers, {
            threadId,
            bot,
            kind: "permission_confirm",
            surface: "file_share",
            targetName: capsuleDoc.title,
            actionSummary: pp.reason,
            pendingOp: {
              kind: "project_policy_override",
              docId: capsuleDoc.id,
              projectId: docProj.id,
              botId: bot.id,
              callerUserId: senderUserId,
              blockedCode: "PROJECT_CONTENT_POLICY",
              blockedProjectAction: "sheet_write",
              resumeSheetCenter: true,
              selectionLabel: body.contextCapsule?.selectionLabel,
              summary: pp.reason,
            },
          });
          botMessages.push(cardRes.message);
          return { response: { ok: true, message: userMsg, botMessages, thread, reviewDiff: null, actionCard: cardRes.card }, deferredAiList: [] };
        }
      }
      const fa = checkFileAccess({ doc: capsuleDoc, userId: senderUserId, userProjectIds: getUserProjectIds(snap, senderUserId), requiredAccess: "write" });
      if (!fa.allowed) {
        const cardRes = createActionCardAndNeedsYou(snap, helpers, {
          threadId,
          bot,
          kind: "permission_confirm",
          surface: "file_share",
          targetName: capsuleDoc.title,
          actionSummary: fa.reason,
          pendingOp: {
            kind: "file_share_grant",
            docId: capsuleDoc.id,
            targetKind: "friend",
            targetId: senderUserId,
            callerUserId: senderUserId,
            projectId: capsuleDoc.projectId ?? thread.projectId ?? null,
            botId: bot.id,
            blockedCode: "FILE_ACCESS_REQUIRED",
            requiredAccess: "write",
            access: "write",
            resumeSheetCenter: true,
            selectionLabel: body.contextCapsule?.selectionLabel,
            summary: fa.reason,
          },
        });
        botMessages.push(cardRes.message);
        return { response: { ok: true, message: userMsg, botMessages, thread, reviewDiff: null, actionCard: cardRes.card }, deferredAiList: [] };
      }

      createdReview = applySheetCenterAndOps(snap, helpers, {
        doc: capsuleDoc, bot, threadId, align: "center",
        summary: `根据对话指令将《${capsuleDoc.title}》全部单元格居中对齐`,
      });
      const replyText = `已将《${capsuleDoc.title}》${body.contextCapsule?.selectionLabel ? `（含选区 ${body.contextCapsule.selectionLabel}）` : ""}所有单元格调整为居中对齐，并已在右侧生成可随时回滚的 Review Diff。`;
      const replyMsg: Message = { id: makeId("msg"), threadId, role: "bot", senderBotId: bot.id, senderName: bot.name, kind: "text", text: replyText, reviewDiffIds: [createdReview.id], contextCapsule: body.contextCapsule, createdAt: Date.now() };
      (snap.messagesByThread[threadId] ??= []).push(replyMsg);
      thread.lastMessagePreview = replyText;
      thread.lastMessageAt = replyMsg.createdAt;
      helpers.emitMessage(replyMsg);
      botMessages.push(replyMsg);
      consumeOneShotGreenlight();
      return { response: { ok: true, message: userMsg, botMessages, thread, reviewDiff: createdReview }, deferredAiList: [] };
    }

    let createdTaskLine: TaskLineItem | null = null;
    if (activeWorkflow && !isRealMembersOnlyTarget) {
      const firstStep = activeWorkflow.steps[0]!;
      const firstStepNeedsApproval = Boolean(firstStep.requireApproval && kernelAllowsPlanApproval);
      createdTaskLine = {
        id: makeId("tl"),
        threadId,
        title: `${activeWorkflow.name} · ${body.text.slice(0, 32)}`,
        status: firstStepNeedsApproval ? "waiting_user" : "running",
        leadBotId: bot.id,
        steps: activeWorkflow.steps.map((st, idx) => {
          const stBot = snap.bots.find((b) => b.id === st.botId);
          return {
            id: st.id || makeId("st"),
            title: st.title,
            status: idx === 0 ? (firstStepNeedsApproval ? "blocked" : "running") : "pending",
            assigneeName: stBot?.name ?? st.botId,
          };
        }),
        subagents: [],
        updatedAt: now,
      };
      snap.taskLines.unshift(createdTaskLine);

      const stepLines = activeWorkflow.steps
        .map((st, idx) => {
          const stBotName = snap.bots.find((b) => b.id === st.botId)?.name ?? st.botId;
          return `${idx + 1}. [${stBotName}] ${st.title}${st.instruction ? `：${st.instruction}` : ""}${st.requireApproval && kernelAllowsPlanApproval ? "（需人工审批）" : ""}`;
        })
        .join("\n");

      if (firstStepNeedsApproval) {
        const cardRes = createActionCardAndNeedsYou(snap, helpers, {
          threadId,
          bot,
          kind: "execution_plan",
          surface: "file_share",
          targetName: `${activeWorkflow.name} · 第 1 步「${firstStep.title}」`,
          actionSummary: firstStep.instruction || `请确认后由 ${bot.name} 启动「${activeWorkflow.name}」`,
          approvalScope: "business",
          requesterUserId: body.senderUserId ?? snap.me.id,
          requesterName: body.senderName ?? undefined,
          pendingOp: {
            kind: "execution_plan_resume",
            botId: bot.id,
            legacyWorkflowId: activeWorkflow.id,
            legacyWorkflowStepIndex: 0,
            parentTaskLineId: createdTaskLine.id,
            taskStepId: createdTaskLine.steps[0]?.id ?? null,
            handoffDepth: 0,
            senderUserId: body.senderUserId ?? snap.me.id,
            summary: firstStep.instruction || `启动工作流「${activeWorkflow.name}」第 1 步`,
          },
        });
        cardRes.card.planSteps = activeWorkflow.steps.map((st) => st.title);
        botMessages.push(cardRes.message);
        return {
          response: {
            ok: true,
            message: userMsg,
            botMessages,
            thread,
            reviewDiff: null,
            actionCard: cardRes.card,
            taskLine: createdTaskLine,
          },
          deferredAiList: [],
        };
      }

      const secondStep = activeWorkflow.steps[1];
      const nextBotName = secondStep
        ? (snap.bots.find((b) => b.id === secondStep.botId)?.name ?? secondStep.botId)
        : null;
      const handoffNote = secondStep
        ? `请在完成第 1 步（${firstStep.title}）后输出结构化交接结论给 @${nextBotName} 执行第 2 步（${secondStep.title}）。`
        : "你是该工作流的最终执行步骤，请输出完整结论。";
      effectivePrompt = `[Orchestrated Workflow: ${activeWorkflow.name}]\n${stepLines}\n\n当前步骤指令（第 1 步 · ${firstStep.title}）：${firstStep.instruction}\n${handoffNote}\n\n[用户请求]\n${effectivePrompt}`;
    }

    const invokedSkillsResult = extractInvokedSkills(snap, body.text);
    const invokedSkills = invokedSkillsResult.skills;
    if (invokedSkills.length > 0) {
      recordSkillUsage(store, invokedSkills.map((s) => s.id));
    }

    // Capture per-turn workflow snapshot at message dispatch time so later room mode switches never corrupt in-flight turns.
    // When target is a personal assistant with dispatchScope === "real_members_only", bypass server-side task_card /
    // orchestrator / workflow-net spawning so it runs directly as a lightweight read-only coordination turn.
    const baseTurnWorkflowSnapshot: TurnWorkflowSnapshot = resolveTurnWorkflowSnapshot(snap, threadId, {
      workflowTopMode: isRealMembersOnlyTarget ? "none" : effectiveTopMode,
      discussion: isRealMembersOnlyTarget ? null : effectiveDiscussion,
      workflowMode: isRealMembersOnlyTarget ? "chat" : body.workflowMode,
      designFirst: isRealMembersOnlyTarget ? undefined : explicitDesignFirst,
      rhythm: isWorkflowNone || isRealMembersOnlyTarget ? null : effectiveRhythm,
      workflow: isWorkflowNone || isRealMembersOnlyTarget ? undefined : activeWorkflow,
      domain: detectPromptScoreboardDomain(body.text),
      permissionMode: explicitPermissionMode,
    });
    const turnWorkflowSnapshot: TurnWorkflowSnapshot = isRealMembersOnlyTarget
      ? {
          ...baseTurnWorkflowSnapshot,
          mode: "solo",
          specSplit: "off",
          approvalMode: "off",
          workflowTopMode: "none",
        }
      : baseTurnWorkflowSnapshot;

    const isWorkflowOrchestrated =
      !isReadOnlyDiscussion &&
      !isWorkflowNone &&
      !isRealMembersOnlyTarget &&
      isWorkflowOrchestratedTurn(turnWorkflowSnapshot);
    const isDispatchMode =
      !isReadOnlyDiscussion &&
      !isWorkflowNone &&
      !isRealMembersOnlyTarget &&
      (activeRhythm?.workMode === "dispatch" ||
        activeRhythm?.workMode === "parallel" ||
        activeRhythm?.workMode === "self_claim" ||
        activeRhythm?.workMode === "blind");
    const dispatchStrategy: CoreWorkflowRhythm["dispatchStrategy"] =
      activeRhythm?.workMode === "blind"
        ? "arena"
        : activeRhythm?.workMode === "self_claim"
          ? "pool"
          : activeRhythm?.workMode === "parallel"
            ? "parallel"
            : (activeRhythm?.dispatchStrategy ?? "auto");
    const isArenaDispatch = !isWorkflowOrchestrated && !isModelPinned && isDispatchMode && dispatchStrategy === "arena";
    const isLeadDispatchMode = !isWorkflowOrchestrated && !isModelPinned && isDispatchMode && !isArenaDispatch;
    const isNarrowSoloDocEdit = Boolean(
      body.contextCapsule &&
        body.text.trim().length <= 48 &&
        /(改一下|改个错别字|错别字|改一句|居中|润色这句|typo)/i.test(body.text),
    );

    const promptPrefixes: string[] = [];
    if (isReadOnlyDiscussion && !isRealMembersOnlyTarget) {
      promptPrefixes.push(buildTurnPolicyDirective(turnPolicy));
    } else if (!isWorkflowNone && !isRealMembersOnlyTarget && effectiveRhythm) {
      promptPrefixes.push(buildCoreRhythmDirective(effectiveRhythm, explicitDesignFirst, kernelTurnPolicy));
      if (isLeadDispatchMode && isGroup && group && group.memberBotIds.length >= 2 && !isNarrowSoloDocEdit) {
        const peerBots = snap.bots.filter(
          (b) => group.memberBotIds.includes(b.id) && b.id !== bot.id,
        );
        if (peerBots.length > 0) {
          promptPrefixes.push(
            [
              "[可派单群成员与并行委派指令]",
              `当前群内可协作的成员：${peerBots.map((p) => `@${p.name}（${p.title}）`).join("、")}`,
              "如果当前任务可以拆分为适合不同成员的分工子任务，请务必在回复中逐行明确委派，格式为：",
              "@BotName 任务说明",
              "系统会自动解析这些「@成员名 任务说明」行并并发唤醒对应成员并行执行。",
            ].join("\n"),
          );
        }
      }
    }
    if (!isWorkflowNone && !isRealMembersOnlyTarget) {
      const thinkingDiscipline = buildThinkingDisciplineDirective(snap, threadId, turnWorkflowSnapshot);
      if (thinkingDiscipline) {
        promptPrefixes.push(thinkingDiscipline);
      }
    }
    if (promptPrefixes.length > 0) {
      effectivePrompt = `${promptPrefixes.join("\n\n")}\n\n[用户消息]\n${effectivePrompt}`;
    }

    // Parallel read-only discussion (non-workflow)
    let respondingBots: Bot[] = [bot];
    if (
      !isModelPinned &&
      ((isReadOnlyDiscussion && effectiveDiscussion?.style === "parallel") || isArenaDispatch) &&
      isGroup &&
      group &&
      !body.targetBotId &&
      !explicitMentionedBot &&
      !repliedToBot
    ) {
      const candidateGroupBots = snap.bots.filter(
        (b) =>
          group.memberBotIds.includes(b.id) &&
          b.id !== bot.id &&
          b.isRemoteFriendBot !== true &&
          !isRealMembersOnlyAssistantBot(snap, b) &&
          !(b.id !== snap.me.assistantBotId && b.busy && b.activeThreadId && b.activeThreadId !== threadId),
      );
      const sortedPeers = [
        ...candidateGroupBots.filter((b) => !b.busy),
        ...candidateGroupBots.filter((b) => b.busy),
      ];
      for (const peer of sortedPeers) {
        if (respondingBots.length >= 3) break;
        const peerPerm = checkBotCallPermission({
          bot: peer,
          callerUserId: senderUserId,
          projectId: thread.projectId,
          surface: "chat",
          isMultiPersonGroup: isGroup,
          shieldPrivateMem: settings.security.shieldPrivateMem,
        });
        if (peerPerm.allowed) {
          respondingBots.push(peer);
        }
      }
    }

    const useRealAsyncRun = process.env.THREE_PACE_TEST_MODE !== "1" || Boolean(execOpts?.customRunner);

    if (isArenaDispatch && respondingBots.length >= 2 && !createdTaskLine) {
      createdTaskLine = {
        id: makeId("tl"),
        threadId,
        title: `盲选对比 · ${body.text.replace(/\s+/g, " ").trim().slice(0, 32)}`,
        status: useRealAsyncRun ? "running" : "done",
        leadBotId: bot.id,
        steps: respondingBots.map((rb) => ({
          id: makeId("st"),
          title: `${rb.name} 独立作答`,
          status: useRealAsyncRun ? "pending" : "done",
          assigneeName: rb.name,
        })),
        subagents: respondingBots.slice(1).map((rb) => ({
          id: makeId("sub"),
          role: rb.title || rb.name,
          botId: rb.id,
          status: useRealAsyncRun ? "running" : "done",
          summary: `盲选独立候选 · ${rb.name}`,
          startedAt: now,
        })),
        progressPct: useRealAsyncRun ? 0 : 100,
        createdAt: now,
        completedAt: useRealAsyncRun ? null : now,
        source: "live",
        updatedAt: now,
      };
      snap.taskLines.unshift(createdTaskLine);
    }

    if (
      process.env.THREE_PACE_TEST_MODE !== "1" &&
      !execOpts?.customRunner &&
      !isReadOnlyDiscussion &&
      !isRealMembersOnlyTarget &&
      !bot.isRemoteFriendBot &&
      !activeWorkflow &&
      !createdTaskLine
    ) {
      const nlWorkflowSpec = detectExplicitWorkflowDirective(body.text);
      const hasActiveWfRun = nlWorkflowSpec
        ? listWorkflowNetRuns(store, { threadId }).some(
            (r) => r.status === "running" || r.status === "waiting_gate",
          )
        : false;
      if (nlWorkflowSpec && !hasActiveWfRun) {
        consumeOneShotGreenlight();
        return {
          response: {
            ok: true,
            message: userMsg,
            botMessages,
            thread,
            reviewDiff: null,
            ...(suggestedSingleTurnUpgrade ? { suggestedSingleTurnUpgrade } : {}),
          },
          deferredAiList: [],
          deferredEphemeralWorkflow: {
            spec: nlWorkflowSpec,
            threadId,
            projectId: thread.projectId ?? null,
            triggerInput: body.text,
            requesterUserId: senderUserId,
            requesterName: senderName,
          },
        };
      }
    }

    if (useRealAsyncRun) {
      // Compute per-bot readOnly BEFORE consuming scoped greenlight so Bot A's unlock never leaks to Bot B.
      const perBotReadOnly = new Map<string, boolean>();
      for (const rb of respondingBots) {
        const rbPolicy = resolveTurnPolicy({
          userText: body.text,
          permissionMode: explicitPermissionMode,
          workflowTopMode:
            isExplicitNonDiscuss && body.workflowTopMode === "discuss" ? undefined : body.workflowTopMode,
          groupWorkflowTopMode: group?.workflowTopMode ?? null,
          discussion: effectiveDiscussion,
          groupDiscussion: (group?.discussionState as ScopedDiscussionChannelState | null) ?? null,
          ephemeral: Boolean(thread.ephemeral),
          threadReadOnly: Boolean(thread.readOnly),
          botId: rb.id,
          oneShotGreenlightGranted:
            explicitPermissionMode !== "discuss" &&
            isDiscussionApprovalMode &&
            (explicitGreenlightPhrase || isBotGreenlightUnlocked(effectiveDiscussion, rb.id)),
          realMembersOnly: isRealMembersOnlyAssistantBot(snap, rb),
        });
        perBotReadOnly.set(rb.id, rbPolicy.readOnly);
      }
      // Synchronously consume one-shot greenlight before releasing store.mutate so a concurrent
      // second message sent while this turn is running cannot also escape read-only mode.
      consumeOneShotGreenlight(respondingBots.map((rb) => rb.id));
      const initialVisitedIds = respondingBots.map((rb) => rb.id);
      return {
        response: {
          ok: true,
          message: userMsg,
          botMessages,
          thread,
          reviewDiff: null,
          ...(createdTaskLine ? { taskLine: createdTaskLine } : {}),
          ...(suggestedSingleTurnUpgrade ? { suggestedSingleTurnUpgrade } : {}),
        },
        deferredAiList: respondingBots.map((rb, idx) => {
          const skillPrefix = buildInvokedSkillsPromptPrefix(invokedSkills, rb);
          const promptForBot = skillPrefix ? `${skillPrefix}\n\n${effectivePrompt}` : effectivePrompt;
          const assignedStepId =
            createdTaskLine && isArenaDispatch
              ? (createdTaskLine.steps[idx]?.id ?? null)
              : createdTaskLine && idx === 0
                ? (createdTaskLine.steps[0]?.id ?? null)
                : null;
          const rbIsRealMembersOnly = isRealMembersOnlyAssistantBot(snap, rb);
          const rbReadOnly = rbIsRealMembersOnly ? true : (perBotReadOnly.get(rb.id) ?? turnReadOnly);
          return {
            bot: structuredClone(rb),
            userMsg,
            effectivePrompt: promptForBot,
            isGroup,
            allowConcurrentInThread:
              respondingBots.length > 1 ||
              isGroup ||
              rb.id === snap.me.assistantBotId ||
              (typeof rb.maxConcurrency === "number" ? rb.maxConcurrency > 1 : true),
            taskLineId: rbIsRealMembersOnly ? null : (createdTaskLine?.id ?? null),
            taskStepId: rbIsRealMembersOnly ? null : assignedStepId,
            trackTaskLine: rbIsRealMembersOnly ? false : undefined,
            senderUserId,
            isDispatchMode: rbIsRealMembersOnly ? false : isDispatchMode,
            isWorkflowOrchestrated: rbIsRealMembersOnly ? false : isWorkflowOrchestrated,
            legacyWorkflowId: rbIsRealMembersOnly ? null : (activeWorkflow?.id ?? null),
            legacyWorkflowStepIndex: rbIsRealMembersOnly ? undefined : (activeWorkflow ? 0 : undefined),
            dispatchStrategy,
            leadBotId: bot.id,
            initialVisitedIds,
            workflowSnapshot: turnWorkflowSnapshot,
            readOnly: rbReadOnly,
            permissionMode: explicitPermissionMode,
            autoApprove: rbIsRealMembersOnly ? false : turnAutoApprove,
            needsStartApproval: !rbIsRealMembersOnly && rbReadOnly ? true : undefined,
            triggeredByUserId: !rbIsRealMembersOnly && rbReadOnly ? senderUserId : undefined,
            relockGreenlightAfterTurn: false,
            loopEnabled: !rbIsRealMembersOnly && effectiveLoopEnabled && idx === 0,
            loopMaxRounds: effectiveLoopMaxRounds,
          };
        }),
      };
    }

    // Synchronous test-mode delivery: auto re-lock oneShotWriteUnlocked after delivery while keeping enabled=true
    consumeOneShotGreenlight(respondingBots.map((rb) => rb.id));

    const projHint = project ? `（遵循《${project.name}》共享规范）` : "";
    const capsuleHint = capsuleDoc ? `已读取关联资产《${capsuleDoc.title}》。` : "";
    const privHint = !isGroup && botPerm.effectiveMemory?.ownerPrivate ? "（私聊上下文已就绪）" : "";
    const cmdHint = matchedSlash ? `已触发指令 /${matchedSlash.command}（${effectivePrompt.slice(0, 80)}）。` : "";
    const skillHint =
      invokedSkills.length > 0
        ? `已调用技能 ${invokedSkills.map((s) => `/${s.slug}（${s.name}）`).join("、")}。`
        : "";
    const wfHint = activeWorkflow
      ? `已按编排工作流《${activeWorkflow.name}》启动第 1 步「${activeWorkflow.steps[0]!.title}」。`
      : "";
    const rhythmHint = !isReadOnlyDiscussion && activeRhythm ? `【工作流节奏：${activeRhythm.name}】` : "";
    const discHint =
      isReadOnlyDiscussion && effectiveDiscussion
        ? `【只读讨论模式 · ${effectiveDiscussion.style}】本轮暂不修改文件、文档或后台数据（保留底层真实读写能力），仅输出独立分析观点：`
        : "";

    for (let idx = 0; idx < respondingBots.length; idx++) {
      const rBot = respondingBots[idx]!;
      const replyText = isReadOnlyDiscussion
        ? `${rBot.name} ${projHint}${discHint}${capsuleHint}基于当前上下文给出只读分析结论（不执行任何写入或文件变更）。`
        : `${rBot.name} 收到${projHint}：${rhythmHint}${wfHint}${cmdHint}${skillHint}${capsuleHint}${privHint}我已结合当前上下文完成核对，如需修改表格对齐或写入后台可随时直接指示。`;
      const replyMsg: Message = {
        id: makeId("msg"),
        threadId,
        role: "bot",
        senderBotId: rBot.id,
        senderName: rBot.name,
        kind: "text",
        text: replyText,
        replyToId: userMsg.id,
        contextCapsule: body.contextCapsule ?? null,
        ...(isReadOnlyDiscussion ? { needsStartApproval: true, triggeredByUserId: senderUserId } : {}),
        createdAt: Date.now() + idx,
      };
      (snap.messagesByThread[threadId] ??= []).push(replyMsg);
      if (createdTaskLine && !createdTaskLine.cardMessageId) {
        createdTaskLine.cardMessageId = replyMsg.id;
      }
      thread.lastMessagePreview = replyText;
      thread.lastMessageAt = replyMsg.createdAt;
      helpers.emitMessage(replyMsg);
      botMessages.push(replyMsg);
    }

    return {
      response: {
        ok: true,
        message: userMsg,
        botMessages,
        thread,
        reviewDiff: null,
        ...(createdTaskLine ? { taskLine: createdTaskLine } : {}),
        ...(suggestedSingleTurnUpgrade ? { suggestedSingleTurnUpgrade } : {}),
      },
      deferredAiList: [],
    };
  });

  if ("botMessages" in tx.response && Array.isArray(tx.response.botMessages) && tx.response.botMessages.length > 0) {
    for (const syncBotMsg of tx.response.botMessages) {
      pushMessageToP2pIfRegistered(store, threadId, syncBotMsg);
    }
  }

  if ("actionCard" in tx.response && tx.response.actionCard) {
    const snapNow = store.getSnapshot();
    if (isLocalUserEligibleApprover(snapNow, tx.response.actionCard.eligibleApproverIds)) {
      void notifyPairedMobiles({ kind: "approval", threadId }, { baseDir: store.dataDir }).catch(() => {});
    }
  } else if ("botMessages" in tx.response && Array.isArray(tx.response.botMessages) && tx.response.botMessages.length > 0) {
    const snapNow = store.getSnapshot();
    const lastBotMsg = tx.response.botMessages[tx.response.botMessages.length - 1];
    const pushThread = snapNow.threads.find((t) => t.id === threadId);
    if (lastBotMsg?.kind === "task_card" || lastBotMsg?.liveTaskCard) {
      const cardPush = formatTaskCardPushNotification(lastBotMsg, {
        isGroup: pushThread?.kind === "group",
        threadTitle: pushThread?.title,
      });
      if (cardPush && !shouldSkipMutedGroupNotification(snapNow, threadId, cardPush.body, cardPush.kind)) {
        void notifyPairedMobiles(
          { kind: cardPush.kind, threadId, title: cardPush.title, body: cardPush.body },
          { baseDir: store.dataDir },
        ).catch(() => {});
      }
    } else {
      const lastText = lastBotMsg?.text;
      const pushKind = classifyMessagePushKind(lastText, snapNow.me.name);
      if (!shouldSkipMutedGroupNotification(snapNow, threadId, lastText, pushKind)) {
        const senderLabel = lastBotMsg?.senderName?.trim() || pushThread?.title || "3pace";
        const cleanPreview = (lastText ?? "").replace(/\s+/g, " ").trim().slice(0, 90) || "收到一条新消息";
        const pushTitle = pushThread?.kind === "group" && pushThread.title ? pushThread.title : senderLabel;
        const pushBody = pushThread?.kind === "group" ? `${senderLabel}：${cleanPreview}` : cleanPreview;
        void notifyPairedMobiles(
          { kind: pushKind, threadId, title: pushTitle, body: pushBody },
          { baseDir: store.dataDir },
        ).catch(() => {});
      }
    }
  }

  if ("deferredProposedStartTaskLineId" in tx && tx.deferredProposedStartTaskLineId) {
    startProposedWorkflow(store, tx.deferredProposedStartTaskLineId);
    return tx.response;
  }

  if ("deferredEphemeralWorkflow" in tx && tx.deferredEphemeralWorkflow) {
    const wfJob = tx.deferredEphemeralWorkflow;
    const snapNow = store.getSnapshot();
    const ws = resolveThreadExecutionWorkspace(snapNow, wfJob.threadId);
    const executor = buildRealWorkflowAgentExecutorForStore(store, false);
    void startEphemeralWorkflowNetRun(
      store,
      {
        name: wfJob.spec.name,
        description: wfJob.spec.description,
        nodes: wfJob.spec.nodes,
        edges: wfJob.spec.edges,
        threadId: wfJob.threadId,
        projectId: wfJob.projectId,
        createdBy: "user",
      },
      {
        threadId: wfJob.threadId,
        requesterUserId: wfJob.requesterUserId,
        requesterName: wfJob.requesterName,
        triggerInput: wfJob.triggerInput,
        dryRun: false,
        async: true,
        ...(ws.cwd ? { cwd: ws.cwd } : {}),
        ...(executor ? { executeAgentNode: executor } : {}),
      },
    );
    return tx.response;
  }

  if ("deferredFrontReply" in tx && tx.deferredFrontReply) {
    const front = tx.deferredFrontReply;
    const boundFrontRunner = execOpts?.customRunner
      ? (ctx: {
          signal: AbortSignal;
          onDelta: (delta: string) => void;
          userPrompt: string;
          systemContext: string;
          dynamicContext?: string;
          readOnly?: boolean;
          sessionRole?: "worker" | "front";
          onSpawnPid?: (pid: number | null) => void;
        }) => execOpts.customRunner!({ ...ctx, bot: front.bot, threadId })
      : undefined;
    const frontPlaceholder = startThreadAiRun(store, {
      threadId,
      bot: front.bot,
      userMsg: front.userMsg,
      promptText: front.effectivePrompt,
      isGroup: front.isGroup,
      contextCapsule: body.contextCapsule ?? null,
      allowConcurrentInThread: true,
      sessionRole: "front",
      deliveryKind: "ack",
      readOnly: true,
      trackTaskLine: false,
      steeringQueuedForWorker: front.steeringQueuedForWorker,
      workflowSnapshot: front.workflowSnapshot,
      customRunner: boundFrontRunner,
      onTurnComplete: (info) => {
        const cleanup = finalizeCompletedBotTurn(store, {
          threadId: info.threadId,
          botId: info.bot.id,
          botMessageId: info.botMessageId,
          checkDuplicate: true,
        });
        if (!cleanup.removed) {
          pushCompletedBotMessageToP2p(store, info);
        }
      },
    });
    tx.response.botMessages.push(frontPlaceholder);
    return tx.response;
  }

  for (const deferred of tx.deferredAiList) {
    let runTaskLineId = deferred.taskLineId;
    let runPrompt = deferred.effectivePrompt;
    if ("loopEnabled" in deferred && deferred.loopEnabled) {
      const startedLoop = startThreadLoop(store, {
        threadId,
        botId: deferred.bot.id,
        goalPrompt: body.text,
        maxRounds: deferred.loopMaxRounds,
        taskLineId: deferred.taskLineId,
      });
      runTaskLineId = startedLoop.taskLineId;
      runPrompt = `${startedLoop.roundPrompt}\n\n${deferred.effectivePrompt}`;
    }
    const isAssistantBot = isPrimaryAssistantBot(store, deferred.bot.id);
    const botMaxConcurrency = getBotMaxConcurrency(store, deferred.bot.id);
    const canAcceptConcurrentInDm = isAssistantBot || botMaxConcurrency > 1;

    const immediatePlaceholder = scheduleBotTurnWithHandoff(
      store,
      threadId,
      deferred.bot,
      deferred.userMsg,
      {
        isGroup: deferred.isGroup,
        allowConcurrentInThread: deferred.allowConcurrentInThread || deferred.isGroup || canAcceptConcurrentInDm,
        taskLineId: runTaskLineId,
        taskStepId: deferred.taskStepId,
        trackTaskLine: deferred.trackTaskLine,
        promptText: runPrompt,
        workflowSnapshot: deferred.workflowSnapshot,
        readOnly: deferred.readOnly,
        permissionMode: deferred.permissionMode,
        autoApprove: deferred.autoApprove,
        needsStartApproval: deferred.needsStartApproval,
        triggeredByUserId: deferred.triggeredByUserId,
        relockGreenlightAfterTurn: deferred.relockGreenlightAfterTurn,
        ...(body.reuseMessageId ? { reuseMessageId: body.reuseMessageId } : {}),
        ...(body.resumeMode ? { resumeMode: body.resumeMode } : {}),
      },
      {
        handoffDepth: 0,
        visitedBotIds: new Set(deferred.initialVisitedIds),
        senderUserId: deferred.senderUserId,
        contextCapsule: body.contextCapsule ?? null,
        isDispatchMode: deferred.isDispatchMode,
        isWorkflowOrchestrated: deferred.isWorkflowOrchestrated,
        legacyWorkflowId: deferred.legacyWorkflowId ?? null,
        legacyWorkflowStepIndex: deferred.legacyWorkflowStepIndex,
        dispatchStrategy: deferred.dispatchStrategy,
        leadBotId: deferred.leadBotId,
        parentTaskLineId: runTaskLineId,
        customRunner: execOpts?.customRunner,
      },
    );
    if (immediatePlaceholder) {
      tx.response.botMessages.push(immediatePlaceholder);
    }
  }
  return tx.response;
}

function normalizeApproverNodeId(raw?: string | null): string {
  if (!raw || typeof raw !== "string") return "";
  return raw.trim().replace(/^iroh:\/\//i, "").split(/[?#/]/)[0]?.trim().toLowerCase() ?? "";
}

function isLocalUserEligibleApprover(
  snap: ReturnType<ThreePaceStore["getSnapshot"]>,
  eligibleApproverIds?: string[] | null,
): boolean {
  if (!Array.isArray(eligibleApproverIds) || eligibleApproverIds.length === 0) return true;
  const localAliases = new Set<string>(["me"]);
  if (snap.me.id) localAliases.add(snap.me.id);
  const localNorm = normalizeApproverNodeId(snap.me.irohNodeId);
  if (localNorm) localAliases.add(localNorm);
  return eligibleApproverIds.some((id) => {
    const clean = id.trim();
    if (!clean) return false;
    if (localAliases.has(clean)) return true;
    const norm = normalizeApproverNodeId(clean);
    return Boolean(norm && localAliases.has(norm));
  });
}

export function resolveActionCard(
  store: ThreePaceStore,
  cardId: string,
  resolution: Exclude<ActionCardPayload["status"], "pending">,
  actor?: { actorId?: string; actorName?: string },
) {
  const tx = store.mutate("action_card_resolved", (snap, helpers) => {
    let targetMsg: Message | undefined;
    for (const msgs of Object.values(snap.messagesByThread)) {
      const found = msgs.find((m) => m.actionCard?.id === cardId);
      if (found) { targetMsg = found; break; }
    }
    if (!targetMsg || !targetMsg.actionCard) {
      const orphanNow = Date.now();
      snap.needsYou = (snap.needsYou ?? []).filter(
        (n) => n.actionCardId !== cardId && n.id !== cardId,
      );
      const orphanCard: ActionCardPayload = {
        id: cardId,
        kind: "permission_confirm",
        status: resolution,
        botId: "",
        botName: "",
        surface: "file_share",
        targetName: "",
        actionSummary: "已清理失效的待办审批项",
        resolvedAt: orphanNow,
      };
      return {
        result: {
          ok: true,
          cleanedOrphan: true,
          actionCard: orphanCard,
          continuationMessage: null as Message | null,
          reviewDiff: null as ReviewDiffItem | null,
        },
        silentResume: null,
        p2pMessages: [] as Array<{ threadId: string; message: Message }>,
      };
    }

    const now = Date.now();
    const card = targetMsg.actionCard;
    const cardThread = snap.threads.find((t) => t.id === targetMsg.threadId);
    let bot = snap.bots.find((b) => b.id === card.botId);

    // Determine current actor identity & aliases
    const actorId = actor?.actorId?.trim() || "me";
    const isLocalMe = actorId === "me" || actorId === snap.me.id;
    const actorFriend = !isLocalMe ? snap.friends.find((f) => f.id === actorId) : undefined;
    const actorName =
      actor?.actorName?.trim() ||
      (isLocalMe ? snap.me.name : (actorFriend?.name ?? actorId));

    const actorAliases = new Set<string>([actorId]);
    if (isLocalMe) {
      actorAliases.add("me");
      if (snap.me.id) actorAliases.add(snap.me.id);
      const localNorm = normalizeApproverNodeId(snap.me.irohNodeId);
      if (localNorm) actorAliases.add(localNorm);
    } else if (actorFriend?.irohNodeId) {
      const friendNorm = normalizeApproverNodeId(actorFriend.irohNodeId);
      if (friendNorm) actorAliases.add(friendNorm);
    } else {
      const rawNorm = normalizeApproverNodeId(actorId);
      if (rawNorm) actorAliases.add(rawNorm);
    }

    const isBotOwnerAction =
      !card.permissionDomain &&
      Boolean(bot && !bot.isRemoteFriendBot && (isLocalMe || actorId === bot.ownerId));

    // Enforce eligibleApproverIds / ownerNodeId
    if (Array.isArray(card.eligibleApproverIds) && card.eligibleApproverIds.length > 0) {
      const isEligible = card.eligibleApproverIds.some((id) => {
        const clean = id.trim();
        if (!clean) return false;
        if (actorAliases.has(clean)) return true;
        const norm = normalizeApproverNodeId(clean);
        return Boolean(norm && actorAliases.has(norm));
      });
      if (!isEligible && !isBotOwnerAction) {
        const err = new Error("你没有该项操作的审批权限") as Error & { status?: number };
        err.status = 403;
        throw err;
      }
    } else if (card.ownerNodeId) {
      const cardOwnerNorm = normalizeApproverNodeId(card.ownerNodeId);
      if (cardOwnerNorm && !actorAliases.has(cardOwnerNorm) && !isBotOwnerAction) {
        const err = new Error("你没有该项操作的审批权限") as Error & { status?: number };
        err.status = 403;
        throw err;
      }
    }

    // Multisig approval support: accumulate distinct approvals until requiredApprovals is met
    const isApprovalResolution =
      resolution === "approved_once" ||
      resolution === "approved_always" ||
      resolution === "approved_session";
    const requiredApprovals =
      typeof card.requiredApprovals === "number" && card.requiredApprovals > 1
        ? Math.floor(card.requiredApprovals)
        : 1;

    if (isApprovalResolution && requiredApprovals > 1) {
      const approvals = (card.approvals ??= []);
      if (!approvals.some((a) => a.actorId === actorId)) {
        approvals.push({ actorId, actorName, approvedAt: now });
      }
      if (approvals.length < requiredApprovals) {
        card.status = "pending";
        return {
          result: {
            ok: true,
            actionCard: card,
            continuationMessage: null as Message | null,
            reviewDiff: null as ReviewDiffItem | null,
            awaitingMoreApprovals: true,
            approvalsCount: approvals.length,
            requiredApprovals,
          },
          silentResume: null,
          p2pMessages: [{ threadId: targetMsg.threadId, message: structuredClone(targetMsg) }],
        };
      }
    }

    card.status = resolution;
    card.resolvedAt = now;
    snap.needsYou = snap.needsYou.filter((n) => n.actionCardId !== cardId && n.id !== cardId);
    const pendingOp = helpers.popCardOp(cardId);
    if (pendingOp?.botId && pendingOp.botId !== card.botId) {
      bot = snap.bots.find((b) => b.id === pendingOp.botId) ?? bot;
    }

    // Orthogonal execution_plan ActionCard: silent resume without inserting any fake user message!
    if (card.kind === "execution_plan") {
      const isApproved =
        resolution === "approved_once" ||
        resolution === "approved_session" ||
        resolution === "approved_always";

      const p2pMessages: Array<{ threadId: string; message: Message }> = [
        { threadId: targetMsg.threadId, message: structuredClone(targetMsg) },
      ];

      for (const tl of snap.taskLines) {
        const matchesTaskLine = pendingOp?.parentTaskLineId
          ? tl.id === pendingOp.parentTaskLineId
          : tl.threadId === targetMsg.threadId;
        if (matchesTaskLine && (tl.status === "waiting_user" || tl.status === "running")) {
          for (const st of tl.steps) {
            if (st.status === "blocked") {
              st.status = isApproved ? "running" : "pending";
            }
          }
          if (isApproved) {
            tl.status = "running";
          } else if (resolution === "denied") {
            tl.status = "failed";
            tl.completedAt = now;
          }
          if (tl.liveTaskCard) {
            if (isApproved) {
              tl.liveTaskCard.phase = "running";
              tl.liveTaskCard.approvalRequired = false;
            } else if (resolution === "denied") {
              tl.liveTaskCard.phase = "cancelled";
              tl.liveTaskCard.approvalRequired = false;
            }
            tl.liveTaskCard.updatedAt = now;
            const tCardMsg = (snap.messagesByThread[targetMsg.threadId] ?? []).find(
              (m) => m.liveTaskCard?.taskLineId === tl.id,
            );
            if (tCardMsg) {
              tCardMsg.kind = "task_card";
              tCardMsg.liveTaskCard = structuredClone(
                mergeLiveTaskCardPayloads(tCardMsg.liveTaskCard, tl.liveTaskCard),
              );
              helpers.emitMessage(tCardMsg);
              p2pMessages.push({ threadId: targetMsg.threadId, message: structuredClone(tCardMsg) });
            }
          }
          tl.updatedAt = now;
        }
      }

      if (cardThread) {
        cardThread.unreadCount = 0;
        cardThread.lastMessageAt = now;
      }

      if (isApproved) {
        const planStepsNote = card.planSteps?.length
          ? `\n已确认步骤：\n${card.planSteps.map((s, i) => `${i + 1}. ${s}`).join("\n")}`
          : "";
        const planDispatchNote = card.planDispatches?.length
          ? `\n已确认派单：\n${card.planDispatches.map((d) => `- ${d.botName}${d.model ? ` (${d.model})` : ""}: ${d.task}`).join("\n")}`
          : "";
        const resumeInstruction = `[执行方案已获用户确认开工，请严格按已确认方案立即执行或调用 coordinate_bots 派单，不要再次询问确认]\n方案标题：${card.targetName}\n方案摘要：${card.actionSummary}${planStepsNote}${planDispatchNote}`;
        const execBot = bot ? structuredClone(bot) : makeFallbackCardBot(snap, card);
        return {
          result: {
            ok: true,
            actionCard: card,
            continuationMessage: null as Message | null,
            reviewDiff: null as ReviewDiffItem | null,
            silentResumeTriggered: true,
            resumeInstruction,
          },
          silentResume: {
            threadId: targetMsg.threadId,
            bot: execBot,
            userMsg: structuredClone(targetMsg),
            promptText: resumeInstruction,
            isGroup: cardThread?.kind === "group",
            legacyWorkflowId: pendingOp?.legacyWorkflowId ?? null,
            legacyWorkflowStepIndex: pendingOp?.legacyWorkflowStepIndex,
            parentTaskLineId: pendingOp?.parentTaskLineId ?? null,
            taskStepId: pendingOp?.taskStepId ?? null,
            handoffDepth: pendingOp?.handoffDepth ?? 0,
            senderUserId: pendingOp?.senderUserId ?? snap.me.id,
          },
          p2pMessages,
        };
      }

      return {
        result: {
          ok: true,
          actionCard: card,
          continuationMessage: null as Message | null,
          reviewDiff: null as ReviewDiffItem | null,
          silentResumeTriggered: false,
        },
        silentResume: null,
        p2pMessages,
      };
    }

    const doc = pendingOp?.docId
      ? snap.docs.find((d) => d.id === pendingOp.docId)
      : snap.docs.find((d) => d.title === card.targetName);
    const projectId = pendingOp?.projectId ?? doc?.projectId ?? cardThread?.projectId ?? null;
    const project = projectId
      ? snap.projects.find((p) => p.id === projectId)
      : snap.projects.find((p) => p.name === card.targetName);
    const callerUserId = pendingOp?.callerUserId ?? pendingOp?.targetId;
    const blockedCode = pendingOp?.blockedCode;

    if (resolution === "approved_always") {
      if (
        blockedCode === "BOT_CALL_POLICY" ||
        pendingOp?.kind === "bot_call_override" ||
        (!blockedCode && bot && card.targetName === bot.name)
      ) {
        if (bot) {
          if (callerUserId && callerUserId !== bot.ownerId && !bot.callPolicy.allowedCallers.includes(callerUserId)) {
            bot.callPolicy.allowedCallers.push(callerUserId);
          }
          if (projectId && !bot.callPolicy.allowedCallers.includes(projectId)) {
            bot.callPolicy.allowedCallers.push(projectId);
          }
          const surf = pendingOp?.blockedSurface;
          if (!surf || surf === "chat" || surf === "read" || surf === "mini_app_read") {
            bot.callPolicy.allowChatAndRead = true;
          }
          if (surf === "doc_write" || surf === "sheet_write") {
            bot.callPolicy.allowChatAndRead = true;
            bot.callPolicy.allowDocAndSheetWrite = true;
          }
          if (surf === "shell" || card.surface === "shell") {
            bot.callPolicy.allowShellExecution = true;
          }
          if (surf === "mini_app_write" || card.surface === "mini_app") {
            bot.callPolicy.allowMiniAppWrite = true;
          }
          if (surf === "browser" || card.surface === "browser") {
            bot.callPolicy.allowBrowserControl = true;
          }
          if (surf === "os_control" || card.surface === "os_control") {
            bot.callPolicy.allowOsControl = true;
          }
        }
      }
      if (card.surface === "os_control" && bot) {
        bot.callPolicy.allowOsControl = true;
      }

      if (blockedCode === "PROJECT_CONTENT_POLICY" || pendingOp?.kind === "project_policy_override") {
        if (project) {
          const act = pendingOp?.blockedProjectAction;
          if (act === "doc_edit") project.contentPolicy.allowMemberDocEdit = true;
          else if (act === "sheet_write") project.contentPolicy.allowMemberSheetWrite = true;
          else if (act === "mini_app_write") project.contentPolicy.allowMemberMiniAppWrite = true;
          else if (act === "export") project.contentPolicy.allowMemberExport = true;
          else if (act === "external_share") project.contentPolicy.allowExternalShare = true;
          else if (card.surface === "mini_app") project.contentPolicy.allowMemberMiniAppWrite = true;
          else if (doc?.kind === "sheet") project.contentPolicy.allowMemberSheetWrite = true;
          else project.contentPolicy.allowMemberDocEdit = true;
          project.updatedAt = now;
        }
      }

      if (card.surface === "mini_app") {
        const app = snap.miniApps.find((a) => a.id === pendingOp?.appId || a.name === card.targetName);
        if (app) {
          app.writeRequiresConfirmCard = false;
          if (app.permissions) app.permissions.writeRequiresConfirm = false;
        }
        if (bot) bot.callPolicy.allowMiniAppWrite = true;
      }
    }

    if (resolution === "signed_in" && card.surface === "mini_app") {
      const app = snap.miniApps.find((a) => a.name === card.targetName || a.id === pendingOp?.appId);
      if (app) app.sessionSignedIn = true;
    }

    let createdReview: ReviewDiffItem | null = null;
    if (resolution === "approved_once" || resolution === "approved_always" || resolution === "approved_session") {
      if ((blockedCode === "FILE_ACCESS_REQUIRED" || pendingOp?.kind === "file_share_grant") && doc) {
        const targetKind: "friend" | "project" =
          pendingOp?.targetKind ?? (callerUserId ? "friend" : projectId ? "project" : "friend");
        const targetId = targetKind === "project"
          ? (pendingOp?.targetId ?? projectId ?? "")
          : (pendingOp?.targetId ?? callerUserId ?? "");
        if (targetId) {
          const friendObj = snap.friends.find((f) => f.id === targetId);
          const projObj = snap.projects.find((p) => p.id === targetId);
          const targetName = pendingOp?.targetName ?? friendObj?.name ?? projObj?.name ?? targetId;
          const requestedAccess = pendingOp?.requiredAccess ?? pendingOp?.access ?? (resolution === "approved_always" ? "write" : "read");
          const prevGrant = doc.grants.find((g) => g.targetKind === targetKind && g.targetId === targetId);
          const finalAccess = canFileAccessManage(prevGrant?.access)
            ? "admin"
            : canFileAccessWrite(prevGrant?.access) || canFileAccessWrite(requestedAccess)
              ? "write"
              : "read";
          doc.grants = doc.grants.filter((g) => !(g.targetKind === targetKind && g.targetId === targetId));
          doc.grants.push({ id: makeId("grant"), targetKind, targetId, targetName, access: finalAccess });
          doc.visibility = "shared";
          doc.updatedAt = now;
        }
      }

      if (pendingOp?.resumeSheetCenter && pendingOp.docId) {
        const sheetDoc = snap.docs.find((d) => d.id === pendingOp.docId);
        if (sheetDoc && sheetDoc.kind === "sheet") {
          const execBot = bot ?? makeFallbackCardBot(snap, card);
          createdReview = applySheetCenterAndOps(snap, helpers, {
            doc: sheetDoc,
            bot: execBot,
            threadId: targetMsg.threadId,
            align: "center",
            summary: `授权通过后自动将《${sheetDoc.title}》全部单元格居中对齐`,
          });
        }
      }
    }

    const activeStream = isThreadAiRunActive(targetMsg.threadId);
    for (const tl of snap.taskLines) {
      if (
        tl.threadId === targetMsg.threadId &&
        (tl.status === "waiting_user" || tl.status === "running")
      ) {
        for (const st of tl.steps) {
          if (st.status === "blocked") {
            st.status = resolution === "denied" ? "pending" : "done";
          } else if (!activeStream && resolution !== "denied" && (st.status === "running" || st.status === "pending")) {
            st.status = "done";
          }
        }
        if (!activeStream) {
          for (const sub of tl.subagents) {
            if (sub.status === "running") sub.status = "done";
          }
          tl.status = "done";
        } else {
          tl.status = "running";
        }
        tl.updatedAt = now;
      }
    }

    if (bot && !isThreadAiRunActive(targetMsg.threadId, bot.id)) {
      bot.busy = false;
      bot.turnPhase = "idle";
      bot.activeThreadId = null;
      bot.currentActivity = null;
    }

    const sheetSuffix = createdReview ? "（已自动完成表格居中对齐并生成 Review Diff）" : "";
    const labels: Record<typeof resolution, string> = {
      approved_once: `已获「允许本次」授权，已完成对 ${card.targetName} 的操作并归档回执。${sheetSuffix}`,
      approved_always: `已获「始终允许」授权，已完成 ${card.targetName} 操作并记录信任策略。${sheetSuffix}`,
      approved_session: `已获「本会话允许」授权，已完成对 ${card.targetName} 的操作并归档回执。${sheetSuffix}`,
      denied: `已收到拒绝指令，已取消对 ${card.targetName} 的操作。`,
      signed_in: `已确认 ${card.targetName} 登录态恢复，正在继续同步数据。`,
    };
    const contMsg: Message = { id: makeId("msg"), threadId: targetMsg.threadId, role: "bot", senderBotId: card.botId, senderName: card.botName, kind: "text", text: labels[resolution], replyToId: targetMsg.id, createdAt: now };
    (snap.messagesByThread[targetMsg.threadId] ??= []).push(contMsg);
    if (cardThread) { cardThread.lastMessagePreview = contMsg.text; cardThread.lastMessageAt = now; cardThread.unreadCount = 0; }
    helpers.emitMessage(contMsg);
    return {
      result: { ok: true, actionCard: card, continuationMessage: contMsg, reviewDiff: createdReview },
      silentResume: null,
      p2pMessages: [
        { threadId: targetMsg.threadId, message: structuredClone(targetMsg) },
        { threadId: targetMsg.threadId, message: structuredClone(contMsg) },
      ],
    };
  });

  if (Array.isArray(tx.p2pMessages)) {
    for (const item of tx.p2pMessages) {
      pushMessageToP2pIfRegistered(store, item.threadId, item.message);
    }
  }

  if (tx.silentResume && process.env.THREE_PACE_TEST_MODE !== "1" && !process.env.VITEST) {
    const {
      threadId,
      bot,
      userMsg,
      promptText,
      isGroup,
      legacyWorkflowId,
      legacyWorkflowStepIndex,
      parentTaskLineId,
      taskStepId,
      handoffDepth,
      senderUserId,
    } = tx.silentResume;
    enqueueBotTurn(store, bot.id, threadId, () =>
      runQueuedBotAiTurn(store, {
        threadId,
        bot,
        userMsg,
        promptText,
        isGroup,
        allowConcurrentInThread: true,
        taskLineId: parentTaskLineId ?? null,
        taskStepId: taskStepId ?? null,
        ...(legacyWorkflowId
          ? {
              onTurnComplete: (info: TurnCompleteInfo) => {
                handleBotTurnCompleteHandoff(store, info, {
                  handoffDepth: handoffDepth ?? 0,
                  visitedBotIds: new Set([bot.id]),
                  senderUserId: senderUserId || store.getSnapshot().me.id,
                  isDispatchMode: true,
                  legacyWorkflowId,
                  legacyWorkflowStepIndex,
                  dispatchStrategy: "parallel",
                  leadBotId: bot.id,
                  parentTaskLineId: parentTaskLineId ?? null,
                });
              },
            }
          : {}),
      }),
    );
  }

  return tx.result;
}

export function resolveReviewDiff(store: ThreePaceStore, reviewId: string, action: "accept" | "revert") {
  // A sheet review with cell hunks is settled hunk by hunk through the same path as single-cell and batch
  // decisions: the workbook must still equal "AI result minus hunks already rejected" (else DIFF_STALE, nothing
  // written), and a revert only puts the AI cells back — never the whole pre-AI workbook over later human work.
  const existing = store.getSnapshotReadOnly().reviewDiffs.find((r) => r.id === reviewId);
  if (isWholeSheetReview(existing)) {
    // every sheet_apply_ops review — any size, zero-hunk structural ones included — settles in one transaction
    // that first checks the AI-result baseline
    const out = decideSheetReviewWhole(store, reviewId, action === "revert" ? "reject" : "accept");
    if (!out.ok) {
      // keep the decision layer's status / code / current head (409 DIFF_STALE, 409 VERSION_NOT_FOUND, …)
      const message = out.code === "DIFF_STALE" && out.message.startsWith("该审阅已整单") ? `DIFF_STALE: ${out.message}` : out.code === "DIFF_STALE" ? `DIFF_STALE: 表格在 AI 改动后已被修改，整单${action === "revert" ? "还原" : "接受"}未写入（${out.message}）` : `${out.code}: ${out.message}`;
      throw new ReviewDecisionError(out.status, out.code, message, out.headVersionId ?? null);
    }
    return { ok: true, review: out.review, doc: out.doc ?? store.getSnapshotReadOnly().docs.find((d) => d.id === existing!.docId) ?? null };
  }
  if (existing?.kind === "sheet" && (existing.status === "accepted" || existing.status === "reverted")) {
    // a settled legacy sheet review is final: the same decision again is an idempotent retry (existing result, nothing
    // written — the baseline check would otherwise see the decided hunks and answer DIFF_STALE); the opposite decision
    // is refused. Terminal states never change, so this read needs no transaction.
    const doc = existing.docId ? store.getSnapshotReadOnly().docs.find((d) => d.id === existing.docId) ?? null : null;
    if (existing.status === (action === "accept" ? "accepted" : "reverted")) {
      return { ok: true, review: structuredClone(existing), doc: doc ? structuredClone(doc) : null };
    }
    const done = existing.status === "accepted" ? "接受" : "还原";
    throw new ReviewDecisionError(409, "DIFF_STALE", `DIFF_STALE: 该审阅已整单${done}，不能再整单${action === "accept" ? "接受" : "还原"}`, doc ? store.vault?.getHead(doc.id)?.versionId ?? null : null);
  }
  return store.mutate(`review_${action}`, (snap, helpers) => {
    const review = snap.reviewDiffs.find((r) => r.id === reviewId);
    if (!review) throw new Error(`ReviewDiff not found: ${reviewId}`);
    // board proposals are decided only through vault/board-decision.ts (ACL, project policy, base versions);
    // flipping their statuses here would bypass every check and leave the ghosts unsettled
    if (review.kind === "board") throw new Error("Board reviews are decided through the board decision path");
    // legacy whole-review accept (message card): a local file is settled only while it still holds the AI text
    if (action === "accept" && review.kind === "code" && review.localFilePath && (review.status === "pending" || review.status === "partial")) {
      const target = localReviewWriteTarget(store, snap, review);
      if (target) assertLocalReviewDiskCurrent(target, review.afterText);
    }

    if (review.kind === "sheet") {
      // only reachable for a sheet review outside the cell-hunk shape. Accept AND revert settle the review only while
      // the FULL current workbook (this draft) still equals the AI-result version — checked before anything changes,
      // so a refusal (thrown) leaves body, versions and review state exactly as they were
      const target = review.docId ? snap.docs.find((d) => d.id === review.docId) : undefined;
      const base = target ? legacySheetWholeBaseline(store, review, target, action) : ({ ok: false, code: "DIFF_STALE", message: "目标表格不存在" } as const);
      if (!base.ok) throw new ReviewDecisionError(409, base.code, `${base.code}: ${base.message}`, target ? store.vault?.getHead(target.id)?.versionId ?? null : null);
      // a revert restores the FULL pre-AI workbook: it must be recoverable before anything changes (the text-hunk
      // shape has no per-cell fallback — restoring only the summary text would leave the AI cells in place)
      if (action === "revert" && !trustedReviewSheets(helpers, review.id)) {
        throw new ReviewDecisionError(409, "VERSION_NOT_FOUND", "VERSION_NOT_FOUND: 改前工作簿快照缺失或损坏，无法整单还原，未写入", store.vault?.getHead(target!.id)?.versionId ?? null);
      }
    }
    review.status = action === "accept" ? "accepted" : "reverted";
    if (Array.isArray(review.hunks)) {
      for (const hunk of review.hunks) {
        if (action === "revert") hunk.status = "rejected";
        else if (hunk.status === "pending") hunk.status = "accepted";
      }
    }
    const updatedDoc = review.docId ? snap.docs.find((d) => d.id === review.docId) ?? null : null;
    if (updatedDoc && helpers.vaultEnabled) {
      helpers.setVersionMeta({ actorKind: "person", actorId: snap.me.id, reviewId: review.id }, updatedDoc.id);
    }

    if (action === "revert") {
      if (review.kind === "sheet" && updatedDoc) {
        // baseline checked at the top of this transaction (before any review state changed)
        updatedDoc.sheets = trustedReviewSheets(helpers, review.id)!; // verified at the top of this transaction
        updatedDoc.content = review.beforeText;
        updatedDoc.updatedAt = Date.now();
      } else if (review.kind === "doc" && updatedDoc) {
        updatedDoc.content = review.beforeText;
        updatedDoc.updatedAt = Date.now();
      } else if (review.kind === "code") {
        if (updatedDoc) { updatedDoc.content = review.beforeText; updatedDoc.updatedAt = Date.now(); }
        if (review.localFilePath) {
          const canonicalTarget = localReviewWriteTarget(store, snap, review);
          if (canonicalTarget) {
            // never overwrite / unlink / recreate a file that moved on (or vanished) after the AI edit
            commitLocalReviewChange(canonicalTarget, review.afterText, undefined, review.existedBefore === false ? null : review.beforeText);
          }
        }
      }
    }
    return { ok: true, review, doc: updatedDoc };
  });
}

let localReviewRaceHook: (() => void) | null = null;
let localReviewAfterLinkHook: (() => void) | null = null;
/**
 * Test seam: runs after the disk version check and right before the file is swapped ("before_swap", default), or
 * right after the candidate was published at the target ("after_link").
 */
export function setLocalReviewRaceHookForTests(hook: (() => void) | null, phase: "before_swap" | "after_link" = "before_swap"): void {
  if (!hook) {
    localReviewRaceHook = null;
    localReviewAfterLinkHook = null;
  } else if (phase === "after_link") localReviewAfterLinkHook = hook;
  else localReviewRaceHook = hook;
}

/** A whole-review decision refused by the decision layer, with its HTTP status and structured code. */
export class ReviewDecisionError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly headVersionId: string | null = null,
  ) {
    super(message);
  }
}

/** A local file moved on after the AI wrote it: resolving must not touch it. */
export class LocalReviewConflictError extends Error {
  readonly code = "DIFF_STALE" as const;
}

const normalizeEol = (s: string) => s.replace(/\r\n/g, "\n");

function diskMatches(disk: Buffer, expected: string, expectedSha256?: string): boolean {
  if (normalizeEol(disk.toString("utf8")) !== normalizeEol(expected)) return false;
  return !expectedSha256 || crypto.createHash("sha256").update(disk).digest("hex") === expectedSha256;
}

const STALE_MSG = "DIFF_STALE: 文件在 AI 改动后已被修改或删除，未写入";
const isErrno = (err: unknown, code: string) => (err as NodeJS.ErrnoException | null)?.code === code;

/** Settling without a write (accept): the disk must still hold exactly the AI text (missing file → stale). */
function assertLocalReviewDiskCurrent(target: string, afterText: string, expectedSha256?: string): void {
  let disk: Buffer;
  try {
    disk = fs.readFileSync(target);
  } catch (err) {
    if (isErrno(err, "ENOENT")) throw new LocalReviewConflictError(STALE_MSG);
    throw err;
  }
  if (!diskMatches(disk, afterText, expectedSha256)) throw new LocalReviewConflictError(STALE_MSG);
}

/**
 * Conditional replace of a local file (`next === null` → delete it), only if the disk still holds `expected`.
 * `store.mutate` + a plain rename cannot do this across processes, so the swap is done on inodes:
 *   1. read + compare (missing file → stale: a revert must never recreate a deleted file);
 *   2. stage `next` in a temp file next to the target;
 *   3. rename the live inode aside (atomic; ENOENT → it was deleted meanwhile → stale);
 *   4. re-read the inode we now hold — a write that landed between 1 and 3 is detected → put it back, stale;
 *   5. link() the staged file in (EEXIST → someone recreated the path → theirs wins, stale);
 *   6. re-read the aside inode once more (writes through an fd still open on the old inode) → roll back, stale.
 * Every stale outcome leaves the disk as the other writer left it; the caller's transaction aborts so the review
 * stays pending.
 */
function commitLocalReviewChange(target: string, expected: string, expectedSha256: string | undefined, next: string | null): void {
  let disk: Buffer;
  try {
    disk = fs.readFileSync(target);
  } catch (err) {
    if (isErrno(err, "ENOENT")) throw new LocalReviewConflictError(STALE_MSG);
    throw err;
  }
  if (!diskMatches(disk, expected, expectedSha256)) throw new LocalReviewConflictError(STALE_MSG);

  const dir = path.dirname(target);
  const tag = `${process.pid}-${Date.now().toString(36)}-${crypto.randomBytes(4).toString("hex")}`;
  const staged = next === null ? null : path.join(dir, `.${path.basename(target)}.tp-new-${tag}`);
  const aside = path.join(dir, `.${path.basename(target)}.tp-old-${tag}`);
  if (staged !== null) {
    const mode = fs.statSync(target).mode & 0o7777;
    fs.writeFileSync(staged, next as string, { encoding: "utf8", mode, flag: "wx" });
  }
  const dropStaged = () => {
    if (staged) fs.rmSync(staged, { force: true });
  };
  /** Put the held inode back at `target` without clobbering anything created there meanwhile. */
  const putBack = () => {
    try {
      fs.linkSync(aside, target);
      fs.rmSync(aside, { force: true });
    } catch {
      // the path was recreated by someone else: keep both (theirs at target, the held copy next to it)
    }
  };

  localReviewRaceHook?.();
  try {
    fs.renameSync(target, aside);
  } catch (err) {
    dropStaged();
    if (isErrno(err, "ENOENT")) throw new LocalReviewConflictError(STALE_MSG);
    throw err;
  }
  if (!diskMatches(fs.readFileSync(aside), expected, expectedSha256)) {
    dropStaged();
    putBack();
    throw new LocalReviewConflictError(STALE_MSG);
  }
  const stagedIno = staged !== null ? fs.lstatSync(staged).ino : -1;
  if (staged !== null) {
    try {
      fs.linkSync(staged, target);
    } catch (err) {
      dropStaged();
      if (isErrno(err, "EEXIST")) {
        fs.rmSync(aside, { force: true }); // the held inode is the AI text the newcomer superseded
        throw new LocalReviewConflictError(STALE_MSG);
      }
      putBack();
      throw err;
    }
    dropStaged();
    localReviewAfterLinkHook?.();
  }
  if (!diskMatches(fs.readFileSync(aside), expected, expectedSha256)) {
    if (staged !== null) restoreHeldOverOurCandidate(target, aside, stagedIno, next as string);
    else putBack();
    throw new LocalReviewConflictError(STALE_MSG);
  }
  fs.rmSync(aside, { force: true });
}

/**
 * A late write reached the held (aside) inode after our candidate was published. Put the held inode back ONLY in
 * place of our own candidate — never over a save that replaced it meanwhile:
 *   - atomically move whatever is at `target` into a quarantine name (one rename, no window to clobber);
 *   - target missing (deleted after publish) → leave it missing; the held copy (late write) stays at `aside`;
 *   - ours (staged inode AND identical raw bytes) → drop it, then link() the held inode in (EEXIST → a newer save
 *     arrived: keep it and the held copy next to it);
 *   - not ours (another editor's save) → link it straight back (EEXIST → an even newer save; keep both) and keep the
 *     held copy next to the target.
 */
function restoreHeldOverOurCandidate(target: string, aside: string, stagedIno: number, candidateText: string): void {
  const quarantine = `${aside}.q`;
  try {
    fs.renameSync(target, quarantine);
  } catch {
    // ENOENT: the target was deleted after publish — that deletion is the newest state, never re-link the held inode
    // over it (the late write stays in the `aside` copy); any other error: cannot inspect safely, leave as is
    return;
  }
  let ours = false;
  try {
    // ours = our inode AND byte-for-byte our candidate (raw bytes, no EOL normalisation): an editor may have saved
    // IN PLACE into it, even if only the line endings changed
    ours =
      fs.lstatSync(quarantine).ino === stagedIno && fs.readFileSync(quarantine).equals(Buffer.from(candidateText, "utf8"));
  } catch {
    ours = false;
  }
  if (!ours) {
    try {
      fs.linkSync(quarantine, target);
      fs.rmSync(quarantine, { force: true });
    } catch {
      // an even newer save is at target: keep the quarantined save next to it
    }
    return; // held copy stays at `aside`
  }
  fs.rmSync(quarantine, { force: true });
  try {
    fs.linkSync(aside, target);
    fs.rmSync(aside, { force: true });
  } catch {
    // a newer save took the path: keep the held copy next to it
  }
}

/**
 * Canonical path a local code review may write, or null when it is outside every allowed root (mounted folders,
 * bot / group / thread workspaces, the sandbox) or inside the protected data dir / app bundle.
 */
function localReviewWriteTarget(store: ThreePaceStore, snap: AppBootstrapSnapshot, review: ReviewDiffItem): string | null {
  if (!review.localFilePath) return null;
  const resolved = path.resolve(review.localFilePath);
  const workspace = resolveThreadExecutionWorkspace(snap, review.threadId);
  const reviewBot = snap.bots.find((b) => b.id === review.botId) as (Bot & { workingDir?: string | null }) | undefined;
  const reviewGroup = snap.groups.find((g) => g.threadId === review.threadId) as (Group & { workingDir?: string | null }) | undefined;
  const sandboxRoot = resolveCanonicalPathForBoundary(path.resolve(store.dataDir, "sandbox"));
  const canonicalDataDir = resolveCanonicalPathForBoundary(store.dataDir);
  const allowedRoots = Array.from(
    new Set(
      [
        ...(snap.mountedFolders ?? []).map((f) => f.rootPath),
        sandboxRoot,
        reviewBot?.workingDir,
        reviewGroup?.workingDir,
        review.workspaceRoot,
        ...workspace.addDirs,
        workspace.cwd,
      ]
        .filter((p): p is string => typeof p === "string" && p.trim().length > 0)
        .map((p) => resolveCanonicalPathForBoundary(path.resolve(p))),
    ),
  );
  const canonicalTarget = resolveCanonicalPathForBoundary(resolved);
  // Never write inside store.dataDir (3pace.db & secrets) except its sandbox subdir.
  const isInsideProtectedDataDir =
    (canonicalTarget === canonicalDataDir || canonicalTarget.startsWith(canonicalDataDir + path.sep)) &&
    !(canonicalTarget === sandboxRoot || canonicalTarget.startsWith(sandboxRoot + path.sep));
  if (isProtectedAppBundlePath(canonicalTarget) || isInsideProtectedDataDir || !isPathInsideAnyRoot(canonicalTarget, allowedRoots)) return null;
  return canonicalTarget;
}

export type ResolveLocalReviewResult =
  | { ok: true; decision: "accepted" | "reverted"; text: string; review: ReviewDiffItem }
  | { ok: false; code: "NOT_FOUND" | "NOT_LOCAL" | "NOT_PENDING" | "FORBIDDEN_PATH" | "DIFF_STALE"; error: string };

/**
 * Track 3: per-hunk resolve of an AI edit to a LOCAL file, atomically on the server: in one store transaction the
 * target is boundary-checked, the disk is compared with the review's afterText (and the client's expected hash),
 * the hunk decisions are merged and written (temp + rename) and the review is settled. A stale disk writes nothing
 * and keeps the review pending. Rejecting every hunk reverts (beforeText / unlink a created file); rejecting none
 * only settles the review (the AI text is already on disk).
 */
export function resolveLocalCodeReview(
  store: ThreePaceStore,
  reviewId: string,
  input: { rejectHunkIds: readonly string[]; expectedSha256?: string },
): ResolveLocalReviewResult {
  try {
    return store.mutate("review_local_resolved", (snap) => {
      const review = snap.reviewDiffs.find((r) => r.id === reviewId);
      if (!review) return { ok: false as const, code: "NOT_FOUND" as const, error: `ReviewDiff not found: ${reviewId}` };
      if (!review.localFilePath) return { ok: false as const, code: "NOT_LOCAL" as const, error: "不是本地文件审阅" };
      if (review.status !== "pending" && review.status !== "partial") {
        return { ok: false as const, code: "NOT_PENDING" as const, error: "审阅已处理" };
      }
      const target = localReviewWriteTarget(store, snap, review);
      if (!target) return { ok: false as const, code: "FORBIDDEN_PATH" as const, error: "目标文件不在允许的目录内" };
      const hunks = review.hunks?.length ? review.hunks : diffLines(review.beforeText, review.afterText, review.id);
      const known = new Set(hunks.map((h) => h.id));
      const reject = new Set(input.rejectHunkIds.filter((id) => known.has(id)));
      const textHunks = hunks.filter((h) => h.anchor.kind === "text");
      const revertAll = textHunks.length > 0 && textHunks.every((h) => reject.has(h.id));
      let text = normalizeEol(review.afterText);
      if (reject.size === 0) {
        // accept-all writes nothing, but only settles a review whose AI text is still exactly what is on disk
        assertLocalReviewDiskCurrent(target, review.afterText, input.expectedSha256);
      } else {
        if (revertAll && review.existedBefore === false) {
          text = "";
          commitLocalReviewChange(target, review.afterText, input.expectedSha256, null);
        } else {
          text = revertAll ? normalizeEol(review.beforeText) : applyHunkDecisions(review.afterText, hunks, reject);
          commitLocalReviewChange(target, review.afterText, input.expectedSha256, text);
        }
      }
      const decision = revertAll ? ("reverted" as const) : ("accepted" as const);
      review.status = decision;
      review.hunks = hunks.map((h) => ({ ...h, status: reject.has(h.id) ? ("rejected" as const) : ("accepted" as const) }));
      return { ok: true as const, decision, text, review: structuredClone(review) };
    });
  } catch (err) {
    if (err instanceof LocalReviewConflictError) return { ok: false, code: "DIFF_STALE", error: err.message };
    throw err;
  }
}

function cleanNeedsYouForRemovedMessages(snap: AppBootstrapSnapshot, removed: Message[]): void {
  if (!Array.isArray(snap.needsYou) || removed.length === 0) return;
  const removedCardIds = new Set<string>();
  const removedTaskLineIds = new Set<string>();
  for (const m of removed) {
    if (m.actionCard?.id) removedCardIds.add(m.actionCard.id);
    if (m.liveTaskCard?.taskLineId) removedTaskLineIds.add(m.liveTaskCard.taskLineId);
  }
  if (removedCardIds.size === 0 && removedTaskLineIds.size === 0) return;
  snap.needsYou = snap.needsYou.filter((n) => {
    if (n.actionCardId && removedCardIds.has(n.actionCardId)) return false;
    if (removedCardIds.has(n.id)) return false;
    if (n.taskLineId && removedTaskLineIds.has(n.taskLineId)) return false;
    for (const tlId of removedTaskLineIds) {
      if (n.id === `ny_task_${tlId}`) return false;
    }
    return true;
  });
}

export function deleteThreadMessage(store: ThreePaceStore, threadId: string, messageId: string) {
  return store.mutate("message_deleted", (snap) => {
    const list = snap.messagesByThread[threadId] ?? [];
    const removed = list.filter((m) => m.id === messageId);
    snap.messagesByThread[threadId] = list.filter((m) => m.id !== messageId);
    cleanNeedsYouForRemovedMessages(snap, removed);
    const thread = snap.threads.find((t) => t.id === threadId);
    if (thread) {
      const last = snap.messagesByThread[threadId]![snap.messagesByThread[threadId]!.length - 1];
      thread.lastMessagePreview = last ? last.text.slice(0, 120) : "";
    }
    return { ok: true, deletedId: messageId };
  });
}

export function retryOrEditThreadMessage(
  store: ThreePaceStore,
  threadId: string,
  messageId: string,
  newText?: string,
  /** Authenticated identity of whoever triggered the retry (HTTP route / verified peer); never from the body. */
  retry?: { retrierUserId?: string; retrierId?: string },
) {
  // Stop any in-flight AI runs and clear queued turns for this thread before mutating/retrying
  stopThreadAndClearQueues(store, threadId);

  let targetUserPrompt = "";
  let targetCapsule: FileContextCapsule | null = null;
  let targetAttachments: Message["attachments"] | undefined;
  let targetReplyToId: string | null | undefined;
  let targetBotId: string | undefined;

  store.mutate("message_retry_prepared", (snap) => {
    const list = snap.messagesByThread[threadId] ?? [];
    const idx = list.findIndex((m) => m.id === messageId);
    if (idx < 0) throw new Error(`Message not found: ${messageId}`);
    const target = list[idx]!;
    let removed: Message[] = [];

    if (target.role === "user") {
      targetUserPrompt = typeof newText === "string" && newText.trim() ? newText.trim() : target.text;
      targetCapsule = target.contextCapsule ?? null;
      targetAttachments = target.attachments ? structuredClone(target.attachments) : undefined;
      targetReplyToId = target.replyToId ?? null;
      // Remove this user message and any immediately trailing bot replies so postThreadMessage cleanly appends & re-runs
      let cutEnd = idx + 1;
      while (cutEnd < list.length && list[cutEnd]!.role === "bot") cutEnd += 1;
      removed = list.splice(idx, cutEnd - idx);
    } else {
      targetBotId = target.senderBotId;
      let userIdx = idx - 1;
      while (userIdx >= 0 && list[userIdx]!.role !== "user") userIdx -= 1;
      if (userIdx < 0) throw new Error("No preceding user message to retry");
      const userM = list[userIdx]!;
      targetUserPrompt = userM.text;
      targetCapsule = userM.contextCapsule ?? null;
      targetAttachments = userM.attachments ? structuredClone(userM.attachments) : undefined;
      targetReplyToId = userM.replyToId ?? null;
      removed = list.splice(userIdx, idx - userIdx + 1);
    }
    snap.messagesByThread[threadId] = list;
    cleanNeedsYouForRemovedMessages(snap, removed);
  });

  // Track 1: a retried capsule keeps its ORIGINAL server stamp and additionally requires the retrier; a capsule
  // that was never stamped stays unreadable (never re-stamped as the local owner).
  const originalReaders = (targetCapsule as FileContextCapsule | null)?.authorizedReaders;
  const stamped = Array.isArray(originalReaders) ? originalReaders.filter((r): r is string => typeof r === "string" && r.length > 0) : [];
  const capsuleReaders = stamped.length > 0 ? [...new Set([...stamped, ...((retry?.retrierUserId ?? retry?.retrierId) ? [(retry?.retrierUserId ?? retry?.retrierId)!] : [])])] : [];
  return postThreadMessage(store, threadId, {
    text: targetUserPrompt,
    contextCapsule: targetCapsule,
    ...(targetAttachments?.length ? { attachments: targetAttachments } : {}),
    ...(targetReplyToId !== undefined ? { replyToId: targetReplyToId } : {}),
    ...(targetBotId ? { targetBotId } : {}),
  }, { capsuleReaders });
}

export const CONTEXT_COMPACT_DIVIDER_TEXT = "── 已压缩上下文以保持响应速度（历史聊天记录已完整保留）──";

export function clearOrCompactThread(store: ThreePaceStore, threadId: string, mode: "clear" | "compact") {
  if (mode === "clear") {
    stopThreadAndClearQueues(store, threadId);
  }
  clearBotCliSessionsForThread(threadId, store.dataDir);
  return store.mutate(`thread_${mode}`, (snap, helpers) => {
    const thread = snap.threads.find((t) => t.id === threadId);
    if (!thread) throw new Error(`Thread not found: ${threadId}`);
    const list = snap.messagesByThread[threadId] ?? [];

    if (mode === "clear") {
      snap.messagesByThread[threadId] = [];
      snap.needsYou = (snap.needsYou ?? []).filter((n) => n.threadId !== threadId);
      thread.contextSummary = null;
      thread.compactedAt = null;
      thread.compactedUpToMessageId = null;
      thread.lastMessagePreview = "对话记录已清空";
      thread.unreadCount = 0;
      return { ok: true, mode, remaining: 0 };
    }

    // Non-destructive Claude Code-style compaction: NEVER delete visible chat history!
    const nonDividerMsgs = list.filter(
      (m) =>
        !(
          m.role === "system" &&
          (m.text === CONTEXT_COMPACT_DIVIDER_TEXT || m.text.includes("已压缩上下文以保持响应速度"))
        ),
    );
    if (nonDividerMsgs.length <= 6) {
      return { ok: true, mode, remaining: list.length, compacted: false };
    }

    const head = nonDividerMsgs.slice(0, -6);
    const compactedUpTo = head[head.length - 1] ?? null;
    const prevUpToId = thread.compactedUpToMessageId ?? null;
    const prevIdx = prevUpToId ? head.findIndex((m) => m.id === prevUpToId) : -1;
    const incrementalHead = prevIdx >= 0 ? head.slice(prevIdx + 1) : head;

    const highlights = incrementalHead
      .filter((m) => m.role !== "system" && m.text.trim())
      .slice(-20)
      .map((m) => `- ${m.senderName || m.role}: ${m.text.replace(/\s+/g, " ").trim().slice(0, 140)}`);

    let nextSummary = highlights.join("\n");
    if (prevIdx >= 0 && thread.contextSummary?.trim()) {
      nextSummary = nextSummary
        ? `${thread.contextSummary.trim()}\n${nextSummary}`
        : thread.contextSummary.trim();
    }
    if (!nextSummary.trim()) {
      nextSummary = `已归档前序 ${head.length} 条对话记录。`;
    }
    if (nextSummary.length > 2400) {
      nextSummary = nextSummary.slice(-2400);
    }

    const now = Date.now();
    thread.contextSummary = nextSummary;
    thread.compactedAt = now;
    thread.compactedUpToMessageId = compactedUpTo?.id ?? null;

    // Silent compaction: update contextSummary/compactedAt/compactedUpToMessageId without inserting a visible system divider
    return {
      ok: true,
      mode,
      compacted: true,
      remaining: list.length,
      compactedCount: head.length,
      contextSummary: thread.contextSummary,
      compactedAt: thread.compactedAt,
      compactedUpToMessageId: thread.compactedUpToMessageId,
    };
  });
}

export function pickMessageForBot(
  store: ThreePaceStore,
  threadId: string,
  messageId: string,
  botId: string,
) {
  const settings = loadUserSettings(store);

  const tx = store.mutate("message_picked_for_bot", (snap, helpers) => {
    const thread = snap.threads.find((t) => t.id === threadId);
    if (!thread) throw new Error(`Thread not found: ${threadId}`);

    const targetMsg = (snap.messagesByThread[threadId] ?? []).find((m) => m.id === messageId);
    if (!targetMsg) throw new Error(`Message not found: ${messageId}`);

    const bot = snap.bots.find((b) => b.id === botId);
    if (!bot) throw new Error(`Bot not found: ${botId}`);

    const isGroup = thread.kind === "group";
    const callerUserId = targetMsg.senderUserId || snap.me.id;
    const botPerm = checkBotCallPermission({
      bot,
      callerUserId,
      projectId: thread.projectId,
      surface: "chat",
      isMultiPersonGroup: isGroup,
      shieldPrivateMem: settings.security.shieldPrivateMem,
    });

    if (!botPerm.allowed) {
      const cardRes = createActionCardAndNeedsYou(snap, helpers, {
        threadId,
        bot,
        kind: "permission_confirm",
        surface: botPerm.surface,
        targetName: bot.name,
        actionSummary: botPerm.reason,
        pendingOp: {
          kind: "bot_call_override",
          botId: bot.id,
          callerUserId,
          projectId: thread.projectId ?? null,
          blockedCode: "BOT_CALL_POLICY",
          blockedSurface: "chat",
          summary: botPerm.reason,
        },
      });
      return {
        response: {
          ok: true,
          botId: bot.id,
          messageId,
          replyToId: messageId,
          explicitBotId: bot.id,
          botMessages: [cardRes.message],
          actionCard: cardRes.card,
        },
        deferred: null,
      };
    }

    if (bot.isRemoteFriendBot === true) {
      const groupForWakeup =
        thread.kind === "group"
          ? snap.groups.find((g) => g.id === thread.targetId || g.threadId === threadId)
          : undefined;
      return {
        response: {
          ok: true,
          botId: bot.id,
          messageId,
          replyToId: messageId,
          explicitBotId: bot.id,
          botMessages: [] as Message[],
          silentRemoteWakeup: true,
        },
        deferred: null,
        p2pSilentWakeup: {
          threadId,
          groupId: groupForWakeup?.id ?? null,
          messageId,
          botId: bot.id,
          botName: bot.name,
          requestedBy: snap.me.id,
          requestedByName: snap.me.name,
          targetOwnerNodeId: bot.ownerNodeId ?? null,
        } as P2pRemoteWakeupPayload,
      };
    }

    if (process.env.THREE_PACE_TEST_MODE !== "1") {
      return {
        response: {
          ok: true,
          botId: bot.id,
          messageId,
          replyToId: messageId,
          explicitBotId: bot.id,
          botMessages: [] as Message[],
        },
        deferred: {
          bot: structuredClone(bot),
          targetMsg: structuredClone(targetMsg),
          isGroup,
        },
      };
    }

    const replyText = `${bot.name} 收到指定消息（${targetMsg.text.slice(0, 60)}），已完成针对性回复。`;
    const replyMsg: Message = {
      id: makeId("msg"),
      threadId,
      role: "bot",
      senderBotId: bot.id,
      senderName: bot.name,
      kind: "text",
      text: replyText,
      replyToId: messageId,
      contextCapsule: targetMsg.contextCapsule ?? null,
      createdAt: Date.now(),
    };
    (snap.messagesByThread[threadId] ??= []).push(replyMsg);
    thread.hidden = false;
    thread.lastMessagePreview = replyText;
    thread.lastMessageAt = replyMsg.createdAt;
    helpers.emitMessage(replyMsg);

    return {
      response: {
        ok: true,
        botId: bot.id,
        messageId,
        replyToId: messageId,
        explicitBotId: bot.id,
        botMessages: [replyMsg],
      },
      deferred: null,
    };
  });

  if ("p2pSilentWakeup" in tx && tx.p2pSilentWakeup) {
    pushWakeupToP2pIfRegistered(store, tx.p2pSilentWakeup);
  }

  if ("botMessages" in tx.response && Array.isArray(tx.response.botMessages) && tx.response.botMessages.length > 0) {
    for (const syncBotMsg of tx.response.botMessages) {
      pushMessageToP2pIfRegistered(store, threadId, syncBotMsg);
    }
  }

  if ("actionCard" in tx.response && tx.response.actionCard) {
    const snapNow = store.getSnapshot();
    if (isLocalUserEligibleApprover(snapNow, tx.response.actionCard.eligibleApproverIds)) {
      void notifyPairedMobiles({ kind: "approval", threadId }, { baseDir: store.dataDir }).catch(() => {});
    }
  } else if ("botMessages" in tx.response && Array.isArray(tx.response.botMessages) && tx.response.botMessages.length > 0) {
    const snapNow = store.getSnapshot();
    const lastBotMsg = tx.response.botMessages[tx.response.botMessages.length - 1];
    const pushThread = snapNow.threads.find((t) => t.id === threadId);
    if (lastBotMsg?.kind === "task_card" || lastBotMsg?.liveTaskCard) {
      const cardPush = formatTaskCardPushNotification(lastBotMsg, {
        isGroup: pushThread?.kind === "group",
        threadTitle: pushThread?.title,
      });
      if (cardPush && !shouldSkipMutedGroupNotification(snapNow, threadId, cardPush.body, cardPush.kind)) {
        void notifyPairedMobiles(
          { kind: cardPush.kind, threadId, title: cardPush.title, body: cardPush.body },
          { baseDir: store.dataDir },
        ).catch(() => {});
      }
    } else {
      const lastText = lastBotMsg?.text;
      const pushKind = classifyMessagePushKind(lastText, snapNow.me.name);
      if (!shouldSkipMutedGroupNotification(snapNow, threadId, lastText, pushKind)) {
        const senderLabel = lastBotMsg?.senderName?.trim() || pushThread?.title || "3pace";
        const cleanPreview = (lastText ?? "").replace(/\s+/g, " ").trim().slice(0, 90) || "收到一条新消息";
        const pushTitle = pushThread?.kind === "group" && pushThread.title ? pushThread.title : senderLabel;
        const pushBody = pushThread?.kind === "group" ? `${senderLabel}：${cleanPreview}` : cleanPreview;
        void notifyPairedMobiles(
          { kind: pushKind, threadId, title: pushTitle, body: pushBody },
          { baseDir: store.dataDir },
        ).catch(() => {});
      }
    }
  }

  if (tx.deferred) {
    const { bot, targetMsg, isGroup } = tx.deferred;
    let immediatePlaceholder: Message | null = null;
    enqueueBotTurn(store, bot.id, threadId, () =>
      runQueuedBotAiTurn(
        store,
        {
          threadId,
          bot,
          userMsg: { ...targetMsg, id: messageId },
          isGroup,
          contextCapsule: targetMsg.contextCapsule ?? null,
          allowConcurrentInThread: true,
        },
        (placeholder) => {
          immediatePlaceholder = placeholder;
        },
      ),
    );
    if (immediatePlaceholder) {
      tx.response.botMessages.push(immediatePlaceholder);
    }
  }

  return tx.response;
}

/**
 * Recover the original user instruction for a stopped/interrupted bot message so the bot
 * resumes ITS OWN task rather than drifting onto another bot's newer topic in the same group.
 */
export function recoverOriginalUserMessageForBotMessage(
  threadMsgs: ReadonlyArray<Message>,
  targetMsg: Message,
  bot?: Pick<Bot, "id" | "name"> | null,
): Message | null {
  const byId = new Map<string, Message>();
  for (const m of threadMsgs) {
    byId.set(m.id, m);
  }

  // 1. Follow replyToId chain (up to 6 hops in case of chained retries/continuations)
  let cursor: Message | undefined = targetMsg;
  const visited = new Set<string>([targetMsg.id]);
  for (let hop = 0; hop < 6 && cursor?.replyToId; hop += 1) {
    if (visited.has(cursor.replyToId)) break;
    visited.add(cursor.replyToId);
    const parent = byId.get(cursor.replyToId);
    if (!parent) break;
    if (parent.role === "user" && (parent.text || "").trim().length > 0) {
      return parent;
    }
    cursor = parent;
  }

  // 2. Walk backwards from targetMsg's position (never forward!)
  const targetIdx = threadMsgs.findIndex((m) => m.id === targetMsg.id);
  const startIdx = targetIdx >= 0 ? targetIdx - 1 : threadMsgs.length - 1;
  const botNameLower = bot?.name?.trim().toLowerCase() ?? "";

  if (botNameLower) {
    for (let i = startIdx; i >= 0; i -= 1) {
      const m = threadMsgs[i]!;
      if (m.role !== "user") continue;
      const textLower = (m.text || "").toLowerCase();
      if (textLower.includes(`@${botNameLower}`) || textLower.includes(`＠${botNameLower}`)) {
        return m;
      }
    }
  }

  for (let i = startIdx; i >= 0; i -= 1) {
    const m = threadMsgs[i]!;
    if (m.role === "user" && (m.text || "").trim().length > 0) {
      return m;
    }
  }

  return null;
}

export function continueStoppedBotMessage(
  store: ThreePaceStore,
  threadId: string,
  opts: {
    messageId: string;
    botId?: string;
    reuseMessageId?: string;
    resumeMode?: "foreground" | "background";
    customPrompt?: string;
    customRunner?: Parameters<typeof startThreadAiRun>[1]["customRunner"];
  },
):
  | {
      ok: true;
      threadId: string;
      botId: string;
      continuedFromMessageId: string;
      originalUserMessageId: string | null;
      originalInstruction: string;
      continuationPrompt: string;
      botMessages: Message[];
      silentRemoteWakeup?: boolean;
      actionCard?: ActionCardPayload;
    }
  | { ok: false; status: number; error: string } {
  const settings = loadUserSettings(store);
  const messageId = opts.messageId.trim();

  const tx = store.mutate("bot_message_continued", (snap, helpers) => {
    const thread = snap.threads.find((t) => t.id === threadId);
    if (!thread) {
      return { error: { ok: false as const, status: 404, error: `Thread not found: ${threadId}` } };
    }

    const threadMsgs = snap.messagesByThread[threadId] ?? [];
    const targetMsg = threadMsgs.find((m) => m.id === messageId);
    if (!targetMsg) {
      return { error: { ok: false as const, status: 404, error: `Message not found: ${messageId}` } };
    }

    const resolvedBotId =
      (typeof opts.botId === "string" && opts.botId.trim()) ||
      targetMsg.senderBotId ||
      targetMsg.liveTaskCard?.leadBotId ||
      (thread.kind === "bot_dm" ? thread.targetId : "");
    const bot = resolvedBotId ? snap.bots.find((b) => b.id === resolvedBotId) : undefined;
    if (!bot) {
      return {
        error: {
          ok: false as const,
          status: 404,
          error: `Bot not found for message ${messageId}`,
        },
      };
    }

    const isGroup = thread.kind === "group";
    const originalUserMsg = recoverOriginalUserMessageForBotMessage(threadMsgs, targetMsg, bot);
    const callerUserId = originalUserMsg?.senderUserId || targetMsg.senderUserId || snap.me.id;

    const botPerm = checkBotCallPermission({
      bot,
      callerUserId,
      projectId: thread.projectId,
      surface: "chat",
      isMultiPersonGroup: isGroup,
      shieldPrivateMem: settings.security.shieldPrivateMem,
    });

    const originalInstruction =
      originalUserMsg?.text?.trim() || targetMsg.liveTaskCard?.title?.trim() || "";
    const previousPartial = (targetMsg.text || "")
      .replace(/（?已手动停止[^）]*）?/g, "")
      .trim();
    const customPromptTrimmed = typeof opts.customPrompt === "string" ? opts.customPrompt.trim() : "";
    const continuationPrompt = customPromptTrimmed
      ? [
          customPromptTrimmed,
          originalInstruction ? `\n[原始用户请求]\n${originalInstruction}` : "",
          previousPartial
            ? `\n[上次中断前已输出的部分内容（供衔接参考）]\n${previousPartial.slice(0, 1500)}`
            : "",
        ]
          .filter(Boolean)
          .join("\n")
      : [
          "【系统指令：静默继续未完成的任务】",
          "你上一次针对以下用户原始请求的执行被中途停止（或中断）了。请直接从断点继续完成该原始任务，不要偏题到群里其他成员或后续无关的新话题，也不要重复已经完成的步骤。",
          originalInstruction ? `\n[原始用户请求]\n${originalInstruction}` : "",
          previousPartial
            ? `\n[上次中断前已输出的部分内容（供衔接参考）]\n${previousPartial.slice(0, 1500)}`
            : "",
        ]
          .filter(Boolean)
          .join("\n");

    if (!botPerm.allowed) {
      const cardRes = createActionCardAndNeedsYou(snap, helpers, {
        threadId,
        bot,
        kind: "permission_confirm",
        surface: botPerm.surface,
        targetName: bot.name,
        actionSummary: botPerm.reason,
        pendingOp: {
          kind: "bot_call_override",
          botId: bot.id,
          callerUserId,
          projectId: thread.projectId ?? null,
          blockedCode: "BOT_CALL_POLICY",
          blockedSurface: "chat",
          summary: botPerm.reason,
        },
      });
      return {
        response: {
          ok: true as const,
          threadId,
          botId: bot.id,
          continuedFromMessageId: messageId,
          originalUserMessageId: originalUserMsg?.id ?? null,
          originalInstruction,
          continuationPrompt,
          botMessages: [cardRes.message],
          actionCard: cardRes.card,
        },
        deferred: null,
      };
    }

    if (bot.isRemoteFriendBot === true) {
      const groupForWakeup =
        thread.kind === "group"
          ? snap.groups.find((g) => g.id === thread.targetId || g.threadId === threadId)
          : undefined;
      return {
        response: {
          ok: true as const,
          threadId,
          botId: bot.id,
          continuedFromMessageId: messageId,
          originalUserMessageId: originalUserMsg?.id ?? null,
          originalInstruction,
          continuationPrompt,
          botMessages: [] as Message[],
          silentRemoteWakeup: true,
        },
        deferred: null,
        p2pSilentWakeup: {
          threadId,
          groupId: groupForWakeup?.id ?? null,
          messageId: originalUserMsg?.id ?? messageId,
          botId: bot.id,
          botName: bot.name,
          requestedBy: snap.me.id,
          requestedByName: snap.me.name,
          targetOwnerNodeId: bot.ownerNodeId ?? null,
        } as P2pRemoteWakeupPayload,
      };
    }

    const useRealAsyncRun = Boolean(opts.customRunner) || process.env.THREE_PACE_TEST_MODE !== "1";
    const anchorUserMsg = originalUserMsg ?? targetMsg;
    const wasPlainForegroundChat = targetMsg.kind === "text" && !targetMsg.liveTaskCard;
    const effectiveResumeMode: "foreground" | "background" =
      opts.resumeMode === "foreground" || opts.resumeMode === "background"
        ? opts.resumeMode
        : wasPlainForegroundChat
          ? "foreground"
          : "background";
    const effectiveReuseMessageId =
      typeof opts.reuseMessageId === "string" && opts.reuseMessageId.trim()
        ? opts.reuseMessageId.trim()
        : targetMsg.role === "bot"
          ? targetMsg.id
          : undefined;
    if (useRealAsyncRun) {
      return {
        response: {
          ok: true as const,
          threadId,
          botId: bot.id,
          continuedFromMessageId: messageId,
          originalUserMessageId: originalUserMsg?.id ?? null,
          originalInstruction,
          continuationPrompt,
          botMessages: [] as Message[],
        },
        deferred: {
          bot: structuredClone(bot),
          anchorUserMsg: structuredClone(anchorUserMsg),
          continuationPrompt,
          isGroup,
          reuseMessageId: effectiveReuseMessageId,
          resumeMode: effectiveResumeMode,
        },
      };
    }

    const replyText = `${bot.name} 已从断点静默继续原任务（${(originalInstruction || targetMsg.text).slice(0, 60)}）。`;
    const reuseTargetMsg = effectiveReuseMessageId
      ? threadMsgs.find((m) => m.id === effectiveReuseMessageId && m.role === "bot")
      : undefined;
    let replyMsg: Message;
    if (reuseTargetMsg) {
      reuseTargetMsg.text = replyText;
      (reuseTargetMsg as Message & { streaming?: boolean }).streaming = false;
      if (effectiveResumeMode === "foreground") {
        reuseTargetMsg.kind = "text";
        delete reuseTargetMsg.liveTaskCard;
        delete reuseTargetMsg.needsStartApproval;
      }
      replyMsg = reuseTargetMsg;
    } else {
      replyMsg = {
        id: makeId("msg"),
        threadId,
        role: "bot",
        senderBotId: bot.id,
        senderName: bot.name,
        kind: "text",
        text: replyText,
        replyToId: originalUserMsg?.id ?? messageId,
        contextCapsule: anchorUserMsg.contextCapsule ?? null,
        createdAt: Date.now(),
      };
      (snap.messagesByThread[threadId] ??= []).push(replyMsg);
    }
    thread.hidden = false;
    thread.lastMessagePreview = replyText;
    thread.lastMessageAt = Date.now();
    helpers.emitMessage(replyMsg);

    return {
      response: {
        ok: true as const,
        threadId,
        botId: bot.id,
        continuedFromMessageId: messageId,
        originalUserMessageId: originalUserMsg?.id ?? null,
        originalInstruction,
        continuationPrompt,
        botMessages: [replyMsg],
      },
      deferred: null,
    };
  });

  if ("error" in tx && tx.error) {
    return tx.error;
  }

  if ("p2pSilentWakeup" in tx && tx.p2pSilentWakeup) {
    pushWakeupToP2pIfRegistered(store, tx.p2pSilentWakeup);
  }

  if (tx.response.botMessages.length > 0) {
    for (const syncBotMsg of tx.response.botMessages) {
      pushMessageToP2pIfRegistered(store, threadId, syncBotMsg);
    }
  }

  if (tx.deferred) {
    const { bot, anchorUserMsg, continuationPrompt, isGroup, reuseMessageId, resumeMode } = tx.deferred;
    const isBackgroundResume = resumeMode === "background";
    let immediatePlaceholder: Message | null = null;
    enqueueBotTurn(store, bot.id, threadId, () =>
      runQueuedBotAiTurn(
        store,
        {
          threadId,
          bot,
          userMsg: { ...anchorUserMsg, id: anchorUserMsg.id },
          promptText: continuationPrompt,
          isGroup,
          contextCapsule: anchorUserMsg.contextCapsule ?? null,
          allowConcurrentInThread: true,
          ...(reuseMessageId ? { reuseMessageId } : {}),
          resumeMode,
          trackTaskLine: isBackgroundResume,
          immediateLiveTaskCard: isBackgroundResume,
          ...(opts.customRunner ? { customRunner: opts.customRunner } : {}),
        },
        (placeholder) => {
          immediatePlaceholder = placeholder;
        },
      ),
    );
    if (immediatePlaceholder) {
      tx.response.botMessages.push(immediatePlaceholder);
    }
  }

  return tx.response;
}

export function buildGreenlightExecutionPrompt(
  proposalMsg: Pick<Message, "id" | "text" | "role" | "senderName">,
  customPrompt?: string | null,
): string {
  const planText = (proposalMsg.text || "").trim();
  const isProposalFromBot = proposalMsg.role === "bot";
  return [
    "【系统指令：用户已点击「开工」正式批准执行】",
    isProposalFromBot
      ? "用户已点击「开工」正式批准你刚才提出的方案，请立即开始动手执行落地，不要再次点评或复述方案！直接调用工具执行代码修改、命令运行或交付最终结果。"
      : "用户已点击「开工」正式批准执行以下任务，请立即开始动手执行落地，不要停留在方案讨论阶段。",
    customPrompt?.trim() ? `\n[用户补充说明]\n${customPrompt.trim()}` : "",
    `\n[已获批方案 / USER-APPROVED PLAN (messageId: ${proposalMsg.id})]\n${planText.slice(0, 6000)}`,
  ]
    .filter(Boolean)
    .join("\n");
}

export function executeGreenlightedPlanForBot(
  store: ThreePaceStore,
  threadId: string,
  messageId: string,
  botId: string,
  opts?: {
    customPrompt?: string | null;
    customRunner?: Parameters<typeof startThreadAiRun>[1]["customRunner"];
  },
) {
  const settings = loadUserSettings(store);

  const tx = store.mutate("greenlight_execution_started", (snap, helpers) => {
    const thread = snap.threads.find((t) => t.id === threadId);
    if (!thread) throw new Error(`Thread not found: ${threadId}`);

    const targetMsg = (snap.messagesByThread[threadId] ?? []).find((m) => m.id === messageId);
    if (!targetMsg) throw new Error(`Message not found: ${messageId}`);

    const bot = snap.bots.find((b) => b.id === botId);
    if (!bot) throw new Error(`Bot not found: ${botId}`);

    const isGroup = thread.kind === "group";
    const callerUserId = snap.me.id;
    const botPerm = checkBotCallPermission({
      bot,
      callerUserId,
      projectId: thread.projectId,
      surface: "chat",
      isMultiPersonGroup: isGroup,
      shieldPrivateMem: settings.security.shieldPrivateMem,
    });

    const executionPrompt = buildGreenlightExecutionPrompt(targetMsg, opts?.customPrompt);

    if (!botPerm.allowed) {
      const cardRes = createActionCardAndNeedsYou(snap, helpers, {
        threadId,
        bot,
        kind: "permission_confirm",
        surface: botPerm.surface,
        targetName: bot.name,
        actionSummary: botPerm.reason,
        pendingOp: {
          kind: "bot_call_override",
          botId: bot.id,
          callerUserId,
          projectId: thread.projectId ?? null,
          blockedCode: "BOT_CALL_POLICY",
          blockedSurface: "chat",
          summary: botPerm.reason,
        },
      });
      return {
        response: {
          ok: true,
          botId: bot.id,
          messageId,
          replyToId: messageId,
          explicitBotId: bot.id,
          executionPrompt,
          taskLineId: null as string | null,
          botMessages: [cardRes.message],
          actionCard: cardRes.card,
        },
        deferred: null,
        consumeUnlockForBotId: null as string | null,
      };
    }

    if (bot.isRemoteFriendBot === true) {
      const groupForWakeup =
        thread.kind === "group"
          ? snap.groups.find((g) => g.id === thread.targetId || g.threadId === threadId)
          : undefined;
      return {
        response: {
          ok: true,
          botId: bot.id,
          messageId,
          replyToId: messageId,
          explicitBotId: bot.id,
          executionPrompt,
          taskLineId: null as string | null,
          botMessages: [] as Message[],
          silentRemoteWakeup: true,
        },
        deferred: null,
        consumeUnlockForBotId: bot.id,
        p2pSilentWakeup: {
          threadId,
          groupId: groupForWakeup?.id ?? null,
          messageId,
          botId: bot.id,
          botName: bot.name,
          requestedBy: snap.me.id,
          requestedByName: snap.me.name,
          greenlight: true,
          targetOwnerNodeId: bot.ownerNodeId ?? null,
        } as P2pRemoteWakeupPayload,
      };
    }

    const useRealAsyncRun = Boolean(opts?.customRunner) || process.env.THREE_PACE_TEST_MODE !== "1";
    if (useRealAsyncRun) {
      return {
        response: {
          ok: true,
          botId: bot.id,
          messageId,
          replyToId: messageId,
          explicitBotId: bot.id,
          executionPrompt,
          taskLineId: null as string | null,
          botMessages: [] as Message[],
        },
        deferred: {
          bot: structuredClone(bot),
          targetMsg: structuredClone(targetMsg),
          executionPrompt,
          isGroup,
        },
        consumeUnlockForBotId: bot.id,
      };
    }

    // Test mode (no customRunner): still persist TaskLine + liveTaskCard and return executionPrompt
    const now = Date.now();
    const taskLineId = makeId("tl");
    const stepId = makeId("st");
    const title = `执行已批准方案：${(targetMsg.text || bot.name).replace(/\s+/g, " ").trim().slice(0, 36)}`;
    const liveTaskCard: LiveTaskCardPayload = {
      taskLineId,
      mode: "solo",
      specEnabled: false,
      approvalRequired: false,
      phase: "running",
      leadBotId: bot.id,
      title,
      startedAt: now,
      updatedAt: now,
      toolCallCount: 0,
      steps: [
        {
          id: stepId,
          title: `${bot.name} · 开始执行方案`,
          status: "running",
          startedAt: now,
          toolCalls: [],
        },
      ],
    };
    const replyText = `${bot.name} 已收到「开工」批准，正在按已确认方案执行落地。`;
    const threadMsgs = (snap.messagesByThread[threadId] ??= []);
    const existingTaskMsg = threadMsgs.find((m) => m.liveTaskCard?.taskLineId === taskLineId);
    let emittedMsg: Message;
    if (existingTaskMsg) {
      const mergedCard = mergeLiveTaskCardPayloads(existingTaskMsg.liveTaskCard, liveTaskCard);
      existingTaskMsg.kind = "task_card";
      existingTaskMsg.liveTaskCard = structuredClone(mergedCard);
      if (!existingTaskMsg.text?.trim() || existingTaskMsg.text.trim() === (existingTaskMsg.liveTaskCard?.title ?? "").trim()) {
        existingTaskMsg.text = replyText;
      }
      emittedMsg = existingTaskMsg;
    } else {
      const replyMsg: Message = {
        id: makeId("msg"),
        threadId,
        role: "bot",
        senderBotId: bot.id,
        senderName: bot.name,
        kind: "task_card",
        text: replyText,
        replyToId: messageId,
        liveTaskCard: structuredClone(liveTaskCard),
        contextCapsule: targetMsg.contextCapsule ?? null,
        createdAt: now,
      };
      threadMsgs.push(replyMsg);
      emittedMsg = replyMsg;
    }
    snap.taskLines ??= [];
    snap.taskLines.unshift({
      id: taskLineId,
      threadId,
      title,
      status: "running",
      leadBotId: bot.id,
      cardMessageId: emittedMsg.id,
      liveTaskCard: structuredClone(emittedMsg.liveTaskCard ?? liveTaskCard),
      steps: [
        {
          id: stepId,
          title: `${bot.name} · 开始执行方案`,
          status: "running",
          assigneeName: bot.name,
        },
      ],
      subagents: [],
      progressPct: 0,
      createdAt: now,
      completedAt: null,
      source: "live",
      updatedAt: now,
    });
    thread.hidden = false;
    thread.lastMessagePreview = replyText;
    thread.lastMessageAt = emittedMsg.createdAt;
    helpers.emitMessage(emittedMsg);

    return {
      response: {
        ok: true,
        botId: bot.id,
        messageId,
        replyToId: messageId,
        explicitBotId: bot.id,
        executionPrompt,
        taskLineId,
        botMessages: [emittedMsg],
      },
      deferred: null,
      consumeUnlockForBotId: bot.id,
    };
  });

  if (tx.consumeUnlockForBotId) {
    // Automatically clear this bot's one-shot unlock as soon as its execution run starts
    relockThreadOneShotGreenlight(store, threadId, tx.consumeUnlockForBotId);
  }

  if ("p2pSilentWakeup" in tx && tx.p2pSilentWakeup) {
    pushWakeupToP2pIfRegistered(store, tx.p2pSilentWakeup);
  }

  if (tx.response.botMessages.length > 0) {
    for (const syncBotMsg of tx.response.botMessages) {
      pushMessageToP2pIfRegistered(store, threadId, syncBotMsg);
    }
  }

  if (tx.deferred) {
    const { bot, targetMsg, executionPrompt, isGroup } = tx.deferred;
    let immediatePlaceholder: Message | null = null;
    enqueueBotTurn(store, bot.id, threadId, () =>
      runQueuedBotAiTurn(
        store,
        {
          threadId,
          bot,
          userMsg: { ...targetMsg, id: messageId },
          promptText: executionPrompt,
          isGroup,
          contextCapsule: targetMsg.contextCapsule ?? null,
          allowConcurrentInThread: true,
          readOnly: false,
          trackTaskLine: true,
          immediateLiveTaskCard: true,
          ...(opts?.customRunner ? { customRunner: opts.customRunner } : {}),
        },
        (placeholder) => {
          immediatePlaceholder = placeholder;
        },
      ),
    );
    if (immediatePlaceholder) {
      const ph = immediatePlaceholder as Message;
      tx.response.botMessages.push(ph);
      tx.response.taskLineId = ph.liveTaskCard?.taskLineId ?? tx.response.taskLineId;
    }
  }

  return tx.response;
}
