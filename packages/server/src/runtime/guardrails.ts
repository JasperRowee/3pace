import type { BotGuardrailRule } from "@3pace/shared";
import type { ThreePaceStore } from "../db.ts";
import { makeId } from "../permissions.ts";

export const MAX_SOFT_GUARDRAIL_RULES = 15;

export interface CreateGuardrailFromMistakeInput {
  threadId?: string;
  messageId?: string;
  botId?: string;
  projectId?: string;
  note: string;
  scope?: "bot" | "project";
}

export interface GuardrailClassification {
  kind: "hard_block" | "soft_rule";
  policy: "allow" | "confirm" | "deny";
  name: string;
  description?: string;
  pattern?: string;
}

const KNOWN_TOOL_NAMES = [
  "local_repo_diff",
  "os_applescript",
  "os_open_app",
  "os_screenshot",
  "sheet_ops",
  "doc_edit",
  "board_ops",
  "slide_ops",
  "file_share_grant",
  "mini_app_write_with_card",
  "mini_app.click",
  "mini_app.type",
  "mini_app.eval",
  "mini_app.navigate",
  "project_md_read_write",
  "routine_manage",
  "spawn_workers",
];

const DANGEROUS_COMMAND_PATTERNS: RegExp[] = [
  /\bgit\s+push\s+(?:--force|-f)\b/i,
  /\brm\s+-[a-z]*r[a-z]*f\b/i,
  /\brm\s+-[a-z]*f[a-z]*r\b/i,
  /\bgit\s+reset\s+--hard\b/i,
  /\bgit\s+clean\s+-[a-z]*f\b/i,
  /\bdrop\s+(?:table|database)\b/i,
  /\btruncate\s+table\b/i,
  /\bchmod\s+777\b/i,
  /\bsudo\s+rm\b/i,
];

const HIGH_RISK_DOMAIN_PATTERNS: RegExp[] = [
  /资金交易|转账|汇款|付款|打款|支付/,
  /删除生产|删库|清空数据库|删除数据表|删除数据/,
  /对外发邮件|发送外部邮件|群发邮件|发邮件给客户/,
  /删除核心文件|清空仓库/,
];

