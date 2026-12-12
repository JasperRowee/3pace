import {
  compileSkillForModel,
  detectModelFamily,
  type ModelFamily,
  type SkillItem,
  type SkillModelRule,
  type SkillOverrideAction,
} from "@3pace/shared";
import { Badge, Button, Modal, SegmentedControl, SelectMenu } from "@3pace/ui";
import { Eye, Plus, Sparkles, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { desktopApi, isFieldOmitted } from "../../lib/api.ts";
import { BUILT_IN_THINKING_CATEGORIES } from "./thinkingConstants.ts";

const NONE_CATEGORY = "__none__";
const CUSTOM_CATEGORY = "__custom__";

type PreviewTarget = "raw" | ModelFamily;

const MODEL_FAMILY_OPTIONS: Array<{ value: ModelFamily; label: string; description: string }> = [
  { value: "claude", label: "Claude 家族 (claude)", description: "匹配 Claude Opus / Sonnet / Haiku 系列" },
  { value: "gpt", label: "GPT 家族 (gpt)", description: "匹配 GPT / Codex / OpenAI 推理系列" },
  { value: "gemini", label: "Gemini 家族 (gemini)", description: "匹配 Gemini / Antigravity 系列" },
  { value: "grok", label: "Grok 家族 (grok)", description: "匹配 xAI Grok 系列模型" },
];

const RULE_ACTION_OPTIONS: Array<{ value: SkillOverrideAction; label: string; description: string }> = [
  { value: "append", label: "追加内容 (append)", description: "在技能末尾补充针对该模型的专属约束" },
  { value: "replace", label: "替换指定段落 (replace)", description: "将锚点原文替换为适合该模型的表达" },
  { value: "omit", label: "不显示/隐藏段落 (omit)", description: "对该模型静默剔除冗余或反向干扰段落" },
];

const QUICK_MODEL_CHIPS = [
  "GPT 6.2 Sol",
  "Gemini 4 Neon",
  "Gemini 4 Hydrogen",
  "Claude Opus 4.6",
  "GPT 5.4",
] as const;

function slugifyName(name: string): string {
  const ascii = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return ascii || `skill-${Date.now().toString(36)}`;
}

function makeRuleId(): string {
  return `rule_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function countMatchedRules(rules: SkillModelRule[], model: string, engine: string): number {
  const family = detectModelFamily(model, engine);
  const normModel = model.trim().toLowerCase();
  let hits = 0;
  for (const r of rules) {
    const target = (r.targetValue ?? "").trim().toLowerCase();
    if (!target) continue;
    const matched =
      r.targetType === "family"
        ? target === family
        : normModel === target || normModel.replace(/[\s_-]+/g, "") === target.replace(/[\s_-]+/g, "");
    if (matched) hits += 1;
  }
  return hits;
}

export interface SkillEditorModalProps {
  open: boolean;
  skill: SkillItem | null;
  initialCategory?: string | null;
  existingCategories: string[];
  onClose: () => void;
  onSaved: () => Promise<void>;
}

export function SkillEditorModal({
  open,
  skill,
  initialCategory = null,
  existingCategories,
  onClose,
  onSaved,
}: SkillEditorModalProps) {
  const isEditing = Boolean(skill);

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [version, setVersion] = useState("1.0.0");
  const [categorySelect, setCategorySelect] = useState<string>(NONE_CATEGORY);
  const [customCategory, setCustomCategory] = useState("");
  const [contentMd, setContentMd] = useState("");
  const [modelRules, setModelRules] = useState<SkillModelRule[]>([]);
  const [previewTab, setPreviewTab] = useState<PreviewTarget>("raw");
  const [saving, setSaving] = useState(false);
  const [loadingContent, setLoadingContent] = useState(false);
  const [hydrateFailed, setHydrateFailed] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const knownCategories = useMemo(() => {
    const list: string[] = [...BUILT_IN_THINKING_CATEGORIES];
    for (const c of existingCategories) {
      const clean = c.trim();
      if (clean && !list.includes(clean)) list.push(clean);
    }
    return list;
  }, [existingCategories]);

  const skillRef = useRef(skill);
  skillRef.current = skill;
  const knownCategoriesRef = useRef(knownCategories);
  knownCategoriesRef.current = knownCategories;
  const skillIdKey = skill?.id ?? null;

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const currentSkill = skillRef.current;
    const cats = knownCategoriesRef.current;
    setErrorMsg(null);
    setConfirmDelete(false);
    setLoadingContent(false);
    setHydrateFailed(false);
    if (currentSkill) {
      setName(currentSkill.name);
      setDescription(currentSkill.description ?? "");
      setVersion(currentSkill.version || "1.0.0");
      const rawCat = (currentSkill.category ?? "").trim();
      if (!rawCat) {
        setCategorySelect(NONE_CATEGORY);
        setCustomCategory("");
      } else if (cats.includes(rawCat)) {
        setCategorySelect(rawCat);
        setCustomCategory("");
      } else {
        setCategorySelect(CUSTOM_CATEGORY);
        setCustomCategory(rawCat);
      }
      setContentMd(currentSkill.contentMd ?? "");
      setModelRules(
        (currentSkill.modelRules ?? []).map((r) => ({
          id: r.id || makeRuleId(),
          targetType: r.targetType,
          targetValue: r.targetValue,
          action: r.action,
          anchorText: r.anchorText ?? "",
          replacementMd: r.replacementMd ?? "",
        })),
      );
      setPreviewTab((currentSkill.modelRules?.length ?? 0) > 0 ? "claude" : "raw");
      if (isFieldOmitted(currentSkill, "contentMd") || !currentSkill.contentMd) {
        setLoadingContent(true);
        void desktopApi
          .fetchSkillById(currentSkill.id)
          .then((full) => {
            if (cancelled) return;
            if (!full) {
              setHydrateFailed(true);
              setErrorMsg("加载技能正文失败，请关闭重试，已禁止保存以防覆盖原内容");
              return;
            }
            setHydrateFailed(false);
            setContentMd(full.contentMd ?? "");
            if (Array.isArray(full.modelRules)) {
              setModelRules(
                full.modelRules.map((r) => ({
                  id: r.id || makeRuleId(),
                  targetType: r.targetType,
                  targetValue: r.targetValue,
                  action: r.action,
                  anchorText: r.anchorText ?? "",
                  replacementMd: r.replacementMd ?? "",
                })),
              );
            }
          })
          .catch(() => {
            if (!cancelled) {
              setHydrateFailed(true);
              setErrorMsg("加载技能正文失败，请关闭重试，已禁止保存以防覆盖原内容");
            }
          })
          .finally(() => {
            if (!cancelled) setLoadingContent(false);
          });
      }
    } else {
      setName("");
      setDescription("");
      setVersion("1.0.0");
      const initCat = (initialCategory ?? "").trim();
      if (!initCat) {
        setCategorySelect(NONE_CATEGORY);
        setCustomCategory("");
      } else if (cats.includes(initCat)) {
        setCategorySelect(initCat);
        setCustomCategory("");
      } else {
        setCategorySelect(CUSTOM_CATEGORY);
        setCustomCategory(initCat);
      }
      setContentMd("# 技能目标\n\n1. 先确认上下文与边界条件\n2. 给出可验证的执行步骤与产物\n");
      setModelRules([]);
      setPreviewTab("raw");
    }
    return () => {
      cancelled = true;
    };
  }, [open, skillIdKey, initialCategory]);

  const categoryOptions = useMemo(() => {
    const opts: Array<{ value: string; label: string; description?: string }> = [
      {
        value: NONE_CATEGORY,
        label: "不分类（仅手动调用）",
        description: "不进入自动思考模块，仅在手动挂载或点名调用时生效",
      },
      ...knownCategories.map((cat) => ({
        value: cat,
        label: `思考模块 · ${cat}`,
        description: BUILT_IN_THINKING_CATEGORIES.includes(cat as (typeof BUILT_IN_THINKING_CATEGORIES)[number])
          ? "进入该场景思考模块候选池，同时仍支持手动调用"
          : "自定义思考模块分类槽位",
      })),
      {
        value: CUSTOM_CATEGORY,
        label: "+ 自定义新分类槽位…",
        description: "创建一个新的思考模块分类并归入其中",
      },
    ];
    return opts;
  }, [knownCategories]);

  const resolvedCategory = useMemo<string | null>(() => {
    if (categorySelect === NONE_CATEGORY) return null;
    if (categorySelect === CUSTOM_CATEGORY) {
      const trimmed = customCategory.trim();
      return trimmed || null;
    }
    return categorySelect;
  }, [categorySelect, customCategory]);

  const previewMeta = useMemo(() => {
    const draft = { contentMd, modelRules };
    if (previewTab === "raw") {
      return {
        title: "通用基础原文",
        modelLabel: "未套用差异化规则",
        text: contentMd.trim(),
        hitCount: 0,
      };
    }
    if (previewTab === "claude") {
      const sampleModel =
        modelRules.find((r) => r.targetType === "model" && detectModelFamily(r.targetValue, "claude") === "claude")
          ?.targetValue ?? "Claude Opus 4.6";
      return {
        title: "Claude 家族编译结果",
        modelLabel: sampleModel,
        text: compileSkillForModel(draft, sampleModel, "claude"),
        hitCount: countMatchedRules(modelRules, sampleModel, "claude"),
      };
    }
    if (previewTab === "gpt") {
      const sampleModel =
        modelRules.find((r) => r.targetType === "model" && detectModelFamily(r.targetValue, "codex") === "gpt")
          ?.targetValue ?? "GPT 6.2 Sol";
      return {
        title: "GPT 家族编译结果",
        modelLabel: sampleModel,
        text: compileSkillForModel(draft, sampleModel, "codex"),
        hitCount: countMatchedRules(modelRules, sampleModel, "codex"),
      };
    }
    const sampleModel =
      modelRules.find((r) => r.targetType === "model" && detectModelFamily(r.targetValue, "gemini") === "gemini")
        ?.targetValue ?? "Gemini 4 Neon";
    return {
      title: "Gemini 家族编译结果",
      modelLabel: sampleModel,
      text: compileSkillForModel(draft, sampleModel, "gemini"),
      hitCount: countMatchedRules(modelRules, sampleModel, "gemini"),
    };
  }, [contentMd, modelRules, previewTab]);

  const handleAddRule = () => {
    const nextRule: SkillModelRule = {
      id: makeRuleId(),
      targetType: "family",
      targetValue: "claude",
      action: "append",
      anchorText: "",
      replacementMd: "",
    };
    setModelRules((prev) => [...prev, nextRule]);
    if (previewTab === "raw") {
      setPreviewTab("claude");
    }
  };

  const handleUpdateRule = (ruleId: string, patch: Partial<SkillModelRule>) => {
    setModelRules((prev) => prev.map((r) => (r.id === ruleId ? { ...r, ...patch } : r)));
  };

  const handleRemoveRule = (ruleId: string) => {
    setModelRules((prev) => prev.filter((r) => r.id !== ruleId));
  };

  const handleSave = async () => {
    if (loadingContent || hydrateFailed) return;
    const trimmedName = name.trim();
    if (!trimmedName) {
      setErrorMsg("请填写技能名称");
      return;
    }
    if (!contentMd.trim()) {
      setErrorMsg("请填写技能 Markdown 正文");
      return;
    }
    if (categorySelect === CUSTOM_CATEGORY && !customCategory.trim()) {
      setErrorMsg("请填写自定义思考模块分类名称，或切回「不分类」");
      return;
    }

    const sanitizedRules: SkillModelRule[] = modelRules
      .filter((r) => r.targetValue.trim().length > 0)
      .map((r) => ({
        id: r.id || makeRuleId(),
        targetType: r.targetType,
        targetValue: r.targetValue.trim(),
        action: r.action,
        anchorText: r.action === "replace" || r.action === "omit" ? (r.anchorText ?? "").trim() : undefined,
        replacementMd: r.action === "append" || r.action === "replace" ? (r.replacementMd ?? "") : undefined,
      }));

    setSaving(true);
    setErrorMsg(null);
    try {
      let ok = false;
      if (skill) {
        ok = await desktopApi.patchSkill(skill.id, {
          name: trimmedName,
          description: description.trim(),
          version: version.trim() || skill.version || "1.0.0",
          category: resolvedCategory,
          contentMd,
          modelRules: sanitizedRules,
        });
      } else {
        ok = await desktopApi.createSkill({
          name: trimmedName,
          slug: slugifyName(trimmedName),
          description: description.trim() || "自定义方法论与执行规范",
          version: version.trim() || "1.0.0",
          installed: true,
          category: resolvedCategory,
          contentMd,
          modelRules: sanitizedRules,
        });
      }
      if (!ok) {
        setErrorMsg("保存技能失败，请确认本机服务正常运行");
        return;
      }
      await onSaved();
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!skill) return;
    setDeleting(true);
    setErrorMsg(null);
    try {
      const ok = await desktopApi.deleteSkill(skill.id);
      if (!ok) {
        setErrorMsg("删除技能失败");
        return;
      }
      await onSaved();
      onClose();
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={isEditing ? `编辑技能 · ${skill?.name ?? ""}` : "新建按模型自适应技能"}
      subtitle="同一份技能可设置思考模块槽位，并为 Claude / GPT / Gemini 或特定模型配置差异化指令重写规则。"
      widthClass="max-w-[980px]"
      footer={
        <div className="flex w-full items-center justify-between gap-3">
          <div>
            {isEditing && !skill?.isSuperpowerPreset ? (
              confirmDelete ? (
                <div className="flex items-center gap-2">
                  <span style={{ fontSize: 12, color: "var(--status-danger)" }}>确认删除此技能？</span>
                  <Button size="sm" variant="danger" disabled={deleting} onClick={() => void handleDelete()}>
                    {deleting ? "删除中…" : "确认删除"}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>
                    取消
                  </Button>
                </div>
              ) : (
                <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(true)}>
                  <Trash2 size={13} /> 删除技能
                </Button>
              )
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            <Button variant="ghost" onClick={onClose}>
              取消
            </Button>
            <Button variant="primary" disabled={saving} onClick={() => void handleSave()}>
              {saving ? "保存中…" : isEditing ? "保存更改" : "创建技能"}
            </Button>
          </div>
        </div>
      }
    >
      <div className="tp-form flex flex-col gap-5">
        {errorMsg ? (
          <div
            className="rounded-[11px] px-3.5 py-2"
            style={{
              background: "color-mix(in srgb, var(--status-danger) 8%, transparent)",
              border: "0.5px solid color-mix(in srgb, var(--status-danger) 28%, transparent)",
              fontSize: 12.5,
              color: "var(--status-danger)",
            }}
          >
            {errorMsg}
          </div>
        ) : null}

        {/* Top Metadata Grid */}
        <div className="grid grid-cols-1 gap-3.5 md:grid-cols-12">
          <label className="flex flex-col md:col-span-5">
            <span className="tp-label">名称</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：系统性根因排错 / 严格 TDD 循环"
              className="tp-input"
            />
          </label>

          <div className="flex flex-col md:col-span-5">
            <span className="tp-label">所属分类（思考模块槽位）</span>
            <SelectMenu
              value={categorySelect}
              onChange={setCategorySelect}
              options={categoryOptions}
              className="w-full"
            />
          </div>

          <label className="flex flex-col md:col-span-2">
            <span className="tp-label">版本号</span>
            <input
              value={version}
              onChange={(e) => setVersion(e.target.value)}
              placeholder="1.0.0"
              className="tp-input font-mono-code"
            />
          </label>
        </div>

        {categorySelect === CUSTOM_CATEGORY ? (
          <label className="flex flex-col">
            <span className="tp-label">自定义思考模块分类名称</span>
            <input
              autoFocus
              value={customCategory}
              onChange={(e) => setCustomCategory(e.target.value)}
              placeholder="例如：安全审计 / 性能优化 / 架构评审"
              className="tp-input"
            />
          </label>
        ) : null}

        <label className="flex flex-col">
          <span className="tp-label">一句话描述</span>
          <input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="简述该技能解决什么问题、在何时触发效果最佳…"
            className="tp-input"
          />
        </label>

        {/* Base Markdown + Live Compilation Preview Side-by-Side on Wide Screens */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="flex flex-col">
            <div className="mb-2 flex items-center justify-between">
              <span className="tp-section-title">技能正文 (通用基线 Markdown)</span>
              <span className="font-mono-code" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                {loadingContent ? "加载中…" : `${contentMd.length} 字`}
              </span>
            </div>
            <textarea
              value={contentMd}
              onChange={(e) => setContentMd(e.target.value)}
              disabled={loadingContent}
              rows={11}
              placeholder={loadingContent ? "正在加载技能正文…" : "# 核心原则\n\n编写适用于大多数模型的基准方法论…"}
              className="tp-textarea font-mono-code"
              style={{ fontSize: 12.5, minHeight: 248 }}
            />
          </div>

          {/* Live Compilation Preview Panel */}
          <div className="flex flex-col">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Eye size={13.5} style={{ color: "var(--ink-secondary)" }} />
                <span className="tp-section-title">实时编译预览</span>
              </div>
              <SegmentedControl
                size="sm"
                value={previewTab}
                onChange={setPreviewTab}
                options={[
                  { value: "raw", label: "通用原文" },
                  { value: "claude", label: "Claude 家族" },
                  { value: "gpt", label: "GPT 家族" },
                  { value: "gemini", label: "Gemini 家族" },
                ]}
              />
            </div>

            <div
              className="flex flex-1 flex-col rounded-[14px] p-3.5"
              style={{
                background: "var(--bg-panel)",
                border: "0.5px solid var(--edge-hairline)",
                minHeight: 248,
              }}
            >
              <div
                className="mb-2.5 flex items-center justify-between pb-2"
                style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
              >
                <span style={{ fontSize: 11.5, color: "var(--ink-secondary)", fontWeight: 500 }}>
                  {previewMeta.title} · <span className="font-mono-code">{previewMeta.modelLabel}</span>
                </span>
                {previewTab !== "raw" ? (
                  <Badge tone={previewMeta.hitCount > 0 ? "online" : "neutral"}>
                    {previewMeta.hitCount > 0 ? `已命中 ${previewMeta.hitCount} 条规则` : "同通用基线"}
                  </Badge>
                ) : (
                  <Badge tone="neutral">{previewMeta.text.length} 字</Badge>
                )}
              </div>

              <pre
                className="font-mono-code max-h-[210px] flex-1 overflow-y-auto whitespace-pre-wrap break-words"
                style={{
                  margin: 0,
                  fontSize: 12,
                  lineHeight: 1.58,
                  color: previewMeta.text ? "var(--ink-primary)" : "var(--ink-muted)",
                }}
              >
                {previewMeta.text || "（当前模型编译后为空：该技能对此模型不注入正文）"}
              </pre>
            </div>
          </div>
        </div>

        {/* Model Adaptation Rules Section */}
        <section
          className="flex flex-col gap-3 rounded-[15px] p-4"
          style={{
            background: "var(--bg-panel)",
            border: "0.5px solid var(--edge-hairline)",
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Sparkles size={14} style={{ color: "var(--ink-primary)" }} />
              <span className="tp-section-title">模型差异化规则 (modelRules)</span>
              <Badge tone="neutral">{modelRules.length} 条规则</Badge>
            </div>
            <Button size="xs" variant="secondary" onClick={handleAddRule}>
              <Plus size={12.5} /> 添加模型适配规则
            </Button>
          </div>

          {modelRules.length === 0 ? (
            <div style={{ fontSize: 12.5, color: "var(--ink-tertiary)", lineHeight: 1.55 }}>
              不同模型脾气不同（例如 Claude 对强硬大写警告易过度防御，GPT 系列偏好明确输出契约，Gemini 擅长直球长上下文指令）。可在此按「模型家族」或「具体模型名称」追加、替换或隐藏指定段落。
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              {modelRules.map((rule, idx) => {
                const showAnchor = rule.action === "replace" || rule.action === "omit";
                const showReplacement = rule.action === "append" || rule.action === "replace";

                return (
                  <div
                    key={rule.id}
                    className="flex flex-col gap-3 rounded-[12px] p-3.5"
                    style={{
                      background: "var(--bg-elevated)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className="font-mono-code rounded-[6px] px-1.5 py-0.5"
                          style={{
                            fontSize: 11,
                            fontWeight: 500,
                            background: "var(--bg-subtle)",
                            color: "var(--ink-secondary)",
                          }}
                        >
                          #{idx + 1}
                        </span>

                        <SegmentedControl
                          size="sm"
                          value={rule.targetType}
                          onChange={(nextType) => {
                            handleUpdateRule(rule.id, {
                              targetType: nextType,
                              targetValue: nextType === "family" ? "claude" : "GPT 6.2 Sol",
                            });
                          }}
                          options={[
                            { value: "family", label: "模型家族" },
                            { value: "model", label: "具体模型名称" },
                          ]}
                        />

                        {rule.targetType === "family" ? (
                          <SelectMenu
                            size="sm"
                            value={(rule.targetValue as ModelFamily) || "claude"}
                            onChange={(val) => {
                              handleUpdateRule(rule.id, { targetValue: val });
                              setPreviewTab(val);
                            }}
                            options={MODEL_FAMILY_OPTIONS}
                            className="min-w-[200px]"
                          />
                        ) : (
                          <input
                            value={rule.targetValue}
                            onChange={(e) => handleUpdateRule(rule.id, { targetValue: e.target.value })}
                            placeholder="如 GPT 6.2 Sol / Gemini 4 Neon"
                            className="tp-input"
                            style={{ height: 30, width: 220, fontSize: 12.5, borderRadius: 999 }}
                          />
                        )}

                        <SelectMenu
                          size="sm"
                          value={rule.action}
                          onChange={(act) => handleUpdateRule(rule.id, { action: act })}
                          options={RULE_ACTION_OPTIONS}
                          className="min-w-[186px]"
                        />
                      </div>

                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => handleRemoveRule(rule.id)}
                        title="移除此规则"
                      >
                        <Trash2 size={12.5} /> 移除
                      </Button>
                    </div>

                    {rule.targetType === "model" ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>常用模型速填：</span>
                        {QUICK_MODEL_CHIPS.map((mName) => (
                          <button
                            key={mName}
                            type="button"
                            onClick={() => handleUpdateRule(rule.id, { targetValue: mName })}
                            className={`tp-chip${rule.targetValue === mName ? " tp-is-active" : ""}`}
                            style={{ height: 22, fontSize: 11, padding: "0 8px" }}
                          >
                            {mName}
                          </button>
                        ))}
                      </div>
                    ) : null}

                    <div
                      className={`grid grid-cols-1 gap-3 ${showAnchor && showReplacement ? "md:grid-cols-2" : ""}`}
                    >
                      {showAnchor ? (
                        <label className="flex flex-col gap-1">
                          <span style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                            锚点原文（留空则{rule.action === "omit" ? "隐藏整篇技能" : "替换整篇正文"}）
                          </span>
                          <textarea
                            rows={2}
                            value={rule.anchorText ?? ""}
                            onChange={(e) => handleUpdateRule(rule.id, { anchorText: e.target.value })}
                            placeholder="粘贴正文中要定位替换或隐藏的原句/段落…"
                            className="tp-textarea font-mono-code"
                            style={{ fontSize: 12 }}
                          />
                        </label>
                      ) : null}

                      {showReplacement ? (
                        <label className="flex flex-col gap-1">
                          <span style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                            {rule.action === "append" ? "追加内容 (Markdown)" : "替换为内容 (Markdown)"}
                          </span>
                          <textarea
                            rows={2}
                            value={rule.replacementMd ?? ""}
                            onChange={(e) => handleUpdateRule(rule.id, { replacementMd: e.target.value })}
                            placeholder={
                              rule.action === "append"
                                ? "例如：输出前请先列出 3 条最可能推翻当前假设的反例…"
                                : "输入针对该模型改写后的段落…"
                            }
                            className="tp-textarea font-mono-code"
                            style={{ fontSize: 12 }}
                          />
                        </label>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </Modal>
  );
}
