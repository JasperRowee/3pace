import type { Bot, Group, SkillItem, ThinkingModulePreset } from "@3pace/shared";
import { cn } from "@3pace/ui";
import {
  BrainCircuit,
  Check,
  Loader2,
  Pencil,
  Plus,
  Search,
  Sparkles,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";
import { desktopApi } from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
import {
  deriveThinkingCategories,
  formatPresetDescription,
  formatPresetShortLabel,
  formatSkillDescription,
  formatSkillDisplayName,
  isAllRoundDefaultPreset,
  normalizeThinkingCategory,
  resolvePresetSlotSkillId,
} from "../studio/thinkingConstants.ts";

export interface RoomSkillsPanelProps {
  threadId: string;
  group?: Group;
  memberBots: Bot[];
  onInsertText?: (text: string) => void;
}

interface PresetEditorDraft {
  mode: "create" | "edit";
  id: string;
  isBuiltIn: boolean;
  name: string;
  description: string;
  slotSkillMap: Record<string, string | null>;
}

const BUILTIN_SLASH_COMMANDS: ReadonlyArray<{
  slug: string;
  name: string;
  description: string;
}> = [
  { slug: "plan", name: "制定方案", description: "先只读拆解步骤与风险，确认后再执行" },
  { slug: "review", name: "代码审阅", description: "检查近期改动、潜在缺陷与边界条件" },
  { slug: "compact", name: "压缩上下文", description: "总结当前对话上下文，释放缓存空间" },
];

function displayPresetName(preset: ThinkingModulePreset): string {
  if (isAllRoundDefaultPreset(preset)) return "全能默认";
  if (preset.isBuiltIn === false && preset.name?.trim()) return preset.name.trim();
  return formatPresetShortLabel(preset);
}

function countBoundSkills(preset: ThinkingModulePreset): number {
  return Object.values(preset.slotSkillMap ?? {}).filter(Boolean).length;
}

export function RoomSkillsPanel({
  threadId,
  group,
  memberBots,
  onInsertText,
}: RoomSkillsPanelProps) {
  const { snapshot, updateGroup, refreshSnapshot } = useAppState();
  const [query, setQuery] = useState("");
  const [insertedSlug, setInsertedSlug] = useState<string | null>(null);
  const [selectingPresetId, setSelectingPresetId] = useState<string | null>(null);
  const [editorDraft, setEditorDraft] = useState<PresetEditorDraft | null>(null);
  const [savingPreset, setSavingPreset] = useState(false);

  void threadId;

  const skills = snapshot.skills ?? [];
  const allPresets = snapshot.thinkingPresets ?? [];
  const visiblePresets = useMemo(
    () => allPresets.filter((p) => p.id !== "preset_none"),
    [allPresets],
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

  const categories = useMemo(
    () => deriveThinkingCategories(skills, allPresets, customCategories),
    [skills, allPresets, customCategories],
  );

  const activePresetId = useMemo<string | null>(() => {
    if (group) {
      if (group.thinkingPresetId === "none" || group.thinkingPresetId === "preset_none") {
        return null;
      }
      if (group.thinkingPresetId) {
        return group.thinkingPresetId;
      }
    }
    const globalId = snapshot.activeThinkingPresetId;
    if (!globalId || globalId === "none" || globalId === "preset_none") return null;
    return globalId;
  }, [group, snapshot.activeThinkingPresetId]);

  const editableCategories = useMemo(() => {
    const withSkills = categories.filter((cat) =>
      skills.some((s) => normalizeThinkingCategory(s.category) === cat),
    );
    return withSkills.length > 0 ? withSkills : categories.slice(0, 6);
  }, [categories, skills]);

  const handleSelectPreset = async (presetId: string | null) => {
    if (selectingPresetId) return;
    setSelectingPresetId(presetId ?? "__none__");
    try {
      if (group) {
        await updateGroup(group.id, { thinkingPresetId: presetId ?? "none" });
      } else {
        await desktopApi.saveThinkingPresets({
          presets: allPresets,
          activeThinkingPresetId: presetId,
          customThinkingCategories: customCategories,
        });
        await refreshSnapshot();
      }
    } finally {
      setSelectingPresetId(null);
    }
  };

  const openCreateEditor = () => {
    const initialMap: Record<string, string | null> = {};
    for (const cat of editableCategories) {
      const matched =
        skills.find((s) => normalizeThinkingCategory(s.category) === cat && s.installed) ??
        skills.find((s) => normalizeThinkingCategory(s.category) === cat);
      initialMap[cat] = matched?.id ?? null;
    }
    setEditorDraft({
      mode: "create",
      id: "",
      isBuiltIn: false,
      name: "",
      description: "",
      slotSkillMap: initialMap,
    });
  };

  const openEditEditor = (preset: ThinkingModulePreset) => {
    const mapCopy: Record<string, string | null> = {};
    for (const cat of editableCategories) {
      mapCopy[cat] = resolvePresetSlotSkillId(preset.slotSkillMap, cat);
    }
    for (const [k, v] of Object.entries(preset.slotSkillMap ?? {})) {
      const norm = normalizeThinkingCategory(k);
      if (norm && !(norm in mapCopy)) {
        mapCopy[norm] = v ?? null;
      }
    }
    setEditorDraft({
      mode: "edit",
      id: preset.id,
      isBuiltIn: Boolean(preset.isBuiltIn) || isAllRoundDefaultPreset(preset),
      name: displayPresetName(preset),
      description: formatPresetDescription(preset) ?? "",
      slotSkillMap: mapCopy,
    });
  };

  const handleSaveEditorDraft = async () => {
    if (!editorDraft || savingPreset) return;
    const trimmedName = editorDraft.name.trim();
    if (!trimmedName) return;
    setSavingPreset(true);
    try {
      const now = Date.now();
      const targetId =
        editorDraft.mode === "edit" && editorDraft.id
          ? editorDraft.id
          : `tp_preset_${now.toString(36)}`;
      const existing =
        editorDraft.mode === "edit"
          ? allPresets.find((p) => p.id === targetId)
          : undefined;
      const savedPreset: ThinkingModulePreset = {
        ...(existing ?? {}),
        id: targetId,
        name: trimmedName,
        description: editorDraft.description.trim() || undefined,
        slotSkillMap: { ...editorDraft.slotSkillMap },
        isBuiltIn: existing ? existing.isBuiltIn : false,
        updatedAt: now,
      };
      const nextPresets =
        editorDraft.mode === "edit"
          ? allPresets.map((p) => (p.id === targetId ? savedPreset : p))
          : [...allPresets, savedPreset];

      const nextActiveGlobal =
        editorDraft.mode === "create" ? targetId : (snapshot.activeThinkingPresetId ?? null);

      const ok = await desktopApi.saveThinkingPresets({
        presets: nextPresets,
        activeThinkingPresetId: nextActiveGlobal,
        customThinkingCategories: customCategories,
      });
      if (ok) {
        if (editorDraft.mode === "create" && group) {
          await updateGroup(group.id, { thinkingPresetId: targetId });
        }
        await refreshSnapshot();
        setEditorDraft(null);
      }
    } finally {
      setSavingPreset(false);
    }
  };

  const handleDeleteEditorPreset = async () => {
    if (!editorDraft || editorDraft.mode !== "edit" || editorDraft.isBuiltIn || savingPreset) return;
    setSavingPreset(true);
    try {
      const targetId = editorDraft.id;
      const remaining = allPresets.filter((p) => p.id !== targetId);
      const nextGlobalActive =
        snapshot.activeThinkingPresetId === targetId
          ? null
          : (snapshot.activeThinkingPresetId ?? null);
      const ok = await desktopApi.saveThinkingPresets({
        presets: remaining,
        activeThinkingPresetId: nextGlobalActive,
        customThinkingCategories: customCategories,
      });
      if (ok) {
        if (group && group.thinkingPresetId === targetId) {
          await updateGroup(group.id, { thinkingPresetId: "none" });
        }
        await refreshSnapshot();
        setEditorDraft(null);
      }
    } finally {
      setSavingPreset(false);
    }
  };

  // Manual skills + slash commands list (deduplicated by slug)
  const manualEntries = useMemo(() => {
    const seen = new Set<string>();
    const list: Array<{
      key: string;
      slug: string;
      name: string;
      description: string;
      kind: "skill" | "command";
    }> = [];

    const sortedSkills: SkillItem[] = [...skills].sort((a, b) => {
      if (a.installed !== b.installed) return a.installed ? -1 : 1;
      return (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
    });

    for (const sk of sortedSkills) {
      const slug = sk.slug.trim().replace(/^\/+/, "");
      if (!slug || seen.has(slug)) continue;
      seen.add(slug);
      list.push({
        key: `skill:${sk.id}`,
        slug,
        name: formatSkillDisplayName(sk.name),
        description: formatSkillDescription(sk.description),
        kind: "skill",
      });
    }

    for (const bot of memberBots) {
      for (const cmd of bot.slashCommands ?? []) {
        const slug = cmd.command.trim().replace(/^\/+/, "");
        if (!slug || seen.has(slug)) continue;
        seen.add(slug);
        list.push({
          key: `botcmd:${bot.id}:${slug}`,
          slug,
          name: `${bot.name} · /${slug}`,
          description: cmd.description || "成员自定义斜杠指令",
          kind: "command",
        });
      }
    }

    for (const builtin of BUILTIN_SLASH_COMMANDS) {
      if (seen.has(builtin.slug)) continue;
      seen.add(builtin.slug);
      list.push({
        key: `builtin:${builtin.slug}`,
        slug: builtin.slug,
        name: builtin.name,
        description: builtin.description,
        kind: "command",
      });
    }

    return list;
  }, [skills, memberBots]);

  const normalizedQuery = query.trim().toLowerCase();

  const filteredManualEntries = useMemo(() => {
    if (!normalizedQuery) return manualEntries;
    return manualEntries.filter(
      (entry) =>
        entry.name.toLowerCase().includes(normalizedQuery) ||
        entry.slug.toLowerCase().includes(normalizedQuery) ||
        entry.description.toLowerCase().includes(normalizedQuery),
    );
  }, [manualEntries, normalizedQuery]);

  const handleInsertSlug = (slug: string) => {
    const clean = slug.trim().replace(/^\/+/, "");
    if (!clean || !onInsertText) return;
    onInsertText(`/${clean} `);
    setInsertedSlug(clean);
    window.setTimeout(() => {
      setInsertedSlug((prev) => (prev === clean ? null : prev));
    }, 1100);
  };

  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {/* Section 1: 思考模块 (Selectable + Click-to-Edit) */}
      <section className="flex shrink-0 flex-col px-3 py-2.5">
        <div className="flex items-center justify-between gap-2 pb-1.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <BrainCircuit
              size={12.5}
              strokeWidth={1.8}
              className="shrink-0 text-[var(--ink-secondary)]"
            />
            <span className="truncate text-[11px] font-medium text-[var(--ink-tertiary)]">
              思考模块
            </span>
          </div>
          {!editorDraft ? (
            <button
              type="button"
              onClick={openCreateEditor}
              className="tp-press inline-flex h-[20px] shrink-0 cursor-pointer items-center gap-0.5 rounded-[5px] border-0 bg-transparent px-1 text-[10.5px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
            >
              <Plus size={11} />
              <span>新建</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setEditorDraft(null)}
              className="tp-press inline-flex h-[20px] shrink-0 cursor-pointer items-center gap-0.5 rounded-[5px] border-0 bg-transparent px-1 text-[10.5px] text-[var(--ink-tertiary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
            >
              <X size={11} />
              <span>取消</span>
            </button>
          )}
        </div>

        {editorDraft ? (
          <div className="flex flex-col gap-2 pt-0.5">
            <div className="flex flex-col gap-1">
              <label className="text-[10.5px] text-[var(--ink-tertiary)]">模块名称</label>
              <input
                type="text"
                autoFocus
                value={editorDraft.name}
                onChange={(e) =>
                  setEditorDraft((prev) => (prev ? { ...prev, name: e.target.value } : null))
                }
                placeholder="如：严谨全栈 / 快速调研"
                className="h-[28px] w-full rounded-[7px] bg-transparent px-2 text-[12px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)] focus:bg-[var(--bg-subtle)]"
                style={{ border: "0.5px solid var(--edge-hairline)" }}
              />
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-[10.5px] text-[var(--ink-tertiary)]">说明 / 指导原则</label>
              <textarea
                rows={2}
                value={editorDraft.description}
                onChange={(e) =>
                  setEditorDraft((prev) => (prev ? { ...prev, description: e.target.value } : null))
                }
                placeholder="简述该思考模块的适用场景与思考规则…"
                className="w-full resize-none rounded-[7px] bg-transparent p-2 text-[11.5px] leading-[1.45] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)] focus:bg-[var(--bg-subtle)]"
                style={{ border: "0.5px solid var(--edge-hairline)" }}
              />
            </div>

            {editableCategories.length > 0 ? (
              <div className="flex flex-col gap-1 pt-0.5">
                <span className="text-[10.5px] text-[var(--ink-tertiary)]">绑定技能槽位</span>
                <div
                  className="flex max-h-[156px] flex-col overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                  style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                >
                  {editableCategories.map((cat) => {
                    const catSkills = skills.filter(
                      (s) => normalizeThinkingCategory(s.category) === cat,
                    );
                    const otherSkills = skills.filter(
                      (s) => normalizeThinkingCategory(s.category) !== cat,
                    );
                    const currentVal = editorDraft.slotSkillMap[cat] ?? "";
                    return (
                      <div
                        key={cat}
                        className="flex items-center justify-between gap-2 py-1.5"
                        style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
                      >
                        <span className="shrink-0 text-[11px] text-[var(--ink-secondary)]">
                          {cat}
                        </span>
                        <select
                          aria-label={`${cat} 绑定技能`}
                          value={currentVal}
                          onChange={(e) => {
                            const val = e.target.value || null;
                            setEditorDraft((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    slotSkillMap: {
                                      ...prev.slotSkillMap,
                                      [cat]: val,
                                    },
                                  }
                                : null,
                            );
                          }}
                          className="h-[24px] min-w-0 max-w-[152px] flex-1 cursor-pointer truncate rounded-[6px] bg-transparent px-1.5 text-[11px] text-[var(--ink-primary)] outline-none"
                          style={{ border: "0.5px solid var(--edge-hairline)" }}
                        >
                          <option value="">不启用</option>
                          {catSkills.map((sk) => (
                            <option key={sk.id} value={sk.id}>
                              {formatSkillDisplayName(sk.name)}
                            </option>
                          ))}
                          {catSkills.length === 0 &&
                            otherSkills.slice(0, 12).map((sk) => (
                              <option key={sk.id} value={sk.id}>
                                {formatSkillDisplayName(sk.name)}
                              </option>
                            ))}
                        </select>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}

            <div className="flex items-center justify-between gap-1.5 pt-1">
              {editorDraft.mode === "edit" && !editorDraft.isBuiltIn ? (
                <button
                  type="button"
                  disabled={savingPreset}
                  onClick={() => void handleDeleteEditorPreset()}
                  className="tp-press inline-flex h-[24px] cursor-pointer items-center gap-1 rounded-[6px] border-0 bg-transparent px-1.5 text-[11px] text-[var(--ink-tertiary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--status-danger)] disabled:opacity-45"
                >
                  <Trash2 size={11} />
                  <span>删除</span>
                </button>
              ) : (
                <span />
              )}

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={savingPreset}
                  onClick={() => setEditorDraft(null)}
                  className="tp-press inline-flex h-[24px] cursor-pointer items-center rounded-[6px] border-0 bg-transparent px-2 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={savingPreset || !editorDraft.name.trim()}
                  onClick={() => void handleSaveEditorDraft()}
                  className="tp-press inline-flex h-[24px] cursor-pointer items-center gap-1 rounded-[6px] border-0 bg-[var(--ink-primary)] px-2.5 text-[11px] font-medium text-[var(--bg-canvas)] transition-opacity hover:opacity-90 disabled:opacity-45"
                >
                  {savingPreset ? <Loader2 size={11} className="animate-spin" /> : null}
                  <span>保存</span>
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="flex flex-col">
            {/* Row 0: 无 (Default unencumbered) */}
            <button
              type="button"
              disabled={Boolean(selectingPresetId)}
              onClick={() => void handleSelectPreset(null)}
              className={cn(
                "group flex w-full cursor-pointer items-center justify-between gap-2 rounded-[7px] border-0 px-1.5 py-1.5 text-left outline-none transition-colors",
                !activePresetId
                  ? "bg-[var(--bg-subtle)]"
                  : "bg-transparent hover:bg-[var(--bg-hover)]",
              )}
            >
              <div className="flex min-w-0 flex-1 items-start gap-1.5">
                <span className="mt-0.5 inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                  {!activePresetId ? (
                    <Check size={12} strokeWidth={2.25} className="text-[var(--ink-primary)]" />
                  ) : null}
                </span>
                <div className="min-w-0 flex-1">
                  <div
                    className={cn(
                      "truncate text-[12px] text-[var(--ink-primary)]",
                      !activePresetId ? "font-semibold" : "font-normal",
                    )}
                  >
                    无（默认直出）
                  </div>
                  <div className="truncate text-[10.5px] text-[var(--ink-muted)]">
                    不额外注入思考模块，按模型默认响应
                  </div>
                </div>
              </div>
            </button>

            {visiblePresets.map((preset) => {
              const selected = activePresetId === preset.id;
              const name = displayPresetName(preset);
              const desc = formatPresetDescription(preset);
              const boundCount = countBoundSkills(preset);
              return (
                <div
                  key={preset.id}
                  className={cn(
                    "group flex items-center justify-between gap-1 rounded-[7px] transition-colors",
                    selected ? "bg-[var(--bg-subtle)]" : "hover:bg-[var(--bg-hover)]",
                  )}
                  style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                >
                  <button
                    type="button"
                    disabled={Boolean(selectingPresetId)}
                    onClick={() => void handleSelectPreset(preset.id)}
                    className="flex min-w-0 flex-1 cursor-pointer items-start gap-1.5 border-0 bg-transparent px-1.5 py-1.5 text-left outline-none"
                  >
                    <span className="mt-0.5 inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                      {selected ? (
                        <Check size={12} strokeWidth={2.25} className="text-[var(--ink-primary)]" />
                      ) : null}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={cn(
                            "truncate text-[12px] text-[var(--ink-primary)]",
                            selected ? "font-semibold" : "font-normal",
                          )}
                        >
                          {name}
                        </span>
                        {boundCount > 0 ? (
                          <span className="tp-tabular shrink-0 text-[10px] text-[var(--ink-muted)]">
                            {boundCount} 项
                          </span>
                        ) : null}
                      </div>
                      {desc ? (
                        <div className="truncate text-[10.5px] text-[var(--ink-tertiary)]">
                          {desc}
                        </div>
                      ) : null}
                    </div>
                  </button>

                  <button
                    type="button"
                    aria-label={`编辑思考模块 ${name}`}
                    title={`编辑「${name}」`}
                    onClick={(e) => {
                      e.stopPropagation();
                      openEditEditor(preset);
                    }}
                    className="mr-1 inline-flex h-[22px] w-[22px] shrink-0 cursor-pointer items-center justify-center rounded-[5px] border-0 bg-transparent text-[var(--ink-tertiary)] opacity-70 transition-colors hover:bg-[var(--bg-active)] hover:text-[var(--ink-primary)] hover:opacity-100"
                  >
                    <Pencil size={11} strokeWidth={1.8} />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Section 2: 其余技能 · 手动使用 */}
      <section
        className="flex min-h-0 flex-1 flex-col px-3 py-2.5"
        style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex items-center justify-between gap-2 pb-1.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <Sparkles
              size={12}
              strokeWidth={1.8}
              className="shrink-0 text-[var(--ink-secondary)]"
            />
            <span className="truncate text-[11px] font-medium text-[var(--ink-tertiary)]">
              其余技能 · 手动使用
            </span>
          </div>
          <span className="tp-tabular shrink-0 text-[10.5px] text-[var(--ink-muted)]">
            {filteredManualEntries.length}
          </span>
        </div>

        {/* Flat Hairline Search Box */}
        <div
          className="mb-1.5 flex shrink-0 items-center gap-1.5 rounded-[7px] px-2 py-1"
          style={{ border: "0.5px solid var(--edge-hairline)" }}
        >
          <Search size={11.5} strokeWidth={1.8} className="shrink-0 text-[var(--ink-muted)]" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索技能或 /斜杠命令…"
            className="min-w-0 flex-1 border-0 bg-transparent text-[11.5px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
          />
          {query ? (
            <button
              type="button"
              aria-label="清空搜索"
              onClick={() => setQuery("")}
              className="inline-flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded border-0 bg-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
            >
              <X size={10.5} />
            </button>
          ) : null}
        </div>

        {filteredManualEntries.length === 0 ? (
          <div className="py-6 text-center text-[11.5px] text-[var(--ink-muted)]">
            {query ? "未找到匹配的技能或指令" : "暂无可用技能"}
          </div>
        ) : (
          <div className="flex flex-col">
            {filteredManualEntries.map((entry, idx) => {
              const isInserted = insertedSlug === entry.slug;
              return (
                <div
                  key={entry.key}
                  className="flex items-center justify-between gap-2 py-2"
                  style={{
                    borderTop: idx > 0 ? "0.5px solid var(--edge-hairline)" : undefined,
                  }}
                >
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div className="flex min-w-0 items-center gap-1">
                      {entry.kind === "command" ? (
                        <Terminal
                          size={10.5}
                          strokeWidth={1.8}
                          className="shrink-0 text-[var(--ink-muted)]"
                        />
                      ) : null}
                      <span className="truncate text-[12px] font-medium text-[var(--ink-primary)]">
                        {entry.name}
                      </span>
                    </div>
                    {entry.description ? (
                      <span className="line-clamp-1 text-[10.5px] leading-[1.35] text-[var(--ink-tertiary)]">
                        {entry.description}
                      </span>
                    ) : null}
                  </div>

                  {onInsertText ? (
                    <button
                      type="button"
                      onClick={() => handleInsertSlug(entry.slug)}
                      title={`点击插入 /${entry.slug} 到输入框`}
                      className={cn(
                        "tp-press inline-flex h-[22px] max-w-[118px] shrink-0 cursor-pointer items-center rounded-[6px] px-1.5 text-[10.5px] outline-none transition-colors",
                        isInserted
                          ? "bg-[var(--ink-primary)] font-medium text-[var(--bg-canvas)]"
                          : "bg-transparent font-normal text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]",
                      )}
                      style={
                        isInserted
                          ? { border: "0.5px solid var(--ink-primary)" }
                          : { border: "0.5px solid var(--edge-hairline)" }
                      }
                    >
                      <span className="font-mono-code truncate">
                        {isInserted ? "已插入" : `使用 /${entry.slug}`}
                      </span>
                    </button>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