const FILE_PATH_RE =
  /(?:\/Applications\/[^\s,，。;；"'`）)]+|(?:[./~][\w.-]+)?\/[\w./-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|env|sql|sh|py|go|rs|yaml|yml|md|toml|lock)|[\w.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|env|sql|sh|py|go|rs|yaml|yml|toml)|\.env(?:\.[\w.-]+)?|seed-studio(?:\.ts)?|package\.json|Dockerfile)/i;

const CONFIRM_CUE_RE =
  /必须确认|需要确认|先确认|人工确认|审批|问我|经我同意|确认后再|ask\s+(?:me\s+)?before|confirm\s+before|require\s+approval/i;

const DENY_CUE_RE =
  /禁止|不准|别动|不要|严禁|绝不|不能|切勿|严禁修改|不允许|never\b|do\s+not\b|don['’]t\b|forbid|deny\b|block\b/i;

function normalizeRuleKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s\-_.,，。、!！?？:：;；"'`()（）【】[\]/\\]+/g, "")
    .trim();
}

function cleanSoftRuleSentence(note: string): string {
  let s = note
    .replace(/^(?:记住|以后注意|注意|踩坑|教训|规则|原则|护栏|软规则)\s*[:：]\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
  if (s.length > 140) {
    s = `${s.slice(0, 139).trim()}…`;
  }
  return s || note.trim().slice(0, 140);
}

export function classifyMistakeToGuardrail(rawNote: string): GuardrailClassification {
  const note = String(rawNote ?? "").trim();
  const noteLower = note.toLowerCase();

  // 1. Dangerous shell/SQL command
  for (const re of DANGEROUS_COMMAND_PATTERNS) {
    const m = note.match(re);
    if (m?.[0]) {
      const pattern = m[0].trim();
      const policy: "deny" | "confirm" = CONFIRM_CUE_RE.test(note) && !DENY_CUE_RE.test(note) ? "confirm" : "deny";
      return {
        kind: "hard_block",
        policy,
        pattern,
        name: cleanSoftRuleSentence(note),
        description: note,
      };
    }
  }

  // 2. Concrete file path or protected file reference
  const fileMatch = note.match(FILE_PATH_RE);
  if (fileMatch?.[0]) {
    const pattern = fileMatch[0].trim();
    const policy: "deny" | "confirm" = CONFIRM_CUE_RE.test(note) && !DENY_CUE_RE.test(note) ? "confirm" : "deny";
    return {
      kind: "hard_block",
      policy,
      pattern,
      name: cleanSoftRuleSentence(note),
      description: note,
    };
  }

  // 3. Explicit tool name
  const matchedTool = KNOWN_TOOL_NAMES.find((t) => noteLower.includes(t));
  if (matchedTool) {
    const policy: "deny" | "confirm" = CONFIRM_CUE_RE.test(note) && !DENY_CUE_RE.test(note) ? "confirm" : "deny";
    return {
      kind: "hard_block",
      policy,
      pattern: matchedTool,
      name: cleanSoftRuleSentence(note),
      description: note,
    };
  }

  // 4. High-risk business/security domain
  for (const re of HIGH_RISK_DOMAIN_PATTERNS) {
    const m = note.match(re);
    if (m?.[0]) {
      const pattern = m[0].trim();
      const policy: "deny" | "confirm" = DENY_CUE_RE.test(note)
        ? "deny"
        : CONFIRM_CUE_RE.test(note)
          ? "confirm"
          : "confirm";
      return {
        kind: "hard_block",
        policy,
        pattern,
        name: cleanSoftRuleSentence(note),
        description: note,
      };
    }
  }

  // 5. Otherwise: concise Poteto soft engineering rule
  const concise = cleanSoftRuleSentence(note);
  return {
    kind: "soft_rule",
    policy: "allow",
    name: concise,
    ...(concise !== note ? { description: note } : {}),
  };
}

function upsertGuardrailIntoList(
  existing: BotGuardrailRule[],
  nextRule: BotGuardrailRule,
): { rules: BotGuardrailRule[]; rule: BotGuardrailRule; deduplicated: boolean; evictedRuleIds: string[] } {
  const list = existing.map((r) => ({ ...r }));
  const nextNameKey = normalizeRuleKey(nextRule.name);
  const nextPatternKey = nextRule.pattern ? nextRule.pattern.trim().toLowerCase() : "";

  const dupIdx = list.findIndex((r) => {
    if ((r.kind ?? "hard_block") !== (nextRule.kind ?? "hard_block")) return false;
    if (nextPatternKey && r.pattern && r.pattern.trim().toLowerCase() === nextPatternKey) return true;
    const existingNameKey = normalizeRuleKey(r.name);
    return Boolean(nextNameKey && existingNameKey === nextNameKey);
  });

  if (dupIdx >= 0) {
    const prev = list[dupIdx]!;
    const merged: BotGuardrailRule = {
      ...prev,
      name: nextRule.name,
      ...(nextRule.description ? { description: nextRule.description } : {}),
      policy: nextRule.policy,
      kind: nextRule.kind,
      scope: nextRule.scope ?? prev.scope,
      ...(nextRule.pattern ? { pattern: nextRule.pattern } : {}),
      enabled: true,
      hitCount: prev.hitCount ?? 0,
      ...(nextRule.sourceMessageId ? { sourceMessageId: nextRule.sourceMessageId } : {}),
      createdAt: prev.createdAt ?? nextRule.createdAt,
    };
    list[dupIdx] = merged;
    return { rules: list, rule: merged, deduplicated: true, evictedRuleIds: [] };
  }

  list.push(nextRule);
  const evictedRuleIds: string[] = [];

  if (nextRule.kind === "soft_rule") {
    // Enforce hard cap MAX_SOFT_GUARDRAIL_RULES on active soft_rule items
    while (true) {
      const activeSoft = list.filter((r) => r.kind === "soft_rule" && r.enabled !== false);
      if (activeSoft.length <= MAX_SOFT_GUARDRAIL_RULES) break;
      const candidates = activeSoft.filter((r) => r.id !== nextRule.id);
      if (candidates.length === 0) break;
      candidates.sort((a, b) => {
        const hitDiff = (a.hitCount ?? 0) - (b.hitCount ?? 0);
        if (hitDiff !== 0) return hitDiff;
        return (a.createdAt ?? 0) - (b.createdAt ?? 0);
      });
      const victim = candidates[0]!;
      const victimIdx = list.findIndex((r) => r.id === victim.id);
      if (victimIdx >= 0) {
        list.splice(victimIdx, 1);
        evictedRuleIds.push(victim.id);
      } else {
        break;
      }
    }
  }

  return { rules: list, rule: nextRule, deduplicated: false, evictedRuleIds };
}

export function createGuardrailFromMistake(
  store: ThreePaceStore,
  input: CreateGuardrailFromMistakeInput,
): {
  ok: boolean;
  status?: number;
  error?: string;
  rule?: BotGuardrailRule;
  kind?: "hard_block" | "soft_rule";
  activeSoftCount?: number;
  maxSoftCount?: number;
  scope?: "bot" | "project";
  targetId?: string;
  deduplicated?: boolean;
  evictedRuleIds?: string[];
  rules?: BotGuardrailRule[];
} {
  const note = String(input.note ?? "").trim();
  if (!note) {
    return { ok: false, status: 400, error: "note is required" };
  }

  return store.mutate("guardrail_from_mistake_created", (snap) => {
    const thread = input.threadId ? snap.threads.find((t) => t.id === input.threadId) : undefined;
    const group = thread
      ? snap.groups.find((g) => g.threadId === thread.id || (thread.kind === "group" && g.id === thread.targetId))
      : undefined;

    const resolvedScope: "bot" | "project" =
      input.scope === "project"
        ? "project"
        : input.scope === "bot"
          ? "bot"
          : input.projectId && !input.botId
            ? "project"
            : "bot";

    const classified = classifyMistakeToGuardrail(note);
    const now = Date.now();
    const newRule: BotGuardrailRule = {
      id: makeId("grd"),
      name: classified.name,
      ...(classified.description ? { description: classified.description } : {}),
      policy: classified.policy,
      kind: classified.kind,
      scope: resolvedScope,
      ...(classified.pattern ? { pattern: classified.pattern } : {}),
      enabled: true,
      hitCount: 0,
      ...(typeof input.messageId === "string" && input.messageId.trim()
        ? { sourceMessageId: input.messageId.trim() }
        : {}),
      createdAt: now,
    };

    if (resolvedScope === "project") {
      const targetProjId = input.projectId ?? group?.projectId ?? thread?.projectId ?? null;
      const project =
        (targetProjId ? snap.projects.find((p) => p.id === targetProjId) : undefined) ?? snap.projects[0];
      if (!project) {
        return { ok: false, status: 404, error: "Target project not found" };
      }
      const existing = Array.isArray(project.guardrailRules) ? project.guardrailRules : [];
      const res = upsertGuardrailIntoList(existing, newRule);
      project.guardrailRules = res.rules;
      const activeSoftCount = res.rules.filter((r) => r.kind === "soft_rule" && r.enabled !== false).length;
      return {
        ok: true,
        status: 200,
        rule: structuredClone(res.rule),
        kind: res.rule.kind ?? classified.kind,
        activeSoftCount,
        maxSoftCount: MAX_SOFT_GUARDRAIL_RULES,
        scope: "project" as const,
        targetId: project.id,
        deduplicated: res.deduplicated,
        evictedRuleIds: res.evictedRuleIds,
        rules: structuredClone(res.rules),
      };
    }

    const bot =
      (input.botId ? snap.bots.find((b) => b.id === input.botId) : undefined) ??
      (thread?.kind === "bot_dm" ? snap.bots.find((b) => b.id === thread.targetId) : undefined) ??
      (group?.memberBotIds?.[0] ? snap.bots.find((b) => b.id === group.memberBotIds[0]) : undefined) ??
      snap.bots[0];
    if (!bot) {
      return { ok: false, status: 404, error: "Target bot not found" };
    }
    const existing = Array.isArray(bot.callPolicy?.customGuardrails) ? bot.callPolicy.customGuardrails : [];
    const res = upsertGuardrailIntoList(existing, newRule);
    bot.callPolicy = {
      ...bot.callPolicy,
      customGuardrails: res.rules,
    };
    const activeSoftCount = res.rules.filter((r) => r.kind === "soft_rule" && r.enabled !== false).length;
    return {
      ok: true,
      status: 200,
      rule: structuredClone(res.rule),
      kind: res.rule.kind ?? classified.kind,
      activeSoftCount,
      maxSoftCount: MAX_SOFT_GUARDRAIL_RULES,
      scope: "bot" as const,
      targetId: bot.id,
      deduplicated: res.deduplicated,
      evictedRuleIds: res.evictedRuleIds,
      rules: structuredClone(res.rules),
    };
  });
}

export function toggleGuardrailRule(
  store: ThreePaceStore,
  input: {
    scope: "bot" | "project";
    targetId: string;
    ruleId: string;
    patch: {
      enabled?: boolean;
      policy?: "allow" | "confirm" | "deny";
      name?: string;
      description?: string;
      pattern?: string;
    };
  },
): {
  ok: boolean;
  status?: number;
  error?: string;
  rule?: BotGuardrailRule;
  rules?: BotGuardrailRule[];
} {
  return store.mutate("guardrail_rule_updated", (snap) => {
    const rules =
      input.scope === "project"
        ? snap.projects.find((p) => p.id === input.targetId)?.guardrailRules
        : snap.bots.find((b) => b.id === input.targetId)?.callPolicy?.customGuardrails;
    if (!Array.isArray(rules)) {
      return {
        ok: false,
        status: 404,
        error: `${input.scope === "project" ? "Project" : "Bot"} or guardrail rules not found: ${input.targetId}`,
      };
    }
    const rule = rules.find((r) => r.id === input.ruleId);
    if (!rule) {
      return { ok: false, status: 404, error: `Guardrail rule not found: ${input.ruleId}` };
    }
    if (typeof input.patch.enabled === "boolean") rule.enabled = input.patch.enabled;
    if (input.patch.policy === "allow" || input.patch.policy === "confirm" || input.patch.policy === "deny") {
      rule.policy = input.patch.policy;
    }
    if (typeof input.patch.name === "string" && input.patch.name.trim()) {
      rule.name = input.patch.name.trim();
    }
    if (typeof input.patch.description === "string") {
      rule.description = input.patch.description.trim() || undefined;
    }
    if (typeof input.patch.pattern === "string") {
      rule.pattern = input.patch.pattern.trim() || undefined;
    }
    return {
      ok: true,
      status: 200,
      rule: structuredClone(rule),
      rules: structuredClone(rules),
    };
  });
}

export function deleteGuardrailRule(
  store: ThreePaceStore,
  input: {
    scope: "bot" | "project";
    targetId: string;
    ruleId: string;
  },
): {
  ok: boolean;
  status?: number;
  error?: string;
  deletedId?: string;
  rules?: BotGuardrailRule[];
} {
  return store.mutate("guardrail_rule_deleted", (snap) => {
    if (input.scope === "project") {
      const project = snap.projects.find((p) => p.id === input.targetId);
      if (!project) return { ok: false, status: 404, error: `Project not found: ${input.targetId}` };
      const existing = Array.isArray(project.guardrailRules) ? project.guardrailRules : [];
      const next = existing.filter((r) => r.id !== input.ruleId);
      if (next.length === existing.length) {
        return { ok: false, status: 404, error: `Guardrail rule not found: ${input.ruleId}` };
      }
      project.guardrailRules = next;
      return { ok: true, status: 200, deletedId: input.ruleId, rules: structuredClone(next) };
    }

    const bot = snap.bots.find((b) => b.id === input.targetId);
    if (!bot) return { ok: false, status: 404, error: `Bot not found: ${input.targetId}` };
    const existing = Array.isArray(bot.callPolicy?.customGuardrails) ? bot.callPolicy.customGuardrails : [];
    const next = existing.filter((r) => r.id !== input.ruleId);
    if (next.length === existing.length) {
      return { ok: false, status: 404, error: `Guardrail rule not found: ${input.ruleId}` };
    }
    bot.callPolicy = {
      ...bot.callPolicy,
      customGuardrails: next,
    };
    return { ok: true, status: 200, deletedId: input.ruleId, rules: structuredClone(next) };
  });
}

export function incrementGuardrailHitCount(
  store: ThreePaceStore,
  input: {
    scope: "bot" | "project";
    targetId: string;
    ruleId: string;
  },
): number {
  return store.mutate("guardrail_hit_incremented", (snap) => {
    const rules =
      input.scope === "project"
        ? snap.projects.find((p) => p.id === input.targetId)?.guardrailRules
        : snap.bots.find((b) => b.id === input.targetId)?.callPolicy?.customGuardrails;
    const rule = Array.isArray(rules) ? rules.find((r) => r.id === input.ruleId) : undefined;
    if (!rule) return 0;
    rule.hitCount = (rule.hitCount ?? 0) + 1;
    return rule.hitCount;
  });
}
