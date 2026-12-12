import type { SkillItem, ThinkingModulePreset } from "@3pace/shared";
import { Button, Modal, SelectMenu, Switch } from "@3pace/ui";
import { Check, Eye, Pencil, Plus, Search, Share2, SlidersHorizontal, Sparkles, X } from "lucide-react";
import { useMemo, useState } from "react";
import { desktopApi, isFieldOmitted } from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
import {
  BUILT_IN_THINKING_CATEGORIES,
  THINKING_CATEGORY_HINTS,
  deriveThinkingCategories,
  extractSkillModelRuleBadges,
  formatPresetDescription,
  formatPresetShortLabel,
  formatRuleActionShort,
  formatSkillDescription,
  formatSkillDisplayName,
  isAllRoundDefaultPreset,
  normalizeThinkingCategory,
  resolvePresetSlotSkillId,
} from "./thinkingConstants.ts";

const NONE_CAT_VALUE = "__none__";

function displayPresetName(preset: ThinkingModulePreset): string {
  if (isAllRoundDefaultPreset(preset)) {
    return "全能默认";
  }
  if (preset.isBuiltIn === false && preset.name?.trim()) {
    return preset.name.trim();
  }
  return formatPresetShortLabel(preset);
}

function slugifySkillName(name: string): string {
  const ascii = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return ascii || `skill-${Date.now().toString(36)}`;
}

