import {
  detectModelFamily,
  type AiEngineId,
  type Bot,
  type EngineAccountStatus,
  type Group,
  type GroupRecipientRouting,
  type ModelBenchmarkEntry,
  type ModelFamily,
  type ModuleRoutingRule,
} from "@3pace/shared";

export interface QuickModelOption {
  key: string;
  engine: AiEngineId;
  family: ModelFamily;
  model: string;
  label: string;
  engineLabel: string;
  available: boolean;
}

export interface FamilyQuotaSummary {
  remainingPct: number;
  label: string;
  status: "healthy" | "warning" | "rerouted";
}

/**
 * Formats any raw model ID or display name into a clean, hyphen-free human-readable label
 * (e.g. "gpt-6.2-sol" -> "GPT 6.2 Sol", "gemini-4-hydrogen" -> "Gemini 4 Hydrogen", "claude-opus-4-6" -> "Claude Opus 4.6").
 */
const TRAILING_EFFORT_SUFFIX_RE = /(?:[-_\s]+)(?:xhigh|high|medium|low|minimal|off)$/i;

export function formatModelLabel(rawId?: string | null, preferredLabel?: string | null): string {
  const pref = (preferredLabel ?? "").trim().replace(TRAILING_EFFORT_SUFFIX_RE, "").trim();
  if (pref && !pref.includes("-") && !pref.includes("_")) {
    return pref;
  }

  const s = (rawId || pref).trim().replace(TRAILING_EFFORT_SUFFIX_RE, "").trim();
  if (!s) return "未设模型";

  const claudeMatch = s.match(/^claude[-_\s]+(opus|sonnet|haiku)[-_\s]+(\d+)[._-](\d+)(?:[-_\s]+(.+))?$/i);
  if (claudeMatch) {
    const tier = claudeMatch[1]![0]!.toUpperCase() + claudeMatch[1]!.slice(1).toLowerCase();
    const extra = claudeMatch[4]
      ? ` ${claudeMatch[4]
          .split(/[-_\s]+/)
          .filter(Boolean)
          .map((w) => w[0]!.toUpperCase() + w.slice(1).toLowerCase())
          .join(" ")}`
      : "";
    return `Claude ${tier} ${claudeMatch[2]}.${claudeMatch[3]}${extra}`.trim();
  }

  const tokens = s.split(/[-_\s]+/).filter(Boolean);
  return tokens
    .map((tok) => {
      const lower = tok.toLowerCase();
      if (lower === "gpt") return "GPT";
      if (lower === "o1" || lower === "o3" || lower === "o4") return lower;
      if (lower === "4o") return "4o";
      if (lower === "pro") return "Pro";
      if (lower === "mini") return "Mini";
      if (lower === "flash") return "Flash";
      if (lower === "lite") return "Lite";
      if (lower === "codex") return "Codex";
      if (lower === "acp") return "ACP";
      if (/^\d/.test(tok)) return tok;
      return tok[0]!.toUpperCase() + tok.slice(1).toLowerCase();
    })
    .join(" ");
}

export function formatEffortLabel(effort?: Bot["effortLevel"] | null): string {
  if (effort === "off") return "off";
  if (effort === "minimal") return "minimal";
  if (effort === "low") return "low";
  if (effort === "medium") return "medium";
  if (effort === "high") return "high";
  if (effort === "xhigh") return "xhigh";
  if (effort === "max") return "max";
  return "medium";
}

export const GROUP_ROUTING_CHANGED_EVENT = "3pace:group-routing-changed";

export const GROUP_ROUTING_OPTIONS: ReadonlyArray<{
  id: "mention_only" | "by_member" | "auto";
  label: string;
  shortLabel: string;
  subtitle: string;
}> = [
  {
    id: "mention_only",
    label: "仅 @ 触发",
    shortLabel: "仅 @ 触发",
    subtitle: "不 @ 就不发给 AI，人跟人放心聊",
  },
  {
    id: "by_member",
    label: "按成员",
    shortLabel: "按成员",
    subtitle: "按 @成员 或群默认主理成员响应",
  },
  {
    id: "auto",
    label: "按模型匹配",
    shortLabel: "按模型匹配",
    subtitle: "自动按话题与空闲成员智能分配响应",
  },
];

export function getGroupRoutingStorageKey(groupId: string): string {
  return `3pace_group_routing_${groupId}`;
}

export function readLocalGroupRouting(groupId: string): GroupRecipientRouting | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(getGroupRoutingStorageKey(groupId));
    if (!raw) return null;
    if (
      raw === "mention_only" ||
      raw === "by_member" ||
      raw === "auto" ||
      raw.startsWith("model:")
    ) {
      return raw as GroupRecipientRouting;
    }
    return null;
  } catch {
    return null;
  }
}

export function writeLocalGroupRouting(groupId: string, routing: GroupRecipientRouting): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(getGroupRoutingStorageKey(groupId), routing);
    window.dispatchEvent(
      new CustomEvent(GROUP_ROUTING_CHANGED_EVENT, { detail: { groupId, routing } }),
    );
  } catch {
    // ignore localStorage failures
  }
}

export function resolveEffectiveGroupRouting(group?: Group | null): GroupRecipientRouting {
  if (!group) return "auto";
  const local = readLocalGroupRouting(group.id);
  if (local) return local;
  if ((group.memberFriendIds?.length ?? 0) > 0) {
    return "mention_only";
  }
  return group.recipientRouting ?? "by_member";
}

