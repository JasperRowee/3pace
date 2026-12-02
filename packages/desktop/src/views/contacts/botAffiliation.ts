import type { Bot, Group, Project } from "@3pace/shared";

export function isExclusiveBot(bot: Pick<Bot, "exclusiveProjectId">): boolean {
  return Boolean(bot.exclusiveProjectId?.trim());
}

/**
 * Returns true if the bot is allowed in a group/context with the given `projectId`.
 * - `全局常驻` bots (`!exclusiveProjectId`) are always allowed.
 * - `项目专属` bots are ONLY allowed when `projectId` matches their `exclusiveProjectId`.
 */
export function isBotAllowedInProject(
  bot: Pick<Bot, "exclusiveProjectId">,
  projectId?: string | null,
): boolean {
  const exclusiveId = bot.exclusiveProjectId?.trim() || null;
  if (!exclusiveId) return true;
  const targetId = projectId?.trim() || null;
  return Boolean(targetId && exclusiveId === targetId);
}

export interface BotAffiliationSummary {
  isExclusive: boolean;
  exclusiveProject: Project | null;
  joinedProjects: Project[];
  joinedGroups: Group[];
  badgeLabel: string;
  compactLabel: string;
}

export function resolveBotAffiliation(
  bot: Pick<Bot, "id" | "exclusiveProjectId">,
  projects: readonly Project[],
  groups: readonly Group[],
): BotAffiliationSummary {
  const exclusiveId = bot.exclusiveProjectId?.trim() || null;
  const exclusiveProject = exclusiveId ? (projects.find((p) => p.id === exclusiveId) ?? null) : null;
  const isExclusive = Boolean(exclusiveId);

  const joinedGroups = groups.filter((g) => {
    if (!(g.memberBotIds ?? []).includes(bot.id)) return false;
    if (isExclusive && g.projectId && g.projectId !== exclusiveId) return false;
    return true;
  });

  const joinedProjects = isExclusive
    ? exclusiveProject
      ? [exclusiveProject]
      : []
    : projects.filter(
        (p) =>
          (p.botIds ?? []).includes(bot.id) ||
          (p.memberBotIds ?? []).includes(bot.id) ||
          joinedGroups.some((g) => g.projectId === p.id),
      );

  const projectNames = joinedProjects.map((p) => p.name);

  const badgeLabel = isExclusive
    ? `${exclusiveProject?.name ?? "指定项目"} 专属`
    : projectNames.length > 0
      ? `全局常驻 · ${projectNames.join("、")}`
      : "全局常驻 · 个人/未入项";

  const compactLabel = isExclusive
    ? `${exclusiveProject?.name ?? "项目"} 专属`
    : projectNames.length > 0
      ? `全局常驻 · ${projectNames.join("、")}`
      : "全局常驻 · 个人/未入项";

  return {
    isExclusive,
    exclusiveProject,
    joinedProjects,
    joinedGroups,
    badgeLabel,
    compactLabel,
  };
}

/**
 * Switches a Bot between `全局常驻` (`exclusiveProjectId = null`) and single-project `项目专属`
 * (`exclusiveProjectId = projectId`), strictly adding it to the target project and removing it
 * from all other projects (and other projects' groups).
 */
export async function applyBotExclusiveAffiliation(params: {
  botId: string;
  exclusiveProjectId: string | null;
  projects: readonly Project[];
  groups: readonly Group[];
  updateBot: (botId: string, patch: Partial<Bot>) => Promise<void>;
  updateProject: (projectId: string, patch: Partial<Project>) => Promise<void>;
  updateGroup: (groupId: string, patch: Partial<Group>) => Promise<void>;
}): Promise<void> {
  const { botId, exclusiveProjectId, projects, groups, updateBot, updateProject, updateGroup } = params;
  const targetId = exclusiveProjectId?.trim() || null;

  await updateBot(botId, { exclusiveProjectId: targetId });

  if (!targetId) {
    return;
  }

  // 1. Ensure bot is included in target project's botIds / memberBotIds
  const targetProj = projects.find((p) => p.id === targetId);
  if (targetProj) {
    const merged = Array.from(
      new Set<string>([...(targetProj.botIds ?? []), ...(targetProj.memberBotIds ?? []), botId]),
    );
    const prevSet = new Set<string>([...(targetProj.botIds ?? []), ...(targetProj.memberBotIds ?? [])]);
    if (!prevSet.has(botId) || (targetProj.botIds ?? []).length !== merged.length) {
      await updateProject(targetProj.id, { botIds: merged, memberBotIds: merged });
    }
  }

  // 2. Strictly remove bot from every OTHER project
  for (const other of projects) {
    if (other.id === targetId) continue;
    const inBotIds = (other.botIds ?? []).includes(botId);
    const inMemberBotIds = (other.memberBotIds ?? []).includes(botId);
    if (inBotIds || inMemberBotIds) {
      const nextBotIds = (other.botIds ?? []).filter((id) => id !== botId);
      const nextMemberIds = (other.memberBotIds ?? []).filter((id) => id !== botId);
      await updateProject(other.id, {
        botIds: nextBotIds,
        memberBotIds: nextMemberIds,
      });
    }
  }

  // 3. Remove bot from groups bound to OTHER projects
  for (const grp of groups) {
    if (!grp.projectId || grp.projectId === targetId) continue;
    if ((grp.memberBotIds ?? []).includes(botId)) {
      await updateGroup(grp.id, {
        memberBotIds: (grp.memberBotIds ?? []).filter((id) => id !== botId),
      });
    }
  }
}