/** Parse pasted SKILL.md (with optional YAML frontmatter) into name, description, category, and body. */
function parsePastedSkillMarkdown(raw: string): {
  name?: string;
  description?: string;
  category?: string;
  body: string;
} {
  const trimmed = raw.trim();
  if (!trimmed) return { body: "" };

  let name: string | undefined;
  let description: string | undefined;
  let category: string | undefined;
  let body = raw;

  const fmMatch = trimmed.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (fmMatch) {
    const frontmatter = fmMatch[1]!;
    body = fmMatch[2]!.trim() || raw;
    for (const line of frontmatter.split(/\r?\n/)) {
      const kv = line.match(/^([a-zA-Z_-]+)\s*:\s*(.+)$/);
      if (!kv) continue;
      const key = kv[1]!.toLowerCase();
      const val = kv[2]!.trim().replace(/^["']|["']$/g, "");
      if (key === "name" && val) name = val;
      if (key === "description" && val) description = val;
      if (key === "category" && val) category = normalizeThinkingCategory(val);
    }
  }

  if (!name) {
    const h1 = body.match(/^#\s+(.+)$/m);
    if (h1?.[1]) name = h1[1].trim();
  }

  if (!description) {
    const lines = body
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#") && !l.startsWith("---"));
    if (lines[0]) description = lines[0].replace(/^[-*+]\s+/, "").slice(0, 96);
  }

  return { name, description, category, body };
}

function updateSlotMapForCategory(
  baseMap: Record<string, string | null> | undefined,
  category: string,
  skillId: string | null,
): Record<string, string | null> {
  const next: Record<string, string | null> = {};
  for (const [k, v] of Object.entries(baseMap ?? {})) {
    if (normalizeThinkingCategory(k) === category) continue;
    next[k] = v;
  }
  next[category] = skillId;
  return next;
}

export interface ThinkingModulesPanelProps {
  onEditSkill: (skill: SkillItem) => void;
  onOpenAdvancedCreate: (category?: string | null) => void;
  onShareSkill: (skill: SkillItem) => void;
  canShare: boolean;
}

export function ThinkingModulesPanel({
  onEditSkill,
  onOpenAdvancedCreate,
  onShareSkill,
  canShare,
}: ThinkingModulesPanelProps) {
  const { snapshot, refreshSnapshot } = useAppState();
  const [busy, setBusy] = useState(false);

  // Inline custom category creation state
  const [addingCategoryOpen, setAddingCategoryOpen] = useState(false);
  const [newCategoryInput, setNewCategoryInput] = useState("");
  const [savingCategory, setSavingCategory] = useState(false);

  // Save / Rename scheme modal state
  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [presetModalMode, setPresetModalMode] = useState<"create" | "rename">("create");
  const [presetNameInput, setPresetNameInput] = useState("");
  const [presetDescInput, setPresetDescInput] = useState("");
  const [savingPreset, setSavingPreset] = useState(false);

  // 1-click Quick Add / Paste SKILL.md modal state
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [quickPasteMd, setQuickPasteMd] = useState("");
  const [quickName, setQuickName] = useState("");
  const [quickDesc, setQuickDesc] = useState("");
  const [quickCategory, setQuickCategory] = useState<string>(NONE_CAT_VALUE);
  const [creatingQuick, setCreatingQuick] = useState(false);

  // Inline slot inspection state (shows fused skill summary + Claude / GPT / Gemini rule badges)
  const [inspectedCategory, setInspectedCategory] = useState<string | null>(null);

  // Part 2 Skills list filter ("all" | "manual" | `cat:${string}`) & search
  const [skillFilter, setSkillFilter] = useState<string>("all");
  const [skillQuery, setSkillQuery] = useState("");

  const skills = snapshot.skills ?? [];
  const presets = snapshot.thinkingPresets ?? [];
  const allRoundPreset = useMemo(
    () => presets.find((p) => isAllRoundDefaultPreset(p)) ?? null,
    [presets],
  );
  const userPresets = useMemo(
    () => presets.filter((p) => p.id !== allRoundPreset?.id),
    [presets, allRoundPreset],
  );
  const customCategories = useMemo(
    () =>
      Array.from(
        new Set(
          (snapshot.customThinkingCategories ?? [])
            .map((c) => normalizeThinkingCategory(c))
            .filter(Boolean),
        ),
      ),
    [snapshot.customThinkingCategories],
  );
  const rawActiveId = snapshot.activeThinkingPresetId ?? null;
  const isNoneActive = !rawActiveId || rawActiveId === "none";

  const activePreset = useMemo(
    () => (isNoneActive ? null : presets.find((p) => p.id === rawActiveId) ?? null),
    [isNoneActive, presets, rawActiveId],
  );
  const isAllRoundActive = Boolean(allRoundPreset && activePreset?.id === allRoundPreset.id);
  const activeUserPreset = activePreset && !isAllRoundDefaultPreset(activePreset) ? activePreset : null;

  const categories = useMemo(
    () => deriveThinkingCategories(skills, presets, customCategories),
    [skills, presets, customCategories],
  );

  const builtInSet = useMemo(() => new Set<string>(BUILT_IN_THINKING_CATEGORIES), []);

  const skillCountsByCategory = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of skills) {
      const cat = normalizeThinkingCategory(s.category);
      if (cat) counts.set(cat, (counts.get(cat) ?? 0) + 1);
    }
    return counts;
  }, [skills]);

  const manualCount = useMemo(
    () => skills.filter((s) => !normalizeThinkingCategory(s.category)).length,
    [skills],
  );

  const filterCategoryPills = useMemo(() => {
    const mustInclude = ["前端", "后端"];
    const ordered: string[] = [];
    const seen = new Set<string>();
    for (const c of mustInclude) {
      ordered.push(c);
      seen.add(c);
    }
    for (const c of categories) {
      if (seen.has(c)) continue;
      if ((skillCountsByCategory.get(c) ?? 0) > 0 || customCategories.includes(c)) {
        ordered.push(c);
        seen.add(c);
      }
    }
    return ordered;
  }, [categories, skillCountsByCategory, customCategories]);

  const filteredSkills = useMemo(() => {
    const q = skillQuery.trim().toLowerCase();
    return skills.filter((s) => {
      const cat = normalizeThinkingCategory(s.category);
      if (skillFilter === "manual" && cat) return false;
      if (skillFilter.startsWith("cat:")) {
        const targetCat = skillFilter.slice("cat:".length);
        if (cat !== targetCat) return false;
      }
      if (!q) return true;
      const cleanName = formatSkillDisplayName(s.name).toLowerCase();
      const cleanDesc = formatSkillDescription(s.description).toLowerCase();
      return (
        cleanName.includes(q) ||
        s.slug.toLowerCase().includes(q) ||
        cleanDesc.includes(q) ||
        cat.toLowerCase().includes(q)
      );
    });
  }, [skills, skillFilter, skillQuery]);

  const handleSelectPreset = async (presetId: string | null) => {
    setBusy(true);
    try {
      await desktopApi.saveThinkingPresets({
        presets,
        activeThinkingPresetId: presetId,
        customThinkingCategories: customCategories,
      });
      await refreshSnapshot();
    } finally {
      setBusy(false);
    }
  };

  const handleSelectAllRoundDefault = async () => {
    if (allRoundPreset) {
      await handleSelectPreset(allRoundPreset.id);
      return;
    }
    setBusy(true);
    try {
      const now = Date.now();
      const slotSkillMap: Record<string, string | null> = Object.fromEntries(
        BUILT_IN_THINKING_CATEGORIES.map((cat) => {
          const matched =
            skills.find((s) => normalizeThinkingCategory(s.category) === cat && s.installed) ??
            skills.find((s) => normalizeThinkingCategory(s.category) === cat);
          return [cat, matched?.id ?? null];
        }),
      );
      const createdDefault: ThinkingModulePreset = {
        id: "preset_all_round_default",
        name: "全能默认",
        description: "覆盖十大场景的融合方法论默认方案，遇对应任务自动装载",
        slotSkillMap,
        isBuiltIn: true,
        updatedAt: now,
      };
      await desktopApi.saveThinkingPresets({
        presets: [createdDefault, ...presets],
        activeThinkingPresetId: createdDefault.id,
        customThinkingCategories: customCategories,
      });
      await refreshSnapshot();
    } finally {
      setBusy(false);
    }
  };

  const handleAddCustomCategory = async () => {
    const normalized = normalizeThinkingCategory(newCategoryInput);
    if (!normalized) return;
    if (categories.includes(normalized)) {
      setNewCategoryInput("");
      setAddingCategoryOpen(false);
      return;
    }
    setSavingCategory(true);
    try {
      const nextCustom = Array.from(new Set([...customCategories, normalized]));
      const ok = await desktopApi.saveThinkingPresets({
        presets,
        activeThinkingPresetId: rawActiveId,
        customThinkingCategories: nextCustom,
      });
      if (ok) {
        await refreshSnapshot();
        setNewCategoryInput("");
        setAddingCategoryOpen(false);
      }
    } finally {
      setSavingCategory(false);
    }
  };

  const handleRemoveCustomCategory = async (categoryToRemove: string) => {
    if (builtInSet.has(categoryToRemove)) return;
    setBusy(true);
    try {
      const nextCustom = customCategories.filter((c) => c !== categoryToRemove);
      const nextPresets = presets.map((p) => {
        if (!p.slotSkillMap || !(categoryToRemove in p.slotSkillMap)) return p;
        const copyMap = { ...p.slotSkillMap };
        delete copyMap[categoryToRemove];
        return { ...p, slotSkillMap: copyMap };
      });
      await desktopApi.saveThinkingPresets({
        presets: nextPresets,
        activeThinkingPresetId: rawActiveId,
        customThinkingCategories: nextCustom,
      });
      if (skillFilter === `cat:${categoryToRemove}`) {
        setSkillFilter("all");
      }
      await refreshSnapshot();
    } finally {
      setBusy(false);
    }
  };

  const handleSlotSkillSelect = async (category: string, skillId: string | null) => {
    setBusy(true);
    try {
      const now = Date.now();
      if (activePreset) {
        const nextPresets: ThinkingModulePreset[] = presets.map((p) =>
          p.id === activePreset.id
            ? {
                ...p,
                slotSkillMap: updateSlotMapForCategory(p.slotSkillMap, category, skillId),
                updatedAt: now,
              }
            : p,
        );
        await desktopApi.saveThinkingPresets({
          presets: nextPresets,
          activeThinkingPresetId: activePreset.id,
          customThinkingCategories: customCategories,
        });
      } else {
        if (skillId === null) return;
        const existingCustom = presets.find((p) => !p.isBuiltIn && p.id === "tp_preset_custom_auto");
        if (existingCustom) {
          const nextPresets = presets.map((p) =>
            p.id === existingCustom.id
              ? {
                  ...p,
                  slotSkillMap: updateSlotMapForCategory(p.slotSkillMap, category, skillId),
                  updatedAt: now,
                }
              : p,
          );
          await desktopApi.saveThinkingPresets({
            presets: nextPresets,
            activeThinkingPresetId: existingCustom.id,
            customThinkingCategories: customCategories,
          });
        } else {
          const autoPreset: ThinkingModulePreset = {
            id: "tp_preset_custom_auto",
            name: "自定义方案",
            description: "按场景自选启用的思考模块方案",
            slotSkillMap: { [category]: skillId },
            isBuiltIn: false,
            updatedAt: now,
          };
          await desktopApi.saveThinkingPresets({
            presets: [...presets, autoPreset],
            activeThinkingPresetId: autoPreset.id,
            customThinkingCategories: customCategories,
          });
        }
      }
      await refreshSnapshot();
    } finally {
      setBusy(false);
    }
  };

  const handleSaveOrRenamePreset = async () => {
    const trimmedName = presetNameInput.trim();
    if (!trimmedName) return;
    setSavingPreset(true);
    try {
      const now = Date.now();
      if (presetModalMode === "rename" && activePreset) {
        const nextPresets: ThinkingModulePreset[] = presets.map((p) =>
          p.id === activePreset.id
            ? {
                ...p,
                name: trimmedName,
                description: presetDescInput.trim(),
                isBuiltIn: false,
                updatedAt: now,
              }
            : p,
        );
        await desktopApi.saveThinkingPresets({
          presets: nextPresets,
          activeThinkingPresetId: activePreset.id,
          customThinkingCategories: customCategories,
        });
      } else {
        const baseMap: Record<string, string | null> = Object.fromEntries(
          categories.map((cat) => {
            if (activePreset) {
              return [cat, resolvePresetSlotSkillId(activePreset.slotSkillMap, cat)];
            }
            const firstInstalled = skills.find((s) => normalizeThinkingCategory(s.category) === cat && s.installed);
            return [cat, firstInstalled?.id ?? null];
          }),
        );

        const newPreset: ThinkingModulePreset = {
          id: `tp_preset_${now.toString(36)}`,
          name: trimmedName,
          description: presetDescInput.trim() || "自定义保存的思考模块方案",
          slotSkillMap: baseMap,
          isBuiltIn: false,
          updatedAt: now,
        };
        await desktopApi.saveThinkingPresets({
          presets: [...presets, newPreset],
          activeThinkingPresetId: newPreset.id,
          customThinkingCategories: customCategories,
        });
      }
      await refreshSnapshot();
      setSaveModalOpen(false);
      setPresetNameInput("");
      setPresetDescInput("");
    } finally {
      setSavingPreset(false);
    }
  };

  const handleDeletePreset = async (targetPresetId: string) => {
    if (allRoundPreset && targetPresetId === allRoundPreset.id) return;
    setBusy(true);
    try {
      const remaining = presets.filter((p) => p.id !== targetPresetId);
      const nextActiveId = activePreset?.id === targetPresetId ? null : rawActiveId;
      await desktopApi.saveThinkingPresets({
        presets: remaining,
        activeThinkingPresetId: nextActiveId,
        customThinkingCategories: customCategories,
      });
      await refreshSnapshot();
    } finally {
      setBusy(false);
    }
  };

  const openQuickAddModal = (initialCat: string = NONE_CAT_VALUE) => {
    setQuickName("");
    setQuickDesc("");
    setQuickPasteMd("");
    setQuickCategory(initialCat);
    setQuickAddOpen(true);
  };

  const handlePasteChange = (val: string) => {
    setQuickPasteMd(val);
    const parsed = parsePastedSkillMarkdown(val);
    if (parsed.name && !quickName.trim()) {
      setQuickName(formatSkillDisplayName(parsed.name));
    }
    if (parsed.description && !quickDesc.trim()) {
      setQuickDesc(formatSkillDescription(parsed.description));
    }
    if (parsed.category && categories.includes(parsed.category) && quickCategory === NONE_CAT_VALUE) {
      setQuickCategory(parsed.category);
    }
  };

  const handleConfirmQuickAdd = async () => {
    const parsed = parsePastedSkillMarkdown(quickPasteMd);
    const finalName = quickName.trim() || (parsed.name ? formatSkillDisplayName(parsed.name) : "");
    const finalMd =
      (parsed.body || quickPasteMd).trim() || `# ${finalName}\n\n1. 明确上下文与边界条件\n2. 输出可验证步骤与结论\n`;
    if (!finalName) return;

    setCreatingQuick(true);
    try {
      const cat = quickCategory === NONE_CAT_VALUE ? null : quickCategory;
      const ok = await desktopApi.createSkill({
        name: finalName,
        slug: slugifySkillName(finalName),
        description: quickDesc.trim() || (parsed.description ? formatSkillDescription(parsed.description) : "自定义方法论与执行规范"),
        version: "1.0.0",
        installed: true,
        category: cat,
        contentMd: finalMd,
        modelRules: [],
      });
      if (ok) {
        await refreshSnapshot();
        setQuickAddOpen(false);
      }
    } finally {
      setCreatingQuick(false);
    }
  };

  const handleEditSkill = (sk: SkillItem) => {
    if (isFieldOmitted(sk, "contentMd") || !sk.contentMd) {
      void desktopApi.fetchSkillById(sk.id).then((full) => {
        onEditSkill(full ?? sk);
      });
      return;
    }
    onEditSkill(sk);
  };

  const quickCategoryOptions = useMemo(
    () => [
      { value: NONE_CAT_VALUE, label: "仅手动调用（不归入思考模块）" },
      ...categories.map((cat) => ({
        value: cat,
        label: `思考模块 · ${cat}`,
      })),
    ],
    [categories],
  );

  return (
    <div className="mx-auto flex w-full max-w-[880px] flex-col gap-7 pt-2">
      {/* Top Bar: 2 Built-in Defaults (无 / 全能默认 without ×) + User Presets (with ×) + Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleSelectPreset(null)}
            className={`tp-chip${isNoneActive ? " tp-is-active" : ""}`}
            style={{ fontWeight: isNoneActive ? 500 : 400 }}
          >
            {isNoneActive ? <Check size={12} strokeWidth={2.2} /> : null}
            <span>无</span>
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() => void handleSelectAllRoundDefault()}
            className={`tp-chip${isAllRoundActive ? " tp-is-active" : ""}`}
            style={{ fontWeight: isAllRoundActive ? 500 : 400 }}
            title={
              allRoundPreset
                ? formatPresetDescription(allRoundPreset)
                : "覆盖十大场景的融合方法论默认方案，遇对应任务自动装载"
            }
          >
            {isAllRoundActive ? <Check size={12} strokeWidth={2.2} /> : null}
            <span>全能默认</span>
          </button>

          {userPresets.map((preset) => {
            const active = activePreset?.id === preset.id;
            const label = displayPresetName(preset);
            return (
              <div
                key={preset.id}
                className={`tp-chip group inline-flex items-center gap-1.5 pr-1.5${active ? " tp-is-active" : ""}`}
                style={{ fontWeight: active ? 500 : 400, paddingRight: 7 }}
                title={formatPresetDescription(preset)}
              >
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSelectPreset(preset.id)}
                  className="inline-flex items-center gap-1.5 bg-transparent text-inherit outline-none"
                >
                  {active ? <Check size={12} strokeWidth={2.2} /> : null}
                  <span>{label}</span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  aria-label={`删除方案 ${label}`}
                  title={`删除方案「${label}」`}
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleDeletePreset(preset.id);
                  }}
                  className="inline-flex h-4 w-4 items-center justify-center rounded-full opacity-55 transition-opacity hover:opacity-100"
                  style={{ color: "currentColor" }}
                >
                  <X size={11} />
                </button>
              </div>
            );
          })}

          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setPresetModalMode("create");
              setPresetNameInput(activePreset ? `${displayPresetName(activePreset)} · 副本` : "自定义思考方案");
              setPresetDescInput(activePreset ? (formatPresetDescription(activePreset) ?? "") : "");
              setSaveModalOpen(true);
            }}
            className="tp-chip"
            style={{ fontWeight: 400, color: "var(--ink-secondary)" }}
          >
            <Plus size={12} />
            <span>保存新方案</span>
          </button>

          {activeUserPreset ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setPresetModalMode("rename");
                setPresetNameInput(displayPresetName(activeUserPreset));
                setPresetDescInput(formatPresetDescription(activeUserPreset) ?? "");
                setSaveModalOpen(true);
              }}
              title={`重命名方案「${displayPresetName(activeUserPreset)}」`}
              className="tp-chip"
              style={{ fontWeight: 400, color: "var(--ink-secondary)" }}
            >
              <Pencil size={11.5} />
              <span>重命名</span>
            </button>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {addingCategoryOpen ? (
            <div
              className="flex h-[30px] items-center gap-1.5 rounded-full pl-3 pr-1"
              style={{
                background: "var(--bg-card)",
                border: "0.5px solid var(--edge-strong)",
              }}
            >
              <input
                autoFocus
                value={newCategoryInput}
                onChange={(e) => setNewCategoryInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleAddCustomCategory();
                  } else if (e.key === "Escape") {
                    setAddingCategoryOpen(false);
                    setNewCategoryInput("");
                  }
                }}
                placeholder="如：量化策略 / 合规风控"
                className="w-[148px] bg-transparent outline-none"
                style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-primary)" }}
              />
              <button
                type="button"
                disabled={savingCategory || !newCategoryInput.trim()}
                onClick={() => void handleAddCustomCategory()}
                className="tp-press inline-flex h-[22px] items-center rounded-full px-2.5 disabled:opacity-40"
                style={{
                  background: "var(--ink-primary)",
                  color: "var(--bg-canvas)",
                  fontSize: 11,
                  fontWeight: 500,
                }}
              >
                {savingCategory ? "保存…" : "添加"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setAddingCategoryOpen(false);
                  setNewCategoryInput("");
                }}
                aria-label="取消新建分类"
                className="flex h-[22px] w-[22px] items-center justify-center rounded-full"
                style={{ color: "var(--ink-muted)" }}
              >
                <X size={12} />
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => setAddingCategoryOpen(true)}
              className="tp-chip"
              style={{ height: 30, fontSize: 12, fontWeight: 400, color: "var(--ink-secondary)" }}
            >
              <Plus size={12} />
              <span>新建分类</span>
            </button>
          )}

          <Button size="sm" variant="primary" onClick={() => openQuickAddModal(NONE_CAT_VALUE)}>
            <Plus size={13.5} /> 一键添加技能
          </Button>
        </div>
      </div>

      {/* Part 1 — 10 大分类思考槽位 + 自定义新建分类 */}
      <section className="flex flex-col gap-2.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2.5">
          <div className="flex flex-wrap items-baseline gap-2.5">
            <h2 style={{ fontSize: 14, fontWeight: 500, color: "var(--ink-primary)", margin: 0 }}>
              思考模块槽位
            </h2>
            <span style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-tertiary)" }}>
              {activePreset
                ? `当前「${displayPresetName(activePreset)}」· 遇对应场景自动装载，点击右侧眼睛查看模型适配规则`
                : "当前为「无」· 所有技能仅手动调用，点选任一技能即自动启用"}
            </span>
          </div>
          <span className="tp-tabular" style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}>
            共 {categories.length} 个场景槽位
          </span>
        </div>

        <div
          className="flex flex-col divide-y overflow-hidden rounded-[15px]"
          style={{
            background: "var(--bg-card)",
            border: "0.5px solid var(--edge-hairline)",
            borderColor: "var(--edge-hairline)",
          }}
        >
          {categories.map((category) => {
            const slotSkills = skills.filter((s) => normalizeThinkingCategory(s.category) === category);
            const rawSelectedId = resolvePresetSlotSkillId(activePreset?.slotSkillMap, category);
            const selectedSkillId =
              rawSelectedId && slotSkills.some((s) => s.id === rawSelectedId) ? rawSelectedId : null;
            const selectedSkill = selectedSkillId
              ? slotSkills.find((s) => s.id === selectedSkillId) ?? null
              : null;
            const inspectedSkill = selectedSkill ?? slotSkills[0] ?? null;
            const inspectedRuleBadges = inspectedSkill
              ? extractSkillModelRuleBadges(inspectedSkill.modelRules)
              : [];
            const isInspected = inspectedCategory === category && Boolean(inspectedSkill);
            const hint = THINKING_CATEGORY_HINTS[category];
            const isCustomCat = !builtInSet.has(category);

            return (
              <div
                key={category}
                className="flex flex-col"
                style={{ borderColor: "var(--edge-hairline)" }}
              >
                <div className="flex flex-col justify-between gap-2.5 px-4 py-3 sm:flex-row sm:items-center">
                  {/* Left: Category Title + Subtle Count + Hint */}
                  <div className="min-w-0 sm:max-w-[296px]">
                    <div className="flex items-center gap-2">
                      <span style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                        {category}
                      </span>
                      <span
                        className="tp-tabular"
                        style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}
                      >
                        {slotSkills.length} 个技能
                      </span>
                      {isCustomCat && slotSkills.length === 0 ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleRemoveCustomCategory(category)}
                          title={`移除自定义分类「${category}」`}
                          className="inline-flex h-4 w-4 items-center justify-center rounded-full transition-colors hover:bg-[var(--bg-elevated)]"
                          style={{ color: "var(--ink-muted)" }}
                        >
                          <X size={10.5} />
                        </button>
                      ) : null}
                    </div>
                    {hint ? (
                      <div
                        className="mt-0.5 truncate"
                        style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-tertiary)" }}
                      >
                        {hint}
                      </div>
                    ) : isCustomCat ? (
                      <div
                        className="mt-0.5 truncate"
                        style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}
                      >
                        自定义思考分类槽位
                      </div>
                    ) : null}
                  </div>

                  {/* Right: Compact Pill Chips (不启用 + all skills in category + inspect button + quick add) */}
                  <div className="flex flex-wrap items-center gap-1.5 sm:justify-end">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        if (selectedSkillId !== null) void handleSlotSkillSelect(category, null);
                      }}
                      className="tp-press inline-flex h-[27px] items-center rounded-full px-2.5 transition-colors"
                      style={{
                        background: selectedSkillId === null ? "var(--bg-elevated)" : "transparent",
                        color: selectedSkillId === null ? "var(--ink-primary)" : "var(--ink-muted)",
                        border:
                          selectedSkillId === null
                            ? "0.5px solid var(--edge-strong)"
                            : "0.5px solid transparent",
                        fontSize: 12,
                        fontWeight: selectedSkillId === null ? 500 : 400,
                      }}
                    >
                      不启用
                    </button>

                    {slotSkills.map((sk) => {
                      const active = selectedSkillId === sk.id;
                      const displayName = formatSkillDisplayName(sk.name);
                      const badges = extractSkillModelRuleBadges(sk.modelRules);
                      const ruleTooltip =
                        badges.length > 0
                          ? `（含 ${badges.map((b) => b.label).join(" / ")} 专属规则）`
                          : "";
                      return (
                        <button
                          key={sk.id}
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            if (active) {
                              setInspectedCategory((prev) => (prev === category ? null : category));
                            } else {
                              void handleSlotSkillSelect(category, sk.id);
                            }
                          }}
                          title={`${formatSkillDescription(sk.description)}${ruleTooltip}`}
                          className="tp-press inline-flex h-[27px] items-center gap-1.5 rounded-full px-3 transition-colors"
                          style={{
                            background: active ? "var(--ink-primary)" : "var(--bg-elevated)",
                            color: active ? "var(--bg-canvas)" : "var(--ink-secondary)",
                            border: active ? "0.5px solid var(--ink-primary)" : "0.5px solid var(--edge-hairline)",
                            fontSize: 12,
                            fontWeight: active ? 500 : 400,
                          }}
                        >
                          {active ? <Check size={11.5} strokeWidth={2.2} /> : null}
                          <span className="max-w-[196px] truncate">{displayName}</span>
                        </button>
                      );
                    })}

                    {inspectedSkill ? (
                      <button
                        type="button"
                        onClick={() =>
                          setInspectedCategory((prev) => (prev === category ? null : category))
                        }
                        title={
                          isInspected
                            ? "收起技能详情与模型规则"
                            : "查看融合技能说明与 Claude / GPT / Gemini 模型规则"
                        }
                        aria-label={`查看「${category}」技能与模型规则`}
                        className="tp-press inline-flex h-[27px] items-center gap-1 rounded-full px-2 transition-colors hover:bg-[var(--bg-elevated)]"
                        style={{
                          background: isInspected ? "var(--bg-subtle)" : "transparent",
                          border: isInspected
                            ? "0.5px solid var(--edge-strong)"
                            : "0.5px solid var(--edge-hairline)",
                          color: isInspected ? "var(--ink-primary)" : "var(--ink-tertiary)",
                          fontSize: 11,
                          fontWeight: isInspected ? 500 : 400,
                        }}
                      >
                        <Eye size={11.5} />
                        {inspectedRuleBadges.length > 0 ? (
                          <span className="tp-tabular">{inspectedRuleBadges.length}</span>
                        ) : null}
                      </button>
                    ) : null}

                    {slotSkills.length === 0 ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => openQuickAddModal(category)}
                        className="tp-press inline-flex h-[27px] items-center gap-1 rounded-full px-2.5 transition-colors hover:bg-[var(--bg-elevated)]"
                        style={{
                          border: "0.5px dashed var(--edge-hairline)",
                          color: "var(--ink-muted)",
                          fontSize: 11.5,
                          fontWeight: 400,
                        }}
                      >
                        <Plus size={11} />
                        <span>添加</span>
                      </button>
                    ) : null}
                  </div>
                </div>

                {/* Inline Inspected Skill + Claude / GPT / Gemini Model-Specific Rule Badges */}
                {isInspected && inspectedSkill ? (
                  <div
                    className="flex flex-col gap-2.5 px-4 py-3"
                    style={{
                      background: "var(--bg-panel)",
                      borderTop: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                            {formatSkillDisplayName(inspectedSkill.name)}
                          </span>
                          <span
                            className="font-mono-code rounded-full px-1.5 py-0.5"
                            style={{
                              fontSize: 10,
                              fontWeight: 400,
                              background: "var(--bg-elevated)",
                              border: "0.5px solid var(--edge-hairline)",
                              color: "var(--ink-muted)",
                            }}
                          >
                            v{inspectedSkill.version || "1.0.0"}
                          </span>
                          {selectedSkillId === inspectedSkill.id ? (
                            <span
                              className="rounded-full px-2 py-0.5"
                              style={{
                                fontSize: 10.5,
                                fontWeight: 500,
                                background: "color-mix(in srgb, var(--status-online) 12%, transparent)",
                                color: "var(--status-online)",
                              }}
                            >
                              当前已装配
                            </span>
                          ) : (
                            <span
                              className="rounded-full px-2 py-0.5"
                              style={{
                                fontSize: 10.5,
                                fontWeight: 400,
                                background: "var(--bg-elevated)",
                                color: "var(--ink-muted)",
                              }}
                            >
                              未启用预览
                            </span>
                          )}
                        </div>
                        <p
                          className="mt-1 mb-0"
                          style={{
                            fontSize: 12,
                            fontWeight: 400,
                            lineHeight: 1.5,
                            color: "var(--ink-secondary)",
                          }}
                        >
                          {formatSkillDescription(inspectedSkill.description) ||
                            "点击右侧按钮编辑技能正文与按模型差异化适配规则。"}
                        </p>
                      </div>

                      <Button
                        size="xs"
                        variant="secondary"
                        onClick={() => handleEditSkill(inspectedSkill)}
                      >
                        <SlidersHorizontal size={11.5} />
                        <span>编辑技能与规则</span>
                      </Button>
                    </div>

                    {/* Claude / GPT / Gemini Model-Specific Rule Badges & Summaries */}
                    {inspectedRuleBadges.length > 0 ? (
                      <div className="flex flex-col gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            style={{ fontSize: 11, fontWeight: 400, color: "var(--ink-muted)" }}
                          >
                            模型差异化规则：
                          </span>
                          {inspectedRuleBadges.map((badge) => (
                            <span
                              key={badge.family}
                              className="inline-flex h-[21px] items-center gap-1 rounded-full px-2"
                              style={{
                                background: "var(--bg-card)",
                                border: "0.5px solid var(--edge-hairline)",
                                fontSize: 11,
                                color: "var(--ink-primary)",
                              }}
                            >
                              <Sparkles size={10} style={{ color: "var(--ink-tertiary)" }} />
                              <span style={{ fontWeight: 500 }}>{badge.label}</span>
                              <span style={{ fontWeight: 400, color: "var(--ink-tertiary)" }}>
                                · {badge.actionLabels.join("/")}
                              </span>
                            </span>
                          ))}
                        </div>

                        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
                          {inspectedRuleBadges.map((badge) => {
                            const primaryRule = badge.rules[0];
                            const previewText =
                              primaryRule?.replacementMd?.trim() ||
                              primaryRule?.anchorText?.trim() ||
                              `${formatRuleActionShort(primaryRule?.action ?? "append")}规则`;
                            return (
                              <div
                                key={badge.family}
                                className="flex flex-col gap-1 rounded-[10px] px-2.5 py-2"
                                style={{
                                  background: "var(--bg-card)",
                                  border: "0.5px solid var(--edge-hairline)",
                                }}
                              >
                                <div className="flex items-center justify-between gap-1.5">
                                  <span
                                    style={{
                                      fontSize: 11.5,
                                      fontWeight: 500,
                                      color: "var(--ink-primary)",
                                    }}
                                  >
                                    {badge.label}
                                  </span>
                                  <span
                                    style={{
                                      fontSize: 10.5,
                                      fontWeight: 400,
                                      color: "var(--ink-muted)",
                                    }}
                                  >
                                    {badge.actionLabels.join(" · ")}
                                  </span>
                                </div>
                                <div
                                  className="line-clamp-2"
                                  style={{
                                    fontSize: 11,
                                    fontWeight: 400,
                                    lineHeight: 1.45,
                                    color: "var(--ink-tertiary)",
                                  }}
                                >
                                  {previewText}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ) : (
                      <div
                        className="flex items-center gap-1.5"
                        style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}
                      >
                        <Sparkles size={11} />
                        <span>当前使用通用基线，尚未单独配置 Claude / GPT / Gemini 差异化规则。</span>
                      </div>
                    )}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </section>

      {/* Part 2 — 下方技能管理列表 + 按分类/前端/后端筛选胶囊 */}
      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <h2 style={{ fontSize: 14, fontWeight: 500, color: "var(--ink-primary)", margin: 0, marginRight: 6 }}>
              全部技能
            </h2>

            <button
              type="button"
              onClick={() => setSkillFilter("all")}
              className={`tp-chip${skillFilter === "all" ? " tp-is-active" : ""}`}
              style={{ height: 26, fontSize: 11.5, fontWeight: skillFilter === "all" ? 500 : 400 }}
            >
              全部 ({skills.length})
            </button>

            {filterCategoryPills.map((cat) => {
              const key = `cat:${cat}`;
              const active = skillFilter === key;
              const cnt = skillCountsByCategory.get(cat) ?? 0;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setSkillFilter(key)}
                  className={`tp-chip${active ? " tp-is-active" : ""}`}
                  style={{ height: 26, fontSize: 11.5, fontWeight: active ? 500 : 400 }}
                >
                  {cnt > 0 ? `${cat} (${cnt})` : cat}
                </button>
              );
            })}

            <button
              type="button"
              onClick={() => setSkillFilter("manual")}
              className={`tp-chip${skillFilter === "manual" ? " tp-is-active" : ""}`}
              style={{ height: 26, fontSize: 11.5, fontWeight: skillFilter === "manual" ? 500 : 400 }}
            >
              仅手动 ({manualCount})
            </button>
          </div>

          <div
            className="flex h-[30px] w-[224px] items-center gap-2 rounded-full px-3"
            style={{
              background: "var(--bg-card)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <Search size={12.5} style={{ color: "var(--ink-muted)" }} className="shrink-0" />
            <input
              value={skillQuery}
              onChange={(e) => setSkillQuery(e.target.value)}
              placeholder="搜索技能…"
              className="min-w-0 flex-1 bg-transparent outline-none"
              style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-primary)" }}
            />
            {skillQuery ? (
              <button
                type="button"
                onClick={() => setSkillQuery("")}
                aria-label="清空搜索"
                className="flex items-center justify-center rounded-full p-0.5"
                style={{ color: "var(--ink-muted)" }}
              >
                <X size={11.5} />
              </button>
            ) : null}
          </div>
        </div>

        {filteredSkills.length === 0 ? (
          <div
            className="flex flex-col items-center justify-center gap-2 rounded-[15px] py-12 text-center"
            style={{ background: "var(--bg-card)", border: "0.5px solid var(--edge-hairline)" }}
          >
            <div style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-secondary)" }}>没有匹配的技能</div>
            <div style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-muted)" }}>
              点击右上角「+ 一键添加技能」即可直接粘贴 SKILL.md 或新建技能
            </div>
            {skillFilter.startsWith("cat:") ? (
              <Button
                size="xs"
                variant="secondary"
                onClick={() => openQuickAddModal(skillFilter.slice("cat:".length))}
              >
                <Plus size={12} /> 在「{skillFilter.slice("cat:".length)}」下新建技能
              </Button>
            ) : null}
          </div>
        ) : (
          <div
            className="flex flex-col divide-y overflow-hidden rounded-[15px]"
            style={{
              background: "var(--bg-card)",
              border: "0.5px solid var(--edge-hairline)",
              borderColor: "var(--edge-hairline)",
            }}
          >
            {filteredSkills.map((sk) => {
              const cat = normalizeThinkingCategory(sk.category);
              const ruleBadges = extractSkillModelRuleBadges(sk.modelRules);
              const displayName = formatSkillDisplayName(sk.name);
              const displayDesc = formatSkillDescription(sk.description);

              return (
                <div
                  key={sk.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => handleEditSkill(sk)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      handleEditSkill(sk);
                    }
                  }}
                  className="flex items-center justify-between gap-4 px-4 py-3 text-left transition-colors hover:bg-[var(--bg-hover)]"
                  style={{ borderColor: "var(--edge-hairline)", cursor: "pointer" }}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className="truncate"
                        style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}
                      >
                        {displayName}
                      </span>

                      <span
                        className="rounded-full px-2 py-0.5"
                        style={{
                          fontSize: 10.5,
                          fontWeight: 400,
                          background: "var(--bg-elevated)",
                          border: "0.5px solid var(--edge-hairline)",
                          color: cat ? "var(--ink-secondary)" : "var(--ink-muted)",
                        }}
                      >
                        {cat || "仅手动"}
                      </span>

                      {ruleBadges.map((badge) => (
                        <span
                          key={badge.family}
                          className="inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                          style={{
                            fontSize: 10.5,
                            fontWeight: 500,
                            background: "var(--bg-elevated)",
                            border: "0.5px solid var(--edge-hairline)",
                            color: "var(--ink-secondary)",
                          }}
                          title={`${badge.label} 模型规则：${badge.actionLabels.join(" / ")}（点击查看或编辑）`}
                        >
                          <Sparkles size={9.5} style={{ color: "var(--ink-muted)" }} />
                          <span>{badge.label}</span>
                        </span>
                      ))}
                    </div>

                    <div
                      className="mt-0.5 truncate"
                      style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-tertiary)" }}
                    >
                      {displayDesc || "点击编辑技能 Markdown 正文、归属分类或模型适配规则"}
                    </div>
                  </div>

                  {/* Right Actions: Share & Switch */}
                  <div
                    className="flex shrink-0 items-center gap-2.5"
                    onClick={(e) => e.stopPropagation()}
                    onKeyDown={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      disabled={!canShare}
                      onClick={() => onShareSkill(sk)}
                      title="分享技能卡片到聊天"
                      className="tp-press inline-flex h-[26px] items-center gap-1 rounded-full px-2.5 transition-colors hover:bg-[var(--bg-elevated)] disabled:opacity-40"
                      style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-tertiary)" }}
                    >
                      <Share2 size={11.5} />
                      <span>分享</span>
                    </button>

                    <Switch
                      checked={sk.installed}
                      label={`启用 ${displayName}`}
                      onChange={async (next) => {
                        await desktopApi.toggleSkill(sk.id, next);
                        await refreshSnapshot();
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Quick Add / Paste SKILL.md Modal */}
      <Modal
        open={quickAddOpen}
        onClose={() => setQuickAddOpen(false)}
        title="一键添加技能"
        subtitle="直接粘贴 SKILL.md（自动识别标题与说明），或填写名称快速创建。"
        footer={
          <div className="flex w-full items-center justify-between gap-2">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                const chosenCat = quickCategory === NONE_CAT_VALUE ? null : quickCategory;
                setQuickAddOpen(false);
                onOpenAdvancedCreate(chosenCat);
              }}
            >
              <SlidersHorizontal size={12.5} /> 高级编辑器（含模型规则）
            </Button>
            <div className="flex items-center gap-2">
              <Button variant="ghost" onClick={() => setQuickAddOpen(false)}>
                取消
              </Button>
              <Button
                variant="primary"
                disabled={creatingQuick || (!quickName.trim() && !parsePastedSkillMarkdown(quickPasteMd).name)}
                onClick={() => void handleConfirmQuickAdd()}
              >
                {creatingQuick ? "添加中…" : "确认添加"}
              </Button>
            </div>
          </div>
        }
      >
        <div className="flex flex-col gap-3.5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1">
              <span style={{ fontSize: 12, color: "var(--ink-secondary)" }}>技能名称</span>
              <input
                autoFocus
                value={quickName}
                onChange={(e) => setQuickName(e.target.value)}
                placeholder="粘贴下方 SKILL.md 可自动提取…"
                className="tp-input"
              />
            </label>

            <div className="flex flex-col gap-1">
              <span style={{ fontSize: 12, color: "var(--ink-secondary)" }}>归入思考模块分类（可选）</span>
              <SelectMenu
                value={quickCategory}
                onChange={setQuickCategory}
                options={quickCategoryOptions}
                className="w-full"
              />
            </div>
          </div>

          <label className="flex flex-col gap-1">
            <span style={{ fontSize: 12, color: "var(--ink-secondary)" }}>一句话说明（选填）</span>
            <input
              value={quickDesc}
              onChange={(e) => setQuickDesc(e.target.value)}
              placeholder="简述这个技能在什么时候派上用场…"
              className="tp-input"
            />
          </label>

          <label className="flex flex-col gap-1">
            <span style={{ fontSize: 12, color: "var(--ink-secondary)" }}>粘贴 SKILL.md 或输入技能内容</span>
            <textarea
              rows={8}
              value={quickPasteMd}
              onChange={(e) => handlePasteChange(e.target.value)}
              placeholder={`---\nname: root-cause-debugging\ncategory: 排查调试\ndescription: 遇到复杂异常时先收集真实调用链定位根因\n---\n\n# 核心步骤\n1. 复现问题并读取完整报错堆栈\n2. 提出最小可证伪假设再动手修复`}
              className="tp-textarea font-mono-code"
              style={{ fontSize: 12, lineHeight: 1.55 }}
            />
          </label>
        </div>
      </Modal>

      {/* Save / Rename Scheme Modal */}
      <Modal
        open={saveModalOpen}
        onClose={() => setSaveModalOpen(false)}
        title={presetModalMode === "rename" ? "重命名思考模块方案" : "保存思考模块方案"}
        subtitle={
          presetModalMode === "rename"
            ? "更新当前思考方案的名称与场景说明。"
            : "将当前各个分类选中的技能组合保存为一键可切换的方案。"
        }
        footer={
          <>
            <Button variant="ghost" onClick={() => setSaveModalOpen(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              disabled={savingPreset || !presetNameInput.trim()}
              onClick={() => void handleSaveOrRenamePreset()}
            >
              {savingPreset ? "保存中…" : presetModalMode === "rename" ? "确认保存" : "保存并启用"}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3.5">
          <label className="flex flex-col gap-1">
            <span style={{ fontSize: 12, color: "var(--ink-secondary)" }}>方案名称</span>
            <input
              autoFocus
              value={presetNameInput}
              onChange={(e) => setPresetNameInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void handleSaveOrRenamePreset();
              }}
              placeholder="例如：前端精修方案 / 后端并发排查"
              className="tp-input"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span style={{ fontSize: 12, color: "var(--ink-secondary)" }}>备注（选填）</span>
            <input
              value={presetDescInput}
              onChange={(e) => setPresetDescInput(e.target.value)}
              placeholder="适合什么工程或业务场景…"
              className="tp-input"
            />
          </label>
        </div>
      </Modal>
    </div>
  );
}