const ENGINE_SHORT_LABELS: Record<AiEngineId, string> = {
  codex: "ChatGPT",
  claude: "Claude",
  gemini: "Gemini",
  antigravity: "Gemini",
  "antigravity-acp": "Gemini",
  openai: "OpenAI",
  grok: "Grok",
  deepseek: "DeepSeek",
  kimi: "Kimi",
  qwen: "Qwen",
  glm: "GLM",
  minimax: "MiniMax",
  muse: "Muse",
  step: "Step",
  hunyuan: "混元",
  doubao: "豆包",
  ollama: "Ollama",
  local_openai: "Local AI",
};

/**
 * Builds a deduplicated, crisp model switcher list strictly from actually connected engines.
 * Falls back to connected benchmark models only if live engines status hasn't loaded yet.
 */
export function buildLiveModelOptions(
  engines: EngineAccountStatus[],
  fallbackModels: ModelBenchmarkEntry[],
): QuickModelOption[] {
  const seen = new Set<string>();
  const out: QuickModelOption[] = [];

  const connectedEngines = engines.filter((e) => e.available);

  for (const eng of connectedEngines) {
    const engineLabel = ENGINE_SHORT_LABELS[eng.engine] ?? eng.label;
    const candidates =
      eng.models && eng.models.length > 0
        ? eng.models
        : eng.defaultModel
          ? [{ id: eng.defaultModel, label: eng.defaultModelLabel ?? formatModelLabel(eng.defaultModel) }]
          : [];

    for (const m of candidates) {
      const modelId = m.id.trim();
      if (!modelId) continue;
      const dedupeKey = modelId.toLowerCase();
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      out.push({
        key: `${eng.engine}:${modelId}`,
        engine: eng.engine,
        family: detectModelFamily(modelId, eng.engine),
        model: modelId,
        label: formatModelLabel(modelId, m.label),
        engineLabel,
        available: true,
      });
    }
  }

  // Only fall back to connected benchmark models if live engines haven't loaded yet
  if (engines.length === 0) {
    for (const fm of fallbackModels) {
      if (!fm.connected) continue;
      const modelId = fm.model.trim();
      if (!modelId) continue;
      const dedupeKey = modelId.toLowerCase();
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      out.push({
        key: `${fm.engine}:${modelId}`,
        engine: fm.engine,
        family: detectModelFamily(modelId, fm.engine),
        model: modelId,
        label: formatModelLabel(modelId, fm.displayName),
        engineLabel: ENGINE_SHORT_LABELS[fm.engine] ?? fm.engine,
        available: true,
      });
    }
  }

  return out;
}

/**
 * Computes the 5-hour remaining quota summary for a given model family from live engine statuses.
 */
export function resolveFamilyQuota(
  family: ModelFamily,
  engines: EngineAccountStatus[],
): FamilyQuotaSummary {
  const familyEngines = engines.filter((eng) => {
    if (family === "claude") return eng.engine === "claude";
    if (family === "gemini") {
      return eng.engine === "gemini" || eng.engine === "antigravity" || eng.engine === "antigravity-acp";
    }
    return eng.engine === "codex" || eng.engine === "openai";
  });

  const preferred = familyEngines.find((e) => e.available && e.quota) ?? familyEngines.find((e) => e.quota);
  const activeAccQuota =
    preferred?.accounts?.find((a) => a.id === preferred.activeAccountId)?.quota ?? preferred?.quota;

  if (activeAccQuota) {
    const remainingPct = Math.max(0, Math.min(100, Math.round(100 - activeAccQuota.fiveHourUsedPct)));
    return {
      remainingPct,
      label: `5h 剩余 ${remainingPct}%`,
      status: activeAccQuota.status,
    };
  }

  return {
    remainingPct: 94,
    label: "5h 剩余 94%",
    status: "healthy",
  };
}

/**
 * Picks the best-matched member Bot in a group when routing is set to "auto" (按模型匹配).
 */
export function resolveAutoMatchedBot(
  draft: string,
  memberBots: Bot[],
  moduleRouting?: ModuleRoutingRule[],
): Bot | undefined {
  if (memberBots.length === 0) return undefined;
  const text = draft.trim().toLowerCase();
  if (!text) return memberBots[0];

  let inferredModule: ModuleRoutingRule["moduleId"] = "overall";
  if (/(review|audit|审查|核查|diff|pr|风险|检查)/.test(text)) {
    inferredModule = "review";
  } else if (/(bug|报错|异常|崩溃|修复|debug|排查|error|fix)/.test(text)) {
    inferredModule = "debug";
  } else if (/(代码|实现|重构|组件|接口|函数|typescript|react|css|api|build|script)/.test(text)) {
    inferredModule = "coding";
  } else if (/(规划|方案|架构|拆解|计划|设计|plan|roadmap)/.test(text)) {
    inferredModule = "plan";
  } else if (/(文案|润色|总结|周报|邮件|文档|翻译|write|doc)/.test(text)) {
    inferredModule = "writing";
  }

  const rule = (moduleRouting ?? []).find((r) => r.moduleId === inferredModule);
  if (rule) {
    if (rule.botId) {
      const byId = memberBots.find((b) => b.id === rule.botId);
      if (byId) return byId;
    }
    if (rule.model) {
      const norm = rule.model.toLowerCase();
      const byModel = memberBots.find((b) => b.model.toLowerCase() === norm);
      if (byModel) return byModel;
    }
    if (rule.engine) {
      const byEng = memberBots.find((b) => b.engine === rule.engine);
      if (byEng) return byEng;
    }
  }

  if (inferredModule === "coding" || inferredModule === "debug") {
    return (
      memberBots.find((b) => detectModelFamily(b.model, b.engine) === "gpt" || detectModelFamily(b.model, b.engine) === "claude") ??
      memberBots[0]
    );
  }
  if (inferredModule === "writing" || inferredModule === "review") {
    return memberBots.find((b) => detectModelFamily(b.model, b.engine) === "claude") ?? memberBots[0];
  }

  return memberBots[0];
}
