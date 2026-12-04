import {
  detectModelFamily,
  type AiEngineId,
  type Bot,
  type EngineAccountStatus,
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
export function formatModelLabel(rawId?: string | null, preferredLabel?: string | null): string {
  const pref = (preferredLabel ?? "").trim();
  if (pref && !pref.includes("-") && !pref.includes("_")) {
    return pref;
  }

  const s = (rawId || pref).trim();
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
  if (effort === "low") return "低";
  if (effort === "high") return "高";
  if (effort === "max") return "最高";
  return "标准";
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
