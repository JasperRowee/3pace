import {
  type AppBootstrapSnapshot,
  type Bot,
  type BotSlashCommand,
  type Friend,
  type Group,
  type GroupRecipientRouting,
  type SkillItem,
  compileSkillForModel,
} from "@3pace/shared";
import {
  normalizeModelStem,
  pickBotByDomainPrefs,
  pickBotByModuleRouting,
} from "../ai/aa-sync.ts";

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

export function normalizeRepeatedMentions(text: string): string {
  return text.replace(/@{2,}/g, "@");
}

export function parseSlashCommandInvocation(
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

export function findExplicitMentionedBot(snap: AppBootstrapSnapshot, threadId: string, text: string): Bot | null {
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

export function findExplicitMentionedBots(
  snap: AppBootstrapSnapshot,
  threadId: string,
  text: string,
): Bot[] {
  const normalized = normalizeRepeatedMentions(text ?? "");
  if (!normalized.includes("@")) return [];
  const thread = snap.threads.find((t) => t.id === threadId);
  if (thread?.kind === "group") {
    const group = snap.groups.find((g) => g.id === thread.targetId || g.threadId === threadId);
    if (group) {
      const groupBots = snap.bots.filter((b) => group.memberBotIds.includes(b.id));
      const spans = findBotMentionSpans(groupBots, normalized);
      if (spans.length > 0) return spans.map((s) => s.bot);
    }
  }
  return findBotMentionSpans(snap.bots, normalized).map((s) => s.bot);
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

export function findBotMentionSpans(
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

export function isRealMembersOnlyAssistantBot(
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
