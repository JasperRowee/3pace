import {
  detectModelFamily,
  type ModelFamily,
  type SkillItem,
  type SkillModelRule,
  type SkillOverrideAction,
  type ThinkingModulePreset,
} from "@3pace/shared";

export const BUILT_IN_THINKING_CATEGORIES = [
  "前端",
  "后端",
  "移动端",
  "UI 与设计",
  "架构规划",
  "排查调试",
  "测试验收",
  "代码审查",
  "文档写作",
  "调研运营",
] as const;

export const THINKING_CATEGORY_HINTS: Record<string, string> = {
  前端: "组件架构、交互细节、响应式布局与前端状态管理",
  后端: "接口契约、数据库事务、并发安全与服务端工程",
  移动端: "iOS / 客户端原生体验、手势反馈与离线同步",
  "UI 与设计": "视觉留白、排版层级、色彩克制与一致性规范",
  架构规划: "需求边界澄清、模块拆解与低耦合技术方案",
  排查调试: "真实调用链追踪、根因定位与最小侵入修复",
  测试验收: "TDD 红绿重构、边界断言与交付前实证检查",
  代码审查: "类型安全、权限守卫、密钥脱敏与回归风险审查",
  文档写作: "技术规格、产品文档、纪要总结与结构化表达",
  调研运营: "技术选型调研、财务台账核对与业务流程自动化",
};

export const LEGACY_THINKING_CATEGORY_MAP: Record<string, string> = {
  需求澄清: "架构规划",
  方案规划: "架构规划",
  测试驱动: "测试验收",
  系统排错: "排查调试",
  实证验收: "测试验收",
};

export function normalizeThinkingCategory(raw?: string | null): string {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!trimmed) return "";
  return LEGACY_THINKING_CATEGORY_MAP[trimmed] ?? trimmed;
}

const LEGACY_BRAND_TEST_RE = /super\s*powers?/i;
const LEGACY_BRAND_REPLACE_RE = /super\s*powers?/gi;
const LEGACY_BRAND_PREFIX_RE = /^super\s*powers?\s*[·•:\-—]?\s*/i;

export function formatSkillDisplayName(rawName: string): string {
  const cleaned = (rawName ?? "")
    .replace(LEGACY_BRAND_PREFIX_RE, "")
    .replace(LEGACY_BRAND_REPLACE_RE, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  return cleaned || "严谨工程规范";
}

export function formatSkillDescription(rawDesc?: string | null): string {
  if (!rawDesc) return "";
  return rawDesc
    .replace(LEGACY_BRAND_REPLACE_RE, "严谨工程")
    .replace(/\s{2,}/g, " ")
    .trim();
}

export function isAllRoundDefaultPreset(preset: ThinkingModulePreset): boolean {
  const idLower = (preset.id ?? "").trim().toLowerCase();
  const nameRaw = (preset.name ?? "").trim();
  return (
    idLower === "preset_all_round_default" ||
    idLower === "preset_all_round" ||
    idLower === "preset_default" ||
    idLower === "preset_rigorous_fullstack" ||
    LEGACY_BRAND_TEST_RE.test(idLower) ||
    LEGACY_BRAND_TEST_RE.test(nameRaw) ||
    nameRaw === "全能默认" ||
    nameRaw === "全栈严谨模式"
  );
}

export function formatPresetShortLabel(preset: ThinkingModulePreset): string {
  if (isAllRoundDefaultPreset(preset)) {
    return "全能默认";
  }
  const idLower = (preset.id ?? "").toLowerCase();
  const nameRaw = preset.name ?? "";
  if (idLower === "preset_lightweight_guard" || nameRaw.includes("轻量")) {
    return "轻量快反";
  }
  const sanitized = nameRaw.replace(LEGACY_BRAND_REPLACE_RE, "全能默认").replace(/\s{2,}/g, " ").trim();
  return sanitized || "自定义方案";
}

export interface SkillModelRuleBadge {
  family: ModelFamily;
  label: "Claude" | "GPT" | "Gemini" | "Grok";
  actionLabels: string[];
  rules: SkillModelRule[];
}

export function formatRuleActionShort(action: SkillOverrideAction): string {
  switch (action) {
    case "append":
      return "追加";
    case "replace":
      return "替换";
    case "omit":
      return "隐藏";
    default:
      return action;
  }
}

export function extractSkillModelRuleBadges(
  rules?: readonly SkillModelRule[] | null,
): SkillModelRuleBadge[] {
  if (!Array.isArray(rules) || rules.length === 0) return [];
  const grouped: Record<ModelFamily, SkillModelRule[]> = {
    claude: [],
    gpt: [],
    gemini: [],
    grok: [],
  };
  for (const rule of rules) {
    if (!rule || !rule.targetValue?.trim()) continue;
    const raw = rule.targetValue.trim().toLowerCase();
    const fam: ModelFamily =
      rule.targetType === "family" && (raw === "claude" || raw === "gpt" || raw === "gemini" || raw === "grok")
        ? raw
        : detectModelFamily(rule.targetValue);
    grouped[fam].push(rule);
  }
  const order: ReadonlyArray<{ family: ModelFamily; label: "Claude" | "GPT" | "Gemini" | "Grok" }> = [
    { family: "claude", label: "Claude" },
    { family: "gpt", label: "GPT" },
    { family: "gemini", label: "Gemini" },
    { family: "grok", label: "Grok" },
  ];
  const out: SkillModelRuleBadge[] = [];
  for (const item of order) {
    const list = grouped[item.family];
    if (list.length === 0) continue;
    const actionLabels = Array.from(new Set(list.map((r) => formatRuleActionShort(r.action))));
    out.push({
      family: item.family,
      label: item.label,
      actionLabels,
      rules: list,
    });
  }
  return out;
}

export function formatPresetDescription(preset: ThinkingModulePreset): string | undefined {
  if (!preset.description) return undefined;
  const cleaned = preset.description
    .replace(LEGACY_BRAND_REPLACE_RE, "严谨工程")
    .replace(/\s{2,}/g, " ")
    .trim();
  return cleaned || undefined;
}

export function resolvePresetSlotSkillId(
  slotSkillMap: Record<string, string | null> | undefined,
  category: string,
): string | null {
  if (!slotSkillMap) return null;
  if (Object.prototype.hasOwnProperty.call(slotSkillMap, category)) {
    return slotSkillMap[category] ?? null;
  }
  for (const [rawKey, val] of Object.entries(slotSkillMap)) {
    if (normalizeThinkingCategory(rawKey) === category && val) {
      return val;
    }
  }
  return null;
}

export function deriveThinkingCategories(
  skills: readonly SkillItem[],
  presets?: readonly ThinkingModulePreset[],
  customCategories?: readonly string[],
): string[] {
  const ordered: string[] = [...BUILT_IN_THINKING_CATEGORIES];
  const seen = new Set<string>(ordered);

  for (const rawCustom of customCategories ?? []) {
    const cat = normalizeThinkingCategory(rawCustom);
    if (cat && !seen.has(cat)) {
      seen.add(cat);
      ordered.push(cat);
    }
  }

  for (const sk of skills) {
    const cat = normalizeThinkingCategory(sk.category);
    if (cat && !seen.has(cat)) {
      seen.add(cat);
      ordered.push(cat);
    }
  }

  for (const preset of presets ?? []) {
    for (const key of Object.keys(preset.slotSkillMap ?? {})) {
      const cat = normalizeThinkingCategory(key);
      if (cat && !seen.has(cat)) {
        seen.add(cat);
        ordered.push(cat);
      }
    }
  }

  return ordered;
}
